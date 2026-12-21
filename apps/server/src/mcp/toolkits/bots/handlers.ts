import * as Effect from "effect/Effect";
import * as BotMcpService from "../../../bots/mcp/BotMcpService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BotToolkit } from "./tools.ts";

const linkedCallers = { refused: "change this environment's bots' memory" } as const;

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
});
