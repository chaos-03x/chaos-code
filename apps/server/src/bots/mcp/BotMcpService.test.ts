import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import type { BotOfferCreateResult } from "@t3tools/contracts/botMcp";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotGroupService from "../groups/BotGroupService.ts";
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

it.effect(
  "bot_room_list and bot_room_read resolve legacy UUID member handles and senderHandle from the Bot catalog",
  () =>
    Effect.gen(function* () {
      const service = yield* BotMcpService.BotMcpService;
      const database = yield* BotDatabase.BotDatabase;
      const scope = scopeFor();
      yield* seedBoundBot();
      const remoteBotId = "1c1f5a2e-6a1d-4a6e-9f5f-2f6a8f0c9d22";
      yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* BotGroupService.initBotGroupSchema(sql);
            yield* sql`
              INSERT INTO bots (bot_id, name, created_at, updated_at, active_epoch, status)
              VALUES (${remoteBotId}, 'Beta', ${seededAt}, ${seededAt}, 1, 'active')
            `;
            yield* sql`
              INSERT INTO bot_groups (group_id, name, reply_mode_json, scope, created_at, updated_at)
              VALUES ('uuid-room', 'UUID room', '{"kind":"mentions"}', 'group_room', ${seededAt}, ${seededAt})
            `;
            yield* sql`
              INSERT INTO bot_group_members (
                group_id, machine_id, bot_id, handle, session_id, active, joined_at, left_at
              ) VALUES
                ('uuid-room', 'local', 'bot-1', 'bot-1', NULL, 1, ${seededAt}, NULL),
                ('uuid-room', 'mac-mini', ${remoteBotId}, ${remoteBotId}, NULL, 1, ${seededAt}, NULL)
            `;
            yield* sql`
              INSERT INTO bot_group_threads (group_id, thread_id, title, created_at, updated_at)
              VALUES ('uuid-room', 'topic-1', 'Release topic', ${seededAt}, ${seededAt})
            `;
            yield* sql`
              INSERT INTO bot_group_messages (
                message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
                text, client_request_id, created_at
              ) VALUES
                ('msg-1', 'uuid-room', 'topic-1', 1, 'user', NULL, 'hello', 'req-1', ${seededAt}),
                ('msg-2', 'uuid-room', 'topic-1', 2, 'bot', ${remoteBotId}, '@Service Bot check', 'req-2', ${seededAt})
            `;
          }),
        ),
      );
      const listed = yield* service.listRooms(scope, {});
      assert.lengthOf(listed.rooms, 1);
      const room = listed.rooms[0];
      assert.equal(room?.self.handle, "Service Bot");
      assert.equal(room?.self.mentionKey, "bot-1");
      assert.deepEqual(
        room?.members.map((member) => [member.botId, member.handle, member.machineId]),
        [
          ["bot-1", "Service Bot", "local"],
          [remoteBotId, "Beta", "mac-mini"],
        ],
      );
      assert.equal(room?.members[1]?.mentionKey, `remote:mac-mini:${remoteBotId}`);
      const read = yield* service.readRoom(scope, { groupId: "uuid-room", threadId: "topic-1" });
      assert.deepEqual(
        read.messages.map((message) => [message.senderKind, message.senderHandle, message.text]),
        [
          ["user", null, "hello"],
          ["bot", "Beta", "@Service Bot check"],
        ],
      );
    }).pipe(Effect.provide(serviceLayer())),
);

it.effect(
  "bot_room_read matches a duplicate bot-id sender through the composite turn identity",
  () =>
    Effect.gen(function* () {
      const service = yield* BotMcpService.BotMcpService;
      const database = yield* BotDatabase.BotDatabase;
      const scope = scopeFor();
      yield* seedBoundBot();
      const turns = [
        {
          turnId: "turn-remote-reply",
          botId: "bot-1",
          machineId: "mac-mini",
          memberKey: "remote:mac-mini:bot-1",
          handle: "Replica",
          generation: 0,
          hopDepth: 1,
          status: "completed",
          startedAt: seededAt,
          finishedAt: seededAt,
        },
      ];
      yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* BotGroupService.initBotGroupSchema(sql);
            yield* sql`
              INSERT INTO bot_groups (group_id, name, reply_mode_json, scope, created_at, updated_at)
              VALUES ('shared-room', 'Shared room', '{"kind":"mentions"}', 'group_room', ${seededAt}, ${seededAt})
            `;
            yield* sql`
              INSERT INTO bot_group_members (
                group_id, machine_id, bot_id, handle, session_id, active, joined_at, left_at
              ) VALUES
                ('shared-room', 'local', 'bot-1', 'Main', NULL, 1, ${seededAt}, NULL),
                ('shared-room', 'mac-mini', 'bot-1', 'Replica', NULL, 1, ${seededAt}, NULL)
            `;
            yield* sql`
              INSERT INTO bot_group_threads (group_id, thread_id, title, created_at, updated_at)
              VALUES ('shared-room', 'topic-1', 'Shared topic', ${seededAt}, ${seededAt})
            `;
            yield* sql`
              INSERT INTO bot_group_turn_state (
                group_id, thread_id, turn_generation, active_turns_json, updated_at
              ) VALUES (
                'shared-room', 'topic-1', 0, ${JSON.stringify(turns)}, ${seededAt}
              )
            `;
            yield* sql`
              INSERT INTO bot_group_messages (
                message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
                text, client_request_id, created_at
              ) VALUES (
                'msg-shared', 'shared-room', 'topic-1', 1, 'bot', 'bot-1',
                'from replica', 'req-shared', ${seededAt}
              )
            `;
          }),
        ),
      );
      const read = yield* service.readRoom(scope, {
        groupId: "shared-room",
        threadId: "topic-1",
      });
      assert.equal(read.room.self.handle, "Main");
      assert.deepEqual(
        read.room.members.map((member) => [
          member.botId,
          member.machineId,
          member.handle,
          member.mentionKey,
        ]),
        [
          ["bot-1", "local", "Main", "bot-1"],
          ["bot-1", "mac-mini", "Replica", "remote:mac-mini:bot-1"],
        ],
      );
      assert.equal(read.messages[0]?.senderHandle, "Replica");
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

interface OfferNoticeRecord {
  readonly writeCalls: number;
  readonly events: ReadonlyArray<{
    readonly type: string;
    readonly payload: Record<string, unknown>;
  }>;
  readonly items: ReadonlyMap<string, unknown>;
  readonly failNextWrites: (count: number) => void;
  readonly resetCounts: () => void;
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
}

const makeOfferNoticeRecord = (): OfferNoticeRecord => {
  let writeCalls = 0;
  let failuresRemaining = 0;
  const events: Array<{ readonly type: string; readonly payload: Record<string, unknown> }> = [];
  const items = new Map<string, unknown>();
  const eventSink = {
    write: (input: {
      readonly events: ReadonlyArray<{
        readonly type: string;
        readonly threadId: string;
        readonly payload: unknown;
      }>;
    }) =>
      Effect.gen(function* () {
        writeCalls += 1;
        if (failuresRemaining > 0) {
          failuresRemaining -= 1;
          return yield* new EventSink.EventSinkWriteError({
            eventCount: input.events.length,
            cause: new Error("transient notice write failure"),
          });
        }
        for (const event of input.events) {
          const payload = event.payload as Record<string, unknown>;
          events.push({ type: event.type, payload });
          if (event.type === "turn-item.updated" && payload["type"] === "system_notice") {
            items.set(`${event.threadId}:${String(payload["id"])}`, payload);
          }
        }
        return input.events.map((event, index) => ({
          sequence: index + 1,
          commandId: null,
          event,
        }));
      }),
  };
  const projections = {
    getTurnItem: (input: { readonly threadId: string; readonly itemId: string }) =>
      Effect.succeed(items.get(`${input.threadId}:${input.itemId}`) ?? null),
  };
  return {
    get writeCalls() {
      return writeCalls;
    },
    get events() {
      return events;
    },
    get items() {
      return items;
    },
    failNextWrites: (count: number) => {
      failuresRemaining = count;
    },
    resetCounts: () => {
      writeCalls = 0;
    },
    eventSink: eventSink as unknown as EventSink.EventSinkV2["Service"],
    projections: projections as unknown as ProjectionStore.ProjectionStoreV2["Service"],
  };
};

const ownerProjection = (
  message: Record<string, unknown>,
  runStatus = "running",
): ThreadManagementService.ThreadManagementService["Service"] =>
  ({
    getThreadProjection: () =>
      Effect.succeed({
        runs: [{ id: "run-offer-1", userMessageId: message["id"], status: runStatus }],
        messages: [message],
      }),
  }) as unknown as ThreadManagementService.ThreadManagementService["Service"];

const withOfferCallContext = <A, E>(
  effect: Effect.Effect<A, E>,
  input: {
    readonly notice: OfferNoticeRecord;
    readonly projection: ThreadManagementService.ThreadManagementService["Service"];
  },
) =>
  effect.pipe(
    Effect.provideService(ThreadManagementService.ThreadManagementService, input.projection),
    Effect.provideService(EventSink.EventSinkV2, input.notice.eventSink),
    Effect.provideService(ProjectionStore.ProjectionStoreV2, input.notice.projections),
  );

const ownerMessage = {
  id: "message-owner-1",
  role: "user",
  createdBy: "user",
  creationSource: "web",
  text: "Set up a separate release bot.",
};

const seedOfferBoundBot = (options?: {
  readonly chatId?: string;
  readonly chatKind?: "home" | "side" | "external" | "group" | "automation";
  readonly metadataJson?: string;
  readonly roleKind?: "conversation" | "work";
  readonly controlState?: "bot_managed" | "user_taken_over";
  readonly sessionMode?: "look_around" | "reply_only";
}) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    const chatId = options?.chatId ?? "chat-1";
    const chatKind = options?.chatKind ?? "home";
    const roleKind = options?.roleKind ?? "conversation";
    const metadataJson = options?.metadataJson ?? "{}";
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO bots (bot_id, name, created_at, updated_at, active_epoch, status)
            VALUES ('bot-1', 'Planner', ${seededAt}, ${seededAt}, 1, 'active')
          `;
          yield* sql`
            INSERT INTO chats (
              chat_id, bot_id, kind, title, status, metadata_json, created_epoch, created_at, updated_at
            ) VALUES (
              ${chatId}, 'bot-1', ${chatKind}, 'Home', 'open', ${metadataJson}, 1, ${seededAt}, ${seededAt}
            )
          `;
          yield* sql`
            INSERT INTO chat_bindings (
              chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
              is_current, failure_json, created_at, updated_at
            ) VALUES (
              ${chatId}, 1, 'bot-1', ${String(environmentId)}, ${String(threadId)}, 'ready',
              NULL, 1, NULL, ${seededAt}, ${seededAt}
            )
          `;
          yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
            botId: "bot-1",
            environmentId,
            threadId,
            providerInstanceId,
            providerSessionId,
            bindingId: `chat:${chatId}:g1`,
            botEpoch: 1,
            roleKind,
            controlVersion: 0,
            ...(options?.sessionMode === undefined ? {} : { sessionMode: options.sessionMode }),
          });
          if (options?.roleKind === "work") {
            yield* sql`
              INSERT INTO bot_thread_control (
                environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
              ) VALUES (
                ${String(environmentId)}, ${String(threadId)}, ${options.controlState ?? "bot_managed"},
                'bot-1', ${`chat:${chatId}:g1`}, 0, ${seededAt}
              )
            `;
          }
        }),
      ),
    );
  });

const countOfferRows = (operation: string) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM bot_requests WHERE operation = ${operation}
          `,
      ),
    );
    return Number(rows[0]?.count ?? 0);
  });

it.effect(
  "bot_offer_create saves an open offer and writes one deterministic notice across retries",
  () =>
    Effect.gen(function* () {
      const service = yield* BotMcpService.BotMcpService;
      const scope = scopeFor();
      const notice = makeOfferNoticeRecord();
      const projection = ownerProjection(ownerMessage);
      yield* seedOfferBoundBot();
      const call = (overrides: Partial<Parameters<typeof service.proposeBotOffer>[1]> = {}) =>
        withOfferCallContext(
          service.proposeBotOffer(scope, {
            clientRequestId: "offer-request-1",
            name: "Release Bot",
            purpose: "Watch releases and report risks.",
            ...overrides,
          }),
          { notice, projection },
        );

      const first = yield* call();
      assert.isTrue(first.offered);
      assert.equal(first.state, "open");
      assert.isString(first.offerId);
      assert.equal(notice.writeCalls, 1);
      assert.equal(notice.items.size, 1);
      assert.equal(notice.events.length, 1);
      assert.equal(notice.events[0]?.type, "turn-item.updated");
      const payload = notice.events[0]?.payload as {
        readonly type?: string;
        readonly message?: string;
        readonly botOffer?: { readonly offerId?: string };
      };
      assert.equal(payload.type, "system_notice");
      assert.include(payload.message ?? "", "Planner suggests a new Bot, Release Bot:");
      assert.include(payload.message ?? "", "Nothing is created until you confirm it");
      assert.equal(payload.botOffer?.offerId, first.offerId);

      notice.resetCounts();
      const replay = yield* call();
      assert.equal(replay.offered, true);
      assert.equal(replay.offerId, first.offerId);
      assert.equal(notice.writeCalls, 0);
      assert.equal(notice.items.size, 1);
      assert.equal(yield* countOfferRows("bot.offers"), 1);

      const conflict = yield* Effect.flip(call({ name: "Another Bot" }));
      assert.isTrue(isInvalidRequest(conflict));
      assert.equal(yield* countOfferRows("bot.offers"), 1);

      const taken = yield* call({ clientRequestId: "offer-request-2", name: "Planner" });
      assert.equal(taken.offered, false);
      assert.equal(taken.reason, "name_taken");
      assert.isUndefined(taken.offerId);
      const missingTemplate = yield* Effect.flip(
        call({ clientRequestId: "offer-request-3", templateId: "missing-template" }),
      );
      assert.isTrue(isInvalidRequest(missingTemplate));
    }).pipe(Effect.provide(serviceLayer())),
);

it.effect(
  "bot_offer_create recovers its notice after a transient failure and still deduplicates",
  () =>
    Effect.gen(function* () {
      const service = yield* BotMcpService.BotMcpService;
      const scope = scopeFor();
      const notice = makeOfferNoticeRecord();
      const projection = ownerProjection(ownerMessage);
      yield* seedOfferBoundBot();
      notice.failNextWrites(1);
      const input = {
        clientRequestId: "offer-retry-1",
        name: "Release Bot",
        purpose: "Watch releases.",
      } as const;
      const failed = yield* Effect.flip(
        withOfferCallContext(service.proposeBotOffer(scope, input), { notice, projection }),
      );
      const failedMessage =
        "message" in failed && typeof failed.message === "string" ? failed.message : "";
      assert.include(failedMessage, "Retry bot_offer_create with the same clientRequestId");
      assert.notInclude(failedMessage, "transient notice write failure");
      assert.equal(notice.items.size, 0);
      assert.equal(yield* countOfferRows("bot.offers"), 1);

      const retried = yield* withOfferCallContext(service.proposeBotOffer(scope, input), {
        notice,
        projection,
      });
      assert.equal(retried.offered, true);
      assert.equal(notice.items.size, 1);
      assert.equal(notice.writeCalls, 2);
      assert.equal(yield* countOfferRows("bot.offers"), 1);

      const again = yield* withOfferCallContext(service.proposeBotOffer(scope, input), {
        notice,
        projection,
      });
      assert.equal(again.offerId, retried.offerId);
      assert.equal(notice.writeCalls, 2);
      assert.equal(notice.items.size, 1);
    }).pipe(Effect.provide(serviceLayer())),
);

const resetOfferState = () =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* sql`DELETE FROM bot_requests WHERE operation IN ('bot.offers', 'bots.create')`;
          yield* sql`DELETE FROM bot_thread_control`;
          yield* sql`DELETE FROM bot_session_bindings`;
          yield* sql`DELETE FROM chat_bindings`;
          yield* sql`DELETE FROM chats`;
          yield* sql`DELETE FROM bots`;
        }),
      ),
    );
  });

it.effect(
  "bot_offer_create rejects workers, non-owner runs, external chats and stale bindings",
  () =>
    Effect.gen(function* () {
      const service = yield* BotMcpService.BotMcpService;
      const scope = scopeFor();
      const notice = makeOfferNoticeRecord();
      const input = {
        clientRequestId: "offer-denied-1",
        name: "Release Bot",
        purpose: "Watch releases.",
      } as const;
      const expectDenied = (effect: Effect.Effect<BotOfferCreateResult, OrchestratorMcpFailure>) =>
        Effect.gen(function* () {
          const exit = yield* Effect.exit(effect);
          assert.isTrue(Exit.isFailure(exit));
          if (!Exit.isFailure(exit)) return;
          const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
          assert.isTrue(isOrchestratorMcpFailure(error), String(error));
          if (isOrchestratorMcpFailure(error)) {
            assert.equal(error.code, "capability_denied");
          }
        });

      yield* seedOfferBoundBot();
      for (const forbidden of [
        { ...ownerMessage, id: "bot-automation-message:run-1", createdBy: "agent" },
        { ...ownerMessage, id: "bot-connector-message:telegram:acct:1", createdBy: "agent" },
        { ...ownerMessage, id: "outbox-message:first-greeting:bot-1", createdBy: "agent" },
        { ...ownerMessage, createdBy: "agent", creationSource: "mcp" },
        { ...ownerMessage, scheduledTaskId: "task-1" },
        { ...ownerMessage, senderThreadId: "thread-other" },
      ]) {
        yield* expectDenied(
          withOfferCallContext(service.proposeBotOffer(scope, input), {
            notice,
            projection: ownerProjection(forbidden),
          }),
        );
      }
      yield* expectDenied(
        withOfferCallContext(service.proposeBotOffer(scope, input), {
          notice,
          projection: ownerProjection(ownerMessage, "completed"),
        }),
      );
      const noActiveRun = yield* Effect.flip(
        withOfferCallContext(service.proposeBotOffer(scope, input), {
          notice,
          projection: ownerProjection(ownerMessage, "completed"),
        }),
      );
      assert.isTrue(isOrchestratorMcpFailure(noActiveRun));
      assert.equal(yield* countOfferRows("bot.offers"), 0);

      for (const seed of [
        { roleKind: "work" as const },
        { chatKind: "external" as const },
        { chatKind: "group" as const },
        { metadataJson: '{"proactiveKind":"look_around"}' },
        { sessionMode: "look_around" as const },
      ]) {
        yield* resetOfferState();
        yield* seedOfferBoundBot(seed);
        yield* expectDenied(
          withOfferCallContext(service.proposeBotOffer(scope, input), {
            notice,
            projection: ownerProjection(ownerMessage),
          }),
        );
      }

      // Stale binding: session binding revoked after issue.
      yield* resetOfferState();
      yield* seedOfferBoundBot();
      const database = yield* BotDatabase.BotDatabase;
      yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`UPDATE bot_session_bindings SET status = 'revoked' WHERE bot_id = 'bot-1'`,
        ),
      );
      yield* expectDenied(
        withOfferCallContext(service.proposeBotOffer(scope, input), {
          notice,
          projection: ownerProjection(ownerMessage),
        }),
      );
      assert.equal(yield* countOfferRows("bot.offers"), 0);

      // A current, owner-directed open side chat may propose; the card lands on that chat's thread.
      yield* resetOfferState();
      yield* seedOfferBoundBot({ chatId: "chat-side", chatKind: "side" });
      const fromSide = yield* withOfferCallContext(
        service.proposeBotOffer(scope, { ...input, clientRequestId: "offer-from-side" }),
        { notice, projection: ownerProjection(ownerMessage) },
      );
      assert.isTrue(fromSide.offered);
      assert.equal(fromSide.state, "open");
      assert.equal(yield* countOfferRows("bot.offers"), 1);
    }).pipe(Effect.provide(serviceLayer())),
);
