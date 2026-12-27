// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Applies a staged T3 import before backend startup with fast sync existence checks, atomic renames, and timestamped backup names.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type {
  DesktopT3ImportIncrementalSummary,
  DesktopT3ImportMode,
  DesktopT3ImportPhase,
  DesktopT3ImportProgress,
  DesktopT3ImportStartInput,
  DesktopT3ImportStatus,
} from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  assertT3ImportDatabaseSupported,
  backupDatabaseWithVacuumInto,
  copyFileWithCloneFallback,
  importT3UserDataConfigOnly,
  inspectT3UserDataFast,
  stageT3UserDataFullSnapshotInProcess,
  T3_PENDING_IMPORT_DIR_NAME,
  T3_PENDING_IMPORT_READY_FILE_NAME,
} from "../../../server/src/persistence/ImportFromT3.ts";
import {
  applyPendingT3UserDataIncremental,
  stageT3UserDataIncrementalInProcess,
} from "../../../server/src/persistence/ImportFromT3Incremental.ts";
import type {
  StageT3UserDataFullSnapshotOptions,
  StageT3UserDataFullSnapshotResult,
} from "../../../server/src/persistence/ImportFromT3.ts";
import type {
  StageT3UserDataIncrementalOptions,
  StageT3UserDataIncrementalResult,
} from "../../../server/src/persistence/ImportFromT3Incremental.ts";
import * as DesktopHomeOwner from "../backend/DesktopHomeOwner.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

export class DesktopT3ImportError extends Schema.TaggedError<DesktopT3ImportError>()(
  "DesktopT3ImportError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

const toImportError = (cause: unknown): DesktopT3ImportError =>
  new DesktopT3ImportError({
    detail: cause instanceof Error ? cause.message : String(cause),
  });

const pathExists = async (path: string): Promise<boolean> => {
  try {
    await NodeFSP.lstat(path);
    return true;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { readonly code?: unknown }).code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
};

interface ApplyPendingT3ImportResult {
  readonly targetDir: string;
  readonly backupPaths: ReadonlyArray<string>;
  readonly appliedEntries: ReadonlyArray<string>;
}

interface ValidatedReadyFile {
  readonly mode: "full_snapshot" | "incremental";
}

const HOME_LOCK_FILE_NAME = "server-owner.sqlite";
const DATABASE_SNAPSHOT_ENTRIES = [
  "statev2.sqlite",
  "statev2.sqlite-wal",
  "statev2.sqlite-shm",
  "statev2.sqlite-journal",
] as const;
const REPLACED_TARGET_ENTRIES = [
  "attachments",
  "themes",
  "settings.json",
  "keybindings.json",
  ...DATABASE_SNAPSHOT_ENTRIES,
] as const;
const STAGED_ENTRY_ORDER = ["attachments", "themes", "settings.json", "keybindings.json"] as const;

const isHomeOwnershipLocked = (stateDir: string): boolean => {
  const lockPath = NodePath.join(stateDir, HOME_LOCK_FILE_NAME);
  try {
    const database = new NodeSqlite.DatabaseSync(lockPath, { readOnly: true });
    try {
      database.exec("PRAGMA busy_timeout = 0");
      database.prepare("SELECT count(*) FROM sqlite_master").get();
      return false;
    } finally {
      database.close();
    }
  } catch (cause) {
    return cause instanceof Error && "errcode" in cause && cause.errcode === 5;
  }
};

const resolvePendingEntryPath = (pendingDir: string, entry: string): string => {
  const resolved = NodePath.resolve(pendingDir, entry);
  const relative = NodePath.relative(pendingDir, resolved);
  if (
    entry.length === 0 ||
    relative === "" ||
    relative.startsWith("..") ||
    NodePath.isAbsolute(relative)
  ) {
    throw new Error(`The pending T3 Code import lists an invalid staged path: ${entry}`);
  }
  return resolved;
};

const validateReadyFile = async (
  readyPath: string,
  pendingDir: string,
): Promise<ValidatedReadyFile> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await NodeFSP.readFile(readyPath, "utf8"));
  } catch {
    throw new Error("The pending T3 Code import has an unreadable or invalid ready.json file.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("The pending T3 Code import has an invalid ready.json file.");
  }
  const record = parsed as {
    readonly version?: unknown;
    readonly mode?: unknown;
    readonly copiedFiles?: unknown;
  };
  if (record.version !== 1) {
    throw new Error("The pending T3 Code import uses an unsupported ready.json version.");
  }
  if (
    record.mode !== undefined &&
    record.mode !== "full_snapshot" &&
    record.mode !== "incremental"
  ) {
    throw new Error("The pending T3 Code import uses an unsupported ready.json mode.");
  }
  const mode = record.mode === "incremental" ? "incremental" : "full_snapshot";
  if (record.copiedFiles !== undefined) {
    if (
      !Array.isArray(record.copiedFiles) ||
      !record.copiedFiles.every((entry): entry is string => typeof entry === "string")
    ) {
      throw new Error("The pending T3 Code import has an invalid copiedFiles list.");
    }
    for (const entry of record.copiedFiles) {
      const pendingPath = resolvePendingEntryPath(pendingDir, entry);
      if (!(await pathExists(pendingPath))) {
        throw new Error(`The pending T3 Code import is missing staged entry: ${entry}`);
      }
    }
  }
  return { mode };
};

const cleanupBackupArtifacts = async (paths: ReadonlyArray<string>): Promise<void> => {
  for (const path of [...paths].reverse()) {
    try {
      await NodeFSP.rm(path, { recursive: true, force: true });
    } catch {
      // Backup cleanup is best effort after a failed swap; the original error is rethrown.
    }
  }
};

const applyPendingStagedImport = async (input: {
  readonly targetDir: string;
  readonly pendingDir: string;
  readonly readyPath: string;
}): Promise<ApplyPendingT3ImportResult> => {
  const { targetDir, pendingDir, readyPath } = input;
  if (isHomeOwnershipLocked(targetDir)) {
    throw new Error(
      "Chaos is still using this data folder; refusing to apply the pending T3 Code import.",
    );
  }
  const ready = await validateReadyFile(readyPath, pendingDir);
  if (ready.mode === "incremental") {
    const result = await applyPendingT3UserDataIncremental({ targetDir, pendingDir, readyPath });
    return {
      targetDir,
      backupPaths: result.backupPaths,
      appliedEntries: result.appliedEntries,
    };
  }
  const stagedDatabasePath = NodePath.join(pendingDir, "statev2.sqlite");
  if (!(await pathExists(stagedDatabasePath))) {
    throw new Error("The pending T3 Code import is missing its staged database.");
  }
  assertT3ImportDatabaseSupported(stagedDatabasePath);

  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  const generationDir = NodePath.join(targetDir, `.pre-import-${timestamp}`);
  const targetDatabasePath = NodePath.join(targetDir, "statev2.sqlite");
  const targetSettingsPath = NodePath.join(targetDir, "settings.json");
  const targetBotsPath = NodePath.join(targetDir, "bots.sqlite");
  const backupPaths: Array<string> = [];
  const appliedEntries: Array<string> = [];
  const movedOldEntries: Array<string> = [];
  const createdBackupPaths: Array<string> = [];
  let swapStarted = false;

  const rollback = async (): Promise<boolean> => {
    let complete = true;
    for (const name of [...appliedEntries].reverse()) {
      const targetPath = NodePath.join(targetDir, name);
      const stagedPath = NodePath.join(pendingDir, name);
      try {
        if (await pathExists(targetPath)) {
          await NodeFSP.mkdir(NodePath.dirname(stagedPath), { recursive: true });
          await NodeFSP.rename(targetPath, stagedPath);
        }
      } catch {
        complete = false;
      }
    }
    for (const name of [...movedOldEntries].reverse()) {
      const generationPath = NodePath.join(generationDir, name);
      const targetPath = NodePath.join(targetDir, name);
      try {
        if (await pathExists(generationPath)) {
          await NodeFSP.rename(generationPath, targetPath);
        }
      } catch {
        complete = false;
      }
    }
    return complete;
  };

  try {
    await NodeFSP.mkdir(generationDir, { recursive: true });
    createdBackupPaths.push(generationDir);

    if (await pathExists(targetDatabasePath)) {
      const databaseBackupPath = NodePath.join(
        targetDir,
        `statev2.sqlite.pre-import-${timestamp}.bak`,
      );
      createdBackupPaths.push(databaseBackupPath);
      await backupDatabaseWithVacuumInto(targetDatabasePath, databaseBackupPath);
      backupPaths.push(databaseBackupPath);
    }
    if (await pathExists(targetSettingsPath)) {
      const settingsBackupPath = NodePath.join(
        targetDir,
        `settings.json.pre-import-${timestamp}.bak`,
      );
      createdBackupPaths.push(settingsBackupPath);
      await copyFileWithCloneFallback(targetSettingsPath, settingsBackupPath);
      backupPaths.push(settingsBackupPath);
    }
    if (await pathExists(targetBotsPath)) {
      const botsBackupPath = NodePath.join(generationDir, "bots.sqlite");
      await backupDatabaseWithVacuumInto(targetBotsPath, botsBackupPath);
      backupPaths.push(botsBackupPath);
    }

    swapStarted = true;
    for (const name of REPLACED_TARGET_ENTRIES) {
      const targetPath = NodePath.join(targetDir, name);
      if (!(await pathExists(targetPath))) continue;
      await NodeFSP.rename(targetPath, NodePath.join(generationDir, name));
      movedOldEntries.push(name);
    }
    for (const name of STAGED_ENTRY_ORDER) {
      const stagedPath = NodePath.join(pendingDir, name);
      if (!(await pathExists(stagedPath))) continue;
      await NodeFSP.rename(stagedPath, NodePath.join(targetDir, name));
      appliedEntries.push(name);
    }
    await NodeFSP.rename(stagedDatabasePath, targetDatabasePath);
    appliedEntries.push("statev2.sqlite");
    await NodeFSP.rm(pendingDir, { recursive: true, force: true });
    return { targetDir, backupPaths, appliedEntries };
  } catch (error) {
    if (!swapStarted) {
      await cleanupBackupArtifacts(createdBackupPaths);
    } else {
      const rollbackComplete = await rollback();
      if (rollbackComplete) await cleanupBackupArtifacts(createdBackupPaths);
    }
    throw error;
  }
};

// Fast path: one sync existsSync when no import is pending, so first boot pays no import cost.
export const applyPendingT3ImportIfPresent = Effect.fn("desktop.t3Import.applyPendingIfPresent")(
  function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    if (typeof environment.stateDir !== "string" || environment.stateDir.length === 0) {
      return false;
    }
    const targetDir = environment.stateDir;
    const pendingDir = NodePath.join(targetDir, T3_PENDING_IMPORT_DIR_NAME);
    const readyPath = NodePath.join(pendingDir, T3_PENDING_IMPORT_READY_FILE_NAME);
    if (!NodeFS.existsSync(readyPath)) return false;

    const lockPath = NodePath.join(targetDir, HOME_LOCK_FILE_NAME);
    const hasBaseDir = typeof environment.baseDir === "string" && environment.baseDir.length > 0;
    const canWaitForOwnershipRelease =
      hasBaseDir &&
      environment.path !== undefined &&
      environment.path !== null &&
      NodeFS.existsSync(lockPath);
    if (canWaitForOwnershipRelease) {
      const released = yield* DesktopHomeOwner.awaitHomeOwnershipRelease().pipe(
        Effect.provideService(Path.Path, environment.path),
      );
      if (!released) {
        yield* Effect.logWarning("Could not apply pending T3 Code data import", {
          error: "Chaos is still in use by another server.",
        });
        return false;
      }
    } else if (isHomeOwnershipLocked(targetDir)) {
      yield* Effect.logWarning("Could not apply pending T3 Code data import", {
        error: "Chaos is still in use by another server.",
      });
      return false;
    }

    const outcome = yield* Effect.tryPromise({
      try: () => applyPendingStagedImport({ targetDir, pendingDir, readyPath }),
      catch: toImportError,
    }).pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    );
    if (!outcome.ok) {
      yield* Effect.logWarning("Could not apply pending T3 Code data import", {
        error: outcome.error.message,
      });
      return false;
    }
    yield* Effect.logInfo("Applied pending T3 Code data import", outcome.value);
    return true;
  },
);

let currentProgress: DesktopT3ImportProgress = {
  phase: "idle",
  mode: null,
  sourceDir: null,
  targetDir: null,
  error: null,
  updatedAt: new Date(0).toISOString(),
};

const updateProgress = (
  phase: DesktopT3ImportPhase,
  context: {
    readonly mode: DesktopT3ImportMode | null;
    readonly sourceDir: string | null;
    readonly targetDir: string | null;
    readonly error?: string | null;
    readonly incrementalSummary?: DesktopT3ImportIncrementalSummary | null;
  },
): DesktopT3ImportProgress => {
  currentProgress = {
    phase,
    mode: context.mode,
    sourceDir: context.sourceDir,
    targetDir: context.targetDir,
    error: context.error ?? null,
    ...(context.incrementalSummary === undefined
      ? {}
      : { incrementalSummary: context.incrementalSummary }),
    updatedAt: new Date().toISOString(),
  };
  return currentProgress;
};

export function getT3ImportProgress(): DesktopT3ImportProgress {
  return currentProgress;
}

export function resolveT3ImportDirs(input: {
  readonly environment: { readonly homeDirectory: string; readonly stateDir: string };
  readonly env: { readonly CHAOS_CODE_T3_DATA_DIR?: string | undefined };
  readonly sourceDir?: string | undefined;
}): { readonly sourceDir: string; readonly targetDir: string } {
  const override = input.sourceDir?.trim();
  const configured = input.env.CHAOS_CODE_T3_DATA_DIR?.trim();
  const sourceDir =
    override && override.length > 0
      ? override
      : configured && configured.length > 0
        ? configured
        : NodePath.join(input.environment.homeDirectory, ".t3", "userdata");
  return {
    sourceDir: NodePath.resolve(sourceDir),
    targetDir: NodePath.resolve(input.environment.stateDir),
  };
}

const inspectT3ImportStatus = async (
  sourceDir: string,
  targetDir: string,
): Promise<DesktopT3ImportStatus> => {
  const inspection = await inspectT3UserDataFast(sourceDir, targetDir);
  return { ...inspection, progress: currentProgress };
};

export const getT3ImportStatus = Effect.fn("desktop.t3Import.getStatus")(function* (
  sourceDirOverride?: string,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const env = yield* HostProcess.Environment;
  const { sourceDir, targetDir } = resolveT3ImportDirs({
    environment,
    env,
    sourceDir: sourceDirOverride,
  });
  return yield* Effect.tryPromise({
    try: () => inspectT3ImportStatus(sourceDir, targetDir),
    catch: toImportError,
  });
});

const resolveImportWorkerPath = (): string | null => {
  try {
    const workerPath = NodePath.join(__dirname, "app", "DesktopT3ImportWorker.cjs");
    return NodeFS.existsSync(workerPath) ? workerPath : null;
  } catch {
    return null;
  }
};

type StageT3ImportWorkerOptions =
  | ({ readonly mode: "full_snapshot" } & StageT3UserDataFullSnapshotOptions)
  | ({ readonly mode: "incremental" } & StageT3UserDataIncrementalOptions);
type StageT3ImportWorkerResult =
  | StageT3UserDataFullSnapshotResult
  | StageT3UserDataIncrementalResult;

const stageT3ImportInWorker = (
  options: StageT3ImportWorkerOptions,
): Promise<StageT3ImportWorkerResult> =>
  new Promise((resolve, reject) => {
    const workerPath = resolveImportWorkerPath();
    if (workerPath === null) {
      const staged =
        options.mode === "incremental"
          ? stageT3UserDataIncrementalInProcess(options)
          : stageT3UserDataFullSnapshotInProcess(options);
      staged.then(resolve, reject);
      return;
    }
    let child: NodeChildProcess.ChildProcess;
    try {
      child = NodeChildProcess.fork(
        workerPath,
        [options.mode, options.sourceDir, options.targetDir],
        {
          execPath: process.execPath,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          execArgv: [],
          stdio: ["ignore", "ignore", "inherit", "ipc"],
        },
      );
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const succeed = (result: StageT3ImportWorkerResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.on("message", (message: unknown) => {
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
        succeed(typed.result as StageT3ImportWorkerResult);
        return;
      }
      if (typed.type === "error") {
        fail(new Error(typeof typed.error === "string" ? typed.error : "T3 Code import failed."));
      }
    });
    child.on("error", (error) => {
      fail(error instanceof Error ? error : new Error(String(error)));
    });
    child.on("exit", (code) => {
      if (settled) return;
      fail(new Error(`T3 Code import worker exited before finishing (code ${code}).`));
    });
  });

const stageT3UserDataFullSnapshotInWorker = (
  options: StageT3UserDataFullSnapshotOptions,
): Promise<StageT3UserDataFullSnapshotResult> =>
  stageT3ImportInWorker({
    ...options,
    mode: "full_snapshot",
  }) as Promise<StageT3UserDataFullSnapshotResult>;

const stageT3UserDataIncrementalInWorker = (
  options: StageT3UserDataIncrementalOptions,
): Promise<StageT3UserDataIncrementalResult> =>
  stageT3ImportInWorker({
    ...options,
    mode: "incremental",
  }) as Promise<StageT3UserDataIncrementalResult>;

let importInProgress = false;

export const startT3Import = Effect.fn("desktop.t3Import.start")(function* (
  input: DesktopT3ImportStartInput,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const env = yield* HostProcess.Environment;
  const { sourceDir, targetDir } = resolveT3ImportDirs({
    environment,
    env,
    sourceDir: input.sourceDir,
  });
  if (importInProgress) {
    return yield* new DesktopT3ImportError({
      detail: "A T3 Code import is already running.",
    });
  }
  importInProgress = true;
  const mode = input.mode;
  const run = Effect.gen(function* () {
    updateProgress("inspecting", { mode, sourceDir, targetDir });
    if (mode === "config_only") {
      const result = yield* Effect.tryPromise({
        try: () => importT3UserDataConfigOnly({ sourceDir, targetDir }),
        catch: (cause) => {
          const error = toImportError(cause);
          updateProgress("failed", { mode, sourceDir, targetDir, error: error.message });
          return error;
        },
      });
      updateProgress("completed", { mode, sourceDir, targetDir });
      yield* Effect.logInfo("Imported T3 Code settings", {
        sourceDir,
        targetDir,
        copiedFiles: result.copiedFiles,
        backupPaths: result.backupPaths,
      });
    } else if (mode === "incremental") {
      const result = yield* Effect.tryPromise({
        try: () =>
          stageT3UserDataIncrementalInWorker({
            sourceDir,
            targetDir,
            onProgress: (phase) => {
              updateProgress(phase, { mode, sourceDir, targetDir });
            },
          }),
        catch: (cause) => {
          const error = toImportError(cause);
          updateProgress("failed", { mode, sourceDir, targetDir, error: error.message });
          return error;
        },
      });
      updateProgress("ready_to_relaunch", {
        mode,
        sourceDir,
        targetDir,
        incrementalSummary: result.summary,
      });
      yield* Effect.logInfo("Staged T3 Code incremental import", {
        sourceDir,
        targetDir,
        pendingDir: result.pendingDir,
        copiedFiles: result.copiedFiles,
        strippedTokenTables: result.strippedTokenTables,
        summary: result.summary,
      });
    } else {
      const result = yield* Effect.tryPromise({
        try: () =>
          stageT3UserDataFullSnapshotInWorker({
            sourceDir,
            targetDir,
            onProgress: (phase) => {
              updateProgress(phase, { mode, sourceDir, targetDir });
            },
          }),
        catch: (cause) => {
          const error = toImportError(cause);
          updateProgress("failed", { mode, sourceDir, targetDir, error: error.message });
          return error;
        },
      });
      updateProgress("ready_to_relaunch", { mode, sourceDir, targetDir });
      yield* Effect.logInfo("Staged T3 Code data snapshot", {
        sourceDir,
        targetDir,
        pendingDir: result.pendingDir,
        copiedFiles: result.copiedFiles,
        strippedTokenTables: result.strippedTokenTables,
      });
    }
    return yield* Effect.tryPromise({
      try: () => inspectT3ImportStatus(sourceDir, targetDir),
      catch: toImportError,
    });
  });
  return yield* run.pipe(
    Effect.ensuring(
      Effect.sync(() => {
        importInProgress = false;
      }),
    ),
  );
});
