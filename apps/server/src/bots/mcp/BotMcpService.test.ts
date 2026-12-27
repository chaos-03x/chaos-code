import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotMcpService from "./BotMcpService.ts";

const environmentId = EnvironmentId.make("env-service-test");
const providerInstanceId = ProviderInstanceId.make("codex");
const threadId = ThreadId.make("thread-service");
const providerSessionId = "session-service";
const seededAt = "2027-01-01T00:00:00.000Z";

const scopeFor = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: providerSessionId,
  thread: { threadId, providerSessionId, providerInstanceId },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
});

const serviceLayer = () => {
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const base = BotDatabase.layerBotDatabaseFromSqlClient({
    stateDir: "/tmp/bot-mcp-service-test",
    dbPath: ":memory:",
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  }).pipe(Layer.provideMerge(sqlite));
  return Layer.mergeAll(base, BotMcpService.layer.pipe(Layer.provide(base)));
};

const seedBoundBot = (options?: { readonly sessionMode?: "look_around" | "reply_only" }) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO bots (bot_id, name, created_at, updated_at, active_epoch, status)
            VALUES ('bot-1', 'Service Bot', ${seededAt}, ${seededAt}, 1, 'active')
          `;
          yield* sql`
            INSERT INTO chats (
              chat_id, bot_id, kind, title, status, metadata_json, created_epoch, created_at, updated_at
            ) VALUES (
              'chat-1', 'bot-1', 'home', 'Home', 'open', '{}', 1, ${seededAt}, ${seededAt}
            )
          `;
          yield* sql`
            INSERT INTO chat_bindings (
              chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
              is_current, failure_json, created_at, updated_at
            ) VALUES (
              'chat-1', 1, 'bot-1', ${String(environmentId)}, ${String(threadId)}, 'ready',
              NULL, 1, NULL, ${seededAt}, ${seededAt}
            )
          `;
          yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
            botId: "bot-1",
            environmentId,
            threadId,
            providerInstanceId,
            providerSessionId,
            bindingId: "chat:chat-1:g1",
            botEpoch: 1,
            roleKind: "conversation",
            controlVersion: 0,
            ...(options?.sessionMode === undefined ? {} : { sessionMode: options.sessionMode }),
          });
        }),
      ),
    );
  });

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);

const isInvalidRequest = (error: unknown): boolean =>
  isOrchestratorMcpFailure(error) && error.code === "invalid_request";

it.effect("search, forget, tombstone guard and undo work through BotMcpService", () =>
  Effect.gen(function* () {
    const service = yield* BotMcpService.BotMcpService;
    const scope = scopeFor();
    yield* seedBoundBot();
    const memory = "# Memory\n- 2026-12-01 deploy at noon\n- 2026-12-02 lunch\n";
    const written = yield* service.writeMemory(scope, {
      clientRequestId: "seed-memory",
      path: "MEMORY.md",
      content: memory,
      baseVersion: 0,
    });
    assert.equal(written.revision, 1);

    const found = yield* service.searchMemory(scope, { query: "deploy" });
    assert.deepStrictEqual(
      found.results.map((match) => [match.path, match.line]),
      [["MEMORY.md", 2]],
    );

    const forgotten = yield* service.forgetMemory(scope, {
      clientRequestId: "forget-service-1",
      fact: "deploy at noon",
    });
    assert.isTrue(forgotten.forgotten);
    assert.equal(forgotten.removed, 1);
    assert.notInclude(forgotten.content ?? "", "deploy at noon");

    const replay = yield* service.forgetMemory(scope, {
      clientRequestId: "forget-service-1",
      fact: "deploy at noon",
    });
    assert.isTrue(replay.replayed);
    assert.equal(replay.revision, forgotten.revision);

    const resurrect = yield* Effect.flip(
      service.writeMemory(scope, {
        clientRequestId: "resurrect-service-1",
        path: "MEMORY.md",
        content: `${forgotten.content ?? ""}- 2026-12-03 deploy at noon\n`,
        baseVersion: forgotten.revision,
      }),
    );
    assert.isTrue(isInvalidRequest(resurrect));

    const undone = yield* service.undoMemory(scope, {
      clientRequestId: "undo-service-forget-1",
      revision: 1,
    });
    assert.equal(undone.content, memory);
    const restored = yield* service.searchMemory(scope, { query: "noon" });
    assert.lengthOf(restored.results, 1);
  }).pipe(Effect.provide(serviceLayer())),
);

it.effect("forget rejects a clientRequestId already used by another memory operation", () =>
  Effect.gen(function* () {
    const service = yield* BotMcpService.BotMcpService;
    const scope = scopeFor();
    yield* seedBoundBot();
    yield* service.writeMemory(scope, {
      clientRequestId: "seed-collision",
      path: "MEMORY.md",
      content: "# Memory\n- private fact\n- keep\n",
      baseVersion: 0,
    });
    yield* service.forgetMemory(scope, { fact: "private fact" });

    const collision = yield* Effect.flip(
      service.forgetMemory(scope, { clientRequestId: "seed-collision", fact: "private fact" }),
    );
    assert.isTrue(isInvalidRequest(collision));
  }).pipe(Effect.provide(serviceLayer())),
);

it.effect("look-around sessions may search read-only memory but may not forget", () =>
  Effect.gen(function* () {
    const service = yield* BotMcpService.BotMcpService;
    const scope = scopeFor();
    yield* seedBoundBot({ sessionMode: "look_around" });
    const database = yield* BotDatabase.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
          INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
          VALUES ('bot-1', 'MEMORY.md', '- deploy fact\n', ${seededAt}, 1)
        `,
      ),
    );
    const searched = yield* service.searchMemory(scope, { query: "deploy" });
    assert.lengthOf(searched.results, 1);
    const denied = yield* Effect.flip(service.forgetMemory(scope, { fact: "deploy fact" }));
    assert.isTrue(isOrchestratorMcpFailure(denied) && denied.code === "capability_denied");
  }).pipe(Effect.provide(serviceLayer())),
);

it.effect(
  "memory tools refuse the reserved state path and undo lifts tombstones and tidy guards",
  () =>
    Effect.gen(function* () {
      const service = yield* BotMcpService.BotMcpService;
      const database = yield* BotDatabase.BotDatabase;
      const scope = scopeFor();
      yield* seedBoundBot();
      const original = "# Memory\n- keep\n- forgotten fact\n- tidy removed line\n";
      yield* service.writeMemory(scope, {
        clientRequestId: "seed-original",
        path: "MEMORY.md",
        content: original,
        baseVersion: 0,
      });
      yield* service.writeMemory(scope, {
        clientRequestId: "seed-trimmed",
        path: "MEMORY.md",
        content: "# Memory\n- keep\n",
        baseVersion: 1,
      });
      const activeAt = 4_102_444_800_000;
      yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          BotMemoryState.writeBotMemoryState(
            sql,
            "bot-1",
            BotMemoryState.recordTidyUpRemovedLines(
              BotMemoryState.addMemoryTombstone(
                BotMemoryState.emptyBotMemoryState(),
                "forgotten fact",
                activeAt,
                "forget-mcp-undo",
              ).state,
              ["- tidy removed line"],
              activeAt,
              activeAt,
            ),
            "2027-01-01T00:00:00.000Z",
          ),
        ),
      );

      const reservedRead = yield* Effect.flip(
        service.readMemory(scope, { path: BotMemoryState.BOT_MEMORY_STATE_PATH }),
      );
      assert.isTrue(isInvalidRequest(reservedRead));
      const reservedWrite = yield* Effect.flip(
        service.writeMemory(scope, {
          clientRequestId: "reserved-write",
          path: BotMemoryState.BOT_MEMORY_STATE_PATH,
          content: "{}",
          baseVersion: 0,
        }),
      );
      assert.isTrue(isInvalidRequest(reservedWrite));

      const resurrect = yield* Effect.flip(
        service.writeMemory(scope, {
          clientRequestId: "resurrect-both",
          path: "MEMORY.md",
          content: original,
          baseVersion: 2,
        }),
      );
      assert.isTrue(isInvalidRequest(resurrect));

      const undone = yield* service.undoMemory(scope, {
        clientRequestId: "undo-both",
        revision: 1,
      });
      assert.equal(undone.content, original);
      const state = yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          BotMemoryState.readBotMemoryState(sql, "bot-1"),
        ),
      );
      assert.lengthOf(state.forgotten, 0);
      assert.lengthOf(state.tidyUpRemoved, 0);
      const restored = yield* service.searchMemory(scope, { query: "forgotten" });
      assert.lengthOf(restored.results, 1);
    }).pipe(Effect.provide(serviceLayer())),
);
