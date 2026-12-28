import {
  BotFolderId,
  type BotAutomationRunStatus,
  type BotAutomationSummary,
  type BotConnectorDiscordStatus,
  type BotConnectorLarkStatus,
  type BotConnectorPlatform,
  type BotConnectorSlackStatus,
  type BotCreateInput,
  type LarkConnectionMode,
  type LarkRegion,
  type BotFolderView,
  type BotItemSummary,
  type BotStatus,
  type BotSummary,
  type BotTemplateCategory,
  type BotTemplateSummary,
  type BotWorkerSummary,
} from "@t3tools/contracts/bots";
import { BotId } from "@t3tools/contracts/botMcp";
import { EnvironmentId, ThreadId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { BotActionTraceView, BotCustomTemplateView } from "@t3tools/contracts/rpc";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  botGroupMessageSendPayload,
  botIsApprovalWaitKind,
  botQueryKeys,
  botSoulSeed,
  buildBotCreateDraft,
  humanizeBotScheduleLocalized,
  isBotRpcTransportFailure,
  isBotWorkerActiveRunStatus,
  localizedBotTimeZoneLabel,
  parseScheduleToPreset,
  schedulePresetToCron,
  sortBotsForHeader,
  type BotCreateDraft,
  type BotCreateDraftInput,
} from "@t3tools/client-runtime/bots";
import { msg, mSource, type M } from "gt-react-native";

export { botSoulSeed } from "@t3tools/client-runtime/bots";

/** Reads the `## Goal` section of SOUL.md; the profile form edits this as Purpose. */
export function botSoulGoal(content: string | null | undefined): string {
  if (content === null || content === undefined || content.length === 0) return "";
  return /(?:^|\n)## Goal\n([\s\S]*?)(?=\n## |$)/.exec(content)?.[1]?.trim() ?? "";
}

/** Rewrites only `## Goal` in SOUL.md, preserving every other section and spacing. */
export function withBotSoulGoal(existing: string | null | undefined, goal: string): string {
  const trimmed = goal.trim();
  const base = existing ?? "";
  const pattern = /(^|\n)## Goal\n[\s\S]*?(?=\n\n## |\n## |$)/;
  if (pattern.test(base)) {
    const replaced =
      trimmed.length === 0
        ? base.replace(pattern, "$1").trim()
        : base.replace(pattern, (_m, prefix: string) => `${prefix}## Goal\n${trimmed}`);
    return replaced.replace(/\n{3,}/g, "\n\n").trim();
  }
  if (trimmed.length === 0) return base.trim();
  return base.trimEnd().length === 0
    ? `## Goal\n${trimmed}`
    : `${base.trimEnd()}\n\n## Goal\n${trimmed}`;
}

const BOT_REQUEST_FAILED = msg("The bot request failed.");
const BOT_AUTOMATION_TITLE_REQUIRED = msg("Enter an automation title.");
const BOT_AUTOMATION_PROMPT_REQUIRED = msg("Enter an automation prompt.");
const BOT_AUTOMATION_SCHEDULE_REQUIRED = msg("Enter an automation schedule.");
const BOT_AUTOMATION_TIME_ZONE_INVALID = msg("Enter a valid IANA time zone, such as UTC.");
const BOT_CONNECTOR_PLATFORM_INVALID = msg("Choose Telegram, Lark, Slack or Discord.");
const BOT_CONNECTOR_ACCOUNT_REQUIRED = msg("Enter a connector account ID.");
const BOT_CONNECTOR_VERIFICATION_TOKEN_REQUIRED = msg("Enter the Lark verification token.");
const BOT_CONNECTOR_LARK_APP_ID_REQUIRED = msg("Enter the Lark app ID.");
const BOT_CONNECTOR_LARK_APP_SECRET_REQUIRED = msg("Enter the Lark app secret.");
export const BOT_CONNECTORS_TELEGRAM_SETUP_METHOD = "bots.connectors.telegram.setup" as const;
const BOT_WAIT_REQUIRED = msg("Choose a wait to answer.");
const BOT_WAIT_ANSWER_REQUIRED = msg("Enter an answer for the bot.");
const BOT_WAIT_ALREADY_ANSWERED = msg("Already answered on another device");
const BOT_ACTION_REQUIRED = msg("Choose an action to recheck.");
const BOT_CHAT_REQUIRED = msg("Choose a chat to prepare.");
const BOT_CHAT_HISTORY_REQUIRED = msg("Choose a chat to load history for.");
const BOT_NOT_SELECTED = msg("No bot is selected.");
const BOT_TEMPLATE_NAME_REQUIRED = msg("Enter a template name.");
const BOT_AUTOMATION_REQUIRED = msg("Choose an automation.");
const BOT_AUTOMATION_RUN_REQUIRED = msg("Choose an automation run.");
const BOT_GROUP_NAME_REQUIRED = msg("Enter a group room name.");
const BOT_GROUP_MEMBERS_REQUIRED = msg("Add at least one bot to the group.");
const BOT_GROUP_REQUIRED = msg("Choose a group room.");
const BOT_GROUP_MEMBER_REQUIRED = msg("Choose a bot to add to the group.");
const BOT_GROUP_THREAD_REQUIRED = msg("Choose a group thread.");
const BOT_GROUP_MESSAGE_REQUIRED = msg("Enter a group message.");
const BOT_SWITCH_TARGET_REQUIRED = msg("Enter the machine to switch to.");
const BOT_SWITCH_PREFLIGHT_REQUIRED = msg("Run a passing preflight for this target machine first.");
const BOT_SWITCH_EPOCH_CHANGED = msg("The coordinator epoch changed. Run preflight again.");
const BOT_SWITCH_ID_REQUIRED = msg("Choose a pending switch to commit.");
const BOT_BACKUP_DIR_REQUIRED = msg("Enter a backup directory.");
const BOT_IMPORT_DIR_REQUIRED = msg("Enter a bot directory to import from.");
const BOT_FOLDER_NAME_REQUIRED = msg("Enter a folder name.");
const BOT_FOLDER_REQUIRED = msg("Choose a folder.");
const BOT_FOLDER_POSITION_INVALID = msg("Enter a whole number for the position.");
const BOT_PROACTIVE_SCHEDULE_REQUIRED = msg("Choose when this should run.");
const BOT_TIDY_REVISION_REQUIRED = msg("Choose which tidy-up to undo.");
const BOT_SCHEDULE_TIME_INVALID = msg("Enter a valid time.");
const BOT_SCHEDULE_DAYS_REQUIRED = msg("Pick at least one day.");
const BOT_SCHEDULE_HOURS_INVALID = msg("Choose between 1 and 23 hours.");
const BOT_SCHEDULE_EVENT_REQUIRED = msg("Choose what triggers this.");
const BOT_SCHEDULE_CUSTOM_REQUIRED = msg("Enter a custom schedule.");
const BOT_SCHEDULE_ONCE_REQUIRED = msg("Enter a time for this one-time run.");
const BOT_SCHEDULE_ONCE_INVALID = msg("Enter a valid date and time with a UTC or offset suffix.");
const BOT_NEED_DECISION = msg("Decision needed");
const BOT_NEED_APPROVAL = msg("Approval needed");
const BOT_NEED_ACTION = msg("Action needed");
const BOT_NEED_WAITING = msg("Waiting for you");
const BOT_NEED_SIGN_IN = msg("Sign-in needed");
const BOT_NEED_DEFAULT = msg("Needs you");

export const BOT_MEMORY_FILES = ["MEMORY.md", "SOUL.md"] as const;
export type BotMemoryFileName = (typeof BOT_MEMORY_FILES)[number];

export const BOT_TEMPLATE_CATEGORIES = [
  "all",
  "coding",
  "releases",
  "support",
  "planning",
  "ops",
  "personal",
] as const;
export type BotTemplateCategoryFilter = (typeof BOT_TEMPLATE_CATEGORIES)[number];

export interface BotVersionConflict {
  readonly code: string | null;
  readonly expectedVersion: number | null;
  readonly actualVersion: number | null;
  readonly message: string;
}

export interface BotRpcFailure {
  readonly message: string;
  readonly disabled: boolean;
  readonly conflict: BotVersionConflict | null;
  readonly cause?: unknown;
}

/** `BotHome` navigation params shared by the bots strip and in-thread entries. */
export interface BotHomeRouteTarget {
  readonly botId: string;
  readonly environmentId?: string;
}

/** Builds the existing `BotHome` params from a bot id and its environment, failing closed on blanks. */
export function botHomeRouteTarget(
  botId: BotId | string | null | undefined,
  environmentId: EnvironmentId | string | null | undefined,
): BotHomeRouteTarget | null {
  const bot = trimmedOrNull(botId == null ? null : String(botId));
  if (bot === null) return null;
  const environment = trimmedOrNull(environmentId == null ? null : String(environmentId));
  return {
    botId: bot,
    ...(environment === null ? {} : { environmentId: environment }),
  };
}

export interface BotThreadBindingLike {
  readonly botId: string;
  readonly chatId?: string | null | undefined;
  readonly kind?: string | null | undefined;
}

/**
 * Turns a `bots.thread.resolve` match into the existing `BotHome` target. Ordinary threads
 * (`match === null`), missing permissions, and mismatched environments all fail closed so the
 * chat never offers or opens another environment's bot workspace.
 */
export function botThreadHomeRouteTarget(input: {
  readonly threadEnvironmentId: EnvironmentId | string | null | undefined;
  readonly resolvedEnvironmentId: EnvironmentId | string | null | undefined;
  readonly match: BotThreadBindingLike | null | undefined;
  readonly canOperate: boolean;
}): BotHomeRouteTarget | null {
  if (!input.canOperate) return null;
  if (input.threadEnvironmentId == null || input.resolvedEnvironmentId == null) return null;
  if (String(input.threadEnvironmentId) !== String(input.resolvedEnvironmentId)) return null;
  if (input.match == null) return null;
  return botHomeRouteTarget(input.match.botId, input.resolvedEnvironmentId);
}

export interface BotHomeRouteParams {
  readonly botId: BotId | null;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}

export interface BotCreateRouteParams {
  readonly environmentId: EnvironmentId | null;
}

export interface BotEnvironmentChoice {
  readonly environmentId: EnvironmentId;
  readonly connectionState?: string | undefined;
  readonly isEnabled?: boolean | undefined;
  readonly supportsBots?: boolean | undefined;
}

export interface BotRecordLike {
  readonly botId: string;
  readonly name: string;
  readonly status: "active" | "paused" | "archived";
  readonly templateId?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotItemLike {
  readonly itemId: string;
  readonly botId: string;
  readonly chatId: string | null;
  readonly number: number;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly doneMeans?: string | null | undefined;
  readonly status: "planned" | "working" | "waiting" | "needs_you" | "done" | "canceled";
  readonly version: number;
  readonly snoozedUntil?: string | null | undefined;
  readonly closeNote?: string | null | undefined;
  readonly lastActivityAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function taggedErrorName(error: unknown): string | null {
  if (!isRecord(error)) return null;
  if (typeof error._tag === "string") return error._tag;
  if (typeof error.name === "string") return error.name;
  return null;
}

function paramString(value: unknown): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function trimmedOrNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function fnv1a32(value: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function normalizeBotHomeRouteParams(params: unknown): BotHomeRouteParams {
  const record = isRecord(params) ? params : {};
  const botId = paramString(record.botId);
  const environmentId = paramString(record.environmentId);
  const threadId = paramString(record.threadId);
  return {
    botId: botId === null ? null : BotId.make(botId),
    environmentId: environmentId === null ? null : EnvironmentId.make(environmentId),
    threadId: threadId === null ? null : ThreadId.make(threadId),
  };
}

export function normalizeBotCreateRouteParams(params: unknown): BotCreateRouteParams {
  const record = isRecord(params) ? params : {};
  const environmentId = paramString(record.environmentId);
  return { environmentId: environmentId === null ? null : EnvironmentId.make(environmentId) };
}

/** The directory and the dedicated pages it opens, matching desktop's Bot settings sections. */
export const BOT_SECTION_KEYS = [
  "general",
  "organization",
  "machine",
  "memory",
  "automations",
  "connectors",
  "groups",
  "backup",
  "advanced",
] as const;
export type BotSectionKey = (typeof BOT_SECTION_KEYS)[number];

const BOT_SECTION_KEY_SET: ReadonlySet<string> = new Set(BOT_SECTION_KEYS);

export interface NormalizedBotSettingsRoute {
  readonly botId: BotId | null;
  readonly environmentId: EnvironmentId | null;
}

export interface NormalizedBotSectionRoute extends NormalizedBotSettingsRoute {
  readonly section: BotSectionKey | null;
  readonly groupId: string | null;
}

export function normalizeBotSettingsRouteParams(params: unknown): NormalizedBotSettingsRoute {
  const record = isRecord(params) ? params : {};
  const botId = paramString(record.botId);
  const environmentId = paramString(record.environmentId);
  return {
    botId: botId === null ? null : BotId.make(botId),
    environmentId: environmentId === null ? null : EnvironmentId.make(environmentId),
  };
}

export function normalizeBotSectionRouteParams(params: unknown): NormalizedBotSectionRoute {
  const base = normalizeBotSettingsRouteParams(params);
  const record = isRecord(params) ? params : {};
  const section = paramString(record.section);
  const groupId = paramString(record.groupId);
  return {
    ...base,
    section:
      section !== null && BOT_SECTION_KEY_SET.has(section) ? (section as BotSectionKey) : null,
    groupId,
  };
}

export function resolveBotEnvironmentId(input: {
  readonly selectedEnvironmentId?: EnvironmentId | null | undefined;
  readonly environments: ReadonlyArray<BotEnvironmentChoice>;
}): EnvironmentId | null {
  const enabled = input.environments.filter((environment) => environment.isEnabled !== false);
  if (input.selectedEnvironmentId != null) {
    const selected = enabled.find(
      (environment) => environment.environmentId === input.selectedEnvironmentId,
    );
    if (selected !== undefined || input.environments.length === 0) {
      return input.selectedEnvironmentId;
    }
    const known = input.environments.find(
      (environment) => environment.environmentId === input.selectedEnvironmentId,
    );
    if (known === undefined || known.isEnabled !== false) {
      return input.selectedEnvironmentId;
    }
  }
  return (
    enabled.find(
      (environment) =>
        environment.supportsBots === true && environment.connectionState === "connected",
    )?.environmentId ??
    enabled.find((environment) => environment.supportsBots === true)?.environmentId ??
    enabled.find((environment) => environment.connectionState === "connected")?.environmentId ??
    enabled[0]?.environmentId ??
    null
  );
}

export function botErrorMessage(error: unknown): string {
  if (typeof error === "string" && error.trim().length > 0) return error.trim();
  if (isRecord(error) && typeof error.message === "string" && error.message.trim().length > 0) {
    return error.message.trim();
  }
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  return mSource(BOT_REQUEST_FAILED);
}

/** The server maps a disabled bot runtime onto an opaque `BotRuntimeError`. */
export function isBotsDisabledError(error: unknown): boolean {
  const name = taggedErrorName(error);
  if (name !== "BotRuntimeError") return false;
  return true;
}

export function botVersionConflict(error: unknown): BotVersionConflict | null {
  if (taggedErrorName(error) !== "BotConflictError") return null;
  const record = isRecord(error) ? error : {};
  return {
    code: typeof record.code === "string" ? record.code : null,
    expectedVersion: typeof record.expectedVersion === "number" ? record.expectedVersion : null,
    actualVersion: typeof record.actualVersion === "number" ? record.actualVersion : null,
    message: botErrorMessage(error),
  };
}

export function isBotVersionConflict(error: unknown): boolean {
  const conflict = botVersionConflict(error);
  if (conflict === null) return false;
  return (
    conflict.code === "version_conflict" ||
    (conflict.expectedVersion !== null && conflict.actualVersion !== null)
  );
}

export function toBotRpcFailure(error: unknown): BotRpcFailure {
  return {
    message: botErrorMessage(error),
    disabled: isBotsDisabledError(error),
    conflict: botVersionConflict(error),
    cause: error,
  };
}

const BOT_OFFLINE_MESSAGE_PATTERN =
  /\b(offline|network|socket|timed out|timeout|unreachable|econn\w*|enotfound|eai_again)\b/i;

function botFailureLooksOffline(failure: BotRpcFailure): boolean {
  if (isBotRpcTransportFailure(failure) || isBotRpcTransportFailure(failure.cause)) return true;
  const cause = failure.cause;
  if (cause instanceof Error) {
    if (BOT_OFFLINE_MESSAGE_PATTERN.test(cause.message)) return true;
    if (cause.name === "AbortError" || cause.name === "TimeoutError") return true;
  }
  return BOT_OFFLINE_MESSAGE_PATTERN.test(failure.message);
}

/** An offline/transport failure leaves the server outcome unknown; an application rejection is a failure. */
export function botCreateFailureKind(failure: BotRpcFailure): "unknown" | "failed" {
  return botFailureLooksOffline(failure) ? "unknown" : "failed";
}

export function buildBotCreateRequest(input: BotCreateDraftInput): BotCreateDraft {
  return buildBotCreateDraft(input);
}

export interface BotCreateConversationInput {
  readonly goal?: string | null | undefined;
  readonly purpose?: string | null | undefined;
  readonly timeZone?: string | null | undefined;
  readonly modelSelection?: ModelSelection | null | undefined;
}

/** `buildBotCreateDraft` normalizes omitted fields to null; the wire input omits them. */
export function botCreateInputFromDraft(
  draft: BotCreateDraft,
  conversation: BotCreateConversationInput = {},
): BotCreateInput {
  const goal = trimmedOrNull(conversation.goal) ?? trimmedOrNull(conversation.purpose);
  const timeZone = trimmedOrNull(conversation.timeZone);
  // A template ships its own SOUL.md, so only a blank bot seeds one at creation.
  const soulContent =
    draft.templateId === null ? botSoulSeed({ existing: null, goal: goal ?? "" }) : null;
  return {
    clientRequestId: draft.clientRequestId,
    projectIds: draft.projectIds,
    ...(draft.name === null ? {} : { name: draft.name }),
    ...(draft.templateId === null ? {} : { templateId: draft.templateId }),
    ...(draft.mascot === null ? {} : { mascot: draft.mascot }),
    ...(draft.defaultMachine === null ? {} : { defaultMachine: draft.defaultMachine }),
    ...(goal === null ? {} : { goal }),
    ...(timeZone === null ? {} : { timeZone }),
    ...(conversation.modelSelection == null ? {} : { modelSelection: conversation.modelSelection }),
    ...(soulContent === null ? {} : { soulContent }),
  };
}

export const mobileBotQueryKeys = {
  list: () => botQueryKeys.list(),
  detail: (botId: string) => botQueryKeys.detail(botId),
  items: (botId: string) => botQueryKeys.items(botId),
  now: (botId: string) => botQueryKeys.now(botId),
  templates: () => botQueryKeys.templates(),
  homeFile: (botId: string, path: string) => botQueryKeys.homeFile(botId, path),
  memoryRevisions: (botId: string, path: string) => botQueryKeys.memoryRevisions(botId, path),
  threadControl: (environmentId: string, threadId: string) =>
    botQueryKeys.threadControl(EnvironmentId.make(environmentId), ThreadId.make(threadId)),
} as const;

export interface BotSummaryCounts {
  readonly needsYou: number;
  readonly working: number;
}

export function botSummaryFromRecord(
  record: BotRecordLike,
  counts: BotSummaryCounts | null = null,
): BotSummary {
  return {
    id: BotId.make(record.botId),
    name: record.name,
    status: record.status,
    needsYou: counts === null ? 0 : counts.needsYou,
    working: counts === null ? 0 : counts.working,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.templateId == null ? {} : { templateId: record.templateId }),
    ...(record.mascot == null ? {} : { mascot: record.mascot }),
  };
}

export function botItemStatusFromView(status: BotItemLike["status"]): BotItemSummary["status"] {
  switch (status) {
    case "planned":
    case "working":
      return "open";
    case "waiting":
      return "waiting";
    case "needs_you":
      return "needs_you";
    case "done":
      return "done";
    case "canceled":
      return "cancelled";
  }
}

export function botItemSummaryFromView(item: BotItemLike): BotItemSummary {
  const status = botItemStatusFromView(item.status);
  return {
    id: item.itemId,
    botId: BotId.make(item.botId),
    number: item.number as BotItemSummary["number"],
    chatId: item.chatId,
    title: item.title,
    status,
    version: item.version as BotItemSummary["version"],
    lastActivityAt: item.lastActivityAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    closedAt: item.closedAt,
    ...(item.description == null ? {} : { description: item.description }),
    ...(item.doneMeans == null ? {} : { doneMeans: item.doneMeans }),
    ...(item.snoozedUntil == null ? {} : { snoozedUntil: item.snoozedUntil }),
    ...(item.closeNote == null ? {} : { closeNote: item.closeNote }),
  };
}

export interface BotFormResult<A> {
  readonly ok: true;
  readonly value: A;
}

export interface BotFormFailure {
  readonly ok: false;
  readonly message: string;
}

export type BotFormValidation<A> = BotFormResult<A> | BotFormFailure;

export function botSideChatsFromViews<
  T extends {
    readonly kind: string;
    readonly status: string;
    readonly updatedAt: string;
  },
>(chats: ReadonlyArray<T>): T[] {
  return chats
    .map((chat, index) => ({ chat, index }))
    .filter(({ chat }) => chat.kind === "side")
    .sort(
      (left, right) =>
        right.chat.updatedAt.localeCompare(left.chat.updatedAt) || left.index - right.index,
    )
    .map(({ chat }) => chat);
}

export function botHomeChatFromViews<
  T extends {
    readonly kind: string;
    readonly status: string;
    readonly updatedAt: string;
  },
>(chats: ReadonlyArray<T>): T | null {
  const sorted = chats
    .map((chat, index) => ({ chat, index }))
    .filter(({ chat }) => chat.kind === "home")
    .sort(
      (left, right) =>
        Number(right.chat.status === "open") - Number(left.chat.status === "open") ||
        right.chat.updatedAt.localeCompare(left.chat.updatedAt) ||
        left.index - right.index,
    );
  return sorted[0]?.chat ?? null;
}

export interface BotChatThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export type BotChatLocationState = "preparing" | "ready" | "failed" | "closed" | "unbound";

export interface BotChatThreadState {
  /** The native thread to open, once the server has bound one. */
  readonly target: BotChatThreadTarget | null;
  readonly locationState: BotChatLocationState;
}

/** A chat's real binding: the native thread to open, or the state it is stuck in. */
export function botChatThreadState(
  chat: {
    readonly environmentId?: EnvironmentId | null | undefined;
    readonly threadId?: ThreadId | null | undefined;
    readonly locationState?: BotChatLocationState | undefined;
  } | null,
): BotChatThreadState {
  const environmentId = chat?.environmentId ?? null;
  const threadId = chat?.threadId ?? null;
  const target = environmentId === null || threadId === null ? null : { environmentId, threadId };
  return {
    target,
    locationState:
      target === null ? (chat?.locationState ?? "unbound") : (chat?.locationState ?? "ready"),
  };
}

export type BotCreateDestination =
  | { readonly kind: "thread"; readonly target: BotChatThreadTarget }
  | {
      readonly kind: "home";
      readonly botId: BotId;
      readonly environmentId: EnvironmentId;
    };

/**
 * A successful create means the Bot is durable even while its Home chat is still preparing or
 * failed. Only a ready Home chat opens the bound thread; every other state opens Bot Home so the
 * created Bot, its chat status and retry/back controls stay visible.
 */
export function botCreateDestination(input: {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId;
  readonly homeChat: Parameters<typeof botChatThreadState>[0];
}): BotCreateDestination {
  const home = botChatThreadState(input.homeChat);
  if (home.locationState === "ready" && home.target !== null) {
    return { kind: "thread", target: home.target };
  }
  return { kind: "home", botId: input.botId, environmentId: input.environmentId };
}

export interface BotWorkerControlLike {
  readonly state: "user_owned" | "bot_managed" | "user_taken_over";
  readonly controlVersion: number;
  readonly threadId?: string | null | undefined;
}

export interface BotWorkerViewLike {
  readonly botId: string;
  readonly workerEnvironmentId: string;
  readonly workerThreadId: string | null | undefined;
  readonly bindingId: string;
  readonly updatedAt: string;
  readonly control: BotWorkerControlLike;
  /** The native run the server observed; absent on servers or environments that cannot read it. */
  readonly runStatus?: string | null | undefined;
  /** The run the server last observed on the worker's thread. */
  readonly latestRunId?: string | null | undefined;
  /** Optional display title when the server resolves the worker's thread. */
  readonly title?: string | null | undefined;
  readonly outboxActionId?: string | null | undefined;
}

/**
 * What the native run is doing. A wire `runStatus` is the only source: control state says who
 * drives a thread, never whether it is running, waiting or finished.
 */
export type BotWorkerRunStatus =
  | "running"
  | "waiting"
  | "idle"
  | "completed"
  | "failed"
  | "unknown";

const BOT_WORKER_RUN_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "waiting",
  "idle",
  "completed",
  "failed",
  "unknown",
]);

export interface MobileBotWorkerSummary extends Omit<BotWorkerSummary, "status"> {
  readonly status: BotWorkerRunStatus;
  readonly latestRunId: string | null;
}

export function botWorkerRunStatusFromView(view: BotWorkerViewLike): BotWorkerRunStatus {
  const status = typeof view.runStatus === "string" ? view.runStatus : null;
  return status !== null && BOT_WORKER_RUN_STATUSES.has(status)
    ? (status as BotWorkerRunStatus)
    : "unknown";
}

export function botWorkerLatestRunId(view: BotWorkerViewLike): string | null {
  return trimmedOrNull(typeof view.latestRunId === "string" ? view.latestRunId : null);
}

export function botWorkerSummaryFromView(view: BotWorkerViewLike): MobileBotWorkerSummary | null {
  const threadId = trimmedOrNull(view.workerThreadId);
  if (threadId === null) return null;
  const title = trimmedOrNull(view.title);
  return {
    botId: BotId.make(view.botId),
    environmentId: EnvironmentId.make(view.workerEnvironmentId),
    threadId: ThreadId.make(threadId),
    ...(title === null ? {} : { title }),
    controlState: view.control.state,
    controlVersion: view.control.controlVersion,
    status: botWorkerRunStatusFromView(view),
    latestRunId: botWorkerLatestRunId(view),
    updatedAt: view.updatedAt,
  };
}

/** Views without a bound worker thread cannot be opened or controlled, so they are skipped. */
export function botWorkerSummariesFromViews(
  views: ReadonlyArray<BotWorkerViewLike>,
): MobileBotWorkerSummary[] {
  const rows: MobileBotWorkerSummary[] = [];
  for (const view of views) {
    const summary = botWorkerSummaryFromView(view);
    if (summary !== null) rows.push(summary);
  }
  return rows;
}

export function botWorkerKey(environmentId: string, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

export function botWorkerBindingsFromViews(
  views: ReadonlyArray<BotWorkerViewLike>,
): Readonly<Record<string, string>> {
  const bindings: Record<string, string> = {};
  for (const view of views) {
    const threadId = trimmedOrNull(view.workerThreadId);
    if (threadId === null) continue;
    bindings[botWorkerKey(view.workerEnvironmentId, threadId)] = view.bindingId;
  }
  return bindings;
}

export function botWorkerBindingId(
  bindings: Readonly<Record<string, string>>,
  environmentId: string,
  threadId: string,
): string | null {
  return bindings[botWorkerKey(environmentId, threadId)] ?? null;
}

/** Plain stage for a worker's native run state; control state never decides whether it runs. */
export type BotWorkerStage = "running" | "waiting" | "done" | "needs_attention";

export function botWorkerStage(status: BotWorkerRunStatus): BotWorkerStage {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "done";
    case "failed":
      return "needs_attention";
    case "waiting":
    case "idle":
    case "unknown":
      return "waiting";
  }
}

/** Workers that are actively running or waiting on the native thread, never inferred from control. */
export function activeBotWorkers(
  workers: ReadonlyArray<MobileBotWorkerSummary>,
): MobileBotWorkerSummary[] {
  return workers.filter((worker) => isBotWorkerActiveRunStatus(worker.status));
}

const BOT_WORKER_STAGE_ORDER: Readonly<Record<BotWorkerStage, number>> = {
  running: 0,
  needs_attention: 1,
  waiting: 2,
  done: 3,
};

/** Orders workers by their native run state only, so control state never reshuffles them. */
export function sortBotWorkersForProgress(
  workers: ReadonlyArray<MobileBotWorkerSummary>,
): MobileBotWorkerSummary[] {
  return workers
    .map((worker, index) => ({ worker, index }))
    .sort(
      (left, right) =>
        BOT_WORKER_STAGE_ORDER[botWorkerStage(left.worker.status)] -
          BOT_WORKER_STAGE_ORDER[botWorkerStage(right.worker.status)] || left.index - right.index,
    )
    .map(({ worker }) => worker);
}

/** Plain wording for a need whose server title is missing; the wire kind never renders raw. */
export function botNeedFallbackTitle(kind: string): string {
  switch (kind) {
    case "decision":
      return mSource(BOT_NEED_DECISION);
    case "approval":
    case "permission":
      return mSource(BOT_NEED_APPROVAL);
    case "owner-action":
    case "owner_action":
      return mSource(BOT_NEED_ACTION);
    case "waiting-chat":
    case "waiting_chat":
      return mSource(BOT_NEED_WAITING);
    case "connector-sign-in":
    case "connector_sign_in":
      return mSource(BOT_NEED_SIGN_IN);
    default:
      return mSource(BOT_NEED_DEFAULT);
  }
}

/** Approvals first, preserving server order within each group. */
export function sortBotNeedsApprovalFirst<T extends { readonly kind: string }>(
  needs: ReadonlyArray<T>,
): T[] {
  return needs
    .map((need, index) => ({ need, index }))
    .sort(
      (left, right) =>
        Number(botIsApprovalWaitKind(right.need.kind)) -
          Number(botIsApprovalWaitKind(left.need.kind)) || left.index - right.index,
    )
    .map(({ need }) => need);
}

/** The wait a `now.needs` entry points at, when the need came from an answerable wait. */
export function botNeedWaitId(key: string): string | null {
  const prefix = "wait:";
  if (!key.startsWith(prefix)) return null;
  const id = key.slice(prefix.length).trim();
  return id.length === 0 ? null : id;
}

export interface BotGroupMessageLike {
  readonly id: string;
  readonly sequence: number;
}

/** Dedupes messages by id and keeps them in sequence order after prepend or append pages. */
export function mergeBotGroupMessages<T extends BotGroupMessageLike>(
  current: ReadonlyArray<T>,
  incoming: ReadonlyArray<T>,
): T[] {
  const byId = new Map<string, T>();
  for (const message of current) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  return Array.from(byId.values()).sort(
    (left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id),
  );
}

export function botGroupLatestSequence(
  messages: ReadonlyArray<{ readonly sequence: number }>,
): number {
  let latest = 0;
  for (const message of messages) {
    if (message.sequence > latest) latest = message.sequence;
  }
  return latest;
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

/** The poll cursor advances strictly to the page's `nextAfterSequence`, never `latestSequence`. */
export function nextBotGroupAfterSequence(page: { readonly nextAfterSequence: number }): number {
  return page.nextAfterSequence;
}

export interface BotGroupActiveScope {
  readonly environmentId: string | null;
  readonly groupId: string | null;
  readonly threadId: string | null;
}

export interface BotGroupScopeToken {
  readonly environmentId: string;
  readonly groupId: string;
  readonly threadId: string | null;
}

/** A delayed group response applies only while the exact bot/group/thread scope is still active. */
export function botGroupScopeMatches(
  active: BotGroupActiveScope,
  scope: BotGroupScopeToken,
): boolean {
  return (
    active.environmentId === scope.environmentId &&
    active.groupId === scope.groupId &&
    active.threadId === scope.threadId
  );
}

const RECONFIRM_SENTINEL_MACHINE_IDS: ReadonlySet<string> = new Set([
  "restore-pending",
  "revoked-superseded",
]);

/** Recovery sentinels are never valid `targetEnvironmentId` values. */
export function isBotSentinelMachineId(machineId: string | null | undefined): boolean {
  const normalized = trimmedOrNull(machineId);
  return normalized !== null && RECONFIRM_SENTINEL_MACHINE_IDS.has(normalized);
}

/** Resolves a recovery sentinel to a real target environment before reconfirming. */
export function resolveBotReconfirmTargetEnvironmentId(input: {
  readonly activeMachineId: string | null | undefined;
  readonly localEnvironmentId: string | null | undefined;
  readonly selectedTargetEnvironmentId?: string | null | undefined;
}): string | null {
  const active = trimmedOrNull(input.activeMachineId);
  if (active !== null && !RECONFIRM_SENTINEL_MACHINE_IDS.has(active)) return active;
  const selected = trimmedOrNull(input.selectedTargetEnvironmentId);
  if (selected !== null && !RECONFIRM_SENTINEL_MACHINE_IDS.has(selected)) return selected;
  const local = trimmedOrNull(input.localEnvironmentId);
  if (local !== null && !RECONFIRM_SENTINEL_MACHINE_IDS.has(local)) return local;
  return null;
}

/** Machine moves are only allowed while no switch is parked or recovering. */
export function botSwitchMovesAllowed(
  coordinator: { readonly status: string } | null | undefined,
): boolean {
  return coordinator === null || coordinator === undefined || coordinator.status === "active";
}

export interface BotMachineChoiceLike {
  readonly environmentId: string;
  readonly environmentLabel?: string | undefined;
}

export function botMachineLabel(
  environments: ReadonlyArray<BotMachineChoiceLike>,
  machineId: string | null | undefined,
  fallback: string,
): string {
  const target = trimmedOrNull(machineId);
  if (target === null) return fallback;
  const match = environments.find((environment) => String(environment.environmentId) === target);
  const label = trimmedOrNull(match?.environmentLabel);
  return label ?? fallback;
}

/** Whether a change-index row can affect the open bot's workspace. */
export function botChangeTouchesBot(
  change: { readonly resourceKind: string; readonly botId: string | null },
  botId: string,
): boolean {
  if (change.botId === null) return change.resourceKind === "bot";
  return change.botId === botId;
}

export type BotActionStatus = BotActionTraceView["status"];

/** The retryable side effect of one owner operation, as the action trace reports it. */
export interface BotActionTraceLike {
  readonly actionId: string;
  readonly operationId: string | null;
  readonly commandType: string;
  readonly commandId: string | null;
  readonly runId: string | null;
  readonly status: BotActionStatus;
  readonly lastError: string | null;
}

const BOT_ACTION_TRACE_ABSENT = "-";

/** `operationId → actionId → commandId → runId`, the chain one recheck tries to settle. */
export function botActionTraceChain(action: BotActionTraceLike): string {
  return [action.operationId, action.actionId, action.commandId, action.runId]
    .map((step) => step ?? BOT_ACTION_TRACE_ABSENT)
    .join(" → ");
}

/** Actions the target could not prove, which is exactly the set a human has to recheck. */
export function frozenBotActions<T extends { readonly status: BotActionStatus }>(
  actions: ReadonlyArray<T>,
): T[] {
  return actions.filter((action) => action.status === "frozen_unknown");
}

export function upsertBotActionTrace<T extends { readonly actionId: string }>(
  rows: ReadonlyArray<T>,
  next: T,
): T[] {
  const index = rows.findIndex((row) => row.actionId === next.actionId);
  if (index === -1) return [...rows, next];
  return rows.map((row, rowIndex) => (rowIndex === index ? next : row));
}

export interface BotActionRecheckPayload {
  readonly botId: BotId;
  readonly actionId: string;
}

export function buildBotActionRecheckRequest(input: {
  readonly botId: string;
  readonly actionId: string;
}): BotFormValidation<BotActionRecheckPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const actionId = input.actionId.trim();
  if (actionId.length === 0) return { ok: false, message: mSource(BOT_ACTION_REQUIRED) };
  return { ok: true, value: { botId: BotId.make(botId), actionId } };
}

export interface BotChatEnsureReadyPayload {
  readonly botId: BotId;
  readonly chatId: string;
}

/** The failed-side-chat retry: the server relaunches the chat's native thread on demand. */
export function buildBotChatEnsureReadyRequest(input: {
  readonly botId: string;
  readonly chatId: string;
}): BotFormValidation<BotChatEnsureReadyPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const chatId = input.chatId.trim();
  if (chatId.length === 0) return { ok: false, message: mSource(BOT_CHAT_REQUIRED) };
  return { ok: true, value: { botId: BotId.make(botId), chatId } };
}

export const BOT_WAIT_ANSWER_OPERATION = "bots.waits.answer";

export type BotWaitDecisionKind = "approve" | "reject" | "answer";

export interface BotWaitDecisionInput {
  readonly kind: BotWaitDecisionKind;
  readonly text?: string | null | undefined;
}

export interface BotWaitAnswerDraftInput {
  readonly botId: string;
  readonly waitId: string;
  readonly decision: BotWaitDecisionInput;
  /** Minted once per wait by the idempotency registry so a retry replays instead of answering twice. */
  readonly clientRequestId?: string | null | undefined;
  readonly expectedVersion?: number | null | undefined;
}

export interface BotWaitAnswerPayload {
  readonly botId: BotId;
  readonly waitId: string;
  readonly clientRequestId: string;
  readonly decision: { readonly kind: BotWaitDecisionKind; readonly text?: string };
  readonly expectedVersion?: number;
}

/**
 * One intent key per wait decision: every retry of the same decision reuses its request id, while a
 * changed decision (a different kind or an edited answer) answers under a fresh one instead of
 * tripping the server's `client_request_id_reused` guard.
 */
export function botWaitAnswerIntentKey(input: {
  readonly botId: string;
  readonly waitId: string;
  readonly decision: BotWaitDecisionInput;
}): string {
  return `${input.botId.trim()}:${input.waitId.trim()}:${input.decision.kind}:${
    trimmedOrNull(input.decision.text) ?? ""
  }`;
}

export function buildBotWaitAnswerPayload(
  input: BotWaitAnswerDraftInput,
): BotFormValidation<BotWaitAnswerPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const waitId = input.waitId.trim();
  if (waitId.length === 0) return { ok: false, message: mSource(BOT_WAIT_REQUIRED) };
  const text = trimmedOrNull(input.decision.text);
  if (input.decision.kind === "answer" && text === null) {
    return { ok: false, message: mSource(BOT_WAIT_ANSWER_REQUIRED) };
  }
  const clientRequestId =
    trimmedOrNull(input.clientRequestId) ??
    botRequestId("bot-wait-answer", [botId, waitId, input.decision.kind, text]);
  // The wait list carries no version, so a caller passes one only when it already knows it.
  const expectedVersion =
    typeof input.expectedVersion === "number" &&
    Number.isInteger(input.expectedVersion) &&
    input.expectedVersion >= 0
      ? input.expectedVersion
      : null;
  return {
    ok: true,
    value: {
      botId: BotId.make(botId),
      waitId,
      clientRequestId,
      decision: {
        kind: input.decision.kind,
        ...(text === null ? {} : { text }),
      },
      ...(expectedVersion === null ? {} : { expectedVersion }),
    },
  };
}

/** The list view omits a wait's version; only an answer's result hands the next one back. */
export function botWaitVersion(
  wait: { readonly version?: number | null | undefined } | null | undefined,
): number | null {
  const version = wait?.version;
  return typeof version === "number" && Number.isInteger(version) && version >= 0 ? version : null;
}

/** A decision another device already recorded is a settled fact, not a failure to retry. */
export function botWaitAnswerNotice(
  outcome: "applied" | "replayed" | "already_resolved",
): string | null {
  return outcome === "already_resolved" ? mSource(BOT_WAIT_ALREADY_ANSWERED) : null;
}

export interface BotHandoffThreadDraftInput {
  readonly botId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly goal?: string | null | undefined;
  readonly targetChatId?: string | null | undefined;
  readonly clientRequestId?: string | null | undefined;
}

export interface BotHandoffThreadPayload {
  readonly clientRequestId: string;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly goal?: string | undefined;
  readonly targetChatId?: string | undefined;
}

function botRequestId(prefix: string, parts: ReadonlyArray<string | null>): string {
  const canonical = JSON.stringify(parts);
  return `${prefix}-${fnv1a32(canonical, 0x811c9dc5)}${fnv1a32(canonical, 0x9e3779b9)}`;
}

export function buildBotHandoffThreadPayload(
  input: BotHandoffThreadDraftInput,
): BotHandoffThreadPayload {
  const botIdInput = input.botId.trim();
  const environmentIdInput = input.environmentId.trim();
  const threadIdInput = input.threadId.trim();
  const goal = trimmedOrNull(input.goal);
  const targetChatId = trimmedOrNull(input.targetChatId);
  const clientRequestId =
    trimmedOrNull(input.clientRequestId) ??
    botRequestId("bot-handoff", [
      botIdInput,
      environmentIdInput,
      threadIdInput,
      goal,
      targetChatId,
    ]);
  return {
    clientRequestId,
    botId: BotId.make(botIdInput),
    environmentId: EnvironmentId.make(environmentIdInput),
    threadId: ThreadId.make(threadIdInput),
    ...(goal === null ? {} : { goal }),
    ...(targetChatId === null ? {} : { targetChatId }),
  };
}

export type BotAutomationStatus = "active" | "paused" | "archived";

export interface BotAutomationViewLike {
  readonly automationId: string;
  readonly botId: string;
  readonly name: string;
  readonly description: string | null;
  readonly schedule: string | null;
  readonly timeZone: string;
  readonly enabled: boolean;
  readonly status: BotAutomationStatus;
  readonly config: Readonly<Record<string, unknown>>;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
}

export interface BotAutomationDraftInput {
  readonly botId: string;
  readonly automationId?: string | null | undefined;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly timeZone: string;
  readonly deliveryTarget?: string | null | undefined;
  readonly status?: BotAutomationStatus | undefined;
}

export interface BotAutomationRunSummary {
  readonly runId: string;
  readonly automationId: string;
  readonly status: string;
}

export function botAutomationRunCanCancel(status: string): boolean {
  return (
    status === "pending" ||
    status === "dispatching" ||
    status === "dispatched" ||
    status === "frozen_unknown"
  );
}

export interface BotAutomationDeletePayload {
  readonly automationId: string;
  readonly expectedEpoch?: number;
}

export function buildBotAutomationDeletePayload(input: {
  readonly automationId: string;
  readonly expectedEpoch?: number | null | undefined;
}): BotFormValidation<BotAutomationDeletePayload> {
  const automationId = input.automationId.trim();
  if (automationId.length === 0) return { ok: false, message: mSource(BOT_AUTOMATION_REQUIRED) };
  const expectedEpoch =
    typeof input.expectedEpoch === "number" &&
    Number.isInteger(input.expectedEpoch) &&
    input.expectedEpoch > 0
      ? input.expectedEpoch
      : null;
  return {
    ok: true,
    value: {
      automationId,
      ...(expectedEpoch === null ? {} : { expectedEpoch }),
    },
  };
}

export interface BotAutomationCancelRunPayload {
  readonly runId: string;
  readonly expectedEpoch?: number;
}

export function buildBotAutomationCancelRunPayload(input: {
  readonly runId: string;
  readonly expectedEpoch?: number | null | undefined;
}): BotFormValidation<BotAutomationCancelRunPayload> {
  const runId = input.runId.trim();
  if (runId.length === 0) return { ok: false, message: mSource(BOT_AUTOMATION_RUN_REQUIRED) };
  const expectedEpoch =
    typeof input.expectedEpoch === "number" &&
    Number.isInteger(input.expectedEpoch) &&
    input.expectedEpoch > 0
      ? input.expectedEpoch
      : null;
  return {
    ok: true,
    value: {
      runId,
      ...(expectedEpoch === null ? {} : { expectedEpoch }),
    },
  };
}

export interface BotAutomationListRunsPayload {
  readonly botId?: string;
  readonly automationId?: string;
  readonly limit?: number;
}

export function buildBotAutomationListRunsPayload(input: {
  readonly botId?: string | null | undefined;
  readonly automationId?: string | null | undefined;
  readonly limit?: number | null | undefined;
}): BotFormValidation<BotAutomationListRunsPayload> {
  const botId = trimmedOrNull(input.botId);
  const automationId = trimmedOrNull(input.automationId);
  const limit =
    typeof input.limit === "number" && Number.isInteger(input.limit) && input.limit > 0
      ? input.limit
      : null;
  return {
    ok: true,
    value: {
      ...(botId === null ? {} : { botId }),
      ...(automationId === null ? {} : { automationId }),
      ...(limit === null ? {} : { limit }),
    },
  };
}

export interface BotChatHistoryPayload {
  readonly botId: BotId;
  readonly chatId: string;
  readonly generation?: number;
  readonly limit?: number;
}

export function buildBotChatHistoryPayload(input: {
  readonly botId: string;
  readonly chatId: string;
  readonly generation?: number | null | undefined;
  readonly limit?: number | null | undefined;
}): BotFormValidation<BotChatHistoryPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const chatId = input.chatId.trim();
  if (chatId.length === 0) return { ok: false, message: mSource(BOT_CHAT_HISTORY_REQUIRED) };
  const generation =
    typeof input.generation === "number" &&
    Number.isInteger(input.generation) &&
    input.generation > 0
      ? input.generation
      : null;
  const limit =
    typeof input.limit === "number" && Number.isInteger(input.limit) && input.limit > 0
      ? input.limit
      : null;
  return {
    ok: true,
    value: {
      botId: BotId.make(botId),
      chatId,
      ...(generation === null ? {} : { generation }),
      ...(limit === null ? {} : { limit }),
    },
  };
}

export interface BotAutomationUpsertPayload {
  readonly botId: BotId;
  readonly automationId?: string | undefined;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly timeZone: string;
  readonly deliveryTarget?: string | undefined;
  readonly status?: BotAutomationStatus | undefined;
}

export function deviceTimeZone(): string {
  return defaultAutomationTimeZone();
}

/** The device's IANA zone used as the default for automations and new bots. */
export function defaultAutomationTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (trimmed.length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).format();
    return true;
  } catch {
    return false;
  }
}

/** Proactive maintenance schedules run in UTC on the server, with no per-bot zone field. */
export const BOT_PROACTIVE_TIME_ZONE = "UTC";

export const BOT_COMMON_TIME_ZONES = [
  "UTC",
  "America/Los_Angeles",
  "America/New_York",
  "Europe/London",
  "Asia/Shanghai",
  "Asia/Tokyo",
] as const;

export interface BotTimeZoneOption {
  readonly value: string;
  readonly label: string;
}

/** The device's detected zone first, then common zones, deduped and labeled for display. */
export function botTimeZoneOptions(
  detectedTimeZone: string = defaultAutomationTimeZone(),
  locale?: string,
): BotTimeZoneOption[] {
  const detected = trimmedOrNull(detectedTimeZone);
  const values: string[] =
    detected === null
      ? [...BOT_COMMON_TIME_ZONES]
      : [detected, ...BOT_COMMON_TIME_ZONES.filter((zone) => zone !== detected)];
  return values.map((value) => ({ value, label: localizedBotTimeZoneLabel(value, locale) }));
}

export function botAutomationSummaryFromView(view: BotAutomationViewLike): BotAutomationSummary {
  // The list view carries no run history, so only a scheduled next run is a fact.
  const lastStatus: BotAutomationRunStatus =
    view.enabled && view.nextRunAt !== null ? "scheduled" : "never";
  return {
    id: view.automationId,
    botId: BotId.make(view.botId),
    name: view.name,
    schedule: trimmedOrNull(view.schedule),
    timeZone: view.timeZone,
    enabled: view.enabled,
    lastStatus,
    nextRunAt: view.nextRunAt,
    lastRunAt: view.lastRunAt,
  };
}

export function botAutomationPromptFromView(view: BotAutomationViewLike): string {
  const prompt = view.config.prompt;
  return typeof prompt === "string" ? prompt : "";
}

export function buildBotAutomationUpsertPayload(
  input: BotAutomationDraftInput,
): BotFormValidation<BotAutomationUpsertPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const title = input.title.trim();
  if (title.length === 0) return { ok: false, message: mSource(BOT_AUTOMATION_TITLE_REQUIRED) };
  const prompt = input.prompt.trim();
  if (prompt.length === 0) return { ok: false, message: mSource(BOT_AUTOMATION_PROMPT_REQUIRED) };
  const schedule = input.schedule.trim();
  if (schedule.length === 0) {
    return { ok: false, message: mSource(BOT_AUTOMATION_SCHEDULE_REQUIRED) };
  }
  const timeZone = input.timeZone.trim();
  if (!isValidIanaTimeZone(timeZone)) {
    return { ok: false, message: mSource(BOT_AUTOMATION_TIME_ZONE_INVALID) };
  }
  const automationId = trimmedOrNull(input.automationId);
  const deliveryTarget = trimmedOrNull(input.deliveryTarget);
  return {
    ok: true,
    value: {
      botId: BotId.make(botId),
      title,
      prompt,
      schedule,
      timeZone,
      ...(automationId === null ? {} : { automationId }),
      ...(deliveryTarget === null ? {} : { deliveryTarget }),
      ...(input.status === undefined ? {} : { status: input.status }),
    },
  };
}

export function upsertBotAutomationView<T extends { readonly automationId: string }>(
  rows: ReadonlyArray<T>,
  next: T,
): T[] {
  const index = rows.findIndex((row) => row.automationId === next.automationId);
  if (index === -1) return [...rows, next];
  return rows.map((row, rowIndex) => (rowIndex === index ? next : row));
}

/** Shell snapshots key automations by `id`, wire views by `automationId`. */
export function upsertBotAutomationSummary(
  rows: ReadonlyArray<BotAutomationSummary>,
  next: BotAutomationSummary,
): BotAutomationSummary[] {
  const index = rows.findIndex((row) => row.id === next.id);
  if (index === -1) return [...rows, next];
  return rows.map((row, rowIndex) => (rowIndex === index ? next : row));
}

export interface BotConnectorAccountViewLike {
  readonly accountId: string;
  readonly botId: string;
  readonly platform: BotConnectorPlatform;
  readonly externalAccountId: string;
  readonly displayName: string | null;
  readonly status: "configured" | "paired" | "disconnected" | "revoked" | "error";
  readonly config?: Readonly<Record<string, unknown>> | undefined;
  readonly lark?: BotConnectorLarkStatus | undefined;
  readonly slack?: BotConnectorSlackStatus | undefined;
  readonly discord?: BotConnectorDiscordStatus | undefined;
  readonly updatedAt: string;
}

export interface BotConnectorAccountSummary {
  readonly accountId: string;
  readonly botId: BotId;
  readonly platform: BotConnectorPlatform;
  readonly displayName: string;
  readonly externalAccountId: string;
  readonly status: "configured" | "paired" | "disconnected" | "revoked" | "error";
  readonly config?: Readonly<Record<string, unknown>> | undefined;
  readonly lark?: BotConnectorLarkStatus | undefined;
  readonly slack?: BotConnectorSlackStatus | undefined;
  readonly discord?: BotConnectorDiscordStatus | undefined;
  readonly updatedAt: string;
}

export interface BotConnectorCredentialsDraftInput {
  readonly botToken?: string | null | undefined;
  readonly appToken?: string | null | undefined;
  readonly appId?: string | null | undefined;
  readonly appSecret?: string | null | undefined;
  readonly verificationToken?: string | null | undefined;
  readonly signingSecret?: string | null | undefined;
  readonly apiBaseUrl?: string | null | undefined;
  readonly secretRef?: string | null | undefined;
  readonly botUserId?: string | null | undefined;
  readonly botUsername?: string | null | undefined;
}

export interface BotConnectorCredentialsPayload {
  readonly botToken?: string;
  readonly appToken?: string;
  readonly appId?: string;
  readonly appSecret?: string;
  readonly verificationToken?: string;
  readonly signingSecret?: string;
  readonly apiBaseUrl?: string;
  readonly secretRef?: string;
  readonly botUserId?: string;
  readonly botUsername?: string;
}

export interface BotConnectorConnectDraftInput {
  readonly botId: string;
  readonly platform: string;
  readonly accountId: string;
  readonly displayName?: string | null | undefined;
  readonly pairingCode?: string | null | undefined;
  readonly allowedSenderIds?: ReadonlyArray<string> | undefined;
  readonly region?: LarkRegion | null | undefined;
  readonly connectionMode?: LarkConnectionMode | null | undefined;
  readonly credentials?: BotConnectorCredentialsDraftInput | null | undefined;
}

export interface BotConnectorConnectPayload {
  readonly botId: BotId;
  readonly platform: BotConnectorPlatform;
  readonly accountId: string;
  readonly displayName?: string | undefined;
  readonly pairingCode?: string | undefined;
  readonly allowedSenderIds?: string[] | undefined;
  readonly region?: LarkRegion | undefined;
  readonly connectionMode?: LarkConnectionMode | undefined;
  readonly credentials?: BotConnectorCredentialsPayload | undefined;
}

/** Secrets are write-only, so blank inputs are dropped instead of sent as empty strings. */
export function buildBotConnectorCredentials(
  input: BotConnectorCredentialsDraftInput | null | undefined,
): BotConnectorCredentialsPayload | null {
  if (input === null || input === undefined) return null;
  const botToken = trimmedOrNull(input.botToken);
  const appToken = trimmedOrNull(input.appToken);
  const appId = trimmedOrNull(input.appId);
  const appSecret = trimmedOrNull(input.appSecret);
  const verificationToken = trimmedOrNull(input.verificationToken);
  const signingSecret = trimmedOrNull(input.signingSecret);
  const apiBaseUrl = trimmedOrNull(input.apiBaseUrl);
  const secretRef = trimmedOrNull(input.secretRef);
  const botUserId = trimmedOrNull(input.botUserId);
  const botUsername = trimmedOrNull(input.botUsername);
  const credentials: BotConnectorCredentialsPayload = {
    ...(botToken === null ? {} : { botToken }),
    ...(appToken === null ? {} : { appToken }),
    ...(appId === null ? {} : { appId }),
    ...(appSecret === null ? {} : { appSecret }),
    ...(verificationToken === null ? {} : { verificationToken }),
    ...(signingSecret === null ? {} : { signingSecret }),
    ...(apiBaseUrl === null ? {} : { apiBaseUrl }),
    ...(secretRef === null ? {} : { secretRef }),
    ...(botUserId === null ? {} : { botUserId }),
    ...(botUsername === null ? {} : { botUsername }),
  };
  return Object.keys(credentials).length === 0 ? null : credentials;
}

/** Only the fields a platform actually reads travel on connect; the others stay local. */
export function botConnectorCredentialsForPlatform(
  platform: BotConnectorPlatform,
  input: BotConnectorCredentialsDraftInput | null | undefined,
  larkConnectionMode: LarkConnectionMode = "webhook",
): BotConnectorCredentialsPayload | null {
  if (input === null || input === undefined) return null;
  const credentials =
    platform === "telegram"
      ? { botToken: input.botToken, apiBaseUrl: input.apiBaseUrl }
      : platform === "slack"
        ? {
            appToken: input.appToken,
            botToken: input.botToken,
            botUserId: input.botUserId,
            botUsername: input.botUsername,
            apiBaseUrl: input.apiBaseUrl,
          }
        : platform === "discord"
          ? { botToken: input.botToken, apiBaseUrl: input.apiBaseUrl }
          : larkConnectionMode === "long_connection"
            ? {
                appId: input.appId,
                appSecret: input.appSecret,
                apiBaseUrl: input.apiBaseUrl,
              }
            : {
                appId: input.appId,
                appSecret: input.appSecret,
                verificationToken: input.verificationToken,
                signingSecret: input.signingSecret,
                apiBaseUrl: input.apiBaseUrl,
              };
  return buildBotConnectorCredentials(credentials);
}

/** `bots.suggestions.accept` hands back the real thread and run it started, when it started any. */
export function botSuggestionAcceptOutcome(input: {
  readonly startedThreadId?: ThreadId | null | undefined;
  readonly startedRunId?: RunId | null | undefined;
}): { readonly startedThreadId: ThreadId | null; readonly startedRunId: RunId | null } {
  return {
    startedThreadId: input.startedThreadId ?? null,
    startedRunId: input.startedRunId ?? null,
  };
}

export function botLarkWebhookPath(accountId: string): string | null {
  const trimmed = accountId.trim();
  if (trimmed.length === 0) return null;
  return `/bot-connectors/lark/webhook/${encodeURIComponent(trimmed)}`;
}

export function botLarkWebhookUrl(accountId: string, serverBaseUrl?: string | null): string | null {
  const path = botLarkWebhookPath(accountId);
  if (path === null) return null;
  const base = trimmedOrNull(serverBaseUrl);
  if (base === null) return path;
  return `${base.replace(/\/+$/, "")}${path}`;
}

export function botConnectorAccountCanDisconnect(
  status: BotConnectorAccountViewLike["status"],
): boolean {
  return status === "paired" || status === "configured" || status === "error";
}

export interface BotConnectorDisconnectPayload {
  readonly platform: BotConnectorPlatform;
  readonly accountId: string;
}

export function botConnectorPlatformFromInput(value: string): BotConnectorPlatform | null {
  const trimmed = value.trim().toLowerCase();
  return trimmed === "telegram" ||
    trimmed === "lark" ||
    trimmed === "slack" ||
    trimmed === "discord"
    ? trimmed
    : null;
}

export function botConnectorAccountSummaryFromView(
  view: BotConnectorAccountViewLike,
): BotConnectorAccountSummary {
  const externalAccountId = trimmedOrNull(view.externalAccountId);
  return {
    accountId: view.accountId,
    botId: BotId.make(view.botId),
    platform: view.platform,
    displayName:
      trimmedOrNull(view.displayName) ?? externalAccountId ?? trimmedOrNull(view.accountId) ?? "",
    externalAccountId: view.externalAccountId,
    status: view.status,
    ...(view.config === undefined ? {} : { config: view.config }),
    ...(view.lark === undefined ? {} : { lark: view.lark }),
    ...(view.slack === undefined ? {} : { slack: view.slack }),
    ...(view.discord === undefined ? {} : { discord: view.discord }),
    updatedAt: view.updatedAt,
  };
}

export function buildBotConnectorConnectPayload(
  input: BotConnectorConnectDraftInput,
): BotFormValidation<BotConnectorConnectPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const platform = botConnectorPlatformFromInput(input.platform);
  if (platform === null) return { ok: false, message: mSource(BOT_CONNECTOR_PLATFORM_INVALID) };
  const accountId = input.accountId.trim();
  if (accountId.length === 0) {
    return { ok: false, message: mSource(BOT_CONNECTOR_ACCOUNT_REQUIRED) };
  }
  const displayName = trimmedOrNull(input.displayName);
  const pairingCode = trimmedOrNull(input.pairingCode);
  const larkConnectionMode: LarkConnectionMode =
    input.connectionMode === "long_connection" ? "long_connection" : "webhook";
  const credentials = botConnectorCredentialsForPlatform(
    platform,
    input.credentials,
    larkConnectionMode,
  );
  if (platform === "lark" && larkConnectionMode === "webhook") {
    if (credentials?.verificationToken === undefined) {
      return { ok: false, message: mSource(BOT_CONNECTOR_VERIFICATION_TOKEN_REQUIRED) };
    }
  }
  if (platform === "lark" && larkConnectionMode === "long_connection") {
    if (credentials?.appId === undefined) {
      return { ok: false, message: mSource(BOT_CONNECTOR_LARK_APP_ID_REQUIRED) };
    }
    if (credentials.appSecret === undefined) {
      return { ok: false, message: mSource(BOT_CONNECTOR_LARK_APP_SECRET_REQUIRED) };
    }
  }
  const allowedSenderIds = Array.from(
    new Set(
      (input.allowedSenderIds ?? [])
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  );
  const region: LarkRegion = input.region === "lark" ? "lark" : "feishu";
  return {
    ok: true,
    value: {
      botId: BotId.make(botId),
      platform,
      accountId,
      ...(displayName === null ? {} : { displayName }),
      ...(pairingCode === null ? {} : { pairingCode }),
      ...(allowedSenderIds.length === 0 ? {} : { allowedSenderIds }),
      ...(platform === "lark" ? { region, connectionMode: larkConnectionMode } : {}),
      ...(credentials === null ? {} : { credentials }),
    },
  };
}

export function buildBotConnectorDisconnectPayload(input: {
  readonly platform: string;
  readonly accountId: string;
}): BotFormValidation<BotConnectorDisconnectPayload> {
  const platform = botConnectorPlatformFromInput(input.platform);
  if (platform === null) return { ok: false, message: mSource(BOT_CONNECTOR_PLATFORM_INVALID) };
  const accountId = input.accountId.trim();
  if (accountId.length === 0) {
    return { ok: false, message: mSource(BOT_CONNECTOR_ACCOUNT_REQUIRED) };
  }
  return { ok: true, value: { platform, accountId } };
}

export function upsertBotConnectorAccount<
  T extends { readonly platform: string; readonly accountId: string },
>(rows: ReadonlyArray<T>, next: T): T[] {
  const index = rows.findIndex(
    (row) => row.platform === next.platform && row.accountId === next.accountId,
  );
  if (index === -1) return [...rows, next];
  return rows.map((row, rowIndex) => (rowIndex === index ? next : row));
}

export type BotConnectorStatusKind =
  | "connected"
  | "configured"
  | "connecting"
  | "reconnecting"
  | "disconnected"
  | "failed"
  | "pending_enable"
  | "pending_admin"
  | "needs_credentials"
  | "needs_permission"
  | "idle"
  | "stopped"
  | "removed"
  | "error"
  | "unavailable";

export interface BotConnectorAccountPresentation {
  readonly kind: BotConnectorStatusKind;
  readonly label: string;
  readonly variant: "success" | "secondary" | "error" | "warning";
  readonly connected: boolean;
  readonly details: ReadonlyArray<string>;
}

function connectorStatusLabel(kind: BotConnectorStatusKind, resolve: M): string {
  switch (kind) {
    case "connected":
      return resolve(msg("Connected"));
    case "configured":
      return resolve(msg("Configured"));
    case "connecting":
      return resolve(msg("Connecting"));
    case "reconnecting":
      return resolve(msg("Reconnecting"));
    case "disconnected":
      return resolve(msg("Disconnected"));
    case "failed":
      return resolve(msg("Needs attention"));
    case "pending_enable":
      return resolve(msg("Needs enable"));
    case "pending_admin":
      return resolve(msg("Needs admin approval"));
    case "needs_credentials":
      return resolve(msg("Needs credentials"));
    case "needs_permission":
      return resolve(msg("Needs permission"));
    case "idle":
      return resolve(msg("Idle"));
    case "stopped":
      return resolve(msg("Stopped"));
    case "removed":
      return resolve(msg("Removed"));
    case "error":
      return resolve(msg("Needs attention"));
    case "unavailable":
      return resolve(msg("Status unavailable"));
  }
}

const CONNECTOR_STATUS_VARIANTS: Readonly<
  Record<BotConnectorStatusKind, BotConnectorAccountPresentation["variant"]>
> = {
  connected: "success",
  configured: "secondary",
  connecting: "warning",
  reconnecting: "warning",
  disconnected: "secondary",
  failed: "error",
  pending_enable: "warning",
  pending_admin: "warning",
  needs_credentials: "warning",
  needs_permission: "warning",
  idle: "secondary",
  stopped: "secondary",
  removed: "secondary",
  error: "error",
  unavailable: "secondary",
};

function connectorPresentation(
  kind: BotConnectorStatusKind,
  details: ReadonlyArray<string>,
  resolve: M,
): BotConnectorAccountPresentation {
  return {
    kind,
    label: connectorStatusLabel(kind, resolve),
    variant: CONNECTOR_STATUS_VARIANTS[kind],
    connected: kind === "connected",
    details,
  };
}

const connectorConfigString = (config: Readonly<Record<string, unknown>>, key: string) => {
  const value = config[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
};

const connectorConfigStrings = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): ReadonlyArray<string> => {
  const value = config[key];
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
};

const connectorConfigBoolean = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): boolean | null => (typeof config[key] === "boolean" ? (config[key] as boolean) : null);

function appendConnectorConfigDetails(
  details: string[],
  config: Readonly<Record<string, unknown>> | undefined,
  resolve: M,
): void {
  if (config === undefined) return;
  const owner = connectorConfigString(config, "ownerExternalId");
  if (owner !== null) details.push(resolve(msg`Owner paired: ${{ owner }}`));
  if (connectorConfigString(config, "pairingCode") !== null) {
    details.push(resolve(msg("Pairing code active")));
  }
  const senders = connectorConfigStrings(config, "allowedSenderIds");
  if (senders.length > 0) {
    details.push(resolve(msg`Allowed senders: ${{ senders: senders.join(", ") }}`));
  }
  const guilds = connectorConfigStrings(config, "allowedGuildIds");
  if (guilds.length > 0) {
    details.push(resolve(msg`Allowed guilds: ${{ guilds: guilds.join(", ") }}`));
  }
  const channels = connectorConfigStrings(config, "allowedChannelIds");
  if (channels.length > 0) {
    details.push(resolve(msg`Allowed channels: ${{ channels: channels.join(", ") }}`));
  }
  const directMessages = connectorConfigBoolean(config, "allowDirectMessages");
  if (directMessages !== null) {
    details.push(
      directMessages
        ? resolve(msg("Direct messages allowed"))
        : resolve(msg("Direct messages disabled")),
    );
  }
}

type ChannelLifecycleState =
  | "disconnected"
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "stopped";

function lifecycleKind(
  state: ChannelLifecycleState,
): "connected" | "connecting" | "reconnecting" | "failed" | "disconnected" | "idle" | "stopped" {
  return state;
}

function lifecycleStateLabel(state: ChannelLifecycleState, resolve: M): string {
  switch (state) {
    case "connected":
      return resolve(msg("Connected"));
    case "connecting":
      return resolve(msg("Connecting"));
    case "reconnecting":
      return resolve(msg("Reconnecting"));
    case "failed":
      return resolve(msg("Failed"));
    case "idle":
      return resolve(msg("Idle"));
    case "stopped":
      return resolve(msg("Stopped"));
    case "disconnected":
      return resolve(msg("Disconnected"));
  }
}

/** Accurate connector status from the host's sanitized runtime metadata, with legacy fallbacks. */
export function botConnectorAccountPresentation(
  account: BotConnectorAccountViewLike,
  resolve: M = mSource,
): BotConnectorAccountPresentation {
  const details: string[] = [];
  if (account.status === "revoked") return connectorPresentation("removed", details, resolve);
  if (account.status === "error") return connectorPresentation("error", details, resolve);
  if (account.platform === "lark") {
    const lark = account.lark;
    if (lark === undefined) {
      if (account.status === "paired") return connectorPresentation("connected", details, resolve);
      if (account.status === "configured") {
        return connectorPresentation("configured", details, resolve);
      }
      if (account.status === "disconnected") {
        return connectorPresentation("disconnected", details, resolve);
      }
      return connectorPresentation("unavailable", details, resolve);
    }
    const regionLabel = lark.region === "lark" ? resolve(msg("Lark")) : resolve(msg("Feishu"));
    const modeLabel =
      lark.connectionMode === "long_connection"
        ? resolve(msg("Long connection"))
        : resolve(msg("Webhook"));
    details.push(resolve(msg`${{ region: regionLabel }} · ${{ mode: modeLabel }}`));
    if (lark.botName !== undefined && lark.botName.trim().length > 0) {
      details.push(resolve(msg`Bot: ${{ name: lark.botName }}`));
    }
    if (lark.tenantName !== undefined && lark.tenantName.trim().length > 0) {
      details.push(resolve(msg`Organization: ${{ name: lark.tenantName }}`));
    }
    if (lark.ownerName !== undefined && lark.ownerName.trim().length > 0) {
      details.push(resolve(msg`Owner: ${{ name: lark.ownerName }}`));
    }
    if (lark.connectionMode === "long_connection") {
      details.push(
        resolve(msg`Live connection: ${{ state: lifecycleStateLabel(lark.wsState, resolve) }}`),
      );
      if (lark.wsFailureReason !== undefined) {
        const reason =
          lark.wsFailureReason === "auth_error"
            ? resolve(msg("Sign-in failed"))
            : lark.wsFailureReason === "config_error"
              ? resolve(msg("Configuration error"))
              : resolve(msg("Connection failed"));
        details.push(
          lark.wsFailureDetail !== undefined && lark.wsFailureDetail.trim().length > 0
            ? resolve(msg`${{ reason: reason }}: ${{ detail: lark.wsFailureDetail }}`)
            : reason,
        );
      }
      if (lark.groupMsgStatus === "missing") {
        details.push(resolve(msg("Group messages are not enabled")));
      }
      if (lark.canSendReplies === false) {
        details.push(resolve(msg("The app cannot send replies yet")));
      }
      appendConnectorConfigDetails(details, account.config, resolve);
      if (lark.appEnabled === false) {
        return connectorPresentation("pending_enable", details, resolve);
      }
      if (lark.groupMsgStatus === "pending_admin") {
        return connectorPresentation("pending_admin", details, resolve);
      }
      if (account.status === "disconnected") {
        return connectorPresentation("disconnected", details, resolve);
      }
      if (account.status === "configured") {
        return connectorPresentation("configured", details, resolve);
      }
      if (lark.wsState === "failed") return connectorPresentation("failed", details, resolve);
      if (lark.wsState === "reconnecting") {
        return connectorPresentation("reconnecting", details, resolve);
      }
      if (lark.wsState === "connecting") {
        return connectorPresentation("connecting", details, resolve);
      }
      if (lark.wsState === "connected" && account.status === "paired") {
        if (lark.canSendReplies === false) {
          return connectorPresentation("needs_permission", details, resolve);
        }
        return connectorPresentation("connected", details, resolve);
      }
      return connectorPresentation("disconnected", details, resolve);
    }
    appendConnectorConfigDetails(details, account.config, resolve);
    if (lark.canSendReplies === false) {
      return connectorPresentation("needs_permission", details, resolve);
    }
    if (account.status === "paired") return connectorPresentation("connected", details, resolve);
    if (account.status === "configured") {
      return connectorPresentation("configured", details, resolve);
    }
    if (account.status === "disconnected") {
      return connectorPresentation("disconnected", details, resolve);
    }
    return connectorPresentation("unavailable", details, resolve);
  }
  if (account.platform === "slack") {
    const slack = account.slack;
    if (slack === undefined) return connectorPresentation("unavailable", details, resolve);
    if (!slack.appTokenConfigured || !slack.botTokenConfigured) {
      details.push(
        slack.appTokenConfigured
          ? resolve(msg("App-level token configured"))
          : resolve(msg("App-level token missing")),
      );
      details.push(
        slack.botTokenConfigured
          ? resolve(msg("Bot token configured"))
          : resolve(msg("Bot token missing")),
      );
      return connectorPresentation("needs_credentials", details, resolve);
    }
    details.push(
      resolve(msg`Socket Mode state: ${{ state: lifecycleStateLabel(slack.state, resolve) }}`),
    );
    if (slack.reconnectAttempts > 0) {
      details.push(resolve(msg`Reconnect attempts: ${{ count: String(slack.reconnectAttempts) }}`));
    }
    if (slack.nextRetryDelayMs !== undefined) {
      const seconds = Math.max(1, Math.ceil(slack.nextRetryDelayMs / 1_000));
      details.push(resolve(msg`Next retry in ${{ seconds: String(seconds) }}s`));
    }
    if (slack.lastError !== undefined && slack.lastError.trim().length > 0) {
      details.push(resolve(msg`Last error: ${{ error: slack.lastError }}`));
    }
    if (slack.lastDisconnectReason !== undefined && slack.lastDisconnectReason.trim().length > 0) {
      details.push(resolve(msg`Last disconnect: ${{ reason: slack.lastDisconnectReason }}`));
    }
    if (slack.connection?.appId !== undefined) {
      details.push(resolve(msg`Slack app: ${{ app: slack.connection.appId }}`));
    }
    if (slack.connection?.numConnections !== undefined) {
      details.push(
        resolve(msg`Connections: ${{ count: String(slack.connection.numConnections) }}`),
      );
    }
    appendConnectorConfigDetails(details, account.config, resolve);
    if (account.status === "disconnected") {
      return connectorPresentation("disconnected", details, resolve);
    }
    if (account.status === "configured") {
      return connectorPresentation("configured", details, resolve);
    }
    const kind = lifecycleKind(slack.state);
    if (kind === "connected" && account.status !== "paired") {
      return connectorPresentation("configured", details, resolve);
    }
    return connectorPresentation(kind, details, resolve);
  }
  if (account.platform === "discord") {
    const discord = account.discord;
    if (discord === undefined) return connectorPresentation("unavailable", details, resolve);
    if (!discord.botTokenConfigured) {
      details.push(resolve(msg("Bot token missing")));
      return connectorPresentation("needs_credentials", details, resolve);
    }
    details.push(
      resolve(msg`Gateway state: ${{ state: lifecycleStateLabel(discord.state, resolve) }}`),
    );
    if (discord.reconnectAttempts > 0) {
      details.push(
        resolve(msg`Reconnect attempts: ${{ count: String(discord.reconnectAttempts) }}`),
      );
    }
    if (discord.nextRetryDelayMs !== undefined) {
      const seconds = Math.max(1, Math.ceil(discord.nextRetryDelayMs / 1_000));
      details.push(resolve(msg`Next retry in ${{ seconds: String(seconds) }}s`));
    }
    if (discord.lastError !== undefined && discord.lastError.trim().length > 0) {
      details.push(resolve(msg`Last error: ${{ error: discord.lastError }}`));
    }
    if (discord.botUserId !== undefined) {
      details.push(resolve(msg`Bot user: ${{ id: discord.botUserId }}`));
    }
    if (discord.hasSession) {
      details.push(
        discord.resumeAvailable
          ? resolve(msg("Session resumable"))
          : resolve(msg("Session active")),
      );
    }
    appendConnectorConfigDetails(details, account.config, resolve);
    if (account.status === "disconnected") {
      return connectorPresentation("disconnected", details, resolve);
    }
    if (account.status === "configured") {
      return connectorPresentation("configured", details, resolve);
    }
    const kind = lifecycleKind(discord.state);
    if (kind === "connected" && account.status !== "paired") {
      return connectorPresentation("configured", details, resolve);
    }
    return connectorPresentation(kind, details, resolve);
  }
  if (account.status === "paired") return connectorPresentation("connected", details, resolve);
  if (account.status === "configured") return connectorPresentation("configured", details, resolve);
  if (account.status === "disconnected") {
    return connectorPresentation("disconnected", details, resolve);
  }
  return connectorPresentation("unavailable", details, resolve);
}

/** Group rooms: the owner sends as `user`; a bot sender is never offered from a client. */
export const BOT_GROUP_MESSAGE_OPERATION = "bots.groups.message.send";

export interface BotGroupMemberDraftInput {
  readonly botId: string;
  readonly machineId?: string | null | undefined;
  readonly handle?: string | null | undefined;
  readonly sessionId?: string | null | undefined;
}

export interface BotGroupMemberPayload {
  readonly botId: string;
  readonly machineId?: string;
  readonly handle?: string;
  readonly sessionId?: string;
}

export interface BotGroupCreateDraftInput {
  readonly name: string;
  readonly memberBotIds?: ReadonlyArray<string> | undefined;
  readonly members?: ReadonlyArray<BotGroupMemberDraftInput> | undefined;
  readonly description?: string | null | undefined;
  readonly maxBotHopDepth?: number | null | undefined;
}

export interface BotGroupCreatePayload {
  readonly name: string;
  readonly memberBotIds?: string[] | undefined;
  readonly members?: BotGroupMemberPayload[] | undefined;
  readonly description?: string;
  readonly maxBotHopDepth?: number;
}

export function buildBotGroupCreatePayload(
  input: BotGroupCreateDraftInput,
): BotFormValidation<BotGroupCreatePayload> {
  const name = input.name.trim();
  if (name.length === 0) return { ok: false, message: mSource(BOT_GROUP_NAME_REQUIRED) };
  const memberBotIds = Array.from(
    new Set(
      (input.memberBotIds ?? []).map((botId) => botId.trim()).filter((botId) => botId.length > 0),
    ),
  );
  const members = (input.members ?? [])
    .map((member) => {
      const botId = member.botId.trim();
      if (botId.length === 0) return null;
      const machineId = trimmedOrNull(member.machineId);
      const handle = trimmedOrNull(member.handle);
      const sessionId = trimmedOrNull(member.sessionId);
      return {
        botId,
        ...(machineId === null ? {} : { machineId }),
        ...(handle === null ? {} : { handle }),
        ...(sessionId === null ? {} : { sessionId }),
      } satisfies BotGroupMemberPayload;
    })
    .filter((member): member is BotGroupMemberPayload => member !== null)
    .filter((member, index, rows) => {
      const key = `${member.botId}:${member.machineId ?? ""}`;
      return (
        rows.findIndex((candidate) => `${candidate.botId}:${candidate.machineId ?? ""}` === key) ===
        index
      );
    });
  // A room with no bot can never answer, so ask for a member instead of creating a dead room.
  if (memberBotIds.length === 0 && members.length === 0) {
    return { ok: false, message: mSource(BOT_GROUP_MEMBERS_REQUIRED) };
  }
  const description = trimmedOrNull(input.description);
  const maxBotHopDepth =
    typeof input.maxBotHopDepth === "number" &&
    Number.isInteger(input.maxBotHopDepth) &&
    input.maxBotHopDepth >= 0
      ? input.maxBotHopDepth
      : null;
  return {
    ok: true,
    value: {
      name,
      ...(input.memberBotIds === undefined ? {} : { memberBotIds }),
      ...(members.length === 0 ? {} : { members }),
      ...(description === null ? {} : { description }),
      ...(maxBotHopDepth === null ? {} : { maxBotHopDepth }),
    },
  };
}

export interface BotGroupMembersListPayload {
  readonly groupId: string;
}

export function buildBotGroupMembersListPayload(input: {
  readonly groupId: string;
}): BotFormValidation<BotGroupMembersListPayload> {
  const groupId = input.groupId.trim();
  if (groupId.length === 0) return { ok: false, message: mSource(BOT_GROUP_REQUIRED) };
  return { ok: true, value: { groupId } };
}

export interface BotGroupMemberAddPayload extends BotGroupMemberPayload {
  readonly groupId: string;
}

export function buildBotGroupMemberAddPayload(input: {
  readonly groupId: string;
  readonly botId: string;
  readonly machineId?: string | null | undefined;
  readonly handle?: string | null | undefined;
  readonly sessionId?: string | null | undefined;
}): BotFormValidation<BotGroupMemberAddPayload> {
  const groupId = input.groupId.trim();
  if (groupId.length === 0) return { ok: false, message: mSource(BOT_GROUP_REQUIRED) };
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_GROUP_MEMBER_REQUIRED) };
  const machineId = trimmedOrNull(input.machineId);
  const handle = trimmedOrNull(input.handle);
  const sessionId = trimmedOrNull(input.sessionId);
  return {
    ok: true,
    value: {
      groupId,
      botId,
      ...(machineId === null ? {} : { machineId }),
      ...(handle === null ? {} : { handle }),
      ...(sessionId === null ? {} : { sessionId }),
    },
  };
}

export interface BotGroupMemberRemovePayload {
  readonly groupId: string;
  readonly botId: string;
  readonly machineId?: string;
}

export function buildBotGroupMemberRemovePayload(input: {
  readonly groupId: string;
  readonly botId: string;
  readonly machineId?: string | null | undefined;
}): BotFormValidation<BotGroupMemberRemovePayload> {
  const groupId = input.groupId.trim();
  if (groupId.length === 0) return { ok: false, message: mSource(BOT_GROUP_REQUIRED) };
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_GROUP_MEMBER_REQUIRED) };
  const machineId = trimmedOrNull(input.machineId);
  return {
    ok: true,
    value: {
      groupId,
      botId,
      ...(machineId === null ? {} : { machineId }),
    },
  };
}

export interface BotGroupThreadDraftInput {
  readonly groupId: string;
  readonly title?: string | null | undefined;
}

export interface BotGroupThreadPayload {
  readonly groupId: string;
  readonly title?: string;
}

export function buildBotGroupThreadPayload(
  input: BotGroupThreadDraftInput,
): BotFormValidation<BotGroupThreadPayload> {
  const groupId = input.groupId.trim();
  if (groupId.length === 0) return { ok: false, message: mSource(BOT_GROUP_REQUIRED) };
  const title = trimmedOrNull(input.title);
  return { ok: true, value: { groupId, ...(title === null ? {} : { title }) } };
}

export interface BotGroupMessageDraftInput {
  readonly groupId: string;
  readonly threadId: string;
  readonly text: string;
  /** Minted once per message by the idempotency registry so a retry replays instead of reposting. */
  readonly clientRequestId?: string | null | undefined;
}

export interface BotGroupMessagePayload {
  readonly groupId: string;
  readonly threadId: string;
  readonly senderKind: "user";
  readonly senderId: string;
  readonly text: string;
  readonly clientRequestId: string;
}

/** One request id per group message intent: a retried send keeps its id, edited text gets a new one. */
export function buildBotGroupMessagePayload(
  input: BotGroupMessageDraftInput,
): BotFormValidation<BotGroupMessagePayload> {
  const groupId = input.groupId.trim();
  if (groupId.length === 0) return { ok: false, message: mSource(BOT_GROUP_REQUIRED) };
  const threadId = input.threadId.trim();
  if (threadId.length === 0) return { ok: false, message: mSource(BOT_GROUP_THREAD_REQUIRED) };
  const text = input.text.trim();
  if (text.length === 0) return { ok: false, message: mSource(BOT_GROUP_MESSAGE_REQUIRED) };
  const clientRequestId =
    trimmedOrNull(input.clientRequestId) ??
    botRequestId("bot-group-message", [groupId, threadId, text]);
  // The wire shape is the shared one, so mobile cannot drift from web on the owner author.
  return {
    ok: true,
    value: {
      ...botGroupMessageSendPayload({ groupId, threadId, text, clientRequestId }),
      clientRequestId,
    },
  };
}

export interface BotGroupRunStopPayload {
  readonly groupId: string;
  readonly threadId: string;
}

export function buildBotGroupRunStopPayload(
  input: BotGroupRunStopPayload,
): BotFormValidation<BotGroupRunStopPayload> {
  const groupId = input.groupId.trim();
  if (groupId.length === 0) return { ok: false, message: mSource(BOT_GROUP_REQUIRED) };
  const threadId = input.threadId.trim();
  if (threadId.length === 0) return { ok: false, message: mSource(BOT_GROUP_THREAD_REQUIRED) };
  return { ok: true, value: { groupId, threadId } };
}

export function upsertBotGroupView<T extends { readonly id: string }>(
  rows: ReadonlyArray<T>,
  next: T,
): T[] {
  const index = rows.findIndex((row) => row.id === next.id);
  if (index === -1) return [...rows, next];
  return rows.map((row, rowIndex) => (rowIndex === index ? next : row));
}

export function upsertBotGroupThreadView<T extends { readonly id: string }>(
  rows: ReadonlyArray<T>,
  next: T,
): T[] {
  const index = rows.findIndex((row) => row.id === next.id);
  if (index === -1) return [...rows, next];
  return rows.map((row, rowIndex) => (rowIndex === index ? next : row));
}

export function botGroupThreadsForGroup<T extends { readonly groupId: string }>(
  threads: ReadonlyArray<T>,
  groupId: string,
): T[] {
  const trimmed = groupId.trim();
  return trimmed.length === 0 ? [] : threads.filter((thread) => thread.groupId === trimmed);
}

export type BotCoordinatorSwitchStatus = "initiated" | "committed" | "ready" | "failed";

export interface BotPreflightReportLike {
  readonly ok: boolean;
  readonly botId: string;
  readonly targetMachineId: string;
  readonly requiredTools: ReadonlyArray<string>;
  readonly checkedAt: string;
}

export interface BotCoordinatorSwitchLike {
  readonly switchId: string;
  readonly botId: string;
  readonly fromMachineId: string;
  readonly toMachineId: string;
  readonly expectedEpoch: number;
  readonly newEpoch: number | null;
  readonly sourceOffline: boolean;
  readonly status: BotCoordinatorSwitchStatus;
}

/** A passing preflight is only valid for the machine it checked, so both ride together. */
export interface BotSwitchGateState {
  readonly preflight: {
    readonly targetEnvironmentId: string;
    readonly report: BotPreflightReportLike;
  } | null;
  readonly switch: BotCoordinatorSwitchLike | null;
}

export interface BotTemplateSchedulePreview {
  readonly when: string;
  readonly what: string;
}

/** Older hosts omit these fields; keep them optional so previews still work against them. */
export type BotTemplateSummaryWithPreview = BotTemplateSummary & {
  readonly firstChat?: string;
  readonly schedules?: ReadonlyArray<BotTemplateSchedulePreview>;
  readonly needsSetup?: string;
};

export const BOT_CONNECTOR_NAMES: Readonly<Record<string, string>> = {
  github: "GitHub",
  slack: "Slack",
  linear: "Linear",
  google: "Google",
  composio: "Apps",
  telegram: "Telegram",
  lark: "Lark",
  pr: "GitHub PRs",
};

export function botConnectorDisplayName(connector: string): string {
  const trimmed = connector.trim();
  if (trimmed.length === 0) return connector;
  return BOT_CONNECTOR_NAMES[trimmed.toLowerCase()] ?? trimmed;
}

export interface BotTemplatePreviewDetails {
  readonly firstChat: string | null;
  readonly skills: ReadonlyArray<string>;
  readonly integrations: ReadonlyArray<string>;
  readonly schedules: ReadonlyArray<BotTemplateSchedulePreview>;
  readonly scheduleFallbackCount: number;
  readonly needsSetup: string | null;
}

export function botTemplatePreview(
  template: BotTemplateSummaryWithPreview,
): BotTemplatePreviewDetails {
  const schedules = Array.isArray(template.schedules)
    ? template.schedules.filter(
        (entry) =>
          typeof entry.when === "string" &&
          typeof entry.what === "string" &&
          (entry.when.trim().length > 0 || entry.what.trim().length > 0),
      )
    : [];
  const firstChat = trimmedOrNull(template.firstChat);
  const needsSetup = trimmedOrNull(template.needsSetup);
  return {
    firstChat,
    skills: template.skills.map((skill) => skill.trim()).filter((skill) => skill.length > 0),
    integrations: template.connectors
      .map((connector) => botConnectorDisplayName(connector))
      .filter((connector) => connector.length > 0),
    schedules,
    scheduleFallbackCount:
      schedules.length === 0 && template.scheduleCount > 0 ? template.scheduleCount : 0,
    needsSetup,
  };
}

export const BOT_PR_WATCH_EVENT_IDS = ["pr.changed", "pr.approved", "ci.failed"] as const;
export type BotPrWatchEventId = (typeof BOT_PR_WATCH_EVENT_IDS)[number];

export function isBotPrWatchAutomation(automation: {
  readonly schedule?: string | null;
  readonly eventSource?: string | null;
}): boolean {
  const source = automation.eventSource?.trim().toLowerCase() ?? "";
  const schedule = automation.schedule?.trim().toLowerCase() ?? "";
  return source === "github" || schedule === "event:github";
}

export interface BotPrWatchDraft {
  readonly title: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly timeZone: string;
  readonly status: "active";
}

/** Mirrors web's GitHub PR Watch: a plain automation listening on `event:github`. */
export function buildBotPrWatchDraft(input: {
  readonly repo: string;
  readonly branch?: string | null;
  readonly event?: string | null;
}): BotFormValidation<BotPrWatchDraft> {
  const repository = input.repo.trim();
  if (repository.length === 0) {
    return { ok: false, message: mSource(msg("Enter a repository, such as owner/repo.")) };
  }
  const branch = trimmedOrNull(input.branch);
  const event = trimmedOrNull(input.event) ?? "pr.changed";
  const prefix = branch === null ? "" : ` on ${branch}`;
  return {
    ok: true,
    value: {
      title: mSource(msg`PR watch: ${{ repository }}`),
      prompt: mSource(
        msg`Watch ${{ repository }}${{ prefix }} for ${{ event }} and report when something needs attention.`,
      ),
      schedule: "event:github",
      timeZone: defaultAutomationTimeZone(),
      status: "active",
    },
  };
}

export interface BotTemplatePrefillSource {
  readonly name: string;
  readonly mascot: string;
  readonly line: string;
}

export interface BotTemplateTouchedFields {
  readonly name: boolean;
  readonly mascot: boolean;
  readonly purpose: boolean;
}

export interface BotTemplatePrefill {
  readonly name?: string;
  readonly mascot?: string | null;
  readonly purpose?: string;
}

const BOT_TEMPLATE_CATEGORY_SET: ReadonlySet<string> = new Set(
  BOT_TEMPLATE_CATEGORIES.filter((category) => category !== "all"),
);

function customTemplateSkillNames(template: unknown): string[] {
  if (!isRecord(template) || !Array.isArray(template.skills)) return [];
  const names: string[] = [];
  for (const entry of template.skills) {
    if (typeof entry === "string") {
      const name = entry.trim();
      if (name.length > 0) names.push(name);
      continue;
    }
    if (isRecord(entry) && typeof entry.name === "string") {
      const name = entry.name.trim();
      if (name.length > 0) names.push(name);
    }
  }
  return names;
}

function customTemplateScheduleCount(template: unknown): number {
  if (!isRecord(template) || !Array.isArray(template.schedules)) return 0;
  return template.schedules.length;
}

/** Projects a persisted personal template onto the create screen's template list shape. */
export function botCustomTemplateSummary(view: BotCustomTemplateView): BotTemplateSummary {
  const category = view.category?.trim() ?? "";
  const categoryValue: BotTemplateCategory = BOT_TEMPLATE_CATEGORY_SET.has(category)
    ? (category as BotTemplateCategory)
    : "personal";
  const rawTemplate = isRecord(view.template) ? view.template : {};
  const rawSchedules = Array.isArray(rawTemplate.schedules) ? rawTemplate.schedules : [];
  const schedules = rawSchedules.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const when = typeof entry.when === "string" ? entry.when.trim() : "";
    const what = typeof entry.what === "string" ? entry.what.trim() : "";
    return when.length === 0 && what.length === 0 ? [] : [{ when, what }];
  });
  const rawSoul = typeof rawTemplate.soul === "string" ? rawTemplate.soul.trim() : "";
  return {
    id: view.templateId,
    category: categoryValue,
    name: view.name,
    line: view.description?.trim() ?? "",
    mascot: view.mascot?.trim() || "ceramic:cube:ivory",
    skills: customTemplateSkillNames(view.template),
    connectors: [],
    scheduleCount: customTemplateScheduleCount(view.template),
    ...(rawSoul.length === 0 ? {} : { firstChat: rawSoul }),
    ...(schedules.length === 0 ? {} : { schedules }),
  };
}

export interface BotCustomTemplateSaveDraftInput {
  readonly templateId?: string | null | undefined;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly template?: unknown;
}

export interface BotCustomTemplateSavePayload {
  readonly templateId?: string;
  readonly name: string;
  readonly description?: string | null;
  readonly category?: string | null;
  readonly mascot?: string | null;
  readonly template: unknown;
}

export function buildBotCustomTemplateSavePayload(
  input: BotCustomTemplateSaveDraftInput,
): BotFormValidation<BotCustomTemplateSavePayload> {
  const name = input.name.trim();
  if (name.length === 0) return { ok: false, message: mSource(BOT_TEMPLATE_NAME_REQUIRED) };
  const templateId = trimmedOrNull(input.templateId);
  const description =
    input.description === undefined ? undefined : trimmedOrNull(input.description);
  const category = input.category === undefined ? undefined : trimmedOrNull(input.category);
  const mascot = input.mascot === undefined ? undefined : trimmedOrNull(input.mascot);
  return {
    ok: true,
    value: {
      ...(templateId === null ? {} : { templateId }),
      name,
      ...(description === undefined ? {} : { description }),
      ...(category === undefined ? {} : { category }),
      ...(mascot === undefined ? {} : { mascot }),
      template: input.template ?? {},
    },
  };
}

export interface BotPersonalTemplateDraftInput {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly soul?: string | null | undefined;
  readonly memory?: string | null | undefined;
}

/** A personal template carries portable text only; chats, credentials and machine config stay out. */
export function buildBotPersonalTemplateSavePayload(
  input: BotPersonalTemplateDraftInput,
): BotFormValidation<BotCustomTemplateSavePayload> {
  const soul = trimmedOrNull(input.soul);
  const memory = trimmedOrNull(input.memory);
  return buildBotCustomTemplateSavePayload({
    name: input.name,
    description: input.description,
    category: input.category ?? "personal",
    mascot: input.mascot,
    template: {
      ...(soul === null ? {} : { soul }),
      ...(memory === null ? {} : { memory }),
      skills: [],
      schedules: [],
    },
  });
}

/** Template defaults only fill fields the owner has not edited by hand. */
export function botTemplatePrefill(
  template: BotTemplatePrefillSource | null,
  touched: BotTemplateTouchedFields,
): BotTemplatePrefill {
  const prefill: { name?: string; mascot?: string | null; purpose?: string } = {};
  if (!touched.name) prefill.name = template?.name ?? "";
  if (!touched.mascot) prefill.mascot = template === null ? null : template.mascot;
  if (!touched.purpose) prefill.purpose = template?.line ?? "";
  return prefill;
}

/** A new bot needs a name or a template; a blank, nameless draft cannot be created. */
export function botCreateDisabled(input: {
  readonly name: string;
  readonly templateId: string | null;
  readonly creating: boolean;
  readonly templatesDisabled: boolean;
}): boolean {
  if (input.creating || input.templatesDisabled) return true;
  const hasName = input.name.trim().length > 0;
  const hasTemplate = input.templateId !== null && input.templateId.trim().length > 0;
  return !hasName && !hasTemplate;
}

/** Apply import only runs for the exact plan the owner previewed. */
export function botImportApplyReady(
  plan: { readonly sourceDir: string } | null,
  sourceDir: string,
): boolean {
  return plan !== null && plan.sourceDir === sourceDir.trim();
}

export const BOT_PREFLIGHT_REQUIREMENTS = [
  "connectivity",
  "model",
  "repo_mapping",
  "auth",
] as const;

/**
 * A failed report carries no per-check verdict: the wire collapses connectivity, model, repo
 * mapping, tool and auth failures into `ok: false`, so name that requirement set instead of
 * inventing a reason. Required tools are the one failure it can name outright.
 */
export function botPreflightFailureReasons(report: BotPreflightReportLike): string[] {
  if (report.ok) return [];
  const missingTools = report.requiredTools.map((tool) => `tool:${tool}`);
  return missingTools.length > 0 ? missingTools : [...BOT_PREFLIGHT_REQUIREMENTS];
}

/**
 * A preflight is only valid for the bot, machine and verdict it recorded. Passing the bot being
 * gated keeps a pass for bot A from unlocking a switch of bot B on the same machine.
 */
export function botSwitchPreflightSatisfied(
  gate: BotSwitchGateState,
  targetEnvironmentId: string,
  currentBotId?: string | null | undefined,
): boolean {
  const target = targetEnvironmentId.trim();
  if (target.length === 0 || gate.preflight === null) return false;
  if (gate.preflight.targetEnvironmentId !== target || !gate.preflight.report.ok) return false;
  const botId = trimmedOrNull(currentBotId);
  return botId === null || gate.preflight.report.botId.trim() === botId;
}

/** A fresh target drops the old verdict, so a stale pass cannot carry over to it. */
export function botSwitchGateAfterPreflight(
  gate: BotSwitchGateState,
  targetEnvironmentId: string,
  report: BotPreflightReportLike,
): BotSwitchGateState {
  const target = targetEnvironmentId.trim();
  const sameTarget = target.length > 0 && gate.preflight?.targetEnvironmentId === target;
  return {
    preflight: target.length === 0 ? null : { targetEnvironmentId: target, report },
    switch: sameTarget ? gate.switch : null,
  };
}

export interface BotSwitchInitiateInput {
  readonly targetEnvironmentId: string;
  readonly expectedEpoch?: number | null | undefined;
}

/**
 * The initiate gate: a passing preflight for this exact target, plus an epoch still matching the
 * one the owner saw. The server re-checks both; this only keeps an impossible tap off the wire.
 */
export function botSwitchInitiateBlockedReason(
  gate: BotSwitchGateState,
  input: BotSwitchInitiateInput,
  activeEpoch: number | null,
  currentBotId?: string | null | undefined,
): string | null {
  const target = input.targetEnvironmentId.trim();
  if (target.length === 0) return mSource(BOT_SWITCH_TARGET_REQUIRED);
  if (!botSwitchPreflightSatisfied(gate, target, currentBotId)) {
    return mSource(BOT_SWITCH_PREFLIGHT_REQUIRED);
  }
  const expectedEpoch = input.expectedEpoch;
  if (
    typeof expectedEpoch === "number" &&
    Number.isInteger(expectedEpoch) &&
    activeEpoch !== null &&
    expectedEpoch !== activeEpoch
  ) {
    return mSource(BOT_SWITCH_EPOCH_CHANGED);
  }
  return null;
}

export function botSwitchGateAfterSwitch(
  gate: BotSwitchGateState,
  next: BotCoordinatorSwitchLike,
): BotSwitchGateState {
  return { preflight: gate.preflight, switch: next };
}

/** Only an initiated switch can be committed; a committed or failed one cannot. */
export function botSwitchCommitReady(gate: BotSwitchGateState): boolean {
  return gate.switch !== null && gate.switch.status === "initiated";
}

export interface BotCoordinatorStateFields {
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly status: "active" | "paused_switching" | "recovering";
  readonly pendingSwitchId: string | null;
}

/**
 * The coordinator header fields a switch record implies. A committed switch moves the machine but
 * stays `recovering` until the target reconfirms delivery; an initiated one parks the coordinator
 * until commit; a ready one hands delivery to the target; a failed one frees it again.
 */
export function botCoordinatorStateFromSwitch(
  current: {
    readonly activeEpoch: number;
    /** Present when the caller holds the whole header, which an old switch must not regress. */
    readonly status?: BotCoordinatorStateFields["status"] | undefined;
    readonly pendingSwitchId?: string | null | undefined;
  },
  next: BotCoordinatorSwitchLike,
): BotCoordinatorStateFields | null {
  switch (next.status) {
    case "committed":
      return {
        activeMachineId: next.toMachineId,
        activeEpoch: next.newEpoch ?? current.activeEpoch,
        status: "recovering",
        pendingSwitchId: next.switchId,
      };
    case "ready":
      return {
        activeMachineId: next.toMachineId,
        activeEpoch: next.newEpoch ?? current.activeEpoch,
        status: "active",
        pendingSwitchId: null,
      };
    case "initiated":
      return {
        activeMachineId: next.fromMachineId,
        activeEpoch: current.activeEpoch,
        status: "paused_switching",
        pendingSwitchId: next.switchId,
      };
    case "failed": {
      // A failure only frees the coordinator it parked; a stale record must not drag the machine
      // back to `fromMachineId` after a newer switch already moved it.
      const concernsParkedSwitch =
        current.status === undefined ||
        (current.status === "paused_switching" &&
          (current.pendingSwitchId ?? next.switchId) === next.switchId);
      if (!concernsParkedSwitch) return null;
      return {
        activeMachineId: next.fromMachineId,
        activeEpoch: current.activeEpoch,
        status: "active",
        pendingSwitchId: null,
      };
    }
  }
}

export interface BotSwitchPreflightDraftInput {
  readonly botId: string;
  readonly targetEnvironmentId: string;
}

export interface BotSwitchPreflightPayload {
  readonly botId: BotId;
  readonly targetEnvironmentId: EnvironmentId;
}

export function buildBotSwitchPreflightPayload(
  input: BotSwitchPreflightDraftInput,
): BotFormValidation<BotSwitchPreflightPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const targetEnvironmentId = input.targetEnvironmentId.trim();
  if (targetEnvironmentId.length === 0) {
    return { ok: false, message: mSource(BOT_SWITCH_TARGET_REQUIRED) };
  }
  return {
    ok: true,
    value: {
      botId: BotId.make(botId),
      targetEnvironmentId: EnvironmentId.make(targetEnvironmentId),
    },
  };
}

export interface BotSwitchInitiatePayload {
  readonly botId: BotId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly reason?: string;
}

export function buildBotSwitchInitiatePayload(
  input: BotSwitchPreflightDraftInput & { readonly reason?: string | null | undefined },
): BotFormValidation<BotSwitchInitiatePayload> {
  const preflight = buildBotSwitchPreflightPayload(input);
  if (!preflight.ok) return preflight;
  const reason = trimmedOrNull(input.reason);
  return {
    ok: true,
    value: { ...preflight.value, ...(reason === null ? {} : { reason }) },
  };
}

export interface BotSwitchCommitPayload {
  readonly switchId: string;
}

export function buildBotSwitchCommitPayload(input: {
  readonly switchId: string;
}): BotFormValidation<BotSwitchCommitPayload> {
  const switchId = input.switchId.trim();
  if (switchId.length === 0) return { ok: false, message: mSource(BOT_SWITCH_ID_REQUIRED) };
  return { ok: true, value: { switchId } };
}

function positiveIntOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

export interface BotSwitchMoveDraftInput {
  readonly botId: string;
  readonly targetEnvironmentId: string;
  /** Minted once per intent so a retried move replays its stored result instead of moving again. */
  readonly clientRequestId?: string | null | undefined;
  readonly expectedEpoch?: number | null | undefined;
  readonly sourceOffline?: boolean | null | undefined;
}

export interface BotSwitchMovePayload {
  readonly botId: BotId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly clientRequestId: string;
  readonly expectedEpoch?: number;
  readonly sourceOffline?: boolean;
}

/** `bots.switch.move`: one request that materializes and verifies the bot on the target. */
export function buildBotSwitchMovePayload(
  input: BotSwitchMoveDraftInput,
): BotFormValidation<BotSwitchMovePayload> {
  const target = buildBotSwitchPreflightPayload(input);
  if (!target.ok) return target;
  const expectedEpoch = positiveIntOrNull(input.expectedEpoch);
  const sourceOffline = input.sourceOffline === true;
  const clientRequestId =
    trimmedOrNull(input.clientRequestId) ??
    botRequestId("bot-switch-move", [
      String(target.value.botId),
      String(target.value.targetEnvironmentId),
      expectedEpoch === null ? null : String(expectedEpoch),
      String(sourceOffline),
    ]);
  return {
    ok: true,
    value: {
      ...target.value,
      clientRequestId,
      ...(expectedEpoch === null ? {} : { expectedEpoch }),
      ...(sourceOffline ? { sourceOffline } : {}),
    },
  };
}

export interface BotSwitchCancelPayload {
  readonly botId: BotId;
  readonly switchId: string;
}

/** `bots.switch.cancel`: frees a coordinator parked on a switch that will not commit. */
export function buildBotSwitchCancelPayload(input: {
  readonly botId: string;
  readonly switchId: string;
}): BotFormValidation<BotSwitchCancelPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const switchId = input.switchId.trim();
  if (switchId.length === 0) return { ok: false, message: mSource(BOT_SWITCH_ID_REQUIRED) };
  return { ok: true, value: { botId: BotId.make(botId), switchId } };
}

export interface BotSwitchReconfirmPayload {
  readonly botId: BotId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly expectedEpoch?: number;
}

/** `bots.switch.reconfirm`: the target machine proves it holds the bot before delivery resumes. */
export function buildBotSwitchReconfirmPayload(
  input: BotSwitchPreflightDraftInput & { readonly expectedEpoch?: number | null | undefined },
): BotFormValidation<BotSwitchReconfirmPayload> {
  const target = buildBotSwitchPreflightPayload(input);
  if (!target.ok) return target;
  const expectedEpoch = positiveIntOrNull(input.expectedEpoch);
  return {
    ok: true,
    value: { ...target.value, ...(expectedEpoch === null ? {} : { expectedEpoch }) },
  };
}

export interface BotBackupManifestLike {
  readonly format: "t3-bot-backup";
  readonly manifestVersion: number;
  readonly createdAt: string;
  readonly db: {
    readonly path: string;
    readonly sha256: string;
    readonly bytes: number;
    readonly schemaVersion: number;
  };
  readonly blobs: ReadonlyArray<{ readonly sha256: string; readonly bytes: number }>;
  readonly manifestDigest: string;
}

export interface BotBackupSummary {
  readonly manifestDigest: string;
  readonly manifestVersion: number;
  readonly schemaVersion: number;
  readonly blobCount: number;
  readonly totalBytes: number;
  readonly createdAt: string;
}

export function botBackupSummary(manifest: BotBackupManifestLike): BotBackupSummary {
  const blobBytes = manifest.blobs.reduce((total, blob) => total + blob.bytes, 0);
  return {
    manifestDigest: manifest.manifestDigest,
    manifestVersion: manifest.manifestVersion,
    schemaVersion: manifest.db.schemaVersion,
    blobCount: manifest.blobs.length,
    totalBytes: manifest.db.bytes + blobBytes,
    createdAt: manifest.createdAt,
  };
}

export interface BotBackupVerificationLike {
  readonly backupDir: string;
  readonly manifest: BotBackupManifestLike;
  readonly dbPath: string;
}

export interface BotBackupVerificationSummary extends BotBackupSummary {
  readonly backupDir: string;
  readonly dbPath: string;
  /** The verification only returns after every digest and byte count matched. */
  readonly verified: true;
}

export function botBackupVerificationSummary(
  verification: BotBackupVerificationLike,
): BotBackupVerificationSummary {
  return {
    ...botBackupSummary(verification.manifest),
    backupDir: verification.backupDir,
    dbPath: verification.dbPath,
    verified: true,
  };
}

export interface BotImportPlanLike {
  readonly sourceDir: string;
  readonly scannedAt: string;
  readonly items: ReadonlyArray<{ readonly id: string; readonly kind: string }>;
  readonly excluded: ReadonlyArray<{ readonly path: string; readonly category: string }>;
  readonly warnings: ReadonlyArray<string>;
}

export interface BotImportPlanSummary {
  readonly sourceDir: string;
  readonly scannedAt: string;
  readonly itemCount: number;
  readonly scheduleCount: number;
  readonly fileCount: number;
  readonly excludedCount: number;
  readonly warningCount: number;
  readonly kinds: string[];
}

const BOT_IMPORT_FILE_KINDS = ["soul", "memory", "memory_topic", "skill"] as const;

export function botImportPlanSummary(plan: BotImportPlanLike): BotImportPlanSummary {
  const scheduleCount = plan.items.filter((item) => item.kind === "schedule").length;
  const kinds = Array.from(new Set(plan.items.map((item) => item.kind)));
  return {
    sourceDir: plan.sourceDir,
    scannedAt: plan.scannedAt,
    itemCount: plan.items.length,
    scheduleCount,
    fileCount: plan.items.filter((item) =>
      BOT_IMPORT_FILE_KINDS.includes(item.kind as (typeof BOT_IMPORT_FILE_KINDS)[number]),
    ).length,
    excludedCount: plan.excluded.length,
    warningCount: plan.warnings.length,
    kinds,
  };
}

export interface BotImportApplyResultLike {
  readonly botId: string;
  readonly applied: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly status: string;
  }>;
  readonly skipped: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly reason: string;
  }>;
  readonly warnings: ReadonlyArray<string>;
}

export interface BotImportApplySummary {
  readonly botId: string;
  readonly appliedCount: number;
  readonly updatedCount: number;
  readonly skippedCount: number;
  readonly warningCount: number;
}

export function botImportApplySummary(result: BotImportApplyResultLike): BotImportApplySummary {
  return {
    botId: result.botId,
    appliedCount: result.applied.filter((item) => item.status === "imported").length,
    updatedCount: result.applied.filter((item) => item.status === "updated").length,
    skippedCount: result.skipped.length,
    warningCount: result.warnings.length,
  };
}

export function buildBotBackupCreatePayload(input: {
  readonly outputDir: string;
}): BotFormValidation<{ readonly outputDir: string }> {
  const outputDir = input.outputDir.trim();
  if (outputDir.length === 0) return { ok: false, message: mSource(BOT_BACKUP_DIR_REQUIRED) };
  return { ok: true, value: { outputDir } };
}

export function buildBotBackupVerifyPayload(input: {
  readonly backupDir: string;
}): BotFormValidation<{ readonly backupDir: string }> {
  const backupDir = input.backupDir.trim();
  if (backupDir.length === 0) return { ok: false, message: mSource(BOT_BACKUP_DIR_REQUIRED) };
  return { ok: true, value: { backupDir } };
}

export function buildBotImportPlanPayload(input: {
  readonly sourceDir: string;
}): BotFormValidation<{ readonly sourceDir: string }> {
  const sourceDir = input.sourceDir.trim();
  if (sourceDir.length === 0) return { ok: false, message: mSource(BOT_IMPORT_DIR_REQUIRED) };
  return { ok: true, value: { sourceDir } };
}

export interface BotImportApplyPayload {
  readonly sourceDir: string;
  readonly botId?: BotId;
  readonly dryRun?: boolean;
  readonly selectedIds?: string[];
}

export function buildBotImportApplyPayload(input: {
  readonly sourceDir: string;
  readonly botId?: string | null | undefined;
  readonly dryRun?: boolean | undefined;
  readonly selectedIds?: ReadonlyArray<string> | null | undefined;
}): BotFormValidation<BotImportApplyPayload> {
  const plan = buildBotImportPlanPayload(input);
  if (!plan.ok) return plan;
  const botId = trimmedOrNull(input.botId);
  const selectedIds =
    input.selectedIds === undefined || input.selectedIds === null
      ? undefined
      : Array.from(new Set(input.selectedIds.map((id) => id.trim()).filter((id) => id.length > 0)));
  return {
    ok: true,
    value: {
      ...plan.value,
      ...(botId === null ? {} : { botId: BotId.make(botId) }),
      ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
      ...(selectedIds === undefined ? {} : { selectedIds }),
    },
  };
}

export const BOT_SCHEDULE_PRESET_KINDS = [
  "daily",
  "weekdays",
  "weekly",
  "hourly",
  "event",
  "custom",
] as const;
export type BotSchedulePresetKind = (typeof BOT_SCHEDULE_PRESET_KINDS)[number] | "once";

/** Proactive pickers only create recurring schedules; events and one-shots are not offered. */
export const BOT_RECURRING_SCHEDULE_PRESET_KINDS = [
  "daily",
  "weekdays",
  "weekly",
  "hourly",
  "custom",
] as const satisfies ReadonlyArray<BotSchedulePresetKind>;

/** Editable visual schedule state; numeric fields stay as text while the owner is typing. */
export interface BotScheduleDraft {
  readonly kind: BotSchedulePresetKind;
  readonly hour: string;
  readonly minute: string;
  readonly days: readonly number[];
  readonly everyHours: string;
  readonly eventSource: string;
  readonly onceAt: string;
  readonly custom: string;
}

function paddedScheduleNumber(value: number): string {
  return String(value).padStart(2, "0");
}

/** Normalizes a typed hour or minute field to two digits, matching `09:00`. */
export function formatBotScheduleTimeField(value: string): string {
  const trimmed = value.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return value;
  return trimmed.padStart(2, "0");
}

export function defaultBotScheduleDraft(): BotScheduleDraft {
  return {
    kind: "daily",
    hour: "09",
    minute: "00",
    days: [1],
    everyHours: "6",
    eventSource: "pr.changed",
    onceAt: "",
    custom: "",
  };
}

export function botScheduleDraftFromSchedule(
  schedule: string | null | undefined,
  kind?: string | null,
): BotScheduleDraft {
  const trimmed = schedule?.trim() ?? "";
  if (trimmed.length === 0) return defaultBotScheduleDraft();
  const preset = parseScheduleToPreset(trimmed, kind);
  const base = defaultBotScheduleDraft();
  switch (preset.kind) {
    case "daily":
      return {
        ...base,
        kind: "daily",
        hour: paddedScheduleNumber(preset.hour),
        minute: paddedScheduleNumber(preset.minute),
      };
    case "weekdays":
      return {
        ...base,
        kind: "weekdays",
        hour: paddedScheduleNumber(preset.hour),
        minute: paddedScheduleNumber(preset.minute),
      };
    case "weekly":
      return {
        ...base,
        kind: "weekly",
        hour: paddedScheduleNumber(preset.hour),
        minute: paddedScheduleNumber(preset.minute),
        days: [...preset.days],
      };
    case "hourly":
      return { ...base, kind: "hourly", everyHours: String(preset.everyHours) };
    case "event":
      return { ...base, kind: "event", eventSource: preset.eventSource };
    case "once":
      return { ...base, kind: "once", onceAt: preset.runAtIso };
    case "custom":
      return { ...base, kind: "custom", custom: preset.expression };
  }
}

function isRecurringScheduleDraft(draft: BotScheduleDraft): boolean {
  return (
    draft.kind === "daily" ||
    draft.kind === "weekdays" ||
    draft.kind === "weekly" ||
    draft.kind === "hourly" ||
    draft.kind === "custom"
  );
}

/** Proactive pickers only edit recurring recipes; an old event/once record falls back to daily. */
export function botRecurringScheduleDraftFromSchedule(
  schedule: string | null | undefined,
): BotScheduleDraft {
  const draft = botScheduleDraftFromSchedule(schedule);
  return isRecurringScheduleDraft(draft) ? draft : defaultBotScheduleDraft();
}

export function botScheduleDraftFromAutomation(automation: {
  readonly schedule: string | null;
  readonly eventSource?: string | null | undefined;
  readonly onceAt?: string | null | undefined;
}): BotScheduleDraft {
  const schedule = trimmedOrNull(automation.schedule);
  if (schedule !== null) return botScheduleDraftFromSchedule(schedule);
  const eventSource = trimmedOrNull(automation.eventSource);
  if (eventSource !== null) {
    return { ...defaultBotScheduleDraft(), kind: "event", eventSource };
  }
  const onceAt = trimmedOrNull(automation.onceAt);
  if (onceAt !== null) {
    return { ...defaultBotScheduleDraft(), kind: "once", onceAt };
  }
  return defaultBotScheduleDraft();
}

function parseScheduleField(value: string, min: number, max: number): number | null {
  const trimmed = value.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

export function botScheduleDraftToExpression(draft: BotScheduleDraft): BotFormValidation<string> {
  switch (draft.kind) {
    case "daily":
    case "weekdays": {
      const hour = parseScheduleField(draft.hour, 0, 23);
      const minute = parseScheduleField(draft.minute, 0, 59);
      if (hour === null || minute === null) {
        return { ok: false, message: mSource(BOT_SCHEDULE_TIME_INVALID) };
      }
      try {
        return {
          ok: true,
          value: schedulePresetToCron({ kind: draft.kind, hour, minute }),
        };
      } catch {
        return { ok: false, message: mSource(BOT_SCHEDULE_TIME_INVALID) };
      }
    }
    case "weekly": {
      if (draft.days.length === 0) {
        return { ok: false, message: mSource(BOT_SCHEDULE_DAYS_REQUIRED) };
      }
      const hour = parseScheduleField(draft.hour, 0, 23);
      const minute = parseScheduleField(draft.minute, 0, 59);
      if (hour === null || minute === null) {
        return { ok: false, message: mSource(BOT_SCHEDULE_TIME_INVALID) };
      }
      try {
        return {
          ok: true,
          value: schedulePresetToCron({
            kind: "weekly",
            days: [...draft.days],
            hour,
            minute,
          }),
        };
      } catch {
        return { ok: false, message: mSource(BOT_SCHEDULE_DAYS_REQUIRED) };
      }
    }
    case "hourly": {
      const everyHours = parseScheduleField(draft.everyHours, 1, 23);
      if (everyHours === null) {
        return { ok: false, message: mSource(BOT_SCHEDULE_HOURS_INVALID) };
      }
      try {
        return { ok: true, value: schedulePresetToCron({ kind: "hourly", everyHours }) };
      } catch {
        return { ok: false, message: mSource(BOT_SCHEDULE_HOURS_INVALID) };
      }
    }
    case "event": {
      const eventSource = draft.eventSource.trim();
      if (eventSource.length === 0) {
        return { ok: false, message: mSource(BOT_SCHEDULE_EVENT_REQUIRED) };
      }
      try {
        return { ok: true, value: schedulePresetToCron({ kind: "event", eventSource }) };
      } catch {
        return { ok: false, message: mSource(BOT_SCHEDULE_EVENT_REQUIRED) };
      }
    }
    case "custom": {
      const expression = draft.custom.trim();
      if (expression.length === 0) {
        return { ok: false, message: mSource(BOT_SCHEDULE_CUSTOM_REQUIRED) };
      }
      return { ok: true, value: expression };
    }
    case "once": {
      const onceAt = draft.onceAt.trim();
      if (onceAt.length === 0) {
        return { ok: false, message: mSource(BOT_SCHEDULE_ONCE_REQUIRED) };
      }
      const parsed = parseScheduleToPreset(`once:${onceAt}`);
      if (parsed.kind !== "once") {
        return { ok: false, message: mSource(BOT_SCHEDULE_ONCE_INVALID) };
      }
      return { ok: true, value: `once:${parsed.runAtIso}` };
    }
  }
}

export function botScheduleDraftDirty(draft: BotScheduleDraft, savedSchedule: string): boolean {
  const expression = botScheduleDraftToExpression(draft);
  return !expression.ok || expression.value.trim() !== savedSchedule.trim();
}

/** Human preview of the current visual draft, or null while the draft is incomplete. */
export function botScheduleDraftPreview(
  draft: BotScheduleDraft,
  timeZone?: string,
  options?: { readonly resolve?: M | undefined; readonly locale?: string | undefined },
): string | null {
  const expression = botScheduleDraftToExpression(draft);
  if (!expression.ok) return null;
  return humanizeBotScheduleLocalized(expression.value, timeZone, {
    ...(options?.resolve === undefined ? {} : { resolve: options.resolve }),
    ...(options?.locale === undefined ? {} : { locale: options.locale }),
  });
}

export interface BotProactiveLookAroundDraft {
  readonly enabled: boolean;
  readonly schedule: string;
  readonly focus: string;
}

export interface BotProactiveTidyUpDraft {
  readonly enabled: boolean;
  readonly schedule: string;
}

export interface BotProactiveSavePayload {
  readonly botId: BotId;
  readonly lookAround?: BotProactiveLookAroundDraft | undefined;
  readonly tidyUp?: BotProactiveTidyUpDraft | undefined;
}

export function buildBotProactiveSavePayload(input: {
  readonly botId: string;
  readonly lookAround?: BotProactiveLookAroundDraft | undefined;
  readonly tidyUp?: BotProactiveTidyUpDraft | undefined;
}): BotFormValidation<BotProactiveSavePayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  let lookAround: BotProactiveLookAroundDraft | undefined;
  if (input.lookAround !== undefined) {
    const schedule = input.lookAround.schedule.trim();
    if (schedule.length === 0) {
      return { ok: false, message: mSource(BOT_PROACTIVE_SCHEDULE_REQUIRED) };
    }
    lookAround = {
      enabled: input.lookAround.enabled,
      schedule,
      focus: input.lookAround.focus.trim(),
    };
  }
  let tidyUp: BotProactiveTidyUpDraft | undefined;
  if (input.tidyUp !== undefined) {
    const schedule = input.tidyUp.schedule.trim();
    if (schedule.length === 0) {
      return { ok: false, message: mSource(BOT_PROACTIVE_SCHEDULE_REQUIRED) };
    }
    tidyUp = { enabled: input.tidyUp.enabled, schedule };
  }
  return {
    ok: true,
    value: {
      botId: BotId.make(botId),
      ...(lookAround === undefined ? {} : { lookAround }),
      ...(tidyUp === undefined ? {} : { tidyUp }),
    },
  };
}

export interface BotProactiveRunLike {
  readonly trigger?: string | undefined;
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

/** The tidy-up run records the memory revision it wrote, which is what undo restores. */
export function tidyRevisionIdFromRun(run: BotProactiveRunLike | null | undefined): number | null {
  if (run === null || run === undefined) return null;
  const context = run.context;
  if (context === null || context === undefined) return null;
  if (run.trigger !== "tidy-up" && context.kind !== "tidy-up") return null;
  if (context.changed === false || context.unchanged === true) return null;
  const revision = context.revision;
  return typeof revision === "number" && Number.isInteger(revision) && revision > 0
    ? revision
    : null;
}

export interface BotTidyUpUndoPayload {
  readonly botId: BotId;
  readonly revisionId: number;
}

export function buildBotTidyUpUndoPayload(input: {
  readonly botId: string;
  readonly revisionId: number | null | undefined;
}): BotFormValidation<BotTidyUpUndoPayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const revisionId = input.revisionId;
  if (typeof revisionId !== "number" || !Number.isInteger(revisionId) || revisionId <= 0) {
    return { ok: false, message: mSource(BOT_TIDY_REVISION_REQUIRED) };
  }
  return { ok: true, value: { botId: BotId.make(botId), revisionId } };
}

export interface BotSuggestionLike {
  readonly suggestionId: string;
  readonly status: "open" | "accepted" | "dismissed";
}

export function openBotSuggestions<T extends BotSuggestionLike>(
  suggestions: ReadonlyArray<T>,
): T[] {
  return suggestions.filter((suggestion) => suggestion.status === "open");
}

export function removeBotSuggestion<T extends { readonly suggestionId: string }>(
  suggestions: ReadonlyArray<T>,
  suggestionId: string,
): T[] {
  return suggestions.filter((suggestion) => suggestion.suggestionId !== suggestionId);
}

export interface BotFolderLike {
  readonly folderId: string;
  readonly name: string;
  readonly position: number;
  readonly collapsed?: boolean | undefined;
}

export function sortBotFolders<T extends BotFolderLike>(folders: ReadonlyArray<T>): T[] {
  return folders
    .map((folder, index) => ({ folder, index }))
    .sort((left, right) => left.folder.position - right.folder.position || left.index - right.index)
    .map(({ folder }) => folder);
}

export function upsertBotFolder<T extends { readonly folderId: string }>(
  folders: ReadonlyArray<T>,
  next: T,
): T[] {
  const index = folders.findIndex((folder) => folder.folderId === next.folderId);
  if (index === -1) return [...folders, next];
  return folders.map((folder, folderIndex) => (folderIndex === index ? next : folder));
}

/** Pinned bots first, then explicit position, then list order. */
export function sortMobileBots(bots: ReadonlyArray<BotSummary>): BotSummary[] {
  return sortBotsForHeader(bots, null);
}

export function filterMobileBotsByFolder(
  bots: ReadonlyArray<BotSummary>,
  folderId: string | null,
): BotSummary[] {
  if (folderId === null) return [...bots];
  return bots.filter((bot) => (bot.folderId ?? null) === folderId);
}

export function mobileBotsForFolderView(
  bots: ReadonlyArray<BotSummary>,
  folders: ReadonlyArray<BotFolderLike>,
  selectedFolderId: string | null,
): BotSummary[] {
  const sorted = sortMobileBots(bots);
  const validSelection =
    selectedFolderId !== null && folders.some((folder) => folder.folderId === selectedFolderId)
      ? selectedFolderId
      : null;
  return filterMobileBotsByFolder(sorted, validSelection);
}

export interface BotFolderUpsertDraftInput {
  readonly folderId?: string | null | undefined;
  readonly name: string;
  readonly position?: number | null | undefined;
  readonly collapsed?: boolean | undefined;
}

export interface BotFolderUpsertPayload {
  readonly folderId?: BotFolderId | undefined;
  readonly name: string;
  readonly position?: number | undefined;
  readonly collapsed?: boolean | undefined;
}

export function buildBotFolderUpsertPayload(
  input: BotFolderUpsertDraftInput,
): BotFormValidation<BotFolderUpsertPayload> {
  const name = input.name.trim();
  if (name.length === 0) return { ok: false, message: mSource(BOT_FOLDER_NAME_REQUIRED) };
  const folderId = trimmedOrNull(input.folderId);
  const position =
    typeof input.position === "number" && Number.isInteger(input.position) && input.position >= 0
      ? input.position
      : null;
  return {
    ok: true,
    value: {
      name,
      ...(folderId === null ? {} : { folderId: BotFolderId.make(folderId) }),
      ...(position === null ? {} : { position }),
      ...(input.collapsed === undefined ? {} : { collapsed: input.collapsed }),
    },
  };
}

export interface BotFolderDeletePayload {
  readonly folderId: BotFolderId;
}

export function buildBotFolderDeletePayload(input: {
  readonly folderId: string;
}): BotFormValidation<BotFolderDeletePayload> {
  const folderId = input.folderId.trim();
  if (folderId.length === 0) return { ok: false, message: mSource(BOT_FOLDER_REQUIRED) };
  return { ok: true, value: { folderId: BotFolderId.make(folderId) } };
}

export interface BotProfileUpdateDraftInput {
  readonly botId: string;
  readonly name?: string | undefined;
  readonly status?: BotStatus | undefined;
  readonly mascot?: string | null | undefined;
  readonly position?: number | null | undefined;
  readonly pinned?: boolean | null | undefined;
  readonly folderId?: string | null | undefined;
}

export interface BotProfileUpdatePayload {
  readonly botId: BotId;
  readonly name?: string | undefined;
  readonly status?: BotStatus | undefined;
  readonly mascot?: string | null | undefined;
  readonly position?: number | null | undefined;
  readonly pinned?: boolean | null | undefined;
  readonly folderId?: BotFolderId | null | undefined;
}

export function buildBotProfileUpdatePayload(
  input: BotProfileUpdateDraftInput,
): BotFormValidation<BotProfileUpdatePayload> {
  const botId = input.botId.trim();
  if (botId.length === 0) return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  const name = input.name === undefined ? undefined : input.name.trim();
  if (name !== undefined && name.length === 0) {
    return { ok: false, message: mSource(BOT_NOT_SELECTED) };
  }
  let position: number | null | undefined;
  if (input.position !== undefined) {
    if (input.position === null) {
      position = null;
    } else if (Number.isInteger(input.position) && input.position >= 0) {
      position = input.position;
    } else {
      return { ok: false, message: mSource(BOT_FOLDER_POSITION_INVALID) };
    }
  }
  let folderId: BotFolderId | null | undefined;
  if (input.folderId !== undefined) {
    if (input.folderId === null) {
      folderId = null;
    } else {
      const trimmed = input.folderId.trim();
      if (trimmed.length === 0) {
        folderId = null;
      } else {
        folderId = BotFolderId.make(trimmed);
      }
    }
  }
  return {
    ok: true,
    value: {
      botId: BotId.make(botId),
      ...(name === undefined ? {} : { name }),
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.mascot === undefined ? {} : { mascot: input.mascot }),
      ...(position === undefined ? {} : { position }),
      ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
      ...(folderId === undefined ? {} : { folderId }),
    },
  };
}

export interface BotMascotWorkerActionCorrelation {
  readonly itemId: string | null;
  readonly delegationId: string | null;
  readonly dispatchRefId: string | null;
}

function botActionTraceTimeMs(action: BotActionTraceView): number {
  const raw = action.updatedAt ?? action.createdAt ?? "";
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Correlates worker action traces by workerId so observed worker rows carry the stable delegation
 * and dispatch ids their reports are attributed to.
 */
export function botMascotWorkerActionCorrelation(
  actions: ReadonlyArray<BotActionTraceView> | null | undefined,
): ReadonlyMap<string, BotMascotWorkerActionCorrelation> {
  const ordered = [...(actions ?? [])]
    .map((action, index) => ({ action, index, time: botActionTraceTimeMs(action) }))
    .sort((left, right) => left.time - right.time || left.index - right.index);
  const byWorker = new Map<string, BotMascotWorkerActionCorrelation>();
  for (const { action } of ordered) {
    const workerId = action.workerId?.trim() ?? "";
    if (workerId.length === 0) continue;
    const command = action.commandType.trim().toLowerCase();
    const isDispatch = command === "worker.dispatch" || command === "bot.worker.dispatch";
    const isReport = command === "worker.report" || command === "bot.worker.report";
    if (!isDispatch && !isReport) continue;
    const previous = byWorker.get(workerId);
    const delegationId = action.delegationId?.trim() || previous?.delegationId || null;
    const dispatchRefId = isDispatch
      ? action.actionId.trim() || previous?.dispatchRefId || null
      : (previous?.dispatchRefId ?? null);
    const itemId = action.itemId?.trim() || previous?.itemId || null;
    byWorker.set(workerId, { itemId, delegationId, dispatchRefId });
  }
  return byWorker;
}

export function latestConfirmedReportAction(
  actions: ReadonlyArray<BotActionTraceView>,
  workerId: string | null,
): BotActionTraceView | null {
  const id = workerId?.trim() ?? "";
  if (id.length === 0) return null;
  let latest: BotActionTraceView | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const action of actions) {
    const command = action.commandType.trim().toLowerCase();
    if (command !== "worker.report" && command !== "bot.worker.report") continue;
    if ((action.workerId ?? "").trim() !== id) continue;
    if (action.reportConfirmed !== true) continue;
    if (
      action.reportKind !== "completed" &&
      action.reportKind !== "progress" &&
      action.reportKind !== "needs_input"
    ) {
      continue;
    }
    const status = action.status.trim().toLowerCase();
    if (status !== "accepted" && status !== "completed" && status !== "launched") continue;
    const time = botActionTraceTimeMs(action);
    if (time >= latestTime) {
      latest = action;
      latestTime = time;
    }
  }
  return latest;
}

export function botMascotWorkerAvatarId(
  environmentId: string,
  threadId: string,
  workerId?: string | null,
): string {
  const id = workerId?.trim() ?? "";
  return id.length > 0 ? `worker:${id}` : `worker:${environmentId}:${threadId}`;
}

export interface MobileBotRecentReportEntry {
  readonly worker: MobileBotWorkerSummary;
  readonly workerId: string | null;
  readonly avatarId: string;
  readonly key: string;
  readonly report: BotActionTraceView;
}

/** Quiet recent-report rows from real workers with a confirmed report; never faked as running. */
export function botMascotRecentReportWorkers(
  workers: ReadonlyArray<MobileBotWorkerSummary>,
  workerIds: Readonly<Record<string, string>>,
  actions: ReadonlyArray<BotActionTraceView>,
): MobileBotRecentReportEntry[] {
  const entries: MobileBotRecentReportEntry[] = [];
  for (const worker of workers) {
    if (worker.controlState === "user_taken_over") continue;
    if (
      worker.status === "running" ||
      worker.status === "waiting" ||
      isBotWorkerActiveRunStatus(worker.status)
    ) {
      continue;
    }
    const key = botWorkerKey(String(worker.environmentId), String(worker.threadId));
    const workerId = workerIds[key] ?? null;
    const report = latestConfirmedReportAction(actions, workerId);
    if (report === null) continue;
    entries.push({
      worker,
      workerId,
      avatarId: botMascotWorkerAvatarId(
        String(worker.environmentId),
        String(worker.threadId),
        workerId,
      ),
      key,
      report,
    });
  }
  return entries;
}

export type { BotFolderView };
