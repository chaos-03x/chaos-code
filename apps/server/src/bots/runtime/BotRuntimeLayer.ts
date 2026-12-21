import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  BotConflictError,
  BotId,
  BotNotFoundError,
  BotRuntimeError,
  type BotRpcError,
  BotValidationError,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import type * as SqlError from "effect/sql/SqlError";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as BotImportService from "../backup/BotImportService.ts";
import * as BotBackupService from "../backup/BotBackupService.ts";
import * as LocalConnectorHostService from "../connectors/LocalConnectorHostService.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotPrWatchBridge from "../github/BotPrWatchBridge.ts";
import * as BotGroupService from "../groups/BotGroupService.ts";
import * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as ThreadObserverService from "../observation/ThreadObserverService.ts";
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
  | BotHomeSnapshot.BotHomeSnapshot
  | BotMcpService.BotMcpService
  | BotHandoffService.BotHandoffService
  | LocalConnectorHostService.LocalConnectorHostService
  | BotGroupService.BotGroupService
  | BotPrWatchBridge.BotPrWatchBridge
  | BotBackupService.BotBackupService
  | BotImportService.BotImportService;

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
const resourceIdOf = (record: Record<string, unknown>): string | undefined => {
  for (const key of [
    "resourceId",
    "id",
    "groupId",
    "threadId",
    "switchId",
    "approvalId",
    "dispatchId",
    "handoffId",
    "path",
  ] as const) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
};

const detailTextOf = (record: Record<string, unknown>): string => {
  for (const key of ["detail", "reason", "message"] as const) {
    const value = record[key];
    if (typeof value === "string") return value.toLowerCase();
  }
  return "";
};

const botIdOf = (record: Record<string, unknown>): BotId | undefined =>
  typeof record.botId === "string" ? BotId.make(record.botId) : undefined;

export const toBotRpcError = (error: {
  readonly _tag: string;
  readonly message?: string;
}): BotRpcError | BotRuntimeError => {
  const message = typeof error.message === "string" ? error.message : "Bot request failed.";
  const record = error as unknown as Record<string, unknown>;
  const botId = botIdOf(record);
  const resourceId = resourceIdOf(record);
  const detail = detailTextOf(record);
  const expectedVersion =
    typeof record.expectedVersion === "number"
      ? record.expectedVersion
      : typeof record.expectedEpoch === "number"
        ? record.expectedEpoch
        : typeof record.epoch === "number"
          ? record.epoch
          : undefined;
  const actualVersion =
    typeof record.currentVersion === "number"
      ? record.currentVersion
      : typeof record.actualVersion === "number"
        ? record.actualVersion
        : typeof record.activeEpoch === "number"
          ? record.activeEpoch
          : undefined;
  switch (error._tag) {
    case "BotNotFoundError":
    case "BotHandoffNotFoundError":
      return new BotNotFoundError({
        message,
        ...(botId === undefined ? {} : { botId }),
        ...(resourceId === undefined ? {} : { resourceId }),
      });
    case "BotMemoryRevisionNotFoundError":
    case "BotGroupNotFoundError":
    case "BotGroupThreadNotFoundError":
    case "BotCoordinatorNotFoundError":
    case "BotSwitchNotFoundError":
    case "BotApprovalNotFoundError":
    case "BotDispatchNotFoundError":
      return new BotNotFoundError({
        message,
        ...(botId === undefined ? {} : { botId }),
        ...(resourceId === undefined ? {} : { resourceId }),
      });
    case "BotConflictError":
    case "BotHandoffConflictError":
    case "BotSwitchConflictError":
    case "BotSwitchIllegalStateError":
    case "BotApprovalConflictError":
    case "BotDispatchConflictError":
    case "BotInflightActionConflictError":
      return new BotConflictError({
        message,
        ...(botId === undefined ? {} : { botId }),
        ...(typeof record.reason === "string" ? { code: record.reason } : {}),
      });
    case "BotIdempotencyConflictError":
    case "BotHandoffIdempotencyConflictError":
      return new BotConflictError({ message, code: "client_request_id_reused" });
    case "BotHandoffFlowError":
      return new BotConflictError({
        message,
        code:
          typeof record.stage === "string" ? `handoff_${record.stage}_failed` : "handoff_failed",
      });
    case "BotAutomationOwnershipError":
    case "BotEpochStaleError":
      return new BotConflictError({
        message,
        ...(botId === undefined ? {} : { botId }),
        code: "stale_epoch",
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
        ...(actualVersion === undefined ? {} : { actualVersion }),
      });
    case "BotGroupMemberLeftError":
      return new BotConflictError({
        message,
        ...(botId === undefined ? {} : { botId }),
        code: "member_left_group",
      });
    case "LocalConnectorHostError":
      if (detail.includes("not found")) {
        return new BotNotFoundError({
          message,
          ...(resourceId === undefined ? {} : { resourceId }),
        });
      }
      if (detail.includes("conflict")) {
        return new BotConflictError({ message, code: "connector_account_conflict" });
      }
      return new BotRuntimeError({ message });
    case "BotMemoryVersionConflictError":
    case "BotItemVersionConflictError":
      return new BotConflictError({
        message,
        code: "version_conflict",
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
        ...(actualVersion === undefined ? {} : { actualVersion }),
      });
    case "ThreadControlVersionConflictError":
      return new BotConflictError({
        message,
        code: "thread_control_version_conflict",
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
        ...(actualVersion === undefined ? {} : { actualVersion }),
      });
    case "ThreadControlInvalidTransitionError":
    case "ThreadControlDispatchRejectedError":
      return new BotConflictError({ message, code: "thread_control_state" });
    case "BotValidationError":
    case "BotHandoffValidationError":
    case "BotGroupInvalidInputError":
    case "BotPreflightFailedError":
    case "BotAutomationConnectorMissingError":
      return new BotValidationError({
        message,
        ...(botId === undefined ? {} : { botId }),
        ...(typeof record.field === "string"
          ? { field: record.field }
          : error._tag === "BotAutomationConnectorMissingError"
            ? { field: "connector" }
            : error._tag === "BotPreflightFailedError"
              ? { field: "preflight" }
              : {}),
      });
    case "BotInvalidTimeZoneError":
      return new BotValidationError({ message, field: "timeZone" });
    case "BotBackupError":
    case "BotImportError":
      if (
        detail.includes("missing") ||
        detail.includes("not found") ||
        detail.includes("does not exist") ||
        detail.includes("could not be read") ||
        detail.includes("disappeared")
      ) {
        return new BotNotFoundError({
          message,
          ...(resourceId === undefined ? {} : { resourceId }),
        });
      }
      return new BotValidationError({
        message,
        field: error._tag === "BotBackupError" ? "backup" : "import",
      });
    case "BotAutomationDispatchError":
      return new BotRuntimeError({ message });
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
    syncFile: Effect.fn("BotRuntimeLayer.disabledSyncFile")(() =>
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

const disabledBotRuntimeFailure = new BotRuntimeError({
  message: "Bot persistence is disabled on this server.",
});

const unavailableServiceShape = <Shape extends object>(): Shape =>
  new Proxy({} as Shape, {
    get: (_target, property) =>
      typeof property === "string"
        ? (..._args: ReadonlyArray<unknown>) => Effect.fail(disabledBotRuntimeFailure)
        : undefined,
  });

const disabledBotMcpService = Layer.succeed(
  BotMcpService.BotMcpService,
  BotMcpService.BotMcpService.of(
    unavailableServiceShape<Parameters<typeof BotMcpService.BotMcpService.of>[0]>(),
  ),
);

const disabledBotHandoffService = Layer.succeed(
  BotHandoffService.BotHandoffService,
  BotHandoffService.BotHandoffService.of(
    unavailableServiceShape<Parameters<typeof BotHandoffService.BotHandoffService.of>[0]>(),
  ),
);

const disabledLocalConnectorHostService = Layer.succeed(
  LocalConnectorHostService.LocalConnectorHostService,
  LocalConnectorHostService.LocalConnectorHostService.of(
    unavailableServiceShape<
      Parameters<typeof LocalConnectorHostService.LocalConnectorHostService.of>[0]
    >(),
  ),
);

const disabledBotGroupService = Layer.succeed(
  BotGroupService.BotGroupService,
  BotGroupService.BotGroupService.of(
    unavailableServiceShape<Parameters<typeof BotGroupService.BotGroupService.of>[0]>(),
  ),
);

const disabledBotPrWatchBridge = Layer.succeed(
  BotPrWatchBridge.BotPrWatchBridge,
  BotPrWatchBridge.BotPrWatchBridge.of(
    unavailableServiceShape<Parameters<typeof BotPrWatchBridge.BotPrWatchBridge.of>[0]>(),
  ),
);

/**
 * Blobs are written read-only, so a temp tree must be made writable before removal.
 * Exported for tests that clean up after a runtime.
 */
export const makeBotStateDirWritable = BotHomeSnapshot.makeSnapshotTreeWritable;

const layerBotSqlClient = (filename: string, spanAttributes?: Record<string, unknown>) =>
  NodeSqliteClient.layer({
    filename,
    ...(spanAttributes === undefined
      ? {}
      : { readerWorker: true, writerWorker: true, spanAttributes }),
  });

const layerOutboxSchema = Layer.effectDiscard(
  Effect.gen(function* () {
    const outbox = yield* BotActionOutbox.BotActionOutbox;
    yield* outbox.initSchema();
  }),
);

const layerEnabledRuntime = (
  options: BotRuntimeLayerOptions,
): Layer.Layer<BotRuntimeServices, BotRuntimeStartupError, FileSystem.FileSystem | Path.Path> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* HostProcess.HomeDirectory;
      const { stateDir, dbPath } = yield* BotPersistence.validateBotStateDir(
        options.stateDir,
        homeDir,
      );
      yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new BotPersistence.BotDatabaseError({
              operation: "open",
              dbPath,
              detail: "Failed to create the bot state directory.",
              cause,
            }),
        ),
      );

      // One connection serves the database, repository, storage ledgers and every bot service.
      const layerSqlClient = layerBotSqlClient(dbPath, {
        "db.name": path.basename(dbPath),
        "service.name": "t3code-bots",
      });
      const layerDatabase = BotPersistence.layerBotDatabaseFromSqlClient({
        stateDir,
        dbPath,
        migrations: BotSchema.BOT_FULL_MIGRATIONS,
      });
      // Storage schemas run after the shared database has migrated its tables.
      const layerStorage = Layer.mergeAll(
        BotCoordinatorSwitch.layer,
        BotActionOutbox.layer,
        BotHomeSnapshot.layer(`${stateDir}/${BOT_HOME_BLOBS_DIRNAME}`),
      ).pipe(Layer.provide(layerDatabase));

      // Bot MCP memory writes mirror into the snapshot store, so the snapshot service must be
      // in context when the MCP service is built.
      const layerMcpService = BotMcpService.layer.pipe(Layer.provide(layerStorage));

      const layerServices = Layer.mergeAll(
        BotTurnContextService.layer,
        BotService.layer,
        ThreadControlStore.layer,
        layerOutboxSchema,
        layerMcpService,
        LocalConnectorHostService.layer,
        BotGroupService.layer,
        BotPrWatchBridge.layer,
        BotBackupService.layer,
        BotImportService.layer,
      );

      // Handoff orchestrates threads, workers and chat handovers, so it reads the bot
      // services, control store and repository on the same shared connection.
      return BotHandoffService.layer.pipe(
        Layer.provideMerge(layerServices),
        Layer.provideMerge(layerStorage),
        Layer.provideMerge(BotRepository.layer),
        Layer.provideMerge(layerDatabase),
        Layer.provide(layerSqlClient),
      );
    }),
  );

const layerDisabledRuntime = (): Layer.Layer<
  BotRuntimeServices,
  BotRuntimeStartupError,
  FileSystem.FileSystem | Path.Path
> => {
  const layerSqlClient = layerBotSqlClient(":memory:");
  const layerStorage = Layer.mergeAll(
    BotCoordinatorSwitch.layer,
    BotActionOutbox.layer,
    layerBotHomeSnapshotDisabled,
  ).pipe(Layer.provide(layerSqlClient));

  return Layer.mergeAll(
    BotTurnContextService.layer,
    BotService.layer,
    disabledThreadControlStore,
    layerOutboxSchema,
    disabledBotMcpService,
    disabledBotHandoffService,
    disabledLocalConnectorHostService,
    disabledBotGroupService,
    disabledBotPrWatchBridge,
    BotBackupService.layer,
    BotImportService.layer,
  ).pipe(
    Layer.provideMerge(layerStorage),
    Layer.provideMerge(BotRepository.layer),
    Layer.provideMerge(BotPersistence.layerBotDatabaseDisabled),
  );
};

const passThroughThreadControlGuard: ThreadControlStore.ThreadControlGuardShape = {
  gateSend: (_input, dispatch) => dispatch,
  canStartQueuedRun: () => Effect.succeed(true),
};

/**
 * The live guard reads the shared Bot store; the disabled runtime never touches a store,
 * so ordinary T3 threads keep dispatching with no control lookup at all.
 */
export const layerThreadControlGuard: Layer.Layer<
  ThreadControlStore.ThreadControlGuard,
  never,
  | BotPersistence.BotDatabase
  | ThreadControlStore.ThreadControlStore
  | ServerEnvironment.ServerEnvironment
> = Layer.unwrap(
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    if (!database.enabled) {
      return Layer.succeed(
        ThreadControlStore.ThreadControlGuard,
        ThreadControlStore.ThreadControlGuard.of(passThroughThreadControlGuard),
      );
    }
    return Layer.effect(
      ThreadControlStore.ThreadControlGuard,
      Effect.gen(function* () {
        const store = yield* ThreadControlStore.ThreadControlStore;
        const environment = yield* ServerEnvironment.ServerEnvironment;
        const environmentId = yield* environment.getEnvironmentId;
        return yield* ThreadControlStore.makeThreadControlGuard({ store, environmentId });
      }),
    );
  }),
);

const unavailableBotAutomationService = Layer.succeed(
  BotAutomationService.BotAutomationService,
  BotAutomationService.BotAutomationService.of(
    unavailableServiceShape<Parameters<typeof BotAutomationService.BotAutomationService.of>[0]>(),
  ),
);

const unavailableThreadObserverService = Layer.succeed(
  ThreadObserverService.ThreadObserverService,
  ThreadObserverService.ThreadObserverService.of(
    unavailableServiceShape<Parameters<typeof ThreadObserverService.ThreadObserverService.of>[0]>(),
  ),
);

const layerServerIntegrationsDisabled = Layer.merge(
  unavailableBotAutomationService,
  unavailableThreadObserverService,
);

/**
 * Scheduler startup and thread observation share the bot runtime's single database.
 * With bot persistence off (or a failed startup) the services fail on use without
 * registering a scheduler source or opening any file, so bots never stop the server.
 */
export const layerServerIntegrations: Layer.Layer<
  BotAutomationService.BotAutomationService | ThreadObserverService.ThreadObserverService,
  never,
  BotRuntimeServices | ThreadManagementService.ThreadManagementService | Scheduler.Scheduler
> = Layer.unwrap(
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    if (!database.enabled) return layerServerIntegrationsDisabled;
    return Layer.merge(BotAutomationService.layer, ThreadObserverService.layer).pipe(
      Layer.tap((context) =>
        Context.get(context, BotAutomationService.BotAutomationService).registerWithScheduler(),
      ),
      Layer.catchCause((cause) =>
        Layer.effectDiscard(
          Effect.logWarning(
            "Bot server integrations are unavailable; bots are disabled for this server.",
            { cause },
          ),
        ).pipe(Layer.provideMerge(layerServerIntegrationsDisabled)),
      ),
    );
  }),
);

export const layerWithOptions = (
  options: BotRuntimeLayerOptions,
): Layer.Layer<BotRuntimeServices, BotRuntimeStartupError, FileSystem.FileSystem | Path.Path> =>
  options.disabled ? layerDisabledRuntime() : layerEnabledRuntime(options);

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
