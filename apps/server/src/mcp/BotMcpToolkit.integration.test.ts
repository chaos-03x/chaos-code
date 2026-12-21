import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer } from "effect/ai";

import * as BotDatabase from "../bots/persistence/BotDatabase.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("env-bot-mcp");
const providerInstanceId = ProviderInstanceId.make("codex");
const boundThreadId = ThreadId.make("thread-bot-bound");
const boundProviderSessionId = "session-bot-bound";

const memoryPath = "memory/notes.md";

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bot-mcp-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const threadScope = (
  threadId: ThreadId,
  providerSessionId: string,
  instanceId: ProviderInstanceId = providerInstanceId,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "bot-mcp-test",
  thread: {
    threadId,
    providerSessionId,
    providerInstanceId: instanceId,
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"] as const),
});

const boundScope = threadScope(boundThreadId, boundProviderSessionId);

const layerHarness = (stateDir: string) =>
  McpHttpServer.layerBotToolkit.pipe(
    Layer.provideMerge(
      BotDatabase.layerBotDatabase(stateDir).pipe(Layer.provide(NodeServices.layer)),
    ),
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(NodeCrypto.layer),
  );

const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text"
    ? (JSON.parse(text.text) as Record<string, unknown>)
    : undefined;
};

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-mcp-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const seededAt = "2026-01-01T00:00:00.000Z";

const seedBot = (botId: string, activeEpoch = 1) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
          INSERT INTO bots (bot_id, name, created_at, updated_at, active_epoch)
          VALUES (${botId}, ${botId}, ${seededAt}, ${seededAt}, ${activeEpoch})
        `,
      ),
    );
  });

const bindSession = (options: {
  readonly botId: string;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly instanceId?: ProviderInstanceId;
  readonly epoch?: number;
}) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const instanceId = options.instanceId ?? providerInstanceId;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
          INSERT INTO bot_session_bindings (
            bot_id,
            session_id,
            created_at,
            environment_id,
            thread_id,
            provider_instance_id,
            provider_session_id,
            epoch
          )
          VALUES (
            ${options.botId},
            ${options.providerSessionId},
            ${seededAt},
            ${environmentId},
            ${options.threadId},
            ${instanceId},
            ${options.providerSessionId},
            ${options.epoch ?? 1}
          )
        `,
      ),
    );
  });

const setActiveEpoch = (botId: string, activeEpoch: number) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`UPDATE bots SET active_epoch = ${activeEpoch} WHERE bot_id = ${botId}`,
      ),
    );
  });

const countRevisions = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM bot_memory_revisions WHERE bot_id = ${botId}
        `,
      ),
    );
    return rows[0]?.count ?? 0;
  });

it.effect("a bound session writes and reads bot memory with baseVersion checks", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const written = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "write-1", path: memoryPath, content: "first" },
        boundScope,
      );
      expect(written.isError).toBe(false);
      expect(written.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 1,
        content: "first",
        epoch: 1,
        replayed: false,
      });

      const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(read.isError).toBe(false);
      expect(read.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 1,
        content: "first",
        epoch: 1,
      });

      const stale = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "write-stale",
          path: memoryPath,
          content: "second",
          baseVersion: 0,
        },
        boundScope,
      );
      expect(stale.isError).toBe(true);
      expect(declaredFailure(stale)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const updated = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "write-2",
          path: memoryPath,
          content: "second",
          baseVersion: 1,
        },
        boundScope,
      );
      expect(updated.isError).toBe(false);
      expect(updated.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 2,
        content: "second",
        replayed: false,
      });

      const readUpdated = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(readUpdated.isError).toBe(false);
      expect(readUpdated.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 2,
        content: "second",
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("replays the same clientRequestId after reopen without a duplicate revision", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const written = yield* callTool(
          "bot_memory_write",
          { clientRequestId: "persist-1", path: memoryPath, content: "durable" },
          boundScope,
        );
        expect(written.isError).toBe(false);
        expect(written.structuredContent).toMatchObject({
          botId: "bot-1",
          revision: 1,
          content: "durable",
          replayed: false,
        });
        const db = yield* BotDatabase.BotDatabase;
        yield* db.close;
      }).pipe(Effect.provide(layerHarness(stateDir)));

      yield* Effect.gen(function* () {
        const replay = yield* callTool(
          "bot_memory_write",
          { clientRequestId: "persist-1", path: memoryPath, content: "durable" },
          boundScope,
        );
        expect(replay.isError).toBe(false);
        expect(replay.structuredContent).toMatchObject({
          botId: "bot-1",
          path: memoryPath,
          revision: 1,
          content: "durable",
          epoch: 1,
          replayed: true,
        });

        const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
        expect(read.isError).toBe(false);
        expect(read.structuredContent).toMatchObject({
          botId: "bot-1",
          revision: 1,
          content: "durable",
        });
        expect(yield* countRevisions("bot-1")).toBe(1);
      }).pipe(Effect.provide(layerHarness(stateDir)));
    }),
  ),
);

it.effect("rejects reusing a clientRequestId for different content", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const first = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "dup-key", path: memoryPath, content: "alpha" },
        boundScope,
      );
      expect(first.isError).toBe(false);

      const conflict = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "dup-key", path: memoryPath, content: "beta" },
        boundScope,
      );
      expect(conflict.isError).toBe(true);
      expect(declaredFailure(conflict)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });
      expect(JSON.stringify(declaredFailure(conflict))).toContain("dup-key");

      const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(read.structuredContent).toMatchObject({ revision: 1, content: "alpha" });
      expect(yield* countRevisions("bot-1")).toBe(1);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("rejects unbound threads and mismatched session credentials", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const ordinaryScope = threadScope(ThreadId.make("thread-ordinary"), "session-ordinary");
      const unboundRead = yield* callTool("bot_memory_read", { path: memoryPath }, ordinaryScope);
      expect(unboundRead.isError).toBe(true);
      expect(declaredFailure(unboundRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const unboundWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "unbound-write", path: memoryPath, content: "nope" },
        ordinaryScope,
      );
      expect(unboundWrite.isError).toBe(true);
      expect(declaredFailure(unboundWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const mismatchedInstance = threadScope(
        boundThreadId,
        boundProviderSessionId,
        ProviderInstanceId.make("claude"),
      );
      const instanceRead = yield* callTool(
        "bot_memory_read",
        { path: memoryPath },
        mismatchedInstance,
      );
      expect(instanceRead.isError).toBe(true);
      expect(declaredFailure(instanceRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const mismatchedSession = threadScope(boundThreadId, "session-someone-else");
      const sessionWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "wrong-session", path: memoryPath, content: "nope" },
        mismatchedSession,
      );
      expect(sessionWrite.isError).toBe(true);
      expect(declaredFailure(sessionWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const outsideClient: McpInvocationContext.McpInvocationScope = {
        environmentId,
        requestNamespace: "outside-client",
        thread: undefined,
        client: { sessionId: "outside", label: "CLI", access: "full-access" },
        issuedAt: 0,
        capabilities: new Set(["orchestration"] as const),
      };
      const outsideRead = yield* callTool("bot_memory_read", { path: memoryPath }, outsideClient);
      expect(outsideRead.isError).toBe(true);
      expect(declaredFailure(outsideRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "thread_credential_required",
      });

      expect(yield* countRevisions("bot-1")).toBe(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("rejects stale epoch bindings after the bot's active epoch advances", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1", 1);
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
        epoch: 1,
      });

      const accepted = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "epoch-1", path: memoryPath, content: "before" },
        boundScope,
      );
      expect(accepted.isError).toBe(false);

      const expectedEpochMismatch = yield* callTool(
        "bot_memory_read",
        { path: memoryPath, expectedEpoch: 2 },
        boundScope,
      );
      expect(expectedEpochMismatch.isError).toBe(true);
      expect(declaredFailure(expectedEpochMismatch)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      yield* setActiveEpoch("bot-1", 2);

      const staleRead = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(staleRead.isError).toBe(true);
      expect(declaredFailure(staleRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const staleWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "epoch-2", path: memoryPath, content: "after" },
        boundScope,
      );
      expect(staleWrite.isError).toBe(true);
      expect(declaredFailure(staleWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      expect(yield* countRevisions("bot-1")).toBe(1);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("rejects a mismatched botId claim and keeps each bot's memory isolated", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const secondThreadId = ThreadId.make("thread-bot-two");
      const secondSessionId = "session-bot-two";
      const secondScope = threadScope(secondThreadId, secondSessionId);

      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* seedBot("bot-2");
      yield* bindSession({
        botId: "bot-2",
        threadId: secondThreadId,
        providerSessionId: secondSessionId,
      });

      const secondPath = "memory/second.md";
      const secondWritten = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "second-1", path: secondPath, content: "bot-2 secret" },
        secondScope,
      );
      expect(secondWritten.isError).toBe(false);
      expect(secondWritten.structuredContent).toMatchObject({
        botId: "bot-2",
        revision: 1,
        content: "bot-2 secret",
      });

      const spoofedRead = yield* callTool(
        "bot_memory_read",
        { path: secondPath, botId: "bot-2" },
        boundScope,
      );
      expect(spoofedRead.isError).toBe(true);
      expect(declaredFailure(spoofedRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const spoofedWrite = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "spoof-1",
          path: secondPath,
          content: "hijacked",
          botId: "bot-2",
        },
        boundScope,
      );
      expect(spoofedWrite.isError).toBe(true);
      expect(declaredFailure(spoofedWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const isolatedRead = yield* callTool("bot_memory_read", { path: secondPath }, boundScope);
      expect(isolatedRead.isError).toBe(false);
      expect(isolatedRead.structuredContent).toMatchObject({
        botId: "bot-1",
        revision: 0,
        content: null,
      });

      const secondRead = yield* callTool("bot_memory_read", { path: secondPath }, secondScope);
      expect(secondRead.isError).toBe(false);
      expect(secondRead.structuredContent).toMatchObject({
        botId: "bot-2",
        revision: 1,
        content: "bot-2 secret",
      });
      expect(yield* countRevisions("bot-2")).toBe(1);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);
