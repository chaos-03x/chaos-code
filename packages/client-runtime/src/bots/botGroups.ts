/**
 * `bots.groups.message.send` payloads shared by web and mobile.
 *
 * The room always speaks for its owner, so clients never choose an author. `clientRequestId`
 * is the intent's replay key: the same key returns the first message instead of posting again.
 */
export const BOT_GROUP_MESSAGE_SEND_OPERATION = "bots.groups.message.send" as const;

export interface BotGroupMessageSendDraft {
  readonly groupId: string;
  readonly threadId: string;
  readonly text: string;
  readonly clientRequestId?: string | undefined;
}

export interface BotGroupMessageSendPayload {
  readonly groupId: string;
  readonly threadId: string;
  readonly senderKind: "user";
  readonly senderId: string;
  readonly text: string;
  readonly clientRequestId?: string;
}

export function botGroupMessageSendPayload(
  draft: BotGroupMessageSendDraft,
): BotGroupMessageSendPayload {
  const clientRequestId = draft.clientRequestId?.trim() ?? "";
  return {
    groupId: draft.groupId,
    threadId: draft.threadId,
    senderKind: "user",
    senderId: "user",
    text: draft.text,
    ...(clientRequestId.length === 0 ? {} : { clientRequestId }),
  };
}

/** One key per typed message; a retry of the same text reuses it, a new text gets a new one. */
export function botGroupMessageIntentKey(draft: {
  readonly groupId: string;
  readonly threadId: string;
  readonly text: string;
}): string {
  return `${draft.groupId}|${draft.threadId}|${draft.text}`;
}
