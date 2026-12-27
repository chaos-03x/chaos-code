#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { CHAOS_BRANDING_EXCEPTIONS } from "./lib/chaos-branding-exceptions.mjs";
import {
  applyCopyRules,
  CHAOS_BRANDING_REGISTRY,
  exceptionCoversAnyOf,
  findBrandingException,
  findLocaleT3Leftovers,
  findT3Marker,
  isCommentLine,
  isCopyFile,
  isLocaleCatalog,
  isScannedFile,
  isTestFile,
  listTrackedFiles,
  mayHoldT3Marker,
  T3_WORDMARK_GLYPH,
} from "./lib/chaos-branding.mjs";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const violations = [];
const violationGroups = new Map();
let currentGroup = "identity & migration";
let checkCount = 0;

const fail = (message) => {
  violations.push(message);
  const group = violationGroups.get(currentGroup) ?? [];
  group.push(message);
  violationGroups.set(currentGroup, group);
};

const check = (condition, message) => {
  checkCount += 1;
  if (!condition) fail(message);
};

const readText = (relativePath) => {
  const fullPath = NodePath.join(repoRoot, relativePath);
  if (!NodeFS.existsSync(fullPath)) {
    check(false, `${relativePath}: required file is missing`);
    return null;
  }
  return NodeFS.readFileSync(fullPath, "utf8");
};

const checkIncludes = (text, needle, message) => {
  check(text.includes(needle), message);
};

// 1. Upstream metadata and migration drift.
const metadataText = readText("chaos-upstream.json");
let metadata = null;
if (metadataText !== null) {
  try {
    const parsed = JSON.parse(metadataText);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      fail("chaos-upstream.json: expected a JSON object");
    } else {
      metadata = parsed;
      checkCount += 1;
    }
  } catch (error) {
    fail(
      `chaos-upstream.json: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

const migrationsText = readText("apps/server/src/persistence/Migrations.ts");
let migrationHead;
if (migrationsText !== null) {
  const match = migrationsText.match(
    /const\s+migrationEntries\s*=\s*\[([\s\S]*?)\]\s*as\s+const\s*;/,
  );
  if (match === null) {
    fail("apps/server/src/persistence/Migrations.ts: could not locate the migrationEntries array");
  } else {
    const ids = [...match[1].matchAll(/\[\s*(\d+)\s*,\s*"/g)].map((entry) =>
      Number.parseInt(entry[1], 10),
    );
    if (ids.length === 0) {
      fail("apps/server/src/persistence/Migrations.ts: no migration entries found");
    } else {
      migrationHead = Math.max(...ids);
      checkCount += 1;
    }
  }
}

if (metadata !== null) {
  if (typeof metadata.migrationHead !== "number" || !Number.isInteger(metadata.migrationHead)) {
    fail(
      `chaos-upstream.json: migrationHead must be an integer (got ${JSON.stringify(metadata.migrationHead)})`,
    );
  } else if (migrationHead !== undefined) {
    check(
      metadata.migrationHead === migrationHead,
      `chaos-upstream.json: migrationHead ${metadata.migrationHead} does not match BUILD_MIGRATION_HEAD ${migrationHead} in apps/server/src/persistence/Migrations.ts`,
    );
  }
}

// 2. Desktop identity.
const desktopPackageText = readText("apps/desktop/package.json");
if (desktopPackageText !== null) {
  try {
    const desktopPackage = JSON.parse(desktopPackageText);
    check(
      desktopPackage.productName === "Chaos",
      `apps/desktop/package.json: productName must be "Chaos" (got ${JSON.stringify(desktopPackage.productName)})`,
    );
  } catch (error) {
    fail(
      `apps/desktop/package.json: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

const desktopEnvironment = readText("apps/desktop/src/app/DesktopEnvironment.ts");
if (desktopEnvironment !== null) {
  checkIncludes(
    desktopEnvironment,
    "com.chaoscode.desktop",
    "apps/desktop/src/app/DesktopEnvironment.ts: missing com.chaoscode.desktop",
  );
  checkIncludes(
    desktopEnvironment,
    'APP_BASE_NAME = "Chaos"',
    'apps/desktop/src/app/DesktopEnvironment.ts: missing APP_BASE_NAME = "Chaos"',
  );
  checkIncludes(
    desktopEnvironment,
    "chaosCodeHome",
    "apps/desktop/src/app/DesktopEnvironment.ts: missing chaosCodeHome",
  );
}

const desktopUpdates = readText("apps/desktop/src/updates/DesktopUpdates.ts");
if (desktopUpdates !== null) {
  checkIncludes(
    desktopUpdates,
    "isOfficialUpstreamUpdateFeed",
    "apps/desktop/src/updates/DesktopUpdates.ts: missing isOfficialUpstreamUpdateFeed guard",
  );
  check(
    desktopUpdates.includes("pingdotgg") && desktopUpdates.includes("t3code"),
    "apps/desktop/src/updates/DesktopUpdates.ts: isOfficialUpstreamUpdateFeed must identify pingdotgg/t3code",
  );
}

const desktopBuildScript = readText("scripts/build-desktop-artifact.ts");
if (desktopBuildScript !== null) {
  checkIncludes(
    desktopBuildScript,
    "com.chaoscode.desktop",
    "scripts/build-desktop-artifact.ts: missing com.chaoscode.desktop",
  );
  checkIncludes(
    desktopBuildScript,
    "chaos-code",
    "scripts/build-desktop-artifact.ts: missing chaos-code",
  );
  checkIncludes(
    desktopBuildScript,
    '"t3code"',
    "scripts/build-desktop-artifact.ts: missing t3code production desktop scheme",
  );
  checkIncludes(
    desktopBuildScript,
    '"t3code-dev"',
    "scripts/build-desktop-artifact.ts: missing legacy t3code-dev desktop scheme",
  );
  checkIncludes(
    desktopBuildScript,
    "CHAOS_VERSION",
    "scripts/build-desktop-artifact.ts: desktop artifact version must default to CHAOS_VERSION",
  );
}

// 3. Boot service and home directory.
const bootService = readText("apps/server/src/cloud/bootService.ts");
if (bootService !== null) {
  checkIncludes(
    bootService,
    "com.chaoscode.service",
    "apps/server/src/cloud/bootService.ts: missing com.chaoscode.service",
  );
  checkIncludes(
    bootService,
    "chaos-code.service",
    "apps/server/src/cloud/bootService.ts: missing chaos-code.service",
  );
}

const osJank = readText("apps/server/src/os-jank.ts");
if (osJank !== null) {
  checkIncludes(
    osJank,
    ".chaos-code",
    "apps/server/src/os-jank.ts: default home must be .chaos-code",
  );
}

// 4. Mobile identity and brand.
const mobileConfigText = readText("apps/mobile/app.config.ts");
if (mobileConfigText !== null) {
  checkIncludes(
    mobileConfigText,
    "com.chaoscode.mobile",
    "apps/mobile/app.config.ts: missing com.chaoscode.mobile",
  );
  checkIncludes(
    mobileConfigText,
    'appName: "Chaos"',
    'apps/mobile/app.config.ts: missing appName: "Chaos"',
  );
  check(
    /updates\s*:\s*isChaosVariant\s*\?\s*\{\s*enabled\s*:\s*false\s*,?\s*\}/.test(mobileConfigText),
    "apps/mobile/app.config.ts: Chaos variant must disable expo-updates with updates: isChaosVariant ? { enabled: false }",
  );
}

const evaluateChaosMobileConfig = () => {
  const script = `const { default: config } = await import("./apps/mobile/app.config.ts");
const view = {
  name: config.name,
  scheme: config.scheme,
  updates: config.updates,
  ios: {
    bundleIdentifier: config.ios?.bundleIdentifier,
    appleTeamId: config.ios?.appleTeamId,
    associatedDomains: config.ios?.associatedDomains,
  },
  android: {
    package: config.android?.package,
    intentFilters: config.android?.intentFilters,
  },
  extra: config.extra,
  owner: config.owner,
};
process.stdout.write(JSON.stringify(view));`;
  const env = { ...process.env, APP_VARIANT: "chaos" };
  delete env.CHAOS_CODE_APPLE_TEAM_ID;
  delete env.T3CODE_MOBILE_VERSION;
  try {
    const output = NodeChildProcess.execFileSync(
      process.execPath,
      ["--no-warnings", "--input-type=module", "-e", script],
      {
        cwd: repoRoot,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return JSON.parse(output);
  } catch (error) {
    const stderr =
      error !== null && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
    fail(
      `apps/mobile/app.config.ts: could not evaluate the Chaos variant (${stderr.trim() || String(error)})`,
    );
    return null;
  }
};

const chaosMobileConfig = evaluateChaosMobileConfig();
if (chaosMobileConfig !== null) {
  check(
    chaosMobileConfig.name === "Chaos",
    `apps/mobile/app.config.ts: Chaos variant name must be "Chaos" (got ${JSON.stringify(chaosMobileConfig.name)})`,
  );
  check(
    chaosMobileConfig.scheme === "t3code-dev",
    `apps/mobile/app.config.ts: Chaos variant scheme must be "t3code-dev" (got ${JSON.stringify(chaosMobileConfig.scheme)})`,
  );
  check(
    chaosMobileConfig.ios?.bundleIdentifier === "com.chaoscode.mobile",
    `apps/mobile/app.config.ts: Chaos variant iOS bundle id must be com.chaoscode.mobile (got ${JSON.stringify(chaosMobileConfig.ios?.bundleIdentifier)})`,
  );
  check(
    chaosMobileConfig.android?.package === "com.t3tools.t3code.dev",
    `apps/mobile/app.config.ts: Chaos variant Android package must be com.t3tools.t3code.dev (got ${JSON.stringify(chaosMobileConfig.android?.package)})`,
  );
  check(
    chaosMobileConfig.updates?.enabled === false && chaosMobileConfig.updates?.url === undefined,
    "apps/mobile/app.config.ts: Chaos variant expo-updates must be disabled with no upstream URL",
  );
  check(
    !JSON.stringify(chaosMobileConfig).includes("app.t3.codes"),
    "apps/mobile/app.config.ts: Chaos variant still activates app.t3.codes",
  );
  check(
    Array.isArray(chaosMobileConfig.ios?.associatedDomains) &&
      chaosMobileConfig.ios.associatedDomains.length === 0,
    "apps/mobile/app.config.ts: Chaos variant associatedDomains must stay empty",
  );
  check(
    chaosMobileConfig.ios?.appleTeamId === undefined,
    `apps/mobile/app.config.ts: Chaos variant appleTeamId must be omitted unless configured (got ${JSON.stringify(chaosMobileConfig.ios?.appleTeamId)})`,
  );
  check(
    chaosMobileConfig.android?.intentFilters === undefined,
    "apps/mobile/app.config.ts: Chaos variant must not claim app.t3.codes intent filters",
  );
  check(
    chaosMobileConfig.owner === undefined && chaosMobileConfig.extra?.eas?.projectId === undefined,
    "apps/mobile/app.config.ts: Chaos variant must not set an Expo owner or EAS project id",
  );
  check(
    !JSON.stringify(chaosMobileConfig).includes("ARK85ZXQ4Z"),
    "apps/mobile/app.config.ts: Chaos variant still hardcodes appleTeamId ARK85ZXQ4Z",
  );
}

const evaluateDesktopRendererOrigins = () => {
  const script = `const { DESKTOP_RENDERER_ORIGINS } = await import("./apps/server/src/httpCors.ts");
process.stdout.write(JSON.stringify(DESKTOP_RENDERER_ORIGINS));`;
  try {
    const output = NodeChildProcess.execFileSync(
      process.execPath,
      ["--no-warnings", "--input-type=module", "-e", script],
      {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return JSON.parse(output);
  } catch (error) {
    const stderr =
      error !== null && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
    fail(
      `apps/server/src/httpCors.ts: could not evaluate DESKTOP_RENDERER_ORIGINS (${stderr.trim() || String(error)})`,
    );
    return null;
  }
};

const desktopRendererOrigins = evaluateDesktopRendererOrigins();
if (desktopRendererOrigins !== null) {
  check(
    Array.isArray(desktopRendererOrigins) && desktopRendererOrigins.includes("t3code://app"),
    `apps/server/src/httpCors.ts: DESKTOP_RENDERER_ORIGINS must trust t3code://app (got ${JSON.stringify(desktopRendererOrigins)})`,
  );
  check(
    Array.isArray(desktopRendererOrigins) && desktopRendererOrigins.includes("t3code-dev://app"),
    `apps/server/src/httpCors.ts: DESKTOP_RENDERER_ORIGINS must trust legacy t3code-dev://app (got ${JSON.stringify(desktopRendererOrigins)})`,
  );
  check(
    Array.isArray(desktopRendererOrigins) && desktopRendererOrigins.includes("chaos-code://app"),
    `apps/server/src/httpCors.ts: DESKTOP_RENDERER_ORIGINS must trust legacy chaos-code://app (got ${JSON.stringify(desktopRendererOrigins)})`,
  );
  check(
    Array.isArray(desktopRendererOrigins) &&
      desktopRendererOrigins.includes("chaos-code-dev://app"),
    `apps/server/src/httpCors.ts: DESKTOP_RENDERER_ORIGINS must trust chaos-code-dev://app (got ${JSON.stringify(desktopRendererOrigins)})`,
  );
  check(
    Array.isArray(desktopRendererOrigins) &&
      desktopRendererOrigins.every((origin) => typeof origin === "string" && !origin.includes("*")),
    `apps/server/src/httpCors.ts: DESKTOP_RENDERER_ORIGINS must not trust wildcard origins (got ${JSON.stringify(desktopRendererOrigins)})`,
  );
}

for (const relativePath of [
  "apps/mobile/src/components/CompactBrandTitle.tsx",
  "apps/mobile/src/features/layout/workspace/WorkspaceListHeader.android.tsx",
]) {
  const text = readText(relativePath);
  if (text === null) continue;
  check(!text.includes("T3Wordmark"), `${relativePath}: must not reference T3Wordmark`);
  check(!text.includes("T3 Code"), `${relativePath}: must not contain "T3 Code"`);
}

// 5. Upstream cutoff guards.
const selfUpdate = readText("apps/server/src/cloud/selfUpdate.ts");
if (selfUpdate !== null) {
  check(
    selfUpdate.includes("CHAOS_UPSTREAM_UPDATE_DISABLED_REASON") ||
      selfUpdate.includes("upstream T3 Code auto-updates are disabled"),
    "apps/server/src/cloud/selfUpdate.ts: missing Chaos refusal for unmirrored upstream updates",
  );
  check(
    selfUpdate.includes("mirror !== undefined"),
    "apps/server/src/cloud/selfUpdate.ts: background staging must be gated on an explicit mirror",
  );
  check(
    !selfUpdate.includes("resolveNewestVersion"),
    "apps/server/src/cloud/selfUpdate.ts: must not poll upstream releases with resolveNewestVersion",
  );
}

const cliUpdate = readText("apps/server/src/cli/update.ts");
if (cliUpdate !== null) {
  checkIncludes(
    cliUpdate,
    "CHAOS_CODE_UPDATE_REPOSITORY",
    "apps/server/src/cli/update.ts: missing CHAOS_CODE_UPDATE_REPOSITORY override gate",
  );
}

const npmRelease = readText("apps/server/src/cloud/npmRelease.ts");
if (npmRelease !== null) {
  checkIncludes(
    npmRelease,
    "CHAOS_CODE_NPM_UPDATE_REGISTRY",
    "apps/server/src/cloud/npmRelease.ts: missing CHAOS_CODE_NPM_UPDATE_REGISTRY override gate",
  );
  check(
    !npmRelease.includes("registry.npmjs.org"),
    "apps/server/src/cloud/npmRelease.ts: must not hardcode the upstream npm registry",
  );
}

const triageService = readText("apps/server/src/triage/TriageService.ts");
if (triageService !== null) {
  checkIncludes(
    triageService,
    "unofficial fork",
    "apps/server/src/triage/TriageService.ts: must refuse upstream triage issue filing",
  );
  checkIncludes(
    triageService,
    "pingdotgg/t3code",
    "apps/server/src/triage/TriageService.ts: must explain upstream pingdotgg/t3code issue filing is disabled",
  );
}

const analytics = readText("apps/server/src/telemetry/AnalyticsService.ts");
if (analytics !== null) {
  checkIncludes(
    analytics,
    "CHAOS_CODE_TELEMETRY_HOST",
    "apps/server/src/telemetry/AnalyticsService.ts: missing CHAOS_CODE_TELEMETRY_HOST handling",
  );
  check(
    !/Config\.withDefault\(\s*["']https:\/\/ingest\.t3\.codes["']\s*\)/.test(analytics),
    "apps/server/src/telemetry/AnalyticsService.ts: must not default to https://ingest.t3.codes",
  );
  checkIncludes(
    analytics,
    "t3.codes",
    "apps/server/src/telemetry/AnalyticsService.ts: must block t3.codes telemetry hosts",
  );
  checkIncludes(
    analytics,
    "ingestHost === undefined",
    "apps/server/src/telemetry/AnalyticsService.ts: telemetry delivery must be a no-op without a custom host",
  );
}

const environmentMaintenance = readText(
  "apps/mobile/src/features/settings/environment-maintenance.ts",
);
if (environmentMaintenance !== null) {
  const usesUpstreamConstants =
    environmentMaintenance.includes("CLI_RELEASES_PAGE_URL") ||
    environmentMaintenance.includes("cliReleaseIndexPageUrl");
  const blocksForChaos =
    /isChaosMobileVariant\(\)[\s\S]{0,80}return\s+null\s*;/.test(environmentMaintenance) ||
    environmentMaintenance.includes("CHAOS_CODE_UPDATE_REPOSITORY");
  check(
    !usesUpstreamConstants || blocksForChaos,
    "apps/mobile/src/features/settings/environment-maintenance.ts: must block upstream release polling",
  );
}

const githubStarPrompt = readText("apps/web/src/components/GitHubStarPrompt.tsx");
if (githubStarPrompt !== null) {
  const reenablesUpstreamPrompt =
    githubStarPrompt.includes("starRepository(") ||
    githubStarPrompt.includes("githubStarPromptRepository") ||
    githubStarPrompt.includes("Star on GitHub") ||
    githubStarPrompt.includes("showStarPrompt(");
  check(
    !reenablesUpstreamPrompt,
    "apps/web/src/components/GitHubStarPrompt.tsx: upstream GitHub star prompt must be disabled in Chaos",
  );
}

// 6. Required Chaos assets and repository rules.
for (const relativePath of [
  "assets/prod/app-icon.icon/Assets/mascot.svg",
  "assets/prod/black-macos-1024.png",
  "assets/prod/t3-black-windows.ico",
  "apps/mobile/assets/chaos-android-foreground.png",
  "apps/web/public/favicon.ico",
  "apps/web/public/icon-512x512.png",
]) {
  const fullPath = NodePath.join(repoRoot, relativePath);
  check(
    NodeFS.existsSync(fullPath) && NodeFS.statSync(fullPath).isFile(),
    `${relativePath}: required Chaos asset is missing`,
  );
}

check(
  !NodeFS.existsSync(NodePath.join(repoRoot, "assets/prod/app-icon.icon/Assets/text.svg")),
  "assets/prod/app-icon.icon/Assets/text.svg: upstream T3 glyph layer must not exist",
);

const agents = readText("AGENTS.md");
if (agents !== null) {
  checkIncludes(agents, "## Chaos Code fork", "AGENTS.md: missing ## Chaos Code fork section");
}

check(
  !NodeFS.existsSync(NodePath.join(repoRoot, "packages/contracts/src/index.ts")),
  "packages/contracts/src/index.ts: root contracts barrel must not exist",
);

// 7. Chaos branding registry anchors.
currentGroup = "branding registry";
for (const entry of CHAOS_BRANDING_REGISTRY) {
  const text = readText(entry.path);
  if (text === null) continue;
  for (const required of entry.requires ?? []) {
    check(text.includes(required), `${entry.path}: missing ${required}`);
  }
  for (const alternatives of entry.requiresAnyOf ?? []) {
    check(
      alternatives.some((candidate) => text.includes(candidate)),
      `${entry.path}: missing one of ${alternatives.join(" / ")}`,
    );
  }
  for (const forbidden of entry.forbids ?? []) {
    check(!text.includes(forbidden), `${entry.path}: contains upstream ${forbidden}`);
  }
}

// 8. Four-manifest version parity with chaos-upstream.json.
currentGroup = "version parity";
if (metadata !== null && typeof metadata.chaosVersion === "string") {
  for (const manifestPath of [
    "apps/server/package.json",
    "apps/desktop/package.json",
    "apps/web/package.json",
    "packages/contracts/package.json",
  ]) {
    const manifestText = readText(manifestPath);
    if (manifestText === null) continue;
    try {
      const manifest = JSON.parse(manifestText);
      check(
        manifest.version === metadata.chaosVersion,
        `${manifestPath}: version ${JSON.stringify(manifest.version)} must match chaos-upstream.json chaosVersion ${JSON.stringify(metadata.chaosVersion)}`,
      );
    } catch (error) {
      fail(
        `${manifestPath}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }
}

// 9. Strict whole-repo branding scan, respecting CHAOS_BRANDING_EXCEPTIONS.
currentGroup = "strict scan";
const trackedFiles = listTrackedFiles(repoRoot);
const usedExceptions = new Set();
const readBytes = (relativePath) => {
  const fullPath = NodePath.join(repoRoot, relativePath);
  return NodeFS.lstatSync(fullPath, { throwIfNoEntry: false })?.isFile()
    ? NodeFS.readFileSync(fullPath)
    : undefined;
};
const excused = (path, line) => {
  const exception = findBrandingException(path, line);
  if (exception) usedExceptions.add(exception);
  return exception !== undefined;
};
for (const path of trackedFiles.filter(isScannedFile)) {
  const bytes = readBytes(path);
  if (bytes === undefined || bytes.subarray(0, 8000).includes(0)) continue;
  const text = bytes.toString("utf8");
  const copyFile = isCopyFile(path);
  if (!copyFile && !mayHoldT3Marker(path, text)) continue;
  const strict = !isTestFile(path);
  text.split("\n").forEach((line, index) => {
    if (copyFile && applyCopyRules(line, path) !== line) {
      if (!excused(path, line)) {
        fail(`${path}:${index + 1}: T3 copy; run node scripts/apply-chaos-branding.mjs`);
      }
      return;
    }
    if (!strict || isCommentLine(path, line)) return;
    const marker = findT3Marker(path, line);
    if (marker !== undefined && !excused(path, line)) {
      fail(
        `${path}:${index + 1}: T3 text ${JSON.stringify(marker)}; fix it or add an exception to scripts/lib/chaos-branding-exceptions.mjs`,
      );
    }
  });
}

// 10. Shipped assets must not contain upstream's T3 wordmark glyph.
currentGroup = "shipped brand assets";
const shippedRoots = ["apps/web/", "apps/desktop/", "apps/mobile/", "assets/", "packages/"];
for (const path of trackedFiles) {
  if (!shippedRoots.some((root) => path.startsWith(root))) continue;
  if (!isScannedFile(path) || isTestFile(path)) continue;
  const bytes = readBytes(path);
  if (bytes === undefined || bytes.subarray(0, 8000).includes(0)) continue;
  const text = bytes.toString("utf8");
  if (!text.includes(T3_WORDMARK_GLYPH)) continue;
  text.split("\n").forEach((line, index) => {
    if (!line.includes(T3_WORDMARK_GLYPH)) return;
    if (isCommentLine(path, line)) return;
    if (findBrandingException(path, line)) return;
    fail(
      `${path}:${index + 1}: shipped asset contains upstream T3 wordmark glyph ${T3_WORDMARK_GLYPH}`,
    );
  });
}

// 11. Locale catalogs must not say T3 more often than English.
currentGroup = "locale leftovers";
for (const path of trackedFiles.filter(isLocaleCatalog)) {
  const text = readText(path);
  const english = readText(NodePath.posix.join(NodePath.posix.dirname(path), "en.json"));
  if (text === null || english === null) continue;
  try {
    for (const key of findLocaleT3Leftovers(JSON.parse(text), JSON.parse(english))) {
      fail(`${path}: "${key}" says T3 more often than English; translate it by hand`);
    }
  } catch (error) {
    fail(
      `${path}: invalid translation JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

// 12. Exception staleness: every exception must still suppress at least one line.
currentGroup = "exception staleness";
for (const exception of CHAOS_BRANDING_EXCEPTIONS) {
  if (!usedExceptions.has(exception) && exceptionCoversAnyOf(exception, trackedFiles)) {
    fail(
      `${exception.path}: the exception${exception.line ? ` for ${exception.line}` : ""} no longer matches anything; remove it from scripts/lib/chaos-branding-exceptions.mjs`,
    );
  }
}

if (violations.length > 0) {
  console.error(`Chaos identity check failed with ${violations.length} violation(s):`);
  for (const [group, messages] of violationGroups) {
    console.error(`\n${group} (${messages.length}):`);
    for (const message of messages) console.error(`  - ${message}`);
  }
  process.exitCode = 1;
} else {
  console.log(
    `Chaos identity check passed (${checkCount} checks, ${CHAOS_BRANDING_EXCEPTIONS.length} exceptions).`,
  );
}
