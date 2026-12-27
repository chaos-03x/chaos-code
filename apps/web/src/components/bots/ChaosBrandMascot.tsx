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
import { useId, type CSSProperties, type ReactElement, type ReactNode } from "react";

/* oxlint-disable shadcn/no-unknown-classes -- brand mascot classes are defined in BotMascot.css. */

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
  readonly size?: number | undefined;
  readonly starAway?: boolean | undefined;
  readonly reducedMotion?: boolean | undefined;
  readonly className?: string | undefined;
  readonly title?: string | undefined;
  readonly eyeOffsetX?: number | undefined;
  readonly eyeOffsetY?: number | undefined;
  readonly eyeScaleY?: number | undefined;
  readonly eyeMood?: ChaosBrandMascotEyeMood | undefined;
  readonly blushOpacity?: number | undefined;
  readonly starOffsetX?: number | undefined;
  readonly starOffsetY?: number | undefined;
}

type ChaosBrandMascotEyeGeometry =
  | typeof CHAOS_BRAND_MASCOT_EYES
  | typeof CHAOS_BRAND_MASCOT_SMALL.eyes;

const CHAOS_BRAND_MASCOT_BLUSH = "#ff9a8a";

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function renderChaosBrandEye(
  mood: ChaosBrandMascotEyeMood,
  eyes: ChaosBrandMascotEyeGeometry,
  side: -1 | 1,
  showCatchlight: boolean,
  eyeColor: string,
): ReactNode {
  const width = eyes.width;
  const height = eyes.height;
  const stroke = Math.max(2.2, height * 0.17);
  const catchlight = showCatchlight ? (
    <ellipse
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
        <rect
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
        <path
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
          <rect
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
          <ellipse cx={0} cy={0} rx={width * 0.62} ry={height * 0.58} fill={eyeColor} />
          {catchlight}
        </>
      );
    case "sleepy":
      return (
        <>
          <path
            d={`M ${-width / 2} 0 A ${width / 2} ${height / 2} 0 0 0 ${width / 2} 0 Z`}
            fill={eyeColor}
          />
          <path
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
        <path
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
        <path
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
          <rect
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

/**
 * Chaos 03 "Star-C" brand mascot for welcome and empty states. Never replaces a user's Bot
 * mascot; small sizes switch to the optically simplified master. Default output is a static,
 * crisp mark; BotMascot opts into live layered props to drive body, eyes, blush and star.
 */
export function ChaosBrandMascot({
  size = 48,
  starAway = false,
  reducedMotion = false,
  className,
  title,
  eyeOffsetX,
  eyeOffsetY,
  eyeScaleY,
  eyeMood,
  blushOpacity,
  starOffsetX,
  starOffsetY,
}: ChaosBrandMascotProps): ReactElement {
  const gradientId = `chaos-brand-glaze-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const resolvedSize = Number.isFinite(size) ? Math.max(0, size) : 48;
  const small = resolvedSize <= 32;
  const eyes = small ? CHAOS_BRAND_MASCOT_SMALL.eyes : CHAOS_BRAND_MASCOT_EYES;
  const spark = small ? CHAOS_BRAND_MASCOT_SMALL.spark : CHAOS_BRAND_MASCOT_SPARK;
  const accessible = title !== undefined && title.length > 0;
  const live =
    eyeOffsetX !== undefined ||
    eyeOffsetY !== undefined ||
    eyeScaleY !== undefined ||
    eyeMood !== undefined ||
    blushOpacity !== undefined ||
    starOffsetX !== undefined ||
    starOffsetY !== undefined;
  const resolvedEyeMood = eyeMood ?? "normal";
  const resolvedEyeOffsetX = finiteOr(eyeOffsetX, 0);
  const resolvedEyeOffsetY = finiteOr(eyeOffsetY, 0);
  const resolvedEyeScaleY = Math.max(0.05, finiteOr(eyeScaleY, 1));
  const resolvedBlushOpacity = Math.min(1, Math.max(0, finiteOr(blushOpacity, 0)));
  const resolvedStarOffsetX = finiteOr(starOffsetX, 0);
  const resolvedStarOffsetY = finiteOr(starOffsetY, 0);
  const eyeCenterX = eyes.center.x + resolvedEyeOffsetX;
  const eyeCenterY = eyes.center.y + resolvedEyeOffsetY;
  const sparkTransform =
    resolvedStarOffsetX === 0 && resolvedStarOffsetY === 0
      ? `translate(${spark.x} ${spark.y}) scale(${spark.scale})`
      : `translate(${spark.x + resolvedStarOffsetX} ${spark.y + resolvedStarOffsetY}) scale(${spark.scale})`;
  const blushInset = small ? 7.2 : 5.4;
  const blushNearX = eyes.center.x - eyes.spacing / 2 - blushInset;
  const blushFarX = eyes.center.x + eyes.spacing / 2 + blushInset;
  const blushY = eyes.center.y + (small ? 10.4 : 9.4);
  const blushRx = small ? 4 : 3.2;
  const blushRy = small ? 2.4 : 2;
  const classes = [
    "chaos-brand-mascot",
    small ? "chaos-brand-mascot--small" : "chaos-brand-mascot--full",
    reducedMotion ? "chaos-brand-mascot--still" : "",
    live ? "chaos-brand-mascot--live" : "",
    className ?? "",
  ]
    .filter((entry) => entry.length > 0)
    .join(" ");
  const style = {
    "--cbm-size": `${resolvedSize}px`,
  } as CSSProperties;
  const eyeOffsets = [-1, 1] as const;

  return (
    <span
      className={classes}
      style={style}
      data-chaos-brand-mascot=""
      data-mode={small ? "small" : "full"}
      data-star-away={starAway ? "true" : "false"}
      data-reduced-motion={reducedMotion ? "true" : undefined}
      data-live={live ? "true" : undefined}
      data-eye-mood={resolvedEyeMood}
      data-star-offset-x={resolvedStarOffsetX}
      data-star-offset-y={resolvedStarOffsetY}
    >
      <svg
        viewBox={CHAOS_BRAND_MASCOT_VIEWBOX}
        width={resolvedSize}
        height={resolvedSize}
        role={accessible ? "img" : undefined}
        aria-label={accessible ? title : undefined}
        aria-hidden={accessible ? undefined : true}
        focusable="false"
      >
        {accessible ? <title>{title}</title> : null}
        {!small ? (
          <defs>
            <radialGradient
              id={gradientId}
              cx={CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.cx}
              cy={CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.cy}
              r={CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.r}
            >
              {CHAOS_BRAND_MASCOT_GLAZE_GRADIENT.stops.map((stop) => (
                <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
              ))}
            </radialGradient>
          </defs>
        ) : null}
        <g className={live ? "chaos-brand-mascot__pose" : undefined}>
          <path
            d={CHAOS_BRAND_MASCOT_CONTOUR.path}
            fill={small ? CHAOS_BRAND_MASCOT_SMALL.fill : `url(#${gradientId})`}
          />
          {!small ? (
            <path
              d={CHAOS_BRAND_MASCOT_HIGHLIGHT.path}
              fill="none"
              stroke={CHAOS_BRAND_MASCOT_HIGHLIGHT.color}
              strokeWidth={CHAOS_BRAND_MASCOT_HIGHLIGHT.strokeWidth}
              strokeLinecap="round"
              opacity={CHAOS_BRAND_MASCOT_HIGHLIGHT.opacity}
            />
          ) : null}
          <g className={live ? "chaos-brand-mascot__face" : undefined}>
            <g
              className={live ? "chaos-brand-mascot__eyes" : undefined}
              transform={`translate(${eyeCenterX} ${eyeCenterY})`}
            >
              <g
                className={live ? "chaos-brand-mascot__eye-scale" : undefined}
                style={
                  live ? ({ "--cbm-eye-scale-y": resolvedEyeScaleY } as CSSProperties) : undefined
                }
              >
                {eyeOffsets.map((side) => (
                  <g
                    key={side}
                    className={
                      live
                        ? `chaos-brand-mascot__eye chaos-brand-mascot__eye--${side < 0 ? "near" : "far"}`
                        : undefined
                    }
                    transform={`translate(${side * (eyes.spacing / 2)} 0)`}
                  >
                    {renderChaosBrandEye(
                      resolvedEyeMood,
                      eyes,
                      side,
                      !small,
                      CHAOS_BRAND_MASCOT_PALETTE.eye,
                    )}
                  </g>
                ))}
              </g>
            </g>
            {resolvedBlushOpacity > 0 ? (
              <g
                className="chaos-brand-mascot__blush"
                data-testid="bot-mascot-blush"
                opacity={resolvedBlushOpacity}
              >
                <ellipse
                  cx={blushNearX}
                  cy={blushY}
                  rx={blushRx}
                  ry={blushRy}
                  fill={CHAOS_BRAND_MASCOT_BLUSH}
                />
                <ellipse
                  cx={blushFarX}
                  cy={blushY}
                  rx={blushRx}
                  ry={blushRy}
                  fill={CHAOS_BRAND_MASCOT_BLUSH}
                />
              </g>
            ) : null}
          </g>
          {!starAway ? (
            <g className="chaos-brand-mascot__spark" transform={sparkTransform} fill={spark.color}>
              <path d={spark.path} />
            </g>
          ) : null}
        </g>
      </svg>
    </span>
  );
}
