/* oxlint-disable shadcn/no-unknown-classes -- mascot classes are defined in BotMascot.css. */
import {
  CHAOS_BRAND_MASCOT_SPARK,
  DEFAULT_BOT_MASCOT_PITCH,
  DEFAULT_BOT_MASCOT_YAW,
  botMascotAvatarKey,
  isBrandStarCMascot,
  parseBotMascot,
  resolveBotMascotActivityFromTurnItem,
  resolveBotMascotFrame,
  resolveBotMascotPersonality,
  resolveBotMascotState,
  type BotMascotActivity,
  type BotMascotAppearance,
  type BotMascotBadgeTone,
  type BotMascotEvent,
  type BotMascotEventCoordinatorOptions,
  type BotMascotEventSnapshot,
  type BotMascotEyeFrame,
  type BotMascotEyeKind,
  type BotMascotGlazeId,
  type BotMascotHandoffHint,
  type BotMascotMaterial,
  type BotMascotObservedAction,
  type BotMascotShape,
  type BotMascotShapeId,
  type BotMascotStarTransfer,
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
  type ReactNode,
} from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { getBotMascotPlushAssetUrl } from "./botMascotPlushAssets";
import { ChaosBrandMascot, type ChaosBrandMascotEyeMood } from "./ChaosBrandMascot";

import "./BotMascot.css";

export {
  buildBotMascotObservedEvents,
  type BotMascotObservedAction,
  type BotMascotObservedComment,
  type BotMascotObservedEventsInput,
  type BotMascotObservedItem,
  type BotMascotObservedWait,
  type BotMascotObservedWorker,
  type BuildBotMascotObservedEventsInput,
} from "@t3tools/client-runtime/bots";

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
    case "poop":
      return gt`Swirl Poop`;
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
  /** Coordinator avatar id for this instance; defaults to botId. Workers pass `worker:<workerId>`. */
  readonly avatarId?: string | undefined;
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

export interface BotMascotWorkerActionCorrelation {
  readonly itemId: string | null;
  readonly delegationId: string | null;
  readonly dispatchRefId: string | null;
}

/**
 * Correlates worker action traces by workerId so observed worker rows carry the stable delegation
 * and dispatch ids their reports are attributed to.
 */
export function botMascotWorkerActionCorrelation(
  actions: ReadonlyArray<BotMascotObservedAction> | null | undefined,
): ReadonlyMap<string, BotMascotWorkerActionCorrelation> {
  const ordered = [...(actions ?? [])]
    .map((action, index) => ({ action, index, time: actionTimeMs(action) }))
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

function actionTimeMs(action: BotMascotObservedAction): number {
  const raw = action.updatedAt ?? action.createdAt ?? "";
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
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
    const feedEnvironmentId = feed.environmentId?.trim() ?? "";
    coordinator.syncBots(
      (feed.bots ?? []).map((bot) => ({
        environmentId: bot.environmentId?.trim() || feedEnvironmentId,
        botId: bot.botId,
        state: bot.state ?? "idle",
        activity: bot.activity ?? "focus",
        ...(bot.visible === undefined ? {} : { visible: bot.visible }),
      })),
      now,
    );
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

export type BotMascotTransferPhase = "gaze" | "anticipation" | "flight" | "catch";

export interface BotMascotTransferGaze {
  readonly yaw: number;
  readonly pitch: number;
}

export interface BotMascotTransferFlightView {
  readonly id: string;
  readonly direction: "to-worker" | "to-main";
  readonly fromBotId: string;
  readonly toBotId: string;
  readonly phase: BotMascotTransferPhase;
  readonly senderGaze: BotMascotTransferGaze;
  readonly receiverGaze: BotMascotTransferGaze;
}

export interface BotMascotTransferLocalHint {
  readonly avatarId: string;
  readonly direction: "to-worker" | "to-main";
  readonly refId: string;
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly progress: number;
}

interface BotMascotTransferFlight extends BotMascotTransferFlightView {
  readonly startX: number;
  readonly startY: number;
  readonly endX: number;
  readonly endY: number;
  readonly controlX: number;
  readonly controlY: number;
  readonly durationMs: number;
}

interface BotMascotTransferRegistration {
  readonly element: HTMLElement;
  readonly ownerWindow: Window | null;
  readonly avatarId: string;
  readonly isBrandStarC: boolean;
  readonly anchorRatio: { readonly x: number; readonly y: number } | null;
}

interface BotMascotTransferRegistry {
  readonly register: (entry: BotMascotTransferRegistration) => () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly list: () => ReadonlyArray<BotMascotTransferRegistration>;
}

interface BotMascotTransferContextValue {
  readonly registry: BotMascotTransferRegistry;
  readonly transfer: {
    readonly id: string;
    readonly direction: "to-worker" | "to-main";
    readonly fromBotId: string;
    readonly toBotId: string;
  } | null;
  readonly flight: BotMascotTransferFlightView | null;
  readonly localHint: BotMascotTransferLocalHint | null;
}

const BotMascotTransferContext = createContext<BotMascotTransferContextValue | null>(null);

const BOT_MASCOT_STAR_C_ANCHOR_RATIO = {
  x: CHAOS_BRAND_MASCOT_SPARK.x / 100,
  y: CHAOS_BRAND_MASCOT_SPARK.y / 100,
} as const;

const BOT_MASCOT_TRANSFER_GAZE_END_MS = 120;
const BOT_MASCOT_TRANSFER_ANTICIPATION_END_MS = 240;
const BOT_MASCOT_TRANSFER_FLIGHT_END_MS = 720;
const BOT_MASCOT_TRANSFER_TOTAL_MS = 900;

function createBotMascotTransferRegistry(): BotMascotTransferRegistry {
  const entries = new Set<BotMascotTransferRegistration>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    register(entry) {
      entries.add(entry);
      notify();
      return () => {
        if (entries.delete(entry)) notify();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    list() {
      return [...entries];
    },
  };
}

interface RectBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function hasRectArea(rect: { readonly width: number; readonly height: number }): boolean {
  return (
    Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0
  );
}

function intersectBounds(left: RectBounds, right: RectBounds): RectBounds | null {
  const nextLeft = Math.max(left.left, right.left);
  const nextTop = Math.max(left.top, right.top);
  const nextRight = Math.min(left.right, right.right);
  const nextBottom = Math.min(left.bottom, right.bottom);
  if (!(nextRight > nextLeft && nextBottom > nextTop)) return null;
  return { left: nextLeft, top: nextTop, right: nextRight, bottom: nextBottom };
}

function visibleRectInContainer(
  entry: BotMascotTransferRegistration,
  container: HTMLElement,
  containerRect: DOMRect,
  viewportRect: RectBounds,
): DOMRect | null {
  const element = entry.element;
  if (!element.isConnected) return null;
  if (entry.ownerWindow !== container.ownerDocument.defaultView) return null;
  if (!container.contains(element)) return null;
  const rect = element.getBoundingClientRect();
  if (!hasRectArea(rect)) return null;
  const containerClip = intersectBounds(containerRect, viewportRect);
  if (containerClip === null) return null;
  let clip = containerClip;
  let ancestor = element.parentElement;
  while (ancestor !== null && ancestor !== container) {
    const style = ancestor.ownerDocument.defaultView?.getComputedStyle(ancestor);
    const overflow = `${style?.overflow ?? ""} ${style?.overflowX ?? ""} ${style?.overflowY ?? ""}`;
    if (/(auto|scroll|hidden|clip)/.test(overflow)) {
      const ancestorRect = ancestor.getBoundingClientRect();
      if (!hasRectArea(ancestorRect)) return null;
      const next = intersectBounds(clip, ancestorRect);
      if (next === null) return null;
      clip = next;
    }
    ancestor = ancestor.parentElement;
  }
  return intersectBounds(clip, rect) === null ? null : rect;
}

function anchorPointInContainer(
  entry: BotMascotTransferRegistration,
  ownRect: DOMRect,
  partnerRect: DOMRect,
  containerRect: DOMRect,
): { readonly x: number; readonly y: number } {
  let ratioX = entry.anchorRatio?.x ?? 0.5;
  let ratioY = entry.anchorRatio?.y ?? 0.5;
  if (entry.anchorRatio === null) {
    const ownCenterX = ownRect.left + ownRect.width / 2;
    const ownCenterY = ownRect.top + ownRect.height / 2;
    const partnerCenterX = partnerRect.left + partnerRect.width / 2;
    const partnerCenterY = partnerRect.top + partnerRect.height / 2;
    const deltaX = partnerCenterX - ownCenterX;
    const deltaY = partnerCenterY - ownCenterY;
    const length = Math.hypot(deltaX, deltaY);
    if (length > 0) {
      ratioX = 0.5 + (deltaX / length) * 0.42;
      ratioY = 0.5 + (deltaY / length) * 0.42;
    }
  }
  return {
    x: ownRect.left - containerRect.left + ownRect.width * ratioX,
    y: ownRect.top - containerRect.top + ownRect.height * ratioY,
  };
}

interface BotMascotTransferGeometry {
  readonly sender: BotMascotTransferRegistration;
  readonly receiver: BotMascotTransferRegistration;
  readonly senderRect: DOMRect;
  readonly receiverRect: DOMRect;
  readonly startX: number;
  readonly startY: number;
  readonly endX: number;
  readonly endY: number;
  readonly controlX: number;
  readonly controlY: number;
  readonly senderGaze: BotMascotTransferGaze;
  readonly receiverGaze: BotMascotTransferGaze;
}

interface BotMascotTransferVisibility {
  readonly geometry: BotMascotTransferGeometry | null;
  readonly sender: BotMascotTransferRegistration | null;
  readonly receiver: BotMascotTransferRegistration | null;
}

function resolveTransferVisibility(
  container: HTMLElement,
  registry: BotMascotTransferRegistry,
  fromBotId: string,
  toBotId: string,
): BotMascotTransferVisibility {
  const empty: BotMascotTransferVisibility = { geometry: null, sender: null, receiver: null };
  if (fromBotId === toBotId) return empty;
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  if (win === null) return empty;
  if (doc.visibilityState === "hidden" || doc.hidden === true) return empty;
  const containerRect = container.getBoundingClientRect();
  if (!hasRectArea(containerRect)) return empty;
  const viewportRect: RectBounds = {
    left: 0,
    top: 0,
    right: win.innerWidth > 0 ? win.innerWidth : containerRect.right,
    bottom: win.innerHeight > 0 ? win.innerHeight : containerRect.bottom,
  };
  const senderCandidates: Array<{
    readonly entry: BotMascotTransferRegistration;
    readonly rect: DOMRect;
  }> = [];
  const receiverCandidates: Array<{
    readonly entry: BotMascotTransferRegistration;
    readonly rect: DOMRect;
  }> = [];
  for (const entry of registry.list()) {
    if (entry.avatarId !== fromBotId && entry.avatarId !== toBotId) continue;
    const rect = visibleRectInContainer(entry, container, containerRect, viewportRect);
    if (rect === null) continue;
    if (entry.avatarId === fromBotId) senderCandidates.push({ entry, rect });
    if (entry.avatarId === toBotId) receiverCandidates.push({ entry, rect });
  }
  let best: {
    readonly sender: BotMascotTransferRegistration;
    readonly senderRect: DOMRect;
    readonly receiver: BotMascotTransferRegistration;
    readonly receiverRect: DOMRect;
  } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const sender of senderCandidates) {
    for (const receiver of receiverCandidates) {
      if (sender.entry.element === receiver.entry.element) continue;
      const senderCenterX = sender.rect.left + sender.rect.width / 2;
      const senderCenterY = sender.rect.top + sender.rect.height / 2;
      const receiverCenterX = receiver.rect.left + receiver.rect.width / 2;
      const receiverCenterY = receiver.rect.top + receiver.rect.height / 2;
      const distance = Math.hypot(receiverCenterX - senderCenterX, receiverCenterY - senderCenterY);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = {
          sender: sender.entry,
          senderRect: sender.rect,
          receiver: receiver.entry,
          receiverRect: receiver.rect,
        };
      }
    }
  }
  if (best === null) {
    return {
      geometry: null,
      sender: senderCandidates[0]?.entry ?? null,
      receiver: receiverCandidates[0]?.entry ?? null,
    };
  }
  const start = anchorPointInContainer(
    best.sender,
    best.senderRect,
    best.receiverRect,
    containerRect,
  );
  const end = anchorPointInContainer(
    best.receiver,
    best.receiverRect,
    best.senderRect,
    containerRect,
  );
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const distance = Math.hypot(deltaX, deltaY);
  const personality = resolveBotMascotPersonality(fromBotId);
  const deflection =
    Math.max(4, Math.min(16, personality.starDeflectionOffsetPx * 4)) *
    personality.starDeflectionSign;
  const curve = Math.max(10, Math.min(42, distance * 0.18));
  const normalX = distance > 0 ? -deltaY / distance : 0;
  const normalY = distance > 0 ? deltaX / distance : -1;
  const controlX = start.x + deltaX * 0.5 + normalX * (curve + deflection);
  const controlY = start.y + deltaY * 0.5 + normalY * (curve + deflection);
  const senderCenterX = best.senderRect.left + best.senderRect.width / 2;
  const senderCenterY = best.senderRect.top + best.senderRect.height / 2;
  const receiverCenterX = best.receiverRect.left + best.receiverRect.width / 2;
  const receiverCenterY = best.receiverRect.top + best.receiverRect.height / 2;
  const gazeLength =
    Math.hypot(receiverCenterX - senderCenterX, receiverCenterY - senderCenterY) || 1;
  const gazeX = (receiverCenterX - senderCenterX) / gazeLength;
  const gazeY = (receiverCenterY - senderCenterY) / gazeLength;
  return {
    geometry: {
      sender: best.sender,
      receiver: best.receiver,
      senderRect: best.senderRect,
      receiverRect: best.receiverRect,
      startX: start.x,
      startY: start.y,
      endX: end.x,
      endY: end.y,
      controlX,
      controlY,
      senderGaze: { yaw: clampUnit(gazeX * 0.7), pitch: clampUnit(gazeY * 0.5) },
      receiverGaze: { yaw: clampUnit(-gazeX * 0.7), pitch: clampUnit(-gazeY * 0.5) },
    },
    sender: best.sender,
    receiver: best.receiver,
  };
}

function formatTransferCoordinate(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : "0.00";
}

function BotMascotTransferLayer({
  flight,
}: {
  readonly flight: BotMascotTransferFlight | null;
}): ReactElement | null {
  if (flight === null) return null;
  const deltaX = flight.endX - flight.startX;
  const deltaY = flight.endY - flight.startY;
  const curveX = flight.controlX - (flight.startX + flight.endX) / 2;
  const curveY = flight.controlY - (flight.startY + flight.endY) / 2;
  const style = {
    "--bm-star-start-x": `${flight.startX}px`,
    "--bm-star-start-y": `${flight.startY}px`,
    "--bm-star-end-x": `${flight.endX}px`,
    "--bm-star-end-y": `${flight.endY}px`,
    "--bm-star-control-x": `${flight.controlX}px`,
    "--bm-star-control-y": `${flight.controlY}px`,
    "--bm-star-dx": `${deltaX}px`,
    "--bm-star-dy": `${deltaY}px`,
    "--bm-star-curve-x": `${curveX}px`,
    "--bm-star-curve-y": `${curveY}px`,
    "--bm-transfer-duration": `${flight.durationMs}ms`,
  } as CSSProperties;
  return (
    <span className="bm-transfer-layer" aria-hidden="true" data-bot-mascot-transfer-layer="">
      <span
        key={flight.id}
        className="bm-transfer-flight"
        data-bot-star-transfer-flight=""
        data-direction={flight.direction}
        data-from={flight.fromBotId}
        data-to={flight.toBotId}
        data-phase={flight.phase}
        data-start-x={formatTransferCoordinate(flight.startX)}
        data-start-y={formatTransferCoordinate(flight.startY)}
        data-end-x={formatTransferCoordinate(flight.endX)}
        data-end-y={formatTransferCoordinate(flight.endY)}
        style={style}
      >
        <svg viewBox="-12 -12 24 24" aria-hidden="true" focusable="false">
          <path d={CHAOS_BRAND_MASCOT_SPARK.path} fill={CHAOS_BRAND_MASCOT_SPARK.color} />
        </svg>
      </span>
    </span>
  );
}

export interface BotMascotTransferHostProps {
  readonly children?: ReactNode;
  readonly snapshot?: BotMascotEventSnapshot | null | undefined;
  readonly reducedMotion?: boolean | undefined;
  readonly environmentId?: string | null | undefined;
  /** Changes when the Bot's machine or workspace authority changes; aborts any in-flight star. */
  readonly resetKey?: string | null | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
}

export function BotMascotTransferHost({
  children,
  snapshot,
  reducedMotion = false,
  environmentId,
  resetKey,
  className,
  style,
}: BotMascotTransferHostProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [registry] = useState(createBotMascotTransferRegistry);
  const [flight, setFlight] = useState<BotMascotTransferFlight | null>(null);
  const [localHint, setLocalHint] = useState<BotMascotTransferLocalHint | null>(null);
  const flightRef = useRef<BotMascotTransferFlight | null>(null);
  const localHintRef = useRef<BotMascotTransferLocalHint | null>(null);
  const timersRef = useRef<number[]>([]);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const settledTransferIdRef = useRef<string | null>(null);
  const resolvedResetKey = resetKey ?? "";
  const resetKeyRef = useRef(resolvedResetKey);
  const starTransfer = snapshot?.starTransfer ?? null;
  const isReducedMotion = reducedMotion || snapshot?.reducedMotion === true;
  const transferId = starTransfer?.id ?? null;
  const transferDirection = starTransfer?.direction ?? null;
  const transferFromBotId = starTransfer?.fromBotId ?? null;
  const transferToBotId = starTransfer?.toBotId ?? null;
  const transferEnvironmentId = starTransfer?.environmentId ?? null;
  const transferStartedAtMs = starTransfer?.startedAtMs ?? 0;
  const transferDurationMs = starTransfer?.durationMs ?? BOT_MASCOT_TRANSFER_TOTAL_MS;
  const transferProgress = starTransfer?.progress ?? 0;

  /* oxlint-disable t3code/no-unreasoned-state-sync -- synchronizes the workspace-scoped DOM flight with the coordinator's live star transfer and its abort events */
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const win = container.ownerDocument.defaultView;
    if (win === null) return;
    const clearTimers = () => {
      for (const timer of timersRef.current) {
        if (typeof win.clearTimeout === "function") win.clearTimeout(timer);
      }
      timersRef.current = [];
    };
    const detachListeners = () => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
    };
    const abortActive = (markTransferId: string | null) => {
      if (markTransferId !== null) settledTransferIdRef.current = markTransferId;
      clearTimers();
      detachListeners();
      if (flightRef.current !== null) {
        flightRef.current = null;
        setFlight(null);
      }
      if (localHintRef.current !== null) {
        localHintRef.current = null;
        setLocalHint(null);
      }
    };
    const schedule = (delayMs: number, action: () => void) => {
      if (typeof win.setTimeout !== "function") return;
      const timer = win.setTimeout(() => {
        timersRef.current = timersRef.current.filter((entry) => entry !== timer);
        action();
      }, delayMs);
      timersRef.current.push(timer);
    };
    if (resetKeyRef.current !== resolvedResetKey) {
      resetKeyRef.current = resolvedResetKey;
      if (flightRef.current !== null || localHintRef.current !== null) {
        abortActive(flightRef.current?.id ?? localHintRef.current?.refId ?? null);
      }
    }
    if (
      isReducedMotion ||
      transferId === null ||
      transferDirection === null ||
      transferFromBotId === null ||
      transferToBotId === null
    ) {
      if (flightRef.current !== null || localHintRef.current !== null) abortActive(null);
      return;
    }
    const flightKey = `${transferId}|${transferDirection}|${transferFromBotId}|${transferToBotId}|${transferStartedAtMs}`;
    if (
      environmentId !== undefined &&
      environmentId !== null &&
      environmentId.length > 0 &&
      transferEnvironmentId !== null &&
      transferEnvironmentId.length > 0 &&
      transferEnvironmentId !== environmentId
    ) {
      if (flightRef.current !== null || localHintRef.current !== null) abortActive(flightKey);
      return;
    }
    if (settledTransferIdRef.current === flightKey) return;
    if (flightRef.current?.id === flightKey || localHintRef.current?.refId === flightKey) return;
    abortActive(null);
    settledTransferIdRef.current = flightKey;
    const totalMs = Math.min(
      1100,
      Math.max(
        700,
        Number.isFinite(transferDurationMs) ? transferDurationMs : BOT_MASCOT_TRANSFER_TOTAL_MS,
      ),
    );
    const scale = totalMs / BOT_MASCOT_TRANSFER_TOTAL_MS;
    const visibility = resolveTransferVisibility(
      container,
      registry,
      transferFromBotId,
      transferToBotId,
    );
    const attachAbortListeners = (onAbort: () => void, activeAvatarIds: ReadonlyArray<string>) => {
      const doc = container.ownerDocument;
      container.addEventListener("scroll", onAbort, { passive: true, capture: true });
      if (typeof win.addEventListener === "function") {
        win.addEventListener("resize", onAbort);
        win.addEventListener("scroll", onAbort, { passive: true, capture: true });
      }
      if (typeof doc.addEventListener === "function") {
        doc.addEventListener("visibilitychange", onAbort);
      }
      const unsubscribeRegistry = registry.subscribe(() => {
        const containerElement = containerRef.current;
        if (containerElement === null) {
          onAbort();
          return;
        }
        const entries = registry.list();
        const endpointMissing = activeAvatarIds.some(
          (avatarId) =>
            !entries.some(
              (entry) => entry.avatarId === avatarId && containerElement.contains(entry.element),
            ),
        );
        if (endpointMissing) onAbort();
      });
      cleanupListenersRef.current = () => {
        container.removeEventListener("scroll", onAbort, true);
        if (typeof win.removeEventListener === "function") {
          win.removeEventListener("resize", onAbort);
          win.removeEventListener("scroll", onAbort, true);
        }
        if (typeof doc.removeEventListener === "function") {
          doc.removeEventListener("visibilitychange", onAbort);
        }
        unsubscribeRegistry();
      };
    };
    if (visibility.geometry !== null) {
      const geometry = visibility.geometry;
      const baseFlight: BotMascotTransferFlight = {
        id: flightKey,
        direction: transferDirection,
        fromBotId: transferFromBotId,
        toBotId: transferToBotId,
        phase: "gaze",
        senderGaze: geometry.senderGaze,
        receiverGaze: geometry.receiverGaze,
        startX: geometry.startX,
        startY: geometry.startY,
        endX: geometry.endX,
        endY: geometry.endY,
        controlX: geometry.controlX,
        controlY: geometry.controlY,
        durationMs: totalMs,
      };
      flightRef.current = baseFlight;
      setFlight(baseFlight);
      const abortFlight = () => {
        if (flightRef.current?.id !== flightKey) return;
        abortActive(flightKey);
      };
      attachAbortListeners(abortFlight, [transferFromBotId, transferToBotId]);
      const updatePhase = (phase: BotMascotTransferPhase) => {
        const current = flightRef.current;
        if (current === null || current.id !== flightKey) return;
        const next = { ...current, phase };
        flightRef.current = next;
        setFlight(next);
      };
      schedule(Math.round(BOT_MASCOT_TRANSFER_GAZE_END_MS * scale), () => {
        updatePhase("anticipation");
      });
      schedule(Math.round(BOT_MASCOT_TRANSFER_ANTICIPATION_END_MS * scale), () => {
        updatePhase("flight");
      });
      schedule(Math.round(BOT_MASCOT_TRANSFER_FLIGHT_END_MS * scale), () => {
        updatePhase("catch");
      });
      schedule(Math.round(BOT_MASCOT_TRANSFER_TOTAL_MS * scale), () => {
        abortActive(flightKey);
      });
      return;
    }
    const visibleEndpoint = visibility.sender ?? visibility.receiver;
    if (visibleEndpoint === null) return;
    const hint: BotMascotTransferLocalHint = {
      avatarId: visibleEndpoint.avatarId,
      direction: transferDirection,
      refId: flightKey,
      startedAtMs: transferStartedAtMs,
      durationMs: totalMs,
      progress: Math.max(0, Math.min(1, transferProgress)),
    };
    localHintRef.current = hint;
    setLocalHint(hint);
    const abortHint = () => {
      if (localHintRef.current?.refId !== flightKey) return;
      abortActive(flightKey);
    };
    attachAbortListeners(abortHint, [visibleEndpoint.avatarId]);
    schedule(Math.round(BOT_MASCOT_TRANSFER_TOTAL_MS * scale), () => {
      abortActive(flightKey);
    });
  }, [
    environmentId,
    isReducedMotion,
    registry,
    resolvedResetKey,
    transferDirection,
    transferDurationMs,
    transferEnvironmentId,
    transferFromBotId,
    transferId,
    transferProgress,
    transferStartedAtMs,
    transferToBotId,
  ]);

  useEffect(
    () => () => {
      const win = containerRef.current?.ownerDocument.defaultView;
      for (const timer of timersRef.current) {
        if (typeof win?.clearTimeout === "function") win.clearTimeout(timer);
      }
      timersRef.current = [];
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      flightRef.current = null;
      localHintRef.current = null;
    },
    [],
  );
  /* oxlint-enable t3code/no-unreasoned-state-sync */

  const contextValue: BotMascotTransferContextValue = {
    registry,
    transfer:
      isReducedMotion ||
      starTransfer === null ||
      starTransfer.fromBotId.length === 0 ||
      starTransfer.toBotId.length === 0
        ? null
        : {
            id: starTransfer.id,
            direction: starTransfer.direction,
            fromBotId: starTransfer.fromBotId,
            toBotId: starTransfer.toBotId,
          },
    flight,
    localHint,
  };

  return (
    <div
      ref={containerRef}
      className={["bm-transfer-host", className ?? ""]
        .filter((entry) => entry.length > 0)
        .join(" ")}
      style={style}
      data-bot-mascot-transfer-host=""
    >
      <BotMascotTransferContext.Provider value={contextValue}>
        {children}
        <BotMascotTransferLayer flight={flight} />
      </BotMascotTransferContext.Provider>
    </div>
  );
}

function brandEyeMoodFor(eyeKind: BotMascotEyeKind): ChaosBrandMascotEyeMood {
  switch (eyeKind) {
    case "capsule":
      return "normal";
    case "arc-up":
    case "caret":
      return "happy";
    case "focused":
      return "squint";
    case "half-lid":
      return "sleepy";
    case "alert-round":
      return "wide";
    case "chevron-x":
      return "sad";
    case "dash":
      return "paused";
  }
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
  avatarId,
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
  const transferContext = use(BotMascotTransferContext);
  const resolvedAvatarId = avatarId ?? botId;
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
  const hostedLocalHint =
    transferContext?.localHint !== null &&
    transferContext?.localHint !== undefined &&
    resolvedAvatarId !== undefined &&
    transferContext.localHint.avatarId === resolvedAvatarId
      ? transferContext.localHint
      : null;
  const hostedFlight =
    transferContext?.flight !== null &&
    transferContext?.flight !== undefined &&
    resolvedAvatarId !== undefined &&
    (transferContext.flight.fromBotId === resolvedAvatarId ||
      transferContext.flight.toBotId === resolvedAvatarId)
      ? transferContext.flight
      : null;
  const hostedFlightRole: "sender" | "receiver" | null =
    hostedFlight === null || resolvedAvatarId === undefined
      ? null
      : hostedFlight.fromBotId === resolvedAvatarId
        ? "sender"
        : "receiver";
  const hostedLocalHandoffHint: BotMascotHandoffHint | null =
    hostedLocalHint === null
      ? null
      : {
          refId: hostedLocalHint.refId,
          mode: "local-hint",
          direction: hostedLocalHint.direction,
          role: "local",
          startedAtMs: hostedLocalHint.startedAtMs,
          durationMs: hostedLocalHint.durationMs,
          progress: hostedLocalHint.progress,
          partnerVisible: false,
          starVisible: false,
          reactionDelayMs: 0,
        };
  const resolvedHandoffHint: BotMascotHandoffHint | null =
    hostedLocalHandoffHint ??
    (handoffHint !== undefined ? handoffHint : (coordinatorBot?.handoff ?? null));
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
  const isBrandStarC =
    isBrandStarCMascot(resolvedAppearance) && resolvedAppearance.customEmoji === undefined;
  const coordinatorStarTransfer =
    resolvedStarTransferring !== null ? (coordinatorLookup?.snapshot?.starTransfer ?? null) : null;
  const hostedTransferMatchesAvatar =
    transferContext?.transfer !== null &&
    transferContext?.transfer !== undefined &&
    resolvedAvatarId !== undefined &&
    (transferContext.transfer.fromBotId === resolvedAvatarId ||
      transferContext.transfer.toBotId === resolvedAvatarId);
  const resolvedStarTransfer: BotMascotStarTransfer | null =
    coordinatorStarTransfer !== null
      ? coordinatorStarTransfer
      : resolvedHandoffHint?.mode === "transfer" &&
          resolvedHandoffHint.starVisible &&
          resolvedHandoffHint.progress < 1 &&
          resolvedStarTransferring !== null
        ? {
            id: resolvedHandoffHint.refId,
            environmentId: coordinatorEnvironmentId ?? "",
            fromBotId: resolvedHandoffHint.role === "sender" ? (resolvedAvatarId ?? "") : "",
            toBotId: resolvedHandoffHint.role === "receiver" ? (resolvedAvatarId ?? "") : "",
            direction: resolvedHandoffHint.direction,
            startedAtMs: resolvedHandoffHint.startedAtMs,
            durationMs: resolvedHandoffHint.durationMs,
            progress: resolvedHandoffHint.progress,
          }
        : resolvedStarTransferring !== null &&
            resolvedAvatarId !== undefined &&
            resolvedAvatarId.length > 0
          ? {
              id: resolvedHandoffHint?.refId ?? `star-transfer:${resolvedAvatarId}`,
              environmentId: coordinatorEnvironmentId ?? "",
              fromBotId: resolvedStarTransferring === "outbound" ? resolvedAvatarId : "",
              toBotId: resolvedStarTransferring === "inbound" ? resolvedAvatarId : "",
              direction: resolvedStarTransferring === "outbound" ? "to-worker" : "to-main",
              startedAtMs: 0,
              durationMs: 900,
              progress: 0.5,
            }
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
  const spatialGaze =
    hostedFlight !== null &&
    hostedFlightRole !== null &&
    (hostedFlight.phase === "gaze" || hostedFlight.phase === "anticipation")
      ? hostedFlightRole === "sender"
        ? hostedFlight.senderGaze
        : hostedFlight.receiverGaze
      : null;
  const effectiveYaw = clampUnit(
    gaze.yaw +
      (localHintActive ? (resolvedHandoffHint.direction === "to-worker" ? 0.55 : -0.55) : 0) +
      (spatialGaze?.yaw ?? 0),
  );
  const effectivePitch = clampUnit(gaze.pitch + (spatialGaze?.pitch ?? 0));
  const personality = resolveBotMascotPersonality(botId);
  const frame = resolveBotMascotFrame({
    appearance: resolvedAppearance,
    state: displayState,
    size: resolvedSize,
    yaw: effectiveYaw,
    pitch: effectivePitch,
    reducedMotion: isReducedMotion,
    activity: resolvedActivity,
    botId,
    material: resolvedAppearance.kind,
    allowBlush: true,
    handoff: resolvedHandoffHint,
    starTransfer: resolvedStarTransfer,
  });
  const hideInPlaceStar = hostedTransferMatchesAvatar
    ? hostedFlight !== null && hostedFlight.phase === "flight"
    : frame.hideInPlaceStar;
  const shape = frame.shape;
  const glaze = frame.glaze;
  const material = isBrandStarC ? "brand" : frame.material;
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
  const brandViewboxScale = 100 / 128;
  const brandEyeOffsetX = (frame.nearEye.x - (64 - shape.eyeGap)) * brandViewboxScale;
  const brandEyeOffsetY = (frame.nearEye.y - shape.eyeY) * brandViewboxScale;
  const brandBlinking = blinking && ambientActive && frame.allowBlink && frame.allowMotion;
  const brandEyeMood = brandEyeMoodFor(frame.eyeKind);
  const brandStarDeflectionX =
    isBrandStarC && !isReducedMotion && frame.state !== "idle" && frame.state !== "paused"
      ? frame.starDeflectionOffsetPx * frame.starDeflectionSign
      : 0;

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this mounted avatar with its workspace transfer host so spatial flights use live DOM rects
  useEffect(() => {
    const transferRegistry = transferContext?.registry ?? null;
    if (
      transferRegistry === null ||
      resolvedAvatarId === undefined ||
      resolvedAvatarId.length === 0
    ) {
      return;
    }
    const element = rootRef.current;
    if (element === null) return;
    return transferRegistry.register({
      element,
      ownerWindow: element.ownerDocument.defaultView,
      avatarId: resolvedAvatarId,
      isBrandStarC,
      anchorRatio: isBrandStarC ? BOT_MASCOT_STAR_C_ANCHOR_RATIO : null,
    });
  }, [isBrandStarC, resolvedAvatarId, transferContext?.registry]);

  const showLocalStarTransfer =
    resolvedStarTransferring !== null && !isReducedMotion && !hostedTransferMatchesAvatar;
  const tone: BotMascotBadgeTone = badgeTone ?? frame.badgeTone;
  const showBadge = badge && tone !== "none";
  const poseScale = isBrandStarC ? brandViewboxScale : 1;
  const style = {
    "--bm-size": `${frame.size}px`,
    "--bm-pose-x": `${frame.bodyOffsetX * poseScale}px`,
    "--bm-pose-y": `${frame.bodyOffsetY * poseScale}px`,
    "--bm-pose-r": `${frame.bodyTiltDeg}deg`,
    "--bm-pose-x-pct": `${(frame.bodyOffsetX / 128) * 100}%`,
    "--bm-pose-y-pct": `${(frame.bodyOffsetY / 128) * 100}%`,
    "--bm-face-x": `${frame.faceOffsetX * poseScale}px`,
    "--bm-face-y": `${frame.faceOffsetY * poseScale}px`,
    "--bm-face-r": `${frame.faceTiltDeg}deg`,
    "--bm-gaze-lead": `${frame.gazeLeadMs}ms`,
    "--bm-catch-scale": frame.catchBounceScale,
    "--bm-catch-squash": 2 - frame.catchBounceScale,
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
    `bm-mascot--material-${material}`,
    frame.material === "plush" ? "bm-mascot--plush" : "",
    isBrandStarC ? "bm-mascot--brand-star-c" : "",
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
    hostedFlight !== null ? `bm-mascot--spatial-${hostedFlight.phase}` : "",
    hostedFlight !== null && hostedFlightRole === "receiver" && hostedFlight.phase === "catch"
      ? "bm-mascot--spatial-catch"
      : "",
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
      data-bot-mascot-avatar={resolvedAvatarId}
      data-bot-mascot-material={material}
      data-bot-mascot-brand={isBrandStarC ? "star-c" : undefined}
      data-bot-mascot-activity={frame.activity}
      data-bot-mascot-handoff={resolvedHandoffHint?.mode}
      data-bot-mascot-star={resolvedStarTransferring ?? undefined}
      data-bot-mascot-spatial={hostedFlightRole ?? undefined}
      data-bot-mascot-spatial-phase={hostedFlight?.phase}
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
        ) : isBrandStarC ? (
          <ChaosBrandMascot
            size={frame.size}
            starAway={hideInPlaceStar}
            reducedMotion={isReducedMotion}
            eyeOffsetX={brandEyeOffsetX}
            eyeOffsetY={brandEyeOffsetY}
            eyeScaleY={brandBlinking ? 0.12 : 1}
            eyeMood={brandEyeMood}
            blushOpacity={frame.blushOpacity}
            starOffsetX={brandStarDeflectionX}
            starOffsetY={0}
            className="bm-mascot__brand"
          />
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
        {showLocalStarTransfer ? (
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
