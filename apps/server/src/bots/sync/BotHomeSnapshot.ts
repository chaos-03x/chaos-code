// oxlint-disable effecttsgo/node-builtin-import -- synchronous SHA-256 blob hashing is shared with the on-disk content-addressed store, and bundle payloads are base64.
import * as NodeBuffer from "node:buffer";
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Options from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { BotEpochStaleError } from "./BotCoordinatorSwitch.ts";
import { BotSwitchPeerError, type PreflightChecks } from "./BotCoordinatorSwitch.ts";
import * as BotCoordinatorSwitch from "./BotCoordinatorSwitch.ts";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { BotModelPreferences } from "../store/BotModelPreferences.ts";
import * as BotMemoryGuard from "../memory/memoryGuard.ts";
import {
  decodeBotMemoryState,
  emptyBotMemoryState,
  encodeBotMemoryState,
  isBotMemoryStatePath,
  readBotMemoryState,
  type BotMemoryState,
} from "../memory/memoryState.ts";

export { BotEpochStaleError };
export { BotSwitchPeerError };

export const SNAPSHOT_MANIFEST_SCHEMA_VERSION = 1;

export class BotHomeVersionConflictError extends Schema.TaggedError<BotHomeVersionConflictError>()(
  "BotHomeVersionConflictError",
  {
    botId: Schema.String,
    path: Schema.String,
    expectedVersion: Schema.Int,
    currentVersion: Schema.Int,
  },
) {
  override get message(): string {
    return `Bot Home ${this.botId} path ${this.path} expected base version ${this.expectedVersion}, but H is at version ${this.currentVersion}.`;
  }
}

export class BotHomeDigestMismatchError extends Schema.TaggedError<BotHomeDigestMismatchError>()(
  "BotHomeDigestMismatchError",
  {
    botId: Schema.String,
    path: Schema.String,
    expected: Schema.String,
    actual: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot Home digest mismatch for ${this.botId}/${this.path} (${this.reason}): expected ${this.expected}, got ${this.actual}.`;
  }
}

export class BotHomeInvalidPathError extends Schema.TaggedError<BotHomeInvalidPathError>()(
  "BotHomeInvalidPathError",
  {
    path: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid Bot Home path ${this.path}: ${this.reason}`;
  }
}

export class BotHomeConflictUnresolvedError extends Schema.TaggedError<BotHomeConflictUnresolvedError>()(
  "BotHomeConflictUnresolvedError",
  {
    botId: Schema.String,
    paths: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `Bot Home ${this.botId} has unresolved conflicts (${this.paths.join(", ")}); resolve them before exporting a snapshot.`;
  }
}

export class BotHomeSnapshotTooLargeError extends Schema.TaggedError<BotHomeSnapshotTooLargeError>()(
  "BotHomeSnapshotTooLargeError",
  {
    botId: Schema.String,
    reason: Schema.String,
    limit: Schema.Int,
    actual: Schema.Int,
  },
) {
  override get message(): string {
    return `Bot Home snapshot for ${this.botId} exceeds ${this.reason}: ${this.actual} > ${this.limit}.`;
  }
}

export const SNAPSHOT_MAX_MANIFEST_FILES = 1000;
export const SNAPSHOT_MAX_BLOB_BYTES = 10 * 1024 * 1024;
export const SNAPSHOT_MAX_BUNDLE_BYTES = 50 * 1024 * 1024;

// A blob travels as UTF-8 or base64 text; refuse an encoded payload that cannot fit the blob limit.
const SNAPSHOT_MAX_BLOB_PAYLOAD_CHARS = Math.ceil((SNAPSHOT_MAX_BLOB_BYTES * 4) / 3) + 64;
const SNAPSHOT_MAX_BUNDLE_PAYLOAD_CHARS = Math.ceil((SNAPSHOT_MAX_BUNDLE_BYTES * 4) / 3) + 1024;

export interface BotHomeSnapshotFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly revision: number;
}

export interface BotHomeSnapshotManifest {
  readonly botId: string;
  readonly version: number;
  readonly files: ReadonlyArray<BotHomeSnapshotFile>;
  readonly manifestDigest: string;
}

export interface CommitBotHomeFileOptions {
  readonly baseVersion: number;
  readonly epoch: number;
  readonly activeEpochCheck: Effect.Effect<void, BotEpochStaleError | SqlError.SqlError>;
}

export interface CommitBotHomeFileResult extends BotHomeSnapshotFile {
  readonly botId: string;
  readonly version: number;
}

export interface BotHomeFileWithContent extends BotHomeSnapshotFile {
  readonly botId: string;
  readonly content: string;
  readonly updatedAt: string;
}

export interface MaterializedBotHomeSnapshot {
  readonly botId: string;
  readonly version: number;
  readonly manifestDigest: string;
  readonly targetDir: string;
  readonly snapshotDir: string;
  readonly currentPath: string;
  readonly files: ReadonlyArray<string>;
}

/**
 * A snapshot bundle is the manifest plus every blob it references, so another machine can verify
 * and materialize the Home without access to this machine's blob store. Payloads are prefixed
 * (`utf8:` or `base64:`) so text stays readable and binary survives transfer byte for byte.
 */
export interface BotHomeSnapshotBundle {
  readonly manifest: BotHomeSnapshotManifest;
  readonly blobs: Readonly<Record<string, string>>;
}

export interface ReceiveBotHomeSnapshotInput {
  /** The receiving machine's own data directory; blobs and snapshots are written below it. */
  readonly stateDir: string;
  readonly botId: string;
  readonly manifest: BotHomeSnapshotManifest;
  readonly blobs: Readonly<Record<string, string>>;
}

export interface ReceivedBotHomeSnapshot {
  readonly botId: string;
  readonly version: number;
  /** Recomputed here from the received files; never copied from the sender's manifest. */
  readonly snapshotDigest: string;
  readonly materializedDir: string;
  readonly currentPath: string;
  readonly verifiedFiles: number;
}

export interface BotSwitchPeerProbeInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly sourceEpoch: number;
  readonly requiredTools: ReadonlyArray<string>;
  readonly requiredRepoPaths: ReadonlyArray<string>;
}

export interface BotSwitchPeerProbeCapabilities {
  readonly modelAvailable: boolean;
  readonly repoMapped: boolean;
  readonly availableTools: ReadonlyArray<string>;
  readonly authValid: boolean;
}

/**
 * Enough of H's own `bots` row for the receiving machine to open the same bot: the profile the
 * owner sees, the Home chat id they last used, and the waits that were still outstanding. Schedules
 * are deliberately absent, because H stays the only machine that may fire them.
 */
export interface BotSwitchTransferBotProfile {
  readonly name: string;
  readonly templateId?: string | null;
  readonly mascot?: string | null;
  readonly projectBindings?: ReadonlyArray<unknown>;
  readonly modelPreferences?: BotModelPreferences;
  readonly status?: string;
  readonly pausedAt?: string | null;
  /** Pending kickoff travels with the bot so a new bot keeps its first greeting on the target. */
  readonly kickoffStatus?: string | null;
}

export interface BotSwitchPeerSnapshotTransferInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedNewEpoch: number;
  readonly manifest: BotHomeSnapshotManifest;
  readonly blobs: Readonly<Record<string, string>>;
  readonly botProfile?: BotSwitchTransferBotProfile;
  readonly homeChatId?: string;
  readonly openWaits?: ReadonlyArray<Record<string, unknown>>;
}

export interface BotSwitchPeerSnapshotTransfer {
  readonly snapshotDigest: string;
  readonly materializedDir: string;
  readonly verifiedFiles: number;
}

/**
 * Where a receiving machine puts a transferred home: either an explicit receiver, or its own
 * data directory, which then verifies and materializes the bundle itself.
 */
export type BotSwitchPeerSnapshotTarget =
  | { readonly stateDir: string }
  | {
      readonly receiveAndMaterialize: (
        input: BotSwitchPeerSnapshotTransferInput,
      ) => Effect.Effect<
        BotSwitchPeerSnapshotTransfer,
        BotSwitchPeerError,
        FileSystem.FileSystem | Path.Path
      >;
    };

export interface BotSwitchPeerPreparePrecheckInput {
  readonly machineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedNewEpoch: number;
  readonly snapshotDigest: string;
  readonly homeMachineId?: string;
}

export interface BotSwitchPeerPrepareLocalCoordinatorInput {
  readonly machineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedNewEpoch: number;
  readonly transfer: BotSwitchPeerSnapshotTransfer;
  readonly manifest: BotHomeSnapshotManifest;
  readonly blobs: Readonly<Record<string, string>>;
  readonly botProfile?: BotSwitchTransferBotProfile;
  readonly homeChatId?: string;
  readonly openWaits?: ReadonlyArray<Record<string, unknown>>;
  readonly homeMachineId?: string;
  /** Epoch milliseconds until which this prepared activation lease is valid. */
  readonly leaseExpiresAt: number;
}

export interface BotSwitchPeerPrepareLocalCoordinatorResult {
  readonly prepared: true;
  readonly snapshotDigest: string;
  readonly materializedDir: string;
  readonly verifiedFiles: number;
  readonly leaseExpiresAt: number;
}

export interface BotSwitchPeerCommitLocalCoordinatorInput {
  readonly machineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedNewEpoch: number;
  readonly snapshotDigest: string;
  readonly homeMachineId?: string;
}

export interface BotSwitchPeerCommitLocalCoordinatorResult {
  readonly activated: true;
  readonly homeChatId?: string;
  readonly homeThreadId?: string;
  readonly snapshotDigest: string;
  readonly materializedDir: string;
  readonly verifiedFiles: number;
  readonly leaseExpiresAt: number;
  readonly ready: boolean;
  readonly activeSessionBindings: number;
}

export interface BotSwitchPeerAbortLocalCoordinatorInput {
  readonly machineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedNewEpoch: number;
  readonly snapshotDigest?: string;
  readonly homeMachineId?: string;
}

export interface BotSwitchPeerAbortLocalCoordinatorResult {
  readonly aborted: true;
  readonly clearedCoordinator: boolean;
}

export interface BotSwitchPeerRenewLocalCoordinatorLeaseInput {
  readonly machineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedNewEpoch: number;
  readonly snapshotDigest: string;
  readonly homeMachineId?: string;
}

export interface BotSwitchPeerRenewLocalCoordinatorLeaseResult {
  readonly renewed: true;
  readonly leaseExpiresAt: number;
}

export type BotSwitchPeerModelSelectionSource =
  | "explicit"
  | "explicit_default"
  | "bot_preference"
  | "legacy"
  | "environment";

export interface BotSwitchPeerResolvedModelSelection {
  readonly modelSelection?: ModelSelection | undefined;
  readonly source: BotSwitchPeerModelSelectionSource;
  readonly inherited: boolean;
}

export interface BotSwitchPeerConfirmCoordinatorInput {
  readonly machineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedEpoch: number;
  /** When present, Home resolves this chat's effective selection with the coordinator check. */
  readonly chatId?: string | undefined;
}

export interface BotSwitchPeerConfirmCoordinatorResult {
  readonly confirmed: true;
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly activeSwitchId: string | null;
  readonly leaseExpiresAt: number;
  /** Omitted by Home peers that predate live Bot model defaults. */
  readonly resolvedModelSelection?: BotSwitchPeerResolvedModelSelection | undefined;
}

export interface BotSwitchPeerSourceSchedulesInput {
  readonly machineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedEpoch: number;
}

export interface BotSwitchPeerDemoteSchedulesResult {
  readonly demoted: boolean;
}

export interface BotSwitchPeerHttpHandlerOptions {
  readonly machineId: string;
  readonly snapshotTarget: BotSwitchPeerSnapshotTarget;
  readonly probeLocalCapabilities: (
    input: BotSwitchPeerProbeInput,
  ) => Effect.Effect<BotSwitchPeerProbeCapabilities, BotSwitchPeerError>;
  readonly revokeLocalCoordinator?: (input: {
    readonly machineId: string;
    readonly botId: string;
    readonly supersededByEpoch: number;
    readonly homeMachineId?: string;
  }) => Effect.Effect<void, BotSwitchPeerError>;
  /**
   * Read-only admission check before the snapshot body is written to disk. Same `(switchId,
   * snapshotDigest)` returns the stored prepare result as a replay; a conflicting claim fails.
   */
  readonly precheckLocalPrepare?: (
    input: BotSwitchPeerPreparePrecheckInput,
  ) => Effect.Effect<BotSwitchPeerPrepareLocalCoordinatorResult | null, BotSwitchPeerError>;
  /** Durable prepare phase: verify/materialize the bundle and record an H-issued lease. */
  readonly prepareLocalCoordinator?: (
    input: BotSwitchPeerPrepareLocalCoordinatorInput,
  ) => Effect.Effect<BotSwitchPeerPrepareLocalCoordinatorResult, BotSwitchPeerError>;
  /** Durable commit phase: activates only a matching unexpired prepare, and only when ready. */
  readonly commitLocalCoordinator?: (
    input: BotSwitchPeerCommitLocalCoordinatorInput,
  ) => Effect.Effect<BotSwitchPeerCommitLocalCoordinatorResult, BotSwitchPeerError>;
  /** Compensation: removes any activated coordinator state for this switch and aborts its lease. */
  readonly abortLocalCoordinator?: (
    input: BotSwitchPeerAbortLocalCoordinatorInput,
  ) => Effect.Effect<BotSwitchPeerAbortLocalCoordinatorResult, BotSwitchPeerError>;
  /** Extends a prepared activation lease for an authenticated H peer. */
  readonly renewLocalCoordinatorLease?: (
    input: BotSwitchPeerRenewLocalCoordinatorLeaseInput,
  ) => Effect.Effect<BotSwitchPeerRenewLocalCoordinatorLeaseResult, BotSwitchPeerError>;
  /** H answers whether a peer is still the active coordinator at this exact epoch and switch. */
  readonly confirmLocalCoordinator?: (
    input: BotSwitchPeerConfirmCoordinatorInput,
  ) => Effect.Effect<BotSwitchPeerConfirmCoordinatorResult, BotSwitchPeerError>;
  /** Demotes only a non-H source machine's active schedule rows; fails closed if identity is unknown. */
  readonly demoteSourceSchedules?: (
    input: BotSwitchPeerSourceSchedulesInput,
  ) => Effect.Effect<BotSwitchPeerDemoteSchedulesResult, BotSwitchPeerError>;
  /** Restores the exact prior source schedule rows recorded by demoteSourceSchedules. */
  readonly restoreSourceSchedules?: (
    input: BotSwitchPeerSourceSchedulesInput,
  ) => Effect.Effect<void, BotSwitchPeerError>;
  /** Executes one turn on this machine; absent (or unconfigured) answers `501`. */
  readonly executeLocalTurn?: (
    input: BotSwitchPeerExecuteLocalTurnInput,
  ) => Effect.Effect<BotSwitchPeerExecuteLocalTurnOutput, BotSwitchPeerError>;
  /** Reads one run's native projection for H's pull-based reconciliation (spec §18.1). */
  readonly readRunStatus?: (
    input: BotSwitchPeerRunStatusInput,
  ) => Effect.Effect<BotSwitchPeerRunStatusOutput, BotSwitchPeerError>;
  /** Interrupts one run H no longer waits for; idempotent per command id. */
  readonly interruptRun?: (
    input: BotSwitchPeerInterruptRunInput,
  ) => Effect.Effect<BotSwitchPeerInterruptRunOutput, BotSwitchPeerError>;
  /**
   * Whether a thread is owned by the named bot's execution. A run-scoped route answers only for a
   * thread this returns true for, so a caller cannot name an unrelated thread.
   */
  readonly threadBelongsToBot?: (input: {
    readonly botId: string;
    readonly threadId: string;
  }) => Effect.Effect<boolean>;
  /**
   * Resolves the native thread a command id was accepted on (from the command receipt store), for
   * a restricted command-id-only run-status query after H lost the thread id in a crash.
   */
  readonly resolveRunThread?: (input: {
    readonly botId: string;
    readonly commandId: string;
  }) => Effect.Effect<
    | { readonly state: "found"; readonly threadId: string }
    | { readonly state: "not_executed"; readonly reason: string }
    | { readonly state: "unreadable"; readonly reason: string }
  >;
  /** Commits one structured Home write intent from the machine that executed the turn. */
  readonly commitHomeWriteIntent?: (
    input: BotSwitchPeerHomeWriteIntentInput,
  ) => Effect.Effect<BotSwitchPeerHomeWriteIntentResult, BotSwitchPeerError>;
  /** Proxies one Home-authoritative MCP operation; absent (or unconfigured) answers `501`. */
  readonly executeHomeMcp?: (
    input: BotSwitchPeerHomeMcpInput,
  ) => Effect.Effect<BotSwitchPeerHomeMcpResult, BotSwitchPeerError>;
  /** Ensures one logical chat exists on this machine for a moved bot; absent answers `501`. */
  readonly ensureLocalChat?: (
    input: BotSwitchPeerEnsureChatInput,
  ) => Effect.Effect<BotSwitchPeerEnsureChatResult, BotSwitchPeerError>;
  /**
   * Provisions the target-side thread control and work binding for a worker launched on this
   * machine by its Home authority, so its first bot tool call can resolve and report.
   */
  readonly provisionLocalWorker?: (
    input: BotSwitchPeerProvisionWorkerInput,
  ) => Effect.Effect<BotSwitchPeerProvisionWorkerResult, BotSwitchPeerError>;
}

export interface BotSwitchPeerActivateLocalCoordinatorInput {
  readonly machineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedNewEpoch: number;
  readonly transfer: BotSwitchPeerSnapshotTransfer;
  readonly manifest: BotHomeSnapshotManifest;
  readonly blobs: Readonly<Record<string, string>>;
  readonly botProfile?: BotSwitchTransferBotProfile;
  readonly homeChatId?: string;
  readonly openWaits?: ReadonlyArray<Record<string, unknown>>;
  /** The verified request issuer's home machine id; future turns/revokes must match. */
  readonly homeMachineId?: string;
  /** Lease expiry from a matching prepare, when this activation came through commit. */
  readonly leaseExpiresAt?: number;
}

export interface BotSwitchPeerActivateLocalCoordinatorResult {
  readonly activated: boolean;
  readonly homeChatId?: string;
  readonly homeThreadId?: string;
  readonly ready?: boolean;
  readonly activeSessionBindings?: number;
}

/**
 * The logical chat a turn must answer in. H builds this from its own authoritative chat record and
 * sends it with the turn, so the executing machine never has to guess a chat (and never falls back
 * to Home). `generation` is H's binding generation for the chat when it had one.
 */
export interface BotSwitchExecuteTurnTarget {
  readonly chatId: string;
  readonly kind: "home" | "side" | "automation" | "external" | "group";
  readonly title?: string | null;
  readonly parentChatId?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdEpoch?: number;
  readonly generation?: number;
}

export interface BotSwitchPeerExecuteLocalTurnInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly expectedEpoch: number;
  readonly commandId: string;
  readonly text: string;
  /** Explicit target from H. Required: a turn with no target is refused, never guessed. */
  readonly target?: BotSwitchExecuteTurnTarget;
  readonly timeoutMs?: number;
  /** The verified request's switch; checked against local coordinator state. */
  readonly switchId?: string;
  /** The verified request's issuer; must match the bot's recorded home authority. */
  readonly issuer?: string;
  /**
   * The turn's session mode, applied on this machine before the turn is sent. It travels with the
   * intent so a moved bot keeps its tool restrictions instead of inheriting a stale local binding
   * row (#7).
   */
  readonly sessionMode?: "look_around" | "reply_only" | null | undefined;
  /** Home's authoritative selection, resolved inside the coordinator check; never wire input. */
  readonly resolvedModelSelection?: BotSwitchPeerResolvedModelSelection | undefined;
  /** Who started this turn; travels so the executor and H keep the real business source. */
  readonly source?:
    | "owner"
    | "automation"
    | "connector"
    | "worker"
    | "look_around"
    | "tidy_up"
    | "group"
    | "system"
    | "other"
    | null
    | undefined;
}

/** What the executing machine's runner decided a finished run produced. */
export type BotSwitchPeerTurnSettlement =
  | "success"
  | "quiet"
  | "failed"
  | "interrupted"
  | "unknown"
  | "pending";

export interface BotSwitchPeerExecuteLocalTurnOutput {
  readonly chatId: string;
  readonly threadId: string;
  readonly generation: number;
  readonly runId: string;
  readonly replyText: string;
  readonly events: ReadonlyArray<Record<string, unknown>>;
  /**
   * What the shared runner decided the run produced. H records this instead of inferring a result
   * from the RPC's success, so a failed or partially streamed remote run cannot settle as success.
   */
  readonly settlement?:
    | "success"
    | "quiet"
    | "failed"
    | "interrupted"
    | "unknown"
    | "pending"
    | undefined;
  /**
   * The run's own terminal instant as an ISO string, or null when the projection has none. H keeps
   * it only as a lower bound for its delivery grace; its own row stays the only result it delivers.
   */
  readonly settlementCompletedAt?: string | null | undefined;
}

export interface BotSwitchPeerExecuteTurnResult extends BotSwitchPeerExecuteLocalTurnOutput {
  readonly ok: true;
  readonly machineId: string;
  readonly botId: string;
  readonly botEpoch: number;
  readonly settlement?: BotSwitchPeerTurnSettlement | undefined;
}

/**
 * One proposed Home write. `baseVersion` is required: it is the revision the executor actually
 * read, so H can refuse a write whose basis is stale instead of overwriting content nobody saw.
 */
/** One business execution H asks an executor about. */
export interface BotSwitchPeerRunStatusInput {
  readonly botId: string;
  readonly commandId: string;
  /** Known native thread, or absent for a restricted command-id-only lookup after a crash. */
  readonly threadId?: string | undefined;
  readonly runId?: string | null | undefined;
  readonly userMessageId?: string | null | undefined;
  /** The verified request's switch, when this call was authorized for one. */
  readonly switchId?: string | undefined;
  readonly issuer?: string | undefined;
  /** The verified request's epoch; the answering thread must belong to this bot's execution. */
  readonly expectedEpoch?: number | undefined;
}

/**
 * The executor's view of one run. `unreadable` is a projection this machine cannot read right now;
 * it is not evidence that the run failed, so H keeps its own result pending.
 */
export type BotSwitchPeerRunStatusOutput =
  | {
      readonly state: "readable";
      readonly threadId: string;
      readonly runs: ReadonlyArray<{
        readonly id: string;
        readonly status: string;
        readonly userMessageId?: string | null | undefined;
        readonly completedAt?: string | null | undefined;
        readonly requestedAt?: string | null | undefined;
        readonly startedAt?: string | null | undefined;
        readonly restartContinuationOfRunId?: string | null | undefined;
        readonly usageLimitContinuationOfRunId?: string | null | undefined;
        readonly manualContinuationOfRunId?: string | null | undefined;
      }>;
      readonly messages: ReadonlyArray<{
        readonly id: string;
        readonly role: string;
        readonly runId?: string | null | undefined;
        readonly text?: string | null | undefined;
        readonly streaming?: boolean | undefined;
      }>;
    }
  | { readonly state: "unreadable"; readonly reason: string }
  | { readonly state: "not_here"; readonly reason: string }
  /** The executor's own command store has no accepted command for this id: never executed. */
  | { readonly state: "not_executed"; readonly reason: string };

export interface BotSwitchPeerInterruptRunInput {
  readonly botId: string;
  readonly commandId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly reason: string;
  readonly switchId?: string | undefined;
  readonly issuer?: string | undefined;
  /** The verified request's epoch; the run must belong to this bot's execution. */
  readonly expectedEpoch?: number | undefined;
}

export type BotSwitchPeerInterruptRunOutput =
  | { readonly state: "interrupted"; readonly threadId: string }
  | { readonly state: "already_terminal"; readonly threadId: string; readonly status: string }
  | { readonly state: "unreadable"; readonly reason: string };

export interface BotSwitchPeerHomeWriteIntentInput {
  readonly botId: string;
  readonly sourceMachineId: string;
  readonly path: string;
  readonly baseVersion: number;
  readonly content: string;
  readonly clientRequestId: string;
  readonly executionEpoch: number;
  /** The verified request's switch, when the route verified one. */
  readonly switchId?: string;
  readonly commandId?: string;
  readonly chatId?: string;
}

export type BotSwitchPeerHomeWriteIntentResult =
  | { readonly committed: true; readonly revision: number; readonly replayed: boolean }
  | {
      readonly committed: false;
      readonly reason: "version_conflict";
      readonly currentVersion: number;
      readonly currentRevision?: number;
      readonly currentContent?: string;
    }
  | { readonly committed: false; readonly reason: "authority_rejected"; readonly detail: string };

/** Every bot MCP operation H owns and an executor may proxy to it over a peer link. */
export const BOT_HOME_MCP_OPERATIONS = [
  "memory.read",
  "memory.search",
  "memory.undo",
  "memory.forget",
  "chat.list",
  "chat.open",
  "chat.reset",
  "item.list",
  "item.create",
  "item.update",
  "item.comment",
  "item.reassign",
  "wait.upsert",
  "wait.resolve",
  "automation.list",
  "automation.upsert",
  "automation.pause",
  "webhook.manage",
  "owner.ask",
  "worker.dispatch",
  "worker.list",
  "worker.report",
  "suggest",
] as const;

/** Room operations travel on the same /bot-switch/home-mcp trusted transport. */
export const BOT_HOME_ROOM_MCP_OPERATIONS = ["room.list", "room.read", "room.post"] as const;

export const BotHomeMcpOperationSchema = Schema.Literals([
  ...BOT_HOME_MCP_OPERATIONS,
  ...BOT_HOME_ROOM_MCP_OPERATIONS,
]);
export type BotHomeMcpOperation = typeof BotHomeMcpOperationSchema.Type;

export interface BotSwitchPeerHomeMcpInput {
  readonly botId: string;
  readonly operation: BotHomeMcpOperation;
  readonly mode: "read" | "write";
  readonly roleKind: "conversation" | "work";
  readonly sessionMode?: string;
  readonly bindingId?: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly epoch: number;
  readonly switchId: string;
  readonly callerNamespace: string;
  readonly payload: unknown;
  /**
   * The peer route's verified authority fence. The Home MCP service re-checks it inside the same
   * SQLite write transaction that commits the mutation, so a concurrent switch cannot slip a
   * stale epoch/switch write in between the route's pre-check and the write.
   */
  readonly authorityFence?: BotHomeMcpAuthorityFence;
}

export interface BotHomeMcpAuthorityFence {
  readonly issuer: string;
  readonly epoch: number;
  readonly switchId: string;
  readonly operation: BotHomeMcpOperation;
  readonly roleKind: "conversation" | "work";
  readonly bindingId?: string;
}

export type BotSwitchPeerHomeMcpResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface BotSwitchPeerEnsureChatInput {
  readonly botId: string;
  readonly chatId: string;
  readonly chatKind: "home" | "side" | "group";
  readonly title?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly generation: number;
  readonly runtimeMode?: string;
  readonly interactionMode?: string;
  readonly expectedEpoch: number;
  readonly switchId: string;
}

export interface BotSwitchPeerEnsureChatResult {
  readonly chatId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly generation: number;
}

export interface BotSwitchPeerProvisionWorkerInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly epoch: number;
  readonly threadId: string;
  readonly bindingId: string;
  readonly controlVersion: number;
  /** The verified request issuer: the Home authority this worker reports to. */
  readonly homeMachineId: string;
  /** The authenticated peer session's `penv` claim, checked against the issuer. */
  readonly peerEnvironmentId?: string;
}

export interface BotSwitchPeerProvisionWorkerResult {
  readonly provisioned: true;
  readonly machineId: string;
  readonly botId: string;
  readonly threadId: string;
  readonly bindingId: string;
  readonly controlVersion: number;
  readonly homeMachineId: string;
}

export const BotSwitchPeerProvisionWorkerResultSchema = Schema.Struct({
  provisioned: Schema.Literal(true),
  machineId: Schema.String,
  botId: Schema.String,
  threadId: Schema.String,
  bindingId: Schema.String,
  controlVersion: Schema.Int,
  homeMachineId: Schema.String,
});

export const BotSwitchPeerHomeMcpResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    result: Schema.Unknown,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: Schema.String,
    message: Schema.String,
  }),
]);

export const BotSwitchPeerEnsureChatResultSchema = Schema.Struct({
  chatId: Schema.String,
  environmentId: Schema.String,
  threadId: Schema.String,
  generation: Schema.Int,
});

/** The authenticated peer-link caller of a bot-switch route, as proved by EnvironmentAuth. */
export interface BotSwitchAuthenticatedPeer {
  readonly sessionId: string;
  readonly label: string;
  /** The caller's own environment id, sealed into its link session as the `penv` claim. */
  readonly peerEnvironmentId?: string;
}

export interface BotSwitchPeerHttpRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The request body as received; the handler decodes its own JSON. */
  readonly body: string;
  /** Present when the HTTP layer admitted a peer-link session for this request. */
  readonly authenticatedPeer?: BotSwitchAuthenticatedPeer;
  /** Present when the HTTP layer verified the mutating call's structured execution request. */
  readonly verifiedRequest?: {
    readonly purpose:
      | "transfer-snapshot"
      | "execute-turn"
      | "revoke"
      | "home-write"
      | "home-mcp"
      | "ensure-chat"
      | "run-status"
      | "interrupt-run"
      | "provision-worker";
    readonly switchId: string;
    readonly issuer: string;
    readonly expiresAt: number;
    /** The request's epoch, which ties a run-scoped request to one coordinator generation. */
    readonly epoch: number;
    /** The verified request's bot and, for scoped routes, the thread and command it names. */
    readonly botId?: string | undefined;
    readonly threadId?: string | undefined;
    readonly commandId?: string | undefined;
  };
}

export interface BotSwitchPeerHttpResponse {
  readonly status: number;
  readonly body: unknown;
}

export type BotSwitchPeerHttpHandler = (
  request: BotSwitchPeerHttpRequest,
) => Effect.Effect<BotSwitchPeerHttpResponse, never, FileSystem.FileSystem | Path.Path>;

export const BOT_SWITCH_PROBE_PATH = "/bot-switch/probe";
export const BOT_SWITCH_TRANSFER_PATH = "/bot-switch/transfer-snapshot";
export const BOT_SWITCH_COMMIT_PATH = "/bot-switch/commit-activation";
export const BOT_SWITCH_ABORT_PATH = "/bot-switch/abort-activation";
export const BOT_SWITCH_RENEW_LEASE_PATH = "/bot-switch/renew-lease";
export const BOT_SWITCH_CONFIRM_COORDINATOR_PATH = "/bot-switch/confirm-coordinator";
export const BOT_SWITCH_DEMOTE_SCHEDULES_PATH = "/bot-switch/demote-schedules";
export const BOT_SWITCH_RESTORE_SCHEDULES_PATH = "/bot-switch/restore-schedules";
export const BOT_SWITCH_REVOKE_PATH = "/bot-switch/revoke";
export const BOT_SWITCH_EXECUTE_TURN_PATH = "/bot-switch/execute-turn";
export const BOT_SWITCH_HOME_WRITE_PATH = "/bot-switch/home-write";
export const BOT_SWITCH_HOME_MCP_PATH = "/bot-switch/home-mcp";
export const BOT_SWITCH_ENSURE_CHAT_PATH = "/bot-switch/ensure-chat";
export const BOT_SWITCH_PROVISION_WORKER_PATH = "/bot-switch/provision-worker";
/**
 * Read-only pull of a business execution's native status and projection (spec §18.1). H never
 * accepts a pushed result: it asks the executor that owns the run, over the same authenticated peer
 * link and the same structured request envelope.
 */
export const BOT_SWITCH_RUN_STATUS_PATH = "/bot-switch/run-status";
/** H's one interrupt request for a run it no longer waits for (spec §18.1). */
export const BOT_SWITCH_INTERRUPT_RUN_PATH = "/bot-switch/interrupt-run";

/** Bounds on the non-file state a transfer may carry, so a peer cannot flood a receiver. */
export const BOT_SWITCH_MAX_TRANSFER_WAITS = 200;
export const BOT_SWITCH_MAX_HOME_WRITE_CONTENT_CHARS = 2_000_000;
export const BOT_SWITCH_MAX_HOME_MCP_PAYLOAD_CHARS = 2_000_000;
export const BOT_SWITCH_MAX_ENSURE_CHAT_TITLE_CHARS = 500;
export const BOT_SWITCH_MAX_ENSURE_CHAT_METADATA_CHARS = 200_000;
export const BOT_SWITCH_MAX_CALLER_NAMESPACE_CHARS = 512;
export const BOT_SWITCH_MAX_EXECUTE_TURN_TEXT_CHARS = 200_000;
export const BOT_SWITCH_MAX_COMMAND_ID_CHARS = 200;

export const SNAPSHOT_BLOB_UTF8_PREFIX = "utf8:";
export const SNAPSHOT_BLOB_BASE64_PREFIX = "base64:";

const BASE64_PAYLOAD_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

const decodeUtf8Exactly = (bytes: Uint8Array): string | null => {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const roundTrip = new TextEncoder().encode(text);
    if (roundTrip.byteLength !== bytes.byteLength) return null;
    for (let index = 0; index < bytes.byteLength; index += 1) {
      if (roundTrip[index] !== bytes[index]) return null;
    }
    return text;
  } catch {
    return null;
  }
};

export const encodeSnapshotBlobPayload = (bytes: Uint8Array): string => {
  const text = decodeUtf8Exactly(bytes);
  if (text !== null) return `${SNAPSHOT_BLOB_UTF8_PREFIX}${text}`;
  return `${SNAPSHOT_BLOB_BASE64_PREFIX}${NodeBuffer.Buffer.from(bytes).toString("base64")}`;
};

/** Null when the payload is malformed; callers compare the bytes against the manifest digest. */
export const decodeSnapshotBlobPayload = (payload: string): Uint8Array | null => {
  if (payload.startsWith(SNAPSHOT_BLOB_UTF8_PREFIX)) {
    return new TextEncoder().encode(payload.slice(SNAPSHOT_BLOB_UTF8_PREFIX.length));
  }
  const data = payload.startsWith(SNAPSHOT_BLOB_BASE64_PREFIX)
    ? payload.slice(SNAPSHOT_BLOB_BASE64_PREFIX.length)
    : payload;
  if (!BASE64_PAYLOAD_PATTERN.test(data)) return null;
  try {
    return new Uint8Array(NodeBuffer.Buffer.from(data, "base64"));
  } catch {
    return null;
  }
};

export const sha256Hex = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

export type TransferredBotMemoryState =
  | { readonly ok: true; readonly state: BotMemoryState | null }
  | { readonly ok: false; readonly reason: string };

/**
 * Extracts the internal memory guard carried beside a snapshot bundle as the one blob no manifest
 * file references. It is integrity checked, absent from the manifest and materialized tree; an
 * old sender without it yields null so the receiver keeps its own local state.
 */
export const decodeTransferredBotMemoryState = (
  blobs: Readonly<Record<string, string>>,
  manifest: Pick<BotHomeSnapshotManifest, "files">,
): TransferredBotMemoryState => {
  const referenced = new Set(manifest.files.map((file) => file.sha256));
  const entries = Object.entries(blobs).filter(([key]) => !referenced.has(key));
  if (entries.length === 0) return { ok: true, state: null };
  if (entries.length > 1) return { ok: false, reason: "multiple_memory_state_blobs" };
  const [key, payload] = entries[0]!;
  if (!/^[0-9a-f]{64}$/.test(key)) {
    return { ok: false, reason: "malformed_memory_state_key" };
  }
  const bytes = decodeSnapshotBlobPayload(payload);
  if (bytes === null) return { ok: false, reason: "malformed_memory_state_payload" };
  if (sha256Hex(bytes) !== key) {
    return { ok: false, reason: "memory_state_digest_mismatch" };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reason: "malformed_memory_state_text" };
  }
  const state = decodeBotMemoryState(text);
  return state === null
    ? { ok: false, reason: "malformed_memory_state_json" }
    : { ok: true, state };
};

const canonicalManifestPayload = (
  manifest: Omit<BotHomeSnapshotManifest, "manifestDigest">,
): string => {
  const files = [...manifest.files]
    .map((file) => ({
      path: file.path,
      sha256: file.sha256,
      bytes: file.bytes,
      revision: file.revision,
    }))
    .toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return JSON.stringify({
    schemaVersion: SNAPSHOT_MANIFEST_SCHEMA_VERSION,
    botId: manifest.botId,
    version: manifest.version,
    files,
  });
};

export const computeManifestDigest = (
  manifest: Omit<BotHomeSnapshotManifest, "manifestDigest">,
): string => sha256Hex(new TextEncoder().encode(canonicalManifestPayload(manifest)));

/**
 * Bot Home paths come from models and owners, so every write and every manifest entry is
 * checked here: a normalized relative path whose segments are ordinary file names. Traversal,
 * absolute paths, backslashes, NUL bytes and dotfiles (`.env`, `.ssh`) are refused, so a
 * snapshot can never place a file outside the directory it materializes into.
 */
export const validateBotHomePath = (
  filePath: string,
): Effect.Effect<void, BotHomeInvalidPathError> => {
  const reject = (reason: string) =>
    Effect.fail(new BotHomeInvalidPathError({ path: filePath, reason }));
  if (isBotMemoryStatePath(filePath)) {
    return reject("is reserved for internal bot memory state");
  }
  if (filePath.length === 0 || filePath.length > 1024) {
    return reject("must be a non-empty relative path under 1024 characters");
  }
  if (filePath.startsWith("/") || filePath.includes("\\") || filePath.includes("\0")) {
    return reject("must be a normalized relative path");
  }
  const segments = filePath.split("/");
  if (segments.some((part) => part === "" || part === "." || part === "..")) {
    return reject("must be a normalized relative path");
  }
  if (segments.some((part) => part.startsWith("."))) {
    return reject("must not contain hidden files or directories");
  }
  return Effect.void;
};

/**
 * A bot id becomes a directory name below the snapshots root on the receiving machine, so it must
 * be one safe segment: a leading dot or a separator would let a request write outside that root.
 */
const SNAPSHOT_BOT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const isSnapshotBotIdSafe = (botId: string): boolean => SNAPSHOT_BOT_ID_PATTERN.test(botId);

export const validateSnapshotBotId = (
  botId: string,
): Effect.Effect<void, BotHomeInvalidPathError> =>
  isSnapshotBotIdSafe(botId)
    ? Effect.void
    : Effect.fail(
        new BotHomeInvalidPathError({
          path: botId,
          reason:
            "bot id must be a single path segment of 1-128 letters, digits, dots, underscores or hyphens, starting with a letter or digit",
        }),
      );

/** Chat, wait and command ids travel inside SQL and JSON, so they stay one printable token. */
const BOT_SWITCH_PEER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,255}$/;

export const isBotSwitchPeerIdSafe = (value: string): boolean =>
  BOT_SWITCH_PEER_ID_PATTERN.test(value);

export interface BotSwitchTransferWait {
  readonly waitId: string;
  readonly chatId: string | null;
  readonly itemId: string | null;
  readonly kind: string;
  readonly reason: string;
  readonly status: string;
  readonly dueAt: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

const readRecordField = (
  record: Readonly<Record<string, unknown>>,
  ...names: ReadonlyArray<string>
): unknown => {
  for (const name of names) {
    if (Object.hasOwn(record, name)) return record[name];
  }
  return undefined;
};

const readOptionalRecordString = (
  record: Readonly<Record<string, unknown>>,
  ...names: ReadonlyArray<string>
): string | null => {
  const value = readRecordField(record, ...names);
  return typeof value === "string" && value.trim().length > 0 ? value : null;
};

/**
 * Accepts a wait row either as H's SQLite columns or as camelCase fields, and returns `null` for
 * anything that is not an identifiable open wait. Nothing from the row reaches SQL unchecked.
 */
export const decodeBotSwitchTransferWait = (
  record: Readonly<Record<string, unknown>>,
): BotSwitchTransferWait | null => {
  const waitId = readOptionalRecordString(record, "waitId", "wait_id");
  if (waitId === null || !isBotSwitchPeerIdSafe(waitId)) return null;
  const reason = readOptionalRecordString(record, "reason") ?? "event";
  const chatId = readOptionalRecordString(record, "chatId", "chat_id");
  const itemId = readOptionalRecordString(record, "itemId", "item_id");
  if (chatId !== null && !isBotSwitchPeerIdSafe(chatId)) return null;
  if (itemId !== null && !isBotSwitchPeerIdSafe(itemId)) return null;
  const status = readOptionalRecordString(record, "status") ?? "active";
  if (!["active", "open", "resolved", "cancelled", "expired"].includes(status)) return null;
  const metadataValue = readRecordField(record, "metadata", "metadata_json");
  let metadata: Readonly<Record<string, unknown>> = {};
  if (typeof metadataValue === "string") {
    try {
      const parsed: unknown = JSON.parse(metadataValue);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        metadata = parsed as Readonly<Record<string, unknown>>;
      }
    } catch {
      metadata = {};
    }
  } else if (
    typeof metadataValue === "object" &&
    metadataValue !== null &&
    !Array.isArray(metadataValue)
  ) {
    metadata = metadataValue as Readonly<Record<string, unknown>>;
  }
  return {
    waitId,
    chatId,
    itemId,
    kind: readOptionalRecordString(record, "kind") ?? "event",
    reason,
    status,
    dueAt: readOptionalRecordString(record, "dueAt", "due_at"),
    metadata,
    createdAt: readOptionalRecordString(record, "createdAt", "created_at"),
    updatedAt: readOptionalRecordString(record, "updatedAt", "updated_at"),
  };
};

export const initBotHomeSnapshotSchema: Effect.Effect<
  void,
  SqlError.SqlError,
  SqlClient.SqlClient
> = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_home_snapshot_state (
      bot_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_home_snapshot_files (
      bot_id TEXT NOT NULL,
      path TEXT NOT NULL,
      revision INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, path)
    )
  `;
});

export interface BotHomeSnapshotShape {
  readonly commitFile: (
    botId: string,
    path: string,
    content: string | Uint8Array,
    options: CommitBotHomeFileOptions,
  ) => Effect.Effect<
    CommitBotHomeFileResult,
    | BotHomeVersionConflictError
    | BotHomeDigestMismatchError
    | BotHomeInvalidPathError
    | BotEpochStaleError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  /**
   * Stores content that was already committed to the authoritative `bot_home_files` table,
   * without a baseVersion or coordinator epoch precondition, so snapshot exports include it.
   * Re-syncing identical content is a no-op.
   */
  readonly syncFile: (
    botId: string,
    path: string,
    content: string | Uint8Array,
  ) => Effect.Effect<
    CommitBotHomeFileResult,
    | BotHomeDigestMismatchError
    | BotHomeInvalidPathError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  readonly readFile: (
    botId: string,
    path: string,
  ) => Effect.Effect<
    Options.Option<BotHomeFileWithContent>,
    | BotHomeDigestMismatchError
    | BotHomeInvalidPathError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  readonly exportSnapshotManifest: (
    botId: string,
  ) => Effect.Effect<
    BotHomeSnapshotManifest,
    | BotHomeConflictUnresolvedError
    | BotHomeDigestMismatchError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  /** The manifest plus every referenced blob, verified against its digest before leaving. */
  readonly exportSnapshotBundle: (
    botId: string,
  ) => Effect.Effect<
    BotHomeSnapshotBundle,
    | BotHomeConflictUnresolvedError
    | BotHomeDigestMismatchError
    | SqlError.SqlError
    | PlatformError.PlatformError
  >;
  readonly fetchBlob: (
    sha256: string,
  ) => Effect.Effect<Uint8Array, BotHomeDigestMismatchError | PlatformError.PlatformError>;
  readonly blobDir: string;
}

export class BotHomeSnapshot extends Context.Service<BotHomeSnapshot, BotHomeSnapshotShape>()(
  "t3/bots/sync/BotHomeSnapshot",
) {}

interface SnapshotStateRow {
  readonly bot_id: string;
  readonly version: number;
  readonly updated_at: string;
}

interface SnapshotFileRow {
  readonly bot_id: string;
  readonly path: string;
  readonly revision: number;
  readonly sha256: string;
  readonly bytes: number;
  readonly updated_at: string;
}

const rowToSnapshotFile = (row: SnapshotFileRow): BotHomeSnapshotFile => ({
  path: row.path,
  sha256: row.sha256,
  bytes: Number(row.bytes),
  revision: Number(row.revision),
});

const tableExists = Effect.fn("BotHomeSnapshot.tableExists")(function* (
  sql: SqlClient.SqlClient,
  table: string,
) {
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `;
  return rows.length > 0;
});

const tableColumns = Effect.fn("BotHomeSnapshot.tableColumns")(function* (
  sql: SqlClient.SqlClient,
  table: string,
) {
  const rows = yield* sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`;
  return new Set(rows.map((row) => row.name));
});

const readCurrentHomeVersion = Effect.fn("BotHomeSnapshot.readCurrentHomeVersion")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  let version = 0;
  if (yield* tableExists(sql, "bot_home_snapshot_state")) {
    const rows = yield* sql<{ readonly version: number }>`
      SELECT version FROM bot_home_snapshot_state WHERE bot_id = ${botId} LIMIT 1
    `;
    version = Math.max(version, Number(rows[0]?.version ?? 0));
  }
  if (yield* tableExists(sql, "bots")) {
    const columns = yield* tableColumns(sql, "bots");
    if (columns.has("home_version")) {
      const rows = yield* sql<{ readonly home_version: number | null }>`
        SELECT home_version FROM bots WHERE bot_id = ${botId} LIMIT 1
      `;
      version = Math.max(version, Number(rows[0]?.home_version ?? 0));
    }
  }
  if (yield* tableExists(sql, "bot_home_files")) {
    const columns = yield* tableColumns(sql, "bot_home_files");
    if (columns.has("revision")) {
      const rows = yield* sql<{ readonly max_revision: number | null }>`
        SELECT MAX(revision) AS max_revision FROM bot_home_files WHERE bot_id = ${botId}
      `;
      version = Math.max(version, Number(rows[0]?.max_revision ?? 0));
    }
  }
  return Number.isFinite(version) ? version : 0;
});

const writeAuthoritativeBotHomeFile = Effect.fn("BotHomeSnapshot.writeAuthoritativeBotHomeFile")(
  function* (
    sql: SqlClient.SqlClient,
    botId: string,
    filePath: string,
    contentText: string,
    nowIso: string,
    revision: number,
    sha256: string,
    byteLength: number,
  ) {
    const columns = yield* tableColumns(sql, "bot_home_files");
    const hasRevision = columns.has("revision");
    const hasSha = columns.has("sha256");
    const hasBytes = columns.has("bytes");
    if (hasRevision && hasSha && hasBytes) {
      yield* sql`
      INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision, sha256, bytes)
      VALUES (
        ${botId},
        ${filePath},
        ${contentText},
        ${nowIso},
        ${revision},
        ${sha256},
        ${byteLength}
      )
      ON CONFLICT(bot_id, path) DO UPDATE SET
        content = excluded.content,
        updated_at = excluded.updated_at,
        revision = excluded.revision,
        sha256 = excluded.sha256,
        bytes = excluded.bytes
    `;
      return;
    }
    if (hasRevision) {
      yield* sql`
      INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
      VALUES (${botId}, ${filePath}, ${contentText}, ${nowIso}, ${revision})
      ON CONFLICT(bot_id, path) DO UPDATE SET
        content = excluded.content,
        updated_at = excluded.updated_at,
        revision = excluded.revision
    `;
      return;
    }
    yield* sql`
    INSERT INTO bot_home_files (bot_id, path, content, updated_at)
    VALUES (${botId}, ${filePath}, ${contentText}, ${nowIso})
    ON CONFLICT(bot_id, path) DO UPDATE SET
      content = excluded.content,
      updated_at = excluded.updated_at
  `;
  },
);

const writeBlobAtomic = Effect.fn("BotHomeSnapshot.writeBlobAtomic")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
  sha256: string,
  bytes: Uint8Array,
) {
  const blobsDir = path.join(blobDir, "blobs");
  const tmpDir = path.join(blobDir, "tmp");
  yield* fs.makeDirectory(blobsDir, { recursive: true });
  yield* fs.makeDirectory(tmpDir, { recursive: true });
  const target = path.join(blobsDir, sha256);
  if (yield* fs.exists(target)) {
    const existing = yield* fs.readFile(target);
    const actual = sha256Hex(existing);
    if (actual !== sha256) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: sha256,
        expected: sha256,
        actual,
        reason: "stored_blob_tampered",
      });
    }
    return;
  }
  const tmpPath = path.join(tmpDir, `${sha256}-${NodeCrypto.randomUUID()}.tmp`);
  yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(tmpPath, { flag: "wx", mode: 0o600 });
      yield* file.writeAll(bytes);
      yield* file.sync;
    }),
  ).pipe(Effect.onError(() => fs.remove(tmpPath, { force: true }).pipe(Effect.ignore)));
  yield* fs.chmod(tmpPath, 0o444);
  yield* fs.rename(tmpPath, target);
  const written = yield* fs.readFile(target);
  const actual = sha256Hex(written);
  if (actual !== sha256 || written.byteLength !== bytes.byteLength) {
    return yield* new BotHomeDigestMismatchError({
      botId,
      path: sha256,
      expected: sha256,
      actual,
      reason: "blob_verify_after_rename",
    });
  }
});

const runCommitFile = Effect.fn("BotHomeSnapshot.runCommitFile")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
  filePath: string,
  content: string | Uint8Array,
  options: CommitBotHomeFileOptions,
) {
  yield* validateBotHomePath(filePath);
  if (!Number.isInteger(options.baseVersion) || options.baseVersion < 0) {
    return yield* new BotHomeVersionConflictError({
      botId,
      path: filePath,
      expectedVersion: options.baseVersion,
      currentVersion: 0,
    });
  }
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const sha256 = sha256Hex(bytes);
  yield* writeBlobAtomic(fs, path, blobDir, botId, sha256, bytes);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* options.activeEpochCheck;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const currentVersion = yield* readCurrentHomeVersion(sql, botId);
      if (currentVersion !== options.baseVersion) {
        return yield* new BotHomeVersionConflictError({
          botId,
          path: filePath,
          expectedVersion: options.baseVersion,
          currentVersion,
        });
      }
      const revision = currentVersion + 1;
      yield* sql`
          INSERT INTO bot_home_snapshot_state (bot_id, version, updated_at)
          VALUES (${botId}, ${revision}, ${nowIso})
          ON CONFLICT(bot_id) DO UPDATE SET
            version = excluded.version,
            updated_at = excluded.updated_at
        `;
      yield* sql`
          INSERT INTO bot_home_snapshot_files (
            bot_id, path, revision, sha256, bytes, updated_at
          )
          VALUES (${botId}, ${filePath}, ${revision}, ${sha256}, ${bytes.byteLength}, ${nowIso})
          ON CONFLICT(bot_id, path) DO UPDATE SET
            revision = excluded.revision,
            sha256 = excluded.sha256,
            bytes = excluded.bytes,
            updated_at = excluded.updated_at
        `;
      if (yield* tableExists(sql, "bot_home_files")) {
        const contentText = typeof content === "string" ? content : new TextDecoder().decode(bytes);
        yield* writeAuthoritativeBotHomeFile(
          sql,
          botId,
          filePath,
          contentText,
          nowIso,
          revision,
          sha256,
          bytes.byteLength,
        );
      }
      return {
        botId,
        path: filePath,
        sha256,
        bytes: bytes.byteLength,
        revision,
        version: revision,
      } satisfies CommitBotHomeFileResult;
    }),
  );
});

const runSyncFile = Effect.fn("BotHomeSnapshot.runSyncFile")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
  filePath: string,
  content: string | Uint8Array,
) {
  yield* validateBotHomePath(filePath);
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const sha256 = sha256Hex(bytes);
  yield* writeBlobAtomic(fs, path, blobDir, botId, sha256, bytes);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existingRows = yield* sql<SnapshotFileRow>`
        SELECT bot_id, path, revision, sha256, bytes, updated_at
        FROM bot_home_snapshot_files
        WHERE bot_id = ${botId} AND path = ${filePath}
        LIMIT 1
      `;
      const existing = existingRows[0];
      const stateRows = yield* sql<SnapshotStateRow>`
        SELECT bot_id, version, updated_at
        FROM bot_home_snapshot_state
        WHERE bot_id = ${botId}
        LIMIT 1
      `;
      const currentVersion = Number(stateRows[0]?.version ?? 0);
      if (
        existing !== undefined &&
        existing.sha256 === sha256 &&
        Number(existing.bytes) === bytes.byteLength
      ) {
        return {
          botId,
          path: filePath,
          sha256,
          bytes: bytes.byteLength,
          revision: Number(existing.revision),
          version: currentVersion,
        } satisfies CommitBotHomeFileResult;
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const revision = currentVersion + 1;
      yield* sql`
        INSERT INTO bot_home_snapshot_state (bot_id, version, updated_at)
        VALUES (${botId}, ${revision}, ${nowIso})
        ON CONFLICT(bot_id) DO UPDATE SET
          version = excluded.version,
          updated_at = excluded.updated_at
      `;
      yield* sql`
        INSERT INTO bot_home_snapshot_files (
          bot_id, path, revision, sha256, bytes, updated_at
        )
        VALUES (${botId}, ${filePath}, ${revision}, ${sha256}, ${bytes.byteLength}, ${nowIso})
        ON CONFLICT(bot_id, path) DO UPDATE SET
          revision = excluded.revision,
          sha256 = excluded.sha256,
          bytes = excluded.bytes,
          updated_at = excluded.updated_at
      `;
      return {
        botId,
        path: filePath,
        sha256,
        bytes: bytes.byteLength,
        revision,
        version: revision,
      } satisfies CommitBotHomeFileResult;
    }),
  );
});

const runReadFile = Effect.fn("BotHomeSnapshot.runReadFile")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
  filePath: string,
) {
  yield* validateBotHomePath(filePath);
  const rows = yield* sql<SnapshotFileRow>`
      SELECT bot_id, path, revision, sha256, bytes, updated_at
      FROM bot_home_snapshot_files
      WHERE bot_id = ${botId} AND path = ${filePath}
      LIMIT 1
    `;
  const row = rows[0];
  if (row === undefined) {
    return Options.none<BotHomeFileWithContent>();
  }
  const blobPath = path.join(blobDir, "blobs", row.sha256);
  const bytes = yield* fs.readFile(blobPath);
  const actual = sha256Hex(bytes);
  if (actual !== row.sha256 || bytes.byteLength !== Number(row.bytes)) {
    return yield* new BotHomeDigestMismatchError({
      botId,
      path: row.path,
      expected: row.sha256,
      actual,
      reason: "read_blob_mismatch",
    });
  }
  return Options.some({
    ...rowToSnapshotFile(row),
    botId,
    content: new TextDecoder().decode(bytes),
    updatedAt: row.updated_at,
  });
});

const runExportSnapshotManifest = Effect.fn("BotHomeSnapshot.runExportSnapshotManifest")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
) {
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      if (yield* tableExists(sql, "bot_home_conflicts")) {
        const conflictRows = yield* sql<{ readonly path: string }>`
          SELECT path
          FROM bot_home_conflicts
          WHERE bot_id = ${botId} AND resolved = 0
          ORDER BY path ASC
        `;
        if (conflictRows.length > 0) {
          return yield* new BotHomeConflictUnresolvedError({
            botId,
            paths: conflictRows.map((row) => row.path),
          });
        }
      }
      const filesByPath = new Map<string, BotHomeSnapshotFile>();
      const hasHomeFiles = yield* tableExists(sql, "bot_home_files");
      const memoryState = hasHomeFiles
        ? yield* readBotMemoryState(sql, botId)
        : emptyBotMemoryState();
      if (hasHomeFiles) {
        const columns = yield* tableColumns(sql, "bot_home_files");
        const rows = columns.has("revision")
          ? yield* sql<{
              readonly path: string;
              readonly content: string;
              readonly revision: number;
            }>`
              SELECT path, content, revision
              FROM bot_home_files
              WHERE bot_id = ${botId}
              ORDER BY path ASC
            `
          : yield* sql<{
              readonly path: string;
              readonly content: string;
              readonly revision: number;
            }>`
              SELECT path, content, 0 AS revision
              FROM bot_home_files
              WHERE bot_id = ${botId}
              ORDER BY path ASC
            `;
        for (const row of rows) {
          if (isBotMemoryStatePath(row.path)) continue;
          const raw = typeof row.content === "string" ? row.content : String(row.content ?? "");
          // A forgotten fact never leaves Home inside an exported snapshot, even if an old row
          // still carries its plaintext; the internal state blob travels beside the manifest.
          const content = BotMemoryGuard.filterForgottenLines(raw, memoryState.forgotten).content;
          const bytes = new TextEncoder().encode(content);
          const sha256 = sha256Hex(bytes);
          yield* writeBlobAtomic(fs, path, blobDir, botId, sha256, bytes);
          filesByPath.set(row.path, {
            path: row.path,
            sha256,
            bytes: bytes.byteLength,
            revision: Number(row.revision ?? 0),
          });
        }
      }
      if (yield* tableExists(sql, "bot_home_snapshot_files")) {
        const fileRows = yield* sql<SnapshotFileRow>`
          SELECT bot_id, path, revision, sha256, bytes, updated_at
          FROM bot_home_snapshot_files
          WHERE bot_id = ${botId}
          ORDER BY path ASC
        `;
        for (const row of fileRows) {
          if (isBotMemoryStatePath(row.path) || filesByPath.has(row.path)) continue;
          const blobPath = path.join(blobDir, "blobs", row.sha256);
          const rawBytes = yield* fs
            .readFile(blobPath)
            .pipe(Effect.orElseSucceed((): Uint8Array | null => null));
          if (
            rawBytes === null ||
            rawBytes.byteLength !== Number(row.bytes) ||
            sha256Hex(rawBytes) !== row.sha256
          ) {
            filesByPath.set(row.path, rowToSnapshotFile(row));
            continue;
          }
          const text = decodeUtf8Exactly(rawBytes);
          if (text === null) {
            filesByPath.set(row.path, rowToSnapshotFile(row));
            continue;
          }
          const filtered = BotMemoryGuard.filterForgottenLines(text, memoryState.forgotten);
          if (filtered.removedCount === 0) {
            filesByPath.set(row.path, rowToSnapshotFile(row));
            continue;
          }
          const bytes = new TextEncoder().encode(filtered.content);
          const sha256 = sha256Hex(bytes);
          yield* writeBlobAtomic(fs, path, blobDir, botId, sha256, bytes);
          filesByPath.set(row.path, {
            path: row.path,
            sha256,
            bytes: bytes.byteLength,
            revision: Number(row.revision),
          });
        }
      }
      const files = [...filesByPath.values()].toSorted((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
      );
      const maxFileRevision = files.reduce((max, file) => Math.max(max, file.revision), 0);
      const version = Math.max(yield* readCurrentHomeVersion(sql, botId), maxFileRevision);
      const manifestDigest = computeManifestDigest({ botId, version, files });
      return { botId, version, files, manifestDigest } satisfies BotHomeSnapshotManifest;
    }),
  );
});

const runExportSnapshotBundle = Effect.fn("BotHomeSnapshot.runExportSnapshotBundle")(function* (
  sql: SqlClient.SqlClient,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  botId: string,
) {
  // Manifest files and the internal memory state are read in one transaction so a concurrent
  // forget cannot leave a stale manifest paired with a newer or older guard state.
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const manifest = yield* runExportSnapshotManifest(sql, fs, path, blobDir, botId);
      const memoryState = (yield* tableExists(sql, "bot_home_files"))
        ? yield* readBotMemoryState(sql, botId)
        : emptyBotMemoryState();
      const declaredBytes = new Map<string, number>();
      for (const file of manifest.files) {
        const existing = declaredBytes.get(file.sha256);
        if (existing !== undefined && existing !== file.bytes) {
          return yield* new BotHomeDigestMismatchError({
            botId,
            path: file.path,
            expected: file.sha256,
            actual: sha256Hex(new TextEncoder().encode(file.path)),
            reason: "manifest_blob_size_conflict",
          });
        }
        declaredBytes.set(file.sha256, file.bytes);
      }
      const blobs: Record<string, string> = {};
      for (const [sha256, bytes] of declaredBytes) {
        const content = yield* runFetchBlob(fs, path, blobDir, sha256);
        if (content.byteLength !== bytes) {
          return yield* new BotHomeDigestMismatchError({
            botId,
            path: sha256,
            expected: sha256,
            actual: sha256Hex(content),
            reason: "export_blob_size_mismatch",
          });
        }
        blobs[sha256] = encodeSnapshotBlobPayload(content);
      }
      const stateBytes = new TextEncoder().encode(encodeBotMemoryState(memoryState));
      const stateDigest = sha256Hex(stateBytes);
      blobs[stateDigest] = encodeSnapshotBlobPayload(stateBytes);
      return { manifest, blobs } satisfies BotHomeSnapshotBundle;
    }),
  );
});

const runFetchBlob = Effect.fn("BotHomeSnapshot.runFetchBlob")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  blobDir: string,
  sha256: string,
) {
  const blobPath = path.join(blobDir, "blobs", sha256);
  const bytes = yield* fs.readFile(blobPath);
  const actual = sha256Hex(bytes);
  if (actual !== sha256) {
    return yield* new BotHomeDigestMismatchError({
      botId: "",
      path: sha256,
      expected: sha256,
      actual,
      reason: "fetch_blob_mismatch",
    });
  }
  return bytes;
});

const collectDirectories: (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) => Effect.Effect<Array<string>, PlatformError.PlatformError> = Effect.fn(
  "BotHomeSnapshot.collectDirectories",
)(function* (fs: FileSystem.FileSystem, path: Path.Path, root: string) {
  const directories: Array<string> = [root];
  const entries = yield* fs.readDirectory(root);
  for (const entry of entries) {
    const entryPath = path.join(root, entry);
    const stat = yield* fs.stat(entryPath);
    if (stat.type === "Directory") {
      directories.push(...(yield* collectDirectories(fs, path, entryPath)));
    }
  }
  return directories;
});

const lstatIfExists = (
  fs: FileSystem.FileSystem,
  target: string,
): Effect.Effect<FileSystem.File.Info | null, never> =>
  fs.lstat(target).pipe(
    Effect.map((info) => info as FileSystem.File.Info | null),
    Effect.orElseSucceed(() => null),
  );

const makeTreeWritableInternal: (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) => Effect.Effect<void, PlatformError.PlatformError> = Effect.fn(
  "BotHomeSnapshot.makeTreeWritableInternal",
)(function* (fs: FileSystem.FileSystem, path: Path.Path, root: string) {
  const info = yield* lstatIfExists(fs, root);
  if (info === null) return;
  if (info.type === "SymbolicLink") return;
  if (info.type === "Directory") {
    yield* fs.chmod(root, 0o755);
    const entries = yield* fs.readDirectory(root);
    for (const entry of entries) {
      yield* makeTreeWritableInternal(fs, path, path.join(root, entry));
    }
  } else if (info.type === "File") {
    yield* fs.chmod(root, 0o644);
  }
});

const makeSnapshotTreeWritableFn = Effect.fn("BotHomeSnapshot.makeSnapshotTreeWritable")(function* (
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(root))) return;
  yield* makeTreeWritableInternal(fs, path, root);
});

export const makeSnapshotTreeWritable = (
  root: string,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  makeSnapshotTreeWritableFn(root).pipe(Effect.ignore);

const removeTreeForce = Effect.fn("BotHomeSnapshot.removeTreeForce")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
) {
  if ((yield* lstatIfExists(fs, root)) === null) return;
  yield* makeTreeWritableInternal(fs, path, root).pipe(Effect.ignore);
  yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore);
});

const expectedSnapshotDirectories = (
  files: ReadonlyArray<BotHomeSnapshotFile>,
): ReadonlySet<string> => {
  const directories = new Set<string>();
  for (const file of files) {
    const parts = file.path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      directories.add(parts.slice(0, index).join("/"));
    }
  }
  return directories;
};

const validateSnapshotDir = Effect.fn("BotHomeSnapshot.validateSnapshotDir")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  snapshotDir: string,
  manifest: BotHomeSnapshotManifest,
) {
  const rootInfo = yield* lstatIfExists(fs, snapshotDir);
  if (rootInfo === null || rootInfo.type !== "Directory" || (rootInfo.mode & 0o222) !== 0) {
    return false;
  }
  const rootReal = yield* fs
    .realPath(snapshotDir)
    .pipe(Effect.orElseSucceed((): string | null => null));
  if (rootReal === null) return false;

  const expectedFiles = new Map(manifest.files.map((entry) => [entry.path, entry] as const));
  const expectedDirectories = expectedSnapshotDirectories(manifest.files);
  const actualFiles = new Set<string>();
  const actualDirectories = new Set<string>();
  const pending: Array<{ readonly absolute: string; readonly relative: string }> = [
    { absolute: snapshotDir, relative: "" },
  ];

  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    const names = yield* fs
      .readDirectory(current.absolute)
      .pipe(Effect.orElseSucceed((): Array<string> | null => null));
    if (names === null) return false;
    for (const name of names) {
      const absolute = path.join(current.absolute, name);
      const relative = current.relative.length === 0 ? name : `${current.relative}/${name}`;
      const info = yield* lstatIfExists(fs, absolute);
      if (info === null) return false;
      if (info.type === "SymbolicLink") return false;
      if ((info.mode & 0o222) !== 0) return false;
      const entryReal = yield* fs
        .realPath(absolute)
        .pipe(Effect.orElseSucceed((): string | null => null));
      if (entryReal === null) return false;
      const relativeToRoot = path.relative(rootReal, entryReal);
      if (
        relativeToRoot.length === 0 ||
        relativeToRoot === ".." ||
        relativeToRoot.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeToRoot)
      ) {
        return false;
      }
      if (info.type === "Directory") {
        if (!expectedDirectories.has(relative) || actualDirectories.has(relative)) return false;
        actualDirectories.add(relative);
        pending.push({ absolute, relative });
        continue;
      }
      if (info.type !== "File") return false;
      const expected = expectedFiles.get(relative);
      if (expected === undefined || actualFiles.has(relative)) return false;
      const bytes = yield* fs
        .readFile(absolute)
        .pipe(Effect.orElseSucceed((): Uint8Array | null => null));
      if (bytes === null) return false;
      if (bytes.byteLength !== expected.bytes || sha256Hex(bytes) !== expected.sha256) {
        return false;
      }
      actualFiles.add(relative);
    }
  }

  return (
    actualFiles.size === expectedFiles.size &&
    actualDirectories.size === expectedDirectories.size &&
    [...expectedFiles.keys()].every((entryPath) => actualFiles.has(entryPath))
  );
});

export const materializeReadOnlySnapshot = Effect.fn("BotHomeSnapshot.materializeReadOnlySnapshot")(
  function* <E, R>(
    targetDir: string,
    manifest: BotHomeSnapshotManifest,
    fetchBlob: (sha256: string) => Effect.Effect<Uint8Array, E, R>,
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* validateSnapshotBotId(manifest.botId);
    const expectedDigest = computeManifestDigest({
      botId: manifest.botId,
      version: manifest.version,
      files: manifest.files,
    });
    if (expectedDigest !== manifest.manifestDigest) {
      return yield* new BotHomeDigestMismatchError({
        botId: manifest.botId,
        path: "<manifest>",
        expected: expectedDigest,
        actual: manifest.manifestDigest,
        reason: "manifest_digest_mismatch",
      });
    }
    const seenPaths = new Set<string>();
    for (const entry of manifest.files) {
      yield* validateBotHomePath(entry.path).pipe(
        Effect.mapError(
          (error) =>
            new BotHomeDigestMismatchError({
              botId: manifest.botId,
              path: entry.path,
              expected: "valid_bot_home_path",
              actual: error.reason,
              reason: "invalid_manifest_path",
            }),
        ),
      );
      if (seenPaths.has(entry.path)) {
        return yield* new BotHomeDigestMismatchError({
          botId: manifest.botId,
          path: entry.path,
          expected: "unique_path",
          actual: "duplicate",
          reason: "duplicate_manifest_path",
        });
      }
      seenPaths.add(entry.path);
    }

    const resolvedTarget = path.resolve(targetDir);
    const snapshotName = `v${manifest.version}-${manifest.manifestDigest.slice(0, 16)}`;
    const finalDir = path.join(resolvedTarget, snapshotName);
    const stagingDir = path.join(
      resolvedTarget,
      `.staging-${snapshotName}-${NodeCrypto.randomUUID()}`,
    );
    const currentLink = path.join(resolvedTarget, "current");
    const tmpLink = path.join(resolvedTarget, `.current-${NodeCrypto.randomUUID()}`);

    yield* fs.makeDirectory(resolvedTarget, { recursive: true, mode: 0o755 });

    const sortedFiles = [...manifest.files].toSorted((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
    const finalDirExists = (yield* lstatIfExists(fs, finalDir)) !== null;
    const cachedValid = finalDirExists
      ? yield* validateSnapshotDir(fs, path, finalDir, manifest)
      : false;

    const attempt = Effect.gen(function* () {
      if (!cachedValid) {
        if ((yield* lstatIfExists(fs, finalDir)) !== null) {
          yield* removeTreeForce(fs, path, finalDir);
        }
        yield* fs.makeDirectory(stagingDir, { recursive: true, mode: 0o755 });
        for (const entry of sortedFiles) {
          const bytes = yield* fetchBlob(entry.sha256);
          const actualDigest = sha256Hex(bytes);
          if (bytes.byteLength !== entry.bytes || actualDigest !== entry.sha256) {
            return yield* new BotHomeDigestMismatchError({
              botId: manifest.botId,
              path: entry.path,
              expected: entry.sha256,
              actual: actualDigest,
              reason:
                bytes.byteLength !== entry.bytes ? "blob_size_mismatch" : "blob_digest_mismatch",
            });
          }
          const relativeParts = entry.path.split("/");
          const destination = path.join(stagingDir, ...relativeParts);
          yield* fs.makeDirectory(path.dirname(destination), { recursive: true, mode: 0o755 });
          yield* fs.writeFile(destination, bytes, { mode: 0o444 });
          yield* fs.chmod(destination, 0o444);
        }

        const directories = yield* collectDirectories(fs, path, stagingDir);
        for (const directory of directories.toSorted((left, right) => right.length - left.length)) {
          yield* fs.chmod(directory, 0o555);
        }
        const stagedValid = yield* validateSnapshotDir(fs, path, stagingDir, manifest);
        if (!stagedValid) {
          return yield* new BotHomeDigestMismatchError({
            botId: manifest.botId,
            path: "<staging>",
            expected: manifest.manifestDigest,
            actual: "invalid_staged_tree",
            reason: "staged_snapshot_verification_failed",
          });
        }
        yield* fs.rename(stagingDir, finalDir);
      }

      yield* fs.symlink(snapshotName, tmpLink);
      yield* fs.rename(tmpLink, currentLink);

      return {
        botId: manifest.botId,
        version: manifest.version,
        manifestDigest: manifest.manifestDigest,
        targetDir: resolvedTarget,
        snapshotDir: finalDir,
        currentPath: currentLink,
        files: sortedFiles.map((entry) => entry.path),
      } satisfies MaterializedBotHomeSnapshot;
    });

    return yield* attempt.pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* removeTreeForce(fs, path, stagingDir);
          if (yield* fs.exists(tmpLink)) {
            yield* fs.remove(tmpLink, { force: true }).pipe(Effect.ignore);
          }
        }).pipe(Effect.ignore),
      ),
    );
  },
);

/**
 * Rejects a bundle whose declared files or encoded payloads cannot fit the receive limits, before
 * any of it is decoded, hashed to disk, or materialized.
 */
const checkSnapshotBundleLimits = (
  botId: string,
  manifest: BotHomeSnapshotManifest,
  blobs: Readonly<Record<string, string>>,
): BotHomeSnapshotTooLargeError | null => {
  const tooLarge = (reason: string, limit: number, actual: number) =>
    new BotHomeSnapshotTooLargeError({ botId, reason, limit, actual });
  if (manifest.files.length > SNAPSHOT_MAX_MANIFEST_FILES) {
    return tooLarge("manifest_files", SNAPSHOT_MAX_MANIFEST_FILES, manifest.files.length);
  }
  const payloads = Object.values(blobs);
  if (payloads.length > SNAPSHOT_MAX_MANIFEST_FILES + 1) {
    return tooLarge("bundle_blobs", SNAPSHOT_MAX_MANIFEST_FILES, payloads.length);
  }
  const declaredBytes = new Map<string, number>();
  for (const file of manifest.files) {
    const bytes = Number.isSafeInteger(file.bytes) ? Math.max(0, file.bytes) : 0;
    if (bytes > SNAPSHOT_MAX_BLOB_BYTES) {
      return tooLarge("blob_bytes", SNAPSHOT_MAX_BLOB_BYTES, bytes);
    }
    declaredBytes.set(file.sha256, Math.max(declaredBytes.get(file.sha256) ?? 0, bytes));
  }
  let totalBytes = 0;
  for (const bytes of declaredBytes.values()) {
    totalBytes += bytes;
  }
  if (totalBytes > SNAPSHOT_MAX_BUNDLE_BYTES) {
    return tooLarge("bundle_bytes", SNAPSHOT_MAX_BUNDLE_BYTES, totalBytes);
  }
  let totalPayloadChars = 0;
  for (const payload of payloads) {
    if (payload.length > SNAPSHOT_MAX_BLOB_PAYLOAD_CHARS) {
      return tooLarge("blob_payload", SNAPSHOT_MAX_BLOB_PAYLOAD_CHARS, payload.length);
    }
    totalPayloadChars += payload.length;
    if (totalPayloadChars > SNAPSHOT_MAX_BUNDLE_PAYLOAD_CHARS) {
      return tooLarge("bundle_payload", SNAPSHOT_MAX_BUNDLE_PAYLOAD_CHARS, totalPayloadChars);
    }
  }
  return null;
};

/**
 * Verifies a transferred bundle against its own bytes before using any of it: the manifest digest
 * is recomputed here, every blob is checked against its SHA-256 and declared size, then the tree is
 * materialized read-only below `stateDir` and read back file by file. The sender's digest is never
 * trusted, and a failure leaves no `current` link pointing at a broken snapshot.
 */
export const receiveSnapshotBundle = Effect.fn("BotHomeSnapshot.receiveSnapshotBundle")(function* (
  input: ReceiveBotHomeSnapshotInput,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const botId = input.botId;
  yield* validateSnapshotBotId(botId);
  const stateDir = path.resolve(input.stateDir);
  const snapshotsRoot = path.join(stateDir, "snapshots");
  const resolvedBotDir = path.resolve(snapshotsRoot, botId);
  const relativeBotDir = path.relative(snapshotsRoot, resolvedBotDir);
  if (
    relativeBotDir.length === 0 ||
    relativeBotDir.startsWith("..") ||
    path.isAbsolute(relativeBotDir)
  ) {
    return yield* new BotHomeInvalidPathError({
      path: resolvedBotDir,
      reason: "bot id must resolve to one directory directly below the snapshots root",
    });
  }
  if (input.manifest.botId !== botId) {
    return yield* new BotHomeDigestMismatchError({
      botId,
      path: "<manifest>",
      expected: botId,
      actual: input.manifest.botId,
      reason: "manifest_bot_mismatch",
    });
  }
  const computedDigest = computeManifestDigest({
    botId: input.manifest.botId,
    version: input.manifest.version,
    files: input.manifest.files,
  });
  if (computedDigest !== input.manifest.manifestDigest) {
    return yield* new BotHomeDigestMismatchError({
      botId,
      path: "<manifest>",
      expected: computedDigest,
      actual: input.manifest.manifestDigest,
      reason: "manifest_digest_mismatch",
    });
  }
  // Every size limit is checked before the first byte reaches the blob store or a snapshot tree.
  const tooLarge = checkSnapshotBundleLimits(botId, input.manifest, input.blobs);
  if (tooLarge !== null) {
    return yield* tooLarge;
  }
  const transferredMemoryState = decodeTransferredBotMemoryState(input.blobs, input.manifest);
  if (!transferredMemoryState.ok) {
    return yield* new BotHomeDigestMismatchError({
      botId,
      path: "<memory-state>",
      expected: "valid_bot_memory_state",
      actual: transferredMemoryState.reason,
      reason: "memory_state_invalid",
    });
  }
  const declaredBytes = new Map<string, number>();
  const seenPaths = new Set<string>();
  for (const entry of input.manifest.files) {
    yield* validateBotHomePath(entry.path);
    if (!/^[0-9a-f]{64}$/.test(entry.sha256)) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: entry.path,
        expected: "lowercase_sha256",
        actual: entry.sha256,
        reason: "invalid_manifest_digest",
      });
    }
    if (seenPaths.has(entry.path)) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: entry.path,
        expected: "unique_path",
        actual: "duplicate",
        reason: "duplicate_manifest_path",
      });
    }
    seenPaths.add(entry.path);
    const existing = declaredBytes.get(entry.sha256);
    if (existing !== undefined && existing !== entry.bytes) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: entry.path,
        expected: entry.sha256,
        actual: `${entry.bytes} bytes`,
        reason: "manifest_blob_size_conflict",
      });
    }
    declaredBytes.set(entry.sha256, entry.bytes);
  }

  // Verify the whole bundle in memory first: one bad blob writes nothing at all.
  const verifiedBlobs = new Map<string, Uint8Array>();
  for (const [sha256, bytes] of declaredBytes) {
    const payload = input.blobs[sha256];
    if (payload === undefined) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: sha256,
        expected: sha256,
        actual: "",
        reason: "missing_blob",
      });
    }
    const content = decodeSnapshotBlobPayload(payload);
    if (content === null) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: sha256,
        expected: sha256,
        actual: "",
        reason: "malformed_blob_payload",
      });
    }
    const actual = sha256Hex(content);
    if (actual !== sha256 || content.byteLength !== bytes) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: sha256,
        expected: sha256,
        actual,
        reason:
          content.byteLength !== bytes ? "received_blob_size_mismatch" : "received_blob_mismatch",
      });
    }
    verifiedBlobs.set(sha256, content);
  }

  if (transferredMemoryState.state !== null) {
    for (const entry of input.manifest.files) {
      const content = verifiedBlobs.get(entry.sha256);
      if (content === undefined) continue;
      const text = new TextDecoder().decode(content);
      const filtered = BotMemoryGuard.filterForgottenLines(
        text,
        transferredMemoryState.state.forgotten,
      );
      if (filtered.removedCount > 0) {
        return yield* new BotHomeDigestMismatchError({
          botId,
          path: entry.path,
          expected: "no_forgotten_plaintext",
          actual: `${filtered.removedCount} forgotten ${filtered.removedCount === 1 ? "line" : "lines"}`,
          reason: "forgotten_plaintext_in_snapshot",
        });
      }
    }
  }

  for (const [sha256, content] of verifiedBlobs) {
    yield* writeBlobAtomic(fs, path, stateDir, botId, sha256, content);
  }

  const materialized = yield* materializeReadOnlySnapshot(
    resolvedBotDir,
    input.manifest,
    (sha256: string) => runFetchBlob(fs, path, stateDir, sha256),
  );

  for (const entry of input.manifest.files) {
    const bytes = yield* fs.readFile(path.join(materialized.snapshotDir, ...entry.path.split("/")));
    const actual = sha256Hex(bytes);
    if (bytes.byteLength !== entry.bytes || actual !== entry.sha256) {
      return yield* new BotHomeDigestMismatchError({
        botId,
        path: entry.path,
        expected: entry.sha256,
        actual,
        reason: "materialized_digest_mismatch",
      });
    }
  }

  return {
    botId,
    version: input.manifest.version,
    snapshotDigest: computedDigest,
    materializedDir: materialized.snapshotDir,
    currentPath: materialized.currentPath,
    verifiedFiles: input.manifest.files.length,
  } satisfies ReceivedBotHomeSnapshot;
});

const SnapshotFilePayloadSchema = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
  bytes: Schema.Int,
  revision: Schema.Int,
});

const SnapshotManifestPayloadSchema = Schema.Struct({
  botId: Schema.String,
  version: Schema.Int,
  files: Schema.Array(SnapshotFilePayloadSchema),
  manifestDigest: Schema.String,
});

const ProbeRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  sourceEpoch: Schema.Int,
  requiredTools: Schema.optionalKey(Schema.Array(Schema.String)),
  requiredRepoPaths: Schema.optionalKey(Schema.Array(Schema.String)),
});

const TransferBotProfilePayloadSchema = Schema.Struct({
  name: Schema.String,
  templateId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  mascot: Schema.optionalKey(Schema.NullOr(Schema.String)),
  projectBindings: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  modelPreferences: Schema.optionalKey(BotModelPreferences),
  status: Schema.optionalKey(Schema.String),
  pausedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  kickoffStatus: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const TransferRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  switchId: Schema.String,
  expectedNewEpoch: Schema.Int,
  manifest: SnapshotManifestPayloadSchema,
  blobs: Schema.Record(Schema.String, Schema.String),
  botProfile: Schema.optionalKey(TransferBotProfilePayloadSchema),
  homeChatId: Schema.optionalKey(Schema.String),
  openWaits: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
  grant: Schema.optionalKey(Schema.String),
  /**
   * The Home authority the sender has recorded. Absent only from peers that predate this field;
   * identity (`penv`) is used for those alone and never overrides a transferred value.
   */
  homeMachineId: Schema.optionalKey(Schema.String),
});

const CommitActivationRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  switchId: Schema.String,
  expectedEpoch: Schema.Int,
  snapshotDigest: Schema.String,
  homeMachineId: Schema.optionalKey(Schema.String),
});

const AbortActivationRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  switchId: Schema.String,
  expectedNewEpoch: Schema.Int,
  snapshotDigest: Schema.optionalKey(Schema.String),
  homeMachineId: Schema.optionalKey(Schema.String),
});

const RenewLeaseRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  switchId: Schema.String,
  expectedNewEpoch: Schema.Int,
  snapshotDigest: Schema.String,
  homeMachineId: Schema.optionalKey(Schema.String),
});

const ConfirmCoordinatorRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  switchId: Schema.String,
  expectedEpoch: Schema.Int,
  chatId: Schema.optionalKey(Schema.String),
});

const SourceSchedulesRequestPayloadSchema = Schema.Struct({
  machineId: Schema.String,
  botId: Schema.String,
  switchId: Schema.String,
  expectedEpoch: Schema.Int,
});

const RevokeRequestPayloadSchema = Schema.Struct({
  machineId: Schema.String,
  botId: Schema.String,
  supersededByEpoch: Schema.Int,
  switchId: Schema.optionalKey(Schema.String),
  grant: Schema.optionalKey(Schema.String),
  homeMachineId: Schema.optionalKey(Schema.String),
});

const ExecuteTurnTargetPayloadSchema = Schema.Struct({
  chatId: Schema.String,
  kind: Schema.Literals(["home", "side", "automation", "external", "group"]),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  parentChatId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  createdEpoch: Schema.optionalKey(Schema.Int),
  generation: Schema.optionalKey(Schema.Int),
});

const ExecuteTurnRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  expectedEpoch: Schema.Int,
  commandId: Schema.String,
  text: Schema.String,
  chatId: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(Schema.NullOr(ExecuteTurnTargetPayloadSchema)),
  timeoutMs: Schema.optionalKey(Schema.Number),
  sessionMode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  source: Schema.optionalKey(Schema.NullOr(Schema.String)),
  grant: Schema.optionalKey(Schema.String),
});

const RunStatusRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  commandId: Schema.String,
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expectedEpoch: Schema.Int,
  switchId: Schema.String,
  runId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  userMessageId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const InterruptRunRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  commandId: Schema.String,
  runId: Schema.String,
  threadId: Schema.String,
  expectedEpoch: Schema.Int,
  switchId: Schema.String,
  reason: Schema.String,
});

const HomeWriteIntentRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  path: Schema.String,
  baseVersion: Schema.Int,
  content: Schema.String,
  clientRequestId: Schema.String,
  executionEpoch: Schema.Int,
  switchId: Schema.String,
  commandId: Schema.optionalKey(Schema.String),
  chatId: Schema.optionalKey(Schema.String),
});

const HomeMcpRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  epoch: Schema.Int,
  switchId: Schema.String,
  operation: BotHomeMcpOperationSchema,
  mode: Schema.Literals(["read", "write"]),
  roleKind: Schema.Literals(["conversation", "work"]),
  sessionMode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  bindingId: Schema.optionalKey(Schema.String),
  environmentId: Schema.String,
  threadId: Schema.String,
  callerNamespace: Schema.String,
  payload: Schema.Unknown,
});

const EnsureChatRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  chatId: Schema.String,
  chatKind: Schema.Literals(["home", "side", "group"]),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  generation: Schema.Int,
  runtimeMode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  interactionMode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expectedEpoch: Schema.Int,
  switchId: Schema.String,
});

const ProvisionWorkerRequestPayloadSchema = Schema.Struct({
  targetMachineId: Schema.String,
  botId: Schema.String,
  switchId: Schema.String,
  epoch: Schema.Int,
  threadId: Schema.String,
  bindingId: Schema.String,
  controlVersion: Schema.Int,
});

const encodeJsonPayload = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const decodeProbeRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(ProbeRequestPayloadSchema),
);
const decodeTransferRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(TransferRequestPayloadSchema),
);
const decodeCommitActivationRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(CommitActivationRequestPayloadSchema),
);
const decodeAbortActivationRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(AbortActivationRequestPayloadSchema),
);
const decodeRenewLeaseRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(RenewLeaseRequestPayloadSchema),
);
const decodeConfirmCoordinatorRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(ConfirmCoordinatorRequestPayloadSchema),
);
const decodeSourceSchedulesRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(SourceSchedulesRequestPayloadSchema),
);
const decodeRevokeRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(RevokeRequestPayloadSchema),
);
const decodeExecuteTurnRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(ExecuteTurnRequestPayloadSchema),
);
const decodeHomeWriteIntentRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(HomeWriteIntentRequestPayloadSchema),
);
const decodeRunStatusRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(RunStatusRequestPayloadSchema),
);
const decodeInterruptRunRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(InterruptRunRequestPayloadSchema),
);
const decodeHomeMcpRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(HomeMcpRequestPayloadSchema),
);
const decodeEnsureChatRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(EnsureChatRequestPayloadSchema),
);
const decodeProvisionWorkerRequestPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(ProvisionWorkerRequestPayloadSchema),
);

const peerHttpResponse = (status: number, body: unknown): BotSwitchPeerHttpResponse => ({
  status,
  body,
});

const peerHttpFailure = (
  error:
    | BotHomeDigestMismatchError
    | BotHomeInvalidPathError
    | BotHomeConflictUnresolvedError
    | BotHomeSnapshotTooLargeError
    | BotSwitchPeerError
    | PlatformError.PlatformError,
): BotSwitchPeerHttpResponse => {
  switch (error._tag) {
    case "BotHomeDigestMismatchError":
      return peerHttpResponse(409, {
        error: "digest_mismatch",
        reason: error.reason,
        path: error.path,
        message: error.message,
      });
    case "BotHomeInvalidPathError":
      return peerHttpResponse(400, { error: "invalid_path", message: error.message });
    case "BotHomeConflictUnresolvedError":
      return peerHttpResponse(409, {
        error: "home_conflict_unresolved",
        paths: error.paths,
        message: error.message,
      });
    case "BotHomeSnapshotTooLargeError":
      return peerHttpResponse(413, {
        error: "payload_too_large",
        reason: error.reason,
        limit: error.limit,
        actual: error.actual,
        message: error.message,
      });
    case "BotSwitchPeerError":
      // A stale epoch, a coordinator that is no longer active here, or a turn for another machine
      // is a conflict H must see as one: it rolls `moveBot` back instead of treating it as a bad body.
      if (error.code === "epoch_stale") {
        return peerHttpResponse(409, {
          error: "epoch_stale",
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "coordinator_not_active") {
        return peerHttpResponse(409, {
          error: "coordinator_not_active",
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "bot_not_active") {
        return peerHttpResponse(409, {
          error: "bot_not_active",
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "coordinator_unavailable") {
        return peerHttpResponse(503, {
          error: "coordinator_unavailable",
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "home_authority_mismatch") {
        return peerHttpResponse(403, {
          error: "home_authority_mismatch",
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "not_home") {
        return peerHttpResponse(403, {
          error: "not_home",
          code: "not_home",
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "authority_rejected") {
        return peerHttpResponse(409, {
          error: "authority_rejected",
          code: "authority_rejected",
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "home_authority_unknown") {
        return peerHttpResponse(409, {
          error: "home_authority_unknown",
          reason: error.reason,
          message: error.message,
        });
      }
      if (
        error.code === "snapshot_digest_mismatch" ||
        error.code === "activation_not_prepared" ||
        error.code === "activation_prepare_mismatch" ||
        error.code === "lease_expired" ||
        error.code === "activation_aborted" ||
        error.code === "switch_conflict"
      ) {
        return peerHttpResponse(409, {
          error: error.code,
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "bots_disabled") {
        return peerHttpResponse(503, { error: "bots_disabled", reason: error.reason });
      }
      if (error.code === "target_not_ready" || error.code === "coordinator_unconfirmed") {
        return peerHttpResponse(503, {
          error: error.code,
          reason: error.reason,
          message: error.message,
        });
      }
      if (error.code === "wrong_machine") {
        return peerHttpResponse(409, { error: "wrong_machine", reason: error.reason });
      }
      if (error.code === "execute_handler_not_configured") {
        return peerHttpResponse(501, { error: "execute_handler_not_configured" });
      }
      if (error.code === "home_write_handler_not_configured") {
        return peerHttpResponse(501, { error: "home_write_handler_not_configured" });
      }
      if (error.code === "home_mcp_handler_not_configured") {
        return peerHttpResponse(501, { error: "home_mcp_handler_not_configured" });
      }
      if (error.code === "ensure_chat_handler_not_configured") {
        return peerHttpResponse(501, { error: "ensure_chat_handler_not_configured" });
      }
      if (error.code === "provision_worker_handler_not_configured") {
        return peerHttpResponse(501, { error: "provision_worker_handler_not_configured" });
      }
      if (error.code === "target_chat_missing") {
        return peerHttpResponse(409, { error: "target_chat_missing", reason: error.reason });
      }
      if (error.code === "target_chat_closed") {
        return peerHttpResponse(409, { error: "target_chat_closed", reason: error.reason });
      }
      if (error.code === "target_binding_stale") {
        return peerHttpResponse(409, { error: "target_binding_stale", reason: error.reason });
      }
      if (error.code === "version_conflict") {
        return peerHttpResponse(409, { error: "version_conflict", reason: error.reason });
      }
      return peerHttpResponse(400, {
        error: "peer_error",
        reason: error.reason,
        message: error.message,
      });
    default:
      return peerHttpResponse(500, {
        error: "storage",
        message: "The snapshot could not be stored.",
      });
  }
};

/**
 * The receiving half of the cross-machine protocol, as a framework-free request handler: the
 * server wiring reads the body, calls this, and writes `status`/`body` back as JSON.
 */
const isPeerResponse = (value: unknown): value is BotSwitchPeerHttpResponse =>
  typeof value === "object" && value !== null && "status" in value && "body" in value;

/**
 * A run-scoped route answers only for a thread this bot actually executes, and only when ownership
 * can actually be checked. Without the check the route answers `503`, never the thread: a machine
 * with a thread service but no bot database must not fall open to a caller-supplied thread id.
 */
const requiresBotOwnedThread = (
  options: BotSwitchPeerHttpHandlerOptions,
  botId: string,
  threadId: string,
): Effect.Effect<true | BotSwitchPeerHttpResponse> =>
  options.threadBelongsToBot === undefined
    ? Effect.succeed(
        peerHttpResponse(503, {
          error: "ownership_unavailable",
          reason: "this machine cannot prove which bot owns a thread",
        }),
      )
    : options.threadBelongsToBot({ botId, threadId }).pipe(
        Effect.map((owned) =>
          owned
            ? true
            : peerHttpResponse(404, { error: "not_here", reason: "thread not owned by this bot" }),
        ),
        Effect.catchCause(() =>
          Effect.succeed(
            peerHttpResponse(503, {
              error: "ownership_unavailable",
              reason: "ownership could not be checked",
            }),
          ),
        ),
      );

export const createBotSwitchPeerHttpHandler = (
  options: BotSwitchPeerHttpHandlerOptions,
): BotSwitchPeerHttpHandler => {
  const rejectUnsafeBotId = (botId: string): BotSwitchPeerHttpResponse | null =>
    isSnapshotBotIdSafe(botId) ? null : peerHttpResponse(400, { error: "invalid_bot_id" });
  /**
   * A scoped route only acts on the envelope the HTTP layer verified. It is never optional here:
   * the payload's ids alone would let any linked peer act on another bot or thread.
   */
  const requireVerifiedRequest = (
    request: BotSwitchPeerHttpRequest,
    purpose: "run-status" | "interrupt-run" | "home-mcp" | "ensure-chat" | "provision-worker",
  ): NonNullable<BotSwitchPeerHttpRequest["verifiedRequest"]> | BotSwitchPeerHttpResponse => {
    if (request.authenticatedPeer?.peerEnvironmentId === undefined) {
      return peerHttpResponse(403, { error: "peer_identity_required" });
    }
    const verified = request.verifiedRequest;
    // The purpose is compared here too: verification already matched it to the route, so a
    // mismatched value means the envelope was produced for another operation.
    if (verified === undefined || verified.purpose !== purpose) {
      return peerHttpResponse(403, {
        error: "request_invalid",
        message: "This route needs a verified structured execution request for its own purpose.",
      });
    }
    return verified;
  };
  /**
   * The Home authority a switch request names. A payload value is the sender's recorded authority
   * and is used as-is after a safety check; only a peer that predates the field falls back to the
   * authenticated session's identity. Identity therefore never overwrites what was transferred.
   */
  const resolveExpectedHomeMachineId = (
    payloadHomeMachineId: string | undefined,
    request: BotSwitchPeerHttpRequest,
  ): string | undefined => payloadHomeMachineId ?? request.authenticatedPeer?.peerEnvironmentId;
  /**
   * A payload Home id that is present but unsafe is refused rather than ignored: silently falling
   * back to the caller's identity is exactly the bug this field exists to stop.
   */
  const unsafePayloadHomeMachineId = (
    payloadHomeMachineId: string | undefined,
  ): BotSwitchPeerHttpResponse | null =>
    payloadHomeMachineId === undefined || isBotSwitchPeerIdSafe(payloadHomeMachineId)
      ? null
      : peerHttpResponse(400, { error: "invalid_home_machine_id" });
  const handle = Effect.fnUntraced(function* (request: BotSwitchPeerHttpRequest) {
    if (request.method !== "POST") {
      return peerHttpResponse(405, { error: "method_not_allowed" });
    }
    const pathname = request.path.split("?")[0] ?? request.path;

    if (pathname === BOT_SWITCH_PROBE_PATH) {
      const input = decodeProbeRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      if (input.value.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(input.value.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      const capabilities = yield* options.probeLocalCapabilities({
        targetMachineId: input.value.targetMachineId,
        botId: input.value.botId,
        sourceEpoch: input.value.sourceEpoch,
        requiredTools: input.value.requiredTools ?? [],
        requiredRepoPaths: input.value.requiredRepoPaths ?? [],
      });
      const checks: PreflightChecks = {
        connected: true,
        modelAvailable: capabilities.modelAvailable,
        repoMapped: capabilities.repoMapped,
        requiredTools: input.value.requiredTools ?? [],
        availableTools: capabilities.availableTools,
        authValid: capabilities.authValid,
        unresolvedHomeConflicts: [],
      };
      return peerHttpResponse(200, checks);
    }

    if (pathname === BOT_SWITCH_TRANSFER_PATH) {
      const input = decodeTransferRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      if (
        !Number.isInteger(payload.expectedNewEpoch) ||
        payload.expectedNewEpoch < 1 ||
        payload.switchId.trim().length === 0
      ) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      const unsafeHome = unsafePayloadHomeMachineId(payload.homeMachineId);
      if (unsafeHome !== null) return unsafeHome;
      if (payload.homeChatId !== undefined && !isBotSwitchPeerIdSafe(payload.homeChatId)) {
        return peerHttpResponse(400, { error: "invalid_home_chat_id" });
      }
      if (
        payload.botProfile !== undefined &&
        (payload.botProfile.name.trim().length === 0 || payload.botProfile.name.length > 200)
      ) {
        return peerHttpResponse(400, { error: "invalid_bot_profile" });
      }
      const rawWaits = payload.openWaits ?? [];
      if (rawWaits.length > BOT_SWITCH_MAX_TRANSFER_WAITS) {
        return peerHttpResponse(400, {
          error: "too_many_waits",
          limit: BOT_SWITCH_MAX_TRANSFER_WAITS,
        });
      }
      for (const record of rawWaits) {
        if (decodeBotSwitchTransferWait(record) === null) {
          return peerHttpResponse(400, { error: "invalid_wait_record" });
        }
      }
      const tooLarge = checkSnapshotBundleLimits(payload.botId, payload.manifest, payload.blobs);
      if (tooLarge !== null) return peerHttpFailure(tooLarge);
      if (options.prepareLocalCoordinator === undefined) {
        return peerHttpResponse(503, { error: "bots_disabled" });
      }
      const expectedHomeMachineId = resolveExpectedHomeMachineId(payload.homeMachineId, request);
      const homeContext =
        expectedHomeMachineId === undefined ? {} : { homeMachineId: expectedHomeMachineId };
      if (options.precheckLocalPrepare !== undefined) {
        const replay = yield* options.precheckLocalPrepare({
          machineId: payload.targetMachineId,
          botId: payload.botId,
          switchId: payload.switchId,
          expectedNewEpoch: payload.expectedNewEpoch,
          snapshotDigest: payload.manifest.manifestDigest,
          ...homeContext,
        });
        if (replay !== null) return peerHttpResponse(200, replay);
      }
      const leaseExpiresAt =
        request.verifiedRequest?.expiresAt ??
        DateTime.toEpochMillis(yield* DateTime.now) + 5 * 60 * 1000;
      const prepare = (transfer: BotSwitchPeerSnapshotTransfer) =>
        options.prepareLocalCoordinator!({
          machineId: payload.targetMachineId,
          botId: payload.botId,
          switchId: payload.switchId,
          expectedNewEpoch: payload.expectedNewEpoch,
          transfer,
          manifest: payload.manifest,
          blobs: payload.blobs,
          ...(payload.botProfile === undefined ? {} : { botProfile: payload.botProfile }),
          ...(payload.homeChatId === undefined ? {} : { homeChatId: payload.homeChatId }),
          ...(rawWaits.length === 0 ? {} : { openWaits: rawWaits }),
          ...homeContext,
          leaseExpiresAt,
        });
      if ("receiveAndMaterialize" in options.snapshotTarget) {
        const result = yield* options.snapshotTarget.receiveAndMaterialize({
          targetMachineId: payload.targetMachineId,
          botId: payload.botId,
          switchId: payload.switchId,
          expectedNewEpoch: payload.expectedNewEpoch,
          manifest: payload.manifest,
          blobs: payload.blobs,
          ...(payload.botProfile === undefined ? {} : { botProfile: payload.botProfile }),
          ...(payload.homeChatId === undefined ? {} : { homeChatId: payload.homeChatId }),
          ...(rawWaits.length === 0 ? {} : { openWaits: rawWaits }),
        });
        return peerHttpResponse(200, yield* prepare(result));
      }
      const received = yield* receiveSnapshotBundle({
        stateDir: options.snapshotTarget.stateDir,
        botId: payload.botId,
        manifest: payload.manifest,
        blobs: payload.blobs,
      });
      return peerHttpResponse(
        200,
        yield* prepare({
          snapshotDigest: received.snapshotDigest,
          materializedDir: received.materializedDir,
          verifiedFiles: received.verifiedFiles,
        } satisfies BotSwitchPeerSnapshotTransfer),
      );
    }

    if (pathname === BOT_SWITCH_COMMIT_PATH) {
      const input = decodeCommitActivationRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (
        !Number.isInteger(payload.expectedEpoch) ||
        payload.expectedEpoch < 1 ||
        payload.switchId.trim().length === 0 ||
        !/^[0-9a-f]{64}$/.test(payload.snapshotDigest)
      ) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      if (options.commitLocalCoordinator === undefined) {
        return peerHttpResponse(503, { error: "bots_disabled" });
      }
      const unsafeHome = unsafePayloadHomeMachineId(payload.homeMachineId);
      if (unsafeHome !== null) return unsafeHome;
      const homeMachineId = resolveExpectedHomeMachineId(payload.homeMachineId, request);
      if (homeMachineId === undefined) {
        return peerHttpResponse(403, { error: "peer_identity_required" });
      }
      const result = yield* options.commitLocalCoordinator({
        machineId: payload.targetMachineId,
        botId: payload.botId,
        switchId: payload.switchId,
        expectedNewEpoch: payload.expectedEpoch,
        snapshotDigest: payload.snapshotDigest,
        homeMachineId,
      });
      return peerHttpResponse(200, result);
    }

    if (pathname === BOT_SWITCH_ABORT_PATH) {
      const input = decodeAbortActivationRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (
        !Number.isInteger(payload.expectedNewEpoch) ||
        payload.expectedNewEpoch < 1 ||
        payload.switchId.trim().length === 0 ||
        (payload.snapshotDigest !== undefined && !/^[0-9a-f]{64}$/.test(payload.snapshotDigest))
      ) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      if (options.abortLocalCoordinator === undefined) {
        return peerHttpResponse(503, { error: "bots_disabled" });
      }
      const unsafeHome = unsafePayloadHomeMachineId(payload.homeMachineId);
      if (unsafeHome !== null) return unsafeHome;
      const homeMachineId = resolveExpectedHomeMachineId(payload.homeMachineId, request);
      if (homeMachineId === undefined) {
        return peerHttpResponse(403, { error: "peer_identity_required" });
      }
      const result = yield* options.abortLocalCoordinator({
        machineId: payload.targetMachineId,
        botId: payload.botId,
        switchId: payload.switchId,
        expectedNewEpoch: payload.expectedNewEpoch,
        ...(payload.snapshotDigest === undefined ? {} : { snapshotDigest: payload.snapshotDigest }),
        homeMachineId,
      });
      return peerHttpResponse(200, result);
    }

    if (pathname === BOT_SWITCH_RENEW_LEASE_PATH) {
      const input = decodeRenewLeaseRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (
        !Number.isInteger(payload.expectedNewEpoch) ||
        payload.expectedNewEpoch < 1 ||
        payload.switchId.trim().length === 0 ||
        !/^[0-9a-f]{64}$/.test(payload.snapshotDigest)
      ) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      if (options.renewLocalCoordinatorLease === undefined) {
        return peerHttpResponse(503, { error: "bots_disabled" });
      }
      const unsafeHome = unsafePayloadHomeMachineId(payload.homeMachineId);
      if (unsafeHome !== null) return unsafeHome;
      const homeMachineId = resolveExpectedHomeMachineId(payload.homeMachineId, request);
      if (homeMachineId === undefined) {
        return peerHttpResponse(403, { error: "peer_identity_required" });
      }
      const result = yield* options.renewLocalCoordinatorLease({
        machineId: payload.targetMachineId,
        botId: payload.botId,
        switchId: payload.switchId,
        expectedNewEpoch: payload.expectedNewEpoch,
        snapshotDigest: payload.snapshotDigest,
        homeMachineId,
      });
      return peerHttpResponse(200, result);
    }

    if (pathname === BOT_SWITCH_CONFIRM_COORDINATOR_PATH) {
      const input = decodeConfirmCoordinatorRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (
        !Number.isInteger(payload.expectedEpoch) ||
        payload.expectedEpoch < 1 ||
        payload.switchId.trim().length === 0
      ) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      if (payload.chatId !== undefined && !isBotSwitchPeerIdSafe(payload.chatId)) {
        return peerHttpResponse(400, { error: "invalid_chat_id" });
      }
      if (options.confirmLocalCoordinator === undefined) {
        return peerHttpResponse(503, { error: "bots_disabled" });
      }
      const machineId = request.authenticatedPeer?.peerEnvironmentId;
      if (machineId === undefined) {
        return peerHttpResponse(403, { error: "peer_identity_required" });
      }
      const result = yield* options.confirmLocalCoordinator({
        machineId,
        botId: payload.botId,
        switchId: payload.switchId,
        expectedEpoch: payload.expectedEpoch,
        ...(payload.chatId === undefined ? {} : { chatId: payload.chatId }),
      });
      return peerHttpResponse(200, result);
    }

    if (
      pathname === BOT_SWITCH_DEMOTE_SCHEDULES_PATH ||
      pathname === BOT_SWITCH_RESTORE_SCHEDULES_PATH
    ) {
      const input = decodeSourceSchedulesRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.machineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (
        !Number.isInteger(payload.expectedEpoch) ||
        payload.expectedEpoch < 1 ||
        payload.switchId.trim().length === 0
      ) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      const sourceInput = {
        machineId: payload.machineId,
        botId: payload.botId,
        switchId: payload.switchId,
        expectedEpoch: payload.expectedEpoch,
      };
      if (pathname === BOT_SWITCH_DEMOTE_SCHEDULES_PATH) {
        if (options.demoteSourceSchedules === undefined) {
          return peerHttpResponse(503, { error: "bots_disabled" });
        }
        const result = yield* options.demoteSourceSchedules(sourceInput);
        return peerHttpResponse(200, { demoted: result.demoted });
      }
      if (options.restoreSourceSchedules === undefined) {
        return peerHttpResponse(503, { error: "bots_disabled" });
      }
      yield* options.restoreSourceSchedules(sourceInput);
      return peerHttpResponse(200, { restored: true });
    }

    if (pathname === BOT_SWITCH_EXECUTE_TURN_PATH) {
      const input = decodeExecuteTurnRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (!Number.isInteger(payload.expectedEpoch) || payload.expectedEpoch < 1) {
        return peerHttpResponse(400, { error: "invalid_epoch" });
      }
      if (
        payload.commandId.trim().length === 0 ||
        payload.commandId.length > BOT_SWITCH_MAX_COMMAND_ID_CHARS
      ) {
        return peerHttpResponse(400, { error: "invalid_command_id" });
      }
      if (
        payload.text.trim().length === 0 ||
        payload.text.length > BOT_SWITCH_MAX_EXECUTE_TURN_TEXT_CHARS
      ) {
        return peerHttpResponse(400, { error: "invalid_text" });
      }
      if (payload.chatId !== undefined && !isBotSwitchPeerIdSafe(payload.chatId)) {
        return peerHttpResponse(400, { error: "invalid_chat_id" });
      }
      if (
        payload.timeoutMs !== undefined &&
        (!Number.isFinite(payload.timeoutMs) || payload.timeoutMs <= 0)
      ) {
        return peerHttpResponse(400, { error: "invalid_timeout" });
      }
      if (options.executeLocalTurn === undefined) {
        return peerHttpResponse(501, { error: "execute_handler_not_configured" });
      }
      const sessionMode =
        payload.sessionMode === "look_around" || payload.sessionMode === "reply_only"
          ? payload.sessionMode
          : null;
      const turnSource = (
        BotCoordinatorSwitch.BOT_SWITCH_TURN_SOURCES as ReadonlyArray<string>
      ).includes(payload.source ?? "")
        ? (payload.source as BotCoordinatorSwitch.BotSwitchTurnSource)
        : null;
      const output = yield* options.executeLocalTurn({
        targetMachineId: payload.targetMachineId,
        botId: payload.botId,
        expectedEpoch: payload.expectedEpoch,
        commandId: payload.commandId,
        text: payload.text,
        ...(payload.target === undefined || payload.target === null
          ? {}
          : { target: payload.target }),
        sessionMode,
        ...(turnSource === null ? {} : { source: turnSource }),
        ...(payload.timeoutMs === undefined ? {} : { timeoutMs: payload.timeoutMs }),
        ...(request.verifiedRequest === undefined
          ? {}
          : {
              switchId: request.verifiedRequest.switchId,
              issuer: request.verifiedRequest.issuer,
            }),
      });
      return peerHttpResponse(200, {
        ok: true,
        machineId: options.machineId,
        botId: payload.botId,
        botEpoch: payload.expectedEpoch,
        chatId: output.chatId,
        threadId: output.threadId,
        runId: output.runId,
        generation: output.generation,
        replyText: output.replyText,
        ...(output.settlement === undefined ? {} : { settlement: output.settlement }),
        ...(output.settlementCompletedAt === undefined
          ? {}
          : { settlementCompletedAt: output.settlementCompletedAt }),
        events: output.events,
      } satisfies BotSwitchPeerExecuteTurnResult);
    }

    if (pathname === BOT_SWITCH_RUN_STATUS_PATH) {
      const input = decodeRunStatusRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      const requestedThreadId =
        payload.threadId === null || payload.threadId === undefined || payload.threadId === ""
          ? null
          : payload.threadId;
      if (requestedThreadId !== null && !isBotSwitchPeerIdSafe(requestedThreadId)) {
        return peerHttpResponse(400, { error: "invalid_thread_id" });
      }
      // A verified envelope is required: without it the only thing standing between a linked
      // peer and any thread's transcript would be the thread id it typed.
      const verifiedRequest = requireVerifiedRequest(request, "run-status");
      if (isPeerResponse(verifiedRequest)) return verifiedRequest;
      if (options.readRunStatus === undefined) {
        return peerHttpResponse(501, { error: "run_status_handler_not_configured" });
      }
      let threadId = requestedThreadId;
      if (threadId === null) {
        // H lost the native thread id in a crash. The verified command id can only resolve the
        // thread the executor itself accepted that command on, never a caller-named thread.
        if (options.resolveRunThread === undefined) {
          return peerHttpResponse(200, {
            state: "unreadable",
            reason: "this machine cannot resolve a command id to a thread",
          } satisfies BotSwitchPeerRunStatusOutput);
        }
        const resolved = yield* options.resolveRunThread({
          botId: payload.botId,
          commandId: payload.commandId,
        });
        if (resolved.state !== "found") {
          return peerHttpResponse(200, resolved satisfies BotSwitchPeerRunStatusOutput);
        }
        threadId = resolved.threadId;
        if (!isBotSwitchPeerIdSafe(threadId)) {
          return peerHttpResponse(400, { error: "invalid_thread_id" });
        }
      }
      const owned = yield* requiresBotOwnedThread(options, payload.botId, threadId);
      if (isPeerResponse(owned)) return owned;
      const output = yield* options.readRunStatus({
        botId: payload.botId,
        commandId: payload.commandId,
        threadId,
        runId: payload.runId ?? null,
        userMessageId: payload.userMessageId ?? `bot-switch-user-message:${payload.commandId}`,
        expectedEpoch: verifiedRequest.epoch,
        switchId: verifiedRequest.switchId,
        issuer: verifiedRequest.issuer,
      });
      return peerHttpResponse(200, output);
    }

    if (pathname === BOT_SWITCH_INTERRUPT_RUN_PATH) {
      const input = decodeInterruptRunRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (!isBotSwitchPeerIdSafe(payload.threadId) || !isBotSwitchPeerIdSafe(payload.runId)) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      // Same gate as run-status: an interrupt names this bot's execution, never any run on the
      // machine that a caller happens to know the id of.
      const verifiedRequest = requireVerifiedRequest(request, "interrupt-run");
      if (isPeerResponse(verifiedRequest)) return verifiedRequest;
      if (options.interruptRun === undefined) {
        return peerHttpResponse(501, { error: "interrupt_handler_not_configured" });
      }
      const owned = yield* requiresBotOwnedThread(options, payload.botId, payload.threadId);
      if (isPeerResponse(owned)) return owned;
      const output = yield* options.interruptRun({
        botId: payload.botId,
        commandId: payload.commandId,
        runId: payload.runId,
        threadId: payload.threadId,
        reason: payload.reason,
        expectedEpoch: verifiedRequest.epoch,
        switchId: verifiedRequest.switchId,
        issuer: verifiedRequest.issuer,
      });
      return peerHttpResponse(200, output);
    }

    if (pathname === BOT_SWITCH_HOME_WRITE_PATH) {
      const input = decodeHomeWriteIntentRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      // Home paths carry nested `memory/<topic>.md` files, so they use the same relative-path
      // validator as the MCP memory tools instead of the single-token peer-id pattern.
      const homePathIsValid = yield* validateBotHomePath(payload.path).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!homePathIsValid) return peerHttpResponse(400, { error: "invalid_path" });
      if (!isBotSwitchPeerIdSafe(payload.clientRequestId)) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      if (payload.baseVersion < 0 || payload.executionEpoch < 1) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      if (payload.content.length > BOT_SWITCH_MAX_HOME_WRITE_CONTENT_CHARS) {
        return peerHttpResponse(400, { error: "content_too_large" });
      }
      const authenticatedSource = request.authenticatedPeer?.peerEnvironmentId;
      if (authenticatedSource === undefined) {
        return peerHttpResponse(403, { error: "peer_identity_required" });
      }
      if (options.commitHomeWriteIntent === undefined) {
        return peerHttpResponse(501, { error: "home_write_handler_not_configured" });
      }
      const result = yield* options.commitHomeWriteIntent({
        botId: payload.botId,
        sourceMachineId: authenticatedSource,
        path: payload.path,
        baseVersion: payload.baseVersion,
        content: payload.content,
        clientRequestId: payload.clientRequestId,
        executionEpoch: payload.executionEpoch,
        ...(request.verifiedRequest === undefined
          ? {}
          : { switchId: request.verifiedRequest.switchId }),
        ...(payload.commandId === undefined ? {} : { commandId: payload.commandId }),
        ...(payload.chatId === undefined ? {} : { chatId: payload.chatId }),
      });
      if (result.committed) {
        return peerHttpResponse(200, {
          committed: true,
          revision: result.revision,
          replayed: result.replayed,
        });
      }
      if (result.reason === "version_conflict") {
        return peerHttpResponse(200, {
          committed: false,
          reason: "version_conflict",
          currentVersion: result.currentVersion,
          ...(result.currentRevision === undefined
            ? {}
            : { currentRevision: result.currentRevision }),
          ...(result.currentContent === undefined ? {} : { currentContent: result.currentContent }),
        });
      }
      return peerHttpResponse(200, {
        committed: false,
        reason: "authority_rejected",
        detail: result.detail,
      });
    }

    if (pathname === BOT_SWITCH_HOME_MCP_PATH) {
      const input = decodeHomeMcpRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (!Number.isInteger(payload.epoch) || payload.epoch < 1) {
        return peerHttpResponse(400, { error: "invalid_epoch" });
      }
      if (payload.switchId.trim().length === 0) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      if (!isBotSwitchPeerIdSafe(payload.environmentId)) {
        return peerHttpResponse(400, { error: "invalid_environment_id" });
      }
      if (!isBotSwitchPeerIdSafe(payload.threadId)) {
        return peerHttpResponse(400, { error: "invalid_thread_id" });
      }
      if (payload.bindingId !== undefined && !isBotSwitchPeerIdSafe(payload.bindingId)) {
        return peerHttpResponse(400, { error: "invalid_binding_id" });
      }
      if (
        payload.callerNamespace.trim().length === 0 ||
        payload.callerNamespace.length > BOT_SWITCH_MAX_CALLER_NAMESPACE_CHARS
      ) {
        return peerHttpResponse(400, { error: "invalid_caller_namespace" });
      }
      const payloadChars = encodeJsonPayload(payload.payload).length;
      if (payloadChars > BOT_SWITCH_MAX_HOME_MCP_PAYLOAD_CHARS) {
        return peerHttpResponse(413, {
          error: "payload_too_large",
          limit: BOT_SWITCH_MAX_HOME_MCP_PAYLOAD_CHARS,
          actual: payloadChars,
        });
      }
      const verifiedRequest = requireVerifiedRequest(request, "home-mcp");
      if (isPeerResponse(verifiedRequest)) return verifiedRequest;
      if (
        verifiedRequest.epoch !== payload.epoch ||
        verifiedRequest.switchId !== payload.switchId ||
        verifiedRequest.issuer !== payload.environmentId
      ) {
        return peerHttpResponse(403, {
          error: "request_invalid",
          message: "The verified request does not match this home-mcp operation's scope.",
        });
      }
      if (options.executeHomeMcp === undefined) {
        return peerHttpResponse(501, { error: "home_mcp_handler_not_configured" });
      }
      const result = yield* options.executeHomeMcp({
        botId: payload.botId,
        operation: payload.operation,
        mode: payload.mode,
        roleKind: payload.roleKind,
        ...(typeof payload.sessionMode === "string" ? { sessionMode: payload.sessionMode } : {}),
        ...(payload.bindingId === undefined ? {} : { bindingId: payload.bindingId }),
        environmentId: payload.environmentId,
        threadId: payload.threadId,
        epoch: payload.epoch,
        switchId: payload.switchId,
        callerNamespace: payload.callerNamespace,
        payload: payload.payload,
      });
      return peerHttpResponse(200, result);
    }

    if (pathname === BOT_SWITCH_ENSURE_CHAT_PATH) {
      const input = decodeEnsureChatRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (!isBotSwitchPeerIdSafe(payload.chatId)) {
        return peerHttpResponse(400, { error: "invalid_chat_id" });
      }
      if (!Number.isInteger(payload.generation) || payload.generation < 0) {
        return peerHttpResponse(400, { error: "invalid_generation" });
      }
      if (!Number.isInteger(payload.expectedEpoch) || payload.expectedEpoch < 1) {
        return peerHttpResponse(400, { error: "invalid_epoch" });
      }
      if (payload.switchId.trim().length === 0) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      if (
        typeof payload.title === "string" &&
        payload.title.length > BOT_SWITCH_MAX_ENSURE_CHAT_TITLE_CHARS
      ) {
        return peerHttpResponse(400, { error: "invalid_title" });
      }
      if (payload.metadata !== undefined) {
        const metadataChars = encodeJsonPayload(payload.metadata).length;
        if (metadataChars > BOT_SWITCH_MAX_ENSURE_CHAT_METADATA_CHARS) {
          return peerHttpResponse(413, {
            error: "metadata_too_large",
            limit: BOT_SWITCH_MAX_ENSURE_CHAT_METADATA_CHARS,
            actual: metadataChars,
          });
        }
      }
      const verifiedRequest = requireVerifiedRequest(request, "ensure-chat");
      if (isPeerResponse(verifiedRequest)) return verifiedRequest;
      if (
        verifiedRequest.epoch !== payload.expectedEpoch ||
        verifiedRequest.switchId !== payload.switchId
      ) {
        return peerHttpResponse(403, {
          error: "request_invalid",
          message: "The verified request does not match this ensure-chat operation's scope.",
        });
      }
      if (options.ensureLocalChat === undefined) {
        return peerHttpResponse(501, { error: "ensure_chat_handler_not_configured" });
      }
      const result = yield* options.ensureLocalChat({
        botId: payload.botId,
        chatId: payload.chatId,
        chatKind: payload.chatKind,
        ...(payload.title === undefined ? {} : { title: payload.title }),
        ...(payload.metadata === undefined ? {} : { metadata: payload.metadata }),
        generation: payload.generation,
        ...(typeof payload.runtimeMode === "string" ? { runtimeMode: payload.runtimeMode } : {}),
        ...(typeof payload.interactionMode === "string"
          ? { interactionMode: payload.interactionMode }
          : {}),
        expectedEpoch: payload.expectedEpoch,
        switchId: payload.switchId,
      });
      return peerHttpResponse(200, result);
    }

    if (pathname === BOT_SWITCH_PROVISION_WORKER_PATH) {
      const input = decodeProvisionWorkerRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      const payload = input.value;
      if (payload.targetMachineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(payload.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (
        !Number.isInteger(payload.epoch) ||
        payload.epoch < 1 ||
        !Number.isInteger(payload.controlVersion) ||
        payload.controlVersion < 0 ||
        payload.switchId.trim().length === 0 ||
        !isBotSwitchPeerIdSafe(payload.threadId) ||
        !isBotSwitchPeerIdSafe(payload.bindingId)
      ) {
        return peerHttpResponse(400, { error: "invalid_request" });
      }
      const verifiedRequest = requireVerifiedRequest(request, "provision-worker");
      if (isPeerResponse(verifiedRequest)) return verifiedRequest;
      const peerEnvironmentId = request.authenticatedPeer?.peerEnvironmentId;
      if (peerEnvironmentId === undefined || peerEnvironmentId !== verifiedRequest.issuer) {
        return peerHttpResponse(403, {
          error: "request_invalid",
          message: "The provision-worker request issuer does not match this peer link session.",
        });
      }
      if (
        verifiedRequest.botId !== payload.botId ||
        verifiedRequest.switchId !== payload.switchId ||
        verifiedRequest.epoch !== payload.epoch ||
        verifiedRequest.threadId !== payload.threadId
      ) {
        return peerHttpResponse(403, {
          error: "request_invalid",
          message: "The verified request does not match this provision-worker operation's scope.",
        });
      }
      if (options.provisionLocalWorker === undefined) {
        return peerHttpResponse(501, { error: "provision_worker_handler_not_configured" });
      }
      const result = yield* options.provisionLocalWorker({
        targetMachineId: payload.targetMachineId,
        botId: payload.botId,
        switchId: payload.switchId,
        epoch: payload.epoch,
        threadId: payload.threadId,
        bindingId: payload.bindingId,
        controlVersion: payload.controlVersion,
        homeMachineId: verifiedRequest.issuer,
        peerEnvironmentId,
      });
      return peerHttpResponse(200, result);
    }

    if (pathname === BOT_SWITCH_REVOKE_PATH) {
      const input = decodeRevokeRequestPayload(request.body);
      if (Options.isNone(input)) return peerHttpResponse(400, { error: "invalid_request" });
      if (input.value.machineId !== options.machineId) {
        return peerHttpResponse(409, { error: "wrong_machine" });
      }
      const unsafeBotId = rejectUnsafeBotId(input.value.botId);
      if (unsafeBotId !== null) return unsafeBotId;
      if (options.revokeLocalCoordinator === undefined) {
        return peerHttpResponse(501, {
          revoked: false,
          enforcedLocally: false,
          error: "revoke_handler_not_configured",
        });
      }
      const unsafeHome = unsafePayloadHomeMachineId(input.value.homeMachineId);
      if (unsafeHome !== null) return unsafeHome;
      const expectedHomeMachineId = resolveExpectedHomeMachineId(
        input.value.homeMachineId,
        request,
      );
      yield* options.revokeLocalCoordinator({
        machineId: input.value.machineId,
        botId: input.value.botId,
        supersededByEpoch: input.value.supersededByEpoch,
        ...(expectedHomeMachineId === undefined ? {} : { homeMachineId: expectedHomeMachineId }),
      });
      return peerHttpResponse(200, { revoked: true, enforcedLocally: true });
    }

    return peerHttpResponse(404, { error: "not_found" });
  });

  return (request) =>
    handle(request).pipe(Effect.catch((error) => Effect.succeed(peerHttpFailure(error))));
};

export const layer = (
  blobDir: string,
): Layer.Layer<
  BotHomeSnapshot,
  SqlError.SqlError | PlatformError.PlatformError,
  SqlClient.SqlClient | FileSystem.FileSystem | Path.Path
> =>
  Layer.effect(
    BotHomeSnapshot,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.resolve(blobDir);
      yield* fs.makeDirectory(path.join(root, "blobs"), { recursive: true });
      yield* fs.makeDirectory(path.join(root, "tmp"), { recursive: true });
      yield* initBotHomeSnapshotSchema.pipe(Effect.provideService(SqlClient.SqlClient, sql));
      return BotHomeSnapshot.of({
        blobDir: root,
        commitFile: Effect.fn("BotHomeSnapshot.commitFile")(
          (
            botId: string,
            filePath: string,
            content: string | Uint8Array,
            options: CommitBotHomeFileOptions,
          ) => runCommitFile(sql, fs, path, root, botId, filePath, content, options),
        ),
        syncFile: Effect.fn("BotHomeSnapshot.syncFile")(
          (botId: string, filePath: string, content: string | Uint8Array) =>
            runSyncFile(sql, fs, path, root, botId, filePath, content),
        ),
        readFile: Effect.fn("BotHomeSnapshot.readFile")((botId: string, filePath: string) =>
          runReadFile(sql, fs, path, root, botId, filePath),
        ),
        exportSnapshotManifest: Effect.fn("BotHomeSnapshot.exportSnapshotManifest")(
          (botId: string) => runExportSnapshotManifest(sql, fs, path, root, botId),
        ),
        exportSnapshotBundle: Effect.fn("BotHomeSnapshot.exportSnapshotBundle")((botId: string) =>
          runExportSnapshotBundle(sql, fs, path, root, botId),
        ),
        fetchBlob: Effect.fn("BotHomeSnapshot.fetchBlob")((sha256: string) =>
          runFetchBlob(fs, path, root, sha256),
        ),
      });
    }),
  );
