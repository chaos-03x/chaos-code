// oxlint-disable effecttsgo/node-builtin-import -- The snapshot importer copies live SQLite files and sidecars directly without opening the source through Effect services.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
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
const AUTH_TOKEN_TABLES = new Set([
  "auth_pairing_links",
  "auth_sessions",
  "auth_connect_devices",
  "peer_environment_links",
]);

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

export class T3ImportSourceMissingError extends Schema.TaggedError<T3ImportSourceMissingError>()(
  "T3ImportSourceMissingError",
  { sourceDir: Schema.String },
) {
  override get message() {
    return `No T3 Code database was found at ${NodePath.join(this.sourceDir, DATABASE_FILE_NAME)}.`;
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

const readSourceListing = async (sourceDir: string): Promise<ReadonlyArray<string>> => {
  try {
    return (await NodeFSP.readdir(sourceDir)).sort();
  } catch (error) {
    if (isNotFoundError(error)) return [];
    throw error;
  }
};

const skippedEntriesOf = (entries: ReadonlyArray<string>): ReadonlyArray<string> =>
  entries.filter((entry) => !IMPORTABLE_ENTRIES.has(entry));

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

const copyFileIfPresent = async (source: string, destination: string): Promise<void> => {
  try {
    await NodeFSP.copyFile(source, destination);
  } catch (error) {
    if (isNotFoundError(error)) return;
    throw error;
  }
};

// SQLite may touch -shm while reading a live WAL database. Copy the DB and its WAL sidecars
// into a private directory and never open the source files with SQLite.
const copySourceDatabaseSnapshot = async (sourceDir: string): Promise<SourceDatabaseSnapshot> => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chaos-code-t3-source-"));
  try {
    let copied = false;
    for (let attempt = 0; attempt < 3 && !copied; attempt += 1) {
      const before = await signatureOf(sourceDir);
      for (const name of DATABASE_SNAPSHOT_FILES) {
        await copyFileIfPresent(NodePath.join(sourceDir, name), NodePath.join(directory, name));
      }
      const after = await signatureOf(sourceDir);
      copied = before === after;
    }
    if (!copied) {
      throw new Error(`T3 Code database at ${sourceDir} kept changing while it was copied.`);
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
        await NodeFSP.copyFile(sourcePath, destinationPath);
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

const copyFileIfExists = async (source: string, destination: string): Promise<boolean> => {
  try {
    const stat = await NodeFSP.lstat(source);
    if (!stat.isFile()) return false;
    await NodeFSP.copyFile(source, destination);
    return true;
  } catch (error) {
    if (isNotFoundError(error)) return false;
    throw error;
  }
};

const stripLiveAuthState = (databasePath: string): ReadonlyArray<string> => {
  const database = new NodeSqlite.DatabaseSync(databasePath);
  try {
    database.exec("PRAGMA secure_delete = ON;");
    const tables = database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND (name LIKE 'auth_%' OR name = 'peer_environment_links') ORDER BY name",
      )
      .all() as ReadonlyArray<{ readonly name?: unknown }>;
    const stripped: string[] = [];
    for (const row of tables) {
      if (typeof row.name !== "string") continue;
      database.exec(`DELETE FROM ${quotedIdentifier(row.name)}`);
      if (AUTH_TOKEN_TABLES.has(row.name) || row.name.startsWith("auth_")) {
        stripped.push(row.name);
      }
    }
    database.exec("PRAGMA journal_mode = DELETE;");
    return stripped;
  } finally {
    database.close();
  }
};

const removeSqliteSidecars = async (databasePath: string): Promise<void> => {
  await Promise.all(
    ["-wal", "-shm", "-journal"].map((suffix) =>
      NodeFSP.rm(`${databasePath}${suffix}`, { force: true }),
    ),
  );
};

const commitStagedEntry = async (stagingDir: string, targetDir: string, name: string) => {
  const stagedPath = NodePath.join(stagingDir, name);
  if (!(await pathExists(stagedPath))) return;
  const targetPath = NodePath.join(targetDir, name);
  const stat = await NodeFSP.lstat(stagedPath);
  if (stat.isDirectory()) {
    await NodeFSP.rm(targetPath, { recursive: true, force: true });
  } else {
    await NodeFSP.rm(targetPath, { recursive: true, force: true });
  }
  await NodeFSP.rename(stagedPath, targetPath);
};

const isSameOrNestedPath = (sourceDir: string, targetDir: string): boolean => {
  if (sourceDir === targetDir) return true;
  const relative = NodePath.relative(sourceDir, targetDir);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
};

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

  const entries = await readSourceListing(sourceDir);
  const snapshot = await copySourceDatabaseSnapshot(sourceDir);
  await NodeFSP.mkdir(targetDir, { recursive: true });
  const stagingDir = await NodeFSP.mkdtemp(NodePath.join(targetDir, ".chaos-code-t3-import-"));
  try {
    const summary = await scanDatabaseSnapshot(sourceDir, entries, snapshot);
    const stagedDatabasePath = NodePath.join(stagingDir, DATABASE_FILE_NAME);
    let sourceDatabase: NodeSqlite.DatabaseSync | undefined;
    try {
      sourceDatabase = new NodeSqlite.DatabaseSync(snapshot.databasePath, { readOnly: true });
      sourceDatabase.prepare("VACUUM INTO ?").run(stagedDatabasePath);
    } finally {
      sourceDatabase?.close();
    }
    const strippedTokenTables = stripLiveAuthState(stagedDatabasePath);
    await removeSqliteSidecars(stagedDatabasePath);

    const copiedFiles: Array<string> = [DATABASE_FILE_NAME];
    const skippedNested: string[] = [];
    for (const directoryName of ["attachments", "themes"] as const) {
      const skipped = await copyRegularDirectory(
        NodePath.join(sourceDir, directoryName),
        NodePath.join(stagingDir, directoryName),
      );
      if (await pathExists(NodePath.join(stagingDir, directoryName))) {
        copiedFiles.push(directoryName);
      }
      skippedNested.push(...skipped.map((entry) => NodePath.join(directoryName, entry)));
    }
    for (const fileName of ["settings.json", "keybindings.json"] as const) {
      if (
        await copyFileIfExists(
          NodePath.join(sourceDir, fileName),
          NodePath.join(stagingDir, fileName),
        )
      ) {
        copiedFiles.push(fileName);
      }
    }

    // Commit sidecars and attachments first; the database rename is the atomic completion point.
    for (const name of ["attachments", "themes", "settings.json", "keybindings.json"] as const) {
      await commitStagedEntry(stagingDir, targetDir, name);
    }
    await removeSqliteSidecars(targetDatabasePath);
    await NodeFSP.rename(stagedDatabasePath, targetDatabasePath);

    return {
      databasePath: targetDatabasePath,
      summary,
      copiedFiles,
      skippedFiles: [...skippedEntriesOf(entries), ...skippedNested],
      strippedTokenTables,
    };
  } finally {
    await NodeFSP.rm(stagingDir, { recursive: true, force: true });
    await NodeFSP.rm(snapshot.directory, { recursive: true, force: true });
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
