// oxlint-disable effecttsgo/node-builtin-import -- computePayloadDigest is a synchronous exported SHA-256 helper; Effect's Digest service is async.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { isSqlError, type SqlError } from "effect/sql/SqlError";

export const BOT_OUTBOX_STATUSES = [
  "pending",
  "claimed",
  "dispatched_unknown",
  "accepted",
  "frozen_unknown",
  "completed",
  "cancelled",
  "rejected",
] as const;

export const BotOutboxActionStatus = Schema.Literals(BOT_OUTBOX_STATUSES);
export type BotOutboxActionStatus = (typeof BOT_OUTBOX_STATUSES)[number];

const TERMINAL_STATUSES: ReadonlySet<BotOutboxActionStatus> = new Set([
  "completed",
  "cancelled",
  "rejected",
]);

const CANCELLABLE_STATUSES: ReadonlySet<BotOutboxActionStatus> = new Set(["pending", "claimed"]);

export const OUTBOX_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS bot_outbox_actions (
  action_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  target_environment_id TEXT NOT NULL,
  target_thread_id TEXT,
  command_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  item_id TEXT,
  bot_id TEXT NOT NULL,
  bot_epoch INTEGER NOT NULL,
  control_version INTEGER,
  status TEXT NOT NULL CHECK (
    status IN (
      'pending',
      'claimed',
      'dispatched_unknown',
      'accepted',
      'frozen_unknown',
      'completed',
      'cancelled',
      'rejected'
    )
  ),
  receipt_sequence INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)
`.trim();

export class BotOutboxConflictError extends Schema.TaggedError<BotOutboxConflictError>()(
  "BotOutboxConflictError",
  {
    actionId: Schema.String,
    idempotencyKey: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot outbox conflict for ${this.actionId}: ${this.reason}`;
  }
}

export class BotOutboxEnvironmentMismatchError extends Schema.TaggedError<BotOutboxEnvironmentMismatchError>()(
  "BotOutboxEnvironmentMismatchError",
  {
    actionId: Schema.String,
    expectedEnvironmentId: Schema.String,
    actualEnvironmentId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot outbox action ${this.actionId} belongs to environment ${this.expectedEnvironmentId}, not ${this.actualEnvironmentId}.`;
  }
}

export class BotOutboxEpochRejectedError extends Schema.TaggedError<BotOutboxEpochRejectedError>()(
  "BotOutboxEpochRejectedError",
  {
    actionId: Schema.String,
    botId: Schema.String,
    activeEpoch: Schema.Int,
    actionEpoch: Schema.Int,
  },
) {
  override get message(): string {
    return `Bot outbox action ${this.actionId} is from bot epoch ${this.actionEpoch}; active epoch is ${this.activeEpoch}.`;
  }
}

export class BotOutboxIllegalTransitionError extends Schema.TaggedError<BotOutboxIllegalTransitionError>()(
  "BotOutboxIllegalTransitionError",
  {
    actionId: Schema.String,
    fromStatus: BotOutboxActionStatus,
    operation: Schema.String,
  },
) {
  override get message(): string {
    return `Cannot ${this.operation} bot outbox action ${this.actionId} from status ${this.fromStatus}.`;
  }
}

export class BotOutboxNotFoundError extends Schema.TaggedError<BotOutboxNotFoundError>()(
  "BotOutboxNotFoundError",
  {
    actionId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot outbox action ${this.actionId} was not found.`;
  }
}

export class BotOutboxStorageError extends Schema.TaggedError<BotOutboxStorageError>()(
  "BotOutboxStorageError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Bot outbox storage operation ${this.operation} failed.`;
  }
}

export const BotOutboxError = Schema.Union([
  BotOutboxConflictError,
  BotOutboxEnvironmentMismatchError,
  BotOutboxEpochRejectedError,
  BotOutboxIllegalTransitionError,
  BotOutboxNotFoundError,
  BotOutboxStorageError,
]);
export type BotOutboxError = typeof BotOutboxError.Type;

export interface BotOutboxActionInput {
  readonly actionId: string;
  readonly idempotencyKey: string;
  readonly targetEnvironmentId: string;
  readonly targetThreadId?: string | null | undefined;
  readonly commandType: string;
  readonly payload: unknown;
  readonly itemId?: string | null | undefined;
  readonly botId: string;
  readonly botEpoch: number;
  readonly controlVersion?: number | null | undefined;
}

export interface BotOutboxAction {
  readonly actionId: string;
  readonly idempotencyKey: string;
  readonly targetEnvironmentId: string;
  readonly targetThreadId: string | null;
  readonly commandType: string;
  readonly payloadJson: string;
  readonly payloadDigest: string;
  readonly itemId: string | null;
  readonly botId: string;
  readonly botEpoch: number;
  readonly controlVersion: number | null;
  readonly status: BotOutboxActionStatus;
  readonly receiptSequence: number | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TargetCommandReceipt {
  readonly commandId: string;
  readonly commandType: string;
  readonly targetThreadId: string;
  readonly receiptSequence: number;
  readonly status?: "accepted" | "rejected" | undefined;
  readonly error?: string | null | undefined;
  readonly environmentId?: string | undefined;
}

export type TargetReceiptLookup =
  | { readonly state: "found"; readonly receipt: TargetCommandReceipt }
  | { readonly state: "absent_confirmed"; readonly replaySafe: boolean }
  | { readonly state: "unknown"; readonly reason?: string | undefined };

export type ClaimPendingSelector =
  | {
      readonly actionId: string;
      readonly botId?: undefined;
      readonly targetEnvironmentId?: string | undefined;
      readonly limit?: number | undefined;
    }
  | {
      readonly botId: string;
      readonly actionId?: undefined;
      readonly targetEnvironmentId?: string | undefined;
      readonly limit?: number | undefined;
    };

interface OutboxRow {
  readonly action_id: string;
  readonly idempotency_key: string | null;
  readonly target_environment_id: string;
  readonly target_thread_id: string | null;
  readonly command_type: string;
  readonly payload_json: string;
  readonly payload_digest: string;
  readonly item_id: string | null;
  readonly bot_id: string;
  readonly bot_epoch: number;
  readonly control_version: number | null;
  readonly status: string;
  readonly receipt_sequence: number | null;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`)
    .join(",")}}`;
}

/** Deterministic SHA-256 hex digest of a payload's canonical JSON. */
export function computePayloadDigest(payload: unknown): string {
  return NodeCrypto.createHash("sha256").update(canonicalizeJson(payload)).digest("hex");
}

function asStatus(value: string): BotOutboxActionStatus {
  if ((BOT_OUTBOX_STATUSES as ReadonlyArray<string>).includes(value)) {
    return value as BotOutboxActionStatus;
  }
  throw new Error(`Unknown bot outbox status: ${value}`);
}

function rowToAction(row: OutboxRow): BotOutboxAction {
  return {
    actionId: row.action_id,
    idempotencyKey: row.idempotency_key ?? "",
    targetEnvironmentId: row.target_environment_id,
    targetThreadId: row.target_thread_id,
    commandType: row.command_type,
    payloadJson: row.payload_json,
    payloadDigest: row.payload_digest,
    itemId: row.item_id,
    botId: row.bot_id,
    botEpoch: row.bot_epoch,
    controlVersion: row.control_version,
    status: asStatus(row.status),
    receiptSequence: row.receipt_sequence,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function storageError(operation: string, cause: unknown): BotOutboxStorageError {
  return new BotOutboxStorageError({ operation, cause });
}

function catchStorageErrors<A, E, R>(operation: string, effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.catchIf(
      (error: E): error is E & SqlError => isSqlError(error),
      (cause) => Effect.fail(storageError(operation, cause)),
    ),
  );
}

const illegalTransition = (
  actionId: string,
  fromStatus: BotOutboxActionStatus,
  operation: string,
): Effect.Effect<never, BotOutboxIllegalTransitionError> =>
  Effect.fail(new BotOutboxIllegalTransitionError({ actionId, fromStatus, operation }));

const epochRejected = (
  actionId: string,
  botId: string,
  activeEpoch: number,
  actionEpoch: number,
): Effect.Effect<never, BotOutboxEpochRejectedError> =>
  Effect.fail(new BotOutboxEpochRejectedError({ actionId, botId, activeEpoch, actionEpoch }));

const getRow = (
  sql: SqlClient.SqlClient,
  actionId: string,
): Effect.Effect<Option.Option<OutboxRow>, SqlError> =>
  sql<OutboxRow>`
    SELECT *
    FROM bot_outbox_actions
    WHERE action_id = ${actionId}
    LIMIT 1
  `.pipe(Effect.map((rows) => Option.fromUndefinedOr(rows[0])));

const requireRow = (
  sql: SqlClient.SqlClient,
  actionId: string,
): Effect.Effect<OutboxRow, BotOutboxNotFoundError | SqlError> =>
  getRow(sql, actionId).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new BotOutboxNotFoundError({ actionId })),
        onSome: (row) => Effect.succeed(row),
      }),
    ),
  );

const writeTransition = (
  sql: SqlClient.SqlClient,
  actionId: string,
  status: BotOutboxActionStatus,
  receiptSequence: number | null,
  lastError: string | null,
  nowIso: string,
  expectedStatus?: BotOutboxActionStatus,
): Effect.Effect<BotOutboxAction, BotOutboxNotFoundError | BotOutboxConflictError | SqlError> =>
  sql<OutboxRow>`
    UPDATE bot_outbox_actions
    SET
      status = ${status},
      receipt_sequence = ${receiptSequence},
      last_error = ${lastError},
      updated_at = ${nowIso}
    WHERE action_id = ${actionId}
      ${expectedStatus === undefined ? sql`` : sql`AND status = ${expectedStatus}`}
    RETURNING *
  `.pipe(
    Effect.flatMap((rows) => {
      const row = rows[0];
      if (row !== undefined) return Effect.succeed(rowToAction(row));
      if (expectedStatus === undefined) {
        return Effect.fail(new BotOutboxNotFoundError({ actionId }));
      }
      return Effect.gen(function* () {
        const currentRow = yield* getRow(sql, actionId);
        if (Option.isNone(currentRow)) {
          return yield* new BotOutboxNotFoundError({ actionId });
        }
        return yield* new BotOutboxConflictError({
          actionId,
          idempotencyKey: currentRow.value.idempotency_key ?? "",
          reason: `status changed concurrently from ${expectedStatus} to ${currentRow.value.status}`,
        });
      });
    }),
  );

function normalizeAction(action: BotOutboxActionInput) {
  return {
    actionId: action.actionId,
    idempotencyKey: action.idempotencyKey,
    targetEnvironmentId: action.targetEnvironmentId,
    targetThreadId: action.targetThreadId ?? null,
    commandType: action.commandType,
    payloadJson: canonicalizeJson(action.payload),
    payloadDigest: computePayloadDigest(action.payload),
    itemId: action.itemId ?? null,
    botId: action.botId,
    botEpoch: action.botEpoch,
    controlVersion: action.controlVersion ?? null,
  };
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  try {
    return JSON.stringify(cause) ?? String(cause);
  } catch {
    return String(cause);
  }
}

export const initOutboxSchema: Effect.Effect<void, BotOutboxStorageError, SqlClient.SqlClient> =
  catchStorageErrors(
    "initOutboxSchema",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe(OUTBOX_MIGRATION_SQL);
      yield* sql`
        CREATE INDEX IF NOT EXISTS bot_outbox_actions_bot_status
        ON bot_outbox_actions (bot_id, status, created_at)
      `;
      yield* sql`
        CREATE INDEX IF NOT EXISTS bot_outbox_actions_target_environment
        ON bot_outbox_actions (target_environment_id, status)
      `;
    }),
  );

export const get = (
  actionId: string,
): Effect.Effect<Option.Option<BotOutboxAction>, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "get",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const row = yield* getRow(sql, actionId);
      return Option.map(row, rowToAction);
    }),
  );

export const enqueueWithBusinessEffect = <A, E, R>(
  action: BotOutboxActionInput,
  businessEffect: Effect.Effect<A, E, R>,
): Effect.Effect<BotOutboxAction, BotOutboxError | E, SqlClient.SqlClient | R> =>
  catchStorageErrors(
    "enqueueWithBusinessEffect",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const normalized = normalizeAction(action);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const matches = yield* sql<OutboxRow>`
            SELECT *
            FROM bot_outbox_actions
            WHERE action_id = ${normalized.actionId}
              OR idempotency_key = ${normalized.idempotencyKey}
          `;
          if (matches.length > 1) {
            return yield* new BotOutboxConflictError({
              actionId: normalized.actionId,
              idempotencyKey: normalized.idempotencyKey,
              reason: "actionId and idempotencyKey resolve to different outbox rows",
            });
          }
          const existingRow = matches[0];
          if (existingRow !== undefined) {
            const existing = rowToAction(existingRow);
            if (existing.targetEnvironmentId !== normalized.targetEnvironmentId) {
              return yield* new BotOutboxEnvironmentMismatchError({
                actionId: normalized.actionId,
                expectedEnvironmentId: existing.targetEnvironmentId,
                actualEnvironmentId: normalized.targetEnvironmentId,
              });
            }
            if (existing.payloadDigest !== normalized.payloadDigest) {
              return yield* new BotOutboxConflictError({
                actionId: normalized.actionId,
                idempotencyKey: normalized.idempotencyKey,
                reason: "payload digest differs from the recorded action",
              });
            }
            if (
              existing.commandType !== normalized.commandType ||
              existing.targetThreadId !== normalized.targetThreadId ||
              existing.itemId !== normalized.itemId ||
              existing.botId !== normalized.botId ||
              existing.botEpoch !== normalized.botEpoch ||
              existing.controlVersion !== normalized.controlVersion
            ) {
              return yield* new BotOutboxConflictError({
                actionId: normalized.actionId,
                idempotencyKey: normalized.idempotencyKey,
                reason: "action metadata differs from the recorded action",
              });
            }
            return existing;
          }

          yield* businessEffect;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const inserted = yield* sql<OutboxRow>`
            INSERT INTO bot_outbox_actions (
              action_id,
              idempotency_key,
              target_environment_id,
              target_thread_id,
              command_type,
              payload_json,
              payload_digest,
              item_id,
              bot_id,
              bot_epoch,
              control_version,
              status,
              receipt_sequence,
              last_error,
              created_at,
              updated_at
            ) VALUES (
              ${normalized.actionId},
              ${normalized.idempotencyKey},
              ${normalized.targetEnvironmentId},
              ${normalized.targetThreadId},
              ${normalized.commandType},
              ${normalized.payloadJson},
              ${normalized.payloadDigest},
              ${normalized.itemId},
              ${normalized.botId},
              ${normalized.botEpoch},
              ${normalized.controlVersion},
              'pending',
              NULL,
              NULL,
              ${nowIso},
              ${nowIso}
            )
            RETURNING *
          `;
          const row = inserted[0];
          if (row === undefined) {
            return yield* storageError(
              "enqueueWithBusinessEffect",
              new Error("insert returned no row"),
            );
          }
          return rowToAction(row);
        }),
      );
    }),
  );

export const claimPending = (
  selector: string | ClaimPendingSelector,
  activeEpochForBot: number,
): Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "claimPending",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const actionId = typeof selector === "string" ? selector : selector.actionId;
      const botId = typeof selector === "string" ? undefined : selector.botId;
      const targetEnvironmentId =
        typeof selector === "string" ? undefined : selector.targetEnvironmentId;
      const limit = typeof selector === "string" ? undefined : selector.limit;
      const nowIso = DateTime.formatIso(yield* DateTime.now);

      return yield* sql.withTransaction(
        Effect.gen(function* () {
          if (actionId !== undefined) {
            const row = yield* requireRow(sql, actionId);
            if (
              targetEnvironmentId !== undefined &&
              row.target_environment_id !== targetEnvironmentId
            ) {
              return yield* new BotOutboxEnvironmentMismatchError({
                actionId: row.action_id,
                expectedEnvironmentId: row.target_environment_id,
                actualEnvironmentId: targetEnvironmentId,
              });
            }
            if (row.status !== "pending") {
              return yield* illegalTransition(row.action_id, asStatus(row.status), "claimPending");
            }
            if (row.bot_epoch !== activeEpochForBot) {
              return yield* epochRejected(
                row.action_id,
                row.bot_id,
                activeEpochForBot,
                row.bot_epoch,
              );
            }
            const updatedRows = yield* sql<OutboxRow>`
              UPDATE bot_outbox_actions
              SET status = 'claimed', updated_at = ${nowIso}
              WHERE action_id = ${row.action_id}
                AND status = 'pending'
                AND bot_epoch = ${activeEpochForBot}
              RETURNING *
            `;
            const updated = updatedRows[0];
            if (updated === undefined) {
              return yield* storageError("claimPending", new Error("claimed row disappeared"));
            }
            return [rowToAction(updated)];
          }

          if (botId === undefined) return [];

          const candidates = yield* sql<OutboxRow>`
            SELECT *
            FROM bot_outbox_actions
            WHERE bot_id = ${botId}
              AND status = 'pending'
              ${targetEnvironmentId === undefined ? sql`` : sql`AND target_environment_id = ${targetEnvironmentId}`}
            ORDER BY created_at ASC, action_id ASC
          `;
          if (candidates.length === 0) return [];
          const count =
            limit === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.trunc(limit));
          const claimed: BotOutboxAction[] = [];
          for (const candidate of candidates) {
            if (candidate.bot_epoch !== activeEpochForBot) {
              const staleReason =
                candidate.bot_epoch < activeEpochForBot
                  ? `Stale coordinator epoch ${candidate.bot_epoch} < active epoch ${activeEpochForBot}`
                  : `Bot epoch ${candidate.bot_epoch} does not match active epoch ${activeEpochForBot}`;
              yield* writeTransition(
                sql,
                candidate.action_id,
                "frozen_unknown",
                candidate.receipt_sequence,
                staleReason,
                nowIso,
                "pending",
              );
              continue;
            }
            if (claimed.length >= count) continue;
            const updatedRows = yield* sql<OutboxRow>`
              UPDATE bot_outbox_actions
              SET status = 'claimed', updated_at = ${nowIso}
              WHERE action_id = ${candidate.action_id}
                AND status = 'pending'
                AND bot_epoch = ${activeEpochForBot}
              RETURNING *
            `;
            const updated = updatedRows[0];
            if (updated === undefined) {
              return yield* storageError("claimPending", new Error("claimed row disappeared"));
            }
            claimed.push(rowToAction(updated));
          }
          return claimed;
        }),
      );
    }),
  );

export const markDispatchedUnknown = (
  actionId: string,
): Effect.Effect<BotOutboxAction, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "markDispatchedUnknown",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const row = yield* requireRow(sql, actionId);
          if (row.status === "dispatched_unknown") return rowToAction(row);
          if (row.status !== "claimed") {
            return yield* illegalTransition(
              row.action_id,
              asStatus(row.status),
              "markDispatchedUnknown",
            );
          }
          return yield* writeTransition(
            sql,
            actionId,
            "dispatched_unknown",
            row.receipt_sequence,
            null,
            nowIso,
            "claimed",
          );
        }),
      );
    }),
  );

export const reconcileWithTargetReceipt = <E, R>(
  actionId: string,
  targetEnvironmentId: string,
  lookupReceipt: (action: BotOutboxAction) => Effect.Effect<TargetReceiptLookup, E, R>,
): Effect.Effect<BotOutboxAction, BotOutboxError, SqlClient.SqlClient | R> =>
  catchStorageErrors(
    "reconcileWithTargetReceipt",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const initial = rowToAction(yield* requireRow(sql, actionId));
      if (initial.targetEnvironmentId !== targetEnvironmentId) {
        return yield* new BotOutboxEnvironmentMismatchError({
          actionId,
          expectedEnvironmentId: initial.targetEnvironmentId,
          actualEnvironmentId: targetEnvironmentId,
        });
      }
      if (TERMINAL_STATUSES.has(initial.status)) {
        return yield* illegalTransition(actionId, initial.status, "reconcileWithTargetReceipt");
      }

      const lookup = yield* lookupReceipt(initial).pipe(
        Effect.catch((cause) =>
          Effect.succeed<TargetReceiptLookup>({
            state: "unknown",
            reason: describeCause(cause),
          }),
        ),
      );

      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const current = rowToAction(yield* requireRow(sql, actionId));
          if (current.targetEnvironmentId !== targetEnvironmentId) {
            return yield* new BotOutboxEnvironmentMismatchError({
              actionId,
              expectedEnvironmentId: current.targetEnvironmentId,
              actualEnvironmentId: targetEnvironmentId,
            });
          }
          if (TERMINAL_STATUSES.has(current.status)) {
            return yield* illegalTransition(actionId, current.status, "reconcileWithTargetReceipt");
          }
          if (current.status !== initial.status) {
            return yield* new BotOutboxConflictError({
              actionId,
              idempotencyKey: current.idempotencyKey,
              reason: `status changed concurrently from ${initial.status} to ${current.status} during receipt reconciliation`,
            });
          }

          const nowIso = DateTime.formatIso(yield* DateTime.now);

          if (lookup.state === "found") {
            const receipt = lookup.receipt;
            if (
              receipt.environmentId !== undefined &&
              receipt.environmentId !== current.targetEnvironmentId
            ) {
              return yield* new BotOutboxEnvironmentMismatchError({
                actionId,
                expectedEnvironmentId: current.targetEnvironmentId,
                actualEnvironmentId: receipt.environmentId,
              });
            }
            const matches =
              receipt.commandType === current.commandType &&
              receipt.targetThreadId === current.targetThreadId;
            if (!matches) {
              const diagnostic = `Target receipt mismatch: expected commandType=${current.commandType} thread=${current.targetThreadId ?? "<none>"}, received commandType=${receipt.commandType} thread=${receipt.targetThreadId}`;
              return yield* writeTransition(
                sql,
                actionId,
                "frozen_unknown",
                current.receiptSequence,
                diagnostic,
                nowIso,
                initial.status,
              );
            }
            const receiptStatus = receipt.status ?? "accepted";
            if (receiptStatus === "rejected") {
              return yield* writeTransition(
                sql,
                actionId,
                "rejected",
                receipt.receiptSequence,
                receipt.error ?? "Target rejected the command",
                nowIso,
                initial.status,
              );
            }
            if (
              current.status === "accepted" &&
              current.receiptSequence === receipt.receiptSequence
            ) {
              return current;
            }
            return yield* writeTransition(
              sql,
              actionId,
              "accepted",
              receipt.receiptSequence,
              null,
              nowIso,
              initial.status,
            );
          }

          if (lookup.state === "absent_confirmed") {
            if (current.status === "accepted") return current;
            if (lookup.replaySafe) {
              return yield* writeTransition(
                sql,
                actionId,
                "pending",
                null,
                null,
                nowIso,
                initial.status,
              );
            }
            return yield* writeTransition(
              sql,
              actionId,
              "frozen_unknown",
              current.receiptSequence,
              "Target confirmed the action absent, but the action is not replay-safe",
              nowIso,
              initial.status,
            );
          }

          if (current.status === "accepted") return current;
          const reason =
            lookup.reason === undefined || lookup.reason.length === 0
              ? "Target receipt lookup was inconclusive"
              : `Target receipt lookup inconclusive: ${lookup.reason}`;
          return yield* writeTransition(
            sql,
            actionId,
            "frozen_unknown",
            current.receiptSequence,
            reason,
            nowIso,
            initial.status,
          );
        }),
      );
    }),
  );

export const complete = (
  actionId: string,
  options?: { readonly receiptSequence?: number | undefined } | undefined,
): Effect.Effect<BotOutboxAction, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "complete",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const row = yield* requireRow(sql, actionId);
          if (row.status !== "accepted") {
            return yield* illegalTransition(row.action_id, asStatus(row.status), "complete");
          }
          return yield* writeTransition(
            sql,
            actionId,
            "completed",
            options?.receiptSequence ?? row.receipt_sequence,
            null,
            nowIso,
            "accepted",
          );
        }),
      );
    }),
  );

export const cancel = (
  actionId: string,
  reason?: string | null,
): Effect.Effect<BotOutboxAction, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "cancel",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const row = yield* requireRow(sql, actionId);
          const status = asStatus(row.status);
          if (!CANCELLABLE_STATUSES.has(status)) {
            return yield* illegalTransition(row.action_id, status, "cancel");
          }
          return yield* writeTransition(
            sql,
            actionId,
            "cancelled",
            row.receipt_sequence,
            reason ?? null,
            nowIso,
            status,
          );
        }),
      );
    }),
  );

export const reject = (
  actionId: string,
  reason?: string | null,
): Effect.Effect<BotOutboxAction, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "reject",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const row = yield* requireRow(sql, actionId);
          const status = asStatus(row.status);
          if (TERMINAL_STATUSES.has(status)) {
            return yield* illegalTransition(row.action_id, status, "reject");
          }
          return yield* writeTransition(
            sql,
            actionId,
            "rejected",
            row.receipt_sequence,
            reason ?? null,
            nowIso,
            status,
          );
        }),
      );
    }),
  );

export interface BotActionOutboxShape {
  readonly initSchema: () => Effect.Effect<void, BotOutboxStorageError>;
  readonly get: (actionId: string) => Effect.Effect<Option.Option<BotOutboxAction>, BotOutboxError>;
  readonly enqueueWithBusinessEffect: <A, E, R>(
    action: BotOutboxActionInput,
    businessEffect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<BotOutboxAction, BotOutboxError | E, R>;
  readonly claimPending: (
    selector: string | ClaimPendingSelector,
    activeEpochForBot: number,
  ) => Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError>;
  readonly markDispatchedUnknown: (
    actionId: string,
  ) => Effect.Effect<BotOutboxAction, BotOutboxError>;
  readonly reconcileWithTargetReceipt: <E, R>(
    actionId: string,
    targetEnvironmentId: string,
    lookupReceipt: (action: BotOutboxAction) => Effect.Effect<TargetReceiptLookup, E, R>,
  ) => Effect.Effect<BotOutboxAction, BotOutboxError, R>;
  readonly complete: (
    actionId: string,
    options?: { readonly receiptSequence?: number | undefined } | undefined,
  ) => Effect.Effect<BotOutboxAction, BotOutboxError>;
  readonly cancel: (
    actionId: string,
    reason?: string | null,
  ) => Effect.Effect<BotOutboxAction, BotOutboxError>;
  readonly reject: (
    actionId: string,
    reason?: string | null,
  ) => Effect.Effect<BotOutboxAction, BotOutboxError>;
}

export class BotActionOutbox extends Context.Service<BotActionOutbox, BotActionOutboxShape>()(
  "t3/bots/outbox/BotActionOutbox",
) {}

export const layer: Layer.Layer<BotActionOutbox, never, SqlClient.SqlClient> = Layer.effect(
  BotActionOutbox,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const run = <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, Exclude<R, SqlClient.SqlClient>> =>
      Effect.provideService(effect, SqlClient.SqlClient, sql);

    return BotActionOutbox.of({
      initSchema: Effect.fnUntraced(function* () {
        return yield* run(initOutboxSchema);
      }),
      get: Effect.fnUntraced(function* (actionId: string) {
        return yield* run(get(actionId));
      }),
      enqueueWithBusinessEffect: Effect.fnUntraced(function* <A, E, R>(
        action: BotOutboxActionInput,
        businessEffect: Effect.Effect<A, E, R>,
      ) {
        return yield* run(enqueueWithBusinessEffect(action, businessEffect));
      }),
      claimPending: Effect.fnUntraced(function* (
        selector: string | ClaimPendingSelector,
        activeEpochForBot: number,
      ) {
        return yield* run(claimPending(selector, activeEpochForBot));
      }),
      markDispatchedUnknown: Effect.fnUntraced(function* (actionId: string) {
        return yield* run(markDispatchedUnknown(actionId));
      }),
      reconcileWithTargetReceipt: Effect.fnUntraced(function* <E, R>(
        actionId: string,
        targetEnvironmentId: string,
        lookupReceipt: (action: BotOutboxAction) => Effect.Effect<TargetReceiptLookup, E, R>,
      ) {
        return yield* run(reconcileWithTargetReceipt(actionId, targetEnvironmentId, lookupReceipt));
      }),
      complete: Effect.fnUntraced(function* (
        actionId: string,
        options?: { readonly receiptSequence?: number | undefined },
      ) {
        return yield* run(complete(actionId, options));
      }),
      cancel: Effect.fnUntraced(function* (actionId: string, reason?: string | null) {
        return yield* run(cancel(actionId, reason));
      }),
      reject: Effect.fnUntraced(function* (actionId: string, reason?: string | null) {
        return yield* run(reject(actionId, reason));
      }),
    });
  }),
);
