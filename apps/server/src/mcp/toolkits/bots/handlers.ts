import * as Effect from "effect/Effect";
import * as BotMcpService from "../../../bots/mcp/BotMcpService.ts";
import * as BotOfferTemplateCatalog from "../../../bots/offers/BotOfferTemplateCatalog.ts";
import * as BotPersistence from "../../../bots/persistence/BotDatabase.ts";
import * as BotService from "../../../bots/runtime/BotService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BotToolkit } from "./tools.ts";

const linkedCallers = { refused: "change this environment's bots" } as const;

export const layer = McpToolAccess.toLayer(BotToolkit, {
  bot_memory_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      return yield* service.readMemory(scope, input);
    }),
  ),
  bot_memory_write: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.writeMemory(scope, input);
      }),
    { linkedCallers },
  ),
  bot_memory_undo: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.undoMemory(scope, input);
      }),
    { linkedCallers },
  ),
  bot_memory_search: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      return yield* service.searchMemory(scope, input);
    }),
  ),
  bot_memory_forget: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.forgetMemory(scope, input);
      }),
    { linkedCallers },
  ),
  bot_chat_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      return yield* service.listChats(scope, input);
    }),
  ),
  bot_chat_open: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.openChat(scope, input);
      }),
    { linkedCallers },
  ),
  bot_chat_reset: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.resetChat(scope, input);
      }),
    { linkedCallers },
  ),
  bot_item_create: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.createItem(scope, input);
      }),
    { linkedCallers },
  ),
  bot_item_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      return yield* service.listItems(scope, input);
    }),
  ),
  bot_item_update: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.updateItem(scope, input);
      }),
    { linkedCallers },
  ),
  bot_item_comment: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.addItemComment(scope, input);
      }),
    { linkedCallers },
  ),
  bot_item_reassign: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.reassignItem(scope, input);
      }),
    { linkedCallers },
  ),
  bot_wait_upsert: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.upsertWait(scope, input);
      }),
    { linkedCallers },
  ),
  bot_wait_resolve: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.resolveWait(scope, input);
      }),
    { linkedCallers },
  ),
  bot_automation_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      return yield* service.listAutomations(scope, input);
    }),
  ),
  bot_automation_upsert: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.upsertAutomation(scope, input);
      }),
    { linkedCallers },
  ),
  bot_automation_pause: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.pauseAutomation(scope, input);
      }),
    { linkedCallers },
  ),
  bot_webhook_manage: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.manageWebhook(scope, input);
      }),
    { linkedCallers },
  ),
  bot_ask_owner: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.askOwner(scope, input);
      }),
    { linkedCallers },
  ),
  bot_worker_dispatch: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.dispatchWorker(scope, input);
      }),
    { linkedCallers },
  ),
  bot_worker_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      return yield* service.listWorkerDispatches(scope, input);
    }),
  ),
  bot_worker_report: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.reportWorker(scope, input);
      }),
    { linkedCallers },
  ),
  bot_room_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      return yield* service.listRooms(scope, input);
    }),
  ),
  bot_room_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      return yield* service.readRoom(scope, input);
    }),
  ),
  bot_room_post: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.postRoom(scope, input);
      }),
    { linkedCallers },
  ),
  bot_offer_create: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.proposeBotOffer(scope, input);
      }),
    { linkedCallers: { refused: "propose a new bot here" } },
  ),
  bot_offer_template_list: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotMcpService.BotMcpService;
      const database = yield* BotPersistence.BotDatabase;
      const bots = yield* BotService.BotService;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const binding = yield* service.resolveCallerBinding(scope);
      return yield* BotOfferTemplateCatalog.listBotOfferTemplates({
        scope,
        request: input,
        binding,
        database,
        bots,
        threadManagement,
      });
    }),
  ),
  bot_suggest: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* BotMcpService.BotMcpService;
        return yield* service.suggest(scope, input);
      }),
    { linkedCallers },
  ),
});
