// oxlint-disable effecttsgo/node-builtin-import -- attachment content addresses and atomic staging names need synchronous SHA-256.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Options from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";

export const CHAT_ATTACHMENT_DIR_NAME = "chat-attachments";
export const CHAT_ATTACHMENT_STAGING_DIR_NAME = "chat-attachments-staging";

export const CHAT_HISTORY_ROLES = ["user", "assistant", "tool", "system"] as const;
export type ChatHistoryRole = (typeof CHAT_HISTORY_ROLES)[number];

export const CHAT_HISTORY_STATUSES = ["complete", "interrupted"] as const;
export type ChatHistoryStatus = (typeof CHAT_HISTORY_STATUSES)[number];

const sha256Hex = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export class BotChatHistoryInvalidInputError extends Schema.TaggedError<BotChatHistoryInvalidInputError>()(
  "BotChatHistoryInvalidInputError",
  {
    field: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid remote chat history input ${this.field}: ${this.detail}.`;
  }
}

export class BotChatHistoryAttachmentError extends Schema.TaggedError<BotChatHistoryAttachmentError>()(
  "BotChatHistoryAttachmentError",
  {
    sha256: Schema.String,
    expected: Schema.String,
    actual: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Chat attachment ${this.sha256} failed verification (${this.reason}): expected ${this.expected}, got ${this.actual}.`;
  }
}

export interface RemoteChatAttachmentRef {
  readonly sha256: string;
  readonly bytes: number;
  readonly name?: string | undefined;
  readonly mimeType?: string | undefined;
}

export interface RemoteChatEvent {
  readonly originEventId: string;
  readonly originSeq: number;
  readonly role: ChatHistoryRole;
  readonly commandId?: string | null | undefined;
  readonly messageId?: string | null | undefined;
  readonly text: string;
  readonly attachments?: ReadonlyArray<RemoteChatAttachmentRef> | undefined;
  readonly status?: ChatHistoryStatus | undefined;
  readonly occurredAt: string;
}

export interface RemoteChatAttachment {
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

export interface ChatHistoryScope {
  readonly chatId: string;
  readonly generation: number;
  readonly environmentId: string;
  readonly threadId: string;
}

export interface IngestRemoteEventsInput extends ChatHistoryScope {
  readonly events: ReadonlyArray<RemoteChatEvent>;
  readonly attachments?: ReadonlyArray<RemoteChatAttachment> | undefined;
}

export interface ChatHistorySegment extends ChatHistoryScope {
  readonly originEventId: string;
  readonly originSeq: number;
  readonly role: ChatHistoryRole;
  readonly commandId: string | null;
  readonly messageId: string | null;
  readonly text: string;
  readonly attachments: ReadonlyArray<RemoteChatAttachmentRef>;
  readonly status: ChatHistoryStatus;
  readonly occurredAt: string;
  readonly syncedAt: string;
}

export interface ChatHistoryCursor extends ChatHistoryScope {
  readonly lastOriginSeq: number;
  readonly lastOriginEventId: string;
  readonly updatedAt: string;
}

export interface IngestRemoteEventsResult extends ChatHistoryScope {
  readonly inserted: number;
  readonly duplicates: number;
  readonly upgraded: number;
  readonly storedAttachments: number;
  readonly cursor: Options.Option<ChatHistoryCursor>;
}

export interface ReadChatHistoryInput {
  readonly chatId: string;
  readonly generation?: number | undefined;
}

type MirrorStorageError =
  | SqlError.SqlError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError;
type MirrorIngestError =
  | BotChatHistoryInvalidInputError
  | BotChatHistoryAttachmentError
  | MirrorStorageError
  | PlatformError.PlatformError;

export interface BotChatHistoryMirrorShape {
  readonly attachmentDir: string;
  readonly ingestRemoteEvents: (
    input: IngestRemoteEventsInput,
  ) => Effect.Effect<IngestRemoteEventsResult, MirrorIngestError>;
  /** Pure local read: H's SQLite copy plus attachment metadata, never the executor. */
  readonly readChatHistory: (
    input: ReadChatHistoryInput,
  ) => Effect.Effect<
    ReadonlyArray<ChatHistorySegment>,
    BotChatHistoryInvalidInputError | MirrorStorageError
  >;
  readonly readAttachmentBlob: (
    sha256: string,
  ) => Effect.Effect<
    Uint8Array,
    BotChatHistoryAttachmentError | BotChatHistoryInvalidInputError | PlatformError.PlatformError
  >;
  readonly getCursor: (
    scope: ChatHistoryScope,
  ) => Effect.Effect<
    Options.Option<ChatHistoryCursor>,
    BotChatHistoryInvalidInputError | MirrorStorageError
  >;
}

export class BotChatHistoryMirror extends Context.Service<
  BotChatHistoryMirror,
  BotChatHistoryMirrorShape
>()("t3/bots/runtime/BotChatHistoryMirror") {}

export const initBotChatHistoryMirrorSchema: Effect.Effect<
  void,
  SqlError.SqlError,
  SqlClient.SqlClient
> = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_chat_history_segments (
      chat_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      environment_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      origin_event_id TEXT NOT NULL,
      origin_seq INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool', 'system')),
      command_id TEXT,
      message_id TEXT,
      text TEXT NOT NULL,
      attachments_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('complete', 'interrupted')),
      occurred_at TEXT NOT NULL,
      synced_at TEXT NOT NULL,
      PRIMARY KEY (chat_id, generation, environment_id, thread_id, origin_event_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_chat_history_segments_read_idx
    ON bot_chat_history_segments (chat_id, generation, origin_seq, origin_event_id)
  `;
  // A command replay is the same message re-delivered, so a segment is also identified by
  // its command + message mapping. Two assistant segments of one command stay distinct.
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bot_chat_history_segments_command_uidx
    ON bot_chat_history_segments (
      chat_id, generation, environment_id, thread_id, command_id, message_id
    )
    WHERE command_id IS NOT NULL AND message_id IS NOT NULL
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_chat_history_cursors (
      chat_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      environment_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      last_origin_seq INTEGER NOT NULL,
      last_origin_event_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (chat_id, generation, environment_id, thread_id)
    )
  `;
});

const invalidInput = (field: string, detail: string) =>
  Effect.fail(new BotChatHistoryInvalidInputError({ field, detail }));

const validateNonEmpty = (field: string, value: string) =>
  value.trim().length > 0 ? Effect.void : invalidInput(field, "must not be empty");

const validateGeneration = (generation: number) =>
  Number.isInteger(generation) && generation >= 1
    ? Effect.void
    : invalidInput("generation", "must be an integer of at least 1");

const validateSha256 = (field: string, value: string) =>
  SHA256_PATTERN.test(value)
    ? Effect.succeed(value)
    : invalidInput(field, "must be a 64-character lowercase SHA-256 hex digest");

const validateScope = Effect.fn("BotChatHistoryMirror.validateScope")(function* (
  scope: ChatHistoryScope,
) {
  yield* validateNonEmpty("chatId", scope.chatId);
  yield* validateGeneration(scope.generation);
  yield* validateNonEmpty("environmentId", scope.environmentId);
  yield* validateNonEmpty("threadId", scope.threadId);
});

const validateAttachmentRef = Effect.fn("BotChatHistoryMirror.validateAttachmentRef")(function* (
  field: string,
  ref: RemoteChatAttachmentRef,
) {
  yield* validateSha256(`${field}.sha256`, ref.sha256);
  if (!Number.isInteger(ref.bytes) || ref.bytes < 0) {
    return yield* invalidInput(`${field}.bytes`, "must be a non-negative byte count");
  }
});

const validateRemoteEvent = Effect.fn("BotChatHistoryMirror.validateRemoteEvent")(function* (
  index: number,
  event: RemoteChatEvent,
) {
  const field = `events[${index}]`;
  yield* validateNonEmpty(`${field}.originEventId`, event.originEventId);
  if (!Number.isInteger(event.originSeq) || event.originSeq < 0) {
    return yield* invalidInput(`${field}.originSeq`, "must be a non-negative integer");
  }
  if (!(CHAT_HISTORY_ROLES as ReadonlyArray<string>).includes(event.role)) {
    return yield* invalidInput(`${field}.role`, `must be one of ${CHAT_HISTORY_ROLES.join(", ")}`);
  }
  if (!(CHAT_HISTORY_STATUSES as ReadonlyArray<string>).includes(event.status ?? "complete")) {
    return yield* invalidInput(
      `${field}.status`,
      `must be one of ${CHAT_HISTORY_STATUSES.join(", ")}`,
    );
  }
  yield* validateNonEmpty(`${field}.occurredAt`, event.occurredAt);
  const refs = event.attachments ?? [];
  for (const [refIndex, ref] of refs.entries()) {
    yield* validateAttachmentRef(`${field}.attachments[${refIndex}]`, ref);
  }
});

interface MirrorDeps {
  readonly db: BotPersistence.BotDatabase["Service"];
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly attachmentDir: string;
  readonly stagingDir: string;
}

interface SegmentRow {
  readonly chat_id: string;
  readonly generation: number;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly origin_event_id: string;
  readonly origin_seq: number;
  readonly role: string;
  readonly command_id: string | null;
  readonly message_id: string | null;
  readonly text: string;
  readonly attachments_json: string;
  readonly status: string;
  readonly occurred_at: string;
  readonly synced_at: string;
}

interface CursorRow {
  readonly chat_id: string;
  readonly generation: number;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly last_origin_seq: number;
  readonly last_origin_event_id: string;
  readonly updated_at: string;
}

const rowToSegment = (row: SegmentRow): ChatHistorySegment => {
  let attachments: ReadonlyArray<RemoteChatAttachmentRef> = [];
  try {
    const parsed: unknown = JSON.parse(row.attachments_json);
    if (Array.isArray(parsed)) attachments = parsed as ReadonlyArray<RemoteChatAttachmentRef>;
  } catch {
    attachments = [];
  }
  return {
    chatId: row.chat_id,
    generation: Number(row.generation),
    environmentId: row.environment_id,
    threadId: row.thread_id,
    originEventId: row.origin_event_id,
    originSeq: Number(row.origin_seq),
    role: row.role as ChatHistoryRole,
    commandId: row.command_id,
    messageId: row.message_id,
    text: row.text,
    attachments,
    status: row.status as ChatHistoryStatus,
    occurredAt: row.occurred_at,
    syncedAt: row.synced_at,
  };
};

const rowToCursor = (row: CursorRow): ChatHistoryCursor => ({
  chatId: row.chat_id,
  generation: Number(row.generation),
  environmentId: row.environment_id,
  threadId: row.thread_id,
  lastOriginSeq: Number(row.last_origin_seq),
  lastOriginEventId: row.last_origin_event_id,
  updatedAt: row.updated_at,
});

const storeAttachmentBlob = Effect.fn("BotChatHistoryMirror.storeAttachmentBlob")(function* (
  deps: MirrorDeps,
  sha256: string,
  bytes: Uint8Array,
) {
  const actual = sha256Hex(bytes);
  if (actual !== sha256) {
    return yield* new BotChatHistoryAttachmentError({
      sha256,
      expected: sha256,
      actual,
      reason: "payload_digest_mismatch",
    });
  }
  const target = deps.path.join(deps.attachmentDir, sha256);
  if (yield* deps.fs.exists(target)) {
    const existing = yield* deps.fs.readFile(target);
    const storedDigest = sha256Hex(existing);
    if (storedDigest !== sha256 || existing.byteLength !== bytes.byteLength) {
      return yield* new BotChatHistoryAttachmentError({
        sha256,
        expected: sha256,
        actual: storedDigest,
        reason: "stored_blob_tampered",
      });
    }
    return;
  }
  const tmpPath = deps.path.join(deps.stagingDir, `${sha256}-${NodeCrypto.randomUUID()}.tmp`);
  yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* deps.fs.open(tmpPath, { flag: "wx", mode: 0o600 });
      yield* file.writeAll(bytes);
      yield* file.sync;
    }),
  ).pipe(Effect.onError(() => deps.fs.remove(tmpPath, { force: true }).pipe(Effect.ignore)));
  yield* deps.fs.chmod(tmpPath, 0o444);
  yield* deps.fs.rename(tmpPath, target);
  const written = yield* deps.fs.readFile(target);
  const writtenDigest = sha256Hex(written);
  if (writtenDigest !== sha256 || written.byteLength !== bytes.byteLength) {
    return yield* new BotChatHistoryAttachmentError({
      sha256,
      expected: sha256,
      actual: writtenDigest,
      reason: "blob_verify_after_rename",
    });
  }
});

/** `null` means the blob is absent (`ENOENT`) here, which keeps the segment interrupted. */
const storedAttachmentByteCount = Effect.fn("BotChatHistoryMirror.storedAttachmentByteCount")(
  function* (deps: MirrorDeps, sha256: string) {
    const bytes = yield* deps.fs
      .readFile(deps.path.join(deps.attachmentDir, sha256))
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
    if (bytes === null) return null;
    const actual = sha256Hex(bytes);
    if (actual !== sha256) {
      return yield* new BotChatHistoryAttachmentError({
        sha256,
        expected: sha256,
        actual,
        reason: "stored_blob_tampered",
      });
    }
    return bytes.byteLength;
  },
);

interface AttachmentCheck {
  readonly provided: ReadonlyMap<string, Uint8Array>;
  readonly storedByteCounts: Map<string, number>;
}

/**
 * True only when H can rebuild the ref byte for byte. A blob whose digest or length disagrees
 * with the ref is corruption, never a reason to complete the segment or move the watermark.
 */
const attachmentVerified = Effect.fn("BotChatHistoryMirror.attachmentVerified")(function* (
  deps: MirrorDeps,
  check: AttachmentCheck,
  ref: RemoteChatAttachmentRef,
) {
  const providedBytes = check.provided.get(ref.sha256);
  if (providedBytes !== undefined) {
    if (providedBytes.byteLength !== ref.bytes) {
      return yield* new BotChatHistoryAttachmentError({
        sha256: ref.sha256,
        expected: `${ref.bytes} bytes`,
        actual: `${providedBytes.byteLength} bytes`,
        reason: "payload_size_mismatch",
      });
    }
    return true;
  }
  let storedBytes = check.storedByteCounts.get(ref.sha256);
  if (storedBytes === undefined) {
    const onDisk = yield* storedAttachmentByteCount(deps, ref.sha256);
    if (onDisk === null) return false;
    storedBytes = onDisk;
    check.storedByteCounts.set(ref.sha256, storedBytes);
  }
  if (storedBytes !== ref.bytes) {
    return yield* new BotChatHistoryAttachmentError({
      sha256: ref.sha256,
      expected: `${ref.bytes} bytes`,
      actual: `${storedBytes} bytes`,
      reason: "stored_size_mismatch",
    });
  }
  return true;
});

const runIngestRemoteEvents = Effect.fn("BotChatHistoryMirror.ingestRemoteEvents")(function* (
  deps: MirrorDeps,
  input: IngestRemoteEventsInput,
) {
  yield* validateScope(input);

  const provided = new Map<string, Uint8Array>();
  for (const [index, attachment] of (input.attachments ?? []).entries()) {
    const digest = yield* validateSha256(`attachments[${index}].sha256`, attachment.sha256);
    yield* storeAttachmentBlob(deps, digest, attachment.bytes);
    provided.set(digest, attachment.bytes);
  }
  const attachmentCheck: AttachmentCheck = { provided, storedByteCounts: new Map() };

  const prepared: Array<{
    readonly event: RemoteChatEvent;
    readonly refs: ReadonlyArray<RemoteChatAttachmentRef>;
    readonly status: ChatHistoryStatus;
  }> = [];
  for (const [index, event] of input.events.entries()) {
    yield* validateRemoteEvent(index, event);
    const refs = event.attachments ?? [];
    // Every ref is verified, not just the first missing one: a tampered blob fails the batch
    // even when another ref already keeps the segment interrupted.
    let attachmentsReady = true;
    for (const ref of refs) {
      if (!(yield* attachmentVerified(deps, attachmentCheck, ref))) attachmentsReady = false;
    }
    // A segment whose attachment bytes are not on H yet stays interrupted, so the saved
    // watermark never claims a message H cannot fully rebuild.
    const status: ChatHistoryStatus =
      (event.status ?? "complete") === "complete" && attachmentsReady ? "complete" : "interrupted";
    prepared.push({ event, refs, status });
  }

  return yield* deps.db.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      let inserted = 0;
      let duplicates = 0;
      let upgraded = 0;

      for (const { event, refs, status } of prepared) {
        const attachmentsJson = encodeJson(refs);
        const commandId = event.commandId ?? null;
        const messageId = event.messageId ?? null;
        const existing = yield* sql<{ readonly origin_event_id: string; readonly status: string }>`
          SELECT origin_event_id, status
          FROM bot_chat_history_segments
          WHERE chat_id = ${input.chatId}
            AND generation = ${input.generation}
            AND environment_id = ${input.environmentId}
            AND thread_id = ${input.threadId}
            AND (
              origin_event_id = ${event.originEventId}
              OR (
                ${commandId} IS NOT NULL
                AND command_id = ${commandId}
                AND ${messageId} IS NOT NULL
                AND message_id = ${messageId}
              )
            )
          LIMIT 1
        `;
        const row = existing[0];
        if (row === undefined) {
          yield* sql`
            INSERT INTO bot_chat_history_segments (
              chat_id,
              generation,
              environment_id,
              thread_id,
              origin_event_id,
              origin_seq,
              role,
              command_id,
              message_id,
              text,
              attachments_json,
              status,
              occurred_at,
              synced_at
            ) VALUES (
              ${input.chatId},
              ${input.generation},
              ${input.environmentId},
              ${input.threadId},
              ${event.originEventId},
              ${event.originSeq},
              ${event.role},
              ${commandId},
              ${messageId},
              ${event.text},
              ${attachmentsJson},
              ${status},
              ${event.occurredAt},
              ${nowIso}
            )
          `;
          inserted += 1;
          continue;
        }
        if (row.status !== "complete" && status === "complete") {
          yield* sql`
            UPDATE bot_chat_history_segments
            SET text = ${event.text},
                attachments_json = ${attachmentsJson},
                status = ${status},
                occurred_at = ${event.occurredAt},
                synced_at = ${nowIso}
            WHERE chat_id = ${input.chatId}
              AND generation = ${input.generation}
              AND environment_id = ${input.environmentId}
              AND thread_id = ${input.threadId}
              AND origin_event_id = ${row.origin_event_id}
          `;
          upgraded += 1;
          continue;
        }
        duplicates += 1;
      }

      // Another thread's numbering leaves gaps here, so a gap is never a missing message. An
      // interrupted segment of this thread is: the watermark stops before the earliest one
      // instead of jumping past a message H cannot rebuild yet.
      const incomplete = yield* sql<{ readonly min_incomplete_seq: number | null }>`
        SELECT MIN(origin_seq) AS min_incomplete_seq
        FROM bot_chat_history_segments
        WHERE chat_id = ${input.chatId}
          AND generation = ${input.generation}
          AND environment_id = ${input.environmentId}
          AND thread_id = ${input.threadId}
          AND status <> 'complete'
      `;
      const minIncompleteSeq = incomplete[0]?.min_incomplete_seq ?? null;
      const maxComplete = yield* sql<{
        readonly origin_seq: number;
        readonly origin_event_id: string;
      }>`
        SELECT origin_seq, origin_event_id
        FROM bot_chat_history_segments
        WHERE chat_id = ${input.chatId}
          AND generation = ${input.generation}
          AND environment_id = ${input.environmentId}
          AND thread_id = ${input.threadId}
          AND status = 'complete'
          AND (${minIncompleteSeq} IS NULL OR origin_seq < ${minIncompleteSeq})
        ORDER BY origin_seq DESC, origin_event_id DESC
        LIMIT 1
      `;
      const best = maxComplete[0];
      if (best !== undefined) {
        const current = yield* sql<{ readonly last_origin_seq: number }>`
          SELECT last_origin_seq
          FROM bot_chat_history_cursors
          WHERE chat_id = ${input.chatId}
            AND generation = ${input.generation}
            AND environment_id = ${input.environmentId}
            AND thread_id = ${input.threadId}
          LIMIT 1
        `;
        const currentSeq = current[0] === undefined ? -1 : Number(current[0].last_origin_seq);
        if (Number(best.origin_seq) > currentSeq) {
          yield* sql`
            INSERT INTO bot_chat_history_cursors (
              chat_id,
              generation,
              environment_id,
              thread_id,
              last_origin_seq,
              last_origin_event_id,
              updated_at
            ) VALUES (
              ${input.chatId},
              ${input.generation},
              ${input.environmentId},
              ${input.threadId},
              ${best.origin_seq},
              ${best.origin_event_id},
              ${nowIso}
            )
            ON CONFLICT (chat_id, generation, environment_id, thread_id) DO UPDATE SET
              last_origin_seq = excluded.last_origin_seq,
              last_origin_event_id = excluded.last_origin_event_id,
              updated_at = excluded.updated_at
          `;
        }
      }

      return { inserted, duplicates, upgraded };
    }),
  );
});

export const layer = (
  stateDir: string,
): Layer.Layer<
  BotChatHistoryMirror,
  PlatformError.PlatformError | MirrorStorageError,
  BotPersistence.BotDatabase | FileSystem.FileSystem | Path.Path
> =>
  Layer.effect(
    BotChatHistoryMirror,
    Effect.gen(function* () {
      const db = yield* BotPersistence.BotDatabase;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.resolve(stateDir);
      const attachmentDir = path.join(root, CHAT_ATTACHMENT_DIR_NAME);
      const stagingDir = path.join(root, CHAT_ATTACHMENT_STAGING_DIR_NAME);
      yield* fs.makeDirectory(attachmentDir, { recursive: true, mode: 0o700 });
      yield* fs.makeDirectory(stagingDir, { recursive: true, mode: 0o700 });
      yield* db.transaction(initBotChatHistoryMirrorSchema);
      const deps: MirrorDeps = { db, fs, path, attachmentDir, stagingDir };

      const getCursor = Effect.fn("BotChatHistoryMirror.getCursor")(function* (
        scope: ChatHistoryScope,
      ) {
        yield* validateScope(scope);
        const rows = yield* db.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql<CursorRow>`
              SELECT
                chat_id,
                generation,
                environment_id,
                thread_id,
                last_origin_seq,
                last_origin_event_id,
                updated_at
              FROM bot_chat_history_cursors
              WHERE chat_id = ${scope.chatId}
                AND generation = ${scope.generation}
                AND environment_id = ${scope.environmentId}
                AND thread_id = ${scope.threadId}
              LIMIT 1
            `;
          }),
        );
        const row = rows[0];
        return row === undefined
          ? Options.none<ChatHistoryCursor>()
          : Options.some(rowToCursor(row));
      });

      return BotChatHistoryMirror.of({
        attachmentDir,
        ingestRemoteEvents: Effect.fn("BotChatHistoryMirror.ingestRemoteEvents")(
          (input: IngestRemoteEventsInput) =>
            Effect.zipWith(
              runIngestRemoteEvents(deps, input),
              getCursor(input),
              (counts, cursor) =>
                ({
                  chatId: input.chatId,
                  generation: input.generation,
                  environmentId: input.environmentId,
                  threadId: input.threadId,
                  inserted: counts.inserted,
                  duplicates: counts.duplicates,
                  upgraded: counts.upgraded,
                  storedAttachments: input.attachments?.length ?? 0,
                  cursor,
                }) satisfies IngestRemoteEventsResult,
            ),
        ),
        readChatHistory: Effect.fn("BotChatHistoryMirror.readChatHistory")(
          (input: ReadChatHistoryInput) =>
            Effect.gen(function* () {
              yield* validateNonEmpty("chatId", input.chatId);
              if (input.generation !== undefined) yield* validateGeneration(input.generation);
              const rows = yield* db.transaction(
                Effect.gen(function* () {
                  const sql = yield* SqlClient.SqlClient;
                  return input.generation === undefined
                    ? yield* sql<SegmentRow>`
                        SELECT
                          chat_id,
                          generation,
                          environment_id,
                          thread_id,
                          origin_event_id,
                          origin_seq,
                          role,
                          command_id,
                          message_id,
                          text,
                          attachments_json,
                          status,
                          occurred_at,
                          synced_at
                        FROM bot_chat_history_segments
                        WHERE chat_id = ${input.chatId}
                        ORDER BY generation ASC, origin_seq ASC, origin_event_id ASC
                      `
                    : yield* sql<SegmentRow>`
                        SELECT
                          chat_id,
                          generation,
                          environment_id,
                          thread_id,
                          origin_event_id,
                          origin_seq,
                          role,
                          command_id,
                          message_id,
                          text,
                          attachments_json,
                          status,
                          occurred_at,
                          synced_at
                        FROM bot_chat_history_segments
                        WHERE chat_id = ${input.chatId} AND generation = ${input.generation}
                        ORDER BY origin_seq ASC, origin_event_id ASC
                      `;
                }),
              );
              return rows.map(rowToSegment);
            }),
        ),
        readAttachmentBlob: Effect.fn("BotChatHistoryMirror.readAttachmentBlob")((sha256: string) =>
          Effect.gen(function* () {
            const digest = yield* validateSha256("sha256", sha256);
            const bytes = yield* fs.readFile(path.join(attachmentDir, digest));
            const actual = sha256Hex(bytes);
            if (actual !== digest) {
              return yield* new BotChatHistoryAttachmentError({
                sha256: digest,
                expected: digest,
                actual,
                reason: "stored_blob_tampered",
              });
            }
            return bytes;
          }),
        ),
        getCursor: Effect.fn("BotChatHistoryMirror.getCursor")((scope: ChatHistoryScope) =>
          getCursor(scope),
        ),
      });
    }),
  );
