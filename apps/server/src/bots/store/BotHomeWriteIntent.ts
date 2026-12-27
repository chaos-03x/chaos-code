// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints intent ids; sha256 addresses write content for idempotency.
import * as NodeCrypto from "node:crypto";

import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { checkBotMemoryWrite, memoryWriteViolationDetail } from "../memory/memoryWriteGuard.ts";
import { readBotMemoryState } from "../memory/memoryState.ts";

/**
 * A structured Home write intent: an executing machine names the `baseVersion` it read and asks H
 * to commit one write. The executor proposes; H is the only writer and decides.
 */
export const BOT_HOME_WRITE_INTENT_SOURCES = ["mcp", "switch", "local"] as const;
export type BotHomeWriteIntentSource = (typeof BOT_HOME_WRITE_INTENT_SOURCES)[number];

export const BOT_HOME_WRITE_INTENT_STATUSES = [
  "pending",
  "committed",
  "conflict",
  "rejected",
] as const;
export type BotHomeWriteIntentStatus = (typeof BOT_HOME_WRITE_INTENT_STATUSES)[number];

export interface BotHomeWriteIntent {
  readonly intentId: string;
  readonly botId: string;
  readonly path: string;
  readonly baseVersion: number;
  readonly content: string;
  readonly contentSha256: string;
  readonly clientRequestId: string;
  readonly executionEnvironmentId: string;
  readonly executionEpoch: number;
  readonly executionGeneration: number | null;
  readonly bindingVersion: number | null;
  readonly bindingId: string | null;
  readonly commandId: string | null;
  readonly chatId: string | null;
  readonly source: BotHomeWriteIntentSource;
  readonly status: BotHomeWriteIntentStatus;
  readonly attemptCount: number;
  readonly conflictReason: string | null;
  readonly lastError: string | null;
  readonly committedRevision: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly committedAt: string | null;
}

interface BotHomeWriteIntentRow {
  readonly intent_id: string;
  readonly bot_id: string;
  readonly path: string;
  readonly base_version: number;
  readonly content: string;
  readonly content_sha256: string;
  readonly client_request_id: string;
  readonly execution_environment_id: string;
  readonly execution_epoch: number;
  readonly execution_generation: number | null;
  readonly binding_version: number | null;
  readonly binding_id: string | null;
  readonly command_id: string | null;
  readonly chat_id: string | null;
  readonly source: string;
  readonly status: string;
  readonly attempt_count: number;
  readonly conflict_reason: string | null;
  readonly last_error: string | null;
  readonly committed_revision: number | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly committed_at: string | null;
}

const rowToIntent = (row: BotHomeWriteIntentRow): BotHomeWriteIntent => ({
  intentId: row.intent_id,
  botId: row.bot_id,
  path: row.path,
  baseVersion: Number(row.base_version),
  content: row.content,
  contentSha256: row.content_sha256,
  clientRequestId: row.client_request_id,
  executionEnvironmentId: row.execution_environment_id,
  executionEpoch: Number(row.execution_epoch),
  executionGeneration: row.execution_generation === null ? null : Number(row.execution_generation),
  bindingVersion: row.binding_version === null ? null : Number(row.binding_version),
  bindingId: row.binding_id,
  commandId: row.command_id,
  chatId: row.chat_id,
  source: row.source as BotHomeWriteIntentSource,
  status: row.status as BotHomeWriteIntentStatus,
  attemptCount: Number(row.attempt_count),
  conflictReason: row.conflict_reason,
  lastError: row.last_error,
  committedRevision: row.committed_revision === null ? null : Number(row.committed_revision),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  committedAt: row.committed_at,
});

const sha256Hex = (text: string): string =>
  NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");

export class BotHomeWriteIntentError extends Schema.TaggedError<BotHomeWriteIntentError>()(
  "BotHomeWriteIntentError",
  {
    operation: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Bot Home write intent ${this.operation} failed: ${this.detail}`;
  }
}

export interface RecordBotHomeWriteIntentInput {
  readonly botId: string;
  readonly path: string;
  readonly baseVersion: number;
  readonly content: string;
  readonly clientRequestId: string;
  readonly executionEnvironmentId: string;
  readonly executionEpoch: number;
  readonly executionGeneration?: number | null | undefined;
  readonly bindingVersion?: number | null | undefined;
  readonly bindingId?: string | null | undefined;
  readonly commandId?: string | null | undefined;
  readonly chatId?: string | null | undefined;
  readonly source: BotHomeWriteIntentSource;
}

/**
 * Records the intent before H is asked to commit it, so an unreachable Home is a recoverable state
 * rather than a lost write. The `(bot_id, client_request_id)` uniqueness makes a retry the same
 * intent, never a second write.
 */
export const recordBotHomeWriteIntent = Effect.fn("recordBotHomeWriteIntent")(function* (
  sql: SqlClient.SqlClient,
  input: RecordBotHomeWriteIntentInput,
): Effect.fn.Return<BotHomeWriteIntent, SqlError.SqlError | BotHomeWriteIntentError> {
  if (!Number.isInteger(input.baseVersion) || input.baseVersion < 0) {
    return yield* new BotHomeWriteIntentError({
      operation: "record",
      detail: `baseVersion must be a non-negative integer, got ${String(input.baseVersion)}`,
    });
  }
  const existing = yield* sql<BotHomeWriteIntentRow>`
    SELECT * FROM bot_home_file_write_intents
    WHERE bot_id = ${input.botId} AND client_request_id = ${input.clientRequestId}
    LIMIT 1
  `;
  const prior = existing[0];
  if (prior !== undefined) {
    const replay = rowToIntent(prior);
    if (
      replay.path === input.path &&
      replay.contentSha256 === sha256Hex(input.content) &&
      replay.baseVersion === input.baseVersion
    ) {
      return replay;
    }
    return yield* new BotHomeWriteIntentError({
      operation: "record",
      detail: `clientRequestId ${input.clientRequestId} already names a different write to ${replay.path}`,
    });
  }
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const rows = yield* sql<BotHomeWriteIntentRow>`
    INSERT INTO bot_home_file_write_intents (
      intent_id, bot_id, path, base_version, content, content_sha256, client_request_id,
      execution_environment_id, execution_epoch, execution_generation, binding_version,
      binding_id, command_id, chat_id, source, status, attempt_count, conflict_reason,
      last_error, committed_revision, created_at, updated_at, committed_at
    ) VALUES (
      ${`home-write-${NodeCrypto.randomUUID()}`},
      ${input.botId},
      ${input.path},
      ${input.baseVersion},
      ${input.content},
      ${sha256Hex(input.content)},
      ${input.clientRequestId},
      ${input.executionEnvironmentId},
      ${input.executionEpoch},
      ${input.executionGeneration ?? null},
      ${input.bindingVersion ?? null},
      ${input.bindingId ?? null},
      ${input.commandId ?? null},
      ${input.chatId ?? null},
      ${input.source},
      'pending',
      0,
      NULL,
      NULL,
      NULL,
      ${nowIso},
      ${nowIso},
      NULL
    )
    RETURNING *
  `;
  const row = rows[0];
  if (row === undefined) {
    return yield* new BotHomeWriteIntentError({
      operation: "record",
      detail: "the intent row was not written",
    });
  }
  return rowToIntent(row);
});

export const noteBotHomeWriteIntentAttempt = Effect.fn("noteBotHomeWriteIntentAttempt")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly intentId: string;
    readonly status: BotHomeWriteIntentStatus;
    readonly committedRevision?: number | null | undefined;
    readonly conflictReason?: string | null | undefined;
    readonly lastError?: string | null | undefined;
  },
): Effect.fn.Return<BotHomeWriteIntent | null, SqlError.SqlError> {
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  // The status move is a CAS: non-terminal answers only move a still-pending row, a commit
  // proof may advance pending/conflict, and terminal rows keep their verdict and evidence.
  // attempt_count still records every attempt separately from the status transition.
  const rows = yield* sql<BotHomeWriteIntentRow>`
      UPDATE bot_home_file_write_intents
      SET
        status = CASE
          WHEN ${input.status} = 'committed' AND status IN ('pending', 'conflict')
            THEN 'committed'
          WHEN ${input.status} <> 'committed' AND status = 'pending' THEN ${input.status}
          ELSE status
        END,
        attempt_count = attempt_count + 1,
        committed_revision = CASE
          WHEN ${input.status} = 'committed' AND status IN ('pending', 'conflict')
            THEN COALESCE(${input.committedRevision ?? null}, committed_revision)
          ELSE committed_revision
        END,
        conflict_reason = CASE
          WHEN ${input.status} = 'committed' AND status IN ('pending', 'conflict')
            THEN ${input.conflictReason ?? null}
          WHEN ${input.status} <> 'committed' AND status = 'pending'
            THEN ${input.conflictReason ?? null}
          ELSE conflict_reason
        END,
        last_error = CASE
          WHEN ${input.status} = 'committed' AND status IN ('pending', 'conflict')
            THEN ${input.lastError ?? null}
          WHEN ${input.status} <> 'committed' AND status = 'pending'
            THEN ${input.lastError ?? null}
          WHEN status IN ('committed', 'rejected') THEN last_error
          ELSE COALESCE(${input.lastError ?? null}, last_error)
        END,
        committed_at = CASE
          WHEN ${input.status} = 'committed' AND status IN ('pending', 'conflict')
            THEN ${nowIso}
          ELSE committed_at
        END,
        updated_at = ${nowIso}
      WHERE intent_id = ${input.intentId}
      RETURNING *
    `;
  return rows[0] === undefined ? null : rowToIntent(rows[0]);
});

export const readBotHomeWriteIntent = Effect.fn("readBotHomeWriteIntent")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly clientRequestId: string },
): Effect.fn.Return<BotHomeWriteIntent | null, SqlError.SqlError> {
  const rows = yield* sql<BotHomeWriteIntentRow>`
    SELECT * FROM bot_home_file_write_intents
    WHERE bot_id = ${input.botId} AND client_request_id = ${input.clientRequestId}
    LIMIT 1
  `;
  return rows[0] === undefined ? null : rowToIntent(rows[0]);
});

export const readBotHomeWriteIntentById = Effect.fn("readBotHomeWriteIntentById")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly intentId: string },
): Effect.fn.Return<BotHomeWriteIntent | null, SqlError.SqlError> {
  const rows = yield* sql<BotHomeWriteIntentRow>`
    SELECT * FROM bot_home_file_write_intents
    WHERE bot_id = ${input.botId} AND intent_id = ${input.intentId}
    LIMIT 1
  `;
  return rows[0] === undefined ? null : rowToIntent(rows[0]);
});

/**
 * The intents an owner still has to act on: `pending` can be retried, and `conflict` holds the
 * proposal Home refused until someone reads the current file and writes a new intent. With
 * `includeClosed`, `committed` and `rejected` rows are returned too for the read-only audit view.
 */
export const listOpenBotHomeWriteIntents = Effect.fn("listOpenBotHomeWriteIntents")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly botId: string;
    readonly limit?: number | undefined;
    readonly includeClosed?: boolean | undefined;
  },
): Effect.fn.Return<ReadonlyArray<BotHomeWriteIntent>, SqlError.SqlError> {
  const limit = Math.max(1, Math.min(input.limit ?? 50, 200));
  const includeClosed = input.includeClosed === true ? 1 : 0;
  const rows = yield* sql<BotHomeWriteIntentRow>`
    SELECT * FROM bot_home_file_write_intents
    WHERE bot_id = ${input.botId}
      AND (${includeClosed} = 1 OR status IN ('pending', 'conflict'))
    ORDER BY updated_at DESC, intent_id DESC
    LIMIT ${limit}
  `;
  return rows.map(rowToIntent);
});

/** The note prefix an abandonment writes, so a row is never read as a Home refusal. */
export const BOT_HOME_WRITE_ABANDON_PREFIX = "abandoned_by_owner:";

/**
 * Records the owner's decision to stop retrying one intent. The row stays as evidence and keeps the
 * proposed content; nothing Home already committed is touched, so the note must never read as undo.
 */
export const abandonBotHomeWriteIntent = Effect.fn("abandonBotHomeWriteIntent")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly intentId: string; readonly note: string },
): Effect.fn.Return<BotHomeWriteIntent | null, SqlError.SqlError> {
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const rows = yield* sql<BotHomeWriteIntentRow>`
    UPDATE bot_home_file_write_intents
    SET status = 'rejected',
      last_error = ${`${BOT_HOME_WRITE_ABANDON_PREFIX} ${input.note}`},
      updated_at = ${nowIso}
    WHERE bot_id = ${input.botId}
      AND intent_id = ${input.intentId}
      AND status IN ('pending', 'conflict')
    RETURNING *
  `;
  const row = rows[0];
  return row === undefined ? null : rowToIntent(row);
});

export interface CommitHomeWriteInput {
  readonly botId: string;
  readonly path: string;
  readonly clientRequestId: string;
  readonly baseVersion: number;
  readonly content: string;
}

export type CommitHomeWriteOutcome =
  | {
      readonly status: "committed";
      readonly revision: number;
      readonly replayed: boolean;
    }
  | {
      readonly status: "conflict";
      readonly currentVersion: number;
    }
  | {
      readonly status: "rejected";
      readonly detail: string;
    };

/**
 * H's commit path for one write intent: re-read the file inside the writing transaction, refuse a
 * stale `baseVersion` against the version that is actually current, and only then commit the
 * content together with its revision record. A replay of the same `clientRequestId` is the same
 * write, never a second revision.
 */
export const commitHomeWrite = Effect.fn("commitHomeWrite")(function* (
  sql: SqlClient.SqlClient,
  input: CommitHomeWriteInput,
): Effect.fn.Return<CommitHomeWriteOutcome, SqlError.SqlError> {
  const digest = canonicalJsonDigest({ path: input.path, content: input.content });
  const prior = yield* sql<{
    readonly revision: number;
    readonly path: string;
    readonly digest: string;
  }>`
    SELECT revision, path, digest
    FROM bot_memory_revisions
    WHERE bot_id = ${input.botId} AND client_request_id = ${input.clientRequestId}
    LIMIT 1
  `;
  const replayed = prior[0];
  if (replayed !== undefined) {
    if (replayed.path === input.path && replayed.digest === digest) {
      return { status: "committed", revision: Number(replayed.revision), replayed: true };
    }
    const current = yield* sql<{ readonly revision: number }>`
      SELECT revision FROM bot_home_files
      WHERE bot_id = ${input.botId} AND path = ${input.path}
      LIMIT 1
    `;
    return { status: "conflict", currentVersion: Number(current[0]?.revision ?? 0) };
  }
  const current = yield* sql<{
    readonly revision: number;
    readonly content: string;
  }>`
    SELECT revision, content FROM bot_home_files
    WHERE bot_id = ${input.botId} AND path = ${input.path}
    LIMIT 1
  `;
  const currentVersion = Number(current[0]?.revision ?? 0);
  if (input.baseVersion !== currentVersion) {
    return { status: "conflict", currentVersion };
  }
  const now = yield* DateTime.now;
  const nowIso = DateTime.formatIso(now);
  const memoryState = yield* readBotMemoryState(sql, input.botId);
  const guarded = checkBotMemoryWrite({
    path: input.path,
    beforeContent: current[0]?.content ?? "",
    content: input.content,
    state: memoryState,
    now: DateTime.toEpochMillis(now),
    sourceKind: "agent",
  });
  if (!guarded.allowed) {
    return {
      status: "rejected",
      detail: memoryWriteViolationDetail(guarded.violation),
    };
  }
  const nextRows = yield* sql<{ readonly revision: number }>`
    SELECT COALESCE(MAX(revision), 0) + 1 AS revision
    FROM bot_memory_revisions
    WHERE bot_id = ${input.botId}
  `;
  const revision = Number(nextRows[0]?.revision ?? 1);
  yield* sql`
    INSERT INTO bot_memory_revisions (
      bot_id, revision, content, created_at, path, digest, client_request_id, kind,
      reverted_from_revision
    ) VALUES (
      ${input.botId},
      ${revision},
      ${input.content},
      ${nowIso},
      ${input.path},
      ${digest},
      ${input.clientRequestId},
      'write',
      NULL
    )
  `;
  yield* sql`
    INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
    VALUES (${input.botId}, ${input.path}, ${input.content}, ${nowIso}, ${revision})
    ON CONFLICT(bot_id, path) DO UPDATE SET
      content = excluded.content,
      updated_at = excluded.updated_at,
      revision = excluded.revision
  `;
  const changeTable = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_changes' LIMIT 1
  `;
  if (changeTable.length > 0) {
    yield* sql`
      INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
      VALUES ('home_file', ${`${input.botId}:${input.path}`}, ${input.botId}, ${revision}, 0, ${nowIso})
    `;
  }
  return { status: "committed", revision, replayed: false };
});
