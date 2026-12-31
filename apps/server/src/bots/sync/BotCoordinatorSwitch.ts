import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";

import type {
  BotHomeConflictUnresolvedError,
  BotHomeDigestMismatchError,
  BotHomeInvalidPathError,
  BotHomeSnapshotBundle,
  BotHomeSnapshotManifest,
  BotHomeSnapshotShape,
  BotSwitchPeerInterruptRunInput,
  BotSwitchPeerInterruptRunOutput,
  BotSwitchPeerRunStatusInput,
  BotSwitchPeerRunStatusOutput,
} from "./BotHomeSnapshot.ts";
import { computeCanonicalPayloadDigest } from "../core/BotCoreTypes.ts";
import {
  decodeBotModelPreferencesJson,
  hasBotModelPreferences,
  type BotModelPreferences,
} from "../store/BotModelPreferences.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotTurnRunner from "../execution/BotTurnRunner.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import type * as PeerLinks from "../../peer/PeerLinks.ts";
import * as BotSwitchRequest from "./BotSwitchRequest.ts";

export const COORDINATOR_STATUSES = ["active", "paused_switching", "recovering"] as const;
export type CoordinatorStatus = (typeof COORDINATOR_STATUSES)[number];

export const SWITCH_LOG_STATUSES = ["initiated", "committed", "ready", "failed"] as const;
export type SwitchLogStatus = (typeof SWITCH_LOG_STATUSES)[number];

export const DEFAULT_PREFLIGHT_TTL_MS = 5 * 60 * 1000;

/** The largest peer response body read: the same cap the inbound peer routes accept. */
export const BOT_SWITCH_PEER_MAX_BODY_BYTES = 72 * 1024 * 1024;

export const APPROVAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const CoordinatorStatusSchema = Schema.Literals(COORDINATOR_STATUSES);

export class BotEpochStaleError extends Schema.TaggedError<BotEpochStaleError>()(
  "BotEpochStaleError",
  {
    botId: Schema.String,
    machineId: Schema.String,
    epoch: Schema.Int,
    activeEpoch: Schema.Int,
    activeMachineId: Schema.String,
    status: Schema.String,
    operation: Schema.String,
  },
) {
  override get message(): string {
    return `Bot ${this.botId} coordinator ${this.operation} rejected machine ${this.machineId} epoch ${this.epoch}: active machine is ${this.activeMachineId} epoch ${this.activeEpoch} status ${this.status}.`;
  }
}

export class BotCoordinatorNotFoundError extends Schema.TaggedError<BotCoordinatorNotFoundError>()(
  "BotCoordinatorNotFoundError",
  {
    botId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot coordinator state for ${this.botId} does not exist.`;
  }
}

export class BotSwitchNotFoundError extends Schema.TaggedError<BotSwitchNotFoundError>()(
  "BotSwitchNotFoundError",
  {
    switchId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot switch request ${this.switchId} does not exist.`;
  }
}

export class BotSwitchConflictError extends Schema.TaggedError<BotSwitchConflictError>()(
  "BotSwitchConflictError",
  {
    botId: Schema.String,
    switchId: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot switch conflict for ${this.botId}/${this.switchId}: ${this.reason}`;
  }
}

export class BotSwitchIllegalStateError extends Schema.TaggedError<BotSwitchIllegalStateError>()(
  "BotSwitchIllegalStateError",
  {
    botId: Schema.String,
    switchId: Schema.String,
    status: Schema.String,
    operation: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Cannot ${this.operation} bot switch ${this.switchId} for ${this.botId} while ${this.status}: ${this.reason}`;
  }
}

export class BotPreflightFailedError extends Schema.TaggedError<BotPreflightFailedError>()(
  "BotPreflightFailedError",
  {
    botId: Schema.String,
    targetMachineId: Schema.String,
    failures: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `Preflight failed for bot ${this.botId} on ${this.targetMachineId}: ${this.failures.join(", ")}`;
  }
}

export class BotApprovalNotFoundError extends Schema.TaggedError<BotApprovalNotFoundError>()(
  "BotApprovalNotFoundError",
  {
    approvalId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot approval ${this.approvalId} does not exist.`;
  }
}

export class BotApprovalConflictError extends Schema.TaggedError<BotApprovalConflictError>()(
  "BotApprovalConflictError",
  {
    approvalId: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot approval conflict for ${this.approvalId}: ${this.reason}`;
  }
}

export class BotDispatchNotFoundError extends Schema.TaggedError<BotDispatchNotFoundError>()(
  "BotDispatchNotFoundError",
  {
    dispatchId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot dispatch ${this.dispatchId} does not exist.`;
  }
}

export class BotDispatchConflictError extends Schema.TaggedError<BotDispatchConflictError>()(
  "BotDispatchConflictError",
  {
    dispatchId: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot dispatch conflict for ${this.dispatchId}: ${this.reason}`;
  }
}

export class BotInflightActionConflictError extends Schema.TaggedError<BotInflightActionConflictError>()(
  "BotInflightActionConflictError",
  {
    actionId: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot in-flight action conflict for ${this.actionId}: ${this.reason}`;
  }
}

export interface CoordinatorState {
  readonly botId: string;
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly status: CoordinatorStatus;
  readonly pendingSwitchId: string | null;
  readonly updatedAt: string;
  readonly recordedHomeMachineId?: string | null | undefined;
}

export interface InflightActionRecord {
  readonly actionId: string;
  readonly botId: string;
  readonly machineId: string;
  readonly epoch: number;
  readonly description: string;
  readonly outcome: string;
  readonly recordedAt: string;
}

export interface SwitchRecord {
  readonly switchId: string;
  readonly botId: string;
  readonly fromMachineId: string;
  readonly toMachineId: string;
  readonly expectedEpoch: number;
  readonly newEpoch: number | null;
  readonly sourceOffline: boolean;
  readonly status: SwitchLogStatus;
  readonly inFlightActions: ReadonlyArray<InflightActionRecord>;
  readonly snapshotDigest: string | null;
  readonly preflightVerifiedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PreflightChecks {
  readonly connected: boolean;
  readonly modelAvailable: boolean;
  readonly repoMapped: boolean;
  readonly requiredTools: ReadonlyArray<string>;
  readonly availableTools: ReadonlyArray<string>;
  readonly authValid: boolean;
  readonly unresolvedHomeConflicts: ReadonlyArray<string>;
}

export interface SwitchPreflightRecord {
  readonly botId: string;
  readonly sourceEpoch: number;
  readonly targetMachineId: string;
  readonly ok: boolean;
  readonly verifiedAt: string;
  readonly expiresAt: string;
  readonly reasons: ReadonlyArray<string>;
  readonly checks: PreflightChecks;
  readonly snapshotDigest: string | null;
}

export interface BotCoordinatorSwitchOptions {
  readonly preflightTtlMs?: number;
  /** The machine-to-machine link used by `moveBot` and the remote preflight probe. */
  readonly peerTransport?: BotSwitchPeerTransport;
  /** The authoritative Home used to export the bundle `moveBot` transfers. */
  readonly homeSnapshot?: BotHomeSnapshotShape;
  /**
   * This machine's environment id. Sent as the Home authority when the bot's coordinator row
   * records none, because a NULL record means "this machine is Home".
   */
  readonly localMachineId?: string;
  /**
   * Ensures the local target's Home chat has a ready native thread during a same-machine move.
   * Wired by the runtime layer so this switch module does not import the conversation service.
   */
  readonly ensureLocalTargetChatReady?: (input: {
    readonly botId: string;
    readonly homeChatId: string;
    readonly expectedNewEpoch: number;
    readonly localMachineId: string;
  }) => Effect.Effect<
    { readonly homeChatId: string; readonly homeThreadId: string },
    BotSwitchPeerError
  >;
}

export interface ApprovalRecord {
  readonly approvalId: string;
  readonly botId: string;
  readonly machineId: string;
  readonly epoch: number;
  readonly status: ApprovalStatus;
  readonly payloadJson: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DispatchRecord {
  readonly dispatchId: string;
  readonly botId: string;
  readonly machineId: string;
  readonly epoch: number;
  readonly payloadJson: string;
  readonly createdAt: string;
}

export interface PreflightProbe {
  readonly connected: boolean;
  readonly modelAvailable: boolean;
  readonly repoMapped: boolean;
  readonly requiredTools: ReadonlyArray<string>;
  readonly availableTools: ReadonlyArray<string>;
  readonly authValid: boolean;
  readonly snapshotDigest?: string;
  readonly sourceReachability?: SwitchSourceReachability;
  readonly homeReachable?: boolean;
  readonly lastConfirmedAt?: string | null;
  readonly unresolvedActions?: ReadonlyArray<UnresolvedActionSummary>;
  readonly sourceBoundWorkers?: ReadonlyArray<SourceBoundWorkerSummary>;
}

export class BotSwitchAuthorityLock extends Context.Service<
  BotSwitchAuthorityLock,
  {
    readonly withLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/bots/sync/BotCoordinatorSwitch/BotSwitchAuthorityLock") {}

const switchAuthoritySemaphore = Semaphore.makeUnsafe(1);

/**
 * Serializes Home MCP operations that launch external work (thread launches, remote dispatches)
 * against switch commits. Pure DB Home MCP mutations re-verify the fence inside their own SQLite
 * write transaction instead.
 */
export const layerBotSwitchAuthorityLock: Layer.Layer<BotSwitchAuthorityLock> = Layer.succeed(
  BotSwitchAuthorityLock,
  BotSwitchAuthorityLock.of({
    withLock: Effect.fn("BotSwitchAuthorityLock.withLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* switchAuthoritySemaphore.withPermits(1)(effect);
    }),
  }),
);

export class BotSwitchPeerError extends Schema.TaggedError<BotSwitchPeerError>()(
  "BotSwitchPeerError",
  {
    machineId: Schema.String,
    operation: Schema.String,
    reason: Schema.String,
    /**
     * A machine-readable cause the receiving handler can turn into a specific HTTP status:
     * `epoch_stale`, `coordinator_not_active`, `wrong_machine`, or `*_handler_not_configured`.
     */
    code: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    return `Bot switch peer ${this.operation} failed for machine ${this.machineId}: ${this.reason}`;
  }
}

export const isBotSwitchPeerError = Schema.is(BotSwitchPeerError);

export interface BotSwitchPeerProbeTargetInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly sourceEpoch: number;
  readonly requiredTools?: ReadonlyArray<string>;
  readonly requiredRepoPaths?: ReadonlyArray<string>;
}

export interface BotSwitchPeerTransferSnapshotInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedNewEpoch: number;
  readonly manifest: BotHomeSnapshotManifest;
  /** `sha256 -> "utf8:…" | "base64:…"`, as `BotHomeSnapshot.exportSnapshotBundle` returns it. */
  readonly blobs: Readonly<Record<string, string>>;
  readonly botProfile?: BotHomeSnapshotBotProfile;
  readonly homeChatId?: string;
  readonly openWaits?: ReadonlyArray<Record<string, unknown>>;
  /**
   * The Home authority this sender has recorded for the bot, or its own environment id when it has
   * none (a NULL record means "this machine is Home"). The receiver records this value: identity
   * proves who is calling, never who Home is.
   */
  readonly homeMachineId?: string;
}

export interface BotHomeSnapshotBotProfile {
  readonly name: string;
  readonly templateId?: string | null;
  readonly mascot?: string | null;
  readonly projectBindings?: ReadonlyArray<unknown>;
  readonly modelPreferences?: BotModelPreferences;
  readonly status?: string;
  readonly pausedAt?: string | null;
  readonly kickoffStatus?: string | null;
}

/** The immutable target chat H names for a forwarded turn. */
export interface BotSwitchExecuteTurnTarget {
  readonly chatId: string;
  readonly kind: "home" | "side" | "automation" | "external" | "group";
  readonly title?: string | null;
  readonly parentChatId?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdEpoch?: number;
  readonly generation?: number;
}

export const BOT_SWITCH_TURN_SOURCES = [
  "owner",
  "automation",
  "connector",
  "worker",
  "look_around",
  "tidy_up",
  "group",
  "system",
  "other",
] as const;
export type BotSwitchTurnSource = (typeof BOT_SWITCH_TURN_SOURCES)[number];

/** A turn's real source, for callers whose intent predates the explicit field. */
export const botSwitchTurnSourceFromCommandId = (commandId: string): BotSwitchTurnSource => {
  if (commandId.startsWith("bot-automation:")) return "automation";
  if (commandId.startsWith("bot-connector:")) return "connector";
  if (commandId.startsWith("bot-look-around:")) return "look_around";
  if (commandId.startsWith("bot-tidy-up:")) return "tidy_up";
  if (commandId.startsWith("bot-group-turn:")) return "group";
  if (commandId.startsWith("command:bot:outbox:")) return "system";
  if (commandId.startsWith("bot-worker-")) return "worker";
  return "owner";
};

export interface BotSwitchExecuteTurnInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly expectedEpoch: number;
  readonly commandId: string;
  readonly text: string;
  readonly target: BotSwitchExecuteTurnTarget;
  readonly timeoutMs?: number;
  /** The turn's session mode, applied on the executing machine before its thread is used (#7). */
  readonly sessionMode?: "look_around" | "reply_only" | null | undefined;
  /** Who started this turn: keeps automation, connector, worker and look-around out of owner voice. */
  readonly source?: BotSwitchTurnSource | null | undefined;
}

export interface BotSwitchExecuteTurnResult {
  readonly ok: true;
  readonly machineId: string;
  readonly botId: string;
  readonly botEpoch: number;
  readonly chatId: string;
  readonly threadId: string;
  readonly generation?: number;
  readonly runId: string;
  readonly replyText: string;
  readonly settlement?: string | undefined;
  /** The run's own terminal instant (ISO), or null when the executor's projection has none. */
  readonly settlementCompletedAt?: string | null | undefined;
  readonly events: ReadonlyArray<Record<string, unknown>>;
}

/** One structured Home write intent, sent to H so H validates and commits it. */
export interface BotSwitchHomeWriteIntentPushInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly path: string;
  readonly baseVersion: number;
  readonly content: string;
  readonly clientRequestId: string;
  readonly executionEpoch: number;
  readonly switchId: string;
  readonly commandId?: string;
  readonly chatId?: string;
}

export type BotSwitchHomeWriteIntentPushResult =
  | { readonly committed: true; readonly revision: number; readonly replayed: boolean }
  | {
      readonly committed: false;
      readonly reason: "version_conflict";
      readonly currentVersion: number;
      readonly currentRevision?: number;
      readonly currentContent?: string;
    }
  | {
      /** H named this write as one it will not accept; the intent is terminal. */
      readonly committed: false;
      readonly reason: "authority_rejected";
      readonly detail: string;
    }
  | {
      /**
       * H's answer is missing, truncated or names a refusal this build does not understand. The
       * write did not provably happen, so the intent stays recoverable and may be re-sent with the
       * same `clientRequestId`: `commitHomeWrite` replays by that key.
       */
      readonly committed: false;
      readonly reason: "unknown";
      readonly detail: string;
    };

export interface BotSwitchPeerVerifiedSnapshot {
  /** The target machine's own digest, recomputed from the bytes it verified and stored. */
  readonly snapshotDigest: string;
  readonly materializedDir: string;
  readonly verifiedFiles: number;
  readonly leaseExpiresAt?: number;
}

export interface BotSwitchPeerCommitSnapshotInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedEpoch: number;
  readonly snapshotDigest: string;
  /** The sender's recorded Home authority; see `BotSwitchPeerTransferSnapshotInput`. */
  readonly homeMachineId?: string;
}

export interface BotSwitchPeerCommitSnapshotResult {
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

export interface BotSwitchPeerAbortSnapshotInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedEpoch: number;
  readonly snapshotDigest?: string;
  /** The sender's recorded Home authority; see `BotSwitchPeerTransferSnapshotInput`. */
  readonly homeMachineId?: string;
}

export interface BotSwitchPeerAbortSnapshotResult {
  readonly aborted: true;
  readonly clearedCoordinator: boolean;
}

export interface BotSwitchPeerRenewSnapshotLeaseInput {
  readonly targetMachineId: string;
  readonly botId: string;
  readonly switchId: string;
  readonly expectedEpoch: number;
  readonly snapshotDigest: string;
  /** The sender's recorded Home authority; see `BotSwitchPeerTransferSnapshotInput`. */
  readonly homeMachineId?: string;
}

export interface BotSwitchPeerRenewSnapshotLeaseResult {
  readonly renewed: true;
  readonly leaseExpiresAt: number;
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

export interface BotSwitchPeerRevokeInput {
  readonly machineId: string;
  readonly botId: string;
  readonly supersededByEpoch: number;
  readonly switchId: string;
  /** The sender's recorded Home authority; see `BotSwitchPeerTransferSnapshotInput`. */
  readonly homeMachineId?: string;
}

/**
 * A real machine-to-machine link for a bot switch. H calls it on the target and, best effort, on
 * the machine that just lost the bot; every method fails with `BotSwitchPeerError` rather than
 * pretending an unreachable machine answered.
 */
export interface BotSwitchPeerTransport {
  readonly probeTarget: (
    input: BotSwitchPeerProbeTargetInput,
  ) => Effect.Effect<PreflightChecks, BotSwitchPeerError>;
  readonly transferSnapshotAndMaterialize: (
    input: BotSwitchPeerTransferSnapshotInput,
  ) => Effect.Effect<BotSwitchPeerVerifiedSnapshot, BotSwitchPeerError>;
  /** Commits a prepared target activation after verifying its lease, digest and readiness. */
  readonly commitSnapshotActivation: (
    input: BotSwitchPeerCommitSnapshotInput,
  ) => Effect.Effect<BotSwitchPeerCommitSnapshotResult, BotSwitchPeerError>;
  /** Compensation: aborts the target's prepare/activation and clears any active coordinator row. */
  readonly abortSnapshotActivation: (
    input: BotSwitchPeerAbortSnapshotInput,
  ) => Effect.Effect<BotSwitchPeerAbortSnapshotResult, BotSwitchPeerError>;
  readonly renewSnapshotLease?: (
    input: BotSwitchPeerRenewSnapshotLeaseInput,
  ) => Effect.Effect<BotSwitchPeerRenewSnapshotLeaseResult, BotSwitchPeerError>;
  /** Demotes only a non-H machine's enabled schedule rows before preparing the target. */
  readonly demoteSourceSchedules: (
    input: BotSwitchPeerSourceSchedulesInput,
  ) => Effect.Effect<BotSwitchPeerDemoteSchedulesResult, BotSwitchPeerError>;
  /** Restores the exact prior schedule rows after a compensated failure. */
  readonly restoreSourceSchedules: (
    input: BotSwitchPeerSourceSchedulesInput,
  ) => Effect.Effect<void, BotSwitchPeerError>;
  readonly revokeOldCoordinator?: (
    input: BotSwitchPeerRevokeInput,
  ) => Effect.Effect<void, BotSwitchPeerError>;
  /** Whether an address is configured for this machine; absent means every machine is routable. */
  readonly supportsMachine?: (machineId: string) => boolean;
}

export interface BotSwitchPeerTransportOptions {
  readonly resolveBaseUrl: (machineId: string) => string | undefined;
  readonly authToken?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  /** This machine's environment id, sent as the structured request's issuer; absent in protocol tests. */
  readonly issuerMachineId?: string;
}

const SNAPSHOT_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

const peerErrorMessageOf = (cause: unknown): string => {
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return String(cause);
};

const peerErrorCodeOf = (cause: unknown, depth = 0): string | undefined => {
  if (depth > 4 || typeof cause !== "object" || cause === null) return undefined;
  if ("code" in cause) {
    const code = (cause as { readonly code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  if (!("cause" in cause)) return undefined;
  const nested = (cause as { readonly cause?: unknown }).cause;
  return nested === undefined || nested === cause ? undefined : peerErrorCodeOf(nested, depth + 1);
};

const truncatePeerText = (text: string, limit = 300): string =>
  text.length <= limit ? text : `${text.slice(0, limit)}…`;

const joinPeerUrl = (baseUrl: string, path: string): string =>
  `${baseUrl.replace(/\/+$/, "")}${path}`;

const encodePeerJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeProjectBindingsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Unknown)),
);
const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const ProbeChecksPayloadSchema = Schema.Struct({
  connected: Schema.Boolean,
  modelAvailable: Schema.Boolean,
  repoMapped: Schema.Boolean,
  requiredTools: Schema.Array(Schema.String),
  availableTools: Schema.Array(Schema.String),
  authValid: Schema.Boolean,
  unresolvedHomeConflicts: Schema.Array(Schema.String),
});

const VerifiedSnapshotPayloadSchema = Schema.Struct({
  prepared: Schema.optionalKey(Schema.Boolean),
  snapshotDigest: Schema.String,
  materializedDir: Schema.String,
  verifiedFiles: Schema.Int,
  leaseExpiresAt: Schema.optionalKey(Schema.Number),
});

const CommitSnapshotPayloadSchema = Schema.Struct({
  activated: Schema.Literal(true),
  homeChatId: Schema.optionalKey(Schema.String),
  homeThreadId: Schema.optionalKey(Schema.String),
  snapshotDigest: Schema.String,
  materializedDir: Schema.String,
  verifiedFiles: Schema.Int,
  leaseExpiresAt: Schema.Number,
  ready: Schema.Boolean,
  activeSessionBindings: Schema.Int,
});

const AbortSnapshotPayloadSchema = Schema.Struct({
  aborted: Schema.Literal(true),
  clearedCoordinator: Schema.Boolean,
});

const RenewLeasePayloadSchema = Schema.Struct({
  renewed: Schema.Literal(true),
  leaseExpiresAt: Schema.Number,
});

const DemoteSchedulesPayloadSchema = Schema.Struct({
  demoted: Schema.Boolean,
});

const RestoreSchedulesPayloadSchema = Schema.Struct({
  restored: Schema.Literal(true),
});

const RevokeAckPayloadSchema = Schema.Struct({
  revoked: Schema.Boolean,
  enforcedLocally: Schema.Boolean,
});

const PeerErrorPayloadSchema = Schema.Struct({
  error: Schema.String,
});
const decodePeerErrorPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(PeerErrorPayloadSchema),
);
const decodeProbeChecks = Schema.decodeUnknownOption(
  Schema.fromJsonString(ProbeChecksPayloadSchema),
);
const decodeVerifiedSnapshot = Schema.decodeUnknownOption(
  Schema.fromJsonString(VerifiedSnapshotPayloadSchema),
);
const decodeCommitSnapshot = Schema.decodeUnknownOption(
  Schema.fromJsonString(CommitSnapshotPayloadSchema),
);
const decodeAbortSnapshot = Schema.decodeUnknownOption(
  Schema.fromJsonString(AbortSnapshotPayloadSchema),
);
const decodeRenewLease = Schema.decodeUnknownOption(Schema.fromJsonString(RenewLeasePayloadSchema));
const decodeDemoteSchedules = Schema.decodeUnknownOption(
  Schema.fromJsonString(DemoteSchedulesPayloadSchema),
);
const decodeRestoreSchedules = Schema.decodeUnknownOption(
  Schema.fromJsonString(RestoreSchedulesPayloadSchema),
);
const decodeRevokeAck = Schema.decodeUnknownOption(Schema.fromJsonString(RevokeAckPayloadSchema));

const ExecuteTurnPayloadSchema = Schema.Struct({
  ok: Schema.Literal(true),
  machineId: Schema.String,
  botId: Schema.String,
  botEpoch: Schema.Int,
  chatId: Schema.String,
  threadId: Schema.String,
  generation: Schema.optionalKey(Schema.Int),
  runId: Schema.String,
  replyText: Schema.String,
  settlement: Schema.optionalKey(Schema.String),
  settlementCompletedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  events: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
});

const HomeWriteIntentPayloadSchema = Schema.Struct({
  committed: Schema.Boolean,
  revision: Schema.optionalKey(Schema.Int),
  replayed: Schema.optionalKey(Schema.Boolean),
  reason: Schema.optionalKey(Schema.String),
  currentVersion: Schema.optionalKey(Schema.Int),
  currentRevision: Schema.optionalKey(Schema.Int),
  currentContent: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
});

const PeerResolvedModelSelectionPayloadSchema = Schema.Struct({
  modelSelection: Schema.optionalKey(ModelSelection),
  source: Schema.Literals([
    "explicit",
    "explicit_default",
    "bot_preference",
    "legacy",
    "environment",
  ]),
  inherited: Schema.Boolean,
});

const ConfirmCoordinatorPayloadSchema = Schema.Struct({
  confirmed: Schema.Literal(true),
  activeMachineId: Schema.String,
  activeEpoch: Schema.Int,
  activeSwitchId: Schema.NullOr(Schema.String),
  leaseExpiresAt: Schema.Number,
  resolvedModelSelection: Schema.optionalKey(PeerResolvedModelSelectionPayloadSchema),
});

const decodeExecuteTurnResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(ExecuteTurnPayloadSchema),
);
const decodeHomeWriteIntent = Schema.decodeUnknownOption(
  Schema.fromJsonString(HomeWriteIntentPayloadSchema),
);
const decodeConfirmCoordinator = Schema.decodeUnknownOption(
  Schema.fromJsonString(ConfirmCoordinatorPayloadSchema),
);

const RunStatusPayloadSchema = Schema.Struct({
  state: Schema.String,
  threadId: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  runs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        status: Schema.String,
        userMessageId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        completedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
        requestedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
        startedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
        restartContinuationOfRunId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        usageLimitContinuationOfRunId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        manualContinuationOfRunId: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  messages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        role: Schema.String,
        runId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        text: Schema.optionalKey(Schema.NullOr(Schema.String)),
        streaming: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
});

const InterruptRunPayloadSchema = Schema.Struct({
  state: Schema.String,
  threadId: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
});

const decodeRunStatus = Schema.decodeUnknownOption(Schema.fromJsonString(RunStatusPayloadSchema));
const decodeInterruptRun = Schema.decodeUnknownOption(
  Schema.fromJsonString(InterruptRunPayloadSchema),
);

const BotSwitchProbePath = "/bot-switch/probe";
const BotSwitchTransferPath = "/bot-switch/transfer-snapshot";
const BotSwitchCommitPath = "/bot-switch/commit-activation";
const BotSwitchAbortPath = "/bot-switch/abort-activation";
const BotSwitchRenewLeasePath = "/bot-switch/renew-lease";
const BotSwitchDemoteSchedulesPath = "/bot-switch/demote-schedules";
const BotSwitchRestoreSchedulesPath = "/bot-switch/restore-schedules";
const BotSwitchRevokePath = "/bot-switch/revoke";
const BotSwitchExecuteTurnPath = "/bot-switch/execute-turn";
const BotSwitchHomeWritePath = "/bot-switch/home-write";
const BotSwitchConfirmPath = "/bot-switch/confirm-coordinator";
const BotSwitchRunStatusPath = "/bot-switch/run-status";
const BotSwitchInterruptRunPath = "/bot-switch/interrupt-run";

const PEER_RESPONSE_TOO_LARGE = Symbol("peer_response_too_large");
interface PeerResponseTooLarge {
  readonly [PEER_RESPONSE_TOO_LARGE]: number;
}
const peerResponseTooLarge = (limit: number): PeerResponseTooLarge => ({
  [PEER_RESPONSE_TOO_LARGE]: limit,
});
const isPeerResponseTooLarge = (cause: unknown): cause is PeerResponseTooLarge =>
  typeof cause === "object" && cause !== null && PEER_RESPONSE_TOO_LARGE in cause;

/** Reads a peer response under the inbound body cap. */
const readBoundedPeerResponse = (input: {
  readonly response: Response;
  readonly machineId: string;
  readonly operation: string;
}): Effect.Effect<string, BotSwitchPeerError> =>
  Effect.tryPromise({
    try: async () => {
      const { response } = input;
      const declared = response.headers.get("content-length");
      if (declared !== null) {
        const declaredBytes = Number(declared);
        if (Number.isFinite(declaredBytes) && declaredBytes > BOT_SWITCH_PEER_MAX_BODY_BYTES) {
          await response.body?.cancel().catch(() => undefined);
          throw peerResponseTooLarge(BOT_SWITCH_PEER_MAX_BODY_BYTES);
        }
      }
      if (response.body === null) return "";
      const reader = response.body.getReader();
      const chunks: Array<Uint8Array> = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > BOT_SWITCH_PEER_MAX_BODY_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw peerResponseTooLarge(BOT_SWITCH_PEER_MAX_BODY_BYTES);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder().decode(bytes);
    },
    catch: (cause) =>
      new BotSwitchPeerError({
        machineId: input.machineId,
        operation: input.operation,
        reason: isPeerResponseTooLarge(cause)
          ? `Response could not be read: Target answered with more than ${cause[PEER_RESPONSE_TOO_LARGE]} bytes.`
          : `Response could not be read: ${truncatePeerText(peerErrorMessageOf(cause))}`,
      }),
  });

/** One POST with a bearer token, a timeout and a typed body; every failure is a peer error. */
const postPeerJson = Effect.fnUntraced(function* <A>(input: {
  readonly url: string;
  readonly token?: string;
  readonly machineId: string;
  readonly operation: string;
  readonly payload: unknown;
  readonly decode: (text: string) => Option.Option<A>;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs?: number;
}) {
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      input.fetchImpl(input.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(input.token === undefined ? {} : { authorization: `Bearer ${input.token}` }),
        },
        body: encodePeerJson(input.payload),
        // Never let a peer redirect carry the body and bearer token to another host.
        redirect: "manual",
        signal:
          input.timeoutMs === undefined
            ? signal
            : AbortSignal.any([signal, AbortSignal.timeout(input.timeoutMs)]),
      }),
    catch: (cause) => {
      const code = peerErrorCodeOf(cause);
      return new BotSwitchPeerError({
        machineId: input.machineId,
        operation: input.operation,
        reason: `Request failed: ${truncatePeerText(peerErrorMessageOf(cause))}`,
        ...(code === undefined ? {} : { code }),
      });
    },
  });
  const text = yield* readBoundedPeerResponse({
    response,
    machineId: input.machineId,
    operation: input.operation,
  });
  if (response.status >= 300 && response.status < 400) {
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: `Target answered with a redirect HTTP ${response.status}; peer requests never follow redirects.`,
    });
  }
  if (!response.ok) {
    const errorCode = decodePeerErrorPayload(text);
    if (
      Option.isSome(errorCode) &&
      (errorCode.value.error === "grant_required" ||
        errorCode.value.error === "grant_invalid" ||
        errorCode.value.error === "grant_missing")
    ) {
      return yield* new BotSwitchPeerError({
        machineId: input.machineId,
        operation: input.operation,
        reason: `Target answered HTTP ${response.status}: ${truncatePeerText(text)}. That machine runs an older Chaos that still requires signed bot-switch grants; update both machines to the same version.`,
        code: "protocol_version_mismatch",
      });
    }
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: `Target answered HTTP ${response.status}: ${truncatePeerText(text)}`,
      ...(Option.isSome(errorCode) ? { code: errorCode.value.error } : {}),
    });
  }
  const decoded = input.decode(text);
  if (Option.isNone(decoded)) {
    return yield* new BotSwitchPeerError({
      machineId: input.machineId,
      operation: input.operation,
      reason: "Target answered with a malformed body.",
    });
  }
  return decoded.value;
});

/**
 * Asks the machine that owns the bot to run one turn. The caller keeps the reply and its events;
 * the receiver refuses with `409` when it is no longer the active coordinator at that epoch.
 */
export const executeRemoteBotTurn = (
  target: {
    readonly url: string;
    readonly token?: string;
    readonly fetchImpl?: typeof fetch;
    readonly request?: BotSwitchRequest.BotSwitchRequest;
  },
  input: BotSwitchExecuteTurnInput,
): Effect.Effect<BotSwitchExecuteTurnResult, BotSwitchPeerError> =>
  postPeerJson({
    url: joinPeerUrl(target.url, BotSwitchExecuteTurnPath),
    ...(target.token === undefined ? {} : { token: target.token }),
    machineId: input.targetMachineId,
    operation: "executeRemoteBotTurn",
    payload: {
      targetMachineId: input.targetMachineId,
      botId: input.botId,
      expectedEpoch: input.expectedEpoch,
      commandId: input.commandId,
      text: input.text,
      target: input.target,
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      ...(input.sessionMode === undefined ? {} : { sessionMode: input.sessionMode }),
      ...(input.source === undefined ? {} : { source: input.source }),
      ...(target.request === undefined ? {} : { request: target.request }),
    },
    decode: decodeExecuteTurnResult,
    fetchImpl: target.fetchImpl ?? fetch,
    // H must outwait the executor's whole turn: the run limit plus its interrupt settlement and
    // reply flush, never just the run limit (a forwarded tidy-up uses all 10 minutes of it).
    timeoutMs: BotTurnRunner.botTurnTransportTimeoutMs(input.timeoutMs),
  });

/**
 * Pulls one business execution's native projection from the machine that ran it (spec §18.1). H
 * never accepts a pushed result; it asks, so the answer is the executor's own current state.
 * An unreachable or unreadable executor is reported as such, never as a failed run.
 */
export const readRemoteRunStatus = (
  target: {
    readonly url: string;
    readonly token?: string;
    readonly fetchImpl?: typeof fetch;
    /** Required: the receiver only answers a run-scoped request it can verify. */
    readonly request: BotSwitchRequest.BotSwitchRequest;
  },
  input: BotSwitchPeerRunStatusInput,
): Effect.Effect<BotSwitchPeerRunStatusOutput, BotSwitchPeerError> =>
  postPeerJson({
    url: joinPeerUrl(target.url, BotSwitchRunStatusPath),
    ...(target.token === undefined ? {} : { token: target.token }),
    machineId: input.botId,
    operation: "readRemoteRunStatus",
    payload: {
      // Read straight off the envelope: the receiving side compares the body to the envelope
      // field by field, so a body built from anything else could never match its own request.
      targetMachineId: target.request.targetMachineId,
      botId: input.botId,
      commandId: input.commandId,
      threadId: input.threadId ?? null,
      expectedEpoch: target.request.epoch,
      switchId: target.request.switchId,
      runId: input.runId ?? null,
      userMessageId: input.userMessageId ?? null,
      request: target.request,
    },
    decode: (text) => {
      const decoded = decodeRunStatus(text);
      if (Option.isNone(decoded)) return Option.none();
      const value = decoded.value;
      if (value.state === "readable") {
        return Option.some({
          state: "readable" as const,
          threadId: value.threadId ?? input.threadId ?? "",
          runs: (value.runs ?? []).map((run) => ({
            id: run.id,
            status: run.status,
            userMessageId: run.userMessageId ?? null,
            completedAt: run.completedAt ?? null,
            requestedAt: run.requestedAt ?? null,
            startedAt: run.startedAt ?? null,
            restartContinuationOfRunId: run.restartContinuationOfRunId ?? null,
            usageLimitContinuationOfRunId: run.usageLimitContinuationOfRunId ?? null,
            manualContinuationOfRunId: run.manualContinuationOfRunId ?? null,
          })),
          messages: (value.messages ?? []).map((message) => ({
            id: message.id,
            role: message.role,
            runId: message.runId ?? null,
            text: message.text ?? null,
            streaming: message.streaming,
          })),
        } satisfies BotSwitchPeerRunStatusOutput);
      }
      if (value.state === "not_here") {
        return Option.some({
          state: "not_here" as const,
          reason: value.reason ?? "The run is not on this machine.",
        });
      }
      if (value.state === "not_executed") {
        return Option.some({
          state: "not_executed" as const,
          reason: value.reason ?? "The executor never accepted this command.",
        });
      }
      return Option.some({
        state: "unreadable" as const,
        reason: value.reason ?? "The executor could not read the run.",
      });
    },
    fetchImpl: target.fetchImpl ?? fetch,
    timeoutMs: 30_000,
  });

/**
 * H's one interrupt request for a run it no longer waits for (spec §18.1). The command id is
 * stable for the run, so a retry never interrupts twice.
 */
export const interruptRemoteRun = (
  target: {
    readonly url: string;
    readonly token?: string;
    readonly fetchImpl?: typeof fetch;
    /** Required: the receiver only acts on a run-scoped request it can verify. */
    readonly request: BotSwitchRequest.BotSwitchRequest;
  },
  input: BotSwitchPeerInterruptRunInput,
): Effect.Effect<BotSwitchPeerInterruptRunOutput, BotSwitchPeerError> =>
  postPeerJson({
    url: joinPeerUrl(target.url, BotSwitchInterruptRunPath),
    ...(target.token === undefined ? {} : { token: target.token }),
    machineId: input.botId,
    operation: "interruptRemoteRun",
    payload: {
      // Same rule as the pull: the body's target fields come from the envelope it carries.
      targetMachineId: target.request.targetMachineId,
      botId: input.botId,
      commandId: input.commandId,
      runId: input.runId,
      threadId: input.threadId,
      expectedEpoch: target.request.epoch,
      switchId: target.request.switchId,
      reason: input.reason,
      request: target.request,
    },
    decode: (text) => {
      const decoded = decodeInterruptRun(text);
      if (Option.isNone(decoded)) return Option.none();
      const value = decoded.value;
      if (value.state === "interrupted") {
        return Option.some({
          state: "interrupted" as const,
          threadId: value.threadId ?? input.threadId,
        });
      }
      if (value.state === "already_terminal") {
        return Option.some({
          state: "already_terminal" as const,
          threadId: value.threadId ?? input.threadId,
          status: value.status ?? "completed",
        });
      }
      return Option.some({
        state: "unreadable" as const,
        reason: value.reason ?? "The executor could not read the run.",
      });
    },
    fetchImpl: target.fetchImpl ?? fetch,
    timeoutMs: 30_000,
  });

/**
 * Sends one structured Home write intent to H. The write is not applied anywhere else: H answers
 * committed with its new revision, or refuses with a version conflict or an explicit authority
 * rejection. Any other answer, including an unreadable body, does NOT terminalize the intent — the
 * caller keeps it recoverable and re-sends the same `clientRequestId`, which H replays by key.
 */
export const pushHomeWriteIntent = (
  target: {
    readonly url: string;
    readonly token?: string;
    readonly fetchImpl?: typeof fetch;
    readonly request?: BotSwitchRequest.BotSwitchRequest;
  },
  input: BotSwitchHomeWriteIntentPushInput,
): Effect.Effect<BotSwitchHomeWriteIntentPushResult, BotSwitchPeerError> =>
  postPeerJson({
    url: joinPeerUrl(target.url, BotSwitchHomeWritePath),
    ...(target.token === undefined ? {} : { token: target.token }),
    machineId: input.targetMachineId,
    operation: "pushHomeWriteIntent",
    payload: {
      targetMachineId: input.targetMachineId,
      botId: input.botId,
      path: input.path,
      baseVersion: input.baseVersion,
      content: input.content,
      clientRequestId: input.clientRequestId,
      executionEpoch: input.executionEpoch,
      switchId: input.switchId,
      ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
      ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
      ...(target.request === undefined ? {} : { request: target.request }),
    },
    decode: (text) => {
      const decoded = decodeHomeWriteIntent(text);
      if (Option.isNone(decoded)) return Option.none();
      const value = decoded.value;
      if (value.committed) {
        if (typeof value.revision !== "number") return Option.none();
        return Option.some({
          committed: true,
          revision: value.revision,
          replayed: value.replayed === true,
        } satisfies BotSwitchHomeWriteIntentPushResult);
      }
      if (value.reason === "version_conflict") {
        if (typeof value.currentVersion !== "number") return Option.none();
        return Option.some({
          committed: false,
          reason: "version_conflict",
          currentVersion: value.currentVersion,
          ...(typeof value.currentRevision === "number"
            ? { currentRevision: value.currentRevision }
            : {}),
          ...(typeof value.currentContent === "string"
            ? { currentContent: value.currentContent }
            : {}),
        } satisfies BotSwitchHomeWriteIntentPushResult);
      }
      return Option.some({
        committed: false,
        reason: value.reason === "authority_rejected" ? "authority_rejected" : "unknown",
        detail:
          value.detail ?? value.reason ?? "Home answered without naming a commit or a refusal",
      } satisfies BotSwitchHomeWriteIntentPushResult);
    },
    fetchImpl: target.fetchImpl ?? fetch,
  });

export interface CoordinatorConfirmationRequest {
  readonly homeMachineId: string;
  readonly botId: string;
  readonly expectedEpoch: number;
  readonly switchId: string;
  /** Asking for a chat makes Home resolve the live effective Bot model selection too. */
  readonly chatId?: string | undefined;
}

/**
 * The source-side self-fence: before the first execution after boot and whenever its cached lease
 * expires, the active machine asks H whether it is still the active coordinator at this exact
 * epoch and switch. Any failure to get a fresh lease is a refusal to execute.
 */
export const makeCoordinatorConfirmation = (input: {
  readonly cache: Map<string, number>;
  readonly localMachineId: string;
  readonly peerLinks?: PeerLinks.PeerLinks["Service"];
}) => {
  const confirm = Effect.fn("BotCoordinatorSwitch.confirmCoordinator")(function* (
    request: CoordinatorConfirmationRequest,
  ) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const cacheKey = [
      input.localMachineId,
      request.homeMachineId,
      request.botId,
      request.expectedEpoch,
      request.switchId,
    ].join("\0");
    const liveModelSelection = request.chatId !== undefined;
    const cached = input.cache.get(cacheKey);
    if (!liveModelSelection && cached !== undefined && cached > nowMs) {
      return { leaseExpiresAt: cached };
    }
    const fail = (reason: string, code = "coordinator_unconfirmed") =>
      new BotSwitchPeerError({
        machineId: request.homeMachineId,
        operation: "confirmCoordinator",
        reason,
        code,
      });
    const peerLinks = input.peerLinks;
    if (peerLinks === undefined) {
      return yield* fail("no peer link service is available to confirm the coordinator lease");
    }
    const peer = yield* peerLinks
      .resolve(EnvironmentId.make(request.homeMachineId))
      .pipe(
        Effect.mapError((cause) =>
          fail(`no usable peer link to ${request.homeMachineId}: ${peerErrorMessageOf(cause)}`),
        ),
      );
    const answer = yield* postPeerJson({
      url: joinPeerUrl(peer.url, BotSwitchConfirmPath),
      ...(peer.token === undefined ? {} : { token: peer.token }),
      machineId: request.homeMachineId,
      operation: "confirmCoordinator",
      payload: {
        targetMachineId: request.homeMachineId,
        botId: request.botId,
        switchId: request.switchId,
        expectedEpoch: request.expectedEpoch,
        ...(request.chatId === undefined ? {} : { chatId: request.chatId }),
      },
      decode: decodeConfirmCoordinator,
      fetchImpl: peer.fetchImpl ?? fetch,
      timeoutMs: 10_000,
    }).pipe(
      Effect.mapError((error) => {
        const code = error.reason.includes("HTTP 409")
          ? error.reason.includes("bot_not_active")
            ? "bot_not_active"
            : "coordinator_not_active"
          : "coordinator_unconfirmed";
        return new BotSwitchPeerError({
          machineId: request.homeMachineId,
          operation: "confirmCoordinator",
          reason: error.reason,
          code,
        });
      }),
    );
    const confirmedAt = DateTime.toEpochMillis(yield* DateTime.now);
    if (answer.leaseExpiresAt <= confirmedAt) {
      return yield* fail(
        "home answered with an already expired coordinator lease",
        "lease_expired",
      );
    }
    input.cache.set(cacheKey, answer.leaseExpiresAt);
    if (input.cache.size > 256) {
      for (const [key, expiresAt] of input.cache) {
        if (expiresAt <= confirmedAt) input.cache.delete(key);
      }
    }
    return {
      leaseExpiresAt: answer.leaseExpiresAt,
      ...(answer.resolvedModelSelection === undefined
        ? {}
        : { resolvedModelSelection: answer.resolvedModelSelection }),
    };
  });
  return confirm;
};

/**
 * The sender half of the cross-machine protocol over Node `fetch`, so H can switch a bot between
 * two processes (or two hosts) without sharing a filesystem. A missing address, non-2xx answer,
 * timeout or malformed body is a typed failure; the caller decides whether to roll back.
 */
export const createHttpBotSwitchPeerTransport = (
  options: BotSwitchPeerTransportOptions,
): BotSwitchPeerTransport => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : undefined;
  /**
   * The Home authority to put in a switch request's payload. A NULL recorded authority means this
   * machine is Home, so its own issuer id is what travels; without an issuer (protocol tests) the
   * field is omitted and a receiver falls back to the authenticated session identity.
   */
  const homeMachineIdFor = (input: { readonly homeMachineId?: string }): string | undefined =>
    input.homeMachineId ?? options.issuerMachineId;
  const requestFor = (fields: {
    readonly purpose: BotSwitchRequest.BotSwitchRequestPurpose;
    readonly targetMachineId: string;
    readonly botId: string;
    readonly epoch: number;
    readonly switchId: string;
    readonly commandId?: string;
    readonly textSha256?: string;
  }): Effect.Effect<BotSwitchRequest.BotSwitchRequest | undefined> => {
    const issuerMachineId = options.issuerMachineId;
    if (issuerMachineId === undefined) {
      return Effect.undefined;
    }
    return Effect.gen(function* () {
      const now = yield* DateTime.now;
      return BotSwitchRequest.makeBotSwitchRequest({
        purpose: fields.purpose,
        issuer: issuerMachineId,
        targetMachineId: fields.targetMachineId,
        botId: fields.botId,
        epoch: fields.epoch,
        switchId: fields.switchId,
        expiresAt: DateTime.toEpochMillis(now) + 5 * 60 * 1000,
        ...(fields.commandId === undefined ? {} : { commandId: fields.commandId }),
        ...(fields.textSha256 === undefined ? {} : { textSha256: fields.textSha256 }),
      });
    });
  };
  const post = Effect.fnUntraced(function* <A>(input: {
    readonly machineId: string;
    readonly operation: string;
    readonly path: string;
    readonly payload: unknown;
    readonly decode: (text: string) => Option.Option<A>;
  }) {
    const baseUrl = options.resolveBaseUrl(input.machineId);
    if (baseUrl === undefined) {
      return yield* new BotSwitchPeerError({
        machineId: input.machineId,
        operation: input.operation,
        reason: "No address is configured for this machine.",
      });
    }
    return yield* postPeerJson({
      url: joinPeerUrl(baseUrl, input.path),
      ...(options.authToken === undefined ? {} : { token: options.authToken }),
      machineId: input.machineId,
      operation: input.operation,
      payload: input.payload,
      decode: input.decode,
      fetchImpl,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  });

  return {
    supportsMachine: (machineId: string) => options.resolveBaseUrl(machineId) !== undefined,
    probeTarget: Effect.fn("BotSwitchPeerTransport.probeTarget")((input) =>
      post({
        machineId: input.targetMachineId,
        operation: "probeTarget",
        path: BotSwitchProbePath,
        payload: {
          targetMachineId: input.targetMachineId,
          botId: input.botId,
          sourceEpoch: input.sourceEpoch,
          requiredTools: input.requiredTools ?? [],
          requiredRepoPaths: input.requiredRepoPaths ?? [],
        },
        decode: decodeProbeChecks,
      }),
    ),
    transferSnapshotAndMaterialize: Effect.fn(
      "BotSwitchPeerTransport.transferSnapshotAndMaterialize",
    )((input) =>
      Effect.gen(function* () {
        const homeMachineId = homeMachineIdFor(input);
        const request = yield* requestFor({
          purpose: "transfer-snapshot",
          targetMachineId: input.targetMachineId,
          botId: input.botId,
          epoch: input.expectedNewEpoch,
          switchId: input.switchId,
        });
        return yield* post({
          machineId: input.targetMachineId,
          operation: "transferSnapshotAndMaterialize",
          path: BotSwitchTransferPath,
          payload: {
            targetMachineId: input.targetMachineId,
            botId: input.botId,
            switchId: input.switchId,
            expectedNewEpoch: input.expectedNewEpoch,
            manifest: input.manifest,
            blobs: input.blobs,
            ...(input.botProfile === undefined ? {} : { botProfile: input.botProfile }),
            ...(input.homeChatId === undefined ? {} : { homeChatId: input.homeChatId }),
            ...(input.openWaits === undefined ? {} : { openWaits: input.openWaits }),
            ...(homeMachineId === undefined ? {} : { homeMachineId }),
            ...(request === undefined ? {} : { request }),
          },
          decode: decodeVerifiedSnapshot,
        });
      }),
    ),
    commitSnapshotActivation: Effect.fn("BotSwitchPeerTransport.commitSnapshotActivation")(
      (input) =>
        Effect.gen(function* () {
          const committed = yield* post({
            machineId: input.targetMachineId,
            operation: "commitSnapshotActivation",
            path: BotSwitchCommitPath,
            payload: {
              targetMachineId: input.targetMachineId,
              botId: input.botId,
              switchId: input.switchId,
              expectedEpoch: input.expectedEpoch,
              snapshotDigest: input.snapshotDigest,
              ...(homeMachineIdFor(input) === undefined
                ? {}
                : { homeMachineId: homeMachineIdFor(input) }),
            },
            decode: decodeCommitSnapshot,
          });
          if (
            committed.ready !== true ||
            committed.activeSessionBindings < 1 ||
            committed.snapshotDigest !== input.snapshotDigest
          ) {
            return yield* new BotSwitchPeerError({
              machineId: input.targetMachineId,
              operation: "commitSnapshotActivation",
              reason: `Target answered committed=${String(committed.activated)} ready=${String(committed.ready)} activeSessionBindings=${committed.activeSessionBindings} digest=${committed.snapshotDigest}`,
              code: "target_not_ready",
            });
          }
          return committed;
        }),
    ),
    abortSnapshotActivation: Effect.fn("BotSwitchPeerTransport.abortSnapshotActivation")((input) =>
      post({
        machineId: input.targetMachineId,
        operation: "abortSnapshotActivation",
        path: BotSwitchAbortPath,
        payload: {
          targetMachineId: input.targetMachineId,
          botId: input.botId,
          switchId: input.switchId,
          expectedNewEpoch: input.expectedEpoch,
          ...(input.snapshotDigest === undefined ? {} : { snapshotDigest: input.snapshotDigest }),
          ...(homeMachineIdFor(input) === undefined
            ? {}
            : { homeMachineId: homeMachineIdFor(input) }),
        },
        decode: decodeAbortSnapshot,
      }),
    ),
    renewSnapshotLease: Effect.fn("BotSwitchPeerTransport.renewSnapshotLease")((input) =>
      post({
        machineId: input.targetMachineId,
        operation: "renewSnapshotLease",
        path: BotSwitchRenewLeasePath,
        payload: {
          targetMachineId: input.targetMachineId,
          botId: input.botId,
          switchId: input.switchId,
          expectedNewEpoch: input.expectedEpoch,
          snapshotDigest: input.snapshotDigest,
          ...(homeMachineIdFor(input) === undefined
            ? {}
            : { homeMachineId: homeMachineIdFor(input) }),
        },
        decode: decodeRenewLease,
      }),
    ),
    demoteSourceSchedules: Effect.fn("BotSwitchPeerTransport.demoteSourceSchedules")((input) =>
      post({
        machineId: input.machineId,
        operation: "demoteSourceSchedules",
        path: BotSwitchDemoteSchedulesPath,
        payload: {
          machineId: input.machineId,
          botId: input.botId,
          switchId: input.switchId,
          expectedEpoch: input.expectedEpoch,
        },
        decode: decodeDemoteSchedules,
      }),
    ),
    restoreSourceSchedules: Effect.fn("BotSwitchPeerTransport.restoreSourceSchedules")((input) =>
      post({
        machineId: input.machineId,
        operation: "restoreSourceSchedules",
        path: BotSwitchRestoreSchedulesPath,
        payload: {
          machineId: input.machineId,
          botId: input.botId,
          switchId: input.switchId,
          expectedEpoch: input.expectedEpoch,
        },
        decode: decodeRestoreSchedules,
      }).pipe(Effect.asVoid),
    ),
    revokeOldCoordinator: Effect.fn("BotSwitchPeerTransport.revokeOldCoordinator")((input) =>
      Effect.gen(function* () {
        const request = yield* requestFor({
          purpose: "revoke",
          targetMachineId: input.machineId,
          botId: input.botId,
          epoch: input.supersededByEpoch,
          switchId: input.switchId,
        });
        const ack = yield* post({
          machineId: input.machineId,
          operation: "revokeOldCoordinator",
          path: BotSwitchRevokePath,
          payload: {
            machineId: input.machineId,
            botId: input.botId,
            supersededByEpoch: input.supersededByEpoch,
            switchId: input.switchId,
            ...(homeMachineIdFor(input) === undefined
              ? {}
              : { homeMachineId: homeMachineIdFor(input) }),
            ...(request === undefined ? {} : { request }),
          },
          decode: decodeRevokeAck,
        });
        return yield* ack.revoked && ack.enforcedLocally
          ? Effect.void
          : Effect.fail(
              new BotSwitchPeerError({
                machineId: input.machineId,
                operation: "revokeOldCoordinator",
                reason: "Source answered without confirming local revocation enforcement.",
              }),
            );
      }),
    ),
  };
};

export interface UnresolvedActionSummary {
  readonly actionId: string;
  readonly botId: string;
  readonly source: "inflight" | "outbox";
  readonly machineId: string;
  readonly epoch: number;
  readonly description: string;
  readonly status: string;
  readonly outcome?: string;
  readonly commandId: string | null;
  readonly commandType?: string;
  readonly recordedAt: string;
}

export interface SourceBoundWorkerSummary {
  readonly workerId: string;
  readonly botId: string;
  readonly workerEnvironmentId: string;
  readonly workerThreadId: string | null;
  readonly title: string | null;
  readonly status: string;
  readonly runStatus?: string;
  readonly controlState?: string;
  readonly itemId?: string | null;
  readonly updatedAt: string;
}

export type SwitchSourceReachability = "reachable" | "unreachable" | "unknown";

export interface PreflightReport {
  readonly ok: true;
  readonly botId: string;
  readonly targetMachineId: string;
  readonly requiredTools: ReadonlyArray<string>;
  readonly checkedAt: string;
  readonly sourceReachability: SwitchSourceReachability;
  readonly homeReachable: boolean;
  readonly lastConfirmedAt: string | null;
  readonly unresolvedActions: ReadonlyArray<UnresolvedActionSummary>;
  readonly sourceBoundWorkers: ReadonlyArray<SourceBoundWorkerSummary>;
}

export interface InitiateSwitchPreflight {
  readonly ok: boolean;
  readonly failures?: ReadonlyArray<string>;
}

export interface InitiateSwitchOptions {
  readonly switchId: string;
  readonly expectedEpoch: number;
  readonly sourceOffline: boolean;
  readonly preflight?: InitiateSwitchPreflight;
}

export interface RegisterCoordinatorOptions {
  readonly initialEpoch?: number;
}

export interface ReconfirmCoordinatorInput {
  readonly botId: string;
  readonly machineId: string;
  readonly expectedEpoch?: number;
}

export interface MoveBotInput {
  readonly botId: string;
  readonly targetMachineId: string;
  readonly switchId: string;
  /** Defaults to the coordinator's current epoch. */
  readonly expectedEpoch?: number;
  /** Manual takeover while the source machine is gone; the switch records its unknown actions. */
  readonly sourceOffline?: boolean;
  /** The caller's live view of the source machine; offline takeover re-checks it at commit time. */
  readonly sourceReachability?: SwitchSourceReachability;
  /** Confirms Home reachability when this move is relayed by a non-Home machine. */
  readonly homeReachable?: boolean;
  /** Same key + same request replays the stored result; same key + different request conflicts. */
  readonly clientRequestId?: string;
  readonly callerNamespace?: string;
  readonly requiredTools?: ReadonlyArray<string>;
  readonly requiredRepoPaths?: ReadonlyArray<string>;
  /** Defaults to the transport the service was built with. */
  readonly peerTransport?: BotSwitchPeerTransport;
  /** The authoritative Bot Home; required because the move exports and transfers its snapshot. */
  readonly homeSnapshot?: BotHomeSnapshotShape;
}

export const MoveBotResultSchema = Schema.Struct({
  replayed: Schema.Boolean,
  botId: Schema.String,
  switchId: Schema.String,
  fromMachineId: Schema.String,
  toMachineId: Schema.String,
  expectedEpoch: Schema.Int,
  newEpoch: Schema.Int,
  snapshotDigest: Schema.String,
  materializedDir: Schema.String,
  verifiedFiles: Schema.Int,
  revokedSource: Schema.Boolean,
  homeChatId: Schema.optional(Schema.String),
  homeThreadId: Schema.optional(Schema.String),
  state: Schema.Struct({
    botId: Schema.String,
    activeMachineId: Schema.String,
    activeEpoch: Schema.Int,
    status: CoordinatorStatusSchema,
    pendingSwitchId: Schema.NullOr(Schema.String),
    updatedAt: Schema.String,
  }),
  preflight: Schema.Struct({
    ok: Schema.Boolean,
    botId: Schema.String,
    targetMachineId: Schema.String,
    requiredTools: Schema.Array(Schema.String),
    checkedAt: Schema.String,
    sourceReachability: Schema.optionalKey(
      Schema.Literals(["reachable", "unreachable", "unknown"]),
    ),
    homeReachable: Schema.optionalKey(Schema.Boolean),
    lastConfirmedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    unresolvedActions: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    sourceBoundWorkers: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
});
export type MoveBotResult = typeof MoveBotResultSchema.Type;

const MOVE_BOT_OPERATION = "bots.switch.move";

const encodeMoveBotResult = Schema.encodeSync(Schema.fromJsonString(MoveBotResultSchema));
const decodeMoveBotResult = Schema.decodeUnknownOption(Schema.fromJsonString(MoveBotResultSchema));

export type BotCoordinatorError =
  | BotEpochStaleError
  | BotCoordinatorNotFoundError
  | BotSwitchNotFoundError
  | BotSwitchConflictError
  | BotSwitchIllegalStateError
  | BotPreflightFailedError
  | BotApprovalNotFoundError
  | BotApprovalConflictError
  | BotDispatchNotFoundError
  | BotDispatchConflictError
  | BotInflightActionConflictError;

export const initBotCoordinatorSchema: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient> =
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    CREATE TABLE IF NOT EXISTS bot_coordinator_state (
      bot_id TEXT PRIMARY KEY,
      active_machine_id TEXT NOT NULL,
      active_epoch INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'paused_switching', 'recovering')),
      pending_switch_id TEXT,
      updated_at TEXT NOT NULL
    )
  `;
    yield* sql`
    CREATE TABLE IF NOT EXISTS bot_switch_log (
      switch_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      from_machine_id TEXT NOT NULL,
      to_machine_id TEXT NOT NULL,
      expected_epoch INTEGER NOT NULL,
      new_epoch INTEGER,
      source_offline INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('initiated', 'committed', 'ready', 'failed')),
      in_flight_json TEXT NOT NULL,
      snapshot_digest TEXT,
      preflight_verified_at TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
    const switchColumns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${"bot_switch_log"})
    `;
    if (!switchColumns.some((column) => column.name === "preflight_verified_at")) {
      yield* sql`
        ALTER TABLE bot_switch_log
        ADD COLUMN preflight_verified_at TEXT
      `;
    }
    if (!switchColumns.some((column) => column.name === "result_json")) {
      yield* sql`
        ALTER TABLE bot_switch_log
        ADD COLUMN result_json TEXT
      `;
    }
    const stateColumns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${"bot_coordinator_state"})
    `;
    if (!stateColumns.some((column) => column.name === "home_snapshot_version")) {
      yield* sql`
        ALTER TABLE bot_coordinator_state
        ADD COLUMN home_snapshot_version INTEGER
      `;
    }
    if (!stateColumns.some((column) => column.name === "active_switch_id")) {
      yield* sql`
        ALTER TABLE bot_coordinator_state
        ADD COLUMN active_switch_id TEXT
      `;
    }
    if (!stateColumns.some((column) => column.name === "home_machine_id")) {
      yield* sql`
        ALTER TABLE bot_coordinator_state
        ADD COLUMN home_machine_id TEXT
      `;
    }
    yield* sql`
    CREATE TABLE IF NOT EXISTS bot_switch_preflights (
      bot_id TEXT NOT NULL,
      source_epoch INTEGER NOT NULL,
      target_machine_id TEXT NOT NULL,
      ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
      verified_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      reasons_json TEXT NOT NULL,
      checks_json TEXT NOT NULL,
      snapshot_digest TEXT,
      PRIMARY KEY (bot_id, source_epoch, target_machine_id)
    )
  `;
    yield* sql`
    CREATE TABLE IF NOT EXISTS bot_approvals (
      approval_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
    yield* sql`
    CREATE TABLE IF NOT EXISTS bot_inflight_actions (
      action_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      description TEXT NOT NULL,
      outcome TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    )
  `;
    yield* sql`
    CREATE TABLE IF NOT EXISTS bot_dispatches (
      dispatch_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  });

interface CoordinatorStateRow {
  readonly bot_id: string;
  readonly active_machine_id: string;
  readonly active_epoch: number;
  readonly status: string;
  readonly pending_switch_id: string | null;
  readonly updated_at: string;
  readonly home_machine_id?: string | null | undefined;
}

interface SwitchRow {
  readonly switch_id: string;
  readonly bot_id: string;
  readonly from_machine_id: string;
  readonly to_machine_id: string;
  readonly expected_epoch: number;
  readonly new_epoch: number | null;
  readonly source_offline: number;
  readonly status: string;
  readonly in_flight_json: string;
  readonly snapshot_digest: string | null;
  readonly preflight_verified_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface PreflightRow {
  readonly bot_id: string;
  readonly source_epoch: number;
  readonly target_machine_id: string;
  readonly ok: number;
  readonly verified_at: string;
  readonly expires_at: string;
  readonly reasons_json: string;
  readonly checks_json: string;
  readonly snapshot_digest: string | null;
}

interface ApprovalRow {
  readonly approval_id: string;
  readonly bot_id: string;
  readonly machine_id: string;
  readonly epoch: number;
  readonly status: string;
  readonly payload_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface InflightActionRow {
  readonly action_id: string;
  readonly bot_id: string;
  readonly machine_id: string;
  readonly epoch: number;
  readonly description: string;
  readonly outcome: string;
  readonly recorded_at: string;
}

interface DispatchRow {
  readonly dispatch_id: string;
  readonly bot_id: string;
  readonly machine_id: string;
  readonly epoch: number;
  readonly payload_json: string;
  readonly created_at: string;
}

const asCoordinatorStatus = (value: string): CoordinatorStatus => {
  if ((COORDINATOR_STATUSES as ReadonlyArray<string>).includes(value)) {
    return value as CoordinatorStatus;
  }
  throw new Error(`Unknown coordinator status: ${value}`);
};

const asSwitchLogStatus = (value: string): SwitchLogStatus => {
  if ((SWITCH_LOG_STATUSES as ReadonlyArray<string>).includes(value)) {
    return value as SwitchLogStatus;
  }
  throw new Error(`Unknown switch log status: ${value}`);
};

const asApprovalStatus = (value: string): ApprovalStatus => {
  if ((APPROVAL_STATUSES as ReadonlyArray<string>).includes(value)) {
    return value as ApprovalStatus;
  }
  throw new Error(`Unknown approval status: ${value}`);
};

const rowToCoordinatorState = (row: CoordinatorStateRow): CoordinatorState => {
  const recordedHomeMachineId =
    typeof row.home_machine_id === "string" && row.home_machine_id.trim().length > 0
      ? row.home_machine_id.trim()
      : undefined;
  return {
    botId: row.bot_id,
    activeMachineId: row.active_machine_id,
    activeEpoch: Number(row.active_epoch),
    status: asCoordinatorStatus(row.status),
    pendingSwitchId: row.pending_switch_id,
    updatedAt: row.updated_at,
    ...(recordedHomeMachineId === undefined ? {} : { recordedHomeMachineId }),
  };
};

const rowToInflightAction = (row: InflightActionRow): InflightActionRecord => ({
  actionId: row.action_id,
  botId: row.bot_id,
  machineId: row.machine_id,
  epoch: Number(row.epoch),
  description: row.description,
  outcome: row.outcome,
  recordedAt: row.recorded_at,
});

const rowToSwitch = (row: SwitchRow): SwitchRecord => ({
  switchId: row.switch_id,
  botId: row.bot_id,
  fromMachineId: row.from_machine_id,
  toMachineId: row.to_machine_id,
  expectedEpoch: Number(row.expected_epoch),
  newEpoch: row.new_epoch === null ? null : Number(row.new_epoch),
  sourceOffline: Number(row.source_offline) === 1,
  status: asSwitchLogStatus(row.status),
  inFlightActions: JSON.parse(row.in_flight_json) as ReadonlyArray<InflightActionRecord>,
  snapshotDigest: row.snapshot_digest,
  preflightVerifiedAt: row.preflight_verified_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const parseStringArrayJson = (json: string): ReadonlyArray<string> => {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed : [];
  } catch {
    return [];
  }
};

const parseChecksJson = (json: string): PreflightChecks => {
  try {
    const parsed = JSON.parse(json) as Partial<PreflightChecks> | null;
    return {
      connected: parsed?.connected === true,
      modelAvailable: parsed?.modelAvailable === true,
      repoMapped: parsed?.repoMapped === true,
      requiredTools: Array.isArray(parsed?.requiredTools)
        ? parsed.requiredTools.filter((tool): tool is string => typeof tool === "string")
        : [],
      availableTools: Array.isArray(parsed?.availableTools)
        ? parsed.availableTools.filter((tool): tool is string => typeof tool === "string")
        : [],
      authValid: parsed?.authValid === true,
      unresolvedHomeConflicts: Array.isArray(parsed?.unresolvedHomeConflicts)
        ? parsed.unresolvedHomeConflicts.filter((path): path is string => typeof path === "string")
        : [],
    };
  } catch {
    return {
      connected: false,
      modelAvailable: false,
      repoMapped: false,
      requiredTools: [],
      availableTools: [],
      authValid: false,
      unresolvedHomeConflicts: [],
    };
  }
};

const rowToPreflight = (row: PreflightRow): SwitchPreflightRecord => ({
  botId: row.bot_id,
  sourceEpoch: Number(row.source_epoch),
  targetMachineId: row.target_machine_id,
  ok: Number(row.ok) === 1,
  verifiedAt: row.verified_at,
  expiresAt: row.expires_at,
  reasons: parseStringArrayJson(row.reasons_json),
  checks: parseChecksJson(row.checks_json),
  snapshotDigest: row.snapshot_digest,
});

const rowToApproval = (row: ApprovalRow): ApprovalRecord => ({
  approvalId: row.approval_id,
  botId: row.bot_id,
  machineId: row.machine_id,
  epoch: Number(row.epoch),
  status: asApprovalStatus(row.status),
  payloadJson: row.payload_json,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const rowToDispatch = (row: DispatchRow): DispatchRecord => ({
  dispatchId: row.dispatch_id,
  botId: row.bot_id,
  machineId: row.machine_id,
  epoch: Number(row.epoch),
  payloadJson: row.payload_json,
  createdAt: row.created_at,
});

const canonicalJson = (value: unknown): string => JSON.stringify(value) ?? "null";

const getStateRow = Effect.fn("BotCoordinatorSwitch.getStateRow")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bot_coordinator_state"})
  `;
  if (columns.some((column) => column.name === "home_machine_id")) {
    const rows = yield* sql.unsafe<CoordinatorStateRow>(
      "SELECT bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at, home_machine_id FROM bot_coordinator_state WHERE bot_id = ? LIMIT 1",
      [botId],
    );
    return rows[0];
  }
  const rows = yield* sql<CoordinatorStateRow>`
    SELECT bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
    FROM bot_coordinator_state
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  return rows[0];
});

const requireStateRow = (
  sql: SqlClient.SqlClient,
  botId: string,
): Effect.Effect<CoordinatorStateRow, BotCoordinatorNotFoundError | SqlError.SqlError> =>
  getStateRow(sql, botId).pipe(
    Effect.flatMap((row) =>
      Effect.fromOption(
        Option.fromUndefinedOr(row),
        () => new BotCoordinatorNotFoundError({ botId }),
      ),
    ),
  );

const getSwitchRow = (sql: SqlClient.SqlClient, switchId: string) =>
  sql<SwitchRow>`
    SELECT switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
      source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
      created_at, updated_at
    FROM bot_switch_log
    WHERE switch_id = ${switchId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

const getPreflightRow = (
  sql: SqlClient.SqlClient,
  botId: string,
  sourceEpoch: number,
  targetMachineId: string,
) =>
  sql<PreflightRow>`
    SELECT bot_id, source_epoch, target_machine_id, ok, verified_at, expires_at,
      reasons_json, checks_json, snapshot_digest
    FROM bot_switch_preflights
    WHERE bot_id = ${botId}
      AND source_epoch = ${sourceEpoch}
      AND target_machine_id = ${targetMachineId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

const getUnresolvedHomeConflicts = Effect.fn("BotCoordinatorSwitch.getUnresolvedHomeConflicts")(
  function* (sql: SqlClient.SqlClient, botId: string) {
    const columns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${"bot_home_conflicts"})
    `;
    if (columns.length === 0) return [];
    const rows = yield* sql<{ readonly path: string }>`
      SELECT path
      FROM bot_home_conflicts
      WHERE bot_id = ${botId}
        AND resolved = 0
      ORDER BY path ASC
    `;
    return rows.map((row) => row.path);
  },
);

interface PreflightValidationResult {
  readonly ok: boolean;
  readonly failures: ReadonlyArray<string>;
  readonly preflight: PreflightRow | null;
}

const validateVerifiedPreflight = Effect.fn("BotCoordinatorSwitch.validateVerifiedPreflight")(
  function* (
    sql: SqlClient.SqlClient,
    botId: string,
    sourceEpoch: number,
    targetMachineId: string,
    nowMs: number,
    checkExpiry: boolean,
  ): Effect.fn.Return<PreflightValidationResult, SqlError.SqlError> {
    const failures: Array<string> = [];
    const row = yield* getPreflightRow(sql, botId, sourceEpoch, targetMachineId);
    if (row === undefined) {
      failures.push("preflight_missing");
    } else {
      if (Number(row.ok) !== 1) {
        failures.push("preflight_failed");
        for (const reason of parseStringArrayJson(row.reasons_json)) {
          failures.push(reason);
        }
      }
      if (checkExpiry) {
        const expiresAtMs = DateTime.toEpochMillis(DateTime.makeUnsafe(row.expires_at));
        if (nowMs > expiresAtMs) {
          failures.push("preflight_expired");
        }
      }
    }
    const conflicts = yield* getUnresolvedHomeConflicts(sql, botId);
    for (const conflictPath of conflicts) {
      failures.push(`unresolved_home_conflict:${conflictPath}`);
    }
    if (failures.length > 0) {
      return { ok: false, failures: [...new Set(failures)], preflight: row ?? null };
    }
    return { ok: true, failures: [], preflight: row ?? null };
  },
);

const invalidatePreflightForTuple = (
  sql: SqlClient.SqlClient,
  botId: string,
  sourceEpoch: number,
  targetMachineId: string,
  reason: string,
): Effect.Effect<void, SqlError.SqlError> =>
  sql`
    UPDATE bot_switch_preflights
    SET ok = 0,
      reasons_json = ${canonicalJson([reason])}
    WHERE bot_id = ${botId}
      AND source_epoch = ${sourceEpoch}
      AND target_machine_id = ${targetMachineId}
  `.pipe(Effect.asVoid);

const requireSwitchRow = (
  sql: SqlClient.SqlClient,
  switchId: string,
): Effect.Effect<SwitchRow, BotSwitchNotFoundError | SqlError.SqlError> =>
  getSwitchRow(sql, switchId).pipe(
    Effect.flatMap((row) =>
      Effect.fromOption(
        Option.fromUndefinedOr(row),
        () => new BotSwitchNotFoundError({ switchId }),
      ),
    ),
  );

const assertAuthorizedWithSql = (
  sql: SqlClient.SqlClient,
  botId: string,
  machineId: string,
  epoch: number,
  operation: string,
): Effect.Effect<void, BotEpochStaleError | SqlError.SqlError> =>
  getStateRow(sql, botId).pipe(
    Effect.flatMap((row) => {
      if (row === undefined) {
        return Effect.fail(
          new BotEpochStaleError({
            botId,
            machineId,
            epoch,
            activeEpoch: 0,
            activeMachineId: "",
            status: "uninitialized",
            operation,
          }),
        );
      }
      if (
        row.status !== "active" ||
        row.active_machine_id !== machineId ||
        Number(row.active_epoch) !== epoch
      ) {
        return Effect.fail(
          new BotEpochStaleError({
            botId,
            machineId,
            epoch,
            activeEpoch: Number(row.active_epoch),
            activeMachineId: row.active_machine_id,
            status: row.status,
            operation,
          }),
        );
      }
      return Effect.void;
    }),
  );

const syncBotActiveEpoch = (
  sql: SqlClient.SqlClient,
  botId: string,
  activeEpoch: number,
  nowIso: string,
): Effect.Effect<void, SqlError.SqlError> =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bots"})
  `.pipe(
    Effect.flatMap((columns) => {
      if (!columns.some((column) => column.name === "active_epoch")) return Effect.void;
      return sql`
        UPDATE bots
        SET active_epoch = ${activeEpoch},
          updated_at = ${nowIso}
        WHERE bot_id = ${botId}
      `.pipe(Effect.asVoid);
    }),
  );

const runRegisterCoordinator = Effect.fn("BotCoordinatorSwitch.runRegisterCoordinator")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  machineId: string,
  initialEpoch: number,
) {
  if (!Number.isInteger(initialEpoch) || initialEpoch < 1) {
    return yield* new BotSwitchConflictError({
      botId,
      switchId: "",
      reason: `initial epoch must be a positive integer, got ${initialEpoch}`,
    });
  }
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existing = yield* getStateRow(sql, botId);
      if (existing !== undefined) {
        const state = rowToCoordinatorState(existing);
        if (
          state.activeMachineId === machineId &&
          state.activeEpoch === initialEpoch &&
          state.status === "active"
        ) {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* syncBotActiveEpoch(sql, botId, initialEpoch, nowIso);
          return state;
        }
        return yield* new BotSwitchConflictError({
          botId,
          switchId: "",
          reason: `coordinator already registered on ${state.activeMachineId} epoch ${state.activeEpoch} status ${state.status}`,
        });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
          )
          VALUES (${botId}, ${machineId}, ${initialEpoch}, 'active', NULL, ${nowIso})
        `;
      yield* syncBotActiveEpoch(sql, botId, initialEpoch, nowIso);
      return {
        botId,
        activeMachineId: machineId,
        activeEpoch: initialEpoch,
        status: "active",
        pendingSwitchId: null,
        updatedAt: nowIso,
      } satisfies CoordinatorState;
    }),
  );
});

const preflightTableColumns = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table})
  `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.name))));

const readPreflightUnresolvedActions = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  state: CoordinatorState,
) {
  const actions: Array<UnresolvedActionSummary> = [];
  if (yield* switchTableExists(sql, "bot_inflight_actions")) {
    const rows = yield* sql<InflightActionRow>`
      SELECT action_id, bot_id, machine_id, epoch, description, outcome, recorded_at
      FROM bot_inflight_actions
      WHERE bot_id = ${state.botId}
        AND outcome = 'unknown'
      ORDER BY recorded_at ASC, action_id ASC
    `;
    for (const row of rows) {
      const action = rowToInflightAction(row);
      actions.push({
        actionId: action.actionId,
        botId: action.botId,
        source: "inflight",
        machineId: action.machineId,
        epoch: Math.max(1, action.epoch),
        description: action.description,
        status: action.outcome,
        outcome: action.outcome,
        commandId: null,
        recordedAt: action.recordedAt,
      });
    }
  }
  if (yield* switchTableExists(sql, "bot_outbox_actions")) {
    const columns = yield* preflightTableColumns(sql, "bot_outbox_actions");
    const required = [
      "action_id",
      "bot_id",
      "target_environment_id",
      "command_type",
      "command_id",
      "bot_epoch",
      "status",
      "updated_at",
    ];
    if (required.every((column) => columns.has(column))) {
      const rows = yield* sql<{
        readonly action_id: string;
        readonly bot_id: string;
        readonly target_environment_id: string;
        readonly command_type: string;
        readonly command_id: string | null;
        readonly bot_epoch: number;
        readonly status: string;
        readonly updated_at: string;
      }>`
        SELECT action_id, bot_id, target_environment_id, command_type, command_id, bot_epoch,
          status, updated_at
        FROM bot_outbox_actions
        WHERE bot_id = ${state.botId}
          AND status IN ('claimed', 'dispatched_unknown', 'frozen_unknown')
        ORDER BY updated_at ASC, action_id ASC
      `;
      for (const row of rows) {
        actions.push({
          actionId: row.action_id,
          botId: row.bot_id,
          source: "outbox",
          machineId: row.target_environment_id || state.activeMachineId,
          epoch: Math.max(1, Number(row.bot_epoch) || 1),
          description: row.command_type,
          status: row.status,
          commandId: row.command_id,
          commandType: row.command_type,
          recordedAt: row.updated_at,
        });
      }
    }
  }
  return actions;
});

const readPreflightSourceBoundWorkers = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  sourceMachineId: string,
) {
  if (sourceMachineId.trim().length === 0) return [];
  if (!(yield* switchTableExists(sql, "bot_workers"))) return [];
  const workerColumns = yield* preflightTableColumns(sql, "bot_workers");
  const required = [
    "worker_id",
    "bot_id",
    "worker_environment_id",
    "worker_thread_id",
    "updated_at",
  ];
  if (!required.every((column) => workerColumns.has(column))) return [];
  const hasTarget = workerColumns.has("target_environment_id");
  const hasDispatchStatus = workerColumns.has("dispatch_status");
  const hasItemId = workerColumns.has("item_id");
  const rows = yield* sql.unsafe<{
    readonly worker_id: string;
    readonly bot_id: string;
    readonly worker_environment_id: string;
    readonly worker_thread_id: string;
    readonly target_environment_id: string | null;
    readonly item_id: string | null;
    readonly dispatch_status: string | null;
    readonly updated_at: string;
  }>(
    `SELECT worker_id, bot_id, worker_environment_id, worker_thread_id, ` +
      `${hasTarget ? "target_environment_id" : "NULL AS target_environment_id"}, ` +
      `${hasItemId ? "item_id" : "NULL AS item_id"}, ` +
      `${hasDispatchStatus ? "dispatch_status" : "NULL AS dispatch_status"}, updated_at ` +
      "FROM bot_workers WHERE bot_id = ? ORDER BY updated_at ASC, worker_id ASC",
    [botId],
  );
  const workers: Array<SourceBoundWorkerSummary> = [];
  for (const row of rows) {
    const boundToSource =
      row.worker_environment_id === sourceMachineId ||
      (row.target_environment_id ?? "") === sourceMachineId;
    if (!boundToSource) continue;
    if (row.dispatch_status === "failed" || row.dispatch_status === "blocked") continue;
    const threadId = row.worker_thread_id.trim();
    workers.push({
      workerId: row.worker_id,
      botId: row.bot_id,
      workerEnvironmentId: row.worker_environment_id,
      workerThreadId: threadId.length === 0 ? null : threadId,
      title: null,
      status: row.dispatch_status ?? "unknown",
      ...(row.dispatch_status === null ? {} : { runStatus: "unknown" }),
      ...(row.item_id === null ? {} : { itemId: row.item_id }),
      updatedAt: row.updated_at,
    });
  }
  return workers;
});

const runPreflight = Effect.fn("BotCoordinatorSwitch.runPreflight")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  targetMachineId: string,
  probe: PreflightProbe,
  preflightTtlMs: number,
  localMachineId?: string,
) {
  const outcome = yield* sql.withTransaction(
    Effect.gen(function* () {
      const stateRow = yield* requireStateRow(sql, botId);
      const state = rowToCoordinatorState(stateRow);
      const sourceEpoch = Number(state.activeEpoch);
      const failures: Array<string> = [];
      const local = localMachineId?.trim();
      const recordedHome = state.recordedHomeMachineId?.trim() ?? "";
      const sourceReachability: SwitchSourceReachability =
        probe.sourceReachability ??
        (local !== undefined && local.length > 0 && state.activeMachineId === local
          ? "reachable"
          : "unknown");
      const homeReachable =
        probe.homeReachable ??
        (recordedHome.length === 0 ||
          local === undefined ||
          local.length === 0 ||
          recordedHome === local);
      const lastConfirmedAt =
        probe.lastConfirmedAt !== undefined
          ? probe.lastConfirmedAt
          : stateRow.updated_at.trim().length > 0
            ? stateRow.updated_at
            : null;
      const unresolvedActions =
        probe.unresolvedActions ?? (yield* readPreflightUnresolvedActions(sql, state));
      const sourceBoundWorkers =
        probe.sourceBoundWorkers ??
        (yield* readPreflightSourceBoundWorkers(sql, botId, state.activeMachineId));
      if (!probe.connected) failures.push("connectivity");
      if (!probe.modelAvailable) failures.push("model");
      if (!probe.repoMapped) failures.push("repo_mapping");
      for (const tool of probe.requiredTools) {
        if (!probe.availableTools.includes(tool)) failures.push(`tool:${tool}`);
      }
      if (!probe.authValid) failures.push("auth");
      if (!homeReachable) failures.push("home_unreachable");
      const snapshotDigest = probe.snapshotDigest ?? null;
      if (snapshotDigest !== null && !/^[0-9a-f]{64}$/.test(snapshotDigest)) {
        failures.push("snapshot_digest");
      }
      const unresolvedHomeConflicts = yield* getUnresolvedHomeConflicts(sql, botId);
      for (const conflictPath of unresolvedHomeConflicts) {
        failures.push(`unresolved_home_conflict:${conflictPath}`);
      }
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const checkedAt = DateTime.formatIso(now);
      const expiresAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs + preflightTtlMs));
      const ok = failures.length === 0;
      const checks: PreflightChecks = {
        connected: probe.connected,
        modelAvailable: probe.modelAvailable,
        repoMapped: probe.repoMapped,
        requiredTools: [...probe.requiredTools],
        availableTools: [...probe.availableTools],
        authValid: probe.authValid,
        unresolvedHomeConflicts,
      };
      yield* sql`
        INSERT INTO bot_switch_preflights (
          bot_id, source_epoch, target_machine_id, ok, verified_at, expires_at,
          reasons_json, checks_json, snapshot_digest
        )
        VALUES (
          ${botId}, ${sourceEpoch}, ${targetMachineId}, ${ok ? 1 : 0}, ${checkedAt},
          ${expiresAt}, ${canonicalJson(failures)}, ${canonicalJson(checks)}, ${snapshotDigest}
        )
        ON CONFLICT(bot_id, source_epoch, target_machine_id) DO UPDATE SET
          ok = excluded.ok,
          verified_at = excluded.verified_at,
          expires_at = excluded.expires_at,
          reasons_json = excluded.reasons_json,
          checks_json = excluded.checks_json,
          snapshot_digest = excluded.snapshot_digest
      `;
      if (!ok) {
        return {
          ok: false as const,
          failures: [...new Set(failures)],
        };
      }
      return {
        ok: true as const,
        report: {
          ok: true,
          botId,
          targetMachineId,
          requiredTools: [...probe.requiredTools],
          checkedAt,
          sourceReachability,
          homeReachable,
          lastConfirmedAt,
          unresolvedActions: [...unresolvedActions],
          sourceBoundWorkers: [...sourceBoundWorkers],
        } satisfies PreflightReport,
      };
    }),
  );
  if (!outcome.ok) {
    return yield* new BotPreflightFailedError({
      botId,
      targetMachineId,
      failures: [...outcome.failures],
    });
  }
  return outcome.report;
});

const runInitiateSwitch = Effect.fn("BotCoordinatorSwitch.runInitiateSwitch")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  targetMachineId: string,
  options: InitiateSwitchOptions,
) {
  if (options.switchId.trim().length === 0) {
    return yield* new BotSwitchConflictError({
      botId,
      switchId: options.switchId,
      reason: "switchId must not be empty",
    });
  }
  if (options.preflight !== undefined && options.preflight.ok === false) {
    const failures =
      options.preflight.failures !== undefined && options.preflight.failures.length > 0
        ? [...options.preflight.failures]
        : ["inline_preflight_failed"];
    return yield* new BotPreflightFailedError({
      botId,
      targetMachineId,
      failures,
    });
  }
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const existingRow = yield* getSwitchRow(sql, options.switchId);
      if (existingRow !== undefined) {
        const existing = rowToSwitch(existingRow);
        if (
          existing.botId === botId &&
          existing.toMachineId === targetMachineId &&
          existing.expectedEpoch === options.expectedEpoch &&
          existing.sourceOffline === options.sourceOffline
        ) {
          return existing;
        }
        return yield* new BotSwitchConflictError({
          botId,
          switchId: options.switchId,
          reason: "switchId already exists with a different request payload",
        });
      }
      const stateRow = yield* requireStateRow(sql, botId);
      const state = rowToCoordinatorState(stateRow);
      if (state.activeEpoch !== options.expectedEpoch) {
        return yield* new BotEpochStaleError({
          botId,
          machineId: targetMachineId,
          epoch: options.expectedEpoch,
          activeEpoch: state.activeEpoch,
          activeMachineId: state.activeMachineId,
          status: state.status,
          operation: "initiateSwitch",
        });
      }
      if (state.status !== "active") {
        return yield* new BotSwitchIllegalStateError({
          botId,
          switchId: options.switchId,
          status: state.status,
          operation: "initiateSwitch",
          reason: "a switch can only be initiated while the coordinator is active",
        });
      }
      if (state.activeMachineId === targetMachineId) {
        return yield* new BotSwitchConflictError({
          botId,
          switchId: options.switchId,
          reason: `target machine ${targetMachineId} is already the active coordinator`,
        });
      }
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const preflightValidation = yield* validateVerifiedPreflight(
        sql,
        botId,
        state.activeEpoch,
        targetMachineId,
        DateTime.toEpochMillis(now),
        true,
      );
      if (!preflightValidation.ok || preflightValidation.preflight === null) {
        return yield* new BotPreflightFailedError({
          botId,
          targetMachineId,
          failures: [...preflightValidation.failures],
        });
      }
      const preflightVerifiedAt = preflightValidation.preflight.verified_at;
      const inFlightRows = options.sourceOffline
        ? yield* sql<InflightActionRow>`
              SELECT action_id, bot_id, machine_id, epoch, description, outcome, recorded_at
              FROM bot_inflight_actions
              WHERE bot_id = ${botId}
                AND machine_id = ${state.activeMachineId}
                AND epoch = ${state.activeEpoch}
              ORDER BY action_id
            `
        : [];
      const inFlightActions = inFlightRows.map(rowToInflightAction);
      const inFlightJson = canonicalJson(inFlightActions);
      yield* sql`
          INSERT INTO bot_switch_log (
            switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
            source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
            created_at, updated_at
          )
          VALUES (
            ${options.switchId}, ${botId}, ${state.activeMachineId}, ${targetMachineId},
            ${options.expectedEpoch}, NULL, ${options.sourceOffline ? 1 : 0}, 'initiated',
            ${inFlightJson}, NULL, ${preflightVerifiedAt}, ${nowIso}, ${nowIso}
          )
        `;
      yield* sql`
          UPDATE bot_coordinator_state
          SET status = 'paused_switching',
            pending_switch_id = ${options.switchId},
            updated_at = ${nowIso}
          WHERE bot_id = ${botId}
        `;
      return {
        switchId: options.switchId,
        botId,
        fromMachineId: state.activeMachineId,
        toMachineId: targetMachineId,
        expectedEpoch: options.expectedEpoch,
        newEpoch: null,
        sourceOffline: options.sourceOffline,
        status: "initiated",
        inFlightActions,
        snapshotDigest: null,
        preflightVerifiedAt,
        createdAt: nowIso,
        updatedAt: nowIso,
      } satisfies SwitchRecord;
    }),
  );
});

/**
 * A moved bot's open results on the machine it left are no longer observable as pending work: the
 * shared outcome service marks them `unknown`, archives them, and clears their settlement time. It
 * is deliberately not a failure and not a delivery — only later reliable evidence may correct it.
 */
const markOldEnvironmentOutcomesUnknownInSwitch = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly botId: string;
    readonly fromEnvironmentId: string;
    readonly toEnvironmentId: string;
    readonly newEpoch: number;
    readonly nowMillis: number;
  },
) {
  const table = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bot_run_outcomes' LIMIT 1
  `;
  if (table.length === 0) return;
  yield* BotRunOutcomeService.markEnvironmentOutcomesUnknownSql(sql, {
    botId: input.botId,
    fromEnvironmentId: input.fromEnvironmentId,
    toEnvironmentId: input.toEnvironmentId,
    newEpoch: input.newEpoch,
    nowMillis: input.nowMillis,
  });
});

const runCommitSwitch = (
  sql: SqlClient.SqlClient,
  botId: string,
  switchId: string,
  targetMachineId: string,
): Effect.Effect<
  SwitchRecord,
  | BotCoordinatorNotFoundError
  | BotSwitchNotFoundError
  | BotSwitchConflictError
  | BotSwitchIllegalStateError
  | BotEpochStaleError
  | BotPreflightFailedError
  | SqlError.SqlError
> =>
  sql.withTransaction(
    Effect.gen(function* () {
      const switchRow = yield* requireSwitchRow(sql, switchId);
      if (switchRow.bot_id !== botId || switchRow.to_machine_id !== targetMachineId) {
        return yield* new BotSwitchConflictError({
          botId,
          switchId,
          reason: `switch belongs to bot ${switchRow.bot_id} target ${switchRow.to_machine_id}`,
        });
      }
      if (switchRow.status === "committed" || switchRow.status === "ready") {
        return rowToSwitch(switchRow);
      }
      if (switchRow.status !== "initiated") {
        return yield* new BotSwitchIllegalStateError({
          botId,
          switchId,
          status: switchRow.status,
          operation: "commitSwitch",
          reason: "switch is not awaiting commit",
        });
      }
      const stateRow = yield* requireStateRow(sql, botId);
      if (stateRow.status !== "paused_switching" || stateRow.pending_switch_id !== switchId) {
        return yield* new BotSwitchIllegalStateError({
          botId,
          switchId,
          status: stateRow.status,
          operation: "commitSwitch",
          reason: "coordinator is not paused for this switch",
        });
      }
      if (Number(stateRow.active_epoch) !== Number(switchRow.expected_epoch)) {
        return yield* new BotEpochStaleError({
          botId,
          machineId: targetMachineId,
          epoch: Number(switchRow.expected_epoch),
          activeEpoch: Number(stateRow.active_epoch),
          activeMachineId: stateRow.active_machine_id,
          status: stateRow.status,
          operation: "commitSwitch",
        });
      }
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const preflightFailures: Array<string> = [];
      if (
        switchRow.preflight_verified_at === null ||
        switchRow.preflight_verified_at.trim().length === 0
      ) {
        preflightFailures.push("switch_preflight_unverified");
      }
      const preflightValidation = yield* validateVerifiedPreflight(
        sql,
        botId,
        Number(switchRow.expected_epoch),
        targetMachineId,
        DateTime.toEpochMillis(now),
        true,
      );
      if (!preflightValidation.ok) {
        preflightFailures.push(...preflightValidation.failures);
      }
      if (preflightFailures.length > 0) {
        return yield* new BotPreflightFailedError({
          botId,
          targetMachineId,
          failures: [...new Set(preflightFailures)],
        });
      }
      const newEpoch = Number(stateRow.active_epoch) + 1;
      yield* sql`
        UPDATE bot_coordinator_state
        SET active_machine_id = ${targetMachineId},
          active_epoch = ${newEpoch},
          status = 'recovering',
          pending_switch_id = ${switchId},
          active_switch_id = ${switchId},
          updated_at = ${nowIso}
        WHERE bot_id = ${botId}
      `;
      yield* syncBotActiveEpoch(sql, botId, newEpoch, nowIso);
      // Local wake rows belong to the machine that was coordinating; they cannot follow the bot
      // and must not stay pending on the old coordinator.
      yield* BotActionOutbox.cancelPendingCoordinatorWakeActions({
        botId,
        reason: `Bot coordinator moved to ${targetMachineId} at epoch ${newEpoch}; pending local wake was cancelled on the old coordinator.`,
        authority: "coordinator",
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.orElseSucceed(() => []),
      );
      // U11: the old machine's unfinished results become explicitly unknown in the same
      // transaction that moves authority, so nothing from there can settle as a success later.
      yield* markOldEnvironmentOutcomesUnknownInSwitch(sql, {
        botId,
        fromEnvironmentId: stateRow.active_machine_id,
        toEnvironmentId: targetMachineId,
        newEpoch,
        nowMillis: DateTime.toEpochMillis(now),
      });
      const updatedRows = yield* sql<SwitchRow>`
        UPDATE bot_switch_log
        SET new_epoch = ${newEpoch},
          status = 'committed',
          updated_at = ${nowIso}
        WHERE switch_id = ${switchId}
        RETURNING switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
          source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
          created_at, updated_at
      `;
      const updated = updatedRows[0];
      if (updated === undefined) {
        return yield* new BotSwitchNotFoundError({ switchId });
      }
      return rowToSwitch(updated);
    }),
  );

const runMarkTargetReady = Effect.fn("BotCoordinatorSwitch.runMarkTargetReady")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  switchId: string,
  machineId: string,
  epoch: number,
  snapshotDigest: string,
) {
  if (!/^[0-9a-f]{64}$/.test(snapshotDigest)) {
    return yield* new BotSwitchConflictError({
      botId,
      switchId,
      reason: "snapshotDigest must be a lowercase SHA-256 hex digest",
    });
  }
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const stateRow = yield* requireStateRow(sql, botId);
      if (stateRow.active_machine_id !== machineId || Number(stateRow.active_epoch) !== epoch) {
        return yield* new BotEpochStaleError({
          botId,
          machineId,
          epoch,
          activeEpoch: Number(stateRow.active_epoch),
          activeMachineId: stateRow.active_machine_id,
          status: stateRow.status,
          operation: "markTargetReady",
        });
      }
      const switchRow = yield* requireSwitchRow(sql, switchId);
      if (switchRow.bot_id !== botId || switchRow.to_machine_id !== machineId) {
        return yield* new BotSwitchConflictError({
          botId,
          switchId,
          reason: `switch target is ${switchRow.to_machine_id} for bot ${switchRow.bot_id}`,
        });
      }
      const current = rowToSwitch(switchRow);
      if (current.newEpoch !== null && current.newEpoch !== epoch) {
        return yield* new BotEpochStaleError({
          botId,
          machineId,
          epoch,
          activeEpoch: Number(stateRow.active_epoch),
          activeMachineId: stateRow.active_machine_id,
          status: stateRow.status,
          operation: "markTargetReady",
        });
      }
      if (stateRow.status === "active") {
        if (
          stateRow.pending_switch_id === null &&
          current.status === "ready" &&
          current.snapshotDigest === snapshotDigest
        ) {
          return current;
        }
        return yield* new BotSwitchIllegalStateError({
          botId,
          switchId,
          status: stateRow.status,
          operation: "markTargetReady",
          reason: "coordinator is already active without a matching ready switch",
        });
      }
      if (
        stateRow.status !== "recovering" ||
        stateRow.pending_switch_id !== switchId ||
        current.status !== "committed"
      ) {
        return yield* new BotSwitchIllegalStateError({
          botId,
          switchId,
          status: stateRow.status,
          operation: "markTargetReady",
          reason: "coordinator is not recovering for this committed switch",
        });
      }
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const preflightFailures: Array<string> = [];
      if (
        switchRow.preflight_verified_at === null ||
        switchRow.preflight_verified_at.trim().length === 0
      ) {
        preflightFailures.push("switch_preflight_unverified");
      }
      const preflightValidation = yield* validateVerifiedPreflight(
        sql,
        botId,
        Number(switchRow.expected_epoch),
        machineId,
        DateTime.toEpochMillis(now),
        false,
      );
      if (!preflightValidation.ok) {
        preflightFailures.push(...preflightValidation.failures);
      }
      const expectedDigest = preflightValidation.preflight?.snapshot_digest ?? null;
      if (expectedDigest !== null && expectedDigest !== snapshotDigest) {
        preflightFailures.push("snapshot_digest_mismatch");
      }
      if (preflightFailures.length > 0) {
        return yield* new BotPreflightFailedError({
          botId,
          targetMachineId: machineId,
          failures: [...new Set(preflightFailures)],
        });
      }
      yield* sql`
          UPDATE bot_coordinator_state
          SET status = 'active',
            pending_switch_id = NULL,
            updated_at = ${nowIso}
          WHERE bot_id = ${botId}
        `;
      const updatedRows = yield* sql<SwitchRow>`
          UPDATE bot_switch_log
          SET status = 'ready',
            snapshot_digest = ${snapshotDigest},
            updated_at = ${nowIso}
          WHERE switch_id = ${switchId}
          RETURNING switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
            source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
            created_at, updated_at
        `;
      const updated = updatedRows[0];
      if (updated === undefined) {
        return yield* new BotSwitchNotFoundError({ switchId });
      }
      return rowToSwitch(updated);
    }),
  );
});

const runCancelSwitch = Effect.fn("BotCoordinatorSwitch.runCancelSwitch")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  switchId: string,
) {
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const switchRow = yield* requireSwitchRow(sql, switchId);
      if (switchRow.bot_id !== botId) {
        return yield* new BotSwitchConflictError({
          botId,
          switchId,
          reason: `switch belongs to bot ${switchRow.bot_id}`,
        });
      }
      const stateRow = yield* requireStateRow(sql, botId);
      if (
        switchRow.status === "failed" &&
        switchRow.new_epoch === null &&
        stateRow.status === "active" &&
        stateRow.pending_switch_id === null &&
        stateRow.active_machine_id === switchRow.from_machine_id &&
        Number(stateRow.active_epoch) === Number(switchRow.expected_epoch)
      ) {
        return rowToSwitch(switchRow);
      }
      if (
        stateRow.status !== "paused_switching" ||
        stateRow.pending_switch_id !== switchId ||
        switchRow.status !== "initiated"
      ) {
        const committedRecovering =
          switchRow.status === "committed" ||
          switchRow.status === "ready" ||
          stateRow.status === "recovering";
        return yield* new BotSwitchIllegalStateError({
          botId,
          switchId,
          status: stateRow.status,
          operation: "cancelSwitch",
          reason: committedRecovering
            ? "a committed recovering switch requires verified target readiness or explicit rollback with a new epoch"
            : "coordinator is not paused for this switch",
        });
      }
      if (Number(stateRow.active_epoch) !== Number(switchRow.expected_epoch)) {
        return yield* new BotEpochStaleError({
          botId,
          machineId: switchRow.from_machine_id,
          epoch: Number(switchRow.expected_epoch),
          activeEpoch: Number(stateRow.active_epoch),
          activeMachineId: stateRow.active_machine_id,
          status: stateRow.status,
          operation: "cancelSwitch",
        });
      }
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      yield* sql`
        UPDATE bot_coordinator_state
        SET status = 'active',
          pending_switch_id = NULL,
          updated_at = ${nowIso}
        WHERE bot_id = ${botId}
      `;
      const updatedRows = yield* sql<SwitchRow>`
        UPDATE bot_switch_log
        SET status = 'failed',
          updated_at = ${nowIso}
        WHERE switch_id = ${switchId}
        RETURNING switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
          source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
          created_at, updated_at
      `;
      const updated = updatedRows[0];
      if (updated === undefined) {
        return yield* new BotSwitchNotFoundError({ switchId });
      }
      return rowToSwitch(updated);
    }),
  );
});

const runRollbackSwitch = Effect.fn("BotCoordinatorSwitch.runRollbackSwitch")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  switchId: string,
  restoreMachineId?: string,
) {
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const switchRow = yield* requireSwitchRow(sql, switchId);
      if (switchRow.bot_id !== botId) {
        return yield* new BotSwitchConflictError({
          botId,
          switchId,
          reason: `switch belongs to bot ${switchRow.bot_id}`,
        });
      }
      const stateRow = yield* requireStateRow(sql, botId);
      const targetRestoreMachine = restoreMachineId ?? switchRow.from_machine_id;
      if (targetRestoreMachine !== switchRow.from_machine_id) {
        return yield* new BotSwitchConflictError({
          botId,
          switchId,
          reason: `rollback must restore source machine ${switchRow.from_machine_id}, got ${targetRestoreMachine}`,
        });
      }
      if (
        switchRow.status === "failed" &&
        switchRow.new_epoch !== null &&
        stateRow.status === "active" &&
        stateRow.pending_switch_id === null &&
        stateRow.active_machine_id === targetRestoreMachine &&
        Number(stateRow.active_epoch) === Number(switchRow.new_epoch)
      ) {
        return rowToSwitch(switchRow);
      }
      if (
        switchRow.status !== "committed" ||
        stateRow.status !== "recovering" ||
        stateRow.pending_switch_id !== switchId
      ) {
        return yield* new BotSwitchIllegalStateError({
          botId,
          switchId,
          status: stateRow.status,
          operation: "rollbackSwitch",
          reason: "rollback requires a committed switch in recovering state",
        });
      }
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const newEpoch = Number(stateRow.active_epoch) + 1;
      yield* sql`
        UPDATE bot_coordinator_state
        SET active_machine_id = ${targetRestoreMachine},
          active_epoch = ${newEpoch},
          status = 'active',
          pending_switch_id = NULL,
          updated_at = ${nowIso}
        WHERE bot_id = ${botId}
      `;
      yield* syncBotActiveEpoch(sql, botId, newEpoch, nowIso);
      const updatedRows = yield* sql<SwitchRow>`
        UPDATE bot_switch_log
        SET new_epoch = ${newEpoch},
          status = 'failed',
          updated_at = ${nowIso}
        WHERE switch_id = ${switchId}
        RETURNING switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
          source_offline, status, in_flight_json, snapshot_digest, preflight_verified_at,
          created_at, updated_at
      `;
      yield* invalidatePreflightForTuple(
        sql,
        botId,
        Number(switchRow.expected_epoch),
        switchRow.to_machine_id,
        "switch_rolled_back",
      );
      const updated = updatedRows[0];
      if (updated === undefined) {
        return yield* new BotSwitchNotFoundError({ switchId });
      }
      return rowToSwitch(updated);
    }),
  );
});

const runLeaveRecoveringOnRemoteSource = Effect.fn(
  "BotCoordinatorSwitch.runLeaveRecoveringOnRemoteSource",
)(function* (sql: SqlClient.SqlClient, botId: string, switchId: string, fromMachineId: string) {
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const switchRow = yield* requireSwitchRow(sql, switchId);
      if (switchRow.bot_id !== botId) {
        return yield* new BotSwitchConflictError({
          botId,
          switchId,
          reason: `switch belongs to bot ${switchRow.bot_id}`,
        });
      }
      const stateRow = yield* requireStateRow(sql, botId);
      if (stateRow.status !== "recovering" || stateRow.pending_switch_id !== switchId) return;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const columns = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info(${"bot_coordinator_state"})
      `;
      if (columns.some((column) => column.name === "active_switch_id")) {
        yield* sql`
          UPDATE bot_coordinator_state
          SET active_machine_id = ${fromMachineId},
            status = 'recovering',
            active_switch_id = NULL,
            pending_switch_id = NULL,
            updated_at = ${nowIso}
          WHERE bot_id = ${botId}
        `;
      } else {
        yield* sql`
          UPDATE bot_coordinator_state
          SET active_machine_id = ${fromMachineId},
            status = 'recovering',
            pending_switch_id = NULL,
            updated_at = ${nowIso}
          WHERE bot_id = ${botId}
        `;
      }
      yield* sql`
        UPDATE bot_switch_log
        SET status = 'failed',
          updated_at = ${nowIso}
        WHERE switch_id = ${switchId}
          AND status IN ('initiated', 'committed')
      `;
      yield* invalidatePreflightForTuple(
        sql,
        botId,
        Number(switchRow.expected_epoch),
        switchRow.to_machine_id,
        "switch_failed_after_commit",
      );
    }),
  );
});

const runRecordInflightAction = Effect.fn("BotCoordinatorSwitch.runRecordInflightAction")(
  function* (
    sql: SqlClient.SqlClient,
    botId: string,
    actionId: string,
    machineId: string,
    epoch: number,
    description: string,
  ) {
    if (actionId.trim().length === 0) {
      return yield* new BotInflightActionConflictError({
        actionId,
        reason: "actionId must not be empty",
      });
    }
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* assertAuthorizedWithSql(sql, botId, machineId, epoch, "recordInflightAction");
        const existingRows = yield* sql<InflightActionRow>`
          SELECT action_id, bot_id, machine_id, epoch, description, outcome, recorded_at
          FROM bot_inflight_actions
          WHERE action_id = ${actionId}
          LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined) {
          if (
            existing.bot_id === botId &&
            existing.machine_id === machineId &&
            Number(existing.epoch) === epoch &&
            existing.description === description
          ) {
            return rowToInflightAction(existing);
          }
          return yield* new BotInflightActionConflictError({
            actionId,
            reason: "actionId already recorded with a different payload",
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO bot_inflight_actions (
            action_id, bot_id, machine_id, epoch, description, outcome, recorded_at
          )
          VALUES (${actionId}, ${botId}, ${machineId}, ${epoch}, ${description}, 'unknown', ${nowIso})
        `;
        return {
          actionId,
          botId,
          machineId,
          epoch,
          description,
          outcome: "unknown",
          recordedAt: nowIso,
        } satisfies InflightActionRecord;
      }),
    );
  },
);

const runCreateApproval = Effect.fn("BotCoordinatorSwitch.runCreateApproval")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  approvalId: string,
  machineId: string,
  epoch: number,
  payload: unknown,
) {
  if (approvalId.trim().length === 0) {
    return yield* new BotApprovalConflictError({
      approvalId,
      reason: "approvalId must not be empty",
    });
  }
  const payloadJson = canonicalJson(payload);
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* assertAuthorizedWithSql(sql, botId, machineId, epoch, "createApproval");
      const existingRows = yield* sql<ApprovalRow>`
          SELECT approval_id, bot_id, machine_id, epoch, status, payload_json, created_at, updated_at
          FROM bot_approvals
          WHERE approval_id = ${approvalId}
          LIMIT 1
        `;
      const existing = existingRows[0];
      if (existing !== undefined) {
        if (
          existing.bot_id === botId &&
          existing.machine_id === machineId &&
          Number(existing.epoch) === epoch &&
          existing.payload_json === payloadJson &&
          existing.status === "pending"
        ) {
          return rowToApproval(existing);
        }
        return yield* new BotApprovalConflictError({
          approvalId,
          reason: "approvalId already exists with a different request or non-pending status",
        });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
          INSERT INTO bot_approvals (
            approval_id, bot_id, machine_id, epoch, status, payload_json, created_at, updated_at
          )
          VALUES (${approvalId}, ${botId}, ${machineId}, ${epoch}, 'pending', ${payloadJson}, ${nowIso}, ${nowIso})
        `;
      return {
        approvalId,
        botId,
        machineId,
        epoch,
        status: "pending",
        payloadJson,
        createdAt: nowIso,
        updatedAt: nowIso,
      } satisfies ApprovalRecord;
    }),
  );
});

const runCommitApproval = (
  sql: SqlClient.SqlClient,
  botId: string,
  approvalId: string,
  machineId: string,
  epoch: number,
  decision: "approved" | "rejected",
): Effect.Effect<
  ApprovalRecord,
  BotEpochStaleError | BotApprovalNotFoundError | BotApprovalConflictError | SqlError.SqlError
> =>
  sql.withTransaction(
    Effect.gen(function* () {
      yield* assertAuthorizedWithSql(sql, botId, machineId, epoch, "commitApproval");
      const existingRows = yield* sql<ApprovalRow>`
        SELECT approval_id, bot_id, machine_id, epoch, status, payload_json, created_at, updated_at
        FROM bot_approvals
        WHERE approval_id = ${approvalId}
        LIMIT 1
      `;
      const existing = existingRows[0];
      if (existing === undefined || existing.bot_id !== botId) {
        return yield* new BotApprovalNotFoundError({ approvalId });
      }
      if (existing.status !== "pending") {
        if (existing.status === decision) {
          return rowToApproval(existing);
        }
        return yield* new BotApprovalConflictError({
          approvalId,
          reason: `approval is already ${existing.status}`,
        });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const updatedRows = yield* sql<ApprovalRow>`
        UPDATE bot_approvals
        SET status = ${decision}, updated_at = ${nowIso}
        WHERE approval_id = ${approvalId}
        RETURNING approval_id, bot_id, machine_id, epoch, status, payload_json, created_at, updated_at
      `;
      const updated = updatedRows[0];
      if (updated === undefined) {
        return yield* new BotApprovalNotFoundError({ approvalId });
      }
      return rowToApproval(updated);
    }),
  );

const runDispatchAction = Effect.fn("BotCoordinatorSwitch.runDispatchAction")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  dispatchId: string,
  machineId: string,
  epoch: number,
  payload: unknown,
) {
  if (dispatchId.trim().length === 0) {
    return yield* new BotDispatchConflictError({
      dispatchId,
      reason: "dispatchId must not be empty",
    });
  }
  const payloadJson = canonicalJson(payload);
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* assertAuthorizedWithSql(sql, botId, machineId, epoch, "dispatchAction");
      const existingRows = yield* sql<DispatchRow>`
          SELECT dispatch_id, bot_id, machine_id, epoch, payload_json, created_at
          FROM bot_dispatches
          WHERE dispatch_id = ${dispatchId}
          LIMIT 1
        `;
      const existing = existingRows[0];
      if (existing !== undefined) {
        if (
          existing.bot_id === botId &&
          existing.machine_id === machineId &&
          Number(existing.epoch) === epoch &&
          existing.payload_json === payloadJson
        ) {
          return rowToDispatch(existing);
        }
        return yield* new BotDispatchConflictError({
          dispatchId,
          reason: "dispatchId already exists with a different payload",
        });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
          INSERT INTO bot_dispatches (dispatch_id, bot_id, machine_id, epoch, payload_json, created_at)
          VALUES (${dispatchId}, ${botId}, ${machineId}, ${epoch}, ${payloadJson}, ${nowIso})
        `;
      return {
        dispatchId,
        botId,
        machineId,
        epoch,
        payloadJson,
        createdAt: nowIso,
      } satisfies DispatchRecord;
    }),
  );
});

const getApprovalRow = (sql: SqlClient.SqlClient, approvalId: string) =>
  sql<ApprovalRow>`
    SELECT approval_id, bot_id, machine_id, epoch, status, payload_json, created_at, updated_at
    FROM bot_approvals
    WHERE approval_id = ${approvalId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

const getDispatchRow = (sql: SqlClient.SqlClient, dispatchId: string) =>
  sql<DispatchRow>`
    SELECT dispatch_id, bot_id, machine_id, epoch, payload_json, created_at
    FROM bot_dispatches
    WHERE dispatch_id = ${dispatchId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

interface BotRequestRow {
  readonly payload_digest: string;
  readonly status: string;
  readonly result_json: string | null;
}

const botRequestsTableExists = (sql: SqlClient.SqlClient) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema
    WHERE type = 'table' AND name = 'bot_requests'
    LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

const readMoveRequest = (
  sql: SqlClient.SqlClient,
  callerNamespace: string,
  clientRequestId: string,
): Effect.Effect<BotRequestRow | undefined, SqlError.SqlError> =>
  sql<BotRequestRow>`
    SELECT payload_digest, status, result_json
    FROM bot_requests
    WHERE caller_namespace = ${callerNamespace}
      AND operation = ${MOVE_BOT_OPERATION}
      AND client_request_id = ${clientRequestId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

const releaseMoveRequest = (
  sql: SqlClient.SqlClient,
  callerNamespace: string,
  clientRequestId: string,
): Effect.Effect<void, SqlError.SqlError> =>
  sql`
    DELETE FROM bot_requests
    WHERE caller_namespace = ${callerNamespace}
      AND operation = ${MOVE_BOT_OPERATION}
      AND client_request_id = ${clientRequestId}
      AND status = 'in_progress'
  `.pipe(Effect.asVoid);

// Matches BotBackupService.BOT_POST_RESTORE_RECONFIRM_MACHINE_ID without importing its Node-only module.
const RESTORE_PENDING_MACHINE_ID = "restore-pending";
// Set by the peer revoke handler; a revoked host can never self-reconfirm without a fresh preflight.
const REVOKED_SUPERSEDED_MACHINE_ID = "revoked-superseded";

const runReconfirmCoordinator = Effect.fn("BotCoordinatorSwitch.runReconfirmCoordinator")(
  function* (sql: SqlClient.SqlClient, input: ReconfirmCoordinatorInput) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const state = rowToCoordinatorState(yield* requireStateRow(sql, input.botId));
        if (
          input.machineId === RESTORE_PENDING_MACHINE_ID ||
          input.machineId === REVOKED_SUPERSEDED_MACHINE_ID
        ) {
          return yield* new BotSwitchConflictError({
            botId: input.botId,
            switchId: state.pendingSwitchId ?? "",
            reason: `sentinel target machine ${input.machineId} cannot be reconfirmed; reconfirm a real machine`,
          });
        }
        if (state.status !== "recovering") {
          return yield* new BotSwitchIllegalStateError({
            botId: input.botId,
            switchId: state.pendingSwitchId ?? "",
            status: state.status,
            operation: "reconfirmCoordinator",
            reason:
              "only a recovering coordinator can be reconfirmed; an active or paused bot is never hijacked",
          });
        }
        if (input.expectedEpoch !== undefined && state.activeEpoch !== input.expectedEpoch) {
          return yield* new BotEpochStaleError({
            botId: input.botId,
            machineId: input.machineId,
            epoch: input.expectedEpoch,
            activeEpoch: state.activeEpoch,
            activeMachineId: state.activeMachineId,
            status: state.status,
            operation: "reconfirmCoordinator",
          });
        }
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const nowIso = DateTime.formatIso(now);
        if (state.activeMachineId === REVOKED_SUPERSEDED_MACHINE_ID) {
          const preflightValidation = yield* validateVerifiedPreflight(
            sql,
            input.botId,
            state.activeEpoch,
            input.machineId,
            nowMs,
            true,
          );
          if (!preflightValidation.ok) {
            return yield* new BotPreflightFailedError({
              botId: input.botId,
              targetMachineId: input.machineId,
              failures: [...new Set(preflightValidation.failures)],
            });
          }
        }
        if (state.pendingSwitchId !== null) {
          const switchRow = yield* getSwitchRow(sql, state.pendingSwitchId);
          if (switchRow === undefined) {
            return yield* new BotSwitchIllegalStateError({
              botId: input.botId,
              switchId: state.pendingSwitchId,
              status: state.status,
              operation: "reconfirmCoordinator",
              reason: "recovering coordinator references a missing pending switch",
            });
          }
          if (switchRow.bot_id !== input.botId) {
            return yield* new BotSwitchConflictError({
              botId: input.botId,
              switchId: state.pendingSwitchId,
              reason: `pending switch belongs to bot ${switchRow.bot_id}`,
            });
          }
          if (switchRow.status !== "committed" && switchRow.status !== "initiated") {
            return yield* new BotSwitchIllegalStateError({
              botId: input.botId,
              switchId: state.pendingSwitchId,
              status: state.status,
              operation: "reconfirmCoordinator",
              reason: `pending switch is ${switchRow.status}, not awaiting target confirmation`,
            });
          }
          if (input.machineId !== switchRow.to_machine_id) {
            return yield* new BotSwitchConflictError({
              botId: input.botId,
              switchId: state.pendingSwitchId,
              reason: `recovering switch targets ${switchRow.to_machine_id}, so it cannot be reconfirmed onto ${input.machineId}`,
            });
          }
          const switchPreflightVerified =
            switchRow.preflight_verified_at !== null &&
            switchRow.preflight_verified_at.trim().length > 0;
          if (!switchPreflightVerified) {
            const preflightValidation = yield* validateVerifiedPreflight(
              sql,
              input.botId,
              Number(switchRow.expected_epoch),
              input.machineId,
              nowMs,
              true,
            );
            if (!preflightValidation.ok) {
              return yield* new BotPreflightFailedError({
                botId: input.botId,
                targetMachineId: input.machineId,
                failures: [...new Set(preflightValidation.failures)],
              });
            }
          }
        } else if (
          state.activeMachineId !== REVOKED_SUPERSEDED_MACHINE_ID &&
          input.machineId !== state.activeMachineId
        ) {
          const preflightValidation = yield* validateVerifiedPreflight(
            sql,
            input.botId,
            state.activeEpoch,
            input.machineId,
            nowMs,
            true,
          );
          if (!preflightValidation.ok) {
            return yield* new BotPreflightFailedError({
              botId: input.botId,
              targetMachineId: input.machineId,
              failures: [...new Set(preflightValidation.failures)],
            });
          }
        }
        const newEpoch = Math.max(1, state.activeEpoch + 1);
        yield* sql`
          UPDATE bot_coordinator_state
          SET active_machine_id = ${input.machineId},
            active_epoch = ${newEpoch},
            status = 'active',
            pending_switch_id = NULL,
            updated_at = ${nowIso}
          WHERE bot_id = ${input.botId}
        `;
        yield* syncBotActiveEpoch(sql, input.botId, newEpoch, nowIso);
        if (state.pendingSwitchId !== null) {
          // Reconfirming supersedes the switch that left the bot recovering; leaving it
          // committed would make the background driver keep trying to ready a stale target.
          yield* sql`
            UPDATE bot_switch_log
            SET status = 'failed',
              updated_at = ${nowIso}
            WHERE switch_id = ${state.pendingSwitchId}
              AND status IN ('initiated', 'committed')
          `;
        }
        return {
          botId: input.botId,
          activeMachineId: input.machineId,
          activeEpoch: newEpoch,
          status: "active",
          pendingSwitchId: null,
          updatedAt: nowIso,
          ...(state.recordedHomeMachineId === undefined
            ? {}
            : { recordedHomeMachineId: state.recordedHomeMachineId }),
        } satisfies CoordinatorState;
      }),
    );
  },
);

export interface ProbePeerTargetInput {
  readonly botId: string;
  readonly targetMachineId: string;
  readonly requiredTools?: ReadonlyArray<string>;
  readonly requiredRepoPaths?: ReadonlyArray<string>;
}

const unavailablePeerChecks = (input: ProbePeerTargetInput): PreflightChecks => ({
  connected: false,
  modelAvailable: false,
  repoMapped: false,
  requiredTools: [...(input.requiredTools ?? [])],
  availableTools: [],
  authValid: false,
  unresolvedHomeConflicts: [],
});

/** None means no transport is configured for this target, so the caller keeps its own probe. */
const runProbePeerTarget = Effect.fn("BotCoordinatorSwitch.runProbePeerTarget")(function* (
  sql: SqlClient.SqlClient,
  transport: BotSwitchPeerTransport | undefined,
  input: ProbePeerTargetInput,
) {
  if (transport === undefined) return Option.none<PreflightChecks>();
  if (
    transport.supportsMachine !== undefined &&
    !transport.supportsMachine(input.targetMachineId)
  ) {
    return Option.none<PreflightChecks>();
  }
  const state = yield* getStateRow(sql, input.botId);
  const sourceEpoch = state === undefined ? 1 : Math.max(1, Number(state.active_epoch));
  return yield* transport
    .probeTarget({
      targetMachineId: input.targetMachineId,
      botId: input.botId,
      sourceEpoch,
      requiredTools: [...(input.requiredTools ?? [])],
      requiredRepoPaths: [...(input.requiredRepoPaths ?? [])],
    })
    .pipe(
      Effect.asSome,
      Effect.orElseSucceed(() => Option.some(unavailablePeerChecks(input))),
    );
});

/**
 * Reads the Home authority this machine has recorded for the bot. A missing table or row, a NULL
 * value, or a store without the column all mean "this machine is Home": the original Home never
 * records itself, and a single-machine bot has no coordinator row at all. The value travels in
 * every switch request so a peer records where Home actually is instead of trusting the caller.
 */
const readRecordedHomeAuthorityForSwitch = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  localMachineId: string | undefined,
) {
  const fallback = (): string | undefined =>
    localMachineId === undefined || localMachineId.trim().length === 0 ? undefined : localMachineId;
  if (!(yield* switchTableExists(sql, "bot_coordinator_state"))) return fallback();
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bot_coordinator_state"})
  `;
  if (!columns.some((column) => column.name === "home_machine_id")) return fallback();
  const rows = yield* sql<{ readonly home_machine_id: string | null }>`
    SELECT home_machine_id FROM bot_coordinator_state WHERE bot_id = ${botId} LIMIT 1
  `;
  const recorded = rows[0]?.home_machine_id;
  if (typeof recorded !== "string" || recorded.trim().length === 0) return fallback();
  return recorded;
});

/** H's transferable bot state: profile, open Home chat and outstanding waits. Never schedules. */
const BOT_SWITCH_TRANSFER_WAITS_LIMIT = 200;

const switchTableExists = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

const readRecordString = (
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | null => {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
};

/**
 * Reads only what travels with a bot: its `bots` row, its open Home chat and its open waits. The
 * `automations` and `bot_automation_runs` tables are never read or sent, because H keeps the only
 * schedule authority and a copied schedule could fire twice.
 */
const readBotSwitchTransferHomeContext = Effect.fn(
  "BotCoordinatorSwitch.readBotSwitchTransferHomeContext",
)(function* (sql: SqlClient.SqlClient, botId: string) {
  let botProfile: BotHomeSnapshotBotProfile | undefined;
  if (yield* switchTableExists(sql, "bots")) {
    const rows = yield* sql.unsafe<Record<string, unknown>>(
      "SELECT * FROM bots WHERE bot_id = ? LIMIT 1",
      [botId],
    );
    const row = rows[0];
    if (row !== undefined) {
      const templateId = readRecordString(row, "template_id");
      const mascot = readRecordString(row, "mascot");
      const status = readRecordString(row, "status");
      const pausedAt = readRecordString(row, "paused_at");
      const kickoffStatus = readRecordString(row, "kickoff_status");
      let projectBindings: ReadonlyArray<unknown> | undefined;
      const bindingsJson = readRecordString(row, "project_bindings_json");
      if (bindingsJson !== null) {
        const decoded = decodeProjectBindingsJson(bindingsJson);
        if (Option.isSome(decoded)) projectBindings = decoded.value;
      }
      let modelPreferences: BotModelPreferences | undefined;
      const modelPreferencesJson = readRecordString(row, "model_preferences_json");
      if (modelPreferencesJson !== null) {
        const decoded = decodeBotModelPreferencesJson(modelPreferencesJson);
        if (Option.isSome(decoded) && hasBotModelPreferences(decoded.value)) {
          modelPreferences = decoded.value;
        }
      }
      botProfile = {
        name: readRecordString(row, "name") ?? botId,
        ...(templateId === null ? {} : { templateId }),
        ...(mascot === null ? {} : { mascot }),
        ...(projectBindings === undefined ? {} : { projectBindings }),
        ...(modelPreferences === undefined ? {} : { modelPreferences }),
        ...(status === null ? {} : { status }),
        ...(pausedAt === null ? {} : { pausedAt }),
        ...(kickoffStatus === null ? {} : { kickoffStatus }),
      };
    }
  }
  let homeChatId: string | undefined;
  if (yield* switchTableExists(sql, "chats")) {
    const rows = yield* sql.unsafe<{ readonly chat_id: string }>(
      "SELECT chat_id FROM chats WHERE bot_id = ? AND kind = 'home' AND status = 'open' " +
        "ORDER BY updated_at DESC, chat_id ASC LIMIT 1",
      [botId],
    );
    const chatId = rows[0]?.chat_id;
    if (typeof chatId === "string" && chatId.trim().length > 0) homeChatId = chatId;
  }
  let openWaits: ReadonlyArray<Record<string, unknown>> | undefined;
  if (yield* switchTableExists(sql, "waits")) {
    const rows = yield* sql.unsafe<Record<string, unknown>>(
      "SELECT * FROM waits WHERE bot_id = ? AND status IN ('active', 'open') " +
        `ORDER BY created_at ASC, wait_id ASC LIMIT ${BOT_SWITCH_TRANSFER_WAITS_LIMIT}`,
      [botId],
    );
    if (rows.length > 0) openWaits = rows;
  }
  return { botProfile, homeChatId, openWaits };
});

const readStoredSwitchResult = Effect.fn("BotCoordinatorSwitch.readStoredSwitchResult")(function* (
  sql: SqlClient.SqlClient,
  switchId: string,
) {
  const columns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${"bot_switch_log"})
    `;
  if (!columns.some((column) => column.name === "result_json")) return Option.none();
  const rows = yield* sql<{ readonly result_json: string | null }>`
      SELECT result_json FROM bot_switch_log WHERE switch_id = ${switchId} LIMIT 1
    `;
  const resultJson = rows[0]?.result_json;
  if (resultJson === null || resultJson === undefined) return Option.none();
  return decodeMoveBotResult(resultJson);
});

const storeSwitchResult = Effect.fn("BotCoordinatorSwitch.storeSwitchResult")(function* (
  sql: SqlClient.SqlClient,
  switchId: string,
  result: MoveBotResult,
  nowIso: string,
) {
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bot_switch_log"})
  `;
  if (!columns.some((column) => column.name === "result_json")) {
    yield* sql`ALTER TABLE bot_switch_log ADD COLUMN result_json TEXT`;
  }
  yield* sql`
    UPDATE bot_switch_log
    SET result_json = ${encodeMoveBotResult(result)},
      updated_at = ${nowIso}
    WHERE switch_id = ${switchId}
  `;
});

const probeLocalTargetForSwitch = Effect.fnUntraced(function* (
  input: {
    readonly targetMachineId: string;
    readonly botId: string;
    readonly sourceEpoch: number;
    readonly requiredTools: ReadonlyArray<string>;
    readonly requiredRepoPaths: ReadonlyArray<string>;
  },
  fallbackTransport: BotSwitchPeerTransport,
): Effect.fn.Return<PreflightChecks, BotSwitchPeerError | SqlError.SqlError> {
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderInstanceRegistry.ProviderInstanceRegistry),
  );
  if (registry === undefined) {
    // Standalone switch tests without a provider registry can still route through the injected
    // transport; production always has the registry in context.
    return yield* fallbackTransport.probeTarget(input);
  }
  const instances = yield* registry.listInstances.pipe(Effect.orElseSucceed(() => []));
  const snapshots = yield* Effect.forEach(
    instances,
    (instance) => instance.snapshot.getSnapshot.pipe(Effect.orElseSucceed(() => null)),
    { concurrency: "unbounded" },
  );
  const modelAvailable = snapshots.some(
    (snapshot) =>
      snapshot !== null &&
      snapshot.enabled &&
      snapshot.installed &&
      snapshot.status !== "error" &&
      snapshot.status !== "disabled" &&
      snapshot.auth.status !== "unauthenticated",
  );
  let repoMapped = true;
  if (input.requiredRepoPaths.length > 0) {
    const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
    const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));
    if (fileSystem === undefined || path === undefined) {
      repoMapped = false;
    } else {
      repoMapped = yield* Effect.forEach(
        input.requiredRepoPaths,
        (repoPath) =>
          fileSystem.stat(path.resolve(repoPath)).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false),
          ),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((results) => results.every(Boolean)));
    }
  }
  return {
    connected: true,
    modelAvailable,
    repoMapped,
    requiredTools: [...input.requiredTools],
    availableTools: [],
    authValid: true,
    unresolvedHomeConflicts: [],
  } satisfies PreflightChecks;
});

const recordLocalTargetReadinessBinding = (
  sql: SqlClient.SqlClient,
  input: {
    readonly machineId: string;
    readonly botId: string;
    readonly homeChatId: string;
    readonly homeThreadId: string;
    readonly expectedNewEpoch: number;
    readonly nowIso: string;
  },
) =>
  sql.withTransaction(
    Effect.gen(function* () {
      const notReady = (reason: string) =>
        new BotSwitchPeerError({
          machineId: input.machineId,
          operation: "activateLocalCoordinator",
          reason,
          code: "target_not_ready",
        });
      if (!(yield* switchTableExists(sql, "chat_bindings"))) {
        return yield* notReady("the target has no chat binding table");
      }
      const bindings = yield* sql<{ readonly generation: number; readonly thread_id: string }>`
        SELECT generation, thread_id
        FROM chat_bindings
        WHERE chat_id = ${input.homeChatId}
          AND bot_id = ${input.botId}
          AND environment_id = ${input.machineId}
          AND status = 'ready'
          AND is_current = 1
          AND trim(thread_id) <> ''
        LIMIT 1
      `;
      const chatBinding = bindings[0];
      if (chatBinding === undefined || chatBinding.thread_id !== input.homeThreadId) {
        return yield* notReady("the target Home chat is not ready at the new epoch");
      }
      if (!(yield* switchTableExists(sql, "bot_session_bindings"))) {
        return yield* notReady("the target has no bot session binding table");
      }
      const columns = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info(${"bot_session_bindings"})
      `;
      const columnNames = new Set(columns.map((column) => column.name));
      if (
        !columnNames.has("status") ||
        !columnNames.has("bot_epoch") ||
        !columnNames.has("environment_id")
      ) {
        return yield* notReady("the target session binding schema cannot prove readiness");
      }
      const revokedFilter = columnNames.has("revoked_at") ? "AND revoked_at IS NULL" : "";
      const activeQuery = `SELECT COUNT(*) AS count FROM bot_session_bindings
        WHERE bot_id = ? AND environment_id = ? AND status = 'active'
          AND bot_epoch = ? ${revokedFilter}`;
      const readCount = () =>
        sql.unsafe<{ readonly count: number }>(activeQuery, [
          input.botId,
          input.machineId,
          input.expectedNewEpoch,
        ]);
      const before = yield* readCount();
      if (Number(before[0]?.count ?? 0) === 0) {
        if (!columnNames.has("session_id")) {
          return yield* notReady("session bindings have no identity column");
        }
        const metadataRows = yield* sql<{ readonly metadata_json: string }>`
          SELECT metadata_json FROM chats WHERE chat_id = ${input.homeChatId} LIMIT 1
        `;
        let providerInstanceId = "bot-switch-readiness";
        const decodedMetadata = decodeUnknownJson(metadataRows[0]?.metadata_json ?? "{}");
        if (
          Option.isSome(decodedMetadata) &&
          typeof decodedMetadata.value === "object" &&
          decodedMetadata.value !== null &&
          !Array.isArray(decodedMetadata.value)
        ) {
          const modelSelection = (decodedMetadata.value as Record<string, unknown>)[
            "modelSelection"
          ];
          if (
            typeof modelSelection === "object" &&
            modelSelection !== null &&
            !Array.isArray(modelSelection)
          ) {
            const instanceId = (modelSelection as Record<string, unknown>)["instanceId"];
            if (typeof instanceId === "string" && instanceId.trim().length > 0) {
              providerInstanceId = instanceId;
            }
          }
        }
        const sessionId = `bot-switch-readiness:${input.botId}:${input.expectedNewEpoch}:${input.homeThreadId}`;
        const writable = [
          "bot_id",
          "session_id",
          "created_at",
          "environment_id",
          "thread_id",
          "provider_instance_id",
          "provider_session_id",
          "epoch",
          "binding_id",
          "bot_epoch",
          "role_kind",
          "control_version",
          "status",
          "revoked_at",
          "updated_at",
        ].filter((column) => columnNames.has(column));
        const values: Array<unknown> = [];
        for (const column of writable) {
          switch (column) {
            case "bot_id":
              values.push(input.botId);
              break;
            case "session_id":
            case "provider_session_id":
              values.push(sessionId);
              break;
            case "created_at":
            case "updated_at":
              values.push(input.nowIso);
              break;
            case "environment_id":
              values.push(input.machineId);
              break;
            case "thread_id":
              values.push(input.homeThreadId);
              break;
            case "provider_instance_id":
              values.push(providerInstanceId);
              break;
            case "epoch":
            case "bot_epoch":
              values.push(input.expectedNewEpoch);
              break;
            case "binding_id":
              values.push(`chat:${input.homeChatId}:g${Number(chatBinding.generation)}`);
              break;
            case "role_kind":
              values.push("conversation");
              break;
            case "control_version":
              values.push(0);
              break;
            case "status":
              values.push("active");
              break;
            default:
              values.push(null);
          }
        }
        yield* sql.unsafe(
          `INSERT OR REPLACE INTO bot_session_bindings (${writable.join(", ")}) VALUES (${writable.map(() => "?").join(", ")})`,
          values,
        );
      }
      const after = yield* readCount();
      const count = Number(after[0]?.count ?? 0);
      if (count < 1) {
        return yield* notReady("the target has no active bot session binding at the new epoch");
      }
      return count;
    }),
  );

const ensureLocalTargetHomeReady = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly botId: string;
    readonly switchId: string;
    readonly expectedNewEpoch: number;
    readonly localMachineId: string;
    readonly homeChatId?: string | undefined;
  },
  ensureChatReady: BotCoordinatorSwitchOptions["ensureLocalTargetChatReady"] | undefined,
): Effect.fn.Return<
  {
    readonly homeChatId: string;
    readonly homeThreadId: string;
    readonly activeSessionBindings: number;
  },
  BotSwitchPeerError | SqlError.SqlError
> {
  const notReady = (reason: string) =>
    new BotSwitchPeerError({
      machineId: input.localMachineId,
      operation: "activateLocalCoordinator",
      reason,
      code: "target_not_ready",
    });
  const stateRows = yield* sql<{
    readonly active_machine_id: string;
    readonly active_epoch: number;
    readonly status: string;
    readonly pending_switch_id: string | null;
  }>`
    SELECT active_machine_id, active_epoch, status, pending_switch_id
    FROM bot_coordinator_state
    WHERE bot_id = ${input.botId}
    LIMIT 1
  `;
  const state = stateRows[0];
  if (
    state === undefined ||
    state.active_machine_id !== input.localMachineId ||
    Number(state.active_epoch) !== input.expectedNewEpoch ||
    state.status !== "recovering" ||
    state.pending_switch_id !== input.switchId
  ) {
    return yield* notReady("the local target is not recovering for this switch");
  }
  let homeChatId = input.homeChatId;
  if (homeChatId === undefined) {
    const openRows = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id FROM chats
      WHERE bot_id = ${input.botId} AND kind = 'home' AND status = 'open'
      ORDER BY updated_at DESC, chat_id ASC
      LIMIT 1
    `;
    homeChatId = openRows[0]?.chat_id;
  }
  if (homeChatId === undefined || homeChatId.trim().length === 0) {
    return yield* notReady(`bot ${input.botId} has no open Home chat on this machine`);
  }
  if (ensureChatReady === undefined) {
    return yield* notReady("no conversation service is available to open the Home chat");
  }
  const ready = yield* ensureChatReady({
    botId: input.botId,
    homeChatId,
    expectedNewEpoch: input.expectedNewEpoch,
    localMachineId: input.localMachineId,
  });
  const threadId = ready.homeThreadId.trim();
  if (threadId.length === 0) {
    return yield* notReady("the Home chat has no bound thread");
  }
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const activeSessionBindings = yield* recordLocalTargetReadinessBinding(sql, {
    machineId: input.localMachineId,
    botId: input.botId,
    homeChatId: ready.homeChatId,
    homeThreadId: threadId,
    expectedNewEpoch: input.expectedNewEpoch,
    nowIso,
  });
  return {
    homeChatId: ready.homeChatId,
    homeThreadId: threadId,
    activeSessionBindings,
  };
});

const SOURCE_REACHABILITY_AUTH_STATUS_PATTERN = /\b(?:http\s*)?(?:401|403)\b/i;
const SOURCE_REACHABILITY_AUTH_TEXT_PATTERN =
  /\b(?:unauthorized|forbidden|unauthenticated|invalid[_ ]token|token[_ ]expired|auth[_ ]failed)\b/i;
// Direct-connectivity errors prove there is no listener on the source; check them before any auth
// text so a port like :40123 or a word like "authority" never looks like an auth failure.
const SOURCE_REACHABILITY_DIRECT_CONNECTIVITY_PATTERN =
  /\b(?:econnrefused|enotfound|ehostunreach|enetunreach|connection refused|connection reset|peer_unreachable|unreachable)\b/i;
const SOURCE_REACHABILITY_TRANSIENT_PATTERN =
  /\b(?:timeout|timed out|aborted|network|fetch failed|502|503|504|no usable peer link)\b/i;

type SourceProbeFailureKind = "auth" | "direct_connectivity" | "transient" | "uncertain";

const classifySourceProbeFailure = (error: BotSwitchPeerError): SourceProbeFailureKind => {
  const code = error.code?.trim().toLowerCase() ?? "";
  if (code.length > 0) {
    if (
      SOURCE_REACHABILITY_AUTH_STATUS_PATTERN.test(code) ||
      SOURCE_REACHABILITY_AUTH_TEXT_PATTERN.test(code)
    ) {
      return "auth";
    }
    if (SOURCE_REACHABILITY_DIRECT_CONNECTIVITY_PATTERN.test(code)) {
      return "direct_connectivity";
    }
  }
  const detail = `${error.reason} ${error.code ?? ""}`.toLowerCase();
  if (SOURCE_REACHABILITY_DIRECT_CONNECTIVITY_PATTERN.test(detail)) {
    return "direct_connectivity";
  }
  if (
    SOURCE_REACHABILITY_AUTH_STATUS_PATTERN.test(detail) ||
    SOURCE_REACHABILITY_AUTH_TEXT_PATTERN.test(detail)
  ) {
    return "auth";
  }
  if (SOURCE_REACHABILITY_TRANSIENT_PATTERN.test(detail)) {
    return "transient";
  }
  return "uncertain";
};

const runMoveBot = Effect.fn("BotCoordinatorSwitch.runMoveBot")(function* (
  sql: SqlClient.SqlClient,
  preflightTtlMs: number,
  defaultTransport: BotSwitchPeerTransport | undefined,
  defaultHomeSnapshot: BotHomeSnapshotShape | undefined,
  localMachineId: string | undefined,
  defaultEnsureLocalTargetChatReady: BotCoordinatorSwitchOptions["ensureLocalTargetChatReady"],
  input: MoveBotInput,
) {
  const transport = input.peerTransport ?? defaultTransport;
  const homeSnapshot = input.homeSnapshot ?? defaultHomeSnapshot;
  if (transport === undefined) {
    return yield* new BotSwitchPeerError({
      machineId: input.targetMachineId,
      operation: "moveBot",
      reason:
        "No bot switch peer transport is configured, so the target cannot be verified or receive a snapshot.",
    });
  }
  if (homeSnapshot === undefined) {
    return yield* new BotSwitchConflictError({
      botId: input.botId,
      switchId: input.switchId,
      reason: "No Bot Home snapshot service is available to export this move.",
    });
  }
  const callerNamespace =
    input.callerNamespace === undefined || input.callerNamespace.trim().length === 0
      ? "bots.sync"
      : input.callerNamespace.trim();
  const requestedClientRequestId =
    input.clientRequestId === undefined || input.clientRequestId.trim().length === 0
      ? null
      : input.clientRequestId.trim();
  const payloadDigest = computeCanonicalPayloadDigest({
    operation: MOVE_BOT_OPERATION,
    botId: input.botId,
    targetMachineId: input.targetMachineId,
    expectedEpoch: input.expectedEpoch ?? null,
    sourceOffline: input.sourceOffline === true,
    requiredTools: [...(input.requiredTools ?? [])],
    requiredRepoPaths: [...(input.requiredRepoPaths ?? [])],
  });
  const ledgerAvailable = requestedClientRequestId !== null && (yield* botRequestsTableExists(sql));
  const clientRequestId = ledgerAvailable ? requestedClientRequestId : null;
  const conflictOnReuse = (existing: BotRequestRow) =>
    new BotSwitchConflictError({
      botId: input.botId,
      switchId: input.switchId,
      reason:
        existing.payload_digest === payloadDigest
          ? "the same move request is already in progress"
          : "clientRequestId was reused with a different move request",
    });
  const replayOf = (existing: BotRequestRow): Option.Option<MoveBotResult> => {
    if (existing.payload_digest !== payloadDigest) return Option.none();
    if (existing.status !== "completed" || existing.result_json === null) return Option.none();
    return Option.map(decodeMoveBotResult(existing.result_json), (stored) => ({
      ...stored,
      replayed: true,
    }));
  };

  // A stable switchId is the idempotency anchor: inspect the prior switch before the request
  // ledger, a new reservation or any remote call. A committed/ready switch replays its result;
  // an initiated switch is reconciled below; only a terminal failed switch opens a fresh one.
  let existingSwitchRow = yield* getSwitchRow(sql, input.switchId);
  const switchMatchesInput = (row: SwitchRow) =>
    row.bot_id === input.botId &&
    row.to_machine_id === input.targetMachineId &&
    (input.expectedEpoch === undefined || Number(row.expected_epoch) === input.expectedEpoch) &&
    (Number(row.source_offline) === 1) === (input.sourceOffline === true);
  if (existingSwitchRow !== undefined) {
    if (!switchMatchesInput(existingSwitchRow)) {
      return yield* new BotSwitchConflictError({
        botId: input.botId,
        switchId: input.switchId,
        reason: "switchId already exists with a different request payload",
      });
    }
    if (existingSwitchRow.status === "ready" || existingSwitchRow.status === "committed") {
      const stored = yield* readStoredSwitchResult(sql, input.switchId);
      if (Option.isSome(stored)) return { ...stored.value, replayed: true };
    }
    if (existingSwitchRow.status === "failed") {
      yield* sql`
        DELETE FROM bot_switch_log
        WHERE switch_id = ${input.switchId} AND status = 'failed'
      `;
      if (clientRequestId !== null) {
        yield* sql`
          DELETE FROM bot_requests
          WHERE caller_namespace = ${callerNamespace}
            AND operation = ${MOVE_BOT_OPERATION}
            AND client_request_id = ${clientRequestId}
            AND status = 'in_progress'
        `;
      }
      existingSwitchRow = undefined;
    }
  }

  if (clientRequestId !== null) {
    const existing = yield* readMoveRequest(sql, callerNamespace, clientRequestId);
    if (existing !== undefined) {
      const replayed = replayOf(existing);
      if (Option.isSome(replayed)) return replayed.value;
      if (
        existingSwitchRow?.status === "initiated" &&
        existing.payload_digest === payloadDigest &&
        existing.status === "in_progress"
      ) {
        // Recover a crash-interrupted request for the same stable switch instead of refusing it.
        yield* releaseMoveRequest(sql, callerNamespace, clientRequestId);
      } else {
        return yield* conflictOnReuse(existing);
      }
    }
  }

  // A stale, non-active or same-machine request is refused before the reservation, the target
  // probe and `bot_switch_preflights`; nothing remote is contacted for a move that cannot run.
  const state = rowToCoordinatorState(yield* requireStateRow(sql, input.botId));
  const resumingInitiated =
    existingSwitchRow?.status === "initiated" &&
    state.status === "paused_switching" &&
    state.pendingSwitchId === input.switchId;
  if (existingSwitchRow?.status === "committed") {
    const committedEpoch = Number(existingSwitchRow.new_epoch ?? state.activeEpoch);
    if (
      state.status !== "recovering" ||
      state.activeMachineId !== input.targetMachineId ||
      state.pendingSwitchId !== input.switchId
    ) {
      return yield* new BotSwitchConflictError({
        botId: input.botId,
        switchId: input.switchId,
        reason: "the prior switch is committed but the coordinator is no longer recovering for it",
      });
    }
    const recordedHome = yield* readRecordedHomeAuthorityForSwitch(
      sql,
      input.botId,
      localMachineId,
    );
    const bundle = yield* homeSnapshot.exportSnapshotBundle(input.botId);
    const snapshotDigest = existingSwitchRow.snapshot_digest ?? bundle.manifest.manifestDigest;
    const targetIsLocal = localMachineId !== undefined && input.targetMachineId === localMachineId;
    let materializedDir = `${homeSnapshot.blobDir}/${input.botId}`;
    let verifiedFiles = bundle.manifest.files.length;
    if (targetIsLocal) {
      const localReady = yield* ensureLocalTargetHomeReady(
        sql,
        {
          botId: input.botId,
          switchId: input.switchId,
          expectedNewEpoch: committedEpoch,
          localMachineId: input.targetMachineId,
        },
        defaultEnsureLocalTargetChatReady,
      );
      void localReady;
    } else {
      const committed = yield* transport.commitSnapshotActivation({
        targetMachineId: input.targetMachineId,
        botId: input.botId,
        switchId: input.switchId,
        expectedEpoch: committedEpoch,
        snapshotDigest,
        ...(recordedHome === undefined ? {} : { homeMachineId: recordedHome }),
      });
      if (
        !committed.activated ||
        !committed.ready ||
        committed.activeSessionBindings < 1 ||
        committed.snapshotDigest !== snapshotDigest
      ) {
        return yield* new BotSwitchPeerError({
          machineId: input.targetMachineId,
          operation: "verifyTargetReadiness",
          reason: `Target activation is not ready at epoch ${committedEpoch} with active session bindings.`,
          code: "target_not_ready",
        });
      }
      materializedDir = committed.materializedDir || materializedDir;
      verifiedFiles = committed.verifiedFiles || verifiedFiles;
    }
    const readySwitch = yield* runMarkTargetReady(
      sql,
      input.botId,
      input.switchId,
      input.targetMachineId,
      committedEpoch,
      snapshotDigest,
    );
    const revokedSource =
      transport.revokeOldCoordinator === undefined
        ? false
        : yield* transport
            .revokeOldCoordinator({
              machineId: existingSwitchRow.from_machine_id,
              botId: input.botId,
              supersededByEpoch: committedEpoch,
              switchId: input.switchId,
              ...(recordedHome === undefined ? {} : { homeMachineId: recordedHome }),
            })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
    const finalState = rowToCoordinatorState(yield* requireStateRow(sql, input.botId));
    const preflightRow = yield* getPreflightRow(
      sql,
      input.botId,
      Number(existingSwitchRow.expected_epoch),
      input.targetMachineId,
    );
    const result = {
      replayed: true,
      botId: input.botId,
      switchId: input.switchId,
      fromMachineId: readySwitch.fromMachineId,
      toMachineId: input.targetMachineId,
      expectedEpoch: Number(existingSwitchRow.expected_epoch),
      newEpoch: committedEpoch,
      snapshotDigest,
      materializedDir,
      verifiedFiles,
      revokedSource,
      state: finalState,
      preflight: {
        ok: true,
        botId: input.botId,
        targetMachineId: input.targetMachineId,
        requiredTools:
          preflightRow === undefined ? [] : parseChecksJson(preflightRow.checks_json).requiredTools,
        checkedAt: preflightRow?.verified_at ?? readySwitch.updatedAt,
        sourceReachability: "unknown" as const,
        homeReachable: true,
        lastConfirmedAt: finalState.updatedAt,
        unresolvedActions: [],
        sourceBoundWorkers: [],
      },
    } satisfies MoveBotResult;
    yield* storeSwitchResult(
      sql,
      input.switchId,
      result,
      DateTime.formatIso(yield* DateTime.now),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Bot move reconciliation result could not be stored", {
          botId: input.botId,
          switchId: input.switchId,
          cause: error,
        }),
      ),
    );
    return result;
  }
  if (state.status !== "active" && !resumingInitiated) {
    return yield* new BotSwitchIllegalStateError({
      botId: input.botId,
      switchId: input.switchId,
      status: state.status,
      operation: "moveBot",
      reason: "a bot can only be moved while its coordinator is active",
    });
  }
  if (input.expectedEpoch !== undefined && state.activeEpoch !== input.expectedEpoch) {
    return yield* new BotEpochStaleError({
      botId: input.botId,
      machineId: input.targetMachineId,
      epoch: input.expectedEpoch,
      activeEpoch: state.activeEpoch,
      activeMachineId: state.activeMachineId,
      status: state.status,
      operation: "moveBot",
    });
  }
  if (state.activeMachineId === input.targetMachineId) {
    return yield* new BotSwitchConflictError({
      botId: input.botId,
      switchId: input.switchId,
      reason: `target machine ${input.targetMachineId} is already the active coordinator`,
    });
  }

  if (clientRequestId !== null) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const reserved = yield* sql<{ readonly client_request_id: string }>`
      INSERT INTO bot_requests (
        caller_namespace, operation, client_request_id, payload_digest, status, created_at, updated_at
      ) VALUES (
        ${callerNamespace}, ${MOVE_BOT_OPERATION}, ${clientRequestId}, ${payloadDigest},
        'in_progress', ${nowIso}, ${nowIso}
      )
      ON CONFLICT (caller_namespace, operation, client_request_id) DO NOTHING
      RETURNING client_request_id
    `;
    if (reserved.length === 0) {
      const raced = yield* readMoveRequest(sql, callerNamespace, clientRequestId);
      if (raced !== undefined) {
        const replayed = replayOf(raced);
        if (Option.isSome(replayed)) return replayed.value;
        return yield* conflictOnReuse(raced);
      }
      return yield* new BotSwitchConflictError({
        botId: input.botId,
        switchId: input.switchId,
        reason: "the move request was reserved concurrently",
      });
    }
  }

  const releaseReservation =
    clientRequestId === null
      ? Effect.void
      : releaseMoveRequest(sql, callerNamespace, clientRequestId).pipe(Effect.ignore);

  // Set once the target committed successfully: the reservation must then survive a later
  // interruption instead of inviting a re-run against the source epoch.
  let committed = false;
  let switchReady = false;
  let initiatedFlag = false;
  let targetAttempted = false;
  let fromMachineId = state.activeMachineId;
  let newEpoch = state.activeEpoch + 1;
  let targetDigest: string | undefined;
  let sourceEpoch = state.activeEpoch;
  let sourceDemotionAttempted = false;
  // Identity proves who is calling; this value proves who Home is. It rides in every switch
  // request so the target records the real Home authority instead of the caller replacing it.
  const recordedHomeMachineId = yield* readRecordedHomeAuthorityForSwitch(
    sql,
    input.botId,
    localMachineId,
  );
  const targetIsLocal = localMachineId !== undefined && input.targetMachineId === localMachineId;

  return yield* Effect.gen(function* () {
    const expectedEpoch = input.expectedEpoch ?? state.activeEpoch;
    const sourceOffline = input.sourceOffline === true;

    const probe = yield* (
      targetIsLocal
        ? probeLocalTargetForSwitch(
            {
              targetMachineId: input.targetMachineId,
              botId: input.botId,
              sourceEpoch: state.activeEpoch,
              requiredTools: [...(input.requiredTools ?? [])],
              requiredRepoPaths: [...(input.requiredRepoPaths ?? [])],
            },
            transport,
          )
        : transport.probeTarget({
            targetMachineId: input.targetMachineId,
            botId: input.botId,
            sourceEpoch: state.activeEpoch,
            requiredTools: [...(input.requiredTools ?? [])],
            requiredRepoPaths: [...(input.requiredRepoPaths ?? [])],
          })
    ).pipe(
      Effect.catchTags({
        BotSwitchPeerError: (error) =>
          Effect.fail(
            new BotPreflightFailedError({
              botId: input.botId,
              targetMachineId: input.targetMachineId,
              failures: ["peer_unreachable", error.reason],
            }),
          ),
      }),
    );
    const preflight = yield* runPreflight(
      sql,
      input.botId,
      input.targetMachineId,
      input.homeReachable === undefined ? probe : { ...probe, homeReachable: input.homeReachable },
      preflightTtlMs,
      localMachineId,
    );
    // Offline takeover trusts no stale client flag: re-check the source machine's live
    // reachability right before creating a switch at the new epoch. Anything other than a
    // confirmed unreachable source fails closed.
    if (sourceOffline) {
      if (localMachineId !== undefined && state.activeMachineId === localMachineId) {
        return yield* new BotSwitchConflictError({
          botId: input.botId,
          switchId: input.switchId,
          reason:
            "source_reachable: Source machine is local and online; refresh and run an online switch.",
        });
      }
      if (input.sourceReachability === "reachable") {
        return yield* new BotSwitchConflictError({
          botId: input.botId,
          switchId: input.switchId,
          reason:
            "source_reachable: Source machine is reachable again; refresh and run an online switch.",
        });
      }
      let sourceProbeAttempted = false;
      const uncertain = (detail: string) =>
        new BotSwitchConflictError({
          botId: input.botId,
          switchId: input.switchId,
          reason: `source_reachability_uncertain: ${detail}`,
        });
      if (
        transport.supportsMachine === undefined ||
        transport.supportsMachine(state.activeMachineId)
      ) {
        sourceProbeAttempted = true;
        const sourceProbeResult = yield* Effect.result(
          transport.probeTarget({
            targetMachineId: state.activeMachineId,
            botId: input.botId,
            sourceEpoch: state.activeEpoch,
            requiredTools: [],
            requiredRepoPaths: [],
          }),
        );
        if (sourceProbeResult._tag === "Success") {
          if (sourceProbeResult.success.connected === true) {
            if (sourceProbeResult.success.authValid === false) {
              return yield* new BotSwitchConflictError({
                botId: input.botId,
                switchId: input.switchId,
                reason:
                  "source_auth_failed: Source machine responded with invalid auth; re-authenticate or refresh before switching.",
              });
            }
            return yield* new BotSwitchConflictError({
              botId: input.botId,
              switchId: input.switchId,
              reason:
                "source_reachable: Source machine is reachable again; refresh and run an online switch.",
            });
          }
          // `connected === false` confirms the source is unreachable; allow the takeover.
        } else {
          const failureKind = classifySourceProbeFailure(sourceProbeResult.failure);
          if (failureKind === "auth") {
            return yield* uncertain(
              "Source machine check failed due to authentication; re-authenticate or refresh before switching.",
            );
          }
          const confirmedUnreachable =
            failureKind === "direct_connectivity" ||
            (input.sourceReachability === "unreachable" && failureKind === "transient");
          if (!confirmedUnreachable) {
            return yield* uncertain(
              "Source machine reachability could not be confirmed; refresh before attempting offline takeover.",
            );
          }
        }
      }
      if (!sourceProbeAttempted && input.sourceReachability !== "unreachable") {
        return yield* uncertain(
          "Source machine reachability is unknown; refresh before attempting offline takeover.",
        );
      }
    }
    const initiated = yield* runInitiateSwitch(sql, input.botId, input.targetMachineId, {
      switchId: input.switchId,
      expectedEpoch,
      sourceOffline,
    });
    initiatedFlag = true;
    fromMachineId = initiated.fromMachineId;
    sourceEpoch = initiated.expectedEpoch;
    newEpoch = initiated.expectedEpoch + 1;

    // Demote only a reachable non-H source machine's enabled schedules before prepare. H's own
    // schedule rows are never touched, and a source that cannot determine its identity fails closed.
    if (
      !sourceOffline &&
      (transport.supportsMachine === undefined || transport.supportsMachine(fromMachineId))
    ) {
      sourceDemotionAttempted = true;
      yield* transport.demoteSourceSchedules({
        machineId: fromMachineId,
        botId: input.botId,
        switchId: input.switchId,
        expectedEpoch: initiated.expectedEpoch,
      });
    }

    const bundle: BotHomeSnapshotBundle = yield* homeSnapshot.exportSnapshotBundle(input.botId);
    targetDigest = bundle.manifest.manifestDigest;
    const homeContext = yield* readBotSwitchTransferHomeContext(sql, input.botId);
    targetAttempted = true;
    const transfer = targetIsLocal
      ? {
          snapshotDigest: bundle.manifest.manifestDigest,
          materializedDir: `${homeSnapshot.blobDir}/${input.botId}`,
          verifiedFiles: bundle.manifest.files.length,
        }
      : yield* transport.transferSnapshotAndMaterialize({
          targetMachineId: input.targetMachineId,
          botId: input.botId,
          switchId: input.switchId,
          expectedNewEpoch: newEpoch,
          manifest: bundle.manifest,
          blobs: bundle.blobs,
          ...(homeContext.botProfile === undefined ? {} : { botProfile: homeContext.botProfile }),
          ...(homeContext.homeChatId === undefined ? {} : { homeChatId: homeContext.homeChatId }),
          ...(homeContext.openWaits === undefined ? {} : { openWaits: homeContext.openWaits }),
          ...(recordedHomeMachineId === undefined ? {} : { homeMachineId: recordedHomeMachineId }),
        });
    if (
      !SNAPSHOT_DIGEST_PATTERN.test(transfer.snapshotDigest) ||
      transfer.snapshotDigest !== bundle.manifest.manifestDigest
    ) {
      return yield* new BotSwitchPeerError({
        machineId: input.targetMachineId,
        operation: "verifySnapshotDigest",
        reason: `Target verified ${transfer.snapshotDigest}, but the exported manifest is ${bundle.manifest.manifestDigest}.`,
      });
    }
    let commitResult: {
      readonly activated: true;
      readonly homeChatId?: string | undefined;
      readonly homeThreadId?: string | undefined;
      readonly snapshotDigest: string;
      readonly materializedDir: string;
      readonly verifiedFiles: number;
      readonly leaseExpiresAt: number;
      readonly ready: boolean;
      readonly activeSessionBindings: number;
    };
    let committedSwitch: SwitchRecord;
    if (targetIsLocal) {
      // The target and the switch ledger share this SQLite store, so commit first (staging the
      // recovering target state), prove the local Home chat ready, then mark it ready below.
      committedSwitch = yield* runCommitSwitch(
        sql,
        input.botId,
        input.switchId,
        input.targetMachineId,
      );
      committed = true;
      const localEpoch = committedSwitch.newEpoch ?? newEpoch;
      const localReady = yield* ensureLocalTargetHomeReady(
        sql,
        {
          botId: input.botId,
          switchId: input.switchId,
          expectedNewEpoch: localEpoch,
          localMachineId: input.targetMachineId,
          ...(homeContext.homeChatId === undefined ? {} : { homeChatId: homeContext.homeChatId }),
        },
        defaultEnsureLocalTargetChatReady,
      );
      commitResult = {
        activated: true,
        homeChatId: localReady.homeChatId,
        homeThreadId: localReady.homeThreadId,
        snapshotDigest: transfer.snapshotDigest,
        materializedDir: transfer.materializedDir,
        verifiedFiles: transfer.verifiedFiles,
        leaseExpiresAt: DateTime.toEpochMillis(yield* DateTime.now) + 5 * 60 * 1000,
        ready: true,
        activeSessionBindings: localReady.activeSessionBindings,
      };
    } else {
      commitResult = yield* transport.commitSnapshotActivation({
        targetMachineId: input.targetMachineId,
        botId: input.botId,
        switchId: input.switchId,
        expectedEpoch: newEpoch,
        snapshotDigest: transfer.snapshotDigest,
        ...(recordedHomeMachineId === undefined ? {} : { homeMachineId: recordedHomeMachineId }),
      });
      if (
        !commitResult.activated ||
        !commitResult.ready ||
        commitResult.activeSessionBindings < 1 ||
        commitResult.snapshotDigest !== transfer.snapshotDigest
      ) {
        return yield* new BotSwitchPeerError({
          machineId: input.targetMachineId,
          operation: "verifyTargetReadiness",
          reason: `Target activation is not ready at epoch ${newEpoch} with active session bindings.`,
          code: "target_not_ready",
        });
      }
      committedSwitch = yield* runCommitSwitch(
        sql,
        input.botId,
        input.switchId,
        input.targetMachineId,
      );
      committed = true;
    }
    const committedEpoch = committedSwitch.newEpoch ?? newEpoch;
    const readySwitch = yield* runMarkTargetReady(
      sql,
      input.botId,
      input.switchId,
      input.targetMachineId,
      committedEpoch,
      transfer.snapshotDigest,
    );
    switchReady = true;

    const revokedSource =
      transport.revokeOldCoordinator === undefined
        ? false
        : yield* transport
            .revokeOldCoordinator({
              machineId: initiated.fromMachineId,
              botId: input.botId,
              supersededByEpoch: committedEpoch,
              switchId: input.switchId,
              ...(recordedHomeMachineId === undefined
                ? {}
                : { homeMachineId: recordedHomeMachineId }),
            })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );

    const finalState = rowToCoordinatorState(yield* requireStateRow(sql, input.botId));
    const homeChatId =
      typeof commitResult.homeChatId === "string" && commitResult.homeChatId.trim().length > 0
        ? commitResult.homeChatId
        : undefined;
    const homeThreadId =
      typeof commitResult.homeThreadId === "string" && commitResult.homeThreadId.trim().length > 0
        ? commitResult.homeThreadId
        : undefined;
    const result = {
      replayed: false,
      botId: input.botId,
      switchId: input.switchId,
      fromMachineId: initiated.fromMachineId,
      toMachineId: input.targetMachineId,
      expectedEpoch: initiated.expectedEpoch,
      newEpoch: committedEpoch,
      snapshotDigest: transfer.snapshotDigest,
      materializedDir: commitResult.materializedDir || transfer.materializedDir,
      verifiedFiles: commitResult.verifiedFiles || transfer.verifiedFiles,
      revokedSource,
      ...(homeChatId === undefined ? {} : { homeChatId }),
      ...(homeThreadId === undefined ? {} : { homeThreadId }),
      state: finalState,
      preflight,
    } satisfies MoveBotResult;
    yield* storeSwitchResult(
      sql,
      input.switchId,
      result,
      DateTime.formatIso(yield* DateTime.now),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Bot move completed but its switch replay result could not be stored", {
          botId: input.botId,
          switchId: input.switchId,
          cause: error,
        }),
      ),
    );
    void readySwitch;
    return result;
  }).pipe(
    // Every failure path compensates both sides: abort the target's activation (clearing any
    // target coordinator row), restore the source coordinator, and release an uncommitted key.
    Effect.onError(() =>
      Effect.gen(function* () {
        if (targetAttempted && !switchReady && !targetIsLocal) {
          yield* transport
            .abortSnapshotActivation({
              targetMachineId: input.targetMachineId,
              botId: input.botId,
              switchId: input.switchId,
              expectedEpoch: newEpoch,
              ...(targetDigest === undefined ? {} : { snapshotDigest: targetDigest }),
              ...(recordedHomeMachineId === undefined
                ? {}
                : { homeMachineId: recordedHomeMachineId }),
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Bot move compensation could not abort the target activation", {
                  botId: input.botId,
                  switchId: input.switchId,
                  targetMachineId: input.targetMachineId,
                  cause,
                }),
              ),
            );
        }
        if (initiatedFlag && !switchReady) {
          if (committed) {
            if (localMachineId !== undefined && fromMachineId !== localMachineId) {
              // A remote source never saw this local commit; rolling it back as active at a new
              // epoch would claim authority the source does not know. Leave it recovering on the
              // source with no stale active switch so Reconfirm surfaces cleanly instead.
              yield* runLeaveRecoveringOnRemoteSource(
                sql,
                input.botId,
                input.switchId,
                fromMachineId,
              ).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "Bot move compensation could not leave the remote source recovering",
                    {
                      botId: input.botId,
                      switchId: input.switchId,
                      fromMachineId,
                      cause,
                    },
                  ),
                ),
              );
            } else {
              yield* runRollbackSwitch(sql, input.botId, input.switchId, fromMachineId).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Bot move compensation could not roll the source switch back", {
                    botId: input.botId,
                    switchId: input.switchId,
                    cause,
                  }),
                ),
              );
            }
          } else {
            yield* runCancelSwitch(sql, input.botId, input.switchId).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Bot move compensation could not cancel the source switch", {
                  botId: input.botId,
                  switchId: input.switchId,
                  cause,
                }),
              ),
            );
          }
          if (sourceDemotionAttempted) {
            yield* transport
              .restoreSourceSchedules({
                machineId: fromMachineId,
                botId: input.botId,
                switchId: input.switchId,
                expectedEpoch: sourceEpoch,
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Bot move compensation could not restore source schedules", {
                    botId: input.botId,
                    switchId: input.switchId,
                    cause,
                  }),
                ),
              );
          }
        }
        if (!committed) yield* releaseReservation;
      }),
    ),
    Effect.tap((result) =>
      clientRequestId === null
        ? Effect.void
        : Effect.gen(function* () {
            const completedAt = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE bot_requests
              SET status = 'completed',
                result_kind = 'bot_switch',
                result_id = ${result.switchId},
                result_json = ${encodeMoveBotResult(result)},
                updated_at = ${completedAt}
              WHERE caller_namespace = ${callerNamespace}
                AND operation = ${MOVE_BOT_OPERATION}
                AND client_request_id = ${clientRequestId}
                AND payload_digest = ${payloadDigest}
                AND status = 'in_progress'
            `;
          }).pipe(
            // The move already committed here: never fail it and never delete the reservation,
            // because a re-run would move a bot that is no longer on the source epoch.
            Effect.catch((error) =>
              Effect.logWarning(
                "Bot move committed but its bot_requests row could not be completed",
                { botId: input.botId, switchId: result.switchId, cause: error },
              ),
            ),
          ),
    ),
  );
});

export interface BotCoordinatorSwitchShape {
  readonly initSchema: Effect.Effect<void, SqlError.SqlError>;
  readonly registerCoordinator: (
    botId: string,
    machineId: string,
    options?: RegisterCoordinatorOptions,
  ) => Effect.Effect<CoordinatorState, BotSwitchConflictError | SqlError.SqlError>;
  readonly getCoordinatorState: (
    botId: string,
  ) => Effect.Effect<Option.Option<CoordinatorState>, SqlError.SqlError>;
  readonly getSwitch: (
    switchId: string,
  ) => Effect.Effect<Option.Option<SwitchRecord>, SqlError.SqlError>;
  readonly getApproval: (
    approvalId: string,
  ) => Effect.Effect<Option.Option<ApprovalRecord>, SqlError.SqlError>;
  readonly getDispatch: (
    dispatchId: string,
  ) => Effect.Effect<Option.Option<DispatchRecord>, SqlError.SqlError>;
  readonly getPreflight: (
    botId: string,
    sourceEpoch: number,
    targetMachineId: string,
  ) => Effect.Effect<Option.Option<SwitchPreflightRecord>, SqlError.SqlError>;
  readonly preflight: (
    botId: string,
    targetMachineId: string,
    probe: PreflightProbe,
  ) => Effect.Effect<
    PreflightReport,
    BotCoordinatorNotFoundError | BotPreflightFailedError | SqlError.SqlError
  >;
  readonly initiateSwitch: (
    botId: string,
    targetMachineId: string,
    options: InitiateSwitchOptions,
  ) => Effect.Effect<
    SwitchRecord,
    | BotCoordinatorNotFoundError
    | BotSwitchConflictError
    | BotSwitchIllegalStateError
    | BotEpochStaleError
    | BotPreflightFailedError
    | SqlError.SqlError
  >;
  readonly commitSwitch: (
    botId: string,
    switchId: string,
    targetMachineId: string,
  ) => Effect.Effect<
    SwitchRecord,
    | BotCoordinatorNotFoundError
    | BotSwitchNotFoundError
    | BotSwitchConflictError
    | BotSwitchIllegalStateError
    | BotEpochStaleError
    | BotPreflightFailedError
    | SqlError.SqlError
  >;
  readonly markTargetReady: (
    botId: string,
    switchId: string,
    machineId: string,
    epoch: number,
    snapshotDigest: string,
  ) => Effect.Effect<
    SwitchRecord,
    | BotCoordinatorNotFoundError
    | BotSwitchNotFoundError
    | BotSwitchConflictError
    | BotSwitchIllegalStateError
    | BotEpochStaleError
    | BotPreflightFailedError
    | SqlError.SqlError
  >;
  readonly cancelSwitch: (
    botId: string,
    switchId: string,
  ) => Effect.Effect<
    SwitchRecord,
    | BotCoordinatorNotFoundError
    | BotSwitchNotFoundError
    | BotSwitchConflictError
    | BotSwitchIllegalStateError
    | BotEpochStaleError
    | SqlError.SqlError
  >;
  readonly abortSwitch: (
    botId: string,
    switchId: string,
  ) => Effect.Effect<
    SwitchRecord,
    | BotCoordinatorNotFoundError
    | BotSwitchNotFoundError
    | BotSwitchConflictError
    | BotSwitchIllegalStateError
    | BotEpochStaleError
    | SqlError.SqlError
  >;
  readonly rollbackSwitch: (
    botId: string,
    switchId: string,
    restoreMachineId?: string,
  ) => Effect.Effect<
    SwitchRecord,
    | BotCoordinatorNotFoundError
    | BotSwitchNotFoundError
    | BotSwitchConflictError
    | BotSwitchIllegalStateError
    | BotEpochStaleError
    | SqlError.SqlError
  >;
  /** Revives a `recovering` coordinator onto a verified machine at a new epoch; never touches an active bot. */
  readonly reconfirmCoordinator: (
    input: ReconfirmCoordinatorInput,
  ) => Effect.Effect<
    CoordinatorState,
    | BotCoordinatorNotFoundError
    | BotSwitchIllegalStateError
    | BotSwitchConflictError
    | BotEpochStaleError
    | BotPreflightFailedError
    | SqlError.SqlError
  >;
  /** None when no peer transport is configured for the target; Some carries its live probe. */
  readonly probePeerTarget: (
    input: ProbePeerTargetInput,
  ) => Effect.Effect<Option.Option<PreflightChecks>, SqlError.SqlError>;
  /** Probes, pauses, transfers the Home bundle, commits, and marks the target ready. */
  readonly moveBot: (
    input: MoveBotInput,
  ) => Effect.Effect<
    MoveBotResult,
    | BotSwitchPeerError
    | BotCoordinatorNotFoundError
    | BotSwitchNotFoundError
    | BotSwitchConflictError
    | BotSwitchIllegalStateError
    | BotEpochStaleError
    | BotPreflightFailedError
    | BotHomeConflictUnresolvedError
    | BotHomeDigestMismatchError
    | BotHomeInvalidPathError
    | PlatformError.PlatformError
    | SqlError.SqlError
  >;
  readonly assertCoordinatorAuthorized: (
    botId: string,
    machineId: string,
    epoch: number,
  ) => Effect.Effect<void, BotEpochStaleError | SqlError.SqlError>;
  readonly recordInflightAction: (
    botId: string,
    actionId: string,
    machineId: string,
    epoch: number,
    description: string,
  ) => Effect.Effect<
    InflightActionRecord,
    BotEpochStaleError | BotInflightActionConflictError | SqlError.SqlError
  >;
  readonly createApproval: (
    botId: string,
    approvalId: string,
    machineId: string,
    epoch: number,
    payload: unknown,
  ) => Effect.Effect<
    ApprovalRecord,
    BotEpochStaleError | BotApprovalConflictError | SqlError.SqlError
  >;
  readonly commitApproval: (
    botId: string,
    approvalId: string,
    machineId: string,
    epoch: number,
    decision: "approved" | "rejected",
  ) => Effect.Effect<
    ApprovalRecord,
    BotEpochStaleError | BotApprovalNotFoundError | BotApprovalConflictError | SqlError.SqlError
  >;
  readonly dispatchAction: (
    botId: string,
    dispatchId: string,
    machineId: string,
    epoch: number,
    payload: unknown,
  ) => Effect.Effect<
    DispatchRecord,
    BotEpochStaleError | BotDispatchConflictError | SqlError.SqlError
  >;
}

export class BotCoordinatorSwitch extends Context.Service<
  BotCoordinatorSwitch,
  BotCoordinatorSwitchShape
>()("t3/bots/sync/BotCoordinatorSwitch") {}

export const layerWithOptions = (
  options?: BotCoordinatorSwitchOptions,
): Layer.Layer<BotCoordinatorSwitch, SqlError.SqlError, SqlClient.SqlClient> => {
  const preflightTtlMs =
    options?.preflightTtlMs !== undefined &&
    Number.isFinite(options.preflightTtlMs) &&
    options.preflightTtlMs > 0
      ? Math.floor(options.preflightTtlMs)
      : DEFAULT_PREFLIGHT_TTL_MS;
  return Layer.effect(
    BotCoordinatorSwitch,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const initSchema = initBotCoordinatorSchema.pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      yield* initSchema;
      const lockOption = yield* Effect.serviceOption(BotSwitchAuthorityLock);
      const withLock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Option.isSome(lockOption) ? lockOption.value.withLock(effect) : effect;
      const cancelSwitchWithTargetCleanup = Effect.fnUntraced(function* (
        botId: string,
        switchId: string,
      ) {
        const cancelled = yield* runCancelSwitch(sql, botId, switchId);
        const transport = options?.peerTransport;
        const localMachineId = options?.localMachineId;
        if (
          transport !== undefined &&
          localMachineId !== undefined &&
          cancelled.toMachineId !== localMachineId
        ) {
          const targetMachineId = cancelled.toMachineId;
          const targetEpoch = cancelled.newEpoch ?? cancelled.expectedEpoch + 1;
          const aborted = yield* transport
            .abortSnapshotActivation({
              targetMachineId,
              botId,
              switchId,
              expectedEpoch: targetEpoch,
            })
            .pipe(
              Effect.map((result) => ({ ok: true as const, result })),
              Effect.catch((error) =>
                Effect.logWarning(
                  "Bot switch cancel could not abort the target activation; the target may still be active",
                  { botId, switchId, targetMachineId, targetEpoch, cause: error },
                ).pipe(Effect.as({ ok: false as const })),
              ),
            );
          if (!aborted.ok || aborted.result.clearedCoordinator !== true) {
            if (transport.revokeOldCoordinator !== undefined) {
              yield* transport
                .revokeOldCoordinator({
                  machineId: targetMachineId,
                  botId,
                  supersededByEpoch: targetEpoch + 1,
                  switchId,
                })
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning(
                      "Bot switch cancel could not revoke the target coordinator; the target may still be active",
                      {
                        botId,
                        switchId,
                        targetMachineId,
                        targetEpoch,
                        cause: error,
                      },
                    ),
                  ),
                );
            } else if (!aborted.ok) {
              yield* Effect.logWarning(
                "Bot switch cancel left the target activation unreconciled: no revoke transport is configured; verify the target is not active",
                { botId, switchId, targetMachineId, targetEpoch },
              );
            }
          }
        }
        return cancelled;
      });
      return BotCoordinatorSwitch.of({
        initSchema,
        registerCoordinator: Effect.fn("BotCoordinatorSwitch.registerCoordinator")(
          (botId: string, machineId: string, options?: RegisterCoordinatorOptions) =>
            withLock(runRegisterCoordinator(sql, botId, machineId, options?.initialEpoch ?? 1)),
        ),
        getCoordinatorState: Effect.fn("BotCoordinatorSwitch.getCoordinatorState")(
          (botId: string) =>
            getStateRow(sql, botId).pipe(
              Effect.map((row) => Option.map(Option.fromUndefinedOr(row), rowToCoordinatorState)),
            ),
        ),
        getSwitch: Effect.fn("BotCoordinatorSwitch.getSwitch")((switchId: string) =>
          getSwitchRow(sql, switchId).pipe(
            Effect.map((row) => Option.map(Option.fromUndefinedOr(row), rowToSwitch)),
          ),
        ),
        getApproval: Effect.fn("BotCoordinatorSwitch.getApproval")((approvalId: string) =>
          getApprovalRow(sql, approvalId).pipe(
            Effect.map((row) => Option.map(Option.fromUndefinedOr(row), rowToApproval)),
          ),
        ),
        getDispatch: Effect.fn("BotCoordinatorSwitch.getDispatch")((dispatchId: string) =>
          getDispatchRow(sql, dispatchId).pipe(
            Effect.map((row) => Option.map(Option.fromUndefinedOr(row), rowToDispatch)),
          ),
        ),
        getPreflight: Effect.fn("BotCoordinatorSwitch.getPreflight")(
          (botId: string, sourceEpoch: number, targetMachineId: string) =>
            getPreflightRow(sql, botId, sourceEpoch, targetMachineId).pipe(
              Effect.map((row) => Option.map(Option.fromUndefinedOr(row), rowToPreflight)),
            ),
        ),
        preflight: Effect.fn("BotCoordinatorSwitch.preflight")(
          (botId: string, targetMachineId: string, probe: PreflightProbe) =>
            runPreflight(
              sql,
              botId,
              targetMachineId,
              probe,
              preflightTtlMs,
              options?.localMachineId,
            ),
        ),
        initiateSwitch: Effect.fn("BotCoordinatorSwitch.initiateSwitch")(
          (botId: string, targetMachineId: string, options: InitiateSwitchOptions) =>
            withLock(runInitiateSwitch(sql, botId, targetMachineId, options)),
        ),
        commitSwitch: Effect.fn("BotCoordinatorSwitch.commitSwitch")(
          (botId: string, switchId: string, targetMachineId: string) =>
            withLock(runCommitSwitch(sql, botId, switchId, targetMachineId)),
        ),
        markTargetReady: Effect.fn("BotCoordinatorSwitch.markTargetReady")(
          (
            botId: string,
            switchId: string,
            machineId: string,
            epoch: number,
            snapshotDigest: string,
          ) => withLock(runMarkTargetReady(sql, botId, switchId, machineId, epoch, snapshotDigest)),
        ),
        cancelSwitch: Effect.fn("BotCoordinatorSwitch.cancelSwitch")(
          (botId: string, switchId: string) =>
            withLock(cancelSwitchWithTargetCleanup(botId, switchId)),
        ),
        abortSwitch: Effect.fn("BotCoordinatorSwitch.abortSwitch")(
          (botId: string, switchId: string) =>
            withLock(cancelSwitchWithTargetCleanup(botId, switchId)),
        ),
        rollbackSwitch: Effect.fn("BotCoordinatorSwitch.rollbackSwitch")(
          (botId: string, switchId: string, restoreMachineId?: string) =>
            withLock(runRollbackSwitch(sql, botId, switchId, restoreMachineId)),
        ),
        reconfirmCoordinator: Effect.fn("BotCoordinatorSwitch.reconfirmCoordinator")(
          (input: ReconfirmCoordinatorInput) => withLock(runReconfirmCoordinator(sql, input)),
        ),
        probePeerTarget: Effect.fn("BotCoordinatorSwitch.probePeerTarget")(
          (input: ProbePeerTargetInput) => runProbePeerTarget(sql, options?.peerTransport, input),
        ),
        moveBot: Effect.fn("BotCoordinatorSwitch.moveBot")((input: MoveBotInput) =>
          withLock(
            runMoveBot(
              sql,
              preflightTtlMs,
              options?.peerTransport,
              options?.homeSnapshot,
              options?.localMachineId,
              options?.ensureLocalTargetChatReady,
              input,
            ),
          ),
        ),
        assertCoordinatorAuthorized: Effect.fn("BotCoordinatorSwitch.assertCoordinatorAuthorized")(
          (botId: string, machineId: string, epoch: number) =>
            assertAuthorizedWithSql(sql, botId, machineId, epoch, "authorize"),
        ),
        recordInflightAction: Effect.fn("BotCoordinatorSwitch.recordInflightAction")(
          (
            botId: string,
            actionId: string,
            machineId: string,
            epoch: number,
            description: string,
          ) => runRecordInflightAction(sql, botId, actionId, machineId, epoch, description),
        ),
        createApproval: Effect.fn("BotCoordinatorSwitch.createApproval")(
          (botId: string, approvalId: string, machineId: string, epoch: number, payload: unknown) =>
            runCreateApproval(sql, botId, approvalId, machineId, epoch, payload),
        ),
        commitApproval: Effect.fn("BotCoordinatorSwitch.commitApproval")(
          (
            botId: string,
            approvalId: string,
            machineId: string,
            epoch: number,
            decision: "approved" | "rejected",
          ) => runCommitApproval(sql, botId, approvalId, machineId, epoch, decision),
        ),
        dispatchAction: Effect.fn("BotCoordinatorSwitch.dispatchAction")(
          (botId: string, dispatchId: string, machineId: string, epoch: number, payload: unknown) =>
            runDispatchAction(sql, botId, dispatchId, machineId, epoch, payload),
        ),
      });
    }),
  );
};

export const layer = layerWithOptions();

export const getCoordinatorState = (sql: SqlClient.SqlClient, botId: string) =>
  getStateRow(sql, botId).pipe(
    Effect.map((row) => Option.map(Option.fromUndefinedOr(row), rowToCoordinatorState)),
  );
