import {
  BOT_MASCOT_BADGE_CUTOUT_PX,
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_SHAPES,
  BOT_MASCOT_VIEWBOX,
  BOT_MASCOT_VIEWBOX_SIZE,
  CHAOS_BRAND_MASCOT_SPARK,
  DEFAULT_BOT_MASCOT_PITCH,
  DEFAULT_BOT_MASCOT_YAW,
  botMascotAvatarKey,
  botMascotEventKey,
  BotMascotEventCoordinator,
  isBrandStarCMascot,
  parseBotMascot,
  resolveBotMascotFrame,
  resolveBotMascotPersonality,
  resolveBotMascotState,
  type BotMascotActivity,
  type BotMascotAppearance,
  type BotMascotBadgeTone,
  type BotMascotCelebration,
  type BotMascotEvent,
  type BotMascotEventCoordinatorOptions,
  type BotMascotEventSnapshot,
  type BotMascotEyeFrame,
  type BotMascotEyeKind,
  type BotMascotFrame,
  type BotMascotGlazeId,
  type BotMascotHandoffDirection,
  type BotMascotHandoffHint,
  type BotMascotPreemptReason,
  type BotMascotShape,
  type BotMascotShapeId,
  type BotMascotStarTransfer,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  AppState,
  Image,
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useControlTheme } from "../../components/ui/useControlTheme";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Mask,
  Path,
  Rect,
  Stop,
} from "react-native-svg";
import { getBotMascotPlushAssetSource } from "./botMascotPlushAssets";
import { ChaosBrandMascot, type ChaosBrandMascotEyeMood } from "./ChaosBrandMascot";
import type { MobileBotWorkerSummary } from "./botLogic";

export interface BotMascotProps {
  readonly botId?: string | null;
  readonly avatarId?: string | null;
  readonly mascot?: string | null;
  readonly appearance?: BotMascotAppearance | null;
  readonly shape?: BotMascotShapeId;
  readonly glaze?: BotMascotGlazeId;
  readonly state?: BotMascotState;
  readonly activity?: BotMascotActivity | null;
  readonly size?: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly reducedMotion?: boolean;
  /** Uses the darker glaze palette meant for dark surfaces. */
  readonly dark?: boolean;
  /** Defaults to true; the badge still only draws for active status tones. */
  readonly badge?: boolean;
  /** Opt-in only; shared state rules limit transient blush to done and greeting. */
  readonly allowBlush?: boolean;
  /** Press state from a parent Pressable for the UI-thread micro-spring. */
  readonly pressed?: boolean;
  readonly handoff?: BotMascotHandoffHint | null;
  readonly starTransfer?: BotMascotStarTransfer | null;
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}

export type BotMascotLiveInput = {
  readonly environmentId?: string | null;
  readonly botId: string;
  readonly coordinatorId?: string | null;
  readonly state: BotMascotState;
  readonly activity?: BotMascotActivity | null;
  readonly reducedMotion?: boolean;
  readonly events?: ReadonlyArray<BotMascotEvent> | undefined;
};

export type BotMascotLiveResult = {
  readonly state: BotMascotState;
  readonly activity: BotMascotActivity;
  readonly celebration: BotMascotCelebration | null;
  readonly preemptedReason: BotMascotPreemptReason | null;
  readonly static: boolean;
};

function isBlockingMascotState(state: BotMascotState): boolean {
  return state === "paused" || state === "failed" || state === "needs-you" || state === "waiting";
}

/**
 * Keeps the shared event coordinator per avatar: the initial snapshot renders statically without
 * replaying history, and only later real transitions dispatch activity or preempt events.
 */
export function useBotMascotLive(input: BotMascotLiveInput): BotMascotLiveResult {
  const environmentId = input.environmentId?.trim() || "mobile";
  const coordinatorBotId = input.coordinatorId?.trim() || input.botId.trim() || "bot";
  const desiredActivity: BotMascotActivity =
    input.state === "working" ? (input.activity ?? "focus") : "focus";
  const identityKey = `${environmentId}:${coordinatorBotId}`;
  const desiredKey = `${identityKey}:${input.state}:${desiredActivity}`;
  const eventsKey = (input.events ?? []).map((event) => botMascotEventKey(event)).join("|");
  const [coordinator] = useState(
    () => new BotMascotEventCoordinator({ reducedMotion: input.reducedMotion === true }),
  );
  const [liveState, setLiveState] = useState(() => ({
    hydratedKey: identityKey,
    appliedKey: desiredKey,
    appliedEventsKey: "",
    snapshot: coordinator.hydrate({
      atMs: Date.now(),
      bots: [
        {
          environmentId,
          botId: coordinatorBotId,
          state: input.state,
          activity: desiredActivity,
        },
      ],
    }),
  }));
  const { hydratedKey, appliedKey, appliedEventsKey, snapshot } = liveState;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops transient motion when the reduce-motion preference turns on
  useEffect(() => {
    if (input.reducedMotion !== true) return;
    coordinator.setReducedMotion(true);
    // oxlint-disable-next-line react/set-state-in-effect -- the shared coordinator owns transient activity and celebration state
    setLiveState((previous) => ({
      ...previous,
      snapshot: coordinator.snapshot(Math.max(Date.now(), previous.snapshot.atMs + 1)),
    }));
  }, [coordinator, input.reducedMotion]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates a new avatar and forwards real state transitions to the shared coordinator
  useEffect(() => {
    const nextAtMs = Math.max(Date.now(), snapshot.atMs + 1);
    if (hydratedKey !== identityKey) {
      // oxlint-disable-next-line react/set-state-in-effect -- hydrates the newly selected avatar without replaying history
      setLiveState({
        hydratedKey: identityKey,
        appliedKey: desiredKey,
        appliedEventsKey,
        snapshot: coordinator.hydrate({
          atMs: nextAtMs,
          bots: [
            {
              environmentId,
              botId: coordinatorBotId,
              state: input.state,
              activity: desiredActivity,
            },
          ],
        }),
      });
      return;
    }
    if (eventsKey.length > 0 && eventsKey !== appliedEventsKey) {
      for (const event of input.events ?? []) coordinator.dispatch(event);
      setLiveState({
        hydratedKey,
        appliedKey,
        appliedEventsKey: eventsKey,
        snapshot: coordinator.snapshot(nextAtMs),
      });
      return;
    }
    if (appliedKey === desiredKey) return;
    const refId = `${coordinatorBotId}:${input.state}:${desiredActivity}`;
    if (input.state === "working") {
      coordinator.dispatch({
        kind: "activity",
        environmentId,
        botId: coordinatorBotId,
        refId,
        activity: desiredActivity,
        atMs: nextAtMs,
      });
      setLiveState({
        hydratedKey,
        appliedKey: desiredKey,
        appliedEventsKey,
        snapshot: coordinator.snapshot(nextAtMs),
      });
      return;
    }
    if (input.state === "paused" || input.state === "failed" || input.state === "needs-you") {
      coordinator.dispatch({
        kind: input.state,
        environmentId,
        botId: coordinatorBotId,
        refId,
        atMs: nextAtMs,
      });
      setLiveState({
        hydratedKey,
        appliedKey: desiredKey,
        appliedEventsKey,
        snapshot: coordinator.snapshot(nextAtMs),
      });
      return;
    }
    setLiveState({
      hydratedKey,
      appliedKey: desiredKey,
      appliedEventsKey,
      snapshot: coordinator.hydrate({
        atMs: nextAtMs,
        bots: [
          {
            environmentId,
            botId: coordinatorBotId,
            state: input.state,
            activity: "focus",
          },
        ],
      }),
    });
  }, [
    appliedEventsKey,
    appliedKey,
    coordinator,
    coordinatorBotId,
    desiredActivity,
    desiredKey,
    environmentId,
    eventsKey,
    hydratedKey,
    identityKey,
    input.events,
    input.state,
    snapshot.atMs,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances a pending activity dwell or one-shot celebration when its timer elapses
  useEffect(() => {
    if (input.reducedMotion === true) return;
    const current = snapshot.bots[botMascotAvatarKey(environmentId, coordinatorBotId)];
    if (current === undefined) return;
    const delay =
      current.celebration !== null
        ? Math.max(16, current.celebration.durationMs * (1 - current.celebration.progress) + 16)
        : current.pendingActivity !== null
          ? Math.max(16, current.dwellRemainingMs + 16)
          : 0;
    if (delay === 0) return;
    const timer = setTimeout(() => {
      setLiveState((previous) => ({
        ...previous,
        snapshot: coordinator.snapshot(Math.max(Date.now(), previous.snapshot.atMs + delay)),
      }));
    }, delay);
    return () => clearTimeout(timer);
  }, [coordinator, coordinatorBotId, environmentId, input.reducedMotion, snapshot]);

  const current =
    hydratedKey === identityKey
      ? snapshot.bots[botMascotAvatarKey(environmentId, coordinatorBotId)]
      : undefined;
  const celebration = current?.celebration ?? null;
  const preemptedReason = current?.preempted === true ? current.preemptedReason : null;
  const state: BotMascotState =
    celebration !== null && !isBlockingMascotState(input.state) ? "done" : input.state;
  const activity: BotMascotActivity =
    state === "working" && preemptedReason === null
      ? (current?.activity ?? desiredActivity)
      : "focus";
  return {
    state,
    activity,
    celebration,
    preemptedReason,
    static: snapshot.static || input.reducedMotion === true || hydratedKey !== identityKey,
  };
}

const BADGE_COLOR: Readonly<Record<Exclude<BotMascotBadgeTone, "none">, string>> = {
  working: "#3d79ff",
  attention: "#f6a723",
  failed: "#e4576a",
  paused: "#7b80a6",
};

const BADGE_CENTER = { x: 108, y: 106 } as const;
const BRAND_PIP_CENTER = { x: 96, y: 32 } as const;
const BADGE_RADIUS = 13;
const PIP_RADIUS = 5.7;
const MIN_BADGE_DIAMETER_PX = 8;
const BRAND_MASCOT_VIEWBOX_SIZE = 100;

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

function num(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(/0+$/u, "").replace(/\.$/u, "");
}

function useSystemReducedMotion(): boolean {
  // Read as reduced until the native seed resolves so no motion starts for a reduce-motion user.
  const [reduced, setReduced] = useState(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads AccessibilityInfo.isReduceMotionEnabled and follows reduceMotionChanged
  useEffect(() => {
    let active = true;
    const info = AccessibilityInfo;
    if (typeof info?.isReduceMotionEnabled === "function") {
      void info.isReduceMotionEnabled().then(
        (value) => {
          if (active) setReduced(value === true);
        },
        () => undefined,
      );
    }
    const subscription =
      typeof info?.addEventListener === "function"
        ? info.addEventListener("reduceMotionChanged", (value) => {
            if (active) setReduced(value === true);
          })
        : null;
    return () => {
      active = false;
      subscription?.remove?.();
    };
  }, []);
  return reduced;
}

export function useBotMascotReducedMotion(): boolean {
  return useSystemReducedMotion();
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

export function botMascotStateFromWorker(worker: MobileBotWorkerSummary): BotMascotState {
  return resolveBotMascotState({
    paused: worker.controlState !== "bot_managed",
    failed: worker.status === "failed",
    working: worker.status === "running",
    waiting: worker.status === "waiting",
    done: worker.status === "completed",
  });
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
  readonly hydrateKey?: string | undefined;
  readonly reducedMotion?: boolean | undefined;
}

export const BotMascotCoordinatorContext = createContext<BotMascotCoordinatorLookup | null>(null);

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
  // Hydrate silently so history never replays; prior accepted dispatches still seed correlation
  // for the next live report without animating the past.
  const coordinator = new BotMascotEventCoordinator({
    ...feed.options,
    reducedMotion: true,
  });
  const environmentId = feed.environmentId?.trim() ?? "";
  const events = feed.events ?? [];
  const replayEventKeys = new Set(
    events
      .filter((event) => {
        if (event.kind !== "dispatch") return false;
        const status = typeof event.status === "string" ? event.status.trim().toLowerCase() : "";
        return status === "accepted" || status === "launched";
      })
      .map((event) => botMascotEventKey(event)),
  );
  coordinator.hydrate({
    atMs: now,
    bots: (feed.bots ?? []).map((bot) => ({
      environmentId: bot.environmentId?.trim() || environmentId,
      botId: bot.botId,
      state: bot.state ?? "idle",
      activity: bot.activity ?? "focus",
      ...(bot.visible === undefined ? {} : { visible: bot.visible }),
    })),
    visibleAvatars: feed.visibleAvatars ?? undefined,
    seenEventKeys: events
      .filter((event) => !replayEventKeys.has(botMascotEventKey(event)))
      .map((event) => botMascotEventKey(event)),
  });
  for (const event of events) {
    if (!replayEventKeys.has(botMascotEventKey(event))) continue;
    coordinator.dispatch({ ...event, atMs: now });
  }
  coordinator.setReducedMotion(feed.reducedMotion === true);
  const snapshot = coordinator.snapshot(now);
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
 * Owns one BotMascotEventCoordinator for a mounted workspace. The first render hydrates the
 * current snapshot as static history; later observations dispatch live events, and a single
 * boundary timer refreshes transient state without a continuous frame loop.
 */
export function useBotMascotEventCoordinator(
  feed: BotMascotCoordinatorFeed,
): BotMascotEventSnapshot {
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
  }, [feedKey, environmentKey, coordinator]);
  /* oxlint-enable react/set-state-in-effect, react/exhaustive-effect-dependencies, t3code/no-unreasoned-state-sync */

  const snapshot = store.snapshot;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules one boundary timer while a handoff, celebration or dwell is active
  useEffect(() => {
    if (feed.enabled === false || snapshot.static) return;
    const now = Date.now();
    const boundary = nextCoordinatorBoundary(snapshot, now);
    if (boundary === null) return;
    const delay = Math.max(1, boundary - now) + 8;
    const timer = setTimeout(() => {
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
    return () => clearTimeout(timer);
  }, [coordinator, feed.enabled, snapshot]);

  return snapshot;
}

export interface BotMascotTransferRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

type MeasurableNode = {
  measureInWindow?: (
    callback: (x: number, y: number, width: number, height: number) => void,
  ) => void;
  measureLayout?: (
    relativeTo: unknown,
    onSuccess: (x: number, y: number, width: number, height: number) => void,
    onFail?: () => void,
  ) => void;
};

export interface BotMascotTransferRegistration {
  readonly key: string;
  avatarId: string;
  isBrandStarC: boolean;
  readonly getRect: () => BotMascotTransferRect | null;
  readonly remeasure: () => void;
}

interface BotMascotTransferRegistry {
  readonly register: (entry: BotMascotTransferRegistration) => () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly list: () => ReadonlyArray<BotMascotTransferRegistration>;
  readonly remeasureAll: () => void;
  readonly notify: () => void;
}

interface BotMascotTransferGaze {
  readonly yaw: number;
  readonly pitch: number;
}

interface BotMascotTransferFlightView {
  readonly id: string;
  readonly environmentId: string;
  readonly direction: BotMascotHandoffDirection;
  readonly fromBotId: string;
  readonly toBotId: string;
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly progress: number;
  readonly senderGaze: BotMascotTransferGaze;
  readonly receiverGaze: BotMascotTransferGaze;
}

interface BotMascotTransferFlight extends BotMascotTransferFlightView {
  readonly startX: number;
  readonly startY: number;
  readonly controlX: number;
  readonly controlY: number;
  readonly endX: number;
  readonly endY: number;
  readonly progressAnim: Animated.Value;
}

interface BotMascotTransferLocalHint {
  readonly avatarId: string;
  readonly direction: BotMascotHandoffDirection;
  readonly refId: string;
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly progress: number;
}

interface BotMascotTransferContextValue {
  readonly registry: BotMascotTransferRegistry;
  readonly flight: BotMascotTransferFlight | null;
  readonly localHint: BotMascotTransferLocalHint | null;
  readonly measureRelativeToHost: (
    node: MeasurableNode | null,
    fallback: BotMascotTransferRect | null,
    onResult: (rect: BotMascotTransferRect | null) => void,
  ) => void;
}

const BotMascotTransferContext = createContext<BotMascotTransferContextValue | null>(null);

const BOT_MASCOT_STAR_C_ANCHOR_RATIO = {
  x: CHAOS_BRAND_MASCOT_SPARK.x / 100,
  y: CHAOS_BRAND_MASCOT_SPARK.y / 100,
} as const;
const BOT_MASCOT_TRANSFER_MIN_DURATION_MS = 700;
const BOT_MASCOT_TRANSFER_MAX_DURATION_MS = 1100;
const BOT_MASCOT_TRANSFER_DEFAULT_DURATION_MS = 900;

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
    remeasureAll() {
      for (const entry of entries) entry.remeasure();
    },
    notify,
  };
}

const botMascotScrollListeners = new Set<() => void>();

/** Scroll drags abort every live flight immediately; the in-place star restores. */
export function notifyBotMascotScrollActivity(): void {
  for (const listener of botMascotScrollListeners) listener();
}

function subscribeBotMascotScrollActivity(listener: () => void): () => void {
  botMascotScrollListeners.add(listener);
  return () => {
    botMascotScrollListeners.delete(listener);
  };
}

function clampGazeUnit(value: number): number {
  return Math.min(1, Math.max(-1, value));
}

function hasTransferRectArea(rect: BotMascotTransferRect | null): rect is BotMascotTransferRect {
  return (
    rect !== null &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function measureNodeInWindow(
  node: MeasurableNode | null,
  callback: (rect: BotMascotTransferRect | null) => void,
): boolean {
  if (node === null || typeof node.measureInWindow !== "function") return false;
  let called = false;
  const finish = (rect: BotMascotTransferRect | null) => {
    if (called) return;
    called = true;
    callback(rect);
  };
  try {
    node.measureInWindow((x, y, width, height) => {
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        !(width > 0 && height > 0)
      ) {
        finish(null);
        return;
      }
      finish({ x, y, width, height });
    });
    return true;
  } catch {
    return false;
  }
}

function measureNodeLayout(
  node: MeasurableNode | null,
  hostNode: MeasurableNode | null,
  callback: (rect: BotMascotTransferRect | null) => void,
): boolean {
  if (node === null || hostNode === null || typeof node.measureLayout !== "function") {
    return false;
  }
  try {
    node.measureLayout(
      hostNode,
      (x, y, width, height) => {
        if (
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          !Number.isFinite(width) ||
          !Number.isFinite(height) ||
          !(width > 0 && height > 0)
        ) {
          callback(null);
          return;
        }
        callback({ x, y, width, height });
      },
      () => callback(null),
    );
    return true;
  } catch {
    return false;
  }
}

function anchorPointInHost(
  entry: BotMascotTransferRegistration,
  ownRect: BotMascotTransferRect,
  partnerRect: BotMascotTransferRect,
): { readonly x: number; readonly y: number } {
  let ratioX = BOT_MASCOT_STAR_C_ANCHOR_RATIO.x;
  let ratioY = BOT_MASCOT_STAR_C_ANCHOR_RATIO.y;
  if (!entry.isBrandStarC) {
    const ownCenterX = ownRect.x + ownRect.width / 2;
    const ownCenterY = ownRect.y + ownRect.height / 2;
    const partnerCenterX = partnerRect.x + partnerRect.width / 2;
    const partnerCenterY = partnerRect.y + partnerRect.height / 2;
    const deltaX = partnerCenterX - ownCenterX;
    const deltaY = partnerCenterY - ownCenterY;
    const length = Math.hypot(deltaX, deltaY);
    if (length > 0) {
      ratioX = Math.min(0.92, Math.max(0.08, 0.5 + (deltaX / length) * 0.42));
      ratioY = Math.min(0.92, Math.max(0.08, 0.5 + (deltaY / length) * 0.42));
    }
  }
  return {
    x: ownRect.x + ownRect.width * ratioX,
    y: ownRect.y + ownRect.height * ratioY,
  };
}

interface BotMascotTransferGeometry {
  readonly sender: BotMascotTransferRegistration;
  readonly receiver: BotMascotTransferRegistration;
  readonly startX: number;
  readonly startY: number;
  readonly controlX: number;
  readonly controlY: number;
  readonly endX: number;
  readonly endY: number;
  readonly senderGaze: BotMascotTransferGaze;
  readonly receiverGaze: BotMascotTransferGaze;
}

interface BotMascotTransferVisibility {
  readonly geometry: BotMascotTransferGeometry | null;
  readonly sender: BotMascotTransferRegistration | null;
  readonly receiver: BotMascotTransferRegistration | null;
}

function resolveBotMascotTransferVisibility(
  registry: BotMascotTransferRegistry,
  fromBotId: string,
  toBotId: string,
  viewport: { readonly width: number; readonly height: number } | null,
): BotMascotTransferVisibility {
  const empty: BotMascotTransferVisibility = { geometry: null, sender: null, receiver: null };
  if (fromBotId === toBotId) return empty;
  const senderCandidates: Array<{
    readonly entry: BotMascotTransferRegistration;
    readonly rect: BotMascotTransferRect;
  }> = [];
  const receiverCandidates: Array<{
    readonly entry: BotMascotTransferRegistration;
    readonly rect: BotMascotTransferRect;
  }> = [];
  for (const entry of registry.list()) {
    if (entry.avatarId !== fromBotId && entry.avatarId !== toBotId) continue;
    const rect = entry.getRect();
    if (!hasTransferRectArea(rect)) continue;
    if (
      viewport !== null &&
      !(
        rect.x < viewport.width &&
        rect.x + rect.width > 0 &&
        rect.y < viewport.height &&
        rect.y + rect.height > 0
      )
    ) {
      continue;
    }
    if (entry.avatarId === fromBotId) senderCandidates.push({ entry, rect });
    if (entry.avatarId === toBotId) receiverCandidates.push({ entry, rect });
  }
  let best: {
    readonly sender: BotMascotTransferRegistration;
    readonly senderRect: BotMascotTransferRect;
    readonly receiver: BotMascotTransferRegistration;
    readonly receiverRect: BotMascotTransferRect;
  } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const sender of senderCandidates) {
    for (const receiver of receiverCandidates) {
      if (sender.entry.key === receiver.entry.key) continue;
      const senderCenterX = sender.rect.x + sender.rect.width / 2;
      const senderCenterY = sender.rect.y + sender.rect.height / 2;
      const receiverCenterX = receiver.rect.x + receiver.rect.width / 2;
      const receiverCenterY = receiver.rect.y + receiver.rect.height / 2;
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
  const start = anchorPointInHost(best.sender, best.senderRect, best.receiverRect);
  const end = anchorPointInHost(best.receiver, best.receiverRect, best.senderRect);
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const distance = Math.hypot(deltaX, deltaY);
  const personality = resolveBotMascotPersonality(fromBotId);
  const deflection =
    Math.max(4, Math.min(14, personality.starDeflectionOffsetPx * 3)) *
    personality.starDeflectionSign;
  const curve = Math.max(8, Math.min(28, distance * 0.18)) + deflection;
  const normalX = distance > 0 ? -deltaY / distance : 0;
  const normalY = distance > 0 ? deltaX / distance : -1;
  const controlX = start.x + deltaX * 0.5 + normalX * curve;
  const controlY = start.y + deltaY * 0.5 + normalY * curve;
  const senderCenterX = best.senderRect.x + best.senderRect.width / 2;
  const senderCenterY = best.senderRect.y + best.senderRect.height / 2;
  const receiverCenterX = best.receiverRect.x + best.receiverRect.width / 2;
  const receiverCenterY = best.receiverRect.y + best.receiverRect.height / 2;
  const gazeLength =
    Math.hypot(receiverCenterX - senderCenterX, receiverCenterY - senderCenterY) || 1;
  const gazeX = (receiverCenterX - senderCenterX) / gazeLength;
  const gazeY = (receiverCenterY - senderCenterY) / gazeLength;
  return {
    geometry: {
      sender: best.sender,
      receiver: best.receiver,
      startX: start.x,
      startY: start.y,
      controlX,
      controlY,
      endX: end.x,
      endY: end.y,
      senderGaze: { yaw: clampGazeUnit(gazeX * 0.7), pitch: clampGazeUnit(gazeY * 0.5) },
      receiverGaze: { yaw: clampGazeUnit(-gazeX * 0.7), pitch: clampGazeUnit(-gazeY * 0.5) },
    },
    sender: best.sender,
    receiver: best.receiver,
  };
}

const BOT_MASCOT_FLIGHT_STAR_SIZE = 20;

function BotMascotTransferLayer(props: {
  readonly flight: BotMascotTransferFlight | null;
}): ReactNode {
  const flight = props.flight;
  if (flight === null) return null;
  const samples = [0, 0.25, 0.5, 0.75, 1] as const;
  const pointAt = (t: number) => {
    const inverse = 1 - t;
    return {
      x:
        inverse * inverse * flight.startX +
        2 * inverse * t * flight.controlX +
        t * t * flight.endX -
        BOT_MASCOT_FLIGHT_STAR_SIZE / 2,
      y:
        inverse * inverse * flight.startY +
        2 * inverse * t * flight.controlY +
        t * t * flight.endY -
        BOT_MASCOT_FLIGHT_STAR_SIZE / 2,
    };
  };
  const points = samples.map(pointAt);
  const translateX = flight.progressAnim.interpolate({
    inputRange: samples,
    outputRange: points.map((point) => point.x),
  });
  const translateY = flight.progressAnim.interpolate({
    inputRange: samples,
    outputRange: points.map((point) => point.y),
  });
  const scale = flight.progressAnim.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.62, 1, 0.68],
  });
  const opacity = flight.progressAnim.interpolate({
    inputRange: [0, 0.08, 0.9, 1],
    outputRange: [0, 1, 1, 0],
  });
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
      testID="bot-star-transfer-layer"
    >
      <Animated.View
        testID="bot-star-transfer-flight"
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: BOT_MASCOT_FLIGHT_STAR_SIZE,
          height: BOT_MASCOT_FLIGHT_STAR_SIZE,
          opacity,
          transform: [{ translateX }, { translateY }, { scale }],
        }}
      >
        <Svg
          width={BOT_MASCOT_FLIGHT_STAR_SIZE}
          height={BOT_MASCOT_FLIGHT_STAR_SIZE}
          viewBox="-12 -12 24 24"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Path d={CHAOS_BRAND_MASCOT_SPARK.path} fill={CHAOS_BRAND_MASCOT_SPARK.color} />
        </Svg>
      </Animated.View>
    </View>
  );
}

export interface BotMascotTransferHostProps {
  readonly children?: ReactNode;
  readonly snapshot?: BotMascotEventSnapshot | null | undefined;
  readonly reducedMotion?: boolean | undefined;
  readonly environmentId?: string | null | undefined;
  readonly resetKey?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string | undefined;
}

type FlightAnimation = {
  readonly start: (callback?: (result?: { readonly finished?: boolean }) => void) => void;
  readonly stop?: () => void;
};

export function BotMascotTransferHost(props: BotMascotTransferHostProps): ReactNode {
  const systemReducedMotion = useSystemReducedMotion();
  const isReducedMotion =
    props.reducedMotion === true || props.snapshot?.reducedMotion === true || systemReducedMotion;
  const [registry] = useState(createBotMascotTransferRegistry);
  const hostRef = useRef<ComponentRef<typeof View> | null>(null);
  const hostLayoutRef = useRef<BotMascotTransferRect | null>(null);
  const hostWindowRectRef = useRef<BotMascotTransferRect | null>(null);
  const [flight, setFlight] = useState<BotMascotTransferFlight | null>(null);
  const [localHint, setLocalHint] = useState<BotMascotTransferLocalHint | null>(null);
  const flightRef = useRef<BotMascotTransferFlight | null>(null);
  const localHintRef = useRef<BotMascotTransferLocalHint | null>(null);
  const settledTransferIdRef = useRef<string | null>(null);
  const pendingTransferRef = useRef<BotMascotStarTransfer | null>(null);
  const pendingAttemptsRef = useRef(0);
  const pendingRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const animationRef = useRef<FlightAnimation | null>(null);

  const clearScheduledTimers = useCallback(() => {
    for (const timer of timersRef.current) clearTimeout(timer);
    timersRef.current = [];
  }, []);

  const clearPendingRetry = useCallback(() => {
    if (pendingRetryRef.current !== null) {
      clearTimeout(pendingRetryRef.current);
      pendingRetryRef.current = null;
    }
  }, []);

  const scheduleTimer = useCallback((action: () => void, delayMs: number) => {
    const timer = setTimeout(
      () => {
        timersRef.current = timersRef.current.filter((entry) => entry !== timer);
        action();
      },
      Math.max(0, delayMs),
    );
    timersRef.current.push(timer);
  }, []);

  const abortActive = useCallback(
    (markTransferId: string | null) => {
      if (markTransferId !== null) settledTransferIdRef.current = markTransferId;
      clearPendingRetry();
      clearScheduledTimers();
      const animation = animationRef.current;
      animationRef.current = null;
      if (animation !== null && typeof animation.stop === "function") {
        animation.stop();
      }
      if (flightRef.current !== null) {
        flightRef.current = null;
        setFlight(null);
      }
      if (localHintRef.current !== null) {
        localHintRef.current = null;
        setLocalHint(null);
      }
    },
    [clearPendingRetry, clearScheduledTimers],
  );

  const finishFlight = useCallback(
    (transferId: string) => {
      if (flightRef.current?.id !== transferId) return;
      clearScheduledTimers();
      animationRef.current = null;
      flightRef.current = null;
      setFlight(null);
    },
    [clearScheduledTimers],
  );

  const startFlight = useCallback(
    (transfer: BotMascotStarTransfer, geometry: BotMascotTransferGeometry, durationMs: number) => {
      const progressAnim = new Animated.Value(0);
      const nextFlight: BotMascotTransferFlight = {
        id: transfer.id,
        environmentId: transfer.environmentId,
        direction: transfer.direction,
        fromBotId: transfer.fromBotId,
        toBotId: transfer.toBotId,
        startedAtMs: transfer.startedAtMs,
        durationMs,
        progress: transfer.progress,
        senderGaze: geometry.senderGaze,
        receiverGaze: geometry.receiverGaze,
        startX: geometry.startX,
        startY: geometry.startY,
        controlX: geometry.controlX,
        controlY: geometry.controlY,
        endX: geometry.endX,
        endY: geometry.endY,
        progressAnim,
      };
      settledTransferIdRef.current = transfer.id;
      pendingTransferRef.current = null;
      clearPendingRetry();
      flightRef.current = nextFlight;
      setFlight(nextFlight);
      const finish = () => finishFlight(transfer.id);
      const timing = (
        Animated as unknown as {
          readonly timing?: (
            value: Animated.Value,
            config: {
              readonly toValue: number;
              readonly duration: number;
              readonly useNativeDriver: boolean;
            },
          ) => FlightAnimation;
        }
      ).timing;
      if (typeof timing === "function") {
        const animation = timing(progressAnim, {
          toValue: 1,
          duration: durationMs,
          useNativeDriver: true,
        });
        animationRef.current = animation;
        animation.start((result) => {
          if (result !== undefined && result.finished === false) return;
          finish();
        });
      } else {
        scheduleTimer(() => {
          progressAnim.setValue(1);
          finish();
        }, durationMs);
      }
    },
    [clearPendingRetry, finishFlight, scheduleTimer],
  );

  const startLocalHint = useCallback(
    (transfer: BotMascotStarTransfer, entry: BotMascotTransferRegistration, durationMs: number) => {
      const hint: BotMascotTransferLocalHint = {
        avatarId: entry.avatarId,
        direction: transfer.direction,
        refId: transfer.id,
        startedAtMs: transfer.startedAtMs,
        durationMs,
        progress: transfer.progress,
      };
      settledTransferIdRef.current = transfer.id;
      pendingTransferRef.current = null;
      clearPendingRetry();
      localHintRef.current = hint;
      setLocalHint(hint);
      scheduleTimer(
        () => {
          if (localHintRef.current?.refId !== hint.refId) return;
          localHintRef.current = null;
          setLocalHint(null);
        },
        Math.max(0, durationMs * (1 - Math.min(1, Math.max(0, transfer.progress)))),
      );
    },
    [clearPendingRetry, scheduleTimer],
  );

  const getViewportSize = useCallback(() => {
    const layout = hostLayoutRef.current;
    if (layout !== null && layout.width > 0 && layout.height > 0) {
      return { width: layout.width, height: layout.height };
    }
    const windowRect = hostWindowRectRef.current;
    if (windowRect !== null && windowRect.width > 0 && windowRect.height > 0) {
      return { width: windowRect.width, height: windowRect.height };
    }
    return null;
  }, []);

  const attemptStartTransferRef = useRef<((transfer: BotMascotStarTransfer) => void) | null>(null);
  const attemptStartTransfer = useCallback(
    (transfer: BotMascotStarTransfer) => {
      if (props.enabled === false || isReducedMotion) return;
      if (AppState.currentState !== "active") {
        abortActive(transfer.id);
        return;
      }
      if (settledTransferIdRef.current === transfer.id) return;
      registry.remeasureAll();
      const visibility = resolveBotMascotTransferVisibility(
        registry,
        transfer.fromBotId,
        transfer.toBotId,
        getViewportSize(),
      );
      const rawDuration = Number.isFinite(transfer.durationMs)
        ? transfer.durationMs
        : BOT_MASCOT_TRANSFER_DEFAULT_DURATION_MS;
      const durationMs = Math.min(
        BOT_MASCOT_TRANSFER_MAX_DURATION_MS,
        Math.max(BOT_MASCOT_TRANSFER_MIN_DURATION_MS, rawDuration),
      );
      if (visibility.geometry !== null) {
        startFlight(transfer, visibility.geometry, durationMs);
        return;
      }
      const visibleEndpoint = visibility.sender ?? visibility.receiver;
      if (visibleEndpoint !== null) {
        startLocalHint(transfer, visibleEndpoint, durationMs);
        return;
      }
      const matching = registry
        .list()
        .filter(
          (entry) => entry.avatarId === transfer.fromBotId || entry.avatarId === transfer.toBotId,
        );
      const waitingForLayout =
        matching.length === 0 || matching.some((entry) => entry.getRect() === null);
      if (waitingForLayout && pendingAttemptsRef.current < 3) {
        pendingAttemptsRef.current += 1;
        clearPendingRetry();
        pendingRetryRef.current = setTimeout(() => {
          pendingRetryRef.current = null;
          attemptStartTransferRef.current?.(transfer);
        }, 40);
        return;
      }
      settledTransferIdRef.current = transfer.id;
      pendingTransferRef.current = null;
    },
    [
      abortActive,
      clearPendingRetry,
      getViewportSize,
      isReducedMotion,
      props.enabled,
      registry,
      startFlight,
      startLocalHint,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the registry listener on the latest host callbacks
  useEffect(() => {
    attemptStartTransferRef.current = attemptStartTransfer;
  }, [attemptStartTransfer]);

  const measureRelativeToHost = useCallback(
    (
      node: MeasurableNode | null,
      fallback: BotMascotTransferRect | null,
      onResult: (rect: BotMascotTransferRect | null) => void,
    ) => {
      const hostNode = hostRef.current as unknown as MeasurableNode | null;
      let done = false;
      const finish = (rect: BotMascotTransferRect | null) => {
        if (done) return;
        done = true;
        onResult(rect);
      };
      const fallbackResult = () => finish(fallback);
      const tryLayout = () => {
        if (
          measureNodeLayout(node, hostNode, (rect) => {
            finish(rect ?? fallback);
          })
        ) {
          return;
        }
        fallbackResult();
      };
      if (
        measureNodeInWindow(node, (nodeRect) => {
          if (nodeRect === null) {
            tryLayout();
            return;
          }
          if (
            !measureNodeInWindow(hostNode, (hostRect) => {
              if (hostRect === null) {
                tryLayout();
                return;
              }
              hostWindowRectRef.current = hostRect;
              finish({
                x: nodeRect.x - hostRect.x,
                y: nodeRect.y - hostRect.y,
                width: nodeRect.width,
                height: nodeRect.height,
              });
            })
          ) {
            tryLayout();
          }
        })
      ) {
        return;
      }
      tryLayout();
    },
    [],
  );

  const handleHostLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const layout = event.nativeEvent?.layout;
      if (layout === undefined) return;
      hostLayoutRef.current = {
        x: layout.x,
        y: layout.y,
        width: layout.width,
        height: layout.height,
      };
      registry.remeasureAll();
    },
    [registry],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches host lifecycle listeners for scroll, background and endpoint unmount aborts
  useEffect(() => {
    const appSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") return;
      const activeId =
        flightRef.current?.id ??
        localHintRef.current?.refId ??
        pendingTransferRef.current?.id ??
        null;
      abortActive(activeId);
      pendingTransferRef.current = null;
    });
    const unsubscribeScroll = subscribeBotMascotScrollActivity(() => {
      const activeId = flightRef.current?.id ?? localHintRef.current?.refId ?? null;
      if (activeId !== null) abortActive(activeId);
      pendingTransferRef.current = null;
    });
    const unsubscribeRegistry = registry.subscribe(() => {
      const activeFlight = flightRef.current;
      if (activeFlight !== null) {
        const entries = registry.list();
        const missing =
          !entries.some((entry) => entry.avatarId === activeFlight.fromBotId) ||
          !entries.some((entry) => entry.avatarId === activeFlight.toBotId);
        if (missing) abortActive(activeFlight.id);
        return;
      }
      const activeHint = localHintRef.current;
      if (activeHint !== null) {
        if (!registry.list().some((entry) => entry.avatarId === activeHint.avatarId)) {
          abortActive(activeHint.refId);
        }
        return;
      }
      if (pendingTransferRef.current !== null) {
        attemptStartTransferRef.current?.(pendingTransferRef.current);
      }
    });
    return () => {
      appSubscription.remove();
      unsubscribeScroll();
      unsubscribeRegistry();
      clearScheduledTimers();
      clearPendingRetry();
      const animation = animationRef.current;
      animationRef.current = null;
      if (animation !== null && typeof animation.stop === "function") animation.stop();
      flightRef.current = null;
      localHintRef.current = null;
      pendingTransferRef.current = null;
    };
  }, [abortActive, clearPendingRetry, clearScheduledTimers, registry]);

  const lastResetKeyRef = useRef(props.resetKey ?? "");
  const lastEnvironmentRef = useRef(props.environmentId ?? null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts, switches or aborts the hosted flight when the coordinator transfer changes
  useEffect(() => {
    const nextResetKey = props.resetKey ?? "";
    const nextEnvironment = props.environmentId ?? null;
    if (
      lastResetKeyRef.current !== nextResetKey ||
      lastEnvironmentRef.current !== nextEnvironment
    ) {
      lastResetKeyRef.current = nextResetKey;
      lastEnvironmentRef.current = nextEnvironment;
      abortActive(null);
      pendingTransferRef.current = null;
      settledTransferIdRef.current = null;
    }
    const transfer = props.snapshot?.starTransfer ?? null;
    const pending = pendingTransferRef.current;
    if (pending !== null && pending.id !== transfer?.id) {
      pendingTransferRef.current = null;
      clearPendingRetry();
    }
    if (
      props.enabled === false ||
      isReducedMotion ||
      transfer === null ||
      transfer.fromBotId === transfer.toBotId
    ) {
      if (flightRef.current !== null || localHintRef.current !== null) {
        abortActive(transfer?.id ?? null);
      }
      pendingTransferRef.current = null;
      return;
    }
    const environmentId = props.environmentId?.trim() ?? "";
    if (
      environmentId.length > 0 &&
      transfer.environmentId.length > 0 &&
      transfer.environmentId !== environmentId
    ) {
      abortActive(transfer.id);
      pendingTransferRef.current = null;
      return;
    }
    if (settledTransferIdRef.current === transfer.id) return;
    if (flightRef.current?.id === transfer.id || localHintRef.current?.refId === transfer.id) {
      return;
    }
    if (flightRef.current !== null || localHintRef.current !== null) abortActive(null);
    pendingAttemptsRef.current = 0;
    pendingTransferRef.current = transfer;
    attemptStartTransferRef.current?.(transfer);
  }, [
    abortActive,
    clearPendingRetry,
    isReducedMotion,
    props.enabled,
    props.environmentId,
    props.resetKey,
    props.snapshot?.starTransfer,
  ]);

  const contextValue = useMemo<BotMascotTransferContextValue>(
    () => ({ registry, flight, localHint, measureRelativeToHost }),
    [registry, flight, localHint, measureRelativeToHost],
  );

  return (
    <View
      ref={hostRef}
      collapsable={false}
      onLayout={handleHostLayout}
      style={[{ position: "relative" }, props.style]}
      testID={props.testID ?? "bot-mascot-transfer-host"}
    >
      <BotMascotTransferContext.Provider value={contextValue}>
        {props.children}
        <BotMascotTransferLayer flight={flight} />
      </BotMascotTransferContext.Provider>
    </View>
  );
}

function eyePathForShape(shape: BotMascotShape, frame: BotMascotFrame) {
  const width = shape.eyeW;
  const height = shape.eyeH;
  const eye = frame.glaze.eye;
  return { width, height, eye };
}

function MascotEye(props: {
  readonly eye: BotMascotEyeFrame;
  readonly shape: BotMascotShape;
  readonly frame: BotMascotFrame;
  readonly blinking: boolean;
  readonly testIdSuffix: string;
}) {
  const { eye, shape, frame } = props;
  const { width: w, height: h, eye: eyeColor } = eyePathForShape(shape, frame);
  const { x, y } = eye;
  const side = eye.side === "near" ? -1 : 1;
  const glint = frame.showGlint;
  const glintColor = "#ffffff";
  const scaleY = props.blinking ? 0.18 : 1;
  const nearScale = `translate(${num(x)} ${num(y)}) scale(${num(eye.scaleX)} ${num(scaleY)}) translate(${num(-x)} ${num(-y)})`;

  let content;
  switch (eye.kind) {
    case "capsule": {
      content = (
        <>
          <Rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={w / 2} fill={eyeColor} />
          {glint ? (
            <Ellipse
              cx={x - w * 0.2}
              cy={y - h * 0.27}
              rx={1.9}
              ry={2.1}
              fill={glintColor}
              fillOpacity={0.92}
              transform={`rotate(-24 ${num(x - w * 0.2)} ${num(y - h * 0.27)})`}
            />
          ) : null}
        </>
      );
      break;
    }
    case "arc-up": {
      const hw = w * 0.58;
      const top = y - 4.9;
      const bot = y + 2.5;
      const d = [
        `M ${num(x - hw)} ${num(bot)}`,
        `C ${num(x - hw * 0.92)} ${num(top + 0.2)} ${num(x - hw * 0.4)} ${num(top)} ${num(x)} ${num(top)}`,
        `C ${num(x + hw * 0.4)} ${num(top)} ${num(x + hw * 0.92)} ${num(top + 0.2)} ${num(x + hw)} ${num(bot)}`,
      ].join(" ");
      content = (
        <Path
          d={d}
          fill="none"
          stroke={eyeColor}
          strokeWidth={5.1}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
      break;
    }
    case "focused": {
      const ew = w * 0.98;
      const eh = h * 0.72;
      const cy = y + h * 0.07;
      content = (
        <>
          <Rect x={x - ew / 2} y={cy - eh / 2} width={ew} height={eh} rx={ew / 2} fill={eyeColor} />
          {glint ? (
            <Ellipse
              cx={x - ew * 0.19}
              cy={cy - eh * 0.25}
              rx={1.75}
              ry={1.85}
              fill={glintColor}
              fillOpacity={0.92}
              transform={`rotate(-24 ${num(x - ew * 0.19)} ${num(cy - eh * 0.25)})`}
            />
          ) : null}
        </>
      );
      break;
    }
    case "half-lid": {
      const ew = w * 1.04;
      const eh = h * 0.56;
      const cy = y + h * 0.18;
      const hw = ew / 2;
      const top = cy - eh / 2;
      const bot = cy + eh / 2;
      const k = Math.min(hw * 0.52, eh * 0.36);
      const d = [
        `M ${num(x - hw)} ${num(top + k)}`,
        `C ${num(x - hw)} ${num(top)} ${num(x - hw + k)} ${num(top)} ${num(x - hw + k)} ${num(top)}`,
        `L ${num(x + hw - k)} ${num(top)}`,
        `C ${num(x + hw - k)} ${num(top)} ${num(x + hw)} ${num(top)} ${num(x + hw)} ${num(top + k)}`,
        `C ${num(x + hw)} ${num(cy + eh * 0.22)} ${num(x + hw * 0.56)} ${num(bot)} ${num(x)} ${num(bot)}`,
        `C ${num(x - hw * 0.56)} ${num(bot)} ${num(x - hw)} ${num(cy + eh * 0.22)} ${num(x - hw)} ${num(top + k)} Z`,
      ].join(" ");
      content = (
        <>
          <Path d={d} fill={eyeColor} />
          {glint ? (
            <Ellipse
              cx={x - ew * 0.2}
              cy={cy - eh * 0.14}
              rx={1.35}
              ry={1.1}
              fill={glintColor}
              fillOpacity={0.92}
              transform={`rotate(-24 ${num(x - ew * 0.2)} ${num(cy - eh * 0.14)})`}
            />
          ) : null}
        </>
      );
      break;
    }
    case "alert-round": {
      const ew = w * 1.3;
      const eh = h * 1.02;
      const cy = y - 0.6;
      content = (
        <>
          <Rect x={x - ew / 2} y={cy - eh / 2} width={ew} height={eh} rx={ew / 2} fill={eyeColor} />
          {glint ? (
            <Ellipse
              cx={x - ew * 0.2}
              cy={cy - eh * 0.25}
              rx={2.2}
              ry={2.35}
              fill={glintColor}
              fillOpacity={0.92}
              transform={`rotate(-24 ${num(x - ew * 0.2)} ${num(cy - eh * 0.25)})`}
            />
          ) : null}
        </>
      );
      break;
    }
    case "caret": {
      const hw = w * 0.46;
      const hh = 4.7;
      content = (
        <Path
          d={`M ${num(x - hw)} ${num(y + hh)} L ${num(x)} ${num(y - hh)} L ${num(x + hw)} ${num(y + hh)}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth={5.1}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
      break;
    }
    case "chevron-x": {
      const hw = w * 1.22 * 0.34;
      const hh = h * 0.68 * 0.42;
      const d =
        side < 0
          ? `M ${num(x - hw)} ${num(y - hh)} L ${num(x + hw)} ${num(y)} L ${num(x - hw)} ${num(y + hh)}`
          : `M ${num(x + hw)} ${num(y - hh)} L ${num(x - hw)} ${num(y)} L ${num(x + hw)} ${num(y + hh)}`;
      content = (
        <Path
          d={d}
          fill="none"
          stroke={eyeColor}
          strokeWidth={4.9}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
      break;
    }
    case "dash": {
      const dw = w * 1.12;
      const dh = 4.8;
      content = (
        <Rect x={x - dw / 2} y={y - dh / 2} width={dw} height={dh} rx={dh / 2} fill={eyeColor} />
      );
      break;
    }
  }

  return (
    <G testID={props.testIdSuffix} transform={nearScale}>
      {content}
    </G>
  );
}

export function BotMascot(props: BotMascotProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9]/gu, "");
  const theme = useControlTheme();
  const systemReducedMotion = useSystemReducedMotion();
  const gradientId = `bm-grad-${reactId}`;
  const clipId = `bm-clip-${reactId}`;
  const maskId = `bm-mask-${reactId}`;
  const size = props.size ?? 34;
  const fallback = parseBotMascot(props.mascot, props.botId?.trim() || "bot");
  const baseAppearance = props.appearance ?? fallback;
  const shapeId =
    props.shape !== undefined && BOT_MASCOT_SHAPES.some((shape) => shape.id === props.shape)
      ? props.shape
      : baseAppearance.shape;
  const glazeId =
    props.glaze !== undefined && BOT_MASCOT_GLAZES.some((glaze) => glaze.id === props.glaze)
      ? props.glaze
      : baseAppearance.glaze;
  const appearance: BotMascotAppearance = {
    ...baseAppearance,
    shape: shapeId,
    glaze: glazeId,
  };
  const isBrandStarC = isBrandStarCMascot(appearance) && baseAppearance.customEmoji === undefined;
  const isReducedMotion = props.reducedMotion === true || systemReducedMotion;
  const resolvedAvatarId = props.avatarId?.trim() || props.botId?.trim() || null;
  const coordinatorLookup = useContext(BotMascotCoordinatorContext);
  const transferContext = useContext(BotMascotTransferContext);
  const coordinatorEnvironmentId = coordinatorLookup?.environmentId ?? null;
  const coordinatorSnapshot = coordinatorLookup?.snapshot ?? null;
  const coordinatorBot =
    coordinatorEnvironmentId !== null && coordinatorSnapshot !== null && resolvedAvatarId !== null
      ? (coordinatorSnapshot.bots[botMascotAvatarKey(coordinatorEnvironmentId, resolvedAvatarId)] ??
        null)
      : null;
  const hostedLocalHint =
    transferContext?.localHint !== null &&
    transferContext?.localHint !== undefined &&
    resolvedAvatarId !== null &&
    transferContext.localHint.avatarId === resolvedAvatarId
      ? transferContext.localHint
      : null;
  const hostedFlight =
    transferContext?.flight !== null &&
    transferContext?.flight !== undefined &&
    resolvedAvatarId !== null &&
    (transferContext.flight.fromBotId === resolvedAvatarId ||
      transferContext.flight.toBotId === resolvedAvatarId)
      ? transferContext.flight
      : null;
  const hostedFlightRole: "sender" | "receiver" | null =
    hostedFlight === null || resolvedAvatarId === null
      ? null
      : hostedFlight.fromBotId === resolvedAvatarId
        ? "sender"
        : "receiver";
  const hostedFlightProgress = Math.min(0.999, hostedFlight?.progress ?? 0);
  const hostedLocalHandoff: BotMascotHandoffHint | null =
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
  const hostedFlightHandoff: BotMascotHandoffHint | null =
    hostedFlight === null || hostedFlightRole === null
      ? null
      : {
          refId: hostedFlight.id,
          mode: "transfer",
          direction: hostedFlight.direction,
          role: hostedFlightRole,
          startedAtMs: hostedFlight.startedAtMs,
          durationMs: hostedFlight.durationMs,
          progress: hostedFlightProgress,
          partnerVisible: true,
          starVisible: true,
          reactionDelayMs: hostedFlightRole === "receiver" ? 140 : 0,
        };
  const hostedStarTransfer: BotMascotStarTransfer | null =
    hostedFlight === null
      ? null
      : {
          id: hostedFlight.id,
          environmentId: hostedFlight.environmentId,
          fromBotId: hostedFlight.fromBotId,
          toBotId: hostedFlight.toBotId,
          direction: hostedFlight.direction,
          startedAtMs: hostedFlight.startedAtMs,
          durationMs: hostedFlight.durationMs,
          progress: hostedFlightProgress,
        };
  const hostedTransferActive = hostedLocalHint !== null || hostedFlight !== null;
  const coordinatorStarTransfer =
    coordinatorSnapshot?.starTransfer !== null &&
    coordinatorSnapshot?.starTransfer !== undefined &&
    resolvedAvatarId !== null &&
    (coordinatorSnapshot.starTransfer.fromBotId === resolvedAvatarId ||
      coordinatorSnapshot.starTransfer.toBotId === resolvedAvatarId)
      ? coordinatorSnapshot.starTransfer
      : null;
  const resolvedHandoff: BotMascotHandoffHint | null = hostedTransferActive
    ? (hostedLocalHandoff ?? hostedFlightHandoff)
    : transferContext !== null
      ? null
      : (props.handoff ?? coordinatorBot?.handoff ?? null);
  const resolvedStarTransfer: BotMascotStarTransfer | null = hostedTransferActive
    ? hostedStarTransfer
    : transferContext !== null
      ? null
      : (props.starTransfer ?? coordinatorStarTransfer);
  const baseState: BotMascotState = props.state ?? "idle";
  const blockingState = isBlockingMascotState(baseState);
  const coordinatorCelebration: BotMascotCelebration | null = coordinatorBot?.celebration ?? null;
  const displayState: BotMascotState =
    coordinatorCelebration !== null && !blockingState
      ? "done"
      : hostedTransferActive && !blockingState
        ? "working"
        : baseState;
  const baseActivity: BotMascotActivity =
    props.activity ??
    (coordinatorBot?.activity !== undefined && coordinatorBot.activity !== "focus"
      ? coordinatorBot.activity
      : "focus");
  const transferActivity: BotMascotActivity | null = hostedTransferActive
    ? resolvedHandoff?.direction === "to-worker"
      ? "dispatching"
      : "reporting"
    : null;
  const resolvedActivity = transferActivity ?? baseActivity;
  let effectiveYaw = props.yaw;
  let effectivePitch = props.pitch;
  if (!isReducedMotion) {
    if (hostedLocalHint !== null) {
      effectiveYaw = clampGazeUnit(
        (effectiveYaw ?? DEFAULT_BOT_MASCOT_YAW) +
          (hostedLocalHint.direction === "to-worker" ? 0.55 : -0.55),
      );
      effectivePitch = clampGazeUnit((effectivePitch ?? DEFAULT_BOT_MASCOT_PITCH) + 0.05);
    } else if (hostedFlight !== null && hostedFlightRole !== null) {
      const gaze =
        hostedFlightRole === "sender" ? hostedFlight.senderGaze : hostedFlight.receiverGaze;
      effectiveYaw = clampGazeUnit((effectiveYaw ?? DEFAULT_BOT_MASCOT_YAW) + gaze.yaw);
      effectivePitch = clampGazeUnit((effectivePitch ?? DEFAULT_BOT_MASCOT_PITCH) + gaze.pitch);
    }
  }
  const resolvedAllowBlush = props.allowBlush === true || coordinatorCelebration !== null;
  const frame = resolveBotMascotFrame({
    appearance,
    state: displayState,
    size,
    yaw: effectiveYaw,
    pitch: effectivePitch,
    reducedMotion: isReducedMotion,
    activity: resolvedActivity,
    botId: props.botId,
    allowBlush: resolvedAllowBlush,
    handoff: resolvedHandoff,
    starTransfer: resolvedStarTransfer,
  });
  const { shape, glaze } = frame;
  const darkPalette = glaze.dark;
  const isDark = props.dark ?? theme.colorScheme === "dark";
  const light = isDark ? darkPalette.light : glaze.light;
  const mid = isDark ? darkPalette.mid : glaze.mid;
  const shadow = isDark ? darkPalette.shadow : glaze.shadow;
  const ground = isDark ? darkPalette.ground : glaze.ground;

  const [blinking, setBlinking] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules short idle blinks at the bot's personality rhythm
  useEffect(() => {
    if (!frame.allowBlink) return;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    const interval = setInterval(() => {
      setBlinking(true);
      closeTimer = setTimeout(() => setBlinking(false), 130);
    }, frame.blinkIntervalMs);
    return () => {
      clearInterval(interval);
      if (closeTimer !== null) clearTimeout(closeTimer);
    };
  }, [frame.allowBlink, frame.blinkIntervalMs]);
  const blinkingNow = blinking && frame.allowBlink;

  const [pressScale] = useState(() => new Animated.Value(1));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- springs the UI-thread scale when a parent Pressable reports press state
  useEffect(() => {
    if (props.pressed === undefined) return;
    if (isReducedMotion) {
      pressScale.setValue(1);
      return;
    }
    Animated.spring(pressScale, {
      toValue: props.pressed ? 0.94 : 1,
      useNativeDriver: true,
      speed: props.pressed ? 36 : 22,
      bounciness: props.pressed ? 4 : 9,
    }).start();
  }, [isReducedMotion, pressScale, props.pressed]);

  const springTo = (toValue: number) => {
    if (isReducedMotion) {
      pressScale.setValue(1);
      return;
    }
    Animated.spring(pressScale, {
      toValue,
      useNativeDriver: true,
      speed: toValue < 1 ? 36 : 22,
      bounciness: toValue < 1 ? 4 : 9,
    }).start();
  };

  const cutoutInViewBox = (BOT_MASCOT_BADGE_CUTOUT_PX * BOT_MASCOT_VIEWBOX_SIZE) / size;
  const badgeRadius = Math.max(
    BADGE_RADIUS,
    (MIN_BADGE_DIAMETER_PX * BOT_MASCOT_VIEWBOX_SIZE) / (2 * size),
  );
  const pipCutoutRadius = PIP_RADIUS + cutoutInViewBox;
  const badgeCutoutRadius = badgeRadius + cutoutInViewBox;

  const showBadge = props.badge !== false && frame.badgeTone !== "none";
  const badgeColor = frame.badgeTone === "none" ? null : BADGE_COLOR[frame.badgeTone];
  const showPip = frame.state === "needs-you" || frame.state === "failed";
  const pipColor = frame.state === "needs-you" ? "#f6a723" : "#ef5b6b";
  const hasMask = showBadge || showPip;
  const isPlush = frame.material === "plush";
  const showEmoji =
    baseAppearance.customEmoji !== undefined &&
    props.shape === undefined &&
    props.glaze === undefined;

  const bodyTransform = `translate(${num(frame.bodyOffsetX)} ${num(frame.bodyOffsetY)}) rotate(${num(frame.bodyTiltDeg)} 64 104)`;
  const faceTransform = `translate(${num(frame.faceOffsetX)} ${num(frame.faceOffsetY)}) rotate(${num(frame.faceTiltDeg)} 64 76)`;
  const label = props.accessibilityLabel;
  const accessibilityProps =
    label === undefined
      ? {
          accessibilityElementsHidden: true,
          importantForAccessibility: "no-hide-descendants" as const,
        }
      : {
          accessible: true,
          accessibilityRole: "image" as const,
          accessibilityLabel: label,
        };

  const eyes = (
    <G testID="mascot-face" transform={faceTransform}>
      <MascotEye
        eye={frame.nearEye}
        shape={shape}
        frame={frame}
        blinking={blinkingNow}
        testIdSuffix="mascot-eye-near"
      />
      <MascotEye
        eye={frame.farEye}
        shape={shape}
        frame={frame}
        blinking={blinkingNow}
        testIdSuffix="mascot-eye-far"
      />
      {frame.blushOpacity > 0 ? (
        <G testID="mascot-blush" opacity={frame.blushOpacity}>
          <Ellipse
            cx={BOT_MASCOT_VIEWBOX_SIZE / 2 - shape.eyeGap - 4}
            cy={shape.eyeY + 12}
            rx={7}
            ry={3.2}
            fill="#ff8f9e"
          />
          <Ellipse
            cx={BOT_MASCOT_VIEWBOX_SIZE / 2 + shape.eyeGap + 4}
            cy={shape.eyeY + 12}
            rx={7}
            ry={3.2}
            fill="#ff8f9e"
          />
        </G>
      ) : null}
    </G>
  );

  const artwork = (
    <>
      <Ellipse
        cx={shape.groundHalo.cx}
        cy={shape.groundHalo.cy}
        rx={shape.groundHalo.rx}
        ry={shape.groundHalo.ry}
        fill={ground}
        fillOpacity={0.55}
      />
      <Ellipse
        cx={shape.groundShadow.cx}
        cy={shape.groundShadow.cy}
        rx={shape.groundShadow.rx}
        ry={shape.groundShadow.ry}
        fill={ground}
        opacity={0.75}
      />
      <G testID="mascot-body" transform={bodyTransform}>
        {shape.earPaths?.map((path) => (
          <Path
            key={path}
            d={path}
            fill={`url(#${gradientId})`}
            stroke={light}
            strokeOpacity={0.3}
            strokeWidth={1.1}
          />
        ))}
        <Path
          d={shape.bodyPath}
          fill={`url(#${gradientId})`}
          stroke={light}
          strokeOpacity={0.3}
          strokeWidth={1.1}
        />
        <G clipPath={`url(#${clipId})`}>
          <Path d={shape.highlightPath} fill={light} opacity={shape.highlightOpacity} />
          <Path d={shape.innerShadowPath} fill={shadow} opacity={shape.innerShadowOpacity} />
          {shape.seamPath ? (
            <Path
              d={shape.seamPath}
              fill="none"
              stroke={shadow}
              strokeWidth={2.6}
              strokeLinecap="round"
              opacity={0.3}
            />
          ) : null}
          <Path
            d={shape.specularPath}
            fill="none"
            stroke="#ffffff"
            strokeWidth={3.4}
            strokeLinecap="round"
            opacity={0.42}
          />
        </G>
        {eyes}
      </G>
    </>
  );
  const pip = (
    <>
      <Circle cx={shape.pip.x} cy={shape.pip.y} r={PIP_RADIUS} fill={pipColor} />
      <Circle
        cx={shape.pip.x - 1.8}
        cy={shape.pip.y - 1.9}
        r={1.55}
        fill="#ffffff"
        fillOpacity={0.62}
      />
    </>
  );
  const badge = (
    <>
      <Circle cx={BADGE_CENTER.x} cy={BADGE_CENTER.y} r={badgeRadius} fill={badgeColor ?? ""} />
      <Circle
        cx={BADGE_CENTER.x}
        cy={BADGE_CENTER.y}
        r={badgeRadius * 0.42}
        fill="#ffffff"
        fillOpacity={0.28}
      />
      {frame.badgeTone === "working" ? (
        <Circle
          cx={BADGE_CENTER.x}
          cy={BADGE_CENTER.y}
          r={badgeRadius - 2}
          fill="none"
          stroke="#ffffff"
          strokeOpacity={0.35}
          strokeWidth={1.6}
        />
      ) : null}
    </>
  );
  const overlays = (
    <>
      {showPip ? <G testID="mascot-pip">{pip}</G> : null}
      {showBadge && badgeColor !== null ? <G testID="mascot-badge">{badge}</G> : null}
    </>
  );

  let visual;
  if (isBrandStarC) {
    const brandScale = BRAND_MASCOT_VIEWBOX_SIZE / BOT_MASCOT_VIEWBOX_SIZE;
    const activityEyeOffsetX = frame.nearEye.x - (BOT_MASCOT_VIEWBOX_SIZE / 2 - shape.eyeGap);
    const activityEyeOffsetY = frame.nearEye.y - shape.eyeY;
    const eyeOffsetX = (frame.faceOffsetX + activityEyeOffsetX) * brandScale;
    const eyeOffsetY = (frame.faceOffsetY + activityEyeOffsetY) * brandScale;
    const starOffsetX =
      !isReducedMotion && frame.state !== "idle" && frame.state !== "paused"
        ? frame.starDeflectionOffsetPx * frame.starDeflectionSign
        : 0;
    const bodyOffsetX = (frame.bodyOffsetX * size) / BOT_MASCOT_VIEWBOX_SIZE;
    const bodyOffsetY = (frame.bodyOffsetY * size) / BOT_MASCOT_VIEWBOX_SIZE;
    const brandOverlays = (
      <>
        {showPip ? (
          <G testID="mascot-pip">
            <Circle
              cx={BRAND_PIP_CENTER.x}
              cy={BRAND_PIP_CENTER.y}
              r={PIP_RADIUS}
              fill={pipColor}
            />
            <Circle
              cx={BRAND_PIP_CENTER.x - 1.8}
              cy={BRAND_PIP_CENTER.y - 1.9}
              r={1.55}
              fill="#ffffff"
              fillOpacity={0.62}
            />
          </G>
        ) : null}
        {showBadge && badgeColor !== null ? <G testID="mascot-badge">{badge}</G> : null}
      </>
    );
    visual = (
      <Animated.View style={{ width: size, height: size, transform: [{ scale: pressScale }] }}>
        <View
          style={{
            width: size,
            height: size,
            opacity: frame.state === "paused" ? 0.92 : 1,
            transform: [
              { translateX: bodyOffsetX },
              { translateY: bodyOffsetY },
              { rotate: `${frame.bodyTiltDeg}deg` },
            ],
          }}
        >
          <ChaosBrandMascot
            size={size}
            starAway={frame.hideInPlaceStar}
            reducedMotion={isReducedMotion}
            eyeOffsetX={eyeOffsetX}
            eyeOffsetY={eyeOffsetY}
            eyeScaleY={blinkingNow ? 0.12 : 1}
            eyeMood={brandEyeMoodFor(frame.eyeKind)}
            blushOpacity={frame.blushOpacity}
            starOffsetX={starOffsetX}
            starOffsetY={0}
            accessibilityLabel={props.accessibilityLabel}
            testID={props.testID}
          />
        </View>
        {showPip || (showBadge && badgeColor !== null) ? (
          <Svg
            width={size}
            height={size}
            viewBox={BOT_MASCOT_VIEWBOX}
            style={{ position: "absolute", left: 0, top: 0 }}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            testID={props.testID === undefined ? undefined : `${props.testID}-overlays`}
          >
            {brandOverlays}
          </Svg>
        ) : null}
      </Animated.View>
    );
  } else if (showEmoji && baseAppearance.customEmoji !== undefined) {
    visual = (
      <Animated.View
        style={{
          width: size,
          height: size,
          alignItems: "center",
          justifyContent: "center",
          transform: [{ scale: pressScale }],
        }}
      >
        <Text
          testID={props.testID}
          style={{ fontSize: size * 0.88, lineHeight: size, textAlign: "center" }}
          {...accessibilityProps}
        >
          {baseAppearance.customEmoji}
        </Text>
      </Animated.View>
    );
  } else if (isPlush) {
    const plushBodyStyle = {
      position: "absolute" as const,
      width: size,
      height: size,
      transform: [
        { translateX: (frame.bodyOffsetX * size) / BOT_MASCOT_VIEWBOX_SIZE },
        { translateY: (frame.bodyOffsetY * size) / BOT_MASCOT_VIEWBOX_SIZE },
        { rotate: `${frame.bodyTiltDeg}deg` },
      ],
    };
    visual = (
      <Animated.View style={{ width: size, height: size, transform: [{ scale: pressScale }] }}>
        <Image
          testID="mascot-plush-image"
          source={getBotMascotPlushAssetSource(shape.id, glaze.id)}
          accessible={false}
          style={plushBodyStyle}
          resizeMode="contain"
        />
        <Svg
          width={size}
          height={size}
          viewBox={BOT_MASCOT_VIEWBOX}
          opacity={frame.state === "paused" ? 0.92 : 1}
          testID={props.testID}
          {...accessibilityProps}
        >
          <G testID="mascot-plush-eyes">{eyes}</G>
          {overlays}
        </Svg>
      </Animated.View>
    );
  } else {
    visual = (
      <Animated.View style={{ width: size, height: size, transform: [{ scale: pressScale }] }}>
        <Svg
          width={size}
          height={size}
          viewBox={BOT_MASCOT_VIEWBOX}
          opacity={frame.state === "paused" ? 0.92 : 1}
          testID={props.testID}
          {...accessibilityProps}
        >
          <Defs>
            <LinearGradient
              id={gradientId}
              gradientUnits="userSpaceOnUse"
              x1={20}
              y1={16}
              x2={108}
              y2={120}
            >
              <Stop offset={0} stopColor={light} />
              <Stop offset={0.46} stopColor={mid} />
              <Stop offset={1} stopColor={shadow} />
            </LinearGradient>
            <ClipPath id={clipId}>
              {shape.earPaths?.map((path) => (
                <Path key={`clip-${path}`} d={path} />
              ))}
              <Path d={shape.bodyPath} />
            </ClipPath>
            <Mask
              id={maskId}
              maskType="luminance"
              maskUnits="userSpaceOnUse"
              x={0}
              y={0}
              width={BOT_MASCOT_VIEWBOX_SIZE}
              height={BOT_MASCOT_VIEWBOX_SIZE}
            >
              <Rect
                x={0}
                y={0}
                width={BOT_MASCOT_VIEWBOX_SIZE}
                height={BOT_MASCOT_VIEWBOX_SIZE}
                fill="#ffffff"
              />
              {showPip ? (
                <Circle cx={shape.pip.x} cy={shape.pip.y} r={pipCutoutRadius} fill="#000000" />
              ) : null}
              {showBadge ? (
                <Circle
                  cx={BADGE_CENTER.x}
                  cy={BADGE_CENTER.y}
                  r={badgeCutoutRadius}
                  fill="#000000"
                />
              ) : null}
            </Mask>
          </Defs>
          {hasMask ? (
            <G testID="mascot-artwork" mask={`url(#${maskId})`}>
              {artwork}
            </G>
          ) : (
            <G testID="mascot-artwork">{artwork}</G>
          )}
          {overlays}
        </Svg>
      </Animated.View>
    );
  }

  const anchorRef = useRef<ComponentRef<typeof View> | null>(null);
  const layoutRef = useRef<BotMascotTransferRect | null>(null);
  const rectRef = useRef<BotMascotTransferRect | null>(null);
  const registryRef = useRef<BotMascotTransferRegistry | null>(transferContext?.registry ?? null);
  const measureRef = useRef<BotMascotTransferContextValue["measureRelativeToHost"] | null>(
    transferContext?.measureRelativeToHost ?? null,
  );
  const remeasure = useCallback(() => {
    const measure = measureRef.current;
    const node = anchorRef.current;
    const fallback = layoutRef.current;
    const apply = (rect: BotMascotTransferRect | null) => {
      const previous = rectRef.current;
      const same =
        previous === rect ||
        (previous !== null &&
          rect !== null &&
          previous.x === rect.x &&
          previous.y === rect.y &&
          previous.width === rect.width &&
          previous.height === rect.height);
      if (same) return;
      rectRef.current = rect;
      registryRef.current?.notify();
    };
    if (measure !== null && node !== null) {
      measure(node as unknown as MeasurableNode, fallback, apply);
    } else if (fallback !== null) {
      apply(fallback);
    } else {
      apply(null);
    }
  }, []);
  const handleMascotLayout = (event: LayoutChangeEvent) => {
    const layout = event.nativeEvent?.layout;
    if (layout === undefined) return;
    layoutRef.current = {
      x: layout.x,
      y: layout.y,
      width: layout.width,
      height: layout.height,
    };
    remeasure();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this mounted avatar with its transfer host and measures its live layout rect
  useEffect(() => {
    const registry = transferContext?.registry ?? null;
    const avatarId = resolvedAvatarId;
    if (registry === null || avatarId === null || avatarId.length === 0) return;
    registryRef.current = registry;
    measureRef.current = transferContext?.measureRelativeToHost ?? null;
    const entry: BotMascotTransferRegistration = {
      key: reactId,
      avatarId,
      isBrandStarC,
      getRect: () => rectRef.current,
      remeasure,
    };
    const unregister = registry.register(entry);
    remeasure();
    return () => {
      unregister();
      registryRef.current = null;
    };
  }, [
    isBrandStarC,
    reactId,
    remeasure,
    resolvedAvatarId,
    transferContext?.measureRelativeToHost,
    transferContext?.registry,
  ]);

  let rendered: ReactNode;
  if (props.onPress !== undefined) {
    const hitSlop = Math.max(0, (44 - size) / 2);
    rendered = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel}
        onPress={props.onPress}
        onPressIn={() => springTo(0.94)}
        onPressOut={() => springTo(1)}
        hitSlop={hitSlop > 0 ? hitSlop : undefined}
        style={{
          minWidth: Math.max(44, size),
          minHeight: Math.max(44, size),
          alignItems: "center",
          justifyContent: "center",
        }}
        testID={props.testID === undefined ? undefined : `${props.testID}-pressable`}
      >
        {visual}
      </Pressable>
    );
  } else {
    rendered = visual;
  }
  if (transferContext === null || resolvedAvatarId === null || resolvedAvatarId.length === 0) {
    return rendered;
  }
  return (
    <View
      ref={anchorRef}
      collapsable={false}
      onLayout={handleMascotLayout}
      style={
        props.onPress === undefined
          ? { width: size, height: size, alignItems: "center", justifyContent: "center" }
          : { alignItems: "center", justifyContent: "center" }
      }
      testID={props.testID === undefined ? undefined : `${props.testID}-anchor`}
    >
      {rendered}
    </View>
  );
}

export default BotMascot;
