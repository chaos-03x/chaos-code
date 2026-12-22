import {
  BotId,
  EnvironmentId,
  ThreadId,
  type BotActionTraceView,
  type BotAutomationRunStatus,
  type BotAutomationSummary,
  type BotConnectorPlatform,
  type BotCreateInput,
  type BotItemSummary,
  type BotSummary,
  type BotWorkerSummary,
} from "@t3tools/contracts";
import {
  botQueryKeys,
  buildBotCreateDraft,
  type BotCreateDraft,
  type BotCreateDraftInput,
} from "@t3tools/client-runtime/bots";
import { msg, mSource } from "gt-react-native";

const BOT_REQUEST_FAILED = msg("The bot request failed.");
const BOT_AUTOMATION_TITLE_REQUIRED = msg("Enter an automation title.");
const BOT_AUTOMATION_PROMPT_REQUIRED = msg("Enter an automation prompt.");
const BOT_AUTOMATION_SCHEDULE_REQUIRED = msg("Enter an automation schedule.");
const BOT_AUTOMATION_TIME_ZONE_INVALID = msg(
  "Enter a valid IANA time zone, such as Asia/Shanghai.",
);
const BOT_CONNECTOR_PLATFORM_INVALID = msg("Choose Telegram or Lark.");
const BOT_CONNECTOR_ACCOUNT_REQUIRED = msg("Enter a connector account ID.");
const BOT_WAIT_REQUIRED = msg("Choose a wait to answer.");
const BOT_WAIT_ANSWER_REQUIRED = msg("Enter an answer for the bot.");
const BOT_WAIT_ALREADY_ANSWERED = msg("Already answered on another device");
const BOT_ACTION_REQUIRED = msg("Choose an action to recheck.");
const BOT_CHAT_REQUIRED = msg("Choose a chat to prepare.");
const BOT_NOT_SELECTED = msg("No bot is selected.");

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
  };
}

export function buildBotCreateRequest(input: BotCreateDraftInput): BotCreateDraft {
  return buildBotCreateDraft(input);
}

export interface BotCreateConversationInput {
  readonly goal?: string | null | undefined;
  readonly timeZone?: string | null | undefined;
}

/** `buildBotCreateDraft` normalizes omitted fields to null; the wire input omits them. */
export function botCreateInputFromDraft(
  draft: BotCreateDraft,
  conversation: BotCreateConversationInput = {},
): BotCreateInput {
  const goal = trimmedOrNull(conversation.goal);
  const timeZone = trimmedOrNull(conversation.timeZone);
  // A template ships its own SOUL.md, so only a blank bot seeds one at creation.
  const soulContent =
    draft.templateId === null
      ? botSoulSeed({ existing: null, goal: goal ?? "", timeZone: timeZone ?? "" })
      : null;
  return {
    clientRequestId: draft.clientRequestId,
    projectIds: draft.projectIds,
    ...(draft.name === null ? {} : { name: draft.name }),
    ...(draft.templateId === null ? {} : { templateId: draft.templateId }),
    ...(draft.mascot === null ? {} : { mascot: draft.mascot }),
    ...(draft.defaultMachine === null ? {} : { defaultMachine: draft.defaultMachine }),
    ...(goal === null ? {} : { goal }),
    ...(timeZone === null ? {} : { timeZone }),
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

export function botSummaryFromRecord(record: BotRecordLike): BotSummary {
  return {
    id: BotId.make(record.botId),
    name: record.name,
    status: record.status,
    needsYou: 0,
    working: 0,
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

export interface BotWorkerControlLike {
  readonly state: "user_owned" | "bot_managed" | "user_taken_over";
  readonly controlVersion: number;
}

export interface BotWorkerViewLike {
  readonly botId: string;
  readonly workerEnvironmentId: string;
  readonly workerThreadId: string;
  readonly bindingId: string;
  readonly updatedAt: string;
  readonly control: BotWorkerControlLike;
  /** The native run the server observed; absent on servers or environments that cannot read it. */
  readonly runStatus?: string | null | undefined;
  /** The run the server last observed on the worker's thread. */
  readonly latestRunId?: string | null | undefined;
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

export function botWorkerSummaryFromView(view: BotWorkerViewLike): MobileBotWorkerSummary {
  return {
    botId: BotId.make(view.botId),
    environmentId: EnvironmentId.make(view.workerEnvironmentId),
    threadId: ThreadId.make(view.workerThreadId),
    controlState: view.control.state,
    controlVersion: view.control.controlVersion,
    status: botWorkerRunStatusFromView(view),
    latestRunId: botWorkerLatestRunId(view),
    updatedAt: view.updatedAt,
  };
}

export function botWorkerKey(environmentId: string, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

export function botWorkerBindingsFromViews(
  views: ReadonlyArray<BotWorkerViewLike>,
): Readonly<Record<string, string>> {
  const bindings: Record<string, string> = {};
  for (const view of views) {
    bindings[botWorkerKey(view.workerEnvironmentId, view.workerThreadId)] = view.bindingId;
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
  readonly updatedAt: string;
}

export interface BotConnectorAccountSummary {
  readonly accountId: string;
  readonly botId: BotId;
  readonly platform: BotConnectorPlatform;
  readonly displayName: string;
  readonly externalAccountId: string;
  readonly status: "configured" | "paired" | "disconnected" | "revoked" | "error";
  readonly updatedAt: string;
}

export interface BotConnectorConnectDraftInput {
  readonly botId: string;
  readonly platform: string;
  readonly accountId: string;
  readonly displayName?: string | null | undefined;
  readonly pairingCode?: string | null | undefined;
  readonly allowedSenderIds?: ReadonlyArray<string> | undefined;
}

export interface BotConnectorConnectPayload {
  readonly botId: BotId;
  readonly platform: BotConnectorPlatform;
  readonly accountId: string;
  readonly displayName?: string | undefined;
  readonly pairingCode?: string | undefined;
  readonly allowedSenderIds?: string[] | undefined;
}

export interface BotConnectorDisconnectPayload {
  readonly platform: BotConnectorPlatform;
  readonly accountId: string;
}

export function botConnectorPlatformFromInput(value: string): BotConnectorPlatform | null {
  const trimmed = value.trim().toLowerCase();
  return trimmed === "telegram" || trimmed === "lark" ? trimmed : null;
}

export function botConnectorAccountSummaryFromView(
  view: BotConnectorAccountViewLike,
): BotConnectorAccountSummary {
  return {
    accountId: view.accountId,
    botId: BotId.make(view.botId),
    platform: view.platform,
    displayName: trimmedOrNull(view.displayName) ?? view.externalAccountId,
    externalAccountId: view.externalAccountId,
    status: view.status,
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
  const allowedSenderIds = Array.from(
    new Set(
      (input.allowedSenderIds ?? [])
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  );
  return {
    ok: true,
    value: {
      botId: BotId.make(botId),
      platform,
      accountId,
      ...(displayName === null ? {} : { displayName }),
      ...(pairingCode === null ? {} : { pairingCode }),
      ...(allowedSenderIds.length === 0 ? {} : { allowedSenderIds }),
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

export function botSoulSeed(input: {
  readonly existing: string | null;
  readonly goal: string;
  readonly timeZone: string;
}): string | null {
  const goal = input.goal.trim();
  const timeZone = input.timeZone.trim();
  if (goal.length === 0 && timeZone.length === 0) return null;
  const sections: string[] = [];
  if (goal.length > 0) sections.push(`## Goal\n${goal}`);
  if (timeZone.length > 0) sections.push(`## Time zone\n${timeZone}`);
  const addition = sections.join("\n\n");
  const existing = (input.existing ?? "").trimEnd();
  return existing.length === 0 ? addition : `${existing}\n\n${addition}`;
}
