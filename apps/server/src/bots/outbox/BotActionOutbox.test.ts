import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as Outbox from "./BotActionOutbox.ts";

class SimulatedOutboxFailure extends Schema.TaggedError<SimulatedOutboxFailure>()(
  "SimulatedOutboxFailure",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

const withDatabaseFile = <A, E>(
  use: (filename: string) => Effect.Effect<A, E>,
): Effect.Effect<
  A,
  E | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | Scope.Scope
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bot-outbox-" });
    return yield* use(path.join(directory, "bots.sqlite"));
  });

const withSqlite = <A, E>(
  filename: string,
  use: Effect.Effect<A, E, SqlClient.SqlClient>,
): Effect.Effect<A, E | SqlError.SqlError> =>
  use.pipe(Effect.provide(Layer.fresh(NodeSqliteClient.layer({ filename }))));

const withOutbox = <A, E>(
  filename: string,
  use: Effect.Effect<A, E, Outbox.BotActionOutbox | SqlClient.SqlClient>,
): Effect.Effect<A, E | SqlError.SqlError> =>
  use.pipe(
    Effect.provide(
      Outbox.layer.pipe(Layer.provideMerge(Layer.fresh(NodeSqliteClient.layer({ filename })))),
    ),
  );

const initDb = (filename: string) =>
  withOutbox(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE IF NOT EXISTS business_items (
          item_id TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )
      `;
      yield* Outbox.initOutboxSchema;
    }),
  );

const insertBusiness = (itemId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO business_items (item_id, value) VALUES (${itemId}, 'ok')`;
  });

const countBusiness = (filename: string) =>
  withSqlite(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        readonly count: number;
      }>`SELECT COUNT(*) AS count FROM business_items`;
      return Number(rows[0]?.count ?? 0);
    }),
  );

const countOutbox = (filename: string) =>
  withSqlite(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        readonly count: number;
      }>`SELECT COUNT(*) AS count FROM bot_outbox_actions`;
      return Number(rows[0]?.count ?? 0);
    }),
  );

const getAction = (filename: string, actionId: string) =>
  withOutbox(
    filename,
    Effect.gen(function* () {
      const outbox = yield* Outbox.BotActionOutbox;
      return Option.getOrThrow(yield* outbox.get(actionId));
    }),
  );

const initThreadControl = (filename: string) =>
  withSqlite(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE IF NOT EXISTS bot_thread_control (
          environment_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('user_owned', 'bot_managed', 'user_taken_over')),
          bot_id TEXT,
          binding_id TEXT,
          control_version INTEGER NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (environment_id, thread_id)
        )
      `;
    }),
  );

const upsertThreadControl = (
  filename: string,
  input: {
    readonly environmentId: string;
    readonly threadId: string;
    readonly state: "user_owned" | "bot_managed" | "user_taken_over";
    readonly botId: string | null;
    readonly bindingId: string | null;
    readonly controlVersion: number;
  },
) =>
  withSqlite(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO bot_thread_control (
          environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
        ) VALUES (
          ${input.environmentId},
          ${input.threadId},
          ${input.state},
          ${input.botId},
          ${input.bindingId},
          ${input.controlVersion},
          '2026-01-01T00:00:00.000Z'
        )
        ON CONFLICT(environment_id, thread_id) DO UPDATE SET
          state = excluded.state,
          bot_id = excluded.bot_id,
          binding_id = excluded.binding_id,
          control_version = excluded.control_version,
          updated_at = excluded.updated_at
      `;
    }),
  );

const makeAction = (
  overrides: Partial<Outbox.BotOutboxActionInput> = {},
): Outbox.BotOutboxActionInput => ({
  actionId: "action-1",
  idempotencyKey: "key-1",
  targetEnvironmentId: "env-A",
  targetThreadId: "thread-A",
  commandType: "thread.sendMessage",
  payload: { text: "hello", ordinal: 1 },
  itemId: "item-1",
  botId: "bot-1",
  botEpoch: 1,
  controlVersion: 3,
  ...overrides,
});

const runTest = <A, E>(
  use: (filename: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E | PlatformError.PlatformError, never> =>
  withDatabaseFile(use).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect(
  "rolls back business effect and outbox row on pre-commit crash, then retry succeeds",
  () =>
    runTest((filename) =>
      Effect.gen(function* () {
        yield* initDb(filename);
        const action = makeAction();

        const crashed = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* Effect.exit(
              outbox.enqueueWithBusinessEffect(
                action,
                Effect.gen(function* () {
                  yield* insertBusiness("item-1");
                  return yield* new SimulatedOutboxFailure({
                    detail: "simulated crash before commit",
                  });
                }),
              ),
            );
          }),
        );
        assert.equal(Exit.isFailure(crashed), true);
        assert.equal(yield* countBusiness(filename), 0);
        assert.equal(yield* countOutbox(filename), 0);

        const stored = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
          }),
        );
        assert.equal(stored.status, "pending");
        assert.equal(yield* countBusiness(filename), 1);
        assert.equal(yield* countOutbox(filename), 1);
      }),
    ),
);

it.effect("recovers a committed pending action after restart and claims it once", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const action = makeAction({ actionId: "action-recover", idempotencyKey: "key-recover" });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
        }),
      );

      const claimed = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.claimPending(action.actionId, 1);
        }),
      );
      assert.deepEqual(
        claimed.map((item) => [item.actionId, item.status]),
        [["action-recover", "claimed"]],
      );

      const duplicate = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(outbox.claimPending(action.actionId, 1));
        }),
      );
      assert.equal(duplicate._tag, "BotOutboxIllegalTransitionError");

      const recoveredAgain = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.claimPending({ botId: "bot-1" }, 1);
        }),
      );
      assert.lengthOf(recoveredAgain, 0);
      assert.equal((yield* getAction(filename, action.actionId)).status, "claimed");
    }),
  ),
);

it.effect("deduplicates same key and digest and rejects conflicting payload or environment", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const action = makeAction();
      const first = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
        }),
      );

      assert.equal(Outbox.computePayloadDigest(action.payload).length, 64);
      assert.equal(
        Outbox.computePayloadDigest({ text: "hello", ordinal: 1 }),
        Outbox.computePayloadDigest({ ordinal: 1, text: "hello" }),
      );
      assert.notEqual(
        Outbox.computePayloadDigest(action.payload),
        Outbox.computePayloadDigest({ text: "goodbye", ordinal: 1 }),
      );

      const reordered = makeAction({ payload: { ordinal: 1, text: "hello" } });
      const duplicate = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.enqueueWithBusinessEffect(
            reordered,
            Effect.fail(
              new SimulatedOutboxFailure({
                detail: "duplicate enqueue must not run business effect",
              }),
            ),
          );
        }),
      );
      assert.equal(duplicate.actionId, first.actionId);
      assert.equal(duplicate.createdAt, first.createdAt);
      assert.equal(duplicate.status, "pending");
      assert.equal(yield* countBusiness(filename), 1);
      assert.equal(yield* countOutbox(filename), 1);

      const conflict = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(
            outbox.enqueueWithBusinessEffect(
              makeAction({ payload: { ordinal: 1, text: "changed" } }),
              insertBusiness("item-2"),
            ),
          );
        }),
      );
      assert.equal(conflict._tag, "BotOutboxConflictError");

      const mismatch = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(
            outbox.enqueueWithBusinessEffect(
              makeAction({ targetEnvironmentId: "env-B" }),
              insertBusiness("item-3"),
            ),
          );
        }),
      );
      assert.equal(mismatch._tag, "BotOutboxEnvironmentMismatchError");
      assert.equal(yield* countBusiness(filename), 1);
      assert.equal(yield* countOutbox(filename), 1);
    }),
  ),
);

it.effect("reconciles a target-accepted action after a lost ack without resending", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      const targetFile = `${filename}.target.sqlite`;
      yield* initDb(filename);
      const action = makeAction({ actionId: "action-ack", idempotencyKey: "key-ack" });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
          const claimed = yield* outbox.claimPending(action.actionId, 1);
          yield* outbox.markDispatchedUnknown(action.actionId, {
            leaseId: claimed[0]?.leaseId ?? undefined,
          });
        }),
      );
      yield* withSqlite(
        targetFile,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            CREATE TABLE command_receipts (
              command_id TEXT PRIMARY KEY,
              command_type TEXT NOT NULL,
              target_thread_id TEXT NOT NULL,
              receipt_sequence INTEGER NOT NULL,
              status TEXT NOT NULL,
              error TEXT
            )
          `;
          yield* sql`
            INSERT INTO command_receipts (
              command_id, command_type, target_thread_id, receipt_sequence, status, error
            ) VALUES (
              ${action.actionId},
              ${action.commandType},
              ${action.targetThreadId ?? ""},
              42,
              'accepted',
              NULL
            )
          `;
        }),
      );

      const lookup = (current: Outbox.BotOutboxAction) =>
        withSqlite(
          targetFile,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<{
              readonly command_type: string;
              readonly target_thread_id: string;
              readonly receipt_sequence: number;
              readonly status: string;
              readonly error: string | null;
            }>`
              SELECT command_type, target_thread_id, receipt_sequence, status, error
              FROM command_receipts
              WHERE command_id = ${current.actionId}
              LIMIT 1
            `;
            const row = rows[0];
            if (row === undefined) {
              return { state: "unknown", reason: "receipt missing" } as const;
            }
            return {
              state: "found",
              receipt: {
                commandId: current.actionId,
                commandType: row.command_type,
                targetThreadId: row.target_thread_id,
                receiptSequence: row.receipt_sequence,
                status: row.status === "rejected" ? ("rejected" as const) : ("accepted" as const),
                error: row.error,
              },
            } as const;
          }),
        );

      const reconciled = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.reconcileWithTargetReceipt(action.actionId, "env-A", lookup);
        }),
      );
      assert.equal(reconciled.status, "accepted");
      assert.equal(reconciled.receiptSequence, 42);
      assert.equal(reconciled.lastError, null);

      const lateDispatch = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(outbox.markDispatchedUnknown(action.actionId));
        }),
      );
      assert.equal(lateDispatch._tag, "BotOutboxIllegalTransitionError");

      const completed = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.complete(action.actionId);
        }),
      );
      assert.equal(completed.status, "completed");
      assert.equal(yield* countOutbox(filename), 1);
    }),
  ),
);

it.effect("freezes an offline or inconclusive reconciliation while other actions keep moving", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const first = makeAction({ actionId: "action-offline", idempotencyKey: "key-offline" });
      const second = makeAction({ actionId: "action-other", idempotencyKey: "key-other" });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(first, insertBusiness("item-1"));
          yield* outbox.enqueueWithBusinessEffect(second, insertBusiness("item-2"));
          const claimedFirst = yield* outbox.claimPending(first.actionId, 1);
          yield* outbox.markDispatchedUnknown(first.actionId, {
            leaseId: claimedFirst[0]?.leaseId ?? undefined,
          });
        }),
      );

      const frozen = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.reconcileWithTargetReceipt(first.actionId, "env-A", () =>
            Effect.fail(new SimulatedOutboxFailure({ detail: "target offline" })),
          );
        }),
      );
      assert.equal(frozen.status, "frozen_unknown");
      assert.match(frozen.lastError ?? "", /offline/);

      const claimedOther = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.claimPending(second.actionId, 1);
        }),
      );
      assert.equal(claimedOther[0]?.status, "claimed");

      const inconclusive = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.markDispatchedUnknown(second.actionId, {
            leaseId: claimedOther[0]?.leaseId ?? undefined,
          });
          return yield* outbox.reconcileWithTargetReceipt(second.actionId, "env-A", () =>
            Effect.succeed({ state: "unknown" as const, reason: "target unreachable" }),
          );
        }),
      );
      assert.equal(inconclusive.status, "frozen_unknown");
      assert.match(inconclusive.lastError ?? "", /unreachable/);
      assert.equal((yield* getAction(filename, first.actionId)).status, "frozen_unknown");
    }),
  ),
);

it.effect("refuses to reconcile an unresolved action against a different environment", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const action = makeAction({ actionId: "action-env", idempotencyKey: "key-env" });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
          const claimed = yield* outbox.claimPending(action.actionId, 1);
          yield* outbox.markDispatchedUnknown(action.actionId, {
            leaseId: claimed[0]?.leaseId ?? undefined,
          });
        }),
      );

      let lookupCalls = 0;
      const error = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(
            outbox.reconcileWithTargetReceipt(action.actionId, "env-B", () => {
              lookupCalls += 1;
              return Effect.succeed({
                state: "found" as const,
                receipt: {
                  commandId: action.actionId,
                  commandType: action.commandType,
                  targetThreadId: action.targetThreadId ?? "",
                  receiptSequence: 9,
                },
              });
            }),
          );
        }),
      );
      assert.equal(error._tag, "BotOutboxEnvironmentMismatchError");
      assert.equal(lookupCalls, 0);
      assert.equal((yield* getAction(filename, action.actionId)).status, "dispatched_unknown");
    }),
  ),
);

it.effect(
  "cancelled and completed actions reject late claims, receipts, and terminal rewrites",
  () =>
    runTest((filename) =>
      Effect.gen(function* () {
        yield* initDb(filename);
        const cancelledAction = makeAction({
          actionId: "action-cancel",
          idempotencyKey: "key-cancel",
        });
        const completedAction = makeAction({
          actionId: "action-complete",
          idempotencyKey: "key-complete",
        });
        const rejectedAction = makeAction({
          actionId: "action-reject",
          idempotencyKey: "key-reject",
        });
        yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            yield* outbox.enqueueWithBusinessEffect(cancelledAction, insertBusiness("item-1"));
            yield* outbox.claimPending(cancelledAction.actionId, 1);
            const cancelled = yield* outbox.cancel(cancelledAction.actionId, "user cancelled");
            assert.equal(cancelled.status, "cancelled");
            assert.equal(cancelled.lastError, "user cancelled");

            yield* outbox.enqueueWithBusinessEffect(completedAction, insertBusiness("item-2"));
            const claimedCompleted = yield* outbox.claimPending(completedAction.actionId, 1);
            yield* outbox.markDispatchedUnknown(completedAction.actionId, {
              leaseId: claimedCompleted[0]?.leaseId ?? undefined,
            });
            yield* outbox.reconcileWithTargetReceipt(completedAction.actionId, "env-A", () =>
              Effect.succeed({
                state: "found" as const,
                receipt: {
                  commandId: completedAction.actionId,
                  commandType: completedAction.commandType,
                  targetThreadId: completedAction.targetThreadId ?? "",
                  receiptSequence: 7,
                },
              }),
            );
            yield* outbox.complete(completedAction.actionId);

            yield* outbox.enqueueWithBusinessEffect(rejectedAction, insertBusiness("item-3"));
            const rejected = yield* outbox.reject(rejectedAction.actionId, "invalid target");
            assert.equal(rejected.status, "rejected");
            assert.equal(rejected.lastError, "invalid target");
          }),
        );

        let lookupCalls = 0;
        const foundLookup = () => {
          lookupCalls += 1;
          return Effect.succeed({
            state: "found" as const,
            receipt: {
              commandId: cancelledAction.actionId,
              commandType: cancelledAction.commandType,
              targetThreadId: cancelledAction.targetThreadId ?? "",
              receiptSequence: 5,
            },
          });
        };

        const lateClaim = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* Effect.flip(outbox.claimPending(cancelledAction.actionId, 1));
          }),
        );
        assert.equal(lateClaim._tag, "BotOutboxIllegalTransitionError");

        const lateReceipt = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* Effect.flip(
              outbox.reconcileWithTargetReceipt(cancelledAction.actionId, "env-A", foundLookup),
            );
          }),
        );
        assert.equal(lateReceipt._tag, "BotOutboxIllegalTransitionError");
        assert.equal(lookupCalls, 0);

        const completedCancel = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* Effect.flip(outbox.cancel(completedAction.actionId));
          }),
        );
        assert.equal(completedCancel._tag, "BotOutboxIllegalTransitionError");

        const completedReconcile = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* Effect.flip(
              outbox.reconcileWithTargetReceipt(completedAction.actionId, "env-A", foundLookup),
            );
          }),
        );
        assert.equal(completedReconcile._tag, "BotOutboxIllegalTransitionError");

        const rejectedClaim = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* Effect.flip(outbox.claimPending(rejectedAction.actionId, 1));
          }),
        );
        assert.equal(rejectedClaim._tag, "BotOutboxIllegalTransitionError");

        const cancelledRow = yield* getAction(filename, cancelledAction.actionId);
        assert.equal(cancelledRow.status, "cancelled");
        assert.equal(cancelledRow.receiptSequence, null);
        assert.equal(yield* countOutbox(filename), 3);
      }),
    ),
);

it.effect("freezes stale-epoch rows in batch claims while claiming current-epoch actions", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const stale = makeAction({
        actionId: "action-epoch-stale",
        idempotencyKey: "key-epoch-stale",
        botEpoch: 1,
      });
      const currentOne = makeAction({
        actionId: "action-epoch-current-1",
        idempotencyKey: "key-epoch-current-1",
        botEpoch: 2,
      });
      const currentTwo = makeAction({
        actionId: "action-epoch-current-2",
        idempotencyKey: "key-epoch-current-2",
        botEpoch: 2,
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(stale, insertBusiness("item-1"));
          yield* outbox.enqueueWithBusinessEffect(currentOne, insertBusiness("item-2"));
          yield* outbox.enqueueWithBusinessEffect(currentTwo, insertBusiness("item-3"));
        }),
      );

      const staleSingle = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(outbox.claimPending(stale.actionId, 2));
        }),
      );
      assert.equal(staleSingle._tag, "BotOutboxEpochRejectedError");
      assert.equal((yield* getAction(filename, stale.actionId)).status, "pending");

      const claimed = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.claimPending({ botId: "bot-1", limit: 2 }, 2);
        }),
      );
      assert.deepEqual(
        claimed.map((item) => [item.actionId, item.status]),
        [
          [currentOne.actionId, "claimed"],
          [currentTwo.actionId, "claimed"],
        ],
      );
      const staleRow = yield* getAction(filename, stale.actionId);
      assert.equal(staleRow.status, "frozen_unknown");
      assert.match(staleRow.lastError ?? "", /Stale coordinator epoch 1 < active epoch 2/);
      assert.equal((yield* getAction(filename, currentOne.actionId)).status, "claimed");
      assert.equal((yield* getAction(filename, currentTwo.actionId)).status, "claimed");
    }),
  ),
);

it.effect("a Home action outlives its epoch and a coordinator action keeps the fence", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const home = makeAction({
        actionId: "action-home-authority",
        idempotencyKey: "key-home-authority",
        botEpoch: 1,
        authority: "home",
      });
      const coordinator = makeAction({
        actionId: "action-coordinator-authority",
        idempotencyKey: "key-coordinator-authority",
        botEpoch: 1,
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(home, insertBusiness("item-home"));
          yield* outbox.enqueueWithBusinessEffect(coordinator, insertBusiness("item-coordinator"));
        }),
      );
      // The bot moved on (epoch 2). Only H's own delivery may still be claimed.
      const claimed = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.claimPending({ botId: "bot-1", limit: 10 }, 2);
        }),
      );
      assert.deepEqual(
        claimed.map((item) => [item.actionId, item.authority]),
        [["action-home-authority", "home"]],
      );
      const fenced = yield* getAction(filename, "action-coordinator-authority");
      assert.equal(fenced.status, "frozen_unknown");
    }),
  ),
);

it.effect("filters batch claims by targetEnvironmentId", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const envA = makeAction({
        actionId: "action-env-a",
        idempotencyKey: "key-env-a",
        targetEnvironmentId: "env-A",
      });
      const envB = makeAction({
        actionId: "action-env-b",
        idempotencyKey: "key-env-b",
        targetEnvironmentId: "env-B",
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(envA, insertBusiness("item-a"));
          yield* outbox.enqueueWithBusinessEffect(envB, insertBusiness("item-b"));
        }),
      );

      const mismatch = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(
            outbox.claimPending({ actionId: envA.actionId, targetEnvironmentId: "env-B" }, 1),
          );
        }),
      );
      assert.equal(mismatch._tag, "BotOutboxEnvironmentMismatchError");
      assert.equal((yield* getAction(filename, envA.actionId)).status, "pending");

      const claimedB = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.claimPending({ botId: "bot-1", targetEnvironmentId: "env-B" }, 1);
        }),
      );
      assert.deepEqual(
        claimedB.map((item) => [item.actionId, item.targetEnvironmentId, item.status]),
        [[envB.actionId, "env-B", "claimed"]],
      );
      assert.equal((yield* getAction(filename, envA.actionId)).status, "pending");

      const claimedA = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.claimPending({ botId: "bot-1", targetEnvironmentId: "env-A" }, 1);
        }),
      );
      assert.deepEqual(
        claimedA.map((item) => [item.actionId, item.targetEnvironmentId, item.status]),
        [[envA.actionId, "env-A", "claimed"]],
      );
    }),
  ),
);

it.effect("refuses to clobber a concurrent claim during receipt reconciliation", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const action = makeAction({
        actionId: "action-reconcile-race",
        idempotencyKey: "key-reconcile-race",
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
        }),
      );

      const concurrent = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(
            outbox.reconcileWithTargetReceipt(action.actionId, "env-A", (current) =>
              Effect.gen(function* () {
                const claimed = yield* outbox.claimPending(current.actionId, 1);
                assert.equal(claimed[0]?.status, "claimed");
                return { state: "absent_confirmed" as const, replaySafe: true };
              }),
            ),
          );
        }),
      );
      assert.equal(concurrent._tag, "BotOutboxConflictError");
      if (concurrent._tag === "BotOutboxConflictError") {
        assert.match(concurrent.reason, /status changed concurrently from pending to claimed/);
      }
      assert.equal((yield* getAction(filename, action.actionId)).status, "claimed");
    }),
  ),
);

it.effect("cancel refuses accepted and dispatched_unknown actions without mutating them", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const acceptedAction = makeAction({
        actionId: "action-cancel-accepted",
        idempotencyKey: "key-cancel-accepted",
      });
      const unknownAction = makeAction({
        actionId: "action-cancel-unknown",
        idempotencyKey: "key-cancel-unknown",
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          for (const action of [acceptedAction, unknownAction]) {
            yield* outbox.enqueueWithBusinessEffect(action, insertBusiness(action.actionId));
            const claimed = yield* outbox.claimPending(action.actionId, 1);
            yield* outbox.markDispatchedUnknown(action.actionId, {
              leaseId: claimed[0]?.leaseId ?? undefined,
            });
          }
          yield* outbox.reconcileWithTargetReceipt(acceptedAction.actionId, "env-A", () =>
            Effect.succeed({
              state: "found" as const,
              receipt: {
                commandId: acceptedAction.actionId,
                commandType: acceptedAction.commandType,
                targetThreadId: acceptedAction.targetThreadId ?? "",
                receiptSequence: 21,
              },
            }),
          );
        }),
      );

      const acceptedCancel = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(outbox.cancel(acceptedAction.actionId, "late cancel"));
        }),
      );
      assert.equal(acceptedCancel._tag, "BotOutboxIllegalTransitionError");
      const unknownCancel = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* Effect.flip(outbox.cancel(unknownAction.actionId, "late cancel"));
        }),
      );
      assert.equal(unknownCancel._tag, "BotOutboxIllegalTransitionError");

      const acceptedRow = yield* getAction(filename, acceptedAction.actionId);
      assert.equal(acceptedRow.status, "accepted");
      assert.equal(acceptedRow.receiptSequence, 21);
      assert.equal(acceptedRow.lastError, null);
      const unknownRow = yield* getAction(filename, unknownAction.actionId);
      assert.equal(unknownRow.status, "dispatched_unknown");
      assert.equal(unknownRow.lastError, null);
    }),
  ),
);

it.effect("replays only safe confirmed absence from claimed and freezes mismatched receipts", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const replayable = makeAction({
        actionId: "action-replay",
        idempotencyKey: "key-replay",
      });
      const unsafe = makeAction({ actionId: "action-unsafe", idempotencyKey: "key-unsafe" });
      const mismatched = makeAction({
        actionId: "action-mismatch",
        idempotencyKey: "key-mismatch",
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(replayable, insertBusiness(replayable.actionId));
          yield* outbox.claimPending(replayable.actionId, 1);
          for (const action of [unsafe, mismatched]) {
            yield* outbox.enqueueWithBusinessEffect(action, insertBusiness(action.actionId));
            const claimed = yield* outbox.claimPending(action.actionId, 1);
            yield* outbox.markDispatchedUnknown(action.actionId, {
              leaseId: claimed[0]?.leaseId ?? undefined,
            });
          }
          const replayed = yield* outbox.reconcileWithTargetReceipt(
            replayable.actionId,
            "env-A",
            () =>
              Effect.succeed({
                state: "absent_confirmed" as const,
                replaySafe: true,
              }),
          );
          assert.equal(replayed.status, "pending");
          assert.equal(replayed.lastError, null);

          const reclaimed = yield* outbox.claimPending(replayable.actionId, 1);
          assert.equal(reclaimed[0]?.status, "claimed");

          const frozenUnsafe = yield* outbox.reconcileWithTargetReceipt(
            unsafe.actionId,
            "env-A",
            () =>
              Effect.succeed({
                state: "absent_confirmed" as const,
                replaySafe: false,
              }),
          );
          assert.equal(frozenUnsafe.status, "frozen_unknown");
          assert.match(frozenUnsafe.lastError ?? "", /not replay-safe/);

          const frozenMismatch = yield* outbox.reconcileWithTargetReceipt(
            mismatched.actionId,
            "env-A",
            () =>
              Effect.succeed({
                state: "found" as const,
                receipt: {
                  commandId: mismatched.actionId,
                  commandType: mismatched.commandType,
                  targetThreadId: "thread-other",
                  receiptSequence: 11,
                },
              }),
          );
          assert.equal(frozenMismatch.status, "frozen_unknown");
          assert.match(frozenMismatch.lastError ?? "", /mismatch/);
        }),
      );
      assert.equal(yield* countOutbox(filename), 3);
      assert.equal(yield* countBusiness(filename), 3);
    }),
  ),
);

it.effect("dispatched_unknown cannot bounce back to pending", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const action = makeAction({
        actionId: "action-unknown-no-replay",
        idempotencyKey: "key-unknown-no-replay",
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
          const claimed = yield* outbox.claimPending(action.actionId, 1);
          yield* outbox.markDispatchedUnknown(action.actionId, {
            leaseId: claimed[0]?.leaseId ?? undefined,
          });
          const error = yield* Effect.flip(
            outbox.reconcileWithTargetReceipt(action.actionId, "env-A", () =>
              Effect.succeed({
                state: "absent_confirmed" as const,
                replaySafe: true,
              }),
            ),
          );
          assert.equal(error._tag, "BotOutboxIllegalTransitionError");
          if (error._tag === "BotOutboxIllegalTransitionError") {
            assert.equal(error.fromStatus, "dispatched_unknown");
          }
          const claimAgain = yield* Effect.flip(outbox.claimPending(action.actionId, 1));
          assert.equal(claimAgain._tag, "BotOutboxIllegalTransitionError");
        }),
      );
      const stored = yield* getAction(filename, action.actionId);
      assert.equal(stored.status, "dispatched_unknown");
      assert.equal(stored.attemptNumber, 1);
      assert.equal(stored.bindingId, null);
      assert.equal(stored.controlVersion, 3);
    }),
  ),
);

it.effect("enforces claim leases, reclaims only expired claims, and rejects stale holders", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const action = makeAction({
        actionId: "action-lease",
        idempotencyKey: "key-lease",
      });
      let firstExpiresAt = "";
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
          const first = yield* outbox.claimPending(action.actionId, 1, {
            leaseId: "lease-1",
            leaseDurationMs: 60_000,
          });
          const claimed = first[0]!;
          assert.equal(claimed.status, "claimed");
          assert.equal(claimed.leaseId, "lease-1");
          assert.equal(claimed.attemptNumber, 1);
          assert.isNotNull(claimed.leaseExpiresAt);
          firstExpiresAt = claimed.leaseExpiresAt!;

          const expiryBase = DateTime.makeUnsafe(firstExpiresAt);
          const beforeExpiry = DateTime.formatIso(
            DateTime.add(expiryBase, { milliseconds: -1_000 }),
          );
          assert.lengthOf(yield* outbox.reclaimExpiredClaims(beforeExpiry), 0);
          assert.equal(Option.getOrThrow(yield* outbox.get(action.actionId)).status, "claimed");

          const afterExpiry = DateTime.formatIso(DateTime.add(expiryBase, { milliseconds: 1_000 }));
          const reclaimed = yield* outbox.reclaimExpiredClaims(afterExpiry);
          assert.lengthOf(reclaimed, 1);
          assert.equal(reclaimed[0]?.status, "pending");
          assert.equal(reclaimed[0]?.leaseId, null);
          assert.equal(reclaimed[0]?.leaseExpiresAt, null);
          assert.equal(reclaimed[0]?.attemptNumber, 1);

          const second = yield* outbox.claimPending(action.actionId, 1, {
            leaseId: "lease-2",
            leaseDurationMs: 60_000,
          });
          const secondClaim = second[0]!;
          assert.equal(secondClaim.leaseId, "lease-2");
          assert.equal(secondClaim.attemptNumber, 2);

          const staleLease = yield* Effect.flip(
            outbox.markDispatchedUnknown(action.actionId, { leaseId: "lease-1" }),
          );
          assert.equal(staleLease._tag, "BotOutboxConflictError");
          const stillClaimed = Option.getOrThrow(yield* outbox.get(action.actionId));
          assert.equal(stillClaimed.status, "claimed");
          assert.equal(stillClaimed.leaseId, "lease-2");

          const dispatched = yield* outbox.markDispatchedUnknown(action.actionId, {
            leaseId: "lease-2",
          });
          assert.equal(dispatched.status, "dispatched_unknown");
          assert.equal(dispatched.leaseId, "lease-2");

          const farFuture = DateTime.formatIso(
            DateTime.add(expiryBase, { milliseconds: 86_400_000 }),
          );
          assert.lengthOf(yield* outbox.reclaimExpiredClaims(farFuture), 0);
          assert.equal(
            Option.getOrThrow(yield* outbox.get(action.actionId)).status,
            "dispatched_unknown",
          );
        }),
      );
      const stored = yield* getAction(filename, action.actionId);
      assert.equal(stored.status, "dispatched_unknown");
      assert.equal(stored.controlVersion, 3);
      assert.equal(stored.botEpoch, 1);
    }),
  ),
);

it.effect("cancels work actions queued before takeover/handback instead of renewing them", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      yield* initThreadControl(filename);
      yield* upsertThreadControl(filename, {
        environmentId: "env-A",
        threadId: "thread-A",
        state: "bot_managed",
        botId: "bot-1",
        bindingId: "b1",
        controlVersion: 1,
      });
      yield* upsertThreadControl(filename, {
        environmentId: "env-A",
        threadId: "thread-B",
        state: "bot_managed",
        botId: "bot-1",
        bindingId: "b-other",
        controlVersion: 1,
      });
      const stale = makeAction({
        actionId: "action-pre-takeover",
        idempotencyKey: "key-pre-takeover",
        targetThreadId: "thread-A",
        controlVersion: 1,
        bindingId: "b1",
      });
      const valid = makeAction({
        actionId: "action-other-thread",
        idempotencyKey: "key-other-thread",
        targetThreadId: "thread-B",
        controlVersion: 1,
        bindingId: "b-other",
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(stale, insertBusiness("item-stale"));
          yield* outbox.enqueueWithBusinessEffect(valid, insertBusiness("item-valid"));

          // Simulate takeover (v2) then handback to a new binding (v3, b2).
          yield* upsertThreadControl(filename, {
            environmentId: "env-A",
            threadId: "thread-A",
            state: "user_taken_over",
            botId: "bot-1",
            bindingId: "b1",
            controlVersion: 2,
          });
          yield* upsertThreadControl(filename, {
            environmentId: "env-A",
            threadId: "thread-A",
            state: "bot_managed",
            botId: "bot-1",
            bindingId: "b2",
            controlVersion: 3,
          });

          const claimed = yield* outbox.claimPending({ botId: "bot-1", limit: 10 }, 1);
          assert.deepEqual(
            claimed.map((item) => item.actionId),
            [valid.actionId],
          );
        }),
      );
      const staleRow = yield* getAction(filename, stale.actionId);
      assert.equal(staleRow.status, "cancelled");
      assert.match(staleRow.lastError ?? "", /Stale (control version 1|binding b1)/);
      assert.equal(staleRow.controlVersion, 1);
      assert.equal(staleRow.bindingId, "b1");
      assert.equal(staleRow.botEpoch, 1);
      const validRow = yield* getAction(filename, valid.actionId);
      assert.equal(validRow.status, "claimed");
      assert.equal(validRow.controlVersion, 1);
      assert.equal(validRow.bindingId, "b-other");
    }),
  ),
);

it.effect("a claimed work action is cancelled before delivery if its control is taken over", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      yield* initThreadControl(filename);
      yield* upsertThreadControl(filename, {
        environmentId: "env-A",
        threadId: "thread-A",
        state: "bot_managed",
        botId: "bot-1",
        bindingId: "b1",
        controlVersion: 1,
      });
      const action = makeAction({
        actionId: "action-claimed-then-taken-over",
        idempotencyKey: "key-claimed-then-taken-over",
        targetThreadId: "thread-A",
        controlVersion: 1,
        bindingId: "b1",
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, insertBusiness("item-1"));
          const claimed = yield* outbox.claimPending(action.actionId, 1, {
            leaseId: "lease-delivery",
          });
          assert.equal(claimed[0]?.status, "claimed");
          yield* upsertThreadControl(filename, {
            environmentId: "env-A",
            threadId: "thread-A",
            state: "user_taken_over",
            botId: "bot-1",
            bindingId: "b1",
            controlVersion: 2,
          });
          const blocked = yield* Effect.flip(
            outbox.markDispatchedUnknown(action.actionId, { leaseId: "lease-delivery" }),
          );
          assert.equal(blocked._tag, "BotOutboxConflictError");
        }),
      );
      const stored = yield* getAction(filename, action.actionId);
      assert.equal(stored.status, "cancelled");
      assert.match(stored.lastError ?? "", /user_taken_over|not bot_managed/i);
      assert.equal(stored.controlVersion, 1);
      assert.equal(stored.bindingId, "b1");
    }),
  ),
);

it.effect("fences stale, omitted and expired leases on markDispatchedUnknown and reject", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);

      const dispatchedAction = makeAction({
        actionId: "action-fence-stale-unknown",
        idempotencyKey: "key-fence-stale-unknown",
      });
      const omittedAction = makeAction({
        actionId: "action-fence-omitted-lease",
        idempotencyKey: "key-fence-omitted-lease",
      });
      const expiredAction = makeAction({
        actionId: "action-fence-expired-lease",
        idempotencyKey: "key-fence-expired-lease",
      });
      const rejectAction = makeAction({
        actionId: "action-fence-stale-reject",
        idempotencyKey: "key-fence-stale-reject",
      });

      let staleLeaseResult = "";
      let idempotentRetryStatus = "";
      let omittedStatus = "";
      let omittedRejectTag = "";
      let expiredLeaseReason = "";
      let expiredStatusBeforeReclaim = "";
      let staleRejectTag = "";
      let workerTwoStatus = "";
      let workerTwoLeaseId: string | null = null;
      let workerTwoLastError: string | null = null;

      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;

          // Worker 1 claims and dispatches; after its lease expires Worker 2 reclaims and
          // dispatches the same action. Worker 1 must not be treated as an idempotent retry.
          yield* outbox.enqueueWithBusinessEffect(dispatchedAction, insertBusiness("item-fence-1"));
          const workerOne = yield* outbox.claimPending(dispatchedAction.actionId, 1, {
            leaseId: "lease-1",
            leaseDurationMs: 60_000,
          });
          const workerOneExpiry = DateTime.makeUnsafe(workerOne[0]!.leaseExpiresAt!);
          const afterExpiry = DateTime.formatIso(
            DateTime.add(workerOneExpiry, { milliseconds: 1_000 }),
          );
          assert.lengthOf(yield* outbox.reclaimExpiredClaims(afterExpiry), 1);
          const workerTwo = yield* outbox.claimPending(dispatchedAction.actionId, 1, {
            leaseId: "lease-2",
            leaseDurationMs: 60_000,
          });
          assert.equal(workerTwo[0]?.leaseId, "lease-2");
          const workerTwoDispatched = yield* outbox.markDispatchedUnknown(
            dispatchedAction.actionId,
            { leaseId: "lease-2" },
          );
          assert.equal(workerTwoDispatched.status, "dispatched_unknown");
          assert.equal(workerTwoDispatched.leaseId, "lease-2");

          const staleWorker = yield* Effect.flip(
            outbox.markDispatchedUnknown(dispatchedAction.actionId, { leaseId: "lease-1" }),
          );
          staleLeaseResult = staleWorker._tag;
          const omittedOnDispatched = yield* Effect.flip(
            outbox.markDispatchedUnknown(dispatchedAction.actionId),
          );
          assert.equal(omittedOnDispatched._tag, "BotOutboxConflictError");
          const idempotentRetry = yield* outbox.markDispatchedUnknown(dispatchedAction.actionId, {
            leaseId: "lease-2",
          });
          idempotentRetryStatus = idempotentRetry.status;

          // A leased claimed row cannot be advanced or rejected without its lease id.
          yield* outbox.enqueueWithBusinessEffect(omittedAction, insertBusiness("item-fence-2"));
          const omittedClaim = yield* outbox.claimPending(omittedAction.actionId, 1, {
            leaseId: "lease-omitted",
            leaseDurationMs: 60_000,
          });
          assert.equal(omittedClaim[0]?.leaseId, "lease-omitted");
          const omittedDispatch = yield* Effect.flip(
            outbox.markDispatchedUnknown(omittedAction.actionId),
          );
          assert.equal(omittedDispatch._tag, "BotOutboxConflictError");
          const omittedReject = yield* Effect.flip(outbox.reject(omittedAction.actionId, "boom"));
          omittedRejectTag = omittedReject._tag;
          const stillClaimed = Option.getOrThrow(yield* outbox.get(omittedAction.actionId));
          omittedStatus = stillClaimed.status;
          assert.equal(stillClaimed.leaseId, "lease-omitted");
          const matchingReject = yield* outbox.reject(omittedAction.actionId, "boom", {
            leaseId: "lease-omitted",
          });
          assert.equal(matchingReject.status, "rejected");

          // An expired lease fails before the next reclaim pass picks the row up.
          yield* outbox.enqueueWithBusinessEffect(expiredAction, insertBusiness("item-fence-3"));
          const expiredClaim = yield* outbox.claimPending(expiredAction.actionId, 1, {
            leaseId: "lease-expired",
            leaseDurationMs: 0,
          });
          assert.equal(expiredClaim[0]?.leaseId, "lease-expired");
          const expiredFailure = yield* Effect.flip(
            outbox.markDispatchedUnknown(expiredAction.actionId, { leaseId: "lease-expired" }),
          );
          assert.equal(expiredFailure._tag, "BotOutboxConflictError");
          if (expiredFailure._tag === "BotOutboxConflictError") {
            expiredLeaseReason = expiredFailure.reason;
          }
          expiredStatusBeforeReclaim = Option.getOrThrow(
            yield* outbox.get(expiredAction.actionId),
          ).status;
          const reclaimedExpired = yield* outbox.reclaimExpiredClaims(
            DateTime.formatIso(yield* DateTime.now),
          );
          assert.lengthOf(reclaimedExpired, 1);
          assert.equal(reclaimedExpired[0]?.actionId, expiredAction.actionId);
          assert.equal(reclaimedExpired[0]?.status, "pending");

          // Worker 1 cannot reject Worker 2's reclaimed claim.
          yield* outbox.enqueueWithBusinessEffect(rejectAction, insertBusiness("item-fence-4"));
          const rejectWorkerOne = yield* outbox.claimPending(rejectAction.actionId, 1, {
            leaseId: "lease-1",
            leaseDurationMs: 60_000,
          });
          const rejectExpiry = DateTime.makeUnsafe(rejectWorkerOne[0]!.leaseExpiresAt!);
          const rejectAfterExpiry = DateTime.formatIso(
            DateTime.add(rejectExpiry, { milliseconds: 1_000 }),
          );
          assert.lengthOf(yield* outbox.reclaimExpiredClaims(rejectAfterExpiry), 1);
          const rejectWorkerTwo = yield* outbox.claimPending(rejectAction.actionId, 1, {
            leaseId: "lease-2",
            leaseDurationMs: 60_000,
          });
          assert.equal(rejectWorkerTwo[0]?.leaseId, "lease-2");
          const staleReject = yield* Effect.flip(
            outbox.reject(rejectAction.actionId, "boom", { leaseId: "lease-1" }),
          );
          staleRejectTag = staleReject._tag;
          const keptClaim = Option.getOrThrow(yield* outbox.get(rejectAction.actionId));
          workerTwoStatus = keptClaim.status;
          workerTwoLeaseId = keptClaim.leaseId;
          workerTwoLastError = keptClaim.lastError;
        }),
      );

      assert.equal(staleLeaseResult, "BotOutboxConflictError");
      assert.equal(idempotentRetryStatus, "dispatched_unknown");
      assert.equal(omittedRejectTag, "BotOutboxConflictError");
      assert.equal(omittedStatus, "claimed");
      assert.match(expiredLeaseReason, /expired/i);
      assert.equal(expiredStatusBeforeReclaim, "claimed");
      assert.equal(staleRejectTag, "BotOutboxConflictError");
      assert.equal(workerTwoStatus, "claimed");
      assert.equal(workerTwoLeaseId, "lease-2");
      assert.equal(workerTwoLastError, null);

      const dispatchedRow = yield* getAction(filename, dispatchedAction.actionId);
      assert.equal(dispatchedRow.status, "dispatched_unknown");
      assert.equal(dispatchedRow.leaseId, "lease-2");
    }),
  ),
);

it.effect("reject refuses accepted actions and any lease that no longer holds the row", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const reclaimedAction = makeAction({
        actionId: "action-reject-reclaimed",
        idempotencyKey: "key-reject-reclaimed",
      });
      const acceptedAction = makeAction({
        actionId: "action-reject-accepted",
        idempotencyKey: "key-reject-accepted",
      });
      const expiredAction = makeAction({
        actionId: "action-reject-expired-lease",
        idempotencyKey: "key-reject-expired-lease",
      });

      let reclaimedTag = "";
      let reclaimedReason = "";
      let acceptedWithLeaseTag = "";
      let acceptedWithoutLeaseTag = "";
      let expiredTag = "";
      let expiredReason = "";

      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;

          // Worker 1's lease lapses and the row returns to pending; its stale reject must not
          // take the row back from the queue.
          yield* outbox.enqueueWithBusinessEffect(reclaimedAction, insertBusiness("item-fence-5"));
          const firstClaim = yield* outbox.claimPending(reclaimedAction.actionId, 1, {
            leaseId: "lease-1",
            leaseDurationMs: 60_000,
          });
          const firstExpiry = DateTime.makeUnsafe(firstClaim[0]!.leaseExpiresAt!);
          const reclaimed = yield* outbox.reclaimExpiredClaims(
            DateTime.formatIso(DateTime.add(firstExpiry, { milliseconds: 1_000 })),
          );
          assert.lengthOf(reclaimed, 1);
          assert.equal(reclaimed[0]?.status, "pending");
          assert.isNull(reclaimed[0]?.leaseId);
          const staleReject = yield* Effect.flip(
            outbox.reject(reclaimedAction.actionId, "worker 1 gave up", { leaseId: "lease-1" }),
          );
          reclaimedTag = staleReject._tag;
          if (staleReject._tag === "BotOutboxConflictError") reclaimedReason = staleReject.reason;

          // Once the target accepted the action, no worker may reject it again.
          yield* outbox.enqueueWithBusinessEffect(acceptedAction, insertBusiness("item-fence-6"));
          const acceptedClaim = yield* outbox.claimPending(acceptedAction.actionId, 1, {
            leaseId: "lease-1",
            leaseDurationMs: 60_000,
          });
          const acceptedExpiry = DateTime.makeUnsafe(acceptedClaim[0]!.leaseExpiresAt!);
          assert.lengthOf(
            yield* outbox.reclaimExpiredClaims(
              DateTime.formatIso(DateTime.add(acceptedExpiry, { milliseconds: 1_000 })),
            ),
            1,
          );
          const reclaimedByWorkerTwo = yield* outbox.claimPending(acceptedAction.actionId, 1, {
            leaseId: "lease-2",
            leaseDurationMs: 60_000,
          });
          assert.equal(reclaimedByWorkerTwo[0]?.leaseId, "lease-2");
          const accepted = yield* outbox.reconcileWithTargetReceipt(
            acceptedAction.actionId,
            "env-A",
            () =>
              Effect.succeed({
                state: "found" as const,
                receipt: {
                  commandId: acceptedAction.actionId,
                  commandType: acceptedAction.commandType,
                  targetThreadId: "thread-A",
                  receiptSequence: 42,
                  status: "accepted" as const,
                },
              }),
          );
          assert.equal(accepted.status, "accepted");
          const acceptedWithLease = yield* Effect.flip(
            outbox.reject(acceptedAction.actionId, "too late", { leaseId: "lease-1" }),
          );
          acceptedWithLeaseTag = acceptedWithLease._tag;
          const acceptedWithoutLease = yield* Effect.flip(
            outbox.reject(acceptedAction.actionId, "too late"),
          );
          acceptedWithoutLeaseTag = acceptedWithoutLease._tag;

          // A lease that expired before any reclaim pass still cannot reject its row.
          yield* outbox.enqueueWithBusinessEffect(expiredAction, insertBusiness("item-fence-7"));
          const expiredClaim = yield* outbox.claimPending(expiredAction.actionId, 1, {
            leaseId: "lease-expired",
            leaseDurationMs: 0,
          });
          assert.equal(expiredClaim[0]?.leaseId, "lease-expired");
          const expiredReject = yield* Effect.flip(
            outbox.reject(expiredAction.actionId, "lease lapsed", { leaseId: "lease-expired" }),
          );
          expiredTag = expiredReject._tag;
          if (expiredReject._tag === "BotOutboxConflictError") expiredReason = expiredReject.reason;
        }),
      );

      assert.equal(reclaimedTag, "BotOutboxConflictError");
      assert.match(reclaimedReason, /does not hold the pending action/);
      const reclaimedRow = yield* getAction(filename, reclaimedAction.actionId);
      assert.equal(reclaimedRow.status, "pending");
      assert.isNull(reclaimedRow.leaseId);
      assert.isNull(reclaimedRow.lastError);

      assert.equal(acceptedWithLeaseTag, "BotOutboxIllegalTransitionError");
      assert.equal(acceptedWithoutLeaseTag, "BotOutboxIllegalTransitionError");
      const acceptedRow = yield* getAction(filename, acceptedAction.actionId);
      assert.equal(acceptedRow.status, "accepted");
      assert.equal(acceptedRow.receiptSequence, 42);
      assert.isNull(acceptedRow.lastError);

      assert.equal(expiredTag, "BotOutboxConflictError");
      assert.match(expiredReason, /expired/i);
      const expiredRow = yield* getAction(filename, expiredAction.actionId);
      assert.equal(expiredRow.status, "claimed");
      assert.equal(expiredRow.leaseId, "lease-expired");
    }),
  ),
);

it.effect("persists the target command id before dispatch and refuses to overwrite it", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const action = makeAction({ actionId: "action-command", idempotencyKey: "key-command" });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
          const claimed = yield* outbox.claimPending(action.actionId, 1, {
            leaseId: "lease-command",
          });
          assert.equal(claimed[0]?.leaseId, "lease-command");
          const dispatched = yield* outbox.markDispatchedUnknown(action.actionId, {
            leaseId: "lease-command",
            commandId: `command:bot:outbox:${action.actionId}`,
            targetThreadId: "thread-resolved",
          });
          assert.equal(dispatched.status, "dispatched_unknown");
          assert.equal(dispatched.commandId, `command:bot:outbox:${action.actionId}`);
          assert.equal(dispatched.targetThreadId, "thread-resolved");
          const conflicting = yield* Effect.exit(
            outbox.markDispatchedUnknown(action.actionId, {
              leaseId: "lease-command",
              commandId: "command:bot:outbox:other",
            }),
          );
          assert.equal(Exit.isFailure(conflicting), true);
        }),
      );
      const stored = yield* getAction(filename, action.actionId);
      assert.equal(stored.commandId, `command:bot:outbox:${action.actionId}`);
      assert.equal(stored.targetThreadId, "thread-resolved");
    }),
  ),
);

it.effect(
  "claimPending claims Home authority rows across target environment and epoch while fencing coordinator rows",
  () =>
    runTest((filename) =>
      Effect.gen(function* () {
        yield* initDb(filename);
        const homeRemote = makeAction({
          actionId: "action-home-remote",
          idempotencyKey: "key-home-remote",
          targetEnvironmentId: "env-B",
          targetThreadId: "thread-B",
          botEpoch: 1,
          authority: "home",
        });
        const homeRemoteById = makeAction({
          actionId: "action-home-remote-by-id",
          idempotencyKey: "key-home-remote-by-id",
          targetEnvironmentId: "env-B",
          targetThreadId: "thread-B",
          botEpoch: 1,
          authority: "home",
        });
        const coordinatorRemote = makeAction({
          actionId: "action-coord-remote",
          idempotencyKey: "key-coord-remote",
          targetEnvironmentId: "env-B",
          targetThreadId: "thread-B",
          botEpoch: 2,
        });
        const coordinatorLocalStale = makeAction({
          actionId: "action-coord-local-stale",
          idempotencyKey: "key-coord-local-stale",
          targetEnvironmentId: "env-A",
          targetThreadId: "thread-A",
          botEpoch: 1,
        });
        yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            for (const action of [homeRemote, coordinatorRemote, coordinatorLocalStale]) {
              yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
            }
          }),
        );

        const claimed = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* outbox.claimPending({ botId: "bot-1", targetEnvironmentId: "env-A" }, 2, {
              includeHomeAuthority: true,
            });
          }),
        );
        assert.deepEqual(
          claimed.map((item) => [item.actionId, item.authority]),
          [[homeRemote.actionId, "home"]],
        );
        assert.equal((yield* getAction(filename, homeRemote.actionId)).status, "claimed");
        assert.equal((yield* getAction(filename, coordinatorRemote.actionId)).status, "pending");
        const stale = yield* getAction(filename, coordinatorLocalStale.actionId);
        assert.equal(stale.status, "frozen_unknown");

        yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            yield* outbox.enqueueWithBusinessEffect(homeRemoteById, Effect.void);
          }),
        );
        const claimedById = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* outbox.claimPending(
              { actionId: homeRemoteById.actionId, targetEnvironmentId: "env-A" },
              2,
              { includeHomeAuthority: true },
            );
          }),
        );
        assert.deepEqual(
          claimedById.map((item) => item.actionId),
          [homeRemoteById.actionId],
        );

        const coordinatorMismatch = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* Effect.flip(
              outbox.claimPending(
                { actionId: coordinatorRemote.actionId, targetEnvironmentId: "env-A" },
                2,
                { includeHomeAuthority: true },
              ),
            );
          }),
        );
        assert.equal(coordinatorMismatch._tag, "BotOutboxEnvironmentMismatchError");
      }),
    ),
);

it.effect(
  "cancelPendingCoordinatorWakeActions spares unexpired claims and cancels pending or expired claims",
  () =>
    runTest((filename) =>
      Effect.gen(function* () {
        yield* initDb(filename);
        const wakeType = Outbox.BOT_FIRST_GREETING_COMMAND_TYPE;
        const pending = makeAction({
          actionId: "action-cancel-pending",
          idempotencyKey: "key-cancel-pending",
          commandType: wakeType,
        });
        const claimedUnexpired = makeAction({
          actionId: "action-cancel-claimed-live",
          idempotencyKey: "key-cancel-claimed-live",
          commandType: wakeType,
        });
        const claimedExpired = makeAction({
          actionId: "action-cancel-claimed-expired",
          idempotencyKey: "key-cancel-claimed-expired",
          commandType: wakeType,
        });
        const claimedWithoutLease = makeAction({
          actionId: "action-cancel-claimed-no-lease",
          idempotencyKey: "key-cancel-claimed-no-lease",
          commandType: wakeType,
        });
        yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            for (const action of [pending, claimedUnexpired, claimedExpired, claimedWithoutLease]) {
              yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
            }
            yield* outbox.claimPending(claimedUnexpired.actionId, 1, { leaseId: "lease-live" });
            yield* outbox.claimPending(claimedExpired.actionId, 1, { leaseId: "lease-expired" });
            yield* outbox.claimPending(claimedWithoutLease.actionId, 1, {
              leaseId: "lease-none",
            });
          }),
        );
        yield* withSqlite(
          filename,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE bot_outbox_actions
              SET lease_expires_at = '2026-06-01T00:01:00.000Z'
              WHERE action_id = ${claimedUnexpired.actionId}
            `;
            yield* sql`
              UPDATE bot_outbox_actions
              SET lease_expires_at = '2026-06-01T00:00:00.000Z'
              WHERE action_id = ${claimedExpired.actionId}
            `;
            yield* sql`
              UPDATE bot_outbox_actions
              SET lease_expires_at = NULL
              WHERE action_id = ${claimedWithoutLease.actionId}
            `;
          }),
        );
        const cancelled = yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            return yield* outbox.cancelPendingCoordinatorWakeActions({
              botId: "bot-1",
              commandTypes: [wakeType],
              reason: "coordinator moved",
              nowIso: "2026-06-01T00:00:00.000Z",
              authority: "coordinator",
            });
          }),
        );
        assert.deepEqual(
          cancelled.map((item) => item.actionId).sort(),
          [claimedExpired.actionId, claimedWithoutLease.actionId, pending.actionId].sort(),
        );
        assert.equal((yield* getAction(filename, pending.actionId)).status, "cancelled");
        assert.equal((yield* getAction(filename, claimedExpired.actionId)).status, "cancelled");
        assert.equal(
          (yield* getAction(filename, claimedWithoutLease.actionId)).status,
          "cancelled",
        );
        const live = yield* getAction(filename, claimedUnexpired.actionId);
        assert.equal(live.status, "claimed");
        assert.equal(live.leaseId, "lease-live");
      }),
    ),
);

it.effect("cancelPendingCoordinatorWakeActions with coordinator authority spares Home rows", () =>
  runTest((filename) =>
    Effect.gen(function* () {
      yield* initDb(filename);
      const wakeType = Outbox.BOT_WORKER_REPORT_WAKE_COMMAND_TYPE;
      const coordinatorAction = makeAction({
        actionId: "action-wake-coordinator",
        idempotencyKey: "key-wake-coordinator",
        commandType: wakeType,
      });
      const homeAction = makeAction({
        actionId: "action-wake-home",
        idempotencyKey: "key-wake-home",
        commandType: wakeType,
        authority: "home",
      });
      yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          yield* outbox.enqueueWithBusinessEffect(coordinatorAction, Effect.void);
          yield* outbox.enqueueWithBusinessEffect(homeAction, Effect.void);
        }),
      );
      const cancelled = yield* withOutbox(
        filename,
        Effect.gen(function* () {
          const outbox = yield* Outbox.BotActionOutbox;
          return yield* outbox.cancelPendingCoordinatorWakeActions({
            botId: "bot-1",
            reason: "coordinator moved",
            nowIso: "2026-06-01T00:00:00.000Z",
            authority: "coordinator",
          });
        }),
      );
      assert.deepEqual(
        cancelled.map((item) => item.actionId),
        [coordinatorAction.actionId],
      );
      assert.equal((yield* getAction(filename, coordinatorAction.actionId)).status, "cancelled");
      assert.equal((yield* getAction(filename, homeAction.actionId)).status, "pending");
    }),
  ),
);

it.effect(
  "rechecks a frozen action only with real receipt evidence and never reopens it as pending",
  () =>
    runTest((filename) =>
      Effect.gen(function* () {
        yield* initDb(filename);
        const action = makeAction({ actionId: "action-frozen", idempotencyKey: "key-frozen" });
        yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            yield* outbox.enqueueWithBusinessEffect(action, Effect.void);
            yield* outbox.claimPending(action.actionId, 1, { leaseId: "lease-frozen" });
            yield* outbox.markDispatchedUnknown(action.actionId, {
              leaseId: "lease-frozen",
              commandId: "command:bot:outbox:action-frozen",
            });
            const frozen = yield* outbox.reconcileWithTargetReceipt(action.actionId, "env-A", () =>
              Effect.succeed({ state: "unknown" as const, reason: "target offline" }),
            );
            assert.equal(frozen.status, "frozen_unknown");
            // A confirmed absence cannot reopen a frozen command as pending.
            const reopened = yield* Effect.exit(
              outbox.reconcileWithTargetReceipt(action.actionId, "env-A", () =>
                Effect.succeed({ state: "absent_confirmed" as const, replaySafe: true }),
              ),
            );
            assert.equal(Exit.isFailure(reopened), true);
            const accepted = yield* outbox.reconcileWithTargetReceipt(
              action.actionId,
              "env-A",
              () =>
                Effect.succeed({
                  state: "found" as const,
                  receipt: {
                    commandId: "command:bot:outbox:action-frozen",
                    commandType: action.commandType,
                    targetThreadId: "thread-A",
                    receiptSequence: 42,
                    status: "accepted" as const,
                    acceptedAt: "2026-01-01T00:00:00.000Z",
                    receiptJson: '{"resultSequence":42}',
                  },
                }),
            );
            assert.equal(accepted.status, "accepted");
            assert.equal(accepted.receiptSequence, 42);
            assert.equal(accepted.receiptJson, '{"resultSequence":42}');
            const listed = yield* outbox.listByStatus("dispatched_unknown");
            assert.deepEqual(listed, []);
          }),
        );
      }),
    ),
);

it.effect(
  "appends bot_changes when worker actions reach observable statuses and skips non-worker commands",
  () =>
    runTest((filename) =>
      Effect.gen(function* () {
        yield* initDb(filename);
        yield* withSqlite(
          filename,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql.unsafe(`
              CREATE TABLE IF NOT EXISTS bot_changes (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                resource_kind TEXT NOT NULL,
                resource_id TEXT NOT NULL,
                bot_id TEXT,
                version INTEGER NOT NULL,
                deleted INTEGER NOT NULL,
                created_at TEXT NOT NULL
              )
            `);
          }),
        );
        const workerReport = makeAction({
          actionId: "action-worker-report-change",
          idempotencyKey: "key-worker-report-change",
          commandType: Outbox.BOT_WORKER_REPORT_WAKE_COMMAND_TYPE,
          itemId: "item-change-1",
          botId: "bot-change-1",
        });
        const nonWorker = makeAction({
          actionId: "action-non-worker-change",
          idempotencyKey: "key-non-worker-change",
          commandType: "bot.answer.deliver",
          itemId: "item-change-2",
          botId: "bot-change-1",
        });
        yield* withOutbox(
          filename,
          Effect.gen(function* () {
            const outbox = yield* Outbox.BotActionOutbox;
            yield* outbox.enqueueWithBusinessEffect(workerReport, Effect.void);
            yield* outbox.enqueueWithBusinessEffect(nonWorker, Effect.void);
            yield* outbox.claimPending(workerReport.actionId, 1, { leaseId: "lease-wr" });
            yield* outbox.markDispatchedUnknown(workerReport.actionId, {
              leaseId: "lease-wr",
              commandId: "command:bot:outbox:worker-report-change",
            });
            const acceptedWorker = yield* outbox.reconcileWithTargetReceipt(
              workerReport.actionId,
              "env-A",
              () =>
                Effect.succeed({
                  state: "found" as const,
                  receipt: {
                    commandId: "command:bot:outbox:worker-report-change",
                    commandType: workerReport.commandType,
                    targetThreadId: "thread-A",
                    receiptSequence: 11,
                    status: "accepted" as const,
                    acceptedAt: "2026-01-01T00:00:00.000Z",
                  },
                }),
            );
            assert.equal(acceptedWorker.status, "accepted");
            const completedWorker = yield* outbox.complete(workerReport.actionId);
            assert.equal(completedWorker.status, "completed");

            yield* outbox.claimPending(nonWorker.actionId, 1, { leaseId: "lease-nw" });
            yield* outbox.markDispatchedUnknown(nonWorker.actionId, {
              leaseId: "lease-nw",
              commandId: "command:bot:outbox:non-worker-change",
            });
            const acceptedNonWorker = yield* outbox.reconcileWithTargetReceipt(
              nonWorker.actionId,
              "env-A",
              () =>
                Effect.succeed({
                  state: "found" as const,
                  receipt: {
                    commandId: "command:bot:outbox:non-worker-change",
                    commandType: nonWorker.commandType,
                    targetThreadId: "thread-A",
                    receiptSequence: 12,
                    status: "accepted" as const,
                    acceptedAt: "2026-01-01T00:00:00.000Z",
                  },
                }),
            );
            assert.equal(acceptedNonWorker.status, "accepted");
          }),
        );
        const changes = yield* withSqlite(
          filename,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql<{
              readonly resource_kind: string;
              readonly resource_id: string;
              readonly bot_id: string | null;
              readonly version: number;
            }>`
              SELECT resource_kind, resource_id, bot_id, version
              FROM bot_changes
              ORDER BY seq ASC
            `;
          }),
        );
        assert.deepEqual(changes, [
          {
            resource_kind: "item",
            resource_id: "action:action-worker-report-change",
            bot_id: "bot-change-1",
            version: 1,
          },
          {
            resource_kind: "item",
            resource_id: "action:action-worker-report-change",
            bot_id: "bot-change-1",
            version: 2,
          },
        ]);
      }),
    ),
);
