import {
  BOT_MASCOT_BADGE_CUTOUT_PX,
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_SHAPES,
  BOT_MASCOT_VIEWBOX,
  BOT_MASCOT_VIEWBOX_SIZE,
  parseBotMascot,
  resolveBotMascotFrame,
  type BotMascotAppearance,
  type BotMascotBadgeTone,
  type BotMascotEyeFrame,
  type BotMascotFrame,
  type BotMascotGlazeId,
  type BotMascotShape,
  type BotMascotShapeId,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import { useId } from "react";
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

export interface BotMascotProps {
  readonly botId?: string | null;
  readonly mascot?: string | null;
  readonly appearance?: BotMascotAppearance | null;
  readonly shape?: BotMascotShapeId;
  readonly glaze?: BotMascotGlazeId;
  readonly state?: BotMascotState;
  readonly size?: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly reducedMotion?: boolean;
  /** Uses the darker glaze palette meant for dark surfaces. */
  readonly dark?: boolean;
  /** Defaults to true; the badge still only draws for active status tones. */
  readonly badge?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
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
  readonly testIdSuffix: string;
}) {
  const { eye, shape, frame } = props;
  const { width: w, height: h, eye: eyeColor } = eyePathForShape(shape, frame);
  const { x, y } = eye;
  const side = eye.side === "near" ? -1 : 1;
  const glint = frame.showGlint;
  const glintColor = "#ffffff";
  const nearScale = `translate(${num(x)} ${num(y)}) scale(${num(eye.scaleX)} 1) translate(${num(-x)} ${num(-y)})`;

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
    kind: "ceramic",
    shape: shapeId,
    glaze: glazeId,
  };
  const frame = resolveBotMascotFrame({
    appearance,
    state: props.state ?? "idle",
    size,
    yaw: props.yaw,
    pitch: props.pitch,
    reducedMotion: props.reducedMotion,
  });
  const { shape, glaze } = frame;
  const darkPalette = glaze.dark;
  const isDark = props.dark ?? theme.colorScheme === "dark";
  const light = isDark ? darkPalette.light : glaze.light;
  const mid = isDark ? darkPalette.mid : glaze.mid;
  const shadow = isDark ? darkPalette.shadow : glaze.shadow;
  const ground = isDark ? darkPalette.ground : glaze.ground;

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
      <G transform={bodyTransform}>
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
        <G transform={faceTransform}>
          <MascotEye
            eye={frame.nearEye}
            shape={shape}
            frame={frame}
            testIdSuffix="mascot-eye-near"
          />
          <MascotEye eye={frame.farEye} shape={shape} frame={frame} testIdSuffix="mascot-eye-far" />
        </G>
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

  return (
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
            <Circle cx={BADGE_CENTER.x} cy={BADGE_CENTER.y} r={badgeCutoutRadius} fill="#000000" />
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
      {showPip ? <G testID="mascot-pip">{pip}</G> : null}
      {showBadge && badgeColor !== null ? <G testID="mascot-badge">{badge}</G> : null}
    </Svg>
  );
}

export default BotMascot;
