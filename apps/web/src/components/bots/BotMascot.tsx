/* oxlint-disable shadcn/no-unknown-classes -- mascot classes are defined in BotMascot.css. */
import {
  DEFAULT_BOT_MASCOT_PITCH,
  DEFAULT_BOT_MASCOT_YAW,
  botMascotAvatarKey,
  parseBotMascot,
  resolveBotMascotActivityFromTurnItem,
  resolveBotMascotFrame,
  resolveBotMascotPersonality,
  resolveBotMascotState,
  type BotMascotActivity,
  type BotMascotAppearance,
  type BotMascotBadgeTone,
  type BotMascotDispatchStatus,
  type BotMascotEvent,
  type BotMascotEventCoordinatorOptions,
  type BotMascotEventSnapshot,
  type BotMascotEyeFrame,
  type BotMascotEyeKind,
  type BotMascotGlazeId,
  type BotMascotHandoffHint,
  type BotMascotMaterial,
  type BotMascotPreemptReason,
  type BotMascotReportOutcome,
  type BotMascotShape,
  type BotMascotShapeId,
  type BotMascotState,
  type BotMascotStateInput,
  type BotMascotTurnItemSignal,
  BotMascotEventCoordinator,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
} from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { getBotMascotPlushAssetUrl } from "./botMascotPlushAssets";

import "./BotMascot.css";

export const DEFAULT_BOT_MASCOT_SIZE = 32;

export function botMascotShapeLabel(gt: ReturnType<typeof useGT>, shape: BotMascotShapeId): string {
  switch (shape) {
    case "cube":
      return gt`Mochi Cube`;
    case "dumpling":
      return gt`Dumpling Dome`;
    case "cloud":
      return gt`Cloud Pebble`;
    case "drop":
      return gt`Pudgy Drop`;
    case "onigiri":
      return gt`Chubby Onigiri`;
    case "bear":
      return gt`Bear-Ear Pebble`;
  }
}

export function botMascotGlazeLabel(gt: ReturnType<typeof useGT>, glaze: BotMascotGlazeId): string {
  switch (glaze) {
    case "ivory":
      return gt`Warm Ivory`;
    case "celadon":
      return gt`Mint Celadon`;
    case "apricot":
      return gt`Butter Apricot`;
    case "sky":
      return gt`Sky Celadon`;
    case "lavender":
      return gt`Soft Lavender`;
    case "peach":
      return gt`Peach Blush`;
    case "tangerine":
      return gt`Tangerine Glaze`;
    case "obsidian":
      return gt`Matte Obsidian`;
  }
}

export function botMascotMaterialLabel(
  gt: ReturnType<typeof useGT>,
  material: BotMascotMaterial,
): string {
  switch (material) {
    case "plush":
      return gt`Plush`;
    case "ceramic":
    default:
      return gt`Ceramic`;
  }
}

export interface BotMascotProps {
  readonly botId?: string | undefined;
  readonly mascot?: string | null | undefined;
  readonly appearance?: BotMascotAppearance | undefined;
  readonly name?: string | undefined;
  readonly status?: string | null | undefined;
  readonly needsYou?: number | undefined;
  readonly working?: number | undefined;
  readonly failed?: boolean | undefined;
  readonly waiting?: boolean | undefined;
  readonly done?: boolean | undefined;
  readonly greeting?: boolean | undefined;
  readonly state?: BotMascotState | undefined;
  readonly stateInput?: BotMascotStateInput | undefined;
  readonly activity?: BotMascotActivity | undefined;
  readonly handoffHint?: BotMascotHandoffHint | null | undefined;
  readonly celebrating?: boolean | undefined;
  readonly starTransferring?: "outbound" | "inbound" | null | undefined;
  readonly size?: number | undefined;
  readonly badge?: boolean | undefined;
  readonly badgeTone?: BotMascotBadgeTone | undefined;
  /** Opt-in only; tracking also requires `size >= 56` and reduced motion off. */
  readonly allowPointerGaze?: boolean | undefined;
  readonly reducedMotion?: boolean | undefined;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}

export function botMascotStateFromSummary(input: {
  readonly status?: string | null | undefined;
  readonly needsYou?: number | null | undefined;
  readonly working?: number | null | undefined;
  readonly failed?: boolean | null | undefined;
  readonly waiting?: boolean | null | undefined;
  readonly done?: boolean | null | undefined;
  readonly greeting?: boolean | null | undefined;
}): BotMascotState {
  if (input.status === "paused" || input.status === "archived") return "paused";
  return resolveBotMascotState({
    paused: false,
    failed: input.failed === true,
    needsYou: (input.needsYou ?? 0) > 0,
    working: (input.working ?? 0) > 0,
    waiting: input.waiting === true,
    done: input.done === true,
    greeting: input.greeting === true,
  });
}

export function botMascotStateFromWorkerStatus(status: string | null | undefined): BotMascotState {
  switch (status) {
    case "running":
      return "working";
    case "waiting":
    case "needs_you":
      return "waiting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "paused":
      return "paused";
    default:
      return "idle";
  }
}

export type BotMascotTurnItemLike = BotMascotTurnItemSignal & {
  readonly status?: unknown;
  readonly runId?: unknown;
  readonly item?: BotMascotTurnItemLike | null | undefined;
};

function isActiveTurnItemStatus(status: unknown): boolean {
  if (status === undefined || status === null || status === "") return true;
  if (typeof status !== "string") return false;
  const token = status.trim().toLowerCase();
  return token === "pending" || token === "running" || token === "waiting";
}

/**
 * Maps only the latest active structured turn item into a mascot activity. Callers pass turn
 * items from a thread whose detail is already loaded/subscribed; prose and counts never count.
 */
export function resolveBotMascotActivityFromTurnItems(
  items: ReadonlyArray<BotMascotTurnItemLike> | null | undefined,
  options?: { readonly runId?: string | null | undefined } | null,
): BotMascotActivity {
  if (!Array.isArray(items) || items.length === 0) return "focus";
  const runId = options?.runId?.trim() ?? "";
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const row = items[index];
    if (row === null || row === undefined) continue;
    const item = row.item ?? row;
    if (item === null || typeof item !== "object") continue;
    if (!isActiveTurnItemStatus(item.status)) continue;
    if (
      runId.length > 0 &&
      typeof item.runId === "string" &&
      item.runId.length > 0 &&
      item.runId !== runId
    ) {
      continue;
    }
    const activity = resolveBotMascotActivityFromTurnItem(item);
    if (activity !== "focus") return activity;
  }
  return "focus";
}

export interface BotMascotObservedWorker {
  readonly avatarId: string;
  readonly workerId?: string | null | undefined;
  readonly environmentId: string;
  readonly threadId: string;
  readonly controlState?: string | null | undefined;
  readonly status?: string | null | undefined;
  readonly runStatus?: string | null | undefined;
  readonly latestRunId?: string | null | undefined;
}

export interface BotMascotObservedAction {
  readonly actionId: string;
  readonly commandType: string;
  readonly status: string;
  readonly targetThreadId?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
}

export interface BotMascotObservedComment {
  readonly commentId: string;
  readonly itemId: string;
  readonly authorKind: string;
  readonly authorId?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
}

export interface BotMascotObservedItem {
  readonly id: string;
  readonly status: string;
  readonly updatedAt?: string | null | undefined;
  readonly closedAt?: string | null | undefined;
}

export interface BotMascotObservedWait {
  readonly waitId: string;
  readonly status?: string | null | undefined;
}

export interface BuildBotMascotObservedEventsInput {
  readonly environmentId: string;
  readonly botId: string;
  readonly botStatus?: string | null | undefined;
  readonly workers?: ReadonlyArray<BotMascotObservedWorker> | null | undefined;
  readonly actions?: ReadonlyArray<BotMascotObservedAction> | null | undefined;
  readonly comments?: ReadonlyArray<BotMascotObservedComment> | null | undefined;
  readonly items?: ReadonlyArray<BotMascotObservedItem> | null | undefined;
  readonly waits?: ReadonlyArray<BotMascotObservedWait> | null | undefined;
  readonly workerIdByThreadKey?: Readonly<Record<string, string>> | null | undefined;
}

function normalizedToken(value: string | null | undefined): string {
  return value?.trim().toLowerCase() ?? "";
}

function dispatchStatusFromActionStatus(status: string): BotMascotDispatchStatus {
  switch (normalizedToken(status)) {
    case "accepted":
      return "accepted";
    case "launched":
      return "launched";
    case "completed":
      return "accepted";
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "cancelled":
    case "canceled":
      return "cancelled";
    case "rejected":
      return "rejected";
    case "user_taken_over":
    case "taken-over":
    case "taken_over":
      return "user_taken_over";
    case "planned":
    case "claimed":
    case "pending":
      return "planned";
    case "dispatched_unknown":
    case "frozen_unknown":
    case "unknown_outcome":
    case "unknown":
    default:
      return "unknown_outcome";
  }
}

function preemptKindForDispatchStatus(
  status: BotMascotDispatchStatus,
): BotMascotPreemptReason | null {
  switch (status) {
    case "cancelled":
    case "rejected":
      return "cancelled";
    case "failed":
    case "blocked":
      return "failed";
    case "user_taken_over":
    case "taken-over":
      return "taken-over";
    case "dispatched_unknown":
    case "frozen_unknown":
    case "unknown_outcome":
      return "unknown-outcome";
    default:
      return null;
  }
}

/**
 * Derives mascot events only from real observed records: accepted dispatch actions or active
 * bot-managed worker runs, delivered report wakes paired with a worker comment on an open item,
 * and invalid/cancelled/taken-over outcomes as preemptions. Initial snapshots are hydrated as
 * history by the coordinator hook, so existing records never replay as animations.
 */
export function buildBotMascotObservedEvents(
  input: BuildBotMascotObservedEventsInput,
): BotMascotEvent[] {
  const environmentId = input.environmentId.trim();
  const botId = input.botId.trim();
  if (environmentId.length === 0 || botId.length === 0) return [];
  const events: BotMascotEvent[] = [];
  const workers = input.workers ?? [];
  const workerIdByAvatar = new Map<string, string>();
  for (const worker of workers) {
    const workerId =
      worker.workerId?.trim() ||
      input.workerIdByThreadKey?.[`${worker.environmentId}:${worker.threadId}`]?.trim() ||
      "";
    if (workerId.length > 0) workerIdByAvatar.set(worker.avatarId, workerId);
  }
  const workerForThread = (threadId: string | null | undefined) => {
    const id = threadId?.trim() ?? "";
    if (id.length === 0) return undefined;
    return workers.find((worker) => worker.threadId === id);
  };
  const workerForId = (workerId: string | null | undefined) => {
    const id = workerId?.trim() ?? "";
    if (id.length === 0) return undefined;
    return workers.find(
      (worker) => worker.workerId?.trim() === id || workerIdByAvatar.get(worker.avatarId) === id,
    );
  };
  const isTakenOver = (worker: BotMascotObservedWorker): boolean =>
    normalizedToken(worker.controlState) === "user_taken_over";
  const isBotManaged = (worker: BotMascotObservedWorker): boolean => {
    const state = normalizedToken(worker.controlState);
    return state.length === 0 || state === "bot_managed";
  };

  const botStatus = normalizedToken(input.botStatus);
  if (botStatus === "paused" || botStatus === "archived") {
    events.push({
      kind: "paused",
      environmentId,
      botId,
      refId: `bot-status:${botStatus}`,
      atMs: 0,
    });
  }
  for (const wait of input.waits ?? []) {
    if (normalizedToken(wait.status ?? "active") !== "active") continue;
    events.push({
      kind: "needs-you",
      environmentId,
      botId,
      refId: `wait:${wait.waitId}:needs-you`,
      atMs: 0,
    });
  }

  const dispatchHandledAvatars = new Set<string>();
  for (const action of input.actions ?? []) {
    if (normalizedToken(action.commandType) !== "bot.worker.dispatch") continue;
    const worker = workerForThread(action.targetThreadId);
    const refId = `dispatch:${action.actionId}`;
    const mapped = dispatchStatusFromActionStatus(action.status);
    if (mapped === "planned") continue;
    if (worker !== undefined) dispatchHandledAvatars.add(worker.avatarId);
    if (worker !== undefined && isTakenOver(worker)) {
      events.push({ kind: "taken-over", environmentId, botId, refId, atMs: 0 });
      continue;
    }
    if (mapped === "accepted" || mapped === "launched") {
      events.push({
        kind: "dispatch",
        environmentId,
        botId,
        refId,
        status: mapped,
        partnerBotId: worker?.avatarId ?? null,
        atMs: 0,
      });
      continue;
    }
    const preemptKind = preemptKindForDispatchStatus(mapped);
    if (preemptKind !== null) {
      events.push({ kind: preemptKind, environmentId, botId, refId, atMs: 0 });
    }
  }

  for (const worker of workers) {
    if (dispatchHandledAvatars.has(worker.avatarId)) continue;
    if (isTakenOver(worker)) {
      events.push({
        kind: "taken-over",
        environmentId,
        botId,
        refId: `worker-dispatch:${worker.avatarId}`,
        atMs: 0,
      });
      continue;
    }
    if (!isBotManaged(worker)) continue;
    const status = normalizedToken(worker.status);
    const runStatus = normalizedToken(worker.runStatus);
    if (status === "failed" || status === "cancelled" || status === "completed") continue;
    if (
      runStatus === "failed" ||
      runStatus === "completed" ||
      runStatus === "idle" ||
      runStatus === "unknown"
    ) {
      continue;
    }
    const accepted =
      runStatus === "running" ||
      (runStatus.length === 0 &&
        (status === "running" || status === "waiting" || status === "needs_you"));
    if (!accepted) continue;
    events.push({
      kind: "dispatch",
      environmentId,
      botId,
      refId: `worker-dispatch:${worker.avatarId}`,
      status: "accepted",
      partnerBotId: worker.avatarId,
      atMs: 0,
    });
  }

  const itemById = new Map((input.items ?? []).map((item) => [item.id, item] as const));
  const workerComments = (input.comments ?? []).filter(
    (comment) => normalizedToken(comment.authorKind) === "worker",
  );
  for (const action of input.actions ?? []) {
    if (normalizedToken(action.commandType) !== "worker.report") continue;
    const refId = `report:${action.actionId}`;
    const status = normalizedToken(action.status);
    if (status === "cancelled" || status === "rejected") {
      events.push({ kind: "cancelled", environmentId, botId, refId, atMs: 0 });
      continue;
    }
    if (
      status === "dispatched_unknown" ||
      status === "frozen_unknown" ||
      status === "unknown" ||
      status === "unknown_outcome"
    ) {
      events.push({ kind: "unknown-outcome", environmentId, botId, refId, atMs: 0 });
      continue;
    }
    if (status === "failed") {
      events.push({ kind: "failed", environmentId, botId, refId, atMs: 0 });
      continue;
    }
    if (status !== "accepted" && status !== "completed" && status !== "launched") continue;
    let matched: {
      readonly comment: BotMascotObservedComment;
      readonly worker: BotMascotObservedWorker;
      readonly item: BotMascotObservedItem;
    } | null = null;
    for (let index = workerComments.length - 1; index >= 0; index -= 1) {
      const comment = workerComments[index]!;
      const worker = workerForId(comment.authorId);
      if (worker === undefined || !isBotManaged(worker) || isTakenOver(worker)) continue;
      const item = itemById.get(comment.itemId);
      if (item === undefined) continue;
      const itemStatus = normalizedToken(item.status);
      if (itemStatus === "canceled" || itemStatus === "cancelled") continue;
      matched = { comment, worker, item };
      break;
    }
    if (matched === null) continue;
    const outcome: BotMascotReportOutcome =
      normalizedToken(matched.item.status) === "done" ? "success" : "quiet";
    const delegationRefId = `report-delegation:${action.actionId}:${matched.worker.avatarId}`;
    events.push({
      kind: "dispatch",
      environmentId,
      botId,
      refId: delegationRefId,
      status: "accepted",
      partnerBotId: matched.worker.avatarId,
      atMs: 0,
    });
    events.push({
      kind: "report",
      environmentId,
      botId,
      refId: delegationRefId,
      outcome,
      confirmed: true,
      partnerBotId: matched.worker.avatarId,
      atMs: 0,
    });
  }

  return events;
}

export interface BotMascotCoordinatorBotFeed {
  readonly environmentId?: string | undefined;
  readonly botId: string;
  readonly state?: BotMascotState | null | undefined;
  readonly activity?: BotMascotActivity | null | undefined;
  readonly visible?: boolean | undefined;
}

export interface BotMascotCoordinatorFeed {
  readonly enabled?: boolean | undefined;
  readonly environmentId?: string | null | undefined;
  readonly hydrateKey?: string | undefined;
  readonly bots?: ReadonlyArray<BotMascotCoordinatorBotFeed> | null | undefined;
  readonly visibleAvatars?: ReadonlyArray<string> | null | undefined;
  readonly events?: ReadonlyArray<BotMascotEvent> | null | undefined;
  readonly reducedMotion?: boolean | undefined;
  readonly options?: BotMascotEventCoordinatorOptions | undefined;
}

export interface BotMascotCoordinatorLookup {
  readonly environmentId: string | null;
  readonly snapshot: BotMascotEventSnapshot | null;
}

export const BotMascotCoordinatorContext = createContext<BotMascotCoordinatorLookup | null>(null);

export function botMascotWorkerAvatarId(
  environmentId: string,
  threadId: string,
  workerId?: string | null,
): string {
  const id = workerId?.trim() ?? "";
  return id.length > 0 ? `worker:${id}` : `worker:${environmentId}:${threadId}`;
}

export function botMascotStarTransferringFromStar(
  star: "none" | "sending" | "receiving" | "returning" | "catching",
): "outbound" | "inbound" | null {
  switch (star) {
    case "sending":
    case "returning":
      return "outbound";
    case "receiving":
    case "catching":
      return "inbound";
    default:
      return null;
  }
}

function coordinatorEnvironmentKey(feed: BotMascotCoordinatorFeed): string {
  if (feed.enabled === false) return "disabled";
  const environment = feed.environmentId?.trim() ?? "";
  const hydrateKey = feed.hydrateKey?.trim() ?? "";
  return hydrateKey.length > 0 ? `${environment}|${hydrateKey}` : environment;
}

interface CoordinatorStore {
  readonly coordinator: BotMascotEventCoordinator;
  readonly snapshot: BotMascotEventSnapshot;
  readonly environmentKey: string;
}

function createCoordinatorStore(feed: BotMascotCoordinatorFeed, now: number): CoordinatorStore {
  const coordinator = new BotMascotEventCoordinator({
    ...feed.options,
    reducedMotion: feed.reducedMotion === true,
  });
  const environmentId = feed.environmentId?.trim() ?? "";
  const events = feed.events ?? [];
  const history = events.map((event) => ({
    ...event,
    atMs: Math.min(event.atMs, now),
  }));
  const snapshot = coordinator.hydrate({
    atMs: now,
    bots: (feed.bots ?? []).map((bot) => ({
      environmentId: bot.environmentId?.trim() || environmentId,
      botId: bot.botId,
      state: bot.state ?? "idle",
      activity: bot.activity ?? "focus",
      ...(bot.visible === undefined ? {} : { visible: bot.visible }),
    })),
    visibleAvatars: feed.visibleAvatars ?? undefined,
    history,
  });
  return { coordinator, snapshot, environmentKey: coordinatorEnvironmentKey(feed) };
}

function snapshotSignature(snapshot: BotMascotEventSnapshot): string {
  const transfer = snapshot.starTransfer;
  const bots = Object.keys(snapshot.bots)
    .sort()
    .map((key) => {
      const bot = snapshot.bots[key]!;
      return [
        key,
        bot.state,
        bot.activity,
        bot.baseActivity,
        bot.pendingActivity ?? "",
        bot.preempted ? "1" : "0",
        bot.preemptedReason ?? "",
        bot.celebration ? `${bot.celebration.refId}:${bot.celebration.progress.toFixed(2)}` : "",
        bot.handoff
          ? `${bot.handoff.mode}:${bot.handoff.direction}:${bot.handoff.role}:${bot.handoff.progress.toFixed(2)}`
          : "",
        bot.star,
      ].join("|");
    })
    .join(";");
  return [
    snapshot.static ? "1" : "0",
    transfer ? `${transfer.id}:${transfer.progress.toFixed(2)}` : "",
    bots,
  ].join("~");
}

function nextCoordinatorBoundary(snapshot: BotMascotEventSnapshot, now: number): number | null {
  let next: number | null = null;
  const consider = (at: number | null | undefined) => {
    if (at === null || at === undefined || !Number.isFinite(at) || at <= now) return;
    if (next === null || at < next) next = at;
  };
  if (snapshot.starTransfer !== null) {
    consider(snapshot.starTransfer.startedAtMs + snapshot.starTransfer.durationMs);
  }
  for (const bot of Object.values(snapshot.bots)) {
    if (bot.celebration !== null) {
      consider(bot.celebration.startedAtMs + bot.celebration.durationMs);
    }
    if (bot.handoff !== null) {
      consider(bot.handoff.startedAtMs + bot.handoff.durationMs);
    }
    if (bot.pendingActivity !== null) {
      consider(snapshot.atMs + bot.dwellRemainingMs);
    }
  }
  return next;
}

/**
 * Owns one BotMascotEventCoordinator for a mounted surface. The first render hydrates the
 * current snapshot as static history; later observations dispatch live events, and a single
 * boundary timer refreshes transient state without a continuous frame loop.
 */
export function useBotMascotEventCoordinator(
  feed: BotMascotCoordinatorFeed,
): BotMascotEventSnapshot {
  const ownerWindow = useOwnerWindow();
  const [store, setStore] = useState<CoordinatorStore>(() =>
    createCoordinatorStore(feed, Date.now()),
  );
  const environmentKey = coordinatorEnvironmentKey(feed);
  const coordinator = store.coordinator;
  const feedKey = JSON.stringify({
    environmentKey,
    enabled: feed.enabled !== false,
    reducedMotion: feed.reducedMotion === true,
    environmentId: feed.environmentId ?? null,
    hydrateKey: feed.hydrateKey ?? "",
    bots: (feed.bots ?? []).map((bot) => [
      bot.environmentId ?? "",
      bot.botId,
      bot.state ?? "idle",
      bot.activity ?? "focus",
      bot.visible ?? null,
    ]),
    visibleAvatars: feed.visibleAvatars ?? null,
    events: feed.events ?? [],
  });
  const applyFeed = useEffectEvent(() => {
    if (feed.enabled === false) return;
    const now = Date.now();
    if (store.environmentKey !== environmentKey) {
      setStore(createCoordinatorStore(feed, now));
      return;
    }
    coordinator.setReducedMotion(feed.reducedMotion === true);
    coordinator.setVisibleAvatars(feed.visibleAvatars ?? null);
    for (const event of feed.events ?? []) {
      coordinator.dispatch({ ...event, atMs: Math.max(event.atMs, now) });
    }
    const nextSnapshot = coordinator.snapshot(now);
    setStore((current) => {
      if (current.coordinator !== coordinator) return current;
      if (snapshotSignature(current.snapshot) === snapshotSignature(nextSnapshot)) {
        return current;
      }
      return { ...current, snapshot: nextSnapshot };
    });
  });

  /* oxlint-disable react/set-state-in-effect, react/exhaustive-effect-dependencies, t3code/no-unreasoned-state-sync -- synchronizes the external event coordinator with newly observed feed changes while mounted */
  useEffect(() => {
    applyFeed();
  }, [feedKey, environmentKey, coordinator, ownerWindow]);
  /* oxlint-enable react/set-state-in-effect, react/exhaustive-effect-dependencies, t3code/no-unreasoned-state-sync */

  const snapshot = store.snapshot;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules one boundary timer while a handoff, celebration or dwell is active
  useEffect(() => {
    if (feed.enabled === false || snapshot.static) return;
    if (typeof ownerWindow.setTimeout !== "function") return;
    const now = Date.now();
    const boundary = nextCoordinatorBoundary(snapshot, now);
    if (boundary === null) return;
    const delay = Math.max(1, boundary - now) + 8;
    const timer = ownerWindow.setTimeout(() => {
      const at = Date.now();
      const nextSnapshot = coordinator.snapshot(at);
      setStore((current) => {
        if (current.coordinator !== coordinator) return current;
        if (snapshotSignature(current.snapshot) === snapshotSignature(nextSnapshot)) {
          return current;
        }
        return { ...current, snapshot: nextSnapshot };
      });
    }, delay);
    return () => {
      if (typeof ownerWindow.clearTimeout === "function") {
        ownerWindow.clearTimeout(timer);
      }
    };
  }, [coordinator, feed.enabled, ownerWindow, snapshot]);

  return snapshot;
}

interface ReducedMotionStore {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly getSnapshot: () => boolean;
}

const reducedMotionStores = new WeakMap<Window, ReducedMotionStore>();

function reducedMotionStoreFor(view: Window): ReducedMotionStore {
  const existing = reducedMotionStores.get(view);
  if (existing !== undefined) return existing;
  const listeners = new Set<() => void>();
  let query: MediaQueryList | null = null;
  const openQuery = () => {
    if (query === null && typeof view.matchMedia === "function") {
      query = view.matchMedia("(prefers-reduced-motion: reduce)");
      if (typeof query.addEventListener === "function") {
        query.addEventListener("change", () => {
          for (const listener of listeners) listener();
        });
      } else if (typeof query.addListener === "function") {
        query.addListener(() => {
          for (const listener of listeners) listener();
        });
      }
    }
    return query;
  };
  const store: ReducedMotionStore = {
    subscribe(onChange) {
      if (typeof view.matchMedia !== "function") return () => undefined;
      openQuery();
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    getSnapshot() {
      if (typeof view.matchMedia !== "function") return false;
      return openQuery()?.matches ?? false;
    },
  };
  reducedMotionStores.set(view, store);
  return store;
}

function getServerReducedMotionSnapshot(): boolean {
  return false;
}

export function useBotMascotReducedMotion(): boolean {
  const ownerWindow = useOwnerWindow();
  const store = reducedMotionStoreFor(ownerWindow);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, getServerReducedMotionSnapshot);
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(-1, value));
}

function eyeStrokeWidth(shape: BotMascotShape): number {
  return Math.max(2.2, shape.eyeH * 0.17);
}

function renderEye(
  kind: BotMascotEyeKind,
  eye: BotMascotEyeFrame,
  shape: BotMascotShape,
  frameShowGlint: boolean,
  key: string,
): ReactElement {
  const width = shape.eyeW;
  const height = shape.eyeH;
  const fill = "var(--bm-eye)";
  const stroke = eyeStrokeWidth(shape);
  const glint = frameShowGlint ? (
    <circle
      cx={-width * 0.2}
      cy={-height * 0.24}
      r={Math.max(1.1, width * 0.17)}
      fill="var(--bm-glint)"
      opacity={0.86}
    />
  ) : null;
  let eyeShape: ReactElement;
  switch (kind) {
    case "arc-up":
      eyeShape = (
        <path
          d={`M ${-width / 2} ${height * 0.12} Q 0 ${-height * 0.48} ${width / 2} ${height * 0.12}`}
          fill="none"
          stroke={fill}
          strokeWidth={stroke}
          strokeLinecap="round"
        />
      );
      break;
    case "focused":
      eyeShape = (
        <>
          <rect
            x={-width / 2}
            y={-height * 0.38}
            width={width}
            height={height * 0.78}
            rx={width / 2}
            fill={fill}
          />
          {glint}
        </>
      );
      break;
    case "half-lid":
      eyeShape = (
        <>
          <path
            d={`M ${-width / 2} 0 A ${width / 2} ${height / 2} 0 0 0 ${width / 2} 0 Z`}
            fill={fill}
          />
          <path
            d={`M ${-width / 2} 0 H ${width / 2}`}
            stroke={fill}
            strokeWidth={Math.max(1.8, stroke * 0.7)}
            strokeLinecap="round"
          />
        </>
      );
      break;
    case "alert-round":
      eyeShape = (
        <>
          <ellipse cx={0} cy={0} rx={width * 0.62} ry={height * 0.58} fill={fill} />
          {glint}
        </>
      );
      break;
    case "caret":
      eyeShape = (
        <path
          d={`M ${-width / 2} ${height * 0.1} Q 0 ${-height * 0.45} ${width / 2} ${height * 0.1}`}
          fill="none"
          stroke={fill}
          strokeWidth={stroke}
          strokeLinecap="round"
        />
      );
      break;
    case "chevron-x": {
      const inward = eye.side === "near" ? 1 : -1;
      eyeShape = (
        <path
          d={`M ${-width * 0.34 * inward} ${-height * 0.36} L ${width * 0.28 * inward} 0 L ${-width * 0.34 * inward} ${height * 0.36}`}
          fill="none"
          stroke={fill}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
      break;
    }
    case "dash":
      eyeShape = (
        <path
          d={`M ${-width / 2} 0 H ${width / 2}`}
          fill="none"
          stroke={fill}
          strokeWidth={stroke}
          strokeLinecap="round"
        />
      );
      break;
    case "capsule":
    default:
      eyeShape = (
        <>
          <rect
            x={-width / 2}
            y={-height / 2}
            width={width}
            height={height}
            rx={width / 2}
            fill={fill}
          />
          {glint}
        </>
      );
      break;
  }
  return (
    <g
      key={key}
      className={`bm-mascot__eye bm-mascot__eye--${eye.side}`}
      transform={`translate(${eye.x} ${eye.y}) scale(${eye.scaleX} 1)`}
    >
      {eyeShape}
    </g>
  );
}

function renderBlush(shape: BotMascotShape, opacity: number): ReactElement | null {
  if (!(opacity > 0)) return null;
  const nearX = 64 - shape.eyeGap - 1.8;
  const farX = 64 + shape.eyeGap + 1.8;
  const cy = shape.eyeY + 8.2;
  return (
    <g className="bm-mascot__blush" data-testid="bot-mascot-blush" opacity={opacity}>
      <ellipse cx={nearX} cy={cy} rx={5.2} ry={3} fill="var(--bm-blush)" />
      <ellipse cx={farX} cy={cy} rx={5.2} ry={3} fill="var(--bm-blush)" />
    </g>
  );
}

function renderPip(shape: BotMascotShape, state: BotMascotState): ReactElement | null {
  const pipColor =
    state === "failed"
      ? "#e4576a"
      : state === "needs-you"
        ? "#f6a723"
        : state === "done"
          ? "#1fa77e"
          : null;
  if (pipColor === null) return null;
  return (
    <circle
      className="bm-mascot__pip"
      cx={shape.pip.x}
      cy={shape.pip.y}
      r={3.5}
      fill={pipColor}
      stroke="var(--bm-cutout)"
      strokeWidth={1.6}
      opacity={0.92}
    />
  );
}

export function BotMascot({
  botId,
  mascot,
  appearance,
  name,
  status,
  needsYou,
  working,
  failed,
  waiting,
  done,
  greeting,
  state,
  stateInput,
  activity,
  handoffHint,
  celebrating,
  starTransferring,
  size = DEFAULT_BOT_MASCOT_SIZE,
  badge = false,
  badgeTone,
  allowPointerGaze = false,
  reducedMotion,
  className,
  label,
}: BotMascotProps): ReactElement {
  const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const ownerWindow = useOwnerWindow();
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const coordinatorLookup = use(BotMascotCoordinatorContext);
  const reducedMotionStore = reducedMotionStoreFor(ownerWindow);
  const systemReducedMotion = useSyncExternalStore(
    reducedMotionStore.subscribe,
    reducedMotionStore.getSnapshot,
    getServerReducedMotionSnapshot,
  );
  const [gaze, setGaze] = useState<{ readonly yaw: number; readonly pitch: number }>(() => ({
    yaw: DEFAULT_BOT_MASCOT_YAW,
    pitch: DEFAULT_BOT_MASCOT_PITCH,
  }));
  const [ambientActive, setAmbientActive] = useState(false);
  const [blinking, setBlinking] = useState(false);
  const seedText = botId ?? name ?? (mascot?.trim() || "bot");
  const resolvedAppearance = appearance ?? parseBotMascot(mascot, seedText);
  const resolvedState: BotMascotState =
    state ??
    (stateInput !== undefined
      ? resolveBotMascotState(stateInput)
      : botMascotStateFromSummary({
          status,
          needsYou,
          working,
          failed,
          waiting,
          done,
          greeting,
        }));
  const resolvedSize = Number.isFinite(size) ? Math.max(0, size) : DEFAULT_BOT_MASCOT_SIZE;
  const isReducedMotion = reducedMotion === true || systemReducedMotion;
  const coordinatorEnvironmentId = coordinatorLookup?.environmentId ?? null;
  const coordinatorBot =
    coordinatorEnvironmentId !== null &&
    coordinatorLookup?.snapshot !== null &&
    coordinatorLookup?.snapshot !== undefined &&
    botId !== undefined &&
    botId.length > 0
      ? (coordinatorLookup.snapshot.bots[botMascotAvatarKey(coordinatorEnvironmentId, botId)] ??
        null)
      : null;
  const resolvedHandoffHint: BotMascotHandoffHint | null =
    handoffHint !== undefined ? handoffHint : (coordinatorBot?.handoff ?? null);
  const resolvedCelebrating: boolean =
    celebrating !== undefined
      ? celebrating
      : coordinatorBot?.celebration !== null && coordinatorBot?.celebration !== undefined;
  const resolvedStarTransferring: "outbound" | "inbound" | null =
    starTransferring !== undefined
      ? starTransferring
      : coordinatorBot !== null
        ? botMascotStarTransferringFromStar(coordinatorBot.star)
        : null;
  const transferActivity: BotMascotActivity | null =
    resolvedHandoffHint !== null
      ? resolvedHandoffHint.direction === "to-worker"
        ? "dispatching"
        : "reporting"
      : resolvedStarTransferring === "outbound"
        ? "dispatching"
        : resolvedStarTransferring === "inbound"
          ? "reporting"
          : null;
  const lookupActivity = coordinatorBot?.activity;
  const baseActivity: BotMascotActivity =
    activity ??
    (lookupActivity !== undefined && lookupActivity !== "focus" ? lookupActivity : "focus");
  const resolvedActivity = transferActivity ?? baseActivity;
  const isBlockingState =
    resolvedState === "paused" || resolvedState === "failed" || resolvedState === "needs-you";
  const displayState: BotMascotState = resolvedCelebrating
    ? isBlockingState
      ? resolvedState
      : "done"
    : (resolvedStarTransferring !== null || resolvedHandoffHint !== null) && !isBlockingState
      ? "working"
      : resolvedState;
  const localHintActive = resolvedHandoffHint?.mode === "local-hint";
  const effectiveYaw = clampUnit(
    gaze.yaw +
      (localHintActive ? (resolvedHandoffHint.direction === "to-worker" ? 0.55 : -0.55) : 0),
  );
  const personality = resolveBotMascotPersonality(botId);
  const frame = resolveBotMascotFrame({
    appearance: resolvedAppearance,
    state: displayState,
    size: resolvedSize,
    yaw: effectiveYaw,
    pitch: gaze.pitch,
    reducedMotion: isReducedMotion,
    activity: resolvedActivity,
    botId,
    material: resolvedAppearance.kind,
    allowBlush: true,
  });
  const shape = frame.shape;
  const glaze = frame.glaze;
  const isPlush = frame.material === "plush" && resolvedAppearance.customEmoji === undefined;
  const plushSrc = isPlush ? getBotMascotPlushAssetUrl(shape.id, glaze.id) : null;
  const bodyGradientId = `bm-body-${generatedId}`;
  const clipId = `bm-clip-${generatedId}`;
  const pointerGazeActive = allowPointerGaze && frame.allowPointerGaze;
  const blush = renderBlush(shape, frame.blushOpacity);
  const pip = renderPip(shape, frame.state);
  const handoffDurationMs = resolvedHandoffHint?.durationMs ?? 900;
  const handoffDelayMs =
    resolvedHandoffHint === null
      ? 0
      : -Math.max(0, Math.min(1, resolvedHandoffHint.progress)) * resolvedHandoffHint.durationMs +
        resolvedHandoffHint.reactionDelayMs;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps pointer gaze in step with the owner window's pointermove while mounted and visible
  useEffect(() => {
    if (
      !pointerGazeActive ||
      !ambientActive ||
      typeof ownerWindow.requestAnimationFrame !== "function"
    ) {
      return;
    }
    let raf = 0;
    let pending = false;
    let nextYaw = DEFAULT_BOT_MASCOT_YAW;
    let nextPitch = DEFAULT_BOT_MASCOT_PITCH;
    const onPointerMove = (event: PointerEvent) => {
      const node = rootRef.current;
      if (node === null) return;
      const rect = node.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      nextYaw = clampUnit((event.clientX - centerX) / (rect.width * 2.4 + 110));
      nextPitch = clampUnit((event.clientY - centerY) / (rect.height * 2.4 + 110));
      if (pending) return;
      pending = true;
      raf = ownerWindow.requestAnimationFrame(() => {
        pending = false;
        setGaze({ yaw: nextYaw, pitch: nextPitch });
      });
    };
    ownerWindow.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      if (typeof ownerWindow.removeEventListener === "function") {
        ownerWindow.removeEventListener("pointermove", onPointerMove);
      }
      if (raf !== 0 && typeof ownerWindow.cancelAnimationFrame === "function") {
        ownerWindow.cancelAnimationFrame(raf);
      }
    };
  }, [pointerGazeActive, ambientActive, ownerWindow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses ambient motion while the mascot is offscreen or the owner window is unfocused
  useEffect(() => {
    if (!frame.allowMotion) return;
    const node = rootRef.current;
    const doc = ownerWindow.document;
    if (
      node === null ||
      doc === undefined ||
      typeof ownerWindow.addEventListener !== "function" ||
      typeof doc.addEventListener !== "function" ||
      typeof doc.removeEventListener !== "function"
    ) {
      return;
    }
    let visible = true;
    let focused = true;
    const update = () => setAmbientActive(visible && focused);
    const IntersectionObserverCtor = (
      ownerWindow as unknown as {
        readonly IntersectionObserver?: typeof IntersectionObserver;
      }
    ).IntersectionObserver;
    const observer =
      typeof IntersectionObserverCtor === "function"
        ? new IntersectionObserverCtor(
            (entries: IntersectionObserverEntry[]) => {
              visible = entries.some((entry) => entry.isIntersecting);
              update();
            },
            { rootMargin: "48px" },
          )
        : null;
    observer?.observe(node);
    const syncFocus = () => {
      focused =
        doc.visibilityState !== "hidden" &&
        doc.hidden !== true &&
        (typeof doc.hasFocus !== "function" || doc.hasFocus());
      update();
    };
    syncFocus();
    ownerWindow.addEventListener("focus", syncFocus);
    ownerWindow.addEventListener("blur", syncFocus);
    doc.addEventListener("visibilitychange", syncFocus);
    return () => {
      observer?.disconnect();
      if (typeof ownerWindow.removeEventListener === "function") {
        ownerWindow.removeEventListener("focus", syncFocus);
        ownerWindow.removeEventListener("blur", syncFocus);
      }
      doc.removeEventListener("visibilitychange", syncFocus);
    };
  }, [frame.allowMotion, ownerWindow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives one-shot idle blinks from an owner-window timer while visible and focused
  useEffect(() => {
    if (!ambientActive || !frame.allowBlink || !frame.allowMotion) return;
    if (typeof ownerWindow.setTimeout !== "function") return;
    let blinkTimer: number | null = null;
    let clearTimer: number | null = null;
    const scheduleNext = () => {
      blinkTimer = ownerWindow.setTimeout(() => {
        blinkTimer = null;
        setBlinking(true);
        clearTimer = ownerWindow.setTimeout(() => {
          clearTimer = null;
          setBlinking(false);
          scheduleNext();
        }, 580);
      }, personality.blinkIntervalMs);
    };
    scheduleNext();
    return () => {
      if (blinkTimer !== null && typeof ownerWindow.clearTimeout === "function") {
        ownerWindow.clearTimeout(blinkTimer);
      }
      if (clearTimer !== null && typeof ownerWindow.clearTimeout === "function") {
        ownerWindow.clearTimeout(clearTimer);
      }
      setBlinking(false);
    };
  }, [
    ambientActive,
    frame.allowBlink,
    frame.allowMotion,
    ownerWindow,
    personality.blinkIntervalMs,
  ]);

  const tone: BotMascotBadgeTone = badgeTone ?? frame.badgeTone;
  const showBadge = badge && tone !== "none";
  const style = {
    "--bm-size": `${frame.size}px`,
    "--bm-pose-x": `${frame.bodyOffsetX}px`,
    "--bm-pose-y": `${frame.bodyOffsetY}px`,
    "--bm-pose-r": `${frame.bodyTiltDeg}deg`,
    "--bm-pose-x-pct": `${(frame.bodyOffsetX / 128) * 100}%`,
    "--bm-pose-y-pct": `${(frame.bodyOffsetY / 128) * 100}%`,
    "--bm-face-x": `${frame.faceOffsetX}px`,
    "--bm-face-y": `${frame.faceOffsetY}px`,
    "--bm-face-r": `${frame.faceTiltDeg}deg`,
    "--bm-near": frame.nearScaleX,
    "--bm-far": frame.farScaleX,
    "--bm-handoff-duration": `${handoffDurationMs}ms`,
    "--bm-handoff-delay": `${handoffDelayMs}ms`,
    "--bm-light": glaze.light,
    "--bm-mid": glaze.mid,
    "--bm-shadow": glaze.shadow,
    "--bm-dark-light": glaze.dark.light,
    "--bm-dark-mid": glaze.dark.mid,
    "--bm-dark-shadow": glaze.dark.shadow,
    "--bm-eye-light": glaze.eye,
    "--bm-eye-dark": glaze.eye,
    "--bm-ground-light": glaze.ground,
    "--bm-ground-dark": glaze.dark.ground,
  } as CSSProperties;
  const classes = [
    "bm-mascot",
    `bm-mascot--material-${frame.material}`,
    frame.material === "plush" ? "bm-mascot--plush" : "",
    `bm-mascot--state-${frame.state}`,
    frame.size >= 60 ? "bm-mascot--lg" : frame.size >= 30 ? "bm-mascot--md" : "bm-mascot--sm",
    frame.size <= 24 ? "bm-mascot--compact" : "",
    frame.allowMotion ? "" : "bm-mascot--still",
    frame.allowMotion && !ambientActive ? "bm-mascot--inactive" : "",
    frame.allowBlink ? "bm-mascot--blink" : "",
    ambientActive && frame.allowMotion ? "bm-mascot--ambient" : "",
    blinking && ambientActive && frame.allowBlink && frame.allowMotion ? "bm-mascot--blinking" : "",
    resolvedCelebrating ? "bm-mascot--celebrating" : "",
    resolvedHandoffHint !== null ? `bm-mascot--handoff-${resolvedHandoffHint.mode}` : "",
    resolvedStarTransferring !== null ? `bm-mascot--star-${resolvedStarTransferring}` : "",
    pointerGazeActive ? "bm-mascot--live" : "",
    className ?? "",
  ]
    .filter((entry) => entry.length > 0)
    .join(" ");

  return (
    <span
      ref={rootRef}
      className={classes}
      style={style}
      role={label !== undefined ? "img" : undefined}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      data-bot-mascot-state={frame.state}
      data-bot-mascot-material={frame.material}
      data-bot-mascot-activity={frame.activity}
      data-bot-mascot-handoff={resolvedHandoffHint?.mode}
      data-bot-mascot-star={resolvedStarTransferring ?? undefined}
      data-bot-mascot-celebrating={resolvedCelebrating ? "true" : undefined}
      data-bot-mascot-shape={shape.id}
      data-bot-mascot-glaze={glaze.id}
      data-bot-mascot-size={frame.size}
      data-bot-mascot-emoji={resolvedAppearance.customEmoji}
    >
      <span className="bm-mascot__inner">
        {resolvedAppearance.customEmoji !== undefined ? (
          <span className="bm-mascot__emoji" aria-hidden="true">
            {resolvedAppearance.customEmoji}
          </span>
        ) : isPlush && plushSrc !== null ? (
          <>
            <svg
              className="bm-mascot__svg bm-mascot__svg--backdrop"
              viewBox={shape.viewBox}
              aria-hidden="true"
              focusable="false"
            >
              <ellipse
                className="bm-mascot__halo"
                cx={shape.groundHalo.cx}
                cy={shape.groundHalo.cy}
                rx={shape.groundHalo.rx}
                ry={shape.groundHalo.ry}
                fill="var(--bm-c-light)"
                opacity={0.18}
              />
              <ellipse
                className="bm-mascot__ground"
                cx={shape.groundShadow.cx}
                cy={shape.groundShadow.cy}
                rx={shape.groundShadow.rx}
                ry={shape.groundShadow.ry}
                fill="var(--bm-ground)"
              />
            </svg>
            <span className="bm-mascot__plush-pose">
              <img
                className="bm-mascot__plush"
                src={plushSrc}
                alt=""
                aria-hidden="true"
                draggable={false}
                decoding="async"
              />
              <svg
                className="bm-mascot__svg bm-mascot__svg--overlay"
                viewBox={shape.viewBox}
                aria-hidden="true"
                focusable="false"
              >
                <g className="bm-mascot__face">
                  <g className="bm-mascot__eyes">
                    {renderEye(frame.eyeKind, frame.nearEye, shape, frame.showGlint, "near-eye")}
                    {renderEye(frame.eyeKind, frame.farEye, shape, frame.showGlint, "far-eye")}
                  </g>
                  {blush}
                </g>
                {pip}
              </svg>
            </span>
          </>
        ) : (
          <svg
            className="bm-mascot__svg"
            viewBox={shape.viewBox}
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <radialGradient id={bodyGradientId} cx="36%" cy="27%" r="80%">
                <stop offset="0%" stopColor="var(--bm-c-light)" />
                <stop offset="54%" stopColor="var(--bm-c-mid)" />
                <stop offset="100%" stopColor="var(--bm-c-shadow)" />
              </radialGradient>
              <clipPath id={clipId}>
                <path d={shape.bodyPath} />
              </clipPath>
            </defs>
            <ellipse
              className="bm-mascot__halo"
              cx={shape.groundHalo.cx}
              cy={shape.groundHalo.cy}
              rx={shape.groundHalo.rx}
              ry={shape.groundHalo.ry}
              fill="var(--bm-c-light)"
              opacity={0.18}
            />
            <ellipse
              className="bm-mascot__ground"
              cx={shape.groundShadow.cx}
              cy={shape.groundShadow.cy}
              rx={shape.groundShadow.rx}
              ry={shape.groundShadow.ry}
              fill="var(--bm-ground)"
            />
            <g className="bm-mascot__pose">
              {shape.earPaths?.map((path) => (
                <path key={path} d={path} fill={`url(#${bodyGradientId})`} />
              ))}
              <path
                className="bm-mascot__body"
                d={shape.bodyPath}
                fill={`url(#${bodyGradientId})`}
              />
              <g clipPath={`url(#${clipId})`}>
                <path
                  className="bm-mascot__highlight"
                  d={shape.highlightPath}
                  fill="var(--bm-c-light)"
                  opacity={shape.highlightOpacity}
                />
                <path
                  className="bm-mascot__inner-shadow"
                  d={shape.innerShadowPath}
                  fill="var(--bm-c-shadow)"
                  opacity={shape.innerShadowOpacity}
                />
                {shape.seamPath !== undefined ? (
                  <path
                    d={shape.seamPath}
                    fill="none"
                    stroke="var(--bm-c-shadow)"
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    opacity={0.32}
                  />
                ) : null}
                <path
                  className="bm-mascot__specular"
                  d={shape.specularPath}
                  fill="none"
                  stroke="var(--bm-c-light)"
                  strokeWidth={2.6}
                  strokeLinecap="round"
                  opacity={0.55}
                />
              </g>
              <g className="bm-mascot__face">
                <g className="bm-mascot__eyes">
                  {renderEye(frame.eyeKind, frame.nearEye, shape, frame.showGlint, "near-eye")}
                  {renderEye(frame.eyeKind, frame.farEye, shape, frame.showGlint, "far-eye")}
                </g>
                {blush}
              </g>
              {pip}
            </g>
          </svg>
        )}
        {resolvedStarTransferring !== null && !isReducedMotion ? (
          <span
            className="bm-mascot__star-transfer"
            data-direction={resolvedStarTransferring}
            aria-hidden="true"
          >
            <svg viewBox="0 0 16 16" focusable="false">
              <path
                d="M8 1.2C8.7 4.2 9.1 5 12.8 8C9.1 11 8.7 11.8 8 14.8C7.3 11.8 6.9 11 3.2 8C6.9 5 7.3 4.2 8 1.2Z"
                fill="var(--bm-spark)"
              />
            </svg>
          </span>
        ) : null}
      </span>
      {showBadge ? (
        <span
          className="bm-mascot__badge"
          data-tone={tone}
          data-testid="bot-mascot-badge"
          aria-hidden="true"
        />
      ) : null}
    </span>
  );
}
