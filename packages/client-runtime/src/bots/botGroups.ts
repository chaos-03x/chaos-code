import { createBotIdempotencyRegistry } from "./botWorkspaceLoader.ts";

/**
 * `bots.groups.message.send` payloads shared by web and mobile.
 *
 * The room always speaks for its owner, so clients never choose an author. `clientRequestId`
 * is the intent's replay key: the same key returns the first message instead of posting again.
 */
export const BOT_GROUP_MESSAGE_SEND_OPERATION = "bots.groups.message.send" as const;
export const BOT_GROUP_CREATE_OPERATION = "bots.groups.create" as const;

/** A fresh room id for one create intent; retries reuse it so the server can replay atomically. */
export function newBotGroupCreationId(): string {
  return createBotIdempotencyRegistry().clientRequestIdFor(BOT_GROUP_CREATE_OPERATION, "new-group");
}

export interface BotGroupInitialThreadResult<TGroup extends { readonly id: string }, TThread> {
  readonly ok: true;
  readonly group: TGroup;
  readonly thread: TThread;
  readonly usedLegacyFallback: boolean;
}

export type BotGroupInitialThreadResolution<
  TGroup extends { readonly id: string },
  TThread,
  TError,
> =
  | BotGroupInitialThreadResult<TGroup, TThread>
  | { readonly ok: false; readonly group: TGroup; readonly error: TError | null };

/**
 * A create response carrying `initialThread` opens it directly. Older servers omit it, so the
 * directory falls back once to the existing thread-new call; failure keeps the created group.
 */
export async function resolveBotGroupInitialThread<
  TGroup extends { readonly id: string },
  TThread,
  TError,
>(input: {
  readonly created: {
    readonly group: TGroup;
    readonly initialThread?: TThread | null | undefined;
  };
  readonly createThread: (
    groupId: string,
  ) => Promise<
    | { readonly ok: true; readonly value: { readonly thread: TThread } }
    | { readonly ok: false; readonly error: TError }
    | null
  >;
}): Promise<BotGroupInitialThreadResolution<TGroup, TThread, TError>> {
  const initialThread = input.created.initialThread;
  if (initialThread !== undefined && initialThread !== null) {
    return {
      ok: true,
      group: input.created.group,
      thread: initialThread,
      usedLegacyFallback: false,
    };
  }
  const result = await input.createThread(input.created.group.id);
  if (result === null) return { ok: false, group: input.created.group, error: null };
  if (!result.ok) return { ok: false, group: input.created.group, error: result.error };
  return {
    ok: true,
    group: input.created.group,
    thread: result.value.thread,
    usedLegacyFallback: true,
  };
}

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

import {
  botGroupMemberMentionKey,
  meaningfulBotGroupMemberHandle,
  type BotGroupMemberHandleLike,
  type BotGroupMemberMentionLike,
} from "@t3tools/shared/botGroupMentions";

export {
  botGroupMemberIdentity,
  botGroupMemberStableKey,
  resolveBotGroupMemberLabels,
  type BotGroupCatalogEntry,
  type BotGroupIdentityMember,
  type BotGroupResolvedMemberLabel,
} from "@t3tools/shared/botGroupMentions";
export { botGroupMemberMentionKey, meaningfulBotGroupMemberHandle };
export type { BotGroupMemberHandleLike, BotGroupMemberMentionLike };

export interface BotGroupMemberLike extends BotGroupMemberHandleLike {
  readonly botId: string;
  readonly machineId: string;
}

export interface BotGroupBotLike {
  readonly id: string;
  readonly name: string;
}

export interface BotGroupMachineLike {
  readonly environmentId: string;
  readonly label: string;
}

export interface BotGroupMemberDisplayOptions<TBot extends BotGroupBotLike> {
  readonly member: BotGroupMemberLike;
  readonly bots: ReadonlyArray<TBot>;
  readonly machines?: ReadonlyArray<BotGroupMachineLike> | undefined;
  readonly currentEnvironmentId?: string | null | undefined;
  readonly fallbackBotLabel: string;
  readonly fallbackMachineLabel: string;
  readonly localMachineLabel?: string | undefined;
}

export interface BotGroupMemberDisplay<TBot extends BotGroupBotLike> {
  readonly displayName: string;
  readonly machineLabel: string;
  readonly bot: TBot | null;
  readonly nickname: string | null;
  readonly labelKind: "nickname" | "bot" | "fallback";
}

const LOCAL_GROUP_MACHINE_ID = "local";

/**
 * Only resolve a listed Bot for members on this client's machine. A member from another machine
 * with the same botId must not borrow this machine's name or avatar.
 */
function resolveBotGroupMemberBot<TBot extends BotGroupBotLike>(input: {
  readonly member: Pick<BotGroupMemberLike, "botId" | "machineId">;
  readonly bots: ReadonlyArray<TBot>;
  readonly currentEnvironmentId?: string | null | undefined;
}): TBot | null {
  const machineId = input.member.machineId.trim();
  const currentEnvironmentId = input.currentEnvironmentId?.trim() ?? "";
  const isCurrentMachine =
    machineId === LOCAL_GROUP_MACHINE_ID ||
    (currentEnvironmentId.length > 0 && machineId === currentEnvironmentId);
  if (!isCurrentMachine) return null;
  const botId = input.member.botId.trim();
  if (botId.length === 0) return null;
  return input.bots.find((bot) => String(bot.id).trim() === botId) ?? null;
}

/** Resolve a member's machine to a readable host label, or one fallback label. */
export function resolveBotGroupMachineLabel(input: {
  readonly machineId: string | null | undefined;
  readonly machines?: ReadonlyArray<BotGroupMachineLike> | undefined;
  readonly currentEnvironmentId?: string | null | undefined;
  readonly fallbackLabel: string;
  readonly localLabel?: string | undefined;
}): string {
  const machineId = input.machineId?.trim() ?? "";
  if (machineId.length === 0) return input.fallbackLabel;
  const currentEnvironmentId = input.currentEnvironmentId?.trim() ?? "";
  const lookupId = machineId === LOCAL_GROUP_MACHINE_ID ? currentEnvironmentId : machineId;
  if (lookupId.length > 0) {
    const machine = input.machines?.find(
      (entry) => String(entry.environmentId).trim() === lookupId,
    );
    const label = machine?.label.trim() ?? "";
    if (label.length > 0) return label;
  }
  if (machineId === LOCAL_GROUP_MACHINE_ID) {
    const localLabel = input.localLabel?.trim() ?? "";
    if (localLabel.length > 0) return localLabel;
  }
  return input.fallbackLabel;
}

export function botGroupMemberDisplay<TBot extends BotGroupBotLike>(
  options: BotGroupMemberDisplayOptions<TBot>,
): BotGroupMemberDisplay<TBot> {
  const nickname = meaningfulBotGroupMemberHandle(options.member);
  const bot = resolveBotGroupMemberBot({
    member: options.member,
    bots: options.bots,
    currentEnvironmentId: options.currentEnvironmentId,
  });
  const botName = bot?.name.trim() ?? "";
  const displayName = nickname ?? (botName.length > 0 ? botName : options.fallbackBotLabel);
  const labelKind: BotGroupMemberDisplay<TBot>["labelKind"] =
    nickname !== null ? "nickname" : botName.length > 0 ? "bot" : "fallback";
  const machineLabel = resolveBotGroupMachineLabel({
    machineId: options.member.machineId,
    machines: options.machines,
    currentEnvironmentId: options.currentEnvironmentId,
    fallbackLabel: options.fallbackMachineLabel,
    localLabel: options.localMachineLabel,
  });
  return { displayName, machineLabel, bot, nickname, labelKind };
}

/** A readable chip caption; tapping it still inserts the authoritative mention key. */
export function botGroupMemberMentionLabel<TBot extends BotGroupBotLike>(
  display: BotGroupMemberDisplay<TBot>,
  member: BotGroupMemberMentionLike,
): string {
  if (display.labelKind === "fallback") return botGroupMemberMentionKey(member);
  return display.displayName.startsWith("@") ? display.displayName : `@${display.displayName}`;
}

/** One key per environment-scoped typed message; a retry of the same text reuses it, a new text gets a new one. */
export function botGroupMessageIntentKey(draft: {
  readonly environmentId: string;
  readonly groupId: string;
  readonly threadId: string;
  readonly text: string;
}): string {
  return JSON.stringify([draft.environmentId, draft.groupId, draft.threadId, draft.text]);
}

export interface BotGroupScopeLike {
  readonly environmentId: string | null | undefined;
  readonly groupId: string | null | undefined;
  readonly threadId?: string | null | undefined;
}

const scopePart = (value: string | null | undefined): string => value?.trim() ?? "";

/** Whether an async response still describes the exact room/topic the user is looking at. */
export function sameBotGroupScope(
  active: BotGroupScopeLike,
  scope: BotGroupScopeLike,
  options: { readonly includeThread?: boolean | undefined } = {},
): boolean {
  if (scopePart(active.environmentId) !== scopePart(scope.environmentId)) return false;
  if (scopePart(active.groupId) !== scopePart(scope.groupId)) return false;
  if (options.includeThread === false) return true;
  return scopePart(active.threadId) === scopePart(scope.threadId);
}

export function botGroupScopeIdentity(scope: BotGroupScopeLike): string {
  return [scopePart(scope.environmentId), scopePart(scope.groupId), scopePart(scope.threadId)].join(
    "\u0000",
  );
}

export interface BotGroupNamedBot {
  readonly environmentId: string;
  readonly botId: string;
  readonly name: string;
}

export interface BotGroupNamedMemberInput {
  readonly botId: string;
  readonly machineId: string;
  readonly handle?: string;
}

export function botGroupNamedBotKey(bot: {
  readonly environmentId: string;
  readonly botId: string;
}): string {
  return `${scopePart(bot.environmentId)}\u0000${scopePart(bot.botId)}`;
}

/** A Bot on the room's host uses the host's `local` seat; another environment keeps its id. */
export function botGroupMemberMachineId(input: {
  readonly hostEnvironmentId: string;
  readonly botEnvironmentId: string;
}): string {
  const host = scopePart(input.hostEnvironmentId);
  const botEnvironment = scopePart(input.botEnvironmentId);
  if (botEnvironment.length === 0 || botEnvironment === "local" || botEnvironment === host) {
    return "local";
  }
  return botEnvironment;
}

export function botGroupNamedBotMemberInput(input: {
  readonly hostEnvironmentId: string;
  readonly bot: BotGroupNamedBot;
}): BotGroupNamedMemberInput | null {
  const botId = input.bot.botId.trim();
  if (botId.length === 0) return null;
  const handle = input.bot.name.trim();
  return {
    botId,
    machineId: botGroupMemberMachineId({
      hostEnvironmentId: input.hostEnvironmentId,
      botEnvironmentId: input.bot.environmentId,
    }),
    ...(handle.length === 0 || handle === botId ? {} : { handle }),
  };
}

export function botGroupNamedBotMembers(input: {
  readonly hostEnvironmentId: string;
  readonly bots: ReadonlyArray<BotGroupNamedBot>;
}): ReadonlyArray<BotGroupNamedMemberInput> {
  const seen = new Set<string>();
  const members: Array<BotGroupNamedMemberInput> = [];
  for (const bot of input.bots) {
    const member = botGroupNamedBotMemberInput({ hostEnvironmentId: input.hostEnvironmentId, bot });
    if (member === null) continue;
    const key = botGroupNamedBotKey(bot);
    if (seen.has(key)) continue;
    seen.add(key);
    members.push(member);
  }
  return members;
}

export interface BotGroupReplyMessageLike {
  readonly id?: string | undefined;
  readonly sequence: number;
  readonly senderKind: "user" | "bot";
  readonly senderBotId: string | null;
  readonly targets: ReadonlyArray<string>;
  readonly turnGeneration: number;
}

export interface BotGroupReplyMemberLike {
  readonly botId: string;
  readonly machineId: string;
  readonly mentionKey?: string | undefined;
  readonly active?: boolean | undefined;
}

export interface BotGroupRunStopLike {
  readonly groupId: string;
  readonly threadId: string | null;
  readonly turnGeneration: number;
}

/**
 * Best-effort reply-in-flight state from messages, members and the last stop response. The server
 * keeps active turns private, so Stop is offered only while an unanswered target is still pending.
 */
export function botGroupThreadHasActiveReplies(input: {
  readonly messages: ReadonlyArray<BotGroupReplyMessageLike>;
  readonly members?: ReadonlyArray<BotGroupReplyMemberLike> | undefined;
  readonly runStop?: BotGroupRunStopLike | null | undefined;
  readonly groupId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
}): boolean {
  if (input.messages.length === 0) return false;
  const messages = [...input.messages].sort((left, right) => left.sequence - right.sequence);
  const members = (input.members ?? []).filter((member) => member.active !== false);
  const stopMatches =
    input.runStop !== null &&
    input.runStop !== undefined &&
    (input.groupId === undefined ||
      input.groupId === null ||
      scopePart(input.runStop.groupId) === scopePart(input.groupId)) &&
    (input.threadId === undefined ||
      (input.runStop.threadId?.trim() ?? "") === (input.threadId?.trim() ?? ""));
  const stoppedGeneration = stopMatches && input.runStop ? input.runStop.turnGeneration : 0;
  type PendingTarget = {
    readonly key: string;
    readonly botId: string | null;
    readonly generation: number;
  };
  const pending = new Map<string, PendingTarget>();

  const targetFor = (target: string): PendingTarget | null => {
    const trimmed = target.trim();
    if (trimmed.length === 0) return null;
    const member =
      members.find((candidate) => candidate.mentionKey === trimmed) ??
      members.find((candidate) => candidate.botId === trimmed);
    if (member !== undefined) {
      return {
        key: `member:${scopePart(member.machineId)}\u0000${member.botId.trim()}`,
        botId: member.botId.trim(),
        generation: 0,
      };
    }
    return { key: `raw:${trimmed}`, botId: null, generation: 0 };
  };

  for (const message of messages) {
    if (stoppedGeneration > 0) {
      for (const [key, entry] of pending) {
        if (entry.generation < stoppedGeneration) pending.delete(key);
      }
    }
    const generation = message.turnGeneration;
    if (message.senderKind === "bot" && message.senderBotId !== null) {
      const senderBotId = message.senderBotId.trim();
      for (const [key, entry] of pending) {
        if (entry.generation > generation) continue;
        const matchesBot =
          entry.botId === senderBotId ||
          entry.key === `raw:${senderBotId}` ||
          entry.key.endsWith(`:${senderBotId}`);
        if (matchesBot) pending.delete(key);
      }
    }
    if (stoppedGeneration > 0 && generation < stoppedGeneration) continue;
    for (const target of message.targets) {
      const resolved = targetFor(target);
      if (resolved === null) continue;
      pending.set(resolved.key, { ...resolved, generation });
    }
  }
  return pending.size > 0;
}

export function botGroupMergeMessages<T extends { readonly id: string; readonly sequence: number }>(
  current: ReadonlyArray<T>,
  incoming: ReadonlyArray<T>,
): ReadonlyArray<T> {
  if (incoming.length === 0) return current;
  const byId = new Map<string, T>();
  for (const message of current) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort(
    (left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id),
  );
}

export function botGroupEarliestSequence(
  messages: ReadonlyArray<{ readonly sequence: number }>,
): number | null {
  let earliest: number | null = null;
  for (const message of messages) {
    if (earliest === null || message.sequence < earliest) earliest = message.sequence;
  }
  return earliest;
}

export function botGroupNextAfterSequence(page: { readonly nextAfterSequence: number }): number {
  return page.nextAfterSequence;
}

export function resolveBotGroupActiveThread<T extends { readonly id: string }>(
  threads: ReadonlyArray<T>,
  requestedThreadId: string | null | undefined,
): { readonly thread: T | null; readonly missingRequested: boolean } {
  const requested = scopePart(requestedThreadId);
  if (requested.length === 0) {
    return { thread: threads[0] ?? null, missingRequested: false };
  }
  const match = threads.find((thread) => thread.id === requested) ?? null;
  return { thread: match, missingRequested: match === null };
}

function failureLooksLikeTopicNotFound(failure: unknown, depth: number): boolean {
  if (depth > 4 || typeof failure !== "object" || failure === null) return false;
  const record = failure as Record<string, unknown>;
  if (record._tag === "BotNotFoundError" || record.name === "BotNotFoundError") return true;
  if (
    record._tag === "BotGroupThreadNotFoundError" ||
    record.name === "BotGroupThreadNotFoundError"
  ) {
    return true;
  }
  if (record.kind === "not_found") return true;
  return failureLooksLikeTopicNotFound(record.cause, depth + 1);
}

/**
 * Whether an RPC failure says the named topic no longer exists. Web classifies failures with
 * `kind: "not_found"`; mobile keeps the tagged contract error as `cause`.
 */
export function isBotGroupTopicNotFoundFailure(failure: unknown): boolean {
  return failureLooksLikeTopicNotFound(failure, 0);
}

export type BotGroupThreadDeletePlan<TThread extends { readonly id: string }> =
  | {
      readonly kind: "remove";
      readonly threads: ReadonlyArray<TThread>;
      readonly nextCursor: string | null;
      /** First remaining topic to fall back to when the deleted topic was active. */
      readonly fallbackThreadId: string | null;
    }
  | { readonly kind: "refetch" };

/**
 * After a topic was deleted, either remove it from the loaded page or — when that emptied a page
 * that still has more pages — ask the caller to reload page one. An empty room is only confirmed
 * when the server reports no next cursor.
 */
export function planBotGroupThreadDelete<TThread extends { readonly id: string }>(input: {
  readonly threads: ReadonlyArray<TThread>;
  readonly nextCursor: string | null;
  readonly deletedThreadId: string;
}): BotGroupThreadDeletePlan<TThread> {
  const deletedId = scopePart(input.deletedThreadId);
  const remaining = input.threads.filter((thread) => thread.id !== deletedId);
  if (remaining.length === 0 && input.nextCursor !== null) return { kind: "refetch" };
  return {
    kind: "remove",
    threads: remaining,
    nextCursor: input.nextCursor,
    fallbackThreadId: remaining[0]?.id ?? null,
  };
}

export type BotGroupTopicsPhase =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "empty" }
  | { readonly kind: "topics" };

/**
 * Which topic-list surface a room renders. A failed reload always wins so it shows Retry instead
 * of claiming the room is empty ("No topics yet"); empty is only confirmed when the server has no
 * next page. An empty loaded page with a next cursor is still loading/refetching.
 */
export function resolveBotGroupTopicsPhase(input: {
  readonly loaded: boolean;
  readonly threadCount: number;
  readonly nextCursor: string | null;
  readonly error: string | null;
}): BotGroupTopicsPhase {
  const error = input.error?.trim() ?? "";
  if (error.length > 0) return { kind: "error", message: input.error ?? error };
  if (!input.loaded) return { kind: "loading" };
  if (input.threadCount === 0) {
    return input.nextCursor === null ? { kind: "empty" } : { kind: "loading" };
  }
  return { kind: "topics" };
}
