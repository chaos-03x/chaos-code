import {
  DesktopT3ImportProgressSchema,
  DesktopT3ImportStartInputSchema,
  DesktopT3ImportStatusSchema,
} from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopT3Import from "../../app/DesktopT3Import.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getT3ImportStatus = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.T3_IMPORT_GET_STATUS_CHANNEL,
  payload: Schema.UndefinedOr(Schema.String),
  result: DesktopT3ImportStatusSchema,
  handler: Effect.fn("desktop.ipc.t3Import.getStatus")(function* (sourceDir) {
    return yield* DesktopT3Import.getT3ImportStatus(sourceDir);
  }),
});

export const startT3Import = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.T3_IMPORT_START_CHANNEL,
  payload: DesktopT3ImportStartInputSchema,
  result: DesktopT3ImportStatusSchema,
  handler: Effect.fn("desktop.ipc.t3Import.start")(function* (input) {
    return yield* DesktopT3Import.startT3Import(input);
  }),
});

export const getT3ImportProgress = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.T3_IMPORT_GET_PROGRESS_CHANNEL,
  payload: Schema.Void,
  result: DesktopT3ImportProgressSchema,
  handler: () => Effect.sync(() => DesktopT3Import.getT3ImportProgress()),
});

export const openChaosDataFolder = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_CHAOS_DATA_FOLDER_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.t3Import.openDataFolder")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
    const error = yield* Effect.promise(() => Electron.shell.openPath(environment.stateDir));
    if (typeof error === "string" && error.length > 0) {
      yield* Effect.logWarning("Could not open the Chaos data folder", {
        error,
        path: environment.stateDir,
      });
    }
  }),
});

export const relaunchForT3Import = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RELAUNCH_FOR_T3_IMPORT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.t3Import.relaunch")(function* () {
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    yield* lifecycle.relaunch("t3-import");
  }),
});
