import {
  BotId,
  EnvironmentId,
  type BotChangesListView,
  type BotResourceChangeView,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createBotChangesSync, createBotEnvironmentController } from "./index.ts";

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
});
