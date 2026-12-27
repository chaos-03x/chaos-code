import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import sharp from "sharp";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const repoRoot = NodePath.resolve(__dirname, "..");
const require = NodeModule.createRequire(import.meta.url);
const playwrightPath = NodePath.join(
  repoRoot,
  "node_modules/.pnpm/playwright@1.64.1/node_modules/playwright",
);
const { chromium } = require(playwrightPath);

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUTPUT_SIZE = 256;
const WEBP_QUALITY = 0.9;
const REFRESH_MASTERS = process.argv.includes("--refresh-masters");

const RAW_DIR = NodePath.resolve(
  repoRoot,
  "..",
  "playground",
  "chaos-code-design",
  "plush-1b",
  "raw",
);
const DESIGN_DIR = NodePath.resolve(repoRoot, "..", "playground", "chaos-code-design");
const REVIEW_SHEET_PATH = NodePath.join(DESIGN_DIR, "plush-1b-review.png");
const MASTERS_DIR = NodePath.join(repoRoot, "scripts/assets/mascot-plush-masters");
const WEB_DIR = NodePath.join(repoRoot, "apps/web/src/assets/mascot-plush");
const MOBILE_DIR = NodePath.join(repoRoot, "apps/mobile/assets/mascot-plush");

const SHAPES = [
  {
    id: "cube",
    bodyPath:
      "M64 27 C85 26 101 31 106 43 C111 58 113 82 105 97 C100 108 85 113 64 113 C43 113 28 108 23 97 C15 82 17 58 22 43 C27 31 43 26 64 27 Z",
    eyeY: 76.5,
    eyeGap: 12.8,
    eyeW: 12.4,
    eyeH: 16.6,
  },
  {
    id: "dumpling",
    bodyPath:
      "M64 35 C47 35 35 46 31 61 C20 59 13 72 16 87 C20 103 40 113 64 113 C88 113 108 103 112 87 C115 72 108 59 97 61 C93 46 81 35 64 35 Z",
    eyeY: 76.5,
    eyeGap: 12.4,
    eyeW: 12.2,
    eyeH: 16.2,
  },
  {
    id: "cloud",
    bodyPath:
      "M64 113 C86 113 106 103 113 88 C121 74 114 56 98 52 C94 48 90 48 86 51 C81 35 72 26 61 26 C50 26 43 34 40 47 C32 52 20 56 15 72 C11 86 18 97 28 103 C38 110 50 113 64 113 Z",
    eyeY: 76,
    eyeGap: 12.5,
    eyeW: 12.2,
    eyeH: 16.2,
  },
  {
    id: "drop",
    bodyPath:
      "M64 25 C69 25 72 29 76 39 C80 48 86 53 93 59 C106 69 115 78 115 91 C115 105 94 114 64 114 C34 114 13 105 13 91 C13 78 22 69 35 59 C42 53 48 48 52 39 C56 29 59 25 64 25 Z",
    eyeY: 76.5,
    eyeGap: 12.3,
    eyeW: 12.2,
    eyeH: 16.2,
  },
  {
    id: "onigiri",
    bodyPath:
      "M64 27 C73 27 80 33 86 44 L108 83 C117 99 109 113 90 113 C78 114 50 114 38 113 C19 113 11 99 20 83 L42 44 C48 33 55 27 64 27 Z",
    eyeY: 76.5,
    eyeGap: 12.4,
    eyeW: 12.2,
    eyeH: 16.2,
  },
  {
    id: "bear",
    bodyPath:
      "M64 42 C92 42 112 56 112 80 C112 101 92 113 64 113 C36 113 16 101 16 80 C16 56 36 42 64 42 Z",
    earPaths: [
      "M37 27.5 C44.2 27.5 50 33.3 50 41 C50 48.7 44.2 54 37 54 C29.8 54 24 48.7 24 41 C24 33.3 29.8 27.5 37 27.5 Z",
      "M91 27.5 C98.2 27.5 104 33.3 104 41 C104 48.7 98.2 54 91 54 C83.8 54 78 48.7 78 41 C78 33.3 83.8 27.5 91 27.5 Z",
    ],
    eyeY: 76.5,
    eyeGap: 12.6,
    eyeW: 12.4,
    eyeH: 16.2,
  },
  {
    id: "poop",
    bodyPath:
      "M62 21 C71 21 76 28 73 35 C87 37 96 45 94 55 C106 58 111 68 106 77 C115 83 116 97 107 106 C99 113 84 114 64 114 C44 114 29 113 21 106 C12 97 13 83 22 77 C17 68 22 58 34 55 C32 45 41 37 55 35 C53 27 56 21 62 21 Z",
    eyeY: 76.5,
    eyeGap: 12.4,
    eyeW: 12.2,
    eyeH: 16.2,
  },
];

const SHAPE_LABELS = {
  cube: "Mochi Cube",
  dumpling: "Dumpling Dome",
  cloud: "Cloud Pebble",
  drop: "Pudgy Drop",
  onigiri: "Chubby Onigiri",
  bear: "Bear-Ear Pebble",
  poop: "Swirl Poop",
};

const GLAZES = [
  {
    id: "ivory",
    deep: "#b79f82",
    mid: "#efe4cf",
    crown: "#fffaf0",
    eyeIsDark: true,
    midPos: 0.64,
    vibrancy: 0.07,
    socketAlpha: 0.24,
  },
  {
    id: "celadon",
    deep: "#1e725f",
    mid: "#7ad8b9",
    crown: "#e4fff5",
    eyeIsDark: true,
    midPos: 0.62,
    vibrancy: 0.08,
    socketAlpha: 0.26,
  },
  {
    id: "apricot",
    deep: "#a44510",
    mid: "#fa9f28",
    crown: "#ffe89f",
    eyeIsDark: true,
    midPos: 0.61,
    vibrancy: 0.08,
    socketAlpha: 0.28,
  },
  {
    id: "sky",
    deep: "#1d5396",
    mid: "#60b1fb",
    crown: "#e2f3ff",
    eyeIsDark: true,
    midPos: 0.62,
    vibrancy: 0.08,
    socketAlpha: 0.27,
  },
  {
    id: "lavender",
    deep: "#463094",
    mid: "#9f87f7",
    crown: "#f0e8ff",
    eyeIsDark: true,
    midPos: 0.62,
    vibrancy: 0.08,
    socketAlpha: 0.27,
  },
  {
    id: "peach",
    deep: "#962b4a",
    mid: "#f97896",
    crown: "#ffeaef",
    eyeIsDark: true,
    midPos: 0.61,
    vibrancy: 0.08,
    socketAlpha: 0.27,
  },
  {
    id: "tangerine",
    deep: "#942a08",
    mid: "#ff6e2a",
    crown: "#ffd9a2",
    eyeIsDark: true,
    midPos: 0.61,
    vibrancy: 0.09,
    socketAlpha: 0.28,
  },
  {
    id: "obsidian",
    deep: "#0b0e16",
    mid: "#2a3142",
    crown: "#68748f",
    eyeIsDark: false,
    midPos: 0.61,
    vibrancy: 0.06,
    socketAlpha: 0.32,
  },
];

const UI_STRIP_ENTRIES = [
  { glazeId: "celadon", shapeId: "bear" },
  { glazeId: "ivory", shapeId: "bear" },
  { glazeId: "apricot", shapeId: "cube" },
  { glazeId: "sky", shapeId: "drop" },
  { glazeId: "lavender", shapeId: "cloud" },
  { glazeId: "obsidian", shapeId: "bear" },
];

const POOP_CERAMIC = {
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
};

const CERAMIC_GLAZES = {
  apricot: {
    light: "#ffe4c8",
    mid: "#ffb074",
    shadow: "#de8a50",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: { light: "#ffdcba", mid: "#ffa96a", shadow: "#d68148", ground: "rgba(0,0,0,.36)" },
  },
  celadon: {
    light: "#e0f8ee",
    mid: "#9fdcc3",
    shadow: "#6fb99e",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: { light: "#d2f4e6", mid: "#93d6bc", shadow: "#61ab90", ground: "rgba(0,0,0,.36)" },
  },
  ivory: {
    light: "#fffefb",
    mid: "#f5f1e8",
    shadow: "#d6ccba",
    eye: "#1b1e26",
    eyeIsDark: true,
    ground: "rgba(32,24,14,.17)",
    dark: { light: "#ffffff", mid: "#f3eee4", shadow: "#cfc4b1", ground: "rgba(0,0,0,.36)" },
  },
  obsidian: {
    light: "#5f6880",
    mid: "#232732",
    shadow: "#11131a",
    eye: "#fbf9f5",
    eyeIsDark: false,
    ground: "rgba(32,24,14,.17)",
    dark: { light: "#5b637b", mid: "#20242e", shadow: "#0e1016", ground: "rgba(0,0,0,.36)" },
  },
};

const POOP_COMPARE_GLAZES = ["apricot", "celadon", "ivory", "obsidian"];

function clampChannel(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function mixRgb(left, right, amount) {
  return [
    left[0] + (right[0] - left[0]) * amount,
    left[1] + (right[1] - left[1]) * amount,
    left[2] + (right[2] - left[2]) * amount,
  ];
}

function smoothstep(edge0, edge1, value) {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function buildTintRamp(glaze) {
  const deep = hexToRgb(glaze.deep);
  const mid = hexToRgb(glaze.mid);
  const crown = hexToRgb(glaze.crown);
  const ramp = new Array(256 * 3);
  for (let index = 0; index < 256; index += 1) {
    const t = index / 255;
    const color =
      t <= glaze.midPos
        ? mixRgb(deep, mid, smoothstep(0, 1, t / glaze.midPos))
        : mixRgb(mid, crown, smoothstep(0, 1, (t - glaze.midPos) / (1 - glaze.midPos)));
    const luma = 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2];
    const vibrancy = 1 + glaze.vibrancy * Math.pow(Math.sin(Math.PI * t), 1.2);
    ramp[index * 3] = clampChannel(luma + (color[0] - luma) * vibrancy);
    ramp[index * 3 + 1] = clampChannel(luma + (color[1] - luma) * vibrancy);
    ramp[index * 3 + 2] = clampChannel(luma + (color[2] - luma) * vibrancy);
  }
  return ramp;
}

function rampHex(ramp, index) {
  return `#${[ramp[index * 3], ramp[index * 3 + 1], ramp[index * 3 + 2]]
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
}

async function normalizeMaster({ shape, rawDataUrl, outputSize }) {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const smooth = (edge0, edge1, value) => {
    const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const percentile = (sorted, p) => {
    const index = (sorted.length - 1) * p;
    const low = Math.floor(index);
    const high = Math.ceil(index);
    return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
  };

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 128 128");
  svg.setAttribute("width", "256");
  svg.setAttribute("height", "256");
  svg.style.position = "absolute";
  svg.style.left = "0";
  svg.style.top = "0";
  svg.style.opacity = "0.001";
  document.body.appendChild(svg);
  let targetX0 = Infinity;
  let targetY0 = Infinity;
  let targetX1 = -Infinity;
  let targetY1 = -Infinity;
  for (const d of [shape.bodyPath, ...(shape.earPaths ?? [])]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
    const box = path.getBBox();
    targetX0 = Math.min(targetX0, box.x);
    targetY0 = Math.min(targetY0, box.y);
    targetX1 = Math.max(targetX1, box.x + box.width);
    targetY1 = Math.max(targetY1, box.y + box.height);
  }
  svg.remove();
  const target = {
    x0: targetX0 * 2,
    y0: targetY0 * 2,
    x1: targetX1 * 2,
    y1: targetY1 * 2,
    w: (targetX1 - targetX0) * 2,
    h: (targetY1 - targetY0) * 2,
  };

  const image = new Image();
  image.src = rawDataUrl;
  await image.decode();
  const rawWidth = image.naturalWidth;
  const rawHeight = image.naturalHeight;
  const rawCanvas = document.createElement("canvas");
  rawCanvas.width = rawWidth;
  rawCanvas.height = rawHeight;
  const rawCtx = rawCanvas.getContext("2d", { willReadFrequently: true });
  rawCtx.drawImage(image, 0, 0);
  const rawImageData = rawCtx.getImageData(0, 0, rawWidth, rawHeight);
  const rawPixels = rawImageData.data;

  let coreX0 = rawWidth;
  let coreY0 = rawHeight;
  let coreX1 = -1;
  let coreY1 = -1;
  let rimX0 = rawWidth;
  let rimY0 = rawHeight;
  let rimX1 = -1;
  let rimY1 = -1;
  const opaqueLuma = [];
  for (let y = 0; y < rawHeight; y += 1) {
    for (let x = 0; x < rawWidth; x += 1) {
      const offset = (y * rawWidth + x) * 4;
      const alpha = rawPixels[offset + 3];
      if (alpha > 180) {
        if (x < coreX0) coreX0 = x;
        if (x > coreX1) coreX1 = x;
        if (y < coreY0) coreY0 = y;
        if (y > coreY1) coreY1 = y;
        opaqueLuma.push(
          0.299 * rawPixels[offset] + 0.587 * rawPixels[offset + 1] + 0.114 * rawPixels[offset + 2],
        );
      }
      if (alpha >= 10) {
        if (x < rimX0) rimX0 = x;
        if (x > rimX1) rimX1 = x;
        if (y < rimY0) rimY0 = y;
        if (y > rimY1) rimY1 = y;
      }
    }
  }
  opaqueLuma.sort((left, right) => left - right);
  const p2 = percentile(opaqueLuma, 0.02);
  const p98 = percentile(opaqueLuma, 0.98);

  const coreW = coreX1 - coreX0 + 1;
  const coreH = coreY1 - coreY0 + 1;
  const coreCx = (coreX0 + coreX1 + 1) / 2;
  const coreCy = (coreY0 + coreY1 + 1) / 2;
  const targetCx = (target.x0 + target.x1) / 2;
  const targetCy = (target.y0 + target.y1) / 2;
  let scale = Math.min(target.w / coreW, target.h / coreH);
  const safetyMargin = 1;
  const fitLimit = Math.min(
    (targetCx - safetyMargin) / Math.max(1e-6, coreCx - rimX0),
    (outputSize - safetyMargin - targetCx) / Math.max(1e-6, rimX1 + 1 - coreCx),
    (targetCy - safetyMargin) / Math.max(1e-6, coreCy - rimY0),
    (outputSize - safetyMargin - targetCy) / Math.max(1e-6, rimY1 + 1 - coreCy),
  );
  let shrunk = false;
  if (scale > fitLimit) {
    scale = fitLimit * 0.98;
    shrunk = true;
  }

  for (let offset = 0; offset < rawPixels.length; offset += 4) {
    const alpha = rawPixels[offset + 3];
    let outAlpha = alpha;
    if (alpha < 10) {
      outAlpha = 0;
    } else if (alpha < 40) {
      outAlpha = Math.round(alpha * smooth(10, 40, alpha));
    }
    const luma =
      0.299 * rawPixels[offset] + 0.587 * rawPixels[offset + 1] + 0.114 * rawPixels[offset + 2];
    const stretched = clamp(24 + ((luma - p2) / (p98 - p2)) * (246 - 24), 0, 255);
    const grey = outAlpha === 0 ? 0 : Math.round(stretched);
    rawPixels[offset] = grey;
    rawPixels[offset + 1] = grey;
    rawPixels[offset + 2] = grey;
    rawPixels[offset + 3] = outAlpha;
  }
  rawCtx.putImageData(rawImageData, 0, 0);

  const output = document.createElement("canvas");
  output.width = outputSize;
  output.height = outputSize;
  const outputCtx = output.getContext("2d", { willReadFrequently: true });
  outputCtx.imageSmoothingEnabled = true;
  outputCtx.imageSmoothingQuality = "high";
  const dx = (0 - coreCx) * scale + targetCx;
  const dy = (0 - coreCy) * scale + targetCy;
  outputCtx.drawImage(
    rawCanvas,
    0,
    0,
    rawWidth,
    rawHeight,
    dx,
    dy,
    rawWidth * scale,
    rawHeight * scale,
  );
  const outputImageData = outputCtx.getImageData(0, 0, outputSize, outputSize);
  const outputPixels = outputImageData.data;
  for (let offset = 0; offset < outputPixels.length; offset += 4) {
    const alpha = outputPixels[offset + 3];
    if (alpha === 0) {
      outputPixels[offset] = 0;
      outputPixels[offset + 1] = 0;
      outputPixels[offset + 2] = 0;
      continue;
    }
    const grey = Math.round(
      0.299 * outputPixels[offset] +
        0.587 * outputPixels[offset + 1] +
        0.114 * outputPixels[offset + 2],
    );
    outputPixels[offset] = grey;
    outputPixels[offset + 1] = grey;
    outputPixels[offset + 2] = grey;
  }
  outputCtx.putImageData(outputImageData, 0, 0);

  const corners = [
    outputPixels[3],
    outputPixels[(outputSize - 1) * 4 + 3],
    outputPixels[(outputSize - 1) * outputSize * 4 + 3],
    outputPixels[(outputSize * outputSize - 1) * 4 + 3],
  ];
  if (corners.some((alpha) => alpha !== 0)) {
    throw new Error(`${shape.id}: non-transparent corner alpha ${corners.join(",")}`);
  }
  let borderMaxAlpha = 0;
  for (let i = 0; i < outputSize; i += 1) {
    borderMaxAlpha = Math.max(
      borderMaxAlpha,
      outputPixels[i * 4 + 3],
      outputPixels[((outputSize - 1) * outputSize + i) * 4 + 3],
      outputPixels[i * outputSize * 4 + 3],
      outputPixels[(i * outputSize + outputSize - 1) * 4 + 3],
    );
  }
  const outputLuma = [];
  let outCoreX0 = outputSize;
  let outCoreY0 = outputSize;
  let outCoreX1 = -1;
  let outCoreY1 = -1;
  let faintAlphaCount = 0;
  for (let y = 0; y < outputSize; y += 1) {
    for (let x = 0; x < outputSize; x += 1) {
      const offset = (y * outputSize + x) * 4;
      const alpha = outputPixels[offset + 3];
      if (alpha > 0 && alpha < 10) faintAlphaCount += 1;
      if (alpha > 180) {
        outputLuma.push(outputPixels[offset]);
        if (x < outCoreX0) outCoreX0 = x;
        if (x > outCoreX1) outCoreX1 = x;
        if (y < outCoreY0) outCoreY0 = y;
        if (y > outCoreY1) outCoreY1 = y;
      }
    }
  }
  outputLuma.sort((left, right) => left - right);

  return {
    pngDataUrl: output.toDataURL("image/png"),
    info: {
      rawSize: [rawWidth, rawHeight],
      rawCore: {
        x0: coreX0,
        y0: coreY0,
        x1: coreX1,
        y1: coreY1,
        w: coreW,
        h: coreH,
      },
      target,
      scale,
      shrunk,
      p2,
      p98,
      corners,
      borderMaxAlpha,
      outputCore: {
        x0: outCoreX0,
        y0: outCoreY0,
        x1: outCoreX1,
        y1: outCoreY1,
        w: outCoreX1 - outCoreX0 + 1,
        h: outCoreY1 - outCoreY0 + 1,
      },
      outputLuma: {
        p2: percentile(outputLuma, 0.02),
        p50: percentile(outputLuma, 0.5),
        p98: percentile(outputLuma, 0.98),
      },
      faintAlphaCount,
    },
  };
}

async function tintMaster({ masterDataUrl, shape, glaze, ramp, outputSize, quality }) {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const image = new Image();
  image.src = masterDataUrl;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = outputSize;
  canvas.height = outputSize;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, outputSize, outputSize);
  const imageData = ctx.getImageData(0, 0, outputSize, outputSize);
  const pixels = imageData.data;
  const sourceAlpha = new Uint8Array(outputSize * outputSize);
  for (let i = 0; i < sourceAlpha.length; i += 1) sourceAlpha[i] = pixels[i * 4 + 3];

  const scale = outputSize / 128;
  const eyes = [-1, 1].map((side) => ({
    cx: (64 + side * shape.eyeGap) * scale,
    cy: (shape.eyeY + 1.2) * scale,
    r: shape.eyeW * 0.85 * scale,
  }));
  const socketRgb = [glaze.deepRgb[0] * 0.54, glaze.deepRgb[1] * 0.54, glaze.deepRgb[2] * 0.54];

  let opaqueCount = 0;
  let sumLuma = 0;
  for (let y = 0; y < outputSize; y += 1) {
    const py = y + 0.5;
    for (let x = 0; x < outputSize; x += 1) {
      const offset = (y * outputSize + x) * 4;
      const alpha = pixels[offset + 3];
      const lum = pixels[offset];
      let red = ramp[lum * 3];
      let green = ramp[lum * 3 + 1];
      let blue = ramp[lum * 3 + 2];
      if (alpha > 0) {
        const px = x + 0.5;
        let shade = 0;
        for (const eye of eyes) {
          const ddx = px - eye.cx;
          const ddy = py - eye.cy;
          const distance = Math.sqrt(ddx * ddx + ddy * ddy) / eye.r;
          if (distance < 1) {
            const falloff =
              distance < 0.5 ? 1 - 0.55 * (distance / 0.5) : 0.45 * (1 - (distance - 0.5) / 0.5);
            if (falloff > shade) shade = falloff;
          }
        }
        if (shade > 0) {
          const blend = glaze.socketAlpha * shade;
          red = red * (1 - blend) + socketRgb[0] * blend;
          green = green * (1 - blend) + socketRgb[1] * blend;
          blue = blue * (1 - blend) + socketRgb[2] * blend;
        }
        opaqueCount += 1;
        sumLuma += 0.299 * red + 0.587 * green + 0.114 * blue;
      }
      pixels[offset] = clamp(Math.round(red), 0, 255);
      pixels[offset + 1] = clamp(Math.round(green), 0, 255);
      pixels[offset + 2] = clamp(Math.round(blue), 0, 255);
    }
  }
  ctx.putImageData(imageData, 0, 0);

  return {
    dataUrl: canvas.toDataURL("image/webp", quality),
    meanLuma: sumLuma / Math.max(1, opaqueCount),
  };
}

function plushItemHtml(shape, glaze, size, assets, withEyes = true) {
  const assetKey = `${shape.id}-${glaze.id}.webp`;
  let eyesMarkup = "";
  if (withEyes) {
    const eyeColor = glaze.eyeIsDark ? "#1b1e26" : "#fbf9f5";
    const width = shape.eyeW;
    const height = shape.eyeH;
    const glint =
      size >= 56 && glaze.eyeIsDark
        ? `<circle cx="${-width * 0.2}" cy="${-height * 0.24}" r="${Math.max(1.1, width * 0.17)}" fill="#ffffff" opacity="0.86"/>`
        : "";
    const eye = (side) =>
      `<g transform="translate(${64 + side * shape.eyeGap} ${shape.eyeY})"><rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" rx="${width / 2}" fill="${eyeColor}"/>${glint}</g>`;
    eyesMarkup = `<svg viewBox="0 0 128 128" aria-hidden="true">${eye(-1)}${eye(1)}</svg>`;
  }
  return `<span class="plush-item" style="width:${size}px;height:${size}px"><img src="${assets[assetKey]}" width="${size}" height="${size}" alt="">${eyesMarkup}</span>`;
}

function ceramicPoopItemHtml(glazeId, tone, size) {
  const glaze = CERAMIC_GLAZES[glazeId];
  const palette = tone === "dark" ? { ...glaze, ...glaze.dark } : glaze;
  const shape = SHAPES.find((entry) => entry.id === "poop");
  const width = shape.eyeW;
  const height = shape.eyeH;
  const gradientId = `poop-ceramic-${tone}-${glazeId}-${size}`;
  const clipId = `poop-clip-${tone}-${glazeId}-${size}`;
  const glint =
    size >= 56 && glaze.eyeIsDark
      ? `<circle cx="${-width * 0.2}" cy="${-height * 0.24}" r="${Math.max(1.1, width * 0.17)}" fill="#ffffff" opacity="0.86"/>`
      : "";
  const eye = (side) =>
    `<g transform="translate(${64 + side * shape.eyeGap} ${shape.eyeY})"><rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" rx="${width / 2}" fill="${glaze.eye}"/>${glint}</g>`;
  return `<span class="plush-item" style="width:${size}px;height:${size}px"><svg viewBox="0 0 128 128" aria-hidden="true">
    <defs>
      <radialGradient id="${gradientId}" cx="36%" cy="27%" r="80%">
        <stop offset="0%" stop-color="${palette.light}"/>
        <stop offset="54%" stop-color="${palette.mid}"/>
        <stop offset="100%" stop-color="${palette.shadow}"/>
      </radialGradient>
      <clipPath id="${clipId}"><path d="${shape.bodyPath}"/></clipPath>
    </defs>
    <ellipse cx="${POOP_CERAMIC.groundHalo.cx}" cy="${POOP_CERAMIC.groundHalo.cy}" rx="${POOP_CERAMIC.groundHalo.rx}" ry="${POOP_CERAMIC.groundHalo.ry}" fill="${palette.light}" opacity="0.18"/>
    <ellipse cx="${POOP_CERAMIC.groundShadow.cx}" cy="${POOP_CERAMIC.groundShadow.cy}" rx="${POOP_CERAMIC.groundShadow.rx}" ry="${POOP_CERAMIC.groundShadow.ry}" fill="${palette.ground}"/>
    <path d="${shape.bodyPath}" fill="url(#${gradientId})"/>
    <g clip-path="url(#${clipId})">
      <path d="${POOP_CERAMIC.highlightPath}" fill="${palette.light}" opacity="${POOP_CERAMIC.highlightOpacity}"/>
      <path d="${POOP_CERAMIC.innerShadowPath}" fill="${palette.shadow}" opacity="${POOP_CERAMIC.innerShadowOpacity}"/>
      <path d="${POOP_CERAMIC.seamPath}" fill="none" stroke="${palette.shadow}" stroke-width="2.4" stroke-linecap="round" opacity="0.32"/>
      <path d="${POOP_CERAMIC.specularPath}" fill="none" stroke="${palette.light}" stroke-width="2.6" stroke-linecap="round" opacity="0.55"/>
    </g>
    ${eye(-1)}${eye(1)}
  </svg></span>`;
}

function buildReviewSheetHtml(assets, summary) {
  const findShape = (id) => SHAPES.find((shape) => shape.id === id);
  const findGlaze = (id) => GLAZES.find((glaze) => glaze.id === id);
  const celadon = findGlaze("celadon");

  const section1Sizes = [128, 64, 40, 28];
  const section1Header = [
    `<div class="s1-head s1-head--label">shape</div>`,
    ...section1Sizes.map((size) => `<div class="s1-head">${size}px</div>`),
  ].join("");
  const section1Rows = SHAPES.map((shape) => {
    const cells = section1Sizes
      .map(
        (size) => `<div class="s1-cell">${plushItemHtml(shape, celadon, size, assets, true)}</div>`,
      )
      .join("");
    return `<div class="s1-label"><span class="s1-id">${shape.id}</span><span class="s1-sub">${SHAPE_LABELS[shape.id]}</span></div>${cells}`;
  }).join("");

  const buildGlazeGrid = (sizes, rowHeight) => {
    const header = [
      `<div></div>`,
      ...GLAZES.map(
        (glaze) =>
          `<div class="s2-glaze"><span class="glaze-dot" style="background:${glaze.mid}"></span><span>${glaze.id}</span></div>`,
      ),
    ].join("");
    const rows = ["bear", "cube"]
      .map((shapeId) => {
        const shape = findShape(shapeId);
        const cells = GLAZES.map(
          (glaze) =>
            `<div class="s2-cell" style="height:${rowHeight}px">${sizes
              .map((size) => plushItemHtml(shape, glaze, size, assets, true))
              .join("")}</div>`,
        ).join("");
        return `<div class="s2-row-label"><span class="s1-id">${shape.id}</span><span class="s1-sub">${sizes.join(" / ")} px</span></div>${cells}`;
      })
      .join("");
    return `<div class="s2-grid">${header}${rows}</div>`;
  };

  const buildUiStrip = (tone) => {
    const entries = UI_STRIP_ENTRIES.map(({ glazeId, shapeId }) => {
      const shape = findShape(shapeId);
      const glaze = findGlaze(glazeId);
      return `<div class="s4-entry"><div class="s4-sizes">${[36, 44]
        .map((size) => plushItemHtml(shape, glaze, size, assets, true))
        .join(
          "",
        )}</div><div class="s4-label"><span class="glaze-dot" style="background:${glaze.mid}"></span><span>${glazeId} / ${shapeId}</span></div></div>`;
    }).join("");
    const title = tone === "light" ? "4 · Light · #f6f7f9" : "4 · Dark · #14151a";
    return `<div class="s4-strip s4-strip--${tone}">
      <div class="s4-head"><span class="s4-title">${title}</span><span class="s4-meta">36px &amp; 44px · live SVG eyes</span></div>
      <div class="s4-items">${entries}</div>
    </div>`;
  };

  const buildPoopComparison = (tone) => {
    const poopShape = findShape("poop");
    const header = [
      `<div></div>`,
      ...POOP_COMPARE_GLAZES.map((glazeId) => {
        const glaze = findGlaze(glazeId);
        return `<div class="s2-glaze"><span class="glaze-dot" style="background:${glaze.mid}"></span><span>${glazeId}</span></div>`;
      }),
    ].join("");
    const rows = [
      {
        label: "Ceramic",
        render: (glazeId, size) => ceramicPoopItemHtml(glazeId, tone, size),
      },
      {
        label: "Plush",
        render: (glazeId, size) => plushItemHtml(poopShape, findGlaze(glazeId), size, assets, true),
      },
    ]
      .map(({ label, render }) => {
        const cells = POOP_COMPARE_GLAZES.map(
          (glazeId) =>
            `<div class="s2-cell" style="height:138px">${[128, 40]
              .map((size) => render(glazeId, size))
              .join("")}</div>`,
        ).join("");
        return `<div class="s2-row-label"><span class="s1-id">${label}</span><span class="s1-sub">128 / 40 px</span></div>${cells}`;
      })
      .join("");
    const cardClass = tone === "light" ? "card card--light" : "card card--dark";
    const background = tone === "light" ? "#f6f7f9" : "#14151a";
    return `<section class="${cardClass}">
      <div class="card-head">
        <div class="card-title">5 · Swirl Poop — Ceramic vs Plush — ${tone}</div>
        <div class="card-sub">${background} · apricot / celadon / ivory / obsidian · 128px &amp; 40px · live SVG eyes</div>
      </div>
      <div class="s2-grid s5-grid">${header}${rows}</div>
    </section>`;
  };

  const totalKb = (summary.totalBytes / 1024).toFixed(1);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Plush 1B — Studio Masters &amp; 8-Glaze LUT Review</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { width: 1680px; background: #e9ebef; color: #171a21; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
  .sheet { padding: 34px 32px 30px; display: flex; flex-direction: column; gap: 20px; }
  .sheet-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 28px; padding: 4px 6px 2px; }
  h1 { margin: 0 0 6px; font-size: 27px; line-height: 1.12; letter-spacing: -0.028em; font-weight: 780; }
  .subtitle { margin: 0; font-size: 13px; line-height: 1.45; color: #4a5160; }
  .meta { text-align: right; font-size: 11.5px; line-height: 1.55; color: #4a5160; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .card { border-radius: 22px; padding: 22px 24px 24px; }
  .card--light { background: #f6f7f9; color: #171a21; border: 1px solid rgba(20,24,32,.09); }
  .card--dark { background: #14151a; color: #eef0f5; border: 1px solid rgba(255,255,255,.09); }
  .card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 20px; margin-bottom: 14px; padding: 0 2px; }
  .card-title { font-size: 16px; font-weight: 760; letter-spacing: -0.012em; }
  .card-sub { font-size: 11.5px; color: #5b6270; font-variant-numeric: tabular-nums; }
  .card--dark .card-sub { color: #9aa2b4; }
  .s1-grid { display: grid; grid-template-columns: 164px repeat(4, 1fr); align-items: center; }
  .s1-head { height: 30px; display: flex; align-items: center; justify-content: center; font-size: 11.5px; font-weight: 740; letter-spacing: .04em; color: #5b6270; text-transform: uppercase; border-bottom: 1px solid rgba(20,24,32,.09); }
  .s1-head--label { justify-content: flex-start; padding-left: 10px; }
  .s1-label { height: 132px; display: flex; flex-direction: column; justify-content: center; gap: 3px; padding-left: 10px; border-bottom: 1px solid rgba(20,24,32,.065); }
  .s1-id { font-size: 13.5px; font-weight: 740; letter-spacing: -0.005em; }
  .s1-sub { font-size: 11px; color: #69707e; }
  .s1-cell { height: 132px; display: flex; align-items: center; justify-content: center; border-bottom: 1px solid rgba(20,24,32,.065); }
  .s2-grid { display: grid; grid-template-columns: 104px repeat(8, 1fr); align-items: center; }
  .s5-grid { grid-template-columns: 104px repeat(4, 1fr); }
  .s2-glaze { height: 30px; display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 12px; font-weight: 730; border-bottom: 1px solid rgba(20,24,32,.09); }
  .card--dark .s2-glaze { border-bottom-color: rgba(255,255,255,.12); }
  .s2-row-label { display: flex; flex-direction: column; gap: 2px; padding-left: 6px; }
  .card--dark .s1-sub { color: #9aa2b4; }
  .s2-cell { display: flex; align-items: flex-end; justify-content: center; gap: 8px; border-bottom: 1px solid rgba(20,24,32,.065); padding-bottom: 4px; }
  .card--dark .s2-cell { border-bottom-color: rgba(255,255,255,.085); }
  .s4-stack { display: flex; flex-direction: column; gap: 16px; }
  .s4-strip { border-radius: 18px; padding: 15px 20px 17px; }
  .s4-strip--light { background: #f6f7f9; color: #171a21; border: 1px solid rgba(20,24,32,.09); }
  .s4-strip--dark { background: #14151a; color: #eef0f5; border: 1px solid rgba(255,255,255,.09); }
  .s4-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 10px; }
  .s4-title { font-size: 13px; font-weight: 750; }
  .s4-meta { font-size: 11px; opacity: .62; font-variant-numeric: tabular-nums; }
  .s4-items { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; }
  .s4-entry { display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .s4-sizes { display: flex; align-items: flex-end; justify-content: center; gap: 8px; height: 46px; }
  .s4-label { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 650; font-variant-numeric: tabular-nums; }
  .glaze-dot { width: 9px; height: 9px; border-radius: 50%; border: 1px solid rgba(127,127,127,.35); flex: none; }
  .plush-item { position: relative; display: inline-block; flex: none; line-height: 0; }
  .plush-item img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .plush-item svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
  .sheet-foot { display: flex; justify-content: space-between; gap: 24px; padding: 2px 6px 0; font-size: 11px; color: #5b6270; font-variant-numeric: tabular-nums; }
</style>
</head>
<body>
<div class="sheet">
  <header class="sheet-head">
    <div>
      <h1>Plush 1B — Studio Masters &amp; 8-Glaze Luminance LUT</h1>
      <p class="subtitle">7 normalized 256×256 greyscale masters · 56 luminance-LUT tints per platform · live SVG eyes matching production BotMascot geometry</p>
    </div>
    <div class="meta">256×256 WebP · q=${WEBP_QUALITY.toFixed(2)} · RGBA preserved from masters<br>${summary.count} textures × 2 platforms · ${totalKb} KB per platform</div>
  </header>

  <section class="card card--light">
    <div class="card-head">
      <div class="card-title">1 · Celadon across all 7 shapes</div>
      <div class="card-sub">#f6f7f9 · 128 / 64 / 40 / 28 px · dark eyes + glint ≥ 56px</div>
    </div>
    <div class="s1-grid">${section1Header}${section1Rows}</div>
  </section>

  <section class="card card--light">
    <div class="card-head">
      <div class="card-title">2 · All 8 glazes on bear &amp; cube — light</div>
      <div class="card-sub">#f6f7f9 · 128px &amp; 40px · live SVG eyes</div>
    </div>
    ${buildGlazeGrid([128, 40], 138)}
  </section>

  <section class="card card--dark">
    <div class="card-head">
      <div class="card-title">3 · All 8 glazes on bear &amp; cube — dark</div>
      <div class="card-sub">#14151a · 64px &amp; 40px · live SVG eyes</div>
    </div>
    ${buildGlazeGrid([64, 40], 76)}
  </section>

  <section class="s4-stack">
    ${buildUiStrip("light")}
    ${buildUiStrip("dark")}
  </section>

  ${buildPoopComparison("light")}
  ${buildPoopComparison("dark")}

  <footer class="sheet-foot">
    <span>Section 4 · actual UI sizes · Section 5 · Swirl Poop Ceramic vs Plush sign-off · 7 shapes × 8 glazes = 56 textures</span>
    <span>plush-1b-review.png · 1680 CSS px @ 2x</span>
  </footer>
</div>
</body>
</html>`;
}

async function captureSheet(browser, html, { path, viewport, deviceScaleFactor, fullPage }) {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  const page = await browser.newPage({ viewport, deviceScaleFactor });
  page.setDefaultTimeout(120000);
  page.on("pageerror", (error) => console.error("SHEET PAGE ERROR", error.message));
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode().catch(() => undefined)));
  });
  await page.screenshot({ path, fullPage });
  await page.close();
  return path;
}

async function verifyMasters() {
  const report = [];
  for (const shape of SHAPES) {
    const filePath = NodePath.join(MASTERS_DIR, `${shape.id}.webp`);
    const { data, info } = await sharp(filePath).raw().toBuffer({ resolveWithObject: true });
    if (info.width !== OUTPUT_SIZE || info.height !== OUTPUT_SIZE || info.channels !== 4) {
      throw new Error(
        `${shape.id}.webp: expected ${OUTPUT_SIZE}x${OUTPUT_SIZE} RGBA, got ${info.width}x${info.height}x${info.channels}`,
      );
    }
    let nonGrey = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset] !== data[offset + 1] || data[offset + 1] !== data[offset + 2]) nonGrey += 1;
    }
    const cornerAlphas = [
      data[3],
      data[(OUTPUT_SIZE - 1) * 4 + 3],
      data[(OUTPUT_SIZE - 1) * OUTPUT_SIZE * 4 + 3],
      data[(OUTPUT_SIZE * OUTPUT_SIZE - 1) * 4 + 3],
    ];
    if (nonGrey > 0) throw new Error(`${shape.id}.webp: ${nonGrey} non-greyscale pixels`);
    if (cornerAlphas.some((alpha) => alpha !== 0)) {
      throw new Error(`${shape.id}.webp: corner alpha ${cornerAlphas.join(",")}`);
    }
    report.push({ shape: shape.id, data, bytes: (await NodeFSP.stat(filePath)).size });
  }
  return report;
}

const browser = await chromium.launch({ executablePath: CHROME_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1400 } });
  page.setDefaultTimeout(120000);
  page.on("pageerror", (error) => console.error("PAGE ERROR", error.message));
  await page.setContent("<!doctype html><html><body></body></html>");

  await NodeFSP.mkdir(MASTERS_DIR, { recursive: true });
  if (REFRESH_MASTERS) {
    console.log("Refreshing greyscale masters from studio raws...");
    for (const shape of SHAPES) {
      const rawPath = NodePath.join(RAW_DIR, `${shape.id}.png`);
      const rawDataUrl = `data:image/png;base64,${(await NodeFSP.readFile(rawPath)).toString("base64")}`;
      const { pngDataUrl, info } = await page.evaluate(normalizeMaster, {
        shape,
        rawDataUrl,
        outputSize: OUTPUT_SIZE,
      });
      const pngBuffer = Buffer.from(pngDataUrl.slice("data:image/png;base64,".length), "base64");
      const webpBuffer = await sharp(pngBuffer).webp({ lossless: true, effort: 6 }).toBuffer();
      const masterPath = NodePath.join(MASTERS_DIR, `${shape.id}.webp`);
      await NodeFSP.writeFile(masterPath, webpBuffer);
      console.log(
        `master ${shape.id}: rawCore ${info.rawCore.w}x${info.rawCore.h} @ (${info.rawCore.x0},${info.rawCore.y0}) -> target ${info.target.w.toFixed(2)}x${info.target.h.toFixed(2)} @ (${info.target.x0.toFixed(2)},${info.target.y0.toFixed(2)}), scale ${info.scale.toFixed(4)}${info.shrunk ? " (shrunk for rim)" : ""}, p2 ${info.p2.toFixed(2)} p98 ${info.p98.toFixed(2)}, outCore ${info.outputCore.w}x${info.outputCore.h} @ (${info.outputCore.x0},${info.outputCore.y0}), borderAlpha ${info.borderMaxAlpha}, faint(1-9) ${info.faintAlphaCount}, luma p2/p50/p98 ${info.outputLuma.p2.toFixed(1)}/${info.outputLuma.p50.toFixed(1)}/${info.outputLuma.p98.toFixed(1)}, ${webpBuffer.length} bytes`,
      );
    }
  } else {
    console.log("Using committed greyscale masters from scripts/assets/mascot-plush-masters/");
  }

  const masterReport = await verifyMasters();
  const masterDataUrls = {};
  const masterAlphas = {};
  for (const entry of masterReport) {
    const filePath = NodePath.join(MASTERS_DIR, `${entry.shape}.webp`);
    const fileBytes = await NodeFSP.readFile(filePath);
    masterDataUrls[entry.shape] = `data:image/webp;base64,${fileBytes.toString("base64")}`;
    const alpha = new Uint8Array(OUTPUT_SIZE * OUTPUT_SIZE);
    for (let i = 0; i < alpha.length; i += 1) alpha[i] = entry.data[i * 4 + 3];
    masterAlphas[entry.shape] = alpha;
    console.log(
      `verified master ${entry.shape}.webp: 256x256 RGBA, R===G===B, corners alpha=0, ${entry.bytes} bytes`,
    );
  }

  await NodeFSP.mkdir(WEB_DIR, { recursive: true });
  await NodeFSP.mkdir(MOBILE_DIR, { recursive: true });

  const sizes = [];
  for (const glaze of GLAZES) {
    const ramp = buildTintRamp(glaze);
    console.log(
      `ramp ${glaze.id}: midPos=${glaze.midPos} L155=${rampHex(ramp, 155)} L180=${rampHex(ramp, 180)} L210=${rampHex(ramp, 210)} deep=${glaze.deep} mid=${glaze.mid} crown=${glaze.crown}`,
    );
    const glazeForPage = {
      id: glaze.id,
      deepRgb: hexToRgb(glaze.deep),
      socketAlpha: glaze.socketAlpha,
    };
    for (const shape of SHAPES) {
      const { dataUrl, meanLuma } = await page.evaluate(tintMaster, {
        masterDataUrl: masterDataUrls[shape.id],
        shape,
        glaze: glazeForPage,
        ramp,
        outputSize: OUTPUT_SIZE,
        quality: WEBP_QUALITY,
      });
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/webp;base64,")) {
        throw new Error(`Chrome did not return a WebP image for ${shape.id}-${glaze.id}`);
      }
      const bytes = Buffer.from(dataUrl.slice("data:image/webp;base64,".length), "base64");
      const fileName = `${shape.id}-${glaze.id}.webp`;
      await NodeFSP.writeFile(NodePath.join(WEB_DIR, fileName), bytes);
      await NodeFSP.writeFile(NodePath.join(MOBILE_DIR, fileName), bytes);
      sizes.push({
        fileName,
        bytes: bytes.length,
        dataUrl,
        shape: shape.id,
        glaze: glaze.id,
        meanLuma,
      });
      console.log(`${fileName} ${bytes.length} bytes (mean luma ${meanLuma.toFixed(1)})`);
    }
  }

  const totalBytes = sizes.reduce((sum, entry) => sum + entry.bytes, 0);
  const minBytes = Math.min(...sizes.map((entry) => entry.bytes));
  const maxBytes = Math.max(...sizes.map((entry) => entry.bytes));
  console.log(
    `Generated ${sizes.length} textures at ${OUTPUT_SIZE}x${OUTPUT_SIZE}: total ${totalBytes} bytes (${(totalBytes / 1024).toFixed(1)} KB), average ${(totalBytes / sizes.length).toFixed(1)} bytes, min ${minBytes}, max ${maxBytes}`,
  );

  let alphaMismatchTotal = 0;
  for (const entry of sizes) {
    const webBytes = await NodeFSP.readFile(NodePath.join(WEB_DIR, entry.fileName));
    const mobileBytes = await NodeFSP.readFile(NodePath.join(MOBILE_DIR, entry.fileName));
    if (!webBytes.equals(mobileBytes)) {
      throw new Error(`${entry.fileName}: web/mobile byte mismatch`);
    }
    const { data, info } = await sharp(webBytes).raw().toBuffer({ resolveWithObject: true });
    if (info.width !== OUTPUT_SIZE || info.height !== OUTPUT_SIZE || info.channels !== 4) {
      throw new Error(`${entry.fileName}: unexpected decoded shape ${JSON.stringify(info)}`);
    }
    const expectedAlpha = masterAlphas[entry.shape];
    let mismatches = 0;
    for (let i = 0; i < expectedAlpha.length; i += 1) {
      if (data[i * 4 + 3] !== expectedAlpha[i]) mismatches += 1;
    }
    alphaMismatchTotal += mismatches;
  }
  console.log(
    `Verified ${sizes.length} web/mobile byte-identical pairs and exact master alpha preservation (alpha mismatches: ${alphaMismatchTotal})`,
  );
  if (alphaMismatchTotal > 0) {
    throw new Error(`Alpha mismatch count ${alphaMismatchTotal}`);
  }

  await page.close();
  const assets = Object.fromEntries(sizes.map((entry) => [entry.fileName, entry.dataUrl]));
  const summary = { count: sizes.length, totalBytes };
  const reviewPath = await captureSheet(browser, buildReviewSheetHtml(assets, summary), {
    path: REVIEW_SHEET_PATH,
    viewport: { width: 1680, height: 1200 },
    deviceScaleFactor: 2,
    fullPage: true,
  });
  console.log(`Review sheet: ${reviewPath}`);
} finally {
  await browser.close();
}
