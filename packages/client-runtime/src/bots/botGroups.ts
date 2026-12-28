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

export interface BotGroupMemberHandleLike {
  readonly handle: string;
  readonly botId?: string | undefined;
  readonly machineId?: string | undefined;
  readonly mentionKey?: string | undefined;
}

export interface BotGroupMemberLike extends BotGroupMemberHandleLike {
  readonly botId: string;
  readonly machineId: string;
}

export interface BotGroupMemberMentionLike {
  readonly handle: string;
  readonly mentionKey?: string | undefined;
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
const UUID_HANDLE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A legacy room member stores its botId as the handle when no nickname was supplied. Keep the
 * accepted mention text intact, but do not show that raw id as the member's name.
 */
export function meaningfulBotGroupMemberHandle(member: BotGroupMemberHandleLike): string | null {
  const handle = member.handle.trim();
  if (handle.length === 0) return null;
  const lower = handle.toLowerCase();
  const botId = member.botId?.trim() ?? "";
  if (botId.length > 0 && lower === botId.toLowerCase()) return null;
  const machineId = member.machineId?.trim() ?? "";
  if (machineId.length > 0 && lower === machineId.toLowerCase()) return null;
  const mentionKey = member.mentionKey?.trim() ?? "";
  if (mentionKey.length > 0 && !mentionKey.startsWith("@") && lower === mentionKey.toLowerCase()) {
    return null;
  }
  if (UUID_HANDLE.test(handle)) return null;
  return handle;
}

/** The `@` text the server accepts for a member; never derive it from the display label. */
export function botGroupMemberMentionKey(member: BotGroupMemberMentionLike): string {
  const mentionKey = member.mentionKey?.trim() ?? "";
  if (mentionKey.startsWith("@")) return mentionKey;
  return `@${member.handle.trim()}`;
}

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

/** One key per typed message; a retry of the same text reuses it, a new text gets a new one. */
export function botGroupMessageIntentKey(draft: {
  readonly groupId: string;
  readonly threadId: string;
  readonly text: string;
}): string {
  return `${draft.groupId}|${draft.threadId}|${draft.text}`;
}
