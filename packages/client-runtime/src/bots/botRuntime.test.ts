import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotId } from "@t3tools/contracts/botMcp";
import type {
  BotChangesListView,
  BotResourceChangeView,
  BotWorkspaceSnapshotView,
} from "@t3tools/contracts/rpc";
import { describe, expect, it } from "vite-plus/test";

import {
  BOT_CHANGES_DEFAULT_LIMIT,
  BOT_CHANGES_MAX_LIMIT,
  BOT_WORKSPACE_WS_METHODS,
  createBotEnvironmentController,
  createBotIdempotencyRegistry,
  createBotRpcClientPool,
  isBotRpcTransportFailure,
  loadBotWorkspaceSnapshot,
  nextBotChangesCursor,
  normalizeBotChangesLimit,
  normalizeBotRpcSocketUrl,
  pollBotChanges,
  shouldResetBotChangesCursor,
} from "./index.ts";

const environmentId = EnvironmentId.make("environment:bot-runtime-test");
const otherEnvironmentId = EnvironmentId.make("environment:bot-runtime-other");
const botOne = BotId.make("bot-1");
const botTwo = BotId.make("bot-2");
const T0 = "2026-12-22T00:00:00.000Z";

const resourceChange = (input: {
  readonly seq: number;
  readonly resourceKind?: string;
  readonly resourceId: string;
  readonly version?: number;
  readonly deleted?: boolean;
}): BotResourceChangeView => ({
  seq: input.seq,
  resourceKind: input.resourceKind ?? "bot",
  resourceId: input.resourceId,
  botId: BotId.make(input.resourceId),
  version: input.version ?? 1,
  deleted: input.deleted ?? false,
  createdAt: T0,
});

type TestConnection = Record<string, never>;
type TestClient = { readonly id: number };
type TestFailure = { readonly message: string };

const transportFailure = (): unknown => ({
  _tag: "RpcClientError",
  reason: { _tag: "SocketReadError", cause: "socket closed" },
});

const applicationFailure = (): unknown => ({
  _tag: "BotConflictError",
  message: "The item changed under you.",
});

/**
 * Lets the pool's own continuations run without timers: opening a socket, attaching callers and
 * evicting all settle on the microtask queue.
 */
const flush = async (): Promise<void> => {
  for (let hop = 0; hop < 20; hop += 1) await Promise.resolve();
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function makePool(
  options: {
    readonly socketUrl?: () => string;
    readonly authKey?: () => string | undefined;
  } = {},
) {
  const opened: number[] = [];
  const closed: number[] = [];
  let nextId = 0;
  const pool = createBotRpcClientPool<TestConnection, TestClient, TestFailure>({
    resolveConnection: async () => ({
      ok: true,
      connection: {},
      wsUrl: options.socketUrl?.() ?? "wss://bots.test/ws?wsTicket=ticket-1",
      authKey: options.authKey?.() ?? "authorization: one",
    }),
    openClient: async () => {
      nextId += 1;
      const id = nextId;
      opened.push(id);
      return { rpcClient: { id }, close: async () => void closed.push(id) };
    },
    classifyFailure: (error) => ({
      message:
        typeof error === "object" && error !== null
          ? String((error as { readonly _tag?: unknown })._tag)
          : String(error),
    }),
    isTransportFailure: isBotRpcTransportFailure,
  });
  return { pool, opened, closed };
}

describe("normalizeBotRpcSocketUrl", () => {
  it("strips the per-connection credentials and sorts the remaining parameters", () => {
    expect(
      normalizeBotRpcSocketUrl(
        "wss://bots.test/ws?wsTicket=ticket-1&surface=web&dpop=proof&b=2&a=1",
      ),
    ).toBe("wss://bots.test/ws?a=1&b=2&surface=web");
    expect(normalizeBotRpcSocketUrl("wss://bots.test/ws?wsTicket=one")).toBe(
      normalizeBotRpcSocketUrl("wss://bots.test/ws?wsTicket=two"),
    );
    expect(normalizeBotRpcSocketUrl("wss://bots.test/ws?wsTicket=one")).not.toBe(
      normalizeBotRpcSocketUrl("wss://bots.test/other?wsTicket=one"),
    );
  });
});

describe("isBotRpcTransportFailure", () => {
  it("recognises socket failures, including nested causes, and not application errors", () => {
    expect(isBotRpcTransportFailure(transportFailure())).toBe(true);
    expect(
      isBotRpcTransportFailure({ _tag: "RpcClientError", cause: { _tag: "SocketError" } }),
    ).toBe(true);
    expect(isBotRpcTransportFailure(applicationFailure())).toBe(false);
    expect(isBotRpcTransportFailure(new Error("boom"))).toBe(false);
    expect(isBotRpcTransportFailure(null)).toBe(false);
  });
});

describe("createBotRpcClientPool", () => {
  it("opens once for five concurrent calls and keeps the entry for later calls", async () => {
    const { pool, opened, closed } = makePool();
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () => pool.run(environmentId, async (client) => client.id)),
    );
    expect(concurrent).toEqual([
      { ok: true, value: 1 },
      { ok: true, value: 1 },
      { ok: true, value: 1 },
      { ok: true, value: 1 },
      { ok: true, value: 1 },
    ]);
    expect(opened).toEqual([1]);

    const sequential = await pool.run(environmentId, async (client) => client.id);
    expect(sequential).toEqual({ ok: true, value: 1 });
    expect(opened).toEqual([1]);
    expect(closed).toEqual([]);
    expect(pool.inspect()).toHaveLength(1);
    expect(pool.inspect()[0]).toMatchObject({ refCount: 0, evicted: false, closed: false });

    await pool.dispose();
    expect(closed).toEqual([1]);
    expect(pool.inspect()).toHaveLength(0);
  });

  it("drains an evicted socket instead of closing it under an active caller", async () => {
    const { pool, opened, closed } = makePool();
    const gateA = deferred<void>();
    const gateB = deferred<void>();
    const gateC = deferred<void>();

    const callerA = pool.run(environmentId, async () => {
      await gateA.promise;
      throw transportFailure();
    });
    const callerB = pool.run(environmentId, async (client) => {
      await gateB.promise;
      return client.id;
    });
    await flush();
    expect(opened).toEqual([1]);

    gateA.resolve();
    const failed = await callerA;
    expect(failed.ok).toBe(false);
    // The failing caller evicted the entry, but B is still using it, so nothing closed yet.
    expect(closed).toEqual([]);
    expect(pool.inspect()[0]).toMatchObject({ refCount: 1, evicted: true, closed: false });

    // A new caller opens a fresh socket; the evicted one is no longer in the map.
    const callerC = pool.run(environmentId, async (client) => {
      await gateC.promise;
      return client.id;
    });
    await flush();
    expect(opened).toEqual([1, 2]);

    gateB.resolve();
    expect(await callerB).toEqual({ ok: true, value: 1 });
    // B was the last caller holding the evicted socket: it closes exactly once.
    expect(closed).toEqual([1]);

    gateC.resolve();
    expect(await callerC).toEqual({ ok: true, value: 2 });
    expect(closed).toEqual([1]);

    const reused = await pool.run(environmentId, async (client) => client.id);
    expect(reused).toEqual({ ok: true, value: 2 });
    expect(opened).toEqual([1, 2]);

    await pool.dispose();
    expect(closed).toEqual([1, 2]);
  });

  it("keeps a healthy socket pooled after an application-level error", async () => {
    const { pool, opened, closed } = makePool();
    const rejected = await pool.run(environmentId, async () => {
      throw applicationFailure();
    });
    expect(rejected.ok).toBe(false);
    expect(opened).toEqual([1]);
    expect(closed).toEqual([]);
    expect(pool.inspect()[0]).toMatchObject({ refCount: 0, evicted: false, closed: false });

    const next = await pool.run(environmentId, async (client) => client.id);
    expect(next).toEqual({ ok: true, value: 1 });
    expect(opened).toEqual([1]);

    await pool.dispose();
    expect(closed).toEqual([1]);
  });

  it("reuses an entry across ticket rotation and evicts on a URL or credential change", async () => {
    let ticket = 0;
    let socketUrl = "wss://bots.test/ws";
    let authKey = "authorization: one";
    const { pool, opened, closed } = makePool({
      socketUrl: () => {
        ticket += 1;
        return `${socketUrl}?wsTicket=ticket-${ticket}`;
      },
      authKey: () => authKey,
    });

    expect(await pool.run(environmentId, async (client) => client.id)).toEqual({
      ok: true,
      value: 1,
    });
    expect(await pool.run(environmentId, async (client) => client.id)).toEqual({
      ok: true,
      value: 1,
    });
    expect(opened).toEqual([1]);
    expect(closed).toEqual([]);

    socketUrl = "wss://bots.test/other";
    expect(await pool.run(environmentId, async (client) => client.id)).toEqual({
      ok: true,
      value: 2,
    });
    expect(opened).toEqual([1, 2]);
    expect(closed).toEqual([1]);

    authKey = "authorization: two";
    expect(await pool.run(environmentId, async (client) => client.id)).toEqual({
      ok: true,
      value: 3,
    });
    expect(opened).toEqual([1, 2, 3]);
    expect(closed).toEqual([1, 2]);

    await pool.dispose();
    expect(closed).toEqual([1, 2, 3]);
  });

  it("drains an active entry on dispose and closes it once when the caller finishes", async () => {
    const { pool, opened, closed } = makePool();
    const gate = deferred<void>();
    const caller = pool.run(environmentId, async (client) => {
      await gate.promise;
      return client.id;
    });
    await flush();
    expect(opened).toEqual([1]);

    await pool.dispose();
    expect(closed).toEqual([]);
    expect(pool.inspect()[0]).toMatchObject({ refCount: 1, evicted: true, closed: false });

    gate.resolve();
    expect(await caller).toEqual({ ok: true, value: 1 });
    expect(closed).toEqual([1]);

    await pool.dispose();
    expect(closed).toEqual([1]);
  });

  it("never runs use on a socket that finished opening after dispose", async () => {
    const gate = deferred<void>();
    const opened: number[] = [];
    const closed: number[] = [];
    const used: number[] = [];
    const pool = createBotRpcClientPool<TestConnection, TestClient, TestFailure>({
      resolveConnection: async () => ({
        ok: true,
        connection: {},
        wsUrl: "wss://bots.test/ws?wsTicket=ticket-1",
        authKey: "authorization: one",
      }),
      openClient: async () => {
        await gate.promise;
        const id = opened.length + 1;
        opened.push(id);
        return { rpcClient: { id }, close: async () => void closed.push(id) };
      },
      classifyFailure: (error) => ({
        message: error instanceof Error ? error.message : String(error),
      }),
      isTransportFailure: isBotRpcTransportFailure,
    });

    const call = pool.run(environmentId, async (client) => {
      used.push(client.id);
      return client.id;
    });
    await flush();
    expect(opened).toEqual([]);

    const disposal = pool.dispose();
    gate.resolve();
    const disposedCall = await call;
    await disposal;

    expect(disposedCall.ok).toBe(false);
    expect(disposedCall.ok ? null : disposedCall.error.message).toContain("disposed");
    expect(used).toEqual([]);
    expect(opened).toEqual([1]);
    expect(closed).toEqual([1]);
    expect(pool.inspect()).toEqual([]);
  });

  it("drains a socket a URL change evicted while it was still opening", async () => {
    const gate = deferred<void>();
    const opened: number[] = [];
    const closed: number[] = [];
    let socketUrl = "wss://bots.test/one";
    const usedWhileClosed: boolean[] = [];
    const pool = createBotRpcClientPool<TestConnection, TestClient, TestFailure>({
      resolveConnection: async () => ({
        ok: true,
        connection: {},
        wsUrl: socketUrl,
        authKey: "authorization: one",
      }),
      openClient: async () => {
        const id = opened.length + 1;
        opened.push(id);
        if (id === 1) await gate.promise;
        return { rpcClient: { id }, close: async () => void closed.push(id) };
      },
      classifyFailure: (error) => ({
        message: error instanceof Error ? error.message : String(error),
      }),
      isTransportFailure: isBotRpcTransportFailure,
    });

    const first = pool.run(environmentId, async (client) => {
      usedWhileClosed.push(closed.includes(client.id));
      return client.id;
    });
    await flush();
    expect(opened).toEqual([1]);

    socketUrl = "wss://bots.test/two";
    const second = pool.run(environmentId, async (client) => client.id);
    expect(await second).toEqual({ ok: true, value: 2 });
    // The evicted entry stays open for the caller that attached before its open resolved.
    expect(closed).toEqual([]);

    gate.resolve();
    expect(await first).toEqual({ ok: true, value: 1 });
    expect(usedWhileClosed).toEqual([false]);
    // The last caller to leave an evicted entry closes it exactly once.
    expect(closed).toEqual([1]);

    await pool.dispose();
    expect(closed).toEqual([1, 2]);
  });
});

describe("createBotEnvironmentController", () => {
  it("rejects a delayed answer from an environment the user already left", () => {
    const controller = createBotEnvironmentController();
    const firstA = controller.selectEnvironment(environmentId);
    const pendingFromFirstA = controller.beginRequest({
      environmentId,
      resourceKey: "workspace",
    });

    const selectedB = controller.selectEnvironment(otherEnvironmentId);
    const pendingFromB = controller.beginRequest({
      environmentId: otherEnvironmentId,
      resourceKey: "workspace",
    });
    expect(selectedB.epoch).toBe(firstA.epoch + 1);
    expect(controller.state()).toMatchObject({
      environmentId: otherEnvironmentId,
      epoch: selectedB.epoch,
      selectedBotId: null,
    });

    const secondA = controller.selectEnvironment(environmentId);
    expect(secondA.epoch).toBe(selectedB.epoch + 1);
    // The answer (or a delayed failure) from the first A epoch and from B is stale.
    expect(controller.canApplyResult(pendingFromFirstA)).toBe(false);
    expect(controller.canApplyResult(pendingFromB)).toBe(false);

    let failureNotice: string | null = null;
    const applyFailure = (token: typeof pendingFromB, message: string): boolean => {
      if (!controller.canApplyResult(token)) return false;
      failureNotice = message;
      return true;
    };
    expect(applyFailure(pendingFromB, "environment B disconnected")).toBe(false);
    expect(failureNotice).toBeNull();
    expect(applyFailure(pendingFromFirstA, "the first A socket closed")).toBe(false);
    expect(failureNotice).toBeNull();

    const freshA = controller.beginRequest({ environmentId, resourceKey: "workspace" });
    expect(controller.canApplyResult(freshA)).toBe(true);
    expect(controller.markApplied(freshA)).toBe(true);
    // After the fresh A result applied, the old A answer stays rejected and A's state stands.
    expect(controller.canApplyResult(pendingFromFirstA)).toBe(false);
    expect(controller.state()).toMatchObject({
      environmentId,
      epoch: secondA.epoch,
    });
  });

  it("rejects a delayed workspace for a bot the user already left", () => {
    const controller = createBotEnvironmentController();
    controller.selectEnvironment(environmentId);

    controller.selectBot(botOne);
    const firstBotOne = controller.beginRequest({
      environmentId,
      botId: botOne,
      resourceKey: "workspace:bot-1",
    });
    controller.selectBot(botTwo);
    const pendingBotTwo = controller.beginRequest({
      environmentId,
      botId: botTwo,
      resourceKey: "workspace:bot-2",
    });
    controller.selectBot(botOne);
    const secondBotOne = controller.beginRequest({
      environmentId,
      botId: botOne,
      resourceKey: "workspace:bot-1",
    });

    expect(controller.canApplyResult(pendingBotTwo)).toBe(false);
    expect(controller.canApplyResult(secondBotOne)).toBe(true);
    expect(controller.markApplied(secondBotOne)).toBe(true);
    expect(controller.canApplyResult(firstBotOne)).toBe(false);
    expect(controller.state().selectedBotId).toBe(botOne);
  });

  it("rejects a Bot 1 -> Bot 2 -> Bot 1 answer that arrives before the newer one", () => {
    const controller = createBotEnvironmentController();
    controller.selectEnvironment(environmentId);
    controller.selectBot(botOne);
    const firstBotOne = controller.beginRequest({
      environmentId,
      botId: botOne,
      resourceKey: "workspace:bot-1",
    });
    controller.selectBot(botTwo);
    controller.selectBot(botOne);
    const secondBotOne = controller.beginRequest({
      environmentId,
      botId: botOne,
      resourceKey: "workspace:bot-1",
    });

    // The first read arrives before the second resolves; it must not land on the re-selected bot.
    expect(controller.canApplyResult(firstBotOne)).toBe(false);
    expect(controller.canApplyResult(secondBotOne)).toBe(true);
    expect(controller.markApplied(secondBotOne)).toBe(true);
  });

  it("resets the environment-scoped cursor and tombstones when the environment changes", () => {
    const controller = createBotEnvironmentController();
    controller.selectEnvironment(environmentId);
    const fromFirstEnvironment = controller.applyBotChanges([
      resourceChange({ seq: 500, resourceId: "bot-shared-id", deleted: true }),
    ]);
    expect(fromFirstEnvironment.latestSeq).toBe(500);
    expect(controller.isDeleted("bot", "bot-shared-id")).toBe(true);

    controller.selectEnvironment(otherEnvironmentId);
    expect(controller.latestSeq()).toBe(0);

    // The second environment's first change is not behind environment A's 500, and A's tombstone
    // must not prune the same bot id, which is a different record in this environment.
    const fromSecondEnvironment = controller.applyBotChanges([
      resourceChange({ seq: 12, resourceId: "bot-shared-id" }),
    ]);
    expect(fromSecondEnvironment.applied).toHaveLength(1);
    expect(fromSecondEnvironment.latestSeq).toBe(12);
    const snapshot = { changeSeq: 12, bot: { botId: "bot-shared-id" }, chats: [], items: [] };
    expect(controller.pruneSnapshot(snapshot)).toBe(snapshot);
    expect(controller.isDeleted("bot", "bot-shared-id")).toBe(false);
  });

  it("prunes a deleted bot and refuses to resurrect it from a stale snapshot", () => {
    const controller = createBotEnvironmentController();
    const applied = controller.applyBotChanges([
      resourceChange({ seq: 7, resourceId: "bot-1", deleted: true }),
    ]);
    expect(applied.deleted.bots).toEqual(["bot-1"]);
    expect(applied.applied).toHaveLength(1);
    expect(applied.latestSeq).toBe(7);
    expect(controller.latestSeq()).toBe(7);
    expect(controller.isDeleted("bot", "bot-1")).toBe(true);

    const stale = {
      changeSeq: 5,
      bot: { botId: "bot-1" },
      chats: [{ chatId: "chat-1" }],
      items: [{ itemId: "item-1" }],
    };
    expect(controller.pruneSnapshot(stale)).toBeNull();

    const replay = controller.applyBotChanges([
      resourceChange({ seq: 6, resourceId: "bot-1", deleted: true }),
    ]);
    expect(replay.applied).toEqual([]);
    expect(replay.skipped).toHaveLength(1);

    const current = { changeSeq: 9, bot: { botId: "bot-2" }, chats: [], items: [] };
    expect(controller.pruneSnapshot(current)).toBe(current);

    controller.markResourceDeleted("chat", "chat-2", 8, 1);
    const pruned = controller.pruneSnapshot({
      changeSeq: 6,
      bot: { botId: "bot-2" },
      chats: [{ chatId: "chat-2" }, { chatId: "chat-3" }],
      items: [{ itemId: "item-1" }],
    });
    expect(pruned?.chats).toEqual([{ chatId: "chat-3" }]);
    expect(pruned?.items).toEqual([{ itemId: "item-1" }]);
  });
});

describe("createBotIdempotencyRegistry", () => {
  it("reuses one key per intent until it is acknowledged and then mints a new one", () => {
    let minted = 0;
    const registry = createBotIdempotencyRegistry({ createId: () => `request-${(minted += 1)}` });

    const first = registry.clientRequestIdFor("bot.create", "draft:release bot");
    expect(first).toBe("request-1");
    expect(registry.clientRequestIdFor("bot.create", "draft:release bot")).toBe(first);
    expect(registry.peek("bot.create", "draft:release bot")).toBe(first);
    expect(registry.pendingIntents()).toEqual(["bot.create:draft:release bot"]);

    const otherIntent = registry.clientRequestIdFor("bot.create", "draft:other bot");
    expect(otherIntent).not.toBe(first);

    registry.acknowledge("bot.create", "draft:release bot");
    expect(registry.peek("bot.create", "draft:release bot")).toBeNull();
    const afterAck = registry.clientRequestIdFor("bot.create", "draft:release bot");
    expect(afterAck).not.toBe(first);

    registry.clear();
    expect(registry.pendingIntents()).toEqual([]);
    expect(registry.clientRequestIdFor("bot.create", "draft:release bot")).not.toBe(afterAck);
    expect(otherIntent).toBe("request-2");
  });
});

describe("bot workspace loader", () => {
  it("sends one workspace read and one change poll with the contract method names", async () => {
    const calls: Array<{ readonly method: string; readonly payload: unknown }> = [];
    const snapshot = {
      changeSeq: 12,
      bot: { botId: "bot-1" },
      homeChat: { chatId: "chat-1", threadId: "thread-1" },
      chats: [],
      items: [],
      itemCommentsByItemId: {},
      waits: [],
      workers: [],
      now: { needsYou: 0, working: 0, needs: [], passiveWaits: [] },
      automations: [],
      connectors: [],
      groups: [],
      switchStatus: null,
    } as unknown as BotWorkspaceSnapshotView;
    const page = { latestSeq: 12, changes: [], resetRequired: false };
    const invoke = async (method: string, payload: unknown): Promise<unknown> => {
      calls.push({ method, payload });
      return method === BOT_WORKSPACE_WS_METHODS.workspaceGet ? snapshot : page;
    };

    const loaded = await loadBotWorkspaceSnapshot(invoke, { botId: botOne });
    expect(loaded).toBe(snapshot);
    expect(calls).toEqual([{ method: "bots.workspace.get", payload: { botId: "bot-1" } }]);
    expect(BOT_WORKSPACE_WS_METHODS.workspaceGet).toBe("bots.workspace.get");
    expect(BOT_WORKSPACE_WS_METHODS.changesList).toBe("bots.changes.list");

    const changes = await pollBotChanges(invoke, { sinceSeq: 12 });
    expect(changes).toBe(page);
    expect(nextBotChangesCursor(changes)).toBe(12);
    expect(shouldResetBotChangesCursor(changes)).toBe(false);
    expect(calls[1]).toEqual({
      method: "bots.changes.list",
      payload: { sinceSeq: 12, limit: BOT_CHANGES_DEFAULT_LIMIT },
    });

    expect(normalizeBotChangesLimit(undefined)).toBe(BOT_CHANGES_DEFAULT_LIMIT);
    expect(normalizeBotChangesLimit(10_000)).toBe(BOT_CHANGES_MAX_LIMIT);
    expect(normalizeBotChangesLimit(0)).toBe(1);
    expect(normalizeBotChangesLimit(Number.NaN)).toBe(BOT_CHANGES_DEFAULT_LIMIT);
  });

  it("never jumps a truncated page to the watermark, which would skip its unread changes", () => {
    const changes = Array.from({ length: BOT_CHANGES_DEFAULT_LIMIT }, (_, index) =>
      resourceChange({ seq: index + 1, resourceId: `bot-${index + 1}` }),
    );
    const truncated: BotChangesListView = { latestSeq: 300, changes, resetRequired: false };
    expect(nextBotChangesCursor(truncated)).toBe(BOT_CHANGES_DEFAULT_LIMIT);
    expect(nextBotChangesCursor({ latestSeq: 300, changes: [], resetRequired: false })).toBe(300);
    expect(
      nextBotChangesCursor({
        latestSeq: 300,
        changes: [resourceChange({ seq: 7, resourceId: "bot-7" })],
        resetRequired: true,
      }),
    ).toBe(0);
  });
});
