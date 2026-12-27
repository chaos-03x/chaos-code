import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadObserverService from "../observation/ThreadObserverService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotUpstreamHooks from "../runtime/BotUpstreamHooks.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as ThreadControlStore from "./ThreadControlStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";

const environmentId = EnvironmentId.make("environment:control-test");

const botDatabaseLayer = (stateDir: string) =>
  BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  );

const storeLayer = (stateDir: string) =>
  ThreadControlStore.layer.pipe(Layer.provideMerge(botDatabaseLayer(stateDir)));

const seedBotRow = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
            INSERT OR IGNORE INTO bots (bot_id, name, created_at, updated_at)
            VALUES (${botId}, ${botId}, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
          `,
      ),
    );
  }).pipe(Effect.orDie);

const serverEnvironmentLayer = Layer.succeed(
  ServerEnvironment.ServerEnvironment,
  ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(environmentId),
    getDescriptor: Effect.die("thread control tests never read the environment descriptor"),
  }),
);

/** The production serial-lock control hook over the same memoized Bot store as the sends. */
const storeLayers = (stateDir: string) => {
  const store = storeLayer(stateDir);
  const hook = BotRuntimeLayer.layerBotOrchestrationControlHook.pipe(
    Layer.provide(store),
    Layer.provide(serverEnvironmentLayer),
  );
  return Layer.mergeAll(store, hook);
};

const withThreadControlStore = <A, E>(
  use: Effect.Effect<
    A,
    E,
    | ThreadControlStore.ThreadControlStore
    | BotPersistence.BotDatabase
    | BotUpstreamHooks.BotOrchestrationControlHook
  >,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-" });
    return yield* Effect.gen(function* () {
      yield* seedBotRow("bot-1");
      return yield* use;
    }).pipe(
      Effect.provide(storeLayers(stateDir)),
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const withHook = <A, E, R>(
  use: (hook: BotUpstreamHooks.BotOrchestrationControlHook["Service"]) => Effect.Effect<A, E, R>,
): Effect.Effect<
  A,
  E | PlatformError.PlatformError,
  R | ThreadControlStore.ThreadControlStore | BotUpstreamHooks.BotOrchestrationControlHook
> =>
  Effect.gen(function* () {
    const hook = yield* BotUpstreamHooks.BotOrchestrationControlHook;
    return yield* use(hook);
  });

it.effect("fails closed for an identified bot send when bot control is unavailable", () =>
  Effect.gen(function* () {
    const hook = yield* BotUpstreamHooks.BotOrchestrationControlHook;
    const threadId = ThreadId.make("thread:control-unavailable");
    const rejected = yield* Effect.result(
      hook.beforeDispatchInsideLock({
        commandType: "message.dispatch",
        threadId,
        commandId: CommandId.make("command:control-unavailable"),
        messageId: MessageId.make("message:control-unavailable"),
        createdBy: "agent",
        botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
      }),
    );
    expect(rejected._tag).toBe("Failure");
    if (rejected._tag === "Failure") {
      expect(rejected.failure.code).toBe("control_unavailable");
    }
    // Ordinary sends keep flowing when bot control is off.
    yield* hook.beforeDispatchInsideLock({
      commandType: "message.dispatch",
      threadId,
      commandId: CommandId.make("command:ordinary"),
      messageId: MessageId.make("message:ordinary"),
      createdBy: "user",
    });
    expect(
      yield* hook.canStartQueuedRun({
        threadId,
        runId: RunId.make("run:ordinary"),
        messageId: MessageId.make("message:ordinary"),
        createdBy: "user",
      }),
    ).toBe(true);
  }).pipe(Effect.provide(BotUpstreamHooks.layerBotOrchestrationControlHookNoop)),
);

it.effect("leaves an ordinary user_owned thread untouched", () =>
  withThreadControlStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread:ordinary");
      const initial = yield* store.getState(environmentId, threadId);
      expect(initial.state).toBe("user_owned");
      expect(initial.controlVersion).toBe(0);
      expect(initial.botId).toBeNull();
      expect(initial.bindingId).toBeNull();

      const afterTakeoverNoop = yield* store.takeOverByUser(environmentId, threadId);
      expect(afterTakeoverNoop).toMatchObject({
        state: "user_owned",
        controlVersion: 0,
        botId: null,
        bindingId: null,
      });
      const verified = yield* store.verifyDispatchAllowed(
        { kind: "user" },
        environmentId,
        threadId,
      );
      expect(verified.state).toBe("user_owned");
      expect(verified.controlVersion).toBe(0);
      expect(yield* store.listQueuedCommandGuards(environmentId, threadId)).toEqual([]);
    }),
  ),
);

it.effect("serializes concurrent user takeover and queued bot dispatch inside one gate", () =>
  withThreadControlStore(
    withHook((hook) =>
      Effect.gen(function* () {
        const store = yield* ThreadControlStore.ThreadControlStore;
        const threadId = ThreadId.make("thread:concurrent");
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
        const botCommandId = CommandId.make("command:bot-queued");

        const userSend = hook.beforeDispatchInsideLock({
          commandType: "message.dispatch",
          threadId,
          commandId: CommandId.make("command:user-send"),
          messageId: MessageId.make("message:user-send"),
          createdBy: "user",
        });
        const botSend = hook.beforeDispatchInsideLock({
          commandType: "message.dispatch",
          threadId,
          commandId: botCommandId,
          messageId: MessageId.make("message:bot-queued"),
          createdBy: "agent",
          botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
        });

        const settled = yield* Effect.all([Effect.result(userSend), Effect.result(botSend)], {
          concurrency: 2,
        }).pipe(Effect.timeoutOption("10 seconds"));
        expect(Option.isSome(settled)).toBe(true);
        if (Option.isNone(settled)) return;
        const [userResult, botResult] = settled.value;
        expect(userResult._tag).toBe("Success");
        if (botResult._tag === "Failure") {
          expect(botResult.failure._tag).toBe("BotOrchestrationControlRejectedError");
        }

        const finalState = yield* store.getState(environmentId, threadId);
        expect(finalState.state).toBe("user_taken_over");
        expect(finalState.controlVersion).toBe(2);
        const queuedGuard = yield* store.getQueuedCommandGuard(botCommandId);
        if (Option.isSome(queuedGuard)) {
          expect(queuedGuard.value.status).toBe("quarantined");
        }
      }),
    ),
  ),
);

it.effect(
  "quarantines queued bot commands across takeover, reopen, and handback without resurrection",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-reopen-" });
      const threadId = ThreadId.make("thread:busy-worker");
      const command1 = CommandId.make("command:bot:1");
      const command2 = CommandId.make("command:bot:2");
      const message1 = MessageId.make("message:bot:1");
      const message2 = MessageId.make("message:bot:2");
      const run1 = RunId.make("run:bot:1");
      const run2 = RunId.make("run:bot:2");

      yield* Effect.gen(function* () {
        const store = yield* ThreadControlStore.ThreadControlStore;
        const db = yield* BotPersistence.BotDatabase;
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
        yield* store.registerBotQueuedCommand(
          environmentId,
          command1,
          threadId,
          "bot-1",
          "binding-1",
          1,
          message1,
        );
        yield* store.registerBotQueuedCommand(
          environmentId,
          command2,
          threadId,
          "bot-1",
          "binding-1",
          1,
          message2,
        );
        const hook = yield* BotUpstreamHooks.BotOrchestrationControlHook;
        expect(
          yield* hook.canStartQueuedRun({
            threadId,
            runId: run1,
            messageId: message1,
            createdBy: "agent",
          }),
        ).toBe(true);
        expect(
          yield* hook.canStartQueuedRun({
            threadId,
            runId: run2,
            messageId: message2,
            createdBy: "agent",
          }),
        ).toBe(true);

        const takenOver = yield* store.takeOverByUser(environmentId, threadId);
        expect(takenOver.state).toBe("user_taken_over");
        expect(takenOver.controlVersion).toBe(2);
        const quarantined = yield* store.listQueuedCommandGuards(environmentId, threadId);
        expect(quarantined.map((row) => row.status)).toEqual(["quarantined", "quarantined"]);
        for (const [runId, messageId] of [
          [run1, message1],
          [run2, message2],
        ] as const) {
          expect(
            yield* hook.canStartQueuedRun({
              threadId,
              runId,
              messageId,
              createdBy: "agent",
            }),
          ).toBe(false);
        }
        yield* db.close;
      }).pipe(Effect.provide(storeLayers(stateDir)));

      const evidence = yield* Effect.gen(function* () {
        const store = yield* ThreadControlStore.ThreadControlStore;
        const db = yield* BotPersistence.BotDatabase;
        yield* seedBotRow("bot-1");
        const reopened = yield* store.getState(environmentId, threadId);
        expect(reopened.state).toBe("user_taken_over");
        expect(reopened.controlVersion).toBe(2);
        const guardsAfterReopen = yield* store.listQueuedCommandGuards(environmentId, threadId);
        expect(guardsAfterReopen.map((row) => row.status)).toEqual(["quarantined", "quarantined"]);

        const handedBack = yield* store.handBackToBot(
          environmentId,
          threadId,
          "bot-1",
          "binding-1",
          2,
        );
        expect(handedBack.state).toBe("bot_managed");
        expect(handedBack.controlVersion).toBe(3);
        const guardsAfterHandback = yield* store.listQueuedCommandGuards(environmentId, threadId);
        expect(guardsAfterHandback.map((row) => row.status)).toEqual([
          "quarantined",
          "quarantined",
        ]);
        const hook = yield* BotUpstreamHooks.BotOrchestrationControlHook;
        for (const [runId, messageId] of [
          [run1, message1],
          [run2, message2],
        ] as const) {
          expect(
            yield* hook.canStartQueuedRun({
              threadId,
              runId,
              messageId,
              createdBy: "agent",
            }),
          ).toBe(false);
        }

        const resurrectOld = yield* Effect.result(
          store.registerBotQueuedCommand(
            environmentId,
            command1,
            threadId,
            "bot-1",
            "binding-1",
            3,
            message1,
          ),
        );
        expect(resurrectOld._tag).toBe("Failure");
        const oldGuard = yield* store.getQueuedCommandGuard(command1);
        expect(Option.isSome(oldGuard) && oldGuard.value.status).toBe("quarantined");

        const newCommand = CommandId.make("command:bot:new");
        const newMessage = MessageId.make("message:bot:new");
        const newRun = RunId.make("run:bot:new");
        yield* store.registerBotQueuedCommand(
          environmentId,
          newCommand,
          threadId,
          "bot-1",
          "binding-1",
          3,
          newMessage,
        );
        expect(
          yield* hook.canStartQueuedRun({
            threadId,
            runId: newRun,
            messageId: newMessage,
            createdBy: "agent",
          }),
        ).toBe(true);
        yield* db.close;
        return { guardsAfterHandback };
      }).pipe(Effect.provide(storeLayers(stateDir)));

      expect(evidence.guardsAfterHandback).toHaveLength(2);
      yield* fs.remove(stateDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("starts guard-less internal agent runs on a bot-managed thread", () =>
  withThreadControlStore(
    withHook((hook) =>
      Effect.gen(function* () {
        const store = yield* ThreadControlStore.ThreadControlStore;
        const threadId = ThreadId.make("thread:internal-wake");
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);

        // A restart continuation, PR-watch wake or delegated completion is enqueued by the
        // Orchestrator itself with no bot guard, so it must never be held by thread control.
        expect(
          yield* hook.canStartQueuedRun({
            threadId,
            runId: RunId.make("run:restart-continuation"),
            messageId: MessageId.make("message:restart-continuation"),
            createdBy: "agent",
          }),
        ).toBe(true);
        expect(
          yield* hook.canStartQueuedRun({
            threadId,
            runId: RunId.make("run:system-wake"),
            messageId: MessageId.make("message:system-wake"),
            createdBy: "system",
          }),
        ).toBe(true);

        // A bot send quarantined by a takeover stays blocked.
        const botMessage = MessageId.make("message:bot-quarantined");
        yield* store.registerBotQueuedCommand(
          environmentId,
          CommandId.make("command:bot-quarantined"),
          threadId,
          "bot-1",
          "binding-1",
          1,
          botMessage,
        );
        yield* store.takeOverByUser(environmentId, threadId);
        expect(
          yield* hook.canStartQueuedRun({
            threadId,
            runId: RunId.make("run:bot-quarantined"),
            messageId: botMessage,
            createdBy: "agent",
          }),
        ).toBe(false);
        // Holding one bot run never holds the thread's own internal wakes.
        expect(
          yield* hook.canStartQueuedRun({
            threadId,
            runId: RunId.make("run:internal-after-takeover"),
            messageId: MessageId.make("message:internal-after-takeover"),
            createdBy: "agent",
          }),
        ).toBe(true);
      }),
    ),
  ),
);

it.effect("handBackToBot requires the pre-takeover owner and an existing bot", () =>
  withThreadControlStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread:handback-owner");
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      const taken = yield* store.takeOverByUser(environmentId, threadId);
      expect(taken.state).toBe("user_taken_over");
      expect(taken.controlVersion).toBe(2);

      const wrongBot = yield* Effect.flip(
        store.handBackToBot(environmentId, threadId, "bot-2", "binding-1", 2),
      );
      expect(wrongBot._tag).toBe("ThreadControlInvalidTransitionError");
      const wrongBinding = yield* Effect.flip(
        store.handBackToBot(environmentId, threadId, "bot-1", "binding-2", 2),
      );
      expect(wrongBinding._tag).toBe("ThreadControlInvalidTransitionError");
      const unchanged = yield* store.getState(environmentId, threadId);
      expect(unchanged.state).toBe("user_taken_over");
      expect(unchanged.controlVersion).toBe(2);

      const missingThread = ThreadId.make("thread:handback-missing-bot");
      yield* store.bindToBot(environmentId, missingThread, "bot-missing", "binding-missing", 0);
      yield* store.takeOverByUser(environmentId, missingThread);
      const missingBot = yield* Effect.flip(
        store.handBackToBot(environmentId, missingThread, "bot-missing", "binding-missing", 2),
      );
      expect(missingBot._tag).toBe("ThreadControlInvalidTransitionError");
      const missingState = yield* store.getState(environmentId, missingThread);
      expect(missingState.state).toBe("user_taken_over");
      expect(missingState.controlVersion).toBe(2);

      const handedBack = yield* store.handBackToBot(
        environmentId,
        threadId,
        "bot-1",
        "binding-1",
        2,
      );
      expect(handedBack.state).toBe("bot_managed");
      expect(handedBack.botId).toBe("bot-1");
      expect(handedBack.bindingId).toBe("binding-1");
      expect(handedBack.controlVersion).toBe(3);
    }),
  ),
);

it.effect("allows exactly one concurrent transferToBot at the same control version", () =>
  withThreadControlStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread:transfer");
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      const [first, second] = yield* Effect.all(
        [
          Effect.result(store.transferToBot(environmentId, threadId, "bot-2", "binding-2", 1)),
          Effect.result(store.transferToBot(environmentId, threadId, "bot-3", "binding-3", 1)),
        ],
        { concurrency: 2 },
      );
      const results = [first, second];
      expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
      const loser = results.find((result) => result._tag === "Failure");
      expect(loser?._tag).toBe("Failure");
      if (loser?._tag === "Failure") {
        expect(loser.failure._tag).toBe("ThreadControlVersionConflictError");
      }
      const finalState = yield* store.getState(environmentId, threadId);
      expect(finalState.state).toBe("bot_managed");
      expect(finalState.controlVersion).toBe(2);
      expect([finalState.botId, finalState.bindingId]).toEqual(
        finalState.botId === "bot-2" ? ["bot-2", "binding-2"] : ["bot-3", "binding-3"],
      );
    }),
  ),
);

it.effect("scopes queued command guards to their own environment", () =>
  withThreadControlStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const otherEnvironmentId = EnvironmentId.make("environment:control-test-other");
      const threadId = ThreadId.make("thread:shared-id");
      const firstMessage = MessageId.make("message:first-environment");
      const secondMessage = MessageId.make("message:second-environment");

      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      yield* store.bindToBot(otherEnvironmentId, threadId, "bot-2", "binding-2", 0);
      yield* store.registerBotQueuedCommand(
        environmentId,
        CommandId.make("command:first-environment"),
        threadId,
        "bot-1",
        "binding-1",
        1,
        firstMessage,
      );
      yield* store.registerBotQueuedCommand(
        otherEnvironmentId,
        CommandId.make("command:second-environment"),
        threadId,
        "bot-2",
        "binding-2",
        1,
        secondMessage,
      );

      // A takeover in one environment quarantines only that environment's guards.
      yield* store.takeOverByUser(environmentId, threadId);
      const first = yield* store.listQueuedCommandGuards(environmentId, threadId);
      const second = yield* store.listQueuedCommandGuards(otherEnvironmentId, threadId);
      expect(first.map((row) => [row.environmentId, row.status])).toEqual([
        [environmentId, "quarantined"],
      ]);
      expect(second.map((row) => [row.environmentId, row.status])).toEqual([
        [otherEnvironmentId, "active"],
      ]);

      // Registering a command never matches the other environment's control row.
      expect(
        yield* store.canStartQueuedRun({
          environmentId: otherEnvironmentId,
          threadId,
          runId: RunId.make("run:second-environment"),
          messageId: secondMessage,
          createdBy: "agent",
        }),
      ).toBe(true);
      const rejected = yield* Effect.result(
        store.registerBotQueuedCommand(
          otherEnvironmentId,
          CommandId.make("command:cross-environment"),
          threadId,
          "bot-1",
          "binding-1",
          1,
          MessageId.make("message:cross-environment"),
        ),
      );
      expect(rejected._tag).toBe("Failure");
    }),
  ),
);

const initOutbox = Effect.gen(function* () {
  const db = yield* BotPersistence.BotDatabase;
  yield* db.transaction(BotActionOutbox.initOutboxSchema);
}).pipe(Effect.orDie);

it.effect("a conversation thread never takes over when a user sends a message", () =>
  withThreadControlStore(
    withHook((hook) =>
      Effect.gen(function* () {
        const store = yield* ThreadControlStore.ThreadControlStore;
        const db = yield* BotPersistence.BotDatabase;
        const threadId = ThreadId.make("thread:conversation-home");
        const now = "2026-01-01T00:00:00.000Z";
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                INSERT INTO chats (
                  chat_id, bot_id, kind, title, status, metadata_json,
                  created_epoch, created_at, updated_at
                ) VALUES (
                  'chat-home-1', 'bot-1', 'home', 'Home', 'open', '{}',
                  1, ${now}, ${now}
                )
              `;
              yield* sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id,
                  status, is_current, created_at, updated_at
                ) VALUES (
                  'chat-home-1', 1, 'bot-1', ${environmentId}, ${threadId},
                  'ready', 1, ${now}, ${now}
                )
              `;
              yield* sql`
                INSERT INTO bot_session_bindings (
                  bot_id, session_id, created_at, environment_id, thread_id,
                  provider_instance_id, provider_session_id, epoch, binding_id,
                  bot_epoch, role_kind, control_version, status, updated_at
                ) VALUES (
                  'bot-1', 'session-conv', ${now}, ${environmentId}, ${threadId},
                  'codex', 'session-conv', 1, 'binding-1',
                  1, 'conversation', 0, 'active', ${now}
                )
              `;
            }),
          ),
        );
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
        yield* store.registerBotQueuedCommand(
          environmentId,
          CommandId.make("command:conv:1"),
          threadId,
          "bot-1",
          "binding-1",
          1,
          MessageId.make("message:conv:1"),
        );

        yield* hook.beforeDispatchInsideLock({
          commandType: "message.dispatch",
          threadId,
          commandId: CommandId.make("command:user:conv"),
          createdBy: "user",
          messageId: MessageId.make("message:user:conv"),
        });
        const state = yield* store.getState(environmentId, threadId);
        expect(state.state).toBe("bot_managed");
        expect(state.controlVersion).toBe(1);
        const guards = yield* store.listQueuedCommandGuards(environmentId, threadId);
        expect(guards.map((row) => row.status)).toEqual(["active"]);

        const direct = yield* store.takeOverByUser(environmentId, threadId);
        expect(direct.state).toBe("bot_managed");
        expect(direct.controlVersion).toBe(1);
        const bindingRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly status: string }>`
                SELECT status FROM bot_session_bindings WHERE thread_id = ${threadId}
              `,
          ),
        );
        expect(bindingRows.map((row) => row.status)).toEqual(["active"]);
      }),
    ),
  ),
);

it.effect(
  "takeOverByUser atomically quarantines guards, revokes bindings, and cancels outbox actions",
  () =>
    withThreadControlStore(
      Effect.gen(function* () {
        yield* seedBotRow("bot-2");
        yield* initOutbox;
        const store = yield* ThreadControlStore.ThreadControlStore;
        const db = yield* BotPersistence.BotDatabase;
        const threadId = ThreadId.make("thread:takeover-artifacts");
        const otherThreadId = ThreadId.make("thread:other");
        const now = "2026-01-01T00:00:00.000Z";
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
        yield* store.registerBotQueuedCommand(
          environmentId,
          CommandId.make("command:takeover:1"),
          threadId,
          "bot-1",
          "binding-1",
          1,
          MessageId.make("message:takeover:1"),
        );
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                INSERT INTO bot_session_bindings (
                  bot_id, session_id, created_at, environment_id, thread_id,
                  provider_instance_id, provider_session_id, epoch, binding_id,
                  bot_epoch, role_kind, control_version, status, updated_at
                ) VALUES
                  ('bot-1', 's-takeover', ${now}, ${environmentId}, ${threadId},
                   'codex', 's-takeover', 1, 'binding-1', 1, 'work', 1, 'active', ${now}),
                  ('bot-1', 's-other', ${now}, ${environmentId}, ${otherThreadId},
                   'codex', 's-other', 1, 'binding-other', 1, 'work', 1, 'active', ${now})
              `;
              const insertAction = (
                actionId: string,
                input: {
                  readonly thread: string | null;
                  readonly binding: string | null;
                  readonly bot: string;
                  readonly status: string;
                },
              ) =>
                sql`
                  INSERT INTO bot_outbox_actions (
                    action_id, idempotency_key, target_environment_id, target_thread_id,
                    command_type, payload_json, payload_digest, item_id, bot_id,
                    bot_epoch, control_version, binding_id, status, attempt_number,
                    created_at, updated_at
                  ) VALUES (
                    ${actionId}, ${actionId}, ${String(environmentId)}, ${input.thread},
                    'thread.send', '{}', 'digest', NULL, ${input.bot},
                    1, 1, ${input.binding}, ${input.status}, 0, ${now}, ${now}
                  )
                `;
              yield* insertAction("outbox-pending", {
                thread: String(threadId),
                binding: "binding-1",
                bot: "bot-1",
                status: "pending",
              });
              yield* insertAction("outbox-claimed", {
                thread: null,
                binding: "binding-1",
                bot: "bot-1",
                status: "claimed",
              });
              yield* insertAction("outbox-unrelated", {
                thread: String(otherThreadId),
                binding: "binding-other",
                bot: "bot-1",
                status: "pending",
              });
              yield* insertAction("outbox-other-bot", {
                thread: String(otherThreadId),
                binding: "binding-2",
                bot: "bot-2",
                status: "pending",
              });
            }),
          ),
        );

        const taken = yield* store.takeOverByUser(environmentId, threadId);
        expect(taken.state).toBe("user_taken_over");
        expect(taken.controlVersion).toBe(2);

        const guards = yield* store.listQueuedCommandGuards(environmentId, threadId);
        expect(guards.map((row) => row.status)).toEqual(["quarantined"]);
        const persisted = yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              const bindings = yield* sql<{
                readonly thread_id: string;
                readonly status: string;
                readonly revoked_at: string | null;
              }>`
                SELECT thread_id, status, revoked_at
                FROM bot_session_bindings
                ORDER BY thread_id
              `;
              const actions = yield* sql<{
                readonly action_id: string;
                readonly status: string;
                readonly last_error: string | null;
              }>`
                SELECT action_id, status, last_error
                FROM bot_outbox_actions
                ORDER BY action_id
              `;
              return { bindings, actions };
            }),
          ),
        );
        expect(
          persisted.bindings.map((row) => [row.thread_id, row.status, row.revoked_at !== null]),
        ).toEqual([
          [String(otherThreadId), "active", false],
          [String(threadId), "revoked", true],
        ]);
        expect(persisted.actions).toEqual([
          {
            action_id: "outbox-claimed",
            status: "cancelled",
            last_error: "Cancelled due to user takeover",
          },
          { action_id: "outbox-other-bot", status: "pending", last_error: null },
          {
            action_id: "outbox-pending",
            status: "cancelled",
            last_error: "Cancelled due to user takeover",
          },
          { action_id: "outbox-unrelated", status: "pending", last_error: null },
        ]);
      }),
    ),
);

it.effect("releaseAllForBot returns managed and taken-over threads to the user", () =>
  withThreadControlStore(
    Effect.gen(function* () {
      yield* seedBotRow("bot-2");
      yield* initOutbox;
      const store = yield* ThreadControlStore.ThreadControlStore;
      const db = yield* BotPersistence.BotDatabase;
      const threadA = ThreadId.make("thread:release-a");
      const threadB = ThreadId.make("thread:release-b");
      const threadC = ThreadId.make("thread:release-c");
      const now = "2026-01-01T00:00:00.000Z";
      yield* store.bindToBot(environmentId, threadA, "bot-1", "binding-a", 0);
      yield* store.registerBotQueuedCommand(
        environmentId,
        CommandId.make("command:release:a"),
        threadA,
        "bot-1",
        "binding-a",
        1,
        MessageId.make("message:release:a"),
      );
      yield* store.bindToBot(environmentId, threadB, "bot-1", "binding-b", 0);
      yield* store.takeOverByUser(environmentId, threadB);
      yield* store.bindToBot(environmentId, threadC, "bot-2", "binding-c", 0);
      yield* store.registerBotQueuedCommand(
        environmentId,
        CommandId.make("command:release:c"),
        threadC,
        "bot-2",
        "binding-c",
        1,
        MessageId.make("message:release:c"),
      );
      yield* db.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO bot_session_bindings (
                bot_id, session_id, created_at, environment_id, thread_id,
                provider_instance_id, provider_session_id, epoch, binding_id,
                bot_epoch, role_kind, control_version, status, updated_at
              ) VALUES
                ('bot-1', 's-release-a', ${now}, ${environmentId}, ${threadA},
                 'codex', 's-release-a', 1, 'binding-a', 1, 'work', 1, 'active', ${now}),
                ('bot-1', 's-release-b', ${now}, ${environmentId}, ${threadB},
                 'codex', 's-release-b', 1, 'binding-b', 1, 'work', 2, 'active', ${now}),
                ('bot-2', 's-release-c', ${now}, ${environmentId}, ${threadC},
                 'codex', 's-release-c', 1, 'binding-c', 1, 'work', 1, 'active', ${now})
            `;
            for (const [actionId, botId, threadId, status] of [
              ["release-pending", "bot-1", threadA, "pending"],
              ["release-claimed", "bot-1", null, "claimed"],
              ["release-other-bot", "bot-2", threadC, "pending"],
            ] as const) {
              yield* sql`
                INSERT INTO bot_outbox_actions (
                  action_id, idempotency_key, target_environment_id, target_thread_id,
                  command_type, payload_json, payload_digest, item_id, bot_id,
                  bot_epoch, control_version, status, attempt_number, created_at, updated_at
                ) VALUES (
                  ${actionId}, ${actionId}, ${String(environmentId)}, ${threadId === null ? null : String(threadId)},
                  'thread.send', '{}', 'digest', NULL, ${botId},
                  1, 1, ${status}, 0, ${now}, ${now}
                )
              `;
            }
          }),
        ),
      );

      const releaseAll = store.releaseAllForBot;
      if (releaseAll === undefined) throw new Error("releaseAllForBot is missing");
      const result = yield* releaseAll("bot-1");
      expect(result).toEqual({
        releasedThreads: 2,
        revokedGuards: 1,
        cancelledOutboxActions: 2,
      });

      const a = yield* store.getState(environmentId, threadA);
      const b = yield* store.getState(environmentId, threadB);
      const c = yield* store.getState(environmentId, threadC);
      expect(a).toMatchObject({
        state: "user_owned",
        botId: null,
        bindingId: null,
        controlVersion: 2,
      });
      expect(b).toMatchObject({
        state: "user_owned",
        botId: null,
        bindingId: null,
        controlVersion: 3,
      });
      expect(c).toMatchObject({
        state: "bot_managed",
        botId: "bot-2",
        bindingId: "binding-c",
        controlVersion: 1,
      });

      const persisted = yield* db.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const bindings = yield* sql<{
              readonly bot_id: string;
              readonly thread_id: string;
              readonly status: string;
              readonly revoked_at: string | null;
            }>`
              SELECT bot_id, thread_id, status, revoked_at
              FROM bot_session_bindings
              ORDER BY thread_id
            `;
            const actions = yield* sql<{
              readonly action_id: string;
              readonly status: string;
            }>`
              SELECT action_id, status FROM bot_outbox_actions ORDER BY action_id
            `;
            const guards = yield* sql<{
              readonly command_id: string;
              readonly status: string;
            }>`
              SELECT command_id, status FROM bot_queued_command_guards ORDER BY command_id
            `;
            return { bindings, actions, guards };
          }),
        ),
      );
      expect(
        persisted.bindings.map((row) => [row.bot_id, row.status, row.revoked_at !== null]),
      ).toEqual([
        ["bot-1", "revoked", true],
        ["bot-1", "revoked", true],
        ["bot-2", "active", false],
      ]);
      expect(persisted.actions).toEqual([
        { action_id: "release-claimed", status: "cancelled" },
        { action_id: "release-other-bot", status: "pending" },
        { action_id: "release-pending", status: "cancelled" },
      ]);
      expect(persisted.guards).toEqual([
        { command_id: "command:release:a", status: "quarantined" },
        { command_id: "command:release:c", status: "active" },
      ]);
    }),
  ),
);

const codexInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };

const makeStubAdapter = (
  instanceId: ProviderInstanceId,
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("thread control test does not execute provider turns"),
});

/**
 * One production-shaped graph: the Orchestrator and ThreadManagementService share the same
 * memoized ThreadCommandExecutor, so a send that dispatched inside the executor's lock deadlocks.
 */
const integrationLayer = (
  stateDir: string,
  onControlRead?: () => void,
  controlOptions: { readonly failStartQueuedRun?: boolean } = {},
) => {
  const layerDb = SqlitePersistence.layerMemory;
  const layerSettings = ServerSettings.layerTest();
  const layerCore = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-control-integration" },
    ProviderAdapterRegistry.layerFromAdapters([makeStubAdapter(codexInstanceId)]),
    { databaseLayer: layerDb, runEffectWorker: false },
  );
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
  const layerMgmt = ThreadManagementService.layerWithLegacyImporter.pipe(
    Layer.provide(Layer.mergeAll(layerCore, layerReceipts, layerSettings)),
  );
  const base = Layer.mergeAll(layerCore, layerReceipts, layerSettings, layerMgmt).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );
  const layerStore = storeLayer(stateDir);
  // The serial-lock hook the server builds per environment, over the same memoized store.
  const layerRealHook = BotRuntimeLayer.layerBotOrchestrationControlHook.pipe(
    Layer.provide(layerStore),
    Layer.provide(serverEnvironmentLayer),
  );
  const layerHook =
    onControlRead === undefined && controlOptions.failStartQueuedRun !== true
      ? layerRealHook
      : Layer.effect(
          BotUpstreamHooks.BotOrchestrationControlHook,
          Effect.map(BotUpstreamHooks.BotOrchestrationControlHook, (hook) => ({
            ...hook,
            canStartQueuedRun: (input) =>
              Effect.gen(function* () {
                if (onControlRead !== undefined) yield* Effect.sync(onControlRead);
                if (controlOptions.failStartQueuedRun === true) {
                  // A control store read that fails must keep the queue and fail the send.
                  return yield* new BotUpstreamHooks.BotOrchestrationControlRejectedError({
                    threadId: input.threadId,
                    commandId: String(input.messageId),
                    reason: "The bot control store is unavailable.",
                    code: "control_unavailable",
                  });
                }
                return yield* hook.canStartQueuedRun(input);
              }),
          })),
        ).pipe(Layer.provide(layerRealHook));
  // Every service, the Orchestrator's own reactions included, is built with the hook in context.
  const layerApp = Layer.mergeAll(base, layerStore).pipe(Layer.provide(layerHook));
  return Layer.mergeAll(layerApp, layerStore, layerHook, serverEnvironmentLayer);
};

const createThreadWithActiveRun = Effect.fn("ThreadControlTest.createThreadWithActiveRun")(
  function* (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly commandPrefix: string;
    readonly title: string;
  }) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${input.commandPrefix}:create`),
      threadId: input.threadId,
      projectId: input.projectId,
      title: input.title,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`${input.commandPrefix}:first`),
      threadId: input.threadId,
      messageId: MessageId.make(`${input.commandPrefix}:first`),
      text: "Initial active run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const projection = yield* orchestrator.getThreadProjection(input.threadId);
    const firstRun = projection.runs[0]!;
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${input.commandPrefix}:first-running`),
          type: "run.updated",
          threadId: input.threadId,
          runId: firstRun.id,
          occurredAt: now,
          payload: { ...firstRun, status: "running", startedAt: now },
        },
      ],
    });
    return firstRun;
  },
);

const completeRun = Effect.fn("ThreadControlTest.completeRun")(function* (
  threadId: ThreadId,
  runId: RunId,
  eventId: string,
) {
  const eventSink = yield* EventSink.EventSinkV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projection = yield* orchestrator.getThreadProjection(threadId);
  const run = projection.runs.find((candidate) => candidate.id === runId)!;
  const now = yield* DateTime.now;
  yield* eventSink.write({
    events: [
      {
        id: EventId.make(eventId),
        type: "run.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: { ...run, status: "completed", completedAt: now },
      },
    ],
  });
});

it.live("a bot send and a user takeover send never deadlock on the shared thread lock", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-deadlock-" });
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const store = yield* ThreadControlStore.ThreadControlStore;
      const projectId = ProjectId.make("project:thread-control-deadlock");
      const threadId = ThreadId.make("thread:control:deadlock");
      yield* createThreadWithActiveRun({
        projectId,
        threadId,
        commandPrefix: "deadlock",
        title: "Deadlock",
      });
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      const botControl = {
        botId: "bot-1",
        bindingId: "binding-1",
        expectedControlVersion: 1,
      } as const;

      // A real send through the shared ThreadCommandExecutor: the guard's control checks run
      // under its own lock, and the Orchestrator's thread lock is taken only by dispatch.
      const botSend = yield* threads
        .sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make("deadlock:bot:1"),
          messageId: MessageId.make("deadlock:bot:msg:1"),
          text: "Queued bot command",
          attachments: [],
          mode: "queue",
          createdBy: "agent",
          creationSource: "mcp",
          botControl,
        })
        .pipe(Effect.timeoutOption("20 seconds"));
      expect(Option.isSome(botSend)).toBe(true);
      if (Option.isNone(botSend)) return;
      expect(botSend.value.delivery).toBe("queued");

      // The user's takeover send takes the same thread lock, again outside the control lock.
      const userSend = yield* threads
        .sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make("deadlock:user:1"),
          messageId: MessageId.make("deadlock:user:msg:1"),
          text: "User takes over",
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.timeoutOption("20 seconds"));
      expect(Option.isSome(userSend)).toBe(true);
      if (Option.isNone(userSend)) return;
      expect(userSend.value.delivery).toBe("queued");

      const afterTakeover = yield* store.getState(environmentId, threadId);
      expect(afterTakeover.state).toBe("user_taken_over");
      expect(afterTakeover.controlVersion).toBe(2);
      const guards = yield* store.listQueuedCommandGuards(environmentId, threadId);
      expect(guards.map((row) => row.status)).toEqual(["quarantined"]);
    }).pipe(Effect.provide(integrationLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "composer message.dispatch takes over a bot-managed thread and quarantines queued bot work",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-composer-" });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const store = yield* ThreadControlStore.ThreadControlStore;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const projectId = ProjectId.make("project:thread-control-composer");
        const threadId = ThreadId.make("thread:control:composer");
        yield* createThreadWithActiveRun({
          projectId,
          threadId,
          commandPrefix: "composer",
          title: "Composer takeover",
        });
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
        const botMessageId = MessageId.make("composer:bot:msg:1");
        const botSend = yield* threads
          .sendToThread({
            projectId,
            threadId,
            commandId: CommandId.make("composer:bot:1"),
            messageId: botMessageId,
            text: "Queued bot command",
            attachments: [],
            mode: "queue",
            createdBy: "agent",
            creationSource: "mcp",
            botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
          })
          .pipe(Effect.timeoutOption("20 seconds"));
        expect(Option.isSome(botSend)).toBe(true);
        if (Option.isNone(botSend)) return;
        expect(botSend.value.delivery).toBe("queued");

        const composer = yield* threads
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("composer:user:1"),
            threadId,
            messageId: MessageId.make("composer:user:msg:1"),
            text: "User types in composer",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.timeoutOption("20 seconds"));
        // A timeout means the send deadlocked on the shared ThreadCommandExecutor.
        expect(Option.isSome(composer)).toBe(true);
        if (Option.isNone(composer)) return;

        const afterTakeover = yield* store.getState(environmentId, threadId);
        expect(afterTakeover.state).toBe("user_taken_over");
        expect(afterTakeover.controlVersion).toBe(2);
        const guards = yield* store.listQueuedCommandGuards(environmentId, threadId);
        expect(guards.map((row) => row.status)).toEqual(["quarantined"]);
        expect(
          yield* store.canStartQueuedRun({
            environmentId,
            threadId,
            runId: botSend.value.run.id,
            messageId: botMessageId,
            createdBy: "agent",
          }),
        ).toBe(false);

        const activeProjection = yield* orchestrator.getThreadProjection(threadId);
        const activeRun = activeProjection.runs.find((run) => run.status === "running")!;
        const completedAt = yield* DateTime.now;
        yield* projections.apply({
          id: EventId.make("composer:active-completed"),
          type: "run.updated",
          threadId,
          runId: activeRun.id,
          occurredAt: completedAt,
          payload: { ...activeRun, status: "completed", completedAt },
        });
        yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));
        yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));
        const afterResume = yield* orchestrator.getThreadProjection(threadId);
        const botRun = afterResume.runs.find((run) => run.id === botSend.value.run.id);
        expect(botRun?.status).toBe("queued");
        expect(botRun?.queueHeld).toBe(true);
      }).pipe(Effect.provide(integrationLayer(stateDir)));
      yield* fs.remove(stateDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "internal agent and system composer dispatches pass through bot-managed threads while user takes over",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-internal-" });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const store = yield* ThreadControlStore.ThreadControlStore;
        const projectId = ProjectId.make("project:thread-control-internal");
        const threadId = ThreadId.make("thread:control:internal-dispatch");
        yield* createThreadWithActiveRun({
          projectId,
          threadId,
          commandPrefix: "internal",
          title: "Internal dispatch",
        });
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
        const botSend = yield* threads
          .sendToThread({
            projectId,
            threadId,
            commandId: CommandId.make("internal:bot:1"),
            messageId: MessageId.make("internal:bot:msg:1"),
            text: "Queued bot command",
            attachments: [],
            mode: "queue",
            createdBy: "agent",
            creationSource: "mcp",
            botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
          })
          .pipe(Effect.timeoutOption("20 seconds"));
        expect(Option.isSome(botSend)).toBe(true);
        if (Option.isNone(botSend)) return;

        for (const createdBy of ["agent", "system"] as const) {
          const dispatched = yield* threads
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`internal:${createdBy}:1`),
              threadId,
              messageId: MessageId.make(`internal:${createdBy}:msg:1`),
              text: `Internal ${createdBy} dispatch`,
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy,
              creationSource: "server",
            })
            .pipe(Effect.timeoutOption("20 seconds"));
          expect(Option.isSome(dispatched)).toBe(true);
          if (Option.isNone(dispatched)) return;
        }
        const stillManaged = yield* store.getState(environmentId, threadId);
        expect(stillManaged.state).toBe("bot_managed");
        expect(stillManaged.controlVersion).toBe(1);

        const composer = yield* threads
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("internal:user:1"),
            threadId,
            messageId: MessageId.make("internal:user:msg:1"),
            text: "User types in composer",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.timeoutOption("20 seconds"));
        expect(Option.isSome(composer)).toBe(true);
        if (Option.isNone(composer)) return;

        const afterTakeover = yield* store.getState(environmentId, threadId);
        expect(afterTakeover.state).toBe("user_taken_over");
        expect(afterTakeover.controlVersion).toBe(2);
        const guards = yield* store.listQueuedCommandGuards(environmentId, threadId);
        expect(guards.map((row) => row.status)).toEqual(["quarantined"]);
      }).pipe(Effect.provide(integrationLayer(stateDir)));
      yield* fs.remove(stateDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("replays a taken-over user command without a second takeover after handback", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-replay-" });
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ThreadControlStore.ThreadControlStore;
      const projectId = ProjectId.make("project:thread-control-replay");
      const threadId = ThreadId.make("thread:control:replay");
      yield* seedBotRow("bot-1");
      const firstRun = yield* createThreadWithActiveRun({
        projectId,
        threadId,
        commandPrefix: "replay",
        title: "Replay",
      });
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);

      // The user takes over, then the response is lost; the client will replay the same command.
      const userCommandId = CommandId.make("replay:user:one");
      const userMessageId = MessageId.make("replay:user:msg:one");
      const takeover = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: userCommandId,
        messageId: userMessageId,
        text: "User takes over",
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      });
      expect(takeover.delivery).toBe("queued");
      const takenOver = yield* store.getState(environmentId, threadId);
      expect(takenOver.state).toBe("user_taken_over");
      expect(takenOver.controlVersion).toBe(2);

      const handedBack = yield* store.handBackToBot(
        environmentId,
        threadId,
        "bot-1",
        "binding-1",
        2,
      );
      expect(handedBack.controlVersion).toBe(3);
      const botCommandId = CommandId.make("replay:bot:two");
      const botMessageId = MessageId.make("replay:bot:msg:two");
      const botSend = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: botCommandId,
        messageId: botMessageId,
        text: "New work after handback",
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "mcp",
        botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 3 },
      });
      expect(botSend.delivery).toBe("queued");

      // Replaying the exact same user command must replay its original receipt and never
      // run the takeover again at version 3.
      const replayed = yield* threads
        .sendToThread({
          projectId,
          threadId,
          commandId: userCommandId,
          messageId: userMessageId,
          text: "User takes over",
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.timeoutOption("20 seconds"));
      expect(Option.isSome(replayed)).toBe(true);
      if (Option.isNone(replayed)) return;
      expect(replayed.value.dispatch.replayed).toBe(true);
      const afterReplay = yield* store.getState(environmentId, threadId);
      expect(afterReplay.state).toBe("bot_managed");
      expect(afterReplay.controlVersion).toBe(3);

      // The bot's new command was never quarantined and still starts once the queue reaches it.
      yield* completeRun(threadId, firstRun.id, "replay:first-completed");
      yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));
      const afterUserRun = yield* orchestrator.getThreadProjection(threadId);
      const userRun = afterUserRun.runs.find((run) => run.userMessageId === userMessageId);
      expect(userRun?.status).not.toBe("queued");
      if (userRun === undefined) return;
      yield* completeRun(threadId, userRun.id, "replay:user-completed");
      yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));
      const afterBotRun = yield* orchestrator.getThreadProjection(threadId);
      const botRun = afterBotRun.runs.find((run) => run.userMessageId === botMessageId);
      expect(botRun?.queueHeld).not.toBe(true);
      expect(botRun?.status).not.toBe("queued");
    }).pipe(Effect.provide(integrationLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a takeover inside the dispatch lock holds the bot's queued run on every start path", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-queue-" });
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ThreadControlStore.ThreadControlStore;
      const projectId = ProjectId.make("project:thread-control-queue");
      const threadId = ThreadId.make("thread:control:queue-race");
      yield* seedBotRow("bot-1");
      const firstRun = yield* createThreadWithActiveRun({
        projectId,
        threadId,
        commandPrefix: "queue-race",
        title: "Queue race",
      });
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);

      const botMessageId = MessageId.make("queue-race:bot:msg");
      const botSend = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make("queue-race:bot"),
        messageId: botMessageId,
        text: "Queued bot work",
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "mcp",
        botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
      });
      expect(botSend.delivery).toBe("queued");
      const botRunId = botSend.run.id;

      // The takeover commits before the send's own queued-start pass, so the older bot run
      // is quarantined before the Orchestrator could ever start it.
      const userSend = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make("queue-race:user"),
        messageId: MessageId.make("queue-race:user:msg"),
        text: "User takes over",
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      });
      expect(userSend.delivery).toBe("queued");
      const takenOver = yield* store.getState(environmentId, threadId);
      expect(takenOver.state).toBe("user_taken_over");

      const afterSend = yield* orchestrator.getThreadProjection(threadId);
      const botRun = afterSend.runs.find((run) => run.id === botRunId);
      expect(botRun?.status).toBe("queued");

      // It cannot be promoted to Steer into the running turn.
      const promoted = yield* Effect.result(
        orchestrator.dispatch({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make("queue-race:promote"),
          threadId,
          queuedRunId: botRunId,
          targetRunId: firstRun.id,
          unattended: true,
        }),
      );
      expect(promoted._tag).toBe("Failure");
      const afterPromote = yield* orchestrator.getThreadProjection(threadId);
      expect(afterPromote.runs.find((run) => run.id === botRunId)?.status).toBe("queued");

      // The run-end release tries to start it and holds it instead.
      yield* completeRun(threadId, firstRun.id, "queue-race:first-completed");
      yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));
      yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));
      const afterResume = yield* orchestrator.getThreadProjection(threadId);
      const stillHeld = afterResume.runs.find((run) => run.id === botRunId);
      expect(stillHeld?.status).toBe("queued");
      expect(stillHeld?.queueHeld).toBe(true);

      // Let the user's own queued message finish so "Send now" is judged by thread control
      // rather than by the running-turn precondition.
      const userRun = afterResume.runs.find((run) => run.userMessageId === "queue-race:user:msg");
      expect(userRun).toBeDefined();
      if (userRun === undefined) return;
      yield* completeRun(threadId, userRun.id, "queue-race:user-completed");
      yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));

      // Manual "Send now" cannot start the quarantined command either.
      yield* orchestrator.dispatch({
        type: "queued-run.start",
        commandId: CommandId.make("queue-race:manual-start"),
        threadId,
        runId: botRunId,
      });
      const manualStart = yield* orchestrator.getThreadProjection(threadId);
      const afterManual = manualStart.runs.find((run) => run.id === botRunId);
      expect(afterManual?.status).toBe("queued");
      expect(afterManual?.queueHeld).toBe(true);
    }).pipe(Effect.provide(integrationLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a user takeover stays committed when the send itself is refused after taking over", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-durable-" });
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ThreadControlStore.ThreadControlStore;
      const projectId = ProjectId.make("project:thread-control-durable");
      const threadId = ThreadId.make("thread:control:durable-takeover");
      yield* seedBotRow("bot-1");
      yield* createThreadWithActiveRun({
        projectId,
        threadId,
        commandPrefix: "durable",
        title: "Durable takeover",
      });
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);

      // The user command takes over inside the lock, then fails native validation.
      const refused = yield* Effect.result(
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("durable:user:refused"),
          threadId,
          messageId: MessageId.make("durable:user:msg"),
          text: "User takes over with a bad schema",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          outputSchema: { $ref: "#" },
          createdBy: "user",
          creationSource: "web",
        }),
      );
      expect(refused._tag).toBe("Failure");
      const afterRefusal = yield* store.getState(environmentId, threadId);
      expect(afterRefusal.state).toBe("user_taken_over");
      expect(afterRefusal.controlVersion).toBe(2);
    }).pipe(Effect.provide(integrationLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "a user message in a bot conversation thread never creates or takes over work control",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-conversation-" });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const store = yield* ThreadControlStore.ThreadControlStore;
        const db = yield* BotPersistence.BotDatabase;
        const projectId = ProjectId.make("project:thread-control-conversation");
        const threadId = ThreadId.make("thread:control:conversation");
        yield* seedBotRow("bot-1");
        yield* createThreadWithActiveRun({
          projectId,
          threadId,
          commandPrefix: "conversation",
          title: "Conversation",
        });
        const now = "2026-01-01T00:00:00.000Z";
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                INSERT INTO chats (
                  chat_id, bot_id, kind, title, status, metadata_json,
                  created_epoch, created_at, updated_at
                ) VALUES (
                  'chat-conversation', 'bot-1', 'home', 'Home', 'open', '{}',
                  1, ${now}, ${now}
                )
              `;
              yield* sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id,
                  status, is_current, created_at, updated_at
                ) VALUES (
                  'chat-conversation', 1, 'bot-1', ${environmentId}, ${threadId},
                  'ready', 1, ${now}, ${now}
                )
              `;
            }),
          ),
        );
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);

        const userSend = yield* threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make("conversation:user"),
          messageId: MessageId.make("conversation:user:msg"),
          text: "Talk to the bot",
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "web",
        });
        expect(userSend.delivery).toBe("queued");

        const unchanged = yield* store.getState(environmentId, threadId);
        expect(unchanged.state).toBe("bot_managed");
        expect(unchanged.controlVersion).toBe(1);
        const guards = yield* store.listQueuedCommandGuards(environmentId, threadId);
        expect(guards).toEqual([]);
        const controlRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly state: string }>`
                SELECT state FROM bot_thread_control
                WHERE environment_id = ${environmentId} AND thread_id = ${threadId}
              `,
          ),
        );
        expect(controlRows.map((row) => row.state)).toEqual(["bot_managed"]);

        // Ordinary user-owned threads never gain a control row from a user message.
        const projectThreadId = ThreadId.make("thread:control:ordinary");
        yield* createThreadWithActiveRun({
          projectId,
          threadId: projectThreadId,
          commandPrefix: "ordinary",
          title: "Ordinary",
        });
        yield* threads.sendToThread({
          projectId,
          threadId: projectThreadId,
          commandId: CommandId.make("ordinary:user"),
          messageId: MessageId.make("ordinary:user:msg"),
          text: "Ordinary message",
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "web",
        });
        const ordinaryRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly state: string }>`
                SELECT state FROM bot_thread_control
                WHERE environment_id = ${environmentId} AND thread_id = ${projectThreadId}
              `,
          ),
        );
        expect(ordinaryRows).toEqual([]);
        expect((yield* orchestrator.getThreadProjection(projectThreadId)).thread.id).toBe(
          projectThreadId,
        );
      }).pipe(Effect.provide(integrationLayer(stateDir)));
      yield* fs.remove(stateDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("starts an internal agent-authored queued run on a bot-managed thread", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-wake-" });
    let controlReads = 0;
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ThreadControlStore.ThreadControlStore;
      const projectId = ProjectId.make("project:thread-control-wake");
      const threadId = ThreadId.make("thread:control:wake");
      const firstRun = yield* createThreadWithActiveRun({
        projectId,
        threadId,
        commandPrefix: "wake",
        title: "Internal wake",
      });
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);

      // Restart continuations, PR-watch wakes and delegated completions arrive this way: the
      // Orchestrator dispatches an agent-authored run with no bot guard of its own.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wake:internal"),
        threadId,
        messageId: MessageId.make("wake:internal"),
        text: "Internal continuation",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      const queued = yield* orchestrator.getThreadProjection(threadId);
      const internalRun = queued.runs.find((run) => run.userMessageId === "wake:internal")!;
      expect(internalRun.status).toBe("queued");

      yield* completeRun(threadId, firstRun.id, "wake:first-completed");
      yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));

      // Thread control was consulted, and the guard-less agent run still started.
      expect(controlReads).toBeGreaterThan(0);
      const afterResume = yield* orchestrator.getThreadProjection(threadId);
      const resumed = afterResume.runs.find((run) => run.id === internalRun.id)!;
      expect(resumed.queueHeld).not.toBe(true);
      expect(resumed.status).not.toBe("queued");
    }).pipe(
      Effect.provide(
        integrationLayer(stateDir, () => {
          controlReads += 1;
        }),
      ),
    );
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a control storage failure never holds an ordinary thread's queue", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-storage-" });
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("project:thread-control-storage");
      const threadId = ThreadId.make("thread:control:storage");
      const firstRun = yield* createThreadWithActiveRun({
        projectId,
        threadId,
        commandPrefix: "storage",
        title: "Storage failure",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("storage:queued"),
        threadId,
        messageId: MessageId.make("storage:queued"),
        text: "Queued user send",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });

      // A busy or closed bots.sqlite must fail the start pass, never silently hold the queue.
      const guardCalls = yield* Ref.make(0);
      const failingGuard: BotUpstreamHooks.BotOrchestrationControlHook["Service"] = {
        beforeDispatchInsideLock: () => Effect.void,
        onDispatchRejected: () => Effect.void,
        canStartQueuedRun: () =>
          Ref.update(guardCalls, (n) => n + 1).pipe(
            Effect.andThen(
              Effect.fail(
                new BotUpstreamHooks.BotOrchestrationControlRejectedError({
                  threadId: String(threadId),
                  commandId: "storage:queued",
                  reason: "bots.sqlite is busy",
                  code: "control_unavailable",
                }),
              ),
            ),
          ),
      };
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const completedAt = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("storage:first-completed"),
        type: "run.updated",
        threadId,
        runId: firstRun.id,
        occurredAt: completedAt,
        payload: { ...firstRun, status: "completed", completedAt },
      });
      yield* orchestrator.resumeQueuedRuns.pipe(
        Effect.provideService(BotUpstreamHooks.BotOrchestrationControlHook, failingGuard),
        Effect.timeoutOption("20 seconds"),
      );
      expect(yield* Ref.get(guardCalls)).toBeGreaterThan(0);

      const afterFailure = yield* orchestrator.getThreadProjection(threadId);
      const queuedRun = afterFailure.runs.find((run) => run.userMessageId === "storage:queued")!;
      expect(queuedRun.status).toBe("queued");
      expect(queuedRun.queueHeld).not.toBe(true);

      // The failure is not sticky: a healthy control read starts the run.
      const realHook = yield* BotUpstreamHooks.BotOrchestrationControlHook;
      yield* orchestrator.resumeQueuedRuns.pipe(
        Effect.provideService(BotUpstreamHooks.BotOrchestrationControlHook, realHook),
        Effect.timeoutOption("20 seconds"),
      );
      const afterRecovery = yield* orchestrator.getThreadProjection(threadId);
      expect(afterRecovery.runs.find((run) => run.id === queuedRun.id)?.status).not.toBe("queued");
    }).pipe(Effect.provide(integrationLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("blocks quarantined bot commands from starting through Orchestrator hooks", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-int-" });
    yield* hookScenario().pipe(Effect.provide(integrationLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

const hookScenario = Effect.fn("ThreadControlTest.hookScenario")(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const store = yield* ThreadControlStore.ThreadControlStore;
  const projectId = ProjectId.make("project:thread-control-int");
  const threadId = ThreadId.make("thread:control:integration");

  yield* seedBotRow("bot-1");
  yield* createThreadWithActiveRun({
    projectId,
    threadId,
    commandPrefix: "control-int",
    title: "Control integration",
  });
  yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);

  const botControl = {
    botId: "bot-1",
    bindingId: "binding-1",
    expectedControlVersion: 1,
  } as const;
  const bot1 = yield* threads.sendToThread({
    projectId,
    threadId,
    commandId: CommandId.make("control-int:bot:1"),
    messageId: MessageId.make("control-int:bot:msg:1"),
    text: "Queued bot command 1",
    attachments: [],
    mode: "queue",
    createdBy: "agent",
    creationSource: "mcp",
    botControl,
  });
  const bot2 = yield* threads.sendToThread({
    projectId,
    threadId,
    commandId: CommandId.make("control-int:bot:2"),
    messageId: MessageId.make("control-int:bot:msg:2"),
    text: "Queued bot command 2",
    attachments: [],
    mode: "queue",
    createdBy: "agent",
    creationSource: "mcp",
    botControl,
  });
  expect(bot1.delivery).toBe("queued");
  expect(bot2.delivery).toBe("queued");
  expect(bot1.run.userMessageId).toBe(MessageId.make("control-int:bot:msg:1"));
  expect(bot2.run.userMessageId).toBe(MessageId.make("control-int:bot:msg:2"));
  yield* hookScenarioRest({
    projectId,
    threadId,
    botRunIds: [bot1.run.id, bot2.run.id],
  });
});

const hookScenarioRest = Effect.fn("ThreadControlTest.hookScenarioRest")(function* (input: {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly botRunIds: ReadonlyArray<RunId>;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const store = yield* ThreadControlStore.ThreadControlStore;
  const { projectId, threadId, botRunIds } = input;

  const userSend = yield* threads.sendToThread({
    projectId,
    threadId,
    commandId: CommandId.make("control-int:user:1"),
    messageId: MessageId.make("control-int:user:msg:1"),
    text: "User takes over",
    attachments: [],
    mode: "queue",
    createdBy: "user",
    creationSource: "web",
  });
  expect(userSend.delivery).toBe("queued");

  const afterTakeover = yield* store.getState(environmentId, threadId);
  expect(afterTakeover.state).toBe("user_taken_over");
  expect(afterTakeover.controlVersion).toBe(2);
  const guardsAfterTakeover = yield* store.listQueuedCommandGuards(environmentId, threadId);
  expect(guardsAfterTakeover.map((row) => row.status)).toEqual(["quarantined", "quarantined"]);
  expect(guardsAfterTakeover.map((row) => row.messageId)).toEqual([
    MessageId.make("control-int:bot:msg:1"),
    MessageId.make("control-int:bot:msg:2"),
  ]);
  expect(
    yield* store.canStartQueuedRun({
      environmentId,
      threadId,
      runId: botRunIds[0]!,
      messageId: MessageId.make("control-int:bot:msg:1"),
      createdBy: "agent",
    }),
  ).toBe(false);

  const activeProjection = yield* orchestrator.getThreadProjection(threadId);
  const activeRun = activeProjection.runs.find((run) => run.status === "running")!;
  const completedAt = yield* DateTime.now;
  yield* projections.apply({
    id: EventId.make("control-int:first-completed"),
    type: "run.updated",
    threadId,
    runId: activeRun.id,
    occurredAt: completedAt,
    payload: { ...activeRun, status: "completed", completedAt },
  });

  const beforeResume = yield* orchestrator.getThreadProjection(threadId);
  for (const runId of botRunIds) {
    const run = beforeResume.runs.find((candidate) => candidate.id === runId);
    expect(run?.status).toBe("queued");
  }

  yield* orchestrator.resumeQueuedRuns;
  yield* orchestrator.resumeQueuedRuns;

  const blocked = yield* orchestrator.getThreadProjection(threadId);
  for (const runId of botRunIds) {
    const run = blocked.runs.find((candidate) => candidate.id === runId);
    expect(run?.status).toBe("queued");
    expect(run?.queueHeld).toBe(true);
  }

  const handedBack = yield* store.handBackToBot(environmentId, threadId, "bot-1", "binding-1", 2);
  expect(handedBack.state).toBe("bot_managed");
  expect(handedBack.controlVersion).toBe(3);
  const guardsAfterHandback = yield* store.listQueuedCommandGuards(environmentId, threadId);
  expect(guardsAfterHandback.map((row) => row.status)).toEqual(["quarantined", "quarantined"]);

  yield* orchestrator.resumeQueuedRuns;
  const afterHandback = yield* orchestrator.getThreadProjection(threadId);
  for (const runId of botRunIds) {
    const run = afterHandback.runs.find((candidate) => candidate.id === runId);
    expect(run?.status).toBe("queued");
    expect(run?.queueHeld).toBe(true);
  }
});

it.live("observing a finished child task never reads, acknowledges, or messages it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-observer-" });
    const observationEnvironmentId = EnvironmentId.make("environment:observer");
    const dispatched: Array<string> = [];
    const sends: Array<string> = [];

    const layerObserved = ThreadObserverService.layer.pipe(
      Layer.provideMerge(
        Layer.effect(
          ThreadManagementService.ThreadManagementService,
          Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
            ThreadManagementService.ThreadManagementService.of({
              ...real,
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatched.push(command.type);
                }).pipe(Effect.andThen(real.dispatch(command))),
              sendToThread: (input) =>
                Effect.sync(() => {
                  sends.push(input.messageId);
                }).pipe(Effect.andThen(real.sendToThread(input))),
            }),
          ),
        ),
      ),
      Layer.provideMerge(integrationLayer(stateDir)),
    );

    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const observer = yield* ThreadObserverService.ThreadObserverService;
      const projectId = ProjectId.make("project:thread-observer");
      const parentThreadId = ThreadId.make("thread:observer-parent");
      const parentRun = yield* createThreadWithActiveRun({
        projectId,
        threadId: parentThreadId,
        commandPrefix: "observer-parent",
        title: "Observer parent",
      });
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("observer-parent:delegate"),
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: "Do the child work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "settled_only",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const parent = yield* orchestrator.getThreadProjection(parentThreadId);
      const task = parent.subagents[0]!;
      const childThreadId = task.childThreadId!;
      const childRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("observer:child-completed"),
            type: "run.updated",
            threadId: childThreadId,
            runId: childRun.id,
            occurredAt: now,
            payload: { ...childRun, status: "completed", completedAt: now },
          },
          {
            id: EventId.make("observer:task-completed"),
            type: "subagent.updated",
            threadId: parentThreadId,
            runId: parentRun.id,
            occurredAt: now,
            payload: {
              ...task,
              status: "completed",
              result: "Child result",
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      const finished = yield* orchestrator.getThreadProjection(parentThreadId);
      expect(finished.subagents[0]?.completionDelivery?.state).not.toBe("acknowledged");

      const input = {
        observerBotId: "bot-observer",
        environmentId: observationEnvironmentId,
        threadId: childThreadId,
        limit: 50,
        view: "activity" as const,
      };
      const first = yield* observer.observeThread(input);
      expect(first.itemsObserved).toBeGreaterThan(0);
      expect(first.lastPosition).not.toBeNull();
      const second = yield* observer.observeThread(input);
      expect(second.previousPosition).toBe(first.lastPosition);
      expect(second.lastPosition).toBe(first.lastPosition);
      expect(second.itemsObserved).toBe(0);

      const cursor = yield* observer.getCursor({
        observerBotId: "bot-observer",
        environmentId: observationEnvironmentId,
        threadId: childThreadId,
      });
      expect(Option.isSome(cursor) && cursor.value.lastPosition).toBe(first.lastPosition);
      // Reading the timeline never dispatches an acknowledgement, a task read, or a send.
      expect(dispatched).toEqual([]);
      expect(sends).toEqual([]);
      const unobserved = yield* orchestrator.getThreadProjection(parentThreadId);
      expect(unobserved.subagents[0]?.completionDelivery?.state).not.toBe("acknowledged");

      // The parent's own acknowledgement still runs, exactly once, after both observes.
      yield* orchestrator.dispatch({
        type: "delegated_task.completion-delivery.acknowledge",
        commandId: CommandId.make("observer-parent:ack"),
        parentThreadId,
        taskId: task.id,
        observedByRunId: parentRun.id,
      });
      const acknowledged = yield* orchestrator.getThreadProjection(parentThreadId);
      expect(acknowledged.subagents[0]?.completionDelivery).toMatchObject({
        state: "acknowledged",
        observedByRunId: parentRun.id,
      });
      // The parent's acknowledgement, not the observer, settled the task: observing again still
      // returns an empty delta and leaves the acknowledgement alone.
      const afterAck = yield* observer.observeThread(input);
      expect(afterAck.itemsObserved).toBe(0);
      expect(afterAck.lastPosition).toBe(first.lastPosition);
      const stillAcknowledged = yield* orchestrator.getThreadProjection(parentThreadId);
      expect(stillAcknowledged.subagents[0]?.completionDelivery).toMatchObject({
        state: "acknowledged",
        observedByRunId: parentRun.id,
      });
      expect(dispatched).toEqual([]);
      expect(sends).toEqual([]);
    }).pipe(Effect.provide(layerObserved));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a quarantined queued bot run is held while the next unheld queued run starts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-skip-" });
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ThreadControlStore.ThreadControlStore;
      const projectId = ProjectId.make("project:thread-control-skip");
      const threadId = ThreadId.make("thread:control:skip-quarantined");
      yield* seedBotRow("bot-1");
      const firstRun = yield* createThreadWithActiveRun({
        projectId,
        threadId,
        commandPrefix: "skip",
        title: "Skip quarantined",
      });
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      const botMessageId = MessageId.make("skip:bot:msg");
      const botSend = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make("skip:bot"),
        messageId: botMessageId,
        text: "Quarantined bot work",
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "mcp",
        botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
      });
      expect(botSend.delivery).toBe("queued");
      const botRunId = botSend.run.id;

      // The user takes over with their own queued message behind the bot's.
      const userMessageId = MessageId.make("skip:user:msg");
      const userSend = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make("skip:user"),
        messageId: userMessageId,
        text: "User work that must still start",
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      });
      expect(userSend.delivery).toBe("queued");
      const userRunId = userSend.run.id;

      yield* completeRun(threadId, firstRun.id, "skip:first-completed");
      yield* orchestrator.resumeQueuedRuns.pipe(Effect.timeoutOption("20 seconds"));
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const botRun = projection.runs.find((run) => run.id === botRunId);
      const userRun = projection.runs.find((run) => run.id === userRunId);
      // The quarantined bot run is held instead of stranding the user's run behind it.
      expect(botRun?.status).toBe("queued");
      expect(botRun?.queueHeld).toBe(true);
      expect(userRun?.status).not.toBe("queued");
    }).pipe(Effect.provide(integrationLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a pre-commit queue refusal after the bot gate releases the active guard", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-guard-" });
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ThreadControlStore.ThreadControlStore;
      const projectId = ProjectId.make("project:thread-control-guard");
      const threadId = ThreadId.make("thread:control:guard-cleanup");
      yield* seedBotRow("bot-1");
      const firstRun = yield* createThreadWithActiveRun({
        projectId,
        threadId,
        commandPrefix: "guard",
        title: "Guard cleanup",
      });
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      // One bot command waits in the queue when the next send's start pass runs.
      const queuedCommandId = CommandId.make("guard:queued");
      const queued = yield* threads.sendToThread({
        projectId,
        threadId,
        commandId: queuedCommandId,
        messageId: MessageId.make("guard:queued:msg"),
        text: "Already queued bot work",
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "mcp",
        botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
      });
      expect(queued.delivery).toBe("queued");
      yield* completeRun(threadId, firstRun.id, "guard:first-completed");
      const idle = yield* orchestrator.getThreadProjection(threadId);
      expect(idle.runs.find((run) => run.id === queued.run.id)?.status).toBe("queued");

      // The stored control read fails after the gate registered the new send's active guard.
      const commandId = CommandId.make("guard:bot-send");
      const refused = yield* Effect.result(
        threads.sendToThread({
          projectId,
          threadId,
          commandId,
          messageId: MessageId.make("guard:bot:msg"),
          text: "Send now",
          attachments: [],
          mode: "auto",
          createdBy: "agent",
          creationSource: "mcp",
          botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
        }),
      );
      expect(refused._tag).toBe("Failure");
      // The refused send leaves no active guard behind; the older queued command keeps its own.
      const guards = yield* store.listQueuedCommandGuards(environmentId, threadId);
      expect(guards.filter((guard) => guard.commandId === commandId)).toEqual([]);
      expect(guards.filter((guard) => guard.status === "active")).toEqual([
        expect.objectContaining({ commandId: queuedCommandId, status: "active" }),
      ]);
    }).pipe(Effect.provide(integrationLayer(stateDir, undefined, { failStartQueuedRun: true })));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);
