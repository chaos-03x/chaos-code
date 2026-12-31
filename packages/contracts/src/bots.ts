import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import {
  BotId,
  BotMemoryPath,
  BotOfferId,
  BotOfferName,
  BotOfferPurpose,
  BotOfferState,
  BotOfferTemplateId,
  BotWorkerControlState,
  BotItemAssigneeKind as BotItemAssigneeKindSchema,
  BotItemHandoffStatus as BotItemHandoffStatusSchema,
  BotItemLegacyAlias as BotItemLegacyAliasSchema,
  BotItemAssignmentEvent as BotItemAssignmentEventSchema,
} from "./botMcp.ts";
export {
  BotItemAssigneeKind,
  BotItemHandoffStatus,
  BotItemLegacyAlias,
  BotItemAssignmentEvent,
  BotItemReassignTarget,
  BotWebhookReachability,
  BotWebhookView,
} from "./botMcp.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestratorMcpClientRequestId } from "./orchestratorMcp.ts";

export const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type BotName = typeof BotName.Type;

/** Same idempotency key codec as agent tool calls, so retries dedupe on the server. */
export const BotClientRequestId = OrchestratorMcpClientRequestId;
export type BotClientRequestId = typeof BotClientRequestId.Type;

export const BotStatus = Schema.Literals(["active", "paused", "archived"]);
export type BotStatus = typeof BotStatus.Type;

export const BotFolderId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotFolderId = typeof BotFolderId.Type;

export const BotFolderView = Schema.Struct({
  folderId: BotFolderId,
  name: TrimmedNonEmptyString,
  position: NonNegativeInt,
  collapsed: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotFolderView = typeof BotFolderView.Type;

export const BotSummary = Schema.Struct({
  id: BotId,
  name: BotName,
  status: BotStatus,
  mascot: Schema.optionalKey(TrimmedNonEmptyString),
  line: Schema.optionalKey(Schema.String),
  templateId: Schema.optionalKey(TrimmedNonEmptyString),
  /** Explicit manual sidebar position; bots without one follow positioned bots in stream order. */
  position: Schema.optionalKey(NonNegativeInt),
  pinned: Schema.optionalKey(Schema.Boolean),
  folderId: Schema.optionalKey(Schema.NullOr(BotFolderId)),
  needsYou: NonNegativeInt,
  working: NonNegativeInt,
  unreadCount: Schema.optionalKey(NonNegativeInt),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotSummary = typeof BotSummary.Type;

export const BotProfile = Schema.Struct({
  id: BotId,
  name: BotName,
  status: BotStatus,
  mascot: Schema.optionalKey(TrimmedNonEmptyString),
  line: Schema.optionalKey(Schema.String),
  templateId: Schema.optionalKey(TrimmedNonEmptyString),
  projectIds: Schema.Array(ProjectId),
  defaultMachine: Schema.NullOr(TrimmedNonEmptyString),
  position: Schema.optionalKey(NonNegativeInt),
  pinned: Schema.optionalKey(Schema.Boolean),
  folderId: Schema.optionalKey(Schema.NullOr(BotFolderId)),
  activeEpoch: PositiveInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotProfile = typeof BotProfile.Type;

export const BotCreateInput = Schema.Struct({
  name: Schema.optionalKey(BotName).annotate({
    description: "Omit to use the template name or a numbered default.",
  }),
  mascot: Schema.optionalKey(TrimmedNonEmptyString),
  /** Omit for a blank bot; otherwise the template to create from. */
  templateId: Schema.optionalKey(TrimmedNonEmptyString),
  projectIds: Schema.optionalKey(Schema.Array(ProjectId)),
  defaultMachine: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  /** IANA time zone of the device that created the bot; omitted legacy callers get UTC. */
  timeZone: Schema.optionalKey(TrimmedNonEmptyString),
  /** An optional first goal, carried into the first-run kickoff and the Home chat. */
  goal: Schema.optionalKey(Schema.String),
  /** Optional initial SOUL.md content, written once during creation. */
  soulContent: Schema.optionalKey(Schema.String),
  /** Preferred execution environment; this server opens the chat when it is the local one. */
  preferredEnvironmentId: Schema.optionalKey(EnvironmentId),
  /** Model the Home chat should launch with; omitted, the server picks its default. */
  modelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  clientRequestId: Schema.optionalKey(BotClientRequestId),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  botId: BotId,
  name: Schema.optionalKey(BotName),
  status: Schema.optionalKey(BotStatus),
  mascot: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  projectIds: Schema.optionalKey(Schema.Array(ProjectId)),
  defaultMachine: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  position: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  pinned: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  folderId: Schema.optionalKey(Schema.NullOr(BotFolderId)),
  /** Omit to keep the saved Bot default; null clears it back to the environment default. */
  botDefaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  /** Omit to keep the saved Worker default; null clears it back to caller inheritance. */
  workerDefaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  clientRequestId: Schema.optionalKey(BotClientRequestId),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotChatKind = Schema.Literals(["home", "side", "automation", "external", "group"]);
export type BotChatKind = typeof BotChatKind.Type;

export const BotChatStatus = Schema.Literals(["open", "archived", "closed"]);
export type BotChatStatus = typeof BotChatStatus.Type;

export const BotChatRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  kind: BotChatKind,
  title: Schema.NullOr(Schema.String),
  status: BotChatStatus,
  parentChatId: Schema.NullOr(TrimmedNonEmptyString),
  createdEpoch: PositiveInt,
  unreadCount: NonNegativeInt,
  lastMessageAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  lastReadAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  closedAt: Schema.NullOr(IsoDateTime),
  /** The current native T3 thread, when this chat has been bound. Optional for old rows. */
  environmentId: Schema.optionalKey(Schema.NullOr(EnvironmentId)),
  threadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  /** Native binding generation of the current (or newest) thread. */
  generation: Schema.optionalKey(Schema.Int),
  locationState: Schema.optionalKey(Schema.Literals(["preparing", "ready", "failed", "closed"])),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotChatRecord = typeof BotChatRecord.Type;

export const BotMemoryRevisionKind = Schema.Literals(["write", "revert"]);
export type BotMemoryRevisionKind = typeof BotMemoryRevisionKind.Type;

export const BotMemoryRevisionSummary = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  kind: BotMemoryRevisionKind,
  digest: TrimmedNonEmptyString,
  epoch: PositiveInt,
  revertedFromRevision: Schema.NullOr(PositiveInt),
  createdAt: IsoDateTime,
});
export type BotMemoryRevisionSummary = typeof BotMemoryRevisionSummary.Type;

export const BotHomeFileView = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: NonNegativeInt,
  content: Schema.NullOr(Schema.String),
  sha256: TrimmedNonEmptyString,
  bytes: NonNegativeInt,
  updatedAt: Schema.NullOr(IsoDateTime),
  epoch: PositiveInt,
});
export type BotHomeFileView = typeof BotHomeFileView.Type;

export const BotItemStatus = Schema.Literals(["open", "waiting", "needs_you", "done", "cancelled"]);
export type BotItemStatus = typeof BotItemStatus.Type;

export const BotNeedKind = Schema.Literals([
  "decision",
  "approval",
  "owner_action",
  "waiting_chat",
  "connector_sign_in",
]);
export type BotNeedKind = typeof BotNeedKind.Type;

export const BotNeedSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  kind: BotNeedKind,
  title: Schema.String,
  chatId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  itemId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  /** Passive external waits (CI, timers) stay visible but never count toward the badge. */
  passive: Schema.optionalKey(Schema.Boolean),
  /** Shared login root cause; sign-in needs with the same key count once. */
  rootLoginKey: Schema.optionalKey(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});
export type BotNeedSummary = typeof BotNeedSummary.Type;

export const BotItemSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  number: PositiveInt,
  chatId: Schema.NullOr(TrimmedNonEmptyString),
  title: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  doneMeans: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: BotItemStatus,
  version: PositiveInt,
  snoozedUntil: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  closeNote: Schema.optionalKey(Schema.NullOr(Schema.String)),
  lastActivityAt: IsoDateTime,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  closedAt: Schema.NullOr(IsoDateTime),
  assigneeKind: Schema.optionalKey(BotItemAssigneeKindSchema),
  assignmentVersion: Schema.optionalKey(NonNegativeInt),
  handoffStatus: Schema.optionalKey(BotItemHandoffStatusSchema),
  handoffError: Schema.optionalKey(Schema.NullOr(Schema.String)),
  legacyAliases: Schema.optionalKey(Schema.Array(BotItemLegacyAliasSchema)),
  assignmentEvents: Schema.optionalKey(Schema.Array(BotItemAssignmentEventSchema)),
});
export type BotItemSummary = typeof BotItemSummary.Type;

export const BotItemCommentAuthorKind = Schema.Literals(["owner", "bot", "worker", "system"]);
export type BotItemCommentAuthorKind = typeof BotItemCommentAuthorKind.Type;

export const BotItemComment = Schema.Struct({
  id: TrimmedNonEmptyString,
  itemId: TrimmedNonEmptyString,
  authorKind: BotItemCommentAuthorKind,
  authorId: Schema.NullOr(TrimmedNonEmptyString),
  body: Schema.String,
  createdAt: IsoDateTime,
});
export type BotItemComment = typeof BotItemComment.Type;

export const BotWaitStatus = Schema.Literals(["active", "resolved", "cancelled", "expired"]);
export type BotWaitStatus = typeof BotWaitStatus.Type;

export const BotWaitSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  chatId: Schema.NullOr(TrimmedNonEmptyString),
  itemId: Schema.NullOr(TrimmedNonEmptyString),
  kind: TrimmedNonEmptyString,
  reason: Schema.String,
  status: BotWaitStatus,
  dueAt: Schema.NullOr(IsoDateTime),
  resolution: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type BotWaitSummary = typeof BotWaitSummary.Type;

/** `BotWorkerControlState` lives in `botMcp.ts`; redefining it here duplicated the export. */
export const BotWorkerStatus = Schema.Literals([
  "running",
  "waiting",
  "needs_you",
  "completed",
  "failed",
  "cancelled",
]);
export type BotWorkerStatus = typeof BotWorkerStatus.Type;

export const BotWorkerSummary = Schema.Struct({
  botId: BotId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  controlState: BotWorkerControlState,
  controlVersion: NonNegativeInt,
  status: BotWorkerStatus,
  updatedAt: Schema.optionalKey(IsoDateTime),
});
export type BotWorkerSummary = typeof BotWorkerSummary.Type;

export const BotAutomationRunStatus = Schema.Literals([
  "never",
  "scheduled",
  "claimed",
  "running",
  "succeeded",
  "completed",
  "failed",
  "skipped",
  "cancelled",
]);
export type BotAutomationRunStatus = typeof BotAutomationRunStatus.Type;

export const BotAutomationSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  name: TrimmedNonEmptyString,
  /** Null for event-driven automations without a schedule. */
  schedule: Schema.NullOr(TrimmedNonEmptyString),
  timeZone: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  lastStatus: BotAutomationRunStatus,
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunAt: Schema.NullOr(IsoDateTime),
});
export type BotAutomationSummary = typeof BotAutomationSummary.Type;

export const BotTemplateCategory = Schema.Literals([
  "coding",
  "releases",
  "support",
  "planning",
  "ops",
  "personal",
]);
export type BotTemplateCategory = typeof BotTemplateCategory.Type;

export const BotTemplateSchedulePreview = Schema.Struct({
  when: Schema.String,
  what: Schema.String,
});
export type BotTemplateSchedulePreview = typeof BotTemplateSchedulePreview.Type;

export const BotTemplateSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  category: BotTemplateCategory,
  name: TrimmedNonEmptyString,
  line: Schema.String,
  mascot: TrimmedNonEmptyString,
  skills: Schema.Array(TrimmedNonEmptyString),
  connectors: Schema.Array(TrimmedNonEmptyString),
  scheduleCount: NonNegativeInt,
  /** What a bot made from the template does in its first chat; omitted by older hosts. */
  firstChat: Schema.optionalKey(Schema.String),
  /** Paused schedule previews (when and what only, never raw rrules or prompts); omitted by older hosts. */
  schedules: Schema.optionalKey(Schema.Array(BotTemplateSchedulePreview)),
  /** Plain-language setup still needed; omitted when none or by older hosts. */
  needsSetup: Schema.optionalKey(Schema.String),
});
export type BotTemplateSummary = typeof BotTemplateSummary.Type;

export const BotConnectorPlatform = Schema.Literals(["telegram", "lark", "slack", "discord"]);
export type BotConnectorPlatform = typeof BotConnectorPlatform.Type;

export const BotOfferIssueCode = Schema.Literals([
  "invalid_name",
  "invalid_purpose",
  "template_missing",
  "template_invalid",
  "name_taken",
  "destination_unavailable",
]);
export type BotOfferIssueCode = typeof BotOfferIssueCode.Type;

export const BotOfferIssue = Schema.Struct({
  code: BotOfferIssueCode,
  field: Schema.NullOr(TrimmedNonEmptyString),
  message: Schema.String,
});
export type BotOfferIssue = typeof BotOfferIssue.Type;

export const BotOfferProposalView = Schema.Struct({
  name: BotOfferName,
  purpose: BotOfferPurpose,
  templateId: Schema.NullOr(BotOfferTemplateId),
});
export type BotOfferProposalView = typeof BotOfferProposalView.Type;

export const BotOfferTemplateView = Schema.Struct({
  templateId: BotOfferTemplateId,
  name: TrimmedNonEmptyString,
  line: Schema.String,
  firstChat: Schema.NullOr(Schema.String),
  needsSetup: Schema.NullOr(Schema.String),
  skills: Schema.Array(TrimmedNonEmptyString),
  schedules: Schema.Array(
    Schema.Struct({
      when: Schema.String,
      what: Schema.String,
    }),
  ),
});
export type BotOfferTemplateView = typeof BotOfferTemplateView.Type;

export const BotOfferDestinationView = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
});
export type BotOfferDestinationView = typeof BotOfferDestinationView.Type;

export const BotOfferView = Schema.Struct({
  offerId: BotOfferId,
  proposer: Schema.Struct({
    botId: BotId,
    botName: BotOfferName,
    chatId: TrimmedNonEmptyString,
    threadId: ThreadId,
  }),
  state: BotOfferState,
  proposal: BotOfferProposalView,
  destination: BotOfferDestinationView,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  createdBotId: Schema.NullOr(BotId),
  createdBotExists: Schema.Boolean,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type BotOfferView = typeof BotOfferView.Type;

export const BotOfferPreviewProposalView = Schema.Struct({
  name: Schema.String,
  purpose: Schema.String,
  templateId: Schema.NullOr(BotOfferTemplateId),
});
export type BotOfferPreviewProposalView = typeof BotOfferPreviewProposalView.Type;

export const BotOfferPreviewView = Schema.Struct({
  offerId: BotOfferId,
  state: BotOfferState,
  proposal: BotOfferPreviewProposalView,
  template: Schema.NullOr(BotOfferTemplateView),
  destination: BotOfferDestinationView,
  issues: Schema.Array(BotOfferIssue),
  previewDigest: Schema.NullOr(TrimmedNonEmptyString),
  canConfirm: Schema.Boolean,
});
export type BotOfferPreviewView = typeof BotOfferPreviewView.Type;

export const LarkRegion = Schema.Literals(["feishu", "lark"]);
export type LarkRegion = typeof LarkRegion.Type;

export const LarkConnectionMode = Schema.Literals(["webhook", "long_connection"]);
export type LarkConnectionMode = typeof LarkConnectionMode.Type;

export const LarkWsConnectionState = Schema.Literals([
  "connecting",
  "connected",
  "reconnecting",
  "disconnected",
  "failed",
]);
export type LarkWsConnectionState = typeof LarkWsConnectionState.Type;

export const LarkWsFailureReason = Schema.Literals(["auth_error", "config_error", "other"]);
export type LarkWsFailureReason = typeof LarkWsFailureReason.Type;

export const LarkGroupMsgStatus = Schema.Literals([
  "active",
  "pending_admin",
  "missing",
  "unknown",
]);
export type LarkGroupMsgStatus = typeof LarkGroupMsgStatus.Type;

/** UI-safe Lark status; credentials and registration device codes never appear here. */
export const BotConnectorLarkStatus = Schema.Struct({
  region: LarkRegion,
  connectionMode: LarkConnectionMode,
  wsState: LarkWsConnectionState,
  wsFailureReason: Schema.optionalKey(LarkWsFailureReason),
  wsFailureDetail: Schema.optionalKey(Schema.String),
  botOpenId: Schema.optionalKey(Schema.String),
  botName: Schema.optionalKey(Schema.String),
  tenantName: Schema.optionalKey(Schema.String),
  ownerOpenId: Schema.optionalKey(Schema.String),
  ownerName: Schema.optionalKey(Schema.String),
  groupMsgStatus: Schema.optionalKey(LarkGroupMsgStatus),
  appEnabled: Schema.optionalKey(Schema.Boolean),
  canSendReplies: Schema.optionalKey(Schema.Boolean),
  pairingCode: Schema.optionalKey(Schema.String),
});
export type BotConnectorLarkStatus = typeof BotConnectorLarkStatus.Type;

export const BotConnectorChannelLifecycleState = Schema.Literals([
  "disconnected",
  "idle",
  "connecting",
  "connected",
  "reconnecting",
  "failed",
  "stopped",
]);
export type BotConnectorChannelLifecycleState = typeof BotConnectorChannelLifecycleState.Type;

export const BotConnectorSlackConnection = Schema.Struct({
  appId: Schema.optionalKey(Schema.String),
  numConnections: Schema.optionalKey(NonNegativeInt),
  approximateConnectionTimeSeconds: Schema.optionalKey(Schema.Number),
});
export type BotConnectorSlackConnection = typeof BotConnectorSlackConnection.Type;

/** UI-safe Slack Socket Mode status; tokens and transient Socket Mode URLs never appear here. */
export const BotConnectorSlackStatus = Schema.Struct({
  state: BotConnectorChannelLifecycleState,
  reconnectAttempts: NonNegativeInt,
  nextRetryDelayMs: Schema.optionalKey(NonNegativeInt),
  lastConnectedAt: Schema.optionalKey(Schema.String),
  lastEventAt: Schema.optionalKey(Schema.String),
  lastError: Schema.optionalKey(Schema.String),
  lastDisconnectReason: Schema.optionalKey(Schema.String),
  connection: Schema.optionalKey(BotConnectorSlackConnection),
  appTokenConfigured: Schema.Boolean,
  botTokenConfigured: Schema.Boolean,
});
export type BotConnectorSlackStatus = typeof BotConnectorSlackStatus.Type;

/** UI-safe Discord Gateway status; bot tokens never appear here. */
export const BotConnectorDiscordStatus = Schema.Struct({
  state: BotConnectorChannelLifecycleState,
  reconnectAttempts: NonNegativeInt,
  nextRetryDelayMs: Schema.optionalKey(NonNegativeInt),
  hasSession: Schema.Boolean,
  resumeAvailable: Schema.Boolean,
  botUserId: Schema.optionalKey(Schema.String),
  lastConnectedAt: Schema.optionalKey(Schema.String),
  lastEventAt: Schema.optionalKey(Schema.String),
  lastError: Schema.optionalKey(Schema.String),
  botTokenConfigured: Schema.Boolean,
});
export type BotConnectorDiscordStatus = typeof BotConnectorDiscordStatus.Type;

export const BotConnectorState = Schema.Literals([
  "connected",
  "needs_sign_in",
  "error",
  "revoked",
  "pending",
]);
export type BotConnectorState = typeof BotConnectorState.Type;

export const BotConnectorStatusSummary = Schema.Struct({
  platform: BotConnectorPlatform,
  accountId: TrimmedNonEmptyString,
  state: BotConnectorState,
  lastError: Schema.optionalKey(Schema.String),
});
export type BotConnectorStatusSummary = typeof BotConnectorStatusSummary.Type;

export const BotShellSnapshot = Schema.Struct({
  bots: Schema.Array(BotSummary),
  chats: Schema.Array(BotChatRecord),
  items: Schema.Array(BotItemSummary),
  workers: Schema.Array(BotWorkerSummary),
  needs: Schema.Array(BotNeedSummary),
  automations: Schema.Array(BotAutomationSummary),
});
export type BotShellSnapshot = typeof BotShellSnapshot.Type;

export const BotShellEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("bot.upsert"), bot: BotSummary }),
  Schema.Struct({ type: Schema.Literal("bot.remove"), botId: BotId }),
  Schema.Struct({ type: Schema.Literal("item.update"), item: BotItemSummary }),
  Schema.Struct({
    type: Schema.Literal("worker.control"),
    botId: BotId,
    environmentId: EnvironmentId,
    threadId: ThreadId,
    controlState: BotWorkerControlState,
    controlVersion: NonNegativeInt,
    status: Schema.optionalKey(BotWorkerStatus),
  }),
  Schema.Struct({
    type: Schema.Literal("chat.unread"),
    chatId: TrimmedNonEmptyString,
    unreadCount: Schema.optionalKey(NonNegativeInt),
    at: Schema.optionalKey(IsoDateTime),
  }),
  Schema.Struct({
    type: Schema.Literal("chat.seen"),
    chatId: TrimmedNonEmptyString,
    at: Schema.optionalKey(IsoDateTime),
  }),
  Schema.Struct({ type: Schema.Literal("need.upsert"), need: BotNeedSummary }),
  Schema.Struct({
    type: Schema.Literal("need.answered"),
    needId: TrimmedNonEmptyString,
  }),
]);
export type BotShellEvent = typeof BotShellEvent.Type;

export class BotNotFoundError extends Schema.TaggedError<BotNotFoundError>()("BotNotFoundError", {
  message: Schema.String,
  botId: Schema.optional(BotId),
  resourceId: Schema.optional(Schema.String),
}) {}

export class BotConflictError extends Schema.TaggedError<BotConflictError>()("BotConflictError", {
  message: Schema.String,
  botId: Schema.optional(BotId),
  code: Schema.optional(Schema.String),
  expectedVersion: Schema.optional(NonNegativeInt),
  actualVersion: Schema.optional(NonNegativeInt),
}) {}

export class BotValidationError extends Schema.TaggedError<BotValidationError>()(
  "BotValidationError",
  {
    message: Schema.String,
    botId: Schema.optional(BotId),
    field: Schema.optional(Schema.String),
  },
) {}

export const BotRpcError = Schema.Union([BotNotFoundError, BotConflictError, BotValidationError]);
export type BotRpcError = typeof BotRpcError.Type;
