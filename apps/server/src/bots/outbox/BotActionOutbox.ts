// oxlint-disable effecttsgo/node-builtin-import -- computePayloadDigest is a synchronous exported SHA-256 helper; Effect's Digest service is async.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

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
  operation_id TEXT,
  step_key TEXT,
  command_id TEXT,
  item_id TEXT,
  bot_id TEXT NOT NULL,
  bot_epoch INTEGER NOT NULL,
  control_version INTEGER,
  binding_id TEXT,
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
  lease_id TEXT,
  lease_expires_at TEXT,
  attempt_number INTEGER NOT NULL DEFAULT 0,
  receipt_sequence INTEGER,
  receipt_json TEXT,
  run_id TEXT,
  source_lifecycle_version INTEGER,
  last_error TEXT,
  authority TEXT NOT NULL DEFAULT 'coordinator' CHECK (authority IN ('coordinator', 'home')),
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)
`.trim();

/**
 * Who owns delivery. A coordinator action dies with its epoch; a Home action is H's own delivery
 * (a result the user must still receive after the bot moved), so an epoch change never freezes it.
 */
export const BOT_OUTBOX_AUTHORITIES = ["coordinator", "home"] as const;
export type BotOutboxAuthority = (typeof BOT_OUTBOX_AUTHORITIES)[number];

/**
 * Machine-local wake actions a coordinator owns. They are not portable delivery rows: when the
 * coordinator moves they must be terminated on the old machine instead of waiting forever or
 * freezing under a new epoch.
 */
export const BOT_FIRST_GREETING_COMMAND_TYPE = "first.greeting";
export const BOT_WORKER_REPORT_WAKE_COMMAND_TYPE = "worker.report";
export const BOT_ITEM_REASSIGN_NOTIFY_COMMAND_TYPE = "item.reassign.notify";
export const BOT_COORDINATOR_LOCAL_WAKE_COMMAND_TYPES = [
  BOT_FIRST_GREETING_COMMAND_TYPE,
  BOT_WORKER_REPORT_WAKE_COMMAND_TYPE,
  BOT_ITEM_REASSIGN_NOTIFY_COMMAND_TYPE,
] as const;

/** Retry backoff for a transient delivery failure: base · 3ⁿ. */
export const BOT_OUTBOX_RETRY_BASE_MS = 10_000;

export const botOutboxBackoffMs = (attemptNumber: number): number =>
  BOT_OUTBOX_RETRY_BASE_MS * 3 ** Math.max(0, Math.min(attemptNumber - 1, 4));

const DEFAULT_LEASE_DURATION_MS = 60_000;

export interface ClaimPendingOptions {
  readonly leaseId?: string | undefined;
  readonly leaseDurationMs?: number | undefined;
  /**
   * H drains its own `authority = 'home'` rows for a bot whose coordinator is remote, so those
   * rows are not restricted to the local target environment. Coordinator rows keep every fence.
   */
  readonly includeHomeAuthority?: boolean | undefined;
  readonly targetEnvironmentId?: string | undefined;
}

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
  readonly operationId?: string | null | undefined;
  readonly stepKey?: string | null | undefined;
  /** The command id the target will actually see; persists before any dispatch. */
  readonly commandId?: string | null | undefined;
  readonly itemId?: string | null | undefined;
  readonly botId: string;
  readonly botEpoch: number;
  readonly controlVersion?: number | null | undefined;
  readonly bindingId?: string | null | undefined;
  /** Defaults to `coordinator`: only H's own result delivery passes `home`. */
  readonly authority?: BotOutboxAuthority | undefined;
  /** Delays the first claim; omitted means immediately eligible. */
  readonly nextAttemptAt?: string | null | undefined;
}

export interface BotOutboxAction {
  readonly actionId: string;
  readonly idempotencyKey: string;
  readonly targetEnvironmentId: string;
  readonly targetThreadId: string | null;
  readonly commandType: string;
  readonly payloadJson: string;
  readonly payloadDigest: string;
  readonly operationId: string | null;
  readonly stepKey: string | null;
  readonly commandId: string | null;
  readonly itemId: string | null;
  readonly botId: string;
  readonly botEpoch: number;
  readonly controlVersion: number | null;
  readonly bindingId: string | null;
  readonly status: BotOutboxActionStatus;
  readonly authority: BotOutboxAuthority;
  readonly nextAttemptAt: string | null;
  readonly leaseId: string | null;
  readonly leaseExpiresAt: string | null;
  readonly attemptNumber: number;
  readonly receiptSequence: number | null;
  readonly receiptJson: string | null;
  readonly runId: string | null;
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
  readonly acceptedAt?: string | null | undefined;
  readonly receiptJson?: string | null | undefined;
  readonly runId?: string | null | undefined;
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
      readonly includeHomeAuthority?: boolean | undefined;
      readonly limit?: number | undefined;
    }
  | {
      readonly botId: string;
      readonly actionId?: undefined;
      readonly targetEnvironmentId?: string | undefined;
      readonly includeHomeAuthority?: boolean | undefined;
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
  readonly operation_id: string | null;
  readonly step_key: string | null;
  readonly command_id: string | null;
  readonly item_id: string | null;
  readonly bot_id: string;
  readonly bot_epoch: number;
  readonly control_version: number | null;
  readonly binding_id: string | null;
  readonly status: string;
  readonly authority: string | null;
  readonly next_attempt_at: string | null;
  readonly lease_id: string | null;
  readonly lease_expires_at: string | null;
  readonly attempt_number: number;
  readonly receipt_sequence: number | null;
  readonly receipt_json: string | null;
  readonly run_id: string | null;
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
    operationId: row.operation_id,
    stepKey: row.step_key,
    commandId: row.command_id,
    itemId: row.item_id,
    botId: row.bot_id,
    botEpoch: row.bot_epoch,
    controlVersion: row.control_version,
    bindingId: row.binding_id,
    status: asStatus(row.status),
    authority: row.authority === "home" ? "home" : "coordinator",
    nextAttemptAt: row.next_attempt_at,
    leaseId: row.lease_id,
    leaseExpiresAt: row.lease_expires_at,
    attemptNumber: Number(row.attempt_number ?? 0),
    receiptSequence: row.receipt_sequence,
    receiptJson: row.receipt_json,
    runId: row.run_id,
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
      (error: E): error is E & SqlError.SqlError => SqlError.isSqlError(error),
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
): Effect.Effect<Option.Option<OutboxRow>, SqlError.SqlError> =>
  sql<OutboxRow>`
    SELECT *
    FROM bot_outbox_actions
    WHERE action_id = ${actionId}
    LIMIT 1
  `.pipe(Effect.map((rows) => Option.fromUndefinedOr(rows[0])));

const requireRow = (
  sql: SqlClient.SqlClient,
  actionId: string,
): Effect.Effect<OutboxRow, BotOutboxNotFoundError | SqlError.SqlError> =>
  getRow(sql, actionId).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new BotOutboxNotFoundError({ actionId })),
        onSome: (row) => Effect.succeed(row),
      }),
    ),
  );

interface TransitionEvidence {
  readonly receiptSequence?: number | null | undefined;
  readonly lastError?: string | null | undefined;
  readonly commandId?: string | null | undefined;
  readonly targetThreadId?: string | null | undefined;
  readonly receiptJson?: string | null | undefined;
  readonly runId?: string | null | undefined;
}

const writeTransition = (
  sql: SqlClient.SqlClient,
  actionId: string,
  status: BotOutboxActionStatus,
  evidence: TransitionEvidence,
  nowIso: string,
  expectedStatus?: BotOutboxActionStatus,
  operation = "transition",
): Effect.Effect<
  BotOutboxAction,
  | BotOutboxNotFoundError
  | BotOutboxConflictError
  | BotOutboxIllegalTransitionError
  | SqlError.SqlError
> => {
  if (
    (expectedStatus === "dispatched_unknown" || expectedStatus === "frozen_unknown") &&
    status === "pending"
  ) {
    return illegalTransition(actionId, expectedStatus, operation);
  }
  const receiptSequence = evidence.receiptSequence ?? null;
  return sql<OutboxRow>`
    UPDATE bot_outbox_actions
    SET
      status = ${status},
      next_attempt_at = NULL,
      receipt_sequence = ${receiptSequence},
      receipt_json = COALESCE(${evidence.receiptJson ?? null}, receipt_json),
      run_id = COALESCE(${evidence.runId ?? null}, run_id),
      command_id = COALESCE(${evidence.commandId ?? null}, command_id),
      target_thread_id = COALESCE(${evidence.targetThreadId ?? null}, target_thread_id),
      last_error = ${evidence.lastError ?? null},
      updated_at = ${nowIso}
    WHERE action_id = ${actionId}
      ${expectedStatus === undefined ? sql`` : sql`AND status = ${expectedStatus}`}
    RETURNING *
  `.pipe(
    Effect.flatMap((rows) => {
      const row = rows[0];
      if (row !== undefined) {
        return Effect.gen(function* () {
          const isWorkerActionCommand =
            row.command_type === "worker.report" ||
            row.command_type === "bot.worker.dispatch" ||
            row.command_type === "worker.dispatch";
          const isObservableStatus =
            status === "accepted" ||
            status === "completed" ||
            status === "rejected" ||
            status === "cancelled" ||
            status === "frozen_unknown";
          if (
            isWorkerActionCommand &&
            isObservableStatus &&
            (yield* tableExists(sql, "bot_changes"))
          ) {
            const changeResourceId = `action:${row.action_id}`;
            const maxRows = yield* sql<{ readonly max_version: number | null }>`
              SELECT MAX(version) AS max_version
              FROM bot_changes
              WHERE resource_kind = 'item' AND resource_id = ${changeResourceId}
            `;
            const nextVersion = Number(maxRows[0]?.max_version ?? 0) + 1;
            yield* sql`
              INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
              VALUES (
                'item',
                ${changeResourceId},
                ${row.bot_id},
                ${nextVersion},
                0,
                ${nowIso}
              )
            `;
          }
          return rowToAction(row);
        });
      }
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
};

const tableExists = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = ${table}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0] !== undefined));

const checkControlEligibility = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  action: {
    readonly botId: string;
    readonly targetEnvironmentId: string;
    readonly targetThreadId: string | null;
    readonly bindingId: string | null;
    readonly controlVersion: number | null;
  },
) {
  if (!(yield* tableExists(sql, "bot_thread_control"))) {
    return { ok: true } as const;
  }
  if (action.targetThreadId === null) {
    if (action.bindingId === null && action.controlVersion === null) {
      return { ok: true } as const;
    }
    return {
      ok: false,
      reason: `Action ${action.botId} carries control metadata without a target thread.`,
    } as const;
  }
  const rows = yield* sql<{
    readonly state: string;
    readonly bot_id: string | null;
    readonly binding_id: string | null;
    readonly control_version: number;
  }>`
    SELECT state, bot_id, binding_id, control_version
    FROM bot_thread_control
    WHERE environment_id = ${action.targetEnvironmentId}
      AND thread_id = ${action.targetThreadId}
    LIMIT 1
  `;
  const control = rows[0];
  if (control === undefined) {
    if (action.bindingId !== null || action.controlVersion !== null) {
      return {
        ok: false,
        reason: `Thread ${action.targetThreadId} has no bot-managed control record for this action.`,
      } as const;
    }
    return { ok: true } as const;
  }
  if (control.state !== "bot_managed" || control.bot_id !== action.botId) {
    return {
      ok: false,
      reason: `Thread ${action.targetThreadId} is ${control.state} for ${control.bot_id ?? "no bot"}, not bot_managed for ${action.botId}.`,
    } as const;
  }
  if (action.bindingId !== null && control.binding_id !== action.bindingId) {
    return {
      ok: false,
      reason: `Stale binding ${action.bindingId} != ${control.binding_id ?? "<none>"} for thread ${action.targetThreadId}.`,
    } as const;
  }
  if (action.controlVersion !== null && Number(control.control_version) !== action.controlVersion) {
    return {
      ok: false,
      reason: `Stale control version ${action.controlVersion} != ${control.control_version} for thread ${action.targetThreadId}.`,
    } as const;
  }
  return { ok: true } as const;
});

function normalizeAction(action: BotOutboxActionInput) {
  return {
    actionId: action.actionId,
    idempotencyKey: action.idempotencyKey,
    targetEnvironmentId: action.targetEnvironmentId,
    targetThreadId: action.targetThreadId ?? null,
    commandType: action.commandType,
    payloadJson: canonicalizeJson(action.payload),
    payloadDigest: computePayloadDigest(action.payload),
    operationId: action.operationId ?? null,
    stepKey: action.stepKey ?? null,
    commandId: action.commandId ?? null,
    itemId: action.itemId ?? null,
    botId: action.botId,
    botEpoch: action.botEpoch,
    controlVersion: action.controlVersion ?? null,
    bindingId: action.bindingId ?? null,
    authority: action.authority ?? ("coordinator" as const),
    nextAttemptAt: action.nextAttemptAt ?? null,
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
      const columns = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info(${"bot_outbox_actions"})
      `;
      const present = new Set(columns.map((column) => column.name));
      for (const [name, definition] of [
        ["binding_id", "TEXT"],
        ["lease_id", "TEXT"],
        ["lease_expires_at", "TEXT"],
        ["attempt_number", "INTEGER NOT NULL DEFAULT 0"],
        ["operation_id", "TEXT"],
        ["step_key", "TEXT"],
        ["command_id", "TEXT"],
        ["receipt_json", "TEXT"],
        ["run_id", "TEXT"],
        ["source_lifecycle_version", "INTEGER"],
        ["authority", "TEXT NOT NULL DEFAULT 'coordinator'"],
        ["next_attempt_at", "TEXT"],
      ] as const) {
        if (!present.has(name)) {
          yield* sql.unsafe(`ALTER TABLE bot_outbox_actions ADD COLUMN ${name} ${definition}`);
        }
      }
      yield* sql`
        CREATE INDEX IF NOT EXISTS bot_outbox_actions_bot_status
        ON bot_outbox_actions (bot_id, status, created_at)
      `;
      yield* sql`
        CREATE INDEX IF NOT EXISTS bot_outbox_actions_target_environment
        ON bot_outbox_actions (target_environment_id, status)
      `;
      yield* sql`
        CREATE UNIQUE INDEX IF NOT EXISTS bot_outbox_actions_operation_step
        ON bot_outbox_actions (operation_id, step_key)
        WHERE operation_id IS NOT NULL AND step_key IS NOT NULL
      `;
      yield* sql`
        CREATE INDEX IF NOT EXISTS bot_outbox_actions_authority_due
        ON bot_outbox_actions (authority, status, next_attempt_at)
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

export const listByStatus = (
  status: BotOutboxActionStatus,
  limit?: number,
): Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "listByStatus",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<OutboxRow>`
        SELECT *
        FROM bot_outbox_actions
        WHERE status = ${status}
        ORDER BY created_at ASC, action_id ASC
        LIMIT ${Math.max(0, Math.trunc(limit ?? 100))}
      `;
      return rows.map(rowToAction);
    }),
  );

export interface BotOutboxEnqueueResult<A> {
  readonly action: BotOutboxAction;
  readonly businessResult: A | null;
  readonly replayed: boolean;
}

export const enqueueWithBusinessEffectResult = <A, E, R>(
  action: BotOutboxActionInput,
  businessEffect: Effect.Effect<A, E, R>,
): Effect.Effect<BotOutboxEnqueueResult<A>, BotOutboxError | E, SqlClient.SqlClient | R> =>
  catchStorageErrors(
    "enqueueWithBusinessEffectResult",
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
              OR (
                ${normalized.operationId} IS NOT NULL
                AND ${normalized.stepKey} IS NOT NULL
                AND operation_id = ${normalized.operationId}
                AND step_key = ${normalized.stepKey}
              )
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
            // The recorded authority is a delivery policy, not part of the action's identity: a
            // store written before Home authority existed keeps `coordinator` on replay instead of
            // refusing the same business key, and only rows enqueued after the upgrade can be
            // `home`. Epoch fencing therefore stays exactly as strict as it was for old rows.
            if (
              existing.commandType !== normalized.commandType ||
              existing.targetThreadId !== normalized.targetThreadId ||
              existing.itemId !== normalized.itemId ||
              existing.botId !== normalized.botId ||
              existing.botEpoch !== normalized.botEpoch ||
              existing.controlVersion !== normalized.controlVersion ||
              existing.bindingId !== normalized.bindingId ||
              (normalized.commandId !== null &&
                existing.commandId !== null &&
                existing.commandId !== normalized.commandId)
            ) {
              return yield* new BotOutboxConflictError({
                actionId: normalized.actionId,
                idempotencyKey: normalized.idempotencyKey,
                reason: "action metadata differs from the recorded action",
              });
            }
            return {
              action: existing,
              businessResult: null,
              replayed: true,
            } satisfies BotOutboxEnqueueResult<A>;
          }

          const businessResult = yield* businessEffect;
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
              operation_id,
              step_key,
              command_id,
              item_id,
              bot_id,
              bot_epoch,
              control_version,
              binding_id,
              status,
              authority,
              next_attempt_at,
              lease_id,
              lease_expires_at,
              attempt_number,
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
              ${normalized.operationId},
              ${normalized.stepKey},
              ${normalized.commandId},
              ${normalized.itemId},
              ${normalized.botId},
              ${normalized.botEpoch},
              ${normalized.controlVersion},
              ${normalized.bindingId},
              'pending',
              ${normalized.authority},
              ${normalized.nextAttemptAt},
              NULL,
              NULL,
              0,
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
          return {
            action: rowToAction(row),
            businessResult,
            replayed: false,
          } satisfies BotOutboxEnqueueResult<A>;
        }),
      );
    }),
  );

export const enqueueWithBusinessEffect = <A, E, R>(
  action: BotOutboxActionInput,
  businessEffect: Effect.Effect<A, E, R>,
): Effect.Effect<BotOutboxAction, BotOutboxError | E, SqlClient.SqlClient | R> =>
  enqueueWithBusinessEffectResult(action, businessEffect).pipe(
    Effect.map((result) => result.action),
  );

export const claimPending = (
  selector: string | ClaimPendingSelector,
  activeEpochForBot: number,
  options?: ClaimPendingOptions,
): Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "claimPending",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const actionId = typeof selector === "string" ? selector : selector.actionId;
      const botId = typeof selector === "string" ? undefined : selector.botId;
      const targetEnvironmentId =
        (typeof selector === "string" ? undefined : selector.targetEnvironmentId) ??
        options?.targetEnvironmentId;
      const limit = typeof selector === "string" ? undefined : selector.limit;
      let includeHomeAuthority =
        (typeof selector === "string" ? undefined : selector.includeHomeAuthority) ??
        options?.includeHomeAuthority ??
        false;
      if (includeHomeAuthority) {
        const columns = yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_table_info(${"bot_outbox_actions"})
        `;
        if (!columns.some((column) => column.name === "authority")) {
          includeHomeAuthority = false;
        }
      }
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const leaseDurationMs = options?.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
      const leaseExpiresAt = DateTime.formatIso(
        DateTime.add(now, { milliseconds: Math.max(0, leaseDurationMs) }),
      );

      return yield* sql.withTransaction(
        Effect.gen(function* () {
          if (actionId !== undefined) {
            const row = yield* requireRow(sql, actionId);
            if (
              targetEnvironmentId !== undefined &&
              row.target_environment_id !== targetEnvironmentId &&
              !(includeHomeAuthority && row.authority === "home")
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
            // A Home-owned action is H's own delivery: a coordinator epoch change must not freeze
            // the result the user still has to receive (spec M7 / §18.4).
            if (row.next_attempt_at !== null && row.next_attempt_at > nowIso) {
              return [];
            }
            if (row.authority !== "home" && row.bot_epoch !== activeEpochForBot) {
              return yield* epochRejected(
                row.action_id,
                row.bot_id,
                activeEpochForBot,
                row.bot_epoch,
              );
            }
            const remoteHomeRow =
              includeHomeAuthority &&
              row.authority === "home" &&
              targetEnvironmentId !== undefined &&
              row.target_environment_id !== targetEnvironmentId;
            const eligibility = remoteHomeRow
              ? ({ ok: true } as const)
              : yield* checkControlEligibility(sql, {
                  botId: row.bot_id,
                  targetEnvironmentId: row.target_environment_id,
                  targetThreadId: row.target_thread_id,
                  bindingId: row.binding_id,
                  controlVersion: row.control_version,
                });
            if (!eligibility.ok) {
              yield* writeTransition(
                sql,
                row.action_id,
                "cancelled",
                { receiptSequence: row.receipt_sequence, lastError: eligibility.reason },
                nowIso,
                "pending",
                "claimPending",
              );
              return [];
            }
            const leaseId = options?.leaseId ?? `lease-${NodeCrypto.randomUUID()}`;
            const updatedRows = yield* sql<OutboxRow>`
              UPDATE bot_outbox_actions
              SET
                status = 'claimed',
                lease_id = ${leaseId},
                lease_expires_at = ${leaseExpiresAt},
                attempt_number = attempt_number + 1,
                updated_at = ${nowIso}
              WHERE action_id = ${row.action_id}
                AND status = 'pending'
                ${row.authority === "home" ? sql`` : sql`AND bot_epoch = ${activeEpochForBot}`}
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
              ${
                targetEnvironmentId === undefined
                  ? sql``
                  : includeHomeAuthority
                    ? sql`AND (target_environment_id = ${targetEnvironmentId} OR authority = 'home')`
                    : sql`AND target_environment_id = ${targetEnvironmentId}`
              }
            ORDER BY created_at ASC, action_id ASC
          `;
          if (candidates.length === 0) return [];
          const count =
            limit === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.trunc(limit));
          const claimed: BotOutboxAction[] = [];
          for (const candidate of candidates) {
            if (candidate.authority !== "home" && candidate.bot_epoch !== activeEpochForBot) {
              const staleReason =
                candidate.bot_epoch < activeEpochForBot
                  ? `Stale coordinator epoch ${candidate.bot_epoch} < active epoch ${activeEpochForBot}`
                  : `Bot epoch ${candidate.bot_epoch} does not match active epoch ${activeEpochForBot}`;
              yield* writeTransition(
                sql,
                candidate.action_id,
                "frozen_unknown",
                { receiptSequence: candidate.receipt_sequence, lastError: staleReason },
                nowIso,
                "pending",
                "claimPending",
              );
              continue;
            }
            if (candidate.next_attempt_at !== null && candidate.next_attempt_at > nowIso) {
              continue;
            }
            if (claimed.length >= count) continue;
            const remoteHomeRow =
              includeHomeAuthority &&
              candidate.authority === "home" &&
              targetEnvironmentId !== undefined &&
              candidate.target_environment_id !== targetEnvironmentId;
            const eligibility = remoteHomeRow
              ? ({ ok: true } as const)
              : yield* checkControlEligibility(sql, {
                  botId: candidate.bot_id,
                  targetEnvironmentId: candidate.target_environment_id,
                  targetThreadId: candidate.target_thread_id,
                  bindingId: candidate.binding_id,
                  controlVersion: candidate.control_version,
                });
            if (!eligibility.ok) {
              yield* writeTransition(
                sql,
                candidate.action_id,
                "cancelled",
                { receiptSequence: candidate.receipt_sequence, lastError: eligibility.reason },
                nowIso,
                "pending",
                "claimPending",
              );
              continue;
            }
            const leaseId =
              options?.leaseId === undefined
                ? `lease-${NodeCrypto.randomUUID()}`
                : `${options.leaseId}:${candidate.action_id}`;
            const updatedRows = yield* sql<OutboxRow>`
              UPDATE bot_outbox_actions
              SET
                status = 'claimed',
                lease_id = ${leaseId},
                lease_expires_at = ${leaseExpiresAt},
                attempt_number = attempt_number + 1,
                updated_at = ${nowIso}
              WHERE action_id = ${candidate.action_id}
                AND status = 'pending'
                ${candidate.authority === "home" ? sql`` : sql`AND bot_epoch = ${activeEpochForBot}`}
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

export interface MarkDispatchedUnknownOptions {
  readonly leaseId?: string | undefined;
  /** Persisted with the transition, before the target is called. Never overwritten. */
  readonly commandId?: string | undefined;
  /** Pins the thread resolved at dispatch time, so the target receipt can match it. */
  readonly targetThreadId?: string | null | undefined;
}

export const markDispatchedUnknown = (
  actionId: string,
  options?: MarkDispatchedUnknownOptions | string,
): Effect.Effect<BotOutboxAction, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "markDispatchedUnknown",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const leaseId = typeof options === "string" ? options : options?.leaseId;
      const commandId = typeof options === "string" ? undefined : options?.commandId;
      const targetThreadId = typeof options === "string" ? undefined : options?.targetThreadId;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const outcome = yield* sql.withTransaction(
        Effect.gen(function* () {
          const row = yield* requireRow(sql, actionId);
          if (row.status === "dispatched_unknown") {
            if (row.lease_id !== null && (leaseId === undefined || row.lease_id !== leaseId)) {
              return yield* new BotOutboxConflictError({
                actionId,
                idempotencyKey: row.idempotency_key ?? "",
                reason: `lease ${leaseId ?? "<none>"} does not hold the dispatched action (current lease ${row.lease_id})`,
              });
            }
            if (
              commandId !== undefined &&
              row.command_id !== null &&
              row.command_id !== commandId
            ) {
              return yield* new BotOutboxConflictError({
                actionId,
                idempotencyKey: row.idempotency_key ?? "",
                reason: `command ${commandId} does not match the recorded command ${row.command_id}`,
              });
            }
            return { kind: "ok" as const, action: rowToAction(row) };
          }
          if (row.status !== "claimed") {
            return yield* illegalTransition(
              row.action_id,
              asStatus(row.status),
              "markDispatchedUnknown",
            );
          }
          if (row.lease_id !== null && (leaseId === undefined || row.lease_id !== leaseId)) {
            return yield* new BotOutboxConflictError({
              actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: `lease ${leaseId ?? "<none>"} does not hold the claimed action (current lease ${row.lease_id})`,
            });
          }
          if (row.lease_expires_at !== null && row.lease_expires_at <= nowIso) {
            return yield* new BotOutboxConflictError({
              actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: "Outbox claim lease has expired",
            });
          }
          if (row.command_id !== null && commandId !== undefined && row.command_id !== commandId) {
            return yield* new BotOutboxConflictError({
              actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: `command ${commandId} does not match the recorded command ${row.command_id}`,
            });
          }
          const eligibility = yield* checkControlEligibility(sql, {
            botId: row.bot_id,
            targetEnvironmentId: row.target_environment_id,
            targetThreadId: row.target_thread_id,
            bindingId: row.binding_id,
            controlVersion: row.control_version,
          });
          if (!eligibility.ok) {
            yield* writeTransition(
              sql,
              actionId,
              "cancelled",
              { receiptSequence: row.receipt_sequence, lastError: eligibility.reason },
              nowIso,
              "claimed",
              "markDispatchedUnknown",
            );
            return {
              kind: "stale" as const,
              reason: eligibility.reason,
              idempotencyKey: row.idempotency_key ?? "",
            };
          }
          const action = yield* writeTransition(
            sql,
            actionId,
            "dispatched_unknown",
            {
              receiptSequence: row.receipt_sequence,
              commandId,
              targetThreadId,
            },
            nowIso,
            "claimed",
            "markDispatchedUnknown",
          );
          return { kind: "ok" as const, action };
        }),
      );
      if (outcome.kind === "stale") {
        return yield* new BotOutboxConflictError({
          actionId,
          idempotencyKey: outcome.idempotencyKey,
          reason: outcome.reason,
        });
      }
      return outcome.action;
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
              receipt.targetThreadId === current.targetThreadId &&
              (current.commandId === null || receipt.commandId === current.commandId);
            if (!matches) {
              const diagnostic = `Target receipt mismatch: expected commandType=${current.commandType} thread=${current.targetThreadId ?? "<none>"} command=${current.commandId ?? "<none>"}, received commandType=${receipt.commandType} thread=${receipt.targetThreadId} command=${receipt.commandId}`;
              return yield* writeTransition(
                sql,
                actionId,
                "frozen_unknown",
                { receiptSequence: current.receiptSequence, lastError: diagnostic },
                nowIso,
                initial.status,
              );
            }
            const receiptEvidence = {
              receiptSequence: receipt.receiptSequence,
              receiptJson: receipt.receiptJson ?? null,
              commandId: receipt.commandId,
              runId: receipt.runId ?? current.runId,
            } as const;
            const receiptStatus = receipt.status ?? "accepted";
            if (receiptStatus === "rejected") {
              return yield* writeTransition(
                sql,
                actionId,
                "rejected",
                {
                  ...receiptEvidence,
                  lastError: receipt.error ?? "Target rejected the command",
                },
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
              receiptEvidence,
              nowIso,
              initial.status,
            );
          }

          if (lookup.state === "absent_confirmed") {
            if (current.status === "accepted") return current;
            if (lookup.replaySafe) {
              if (current.status === "dispatched_unknown" || current.status === "frozen_unknown") {
                return yield* illegalTransition(
                  actionId,
                  current.status,
                  "reconcileWithTargetReceipt",
                );
              }
              const eligibility = yield* checkControlEligibility(sql, {
                botId: current.botId,
                targetEnvironmentId: current.targetEnvironmentId,
                targetThreadId: current.targetThreadId,
                bindingId: current.bindingId,
                controlVersion: current.controlVersion,
              });
              if (!eligibility.ok) {
                return yield* writeTransition(
                  sql,
                  actionId,
                  "cancelled",
                  { receiptSequence: current.receiptSequence, lastError: eligibility.reason },
                  nowIso,
                  initial.status,
                  "reconcileWithTargetReceipt",
                );
              }
              return yield* writeTransition(
                sql,
                actionId,
                "pending",
                {},
                nowIso,
                initial.status,
                "reconcileWithTargetReceipt",
              );
            }
            return yield* writeTransition(
              sql,
              actionId,
              "frozen_unknown",
              {
                receiptSequence: current.receiptSequence,
                lastError: "Target confirmed the action absent, but the action is not replay-safe",
              },
              nowIso,
              initial.status,
              "reconcileWithTargetReceipt",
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
            { receiptSequence: current.receiptSequence, lastError: reason },
            nowIso,
            initial.status,
          );
        }),
      );
    }),
  );

export const reclaimExpiredClaims = (
  nowIso: string,
): Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "reclaimExpiredClaims",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<OutboxRow>`
            SELECT *
            FROM bot_outbox_actions
            WHERE status = 'claimed'
              AND lease_expires_at IS NOT NULL
              AND lease_expires_at <= ${nowIso}
            ORDER BY created_at ASC, action_id ASC
          `;
          const reclaimed: BotOutboxAction[] = [];
          for (const row of rows) {
            const updatedRows = yield* sql<OutboxRow>`
              UPDATE bot_outbox_actions
              SET
                status = 'pending',
                lease_id = NULL,
                lease_expires_at = NULL,
                updated_at = ${nowIso}
              WHERE action_id = ${row.action_id}
                AND status = 'claimed'
                AND lease_expires_at IS NOT NULL
                AND lease_expires_at <= ${nowIso}
              RETURNING *
            `;
            const updated = updatedRows[0];
            if (updated !== undefined) reclaimed.push(rowToAction(updated));
          }
          return reclaimed;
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
            { receiptSequence: options?.receiptSequence ?? row.receipt_sequence },
            nowIso,
            "accepted",
          );
        }),
      );
    }),
  );

export interface CancelPendingCoordinatorWakeActionsInput {
  readonly botId?: string | undefined;
  readonly reason: string;
  readonly commandTypes?: ReadonlyArray<string> | undefined;
  readonly targetEnvironmentId?: string | undefined;
  readonly mismatchedTargetEnvironmentId?: string | undefined;
  readonly mismatchedEpoch?: number | undefined;
  readonly authority?: BotOutboxAuthority | undefined;
  readonly nowIso?: string | undefined;
}

/**
 * Terminates pending/claimed coordinator-local wake actions with a visible reason. Used when the
 * coordinator moves away (switch commit/revoke/activation) or when a machine is no longer the
 * bot's active coordinator, so those rows can never sit pending forever or freeze on return.
 */
export const cancelPendingCoordinatorWakeActions = (
  input: CancelPendingCoordinatorWakeActionsInput,
): Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "cancelPendingCoordinatorWakeActions",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (!(yield* tableExists(sql, "bot_outbox_actions"))) return [];
      const types = input.commandTypes ?? BOT_COORDINATOR_LOCAL_WAKE_COMMAND_TYPES;
      if (types.length === 0) return [];
      const nowIso = input.nowIso ?? DateTime.formatIso(yield* DateTime.now);
      const botId = input.botId ?? null;
      const targetEnvironmentId = input.targetEnvironmentId ?? null;
      const mismatchedTargetEnvironmentId = input.mismatchedTargetEnvironmentId ?? null;
      const mismatchedEpoch = input.mismatchedEpoch ?? null;
      const authority = input.authority ?? null;
      let authorityFilter = sql``;
      if (authority !== null) {
        const columns = yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_table_info(${"bot_outbox_actions"})
        `;
        if (columns.some((column) => column.name === "authority")) {
          authorityFilter = sql`AND authority = ${authority}`;
        } else if (authority === "home") {
          return [];
        }
      }
      const typeFragments = types.map((type) => sql`${type}`);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<OutboxRow>`
            UPDATE bot_outbox_actions
            SET
              status = 'cancelled',
              lease_id = NULL,
              lease_expires_at = NULL,
              next_attempt_at = NULL,
              last_error = ${input.reason},
              updated_at = ${nowIso}
            WHERE (
                status = 'pending'
                OR (
                  status = 'claimed'
                  AND (lease_expires_at IS NULL OR lease_expires_at <= ${nowIso})
                )
              )
              AND command_type IN (${sql.join(", ", false)(typeFragments)})
              AND (${botId} IS NULL OR bot_id = ${botId})
              AND (${targetEnvironmentId} IS NULL OR target_environment_id = ${targetEnvironmentId})
              AND (${mismatchedTargetEnvironmentId} IS NULL OR target_environment_id <> ${mismatchedTargetEnvironmentId})
              AND (${mismatchedEpoch} IS NULL OR bot_epoch <> ${mismatchedEpoch})
              ${authorityFilter}
            RETURNING *
          `;
          return rows.map(rowToAction);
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
            { receiptSequence: row.receipt_sequence, lastError: reason ?? null },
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
  options?: { readonly leaseId?: string | null | undefined },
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
          // A target that accepted the action owns it; it may never come back as rejected.
          if (status === "accepted") {
            return yield* illegalTransition(row.action_id, status, "reject");
          }
          const statusHoldsLease = status === "claimed" || status === "dispatched_unknown";
          const leaseId = options?.leaseId ?? null;
          // A supplied lease must be the live holder of a leased status, so a stale worker
          // cannot reject a reclaimed pending row or another worker's claim.
          if (leaseId !== null && (!statusHoldsLease || row.lease_id !== leaseId)) {
            return yield* new BotOutboxConflictError({
              actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: `lease ${leaseId} does not hold the ${status} action (current lease ${row.lease_id ?? "<none>"})`,
            });
          }
          if (statusHoldsLease && row.lease_id !== null && leaseId !== row.lease_id) {
            return yield* new BotOutboxConflictError({
              actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: `lease ${leaseId ?? "<none>"} does not hold the ${status} action (current lease ${row.lease_id})`,
            });
          }
          if (
            status === "claimed" &&
            row.lease_expires_at !== null &&
            row.lease_expires_at <= nowIso
          ) {
            return yield* new BotOutboxConflictError({
              actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: "Outbox claim lease has expired",
            });
          }
          return yield* writeTransition(
            sql,
            actionId,
            "rejected",
            { receiptSequence: row.receipt_sequence, lastError: reason ?? null },
            nowIso,
            status,
          );
        }),
      );
    }),
  );

export interface ReleasePreSendFailureInput {
  readonly actionId: string;
  readonly leaseId?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
}

export interface ReleaseClaimForRetryInput {
  readonly actionId: string;
  readonly leaseId?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
}

/** A resolver-deferred retry loop stops here instead of requeueing an action forever. */
export const BOT_OUTBOX_MAX_RESOLVER_RETRY_ATTEMPTS = 5;

/** A resolver-deferred action keeps retrying with the same backoff as a retryable pre-send failure. */
export const releaseClaimForRetry = (
  input: ReleaseClaimForRetryInput,
): Effect.Effect<BotOutboxAction, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "releaseClaimForRetry",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const row = yield* requireRow(sql, input.actionId);
          const status = asStatus(row.status);
          if (status !== "claimed") {
            return yield* illegalTransition(row.action_id, status, "releaseClaimForRetry");
          }
          const leaseId = input.leaseId ?? null;
          if (row.lease_id !== null && leaseId !== row.lease_id) {
            return yield* new BotOutboxConflictError({
              actionId: input.actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: `lease ${leaseId ?? "<none>"} does not hold the claimed action (current lease ${row.lease_id})`,
            });
          }
          if (row.lease_expires_at === null || row.lease_expires_at <= nowIso) {
            return yield* new BotOutboxConflictError({
              actionId: input.actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: "Outbox claim lease has expired",
            });
          }
          if (Number(row.attempt_number) >= BOT_OUTBOX_MAX_RESOLVER_RETRY_ATTEMPTS) {
            const base = input.errorMessage?.trim();
            const reason =
              base === undefined || base.length === 0
                ? `Resolver retry limit reached after ${BOT_OUTBOX_MAX_RESOLVER_RETRY_ATTEMPTS} attempts.`
                : `${base} (gave up after ${BOT_OUTBOX_MAX_RESOLVER_RETRY_ATTEMPTS} attempts)`;
            const rejectedRows = yield* sql<OutboxRow>`
              UPDATE bot_outbox_actions
              SET
                status = 'rejected',
                lease_id = NULL,
                lease_expires_at = NULL,
                next_attempt_at = NULL,
                last_error = ${reason},
                updated_at = ${nowIso}
              WHERE action_id = ${input.actionId}
                AND status = 'claimed'
                ${leaseId === null ? sql`` : sql`AND lease_id = ${leaseId}`}
              RETURNING *
            `;
            const rejected = rejectedRows[0];
            if (rejected === undefined) {
              const current = rowToAction(yield* requireRow(sql, input.actionId));
              return yield* new BotOutboxConflictError({
                actionId: input.actionId,
                idempotencyKey: current.idempotencyKey,
                reason: `status changed concurrently from claimed to ${current.status}`,
              });
            }
            return rowToAction(rejected);
          }
          const nextAttemptAt = DateTime.formatIso(
            DateTime.add(DateTime.makeUnsafe(Date.parse(nowIso)), {
              milliseconds: botOutboxBackoffMs(Number(row.attempt_number)),
            }),
          );
          const updatedRows = yield* sql<OutboxRow>`
            UPDATE bot_outbox_actions
            SET
              status = 'pending',
              lease_id = NULL,
              lease_expires_at = NULL,
              next_attempt_at = ${nextAttemptAt},
              last_error = ${input.errorMessage ?? null},
              updated_at = ${nowIso}
            WHERE action_id = ${input.actionId}
              AND status = 'claimed'
              ${leaseId === null ? sql`` : sql`AND lease_id = ${leaseId}`}
            RETURNING *
          `;
          const updated = updatedRows[0];
          if (updated === undefined) {
            const current = rowToAction(yield* requireRow(sql, input.actionId));
            return yield* new BotOutboxConflictError({
              actionId: input.actionId,
              idempotencyKey: current.idempotencyKey,
              reason: `status changed concurrently from claimed to ${current.status}`,
            });
          }
          return rowToAction(updated);
        }),
      );
    }),
  );

/** A pre-send retry loop stops here instead of requeueing an action forever. */
export const BOT_OUTBOX_MAX_PRE_SEND_ATTEMPTS = 5;

/**
 * Returns an action to `pending` when the caller can prove nothing reached the wire. This is the
 * one deliberate exit from `dispatched_unknown`, so it only accepts that status under the live
 * lease and never touches an accepted, completed or frozen row.
 */
export const releasePreSendFailure = (
  input: ReleasePreSendFailureInput,
): Effect.Effect<BotOutboxAction, BotOutboxError, SqlClient.SqlClient> =>
  catchStorageErrors(
    "releasePreSendFailure",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const row = yield* requireRow(sql, input.actionId);
          const status = asStatus(row.status);
          if (status !== "dispatched_unknown") {
            return yield* illegalTransition(row.action_id, status, "releasePreSendFailure");
          }
          const leaseId = input.leaseId ?? null;
          if (row.lease_id !== null && leaseId !== row.lease_id) {
            return yield* new BotOutboxConflictError({
              actionId: input.actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: `lease ${leaseId ?? "<none>"} does not hold the dispatched action (current lease ${row.lease_id})`,
            });
          }
          if (row.lease_expires_at === null || row.lease_expires_at <= nowIso) {
            return yield* new BotOutboxConflictError({
              actionId: input.actionId,
              idempotencyKey: row.idempotency_key ?? "",
              reason: "Outbox claim lease has expired",
            });
          }
          if (Number(row.attempt_number) >= BOT_OUTBOX_MAX_PRE_SEND_ATTEMPTS) {
            const rejectedRows = yield* sql<OutboxRow>`
              UPDATE bot_outbox_actions
              SET
                status = 'rejected',
                lease_id = NULL,
                lease_expires_at = NULL,
                last_error = ${input.errorMessage ?? null},
                updated_at = ${nowIso}
              WHERE action_id = ${input.actionId}
                AND status = 'dispatched_unknown'
                ${leaseId === null ? sql`` : sql`AND lease_id = ${leaseId}`}
              RETURNING *
            `;
            const rejected = rejectedRows[0];
            if (rejected === undefined) {
              const current = rowToAction(yield* requireRow(sql, input.actionId));
              return yield* new BotOutboxConflictError({
                actionId: input.actionId,
                idempotencyKey: current.idempotencyKey,
                reason: `status changed concurrently from dispatched_unknown to ${current.status}`,
              });
            }
            return rowToAction(rejected);
          }
          // A provably unsent action retries on the same stable command id after the backoff, so a
          // transient failure cannot hot-loop and an unknown fate is never re-sent blind.
          const nextAttemptAt = DateTime.formatIso(
            DateTime.add(DateTime.makeUnsafe(Date.parse(nowIso)), {
              milliseconds: botOutboxBackoffMs(Number(row.attempt_number)),
            }),
          );
          const updatedRows = yield* sql<OutboxRow>`
            UPDATE bot_outbox_actions
            SET
              status = 'pending',
              lease_id = NULL,
              lease_expires_at = NULL,
              next_attempt_at = ${nextAttemptAt},
              last_error = ${input.errorMessage ?? null},
              updated_at = ${nowIso}
            WHERE action_id = ${input.actionId}
              AND status = 'dispatched_unknown'
              ${leaseId === null ? sql`` : sql`AND lease_id = ${leaseId}`}
            RETURNING *
          `;
          const updated = updatedRows[0];
          if (updated === undefined) {
            const current = rowToAction(yield* requireRow(sql, input.actionId));
            return yield* new BotOutboxConflictError({
              actionId: input.actionId,
              idempotencyKey: current.idempotencyKey,
              reason: `status changed concurrently from dispatched_unknown to ${current.status}`,
            });
          }
          return rowToAction(updated);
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
  readonly enqueueWithBusinessEffectResult: <A, E, R>(
    action: BotOutboxActionInput,
    businessEffect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<BotOutboxEnqueueResult<A>, BotOutboxError | E, R>;
  readonly claimPending: (
    selector: string | ClaimPendingSelector,
    activeEpochForBot: number,
    options?: ClaimPendingOptions,
  ) => Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError>;
  readonly markDispatchedUnknown: (
    actionId: string,
    options?: MarkDispatchedUnknownOptions | string,
  ) => Effect.Effect<BotOutboxAction, BotOutboxError>;
  readonly listByStatus: (
    status: BotOutboxActionStatus,
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError>;
  readonly reclaimExpiredClaims: (
    nowIso: string,
  ) => Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError>;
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
  readonly cancelPendingCoordinatorWakeActions: (
    input: CancelPendingCoordinatorWakeActionsInput,
  ) => Effect.Effect<ReadonlyArray<BotOutboxAction>, BotOutboxError>;
  readonly reject: (
    actionId: string,
    reason?: string | null,
    options?: { readonly leaseId?: string | null | undefined },
  ) => Effect.Effect<BotOutboxAction, BotOutboxError>;
  readonly releasePreSendFailure: (
    input: ReleasePreSendFailureInput,
  ) => Effect.Effect<BotOutboxAction, BotOutboxError>;
  readonly releaseClaimForRetry: (
    input: ReleaseClaimForRetryInput,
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
      enqueueWithBusinessEffectResult: Effect.fnUntraced(function* <A, E, R>(
        action: BotOutboxActionInput,
        businessEffect: Effect.Effect<A, E, R>,
      ) {
        return yield* run(enqueueWithBusinessEffectResult(action, businessEffect));
      }),
      claimPending: Effect.fnUntraced(function* (
        selector: string | ClaimPendingSelector,
        activeEpochForBot: number,
        options?: ClaimPendingOptions,
      ) {
        return yield* run(claimPending(selector, activeEpochForBot, options));
      }),
      markDispatchedUnknown: Effect.fnUntraced(function* (
        actionId: string,
        options?: MarkDispatchedUnknownOptions | string,
      ) {
        return yield* run(markDispatchedUnknown(actionId, options));
      }),
      listByStatus: Effect.fnUntraced(function* (status: BotOutboxActionStatus, limit?: number) {
        return yield* run(listByStatus(status, limit));
      }),
      reclaimExpiredClaims: Effect.fnUntraced(function* (nowIso: string) {
        return yield* run(reclaimExpiredClaims(nowIso));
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
      cancelPendingCoordinatorWakeActions: Effect.fnUntraced(function* (
        input: CancelPendingCoordinatorWakeActionsInput,
      ) {
        return yield* run(cancelPendingCoordinatorWakeActions(input));
      }),
      reject: Effect.fnUntraced(function* (
        actionId: string,
        reason?: string | null,
        options?: { readonly leaseId?: string | null | undefined },
      ) {
        return yield* run(reject(actionId, reason, options));
      }),
      releasePreSendFailure: Effect.fnUntraced(function* (input: ReleasePreSendFailureInput) {
        return yield* run(releasePreSendFailure(input));
      }),
      releaseClaimForRetry: Effect.fnUntraced(function* (input: ReleaseClaimForRetryInput) {
        return yield* run(releaseClaimForRetry(input));
      }),
    });
  }),
);
