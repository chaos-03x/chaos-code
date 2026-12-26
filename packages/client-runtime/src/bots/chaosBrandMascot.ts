/**
 * Chaos 03 "Star-C" brand mascot — the final Variant B contour shared by Web and Mobile
 * welcome/empty brand states and by scripts/generate-chaos-brand-icons.mjs.
 *
 * A near-circular celadon creature holds a golden 4-point spark in a round bay: first glance a
 * cute little creature with a star, second glance the letter C.
 */
export const CHAOS_BRAND_MASCOT_VIEWBOX = "0 0 100 100" as const;

export const CHAOS_BRAND_MASCOT_PALETTE = {
  ground: "#132f34",
  eye: "#17162a",
  spark: "#ffda63",
  white: "#ffffff",
  smallFill: "#8be6d1",
  glaze: {
    highlight: "#eefff2",
    light: "#97ecd6",
    mid: "#44b7ad",
    rim: "#8bd7c2",
  },
} as const;

export const CHAOS_BRAND_MASCOT_GLAZE_GRADIENT = {
  cx: 0.35,
  cy: 0.22,
  r: 0.82,
  stops: [
    { offset: 0, color: "#eefff2" },
    { offset: 0.52, color: "#97ecd6" },
    { offset: 0.91, color: "#44b7ad" },
    { offset: 1, color: "#8bd7c2" },
  ],
} as const;

export const CHAOS_BRAND_MASCOT_CONTOUR = {
  path: "M86.545 35.509A39.5 39.5 0 1 0 83.244 71.832A4.2 4.2 0 0 0 77.586 65.941A15 15 0 1 1 79.169 41.129A4.8 4.8 0 0 0 86.545 35.509Z",
  outerCircle: { cx: 50, cy: 50.5, radius: 39.5 },
  bay: { cx: 70, cy: 53, radius: 15 },
  lipFillets: {
    upper: { cx: 82.104, cy: 37.33, radius: 4.8 },
    lower: { cx: 79.71, cy: 69.564, radius: 4.2 },
  },
  opening: {
    upperTip: { x: 85.013, y: 41.148 },
    lowerTip: { x: 82.739, y: 66.655 },
    centerY: 53.901,
  },
} as const;

export const CHAOS_BRAND_MASCOT_HIGHLIGHT = {
  path: "M25 36Q30 27 43 25",
  color: "#ffffff",
  opacity: 0.49,
  strokeWidth: 4.5,
  strokeLinecap: "round",
} as const;

export const CHAOS_BRAND_MASCOT_EYES = {
  center: { x: 36, y: 52 },
  spacing: 12.6,
  offsetX: 6.3,
  width: 8,
  height: 13,
  radius: 4,
  catchlight: {
    dx: -1.15,
    dy: -3.5,
    rx: 1.28,
    ry: 1.36,
    opacity: 0.83,
  },
} as const;

export const CHAOS_BRAND_MASCOT_SPARK = {
  x: 66.5,
  y: 52.5,
  scale: 0.76,
  color: "#ffda63",
  path: "M0-10C1.6-3 2.4-2 9.5 0C2.4 2 1.6 3 0 10C-1.6 3-2.4 2-9.5 0C-2.4-2-1.6-3 0-10Z",
} as const;

/** Optically simplified <=32px master: same contour, flat celadon, bolder eyes, fuller spark. */
export const CHAOS_BRAND_MASCOT_SMALL = {
  fill: "#8be6d1",
  eyes: {
    center: { x: 35.5, y: 52 },
    spacing: 16.8,
    offsetX: 8.4,
    width: 10,
    height: 15,
    radius: 5,
  },
  spark: {
    x: 66.5,
    y: 52.5,
    scale: 0.84,
    color: "#ffda63",
    path: "M0-10.5C2-4 3-3 10 0C3 3 2 4 0 10.5C-2 4-3 3-10 0C-3-3-2-4 0-10.5Z",
  },
} as const;
