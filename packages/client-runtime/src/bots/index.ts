/**
 * Bot client state and the bot RPC surface, shared by web and mobile.
 *
 * Bot RPCs are not part of `WsRpcGroup` (see `BotWsRpcGroup` in `@t3tools/contracts`), so this
 * module lists their method names and keeps the state helpers React-free.
 */
export * from "./botState.ts";

/** Wire method names of `BotWsRpcGroup`, in the same `domain.action` shape as `WS_METHODS`. */
export const BOT_WS_METHODS = {
  list: "bots.list",
  get: "bots.get",
  create: "bots.create",
  update: "bots.update",
  delete: "bots.delete",
  copy: "bots.copy",
  templatesList: "bots.templates.list",
  homeChatOpen: "bots.homeChat.open",
  homeChatReset: "bots.homeChat.reset",
  sideChatOpen: "bots.sideChat.open",
  sideChatClose: "bots.sideChat.close",
  homeFileRead: "bots.homeFile.read",
  homeFileWrite: "bots.homeFile.write",
  memoryRevisionsList: "bots.memoryRevisions.list",
  memoryRevisionUndo: "bots.memoryRevision.undo",
  itemList: "bots.items.list",
  itemCreate: "bots.items.create",
  itemUpdate: "bots.items.update",
  itemCommentAdd: "bots.items.comment.add",
  waitUpsert: "bots.waits.upsert",
  waitResolve: "bots.waits.resolve",
  nowGet: "bots.now.get",
  threadControlGet: "bots.threadControl.get",
  threadControlTakeOver: "bots.threadControl.takeOver",
  threadControlHandBack: "bots.threadControl.handBack",
} as const;

export type BotWsMethod = (typeof BOT_WS_METHODS)[keyof typeof BOT_WS_METHODS];

/** Methods that change server state, so a client can gate them behind a confirmation. */
export const BOT_MUTATING_WS_METHODS: ReadonlySet<BotWsMethod> = new Set([
  BOT_WS_METHODS.create,
  BOT_WS_METHODS.update,
  BOT_WS_METHODS.delete,
  BOT_WS_METHODS.copy,
  BOT_WS_METHODS.homeChatOpen,
  BOT_WS_METHODS.homeChatReset,
  BOT_WS_METHODS.sideChatOpen,
  BOT_WS_METHODS.sideChatClose,
  BOT_WS_METHODS.homeFileWrite,
  BOT_WS_METHODS.memoryRevisionUndo,
  BOT_WS_METHODS.itemCreate,
  BOT_WS_METHODS.itemUpdate,
  BOT_WS_METHODS.itemCommentAdd,
  BOT_WS_METHODS.waitUpsert,
  BOT_WS_METHODS.waitResolve,
  BOT_WS_METHODS.threadControlTakeOver,
  BOT_WS_METHODS.threadControlHandBack,
]);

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
  items: (botId: string) => [...botQueryKeys.all, "items", botId] as const,
  now: (botId: string) => [...botQueryKeys.all, "now", botId] as const,
  templates: () => [...botQueryKeys.all, "templates"] as const,
  threadControl: (environmentId: string, threadId: string) =>
    [...botQueryKeys.all, "threadControl", environmentId, threadId] as const,
} as const;

export type BotQueryKeys = typeof botQueryKeys;
