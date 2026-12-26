import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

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
const WEBP_QUALITY = 0.85;
const STRAND_COUNT = 80000;

const SHAPES = [
  {
    id: "cube",
    bodyPath:
      "M64 27 C85 26 101 31 106 43 C111 58 113 82 105 97 C100 108 85 113 64 113 C43 113 28 108 23 97 C15 82 17 58 22 43 C27 31 43 26 64 27 Z",
    eyeY: 76.5,
    eyeGap: 12.8,
    eyeW: 12.4,
  },
  {
    id: "dumpling",
    bodyPath:
      "M64 35 C47 35 35 46 31 61 C20 59 13 72 16 87 C20 103 40 113 64 113 C88 113 108 103 112 87 C115 72 108 59 97 61 C93 46 81 35 64 35 Z",
    eyeY: 76.5,
    eyeGap: 12.4,
    eyeW: 12.2,
  },
  {
    id: "cloud",
    bodyPath:
      "M64 113 C86 113 106 103 113 88 C121 74 114 56 98 52 C94 48 90 48 86 51 C81 35 72 26 61 26 C50 26 43 34 40 47 C32 52 20 56 15 72 C11 86 18 97 28 103 C38 110 50 113 64 113 Z",
    eyeY: 76,
    eyeGap: 12.5,
    eyeW: 12.2,
  },
  {
    id: "drop",
    bodyPath:
      "M64 25 C69 25 72 29 76 39 C80 48 86 53 93 59 C106 69 115 78 115 91 C115 105 94 114 64 114 C34 114 13 105 13 91 C13 78 22 69 35 59 C42 53 48 48 52 39 C56 29 59 25 64 25 Z",
    eyeY: 76.5,
    eyeGap: 12.3,
    eyeW: 12.2,
  },
  {
    id: "onigiri",
    bodyPath:
      "M64 27 C73 27 80 33 86 44 L108 83 C117 99 109 113 90 113 C78 114 50 114 38 113 C19 113 11 99 20 83 L42 44 C48 33 55 27 64 27 Z",
    eyeY: 76.5,
    eyeGap: 12.4,
    eyeW: 12.2,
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
  },
];

const GLAZES = [
  {
    id: "ivory",
    light: "#fffefb",
    mid: "#f5f1e8",
    shadow: "#d6ccba",
    eyeIsDark: true,
  },
  {
    id: "celadon",
    light: "#e0f8ee",
    mid: "#9fdcc3",
    shadow: "#6fb99e",
    eyeIsDark: true,
  },
  {
    id: "apricot",
    light: "#ffe4c8",
    mid: "#ffb074",
    shadow: "#de8a50",
    eyeIsDark: true,
  },
  {
    id: "sky",
    light: "#d6ecff",
    mid: "#7ec3ff",
    shadow: "#559ddd",
    eyeIsDark: true,
  },
  {
    id: "lavender",
    light: "#ebe4ff",
    mid: "#b9a8ff",
    shadow: "#8e7bd6",
    eyeIsDark: true,
  },
  {
    id: "peach",
    light: "#ffd8de",
    mid: "#ff8ea3",
    shadow: "#df6a80",
    eyeIsDark: true,
  },
  {
    id: "tangerine",
    light: "#ffc9a5",
    mid: "#ff793b",
    shadow: "#da571f",
    eyeIsDark: true,
  },
  {
    id: "obsidian",
    light: "#5f6880",
    mid: "#232732",
    shadow: "#11131a",
    eyeIsDark: false,
  },
];

function renderOne({ shape, glaze, shapeIndex, glazeIndex, strandCount, quality, outputSize }) {
  const clampChannel = (value) => Math.max(0, Math.min(255, Math.round(value)));
  const hexToRgb = (hex) => {
    const clean = hex.replace("#", "");
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };
  const mix = (left, right, amount) => [
    clampChannel(left[0] + (right[0] - left[0]) * amount),
    clampChannel(left[1] + (right[1] - left[1]) * amount),
    clampChannel(left[2] + (right[2] - left[2]) * amount),
  ];
  const rgba = (color, alpha) =>
    `rgba(${clampChannel(color[0])},${clampChannel(color[1])},${clampChannel(color[2])},${alpha})`;

  const light = hexToRgb(glaze.light);
  const mid = hexToRgb(glaze.mid);
  const shadow = hexToRgb(glaze.shadow);
  const isObsidian = !glaze.eyeIsDark;
  const deepBrown = [72, 24, 7];
  const honey = glaze.id === "apricot" || glaze.id === "tangerine";
  const highlight = isObsidian
    ? mix(light, [190, 200, 225], 0.35)
    : honey
      ? mix(mix(light, mid, 0.2), [255, 214, 108], 0.62)
      : mix(light, [255, 255, 255], 0.32);
  const midWarm = isObsidian
    ? mix(mid, [70, 78, 98], 0.15)
    : honey
      ? mix(mid, [249, 152, 44], 0.22)
      : mid;
  const shadowWarm = isObsidian
    ? mix(shadow, [12, 14, 22], 0.4)
    : honey
      ? mix(shadow, deepBrown, 0.45)
      : mix(shadow, mid, 0.08);
  const deep = isObsidian
    ? [8, 9, 14]
    : honey
      ? mix(shadow, [60, 20, 5], 0.72)
      : mix(shadow, [24, 30, 42], 0.24);
  const socket = isObsidian ? [0, 0, 0] : mix(shadowWarm, deep, 0.32);
  const specular = isObsidian ? [215, 224, 244] : honey ? [255, 238, 178] : [255, 255, 255];

  const canvas = document.createElement("canvas");
  canvas.width = outputSize;
  canvas.height = outputSize;
  const ctx = canvas.getContext("2d");
  ctx.scale(outputSize / 128, outputSize / 128);

  const silhouette = new Path2D(shape.bodyPath);
  for (const earPath of shape.earPaths ?? []) silhouette.addPath(new Path2D(earPath));

  const hitCanvas = document.createElement("canvas");
  hitCanvas.width = 128;
  hitCanvas.height = 128;
  const hitCtx = hitCanvas.getContext("2d");

  let seed = 5631 + shapeIndex * 7919 + glazeIndex * 104729;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  ctx.save();
  ctx.clip(silhouette, "nonzero");

  const base = ctx.createRadialGradient(43, 29, 2, 52, 50, 88);
  base.addColorStop(0, rgba(highlight, 1));
  base.addColorStop(0.34, rgba(midWarm, 1));
  base.addColorStop(0.74, rgba(shadowWarm, 1));
  base.addColorStop(0.93, rgba(deep, 1));
  base.addColorStop(1, rgba(deep, 1));
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 128, 128);

  const topSheen = ctx.createRadialGradient(41, 31, 1, 46, 38, 46);
  topSheen.addColorStop(0, rgba(specular, isObsidian ? 0.16 : 0.14));
  topSheen.addColorStop(0.55, rgba(highlight, isObsidian ? 0.05 : 0.05));
  topSheen.addColorStop(1, rgba(highlight, 0));
  ctx.fillStyle = topSheen;
  ctx.fillRect(0, 0, 128, 128);

  const lowerShade = ctx.createLinearGradient(0, 60, 0, 116);
  lowerShade.addColorStop(0, rgba(deep, 0));
  lowerShade.addColorStop(0.66, rgba(deep, 0.12));
  lowerShade.addColorStop(1, rgba(deep, 0.3));
  ctx.fillStyle = lowerShade;
  ctx.fillRect(0, 60, 128, 56);

  const edgeShade = ctx.createRadialGradient(51, 45, 28, 52, 48, 86);
  edgeShade.addColorStop(0, rgba(deep, 0));
  edgeShade.addColorStop(0.72, rgba(deep, 0.04));
  edgeShade.addColorStop(1, rgba(deep, 0.24));
  ctx.fillStyle = edgeShade;
  ctx.fillRect(0, 0, 128, 128);

  ctx.restore();

  // Draw directional strands unclipped so perimeter tufts form a soft fuzzy plush rim.
  ctx.lineCap = "round";
  const furColor = (value, jitter) => {
    const t = Math.max(-1, Math.min(1.15, value));
    let color;
    if (t <= -0.35) {
      color = mix(shadowWarm, deep, Math.min(1, (-t - 0.35) / 0.65));
    } else if (t <= 0.25) {
      color = mix(shadowWarm, midWarm, (t + 0.35) / 0.6);
    } else {
      color = mix(midWarm, highlight, Math.min(1, (t - 0.25) / 0.75));
      if (t > 0.75) color = mix(color, specular, (t - 0.75) * (isObsidian ? 0.35 : 0.55));
    }
    return [
      clampChannel(color[0] + jitter),
      clampChannel(color[1] + jitter),
      clampChannel(color[2] + jitter),
    ];
  };

  let placed = 0;
  let attempts = 0;
  const maxAttempts = strandCount * 6;
  while (placed < strandCount && attempts < maxAttempts) {
    attempts += 1;
    const x = 8 + random() * 112;
    const y = 18 + random() * 100;
    if (!hitCtx.isPointInPath(silhouette, x, y)) continue;
    placed += 1;

    const nx = (x - 64) / 58;
    const ny = (y - 70) / 52;
    const radius = Math.min(1, Math.sqrt(nx * nx + ny * ny));
    const z = Math.sqrt(Math.max(0, 1 - radius * radius));
    const lightValue = 0.52 * z - 0.36 * nx - 0.72 * ny;
    const flow =
      0.48 * Math.sin(0.44 * x + 0.21 * y) +
      0.34 * Math.cos(0.5 * y - 0.22 * x) +
      0.17 * Math.sin(1.3 * y + 0.6 * x);
    const radialAngle = Math.atan2(y - (shape.eyeY - 38), x - 64);
    const nearEdge = !hitCtx.isPointInPath(
      silhouette,
      x + Math.cos(radialAngle) * 3.4,
      y + Math.sin(radialAngle) * 3.4,
    );
    const theta = nearEdge
      ? radialAngle + (0.5 - random()) * 1.1
      : radialAngle + flow + (0.5 - random()) * 1.8;
    const length =
      (nearEdge ? 1.5 + 1.9 * random() : 0.82 + 2.85 * random()) * (0.55 + 0.54 * radius);
    const curve = (random() - 0.5) * 2.4;
    const white =
      (random() - 0.51) * 0.76 +
      0.14 * flow +
      0.024 * Math.sin(4 * radialAngle) +
      0.25 * (radius > 0.965 ? 1 : 0);
    const value = lightValue + white;

    for (let layer = 0; layer < 3; layer += 1) {
      const branch = theta + (random() - 0.5) * 0.32;
      const xx = x + random() * 0.44;
      const yy = y + random() * 0.44;
      const dl = length * (0.75 + 0.4 * random());
      const dx = dl * Math.cos(branch);
      const dy = dl * Math.sin(branch);
      const jitter = (random() - 0.5) * 18 + layer * 10;
      const color = furColor(value, jitter);
      ctx.strokeStyle = rgba(color, layer === 0 ? 0.48 : 0.66);
      ctx.lineWidth = layer === 0 ? 0.38 : 0.105 + 0.08 * random();
      ctx.beginPath();
      ctx.moveTo(xx, yy);
      ctx.quadraticCurveTo(
        xx + 0.55 * dx - curve * dy * 0.36,
        yy + 0.55 * dy + curve * dx * 0.36,
        xx + dx,
        yy + dy,
      );
      ctx.stroke();
    }

    if (placed % 5 === 0) {
      const branch = theta + (random() - 0.5) * 0.48;
      const xx = x + (random() - 0.5) * 0.6;
      const yy = y + (random() - 0.5) * 0.6;
      const dl = length * (1.35 + 0.45 * random());
      const dx = dl * Math.cos(branch);
      const dy = dl * Math.sin(branch);
      const tuftCurve = (random() - 0.5) * 3.2;
      const color = furColor(
        value + (random() - 0.5) * 0.55,
        (random() - 0.5) * 34 + (random() > 0.5 ? 14 : -14),
      );
      ctx.strokeStyle = rgba(color, 0.58);
      ctx.lineWidth = 0.125 + 0.065 * random();
      ctx.beginPath();
      ctx.moveTo(xx, yy);
      ctx.quadraticCurveTo(
        xx + 0.52 * dx - tuftCurve * dy * 0.42,
        yy + 0.52 * dy + tuftCurve * dx * 0.42,
        xx + dx,
        yy + dy,
      );
      ctx.stroke();
    }
  }

  for (const side of [-1, 1]) {
    const ex = 64 + side * shape.eyeGap;
    const ey = shape.eyeY + 0.8;
    const radius = shape.eyeW * 0.68;
    const socketGradient = ctx.createRadialGradient(ex, ey, 1.0, ex, ey, radius);
    socketGradient.addColorStop(0, rgba(socket, isObsidian ? 0.34 : 0.22));
    socketGradient.addColorStop(0.55, rgba(socket, isObsidian ? 0.14 : 0.09));
    socketGradient.addColorStop(1, rgba(socket, 0));
    ctx.fillStyle = socketGradient;
    ctx.fillRect(ex - radius, ey - radius, radius * 2, radius * 2);
  }

  return canvas.toDataURL("image/webp", quality);
}

const webDir = NodePath.join(repoRoot, "apps/web/src/assets/mascot-plush");
const mobileDir = NodePath.join(repoRoot, "apps/mobile/assets/mascot-plush");
await NodeFSP.mkdir(webDir, { recursive: true });
await NodeFSP.mkdir(mobileDir, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME_PATH });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(120000);
  page.on("pageerror", (error) => console.error("PAGE ERROR", error.message));
  await page.setContent("<!doctype html><html><body></body></html>");

  const sizes = [];
  for (const [shapeIndex, shape] of SHAPES.entries()) {
    for (const [glazeIndex, glaze] of GLAZES.entries()) {
      const dataUrl = await page.evaluate(renderOne, {
        shape,
        glaze,
        shapeIndex,
        glazeIndex,
        strandCount: STRAND_COUNT,
        quality: WEBP_QUALITY,
        outputSize: OUTPUT_SIZE,
      });
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/webp;base64,")) {
        throw new Error(`Chrome did not return a WebP image for ${shape.id}-${glaze.id}`);
      }
      const bytes = Buffer.from(dataUrl.slice("data:image/webp;base64,".length), "base64");
      const fileName = `${shape.id}-${glaze.id}.webp`;
      await NodeFSP.writeFile(NodePath.join(webDir, fileName), bytes);
      await NodeFSP.writeFile(NodePath.join(mobileDir, fileName), bytes);
      sizes.push({ fileName, bytes: bytes.length });
      console.log(`${fileName} ${bytes.length} bytes`);
    }
  }

  const totalBytes = sizes.reduce((sum, entry) => sum + entry.bytes, 0);
  const minBytes = Math.min(...sizes.map((entry) => entry.bytes));
  const maxBytes = Math.max(...sizes.map((entry) => entry.bytes));
  console.log(
    `Generated ${sizes.length} textures at ${OUTPUT_SIZE}x${OUTPUT_SIZE}: total ${(totalBytes / 1024).toFixed(1)} KB, average ${(totalBytes / sizes.length).toFixed(1)} bytes, min ${minBytes}, max ${maxBytes}`,
  );
} finally {
  await browser.close();
}
