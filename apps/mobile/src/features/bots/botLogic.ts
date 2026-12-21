import {
  BotId,
  EnvironmentId,
  ThreadId,
  type BotCreateInput,
  type BotItemSummary,
  type BotSummary,
} from "@t3tools/contracts";
import {
  botQueryKeys,
  buildBotCreateDraft,
  type BotCreateDraft,
  type BotCreateDraftInput,
} from "@t3tools/client-runtime/bots";
import { msg, mSource } from "gt-react-native";

const BOT_REQUEST_FAILED = msg("The bot request failed.");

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

/** `buildBotCreateDraft` normalizes omitted fields to null; the wire input omits them. */
export function botCreateInputFromDraft(draft: BotCreateDraft): BotCreateInput {
  return {
    clientRequestId: draft.clientRequestId,
    projectIds: draft.projectIds,
    ...(draft.name === null ? {} : { name: draft.name }),
    ...(draft.templateId === null ? {} : { templateId: draft.templateId }),
    ...(draft.mascot === null ? {} : { mascot: draft.mascot }),
    ...(draft.defaultMachine === null ? {} : { defaultMachine: draft.defaultMachine }),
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
