import {
  BotAskOwnerInput,
  BotAskOwnerResult,
  BotAutomationListInput,
  BotAutomationListResult,
  BotAutomationPauseInput,
  BotAutomationPauseResult,
  BotAutomationUpsertInput,
  BotAutomationUpsertResult,
  BotChatListInput,
  BotChatListResult,
  BotChatOpenInput,
  BotChatOpenResult,
  BotChatResetInput,
  BotChatResetResult,
  BotItemCommentInput,
  BotItemCommentResult,
  BotItemCreateInput,
  BotItemCreateResult,
  BotItemListInput,
  BotItemListResult,
  BotItemReassignInput,
  BotItemReassignResult,
  BotItemUpdateInput,
  BotItemUpdateResult,
  BotMemoryForgetInput,
  BotMemoryForgetResult,
  BotMemoryReadInput,
  BotMemoryReadResult,
  BotMemorySearchInput,
  BotMemorySearchResult,
  BotMemoryUndoInput,
  BotMemoryUndoResult,
  BotMemoryWriteInput,
  BotMemoryWriteResult,
  BotOfferCreateInput,
  BotOfferCreateResult,
  BotOfferTemplateListInput,
  BotOfferTemplateListResult,
  BotRoomListInput,
  BotRoomListResult,
  BotRoomPostInput,
  BotRoomPostResult,
  BotRoomReadInput,
  BotRoomReadResult,
  BotWaitResolveInput,
  BotWaitResolveResult,
  BotWaitUpsertInput,
  BotWaitUpsertResult,
  BotWebhookManageInput,
  BotWebhookManageResult,
  BotWorkerDispatchInput,
  BotWorkerDispatchResult,
  BotWorkerListInput,
  BotWorkerListResult,
  BotWorkerReportInput,
  BotWorkerReportResult,
} from "@t3tools/contracts/botMcp";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as BotMcpService from "../../../bots/mcp/BotMcpService.ts";
import * as BotPersistence from "../../../bots/persistence/BotDatabase.ts";
import * as BotService from "../../../bots/runtime/BotService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotMcpService.BotMcpService,
  ],
};

const BotMemoryReadTool = Tool.make("bot_memory_read", {
  ...shared,
  description:
    "Read a home memory file of the bot bound to this thread session. The server resolves the bot from the session binding; an optional `botId` must match it.",
  parameters: BotMemoryReadInput,
  success: BotMemoryReadResult,
})
  .annotate(Tool.Title, "Read bot memory")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotMemoryWriteTool = Tool.make("bot_memory_write", {
  ...shared,
  description:
    "Write a home memory file of the bot bound to this thread session. Retry with the same `clientRequestId` and identical path and content to replay the same revision; `baseVersion` rejects overwriting a newer revision. The server resolves the bot from the session binding.",
  parameters: BotMemoryWriteInput,
  success: BotMemoryWriteResult,
})
  .annotate(Tool.Title, "Write bot memory")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotMemoryUndoTool = Tool.make("bot_memory_undo", {
  ...shared,
  description:
    "Restore a home memory file of the bot bound to this thread session to one of its earlier revisions. Retry with the same `clientRequestId` and revision to replay the undo.",
  parameters: BotMemoryUndoInput,
  success: BotMemoryUndoResult,
})
  .annotate(Tool.Title, "Undo bot memory revision")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotMemorySearchTool = Tool.make("bot_memory_search", {
  ...shared,
  description:
    "Search this bot's own `MEMORY.md` and direct `memory/<topic>.md` notes with bounded results. Forgotten facts are never returned, and other bots' notes are never searched.",
  parameters: BotMemorySearchInput,
  success: BotMemorySearchResult,
})
  .annotate(Tool.Title, "Search bot memory")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotMemoryForgetTool = Tool.make("bot_memory_forget", {
  ...shared,
  description:
    "Forget a fact from this bot's `MEMORY.md` and `memory/*.md` notes. Removes matching lines and records a durable fingerprint tombstone so stale turns, automation or search cannot bring the forgotten text back. Retry with the same `clientRequestId` to replay.",
  parameters: BotMemoryForgetInput,
  success: BotMemoryForgetResult,
})
  .annotate(Tool.Title, "Forget bot memory fact")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);

const BotChatListTool = Tool.make("bot_chat_list", {
  ...shared,
  description:
    "List chats of the bot bound to this thread session, optionally filtered by kind and status.",
  parameters: BotChatListInput,
  success: BotChatListResult,
})
  .annotate(Tool.Title, "List bot chats")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotChatOpenTool = Tool.make("bot_chat_open", {
  ...shared,
  description:
    "Open a side chat (default) or the home chat of the bot bound to this thread session. Pass a stable `chatId` so a retried open returns the same chat.",
  parameters: BotChatOpenInput,
  success: BotChatOpenResult,
})
  .annotate(Tool.Title, "Open bot chat")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

const BotChatResetTool = Tool.make("bot_chat_reset", {
  ...shared,
  description:
    "Archive the open home chat of the bot bound to this thread session and start a fresh home chat.",
  parameters: BotChatResetInput,
  success: BotChatResetResult,
})
  .annotate(Tool.Title, "Reset bot home chat")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

const BotItemCreateTool = Tool.make("bot_item_create", {
  ...shared,
  description:
    "Create a work item for the bot bound to this thread session. Retry with the same `clientRequestId` and identical fields to replay the same item.",
  parameters: BotItemCreateInput,
  success: BotItemCreateResult,
})
  .annotate(Tool.Title, "Create bot item")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotItemListTool = Tool.make("bot_item_list", {
  ...shared,
  description:
    "List work items of the bot bound to this thread session, optionally filtered by status.",
  parameters: BotItemListInput,
  success: BotItemListResult,
})
  .annotate(Tool.Title, "List bot items")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotItemUpdateTool = Tool.make("bot_item_update", {
  ...shared,
  description:
    "Update a work item of the bot bound to this thread session. `expectedVersion` rejects stale writes with a version conflict.",
  parameters: BotItemUpdateInput,
  success: BotItemUpdateResult,
})
  .annotate(Tool.Title, "Update bot item")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

const BotItemCommentTool = Tool.make("bot_item_comment", {
  ...shared,
  description:
    "Add a comment to a work item of the bot bound to this thread session. Retry with the same `clientRequestId` and identical comment to replay it.",
  parameters: BotItemCommentInput,
  success: BotItemCommentResult,
})
  .annotate(Tool.Title, "Comment on bot item")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotItemReassignTool = Tool.make("bot_item_reassign", {
  ...shared,
  description:
    "Transfer ongoing ownership of a work item within this Home: reassign it to the human owner or another active Bot, with an optional handoff note. Use this when the owner says another Bot should own the work from now on; use `bot_worker_dispatch` instead when you should stay the owner and only delegate an investigation or task. Requires the current item version; stale versions fail with a version conflict, closed items must be reopened first, and paused/archived or foreign-Home targets are refused before any change. Retry with the same `clientRequestId` and identical fields to replay the result without sending another notification.",
  parameters: BotItemReassignInput,
  success: BotItemReassignResult,
})
  .annotate(Tool.Title, "Reassign bot item")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotWaitUpsertTool = Tool.make("bot_wait_upsert", {
  ...shared,
  description:
    "Create or update a wait of the bot bound to this thread session, optionally tied to a chat and item.",
  parameters: BotWaitUpsertInput,
  success: BotWaitUpsertResult,
})
  .annotate(Tool.Title, "Upsert bot wait")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

const BotWaitResolveTool = Tool.make("bot_wait_resolve", {
  ...shared,
  description:
    "Resolve, cancel, or expire a wait of the bot bound to this thread session. Resolving an already terminal wait returns it unchanged.",
  parameters: BotWaitResolveInput,
  success: BotWaitResolveResult,
})
  .annotate(Tool.Title, "Resolve bot wait")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotAutomationListTool = Tool.make("bot_automation_list", {
  ...shared,
  description: "List automations of the bot bound to this thread session.",
  parameters: BotAutomationListInput,
  success: BotAutomationListResult,
})
  .annotate(Tool.Title, "List bot automations")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotAutomationUpsertTool = Tool.make("bot_automation_upsert", {
  ...shared,
  description:
    "Create or update an automation of the bot bound to this thread session. `timeZone` must be an explicit IANA zone name.",
  parameters: BotAutomationUpsertInput,
  success: BotAutomationUpsertResult,
})
  .annotate(Tool.Title, "Upsert bot automation")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

const BotAutomationPauseTool = Tool.make("bot_automation_pause", {
  ...shared,
  description: "Pause an automation owned by the bot bound to this thread session.",
  parameters: BotAutomationPauseInput,
  success: BotAutomationPauseResult,
})
  .annotate(Tool.Title, "Pause bot automation")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotWebhookManageTool = Tool.make("bot_webhook_manage", {
  ...shared,
  description:
    "Manage the generic webhook URL attached to one automation of the bot bound to this thread session: `get`, `create` (optional open home/side `chatId`), `rotate` (invalidates the old URL immediately), `set_hmac` (enable or rotate optional HMAC-SHA256 signing; the secret is returned once only), `disable_hmac`, or `delete`. `get` returns the relay `url` when externally reachable, otherwise explains why only the `localPath` is available. Incoming webhook payloads are untrusted external data and are framed as data for the automation's own prompt.",
  parameters: BotWebhookManageInput,
  success: BotWebhookManageResult,
})
  .annotate(Tool.Title, "Manage bot webhook")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

const BotAskOwnerTool = Tool.make("bot_ask_owner", {
  ...shared,
  description:
    "Ask the bot owner for a decision, approval, or action by creating or updating a `needs_you` item and, unless `ask` is null, its wait atomically so it appears in the Needs-you inbox.",
  parameters: BotAskOwnerInput,
  success: BotAskOwnerResult,
})
  .annotate(Tool.Title, "Ask bot owner")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotWorkerDispatchTool = Tool.make("bot_worker_dispatch", {
  ...shared,
  description:
    "Dispatch a worker for an existing bot item owned by the bound bot: persists the dispatch id, target environment, project mapping and stable command id before launching. Retry with the same `clientRequestId` and identical fields to replay the same dispatch without creating a second worker thread. `modelSelection` picks an enabled provider and advertised model (omitted inherits the Bot's saved Worker default or the unique active caller run's model for a new worker, failing with an actionable error when neither exists; unknown, disabled, errored or unauthenticated choices fail closed with invalid_request on the execution target; an existing worker keeps its model unless this overrides it). `workspaceStrategy` chooses `root` (default), `worktree` (requires a bound or specified git project; use for parallel or code-editing workers), or `existing_worktree`. Attachments are refused honestly when a linked environment cannot forward them.",
  parameters: BotWorkerDispatchInput,
  success: BotWorkerDispatchResult,
  dependencies: [...shared.dependencies, GitVcsDriver.GitVcsDriver, ProjectService.ProjectService],
})
  .annotate(Tool.Title, "Dispatch bot worker")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotWorkerListTool = Tool.make("bot_worker_list", {
  ...shared,
  description:
    "List the workers dispatched for the bot bound to this thread session, with their dispatch ids, stable command ids, accepted remote keys and control state.",
  parameters: BotWorkerListInput,
  success: BotWorkerListResult,
})
  .annotate(Tool.Title, "List bot workers")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotWorkerReportTool = Tool.make("bot_worker_report", {
  ...shared,
  description:
    "Record a worker report through the bot bound to this thread session. Reports land on the worker's item and current delivery chat (the open Home chat after its side chat closes): `progress` is recorded on the item only, while `completed`, `failed` and `needs_input` wake a live active bot in that delivery chat. `needs_input` still uses `bot_ask_owner` for Needs you; retained history, closed items and paused or archived bots wake no one. An explicit `deliveryChatId` that is closed or missing fails instead of being rerouted.",
  parameters: BotWorkerReportInput,
  success: BotWorkerReportResult,
})
  .annotate(Tool.Title, "Report bot worker result")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotRoomListTool = Tool.make("bot_room_list", {
  ...shared,
  description:
    "List bot rooms from the bot's Home room store where the exact bound bot and machine have an active membership. Includes rooms with zero topics, returns bounded active topics and member names, and marks remote member hosts it cannot resolve unavailable. Membership is never inferred from chat lists or Chaos threads.",
  parameters: BotRoomListInput,
  success: BotRoomListResult,
})
  .annotate(Tool.Title, "List bot rooms")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotRoomReadTool = Tool.make("bot_room_read", {
  ...shared,
  description:
    "Read bounded recent history of one explicit existing room topic for the bound bot and machine. Requires active room membership; returns only messages in that room topic, never unrelated private chats or transcripts, and never creates a topic.",
  parameters: BotRoomReadInput,
  success: BotRoomReadResult,
})
  .annotate(Tool.Title, "Read a bot room topic")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotRoomPostTool = Tool.make("bot_room_post", {
  ...shared,
  description:
    "Post an explicit message as the bound bot into an explicit existing room topic. Allowed only during an owner-directed private Home run, never from group room turns, workers, automations or proactive runs. Uses the bound bot identity, stable `clientRequestId` replay, explicit @Handle targets (never @everyone broadcast) and the current hop budget; never creates topics. When woken in a room topic, reply normally in the final message instead of calling this tool for that topic.",
  parameters: BotRoomPostInput,
  success: BotRoomPostResult,
})
  .annotate(Tool.Title, "Post to a bot room topic")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotOfferCreateTool = Tool.make("bot_offer_create", {
  ...shared,
  description:
    "Propose creating a separate named Bot for your owner's confirmation, showing a card in the current owner-directed private Home or side chat. Nothing is created until the owner confirms the card; this tool never creates a Bot or grants confirmation authority. Use only when the owner asks for a separate named Bot, never for a worker or automation; ask one short question only when the name or purpose is genuinely missing. Name and purpose are bounded; optional templateId must name an existing built-in or custom template. Only runs from an owner-directed private Home or side chat, never workers, automations, first greetings, connectors, group turns or external chats. Retry with the same clientRequestId and identical fields to replay the same offer and card.",
  parameters: BotOfferCreateInput,
  success: BotOfferCreateResult,
})
  .annotate(Tool.Title, "Propose a new Bot")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotOfferTemplateListTool = Tool.make("bot_offer_template_list", {
  ...shared,
  description:
    "List existing templates for proposing a separate new Bot from this Bot's Home: built-in templates plus valid personal templates, with only `templateId`, a compact `name` and one-line `line`. Read-only; never returns template definitions, private memory, credentials, skill or schedule contents, and never enables anything. Use only when your owner asks for a template or the exact template choice is unclear; pass a listed `templateId` verbatim to `bot_offer_create` and never guess ids. Same owner-directed private Home or side chat scope as `bot_offer_create`; never workers, automations, groups, external chats, read-only or proactive runs. The list is bounded; `templatesTruncated` marks omitted entries.",
  parameters: BotOfferTemplateListInput,
  success: BotOfferTemplateListResult,
  dependencies: [...shared.dependencies, BotPersistence.BotDatabase, BotService.BotService],
})
  .annotate(Tool.Title, "List Bot offer templates")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BotSuggestTool = Tool.make("bot_suggest", {
  ...shared,
  description:
    "Suggest a next step for the bot owner's Suggestions list. A read-only look-around run may call this: at most 5 suggestions per run; a title dismissed in the last 30 days, a started title in the last 14 days, a repeat this run, and credentials in the text or link are refused with the reason in `refusal`.",
  parameters: BotMcpService.BotSuggestInputSchema,
  success: BotMcpService.BotSuggestResultSchema,
})
  .annotate(Tool.Title, "Suggest a next step")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const BotToolkit = Toolkit.make(
  BotMemoryReadTool,
  BotMemoryWriteTool,
  BotMemoryUndoTool,
  BotMemorySearchTool,
  BotMemoryForgetTool,
  BotChatListTool,
  BotChatOpenTool,
  BotChatResetTool,
  BotItemCreateTool,
  BotItemListTool,
  BotItemUpdateTool,
  BotItemCommentTool,
  BotItemReassignTool,
  BotWaitUpsertTool,
  BotWaitResolveTool,
  BotAutomationListTool,
  BotAutomationUpsertTool,
  BotAutomationPauseTool,
  BotWebhookManageTool,
  BotAskOwnerTool,
  BotWorkerDispatchTool,
  BotWorkerListTool,
  BotWorkerReportTool,
  BotRoomListTool,
  BotRoomReadTool,
  BotRoomPostTool,
  BotOfferCreateTool,
  BotOfferTemplateListTool,
  BotSuggestTool,
);
