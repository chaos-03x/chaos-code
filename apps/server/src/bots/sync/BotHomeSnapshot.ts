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
  ) => Effect.Effect<BotHomeSnapshotManifest, SqlError.SqlError>;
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
      const stateRows = yield* sql<SnapshotStateRow>`
          SELECT bot_id, version, updated_at
          FROM bot_home_snapshot_state
          WHERE bot_id = ${botId}
          LIMIT 1
        `;
      const currentVersion = Number(stateRows[0]?.version ?? 0);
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
  botId: string,
) {
  const stateRows = yield* sql<SnapshotStateRow>`
      SELECT bot_id, version, updated_at
      FROM bot_home_snapshot_state
      WHERE bot_id = ${botId}
      LIMIT 1
    `;
  const version = Number(stateRows[0]?.version ?? 0);
  const fileRows = yield* sql<SnapshotFileRow>`
      SELECT bot_id, path, revision, sha256, bytes, updated_at
      FROM bot_home_snapshot_files
      WHERE bot_id = ${botId}
      ORDER BY path
    `;
  const files = fileRows.map(rowToSnapshotFile);
  const manifestDigest = computeManifestDigest({ botId, version, files });
  return { botId, version, files, manifestDigest } satisfies BotHomeSnapshotManifest;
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

const makeTreeWritableInternal: (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) => Effect.Effect<void, PlatformError.PlatformError> = Effect.fn(
  "BotHomeSnapshot.makeTreeWritableInternal",
)(function* (fs: FileSystem.FileSystem, path: Path.Path, root: string) {
  const stat = yield* fs.stat(root);
  if (stat.type === "Directory") {
    yield* fs.chmod(root, 0o755);
    const entries = yield* fs.readDirectory(root);
    for (const entry of entries) {
      yield* makeTreeWritableInternal(fs, path, path.join(root, entry));
    }
  } else {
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
  if (!(yield* fs.exists(root))) return;
  yield* makeTreeWritableInternal(fs, path, root).pipe(Effect.ignore);
  yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore);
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

    const attempt = Effect.gen(function* () {
      yield* fs.makeDirectory(stagingDir, { recursive: true, mode: 0o755 });
      const sortedFiles = [...manifest.files].toSorted((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
      );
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

      if (yield* fs.exists(finalDir)) {
        yield* removeTreeForce(fs, path, stagingDir);
      } else {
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
          (botId: string) => runExportSnapshotManifest(sql, botId),
        ),
        fetchBlob: Effect.fn("BotHomeSnapshot.fetchBlob")((sha256: string) =>
          runFetchBlob(fs, path, root, sha256),
        ),
      });
    }),
  );
