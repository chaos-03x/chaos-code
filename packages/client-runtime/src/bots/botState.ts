import { ProjectId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import type {
  BotAutomationRunStatus,
  BotAutomationSummary,
  BotChatRecord,
  BotItemSummary,
  BotNeedSummary,
  BotShellEvent,
  BotSummary,
  BotTemplateCategory,
  BotTemplateSummary,
  BotWorkerSummary,
} from "@t3tools/contracts/bots";

export interface AggregatedBotEntry {
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly connected: boolean;
  readonly bot: BotSummary;
  readonly defaultMachine?: string | null | undefined;
  readonly activeEpoch?: number | undefined;
}

function compareAggregatedBotCandidate(
  candidate: { readonly entry: AggregatedBotEntry; readonly index: number },
  current: { readonly entry: AggregatedBotEntry; readonly index: number },
): number {
  const connectedDiff = Number(candidate.entry.connected) - Number(current.entry.connected);
  if (connectedDiff !== 0) return connectedDiff;

  const nonArchivedDiff =
    Number(candidate.entry.bot.status !== "archived") -
    Number(current.entry.bot.status !== "archived");
  if (nonArchivedDiff !== 0) return nonArchivedDiff;

  const candidateOwns =
    candidate.entry.defaultMachine != null &&
    candidate.entry.defaultMachine === String(candidate.entry.environmentId);
  const currentOwns =
    current.entry.defaultMachine != null &&
    current.entry.defaultMachine === String(current.entry.environmentId);
  const ownerDiff = Number(candidateOwns) - Number(currentOwns);
  if (ownerDiff !== 0) return ownerDiff;

  const epochDiff = (candidate.entry.activeEpoch ?? 0) - (current.entry.activeEpoch ?? 0);
  if (epochDiff !== 0) return epochDiff;

  const candidateUpdated = Date.parse(candidate.entry.bot.updatedAt);
  const currentUpdated = Date.parse(current.entry.bot.updatedAt);
  if (Number.isFinite(candidateUpdated) && Number.isFinite(currentUpdated)) {
    const updatedDiff = candidateUpdated - currentUpdated;
    if (updatedDiff !== 0) return updatedDiff;
  }

  return current.index - candidate.index;
}

/**
 * Deduplicates bots across connected environments and preserves the header pin/position order.
 * Prefers connected entries, non-archived rows, the owning defaultMachine, and higher activeEpoch.
 */
export function aggregateBotsAcrossEnvironments(
  entries: ReadonlyArray<AggregatedBotEntry>,
): ReadonlyArray<AggregatedBotEntry> {
  const byBotId = new Map<string, { readonly entry: AggregatedBotEntry; readonly index: number }>();
  for (const [index, entry] of entries.entries()) {
    const key = String(entry.bot.id);
    const existing = byBotId.get(key);
    const candidate = { entry, index };
    if (existing === undefined || compareAggregatedBotCandidate(candidate, existing) > 0) {
      byBotId.set(key, candidate);
    }
  }
  const winning = [...byBotId.values()];
  const orderedIds = sortBotsForHeader(
    winning.map(({ entry }) => entry.bot),
    null,
  ).map((bot) => String(bot.id));
  const entryById = new Map(winning.map(({ entry }) => [String(entry.bot.id), entry] as const));
  return orderedIds.flatMap((id) => {
    const entry = entryById.get(id);
    return entry === undefined ? [] : [entry];
  });
}

export type BotShellState = {
  readonly bots: readonly BotSummary[];
  readonly chats: readonly BotChatRecord[];
  readonly items: readonly BotItemSummary[];
  readonly workers: readonly BotWorkerSummary[];
  readonly needs: readonly BotNeedSummary[];
  readonly automations: readonly BotAutomationSummary[];
};

function comparePositions(left: number | undefined, right: number | undefined): number {
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return 1;
  if (right === undefined) return -1;
  return left - right;
}

/** Pins and explicit positions order the header; active state and needs-you counts never move rows. */
export function sortBotsForHeader(
  bots: readonly BotSummary[],
  activeBotId: BotId | null | undefined,
): BotSummary[] {
  void activeBotId;
  return bots
    .map((bot, index) => ({ bot, index }))
    .sort(
      (left, right) =>
        Number(right.bot.pinned === true) - Number(left.bot.pinned === true) ||
        comparePositions(left.bot.position, right.bot.position) ||
        left.index - right.index,
    )
    .map(({ bot }) => bot);
}

export function computeGlobalNeedsYouBadge(needs: readonly BotNeedSummary[]): number {
  const seen = new Set<string>();
  let count = 0;
  for (const need of needs) {
    if (need.passive === true) continue;
    const key =
      need.kind === "connector_sign_in"
        ? `connector_sign_in:${need.rootLoginKey ?? `need:${need.id}`}`
        : `need:${need.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    count += 1;
  }
  return count;
}

function queryWords(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export function filterBotsByQuery(bots: readonly BotSummary[], query: string): BotSummary[] {
  const words = queryWords(query);
  if (words.length === 0) return [...bots];
  return bots.filter((bot) => {
    const text = [bot.name, bot.line ?? "", bot.templateId ?? ""].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function filterTemplatesByCategoryAndQuery(
  templates: readonly BotTemplateSummary[],
  category: BotTemplateCategory | "all" | null | undefined,
  query: string,
): BotTemplateSummary[] {
  const words = queryWords(query);
  return templates.filter((template) => {
    if (category != null && category !== "all" && template.category !== category) return false;
    if (words.length === 0) return true;
    const text = [
      template.id,
      template.name,
      template.line,
      template.category,
      template.mascot,
      ...template.skills,
      ...template.connectors,
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export type BotWorkerPartition = {
  readonly running: BotWorkerSummary[];
  readonly needsYou: BotWorkerSummary[];
  readonly takenOver: BotWorkerSummary[];
  readonly completed: BotWorkerSummary[];
};

export function partitionWorkersByState(workers: readonly BotWorkerSummary[]): BotWorkerPartition {
  const running: BotWorkerSummary[] = [];
  const needsYou: BotWorkerSummary[] = [];
  const takenOver: BotWorkerSummary[] = [];
  const completed: BotWorkerSummary[] = [];
  for (const worker of workers) {
    if (worker.controlState === "user_taken_over") takenOver.push(worker);
    else if (worker.status === "needs_you") needsYou.push(worker);
    else if (worker.status === "running" || worker.status === "waiting") running.push(worker);
    else completed.push(worker);
  }
  return { running, needsYou, takenOver, completed };
}

export const AUTOMATION_SIDEBAR_CAP = 5;

export type BotSidebarAutomationKind = "automation" | "builtin" | "wait";

export type RankableBotAutomation = {
  readonly id: string;
  readonly kind?: BotSidebarAutomationKind | undefined;
  readonly enabled: boolean;
  readonly lastStatus: BotAutomationRunStatus;
  readonly nextRunAt: string | null;
  readonly running?: boolean | undefined;
  readonly failed?: boolean | undefined;
};

function automationNextRunMs(nextRunAt: string | null): number {
  if (nextRunAt === null) return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(nextRunAt);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function automationTier(row: RankableBotAutomation, nextAt: number): number {
  const failed = row.failed === true || row.lastStatus === "failed";
  const running = !failed && (row.running === true || row.lastStatus === "running");
  if (failed) return 0;
  if (running) return 1;
  if (!row.enabled) return 4;
  return nextAt === Number.POSITIVE_INFINITY ? 3 : 2;
}

/** Failed, running, then soonest next; paused last. Built-ins and waits never consume the cap. */
export function rankSidebarBotAutomations<T extends RankableBotAutomation>(
  rows: readonly T[],
): T[] {
  const ranked = rows
    .map((row, index) => {
      const nextAt = automationNextRunMs(row.nextRunAt);
      return { row, index, tier: automationTier(row, nextAt), nextAt };
    })
    .sort(
      (left, right) =>
        left.tier - right.tier || left.nextAt - right.nextAt || left.index - right.index,
    );
  let regularKept = 0;
  const shown: T[] = [];
  for (const { row } of ranked) {
    const regular = row.kind === undefined || row.kind === "automation";
    if (regular) {
      if (regularKept >= AUTOMATION_SIDEBAR_CAP) continue;
      regularKept += 1;
    }
    shown.push(row);
  }
  return shown;
}

export type BotCreateDraftInput = {
  readonly name?: string | null | undefined;
  readonly templateId?: string | null | undefined;
  readonly projectIds?: readonly string[] | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly clientRequestId?: string | null | undefined;
};

export type NormalizedBotCreateDraft = {
  readonly name: string | null;
  readonly templateId: string | null;
  readonly projectIds: ProjectId[];
  readonly defaultMachine: string | null;
  readonly mascot: string | null;
  readonly clientRequestId: string | null;
};

export type BotCreateDraft = Omit<NormalizedBotCreateDraft, "clientRequestId"> & {
  readonly clientRequestId: string;
};

function trimmedOrNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function normalizeBotCreateDraft(input: BotCreateDraftInput): NormalizedBotCreateDraft {
  const seen = new Set<string>();
  const projectIds: ProjectId[] = [];
  for (const projectId of input.projectIds ?? []) {
    const trimmed = projectId.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    projectIds.push(ProjectId.make(trimmed));
  }
  return {
    name: trimmedOrNull(input.name),
    templateId: trimmedOrNull(input.templateId),
    projectIds,
    defaultMachine: trimmedOrNull(input.defaultMachine),
    mascot: trimmedOrNull(input.mascot),
    clientRequestId: trimmedOrNull(input.clientRequestId),
  };
}

function fnv1a32(value: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function botCreateDraftIdempotencyKey(
  draft: BotCreateDraftInput | NormalizedBotCreateDraft,
): string {
  const normalized = normalizeBotCreateDraft(draft);
  const canonical = JSON.stringify([
    normalized.name,
    normalized.templateId,
    normalized.projectIds,
    normalized.defaultMachine,
    normalized.mascot,
  ]);
  return `bot-create-${fnv1a32(canonical, 0x811c9dc5)}${fnv1a32(canonical, 0x9e3779b9)}`;
}

export function buildBotCreateDraft(input: BotCreateDraftInput): BotCreateDraft {
  const normalized = normalizeBotCreateDraft(input);
  return {
    ...normalized,
    clientRequestId: normalized.clientRequestId ?? botCreateDraftIdempotencyKey(normalized),
  };
}

function upsertById<T extends { readonly id: string }>(rows: readonly T[], next: T): T[] {
  const index = rows.findIndex((row) => row.id === next.id);
  if (index === -1) return [...rows, next];
  return rows.map((row, rowIndex) => (rowIndex === index ? next : row));
}

function recomputeBotNeedsYou(
  bots: readonly BotSummary[],
  needs: readonly BotNeedSummary[],
): BotSummary[] {
  return bots.map((bot) => {
    const count = computeGlobalNeedsYouBadge(needs.filter((need) => need.botId === bot.id));
    return count === bot.needsYou ? bot : { ...bot, needsYou: count };
  });
}

function removeNeeds(
  state: BotShellState,
  shouldRemove: (need: BotNeedSummary) => boolean,
): BotShellState {
  const needs = state.needs.filter((need) => !shouldRemove(need));
  if (needs.length === state.needs.length) return state;
  return { ...state, needs, bots: recomputeBotNeedsYou(state.bots, needs) };
}

export function applyBotSnapshotUpdate(state: BotShellState, event: BotShellEvent): BotShellState {
  switch (event.type) {
    case "bot.upsert":
      return { ...state, bots: upsertById(state.bots, event.bot) };
    case "bot.remove": {
      const bots = state.bots.filter((bot) => bot.id !== event.botId);
      if (bots.length === state.bots.length) return state;
      const needs = state.needs.filter((need) => need.botId !== event.botId);
      return {
        bots: recomputeBotNeedsYou(bots, needs),
        chats: state.chats.filter((chat) => chat.botId !== event.botId),
        items: state.items.filter((item) => item.botId !== event.botId),
        workers: state.workers.filter((worker) => worker.botId !== event.botId),
        needs,
        automations: state.automations.filter((automation) => automation.botId !== event.botId),
      };
    }
    case "item.update": {
      const next = { ...state, items: upsertById(state.items, event.item) };
      return event.item.status === "done" || event.item.status === "cancelled"
        ? removeNeeds(next, (need) => need.itemId === event.item.id)
        : next;
    }
    case "worker.control": {
      const index = state.workers.findIndex(
        (worker) =>
          worker.botId === event.botId &&
          worker.environmentId === event.environmentId &&
          worker.threadId === event.threadId,
      );
      if (index === -1) return state;
      const worker = state.workers[index]!;
      if (event.controlVersion < worker.controlVersion) return state;
      const status = event.status ?? worker.status;
      if (
        worker.controlState === event.controlState &&
        worker.controlVersion === event.controlVersion &&
        worker.status === status
      ) {
        return state;
      }
      const workers = state.workers.map((candidate, candidateIndex) =>
        candidateIndex === index
          ? {
              ...worker,
              controlState: event.controlState,
              controlVersion: event.controlVersion,
              status,
            }
          : candidate,
      );
      return { ...state, workers };
    }
    case "chat.unread": {
      const index = state.chats.findIndex((chat) => chat.id === event.chatId);
      if (index === -1) return state;
      const chat = state.chats[index]!;
      const unreadCount = event.unreadCount ?? chat.unreadCount + 1;
      const updated =
        event.at === undefined
          ? { ...chat, unreadCount }
          : { ...chat, unreadCount, lastMessageAt: event.at, updatedAt: event.at };
      const chats = state.chats.map((candidate, candidateIndex) =>
        candidateIndex === index ? updated : candidate,
      );
      return { ...state, chats };
    }
    case "chat.seen": {
      const index = state.chats.findIndex((chat) => chat.id === event.chatId);
      if (index === -1) return state;
      const chat = state.chats[index]!;
      const updated =
        event.at === undefined
          ? { ...chat, unreadCount: 0 }
          : { ...chat, unreadCount: 0, lastReadAt: event.at };
      const chats = state.chats.map((candidate, candidateIndex) =>
        candidateIndex === index ? updated : candidate,
      );
      return { ...state, chats };
    }
    case "need.upsert": {
      const needs = upsertById(state.needs, event.need);
      return { ...state, needs, bots: recomputeBotNeedsYou(state.bots, needs) };
    }
    case "need.answered": {
      const target = state.needs.find((need) => need.id === event.needId);
      if (target === undefined) return state;
      const rootLoginKey = target.kind === "connector_sign_in" ? target.rootLoginKey : undefined;
      return removeNeeds(
        state,
        (need) =>
          need.id === target.id ||
          (rootLoginKey !== undefined &&
            need.kind === "connector_sign_in" &&
            need.rootLoginKey === rootLoginKey),
      );
    }
  }
}

export type BotSwitchMoveMode = "online" | "offline_takeover" | "home_offline";

export interface BotSwitchPreflightFacts {
  readonly ok: boolean;
  readonly sourceReachability?: "reachable" | "unreachable" | "unknown" | undefined;
  readonly homeReachable?: boolean | undefined;
}

/**
 * Decides whether a machine move uses the normal online path or the explicit offline takeover
 * confirmation. Only a successful preflight with Home answering and the source unreachable may
 * enter offline takeover; normal auth/model/tool/conflict failures stay on the online path (and
 * surface their own error) instead of degrading into takeover.
 */
export function botSwitchMoveMode(preflight: BotSwitchPreflightFacts): BotSwitchMoveMode {
  if (preflight.homeReachable === false) return "home_offline";
  if (preflight.ok && preflight.sourceReachability === "unreachable") return "offline_takeover";
  return "online";
}
