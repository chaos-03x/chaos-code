#!/usr/bin/env node
/**
 * Environment helper for `verify-chaos-mobile`: launches an isolated Chaos backend + Metro +
 * `ChaosPixel` dev-client session, prints a secret-free manifest, and tears down only the PIDs it
 * recorded. It never opens the live `~/.t3/userdata` or `~/.chaos-code`, never stops the emulator,
 * and never deletes the artifacts directory.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

const SCRIPT_DIR = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const REPO = NodePath.resolve(SCRIPT_DIR, "../../../..");
const SEED_SCRIPT = NodePath.join(SCRIPT_DIR, "seed-bots-fixture.mjs");
const PAIR_SCRIPT = NodePath.join(REPO, ".agents/skills/test-t3-mobile/scripts/pair-client.sh");
const AGENT_DEVICE = NodePath.join(REPO, "scripts/node_modules/agent-device/bin/agent-device.mjs");

const PACKAGE_NAME = "com.t3tools.t3code.dev";
const DEFAULT_SERIAL = "emulator-5554";
const DEFAULT_AVD = "ChaosPixel";
const DEFAULT_SERVER_PORT = 3779;
const DEFAULT_METRO_PORT = 8081;
const MANIFEST_FILE = "verify-mobile-run.json";
// The task contract fixes this root so sibling verification runs see the same claims.
const PORT_CLAIM_ROOT = "/tmp/chaos-mobile-verify-port-claims";
const ARTIFACTS_ROOT = "/tmp/chaos-mobile-verify-artifacts";
const HOME = NodeOS.homedir();
const LIVE_T3 = NodePath.join(HOME, ".t3");
const LIVE_CHAOS = NodePath.join(HOME, ".chaos-code");
const PLAYGROUND_ROOT = NodePath.join(HOME, "Development", "playground");
const SYSTEM_PATH_ALIASES = new Set(["/tmp", "/var", "/etc"]);
const FORBIDDEN_PROCESS_RE = /(?:^|\/)(?:qemu-system\S*|emulator)(?:\s|$)|-avd\s+ChaosPixel\b/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function redactSecrets(value) {
  let text = String(value ?? "");
  text = text.replace(/Authorization:\s*Bearer\s+\S+/gi, "Authorization: Bearer [REDACTED]");
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "Bearer [REDACTED]");
  text = text.replace(
    /((?:pairingUrl|pairing_url|pairingCredential|pairing_credential|token|credential|access_token|accessToken|authToken|auth_token|refresh_token|refreshToken)["']?\s*[=:]\s*["']?)([^\s&"'<>]+)/gi,
    "$1[REDACTED]",
  );
  text = text.replace(/[a-fA-F0-9]{32,}/g, "[REDACTED_HEX_TOKEN]");
  return text;
}

function log(message) {
  NodeProcess.stderr.write(`[verify-mobile] ${redactSecrets(message)}\n`);
}

function usageText() {
  return [
    "Usage: node .agents/skills/verify-chaos-mobile/scripts/mobile-verify-env.mjs <command> [flags]",
    "",
    "Commands:",
    "  doctor [--serial emulator-5554] [--state-dir <dir>]",
    "      Read-only readiness check: adb, ChaosPixel booted/online, dev client installed,",
    "      agent-device, vp, port claims and any manifest state.",
    "  start [--serial emulator-5554] [--state-dir <dir>] [--artifacts-dir <dir>]",
    "        [--port <n>] [--metro-port <n>] [--skip-seed] [--skip-install] [--keep-state]",
    "        [--timeout <seconds>]",
    "      Launch an isolated backend, seed rich fixtures (unless --skip-seed), start Metro,",
    "      adb reverse both ports, open the dev client and pair it. Serial must be emulator-*",
    "      running AVD ChaosPixel; physical devices are refused.",
    "  stop --state-dir <dir> [--keep-state]   (or --manifest <verify-mobile-run.json>)",
    "      Required: never auto-selects another run's manifest. Teardown ONLY lstart-verified",
    "      server/Metro process groups, manifest-owned adb reverse entries and port claims.",
    "      Never stops the emulator and never deletes --artifacts-dir.",
    "  atlas --dir <artifacts-dir> [--out <html-path>] [--title <title>]",
    "      Write a standalone dark/light HTML gallery of the PNG screenshots in --dir.",
    "",
  ].join("\n");
}

function parseFlags(argv) {
  const flags = { _: [] };
  const booleanFlags = new Set(["skip-seed", "skip-install", "keep-state", "help"]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      flags._.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const rawName = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (booleanFlags.has(rawName)) {
      flags[rawName] = eq === -1 ? true : !["0", "false"].includes(arg.slice(eq + 1));
      continue;
    }
    let value;
    if (eq !== -1) value = arg.slice(eq + 1);
    else value = argv[++index];
    if (value === undefined) throw new Error(`Missing value for --${rawName}`);
    flags[rawName] = value;
  }
  return flags;
}

function resolveReal(target) {
  try {
    return NodeFS.realpathSync.native(target);
  } catch {
    return null;
  }
}

function realPathBestEffort(target) {
  const absolute = NodePath.resolve(target);
  let current = absolute;
  const tail = [];
  while (true) {
    if (NodeFS.existsSync(current)) {
      const realBase = resolveReal(current) ?? current;
      return tail.length === 0 ? realBase : NodePath.join(realBase, ...tail);
    }
    const parent = NodePath.dirname(current);
    if (parent === current) return absolute;
    tail.unshift(NodePath.basename(current));
    current = parent;
  }
}

function lstatOrNull(target) {
  try {
    return NodeFS.lstatSync(target);
  } catch {
    return null;
  }
}

function isInside(candidate, parent) {
  const relative = NodePath.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
}

function allowedPathRoots() {
  const rawRoots = [
    "/tmp",
    "/private/tmp",
    NodeOS.tmpdir(),
    PLAYGROUND_ROOT,
    NodePath.resolve(PLAYGROUND_ROOT),
  ];
  const roots = new Map();
  for (const root of rawRoots) {
    const resolved = NodePath.resolve(root);
    roots.set(resolved, true);
    const real = realPathBestEffort(resolved);
    roots.set(real, true);
    const existing = resolveReal(resolved);
    if (existing !== null) roots.set(existing, true);
  }
  return [...roots.keys()];
}

function forbiddenPathRoots() {
  const candidates = [
    LIVE_T3,
    NodePath.join(LIVE_T3, "userdata"),
    LIVE_CHAOS,
    REPO,
    "/Users/chaos/Development/chaos-code",
    ...["apps", "packages", "scripts", ".git"].flatMap((dir) => [
      NodePath.join(REPO, dir),
      NodePath.join("/Users/chaos/Development/chaos-code", dir),
    ]),
  ];
  const roots = new Map();
  for (const candidate of candidates) {
    const resolved = NodePath.resolve(candidate);
    roots.set(resolved, true);
    const real = resolveReal(resolved);
    if (real !== null) roots.set(real, true);
    else roots.set(realPathBestEffort(resolved), true);
  }
  return [...roots.keys()];
}

function assertNoSymlinkSegments(target, label) {
  const absolute = NodePath.resolve(target);
  const root = NodePath.parse(absolute).root;
  let current = root;
  for (const segment of absolute.slice(root.length).split(NodePath.sep).filter(Boolean)) {
    current = NodePath.join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat) continue;
    if (!stat.isSymbolicLink()) continue;
    if (SYSTEM_PATH_ALIASES.has(current)) {
      const targetReal = resolveReal(current);
      if (targetReal === `/private${current}`) continue;
    }
    throw new Error(
      `Refusing symlinked path segment for ${label}: ${current} -> ${
        resolveReal(current) ?? "unknown"
      }. Use real directories under /tmp or the playground.`,
    );
  }
}

function assertSafePath(raw, label, options = {}) {
  if (!raw || String(raw).trim().length === 0) throw new Error(`${label} is required.`);
  const resolved = NodePath.resolve(String(raw));
  const root = NodePath.parse(resolved).root;
  if (resolved === root) {
    throw new Error(`Refusing to use filesystem root as ${label}.`);
  }
  if (options.mustExist && !NodeFS.existsSync(resolved)) {
    throw new Error(`${label} does not exist: ${resolved}`);
  }
  assertNoSymlinkSegments(resolved, label);
  const existingStat = lstatOrNull(resolved);
  if (existingStat?.isSymbolicLink()) {
    throw new Error(`Refusing to use symlinked ${label}: ${resolved}.`);
  }
  if (options.kind === "dir" && existingStat && !existingStat.isDirectory()) {
    throw new Error(`${label} is not a directory: ${resolved}`);
  }
  if (options.kind === "file" && existingStat && !existingStat.isFile()) {
    throw new Error(`${label} is not a regular file: ${resolved}`);
  }
  const real = realPathBestEffort(resolved);
  if (real === NodePath.parse(real).root) {
    throw new Error(`Refusing to use filesystem root as ${label}.`);
  }
  for (const dir of forbiddenPathRoots()) {
    if (isInside(resolved, dir) || isInside(real, dir)) {
      throw new Error(
        `Refusing to touch live or tracked repo state: ${label}=${resolved} resolves inside ${dir}. Use an isolated directory under /tmp.`,
      );
    }
  }
  const allowed = allowedPathRoots();
  const insideAllowed = allowed.some((base) => isInside(real, base) && real !== base);
  if (!insideAllowed) {
    throw new Error(
      `Refusing ${label}=${resolved}: resolves to ${real}, outside allowed temp/playground roots (${allowed
        .filter((base) => base !== "/tmp" && base !== "/private/tmp")
        .join(", ")}).`,
    );
  }
  return resolved;
}

function assertNotForbiddenStatePath(candidate, label) {
  for (const dir of forbiddenPathRoots()) {
    if (isInside(candidate, dir)) {
      throw new Error(
        `Refusing ${label}=${candidate}: resolves inside live or tracked repo state ${dir}. Use an isolated /tmp directory.`,
      );
    }
  }
}

function assertSafeStateLayout(stateDir) {
  const resolvedStateDir = NodePath.resolve(stateDir);
  assertNotForbiddenStatePath(resolvedStateDir, "state dir");
  const rootStat = lstatOrNull(resolvedStateDir);
  if (rootStat?.isSymbolicLink()) {
    throw new Error(
      `Refusing symlinked state dir: ${resolvedStateDir} -> ${
        resolveReal(resolvedStateDir) ?? "unknown"
      }.`,
    );
  }
  if (!rootStat) {
    const realPlanned = realPathBestEffort(resolvedStateDir);
    assertNotForbiddenStatePath(realPlanned, "state dir");
    if (realPlanned === NodePath.parse(realPlanned).root) {
      throw new Error(`Refusing filesystem root as state dir: ${resolvedStateDir}`);
    }
    return;
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`State dir is not a directory: ${resolvedStateDir}`);
  }
  const realStateDir = resolveReal(resolvedStateDir) ?? realPathBestEffort(resolvedStateDir);
  assertNotForbiddenStatePath(realStateDir, "state dir");
  if (realStateDir === NodePath.parse(realStateDir).root) {
    throw new Error(`Refusing filesystem root as state dir: ${resolvedStateDir}`);
  }
  const walk = (target) => {
    const stat = lstatOrNull(target);
    if (!stat) return;
    if (stat.isSymbolicLink()) {
      throw new Error(
        `Refusing symlink inside state dir ${resolvedStateDir}: ${target} -> ${
          resolveReal(target) ?? "unknown"
        }.`,
      );
    }
    const real = target === resolvedStateDir ? realStateDir : realPathBestEffort(target);
    if (target !== resolvedStateDir) {
      const relative = NodePath.relative(realStateDir, real);
      if (relative === "" || relative.startsWith("..") || NodePath.isAbsolute(relative)) {
        throw new Error(
          `Refusing path inside state dir that resolves outside ${realStateDir}: ${target} -> ${real}`,
        );
      }
    } else if (!isInside(real, realStateDir)) {
      throw new Error(`State dir resolves inconsistently: ${resolvedStateDir} -> ${real}`);
    }
    assertNotForbiddenStatePath(real, `path inside state dir ${target}`);
    if (stat.isDirectory()) {
      let entries;
      try {
        entries = NodeFS.readdirSync(target);
      } catch (error) {
        throw new Error(
          `Unable to inspect state dir entry ${target}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }
      for (const entry of entries) walk(NodePath.join(target, entry));
    }
  };
  walk(resolvedStateDir);
}

function assertSafeLogPath(logFile, stateDir) {
  const resolvedLog = NodePath.resolve(logFile);
  const resolvedStateDir = NodePath.resolve(stateDir);
  const realStateDir = resolveReal(resolvedStateDir);
  if (realStateDir === null) {
    throw new Error(`State dir does not exist before opening log file ${resolvedLog}.`);
  }
  const existing = lstatOrNull(resolvedLog);
  if (existing?.isSymbolicLink()) {
    throw new Error(
      `Refusing symlinked log file: ${resolvedLog} -> ${resolveReal(resolvedLog) ?? "unknown"}.`,
    );
  }
  if (existing && !existing.isFile()) {
    throw new Error(`Refusing non-regular log file: ${resolvedLog}.`);
  }
  const realLog = realPathBestEffort(resolvedLog);
  const relative = NodePath.relative(realStateDir, realLog);
  if (relative === "" || relative.startsWith("..") || NodePath.isAbsolute(relative)) {
    throw new Error(
      `Refusing log file outside resolved state dir: ${resolvedLog} -> ${realLog} (state dir ${realStateDir}).`,
    );
  }
  assertNotForbiddenStatePath(realLog, "log file");
  return resolvedLog;
}

function toolEnvironment(extra = {}) {
  const home = NodeProcess.env.HOME || NodeOS.homedir();
  const javaHome =
    NodeProcess.env.JAVA_HOME || NodePath.join(home, "Library/Android/jdk-17/Contents/Home");
  const androidHome =
    NodeProcess.env.ANDROID_HOME ||
    NodeProcess.env.ANDROID_SDK_ROOT ||
    NodePath.join(home, "Library/Android/sdk");
  const pathEntries = [
    "/usr/local/bin",
    NodePath.join(androidHome, "cmdline-tools/latest/bin"),
    NodePath.join(androidHome, "platform-tools"),
    NodePath.join(androidHome, "emulator"),
    NodePath.join(javaHome, "bin"),
    NodePath.join(home, ".local/share/vite-plus/bin"),
    NodePath.join(home, ".local/bin"),
  ];
  const env = {
    ...NodeProcess.env,
    ...extra,
    JAVA_HOME: javaHome,
    ANDROID_HOME: androidHome,
    ANDROID_SDK_ROOT: androidHome,
    PATH: [...new Set([...pathEntries, NodeProcess.env.PATH || ""])].filter(Boolean).join(":"),
  };
  // Never let an ambient production/home selection leak into verification children.
  delete env.T3CODE_HOME;
  delete env.CHAOS_CODE_HOME;
  delete env.T3CODE_PORT;
  delete env.T3CODE_HOST;
  delete env.T3CODE_DEV_AUTH_TOKEN;
  delete env.VITE_HTTP_URL;
  delete env.VITE_WS_URL;
  return env;
}

function findAdb(env) {
  const candidate = NodePath.join(env.ANDROID_HOME || "", "platform-tools", "adb");
  if (NodeFS.existsSync(candidate)) return candidate;
  const result = spawnSyncQuiet("which", ["adb"], { env });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

function findEmulator(env) {
  const candidate = NodePath.join(env.ANDROID_HOME || "", "emulator", "emulator");
  if (NodeFS.existsSync(candidate)) return candidate;
  const result = spawnSyncQuiet("which", ["emulator"], { env });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

function findVp(env) {
  const home = env.HOME || NodeOS.homedir();
  const candidate = NodePath.join(home, ".local/share/vite-plus/bin/vp");
  if (NodeFS.existsSync(candidate)) return candidate;
  const result = spawnSyncQuiet("which", ["vp"], { env });
  if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
  return null;
}

function spawnSyncQuiet(command, args, options = {}) {
  return NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    ...options,
  });
}

function adbRun(adb, serial, args, options = {}) {
  return spawnSyncQuiet(adb, ["-s", serial, ...args], {
    env: toolEnvironment(),
    timeout: options.timeoutMs ?? 30_000,
  });
}

function adbDevices(adb, env) {
  const result = spawnSyncQuiet(adb, ["devices"], { env, timeout: 15_000 });
  return (result.stdout || "")
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial, state] = line.split(/\s+/);
      return { serial, state };
    });
}

function deviceBooted(adb, serial, _env) {
  if (!adb) return false;
  const state = adbRun(adb, serial, ["get-state"], { timeoutMs: 10_000 });
  if (state.status !== 0 || state.stdout.trim() !== "device") return false;
  const boot = adbRun(adb, serial, ["shell", "getprop", "sys.boot_completed"], {
    timeoutMs: 10_000,
  });
  return boot.status === 0 && boot.stdout.trim() === "1";
}

function avdName(adb, serial, _env) {
  if (!adb) return null;
  const result = adbRun(adb, serial, ["emu", "avd", "name"], { timeoutMs: 10_000 });
  if (result.status !== 0) return null;
  return (
    (result.stdout || "")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) || null
  );
}

function packageInstalled(adb, serial) {
  if (!adb) return false;
  const result = adbRun(adb, serial, ["shell", "pm", "path", PACKAGE_NAME], { timeoutMs: 15_000 });
  return result.status === 0 && (result.stdout || "").includes("package:");
}

function reverseListHasPort(listText, port) {
  const pattern = new RegExp(`(?:^|\\s)tcp:${String(port)}(?:\\s|$)`);
  return String(listText || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .some((line) => pattern.test(line));
}

function reverseListHasExactMapping(listText, port) {
  const token = `tcp:${String(port)}`;
  return String(listText || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .some((line) => {
      const tokens = line.split(/\s+/);
      return (
        tokens.length >= 2 &&
        tokens[tokens.length - 2] === token &&
        tokens[tokens.length - 1] === token
      );
    });
}

function listAdbReverse(adb, serial) {
  if (!adb || !serial) {
    return {
      ok: false,
      status: 1,
      stdout: "",
      stderr: "adb or serial unavailable",
      error: "adb or serial unavailable",
    };
  }
  const result = adbRun(adb, serial, ["reverse", "--list"], { timeoutMs: 10_000 });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout || "",
    stderr: redactSecrets(result.stderr || ""),
    error:
      result.status === 0 ? null : redactSecrets((result.stderr || result.stdout || "").trim()),
  };
}

function assertChaosPixelEmulator(adb, serial, env) {
  if (!adb) throw new Error("adb not found under ANDROID_HOME/platform-tools.");
  if (typeof serial !== "string" || !serial.startsWith("emulator-")) {
    throw new Error(
      `Refusing to use device serial "${serial}": only the ChaosPixel emulator (serial starting with "emulator-") is allowed. Physical devices are never touched.`,
    );
  }
  const avd = avdName(adb, serial, env);
  if (avd !== DEFAULT_AVD) {
    throw new Error(
      `Refusing to use ${serial}: expected AVD "${DEFAULT_AVD}", found ${
        avd === null ? "unreadable AVD name" : `"${avd}"`
      }. This skill refuses to install, reverse ports, or clear data on any other device.`,
    );
  }
  return true;
}

function normalizeLstart(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ");
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function psProcessInfo(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const result = spawnSyncQuiet(
    "ps",
    ["-ww", "-o", "pid=,ppid=,pgid=,lstart=,command=", "-p", String(pid)],
    { timeout: 5_000 },
  );
  if (result.status !== 0) return null;
  const line = (result.stdout || "")
    .split("\n")
    .map((entry) => entry.trim())
    .find(Boolean);
  if (!line) return null;
  const match = line.match(
    /^(\d+)\s+(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/,
  );
  if (!match) return null;
  return {
    pid: Number(match[1]),
    ppid: Number(match[2]),
    pgid: Number(match[3]),
    lstart: normalizeLstart(match[4]),
    command: match[5].trim(),
  };
}

function psProcessTable() {
  const result = spawnSyncQuiet("ps", ["-axww", "-o", "pid=,ppid=,pgid=,stat=,command="], {
    timeout: 8_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  const rows = [];
  for (const rawLine of (result.stdout || "").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      pgid: Number(match[3]),
      stat: match[4],
      command: match[5],
    });
  }
  return rows;
}

function pgidMembers(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 1) return [];
  const table = psProcessTable();
  if (table === null) return null;
  return table.filter((row) => row.pgid === pgid && !row.stat.startsWith("Z"));
}

function serverCommandPattern(stateDir, port) {
  return `apps/server/src/bin\\.ts.*\\bserve\\b.*--base-dir\\s+${escapeRegExp(
    stateDir,
  )}.*--port\\s+${String(port)}(?:\\s|$)`;
}

function metroCommandPattern(port) {
  return `expo\\s+start.*--dev-client.*--scheme\\s+t3code-dev.*--lan.*--port\\s+${String(
    port,
  )}(?:\\s|$)`;
}

async function captureProcessIdentity(pid, { kind, commandPattern }) {
  const deadline = Date.now() + 4_000;
  let lastInfo = null;
  while (Date.now() < deadline) {
    const info = psProcessInfo(pid);
    if (info) {
      lastInfo = info;
      let matches = false;
      try {
        matches = new RegExp(commandPattern).test(info.command);
      } catch {}
      if (matches && !FORBIDDEN_PROCESS_RE.test(info.command)) {
        if (!Number.isInteger(info.pgid) || info.pgid <= 1 || info.pgid === NodeProcess.pid) {
          throw new Error(
            `Spawned ${kind} process ${pid} has unusable process group ${info.pgid}.`,
          );
        }
        return {
          pid,
          pgid: info.pgid,
          lstart: info.lstart,
          commandPattern,
        };
      }
    }
    await sleep(50);
  }
  const detail = lastInfo
    ? `last observed command did not match the expected ${kind} command: ${redactSecrets(lastInfo.command)}`
    : "process was not visible to ps";
  throw new Error(`Could not capture start identity for spawned ${kind} pid ${pid}: ${detail}`);
}

function normalizeIdentity(identity) {
  if (!identity || typeof identity !== "object") return null;
  const pid = Number(identity.pid);
  const pgid = Number(identity.pgid);
  const lstart = typeof identity.lstart === "string" ? normalizeLstart(identity.lstart) : "";
  const commandPattern = typeof identity.commandPattern === "string" ? identity.commandPattern : "";
  if (
    !Number.isInteger(pid) ||
    pid <= 1 ||
    !Number.isInteger(pgid) ||
    pgid <= 1 ||
    pgid !== pid ||
    !lstart ||
    !commandPattern ||
    pid === NodeProcess.pid ||
    pgid === NodeProcess.pid
  ) {
    return null;
  }
  return { pid, pgid, lstart, commandPattern };
}

function verifyServiceIdentity(rawIdentity, options = {}) {
  const identity = normalizeIdentity(rawIdentity);
  if (!identity) {
    return {
      exists: false,
      verified: false,
      identity: null,
      observed: null,
      members: [],
      reason: "missing or invalid recorded process identity; refusing to send any signal",
    };
  }
  const info = psProcessInfo(identity.pid);
  if (!info) {
    if (processAlive(identity.pid)) {
      return {
        exists: true,
        verified: false,
        identity,
        observed: null,
        members: [],
        reason: `recorded PID ${identity.pid} is alive but ps failed to inspect its start identity; refusing to signal`,
      };
    }
    const members = pgidMembers(identity.pgid);
    if (members === null) {
      return {
        exists: true,
        verified: false,
        identity,
        observed: null,
        members: [],
        reason: `process table unavailable; cannot confirm process group ${identity.pgid} exited`,
      };
    }
    return {
      exists: false,
      verified: false,
      identity,
      observed: null,
      members,
      reason: `recorded PID ${identity.pid} is not running`,
    };
  }
  const observed = {
    pid: info.pid,
    ppid: info.ppid,
    pgid: info.pgid,
    lstart: info.lstart,
    command: redactSecrets(info.command),
  };
  if (info.lstart !== identity.lstart) {
    return {
      exists: true,
      verified: false,
      identity,
      observed,
      members: [],
      reason: `lstart mismatch for PID ${identity.pid}: recorded "${identity.lstart}", observed "${info.lstart}"`,
    };
  }
  if (FORBIDDEN_PROCESS_RE.test(info.command)) {
    return {
      exists: true,
      verified: false,
      identity,
      observed,
      members: [],
      reason: `PID ${identity.pid} command matches forbidden qemu/emulator/ChaosPixel pattern`,
    };
  }
  if (info.pgid !== identity.pgid) {
    return {
      exists: true,
      verified: false,
      identity,
      observed,
      members: [],
      reason: `pgid mismatch for PID ${identity.pid}: recorded ${identity.pgid}, observed ${info.pgid}`,
    };
  }
  const expectedPattern =
    typeof options.expectedPattern === "string" && options.expectedPattern.length > 0
      ? options.expectedPattern
      : identity.commandPattern;
  let matches = false;
  try {
    matches =
      new RegExp(identity.commandPattern).test(info.command) &&
      new RegExp(expectedPattern).test(info.command);
  } catch {
    matches = false;
  }
  if (!matches) {
    return {
      exists: true,
      verified: false,
      identity,
      observed,
      members: [],
      reason: `command for PID ${identity.pid} does not match the expected service command`,
    };
  }
  const table = psProcessTable();
  if (table === null) {
    return {
      exists: true,
      verified: false,
      identity,
      observed,
      members: [],
      reason: "process table unavailable; cannot verify process group ownership",
    };
  }
  const members = table.filter((row) => row.pgid === identity.pgid && !row.stat.startsWith("Z"));
  const byPid = new Map(table.map((row) => [row.pid, row]));
  const isDescendantOfLeader = (pid) => {
    let current = byPid.get(pid);
    for (let hops = 0; current && hops < 32; hops += 1) {
      if (current.ppid === identity.pid) return true;
      if (current.ppid <= 1) return false;
      current = byPid.get(current.ppid);
    }
    return false;
  };
  for (const member of members) {
    if (FORBIDDEN_PROCESS_RE.test(member.command)) {
      return {
        exists: true,
        verified: false,
        identity,
        observed,
        members: members.map((entry) => ({
          pid: entry.pid,
          command: redactSecrets(entry.command),
        })),
        reason: `process group ${identity.pgid} contains forbidden process ${member.pid} (qemu/emulator/ChaosPixel)`,
      };
    }
    if (member.pid === identity.pid) continue;
    if (isDescendantOfLeader(member.pid)) continue;
    let matchesServicePattern = false;
    try {
      matchesServicePattern = new RegExp(expectedPattern).test(member.command);
    } catch {}
    if (!matchesServicePattern) {
      return {
        exists: true,
        verified: false,
        identity,
        observed,
        members: members.map((entry) => ({
          pid: entry.pid,
          command: redactSecrets(entry.command),
        })),
        reason: `process group ${identity.pgid} contains process ${member.pid} that is not verifiably part of the spawned service`,
      };
    }
  }
  return {
    exists: true,
    verified: true,
    identity,
    observed,
    members: members.map((entry) => ({
      pid: entry.pid,
      command: redactSecrets(entry.command),
    })),
    reason: null,
  };
}

function sendVerifiedSignal(rawIdentity, signal, options = {}) {
  const verification = verifyServiceIdentity(rawIdentity, options);
  if (!verification.verified) return { sent: false, verification };
  const { pid, pgid } = verification.identity;
  try {
    NodeProcess.kill(-pgid, signal);
    return { sent: true, verification };
  } catch (error) {
    if (error?.code === "ESRCH") {
      const again = verifyServiceIdentity(rawIdentity, options);
      if (!again.verified) return { sent: false, verification: again };
      try {
        NodeProcess.kill(pid, signal);
        return { sent: true, verification: again };
      } catch (pidError) {
        return {
          sent: false,
          verification: again,
          error: pidError?.code ?? String(pidError),
        };
      }
    }
    return { sent: false, verification, error: error?.code ?? String(error) };
  }
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    NodeProcess.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === "object" && error.code === "EPERM");
  }
}

function readClaimOwner(directory) {
  try {
    const ownerFile = NodePath.join(directory, "owner.json");
    const stat = lstatOrNull(ownerFile);
    if (stat?.isSymbolicLink()) return null;
    return JSON.parse(NodeFS.readFileSync(ownerFile, "utf8"));
  } catch {
    return null;
  }
}

function claimOwnerRunId(owner) {
  if (!owner || typeof owner !== "object") return null;
  return owner.runId ?? owner.RUN_ID ?? null;
}

function claimOwnerPid(owner) {
  if (!owner || typeof owner !== "object") return null;
  return Number(owner.pid ?? owner.PID);
}

function isClaimOwnerAlive(owner) {
  if (!owner || typeof owner !== "object") return false;
  const pid = claimOwnerPid(owner);
  if (!Number.isInteger(pid) || pid <= 1) return false;
  const lstartValue = owner.lstart ?? owner.LSTART;
  const lstart =
    typeof lstartValue === "string" && lstartValue.trim().length > 0
      ? normalizeLstart(lstartValue)
      : null;
  if (lstart !== null) {
    const info = psProcessInfo(pid);
    if (!info) return false;
    if (info.lstart !== lstart) return false;
    const pattern = owner.commandPattern ?? owner.COMMAND_PATTERN;
    if (typeof pattern === "string" && pattern.length > 0) {
      try {
        if (!new RegExp(pattern).test(info.command)) return false;
      } catch {
        return false;
      }
    }
    if (FORBIDDEN_PROCESS_RE.test(info.command)) return false;
    return true;
  }
  return processAlive(pid);
}

function claimPort(port, runId, stateDir) {
  NodeFS.mkdirSync(PORT_CLAIM_ROOT, { recursive: true });
  const directory = NodePath.join(PORT_CLAIM_ROOT, `port-${port}`);
  const launcherInfo = psProcessInfo(NodeProcess.pid);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      NodeFS.mkdirSync(directory);
      const initialOwner = {
        runId,
        pid: NodeProcess.pid,
        ...(launcherInfo ? { lstart: launcherInfo.lstart } : {}),
        commandPattern: "mobile-verify-env\\.mjs",
        stateDir,
        role: "launcher",
        claimedAt: new Date().toISOString(),
      };
      const ownerFile = NodePath.join(directory, "owner.json");
      NodeFS.writeFileSync(ownerFile, `${JSON.stringify(initialOwner, null, 2)}\n`, {
        mode: 0o600,
      });
      return true;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const owner = readClaimOwner(directory);
      if (owner !== null && isClaimOwnerAlive(owner)) return false;
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  }
  return false;
}

function updatePortClaimOwner(port, { runId, stateDir, identity, role }) {
  const directory = NodePath.join(PORT_CLAIM_ROOT, `port-${port}`);
  const directoryStat = lstatOrNull(directory);
  if (!directoryStat || directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
    throw new Error(`Port claim directory for ${port} is missing or unsafe: ${directory}`);
  }
  const owner = readClaimOwner(directory);
  if (claimOwnerRunId(owner) !== runId) {
    throw new Error(`Port claim for ${port} is no longer owned by run ${runId}.`);
  }
  const normalized = normalizeIdentity(identity);
  if (!normalized) throw new Error(`Cannot record invalid process identity in port claim ${port}.`);
  const ownerFile = NodePath.join(directory, "owner.json");
  const ownerStat = lstatOrNull(ownerFile);
  if (ownerStat?.isSymbolicLink()) {
    throw new Error(`Refusing symlinked port claim owner file: ${ownerFile}`);
  }
  const nextOwner = {
    runId,
    pid: normalized.pid,
    pgid: normalized.pgid,
    lstart: normalized.lstart,
    commandPattern: normalized.commandPattern,
    stateDir,
    role,
    claimedAt: owner?.claimedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  NodeFS.writeFileSync(ownerFile, `${JSON.stringify(nextOwner, null, 2)}\n`, { mode: 0o600 });
  NodeFS.chmodSync(ownerFile, 0o600);
  return nextOwner;
}

function inspectPortClaimOwnership(port, runId) {
  const directory = NodePath.join(PORT_CLAIM_ROOT, `port-${port}`);
  const directoryStat = lstatOrNull(directory);
  if (!directoryStat) {
    return {
      directoryExists: false,
      owned: false,
      owner: null,
      ownerRunId: null,
      reason: `no port claim directory for port ${port}`,
    };
  }
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
    return {
      directoryExists: true,
      owned: false,
      owner: null,
      ownerRunId: null,
      reason: `unsafe port claim path for port ${port}`,
    };
  }
  const owner = readClaimOwner(directory);
  if (owner === null) {
    return {
      directoryExists: true,
      owned: false,
      owner: null,
      ownerRunId: null,
      reason: `missing or unreadable owner.json for port ${port}`,
    };
  }
  const ownerRunId = claimOwnerRunId(owner);
  if (ownerRunId === null) {
    return {
      directoryExists: true,
      owned: false,
      owner,
      ownerRunId: null,
      reason: `port ${port} claim has no runId`,
    };
  }
  if (ownerRunId !== runId) {
    return {
      directoryExists: true,
      owned: false,
      owner,
      ownerRunId,
      reason: `port ${port} claim is owned by another run (${ownerRunId})`,
    };
  }
  return { directoryExists: true, owned: true, owner, ownerRunId, reason: null };
}

function releasePortClaim(port, runId) {
  const directory = NodePath.join(PORT_CLAIM_ROOT, `port-${port}`);
  if (!NodeFS.existsSync(directory)) return true;
  const ownership = inspectPortClaimOwnership(port, runId);
  if (!ownership.owned) return false;
  NodeFS.rmSync(directory, { recursive: true, force: true });
  try {
    NodeFS.rmdirSync(PORT_CLAIM_ROOT);
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST") {
      throw error;
    }
  }
  return !NodeFS.existsSync(directory);
}

function listenerPids(port) {
  const result = spawnSyncQuiet("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
    timeout: 8_000,
  });
  if (result.status !== 0 && !result.stdout) return [];
  return [
    ...new Set(
      (result.stdout || "")
        .split(/\s+/)
        .map((value) => Number(value.trim()))
        .filter((value) => Number.isInteger(value) && value > 1),
    ),
  ];
}

function probePortFree(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    if (listenerPids(port).length > 0) {
      resolve(false);
      return;
    }
    const server = NodeNet.createServer();
    const finish = (free) => {
      server.removeAllListeners();
      try {
        server.close();
      } catch {}
      resolve(free);
    };
    server.once("error", () => finish(false));
    server.once("listening", () => server.close(() => finish(true)));
    server.listen({ port, host, exclusive: true });
  });
}

async function reservePort(runId, options) {
  const { preferred, start, maxTries = 240, exclude = null, label, stateDir } = options;
  if (preferred !== undefined && preferred !== null) {
    const port = Number(preferred);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid ${label} port: ${preferred}`);
    }
    if (exclude !== null && port === exclude) {
      throw new Error(`${label} port must differ from the other reserved port (${port}).`);
    }
    if (!claimPort(port, runId, stateDir)) {
      throw new Error(`${label} port ${port} is claimed by another verification run.`);
    }
    if (!(await probePortFree(port))) {
      releasePortClaim(port, runId);
      throw new Error(`${label} port ${port} is already in use.`);
    }
    return port;
  }
  for (let offset = 0; offset < maxTries; offset += 1) {
    const port = start + offset;
    if (port > 65535) break;
    if (exclude !== null && port === exclude) continue;
    if (!claimPort(port, runId, stateDir)) continue;
    if (await probePortFree(port)) return port;
    releasePortClaim(port, runId);
  }
  throw new Error(`Could not find a free ${label} port starting at ${start}.`);
}

function manifestPathFor(stateDir) {
  return NodePath.join(stateDir, MANIFEST_FILE);
}

function readManifestFile(file) {
  const stat = lstatOrNull(file);
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Refusing unsafe manifest path: ${file}`);
  }
  return JSON.parse(NodeFS.readFileSync(file, "utf8"));
}

function readManifest(stateDir) {
  return readManifestFile(manifestPathFor(stateDir));
}

function writeManifest(stateDir, manifest) {
  NodeFS.mkdirSync(stateDir, { recursive: true });
  const file = manifestPathFor(stateDir);
  const existing = lstatOrNull(file);
  if (existing?.isSymbolicLink()) {
    throw new Error(`Refusing symlinked manifest path: ${file}`);
  }
  NodeFS.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  NodeFS.chmodSync(file, 0o600);
  return file;
}

function tailFile(file, lines = 12) {
  try {
    const text = NodeFS.readFileSync(file, "utf8");
    return redactSecrets(text.trimEnd().split("\n").slice(-lines).join("\n"));
  } catch {
    return "";
  }
}

function removeTree(target) {
  if (!NodeFS.existsSync(target)) return true;
  const attempt = (step) => {
    try {
      step();
    } catch {}
  };
  attempt(() => NodeFS.rmSync(target, { recursive: true, force: true }));
  if (NodeFS.existsSync(target)) {
    attempt(() =>
      NodeChildProcess.execFileSync("chmod", ["-R", "u+rwX", target], { stdio: "ignore" }),
    );
  }
  if (NodeFS.existsSync(target)) {
    attempt(() => NodeFS.rmSync(target, { recursive: true, force: true }));
  }
  return !NodeFS.existsSync(target);
}

function spawnDetached(command, args, { cwd, env, logFile, stateDir }) {
  if (!stateDir) throw new Error("spawnDetached requires stateDir for log path validation.");
  assertSafeStateLayout(stateDir);
  NodeFS.mkdirSync(NodePath.dirname(logFile), { recursive: true });
  const safeLogFile = assertSafeLogPath(logFile, stateDir);
  const fd = NodeFS.openSync(
    safeLogFile,
    NodeFS.constants.O_CREAT |
      NodeFS.constants.O_WRONLY |
      NodeFS.constants.O_APPEND |
      NodeFS.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    NodeFS.fchmodSync(fd, 0o600);
  } catch {}
  let child;
  try {
    child = NodeChildProcess.spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", fd, fd],
    });
  } finally {
    try {
      NodeFS.closeSync(fd);
    } catch {}
  }
  if (!child.pid) throw new Error(`Failed to spawn ${command} ${args.join(" ")}`);
  child.unref();
  return child.pid;
}

function recordedServiceRunning(rawIdentity) {
  const identity = normalizeIdentity(rawIdentity);
  if (!identity) return false;
  const info = psProcessInfo(identity.pid);
  if (!info && processAlive(identity.pid)) return true;
  if (info && info.lstart === identity.lstart) return true;
  const members = pgidMembers(identity.pgid);
  if (members === null) return true;
  return members.length > 0;
}

async function stopProcessGroup(rawIdentity, port, graceMs = 15_000, options = {}) {
  const identity = normalizeIdentity(rawIdentity);
  const rawPid = Number(rawIdentity?.pid);
  const rawPgid = Number(rawIdentity?.pgid);
  const base = {
    pid: identity?.pid ?? (Number.isInteger(rawPid) ? rawPid : 0),
    pgid: identity?.pgid ?? (Number.isInteger(rawPgid) ? rawPgid : 0),
    stopped: false,
    sent: null,
  };
  if (!identity) {
    return {
      ...base,
      unverified: true,
      reason: "missing or invalid process identity; refusing to send any signal",
    };
  }
  const initial = verifyServiceIdentity(rawIdentity, options);
  if (!initial.exists) {
    const members = Array.isArray(initial.members) ? initial.members : [];
    if (members.length > 0) {
      return {
        ...base,
        stopped: false,
        unverified: true,
        reason: `recorded PID ${identity.pid} is gone but process group ${identity.pgid} still has ${members.length} unverified member(s); refusing to signal`,
        remainingGroupPids: members.map((member) => ({
          pid: member.pid,
          command: redactSecrets(member.command),
        })),
      };
    }
    const listeners = listenerPids(port);
    if (listeners.length > 0) {
      return {
        ...base,
        stopped: false,
        sent: null,
        reason: `recorded PID ${identity.pid} already exited, but port ${port} is held by unrelated listener(s) ${listeners.join(
          ",",
        )}; refusing to touch them`,
        remainingListeners: listeners,
      };
    }
    return { ...base, stopped: true, sent: null, alreadyExited: true };
  }
  if (!initial.verified) {
    return {
      ...base,
      stopped: false,
      sent: null,
      unverified: true,
      reason: initial.reason,
      observed: initial.observed ?? null,
    };
  }
  const term = sendVerifiedSignal(rawIdentity, "SIGTERM", options);
  if (!term.sent) {
    return {
      ...base,
      stopped: false,
      sent: null,
      unverified: true,
      reason:
        term.verification.reason ?? term.error ?? "ownership could not be verified before SIGTERM",
      observed: term.verification.observed ?? null,
    };
  }
  let sent = "SIGTERM";
  const portBusy = () => listenerPids(port).length > 0;
  const done = () => !recordedServiceRunning(rawIdentity) && !portBusy();
  const termDeadline = Date.now() + graceMs;
  while (Date.now() < termDeadline) {
    if (done()) return { ...base, stopped: true, sent };
    await sleep(200);
  }
  if (done()) return { ...base, stopped: true, sent };
  const kill = sendVerifiedSignal(rawIdentity, "SIGKILL", options);
  if (!kill.sent) {
    if (done()) return { ...base, stopped: true, sent };
    return {
      ...base,
      stopped: false,
      sent,
      unverified: true,
      reason:
        kill.verification.reason ??
        kill.error ??
        "ownership could not be verified before SIGKILL; refusing to signal",
      observed: kill.verification.observed ?? null,
      remainingListeners: listenerPids(port),
    };
  }
  sent = "SIGKILL";
  const killDeadline = Date.now() + 5_000;
  while (Date.now() < killDeadline) {
    if (done()) return { ...base, stopped: true, sent };
    await sleep(150);
  }
  return { ...base, stopped: done(), sent, remainingListeners: listenerPids(port) };
}

async function fetchText(url, timeoutMs = 2_000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  return { ok: response.ok, status: response.status, text };
}

function requiredBotTablesPresent(botsDbPath) {
  const required = [
    "bots",
    "chats",
    "chat_bindings",
    "bot_home_files",
    "bot_memory_revisions",
    "bot_home_snapshot_state",
    "bot_home_snapshot_files",
    "items",
    "waits",
    "automations",
    "bot_automation_runs",
    "bot_automation_suggestions",
    "connector_accounts",
    "bot_groups",
    "bot_group_members",
    "bot_group_threads",
    "bot_group_messages",
    "bot_chat_history_segments",
    "bot_thread_control",
    "bot_outbox_actions",
    "bot_workers",
    "bot_run_outcomes",
  ];
  let db;
  try {
    db = new NodeSqlite.DatabaseSync(botsDbPath, { readOnly: true, timeout: 3_000 });
    const rows = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${required
          .map(() => "?")
          .join(", ")})`,
      )
      .all(...required);
    const found = new Set(rows.map((row) => row.name));
    return required.filter((name) => !found.has(name));
  } catch {
    return required;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

async function waitForServerReady({ port, baseDir, pid, timeoutMs, env: _env }) {
  const deadline = Date.now() + timeoutMs;
  const envUrl = `http://127.0.0.1:${port}/.well-known/t3/environment`;
  const envIdFile = NodePath.join(baseDir, "userdata", "environment-id");
  const stateDb = NodePath.join(baseDir, "userdata", "statev2.sqlite");
  const botsDb = NodePath.join(baseDir, "bots", "userdata", "bots.sqlite");
  let lastError = "not started";
  while (Date.now() < deadline) {
    if (pid && !processAlive(pid)) {
      throw new Error(`Backend process ${pid} exited before becoming ready (${lastError}).`);
    }
    try {
      const response = await fetchText(envUrl, 2_500);
      if (response.ok) {
        const parsed = JSON.parse(response.text);
        if (parsed.environmentId && NodeFS.existsSync(envIdFile) && NodeFS.existsSync(stateDb)) {
          if (NodeFS.existsSync(botsDb)) {
            const missing = requiredBotTablesPresent(botsDb);
            if (missing.length === 0) {
              return parsed;
            }
            lastError = `bot tables not migrated yet: ${missing.slice(0, 4).join(", ")}`;
          } else {
            lastError = "bots.sqlite not created yet";
          }
        } else {
          lastError = "environment files not created yet";
        }
      } else {
        lastError = `health status ${response.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(350);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for backend on port ${port}: ${redactSecrets(lastError)}`,
  );
}

async function waitForMetroReady({ port, pid, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  const statusUrl = `http://127.0.0.1:${port}/status`;
  let lastError = "not started";
  while (Date.now() < deadline) {
    if (pid && !processAlive(pid)) {
      throw new Error(`Metro process ${pid} exited before becoming ready (${lastError}).`);
    }
    try {
      const response = await fetchText(statusUrl, 2_500);
      if (response.ok && response.text.includes("packager-status:running")) {
        return;
      }
      lastError = `status ${response.status}: ${response.text.slice(0, 80)}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(400);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for Metro on port ${port}: ${redactSecrets(lastError)}`,
  );
}

function agentDevice(args, { env, session, timeoutMs = 120_000 } = {}) {
  const fullArgs = [AGENT_DEVICE, ...args];
  if (session && !args.includes("--session")) fullArgs.push("--session", session);
  fullArgs.push("--json");
  const result = spawnSyncQuiet(NodeProcess.execPath, fullArgs, {
    cwd: REPO,
    env,
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  let parsed = null;
  const stdout = result.stdout || "";
  const jsonStart = stdout.indexOf("{");
  const jsonEnd = stdout.lastIndexOf("}");
  if (jsonStart !== -1 && jsonEnd >= jsonStart) {
    try {
      parsed = JSON.parse(stdout.slice(jsonStart, jsonEnd + 1));
    } catch {}
  }
  if (result.error) {
    return { ok: false, error: redactSecrets(result.error.message), data: null };
  }
  if (!parsed) {
    return {
      ok: false,
      error: redactSecrets((result.stderr || stdout || `exit ${result.status}`).slice(-500)),
      data: null,
    };
  }
  if (!parsed.success || result.status !== 0) {
    const message =
      parsed.error?.message || parsed.error?.code || result.stderr || `exit ${result.status}`;
    return { ok: false, error: redactSecrets(String(message)), data: null };
  }
  return { ok: true, error: null, data: parsed.data ?? null };
}

function collectStrings(value, out = [], depth = 0) {
  if (depth > 12 || value === null || value === undefined) return out;
  if (typeof value === "string") {
    if (value.length > 0 && value.length < 4096) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1);
    return out;
  }
  if (typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "ref" || key === "rect" || key === "viewport") continue;
      if (typeof child === "string") out.push(child);
      else collectStrings(child, out, depth + 1);
    }
  }
  return out;
}

function snapshotAgent(env, session, timeoutMs = 30_000) {
  return agentDevice(["snapshot", "--session", session], { env, session, timeoutMs });
}

const SAFE_UI_LABELS = [
  "Chats",
  "Settings",
  "Bots",
  "Threads",
  "Pulls",
  "Usage",
  "No threads yet",
  "Create a bot",
  "No bots in this folder yet.",
  "Star-C 主理",
  "Connect",
  "Connect to",
  "Add environment",
  "Welcome",
  "Get started",
  "Pairing",
  "Pair device",
  "Scan QR",
  "Connections",
  "Continue",
  "Loading environments",
  "No environments connected",
  "No environments connected yet.",
  "Failed to pair",
  "Could not pair",
  "Pairing failed",
];

function summarizeUiSnapshot(data) {
  const strings = collectStrings(data);
  const labels = SAFE_UI_LABELS.filter((label) => strings.some((text) => text.includes(label)));
  const has = (label) => labels.includes(label);
  let screenHint = "unknown";
  if (has("No threads yet") || has("Star-C 主理") || has("Create a bot") || has("Chats")) {
    screenHint = "home";
  } else if (
    has("Add environment") ||
    has("Connect") ||
    has("Connect to") ||
    has("Connections") ||
    has("Pairing") ||
    has("Pair device") ||
    has("Scan QR") ||
    has("No environments connected") ||
    has("No environments connected yet.")
  ) {
    screenHint = "pairing";
  } else if (has("Welcome") || has("Get started") || has("Continue")) {
    screenHint = "onboarding";
  }
  return { nodeCount: strings.length, screenHint, labels };
}

function readPairingServerState(stateDir) {
  const stateDb = NodePath.join(stateDir, "userdata", "statev2.sqlite");
  let db;
  try {
    db = new NodeSqlite.DatabaseSync(stateDb, { readOnly: true, timeout: 2_000 });
    const pairingRow = db
      .prepare("SELECT COUNT(*) AS count FROM auth_pairing_links WHERE consumed_at IS NOT NULL")
      .get();
    const sessionRow = db
      .prepare(
        "SELECT COUNT(*) AS count FROM auth_sessions WHERE last_connected_at IS NOT NULL AND revoked_at IS NULL",
      )
      .get();
    return {
      available: true,
      consumedPairingLinks: Number(pairingRow?.count ?? 0),
      connectedSessions: Number(sessionRow?.count ?? 0),
    };
  } catch {
    return { available: false, consumedPairingLinks: 0, connectedSessions: 0 };
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function readStateEnvironmentId(stateDir) {
  try {
    return NodeFS.readFileSync(
      NodePath.join(stateDir, "userdata", "environment-id"),
      "utf8",
    ).trim();
  } catch {
    return "";
  }
}

async function waitForAppLoaded({ env, session, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  const markers = [
    "Add environment",
    "No environments connected",
    "Loading environments",
    "Bots",
    "Threads",
    "Connections",
    "Welcome",
    "Settings",
  ];
  let lastSummary = null;
  while (Date.now() < deadline) {
    const result = snapshotAgent(env, session, 30_000);
    if (result.ok) {
      const strings = collectStrings(result.data);
      lastSummary = summarizeUiSnapshot(result.data);
      if (markers.some((marker) => strings.some((text) => text.includes(marker)))) {
        return true;
      }
    }
    await sleep(900);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for the Chaos mobile UI to load (${JSON.stringify(
      lastSummary ?? { nodeCount: 0, screenHint: "unknown", labels: [] },
    )})`,
  );
}

async function waitForPairedHome({
  env,
  session,
  timeoutMs,
  seeded,
  stateDir,
  expectedEnvironmentId,
}) {
  const deadline = Date.now() + timeoutMs;
  let lastSummary = null;
  let lastServerState = null;
  let lastEnvironmentIdMatches = false;
  while (Date.now() < deadline) {
    const result = snapshotAgent(env, session, 30_000);
    if (result.ok) {
      const strings = collectStrings(result.data);
      const summary = summarizeUiSnapshot(result.data);
      const serverState = readPairingServerState(stateDir);
      const stateEnvironmentId = readStateEnvironmentId(stateDir);
      const environmentIdMatches =
        expectedEnvironmentId !== undefined && expectedEnvironmentId !== null
          ? stateEnvironmentId === expectedEnvironmentId
          : stateEnvironmentId.length > 0;
      const serverConnected =
        serverState.available &&
        serverState.consumedPairingLinks > 0 &&
        serverState.connectedSessions > 0 &&
        environmentIdMatches;
      lastSummary = summary;
      lastServerState = serverState;
      lastEnvironmentIdMatches = environmentIdMatches;
      const hasSeed = strings.some((text) => text.includes("Star-C 主理"));
      const hasSeededHome = strings.some(
        (text) =>
          text.includes("Chaos Code") ||
          text.includes("整理 Android 基线截图文档") ||
          text.includes("Threads") ||
          text.includes("No threads yet"),
      );
      const hasEmptyHome =
        strings.some(
          (text) =>
            text.includes("No threads yet") ||
            text.includes("Create a bot") ||
            text.includes("No bots in this folder yet."),
        ) && strings.some((text) => text.includes("Chats") || text.includes("Settings"));
      if (seeded && hasSeed && hasSeededHome && serverConnected) {
        return { data: result.data, serverState, environmentIdMatches, screen: summary };
      }
      if (!seeded && hasEmptyHome && serverConnected) {
        return { data: result.data, serverState, environmentIdMatches, screen: summary };
      }
      if (strings.some((text) => /Failed to pair|Could not pair|Pairing failed/i.test(text))) {
        throw new Error(
          `Pairing failed in the app (${JSON.stringify({
            screen: summary,
            server: serverState,
            environmentIdMatches,
          })})`,
        );
      }
    }
    await sleep(900);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for the paired ${
      seeded ? "home screen with seeded projects and Bots" : "empty home screen (--skip-seed)"
    } (${JSON.stringify({
      screen: lastSummary ?? { nodeCount: 0, screenHint: "unknown", labels: [] },
      server: lastServerState,
      environmentIdMatches: lastEnvironmentIdMatches,
    })})`,
  );
}

function openDevClientUrl(metroPort) {
  const metroUrl = `http://127.0.0.1:${metroPort}`;
  return `t3code-dev://expo-development-client/?url=${encodeURIComponent(
    metroUrl,
  )}&disableOnboarding=1&disableFab=1&disableAutoLaunch=1`;
}

async function commandDoctor(flags) {
  const serial = flags.serial || DEFAULT_SERIAL;
  const env = toolEnvironment();
  const adb = findAdb(env);
  const emulator = findEmulator(env);
  const vp = findVp(env);
  const results = [];
  const check = (name, ok, detail) => {
    const safeDetail = redactSecrets(detail || "");
    results.push({ name, ok: Boolean(ok), detail: safeDetail });
    NodeProcess.stdout.write(`${ok ? "PASS" : "FAIL"} ${name} — ${safeDetail}\n`);
  };

  check("adb available", Boolean(adb), adb || "adb not found under ANDROID_HOME/platform-tools");
  check(
    `${serial} is emulator-*`,
    typeof serial === "string" && serial.startsWith("emulator-"),
    typeof serial === "string" && serial.startsWith("emulator-")
      ? "emulator serial"
      : "physical/non-emulator serials are refused",
  );
  const devices = adb ? adbDevices(adb, env) : [];
  const deviceEntry = devices.find((entry) => entry.serial === serial);
  check(
    `${serial} online`,
    deviceEntry?.state === "device",
    deviceEntry
      ? `state=${deviceEntry.state}`
      : `not listed (${devices.map((d) => `${d.serial}:${d.state}`).join(", ") || "no devices"})`,
  );
  const booted = adb ? deviceBooted(adb, serial, env) : false;
  check(
    `${serial} booted`,
    booted,
    booted ? "sys.boot_completed=1" : "sys.boot_completed is not 1",
  );
  let avd = null;
  if (adb && booted && (serial === DEFAULT_SERIAL || serial.startsWith("emulator-"))) {
    avd = avdName(adb, serial, env);
    check(
      `AVD is ${DEFAULT_AVD}`,
      avd === DEFAULT_AVD,
      avd ? `avd=${avd}` : "could not read emulator AVD name",
    );
  }
  check(
    `${PACKAGE_NAME} installed`,
    adb ? packageInstalled(adb, serial) : false,
    adb && packageInstalled(adb, serial)
      ? "pm path found"
      : `missing; run: vp run mobile:install android ${serial}`,
  );

  const emulatorList = emulator
    ? spawnSyncQuiet(emulator, ["-list-avds"], { env, timeout: 10_000 })
    : null;
  const hasAvd =
    emulatorList?.status === 0 &&
    (emulatorList.stdout || "")
      .split("\n")
      .map((line) => line.trim())
      .includes(DEFAULT_AVD);
  check(
    `emulator AVD ${DEFAULT_AVD} registered`,
    Boolean(emulator) && hasAvd,
    emulator
      ? hasAvd
        ? "emulator -list-avds includes ChaosPixel"
        : "ChaosPixel not listed"
      : "emulator binary not found",
  );

  check(
    "vp available",
    Boolean(vp),
    vp || "vp not found on PATH or ~/.local/share/vite-plus/bin/vp",
  );

  const agentDeviceExists = NodeFS.existsSync(AGENT_DEVICE);
  const versionResult = agentDeviceExists
    ? spawnSyncQuiet(NodeProcess.execPath, [AGENT_DEVICE, "--version"], {
        cwd: REPO,
        env,
        timeout: 20_000,
      })
    : null;
  check(
    "agent-device executable",
    agentDeviceExists && versionResult?.status === 0,
    agentDeviceExists
      ? `version ${(versionResult?.stdout || versionResult?.stderr || "").trim()}`
      : `missing at ${AGENT_DEVICE}`,
  );
  if (agentDeviceExists && versionResult?.status === 0) {
    const listed = agentDevice(["devices"], { env, timeoutMs: 30_000 });
    const deviceList = listed.ok ? listed.data?.devices || [] : [];
    const found = deviceList.find((device) => device.id === serial && device.booted === true);
    check(
      "agent-device sees device",
      listed.ok && Boolean(found),
      listed.ok
        ? found
          ? `${found.name || "device"} (${found.platform}) booted`
          : `not listed: ${JSON.stringify((listed.data?.devices || []).map((d) => d.id))}`
        : listed.error || "devices failed",
    );
  }

  // Port claims: list active/stale claims; manifest owns ports when a run is live.
  let manifest = null;
  if (flags["state-dir"]) {
    const stateDir = assertSafePath(flags["state-dir"], "--state-dir", { kind: "dir" });
    manifest = readManifest(stateDir);
    if (manifest === null) {
      check("manifest", true, `none at ${manifestPathFor(stateDir)}`);
    } else {
      const manifestStateDir = manifest.STATE_DIR ? NodePath.resolve(manifest.STATE_DIR) : stateDir;
      const serverIdentityCheck = manifest.serverProcessIdentity
        ? verifyServiceIdentity(manifest.serverProcessIdentity, {
            expectedPattern: serverCommandPattern(manifestStateDir, Number(manifest.SERVER_PORT)),
          })
        : null;
      const metroIdentityCheck = manifest.metroProcessIdentity
        ? verifyServiceIdentity(manifest.metroProcessIdentity, {
            expectedPattern: metroCommandPattern(Number(manifest.METRO_PORT)),
          })
        : null;
      const serverAlive = serverIdentityCheck
        ? serverIdentityCheck.verified
        : processAlive(Number(manifest.SERVER_PID));
      const metroAlive = metroIdentityCheck
        ? metroIdentityCheck.verified
        : processAlive(Number(manifest.METRO_PID));
      const serverListening = listenerPids(Number(manifest.SERVER_PORT)).length > 0;
      const metroListening = listenerPids(Number(manifest.METRO_PORT)).length > 0;
      const claimServer = readClaimOwner(
        NodePath.join(PORT_CLAIM_ROOT, `port-${manifest.SERVER_PORT}`),
      );
      const claimMetro = readClaimOwner(
        NodePath.join(PORT_CLAIM_ROOT, `port-${manifest.METRO_PORT}`),
      );
      const claimsMatch =
        claimOwnerRunId(claimServer) === manifest.RUN_ID &&
        claimOwnerRunId(claimMetro) === manifest.RUN_ID;
      const healthy = serverAlive && metroAlive && serverListening && metroListening && claimsMatch;
      let backendOk = false;
      let metroOk = false;
      if (healthy) {
        try {
          const backend = await fetchText(
            `${manifest.BACKEND_ORIGIN}/.well-known/t3/environment`,
            2_500,
          );
          backendOk = backend.ok;
        } catch {}
        try {
          const metro = await fetchText(`http://127.0.0.1:${manifest.METRO_PORT}/status`, 2_500);
          metroOk = metro.ok && metro.text.includes("packager-status:running");
        } catch {}
      }
      const manifestHealthy = healthy && backendOk && metroOk;
      check(
        "manifest active",
        manifestHealthy,
        manifestHealthy
          ? `${manifest.RUN_ID} server=${manifest.SERVER_PORT} metro=${manifest.METRO_PORT}`
          : `stale or inconsistent (${manifest.RUN_ID}); run: node ${NodePath.relative(
              REPO,
              NodeProcess.argv[1],
            )} stop --state-dir ${stateDir}`,
      );
      if (adb && manifest.SERIAL) {
        const reverse = listAdbReverse(adb, manifest.SERIAL);
        const reversePorts = Array.isArray(manifest.createdReversePorts)
          ? manifest.createdReversePorts.map(Number).filter(Number.isInteger)
          : [Number(manifest.SERVER_PORT), Number(manifest.METRO_PORT)];
        const present = reversePorts.map((port) => reverseListHasPort(reverse.stdout, port));
        check(
          "adb reverse entries present",
          reverse.ok && present.every(Boolean),
          `ports=${reversePorts
            .map((port, index) => `${port}:${present[index] ? "present" : "missing"}`)
            .join(" ")}`,
        );
      }
    }
  } else {
    check("manifest", true, "no --state-dir passed; skipped manifest check");
  }

  // Default ports: free or held by a live claim is fine; start probes forward when busy.
  const serverFree = await probePortFree(DEFAULT_SERVER_PORT);
  const metroFree = await probePortFree(DEFAULT_METRO_PORT);
  const claims = NodeFS.existsSync(PORT_CLAIM_ROOT)
    ? NodeFS.readdirSync(PORT_CLAIM_ROOT).sort()
    : [];
  check(
    "default ports free/owned",
    true,
    `server ${DEFAULT_SERVER_PORT}=${serverFree ? "free" : "busy"} metro ${DEFAULT_METRO_PORT}=${
      metroFree ? "free" : "busy"
    }${claims.length ? `; claims: ${claims.join(", ")}` : "; no claims"}`,
  );

  const failed = results.filter((result) => !result.ok);
  NodeProcess.stdout.write(
    `\ndoctor: ${results.length - failed.length} passed, ${failed.length} failed\n`,
  );
  if (failed.length > 0) {
    for (const result of failed) log(`FAIL ${result.name}: ${result.detail}`);
    NodeProcess.exit(1);
  }
  return results;
}

function resolveStopTarget(flags) {
  if (flags.manifest) {
    const manifestFile = NodePath.resolve(String(flags.manifest));
    const stateDir = NodePath.dirname(manifestFile);
    assertSafePath(stateDir, "--manifest directory", { kind: "dir" });
    return { stateDir, manifestFile };
  }
  if (!flags["state-dir"]) {
    throw new Error(
      "stop requires --state-dir <dir> (or --manifest <path>); refusing to guess another run's newest manifest.",
    );
  }
  const stateDir = assertSafePath(flags["state-dir"], "--state-dir", { kind: "dir" });
  return { stateDir, manifestFile: manifestPathFor(stateDir) };
}

function manifestOwnedReversePorts(manifest) {
  if (!Array.isArray(manifest.createdReversePorts)) {
    return {
      ok: false,
      ports: [],
      reason: "manifest has no createdReversePorts array; refusing to remove any reverse mapping",
    };
  }
  const ownedByManifest = new Set(
    [Number(manifest.SERVER_PORT), Number(manifest.METRO_PORT)].filter((port) =>
      Number.isInteger(port),
    ),
  );
  const ports = [];
  for (const raw of manifest.createdReversePorts) {
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return {
        ok: false,
        ports: [],
        reason: `invalid port in createdReversePorts: ${String(raw)}`,
      };
    }
    if (!ownedByManifest.has(port)) {
      return {
        ok: false,
        ports: [],
        reason: `createdReversePorts contains port ${port} not owned by manifest server/metro ports`,
      };
    }
    if (!ports.includes(port)) ports.push(port);
  }
  return { ok: true, ports, reason: null };
}

async function stopRecordedRun({ manifest, stateDir, keepState, env, adb }) {
  const summary = {
    runId: manifest.RUN_ID,
    stateDir,
    serial: manifest.SERIAL,
    serverPort: Number(manifest.SERVER_PORT),
    metroPort: Number(manifest.METRO_PORT),
    processes: {},
    reverse: {},
    reverseSkipped: {},
    portClaims: {},
    portClaimsPreserved: {},
    unverifiedProcesses: [],
    remainingProcesses: [],
    incompleteCleanup: false,
    recoveryGuidance: null,
    stateDirRemoved: false,
    emulatorOnline: false,
    artifactsIntact: false,
  };

  // 1. Close our agent-device session (without --shutdown: the emulator must stay booted).
  if (manifest.AGENT_DEVICE_SESSION && NodeFS.existsSync(AGENT_DEVICE)) {
    const closed = agentDevice(["close", "--session", manifest.AGENT_DEVICE_SESSION], {
      env,
      session: manifest.AGENT_DEVICE_SESSION,
      timeoutMs: 45_000,
    });
    summary.agentDeviceSessionClosed = closed.ok;
    log(
      closed.ok
        ? `closed agent-device session ${manifest.AGENT_DEVICE_SESSION}`
        : `agent-device session close: ${closed.error}`,
    );
  }

  // 2. Stop only the recorded process groups after positive lstart/command/group verification.
  const serverPort = Number(manifest.SERVER_PORT);
  const metroPort = Number(manifest.METRO_PORT);
  const manifestStateDir = manifest.STATE_DIR ? NodePath.resolve(manifest.STATE_DIR) : stateDir;
  summary.processes.metro = await stopProcessGroup(
    manifest.metroProcessIdentity,
    metroPort,
    15_000,
    { expectedPattern: metroCommandPattern(metroPort) },
  );
  summary.processes.server = await stopProcessGroup(
    manifest.serverProcessIdentity,
    serverPort,
    15_000,
    { expectedPattern: serverCommandPattern(manifestStateDir, serverPort) },
  );
  log(
    `processes: server pid=${manifest.SERVER_PID} stopped=${summary.processes.server.stopped} sent=${
      summary.processes.server.sent
    }${summary.processes.server.unverified ? ` unverified=${summary.processes.server.reason}` : ""}; metro pid=${
      manifest.METRO_PID
    } stopped=${summary.processes.metro.stopped} sent=${summary.processes.metro.sent}${
      summary.processes.metro.unverified ? ` unverified=${summary.processes.metro.reason}` : ""
    }`,
  );

  const serviceEntries = [
    {
      key: "server",
      port: serverPort,
      result: summary.processes.server,
      rawIdentity: manifest.serverProcessIdentity,
      pid: Number(manifest.SERVER_PID),
      pgid: Number(manifest.SERVER_PGID),
    },
    {
      key: "metro",
      port: metroPort,
      result: summary.processes.metro,
      rawIdentity: manifest.metroProcessIdentity,
      pid: Number(manifest.METRO_PID),
      pgid: Number(manifest.METRO_PGID),
    },
  ];
  const cleanServicePorts = new Set();
  for (const entry of serviceEntries) {
    const result = entry.result || {};
    const clean = result.stopped === true && result.unverified !== true;
    if (clean) {
      cleanServicePorts.add(entry.port);
      continue;
    }
    const pid = Number.isInteger(result.pid) ? result.pid : entry.pid;
    const pgid = Number.isInteger(result.pgid) ? result.pgid : entry.pgid;
    if (result.unverified) {
      summary.unverifiedProcesses.push({
        service: entry.key,
        pid: Number.isInteger(pid) ? pid : 0,
        pgid: Number.isInteger(pgid) ? pgid : 0,
        lstart: typeof entry.rawIdentity?.lstart === "string" ? entry.rawIdentity.lstart : null,
        reason: result.reason ?? "process ownership could not be verified",
        observed: result.observed ?? null,
      });
    }
    if (result.stopped !== true) {
      summary.remainingProcesses.push({
        service: entry.key,
        pid: Number.isInteger(pid) ? pid : 0,
        pgid: Number.isInteger(pgid) ? pgid : 0,
        sent: result.sent ?? null,
        reason: result.reason ?? "process did not stop",
        remainingListeners: Array.isArray(result.remainingListeners)
          ? result.remainingListeners
          : [],
        remainingGroupPids: Array.isArray(result.remainingGroupPids)
          ? result.remainingGroupPids
          : [],
      });
    }
  }
  // 3. Remove ONLY reverse entries this manifest recorded creating, after checking the
  // current port claim still belongs to this run and the exact mapping is still present.
  const ownedReverse = manifestOwnedReversePorts(manifest);
  const reverseFailedPorts = new Set();
  if (!ownedReverse.ok) {
    summary.reverseOwnershipError = ownedReverse.reason;
    summary.reverseClean = false;
    reverseFailedPorts.add(serverPort);
    reverseFailedPorts.add(metroPort);
    log(`adb reverse cleanup refused: ${ownedReverse.reason}`);
  } else if (ownedReverse.ports.length > 0) {
    let reverseGateOk = false;
    if (!adb || !manifest.SERIAL) {
      summary.reverseGateError = "adb or serial unavailable";
    } else {
      try {
        assertChaosPixelEmulator(adb, manifest.SERIAL, env);
        reverseGateOk = true;
      } catch (error) {
        summary.reverseGateError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!reverseGateOk) {
      log(
        `refusing adb reverse cleanup: ${summary.reverseGateError || "ChaosPixel emulator gate failed"}`,
      );
      for (const port of ownedReverse.ports) {
        summary.reverse[String(port)] = false;
        reverseFailedPorts.add(port);
      }
    } else {
      for (const port of ownedReverse.ports) {
        const portKey = String(port);
        const serviceKey = port === serverPort ? "server" : port === metroPort ? "metro" : null;
        const claimOwnership = inspectPortClaimOwnership(port, manifest.RUN_ID);
        if (!claimOwnership.owned) {
          if (!claimOwnership.directoryExists) {
            const currentReverse = listAdbReverse(adb, manifest.SERIAL);
            if (currentReverse.ok && !reverseListHasExactMapping(currentReverse.stdout, port)) {
              summary.reverse[portKey] = true;
              summary.reverseSkipped[portKey] =
                "claim already absent and exact reverse mapping is absent";
              log(`adb reverse tcp:${port}: ${summary.reverseSkipped[portKey]}`);
              continue;
            }
          }
          summary.reverse[portKey] = false;
          reverseFailedPorts.add(port);
          summary.reverseSkipped[portKey] =
            claimOwnership.ownerRunId && claimOwnership.ownerRunId !== manifest.RUN_ID
              ? `skipped: claim owned by another run (${claimOwnership.ownerRunId})`
              : `skipped: claim unowned or unreadable (${claimOwnership.reason})`;
          log(`adb reverse tcp:${port}: ${summary.reverseSkipped[portKey]}`);
          continue;
        }
        if (!serviceKey || !cleanServicePorts.has(port)) {
          summary.reverse[portKey] = false;
          reverseFailedPorts.add(port);
          summary.reverseSkipped[portKey] =
            `service ${serviceKey ?? "unknown"} cleanup incomplete; reverse mapping preserved`;
          log(`adb reverse tcp:${port}: skipped — ${summary.reverseSkipped[portKey]}`);
          continue;
        }
        const currentReverse = listAdbReverse(adb, manifest.SERIAL);
        if (!currentReverse.ok) {
          summary.reverse[portKey] = false;
          reverseFailedPorts.add(port);
          summary.reverseSkipped[portKey] = `could not inspect adb reverse mappings: ${
            currentReverse.error || "unknown error"
          }`;
          log(`adb reverse tcp:${port}: ${summary.reverseSkipped[portKey]}`);
          continue;
        }
        if (!reverseListHasExactMapping(currentReverse.stdout, port)) {
          summary.reverse[portKey] = true;
          summary.reverseSkipped[portKey] =
            `exact tcp:${port} tcp:${port} mapping not present; nothing removed`;
          log(`adb reverse tcp:${port}: ${summary.reverseSkipped[portKey]}`);
          continue;
        }
        const removed = adbRun(adb, manifest.SERIAL, ["reverse", "--remove", `tcp:${port}`], {
          timeoutMs: 15_000,
        });
        const list = listAdbReverse(adb, manifest.SERIAL);
        const stillPresent = !list.ok || reverseListHasExactMapping(list.stdout, port);
        summary.reverse[portKey] = !stillPresent;
        if (stillPresent) reverseFailedPorts.add(port);
        log(
          `adb reverse tcp:${port}: ${stillPresent ? "still present" : "removed"} (exit ${
            removed.status
          })`,
        );
      }
    }
  }
  const incompleteCleanup =
    summary.unverifiedProcesses.length > 0 ||
    summary.remainingProcesses.length > 0 ||
    !ownedReverse.ok ||
    reverseFailedPorts.size > 0;
  summary.incompleteCleanup = incompleteCleanup;

  // 4. Release ONLY claims for services that stopped cleanly, whose reverse mapping is clean,
  // and whose owner.json is ours.
  for (const entry of serviceEntries) {
    const port = entry.port;
    const portKey = String(port);
    if (!cleanServicePorts.has(port) || reverseFailedPorts.has(port)) {
      summary.portClaims[portKey] = false;
      summary.portClaimsPreserved[portKey] = !cleanServicePorts.has(port)
        ? `service ${entry.key} cleanup incomplete; claim preserved`
        : "reverse cleanup incomplete; claim preserved";
      log(`port claim ${port}: preserved (${summary.portClaimsPreserved[portKey]})`);
      continue;
    }
    const claimOwnership = inspectPortClaimOwnership(port, manifest.RUN_ID);
    if (!claimOwnership.directoryExists) {
      summary.portClaims[portKey] = true;
      log(`port claim ${port}: already absent`);
      continue;
    }
    if (!claimOwnership.owned) {
      summary.portClaims[portKey] = false;
      summary.portClaimsPreserved[portKey] = claimOwnership.ownerRunId
        ? `claim owned by another run (${claimOwnership.ownerRunId}); not released`
        : `claim unowned or unreadable (${claimOwnership.reason}); not released`;
      log(`port claim ${port}: preserved (${summary.portClaimsPreserved[portKey]})`);
      continue;
    }
    const released = releasePortClaim(port, manifest.RUN_ID);
    summary.portClaims[portKey] = released;
    if (!released) {
      summary.portClaimsPreserved[portKey] = "owned claim removal failed; claim preserved";
    }
    log(`port claim ${port}: ${released ? "released" : "not owned/removal failed"}`);
  }

  // 5. Remove the throwaway state directory only after complete, verified teardown.
  const artifactsDir = manifest.ARTIFACTS_DIR
    ? assertSafePath(manifest.ARTIFACTS_DIR, "manifest ARTIFACTS_DIR", { kind: "dir" })
    : null;
  const artifactsNestedInState = artifactsDir !== null && isInside(artifactsDir, stateDir);
  if (incompleteCleanup) {
    summary.stateDirKeptReason =
      "incomplete cleanup: preserved state dir, manifest, and affected port claims for recovery";
    summary.recoveryGuidance =
      `Cleanup incomplete: process ownership could not be verified or processes remain running. ` +
      `State dir and manifest were preserved at ${stateDir}; affected port claims were NOT released. ` +
      `Inspect unverifiedProcesses and remainingProcesses, verify or let those exact PIDs exit ` +
      `(never kill ChaosPixel/emulator), then re-run stop --state-dir ${stateDir}.`;
    log(`state dir kept (${summary.stateDirKeptReason})`);
  } else if (
    manifest.STATE_DIR_CREATED === true &&
    !keepState &&
    !manifest.KEEP_STATE &&
    !artifactsNestedInState
  ) {
    let removed = removeTree(stateDir);
    if (!removed) {
      await sleep(300);
      removed = removeTree(stateDir);
    }
    summary.stateDirRemoved = removed;
    log(`state dir ${stateDir}: ${removed ? "removed" : "could not remove"}`);
  } else {
    summary.stateDirKeptReason =
      manifest.STATE_DIR_CREATED !== true
        ? "pre-existing state dir"
        : keepState || manifest.KEEP_STATE
          ? "keep-state"
          : "artifacts nested inside state dir";
    log(`state dir kept (${summary.stateDirKeptReason})`);
  }

  // 6. Confirm the emulator is still booted/online and the artifacts remain untouched.
  if (adb && manifest.SERIAL) {
    summary.emulatorOnline =
      deviceBooted(adb, manifest.SERIAL, env) &&
      adbDevices(adb, env).some(
        (entry) => entry.serial === manifest.SERIAL && entry.state === "device",
      );
  }
  summary.artifactsIntact = artifactsDir === null ? true : NodeFS.existsSync(artifactsDir);
  let artifactFiles = [];
  if (artifactsDir && summary.artifactsIntact) {
    try {
      artifactFiles = NodeFS.readdirSync(artifactsDir).sort();
    } catch {}
  }
  summary.artifactFiles = artifactFiles;
  log(
    `emulator ${manifest.SERIAL}: ${summary.emulatorOnline ? "still online" : "NOT ONLINE"}; artifacts: ${
      summary.artifactsIntact ? "intact" : "MISSING"
    } (${artifactFiles.length} entries)`,
  );

  const portsReleased = cleanServicePorts.has(serverPort) && cleanServicePorts.has(metroPort);
  const portClaimsReleased = Object.values(summary.portClaims).every(Boolean);
  const reverseClean = ownedReverse.ok && Object.values(summary.reverse).every(Boolean);
  const stateOk = incompleteCleanup
    ? NodeFS.existsSync(stateDir)
    : summary.stateDirRemoved ||
      manifest.STATE_DIR_CREATED !== true ||
      keepState ||
      manifest.KEEP_STATE ||
      artifactsNestedInState ||
      !NodeFS.existsSync(stateDir);
  const ok =
    !incompleteCleanup &&
    portsReleased &&
    portClaimsReleased &&
    reverseClean &&
    stateOk &&
    summary.emulatorOnline &&
    summary.artifactsIntact;
  return { ok, ...summary, portsReleased, portClaimsReleased, reverseClean };
}

function printStopFailures(summary) {
  const reportProcess = (label, process) => {
    if (!process || process.stopped) return;
    if (process.unverified) {
      log(
        `${label} process ownership unverified; NO signal sent: pid=${process.pid}${
          process.pgid ? ` pgid=${process.pgid}` : ""
        } reason=${process.reason || "unknown"}`,
      );
    } else {
      log(
        `${label} process did not stop: pid=${process.pid} remaining=${JSON.stringify(
          process.remainingListeners || [],
        )}`,
      );
    }
  };
  reportProcess("server", summary.processes?.server);
  reportProcess("metro", summary.processes?.metro);
  if (summary.incompleteCleanup === true) {
    log(
      `cleanup incomplete: unverified=${summary.unverifiedProcesses?.length ?? 0} remaining=${
        summary.remainingProcesses?.length ?? 0
      }; state dir, manifest, and affected port claims were preserved`,
    );
  }
  for (const entry of summary.unverifiedProcesses || []) {
    log(
      `unverified process (${entry.service}): pid=${entry.pid} pgid=${entry.pgid} reason=${
        entry.reason || "unknown"
      }`,
    );
  }
  for (const entry of summary.remainingProcesses || []) {
    log(
      `remaining process (${entry.service}): pid=${entry.pid} pgid=${entry.pgid} sent=${
        entry.sent ?? "none"
      } reason=${entry.reason || "unknown"} listeners=${JSON.stringify(
        entry.remainingListeners || [],
      )}`,
    );
  }
  for (const [port, released] of Object.entries(summary.portClaims || {})) {
    if (!released) {
      const preserved = summary.portClaimsPreserved?.[port];
      log(`port claim ${port} was not released${preserved ? ` (${preserved})` : ""}`);
    }
  }
  if (summary.reverseOwnershipError)
    log(`adb reverse cleanup refused: ${summary.reverseOwnershipError}`);
  if (summary.reverseGateError) log(`adb reverse cleanup refused: ${summary.reverseGateError}`);
  for (const [port, reason] of Object.entries(summary.reverseSkipped || {})) {
    log(`adb reverse tcp:${port}: ${reason}`);
  }
  for (const [port, clean] of Object.entries(summary.reverse || {})) {
    if (!clean && !summary.reverseSkipped?.[port]) {
      log(`adb reverse entry for tcp:${port} is still present`);
    }
  }
  if (summary.recoveryGuidance) log(summary.recoveryGuidance);
  if (summary.emulatorOnline === false) log("emulator is not online after teardown");
  if (summary.artifactsIntact === false) log("artifacts directory is missing after teardown");
}

async function commandStop(flags) {
  const { stateDir, manifestFile } = resolveStopTarget(flags);
  const manifest = readManifestFile(manifestFile);
  if (manifest === null) {
    throw new Error(`No verify-mobile-run.json manifest at ${manifestFile}.`);
  }
  if (!manifest.SERIAL || !manifest.SERVER_PORT || !manifest.METRO_PORT) {
    throw new Error(`Manifest ${manifestFile} is missing required fields.`);
  }
  if (manifest.STATE_DIR && NodePath.resolve(manifest.STATE_DIR) !== NodePath.resolve(stateDir)) {
    throw new Error(
      `Manifest STATE_DIR ${manifest.STATE_DIR} does not match target state dir ${stateDir}; refusing to stop a mismatched manifest.`,
    );
  }
  const env = toolEnvironment();
  const adb = findAdb(env);
  const summary = await stopRecordedRun({
    manifest,
    stateDir,
    keepState: flags["keep-state"] === true,
    env,
    adb,
  });
  NodeProcess.stdout.write(`${redactSecrets(JSON.stringify(summary, null, 2))}\n`);
  if (!summary.ok) {
    printStopFailures(summary);
    NodeProcess.exit(1);
  }
}

function makeRunId() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${stamp}-${NodeCrypto.randomBytes(2).toString("hex")}`;
}

async function commandStart(flags) {
  const runId = makeRunId();
  const serial = flags.serial || DEFAULT_SERIAL;
  const seeded = !flags["skip-seed"];
  const stateDirInput = flags["state-dir"]
    ? flags["state-dir"]
    : NodePath.join("/tmp", `chaos-mobile-verify-${runId}`);
  const stateDir = assertSafePath(stateDirInput, "--state-dir", { kind: "dir" });
  const artifactsDir = assertSafePath(
    flags["artifacts-dir"] ? flags["artifacts-dir"] : NodePath.join(ARTIFACTS_ROOT, runId),
    "--artifacts-dir",
    { kind: "dir" },
  );
  assertSafeStateLayout(stateDir);
  const env = toolEnvironment();
  const adb = findAdb(env);
  const vp = findVp(env);
  const timeoutMs = Math.max(30, Number(flags.timeout || 300)) * 1000;
  if (!adb) throw new Error("adb not found under ANDROID_HOME/platform-tools.");
  if (!vp) throw new Error("vp not found on PATH or ~/.local/share/vite-plus/bin/vp.");
  const session = `verify-chaos-mobile-${runId}`;

  // Strict ChaosPixel-only gate before any install, reverse or app-data mutation.
  assertChaosPixelEmulator(adb, serial, env);

  // Refuse to stack a second run on the same state directory.
  const existingManifest = readManifest(stateDir);
  if (existingManifest) {
    const existingStateDir = existingManifest.STATE_DIR
      ? NodePath.resolve(existingManifest.STATE_DIR)
      : stateDir;
    const existingServerLive = existingManifest.serverProcessIdentity
      ? verifyServiceIdentity(existingManifest.serverProcessIdentity, {
          expectedPattern: serverCommandPattern(
            existingStateDir,
            Number(existingManifest.SERVER_PORT),
          ),
        }).verified
      : processAlive(Number(existingManifest.SERVER_PID));
    const existingMetroLive = existingManifest.metroProcessIdentity
      ? verifyServiceIdentity(existingManifest.metroProcessIdentity, {
          expectedPattern: metroCommandPattern(Number(existingManifest.METRO_PORT)),
        }).verified
      : processAlive(Number(existingManifest.METRO_PID));
    if (existingServerLive || existingMetroLive) {
      throw new Error(
        `An active verification run (${existingManifest.RUN_ID}) owns ${stateDir}. Stop it first: stop --state-dir ${stateDir}`,
      );
    }
  }

  // Doctor-like prerequisites.
  if (!deviceBooted(adb, serial, env)) {
    throw new Error(
      `${serial} is not booted/online. Boot ${DEFAULT_AVD} (with kernel.parameters=clearcpuid=waitpkg and hw.gpu.mode=swiftshader_indirect) and retry; this skill never restarts the emulator.`,
    );
  }
  assertChaosPixelEmulator(adb, serial, env);
  if (!packageInstalled(adb, serial)) {
    if (flags["skip-install"]) {
      throw new Error(
        `${PACKAGE_NAME} is not installed on ${serial} and --skip-install was passed. Run: vp run mobile:install android ${serial}`,
      );
    }
    assertChaosPixelEmulator(adb, serial, env);
    log(`installing dev client with: vp run mobile:install android ${serial}`);
    const install = NodeChildProcess.spawnSync(vp, ["run", "mobile:install", "android", serial], {
      cwd: REPO,
      env,
      stdio: "inherit",
      timeout: 30 * 60_000,
    });
    if (install.status !== 0 || !packageInstalled(adb, serial)) {
      throw new Error(`vp run mobile:install android ${serial} failed (exit ${install.status}).`);
    }
  }
  if (!NodeFS.existsSync(AGENT_DEVICE)) {
    throw new Error(`agent-device CLI not found at ${AGENT_DEVICE}.`);
  }

  let serverPort = null;
  let metroPort = null;
  let bootstrapIdentity = null;
  let serverIdentity = null;
  let bootstrapPid = null;
  let serverPid = null;
  let metroPid = null;
  let metroIdentity = null;
  let stateDirCreated = false;
  let manifest = null;
  let seedSummary = null;
  let bootstrapLog = null;
  let serverLog = null;
  let metroLog = null;
  let environmentId = null;
  const createdReversePorts = [];

  const cleanupOnFailure = async (reason) => {
    log(`start failed: ${reason}`);
    const serviceStops = { server: [], metro: [] };
    const recordStop = async (service, identity, pid, port, expectedPattern, label) => {
      if (port === null) return;
      if (identity === null) {
        if (pid !== null) {
          const failureReason = `${label} identity capture failed after spawn; process may still be running`;
          serviceStops[service].push({
            stopped: false,
            unverified: true,
            pid: Number(pid),
            pgid: Number(pid),
            reason: failureReason,
          });
          log(`${label} cleanup incomplete: ${failureReason} (pid=${pid})`);
        }
        return;
      }
      try {
        const stopped = await stopProcessGroup(identity, port, 10_000, { expectedPattern });
        serviceStops[service].push(stopped);
        if (!stopped.stopped || stopped.unverified) {
          log(
            `${label} cleanup did not stop cleanly: ${
              stopped.reason ?? (stopped.unverified ? "ownership unverified" : "still running")
            }`,
          );
        }
      } catch (error) {
        serviceStops[service].push({
          stopped: false,
          unverified: true,
          pid: Number(identity?.pid ?? 0),
          pgid: Number(identity?.pgid ?? 0),
          reason: error instanceof Error ? error.message : String(error),
        });
        log(`${label} cleanup error: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    await recordStop(
      "server",
      bootstrapIdentity,
      bootstrapPid,
      serverPort,
      serverPort !== null ? serverCommandPattern(stateDir, serverPort) : "",
      "bootstrap backend",
    );
    bootstrapIdentity = null;
    bootstrapPid = null;
    await recordStop(
      "metro",
      metroIdentity,
      metroPid,
      metroPort,
      metroPort !== null ? metroCommandPattern(metroPort) : "",
      "metro",
    );
    await recordStop(
      "server",
      serverIdentity,
      serverPid,
      serverPort,
      serverPort !== null ? serverCommandPattern(stateDir, serverPort) : "",
      "backend",
    );
    const serviceClean = (service) =>
      serviceStops[service].every((result) => result.stopped === true && !result.unverified);
    const reverseFailedPorts = new Set();
    if (manifest?.AGENT_DEVICE_SESSION) {
      agentDevice(["close", "--session", manifest.AGENT_DEVICE_SESSION], {
        env,
        session: manifest.AGENT_DEVICE_SESSION,
        timeoutMs: 30_000,
      });
    }
    if (createdReversePorts.length > 0 && adb && serial) {
      let reverseGateOk = false;
      try {
        assertChaosPixelEmulator(adb, serial, env);
        reverseGateOk = true;
      } catch (error) {
        log(
          `refusing adb reverse cleanup: ${
            error instanceof Error ? redactSecrets(error.message) : String(error)
          }`,
        );
      }
      if (!reverseGateOk) {
        for (const port of createdReversePorts) reverseFailedPorts.add(port);
      } else {
        for (const port of createdReversePorts) {
          const serviceKey = port === serverPort ? "server" : port === metroPort ? "metro" : null;
          const claimOwnership = inspectPortClaimOwnership(port, runId);
          if (!claimOwnership.owned) {
            reverseFailedPorts.add(port);
            const skipReason =
              claimOwnership.ownerRunId && claimOwnership.ownerRunId !== runId
                ? `skipped: claim owned by another run (${claimOwnership.ownerRunId})`
                : `skipped: claim unowned or unreadable (${claimOwnership.reason})`;
            log(`adb reverse tcp:${port}: ${skipReason}`);
            continue;
          }
          if (!serviceKey || !serviceClean(serviceKey)) {
            reverseFailedPorts.add(port);
            log(
              `adb reverse tcp:${port}: skipped — service ${serviceKey ?? "unknown"} cleanup incomplete; preserving mapping`,
            );
            continue;
          }
          const currentReverse = listAdbReverse(adb, serial);
          if (!currentReverse.ok) {
            reverseFailedPorts.add(port);
            log(
              `adb reverse tcp:${port}: could not inspect reverse mappings during cleanup: ${
                currentReverse.error || "unknown error"
              }`,
            );
            continue;
          }
          if (!reverseListHasExactMapping(currentReverse.stdout, port)) {
            log(
              `adb reverse tcp:${port}: exact tcp:${port} tcp:${port} mapping not present; nothing removed`,
            );
            continue;
          }
          const removed = adbRun(adb, serial, ["reverse", "--remove", `tcp:${port}`], {
            timeoutMs: 10_000,
          });
          if (removed.status !== 0) {
            reverseFailedPorts.add(port);
            log(`adb reverse remove tcp:${port} failed during cleanup`);
          } else {
            const after = listAdbReverse(adb, serial);
            if (!after.ok || reverseListHasExactMapping(after.stdout, port)) {
              reverseFailedPorts.add(port);
              log(`adb reverse tcp:${port} still present after cleanup`);
            } else {
              log(`adb reverse tcp:${port}: removed during cleanup`);
            }
          }
        }
      }
    }
    const incompleteCleanup =
      !serviceClean("server") || !serviceClean("metro") || reverseFailedPorts.size > 0;
    for (const [service, port] of [
      ["server", serverPort],
      ["metro", metroPort],
    ]) {
      if (port === null) continue;
      if (!serviceClean(service) || reverseFailedPorts.has(port)) {
        log(
          `port claim ${port}: preserved — ${
            !serviceClean(service)
              ? `service ${service} cleanup incomplete`
              : "reverse cleanup incomplete"
          }`,
        );
        continue;
      }
      const released = releasePortClaim(port, runId);
      log(`port claim ${port}: ${released ? "released" : "not owned/removal failed"}`);
    }
    if (incompleteCleanup) {
      log(
        `cleanup incomplete: preserved state dir ${stateDir} and any manifest/claims for recovery; ` +
          `inspect unverified/remaining processes and re-run stop --state-dir ${stateDir}; ` +
          `never kill ChaosPixel/emulator`,
      );
      return { incompleteCleanup };
    }
    if (stateDirCreated) {
      const artifactsNestedInState = artifactsDir !== null && isInside(artifactsDir, stateDir);
      if (!artifactsNestedInState) removeTree(stateDir);
    }
    return { incompleteCleanup };
  };

  try {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    stateDirCreated = !NodeFS.existsSync(stateDir);
    NodeFS.mkdirSync(stateDir, { recursive: true });
    assertSafeStateLayout(stateDir);

    serverPort = await reservePort(runId, {
      preferred: flags.port,
      start: DEFAULT_SERVER_PORT,
      label: "backend",
      stateDir,
    });
    metroPort = await reservePort(runId, {
      preferred: flags["metro-port"],
      start: DEFAULT_METRO_PORT,
      exclude: serverPort,
      label: "Metro",
      stateDir,
    });
    const backendOrigin = `http://127.0.0.1:${serverPort}`;
    const startedAt = new Date().toISOString();
    log(`run ${runId}: state=${stateDir} artifacts=${artifactsDir}`);
    log(`claimed backend=${serverPort} metro=${metroPort} seeded=${seeded}`);

    if (seeded) {
      // Boot once to migrate both SQLite databases, stop, seed, then start the runtime server.
      bootstrapLog = NodePath.join(stateDir, "server-bootstrap.log");
      bootstrapPid = spawnDetached(
        NodeProcess.execPath,
        [
          "apps/server/src/bin.ts",
          "serve",
          "--base-dir",
          stateDir,
          "--port",
          String(serverPort),
          "--host",
          "127.0.0.1",
        ],
        { cwd: REPO, env, logFile: bootstrapLog, stateDir },
      );
      bootstrapIdentity = await captureProcessIdentity(bootstrapPid, {
        kind: "bootstrap backend",
        commandPattern: serverCommandPattern(stateDir, serverPort),
      });
      try {
        const bootInfo = await waitForServerReady({
          port: serverPort,
          baseDir: stateDir,
          pid: bootstrapPid,
          timeoutMs,
          env,
        });
        if (bootInfo?.environmentId) environmentId = bootInfo.environmentId;
      } catch (error) {
        throw new Error(
          `${error instanceof Error ? error.message : String(error)}\n${tailFile(bootstrapLog)}`,
          { cause: error },
        );
      }
      const stopped = await stopProcessGroup(bootstrapIdentity, serverPort, 15_000, {
        expectedPattern: serverCommandPattern(stateDir, serverPort),
      });
      if (!stopped.stopped) {
        throw new Error(`Bootstrap backend did not stop cleanly: ${stopped.reason ?? "unknown"}`);
      }
      bootstrapIdentity = null;
      bootstrapPid = null;
      assertSafeStateLayout(stateDir);
      const seed = NodeChildProcess.spawnSync(
        NodeProcess.execPath,
        [SEED_SCRIPT, "--base-dir", stateDir],
        { cwd: REPO, env, encoding: "utf8", timeout: 120_000 },
      );
      if (seed.status !== 0) {
        throw new Error(
          `seed-bots-fixture failed (exit ${seed.status}): ${redactSecrets(
            (seed.stderr || seed.stdout || "").slice(-800),
          )}`,
        );
      }
      seedSummary = JSON.parse(seed.stdout.slice(seed.stdout.indexOf("{")));
      log(
        `seeded fixtures: bots=${seedSummary.counts.bots} projects=${seedSummary.counts.projects} threads=${seedSummary.counts.threads} groups=${seedSummary.counts.groups} groupsMessages=${seedSummary.counts.groupMessages}`,
      );
    }

    // Start the long-lived backend.
    serverLog = NodePath.join(stateDir, "server.log");
    serverPid = spawnDetached(
      NodeProcess.execPath,
      [
        "apps/server/src/bin.ts",
        "serve",
        "--base-dir",
        stateDir,
        "--port",
        String(serverPort),
        "--host",
        "127.0.0.1",
      ],
      { cwd: REPO, env, logFile: serverLog, stateDir },
    );
    serverIdentity = await captureProcessIdentity(serverPid, {
      kind: "backend",
      commandPattern: serverCommandPattern(stateDir, serverPort),
    });
    updatePortClaimOwner(serverPort, {
      runId,
      stateDir,
      identity: serverIdentity,
      role: "backend",
    });
    manifest = {
      RUN_ID: runId,
      SERIAL: serial,
      STATE_DIR: stateDir,
      ARTIFACTS_DIR: artifactsDir,
      SERVER_PORT: serverPort,
      METRO_PORT: metroPort,
      SERVER_PID: serverIdentity.pid,
      SERVER_PGID: serverIdentity.pgid,
      METRO_PID: null,
      METRO_PGID: null,
      serverProcessIdentity: serverIdentity,
      metroProcessIdentity: null,
      createdReversePorts: [],
      STARTED_AT: startedAt,
      BACKEND_ORIGIN: backendOrigin,
      AGENT_DEVICE_SESSION: session,
      STATE_DIR_CREATED: stateDirCreated,
      KEEP_STATE: Boolean(flags["keep-state"]),
      STATUS: "starting",
      seeded,
      SEEDED: seeded,
      SERVER_PID_SOURCE: "detached child",
      METRO_PID_SOURCE: "detached child",
    };
    writeManifest(stateDir, manifest);
    try {
      const serverInfo = await waitForServerReady({
        port: serverPort,
        baseDir: stateDir,
        pid: serverPid,
        timeoutMs,
        env,
      });
      if (serverInfo?.environmentId) environmentId = serverInfo.environmentId;
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n${tailFile(serverLog)}`,
        { cause: error },
      );
    }
    manifest.ENVIRONMENT_ID = environmentId;
    writeManifest(stateDir, manifest);

    // Start Metro from apps/mobile.
    metroLog = NodePath.join(stateDir, "metro.log");
    metroPid = spawnDetached(
      vp,
      [
        "exec",
        "expo",
        "start",
        "--dev-client",
        "--scheme",
        "t3code-dev",
        "--lan",
        "--port",
        String(metroPort),
      ],
      {
        cwd: NodePath.join(REPO, "apps/mobile"),
        env: {
          ...env,
          APP_VARIANT: "development",
          CI: "1",
          EXPO_NO_METRO_LAZY: "1",
          EXPO_NO_GIT_STATUS: "1",
        },
        logFile: metroLog,
        stateDir,
      },
    );
    metroIdentity = await captureProcessIdentity(metroPid, {
      kind: "Metro",
      commandPattern: metroCommandPattern(metroPort),
    });
    updatePortClaimOwner(metroPort, {
      runId,
      stateDir,
      identity: metroIdentity,
      role: "metro",
    });
    manifest.METRO_PID = metroIdentity.pid;
    manifest.METRO_PGID = metroIdentity.pgid;
    manifest.metroProcessIdentity = metroIdentity;
    writeManifest(stateDir, manifest);
    try {
      await waitForMetroReady({ port: metroPort, pid: metroPid, timeoutMs });
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n${tailFile(metroLog)}`,
        { cause: error },
      );
    }
    log(`metro ready on ${metroPort}`);

    // Device port forwards: fail closed if either mapping already exists on the device.
    assertChaosPixelEmulator(adb, serial, env);
    for (const port of [serverPort, metroPort]) {
      assertChaosPixelEmulator(adb, serial, env);
      const currentReverse = listAdbReverse(adb, serial);
      if (!currentReverse.ok) {
        throw new Error(
          `Could not inspect adb reverse mappings on ${serial}: ${
            currentReverse.error || "unknown error"
          }`,
        );
      }
      if (reverseListHasPort(currentReverse.stdout, port)) {
        throw new Error(
          `adb reverse tcp:${port} is already mapped on ${serial}; refusing to clobber another session's reverse mapping. Stop that session or pin a different port.`,
        );
      }
      const reverse = adbRun(adb, serial, ["reverse", `tcp:${port}`, `tcp:${port}`], {
        timeoutMs: 15_000,
      });
      if (reverse.status !== 0) {
        throw new Error(
          `adb reverse tcp:${port} failed: ${redactSecrets(
            (reverse.stderr || reverse.stdout || "").trim(),
          )}`,
        );
      }
      createdReversePorts.push(port);
      manifest.createdReversePorts = [...createdReversePorts];
      writeManifest(stateDir, manifest);
    }
    const reverseList = listAdbReverse(adb, serial);
    if (
      !reverseList.ok ||
      ![serverPort, metroPort].every((port) => reverseListHasPort(reverseList.stdout, port))
    ) {
      throw new Error(
        `adb reverse for tcp:${serverPort}/tcp:${metroPort} was not listed after setup.`,
      );
    }
    log(`adb reverse active for ${serverPort} and ${metroPort}`);

    // Fresh app data makes pairing deterministic across runs.
    assertChaosPixelEmulator(adb, serial, env);
    const clear = adbRun(adb, serial, ["shell", "pm", "clear", PACKAGE_NAME], {
      timeoutMs: 20_000,
    });
    if (clear.status !== 0 || !(clear.stdout || "").includes("Success")) {
      throw new Error(
        `pm clear ${PACKAGE_NAME} failed (exit ${clear.status}); expected Success on stdout: ${redactSecrets(
          (clear.stdout || clear.stderr || "").trim().slice(0, 300),
        )}`,
      );
    }
    adbRun(
      adb,
      serial,
      ["shell", "pm", "grant", PACKAGE_NAME, "android.permission.POST_NOTIFICATIONS"],
      { timeoutMs: 15_000 },
    );

    log(`opening dev client on ${serial} (session ${session})`);
    const opened = agentDevice(
      [
        "open",
        PACKAGE_NAME,
        openDevClientUrl(metroPort),
        "--platform",
        "android",
        "--serial",
        serial,
        "--session",
        session,
        "--no-snapshot",
        "--timeout",
        "180000",
      ],
      { env, session, timeoutMs: 200_000 },
    );
    if (!opened.ok) {
      throw new Error(`agent-device open failed: ${opened.error}`);
    }
    await waitForAppLoaded({ env, session, timeoutMs });

    const pair = NodeChildProcess.spawnSync(
      "bash",
      [
        PAIR_SCRIPT,
        String(serverPort),
        stateDir,
        backendOrigin,
        AGENT_DEVICE,
        "--platform",
        "android",
        "--serial",
        serial,
        "--session",
        session,
        "--no-snapshot",
        "--timeout",
        "180000",
      ],
      { cwd: REPO, env, encoding: "utf8", timeout: 240_000 },
    );
    if (pair.status !== 0) {
      throw new Error(
        `pair-client failed (exit ${pair.status}): ${redactSecrets(
          (pair.stderr || pair.stdout || "").trim(),
        )}`,
      );
    }
    log((pair.stdout || "paired the mobile client").trim());

    const paired = await waitForPairedHome({
      env,
      session,
      timeoutMs,
      seeded,
      stateDir,
      expectedEnvironmentId: environmentId,
    });

    manifest.STATUS = "ready";
    manifest.READY_AT = new Date().toISOString();
    manifest.SEED = seedSummary;
    manifest.ENVIRONMENT_ID = environmentId;
    manifest.AGENT_DEVICE_SESSION = session;
    manifest.createdReversePorts = [...createdReversePorts];
    writeManifest(stateDir, manifest);
    log(
      seeded
        ? "paired home ready with seeded projects and Bots"
        : "paired empty home ready (--skip-seed)",
    );

    const output = {
      ok: true,
      runId,
      serial,
      seeded,
      agentDeviceSession: session,
      stateDir,
      artifactsDir,
      serverPort,
      metroPort,
      serverPid: manifest.SERVER_PID,
      serverPgid: manifest.SERVER_PGID,
      metroPid: manifest.METRO_PID,
      metroPgid: manifest.METRO_PGID,
      backendOrigin: manifest.BACKEND_ORIGIN,
      environmentId,
      createdReversePorts: [...createdReversePorts],
      startedAt: manifest.STARTED_AT,
      readyAt: manifest.READY_AT,
      manifestPath: manifestPathFor(stateDir),
      logs: {
        server: serverLog,
        metro: metroLog,
      },
      seed: seedSummary,
      pairing: paired.serverState,
      notes: [
        `Drive the app with: AGENT_DEVICE_SESSION=${session} (or --session ${session}).`,
        `Save PNG evidence under ${artifactsDir}; teardown never deletes it.`,
      ],
    };
    NodeProcess.stdout.write(`${redactSecrets(JSON.stringify(output, null, 2))}\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cleanup = await cleanupOnFailure(message);
    if (cleanup?.incompleteCleanup) {
      throw new Error(
        `${message}\nCleanup incomplete: state dir, manifest, and affected port claims were preserved for recovery. Inspect the cleanup details above and re-run stop --state-dir ${stateDir}.`,
        { cause: error },
      );
    }
    throw error;
  }
}

function pngInfo(file) {
  const bytes = NodeFS.readFileSync(file);
  if (
    bytes.byteLength < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    return null;
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bytes: bytes.byteLength,
  };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function scanPngs(root, current = root, results = []) {
  const entries = NodeFS.readdirSync(current, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const absolute = NodePath.join(current, entry.name);
    if (entry.isDirectory()) {
      scanPngs(root, absolute, results);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".png")) {
      const relative = NodePath.relative(root, absolute).split(NodePath.sep).join("/");
      const info = pngInfo(absolute);
      results.push({
        file: relative,
        absolute,
        width: info?.width ?? null,
        height: info?.height ?? null,
        bytes: info?.bytes ?? NodeFS.statSync(absolute).size,
        validPng: info !== null,
      });
    }
  }
  return results;
}

function atlasHtml({ directory, title, screenshots, outPath }) {
  const cards = screenshots
    .map((shot) => {
      const relativeToOut = NodePath.relative(NodePath.dirname(outPath), shot.absolute)
        .split(NodePath.sep)
        .join("/");
      const src = encodeURI(relativeToOut);
      const dimensions = shot.width && shot.height ? `${shot.width} × ${shot.height}` : "unknown";
      return `      <figure class="card" data-file="${escapeHtml(shot.file)}">
        <div class="phone">
          <img src="${escapeHtml(src)}" alt="${escapeHtml(shot.file)}" loading="lazy" />
        </div>
        <figcaption>
          <div class="filename">${escapeHtml(shot.file)}</div>
          <div class="meta">${escapeHtml(dimensions)} · ${escapeHtml(formatBytes(shot.bytes))} (${shot.bytes} bytes)</div>
        </figcaption>
      </figure>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0c0f;
      --panel: #14161b;
      --border: #262a33;
      --text: #f2f4f8;
      --muted: #9aa3b2;
      --accent: #7dd3fc;
      --shadow: 0 18px 50px rgba(0, 0, 0, 0.45);
    }
    html[data-theme="light"] {
      color-scheme: light;
      --bg: #f4f5f7;
      --panel: #ffffff;
      --border: #dfe3ea;
      --text: #16181d;
      --muted: #5c6575;
      --accent: #0369a1;
      --shadow: 0 18px 45px rgba(15, 23, 42, 0.14);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      transition: background 160ms ease, color 160ms ease;
    }
    header {
      position: sticky;
      top: 0;
      z-index: 5;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 16px 22px;
      background: color-mix(in srgb, var(--bg) 88%, transparent);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
    }
    h1 { margin: 0; font-size: 18px; letter-spacing: 0.01em; }
    .sub { color: var(--muted); font-size: 12px; margin-top: 2px; }
    button {
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--text);
      border-radius: 999px;
      padding: 8px 14px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { border-color: var(--accent); }
    main {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 22px;
      padding: 24px;
      max-width: 1500px;
      margin: 0 auto;
    }
    .card {
      margin: 0;
      padding: 16px;
      border: 1px solid var(--border);
      border-radius: 18px;
      background: var(--panel);
      box-shadow: var(--shadow);
      display: flex;
      flex-direction: column;
      gap: 12px;
      align-items: center;
    }
    .phone {
      width: min(100%, 300px);
      aspect-ratio: 9 / 20;
      border-radius: 28px;
      border: 1px solid var(--border);
      background: #000;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .phone img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
    figcaption { width: 100%; text-align: center; }
    .filename { font-weight: 650; overflow-wrap: anywhere; }
    .meta { color: var(--muted); font-size: 12px; margin-top: 3px; }
    .empty { padding: 64px 24px; text-align: center; color: var(--muted); grid-column: 1 / -1; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>${escapeHtml(title)}</h1>
      <div class="sub">${screenshots.length} screenshot${screenshots.length === 1 ? "" : "s"} · ${escapeHtml(directory)}</div>
    </div>
    <button id="theme-toggle" type="button" aria-label="Toggle dark or light theme">Switch to light</button>
  </header>
  <main>
${cards || '    <div class="empty">No PNG screenshots found in this directory.</div>'}
  </main>
  <script>
    (function () {
      var root = document.documentElement;
      var button = document.getElementById("theme-toggle");
      var saved = null;
      try { saved = localStorage.getItem("chaos-mobile-atlas-theme"); } catch (error) {}
      function apply(theme) {
        root.setAttribute("data-theme", theme);
        button.textContent = theme === "dark" ? "Switch to light" : "Switch to dark";
      }
      apply(saved === "light" ? "light" : "dark");
      button.addEventListener("click", function () {
        var next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
        apply(next);
        try { localStorage.setItem("chaos-mobile-atlas-theme", next); } catch (error) {}
      });
    })();
  </script>
</body>
</html>
`;
}

function commandAtlas(flags) {
  const dirInput = flags.dir;
  if (!dirInput) throw new Error("atlas requires --dir <artifacts-dir>.");
  const directory = assertSafePath(dirInput, "--dir", { mustExist: true, kind: "dir" });
  if (!NodeFS.existsSync(directory) || !NodeFS.statSync(directory).isDirectory()) {
    throw new Error(`--dir is not a directory: ${directory}`);
  }
  const outPath = assertSafePath(flags.out || NodePath.join(directory, "index.html"), "--out", {
    kind: "file",
  });
  const outDir = assertSafePath(NodePath.dirname(outPath), "--out directory", { kind: "dir" });
  const title = flags.title || "Chaos Code Mobile verification atlas";
  const screenshots = scanPngs(directory);
  NodeFS.mkdirSync(outDir, { recursive: true });
  NodeFS.writeFileSync(outPath, atlasHtml({ directory, title, screenshots, outPath }), "utf8");
  const summary = {
    ok: true,
    directory,
    out: outPath,
    title,
    screenshots: screenshots.map(({ absolute: _absolute, ...rest }) => rest),
  };
  NodeProcess.stderr.write(`[verify-mobile] atlas wrote ${outPath} (${screenshots.length} PNGs)\n`);
  NodeProcess.stdout.write(`${redactSecrets(JSON.stringify(summary, null, 2))}\n`);
}

async function main() {
  const [, , command, ...rest] = NodeProcess.argv;
  if (!command || command === "--help" || command === "-h" || command === "help") {
    NodeProcess.stdout.write(usageText());
    return;
  }
  const flags = parseFlags(rest);
  if (flags.help) {
    NodeProcess.stdout.write(usageText());
    return;
  }
  if (command === "doctor") await commandDoctor(flags);
  else if (command === "start") await commandStart(flags);
  else if (command === "stop") await commandStop(flags);
  else if (command === "atlas") commandAtlas(flags);
  else throw new Error(`Unknown command: ${command}\n\n${usageText()}`);
}

main().catch((error) => {
  NodeProcess.stderr.write(
    `[verify-mobile] ERROR ${redactSecrets(
      error instanceof Error ? error.message : String(error),
    )}\n`,
  );
  NodeProcess.exit(1);
});
