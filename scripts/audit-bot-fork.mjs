#!/usr/bin/env node
/**
 * Deterministic read-only structural health audit for the Chaos Code Bot fork.
 * Usage: node scripts/audit-bot-fork.mjs [--json | --help]; exit 1 on failure.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

const OVERSIZE_THRESHOLD = 1500;
const TOP_UPSTREAM_FILES = 15;
const SAMPLE_LIMIT = 25;

const BOT_SERVER_DIR = "apps/server/src/bots";
const OVERSIZED_DIRS = [
  "apps/server/src/bots",
  "apps/web/src/components/bots",
  "apps/mobile/src/features/bots",
  "packages/client-runtime/src/bots",
];

/** Bot-owned files do not count against the upstream diff budget. */
const BOT_OWNED_PREFIXES = [
  "apps/server/src/bots/",
  "apps/web/src/components/bots/",
  "apps/mobile/src/features/bots/",
  "packages/client-runtime/src/bots/",
  "apps/server/src/mcp/toolkits/bots/",
  "packages/shared/src/botQuietResult",
  "docs/chaos/",
  ".agents/",
];
const BOT_OWNED_FILES = new Set([
  "packages/contracts/src/botMcp.ts",
  "packages/contracts/src/bots.ts",
  "scripts/audit-bot-fork.mjs",
  "scripts/verify-bot-real-model.mjs",
]);

const I18N_APPS = [
  { name: "web", root: "apps/web/src/i18n/translations" },
  { name: "mobile", root: "apps/mobile/src/i18n/translations" },
];

/** Symbols, acronyms, and product/brand names that read the same in every locale. */
const BRAND_TOKENS = new Set([
  "ai",
  "android",
  "anthropic",
  "antigravity",
  "api",
  "claude",
  "cli",
  "codex",
  "cursor",
  "deepseek",
  "discord",
  "git",
  "github",
  "gmail",
  "google",
  "grok",
  "http",
  "https",
  "id",
  "ios",
  "json",
  "lark",
  "linear",
  "linux",
  "macos",
  "magpie",
  "mcp",
  "node",
  "node.js",
  "notion",
  "npm",
  "ok",
  "openai",
  "opencode",
  "pnpm",
  "pr",
  "react",
  "slack",
  "sql",
  "ssh",
  "t3",
  "telegram",
  "tls",
  "ui",
  "url",
  "utc",
  "ux",
  "vite",
  "vp",
  "webhook",
  "websocket",
  "windows",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
  ".next",
  ".turbo",
  ".output",
  ".cache",
  ".vite",
]);

function parseArgs(argv) {
  const options = { json: false, help: false };
  for (const arg of argv) {
    if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function usage() {
  process.stdout.write(
    [
      "Usage: node scripts/audit-bot-fork.mjs [--json] [--help]",
      "",
      "Prints a deterministic Markdown structural health summary for the Bot fork:",
      "  1. Non-Bot upstream diff LOC for main..HEAD",
      "  2. Oversized Bot production files (> 1,500 LOC)",
      "  3. Potentially unreferenced exports under apps/server/src/bots/",
      "  4. Untranslated zh.json keys where zh[k] === en[k]",
      "",
      "--json  emit the same findings as structured JSON",
      "",
    ].join("\n"),
  );
}

function git(args) {
  return NodeChildProcess.execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trimEnd();
}

function gitOk(args) {
  try {
    return git(args);
  } catch {
    return null;
  }
}

function toPosix(filePath) {
  return filePath.split(NodePath.sep).join("/");
}

function isTestFile(relPath) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(NodePath.basename(relPath));
}

function isBotOwned(relPath) {
  if (BOT_OWNED_FILES.has(relPath)) return true;
  if (isTestFile(relPath)) return true;
  if (/\/i18n\/translations\/[^/]+\.json$/u.test(relPath)) return true;
  return BOT_OWNED_PREFIXES.some((prefix) =>
    prefix.endsWith("/") ? relPath.startsWith(prefix) : relPath.startsWith(prefix),
  );
}

function countLines(text) {
  if (text.length === 0) return 0;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

function walkFiles(relDir, extensions) {
  const root = NodePath.join(REPO_ROOT, relDir);
  if (!NodeFS.existsSync(root)) return [];
  const found = [];
  const visit = (absDir) => {
    for (const entry of NodeFS.readdirSync(absDir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const absPath = NodePath.join(absDir, entry.name);
      if (entry.isDirectory()) {
        visit(absPath);
      } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
        found.push(toPosix(NodePath.relative(REPO_ROOT, absPath)));
      }
    }
  };
  visit(root);
  return found.toSorted();
}

function auditUpstreamDiff() {
  const mainSha = gitOk(["rev-parse", "--short", "main"]);
  const headSha = gitOk(["rev-parse", "--short", "HEAD"]);
  const branch = gitOk(["branch", "--show-current"]) ?? "(detached)";
  if (mainSha === null) {
    return { available: false, reason: "no local `main` branch", branch, headSha };
  }
  const raw = git([
    "-c",
    "core.quotepath=false",
    "diff",
    "--numstat",
    "--no-renames",
    "main..HEAD",
  ]);
  const rows = [];
  let excludedFiles = 0;
  let binaryFiles = 0;
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const addedRaw = parts[0];
    const deletedRaw = parts[1];
    const relPath = parts.slice(2).join("\t");
    if (isBotOwned(relPath)) {
      excludedFiles += 1;
      continue;
    }
    const binary = addedRaw === "-" || deletedRaw === "-";
    if (binary) binaryFiles += 1;
    const added = binary ? 0 : Number(addedRaw);
    const deleted = binary ? 0 : Number(deletedRaw);
    rows.push({ path: relPath, added, deleted, total: added + deleted, binary });
  }
  const added = rows.reduce((sum, row) => sum + row.added, 0);
  const deleted = rows.reduce((sum, row) => sum + row.deleted, 0);
  const topFiles = rows
    .toSorted(
      (left, right) =>
        right.total - left.total || right.added - left.added || left.path.localeCompare(right.path),
    )
    .slice(0, TOP_UPSTREAM_FILES);
  return {
    available: true,
    branch,
    mainSha,
    headSha,
    changedFiles: rows.length,
    excludedFiles,
    binaryFiles,
    added,
    deleted,
    total: added + deleted,
    topFiles,
    files: rows,
  };
}

function auditOversizedFiles() {
  const files = [];
  for (const dir of OVERSIZED_DIRS) {
    for (const relPath of walkFiles(dir, [".ts", ".tsx"])) {
      if (isTestFile(relPath)) continue;
      const text = NodeFS.readFileSync(NodePath.join(REPO_ROOT, relPath), "utf8");
      const lines = countLines(text);
      if (lines > OVERSIZE_THRESHOLD) files.push({ path: relPath, lines });
    }
  }
  files.sort((left, right) => right.lines - left.lines || left.path.localeCompare(right.path));
  return {
    threshold: OVERSIZE_THRESHOLD,
    directories: OVERSIZED_DIRS,
    count: files.length,
    files,
  };
}

function auditUnreferencedExports() {
  const botFiles = walkFiles(BOT_SERVER_DIR, [".ts", ".tsx"]).filter((file) => !isTestFile(file));
  const exportRe = /^\s*export\s+(?:(?:async\s+)?function|const)\s+([A-Za-z_$][\w$]*)/gmu;
  const exports = [];
  for (const relPath of botFiles) {
    const text = NodeFS.readFileSync(NodePath.join(REPO_ROOT, relPath), "utf8");
    exportRe.lastIndex = 0;
    for (const match of text.matchAll(exportRe)) {
      exports.push({ name: match[1], file: relPath });
    }
  }
  const candidateNames = new Set(exports.map((entry) => entry.name));
  if (candidateNames.size === 0) {
    return { scannedExports: 0, scannedFiles: botFiles.length, unreferenced: [] };
  }

  const corpusFiles = [
    ...walkFiles("apps", [".ts", ".tsx"]),
    ...walkFiles("packages", [".ts", ".tsx"]),
  ].filter((file) => !isTestFile(file));

  // Remember up to two distinct files per candidate name: enough to tell "only its own file"
  // from "somewhere else" without retaining a file set per identifier.
  const seenIn = new Map();
  const tokenRe = /[A-Za-z_$][\w$]*/gu;
  for (const relPath of corpusFiles) {
    const text = NodeFS.readFileSync(NodePath.join(REPO_ROOT, relPath), "utf8");
    for (const match of text.matchAll(tokenRe)) {
      const token = match[0];
      if (!candidateNames.has(token)) continue;
      let files = seenIn.get(token);
      if (files === undefined) {
        files = new Set();
        seenIn.set(token, files);
      }
      if (files.size < 2 && !files.has(relPath)) files.add(relPath);
    }
  }

  const seenKeys = new Set();
  const unreferenced = [];
  for (const entry of exports) {
    const key = `${entry.file}\u0000${entry.name}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const files = seenIn.get(entry.name) ?? new Set();
    const referencedElsewhere = [...files].some((file) => file !== entry.file);
    if (!referencedElsewhere) unreferenced.push(entry);
  }
  unreferenced.sort(
    (left, right) => left.file.localeCompare(right.file) || left.name.localeCompare(right.name),
  );
  return {
    scannedExports: exports.length,
    scannedFiles: botFiles.length,
    unreferenced,
  };
}

function flattenMessage(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => (Array.isArray(part) ? `{${part.map(String).join(".")}}` : String(part)))
      .join("");
  }
  return JSON.stringify(value);
}

function isIgnorableSameTranslation(value) {
  const text = flattenMessage(value).trim();
  if (text.length === 0) return true;
  if (/^(?:https?:\/\/|mailto:)/iu.test(text)) return true;
  // Pure placeholders, punctuation, digits and whitespace carry no translatable prose.
  const withoutPlaceholders = text.replace(/\{\{?[^{}]*\}\}?/gu, "").trim();
  if (!/\p{L}/u.test(withoutPlaceholders)) return true;
  const tokens = text.split(/\s+/u).filter((token) => token.length > 0);
  const tokenIgnorable = (token) => {
    const bare = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (bare.length === 0) return true;
    if (BRAND_TOKENS.has(bare.toLowerCase())) return true;
    // Acronyms / version-like identifiers: UTC, PR, OK, API, JSON, MCP, CLI, SQL, ID, URL, HTTP.
    if (/^[A-Z0-9][A-Z0-9._+-]*$/u.test(bare) && bare.length <= 12) return true;
    // IANA time zone identifiers: Europe/Berlin, Asia/Shanghai, America/Los_Angeles.
    if (
      /^(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/u.test(
        bare,
      )
    ) {
      return true;
    }
    return false;
  };
  if (tokens.length > 0 && tokens.every(tokenIgnorable)) return true;
  return false;
}

function auditUntranslatedApp(app) {
  const enPath = NodePath.join(REPO_ROOT, app.root, "en.json");
  const zhPath = NodePath.join(REPO_ROOT, app.root, "zh.json");
  const en = JSON.parse(NodeFS.readFileSync(enPath, "utf8"));
  const zh = JSON.parse(NodeFS.readFileSync(zhPath, "utf8"));
  const enKeys = Object.keys(en);
  const zhKeys = Object.keys(zh);
  const enKeySet = new Set(enKeys);
  const zhKeySet = new Set(zhKeys);

  let identicalRaw = 0;
  let ignoredIdentical = 0;
  const untranslated = [];
  for (const key of zhKeys.toSorted()) {
    if (!enKeySet.has(key)) continue;
    const enValue = en[key];
    const zhValue = zh[key];
    if (JSON.stringify(enValue) !== JSON.stringify(zhValue)) continue;
    identicalRaw += 1;
    if (isIgnorableSameTranslation(enValue)) {
      ignoredIdentical += 1;
      continue;
    }
    untranslated.push({
      key,
      en: flattenMessage(enValue).slice(0, 140),
      value: enValue,
    });
  }
  return {
    app: app.name,
    enFile: `${app.root}/en.json`,
    zhFile: `${app.root}/zh.json`,
    enKeys: enKeys.length,
    zhKeys: zhKeys.length,
    missingInZh: enKeys.filter((key) => !zhKeySet.has(key)).length,
    extraInZh: zhKeys.filter((key) => !enKeySet.has(key)).length,
    identicalRaw,
    ignoredIdentical,
    untranslatedCount: untranslated.length,
    samples: untranslated.slice(0, SAMPLE_LIMIT).map(({ key, en: text }) => ({ key, en: text })),
    untranslated,
  };
}

function auditUntranslated() {
  return { apps: I18N_APPS.map(auditUntranslatedApp) };
}

function markdownSummary(report) {
  const lines = [];
  lines.push("# Bot fork structural audit");
  lines.push("");
  lines.push(
    `Repository: \`${report.repoRoot}\` · branch \`${report.diff.branch}\` · \`main..HEAD\` \`${
      report.diff.mainSha ?? "?"
    }..${report.diff.headSha ?? "?"}\``,
  );
  lines.push("");

  lines.push("## 1. Non-Bot upstream diff (`main..HEAD`)");
  lines.push("");
  if (!report.diff.available) {
    lines.push(`Unavailable: ${report.diff.reason}`);
  } else {
    lines.push(
      `- Upstream files changed: **${report.diff.changedFiles}** (excluded Bot-owned/test/i18n files: ${report.diff.excludedFiles})`,
    );
    lines.push(
      `- Upstream lines: **+${report.diff.added} / −${report.diff.deleted}** (total ${report.diff.total}${
        report.diff.binaryFiles > 0 ? `, ${report.diff.binaryFiles} binary` : ""
      })`,
    );
    lines.push("");
    if (report.diff.topFiles.length > 0) {
      lines.push(`Top ${report.diff.topFiles.length} touched upstream files:`);
      lines.push("");
      lines.push("| # | File | + | − | Total |");
      lines.push("| ---: | --- | ---: | ---: | ---: |");
      report.diff.topFiles.forEach((row, index) => {
        lines.push(
          `| ${index + 1} | \`${row.path}\` | ${row.added} | ${row.deleted} | ${row.total} |`,
        );
      });
    } else {
      lines.push("No non-Bot upstream files changed.");
    }
  }
  lines.push("");

  lines.push(`## 2. Oversized Bot production files (> ${report.oversized.threshold} LOC)`);
  lines.push("");
  lines.push(`- Count: **${report.oversized.count}**`);
  lines.push(`- Scanned: ${report.oversized.directories.map((dir) => `\`${dir}\``).join(", ")}`);
  lines.push("");
  if (report.oversized.files.length > 0) {
    lines.push("| # | Lines | File |");
    lines.push("| ---: | ---: | --- |");
    report.oversized.files.forEach((row, index) => {
      lines.push(`| ${index + 1} | ${row.lines} | \`${row.path}\` |`);
    });
  } else {
    lines.push("No Bot production file exceeds the threshold.");
  }
  lines.push("");

  lines.push("## 3. Potentially unreferenced exports (`apps/server/src/bots/`)");
  lines.push("");
  lines.push(
    `- Scanned: **${report.unreferencedExports.scannedExports}** exports across ${report.unreferencedExports.scannedFiles} files`,
  );
  lines.push(`- Potentially unreferenced: **${report.unreferencedExports.unreferenced.length}**`);
  lines.push("");
  if (report.unreferencedExports.unreferenced.length > 0) {
    lines.push("| File | Export |");
    lines.push("| --- | --- |");
    for (const entry of report.unreferencedExports.unreferenced) {
      lines.push(`| \`${entry.file}\` | \`${entry.name}\` |`);
    }
  } else {
    lines.push(
      "Every scanned export appears in another non-test file under `apps/` or `packages/`.",
    );
  }
  lines.push("");

  lines.push("## 4. Untranslated `zh.json` keys (`zh[k] === en[k]`)");
  lines.push("");
  lines.push(
    "| App | en keys | zh keys | Identical raw | Ignored (symbols/brands) | Untranslated | Missing in zh |",
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const app of report.untranslated.apps) {
    lines.push(
      `| ${app.app} | ${app.enKeys} | ${app.zhKeys} | ${app.identicalRaw} | ${app.ignoredIdentical} | **${app.untranslatedCount}** | ${app.missingInZh} |`,
    );
  }
  lines.push("");
  for (const app of report.untranslated.apps) {
    lines.push(`### ${app.app} samples (${app.samples.length} of ${app.untranslatedCount})`);
    lines.push("");
    if (app.samples.length === 0) {
      lines.push("None.");
    } else {
      lines.push("| Key | en |");
      lines.push("| --- | --- |");
      for (const sample of app.samples) {
        lines.push(`| \`${sample.key}\` | ${sample.en.replace(/\|/gu, "\\|")} |`);
      }
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function buildReport() {
  return {
    repoRoot: REPO_ROOT,
    diff: auditUpstreamDiff(),
    oversized: auditOversizedFiles(),
    unreferencedExports: auditUnreferencedExports(),
    untranslated: auditUntranslated(),
  };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (cause) {
    process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n\n`);
    usage();
    process.exit(2);
  }
  if (options.help) {
    usage();
    return;
  }
  try {
    const report = buildReport();
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(markdownSummary(report));
    }
  } catch (cause) {
    process.stderr.write(
      `audit-bot-fork failed: ${cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)}\n`,
    );
    process.exit(1);
  }
}

main();
