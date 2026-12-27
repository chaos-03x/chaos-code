#!/usr/bin/env node
// Generates every Chaos 03 "Star-C" brand icon from one winning vector contour.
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

const BRANDS = {
  prod: {
    ground: PALETTE.ground,
    fillSolid: "srgb:0.07451,0.18431,0.20392,1.00000",
    accent: null,
  },
  dev: {
    ground: "#122742",
    fillSolid: "srgb:0.07059,0.15294,0.25882,1.00000",
    accent: devBlueprintAccentMarkup,
  },
  nightly: {
    ground: "#1b1838",
    fillSolid: "srgb:0.10588,0.09412,0.21961,1.00000",
    accent: nightlyAccentMarkup,
  },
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
  const n = (value) => Number(value.toFixed(3));
  return [
    `M${n(left + radius)} ${n(top)}`,
    `H${n(right - radius)}`,
    `A${radius} ${radius} 0 0 1 ${n(right)} ${n(top + radius)}`,
    `V${n(bottom - radius)}`,
    `A${radius} ${radius} 0 0 1 ${n(right - radius)} ${n(bottom)}`,
    `H${n(left + radius)}`,
    `A${radius} ${radius} 0 0 1 ${n(left)} ${n(bottom - radius)}`,
    `V${n(top + radius)}`,
    `A${radius} ${radius} 0 0 1 ${n(left + radius)} ${n(top)}`,
    "Z",
  ].join("");
}

function eyeHolePaths() {
  return [
    roundedRectSubpath(36 - 6.3, 52, 8, 13, 4),
    roundedRectSubpath(36 + 6.3, 52, 8, 13, 4),
  ].join(" ");
}

function monochromeMascotMarkup(fill = PALETTE.white) {
  return `<path d="${BODY_PATH} ${eyeHolePaths()}" fill="${fill}" fill-rule="evenodd"/>
  <g transform="translate(66.5 52.5) scale(.76)" fill="${fill}">
    <path d="${STAR_PATH}"/>
  </g>`;
}

// Subtle blueprint grid on the dev teal/indigo ground.
function devBlueprintDefs() {
  return `<defs>
    <pattern id="chaosBlueprintMinor" width="5" height="5" patternUnits="userSpaceOnUse">
      <path d="M5 0H0V5" fill="none" stroke="#9bd8ff" stroke-width=".3" opacity=".17"/>
    </pattern>
    <pattern id="chaosBlueprintMajor" width="25" height="25" patternUnits="userSpaceOnUse">
      <rect width="25" height="25" fill="url(#chaosBlueprintMinor)"/>
      <path d="M25 0H0V25" fill="none" stroke="#c3eaff" stroke-width=".55" opacity=".28"/>
    </pattern>
  </defs>`;
}

function devBlueprintAccentMarkup(rect = shapeRect("square")) {
  return `${devBlueprintDefs()}<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}"${rect.rxAttr} fill="url(#chaosBlueprintMajor)"/>`;
}

// Subtle crescent and starfield on the nightly twilight ground.
function nightlyAccentMarkup(rect = shapeRect("square")) {
  return `<defs>
    <clipPath id="chaosNightlyClip">
      <rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}"${rect.rxAttr}/>
    </clipPath>
  </defs>
  <g clip-path="url(#chaosNightlyClip)">
    <g opacity=".22">
      <circle cx="78" cy="22" r="13" fill="#c7c3ff"/>
      <circle cx="83" cy="18" r="9" fill="${BRANDS.nightly.ground}"/>
    </g>
    <g fill="#e2e4ff">
      <circle cx="22" cy="22" r=".9" opacity=".52"/>
      <circle cx="86" cy="66" r=".7" opacity=".42"/>
      <circle cx="24" cy="76" r=".6" opacity=".36"/>
      <circle cx="38" cy="13" r=".45" opacity=".32"/>
    </g>
    <g stroke="#e2e4ff" stroke-width=".5" stroke-linecap="round" opacity=".42">
      <path d="M28 64V67M26.5 65.5H29.5"/>
      <path d="M74 78V80.6M72.7 79.3H75.3"/>
    </g>
  </g>`;
}

function shapeRect(shape) {
  if (shape === "padded") {
    return { x: 4.5, y: 4.5, width: 91, height: 91, radius: 21, rxAttr: ' rx="21"' };
  }
  if (shape === "rounded") {
    return { x: 0, y: 0, width: 100, height: 100, radius: 23, rxAttr: ' rx="23"' };
  }
  return { x: 0, y: 0, width: 100, height: 100, radius: 0, rxAttr: "" };
}

function brandBackgroundMarkup(brand, shape, mode) {
  const config = BRANDS[brand];
  const rect = shapeRect(shape);
  const ground = `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}"${rect.rxAttr} fill="${config.ground}"/>`;
  if (mode === "small" || config.accent === null) return ground;
  if (brand === "dev") return `${ground}${devBlueprintAccentMarkup(rect)}`;
  return `${ground}${nightlyAccentMarkup(rect)}`;
}

function brandMascotMarkup(mode) {
  return mode === "small" ? smallMascotMarkup() : fullMascotMarkup();
}

function brandSvg(brand, shape, mode = "full") {
  const background = brandBackgroundMarkup(brand, shape, mode);
  const mascot = brandMascotMarkup(mode);
  if (shape === "padded") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${background}<g transform="translate(50 50) scale(.92) translate(-50 -50.5)">${mascot}</g></svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${background}${mascot}</svg>`;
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

function iconComposerForegroundSvg(brand = "prod") {
  const accent =
    brand === "dev" ? devBlueprintAccentMarkup() : brand === "nightly" ? nightlyAccentMarkup() : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><g transform="scale(1.28)">${accent}${fullMascotMarkup()}</g></svg>`;
}

function logoSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 100 100"><rect width="100" height="100" rx="23" fill="${PALETTE.ground}"/>${fullMascotMarkup()}</svg>`;
}

function iconComposerJson(fillSolid) {
  return `{
  "fill": {
    "solid": "${fillSolid}"
  },
  "groups": [
    {
      "layers": [
        {
          "image-name": "mascot.svg",
          "name": "Mascot",
          "position": {
            "scale": 8,
            "translation-in-points": [0, 0]
          }
        }
      ],
      "shadow": {
        "kind": "neutral",
        "opacity": 0.5
      },
      "translucency": {
        "enabled": true,
        "value": 0.5
      }
    }
  ],
  "supported-platforms": {
    "circles": ["watchOS"],
    "squares": "shared"
  }
}
`;
}

function splashSvg({ ground, emblemFill }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1140"><rect width="1920" height="1140" fill="${ground}"/><g transform="translate(960 504) scale(4) translate(-50 -50)">${monochromeMascotMarkup(emblemFill)}</g></svg>`;
}

function welcomeMotionMarkSvg(fill) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 324"><g transform="translate(210 162) scale(3) translate(-50 -50)">${monochromeMascotMarkup(fill)}</g></svg>`;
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
    const renderPng = async (svg, width, height, { transparent }) => {
      await page.setViewportSize({ width, height });
      await page.setContent(
        `<style>html,body{margin:0;background:transparent}svg{display:block;width:${width}px;height:${height}px}</style>${svg}`,
      );
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
          ),
      );
      const buffer = await page.screenshot({ type: "png", omitBackground: transparent });
      const dimensions = readPngSize(buffer);
      if (dimensions.width !== width || dimensions.height !== height) {
        throw new Error(
          `Expected ${width}x${height} PNG, got ${dimensions.width}x${dimensions.height}.`,
        );
      }
      return buffer;
    };
    const renderSquarePng = (svg, size, options) => renderPng(svg, size, size, options);

    const writeBrandVariant = async (brand, output) => {
      const config = BRANDS[brand];
      const fullBleed1024 = await renderSquarePng(brandSvg(brand, "square", "full"), 1024, {
        transparent: false,
      });
      writeOutput(output.macos1024, fullBleed1024);
      writeOutput(output.ios1024, fullBleed1024);
      writeOutput(
        output.universal1024,
        await renderSquarePng(brandSvg(brand, "padded", "full"), 1024, { transparent: true }),
      );

      const windowsFrames = [];
      for (const size of WINDOWS_ICO_SIZES) {
        const mode = size <= 32 ? "small" : "full";
        windowsFrames.push({
          size,
          contents: await renderSquarePng(brandSvg(brand, "padded", mode), size, {
            transparent: true,
          }),
        });
      }
      writeOutput(output.windowsIco, encodePngIco(windowsFrames));

      const faviconFrames = [];
      for (const size of WINDOWS_ICO_SIZES) {
        const mode = size <= 32 ? "small" : "full";
        faviconFrames.push({
          size,
          contents: await renderSquarePng(brandSvg(brand, "rounded", mode), size, {
            transparent: true,
          }),
        });
      }
      const faviconIco = encodePngIco(faviconFrames);
      const favicon16 = await renderSquarePng(brandSvg(brand, "rounded", "small"), 16, {
        transparent: true,
      });
      const favicon32 = await renderSquarePng(brandSvg(brand, "rounded", "small"), 32, {
        transparent: true,
      });
      const appleTouch180 = await renderSquarePng(brandSvg(brand, "square", "full"), 180, {
        transparent: false,
      });
      const webIcon192 = await renderSquarePng(brandSvg(brand, "square", "full"), 192, {
        transparent: false,
      });
      const webIcon512 = await renderSquarePng(brandSvg(brand, "square", "full"), 512, {
        transparent: false,
      });

      writeOutput(output.webFavicon16, favicon16);
      writeOutput(output.webFavicon32, favicon32);
      writeOutput(output.webFaviconIco, faviconIco);
      writeOutput(output.webAppleTouch180, appleTouch180);
      writeOutput(output.webIcon192, webIcon192);
      writeOutput(output.webIcon512, webIcon512);

      writeOutput(output.iconJson, Buffer.from(iconComposerJson(config.fillSolid), "utf8"));
      writeOutput(output.iconMascotSvg, Buffer.from(iconComposerForegroundSvg(brand), "utf8"));
      NodeFS.rmSync(NodePath.join(REPO_ROOT, output.iconTextSvg), { force: true });
      for (const relativePath of output.removeAssets ?? []) {
        NodeFS.rmSync(NodePath.join(REPO_ROOT, relativePath), { force: true });
      }
    };

    await writeBrandVariant("prod", {
      macos1024: "assets/prod/black-macos-1024.png",
      ios1024: "assets/prod/black-ios-1024.png",
      universal1024: "assets/prod/black-universal-1024.png",
      windowsIco: "assets/prod/t3-black-windows.ico",
      webFavicon16: "assets/prod/t3-black-web-favicon-16x16.png",
      webFavicon32: "assets/prod/t3-black-web-favicon-32x32.png",
      webFaviconIco: "assets/prod/t3-black-web-favicon.ico",
      webAppleTouch180: "assets/prod/t3-black-web-apple-touch-180.png",
      webIcon192: "assets/prod/t3-black-web-icon-192x192.png",
      webIcon512: "assets/prod/t3-black-web-icon-512x512.png",
      iconJson: "assets/prod/app-icon.icon/icon.json",
      iconMascotSvg: "assets/prod/app-icon.icon/Assets/mascot.svg",
      iconTextSvg: "assets/prod/app-icon.icon/Assets/text.svg",
    });

    const favicon16 = NodeFS.readFileSync(
      NodePath.join(REPO_ROOT, "assets/prod/t3-black-web-favicon-16x16.png"),
    );
    const favicon32 = NodeFS.readFileSync(
      NodePath.join(REPO_ROOT, "assets/prod/t3-black-web-favicon-32x32.png"),
    );
    const faviconIco = NodeFS.readFileSync(
      NodePath.join(REPO_ROOT, "assets/prod/t3-black-web-favicon.ico"),
    );
    const appleTouch180 = NodeFS.readFileSync(
      NodePath.join(REPO_ROOT, "assets/prod/t3-black-web-apple-touch-180.png"),
    );
    const webIcon192 = NodeFS.readFileSync(
      NodePath.join(REPO_ROOT, "assets/prod/t3-black-web-icon-192x192.png"),
    );
    const webIcon512 = NodeFS.readFileSync(
      NodePath.join(REPO_ROOT, "assets/prod/t3-black-web-icon-512x512.png"),
    );
    writeOutput("apps/web/public/favicon.ico", faviconIco);
    writeOutput("apps/web/public/favicon-16x16.png", favicon16);
    writeOutput("apps/web/public/favicon-32x32.png", favicon32);
    writeOutput("apps/web/public/apple-touch-icon.png", appleTouch180);
    writeOutput("apps/web/public/icon-192x192.png", webIcon192);
    writeOutput("apps/web/public/icon-512x512.png", webIcon512);

    await writeBrandVariant("dev", {
      macos1024: "assets/dev/blueprint-macos-1024.png",
      ios1024: "assets/dev/blueprint-ios-1024.png",
      universal1024: "assets/dev/blueprint-universal-1024.png",
      windowsIco: "assets/dev/blueprint-windows.ico",
      webFavicon16: "assets/dev/blueprint-web-favicon-16x16.png",
      webFavicon32: "assets/dev/blueprint-web-favicon-32x32.png",
      webFaviconIco: "assets/dev/blueprint-web-favicon.ico",
      webAppleTouch180: "assets/dev/blueprint-web-apple-touch-180.png",
      webIcon192: "assets/dev/blueprint-web-icon-192x192.png",
      webIcon512: "assets/dev/blueprint-web-icon-512x512.png",
      iconJson: "assets/dev/app-icon.icon/icon.json",
      iconMascotSvg: "assets/dev/app-icon.icon/Assets/mascot.svg",
      iconTextSvg: "assets/dev/app-icon.icon/Assets/text.svg",
      removeAssets: ["assets/dev/app-icon.icon/Assets/annotations.svg"],
    });

    await writeBrandVariant("nightly", {
      macos1024: "assets/nightly/nightly-macos-1024.png",
      ios1024: "assets/nightly/nightly-ios-1024.png",
      universal1024: "assets/nightly/nightly-universal-1024.png",
      windowsIco: "assets/nightly/nightly-windows.ico",
      webFavicon16: "assets/nightly/nightly-web-favicon-16x16.png",
      webFavicon32: "assets/nightly/nightly-web-favicon-32x32.png",
      webFaviconIco: "assets/nightly/nightly-web-favicon.ico",
      webAppleTouch180: "assets/nightly/nightly-web-apple-touch-180.png",
      webIcon192: "assets/nightly/nightly-web-icon-192x192.png",
      webIcon512: "assets/nightly/nightly-web-icon-512x512.png",
      iconJson: "assets/nightly/app-icon.icon/icon.json",
      iconMascotSvg: "assets/nightly/app-icon.icon/Assets/mascot.svg",
      iconTextSvg: "assets/nightly/app-icon.icon/Assets/text.svg",
    });

    writeOutput(
      "apps/mobile/assets/chaos-android-foreground.png",
      await renderSquarePng(androidForegroundSvg(), 1024, { transparent: true }),
    );
    writeOutput(
      "apps/mobile/assets/chaos-android-monochrome.png",
      await renderSquarePng(androidMonochromeSvg(), 1024, { transparent: true }),
    );
    writeOutput(
      "apps/mobile/assets/chaos-android-notification.png",
      await renderSquarePng(androidNotificationSvg(), 96, { transparent: true }),
    );

    writeOutput("assets/prod/logo.svg", Buffer.from(logoSvg(), "utf8"));

    writeOutput(
      "apps/mobile/assets/splash/welcome-light.png",
      await renderPng(splashSvg({ ground: "#ffffff", emblemFill: PALETTE.ground }), 1920, 1140, {
        transparent: false,
      }),
    );
    writeOutput(
      "apps/mobile/assets/splash/welcome-dark.png",
      await renderPng(
        splashSvg({ ground: "#000000", emblemFill: PALETTE.glazeLight }),
        1920,
        1140,
        { transparent: false },
      ),
    );
    writeOutput(
      "apps/mobile/assets/welcome-motion/mark.png",
      await renderPng(welcomeMotionMarkSvg(PALETTE.glazeLight), 420, 324, { transparent: true }),
    );
    writeOutput(
      "apps/mobile/assets/welcome-motion/light/mark.png",
      await renderPng(welcomeMotionMarkSvg(PALETTE.ground), 420, 324, { transparent: true }),
    );
  } finally {
    await browser.close();
  }
}

await main();
