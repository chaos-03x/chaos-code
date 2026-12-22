// oxlint-disable-next-line effecttsgo/node-builtin-import -- randomUUID mints a local control binding id for automation dispatches.
import * as NodeCrypto from "node:crypto";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  BotConflictError,
  BotId,
  BotNotFoundError,
  BotRuntimeError,
  type BotRpcError,
  BotValidationError,
  CommandId,
  EnvironmentId,
  MessageId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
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
      return new BotConflictError({
        message,
        code: "client_request_id_reused",
        ...(botId === undefined ? {} : { botId }),
      });
    case "BotHomeConflictUnresolvedError":
      return new BotConflictError({
        message,
        ...(botId === undefined ? {} : { botId }),
        code: "home_conflict_unresolved",
      });
    case "BotHomeVersionConflictError":
      return new BotConflictError({
        message,
        ...(botId === undefined ? {} : { botId }),
        code: "version_conflict",
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
        ...(actualVersion === undefined ? {} : { actualVersion }),
      });
    case "BotHomeDigestMismatchError":
      return new BotConflictError({
        message,
        ...(botId === undefined ? {} : { botId }),
        code: "home_digest_mismatch",
      });
    case "BotHomeInvalidPathError":
      return new BotValidationError({
        message,
        ...(typeof record.path === "string" ? { field: "path" } : {}),
      });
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

const isBotAutomationDispatchError = Schema.is(BotAutomationService.BotAutomationDispatchError);

const errorMessageOf = (cause: unknown): string => {
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof (cause as { readonly message?: unknown }).message === "string"
  ) {
    const message = (cause as { readonly message: string }).message;
    if (message.length > 0) return message;
  }
  return String(cause);
};

export const chatSessionIdOf = (chat: BotRepository.ChatRecord): string =>
  typeof chat.metadata.sessionId === "string" && chat.metadata.sessionId.length > 0
    ? chat.metadata.sessionId
    : chat.chatId;

export interface BoundBotThread {
  readonly threadId: string;
  readonly environmentId?: string | undefined;
}

interface BoundThreadRow {
  readonly thread_id: string;
  readonly environment_id: string | null;
}

/**
 * Finds the T3 thread a bot chat is bound to. Chats may record the thread directly in
 * metadata, through their latest chat run, or through the session binding table.
 */
export const resolveBoundBotThread = Effect.fn("BotRuntimeLayer.resolveBoundBotThread")(function* (
  database: BotPersistence.BotDatabase["Service"],
  botId: string,
  chat: BotRepository.ChatRecord,
): Effect.fn.Return<Option.Option<BoundBotThread>, never> {
  for (const key of ["threadId", "t3ThreadId"] as const) {
    const metadataThreadId = chat.metadata[key];
    if (typeof metadataThreadId === "string" && metadataThreadId.length > 0) {
      return Option.some({ threadId: metadataThreadId });
    }
  }
  const sessionId = chatSessionIdOf(chat);
  const rows = yield* database
    .transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const chatRunRows = yield* sql<BoundThreadRow>`
            SELECT thread_id, environment_id
            FROM chat_runs
            WHERE chat_id = ${chat.chatId}
              AND bot_id = ${botId}
              AND thread_id IS NOT NULL
              AND thread_id <> ''
            ORDER BY created_at DESC
            LIMIT 1
          `;
        const chatRun = chatRunRows[0];
        if (chatRun !== undefined) return [chatRun];
        return yield* sql<BoundThreadRow>`
            SELECT thread_id, environment_id
            FROM bot_session_bindings
            WHERE bot_id = ${botId}
              AND (session_id = ${sessionId} OR provider_session_id = ${sessionId})
              AND thread_id <> ''
            ORDER BY created_at DESC
            LIMIT 1
          `;
      }),
    )
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BoundThreadRow>));
  const row = rows[0];
  if (row === undefined) return Option.none();
  return Option.some({
    threadId: row.thread_id,
    ...(row.environment_id === null || row.environment_id.length === 0
      ? {}
      : { environmentId: row.environment_id }),
  });
});

export interface BotThreadTurnServices {
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly threadControl: ThreadControlStore.ThreadControlStore["Service"];
}

export interface SendBotThreadTurnInput {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly threadId: string;
  readonly text: string;
  readonly commandId: string;
  readonly messageId: string;
  readonly mode?: "auto" | "queue" | "steer" | "restart";
  readonly createdBy?: "user" | "agent" | "system";
  readonly bindingId?: string | undefined;
  readonly expectedControlVersion?: number | null | undefined;
  readonly allowInitialBind?: boolean | undefined;
}

/**
 * Sends a bot turn to a T3 thread after verifying it still controls the thread. A caller that
 * carries control credentials must match the live binding exactly; only an explicit initial bind
 * may bind a user-owned thread. Takeover by the user is always refused.
 */
export const sendBotThreadTurn = Effect.fn("BotRuntimeLayer.sendBotThreadTurn")(function* (
  services: BotThreadTurnServices,
  input: SendBotThreadTurnInput,
): Effect.fn.Return<
  ThreadManagementService.ThreadManagementSendResult,
  BotAutomationService.BotAutomationDispatchError
> {
  const threadId = ThreadId.make(input.threadId);
  const dispatchError = (reason: string) =>
    new BotAutomationService.BotAutomationDispatchError({ reason });
  const control = yield* services.threadControl
    .getState(input.environmentId, threadId)
    .pipe(Effect.mapError((cause) => dispatchError(errorMessageOf(cause))));
  const expectedControlVersion = input.expectedControlVersion ?? null;
  const requestedBindingId = input.bindingId ?? null;
  const requiresLiveCredentials =
    expectedControlVersion !== null ||
    requestedBindingId !== null ||
    input.allowInitialBind === false;
  let bindingId: string;
  let controlVersion: number;
  let newlyBoundVersion: number | null = null;
  if (requiresLiveCredentials) {
    if (control.state !== "bot_managed" || control.botId !== input.botId) {
      return yield* dispatchError(
        `Thread ${input.threadId} is ${control.state} for ${control.botId ?? "no bot"}, not bot_managed for ${input.botId}.`,
      );
    }
    if (expectedControlVersion !== null && control.controlVersion !== expectedControlVersion) {
      return yield* dispatchError(
        `Thread ${input.threadId} is at control version ${control.controlVersion}, not expected ${expectedControlVersion}.`,
      );
    }
    if (requestedBindingId !== null && control.bindingId !== requestedBindingId) {
      return yield* dispatchError(
        `Thread ${input.threadId} is bound to ${control.bindingId ?? "<none>"}, not expected ${requestedBindingId}.`,
      );
    }
    if (control.bindingId === null) {
      return yield* dispatchError(
        `Thread ${input.threadId} has no control binding for bot ${input.botId}.`,
      );
    }
    bindingId = requestedBindingId ?? control.bindingId;
    controlVersion = expectedControlVersion ?? control.controlVersion;
  } else if (control.state === "user_taken_over") {
    return yield* dispatchError(
      `Thread ${input.threadId} is taken over by the user; refusing to send.`,
    );
  } else if (control.state === "bot_managed") {
    if (control.botId !== input.botId) {
      return yield* dispatchError(
        `Thread ${input.threadId} is controlled by another bot (${control.botId ?? "unknown"}).`,
      );
    }
    if (control.bindingId === null) {
      return yield* dispatchError(
        `Thread ${input.threadId} has no control binding for bot ${input.botId}.`,
      );
    }
    bindingId = control.bindingId;
    controlVersion = control.controlVersion;
  } else {
    if (input.allowInitialBind !== true) {
      return yield* dispatchError(
        `Thread ${input.threadId} is user_owned; refusing to bind without an initial-bind request.`,
      );
    }
    bindingId = NodeCrypto.randomUUID();
    const bound = yield* services.threadControl
      .bindToBot(input.environmentId, threadId, input.botId, bindingId, control.controlVersion)
      .pipe(Effect.mapError((cause) => dispatchError(errorMessageOf(cause))));
    controlVersion = bound.controlVersion;
    newlyBoundVersion = bound.controlVersion;
  }
  const shell = yield* services.threadManagement
    .getThreadShell(threadId)
    .pipe(Effect.mapError((cause) => dispatchError(errorMessageOf(cause))));
  if (shell === null) {
    if (newlyBoundVersion !== null) {
      yield* services.threadControl
        .releaseToUser(input.environmentId, threadId, newlyBoundVersion)
        .pipe(Effect.ignore);
    }
    return yield* dispatchError(`Thread ${input.threadId} was not found.`);
  }
  return yield* services.threadManagement
    .sendToThread({
      projectId: shell.projectId,
      commandId: CommandId.make(input.commandId),
      threadId,
      messageId: MessageId.make(input.messageId),
      text: input.text,
      attachments: [],
      mode: input.mode ?? "auto",
      createdBy: input.createdBy ?? "agent",
      creationSource: "server",
      botControl: {
        botId: input.botId,
        bindingId,
        expectedControlVersion: controlVersion,
      },
    })
    .pipe(
      Effect.catch((cause) =>
        Effect.gen(function* () {
          if (newlyBoundVersion !== null) {
            yield* services.threadControl
              .releaseToUser(input.environmentId, threadId, newlyBoundVersion)
              .pipe(Effect.ignore);
          }
          return yield* dispatchError(errorMessageOf(cause));
        }),
      ),
    );
});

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
    releaseAllForBot: fail,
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

export interface BotBackgroundTickResult {
  readonly switchesCompleted: number;
  readonly actionsCompleted: number;
  readonly actionsRejected: number;
}

interface CommittedSwitchRow {
  readonly switch_id: string;
  readonly bot_id: string;
  readonly new_epoch: number | null;
  readonly snapshot_digest: string | null;
}

interface ActiveCoordinatorRow {
  readonly bot_id: string;
  readonly active_epoch: number;
}

const parsePayloadObject = (payloadJson: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const handoffNotificationText = (payload: Record<string, unknown>): string | null => {
  const nested = payload.notification;
  const source =
    typeof nested === "object" && nested !== null && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : payload;
  const handoffId = typeof source.handoffId === "string" ? source.handoffId : null;
  if (handoffId === null) return null;
  const goal = typeof source.goal === "string" && source.goal.length > 0 ? source.goal : null;
  const sourceThreadId =
    typeof source.sourceThreadId === "string" ? source.sourceThreadId : "unknown";
  const messagePosition = typeof source.messagePosition === "number" ? source.messagePosition : 0;
  const itemId =
    typeof source.itemId === "string" && source.itemId.length > 0 ? source.itemId : null;
  return [
    `A T3 thread was handed off to this bot (handoff ${handoffId}).`,
    goal === null ? null : `Goal: ${goal}`,
    `Source thread: ${sourceThreadId} at position ${messagePosition}.`,
    itemId === null ? null : `Tracked item: ${itemId}.`,
    "Continue from the handoff and report the outcome in this chat.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
};

/**
 * One background tick: completes coordinator switches this machine committed, then claims and
 * drains local outbox actions for the active bots it coordinates.
 */
export const runBotBackgroundTick = Effect.fn("BotRuntimeLayer.runBotBackgroundTick")(function* (
  input?: EnvironmentId | { readonly environmentId?: EnvironmentId } | undefined,
): Effect.fn.Return<BotBackgroundTickResult, never, BotRuntimeServices> {
  const explicit = typeof input === "string" ? input : input?.environmentId;
  const envOpt = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const currentEnvironmentId =
    explicit ??
    (Option.isSome(envOpt)
      ? yield* envOpt.value.getEnvironmentId
      : yield* Effect.die(new Error("ServerEnvironment is required to run bot background ticks.")));
  const database = yield* BotPersistence.BotDatabase;
  const repository = yield* BotRepository.BotRepository;
  const coordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
  const outbox = yield* BotActionOutbox.BotActionOutbox;
  const homeSnapshot = yield* BotHomeSnapshot.BotHomeSnapshot;
  const threadControl = yield* ThreadControlStore.ThreadControlStore;
  const threadManagementOpt = yield* Effect.serviceOption(
    ThreadManagementService.ThreadManagementService,
  );
  const threadManagement = Option.getOrUndefined(threadManagementOpt);

  let switchesCompleted = 0;
  let actionsCompleted = 0;
  let actionsRejected = 0;

  const nowIso = DateTime.formatIso(yield* DateTime.now);
  yield* outbox.reclaimExpiredClaims(nowIso).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Bot background driver could not reclaim expired outbox claims", {
        cause,
      }).pipe(Effect.as([] as ReadonlyArray<BotActionOutbox.BotOutboxAction>)),
    ),
  );

  const missingCoordinatorRows = yield* database
    .transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<ActiveCoordinatorRow>`
          SELECT bot_id, active_epoch
          FROM bots
          WHERE status = 'active'
            AND bot_id NOT IN (SELECT bot_id FROM bot_coordinator_state)
          ORDER BY bot_id ASC
        `,
      ),
    )
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Bot background driver could not read unregistered bots", {
          cause,
        }).pipe(Effect.as([] as ReadonlyArray<ActiveCoordinatorRow>)),
      ),
    );
  for (const row of missingCoordinatorRows) {
    const epoch = Number(row.active_epoch);
    const initialEpoch = Number.isInteger(epoch) && epoch >= 1 ? epoch : 1;
    yield* coordinator
      .registerCoordinator(row.bot_id, String(currentEnvironmentId), { initialEpoch })
      .pipe(
        Effect.asVoid,
        Effect.catchTags({
          BotSwitchConflictError: () => Effect.void,
        }),
        Effect.catch((cause) =>
          Effect.logWarning("Bot background driver could not register a local coordinator", {
            botId: row.bot_id,
            cause,
          }),
        ),
      );
  }

  const committedRows = yield* database
    .transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<CommittedSwitchRow>`
          SELECT switch_id, bot_id, new_epoch, snapshot_digest
          FROM bot_switch_log
          WHERE status = 'committed'
            AND to_machine_id = ${currentEnvironmentId}
          ORDER BY created_at ASC, switch_id ASC
        `,
      ),
    )
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Bot background driver could not read committed switches", {
          cause,
        }).pipe(Effect.as([] as ReadonlyArray<CommittedSwitchRow>)),
      ),
    );
  for (const row of committedRows) {
    const epoch = row.new_epoch === null ? null : Number(row.new_epoch);
    if (epoch === null || !Number.isInteger(epoch) || epoch < 1) continue;
    let digest = row.snapshot_digest;
    if (digest === null || !/^[0-9a-f]{64}$/.test(digest)) {
      const manifest = yield* homeSnapshot.exportSnapshotManifest(row.bot_id).pipe(
        Effect.catchTags({
          BotHomeConflictUnresolvedError: (error) =>
            Effect.logWarning(
              "Bot background driver skipped a switch with unresolved home conflicts",
              {
                botId: row.bot_id,
                switchId: row.switch_id,
                paths: error.paths,
              },
            ).pipe(Effect.as(null)),
        }),
        Effect.catch((cause) =>
          Effect.logWarning("Bot background driver could not export the target snapshot", {
            botId: row.bot_id,
            switchId: row.switch_id,
            cause,
          }).pipe(Effect.as(null)),
        ),
      );
      if (manifest === null) continue;
      digest = manifest.manifestDigest;
    }
    const completed = yield* coordinator
      .markTargetReady(row.bot_id, row.switch_id, currentEnvironmentId, epoch, digest)
      .pipe(
        Effect.exit,
        Effect.map((exit) => {
          if (Exit.isSuccess(exit)) {
            switchesCompleted += 1;
            return true;
          }
          return false;
        }),
      );
    if (!completed) {
      yield* Effect.logWarning("Bot background driver could not complete a committed switch", {
        botId: row.bot_id,
        switchId: row.switch_id,
      });
    }
  }

  const finishAcceptedAction = Effect.fn("BotRuntimeLayer.finishAcceptedAction")(function* (
    action: BotActionOutbox.BotOutboxAction,
  ) {
    yield* outbox.reconcileWithTargetReceipt(action.actionId, currentEnvironmentId, () =>
      Effect.succeed({
        state: "found" as const,
        receipt: {
          commandId: action.actionId,
          commandType: action.commandType,
          targetThreadId: (action.targetThreadId ?? null) as unknown as string,
          receiptSequence: 1,
          status: "accepted" as const,
        },
      }),
    );
    yield* outbox.complete(action.actionId);
    actionsCompleted += 1;
  });

  const rejectAction = (action: BotActionOutbox.BotOutboxAction, reason: string) =>
    outbox.reject(action.actionId, reason, { leaseId: action.leaseId }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          actionsRejected += 1;
        }),
      ),
      Effect.asVoid,
    );

  const dispatchClaimedAction = Effect.fn("BotRuntimeLayer.dispatchClaimedAction")(function* (
    action: BotActionOutbox.BotOutboxAction,
  ) {
    const payload = parsePayloadObject(action.payloadJson) ?? {};
    if (action.commandType === "handoff.notify") {
      const notification = handoffNotificationText(payload);
      const chatId =
        typeof payload.chatId === "string"
          ? payload.chatId
          : typeof payload.notification === "object" &&
              payload.notification !== null &&
              "chatId" in payload.notification &&
              typeof payload.notification.chatId === "string"
            ? payload.notification.chatId
            : null;
      if (notification === null || chatId === null) {
        yield* rejectAction(action, "Handoff notification payload is missing its chat or id.");
        return;
      }
      if (threadManagement === undefined) {
        yield* rejectAction(action, "No thread service is available to deliver the handoff.");
        return;
      }
      const chats = yield* repository
        .listChats(action.botId)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotRepository.ChatRecord>));
      const chat = chats.find((candidate) => candidate.chatId === chatId);
      if (chat === undefined) {
        yield* rejectAction(action, `Handoff chat ${chatId} no longer exists.`);
        return;
      }
      const bound = yield* resolveBoundBotThread(database, action.botId, chat);
      if (Option.isNone(bound)) {
        yield* rejectAction(action, `Chat ${chatId} has no bound T3 thread yet.`);
        return;
      }
      yield* outbox.markDispatchedUnknown(action.actionId, {
        leaseId: action.leaseId ?? undefined,
      });
      const sent = yield* sendBotThreadTurn(
        { threadManagement, threadControl },
        {
          environmentId: currentEnvironmentId,
          botId: action.botId,
          threadId: bound.value.threadId,
          text: notification,
          commandId: `outbox:${action.actionId}`,
          messageId: `outbox-message:${action.actionId}`,
          mode: "auto",
          createdBy: "system",
          expectedControlVersion: action.controlVersion,
          bindingId: action.bindingId ?? undefined,
          allowInitialBind: action.controlVersion === null && action.bindingId === null,
        },
      ).pipe(Effect.exit);
      if (Exit.isFailure(sent)) {
        yield* rejectAction(action, `Handoff notification could not be sent: ${sent.cause}`);
        return;
      }
      yield* finishAcceptedAction(action);
      return;
    }

    const text =
      typeof payload.text === "string" && payload.text.trim().length > 0
        ? payload.text.trim()
        : typeof payload.message === "string" && payload.message.trim().length > 0
          ? payload.message.trim()
          : typeof payload.prompt === "string" && payload.prompt.trim().length > 0
            ? payload.prompt.trim()
            : null;
    if (text === null) {
      yield* rejectAction(action, `No local handler for outbox command ${action.commandType}.`);
      return;
    }
    if (threadManagement === undefined) {
      yield* rejectAction(action, "No thread service is available to dispatch the action.");
      return;
    }
    let threadId = action.targetThreadId;
    if (threadId === null) {
      const chats = yield* repository
        .listChats(action.botId)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotRepository.ChatRecord>));
      const home = chats.find(
        (candidate) => candidate.kind === "home" && candidate.status === "open",
      );
      const bound =
        home === undefined
          ? Option.none<BoundBotThread>()
          : yield* resolveBoundBotThread(database, action.botId, home);
      if (Option.isNone(bound)) {
        yield* rejectAction(action, "Action has no target thread and the bot has no bound chat.");
        return;
      }
      threadId = bound.value.threadId;
    }
    yield* outbox.markDispatchedUnknown(action.actionId, {
      leaseId: action.leaseId ?? undefined,
    });
    const sent = yield* sendBotThreadTurn(
      { threadManagement, threadControl },
      {
        environmentId: currentEnvironmentId,
        botId: action.botId,
        threadId,
        text,
        commandId: `outbox:${action.actionId}`,
        messageId: `outbox-message:${action.actionId}`,
        mode: "auto",
        createdBy: "system",
        expectedControlVersion: action.controlVersion,
        bindingId: action.bindingId ?? undefined,
        allowInitialBind: action.controlVersion === null && action.bindingId === null,
      },
    ).pipe(Effect.exit);
    if (Exit.isFailure(sent)) {
      yield* rejectAction(action, `Outbox action could not be dispatched: ${sent.cause}`);
      return;
    }
    yield* finishAcceptedAction(action);
  });
  const runClaimedAction = (action: BotActionOutbox.BotOutboxAction) =>
    dispatchClaimedAction(action).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Bot background driver could not dispatch an outbox action", {
              actionId: action.actionId,
              cause,
            }),
      ),
    );

  const activeRows = yield* database
    .transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<ActiveCoordinatorRow>`
          SELECT bot_id, active_epoch
          FROM bot_coordinator_state
          WHERE active_machine_id = ${currentEnvironmentId}
            AND status = 'active'
          ORDER BY bot_id ASC
        `,
      ),
    )
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Bot background driver could not read active coordinators", {
          cause,
        }).pipe(Effect.as([] as ReadonlyArray<ActiveCoordinatorRow>)),
      ),
    );
  for (const row of activeRows) {
    const bot = yield* repository.getBot(row.bot_id).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.status !== "active") continue;
    const claimed = yield* outbox
      .claimPending(
        { botId: row.bot_id, targetEnvironmentId: currentEnvironmentId },
        bot.activeEpoch,
      )
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Bot background driver could not claim outbox actions", {
            botId: row.bot_id,
            cause,
          }).pipe(Effect.as([] as ReadonlyArray<BotActionOutbox.BotOutboxAction>)),
        ),
      );
    for (const action of claimed) {
      yield* runClaimedAction(action);
    }
  }

  return { switchesCompleted, actionsCompleted, actionsRejected };
});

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
  | BotRuntimeServices
  | ThreadManagementService.ThreadManagementService
  | Scheduler.Scheduler
  | ServerEnvironment.ServerEnvironment
> = Layer.unwrap(
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    if (!database.enabled) return layerServerIntegrationsDisabled;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const currentEnvironmentId = yield* environment.getEnvironmentId;
    const scheduler = yield* Scheduler.Scheduler;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const repository = yield* BotRepository.BotRepository;
    const threadControl = yield* ThreadControlStore.ThreadControlStore;
    const turnContext = yield* BotTurnContextService.BotTurnContextService;
    const tickContext = yield* Effect.context<
      BotRuntimeServices | ThreadManagementService.ThreadManagementService
    >();

    const dispatch: NonNullable<BotAutomationService.BotAutomationServiceOptions["dispatch"]> =
      Effect.fn("BotRuntimeLayer.dispatchAutomation")(
        function* (input) {
          const dispatchError = (reason: string) =>
            new BotAutomationService.BotAutomationDispatchError({ reason });
          const bot = yield* repository
            .getBot(input.automation.botId)
            .pipe(Effect.mapError((cause) => dispatchError(errorMessageOf(cause))));
          const chats = yield* repository
            .listChats(bot.botId)
            .pipe(Effect.mapError((cause) => dispatchError(errorMessageOf(cause))));
          const chat =
            chats.find((candidate) => candidate.chatId === input.executionChatId) ??
            (input.deliveryChatId === null
              ? undefined
              : chats.find((candidate) => candidate.chatId === input.deliveryChatId)) ??
            chats.find((candidate) => candidate.kind === "home" && candidate.status === "open");
          if (chat === undefined) {
            return yield* dispatchError(
              `No target chat is available for automation ${input.automation.automationId}.`,
            );
          }
          const bound = yield* resolveBoundBotThread(database, bot.botId, chat);
          if (Option.isNone(bound)) {
            return yield* dispatchError(
              `Chat ${chat.chatId} has no bound T3 thread; the automation cannot wake the bot.`,
            );
          }
          if (
            bound.value.environmentId !== undefined &&
            bound.value.environmentId !== String(currentEnvironmentId)
          ) {
            return yield* dispatchError(
              `Chat ${chat.chatId} is bound to thread ${bound.value.threadId} on another environment.`,
            );
          }
          const sessionId = chatSessionIdOf(chat);
          const turn = yield* turnContext.prepareTurnContext(bot.botId, sessionId).pipe(
            Effect.provideService(BotRepository.BotRepository, repository),
            Effect.mapError((cause) => dispatchError(errorMessageOf(cause))),
          );
          const prompt =
            typeof input.automation.config.prompt === "string" &&
            input.automation.config.prompt.trim().length > 0
              ? input.automation.config.prompt.trim()
              : input.automation.name;
          const text = [turn.preamble, turn.changeNote, prompt]
            .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
            .join("\n\n");
          yield* sendBotThreadTurn(
            { threadManagement, threadControl },
            {
              environmentId: currentEnvironmentId,
              botId: bot.botId,
              threadId: bound.value.threadId,
              text,
              commandId: `bot-automation:${input.run.runId}`,
              messageId: `bot-automation-message:${input.run.runId}`,
              mode: "auto",
              createdBy: "agent",
              allowInitialBind: true,
            },
          );
          yield* turnContext.markFirstRunCompleted(sessionId).pipe(Effect.ignore);
        },
        Effect.asVoid,
        Effect.mapError((cause) =>
          isBotAutomationDispatchError(cause)
            ? cause
            : new BotAutomationService.BotAutomationDispatchError({
                reason: errorMessageOf(cause),
              }),
        ),
      );

    return Layer.merge(
      BotAutomationService.layerWithOptions({ dispatch }),
      ThreadObserverService.layer,
    ).pipe(
      Layer.tap((context) =>
        Effect.gen(function* () {
          yield* Context.get(
            context,
            BotAutomationService.BotAutomationService,
          ).registerWithScheduler();
          yield* scheduler.register(
            "bot-background-driver",
            runBotBackgroundTick(currentEnvironmentId).pipe(
              Effect.provideContext(tickContext),
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  Effect.logWarning("Bot background driver tick failed", {
                    cause,
                  }),
              ),
            ),
          );
        }),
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
