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
import { useId, type CSSProperties, type ReactElement } from "react";

/* oxlint-disable shadcn/no-unknown-classes -- brand mascot classes are defined in BotMascot.css. */

export interface ChaosBrandMascotProps {
  readonly size?: number | undefined;
  readonly starAway?: boolean | undefined;
  readonly reducedMotion?: boolean | undefined;
  readonly className?: string | undefined;
  readonly title?: string | undefined;
}

/**
 * Chaos 03 "Star-C" brand mascot for welcome and empty states. Never replaces a user's Bot
 * mascot; small sizes switch to the optically simplified master.
 */
export function ChaosBrandMascot({
  size = 48,
  starAway = false,
  reducedMotion = false,
  className,
  title,
}: ChaosBrandMascotProps): ReactElement {
  const gradientId = `chaos-brand-glaze-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const resolvedSize = Number.isFinite(size) ? Math.max(0, size) : 48;
  const small = resolvedSize <= 32;
  const eyes = small ? CHAOS_BRAND_MASCOT_SMALL.eyes : CHAOS_BRAND_MASCOT_EYES;
  const spark = small ? CHAOS_BRAND_MASCOT_SMALL.spark : CHAOS_BRAND_MASCOT_SPARK;
  const accessible = title !== undefined && title.length > 0;
  const classes = [
    "chaos-brand-mascot",
    small ? "chaos-brand-mascot--small" : "chaos-brand-mascot--full",
    reducedMotion ? "chaos-brand-mascot--still" : "",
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
        <g transform={`translate(${eyes.center.x} ${eyes.center.y})`}>
          {eyeOffsets.map((side) => (
            <g key={side} transform={`translate(${side * (eyes.spacing / 2)} 0)`}>
              <rect
                x={-eyes.width / 2}
                y={-eyes.height / 2}
                width={eyes.width}
                height={eyes.height}
                rx={eyes.radius}
                fill={CHAOS_BRAND_MASCOT_PALETTE.eye}
              />
              {!small ? (
                <ellipse
                  cx={CHAOS_BRAND_MASCOT_EYES.catchlight.dx}
                  cy={CHAOS_BRAND_MASCOT_EYES.catchlight.dy}
                  rx={CHAOS_BRAND_MASCOT_EYES.catchlight.rx}
                  ry={CHAOS_BRAND_MASCOT_EYES.catchlight.ry}
                  fill={CHAOS_BRAND_MASCOT_PALETTE.white}
                  opacity={CHAOS_BRAND_MASCOT_EYES.catchlight.opacity}
                />
              ) : null}
            </g>
          ))}
        </g>
        {!starAway ? (
          <g
            className="chaos-brand-mascot__spark"
            transform={`translate(${spark.x} ${spark.y}) scale(${spark.scale})`}
            fill={spark.color}
          >
            <path d={spark.path} />
          </g>
        ) : null}
      </svg>
    </span>
  );
}
