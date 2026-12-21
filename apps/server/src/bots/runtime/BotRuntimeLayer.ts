import {
  BotConflictError,
  BotId,
  BotNotFoundError,
  BotRuntimeError,
  type BotRpcError,
  BotValidationError,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import type * as SqlError from "effect/sql/SqlError";

import * as ServerConfig from "../../config.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotCoordinatorSwitch from "../sync/BotCoordinatorSwitch.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotService from "./BotService.ts";
import * as BotTurnContextService from "./BotTurnContextService.ts";

/** Set to `1` to run the server with bot persistence off; no bot database file is opened. */
export const BOT_DISABLED_ENV_VAR = "CHAOS_BOTS_DISABLED";

export const BOT_HOME_BLOBS_DIRNAME = "home";

export type BotRuntimeServices =
  | BotPersistence.BotDatabase
  | ThreadControlStore.ThreadControlStore
  | BotRepository.BotRepository
  | BotTurnContextService.BotTurnContextService
  | BotService.BotService
  | BotCoordinatorSwitch.BotCoordinatorSwitch
  | BotActionOutbox.BotActionOutbox
  | BotHomeSnapshot.BotHomeSnapshot;

export type BotRuntimeStartupError =
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotMigrationError
  | BotActionOutbox.BotOutboxStorageError
  | SqlError.SqlError
  | PlatformError.PlatformError;

export interface BotRuntimeLayerOptions {
  /** Holds `bots.sqlite` and the bot home blobs. Must stay outside the T3 userdata directory. */
  readonly stateDir: string;
  readonly disabled: boolean;
}

export const isBotsDisabled = (env: Readonly<Record<string, string | undefined>>): boolean =>
  env[BOT_DISABLED_ENV_VAR] === "1";

/**
 * Bots get their own directory beside the server's state directory rather than inside it:
 * `~/.t3/userdata` belongs to the user's real install, and `BotDatabase` refuses to open a
 * database there. The state directory's own name (`userdata`, `dev`) keeps a dev server's
 * bots apart from an installed server's.
 */
export const resolveBotsStateDir = (config: {
  readonly baseDir: string;
  readonly stateDir: string;
}): string => {
  const relative = config.stateDir
    .slice(config.baseDir.length)
    .replace(/^[/\\]+/, "")
    .replace(/[/\\]+$/, "");
  return `${config.baseDir}/bots/${relative === "" ? "userdata" : relative}`;
};

/**
 * The outbox, home snapshot and coordinator services take a `SqlClient` instead of
 * `BotDatabase`, so they open their own connection to the same `bots.sqlite`. Stage 1 has no
 * caller for them yet; sharing the database's connection is the follow-up when dispatch lands.
 * With bots disabled they run on an in-memory database, so no file is opened at all.
 */
const layerBotSqlClient = (options: BotRuntimeLayerOptions) =>
  NodeSqliteClient.layer({
    filename: options.disabled ? ":memory:" : BotPersistence.resolveBotsDbPath(options.stateDir),
    ...(options.disabled
      ? {}
      : {
          readerWorker: true,
          writerWorker: true,
          spanAttributes: { "db.name": BotPersistence.DEFAULT_BOTS_DB_FILENAME },
        }),
  });

const layerDatabase = (options: BotRuntimeLayerOptions) =>
  options.disabled
    ? BotPersistence.layerBotDatabaseDisabled
    : BotPersistence.layerBotDatabase(options.stateDir, BotSchema.BOT_FULL_MIGRATIONS);

const disabledThreadControlError = new ThreadControlStore.ThreadControlStorageError({
  operation: "disabled",
  cause: undefined,
});

const disabledBotPersistenceError = new BotHomeSnapshot.BotHomeInvalidPathError({
  path: "",
  reason: "Bot persistence is disabled on this server.",
});

/**
 * Maps the server's bot errors onto the wire error union. Storage failures and a disabled
 * database stay opaque (`BotRuntimeError`); the domain errors keep the detail a client needs
 * to retry or fix the request.
 */
export const toBotRpcError = (error: {
  readonly _tag: string;
  readonly message?: string;
}): BotRpcError | BotRuntimeError => {
  const message = typeof error.message === "string" ? error.message : "Bot request failed.";
  const record = error as unknown as Record<string, unknown>;
  const botId = typeof record.botId === "string" ? record.botId : undefined;
  switch (error._tag) {
    case "BotNotFoundError":
      return new BotNotFoundError({
        message,
        ...(botId === undefined ? {} : { botId: BotId.make(botId) }),
        ...(typeof record.id === "string" ? { resourceId: record.id } : {}),
      });
    case "BotMemoryRevisionNotFoundError":
      return new BotNotFoundError({
        message,
        ...(botId === undefined ? {} : { botId: BotId.make(botId) }),
      });
    case "BotConflictError":
      return new BotConflictError({
        message,
        ...(botId === undefined ? {} : { botId: BotId.make(botId) }),
        ...(typeof record.reason === "string" ? { code: record.reason } : {}),
      });
    case "BotIdempotencyConflictError":
      return new BotConflictError({ message, code: "client_request_id_reused" });
    case "BotMemoryVersionConflictError":
    case "BotItemVersionConflictError":
      return new BotConflictError({
        message,
        code: "version_conflict",
        ...(typeof record.expectedVersion === "number"
          ? { expectedVersion: record.expectedVersion }
          : {}),
        ...(typeof record.currentVersion === "number"
          ? { actualVersion: record.currentVersion }
          : {}),
      });
    case "ThreadControlVersionConflictError":
      return new BotConflictError({
        message,
        code: "thread_control_version_conflict",
        ...(typeof record.expectedVersion === "number"
          ? { expectedVersion: record.expectedVersion }
          : {}),
        ...(typeof record.actualVersion === "number"
          ? { actualVersion: record.actualVersion }
          : {}),
      });
    case "ThreadControlInvalidTransitionError":
    case "ThreadControlDispatchRejectedError":
      return new BotConflictError({ message, code: "thread_control_state" });
    case "BotValidationError":
      return new BotValidationError({
        message,
        ...(botId === undefined ? {} : { botId: BotId.make(botId) }),
        ...(typeof record.field === "string" ? { field: record.field } : {}),
      });
    case "BotInvalidTimeZoneError":
      return new BotValidationError({ message, field: "timeZone" });
    default:
      return new BotRuntimeError({ message });
  }
};

/** Wraps a bot operation so its errors reach the wire as the declared bot error union. */
export const asBotRpc = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, BotRpcError | BotRuntimeError, R> =>
  effect.pipe(Effect.mapError(toBotRpcError));

/** The disabled runtime touches no filesystem at all, so the snapshot service refuses to write. */
const layerBotHomeSnapshotDisabled = Layer.succeed(
  BotHomeSnapshot.BotHomeSnapshot,
  BotHomeSnapshot.BotHomeSnapshot.of({
    blobDir: "",
    commitFile: Effect.fn("BotRuntimeLayer.disabledCommitFile")(() =>
      Effect.fail(disabledBotPersistenceError),
    ),
    readFile: Effect.fn("BotRuntimeLayer.disabledReadFile")(() =>
      Effect.fail(disabledBotPersistenceError),
    ),
    exportSnapshotManifest: Effect.fn("BotRuntimeLayer.disabledExportSnapshotManifest")(
      (botId: string) =>
        Effect.succeed({
          botId,
          version: 0,
          files: [],
          manifestDigest: BotHomeSnapshot.computeManifestDigest({ botId, version: 0, files: [] }),
        }),
    ),
    fetchBlob: Effect.fn("BotRuntimeLayer.disabledFetchBlob")((sha256: string) =>
      Effect.fail(
        new BotHomeSnapshot.BotHomeDigestMismatchError({
          botId: "",
          path: sha256,
          expected: sha256,
          actual: "",
          reason: "Bot persistence is disabled on this server.",
        }),
      ),
    ),
  }),
);

/**
 * `ThreadControlStore`'s layer runs schema DDL at build time, which a disabled database
 * rejects, so the disabled runtime serves a store that fails on use instead.
 */
const disabledThreadControlStore = (() => {
  const fail = () => Effect.fail(disabledThreadControlError);
  const store: ThreadControlStore.ThreadControlStoreShape = {
    getState: fail,
    bindToBot: fail,
    takeOverByUser: fail,
    handBackToBot: fail,
    transferToBot: fail,
    releaseToUser: fail,
    registerBotQueuedCommand: fail,
    verifyDispatchAllowed: fail,
    getQueuedCommandGuard: fail,
    listQueuedCommandGuards: fail,
    markQueuedCommandDispatched: fail,
    canStartQueuedRun: fail,
  };
  return Layer.succeed(ThreadControlStore.ThreadControlStore, store);
})();

/**
 * Blobs are written read-only, so a temp tree must be made writable before removal.
 * Exported for tests that clean up after a runtime.
 */
export const makeBotStateDirWritable = BotHomeSnapshot.makeSnapshotTreeWritable;

export const layerWithOptions = (
  options: BotRuntimeLayerOptions,
): Layer.Layer<BotRuntimeServices, BotRuntimeStartupError, FileSystem.FileSystem | Path.Path> => {
  const layerStorage = Layer.mergeAll(
    BotCoordinatorSwitch.layer,
    BotActionOutbox.layer,
    options.disabled
      ? layerBotHomeSnapshotDisabled
      : BotHomeSnapshot.layer(`${options.stateDir}/${BOT_HOME_BLOBS_DIRNAME}`),
  ).pipe(Layer.provide(layerBotSqlClient(options)));

  // The outbox table is normally created by its first caller; create it with the rest at startup.
  const layerOutboxSchema = Layer.effectDiscard(
    Effect.gen(function* () {
      const outbox = yield* BotActionOutbox.BotActionOutbox;
      yield* outbox.initSchema();
    }),
  );

  return Layer.mergeAll(
    BotTurnContextService.layer,
    BotService.layer,
    options.disabled ? disabledThreadControlStore : ThreadControlStore.layer,
    layerOutboxSchema,
  ).pipe(
    Layer.provideMerge(layerStorage),
    Layer.provideMerge(BotRepository.layer),
    Layer.provideMerge(layerDatabase(options)),
  );
};

/**
 * Builds the bot runtime from the server's data directory. A database that cannot be opened
 * degrades to the disabled runtime instead of failing startup, so ordinary T3 threads keep
 * working when bots are broken.
 */
export const layer: Layer.Layer<
  BotRuntimeServices,
  never,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
> = Layer.unwrap(
  Effect.map(ServerConfig.ServerConfig, (config) => {
    const options: BotRuntimeLayerOptions = {
      stateDir: resolveBotsStateDir(config),
      disabled: isBotsDisabled(process.env),
    };
    // Bots must never stop the server, so both branches discard construction failures.
    if (options.disabled) return layerWithOptions(options).pipe(Layer.orDie);
    return layerWithOptions(options).pipe(
      Layer.catchCause((cause) =>
        Layer.effectDiscard(
          Effect.logWarning("Bot runtime is unavailable; bots are disabled for this server.", {
            cause,
          }),
        ).pipe(Layer.provideMerge(layerWithOptions({ ...options, disabled: true }))),
      ),
      // Even the disabled fallback may fail to build; bots must never stop the server.
      Layer.orDie,
    );
  }),
);
