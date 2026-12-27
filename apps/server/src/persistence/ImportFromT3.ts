// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- The snapshot importer copies live SQLite files and sidecars directly outside Effect services and stamps backup names with the wall clock.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeWorkerThreads from "node:worker_threads";
import type { DesktopT3ImportPhase } from "@t3tools/contracts/ipc";
import * as Schema from "effect/Schema";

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
    return `Refusing to overwrite existing Chaos Code database at ${this.targetDatabasePath}. Pass overwrite: true to replace it.`;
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

// Clone the database and WAL sidecars into a private directory when the filesystem supports
// copy-on-write clones; a live writer keeps changing the WAL, so fall back to SQLite's online
// read-only snapshot instead of failing when the signatures never settle.
const copySourceDatabaseSnapshot = async (
  sourceDir: string,
  workDirectory?: string,
): Promise<SourceDatabaseSnapshot> => {
  const root = workDirectory ?? NodeOS.tmpdir();
  await NodeFSP.mkdir(root, { recursive: true });
  const directory = await NodeFSP.mkdtemp(NodePath.join(root, ".chaos-code-t3-source-"));
  try {
    let cloned = false;
    for (let attempt = 0; attempt < FICLONE_MAX_ATTEMPTS; attempt += 1) {
      const before = await signatureOf(sourceDir);
      let copyFailed = false;
      try {
        for (const name of DATABASE_SNAPSHOT_FILES) {
          const sourcePath = NodePath.join(sourceDir, name);
          const destinationPath = NodePath.join(directory, name);
          if (await pathExists(sourcePath)) {
            await NodeFSP.copyFile(sourcePath, destinationPath, NodeFS.constants.COPYFILE_FICLONE);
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
        cloned = true;
        break;
      }
      if (attempt < FICLONE_MAX_ATTEMPTS - 1) await delay(FICLONE_RETRY_DELAY_MS);
    }
    if (!cloned) {
      await removeSnapshotFiles(directory);
      await vacuumSourceDatabase(sourceDir, NodePath.join(directory, DATABASE_FILE_NAME));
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

const copyRegularDirectory = async (
  source: string,
  destination: string,
): Promise<ReadonlyArray<string>> => {
  const skipped: string[] = [];
  const walk = async (from: string, to: string): Promise<void> => {
    let entries;
    try {
      entries = await NodeFSP.readdir(from, { withFileTypes: true });
    } catch (error) {
      if (isNotFoundError(error)) return;
      throw error;
    }
    await NodeFSP.mkdir(to, { recursive: true });
    for (const entry of entries) {
      const sourcePath = NodePath.join(from, entry.name);
      const destinationPath = NodePath.join(to, entry.name);
      if (entry.isDirectory()) {
        await walk(sourcePath, destinationPath);
      } else if (entry.isFile()) {
        await copyFileWithCloneFallback(sourcePath, destinationPath);
      } else {
        skipped.push(NodePath.relative(source, sourcePath));
      }
    }
  };
  try {
    const stat = await NodeFSP.lstat(source);
    if (!stat.isDirectory()) return skipped;
  } catch (error) {
    if (isNotFoundError(error)) return skipped;
    throw error;
  }
  await walk(source, destination);
  return skipped;
};

const removeSqliteSidecars = async (databasePath: string): Promise<void> => {
  await Promise.all(
    ["-wal", "-shm", "-journal"].map((suffix) =>
      NodeFSP.rm(`${databasePath}${suffix}`, { force: true }),
    ),
  );
};

const isSameOrNestedPath = (sourceDir: string, targetDir: string): boolean => {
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
    const skipped = await copyRegularDirectory(
      NodePath.join(sourceDir, "themes"),
      temporaryThemesDir,
    );
    const targetThemesDir = NodePath.join(targetDir, "themes");
    await NodeFSP.rm(targetThemesDir, { recursive: true, force: true });
    await NodeFSP.rename(temporaryThemesDir, targetThemesDir);
    copiedFiles.push("themes");
    skippedNested.push(...skipped.map((entry) => NodePath.join("themes", entry)));
  }

  const skippedFiles = [...skippedEntriesOf(entries)];
  for (const entry of skippedNested) {
    if (!skippedFiles.includes(entry)) skippedFiles.push(entry);
  }
  return { copiedFiles, skippedFiles, backupPaths };
}

const FULL_SNAPSHOT_WORKER_SOURCE = `
"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const NodeFS = require("node:fs");
const NodeFSP = require("node:fs/promises");
const NodePath = require("node:path");
const NodeSqlite = require("node:sqlite");

const DATABASE_FILE_NAME = "statev2.sqlite";
const DATABASE_SNAPSHOT_FILES = [DATABASE_FILE_NAME, DATABASE_FILE_NAME + "-wal", DATABASE_FILE_NAME + "-shm"];
const IMPORTABLE_ENTRIES = new Set([
  DATABASE_FILE_NAME,
  DATABASE_FILE_NAME + "-wal",
  DATABASE_FILE_NAME + "-shm",
  "attachments",
  "settings.json",
  "keybindings.json",
  "themes",
]);
const AUTH_TOKEN_TABLES = new Set([
  "auth_pairing_links",
  "auth_sessions",
  "auth_connect_devices",
  "peer_environment_links",
]);
const SENSITIVE_SKIPPED_ITEMS = ["auth_*", "peer_environment_links", "environment-id", "secrets"];
const PENDING_DIR_NAME = ".pending-t3-import";
const READY_FILE_NAME = "ready.json";
const FICLONE_MAX_ATTEMPTS = 5;
const FICLONE_RETRY_DELAY_MS = 30;

const postProgress = (phase) => {
  parentPort.postMessage({ type: "progress", phase });
};
const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const isNotFoundError = (error) =>
  typeof error === "object" && error !== null && error.code === "ENOENT";
const pathExists = async (path) => {
  try {
    await NodeFSP.lstat(path);
    return true;
  } catch (error) {
    if (isNotFoundError(error)) return false;
    throw error;
  }
};
const copyFileWithCloneFallback = async (source, destination) => {
  try {
    await NodeFSP.copyFile(source, destination, NodeFS.constants.COPYFILE_FICLONE);
  } catch (error) {
    if (isNotFoundError(error)) throw error;
    await NodeFSP.copyFile(source, destination);
  }
};
const signatureOf = async (sourceDir) => {
  const parts = [];
  for (const name of DATABASE_SNAPSHOT_FILES) {
    try {
      const stat = await NodeFSP.stat(NodePath.join(sourceDir, name), { bigint: true });
      parts.push(name + ":" + String(stat.size) + ":" + String(stat.mtimeNs));
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      parts.push(name + ":missing");
    }
  }
  return parts.join("|");
};
const removeSnapshotFiles = async (directory) => {
  await Promise.all(DATABASE_SNAPSHOT_FILES.map((name) =>
    NodeFSP.rm(NodePath.join(directory, name), { force: true }),
  ));
};
const vacuumSourceDatabase = async (sourceDir, destinationPath) => {
  await NodeFSP.rm(destinationPath, { force: true });
  const database = new NodeSqlite.DatabaseSync(NodePath.join(sourceDir, DATABASE_FILE_NAME), { readOnly: true });
  try {
    database.exec("PRAGMA busy_timeout = 10000;");
    database.prepare("VACUUM INTO ?").run(destinationPath);
  } finally {
    database.close();
  }
};
const quotedIdentifier = (identifier) => '"' + identifier.replaceAll('"', '""') + '"';
const tableExists = (database, tableName) =>
  database.prepare("SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?").get(tableName) !== undefined;
const countRows = (database, tableName) => {
  if (!tableExists(database, tableName)) return 0;
  const row = database.prepare("SELECT COUNT(*) AS count FROM " + quotedIdentifier(tableName)).get();
  return Number(row && row.count !== undefined ? row.count : 0);
};
const countDistinctRows = (database, tableName, column) => {
  if (!tableExists(database, tableName)) return 0;
  const row = database.prepare(
    "SELECT COUNT(DISTINCT " + quotedIdentifier(column) + ") AS count FROM " + quotedIdentifier(tableName),
  ).get();
  return Number(row && row.count !== undefined ? row.count : 0);
};
const readCounts = (database) => {
  const v2Threads = countRows(database, "orchestration_v2_projection_threads");
  const legacyThreads = countRows(database, "projection_threads");
  const legacyProjects = countRows(database, "projection_projects");
  const v2Projects = countDistinctRows(database, "orchestration_v2_projection_threads", "project_id");
  return {
    projectsCount: legacyProjects > 0 ? legacyProjects : v2Projects,
    threadsCount: v2Threads > 0 ? v2Threads : legacyThreads,
  };
};
const stripLiveAuthState = (databasePath) => {
  const database = new NodeSqlite.DatabaseSync(databasePath);
  try {
    database.exec("PRAGMA secure_delete = ON;");
    const tables = database.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND (name LIKE 'auth_%' OR name = 'peer_environment_links') ORDER BY name",
    ).all();
    const stripped = [];
    for (const row of tables) {
      if (typeof row.name !== "string") continue;
      database.exec("DELETE FROM " + quotedIdentifier(row.name));
      if (AUTH_TOKEN_TABLES.has(row.name) || row.name.startsWith("auth_")) stripped.push(row.name);
    }
    database.exec("PRAGMA journal_mode = DELETE;");
    return stripped;
  } finally {
    database.close();
  }
};
const removeSqliteSidecars = async (databasePath) => {
  await Promise.all(["-wal", "-shm", "-journal"].map((suffix) =>
    NodeFSP.rm(databasePath + suffix, { force: true }),
  ));
};
const copyRegularDirectory = async (source, destination) => {
  const skipped = [];
  let bytes = 0;
  let created = false;
  const walk = async (from, to) => {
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
const copyFileIfExists = async (source, destination) => {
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
const skippedEntriesOf = (entries) => {
  const skipped = [];
  const push = (entry) => {
    if (!skipped.includes(entry)) skipped.push(entry);
  };
  for (const sensitive of SENSITIVE_SKIPPED_ITEMS) push(sensitive);
  for (const entry of entries) {
    if (!IMPORTABLE_ENTRIES.has(entry)) push(entry);
  }
  return skipped;
};

(async () => {
  const { sourceDir, targetDir } = workerData;
  const pendingDir = NodePath.join(targetDir, PENDING_DIR_NAME);
  const stagedDatabasePath = NodePath.join(pendingDir, DATABASE_FILE_NAME);
  let cloneDirectory;
  try {
    postProgress("inspecting");
    await NodeFSP.mkdir(targetDir, { recursive: true });
    await NodeFSP.rm(pendingDir, { recursive: true, force: true });
    await NodeFSP.mkdir(pendingDir, { recursive: true });
    const entries = (await NodeFSP.readdir(sourceDir)).sort();

    postProgress("copying_database");
    cloneDirectory = await NodeFSP.mkdtemp(NodePath.join(targetDir, ".chaos-code-t3-source-"));
    let cloned = false;
    for (let attempt = 0; attempt < FICLONE_MAX_ATTEMPTS; attempt += 1) {
      const before = await signatureOf(sourceDir);
      let copyFailed = false;
      try {
        for (const name of DATABASE_SNAPSHOT_FILES) {
          const sourcePath = NodePath.join(sourceDir, name);
          const destinationPath = NodePath.join(cloneDirectory, name);
          if (await pathExists(sourcePath)) {
            await NodeFSP.copyFile(sourcePath, destinationPath, NodeFS.constants.COPYFILE_FICLONE);
          } else {
            await NodeFSP.rm(destinationPath, { force: true });
          }
        }
      } catch (error) {
        copyFailed = true;
      }
      if (copyFailed) break;
      const after = await signatureOf(sourceDir);
      if (before === after) {
        cloned = true;
        break;
      }
      if (attempt < FICLONE_MAX_ATTEMPTS - 1) await delay(FICLONE_RETRY_DELAY_MS);
    }
    if (cloned) {
      for (const name of DATABASE_SNAPSHOT_FILES) {
        const sourcePath = NodePath.join(cloneDirectory, name);
        if (await pathExists(sourcePath)) {
          const destinationPath = NodePath.join(pendingDir, name);
          await NodeFSP.rm(destinationPath, { force: true });
          await NodeFSP.rename(sourcePath, destinationPath);
        }
      }
      await NodeFSP.rm(cloneDirectory, { recursive: true, force: true });
      cloneDirectory = undefined;
    } else {
      await removeSnapshotFiles(cloneDirectory);
      await NodeFSP.rm(cloneDirectory, { recursive: true, force: true });
      cloneDirectory = undefined;
      await vacuumSourceDatabase(sourceDir, stagedDatabasePath);
    }

    postProgress("sanitizing_database");
    const strippedTokenTables = stripLiveAuthState(stagedDatabasePath);
    await removeSqliteSidecars(stagedDatabasePath);
    let counts = { projectsCount: 0, threadsCount: 0 };
    try {
      const database = new NodeSqlite.DatabaseSync(stagedDatabasePath, { readOnly: true });
      try {
        counts = readCounts(database);
      } finally {
        database.close();
      }
    } catch (error) {
      counts = { projectsCount: 0, threadsCount: 0 };
    }

    postProgress("copying_attachments");
    const copiedFiles = [DATABASE_FILE_NAME];
    const skippedNested = [];
    const attachmentsResult = await copyRegularDirectory(
      NodePath.join(sourceDir, "attachments"),
      NodePath.join(pendingDir, "attachments"),
    );
    if (attachmentsResult.created) copiedFiles.push("attachments");
    skippedNested.push(...attachmentsResult.skipped.map((entry) => NodePath.join("attachments", entry)));

    postProgress("copying_config");
    const themesResult = await copyRegularDirectory(
      NodePath.join(sourceDir, "themes"),
      NodePath.join(pendingDir, "themes"),
    );
    if (themesResult.created) copiedFiles.push("themes");
    skippedNested.push(...themesResult.skipped.map((entry) => NodePath.join("themes", entry)));
    for (const fileName of ["settings.json", "keybindings.json"]) {
      if (await copyFileIfExists(NodePath.join(sourceDir, fileName), NodePath.join(pendingDir, fileName))) {
        copiedFiles.push(fileName);
      }
    }

    const skippedFiles = skippedEntriesOf(entries);
    for (const entry of skippedNested) {
      if (!skippedFiles.includes(entry)) skippedFiles.push(entry);
    }
    const summary = {
      exists: true,
      projectsCount: counts.projectsCount,
      threadsCount: counts.threadsCount,
      attachmentBytes: attachmentsResult.bytes,
      hasSettings: copiedFiles.includes("settings.json"),
      hasKeybindings: copiedFiles.includes("keybindings.json"),
      hasThemes: copiedFiles.includes("themes"),
      skippedFiles,
    };
    const readyPath = NodePath.join(pendingDir, READY_FILE_NAME);
    const temporaryReadyPath = readyPath + ".tmp";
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
    postProgress("ready_to_relaunch");
    parentPort.postMessage({
      type: "result",
      result: {
        databasePath: stagedDatabasePath,
        pendingDir,
        readyPath,
        summary,
        copiedFiles,
        skippedFiles,
        strippedTokenTables,
      },
    });
  } catch (error) {
    if (cloneDirectory) {
      try {
        await NodeFSP.rm(cloneDirectory, { recursive: true, force: true });
      } catch {}
    }
    try {
      await NodeFSP.rm(pendingDir, { recursive: true, force: true });
    } catch {}
    const message = error instanceof Error ? error.message : String(error);
    postProgress("failed");
    parentPort.postMessage({ type: "error", error: message });
  }
})();
`;

export async function stageT3UserDataFullSnapshot(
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
  return new Promise<StageT3UserDataFullSnapshotResult>((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const succeed = (result: StageT3UserDataFullSnapshotResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const worker = new NodeWorkerThreads.Worker(FULL_SNAPSHOT_WORKER_SOURCE, {
      eval: true,
      workerData: { sourceDir, targetDir },
      name: "chaos-code-t3-import",
    });
    worker.on("message", (message: unknown) => {
      if (typeof message !== "object" || message === null) return;
      const typed = message as {
        readonly type?: unknown;
        readonly phase?: unknown;
        readonly result?: unknown;
        readonly error?: unknown;
      };
      if (typed.type === "progress" && typeof typed.phase === "string") {
        options.onProgress?.(typed.phase as DesktopT3ImportPhase);
        return;
      }
      if (typed.type === "result" && typeof typed.result === "object" && typed.result !== null) {
        succeed(typed.result as StageT3UserDataFullSnapshotResult);
        return;
      }
      if (typed.type === "error") {
        fail(new Error(typeof typed.error === "string" ? typed.error : "T3 Code import failed."));
      }
    });
    worker.on("error", (error) => {
      fail(error instanceof Error ? error : new Error(String(error)));
    });
    worker.on("exit", (code) => {
      if (settled) return;
      fail(new Error(`T3 Code import worker exited before finishing (code ${code}).`));
    });
  });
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
