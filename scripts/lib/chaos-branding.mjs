import * as NodeChildProcess from "node:child_process";

import { CHAOS_BRANDING_EXCEPTIONS } from "./chaos-branding-exceptions.mjs";

/**
 * Chaos's thin branding: user-visible copy says Chaos, internal names stay upstream's.
 * `scripts/apply-chaos-branding.mjs` rewrites the copy and `scripts/check-chaos-identity.mjs`
 * fails when a merge brings T3 copy back.
 */

const CLI_SUBCOMMANDS =
  "help|serve|start|app|pair|auth|environment|mcp|browser|project|thread|feedback|usage|workflow|up|remote|status|service|update|install|uninstall|claude-history|speech-worker|ssh-helper|service-preflight|theme|cutover-v1|tasks|trace|doctor|policy|triage|connect";

/**
 * The `t3` command is `chaos` here, installed by the desktop app. Rewritten where it names a
 * subcommand, `--help` or a path, which leaves `npx t3` (upstream's npm package), the `t3` MCP
 * server (`mcp add t3 --url`) and `t3` as an identifier alone. `t3 up` stays `chaos up`.
 */
const CLI_COMMAND_RULE = {
  pattern: new RegExp(
    `(?<![\\w./@$-]|npx |bunx |dlx )t3(?= (?:${CLI_SUBCOMMANDS})\\b| --help\\b| \\./)`,
    "g",
  ),
  replacement: "chaos",
};

/**
 * The CLI's own prose names the program too ("Remove t3 from this machine"). Quoted `"t3"`,
 * `t3@channel`, paths, `t3.exe` and object keys are upstream's identifiers and stay.
 */
const CLI_PROSE_RULE = {
  pattern: /(?<![\w./@$'"-]|-g |npx |bunx |dlx )t3(?![\w.@/:'"`-])/g,
  replacement: "chaos",
};

/** T3 standing alone for the app in the CLI's prose ("Start T3", "your T3 account"); T3 Chat is another product. */
const CLI_PRODUCT_RULE = {
  pattern: /(?<![\w./@$'"`-])T3(?=[\s,;:!?]|'s\b|\.(?!\w))(?! Chat\b)/g,
  replacement: "Chaos",
};

/**
 * Help names the documented `CHAOS_CODE_*` alias of a variable the user sets
 * (`applyChaosEnvAliases`). service.env keeps the `T3CODE_*` names it stores.
 */
const CLI_ENV_ALIAS_RULE = {
  pattern: /\b(equivalent to|set) T3CODE_(?=[A-Z])/g,
  replacement: "$1 CHAOS_CODE_",
};

const isCliFile = (path) =>
  (path.startsWith("apps/server/src/cli/") || path === "apps/server/src/binCli.ts") &&
  !path.endsWith(".test.ts");

/**
 * T3 standing alone for the app in the iPhone app's copy ("Open T3", "T3 Account"); T3 Chat is
 * another product. A backtick counts only as the start of a GT message (`` gt`T3 Account` ``,
 * `` msg({ context })`T3` ``, `` part`T3` ``); other template literals starting with T3 stay.
 */
const MOBILE_PRODUCT_RULE = {
  pattern:
    /(?<![\w./@$'-]|(?<!\b(?:gt|msg|part)|\))`|"(?=T3"))T3(?=[\s,;:!?"`]|'s\b|\.(?!\w)|$)(?! Chat\b)/g,
  replacement: "Chaos",
};

/** The app's name as a message argument (`msg("Open {app}", { app: "T3" })`), as in the widgets. */
const MOBILE_APP_ARGUMENT_RULE = {
  pattern: /\bapp: "T3"/g,
  replacement: 'app: "Chaos"',
};

/**
 * The app's native strings (Kotlin, Swift): photo album names, alerts, clipboard labels. Only the
 * phrase rules apply there; "T3" alone in native logs and task names is internal.
 */
const NATIVE_COPY_FILE = /^apps\/mobile\/modules\/.+\.(kt|swift)$/;

// Catalogs also carry shared packages' copy, which the app rule does not rebrand at its source.
const isMobileFile = (path) =>
  path.startsWith("apps/mobile/") && !TRANSLATION_FILE.test(path) && !NATIVE_COPY_FILE.test(path);

export const COPY_RULES = [
  { pattern: /\bT3 Code\b/g, replacement: "Chaos" },
  { pattern: /\bT3 Connect\b/g, replacement: "Chaos Connect" },
  // Legacy profile directory names "Chaos Code (Alpha)" / "Chaos Code (Dev)" are kept by exceptions.
  { pattern: /\bChaos Code\b/g, replacement: "Chaos" },
  {
    pattern: /\bT3 (thread|threads|server|home|process|system footprint)\b/g,
    replacement: "Chaos $1",
  },
  { pattern: /\bT3 Server\b/g, replacement: "Chaos server" },
  { pattern: /\bthe T3 team\b/g, replacement: "the Chaos team" },
  { pattern: /\bT3 requests\b/g, replacement: "Chaos requests" },
  // The home folder, as messages and docs name it for users.
  { pattern: /~\/\.t3(?=[/\s`)'"]|$)/g, replacement: "~/.chaos-code" },
  // URL-encoded, as in links that prefill the name in another app.
  { pattern: /\bT3%20Code\b/g, replacement: "Chaos" },
  // Text agents read and repeat to the user: the HTML render tools, the device hosts' errors,
  // the browser, MCP and pull request tools.
  {
    pattern:
      /\bT3('s (?:separate )?(?:headless browser|browser|home directory|MCP gateway|pull request watch)| (?:is (?:still )?installing|could not (?:install|read)|fits the frame|injects its|shows|wakes)\b)/g,
    replacement: "Chaos$1",
  },
  // Upstream's bare site links in copy point at Chaos's repository; schema/install links are exceptions.
  {
    pattern: /(?<![\w.-])https:\/\/t3\.codes(?![/\w.-])/g,
    replacement: "https://github.com/chaos-03x/chaos-code",
  },
];

const COPY_ROOTS = [
  "docs/user/",
  "docs/README.md",
  "apps/web/src/",
  "apps/web/index.html",
  "apps/desktop/src/",
  "apps/desktop/scripts/",
  "apps/server/src/",
  "packages/",
  "apps/mobile/src/",
  "apps/mobile/modules/",
];

const COPY_EXTENSIONS = /\.(ts|tsx|mjs|cjs|js|html|md)$/;

/** The web, desktop and mobile apps' UI translations (gt catalogs), in every language. */
export const TRANSLATION_FILE =
  /^apps\/(web|mobile|desktop)\/src\/i18n\/translations\/[\w-]+\.json$/;

/**
 * User docs, on top of the copy rules: the hosted app, the `chaos` command the desktop app
 * installs, and T3 standing alone for the app. Upstream's install scripts, package managers and
 * release links need a manual edit; check-chaos-identity reports what remains.
 */
const DOC_RULES = [
  {
    // T3 Chat is another product, and T3 Tools is upstream's company.
    pattern: /\bT3(?! Code\b| Connect\b| Chat\b| Tools\b)(?='s\b|-owned\b|-managed\b|\s|$)/g,
    replacement: "Chaos",
  },
  { pattern: /\bapp\.t3\.codes\b/g, replacement: "app.chaoscode.dev" },
  { pattern: /(?<![\w-])t3code(-dev|-preview)?:\/\//g, replacement: "chaos-code$1://" },
  {
    pattern: /\bcom\.t3tools\.t3code\.service\.plist\b/g,
    replacement: "com.chaoscode.service.plist",
  },
  { pattern: /\bcom\.t3tools\.t3code\.service\b/g, replacement: "com.chaoscode.service" },
  { pattern: /\bt3code\.service\b/g, replacement: "chaos-code.service" },
  { pattern: /`t3(?=[ `])/g, replacement: "`chaos" },
  { pattern: /\$\(t3 /g, replacement: "$(chaos " },
  { pattern: /\bnpx t3(?= )/g, replacement: "chaos" },
  { pattern: /\*\*t3 command\*\*/g, replacement: "**chaos command**" },
  // Commands at the start of a line, in code blocks.
  { pattern: /^(\s*(?:sudo )?)t3(?=\s|$)/g, replacement: "$1chaos" },
];

const isDocFile = (path) => path.endsWith(".md");

// Localized catalogs spell the product in compounds ("T3-Home", "équipe T3") and keep the
// CLI command in prose; the English phrase rules above do not match those forms.
const LOCALE_RULES = [
  { pattern: /(?<![A-Za-z0-9])T3(?![A-Za-z0-9])/g, replacement: "Chaos" },
  {
    pattern: /(?<![A-Za-z0-9])t3(?![A-Za-z0-9._/:@-])/g,
    replacement: "chaos",
  },
];

// Test data, installed packages and generated bundles, which the copy pass leaves alone.
const COPY_EXCLUDED = [/\/fixtures\//, /\/node_modules\//, /wrappedWebBundle\.generated\.json$/];

export function isCopyFile(path) {
  if (TRANSLATION_FILE.test(path) || NATIVE_COPY_FILE.test(path)) return true;
  return (
    COPY_ROOTS.some((root) => path === root || path.startsWith(root)) &&
    COPY_EXTENSIONS.test(path) &&
    !COPY_EXCLUDED.some((pattern) => pattern.test(path))
  );
}

const coversPath = (exception, path) =>
  exception.path.endsWith("/") ? path.startsWith(exception.path) : path === exception.path;

/** The exception that lets this line keep its T3 text, if any. */
export function findBrandingException(path, line) {
  return CHAOS_BRANDING_EXCEPTIONS.find(
    (exception) => coversPath(exception, path) && (exception.line?.test(line) ?? true),
  );
}

/** Tracked files the strict scan reads: true for the exception's own path or folder. */
export function exceptionCoversAnyOf(exception, paths) {
  return paths.some((path) => coversPath(exception, path));
}

/**
 * Upstream's names, domains, repository and ids. check-chaos-identity looks for them in every
 * tracked text file, not only the copy pass's folders. `$HOME/.t3` in shell code is the runtime
 * folder on a remote host, so only the `~/.t3` that docs and copy show users counts (and
 * `~/.codex-t3` style shadow homes).
 */
export const T3_MARKER =
  /\bT3 (?:Code|Connect|Chat|Tools)\b|(?<![\w-])t3\.(?:codes|chat|gg|tools)\b|\bpingdotgg\/t3code\b|\bT3CodeDev\b|\bcom\.t3tools\b|~\/\.(?:[\w-]*-)?t3(?![\w-])|\bT3's\b|\bT3 (?:shows|wakes)\b/;

/**
 * "T3" alone as JSX text or a whole string in the clients and their shared data:
 * a tag, label or sample monogram the user sees.
 */
const BARE_T3_FILE = /^(apps\/(web|mobile)\/src\/.+\.tsx?|packages\/client-runtime\/src\/.+\.ts)$/;
export const BARE_T3 = />\s*T3\s*<|(["'`])T3\1/;

/**
 * Upstream's app URL schemes in user docs and copy. Chaos's own schemes are `t3code://` (desktop),
 * `t3code-dev://` (Android dev-slot and legacy desktop), legacy `chaos-code://`, and
 * `chaos-code-dev://` (local dev); code elsewhere may still name upstream's for compatibility.
 */
export const UPSTREAM_SCHEME = /(?<![\w-])t3code(?:-dev|-preview)?:\/\//;

/** Upstream's "T3" wordmark glyph path, which must not ship in Chaos brand assets. */
export const T3_WORDMARK_GLYPH = "M33.4509";

/** The first T3 marker on this line, if any. */
export function findT3Marker(path, line) {
  return (
    T3_MARKER.exec(line)?.[0] ??
    (BARE_T3_FILE.test(path) ? BARE_T3.exec(line)?.[0] : undefined) ??
    UPSTREAM_SCHEME.exec(line)?.[0]
  );
}

/** Whether a file's text can hold a marker at all, to skip most files quickly. */
export function mayHoldT3Marker(path, text) {
  return (
    T3_MARKER.test(text) ||
    (BARE_T3_FILE.test(path) && BARE_T3.test(text)) ||
    UPSTREAM_SCHEME.test(text)
  );
}

/** Vendored code, installed packages, lockfiles and generated output. */
const NOT_SCANNED = [
  /^\.repos\//,
  /(^|\/)node_modules\//,
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|[\w.-]+\.lock)$/,
  /(^|\/)_generated\//,
  /\.gen\.[cm]?[jt]sx?$/,
  /wrappedWebBundle\.generated\.json$/,
];

const BINARY_EXTENSION =
  /\.(png|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|heic|mp4|mov|webm|mp3|m4a|wav|ogg|woff2?|ttf|otf|eot|zip|gz|tgz|xz|bz2|7z|pdf|wasm|node|dylib|so|dll|exe|jar|keystore|car|riv|lottie)$/i;

export function isScannedFile(path) {
  return !NOT_SCANNED.some((pattern) => pattern.test(path)) && !BINARY_EXTENSION.test(path);
}

/**
 * Tests are not scanned: nothing ships from them, and a test that pins T3 copy
 * mirrors a source line that is scanned. Copy-pass folders still run the copy
 * rules over their tests, so `apply-chaos-branding` keeps them in step with the source.
 */
const TEST_FILE =
  /\.(test|spec|e2e|integration|browser)\.[cm]?[jt]sx?$|_tests?\.rs$|(^|\/)(__tests__|__snapshots__|__mocks__|fixtures|test|tests)\//;

export const isTestFile = (path) => TEST_FILE.test(path);

const C_COMMENT = /^\s*(\/\/|\/\*|\*)/;
const HASH_COMMENT = /^\s*#(?!!)/;
const MARKUP_COMMENT = /^\s*<!--/;
const C_LIKE =
  /\.([cm]?[jt]sx?|swift|kt|kts|java|c|h|cc|cpp|m|mm|rs|go|css|scss|qml|gradle|jsonc)$/;
const HASH_LIKE =
  /(\.(sh|bash|zsh|ya?ml|toml|py|rb|ps1|nsh|nsi|env\w*|conf|cfg)|\/PKGBUILD|Dockerfile|\.gitignore)$/;
const MARKUP_LIKE = /\.(html?|xml|svg|plist|vue|astro|mdx?)$/;

/**
 * Comment-only lines in code, which describe upstream code and stay as upstream
 * wrote them; that also keeps them out of merge conflicts. In a patch, the comment is the patched line after its +/- marker.
 */
export function isCommentLine(path, line) {
  if (path.endsWith(".patch") || path.endsWith(".diff")) {
    const patched = line.slice(1);
    return C_COMMENT.test(patched) || HASH_COMMENT.test(patched);
  }
  if (C_LIKE.test(path)) return C_COMMENT.test(line);
  if (HASH_LIKE.test(path)) return HASH_COMMENT.test(line);
  if (MARKUP_LIKE.test(path)) return MARKUP_COMMENT.test(line);
  return false;
}

export function isLocaleCatalog(path) {
  return TRANSLATION_FILE.test(path) && !path.endsWith("/en.json");
}

// T3 as a word in any script ("T3-Team", "équipe T3", "T3 팀"), not inside T3CODE_HOME.
const T3_WORD = /(?<![A-Za-z0-9])t3(?![A-Za-z0-9])/gi;
// T3 Chat is another product, linked by name in every language ("T3-Chat-Konto").
const T3_CHAT = /(?<![A-Za-z0-9])t3[ -]?chat\b/gi;

// Counted, so "T3 home" next to a kept `npx t3` command still shows up.
const countT3 = (message) =>
  JSON.stringify(message ?? "")
    .replace(T3_CHAT, "")
    .split(T3_WORD).length - 1;

/**
 * Keys of a translated catalog that say T3 more often than their English source. The phrase
 * rules only match English, so locale compounds need this check and a fix by hand.
 */
export function findLocaleT3Leftovers(catalog, english) {
  return Object.entries(catalog)
    .filter(([key, message]) => countT3(message) > countT3(english[key]))
    .map(([key]) => key);
}

export function rebrandLine(line, path = "") {
  return findBrandingException(path, line) ? line : applyCopyRules(line, path);
}

/** The copy rules alone, before exceptions. */
export function applyCopyRules(line, path = "") {
  if (isDocFile(path)) {
    return [...DOC_RULES, ...COPY_RULES].reduce(
      (text, rule) => text.replace(rule.pattern, rule.replacement),
      line,
    );
  }
  if (C_COMMENT.test(line)) return line;
  return [
    ...COPY_RULES,
    ...(isLocaleCatalog(path) ? LOCALE_RULES : []),
    ...(isCliFile(path)
      ? [CLI_COMMAND_RULE, CLI_PROSE_RULE, CLI_PRODUCT_RULE, CLI_ENV_ALIAS_RULE]
      : []),
    ...(isMobileFile(path) ? [MOBILE_PRODUCT_RULE, MOBILE_APP_ARGUMENT_RULE] : []),
  ].reduce((text, rule) => text.replace(rule.pattern, rule.replacement), line);
}

export function rebrandText(text, path = "") {
  return text
    .split("\n")
    .map((line) => rebrandLine(line, path))
    .join("\n");
}

export function listTrackedFiles(repoRoot) {
  return NodeChildProcess.execFileSync("git", ["ls-files", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((path) => path.length > 0);
}

/**
 * Every place that sets the Chaos identity, with the text that must be there
 * and the upstream text that must not come back. check-chaos-identity enforces them.
 */
export const CHAOS_BRANDING_REGISTRY = [
  // P0-1: identity values shared by server, desktop, web and mobile.
  {
    path: "packages/shared/src/chaosIdentity.ts",
    requires: [
      'CHAOS_PRODUCT_NAME = "Chaos"',
      'CHAOS_APP_ID = "com.chaoscode.desktop"',
      'CHAOS_PROTOCOL_SCHEME = "t3code"',
      'CHAOS_DEV_PROTOCOL_SCHEME = "chaos-code-dev"',
      'CHAOS_CLI_NAME = "chaos"',
      'CHAOS_HOME_DIRECTORY_NAME = ".chaos-code"',
      'CHAOS_UPDATE_REPOSITORY = "chaos-03x/chaos-code"',
    ],
    forbids: ["com.t3tools", "pingdotgg/t3code"],
  },
  { path: "packages/shared/src/chaosEnv.ts", requires: ["applyChaosEnvAliases"] },
  // P0-2: protocol schemes and return URLs.
  {
    path: "apps/server/src/httpCors.ts",
    requires: [
      "CHAOS_PROTOCOL_SCHEME",
      "CHAOS_DEV_PROTOCOL_SCHEME",
      '"t3code-dev://app"',
      '"chaos-code://app"',
    ],
  },
  {
    path: "apps/desktop/src/electron/ElectronProtocol.ts",
    requires: ["CHAOS_PROTOCOL_SCHEME", "CHAOS_DEV_PROTOCOL_SCHEME"],
  },
  {
    path: "apps/desktop/scripts/electron-launcher.mjs",
    requires: ['["t3code", "t3code-dev", "chaos-code"]', '["chaos-code-dev"]'],
  },
  {
    path: "packages/shared/src/promptLinks.ts",
    requires: ["CHAOS_PROTOCOL_SCHEME"],
    forbids: ["const APP_SCHEME = /^t3code", 'scheme = "t3code"'],
  },
  {
    path: "packages/shared/src/remote.ts",
    requires: ["CHAOS_PROTOCOL_SCHEME"],
    forbids: ["t3code://pair"],
  },
  {
    path: "packages/shared/src/codexAuthHandoff.ts",
    requires: ["CHAOS_PROTOCOL_SCHEME", "CHAOS_DEV_PROTOCOL_SCHEME"],
    forbids: ["t3code://auth/codex", "t3code-dev://auth/codex"],
  },
  {
    path: "packages/shared/src/providerAuthReturnUrl.ts",
    requires: ["CHAOS_PROTOCOL_SCHEME", "CHAOS_DEV_PROTOCOL_SCHEME"],
    forbids: ['const desktop = ["t3code:", "t3code-dev:"].includes(url.protocol)'],
  },
  // P0-3: CLI name and launchers.
  {
    path: "apps/server/src/bin.ts",
    requires: ["applyChaosEnvAliases(process.env)"],
  },
  {
    path: "apps/server/src/binCli.ts",
    requires: ["applyChaosEnvAliases(process.env)", 'Command.make("chaos"'],
    forbids: ['Command.make("t3"'],
  },
  {
    path: "apps/server/src/cli/invocation.ts",
    requires: ["CHAOS_CLI_NAME"],
    forbids: ['resolveCommandPath("t3")'],
  },
  {
    path: "apps/server/package.json",
    requires: ['"chaos": "./dist/bin.mjs"', '"name": "t3"'],
  },
  {
    path: "apps/desktop/src/main.ts",
    requires: ["applyChaosEnvAliases"],
  },
  {
    path: "apps/desktop/src/app/DesktopCliShim.ts",
    requires: ['"chaos"', '"chaos.cmd"'],
    forbids: ['"t3.cmd"', 'platform === "win32" ? "t3"'],
  },
  {
    path: "apps/desktop/src/app/DesktopCliCommand.ts",
    requires: ['"chaos"'],
  },
  {
    path: "apps/desktop/src/app/DesktopLinuxUrlHandler.ts",
    requires: ["chaos-code"],
    forbids: ['"t3code"'],
  },
  // P0-4: updates and release links point at Chaos's repository, never upstream's.
  {
    path: "packages/shared/src/cliRelease.ts",
    requires: ["CHAOS_UPDATE_REPOSITORY"],
    forbids: ["pingdotgg/t3code", "t3.codes/download"],
  },
  {
    path: "apps/web/src/lib/bootError.ts",
    forbids: ["pingdotgg/t3code", "t3.codes", "npx t3"],
  },
  // P0-5: upstream triage issue filing is refused in Chaos.
  {
    path: "apps/server/src/cli/triage.ts",
    requires: ["CHAOS_CODE_TRIAGE_REPOSITORY"],
  },
  // P0-6: independent home directory.
  {
    path: "packages/shared/src/devHome.ts",
    requires: ["CHAOS_HOME_DIRECTORY_NAME"],
    forbids: ['.t3"', "'.t3'"],
  },
  {
    path: "scripts/dev-runner.ts",
    requires: ["CHAOS_HOME_DIRECTORY_NAME", ".chaos-code"],
  },
  { path: ".gitignore", requires: [".chaos-code"] },
  // P0-7: theme label and mobile config identity.
  {
    path: "packages/shared/src/themePalettes.ts",
    requires: ['label: "Berry"'],
    forbids: ['label: "T3 Chat"'],
  },
  {
    path: "apps/mobile/src/features/settings/appearance/sections/ThemeAppearanceSection.tsx",
    requires: ['"t3-chat":', "Berry"],
  },
  {
    path: "apps/mobile/app.config.ts",
    requires: [
      "com.chaoscode.mobile",
      'appName: "Chaos"',
      'scheme: "t3code-dev"',
      'androidPackage: "com.t3tools.t3code.dev"',
      'relyingParty: "clerk.t3.codes"',
    ],
  },
  // P0-8: upstream T3 wordmark glyph is gone from shipped brand assets.
  {
    path: "apps/web/src/components/T3Wordmark.tsx",
    forbids: [T3_WORDMARK_GLYPH],
  },
  {
    path: "apps/web/src/components/t3WordmarkPath.ts",
    forbids: [T3_WORDMARK_GLYPH],
  },
  {
    path: "apps/mobile/src/components/T3Wordmark.tsx",
    forbids: [T3_WORDMARK_GLYPH],
  },
  {
    path: "apps/mobile/assets/widget/T3Mark.svg",
    forbids: [T3_WORDMARK_GLYPH],
  },
  {
    path: "apps/mobile/modules/t3-agent-notifications/android/src/main/res/drawable/agent_activity_mark.xml",
    forbids: [T3_WORDMARK_GLYPH],
  },
  {
    path: "apps/desktop/resources/dmg/dmg-background-latest.svg",
    forbids: [T3_WORDMARK_GLYPH, "T3 Code"],
  },
  {
    path: "apps/desktop/resources/dmg/dmg-background-nightly.svg",
    forbids: [T3_WORDMARK_GLYPH, "T3 Code"],
  },
  // MCP server keeps the internal t3-code key but presents Chaos to clients.
  {
    path: "apps/server/src/mcp/McpHttpServer.ts",
    requires: ['clientInfo: { name: "t3-code"'],
    forbids: ['name: "T3 Code"'],
  },
];
