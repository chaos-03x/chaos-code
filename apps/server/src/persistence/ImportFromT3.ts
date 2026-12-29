// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- The snapshot importer copies live SQLite files and sidecars directly outside Effect services and stamps backup names with the wall clock.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import type { DesktopT3ImportPhase } from "@t3tools/contracts/ipc";
import * as Schema from "effect/Schema";

import { recordedMigrations } from "./databaseMigrationHead.ts";
import { checkMigrationHistory } from "./Migrations.ts";

const DATABASE_FILE_NAME = "statev2.sqlite";
const DATABASE_SNAPSHOT_FILES = [
  DATABASE_FILE_NAME,
  `${DATABASE_FILE_NAME}-wal`,
  `${DATABASE_FILE_NAME}-shm`,
] as const;
const IMPORTABLE_ENTRIES = new Set([
  ...DATABASE_SNAPSHOT_FILES,
  "attachments",
  "settings.json",
  "keybindings.json",
  "themes",
]);
const SENSITIVE_SKIPPED_ITEMS = [
  "auth_*",
  "peer_environment_links",
  "environment-id",
  "secrets",
] as const;
const AUTH_TOKEN_TABLES = new Set([
  "auth_pairing_links",
  "auth_sessions",
  "auth_connect_devices",
  "peer_environment_links",
]);
const DISARMED_QUEUE_TABLES = [
  "scheduled_task_webhook_pending",
  "workflow_triggers",
  "workflow_hooks",
  "pending_settle_scripts",
  "orchestration_v2_effect_outbox",
  "orchestration_v2_effect_outbox_next",
] as const;
const FICLONE_MAX_ATTEMPTS = 5;
const FICLONE_RETRY_DELAY_MS = 30;

export const T3_PENDING_IMPORT_DIR_NAME = ".pending-t3-import";
export const T3_PENDING_IMPORT_READY_FILE_NAME = "ready.json";

export interface T3UserDataSummary {
  readonly exists: boolean;
  readonly projectsCount: number;
  readonly threadsCount: number;
  readonly attachmentBytes: number;
  readonly hasSettings: boolean;
  readonly hasKeybindings: boolean;
  readonly hasThemes: boolean;
  readonly skippedFiles: ReadonlyArray<string>;
}

export interface T3UserDataFastInspection {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly sourceExists: boolean;
  readonly databaseBytes: number;
  /** Epoch milliseconds of the newest database or WAL write, or null when absent. */
  readonly databaseModifiedAt: number | null;
  readonly attachmentBytes: number;
  readonly hasSettings: boolean;
  readonly hasKeybindings: boolean;
  readonly hasThemes: boolean;
  readonly targetDatabaseExists: boolean;
  readonly targetDatabaseBytes: number;
  readonly targetHasBotsDatabase?: boolean;
  readonly skippedFiles: ReadonlyArray<string>;
  readonly pendingImportReady: boolean;
}

export interface ImportT3UserDataSnapshotOptions {
  readonly sourceDir: string;
  readonly targetDir: string;
  /** Replace an existing target database after the staged snapshot is complete. */
  readonly overwrite?: boolean;
}

export interface ImportT3UserDataSnapshotResult {
  readonly databasePath: string;
  readonly summary: T3UserDataSummary;
  readonly copiedFiles: ReadonlyArray<string>;
  readonly skippedFiles: ReadonlyArray<string>;
  readonly strippedTokenTables: ReadonlyArray<string>;
}

export interface ImportT3UserDataConfigOnlyOptions {
  readonly sourceDir: string;
  readonly targetDir: string;
}

export interface ImportT3UserDataConfigOnlyResult {
  readonly copiedFiles: ReadonlyArray<string>;
  readonly skippedFiles: ReadonlyArray<string>;
  readonly backupPaths: ReadonlyArray<string>;
}

export interface StageT3UserDataFullSnapshotOptions {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly onProgress?: (phase: DesktopT3ImportPhase) => void;
}

export interface StageT3UserDataFullSnapshotResult extends ImportT3UserDataSnapshotResult {
  readonly pendingDir: string;
  readonly readyPath: string;
}

export class T3ImportSourceMissingError extends Schema.TaggedError<T3ImportSourceMissingError>()(
  "T3ImportSourceMissingError",
  { sourceDir: Schema.String },
) {
  override get message() {
    return `No T3 Code database was found at ${NodePath.join(this.sourceDir, DATABASE_FILE_NAME)}.`;
  }
}

export class T3ImportConfigMissingError extends Schema.TaggedError<T3ImportConfigMissingError>()(
  "T3ImportConfigMissingError",
  { sourceDir: Schema.String },
) {
  override get message() {
    return `No T3 Code settings, keybindings, or themes were found at ${this.sourceDir}.`;
  }
}

export class T3ImportTargetExistsError extends Schema.TaggedError<T3ImportTargetExistsError>()(
  "T3ImportTargetExistsError",
  { targetDatabasePath: Schema.String },
) {
  override get message() {
    return `Refusing to overwrite existing Chaos database at ${this.targetDatabasePath}. Pass overwrite: true to replace it.`;
  }
}

export class T3ImportInvalidPathError extends Schema.TaggedError<T3ImportInvalidPathError>()(
  "T3ImportInvalidPathError",
  { sourceDir: Schema.String, targetDir: Schema.String },
) {
  override get message() {
    return `Refusing to import T3 Code data into itself (${this.sourceDir} -> ${this.targetDir}).`;
  }
}

export class T3ImportUnsupportedMigrationError extends Schema.TaggedError<T3ImportUnsupportedMigrationError>()(
  "T3ImportUnsupportedMigrationError",
  { databasePath: Schema.String, reason: Schema.String },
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

const statFile = async (path: string): Promise<NodeFS.Stats | null> => {
  try {
    const stat = await NodeFSP.stat(path);
    return stat.isFile() ? stat : null;
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
};

const readSourceListing = async (sourceDir: string): Promise<ReadonlyArray<string>> => {
  try {
    return (await NodeFSP.readdir(sourceDir)).sort();
  } catch (error) {
    if (isNotFoundError(error)) return [];
    throw error;
  }
};

const skippedEntriesOf = (entries: ReadonlyArray<string>): ReadonlyArray<string> => {
  const skipped: string[] = [];
  const push = (entry: string) => {
    if (!skipped.includes(entry)) skipped.push(entry);
  };
  for (const sensitive of SENSITIVE_SKIPPED_ITEMS) push(sensitive);
  for (const entry of entries) {
    if (!IMPORTABLE_ENTRIES.has(entry)) push(entry);
  }
  return skipped;
};

const backupTimestamp = (): string => new Date().toISOString().replaceAll(/[:.]/g, "-");

const delay = (ms: number): Promise<void> => NodeTimersPromises.setTimeout(ms);

export async function copyFileWithCloneFallback(
  source: string,
  destination: string,
): Promise<void> {
  try {
    await NodeFSP.copyFile(source, destination, NodeFS.constants.COPYFILE_FICLONE);
  } catch (error) {
    if (isNotFoundError(error)) throw error;
    await NodeFSP.copyFile(source, destination);
  }
}

interface SourceDatabaseSnapshot {
  readonly directory: string;
  readonly databasePath: string;
}

export type { SourceDatabaseSnapshot };

const signatureOf = async (sourceDir: string): Promise<string> => {
  const parts: Array<string> = [];
  for (const name of DATABASE_SNAPSHOT_FILES) {
    try {
      const stat = await NodeFSP.stat(NodePath.join(sourceDir, name), { bigint: true });
      parts.push(`${name}:${String(stat.size)}:${String(stat.mtimeNs)}`);
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      parts.push(`${name}:missing`);
    }
  }
  return parts.join("|");
};

const removeSnapshotFiles = async (directory: string): Promise<void> => {
  await Promise.all(
    DATABASE_SNAPSHOT_FILES.map((name) =>
      NodeFSP.rm(NodePath.join(directory, name), { force: true }),
    ),
  );
};

const readDatabaseQuickCheck = (databasePath: string): string | null => {
  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 5000;");
    const row = database.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
    const value = row === undefined ? undefined : Object.values(row)[0];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  } finally {
    try {
      database?.close();
    } catch {
      // A read-only handle has nothing to flush.
    }
  }
};

export function assertT3ImportMigrationSupported(databasePath: string): void {
  const recorded = recordedMigrations(databasePath);
  if (recorded === null) {
    throw new T3ImportUnsupportedMigrationError({
      databasePath,
      reason: `Could not read the migration history of the T3 Code database at ${databasePath} to confirm this build supports it.`,
    });
  }
  if ("message" in recorded) {
    throw new T3ImportUnsupportedMigrationError({
      databasePath,
      reason: recorded.message,
    });
  }
  const check = checkMigrationHistory(recorded);
  if (check.reason !== undefined) {
    throw new T3ImportUnsupportedMigrationError({
      databasePath,
      reason: check.reason,
    });
  }
}

export function assertT3ImportDatabaseSupported(databasePath: string): void {
  const quickCheck = readDatabaseQuickCheck(databasePath);
  if (quickCheck !== "ok") {
    throw new T3ImportUnsupportedMigrationError({
      databasePath,
      reason:
        quickCheck === null
          ? `The T3 Code database at ${databasePath} could not be read to confirm this build supports it.`
          : `The T3 Code database at ${databasePath} failed SQLite quick_check: ${quickCheck}`,
    });
  }
  assertT3ImportMigrationSupported(databasePath);
}

const removeDatabaseSidecars = async (databasePath: string): Promise<void> => {
  await Promise.all(
    ["-wal", "-shm", "-journal"].map((suffix) =>
      NodeFSP.rm(`${databasePath}${suffix}`, { force: true }),
    ),
  );
};

const backupSignatureOf = async (sourceDatabasePath: string): Promise<string> => {
  const parts: Array<string> = [];
  for (const suffix of ["", "-wal", "-shm"] as const) {
    const path = `${sourceDatabasePath}${suffix}`;
    try {
      const stat = await NodeFSP.stat(path, { bigint: true });
      parts.push(`${suffix}:${String(stat.size)}:${String(stat.mtimeNs)}`);
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      parts.push(`${suffix}:missing`);
    }
  }
  return parts.join("|");
};

// A clone plus checkpoint keeps the backup to one file without rewriting the database pages.
// Filesystems without reflinks use a byte copy, and a source changing mid-copy uses VACUUM INTO.
const cloneAndCheckpointDatabaseBackup = async (
  sourceDatabasePath: string,
  destinationPath: string,
): Promise<boolean> => {
  const workDir = await NodeFSP.mkdtemp(
    NodePath.join(NodePath.dirname(destinationPath), ".chaos-code-t3-backup-"),
  );
  const clonedDatabasePath = NodePath.join(workDir, "backup.sqlite");
  try {
    const before = await backupSignatureOf(sourceDatabasePath);
    for (const suffix of ["", "-wal", "-shm"] as const) {
      const sourcePath = `${sourceDatabasePath}${suffix}`;
      if (await pathExists(sourcePath)) {
        await copySnapshotFile(sourcePath, `${clonedDatabasePath}${suffix}`);
      } else {
        await NodeFSP.rm(`${clonedDatabasePath}${suffix}`, { force: true });
      }
    }
    if ((await backupSignatureOf(sourceDatabasePath)) !== before) return false;
    const database = new NodeSqlite.DatabaseSync(clonedDatabasePath);
    try {
      database.exec("PRAGMA busy_timeout = 5000;");
      database.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      database.exec("PRAGMA journal_mode = DELETE;");
    } finally {
      database.close();
    }
    await removeDatabaseSidecars(clonedDatabasePath);
    await NodeFSP.rm(destinationPath, { force: true });
    await removeDatabaseSidecars(destinationPath);
    await NodeFSP.rename(clonedDatabasePath, destinationPath);
    return true;
  } catch {
    return false;
  } finally {
    await NodeFSP.rm(workDir, { recursive: true, force: true });
  }
};

export async function backupDatabaseWithVacuumInto(
  sourceDatabasePath: string,
  destinationPath: string,
): Promise<void> {
  await NodeFSP.rm(destinationPath, { force: true });
  await removeDatabaseSidecars(destinationPath);
  const cloned = await cloneAndCheckpointDatabaseBackup(sourceDatabasePath, destinationPath);
  if (!cloned) {
    await NodeFSP.rm(destinationPath, { force: true });
    await removeDatabaseSidecars(destinationPath);
    const database = new NodeSqlite.DatabaseSync(sourceDatabasePath, { readOnly: true });
    try {
      database.exec("PRAGMA busy_timeout = 5000;");
      database.prepare("VACUUM INTO ?").run(destinationPath);
    } finally {
      database.close();
    }
  }
  const quickCheck = readDatabaseQuickCheck(destinationPath);
  if (quickCheck !== "ok") {
    await NodeFSP.rm(destinationPath, { force: true });
    throw new Error(
      `The backup database at ${destinationPath} failed SQLite quick_check${quickCheck === null ? "" : `: ${quickCheck}`}.`,
    );
  }
}

const vacuumSourceDatabase = async (sourceDir: string, destinationPath: string): Promise<void> => {
  await NodeFSP.rm(destinationPath, { force: true });
  const database = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, DATABASE_FILE_NAME), {
    readOnly: true,
  });
  try {
    database.exec("PRAGMA busy_timeout = 10000;");
    database.prepare("VACUUM INTO ?").run(destinationPath);
  } finally {
    database.close();
  }
};

// Node's COPYFILE_FICLONE silently falls back to a full copy on macOS; /bin/cp -c fails instead
// so an unsupported filesystem falls back to an explicit byte copy.
const cloneFileSameFilesystem = async (source: string, destination: string): Promise<void> => {
  if (NodeOS.type() === "Darwin") {
    await new Promise<void>((resolve, reject) => {
      NodeChildProcess.execFile(
        "/bin/cp",
        ["-c", source, destination],
        { encoding: "utf8" },
        (error) => {
          if (error !== null) reject(error);
          else resolve();
        },
      );
    });
    return;
  }
  await NodeFSP.copyFile(source, destination, NodeFS.constants.COPYFILE_FICLONE_FORCE);
};

const copySnapshotFile = async (source: string, destination: string): Promise<void> => {
  try {
    await cloneFileSameFilesystem(source, destination);
  } catch {
    await NodeFSP.copyFile(source, destination);
  }
};

// Snapshot files are cloned when the filesystem supports copy-on-write, then byte-copied, and
// only a live writer whose signatures never settle uses SQLite's online read-only snapshot.
const copySourceDatabaseSnapshot = async (
  sourceDir: string,
  workDirectory?: string,
): Promise<SourceDatabaseSnapshot> => {
  const root = workDirectory ?? NodeOS.tmpdir();
  await NodeFSP.mkdir(root, { recursive: true });
  const directory = await NodeFSP.mkdtemp(NodePath.join(root, ".chaos-code-t3-source-"));
  try {
    let copied = false;
    for (let attempt = 0; attempt < FICLONE_MAX_ATTEMPTS; attempt += 1) {
      const before = await signatureOf(sourceDir);
      let copyFailed = false;
      try {
        for (const name of DATABASE_SNAPSHOT_FILES) {
          const sourcePath = NodePath.join(sourceDir, name);
          const destinationPath = NodePath.join(directory, name);
          if (await pathExists(sourcePath)) {
            await copySnapshotFile(sourcePath, destinationPath);
          } else {
            await NodeFSP.rm(destinationPath, { force: true });
          }
        }
      } catch {
        copyFailed = true;
      }
      if (copyFailed) break;
      const after = await signatureOf(sourceDir);
      if (before === after) {
        copied = true;
        break;
      }
      if (attempt < FICLONE_MAX_ATTEMPTS - 1) await delay(FICLONE_RETRY_DELAY_MS);
    }
    if (!copied) {
      await removeSnapshotFiles(directory);
      const databasePath = NodePath.join(sourceDir, DATABASE_FILE_NAME);
      try {
        await vacuumSourceDatabase(sourceDir, NodePath.join(directory, DATABASE_FILE_NAME));
      } catch (error) {
        throw new T3ImportUnsupportedMigrationError({
          databasePath,
          reason: `The T3 Code database at ${databasePath} could not be read to confirm this build supports it${error instanceof Error && error.message.length > 0 ? `: ${error.message}` : ""}.`,
        });
      }
    }
    return { directory, databasePath: NodePath.join(directory, DATABASE_FILE_NAME) };
  } catch (error) {
    await NodeFSP.rm(directory, { recursive: true, force: true });
    throw error;
  }
};

const tableExists = (database: NodeSqlite.DatabaseSync, tableName: string): boolean =>
  database
    .prepare("SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(tableName) !== undefined;

const quotedIdentifier = (identifier: string): string => `"${identifier.replaceAll('"', '""')}"`;

const countRows = (database: NodeSqlite.DatabaseSync, tableName: string): number => {
  if (!tableExists(database, tableName)) return 0;
  const row = database
    .prepare(`SELECT COUNT(*) AS count FROM ${quotedIdentifier(tableName)}`)
    .get() as { readonly count?: number | bigint } | undefined;
  return Number(row?.count ?? 0);
};

const countDistinctRows = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
  column: string,
): number => {
  if (!tableExists(database, tableName)) return 0;
  const row = database
    .prepare(
      `SELECT COUNT(DISTINCT ${quotedIdentifier(column)}) AS count FROM ${quotedIdentifier(tableName)}`,
    )
    .get() as { readonly count?: number | bigint } | undefined;
  return Number(row?.count ?? 0);
};

const readCounts = (
  database: NodeSqlite.DatabaseSync,
): Pick<T3UserDataSummary, "projectsCount" | "threadsCount"> => {
  const v2Threads = countRows(database, "orchestration_v2_projection_threads");
  const legacyThreads = countRows(database, "projection_threads");
  const legacyProjects = countRows(database, "projection_projects");
  const v2Projects = countDistinctRows(
    database,
    "orchestration_v2_projection_threads",
    "project_id",
  );
  return {
    projectsCount: legacyProjects > 0 ? legacyProjects : v2Projects,
    threadsCount: v2Threads > 0 ? v2Threads : legacyThreads,
  };
};

const directoryBytes = async (root: string): Promise<number> => {
  let total = 0;
  const walk = async (directory: string): Promise<void> => {
    const entries = await NodeFSP.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = NodePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
      } else if (entry.isFile()) {
        total += (await NodeFSP.lstat(entryPath)).size;
      }
    }
  };
  try {
    await walk(root);
  } catch (error) {
    if (isNotFoundError(error)) return 0;
    throw error;
  }
  return total;
};

export async function inspectT3UserDataFast(
  sourceDirInput: string,
  targetDirInput: string,
): Promise<T3UserDataFastInspection> {
  const sourceDir = NodePath.resolve(sourceDirInput);
  const targetDir = NodePath.resolve(targetDirInput);
  let sourceExists = false;
  try {
    sourceExists = (await NodeFSP.stat(sourceDir)).isDirectory();
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
  }
  const entries = sourceExists ? await readSourceListing(sourceDir) : [];
  const databaseStat = sourceExists
    ? await statFile(NodePath.join(sourceDir, DATABASE_FILE_NAME))
    : null;
  const walStat = sourceExists
    ? await statFile(NodePath.join(sourceDir, `${DATABASE_FILE_NAME}-wal`))
    : null;
  const targetDatabaseStat = await statFile(NodePath.join(targetDir, DATABASE_FILE_NAME));
  const targetWalStat = await statFile(NodePath.join(targetDir, `${DATABASE_FILE_NAME}-wal`));
  const targetBotsStat = await statFile(NodePath.join(targetDir, "bots.sqlite"));
  const [attachmentBytes, hasSettings, hasKeybindings, hasThemes, pendingImportReady] =
    await Promise.all([
      sourceExists ? directoryBytes(NodePath.join(sourceDir, "attachments")) : Promise.resolve(0),
      sourceExists ? pathExists(NodePath.join(sourceDir, "settings.json")) : Promise.resolve(false),
      sourceExists
        ? pathExists(NodePath.join(sourceDir, "keybindings.json"))
        : Promise.resolve(false),
      sourceExists ? pathExists(NodePath.join(sourceDir, "themes")) : Promise.resolve(false),
      pathExists(
        NodePath.join(targetDir, T3_PENDING_IMPORT_DIR_NAME, T3_PENDING_IMPORT_READY_FILE_NAME),
      ),
    ]);
  const modifiedAt = databaseStat ? Math.max(databaseStat.mtimeMs, walStat?.mtimeMs ?? 0) : null;
  return {
    sourceDir,
    targetDir,
    sourceExists,
    databaseBytes: (databaseStat?.size ?? 0) + (walStat?.size ?? 0),
    databaseModifiedAt: modifiedAt,
    attachmentBytes,
    hasSettings,
    hasKeybindings,
    hasThemes,
    targetDatabaseExists: targetDatabaseStat !== null,
    targetDatabaseBytes: (targetDatabaseStat?.size ?? 0) + (targetWalStat?.size ?? 0),
    targetHasBotsDatabase: targetBotsStat !== null,
    skippedFiles: skippedEntriesOf(entries),
    pendingImportReady,
  };
}

const scanDatabaseSnapshot = async (
  sourceDir: string,
  entries: ReadonlyArray<string>,
  snapshot: SourceDatabaseSnapshot,
): Promise<T3UserDataSummary> => {
  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(snapshot.databasePath, { readOnly: true });
    const counts = readCounts(database);
    const attachmentsDir = NodePath.join(sourceDir, "attachments");
    const themesDir = NodePath.join(sourceDir, "themes");
    const [attachmentBytes, hasSettings, hasKeybindings, hasThemes] = await Promise.all([
      directoryBytes(attachmentsDir),
      pathExists(NodePath.join(sourceDir, "settings.json")),
      pathExists(NodePath.join(sourceDir, "keybindings.json")),
      pathExists(themesDir),
    ]);
    return {
      exists: true,
      ...counts,
      attachmentBytes,
      hasSettings,
      hasKeybindings,
      hasThemes,
      skippedFiles: skippedEntriesOf(entries),
    };
  } catch {
    return {
      exists: true,
      projectsCount: 0,
      threadsCount: 0,
      attachmentBytes: await directoryBytes(NodePath.join(sourceDir, "attachments")),
      hasSettings: await pathExists(NodePath.join(sourceDir, "settings.json")),
      hasKeybindings: await pathExists(NodePath.join(sourceDir, "keybindings.json")),
      hasThemes: await pathExists(NodePath.join(sourceDir, "themes")),
      skippedFiles: skippedEntriesOf(entries),
    };
  } finally {
    database?.close();
  }
};

const emptySummary = (skippedFiles: ReadonlyArray<string> = []): T3UserDataSummary => ({
  exists: false,
  projectsCount: 0,
  threadsCount: 0,
  attachmentBytes: 0,
  hasSettings: false,
  hasKeybindings: false,
  hasThemes: false,
  skippedFiles,
});

export async function scanT3UserData(sourceDir: string): Promise<T3UserDataSummary> {
  const entries = await readSourceListing(sourceDir);
  if (!(await pathExists(NodePath.join(sourceDir, DATABASE_FILE_NAME)))) {
    return emptySummary(skippedEntriesOf(entries));
  }
  const snapshot = await copySourceDatabaseSnapshot(sourceDir);
  try {
    return await scanDatabaseSnapshot(sourceDir, entries, snapshot);
  } finally {
    await NodeFSP.rm(snapshot.directory, { recursive: true, force: true });
  }
}

interface CopiedDirectoryResult {
  readonly skipped: ReadonlyArray<string>;
  readonly bytes: number;
  readonly created: boolean;
}

const copyRegularDirectory = async (
  source: string,
  destination: string,
): Promise<CopiedDirectoryResult> => {
  const skipped: string[] = [];
  let bytes = 0;
  let created = false;
  const walk = async (from: string, to: string): Promise<void> => {
    let entries;
    try {
      entries = await NodeFSP.readdir(from, { withFileTypes: true });
    } catch (error) {
      if (isNotFoundError(error)) return;
      throw error;
    }
    await NodeFSP.mkdir(to, { recursive: true });
    created = true;
    for (const entry of entries) {
      const sourcePath = NodePath.join(from, entry.name);
      const destinationPath = NodePath.join(to, entry.name);
      if (entry.isDirectory()) {
        await walk(sourcePath, destinationPath);
      } else if (entry.isFile()) {
        const stat = await NodeFSP.lstat(sourcePath);
        await copyFileWithCloneFallback(sourcePath, destinationPath);
        bytes += stat.size;
      } else {
        skipped.push(NodePath.relative(source, sourcePath));
      }
    }
  };
  try {
    const stat = await NodeFSP.lstat(source);
    if (!stat.isDirectory()) return { skipped, bytes, created };
  } catch (error) {
    if (isNotFoundError(error)) return { skipped, bytes, created };
    throw error;
  }
  await walk(source, destination);
  return { skipped, bytes, created };
};

const removeSqliteSidecars = async (databasePath: string): Promise<void> => {
  await Promise.all(
    ["-wal", "-shm", "-journal"].map((suffix) =>
      NodeFSP.rm(`${databasePath}${suffix}`, { force: true }),
    ),
  );
};

export const isSameOrNestedPath = (sourceDir: string, targetDir: string): boolean => {
  if (sourceDir === targetDir) return true;
  const relative = NodePath.relative(sourceDir, targetDir);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
};

export async function importT3UserDataConfigOnly(
  options: ImportT3UserDataConfigOnlyOptions,
): Promise<ImportT3UserDataConfigOnlyResult> {
  const sourceDir = NodePath.resolve(options.sourceDir);
  const targetDir = NodePath.resolve(options.targetDir);
  if (isSameOrNestedPath(sourceDir, targetDir) || isSameOrNestedPath(targetDir, sourceDir)) {
    throw new T3ImportInvalidPathError({ sourceDir, targetDir });
  }
  const entries = await readSourceListing(sourceDir);
  const hasSettings = await pathExists(NodePath.join(sourceDir, "settings.json"));
  const hasKeybindings = await pathExists(NodePath.join(sourceDir, "keybindings.json"));
  const hasThemes = await pathExists(NodePath.join(sourceDir, "themes"));
  if (!hasSettings && !hasKeybindings && !hasThemes) {
    throw new T3ImportConfigMissingError({ sourceDir });
  }
  await NodeFSP.mkdir(targetDir, { recursive: true });
  const timestamp = backupTimestamp();
  const suffix = `${timestamp}-${NodeCrypto.randomUUID().slice(0, 8)}`;
  const backupPaths: Array<string> = [];
  const copiedFiles: Array<string> = [];
  const skippedNested: Array<string> = [];

  if (hasSettings) {
    const targetSettingsPath = NodePath.join(targetDir, "settings.json");
    if (await pathExists(targetSettingsPath)) {
      const backupPath = NodePath.join(targetDir, `settings.json.pre-import-${timestamp}.bak`);
      await copyFileWithCloneFallback(targetSettingsPath, backupPath);
      backupPaths.push(backupPath);
    }
  }

  for (const fileName of ["settings.json", "keybindings.json"] as const) {
    const sourcePath = NodePath.join(sourceDir, fileName);
    if (!(await pathExists(sourcePath))) continue;
    const targetPath = NodePath.join(targetDir, fileName);
    const temporaryPath = NodePath.join(targetDir, `.chaos-code-t3-config-${suffix}-${fileName}`);
    await copyFileWithCloneFallback(sourcePath, temporaryPath);
    await NodeFSP.rm(targetPath, { force: true });
    await NodeFSP.rename(temporaryPath, targetPath);
    copiedFiles.push(fileName);
  }

  if (hasThemes) {
    const temporaryThemesDir = NodePath.join(targetDir, `.chaos-code-t3-themes-${suffix}`);
    const { skipped } = await copyRegularDirectory(
      NodePath.join(sourceDir, "themes"),
      temporaryThemesDir,
    );
    const targetThemesDir = NodePath.join(targetDir, "themes");
    await NodeFSP.rm(targetThemesDir, { recursive: true, force: true });
    await NodeFSP.rename(temporaryThemesDir, targetThemesDir);
    copiedFiles.push("themes");
    for (const entry of skipped) skippedNested.push(NodePath.join("themes", entry));
  }

  const skippedFiles = [...skippedEntriesOf(entries)];
  for (const entry of skippedNested) {
    if (!skippedFiles.includes(entry)) skippedFiles.push(entry);
  }
  return { copiedFiles, skippedFiles, backupPaths };
}

const tableColumns = (
  database: NodeSqlite.DatabaseSync,
  tableName: string,
): ReadonlySet<string> => {
  const rows = database
    .prepare(`PRAGMA table_info(${quotedIdentifier(tableName)})`)
    .all() as ReadonlyArray<{
    readonly name?: unknown;
  }>;
  const columns = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === "string") columns.add(row.name);
  }
  return columns;
};

const disarmImportedExecutionAuthority = (database: NodeSqlite.DatabaseSync): void => {
  if (tableExists(database, "scheduled_tasks")) {
    const columns = tableColumns(database, "scheduled_tasks");
    const assignments: Array<string> = [];
    if (columns.has("enabled")) assignments.push("enabled = 0");
    if (columns.has("next_run_at")) assignments.push("next_run_at = NULL");
    if (columns.has("last_run_status")) {
      assignments.push(
        "last_run_status = CASE WHEN last_run_status = 'running' THEN 'interrupted' ELSE last_run_status END",
      );
    }
    for (const column of ["webhook_token", "webhook_secret", "pending_outcome_message_id"]) {
      if (columns.has(column)) assignments.push(`${column} = NULL`);
    }
    if (assignments.length > 0) {
      database.exec(`UPDATE scheduled_tasks SET ${assignments.join(", ")}`);
    }
  }
  for (const tableName of DISARMED_QUEUE_TABLES) {
    if (tableExists(database, tableName)) {
      database.exec(`DELETE FROM ${quotedIdentifier(tableName)}`);
    }
  }
};

const sanitizeImportedDatabase = (databasePath: string): ReadonlyArray<string> => {
  const database = new NodeSqlite.DatabaseSync(databasePath);
  try {
    database.exec("PRAGMA secure_delete = ON;");
    const tables = database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND (name LIKE 'auth_%' OR name = 'peer_environment_links') ORDER BY name",
      )
      .all();
    const stripped: Array<string> = [];
    for (const row of tables) {
      if (typeof row.name !== "string") continue;
      database.exec(`DELETE FROM ${quotedIdentifier(row.name)}`);
      if (AUTH_TOKEN_TABLES.has(row.name) || row.name.startsWith("auth_")) {
        stripped.push(row.name);
      }
    }
    disarmImportedExecutionAuthority(database);
    database.exec("PRAGMA journal_mode = DELETE;");
    return stripped;
  } finally {
    database.close();
  }
};

const copyFileIfExists = async (source: string, destination: string): Promise<boolean> => {
  try {
    const stat = await NodeFSP.lstat(source);
    if (!stat.isFile()) return false;
    await copyFileWithCloneFallback(source, destination);
    return true;
  } catch (error) {
    if (isNotFoundError(error)) return false;
    throw error;
  }
};

export async function stageT3UserDataFullSnapshotInProcess(
  options: StageT3UserDataFullSnapshotOptions,
): Promise<StageT3UserDataFullSnapshotResult> {
  const sourceDir = NodePath.resolve(options.sourceDir);
  const targetDir = NodePath.resolve(options.targetDir);
  if (isSameOrNestedPath(sourceDir, targetDir) || isSameOrNestedPath(targetDir, sourceDir)) {
    throw new T3ImportInvalidPathError({ sourceDir, targetDir });
  }
  if (!(await pathExists(NodePath.join(sourceDir, DATABASE_FILE_NAME)))) {
    throw new T3ImportSourceMissingError({ sourceDir });
  }
  const pendingDir = NodePath.join(targetDir, T3_PENDING_IMPORT_DIR_NAME);
  const stagedDatabasePath = NodePath.join(pendingDir, DATABASE_FILE_NAME);
  let snapshotDirectory: string | undefined;
  try {
    options.onProgress?.("inspecting");
    await NodeFSP.mkdir(targetDir, { recursive: true });
    await NodeFSP.rm(pendingDir, { recursive: true, force: true });
    await NodeFSP.mkdir(pendingDir, { recursive: true });
    const entries = (await NodeFSP.readdir(sourceDir)).sort();

    options.onProgress?.("copying_database");
    const snapshot = await copySourceDatabaseSnapshot(sourceDir, targetDir);
    snapshotDirectory = snapshot.directory;
    for (const name of DATABASE_SNAPSHOT_FILES) {
      const sourcePath = NodePath.join(snapshot.directory, name);
      if (!(await pathExists(sourcePath))) continue;
      const destinationPath = NodePath.join(pendingDir, name);
      await NodeFSP.rm(destinationPath, { force: true });
      await NodeFSP.rename(sourcePath, destinationPath);
    }
    await NodeFSP.rm(snapshot.directory, { recursive: true, force: true });
    snapshotDirectory = undefined;

    assertT3ImportMigrationSupported(stagedDatabasePath);

    options.onProgress?.("sanitizing_database");
    const strippedTokenTables = sanitizeImportedDatabase(stagedDatabasePath);
    await removeSqliteSidecars(stagedDatabasePath);
    let counts: Pick<T3UserDataSummary, "projectsCount" | "threadsCount"> = {
      projectsCount: 0,
      threadsCount: 0,
    };
    try {
      const database = new NodeSqlite.DatabaseSync(stagedDatabasePath, { readOnly: true });
      try {
        counts = readCounts(database);
      } finally {
        database.close();
      }
    } catch {
      counts = { projectsCount: 0, threadsCount: 0 };
    }

    options.onProgress?.("copying_attachments");
    const copiedFiles: Array<string> = [DATABASE_FILE_NAME];
    const skippedNested: Array<string> = [];
    const attachmentsResult = await copyRegularDirectory(
      NodePath.join(sourceDir, "attachments"),
      NodePath.join(pendingDir, "attachments"),
    );
    if (attachmentsResult.created) copiedFiles.push("attachments");
    for (const entry of attachmentsResult.skipped) {
      skippedNested.push(NodePath.join("attachments", entry));
    }

    options.onProgress?.("copying_config");
    const themesResult = await copyRegularDirectory(
      NodePath.join(sourceDir, "themes"),
      NodePath.join(pendingDir, "themes"),
    );
    if (themesResult.created) copiedFiles.push("themes");
    for (const entry of themesResult.skipped) {
      skippedNested.push(NodePath.join("themes", entry));
    }
    for (const fileName of ["settings.json", "keybindings.json"]) {
      if (
        await copyFileIfExists(
          NodePath.join(sourceDir, fileName),
          NodePath.join(pendingDir, fileName),
        )
      ) {
        copiedFiles.push(fileName);
      }
    }

    const skippedFiles = [...skippedEntriesOf(entries)];
    for (const entry of skippedNested) {
      if (!skippedFiles.includes(entry)) skippedFiles.push(entry);
    }
    const summary: T3UserDataSummary = {
      exists: true,
      projectsCount: counts.projectsCount,
      threadsCount: counts.threadsCount,
      attachmentBytes: attachmentsResult.bytes,
      hasSettings: copiedFiles.includes("settings.json"),
      hasKeybindings: copiedFiles.includes("keybindings.json"),
      hasThemes: copiedFiles.includes("themes"),
      skippedFiles,
    };
    const readyPath = NodePath.join(pendingDir, T3_PENDING_IMPORT_READY_FILE_NAME);
    const temporaryReadyPath = `${readyPath}.tmp`;
    await NodeFSP.writeFile(
      temporaryReadyPath,
      JSON.stringify({
        version: 1,
        mode: "full_snapshot",
        createdAt: new Date().toISOString(),
        sourceDir,
        targetDir,
        copiedFiles,
        skippedFiles,
        strippedTokenTables,
      }),
    );
    await NodeFSP.rename(temporaryReadyPath, readyPath);
    options.onProgress?.("ready_to_relaunch");
    return {
      databasePath: stagedDatabasePath,
      pendingDir,
      readyPath,
      summary,
      copiedFiles,
      skippedFiles,
      strippedTokenTables,
    };
  } catch (error) {
    if (snapshotDirectory !== undefined) {
      try {
        await NodeFSP.rm(snapshotDirectory, { recursive: true, force: true });
      } catch {
        // The snapshot directory is temporary; a failed cleanup must not mask the import error.
      }
    }
    try {
      await NodeFSP.rm(pendingDir, { recursive: true, force: true });
    } catch {
      // The pending directory is best-effort cleanup on failure.
    }
    options.onProgress?.("failed");
    throw error;
  }
}

export async function stageT3UserDataFullSnapshot(
  options: StageT3UserDataFullSnapshotOptions,
): Promise<StageT3UserDataFullSnapshotResult> {
  return stageT3UserDataFullSnapshotInProcess(options);
}

export async function importT3UserDataSnapshot(
  options: ImportT3UserDataSnapshotOptions,
): Promise<ImportT3UserDataSnapshotResult> {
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
  if ((await pathExists(targetDatabasePath)) && options.overwrite !== true) {
    throw new T3ImportTargetExistsError({ targetDatabasePath });
  }

  const staged = await stageT3UserDataFullSnapshot({ sourceDir, targetDir });
  try {
    assertT3ImportDatabaseSupported(staged.databasePath);
    for (const name of ["attachments", "themes", "settings.json", "keybindings.json"] as const) {
      const stagedPath = NodePath.join(staged.pendingDir, name);
      if (!(await pathExists(stagedPath))) continue;
      const targetPath = NodePath.join(targetDir, name);
      await NodeFSP.rm(targetPath, { recursive: true, force: true });
      await NodeFSP.rename(stagedPath, targetPath);
    }
    // The database rename is the completion point after sidecars and attachments are in place.
    await removeSqliteSidecars(targetDatabasePath);
    await NodeFSP.rm(targetDatabasePath, { recursive: true, force: true });
    await NodeFSP.rename(NodePath.join(staged.pendingDir, DATABASE_FILE_NAME), targetDatabasePath);
    return {
      databasePath: targetDatabasePath,
      summary: staged.summary,
      copiedFiles: staged.copiedFiles,
      skippedFiles: staged.skippedFiles,
      strippedTokenTables: staged.strippedTokenTables,
    };
  } finally {
    await NodeFSP.rm(staged.pendingDir, { recursive: true, force: true });
  }
}

export function defaultT3UserDataDir(homeDirectory: string): string {
  return NodePath.join(homeDirectory, ".t3", "userdata");
}

export function defaultChaosCodeUserDataDir(homeDirectory: string): string {
  return NodePath.join(homeDirectory, ".chaos-code", "userdata");
}

export function formatT3UserDataSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"] as const;
  let value = bytes;
  let unitIndex = -1;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex === -1 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}
