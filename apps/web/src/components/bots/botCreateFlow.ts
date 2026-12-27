import type { BotId } from "@t3tools/contracts/botMcp";

import type {
  BotCreateFormInput,
  BotCreateResultView,
  BotOpenHomeResult,
  BotRpcResult,
} from "./useBotsController";

export type BotCreateOnceResult =
  | {
      readonly ok: true;
      readonly botId: BotId;
      readonly opened: BotOpenHomeResult;
    }
  | {
      readonly ok: false;
      readonly botId: BotId | null;
      readonly message: string;
    };

/**
 * Creates a Bot at most once per dialog session. If creating succeeds but preparing its first chat
 * fails, retrying only retries the chat instead of minting a second Bot.
 */
export async function submitBotCreateOnce(
  input: BotCreateFormInput,
  deps: {
    readonly createdBotId: BotId | null;
    readonly createBot: (input: BotCreateFormInput) => Promise<BotRpcResult<BotCreateResultView>>;
    readonly openBotHome: (botId: BotId) => Promise<BotOpenHomeResult>;
    readonly createdChatErrorMessage: (message: string) => string;
  },
): Promise<BotCreateOnceResult> {
  let botId = deps.createdBotId;
  if (botId === null) {
    const result = await deps.createBot(input);
    if (!result.ok) {
      return { ok: false, botId: null, message: result.error.message };
    }
    botId = result.value.bot.botId;
  }
  const opened = await deps.openBotHome(botId);
  if (opened.kind === "error") {
    return { ok: false, botId, message: deps.createdChatErrorMessage(opened.message) };
  }
  return { ok: true, botId, opened };
}
