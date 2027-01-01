/**
 * Bot client state and the bot RPC surface, shared by web and mobile.
 *
 * Bot RPCs are not part of `WsRpcGroup` (see `BotWsRpcGroup` in `@t3tools/contracts/rpc`), so this
 * module lists their method names and keeps the state helpers React-free.
 */
import { WS_METHODS } from "@t3tools/contracts/rpc";

export * from "./botState.ts";
export * from "./botSoul.ts";
export * from "./knownBotThreads.ts";
export * from "./botMascot.ts";
export * from "./chaosBrandMascot.ts";
export * from "./botCapabilities.ts";
export * from "./botRpcPool.ts";
export * from "./botSocketAuthorization.ts";
export * from "./botRpcClient.ts";
export * from "./botEnvironmentGuard.ts";
export * from "./botWorkspaceLoader.ts";
export * from "./botChangesSync.ts";
export * from "./botStatusCopy.ts";
export * from "./botItemReassignment.ts";
export * from "./botHomeWriteIntents.ts";
export * from "./botOffers.ts";
export * from "./botTemplateCopy.ts";
export * from "./botGroups.ts";
export * from "./botGroupDrafts.ts";
export * from "./botGroupMentionComposer.ts";
export * from "./botSchedulePresets.ts";
export * from "./botWebhooks.ts";
export * from "./larkQrSetup.ts";
export * from "./serializedFieldSave.ts";
export {
  friendlyTimeZoneLabel,
  safeSuggestionLink,
  suggestionLinkLabel,
} from "./botSchedulePresets.ts";

/**
 * Batched bot reads, re-exported under their contract names. `bots.workspace.get` replaces the
 * per-resource fan-out (including one comments read per item) and `bots.changes.list` carries
 * the incremental `bot_changes` cursor.
 */
export const BOT_WORKSPACE_WS_METHODS = {
  workspaceGet: WS_METHODS.botWorkspaceGet,
  changesList: WS_METHODS.botChangesList,
  summariesList: WS_METHODS.botSummariesList,
} as const;

/** Wire method names of `BotWsRpcGroup`, in the same `domain.action` shape as `WS_METHODS`. */
export const BOT_WS_METHODS = {
  list: "bots.list",
  get: "bots.get",
  create: "bots.create",
  update: "bots.update",
  delete: "bots.delete",
  copy: "bots.copy",
  templatesList: "bots.templates.list",
  templatesListCustom: "bots.templates.listCustom",
  templatesSave: "bots.templates.save",
  templatesDelete: "bots.templates.delete",
  homeChatOpen: "bots.homeChat.open",
  homeChatReset: "bots.homeChat.reset",
  sideChatOpen: "bots.sideChat.open",
  sideChatClose: "bots.sideChat.close",
  homeFileRead: "bots.homeFile.read",
  homeFileWrite: "bots.homeFile.write",
  memoryRevisionsList: "bots.memoryRevisions.list",
  memoryRevisionUndo: "bots.memoryRevision.undo",
  itemList: "bots.items.list",
  itemGet: "bots.items.get",
  itemCreate: "bots.items.create",
  itemUpdate: "bots.items.update",
  itemReassign: "bots.items.reassign",
  itemCommentAdd: "bots.items.comment.add",
  waitUpsert: "bots.waits.upsert",
  waitResolve: "bots.waits.resolve",
  waitsAnswer: "bots.waits.answer",
  actionsList: "bots.actions.list",
  actionsRecheck: "bots.actions.recheck",
  chatsEnsureReady: "bots.chats.ensureReady",
  nowGet: "bots.now.get",
  workspaceGet: "bots.workspace.get",
  changesList: "bots.changes.list",
  threadResolve: "bots.thread.resolve",
  summariesList: "bots.summaries.list",
  threadControlGet: "bots.threadControl.get",
  threadControlTakeOver: "bots.threadControl.takeOver",
  threadControlHandBack: "bots.threadControl.handBack",
  chatsList: "bots.chats.list",
  chatsHistory: "bots.chats.history",
  itemCommentsList: "bots.items.comments.list",
  waitsList: "bots.waits.list",
  workersList: "bots.workers.list",
  workersStop: "bots.workers.stop",
  handoffThread: "bots.handoff.thread",
  automationsList: "bots.automations.list",
  automationsUpsert: "bots.automations.upsert",
  automationsPause: "bots.automations.pause",
  automationsResume: "bots.automations.resume",
  automationsRunNow: "bots.automations.runNow",
  automationsDelete: "bots.automations.delete",
  automationsCancelRun: "bots.automations.cancelRun",
  automationsListRuns: "bots.automations.listRuns",
  webhooksGet: "bots.webhooks.get",
  webhooksCreate: "bots.webhooks.create",
  webhooksRotate: "bots.webhooks.rotate",
  webhooksSignatureUpdate: "bots.webhooks.signature.update",
  webhooksDelete: "bots.webhooks.delete",
  connectorsList: "bots.connectors.list",
  connectorsConnect: "bots.connectors.connect",
  connectorsDisconnect: "bots.connectors.disconnect",
  connectorsLarkStartQr: "bots.connectors.lark.startQr",
  connectorsLarkPollQr: "bots.connectors.lark.pollQr",
  connectorsLarkCancelQr: "bots.connectors.lark.cancelQr",
  connectorsTelegramSetup: "bots.connectors.telegram.setup",
  foldersList: "bots.folders.list",
  foldersUpsert: "bots.folders.upsert",
  foldersDelete: "bots.folders.delete",
  proactiveGet: "bots.proactive.get",
  proactiveSave: "bots.proactive.save",
  proactiveRunNow: "bots.proactive.runNow",
  suggestionsList: "bots.suggestions.list",
  suggestionsAccept: "bots.suggestions.accept",
  suggestionsDismiss: "bots.suggestions.dismiss",
  tidyUpUndo: "bots.tidyUp.undo",
  groupsList: "bots.groups.list",
  groupsCreate: "bots.groups.create",
  groupsThreadNew: "bots.groups.thread.new",
  groupsThreadDelete: "bots.groups.thread.delete",
  groupsThreadsList: "bots.groups.threads.list",
  groupsMessagesList: "bots.groups.messages.list",
  groupsMessageSend: "bots.groups.message.send",
  groupsRunStop: "bots.groups.run.stop",
  groupsMembersList: "bots.groups.members.list",
  groupsMembersAdd: "bots.groups.members.add",
  groupsMembersRemove: "bots.groups.members.remove",
  switchStatus: "bots.switch.status",
  switchPreflight: "bots.switch.preflight",
  switchInitiate: "bots.switch.initiate",
  switchCommit: "bots.switch.commit",
  switchMove: "bots.switch.move",
  switchCancel: "bots.switch.cancel",
  switchReconfirm: "bots.switch.reconfirm",
  homeAuthorityRebind: "bots.homeAuthority.rebind",
  homeWriteIntentsList: "bots.homeWriteIntents.list",
  homeWriteIntentRetry: "bots.homeWriteIntent.retry",
  homeWriteIntentAbandon: "bots.homeWriteIntent.abandon",
  backupCreate: "bots.backup.create",
  backupVerify: "bots.backup.verify",
  backupRestore: "bots.backup.restore",
  importPlan: "bots.import.plan",
  importApply: "bots.import.apply",
} as const;

export type BotWsMethod = (typeof BOT_WS_METHODS)[keyof typeof BOT_WS_METHODS];

/** Methods that change server state, so a client can gate them behind a confirmation. */
export const BOT_MUTATING_WS_METHODS: ReadonlySet<BotWsMethod> = new Set([
  BOT_WS_METHODS.create,
  BOT_WS_METHODS.update,
  BOT_WS_METHODS.delete,
  BOT_WS_METHODS.copy,
  BOT_WS_METHODS.templatesSave,
  BOT_WS_METHODS.templatesDelete,
  BOT_WS_METHODS.homeChatOpen,
  BOT_WS_METHODS.homeChatReset,
  BOT_WS_METHODS.sideChatOpen,
  BOT_WS_METHODS.sideChatClose,
  BOT_WS_METHODS.homeFileWrite,
  BOT_WS_METHODS.memoryRevisionUndo,
  BOT_WS_METHODS.itemCreate,
  BOT_WS_METHODS.itemUpdate,
  BOT_WS_METHODS.itemReassign,
  BOT_WS_METHODS.itemCommentAdd,
  BOT_WS_METHODS.waitUpsert,
  BOT_WS_METHODS.waitResolve,
  BOT_WS_METHODS.waitsAnswer,
  BOT_WS_METHODS.actionsRecheck,
  BOT_WS_METHODS.chatsEnsureReady,
  BOT_WS_METHODS.threadControlTakeOver,
  BOT_WS_METHODS.threadControlHandBack,
  BOT_WS_METHODS.handoffThread,
  BOT_WS_METHODS.automationsUpsert,
  BOT_WS_METHODS.automationsPause,
  BOT_WS_METHODS.automationsResume,
  BOT_WS_METHODS.automationsRunNow,
  BOT_WS_METHODS.automationsDelete,
  BOT_WS_METHODS.automationsCancelRun,
  BOT_WS_METHODS.webhooksCreate,
  BOT_WS_METHODS.webhooksRotate,
  BOT_WS_METHODS.webhooksSignatureUpdate,
  BOT_WS_METHODS.webhooksDelete,
  BOT_WS_METHODS.connectorsConnect,
  BOT_WS_METHODS.connectorsDisconnect,
  BOT_WS_METHODS.connectorsLarkStartQr,
  BOT_WS_METHODS.connectorsLarkPollQr,
  BOT_WS_METHODS.connectorsLarkCancelQr,
  BOT_WS_METHODS.connectorsTelegramSetup,
  BOT_WS_METHODS.foldersUpsert,
  BOT_WS_METHODS.foldersDelete,
  BOT_WS_METHODS.proactiveSave,
  BOT_WS_METHODS.proactiveRunNow,
  BOT_WS_METHODS.suggestionsAccept,
  BOT_WS_METHODS.suggestionsDismiss,
  BOT_WS_METHODS.tidyUpUndo,
  BOT_WS_METHODS.groupsCreate,
  BOT_WS_METHODS.groupsThreadNew,
  BOT_WS_METHODS.groupsThreadDelete,
  BOT_WS_METHODS.groupsMessageSend,
  BOT_WS_METHODS.groupsRunStop,
  BOT_WS_METHODS.groupsMembersAdd,
  BOT_WS_METHODS.groupsMembersRemove,
  BOT_WS_METHODS.workersStop,
  BOT_WS_METHODS.switchPreflight,
  BOT_WS_METHODS.switchInitiate,
  BOT_WS_METHODS.switchCommit,
  BOT_WS_METHODS.switchMove,
  BOT_WS_METHODS.switchCancel,
  BOT_WS_METHODS.switchReconfirm,
  BOT_WS_METHODS.homeAuthorityRebind,
  BOT_WS_METHODS.homeWriteIntentRetry,
  BOT_WS_METHODS.homeWriteIntentAbandon,
  BOT_WS_METHODS.backupCreate,
  BOT_WS_METHODS.backupRestore,
  BOT_WS_METHODS.importApply,
]);

/** Methods that only read server state; the complement of `BOT_MUTATING_WS_METHODS`. */
export const BOT_READ_ONLY_WS_METHODS: ReadonlySet<BotWsMethod> = new Set(
  (Object.values(BOT_WS_METHODS) as ReadonlyArray<BotWsMethod>).filter(
    (method) => !BOT_MUTATING_WS_METHODS.has(method),
  ),
);

/**
 * Stable query-key segments for bot reads. `botList` feeds the header and the shell snapshot,
 * so both must share one key to stay in sync.
 */
export const botQueryKeys = {
  all: ["bots"] as const,
  list: () => [...botQueryKeys.all, "list"] as const,
  detail: (botId: string) => [...botQueryKeys.all, "detail", botId] as const,
  homeChat: (botId: string) => [...botQueryKeys.all, "homeChat", botId] as const,
  homeFile: (botId: string, path: string) =>
    [...botQueryKeys.all, "homeFile", botId, path] as const,
  memoryRevisions: (botId: string, path?: string) =>
    [...botQueryKeys.all, "memoryRevisions", botId, path ?? null] as const,
  homeWriteIntents: (botId: string) => [...botQueryKeys.all, "homeWriteIntents", botId] as const,
  items: (botId: string) => [...botQueryKeys.all, "items", botId] as const,
  now: (botId: string) => [...botQueryKeys.all, "now", botId] as const,
  templates: () => [...botQueryKeys.all, "templates"] as const,
  threadControl: (environmentId: string, threadId: string) =>
    [...botQueryKeys.all, "threadControl", environmentId, threadId] as const,
  chats: (botId: string) => [...botQueryKeys.all, "chats", botId] as const,
  itemComments: (itemId: string) => [...botQueryKeys.all, "itemComments", itemId] as const,
  waits: (botId?: string, itemId?: string, kind?: string) =>
    [...botQueryKeys.all, "waits", botId ?? null, itemId ?? null, kind ?? null] as const,
  workers: (botId?: string, status?: string, targetEnvironmentId?: string) =>
    [
      ...botQueryKeys.all,
      "workers",
      botId ?? null,
      status ?? null,
      targetEnvironmentId ?? null,
    ] as const,
  automations: (botId: string) => [...botQueryKeys.all, "automations", botId] as const,
  webhook: (botId: string, automationId: string) =>
    [...botQueryKeys.all, "webhook", botId, automationId] as const,
  connectors: (botId?: string, platform?: string) =>
    [...botQueryKeys.all, "connectors", botId ?? null, platform ?? null] as const,
  groups: () => [...botQueryKeys.all, "groups"] as const,
  coordinatorSwitch: (botId: string) => [...botQueryKeys.all, "coordinatorSwitch", botId] as const,
} as const;

export type BotQueryKeys = typeof botQueryKeys;
