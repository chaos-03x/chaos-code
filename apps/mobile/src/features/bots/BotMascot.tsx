import {
  BOT_MASCOT_BADGE_CUTOUT_PX,
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_SHAPES,
  BOT_MASCOT_VIEWBOX,
  BOT_MASCOT_VIEWBOX_SIZE,
  botMascotAvatarKey,
  botMascotEventKey,
  BotMascotEventCoordinator,
  parseBotMascot,
  resolveBotMascotFrame,
  type BotMascotActivity,
  type BotMascotAppearance,
  type BotMascotBadgeTone,
  type BotMascotCelebration,
  type BotMascotEvent,
  type BotMascotEyeFrame,
  type BotMascotFrame,
  type BotMascotGlazeId,
  type BotMascotPreemptReason,
  type BotMascotShape,
  type BotMascotShapeId,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import { useEffect, useId, useState } from "react";
import { AccessibilityInfo, Animated, Image, Pressable, Text } from "react-native";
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

export interface BotMascotProps {
  readonly botId?: string | null;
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
const BADGE_RADIUS = 13;
const PIP_RADIUS = 5.7;
const MIN_BADGE_DIAMETER_PX = 8;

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
  const isReducedMotion = props.reducedMotion === true || systemReducedMotion;
  const frame = resolveBotMascotFrame({
    appearance,
    state: props.state ?? "idle",
    size,
    yaw: props.yaw,
    pitch: props.pitch,
    reducedMotion: isReducedMotion,
    activity: props.activity,
    botId: props.botId,
    allowBlush: props.allowBlush === true,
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
  if (showEmoji && baseAppearance.customEmoji !== undefined) {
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

  if (props.onPress !== undefined) {
    const hitSlop = Math.max(0, (44 - size) / 2);
    return (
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
  }
  return visual;
}

export default BotMascot;
