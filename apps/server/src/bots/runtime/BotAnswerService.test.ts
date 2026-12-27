import { EnvironmentId, type RunId } from "@t3tools/contracts/baseSchemas";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotAnswer from "./BotAnswerService.ts";

const BOT_ID = "bot-answer-1";
const HOME_ENV = "env-home-1";
const HOME_THREAD = "thread-home-1";
const NATIVE_ENV = "env-worker-1";
const NATIVE_THREAD = "thread-worker-1";
const NOW = "2026-01-02T03:04:05.000Z";

type AnswerServices =
  | BotAnswer.BotAnswerService
  | BotRepository.BotRepository
  | BotPersistence.BotDatabase
  | SqlClient.SqlClient;

const answerLayer = (stateDir: string) => {
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir,
    dbPath: `${stateDir}/bots.sqlite`,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  const environment = Layer.succeed(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(EnvironmentId.make(HOME_ENV)),
      getDescriptor: Effect.succeed({
        environmentId: EnvironmentId.make(HOME_ENV),
        label: "test-home",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "test",
        capabilities: {},
      } as never),
    }),
  );
  // `provideMerge` puts the environment and the database in the layer's own construction context,
  // so the answer service can resolve this machine's id while it is built.
  return Layer.merge(BotAnswer.layer, BotRepository.layer).pipe(
    Layer.provideMerge(database),
    Layer.provideMerge(environment),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: `${stateDir}/bots.sqlite` })),
    Layer.provide(NodeServices.layer),
  );
};

const withAnswerEnv = <A, E>(
  use: Effect.Effect<A, E, AnswerServices>,
): Effect.Effect<
  A,
  | E
  | PlatformError.PlatformError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | BotPersistence.BotMigrationError
  | SqlError.SqlError,
  never
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-answer-" });
    const stateDir = path.join(root, "state");
    yield* fs.makeDirectory(stateDir, { recursive: true });
    return yield* use.pipe(
      Effect.provide(answerLayer(stateDir)),
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const bindChat = (chatId: string, environmentId: string, threadId: string) =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    yield* db.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO chat_bindings (
            chat_id, generation, bot_id, environment_id, thread_id, status,
            operation_id, is_current, failure_json, created_at, updated_at
          ) VALUES (
            ${chatId}, 1, ${BOT_ID}, ${environmentId}, ${threadId}, 'ready',
            NULL, 1, NULL, ${NOW}, ${NOW}
          )
        `;
      }),
    );
  });

const seedBotWithHome = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;
  yield* repository.createBot({ botId: BOT_ID, name: "Answer Bot" });
  const home = yield* repository.getHomeChat(BOT_ID);
  yield* bindChat(home.chatId, HOME_ENV, HOME_THREAD);
  return home;
});

interface OutboxRow {
  readonly action_id: string;
  readonly target_environment_id: string;
  readonly target_thread_id: string | null;
  readonly command_type: string;
  readonly payload_json: string;
  readonly operation_id: string | null;
  readonly step_key: string | null;
  readonly command_id: string | null;
  readonly status: string;
  readonly authority: string;
}

const listOutbox = () =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    return yield* db.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<OutboxRow>`
          SELECT
            action_id,
            target_environment_id,
            target_thread_id,
            command_type,
            payload_json,
            operation_id,
            step_key,
            command_id,
            status,
            authority
          FROM bot_outbox_actions
          ORDER BY created_at ASC, action_id ASC
        `;
      }),
    );
  });

const countRows = (table: "bot_requests" | "bot_changes" | "item_comments") =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    return yield* db.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql.unsafe<{ readonly count: number }>(
          `SELECT COUNT(*) AS count FROM ${table}`,
        );
        return Number(rows[0]?.count ?? 0);
      }),
    );
  });

const countChangesOf = (resourceKind: string) =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    return yield* db.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM bot_changes WHERE resource_kind = ${resourceKind}
        `;
        return Number(rows[0]?.count ?? 0);
      }),
    );
  });

const setOutboxStatus = (actionId: string, status: string) =>
  Effect.gen(function* () {
    const db = yield* BotPersistence.BotDatabase;
    yield* db.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          UPDATE bot_outbox_actions SET status = ${status} WHERE action_id = ${actionId}
        `;
      }),
    );
  });

const readWait = (waitId: string) =>
  Effect.gen(function* () {
    const repository = yield* BotRepository.BotRepository;
    return yield* repository.getWait(waitId);
  });

it.effect(
  "a desktop and a mobile answer to the same wait resolve it once and enqueue one delivery",
  () =>
    withAnswerEnv(
      Effect.gen(function* () {
        const answer = yield* BotAnswer.BotAnswerService;
        const repository = yield* BotRepository.BotRepository;
        const home = yield* seedBotWithHome;
        const item = yield* repository.createItem({
          botId: BOT_ID,
          chatId: home.chatId,
          title: "Deploy to prod?",
          status: "needs_you",
        });
        const wait = yield* repository.upsertWait({
          botId: BOT_ID,
          chatId: home.chatId,
          itemId: item.itemId,
          kind: "decision",
          reason: "Deploy build 1234 to production?",
        });

        const answers = yield* Effect.all(
          [
            answer.answerPending({
              callerNamespace: "desktop",
              botId: BOT_ID,
              waitId: wait.waitId,
              clientRequestId: "answer-desktop-1",
              decision: { kind: "approve" },
            }),
            answer.answerPending({
              callerNamespace: "mobile",
              botId: BOT_ID,
              waitId: wait.waitId,
              clientRequestId: "answer-mobile-1",
              decision: { kind: "approve" },
            }),
          ],
          { concurrency: "unbounded" },
        );

        const applied = answers.filter((result) => result.applied);
        const second = answers.filter((result) => !result.applied);
        assert.equal(applied.length, 1, "exactly one device applies the answer");
        assert.equal(second.length, 1, "the other device learns it was already answered");
        const winner = applied[0];
        const loser = second[0];
        assert.isDefined(winner);
        assert.isDefined(loser);
        if (winner === undefined || loser === undefined) return;

        assert.equal(winner.outcome, "applied");
        assert.equal(winner.replayed, false);
        assert.equal(winner.wait.status, "resolved");
        assert.equal(winner.wait.resolution, "approve");
        assert.equal(winner.item?.status, "working");
        assert.equal(winner.deliveryActionId, BotAnswer.botAnswerActionId(wait.waitId));
        assert.equal(winner.deliveryCommandId, BotAnswer.botAnswerCommandId(wait.waitId));

        assert.equal(loser.outcome, "already_resolved");
        assert.isTrue(loser.alreadyResolved);
        assert.isNull(loser.deliveryActionId);
        assert.isNull(loser.deliveryCommandId);
        assert.equal(loser.resolvedBy?.clientRequestId, winner.resolvedBy?.clientRequestId);

        const outbox = yield* listOutbox();
        assert.equal(outbox.length, 1, "the race creates exactly one outbox action");
        const action = outbox[0];
        assert.isDefined(action);
        assert.equal(action?.operation_id, `answer:${wait.waitId}`);
        assert.equal(action?.step_key, "deliver");
        assert.equal(action?.command_id, `command:bot:answer:${wait.waitId}`);
        assert.equal(action?.command_type, "chat.turn");
        assert.equal(action?.target_environment_id, HOME_ENV);
        assert.equal(action?.target_thread_id, HOME_THREAD);
        assert.equal(action?.status, "pending");

        const storedItem = yield* repository.getItem(item.itemId);
        assert.equal(
          storedItem.status,
          "working",
          "needs_you clears once the last ask is answered",
        );
        assert.equal(storedItem.version, item.version + 1);
        assert.equal(yield* countChangesOf("wait"), 1);
        assert.equal(yield* countChangesOf("item"), 1);
        assert.equal(yield* countRows("item_comments"), 1);

        const storedWait = yield* readWait(wait.waitId);
        assert.equal(storedWait.status, "resolved");
        assert.equal(storedWait.metadata.version, 2);
      }),
    ),
);

it.effect(
  "a same-client retry replays the answer and a reused key with a new decision conflicts",
  () =>
    withAnswerEnv(
      Effect.gen(function* () {
        const answer = yield* BotAnswer.BotAnswerService;
        const repository = yield* BotRepository.BotRepository;
        const home = yield* seedBotWithHome;
        const wait = yield* repository.upsertWait({
          botId: BOT_ID,
          chatId: home.chatId,
          kind: "question",
          reason: "Which branch should I merge?",
        });

        const request = {
          callerNamespace: "desktop",
          botId: BOT_ID,
          waitId: wait.waitId,
          clientRequestId: "answer-retry-1",
          decision: { kind: "answer", text: "merge into main" },
        } as const;
        const first = yield* answer.answerPending(request);
        assert.isTrue(first.applied);
        assert.isFalse(first.replayed);

        const replay = yield* answer.answerPending(request);
        assert.isTrue(replay.applied);
        assert.isTrue(replay.replayed);
        assert.equal(replay.deliveryActionId, first.deliveryActionId);
        assert.equal(replay.wait.status, "resolved");
        assert.equal(replay.wait.decision?.text, "merge into main");
        assert.equal((yield* listOutbox()).length, 1, "a replay never enqueues a second action");
        assert.equal(yield* countRows("item_comments"), 0, "the wait had no item to comment on");

        const conflict = yield* Effect.flip(
          answer.answerPending({
            ...request,
            decision: { kind: "reject" },
          }),
        );
        assert.equal(conflict._tag, "BotAnswerConflictError");
        if (conflict._tag !== "BotAnswerConflictError") return;
        assert.equal(conflict.reason, "client_request_id_reused");

        const otherDevice = yield* answer.answerPending({
          callerNamespace: "mobile",
          botId: BOT_ID,
          waitId: wait.waitId,
          clientRequestId: "answer-other-1",
          decision: { kind: "answer", text: "merge into main" },
        });
        assert.equal(otherDevice.outcome, "already_resolved");
        assert.isNull(otherDevice.deliveryActionId);
        assert.equal((yield* listOutbox()).length, 1);

        // A caller that must own the resolution gets a typed conflict instead of the outcome.
        const strict = yield* Effect.flip(
          answer.answerPending({
            callerNamespace: "mobile",
            botId: BOT_ID,
            waitId: wait.waitId,
            clientRequestId: "answer-strict-1",
            requireApply: true,
            decision: { kind: "answer", text: "merge into main" },
          }),
        );
        assert.equal(strict._tag, "BotAnswerConflictError");
        if (strict._tag !== "BotAnswerConflictError") return;
        assert.equal(strict.reason, "already_resolved");
        assert.equal((yield* listOutbox()).length, 1);
        assert.equal(
          yield* countRows("bot_requests"),
          2,
          "the strict attempt reserves nothing on top of the applied and replayed requests",
        );
      }),
    ),
);

it.effect("H's own delivery is Home only on this bot's recorded Home machine", () =>
  withAnswerEnv(
    Effect.gen(function* () {
      const answer = yield* BotAnswer.BotAnswerService;
      const repository = yield* BotRepository.BotRepository;
      const db = yield* BotPersistence.BotDatabase;
      const home = yield* seedBotWithHome;
      const setHome = (homeMachineId: string) =>
        db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id,
                home_machine_id, updated_at
              ) VALUES (
                ${BOT_ID}, ${HOME_ENV}, 1, 'active', NULL, ${homeMachineId}, ${NOW}
              )
              ON CONFLICT(bot_id) DO UPDATE SET home_machine_id = excluded.home_machine_id
            `,
          ),
        );
      const askAndAnswer = (waitSuffix: string) =>
        Effect.gen(function* () {
          const wait = yield* repository.upsertWait({
            botId: BOT_ID,
            chatId: home.chatId,
            kind: "question",
            reason: `Which branch for ${waitSuffix}?`,
          });
          yield* answer.answerPending({
            callerNamespace: `desktop-${waitSuffix}`,
            botId: BOT_ID,
            waitId: wait.waitId,
            clientRequestId: `answer-${waitSuffix}`,
            decision: { kind: "answer", text: "main" },
          });
          const outbox = yield* listOutbox();
          return outbox.find((row) => row.action_id === BotAnswer.botAnswerActionId(wait.waitId));
        });

      // The bot store records another machine as Home: this machine executes, so its epoch fence
      // must stay in force (a `home` action would skip it).
      yield* setHome("env-other-home");
      assert.equal((yield* askAndAnswer("elsewhere"))?.authority, "coordinator");

      // On the recorded Home machine the delivery is H's own and survives an epoch change.
      yield* setHome(HOME_ENV);
      assert.equal((yield* askAndAnswer("here"))?.authority, "home");
    }),
  ),
);

it.effect("a passive external CI wait is not a human decision and stays out of needs_you", () =>
  withAnswerEnv(
    Effect.gen(function* () {
      const answer = yield* BotAnswer.BotAnswerService;
      const repository = yield* BotRepository.BotRepository;
      yield* seedBotWithHome;
      const item = yield* repository.createItem({
        botId: BOT_ID,
        title: "Wait for CI on PR 88",
        status: "waiting",
      });
      const wait = yield* repository.upsertWait({
        botId: BOT_ID,
        itemId: item.itemId,
        kind: "external_ci",
        reason: "Watching pull request 88 at 1a2b3c4d",
        metadata: { watchId: "watch-88", prKey: "owner/repo#88" },
      });

      const rejected = yield* Effect.flip(
        answer.answerPending({
          callerNamespace: "desktop",
          botId: BOT_ID,
          waitId: wait.waitId,
          clientRequestId: "answer-ci-1",
          decision: { kind: "approve" },
        }),
      );
      assert.equal(rejected._tag, "BotAnswerValidationError");
      if (rejected._tag !== "BotAnswerValidationError") return;
      assert.equal(rejected.field, "waitId");
      assert.include(rejected.reason, "event wait");

      const storedWait = yield* readWait(wait.waitId);
      assert.equal(storedWait.status, "active");
      assert.equal((yield* repository.getItem(item.itemId)).status, "waiting");
      assert.equal((yield* listOutbox()).length, 0);
      assert.equal(yield* countChangesOf("wait"), 0);
      assert.equal(yield* countChangesOf("item"), 0);
      assert.equal(yield* countRows("bot_requests"), 0, "a rejected answer reserves no request");
    }),
  ),
);

it.effect(
  "a native request that already ended records the decision and never approves a new run",
  () =>
    withAnswerEnv(
      Effect.gen(function* () {
        const answer = yield* BotAnswer.BotAnswerService;
        const repository = yield* BotRepository.BotRepository;
        yield* seedBotWithHome;
        const item = yield* repository.createItem({
          botId: BOT_ID,
          title: "Approve the migration command",
          status: "needs_you",
        });
        const origin = {
          environmentId: NATIVE_ENV,
          threadId: NATIVE_THREAD,
          runId: "run-old",
          requestId: "request-migration",
          version: 2,
        } as const;
        const wait = yield* repository.upsertWait({
          botId: BOT_ID,
          itemId: item.itemId,
          kind: "native_request",
          reason: "Run the migration against staging",
          metadata: { origin, tool: "shell" },
        });

        const probed: Array<string | undefined> = [];
        const stale = yield* answer.answerPending({
          callerNamespace: "desktop",
          botId: BOT_ID,
          waitId: wait.waitId,
          clientRequestId: "answer-native-stale-1",
          decision: { kind: "approve" },
          verifyOriginalRequest: (seen) => {
            probed.push(seen.runId);
            return Effect.succeed({ state: "ended" as const, reason: "the run was interrupted" });
          },
        });

        assert.deepStrictEqual(probed, ["run-old"], "the probe targets the original run only");
        assert.isTrue(stale.applied);
        assert.equal(stale.outcome, "stale_original_request");
        assert.isTrue(stale.staleOriginalRequest);
        assert.isNull(stale.deliveryActionId);
        assert.equal(stale.deliveryDeferredReason, "stale_original_request");
        assert.include(stale.notice ?? "", "already ended");
        assert.equal(stale.wait.status, "resolved");
        assert.equal((yield* listOutbox()).length, 0, "nothing is enqueued for an ended request");
        assert.equal((yield* repository.getItem(item.itemId)).status, "working");
        const storedWait = yield* readWait(wait.waitId);
        assert.isTrue(storedWait.metadata.stale_original_request);
      }),
    ),
);

it.effect(
  "delivering a native decision verifies the original run and cancels on a different one",
  () =>
    withAnswerEnv(
      Effect.gen(function* () {
        const answer = yield* BotAnswer.BotAnswerService;
        const repository = yield* BotRepository.BotRepository;
        yield* seedBotWithHome;

        const liveOrigin = {
          environmentId: NATIVE_ENV,
          threadId: NATIVE_THREAD,
          runId: "run-live",
          requestId: "request-live",
          version: 3,
        } as const;
        const liveWait = yield* repository.upsertWait({
          botId: BOT_ID,
          kind: "approval",
          reason: "Allow the shell command",
          metadata: { origin: liveOrigin, ask: "approval" },
        });
        const applied = yield* answer.answerPending({
          callerNamespace: "mobile",
          botId: BOT_ID,
          waitId: liveWait.waitId,
          clientRequestId: "answer-native-live-1",
          decision: { kind: "approve" },
        });
        assert.isTrue(applied.applied);
        assert.isFalse(applied.staleOriginalRequest);
        const liveActionId = applied.deliveryActionId;
        assert.isDefined(liveActionId);
        if (liveActionId === null) return;

        const liveOutbox = yield* listOutbox();
        assert.equal(liveOutbox.length, 1);
        assert.equal(liveOutbox[0]?.command_type, "native.decision");
        assert.equal(liveOutbox[0]?.target_environment_id, NATIVE_ENV);
        assert.equal(liveOutbox[0]?.target_thread_id, NATIVE_THREAD);
        const livePayload = JSON.parse(liveOutbox[0]?.payload_json ?? "{}") as {
          readonly origin?: { readonly runId?: string; readonly requestId?: string };
        };
        assert.equal(livePayload.origin?.runId, "run-live");
        assert.equal(livePayload.origin?.requestId, "request-live");

        const verified: Array<string | undefined> = [];
        const delivered = yield* answer.deliverNativeDecision(liveActionId, (seen) => {
          verified.push(seen.runId);
          return Effect.succeed({ state: "live" as const, runId: "run-live" as RunId });
        });
        assert.deepStrictEqual(verified, ["run-live"]);
        assert.equal(delivered.outcome, "deliver");
        assert.isFalse(delivered.staleOriginalRequest);
        assert.equal(delivered.commandId, `command:bot:answer:${liveWait.waitId}`);
        assert.equal(delivered.origin?.requestId, "request-live");

        // Re-checking before dispatch keeps the same command id, so the target sees one command.
        const repeated = yield* answer.deliverNativeDecision(liveActionId, () =>
          Effect.succeed({ state: "live" as const, runId: "run-live" as RunId }),
        );
        assert.equal(repeated.outcome, "deliver");
        assert.equal(repeated.commandId, delivered.commandId);

        // Once the target accepted it, the decision is never delivered again.
        yield* setOutboxStatus(liveActionId, "accepted");
        const again = yield* answer.deliverNativeDecision(liveActionId, () =>
          Effect.succeed({ state: "unknown" as const, reason: "never re-verified" }),
        );
        assert.equal(again.outcome, "already_delivered");

        // A newer run on the same thread must never receive the owner's approval.
        const oldWait = yield* repository.upsertWait({
          botId: BOT_ID,
          kind: "approval",
          reason: "Allow the file write",
          metadata: {
            origin: { ...liveOrigin, runId: "run-original", requestId: "request-original" },
            ask: "approval",
          },
        });
        const pending = yield* answer.answerPending({
          callerNamespace: "mobile",
          botId: BOT_ID,
          waitId: oldWait.waitId,
          clientRequestId: "answer-native-old-1",
          decision: { kind: "approve" },
        });
        const oldActionId = pending.deliveryActionId;
        assert.isDefined(oldActionId);
        if (oldActionId === null) return;

        const stale = yield* answer.deliverNativeDecision(oldActionId, () =>
          Effect.succeed({ state: "live" as const, runId: "run-newer" as RunId }),
        );
        assert.equal(stale.outcome, "stale");
        assert.isTrue(stale.staleOriginalRequest);
        assert.equal(stale.origin?.runId, "run-original");
        assert.include(stale.notice ?? "", "already ended");

        const oldRow = (yield* listOutbox()).find((row) => row.action_id === oldActionId);
        assert.equal(oldRow?.status, "cancelled", "the superseded approval is never dispatched");
        const oldPayload = JSON.parse(oldRow?.payload_json ?? "{}") as {
          readonly origin?: { readonly runId?: string };
        };
        assert.equal(oldPayload.origin?.runId, "run-original");
        const oldWaitRow = yield* readWait(oldWait.waitId);
        assert.isTrue(oldWaitRow.metadata.stale_original_request);
      }),
    ),
);
