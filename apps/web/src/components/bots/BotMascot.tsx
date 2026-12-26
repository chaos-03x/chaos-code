/* oxlint-disable shadcn/no-unknown-classes -- mascot classes are defined in BotMascot.css. */
import {
  DEFAULT_BOT_MASCOT_PITCH,
  DEFAULT_BOT_MASCOT_YAW,
  parseBotMascot,
  resolveBotMascotFrame,
  resolveBotMascotState,
  type BotMascotAppearance,
  type BotMascotBadgeTone,
  type BotMascotEyeFrame,
  type BotMascotEyeKind,
  type BotMascotGlazeId,
  type BotMascotShape,
  type BotMascotShapeId,
  type BotMascotState,
  type BotMascotStateInput,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
} from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";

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

function hashBotMascotSeed(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(-1, value));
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
      query.addEventListener("change", () => {
        for (const listener of listeners) listener();
      });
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
  const frame = resolveBotMascotFrame({
    appearance: resolvedAppearance,
    state: resolvedState,
    size: resolvedSize,
    yaw: gaze.yaw,
    pitch: gaze.pitch,
    reducedMotion: isReducedMotion,
  });
  const shape = frame.shape;
  const glaze = frame.glaze;
  const seed = hashBotMascotSeed(`${seedText}:${frame.appearance.shape}:${frame.appearance.glaze}`);
  const bodyGradientId = `bm-body-${generatedId}`;
  const clipId = `bm-clip-${generatedId}`;
  const pointerGazeActive = allowPointerGaze && frame.allowPointerGaze;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps pointer gaze in step with the owner window's pointermove while mounted
  useEffect(() => {
    if (!pointerGazeActive || typeof ownerWindow.requestAnimationFrame !== "function") return;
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
      ownerWindow.removeEventListener("pointermove", onPointerMove);
      if (raf !== 0) ownerWindow.cancelAnimationFrame(raf);
    };
  }, [pointerGazeActive, ownerWindow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses ambient motion while the mascot is offscreen or the owner window is unfocused
  useEffect(() => {
    if (!frame.allowMotion) return;
    const node = rootRef.current;
    const doc = ownerWindow.document;
    if (node === null || doc === undefined || typeof ownerWindow.addEventListener !== "function") {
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
        doc.visibilityState !== "hidden" && (typeof doc.hasFocus !== "function" || doc.hasFocus());
      update();
    };
    syncFocus();
    ownerWindow.addEventListener("focus", syncFocus);
    ownerWindow.addEventListener("blur", syncFocus);
    doc.addEventListener("visibilitychange", syncFocus);
    return () => {
      observer?.disconnect();
      ownerWindow.removeEventListener("focus", syncFocus);
      ownerWindow.removeEventListener("blur", syncFocus);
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
      blinkTimer = ownerWindow.setTimeout(
        () => {
          blinkTimer = null;
          setBlinking(true);
          clearTimer = ownerWindow.setTimeout(() => {
            clearTimer = null;
            setBlinking(false);
            scheduleNext();
          }, 580);
        },
        7000 + (seed % 4000),
      );
    };
    scheduleNext();
    return () => {
      if (blinkTimer !== null) ownerWindow.clearTimeout(blinkTimer);
      if (clearTimer !== null) ownerWindow.clearTimeout(clearTimer);
      setBlinking(false);
    };
  }, [ambientActive, frame.allowBlink, frame.allowMotion, ownerWindow, seed]);

  const tone: BotMascotBadgeTone = badgeTone ?? frame.badgeTone;
  const showBadge = badge && tone !== "none";
  const style = {
    "--bm-size": `${frame.size}px`,
    "--bm-pose-x": `${frame.bodyOffsetX}px`,
    "--bm-pose-y": `${frame.bodyOffsetY}px`,
    "--bm-pose-r": `${frame.bodyTiltDeg}deg`,
    "--bm-face-x": `${frame.faceOffsetX}px`,
    "--bm-face-y": `${frame.faceOffsetY}px`,
    "--bm-face-r": `${frame.faceTiltDeg}deg`,
    "--bm-near": frame.nearScaleX,
    "--bm-far": frame.farScaleX,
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
    `bm-mascot--state-${frame.state}`,
    frame.size >= 60 ? "bm-mascot--lg" : frame.size >= 30 ? "bm-mascot--md" : "bm-mascot--sm",
    frame.size <= 24 ? "bm-mascot--compact" : "",
    frame.allowMotion ? "" : "bm-mascot--still",
    frame.allowBlink ? "bm-mascot--blink" : "",
    ambientActive && frame.allowMotion ? "bm-mascot--ambient" : "",
    blinking && ambientActive && frame.allowBlink && frame.allowMotion ? "bm-mascot--blinking" : "",
    pointerGazeActive ? "bm-mascot--live" : "",
    className ?? "",
  ]
    .filter((entry) => entry.length > 0)
    .join(" ");
  const pipColor =
    frame.state === "failed"
      ? "#e4576a"
      : frame.state === "needs-you"
        ? "#f6a723"
        : frame.state === "done"
          ? "#1fa77e"
          : null;

  return (
    <span
      ref={rootRef}
      className={classes}
      style={style}
      role={label !== undefined ? "img" : undefined}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      data-bot-mascot-state={frame.state}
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
              </g>
              {pipColor !== null ? (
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
              ) : null}
            </g>
          </svg>
        )}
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
