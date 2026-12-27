import {
  CHAOS_BRAND_MASCOT_CONTOUR,
  CHAOS_BRAND_MASCOT_EYES,
  CHAOS_BRAND_MASCOT_GLAZE_GRADIENT,
  CHAOS_BRAND_MASCOT_HIGHLIGHT,
  CHAOS_BRAND_MASCOT_PALETTE,
  CHAOS_BRAND_MASCOT_SMALL,
  CHAOS_BRAND_MASCOT_SPARK,
  CHAOS_BRAND_MASCOT_VIEWBOX,
} from "@t3tools/client-runtime/bots";
import { useId, type ReactNode } from "react";
import Svg, { Defs, Ellipse, G, Path, RadialGradient, Rect, Stop } from "react-native-svg";

export type ChaosBrandMascotEyeMood =
  | "normal"
  | "blink"
  | "happy"
  | "squint"
  | "wide"
  | "sleepy"
  | "sad"
  | "paused";

export interface ChaosBrandMascotProps {
  readonly size?: number;
  readonly starAway?: boolean;
  /** Accepted for API parity; the brand mark itself is static at every size. */
  readonly reducedMotion?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly eyeOffsetX?: number;
  readonly eyeOffsetY?: number;
  readonly eyeScaleY?: number;
  readonly eyeMood?: ChaosBrandMascotEyeMood;
  readonly blushOpacity?: number;
  readonly starOffsetX?: number;
  readonly starOffsetY?: number;
}

type ChaosBrandMascotEyeGeometry =
  | typeof CHAOS_BRAND_MASCOT_EYES
  | typeof CHAOS_BRAND_MASCOT_SMALL.eyes;

const CHAOS_BRAND_MASCOT_BLUSH = "#ff9a8a";

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

function num(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(/0+$/u, "").replace(/\.$/u, "");
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function renderBrandEye(
  mood: ChaosBrandMascotEyeMood,
  eyes: ChaosBrandMascotEyeGeometry,
  side: -1 | 1,
  showCatchlight: boolean,
  eyeColor: string,
  testID?: string,
): ReactNode {
  const width = eyes.width;
  const height = eyes.height;
  const stroke = Math.max(2.2, height * 0.17);
  const catchlight = showCatchlight ? (
    <Ellipse
      cx={CHAOS_BRAND_MASCOT_EYES.catchlight.dx}
      cy={CHAOS_BRAND_MASCOT_EYES.catchlight.dy}
      rx={CHAOS_BRAND_MASCOT_EYES.catchlight.rx}
      ry={CHAOS_BRAND_MASCOT_EYES.catchlight.ry}
      fill={CHAOS_BRAND_MASCOT_PALETTE.white}
      opacity={CHAOS_BRAND_MASCOT_EYES.catchlight.opacity}
    />
  ) : null;
  switch (mood) {
    case "blink":
      return (
        <Rect
          testID={testID}
          x={-width / 2}
          y={-height * 0.09}
          width={width}
          height={height * 0.18}
          rx={height * 0.09}
          fill={eyeColor}
        />
      );
    case "happy":
      return (
        <Path
          testID={testID}
          d={`M ${-width / 2} ${height * 0.12} Q 0 ${-height * 0.48} ${width / 2} ${height * 0.12}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth={stroke}
          strokeLinecap="round"
        />
      );
    case "squint":
      return (
        <>
          <Rect
            testID={testID}
            x={-width / 2}
            y={-height * 0.38}
            width={width}
            height={height * 0.78}
            rx={width / 2}
            fill={eyeColor}
          />
          {catchlight}
        </>
      );
    case "wide":
      return (
        <>
          <Ellipse
            testID={testID}
            cx={0}
            cy={0}
            rx={width * 0.62}
            ry={height * 0.58}
            fill={eyeColor}
          />
          {catchlight}
        </>
      );
    case "sleepy":
      return (
        <>
          <Path
            testID={testID}
            d={`M ${-width / 2} 0 A ${width / 2} ${height / 2} 0 0 0 ${width / 2} 0 Z`}
            fill={eyeColor}
          />
          <Path
            d={`M ${-width / 2} 0 H ${width / 2}`}
            stroke={eyeColor}
            strokeWidth={Math.max(1.8, stroke * 0.7)}
            strokeLinecap="round"
          />
        </>
      );
    case "sad": {
      const inward = side === -1 ? 1 : -1;
      return (
        <Path
          testID={testID}
          d={`M ${-width * 0.34 * inward} ${-height * 0.36} L ${width * 0.28 * inward} 0 L ${-width * 0.34 * inward} ${height * 0.36}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    }
    case "paused":
      return (
        <Path
          testID={testID}
          d={`M ${-width / 2} 0 H ${width / 2}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth={stroke}
          strokeLinecap="round"
        />
      );
    case "normal":
    default:
      return (
        <>
          <Rect
            testID={testID}
            x={-width / 2}
            y={-height / 2}
            width={width}
            height={height}
            rx={eyes.radius}
            fill={eyeColor}
          />
          {catchlight}
        </>
      );
  }
}

function BrandBlush(props: {
  readonly eyes: ChaosBrandMascotEyeGeometry;
  readonly small: boolean;
  readonly opacity: number;
  readonly shiftX: number;
  readonly shiftY: number;
}) {
  const inset = props.small ? 7.2 : 5.4;
  const nearX = props.eyes.center.x - props.eyes.spacing / 2 - inset + props.shiftX;
  const farX = props.eyes.center.x + props.eyes.spacing / 2 + inset + props.shiftX;
  const y = props.eyes.center.y + (props.small ? 10.4 : 9.4) + props.shiftY;
  const rx = props.small ? 4 : 3.2;
  const ry = props.small ? 2.4 : 2;
  return (
    <G testID="chaos-brand-mascot-blush" opacity={props.opacity}>
      <Ellipse cx={num(nearX)} cy={num(y)} rx={rx} ry={ry} fill={CHAOS_BRAND_MASCOT_BLUSH} />
      <Ellipse cx={num(farX)} cy={num(y)} rx={rx} ry={ry} fill={CHAOS_BRAND_MASCOT_BLUSH} />
    </G>
  );
}

export function ChaosBrandMascot(props: ChaosBrandMascotProps) {
  const requestedSize = props.size ?? 48;
  const size = Number.isFinite(requestedSize) ? Math.max(0, requestedSize) : 48;
  const small = size <= 32;
  const gradientId = `chaos-star-c-${useId().replace(/[^a-zA-Z0-9]/gu, "")}`;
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
  const smallEyes = CHAOS_BRAND_MASCOT_SMALL.eyes;
  const largeEyes = CHAOS_BRAND_MASCOT_EYES;
  const smallSpark = CHAOS_BRAND_MASCOT_SMALL.spark;
  const largeSpark = CHAOS_BRAND_MASCOT_SPARK;
  const spark = small ? smallSpark : largeSpark;
  const eyeMood = props.eyeMood ?? "normal";
  const eyeOffsetX = finiteOr(props.eyeOffsetX, 0);
  const eyeOffsetY = finiteOr(props.eyeOffsetY, 0);
  const eyeScaleY = Math.max(0.05, finiteOr(props.eyeScaleY, 1));
  const blushOpacity = Math.min(1, Math.max(0, finiteOr(props.blushOpacity, 0)));
  const starOffsetX = finiteOr(props.starOffsetX, 0);
  const starOffsetY = finiteOr(props.starOffsetY, 0);
  const eyeColor = CHAOS_BRAND_MASCOT_PALETTE.eye;
  const largeEyesTransform = `translate(${num(largeEyes.center.x + eyeOffsetX)} ${num(largeEyes.center.y + eyeOffsetY)})${eyeScaleY !== 1 ? ` scale(1 ${num(eyeScaleY)})` : ""}`;
  const smallEyesTransformParts: Array<string> = [];
  if (eyeOffsetX !== 0 || eyeOffsetY !== 0) {
    smallEyesTransformParts.push(`translate(${num(eyeOffsetX)} ${num(eyeOffsetY)})`);
  }
  if (eyeScaleY !== 1) {
    smallEyesTransformParts.push(
      `translate(${num(smallEyes.center.x)} ${num(smallEyes.center.y)}) scale(1 ${num(eyeScaleY)}) translate(${num(-smallEyes.center.x)} ${num(-smallEyes.center.y)})`,
    );
  }
  const smallEyesTransform =
    smallEyesTransformParts.length > 0 ? smallEyesTransformParts.join(" ") : undefined;
  const sparkTransform = `translate(${num(spark.x + starOffsetX)} ${num(spark.y + starOffsetY)}) scale(${spark.scale})`;

  return (
    <Svg
      width={size}
      height={size}
      viewBox={CHAOS_BRAND_MASCOT_VIEWBOX}
      testID={props.testID}
      {...accessibilityProps}
    >
      {small ? (
        <>
          <Path
            testID="chaos-brand-mascot-body"
            d={CHAOS_BRAND_MASCOT_CONTOUR.path}
            fill={CHAOS_BRAND_MASCOT_SMALL.fill}
          />
          <G testID="chaos-brand-mascot-eyes" transform={smallEyesTransform}>
            {([-1, 1] as const).map((side) => (
              <G
                key={side}
                transform={`translate(${num(smallEyes.center.x + side * smallEyes.offsetX)} ${num(smallEyes.center.y)})`}
              >
                {renderBrandEye(
                  eyeMood,
                  smallEyes,
                  side,
                  false,
                  eyeColor,
                  side < 0 ? "chaos-brand-mascot-eye-near" : "chaos-brand-mascot-eye-far",
                )}
              </G>
            ))}
          </G>
          {blushOpacity > 0 ? (
            <BrandBlush
              eyes={smallEyes}
              small
              opacity={blushOpacity}
              shiftX={eyeOffsetX}
              shiftY={eyeOffsetY}
            />
          ) : null}
          {props.starAway === true ? null : (
            <G testID="chaos-brand-mascot-spark" transform={sparkTransform} fill={spark.color}>
              <Path d={spark.path} />
            </G>
          )}
        </>
      ) : (
        <>
          <Defs>
            <RadialGradient
              id={gradientId}
              cx={percent(CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.cx)}
              cy={percent(CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.cy)}
              r={percent(CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.r)}
            >
              {CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.stops.map((stop) => (
                <Stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
              ))}
            </RadialGradient>
          </Defs>
          <Path
            testID="chaos-brand-mascot-body"
            d={CHAOS_BRAND_MASCOT_CONTOUR.path}
            fill={`url(#${gradientId})`}
          />
          <Path
            testID="chaos-brand-mascot-highlight"
            d={CHAOS_BRAND_MASCOT_HIGHLIGHT.path}
            stroke={CHAOS_BRAND_MASCOT_HIGHLIGHT.color}
            strokeWidth={CHAOS_BRAND_MASCOT_HIGHLIGHT.strokeWidth}
            strokeLinecap={CHAOS_BRAND_MASCOT_HIGHLIGHT.strokeLinecap}
            fill="none"
            opacity={CHAOS_BRAND_MASCOT_HIGHLIGHT.opacity}
          />
          <G testID="chaos-brand-mascot-eyes" transform={largeEyesTransform}>
            {([-1, 1] as const).map((side) => (
              <G
                key={side}
                testID={side < 0 ? "chaos-brand-mascot-eye-near" : "chaos-brand-mascot-eye-far"}
                transform={`translate(${num(side * largeEyes.offsetX)} 0)`}
              >
                {renderBrandEye(eyeMood, largeEyes, side, true, eyeColor)}
              </G>
            ))}
          </G>
          {blushOpacity > 0 ? (
            <BrandBlush
              eyes={largeEyes}
              small={false}
              opacity={blushOpacity}
              shiftX={eyeOffsetX}
              shiftY={eyeOffsetY}
            />
          ) : null}
          {props.starAway === true ? null : (
            <G testID="chaos-brand-mascot-spark" transform={sparkTransform} fill={spark.color}>
              <Path d={spark.path} />
            </G>
          )}
        </>
      )}
    </Svg>
  );
}

export default ChaosBrandMascot;
