/**
 * Pure Bot mail routing and side-chat close handover decisions.
 *
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Ported from src/main/bots/bot-mail-chat.ts, bot-side-chat-handover.ts, bot-automation-sessions.ts, bot-group-automation-run.ts.
 */

export type MailRouteFailureCode = "target_chat_missing" | "member_left_group";

export type BotChatTargetKind = "home" | "side" | "automation" | "user-named" | "group-member";

export type AutomationTargetKind = BotChatTargetKind | "system-wait";

export type BotChatTarget = {
  id: string;
  kind: BotChatTargetKind;
  /** Still open and able to take mail. */
  open: boolean;
  sessionId: string | null;
  title?: string | null | undefined;
  /** Group-member target: the bot is still a member of that group room. */
  memberActive?: boolean | undefined;
};

export type MailRouteResult =
  | {
      ok: true;
      chatId: string;
      sessionId: string;
      destination: "chat" | "home";
      handedOver: boolean;
    }
  | { ok: false; error: MailRouteFailureCode };

export type AutomationTargetResult =
  | {
      ok: true;
      chatId: string;
      sessionId: string;
      destination: "chat" | "home";
    }
  | { ok: false; error: MailRouteFailureCode; chatId?: string | undefined };

export type ClosedSideChatReason = "closed" | "deleted" | "replaced";

export type ClosedSideChatHandoverInput = {
  sideChatId: string;
  reason: ClosedSideChatReason;
  home: BotChatTarget;
  pendingRuns?: readonly string[] | undefined;
  pendingWaits?: readonly string[] | undefined;
  /** Runs waiting on a system/external condition; still handed to Home Chat on side-chat close. */
  systemWaits?: readonly string[] | undefined;
};

export type ClosedSideChatHandoverResult =
  | {
      ok: true;
      fromChatId: string;
      toChatId: string;
      toSessionId: string;
      reason: ClosedSideChatReason;
      runs: string[];
      waits: string[];
      systemWaits: string[];
      handedOver: boolean;
    }
  | { ok: false; error: MailRouteFailureCode };

export type WorkerMailInput = {
  /** The owning chat of the worker result/reply, when one exists. */
  ownerChat?: BotChatTarget | null | undefined;
  home: BotChatTarget;
};

export type AutomationTargetInput = {
  kind: AutomationTargetKind;
  /** Explicit target chat id; absent for Home Chat or system waits without a named chat. */
  chatId?: string | null | undefined;
  chats: readonly BotChatTarget[];
  home: BotChatTarget;
  /** Only system waits may fall back to Home Chat when their named chat is gone. */
  allowHomeFallback?: boolean | undefined;
};

function chatTakesMail(
  chat: BotChatTarget | null | undefined,
): chat is BotChatTarget & { sessionId: string } {
  return Boolean(chat && chat.open && chat.sessionId !== null);
}

function uniqueIds(ids: readonly string[] | undefined): string[] {
  return [...new Set(ids ?? [])];
}

/** Routes a worker result/reply to its owning chat while open, else to Home Chat. */
export function routeWorkerMail(input: WorkerMailInput): MailRouteResult {
  const owner = input.ownerChat;
  if (chatTakesMail(owner)) {
    return {
      ok: true,
      chatId: owner.id,
      sessionId: owner.sessionId,
      destination: "chat",
      handedOver: false,
    };
  }
  if (!chatTakesMail(input.home)) {
    return { ok: false, error: "target_chat_missing" };
  }
  return {
    ok: true,
    chatId: input.home.id,
    sessionId: input.home.sessionId,
    destination: "home",
    handedOver: true,
  };
}

/** Hands a closed, deleted or replaced side chat's pending runs, waits and system waits to Home Chat. */
export function handOverClosedSideChat(
  input: ClosedSideChatHandoverInput,
): ClosedSideChatHandoverResult {
  if (!chatTakesMail(input.home)) {
    return { ok: false, error: "target_chat_missing" };
  }
  const runs = uniqueIds(input.pendingRuns);
  const waits = uniqueIds(input.pendingWaits);
  const systemWaits = uniqueIds(input.systemWaits);
  return {
    ok: true,
    fromChatId: input.sideChatId,
    toChatId: input.home.id,
    toSessionId: input.home.sessionId,
    reason: input.reason,
    runs,
    waits,
    systemWaits,
    handedOver: runs.length > 0 || waits.length > 0 || systemWaits.length > 0,
  };
}

/**
 * Decides where an automation run can execute. An explicit user-named target that was deleted
 * fails with `target_chat_missing` instead of silently running in Home Chat; a group member
 * that left rejects with `member_left_group`. Only system waits may fall back to Home Chat.
 */
export function routeAutomationTarget(input: AutomationTargetInput): AutomationTargetResult {
  if (input.kind === "home") {
    return chatTakesMail(input.home)
      ? { ok: true, chatId: input.home.id, sessionId: input.home.sessionId, destination: "home" }
      : { ok: false, error: "target_chat_missing" };
  }
  const requestedId = input.chatId ?? undefined;
  const chat =
    requestedId !== undefined
      ? input.chats.find((candidate) => candidate.id === requestedId)
      : undefined;

  if (input.kind === "group-member") {
    if (!requestedId) {
      return { ok: false, error: "target_chat_missing" };
    }
    if (!chat) {
      return { ok: false, error: "target_chat_missing", chatId: requestedId };
    }
    if (chat.memberActive === false) {
      return { ok: false, error: "member_left_group", chatId: requestedId };
    }
    if (!chatTakesMail(chat)) {
      return { ok: false, error: "target_chat_missing", chatId: requestedId };
    }
    return { ok: true, chatId: chat.id, sessionId: chat.sessionId, destination: "chat" };
  }

  if (chatTakesMail(chat)) {
    return { ok: true, chatId: chat.id, sessionId: chat.sessionId, destination: "chat" };
  }
  if (input.kind === "user-named") {
    return requestedId !== undefined
      ? { ok: false, error: "target_chat_missing", chatId: requestedId }
      : { ok: false, error: "target_chat_missing" };
  }
  if (input.kind === "system-wait" && input.allowHomeFallback === true) {
    return chatTakesMail(input.home)
      ? { ok: true, chatId: input.home.id, sessionId: input.home.sessionId, destination: "home" }
      : { ok: false, error: "target_chat_missing" };
  }
  return requestedId !== undefined
    ? { ok: false, error: "target_chat_missing", chatId: requestedId }
    : { ok: false, error: "target_chat_missing" };
}
