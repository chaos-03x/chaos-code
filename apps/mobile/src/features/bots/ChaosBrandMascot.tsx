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
import { useId } from "react";
import Svg, { Defs, Ellipse, G, Path, RadialGradient, Rect, Stop } from "react-native-svg";

export interface ChaosBrandMascotProps {
  readonly size?: number;
  readonly starAway?: boolean;
  /** Accepted for API parity; the brand mark itself is static at every size. */
  readonly reducedMotion?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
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
  const largeSpark = CHAOS_BRAND_MASCOT_SPARK;
  const smallSpark = CHAOS_BRAND_MASCOT_SMALL.spark;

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
          <G testID="chaos-brand-mascot-eyes" fill={CHAOS_BRAND_MASCOT_PALETTE.eye}>
            <Rect
              testID="chaos-brand-mascot-eye-near"
              x={smallEyes.center.x - smallEyes.offsetX - smallEyes.width / 2}
              y={smallEyes.center.y - smallEyes.height / 2}
              width={smallEyes.width}
              height={smallEyes.height}
              rx={smallEyes.radius}
            />
            <Rect
              testID="chaos-brand-mascot-eye-far"
              x={smallEyes.center.x + smallEyes.offsetX - smallEyes.width / 2}
              y={smallEyes.center.y - smallEyes.height / 2}
              width={smallEyes.width}
              height={smallEyes.height}
              rx={smallEyes.radius}
            />
          </G>
          {props.starAway === true ? null : (
            <G
              testID="chaos-brand-mascot-spark"
              transform={`translate(${smallSpark.x} ${smallSpark.y}) scale(${smallSpark.scale})`}
              fill={smallSpark.color}
            >
              <Path d={smallSpark.path} />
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
          <G
            testID="chaos-brand-mascot-eyes"
            transform={`translate(${largeEyes.center.x} ${largeEyes.center.y})`}
          >
            {[-1, 1].map((side) => (
              <G
                key={side}
                testID={side < 0 ? "chaos-brand-mascot-eye-near" : "chaos-brand-mascot-eye-far"}
                transform={`translate(${side * largeEyes.offsetX} 0)`}
              >
                <Rect
                  x={-largeEyes.width / 2}
                  y={-largeEyes.height / 2}
                  width={largeEyes.width}
                  height={largeEyes.height}
                  rx={largeEyes.radius}
                  fill={CHAOS_BRAND_MASCOT_PALETTE.eye}
                />
                <Ellipse
                  cx={largeEyes.catchlight.dx}
                  cy={largeEyes.catchlight.dy}
                  rx={largeEyes.catchlight.rx}
                  ry={largeEyes.catchlight.ry}
                  fill={CHAOS_BRAND_MASCOT_PALETTE.white}
                  opacity={largeEyes.catchlight.opacity}
                />
              </G>
            ))}
          </G>
          {props.starAway === true ? null : (
            <G
              testID="chaos-brand-mascot-spark"
              transform={`translate(${largeSpark.x} ${largeSpark.y}) scale(${largeSpark.scale})`}
              fill={largeSpark.color}
            >
              <Path d={largeSpark.path} />
            </G>
          )}
        </>
      )}
    </Svg>
  );
}

export default ChaosBrandMascot;
