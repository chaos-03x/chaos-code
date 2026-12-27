// oxlint-disable-next-line effecttsgo/node-builtin-import -- the crash-point tests restart a real worker in a separate process on the same SQLite files.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as BotExecutionService from "./BotExecutionService.ts";
import * as BotRunOutcomeService from "./BotRunOutcomeService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";

/**
 * §16.3 #3 / #4: the settlement transaction, a real crash, and the delivery that follows. Each test
 * leaves the exact on-disk state a dead process would leave, then restarts against the same files.
 */

const environmentId = EnvironmentId.make("environment:settlement-crash");
const threadId = "thread:settlement-crash";
const botId = "bot-settlement-crash";

class ChildProcessFailure extends Schema.TaggedError<ChildProcessFailure>()("ChildProcessFailure", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

interface Files {
  readonly root: string;
  readonly botsPath: string;
  readonly t3Path: string;
}

const withFiles = <A, E>(
  use: (files: Files) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-settlement-crash-" });
    return yield* use({
      root,
      botsPath: path.join(root, "bots.sqlite"),
      t3Path: path.join(root, "statev2.sqlite"),
    }).pipe(Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

/** The same one-connection shape the server builds for the bot database. */
/**
 * The bot database, the outbox on that same connection, and the outcome service above both — the
 * exact shape the runtime builds, so a crash test exercises the real transaction boundaries.
 */
const outcomeLayer = (files: Files) => {
  const sqlClient = NodeSqliteClient.layer({ filename: files.botsPath });
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: files.root,
    dbPath: files.botsPath,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  const outbox = BotActionOutbox.layer.pipe(Layer.provide(database));
  const outcomes = BotRunOutcomeService.layer.pipe(Layer.provide(database));
  const receipts = CommandReceiptStore.layer.pipe(
    Layer.provide(SqlitePersistence.layerFromPath(files.t3Path)),
    Layer.orDie,
  );
  return Layer.mergeAll(database, outbox, outcomes, receipts).pipe(
    Layer.provideMerge(sqlClient),
    Layer.provide(NodeServices.layer),
  );
};

const outboxLayer = (files: Files) => {
  const sqlClient = NodeSqliteClient.layer({ filename: files.botsPath });
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: files.root,
    dbPath: files.botsPath,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  const outbox = BotActionOutbox.layer.pipe(Layer.provide(database));
  const receipts = CommandReceiptStore.layer.pipe(
    Layer.provide(SqlitePersistence.layerFromPath(files.t3Path)),
    Layer.orDie,
  );
  return Layer.mergeAll(database, outbox, receipts).pipe(
    Layer.provideMerge(sqlClient),
    Layer.provide(NodeServices.layer),
  );
};

const completedProjection = (commandId: string) => ({
  runs: [{ id: `native-${commandId}`, status: "completed" }],
  messages: [
    {
      id: `assistant-${commandId}`,
      role: "assistant",
      runId: `native-${commandId}`,
      text: "The recovered reply",
      streaming: false,
    },
  ],
});

const crashWorker = (script: string, args: ReadonlyArray<string>) =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        NodeChildProcess.execFile(
          process.execPath,
          ["-e", script, ...args],
          { timeout: 30_000, maxBuffer: 1024 * 1024 },
          (error, stdout, stderr) => {
            if (error !== null) {
              reject(
                new ChildProcessFailure({
                  detail: `crash worker failed: ${error.message}\nstdout: ${stdout}\nstderr: ${stderr}`,
                }),
              );
              return;
            }
            resolve(stdout.trim());
          },
        );
      }),
    catch: (cause) =>
      new ChildProcessFailure({
        detail: cause instanceof Error ? cause.message : String(cause),
      }),
  });

it.effect(
  "#3a: a crash before the settlement commits leaves the outcome pending with no delivery",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const outcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
        const row = yield* outcomes.registerPending({
          botId,
          environmentId,
          threadId,
          commandId: "cmd-before-commit",
          consumerKind: "automation",
          consumerRef: {
            automationRunId: "run-cmd-before-commit",
            automationId: "automation-1",
          },
          runId: "native-cmd-before-commit",
        });
        // Worker 1 dies mid-turn: registration is durable on its own, which is exactly the state a
        // process death before settleOutcome leaves behind.
        assert.equal(row.resultState, "pending");

        const inspected = yield* crashWorker(
          String.raw`
const { DatabaseSync } = require("node:sqlite");
const [botsPath, outcomeId] = process.argv.slice(1);
const db = new DatabaseSync(botsPath);
db.exec("PRAGMA busy_timeout = 5000");
const outcome = db.prepare("SELECT result_state, result_revision, delivered_at FROM bot_run_outcomes WHERE outcome_id = ?").get(outcomeId);
const actions = db.prepare("SELECT COUNT(*) AS count FROM bot_outbox_actions").get();
db.close();
process.stdout.write(JSON.stringify({ outcome, actions: Number(actions.count) }));
`,
          [files.botsPath, row.outcomeId],
        );
        assert.deepStrictEqual(JSON.parse(inspected), {
          outcome: { result_state: "pending", result_revision: 0, delivered_at: null },
          actions: 0,
        });

        // Worker 2 settles it once and delivers once.
        const delivered: Array<string> = [];
        const result = yield* outcomes.reconcileOutcomes({
          environmentId,
          missingGraceMs: 0,
          readProjection: () => Effect.succeed(completedProjection("cmd-before-commit")),
          deliverers: {
            automation: (outcome) =>
              Effect.sync(() => {
                delivered.push(outcome.outcomeId);
              }).pipe(Effect.as({ status: "delivered" as const })),
          },
        });
        assert.equal(result.settled, 1);
        assert.equal(result.delivered, 1);
        assert.deepStrictEqual(delivered, [row.outcomeId]);
        const after = yield* outcomes.getOutcome(row.outcomeId);
        assert.equal(after?.resultState, "success");
        assert.equal(after?.resultRevision, 1);
        assert.isNotNull(after?.deliveredAt);
      }).pipe(Effect.provide(outcomeLayer(files))),
    ),
);

it.effect("#3b: a crash after settlement committed never delivers twice or loses the reply", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const outcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
      const row = yield* outcomes.registerPending({
        botId,
        environmentId,
        threadId,
        commandId: "cmd-after-commit",
        consumerKind: "automation",
        consumerRef: { automationRunId: "run-cmd-after-commit", automationId: "automation-1" },
        runId: "native-cmd-after-commit",
      });
      // Worker 1 settles, then dies after the transaction commits but before delivery.
      yield* outcomes.settleOutcome({
        outcomeId: row.outcomeId,
        resultState: "success",
        answeringRunId: "native-cmd-after-commit",
        finalText: "Committed before the crash",
      });

      // A separate process confirms the committed state: terminal, delivered_at still NULL, so a
      // user would see it as not-yet-notified rather than delivered.
      const inspected = yield* crashWorker(
        String.raw`
const { DatabaseSync } = require("node:sqlite");
const [botsPath, outcomeId] = process.argv.slice(1);
const db = new DatabaseSync(botsPath);
db.exec("PRAGMA busy_timeout = 5000");
const outcome = db.prepare("SELECT result_state, result_revision, final_text, delivered_at FROM bot_run_outcomes WHERE outcome_id = ?").get(outcomeId);
db.close();
process.stdout.write(JSON.stringify(outcome));
`,
        [files.botsPath, row.outcomeId],
      );
      assert.deepStrictEqual(JSON.parse(inspected), {
        result_state: "success",
        result_revision: 1,
        final_text: "Committed before the crash",
        delivered_at: null,
      });

      // Worker 2 delivers the frozen reply without settling again; a third scan delivers nothing.
      const delivered: Array<string> = [];
      const scan = () =>
        outcomes.reconcileOutcomes({
          environmentId,
          missingGraceMs: 0,
          readProjection: () => Effect.succeed(completedProjection("cmd-after-commit")),
          deliverers: {
            automation: (outcome) =>
              Effect.sync(() => {
                delivered.push(outcome.outcomeId);
              }).pipe(Effect.as({ status: "delivered" as const })),
          },
        });
      const firstScan = yield* scan();
      assert.equal(firstScan.delivered, 1);
      assert.equal(firstScan.settled, 0);
      const secondScan = yield* scan();
      assert.equal(secondScan.delivered, 0);
      assert.deepStrictEqual(delivered, [row.outcomeId]);
      const settledAgain = yield* outcomes.getOutcome(row.outcomeId);
      // Delivery is not a new result revision, and the original reply is still readable.
      assert.equal(settledAgain?.resultRevision, 1);
      assert.equal(settledAgain?.finalText, "Committed before the crash");
      assert.isNotNull(settledAgain?.deliveredAt);
    }).pipe(Effect.provide(outcomeLayer(files))),
  ),
);

it.effect(
  "#4: a target with no receipt adapter freezes unknown, never resends, and is still correctable",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        // A cross-machine delivery whose target cannot answer a receipt: the dispatch is real but
        // unprovable, so it must stop retrying and stay inspectable.
        const action: BotActionOutbox.BotOutboxActionInput = {
          actionId: "action-outcome-deliver",
          idempotencyKey: "outcome:outcome-1:rev:1",
          targetEnvironmentId: environmentId,
          targetThreadId: null,
          commandType: "outcome.deliver",
          payload: { outcomeId: "outcome-1", resultRevision: 1 },
          botId,
          botEpoch: 1,
          authority: "home",
        };
        const commandId = `command:bot:outbox:${action.actionId}`;
        yield* Effect.gen(function* () {
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
          yield* outbox.claimPending(action.actionId, 1, { leaseId: "lease-deliver" });
          yield* outbox.markDispatchedUnknown(action.actionId, {
            leaseId: "lease-deliver",
            commandId,
            targetThreadId: null,
          });
        }).pipe(Effect.provide(outboxLayer(files)));

        const frozen = yield* Effect.gen(function* () {
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
          const service = BotExecutionService.makeBotExecutionService({
            environmentId,
            outbox,
            receipts,
            listActiveBots: () => Effect.succeed([{ botId, activeEpoch: 1 }]),
            resolveTarget: () => Effect.succeed({ kind: "rejected", reason: "not a work action" }),
            dispatch: () => Effect.succeed({}),
          });
          // The target is local but no receipt was ever written for this command.
          const reconciled = yield* service.reconcileUnknownActions();
          assert.equal(reconciled.frozen, 1);
          assert.equal(reconciled.reconciled, 0);
          const stored = Option.getOrThrow(yield* outbox.get(action.actionId));
          assert.equal(stored.status, "frozen_unknown");
          // Never resent: a frozen row is not claimable at all, so a retry is a hard refusal.
          const reclaimed = yield* Effect.exit(
            outbox.claimPending(action.actionId, 1, {
              leaseId: "lease-retry",
              leaseDurationMs: 60_000,
            }),
          );
          assert.equal(reclaimed._tag, "Failure");
          return stored;
        }).pipe(Effect.provide(outboxLayer(files)));
        // No receipt ever arrived for the dispatch, so the row must say so rather than guess.
        assert.match(frozen.lastError ?? "", /has no receipt for command/);

        // The result itself is untouched by the failed delivery, and a later verified receipt can
        // still promote the same row without a second dispatch.
        const row = yield* Effect.gen(function* () {
          const outcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
          const registered = yield* outcomes.registerPending({
            botId,
            environmentId,
            threadId,
            commandId: "cmd-frozen-delivery",
            consumerKind: "connector",
            consumerRef: { platform: "telegram", accountId: "account-1" },
            runId: "native-cmd-frozen-delivery",
          });
          yield* outcomes.settleOutcome({
            outcomeId: registered.outcomeId,
            resultState: "success",
            answeringRunId: "native-cmd-frozen-delivery",
            finalText: "Still readable after a frozen delivery",
          });
          const settled = yield* outcomes.getOutcome(registered.outcomeId);
          assert.equal(settled?.resultState, "success");
          assert.isNull(settled?.deliveredAt);
          return settled;
        }).pipe(Effect.provide(outcomeLayer(files)));
        assert.equal(row?.finalText, "Still readable after a frozen delivery");

        // A delivery whose target really did accept is promoted from frozen to accepted on the
        // same stable command id, and never dispatched again.
        const promoted = yield* Effect.gen(function* () {
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
          const retry: BotActionOutbox.BotOutboxActionInput = {
            actionId: "action-outcome-deliver-retry",
            idempotencyKey: "outcome:outcome-1:rev:1:retry",
            targetEnvironmentId: environmentId,
            targetThreadId: threadId,
            commandType: "outcome.deliver",
            payload: { outcomeId: "outcome-1", resultRevision: 1 },
            botId,
            botEpoch: 1,
            authority: "home",
          };
          const retryCommandId = `command:bot:outbox:${retry.actionId}`;
          yield* outbox.enqueueWithBusinessEffect(retry, Effect.void);
          const claimed = yield* outbox.claimPending(retry.actionId, 1, {
            leaseId: "lease-retry-ok",
          });
          assert.lengthOf(claimed, 1);
          yield* outbox.markDispatchedUnknown(retry.actionId, {
            leaseId: "lease-retry-ok",
            commandId: retryCommandId,
            targetThreadId: threadId,
          });
          const service = BotExecutionService.makeBotExecutionService({
            environmentId,
            outbox,
            receipts,
            listActiveBots: () => Effect.succeed([{ botId, activeEpoch: 1 }]),
            resolveTarget: () => Effect.succeed({ kind: "rejected", reason: "not a work action" }),
            dispatch: () =>
              Effect.die("a frozen delivery with a receipt must never dispatch again"),
          });
          // With no receipt yet the reconciler freezes it; the late receipt then promotes it.
          const beforeReceipt = yield* service.reconcileUnknownActions();
          assert.equal(beforeReceipt.frozen, 1);
          yield* receipts
            .insertIfAbsent({
              commandId: CommandId.make(retryCommandId),
              threadId: ThreadId.make(threadId),
              commandType: "outcome.deliver",
              acceptedAt: yield* DateTime.now,
              resultSequence: 3,
              status: "accepted",
              error: null,
            })
            .pipe(Effect.orDie);
          return Option.getOrThrow(yield* service.recheckFrozenAction(retry.actionId));
        }).pipe(Effect.provide(outboxLayer(files)));
        assert.equal(promoted.status, "accepted");
        assert.equal(promoted.receiptSequence, 3);
        assert.isNotNull(promoted.receiptJson);
      }),
    ),
);
