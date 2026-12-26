/* oxlint-disable t3code/no-untranslated-copy -- shared English mascot names; UI callers localize at their boundary. */
import emojiRegex from "emoji-regex";

export const BOT_MASCOT_VIEWBOX = "0 0 128 128" as const;
export const BOT_MASCOT_VIEWBOX_SIZE = 128 as const;
export const BOT_MASCOT_FACE_ORIGIN = { x: 64, y: 76 } as const;
export const BOT_MASCOT_BADGE_CUTOUT_PX = 2 as const;
export const DEFAULT_BOT_MASCOT_YAW = 0.1;
export const DEFAULT_BOT_MASCOT_PITCH = -0.04;

export const BOT_MASCOT_SHAPE_IDS = [
  "cube",
  "dumpling",
  "cloud",
  "drop",
  "onigiri",
  "bear",
] as const;
export type BotMascotShapeId = (typeof BOT_MASCOT_SHAPE_IDS)[number];

export const BOT_MASCOT_GLAZE_IDS = [
  "ivory",
  "celadon",
  "apricot",
  "sky",
  "lavender",
  "peach",
  "tangerine",
  "obsidian",
] as const;
export type BotMascotGlazeId = (typeof BOT_MASCOT_GLAZE_IDS)[number];

export const BOT_MASCOT_STATES = [
  "idle",
  "greeting",
  "working",
  "waiting",
  "needs-you",
  "done",
  "failed",
  "paused",
] as const;
export type BotMascotState = (typeof BOT_MASCOT_STATES)[number];

export type BotMascotEllipse = {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
};

export type BotMascotPoint = {
  readonly x: number;
  readonly y: number;
};

export type BotMascotShape = {
  readonly id: BotMascotShapeId;
  readonly label: string;
  readonly viewBox: typeof BOT_MASCOT_VIEWBOX;
  readonly bodyPath: string;
  readonly earPaths?: readonly string[];
  readonly highlightPath: string;
  readonly highlightOpacity: number;
  readonly innerShadowPath: string;
  readonly innerShadowOpacity: number;
  readonly specularPath: string;
  readonly seamPath?: string;
  readonly groundShadow: BotMascotEllipse;
  readonly groundHalo: BotMascotEllipse;
  readonly eyeY: number;
  readonly eyeGap: number;
  readonly eyeW: number;
  readonly eyeH: number;
  readonly pip: BotMascotPoint;
};

export type BotMascotGlaze = {
  readonly id: BotMascotGlazeId;
  readonly label: string;
  readonly hex: string;
  readonly light: string;
  readonly mid: string;
  readonly shadow: string;
  readonly eye: string;
  readonly eyeIsDark: boolean;
  readonly ground: string;
  readonly dark: {
    readonly light: string;
    readonly mid: string;
    readonly shadow: string;
    readonly ground: string;
  };
};

const SHAPES_BY_ID: Readonly<Record<BotMascotShapeId, BotMascotShape>> = {
  cube: {
    id: "cube",
    label: "Mochi Cube",
    viewBox: BOT_MASCOT_VIEWBOX,
    bodyPath:
      "M64 27 C85 26 101 31 106 43 C111 58 113 82 105 97 C100 108 85 113 64 113 C43 113 28 108 23 97 C15 82 17 58 22 43 C27 31 43 26 64 27 Z",
    highlightPath: "M28.21 42.66 A17 6 -9 1 0 61.79 37.34 A17 6 -9 1 0 28.21 42.66 Z",
    highlightOpacity: 0.55,
    innerShadowPath:
      "M112 56 C115 78 111 96 102 104 C92 111 78 114 60 114 L60 107 C80 106 93 101 99 91 C105 82 107 70 106 56 Z",
    innerShadowOpacity: 0.36,
    specularPath: "M31 66 C30 54 37 43 49 36",
    seamPath: "M27 101 C46 107 82 107 101 101",
    groundShadow: { cx: 64, cy: 115, rx: 38, ry: 3.4 },
    groundHalo: { cx: 64, cy: 115.6, rx: 45, ry: 6.4 },
    eyeY: 76.5,
    eyeGap: 12.8,
    eyeW: 12.4,
    eyeH: 16.6,
    pip: { x: 94, y: 41 },
  },
  dumpling: {
    id: "dumpling",
    label: "Dumpling Dome",
    viewBox: BOT_MASCOT_VIEWBOX,
    bodyPath:
      "M64 35 C47 35 35 46 31 61 C20 59 13 72 16 87 C20 103 40 113 64 113 C88 113 108 103 112 87 C115 72 108 59 97 61 C93 46 81 35 64 35 Z",
    highlightPath:
      "M30.72 58.45 A17 7 -26 1 0 61.28 43.55 A17 7 -26 1 0 30.72 58.45 Z M17.83 90.34 A8.5 4.6 -16 1 0 34.17 85.66 A8.5 4.6 -16 1 0 17.83 90.34 Z M93.83 85.66 A8.5 4.6 16 1 0 110.17 90.34 A8.5 4.6 16 1 0 93.83 85.66 Z",
    highlightOpacity: 0.52,
    innerShadowPath:
      "M20 95 C29 107 45 113 64 113 C83 113 99 107 108 95 C99 103 83 108 64 108 C45 108 29 103 20 95 Z",
    innerShadowOpacity: 0.32,
    specularPath: "M34 78 C30 62 40 47 54 40",
    groundShadow: { cx: 64, cy: 115, rx: 37, ry: 3.4 },
    groundHalo: { cx: 64, cy: 115.6, rx: 44, ry: 6.4 },
    eyeY: 76.5,
    eyeGap: 12.4,
    eyeW: 12.2,
    eyeH: 16.2,
    pip: { x: 72, y: 49 },
  },
  cloud: {
    id: "cloud",
    label: "Cloud Pebble",
    viewBox: BOT_MASCOT_VIEWBOX,
    bodyPath:
      "M64 113 C86 113 106 103 113 88 C121 74 114 56 98 52 C94 48 90 48 86 51 C81 35 72 26 61 26 C50 26 43 34 40 47 C32 52 20 56 15 72 C11 86 18 97 28 103 C38 110 50 113 64 113 Z",
    highlightPath:
      "M43.09 49.62 A15 7 -22 1 0 70.91 38.38 A15 7 -22 1 0 43.09 49.62 Z M21.29 74.85 A6 3.4 -18 1 0 32.71 71.15 A6 3.4 -18 1 0 21.29 74.85 Z M91.58 61 A8 4.6 22 1 0 106.42 67 A8 4.6 22 1 0 91.58 61 Z",
    highlightOpacity: 0.5,
    innerShadowPath:
      "M23 100 C34 110 48 114 64 114 C84 114 104 106 111 92 C104 104 86 109 64 109 C46 109 32 106 23 100 Z",
    innerShadowOpacity: 0.33,
    specularPath: "M30 80 C30 68 38 61 47 57",
    groundShadow: { cx: 64, cy: 115, rx: 38, ry: 3.4 },
    groundHalo: { cx: 64, cy: 115.6, rx: 45, ry: 6.4 },
    eyeY: 76,
    eyeGap: 12.5,
    eyeW: 12.2,
    eyeH: 16.2,
    pip: { x: 97, y: 67 },
  },
  drop: {
    id: "drop",
    label: "Pudgy Drop",
    viewBox: BOT_MASCOT_VIEWBOX,
    bodyPath:
      "M64 25 C69 25 72 29 76 39 C80 48 86 53 93 59 C106 69 115 78 115 91 C115 105 94 114 64 114 C34 114 13 105 13 91 C13 78 22 69 35 59 C42 53 48 48 52 39 C56 29 59 25 64 25 Z",
    highlightPath: "M35.86 63.93 A10 17 24 1 0 54.14 72.07 A10 17 24 1 0 35.86 63.93 Z",
    highlightOpacity: 0.5,
    innerShadowPath:
      "M113 93 C109 106 92 114 64 114 C36 114 19 106 14 93 C28 106 44 110 64 110 C84 110 101 104 113 93 Z",
    innerShadowOpacity: 0.33,
    specularPath: "M38 96 C32 86 35 73 47 59",
    groundShadow: { cx: 64, cy: 115, rx: 38, ry: 3.4 },
    groundHalo: { cx: 64, cy: 115.6, rx: 45, ry: 6.4 },
    eyeY: 76.5,
    eyeGap: 12.3,
    eyeW: 12.2,
    eyeH: 16.2,
    pip: { x: 66, y: 42 },
  },
  onigiri: {
    id: "onigiri",
    label: "Chubby Onigiri",
    viewBox: BOT_MASCOT_VIEWBOX,
    bodyPath:
      "M64 27 C73 27 80 33 86 44 L108 83 C117 99 109 113 90 113 C78 114 50 114 38 113 C19 113 11 99 20 83 L42 44 C48 33 55 27 64 27 Z",
    highlightPath:
      "M64 28 C72 28 79 34 85 45 C74 39 54 39 43 45 C49 34 56 28 64 28 Z M40.1 49.47 A11 5.5 -36 1 0 57.9 36.53 A11 5.5 -36 1 0 40.1 49.47 Z",
    highlightOpacity: 0.48,
    innerShadowPath:
      "M105 84 C113 99 107 111 90 113 C78 114 50 114 38 113 C24 112 17 105 19 92 C26 103 41 107 64 107 C82 107 96 103 105 84 Z",
    innerShadowOpacity: 0.33,
    specularPath: "M37 82 C36 72 40 62 46 53",
    groundShadow: { cx: 64, cy: 115, rx: 37, ry: 3.4 },
    groundHalo: { cx: 64, cy: 115.6, rx: 44, ry: 6.4 },
    eyeY: 76.5,
    eyeGap: 12.4,
    eyeW: 12.2,
    eyeH: 16.2,
    pip: { x: 77, y: 52 },
  },
  bear: {
    id: "bear",
    label: "Bear-Ear Pebble",
    viewBox: BOT_MASCOT_VIEWBOX,
    bodyPath:
      "M64 42 C92 42 112 56 112 80 C112 101 92 113 64 113 C36 113 16 101 16 80 C16 56 36 42 64 42 Z",
    earPaths: [
      "M37 27.5 C44.2 27.5 50 33.3 50 41 C50 48.7 44.2 54 37 54 C29.8 54 24 48.7 24 41 C24 33.3 29.8 27.5 37 27.5 Z",
      "M91 27.5 C98.2 27.5 104 33.3 104 41 C104 48.7 98.2 54 91 54 C83.8 54 78 48.7 78 41 C78 33.3 83.8 27.5 91 27.5 Z",
    ],
    highlightPath:
      "M29.71 36.46 A3.6 2.2 -24 1 0 36.29 33.54 A3.6 2.2 -24 1 0 29.71 36.46 Z M83.71 36.46 A3.6 2.2 -24 1 0 90.29 33.54 A3.6 2.2 -24 1 0 83.71 36.46 Z M27.03 66.81 A17 7 -20 1 0 58.97 55.19 A17 7 -20 1 0 27.03 66.81 Z",
    highlightOpacity: 0.52,
    innerShadowPath:
      "M31.6 41 A5.4 5.8 0 1 0 42.4 41 A5.4 5.8 0 1 0 31.6 41 Z M85.6 41 A5.4 5.8 0 1 0 96.4 41 A5.4 5.8 0 1 0 85.6 41 Z M18 91 C24 104 42 113 64 113 C86 113 104 104 110 91 C103 102 86 108 64 108 C42 108 25 102 18 91 Z",
    innerShadowOpacity: 0.33,
    specularPath: "M33 79 C32 67 40 57 52 52",
    groundShadow: { cx: 64, cy: 115, rx: 36, ry: 3.4 },
    groundHalo: { cx: 64, cy: 115.6, rx: 43, ry: 6.4 },
    eyeY: 76.5,
    eyeGap: 12.6,
    eyeW: 12.4,
    eyeH: 16.2,
    pip: { x: 97, y: 56 },
  },
};

export const BOT_MASCOT_SHAPES: readonly BotMascotShape[] = BOT_MASCOT_SHAPE_IDS.map(
  (id) => SHAPES_BY_ID[id],
);

const GLAZES_BY_ID: Readonly<Record<BotMascotGlazeId, BotMascotGlaze>> = {
  ivory: {
    id: "ivory",
    label: "Warm Ivory",
    hex: "#f5f1e8",
    light: "#fffefb",
    mid: "#f5f1e8",
    shadow: "#d6ccba",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: {
      light: "#ffffff",
      mid: "#f3eee4",
      shadow: "#cfc4b1",
      ground: "rgba(0,0,0,.36)",
    },
  },
  celadon: {
    id: "celadon",
    label: "Mint Celadon",
    hex: "#9fdcc3",
    light: "#e0f8ee",
    mid: "#9fdcc3",
    shadow: "#6fb99e",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: {
      light: "#d2f4e6",
      mid: "#93d6bc",
      shadow: "#61ab90",
      ground: "rgba(0,0,0,.36)",
    },
  },
  apricot: {
    id: "apricot",
    label: "Butter Apricot",
    hex: "#ffb074",
    light: "#ffe4c8",
    mid: "#ffb074",
    shadow: "#de8a50",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: {
      light: "#ffdcba",
      mid: "#ffa96a",
      shadow: "#d68148",
      ground: "rgba(0,0,0,.36)",
    },
  },
  sky: {
    id: "sky",
    label: "Sky Celadon",
    hex: "#7ec3ff",
    light: "#d6ecff",
    mid: "#7ec3ff",
    shadow: "#559ddd",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: {
      light: "#c8e4ff",
      mid: "#73bbff",
      shadow: "#4b92d2",
      ground: "rgba(0,0,0,.36)",
    },
  },
  lavender: {
    id: "lavender",
    label: "Soft Lavender",
    hex: "#b9a8ff",
    light: "#ebe4ff",
    mid: "#b9a8ff",
    shadow: "#8e7bd6",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: {
      light: "#e4dcff",
      mid: "#b29fff",
      shadow: "#8571cc",
      ground: "rgba(0,0,0,.36)",
    },
  },
  peach: {
    id: "peach",
    label: "Peach Blush",
    hex: "#ff8ea3",
    light: "#ffd8de",
    mid: "#ff8ea3",
    shadow: "#df6a80",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: {
      light: "#ffced5",
      mid: "#ff859b",
      shadow: "#d55e75",
      ground: "rgba(0,0,0,.36)",
    },
  },
  tangerine: {
    id: "tangerine",
    label: "Tangerine Glaze",
    hex: "#ff793b",
    light: "#ffc9a5",
    mid: "#ff793b",
    shadow: "#da571f",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: {
      light: "#ffbd93",
      mid: "#ff7130",
      shadow: "#cf4f1a",
      ground: "rgba(0,0,0,.36)",
    },
  },
  obsidian: {
    id: "obsidian",
    label: "Matte Obsidian",
    hex: "#232732",
    light: "#5f6880",
    mid: "#232732",
    shadow: "#11131a",
    eye: "#fbf9f5",
    eyeIsDark: false,
    ground: "rgba(32,24,14,.17)",
    dark: {
      light: "#5b637b",
      mid: "#20242e",
      shadow: "#0e1016",
      ground: "rgba(0,0,0,.36)",
    },
  },
};

export const BOT_MASCOT_GLAZES: readonly BotMascotGlaze[] = BOT_MASCOT_GLAZE_IDS.map(
  (id) => GLAZES_BY_ID[id],
);

const SHAPE_ID_SET: ReadonlySet<string> = new Set(BOT_MASCOT_SHAPE_IDS);
const GLAZE_ID_SET: ReadonlySet<string> = new Set(BOT_MASCOT_GLAZE_IDS);

export function isBotMascotShapeId(value: string): value is BotMascotShapeId {
  return SHAPE_ID_SET.has(value);
}

export function isBotMascotGlazeId(value: string): value is BotMascotGlazeId {
  return GLAZE_ID_SET.has(value);
}

export function getBotMascotShape(id: BotMascotShapeId): BotMascotShape {
  return SHAPES_BY_ID[id];
}

export function getBotMascotGlaze(id: BotMascotGlazeId): BotMascotGlaze {
  return GLAZES_BY_ID[id];
}

export type BotMascotAppearance = {
  readonly kind: "ceramic";
  readonly shape: BotMascotShapeId;
  readonly glaze: BotMascotGlazeId;
  readonly customEmoji?: string;
};

function hashBotId(botId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < botId.length; index += 1) {
    hash ^= botId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function defaultBotMascotAppearance(botId: string): BotMascotAppearance {
  const hash = hashBotId(botId);
  const shape = BOT_MASCOT_SHAPE_IDS[hash % BOT_MASCOT_SHAPE_IDS.length]!;
  const glaze =
    BOT_MASCOT_GLAZE_IDS[
      Math.floor(hash / BOT_MASCOT_SHAPE_IDS.length) % BOT_MASCOT_GLAZE_IDS.length
    ]!;
  return { kind: "ceramic", shape, glaze };
}

export function serializeBotMascot(appearance: BotMascotAppearance): string {
  return `ceramic:${appearance.shape}:${appearance.glaze}`;
}

function isSingleEmoji(value: string): boolean {
  return value.length > 0 && value.length <= 32 && emojiRegex().exec(value)?.[0] === value;
}

export function parseBotMascot(raw: string | null | undefined, botId: string): BotMascotAppearance {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length > 0) {
    const parts = trimmed.split(":");
    if (parts.length === 3 && parts[0] === "ceramic") {
      const shape = parts[1]?.trim().toLowerCase() ?? "";
      const glaze = parts[2]?.trim().toLowerCase() ?? "";
      if (isBotMascotShapeId(shape) && isBotMascotGlazeId(glaze)) {
        return { kind: "ceramic", shape, glaze };
      }
    }
  }
  const fallback = defaultBotMascotAppearance(botId);
  return isSingleEmoji(trimmed) ? { ...fallback, customEmoji: trimmed } : fallback;
}

export type BotMascotStateInput = {
  readonly paused?: boolean | null | undefined;
  readonly failed?: boolean | null | undefined;
  readonly needsYou?: boolean | null | undefined;
  readonly working?: boolean | null | undefined;
  readonly waiting?: boolean | null | undefined;
  readonly done?: boolean | null | undefined;
  readonly greeting?: boolean | null | undefined;
};

/** Strict visual priority: paused > failed > needs-you > working > waiting > done > greeting > idle. */
export function resolveBotMascotState(input?: BotMascotStateInput | null): BotMascotState {
  if (input?.paused) return "paused";
  if (input?.failed) return "failed";
  if (input?.needsYou) return "needs-you";
  if (input?.working) return "working";
  if (input?.waiting) return "waiting";
  if (input?.done) return "done";
  if (input?.greeting) return "greeting";
  return "idle";
}

export type BotMascotEyeKind =
  | "capsule"
  | "arc-up"
  | "focused"
  | "half-lid"
  | "alert-round"
  | "caret"
  | "chevron-x"
  | "dash";

export type BotMascotBadgeTone = "none" | "working" | "attention" | "failed" | "paused";

export type BotMascotEyeFrame = {
  readonly side: "near" | "far";
  readonly kind: BotMascotEyeKind;
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
};

export type BotMascotFrameInput = {
  readonly appearance: BotMascotAppearance;
  readonly state: BotMascotState;
  readonly size: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly reducedMotion?: boolean;
};

export type BotMascotFrame = {
  readonly appearance: BotMascotAppearance;
  readonly shape: BotMascotShape;
  readonly glaze: BotMascotGlaze;
  readonly state: BotMascotState;
  readonly size: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly nearScaleX: number;
  readonly farScaleX: number;
  readonly eyeKind: BotMascotEyeKind;
  readonly nearEye: BotMascotEyeFrame;
  readonly farEye: BotMascotEyeFrame;
  readonly bodyTiltDeg: number;
  readonly bodyOffsetX: number;
  readonly bodyOffsetY: number;
  readonly faceOffsetX: number;
  readonly faceOffsetY: number;
  readonly faceTiltDeg: number;
  readonly badgeTone: BotMascotBadgeTone;
  readonly eyeIsDark: boolean;
  readonly showGlint: boolean;
  readonly allowBlink: boolean;
  readonly allowMotion: boolean;
  readonly allowPointerGaze: boolean;
  readonly reducedMotion: boolean;
};

const EYE_KIND_BY_STATE: Readonly<Record<BotMascotState, BotMascotEyeKind>> = {
  idle: "capsule",
  greeting: "arc-up",
  working: "focused",
  waiting: "half-lid",
  "needs-you": "alert-round",
  done: "caret",
  failed: "chevron-x",
  paused: "dash",
};

const BADGE_TONE_BY_STATE: Readonly<Record<BotMascotState, BotMascotBadgeTone>> = {
  idle: "none",
  greeting: "none",
  working: "working",
  waiting: "attention",
  "needs-you": "attention",
  done: "none",
  failed: "failed",
  paused: "paused",
};

type BodyPosePreset = {
  readonly tiltYawFactor: number;
  readonly tiltBaseDeg: number;
  readonly offsetX: number;
  readonly offsetY: number;
};

const BODY_POSE_BY_STATE: Readonly<Record<BotMascotState, BodyPosePreset>> = {
  idle: { tiltYawFactor: 4, tiltBaseDeg: 1, offsetX: 0, offsetY: 0 },
  greeting: { tiltYawFactor: 2.6, tiltBaseDeg: 1.6, offsetX: 0, offsetY: -1 },
  working: { tiltYawFactor: 2.4, tiltBaseDeg: -3, offsetX: 0, offsetY: 2 },
  waiting: { tiltYawFactor: 2, tiltBaseDeg: 3, offsetX: 1, offsetY: -0.5 },
  "needs-you": { tiltYawFactor: 1.6, tiltBaseDeg: 0, offsetX: 0, offsetY: -1.5 },
  done: { tiltYawFactor: 0, tiltBaseDeg: 0, offsetX: 0, offsetY: -1 },
  failed: { tiltYawFactor: 0, tiltBaseDeg: -2, offsetX: 0, offsetY: 2 },
  paused: { tiltYawFactor: 0, tiltBaseDeg: 0, offsetX: 0, offsetY: 1 },
};

type FacePosePreset = {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly tiltDeg: number;
};

const FACE_POSE_BY_STATE: Readonly<Record<BotMascotState, FacePosePreset>> = {
  idle: { offsetX: 0, offsetY: 0, tiltDeg: 0 },
  greeting: { offsetX: 0.4, offsetY: -1.6, tiltDeg: 1.4 },
  working: { offsetX: -1.4, offsetY: 2.8, tiltDeg: -1.4 },
  waiting: { offsetX: 2.6, offsetY: 0.2, tiltDeg: 1.2 },
  "needs-you": { offsetX: 0, offsetY: -2.2, tiltDeg: 0 },
  done: { offsetX: 0, offsetY: -0.6, tiltDeg: 0 },
  failed: { offsetX: 0, offsetY: 1.2, tiltDeg: -1 },
  paused: { offsetX: 0, offsetY: 0, tiltDeg: 0 },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampGaze(value: number | undefined, fallback: number): number {
  if (value === undefined || Number.isNaN(value)) return fallback;
  return clamp(value, -1, 1);
}

export function resolveBotMascotFrame(input: BotMascotFrameInput): BotMascotFrame {
  const shape = SHAPES_BY_ID[input.appearance.shape];
  const glaze = GLAZES_BY_ID[input.appearance.glaze];
  const state: BotMascotState = (BOT_MASCOT_STATES as readonly string[]).includes(input.state)
    ? input.state
    : "idle";
  const size = Number.isFinite(input.size) ? Math.max(0, input.size) : 0;
  const reducedMotion = input.reducedMotion === true;
  const yaw = clampGaze(input.yaw, DEFAULT_BOT_MASCOT_YAW);
  const pitch = clampGaze(input.pitch, DEFAULT_BOT_MASCOT_PITCH);
  const paused = state === "paused";
  const farScaleX = paused ? 0.86 : clamp(0.8 - 0.18 * yaw, 0.62, 0.9);
  const nearScaleX = paused ? 1 : clamp(0.98 + 0.02 * yaw, 0.9, 1.02);
  const eyeKind = EYE_KIND_BY_STATE[state];
  const bodyPose = BODY_POSE_BY_STATE[state];
  const facePose = FACE_POSE_BY_STATE[state];
  const centerX = BOT_MASCOT_VIEWBOX_SIZE / 2;
  const eyeIsDark = glaze.eyeIsDark;
  const showGlint = size >= 56 && eyeIsDark;

  return {
    appearance: input.appearance,
    shape,
    glaze,
    state,
    size,
    yaw,
    pitch,
    nearScaleX,
    farScaleX,
    eyeKind,
    nearEye: {
      side: "near",
      kind: eyeKind,
      x: centerX - shape.eyeGap,
      y: shape.eyeY,
      scaleX: nearScaleX,
    },
    farEye: {
      side: "far",
      kind: eyeKind,
      x: centerX + shape.eyeGap,
      y: shape.eyeY,
      scaleX: farScaleX,
    },
    bodyTiltDeg: bodyPose.tiltYawFactor * yaw + bodyPose.tiltBaseDeg,
    bodyOffsetX: bodyPose.offsetX,
    bodyOffsetY: bodyPose.offsetY,
    faceOffsetX: paused ? 0 : yaw * 7 + facePose.offsetX,
    faceOffsetY: paused ? 0 : pitch * 5 + facePose.offsetY,
    faceTiltDeg: paused ? 0 : yaw * 6 - 2 + facePose.tiltDeg,
    badgeTone: BADGE_TONE_BY_STATE[state],
    eyeIsDark,
    showGlint,
    allowBlink: size > 24 && !reducedMotion && state === "idle",
    allowMotion: size > 24 && !reducedMotion && !paused,
    allowPointerGaze: size >= 56 && !reducedMotion && !paused,
    reducedMotion,
  };
}
