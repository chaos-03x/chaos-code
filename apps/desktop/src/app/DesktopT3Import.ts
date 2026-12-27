// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Applies a staged T3 import before backend startup with fast sync existence checks, atomic renames, and timestamped backup names.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  DesktopT3ImportMode,
  DesktopT3ImportPhase,
  DesktopT3ImportProgress,
  DesktopT3ImportStartInput,
  DesktopT3ImportStatus,
} from "@t3tools/contracts/ipc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  copyFileWithCloneFallback,
  importT3UserDataConfigOnly,
  inspectT3UserDataFast,
  stageT3UserDataFullSnapshot,
  T3_PENDING_IMPORT_DIR_NAME,
  T3_PENDING_IMPORT_READY_FILE_NAME,
} from "../../../server/src/persistence/ImportFromT3.ts";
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

const applyPendingStagedImport = async (input: {
  readonly targetDir: string;
  readonly pendingDir: string;
  readonly readyPath: string;
}): Promise<ApplyPendingT3ImportResult> => {
  const { targetDir, pendingDir, readyPath } = input;
  const readyContents = await NodeFSP.readFile(readyPath, "utf8");
  JSON.parse(readyContents);
  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  const backupPaths: Array<string> = [];
  const appliedEntries: Array<string> = [];

  const backupIfExists = async (name: string) => {
    const targetPath = NodePath.join(targetDir, name);
    if (!(await pathExists(targetPath))) return;
    const backupPath = NodePath.join(targetDir, `${name}.pre-import-${timestamp}.bak`);
    await copyFileWithCloneFallback(targetPath, backupPath);
    backupPaths.push(backupPath);
  };

  await backupIfExists("statev2.sqlite");
  await backupIfExists("settings.json");
  await Promise.all(
    ["-wal", "-shm", "-journal"].map((suffix) =>
      NodeFSP.rm(NodePath.join(targetDir, `statev2.sqlite${suffix}`), { force: true }),
    ),
  );

  // Commit everything except the database first; the database rename is the completion point.
  for (const name of ["attachments", "themes", "settings.json", "keybindings.json"] as const) {
    const stagedPath = NodePath.join(pendingDir, name);
    if (!(await pathExists(stagedPath))) continue;
    const targetPath = NodePath.join(targetDir, name);
    await NodeFSP.rm(targetPath, { recursive: true, force: true });
    await NodeFSP.rename(stagedPath, targetPath);
    appliedEntries.push(name);
  }
  const stagedDatabasePath = NodePath.join(pendingDir, "statev2.sqlite");
  if (!(await pathExists(stagedDatabasePath))) {
    throw new Error("The pending T3 Code import is missing its staged database.");
  }
  const targetDatabasePath = NodePath.join(targetDir, "statev2.sqlite");
  await NodeFSP.rm(targetDatabasePath, { recursive: true, force: true });
  await NodeFSP.rename(stagedDatabasePath, targetDatabasePath);
  appliedEntries.push("statev2.sqlite");
  await NodeFSP.rm(pendingDir, { recursive: true, force: true });
  return { targetDir, backupPaths, appliedEntries };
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
  },
): DesktopT3ImportProgress => {
  currentProgress = {
    phase,
    mode: context.mode,
    sourceDir: context.sourceDir,
    targetDir: context.targetDir,
    error: context.error ?? null,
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
    } else {
      const result = yield* Effect.tryPromise({
        try: () =>
          stageT3UserDataFullSnapshot({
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
