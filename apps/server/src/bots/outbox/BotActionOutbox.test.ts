import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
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
          yield* outbox.claimPending(action.actionId, 1);
          yield* outbox.markDispatchedUnknown(action.actionId);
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
          yield* outbox.claimPending(first.actionId, 1);
          yield* outbox.markDispatchedUnknown(first.actionId);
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
          yield* outbox.markDispatchedUnknown(second.actionId);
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
          yield* outbox.claimPending(action.actionId, 1);
          yield* outbox.markDispatchedUnknown(action.actionId);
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
            yield* outbox.claimPending(completedAction.actionId, 1);
            yield* outbox.markDispatchedUnknown(completedAction.actionId);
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
            yield* outbox.claimPending(action.actionId, 1);
            yield* outbox.markDispatchedUnknown(action.actionId);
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

it.effect("replays only safe confirmed absence and freezes mismatched target receipts", () =>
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
          for (const action of [replayable, unsafe, mismatched]) {
            yield* outbox.enqueueWithBusinessEffect(action, insertBusiness(action.actionId));
            yield* outbox.claimPending(action.actionId, 1);
            yield* outbox.markDispatchedUnknown(action.actionId);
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
