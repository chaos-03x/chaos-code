// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Incremental import reads the live SQLite source in a read-only transaction, stages a selective payload, and copies attachment files outside Effect services.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type { DesktopT3ImportPhase } from "@t3tools/contracts/ipc";
import { isKnownOrchestrationV2EventType } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";

import { turnItemRequiresStreaming } from "../orchestration-v2/TurnItemStreaming.ts";
import {
  assertT3ImportDatabaseSupported,
  assertT3ImportMigrationSupported,
  copyFileWithCloneFallback,
  isSameOrNestedPath,
  T3ImportInvalidPathError,
  T3ImportSourceMissingError,
  T3_PENDING_IMPORT_DIR_NAME,
  T3_PENDING_IMPORT_READY_FILE_NAME,
} from "./ImportFromT3.ts";

const DATABASE_FILE_NAME = "statev2.sqlite";
const INCREMENTAL_STAGED_DIR = "incremental";
const INCREMENTAL_ATTACHMENTS_DIR = "attachments";
const INCREMENTAL_DATABASE_ENTRY = `${INCREMENTAL_STAGED_DIR}/${DATABASE_FILE_NAME}`;
const INCREMENTAL_ATTACHMENTS_ENTRY = `${INCREMENTAL_STAGED_DIR}/${INCREMENTAL_ATTACHMENTS_DIR}`;
const PROJECT_EVENT_TYPES = new Set(["project.created", "project.meta-updated", "project.deleted"]);
const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const ACTIVE_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const ACTIVE_NODE_STATUSES = new Set(["pending", "running", "waiting"]);
const ACTIVE_TURN_ITEM_STATUSES = new Set(["pending", "running", "waiting"]);
const ACTIVE_PROVIDER_SESSION_STATUSES = new Set(["starting", "ready", "running", "waiting"]);
const ACTIVE_SUBAGENT_STATUSES = new Set(["idle", "pending", "running", "waiting"]);
const INCREMENTAL_SOURCE_TABLES = [
  "projection_projects",
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_provider_sessions",
  "orchestration_v2_projection_provider_threads",
  "orchestration_v2_projection_provider_session_bindings",
  "orchestration_v2_projection_provider_turns",
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_context_transfers",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_turn_item_counts",
  "orchestration_v2_projection_thread_item_counts",
  "orchestration_v2_projection_turn_item_ordinal_buckets",
  "orchestration_v2_turn_item_positions",
  "orchestration_v2_legacy_imports",
  "projection_threads",
  "projection_thread_messages",
  "projection_thread_sessions",
  "projection_thread_pull_requests",
  "orchestration_events",
  "orchestration_command_receipts",
  "orchestration_v2_events",
  "orchestration_v2_command_receipts",
  "orchestration_v2_projection_metadata",
] as const;
const THREAD_SCOPED_TABLES = [
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_provider_sessions",
  "orchestration_v2_projection_provider_threads",
  "orchestration_v2_projection_provider_turns",
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_provider_session_bindings",
  "orchestration_v2_turn_item_positions",
  "orchestration_v2_legacy_imports",
  "orchestration_v2_projection_turn_item_counts",
  "orchestration_v2_projection_thread_item_counts",
  "orchestration_v2_projection_turn_item_ordinal_buckets",
  "projection_threads",
  "projection_thread_messages",
  "projection_thread_sessions",
  "projection_thread_pull_requests",
] as const;
const UNIQUE_CONSTRAINTS: Readonly<Record<string, ReadonlyArray<ReadonlyArray<string>>>> = {
  orchestration_events: [["event_id"], ["aggregate_kind", "stream_id", "stream_version"]],
  orchestration_v2_events: [["event_id"]],
  orchestration_command_receipts: [["command_id"]],
  orchestration_v2_command_receipts: [["command_id"]],
  orchestration_v2_projection_runs: [["thread_id", "ordinal"]],
  orchestration_v2_projection_run_attempts: [["run_id", "attempt_ordinal"]],
  orchestration_v2_projection_provider_turns: [["provider_thread_id", "ordinal"]],
  orchestration_v2_projection_checkpoints: [["scope_id", "ordinal_within_scope"]],
  orchestration_v2_turn_item_positions: [["thread_id", "ordinal"]],
  orchestration_v2_projection_turn_item_counts: [["thread_id", "run_key"]],
  orchestration_v2_projection_turn_item_ordinal_buckets: [["thread_id", "level", "bucket"]],
};

type Row = Record<string, unknown>;
type SqlValue = string | number | bigint | null | Uint8Array;

interface ColumnInfo {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dfltValue: unknown;
  readonly pk: number;
}

export interface T3IncrementalImportSummary {
  readonly threadsImported: number;
  readonly threadsSkipped: number;
  readonly projectsImported: number;
  readonly projectsReused: number;
  readonly eventsImported: number;
  readonly attachmentsCopied: number;
}

export interface T3IncrementalAttachmentManifestEntry {
  readonly attachmentId: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface StageT3UserDataIncrementalOptions {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly onProgress?: (phase: DesktopT3ImportPhase) => void;
}

export interface StageT3UserDataIncrementalResult {
  readonly databasePath: string;
  readonly pendingDir: string;
  readonly readyPath: string;
  readonly summary: T3IncrementalImportSummary;
  readonly copiedFiles: ReadonlyArray<string>;
  readonly skippedFiles: ReadonlyArray<string>;
  readonly strippedTokenTables: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<T3IncrementalAttachmentManifestEntry>;
}

export interface ApplyT3UserDataIncrementalOptions {
  readonly targetDir: string;
  readonly pendingDir?: string;
  readonly readyPath?: string;
}

export interface ApplyT3UserDataIncrementalResult {
  readonly mode: "incremental";
  readonly appliedEntries: ReadonlyArray<string>;
  readonly backupPaths: ReadonlyArray<string>;
  readonly summary: T3IncrementalImportSummary;
}

export interface ImportT3UserDataIncrementalOptions {
  readonly sourceDir: string;
  readonly targetDir: string;
}

export interface ImportT3UserDataIncrementalResult {
  readonly databasePath: string;
  readonly summary: T3IncrementalImportSummary;
  readonly copiedFiles: ReadonlyArray<string>;
  readonly skippedFiles: ReadonlyArray<string>;
  readonly strippedTokenTables: ReadonlyArray<string>;
  readonly appliedEntries: ReadonlyArray<string>;
}

export class T3ImportIncrementalTargetMissingError extends Schema.TaggedError<T3ImportIncrementalTargetMissingError>()(
  "T3ImportIncrementalTargetMissingError",
  { targetDir: Schema.String, databasePath: Schema.String },
) {
  override get message() {
    return `Incremental import requires an existing Chaos database at ${this.databasePath}. Import a full snapshot first.`;
  }
}

export class T3ImportIncrementalUnsupportedError extends Schema.TaggedError<T3ImportIncrementalUnsupportedError>()(
  "T3ImportIncrementalUnsupportedError",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

export class T3ImportIncrementalCollisionError extends Schema.TaggedError<T3ImportIncrementalCollisionError>()(
  "T3ImportIncrementalCollisionError",
  { table: Schema.String, key: Schema.String },
) {
  override get message() {
    return `Incremental import collision in ${this.table}: ${this.key}. No target rows were changed.`;
  }
}

export class T3ImportIncrementalAttachmentError extends Schema.TaggedError<T3ImportIncrementalAttachmentError>()(
  "T3ImportIncrementalAttachmentError",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

const isNotFoundError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error as { readonly code?: unknown }).code === "ENOENT";

const pathExists = async (path: string): Promise<boolean> => {
  try {
    await NodeFSP.lstat(path);
    return true;
  } catch (error) {
    if (isNotFoundError(error)) return false;
    throw error;
  }
};

const removeSqliteSidecars = async (databasePath: string): Promise<void> => {
  await Promise.all(
    ["-wal", "-shm", "-journal"].map((suffix) =>
      NodeFSP.rm(`${databasePath}${suffix}`, { force: true }),
    ),
  );
};

const quoteIdentifier = (identifier: string): string => `"${identifier.replaceAll('"', '""')}"`;

const tableInfoCache = new WeakMap<object, Map<string, ReadonlyArray<ColumnInfo>>>();

const readTableInfo = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
): ReadonlyArray<ColumnInfo> => {
  let cache = tableInfoCache.get(database);
  if (cache === undefined) {
    cache = new Map();
    tableInfoCache.set(database, cache);
  }
  const cached = cache.get(tableName);
  if (cached !== undefined) return cached;
  const rows = database
    .prepare(`PRAGMA table_info(${quoteIdentifier(tableName)})`)
    .all() as ReadonlyArray<{
    readonly name?: unknown;
    readonly type?: unknown;
    readonly notnull?: unknown;
    readonly dflt_value?: unknown;
    readonly pk?: unknown;
  }>;
  const info = rows.flatMap((row) =>
    typeof row.name === "string"
      ? [
          {
            name: row.name,
            type: typeof row.type === "string" ? row.type : "",
            notnull: Number(row.notnull ?? 0),
            dfltValue: row.dflt_value,
            pk: Number(row.pk ?? 0),
          },
        ]
      : [],
  );
  cache.set(tableName, info);
  return info;
};

const tableExists = (database: NodeSqlite.DatabaseSync, tableName: string): boolean =>
  database
    .prepare("SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(tableName) !== undefined;

const hasColumn = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  columnName: string,
): boolean => readTableInfo(database, tableName).some((column) => column.name === columnName);

const hasTrigger = (database: NodeSqlite.DatabaseSync, triggerName: string): boolean =>
  database
    .prepare("SELECT 1 AS found FROM sqlite_schema WHERE type = 'trigger' AND name = ?")
    .get(triggerName) !== undefined;

const toInteger = (value: unknown, context: string): number => {
  const numeric = typeof value === "bigint" ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isInteger(numeric)) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: `${context} must be an integer.`,
    });
  }
  return numeric;
};

const chunksOf = <T>(values: ReadonlyArray<T>, size = 400): Array<ReadonlyArray<T>> => {
  const chunks: Array<ReadonlyArray<T>> = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

function* iterateSelectedRows(
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  columnName: string,
  values: ReadonlyArray<string>,
  extraWhere?: string,
  orderBy?: string,
  columns = "*",
): Generator<Row> {
  if (
    values.length === 0 ||
    !tableExists(database, tableName) ||
    !hasColumn(database, tableName, columnName)
  ) {
    return;
  }
  const unique = [...new Set(values)];
  for (const chunk of chunksOf(unique)) {
    const placeholders = chunk.map(() => "?").join(", ");
    const sql = `SELECT ${columns} FROM ${quoteIdentifier(tableName)} WHERE ${quoteIdentifier(columnName)} IN (${placeholders})${extraWhere === undefined ? "" : ` AND (${extraWhere})`}${orderBy === undefined ? "" : ` ORDER BY ${orderBy}`}`;
    const statement = database.prepare(sql);
    for (const row of statement.iterate(...chunk)) {
      yield row as Row;
    }
  }
}

const selectIn = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  columnName: string,
  values: ReadonlyArray<string>,
  extraWhere?: string,
  orderBy?: string,
): Row[] => {
  const rows: Row[] = [];
  for (const row of iterateSelectedRows(
    database,
    tableName,
    columnName,
    values,
    extraWhere,
    orderBy,
  )) {
    rows.push(row);
  }
  return rows;
};

const readColumnValues = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  columnName: string,
): string[] => {
  if (!tableExists(database, tableName) || !hasColumn(database, tableName, columnName)) return [];
  return (
    database
      .prepare(`SELECT ${quoteIdentifier(columnName)} AS value FROM ${quoteIdentifier(tableName)}`)
      .all() as ReadonlyArray<{ readonly value?: unknown }>
  ).flatMap((row) => (typeof row.value === "string" ? [row.value] : []));
};

const parseJsonValue = (value: unknown, context: string): unknown => {
  if (typeof value !== "string") {
    throw new T3ImportIncrementalUnsupportedError({ reason: `${context} must contain JSON.` });
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new T3ImportIncrementalUnsupportedError({
      reason: `${context} contains invalid JSON.`,
    });
  }
};

const parseJsonObject = (value: unknown, context: string): Record<string, unknown> => {
  const parsed = parseJsonValue(value, context);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: `${context} must contain a JSON object.`,
    });
  }
  return parsed as Record<string, unknown>;
};

const parseOptionalJsonObject = (
  row: Row,
  column: string,
  context: string,
): Record<string, unknown> | undefined => {
  if (!Object.prototype.hasOwnProperty.call(row, column)) return undefined;
  const value = row[column];
  if (value === undefined || value === null) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: `${context} ${column} is empty.`,
    });
  }
  return parseJsonObject(value, context);
};

const readThreadIds = (database: NodeSqlite.DatabaseSync, label: string): Set<string> => {
  const ids = new Set<string>();
  for (const table of ["orchestration_v2_projection_threads", "projection_threads"] as const) {
    if (!tableExists(database, table)) continue;
    if (!hasColumn(database, table, "thread_id")) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: `The ${label} database table ${table} has no thread_id column.`,
      });
    }
    for (const id of readColumnValues(database, table, "thread_id")) ids.add(id);
  }
  return ids;
};

const readProjectIds = (database: NodeSqlite.DatabaseSync): Set<string> => {
  if (!tableExists(database, "projection_projects")) return new Set();
  if (!hasColumn(database, "projection_projects", "project_id")) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The database table projection_projects has no project_id column.",
    });
  }
  return new Set(readColumnValues(database, "projection_projects", "project_id"));
};

const assertSourceShape = (database: NodeSqlite.DatabaseSync): void => {
  if (!tableExists(database, "projection_projects")) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The T3 Code database has no projection_projects table.",
    });
  }
  if (
    !tableExists(database, "orchestration_v2_projection_threads") &&
    !tableExists(database, "projection_threads")
  ) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The T3 Code database has no supported thread projection table.",
    });
  }
};

const assertTargetShape = (database: NodeSqlite.DatabaseSync): void => {
  if (!tableExists(database, "projection_projects")) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The Chaos database has no projection_projects table.",
    });
  }
  if (
    !tableExists(database, "orchestration_v2_projection_threads") &&
    !tableExists(database, "projection_threads")
  ) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The Chaos database has no supported thread projection table.",
    });
  }
};

const maxColumnValue = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  columnName: string,
): number => {
  if (!tableExists(database, tableName) || !hasColumn(database, tableName, columnName)) return 0;
  const row = database
    .prepare(
      `SELECT COALESCE(MAX(${quoteIdentifier(columnName)}), 0) AS maximum FROM ${quoteIdentifier(tableName)}`,
    )
    .get() as { readonly maximum?: unknown } | undefined;
  const value = row?.maximum;
  return typeof value === "number" || typeof value === "bigint" ? Number(value) : 0;
};

const readTargetOrchestrationBase = (database: NodeSqlite.DatabaseSync): number => {
  let base = maxColumnValue(database, "orchestration_events", "sequence");
  if (tableExists(database, "sqlite_sequence")) {
    const row = database
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'orchestration_events'")
      .get() as { readonly seq?: unknown } | undefined;
    if (typeof row?.seq === "number" || typeof row?.seq === "bigint") {
      base = Math.max(base, Number(row.seq));
    }
  }
  if (
    tableExists(database, "orchestration_v2_projection_metadata") &&
    hasColumn(database, "orchestration_v2_projection_metadata", "last_sequence") &&
    hasColumn(database, "orchestration_v2_projection_metadata", "projection_name")
  ) {
    const row = database
      .prepare(
        "SELECT COALESCE(MAX(last_sequence), 0) AS maximum FROM orchestration_v2_projection_metadata WHERE projection_name NOT LIKE 'expired-output:%'",
      )
      .get() as { readonly maximum?: unknown } | undefined;
    const value = row?.maximum;
    if (typeof value === "number" || typeof value === "bigint") {
      base = Math.max(base, Number(value));
    }
  }
  base = Math.max(
    base,
    maxColumnValue(database, "orchestration_command_receipts", "result_sequence"),
  );
  base = Math.max(
    base,
    maxColumnValue(database, "orchestration_v2_command_receipts", "result_sequence"),
  );
  return base;
};

const readTargetV2EventBase = (database: NodeSqlite.DatabaseSync): number => {
  let base = maxColumnValue(database, "orchestration_v2_events", "sequence");
  if (tableExists(database, "sqlite_sequence")) {
    const row = database
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'orchestration_v2_events'")
      .get() as { readonly seq?: unknown } | undefined;
    if (typeof row?.seq === "number" || typeof row?.seq === "bigint") {
      base = Math.max(base, Number(row.seq));
    }
  }
  return base;
};

const hasOwn = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const deletePayloadKey = (record: Record<string, unknown>, key: string): boolean => {
  if (!hasOwn(record, key)) return false;
  delete record[key];
  return true;
};

const collectSanitizedPayloadAttachments = (
  tableName: string,
  payload: Record<string, unknown>,
  attachmentIds: Set<string> | undefined,
): void => {
  if (attachmentIds === undefined) return;
  if (
    tableName === "orchestration_v2_projection_threads" ||
    tableName === "orchestration_v2_projection_messages" ||
    tableName === "orchestration_v2_projection_turn_items"
  ) {
    collectAttachmentIdsFromValue(payload, attachmentIds, `${tableName} row`);
  }
};

const withPayloadChange = (row: Row, payload: Record<string, unknown>): Row => ({
  ...row,
  payload_json: JSON.stringify(payload),
});

const sanitizeV2Row = (
  targetDb: NodeSqlite.DatabaseSync,
  tableName: string,
  row: Row,
  context: string,
  attachmentIds?: Set<string>,
): Row => {
  const payload = parseOptionalJsonObject(row, "payload_json", context);
  if (payload === undefined) return row;
  let payloadChanged = false;
  const deletePayload = (key: string): void => {
    if (deletePayloadKey(payload, key)) payloadChanged = true;
  };
  const finish = (resultRow: Row): Row => {
    collectSanitizedPayloadAttachments(tableName, payload, attachmentIds);
    return resultRow;
  };
  switch (tableName) {
    case "orchestration_v2_projection_threads": {
      deletePayload("guestShare");
      deletePayload("limitRecovery");
      deletePayload("titleRegeneration");
      deletePayload("rollbackRequestId");
      deletePayload("rollbackFailure");
      deletePayload("rollbackUnrestored");
      if (
        typeof payload.handoff === "object" &&
        payload.handoff !== null &&
        !Array.isArray(payload.handoff) &&
        ((payload.handoff as Record<string, unknown>).state === "pending" ||
          (payload.handoff as Record<string, unknown>).state === "departing")
      ) {
        deletePayload("handoff");
      }
      if (
        typeof payload.lineage === "object" &&
        payload.lineage !== null &&
        !Array.isArray(payload.lineage) &&
        (payload.lineage as Record<string, unknown>).relationshipToParent === "subagent" &&
        typeof payload.forkedFrom === "object" &&
        payload.forkedFrom !== null &&
        !Array.isArray(payload.forkedFrom) &&
        (payload.forkedFrom as Record<string, unknown>).type === "node"
      ) {
        // A synthesized terminal state must not let startup recovery finalize an imported child task.
        payload.forkedFrom = null;
        payloadChanged = true;
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_runs": {
      deletePayload("delegatedCompletion");
      deletePayload("queueHeld");
      deletePayload("queuePosition");
      deletePayload("restartContinuationOfRunId");
      deletePayload("delegatedTaskId");
      const status = row.status ?? payload.status;
      if (typeof status === "string" && ACTIVE_RUN_STATUSES.has(status)) {
        if (typeof payload.status === "string" && payload.status !== "interrupted") {
          payload.status = "interrupted";
          payloadChanged = true;
        }
        return finish({
          ...row,
          status: "interrupted",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_run_attempts": {
      const status = row.status ?? payload.status;
      if (typeof status === "string" && (status === "pending" || status === "running")) {
        if (typeof payload.status === "string" && payload.status !== "interrupted") {
          payload.status = "interrupted";
          payloadChanged = true;
        }
        return finish({
          ...row,
          status: "interrupted",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_nodes": {
      const status = row.status ?? payload.status;
      if (typeof status === "string" && ACTIVE_NODE_STATUSES.has(status)) {
        if (typeof payload.status === "string" && payload.status !== "interrupted") {
          payload.status = "interrupted";
          payloadChanged = true;
        }
        return finish({
          ...row,
          status: "interrupted",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_turn_items": {
      const itemType = typeof payload.type === "string" ? payload.type : row.type;
      if (typeof itemType === "string" && turnItemRequiresStreaming(itemType)) {
        if (payload.streaming !== false) {
          payload.streaming = false;
          payloadChanged = true;
        }
      } else {
        deletePayload("streaming");
      }
      if (payload.secretStatus === "pending") {
        payload.secretStatus = "cancelled";
        payloadChanged = true;
      }
      const status = row.status ?? payload.status;
      if (typeof status === "string" && ACTIVE_TURN_ITEM_STATUSES.has(status)) {
        if (typeof payload.status === "string" && payload.status !== "interrupted") {
          payload.status = "interrupted";
          payloadChanged = true;
        }
        return finish({
          ...row,
          status: "interrupted",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_messages": {
      if (payload.streaming === true) {
        payload.streaming = false;
        payloadChanged = true;
      }
      deletePayload("delegatedCompletion");
      const streaming = row.streaming;
      const rowChanged = streaming === 1 || streaming === 1n || streaming === true;
      if (rowChanged) {
        return finish({
          ...row,
          streaming: 0,
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_provider_sessions": {
      const status = row.status ?? payload.status;
      if (typeof status === "string" && ACTIVE_PROVIDER_SESSION_STATUSES.has(status)) {
        if (typeof payload.status === "string" && payload.status !== "stopped") {
          payload.status = "stopped";
          payloadChanged = true;
        }
        deletePayload("startupPhase");
        deletePayload("startupPhaseThreadId");
        return finish({
          ...row,
          status: "stopped",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      deletePayload("startupPhase");
      deletePayload("startupPhaseThreadId");
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_provider_threads": {
      deletePayload("pendingBackgroundTasks");
      deletePayload("rollbackKeptBackgroundWork");
      const status = row.status ?? payload.status;
      if (status === "active") {
        if (typeof payload.status === "string" && payload.status !== "idle") {
          payload.status = "idle";
          payloadChanged = true;
        }
        return finish({
          ...row,
          status: "idle",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_provider_turns": {
      const status = row.status ?? payload.status;
      if (status === "pending" || status === "running") {
        if (typeof payload.status === "string" && payload.status !== "interrupted") {
          payload.status = "interrupted";
          payloadChanged = true;
        }
        return finish({
          ...row,
          status: "interrupted",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_runtime_requests": {
      const status = row.status ?? payload.status;
      if (status === "pending") {
        if (typeof payload.status === "string" && payload.status !== "cancelled") {
          payload.status = "cancelled";
          payloadChanged = true;
        }
        return finish({
          ...row,
          status: "cancelled",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_context_handoffs": {
      if (payload.status === "pending") {
        payload.status = "failed";
        payloadChanged = true;
      }
      if (
        typeof payload.delivery === "object" &&
        payload.delivery !== null &&
        !Array.isArray(payload.delivery) &&
        (payload.delivery as Record<string, unknown>).status === "pending"
      ) {
        deletePayload("delivery");
      }
      const status = row.status ?? payload.status;
      if (status === "pending") {
        return finish({
          ...row,
          status: "failed",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_context_transfers": {
      if (payload.status === "pending") {
        payload.status = "failed";
        payloadChanged = true;
      }
      const status = row.status ?? payload.status;
      if (status === "pending") {
        return finish({
          ...row,
          status: "failed",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    case "orchestration_v2_projection_subagents": {
      deletePayload("completionDelivery");
      const status = row.status ?? payload.status;
      if (typeof status === "string" && ACTIVE_SUBAGENT_STATUSES.has(status)) {
        if (typeof payload.status === "string" && payload.status !== "interrupted") {
          payload.status = "interrupted";
          payloadChanged = true;
        }
        return finish({
          ...row,
          status: "interrupted",
          ...(payloadChanged ? { payload_json: JSON.stringify(payload) } : {}),
          ...(hasColumn(
            targetDb,
            "orchestration_v2_projection_subagents",
            "completion_delivery_state",
          )
            ? { completion_delivery_state: null }
            : {}),
        });
      }
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
    }
    default:
      return finish(payloadChanged ? withPayloadChange(row, payload) : row);
  }
};

const rewritePromptSequences = (
  value: unknown,
  sequenceMap: ReadonlyMap<number, number>,
  context: string,
): { readonly value: unknown; readonly changed: boolean } => {
  let changed = false;
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      let arrayChanged = false;
      const next = node.map((item) => {
        const result = visit(item);
        if (result !== item) arrayChanged = true;
        return result;
      });
      if (arrayChanged) changed = true;
      return arrayChanged ? next : node;
    }
    if (typeof node !== "object" || node === null) return node;
    const record = node as Record<string, unknown>;
    let objectChanged = false;
    const next: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      if (key === "promptSequence") {
        if (entry === null || entry === undefined) {
          next[key] = entry;
          continue;
        }
        const sourceSequence = toInteger(entry, `${context} promptSequence`);
        const mapped = sequenceMap.get(sourceSequence);
        if (mapped === undefined) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `${context} references missing source event sequence ${sourceSequence}.`,
          });
        }
        next[key] = mapped;
        objectChanged = true;
        changed = true;
        continue;
      }
      const child = visit(entry);
      next[key] = child;
      if (child !== entry) objectChanged = true;
    }
    return objectChanged ? next : node;
  };
  return { value: visit(value), changed };
};

const collectAttachmentId = (value: string, ids: Set<string>, context: string): void => {
  if (!ATTACHMENT_ID_PATTERN.test(value)) {
    throw new T3ImportIncrementalAttachmentError({
      reason: `${context} references an unsafe attachment id: ${value}`,
    });
  }
  ids.add(value);
};

const collectAttachmentIdsFromValue = (value: unknown, ids: Set<string>, context: string): void => {
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    if (Array.isArray(record.attachments)) {
      for (const attachment of record.attachments) {
        if (typeof attachment !== "object" || attachment === null) continue;
        const id = (attachment as Record<string, unknown>).id;
        if (typeof id === "string") collectAttachmentId(id, ids, context);
      }
    }
    if (typeof record.attachmentId === "string") {
      collectAttachmentId(record.attachmentId, ids, context);
    }
    if (
      typeof record.attachmentsByQuestionId === "object" &&
      record.attachmentsByQuestionId !== null &&
      !Array.isArray(record.attachmentsByQuestionId)
    ) {
      for (const attachments of Object.values(
        record.attachmentsByQuestionId as Record<string, unknown>,
      )) {
        if (!Array.isArray(attachments)) continue;
        for (const attachment of attachments) {
          if (typeof attachment !== "object" || attachment === null) continue;
          const id = (attachment as Record<string, unknown>).id;
          if (typeof id === "string") collectAttachmentId(id, ids, context);
        }
      }
    }
    if (
      typeof record.toolName === "string" &&
      record.toolName.includes("preview_recording_stop") &&
      typeof record.output === "object" &&
      record.output !== null &&
      !Array.isArray(record.output)
    ) {
      const id = (record.output as Record<string, unknown>).id;
      if (typeof id === "string") collectAttachmentId(id, ids, context);
    }
    for (const [key, child] of Object.entries(record)) {
      if (key === "attachments" || key === "attachmentsByQuestionId" || key === "attachmentId") {
        continue;
      }
      visit(child);
    }
  };
  visit(value);
};

const extractAttachmentIdsFromRow = (tableName: string, row: Row, ids: Set<string>): void => {
  const context = `${tableName} row`;
  if (tableName === "projection_thread_messages") {
    const attachments = row.attachments_json;
    if (typeof attachments === "string" && attachments.trim() !== "") {
      const parsed = parseJsonValue(attachments, `${context} attachments_json`);
      collectAttachmentIdsFromValue({ attachments: parsed }, ids, context);
    }
    const contextJson = row.context_json;
    if (typeof contextJson === "string" && contextJson.trim() !== "") {
      collectAttachmentIdsFromValue(
        parseJsonValue(contextJson, `${context} context_json`),
        ids,
        context,
      );
    }
    return;
  }
  if (
    tableName === "orchestration_v2_projection_messages" ||
    tableName === "orchestration_v2_projection_turn_items" ||
    tableName === "orchestration_v2_projection_threads" ||
    tableName === "orchestration_events" ||
    tableName === "orchestration_v2_events"
  ) {
    const payload = row.payload_json;
    if (typeof payload === "string" && payload.trim() !== "") {
      collectAttachmentIdsFromValue(
        parseJsonValue(payload, `${context} payload_json`),
        ids,
        context,
      );
    }
  }
};

interface IncrementalPlan {
  readonly importedThreadIds: ReadonlyArray<string>;
  readonly skippedThreadIds: ReadonlyArray<string>;
  readonly importedProjectIds: ReadonlyArray<string>;
  readonly reusedProjectIds: ReadonlyArray<string>;
  readonly attachmentIds: ReadonlyArray<string>;
  readonly maxImportedSequence: number;
  readonly maxImportedV2Sequence: number;
  readonly summary: T3IncrementalImportSummary;
}

interface IncrementalPlanSink {
  emit(tableName: string, plannedRow: Row, originalRow: Row): void;
}

const rowKey = (row: Row, columns: ReadonlyArray<ColumnInfo>): string =>
  JSON.stringify(columns.map((column) => row[column.name] ?? null));

const normalizeSqlValue = (value: unknown): SqlValue => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === undefined) return null;
  return String(value);
};

const fallbackColumnValue = (tableName: string, column: ColumnInfo, row: Row): SqlValue => {
  const name = column.name;
  if (name.endsWith("_json")) {
    if (name === "tracked_folders_json" || name === "scripts_json" || name === "attachments_json") {
      return "[]";
    }
    return "{}";
  }
  if (name === "title") return String(row.project_id ?? row.thread_id ?? row.message_id ?? "");
  if (name === "workspace_root") return "";
  if (
    name.endsWith("_at") ||
    name === "occurred_at" ||
    name === "accepted_at" ||
    name === "captured_at" ||
    name === "requested_at"
  ) {
    return "1970-01-01T00:00:00.000Z";
  }
  if (name === "runtime_mode") return "full-access";
  if (name === "interaction_mode") return "default";
  if (name === "default_provider" || name === "provider") return "codex";
  if (name === "role") return "assistant";
  if (name === "streaming" || name === "is_streaming") return 0;
  if (column.type.toUpperCase().includes("INT")) return 0;
  if (column.type.toUpperCase().includes("REAL")) return 0;
  if (column.type.toUpperCase().includes("BLOB")) return new Uint8Array();
  void tableName;
  return "";
};

interface CachedInsertPlan {
  readonly entries: ReadonlyArray<{
    readonly column: ColumnInfo;
    readonly slot: number;
  }>;
  readonly statement: NodeSqlite.StatementSync;
  readonly params: Array<SqlValue>;
}

const insertPlanCache = new WeakMap<
  NodeSqlite.DatabaseSync,
  Map<string, Map<bigint, CachedInsertPlan>>
>();

const getInsertMask = (info: ReadonlyArray<ColumnInfo>, row: Row): bigint => {
  let mask = 0n;
  for (let index = 0; index < info.length; index += 1) {
    const column = info[index]!;
    if (hasOwn(row, column.name) && row[column.name] !== undefined) {
      mask |= 1n << BigInt(index);
    } else if (column.notnull === 1 && column.dfltValue === null && column.pk === 0) {
      mask |= 1n << BigInt(index);
    }
  }
  return mask;
};

const createInsertPlan = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  info: ReadonlyArray<ColumnInfo>,
  mask: bigint,
): CachedInsertPlan => {
  const entries: Array<{ readonly column: ColumnInfo; readonly slot: number }> = [];
  const columnNames: Array<string> = [];
  for (let index = 0; index < info.length; index += 1) {
    if ((mask & (1n << BigInt(index))) === 0n) continue;
    entries.push({ column: info[index]!, slot: entries.length });
    columnNames.push(info[index]!.name);
  }
  const sql = `INSERT INTO ${quoteIdentifier(tableName)} (${columnNames.map(quoteIdentifier).join(", ")}) VALUES (${columnNames.map(() => "?").join(", ")})`;
  return {
    entries,
    statement: database.prepare(sql),
    params: new Array<SqlValue>(entries.length),
  };
};

const getInsertPlan = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  info: ReadonlyArray<ColumnInfo>,
  mask: bigint,
): CachedInsertPlan => {
  let byTable = insertPlanCache.get(database);
  if (byTable === undefined) {
    byTable = new Map();
    insertPlanCache.set(database, byTable);
  }
  let byMask = byTable.get(tableName);
  if (byMask === undefined) {
    byMask = new Map();
    byTable.set(tableName, byMask);
  }
  let plan = byMask.get(mask);
  if (plan === undefined) {
    plan = createInsertPlan(database, tableName, info, mask);
    byMask.set(mask, plan);
  }
  return plan;
};

const insertRow = (database: NodeSqlite.DatabaseSync, tableName: string, row: Row): void => {
  const info = readTableInfo(database, tableName);
  const mask = getInsertMask(info, row);
  const plan = getInsertPlan(database, tableName, info, mask);
  for (const entry of plan.entries) {
    const column = entry.column;
    const value = row[column.name];
    plan.params[entry.slot] =
      hasOwn(row, column.name) && value !== undefined
        ? normalizeSqlValue(value)
        : fallbackColumnValue(tableName, column, row);
  }
  plan.statement.run(...plan.params);
};

const findFirstSelectedRow = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  columnName: string,
  values: ReadonlyArray<string>,
  extraWhere?: string,
): Row | undefined => {
  for (const row of iterateSelectedRows(database, tableName, columnName, values, extraWhere)) {
    return row;
  }
  return undefined;
};

const verifyPlanPreconditions = (
  targetDb: NodeSqlite.DatabaseSync,
  importedThreadIds: ReadonlyArray<string>,
  importedProjectIds: ReadonlyArray<string>,
): void => {
  for (const tableName of THREAD_SCOPED_TABLES) {
    if (!tableExists(targetDb, tableName) || !hasColumn(targetDb, tableName, "thread_id")) continue;
    const row = findFirstSelectedRow(targetDb, tableName, "thread_id", importedThreadIds);
    if (row !== undefined) {
      const info = readTableInfo(targetDb, tableName);
      const pkColumns = info.filter((column) => column.pk > 0);
      throw new T3ImportIncrementalCollisionError({
        table: tableName,
        key: pkColumns.length > 0 ? rowKey(row, pkColumns) : `thread_id=${String(row.thread_id)}`,
      });
    }
  }
  if (tableExists(targetDb, "orchestration_v2_projection_context_transfers")) {
    const collision =
      findFirstSelectedRow(
        targetDb,
        "orchestration_v2_projection_context_transfers",
        "source_thread_id",
        importedThreadIds,
      ) ??
      findFirstSelectedRow(
        targetDb,
        "orchestration_v2_projection_context_transfers",
        "target_thread_id",
        importedThreadIds,
      );
    if (collision !== undefined) {
      throw new T3ImportIncrementalCollisionError({
        table: "orchestration_v2_projection_context_transfers",
        key: String(collision.context_transfer_id ?? "existing transfer"),
      });
    }
  }
  if (tableExists(targetDb, "orchestration_events")) {
    const collision =
      findFirstSelectedRow(
        targetDb,
        "orchestration_events",
        "stream_id",
        importedThreadIds,
        "aggregate_kind = 'thread'",
      ) ??
      findFirstSelectedRow(
        targetDb,
        "orchestration_events",
        "stream_id",
        importedProjectIds,
        "aggregate_kind = 'project'",
      );
    if (collision !== undefined) {
      throw new T3ImportIncrementalCollisionError({
        table: "orchestration_events",
        key: `stream ${String(collision.stream_id)}`,
      });
    }
  }
};

interface UniqueConstraintState {
  readonly columns: ReadonlyArray<string>;
  readonly singleColumn: string | undefined;
  readonly columnsLabel: string;
  readonly isPrimaryKey: boolean;
  readonly statement: NodeSqlite.StatementSync;
  readonly seen: Set<string>;
}

interface TableRowValidationState {
  readonly uniqueConstraints: ReadonlyArray<UniqueConstraintState>;
}

const compactKeyPart = (value: SqlValue): string => {
  if (typeof value === "string") return `s${value.length}:${value}`;
  if (typeof value === "number") return `n${String(value)};`;
  if (typeof value === "bigint") return `i${String(value)};`;
  if (value instanceof Uint8Array) return `u${value.byteLength}:${Array.from(value).join(",")};`;
  return "null;";
};

const createTableRowValidationState = (
  targetDb: NodeSqlite.DatabaseSync,
  tableName: string,
): TableRowValidationState => {
  if (!tableExists(targetDb, tableName)) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: `The Chaos database is missing table ${tableName}.`,
    });
  }
  const info = readTableInfo(targetDb, tableName);
  const pkColumns = info.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk);
  const pkNames = pkColumns.map((column) => column.name);
  const uniqueSets: Array<ReadonlyArray<string>> = [];
  const seenUniqueSets = new Set<string>();
  const addUniqueSet = (columns: ReadonlyArray<string>) => {
    const key = columns.join("\u0000");
    if (seenUniqueSets.has(key)) return;
    seenUniqueSets.add(key);
    uniqueSets.push(columns);
  };
  if (pkNames.length > 0) addUniqueSet(pkNames);
  for (const columns of UNIQUE_CONSTRAINTS[tableName] ?? []) addUniqueSet(columns);
  const uniqueConstraints: Array<UniqueConstraintState> = [];
  for (const columns of uniqueSets) {
    if (!columns.every((column) => hasColumn(targetDb, tableName, column))) continue;
    const isPrimaryKey =
      pkNames.length === columns.length &&
      columns.every((column, index) => column === pkNames[index]);
    const where = columns.map((column) => `${quoteIdentifier(column)} = ?`).join(" AND ");
    uniqueConstraints.push({
      columns,
      singleColumn: columns.length === 1 ? columns[0] : undefined,
      columnsLabel: columns.join(", "),
      isPrimaryKey,
      statement: targetDb.prepare(
        `SELECT 1 AS found FROM ${quoteIdentifier(tableName)} WHERE ${where} LIMIT 1`,
      ),
      seen: new Set(),
    });
  }
  return { uniqueConstraints };
};

const createPlanRowValidator = (targetDb: NodeSqlite.DatabaseSync) => {
  const states = new Map<string, TableRowValidationState>();
  return (tableName: string, row: Row): void => {
    let state = states.get(tableName);
    if (state === undefined) {
      state = createTableRowValidationState(targetDb, tableName);
      states.set(tableName, state);
    }
    for (const constraint of state.uniqueConstraints) {
      const labels = constraint.columnsLabel;
      const singleColumn = constraint.singleColumn;
      if (singleColumn !== undefined) {
        const value = row[singleColumn];
        if (value === undefined) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `${tableName} row is missing a key column (${labels}).`,
          });
        }
        if (value === null) {
          if (constraint.isPrimaryKey) {
            throw new T3ImportIncrementalUnsupportedError({
              reason: `${tableName} row has a null primary key (${labels}).`,
            });
          }
          continue;
        }
        const normalized = normalizeSqlValue(value);
        const key = compactKeyPart(normalized);
        if (constraint.seen.has(key)) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `The T3 Code snapshot contains duplicate ${tableName} key (${labels}).`,
          });
        }
        constraint.seen.add(key);
        const existing = constraint.statement.get(
          normalized as string | number | bigint | Uint8Array,
        );
        if (existing !== undefined) {
          throw new T3ImportIncrementalCollisionError({
            table: tableName,
            key: `${labels}=${String(value)}`,
          });
        }
        continue;
      }
      const columns = constraint.columns;
      const values: unknown[] = [];
      let missing = false;
      let hasNull = false;
      for (const column of columns) {
        const value = row[column];
        if (value === undefined) missing = true;
        if (value === null) hasNull = true;
        values.push(value);
      }
      if (missing) {
        throw new T3ImportIncrementalUnsupportedError({
          reason: `${tableName} row is missing a key column (${labels}).`,
        });
      }
      if (hasNull) {
        if (constraint.isPrimaryKey) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `${tableName} row has a null primary key (${labels}).`,
          });
        }
        continue;
      }
      const normalized: SqlValue[] = [];
      let key = "";
      for (const value of values) {
        const sqlValue = normalizeSqlValue(value);
        normalized.push(sqlValue);
        key += compactKeyPart(sqlValue);
      }
      if (constraint.seen.has(key)) {
        throw new T3ImportIncrementalUnsupportedError({
          reason: `The T3 Code snapshot contains duplicate ${tableName} key (${labels}).`,
        });
      }
      constraint.seen.add(key);
      const params = normalized.filter((value): value is Exclude<SqlValue, null> => value !== null);
      const existing = constraint.statement.get(...params);
      if (existing !== undefined) {
        throw new T3ImportIncrementalCollisionError({
          table: tableName,
          key: `${labels}=${values.map((value) => String(value)).join(",")}`,
        });
      }
    }
  };
};

const parseThreadProjectId = (row: Row, isV2: boolean, context: string): string => {
  const payload =
    isV2 && row.payload_json !== undefined && row.payload_json !== null
      ? parseJsonObject(row.payload_json, `${context} payload_json`)
      : undefined;
  if (payload !== undefined) {
    if (typeof payload.id === "string" && payload.id !== row.thread_id) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: `${context} payload id does not match thread_id.`,
      });
    }
    if (
      typeof row.project_id === "string" &&
      typeof payload.projectId === "string" &&
      row.project_id !== payload.projectId
    ) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: `${context} payload projectId does not match project_id.`,
      });
    }
  }
  const direct = typeof row.project_id === "string" ? row.project_id : undefined;
  const fromPayload =
    payload !== undefined && typeof payload.projectId === "string" ? payload.projectId : undefined;
  const projectId = direct ?? fromPayload;
  if (projectId === undefined || projectId.trim() === "") {
    throw new T3ImportIncrementalUnsupportedError({
      reason: `${context} has no project_id.`,
    });
  }
  return projectId;
};

const buildIncrementalPlan = (
  sourceDb: NodeSqlite.DatabaseSync,
  targetDb: NodeSqlite.DatabaseSync,
  sink: IncrementalPlanSink,
  validateTarget = true,
): IncrementalPlan => {
  assertSourceShape(sourceDb);
  assertTargetShape(targetDb);

  const sourceThreadIds = readThreadIds(sourceDb, "T3 Code");
  const targetThreadIds = readThreadIds(targetDb, "Chaos");
  const skippedThreadIds = [...sourceThreadIds].filter((id) => targetThreadIds.has(id)).sort();
  const importedThreadIds = [...sourceThreadIds].filter((id) => !targetThreadIds.has(id)).sort();
  const importedThreadSet = new Set(importedThreadIds);

  const sourceV2ThreadRows = selectIn(
    sourceDb,
    "orchestration_v2_projection_threads",
    "thread_id",
    importedThreadIds,
  );
  const sourceV1ThreadRows = selectIn(
    sourceDb,
    "projection_threads",
    "thread_id",
    importedThreadIds,
  );
  const sourceV2ThreadById = new Map(
    sourceV2ThreadRows.map((row) => [String(row.thread_id), row] as const),
  );
  const sourceV1ThreadById = new Map(
    sourceV1ThreadRows.map((row) => [String(row.thread_id), row] as const),
  );
  for (const threadId of importedThreadIds) {
    if (!sourceV2ThreadById.has(threadId) && !sourceV1ThreadById.has(threadId)) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: `Thread ${threadId} is listed in the source projections without a row.`,
      });
    }
  }

  const neededProjectIds = new Set<string>();
  for (const threadId of importedThreadIds) {
    const v2 = sourceV2ThreadById.get(threadId);
    if (v2 !== undefined) {
      neededProjectIds.add(parseThreadProjectId(v2, true, `Thread ${threadId}`));
    }
    const v1 = sourceV1ThreadById.get(threadId);
    if (v1 !== undefined) {
      neededProjectIds.add(parseThreadProjectId(v1, false, `Thread ${threadId} legacy row`));
    }
  }
  const targetProjectIds = readProjectIds(targetDb);
  const importedProjectIds = [...neededProjectIds].filter((id) => !targetProjectIds.has(id)).sort();
  const reusedProjectIds = [...neededProjectIds].filter((id) => targetProjectIds.has(id)).sort();

  if (validateTarget) {
    verifyPlanPreconditions(targetDb, importedThreadIds, importedProjectIds);
  }

  const attachmentIds = new Set<string>();
  const validateRow = validateTarget ? createPlanRowValidator(targetDb) : undefined;
  const emitRow = (tableName: string, plannedRow: Row, originalRow: Row): void => {
    validateRow?.(tableName, plannedRow);
    sink.emit(tableName, plannedRow, originalRow);
  };

  for (const projectId of importedProjectIds) {
    const rows = selectIn(sourceDb, "projection_projects", "project_id", [projectId]);
    const row = rows[0];
    if (row === undefined) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: `Thread references missing project ${projectId}, which is absent from both databases.`,
      });
    }
    emitRow("projection_projects", { ...row }, row);
  }

  for (const threadId of importedThreadIds) {
    const row = sourceV2ThreadById.get(threadId);
    if (row === undefined) continue;
    emitRow(
      "orchestration_v2_projection_threads",
      sanitizeV2Row(
        targetDb,
        "orchestration_v2_projection_threads",
        row,
        `Thread ${threadId}`,
        attachmentIds,
      ),
      row,
    );
  }

  const childTables: ReadonlyArray<readonly [string, string]> = [
    ["orchestration_v2_projection_runs", "orchestration_v2_projection_runs"],
    ["orchestration_v2_projection_run_attempts", "orchestration_v2_projection_run_attempts"],
    ["orchestration_v2_projection_nodes", "orchestration_v2_projection_nodes"],
    ["orchestration_v2_projection_provider_turns", "orchestration_v2_projection_provider_turns"],
    [
      "orchestration_v2_projection_runtime_requests",
      "orchestration_v2_projection_runtime_requests",
    ],
    ["orchestration_v2_projection_messages", "orchestration_v2_projection_messages"],
    ["orchestration_v2_projection_plans", "orchestration_v2_projection_plans"],
    ["orchestration_v2_projection_turn_items", "orchestration_v2_projection_turn_items"],
    [
      "orchestration_v2_projection_checkpoint_scopes",
      "orchestration_v2_projection_checkpoint_scopes",
    ],
    ["orchestration_v2_projection_checkpoints", "orchestration_v2_projection_checkpoints"],
    [
      "orchestration_v2_projection_context_handoffs",
      "orchestration_v2_projection_context_handoffs",
    ],
    ["orchestration_v2_projection_subagents", "orchestration_v2_projection_subagents"],
  ];
  const providerRefTables = new Set([
    "orchestration_v2_projection_runs",
    "orchestration_v2_projection_run_attempts",
    "orchestration_v2_projection_provider_turns",
    "orchestration_v2_projection_turn_items",
    "orchestration_v2_projection_subagents",
    "orchestration_v2_projection_nodes",
  ]);

  const providerSessionRows = selectIn(
    sourceDb,
    "orchestration_v2_projection_provider_sessions",
    "thread_id",
    importedThreadIds,
  );
  const providerThreadRows = selectIn(
    sourceDb,
    "orchestration_v2_projection_provider_threads",
    "thread_id",
    importedThreadIds,
  );
  const bindingRows = selectIn(
    sourceDb,
    "orchestration_v2_projection_provider_session_bindings",
    "thread_id",
    importedThreadIds,
  );
  const referencedProviderSessionIds = new Set<string>();
  const referencedProviderThreadIds = new Set<string>();
  const collectColumn = (rows: ReadonlyArray<Row>, column: string, target: Set<string>): void => {
    for (const row of rows) {
      const value = row[column];
      if (typeof value === "string" && value.length > 0) target.add(value);
    }
  };
  collectColumn(providerSessionRows, "provider_session_id", referencedProviderSessionIds);
  collectColumn(providerThreadRows, "provider_session_id", referencedProviderSessionIds);
  collectColumn(bindingRows, "provider_session_id", referencedProviderSessionIds);
  collectColumn(providerThreadRows, "provider_thread_id", referencedProviderThreadIds);

  for (const [tableName, sanitizeTable] of childTables) {
    for (const row of iterateSelectedRows(sourceDb, tableName, "thread_id", importedThreadIds)) {
      if (providerRefTables.has(tableName)) {
        const providerThreadId = row.provider_thread_id;
        if (typeof providerThreadId === "string" && providerThreadId.length > 0) {
          referencedProviderThreadIds.add(providerThreadId);
        }
      }
      if (tableName === "orchestration_v2_projection_subagents") {
        const childThreadId = row.child_thread_id;
        if (
          typeof childThreadId === "string" &&
          childThreadId.length > 0 &&
          !targetThreadIds.has(childThreadId) &&
          !importedThreadSet.has(childThreadId)
        ) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `Subagent ${String(row.subagent_id)} references missing child thread ${childThreadId}.`,
          });
        }
      }
      emitRow(
        tableName,
        sanitizeV2Row(targetDb, sanitizeTable, row, `${tableName} row`, attachmentIds),
        row,
      );
    }
  }

  const knownSessionIds = new Set(
    providerSessionRows.map((row) => String(row.provider_session_id)),
  );
  const knownThreadIds = new Set(providerThreadRows.map((row) => String(row.provider_thread_id)));
  const extraSessionIds = [...referencedProviderSessionIds].filter(
    (id) => !knownSessionIds.has(id),
  );
  if (extraSessionIds.length > 0) {
    const extraRows = selectIn(
      sourceDb,
      "orchestration_v2_projection_provider_sessions",
      "provider_session_id",
      extraSessionIds,
    );
    for (const row of extraRows) providerSessionRows.push(row);
  }
  const extraProviderThreadIds = [...referencedProviderThreadIds].filter(
    (id) => !knownThreadIds.has(id),
  );
  if (extraProviderThreadIds.length > 0) {
    const extraRows = selectIn(
      sourceDb,
      "orchestration_v2_projection_provider_threads",
      "provider_thread_id",
      extraProviderThreadIds,
    );
    for (const row of extraRows) providerThreadRows.push(row);
  }
  for (const tableName of [
    "orchestration_v2_projection_provider_sessions",
    "orchestration_v2_projection_provider_threads",
  ]) {
    if (!tableExists(sourceDb, tableName)) continue;
    if (!tableExists(targetDb, tableName)) {
      const rows = tableName.includes("sessions") ? providerSessionRows : providerThreadRows;
      if (rows.length > 0) {
        throw new T3ImportIncrementalUnsupportedError({
          reason: `The Chaos database is missing table ${tableName}.`,
        });
      }
    }
  }

  if (tableExists(targetDb, "orchestration_v2_projection_provider_sessions")) {
    const lookup = targetDb.prepare(
      "SELECT * FROM orchestration_v2_projection_provider_sessions WHERE provider_session_id = ?",
    );
    for (const row of providerSessionRows) {
      const sanitized = sanitizeV2Row(
        targetDb,
        "orchestration_v2_projection_provider_sessions",
        row,
        "Provider session",
        attachmentIds,
      );
      const id = sanitized.provider_session_id;
      if (typeof id !== "string") {
        throw new T3ImportIncrementalUnsupportedError({
          reason: "Provider session row has no provider_session_id.",
        });
      }
      const existing = lookup.get(id) as Row | undefined;
      if (existing === undefined) {
        emitRow("orchestration_v2_projection_provider_sessions", sanitized, row);
        continue;
      }
      const sourceProvider = sanitized.provider;
      const targetProvider = existing.provider;
      if (
        sourceProvider !== undefined &&
        targetProvider !== undefined &&
        sourceProvider !== targetProvider
      ) {
        throw new T3ImportIncrementalCollisionError({
          table: "orchestration_v2_projection_provider_sessions",
          key: `provider_session_id=${id}`,
        });
      }
      for (const column of ["driver", "provider_instance_id"] as const) {
        const sourceValue = sanitized[column];
        const targetValue = existing[column];
        if (
          sourceValue !== undefined &&
          sourceValue !== null &&
          targetValue !== undefined &&
          targetValue !== null &&
          sourceValue !== targetValue
        ) {
          throw new T3ImportIncrementalCollisionError({
            table: "orchestration_v2_projection_provider_sessions",
            key: `provider_session_id=${id}`,
          });
        }
      }
    }
  }

  if (tableExists(sourceDb, "orchestration_v2_projection_provider_threads")) {
    for (const row of providerThreadRows) {
      emitRow(
        "orchestration_v2_projection_provider_threads",
        sanitizeV2Row(
          targetDb,
          "orchestration_v2_projection_provider_threads",
          row,
          "Provider thread",
          attachmentIds,
        ),
        row,
      );
    }
  }

  if (tableExists(targetDb, "orchestration_v2_projection_provider_session_bindings")) {
    const lookup = targetDb.prepare(
      "SELECT 1 AS found FROM orchestration_v2_projection_provider_session_bindings WHERE provider_session_id = ? AND thread_id = ?",
    );
    for (const row of bindingRows) {
      const sessionId = row.provider_session_id;
      const threadId = row.thread_id;
      if (typeof sessionId !== "string" || typeof threadId !== "string") {
        throw new T3ImportIncrementalUnsupportedError({
          reason: "Provider session binding row is missing its key columns.",
        });
      }
      const existing = lookup.get(sessionId, threadId);
      if (existing === undefined) {
        emitRow("orchestration_v2_projection_provider_session_bindings", { ...row }, row);
      }
    }
  } else if (bindingRows.length > 0) {
    throw new T3ImportIncrementalUnsupportedError({
      reason:
        "The Chaos database is missing table orchestration_v2_projection_provider_session_bindings.",
    });
  }

  if (tableExists(sourceDb, "orchestration_v2_projection_context_transfers")) {
    const seenTransferIds = new Set<string>();
    const availableThreadIds = new Set<string>();
    for (const id of targetThreadIds) availableThreadIds.add(id);
    for (const id of importedThreadSet) availableThreadIds.add(id);
    const consumeContextTransfer = (row: Row): void => {
      const transferId = row.context_transfer_id;
      if (typeof transferId === "string") {
        if (seenTransferIds.has(transferId)) return;
        seenTransferIds.add(transferId);
      }
      for (const column of ["source_thread_id", "target_thread_id"] as const) {
        const threadId = row[column];
        if (typeof threadId !== "string" || !availableThreadIds.has(threadId)) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `Context transfer ${String(transferId)} references a thread outside the import set.`,
          });
        }
      }
      emitRow(
        "orchestration_v2_projection_context_transfers",
        sanitizeV2Row(
          targetDb,
          "orchestration_v2_projection_context_transfers",
          row,
          `Context transfer ${String(transferId)}`,
          attachmentIds,
        ),
        row,
      );
    };
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_v2_projection_context_transfers",
      "source_thread_id",
      importedThreadIds,
    )) {
      consumeContextTransfer(row);
    }
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_v2_projection_context_transfers",
      "target_thread_id",
      importedThreadIds,
    )) {
      consumeContextTransfer(row);
    }
  }

  for (const row of iterateSelectedRows(
    sourceDb,
    "orchestration_v2_turn_item_positions",
    "thread_id",
    importedThreadIds,
  )) {
    emitRow("orchestration_v2_turn_item_positions", row, row);
  }

  const countTriggersPresent =
    hasTrigger(targetDb, "orchestration_v2_turn_item_counts_insert") &&
    hasTrigger(targetDb, "orchestration_v2_thread_item_counts_count_insert") &&
    hasTrigger(targetDb, "orchestration_v2_thread_item_counts_run_insert");
  if (!countTriggersPresent) {
    for (const tableName of [
      "orchestration_v2_projection_turn_item_counts",
      "orchestration_v2_projection_thread_item_counts",
    ] as const) {
      if (!tableExists(targetDb, tableName)) continue;
      for (const row of iterateSelectedRows(sourceDb, tableName, "thread_id", importedThreadIds)) {
        emitRow(tableName, row, row);
      }
    }
  }
  if (
    !hasTrigger(targetDb, "orchestration_v2_turn_item_ordinal_buckets_insert") &&
    tableExists(targetDb, "orchestration_v2_projection_turn_item_ordinal_buckets")
  ) {
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_v2_projection_turn_item_ordinal_buckets",
      "thread_id",
      importedThreadIds,
    )) {
      emitRow("orchestration_v2_projection_turn_item_ordinal_buckets", row, row);
    }
  }

  const legacyImportThreadIds = [...sourceV2ThreadById.keys()];
  for (const row of iterateSelectedRows(
    sourceDb,
    "orchestration_v2_legacy_imports",
    "thread_id",
    legacyImportThreadIds,
  )) {
    emitRow("orchestration_v2_legacy_imports", row, row);
  }

  for (const threadId of importedThreadIds) {
    const row = sourceV1ThreadById.get(threadId);
    if (row === undefined) continue;
    emitRow("projection_threads", { ...row }, row);
  }
  for (const tableName of [
    "projection_thread_messages",
    "projection_thread_sessions",
    "projection_thread_pull_requests",
  ] as const) {
    for (const row of iterateSelectedRows(sourceDb, tableName, "thread_id", importedThreadIds)) {
      if (tableName === "projection_thread_messages") {
        extractAttachmentIdsFromRow(tableName, row, attachmentIds);
      }
      emitRow(tableName, row, row);
    }
  }

  let eventsImported = 0;
  let maxImportedSequence = 0;
  const eventSequenceMap = new Map<number, number>();
  if (tableExists(sourceDb, "orchestration_events")) {
    for (const column of [
      "sequence",
      "event_id",
      "aggregate_kind",
      "stream_id",
      "stream_version",
      "event_type",
      "occurred_at",
      "payload_json",
      "metadata_json",
    ]) {
      if (!hasColumn(sourceDb, "orchestration_events", column)) {
        throw new T3ImportIncrementalUnsupportedError({
          reason: `The T3 Code orchestration_events table has no ${column} column.`,
        });
      }
    }
    const selectedSequences: number[] = [];
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_events",
      "stream_id",
      importedThreadIds,
      "aggregate_kind = 'thread'",
      undefined,
      "sequence",
    )) {
      selectedSequences.push(toInteger(row.sequence, "orchestration_events.sequence"));
    }
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_events",
      "stream_id",
      importedProjectIds,
      "aggregate_kind = 'project'",
      undefined,
      "sequence",
    )) {
      selectedSequences.push(toInteger(row.sequence, "orchestration_events.sequence"));
    }
    selectedSequences.sort((left, right) => left - right);
    let nextSequence = readTargetOrchestrationBase(targetDb) + 1;
    for (const sourceSequence of selectedSequences) {
      eventSequenceMap.set(sourceSequence, nextSequence);
      nextSequence += 1;
    }
    if (selectedSequences.length > 0) {
      maxImportedSequence = selectedSequences[selectedSequences.length - 1]!;
      maxImportedSequence = eventSequenceMap.get(maxImportedSequence)!;
    }

    const seenEventIds = new Set<string>();
    const seenStreamVersions = new Set<string>();
    const processEvents = (streamIds: ReadonlyArray<string>, aggregateKind: string): void => {
      for (const row of iterateSelectedRows(
        sourceDb,
        "orchestration_events",
        "stream_id",
        streamIds,
        `aggregate_kind = '${aggregateKind}'`,
      )) {
        const sourceSequence = toInteger(row.sequence, "orchestration_events.sequence");
        const eventId = row.event_id;
        if (typeof eventId !== "string" || eventId.length === 0) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: "orchestration_events row has no event_id.",
          });
        }
        if (seenEventIds.has(eventId)) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `The T3 Code snapshot contains duplicate event_id ${eventId}.`,
          });
        }
        seenEventIds.add(eventId);
        const declaredAggregateKind = row.aggregate_kind;
        const streamId = row.stream_id;
        if (
          (declaredAggregateKind !== "thread" && declaredAggregateKind !== "project") ||
          typeof streamId !== "string"
        ) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `orchestration_events row ${eventId} has an unsupported aggregate.`,
          });
        }
        const streamVersion = toInteger(row.stream_version, `Event ${eventId} stream_version`);
        const streamVersionKey = `${declaredAggregateKind}:${streamId}:${streamVersion}`;
        if (seenStreamVersions.has(streamVersionKey)) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `The T3 Code snapshot contains duplicate stream version ${streamVersionKey}.`,
          });
        }
        seenStreamVersions.add(streamVersionKey);
        const eventVersion =
          row.application_event_version === undefined
            ? 1
            : toInteger(
                row.application_event_version,
                `Event ${eventId} application_event_version`,
              );
        if (eventVersion !== 1 && eventVersion !== 2) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `Event ${eventId} uses unsupported application_event_version ${eventVersion}.`,
          });
        }
        const eventType = row.event_type;
        if (typeof eventType !== "string" || eventType.length === 0) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `Event ${eventId} has no event_type.`,
          });
        }
        if (eventVersion === 2) {
          if (
            (declaredAggregateKind === "thread" && !isKnownOrchestrationV2EventType(eventType)) ||
            (declaredAggregateKind === "project" && !PROJECT_EVENT_TYPES.has(eventType))
          ) {
            throw new T3ImportIncrementalUnsupportedError({
              reason: `Event ${eventId} uses unsupported event_type ${eventType}.`,
            });
          }
        }
        const newSequence = eventSequenceMap.get(sourceSequence);
        if (newSequence === undefined) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: `orchestration_events row ${eventId} is missing its sequence mapping.`,
          });
        }
        const payload = parseJsonValue(row.payload_json, `Event ${eventId} payload_json`);
        parseJsonObject(row.metadata_json, `Event ${eventId} metadata_json`);
        collectAttachmentIdsFromValue(payload, attachmentIds, "orchestration_events row");
        const rewritten = rewritePromptSequences(payload, eventSequenceMap, `Event ${eventId}`);
        emitRow(
          "orchestration_events",
          {
            ...row,
            sequence: newSequence,
            payload_json: rewritten.changed
              ? JSON.stringify(rewritten.value)
              : String(row.payload_json),
          },
          row,
        );
        eventsImported += 1;
      }
    };
    processEvents(importedThreadIds, "thread");
    processEvents(importedProjectIds, "project");
  }

  if (tableExists(sourceDb, "orchestration_command_receipts")) {
    const processReceipts = (
      aggregateIds: ReadonlyArray<string>,
      aggregateKind: "thread" | "project",
    ): void => {
      for (const row of iterateSelectedRows(
        sourceDb,
        "orchestration_command_receipts",
        "aggregate_id",
        aggregateIds,
        `aggregate_kind = '${aggregateKind}'`,
      )) {
        const resultSequence =
          row.result_sequence === undefined
            ? 0
            : toInteger(row.result_sequence, "orchestration_command_receipts.result_sequence");
        if (resultSequence < 0) {
          throw new T3ImportIncrementalUnsupportedError({
            reason: "A command receipt has a negative result_sequence.",
          });
        }
        const remapped = resultSequence === 0 ? 0 : (eventSequenceMap.get(resultSequence) ?? 0);
        emitRow("orchestration_command_receipts", { ...row, result_sequence: remapped }, row);
      }
    };
    processReceipts(importedThreadIds, "thread");
    processReceipts(importedProjectIds, "project");
  }

  let maxImportedV2Sequence = 0;
  const v2EventSequenceMap = new Map<number, number>();
  if (
    tableExists(sourceDb, "orchestration_v2_events") &&
    tableExists(targetDb, "orchestration_v2_events")
  ) {
    for (const column of [
      "sequence",
      "event_id",
      "thread_id",
      "event_type",
      "occurred_at",
      "payload_json",
    ]) {
      if (!hasColumn(sourceDb, "orchestration_v2_events", column)) {
        throw new T3ImportIncrementalUnsupportedError({
          reason: `The T3 Code orchestration_v2_events table has no ${column} column.`,
        });
      }
    }
    const selectedSequences: number[] = [];
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_v2_events",
      "thread_id",
      importedThreadIds,
      undefined,
      undefined,
      "sequence",
    )) {
      selectedSequences.push(toInteger(row.sequence, "orchestration_v2_events.sequence"));
    }
    selectedSequences.sort((left, right) => left - right);
    let nextV2Sequence = readTargetV2EventBase(targetDb) + 1;
    for (const sourceSequence of selectedSequences) {
      v2EventSequenceMap.set(sourceSequence, nextV2Sequence);
      nextV2Sequence += 1;
    }
    if (selectedSequences.length > 0) {
      maxImportedV2Sequence = v2EventSequenceMap.get(
        selectedSequences[selectedSequences.length - 1]!,
      )!;
    }
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_v2_events",
      "thread_id",
      importedThreadIds,
    )) {
      const sourceSequence = toInteger(row.sequence, "orchestration_v2_events.sequence");
      const eventId = row.event_id;
      if (typeof eventId !== "string" || eventId.length === 0) {
        throw new T3ImportIncrementalUnsupportedError({
          reason: "orchestration_v2_events row has no event_id.",
        });
      }
      const payload = parseJsonValue(row.payload_json, `V2 event ${eventId} payload_json`);
      collectAttachmentIdsFromValue(payload, attachmentIds, "orchestration_v2_events row");
      const rewritten = rewritePromptSequences(payload, v2EventSequenceMap, `V2 event ${eventId}`);
      const newSequence = v2EventSequenceMap.get(sourceSequence);
      if (newSequence === undefined) {
        throw new T3ImportIncrementalUnsupportedError({
          reason: `V2 event ${eventId} is missing its sequence mapping.`,
        });
      }
      emitRow(
        "orchestration_v2_events",
        {
          ...row,
          sequence: newSequence,
          payload_json: rewritten.changed
            ? JSON.stringify(rewritten.value)
            : String(row.payload_json),
        },
        row,
      );
    }
  }

  if (
    tableExists(sourceDb, "orchestration_v2_command_receipts") &&
    tableExists(targetDb, "orchestration_v2_command_receipts")
  ) {
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_v2_command_receipts",
      "thread_id",
      importedThreadIds,
    )) {
      const resultSequence =
        row.result_sequence === undefined
          ? 0
          : toInteger(row.result_sequence, "orchestration_v2_command_receipts.result_sequence");
      const mapped =
        resultSequence === 0
          ? 0
          : (v2EventSequenceMap.get(resultSequence) ?? eventSequenceMap.get(resultSequence) ?? 0);
      emitRow("orchestration_v2_command_receipts", { ...row, result_sequence: mapped }, row);
    }
  }

  if (
    tableExists(sourceDb, "orchestration_v2_projection_metadata") &&
    tableExists(targetDb, "orchestration_v2_projection_metadata")
  ) {
    const names = importedThreadIds.map((threadId) => `expired-output:${threadId}`);
    for (const row of iterateSelectedRows(
      sourceDb,
      "orchestration_v2_projection_metadata",
      "projection_name",
      names,
    )) {
      emitRow("orchestration_v2_projection_metadata", { ...row }, row);
    }
  }

  const summary: T3IncrementalImportSummary = {
    threadsImported: importedThreadIds.length,
    threadsSkipped: skippedThreadIds.length,
    projectsImported: importedProjectIds.length,
    projectsReused: reusedProjectIds.length,
    eventsImported,
    attachmentsCopied: 0,
  };
  return {
    importedThreadIds,
    skippedThreadIds,
    importedProjectIds,
    reusedProjectIds,
    attachmentIds: [...attachmentIds].sort(),
    maxImportedSequence,
    maxImportedV2Sequence,
    summary,
  };
};

const readSourceMigrationRows = (database: NodeSqlite.DatabaseSync): Row[] => {
  if (!tableExists(database, "effect_sql_migrations")) return [];
  if (
    !hasColumn(database, "effect_sql_migrations", "migration_id") ||
    !hasColumn(database, "effect_sql_migrations", "name")
  ) {
    return [];
  }
  return database
    .prepare("SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id")
    .all() as Row[];
};

const readSourceTokenTableNames = (database: NodeSqlite.DatabaseSync): string[] =>
  (
    database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND (name LIKE 'auth_%' OR name = 'peer_environment_links') ORDER BY name",
      )
      .all() as ReadonlyArray<{ readonly name?: unknown }>
  ).flatMap((row) => (typeof row.name === "string" ? [row.name] : []));

const createStagedDatabaseSink = (
  stagedDb: NodeSqlite.DatabaseSync,
  stagedColumns: ReadonlyMap<string, ReadonlyArray<string>>,
): IncrementalPlanSink => {
  const plans = new Map<
    string,
    {
      readonly columns: ReadonlyArray<string>;
      readonly fallbackPlans: Map<
        string,
        {
          readonly columns: ReadonlyArray<string>;
          readonly statement: NodeSqlite.StatementSync;
          readonly params: SqlValue[];
        }
      >;
      readonly params: SqlValue[];
      readonly statement: NodeSqlite.StatementSync;
    }
  >();
  const getPlan = (tableName: string) => {
    const existing = plans.get(tableName);
    if (existing !== undefined) return existing;
    const columns = stagedColumns.get(tableName);
    if (columns === undefined) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: `The T3 Code database is missing staged table ${tableName}.`,
      });
    }
    const sql = `INSERT INTO ${quoteIdentifier(tableName)} (${columns.map(quoteIdentifier).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
    const plan = {
      columns,
      fallbackPlans: new Map(),
      params: new Array<SqlValue>(columns.length),
      statement: stagedDb.prepare(sql),
    };
    plans.set(tableName, plan);
    return plan;
  };
  return {
    emit(tableName, _plannedRow, originalRow) {
      const plan = getPlan(tableName);
      let allPresent = true;
      for (let index = 0; index < plan.columns.length; index += 1) {
        const column = plan.columns[index]!;
        const value = originalRow[column];
        if (hasOwn(originalRow, column) && value !== undefined) {
          plan.params[index] = normalizeSqlValue(value);
        } else {
          allPresent = false;
          break;
        }
      }
      if (allPresent) {
        plan.statement.run(...plan.params);
        return;
      }
      const presentColumns = plan.columns.filter(
        (column) => hasOwn(originalRow, column) && originalRow[column] !== undefined,
      );
      if (presentColumns.length === 0) return;
      const key = presentColumns.join("\u0000");
      let fallback = plan.fallbackPlans.get(key);
      if (fallback === undefined) {
        fallback = {
          columns: presentColumns,
          statement: stagedDb.prepare(
            `INSERT INTO ${quoteIdentifier(tableName)} (${presentColumns.map(quoteIdentifier).join(", ")}) VALUES (${presentColumns.map(() => "?").join(", ")})`,
          ),
          params: new Array<SqlValue>(presentColumns.length),
        };
        plan.fallbackPlans.set(key, fallback);
      }
      for (let index = 0; index < presentColumns.length; index += 1) {
        fallback.params[index] = normalizeSqlValue(originalRow[presentColumns[index]!]);
      }
      fallback.statement.run(...fallback.params);
    },
  };
};

const stageIncrementalSelectiveSnapshot = (input: {
  readonly sourceDatabasePath: string;
  readonly targetDatabasePath: string;
  readonly stagedDatabasePath: string;
}): { readonly plan: IncrementalPlan; readonly strippedTokenTables: ReadonlyArray<string> } => {
  const sourceDb = new NodeSqlite.DatabaseSync(input.sourceDatabasePath, { readOnly: true });
  let targetDb: NodeSqlite.DatabaseSync | undefined;
  let stagedDb: NodeSqlite.DatabaseSync | undefined;
  let stagedTransaction = false;
  try {
    sourceDb.exec("PRAGMA busy_timeout = 10000;");
    sourceDb.exec("PRAGMA query_only = ON;");
    sourceDb.exec("BEGIN");
    targetDb = new NodeSqlite.DatabaseSync(input.targetDatabasePath, { readOnly: true });
    targetDb.exec("PRAGMA busy_timeout = 5000;");
    targetDb.exec("BEGIN");
    stagedDb = new NodeSqlite.DatabaseSync(input.stagedDatabasePath);
    stagedDb.exec("PRAGMA secure_delete = ON;");
    stagedDb.exec("BEGIN");
    stagedTransaction = true;

    const migrationRows = readSourceMigrationRows(sourceDb);
    const strippedTokenTables = readSourceTokenTableNames(sourceDb);
    stagedDb.exec(
      'CREATE TABLE "effect_sql_migrations" ("migration_id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL)',
    );
    if (migrationRows.length > 0) {
      const insertMigration = stagedDb.prepare(
        'INSERT INTO "effect_sql_migrations" ("migration_id", "name") VALUES (?, ?)',
      );
      for (const row of migrationRows) {
        insertMigration.run(normalizeSqlValue(row.migration_id), normalizeSqlValue(row.name));
      }
    }
    const stagedColumns = new Map<string, ReadonlyArray<string>>();
    for (const tableName of INCREMENTAL_SOURCE_TABLES) {
      if (!tableExists(sourceDb, tableName)) continue;
      const columns = readTableInfo(sourceDb, tableName).map((column) => column.name);
      if (columns.length === 0) continue;
      stagedDb.exec(
        `CREATE TABLE ${quoteIdentifier(tableName)} (${columns.map(quoteIdentifier).join(", ")})`,
      );
      stagedColumns.set(tableName, columns);
    }
    const sink = createStagedDatabaseSink(stagedDb, stagedColumns);
    const plan = buildIncrementalPlan(sourceDb, targetDb, sink);
    stagedDb.exec("COMMIT");
    stagedTransaction = false;
    stagedDb.exec("PRAGMA journal_mode = DELETE;");
    sourceDb.exec("COMMIT");
    return { plan, strippedTokenTables };
  } catch (error) {
    if (stagedDb !== undefined && stagedTransaction) {
      try {
        stagedDb.exec("ROLLBACK");
      } catch {
        // The staged database is removed with the pending directory on failure.
      }
    }
    try {
      sourceDb.exec("ROLLBACK");
    } catch {
      // A failed read transaction has nothing to roll back after close.
    }
    throw error;
  } finally {
    if (targetDb !== undefined) {
      try {
        targetDb.exec("ROLLBACK");
      } catch {
        // A read-only transaction has nothing to roll back after close.
      }
      try {
        targetDb.close();
      } catch {
        // Closing a read-only handle has nothing to flush.
      }
    }
    if (stagedDb !== undefined) {
      try {
        stagedDb.close();
      } catch {
        // Closing after a failed staged transaction is best effort.
      }
    }
    sourceDb.close();
  }
};

const fileSha256 = async (
  path: string,
): Promise<{ readonly sizeBytes: number; readonly sha256: string }> => {
  const bytes = await NodeFSP.readFile(path);
  return {
    sizeBytes: bytes.byteLength,
    sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
  };
};

const normalizeRelativePath = (raw: string): string | null => {
  if (raw.length === 0 || raw.includes("\0")) return null;
  const normalized = raw.replaceAll("\\", "/");
  if (normalized.startsWith("/")) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === ".."))
    return null;
  return segments.join("/");
};

const resolveWithin = (root: string, relative: string): string => {
  const normalized = normalizeRelativePath(relative);
  if (normalized === null) {
    throw new T3ImportIncrementalAttachmentError({
      reason: `Unsafe attachment path: ${relative}`,
    });
  }
  const resolvedRoot = NodePath.resolve(root);
  const resolved = NodePath.resolve(resolvedRoot, ...normalized.split("/"));
  if (!resolved.startsWith(`${resolvedRoot}${NodePath.sep}`)) {
    throw new T3ImportIncrementalAttachmentError({
      reason: `Attachment path escapes its folder: ${relative}`,
    });
  }
  return resolved;
};

const listSourceAttachmentFiles = async (attachmentsRoot: string): Promise<string[]> => {
  let stat: NodeFS.Stats;
  try {
    stat = await NodeFSP.lstat(attachmentsRoot);
  } catch (error) {
    if (isNotFoundError(error)) return [];
    throw error;
  }
  if (!stat.isDirectory()) {
    throw new T3ImportIncrementalAttachmentError({
      reason: `The T3 Code attachments path is not a regular directory: ${attachmentsRoot}`,
    });
  }
  const files: string[] = [];
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const entries = await NodeFSP.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = NodePath.join(directory, entry.name);
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const entryStat = await NodeFSP.lstat(fullPath);
      if (entryStat.isSymbolicLink()) continue;
      if (entryStat.isDirectory()) {
        await walk(fullPath, relative);
      } else if (entryStat.isFile()) {
        files.push(relative);
      }
    }
  };
  await walk(attachmentsRoot, "");
  return files.sort();
};

const copyStagedAttachments = async (input: {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly pendingDir: string;
  readonly attachmentIds: ReadonlyArray<string>;
}): Promise<ReadonlyArray<T3IncrementalAttachmentManifestEntry>> => {
  if (input.attachmentIds.length === 0) return [];
  const sourceAttachmentsRoot = NodePath.join(input.sourceDir, "attachments");
  const files = await listSourceAttachmentFiles(sourceAttachmentsRoot);
  if (files.length === 0) {
    throw new T3ImportIncrementalAttachmentError({
      reason: `Referenced attachments are missing from ${sourceAttachmentsRoot}.`,
    });
  }
  const stagedRoot = NodePath.join(
    input.pendingDir,
    INCREMENTAL_STAGED_DIR,
    INCREMENTAL_ATTACHMENTS_DIR,
  );
  const targetAttachmentsRoot = NodePath.join(input.targetDir, "attachments");
  const entries: T3IncrementalAttachmentManifestEntry[] = [];
  const stagedPaths = new Set<string>();
  for (const attachmentId of input.attachmentIds) {
    const matches = files.filter((relative) => {
      const base = NodePath.posix.basename(relative);
      return base === attachmentId || base.startsWith(`${attachmentId}.`);
    });
    if (matches.length === 0) {
      throw new T3ImportIncrementalAttachmentError({
        reason: `Referenced attachment ${attachmentId} is missing from the T3 Code attachments folder.`,
      });
    }
    for (const relative of matches) {
      if (stagedPaths.has(relative)) continue;
      stagedPaths.add(relative);
      const sourcePath = resolveWithin(sourceAttachmentsRoot, relative);
      const sourceStat = await NodeFSP.lstat(sourcePath);
      if (!sourceStat.isFile()) {
        throw new T3ImportIncrementalAttachmentError({
          reason: `Referenced attachment ${attachmentId} is not a regular file.`,
        });
      }
      const stagedPath = resolveWithin(stagedRoot, relative);
      await NodeFSP.mkdir(NodePath.dirname(stagedPath), { recursive: true });
      await copyFileWithCloneFallback(sourcePath, stagedPath);
      const digest = await fileSha256(stagedPath);
      const targetPath = resolveWithin(targetAttachmentsRoot, relative);
      try {
        const targetStat = await NodeFSP.lstat(targetPath);
        if (!targetStat.isFile()) {
          throw new T3ImportIncrementalCollisionError({
            table: "attachments",
            key: relative,
          });
        }
        const existingDigest = await fileSha256(targetPath);
        if (existingDigest.sha256 !== digest.sha256) {
          throw new T3ImportIncrementalCollisionError({
            table: "attachments",
            key: relative,
          });
        }
      } catch (error) {
        if (!isNotFoundError(error)) throw error;
      }
      entries.push({
        attachmentId,
        path: relative,
        sizeBytes: digest.sizeBytes,
        sha256: digest.sha256,
      });
    }
  }
  return entries;
};

const writeIncrementalReadyFile = async (input: {
  readonly readyPath: string;
  readonly record: Record<string, unknown>;
}): Promise<void> => {
  const temporaryPath = `${input.readyPath}.tmp`;
  await NodeFSP.writeFile(temporaryPath, JSON.stringify(input.record));
  await NodeFSP.rename(temporaryPath, input.readyPath);
};

export async function stageT3UserDataIncrementalInProcess(
  options: StageT3UserDataIncrementalOptions,
): Promise<StageT3UserDataIncrementalResult> {
  const sourceDir = NodePath.resolve(options.sourceDir);
  const targetDir = NodePath.resolve(options.targetDir);
  if (isSameOrNestedPath(sourceDir, targetDir) || isSameOrNestedPath(targetDir, sourceDir)) {
    throw new T3ImportInvalidPathError({ sourceDir, targetDir });
  }
  const sourceDatabasePath = NodePath.join(sourceDir, DATABASE_FILE_NAME);
  if (!(await pathExists(sourceDatabasePath))) {
    throw new T3ImportSourceMissingError({ sourceDir });
  }
  const targetDatabasePath = NodePath.join(targetDir, DATABASE_FILE_NAME);
  if (!(await pathExists(targetDatabasePath))) {
    throw new T3ImportIncrementalTargetMissingError({
      targetDir,
      databasePath: targetDatabasePath,
    });
  }
  const pendingDir = NodePath.join(targetDir, T3_PENDING_IMPORT_DIR_NAME);
  const stagedDir = NodePath.join(pendingDir, INCREMENTAL_STAGED_DIR);
  const stagedDatabasePath = NodePath.join(stagedDir, DATABASE_FILE_NAME);
  const readyPath = NodePath.join(pendingDir, T3_PENDING_IMPORT_READY_FILE_NAME);
  try {
    options.onProgress?.("inspecting");
    await NodeFSP.mkdir(targetDir, { recursive: true });
    await NodeFSP.rm(pendingDir, { recursive: true, force: true });
    await NodeFSP.mkdir(stagedDir, { recursive: true });
    assertT3ImportMigrationSupported(sourceDatabasePath);

    options.onProgress?.("copying_database");
    await NodeFSP.rm(stagedDatabasePath, { force: true });
    await removeSqliteSidecars(stagedDatabasePath);
    const stagedSnapshot = stageIncrementalSelectiveSnapshot({
      sourceDatabasePath,
      targetDatabasePath,
      stagedDatabasePath,
    });
    await removeSqliteSidecars(stagedDatabasePath);

    options.onProgress?.("sanitizing_database");
    const { plan, strippedTokenTables } = stagedSnapshot;

    options.onProgress?.("inspecting");
    assertT3ImportDatabaseSupported(stagedDatabasePath);

    options.onProgress?.("copying_attachments");
    const attachments = await copyStagedAttachments({
      sourceDir,
      targetDir,
      pendingDir,
      attachmentIds: plan.attachmentIds,
    });
    const summary: T3IncrementalImportSummary = {
      ...plan.summary,
      attachmentsCopied: attachments.length,
    };
    const copiedFiles = [
      INCREMENTAL_DATABASE_ENTRY,
      ...(attachments.length === 0 ? [] : [INCREMENTAL_ATTACHMENTS_ENTRY]),
    ];
    await writeIncrementalReadyFile({
      readyPath,
      record: {
        version: 1,
        mode: "incremental",
        selectiveStaging: true,
        createdAt: new Date().toISOString(),
        sourceDir,
        targetDir,
        copiedFiles,
        skippedFiles: [],
        strippedTokenTables,
        summary,
        incrementalAttachments: attachments,
      },
    });
    options.onProgress?.("ready_to_relaunch");
    return {
      databasePath: stagedDatabasePath,
      pendingDir,
      readyPath,
      summary,
      copiedFiles,
      skippedFiles: [],
      strippedTokenTables,
      attachments,
    };
  } catch (error) {
    try {
      await NodeFSP.rm(pendingDir, { recursive: true, force: true });
    } catch {
      // The pending directory is best-effort cleanup on failure.
    }
    options.onProgress?.("failed");
    throw error;
  }
}

export async function stageT3UserDataIncremental(
  options: StageT3UserDataIncrementalOptions,
): Promise<StageT3UserDataIncrementalResult> {
  return stageT3UserDataIncrementalInProcess(options);
}

interface IncrementalReadyRecord {
  readonly version: 1;
  readonly mode: "incremental";
  readonly targetDir?: string;
  readonly sourceDir?: string;
  readonly copiedFiles: ReadonlyArray<string>;
  readonly incrementalAttachments: ReadonlyArray<T3IncrementalAttachmentManifestEntry>;
  readonly selectiveStaging: boolean;
  readonly skippedThreadsAtStage: number;
}

const readIncrementalReadyRecord = async (
  readyPath: string,
  pendingDir: string,
): Promise<IncrementalReadyRecord> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await NodeFSP.readFile(readyPath, "utf8"));
  } catch {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The pending incremental T3 Code import has an unreadable ready.json file.",
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The pending incremental T3 Code import has an invalid ready.json file.",
    });
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1 || record.mode !== "incremental") {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The pending T3 Code import is not a supported incremental import.",
    });
  }
  if (record.selectiveStaging !== undefined && record.selectiveStaging !== true) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The pending incremental T3 Code import has an invalid staging format.",
    });
  }
  const selectiveStaging = record.selectiveStaging === true;
  let skippedThreadsAtStage = 0;
  if (selectiveStaging) {
    const summary = record.summary;
    const skipped =
      typeof summary === "object" && summary !== null && !Array.isArray(summary)
        ? (summary as Record<string, unknown>).threadsSkipped
        : undefined;
    if (typeof skipped !== "number" || !Number.isInteger(skipped) || skipped < 0) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: "The pending selective incremental T3 Code import has an invalid summary.",
      });
    }
    skippedThreadsAtStage = skipped;
  }
  if (
    !Array.isArray(record.copiedFiles) ||
    !record.copiedFiles.every((entry): entry is string => typeof entry === "string")
  ) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The pending incremental T3 Code import has an invalid copiedFiles list.",
    });
  }
  for (const entry of record.copiedFiles) {
    const resolved = resolveWithin(pendingDir, entry);
    if (!(await pathExists(resolved))) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: `The pending incremental T3 Code import is missing staged entry: ${entry}`,
      });
    }
  }
  if (!Array.isArray(record.incrementalAttachments)) {
    throw new T3ImportIncrementalUnsupportedError({
      reason: "The pending incremental T3 Code import has no attachment manifest.",
    });
  }
  const attachments: T3IncrementalAttachmentManifestEntry[] = [];
  for (const entry of record.incrementalAttachments) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: "The pending incremental T3 Code import has an invalid attachment manifest entry.",
      });
    }
    const value = entry as Record<string, unknown>;
    if (
      typeof value.attachmentId !== "string" ||
      typeof value.path !== "string" ||
      typeof value.sizeBytes !== "number" ||
      !Number.isInteger(value.sizeBytes) ||
      typeof value.sha256 !== "string"
    ) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: "The pending incremental T3 Code import has an invalid attachment manifest entry.",
      });
    }
    if (normalizeRelativePath(value.path) === null) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: "The pending incremental T3 Code import has an unsafe attachment path.",
      });
    }
    attachments.push({
      attachmentId: value.attachmentId,
      path: value.path,
      sizeBytes: value.sizeBytes,
      sha256: value.sha256,
    });
  }
  return {
    version: 1,
    mode: "incremental",
    ...(typeof record.targetDir === "string" ? { targetDir: record.targetDir } : {}),
    ...(typeof record.sourceDir === "string" ? { sourceDir: record.sourceDir } : {}),
    copiedFiles: record.copiedFiles,
    incrementalAttachments: attachments,
    selectiveStaging,
    skippedThreadsAtStage,
  };
};

const cleanupCreatedAttachments = async (
  files: ReadonlyArray<string>,
  directories: ReadonlyArray<string>,
): Promise<void> => {
  for (const file of [...files].reverse()) {
    try {
      await NodeFSP.rm(file, { force: true });
    } catch {
      // Rollback cleanup is best effort; the original error is rethrown.
    }
  }
  for (const directory of [...directories].reverse()) {
    try {
      await NodeFSP.rmdir(directory);
    } catch {
      // Only empty directories created by this import are removed.
    }
  }
};

const verifyStagedAttachmentFiles = async (
  pendingDir: string,
  entries: ReadonlyArray<T3IncrementalAttachmentManifestEntry>,
): Promise<Map<string, string>> => {
  const stagedRoot = NodePath.join(pendingDir, INCREMENTAL_STAGED_DIR, INCREMENTAL_ATTACHMENTS_DIR);
  const paths = new Map<string, string>();
  for (const entry of entries) {
    const stagedPath = resolveWithin(stagedRoot, entry.path);
    let stat: NodeFS.Stats;
    try {
      stat = await NodeFSP.lstat(stagedPath);
    } catch (error) {
      if (isNotFoundError(error)) {
        throw new T3ImportIncrementalAttachmentError({
          reason: `The pending incremental import is missing staged attachment ${entry.path}.`,
        });
      }
      throw error;
    }
    if (!stat.isFile()) {
      throw new T3ImportIncrementalAttachmentError({
        reason: `The pending incremental import attachment is not a regular file: ${entry.path}`,
      });
    }
    const digest = await fileSha256(stagedPath);
    if (digest.sizeBytes !== entry.sizeBytes || digest.sha256 !== entry.sha256) {
      throw new T3ImportIncrementalAttachmentError({
        reason: `The pending incremental import attachment changed or is corrupt: ${entry.path}`,
      });
    }
    paths.set(entry.path, stagedPath);
  }
  return paths;
};

const applyIncrementalAttachments = async (input: {
  readonly targetDir: string;
  readonly entries: ReadonlyArray<T3IncrementalAttachmentManifestEntry>;
  readonly stagedPaths: ReadonlyMap<string, string>;
  readonly createdFiles: string[];
  readonly createdDirectories: string[];
}): Promise<number> => {
  if (input.entries.length === 0) return 0;
  const targetRoot = NodePath.join(input.targetDir, "attachments");
  for (const entry of input.entries) {
    const targetPath = resolveWithin(targetRoot, entry.path);
    try {
      const stat = await NodeFSP.lstat(targetPath);
      if (!stat.isFile()) {
        throw new T3ImportIncrementalCollisionError({
          table: "attachments",
          key: entry.path,
        });
      }
      const digest = await fileSha256(targetPath);
      if (digest.sha256 !== entry.sha256 || digest.sizeBytes !== entry.sizeBytes) {
        throw new T3ImportIncrementalCollisionError({
          table: "attachments",
          key: entry.path,
        });
      }
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }
  }
  let copied = 0;
  for (const entry of input.entries) {
    const targetPath = resolveWithin(targetRoot, entry.path);
    try {
      await NodeFSP.lstat(targetPath);
      continue;
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }
    const stagedPath = input.stagedPaths.get(entry.path);
    if (stagedPath === undefined) {
      throw new T3ImportIncrementalAttachmentError({
        reason: `The pending incremental import has no staged file for ${entry.path}.`,
      });
    }
    const missingDirectories: string[] = [];
    let directory = NodePath.dirname(targetPath);
    while (!(await pathExists(directory))) {
      missingDirectories.push(directory);
      const parent = NodePath.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    for (const missing of [...missingDirectories].reverse()) {
      await NodeFSP.mkdir(missing, { recursive: true });
      input.createdDirectories.push(missing);
    }
    const temporaryPath = NodePath.join(
      NodePath.dirname(targetPath),
      `.chaos-incremental-${NodeCrypto.randomUUID()}-${NodePath.basename(targetPath)}`,
    );
    try {
      await copyFileWithCloneFallback(stagedPath, temporaryPath);
      const digest = await fileSha256(temporaryPath);
      if (digest.sizeBytes !== entry.sizeBytes || digest.sha256 !== entry.sha256) {
        throw new T3ImportIncrementalAttachmentError({
          reason: `Copied attachment failed verification: ${entry.path}`,
        });
      }
      await NodeFSP.rename(temporaryPath, targetPath);
      input.createdFiles.push(targetPath);
      copied += 1;
    } catch (error) {
      try {
        await NodeFSP.rm(temporaryPath, { force: true });
      } catch {
        // Best-effort temporary file cleanup.
      }
      throw error;
    }
  }
  return copied;
};

const updateProjectionWatermark = (
  targetDb: NodeSqlite.DatabaseSync,
  plan: IncrementalPlan,
): void => {
  if (
    plan.maxImportedSequence <= 0 ||
    !tableExists(targetDb, "orchestration_v2_projection_metadata") ||
    !hasColumn(targetDb, "orchestration_v2_projection_metadata", "projection_name") ||
    !hasColumn(targetDb, "orchestration_v2_projection_metadata", "last_sequence")
  ) {
    return;
  }
  const now = new Date().toISOString();
  const existing = targetDb
    .prepare(
      "SELECT last_sequence FROM orchestration_v2_projection_metadata WHERE projection_name = 'thread-projections'",
    )
    .get() as { readonly last_sequence?: unknown } | undefined;
  if (existing !== undefined) {
    const current = Number(existing.last_sequence ?? 0);
    const assignments = ["last_sequence = ?"];
    const params: SqlValue[] = [Math.max(current, plan.maxImportedSequence)];
    if (hasColumn(targetDb, "orchestration_v2_projection_metadata", "updated_at")) {
      assignments.push("updated_at = ?");
      params.push(now);
    }
    targetDb
      .prepare(
        `UPDATE orchestration_v2_projection_metadata SET ${assignments.join(", ")} WHERE projection_name = 'thread-projections'`,
      )
      .run(...params);
    return;
  }
  const columns = ["projection_name", "last_sequence"];
  const params: SqlValue[] = ["thread-projections", plan.maxImportedSequence];
  if (hasColumn(targetDb, "orchestration_v2_projection_metadata", "schema_version")) {
    columns.push("schema_version");
    params.push(2);
  }
  if (hasColumn(targetDb, "orchestration_v2_projection_metadata", "updated_at")) {
    columns.push("updated_at");
    params.push(now);
  }
  targetDb
    .prepare(
      `INSERT INTO orchestration_v2_projection_metadata (${columns.map(quoteIdentifier).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .run(...params);
};

const bumpSqliteSequence = (
  targetDb: NodeSqlite.DatabaseSync,
  tableName: string,
  maxSequence: number,
): void => {
  if (maxSequence <= 0 || !tableExists(targetDb, "sqlite_sequence")) return;
  const existing = targetDb
    .prepare("SELECT seq FROM sqlite_sequence WHERE name = ?")
    .get(tableName) as { readonly seq?: unknown } | undefined;
  if (existing === undefined) {
    try {
      targetDb
        .prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)")
        .run(tableName, maxSequence);
    } catch {
      // SQLite updates sqlite_sequence itself after explicit AUTOINCREMENT inserts.
    }
    return;
  }
  const current = Number(existing.seq ?? 0);
  if (current < maxSequence) {
    targetDb
      .prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = ?")
      .run(maxSequence, tableName);
  }
};

const createTargetDatabaseSink = (targetDb: NodeSqlite.DatabaseSync): IncrementalPlanSink => ({
  emit(tableName, plannedRow) {
    insertRow(targetDb, tableName, plannedRow);
  },
});

export async function applyPendingT3UserDataIncremental(
  options: ApplyT3UserDataIncrementalOptions,
): Promise<ApplyT3UserDataIncrementalResult> {
  const targetDir = NodePath.resolve(options.targetDir);
  const pendingDir = NodePath.resolve(
    options.pendingDir ?? NodePath.join(targetDir, T3_PENDING_IMPORT_DIR_NAME),
  );
  const readyPath = NodePath.resolve(
    options.readyPath ?? NodePath.join(pendingDir, T3_PENDING_IMPORT_READY_FILE_NAME),
  );
  const ready = await readIncrementalReadyRecord(readyPath, pendingDir);
  if (ready.targetDir !== undefined && NodePath.resolve(ready.targetDir) !== targetDir) {
    throw new T3ImportInvalidPathError({ sourceDir: ready.targetDir, targetDir });
  }
  if (
    ready.sourceDir !== undefined &&
    (isSameOrNestedPath(NodePath.resolve(ready.sourceDir), targetDir) ||
      isSameOrNestedPath(targetDir, NodePath.resolve(ready.sourceDir)))
  ) {
    throw new T3ImportInvalidPathError({ sourceDir: ready.sourceDir, targetDir });
  }
  const stagedDatabasePath = resolveWithin(pendingDir, INCREMENTAL_DATABASE_ENTRY);
  try {
    const stat = await NodeFSP.lstat(stagedDatabasePath);
    if (!stat.isFile()) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: "The pending incremental T3 Code import staged database is not a regular file.",
      });
    }
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new T3ImportIncrementalUnsupportedError({
        reason: "The pending incremental T3 Code import is missing its staged database.",
      });
    }
    throw error;
  }
  const targetDatabasePath = NodePath.join(targetDir, DATABASE_FILE_NAME);
  if (!(await pathExists(targetDatabasePath))) {
    throw new T3ImportIncrementalTargetMissingError({
      targetDir,
      databasePath: targetDatabasePath,
    });
  }
  const stagedPaths = await verifyStagedAttachmentFiles(pendingDir, ready.incrementalAttachments);
  assertT3ImportDatabaseSupported(stagedDatabasePath);
  const sourceDb = new NodeSqlite.DatabaseSync(stagedDatabasePath, { readOnly: true });
  let appliedResult: ApplyT3UserDataIncrementalResult | undefined;
  try {
    sourceDb.exec("PRAGMA busy_timeout = 5000;");
    const targetDb = new NodeSqlite.DatabaseSync(targetDatabasePath);
    let validationDb: NodeSqlite.DatabaseSync | undefined;
    let committed = false;
    const createdFiles: string[] = [];
    const createdDirectories: string[] = [];
    try {
      targetDb.exec("PRAGMA busy_timeout = 5000;");
      targetDb.exec("PRAGMA foreign_keys = ON;");
      const journalMode = String(
        (
          targetDb.prepare("PRAGMA journal_mode").get() as
            | { readonly journal_mode?: unknown }
            | undefined
        )?.journal_mode ?? "",
      ).toLowerCase();
      targetDb.exec("BEGIN IMMEDIATE;");
      let plan: IncrementalPlan;
      if (journalMode === "wal") {
        validationDb = new NodeSqlite.DatabaseSync(targetDatabasePath, { readOnly: true });
        validationDb.exec("PRAGMA busy_timeout = 5000;");
        plan = buildIncrementalPlan(sourceDb, validationDb, createTargetDatabaseSink(targetDb));
        validationDb.close();
        validationDb = undefined;
      } else {
        // A rollback-journal target can't open a second read snapshot under this write transaction;
        // validate the untouched target first so lookups see the pre-import snapshot, then write
        // without re-validating because the validated target stays unchanged until the write pass
        // starts.
        buildIncrementalPlan(sourceDb, targetDb, { emit: () => {} });
        plan = buildIncrementalPlan(sourceDb, targetDb, createTargetDatabaseSink(targetDb), false);
      }
      const planAttachmentIds = new Set(plan.attachmentIds);
      const entriesToApply = ready.incrementalAttachments.filter((entry) =>
        planAttachmentIds.has(entry.attachmentId),
      );
      const manifestIds = new Set(entriesToApply.map((entry) => entry.attachmentId));
      for (const attachmentId of plan.attachmentIds) {
        if (!manifestIds.has(attachmentId)) {
          throw new T3ImportIncrementalAttachmentError({
            reason: `The pending incremental import is missing staged attachment ${attachmentId}.`,
          });
        }
      }
      const copiedAttachments = await applyIncrementalAttachments({
        targetDir,
        entries: entriesToApply,
        stagedPaths,
        createdFiles,
        createdDirectories,
      });
      try {
        updateProjectionWatermark(targetDb, plan);
        bumpSqliteSequence(targetDb, "orchestration_events", plan.maxImportedSequence);
        bumpSqliteSequence(targetDb, "orchestration_v2_events", plan.maxImportedV2Sequence);
        targetDb.exec("COMMIT;");
        committed = true;
      } catch (error) {
        try {
          targetDb.exec("ROLLBACK;");
        } catch {
          // The transaction may already have rolled back on a SQLite error.
        }
        await cleanupCreatedAttachments(createdFiles, createdDirectories);
        throw error;
      }
      const result: ApplyT3UserDataIncrementalResult = {
        mode: "incremental",
        appliedEntries: ["incremental"],
        backupPaths: [],
        summary: {
          ...plan.summary,
          threadsSkipped: plan.summary.threadsSkipped + ready.skippedThreadsAtStage,
          attachmentsCopied: copiedAttachments,
        },
      };
      appliedResult = result;
      return result;
    } catch (error) {
      if (validationDb !== undefined) {
        try {
          validationDb.close();
        } catch {
          // Closing the validation snapshot is best effort after a failure.
        }
        validationDb = undefined;
      }
      if (!committed) {
        try {
          targetDb.exec("ROLLBACK;");
        } catch {
          // The transaction may already have rolled back.
        }
        await cleanupCreatedAttachments(createdFiles, createdDirectories);
      }
      throw error;
    } finally {
      if (validationDb !== undefined) {
        try {
          validationDb.close();
        } catch {
          // Closing the validation snapshot is best effort after a failure.
        }
      }
      try {
        targetDb.close();
      } catch {
        // Closing after a failed transaction is best effort.
      }
    }
  } finally {
    sourceDb.close();
    if (appliedResult !== undefined) {
      try {
        await NodeFSP.rm(pendingDir, { recursive: true, force: true });
      } catch {
        // A committed import is complete; a leftover pending folder is skipped on retry.
      }
    }
  }
}

export async function importT3UserDataIncremental(
  options: ImportT3UserDataIncrementalOptions,
): Promise<ImportT3UserDataIncrementalResult> {
  const staged = await stageT3UserDataIncrementalInProcess(options);
  const applied = await applyPendingT3UserDataIncremental({
    targetDir: options.targetDir,
    pendingDir: staged.pendingDir,
    readyPath: staged.readyPath,
  });
  return {
    databasePath: NodePath.join(NodePath.resolve(options.targetDir), DATABASE_FILE_NAME),
    summary: applied.summary,
    copiedFiles: staged.copiedFiles,
    skippedFiles: staged.skippedFiles,
    strippedTokenTables: staged.strippedTokenTables,
    appliedEntries: applied.appliedEntries,
  };
}
