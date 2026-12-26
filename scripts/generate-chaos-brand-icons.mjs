#!/usr/bin/env node
// Generates every production Chaos 03 "Star-C" brand icon from one winning vector contour.
// Run with Node 26: node scripts/generate-chaos-brand-icons.mjs

import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const PALETTE = {
  ground: "#132f34",
  glazeHighlight: "#eefff2",
  glazeLight: "#97ecd6",
  glazeMid: "#44b7ad",
  glazeRim: "#8bd7c2",
  eye: "#17162a",
  spark: "#ffda63",
  white: "#ffffff",
  smallFill: "#8be6d1",
};

// Winning Variant B contour: near-circular dome (R 39.5), circular bay (r 15) and two
// filleted lips (upper 4.8, lower 4.2) so the upper lobe is plumper and the lower lobe shorter.
const BODY_PATH =
  "M86.545 35.509A39.5 39.5 0 1 0 83.244 71.832A4.2 4.2 0 0 0 77.586 65.941A15 15 0 1 1 79.169 41.129A4.8 4.8 0 0 0 86.545 35.509Z";
const STAR_PATH = "M0-10C1.6-3 2.4-2 9.5 0C2.4 2 1.6 3 0 10C-1.6 3-2.4 2-9.5 0C-2.4-2-1.6-3 0-10Z";
const SMALL_STAR_PATH = "M0-10.5C2-4 3-3 10 0C3 3 2 4 0 10.5C-2 4-3 3-10 0C-3-3-2-4 0-10.5Z";
const HIGHLIGHT_PATH = "M25 36Q30 27 43 25";

const WINDOWS_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

function fullMascotMarkup(gradientId = "glaze") {
  return `<defs>
    <radialGradient id="${gradientId}" cx=".35" cy=".22" r=".82">
      <stop stop-color="${PALETTE.glazeHighlight}"/>
      <stop offset=".52" stop-color="${PALETTE.glazeLight}"/>
      <stop offset=".91" stop-color="${PALETTE.glazeMid}"/>
      <stop offset="1" stop-color="${PALETTE.glazeRim}"/>
    </radialGradient>
  </defs>
  <path d="${BODY_PATH}" fill="url(#${gradientId})"/>
  <path d="${HIGHLIGHT_PATH}" stroke="${PALETTE.white}" stroke-width="4.5" stroke-linecap="round" fill="none" opacity=".49"/>
  <g transform="translate(36 52)">
    <g transform="translate(-6.3 0)">
      <rect x="-4" y="-6.5" width="8" height="13" rx="4" fill="${PALETTE.eye}"/>
      <ellipse cx="-1.15" cy="-3.5" rx="1.28" ry="1.36" fill="${PALETTE.white}" opacity=".83"/>
    </g>
    <g transform="translate(6.3 0)">
      <rect x="-4" y="-6.5" width="8" height="13" rx="4" fill="${PALETTE.eye}"/>
      <ellipse cx="-1.15" cy="-3.5" rx="1.28" ry="1.36" fill="${PALETTE.white}" opacity=".83"/>
    </g>
  </g>
  <g transform="translate(66.5 52.5) scale(.76)" fill="${PALETTE.spark}">
    <path d="${STAR_PATH}"/>
  </g>`;
}

// Optically simplified <=32px master: same contour, flat celadon, bolder eye separation,
// fuller 4-point spark and no sub-pixel highlight or catchlights.
function smallMascotMarkup() {
  return `<path d="${BODY_PATH}" fill="${PALETTE.smallFill}"/>
  <g transform="translate(35.5 52)" fill="${PALETTE.eye}">
    <rect x="-13.4" y="-7.5" width="10" height="15" rx="5"/>
    <rect x="3.4" y="-7.5" width="10" height="15" rx="5"/>
  </g>
  <g transform="translate(66.5 52.5) scale(.84)" fill="${PALETTE.spark}">
    <path d="${SMALL_STAR_PATH}"/>
  </g>`;
}

function roundedRectSubpath(cx, cy, width, height, radius) {
  const left = cx - width / 2;
  const right = cx + width / 2;
  const top = cy - height / 2;
  const bottom = cy + height / 2;
  return [
    `M${left + radius} ${top}`,
    `H${right - radius}`,
    `A${radius} ${radius} 0 0 1 ${right} ${top + radius}`,
    `V${bottom - radius}`,
    `A${radius} ${radius} 0 0 1 ${right - radius} ${bottom}`,
    `H${left + radius}`,
    `A${radius} ${radius} 0 0 1 ${left} ${bottom - radius}`,
    `V${top + radius}`,
    `A${radius} ${radius} 0 0 1 ${left + radius} ${top}`,
    "Z",
  ].join("");
}

function monochromeMascotMarkup() {
  const eyeHoles = [
    roundedRectSubpath(36 - 6.3, 52, 8, 13, 4),
    roundedRectSubpath(36 + 6.3, 52, 8, 13, 4),
  ].join(" ");
  return `<path d="${BODY_PATH} ${eyeHoles}" fill="${PALETTE.white}" fill-rule="evenodd"/>
  <g transform="translate(66.5 52.5) scale(.76)" fill="${PALETTE.white}">
    <path d="${STAR_PATH}"/>
  </g>`;
}

function squareSvg(mode = "full") {
  const mascot = mode === "small" ? smallMascotMarkup() : fullMascotMarkup();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${PALETTE.ground}"/>${mascot}</svg>`;
}

function roundedSquareSvg(mode = "full") {
  const mascot = mode === "small" ? smallMascotMarkup() : fullMascotMarkup();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="23" fill="${PALETTE.ground}"/>${mascot}</svg>`;
}

// Linux / Windows transparent padded squircle tile (no shadow; the desktop adds its own).
function paddedTileSvg(mode = "full") {
  const mascot = mode === "small" ? smallMascotMarkup() : fullMascotMarkup();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="4.5" y="4.5" width="91" height="91" rx="21" fill="${PALETTE.ground}"/><g transform="translate(50 50) scale(.92) translate(-50 -50.5)">${mascot}</g></svg>`;
}

// Android adaptive foreground: transparent 1024 canvas, mascot inside the central ~61% safe zone.
function androidForegroundSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="translate(50 50) scale(.77) translate(-50 -50.5)">${fullMascotMarkup()}</g></svg>`;
}

function androidMonochromeSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="translate(50 50) scale(.77) translate(-50 -50.5)">${monochromeMascotMarkup()}</g></svg>`;
}

function androidNotificationSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="translate(50 50) scale(1) translate(-50 -50.5)">${monochromeMascotMarkup()}</g></svg>`;
}

function iconComposerForegroundSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><g transform="scale(1.28)">${fullMascotMarkup()}</g></svg>`;
}

function logoSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 100 100"><rect width="100" height="100" rx="23" fill="${PALETTE.ground}"/>${fullMascotMarkup()}</svg>`;
}

function iconComposerJson() {
  return `${JSON.stringify(
    {
      fill: {
        solid: "srgb:0.07451,0.18431,0.20392,1.00000",
      },
      groups: [
        {
          layers: [
            {
              "image-name": "mascot.svg",
              name: "Mascot",
              position: {
                scale: 8,
                "translation-in-points": [0, 0],
              },
            },
          ],
          shadow: {
            kind: "neutral",
            opacity: 0.5,
          },
          translucency: {
            enabled: true,
            value: 0.5,
          },
        },
      ],
      "supported-platforms": {
        circles: ["watchOS"],
        squares: "shared",
      },
    },
    null,
    2,
  )}\n`;
}

function readPngSize(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(signature)) {
    throw new Error("Rendered file is not a PNG.");
  }
  if (buffer.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Rendered PNG is missing its IHDR chunk.");
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function encodePngIco(images) {
  if (images.length === 0) throw new Error("An ICO file requires at least one PNG frame.");
  const seen = new Set();
  for (const image of images) {
    if (!Number.isInteger(image.size) || image.size < 1 || image.size > 256) {
      throw new Error(`Invalid ICO frame size: ${image.size}`);
    }
    if (seen.has(image.size)) throw new Error(`Duplicate ICO frame size: ${image.size}`);
    seen.add(image.size);
    const { width, height } = readPngSize(image.contents);
    if (width !== image.size || height !== image.size) {
      throw new Error(`ICO frame ${image.size}px contains a ${width}x${height} PNG.`);
    }
  }
  const headerSize = 6;
  const entrySize = 16;
  const header = Buffer.alloc(headerSize + entrySize * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const entry = headerSize + index * entrySize;
    const encodedSize = image.size === 256 ? 0 : image.size;
    header.writeUInt8(encodedSize, entry);
    header.writeUInt8(encodedSize, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.contents.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.contents.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.contents)]);
}

function resolvePlaywright() {
  const require = NodeModule.createRequire(import.meta.url);
  const pnpmDir = NodePath.join(REPO_ROOT, "node_modules", ".pnpm");
  const candidates = [];
  if (NodeFS.existsSync(pnpmDir)) {
    for (const entry of NodeFS.readdirSync(pnpmDir)) {
      if (entry.startsWith("playwright@")) {
        candidates.push(NodePath.join(pnpmDir, entry, "node_modules", "playwright"));
      }
    }
  }
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // Try the next installed copy.
    }
  }
  throw new Error("Could not resolve Playwright from node_modules/.pnpm. Run pnpm install first.");
}

function writeOutput(relativePath, contents) {
  const absolutePath = NodePath.join(REPO_ROOT, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(absolutePath), { recursive: true });
  NodeFS.writeFileSync(absolutePath, contents);
  console.log(`wrote ${relativePath} (${contents.length} bytes)`);
}

async function main() {
  if (!NodeFS.existsSync(CHROME_PATH)) {
    throw new Error(`Google Chrome was not found at ${CHROME_PATH}.`);
  }
  const { chromium } = resolvePlaywright();
  const browser = await chromium.launch({ executablePath: CHROME_PATH });
  try {
    const page = await browser.newPage({
      viewport: { width: 1024, height: 1024 },
      deviceScaleFactor: 1,
    });
    const renderPng = async (svg, size, { transparent }) => {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(
        `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
      );
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
          ),
      );
      const buffer = await page.screenshot({ type: "png", omitBackground: transparent });
      const dimensions = readPngSize(buffer);
      if (dimensions.width !== size || dimensions.height !== size) {
        throw new Error(
          `Expected ${size}x${size} PNG, got ${dimensions.width}x${dimensions.height}.`,
        );
      }
      return buffer;
    };

    const fullBleed1024 = await renderPng(squareSvg("full"), 1024, { transparent: false });
    writeOutput("assets/prod/black-macos-1024.png", fullBleed1024);
    writeOutput("assets/prod/black-ios-1024.png", fullBleed1024);
    writeOutput(
      "assets/prod/black-universal-1024.png",
      await renderPng(paddedTileSvg("full"), 1024, { transparent: true }),
    );

    const windowsFrames = [];
    for (const size of WINDOWS_ICO_SIZES) {
      const mode = size <= 32 ? "small" : "full";
      windowsFrames.push({
        size,
        contents: await renderPng(paddedTileSvg(mode), size, { transparent: true }),
      });
    }
    writeOutput("assets/prod/t3-black-windows.ico", encodePngIco(windowsFrames));

    const faviconFrames = [];
    for (const size of WINDOWS_ICO_SIZES) {
      const mode = size <= 32 ? "small" : "full";
      faviconFrames.push({
        size,
        contents: await renderPng(roundedSquareSvg(mode), size, { transparent: true }),
      });
    }
    const faviconIco = encodePngIco(faviconFrames);
    const favicon16 = await renderPng(roundedSquareSvg("small"), 16, { transparent: true });
    const favicon32 = await renderPng(roundedSquareSvg("small"), 32, { transparent: true });
    const appleTouch180 = await renderPng(squareSvg("full"), 180, { transparent: false });
    const webIcon192 = await renderPng(squareSvg("full"), 192, { transparent: false });
    const webIcon512 = await renderPng(squareSvg("full"), 512, { transparent: false });

    writeOutput("assets/prod/t3-black-web-favicon-16x16.png", favicon16);
    writeOutput("assets/prod/t3-black-web-favicon-32x32.png", favicon32);
    writeOutput("assets/prod/t3-black-web-favicon.ico", faviconIco);
    writeOutput("assets/prod/t3-black-web-apple-touch-180.png", appleTouch180);
    writeOutput("assets/prod/t3-black-web-icon-192x192.png", webIcon192);
    writeOutput("assets/prod/t3-black-web-icon-512x512.png", webIcon512);

    writeOutput("apps/web/public/favicon.ico", faviconIco);
    writeOutput("apps/web/public/favicon-16x16.png", favicon16);
    writeOutput("apps/web/public/favicon-32x32.png", favicon32);
    writeOutput("apps/web/public/apple-touch-icon.png", appleTouch180);
    writeOutput("apps/web/public/icon-192x192.png", webIcon192);
    writeOutput("apps/web/public/icon-512x512.png", webIcon512);

    writeOutput(
      "apps/mobile/assets/chaos-android-foreground.png",
      await renderPng(androidForegroundSvg(), 1024, { transparent: true }),
    );
    writeOutput(
      "apps/mobile/assets/chaos-android-monochrome.png",
      await renderPng(androidMonochromeSvg(), 1024, { transparent: true }),
    );
    writeOutput(
      "apps/mobile/assets/chaos-android-notification.png",
      await renderPng(androidNotificationSvg(), 96, { transparent: true }),
    );

    writeOutput("assets/prod/app-icon.icon/icon.json", Buffer.from(iconComposerJson(), "utf8"));
    writeOutput(
      "assets/prod/app-icon.icon/Assets/mascot.svg",
      Buffer.from(iconComposerForegroundSvg(), "utf8"),
    );
    NodeFS.rmSync(NodePath.join(REPO_ROOT, "assets/prod/app-icon.icon/Assets/text.svg"), {
      force: true,
    });
    writeOutput("assets/prod/logo.svg", Buffer.from(logoSvg(), "utf8"));
  } finally {
    await browser.close();
  }
}

await main();
