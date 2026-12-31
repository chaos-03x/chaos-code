// oxlint-disable effecttsgo/node-builtin-import -- SQLite snapshots, fsync-backed atomic writes and content-addressed blob copies need Node's fs/sqlite APIs.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";

export const BOT_BACKUP_FORMAT = "t3-bot-backup" as const;
export const BOT_BACKUP_MANIFEST_VERSION = 1;
export const BOT_BACKUP_DB_FILENAME = "bots.sqlite";

const BOT_BACKUP_RELEASES_DIRNAME = "releases";
const BOT_BACKUP_CURRENT_FILENAME = "current.json";
const BOT_BACKUP_CURRENT_FORMAT = "t3-bot-backup-current" as const;
const BOT_BACKUP_CURRENT_VERSION = 1;

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const RELEASE_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const TABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Outbox statuses that could still reach a target if replayed after a restore. */
export const BOT_POST_RESTORE_FROZEN_OUTBOX_ERROR =
  "Frozen after backup restore; inspect target before retrying";
const IN_FLIGHT_OUTBOX_STATUSES_SQL = "('pending', 'claimed', 'dispatched_unknown')";
const IN_FLIGHT_AUTOMATION_RUN_STATUSES_SQL = "('pending', 'dispatching', 'dispatched')";
/** Placeholder coordinator owner on a restored bot until its owner reconfirms the epoch. */
export const BOT_POST_RESTORE_RECONFIRM_MACHINE_ID = "restore-pending";
export const BOT_POST_RESTORE_FROZEN_AUTOMATION_ERROR =
  "Frozen after backup restore; requires coordinator reconfirmation";

export class BotBackupError extends Schema.TaggedError<BotBackupError>()("BotBackupError", {
  operation: Schema.String,
  detail: Schema.String,
  path: Schema.optional(Schema.String),
}) {
  override get message(): string {
    return `Bot backup ${this.operation} failed${this.path === undefined ? "" : ` for ${this.path}`}: ${this.detail}`;
  }
}

const isBotBackupError = Schema.is(BotBackupError);

export interface BotBackupDbEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly schemaVersion: number;
}

export interface BotBackupBlobEntry {
  readonly sha256: string;
  readonly bytes: number;
}

export interface BotBackupManifest {
  readonly format: typeof BOT_BACKUP_FORMAT;
  readonly manifestVersion: number;
  readonly createdAt: string;
  readonly db: BotBackupDbEntry;
  readonly blobs: ReadonlyArray<BotBackupBlobEntry>;
  readonly manifestDigest: string;
}

export interface CreateBotBackupOptions {
  readonly sourceDbPath: string;
  readonly blobDir: string;
  readonly backupDir: string;
}

export interface BotBackupVerification {
  readonly backupDir: string;
  readonly manifest: BotBackupManifest;
  readonly dbPath: string;
}

export interface RestoreBotBackupOptions {
  readonly backupDir: string;
  readonly targetDbPath: string;
  readonly targetBlobDir: string;
  /**
   * Maintenance restores must never auto-replay outbound actions captured in the backup.
   * Defaults to `true`; restored in-flight rows become `frozen_unknown` for review.
   */
  readonly freezePendingOutbound?: boolean | undefined;
  /** Test seam invoked after files are swapped and before the post-swap integrity check. */
  readonly afterSwap?: (targets: {
    readonly targetDbPath: string;
    readonly targetBlobDir: string;
  }) => void | Promise<void>;
}

export interface BotBackupRestoreResult {
  readonly backupDir: string;
  readonly targetDbPath: string;
  readonly targetBlobDir: string;
  readonly manifest: BotBackupManifest;
  readonly prevDbPath: string | null;
  readonly prevBlobDir: string | null;
  readonly restoredBlobs: number;
  /** Restored pending/claimed/dispatched_unknown outbox rows transitioned to `frozen_unknown`. */
  readonly frozenOutboxCount: number;
  /** Path of the preserved pre-restore state, kept for rollback until an operator retires it. */
  readonly previousBackupPath: string | null;
}

const sha256Bytes = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const isNotFoundError = (cause: unknown): boolean => {
  if (typeof cause !== "object" || cause === null || !("code" in cause)) return false;
  const code = (cause as { readonly code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
};

const pathExists = async (target: string): Promise<boolean> => {
  try {
    await NodeFSP.stat(target);
    return true;
  } catch (cause) {
    if (isNotFoundError(cause)) return false;
    throw cause;
  }
};

const removePath = async (target: string): Promise<void> => {
  await NodeFSP.rm(target, { recursive: true, force: true });
};

const fsyncFile = async (target: string): Promise<void> => {
  const handle = await NodeFSP.open(target, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const fsyncDirectory = async (directory: string): Promise<void> => {
  try {
    const handle = await NodeFSP.open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Directory fsync is unavailable on some platforms; the file itself was already synced.
  }
};

const writeFileAtomic = async (target: string, data: string | Uint8Array, mode: number) => {
  const tmpPath = `${target}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    await NodeFSP.writeFile(tmpPath, data, { mode });
    await NodeFSP.chmod(tmpPath, mode);
    await fsyncFile(tmpPath);
    await NodeFSP.rename(tmpPath, target);
    await fsyncDirectory(NodePath.dirname(target));
  } catch (cause) {
    await removePath(tmpPath).catch(() => undefined);
    throw cause;
  }
};

const sqliteStringLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const readSchemaVersion = (db: NodeSqlite.DatabaseSync, operation: string): number => {
  const migrationTable = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bot_schema_migrations'",
    )
    .get();
  if (migrationTable === undefined) {
    throw new BotBackupError({
      operation,
      detail: "Database is missing the bot_schema_migrations table.",
    });
  }
  const row = db.prepare("SELECT MAX(version) AS version FROM bot_schema_migrations").get();
  const version = Number(row?.version);
  if (!Number.isInteger(version) || version < 1) {
    throw new BotBackupError({
      operation,
      detail: "Database has no applied bot schema migrations.",
    });
  }
  return version;
};

const verifySqliteSnapshot = (
  dbPath: string,
  expectedSchemaVersion: number,
  operation: string,
): void => {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  } catch (cause) {
    throw new BotBackupError({
      operation,
      detail: `SQLite database could not be opened: ${errorMessage(cause)}`,
      path: dbPath,
    });
  }
  try {
    const integrityRows = db.prepare("PRAGMA integrity_check").all();
    const integrity = integrityRows[0]?.integrity_check;
    if (integrity !== "ok") {
      throw new BotBackupError({
        operation,
        detail: `SQLite integrity check failed: ${String(integrity)}`,
        path: dbPath,
      });
    }
    const actualSchemaVersion = readSchemaVersion(db, operation);
    if (actualSchemaVersion !== expectedSchemaVersion) {
      throw new BotBackupError({
        operation,
        detail: `Database schema version ${actualSchemaVersion} does not match expected ${expectedSchemaVersion}.`,
        path: dbPath,
      });
    }
  } finally {
    db.close();
  }
};

const manifestDigestPayload = (manifest: Omit<BotBackupManifest, "manifestDigest">) =>
  JSON.stringify({
    format: manifest.format,
    manifestVersion: manifest.manifestVersion,
    createdAt: manifest.createdAt,
    db: {
      path: manifest.db.path,
      sha256: manifest.db.sha256,
      bytes: manifest.db.bytes,
      schemaVersion: manifest.db.schemaVersion,
    },
    blobs: [...manifest.blobs]
      .toSorted((left, right) =>
        left.sha256 < right.sha256 ? -1 : left.sha256 > right.sha256 ? 1 : 0,
      )
      .map((blob) => ({ sha256: blob.sha256, bytes: blob.bytes })),
  });

export const computeBackupManifestDigest = (
  manifest: Omit<BotBackupManifest, "manifestDigest">,
): string => sha256Bytes(new TextEncoder().encode(manifestDigestPayload(manifest)));

const parseBackupManifest = (raw: string, manifestPath: string): BotBackupManifest => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: `manifest.json is not valid JSON: ${errorMessage(cause)}`,
      path: manifestPath,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json must be a JSON object.",
      path: manifestPath,
    });
  }
  const record = parsed as Record<string, unknown>;
  if (record.format !== BOT_BACKUP_FORMAT) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: `Unsupported backup format ${JSON.stringify(record.format)}.`,
      path: manifestPath,
    });
  }
  if (record.manifestVersion !== BOT_BACKUP_MANIFEST_VERSION) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: `Unsupported manifest version ${JSON.stringify(record.manifestVersion)}; expected ${BOT_BACKUP_MANIFEST_VERSION}.`,
      path: manifestPath,
    });
  }
  if (typeof record.createdAt !== "string" || record.createdAt.length === 0) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json is missing createdAt.",
      path: manifestPath,
    });
  }
  const db = record.db;
  if (typeof db !== "object" || db === null || Array.isArray(db)) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json is missing db metadata.",
      path: manifestPath,
    });
  }
  const dbRecord = db as Record<string, unknown>;
  if (dbRecord.path !== BOT_BACKUP_DB_FILENAME) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: `Unsupported database path ${JSON.stringify(dbRecord.path)}.`,
      path: manifestPath,
    });
  }
  if (typeof dbRecord.sha256 !== "string" || !SHA256_PATTERN.test(dbRecord.sha256)) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json has an invalid database digest.",
      path: manifestPath,
    });
  }
  if (
    typeof dbRecord.bytes !== "number" ||
    !Number.isInteger(dbRecord.bytes) ||
    dbRecord.bytes < 0
  ) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json has an invalid database size.",
      path: manifestPath,
    });
  }
  if (
    typeof dbRecord.schemaVersion !== "number" ||
    !Number.isInteger(dbRecord.schemaVersion) ||
    dbRecord.schemaVersion < 1
  ) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json has an invalid database schema version.",
      path: manifestPath,
    });
  }
  if (!Array.isArray(record.blobs)) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json is missing the blobs list.",
      path: manifestPath,
    });
  }
  const seenBlobs = new Set<string>();
  const blobs: Array<BotBackupBlobEntry> = [];
  for (const blob of record.blobs) {
    if (typeof blob !== "object" || blob === null || Array.isArray(blob)) {
      throw new BotBackupError({
        operation: "verifyBackup",
        detail: "manifest.json has a malformed blob entry.",
        path: manifestPath,
      });
    }
    const blobRecord = blob as Record<string, unknown>;
    if (typeof blobRecord.sha256 !== "string" || !SHA256_PATTERN.test(blobRecord.sha256)) {
      throw new BotBackupError({
        operation: "verifyBackup",
        detail: "manifest.json has an invalid blob digest.",
        path: manifestPath,
      });
    }
    if (
      typeof blobRecord.bytes !== "number" ||
      !Number.isInteger(blobRecord.bytes) ||
      blobRecord.bytes < 0
    ) {
      throw new BotBackupError({
        operation: "verifyBackup",
        detail: "manifest.json has an invalid blob size.",
        path: manifestPath,
      });
    }
    if (seenBlobs.has(blobRecord.sha256)) {
      throw new BotBackupError({
        operation: "verifyBackup",
        detail: `manifest.json lists blob ${blobRecord.sha256} more than once.`,
        path: manifestPath,
      });
    }
    seenBlobs.add(blobRecord.sha256);
    blobs.push({ sha256: blobRecord.sha256, bytes: blobRecord.bytes });
  }
  if (typeof record.manifestDigest !== "string" || !SHA256_PATTERN.test(record.manifestDigest)) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json is missing a valid manifestDigest.",
      path: manifestPath,
    });
  }
  const payload: Omit<BotBackupManifest, "manifestDigest"> = {
    format: BOT_BACKUP_FORMAT,
    manifestVersion: BOT_BACKUP_MANIFEST_VERSION,
    createdAt: record.createdAt,
    db: {
      path: BOT_BACKUP_DB_FILENAME,
      sha256: dbRecord.sha256,
      bytes: dbRecord.bytes,
      schemaVersion: dbRecord.schemaVersion,
    },
    blobs,
  };
  const expectedDigest = computeBackupManifestDigest(payload);
  if (record.manifestDigest !== expectedDigest) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "manifest.json digest does not match its contents.",
      path: manifestPath,
    });
  }
  return { ...payload, manifestDigest: record.manifestDigest };
};

interface BotBackupCurrentPointer {
  readonly format: typeof BOT_BACKUP_CURRENT_FORMAT;
  readonly pointerVersion: number;
  readonly releaseId: string;
}

const resolveBackupContentDir = async (
  backupDir: string,
  operation: string,
): Promise<{ readonly contentDir: string; readonly legacy: boolean }> => {
  const pointerPath = NodePath.join(backupDir, BOT_BACKUP_CURRENT_FILENAME);
  let raw: string;
  try {
    raw = await NodeFSP.readFile(pointerPath, "utf8");
  } catch (cause) {
    if (isNotFoundError(cause)) {
      return { contentDir: backupDir, legacy: true };
    }
    throw new BotBackupError({
      operation,
      detail: `Backup current pointer could not be read: ${errorMessage(cause)}`,
      path: pointerPath,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new BotBackupError({
      operation,
      detail: `Backup current pointer is not valid JSON: ${errorMessage(cause)}`,
      path: pointerPath,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BotBackupError({
      operation,
      detail: "Backup current pointer must be a JSON object.",
      path: pointerPath,
    });
  }
  const record = parsed as Record<string, unknown>;
  if (record.format !== BOT_BACKUP_CURRENT_FORMAT) {
    throw new BotBackupError({
      operation,
      detail: `Unsupported backup current pointer format ${JSON.stringify(record.format)}.`,
      path: pointerPath,
    });
  }
  if (record.pointerVersion !== BOT_BACKUP_CURRENT_VERSION) {
    throw new BotBackupError({
      operation,
      detail: `Unsupported backup current pointer version ${JSON.stringify(record.pointerVersion)}.`,
      path: pointerPath,
    });
  }
  if (
    typeof record.releaseId !== "string" ||
    !RELEASE_ID_PATTERN.test(record.releaseId) ||
    record.releaseId === "." ||
    record.releaseId === ".."
  ) {
    throw new BotBackupError({
      operation,
      detail: "Backup current pointer has an invalid release id.",
      path: pointerPath,
    });
  }
  const contentDir = NodePath.join(backupDir, BOT_BACKUP_RELEASES_DIRNAME, record.releaseId);
  return { contentDir, legacy: false };
};

const verifyBackupInternal = async (backupDirInput: string): Promise<BotBackupVerification> => {
  const backupDir = NodePath.resolve(backupDirInput);
  const { contentDir } = await resolveBackupContentDir(backupDir, "verifyBackup");
  const manifestPath = NodePath.join(contentDir, "manifest.json");
  let rawManifest: string;
  try {
    rawManifest = await NodeFSP.readFile(manifestPath, "utf8");
  } catch (cause) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: `manifest.json could not be read: ${errorMessage(cause)}`,
      path: manifestPath,
    });
  }
  const manifest = parseBackupManifest(rawManifest, manifestPath);
  const dbPath = NodePath.join(contentDir, manifest.db.path);
  let dbBytes: Uint8Array;
  try {
    dbBytes = await NodeFSP.readFile(dbPath);
  } catch (cause) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: `Backup database is missing or unreadable: ${errorMessage(cause)}`,
      path: dbPath,
    });
  }
  if (dbBytes.byteLength !== manifest.db.bytes) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: `Backup database size ${dbBytes.byteLength} does not match manifest ${manifest.db.bytes}.`,
      path: dbPath,
    });
  }
  const actualDbDigest = sha256Bytes(dbBytes);
  if (actualDbDigest !== manifest.db.sha256) {
    throw new BotBackupError({
      operation: "verifyBackup",
      detail: "Backup database digest does not match manifest.",
      path: dbPath,
    });
  }
  verifySqliteSnapshot(dbPath, manifest.db.schemaVersion, "verifyBackup");
  for (const blob of manifest.blobs) {
    const blobPath = NodePath.join(contentDir, "blobs", blob.sha256);
    let bytes: Uint8Array;
    try {
      bytes = await NodeFSP.readFile(blobPath);
    } catch (cause) {
      throw new BotBackupError({
        operation: "verifyBackup",
        detail: `Backup blob ${blob.sha256} is missing or unreadable: ${errorMessage(cause)}`,
        path: blobPath,
      });
    }
    if (bytes.byteLength !== blob.bytes) {
      throw new BotBackupError({
        operation: "verifyBackup",
        detail: `Backup blob ${blob.sha256} size ${bytes.byteLength} does not match manifest ${blob.bytes}.`,
        path: blobPath,
      });
    }
    const actualDigest = sha256Bytes(bytes);
    if (actualDigest !== blob.sha256) {
      throw new BotBackupError({
        operation: "verifyBackup",
        detail: `Backup blob ${blob.sha256} digest does not match its content.`,
        path: blobPath,
      });
    }
  }
  return { backupDir, manifest, dbPath };
};

const createBackupImpl = async (
  options: CreateBotBackupOptions,
  createdAt: string,
): Promise<BotBackupManifest> => {
  const sourceDbPath = NodePath.resolve(options.sourceDbPath);
  const blobDir = NodePath.resolve(options.blobDir);
  const backupDir = NodePath.resolve(options.backupDir);
  if (!(await pathExists(sourceDbPath))) {
    throw new BotBackupError({
      operation: "createBackup",
      detail: "Source bot database does not exist.",
      path: sourceDbPath,
    });
  }
  const releasesDir = NodePath.join(backupDir, BOT_BACKUP_RELEASES_DIRNAME);
  await NodeFSP.mkdir(releasesDir, { recursive: true });
  const releaseId = NodeCrypto.randomUUID();
  const stagingDir = NodePath.join(backupDir, `.backup-staging-${NodeCrypto.randomUUID()}`);
  const stagingDb = NodePath.join(stagingDir, BOT_BACKUP_DB_FILENAME);
  try {
    await NodeFSP.mkdir(NodePath.join(stagingDir, "blobs"), { recursive: true });
    const source = new NodeSqlite.DatabaseSync(sourceDbPath);
    try {
      source.exec("PRAGMA busy_timeout = 5000;");
      source.exec(`VACUUM INTO ${sqliteStringLiteral(stagingDb)}`);
    } finally {
      source.close();
    }
    await fsyncFile(stagingDb);
    const snapshot = new NodeSqlite.DatabaseSync(stagingDb, { readOnly: true });
    let schemaVersion = 0;
    let blobRefs: ReadonlyArray<SnapshotBlobRef>;
    try {
      schemaVersion = readSchemaVersion(snapshot, "createBackup");
      const integrity = snapshot.prepare("PRAGMA integrity_check").get()?.integrity_check;
      if (integrity !== "ok") {
        throw new BotBackupError({
          operation: "createBackup",
          detail: `Snapshot integrity check failed: ${String(integrity)}`,
          path: stagingDb,
        });
      }
      blobRefs = collectSnapshotBlobRefs(snapshot, blobDir);
    } finally {
      snapshot.close();
    }
    const dbBytes = await NodeFSP.readFile(stagingDb);
    const dbDigest = sha256Bytes(dbBytes);

    const blobs: Array<BotBackupBlobEntry> = [];
    for (const ref of blobRefs) {
      const sourceBlob = NodePath.join(blobDir, "blobs", ref.sha256);
      let bytes: Uint8Array | null = null;
      try {
        bytes = await NodeFSP.readFile(sourceBlob);
      } catch (cause) {
        const materializable =
          !ref.requiredOnDisk && ref.authoritativeContent !== null && isNotFoundError(cause);
        if (!materializable) {
          throw new BotBackupError({
            operation: "createBackup",
            detail: `Referenced blob ${ref.sha256} is missing or unreadable: ${errorMessage(cause)}`,
            path: sourceBlob,
          });
        }
      }
      if (bytes === null) {
        // The database still holds this exact text, so a home file written before its blob was
        // materialized must not break a backup; the staged blob is byte-identical by construction.
        bytes = new TextEncoder().encode(ref.authoritativeContent ?? "");
      }
      const actualDigest = sha256Bytes(bytes);
      if (actualDigest !== ref.sha256) {
        throw new BotBackupError({
          operation: "createBackup",
          detail:
            ref.authoritativeContent === null
              ? `Referenced blob ${ref.sha256} failed digest verification.`
              : `Authoritative content for blob ${ref.sha256} failed digest verification.`,
          path: sourceBlob,
        });
      }
      const targetBlob = NodePath.join(stagingDir, "blobs", ref.sha256);
      await writeFileAtomic(targetBlob, bytes, 0o444);
      blobs.push({ sha256: ref.sha256, bytes: bytes.byteLength });
    }

    const payload: Omit<BotBackupManifest, "manifestDigest"> = {
      format: BOT_BACKUP_FORMAT,
      manifestVersion: BOT_BACKUP_MANIFEST_VERSION,
      createdAt,
      db: {
        path: BOT_BACKUP_DB_FILENAME,
        sha256: dbDigest,
        bytes: dbBytes.byteLength,
        schemaVersion,
      },
      blobs,
    };
    const manifest: BotBackupManifest = {
      ...payload,
      manifestDigest: computeBackupManifestDigest(payload),
    };
    await writeFileAtomic(
      NodePath.join(stagingDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      0o600,
    );
    const stagedVerification = await verifyBackupInternal(stagingDir);
    if (stagedVerification.manifest.manifestDigest !== manifest.manifestDigest) {
      throw new BotBackupError({
        operation: "createBackup",
        detail: "Staged backup verification did not match the created manifest.",
        path: stagingDir,
      });
    }
    const releaseDir = NodePath.join(releasesDir, releaseId);
    await NodeFSP.rename(stagingDir, releaseDir);
    await fsyncDirectory(releasesDir);
    await fsyncDirectory(releaseDir);
    const pointer: BotBackupCurrentPointer = {
      format: BOT_BACKUP_CURRENT_FORMAT,
      pointerVersion: BOT_BACKUP_CURRENT_VERSION,
      releaseId,
    };
    await writeFileAtomic(
      NodePath.join(backupDir, BOT_BACKUP_CURRENT_FILENAME),
      `${JSON.stringify(pointer, null, 2)}\n`,
      0o600,
    );
    await fsyncDirectory(backupDir);
    return manifest;
  } catch (cause) {
    await removePath(stagingDir).catch(() => undefined);
    throw cause;
  }
};

interface SnapshotBlobRef {
  readonly sha256: string;
  /** Only authoritative `bot_home_files.content` can materialize a blob missing from disk. */
  readonly authoritativeContent: string | null;
  /** Snapshot rows and already-materialized blobs must exist and verify, or the backup fails. */
  readonly requiredOnDisk: boolean;
}

const collectSnapshotBlobRefs = (
  snapshot: NodeSqlite.DatabaseSync,
  blobDir: string,
): ReadonlyArray<SnapshotBlobRef> => {
  const refs = new Map<string, SnapshotBlobRef>();
  const requireOnDisk = (sha256: string): void => {
    const existing = refs.get(sha256);
    if (existing === undefined) {
      refs.set(sha256, { sha256, authoritativeContent: null, requiredOnDisk: true });
      return;
    }
    if (!existing.requiredOnDisk) {
      refs.set(sha256, { ...existing, requiredOnDisk: true });
    }
  };
  const snapshotTable = snapshot
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bot_home_snapshot_files'",
    )
    .get();
  if (snapshotTable !== undefined) {
    const rows = snapshot.prepare("SELECT DISTINCT sha256 FROM bot_home_snapshot_files").all();
    for (const row of rows) {
      if (row.sha256 === null || row.sha256 === undefined) continue;
      if (typeof row.sha256 !== "string" || !SHA256_PATTERN.test(row.sha256)) {
        throw new BotBackupError({
          operation: "createBackup",
          detail: `Snapshot references an invalid blob digest ${String(row.sha256)}.`,
        });
      }
      requireOnDisk(row.sha256);
    }
  }
  try {
    for (const entry of NodeFS.readdirSync(NodePath.join(blobDir, "blobs"), {
      withFileTypes: true,
    })) {
      if (entry.isFile() && SHA256_PATTERN.test(entry.name)) requireOnDisk(entry.name);
    }
  } catch (cause) {
    if (!isNotFoundError(cause)) throw cause;
  }
  const homeFilesTable = snapshot
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bot_home_files'")
    .get();
  if (homeFilesTable !== undefined) {
    const rows = snapshot.prepare("SELECT content FROM bot_home_files").all();
    for (const row of rows) {
      if (typeof row.content !== "string") continue;
      const sha256 = sha256Bytes(new TextEncoder().encode(row.content));
      if (!refs.has(sha256)) {
        refs.set(sha256, { sha256, authoritativeContent: row.content, requiredOnDisk: false });
      }
    }
  }
  return [...refs.values()].toSorted((left, right) =>
    left.sha256 < right.sha256 ? -1 : left.sha256 > right.sha256 ? 1 : 0,
  );
};

const verifyRestoredTarget = async (
  targetDbPath: string,
  targetBlobDir: string,
  manifest: BotBackupManifest,
): Promise<void> => {
  const dbBytes = await NodeFSP.readFile(targetDbPath);
  if (dbBytes.byteLength !== manifest.db.bytes || sha256Bytes(dbBytes) !== manifest.db.sha256) {
    throw new BotBackupError({
      operation: "restoreBackup",
      detail: "Post-swap database digest check failed.",
      path: targetDbPath,
    });
  }
  verifySqliteSnapshot(targetDbPath, manifest.db.schemaVersion, "restoreBackup");
  for (const blob of manifest.blobs) {
    const blobPath = NodePath.join(targetBlobDir, "blobs", blob.sha256);
    let bytes: Uint8Array;
    try {
      bytes = await NodeFSP.readFile(blobPath);
    } catch (cause) {
      throw new BotBackupError({
        operation: "restoreBackup",
        detail: `Post-swap blob ${blob.sha256} is missing: ${errorMessage(cause)}`,
        path: blobPath,
      });
    }
    if (bytes.byteLength !== blob.bytes || sha256Bytes(bytes) !== blob.sha256) {
      throw new BotBackupError({
        operation: "restoreBackup",
        detail: `Post-swap blob ${blob.sha256} digest check failed.`,
        path: blobPath,
      });
    }
  }
};

/**
 * Freezes everything a restored epoch must never resume on its own: mid-flight automations and
 * connector intents become `frozen_unknown`, and every restored bot needs its owner to
 * reconfirm the coordinator row before background work is eligible again.
 */
const restoredStateFreezeSql = (schema: "" | "main.", frozenAt: string) => {
  const at = sqliteStringLiteral(frozenAt);
  const machine = sqliteStringLiteral(BOT_POST_RESTORE_RECONFIRM_MACHINE_ID);
  const automationError = sqliteStringLiteral(BOT_POST_RESTORE_FROZEN_AUTOMATION_ERROR);
  return {
    reconfirmCoordinator: [
      `UPDATE ${schema}bot_coordinator_state
       SET status = 'recovering',
           updated_at = ${at}
       WHERE status <> 'recovering'`,
      `INSERT OR IGNORE INTO ${schema}bot_coordinator_state (
         bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
       )
       SELECT bot_id, ${machine}, 0, 'recovering', NULL, ${at}
       FROM ${schema}bots
       WHERE bot_id NOT IN (SELECT bot_id FROM ${schema}bot_coordinator_state)`,
    ],
    freezeAutomationRuns: `UPDATE ${schema}bot_automation_runs
       SET status = 'frozen_unknown',
           error_code = 'frozen_after_restore',
           error_message = COALESCE(error_message, ${automationError}),
           finished_at = COALESCE(finished_at, ${at}),
           updated_at = ${at}
       WHERE status IN ${IN_FLIGHT_AUTOMATION_RUN_STATUSES_SQL}`,
    freezeConnectorIntents: `UPDATE ${schema}bot_connector_outbound_intents
       SET status = 'frozen_unknown',
           frozen_at = COALESCE(frozen_at, ${at}),
           updated_at = ${at}
       WHERE status = 'pending'`,
    // Restored webhooks never regain implicit execution rights, and their secret files are not
    // part of a backup, so restored hooks and deliveries are stripped until recreated explicitly.
    stripWebhookDeliveries: `DELETE FROM ${schema}bot_webhook_deliveries`,
    stripWebhooks: `DELETE FROM ${schema}bot_webhooks`,
    // A restored result must never resume on its own: an open run becomes `interrupted`, and a
    // terminal result that still owed a delivery keeps its verdict (and the fact that delivery was
    // owed) but is marked permanent so the first tick after restore cannot send it again.
    freezeOwedDeliveries: `UPDATE ${schema}bot_run_outcomes
       SET evidence_json = json_set(
             COALESCE(evidence_json, '{}'),
             '$.deliveryPermanent', 'frozen_after_restore'
           ),
           updated_at = ${at}
       WHERE result_state IN ('success', 'quiet', 'failed', 'interrupted')
         AND delivered_at IS NULL
         AND json_extract(COALESCE(evidence_json, '{}'), '$.deliveryOwed') = 1`,
    freezeRunOutcomes: `UPDATE ${schema}bot_run_outcomes
       SET result_state = 'interrupted',
           result_revision = result_revision + 1,
           error_code = 'frozen_after_restore',
           error_message = 'Frozen after backup restore',
           settled_at = COALESCE(settled_at, ${at}),
           next_check_at = NULL,
           updated_at = ${at}
       WHERE result_state IN ('pending', 'unknown')`,
    // A backup taken before V9 still has the old `status`; freezing it here keeps an offline
    // restore possible, and the migration on open maps `cancelled` to `interrupted`.
    freezeLegacyRunOutcomes: `UPDATE ${schema}bot_run_outcomes
       SET status = 'cancelled',
           error_code = 'frozen_after_restore',
           error_message = 'Frozen after backup restore',
           settled_at = COALESCE(settled_at, ${at}),
           updated_at = ${at}
       WHERE status = 'pending'`,
  };
};

const freezeRestoredStateInFile = (dbPath: string, frozenAt: string): number => {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  const hasTable = (name: string): boolean =>
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined;
  try {
    const statements = restoredStateFreezeSql("", frozenAt);
    let frozenOutboxCount = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (hasTable("bot_outbox_actions")) {
        const row = db
          .prepare(
            `SELECT COUNT(*) AS count FROM bot_outbox_actions WHERE status IN ${IN_FLIGHT_OUTBOX_STATUSES_SQL}`,
          )
          .get();
        frozenOutboxCount = Number(row?.count ?? 0);
        if (frozenOutboxCount > 0) {
          db.prepare(
            `UPDATE bot_outbox_actions
             SET status = 'frozen_unknown',
                 lease_id = NULL,
                 lease_expires_at = NULL,
                 last_error = ?,
                 updated_at = ?
             WHERE status IN ${IN_FLIGHT_OUTBOX_STATUSES_SQL}`,
          ).run(BOT_POST_RESTORE_FROZEN_OUTBOX_ERROR, frozenAt);
        }
      }
      if (hasTable("bot_automation_runs")) db.exec(statements.freezeAutomationRuns);
      if (hasTable("bot_connector_outbound_intents")) db.exec(statements.freezeConnectorIntents);
      if (hasTable("bot_webhook_deliveries")) db.exec(statements.stripWebhookDeliveries);
      if (hasTable("bot_webhooks")) db.exec(statements.stripWebhooks);
      if (hasTable("bot_run_outcomes")) {
        // A pre-V9 backup still has `status`; the migration on open maps its freeze to interrupted.
        const outcomeColumns = db
          .prepare("SELECT name FROM pragma_table_info('bot_run_outcomes')")
          .all()
          .map((row) => String((row as { readonly name: unknown }).name));
        if (outcomeColumns.includes("result_state")) {
          db.exec(statements.freezeRunOutcomes);
          db.exec(statements.freezeOwedDeliveries);
        } else {
          db.exec(statements.freezeLegacyRunOutcomes);
        }
      }
      if (hasTable("bot_coordinator_state") && hasTable("bots")) {
        for (const statement of statements.reconfirmCoordinator) db.exec(statement);
      }
      db.exec("COMMIT");
    } catch (cause) {
      db.exec("ROLLBACK");
      throw cause;
    }
    return frozenOutboxCount;
  } finally {
    db.close();
  }
};

/** Freezes restored in-flight outbox rows so an old epoch never replays outbound actions. */
export const freezeRestoredOutboxActionsWithSql = Effect.fn(
  "BotBackupService.freezeRestoredOutboxActionsWithSql",
)(function* (sql: SqlClient.SqlClient, frozenAt: string) {
  const table = yield* sql<{ readonly name: string }>`
    SELECT name FROM main.sqlite_master
    WHERE type = 'table' AND name = 'bot_outbox_actions'
    LIMIT 1
  `;
  if (table.length === 0) return 0;
  const rows = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM main.bot_outbox_actions
    WHERE status IN ('pending', 'claimed', 'dispatched_unknown')
  `;
  const count = Number(rows[0]?.count ?? 0);
  if (count > 0) {
    yield* sql`
      UPDATE main.bot_outbox_actions
      SET status = 'frozen_unknown',
          lease_id = NULL,
          lease_expires_at = NULL,
          last_error = ${BOT_POST_RESTORE_FROZEN_OUTBOX_ERROR},
          updated_at = ${frozenAt}
      WHERE status IN ('pending', 'claimed', 'dispatched_unknown')
    `;
  }
  return count;
});

const mainTableExistsWithSql = Effect.fn("BotBackupService.mainTableExistsWithSql")(function* (
  sql: SqlClient.SqlClient,
  name: string,
) {
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM main.sqlite_master
    WHERE type = 'table' AND name = ${name}
    LIMIT 1
  `;
  return rows.length > 0;
});

interface RestoredStateFreezeResult {
  readonly frozenOutboxCount: number;
}

const isSafeSecretRef = (ref: string): boolean => ref.length > 0 && !/[/\\\0]/.test(ref);

/**
 * Restored webhooks are stripped by `freezeRestoredInFlightStateWithSql`; any secret file the live
 * store still held for them is orphaned. Remove those files only after the restore has committed
 * and survived its post-commit verification, so a rolled-back restore keeps the secrets its
 * restored pre-restore rows still reference.
 */
const removeOrphanedRestoredWebhookSecrets = Effect.fn(
  "BotBackupService.removeOrphanedRestoredWebhookSecrets",
)(function* (
  secretRefs: ReadonlyArray<string>,
  options: {
    readonly secretsDir?: string | undefined;
    readonly context: Readonly<Record<string, unknown>>;
  },
) {
  if (secretRefs.length === 0) return;
  const secretsDir = options.secretsDir?.trim();
  if (secretsDir !== undefined && secretsDir.length > 0) {
    const directory = NodePath.resolve(secretsDir);
    for (const secretRef of secretRefs) {
      if (!isSafeSecretRef(secretRef)) {
        yield* Effect.logWarning("Refusing unsafe webhook secret ref during restore cleanup", {
          ...options.context,
          secretRef,
          secretsDir: directory,
        });
        continue;
      }
      yield* Effect.tryPromise({
        try: () => NodeFSP.rm(NodePath.join(directory, `${secretRef}.bin`), { force: true }),
        catch: (cause) =>
          new BotBackupError({
            operation: "removeOrphanedWebhookSecret",
            detail: errorMessage(cause),
            path: secretRef,
          }),
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to remove an orphaned bot webhook secret after restore", {
            ...options.context,
            secretRef,
            secretsDir: directory,
            cause,
          }),
        ),
      );
    }
    return;
  }
  yield* BotRepository.removeBotWebhookSecrets(secretRefs, {
    operation: "restoreBackupIntoLiveDatabase",
    ...options.context,
  });
});

/**
 * After rows are restored, no mid-flight work may resume on its own: automations and connector
 * intents captured by the backup are frozen, and every restored bot waits for its owner to
 * reconfirm the coordinator row before background ticks can run it.
 */
const freezeRestoredInFlightStateWithSql = Effect.fn(
  "BotBackupService.freezeRestoredInFlightStateWithSql",
)(function* (sql: SqlClient.SqlClient, frozenAt: string) {
  const statements = restoredStateFreezeSql("main.", frozenAt);
  let frozenOutboxCount = 0;
  if (yield* mainTableExistsWithSql(sql, "bot_outbox_actions")) {
    frozenOutboxCount = yield* freezeRestoredOutboxActionsWithSql(sql, frozenAt);
  }
  if (yield* mainTableExistsWithSql(sql, "bot_automation_runs")) {
    yield* sql.unsafe(statements.freezeAutomationRuns);
  }
  if (yield* mainTableExistsWithSql(sql, "bot_connector_outbound_intents")) {
    yield* sql.unsafe(statements.freezeConnectorIntents);
  }
  if (yield* mainTableExistsWithSql(sql, "bot_webhook_deliveries")) {
    yield* sql.unsafe(statements.stripWebhookDeliveries);
  }
  if (yield* mainTableExistsWithSql(sql, "bot_webhooks")) {
    yield* sql.unsafe(statements.stripWebhooks);
  }
  if (yield* mainTableExistsWithSql(sql, "bot_run_outcomes")) {
    // A pre-V9 backup still has `status`; the migration on open maps its freeze to interrupted.
    const outcomeColumns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info('bot_run_outcomes', 'main')
    `;
    const hasResultState = outcomeColumns.some((column) => column.name === "result_state");
    if (hasResultState) {
      yield* sql.unsafe(statements.freezeRunOutcomes);
      yield* sql.unsafe(statements.freezeOwedDeliveries);
    } else {
      yield* sql.unsafe(statements.freezeLegacyRunOutcomes);
    }
  }
  if (
    (yield* mainTableExistsWithSql(sql, "bot_coordinator_state")) &&
    (yield* mainTableExistsWithSql(sql, "bots"))
  ) {
    for (const statement of statements.reconfirmCoordinator) {
      yield* sql.unsafe(statement);
    }
  }
  return { frozenOutboxCount } satisfies RestoredStateFreezeResult;
});

const verifyStagedForeignKeys = (dbPath: string): void => {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  } catch (cause) {
    throw new BotBackupError({
      operation: "restoreBackup",
      detail: `Staged database could not be opened: ${errorMessage(cause)}`,
      path: dbPath,
    });
  }
  try {
    const violations = db.prepare("PRAGMA foreign_key_check").all();
    if (violations.length > 0) {
      throw new BotBackupError({
        operation: "restoreBackup",
        detail: `Staged database has ${violations.length} foreign key violation(s).`,
        path: dbPath,
      });
    }
  } finally {
    db.close();
  }
};

const verifyRollbackSnapshot = (dbPath: string): void => {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  } catch (cause) {
    throw new BotBackupError({
      operation: "restoreBackup",
      detail: `Pre-restore snapshot could not be opened: ${errorMessage(cause)}`,
      path: dbPath,
    });
  }
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get()?.integrity_check;
    if (integrity !== "ok") {
      throw new BotBackupError({
        operation: "restoreBackup",
        detail: `Pre-restore snapshot integrity check failed: ${String(integrity)}`,
        path: dbPath,
      });
    }
  } finally {
    db.close();
  }
};

const stageRestoredDatabase = async (
  verification: BotBackupVerification,
  stagingDir: string,
): Promise<string> => {
  const manifest = verification.manifest;
  const dbBytes = await NodeFSP.readFile(verification.dbPath);
  if (dbBytes.byteLength !== manifest.db.bytes || sha256Bytes(dbBytes) !== manifest.db.sha256) {
    throw new BotBackupError({
      operation: "restoreBackup",
      detail: "Backup database changed during restore staging.",
      path: verification.dbPath,
    });
  }
  await NodeFSP.mkdir(stagingDir, { recursive: true, mode: 0o700 });
  const stagedDbPath = NodePath.join(stagingDir, BOT_BACKUP_DB_FILENAME);
  await NodeFSP.writeFile(stagedDbPath, dbBytes, { mode: 0o600 });
  await NodeFSP.chmod(stagedDbPath, 0o600);
  await fsyncFile(stagedDbPath);
  verifySqliteSnapshot(stagedDbPath, manifest.db.schemaVersion, "restoreBackup");
  verifyStagedForeignKeys(stagedDbPath);
  return stagedDbPath;
};

/** Copies verified backup blobs into a content-addressed blob directory without deleting live ones. */
const copyVerifiedBackupBlobs = async (
  verification: BotBackupVerification,
  targetBlobDir: string,
): Promise<number> => {
  const manifest = verification.manifest;
  const backupContentDir = NodePath.dirname(verification.dbPath);
  const blobsDir = NodePath.join(targetBlobDir, "blobs");
  await NodeFSP.mkdir(blobsDir, { recursive: true, mode: 0o755 });
  await NodeFSP.mkdir(NodePath.join(targetBlobDir, "tmp"), { recursive: true, mode: 0o755 });
  for (const blob of manifest.blobs) {
    const sourceBlob = NodePath.join(backupContentDir, "blobs", blob.sha256);
    const bytes = await NodeFSP.readFile(sourceBlob);
    if (bytes.byteLength !== blob.bytes || sha256Bytes(bytes) !== blob.sha256) {
      throw new BotBackupError({
        operation: "restoreBackup",
        detail: `Backup blob ${blob.sha256} changed during restore staging.`,
        path: sourceBlob,
      });
    }
    const targetBlob = NodePath.join(blobsDir, blob.sha256);
    if (await pathExists(targetBlob)) {
      const existing = await NodeFSP.readFile(targetBlob).catch(() => null);
      if (
        existing !== null &&
        existing.byteLength === blob.bytes &&
        sha256Bytes(existing) === blob.sha256
      ) {
        continue;
      }
    }
    await writeFileAtomic(targetBlob, bytes, 0o444);
  }
  await fsyncDirectory(blobsDir);
  await fsyncDirectory(targetBlobDir);
  return manifest.blobs.length;
};

const restoreBackupImpl = async (
  options: RestoreBotBackupOptions,
  frozenAt: string,
): Promise<BotBackupRestoreResult> => {
  const verification = await verifyBackupInternal(options.backupDir);
  const backupDir = verification.backupDir;
  const backupContentDir = NodePath.dirname(verification.dbPath);
  const manifest = verification.manifest;
  const targetDbPath = NodePath.resolve(options.targetDbPath);
  const targetBlobDir = NodePath.resolve(options.targetBlobDir);
  const prevDbPath = `${targetDbPath}.prev`;
  const prevBlobDir = `${targetBlobDir}.prev`;
  const runToken = NodeCrypto.randomUUID();
  const stagingDb = `${targetDbPath}.restore-${runToken}.tmp`;
  const stagingBlobDir = `${targetBlobDir}.restore-${runToken}.tmp`;
  const sidecarSuffixes = ["-wal", "-shm"] as const;

  await NodeFSP.mkdir(NodePath.dirname(targetDbPath), { recursive: true });
  await NodeFSP.mkdir(NodePath.dirname(targetBlobDir), { recursive: true });

  let hadDb = false;
  let hadBlob = false;
  let dbMovedToPrev = false;
  let blobMovedToPrev = false;
  let swappedDb = false;
  let swappedBlob = false;
  const movedSidecars = new Set<string>();

  try {
    const dbBytes = await NodeFSP.readFile(verification.dbPath);
    if (dbBytes.byteLength !== manifest.db.bytes || sha256Bytes(dbBytes) !== manifest.db.sha256) {
      throw new BotBackupError({
        operation: "restoreBackup",
        detail: "Backup database changed during restore staging.",
        path: verification.dbPath,
      });
    }
    await NodeFSP.writeFile(stagingDb, dbBytes, { mode: 0o600 });
    await NodeFSP.chmod(stagingDb, 0o600);
    await fsyncFile(stagingDb);
    verifySqliteSnapshot(stagingDb, manifest.db.schemaVersion, "restoreBackup");

    await NodeFSP.mkdir(NodePath.join(stagingBlobDir, "blobs"), { recursive: true, mode: 0o755 });
    await NodeFSP.mkdir(NodePath.join(stagingBlobDir, "tmp"), { recursive: true, mode: 0o755 });
    for (const blob of manifest.blobs) {
      const sourceBlob = NodePath.join(backupContentDir, "blobs", blob.sha256);
      const bytes = await NodeFSP.readFile(sourceBlob);
      if (bytes.byteLength !== blob.bytes || sha256Bytes(bytes) !== blob.sha256) {
        throw new BotBackupError({
          operation: "restoreBackup",
          detail: `Backup blob ${blob.sha256} changed during restore staging.`,
          path: sourceBlob,
        });
      }
      await NodeFSP.writeFile(NodePath.join(stagingBlobDir, "blobs", blob.sha256), bytes, {
        mode: 0o444,
      });
      await NodeFSP.chmod(NodePath.join(stagingBlobDir, "blobs", blob.sha256), 0o444);
    }
    await fsyncDirectory(NodePath.join(stagingBlobDir, "blobs"));
    await fsyncDirectory(stagingBlobDir);

    hadDb = await pathExists(targetDbPath);
    hadBlob = await pathExists(targetBlobDir);

    if (hadDb) {
      await removePath(prevDbPath);
      for (const suffix of sidecarSuffixes) await removePath(`${prevDbPath}${suffix}`);
      await NodeFSP.rename(targetDbPath, prevDbPath);
      dbMovedToPrev = true;
      for (const suffix of sidecarSuffixes) {
        const sourceSidecar = `${targetDbPath}${suffix}`;
        if (await pathExists(sourceSidecar)) {
          await NodeFSP.rename(sourceSidecar, `${prevDbPath}${suffix}`);
          movedSidecars.add(suffix);
        }
      }
    }
    for (const suffix of sidecarSuffixes) await removePath(`${targetDbPath}${suffix}`);
    await NodeFSP.rename(stagingDb, targetDbPath);
    swappedDb = true;

    if (hadBlob) {
      await removePath(prevBlobDir);
      await NodeFSP.rename(targetBlobDir, prevBlobDir);
      blobMovedToPrev = true;
    }
    await NodeFSP.rename(stagingBlobDir, targetBlobDir);
    swappedBlob = true;

    await fsyncDirectory(NodePath.dirname(targetDbPath));
    await fsyncDirectory(NodePath.dirname(targetBlobDir));

    const rollback = async (): Promise<Array<string>> => {
      const rollbackErrors: Array<string> = [];
      if (swappedBlob) {
        try {
          await removePath(targetBlobDir);
          swappedBlob = false;
        } catch (cause) {
          rollbackErrors.push(`remove restored blob dir: ${errorMessage(cause)}`);
        }
      }
      if (blobMovedToPrev && (await pathExists(prevBlobDir))) {
        try {
          await removePath(targetBlobDir);
          await NodeFSP.rename(prevBlobDir, targetBlobDir);
          blobMovedToPrev = false;
        } catch (cause) {
          rollbackErrors.push(`restore previous blob dir: ${errorMessage(cause)}`);
        }
      }
      if (swappedDb) {
        try {
          await removePath(targetDbPath);
          for (const suffix of sidecarSuffixes) await removePath(`${targetDbPath}${suffix}`);
          swappedDb = false;
        } catch (cause) {
          rollbackErrors.push(`remove restored database: ${errorMessage(cause)}`);
        }
      }
      if (dbMovedToPrev && (await pathExists(prevDbPath))) {
        try {
          await NodeFSP.rename(prevDbPath, targetDbPath);
          for (const suffix of movedSidecars) {
            if (await pathExists(`${prevDbPath}${suffix}`)) {
              await NodeFSP.rename(`${prevDbPath}${suffix}`, `${targetDbPath}${suffix}`);
            }
          }
          dbMovedToPrev = false;
        } catch (cause) {
          rollbackErrors.push(`restore previous database: ${errorMessage(cause)}`);
        }
      }
      await fsyncDirectory(NodePath.dirname(targetDbPath)).catch(() => undefined);
      await fsyncDirectory(NodePath.dirname(targetBlobDir)).catch(() => undefined);
      return rollbackErrors;
    };

    try {
      await options.afterSwap?.({ targetDbPath, targetBlobDir });
      await verifyRestoredTarget(targetDbPath, targetBlobDir, manifest);
    } catch (postSwapError) {
      const rollbackErrors = await rollback();
      throw new BotBackupError({
        operation: "restoreBackup",
        detail:
          rollbackErrors.length === 0
            ? `Post-swap integrity check failed; rolled back to previous target. Cause: ${errorMessage(postSwapError)}`
            : `Post-swap integrity check failed and rollback was incomplete (${rollbackErrors.join("; ")}). Cause: ${errorMessage(postSwapError)}`,
        path: targetDbPath,
      });
    }

    const frozenOutboxCount =
      options.freezePendingOutbound === false
        ? 0
        : freezeRestoredStateInFile(targetDbPath, frozenAt);

    return {
      backupDir,
      targetDbPath,
      targetBlobDir,
      manifest,
      prevDbPath: hadDb ? prevDbPath : null,
      prevBlobDir: hadBlob ? prevBlobDir : null,
      restoredBlobs: manifest.blobs.length,
      frozenOutboxCount,
      previousBackupPath: hadDb ? prevDbPath : null,
    };
  } catch (cause) {
    if (swappedDb || swappedBlob || dbMovedToPrev || blobMovedToPrev) {
      try {
        if (swappedBlob) await removePath(targetBlobDir);
        if (blobMovedToPrev && (await pathExists(prevBlobDir))) {
          await removePath(targetBlobDir);
          await NodeFSP.rename(prevBlobDir, targetBlobDir);
        }
        if (swappedDb) await removePath(targetDbPath);
        if (dbMovedToPrev && (await pathExists(prevDbPath))) {
          await NodeFSP.rename(prevDbPath, targetDbPath);
          for (const suffix of movedSidecars) {
            if (await pathExists(`${prevDbPath}${suffix}`)) {
              await NodeFSP.rename(`${prevDbPath}${suffix}`, `${targetDbPath}${suffix}`);
            }
          }
        }
      } catch {
        // Report the original failure; the rollback error is not more actionable here.
      }
    }
    throw cause;
  } finally {
    await removePath(stagingDb).catch(() => undefined);
    await removePath(stagingBlobDir).catch(() => undefined);
  }
};

const mapBackupError =
  (operation: string) =>
  (cause: unknown): BotBackupError =>
    isBotBackupError(cause)
      ? cause
      : new BotBackupError({ operation, detail: errorMessage(cause) });

export interface RestoreBotBackupIntoLiveDatabaseOptions {
  /** Backup root directory (`current.json`) or a legacy flat backup content directory. */
  readonly backupDir: string;
  /** Live bot state directory; also receives the `.pre-restore-*` rollback snapshot. */
  readonly stateDir: string;
  /** Live content-addressed blob directory (usually `<stateDir>/home`). */
  readonly blobDir: string;
  /**
   * Maintenance restores must never auto-replay outbound actions captured in the backup.
   * Defaults to `true`: restored in-flight outbox rows become `frozen_unknown`.
   */
  readonly freezePendingOutbound?: boolean | undefined;
  /**
   * Test seam invoked after the snapshot commits and before the post-commit integrity check.
   * Throwing takes the same failure path as a failed integrity check.
   */
  readonly afterApply?: (() => void) | undefined;
  /**
   * Directory holding bot secret files (`<name>.bin`). When omitted the active
   * `ServerSecretStore` removes orphaned webhook secrets instead.
   */
  readonly secretsDir?: string | undefined;
}

export interface BotBackupLiveRestoreResult {
  readonly backupDir: string;
  readonly manifest: BotBackupManifest;
  /** Restored backup identity (the manifest digest). */
  readonly backupId: string;
  readonly schemaVersion: number;
  readonly restoredBlobs: number;
  readonly frozenOutboxCount: number;
  /** Pre-restore database snapshot kept for manual rollback. */
  readonly rollbackBackupDir: string;
  /** A restored epoch needs owner confirmation before automations or delivery resume. */
  readonly requiresCoordinatorReconfirm: boolean;
}

const validatedTableName = (name: string): string => {
  if (!TABLE_NAME_PATTERN.test(name)) {
    throw new BotBackupError({
      operation: "restoreBackup",
      detail: `Unsupported table name ${JSON.stringify(name)} in the restored database.`,
    });
  }
  return name;
};

const validatedColumnName = (name: string): string => {
  if (!TABLE_NAME_PATTERN.test(name)) {
    throw new BotBackupError({
      operation: "restoreBackup",
      detail: `Unsupported column name ${JSON.stringify(name)} in the restored database.`,
    });
  }
  return name;
};

/** Parents before children, so deletes (reversed) and inserts hold foreign keys at each statement. */
const orderTablesParentsFirst = (
  tables: ReadonlyArray<string>,
  constraints: ReadonlyArray<{ readonly child: string; readonly parent: string }>,
): ReadonlyArray<string> => {
  const known = new Set(tables);
  const parents = new Map<string, Set<string>>(tables.map((table) => [table, new Set<string>()]));
  for (const constraint of constraints) {
    if (!known.has(constraint.child) || !known.has(constraint.parent)) continue;
    if (constraint.child === constraint.parent) continue;
    const set = parents.get(constraint.child);
    if (set !== undefined) set.add(constraint.parent);
  }
  const ordered: Array<string> = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (table: string): void => {
    if (visited.has(table) || visiting.has(table)) return;
    visiting.add(table);
    for (const parent of parents.get(table) ?? []) visit(parent);
    visiting.delete(table);
    visited.add(table);
    ordered.push(table);
  };
  for (const table of tables) visit(table);
  return ordered;
};

interface SqlRestoreResult {
  readonly frozenOutboxCount: number;
}

/**
 * Replaces every live table's rows from an attached, verified snapshot inside one
 * `BEGIN IMMEDIATE` transaction. The open `SqlClient` stays valid, and any failure (including
 * foreign-key or integrity checks) fails the effect so SQLite rolls the replacement back.
 */
const applySnapshotToLive = Effect.fn("BotBackupService.applySnapshotToLive")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly stagedDbPath: string;
    readonly alias: string;
    readonly freezePendingOutbound: boolean;
    readonly frozenAt: string;
  },
) {
  const { alias, stagedDbPath } = input;
  yield* sql.unsafe(`ATTACH DATABASE ${sqliteStringLiteral(stagedDbPath)} AS ${alias}`);
  const body = Effect.gen(function* () {
    const restoredRows = yield* sql.unsafe<{ readonly name: string }>(
      `SELECT name FROM ${alias}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`,
    );
    const liveRows = yield* sql.unsafe<{ readonly name: string }>(
      "SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
    );
    const liveTables = new Set(liveRows.map((row) => row.name));
    const restoredTables = restoredRows.map((row) => validatedTableName(row.name));
    if (restoredTables.length === 0) {
      return yield* new BotBackupError({
        operation: "restoreBackup",
        detail: "Restored database contains no bot tables.",
        path: stagedDbPath,
      });
    }
    for (const table of restoredTables) {
      if (!liveTables.has(table)) {
        return yield* new BotBackupError({
          operation: "restoreBackup",
          detail: `Live bot database is missing table ${table} present in the backup.`,
          path: stagedDbPath,
        });
      }
    }
    // Order across every live table, not only the restored ones: a table absent from an older
    // backup still holds stale rows here, and it must be emptied before the rows go back.
    const liveTableNames = [...liveTables];
    const constraints: Array<{ readonly child: string; readonly parent: string }> = [];
    for (const table of liveTableNames) {
      const foreignKeys = yield* sql.unsafe<{ readonly parent: string }>(
        `SELECT "table" AS parent FROM pragma_foreign_key_list(${sqliteStringLiteral(table)}, 'main')`,
      );
      for (const foreignKey of foreignKeys) {
        constraints.push({ child: table, parent: foreignKey.parent });
      }
    }
    const orderedLive = orderTablesParentsFirst(liveTableNames, constraints);
    const restoredSet = new Set(restoredTables);
    const orderedRestored = orderedLive.filter((table) => restoredSet.has(table));
    // Deferred checks let rows arrive in any order; they are verified before COMMIT.
    yield* sql.unsafe("PRAGMA defer_foreign_keys = ON");
    for (const table of [...orderedLive].reverse()) {
      yield* sql.unsafe(`DELETE FROM main."${table}"`);
    }
    for (const table of orderedRestored) {
      const liveColumns = yield* sql.unsafe<{ readonly name: string }>(
        `SELECT name FROM pragma_table_info(${sqliteStringLiteral(table)}, 'main')`,
      );
      const restoredColumns = yield* sql.unsafe<{ readonly name: string }>(
        `SELECT name FROM pragma_table_info(${sqliteStringLiteral(table)}, ${sqliteStringLiteral(alias)})`,
      );
      const restoredNames = new Set(restoredColumns.map((column) => column.name));
      const sharedColumns = liveColumns
        .map((column) => validatedColumnName(column.name))
        .filter((name) => restoredNames.has(name));
      if (sharedColumns.length === 0) {
        return yield* new BotBackupError({
          operation: "restoreBackup",
          detail: `Table ${table} shares no columns with the live bot database.`,
          path: stagedDbPath,
        });
      }
      if (
        table === "bot_run_outcomes" &&
        !restoredNames.has("result_state") &&
        !restoredNames.has("status")
      ) {
        return yield* new BotBackupError({
          operation: "restoreBackup",
          detail:
            "The backup's bot_run_outcomes has neither a result column; refusing to restore run results without their state.",
          path: stagedDbPath,
        });
      }
      const columnList = sharedColumns.map((name) => `"${name}"`).join(", ");
      yield* sql.unsafe(
        `INSERT INTO main."${table}" (${columnList}) SELECT ${columnList} FROM ${alias}."${table}"`,
      );
    }
    let frozenOutboxCount = 0;
    if (input.freezePendingOutbound) {
      frozenOutboxCount = (yield* freezeRestoredInFlightStateWithSql(sql, input.frozenAt))
        .frozenOutboxCount;
    }
    const foreignKeyViolations = yield* sql<{ readonly table: string }>`
      PRAGMA main.foreign_key_check
    `;
    if (foreignKeyViolations.length > 0) {
      return yield* new BotBackupError({
        operation: "restoreBackup",
        detail: `Restored database has ${foreignKeyViolations.length} foreign key violation(s); rolled back.`,
        path: stagedDbPath,
      });
    }
    const integrityRows = yield* sql<{ readonly integrity_check: string }>`
      PRAGMA main.integrity_check
    `;
    const integrity = integrityRows[0]?.integrity_check;
    if (integrity !== "ok") {
      return yield* new BotBackupError({
        operation: "restoreBackup",
        detail: `Restored database integrity check failed: ${String(integrity)}; rolled back.`,
        path: stagedDbPath,
      });
    }
    return { frozenOutboxCount } satisfies SqlRestoreResult;
  });
  return yield* Effect.ensuring(
    sql.withTransaction(body),
    sql.unsafe(`DETACH DATABASE ${alias}`).pipe(Effect.ignore),
  );
});

/**
 * Maintenance-mode restore over an already-open bot database: verified and staged backup,
 * `.pre-restore-*` snapshot, additive blobs, then one atomic row swap. In-flight outbound work
 * is frozen and every restored bot waits for owner coordinator reconfirmation.
 */
export const restoreBackupIntoLiveDatabase = Effect.fn(
  "BotBackupService.restoreBackupIntoLiveDatabase",
)(function* (
  database: BotPersistence.BotDatabase["Service"],
  options: RestoreBotBackupIntoLiveDatabaseOptions,
) {
  const freezePendingOutbound = options.freezePendingOutbound !== false;
  const frozenAt = DateTime.formatIso(yield* DateTime.now);
  const stateDir = NodePath.resolve(options.stateDir);
  const blobDir = NodePath.resolve(options.blobDir);
  const token = NodeCrypto.randomUUID().replaceAll("-", "");
  const stagingDir = NodePath.join(stateDir, `.restore-staging-${token}`);
  const rollbackDir = NodePath.join(stateDir, `.pre-restore-${token}`);
  const rollbackDbPath = NodePath.join(rollbackDir, BOT_BACKUP_DB_FILENAME);
  const alias = `restore_src_${token}`;
  let enteredLiveApply = false;
  let rollbackFailed = false;

  const program = Effect.gen(function* () {
    const verification = yield* Effect.tryPromise({
      try: () => verifyBackupInternal(options.backupDir),
      catch: mapBackupError("restoreBackup"),
    });
    // The runtime's shared client lives inside BotDatabase; one empty transaction hands it
    // back so ATTACH/DETACH can run outside any transaction, as SQLite requires.
    const sql = yield* database.transaction(SqlClient.SqlClient);

    const stagedDbPath = yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(stateDir, { recursive: true });
        const staged = await stageRestoredDatabase(verification, stagingDir);
        await copyVerifiedBackupBlobs(verification, blobDir);
        return staged;
      },
      catch: mapBackupError("restoreBackup"),
    });

    const schemaRows = yield* sql<{ readonly version: number | null }>`
      SELECT MAX(version) AS version FROM main.bot_schema_migrations
    `;
    const liveSchemaVersion = Number(schemaRows[0]?.version ?? 0);
    if (liveSchemaVersion !== verification.manifest.db.schemaVersion) {
      // Restoring a V8 backup into a V9 store would copy `bot_run_outcomes` by shared columns only,
      // which silently drops the result each row carried. Refuse and say what to do instead; an
      // offline restore into a fresh file still works because the migrator maps it on open.
      const preV9Outcomes = verification.manifest.db.schemaVersion < 9 && liveSchemaVersion >= 9;
      return yield* new BotBackupError({
        operation: "restoreBackup",
        detail: preV9Outcomes
          ? `Backup schema version ${verification.manifest.db.schemaVersion} predates the run-outcome settlement schema (V9) and cannot be restored into a V${liveSchemaVersion} store without dropping recorded results. Restore it offline into an empty state directory (which migrates the backup on open), or take a fresh backup from a V${liveSchemaVersion} build.`
          : `Backup schema version ${verification.manifest.db.schemaVersion} does not match live bot schema version ${liveSchemaVersion}.`,
        path: options.backupDir,
      });
    }

    yield* Effect.tryPromise({
      try: async () => {
        await removePath(rollbackDir);
        await NodeFSP.mkdir(rollbackDir, { recursive: true, mode: 0o700 });
      },
      catch: mapBackupError("restoreBackup"),
    });
    yield* sql.unsafe(`VACUUM INTO ${sqliteStringLiteral(rollbackDbPath)}`);
    yield* Effect.tryPromise({
      try: async () => {
        await fsyncFile(rollbackDbPath);
        verifyRollbackSnapshot(rollbackDbPath);
        await fsyncDirectory(rollbackDir);
      },
      catch: mapBackupError("restoreBackup"),
    });

    const liveWebhookSecretRefs = (yield* mainTableExistsWithSql(sql, "bot_webhooks"))
      ? (yield* sql<{ readonly token_ref: string; readonly hmac_secret_ref: string | null }>`
          SELECT token_ref, hmac_secret_ref FROM main.bot_webhooks
        `).flatMap((row) =>
          row.hmac_secret_ref === null ? [row.token_ref] : [row.token_ref, row.hmac_secret_ref],
        )
      : [];

    const applied = yield* applySnapshotToLive(sql, {
      stagedDbPath,
      alias,
      freezePendingOutbound,
      frozenAt,
    });
    enteredLiveApply = true;

    const postCommitIntegrity = yield* sql<{ readonly integrity_check: string }>`
      PRAGMA main.integrity_check
    `;
    const integrity = postCommitIntegrity[0]?.integrity_check;
    const seamFailed =
      options.afterApply === undefined
        ? false
        : Exit.isFailure(yield* Effect.exit(Effect.sync(() => options.afterApply?.())));
    if (seamFailed || integrity !== "ok") {
      const rolledBack = yield* Effect.exit(
        applySnapshotToLive(sql, {
          stagedDbPath: rollbackDbPath,
          alias: `${alias}_rollback`,
          freezePendingOutbound: false,
          frozenAt,
        }),
      );
      rollbackFailed = Exit.isFailure(rolledBack);
      return yield* new BotBackupError({
        operation: "restoreBackup",
        detail: Exit.isSuccess(rolledBack)
          ? `Post-restore integrity check failed; rolled back to ${rollbackDir}.`
          : `Post-restore integrity check failed and rollback to ${rollbackDir} failed.`,
        path: options.backupDir,
      });
    }

    const remainingWebhookRefs = new Set<string>();
    if (yield* mainTableExistsWithSql(sql, "bot_webhooks")) {
      const remainingRows = yield* sql<{
        readonly token_ref: string;
        readonly hmac_secret_ref: string | null;
      }>`
        SELECT token_ref, hmac_secret_ref FROM main.bot_webhooks
      `;
      for (const row of remainingRows) {
        remainingWebhookRefs.add(row.token_ref);
        if (row.hmac_secret_ref !== null) remainingWebhookRefs.add(row.hmac_secret_ref);
      }
    }
    yield* removeOrphanedRestoredWebhookSecrets(
      liveWebhookSecretRefs.filter((secretRef) => !remainingWebhookRefs.has(secretRef)),
      {
        secretsDir: options.secretsDir,
        context: { backupDir: verification.backupDir },
      },
    );

    return {
      backupDir: verification.backupDir,
      manifest: verification.manifest,
      backupId: verification.manifest.manifestDigest,
      schemaVersion: verification.manifest.db.schemaVersion,
      restoredBlobs: verification.manifest.blobs.length,
      frozenOutboxCount: applied.frozenOutboxCount,
      rollbackBackupDir: rollbackDir,
      requiresCoordinatorReconfirm: freezePendingOutbound,
    } satisfies BotBackupLiveRestoreResult;
  });

  const exit = yield* Effect.exit(program);
  // A failed rollback leaves the live database in the restored state, so the pre-restore
  // snapshot is the operator's only recovery path: never delete it in that case.
  const preserveRollbackDir = enteredLiveApply && rollbackFailed;
  const discarded = Exit.isFailure(exit)
    ? preserveRollbackDir
      ? [stagingDir]
      : [stagingDir, rollbackDir]
    : [stagingDir];
  yield* Effect.promise(async () => {
    for (const target of discarded) {
      await removePath(target).catch(() => undefined);
    }
  });
  return yield* exit;
});

export const createBackup = Effect.fn("BotBackupService.createBackup")(function* (
  options: CreateBotBackupOptions,
) {
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.tryPromise({
    try: () => createBackupImpl(options, createdAt),
    catch: mapBackupError("createBackup"),
  });
});

export const verifyBackup = Effect.fn("BotBackupService.verifyBackup")(function* (
  backupDir: string,
) {
  return yield* Effect.tryPromise({
    try: () => verifyBackupInternal(backupDir),
    catch: mapBackupError("verifyBackup"),
  });
});

export const restoreBackup = Effect.fn("BotBackupService.restoreBackup")(function* (
  options: RestoreBotBackupOptions,
) {
  const frozenAt = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.tryPromise({
    try: () => restoreBackupImpl(options, frozenAt),
    catch: mapBackupError("restoreBackup"),
  });
});

export interface BotBackupServiceShape {
  readonly createBackup: typeof createBackup;
  readonly verifyBackup: typeof verifyBackup;
  readonly restoreBackup: typeof restoreBackup;
  readonly restoreBackupIntoLiveDatabase: typeof restoreBackupIntoLiveDatabase;
}

export class BotBackupService extends Context.Service<BotBackupService, BotBackupServiceShape>()(
  "t3/bots/backup/BotBackupService",
) {}

export const layer: Layer.Layer<BotBackupService> = Layer.succeed(
  BotBackupService,
  BotBackupService.of({
    createBackup,
    verifyBackup,
    restoreBackup,
    restoreBackupIntoLiveDatabase,
  }),
);
