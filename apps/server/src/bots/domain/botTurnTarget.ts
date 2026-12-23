import * as Effect from "effect/Effect";

import * as BotRepository from "../store/BotRepository.ts";

/**
 * The immutable target of a bot turn: the logical chat the turn must answer in, as H recorded it.
 *
 * A turn with no target, or a target that is missing, closed or no longer current, is refused with
 * a specific code. There is deliberately no "use Home instead" branch here: the old fallback is
 * what delivered side-chat turns into the main chat.
 */
export type BotTurnTargetFailureCode =
  | "target_chat_missing"
  | "target_chat_closed"
  | "target_binding_stale";

export interface BotTurnTargetDescriptor {
  readonly chatId: string;
  readonly kind: BotRepository.ChatKind;
  readonly title?: string | null;
  readonly parentChatId?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdEpoch?: number;
  /** The binding generation H addressed this chat at, when H had a binding for it. */
  readonly generation?: number;
}

export type BotTurnTargetResolution =
  | { readonly ok: true; readonly chat: BotRepository.ChatRecord }
  | {
      readonly ok: false;
      readonly code: BotTurnTargetFailureCode;
      readonly reason: string;
    };

const failure = (
  code: BotTurnTargetFailureCode,
  reason: string,
): Extract<BotTurnTargetResolution, { readonly ok: false }> => ({ ok: false, code, reason });

/**
 * Resolves the chat a turn names on H, by id only. A chat that is absent, or is no longer open, is
 * refused with its own code: H never substitutes another chat for the one that was addressed.
 */
export const resolveExplicitTurnChat = (
  chats: ReadonlyArray<BotRepository.ChatRecord>,
  chatId: string | undefined,
): BotTurnTargetResolution => {
  const id = chatId?.trim() ?? "";
  if (id.length === 0) {
    return failure(
      "target_chat_missing",
      "the turn names no chat to answer in, and no chat is assumed in its place",
    );
  }
  const chat = chats.find((candidate) => candidate.chatId === id);
  if (chat === undefined) {
    return failure("target_chat_missing", `chat ${id} does not exist on this machine`);
  }
  if (chat.status !== "open") {
    return failure(
      "target_chat_closed",
      `chat ${id} is ${chat.status}; a non-open chat is never used for a turn`,
    );
  }
  return { ok: true, chat };
};

export const botTurnTargetFromChat = (
  chat: BotRepository.ChatRecord,
  generation?: number,
): BotTurnTargetDescriptor => ({
  chatId: chat.chatId,
  kind: chat.kind,
  title: chat.title,
  parentChatId: chat.parentChatId,
  metadata: chat.metadata,
  createdEpoch: chat.createdEpoch,
  ...(generation === undefined ? {} : { generation }),
});

/**
 * Resolves a target against the chats this machine holds. A chat that is absent is reported as
 * missing rather than guessed; a closed or archived one is reported as closed and never reopened.
 * A target addressing an older binding generation than the one this machine already holds is stale.
 */
export const resolveBotTurnTarget = (
  chats: ReadonlyArray<BotRepository.ChatRecord>,
  target: BotTurnTargetDescriptor | undefined,
  localBindingGeneration?: number | null,
): BotTurnTargetResolution => {
  const chatId = target?.chatId?.trim() ?? "";
  if (chatId.length === 0) {
    return failure("target_chat_missing", "the turn names no target chat; no chat is assumed");
  }
  if (target === undefined) {
    return failure("target_chat_missing", `the turn carries no descriptor for chat ${chatId}`);
  }
  const chat = chats.find((candidate) => candidate.chatId === chatId);
  if (chat === undefined) {
    return failure("target_chat_missing", `target chat ${chatId} does not exist on this machine`);
  }
  if (chat.status !== "open") {
    return failure(
      "target_chat_closed",
      `target chat ${chatId} is ${chat.status}; a closed chat is never reopened for a turn`,
    );
  }
  if (target.kind !== chat.kind) {
    return failure(
      "target_binding_stale",
      `target chat ${chatId} is a ${chat.kind} chat here, not the ${target.kind} chat that was addressed`,
    );
  }
  if (
    target.generation !== undefined &&
    localBindingGeneration !== undefined &&
    localBindingGeneration !== null &&
    localBindingGeneration > target.generation
  ) {
    return failure(
      "target_binding_stale",
      `target chat ${chatId} is already bound here at generation ${localBindingGeneration}, newer than the addressed ${target.generation}`,
    );
  }
  return { ok: true, chat };
};

export interface MaterializeBotTurnTargetInput {
  readonly botId: string;
  readonly target: BotTurnTargetDescriptor | undefined;
  readonly chats: ReadonlyArray<BotRepository.ChatRecord>;
  readonly createChat: BotRepository.BotRepository["Service"]["createChat"];
  readonly localBindingGeneration?: number | null | undefined;
}

/**
 * Resolves a target on the executing machine. Only the Home chat migrates with a switch, so every
 * other logical chat is materialized here on demand from H's descriptor and then gets its native
 * thread from the normal chat-ready path. A Home target that is absent stays missing: creating a
 * second Home chat would silently fork the conversation.
 */
export const materializeBotTurnTarget = (
  input: MaterializeBotTurnTargetInput,
): Effect.Effect<BotTurnTargetResolution, BotRepository.BotRepositoryError> => {
  const target = input.target;
  const chatId = target?.chatId?.trim() ?? "";
  if (target === undefined || chatId.length === 0) {
    return Effect.succeed(
      failure("target_chat_missing", "the turn names no target chat; no chat is assumed"),
    );
  }
  const existing = input.chats.find((candidate) => candidate.chatId === chatId);
  if (existing !== undefined) {
    return Effect.succeed(resolveBotTurnTarget(input.chats, target, input.localBindingGeneration));
  }
  if (target.kind === "home") {
    return Effect.succeed(
      failure(
        "target_chat_missing",
        `Home chat ${chatId} is not on this machine; only a switch migrates Home`,
      ),
    );
  }
  return input
    .createChat({
      botId: input.botId,
      kind: target.kind,
      chatId,
      title: target.title ?? null,
      parentChatId: target.parentChatId ?? null,
      metadata: target.metadata ?? {},
      ...(target.createdEpoch === undefined ? {} : { createdEpoch: target.createdEpoch }),
    })
    .pipe(
      Effect.map((created) => resolveBotTurnTarget([...input.chats, created], target)),
      Effect.orElseSucceed(() =>
        failure("target_chat_missing", `target chat ${chatId} could not be materialized`),
      ),
    );
};
