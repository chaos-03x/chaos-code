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
  "poop",
] as const;
export type BotMascotShapeId = (typeof BOT_MASCOT_SHAPE_IDS)[number];

/** Original 6 shapes used by deterministic Bot ID hashing so existing assignments never shift. */
const DEFAULT_BOT_MASCOT_SHAPE_IDS: readonly BotMascotShapeId[] = [
  "cube",
  "dumpling",
  "cloud",
  "drop",
  "onigiri",
  "bear",
];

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

export const BOT_MASCOT_MATERIALS = ["ceramic", "plush"] as const;
export type BotMascotMaterial = (typeof BOT_MASCOT_MATERIALS)[number];

export const BOT_MASCOT_BRAND_PRESETS = ["star-c"] as const;
export type BotMascotBrandPreset = (typeof BOT_MASCOT_BRAND_PRESETS)[number];
export const BOT_MASCOT_STAR_C_TOKEN = "brand:star-c" as const;

export const BOT_MASCOT_ACTIVITIES = [
  "focus",
  "searching",
  "reading",
  "editing",
  "running",
  "dispatching",
  "reporting",
] as const;
export type BotMascotActivity = (typeof BOT_MASCOT_ACTIVITIES)[number];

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
  poop: {
    id: "poop",
    label: "Swirl Poop",
    viewBox: BOT_MASCOT_VIEWBOX,
    bodyPath:
      "M62 21 C71 21 76 28 73 35 C87 37 96 45 94 55 C106 58 111 68 106 77 C115 83 116 97 107 106 C99 113 84 114 64 114 C44 114 29 113 21 106 C12 97 13 83 22 77 C17 68 22 58 34 55 C32 45 41 37 55 35 C53 27 56 21 62 21 Z",
    seamPath: "M38 56 C52 61 76 61 90 56 M25 79 C32 82 39 83 45 83 M83 83 C89 83 96 82 103 79",
    highlightPath:
      "M47 44 A11 4.5 -18 1 0 68 38 A11 4.5 -18 1 0 47 44 Z M31 65 A13 4.8 -12 1 0 56 60 A13 4.8 -12 1 0 31 65 Z M24 91 A12 5 -10 1 0 47 87 A12 5 -10 1 0 24 91 Z",
    highlightOpacity: 0.5,
    innerShadowPath:
      "M20 96 C29 108 45 114 64 114 C84 114 100 108 109 96 C100 105 84 109 64 109 C44 109 28 105 20 96 Z",
    innerShadowOpacity: 0.34,
    specularPath: "M30 96 C26 88 29 81 36 77",
    groundShadow: { cx: 64, cy: 115, rx: 39, ry: 3.4 },
    groundHalo: { cx: 64, cy: 115.6, rx: 46, ry: 6.4 },
    eyeY: 76.5,
    eyeGap: 12.4,
    eyeW: 12.2,
    eyeH: 16.2,
    pip: { x: 86, y: 48 },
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
const MATERIAL_ID_SET: ReadonlySet<string> = new Set(BOT_MASCOT_MATERIALS);
const BRAND_PRESET_ID_SET: ReadonlySet<string> = new Set(BOT_MASCOT_BRAND_PRESETS);
const ACTIVITY_ID_SET: ReadonlySet<string> = new Set(BOT_MASCOT_ACTIVITIES);

export function isBotMascotShapeId(value: string): value is BotMascotShapeId {
  return SHAPE_ID_SET.has(value);
}

export function isBotMascotGlazeId(value: string): value is BotMascotGlazeId {
  return GLAZE_ID_SET.has(value);
}

export function isBotMascotMaterial(value: string): value is BotMascotMaterial {
  return MATERIAL_ID_SET.has(value);
}

export function isBotMascotActivity(value: string): value is BotMascotActivity {
  return ACTIVITY_ID_SET.has(value);
}

export function isBotMascotBrandPreset(value: string): value is BotMascotBrandPreset {
  return BRAND_PRESET_ID_SET.has(value);
}

export function getBotMascotShape(id: BotMascotShapeId): BotMascotShape {
  return SHAPES_BY_ID[id];
}

export function getBotMascotGlaze(id: BotMascotGlazeId): BotMascotGlaze {
  return GLAZES_BY_ID[id];
}

export type BotMascotAppearance = {
  readonly kind: BotMascotMaterial | "brand";
  readonly preset?: BotMascotBrandPreset | undefined;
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
  const shape = DEFAULT_BOT_MASCOT_SHAPE_IDS[hash % DEFAULT_BOT_MASCOT_SHAPE_IDS.length]!;
  const glaze =
    BOT_MASCOT_GLAZE_IDS[
      Math.floor(hash / DEFAULT_BOT_MASCOT_SHAPE_IDS.length) % BOT_MASCOT_GLAZE_IDS.length
    ]!;
  return { kind: "ceramic", shape, glaze };
}

export function brandStarCMascotAppearance(botId?: string): BotMascotAppearance {
  const fallback = defaultBotMascotAppearance(botId ?? "chaos-star-c");
  return {
    kind: "brand",
    preset: "star-c",
    shape: fallback.shape,
    glaze: fallback.glaze,
  };
}

export function isBrandStarCMascot(appearance: BotMascotAppearance | null | undefined): boolean {
  if (appearance === null || appearance === undefined) return false;
  return (
    appearance.kind === "brand" &&
    (appearance.preset === undefined || appearance.preset === "star-c")
  );
}

export function serializeBotMascot(appearance: BotMascotAppearance): string {
  if (appearance.kind === "brand") return BOT_MASCOT_STAR_C_TOKEN;
  const kind = isBotMascotMaterial(appearance.kind) ? appearance.kind : "ceramic";
  return `${kind}:${appearance.shape}:${appearance.glaze}`;
}

function isSingleEmoji(value: string): boolean {
  return value.length > 0 && value.length <= 32 && emojiRegex().exec(value)?.[0] === value;
}

export function parseBotMascot(raw: string | null | undefined, botId: string): BotMascotAppearance {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length > 0) {
    const parts = trimmed.split(":");
    if (parts.length === 2) {
      const kind = parts[0]?.trim().toLowerCase() ?? "";
      const preset = parts[1]?.trim().toLowerCase() ?? "";
      if (kind === "brand" && isBotMascotBrandPreset(preset)) {
        return brandStarCMascotAppearance(botId);
      }
    }
    if (parts.length === 3) {
      const kind = parts[0]?.trim().toLowerCase() ?? "";
      const shape = parts[1]?.trim().toLowerCase() ?? "";
      const glaze = parts[2]?.trim().toLowerCase() ?? "";
      if (isBotMascotMaterial(kind) && isBotMascotShapeId(shape) && isBotMascotGlazeId(glaze)) {
        return { kind, shape, glaze };
      }
    }
  }
  const fallback = defaultBotMascotAppearance(botId);
  return isSingleEmoji(trimmed) ? { ...fallback, customEmoji: trimmed } : fallback;
}

export type BotMascotTurnItemSignal = {
  readonly type?: unknown;
  readonly kind?: unknown;
  readonly toolKind?: unknown;
  readonly requestKind?: unknown;
  readonly toolName?: unknown;
};

const FILE_READ_KINDS: ReadonlySet<string> = new Set([
  "read",
  "file-read",
  "file_read",
  "fileread",
  "read-file",
  "read_file",
  "image_view",
]);
const FILE_READ_TOOL_NAMES: ReadonlySet<string> = new Set(["read", "readfile", "fileread"]);
const TOOL_SIGNAL_TYPES: ReadonlySet<string> = new Set([
  "dynamic_tool",
  "mcp_tool_call",
  "dynamic_tool_call",
  "tool_call",
]);

function structuredSignalToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function toolSignalToken(value: unknown): string | null {
  const token = structuredSignalToken(value);
  if (token === null) return null;
  const parts = token.split(/__|[./\\]/u).filter((part) => part.length > 0);
  const last = parts[parts.length - 1] ?? token;
  return last.replace(/[_\s-]/gu, "");
}

/** Maps only structured turn item kinds; never inspects prose, command text, or unread counts. */
export function resolveBotMascotActivityFromTurnItem(
  item?: BotMascotTurnItemSignal | null,
): BotMascotActivity {
  if (item === null || item === undefined || typeof item !== "object") return "focus";
  const type = structuredSignalToken(item.type);
  switch (type) {
    case "file_search":
    case "web_search":
      return "searching";
    case "file_change":
      return "editing";
    case "command_execution":
      return "running";
    case "image_view":
      return "reading";
    default:
      break;
  }
  for (const kind of [item.kind, item.toolKind, item.requestKind]) {
    const token = structuredSignalToken(kind);
    if (token !== null && FILE_READ_KINDS.has(token)) return "reading";
  }
  if (type !== null && TOOL_SIGNAL_TYPES.has(type)) {
    const token = toolSignalToken(item.toolName);
    if (token !== null && FILE_READ_TOOL_NAMES.has(token)) return "reading";
  }
  return "focus";
}

export type BotMascotPersonality = {
  readonly blinkIntervalMs: number;
  readonly tiltBiasDeg: number;
  readonly gazeLeadMs: number;
  readonly plushSettleBounceFactor: number;
  readonly starDeflectionSign: -1 | 1;
  readonly starDeflectionOffsetPx: number;
  readonly catchBounceScale: number;
};

const NEUTRAL_BOT_MASCOT_PERSONALITY: BotMascotPersonality = {
  blinkIntervalMs: 4400,
  tiltBiasDeg: 0,
  gazeLeadMs: 80,
  plushSettleBounceFactor: 1.22,
  starDeflectionSign: 1,
  starDeflectionOffsetPx: 0,
  catchBounceScale: 1,
};

function mixHash(hash: number, salt: number): number {
  let value = (hash ^ Math.imul(salt, 0x9e3779b1)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

function unitFromHash(hash: number, salt: number): number {
  return mixHash(hash, salt) / 0xffffffff;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function resolveBotMascotPersonality(botId?: string | null): BotMascotPersonality {
  const trimmed = botId?.trim() ?? "";
  if (trimmed.length === 0) return NEUTRAL_BOT_MASCOT_PERSONALITY;
  const hash = hashBotId(trimmed);
  return {
    blinkIntervalMs: Math.round(3200 + unitFromHash(hash, 1) * 2600),
    tiltBiasDeg: roundTo((unitFromHash(hash, 2) * 2 - 1) * 1.5, 2),
    gazeLeadMs: Math.round(72 + unitFromHash(hash, 3) * 16),
    plushSettleBounceFactor: roundTo(1.16 + unitFromHash(hash, 4) * 0.16, 3),
    starDeflectionSign: unitFromHash(hash, 5) < 0.5 ? -1 : 1,
    starDeflectionOffsetPx: roundTo(0.6 + unitFromHash(hash, 6) * 1.4, 2),
    catchBounceScale: roundTo(0.85 + unitFromHash(hash, 7) * 0.35, 3),
  };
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
  readonly activity?: BotMascotActivity | null | undefined;
  readonly botId?: string | null | undefined;
  readonly material?: BotMascotMaterial | "brand" | null | undefined;
  readonly allowBlush?: boolean | undefined;
  readonly handoff?: BotMascotHandoffHint | null | undefined;
  readonly starTransfer?: BotMascotStarTransfer | null | undefined;
};

export type BotMascotFrame = {
  readonly appearance: BotMascotAppearance;
  readonly shape: BotMascotShape;
  readonly glaze: BotMascotGlaze;
  readonly material: BotMascotMaterial;
  readonly state: BotMascotState;
  readonly activity: BotMascotActivity;
  readonly personality: BotMascotPersonality;
  readonly blinkIntervalMs: number;
  readonly gazeLeadMs: number;
  readonly settleBounceFactor: number;
  readonly starDeflectionSign: -1 | 1;
  readonly starDeflectionOffsetPx: number;
  readonly catchBounceScale: number;
  readonly hideInPlaceStar: boolean;
  readonly blushOpacity: number;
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

type ActivityPosePreset = {
  readonly bodyTiltDeg: number;
  readonly bodyOffsetX: number;
  readonly bodyOffsetY: number;
  readonly faceOffsetX: number;
  readonly faceOffsetY: number;
  readonly faceTiltDeg: number;
  readonly eyeOffsetX: number;
  readonly eyeOffsetY: number;
};

const ACTIVITY_POSE_BY_ID: Readonly<Record<BotMascotActivity, ActivityPosePreset>> = {
  focus: {
    bodyTiltDeg: 0,
    bodyOffsetX: 0,
    bodyOffsetY: 0,
    faceOffsetX: 0,
    faceOffsetY: 0,
    faceTiltDeg: 0,
    eyeOffsetX: 0,
    eyeOffsetY: 0,
  },
  searching: {
    bodyTiltDeg: 0.5,
    bodyOffsetX: 0,
    bodyOffsetY: 0,
    faceOffsetX: 1.8,
    faceOffsetY: -0.2,
    faceTiltDeg: 0.8,
    eyeOffsetX: 0.9,
    eyeOffsetY: -0.2,
  },
  reading: {
    bodyTiltDeg: -0.4,
    bodyOffsetX: 0,
    bodyOffsetY: 0.5,
    faceOffsetX: 0,
    faceOffsetY: 2.1,
    faceTiltDeg: 1.1,
    eyeOffsetX: 0,
    eyeOffsetY: 1.1,
  },
  editing: {
    bodyTiltDeg: -0.6,
    bodyOffsetX: 0,
    bodyOffsetY: 0.8,
    faceOffsetX: 0,
    faceOffsetY: 1.2,
    faceTiltDeg: -0.9,
    eyeOffsetX: 0,
    eyeOffsetY: 0.4,
  },
  running: {
    bodyTiltDeg: -1.5,
    bodyOffsetX: -0.5,
    bodyOffsetY: 1,
    faceOffsetX: -0.4,
    faceOffsetY: 1.5,
    faceTiltDeg: -1,
    eyeOffsetX: -0.3,
    eyeOffsetY: 0.3,
  },
  dispatching: {
    bodyTiltDeg: 1.1,
    bodyOffsetX: 0.4,
    bodyOffsetY: -0.2,
    faceOffsetX: 2.5,
    faceOffsetY: -0.4,
    faceTiltDeg: 1.5,
    eyeOffsetX: 1,
    eyeOffsetY: -0.3,
  },
  reporting: {
    bodyTiltDeg: -0.9,
    bodyOffsetX: -0.4,
    bodyOffsetY: -0.3,
    faceOffsetX: -2.3,
    faceOffsetY: -0.7,
    faceTiltDeg: -1.3,
    eyeOffsetX: -0.9,
    eyeOffsetY: -0.4,
  },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampGaze(value: number | undefined, fallback: number): number {
  if (value === undefined || Number.isNaN(value)) return fallback;
  return clamp(value, -1, 1);
}

export function shouldHideBrandInPlaceStar(
  handoff: BotMascotHandoffHint | null | undefined,
  starTransfer: BotMascotStarTransfer | null | undefined,
  botId?: string | null,
): boolean {
  if (starTransfer === null || starTransfer === undefined) return false;
  if (!(starTransfer.progress < 1)) return false;
  const id = botId?.trim() ?? "";
  const hasHandoff = handoff !== null && handoff !== undefined;
  if (id.length === 0 && !hasHandoff) return false;
  if (id.length > 0 && starTransfer.fromBotId !== id && starTransfer.toBotId !== id) {
    return false;
  }
  if (hasHandoff) {
    if (handoff.mode !== "transfer") return false;
    if (!handoff.starVisible) return false;
    if (!(handoff.progress < 1)) return false;
    if (handoff.refId !== starTransfer.id) return false;
  }
  return true;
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
  const rawMaterial: unknown = input.material ?? input.appearance.kind;
  const material: BotMascotMaterial =
    typeof rawMaterial === "string" && isBotMascotMaterial(rawMaterial) ? rawMaterial : "ceramic";
  const rawActivity: unknown = input.activity;
  const requestedActivity: BotMascotActivity =
    typeof rawActivity === "string" && isBotMascotActivity(rawActivity) ? rawActivity : "focus";
  const activity: BotMascotActivity = state === "working" ? requestedActivity : "focus";
  const activityPose = ACTIVITY_POSE_BY_ID[activity];
  const personality = resolveBotMascotPersonality(input.botId);
  const settleBounceFactor = material === "plush" ? personality.plushSettleBounceFactor : 1;
  const motionCuesEnabled = !reducedMotion;
  const starDeflectionSign: -1 | 1 = motionCuesEnabled ? personality.starDeflectionSign : 1;
  const starDeflectionOffsetPx = motionCuesEnabled ? personality.starDeflectionOffsetPx : 0;
  const catchBounceScale = motionCuesEnabled ? personality.catchBounceScale : 1;
  const hideInPlaceStar =
    !reducedMotion &&
    isBrandStarCMascot(input.appearance) &&
    shouldHideBrandInPlaceStar(input.handoff, input.starTransfer, input.botId);
  const blushOpacity =
    input.allowBlush === true && (state === "done" || state === "greeting")
      ? material === "plush"
        ? 0.18
        : 0.14
      : 0;
  const tiltBiasDeg = paused ? 0 : personality.tiltBiasDeg;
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
    material,
    state,
    activity,
    personality,
    blinkIntervalMs: personality.blinkIntervalMs,
    gazeLeadMs: personality.gazeLeadMs,
    settleBounceFactor,
    starDeflectionSign,
    starDeflectionOffsetPx,
    catchBounceScale,
    hideInPlaceStar,
    blushOpacity,
    size,
    yaw,
    pitch,
    nearScaleX,
    farScaleX,
    eyeKind,
    nearEye: {
      side: "near",
      kind: eyeKind,
      x: centerX - shape.eyeGap + activityPose.eyeOffsetX,
      y: shape.eyeY + activityPose.eyeOffsetY,
      scaleX: nearScaleX,
    },
    farEye: {
      side: "far",
      kind: eyeKind,
      x: centerX + shape.eyeGap + activityPose.eyeOffsetX,
      y: shape.eyeY + activityPose.eyeOffsetY,
      scaleX: farScaleX,
    },
    bodyTiltDeg:
      bodyPose.tiltYawFactor * yaw + bodyPose.tiltBaseDeg + activityPose.bodyTiltDeg + tiltBiasDeg,
    bodyOffsetX: bodyPose.offsetX + activityPose.bodyOffsetX,
    bodyOffsetY: bodyPose.offsetY + activityPose.bodyOffsetY,
    faceOffsetX: paused ? 0 : yaw * 7 + facePose.offsetX + activityPose.faceOffsetX,
    faceOffsetY: paused ? 0 : pitch * 5 + facePose.offsetY + activityPose.faceOffsetY,
    faceTiltDeg: paused ? 0 : yaw * 6 - 2 + facePose.tiltDeg + activityPose.faceTiltDeg,
    badgeTone: BADGE_TONE_BY_STATE[state],
    eyeIsDark,
    showGlint,
    allowBlink: size > 24 && !reducedMotion && state === "idle",
    allowMotion: size > 24 && !reducedMotion && !paused,
    allowPointerGaze: size >= 56 && !reducedMotion && !paused,
    reducedMotion,
  };
}

export const BOT_MASCOT_EVENT_KINDS = [
  "activity",
  "dispatch",
  "report",
  "success",
  "paused",
  "failed",
  "needs-you",
  "cancelled",
  "taken-over",
  "unknown-outcome",
] as const;
export type BotMascotEventKind = (typeof BOT_MASCOT_EVENT_KINDS)[number];

export const BOT_MASCOT_PREEMPT_REASONS = [
  "paused",
  "failed",
  "needs-you",
  "cancelled",
  "taken-over",
  "unknown-outcome",
] as const;
export type BotMascotPreemptReason = (typeof BOT_MASCOT_PREEMPT_REASONS)[number];

export type BotMascotDispatchStatus =
  | "planned"
  | "claimed"
  | "pending"
  | "launched"
  | "accepted"
  | "completed"
  | "blocked"
  | "failed"
  | "dispatched_unknown"
  | "frozen_unknown"
  | "unknown_outcome"
  | "cancelled"
  | "rejected"
  | "user_taken_over"
  | "taken-over";

export type BotMascotReportOutcome =
  | "success"
  | "quiet"
  | "failed"
  | "interrupted"
  | "cancelled"
  | "taken-over"
  | "taken_over"
  | "user_taken_over"
  | "unknown"
  | "unknown_outcome"
  | "pending";

type BotMascotEventCommon = {
  readonly environmentId: string;
  readonly botId: string;
  readonly refId: string;
  readonly atMs: number;
  readonly eventId?: string | null | undefined;
  readonly partnerBotId?: string | null | undefined;
};

export type BotMascotActivityEvent = BotMascotEventCommon & {
  readonly kind: "activity";
  readonly activity: BotMascotActivity;
};

export type BotMascotDispatchEvent = BotMascotEventCommon & {
  readonly kind: "dispatch";
  readonly status?: BotMascotDispatchStatus | null | undefined;
};

export type BotMascotReportEvent = BotMascotEventCommon & {
  readonly kind: "report";
  readonly confirmed?: boolean | null | undefined;
  readonly outcome?: BotMascotReportOutcome | null | undefined;
};

export type BotMascotSuccessEvent = BotMascotEventCommon & {
  readonly kind: "success";
};

export type BotMascotPreemptEvent = BotMascotEventCommon & {
  readonly kind: BotMascotPreemptReason;
};

export type BotMascotEvent =
  | BotMascotActivityEvent
  | BotMascotDispatchEvent
  | BotMascotReportEvent
  | BotMascotSuccessEvent
  | BotMascotPreemptEvent;

type NormalizedBotMascotEvent =
  | {
      readonly kind: "activity";
      readonly activity: BotMascotActivity;
      readonly event: BotMascotActivityEvent;
    }
  | { readonly kind: "dispatch"; readonly event: BotMascotDispatchEvent }
  | {
      readonly kind: "report";
      readonly outcome: "success" | "quiet";
      readonly event: BotMascotReportEvent;
    }
  | { readonly kind: "success"; readonly event: BotMascotSuccessEvent }
  | { readonly kind: BotMascotPreemptReason; readonly event: BotMascotEvent }
  | { readonly kind: "ignore"; readonly event: BotMascotEvent };

function normalizeBotMascotEvent(
  event: BotMascotEvent | null | undefined,
): NormalizedBotMascotEvent | null {
  if (event === null || event === undefined || typeof event !== "object") return null;
  switch (event.kind) {
    case "activity": {
      const activity =
        typeof event.activity === "string" && isBotMascotActivity(event.activity)
          ? event.activity
          : "focus";
      return { kind: "activity", activity, event };
    }
    case "dispatch": {
      const status = structuredSignalToken(event.status) ?? "";
      if (status === "accepted" || status === "launched") return { kind: "dispatch", event };
      if (
        status === "planned" ||
        status === "claimed" ||
        status === "pending" ||
        status === "completed"
      ) {
        return { kind: "ignore", event };
      }
      if (status === "cancelled" || status === "rejected") {
        return { kind: "cancelled", event };
      }
      if (status === "failed" || status === "blocked") return { kind: "failed", event };
      if (status === "user_taken_over" || status === "taken-over" || status === "taken_over") {
        return { kind: "taken-over", event };
      }
      return { kind: "unknown-outcome", event };
    }
    case "report": {
      const outcome = structuredSignalToken(event.outcome) ?? "";
      if (outcome === "success" || outcome === "quiet") {
        if (event.confirmed === true) return { kind: "report", outcome, event };
        return { kind: "ignore", event };
      }
      if (outcome === "failed" || outcome === "interrupted") return { kind: "failed", event };
      if (outcome === "cancelled") return { kind: "cancelled", event };
      if (outcome === "taken-over" || outcome === "taken_over" || outcome === "user_taken_over") {
        return { kind: "taken-over", event };
      }
      if (outcome === "pending") return { kind: "ignore", event };
      return { kind: "unknown-outcome", event };
    }
    case "success":
      return { kind: "success", event };
    case "paused":
    case "failed":
    case "needs-you":
    case "cancelled":
    case "taken-over":
    case "unknown-outcome":
      return { kind: event.kind, event };
    default:
      return null;
  }
}

export function botMascotEventKey(event: BotMascotEvent): string {
  const normalized = normalizeBotMascotEvent(event);
  const kind = normalized === null || normalized.kind === "ignore" ? event.kind : normalized.kind;
  const base = `${event.environmentId}:${event.botId}:${event.refId}:${kind}`;
  const eventId = typeof event.eventId === "string" ? event.eventId.trim() : "";
  return eventId.length > 0 ? `${base}:${eventId}` : base;
}

export function botMascotAvatarKey(environmentId: string, botId: string): string {
  return `${environmentId}:${botId}`;
}

export type BotMascotEventCoordinatorOptions = {
  readonly minActivityDwellMs?: number | undefined;
  readonly handoffDurationMs?: number | undefined;
  readonly successDurationMs?: number | undefined;
  readonly reducedMotion?: boolean | undefined;
};

export type BotMascotCoordinatorBot = {
  readonly environmentId: string;
  readonly botId: string;
  readonly state?: BotMascotState | null | undefined;
  readonly activity?: BotMascotActivity | null | undefined;
  readonly visible?: boolean | undefined;
};

export type BotMascotInitialSnapshot = {
  readonly atMs?: number | undefined;
  readonly bots?: readonly BotMascotCoordinatorBot[] | undefined;
  readonly visibleAvatars?: readonly string[] | undefined;
  readonly seenEventKeys?: readonly string[] | undefined;
  readonly history?: readonly BotMascotEvent[] | undefined;
};

export type BotMascotHandoffMode = "transfer" | "local-hint";
export type BotMascotHandoffDirection = "to-worker" | "to-main";
export type BotMascotHandoffRole = "sender" | "receiver" | "local";

export type BotMascotHandoffHint = {
  readonly refId: string;
  readonly mode: BotMascotHandoffMode;
  readonly direction: BotMascotHandoffDirection;
  readonly role: BotMascotHandoffRole;
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly progress: number;
  readonly partnerVisible: boolean;
  readonly starVisible: boolean;
  readonly reactionDelayMs: number;
};

export type BotMascotCelebration = {
  readonly refId: string;
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly progress: number;
};

export type BotMascotStarTransfer = {
  readonly id: string;
  readonly environmentId: string;
  readonly fromBotId: string;
  readonly toBotId: string;
  readonly direction: BotMascotHandoffDirection;
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly progress: number;
};

export type BotMascotBotSnapshot = {
  readonly environmentId: string;
  readonly botId: string;
  readonly state: BotMascotState;
  readonly activity: BotMascotActivity;
  readonly baseActivity: BotMascotActivity;
  readonly pendingActivity: BotMascotActivity | null;
  readonly dwellRemainingMs: number;
  readonly preempted: boolean;
  readonly preemptedReason: BotMascotPreemptReason | null;
  readonly celebration: BotMascotCelebration | null;
  readonly handoff: BotMascotHandoffHint | null;
  readonly star: "none" | "sending" | "receiving" | "returning" | "catching";
  readonly static: boolean;
};

export type BotMascotEventSnapshot = {
  readonly atMs: number;
  readonly initialized: boolean;
  readonly static: boolean;
  readonly reducedMotion: boolean;
  readonly starTransfer: BotMascotStarTransfer | null;
  readonly bots: Readonly<Record<string, BotMascotBotSnapshot>>;
};

type InternalBot = {
  readonly environmentId: string;
  readonly botId: string;
  state: BotMascotState;
  activity: BotMascotActivity;
  activityStartedAtMs: number;
  pendingActivity: {
    readonly activity: BotMascotActivity;
    readonly refId: string;
    readonly atMs: number;
  } | null;
  preempted: boolean;
  preemptedReason: BotMascotPreemptReason | null;
  preemptedAtMs: number;
  lastSignalAtMs: number;
  celebration: {
    readonly refId: string;
    readonly startedAtMs: number;
    readonly durationMs: number;
  } | null;
};

type InternalDispatch = {
  status: "pending" | "returned" | "cancelled";
  readonly environmentId: string;
  readonly botId: string;
  readonly partnerBotId: string | null;
  readonly acceptedAtMs: number;
  lastAtMs: number;
};

type InternalStarTransfer = {
  readonly id: string;
  readonly refId: string;
  readonly environmentId: string;
  readonly fromBotId: string;
  readonly toBotId: string;
  readonly direction: BotMascotHandoffDirection;
  readonly startedAtMs: number;
  readonly durationMs: number;
};

type InternalLocalHint = {
  readonly refId: string;
  readonly environmentId: string;
  readonly botId: string;
  readonly direction: BotMascotHandoffDirection;
  readonly startedAtMs: number;
  readonly durationMs: number;
};

function positiveDuration(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function isBlockingMascotState(state: BotMascotState): boolean {
  return state === "paused" || state === "failed" || state === "needs-you" || state === "waiting";
}

export class BotMascotEventCoordinator {
  private readonly minActivityDwellMs: number;
  private readonly handoffDurationMs: number;
  private readonly successDurationMs: number;
  private reducedMotion: boolean;
  private readonly bots = new Map<string, InternalBot>();
  private readonly visibility = new Map<string, boolean>();
  private visibleAvatars: ReadonlySet<string> | null = null;
  private readonly seen = new Set<string>();
  private readonly dispatches = new Map<string, InternalDispatch>();
  private readonly refLatestAtMs = new Map<string, number>();
  private starTransfer: InternalStarTransfer | null = null;
  private readonly localHints = new Map<string, InternalLocalHint>();
  private hydratedAtMs = 0;
  private initialized = false;
  private liveMotion = false;
  private clockAtMs = 0;

  constructor(options: BotMascotEventCoordinatorOptions = {}) {
    this.minActivityDwellMs = positiveDuration(options.minActivityDwellMs, 1400);
    this.handoffDurationMs = positiveDuration(options.handoffDurationMs, 900);
    this.successDurationMs = positiveDuration(options.successDurationMs, 900);
    this.reducedMotion = options.reducedMotion === true;
  }

  hydrate(snapshot: BotMascotInitialSnapshot = {}): BotMascotEventSnapshot {
    const atMs = snapshot.atMs !== undefined && Number.isFinite(snapshot.atMs) ? snapshot.atMs : 0;
    this.hydratedAtMs = atMs;
    this.clockAtMs = atMs;
    this.initialized = true;
    this.liveMotion = false;
    this.starTransfer = null;
    this.localHints.clear();
    this.bots.clear();
    this.visibility.clear();
    this.dispatches.clear();
    this.refLatestAtMs.clear();
    if (snapshot.seenEventKeys !== undefined) {
      this.seen.clear();
      for (const key of snapshot.seenEventKeys) this.seen.add(key);
    }
    if (snapshot.history !== undefined) {
      for (const event of snapshot.history) {
        const normalized = normalizeBotMascotEvent(event);
        if (normalized !== null) this.seen.add(this.eventKey(event, normalized));
      }
    }
    this.visibleAvatars =
      snapshot.visibleAvatars !== undefined ? new Set(snapshot.visibleAvatars) : null;
    for (const bot of snapshot.bots ?? []) {
      if (bot.environmentId.length === 0 || bot.botId.length === 0) continue;
      const key = botMascotAvatarKey(bot.environmentId, bot.botId);
      const state: BotMascotState =
        typeof bot.state === "string" &&
        (BOT_MASCOT_STATES as readonly string[]).includes(bot.state)
          ? bot.state
          : "idle";
      const activity: BotMascotActivity =
        typeof bot.activity === "string" && isBotMascotActivity(bot.activity)
          ? bot.activity
          : "focus";
      this.bots.set(key, {
        environmentId: bot.environmentId,
        botId: bot.botId,
        state,
        activity,
        activityStartedAtMs: Number.NEGATIVE_INFINITY,
        pendingActivity: null,
        preempted: false,
        preemptedReason: null,
        preemptedAtMs: Number.NEGATIVE_INFINITY,
        lastSignalAtMs: atMs,
        celebration: null,
      });
      if (bot.visible !== undefined) this.visibility.set(key, bot.visible);
    }
    return this.snapshot(atMs);
  }

  setVisibleAvatars(visibleAvatars: readonly string[] | null): void {
    this.visibleAvatars = visibleAvatars === null ? null : new Set(visibleAvatars);
  }

  syncBots(bots: readonly BotMascotCoordinatorBot[], atMs?: number): void {
    const effectiveAt =
      atMs !== undefined && Number.isFinite(atMs) ? Math.max(atMs, this.clockAtMs) : this.clockAtMs;
    for (const bot of bots) {
      if (bot.environmentId.length === 0 || bot.botId.length === 0) continue;
      const key = botMascotAvatarKey(bot.environmentId, bot.botId);
      const incomingState: BotMascotState =
        typeof bot.state === "string" &&
        (BOT_MASCOT_STATES as readonly string[]).includes(bot.state)
          ? bot.state
          : "idle";
      const incomingActivity: BotMascotActivity =
        typeof bot.activity === "string" && isBotMascotActivity(bot.activity)
          ? bot.activity
          : "focus";
      const existing = this.bots.get(key);
      if (existing === undefined) {
        this.bots.set(key, {
          environmentId: bot.environmentId,
          botId: bot.botId,
          state: incomingState,
          activity: incomingActivity,
          activityStartedAtMs: Number.NEGATIVE_INFINITY,
          pendingActivity: null,
          preempted: false,
          preemptedReason: null,
          preemptedAtMs: Number.NEGATIVE_INFINITY,
          lastSignalAtMs: effectiveAt,
          celebration: null,
        });
        continue;
      }
      if (incomingState === "paused" || incomingState === "needs-you") {
        if (existing.state !== incomingState) {
          existing.state = incomingState;
          existing.preempted = true;
          existing.preemptedReason = incomingState;
          existing.preemptedAtMs = Math.max(existing.preemptedAtMs, effectiveAt);
          existing.lastSignalAtMs = Math.max(existing.lastSignalAtMs, effectiveAt);
          existing.activity = "focus";
          existing.activityStartedAtMs = Number.NEGATIVE_INFINITY;
          existing.pendingActivity = null;
          existing.celebration = null;
          if (
            this.starTransfer !== null &&
            this.starTransfer.environmentId === existing.environmentId &&
            (this.starTransfer.fromBotId === existing.botId ||
              this.starTransfer.toBotId === existing.botId)
          ) {
            this.starTransfer = null;
          }
          this.localHints.delete(key);
        }
      } else if (incomingState !== "failed" && incomingState !== "waiting") {
        if (
          existing.state === "paused" ||
          existing.state === "needs-you" ||
          existing.state === "failed" ||
          existing.state === "waiting"
        ) {
          existing.preempted = false;
          existing.preemptedReason = null;
          existing.state = existing.celebration !== null ? "done" : incomingState;
        } else if (
          existing.celebration === null &&
          existing.state === "done" &&
          incomingState !== "done"
        ) {
          existing.state = incomingState;
        }
      }
    }
  }

  setReducedMotion(reducedMotion: boolean): void {
    this.reducedMotion = reducedMotion;
    if (!reducedMotion) return;
    this.starTransfer = null;
    this.localHints.clear();
    for (const bot of this.bots.values()) bot.celebration = null;
  }

  dispatch(event: BotMascotEvent): void {
    if (event === null || event === undefined || typeof event !== "object") return;
    if (!Number.isFinite(event.atMs)) return;
    if (!this.initialized) this.hydrate({ atMs: event.atMs });
    if (typeof event.environmentId !== "string" || event.environmentId.length === 0) return;
    if (typeof event.botId !== "string" || event.botId.length === 0) return;
    if (typeof event.refId !== "string" || event.refId.length === 0) return;
    const normalized = normalizeBotMascotEvent(event);
    if (normalized === null) return;
    if (event.atMs > this.clockAtMs) this.advanceTo(event.atMs);
    const key = this.eventKey(event, normalized);
    if (event.atMs < this.hydratedAtMs) {
      this.seen.add(key);
      return;
    }
    if (normalized.kind === "ignore") return;
    if (this.seen.has(key)) return;
    const bot = this.ensureBot(event.environmentId, event.botId, event.atMs);
    const refKey = this.refKey(event.environmentId, event.botId, event.refId);
    if (!this.acceptTimestampForRef(refKey, event.atMs)) return;
    let handled = true;
    switch (normalized.kind) {
      case "activity":
        handled = this.applyActivity(bot, normalized.event, normalized.activity);
        break;
      case "dispatch":
        handled = this.applyDispatch(bot, normalized.event);
        break;
      case "report":
        handled = this.applyReport(bot, normalized.event, normalized.outcome);
        break;
      case "success":
        handled = this.applySuccess(bot, normalized.event);
        break;
      default:
        handled = this.applyPreempt(bot, normalized.event, normalized.kind);
        break;
    }
    if (handled) this.seen.add(key);
  }

  snapshot(atMs: number): BotMascotEventSnapshot {
    const requestedAtMs = Number.isFinite(atMs) ? atMs : this.clockAtMs;
    if (!this.initialized) this.hydrate({ atMs: requestedAtMs });
    this.advanceTo(requestedAtMs);
    const effectiveAt = this.clockAtMs;
    const activeTransfer = this.reducedMotion ? null : this.starTransfer;
    const botsRecord: Record<string, BotMascotBotSnapshot> = {};
    let anyTransient = activeTransfer !== null || this.localHints.size > 0;
    for (const [key, bot] of this.bots) {
      const localHint = this.localHints.get(key) ?? null;
      let handoff: BotMascotHandoffHint | null = null;
      let star: BotMascotBotSnapshot["star"] = "none";
      let activity = bot.activity;
      if (
        activeTransfer !== null &&
        activeTransfer.environmentId === bot.environmentId &&
        (activeTransfer.fromBotId === bot.botId || activeTransfer.toBotId === bot.botId)
      ) {
        const isFrom = activeTransfer.fromBotId === bot.botId;
        const direction = activeTransfer.direction;
        const role: BotMascotHandoffRole = isFrom ? "sender" : "receiver";
        handoff = {
          refId: activeTransfer.refId,
          mode: "transfer",
          direction,
          role,
          startedAtMs: activeTransfer.startedAtMs,
          durationMs: activeTransfer.durationMs,
          progress: clamp(
            (effectiveAt - activeTransfer.startedAtMs) / activeTransfer.durationMs,
            0,
            1,
          ),
          partnerVisible: true,
          starVisible: true,
          reactionDelayMs: role === "receiver" ? 140 : 0,
        };
        if (direction === "to-worker") {
          activity = role === "sender" ? "dispatching" : "focus";
          star = role === "sender" ? "sending" : "receiving";
        } else {
          activity = role === "receiver" ? "reporting" : "focus";
          star = role === "sender" ? "returning" : "catching";
        }
      } else if (localHint !== null) {
        handoff = {
          refId: localHint.refId,
          mode: "local-hint",
          direction: localHint.direction,
          role: "local",
          startedAtMs: localHint.startedAtMs,
          durationMs: localHint.durationMs,
          progress: clamp((effectiveAt - localHint.startedAtMs) / localHint.durationMs, 0, 1),
          partnerVisible: false,
          starVisible: false,
          reactionDelayMs: 0,
        };
        activity = localHint.direction === "to-worker" ? "dispatching" : "reporting";
      }
      if (handoff !== null) anyTransient = true;
      const celebration: BotMascotCelebration | null =
        this.reducedMotion || bot.celebration === null
          ? null
          : {
              refId: bot.celebration.refId,
              startedAtMs: bot.celebration.startedAtMs,
              durationMs: bot.celebration.durationMs,
              progress: clamp(
                (effectiveAt - bot.celebration.startedAtMs) / bot.celebration.durationMs,
                0,
                1,
              ),
            };
      if (celebration !== null) anyTransient = true;
      const pendingActivity = bot.pendingActivity?.activity ?? null;
      if (pendingActivity !== null) anyTransient = true;
      const dwellRemainingMs =
        pendingActivity !== null && Number.isFinite(bot.activityStartedAtMs)
          ? Math.max(0, bot.activityStartedAtMs + this.minActivityDwellMs - effectiveAt)
          : 0;
      botsRecord[key] = {
        environmentId: bot.environmentId,
        botId: bot.botId,
        state: bot.state,
        activity,
        baseActivity: bot.activity,
        pendingActivity,
        dwellRemainingMs,
        preempted: bot.preempted,
        preemptedReason: bot.preemptedReason,
        celebration,
        handoff,
        star,
        static:
          this.reducedMotion ||
          !this.liveMotion ||
          (handoff === null && celebration === null && pendingActivity === null),
      };
    }
    const starTransfer: BotMascotStarTransfer | null =
      activeTransfer === null
        ? null
        : {
            id: activeTransfer.id,
            environmentId: activeTransfer.environmentId,
            fromBotId: activeTransfer.fromBotId,
            toBotId: activeTransfer.toBotId,
            direction: activeTransfer.direction,
            startedAtMs: activeTransfer.startedAtMs,
            durationMs: activeTransfer.durationMs,
            progress: clamp(
              (effectiveAt - activeTransfer.startedAtMs) / activeTransfer.durationMs,
              0,
              1,
            ),
          };
    return {
      atMs: effectiveAt,
      initialized: this.initialized,
      static: this.reducedMotion || !this.liveMotion || !anyTransient,
      reducedMotion: this.reducedMotion,
      starTransfer,
      bots: botsRecord,
    };
  }

  botSnapshot(environmentId: string, botId: string, atMs: number): BotMascotBotSnapshot | null {
    return this.snapshot(atMs).bots[botMascotAvatarKey(environmentId, botId)] ?? null;
  }

  private eventKey(event: BotMascotEvent, normalized: NormalizedBotMascotEvent): string {
    const kind = normalized.kind === "ignore" ? event.kind : normalized.kind;
    const base = `${event.environmentId}:${event.botId}:${event.refId}:${kind}`;
    const eventId = typeof event.eventId === "string" ? event.eventId.trim() : "";
    return eventId.length > 0 ? `${base}:${eventId}` : base;
  }

  private refKey(environmentId: string, botId: string, refId: string): string {
    return `${environmentId}:${botId}:${refId}`;
  }

  private acceptTimestampForRef(refKey: string, atMs: number): boolean {
    const latest = this.refLatestAtMs.get(refKey);
    if (latest !== undefined && atMs < latest) return false;
    this.refLatestAtMs.set(refKey, latest === undefined ? atMs : Math.max(latest, atMs));
    return true;
  }

  private ensureBot(environmentId: string, botId: string, atMs: number): InternalBot {
    const key = botMascotAvatarKey(environmentId, botId);
    const existing = this.bots.get(key);
    if (existing !== undefined) return existing;
    const bot: InternalBot = {
      environmentId,
      botId,
      state: "idle",
      activity: "focus",
      activityStartedAtMs: Number.NEGATIVE_INFINITY,
      pendingActivity: null,
      preempted: false,
      preemptedReason: null,
      preemptedAtMs: Number.NEGATIVE_INFINITY,
      lastSignalAtMs: atMs,
      celebration: null,
    };
    this.bots.set(key, bot);
    return bot;
  }

  private isVisible(environmentId: string, botId: string | null | undefined): boolean {
    if (botId === null || botId === undefined || botId.length === 0) return false;
    const key = botMascotAvatarKey(environmentId, botId);
    const explicit = this.visibility.get(key);
    if (explicit !== undefined) return explicit;
    if (this.visibleAvatars !== null) {
      return this.visibleAvatars.has(key) || this.visibleAvatars.has(botId);
    }
    return true;
  }

  private hasActiveHandoff(replaceRefKey: string, atMs: number): boolean {
    this.advanceTo(atMs);
    if (this.starTransfer !== null && this.starTransfer.refId !== replaceRefKey) return true;
    for (const hint of this.localHints.values()) {
      if (hint.refId !== replaceRefKey) return true;
    }
    return false;
  }

  private advanceTo(atMs: number): void {
    if (!Number.isFinite(atMs) || atMs < this.clockAtMs) return;
    this.clockAtMs = atMs;
    for (const bot of this.bots.values()) {
      if (bot.pendingActivity !== null && Number.isFinite(bot.activityStartedAtMs)) {
        const dueAt = bot.activityStartedAtMs + this.minActivityDwellMs;
        if (atMs >= dueAt) {
          bot.activity = bot.pendingActivity.activity;
          bot.activityStartedAtMs = dueAt;
          bot.pendingActivity = null;
        }
      }
      if (
        bot.celebration !== null &&
        atMs >= bot.celebration.startedAtMs + bot.celebration.durationMs
      ) {
        bot.celebration = null;
      }
    }
    if (
      this.starTransfer !== null &&
      atMs >= this.starTransfer.startedAtMs + this.starTransfer.durationMs
    ) {
      this.starTransfer = null;
    }
    for (const [key, hint] of this.localHints) {
      if (atMs >= hint.startedAtMs + hint.durationMs) this.localHints.delete(key);
    }
  }

  private applyActivity(
    bot: InternalBot,
    event: BotMascotActivityEvent,
    activity: BotMascotActivity,
  ): boolean {
    if (event.atMs < bot.lastSignalAtMs) return false;
    if (bot.preempted && event.atMs <= bot.preemptedAtMs) return false;
    if (bot.preempted) {
      bot.preempted = false;
      bot.preemptedReason = null;
    }
    bot.state = "working";
    bot.lastSignalAtMs = Math.max(bot.lastSignalAtMs, event.atMs);
    if (this.reducedMotion) {
      bot.activity = activity;
      bot.activityStartedAtMs = event.atMs;
      bot.pendingActivity = null;
      return true;
    }
    if (event.atMs < bot.activityStartedAtMs) return false;
    if (activity === bot.activity) {
      if (bot.pendingActivity?.activity === activity) bot.pendingActivity = null;
      return true;
    }
    if (
      this.minActivityDwellMs > 0 &&
      Number.isFinite(bot.activityStartedAtMs) &&
      event.atMs < bot.activityStartedAtMs + this.minActivityDwellMs
    ) {
      if (bot.pendingActivity === null || event.atMs >= bot.pendingActivity.atMs) {
        bot.pendingActivity = { activity, refId: event.refId, atMs: event.atMs };
      }
      return true;
    }
    bot.activity = activity;
    bot.activityStartedAtMs = event.atMs;
    bot.pendingActivity = null;
    this.liveMotion = true;
    return true;
  }

  private applyPreempt(
    bot: InternalBot,
    event: BotMascotEvent,
    reason: BotMascotPreemptReason,
  ): boolean {
    if (event.atMs < bot.lastSignalAtMs) return false;
    bot.lastSignalAtMs = event.atMs;
    bot.preempted = true;
    bot.preemptedReason = reason;
    bot.preemptedAtMs = event.atMs;
    bot.activity = "focus";
    bot.activityStartedAtMs = Number.NEGATIVE_INFINITY;
    bot.pendingActivity = null;
    bot.celebration = null;
    if (reason === "paused" || reason === "failed" || reason === "needs-you") {
      bot.state = reason;
    }
    this.preemptHandoff(event);
    this.liveMotion = true;
    return true;
  }

  private preemptHandoff(event: BotMascotEvent): void {
    const refKey = this.refKey(event.environmentId, event.botId, event.refId);
    const dispatch = this.dispatches.get(refKey);
    if (dispatch !== undefined && dispatch.status === "pending") {
      dispatch.status = "cancelled";
      dispatch.lastAtMs = Math.max(dispatch.lastAtMs, event.atMs);
    }
    if (
      this.starTransfer !== null &&
      (this.starTransfer.refId === refKey ||
        (this.starTransfer.environmentId === event.environmentId &&
          (this.starTransfer.fromBotId === event.botId ||
            this.starTransfer.toBotId === event.botId)))
    ) {
      this.starTransfer = null;
    }
    for (const [key, hint] of this.localHints) {
      if (
        hint.refId === refKey ||
        (hint.environmentId === event.environmentId && hint.botId === event.botId)
      ) {
        this.localHints.delete(key);
      }
    }
  }

  private applyDispatch(bot: InternalBot, event: BotMascotDispatchEvent): boolean {
    const refKey = this.refKey(event.environmentId, event.botId, event.refId);
    if (bot.preempted && event.atMs <= bot.preemptedAtMs) return false;
    const existing = this.dispatches.get(refKey);
    if (existing !== undefined) return true;
    const partnerBotId =
      typeof event.partnerBotId === "string" && event.partnerBotId.length > 0
        ? event.partnerBotId
        : null;
    this.dispatches.set(refKey, {
      status: "pending",
      environmentId: event.environmentId,
      botId: event.botId,
      partnerBotId,
      acceptedAtMs: event.atMs,
      lastAtMs: event.atMs,
    });
    if (bot.preempted) {
      bot.preempted = false;
      bot.preemptedReason = null;
    }
    if (bot.state === "paused" || bot.state === "needs-you") return true;
    bot.state = "working";
    bot.lastSignalAtMs = Math.max(bot.lastSignalAtMs, event.atMs);
    if (this.reducedMotion) return true;
    if (this.hasActiveHandoff(refKey, event.atMs)) return true;
    if (!this.isVisible(event.environmentId, event.botId)) return true;
    const partnerVisible =
      partnerBotId !== null && this.isVisible(event.environmentId, partnerBotId);
    if (partnerVisible && partnerBotId !== null) {
      const partner = this.ensureBot(event.environmentId, partnerBotId, event.atMs);
      partner.state = "working";
      partner.lastSignalAtMs = Math.max(partner.lastSignalAtMs, event.atMs);
      this.starTransfer = {
        id: refKey,
        refId: refKey,
        environmentId: event.environmentId,
        fromBotId: event.botId,
        toBotId: partnerBotId,
        direction: "to-worker",
        startedAtMs: event.atMs,
        durationMs: this.handoffDurationMs,
      };
    } else {
      this.localHints.set(botMascotAvatarKey(event.environmentId, event.botId), {
        refId: refKey,
        environmentId: event.environmentId,
        botId: event.botId,
        direction: "to-worker",
        startedAtMs: event.atMs,
        durationMs: this.handoffDurationMs,
      });
    }
    this.liveMotion = true;
    return true;
  }

  private applyReport(
    bot: InternalBot,
    event: BotMascotReportEvent,
    outcome: "success" | "quiet",
  ): boolean {
    if (bot.preempted && event.atMs <= bot.preemptedAtMs) return false;
    const refKey = this.refKey(event.environmentId, event.botId, event.refId);
    const dispatch = this.dispatches.get(refKey);
    if (dispatch === undefined) return false;
    if (dispatch.status !== "pending") return true;
    if (event.atMs < dispatch.acceptedAtMs) return false;
    const eventPartner =
      typeof event.partnerBotId === "string" && event.partnerBotId.length > 0
        ? event.partnerBotId
        : null;
    if (
      eventPartner !== null &&
      dispatch.partnerBotId !== null &&
      eventPartner !== dispatch.partnerBotId
    ) {
      return true;
    }
    const partnerBotId = eventPartner ?? dispatch.partnerBotId;
    dispatch.status = "returned";
    dispatch.lastAtMs = event.atMs;
    if (bot.preempted) {
      bot.preempted = false;
      bot.preemptedReason = null;
    }
    const blockCelebration =
      bot.state === "paused" || bot.state === "needs-you" || bot.state === "waiting";
    if (bot.state === "paused" || bot.state === "needs-you") return true;
    if (this.reducedMotion) return true;
    const mainVisible = this.isVisible(event.environmentId, event.botId);
    const partnerVisible =
      partnerBotId !== null && this.isVisible(event.environmentId, partnerBotId);
    if (mainVisible && !this.hasActiveHandoff(refKey, event.atMs)) {
      if (partnerVisible && partnerBotId !== null) {
        const partner = this.ensureBot(event.environmentId, partnerBotId, event.atMs);
        partner.state = "working";
        partner.lastSignalAtMs = Math.max(partner.lastSignalAtMs, event.atMs);
        this.starTransfer = {
          id: refKey,
          refId: refKey,
          environmentId: event.environmentId,
          fromBotId: partnerBotId,
          toBotId: event.botId,
          direction: "to-main",
          startedAtMs: event.atMs,
          durationMs: this.handoffDurationMs,
        };
      } else {
        this.localHints.set(botMascotAvatarKey(event.environmentId, event.botId), {
          refId: refKey,
          environmentId: event.environmentId,
          botId: event.botId,
          direction: "to-main",
          startedAtMs: event.atMs,
          durationMs: this.handoffDurationMs,
        });
      }
      this.liveMotion = true;
    }
    if (outcome === "success" && !blockCelebration) {
      if (bot.celebration === null) {
        bot.celebration = {
          refId: event.refId,
          startedAtMs: event.atMs,
          durationMs: this.successDurationMs,
        };
      }
      bot.state = "done";
      this.liveMotion = true;
    }
    bot.lastSignalAtMs = Math.max(bot.lastSignalAtMs, event.atMs);
    return true;
  }

  private applySuccess(bot: InternalBot, event: BotMascotSuccessEvent): boolean {
    if (event.atMs < bot.lastSignalAtMs) return false;
    if (bot.preempted || isBlockingMascotState(bot.state)) return true;
    if (this.reducedMotion) return true;
    if (bot.celebration !== null) return true;
    bot.lastSignalAtMs = Math.max(bot.lastSignalAtMs, event.atMs);
    bot.celebration = {
      refId: event.refId,
      startedAtMs: event.atMs,
      durationMs: this.successDurationMs,
    };
    bot.state = "done";
    this.liveMotion = true;
    return true;
  }
}

export type BotMascotObservedWorker = {
  readonly avatarId: string;
  readonly workerId?: string | null | undefined;
  readonly environmentId: string;
  readonly threadId: string;
  readonly botId?: string | null | undefined;
  readonly itemId?: string | null | undefined;
  readonly delegationId?: string | null | undefined;
  readonly dispatchRefId?: string | null | undefined;
  readonly controlState?: string | null | undefined;
  readonly status?: string | null | undefined;
  readonly runStatus?: string | null | undefined;
  readonly latestRunId?: string | null | undefined;
};

export type BotMascotObservedAction = {
  readonly actionId: string;
  readonly commandType: string;
  readonly status: string;
  readonly itemId?: string | null | undefined;
  readonly workerId?: string | null | undefined;
  readonly delegationId?: string | null | undefined;
  readonly reportKind?: string | null | undefined;
  readonly reportConfirmed?: boolean | null | undefined;
  readonly targetThreadId?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
};

export type BotMascotObservedComment = {
  readonly commentId: string;
  readonly itemId: string;
  readonly authorKind: string;
  readonly authorId?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
};

export type BotMascotObservedItem = {
  readonly id: string;
  readonly status: string;
  readonly updatedAt?: string | null | undefined;
  readonly closedAt?: string | null | undefined;
};

export type BotMascotObservedWait = {
  readonly waitId: string;
  readonly status?: string | null | undefined;
};

export type BotMascotObservedEventsInput = {
  readonly environmentId: string;
  readonly botId: string;
  readonly botStatus?: string | null | undefined;
  readonly workers?: ReadonlyArray<BotMascotObservedWorker> | null | undefined;
  readonly actions?: ReadonlyArray<BotMascotObservedAction> | null | undefined;
  readonly comments?: ReadonlyArray<BotMascotObservedComment> | null | undefined;
  readonly items?: ReadonlyArray<BotMascotObservedItem> | null | undefined;
  readonly waits?: ReadonlyArray<BotMascotObservedWait> | null | undefined;
  readonly workerIdByThreadKey?: Readonly<Record<string, string>> | null | undefined;
};

export type BuildBotMascotObservedEventsInput = BotMascotObservedEventsInput;

function trimmedString(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizedToken(value: string | null | undefined): string {
  return trimmedString(value).toLowerCase();
}

function dispatchStatusFromActionStatus(status: string): BotMascotDispatchStatus {
  switch (normalizedToken(status)) {
    case "accepted":
      return "accepted";
    case "launched":
      return "launched";
    case "completed":
      return "accepted";
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "cancelled":
    case "canceled":
      return "cancelled";
    case "rejected":
      return "rejected";
    case "user_taken_over":
    case "taken-over":
    case "taken_over":
      return "user_taken_over";
    case "planned":
    case "claimed":
    case "pending":
      return "planned";
    case "dispatched_unknown":
    case "frozen_unknown":
    case "unknown_outcome":
    case "unknown":
    default:
      return "unknown_outcome";
  }
}

function preemptKindForDispatchStatus(
  status: BotMascotDispatchStatus,
): BotMascotPreemptReason | null {
  switch (status) {
    case "cancelled":
    case "rejected":
      return "cancelled";
    case "failed":
    case "blocked":
      return "failed";
    case "user_taken_over":
    case "taken-over":
      return "taken-over";
    case "dispatched_unknown":
    case "frozen_unknown":
    case "unknown_outcome":
      return "unknown-outcome";
    default:
      return null;
  }
}

type ObservedReportResolution =
  | { readonly kind: "report"; readonly outcome: "success" | "quiet" }
  | { readonly kind: BotMascotPreemptReason }
  | { readonly kind: "ignore" };

function resolveObservedReportActionOutcome(
  action: BotMascotObservedAction,
): ObservedReportResolution {
  const status = normalizedToken(action.status);
  if (status === "cancelled" || status === "canceled" || status === "rejected") {
    return { kind: "cancelled" };
  }
  if (status === "user_taken_over" || status === "taken-over" || status === "taken_over") {
    return { kind: "taken-over" };
  }
  if (
    status === "dispatched_unknown" ||
    status === "frozen_unknown" ||
    status === "unknown" ||
    status === "unknown_outcome"
  ) {
    return { kind: "unknown-outcome" };
  }
  if (status === "failed" || status === "blocked") return { kind: "failed" };
  if (status === "pending" || status === "claimed" || status === "planned") {
    return { kind: "ignore" };
  }
  if (status !== "accepted" && status !== "completed" && status !== "launched") {
    return { kind: "ignore" };
  }
  const reportKind = normalizedToken(action.reportKind);
  if (reportKind === "failed" || reportKind === "interrupted") return { kind: "failed" };
  if (reportKind === "cancelled" || reportKind === "canceled" || reportKind === "rejected") {
    return { kind: "cancelled" };
  }
  if (
    reportKind === "taken_over" ||
    reportKind === "taken-over" ||
    reportKind === "user_taken_over"
  ) {
    return { kind: "taken-over" };
  }
  if (
    reportKind === "unknown" ||
    reportKind === "unknown_outcome" ||
    reportKind === "dispatched_unknown" ||
    reportKind === "frozen_unknown"
  ) {
    return { kind: "unknown-outcome" };
  }
  if (reportKind === "completed") {
    if (action.reportConfirmed !== true) return { kind: "ignore" };
    return { kind: "report", outcome: "success" };
  }
  if (
    reportKind === "progress" ||
    reportKind === "needs_input" ||
    reportKind === "needs-input" ||
    reportKind === "needsinput"
  ) {
    return { kind: "report", outcome: "quiet" };
  }
  return { kind: "ignore" };
}

/**
 * Derives mascot events only from observed records with explicit correlation: accepted dispatch
 * actions or active workers with a stable delegation ref, and reports carrying both workerId and
 * delegationId for a bot-managed worker. Comments and item status never attribute or confirm work.
 */
export function buildBotMascotObservedEvents(
  input: BotMascotObservedEventsInput,
): BotMascotEvent[] {
  const environmentId = trimmedString(input.environmentId);
  const botId = trimmedString(input.botId);
  if (environmentId.length === 0 || botId.length === 0) return [];

  const events: BotMascotEvent[] = [];
  const seenEventKeys = new Set<string>();
  const emittedDispatchRefIds = new Set<string>();
  const pushEvent = (event: BotMascotEvent): void => {
    const key = botMascotEventKey(event);
    if (seenEventKeys.has(key)) return;
    seenEventKeys.add(key);
    events.push(event);
  };
  const delegationRefId = (delegationId: string): string => `delegation:${delegationId}`;

  const workers = input.workers ?? [];
  const workerIdByAvatar = new Map<string, string>();
  for (const worker of workers) {
    const avatarId = trimmedString(worker.avatarId);
    const workerId =
      trimmedString(worker.workerId) ||
      trimmedString(
        input.workerIdByThreadKey?.[
          `${trimmedString(worker.environmentId)}:${trimmedString(worker.threadId)}`
        ],
      ) ||
      trimmedString(
        input.workerIdByThreadKey?.[`${environmentId}:${trimmedString(worker.threadId)}`],
      );
    if (workerId.length > 0 && avatarId.length > 0) workerIdByAvatar.set(avatarId, workerId);
  }
  const resolveWorkerId = (worker: BotMascotObservedWorker): string =>
    trimmedString(worker.workerId) ||
    workerIdByAvatar.get(trimmedString(worker.avatarId)) ||
    trimmedString(
      input.workerIdByThreadKey?.[
        `${trimmedString(worker.environmentId)}:${trimmedString(worker.threadId)}`
      ],
    ) ||
    trimmedString(
      input.workerIdByThreadKey?.[`${environmentId}:${trimmedString(worker.threadId)}`],
    ) ||
    "";
  const workerBelongsToBot = (worker: BotMascotObservedWorker): boolean => {
    const workerBotId = trimmedString(worker.botId);
    return workerBotId.length === 0 || workerBotId === botId;
  };
  const workerForId = (
    workerId: string | null | undefined,
  ): BotMascotObservedWorker | undefined => {
    const id = trimmedString(workerId);
    if (id.length === 0) return undefined;
    return workers.find((worker) => workerBelongsToBot(worker) && resolveWorkerId(worker) === id);
  };
  const workerForDelegation = (
    delegationId: string | null | undefined,
  ): BotMascotObservedWorker | undefined => {
    const id = trimmedString(delegationId);
    if (id.length === 0) return undefined;
    const matches = workers.filter(
      (worker) => workerBelongsToBot(worker) && trimmedString(worker.delegationId) === id,
    );
    if (matches.length === 0) return undefined;
    const first = matches[0]!;
    const firstWorkerId = resolveWorkerId(first);
    return matches.every((worker) => resolveWorkerId(worker) === firstWorkerId) ? first : undefined;
  };
  const isTakenOver = (worker: BotMascotObservedWorker): boolean => {
    const state = normalizedToken(worker.controlState);
    return state === "user_taken_over" || state === "taken_over" || state === "taken-over";
  };
  const isBotManaged = (worker: BotMascotObservedWorker): boolean => {
    const state = normalizedToken(worker.controlState);
    return state.length === 0 || state === "bot_managed";
  };

  const botStatus = normalizedToken(input.botStatus);
  if (botStatus === "paused" || botStatus === "archived") {
    pushEvent({
      kind: "paused",
      environmentId,
      botId,
      refId: `bot-status:${botStatus}`,
      atMs: 0,
    });
  }
  for (const wait of input.waits ?? []) {
    if (normalizedToken(wait.status ?? "active") !== "active") continue;
    pushEvent({
      kind: "needs-you",
      environmentId,
      botId,
      refId: `wait:${wait.waitId}:needs-you`,
      atMs: 0,
    });
  }

  const itemById = new Map((input.items ?? []).map((item) => [item.id, item] as const));
  const isCancelledItemStatus = (status: string | null | undefined): boolean => {
    const token = normalizedToken(status);
    return token === "canceled" || token === "cancelled";
  };
  const isDispatchCommand = (commandType: string): boolean => {
    const token = normalizedToken(commandType);
    return token === "worker.dispatch" || token === "bot.worker.dispatch";
  };
  const isReportCommand = (commandType: string): boolean => {
    const token = normalizedToken(commandType);
    return token === "worker.report" || token === "bot.worker.report";
  };
  const dispatchRefFor = (
    action: BotMascotObservedAction,
    worker: BotMascotObservedWorker | undefined,
  ): string => {
    const delegationId = trimmedString(action.delegationId) || trimmedString(worker?.delegationId);
    if (delegationId.length > 0) return delegationRefId(delegationId);
    const dispatchRef = trimmedString(worker?.dispatchRefId);
    if (dispatchRef.length > 0) return `dispatch:${dispatchRef}`;
    return `dispatch:${trimmedString(action.actionId)}`;
  };

  const actions = input.actions ?? [];
  const dispatchHandledAvatars = new Set<string>();
  const takenOverHandledAvatars = new Set<string>();

  for (const action of actions) {
    if (!isDispatchCommand(action.commandType)) continue;
    const actionWorkerId = trimmedString(action.workerId);
    const actionDelegationId = trimmedString(action.delegationId);
    if (actionWorkerId.length === 0 && actionDelegationId.length === 0) continue;
    const worker =
      actionWorkerId.length > 0
        ? workerForId(actionWorkerId)
        : workerForDelegation(actionDelegationId);
    if (worker === undefined) continue;
    const mapped = dispatchStatusFromActionStatus(action.status);
    if (mapped === "planned") continue;
    const avatarId = trimmedString(worker.avatarId);
    if (avatarId.length > 0) dispatchHandledAvatars.add(avatarId);
    const refId = dispatchRefFor(action, worker);
    const actionId = trimmedString(action.actionId);
    const base = {
      environmentId,
      botId,
      refId,
      ...(actionId.length > 0 ? { eventId: actionId } : {}),
      atMs: 0,
    };
    if (isTakenOver(worker)) {
      if (avatarId.length > 0) takenOverHandledAvatars.add(avatarId);
      pushEvent({ kind: "taken-over", ...base });
      continue;
    }
    if (!isBotManaged(worker)) continue;
    if (mapped === "accepted" || mapped === "launched") {
      if (emittedDispatchRefIds.has(refId)) continue;
      emittedDispatchRefIds.add(refId);
      pushEvent({
        kind: "dispatch",
        ...base,
        status: mapped,
        partnerBotId: avatarId,
      });
      continue;
    }
    const preemptKind = preemptKindForDispatchStatus(mapped);
    if (preemptKind !== null) pushEvent({ kind: preemptKind, ...base });
  }

  for (const worker of workers) {
    const avatarId = trimmedString(worker.avatarId);
    if (avatarId.length === 0) continue;
    if (!workerBelongsToBot(worker)) continue;
    if (dispatchHandledAvatars.has(avatarId)) continue;
    if (isTakenOver(worker)) {
      if (takenOverHandledAvatars.has(avatarId)) continue;
      takenOverHandledAvatars.add(avatarId);
      pushEvent({
        kind: "taken-over",
        environmentId,
        botId,
        refId: `worker-dispatch:${avatarId}`,
        atMs: 0,
      });
      continue;
    }
    if (!isBotManaged(worker)) continue;
    const delegationId = trimmedString(worker.delegationId);
    const dispatchRef = trimmedString(worker.dispatchRefId);
    const refId =
      delegationId.length > 0
        ? delegationRefId(delegationId)
        : dispatchRef.length > 0
          ? `dispatch:${dispatchRef}`
          : "";
    if (refId.length === 0) continue;
    const status = normalizedToken(worker.status);
    const runStatus = normalizedToken(worker.runStatus);
    if (
      status === "failed" ||
      status === "cancelled" ||
      status === "canceled" ||
      status === "completed"
    ) {
      continue;
    }
    if (
      runStatus === "failed" ||
      runStatus === "completed" ||
      runStatus === "idle" ||
      runStatus === "unknown"
    ) {
      continue;
    }
    const accepted =
      runStatus === "running" ||
      (runStatus.length === 0 &&
        (status === "running" || status === "waiting" || status === "needs_you"));
    if (!accepted) continue;
    if (emittedDispatchRefIds.has(refId)) continue;
    emittedDispatchRefIds.add(refId);
    const workerId = resolveWorkerId(worker);
    pushEvent({
      kind: "dispatch",
      environmentId,
      botId,
      refId,
      status: "accepted",
      partnerBotId: avatarId,
      ...(workerId.length > 0
        ? { eventId: `worker:${workerId}` }
        : { eventId: `worker:${avatarId}` }),
      atMs: 0,
    });
  }

  for (const action of actions) {
    if (!isReportCommand(action.commandType)) continue;
    const actionWorkerId = trimmedString(action.workerId);
    const actionDelegationId = trimmedString(action.delegationId);
    if (actionWorkerId.length === 0 || actionDelegationId.length === 0) continue;
    const worker = workerForId(actionWorkerId);
    if (worker === undefined) continue;
    const statusToken = normalizedToken(action.status);
    if (statusToken === "pending" || statusToken === "claimed" || statusToken === "planned") {
      continue;
    }
    const refId = delegationRefId(actionDelegationId);
    const actionId = trimmedString(action.actionId);
    const base = {
      environmentId,
      botId,
      refId,
      ...(actionId.length > 0 ? { eventId: actionId } : {}),
      atMs: 0,
    };
    if (isTakenOver(worker)) {
      const avatarId = trimmedString(worker.avatarId);
      if (avatarId.length > 0) takenOverHandledAvatars.add(avatarId);
      pushEvent({ kind: "taken-over", ...base });
      continue;
    }
    if (!isBotManaged(worker)) continue;
    const itemId = trimmedString(action.itemId) || trimmedString(worker.itemId);
    if (itemId.length > 0) {
      const item = itemById.get(itemId);
      if (item !== undefined && isCancelledItemStatus(item.status)) continue;
    }
    const resolution = resolveObservedReportActionOutcome(action);
    if (resolution.kind === "ignore") continue;
    if (resolution.kind === "report") {
      pushEvent({
        kind: "report",
        ...base,
        outcome: resolution.outcome,
        confirmed: action.reportConfirmed === true,
        partnerBotId: trimmedString(worker.avatarId),
      });
      continue;
    }
    pushEvent({ kind: resolution.kind, ...base });
  }

  return events;
}
