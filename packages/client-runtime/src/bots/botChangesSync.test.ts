import {
  BotId,
  EnvironmentId,
  type BotChangesListView,
  type BotResourceChangeView,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  BOT_CHANGES_SYNC_MAX_BACKOFF_MS,
  botActionStatusLabel,
  botChangesSyncRpcError,
  botConnectorStatusLabel,
  botHomeAuthorityRebindFailureMessage,
  botIsApprovalWaitKind,
  botItemStatusLabel,
  botUndeliveredDeliveryLabel,
  botUndeliveredResultBody,
  botUndeliveredResultStateLabel,
  botWaitKindLabel,
  botWorkerRunStatusLabel,
  buildBotHomeAuthorityRebindDraft,
  createBotChangesSync,
  createBotEnvironmentController,
  isBotHomeAuthorityMismatchText,
  isBotWorkerActiveRunStatus,
  recordedHomeMachineIdFromText,
} from "./index.ts";

const environmentId = EnvironmentId.make("environment:changes-sync-test");
const otherEnvironmentId = EnvironmentId.make("environment:changes-sync-other");
const botOne = BotId.make("bot-1");
const botTwo = BotId.make("bot-2");
const T0 = "2026-12-22T00:00:00.000Z";

const change = (input: {
  readonly seq: number;
  readonly resourceKind: string;
  readonly resourceId: string;
  readonly botId?: BotId | null;
  readonly version?: number;
  readonly deleted?: boolean;
}): BotResourceChangeView => ({
  seq: input.seq,
  resourceKind: input.resourceKind,
  resourceId: input.resourceId,
  botId: input.botId === undefined ? botOne : input.botId,
  version: input.version ?? 1,
  deleted: input.deleted ?? false,
  createdAt: T0,
});

interface InvokeCall {
  readonly method: string;
  readonly payload: { readonly sinceSeq: number; readonly limit: number };
}

const page = (input: {
  readonly latestSeq: number;
  readonly changes: ReadonlyArray<BotResourceChangeView>;
  readonly resetRequired?: boolean;
  readonly hasMore?: boolean;
}): BotChangesListView => ({
  latestSeq: input.latestSeq,
  changes: input.changes,
  resetRequired: input.resetRequired ?? false,
  ...(input.hasMore === undefined ? {} : { hasMore: input.hasMore }),
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flush = async (): Promise<void> => {
  for (let hop = 0; hop < 8; hop += 1) await Promise.resolve();
};

describe("createBotChangesSync", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("drains multiple truncated pages with a strictly advancing cursor and relevant updates", async () => {
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    const calls: InvokeCall[] = [];
    const pages = [
      page({
        latestSeq: 5,
        changes: [
          change({ seq: 1, resourceKind: "bot", resourceId: "bot-1" }),
          change({ seq: 2, resourceKind: "item", resourceId: "item-1" }),
        ],
        hasMore: true,
      }),
      page({
        latestSeq: 5,
        changes: [
          change({ seq: 3, resourceKind: "wait", resourceId: "wait-1" }),
          change({ seq: 4, resourceKind: "chat", resourceId: "chat-2", botId: botTwo }),
          change({ seq: 5, resourceKind: "home_file", resourceId: "bot-1:MEMORY.md" }),
        ],
        hasMore: false,
      }),
    ];
    const invoke = async (method: string, payload: unknown): Promise<unknown> => {
      calls.push({ method, payload: payload as InvokeCall["payload"] });
      const next = pages.shift();
      if (next === undefined) throw new Error("unexpected extra poll");
      return next;
    };
    const relevant: Array<ReadonlyArray<BotResourceChangeView>> = [];
    const sync = createBotChangesSync({
      invoke,
      guard,
      getScope: () => ({ environmentId, selectedBotId: botOne }),
      onRelevantChanges: (changes) => {
        relevant.push(changes);
      },
      onResetRequired: () => undefined,
    });

    const result = await sync.pollNow();
    expect(calls).toEqual([
      { method: "bots.changes.list", payload: { sinceSeq: 0, limit: 200 } },
      { method: "bots.changes.list", payload: { sinceSeq: 2, limit: 200 } },
    ]);
    expect(result.pages).toBe(2);
    expect(result.cursor).toBe(5);
    expect(result.latestSeq).toBe(5);
    expect(result.applied).toHaveLength(5);
    expect(result.skipped).toHaveLength(0);
    expect(result.resetRequired).toBe(false);
    expect(result.stale).toBe(false);
    expect(sync.getCursor()).toBe(5);
    expect(guard.latestSeq()).toBe(5);
    expect(relevant).toHaveLength(1);
    expect(relevant[0]?.map((entry) => entry.seq)).toEqual([1, 2, 3, 5]);
  });

  it("stops at maxPagesPerPoll and continues from the saved cursor on the next poll", async () => {
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    const pages = [
      page({
        latestSeq: 3,
        changes: [change({ seq: 1, resourceKind: "bot", resourceId: "bot-1" })],
        hasMore: true,
      }),
      page({
        latestSeq: 3,
        changes: [change({ seq: 2, resourceKind: "bot", resourceId: "bot-2" })],
        hasMore: true,
      }),
      page({
        latestSeq: 3,
        changes: [change({ seq: 3, resourceKind: "bot", resourceId: "bot-3" })],
        hasMore: false,
      }),
    ];
    const sinceSeqs: number[] = [];
    const invoke = async (_method: string, payload: unknown): Promise<unknown> => {
      sinceSeqs.push((payload as { readonly sinceSeq: number }).sinceSeq);
      return pages.shift();
    };
    const sync = createBotChangesSync({
      invoke,
      guard,
      getScope: () => ({ environmentId, selectedBotId: null }),
      onRelevantChanges: () => undefined,
      onResetRequired: () => undefined,
      maxPagesPerPoll: 2,
    });

    const first = await sync.pollNow();
    expect(first.pages).toBe(2);
    expect(first.cursor).toBe(2);
    expect(sinceSeqs).toEqual([0, 1]);
    const second = await sync.pollNow();
    expect(second.pages).toBe(1);
    expect(second.cursor).toBe(3);
    expect(sinceSeqs).toEqual([0, 1, 2]);
  });

  it("coalesces concurrent polls into one in-flight RPC", async () => {
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    const gate = deferred<BotChangesListView>();
    let calls = 0;
    const invoke = async (): Promise<unknown> => {
      calls += 1;
      return gate.promise;
    };
    const sync = createBotChangesSync({
      invoke,
      guard,
      getScope: () => ({ environmentId, selectedBotId: botOne }),
      onRelevantChanges: () => undefined,
      onResetRequired: () => undefined,
    });

    const first = sync.pollNow();
    const second = sync.pollNow();
    await flush();
    expect(calls).toBe(1);
    gate.resolve(
      page({
        latestSeq: 4,
        changes: [change({ seq: 4, resourceKind: "item", resourceId: "item-4" })],
      }),
    );
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(firstResult).toBe(secondResult);
    expect(sync.getCursor()).toBe(4);
  });

  it("discards a response whose environment epoch changed mid-flight", async () => {
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    const firstGate = deferred<BotChangesListView>();
    let calls = 0;
    const invoke = async (): Promise<unknown> => {
      calls += 1;
      if (calls === 1) return firstGate.promise;
      return page({
        latestSeq: 1,
        changes: [change({ seq: 1, resourceKind: "bot", resourceId: "bot-1" })],
      });
    };
    const relevant: Array<ReadonlyArray<BotResourceChangeView>> = [];
    let resets = 0;
    const sync = createBotChangesSync({
      invoke,
      guard,
      getScope: () => ({ environmentId: guard.state().environmentId, selectedBotId: botOne }),
      onRelevantChanges: (changes) => {
        relevant.push(changes);
      },
      onResetRequired: () => {
        resets += 1;
      },
    });

    const pending = sync.pollNow();
    await flush();
    guard.selectEnvironment(otherEnvironmentId);
    firstGate.resolve(
      page({
        latestSeq: 9,
        changes: [change({ seq: 9, resourceKind: "bot", resourceId: "bot-9" })],
      }),
    );
    const staleResult = await pending;
    expect(staleResult.stale).toBe(true);
    expect(staleResult.applied).toEqual([]);
    expect(staleResult.cursor).toBe(0);
    expect(sync.getCursor()).toBe(0);
    expect(guard.latestSeq()).toBe(0);
    expect(relevant).toEqual([]);
    expect(resets).toBe(0);

    // The next poll starts cleanly at 0 for the new environment.
    const freshResult = await sync.pollNow();
    expect(freshResult.stale).toBe(false);
    expect(freshResult.cursor).toBe(1);
    expect(guard.latestSeq()).toBe(1);
    expect(relevant).toHaveLength(1);
  });

  it("resets the cursor to 0 and reloads when resetRequired or the cursor is ahead", async () => {
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    const calls: InvokeCall[] = [];
    let resets = 0;
    let nextResponse: BotChangesListView = page({
      latestSeq: 5,
      changes: [],
      resetRequired: true,
    });
    const invoke = async (method: string, payload: unknown): Promise<unknown> => {
      calls.push({ method, payload: payload as InvokeCall["payload"] });
      return nextResponse;
    };
    const sync = createBotChangesSync({
      invoke,
      guard,
      getScope: () => ({ environmentId, selectedBotId: botOne }),
      onRelevantChanges: () => undefined,
      onResetRequired: () => {
        resets += 1;
      },
    });
    sync.observeSnapshotSeq(50);
    expect(sync.getCursor()).toBe(50);
    expect(guard.latestSeq()).toBe(50);

    const resetRequired = await sync.pollNow();
    expect(resetRequired.resetRequired).toBe(true);
    expect(resetRequired.cursor).toBe(0);
    expect(sync.getCursor()).toBe(0);
    expect(resets).toBe(1);
    expect(calls[0]?.payload.sinceSeq).toBe(50);

    // A cursor ahead of the database resets even if the server omitted resetRequired.
    sync.observeSnapshotSeq(10);
    nextResponse = page({ latestSeq: 3, changes: [], resetRequired: false });
    const ahead = await sync.pollNow();
    expect(ahead.resetRequired).toBe(true);
    expect(ahead.cursor).toBe(0);
    expect(resets).toBe(2);
    expect(calls[1]?.payload.sinceSeq).toBe(10);

    // Subsequent polling resumes from 0 and applies the new database's first change.
    nextResponse = page({
      latestSeq: 1,
      changes: [change({ seq: 1, resourceKind: "bot", resourceId: "bot-1", botId: null })],
      resetRequired: false,
    });
    const resumed = await sync.pollNow();
    expect(calls[2]?.payload.sinceSeq).toBe(0);
    expect(resumed.cursor).toBe(1);
    expect(resumed.resetRequired).toBe(false);
  });

  it("clears answered waits when another client resolves them", async () => {
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    guard.observeSnapshotSeq(4);
    const invoke = async (): Promise<unknown> =>
      page({
        latestSeq: 5,
        changes: [
          change({
            seq: 5,
            resourceKind: "wait",
            resourceId: "wait-answer-1",
            botId: botOne,
            version: 2,
          }),
        ],
      });
    const relevant: Array<ReadonlyArray<BotResourceChangeView>> = [];
    const sync = createBotChangesSync({
      invoke,
      guard,
      getScope: () => ({ environmentId, selectedBotId: botOne }),
      onRelevantChanges: (changes) => {
        relevant.push(changes);
      },
      onResetRequired: () => undefined,
    });
    sync.observeSnapshotSeq(4);
    const result = await sync.pollNow();
    expect(result.cursor).toBe(5);
    expect(relevant).toHaveLength(1);
    expect(relevant[0]).toEqual([
      expect.objectContaining({
        seq: 5,
        resourceKind: "wait",
        resourceId: "wait-answer-1",
        version: 2,
      }),
    ]);

    // Wait changes also refresh summary counts when another bot is selected.
    const otherGuard = createBotEnvironmentController();
    otherGuard.selectEnvironment(environmentId);
    otherGuard.observeSnapshotSeq(4);
    const otherRelevant: Array<ReadonlyArray<BotResourceChangeView>> = [];
    const otherSync = createBotChangesSync({
      invoke: async () =>
        page({
          latestSeq: 5,
          changes: [
            change({
              seq: 5,
              resourceKind: "wait",
              resourceId: "wait-answer-1",
              botId: botOne,
              version: 2,
            }),
          ],
        }),
      guard: otherGuard,
      getScope: () => ({ environmentId, selectedBotId: botTwo }),
      onRelevantChanges: (changes) => {
        otherRelevant.push(changes);
      },
      onResetRequired: () => undefined,
    });
    otherSync.observeSnapshotSeq(4);
    await otherSync.pollNow();
    expect(otherRelevant).toHaveLength(1);
  });

  it("reports transport errors through onError without advancing the cursor", async () => {
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    guard.observeSnapshotSeq(6);
    const errors: unknown[] = [];
    const sync = createBotChangesSync({
      invoke: async () => {
        throw new Error("socket closed");
      },
      guard,
      getScope: () => ({ environmentId, selectedBotId: botOne }),
      onRelevantChanges: () => undefined,
      onResetRequired: () => undefined,
      onError: (error) => {
        errors.push(error);
      },
    });
    sync.observeSnapshotSeq(6);
    const result = await sync.pollNow();
    expect(errors).toHaveLength(1);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.cursor).toBe(6);
    expect(sync.getCursor()).toBe(6);
  });

  it("backs off exponentially with jitter on consecutive poll errors and resets after success", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    let calls = 0;
    let failing = true;
    const sync = createBotChangesSync({
      invoke: async () => {
        calls += 1;
        if (failing) throw new Error("socket closed");
        return page({ latestSeq: 0, changes: [] });
      },
      guard,
      getScope: () => ({ environmentId, selectedBotId: botOne }),
      onRelevantChanges: () => undefined,
      onResetRequired: () => undefined,
      pollIntervalMs: 1000,
    });
    const stop = sync.start();
    expect(calls).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
    expect(BOT_CHANGES_SYNC_MAX_BACKOFF_MS).toBe(30_000);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(3999);
    expect(calls).toBe(3);
    failing = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(4);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(5);
    stop();
  });

  it("resumes incremental sync after a dropped socket without a manual refresh", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    let calls = 0;
    let connected = false;
    const relevant: Array<ReadonlyArray<BotResourceChangeView>> = [];
    const sync = createBotChangesSync({
      invoke: async () => {
        calls += 1;
        if (!connected) {
          // The mobile pool classifies a dropped socket this way; it must stay transient.
          throw botChangesSyncRpcError({
            message: "Socket closed",
            disabled: false,
            cause: { _tag: "RpcClientError", reason: { _tag: "SocketError" } },
          });
        }
        return page({
          latestSeq: 3,
          changes: [change({ seq: 3, resourceKind: "item", resourceId: "item-3" })],
        });
      },
      guard,
      getScope: () => ({ environmentId, selectedBotId: botOne }),
      onRelevantChanges: (changes) => {
        relevant.push(changes);
      },
      onResetRequired: () => undefined,
      pollIntervalMs: 1000,
    });
    sync.observeSnapshotSeq(2);
    const stop = sync.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
    expect(relevant).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    connected = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toBe(3);
    expect(sync.getCursor()).toBe(3);
    expect(guard.latestSeq()).toBe(3);
    expect(relevant).toHaveLength(1);
    expect(relevant[0]?.map((entry) => entry.seq)).toEqual([3]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(4);
    stop();
  });

  it("pauses polling on terminal auth or disabled errors and resumes on pollNow or resetCursor", async () => {
    vi.useFakeTimers();
    const guard = createBotEnvironmentController();
    guard.selectEnvironment(environmentId);
    let calls = 0;
    let terminal = true;
    const errors: Array<unknown> = [];
    const sync = createBotChangesSync({
      invoke: async () => {
        calls += 1;
        if (terminal) {
          const error = new Error("Bots are disabled on this server.");
          Object.assign(error, { _tag: "BotRuntimeError" });
          throw error;
        }
        return page({ latestSeq: 0, changes: [] });
      },
      guard,
      getScope: () => ({ environmentId, selectedBotId: botOne }),
      onRelevantChanges: () => undefined,
      onResetRequired: () => undefined,
      onError: (error) => {
        errors.push(error);
      },
      pollIntervalMs: 1000,
    });
    const stop = sync.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
    expect(errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(1);

    const failedAgain = await sync.pollNow();
    expect(calls).toBe(2);
    expect(failedAgain.error).toBeDefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(2);

    terminal = false;
    const resumed = await sync.pollNow();
    expect(resumed.error).toBeUndefined();
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(4);

    terminal = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(5);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(5);

    terminal = false;
    sync.resetCursor();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(6);
    stop();
  });
});

describe("bot plain-language status copy", () => {
  it("maps item, worker, connector, action and wait statuses and approval waits", () => {
    expect(isBotWorkerActiveRunStatus("running")).toBe(true);
    expect(isBotWorkerActiveRunStatus("waiting")).toBe(true);
    expect(isBotWorkerActiveRunStatus("idle")).toBe(false);

    expect(botItemStatusLabel("open")).toBe("Open");
    expect(botItemStatusLabel("planned")).toBe("Queued");
    expect(botItemStatusLabel("in_progress")).toBe("Working");
    expect(botItemStatusLabel("running")).toBe("Working");
    expect(botItemStatusLabel("waiting")).toBe("Waiting");
    expect(botItemStatusLabel("needs_you")).toBe("Needs you");
    expect(botItemStatusLabel("done")).toBe("Done");
    expect(botItemStatusLabel("completed")).toBe("Done");
    expect(botItemStatusLabel("cancelled")).toBe("Canceled");
    expect(botItemStatusLabel("canceled")).toBe("Canceled");
    expect(botItemStatusLabel("failed")).toBe("Failed");

    expect(botWorkerRunStatusLabel("running")).toBe("Working");
    expect(botWorkerRunStatusLabel("waiting")).toBe("Waiting");
    expect(botWorkerRunStatusLabel("idle")).toBe("Idle");
    expect(botWorkerRunStatusLabel("completed")).toBe("Done");
    expect(botWorkerRunStatusLabel("failed")).toBe("Failed");
    expect(botWorkerRunStatusLabel("unknown")).toBe("Status unavailable");

    expect(botConnectorStatusLabel("configured")).toBe("Connected");
    expect(botConnectorStatusLabel("paired")).toBe("Connected");
    expect(botConnectorStatusLabel("disconnected")).toBe("Disconnected");
    expect(botConnectorStatusLabel("revoked")).toBe("Removed");
    expect(botConnectorStatusLabel("error")).toBe("Needs attention");

    expect(botActionStatusLabel("pending")).toBe("Pending");
    expect(botActionStatusLabel("dispatched_unknown")).toBe("Dispatch unconfirmed");
    expect(botActionStatusLabel("frozen_unknown")).toBe("Frozen, unknown");
    expect(botActionStatusLabel("completed")).toBe("Completed");
    expect(botActionStatusLabel("cancelled")).toBe("Canceled");
    expect(botActionStatusLabel("rejected")).toBe("Rejected");

    expect(botWaitKindLabel("waiting_chat")).not.toContain("_");
    expect(botWaitKindLabel("owner_action")).not.toContain("_");
    expect(botWaitKindLabel("approval")).toBe("Approval");
    expect(botIsApprovalWaitKind("approval")).toBe(true);
    expect(botIsApprovalWaitKind("owner_action")).toBe(false);
    expect(botIsApprovalWaitKind("waiting_chat")).toBe(false);
  });

  it("builds the explicit Home re-bind draft and names why it is refused", () => {
    expect(
      buildBotHomeAuthorityRebindDraft({
        botId: " bot-1 ",
        expectedHomeMachineId: " machine-old ",
        homeMachineId: "machine-new",
      }),
    ).toEqual({
      ok: true,
      value: {
        botId: BotId.make("bot-1"),
        expectedHomeMachineId: "machine-old",
        homeMachineId: "machine-new",
      },
    });
    const refused = [
      {
        input: { botId: "bot-1", expectedHomeMachineId: " ", homeMachineId: "machine-new" },
        reason: "missing_expected",
      },
      {
        input: { botId: "bot-1", expectedHomeMachineId: "machine-old", homeMachineId: " " },
        reason: "missing_home",
      },
      {
        input: { botId: "bot-1", expectedHomeMachineId: "machine-a", homeMachineId: "machine-a" },
        reason: "unchanged",
      },
      {
        input: {
          botId: "bot-1",
          expectedHomeMachineId: "machine old",
          homeMachineId: "machine-new",
        },
        reason: "unsafe",
      },
    ] as const;
    for (const { input, reason } of refused) {
      expect(buildBotHomeAuthorityRebindDraft(input)).toEqual({ ok: false, reason });
      expect(botHomeAuthorityRebindFailureMessage(reason).length).toBeGreaterThan(0);
    }
    expect(
      recordedHomeMachineIdFromText(
        "Bot bot-1 is homed on machine-H; bot.homeFile.write may only rewrite its Home on machine-H.",
      ),
    ).toBe("machine-H");
    expect(
      recordedHomeMachineIdFromText("the recorded Home authority is machine-old, not machine-new"),
    ).toBe("machine-old");
    expect(isBotHomeAuthorityMismatchText("Bot bot-1 is homed on machine-H")).toBe(true);
    expect(isBotHomeAuthorityMismatchText("home_authority_mismatch")).toBe(true);
    expect(isBotHomeAuthorityMismatchText("socket closed")).toBe(false);
  });

  it("reads an undelivered result's conclusion and what delivery still owes", () => {
    expect(botUndeliveredResultStateLabel("success")).toBe("Finished");
    expect(botUndeliveredResultStateLabel("quiet")).toBe("Finished quietly");
    expect(botUndeliveredResultStateLabel("failed")).toBe("Failed");
    expect(botUndeliveredResultStateLabel("interrupted")).toBe("Interrupted");
    expect(botUndeliveredDeliveryLabel("owed")).toBe("Still owed to its chat");
    expect(botUndeliveredDeliveryLabel("waiting_for_review")).toContain("review");
    expect(botUndeliveredResultBody({ finalText: "  shipped  ", errorMessage: "boom" })).toBe(
      "shipped",
    );
    expect(botUndeliveredResultBody({ finalText: null, errorMessage: " boom " })).toBe("boom");
    expect(botUndeliveredResultBody({ finalText: " ", errorMessage: null })).toBeNull();
  });
});
