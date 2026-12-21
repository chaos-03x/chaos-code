import {
  BotMemoryReadInput,
  BotMemoryReadResult,
  BotMemoryWriteInput,
  BotMemoryWriteResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";
import * as BotMcpService from "../../../bots/mcp/BotMcpService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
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

export const BotToolkit = Toolkit.make(BotMemoryReadTool, BotMemoryWriteTool);
