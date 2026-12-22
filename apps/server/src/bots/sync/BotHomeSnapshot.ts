// oxlint-disable effecttsgo/node-builtin-import -- synchronous SHA-256 blob hashing is shared with the on-disk content-addressed store.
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

import { BotEpochStaleError } from "./BotCoordinatorSwitch.ts";

export { BotEpochStaleError };

export const SNAPSHOT_MANIFEST_SCHEMA_VERSION = 1;

export class BotHomeVersionConflictError extends Schema.TaggedError<BotHomeVersionConflictError>()(
  "BotHomeVersionConflictError",
  {
    botId: Schema.String,
    path: Schema.String,
    expectedVersion: Schema.Int,
    currentVersion: Schema.Int,
  },
) {
  override get message(): string {
    return `Bot Home ${this.botId} path ${this.path} expected base version ${this.expectedVersion}, but H is at version ${this.currentVersion}.`;
  }
}

export class BotHomeDigestMismatchError extends Schema.TaggedError<BotHomeDigestMismatchError>()(
  "BotHomeDigestMismatchError",
  {
    botId: Schema.String,
    path: Schema.String,
    expected: Schema.String,
    actual: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot Home digest mismatch for ${this.botId}/${this.path} (${this.reason}): expected ${this.expected}, got ${this.actual}.`;
  }
}

export class BotHomeInvalidPathError extends Schema.TaggedError<BotHomeInvalidPathError>()(
  "BotHomeInvalidPathError",
  {
    path: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid Bot Home path ${this.path}: ${this.reason}`;
  }
}

export class BotHomeConflictUnresolvedError extends Schema.TaggedError<BotHomeConflictUnresolvedError>()(
  "BotHomeConflictUnresolvedError",
  {
    botId: Schema.String,
    paths: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `Bot Home ${this.botId} has unresolved conflicts (${this.paths.join(", ")}); resolve them before exporting a snapshot.`;
  }
}

export interface BotHomeSnapshotFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly revision: number;
}

export interface BotHomeSnapshotManifest {
  readonly botId: string;
  readonly version: number;
  readonly files: ReadonlyArray<BotHomeSnapshotFile>;
  readonly manifestDigest: string;
}

export interface CommitBotHomeFileOptions {
  readonly baseVersion: number;
  readonly epoch: number;
  readonly activeEpochCheck: Effect.Effect<void, BotEpochStaleError | SqlError.SqlError>;
}

export interface CommitBotHomeFileResult extends BotHomeSnapshotFile {
  readonly botId: string;
  readonly version: number;
}

export interface BotHomeFileWithContent extends BotHomeSnapshotFile {
  readonly botId: string;
  readonly content: string;
  readonly updatedAt: string;
}

export interface MaterializedBotHomeSnapshot {
  readonly botId: string;
  readonly version: number;
  readonly manifestDigest: string;
  readonly targetDir: string;
  readonly snapshotDir: string;
  readonly currentPath: string;
  readonly files: ReadonlyArray<string>;
}

export const sha256Hex = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const canonicalManifestPayload = (
  manifest: Omit<BotHomeSnapshotManifest, "manifestDigest">,
): string => {
  const files = [...manifest.files]
    .map((file) => ({
      path: file.path,
      sha256: file.sha256,
      bytes: file.bytes,
      revision: file.revision,
    }))
    .toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return JSON.stringify({
    schemaVersion: SNAPSHOT_MANIFEST_SCHEMA_VERSION,
    botId: manifest.botId,
    version: manifest.version,
    files,
  });
};

export const computeManifestDigest = (
  manifest: Omit<BotHomeSnapshotManifest, "manifestDigest">,
): string => sha256Hex(new TextEncoder().encode(canonicalManifestPayload(manifest)));

/**
 * Bot Home paths come from models and owners, so every write and every manifest entry is
 * checked here: a normalized relative path whose segments are ordinary file names. Traversal,
 * absolute paths, backslashes, NUL bytes and dotfiles (`.env`, `.ssh`) are refused, so a
 * snapshot can never place a file outside the directory it materializes into.
 */
export const validateBotHomePath = (
  filePath: string,
): Effect.Effect<void, BotHomeInvalidPathError> => {
  const reject = (reason: string) =>
    Effect.fail(new BotHomeInvalidPathError({ path: filePath, reason }));
  if (filePath.length === 0 || filePath.length > 1024) {
    return reject("must be a non-empty relative path under 1024 characters");
  }
  if (filePath.startsWith("/") || filePath.includes("\\") || filePath.includes("\0")) {
    return reject("must be a normalized relative path");
  }
  const segments = filePath.split("/");
  if (segments.some((part) => part === "" || part === "." || part === "..")) {
    return reject("must be a normalized relative path");
  }
  if (segments.some((part) => part.startsWith("."))) {
    return reject("must not contain hidden files or directories");
  }
  return Effect.void;
};

export const initBotHomeSnapshotSchema: Effect.Effect<
  void,
  SqlError.SqlError,
  SqlClient.SqlClient
> = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_home_snapshot_state (
      bot_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_home_snapshot_files (
      bot_id TEXT NOT NULL,
      path TEXT NOT NULL,
      revision INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, path)
    )
  `;
});

export interface BotHomeSnapshotShape {
  readonly commitFile: (
    botId: string,
    path: string,
    content: string | Uint8Array,
    options: CommitBotHomeFileOptions,
  ) => Effect.Effect<
    CommitBotHomeFileResult,
    | BotHomeVersionConflictError
    | BotHomeDigestMismatchError
    | BotHomeInvalidPathError
    | BotEpochStaleError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  /**
   * Stores content that was already committed to the authoritative `bot_home_files` table,
   * without a baseVersion or coordinator epoch precondition, so snapshot exports include it.
   * Re-syncing identical content is a no-op.
   */
  readonly syncFile: (
    botId: string,
    path: string,
    content: string | Uint8Array,
  ) => Effect.Effect<
    CommitBotHomeFileResult,
    | BotHomeDigestMismatchError
    | BotHomeInvalidPathError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  readonly readFile: (
    botId: string,
    path: string,
  ) => Effect.Effect<
    Options.Option<BotHomeFileWithContent>,
    | BotHomeDigestMismatchError
    | BotHomeInvalidPathError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  readonly exportSnapshotManifest: (
    botId: string,
  ) => Effect.Effect<
    BotHomeSnapshotManifest,
    | BotHomeConflictUnresolvedError
    | BotHomeDigestMismatchError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  readonly fetchBlob: (
    sha256: string,
  ) => Effect.Effect<Uint8Array, BotHomeDigestMismatchError | PlatformError.PlatformError>;
  readonly blobDir: string;
}

export class BotHomeSnapshot extends Context.Service<BotHomeSnapshot, BotHomeSnapshotShape>()(
  "t3/bots/sync/BotHomeSnapshot",
) {}

interface SnapshotStateRow {
  readonly bot_id: string;
  readonly version: number;
  readonly updated_at: string;
}

interface SnapshotFileRow {
  readonly bot_id: string;
  readonly path: string;
  readonly revision: number;
  readonly sha256: string;
  readonly bytes: number;
  readonly updated_at: string;
}

const rowToSnapshotFile = (row: SnapshotFileRow): BotHomeSnapshotFile => ({
  path: row.path,
  sha256: row.sha256,
  bytes: Number(row.bytes),
  revision: Number(row.revision),
});

const tableExists = Effect.fn("BotHomeSnapshot.tableExists")(function* (
  sql: SqlClient.SqlClient,
  table: string,
) {
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `;
  return rows.length > 0;
});

const tableColumns = Effect.fn("BotHomeSnapshot.tableColumns")(function* (
  sql: SqlClient.SqlClient,
  table: string,
) {
  const rows = yield* sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`;
  return new Set(rows.map((row) => row.name));
});

const readCurrentHomeVersion = Effect.fn("BotHomeSnapshot.readCurrentHomeVersion")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  let version = 0;
  if (yield* tableExists(sql, "bot_home_snapshot_state")) {
    const rows = yield* sql<{ readonly version: number }>`
      SELECT version FROM bot_home_snapshot_state WHERE bot_id = ${botId} LIMIT 1
    `;
    version = Math.max(version, Number(rows[0]?.version ?? 0));
  }
  if (yield* tableExists(sql, "bots")) {
    const columns = yield* tableColumns(sql, "bots");
    if (columns.has("home_version")) {
      const rows = yield* sql<{ readonly home_version: number | null }>`
        SELECT home_version FROM bots WHERE bot_id = ${botId} LIMIT 1
      `;
      version = Math.max(version, Number(rows[0]?.home_version ?? 0));
    }
  }
  if (yield* tableExists(sql, "bot_home_files")) {
    const columns = yield* tableColumns(sql, "bot_home_files");
    if (columns.has("revision")) {
      const rows = yield* sql<{ readonly max_revision: number | null }>`
        SELECT MAX(revision) AS max_revision FROM bot_home_files WHERE bot_id = ${botId}
      `;
      version = Math.max(version, Number(rows[0]?.max_revision ?? 0));
    }
  }
  return Number.isFinite(version) ? version : 0;
});

const writeAuthoritativeBotHomeFile = Effect.fn("BotHomeSnapshot.writeAuthoritativeBotHomeFile")(
  function* (
    sql: SqlClient.SqlClient,
    botId: string,
    filePath: string,
    contentText: string,
    nowIso: string,
    revision: number,
    sha256: string,
    byteLength: number,
  ) {
    const columns = yield* tableColumns(sql, "bot_home_files");
    const hasRevision = columns.has("revision");
    const hasSha = columns.has("sha256");
    const hasBytes = columns.has("bytes");
    if (hasRevision && hasSha && hasBytes) {
      yield* sql`
      INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision, sha256, bytes)
      VALUES (
        ${botId},
        ${filePath},
        ${contentText},
        ${nowIso},
        ${revision},
        ${sha256},
        ${byteLength}
      )
      ON CONFLICT(bot_id, path) DO UPDATE SET
        content = excluded.content,
        updated_at = excluded.updated_at,
        revision = excluded.revision,
        sha256 = excluded.sha256,
        bytes = excluded.bytes
    `;
      return;
    }
    if (hasRevision) {
      yield* sql`
      INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
      VALUES (${botId}, ${filePath}, ${contentText}, ${nowIso}, ${revision})
      ON CONFLICT(bot_id, path) DO UPDATE SET
        content = excluded.content,
        updated_at = excluded.updated_at,
        revision = excluded.revision
    `;
      return;
    }
    yield* sql`
    INSERT INTO bot_home_files (bot_id, path, content, updated_at)
    VALUES (${botId}, ${filePath}, ${contentText}, ${nowIso})
    ON CONFLICT(bot_id, path) DO UPDATE SET
      content = excluded.content,
      updated_at = excluded.updated_at
  `;
  },
);

const writeBlobAtomic = Effect.fn("BotHomeSnapshot.writeBlobAtomic")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
  sha256: string,
  bytes: Uint8Array,
) {
  const blobsDir = path.join(blobDir, "blobs");
  const tmpDir = path.join(blobDir, "tmp");
  yield* fs.makeDirectory(blobsDir, { recursive: true });
  yield* fs.makeDirectory(tmpDir, { recursive: true });
  const target = path.join(blobsDir, sha256);
  if (yield* fs.exists(target)) {
    const existing = yield* fs.readFile(target);
    const actual = sha256Hex(existing);
    if (actual !== sha256) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: sha256,
        expected: sha256,
        actual,
        reason: "stored_blob_tampered",
      });
    }
    return;
  }
  const tmpPath = path.join(tmpDir, `${sha256}-${NodeCrypto.randomUUID()}.tmp`);
  yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(tmpPath, { flag: "wx", mode: 0o600 });
      yield* file.writeAll(bytes);
      yield* file.sync;
    }),
  ).pipe(Effect.onError(() => fs.remove(tmpPath, { force: true }).pipe(Effect.ignore)));
  yield* fs.chmod(tmpPath, 0o444);
  yield* fs.rename(tmpPath, target);
  const written = yield* fs.readFile(target);
  const actual = sha256Hex(written);
  if (actual !== sha256 || written.byteLength !== bytes.byteLength) {
    return yield* new BotHomeDigestMismatchError({
      botId,
      path: sha256,
      expected: sha256,
      actual,
      reason: "blob_verify_after_rename",
    });
  }
});

const runCommitFile = Effect.fn("BotHomeSnapshot.runCommitFile")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
  filePath: string,
  content: string | Uint8Array,
  options: CommitBotHomeFileOptions,
) {
  yield* validateBotHomePath(filePath);
  if (!Number.isInteger(options.baseVersion) || options.baseVersion < 0) {
    return yield* new BotHomeVersionConflictError({
      botId,
      path: filePath,
      expectedVersion: options.baseVersion,
      currentVersion: 0,
    });
  }
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const sha256 = sha256Hex(bytes);
  yield* writeBlobAtomic(fs, path, blobDir, botId, sha256, bytes);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* options.activeEpochCheck;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const currentVersion = yield* readCurrentHomeVersion(sql, botId);
      if (currentVersion !== options.baseVersion) {
        return yield* new BotHomeVersionConflictError({
          botId,
          path: filePath,
          expectedVersion: options.baseVersion,
          currentVersion,
        });
      }
      const revision = currentVersion + 1;
      yield* sql`
          INSERT INTO bot_home_snapshot_state (bot_id, version, updated_at)
          VALUES (${botId}, ${revision}, ${nowIso})
          ON CONFLICT(bot_id) DO UPDATE SET
            version = excluded.version,
            updated_at = excluded.updated_at
        `;
      yield* sql`
          INSERT INTO bot_home_snapshot_files (
            bot_id, path, revision, sha256, bytes, updated_at
          )
          VALUES (${botId}, ${filePath}, ${revision}, ${sha256}, ${bytes.byteLength}, ${nowIso})
          ON CONFLICT(bot_id, path) DO UPDATE SET
            revision = excluded.revision,
            sha256 = excluded.sha256,
            bytes = excluded.bytes,
            updated_at = excluded.updated_at
        `;
      if (yield* tableExists(sql, "bot_home_files")) {
        const contentText = typeof content === "string" ? content : new TextDecoder().decode(bytes);
        yield* writeAuthoritativeBotHomeFile(
          sql,
          botId,
          filePath,
          contentText,
          nowIso,
          revision,
          sha256,
          bytes.byteLength,
        );
      }
      return {
        botId,
        path: filePath,
        sha256,
        bytes: bytes.byteLength,
        revision,
        version: revision,
      } satisfies CommitBotHomeFileResult;
    }),
  );
});

const runSyncFile = Effect.fn("BotHomeSnapshot.runSyncFile")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
  filePath: string,
  content: string | Uint8Array,
) {
  yield* validateBotHomePath(filePath);
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const sha256 = sha256Hex(bytes);
  yield* writeBlobAtomic(fs, path, blobDir, botId, sha256, bytes);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existingRows = yield* sql<SnapshotFileRow>`
        SELECT bot_id, path, revision, sha256, bytes, updated_at
        FROM bot_home_snapshot_files
        WHERE bot_id = ${botId} AND path = ${filePath}
        LIMIT 1
      `;
      const existing = existingRows[0];
      const stateRows = yield* sql<SnapshotStateRow>`
        SELECT bot_id, version, updated_at
        FROM bot_home_snapshot_state
        WHERE bot_id = ${botId}
        LIMIT 1
      `;
      const currentVersion = Number(stateRows[0]?.version ?? 0);
      if (
        existing !== undefined &&
        existing.sha256 === sha256 &&
        Number(existing.bytes) === bytes.byteLength
      ) {
        return {
          botId,
          path: filePath,
          sha256,
          bytes: bytes.byteLength,
          revision: Number(existing.revision),
          version: currentVersion,
        } satisfies CommitBotHomeFileResult;
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const revision = currentVersion + 1;
      yield* sql`
        INSERT INTO bot_home_snapshot_state (bot_id, version, updated_at)
        VALUES (${botId}, ${revision}, ${nowIso})
        ON CONFLICT(bot_id) DO UPDATE SET
          version = excluded.version,
          updated_at = excluded.updated_at
      `;
      yield* sql`
        INSERT INTO bot_home_snapshot_files (
          bot_id, path, revision, sha256, bytes, updated_at
        )
        VALUES (${botId}, ${filePath}, ${revision}, ${sha256}, ${bytes.byteLength}, ${nowIso})
        ON CONFLICT(bot_id, path) DO UPDATE SET
          revision = excluded.revision,
          sha256 = excluded.sha256,
          bytes = excluded.bytes,
          updated_at = excluded.updated_at
      `;
      return {
        botId,
        path: filePath,
        sha256,
        bytes: bytes.byteLength,
        revision,
        version: revision,
      } satisfies CommitBotHomeFileResult;
    }),
  );
});

const runReadFile = Effect.fn("BotHomeSnapshot.runReadFile")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
  filePath: string,
) {
  yield* validateBotHomePath(filePath);
  const rows = yield* sql<SnapshotFileRow>`
      SELECT bot_id, path, revision, sha256, bytes, updated_at
      FROM bot_home_snapshot_files
      WHERE bot_id = ${botId} AND path = ${filePath}
      LIMIT 1
    `;
  const row = rows[0];
  if (row === undefined) {
    return Options.none<BotHomeFileWithContent>();
  }
  const blobPath = path.join(blobDir, "blobs", row.sha256);
  const bytes = yield* fs.readFile(blobPath);
  const actual = sha256Hex(bytes);
  if (actual !== row.sha256 || bytes.byteLength !== Number(row.bytes)) {
    return yield* new BotHomeDigestMismatchError({
      botId,
      path: row.path,
      expected: row.sha256,
      actual,
      reason: "read_blob_mismatch",
    });
  }
  return Options.some({
    ...rowToSnapshotFile(row),
    botId,
    content: new TextDecoder().decode(bytes),
    updatedAt: row.updated_at,
  });
});

const runExportSnapshotManifest = Effect.fn("BotHomeSnapshot.runExportSnapshotManifest")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
) {
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      if (yield* tableExists(sql, "bot_home_conflicts")) {
        const conflictRows = yield* sql<{ readonly path: string }>`
          SELECT path
          FROM bot_home_conflicts
          WHERE bot_id = ${botId} AND resolved = 0
          ORDER BY path ASC
        `;
        if (conflictRows.length > 0) {
          return yield* new BotHomeConflictUnresolvedError({
            botId,
            paths: conflictRows.map((row) => row.path),
          });
        }
      }
      const filesByPath = new Map<string, BotHomeSnapshotFile>();
      if (yield* tableExists(sql, "bot_home_files")) {
        const columns = yield* tableColumns(sql, "bot_home_files");
        const rows = columns.has("revision")
          ? yield* sql<{
              readonly path: string;
              readonly content: string;
              readonly revision: number;
            }>`
              SELECT path, content, revision
              FROM bot_home_files
              WHERE bot_id = ${botId}
              ORDER BY path ASC
            `
          : yield* sql<{
              readonly path: string;
              readonly content: string;
              readonly revision: number;
            }>`
              SELECT path, content, 0 AS revision
              FROM bot_home_files
              WHERE bot_id = ${botId}
              ORDER BY path ASC
            `;
        for (const row of rows) {
          const content = typeof row.content === "string" ? row.content : String(row.content ?? "");
          const bytes = new TextEncoder().encode(content);
          const sha256 = sha256Hex(bytes);
          yield* writeBlobAtomic(fs, path, blobDir, botId, sha256, bytes);
          filesByPath.set(row.path, {
            path: row.path,
            sha256,
            bytes: bytes.byteLength,
            revision: Number(row.revision ?? 0),
          });
        }
      }
      if (yield* tableExists(sql, "bot_home_snapshot_files")) {
        const fileRows = yield* sql<SnapshotFileRow>`
          SELECT bot_id, path, revision, sha256, bytes, updated_at
          FROM bot_home_snapshot_files
          WHERE bot_id = ${botId}
          ORDER BY path ASC
        `;
        for (const row of fileRows) {
          if (filesByPath.has(row.path)) continue;
          filesByPath.set(row.path, rowToSnapshotFile(row));
        }
      }
      const files = [...filesByPath.values()].toSorted((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
      );
      const maxFileRevision = files.reduce((max, file) => Math.max(max, file.revision), 0);
      const version = Math.max(yield* readCurrentHomeVersion(sql, botId), maxFileRevision);
      const manifestDigest = computeManifestDigest({ botId, version, files });
      return { botId, version, files, manifestDigest } satisfies BotHomeSnapshotManifest;
    }),
  );
});

const runFetchBlob = Effect.fn("BotHomeSnapshot.runFetchBlob")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  sha256: string,
) {
  const blobPath = path.join(blobDir, "blobs", sha256);
  const bytes = yield* fs.readFile(blobPath);
  const actual = sha256Hex(bytes);
  if (actual !== sha256) {
    return yield* new BotHomeDigestMismatchError({
      botId: "",
      path: sha256,
      expected: sha256,
      actual,
      reason: "fetch_blob_mismatch",
    });
  }
  return bytes;
});

const collectDirectories: (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) => Effect.Effect<Array<string>, PlatformError.PlatformError> = Effect.fn(
  "BotHomeSnapshot.collectDirectories",
)(function* (fs: FileSystem.FileSystem, path: Path.Path, root: string) {
  const directories: Array<string> = [root];
  const entries = yield* fs.readDirectory(root);
  for (const entry of entries) {
    const entryPath = path.join(root, entry);
    const stat = yield* fs.stat(entryPath);
    if (stat.type === "Directory") {
      directories.push(...(yield* collectDirectories(fs, path, entryPath)));
    }
  }
  return directories;
});

const lstatIfExists = (
  fs: FileSystem.FileSystem,
  target: string,
): Effect.Effect<FileSystem.File.Info | null, never> =>
  fs.lstat(target).pipe(
    Effect.map((info) => info as FileSystem.File.Info | null),
    Effect.orElseSucceed(() => null),
  );

const makeTreeWritableInternal: (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) => Effect.Effect<void, PlatformError.PlatformError> = Effect.fn(
  "BotHomeSnapshot.makeTreeWritableInternal",
)(function* (fs: FileSystem.FileSystem, path: Path.Path, root: string) {
  const info = yield* lstatIfExists(fs, root);
  if (info === null) return;
  if (info.type === "SymbolicLink") return;
  if (info.type === "Directory") {
    yield* fs.chmod(root, 0o755);
    const entries = yield* fs.readDirectory(root);
    for (const entry of entries) {
      yield* makeTreeWritableInternal(fs, path, path.join(root, entry));
    }
  } else if (info.type === "File") {
    yield* fs.chmod(root, 0o644);
  }
});

const makeSnapshotTreeWritableFn = Effect.fn("BotHomeSnapshot.makeSnapshotTreeWritable")(function* (
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(root))) return;
  yield* makeTreeWritableInternal(fs, path, root);
});

export const makeSnapshotTreeWritable = (
  root: string,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  makeSnapshotTreeWritableFn(root).pipe(Effect.ignore);

const removeTreeForce = Effect.fn("BotHomeSnapshot.removeTreeForce")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) {
  if ((yield* lstatIfExists(fs, root)) === null) return;
  yield* makeTreeWritableInternal(fs, path, root).pipe(Effect.ignore);
  yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore);
});

const expectedSnapshotDirectories = (
  files: ReadonlyArray<BotHomeSnapshotFile>,
): ReadonlySet<string> => {
  const directories = new Set<string>();
  for (const file of files) {
    const parts = file.path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      directories.add(parts.slice(0, index).join("/"));
    }
  }
  return directories;
};

const validateSnapshotDir = Effect.fn("BotHomeSnapshot.validateSnapshotDir")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  snapshotDir: string,
  manifest: BotHomeSnapshotManifest,
) {
  const rootInfo = yield* lstatIfExists(fs, snapshotDir);
  if (rootInfo === null || rootInfo.type !== "Directory" || (rootInfo.mode & 0o222) !== 0) {
    return false;
  }
  const rootReal = yield* fs
    .realPath(snapshotDir)
    .pipe(Effect.orElseSucceed((): string | null => null));
  if (rootReal === null) return false;

  const expectedFiles = new Map(manifest.files.map((entry) => [entry.path, entry] as const));
  const expectedDirectories = expectedSnapshotDirectories(manifest.files);
  const actualFiles = new Set<string>();
  const actualDirectories = new Set<string>();
  const pending: Array<{ readonly absolute: string; readonly relative: string }> = [
    { absolute: snapshotDir, relative: "" },
  ];

  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    const names = yield* fs
      .readDirectory(current.absolute)
      .pipe(Effect.orElseSucceed((): Array<string> | null => null));
    if (names === null) return false;
    for (const name of names) {
      const absolute = path.join(current.absolute, name);
      const relative = current.relative.length === 0 ? name : `${current.relative}/${name}`;
      const info = yield* lstatIfExists(fs, absolute);
      if (info === null) return false;
      if (info.type === "SymbolicLink") return false;
      if ((info.mode & 0o222) !== 0) return false;
      const entryReal = yield* fs
        .realPath(absolute)
        .pipe(Effect.orElseSucceed((): string | null => null));
      if (entryReal === null) return false;
      const relativeToRoot = path.relative(rootReal, entryReal);
      if (
        relativeToRoot.length === 0 ||
        relativeToRoot === ".." ||
        relativeToRoot.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeToRoot)
      ) {
        return false;
      }
      if (info.type === "Directory") {
        if (!expectedDirectories.has(relative) || actualDirectories.has(relative)) return false;
        actualDirectories.add(relative);
        pending.push({ absolute, relative });
        continue;
      }
      if (info.type !== "File") return false;
      const expected = expectedFiles.get(relative);
      if (expected === undefined || actualFiles.has(relative)) return false;
      const bytes = yield* fs
        .readFile(absolute)
        .pipe(Effect.orElseSucceed((): Uint8Array | null => null));
      if (bytes === null) return false;
      if (bytes.byteLength !== expected.bytes || sha256Hex(bytes) !== expected.sha256) {
        return false;
      }
      actualFiles.add(relative);
    }
  }

  return (
    actualFiles.size === expectedFiles.size &&
    actualDirectories.size === expectedDirectories.size &&
    [...expectedFiles.keys()].every((entryPath) => actualFiles.has(entryPath))
  );
});

export const materializeReadOnlySnapshot = Effect.fn("BotHomeSnapshot.materializeReadOnlySnapshot")(
  function* <E, R>(
    targetDir: string,
    manifest: BotHomeSnapshotManifest,
    fetchBlob: (sha256: string) => Effect.Effect<Uint8Array, E, R>,
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const expectedDigest = computeManifestDigest({
      botId: manifest.botId,
      version: manifest.version,
      files: manifest.files,
    });
    if (expectedDigest !== manifest.manifestDigest) {
      return yield* new BotHomeDigestMismatchError({
        botId: manifest.botId,
        path: "<manifest>",
        expected: expectedDigest,
        actual: manifest.manifestDigest,
        reason: "manifest_digest_mismatch",
      });
    }
    const seenPaths = new Set<string>();
    for (const entry of manifest.files) {
      yield* validateBotHomePath(entry.path).pipe(
        Effect.mapError(
          (error) =>
            new BotHomeDigestMismatchError({
              botId: manifest.botId,
              path: entry.path,
              expected: "valid_bot_home_path",
              actual: error.reason,
              reason: "invalid_manifest_path",
            }),
        ),
      );
      if (seenPaths.has(entry.path)) {
        return yield* new BotHomeDigestMismatchError({
          botId: manifest.botId,
          path: entry.path,
          expected: "unique_path",
          actual: "duplicate",
          reason: "duplicate_manifest_path",
        });
      }
      seenPaths.add(entry.path);
    }

    const resolvedTarget = path.resolve(targetDir);
    const snapshotName = `v${manifest.version}-${manifest.manifestDigest.slice(0, 16)}`;
    const finalDir = path.join(resolvedTarget, snapshotName);
    const stagingDir = path.join(
      resolvedTarget,
      `.staging-${snapshotName}-${NodeCrypto.randomUUID()}`,
    );
    const currentLink = path.join(resolvedTarget, "current");
    const tmpLink = path.join(resolvedTarget, `.current-${NodeCrypto.randomUUID()}`);

    yield* fs.makeDirectory(resolvedTarget, { recursive: true, mode: 0o755 });

    const sortedFiles = [...manifest.files].toSorted((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
    const finalDirExists = (yield* lstatIfExists(fs, finalDir)) !== null;
    const cachedValid = finalDirExists
      ? yield* validateSnapshotDir(fs, path, finalDir, manifest)
      : false;

    const attempt = Effect.gen(function* () {
      if (!cachedValid) {
        if ((yield* lstatIfExists(fs, finalDir)) !== null) {
          yield* removeTreeForce(fs, path, finalDir);
        }
        yield* fs.makeDirectory(stagingDir, { recursive: true, mode: 0o755 });
        for (const entry of sortedFiles) {
          const bytes = yield* fetchBlob(entry.sha256);
          const actualDigest = sha256Hex(bytes);
          if (bytes.byteLength !== entry.bytes || actualDigest !== entry.sha256) {
            return yield* new BotHomeDigestMismatchError({
              botId: manifest.botId,
              path: entry.path,
              expected: entry.sha256,
              actual: actualDigest,
              reason:
                bytes.byteLength !== entry.bytes ? "blob_size_mismatch" : "blob_digest_mismatch",
            });
          }
          const relativeParts = entry.path.split("/");
          const destination = path.join(stagingDir, ...relativeParts);
          yield* fs.makeDirectory(path.dirname(destination), { recursive: true, mode: 0o755 });
          yield* fs.writeFile(destination, bytes, { mode: 0o444 });
          yield* fs.chmod(destination, 0o444);
        }

        const directories = yield* collectDirectories(fs, path, stagingDir);
        for (const directory of directories.toSorted((left, right) => right.length - left.length)) {
          yield* fs.chmod(directory, 0o555);
        }
        const stagedValid = yield* validateSnapshotDir(fs, path, stagingDir, manifest);
        if (!stagedValid) {
          return yield* new BotHomeDigestMismatchError({
            botId: manifest.botId,
            path: "<staging>",
            expected: manifest.manifestDigest,
            actual: "invalid_staged_tree",
            reason: "staged_snapshot_verification_failed",
          });
        }
        yield* fs.rename(stagingDir, finalDir);
      }

      yield* fs.symlink(snapshotName, tmpLink);
      yield* fs.rename(tmpLink, currentLink);

      return {
        botId: manifest.botId,
        version: manifest.version,
        manifestDigest: manifest.manifestDigest,
        targetDir: resolvedTarget,
        snapshotDir: finalDir,
        currentPath: currentLink,
        files: sortedFiles.map((entry) => entry.path),
      } satisfies MaterializedBotHomeSnapshot;
    });

    return yield* attempt.pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* removeTreeForce(fs, path, stagingDir);
          if (yield* fs.exists(tmpLink)) {
            yield* fs.remove(tmpLink, { force: true }).pipe(Effect.ignore);
          }
        }).pipe(Effect.ignore),
      ),
    );
  },
);

export const layer = (
  blobDir: string,
): Layer.Layer<
  BotHomeSnapshot,
  SqlError.SqlError | PlatformError.PlatformError,
  SqlClient.SqlClient | FileSystem.FileSystem | Path.Path
> =>
  Layer.effect(
    BotHomeSnapshot,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.resolve(blobDir);
      yield* fs.makeDirectory(path.join(root, "blobs"), { recursive: true });
      yield* fs.makeDirectory(path.join(root, "tmp"), { recursive: true });
      yield* initBotHomeSnapshotSchema.pipe(Effect.provideService(SqlClient.SqlClient, sql));
      return BotHomeSnapshot.of({
        blobDir: root,
        commitFile: Effect.fn("BotHomeSnapshot.commitFile")(
          (
            botId: string,
            filePath: string,
            content: string | Uint8Array,
            options: CommitBotHomeFileOptions,
          ) => runCommitFile(sql, fs, path, root, botId, filePath, content, options),
        ),
        syncFile: Effect.fn("BotHomeSnapshot.syncFile")(
          (botId: string, filePath: string, content: string | Uint8Array) =>
            runSyncFile(sql, fs, path, root, botId, filePath, content),
        ),
        readFile: Effect.fn("BotHomeSnapshot.readFile")((botId: string, filePath: string) =>
          runReadFile(sql, fs, path, root, botId, filePath),
        ),
        exportSnapshotManifest: Effect.fn("BotHomeSnapshot.exportSnapshotManifest")(
          (botId: string) => runExportSnapshotManifest(sql, fs, path, root, botId),
        ),
        fetchBlob: Effect.fn("BotHomeSnapshot.fetchBlob")((sha256: string) =>
          runFetchBlob(fs, path, root, sha256),
        ),
      });
    }),
  );
