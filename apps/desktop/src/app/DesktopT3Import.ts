import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  formatT3UserDataSize,
  importT3UserDataSnapshot,
  scanT3UserData,
  type ImportT3UserDataSnapshotResult,
  type T3UserDataSummary,
} from "../../../server/src/persistence/ImportFromT3.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

export interface T3ImportPromptInput {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly summary: T3UserDataSummary;
}

export function renderT3ImportPrompt(input: T3ImportPromptInput): {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly buttons: ReadonlyArray<string>;
  readonly defaultId: number;
  readonly cancelId: number;
} {
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const attachments = formatT3UserDataSize(input.summary.attachmentBytes);
  const extras = [
    input.summary.hasSettings ? "settings" : undefined,
    input.summary.hasKeybindings ? "keybindings" : undefined,
    input.summary.hasThemes ? "themes" : undefined,
  ].filter((value): value is string => value !== undefined);
  const found = [
    plural(input.summary.projectsCount, "project"),
    plural(input.summary.threadsCount, "thread"),
    `${attachments} of attachments`,
    ...(extras.length === 0 ? [] : [extras.join(", ")]),
  ].join(", ");
  return {
    title: "Import data from T3 Code?",
    message: "Import a copy of your T3 Code data into Chaos Code?",
    detail:
      `Found ${found}. Chaos Code will copy the database and attachments into its own data folder (${input.targetDir}). ` +
      `Your original T3 Code data at ${input.sourceDir} will not be modified. ` +
      "Chaos Code will start with a fresh environment identity and without T3 Code's pairing tokens or live session state.",
    buttons: ["Import copy from T3 Code (keeps original untouched)", "Start fresh"],
    defaultId: 0,
    cancelId: 1,
  };
}

const fileExists = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false));
});

export function shouldOfferT3Import(input: {
  readonly isDevelopment: boolean;
  readonly explicitFlag: boolean;
  readonly targetDatabaseExists: boolean;
  readonly sourceDatabaseExists: boolean;
}): boolean {
  if (input.isDevelopment && !input.explicitFlag) return false;
  return !input.targetDatabaseExists && input.sourceDatabaseExists;
}

export const importT3UserDataOnFirstRun = Effect.fn("desktop.t3Import.importOnFirstRun")(
  function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const dialog = yield* ElectronDialog.ElectronDialog;
    const env = yield* HostProcess.Environment;
    const path = yield* Path.Path;
    if (typeof environment.homeDirectory !== "string" || typeof environment.stateDir !== "string") {
      return;
    }
    const explicitFlag = env.CHAOS_CODE_IMPORT_FROM_T3?.trim() === "1";
    const sourceDir =
      env.CHAOS_CODE_T3_DATA_DIR?.trim() || path.join(environment.homeDirectory, ".t3", "userdata");
    const targetDir = environment.stateDir;
    const targetDatabasePath = path.join(targetDir, "statev2.sqlite");
    const sourceDatabasePath = path.join(sourceDir, "statev2.sqlite");
    const [targetDatabaseExists, sourceDatabaseExists] = yield* Effect.all([
      fileExists(targetDatabasePath),
      fileExists(sourceDatabasePath),
    ]);
    if (
      !shouldOfferT3Import({
        isDevelopment: environment.isDevelopment,
        explicitFlag,
        targetDatabaseExists,
        sourceDatabaseExists,
      })
    ) {
      return;
    }

    const summaryResult = yield* Effect.result(
      Effect.tryPromise({
        try: () => scanT3UserData(sourceDir),
        catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
      }),
    );
    if (Result.isFailure(summaryResult)) {
      yield* dialog
        .showMessageBox({
          type: "error",
          title: "Could not inspect T3 Code data",
          message: "Chaos Code could not read your T3 Code data. It will start fresh instead.",
          detail: summaryResult.failure,
          buttons: ["Start fresh"],
          defaultId: 0,
          cancelId: 0,
        })
        .pipe(Effect.ignore);
      return;
    }
    const summary = summaryResult.success;
    if (!summary.exists) return;

    const prompt = renderT3ImportPrompt({ sourceDir, targetDir, summary });
    const { response } = yield* dialog
      .showMessageBox({
        type: "question",
        title: prompt.title,
        message: prompt.message,
        detail: prompt.detail,
        buttons: [...prompt.buttons],
        defaultId: prompt.defaultId,
        cancelId: prompt.cancelId,
      })
      .pipe(Effect.orElseSucceed(() => ({ response: prompt.cancelId, checkboxChecked: false })));
    if (response !== 0) return;

    const imported = yield* Effect.result(
      Effect.tryPromise({
        try: () => importT3UserDataSnapshot({ sourceDir, targetDir }),
        catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
      }),
    );
    if (Result.isFailure(imported)) {
      yield* dialog
        .showMessageBox({
          type: "error",
          title: "Could not import T3 Code data",
          message:
            "Chaos Code could not import your T3 Code data. It will start fresh instead; your original T3 Code data was not changed.",
          detail: imported.failure,
          buttons: ["Start fresh"],
          defaultId: 0,
          cancelId: 0,
        })
        .pipe(Effect.ignore);
      return;
    }
    const result: ImportT3UserDataSnapshotResult = imported.success;
    yield* Effect.logInfo("Imported a read-only T3 Code data snapshot", {
      databasePath: result.databasePath,
      copiedFiles: result.copiedFiles,
      skippedFiles: result.skippedFiles,
    });
  },
);
