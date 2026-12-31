import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  BotChatKind,
  BotChatStatus,
  BotConnectorDiscordStatus,
  BotConnectorLarkStatus,
  BotConnectorPlatform,
  BotConnectorSlackStatus,
  BotCreateInput,
  BotFolderId,
  BotFolderView,
  BotOfferPreviewView,
  BotOfferView,
  BotItemAssignmentEvent,
  BotItemHandoffStatus,
  BotItemLegacyAlias,
  BotItemReassignTarget,
  BotRpcError,
  BotTemplateSummary,
  BotUpdateInput,
  BotWebhookView,
  LarkConnectionMode,
  LarkRegion,
} from "./bots.ts";
import { BotId, BotMemoryPath, BotOfferId } from "./botMcp.ts";
import { ModelSelection } from "./modelSelection.ts";

/** Wire method names of `BotWsRpcGroup`, in the same `domain.action` shape as `WS_METHODS`. */
export const BOT_WS_METHODS = {
  botList: "bots.list",
  botGet: "bots.get",
  botCreate: "bots.create",
  botOffersGet: "bots.offers.get",
  botOffersPreview: "bots.offers.preview",
  botOffersConfirm: "bots.offers.confirm",
  botOffersDismiss: "bots.offers.dismiss",
  botUpdate: "bots.update",
  botDelete: "bots.delete",
  botCopy: "bots.copy",
  botTemplatesList: "bots.templates.list",
  botHomeChatOpen: "bots.homeChat.open",
  botHomeChatReset: "bots.homeChat.reset",
  botSideChatOpen: "bots.sideChat.open",
  botSideChatClose: "bots.sideChat.close",
  botHomeFileRead: "bots.homeFile.read",
  botHomeFileWrite: "bots.homeFile.write",
  botMemoryRevisionsList: "bots.memoryRevisions.list",
  botMemoryRevisionUndo: "bots.memoryRevision.undo",
  botHomeWriteIntentsList: "bots.homeWriteIntents.list",
  botHomeWriteIntentRetry: "bots.homeWriteIntent.retry",
  botHomeWriteIntentAbandon: "bots.homeWriteIntent.abandon",
  botItemList: "bots.items.list",
  botItemGet: "bots.items.get",
  botItemCreate: "bots.items.create",
  botItemUpdate: "bots.items.update",
  botItemReassign: "bots.items.reassign",
  botItemCommentAdd: "bots.items.comment.add",
  botWaitUpsert: "bots.waits.upsert",
  botWaitResolve: "bots.waits.resolve",
  botWaitsAnswer: "bots.waits.answer",
  botActionsList: "bots.actions.list",
  botActionsRecheck: "bots.actions.recheck",
  botChatsEnsureReady: "bots.chats.ensureReady",
  botNowGet: "bots.now.get",
  botWorkspaceGet: "bots.workspace.get",
  botChangesList: "bots.changes.list",
  botThreadResolve: "bots.thread.resolve",
  botThreadControlGet: "bots.threadControl.get",
  botThreadControlTakeOver: "bots.threadControl.takeOver",
  botThreadControlHandBack: "bots.threadControl.handBack",
  botChatsList: "bots.chats.list",
  botItemCommentsList: "bots.items.comments.list",
  botWaitsList: "bots.waits.list",
  botWorkersList: "bots.workers.list",
  botWorkersStop: "bots.workers.stop",
  botHandoffThread: "bots.handoff.thread",
  botAutomationsList: "bots.automations.list",
  botAutomationsUpsert: "bots.automations.upsert",
  botAutomationsPause: "bots.automations.pause",
  botAutomationsResume: "bots.automations.resume",
  botAutomationsRunNow: "bots.automations.runNow",
  botConnectorsList: "bots.connectors.list",
  botConnectorsConnect: "bots.connectors.connect",
  botConnectorsDisconnect: "bots.connectors.disconnect",
  botConnectorsLarkStartQr: "bots.connectors.lark.startQr",
  botConnectorsLarkPollQr: "bots.connectors.lark.pollQr",
  botConnectorsLarkCancelQr: "bots.connectors.lark.cancelQr",
  botConnectorsTelegramSetup: "bots.connectors.telegram.setup",
  botFoldersList: "bots.folders.list",
  botFoldersUpsert: "bots.folders.upsert",
  botFoldersDelete: "bots.folders.delete",
  botProactiveGet: "bots.proactive.get",
  botProactiveSave: "bots.proactive.save",
  botProactiveRunNow: "bots.proactive.runNow",
  botSuggestionsList: "bots.suggestions.list",
  botSuggestionsAccept: "bots.suggestions.accept",
  botSuggestionsDismiss: "bots.suggestions.dismiss",
  botTidyUpUndo: "bots.tidyUp.undo",
  botGroupsList: "bots.groups.list",
  botGroupsCreate: "bots.groups.create",
  botGroupsThreadNew: "bots.groups.thread.new",
  botGroupsThreadDelete: "bots.groups.thread.delete",
  botGroupsThreadsList: "bots.groups.threads.list",
  botGroupsMessagesList: "bots.groups.messages.list",
  botGroupsMessageSend: "bots.groups.message.send",
  botGroupsRunStop: "bots.groups.run.stop",
  botSummariesList: "bots.summaries.list",
  botSwitchStatus: "bots.switch.status",
  botSwitchPreflight: "bots.switch.preflight",
  botSwitchInitiate: "bots.switch.initiate",
  botSwitchCommit: "bots.switch.commit",
  botSwitchMove: "bots.switch.move",
  botSwitchCancel: "bots.switch.cancel",
  botSwitchReconfirm: "bots.switch.reconfirm",
  botHomeAuthorityRebind: "bots.homeAuthority.rebind",
  botBackupCreate: "bots.backup.create",
  botBackupVerify: "bots.backup.verify",
  botBackupRestore: "bots.backup.restore",
  botImportPlan: "bots.import.plan",
  botImportApply: "bots.import.apply",
  botTemplatesListCustom: "bots.templates.listCustom",
  botTemplatesSave: "bots.templates.save",
  botTemplatesDelete: "bots.templates.delete",
  botAutomationsDelete: "bots.automations.delete",
  botAutomationsCancelRun: "bots.automations.cancelRun",
  botAutomationsListRuns: "bots.automations.listRuns",
  botWebhooksGet: "bots.webhooks.get",
  botWebhooksCreate: "bots.webhooks.create",
  botWebhooksRotate: "bots.webhooks.rotate",
  botWebhooksSignatureUpdate: "bots.webhooks.signature.update",
  botWebhooksDelete: "bots.webhooks.delete",
  botGroupsMembersList: "bots.groups.members.list",
  botGroupsMembersAdd: "bots.groups.members.add",
  botGroupsMembersRemove: "bots.groups.members.remove",
  botChatsHistory: "bots.chats.history",
} as const;

export type BotWsMethod = (typeof BOT_WS_METHODS)[keyof typeof BOT_WS_METHODS];

/**
 * Bot RPCs are their own group: building them inside `WsRpcGroup` pushes TypeScript past its
 * instantiation limit, and every `WsRpcGroup` member must also appear in the exhaustive
 * authorization-scope and telemetry maps. The server merges this group in and each handler
 * checks its own scope, so a new bot method never has to touch those maps.
 */
export class BotRuntimeError extends Schema.TaggedError<BotRuntimeError>()("BotRuntimeError", {
  message: Schema.String,
}) {}

const BotRpcFailure = Schema.Union([BotRpcError, BotRuntimeError, EnvironmentAuthorizationError]);

const BotRecordView = Schema.Struct({
  botId: BotId,
  name: Schema.String,
  templateId: Schema.NullOr(Schema.String),
  status: Schema.Literals(["active", "paused", "archived"]),
  pausedAt: Schema.NullOr(IsoDateTime),
  activeEpoch: PositiveInt,
  defaultMachine: Schema.NullOr(Schema.String),
  projectBindings: Schema.Array(
    Schema.Struct({
      projectId: Schema.String,
      workspaceRoot: Schema.optionalKey(Schema.NullOr(Schema.String)),
      isPrimary: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  mascot: Schema.NullOr(Schema.String),
  position: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  pinned: Schema.optionalKey(Schema.Boolean),
  folderId: Schema.optionalKey(Schema.NullOr(BotFolderId)),
  /** Saved Bot default; explicit null selects the environment default. */
  botDefaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  /** Saved Worker default; explicit null inherits the caller selection. */
  workerDefaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotRecordView = typeof BotRecordView.Type;

const BotChatView = Schema.Struct({
  chatId: TrimmedNonEmptyString,
  botId: BotId,
  kind: Schema.Literals(["home", "side", "automation", "external", "group"]),
  title: Schema.NullOr(Schema.String),
  status: Schema.Literals(["open", "archived", "closed"]),
  parentChatId: Schema.NullOr(Schema.String),
  createdEpoch: PositiveInt,
  /** The environment and native thread this chat is bound to, when one exists. */
  environmentId: Schema.optionalKey(Schema.NullOr(EnvironmentId)),
  threadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  generation: Schema.optionalKey(Schema.Int),
  locationState: Schema.optionalKey(Schema.Literals(["preparing", "ready", "failed", "closed"])),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  closedAt: Schema.NullOr(IsoDateTime),
});

const BotHomeFileReadView = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: NonNegativeInt,
  content: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(IsoDateTime),
});

const BotHomeFileWriteView = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  createdAt: IsoDateTime,
  replayed: Schema.Boolean,
});

/**
 * One Home write this machine still owes: the content it proposed, the version it read, and why
 * Home has not accepted it. `pending` can be retried with the same request identity; `conflict`
 * needs a fresh read and a new write, because resending a stale base would overwrite.
 */
const BotHomeWriteIntentView = Schema.Struct({
  intentId: TrimmedNonEmptyString,
  botId: BotId,
  path: BotMemoryPath,
  baseVersion: NonNegativeInt,
  content: Schema.String,
  clientRequestId: TrimmedNonEmptyString,
  status: Schema.Literals(["pending", "committed", "conflict", "rejected"]),
  source: Schema.Literals(["mcp", "switch", "local"]),
  attemptCount: NonNegativeInt,
  conflictReason: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  committedRevision: Schema.NullOr(PositiveInt),
  executionEnvironmentId: TrimmedNonEmptyString,
  executionEpoch: PositiveInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  committedAt: Schema.NullOr(IsoDateTime),
});
export type BotHomeWriteIntentView = typeof BotHomeWriteIntentView.Type;

const BotHomeWriteIntentsListInput = Schema.Struct({
  botId: BotId,
  /** Bounded read; the server defaults to 50 and caps at 200. */
  limit: Schema.optionalKey(PositiveInt),
  /** Include `committed` and `rejected` rows for the read-only audit view; default false. */
  includeClosed: Schema.optionalKey(Schema.Boolean),
});

const BotHomeWriteIntentRetryInput = Schema.Struct({
  botId: BotId,
  intentId: TrimmedNonEmptyString,
});

const BotHomeWriteIntentAbandonInput = Schema.Struct({
  botId: BotId,
  intentId: TrimmedNonEmptyString,
  /** Why the owner stopped retrying; kept as evidence beside the abandoned intent. */
  note: Schema.optionalKey(Schema.String),
});

const BotMemoryRevisionView = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  kind: Schema.Literals(["write", "undo"]),
  digest: TrimmedNonEmptyString,
  revertedFromRevision: Schema.NullOr(PositiveInt),
  createdAt: IsoDateTime,
});

const BotItemView = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  botId: BotId,
  chatId: Schema.NullOr(Schema.String),
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  doneMeans: Schema.NullOr(Schema.String),
  status: Schema.Literals(["planned", "working", "waiting", "needs_you", "done", "canceled"]),
  version: PositiveInt,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  closeNote: Schema.NullOr(Schema.String),
  lastActivityAt: IsoDateTime,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  closedAt: Schema.NullOr(IsoDateTime),
  assigneeKind: Schema.optionalKey(Schema.Literals(["bot", "owner"])),
  assignmentVersion: Schema.optionalKey(NonNegativeInt),
  handoffStatus: Schema.optionalKey(BotItemHandoffStatus),
  handoffError: Schema.optionalKey(Schema.NullOr(Schema.String)),
  legacyAliases: Schema.optionalKey(Schema.Array(BotItemLegacyAlias)),
  assignmentEvents: Schema.optionalKey(Schema.Array(BotItemAssignmentEvent)),
});

const BotItemCommentView = Schema.Struct({
  commentId: TrimmedNonEmptyString,
  itemId: TrimmedNonEmptyString,
  authorKind: Schema.Literals(["owner", "bot", "worker", "system"]),
  authorId: Schema.NullOr(Schema.String),
  body: Schema.String,
  createdAt: IsoDateTime,
});

const BotWaitView = Schema.Struct({
  waitId: TrimmedNonEmptyString,
  botId: BotId,
  chatId: Schema.NullOr(Schema.String),
  itemId: Schema.NullOr(Schema.String),
  kind: TrimmedNonEmptyString,
  reason: Schema.String,
  status: Schema.Literals(["active", "resolved", "cancelled", "expired"]),
  dueAt: Schema.NullOr(IsoDateTime),
  resolution: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});

const BotNowView = Schema.Struct({
  needsYou: NonNegativeInt,
  working: NonNegativeInt,
  needs: Schema.Array(
    Schema.Struct({
      kind: TrimmedNonEmptyString,
      key: TrimmedNonEmptyString,
      title: Schema.NullOr(Schema.String),
      chatId: Schema.NullOr(Schema.String),
    }),
  ),
  passiveWaits: Schema.Array(
    Schema.Struct({
      key: TrimmedNonEmptyString,
      label: TrimmedNonEmptyString,
      chatId: Schema.NullOr(Schema.String),
    }),
  ),
});

const BotThreadControlView = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  state: Schema.Literals(["user_owned", "bot_managed", "user_taken_over"]),
  botId: Schema.NullOr(Schema.String),
  bindingId: Schema.NullOr(Schema.String),
  controlVersion: NonNegativeInt,
  updatedAt: Schema.NullOr(IsoDateTime),
});

export const BotCustomTemplateView = Schema.Struct({
  templateId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  category: Schema.NullOr(Schema.String),
  mascot: Schema.NullOr(Schema.String),
  template: Schema.Unknown,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotCustomTemplateView = typeof BotCustomTemplateView.Type;

export const BotTemplatesListCustomResult = Schema.Struct({
  templates: Schema.Array(BotCustomTemplateView),
});
export type BotTemplatesListCustomResult = typeof BotTemplatesListCustomResult.Type;

export const BotTemplatesSaveInput = Schema.Struct({
  templateId: Schema.optionalKey(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  category: Schema.optionalKey(Schema.NullOr(Schema.String)),
  mascot: Schema.optionalKey(Schema.NullOr(Schema.String)),
  template: Schema.Unknown,
});
export type BotTemplatesSaveInput = typeof BotTemplatesSaveInput.Type;

export const BotTemplatesSaveResult = Schema.Struct({
  template: BotCustomTemplateView,
});
export type BotTemplatesSaveResult = typeof BotTemplatesSaveResult.Type;

export const BotTemplatesDeleteInput = Schema.Struct({
  templateId: TrimmedNonEmptyString,
});
export type BotTemplatesDeleteInput = typeof BotTemplatesDeleteInput.Type;

export const BotTemplatesDeleteResult = Schema.Struct({
  templateId: TrimmedNonEmptyString,
  deleted: Schema.Boolean,
});
export type BotTemplatesDeleteResult = typeof BotTemplatesDeleteResult.Type;

const BotIdInput = Schema.Struct({ botId: BotId });

const BotGetResult = Schema.Struct({ bot: BotRecordView, homeChat: BotChatView });

const BotCreateResult = Schema.Struct({
  bot: BotRecordView,
  homeChat: BotChatView,
  skills: Schema.Array(Schema.String),
});

export const BotOffersGetInput = Schema.Struct({ offerId: BotOfferId });
export type BotOffersGetInput = typeof BotOffersGetInput.Type;

export const BotOffersGetResult = Schema.Struct({ offer: BotOfferView });
export type BotOffersGetResult = typeof BotOffersGetResult.Type;

const BotOfferDraftName = Schema.String.check(Schema.isMaxLength(128));
const BotOfferDraftPurpose = Schema.String.check(Schema.isMaxLength(2000));

export const BotOffersPreviewInput = Schema.Struct({
  offerId: BotOfferId,
  name: Schema.optionalKey(BotOfferDraftName),
  purpose: Schema.optionalKey(BotOfferDraftPurpose),
});
export type BotOffersPreviewInput = typeof BotOffersPreviewInput.Type;

export const BotOffersPreviewResult = Schema.Struct({ preview: BotOfferPreviewView });
export type BotOffersPreviewResult = typeof BotOffersPreviewResult.Type;

export const BotOffersConfirmInput = Schema.Struct({
  offerId: BotOfferId,
  expectedPreviewDigest: TrimmedNonEmptyString,
  name: Schema.optionalKey(BotOfferDraftName),
  purpose: Schema.optionalKey(BotOfferDraftPurpose),
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotOffersConfirmInput = typeof BotOffersConfirmInput.Type;

export const BotOffersConfirmResult = Schema.Struct({
  offer: BotOfferView,
  outcome: Schema.Literals(["created", "replayed"]),
  bot: Schema.NullOr(BotRecordView),
  homeChat: Schema.NullOr(BotChatView),
});
export type BotOffersConfirmResult = typeof BotOffersConfirmResult.Type;

export const BotOffersDismissInput = Schema.Struct({
  offerId: BotOfferId,
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotOffersDismissInput = typeof BotOffersDismissInput.Type;

export const BotOffersDismissResult = Schema.Struct({
  offer: BotOfferView,
  outcome: Schema.Literals(["dismissed", "already_dismissed", "already_created"]),
});
export type BotOffersDismissResult = typeof BotOffersDismissResult.Type;

const BotCopyInput = Schema.Struct({
  sourceBotId: BotId,
  name: TrimmedNonEmptyString,
  includeMemory: Schema.Boolean,
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotHomeChatResetInput = Schema.Struct({
  botId: BotId,
  chatId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotHomeChatResetResult = Schema.Struct({
  chat: BotChatView,
  archivedChatId: Schema.NullOr(TrimmedNonEmptyString),
});

const BotSideChatOpenInput = Schema.Struct({
  botId: BotId,
  title: TrimmedNonEmptyString,
});

const BotSideChatCloseInput = Schema.Struct({
  botId: BotId,
  chatId: TrimmedNonEmptyString,
  reason: Schema.optionalKey(Schema.Literals(["closed", "deleted", "replaced"])),
});

const BotSideChatCloseResult = Schema.Struct({
  chat: BotChatView,
  handedOver: Schema.Boolean,
});

const BotHomeFileWriteInput = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  content: Schema.String,
  baseVersion: Schema.optionalKey(NonNegativeInt),
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotMemoryRevisionsListInput = Schema.Struct({
  botId: BotId,
  path: Schema.optionalKey(BotMemoryPath),
});

const BotMemoryRevisionUndoInput = Schema.Struct({
  botId: BotId,
  revision: PositiveInt,
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotMemoryRevisionUndoResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  revertedFromRevision: PositiveInt,
  createdAt: IsoDateTime,
  replayed: Schema.Boolean,
});

const BotItemListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optionalKey(
    Schema.Literals(["planned", "working", "waiting", "needs_you", "done", "canceled"]),
  ),
});

export const BotItemGetInput = Schema.Union([
  Schema.Struct({ itemId: TrimmedNonEmptyString }),
  Schema.Struct({ botId: BotId, number: PositiveInt }),
]);

export const BotItemReassignInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  expectedVersion: PositiveInt,
  target: BotItemReassignTarget,
  note: Schema.optionalKey(Schema.NullOr(Schema.String)),
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotItemCreateInput = Schema.Struct({
  botId: BotId,
  chatId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  title: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  doneMeans: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(
    Schema.Literals(["planned", "working", "waiting", "needs_you", "done", "canceled"]),
  ),
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotItemUpdateInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  expectedVersion: Schema.optionalKey(PositiveInt),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(
    Schema.Literals(["planned", "working", "waiting", "needs_you", "done", "canceled"]),
  ),
  closeNote: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BotItemCommentAddInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  authorKind: Schema.Literals(["owner", "bot", "worker", "system"]),
  authorId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  body: Schema.String,
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotWaitUpsertInput = Schema.Struct({
  botId: BotId,
  waitId: Schema.optionalKey(TrimmedNonEmptyString),
  chatId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  itemId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  kind: Schema.optionalKey(TrimmedNonEmptyString),
  reason: Schema.String,
  dueAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});

const BotWaitResolveInput = Schema.Struct({
  waitId: TrimmedNonEmptyString,
  status: Schema.optionalKey(Schema.Literals(["resolved", "cancelled", "expired"])),
  resolution: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BotThreadControlInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});

const BotThreadControlHandBackInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  botId: TrimmedNonEmptyString,
  bindingId: TrimmedNonEmptyString,
  expectedVersion: NonNegativeInt,
});

const WsBotListRpc = Rpc.make(BOT_WS_METHODS.botList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ bots: Schema.Array(BotRecordView) }),
  error: BotRpcFailure,
});

const WsBotGetRpc = Rpc.make(BOT_WS_METHODS.botGet, {
  payload: BotIdInput,
  success: BotGetResult,
  error: BotRpcFailure,
});

const WsBotCreateRpc = Rpc.make(BOT_WS_METHODS.botCreate, {
  payload: BotCreateInput,
  success: BotCreateResult,
  error: BotRpcFailure,
});

const WsBotOffersGetRpc = Rpc.make(BOT_WS_METHODS.botOffersGet, {
  payload: BotOffersGetInput,
  success: BotOffersGetResult,
  error: BotRpcFailure,
});

const WsBotOffersPreviewRpc = Rpc.make(BOT_WS_METHODS.botOffersPreview, {
  payload: BotOffersPreviewInput,
  success: BotOffersPreviewResult,
  error: BotRpcFailure,
});

const WsBotOffersConfirmRpc = Rpc.make(BOT_WS_METHODS.botOffersConfirm, {
  payload: BotOffersConfirmInput,
  success: BotOffersConfirmResult,
  error: BotRpcFailure,
});

const WsBotOffersDismissRpc = Rpc.make(BOT_WS_METHODS.botOffersDismiss, {
  payload: BotOffersDismissInput,
  success: BotOffersDismissResult,
  error: BotRpcFailure,
});

export const WsBotUpdateRpc = Rpc.make(BOT_WS_METHODS.botUpdate, {
  payload: BotUpdateInput,
  success: Schema.Struct({ bot: BotRecordView }),
  error: BotRpcFailure,
});

const WsBotDeleteRpc = Rpc.make(BOT_WS_METHODS.botDelete, {
  payload: BotIdInput,
  success: Schema.Struct({ botId: BotId, deleted: Schema.Boolean }),
  error: BotRpcFailure,
});

const WsBotCopyRpc = Rpc.make(BOT_WS_METHODS.botCopy, {
  payload: BotCopyInput,
  success: BotCreateResult,
  error: BotRpcFailure,
});

const WsBotTemplatesListRpc = Rpc.make(BOT_WS_METHODS.botTemplatesList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ templates: Schema.Array(BotTemplateSummary) }),
  error: BotRpcFailure,
});

const WsBotTemplatesListCustomRpc = Rpc.make(BOT_WS_METHODS.botTemplatesListCustom, {
  payload: Schema.Struct({}),
  success: BotTemplatesListCustomResult,
  error: BotRpcFailure,
});

const WsBotTemplatesSaveRpc = Rpc.make(BOT_WS_METHODS.botTemplatesSave, {
  payload: BotTemplatesSaveInput,
  success: BotTemplatesSaveResult,
  error: BotRpcFailure,
});

const WsBotTemplatesDeleteRpc = Rpc.make(BOT_WS_METHODS.botTemplatesDelete, {
  payload: BotTemplatesDeleteInput,
  success: BotTemplatesDeleteResult,
  error: BotRpcFailure,
});

const WsBotHomeChatOpenRpc = Rpc.make(BOT_WS_METHODS.botHomeChatOpen, {
  payload: BotIdInput,
  success: Schema.Struct({ chat: BotChatView }),
  error: BotRpcFailure,
});

const WsBotHomeChatResetRpc = Rpc.make(BOT_WS_METHODS.botHomeChatReset, {
  payload: BotHomeChatResetInput,
  success: BotHomeChatResetResult,
  error: BotRpcFailure,
});

const WsBotSideChatOpenRpc = Rpc.make(BOT_WS_METHODS.botSideChatOpen, {
  payload: BotSideChatOpenInput,
  success: Schema.Struct({ chat: BotChatView }),
  error: BotRpcFailure,
});

const WsBotSideChatCloseRpc = Rpc.make(BOT_WS_METHODS.botSideChatClose, {
  payload: BotSideChatCloseInput,
  success: BotSideChatCloseResult,
  error: BotRpcFailure,
});

const WsBotHomeFileReadRpc = Rpc.make(BOT_WS_METHODS.botHomeFileRead, {
  payload: Schema.Struct({ botId: BotId, path: BotMemoryPath }),
  success: BotHomeFileReadView,
  error: BotRpcFailure,
});

const WsBotHomeFileWriteRpc = Rpc.make(BOT_WS_METHODS.botHomeFileWrite, {
  payload: BotHomeFileWriteInput,
  success: BotHomeFileWriteView,
  error: BotRpcFailure,
});

const WsBotMemoryRevisionsListRpc = Rpc.make(BOT_WS_METHODS.botMemoryRevisionsList, {
  payload: BotMemoryRevisionsListInput,
  success: Schema.Struct({ revisions: Schema.Array(BotMemoryRevisionView) }),
  error: BotRpcFailure,
});

const WsBotMemoryRevisionUndoRpc = Rpc.make(BOT_WS_METHODS.botMemoryRevisionUndo, {
  payload: BotMemoryRevisionUndoInput,
  success: BotMemoryRevisionUndoResult,
  error: BotRpcFailure,
});

const WsBotHomeWriteIntentsListRpc = Rpc.make(BOT_WS_METHODS.botHomeWriteIntentsList, {
  payload: BotHomeWriteIntentsListInput,
  success: Schema.Struct({ intents: Schema.Array(BotHomeWriteIntentView) }),
  error: BotRpcFailure,
});

const WsBotHomeWriteIntentRetryRpc = Rpc.make(BOT_WS_METHODS.botHomeWriteIntentRetry, {
  payload: BotHomeWriteIntentRetryInput,
  success: Schema.Struct({ intent: BotHomeWriteIntentView }),
  error: BotRpcFailure,
});

const WsBotHomeWriteIntentAbandonRpc = Rpc.make(BOT_WS_METHODS.botHomeWriteIntentAbandon, {
  payload: BotHomeWriteIntentAbandonInput,
  success: Schema.Struct({ intent: BotHomeWriteIntentView }),
  error: BotRpcFailure,
});

const WsBotItemListRpc = Rpc.make(BOT_WS_METHODS.botItemList, {
  payload: BotItemListInput,
  success: Schema.Struct({ items: Schema.Array(BotItemView) }),
  error: BotRpcFailure,
});

export const BotItemGetResult = Schema.Struct({
  item: BotItemView,
  movedFrom: Schema.NullOr(BotItemLegacyAlias),
  assignmentEvents: Schema.Array(BotItemAssignmentEvent),
});

export const BotItemReassignResult = Schema.Struct({
  item: BotItemView,
  event: Schema.NullOr(BotItemAssignmentEvent),
  unchanged: Schema.Boolean,
  replayed: Schema.Boolean,
  handoffStatus: BotItemHandoffStatus,
  handoffError: Schema.NullOr(Schema.String),
});

const WsBotItemGetRpc = Rpc.make(BOT_WS_METHODS.botItemGet, {
  payload: BotItemGetInput,
  success: BotItemGetResult,
  error: BotRpcFailure,
});

const WsBotItemReassignRpc = Rpc.make(BOT_WS_METHODS.botItemReassign, {
  payload: BotItemReassignInput,
  success: BotItemReassignResult,
  error: BotRpcFailure,
});

const WsBotItemCreateRpc = Rpc.make(BOT_WS_METHODS.botItemCreate, {
  payload: BotItemCreateInput,
  success: Schema.Struct({ item: BotItemView }),
  error: BotRpcFailure,
});

const WsBotItemUpdateRpc = Rpc.make(BOT_WS_METHODS.botItemUpdate, {
  payload: BotItemUpdateInput,
  success: Schema.Struct({ item: BotItemView }),
  error: BotRpcFailure,
});

const WsBotItemCommentAddRpc = Rpc.make(BOT_WS_METHODS.botItemCommentAdd, {
  payload: BotItemCommentAddInput,
  success: Schema.Struct({ comment: BotItemCommentView }),
  error: BotRpcFailure,
});

const WsBotWaitUpsertRpc = Rpc.make(BOT_WS_METHODS.botWaitUpsert, {
  payload: BotWaitUpsertInput,
  success: Schema.Struct({ wait: BotWaitView }),
  error: BotRpcFailure,
});

const WsBotWaitResolveRpc = Rpc.make(BOT_WS_METHODS.botWaitResolve, {
  payload: BotWaitResolveInput,
  success: Schema.Struct({ wait: BotWaitView }),
  error: BotRpcFailure,
});

const WsBotNowGetRpc = Rpc.make(BOT_WS_METHODS.botNowGet, {
  payload: BotIdInput,
  success: BotNowView,
  error: BotRpcFailure,
});

const WsBotThreadControlGetRpc = Rpc.make(BOT_WS_METHODS.botThreadControlGet, {
  payload: BotThreadControlInput,
  success: BotThreadControlView,
  error: BotRpcFailure,
});

const WsBotThreadControlTakeOverRpc = Rpc.make(BOT_WS_METHODS.botThreadControlTakeOver, {
  payload: BotThreadControlInput,
  success: BotThreadControlView,
  error: BotRpcFailure,
});

const WsBotThreadControlHandBackRpc = Rpc.make(BOT_WS_METHODS.botThreadControlHandBack, {
  payload: BotThreadControlHandBackInput,
  success: BotThreadControlView,
  error: BotRpcFailure,
});

/** Honest native run state of a worker thread; never derived from the thread's control state. */
const BotWorkerRunStatusView = Schema.Literals([
  "running",
  "waiting",
  "idle",
  "completed",
  "failed",
  "unknown",
]);

/**
 * One retryable side effect: the user's operation, the action, the command its target saw and
 * the run that executed it. `frozen_unknown` rows are the ones a human has to recheck.
 */
const BotActionTraceView = Schema.Struct({
  actionId: TrimmedNonEmptyString,
  operationId: Schema.NullOr(Schema.String),
  stepKey: Schema.NullOr(Schema.String),
  commandType: TrimmedNonEmptyString,
  commandId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  targetEnvironmentId: Schema.String,
  targetThreadId: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "pending",
    "claimed",
    "dispatched_unknown",
    "accepted",
    "frozen_unknown",
    "completed",
    "cancelled",
    "rejected",
  ]),
  attemptNumber: NonNegativeInt,
  lastError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /** Worker-delegation correlation for worker dispatch/report rows; omitted by older servers. */
  itemId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  workerId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  delegationId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reportKind: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["progress", "completed", "failed", "needs_input"])),
  ),
  reportConfirmed: Schema.optionalKey(Schema.Boolean),
});
export type BotActionTraceView = typeof BotActionTraceView.Type;

/**
 * One finished result whose delivery never confirmed. `deliveryState` tells whether a retry is
 * still owed, or automatic delivery was given up and only a person can decide what happens next.
 */
const BotUndeliveredResultView = Schema.Struct({
  outcomeId: TrimmedNonEmptyString,
  consumerKind: Schema.String,
  resultState: Schema.Literals(["success", "quiet", "failed", "interrupted"]),
  deliveryState: Schema.Literals(["owed", "waiting_for_review"]),
  finalText: Schema.NullOr(Schema.String),
  errorCode: Schema.NullOr(Schema.String),
  errorMessage: Schema.NullOr(Schema.String),
  settledAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
});
export type BotUndeliveredResultView = typeof BotUndeliveredResultView.Type;

const BotWorkerView = Schema.Struct({
  workerId: TrimmedNonEmptyString,
  idempotencyKey: TrimmedNonEmptyString,
  botId: BotId,
  itemId: TrimmedNonEmptyString,
  chatId: TrimmedNonEmptyString,
  workerEnvironmentId: EnvironmentId,
  workerThreadId: Schema.NullOr(ThreadId),
  commandId: TrimmedNonEmptyString,
  commandType: TrimmedNonEmptyString,
  bindingId: TrimmedNonEmptyString,
  outboxActionId: Schema.NullOr(TrimmedNonEmptyString),
  botEpoch: NonNegativeInt,
  controlVersion: NonNegativeInt,
  payload: Schema.Unknown,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  control: BotThreadControlView,
  /** Optional so pre-Stage-2 clients keep decoding; `unknown` when the run cannot be read here. */
  runStatus: Schema.optionalKey(BotWorkerRunStatusView),
  latestRunId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BotHandoffResultView = Schema.Struct({
  handoffId: TrimmedNonEmptyString,
  botId: BotId,
  chatId: TrimmedNonEmptyString,
  itemId: Schema.NullOr(TrimmedNonEmptyString),
  bindingId: TrimmedNonEmptyString,
  replayed: Schema.Boolean,
  /** `pending_delivery` means the notification sits in the outbox, not that the bot saw it. */
  deliveryStatus: Schema.optionalKey(Schema.Literals(["delivered", "pending_delivery"])),
  sessionId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  observedExistingRun: Schema.optionalKey(Schema.Boolean),
  kickoff: Schema.optionalKey(
    Schema.Literals(["observed_existing_run", "handoff_goal", "handoff_no_goal"]),
  ),
});

const BotAutomationStatusView = Schema.Literals(["active", "paused", "archived"]);

const BotAutomationView = Schema.Struct({
  automationId: TrimmedNonEmptyString,
  botId: BotId,
  chatId: Schema.NullOr(Schema.String),
  kind: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  schedule: Schema.NullOr(Schema.String),
  timeZone: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  status: BotAutomationStatusView,
  eventSource: Schema.NullOr(Schema.String),
  eventName: Schema.NullOr(Schema.String),
  config: Schema.Record(Schema.String, Schema.Unknown),
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunAt: Schema.NullOr(IsoDateTime),
  /** Scheduled instant for a one-shot automation; `schedule` still carries `once:<iso>`. */
  onceAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const BotAutomationRunStatusView = Schema.Literals([
  "pending",
  "dispatching",
  "dispatched",
  "completed",
  "skipped_precheck",
  "skipped_missed",
  "skipped_unavailable",
  "skipped_needs_interactive_auth",
  "skipped_expired",
  "skipped_closed",
  "skipped_declined",
  "skipped_duplicate",
  "skipped_quota",
  "skipped_sleep",
  "coalesced",
  "dispatch_failed",
  "cancelled",
  "frozen_unknown",
]);

const BotAutomationRunView = Schema.Struct({
  runId: TrimmedNonEmptyString,
  automationId: TrimmedNonEmptyString,
  botId: BotId,
  trigger: Schema.Literals(["scheduled", "manual", "event", "wait", "look-around", "tidy-up"]),
  dedupeKey: Schema.String,
  status: BotAutomationRunStatusView,
  scheduledFor: Schema.NullOr(IsoDateTime),
  executionChatId: Schema.NullOr(Schema.String),
  deliveryChatId: Schema.NullOr(Schema.String),
  targetDestination: Schema.NullOr(Schema.Literals(["chat", "home"])),
  wakeBot: Schema.Boolean,
  modelWoken: Schema.Boolean,
  deliveryStatus: Schema.Literals(["not_applicable", "pending", "delivered", "noted", "failed"]),
  itemId: Schema.NullOr(Schema.String),
  context: Schema.Record(Schema.String, Schema.Unknown),
  eventSource: Schema.NullOr(Schema.String),
  eventId: Schema.NullOr(Schema.String),
  prKey: Schema.NullOr(Schema.String),
  headSha: Schema.NullOr(Schema.String),
  eventKind: Schema.NullOr(Schema.String),
  errorCode: Schema.NullOr(Schema.String),
  errorMessage: Schema.NullOr(Schema.String),
  resultNote: Schema.NullOr(Schema.String),
  epoch: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  dispatchedAt: Schema.NullOr(IsoDateTime),
  finishedAt: Schema.NullOr(IsoDateTime),
});

const BotConnectorAccountStatusView = Schema.Literals([
  "configured",
  "paired",
  "disconnected",
  "revoked",
  "error",
]);

const BotConnectorAccountView = Schema.Struct({
  accountId: TrimmedNonEmptyString,
  botId: BotId,
  platform: BotConnectorPlatform,
  externalAccountId: TrimmedNonEmptyString,
  displayName: Schema.NullOr(Schema.String),
  status: BotConnectorAccountStatusView,
  /** Redacted view config; connector credentials are write-only and never echoed. */
  config: Schema.Record(Schema.String, Schema.Unknown),
  /** Sanitized Lark metadata and live long-connection state; omitted for other platforms. */
  lark: Schema.optionalKey(BotConnectorLarkStatus),
  /** Sanitized Slack Socket Mode status; omitted for other platforms. */
  slack: Schema.optionalKey(BotConnectorSlackStatus),
  /** Sanitized Discord Gateway status; omitted for other platforms. */
  discord: Schema.optionalKey(BotConnectorDiscordStatus),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
});

const BotGroupReplyModeView = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("mentions") }),
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("bot"), botId: TrimmedNonEmptyString }),
]);

export const BotGroupMemberView = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  botId: TrimmedNonEmptyString,
  machineId: TrimmedNonEmptyString,
  handle: TrimmedNonEmptyString,
  sessionId: Schema.NullOr(Schema.String),
  mentionKey: TrimmedNonEmptyString,
  active: Schema.Boolean,
  joinedAt: IsoDateTime,
  leftAt: Schema.NullOr(IsoDateTime),
});
export type BotGroupMemberView = typeof BotGroupMemberView.Type;

const BotGroupView = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  replyMode: BotGroupReplyModeView,
  scope: Schema.Literal("group_room"),
  memberBotIds: Schema.optional(Schema.Array(BotId)),
  members: Schema.optionalKey(Schema.Array(BotGroupMemberView)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const BotGroupThreadView = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const BotGroupMessageView = Schema.Struct({
  id: TrimmedNonEmptyString,
  groupId: TrimmedNonEmptyString,
  threadId: Schema.NullOr(Schema.String),
  sequence: NonNegativeInt,
  senderKind: Schema.Literals(["user", "bot"]),
  senderBotId: Schema.NullOr(Schema.String),
  text: Schema.String,
  scope: Schema.Literal("group_room"),
  mentions: Schema.Array(Schema.String),
  mentionedAll: Schema.Boolean,
  targets: Schema.Array(Schema.String),
  loopStopped: Schema.Boolean,
  hopDepth: NonNegativeInt,
  nextHopDepth: NonNegativeInt,
  turnGeneration: NonNegativeInt,
  clientRequestId: Schema.String,
  createdAt: IsoDateTime,
});

const BotGroupRouteView = Schema.Struct({
  message: BotGroupMessageView,
  replayed: Schema.Boolean,
  targets: Schema.Array(Schema.String),
  hopDepth: NonNegativeInt,
  nextHopDepth: NonNegativeInt,
  loopStopped: Schema.Boolean,
  turnGeneration: NonNegativeInt,
});

const BotGroupRunStopView = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: Schema.NullOr(Schema.String),
  turnGeneration: NonNegativeInt,
  cancelledTurns: NonNegativeInt,
});

const BotCoordinatorStateView = Schema.Struct({
  botId: BotId,
  activeMachineId: TrimmedNonEmptyString,
  activeEpoch: PositiveInt,
  status: Schema.Literals(["active", "paused_switching", "recovering"]),
  pendingSwitchId: Schema.NullOr(Schema.String),
  recordedHomeMachineId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  updatedAt: IsoDateTime,
});

/**
 * One consistent read of everything a client needs to render a bot, plus the `bot_changes`
 * watermark read in the same database view. Read-only: unlike `bots.now.get` it never opens
 * or creates a chat.
 */
export const BotWorkspaceGetInput = Schema.Struct({
  botId: BotId,
  /** Closed chats stay out of the default payload; open and archived ones stay in. */
  includeClosedChats: Schema.optionalKey(Schema.Boolean),
  /** Done and canceled items stay out of the default payload. */
  includeAllItems: Schema.optionalKey(Schema.Boolean),
  /** Most recent comments kept per item; `0` keeps none. Defaults to 20. */
  itemCommentLimit: Schema.optionalKey(NonNegativeInt),
});
export type BotWorkspaceGetInput = typeof BotWorkspaceGetInput.Type;

export const BotWorkspaceSnapshotView = Schema.Struct({
  bot: BotRecordView,
  homeChat: BotChatView,
  chats: Schema.Array(BotChatView),
  items: Schema.Array(BotItemView),
  /** Comments per item, replacing one `bots.items.comments.list` round trip per item. */
  itemCommentsByItemId: Schema.Record(Schema.String, Schema.Array(BotItemCommentView)),
  waits: Schema.Array(BotWaitView),
  workers: Schema.Array(BotWorkerView),
  now: BotNowView,
  automations: Schema.Array(BotAutomationView),
  connectors: Schema.Array(BotConnectorAccountView),
  groups: Schema.Array(BotGroupView),
  switchStatus: Schema.NullOr(BotCoordinatorStateView),
  /** Recent actions including `frozen_unknown`, so the trace needs no second round trip. */
  actions: Schema.optionalKey(Schema.Array(BotActionTraceView)),
  /**
   * Finished results whose delivery never confirmed, newest first: the reply the user did not
   * receive yet but can still read here instead of looking for it in the original chat.
   */
  undeliveredResults: Schema.optionalKey(Schema.Array(BotUndeliveredResultView)),
  /** `bot_changes` watermark of this view; poll `bots.changes.list` after it. */
  changeSeq: NonNegativeInt,
});
export type BotWorkspaceSnapshotView = typeof BotWorkspaceSnapshotView.Type;

export const BotChangesListInput = Schema.Struct({
  sinceSeq: NonNegativeInt,
  botId: Schema.optionalKey(BotId),
  /** Bounded read; the server defaults to 200 and caps at 500. */
  limit: Schema.optionalKey(PositiveInt),
});
export type BotChangesListInput = typeof BotChangesListInput.Type;

export const BotResourceChangeView = Schema.Struct({
  seq: NonNegativeInt,
  resourceKind: TrimmedNonEmptyString,
  resourceId: TrimmedNonEmptyString,
  botId: Schema.NullOr(BotId),
  version: NonNegativeInt,
  deleted: Schema.Boolean,
  createdAt: IsoDateTime,
});
export type BotResourceChangeView = typeof BotResourceChangeView.Type;

export const BotChangesListView = Schema.Struct({
  /** Current `bot_changes` high-water mark, even when `changes` is empty or truncated. */
  latestSeq: NonNegativeInt,
  changes: Schema.Array(BotResourceChangeView),
  /** The caller's cursor is ahead of this database (a restore or a replaced database). */
  resetRequired: Schema.Boolean,
  /** More rows exist after this page; omitted by older servers. */
  hasMore: Schema.optionalKey(Schema.Boolean),
});
export type BotChangesListView = typeof BotChangesListView.Type;

const BotInflightActionView = Schema.Struct({
  actionId: TrimmedNonEmptyString,
  botId: BotId,
  machineId: TrimmedNonEmptyString,
  epoch: PositiveInt,
  description: Schema.String,
  outcome: Schema.String,
  recordedAt: IsoDateTime,
});

const BotCoordinatorSwitchView = Schema.Struct({
  switchId: TrimmedNonEmptyString,
  botId: BotId,
  fromMachineId: TrimmedNonEmptyString,
  toMachineId: TrimmedNonEmptyString,
  expectedEpoch: PositiveInt,
  newEpoch: Schema.NullOr(PositiveInt),
  sourceOffline: Schema.Boolean,
  status: Schema.Literals(["initiated", "committed", "ready", "failed"]),
  inFlightActions: Schema.Array(BotInflightActionView),
  snapshotDigest: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const BotSwitchSourceReachability = Schema.Literals(["reachable", "unreachable", "unknown"]);
export type BotSwitchSourceReachability = typeof BotSwitchSourceReachability.Type;

/**
 * One action whose outcome is not known yet: an in-flight record on the source machine, or an
 * outbox row that was dispatched/frozen without a confirmed receipt. It is reconciled by the
 * original command id and never replayed under a new epoch.
 */
export const BotSwitchUnresolvedActionView = Schema.Struct({
  actionId: TrimmedNonEmptyString,
  botId: BotId,
  source: Schema.Literals(["inflight", "outbox"]),
  machineId: TrimmedNonEmptyString,
  epoch: PositiveInt,
  description: Schema.String,
  status: TrimmedNonEmptyString,
  outcome: Schema.optionalKey(Schema.String),
  commandId: Schema.NullOr(Schema.String),
  commandType: Schema.optionalKey(Schema.String),
  recordedAt: IsoDateTime,
});
export type BotSwitchUnresolvedActionView = typeof BotSwitchUnresolvedActionView.Type;

/** One active worker still bound to the source execution machine. */
export const BotSwitchSourceBoundWorkerView = Schema.Struct({
  workerId: TrimmedNonEmptyString,
  botId: BotId,
  workerEnvironmentId: TrimmedNonEmptyString,
  workerThreadId: Schema.NullOr(TrimmedNonEmptyString),
  title: Schema.NullOr(Schema.String),
  status: TrimmedNonEmptyString,
  runStatus: Schema.optionalKey(Schema.String),
  controlState: Schema.optionalKey(Schema.String),
  itemId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  updatedAt: IsoDateTime,
});
export type BotSwitchSourceBoundWorkerView = typeof BotSwitchSourceBoundWorkerView.Type;

export const BotSwitchPreflightResult = Schema.Struct({
  ok: Schema.Boolean,
  botId: BotId,
  targetMachineId: TrimmedNonEmptyString,
  requiredTools: Schema.Array(Schema.String),
  checkedAt: IsoDateTime,
  /** Whether Home (the request's authority) could answer and reach the source machine. */
  sourceReachability: BotSwitchSourceReachability,
  homeReachable: Schema.Boolean,
  /** Last recorded coordinator-state confirmation, or null when no watermark exists. */
  lastConfirmedAt: Schema.NullOr(IsoDateTime),
  unresolvedActions: Schema.Array(BotSwitchUnresolvedActionView),
  sourceBoundWorkers: Schema.Array(BotSwitchSourceBoundWorkerView),
});
export type BotSwitchPreflightResult = typeof BotSwitchPreflightResult.Type;

/** What one completed `bots.switch.move` did, including the digest the target machine computed. */
const BotSwitchMoveResultView = Schema.Struct({
  replayed: Schema.Boolean,
  botId: BotId,
  switchId: TrimmedNonEmptyString,
  fromMachineId: TrimmedNonEmptyString,
  toMachineId: TrimmedNonEmptyString,
  expectedEpoch: PositiveInt,
  newEpoch: PositiveInt,
  snapshotDigest: TrimmedNonEmptyString,
  materializedDir: Schema.String,
  verifiedFiles: NonNegativeInt,
  revokedSource: Schema.Boolean,
  state: BotCoordinatorStateView,
});

const BotBackupManifestView = Schema.Struct({
  format: Schema.Literal("t3-bot-backup"),
  manifestVersion: NonNegativeInt,
  createdAt: IsoDateTime,
  db: Schema.Struct({
    path: Schema.String,
    sha256: TrimmedNonEmptyString,
    bytes: NonNegativeInt,
    schemaVersion: NonNegativeInt,
  }),
  blobs: Schema.Array(
    Schema.Struct({
      sha256: TrimmedNonEmptyString,
      bytes: NonNegativeInt,
    }),
  ),
  manifestDigest: TrimmedNonEmptyString,
});

const BotBackupVerificationView = Schema.Struct({
  backupDir: Schema.String,
  manifest: BotBackupManifestView,
  dbPath: Schema.String,
});

const BotBackupRestoreView = Schema.Struct({
  restored: Schema.Boolean,
  backupId: TrimmedNonEmptyString,
  schemaVersion: NonNegativeInt,
  blobCount: NonNegativeInt,
  frozenOutboxCount: NonNegativeInt,
  rollbackBackupDir: Schema.String,
  requiresCoordinatorReconfirm: Schema.Boolean,
});

const BotImportFileItemView = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["soul", "memory", "memory_topic", "skill"]),
  group: Schema.Literal("comes_over"),
  sourcePath: Schema.String,
  targetPath: Schema.String,
  sha256: TrimmedNonEmptyString,
  bytes: NonNegativeInt,
  content: Schema.String,
});

const BotImportScheduleItemView = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literal("schedule"),
  group: Schema.Literal("comes_over"),
  sourcePath: Schema.String,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  schedule: Schema.String,
  timeZone: Schema.String,
  enabled: Schema.Literal(false),
  sha256: TrimmedNonEmptyString,
  bytes: NonNegativeInt,
});

const BotImportExcludedView = Schema.Struct({
  path: Schema.String,
  category: Schema.Literals(["chat_history", "model_config", "secret", "unsupported"]),
  reason: Schema.String,
});

const BotImportPlanView = Schema.Struct({
  sourceDir: Schema.String,
  scannedAt: IsoDateTime,
  items: Schema.Array(Schema.Union([BotImportFileItemView, BotImportScheduleItemView])),
  excluded: Schema.Array(BotImportExcludedView),
  warnings: Schema.Array(Schema.String),
});

const BotImportAppliedView = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["soul", "memory", "memory_topic", "skill", "schedule"]),
  status: Schema.Literals(["imported", "updated"]),
  targetPath: Schema.optionalKey(Schema.String),
  automationId: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});

const BotImportSkippedView = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["soul", "memory", "memory_topic", "skill", "schedule"]),
  reason: Schema.Literals([
    "not_selected",
    "already_imported",
    "already_present",
    "user_edited",
    "invalid_schedule",
  ]),
  detail: Schema.optionalKey(Schema.String),
});

const BotImportApplyResultView = Schema.Struct({
  botId: Schema.String,
  applied: Schema.Array(BotImportAppliedView),
  skipped: Schema.Array(BotImportSkippedView),
  warnings: Schema.Array(Schema.String),
});

const BotChatsListInput = Schema.Struct({
  botId: BotId,
  kind: Schema.optionalKey(BotChatKind),
  status: Schema.optionalKey(BotChatStatus),
});

export const BotChatHistoryAttachmentView = Schema.Struct({
  sha256: TrimmedNonEmptyString,
  bytes: NonNegativeInt,
  name: Schema.optionalKey(Schema.String),
  mimeType: Schema.optionalKey(Schema.String),
});
export type BotChatHistoryAttachmentView = typeof BotChatHistoryAttachmentView.Type;

export const BotChatHistorySegmentView = Schema.Struct({
  chatId: TrimmedNonEmptyString,
  generation: PositiveInt,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  originEventId: TrimmedNonEmptyString,
  originSeq: NonNegativeInt,
  role: Schema.Literals(["user", "assistant", "tool", "system"]),
  source: Schema.NullOr(
    Schema.Literals([
      "owner",
      "automation",
      "connector",
      "worker",
      "look_around",
      "tidy_up",
      "group",
      "system",
      "other",
    ]),
  ),
  commandId: Schema.NullOr(Schema.String),
  messageId: Schema.NullOr(Schema.String),
  text: Schema.String,
  attachments: Schema.Array(BotChatHistoryAttachmentView),
  status: Schema.Literals(["complete", "interrupted"]),
  occurredAt: IsoDateTime,
  syncedAt: IsoDateTime,
  homeSeq: Schema.NullOr(NonNegativeInt),
  homeOrderState: Schema.NullOr(Schema.Literals(["assigned", "late", "recovered"])),
  homeSeqOrigin: Schema.NullOr(Schema.Literals(["legacy_backfill", "arrival"])),
});
export type BotChatHistorySegmentView = typeof BotChatHistorySegmentView.Type;

export const BotChatsHistoryInput = Schema.Struct({
  botId: BotId,
  chatId: TrimmedNonEmptyString,
  generation: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(PositiveInt),
});
export type BotChatsHistoryInput = typeof BotChatsHistoryInput.Type;

export const BotChatsHistoryResult = Schema.Struct({
  chatId: TrimmedNonEmptyString,
  segments: Schema.Array(BotChatHistorySegmentView),
});
export type BotChatsHistoryResult = typeof BotChatsHistoryResult.Type;

const BotItemCommentsListInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
});

const BotWaitsListInput = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  itemId: Schema.optionalKey(TrimmedNonEmptyString),
  kind: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotWorkersControlStateView = Schema.Literals([
  "user_owned",
  "bot_managed",
  "user_taken_over",
]);

const BotWorkersListInput = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  /** Native run state of the worker thread, never its control state. */
  status: Schema.optionalKey(BotWorkerRunStatusView),
  /** Who controls the worker thread; independent from its native run state. */
  controlState: Schema.optionalKey(BotWorkersControlStateView),
  targetEnvironmentId: Schema.optionalKey(EnvironmentId),
});

export const BotWorkerStopInput = Schema.Struct({
  botId: BotId,
  workerId: TrimmedNonEmptyString,
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type BotWorkerStopInput = typeof BotWorkerStopInput.Type;

export const BotWorkerStopResult = Schema.Struct({
  stopped: Schema.Boolean,
  workerId: TrimmedNonEmptyString,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  status: Schema.Literals(["interrupted", "already_idle"]),
});
export type BotWorkerStopResult = typeof BotWorkerStopResult.Type;

export const BotSummariesListInput = Schema.Struct({
  botIds: Schema.optionalKey(Schema.Array(BotId)),
});
export type BotSummariesListInput = typeof BotSummariesListInput.Type;

export const BotSummariesListResult = Schema.Struct({
  summaries: Schema.Array(
    Schema.Struct({
      bot: BotRecordView,
      now: BotNowView,
    }),
  ),
});
export type BotSummariesListResult = typeof BotSummariesListResult.Type;

const BotActionsListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optionalKey(
    Schema.Literals([
      "pending",
      "claimed",
      "dispatched_unknown",
      "accepted",
      "frozen_unknown",
      "completed",
      "cancelled",
      "rejected",
    ]),
  ),
  limit: Schema.optionalKey(PositiveInt),
});

const BotActionsRecheckInput = Schema.Struct({
  botId: BotId,
  actionId: TrimmedNonEmptyString,
});

const BotActionsRecheckResult = Schema.Struct({
  action: BotActionTraceView,
  /** False while the target still cannot prove what happened to the command. */
  resolved: Schema.Boolean,
});

const BotChatsEnsureReadyInput = Schema.Struct({
  botId: BotId,
  chatId: TrimmedNonEmptyString,
});

const BotWaitDecisionView = Schema.Struct({
  kind: Schema.Literals(["approve", "reject", "answer"]),
  text: Schema.optionalKey(Schema.String),
});

const BotWaitsAnswerInput = Schema.Struct({
  botId: BotId,
  waitId: TrimmedNonEmptyString,
  clientRequestId: TrimmedNonEmptyString,
  expectedVersion: Schema.optionalKey(NonNegativeInt),
  decision: BotWaitDecisionView,
});

const BotWaitStateView = Schema.Struct({
  waitId: TrimmedNonEmptyString,
  botId: BotId,
  kind: TrimmedNonEmptyString,
  status: Schema.Literals(["active", "resolved", "cancelled", "expired"]),
  version: NonNegativeInt,
  resolution: Schema.NullOr(Schema.String),
  resolvedAt: Schema.NullOr(IsoDateTime),
  decision: Schema.NullOr(BotWaitDecisionView),
});

const BotWaitsAnswerResult = Schema.Struct({
  outcome: Schema.Literals(["applied", "replayed", "already_resolved"]),
  wait: BotWaitStateView,
  deliveryActionId: Schema.NullOr(Schema.String),
  deliveryDeferredReason: Schema.NullOr(Schema.String),
  /** Set when the decision was saved but no longer matches the request it was made for. */
  notice: Schema.optionalKey(Schema.NullOr(Schema.String)),
  staleOriginalRequest: Schema.optionalKey(Schema.Boolean),
});

const BotHandoffThreadInput = Schema.Struct({
  clientRequestId: TrimmedNonEmptyString,
  botId: BotId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  goal: Schema.optionalKey(Schema.String),
  targetChatId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
});

const BotAutomationsListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optionalKey(BotAutomationStatusView),
});

const BotAutomationUpsertInput = Schema.Struct({
  botId: BotId,
  automationId: Schema.optionalKey(TrimmedNonEmptyString),
  title: TrimmedNonEmptyString,
  prompt: Schema.String,
  schedule: Schema.String,
  timeZone: TrimmedNonEmptyString,
  deliveryTarget: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(BotAutomationStatusView),
  /** Event trigger an automation listens on, when it is not a cron/RRULE schedule. */
  eventSource: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** One-shot run instant; mirrors the `once:<iso>` schedule form for typed callers. */
  onceAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});

const BotAutomationIdInput = Schema.Struct({
  automationId: TrimmedNonEmptyString,
});

export const BotAutomationDeleteInput = Schema.Struct({
  automationId: TrimmedNonEmptyString,
  expectedEpoch: Schema.optionalKey(PositiveInt),
});
export type BotAutomationDeleteInput = typeof BotAutomationDeleteInput.Type;

export const BotAutomationDeleteResult = Schema.Struct({
  automationId: TrimmedNonEmptyString,
  deleted: Schema.Boolean,
});
export type BotAutomationDeleteResult = typeof BotAutomationDeleteResult.Type;

export const BotAutomationCancelRunInput = Schema.Struct({
  runId: TrimmedNonEmptyString,
  expectedEpoch: Schema.optionalKey(PositiveInt),
});
export type BotAutomationCancelRunInput = typeof BotAutomationCancelRunInput.Type;

export const BotAutomationCancelRunResult = Schema.Struct({
  run: BotAutomationRunView,
});
export type BotAutomationCancelRunResult = typeof BotAutomationCancelRunResult.Type;

export const BotAutomationsListRunsInput = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  automationId: Schema.optionalKey(TrimmedNonEmptyString),
  limit: Schema.optionalKey(PositiveInt),
});
export type BotAutomationsListRunsInput = typeof BotAutomationsListRunsInput.Type;

export const BotWebhookTargetInput = Schema.Struct({
  botId: BotId,
  automationId: TrimmedNonEmptyString,
});
export type BotWebhookTargetInput = typeof BotWebhookTargetInput.Type;

export const BotWebhookCreateInput = Schema.Struct({
  botId: BotId,
  automationId: TrimmedNonEmptyString,
  chatId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  hmacSecret: Schema.optionalKey(TrimmedNonEmptyString),
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type BotWebhookCreateInput = typeof BotWebhookCreateInput.Type;

export const BotWebhookSignatureUpdateInput = Schema.Struct({
  botId: BotId,
  automationId: TrimmedNonEmptyString,
  hmacEnabled: Schema.Boolean,
  hmacSecret: Schema.optionalKey(TrimmedNonEmptyString),
  rotateSecret: Schema.optionalKey(Schema.Boolean),
});
export type BotWebhookSignatureUpdateInput = typeof BotWebhookSignatureUpdateInput.Type;

export const BotWebhookMutationResult = Schema.Struct({
  webhook: BotWebhookView,
  /** Present only when this call explicitly set or generated the HMAC secret. */
  hmacSecret: Schema.optionalKey(Schema.String),
});
export type BotWebhookMutationResult = typeof BotWebhookMutationResult.Type;

export const BotAutomationsListRunsResult = Schema.Struct({
  runs: Schema.Array(BotAutomationRunView),
});
export type BotAutomationsListRunsResult = typeof BotAutomationsListRunsResult.Type;

export const BotProactiveKind = Schema.Literals(["look_around", "tidy_up"]);
export type BotProactiveKind = typeof BotProactiveKind.Type;

export const BotProactiveLookAroundSettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** Five-field cron expression or RRULE for the Look Around pass. */
  schedule: Schema.String,
  focus: Schema.String,
});
export type BotProactiveLookAroundSettings = typeof BotProactiveLookAroundSettings.Type;

export const BotProactiveTidyUpSettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** Five-field cron expression or RRULE for memory upkeep. */
  schedule: Schema.String,
});
export type BotProactiveTidyUpSettings = typeof BotProactiveTidyUpSettings.Type;

export const BotProactiveSettingsView = Schema.Struct({
  botId: BotId,
  lookAround: BotProactiveLookAroundSettings,
  tidyUp: BotProactiveTidyUpSettings,
  /** Memory revision a Tidy Up pass wrote, so a client can offer one-step undo. */
  lastTidyRevisionId: Schema.optionalKey(Schema.NullOr(PositiveInt)),
  updatedAt: Schema.NullOr(IsoDateTime),
});
export type BotProactiveSettingsView = typeof BotProactiveSettingsView.Type;

export const BotProactiveSaveInput = Schema.Struct({
  botId: BotId,
  lookAround: Schema.optionalKey(BotProactiveLookAroundSettings),
  tidyUp: Schema.optionalKey(BotProactiveTidyUpSettings),
});
export type BotProactiveSaveInput = typeof BotProactiveSaveInput.Type;

export const BotProactiveRunNowInput = Schema.Struct({
  botId: BotId,
  kind: BotProactiveKind,
});
export type BotProactiveRunNowInput = typeof BotProactiveRunNowInput.Type;

export const BotProactiveRunNowResult = Schema.Struct({
  run: BotAutomationRunView,
});
export type BotProactiveRunNowResult = typeof BotProactiveRunNowResult.Type;

export const BotSuggestionStatus = Schema.Literals(["open", "accepted", "dismissed"]);
export type BotSuggestionStatus = typeof BotSuggestionStatus.Type;

export const BotSuggestionView = Schema.Struct({
  suggestionId: TrimmedNonEmptyString,
  botId: BotId,
  runId: Schema.NullOr(TrimmedNonEmptyString),
  title: TrimmedNonEmptyString,
  why: Schema.String,
  ask: Schema.String,
  link: Schema.NullOr(Schema.String),
  source: Schema.NullOr(Schema.String),
  status: BotSuggestionStatus,
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type BotSuggestionView = typeof BotSuggestionView.Type;

export const BotSuggestionsListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optionalKey(BotSuggestionStatus),
});
export type BotSuggestionsListInput = typeof BotSuggestionsListInput.Type;

export const BotSuggestionsListResult = Schema.Struct({
  suggestions: Schema.Array(BotSuggestionView),
});
export type BotSuggestionsListResult = typeof BotSuggestionsListResult.Type;

export const BotSuggestionActionInput = Schema.Struct({
  suggestionId: TrimmedNonEmptyString,
});
export type BotSuggestionActionInput = typeof BotSuggestionActionInput.Type;

export const BotSuggestionActionResult = Schema.Struct({
  suggestion: BotSuggestionView,
  /** Thread an accepted suggestion started, when accepting it kicked off work. */
  startedThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  startedRunId: Schema.optionalKey(Schema.NullOr(RunId)),
});
export type BotSuggestionActionResult = typeof BotSuggestionActionResult.Type;

export const BotTidyUpUndoInput = Schema.Struct({
  botId: BotId,
  revisionId: PositiveInt,
});
export type BotTidyUpUndoInput = typeof BotTidyUpUndoInput.Type;

export const BotTidyUpUndoResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  revertedFromRevision: PositiveInt,
  createdAt: IsoDateTime,
  replayed: Schema.Boolean,
  diff: Schema.optionalKey(Schema.String),
  run: Schema.optionalKey(BotAutomationRunView),
});
export type BotTidyUpUndoResult = typeof BotTidyUpUndoResult.Type;

export const BotFoldersListInput = Schema.Struct({});
export type BotFoldersListInput = typeof BotFoldersListInput.Type;

export const BotFoldersListResult = Schema.Struct({
  folders: Schema.Array(BotFolderView),
});
export type BotFoldersListResult = typeof BotFoldersListResult.Type;

export const BotFolderUpsertInput = Schema.Struct({
  folderId: Schema.optionalKey(BotFolderId),
  name: TrimmedNonEmptyString,
  position: Schema.optionalKey(NonNegativeInt),
  collapsed: Schema.optionalKey(Schema.Boolean),
});
export type BotFolderUpsertInput = typeof BotFolderUpsertInput.Type;

export const BotFolderUpsertResult = Schema.Struct({
  folder: BotFolderView,
});
export type BotFolderUpsertResult = typeof BotFolderUpsertResult.Type;

export const BotFolderDeleteInput = Schema.Struct({
  folderId: BotFolderId,
});
export type BotFolderDeleteInput = typeof BotFolderDeleteInput.Type;

export const BotFolderDeleteResult = Schema.Struct({
  folderId: BotFolderId,
  deleted: Schema.Boolean,
});
export type BotFolderDeleteResult = typeof BotFolderDeleteResult.Type;

const BotConnectorsListInput = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  platform: Schema.optionalKey(BotConnectorPlatform),
});

/** Write-only connector secrets; account views never echo these fields. */
export const BotConnectorCredentials = Schema.Struct({
  botToken: Schema.optionalKey(Schema.String),
  appToken: Schema.optionalKey(Schema.String),
  appId: Schema.optionalKey(Schema.String),
  appSecret: Schema.optionalKey(Schema.String),
  verificationToken: Schema.optionalKey(Schema.String),
  signingSecret: Schema.optionalKey(Schema.String),
  apiBaseUrl: Schema.optionalKey(Schema.String),
  secretRef: Schema.optionalKey(Schema.String),
  /** Optional identity hints for platforms that mention the bot as a user (Slack). */
  botUserId: Schema.optionalKey(Schema.String),
  botUsername: Schema.optionalKey(Schema.String),
});
export type BotConnectorCredentials = typeof BotConnectorCredentials.Type;

export const BotConnectorsConnectInput = Schema.Struct({
  botId: BotId,
  platform: BotConnectorPlatform,
  accountId: TrimmedNonEmptyString,
  displayName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pairingCode: Schema.optionalKey(Schema.String),
  allowedSenderIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /** Lark region for this app; defaults to feishu for legacy webhook connects. */
  region: Schema.optionalKey(LarkRegion),
  /** Lark delivery mode; defaults to webhook so existing verification-token setups keep working. */
  connectionMode: Schema.optionalKey(LarkConnectionMode),
  credentials: Schema.optionalKey(BotConnectorCredentials),
});
export type BotConnectorsConnectInput = typeof BotConnectorsConnectInput.Type;

const BotConnectorsDisconnectInput = Schema.Struct({
  platform: BotConnectorPlatform,
  accountId: TrimmedNonEmptyString,
});

export const BotConnectorsLarkStartQrInput = Schema.Struct({
  botId: BotId,
  region: LarkRegion,
  /** Optional account id to create or replace; omitted lets the server mint one. */
  accountId: Schema.optionalKey(TrimmedNonEmptyString),
  displayName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  botName: Schema.optionalKey(TrimmedNonEmptyString),
  botDesc: Schema.optionalKey(Schema.String),
});
export type BotConnectorsLarkStartQrInput = typeof BotConnectorsLarkStartQrInput.Type;

export const BotConnectorsLarkStartQrResult = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  verificationUriComplete: TrimmedNonEmptyString,
  intervalSec: NonNegativeInt,
  /** Epoch milliseconds when the QR session expires. */
  expiresAt: NonNegativeInt,
  expiresInSec: NonNegativeInt,
  region: LarkRegion,
});
export type BotConnectorsLarkStartQrResult = typeof BotConnectorsLarkStartQrResult.Type;

export const BotConnectorsLarkPollQrInput = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
});
export type BotConnectorsLarkPollQrInput = typeof BotConnectorsLarkPollQrInput.Type;

export const BotConnectorsLarkPollQrResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("pending"),
    region: LarkRegion,
    nextIntervalSec: NonNegativeInt,
  }),
  Schema.Struct({
    status: Schema.Literal("domain_switched"),
    region: LarkRegion,
    nextIntervalSec: NonNegativeInt,
  }),
  Schema.Struct({
    status: Schema.Literal("connected"),
    account: BotConnectorAccountView,
  }),
  Schema.Struct({
    status: Schema.Literal("pending_enable"),
    account: BotConnectorAccountView,
  }),
  Schema.Struct({
    status: Schema.Literal("pending_admin"),
    account: BotConnectorAccountView,
  }),
  Schema.Struct({ status: Schema.Literal("expired") }),
  Schema.Struct({
    status: Schema.Literal("denied"),
    message: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    status: Schema.Literal("error"),
    error: Schema.String,
    message: Schema.optionalKey(Schema.String),
  }),
]);
export type BotConnectorsLarkPollQrResult = typeof BotConnectorsLarkPollQrResult.Type;

export const BotConnectorsLarkCancelQrInput = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
});
export type BotConnectorsLarkCancelQrInput = typeof BotConnectorsLarkCancelQrInput.Type;

export const BotConnectorsLarkCancelQrResult = Schema.Struct({
  cancelled: Schema.Boolean,
});
export type BotConnectorsLarkCancelQrResult = typeof BotConnectorsLarkCancelQrResult.Type;

export const BotConnectorsTelegramSetupInput = Schema.Struct({
  botToken: TrimmedNonEmptyString,
  /** Explicit opt-in to delete a webhook owned by another endpoint before polling. */
  deleteExistingWebhook: Schema.optionalKey(Schema.Boolean),
  /** Alias kept for clients that name the same opt-in as clearing a webhook. */
  clearExistingWebhook: Schema.optionalKey(Schema.Boolean),
});
export type BotConnectorsTelegramSetupInput = typeof BotConnectorsTelegramSetupInput.Type;

export const BotConnectorsTelegramBotView = Schema.Struct({
  id: Schema.String,
  username: Schema.optionalKey(Schema.String),
  firstName: Schema.optionalKey(Schema.String),
  canJoinGroups: Schema.optionalKey(Schema.Boolean),
  canReadAllGroupMessages: Schema.optionalKey(Schema.Boolean),
});
export type BotConnectorsTelegramBotView = typeof BotConnectorsTelegramBotView.Type;

export const BotConnectorsTelegramWebhookView = Schema.Struct({
  url: Schema.String,
  pendingUpdateCount: Schema.optionalKey(NonNegativeInt),
  maxConnections: Schema.optionalKey(NonNegativeInt),
  lastErrorMessage: Schema.optionalKey(Schema.String),
});
export type BotConnectorsTelegramWebhookView = typeof BotConnectorsTelegramWebhookView.Type;

export const BotConnectorsTelegramSetupResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    bot: BotConnectorsTelegramBotView,
    webhook: BotConnectorsTelegramWebhookView,
    deletedExistingWebhook: Schema.Boolean,
  }),
  Schema.Struct({
    status: Schema.Literal("webhook_conflict"),
    bot: BotConnectorsTelegramBotView,
    webhookUrl: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    status: Schema.Literal("auth_error"),
    error: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal("error"),
    error: Schema.String,
    message: Schema.optionalKey(Schema.String),
  }),
]);
export type BotConnectorsTelegramSetupResult = typeof BotConnectorsTelegramSetupResult.Type;

export const BotGroupMemberInput = Schema.Struct({
  botId: TrimmedNonEmptyString,
  machineId: Schema.optionalKey(TrimmedNonEmptyString),
  handle: Schema.optionalKey(TrimmedNonEmptyString),
  sessionId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotGroupMemberInput = typeof BotGroupMemberInput.Type;

export const BotGroupsCreateInput = Schema.Struct({
  /** Stable creation intent id; a retry with the same id returns the first room and topic. */
  id: Schema.optionalKey(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  memberBotIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  members: Schema.optionalKey(Schema.Array(BotGroupMemberInput)),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  maxBotHopDepth: Schema.optionalKey(NonNegativeInt),
  /** Optional initial topic inserted atomically with the room. */
  initialTopicTitle: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotGroupsCreateInput = typeof BotGroupsCreateInput.Type;

export const BotGroupsCreateResult = Schema.Struct({
  group: BotGroupView,
  /** Present only when the create request asked for an initial topic. */
  initialThread: Schema.optionalKey(BotGroupThreadView),
});
export type BotGroupsCreateResult = typeof BotGroupsCreateResult.Type;

export const BotGroupsMembersListInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
});
export type BotGroupsMembersListInput = typeof BotGroupsMembersListInput.Type;

export const BotGroupsMembersListResult = Schema.Struct({
  members: Schema.Array(BotGroupMemberView),
});
export type BotGroupsMembersListResult = typeof BotGroupsMembersListResult.Type;

export const BotGroupsMembersAddInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  botId: TrimmedNonEmptyString,
  machineId: Schema.optionalKey(TrimmedNonEmptyString),
  handle: Schema.optionalKey(TrimmedNonEmptyString),
  sessionId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotGroupsMembersAddInput = typeof BotGroupsMembersAddInput.Type;

export const BotGroupsMembersAddResult = Schema.Struct({
  member: BotGroupMemberView,
});
export type BotGroupsMembersAddResult = typeof BotGroupsMembersAddResult.Type;

export const BotGroupsMembersRemoveInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  botId: TrimmedNonEmptyString,
  machineId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotGroupsMembersRemoveInput = typeof BotGroupsMembersRemoveInput.Type;

export const BotGroupsMembersRemoveResult = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  botId: TrimmedNonEmptyString,
  removed: Schema.Boolean,
  member: Schema.NullOr(BotGroupMemberView),
});
export type BotGroupsMembersRemoveResult = typeof BotGroupsMembersRemoveResult.Type;

const BotGroupsThreadNewInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  title: Schema.optionalKey(TrimmedNonEmptyString),
});

export const BotGroupsThreadDeleteInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
});
export type BotGroupsThreadDeleteInput = typeof BotGroupsThreadDeleteInput.Type;

export const BotGroupsThreadDeleteResult = Schema.Struct({
  groupId: Schema.String,
  threadId: Schema.String,
  deleted: Schema.Boolean,
});
export type BotGroupsThreadDeleteResult = typeof BotGroupsThreadDeleteResult.Type;

export const BotGroupsThreadsListInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  cursor: Schema.optionalKey(TrimmedNonEmptyString),
  limit: Schema.optionalKey(PositiveInt),
});
export type BotGroupsThreadsListInput = typeof BotGroupsThreadsListInput.Type;

export const BotGroupsThreadsListResult = Schema.Struct({
  threads: Schema.Array(BotGroupThreadView),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
});
export type BotGroupsThreadsListResult = typeof BotGroupsThreadsListResult.Type;

export const BotGroupsMessagesListInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
  beforeSequence: Schema.optionalKey(NonNegativeInt),
  afterSequence: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(PositiveInt),
});
export type BotGroupsMessagesListInput = typeof BotGroupsMessagesListInput.Type;

export const BotGroupsMessagesListResult = Schema.Struct({
  messages: Schema.Array(BotGroupMessageView),
  hasMore: Schema.Boolean,
  hasMoreOlder: Schema.Boolean,
  hasMoreNewer: Schema.Boolean,
  nextAfterSequence: NonNegativeInt,
  latestSequence: NonNegativeInt,
});
export type BotGroupsMessagesListResult = typeof BotGroupsMessagesListResult.Type;

const BotGroupsMessageSendInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
  senderKind: Schema.Literals(["user", "bot"]),
  senderId: TrimmedNonEmptyString,
  text: Schema.String,
  /** Stable per-intent replay key; omitted, the server mints one per call. */
  clientRequestId: Schema.optionalKey(Schema.String),
});

const BotGroupsRunStopInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
});

const BotSwitchPreflightInput = Schema.Struct({
  botId: BotId,
  targetEnvironmentId: EnvironmentId,
});

const BotSwitchInitiateInput = Schema.Struct({
  botId: BotId,
  targetEnvironmentId: EnvironmentId,
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BotSwitchCommitInput = Schema.Struct({
  switchId: TrimmedNonEmptyString,
});

export const BotSwitchMoveInput = Schema.Struct({
  botId: BotId,
  targetEnvironmentId: EnvironmentId,
  /** Stable per-intent id so a retry reconciles or replays the same switch instead of opening one. */
  switchId: Schema.optionalKey(TrimmedNonEmptyString),
  /** Same key + same request replays the stored result instead of moving again. */
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
  expectedEpoch: Schema.optionalKey(PositiveInt),
  sourceOffline: Schema.optionalKey(Schema.Boolean),
  requiredTools: Schema.optionalKey(Schema.Array(Schema.String)),
  requiredRepoPaths: Schema.optionalKey(Schema.Array(Schema.String)),
});

const BotSwitchCancelInput = Schema.Struct({
  botId: BotId,
  switchId: TrimmedNonEmptyString,
});

const BotSwitchReconfirmInput = Schema.Struct({
  botId: BotId,
  targetEnvironmentId: EnvironmentId,
  expectedEpoch: Schema.optionalKey(PositiveInt),
});

/**
 * The user re-binds one machine's recorded Home authority for a bot after its environment id
 * changed. Both ids are required: the caller must name the stale recorded value it replaces, so a
 * re-bind can never be inherited silently.
 */
const BotHomeAuthorityRebindInput = Schema.Struct({
  botId: BotId,
  expectedHomeMachineId: TrimmedNonEmptyString,
  homeMachineId: TrimmedNonEmptyString,
});

const BotHomeAuthorityRebindView = Schema.Struct({
  botId: BotId,
  previousHomeMachineId: Schema.NullOr(TrimmedNonEmptyString),
  homeMachineId: TrimmedNonEmptyString,
  reboundPreparations: NonNegativeInt,
});

const BotBackupCreateInput = Schema.Struct({
  outputDir: TrimmedNonEmptyString,
});

const BotBackupVerifyInput = Schema.Struct({
  backupDir: TrimmedNonEmptyString,
});

const BotBackupRestoreInput = Schema.Struct({
  backupDir: TrimmedNonEmptyString,
  confirmMaintenanceRestore: Schema.Boolean,
});

const BotImportPlanInput = Schema.Struct({
  sourceDir: TrimmedNonEmptyString,
});

export const BotImportApplyInput = Schema.Struct({
  sourceDir: TrimmedNonEmptyString,
  botId: Schema.optionalKey(BotId),
  dryRun: Schema.optionalKey(Schema.Boolean),
  selectedIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type BotImportApplyInput = typeof BotImportApplyInput.Type;

const WsBotChatsListRpc = Rpc.make(BOT_WS_METHODS.botChatsList, {
  payload: BotChatsListInput,
  success: Schema.Struct({ chats: Schema.Array(BotChatView) }),
  error: BotRpcFailure,
});

const WsBotChatsHistoryRpc = Rpc.make(BOT_WS_METHODS.botChatsHistory, {
  payload: BotChatsHistoryInput,
  success: BotChatsHistoryResult,
  error: BotRpcFailure,
});

const WsBotItemCommentsListRpc = Rpc.make(BOT_WS_METHODS.botItemCommentsList, {
  payload: BotItemCommentsListInput,
  success: Schema.Struct({ comments: Schema.Array(BotItemCommentView) }),
  error: BotRpcFailure,
});

const WsBotWaitsListRpc = Rpc.make(BOT_WS_METHODS.botWaitsList, {
  payload: BotWaitsListInput,
  success: Schema.Struct({ waits: Schema.Array(BotWaitView) }),
  error: BotRpcFailure,
});

const WsBotWorkersListRpc = Rpc.make(BOT_WS_METHODS.botWorkersList, {
  payload: BotWorkersListInput,
  success: Schema.Struct({ workers: Schema.Array(BotWorkerView) }),
  error: BotRpcFailure,
});

const WsBotWorkersStopRpc = Rpc.make(BOT_WS_METHODS.botWorkersStop, {
  payload: BotWorkerStopInput,
  success: BotWorkerStopResult,
  error: BotRpcFailure,
});

export const BotThreadResolveInput = Schema.Struct({
  threadId: ThreadId,
});
export type BotThreadResolveInput = typeof BotThreadResolveInput.Type;

export const BotThreadResolveResult = Schema.Struct({
  match: Schema.NullOr(
    Schema.Struct({
      botId: BotId,
      chatId: Schema.String,
      kind: Schema.String,
    }),
  ),
});
export type BotThreadResolveResult = typeof BotThreadResolveResult.Type;

const WsBotThreadResolveRpc = Rpc.make(BOT_WS_METHODS.botThreadResolve, {
  payload: BotThreadResolveInput,
  success: BotThreadResolveResult,
  error: BotRpcFailure,
});

const WsBotSummariesListRpc = Rpc.make(BOT_WS_METHODS.botSummariesList, {
  payload: BotSummariesListInput,
  success: BotSummariesListResult,
  error: BotRpcFailure,
});

const WsBotWorkspaceGetRpc = Rpc.make(BOT_WS_METHODS.botWorkspaceGet, {
  payload: BotWorkspaceGetInput,
  success: BotWorkspaceSnapshotView,
  error: BotRpcFailure,
});

const WsBotChangesListRpc = Rpc.make(BOT_WS_METHODS.botChangesList, {
  payload: BotChangesListInput,
  success: BotChangesListView,
  error: BotRpcFailure,
});

const WsBotHandoffThreadRpc = Rpc.make(BOT_WS_METHODS.botHandoffThread, {
  payload: BotHandoffThreadInput,
  success: BotHandoffResultView,
  error: BotRpcFailure,
});

const WsBotWaitsAnswerRpc = Rpc.make(BOT_WS_METHODS.botWaitsAnswer, {
  payload: BotWaitsAnswerInput,
  success: BotWaitsAnswerResult,
  error: BotRpcFailure,
});

const WsBotActionsListRpc = Rpc.make(BOT_WS_METHODS.botActionsList, {
  payload: BotActionsListInput,
  success: Schema.Struct({ actions: Schema.Array(BotActionTraceView) }),
  error: BotRpcFailure,
});

const WsBotActionsRecheckRpc = Rpc.make(BOT_WS_METHODS.botActionsRecheck, {
  payload: BotActionsRecheckInput,
  success: BotActionsRecheckResult,
  error: BotRpcFailure,
});

const WsBotChatsEnsureReadyRpc = Rpc.make(BOT_WS_METHODS.botChatsEnsureReady, {
  payload: BotChatsEnsureReadyInput,
  success: Schema.Struct({ chat: BotChatView }),
  error: BotRpcFailure,
});

const WsBotAutomationsListRpc = Rpc.make(BOT_WS_METHODS.botAutomationsList, {
  payload: BotAutomationsListInput,
  success: Schema.Struct({ automations: Schema.Array(BotAutomationView) }),
  error: BotRpcFailure,
});

const WsBotAutomationsUpsertRpc = Rpc.make(BOT_WS_METHODS.botAutomationsUpsert, {
  payload: BotAutomationUpsertInput,
  success: Schema.Struct({ automation: BotAutomationView }),
  error: BotRpcFailure,
});

const WsBotAutomationsPauseRpc = Rpc.make(BOT_WS_METHODS.botAutomationsPause, {
  payload: BotAutomationIdInput,
  success: Schema.Struct({ automation: BotAutomationView }),
  error: BotRpcFailure,
});

const WsBotAutomationsResumeRpc = Rpc.make(BOT_WS_METHODS.botAutomationsResume, {
  payload: BotAutomationIdInput,
  success: Schema.Struct({ automation: BotAutomationView }),
  error: BotRpcFailure,
});

const WsBotAutomationsRunNowRpc = Rpc.make(BOT_WS_METHODS.botAutomationsRunNow, {
  payload: BotAutomationIdInput,
  success: Schema.Struct({ run: BotAutomationRunView }),
  error: BotRpcFailure,
});

const WsBotAutomationsDeleteRpc = Rpc.make(BOT_WS_METHODS.botAutomationsDelete, {
  payload: BotAutomationDeleteInput,
  success: BotAutomationDeleteResult,
  error: BotRpcFailure,
});

const WsBotAutomationsCancelRunRpc = Rpc.make(BOT_WS_METHODS.botAutomationsCancelRun, {
  payload: BotAutomationCancelRunInput,
  success: BotAutomationCancelRunResult,
  error: BotRpcFailure,
});

const WsBotAutomationsListRunsRpc = Rpc.make(BOT_WS_METHODS.botAutomationsListRuns, {
  payload: BotAutomationsListRunsInput,
  success: BotAutomationsListRunsResult,
  error: BotRpcFailure,
});

const WsBotWebhooksGetRpc = Rpc.make(BOT_WS_METHODS.botWebhooksGet, {
  payload: BotWebhookTargetInput,
  success: Schema.Struct({ webhook: Schema.NullOr(BotWebhookView) }),
  error: BotRpcFailure,
});

const WsBotWebhooksCreateRpc = Rpc.make(BOT_WS_METHODS.botWebhooksCreate, {
  payload: BotWebhookCreateInput,
  success: BotWebhookMutationResult,
  error: BotRpcFailure,
});

const WsBotWebhooksRotateRpc = Rpc.make(BOT_WS_METHODS.botWebhooksRotate, {
  payload: BotWebhookTargetInput,
  success: BotWebhookMutationResult,
  error: BotRpcFailure,
});

const WsBotWebhooksSignatureUpdateRpc = Rpc.make(BOT_WS_METHODS.botWebhooksSignatureUpdate, {
  payload: BotWebhookSignatureUpdateInput,
  success: BotWebhookMutationResult,
  error: BotRpcFailure,
});

const WsBotWebhooksDeleteRpc = Rpc.make(BOT_WS_METHODS.botWebhooksDelete, {
  payload: BotWebhookTargetInput,
  success: BotAutomationDeleteResult,
  error: BotRpcFailure,
});

const WsBotConnectorsListRpc = Rpc.make(BOT_WS_METHODS.botConnectorsList, {
  payload: BotConnectorsListInput,
  success: Schema.Struct({ accounts: Schema.Array(BotConnectorAccountView) }),
  error: BotRpcFailure,
});

const WsBotConnectorsConnectRpc = Rpc.make(BOT_WS_METHODS.botConnectorsConnect, {
  payload: BotConnectorsConnectInput,
  success: Schema.Struct({ account: BotConnectorAccountView }),
  error: BotRpcFailure,
});

const WsBotConnectorsDisconnectRpc = Rpc.make(BOT_WS_METHODS.botConnectorsDisconnect, {
  payload: BotConnectorsDisconnectInput,
  success: Schema.Struct({ account: BotConnectorAccountView }),
  error: BotRpcFailure,
});

const WsBotConnectorsLarkStartQrRpc = Rpc.make(BOT_WS_METHODS.botConnectorsLarkStartQr, {
  payload: BotConnectorsLarkStartQrInput,
  success: BotConnectorsLarkStartQrResult,
  error: BotRpcFailure,
});

const WsBotConnectorsLarkPollQrRpc = Rpc.make(BOT_WS_METHODS.botConnectorsLarkPollQr, {
  payload: BotConnectorsLarkPollQrInput,
  success: BotConnectorsLarkPollQrResult,
  error: BotRpcFailure,
});

const WsBotConnectorsLarkCancelQrRpc = Rpc.make(BOT_WS_METHODS.botConnectorsLarkCancelQr, {
  payload: BotConnectorsLarkCancelQrInput,
  success: BotConnectorsLarkCancelQrResult,
  error: BotRpcFailure,
});

const WsBotConnectorsTelegramSetupRpc = Rpc.make(BOT_WS_METHODS.botConnectorsTelegramSetup, {
  payload: BotConnectorsTelegramSetupInput,
  success: BotConnectorsTelegramSetupResult,
  error: BotRpcFailure,
});

const WsBotFoldersListRpc = Rpc.make(BOT_WS_METHODS.botFoldersList, {
  payload: BotFoldersListInput,
  success: BotFoldersListResult,
  error: BotRpcFailure,
});

const WsBotFoldersUpsertRpc = Rpc.make(BOT_WS_METHODS.botFoldersUpsert, {
  payload: BotFolderUpsertInput,
  success: BotFolderUpsertResult,
  error: BotRpcFailure,
});

const WsBotFoldersDeleteRpc = Rpc.make(BOT_WS_METHODS.botFoldersDelete, {
  payload: BotFolderDeleteInput,
  success: BotFolderDeleteResult,
  error: BotRpcFailure,
});

const WsBotProactiveGetRpc = Rpc.make(BOT_WS_METHODS.botProactiveGet, {
  payload: BotIdInput,
  success: BotProactiveSettingsView,
  error: BotRpcFailure,
});

const WsBotProactiveSaveRpc = Rpc.make(BOT_WS_METHODS.botProactiveSave, {
  payload: BotProactiveSaveInput,
  success: BotProactiveSettingsView,
  error: BotRpcFailure,
});

const WsBotProactiveRunNowRpc = Rpc.make(BOT_WS_METHODS.botProactiveRunNow, {
  payload: BotProactiveRunNowInput,
  success: BotProactiveRunNowResult,
  error: BotRpcFailure,
});

const WsBotSuggestionsListRpc = Rpc.make(BOT_WS_METHODS.botSuggestionsList, {
  payload: BotSuggestionsListInput,
  success: BotSuggestionsListResult,
  error: BotRpcFailure,
});

const WsBotSuggestionsAcceptRpc = Rpc.make(BOT_WS_METHODS.botSuggestionsAccept, {
  payload: BotSuggestionActionInput,
  success: BotSuggestionActionResult,
  error: BotRpcFailure,
});

const WsBotSuggestionsDismissRpc = Rpc.make(BOT_WS_METHODS.botSuggestionsDismiss, {
  payload: BotSuggestionActionInput,
  success: BotSuggestionActionResult,
  error: BotRpcFailure,
});

const WsBotTidyUpUndoRpc = Rpc.make(BOT_WS_METHODS.botTidyUpUndo, {
  payload: BotTidyUpUndoInput,
  success: BotTidyUpUndoResult,
  error: BotRpcFailure,
});

const WsBotGroupsListRpc = Rpc.make(BOT_WS_METHODS.botGroupsList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ groups: Schema.Array(BotGroupView) }),
  error: BotRpcFailure,
});

const WsBotGroupsCreateRpc = Rpc.make(BOT_WS_METHODS.botGroupsCreate, {
  payload: BotGroupsCreateInput,
  success: BotGroupsCreateResult,
  error: BotRpcFailure,
});

const WsBotGroupsThreadNewRpc = Rpc.make(BOT_WS_METHODS.botGroupsThreadNew, {
  payload: BotGroupsThreadNewInput,
  success: Schema.Struct({ thread: BotGroupThreadView }),
  error: BotRpcFailure,
});

const WsBotGroupsThreadDeleteRpc = Rpc.make(BOT_WS_METHODS.botGroupsThreadDelete, {
  payload: BotGroupsThreadDeleteInput,
  success: BotGroupsThreadDeleteResult,
  error: BotRpcFailure,
});

const WsBotGroupsThreadsListRpc = Rpc.make(BOT_WS_METHODS.botGroupsThreadsList, {
  payload: BotGroupsThreadsListInput,
  success: BotGroupsThreadsListResult,
  error: BotRpcFailure,
});

const WsBotGroupsMessagesListRpc = Rpc.make(BOT_WS_METHODS.botGroupsMessagesList, {
  payload: BotGroupsMessagesListInput,
  success: BotGroupsMessagesListResult,
  error: BotRpcFailure,
});

const WsBotGroupsMessageSendRpc = Rpc.make(BOT_WS_METHODS.botGroupsMessageSend, {
  payload: BotGroupsMessageSendInput,
  success: BotGroupRouteView,
  error: BotRpcFailure,
});

const WsBotGroupsRunStopRpc = Rpc.make(BOT_WS_METHODS.botGroupsRunStop, {
  payload: BotGroupsRunStopInput,
  success: BotGroupRunStopView,
  error: BotRpcFailure,
});

const WsBotGroupsMembersListRpc = Rpc.make(BOT_WS_METHODS.botGroupsMembersList, {
  payload: BotGroupsMembersListInput,
  success: BotGroupsMembersListResult,
  error: BotRpcFailure,
});

const WsBotGroupsMembersAddRpc = Rpc.make(BOT_WS_METHODS.botGroupsMembersAdd, {
  payload: BotGroupsMembersAddInput,
  success: BotGroupsMembersAddResult,
  error: BotRpcFailure,
});

const WsBotGroupsMembersRemoveRpc = Rpc.make(BOT_WS_METHODS.botGroupsMembersRemove, {
  payload: BotGroupsMembersRemoveInput,
  success: BotGroupsMembersRemoveResult,
  error: BotRpcFailure,
});

const WsBotSwitchStatusRpc = Rpc.make(BOT_WS_METHODS.botSwitchStatus, {
  payload: BotIdInput,
  success: Schema.NullOr(BotCoordinatorStateView),
  error: BotRpcFailure,
});

const WsBotSwitchPreflightRpc = Rpc.make(BOT_WS_METHODS.botSwitchPreflight, {
  payload: BotSwitchPreflightInput,
  success: BotSwitchPreflightResult,
  error: BotRpcFailure,
});

const WsBotSwitchInitiateRpc = Rpc.make(BOT_WS_METHODS.botSwitchInitiate, {
  payload: BotSwitchInitiateInput,
  success: BotCoordinatorSwitchView,
  error: BotRpcFailure,
});

const WsBotSwitchCommitRpc = Rpc.make(BOT_WS_METHODS.botSwitchCommit, {
  payload: BotSwitchCommitInput,
  success: BotCoordinatorSwitchView,
  error: BotRpcFailure,
});

const WsBotSwitchMoveRpc = Rpc.make(BOT_WS_METHODS.botSwitchMove, {
  payload: BotSwitchMoveInput,
  success: BotSwitchMoveResultView,
  error: BotRpcFailure,
});

const WsBotSwitchCancelRpc = Rpc.make(BOT_WS_METHODS.botSwitchCancel, {
  payload: BotSwitchCancelInput,
  success: BotCoordinatorSwitchView,
  error: BotRpcFailure,
});

const WsBotSwitchReconfirmRpc = Rpc.make(BOT_WS_METHODS.botSwitchReconfirm, {
  payload: BotSwitchReconfirmInput,
  success: BotCoordinatorStateView,
  error: BotRpcFailure,
});

const WsBotHomeAuthorityRebindRpc = Rpc.make(BOT_WS_METHODS.botHomeAuthorityRebind, {
  payload: BotHomeAuthorityRebindInput,
  success: BotHomeAuthorityRebindView,
  error: BotRpcFailure,
});

const WsBotBackupCreateRpc = Rpc.make(BOT_WS_METHODS.botBackupCreate, {
  payload: BotBackupCreateInput,
  success: BotBackupManifestView,
  error: BotRpcFailure,
});

const WsBotBackupVerifyRpc = Rpc.make(BOT_WS_METHODS.botBackupVerify, {
  payload: BotBackupVerifyInput,
  success: BotBackupVerificationView,
  error: BotRpcFailure,
});

const WsBotBackupRestoreRpc = Rpc.make(BOT_WS_METHODS.botBackupRestore, {
  payload: BotBackupRestoreInput,
  success: BotBackupRestoreView,
  error: BotRpcFailure,
});

const WsBotImportPlanRpc = Rpc.make(BOT_WS_METHODS.botImportPlan, {
  payload: BotImportPlanInput,
  success: BotImportPlanView,
  error: BotRpcFailure,
});

const WsBotImportApplyRpc = Rpc.make(BOT_WS_METHODS.botImportApply, {
  payload: BotImportApplyInput,
  success: BotImportApplyResultView,
  error: BotRpcFailure,
});

export const BotWsRpcGroup = RpcGroup.make(
  WsBotListRpc,
  WsBotGetRpc,
  WsBotCreateRpc,
  WsBotOffersGetRpc,
  WsBotOffersPreviewRpc,
  WsBotOffersConfirmRpc,
  WsBotOffersDismissRpc,
  WsBotUpdateRpc,
  WsBotDeleteRpc,
  WsBotCopyRpc,
  WsBotTemplatesListRpc,
  WsBotTemplatesListCustomRpc,
  WsBotTemplatesSaveRpc,
  WsBotTemplatesDeleteRpc,
  WsBotHomeChatOpenRpc,
  WsBotHomeChatResetRpc,
  WsBotSideChatOpenRpc,
  WsBotSideChatCloseRpc,
  WsBotHomeFileReadRpc,
  WsBotHomeFileWriteRpc,
  WsBotMemoryRevisionsListRpc,
  WsBotMemoryRevisionUndoRpc,
  WsBotHomeWriteIntentsListRpc,
  WsBotHomeWriteIntentRetryRpc,
  WsBotHomeWriteIntentAbandonRpc,
  WsBotItemListRpc,
  WsBotItemGetRpc,
  WsBotItemCreateRpc,
  WsBotItemUpdateRpc,
  WsBotItemReassignRpc,
  WsBotItemCommentAddRpc,
  WsBotWaitUpsertRpc,
  WsBotWaitResolveRpc,
  WsBotNowGetRpc,
  WsBotThreadControlGetRpc,
  WsBotThreadControlTakeOverRpc,
  WsBotThreadControlHandBackRpc,
  WsBotChatsListRpc,
  WsBotChatsHistoryRpc,
  WsBotItemCommentsListRpc,
  WsBotWaitsListRpc,
  WsBotWorkersListRpc,
  WsBotWorkersStopRpc,
  WsBotThreadResolveRpc,
  WsBotSummariesListRpc,
  WsBotWorkspaceGetRpc,
  WsBotChangesListRpc,
  WsBotHandoffThreadRpc,
  WsBotWaitsAnswerRpc,
  WsBotActionsListRpc,
  WsBotActionsRecheckRpc,
  WsBotChatsEnsureReadyRpc,
  WsBotAutomationsListRpc,
  WsBotAutomationsUpsertRpc,
  WsBotAutomationsPauseRpc,
  WsBotAutomationsResumeRpc,
  WsBotAutomationsRunNowRpc,
  WsBotAutomationsDeleteRpc,
  WsBotAutomationsCancelRunRpc,
  WsBotAutomationsListRunsRpc,
  WsBotWebhooksGetRpc,
  WsBotWebhooksCreateRpc,
  WsBotWebhooksRotateRpc,
  WsBotWebhooksSignatureUpdateRpc,
  WsBotWebhooksDeleteRpc,
  WsBotConnectorsListRpc,
  WsBotConnectorsConnectRpc,
  WsBotConnectorsDisconnectRpc,
  WsBotConnectorsLarkStartQrRpc,
  WsBotConnectorsLarkPollQrRpc,
  WsBotConnectorsLarkCancelQrRpc,
  WsBotConnectorsTelegramSetupRpc,
  WsBotFoldersListRpc,
  WsBotFoldersUpsertRpc,
  WsBotFoldersDeleteRpc,
  WsBotProactiveGetRpc,
  WsBotProactiveSaveRpc,
  WsBotProactiveRunNowRpc,
  WsBotSuggestionsListRpc,
  WsBotSuggestionsAcceptRpc,
  WsBotSuggestionsDismissRpc,
  WsBotTidyUpUndoRpc,
  WsBotGroupsListRpc,
  WsBotGroupsCreateRpc,
  WsBotGroupsThreadNewRpc,
  WsBotGroupsThreadDeleteRpc,
  WsBotGroupsThreadsListRpc,
  WsBotGroupsMessagesListRpc,
  WsBotGroupsMessageSendRpc,
  WsBotGroupsRunStopRpc,
  WsBotGroupsMembersListRpc,
  WsBotGroupsMembersAddRpc,
  WsBotGroupsMembersRemoveRpc,
  WsBotSwitchStatusRpc,
  WsBotSwitchPreflightRpc,
  WsBotSwitchInitiateRpc,
  WsBotSwitchCommitRpc,
  WsBotSwitchMoveRpc,
  WsBotSwitchCancelRpc,
  WsBotSwitchReconfirmRpc,
  WsBotHomeAuthorityRebindRpc,
  WsBotBackupCreateRpc,
  WsBotBackupVerifyRpc,
  WsBotBackupRestoreRpc,
  WsBotImportPlanRpc,
  WsBotImportApplyRpc,
);
