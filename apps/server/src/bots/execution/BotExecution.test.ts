// oxlint-disable-next-line effecttsgo/node-builtin-import -- the crash-point test restarts a real worker in a separate process on the same SQLite files.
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
import * as SqlClient from "effect/sql/SqlClient";

import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as BotExecutionService from "../execution/BotExecutionService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";

const environmentId = EnvironmentId.make("environment:bot-execution-test");
const targetThreadId = "thread:execution-target";

class ChildProcessFailure extends Schema.TaggedError<ChildProcessFailure>()("ChildProcessFailure", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

interface ExecutionFiles {
  readonly root: string;
  readonly botsPath: string;
  readonly t3Path: string;
}

const withFiles = <A, E>(
  use: (files: ExecutionFiles) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-execution-" });
    return yield* use({
      root,
      botsPath: path.join(root, "bots.sqlite"),
      t3Path: path.join(root, "statev2.sqlite"),
    }).pipe(Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

/** The same one-connection shape the server builds: one SqlClient for the bot database. */
const botsLayer = (files: ExecutionFiles) => {
  const sqlClient = NodeSqliteClient.layer({ filename: files.botsPath });
  const base = Layer.mergeAll(
    BotPersistence.layerBotDatabaseFromSqlClient({
      stateDir: files.root,
      dbPath: files.botsPath,
      migrations: BotSchema.BOT_FULL_MIGRATIONS,
    }).pipe(Layer.orDie),
    BotActionOutbox.layer,
  ).pipe(Layer.provide(sqlClient));
  const initialized = Layer.effectDiscard(
    Effect.gen(function* () {
      const outbox = yield* BotActionOutbox.BotActionOutbox;
      yield* outbox.initSchema();
    }),
  ).pipe(Layer.provideMerge(base));
  return initialized;
};

const receiptsLayer = (files: ExecutionFiles) =>
  CommandReceiptStore.layer.pipe(
    Layer.provide(SqlitePersistence.layerFromPath(files.t3Path)),
    Layer.orDie,
  );

const outboxLayer = (files: ExecutionFiles) =>
  Layer.mergeAll(botsLayer(files), receiptsLayer(files));

const makeAction = (
  overrides: Partial<BotActionOutbox.BotOutboxActionInput> = {},
): BotActionOutbox.BotOutboxActionInput => ({
  actionId: "action-execution-1",
  idempotencyKey: "idem-execution-1",
  targetEnvironmentId: environmentId,
  targetThreadId,
  commandType: "thread.send",
  payload: { text: "Run the queued work" },
  botId: "bot-1",
  botEpoch: 1,
  ...overrides,
});

interface HarnessOptions {
  readonly dispatchReceipt?: boolean;
  readonly receiptSequence?: number;
  readonly botId?: string;
  readonly activeEpoch?: number;
  readonly dispatchError?: BotExecutionService.BotExecutionDispatchError;
}

const makeHarness = (options: HarnessOptions = {}) =>
  Effect.gen(function* () {
    const outbox = yield* BotActionOutbox.BotActionOutbox;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const dispatchCount = yield* Effect.sync(() => {
      const state = { count: 0 };
      return state;
    });
    const service = BotExecutionService.makeBotExecutionService({
      environmentId,
      outbox,
      receipts,
      listActiveBots: () =>
        Effect.succeed([
          { botId: options.botId ?? "bot-1", activeEpoch: options.activeEpoch ?? 1 },
        ]),
      resolveTarget: (action) =>
        Effect.succeed(
          action.targetThreadId === null
            ? { kind: "rejected" as const, reason: "No target thread" }
            : {
                kind: "target" as const,
                threadId: action.targetThreadId,
                text: "Run the queued work",
              },
        ),
      dispatch: (input) =>
        Effect.gen(function* () {
          dispatchCount.count += 1;
          if (options.dispatchReceipt !== false) {
            yield* receipts
              .insertIfAbsent({
                commandId: CommandId.make(input.commandId),
                threadId: ThreadId.make(input.targetThreadId),
                commandType: "message.dispatch",
                acceptedAt: yield* DateTime.now,
                resultSequence: options.receiptSequence ?? 7,
                status: "accepted",
                error: null,
              })
              .pipe(Effect.orDie);
          }
          if (options.dispatchError !== undefined) {
            return yield* options.dispatchError;
          }
          return { runId: "run:dispatched" };
        }),
    });
    return { outbox, receipts, service, dispatchCount };
  });

const enqueueAndClaim = (leaseDurationMs?: number) =>
  Effect.gen(function* () {
    const outbox = yield* BotActionOutbox.BotActionOutbox;
    const action = makeAction();
    yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
    const claimed = yield* outbox.claimPending(action.actionId, 1, {
      leaseId: "lease-worker-1",
      ...(leaseDurationMs === undefined ? {} : { leaseDurationMs }),
    });
    assert.equal(claimed.length, 1);
    return action;
  });

it.effect(
  "crash point 1: an expired claim is reclaimed and dispatched once with a real receipt",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const { outbox, service, dispatchCount } = yield* makeHarness();
        const action = yield* enqueueAndClaim(0);
        // Worker 1 dies after claiming, before dispatched_unknown.
        assert.equal(dispatchCount.count, 0);
        const now = yield* DateTime.now;
        const later = DateTime.formatIso(DateTime.add(now, { seconds: 5 }));
        const result = yield* service.drainLocalOutbox(later);
        assert.equal(dispatchCount.count, 1);
        assert.isAtLeast(result.completed, 1);
        const stored = Option.getOrThrow(yield* outbox.get(action.actionId));
        assert.equal(stored.status, "accepted");
        assert.equal(stored.commandId, `command:bot:outbox:${action.actionId}`);
        assert.equal(stored.receiptSequence, 7);
        assert.equal(stored.runId, "run:dispatched");
        assert.isNotNull(stored.receiptJson);
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect(
  "crash point 2: a real separate process crashes after T3 accepted, and restart reconciles without resending",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const action = makeAction({ actionId: "action-real-restart", idempotencyKey: "idem-real" });
        const commandId = `command:bot:outbox:${action.actionId}`;
        // Worker 1: migrate both databases and claim the action.
        yield* Effect.gen(function* () {
          const outbox = yield* BotActionOutbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
          yield* outbox.claimPending(action.actionId, 1, { leaseId: "lease-worker-1" });
        }).pipe(Effect.provide(outboxLayer(files)));

        // Worker 1 also persisted the T3 accepted receipt. A separate process writes the exact
        // on-disk state left behind when the process died before updating bots.sqlite.
        const crashScript = String.raw`
const { DatabaseSync } = require("node:sqlite");
const [botsPath, t3Path, actionId, commandId, acceptedAt] = process.argv.slice(1);
const bots = new DatabaseSync(botsPath);
bots.exec("PRAGMA busy_timeout = 5000");
bots
  .prepare(
    "UPDATE bot_outbox_actions SET status = 'dispatched_unknown', command_id = ?, target_thread_id = ?, updated_at = ? WHERE action_id = ?",
  )
  .run(commandId, "thread:execution-target", acceptedAt, actionId);
bots.close();
const t3 = new DatabaseSync(t3Path);
t3.exec("PRAGMA busy_timeout = 5000");
t3
  .prepare(
    "INSERT INTO orchestration_command_receipts (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error) VALUES (?, 'thread', ?, 'message.dispatch', ?, 9, 'accepted', NULL)",
  )
  .run(commandId, "thread:execution-target", acceptedAt);
t3.close();
process.stdout.write("crashed-after-target-accepted");
`;
        const acceptedAt = "2026-01-01T00:00:00.000Z";
        const runChild = Effect.tryPromise({
          try: () =>
            new Promise<string>((resolve, reject) => {
              NodeChildProcess.execFile(
                process.execPath,
                [
                  "-e",
                  crashScript,
                  files.botsPath,
                  files.t3Path,
                  action.actionId,
                  commandId,
                  acceptedAt,
                ],
                { timeout: 30000, maxBuffer: 1024 * 1024 },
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
        assert.equal(yield* runChild, "crashed-after-target-accepted");

        // Worker 2: fresh connections to the same files. The receipt, not the dispatch call, is
        // the only evidence that the target accepted the command.
        yield* Effect.gen(function* () {
          const { outbox, service, dispatchCount } = yield* makeHarness();
          const before = Option.getOrThrow(yield* outbox.get(action.actionId));
          assert.equal(before.status, "dispatched_unknown");
          const reconciled = yield* service.reconcileUnknownActions();
          assert.equal(reconciled.reconciled, 1);
          assert.equal(dispatchCount.count, 0);
          const stored = Option.getOrThrow(yield* outbox.get(action.actionId));
          assert.equal(stored.status, "accepted");
          assert.equal(stored.receiptSequence, 9);
          assert.match(stored.receiptJson ?? "", /"resultSequence":9/);
          assert.deepEqual(yield* outbox.listByStatus("dispatched_unknown"), []);
        }).pipe(Effect.provide(outboxLayer(files)));
      }),
    ),
);

it.effect(
  "crash point 3: an unverifiable dispatch freezes, then a real receipt recheck accepts it",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
        const action = makeAction({ actionId: "action-frozen", idempotencyKey: "idem-frozen" });
        yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
        yield* outbox.claimPending(action.actionId, 1, { leaseId: "lease-frozen" });
        const commandId = `command:bot:outbox:${action.actionId}`;
        yield* outbox.markDispatchedUnknown(action.actionId, {
          leaseId: "lease-frozen",
          commandId,
          targetThreadId,
        });

        // The target's receipt store has not recorded the command: never bounce to pending.
        const noReceipt = yield* makeHarness();
        const reconciled = yield* noReceipt.service.reconcileUnknownActions();
        assert.equal(reconciled.frozen, 1);
        const frozen = Option.getOrThrow(yield* outbox.get(action.actionId));
        assert.equal(frozen.status, "frozen_unknown");
        assert.match(frozen.lastError ?? "", /no receipt/);

        // Once the target's real receipt appears, the operator recheck resolves it.
        yield* receipts.insertIfAbsent({
          commandId: CommandId.make(commandId),
          threadId: ThreadId.make(targetThreadId),
          commandType: "message.dispatch",
          acceptedAt: yield* DateTime.now,
          resultSequence: 12,
          status: "accepted",
          error: null,
        });
        const rechecked = Option.getOrThrow(
          yield* noReceipt.service.recheckFrozenAction(action.actionId),
        );
        assert.equal(rechecked.status, "accepted");
        assert.equal(rechecked.receiptSequence, 12);
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect("crash point 3b: a remote target with no receipt adapter is frozen, never accepted", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const outbox = yield* BotActionOutbox.BotActionOutbox;
      const action = makeAction({
        actionId: "action-remote",
        idempotencyKey: "idem-remote",
        targetEnvironmentId: "environment:remote",
      });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      yield* outbox.claimPending(action.actionId, 1, { leaseId: "lease-remote" });
      yield* outbox.markDispatchedUnknown(action.actionId, {
        leaseId: "lease-remote",
        commandId: `command:bot:outbox:${action.actionId}`,
        targetThreadId,
      });
      const harness = yield* makeHarness();
      assert.equal(harness.dispatchCount.count, 0);
      const lookup = yield* harness.service.lookupTargetReceipt(
        "environment:remote",
        `command:bot:outbox:${action.actionId}`,
      );
      assert.equal(lookup.kind, "unreachable");
      const reconciled = yield* harness.service.reconcileUnknownActions();
      assert.equal(reconciled.frozen, 1);
      const frozen = Option.getOrThrow(yield* outbox.get(action.actionId));
      assert.equal(frozen.status, "frozen_unknown");
      assert.match(frozen.lastError ?? "", /unreachable/);
    }).pipe(Effect.provide(outboxLayer(files))),
  ),
);

it.effect(
  "crash point 4: a legacy unknown dispatch without a command id freezes with an inspection message",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const action = makeAction({
          actionId: "action-legacy-unknown",
          idempotencyKey: "idem-legacy-unknown",
        });
        yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
        yield* outbox.claimPending(action.actionId, 1, { leaseId: "lease-legacy" });
        // The deployed code marked the row unknown without recording a target command id.
        yield* outbox.markDispatchedUnknown(action.actionId, { leaseId: "lease-legacy" });
        const harness = yield* makeHarness();
        const reconciled = yield* harness.service.reconcileUnknownActions();
        assert.equal(reconciled.frozen, 1);
        const frozen = Option.getOrThrow(yield* outbox.get(action.actionId));
        assert.equal(frozen.status, "frozen_unknown");
        assert.match(frozen.lastError ?? "", /Legacy unknown dispatch lacks command receipt/);
        // Without a command id there is nothing a recheck could ever prove.
        const rechecked = Option.getOrThrow(
          yield* harness.service.recheckFrozenAction(action.actionId),
        );
        assert.equal(rechecked.status, "frozen_unknown");
        assert.isNull(rechecked.commandId);
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect(
  "an accepted dispatch records the real receipt sequence and completes a delivery action",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const { outbox, service, dispatchCount } = yield* makeHarness({ receiptSequence: 3 });
        const action = makeAction({
          actionId: "action-notify",
          idempotencyKey: "idem-notify",
          commandType: "handoff.notify",
          payload: { text: "Handoff ready" },
        });
        yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
        const claimed = yield* outbox.claimPending(action.actionId, 1, {
          leaseId: "lease-notify",
        });
        assert.equal(claimed.length, 1);
        const dispatched = Option.getOrThrow(yield* service.dispatchAction(claimed[0]!));
        assert.equal(dispatchCount.count, 1);
        assert.equal(dispatched.status, "completed");
        assert.equal(dispatched.receiptSequence, 3);
        assert.equal(dispatched.commandId, `command:bot:outbox:${action.actionId}`);
        assert.isAtLeast(dispatched.attemptNumber, 1);
        assert.isDefined(dispatched.leaseId);
        assert.equal(
          (yield* Effect.exit(
            outbox.reject(action.actionId, "late reject", { leaseId: dispatched.leaseId }),
          ))._tag,
          "Failure",
        );
        assert.equal(dispatched.targetThreadId, targetThreadId);
        assert.equal(dispatched.targetEnvironmentId, environmentId);
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect(
  "a controlled thread refuses an action that carries no control metadata instead of upgrading it",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
        let dispatches = 0;
        const service = BotExecutionService.makeBotExecutionService({
          environmentId,
          outbox,
          receipts,
          readControl: () =>
            Effect.succeed({
              environmentId,
              threadId: ThreadId.make(targetThreadId),
              state: "bot_managed",
              botId: "bot-1",
              bindingId: "binding-1",
              controlVersion: 4,
              updatedAt: "2026-01-01T00:00:00.000Z",
            }),
          listActiveBots: () => Effect.succeed([{ botId: "bot-1", activeEpoch: 1 }]),
          resolveTarget: () =>
            Effect.succeed({ kind: "target", threadId: targetThreadId, text: "Do work" }),
          dispatch: () =>
            Effect.sync(() => {
              dispatches += 1;
              return { runId: "run:should-not-run" };
            }),
        });
        const action = makeAction({
          actionId: "action-no-control",
          idempotencyKey: "idem-no-control",
          controlVersion: null,
          bindingId: null,
        });
        yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
        const claimed = yield* outbox.claimPending(action.actionId, 1, {
          leaseId: "lease-no-control",
        });
        const outcome = yield* service.dispatchAction(claimed[0]!);
        assert.equal(dispatches, 0);
        assert.equal(Option.isSome(outcome) && outcome.value.status, "rejected");
        assert.equal(outcome._tag, "Some");
        if (outcome._tag === "Some") {
          assert.match(outcome.value.lastError ?? "", /no control metadata/);
        }
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect(
  "a settled native decision is cancelled by its resolver and never sent a second command",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
        let dispatches = 0;
        const service = BotExecutionService.makeBotExecutionService({
          environmentId,
          outbox,
          receipts,
          listActiveBots: () => Effect.succeed([{ botId: "bot-1", activeEpoch: 1 }]),
          resolveTarget: (action) =>
            outbox.cancel(action.actionId, "the original request already ended").pipe(
              Effect.catchCause(() => Effect.void),
              Effect.as({
                kind: "settled" as const,
                reason: "the original request already ended",
              }),
            ),
          dispatch: () =>
            Effect.sync(() => {
              dispatches += 1;
              return { runId: "run:should-not-run" };
            }),
        });
        const action = makeAction({
          actionId: "action-stale-decision",
          idempotencyKey: "idem-stale-decision",
          commandType: "native.decision",
          targetThreadId,
          payload: { requestId: "request-1", decision: { kind: "approve" } },
        });
        yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
        const claimed = yield* outbox.claimPending(action.actionId, 1, {
          leaseId: "lease-stale-decision",
        });
        assert.equal(claimed.length, 1);
        const outcome = Option.getOrThrow(yield* service.dispatchAction(claimed[0]!));
        assert.equal(dispatches, 0);
        assert.equal(outcome.status, "cancelled");
        assert.match(outcome.lastError ?? "", /already ended/);
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect("a Bot conversation thread receives a chat turn without work-control metadata", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const outbox = yield* BotActionOutbox.BotActionOutbox;
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      const seen: Array<BotExecutionService.BotExecutionDispatchInput> = [];
      const service = BotExecutionService.makeBotExecutionService({
        environmentId,
        outbox,
        receipts,
        readControl: () =>
          Effect.succeed({
            environmentId,
            threadId: ThreadId.make(targetThreadId),
            state: "bot_managed",
            botId: "bot-1",
            bindingId: "binding-1",
            controlVersion: 4,
            updatedAt: "2026-01-01T00:00:00.000Z",
          }),
        isConversationThread: () => Effect.succeed(true),
        listActiveBots: () => Effect.succeed([{ botId: "bot-1", activeEpoch: 1 }]),
        resolveTarget: (action) =>
          Effect.succeed(
            action.targetThreadId === null
              ? { kind: "rejected" as const, reason: "No target thread" }
              : {
                  kind: "target" as const,
                  threadId: action.targetThreadId,
                  text: "Resume the conversation",
                },
          ),
        dispatch: (input) =>
          Effect.gen(function* () {
            seen.push(input);
            yield* receipts
              .insertIfAbsent({
                commandId: CommandId.make(input.commandId),
                threadId: ThreadId.make(input.targetThreadId),
                commandType: "chat.turn",
                acceptedAt: yield* DateTime.now,
                resultSequence: 6,
                status: "accepted",
                error: null,
              })
              .pipe(Effect.orDie);
            return { runId: "run:chat-turn" };
          }),
      });
      const action = makeAction({
        actionId: "action-conversation-turn",
        idempotencyKey: "idem-conversation-turn",
        commandType: "chat.turn",
        payload: { text: "Resume the conversation" },
      });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      const claimed = yield* outbox.claimPending(action.actionId, 1, {
        leaseId: "lease-conversation-turn",
      });
      const outcome = Option.getOrThrow(yield* service.dispatchAction(claimed[0]!));
      assert.equal(outcome.status, "accepted");
      assert.equal(outcome.receiptSequence, 6);
      assert.equal(seen.length, 1);
      assert.isTrue(seen[0]?.conversationThread);
      assert.isUndefined(seen[0]?.botControl);
    }).pipe(Effect.provide(outboxLayer(files))),
  ),
);

const withDispatchFailure = <A, E>(
  failure: BotExecutionService.BotExecutionDispatchError,
  actionId: string,
  use: (context: {
    readonly outbox: BotActionOutbox.BotActionOutboxShape;
    readonly outcome: BotActionOutbox.BotOutboxAction;
  }) => Effect.Effect<A, E>,
) =>
  withFiles((files) =>
    Effect.gen(function* () {
      const { outbox, service } = yield* makeHarness({
        dispatchReceipt: false,
        dispatchError: failure,
      });
      const action = makeAction({ actionId, idempotencyKey: `idem-${actionId}` });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      const claimed = yield* outbox.claimPending(action.actionId, 1, {
        leaseId: `lease-${actionId}`,
      });
      assert.equal(claimed.length, 1);
      const outcome = Option.getOrThrow(yield* service.dispatchAction(claimed[0]!));
      return yield* use({ outbox, outcome });
    }).pipe(Effect.provide(outboxLayer(files))),
  );

it.effect("a non-retryable pre-send failure rejects the action instead of freezing it", () =>
  withDispatchFailure(
    new BotExecutionService.BotExecutionDispatchError({
      reason: "Connection refused before the command was written",
      disposition: "pre_send_failed",
      retryable: false,
    }),
    "action-pre-send-fatal",
    ({ outbox, outcome }) =>
      Effect.gen(function* () {
        assert.equal(outcome.status, "rejected");
        assert.match(outcome.lastError ?? "", /Connection refused/);
        assert.deepEqual(yield* outbox.listByStatus("frozen_unknown"), []);
        assert.deepEqual(yield* outbox.listByStatus("dispatched_unknown"), []);
      }),
  ),
);

it.effect("releasePreSendFailure refuses an expired lease and keeps attempt_number stable", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const { outbox } = yield* makeHarness({ dispatchReceipt: false });
      const action = makeAction({
        actionId: "action-release-lease",
        idempotencyKey: "idem-release-lease",
      });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      const claimed = yield* outbox.claimPending(action.actionId, 1, {
        leaseId: "lease-release-1",
        leaseDurationMs: 60_000,
      });
      assert.equal(claimed[0]?.attemptNumber, 1);
      yield* outbox.markDispatchedUnknown(action.actionId, { leaseId: "lease-release-1" });
      const released = yield* outbox.releasePreSendFailure({
        actionId: action.actionId,
        leaseId: "lease-release-1",
        errorMessage: "retry once",
      });
      assert.equal(released.status, "pending");
      assert.equal(released.attemptNumber, 1);
      // A released action waits out its backoff, so the immediate next claim finds nothing due.
      const notDue = yield* outbox.claimPending(action.actionId, 1, {
        leaseId: "lease-release-too-early",
        leaseDurationMs: 60_000,
      });
      assert.lengthOf(notDue, 0);
      const database0 = yield* BotPersistence.BotDatabase;
      yield* database0.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql`UPDATE bot_outbox_actions SET next_attempt_at = NULL WHERE action_id = ${action.actionId}`,
        ),
      );

      // Claim, mark dispatched and move the lease into the past before releasing.
      const secondClaim = yield* outbox.claimPending(action.actionId, 1, {
        leaseId: "lease-release-expired",
        leaseDurationMs: 60_000,
      });
      assert.equal(secondClaim[0]?.attemptNumber, 2);
      yield* outbox.markDispatchedUnknown(action.actionId, {
        leaseId: "lease-release-expired",
      });
      const database = yield* BotPersistence.BotDatabase;
      yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql`
            UPDATE bot_outbox_actions
            SET lease_expires_at = '1969-01-01T00:00:00.000Z'
            WHERE action_id = ${action.actionId}
          `,
        ),
      );
      const expired = yield* Effect.flip(
        outbox.releasePreSendFailure({
          actionId: action.actionId,
          leaseId: "lease-release-expired",
          errorMessage: "late release",
        }),
      );
      assert.equal(expired._tag, "BotOutboxConflictError");
      if (expired._tag === "BotOutboxConflictError") {
        assert.include(expired.reason, "Outbox claim lease has expired");
      }
      const stored = Option.getOrThrow(yield* outbox.get(action.actionId));
      assert.equal(stored.status, "dispatched_unknown");
      assert.equal(stored.attemptNumber, 2);
    }).pipe(Effect.provide(outboxLayer(files))),
  ),
);

it.effect("releasePreSendFailure stops retrying at the cap and rejects the action", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const { outbox } = yield* makeHarness({ dispatchReceipt: false });
      const action = makeAction({
        actionId: "action-release-cap",
        idempotencyKey: "idem-release-cap",
      });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      const maxAttempts = BotActionOutbox.BOT_OUTBOX_MAX_PRE_SEND_ATTEMPTS;
      const database = yield* BotPersistence.BotDatabase;
      const clearBackoff = () =>
        database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`UPDATE bot_outbox_actions SET next_attempt_at = NULL WHERE action_id = ${action.actionId}`,
          ),
        );
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        yield* clearBackoff();
        const claimed = yield* outbox.claimPending(action.actionId, 1, {
          leaseId: `lease-cap-${attempt}`,
          leaseDurationMs: 60_000,
        });
        assert.equal(claimed[0]?.attemptNumber, attempt);
        yield* outbox.markDispatchedUnknown(action.actionId, {
          leaseId: `lease-cap-${attempt}`,
        });
        const released = yield* outbox.releasePreSendFailure({
          actionId: action.actionId,
          leaseId: `lease-cap-${attempt}`,
          errorMessage: `retry ${attempt}`,
        });
        if (attempt < maxAttempts) {
          assert.equal(released.status, "pending");
          assert.equal(released.attemptNumber, attempt);
        } else {
          assert.equal(released.status, "rejected");
          assert.equal(released.attemptNumber, maxAttempts);
        }
      }
      assert.deepEqual(yield* outbox.listByStatus("pending"), []);
      const rejected = yield* outbox.listByStatus("rejected");
      assert.lengthOf(rejected, 1);
      assert.equal(rejected[0]?.actionId, action.actionId);
    }).pipe(Effect.provide(outboxLayer(files))),
  ),
);

it.effect("a retryable pre-send failure returns the action to pending with no lease", () =>
  withDispatchFailure(
    new BotExecutionService.BotExecutionDispatchError({
      reason: "Target transport closed before the send",
      disposition: "pre_send_failed",
      retryable: true,
    }),
    "action-pre-send-retry",
    ({ outbox, outcome }) =>
      Effect.gen(function* () {
        assert.equal(outcome.status, "pending");
        assert.isNull(outcome.leaseId);
        assert.isNull(outcome.leaseExpiresAt);
        assert.match(outcome.lastError ?? "", /transport closed/);
        // The recorded command id survives, so a resend is idempotent at the target.
        assert.equal(outcome.commandId, "command:bot:outbox:action-pre-send-retry");
        // Only a dispatched_unknown row under its own live lease may be released.
        const wrongLease = yield* Effect.exit(
          outbox.releasePreSendFailure({
            actionId: "action-pre-send-retry",
            leaseId: "lease-not-the-holder",
            errorMessage: "should not apply",
          }),
        );
        assert.equal(wrongLease._tag, "Failure");
        assert.equal(
          Option.getOrThrow(yield* outbox.get("action-pre-send-retry")).status,
          "pending",
        );
      }),
  ),
);

it.effect(
  "a transient resolver retry returns the claimed action to pending with backoff and no command id",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        let dispatches = 0;
        const service = BotExecutionService.makeBotExecutionService({
          environmentId,
          outbox,
          listActiveBots: () => Effect.succeed([{ botId: "bot-1", activeEpoch: 1 }]),
          resolveTarget: () =>
            Effect.succeed({
              kind: "retry" as const,
              reason: "Home chat has no bound thread yet.",
            }),
          dispatch: () =>
            Effect.sync(() => {
              dispatches += 1;
              return { runId: "run:should-not-dispatch" };
            }),
        });
        const action = makeAction({
          actionId: "action-resolver-retry",
          idempotencyKey: "idem-resolver-retry",
        });
        yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
        const claimed = yield* outbox.claimPending(action.actionId, 1, {
          leaseId: "lease-resolver-retry",
        });
        assert.lengthOf(claimed, 1);
        const outcome = Option.getOrThrow(yield* service.dispatchAction(claimed[0]!));
        assert.equal(dispatches, 0);
        assert.equal(outcome.status, "pending");
        assert.isNull(outcome.leaseId);
        assert.isNull(outcome.commandId);
        assert.isNotNull(outcome.nextAttemptAt);
        assert.equal(outcome.attemptNumber, 1);
        assert.include(outcome.lastError ?? "", "no bound thread yet");
        assert.lengthOf(yield* outbox.claimPending(action.actionId, 1), 0);
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect("a resolver retry stops at the cap and rejects the action with the visible reason", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const outbox = yield* BotActionOutbox.BotActionOutbox;
      let dispatches = 0;
      const service = BotExecutionService.makeBotExecutionService({
        environmentId,
        outbox,
        listActiveBots: () => Effect.succeed([{ botId: "bot-1", activeEpoch: 1 }]),
        resolveTarget: () =>
          Effect.succeed({
            kind: "retry" as const,
            reason: "Home chat has no bound thread yet.",
          }),
        dispatch: () =>
          Effect.sync(() => {
            dispatches += 1;
            return { runId: "run:should-not-dispatch" };
          }),
      });
      const action = makeAction({
        actionId: "action-resolver-retry-cap",
        idempotencyKey: "idem-resolver-retry-cap",
      });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      const maxAttempts = BotActionOutbox.BOT_OUTBOX_MAX_RESOLVER_RETRY_ATTEMPTS;
      const database = yield* BotPersistence.BotDatabase;
      const clearBackoff = () =>
        database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`UPDATE bot_outbox_actions SET next_attempt_at = NULL WHERE action_id = ${action.actionId}`,
          ),
        );
      let last: BotActionOutbox.BotOutboxAction | null = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        yield* clearBackoff();
        const claimed = yield* outbox.claimPending(action.actionId, 1, {
          leaseId: `lease-resolver-cap-${attempt}`,
        });
        assert.equal(claimed[0]?.attemptNumber, attempt);
        last = Option.getOrThrow(yield* service.dispatchAction(claimed[0]!));
        if (attempt < maxAttempts) {
          assert.equal(last.status, "pending");
          assert.equal(last.attemptNumber, attempt);
        }
      }
      assert.equal(dispatches, 0);
      assert.equal(last?.status, "rejected");
      assert.equal(last?.attemptNumber, maxAttempts);
      assert.include(last?.lastError ?? "", "no bound thread yet");
      assert.include(last?.lastError ?? "", `after ${maxAttempts} attempts`);
      assert.lengthOf(yield* outbox.listByStatus("pending"), 0);
      assert.lengthOf(yield* outbox.listByStatus("frozen_unknown"), 0);
    }).pipe(Effect.provide(outboxLayer(files))),
  ),
);

it.effect("a target rejection rejects the action and never freezes or resends it", () =>
  withDispatchFailure(
    new BotExecutionService.BotExecutionDispatchError({
      reason: "Target refused: thread is user_owned",
      disposition: "target_rejected",
    }),
    "action-target-rejected",
    ({ outbox, outcome }) =>
      Effect.gen(function* () {
        assert.equal(outcome.status, "rejected");
        assert.match(outcome.lastError ?? "", /thread is user_owned/);
        assert.deepEqual(yield* outbox.listByStatus("frozen_unknown"), []);
        assert.deepEqual(yield* outbox.listByStatus("dispatched_unknown"), []);
        assert.deepEqual(yield* outbox.listByStatus("pending"), []);
      }),
  ),
);

it.effect("an unclassified dispatch failure still freezes without a verifiable receipt", () =>
  withDispatchFailure(
    new BotExecutionService.BotExecutionDispatchError({ reason: "Socket hang up" }),
    "action-ambiguous",
    ({ outbox, outcome }) =>
      Effect.gen(function* () {
        assert.equal(outcome.status, "frozen_unknown");
        assert.match(outcome.lastError ?? "", /Socket hang up/);
        assert.deepEqual(yield* outbox.listByStatus("dispatched_unknown"), []);
      }),
  ),
);

it.effect("an ambiguous dispatch resolved by the target receipt is accepted, never resent", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const { outbox, receipts, service, dispatchCount } = yield* makeHarness({
        dispatchReceipt: false,
        dispatchError: new BotExecutionService.BotExecutionDispatchError({
          reason: "Timeout awaiting the target",
          disposition: "ambiguous_transport",
        }),
      });
      const action = makeAction({
        actionId: "action-ambiguous-receipt",
        idempotencyKey: "idem-ambiguous-receipt",
      });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      const claimed = yield* outbox.claimPending(action.actionId, 1, {
        leaseId: "lease-ambiguous-receipt",
      });
      // The target recorded the command even though our send call failed.
      yield* receipts.insertIfAbsent({
        commandId: CommandId.make(`command:bot:outbox:${action.actionId}`),
        threadId: ThreadId.make(targetThreadId),
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 11,
        status: "accepted",
        error: null,
      });
      const outcome = Option.getOrThrow(yield* service.dispatchAction(claimed[0]!));
      assert.equal(outcome.status, "accepted");
      assert.equal(outcome.receiptSequence, 11);
      assert.equal(dispatchCount.count, 1);
      assert.deepEqual(yield* outbox.listByStatus("frozen_unknown"), []);
    }).pipe(Effect.provide(outboxLayer(files))),
  ),
);

it.effect(
  "drainLocalOutbox drains Home rows for a moved bot and skips local thread checks for remote turns",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const dispatched: Array<BotExecutionService.BotExecutionDispatchInput> = [];
        let readControlCalls = 0;
        let conversationCalls = 0;
        const service = BotExecutionService.makeBotExecutionService({
          environmentId,
          outbox,
          listActiveBots: () =>
            Effect.succeed([
              {
                botId: "bot-1",
                activeEpoch: 2,
                activeMachineId: "peer-b",
                isHomeAuthorityOnly: true,
              },
            ]),
          readControl: () =>
            Effect.sync(() => {
              readControlCalls += 1;
              return {
                environmentId,
                threadId: ThreadId.make(targetThreadId),
                state: "bot_managed" as const,
                botId: "bot-1",
                bindingId: "binding-1",
                controlVersion: 4,
                updatedAt: "2026-01-01T00:00:00.000Z",
              };
            }),
          isConversationThread: () =>
            Effect.sync(() => {
              conversationCalls += 1;
              return true;
            }),
          resolveTarget: (action) =>
            Effect.succeed({
              kind: "target" as const,
              threadId: action.targetThreadId ?? targetThreadId,
              text: "Wake the moved bot",
            }),
          dispatch: (input) =>
            Effect.sync(() => {
              dispatched.push(input);
              return { runId: "run:remote-turn" };
            }),
        });
        const action = makeAction({
          actionId: "action-home-remote",
          idempotencyKey: "idem-home-remote",
          targetEnvironmentId: "peer-b",
          targetThreadId: "thread:remote",
          commandType: BotActionOutbox.BOT_FIRST_GREETING_COMMAND_TYPE,
          payload: { text: "Wake the moved bot" },
          authority: "home",
          botEpoch: 1,
        });
        yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
        const now = yield* DateTime.now;
        const later = DateTime.formatIso(DateTime.add(now, { seconds: 5 }));
        const result = yield* service.drainLocalOutbox(later);
        assert.equal(dispatched.length, 1);
        assert.equal(dispatched[0]?.activeMachineId, "peer-b");
        assert.equal(dispatched[0]?.isHomeAuthorityOnly, true);
        assert.equal(dispatched[0]?.targetThreadId, "thread:remote");
        assert.equal(readControlCalls, 0);
        assert.equal(conversationCalls, 0);
        const stored = Option.getOrThrow(yield* outbox.get(action.actionId));
        assert.notEqual(stored.status, "cancelled");
        assert.notEqual(stored.status, "rejected");
        assert.notEqual(stored.status, "pending");
        assert.isAtLeast(stored.attemptNumber, 1);
        assert.equal(result.rejected, 0);
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect(
  "a moved bot's local native.decision on H keeps local conversation checks and dispatch",
  () =>
    withFiles((files) =>
      Effect.gen(function* () {
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
        const dispatched: Array<BotExecutionService.BotExecutionDispatchInput> = [];
        let conversationCalls = 0;
        const service = BotExecutionService.makeBotExecutionService({
          environmentId,
          outbox,
          receipts,
          isConversationThread: (threadId) =>
            Effect.sync(() => {
              conversationCalls += 1;
              return threadId === targetThreadId;
            }),
          listActiveBots: () =>
            Effect.succeed([
              {
                botId: "bot-1",
                activeEpoch: 2,
                activeMachineId: "peer-b",
                isHomeAuthorityOnly: true,
              },
            ]),
          resolveTarget: (action) =>
            Effect.succeed({
              kind: "target" as const,
              threadId: action.targetThreadId ?? targetThreadId,
              text: "Approve",
            }),
          dispatch: (input) =>
            Effect.gen(function* () {
              dispatched.push(input);
              yield* receipts
                .insertIfAbsent({
                  commandId: CommandId.make(input.commandId),
                  threadId: ThreadId.make(input.targetThreadId),
                  commandType: "native.decision",
                  acceptedAt: yield* DateTime.now,
                  resultSequence: 5,
                  status: "accepted",
                  error: null,
                })
                .pipe(Effect.orDie);
              return { runId: "run:native-decision" };
            }),
        });
        const action = makeAction({
          actionId: "action-home-native-decision",
          idempotencyKey: "idem-home-native-decision",
          commandType: "native.decision",
          targetEnvironmentId: environmentId,
          targetThreadId,
          payload: { requestId: "request-1", decision: { kind: "approve" } },
          authority: "home",
          botEpoch: 1,
        });
        yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
        const now = yield* DateTime.now;
        const later = DateTime.formatIso(DateTime.add(now, { seconds: 5 }));
        const result = yield* service.drainLocalOutbox(later);
        assert.equal(conversationCalls, 1);
        assert.equal(dispatched.length, 1);
        assert.equal(dispatched[0]?.conversationThread, true);
        assert.equal(dispatched[0]?.activeMachineId, "peer-b");
        assert.equal(dispatched[0]?.isHomeAuthorityOnly, true);
        const stored = Option.getOrThrow(yield* outbox.get(action.actionId));
        assert.equal(stored.status, "accepted");
        assert.equal(stored.receiptSequence, 5);
        assert.isAtLeast(result.completed, 1);
      }).pipe(Effect.provide(outboxLayer(files))),
    ),
);

it.effect("a remote run-status lookup reconciles a crashed forward and promotes its handoff", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const outbox = yield* BotActionOutbox.BotActionOutbox;
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      const action = makeAction({
        actionId: "action-remote-handoff",
        idempotencyKey: "idem-remote-handoff",
        commandType: "handoff.notify",
        targetEnvironmentId: "environment:remote",
        payload: { handoffId: "handoff-remote", chatId: "chat-1" },
      });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      yield* outbox.claimPending(action.actionId, 1, { leaseId: "lease-remote-handoff" });
      yield* outbox.markDispatchedUnknown(action.actionId, {
        leaseId: "lease-remote-handoff",
        commandId: `command:bot:outbox:${action.actionId}`,
        targetThreadId,
      });
      const delivered: Array<string> = [];
      const lookups: Array<string> = [];
      const service = BotExecutionService.makeBotExecutionService({
        environmentId,
        outbox,
        receipts,
        handoffs: {
          markHandoffDelivered: (handoffId) =>
            Effect.sync(() => {
              delivered.push(handoffId);
              return {
                handoffId,
                delivered: true,
                status: "completed" as const,
                sessionId: null,
                reason: null,
              };
            }),
        },
        lookupRemoteReceipt: ({ targetEnvironmentId, commandId }) =>
          Effect.sync(() => {
            lookups.push(`${targetEnvironmentId}:${commandId}`);
            return {
              kind: "found" as const,
              receipt: {
                commandId: CommandId.make(commandId),
                threadId: ThreadId.make(targetThreadId),
                commandType: "handoff.notify",
                acceptedAt: DateTime.makeUnsafe(0),
                resultSequence: 4,
                status: "accepted" as const,
                error: null,
              },
            };
          }),
        listActiveBots: () => Effect.succeed([]),
        resolveTarget: () => Effect.succeed({ kind: "rejected" as const, reason: "unused" }),
        dispatch: () => Effect.die("a reconciled row must never dispatch again"),
      });
      const reconciled = yield* service.reconcileUnknownActions();
      const stored = Option.getOrThrow(yield* outbox.get(action.actionId));
      assert.equal(
        reconciled.reconciled,
        1,
        JSON.stringify({ lookups, status: stored.status, lastError: stored.lastError }),
      );
      assert.deepEqual(lookups, [`environment:remote:command:bot:outbox:${action.actionId}`]);
      assert.equal(stored.status, "completed");
      assert.equal(stored.receiptSequence, 4);
      assert.deepEqual(delivered, ["handoff-remote"]);
    }).pipe(Effect.provide(outboxLayer(files))),
  ),
);

it.effect("a synthetic forwarded acceptance still promotes its handoff", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const outbox = yield* BotActionOutbox.BotActionOutbox;
      const action = makeAction({
        actionId: "action-synthetic-handoff",
        idempotencyKey: "idem-synthetic-handoff",
        commandType: "handoff.notify",
        targetEnvironmentId: "environment:remote",
        payload: { text: "handed off", handoffId: "handoff-synthetic" },
      });
      yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
      yield* outbox.claimPending(action.actionId, 1, { leaseId: "lease-synthetic" });
      const commandId = `command:bot:outbox:${action.actionId}`;
      yield* outbox.markDispatchedUnknown(action.actionId, {
        leaseId: "lease-synthetic",
        commandId,
        targetThreadId,
      });
      const accepted = yield* outbox.reconcileWithTargetReceipt(
        action.actionId,
        "environment:remote",
        () =>
          Effect.succeed({
            state: "found" as const,
            receipt: {
              commandId,
              commandType: "handoff.notify",
              targetThreadId,
              receiptSequence: 2,
              status: "accepted" as const,
              error: null,
              environmentId: "environment:remote",
              acceptedAt: DateTime.formatIso(DateTime.makeUnsafe(0)),
              receiptJson: "{}",
              runId: "run:synthetic",
            },
          }),
      );
      assert.equal(accepted.status, "accepted");
      const delivered: Array<string> = [];
      const promoted = yield* BotExecutionService.promoteAcceptedHandoffAction({
        outbox,
        handoffs: {
          markHandoffDelivered: (handoffId) =>
            Effect.sync(() => {
              delivered.push(handoffId);
              return {
                handoffId,
                delivered: true,
                status: "completed" as const,
                sessionId: null,
                reason: null,
              };
            }),
        },
        action: accepted,
      });
      assert.equal(promoted.status, "completed");
      assert.deepEqual(delivered, ["handoff-synthetic"]);
    }).pipe(Effect.provide(outboxLayer(files))),
  ),
);
