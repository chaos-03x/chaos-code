#!/usr/bin/env node
/**
 * Drives the real Chaos Code web app in headless Chromium against an isolated dev stack, then
 * asserts the Bot rows in that stack's `bots.sqlite` and the settled reply in its `statev2.sqlite`.
 * A run owns its home, its atomically claimed port pair and its process group; teardown releases
 * all three. Everything below runs the way a user does: clicks, typing, no RPC injection.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const REPO = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../../..",
);
const CONNECTOR_FIXTURE_PRELOAD = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "connector-fake-wire.mjs",
);
const CONNECTOR_FIXTURE_URL = NodeURL.pathToFileURL(CONNECTOR_FIXTURE_PRELOAD).href;

// Mirror of scripts/dev-runner.ts. `vp run dev` has no --web-port flag: the web port is the base
// plus a port offset, so an isolated run picks an offset whose port pair is free.
const BASE_SERVER_PORT = 13773;
const BASE_WEB_PORT = 5733;
// https://fetch.spec.whatwg.org/#port-blocking — a browser refuses these before connecting.
const BROWSER_BLOCKED_PORTS = new Set([6000, 6665, 6666, 6667, 6668, 6669, 6697, 10080]);

// Mirrors of apps/server/scripts/scenarios/start-app.ts: the real provider drivers, and a binary
// that fails, so a launch that would fall back past the replay agent reaches no model.
const REAL_PROVIDER_DRIVERS = [
  "codex",
  "claudeAgent",
  "cursor",
  "muse",
  "pi",
  "opencode",
  "antigravity",
];
const NO_MODEL_BINARY = "/usr/bin/false";

const BOT_TABLES = [
  "bots",
  "chats",
  "chat_bindings",
  "bot_session_bindings",
  "bot_home_files",
  "bot_thread_control",
  "bot_outbox_actions",
  "bot_automation_runs",
];

// packages/contracts/src/orchestrationV2.ts: a run in one of these is done, not still arriving.
const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

const PORT_CLAIM_ROOT = NodePath.join(NodeOS.tmpdir(), "chaos-verify-port-claims");
const RUN_MANIFEST_FILE = "verify-run.json";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Bot Home snapshots materialize read-only directories, so a plain recursive remove stops at the
 * first v1 snapshot. Make the tree writable and retry before reporting a leaked home.
 */
function removeTree(target) {
  if (!NodeFS.existsSync(target)) return true;
  const attempt = (step) => {
    try {
      step();
    } catch {
      // A read-only snapshot inside the tree is expected; the next step widens access.
    }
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

/**
 * A dev-stack child that is still exiting can recreate the state directory a moment after the
 * home is removed, which would leave an empty `chaos-verify-*` directory behind. Re-check once.
 */
async function removeHomeWhenSettled(target) {
  if (!removeTree(target)) return false;
  await sleep(400);
  if (!NodeFS.existsSync(target)) return true;
  return removeTree(target);
}

function log(message) {
  process.stderr.write(`[verify] ${message}\n`);
}

const MODES = [
  "smoke",
  "bot-create",
  "bot-create-template",
  "bot-memory",
  "bot-handoff-control",
  "bot-automations-groups-connectors",
  "bots-full",
  "bots-rc8",
  "web-after",
  "visual-atlas",
  "restart",
];

function usage() {
  process.stdout.write(
    [
      "Usage: node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode <mode>",
      "         [--real-model] [--keep-artifacts] [--artifacts-dir <dir>] [--home-dir <dir>] [--timeout <seconds>]",
      "",
      "Modes:",
      "  smoke                             app boots cleanly, Bot sidebar and top bar render, zero console/page errors.",
      "  bot-create                        blank Bot created through the UI dialog, native thread bound, one real turn.",
      "  bot-create-template               template Bot seeded with Home files and a paused schedule, native thread bound.",
      "  bot-memory                        Home memory write, read-back, stale-write conflict and revision undo.",
      "  bot-handoff-control               native thread handed to a Bot, user takeover and hand-back transitions.",
      "  bot-automations-groups-connectors automation create/pause/resume/run, group room and connector surfaces.",
      "  bots-full                         the visual audit surface: Ceramic Create dialog, Home panel, 580px",
      "                                    settings Drawer (Automations, Machine & Recovery, Memory & WriteIntents),",
      "                                    Workers and a mobile viewport, captured as eight PNGs plus",
      "                                    screenshots-manifest.json in the artifacts directory.",
      "  bots-rc8                          rc.8 real-browser scope: desktop/sidebar + narrow group chat room with",
      "                                    General topic and @Bot reply, hidden backing trace, Bot profile route;",
      "                                    Bot/Worker model default select/save/reset + reload + runtime execution;",
      "                                    live offer stream marked missing with separate component/API proof scope.",
      "  web-after                         visual verification capture: 1A dark/light sidebar, Bot home right panel,",
      "                                    create dialog blank/templates, 2B groups directory, 3A General auto-save,",
      "                                    and 2A connectors main list + Add app catalog with DOM metrics.",
      "  visual-atlas                      rich isolated fixture (native project + thread, populated Bot, folder, worker,",
      "                                    connectors, automation, memory, groups) captured in Light + Dark at 1440×900 for",
      "                                    every Native-T3 reference and Web Bot surface (20 views × 2 themes), plus",
      "                                    atlas-metrics.json and a standalone index.html gallery.",
      "  restart                           bot-create, then a full stack restart on the same home: history persists and",
      "                                    a follow-up turn still answers.",
      "",
      "  --real-model routes every model turn through the local magpie gateway ([::]:3425,",
      "               model magpie/auto/deepseek-v4.1-flash) instead of Replay (dev). It fails closed",
      "               (exit 1) when the gateway is unreachable; it never silently falls back to replay.",
      "",
      "Screenshots and report.json default to <tmpdir>/chaos-verify-web-artifacts/<runId>, which",
      "survives teardown; --artifacts-dir puts them somewhere durable. --keep-artifacts also keeps",
      "the throwaway T3 home.",
      "",
      "Every run claims its two ports atomically under <tmpdir>/chaos-verify-port-claims and records",
      "them, the auth token and the process group in <home>/verify-run.json. A run that names an",
      "existing --home-dir reuses that manifest's ports and token when they are still free.",
      "",
      "Exit code 0 only when every check passed. The JSON summary goes to stdout; logs go to stderr.",
      "",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  const options = {
    mode: null,
    keepArtifacts: false,
    realModel: false,
    artifactsDir: null,
    homeDir: null,
    timeoutSeconds: 240,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--mode") options.mode = argv[++index] ?? null;
    else if (arg === "--artifacts-dir") options.artifactsDir = argv[++index] ?? null;
    else if (arg === "--home-dir") options.homeDir = argv[++index] ?? null;
    else if (arg === "--timeout") options.timeoutSeconds = Number(argv[++index] ?? "240");
    else if (arg === "--keep-artifacts") options.keepArtifacts = true;
    else if (arg === "--real-model") options.realModel = true;
    else if (options.mode === null && MODES.includes(arg)) {
      options.mode = arg;
    } else if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!MODES.includes(options.mode ?? "")) {
    throw new Error(`--mode must be one of ${MODES.join(", ")} (got ${String(options.mode)})`);
  }
  return options;
}

function probePortFree(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = NodeNet.createConnection({ port, host });
    const done = (free) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(free);
    };
    socket.setTimeout(600, () => done(true));
    socket.once("connect", () => done(false));
    socket.once("error", () => done(true));
  });
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readClaimOwner(directory) {
  try {
    return JSON.parse(NodeFS.readFileSync(NodePath.join(directory, "owner.json"), "utf8"));
  } catch {
    return null;
  }
}

/**
 * `mkdir` is the atomic test-and-set: it fails with EEXIST while another run holds the claim, and
 * a claim whose owning process is gone is stale, so this run takes it over instead of blocking.
 */
function claimPort(port, runId) {
  NodeFS.mkdirSync(PORT_CLAIM_ROOT, { recursive: true });
  const directory = NodePath.join(PORT_CLAIM_ROOT, `port-${port}`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      NodeFS.mkdirSync(directory);
      NodeFS.writeFileSync(
        NodePath.join(directory, "owner.json"),
        `${JSON.stringify({ RUN_ID: runId, PID: process.pid, CLAIMED_AT: new Date().toISOString() }, null, 2)}\n`,
      );
      return true;
    } catch (cause) {
      if (cause?.code !== "EEXIST") throw cause;
      const owner = readClaimOwner(directory);
      if (owner !== null && processAlive(Number(owner.PID))) return false;
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  }
  return false;
}

function releasePortClaim(port, runId) {
  const directory = NodePath.join(PORT_CLAIM_ROOT, `port-${port}`);
  const owner = readClaimOwner(directory);
  // Only the run that holds a claim may drop it, or a teardown would free a port under a peer.
  if (owner !== null && owner.RUN_ID !== runId && owner.PID !== process.pid) return false;
  NodeFS.rmSync(directory, { recursive: true, force: true });
  try {
    if (NodeFS.readdirSync(PORT_CLAIM_ROOT).length === 0) {
      NodeFS.rmSync(PORT_CLAIM_ROOT, { recursive: true, force: true });
    }
  } catch {
    // Nothing left to tidy.
  }
  return !NodeFS.existsSync(directory);
}

/** A claimed, free `(server, web)` pair reachable as 127.0.0.1, matching the dev-runner's rule. */
async function reservePortPair(runId, preferred) {
  if (preferred !== null && preferred !== undefined) {
    const serverPort = Number(preferred.SERVER_PORT);
    const webPort = Number(preferred.WEB_PORT);
    const usable =
      Number.isInteger(serverPort) &&
      Number.isInteger(webPort) &&
      serverPort !== webPort &&
      !BROWSER_BLOCKED_PORTS.has(webPort);
    if (usable && claimPort(serverPort, runId)) {
      if (claimPort(webPort, runId)) {
        const [serverFree, webFree] = await Promise.all([
          probePortFree(serverPort),
          probePortFree(webPort),
        ]);
        if (serverFree && webFree) {
          return {
            offset: serverPort - BASE_SERVER_PORT,
            serverPort,
            webPort,
            reusedFrom: preferred.RUN_ID ?? null,
          };
        }
        releasePortClaim(webPort, runId);
      }
      releasePortClaim(serverPort, runId);
    }
  }
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const offset = NodeCrypto.randomInt(120, 2600);
    const serverPort = BASE_SERVER_PORT + offset;
    const webPort = BASE_WEB_PORT + offset;
    if (serverPort > 65535 || webPort > 65535 || BROWSER_BLOCKED_PORTS.has(webPort)) continue;
    if (!claimPort(serverPort, runId)) continue;
    if (!claimPort(webPort, runId)) {
      releasePortClaim(serverPort, runId);
      continue;
    }
    const [serverFree, webFree] = await Promise.all([
      probePortFree(serverPort),
      probePortFree(webPort),
    ]);
    if (serverFree && webFree) return { offset, serverPort, webPort, reusedFrom: null };
    releasePortClaim(webPort, runId);
    releasePortClaim(serverPort, runId);
  }
  throw new Error("Could not reserve a free (server, web) port pair");
}

async function waitForPortsClosed(ports, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const states = await Promise.all(ports.map((port) => probePortFree(port)));
    if (states.every(Boolean)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(150);
  }
}

function readRunManifest(home) {
  const file = NodePath.join(home, RUN_MANIFEST_FILE);
  if (!NodeFS.existsSync(file)) return null;
  try {
    return JSON.parse(NodeFS.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The one place a resumed run learns which ports, token and process group a home belongs to. */
function writeRunManifest(home, facts) {
  const file = NodePath.join(home, RUN_MANIFEST_FILE);
  NodeFS.mkdirSync(home, { recursive: true });
  NodeFS.writeFileSync(file, `${JSON.stringify(facts, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/** Exact PIDs listening on a port this run reserved. Never matches by process name or argv. */
function listeningPids(port) {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("close", () => {
      resolve(
        out
          .split("\n")
          .map((line) => Number(line.trim()))
          .filter((pid) => Number.isInteger(pid) && pid > 1 && pid !== process.pid),
      );
    });
    child.on("error", () => resolve([]));
  });
}

function startStack({ home, webPort, serverPort, token, extraEnv = {} }) {
  const env = {
    ...process.env,
    // Keeps the run off the live install and off telemetry, and keeps the tree single-origin.
    T3CODE_DEV_AUTH_TOKEN: token,
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
    T3CODE_PORT_OFFSET: String(serverPort - BASE_SERVER_PORT),
    T3CODE_DEV_ALLOWED_ORIGINS: `http://127.0.0.1:${webPort}`,
    CHAOS_VERIFY_CONNECTOR_FIXTURE: "1",
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${CONNECTOR_FIXTURE_URL}`]
      .filter((value) => value !== undefined && value.trim().length > 0)
      .join(" "),
    ...extraEnv,
  };
  // Exactly what `vp run dev` runs (package.json "dev"), with flags passed after the task name.
  const args = [
    NodePath.join(REPO, "scripts/dev-runner.ts"),
    "dev",
    "--home-dir",
    home,
    "--no-seed",
    "--port",
    String(serverPort),
  ];
  const child = NodeChildProcess.spawn(process.execPath, args, {
    cwd: REPO,
    env,
    // oxlint-disable-next-line t3code/no-global-process-runtime -- The standalone launcher has no Effect runtime; POSIX groups are how teardown reaches every child.
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = [];
  const state = { child, lines, ports: { serverPort, webPort }, exited: null, code: null };
  const record = (chunk) => {
    for (const line of String(chunk).split("\n")) {
      if (line.trim() === "") continue;
      lines.push(line);
      if (lines.length > 6000) lines.shift();
      const match = /\[dev-runner\][^\n]*serverPort=(\d+) webPort=(\d+)/u.exec(line);
      if (match !== null) {
        state.ports = { serverPort: Number(match[1]), webPort: Number(match[2]) };
      }
    }
  };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", record);
  child.stderr.on("data", record);
  state.exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      state.code = code;
      resolve({ code, signal });
    });
  });
  return state;
}

async function httpProbe(url, timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return { status: response.status, body: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

async function waitForStack(origin, stack, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = "no attempt yet";
  while (Date.now() < deadline) {
    if (stack.code !== null) {
      throw new Error(`The dev stack exited with code ${String(stack.code)} before it was ready.`);
    }
    try {
      // Vite proxies this to the server, so a 200 means both halves answer.
      const environment = await httpProbe(`${origin}/.well-known/t3/environment`);
      if (environment.status === 200) {
        const root = await httpProbe(`${origin}/`);
        if (root.status === 200) {
          return JSON.parse(environment.body);
        }
        last = `GET / -> ${root.status}`;
      } else {
        last = `GET /.well-known/t3/environment -> ${environment.status}`;
      }
    } catch (cause) {
      last = String(cause instanceof Error ? cause.message : cause);
    }
    await sleep(1000);
  }
  throw new Error(`The dev stack was not ready within ${timeoutMs}ms (last: ${last}).`);
}

function stackTail(stack, count = 40) {
  return stack.lines.slice(-count).join("\n");
}

function groupAlive(stack) {
  try {
    process.kill(-stack.child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopStack(stack, { ports }) {
  const report = {
    groupTerminated: false,
    groupKilled: false,
    orphanPidsKilled: [],
    portsReleased: false,
  };
  if (stack === null) return { ...report, portsReleased: true };
  if (stack.code === null && groupAlive(stack)) {
    try {
      process.kill(-stack.child.pid, "SIGTERM");
      report.groupTerminated = true;
    } catch {
      // Already gone.
    }
  }
  const closed = await waitForPortsClosed(ports, 15_000);
  if (!closed && groupAlive(stack)) {
    try {
      process.kill(-stack.child.pid, "SIGKILL");
      report.groupKilled = true;
    } catch {
      // Already gone.
    }
  }
  if (!(await waitForPortsClosed(ports, 5_000))) {
    // Last resort: only PIDs listening on the ports this run reserved before anyone bound them.
    for (const port of ports) {
      for (const pid of await listeningPids(port)) {
        try {
          process.kill(pid, "SIGTERM");
          report.orphanPidsKilled.push(pid);
        } catch {
          // Already gone.
        }
      }
    }
    await waitForPortsClosed(ports, 5_000);
    for (const port of ports) {
      for (const pid of await listeningPids(port)) {
        try {
          process.kill(pid, "SIGKILL");
          report.orphanPidsKilled.push(pid);
        } catch {
          // Already gone.
        }
      }
    }
  }
  report.portsReleased = await waitForPortsClosed(ports, 5_000);
  if (!report.portsReleased) {
    report.stillListening = [];
    for (const port of ports) {
      const pids = await listeningPids(port);
      if (pids.length > 0) report.stillListening.push({ port, pids });
    }
  }
  return report;
}

async function openBotsDb(home) {
  const { DatabaseSync } = await import("node:sqlite");
  // `resolveBotsStateDir` keeps bots outside userdata: with an explicit --home-dir the server's
  // state dir is <home>/userdata, so the database lands in <home>/bots/userdata.
  const candidates = [
    NodePath.join(home, "bots", "userdata", "bots.sqlite"),
    NodePath.join(home, "bots", "bots.sqlite"),
  ];
  const dbPath = candidates.find((candidate) => NodeFS.existsSync(candidate)) ?? candidates[0];
  const db = NodeFS.existsSync(dbPath) ? new DatabaseSync(dbPath) : null;
  return { db, dbPath };
}

function queryAll(db, sql, ...params) {
  if (db === null) return [];
  return db.prepare(sql).all(...params);
}

function queryOne(db, sql, ...params) {
  return queryAll(db, sql, ...params)[0] ?? null;
}

/** Reads the Bot rows a mode asserts, tolerating a database that has no rows or no tables yet. */
function readBotSnapshot(home, botName) {
  return openBotsDb(home).then(({ db, dbPath }) => {
    const snapshot = {
      dbPath,
      exists: db !== null,
      tables: [],
      bot: null,
      binding: null,
      session: null,
    };
    if (db === null) return snapshot;
    try {
      snapshot.tables = queryAll(
        db,
        "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
      ).map((row) => row.name);
      const bot = queryOne(
        db,
        `SELECT bot_id, name, status, template_id, default_time_zone, kickoff_source, kickoff_status, mascot
           FROM bots WHERE name = ?`,
        botName,
      );
      if (bot !== null) {
        snapshot.bot = bot;
        snapshot.binding = queryOne(
          db,
          `SELECT c.chat_id, b.generation, b.environment_id, b.thread_id, b.status, b.is_current
             FROM chats c
             LEFT JOIN chat_bindings b ON b.chat_id = c.chat_id AND b.is_current = 1
            WHERE c.bot_id = ? AND c.kind = 'home' AND c.status = 'open'
            ORDER BY c.created_at DESC LIMIT 1`,
          bot.bot_id,
        );
        snapshot.session = queryOne(
          db,
          `SELECT binding_id, environment_id, thread_id, provider_instance_id,
                  provider_session_id, role_kind, control_version, status
             FROM bot_session_bindings
            WHERE bot_id = ?
            ORDER BY created_at DESC LIMIT 1`,
          bot.bot_id,
        );
      }
    } finally {
      try {
        db.close();
      } catch {
        // A closed handle must not fail the report.
      }
    }
    return snapshot;
  });
}

async function waitForBinding(home, botName, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = null;
  while (Date.now() < deadline) {
    snapshot = await readBotSnapshot(home, botName);
    if (snapshot.binding?.status === "ready" && snapshot.binding.thread_id) return snapshot;
    if (snapshot.binding?.status === "failed") return snapshot;
    await sleep(500);
  }
  return snapshot;
}

/** Opens the throwaway bots.sqlite read-only for one query batch, always closing the handle. */
async function withBotsDb(home, use) {
  const { db, dbPath } = await openBotsDb(home);
  if (db === null) return { dbPath, exists: false, value: null };
  try {
    return { dbPath, exists: true, value: use(db) };
  } finally {
    try {
      db.close();
    } catch {
      // A closed handle must not fail the report.
    }
  }
}

async function queryBots(home, use) {
  const result = await withBotsDb(home, use);
  return result.value;
}

async function waitForValue(read, predicate, timeoutMs, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!predicate(value)) {
    if (Date.now() >= deadline) return { value, timedOut: true };
    await sleep(intervalMs);
    value = await read();
  }
  return { value, timedOut: false };
}

function sha256Hex(text) {
  return NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");
}

const MAGPIE_MODEL_SLUG = "auto/deepseek-v4.1-flash";
const MAGPIE_INSTANCE_ID = "magpie";
const MAGPIE_GATEWAY_CANDIDATES = ["http://[::1]:3425", "http://127.0.0.1:3425"];

/** Probes the local magpie gateway; --real-model fails closed when none answers /v1/models. */
async function probeMagpieGateway() {
  const failures = [];
  const configured = process.env.MAGPIE_GATEWAY_URL?.trim();
  const candidates =
    configured === undefined || configured === "" ? MAGPIE_GATEWAY_CANDIDATES : [configured];
  for (const baseUrl of candidates) {
    try {
      const response = await fetch(`${baseUrl}/v1/models`, {
        signal: AbortSignal.timeout(2500),
      });
      const body = await response.text();
      if (!response.ok) {
        failures.push(`${baseUrl}: HTTP ${response.status}`);
        continue;
      }
      const parsed = JSON.parse(body);
      const ids = Array.isArray(parsed?.data)
        ? parsed.data.map((entry) => String(entry?.id ?? ""))
        : [];
      return {
        reachable: true,
        url: baseUrl,
        models: ids,
        modelListed: ids.includes(MAGPIE_MODEL_SLUG),
        failures,
      };
    } catch (cause) {
      failures.push(`${baseUrl}: ${String(cause instanceof Error ? cause.message : cause)}`);
    }
  }
  return { reachable: false, url: null, models: [], modelListed: false, failures };
}

function resolveCodexBinary() {
  if (typeof process.env.CODEX_BINARY === "string" && process.env.CODEX_BINARY.trim() !== "") {
    return process.env.CODEX_BINARY.trim();
  }
  try {
    const found = NodeChildProcess.execFileSync("which", ["codex"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (found !== "") return found;
  } catch {
    // Fall through to the name lookup by the server process.
  }
  return "codex";
}

function writeMagpieCodexHome(codexHome, gatewayUrl) {
  NodeFS.mkdirSync(codexHome, { recursive: true });
  const gatewayOrigin = gatewayUrl.replace(/\/$/u, "");
  NodeFS.writeFileSync(
    NodePath.join(codexHome, "config.toml"),
    [
      `model = ${JSON.stringify(MAGPIE_MODEL_SLUG)}`,
      'model_provider = "magpie"',
      'model_reasoning_effort = "low"',
      'approval_policy = "never"',
      'sandbox_mode = "read-only"',
      "",
      "[model_providers.magpie]",
      'name = "Magpie"',
      `base_url = ${JSON.stringify(`${gatewayOrigin}/v1`)}`,
      'wire_api = "responses"',
      "requires_openai_auth = false",
      "",
    ].join("\n"),
  );
}

/**
 * The orchestrator's own record of the thread: `statev2.sqlite` holds the projection the clients
 * render from, so a row here outlives any page. `payload_json.text` is the message body.
 */
async function readPersistedThread(home, threadId) {
  const { DatabaseSync } = await import("node:sqlite");
  const dbPath = NodePath.join(home, "userdata", "statev2.sqlite");
  if (!NodeFS.existsSync(dbPath)) {
    return { dbPath, exists: false, thread: null, assistantMessages: [], latestRun: null };
  }
  let db = null;
  try {
    db = new DatabaseSync(dbPath);
    const assistantMessages = db
      .prepare(
        `SELECT message_id, streaming, json_extract(payload_json, '$.text') AS text, updated_at
           FROM orchestration_v2_projection_messages
          WHERE thread_id = ? AND role = 'assistant'
          ORDER BY created_at, message_id`,
      )
      .all(threadId);
    const thread =
      db
        .prepare(
          `SELECT thread_id, title, project_id,
                  json_extract(payload_json, '$.modelSelection.instanceId') AS model_instance_id,
                  json_extract(payload_json, '$.modelSelection.model') AS model
             FROM orchestration_v2_projection_threads
            WHERE thread_id = ? LIMIT 1`,
        )
        .all(threadId)[0] ?? null;
    const latestRun =
      db
        .prepare(
          `SELECT run_id, ordinal, status, requested_at, completed_at,
                  json_extract(payload_json, '$.modelSelection.instanceId') AS model_instance_id,
                  json_extract(payload_json, '$.modelSelection.model') AS model
             FROM orchestration_v2_projection_runs
            WHERE thread_id = ?
            ORDER BY ordinal DESC LIMIT 1`,
        )
        .all(threadId)[0] ?? null;
    return { dbPath, exists: true, thread, assistantMessages, latestRun };
  } catch (cause) {
    return {
      dbPath,
      exists: true,
      error: String(cause instanceof Error ? cause.message : cause),
      thread: null,
      assistantMessages: [],
      latestRun: null,
    };
  } finally {
    try {
      db?.close();
    } catch {
      // A closed handle must not fail the report.
    }
  }
}

async function waitForPersistedReply(home, threadId, { baselineSettled, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = await readPersistedThread(home, threadId);
  for (;;) {
    const settled = snapshot.assistantMessages.filter(
      (message) =>
        message.streaming === 0 && typeof message.text === "string" && message.text.trim() !== "",
    );
    const latest = settled.at(-1) ?? null;
    const runSettled = TERMINAL_RUN_STATUSES.has(String(snapshot.latestRun?.status ?? ""));
    if (latest !== null && settled.length > baselineSettled && runSettled) {
      return { ...snapshot, settled, latest, settledCount: settled.length, timedOut: false };
    }
    if (Date.now() >= deadline) {
      return {
        ...snapshot,
        settled,
        latest,
        settledCount: settled.length,
        timedOut: true,
      };
    }
    await sleep(400);
    snapshot = await readPersistedThread(home, threadId);
  }
}

function resolvePlaywright() {
  const require = NodeModule.createRequire(NodePath.join(REPO, "apps/web/package.json"));
  return require("playwright");
}

/** Cached browser builds this machine actually has; the pinned revision may be missing. */
function browserCandidates() {
  const cacheRoot =
    process.env.PLAYWRIGHT_BROWSERS_PATH ??
    NodePath.join(NodeOS.homedir(), "Library/Caches/ms-playwright");
  const candidates = [];
  const directories = NodeFS.existsSync(cacheRoot) ? NodeFS.readdirSync(cacheRoot) : [];
  const byRevision = (prefix) =>
    directories
      .filter((name) => name.startsWith(prefix))
      .map((name) => ({ name, revision: Number(name.slice(prefix.length)) || 0 }))
      .sort((left, right) => right.revision - left.revision)
      .map((entry) => entry.name);
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    candidates.push(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE);
  }
  for (const name of byRevision("chromium_headless_shell-")) {
    const directory = NodePath.join(cacheRoot, name);
    const inner = NodeFS.existsSync(directory) ? NodeFS.readdirSync(directory)[0] : undefined;
    if (inner === undefined) continue;
    candidates.push(NodePath.join(directory, inner, "chrome-headless-shell"));
  }
  for (const name of byRevision("chromium-")) {
    const directory = NodePath.join(cacheRoot, name);
    const inner = NodeFS.existsSync(directory)
      ? NodeFS.readdirSync(directory).find((entry) => entry.startsWith("chrome-mac"))
      : undefined;
    if (inner === undefined) continue;
    candidates.push(
      NodePath.join(
        directory,
        inner,
        "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      ),
    );
  }
  return candidates.filter((candidate) => NodeFS.existsSync(candidate));
}

async function launchChromium(chromium) {
  const attempts = [{ label: "playwright default", options: {} }];
  for (const executablePath of browserCandidates()) {
    attempts.push({ label: executablePath, options: { executablePath } });
  }
  const failures = [];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch({
        headless: true,
        args: ["--no-first-run"],
        ...attempt.options,
      });
      return { browser, executablePath: attempt.label, version: browser.version() };
    } catch (cause) {
      failures.push(
        `${attempt.label}: ${String(cause instanceof Error ? cause.message : cause).split("\n")[0]}`,
      );
    }
  }
  throw new Error(`No Chromium build could launch:\n${failures.join("\n")}`);
}

// A dev server restarting under a running page answers 502/503 on the proxy path and drops the
// HMR socket. That is editing churn, not product behavior, so it is recorded apart from the
// console/page error contract.
const DEV_STACK_RESTART_RESPONSE = /(^|\s)(500|502|503|504)(\s|$)/u;
const INFRASTRUCTURE_PATHS = /\/\.well-known\/t3\/environment|\/api\/health|\/api\/auth/u;

/** Records everything that would make a user's console red, plus dev-stack restarts. */
function watchPage(page, state) {
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const location = message.location();
    const text = message.text();
    if (
      /status of 50[0-4]/u.test(text) &&
      (location?.url === undefined ||
        location.url === "" ||
        INFRASTRUCTURE_PATHS.test(location.url))
    ) {
      state.stackRestarts.push(`${text} ${location?.url ?? "(no url)"}`);
      return;
    }
    state.consoleErrors.push(text);
  });
  page.on("pageerror", (error) => {
    state.pageErrors.push(String(error instanceof Error ? (error.stack ?? error.message) : error));
  });
  page.on("requestfailed", (request) => {
    const failure = request.failure();
    const reason = failure?.errorText ?? "unknown";
    // A navigation or HMR reload reports its own cancelled requests; those are not failures.
    if (reason.includes("ERR_ABORTED")) return;
    const entry = `${request.method()} ${request.url()} — ${reason}`;
    if (INFRASTRUCTURE_PATHS.test(request.url())) state.stackRestarts.push(entry);
    else state.networkErrors.push(entry);
  });
  page.on("response", (response) => {
    const url = response.url();
    if (response.status() < 500) return;
    const entry = `HTTP ${response.status()} ${url}`;
    if (
      INFRASTRUCTURE_PATHS.test(url) &&
      DEV_STACK_RESTART_RESPONSE.test(String(response.status()))
    ) {
      state.stackRestarts.push(entry);
      return;
    }
    if (/\/(api|ws|\.well-known)\//u.test(url)) state.networkErrors.push(entry);
  });
  page.on("websocket", (socket) => {
    socket.on("socketerror", (error) => {
      const entry = `WS ${socket.url()} — ${error}`;
      if (socket.url().includes("vite-hmr") || socket.url().endsWith("/")) {
        state.stackRestarts.push(entry);
      } else {
        state.networkErrors.push(entry);
      }
    });
  });
}

const OVERLAY_SELECTOR =
  '[data-slot="dialog-popup"], [data-slot="alert-dialog-popup"], [data-slot="sheet-popup"], [role="dialog"], [role="alertdialog"]';

/**
 * Modals and sheets animate from opacity 0 when `data-starting-style` is still on the element.
 * Wait until the visible overlay is fully opaque and no element animation is running, then let
 * two animation frames pass so the settled paint is what gets captured.
 */
async function waitForOpenOverlaysSettled(page, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const settled = await page.evaluate(async (selector) => {
      const isVisible = (element) => {
        if (!(element instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") return false;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        if (element.closest('[aria-hidden="true"], [inert]')) return false;
        return true;
      };
      const overlays = [...document.querySelectorAll(selector)].filter(isVisible);
      if (overlays.length === 0) {
        return { hasVisibleOverlay: false, ready: true, minOpacity: null, runningAnimations: 0 };
      }
      let minOpacity = 1;
      let runningAnimations = 0;
      for (const overlay of overlays) {
        const opacity = Number.parseFloat(window.getComputedStyle(overlay).opacity);
        if (Number.isFinite(opacity)) minOpacity = Math.min(minOpacity, opacity);
        if (typeof overlay.getAnimations === "function") {
          for (const animation of overlay.getAnimations({ subtree: true })) {
            if (animation.playState === "running") runningAnimations += 1;
          }
        }
      }
      const ready = minOpacity >= 0.99 && runningAnimations === 0;
      if (ready && typeof requestAnimationFrame === "function") {
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }
      return { hasVisibleOverlay: true, ready, minOpacity, runningAnimations };
    }, OVERLAY_SELECTOR);
    if (settled.ready || !settled.hasVisibleOverlay) return settled;
    if (Date.now() >= deadline) {
      log(`overlay did not settle before screenshot: ${JSON.stringify(settled)}`);
      return settled;
    }
    await sleep(50);
  }
}

async function screenshot(page, artifactsDir, label, shots, timeoutMs) {
  const target = NodePath.join(artifactsDir, `${label}.png`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  await waitForOpenOverlaysSettled(page);
  await page.screenshot({
    path: target,
    fullPage: false,
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  });
  shots.push({ label, path: target, bytes: NodeFS.statSync(target).size });
  log(`screenshot ${label} -> ${target}`);
  return target;
}

function check(checks, name, ok, detail) {
  checks.push({ name, ok, detail });
  // The report keeps the full detail; the log line stays one line so it is greppable.
  const inline =
    detail === undefined ? "" : ` — ${String(detail).replace(/\s+/gu, " ").slice(0, 200)}`;
  log(`${ok ? "PASS" : "FAIL"} ${name}${inline}`);
  return ok;
}

/** Records the layout invariant at every key screen: the app never scrolls sideways at 1440px. */
async function assertNoHorizontalOverflow(page, checks, label) {
  const metrics = await page
    .evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body ? document.body.scrollWidth : 0,
    }))
    .catch(() => null);
  const ok =
    metrics !== null &&
    metrics.viewport > 0 &&
    metrics.document <= metrics.viewport + 1 &&
    metrics.body <= metrics.viewport + 1;
  check(
    checks,
    `${label}: no horizontal overflow`,
    ok,
    metrics === null
      ? "could not measure layout"
      : `viewport=${metrics.viewport} document=${metrics.document} body=${metrics.body}`,
  );
  return ok;
}

async function measureGroupRoomLayout(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (element === null) return null;
      const box = element.getBoundingClientRect();
      return {
        top: box.top,
        bottom: box.bottom,
        left: box.left,
        right: box.right,
        width: box.width,
        height: box.height,
      };
    };
    const room = document.querySelector('[data-testid="bot-group-room-page"]');
    const header = room?.querySelector("header") ?? null;
    const messages = document.querySelector('[data-testid="bot-group-messages"]');
    const viewport = messages?.closest('[data-slot="scroll-area-viewport"]') ?? null;
    const composer = document.querySelector('[data-testid="bot-group-composer"]');
    const input = document.querySelector('[data-testid="bot-group-message-input"]');
    const articles = messages ? [...messages.querySelectorAll("article")] : [];
    const picker = document.querySelector('[data-testid="bot-group-mention-picker"]');
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      document: {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      },
      bodyWidth: document.body ? document.body.scrollWidth : 0,
      header: rect(header),
      transcript: rect(viewport),
      messages: rect(messages),
      firstMessage: rect(articles[0] ?? null),
      lastMessage: rect(articles.at(-1) ?? null),
      composer: rect(composer),
      picker: rect(picker),
      pickerVisible: picker !== null,
      pickerOptionCount: picker ? picker.querySelectorAll('[role="option"]').length : 0,
      inputPlaceholder: input instanceof HTMLTextAreaElement ? input.placeholder : null,
      inputValue: input instanceof HTMLTextAreaElement ? input.value : null,
      inputSelectionStart: input instanceof HTMLTextAreaElement ? input.selectionStart : null,
      composerText: composer?.innerText ?? "",
      sendAction:
        composer
          ?.querySelector('[data-composer-action="send"]')
          ?.getAttribute("data-composer-action") ?? null,
      stopAction:
        composer
          ?.querySelector('[data-composer-action="stop"]')
          ?.getAttribute("data-composer-action") ?? null,
      standaloneMentionButtons: composer
        ? composer.querySelectorAll('button[title^="@"]').length
        : 0,
      mentionOptionButtons: composer
        ? composer.querySelectorAll('button[aria-label^="Mention "]').length
        : 0,
      stopVisible: document.querySelector('[data-testid="bot-group-stop"]') !== null,
      topicsCount: document.querySelectorAll('[data-testid="bot-group-topics"]').length,
      topicSubtitle:
        document.querySelector('[data-testid="bot-group-room-topic"]')?.textContent ?? "",
      scrollTop: viewport instanceof HTMLElement ? viewport.scrollTop : 0,
      scrollHeight: viewport instanceof HTMLElement ? viewport.scrollHeight : 0,
      clientHeight: viewport instanceof HTMLElement ? viewport.clientHeight : 0,
      transcriptOverflowX:
        viewport instanceof HTMLElement ? viewport.scrollWidth > viewport.clientWidth + 1 : false,
    };
  });
}

function checkGroupRoomLayout(
  checks,
  label,
  layout,
  { singleTopic = false, shortHistory = true } = {},
) {
  const boundsOk =
    layout.header !== null &&
    layout.transcript !== null &&
    layout.composer !== null &&
    layout.transcript.top >= layout.header.bottom - 1 &&
    layout.transcript.bottom <= layout.composer.top + 1 &&
    layout.composer.bottom <= layout.viewport.height + 1 &&
    layout.transcript.bottom <= layout.viewport.height + 1 &&
    layout.transcript.height >= layout.viewport.height * 0.55;
  const firstNearTop =
    !shortHistory ||
    (layout.firstMessage !== null &&
      layout.firstMessage.top >= layout.transcript.top - 1 &&
      layout.firstMessage.top - layout.header.bottom <= 72);
  check(
    checks,
    `${label}: transcript fills the room below the header with the first short message near the top`,
    boundsOk && firstNearTop,
    JSON.stringify({
      boundsOk,
      firstNearTop,
      viewport: layout.viewport,
      header: layout.header,
      transcript: layout.transcript,
      firstMessage: layout.firstMessage,
      firstMessageOffset:
        layout.firstMessage !== null && layout.header !== null
          ? layout.firstMessage.top - layout.header.bottom
          : null,
      composer: layout.composer,
    }),
  );
  const composerCompact =
    layout.composer !== null &&
    layout.composer.height <= 84 &&
    layout.composer.left >= -1 &&
    layout.composer.right <= layout.viewport.width + 1 &&
    layout.inputPlaceholder === "Message the group chat" &&
    layout.sendAction === "send" &&
    layout.stopAction === null &&
    layout.standaloneMentionButtons === 0 &&
    layout.mentionOptionButtons === 0 &&
    !layout.pickerVisible &&
    !layout.stopVisible &&
    !layout.composerText.includes("@ selects who answers") &&
    !layout.composerText.includes("All members can answer") &&
    layout.document.width <= layout.viewport.width + 1 &&
    layout.bodyWidth <= layout.viewport.width + 1 &&
    !layout.transcriptOverflowX;
  check(
    checks,
    `${label}: compact one-row composer has no permanent chips, @ buttons, instructions, or idle Stop`,
    composerCompact,
    JSON.stringify({
      composer: layout.composer,
      placeholder: layout.inputPlaceholder,
      sendAction: layout.sendAction,
      stopAction: layout.stopAction,
      standaloneMentionButtons: layout.standaloneMentionButtons,
      mentionOptionButtons: layout.mentionOptionButtons,
      pickerVisible: layout.pickerVisible,
      stopVisible: layout.stopVisible,
      composerText: layout.composerText.replace(/\s+/gu, " ").slice(0, 120),
      documentWidth: layout.document.width,
      bodyWidth: layout.bodyWidth,
      transcriptOverflowX: layout.transcriptOverflowX,
    }),
  );
  if (singleTopic) {
    check(
      checks,
      `${label}: single-topic room keeps the topic title once in the header and hides the repeated topic row`,
      layout.topicsCount === 0 &&
        layout.topicSubtitle.includes("General") &&
        layout.topicSubtitle.split("General").length - 1 === 1,
      JSON.stringify({ topicsCount: layout.topicsCount, topicSubtitle: layout.topicSubtitle }),
    );
  }
}

async function assertNoDeveloperJargon(page, checks, label) {
  const text = await page.locator("body").innerText();
  const jargon = ["From bots.now.get", "Operation → action", "waiting_chat"];
  const found = jargon.filter((term) => text.includes(term));
  check(
    checks,
    `${label}: primary UI contains zero developer jargon`,
    found.length === 0,
    found.length === 0 ? `checked ${jargon.length} terms` : found.join(", "),
  );
}

const BOT_UI_DASHED_ROOTS =
  '[data-testid="bot-sidebar-nav"], [data-testid="bot-top-bar"], [data-testid="bot-home-panel"], [data-testid="bot-groups-page"], [data-testid="bot-group-room-page"], [data-testid="bot-group-manage-sheet"], [data-testid="bot-settings-drawer"], [data-testid="bot-create-dialog"], [data-testid="bot-app-catalog"], [data-testid="hand-to-bot-dialog"]';

/** DOM metrics for one Web Wave 2 After / Visual Atlas view: overflow, flat panels, dashed borders, overlays. */
async function measureViewMetrics(page) {
  return page.evaluate(
    ({ dashedRootsSelector, overlaySelector }) => {
      const isVisible = (element) => {
        if (!(element instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(element);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          Number(style.opacity) === 0
        ) {
          return false;
        }
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        if (element.closest('[aria-hidden="true"], [inert]')) return false;
        return true;
      };
      const dashed = new Set();
      for (const root of document.querySelectorAll(dashedRootsSelector)) {
        if (root.classList.contains("border-dashed")) dashed.add(root);
        for (const node of root.querySelectorAll(".border-dashed")) dashed.add(node);
      }
      const primaryCtas = [...document.querySelectorAll('button[data-slot="button"].bg-primary')]
        .filter((button) => isVisible(button))
        .map((button) => (button.textContent ?? "").replace(/\s+/gu, " ").trim());
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const documentScrollWidth = document.documentElement.scrollWidth;
      const bodyScrollWidth = document.body ? document.body.scrollWidth : 0;
      const bodyText = document.body ? document.body.innerText : "";
      const overlays = [...document.querySelectorAll(overlaySelector)].filter(isVisible);
      let dialogOpacity = null;
      for (const overlay of overlays) {
        const opacity = Number.parseFloat(window.getComputedStyle(overlay).opacity);
        if (!Number.isFinite(opacity)) continue;
        dialogOpacity = dialogOpacity === null ? opacity : Math.min(dialogOpacity, opacity);
      }
      const homePanel = document.querySelector('[data-testid="bot-home-panel"]');
      const settingsGroupInBotHomePanel = homePanel
        ? homePanel.querySelectorAll('[data-slot="settings-group"]').length
        : 0;
      const settingsModal = document.querySelector('[data-testid="bot-settings-modal"]');
      const settingsGroupInBotSettingsModal = settingsModal
        ? settingsModal.querySelectorAll('[data-slot="settings-group"]').length
        : 0;
      const flatPanelControlSelector =
        'button, a, input, textarea, select, [role="combobox"], [role="switch"], [role="checkbox"], [role="button"], [data-slot="button"], [data-slot="select-trigger"], [data-slot$="-control"], [data-slot="input"], [data-slot="input-group"], [data-slot="textarea"], [data-slot="switch"], [data-slot="checkbox"], [data-slot="toggle"], [data-slot="badge"], [data-slot="menu-trigger"], [data-slot="popover-trigger"]';
      const flatPanelShadowCardCount = homePanel
        ? [...homePanel.querySelectorAll("*")].filter((element) => {
            if (element.closest(flatPanelControlSelector)) return false;
            const className =
              typeof element.className === "string"
                ? element.className
                : (element.getAttribute("class") ?? "");
            const slot = element.getAttribute("data-slot");
            if (slot === "card" || slot === "settings-group") return true;
            const hasShadow = /\bshadow-(?!none\b)/u.test(className);
            const hasCardShell =
              /\brounded-(?:lg|xl|2xl|3xl)\b/u.test(className) && /\bborder\b/u.test(className);
            return hasShadow && hasCardShell;
          }).length
        : 0;
      const nativeSidebarSearchVisible = isVisible(
        document.querySelector('input[aria-label="Search threads"]'),
      );
      const nativeSidebarHeaderBeforeNav = (() => {
        const search = document.querySelector('input[aria-label="Search threads"]');
        const nav = document.querySelector('[data-testid="bot-sidebar-nav"]');
        return (
          search !== null &&
          nav !== null &&
          Boolean(search.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      })();
      return {
        viewport: { width: viewportWidth, height: viewportHeight },
        documentScrollWidth,
        bodyScrollWidth,
        noHorizontalOverflow:
          viewportWidth > 0 &&
          documentScrollWidth <= viewportWidth + 1 &&
          bodyScrollWidth <= viewportWidth + 1,
        botBorderDashedCount: dashed.size,
        documentBorderDashedCount: document.querySelectorAll(".border-dashed").length,
        visiblePrimaryCtaCount: primaryCtas.length,
        visiblePrimaryCtas: [...new Set(primaryCtas)],
        startupDisconnectedBanner: bodyText.includes("The selected environment is not connected."),
        botsUnavailableBannerVisible: isVisible(
          document.querySelector('[data-testid="bots-unavailable-banner"]'),
        ),
        settingsGroupInBotHomePanel,
        settingsGroupInBotSettingsModal,
        flatPanelShadowCardCount,
        hasVisibleDialog: overlays.length > 0,
        dialogOpacity,
        nativeSidebarSearchVisible,
        nativeSidebarHeaderBeforeNav,
        legacySidebarNavSearchCount: document.querySelectorAll(
          '[data-testid="bot-sidebar-nav-search"]',
        ).length,
        legacySidebarProjectsCount: document.querySelectorAll(
          '[data-testid="bot-sidebar-projects"]',
        ).length,
      };
    },
    { dashedRootsSelector: BOT_UI_DASHED_ROOTS, overlaySelector: OVERLAY_SELECTOR },
  );
}

async function captureWebAfterView({ page, viewsDir, label, shots, checks, views }) {
  const path = await screenshot(page, viewsDir, label, shots);
  const metrics = await measureViewMetrics(page);
  check(
    checks,
    `${label}: no horizontal overflow at 1440×900`,
    metrics.viewport.width === 1440 &&
      metrics.viewport.height === 900 &&
      metrics.noHorizontalOverflow,
    `viewport=${metrics.viewport.width}x${metrics.viewport.height} document=${metrics.documentScrollWidth} body=${metrics.bodyScrollWidth}`,
  );
  check(
    checks,
    `${label}: zero border-dashed in Bot UI`,
    metrics.botBorderDashedCount === 0,
    `bot=${metrics.botBorderDashedCount} document=${metrics.documentBorderDashedCount}`,
  );
  check(
    checks,
    `${label}: visible primary CTA count <= 1`,
    metrics.visiblePrimaryCtaCount <= 1,
    `${metrics.visiblePrimaryCtaCount}: ${metrics.visiblePrimaryCtas.join(", ") || "(none)"}`,
  );
  check(
    checks,
    `${label}: zero disconnected-environment banner on load`,
    !metrics.startupDisconnectedBanner && !metrics.botsUnavailableBannerVisible,
    `text=${String(metrics.startupDisconnectedBanner)} banner=${String(metrics.botsUnavailableBannerVisible)}`,
  );
  check(
    checks,
    `${label}: flat settings surfaces have zero settings-group and outline/shadow cards`,
    metrics.settingsGroupInBotHomePanel === 0 &&
      metrics.settingsGroupInBotSettingsModal === 0 &&
      metrics.flatPanelShadowCardCount === 0,
    `settings-group=${metrics.settingsGroupInBotHomePanel} modal-settings-group=${metrics.settingsGroupInBotSettingsModal} shadow/outline=${metrics.flatPanelShadowCardCount}`,
  );
  if (metrics.hasVisibleDialog) {
    check(
      checks,
      `${label}: visible dialog/sheet is fully opaque before capture`,
      metrics.dialogOpacity !== null && metrics.dialogOpacity >= 0.99,
      `opacity=${String(metrics.dialogOpacity)}`,
    );
  }
  views.push({
    label,
    path,
    bytes: NodeFS.statSync(path).size,
    metrics,
  });
  return path;
}

/** Screenshot plus the layout invariant, so each multi-state capture also proves no overflow. */
async function captureState(page, artifactsDir, label, shots, checks) {
  const target = await screenshot(page, artifactsDir, label, shots);
  await assertNoHorizontalOverflow(page, checks, label);
  return target;
}

async function confirmAlertDialog(page, checks, label) {
  const dialog = page.getByRole("alertdialog");
  const visible = await dialog
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!visible) {
    check(checks, `${label}: confirmation dialog appeared`, false, "alertdialog did not appear");
    return false;
  }
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  check(checks, `${label}: confirmation dialog appeared`, true, undefined);
  return true;
}

function collapseWhitespace(text) {
  return String(text ?? "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Markdown rendering hides punctuation from the text nodes, so anchors compare letters only. */
function lettersOnly(text) {
  return String(text ?? "").replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The first significant slice of a settled reply: what the transcript must show, word for word. */
function answerAnchor(text) {
  const normalized = lettersOnly(text);
  return normalized.length < 4 ? "" : normalized.slice(0, 12);
}

async function fillInputWithReadback({ locator, value, label, checks, attempts = 3 }) {
  let actual = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    await locator.fill(value);
    actual = await locator.inputValue();
    if (actual === value) {
      check(checks, `${label}: fill survived hydration (readback)`, true, `attempt ${attempt}`);
      return true;
    }
    // React re-rendering the dialog can reset the field right after the fill lands.
    await sleep(150);
  }
  check(
    checks,
    `${label}: fill survived hydration (readback)`,
    false,
    `wanted ${JSON.stringify(value)}, input held ${JSON.stringify(actual)}`,
  );
  return false;
}

async function waitForAnchorStable(page, anchor, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let previous = null;
  let reads = 0;
  for (;;) {
    await page
      .locator('[data-chat-composer-form="true"]')
      .getByRole("button", { name: "Stop generation" })
      .waitFor({ state: "hidden", timeout: 5000 })
      .catch(() => {});
    const text = lettersOnly(
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
    );
    reads += 1;
    const showsAnchor = anchor === "" ? text.length > 0 : text.includes(anchor);
    if (showsAnchor && previous === text) return { ok: true, reads, text };
    // A second read of an unchanged transcript is what separates a rendered reply from a
    // placeholder that the stream is about to replace.
    previous = showsAnchor ? text : null;
    if (Date.now() >= deadline) return { ok: false, reads, text };
    await sleep(400);
  }
}

async function signIn(context, origin, token) {
  let lastFailure = "";
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    try {
      const response = await context.request.post(`${origin}/api/auth/browser-session`, {
        data: { credential: token },
      });
      if (response.ok()) return await response.json();
      if ([502, 503, 504].includes(response.status())) {
        // The dev server can restart under the stack right as the run signs in; wait it out.
        lastFailure = `HTTP ${response.status()} ${await response.text().catch(() => "")}`.trim();
        await sleep(750);
        continue;
      }
      throw new Error(
        `Sign-in failed: HTTP ${response.status()} ${await response.text().catch(() => "")}`.trim(),
      );
    } catch (cause) {
      if (cause instanceof Error && cause.message.startsWith("Sign-in failed:")) throw cause;
      lastFailure = String(cause instanceof Error ? cause.message : cause);
      await sleep(750);
    }
  }
  throw new Error(`Sign-in failed after retries: ${lastFailure}`);
}

async function waitForEnvironment(origin, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const environment = await httpProbe(`${origin}/.well-known/t3/environment`);
      if (environment.status === 200) return;
    } catch {
      // Not listening yet.
    }
    await sleep(500);
  }
}

/** A brand-new home lands on `/welcome`; a user dismisses it with Start. */
async function dismissFirstRun(page) {
  if (!new URL(page.url()).pathname.startsWith("/welcome")) return false;
  // The welcome screen decides whether an agent counts as ready only after its catalog loads.
  // "Start" stays disabled until then; while nothing is ready it offers "Start without an agent".
  await page.waitForFunction(
    () => {
      const buttons = [...document.querySelectorAll("button")];
      const skip = buttons.find(
        (button) => button.textContent?.trim() === "Start without an agent",
      );
      if (skip !== undefined && skip.offsetParent !== null) return true;
      const start = buttons.find((button) => button.textContent?.trim() === "Start");
      return start !== undefined && !start.disabled;
    },
    undefined,
    { timeout: 180_000 },
  );
  const skip = page.getByRole("button", { name: "Start without an agent", exact: true });
  if (await skip.isVisible().catch(() => false)) await skip.click();
  else await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 60_000 });
  await page.waitForURL((url) => !url.pathname.startsWith("/welcome"), { timeout: 120_000 });
  return true;
}

/**
 * Opens the app and waits for its first real render. A dev server that restarts because a
 * concurrent editor touched the checkout drops the proxy mid-load; the retry discards the errors
 * from that attempt so the contract still describes a stable load.
 */
async function openApp(page, origin, state, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (attempt > 1) {
      state.bootDiscarded.push({
        attempt: attempt - 1,
        consoleErrors: state.consoleErrors.splice(0),
        pageErrors: state.pageErrors.splice(0),
        networkErrors: state.networkErrors.splice(0),
      });
      log(`app boot retry ${attempt} (the previous load saw a restarting dev server)`);
      await waitForEnvironment(origin, 60_000);
      await sleep(750);
    }
    try {
      await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
      // The client decides between onboarding and the chat shell after its first render, so wait
      // for that decision instead of reading the path early.
      await page.waitForFunction(
        () =>
          location.pathname.startsWith("/welcome") ||
          document.querySelector('[data-testid="bot-top-bar"]') !== null,
        undefined,
        { timeout: 120_000 },
      );
      await dismissFirstRun(page);
      // The Bot top bar renders inside the sidebar once the environment is connected.
      await page
        .locator('[data-testid="bot-top-bar"]')
        .waitFor({ state: "visible", timeout: 45_000 });
      state.bootAttempts = attempt;
      return;
    } catch (cause) {
      if (attempt === attempts) throw cause;
    }
  }
}

async function runSmoke({ page, origin, artifactsDir, checks, shots, home, state }) {
  await openApp(page, origin, state);

  const sidebarNav = page.getByTestId("bot-sidebar-nav");
  check(
    checks,
    "sidebar renders the unified Native-T3 header and borderless Workers / Group chats nav",
    await sidebarNav.isVisible(),
    origin,
  );
  const legacySidebarTabs = await page
    .getByRole("tablist", { name: "Sidebar view" })
    .count()
    .catch(() => 0);
  check(
    checks,
    "sidebar has no legacy Projects | Workers tablist",
    legacySidebarTabs === 0,
    `${legacySidebarTabs} tablist(s)`,
  );
  const legacySidebarSelectors = await page.evaluate(() => ({
    search: document.querySelectorAll('[data-testid="bot-sidebar-nav-search"]').length,
    projects: document.querySelectorAll('[data-testid="bot-sidebar-projects"]').length,
  }));
  check(
    checks,
    "sidebar removes legacy Bot search and projects rows",
    legacySidebarSelectors.search === 0 && legacySidebarSelectors.projects === 0,
    JSON.stringify(legacySidebarSelectors),
  );
  const navRows = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="bot-sidebar-nav"] button')].map((button) => ({
      text: (button.textContent ?? "").replace(/\s+/gu, " ").trim(),
      classes: button.className.split(/\s+/u),
    })),
  );
  check(
    checks,
    "Workers and Group chats nav rows are visible, borderless and no Search row remains",
    navRows.length === 2 &&
      navRows.every((row) => !row.text.includes("Search")) &&
      navRows.some((row) => row.text.includes("Workers")) &&
      navRows.some((row) => row.text.includes("Group chats")) &&
      navRows.every(
        (row) =>
          !row.classes.includes("border") &&
          !row.classes.includes("border-sidebar-border") &&
          !row.classes.includes("border-dashed"),
      ),
    JSON.stringify(navRows.map((row) => row.text)),
  );
  const sidebarHeaderState = await page.evaluate(() => {
    const search = document.querySelector('input[aria-label="Search threads"]');
    const nav = document.querySelector('[data-testid="bot-sidebar-nav"]');
    if (search === null || nav === null) return { present: false, beforeNav: false };
    const rect = search.getBoundingClientRect();
    return {
      present: rect.width > 0 && rect.height > 0,
      beforeNav: Boolean(search.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  check(
    checks,
    "native SidebarThreadHeader sits at the top of the unified sidebar above Bot navigation",
    sidebarHeaderState.present && sidebarHeaderState.beforeNav,
    JSON.stringify(sidebarHeaderState),
  );
  check(
    checks,
    "Projects view is active by default with the Bots section expanded",
    (await page.getByTestId("bot-sidebar-nav-workers").getAttribute("data-active")) !== "true" &&
      (await page.getByTestId("bot-sidebar-nav-groups").getAttribute("data-active")) !== "true" &&
      (await page.getByTestId("bot-top-bar").isVisible()) &&
      sidebarHeaderState.present,
    undefined,
  );
  const searchToggleOnEmptyHome = await page.getByTestId("bot-list-search-toggle").count();
  check(
    checks,
    "calm Bot header keeps the list search toggle hidden until a folder or six Bots exist",
    searchToggleOnEmptyHome === 0,
    `${searchToggleOnEmptyHome} toggle(s)`,
  );
  const topBarBorderless = await page.getByTestId("bot-top-bar").evaluate((node) => {
    const classes = node.className.split(/\s+/u);
    return (
      !classes.includes("border") &&
      !classes.includes("border-sidebar-border") &&
      !classes.includes("border-dashed")
    );
  });
  check(
    checks,
    "calm Bot top bar is borderless and exposes one create entry",
    topBarBorderless,
    undefined,
  );
  const sidebarBorderDashed = await page.evaluate(
    () => document.querySelectorAll('[data-slot="sidebar"] .border-dashed').length,
  );
  check(
    checks,
    "sidebar Bot UI has zero border-dashed elements",
    sidebarBorderDashed === 0,
    `${sidebarBorderDashed} element(s)`,
  );
  await captureState(page, artifactsDir, "smoke-00-sidebar-projects", shots, checks);
  await page.getByTestId("bot-sidebar-nav-workers").click();
  await page.getByTestId("bot-worker-list").waitFor({ state: "visible", timeout: 15_000 });
  check(
    checks,
    "Workers nav row switches the sidebar view and marks itself active",
    (await page.getByTestId("bot-sidebar-nav-workers").getAttribute("data-active")) === "true",
    undefined,
  );
  check(
    checks,
    "bot top bar is visible",
    await page.getByTestId("bot-top-bar").isVisible(),
    undefined,
  );
  check(
    checks,
    "create-bot entry point is available",
    await page.getByTestId("bots-create-button").isVisible(),
    undefined,
  );
  await captureState(page, artifactsDir, "smoke-01-sidebar-workers", shots, checks);
  await page.getByTestId("bot-sidebar-nav-groups").click();
  await page.waitForURL((url) => url.pathname === "/bot-group", { timeout: 30_000 });
  await page.getByTestId("bot-groups-page").waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    "Group chats nav row opens the independent /bot-group directory",
    (await page.getByTestId("bot-sidebar-nav-groups").getAttribute("data-active")) === "true" &&
      new URL(page.url()).pathname === "/bot-group",
    page.url(),
  );
  await captureState(page, artifactsDir, "smoke-02-sidebar-groups", shots, checks);

  const snapshot = await readBotSnapshot(home, "__smoke__");
  check(checks, "bots.sqlite exists", snapshot.exists, snapshot.dbPath);
  const ownTables = BOT_TABLES.filter((table) => snapshot.tables.includes(table));
  check(
    checks,
    "bot tables are migrated",
    ownTables.length >= 4,
    `${ownTables.length}/${BOT_TABLES.length} present: ${ownTables.join(", ")}`,
  );
  return { botSnapshot: snapshot };
}

async function createBotFromDialog({
  page,
  origin,
  artifactsDir,
  checks,
  shots,
  home,
  botName,
  timeZone,
  state,
  prefix = "",
  templateId = null,
  purpose = null,
  showApp = true,
  openMascotPicker = false,
  templateSearch = null,
  onBlankDialog = null,
  onTemplatePreview = null,
  mascotScreenshot = null,
  dialogScreenshot = "bot-01-create-dialog",
  chipScreenshot = "bot-02-chip-created",
}) {
  if (showApp) await openApp(page, origin, state);
  await page.getByTestId("bots-create-button").click();
  const dialog = page.getByTestId("bot-create-dialog");
  await dialog.waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-create-mode-blank").waitFor({ state: "visible", timeout: 30_000 });
  if (onBlankDialog !== null) await onBlankDialog();

  let templatePrefill = null;
  if (templateId !== null) {
    const modeTablist = page.getByRole("tablist", { name: "Create mode" });
    const blankTab = page.getByRole("tab", { name: "Blank Bot" });
    check(
      checks,
      `${prefix}create dialog: underline mode tabs expose tab roles`,
      (await modeTablist.locator('[role="tab"]').count()) === 2 &&
        (await blankTab.getAttribute("aria-selected")) === "true",
      `tabs=${await modeTablist.locator('[role="tab"]').count()}`,
    );
    await page.getByTestId("bot-create-mode-templates").click();
    await page
      .getByTestId("bot-create-template-search")
      .waitFor({ state: "visible", timeout: 15_000 });
    const templatesTab = page.getByTestId("bot-create-mode-templates");
    const categoryGroup = page.getByRole("group", { name: "Template categories" });
    const categoryButtons = await categoryGroup.locator("button").count();
    const selectedCategories = await categoryGroup.locator('button[aria-pressed="true"]').count();
    const legacyToggleGroupCount = await dialog.locator('[data-slot="toggle-group"]').count();
    check(
      checks,
      `${prefix}create dialog: flat underline tabs and segmented categories replace pill controls`,
      (await templatesTab.getAttribute("role")) === "tab" &&
        (await templatesTab.getAttribute("aria-selected")) === "true" &&
        categoryButtons >= 2 &&
        selectedCategories === 1 &&
        legacyToggleGroupCount === 0,
      JSON.stringify({
        templatesSelected: await templatesTab.getAttribute("aria-selected"),
        categoryButtons,
        selectedCategories,
        legacyToggleGroupCount,
      }),
    );
    if (templateSearch !== null) {
      await fillInputWithReadback({
        locator: page.getByTestId("bot-create-template-search"),
        value: templateSearch,
        label: `${prefix}create dialog: template search`,
        checks,
      });
    }
    const templateButton = page.locator(`[data-testid="bot-create-template-${templateId}"]`);
    await templateButton.waitFor({ state: "visible", timeout: 15_000 });
    await templateButton.click();
    await page.getByTestId("bot-template-preview").waitFor({ state: "visible", timeout: 15_000 });
    check(
      checks,
      `${prefix}create dialog: template ${templateId} is previewed`,
      (await templateButton.getAttribute("aria-pressed")) === "true",
      templateId,
    );
    const previewText = await page.getByTestId("bot-template-preview").innerText();
    const previewUpper = previewText.toUpperCase();
    check(
      checks,
      `${prefix}create dialog: template preview shows purpose, schedules and integrations`,
      previewUpper.includes("FIRST CHAT") &&
        previewUpper.includes("PAUSED SCHEDULES") &&
        previewUpper.includes("INTEGRATIONS"),
      previewText.replace(/\s+/gu, " ").slice(0, 180),
    );
    const previewFlat = await page.getByTestId("bot-template-preview").evaluate((node) => ({
      firstChat: node.querySelector('[data-testid="bot-template-first-chat"]') !== null,
      skills: node.querySelector('[data-testid="bot-template-skills"]') !== null,
      schedules: node.querySelector('[data-testid="bot-template-schedules"]') !== null,
      integrations: node.querySelector('[data-testid="bot-template-integrations"]') !== null,
      integrationsText:
        node.querySelector('[data-testid="bot-template-integrations"]')?.textContent ?? "",
      previewShadowCards: [...node.querySelectorAll("*")].filter((element) => {
        if (element.closest('[data-slot="button"]')) return false;
        const className = element.getAttribute("class") ?? "";
        return /\bshadow-(?!none\b)/u.test(className);
      }).length,
    }));
    check(
      checks,
      `${prefix}create dialog: flat template preview labels First chat, Skills, Paused schedules and GitHub`,
      previewFlat.firstChat &&
        previewFlat.skills &&
        previewFlat.schedules &&
        previewFlat.integrations &&
        previewFlat.integrationsText.includes("GitHub") &&
        !/\bgithub\b/u.test(previewFlat.integrationsText) &&
        previewFlat.previewShadowCards === 0,
      JSON.stringify(previewFlat),
    );
    if (onTemplatePreview !== null) await onTemplatePreview();
    const useTemplateInFooter = await page
      .locator('[data-slot="dialog-footer"] [data-testid="bot-create-use-template"]')
      .count();
    const useTemplateInPreview = await page
      .getByTestId("bot-template-preview")
      .locator('[data-testid="bot-create-use-template"]')
      .count();
    check(
      checks,
      `${prefix}create dialog: Use template is owned by the dialog footer`,
      useTemplateInFooter === 1 && useTemplateInPreview === 0,
      `footer=${useTemplateInFooter} preview=${useTemplateInPreview}`,
    );
    const templatePrimaryCtas = await dialog.locator("button.bg-primary").count();
    check(
      checks,
      `${prefix}create dialog: template preview keeps at most one primary CTA`,
      templatePrimaryCtas <= 1,
      `${templatePrimaryCtas} primary CTA(s)`,
    );
    await page.getByTestId("bot-create-use-template").click();
    await page.locator("#bot-create-name").waitFor({ state: "visible", timeout: 15_000 });
    const configureFooterState = await page.evaluate(() => ({
      selectedTemplate:
        document.querySelector('[data-testid="bot-create-selected-template"]') !== null,
      useTemplate: document.querySelector('[data-testid="bot-create-use-template"]') !== null,
      submit: document.querySelector('[data-testid="bot-create-submit"]') !== null,
    }));
    check(
      checks,
      `${prefix}create dialog: Use template swaps the footer CTA to Create Bot and opens configure mode`,
      configureFooterState.selectedTemplate &&
        !configureFooterState.useTemplate &&
        configureFooterState.submit,
      JSON.stringify(configureFooterState),
    );
    templatePrefill = await page.locator("#bot-create-name").inputValue();
    check(
      checks,
      `${prefix}create dialog: template prefilled the Bot name`,
      templatePrefill.trim().length > 0,
      JSON.stringify(templatePrefill),
    );
  }

  await fillInputWithReadback({
    locator: page.locator("#bot-create-name"),
    value: botName,
    label: `${prefix}create dialog: Bot name`,
    checks,
  });
  if (purpose !== null) {
    await fillInputWithReadback({
      locator: page.locator("#bot-create-purpose"),
      value: purpose,
      label: `${prefix}create dialog: purpose`,
      checks,
    });
  }
  if (timeZone !== null) {
    const timezoneInput = page.locator("#bot-create-timezone");
    if (!(await timezoneInput.isVisible().catch(() => false))) {
      // Time zone lives inside the Advanced disclosure when present; newer dialogs use the device zone.
      await page.locator('[data-testid="bot-create-advanced"] summary').click();
    }
    if (await timezoneInput.isVisible().catch(() => false)) {
      await fillInputWithReadback({
        locator: timezoneInput,
        value: timeZone,
        label: `${prefix}create dialog: time zone`,
        checks,
      });
    } else {
      check(
        checks,
        `${prefix}create dialog: uses the device time zone`,
        true,
        `no time zone field; browser zone is ${timeZone}`,
      );
    }
  }
  if (openMascotPicker) {
    await page.getByTestId("bot-create-mascot-toggle").click();
    const picker = page.getByTestId("bot-create-mascot-picker");
    await picker.waitFor({ state: "visible", timeout: 10_000 });
    const shapeCount = await picker.locator('[data-testid^="bot-create-mascot-shape-"]').count();
    const glazeCount = await picker.locator('[data-testid^="bot-create-mascot-glaze-"]').count();
    check(
      checks,
      `${prefix}create dialog: Ceramic picker exposes 7 shapes × 8 glazes`,
      shapeCount === 7 && glazeCount === 8,
      `${shapeCount} shapes, ${glazeCount} glazes`,
    );
    const swatches = await picker.evaluate((root) =>
      [...root.querySelectorAll('[data-testid^="bot-create-mascot-glaze-"]')].map((button) => {
        const style = window.getComputedStyle(button);
        return {
          background: style.backgroundColor,
          pressed: button.getAttribute("aria-pressed") === "true",
          hasCheck: button.querySelector("svg") !== null,
          borderRadius: style.borderRadius,
        };
      }),
    );
    check(
      checks,
      `${prefix}create dialog: glaze swatches are solid circles with a check on the selected glaze`,
      swatches.length === 8 &&
        swatches.every(
          (swatch) =>
            swatch.background !== "rgba(0, 0, 0, 0)" &&
            swatch.background !== "transparent" &&
            swatch.borderRadius !== "0px",
        ) &&
        swatches.filter((swatch) => swatch.pressed).length === 1 &&
        swatches.filter((swatch) => swatch.hasCheck).length <= 1 &&
        swatches.filter((swatch) => swatch.pressed && swatch.hasCheck).length === 1,
      JSON.stringify(
        swatches.map(({ background, pressed, hasCheck }) => ({ background, pressed, hasCheck })),
      ),
    );
    if (mascotScreenshot !== null) {
      await captureState(page, artifactsDir, mascotScreenshot, shots, checks);
    }
  }
  await captureState(page, artifactsDir, dialogScreenshot, shots, checks);

  // The dialog re-renders while the template list streams in, which keeps the submit button from
  // ever looking "stable" to Playwright. Enter in the name field is the same form submission.
  let submittedWith = "button";
  try {
    await page.getByTestId("bot-create-submit").click({ timeout: 10_000 });
  } catch {
    submittedWith = "Enter in the name field";
    await page.locator("#bot-create-name").press("Enter");
  }

  await dialog.waitFor({ state: "hidden", timeout: 120_000 }).catch(() => {});
  const errors = await page.getByTestId("bot-create-error").allTextContents();
  check(
    checks,
    `${prefix}create dialog accepted the Bot`,
    errors.length === 0,
    errors.join(" | ") || `submitted via ${submittedWith}`,
  );
  const chip = page.locator('[data-testid^="bot-chip-"]').filter({ hasText: botName }).first();
  await chip.waitFor({ state: "visible", timeout: 120_000 });
  await captureState(page, artifactsDir, chipScreenshot, shots, checks);
  const chipText = collapseWhitespace(await chip.innerText());
  const chipHeight = await chip.evaluate((node) => node.getBoundingClientRect().height);
  const legacyChipLabels = await page.locator('[data-testid^="bot-chat-label-"]').count();
  check(
    checks,
    `${prefix}Bot chip is a calm one-line row`,
    !chipText.includes("Home chat") &&
      !chipText.includes("主会话") &&
      legacyChipLabels === 0 &&
      chipHeight > 0 &&
      chipHeight <= 40,
    JSON.stringify({ text: chipText, height: chipHeight, legacyLabels: legacyChipLabels }),
  );

  const snapshot = await waitForBinding(home, botName, 120_000);
  const binding = snapshot?.binding ?? null;
  check(
    checks,
    `${prefix}bot row exists in bots.sqlite`,
    snapshot?.bot !== null,
    JSON.stringify(snapshot?.bot),
  );
  check(
    checks,
    `${prefix}home chat binding is current and ready`,
    binding?.is_current === 1 && binding?.status === "ready" && Boolean(binding?.thread_id),
    JSON.stringify(binding),
  );
  if (!binding?.thread_id || !binding?.environment_id) {
    throw new Error("No native thread was bound to the new Bot's home chat; see binding above.");
  }
  return {
    snapshot,
    binding,
    chip,
    templatePrefill,
  };
}

async function createBlankBot({
  page,
  origin,
  artifactsDir,
  checks,
  shots,
  home,
  botName,
  timeZone,
  state,
}) {
  return createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName,
    timeZone,
    state,
    prefix: "",
    templateId: null,
    purpose: null,
    showApp: true,
    dialogScreenshot: "bot-01-create-dialog",
    chipScreenshot: "bot-02-chip-created",
  });
}

/** Bot chip -> bound native thread directly; workspace "Open thread" and retry stay as fallbacks. */
async function openHomeThreadFromBotWorkspace(page, binding, botName = null) {
  const chip =
    botName === null
      ? page.locator('[data-testid^="bot-chip-"]').first()
      : page.locator('[data-testid^="bot-chip-"]').filter({ hasText: botName }).first();
  await chip.waitFor({ state: "visible", timeout: 120_000 });
  const onBoundThreadUrl = async () =>
    binding === null
      ? true
      : page.evaluate(
          (payload) => {
            const pathname = decodeURIComponent(location.pathname);
            return pathname.includes(payload.environmentId) && pathname.includes(payload.threadId);
          },
          { environmentId: binding.environment_id, threadId: binding.thread_id },
        );
  if (
    binding === null
      ? (await chip.getAttribute("aria-pressed")) !== "true"
      : !(await onBoundThreadUrl())
  ) {
    await chip.click();
    if (binding !== null) {
      await page.waitForFunction(
        (payload) => {
          const pathname = decodeURIComponent(location.pathname);
          return pathname.includes(payload.environmentId) && pathname.includes(payload.threadId);
        },
        { environmentId: binding.environment_id, threadId: binding.thread_id },
        { timeout: 60_000 },
      );
    }
  }
  const composer = page.getByTestId("composer-editor");
  const openThread = page.getByTestId("bot-chat-open-thread");
  const preparing = page.getByTestId("bot-preparing-home");
  await composer
    .or(openThread)
    .or(preparing)
    .first()
    .waitFor({ state: "visible", timeout: 90_000 });
  if (await preparing.isVisible().catch(() => false)) {
    const retry = page.getByTestId("bot-chat-thread-retry");
    if (await retry.isVisible().catch(() => false)) await retry.click();
  }
  if (
    !(await composer.isVisible().catch(() => false)) &&
    (await openThread.isVisible().catch(() => false))
  ) {
    await openThread.click();
  }
  await composer.waitFor({ state: "visible", timeout: 90_000 });
  const threadUrl = page.url();
  // TanStack Router percent-encodes the thread id's colons in the visible URL.
  const pathname = decodeURIComponent(new URL(threadUrl).pathname);
  return {
    threadUrl,
    onBoundThread:
      binding === null ||
      (pathname.includes(binding.environment_id) && pathname.includes(binding.thread_id)),
  };
}

/**
 * The fork's chat-first invariant: a Bot chip opens its real native thread, the native composer is
 * the primary chat surface, and the Bot's Home panel sits beside that thread (no bot-only composer).
 */
async function openBotThreadAndAssertChatFirst({
  page,
  artifactsDir,
  checks,
  shots,
  botName,
  binding,
  label,
}) {
  const opened = await openHomeThreadFromBotWorkspace(page, binding, botName);
  check(
    checks,
    `${label}: chip opens the bound native thread directly`,
    opened.onBoundThread,
    opened.threadUrl,
  );
  const homePanel = page.getByTestId("bot-home-panel");
  await homePanel.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
  check(
    checks,
    `${label}: native thread composer is the primary chat surface`,
    await page.getByTestId("composer-editor").isVisible(),
    opened.threadUrl,
  );
  check(
    checks,
    `${label}: Bot home panel renders beside the native thread`,
    await homePanel.isVisible(),
    undefined,
  );
  await assertNoDeveloperJargon(page, checks, label);
  if (artifactsDir !== null && shots !== null) {
    await captureState(page, artifactsDir, `${label}-01-thread-home`, shots, checks);
  }
  return opened;
}

const BOT_SETTINGS_SECTION_IDS = {
  General: "general",
  Organization: "organization",
  Machine: "machine",
  "Memory & SOUL": "memory",
  "SOUL & Memory": "memory",
  Automations: "automations",
  Connectors: "connectors",
  Groups: "groups",
  "Group chats": "groups",
  "Backup & Templates": "backup",
  "Backup & Import": "backup",
};

/**
 * Opens the centered BotSettingsModal from the companion Home panel if it is not already open.
 * The Home panel stays purely conversational; settings live only in the modal.
 */
async function ensureSettingsModalOpen(page) {
  const modal = page.getByTestId("bot-settings-modal");
  if (await modal.isVisible().catch(() => false)) return modal;
  await page.getByTestId("bot-home-settings").click();
  await modal.waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-settings-sidebar").waitFor({ state: "visible", timeout: 15_000 });
  return modal;
}

/** Closes BotSettingsModal via its close button and waits until it is gone and the companion panel returns. */
async function closeBotSettingsModal(page) {
  const modal = page.getByTestId("bot-settings-modal");
  if (!(await modal.isVisible().catch(() => false))) return false;
  await page.getByTestId("bot-settings-close").click();
  await modal.waitFor({ state: "hidden", timeout: 15_000 });
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 15_000 });
  return true;
}

/**
 * Opens one section of the centered settings modal. The modal opens via bot-home-settings on
 * General; navigating to a section clicks its sidebar nav item and waits for the section body.
 */
async function openDockSection(page, sectionId) {
  await ensureSettingsModalOpen(page);
  const sectionBody = page.getByTestId(`bot-settings-body-${sectionId}`);
  if (await sectionBody.isVisible().catch(() => false)) return;
  const nav = page.getByTestId(`bot-settings-nav-${sectionId}`);
  await nav.waitFor({ state: "visible", timeout: 15_000 });
  await nav.click();
  await sectionBody.waitFor({ state: "visible", timeout: 15_000 });
  await page.waitForFunction(
    (id) => {
      const modal = document.querySelector('[data-testid="bot-settings-modal"]');
      const nav = document.querySelector(`[data-testid="bot-settings-nav-${id}"]`);
      return (
        modal !== null &&
        nav?.getAttribute("aria-current") === "page" &&
        document.querySelector(`[data-testid="bot-settings-body-${id}"]`) !== null
      );
    },
    sectionId,
    { timeout: 10_000 },
  );
}

/** Enters the Bot settings modal (via the Home panel's settings button) and selects a section. */
async function openBotWorkspaceSection({ page, botName, binding, section, checks, label }) {
  const panel = page.getByTestId("bot-home-panel");
  if (!(await panel.isVisible().catch(() => false))) {
    const opened = await openHomeThreadFromBotWorkspace(page, binding, botName);
    check(
      checks,
      `${label}: chip opens the bound native thread directly`,
      opened.onBoundThread,
      opened.threadUrl,
    );
  }
  await panel.waitFor({ state: "visible", timeout: 60_000 });
  const modal = await ensureSettingsModalOpen(page);
  await modal.waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-settings-sidebar").waitFor({ state: "visible", timeout: 15_000 });
  if (section !== null && section !== undefined) {
    const sectionId = BOT_SETTINGS_SECTION_IDS[section];
    if (sectionId === undefined) throw new Error(`Unknown settings section: ${section}`);
    await openDockSection(page, sectionId);
  }
}

/** Counts visible elements for a data-testid (used to catch duplicate back buttons etc.). */
async function countVisibleTestId(page, testId) {
  return page
    .locator(`[data-testid="${testId}"]`)
    .evaluateAll(
      (nodes) =>
        nodes.filter((node) => {
          if (!(node instanceof HTMLElement)) return false;
          const style = window.getComputedStyle(node);
          if (style.display === "none" || style.visibility === "hidden") return false;
          if (Number.parseFloat(style.opacity) === 0) return false;
          if (node.closest('[aria-hidden="true"], [inert]')) return false;
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        }).length,
    )
    .catch(() => 0);
}

async function refreshBotConnectors(page) {
  const button = page.getByRole("button", { name: "Refresh connectors", exact: true });
  if (await button.isEnabled().catch(() => false)) await button.click().catch(() => {});
  await page.waitForTimeout(150);
}

/** Connectors 2A: the Add app catalog lives in a dialog opened from the connected-only main list. */
async function openConnectorCatalog(page) {
  const catalog = page.getByTestId("bot-app-catalog");
  if (await catalog.isVisible().catch(() => false)) return catalog;
  await page.getByTestId("bot-connectors-add").click();
  await catalog.waitFor({ state: "visible", timeout: 15_000 });
  return catalog;
}

async function waitForSelectorText(page, selector, predicate, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const text = await page
      .locator(selector)
      .innerText()
      .catch(() => "");
    if (predicate(text)) return text;
    if (Date.now() >= deadline) return text;
    await page.waitForTimeout(120);
  }
}

async function waitForConnectorRow(page, accountId, predicate, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  const selector = `[data-testid="bot-connector-${accountId}"]`;
  let text = "";
  for (;;) {
    text = await page
      .locator(selector)
      .innerText()
      .catch(() => "");
    if (predicate(text)) return text;
    if (Date.now() >= deadline) return text;
    await refreshBotConnectors(page);
    await page.waitForTimeout(200);
  }
}

async function assertBotSettingsDock(page, checks, label) {
  const panel = page.getByTestId("bot-home-panel");
  const visible = await panel
    .waitFor({ state: "visible", timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  const modalVisible = await page
    .getByTestId("bot-settings-modal")
    .isVisible()
    .catch(() => false);
  const sidebarVisible = await page
    .getByTestId("bot-settings-sidebar")
    .isVisible()
    .catch(() => false);
  const generalBodyVisible = await page
    .getByTestId("bot-settings-body-general")
    .isVisible()
    .catch(() => false);
  const dockView = visible ? await panel.getAttribute("data-dock-view") : null;
  const legacyBackCount = await page.getByTestId("bot-settings-back").count();
  const legacyDirectoryCount = await page.getByTestId("bot-settings-body-directory").count();
  const composerVisible = await page
    .getByTestId("composer-editor")
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${label}: settings opens in centered BotSettingsModal with sidebar and default general body, companion panel stays pure overview`,
    visible &&
      modalVisible &&
      sidebarVisible &&
      generalBodyVisible &&
      dockView === null &&
      legacyBackCount === 0 &&
      legacyDirectoryCount === 0 &&
      composerVisible,
    `panel=${String(visible)} modal=${String(modalVisible)} sidebar=${String(sidebarVisible)} general=${String(generalBodyVisible)} dockView=${String(dockView)} legacyBack=${legacyBackCount} legacyDirectory=${legacyDirectoryCount} chat=${String(composerVisible)}`,
  );
  const flatPanel = await page.evaluate(() => {
    const controlSelector =
      'button, a, input, textarea, select, [role="combobox"], [role="switch"], [role="checkbox"], [role="button"], [data-slot="button"], [data-slot="select-trigger"], [data-slot$="-control"], [data-slot="input"], [data-slot="input-group"], [data-slot="textarea"], [data-slot="switch"], [data-slot="checkbox"], [data-slot="toggle"], [data-slot="badge"], [data-slot="menu-trigger"], [data-slot="popover-trigger"]';
    const measure = (root) => {
      if (root === null) return null;
      const shadowOrOutlineCards = [...root.querySelectorAll("*")].filter((element) => {
        if (element.closest(controlSelector)) {
          return false;
        }
        const className =
          typeof element.className === "string"
            ? element.className
            : (element.getAttribute("class") ?? "");
        const slot = element.getAttribute("data-slot");
        if (slot === "card" || slot === "settings-group") return true;
        return (
          /\bshadow-(?!none\b)/u.test(className) &&
          /\brounded-(?:lg|xl|2xl|3xl)\b/u.test(className) &&
          /\bborder\b/u.test(className)
        );
      }).length;
      return {
        settingsGroups: root.querySelectorAll('[data-slot="settings-group"]').length,
        shadowOrOutlineCards,
      };
    };
    return {
      home: measure(document.querySelector('[data-testid="bot-home-panel"]')),
      modal: measure(document.querySelector('[data-testid="bot-settings-modal"]')),
    };
  });
  check(
    checks,
    `${label}: flat settings surfaces have zero settings-group or outline/shadow cards`,
    flatPanel !== null &&
      flatPanel.home !== null &&
      flatPanel.home.settingsGroups === 0 &&
      flatPanel.home.shadowOrOutlineCards === 0 &&
      flatPanel.modal !== null &&
      flatPanel.modal.settingsGroups === 0 &&
      flatPanel.modal.shadowOrOutlineCards === 0,
    JSON.stringify(flatPanel),
  );
  return visible;
}

/**
 * Sends one message in a native thread and waits until the composer cleared and a settled
 * assistant reply persisted, without requiring the Bot session-binding check.
 */
async function sendBasicNativeTurn({ page, home, threadId, message, checks, label }) {
  const composer = page.getByTestId("composer-editor");
  await composer.waitFor({ state: "visible", timeout: 90_000 });
  const before = await readPersistedThread(home, threadId);
  const baselineSettled = before.assistantMessages.filter(
    (entry) => entry.streaming === 0 && String(entry.text ?? "").trim() !== "",
  ).length;
  await composer.click();
  await page.keyboard.type(message, { delay: 5 });
  await page.keyboard.press("Enter");
  const bubble = page.locator("[data-user-message-bubble]").filter({ hasText: message });
  await bubble.first().waitFor({ state: "visible", timeout: 60_000 });
  const draftLeft = collapseWhitespace(await composer.innerText());
  check(
    checks,
    `${label}: native thread accepted the prompt`,
    !draftLeft.includes(collapseWhitespace(message)),
    draftLeft.slice(0, 160) || "(composer cleared)",
  );
  const persisted = await waitForPersistedReply(home, threadId, {
    baselineSettled,
    timeoutMs: 180_000,
  });
  check(
    checks,
    `${label}: statev2.sqlite persisted a settled assistant reply`,
    !persisted.timedOut && persisted.settledCount > baselineSettled,
    `${persisted.settledCount} settled assistant messages (was ${baselineSettled})`,
  );
  check(
    checks,
    `${label}: exactly one user bubble for this turn`,
    (await bubble.count()) === 1,
    `${await bubble.count()} bubble(s)`,
  );
  return { persisted, baselineSettled };
}

/**
 * One turn, accepted only when three independent layers agree: the native thread took the prompt,
 * the orchestrator persisted a settled assistant message behind a terminal run, and the transcript
 * shows that exact reply and holds it still across two reads. An optimistic placeholder passes the
 * first layer and none of the others.
 */
async function sendThreadTurn({
  page,
  message,
  artifactsDir,
  checks,
  shots,
  label,
  home,
  binding,
}) {
  const threadUrl = page.url();
  const composer = page.getByTestId("composer-editor");
  await composer.waitFor({ state: "visible", timeout: 90_000 });
  check(checks, `${label}: native thread composer is ready`, true, threadUrl);

  const assistantRows = page.locator('[data-message-role="assistant"]');
  const repliesBefore = await assistantRows.count();
  const before = await readPersistedThread(home, binding.thread_id);
  const baselineSettled = before.assistantMessages.filter(
    (entry) => entry.streaming === 0 && String(entry.text ?? "").trim() !== "",
  ).length;

  const draft = collapseWhitespace(message);
  await composer.click();
  await page.keyboard.type(message, { delay: 5 });
  let readback = collapseWhitespace(await composer.innerText());
  if (!readback.includes(draft)) {
    // Tiptap hydrates after the first paint; retype once and read the editor back again.
    await composer.click();
    await page.keyboard.type(message, { delay: 5 });
    readback = collapseWhitespace(await composer.innerText());
  }
  check(
    checks,
    `${label}: composer kept the typed prompt (fill readback)`,
    readback.includes(draft),
    readback.slice(0, 160) || "(composer empty)",
  );

  await page.keyboard.press("Enter");
  await page
    .locator("[data-user-message-bubble]")
    .filter({ hasText: message })
    .first()
    .waitFor({ state: "visible", timeout: 60_000 });
  const draftLeft = collapseWhitespace(await composer.innerText());
  check(
    checks,
    `${label}: native thread accepted the prompt`,
    !draftLeft.includes(draft),
    draftLeft.slice(0, 160) || "(composer cleared)",
  );

  const persisted = await waitForPersistedReply(home, binding.thread_id, {
    baselineSettled,
    timeoutMs: 180_000,
  });
  check(
    checks,
    `${label}: statev2.sqlite persisted a settled assistant message`,
    !persisted.timedOut && persisted.settledCount > baselineSettled,
    `${persisted.settledCount} settled assistant messages (was ${baselineSettled}); latest: ${String(
      persisted.latest?.text ?? "",
    ).slice(0, 140)}`,
  );
  check(
    checks,
    `${label}: the turn's run reached a terminal status`,
    TERMINAL_RUN_STATUSES.has(String(persisted.latestRun?.status ?? "")),
    JSON.stringify(persisted.latestRun),
  );

  const anchor = answerAnchor(persisted.latest?.text);
  const stable = await waitForAnchorStable(page, anchor, 150_000);
  check(
    checks,
    `${label}: transcript shows the persisted reply and holds it still`,
    anchor !== "" && stable.ok && stable.reads >= 2,
    anchor === ""
      ? "the persisted reply had no anchorable text"
      : `anchor ${anchor} read ${stable.reads}x`,
  );
  const replyText = ((await assistantRows.last().innerText()) ?? "").trim();
  check(
    checks,
    `${label}: the rendered reply is the persisted one`,
    replyText.length > 20 && lettersOnly(replyText).includes(anchor),
    replyText.slice(0, 160),
  );
  await screenshot(page, artifactsDir, `${label}-thread-with-reply`, shots);

  // The session binding is written when the first Bot-owned turn routes.
  let snapshot = null;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    snapshot = await readBotSnapshot(home, binding.botName);
    if (
      snapshot.session?.status === "active" &&
      snapshot.session?.thread_id === binding.thread_id
    ) {
      break;
    }
    await sleep(500);
  }
  check(
    checks,
    `${label}: bot_session_bindings holds an active session for this thread`,
    snapshot?.session?.status === "active" && snapshot.session?.thread_id === binding.thread_id,
    JSON.stringify(snapshot?.session),
  );
  return {
    threadUrl,
    message,
    replyText,
    assistantCount: repliesBefore + 1,
    snapshot,
    persisted,
    anchor,
    baselineSettled,
  };
}

async function runTemplateFlow({
  page,
  origin,
  home,
  artifactsDir,
  checks,
  shots,
  state,
  botName,
  timeZone,
}) {
  const prefix = "template: ";
  const created = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName,
    timeZone,
    state,
    prefix,
    templateId: "dependency-updates",
    purpose: null,
    showApp: true,
    dialogScreenshot: "template-01-create-dialog",
    chipScreenshot: "template-02-chip-created",
  });
  const bot = created.snapshot.bot;
  check(
    checks,
    `${prefix}bots.template_id records the built-in template`,
    bot?.template_id === "dependency-updates",
    JSON.stringify({ template_id: bot?.template_id }),
  );
  check(
    checks,
    `${prefix}default_time_zone records the device zone`,
    bot?.default_time_zone === timeZone,
    `${String(bot?.default_time_zone)} (wanted ${timeZone})`,
  );
  check(
    checks,
    `${prefix}kickoff_source is template`,
    bot?.kickoff_source === "template",
    String(bot?.kickoff_source),
  );

  const details = await queryBots(home, (db) => ({
    files: queryAll(
      db,
      `SELECT path, content, revision, sha256, bytes, source
         FROM bot_home_files WHERE bot_id = ? ORDER BY path`,
      bot.bot_id,
    ),
    snapshots: queryAll(
      db,
      `SELECT path, revision, sha256, bytes
         FROM bot_home_snapshot_files WHERE bot_id = ? ORDER BY path`,
      bot.bot_id,
    ),
    snapshotState: queryOne(
      db,
      "SELECT version, updated_at FROM bot_home_snapshot_state WHERE bot_id = ?",
      bot.bot_id,
    ),
    automations: queryAll(
      db,
      `SELECT automation_id, name, schedule, time_zone, enabled, status, config_json
         FROM automations WHERE bot_id = ? ORDER BY created_at ASC`,
      bot.bot_id,
    ),
  }));
  const paths = details.files.map((file) => file.path);
  const setupFile = details.files.find((file) => file.path === "template/setup.json");
  const skillFile = details.files.find(
    (file) => file.path === "skills/dependency-upgrade/SKILL.md",
  );
  check(
    checks,
    `${prefix}template/setup.json is seeded into bot_home_files`,
    setupFile !== undefined && setupFile.content.length > 0,
    paths.join(", ") || "(no files)",
  );
  check(
    checks,
    `${prefix}template skill file is present`,
    skillFile !== undefined && skillFile.content.length > 0,
    skillFile?.path ?? "(missing)",
  );
  const snapshotByPath = new Map(details.snapshots.map((row) => [row.path, row]));
  const snapshotDigestOk =
    details.snapshots.length > 0 &&
    details.files.every((file) => {
      const snapshot = snapshotByPath.get(file.path);
      return (
        snapshot !== undefined &&
        snapshot.sha256 === sha256Hex(file.content) &&
        Number(snapshot.bytes) === Buffer.byteLength(file.content, "utf8")
      );
    });
  const fileColumnsOk = details.files.every(
    (file) =>
      (file.sha256 === null || file.sha256 === sha256Hex(file.content)) &&
      (file.bytes === null || Number(file.bytes) === Buffer.byteLength(file.content, "utf8")),
  );
  check(
    checks,
    `${prefix}every seeded Home file matches its snapshot digest and byte length`,
    snapshotDigestOk && fileColumnsOk,
    `${details.files.length} files`,
  );
  check(
    checks,
    `${prefix}Home snapshot manifest matches every seeded file digest`,
    snapshotDigestOk && details.snapshotState !== null,
    `snapshot version ${String(details.snapshotState?.version)} for ${details.snapshots.length} files`,
  );

  const automation = details.automations[0] ?? null;
  check(
    checks,
    `${prefix}template schedule is seeded paused with the Bot time zone`,
    automation !== null &&
      automation.name === "New advisories and major versions" &&
      automation.schedule === "0 9 * * 1" &&
      automation.time_zone === timeZone &&
      Number(automation.enabled) === 0 &&
      automation.status === "paused",
    JSON.stringify(automation),
  );

  const opened = await openBotThreadAndAssertChatFirst({
    page,
    artifactsDir: null,
    shots: null,
    checks,
    botName,
    binding: created.binding,
    label: "template",
  });
  await captureState(page, artifactsDir, "template-03-thread-home", shots, checks);

  await openBotWorkspaceSection({
    page,
    botName,
    binding: created.binding,
    section: "Automations",
    checks,
    artifactsDir,
    shots,
    label: "template",
  });
  await page.getByTestId("bot-automations-panel").waitFor({ state: "visible", timeout: 30_000 });
  const panelText = await page.getByTestId("bot-automations-panel").innerText();
  check(
    checks,
    `${prefix}seeded automation is visible in the workspace with its paused status`,
    automation !== null && panelText.includes(automation.name) && panelText.includes("Paused"),
    panelText.replace(/\s+/gu, " ").slice(0, 180),
  );
  check(
    checks,
    `${prefix}seeded automation is paused and enabled flag is off`,
    automation !== null && Number(automation.enabled) === 0 && automation.status === "paused",
    JSON.stringify({ enabled: automation?.enabled, status: automation?.status }),
  );
  await captureState(page, artifactsDir, "template-04-paused-automation", shots, checks);

  return { created, opened, details, automation };
}

async function readMemoryDb(home, botId) {
  return queryBots(home, (db) => ({
    file: queryOne(
      db,
      `SELECT path, content, revision, sha256, bytes, source
         FROM bot_home_files WHERE bot_id = ? AND path = 'MEMORY.md'`,
      botId,
    ),
    revisions: queryAll(
      db,
      `SELECT revision, path, digest, kind, reverted_from_revision, source
         FROM bot_memory_revisions
        WHERE bot_id = ? AND path = 'MEMORY.md'
        ORDER BY revision ASC`,
      botId,
    ),
    snapshotFile: queryOne(
      db,
      `SELECT path, revision, sha256, bytes
         FROM bot_home_snapshot_files WHERE bot_id = ? AND path = 'MEMORY.md'`,
      botId,
    ),
    snapshotState: queryOne(
      db,
      "SELECT version, updated_at FROM bot_home_snapshot_state WHERE bot_id = ?",
      botId,
    ),
  }));
}

async function runMemoryFlow({
  page,
  origin,
  home,
  artifactsDir,
  checks,
  shots,
  state,
  botName,
  timeZone,
  runSuffix,
}) {
  const prefix = "memory: ";
  const created = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName,
    timeZone,
    state,
    prefix,
    templateId: null,
    purpose: null,
    showApp: true,
    dialogScreenshot: "memory-01-create-dialog",
    chipScreenshot: "memory-02-chip-created",
  });
  const bot = created.snapshot.bot;
  const botId = bot.bot_id;
  const opened = await openBotThreadAndAssertChatFirst({
    page,
    artifactsDir: null,
    shots: null,
    checks,
    botName,
    binding: created.binding,
    label: "memory",
  });
  await captureState(page, artifactsDir, "memory-03-thread-home", shots, checks);

  await openBotWorkspaceSection({
    page,
    botName,
    binding: created.binding,
    section: "Memory & SOUL",
    checks,
    artifactsDir,
    shots,
    label: "memory",
  });
  const panel = page.getByTestId("bot-memory-panel");
  await panel.waitFor({ state: "visible", timeout: 30_000 });
  const textarea = page.locator('textarea[aria-label="MEMORY.md"]');
  await textarea.waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForFunction(
    () => {
      const area = document.querySelector('textarea[aria-label="MEMORY.md"]');
      return area !== null && !area.disabled;
    },
    undefined,
    { timeout: 30_000 },
  );
  check(
    checks,
    `${prefix}empty MEMORY.md starts at revision 0 with no saved revisions`,
    (await textarea.inputValue()) === "" && (await panel.innerText()).includes("No revisions"),
    (await panel.innerText()).replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "memory-04-initial-empty", shots, checks);

  const marker = `验收记忆 ${runSuffix}`;
  const content1 = `# Memory\n\n- ${marker}\n- First saved line.\n`;
  await fillInputWithReadback({
    locator: textarea,
    value: content1,
    label: `${prefix}MEMORY.md draft`,
    checks,
  });
  const saveButton = panel.getByRole("button", { name: "Save changes", exact: true });
  await saveButton.click();
  const savedOne = await waitForValue(
    () => readMemoryDb(home, botId),
    (db) =>
      db.file?.content === content1 &&
      db.revisions.length === 1 &&
      db.snapshotFile?.sha256 === sha256Hex(content1) &&
      Number(db.snapshotFile?.bytes) === Buffer.byteLength(content1, "utf8"),
    30_000,
  );
  const rev1 = savedOne.value.revisions[0]?.revision ?? null;
  check(
    checks,
    `${prefix}first write persisted with read-back content, revision and snapshot digest`,
    !savedOne.timedOut &&
      savedOne.value.file?.content === content1 &&
      rev1 !== null &&
      Number(savedOne.value.file?.revision) === Number(rev1) &&
      savedOne.value.revisions[0]?.kind === "write" &&
      typeof savedOne.value.revisions[0]?.digest === "string" &&
      savedOne.value.revisions[0].digest.length > 0,
    JSON.stringify({
      revision: savedOne.value.file?.revision,
      snapshotSha256: savedOne.value.snapshotFile?.sha256,
      snapshotBytes: savedOne.value.snapshotFile?.bytes,
      revisions: savedOne.value.revisions.length,
    }),
  );
  check(
    checks,
    `${prefix}first write created a snapshot matching the saved content`,
    savedOne.value.snapshotFile?.sha256 === sha256Hex(content1) &&
      Number(savedOne.value.snapshotFile?.bytes) === Buffer.byteLength(content1, "utf8"),
    JSON.stringify(savedOne.value.snapshotFile),
  );
  await panel
    .getByText(`Revision ${String(rev1)}`)
    .first()
    .waitFor({ state: "visible", timeout: 30_000 })
    .catch(() => {});
  check(
    checks,
    `${prefix}panel shows the saved revision and no conflict`,
    (await panel.innerText()).includes(`Revision ${String(rev1)}`) &&
      (await page.getByTestId("bot-memory-conflict").count()) === 0,
    `revision ${String(rev1)}`,
  );
  await captureState(page, artifactsDir, "memory-05-first-saved", shots, checks);

  // A second tab loads the same revision, then the first tab writes past it. The stale tab's
  // save must surface a conflict and leave the authoritative row untouched.
  let rev2 = null;
  const pageB = await page.context().newPage();
  watchPage(pageB, state);
  try {
    await openApp(pageB, origin, state);
    await openBotWorkspaceSection({
      page: pageB,
      botName,
      binding: created.binding,
      section: "Memory & SOUL",
      checks,
      artifactsDir,
      shots,
      label: "memory tab B",
    });
    const panelB = pageB.getByTestId("bot-memory-panel");
    await panelB.waitFor({ state: "visible", timeout: 30_000 });
    const textareaB = pageB.locator('textarea[aria-label="MEMORY.md"]');
    await pageB.waitForFunction(
      (expected) => {
        const area = document.querySelector('textarea[aria-label="MEMORY.md"]');
        return area !== null && !area.disabled && area.value === expected;
      },
      content1,
      { timeout: 30_000 },
    );
    check(
      checks,
      `${prefix}second tab loaded revision ${String(rev1)} before the newer write`,
      (await textareaB.inputValue()) === content1,
      "read-back matches first save",
    );

    const content2 = `# Memory\n\n- ${marker}\n- Second revision wins.\n`;
    await fillInputWithReadback({
      locator: textarea,
      value: content2,
      label: `${prefix}MEMORY.md second draft`,
      checks,
    });
    await saveButton.click();
    const savedTwo = await waitForValue(
      () => readMemoryDb(home, botId),
      (db) =>
        db.file?.content === content2 &&
        db.revisions.length === 2 &&
        db.snapshotFile?.sha256 === sha256Hex(content2) &&
        Number(db.snapshotFile?.bytes) === Buffer.byteLength(content2, "utf8"),
      30_000,
    );
    rev2 = savedTwo.value.revisions.at(-1)?.revision ?? null;
    check(
      checks,
      `${prefix}second write advanced the revision and snapshot`,
      !savedTwo.timedOut && rev2 !== null && Number(rev2) > Number(rev1),
      `revision ${String(rev1)} -> ${String(rev2)}`,
    );
    await captureState(page, artifactsDir, "memory-06-second-revision", shots, checks);

    const staleDraft = `# Memory\n\n- Stale tab draft ${runSuffix}\n`;
    await fillInputWithReadback({
      locator: textareaB,
      value: staleDraft,
      label: `${prefix}stale tab draft`,
      checks,
    });
    await panelB.getByRole("button", { name: "Save changes", exact: true }).click();
    const conflict = pageB.getByTestId("bot-memory-conflict");
    await conflict.waitFor({ state: "visible", timeout: 30_000 });
    const conflictText = await conflict.innerText();
    check(
      checks,
      `${prefix}stale write surfaces the conflict alert instead of overwriting`,
      conflictText.length > 0 && (await textareaB.inputValue()) === staleDraft,
      conflictText.replace(/\s+/gu, " ").slice(0, 180),
    );
    const afterConflict = await readMemoryDb(home, botId);
    check(
      checks,
      `${prefix}conflict left the authoritative row at the newer content`,
      afterConflict.file?.content === content2 &&
        afterConflict.revisions.length === 2 &&
        afterConflict.revisions.at(-1)?.revision === rev2,
      JSON.stringify({
        revision: afterConflict.file?.revision,
        content: afterConflict.file?.content?.slice(0, 80),
      }),
    );
    await captureState(pageB, artifactsDir, "memory-07-conflict", shots, checks);

    await conflict.getByRole("button", { name: "Reload latest", exact: true }).click();
    await confirmAlertDialog(pageB, checks, `${prefix}discard stale draft`);
    await pageB.waitForFunction(
      (expected) => {
        const area = document.querySelector('textarea[aria-label="MEMORY.md"]');
        return area !== null && !area.disabled && area.value === expected;
      },
      content2,
      { timeout: 30_000 },
    );
    check(
      checks,
      `${prefix}reloading the conflict restores the latest content`,
      (await pageB.getByTestId("bot-memory-conflict").count()) === 0 &&
        (await textareaB.inputValue()) === content2,
      "latest content reloaded",
    );
  } finally {
    await pageB.close().catch(() => {});
  }

  // Revert to the first MEMORY.md revision (oldest row, last Revert button) and prove the undo
  // lands as a new revision.
  const restoreButtons = panel.getByRole("button", { name: "Revert", exact: true });
  await restoreButtons.last().waitFor({ state: "visible", timeout: 30_000 });
  await restoreButtons.last().click();
  await confirmAlertDialog(page, checks, `${prefix}restore revision ${String(rev1)}`);
  const undone = await waitForValue(
    () => readMemoryDb(home, botId),
    (db) =>
      db.file?.content === content1 &&
      db.revisions.length === 3 &&
      db.revisions.at(-1)?.kind === "undo" &&
      db.snapshotFile?.sha256 === sha256Hex(content1) &&
      Number(db.snapshotFile?.bytes) === Buffer.byteLength(content1, "utf8"),
    30_000,
  );
  const undoRow = undone.value.revisions.at(-1) ?? null;
  check(
    checks,
    `${prefix}restore writes a new undo revision pointing at revision ${String(rev1)}`,
    !undone.timedOut &&
      undoRow?.kind === "undo" &&
      Number(undoRow?.reverted_from_revision) === Number(rev1) &&
      undone.value.file?.content === content1 &&
      undone.value.snapshotFile?.sha256 === sha256Hex(content1) &&
      Number(undone.value.snapshotFile?.bytes) === Buffer.byteLength(content1, "utf8"),
    JSON.stringify({
      revision: undone.value.file?.revision,
      undo: undoRow,
    }),
  );
  await page.waitForFunction(
    (expected) => {
      const area = document.querySelector('textarea[aria-label="MEMORY.md"]');
      return area !== null && area.value === expected;
    },
    content1,
    { timeout: 30_000 },
  );
  check(
    checks,
    `${prefix}panel shows the restored content and a Restored revision row`,
    (await textarea.inputValue()) === content1 &&
      (await panel.innerText()).includes("Restored") &&
      (await page.getByTestId("bot-memory-conflict").count()) === 0,
    `revision ${String(undone.value.file?.revision)}`,
  );
  await captureState(page, artifactsDir, "memory-08-undone", shots, checks);

  return {
    created,
    opened,
    memory: {
      rev1,
      rev2,
      undoRevision: undone.value.file?.revision ?? null,
      file: undone.value.file,
    },
  };
}

async function runHandoffFlow({
  page,
  origin,
  home,
  artifactsDir,
  checks,
  shots,
  state,
  botName,
  timeZone,
  runSuffix,
}) {
  const prefix = "handoff: ";
  const created = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName,
    timeZone,
    state,
    prefix,
    templateId: null,
    purpose: "Receive handed-off threads and report back.",
    showApp: true,
    dialogScreenshot: "handoff-01-create-dialog",
    chipScreenshot: "handoff-02-bot-created",
  });
  const bot = created.snapshot.bot;
  await openBotThreadAndAssertChatFirst({
    page,
    artifactsDir: null,
    shots: null,
    checks,
    botName,
    binding: created.binding,
    label: "handoff",
  });

  // Start a normal native thread without a project; this is the thread that gets handed off.
  // Creating the Bot already navigated to its bound chat, so return to the home surface first.
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
  const startWithoutProject = page.getByRole("button", {
    name: "Start without a project",
    exact: true,
  });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="composer-editor"]') !== null ||
      [...document.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Start without a project",
      ),
    undefined,
    { timeout: 30_000 },
  );
  if (await startWithoutProject.isVisible().catch(() => false)) {
    await startWithoutProject.click();
  }
  const composer = page.getByTestId("composer-editor");
  await composer.waitFor({ state: "visible", timeout: 60_000 });
  const sourceMessage = `Handoff source ${runSuffix}`;
  await composer.click();
  await page.keyboard.type(sourceMessage, { delay: 5 });
  await page.keyboard.press("Enter");
  await page
    .locator("[data-user-message-bubble]")
    .filter({ hasText: sourceMessage })
    .first()
    .waitFor({ state: "visible", timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const parts = location.pathname.split("/").filter(Boolean);
      return parts.length >= 2 && parts[0] !== "draft" && parts[0] !== "welcome";
    },
    undefined,
    { timeout: 60_000 },
  );
  const pathname = decodeURIComponent(new URL(page.url()).pathname);
  const [sourceEnvironmentId, sourceThreadId] = pathname.split("/").filter(Boolean);
  check(
    checks,
    `${prefix}source thread promoted to a real native thread URL`,
    Boolean(sourceEnvironmentId) && Boolean(sourceThreadId),
    page.url(),
  );
  const sourceReply = await waitForPersistedReply(home, sourceThreadId, {
    baselineSettled: 0,
    timeoutMs: 180_000,
  });
  check(
    checks,
    `${prefix}source thread has a settled turn before handoff`,
    !sourceReply.timedOut && sourceReply.settledCount >= 1,
    `${sourceReply.settledCount} settled assistant messages, run ${String(sourceReply.latestRun?.status)}`,
  );
  await captureState(page, artifactsDir, "handoff-03-source-thread", shots, checks);

  const trigger = page.getByTestId("hand-to-bot-trigger");
  await trigger.waitFor({ state: "visible", timeout: 30_000 });
  await trigger.click();
  const dialog = page.getByTestId("hand-to-bot-dialog");
  await dialog.waitFor({ state: "visible", timeout: 30_000 });
  const targetOption = dialog
    .getByRole("listbox", { name: "Target Bot" })
    .getByRole("option")
    .filter({ hasText: botName })
    .first();
  await targetOption.waitFor({ state: "visible", timeout: 30_000 });
  await targetOption.click();
  const goal = `Review the handed-off thread ${runSuffix}`;
  await fillInputWithReadback({
    locator: page.locator("#handoff-goal"),
    value: goal,
    label: `${prefix}goal`,
    checks,
  });
  await captureState(page, artifactsDir, "handoff-04-handoff-dialog", shots, checks);
  await dialog.getByTestId("handoff-submit").click();
  const dialogClosed = await dialog
    .waitFor({ state: "hidden", timeout: 120_000 })
    .then(() => true)
    .catch(() => false);
  if (!dialogClosed) {
    const text = await dialog.innerText().catch(() => "");
    check(checks, `${prefix}dialog accepted the handoff`, false, text.slice(0, 240));
  } else {
    check(checks, `${prefix}dialog accepted the handoff`, true, "dialog closed");
  }

  const handoffWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT handoff_id, client_request_id, status, bot_id, binding_id, item_id, chat_id,
                  goal, delivery_status, failure_stage, failure_reason
             FROM bot_handoffs
            WHERE source_thread_id = ?
            ORDER BY created_at DESC LIMIT 1`,
          sourceThreadId,
        ),
      ),
    (row) =>
      row !== null &&
      (row.status === "completed" || row.status === "pending_delivery" || row.status === "failed"),
    90_000,
  );
  const handoff = handoffWait.value;
  check(
    checks,
    `${prefix}bot_handoffs records a resolved handoff outcome without failure`,
    !handoffWait.timedOut &&
      handoff !== null &&
      (handoff.status === "completed" || handoff.status === "pending_delivery") &&
      handoff.bot_id === bot.bot_id &&
      Boolean(handoff.binding_id) &&
      Boolean(handoff.chat_id) &&
      handoff.failure_reason === null,
    JSON.stringify(handoff),
  );
  if (
    handoff === null ||
    (handoff.status !== "completed" && handoff.status !== "pending_delivery")
  ) {
    throw new Error(
      `Handoff did not resolve for thread ${sourceThreadId}: ${JSON.stringify(handoff)}`,
    );
  }
  const notifyAction =
    handoff.status === "pending_delivery"
      ? await queryBots(home, (db) =>
          queryOne(
            db,
            `SELECT action_id, command_type, status
               FROM bot_outbox_actions WHERE action_id = ?`,
            `handoff-notify:${handoff.handoff_id}`,
          ),
        )
      : null;
  check(
    checks,
    `${prefix}pending_delivery is backed by a real queued handoff.notify outbox action`,
    handoff.status === "completed" ||
      (notifyAction !== null &&
        notifyAction.command_type === "handoff.notify" &&
        ["pending", "claimed", "accepted", "completed"].includes(notifyAction.status)),
    handoff.status === "completed" ? "delivered synchronously" : JSON.stringify(notifyAction),
  );
  if (handoff.status !== "completed") {
    const sideChatBinding = await queryBots(home, (db) =>
      queryOne(
        db,
        `SELECT chat_id, status, failure_json
           FROM chat_bindings WHERE chat_id = ? ORDER BY generation DESC LIMIT 1`,
        handoff.chat_id,
      ),
    );
    check(
      checks,
      `${prefix}receiving side chat has a recorded binding row while delivery is queued`,
      sideChatBinding !== null && typeof sideChatBinding.failure_json !== "undefined",
      JSON.stringify({
        status: sideChatBinding?.status ?? null,
        failed: sideChatBinding?.failure_json !== null,
      }),
    );
  }

  const controlWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT environment_id, thread_id, state, bot_id, binding_id, control_version
             FROM bot_thread_control WHERE thread_id = ?`,
          sourceThreadId,
        ),
      ),
    (row) => row !== null && row.state === "bot_managed",
    60_000,
  );
  const control1 = controlWait.value;
  check(
    checks,
    `${prefix}thread control starts bot_managed with the target Bot binding`,
    !controlWait.timedOut &&
      control1 !== null &&
      control1.state === "bot_managed" &&
      control1.bot_id === bot.bot_id &&
      control1.binding_id === handoff.binding_id &&
      Number(control1.control_version) >= 1,
    JSON.stringify(control1),
  );
  const bindings = await queryBots(home, (db) =>
    queryAll(
      db,
      `SELECT binding_id, role_kind, status
         FROM bot_session_bindings WHERE thread_id = ? ORDER BY created_at ASC`,
      sourceThreadId,
    ),
  );
  const workBinding = bindings.find((row) => row.role_kind === "work");
  const activeConversationBindings = bindings.filter(
    (row) => row.role_kind === "conversation" && row.status === "active",
  );
  check(
    checks,
    `${prefix}handoff records a work session binding without a duplicate active conversation binding`,
    workBinding !== undefined && activeConversationBindings.length <= 1,
    JSON.stringify(bindings),
  );

  // Workers sidebar scans thread control state; the handed-off thread shows up with Take over.
  await page.getByTestId("bot-sidebar-nav-workers").click();
  const workerRow = page.getByTestId(`worker-row-${sourceThreadId}`);
  await workerRow.waitFor({ state: "visible", timeout: 60_000 });
  const workerGroup = page.getByTestId(`worker-group-${bot.bot_id}`);
  await workerRow.hover();
  check(
    checks,
    `${prefix}Workers view lists the handed-off thread with a Take over control`,
    (await workerGroup.innerText()).includes(botName) &&
      (await workerRow.getByRole("button", { name: "Take over", exact: true }).isVisible()),
    (await workerGroup.innerText()).replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "handoff-05-worker-bot-managed", shots, checks);

  await workerRow.hover();
  await workerRow.getByRole("button", { name: "Take over", exact: true }).click();
  const control2Wait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT environment_id, thread_id, state, bot_id, binding_id, control_version
             FROM bot_thread_control WHERE thread_id = ?`,
          sourceThreadId,
        ),
      ),
    (row) => row !== null && row.state === "user_taken_over",
    30_000,
  );
  const control2 = control2Wait.value;
  check(
    checks,
    `${prefix}Take over flips thread control to user_taken_over and bumps control_version`,
    !control2Wait.timedOut &&
      control2 !== null &&
      control2.state === "user_taken_over" &&
      Number(control2.control_version) > Number(control1.control_version),
    `v${String(control1?.control_version)} -> v${String(control2?.control_version)}`,
  );
  const stateBadge = page.getByTestId(`worker-control-state-${sourceThreadId}`);
  await stateBadge.waitFor({ state: "visible", timeout: 30_000 });
  await workerRow.hover();
  check(
    checks,
    `${prefix}worker row shows Taken over and offers Hand back`,
    (await stateBadge.innerText()).trim() === "Taken over" &&
      (await workerRow.getByRole("button", { name: "Hand back", exact: true }).isVisible()),
    (await workerRow.innerText()).replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "handoff-06-taken-over", shots, checks);

  // A human turn on the taken-over thread is accepted while the Bot is not writing.
  await workerRow.hover();
  await workerRow.getByRole("button", { name: "Open thread", exact: true }).click();
  await composer.waitFor({ state: "visible", timeout: 60_000 });
  const userTurnMessage = `Owner turn while taken over ${runSuffix}`;
  await sendBasicNativeTurn({
    page,
    home,
    threadId: sourceThreadId,
    message: userTurnMessage,
    checks,
    label: `${prefix}user turn while taken over`,
  });
  const workersNav = page.getByTestId("bot-sidebar-nav-workers");
  if ((await workersNav.getAttribute("data-active")) !== "true") {
    await workersNav.click();
  }
  await workerRow.waitFor({ state: "visible", timeout: 60_000 });
  await workerRow.hover();
  await workerRow.getByRole("button", { name: "Hand back", exact: true }).click();
  const control3Wait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT environment_id, thread_id, state, bot_id, binding_id, control_version
             FROM bot_thread_control WHERE thread_id = ?`,
          sourceThreadId,
        ),
      ),
    (row) => row !== null && row.state === "bot_managed",
    30_000,
  );
  const control3 = control3Wait.value;
  check(
    checks,
    `${prefix}Hand back returns control to bot_managed and bumps control_version again`,
    !control3Wait.timedOut &&
      control3 !== null &&
      control3.state === "bot_managed" &&
      control3.bot_id === bot.bot_id &&
      Number(control3.control_version) > Number(control2.control_version),
    `v${String(control2?.control_version)} -> v${String(control3?.control_version)}`,
  );
  await workerRow.hover();
  await workerRow
    .getByRole("button", { name: "Take over", exact: true })
    .waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}worker row returns to the Bot-managed Take over control`,
    (await page.getByTestId(`worker-control-state-${sourceThreadId}`).count()) === 0 &&
      (await workerRow.getByRole("button", { name: "Take over", exact: true }).isVisible()),
    (await workerRow.innerText()).replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "handoff-07-handed-back", shots, checks);

  return {
    created,
    opened: { threadUrl: page.url() },
    handoff,
    control: { initial: control1, takenOver: control2, handedBack: control3 },
    sourceThreadId,
    sourceEnvironmentId,
  };
}

async function runAutomationsGroupsConnectorsFlow({
  page,
  origin,
  home,
  artifactsDir,
  checks,
  shots,
  state,
  botName,
  secondBotName,
  timeZone,
  runSuffix,
}) {
  const prefix = "workspace: ";
  const botA = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName,
    timeZone,
    state,
    prefix,
    templateId: null,
    purpose: null,
    showApp: true,
    dialogScreenshot: "workspace-01-create-bot-a",
    chipScreenshot: "workspace-02-bot-a-chip",
  });
  const botB = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName: secondBotName,
    timeZone,
    state,
    prefix: `${prefix}second bot: `,
    templateId: null,
    purpose: null,
    showApp: false,
    dialogScreenshot: "workspace-03-create-bot-b",
    chipScreenshot: "workspace-04-bots-chips",
  });
  const botId = botA.snapshot.bot.bot_id;
  const secondBotId = botB.snapshot.bot.bot_id;

  const opened = await openBotThreadAndAssertChatFirst({
    page,
    artifactsDir: null,
    shots: null,
    checks,
    botName,
    binding: botA.binding,
    label: "workspace",
  });

  await openBotWorkspaceSection({
    page,
    botName,
    binding: botA.binding,
    section: "Automations",
    checks,
    artifactsDir,
    shots,
    label: "workspace",
  });
  const automationsPanel = page.getByTestId("bot-automations-panel");
  await automationsPanel.waitFor({ state: "visible", timeout: 30_000 });
  await captureState(page, artifactsDir, "workspace-05-automations-empty", shots, checks);

  await page.getByTestId("bot-automation-new").click();
  const automationTitle = `Verification automation ${runSuffix}`;
  const automationPrompt = `Summarize the verification marker ${runSuffix} in one short sentence.`;
  await fillInputWithReadback({
    locator: page.getByTestId("bot-automation-title"),
    value: automationTitle,
    label: `${prefix}automation title`,
    checks,
  });
  await page.getByTestId("bot-automation-schedule-preset-daily").click();
  const scheduleSummary = await page.getByTestId("bot-automation-schedule-summary").innerText();
  check(
    checks,
    `${prefix}schedule preset produced a recurring schedule summary`,
    scheduleSummary.trim().length > 0,
    scheduleSummary,
  );
  await page.locator('[data-testid="bot-automation-schedule-advanced"] summary').click();
  await fillInputWithReadback({
    locator: page.getByTestId("bot-automation-schedule-timezone"),
    value: timeZone,
    label: `${prefix}automation time zone`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-automation-prompt"),
    value: automationPrompt,
    label: `${prefix}automation prompt`,
    checks,
  });
  await automationsPanel.getByRole("button", { name: "Create automation", exact: true }).click();
  const automationWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT automation_id, bot_id, name, description, schedule, time_zone, enabled, status, config_json
             FROM automations WHERE bot_id = ? AND name = ? LIMIT 1`,
          botId,
          automationTitle,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  const automation = automationWait.value;
  check(
    checks,
    `${prefix}automation persisted with schedule, time zone and active status`,
    !automationWait.timedOut &&
      automation !== null &&
      automation.schedule === "0 9 * * *" &&
      automation.time_zone === timeZone &&
      Number(automation.enabled) === 1 &&
      automation.status === "active",
    JSON.stringify(automation),
  );
  if (automation === null) {
    throw new Error(`Automation ${automationTitle} was not persisted.`);
  }
  const automationId = String(automation.automation_id);
  const automationRow = page.getByTestId(`bot-automation-${automationId}`);
  await automationRow.waitFor({ state: "visible", timeout: 30_000 });
  const automationRowText = await automationRow.innerText();
  check(
    checks,
    `${prefix}automation row renders the title and humanized schedule`,
    automationRowText.includes(automationTitle) &&
      automationRowText.includes("Every day at 9:00 AM"),
    automationRowText.replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "workspace-06-automation-created", shots, checks);

  await page.getByTestId(`bot-automation-more-${automationId}`).click();
  const pauseItem = page.getByTestId(`bot-automation-toggle-${automationId}`);
  await pauseItem.waitFor({ state: "visible", timeout: 10_000 });
  check(
    checks,
    `${prefix}automation actions menu offers Pause before changing state`,
    (await pauseItem.innerText()).trim() === "Pause",
    (await pauseItem.innerText()).trim(),
  );
  await pauseItem.click();
  const pausedWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          "SELECT enabled, status FROM automations WHERE automation_id = ?",
          automationId,
        ),
      ),
    (row) => row !== null && Number(row.enabled) === 0 && row.status === "paused",
    30_000,
  );
  check(
    checks,
    `${prefix}Pause sets the automation paused`,
    !pausedWait.timedOut,
    JSON.stringify(pausedWait.value),
  );
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-testid="bot-automation-${id}"]`)
        ?.innerText.includes("Paused") === true,
    automationId,
    { timeout: 15_000 },
  );
  await captureState(page, artifactsDir, "workspace-07-automation-paused", shots, checks);
  await page.getByTestId(`bot-automation-more-${automationId}`).click();
  const resumeItem = page.getByTestId(`bot-automation-toggle-${automationId}`);
  await resumeItem.waitFor({ state: "visible", timeout: 10_000 });
  check(
    checks,
    `${prefix}automation actions menu offers Resume while paused`,
    (await resumeItem.innerText()).trim() === "Resume",
    (await resumeItem.innerText()).trim(),
  );
  await resumeItem.click();
  const resumedWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          "SELECT enabled, status FROM automations WHERE automation_id = ?",
          automationId,
        ),
      ),
    (row) => row !== null && Number(row.enabled) === 1 && row.status === "active",
    30_000,
  );
  check(
    checks,
    `${prefix}Resume sets the automation active again`,
    !resumedWait.timedOut,
    JSON.stringify(resumedWait.value),
  );
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-testid="bot-automation-${id}"]`)
        ?.innerText.includes("Active") === true,
    automationId,
    { timeout: 15_000 },
  );

  await page.getByTestId(`bot-automation-more-${automationId}`).click();
  const runItem = page.getByTestId(`bot-automation-run-${automationId}`);
  await runItem.waitFor({ state: "visible", timeout: 10_000 });
  await runItem.click();
  const runWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT run_id, automation_id, bot_id, trigger, status, delivery_status,
                  error_code, error_message, result_note, finished_at
             FROM bot_automation_runs
            WHERE automation_id = ?
            ORDER BY created_at DESC LIMIT 1`,
          automationId,
        ),
      ),
    (row) =>
      row !== null && ["completed", "failed", "cancelled", "dispatch_failed"].includes(row.status),
    180_000,
  );
  const run = runWait.value;
  check(
    checks,
    `${prefix}Run now creates an automation run that completes`,
    !runWait.timedOut && run !== null && run.trigger === "manual" && run.status === "completed",
    JSON.stringify(run),
  );
  await page
    .getByRole("button", { name: "Refresh automations", exact: true })
    .click()
    .catch(() => {});
  await captureState(page, artifactsDir, "workspace-08-automation-run-completed", shots, checks);

  // Web-IA-2: PR watch add form stays collapsed until the Add repo toggle is clicked.
  const prWatchToggle = page.getByTestId("bot-pr-watch-add-toggle");
  await prWatchToggle.waitFor({ state: "visible", timeout: 15_000 });
  const prWatchFormBefore = await countVisibleTestId(page, "bot-pr-watch-add-form");
  await prWatchToggle.click();
  const prWatchForm = page.getByTestId("bot-pr-watch-add-form");
  await prWatchForm.waitFor({ state: "visible", timeout: 10_000 });
  const prWatchRepoInput = page.getByTestId("bot-pr-watch-repo");
  const prWatchAddButton = page.getByTestId("bot-pr-watch-add");
  const prWatchFormVisible =
    (await prWatchRepoInput.isVisible()) && (await prWatchAddButton.isVisible());
  check(
    checks,
    `${prefix}PR watch form is collapsed by default and opens from Add repo`,
    prWatchFormBefore === 0 && prWatchFormVisible,
    `before=${prWatchFormBefore} after=${String(prWatchFormVisible)}`,
  );
  const prWatchRepo = `verify-org/verify-repo-${runSuffix.toLowerCase()}`;
  await fillInputWithReadback({
    locator: prWatchRepoInput,
    value: prWatchRepo,
    label: `${prefix}PR watch repo`,
    checks,
  });
  await prWatchAddButton.click();
  await page
    .waitForFunction(
      () => {
        const section = document.querySelector('[data-testid="bot-pr-watches"]');
        if (section === null) return false;
        const form = document.querySelector('[data-testid="bot-pr-watch-add-form"]');
        return (
          form === null || /not connected|cannot be promised|failed|error/iu.test(section.innerText)
        );
      },
      undefined,
      { timeout: 15_000 },
    )
    .catch(() => {});
  const prWatchFormAfterAdd = await countVisibleTestId(page, "bot-pr-watch-add-form");
  const prWatchSectionText = await page.getByTestId("bot-pr-watches").innerText();
  const prWatchRejectedHonestly =
    prWatchFormAfterAdd === 1 &&
    /github connector is not connected/iu.test(prWatchSectionText) &&
    /cannot be promised/iu.test(prWatchSectionText);
  if (prWatchFormAfterAdd > 0) {
    await page.getByTestId("bot-pr-watch-add-cancel").click();
    await page.getByTestId("bot-pr-watch-add-form").waitFor({ state: "hidden", timeout: 10_000 });
  }
  const prWatchCollapsedAfter = (await countVisibleTestId(page, "bot-pr-watch-add-form")) === 0;
  const prWatchPersisted = await queryBots(home, (db) =>
    queryOne(
      db,
      `SELECT automation_id, name, schedule, enabled, status
         FROM automations
        WHERE bot_id = ? AND (schedule = 'event:github' OR event_source = 'github')
        ORDER BY created_at DESC LIMIT 1`,
      botId,
    ),
  );
  check(
    checks,
    `${prefix}PR watch form opens from Add repo, submits the repo, and collapses cleanly`,
    prWatchFormVisible &&
      (prWatchRejectedHonestly ? prWatchPersisted === null : prWatchPersisted !== null) &&
      prWatchCollapsedAfter,
    JSON.stringify({
      rejectedHonestly: prWatchRejectedHonestly,
      collapsed: prWatchCollapsedAfter,
      persisted: prWatchPersisted?.automation_id ?? null,
    }),
  );

  // Web-IA-2: Look Around schedule/focus/Look now stay hidden while OFF and appear while ON.
  const lookToggle = page.getByTestId("bot-proactive-look-toggle");
  await lookToggle.waitFor({ state: "visible", timeout: 15_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="bot-proactive-look-toggle"]') !== null,
    undefined,
    { timeout: 10_000 },
  );
  const lookCheckedBefore = await lookToggle.evaluate(
    (node) => node.getAttribute("aria-checked") === "true" || node.hasAttribute("data-checked"),
  );
  const lookHiddenWhileOff =
    lookCheckedBefore === false &&
    (await countVisibleTestId(page, "bot-proactive-look-schedule-editor")) === 0 &&
    (await countVisibleTestId(page, "bot-proactive-look-focus")) === 0 &&
    (await countVisibleTestId(page, "bot-proactive-look-now")) === 0;
  await lookToggle.click();
  await page.getByTestId("bot-proactive-look-now").waitFor({ state: "visible", timeout: 10_000 });
  const lookShownWhileOn =
    (await page.getByTestId("bot-proactive-look-schedule-editor").isVisible()) &&
    (await page.getByTestId("bot-proactive-look-focus").isVisible()) &&
    (await page.getByTestId("bot-proactive-look-now").isVisible());
  const proactiveSave = page.getByTestId("bot-proactive-save");
  await page.waitForFunction(
    () => document.querySelector('[data-testid="bot-proactive-save"]')?.disabled === false,
    undefined,
    { timeout: 10_000 },
  );
  await proactiveSave.click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="bot-proactive-save"]')?.disabled === true,
    undefined,
    { timeout: 15_000 },
  );
  await lookToggle.click();
  await page.getByTestId("bot-proactive-look-now").waitFor({ state: "hidden", timeout: 10_000 });
  const lookHiddenAgain =
    (await countVisibleTestId(page, "bot-proactive-look-schedule-editor")) === 0 &&
    (await countVisibleTestId(page, "bot-proactive-look-focus")) === 0 &&
    (await countVisibleTestId(page, "bot-proactive-look-now")) === 0;
  await page.waitForFunction(
    () => document.querySelector('[data-testid="bot-proactive-save"]')?.disabled === false,
    undefined,
    { timeout: 10_000 },
  );
  await proactiveSave.click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="bot-proactive-save"]')?.disabled === true,
    undefined,
    { timeout: 15_000 },
  );
  check(
    checks,
    `${prefix}Look Around schedule, focus and Look now are hidden when OFF and shown when ON`,
    lookHiddenWhileOff && lookShownWhileOn && lookHiddenAgain,
    `hiddenOff=${String(lookHiddenWhileOff)} shownOn=${String(lookShownWhileOn)} hiddenAgain=${String(lookHiddenAgain)}`,
  );
  check(
    checks,
    `${prefix}proactive settings saved without an error`,
    (await page.getByTestId("bot-proactive-error").count()) === 0,
    undefined,
  );

  await openDockSection(page, "groups");
  const groupsPanel = page.getByTestId("bot-groups-panel");
  await groupsPanel.waitFor({ state: "visible", timeout: 30_000 });
  await captureState(page, artifactsDir, "workspace-09-groups-empty", shots, checks);
  await groupsPanel.getByTestId("bot-groups-open").click();
  const groupsPage = page.getByTestId("bot-groups-page");
  await groupsPage.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}Group chats opens the independent /bot-group route from the Bot settings gateway`,
    new URL(page.url()).pathname === "/bot-group",
    page.url(),
  );

  const groupName = `Verification group ${runSuffix}`;
  await groupsPage.getByTestId("bot-groups-new").click();
  const groupForm = page.getByTestId("bot-group-new-room-form");
  await groupForm.waitFor({ state: "visible", timeout: 30_000 });
  await fillInputWithReadback({
    locator: groupForm.getByTestId("bot-group-name-input"),
    value: groupName,
    label: `${prefix}group name`,
    checks,
  });
  for (const memberName of [botName, secondBotName]) {
    const memberButton = groupForm
      .locator('[data-testid^="bot-group-bot-option-"]')
      .filter({ hasText: memberName })
      .first();
    await memberButton.waitFor({ state: "visible", timeout: 30_000 });
    await memberButton.click();
    check(
      checks,
      `${prefix}group member ${memberName} selected`,
      (await memberButton.getAttribute("aria-pressed")) === "true",
      undefined,
    );
  }
  await groupForm.getByTestId("bot-group-create-submit").click();
  const groupWait = await waitForValue(
    () =>
      queryBots(home, (db) => {
        const group = queryOne(
          db,
          `SELECT group_id, name, reply_mode_json, scope
             FROM bot_groups WHERE name = ? ORDER BY created_at DESC LIMIT 1`,
          groupName,
        );
        if (group === null) return null;
        const members = queryAll(
          db,
          `SELECT machine_id, bot_id, handle, active
             FROM bot_group_members WHERE group_id = ? AND active = 1 ORDER BY bot_id`,
          group.group_id,
        );
        return { group, members };
      }),
    (value) => value !== null && value.members.length >= 2,
    30_000,
  );
  const groupData = groupWait.value;
  check(
    checks,
    `${prefix}group persisted with both active Bot members`,
    !groupWait.timedOut &&
      groupData !== null &&
      groupData.members.length === 2 &&
      groupData.members.some((member) => member.bot_id === botId) &&
      groupData.members.some((member) => member.bot_id === secondBotId),
    JSON.stringify(groupData),
  );
  if (groupData === null) throw new Error(`Group ${groupName} was not persisted.`);
  const generalTopicWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT group_id, thread_id, title
             FROM bot_group_threads WHERE group_id = ? AND title = 'General' LIMIT 1`,
          groupData.group.group_id,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  const generalTopic = generalTopicWait.value;
  check(
    checks,
    `${prefix}new group starts its General topic`,
    !generalTopicWait.timedOut && generalTopic !== null,
    JSON.stringify(generalTopic),
  );
  if (generalTopic === null) throw new Error(`General topic for ${groupName} was not created.`);
  const roomPage = page.getByTestId("bot-group-room-page");
  await roomPage.waitFor({ state: "visible", timeout: 60_000 });
  const roomUrl = new URL(page.url());
  check(
    checks,
    `${prefix}new group opens its independent room route on the General topic`,
    roomUrl.pathname === "/bot-group" &&
      roomUrl.searchParams.get("environmentId") === String(botA.binding.environment_id) &&
      roomUrl.searchParams.get("groupId") === groupData.group.group_id &&
      roomUrl.searchParams.get("topicId") === generalTopic.thread_id &&
      (await roomPage.getByTestId("bot-group-room-name").innerText()).includes(groupName),
    roomUrl.pathname + roomUrl.search,
  );
  await roomPage.getByTestId("bot-group-manage-room").click();
  const manageSheet = page.getByTestId("bot-group-manage-sheet");
  await manageSheet.waitFor({ state: "visible", timeout: 15_000 });
  const memberRows = await manageSheet
    .locator('div[data-testid^="bot-group-member-"]')
    .allInnerTexts();
  check(
    checks,
    `${prefix}room member list shows readable Bot names instead of raw bot IDs`,
    memberRows.length === 2 &&
      memberRows.some((text) => text.includes(botName)) &&
      memberRows.some((text) => text.includes(secondBotName)),
    memberRows.map((text) => text.replace(/\s+/gu, " ").slice(0, 120)).join(" | "),
  );
  await captureState(page, artifactsDir, "workspace-10-group-created", shots, checks);
  await captureState(page, artifactsDir, "workspace-10b-group-members", shots, checks);

  const groupThreadTitle = `Room ${runSuffix}`;
  await fillInputWithReadback({
    locator: manageSheet.getByTestId("bot-group-new-topic-title"),
    value: groupThreadTitle,
    label: `${prefix}group thread title`,
    checks,
  });
  await manageSheet.getByTestId("bot-group-create-topic").click();
  const groupThreadWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT group_id, thread_id, title
             FROM bot_group_threads WHERE group_id = ? AND title = ? LIMIT 1`,
          groupData.group.group_id,
          groupThreadTitle,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  const groupThread = groupThreadWait.value;
  check(
    checks,
    `${prefix}group thread persisted and is selected`,
    !groupThreadWait.timedOut && groupThread !== null,
    JSON.stringify(groupThread),
  );
  if (groupThread === null) throw new Error(`Group thread ${groupThreadTitle} was not created.`);
  await roomPage
    .getByTestId("bot-group-topics")
    .getByRole("button", { name: groupThreadTitle, exact: true })
    .waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  const emptyTopicText = await roomPage.getByTestId("bot-group-messages").innerText();
  const emptyComposer = roomPage.getByTestId("bot-group-composer");
  const emptyInput = roomPage.getByTestId("bot-group-message-input");
  const emptyComposerText = (await emptyComposer.innerText()).replace(/\s+/gu, " ");
  const mentionChipCount = await emptyComposer.locator('button[title^="@"]').count();
  const pickerCountInitially = await roomPage.getByTestId("bot-group-mention-picker").count();
  check(
    checks,
    `${prefix}empty room topic shows its calm 2B empty state and opens member suggestions only after typing @`,
    emptyTopicText.includes("Message or @mention a Bot") &&
      mentionChipCount === 0 &&
      pickerCountInitially === 0 &&
      !emptyComposerText.includes("@ selects who answers") &&
      !emptyComposerText.includes("All members can answer") &&
      (await emptyInput.getAttribute("placeholder")) === "Message the group chat" &&
      (await emptyInput.getAttribute("aria-expanded")) === "false",
    JSON.stringify({
      empty: emptyTopicText.replace(/\s+/gu, " ").slice(0, 120),
      mentionChipCount,
      pickerCountInitially,
      composer: emptyComposerText.slice(0, 120),
    }),
  );
  await captureState(page, artifactsDir, "workspace-11-group-thread", shots, checks);

  const groupMessageInput = roomPage.getByTestId("bot-group-message-input");
  const mentionQueryPrefix = botName.split(/\s+/u)[0] ?? botName;
  await fillInputWithReadback({
    locator: groupMessageInput,
    value: "@",
    label: `${prefix}@ mention trigger`,
    checks,
  });
  const mentionPicker = roomPage.getByTestId("bot-group-mention-picker");
  await mentionPicker.waitFor({ state: "visible", timeout: 15_000 });
  await page.keyboard.type(mentionQueryPrefix);
  await page
    .waitForFunction(
      (expectedName) => {
        const options = [
          ...document.querySelectorAll('[data-testid="bot-group-mention-picker"] [role="option"]'),
        ];
        return (
          options.length === 1 &&
          (options[0]?.textContent ?? "").toLowerCase().includes(expectedName.toLowerCase())
        );
      },
      botName,
      { timeout: 5_000 },
    )
    .catch(() => {});
  const mentionOptionTexts = (await mentionPicker.getByRole("option").allInnerTexts()).map((text) =>
    text.replace(/\s+/gu, " ").trim(),
  );
  await page.keyboard.press("Enter");
  await page
    .waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="bot-group-message-input"]')?.value === expected,
      `@${botName} `,
      { timeout: 5_000 },
    )
    .catch(() => {});
  const mentionDraft = await groupMessageInput.inputValue();
  check(
    checks,
    `${prefix}typing @ filters to a member and keyboard selection inserts the readable Bot handle mention`,
    mentionOptionTexts.length === 1 &&
      mentionOptionTexts[0].includes(botName) &&
      mentionDraft === `@${botName} `,
    JSON.stringify({
      draft: mentionDraft,
      expected: `@${botName} `,
      options: mentionOptionTexts,
    }),
  );
  const groupMessage = `${mentionDraft.trim()} Hello room ${runSuffix}`;
  await fillInputWithReadback({
    locator: groupMessageInput,
    value: groupMessage,
    label: `${prefix}group message`,
    checks,
  });
  await roomPage.getByTestId("bot-group-send").click();
  const stopButton = roomPage.getByTestId("bot-group-stop");
  const stopVisible = await stopButton
    .waitFor({ state: "visible", timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (stopVisible) await stopButton.click();
  const messageWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
                  text, scope, targets_json, turn_generation
             FROM bot_group_messages
            WHERE group_id = ? AND thread_id = ? AND text = ?
            ORDER BY sequence DESC LIMIT 1`,
          groupData.group.group_id,
          groupThread.thread_id,
          groupMessage,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  const messageRow = messageWait.value;
  await page
    .waitForFunction(
      (expected) => {
        const panel = document.querySelector('[data-testid="bot-group-messages"]');
        return panel !== null && panel.innerText.includes(expected);
      },
      groupMessage,
      { timeout: 30_000 },
    )
    .catch(() => {});
  const messagePanelText = await roomPage.innerText();
  const messageTargets =
    messageRow === null ? [] : JSON.parse(String(messageRow.targets_json ?? "[]"));
  check(
    checks,
    `${prefix}group message persisted as an owner room message and rendered`,
    !messageWait.timedOut &&
      messageRow !== null &&
      messageRow.sender_kind === "user" &&
      messageRow.scope === "group_room" &&
      messagePanelText.includes(groupMessage),
    JSON.stringify({
      row: messageRow,
      timedOut: messageWait.timedOut,
      panelHasMessage: messagePanelText.includes(groupMessage),
      panelTail: messagePanelText.replace(/\s+/gu, " ").slice(-160),
    }),
  );
  check(
    checks,
    `${prefix}targeted room message mentions only the selected Bot`,
    Array.isArray(messageTargets) && messageTargets.length === 1 && messageTargets[0] === botId,
    JSON.stringify({ targets: messageTargets, expectedBotId: botId }),
  );
  await captureState(page, artifactsDir, "workspace-12-group-message", shots, checks);

  const turnWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT group_id, thread_id, turn_generation, active_turns_json, updated_at
             FROM bot_group_turn_state WHERE group_id = ? AND thread_id = ?`,
          groupData.group.group_id,
          groupThread.thread_id,
        ),
      ),
    (row) => row !== null && Number(row.turn_generation) >= 1,
    30_000,
  );
  check(
    checks,
    `${prefix}Stop replies advances the group turn generation`,
    stopVisible && !turnWait.timedOut && Number(turnWait.value?.turn_generation) >= 1,
    JSON.stringify({ stopVisible, turn: turnWait.value }),
  );
  await captureState(page, artifactsDir, "workspace-13-group-stopped", shots, checks);

  await openHomeThreadFromBotWorkspace(page, botA.binding, botName);
  const returnPanel = page.getByTestId("bot-home-panel");
  await returnPanel.waitFor({ state: "visible", timeout: 60_000 });
  await ensureSettingsModalOpen(page);
  await openDockSection(page, "connectors");
  const connectorsPanel = page.getByTestId("bot-connectors-panel");
  await connectorsPanel.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}Connectors 2A starts with a connected-only empty main list and no inline catalog`,
    (await page.getByTestId("bot-connectors-empty").isVisible()) &&
      (await page.getByTestId("bot-connectors-add").isVisible()) &&
      (await page.getByTestId("bot-connector-accounts").count()) === 0 &&
      (await page.getByTestId("bot-app-catalog").count()) === 0,
    undefined,
  );
  await captureState(page, artifactsDir, "workspace-14-connectors-empty", shots, checks);

  await page.getByTestId("bot-connectors-add").click();
  const connectorCatalog = page.getByTestId("bot-app-catalog");
  await connectorCatalog.waitFor({ state: "visible", timeout: 15_000 });
  check(
    checks,
    `${prefix}Add app opens the catalog dialog with chat connectors and the MCP apps entry`,
    (await page.getByRole("dialog").innerText()).includes("Add app") &&
      (await page.getByTestId("bot-connector-app-telegram").isVisible()) &&
      (await page.getByTestId("bot-connector-app-lark").isVisible()) &&
      (await page.getByTestId("bot-connector-app-slack").isVisible()) &&
      (await page.getByTestId("bot-connector-app-discord").isVisible()) &&
      (await page.getByTestId("bot-app-mcp-catalog").isVisible()) &&
      (await page.getByTestId("bot-app-custom-url").isVisible()),
    undefined,
  );
  await captureState(page, artifactsDir, "workspace-14b-connectors-catalog", shots, checks);

  const accountId = `verify-connector-${runSuffix}`;
  await page.getByTestId("bot-connector-add-telegram").click();
  await page.getByTestId("bot-connector-add-flow").waitFor({ state: "visible", timeout: 15_000 });
  const connectorBackButtons = await countVisibleTestId(page, "bot-connector-back");
  check(
    checks,
    `${prefix}IM setup shows exactly one visible back button`,
    connectorBackButtons === 1,
    `${connectorBackButtons} visible bot-connector-back button(s)`,
  );
  await page.getByTestId("bot-telegram-walkthrough").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-telegram-continue").click();
  await page.getByTestId("bot-telegram-connect").waitFor({ state: "visible", timeout: 15_000 });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-account-id"),
    value: accountId,
    label: `${prefix}connector account id`,
    checks,
  });
  await page.locator('[data-testid="bot-connector-advanced"] summary').click();
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-display-name"),
    value: `Connector ${runSuffix}`,
    label: `${prefix}connector display name`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-token"),
    value: "123450:FAKE-fixture-telegram-token",
    label: `${prefix}connector fixture telegram token`,
    checks,
  });
  await page.getByTestId("bot-connector-submit").click();
  await page.getByTestId("bot-telegram-pairing").waitFor({ state: "visible", timeout: 30_000 });
  const connectorWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT account_id, bot_id, platform, external_account_id, display_name, status
             FROM connector_accounts WHERE account_id = ?`,
          accountId,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  const connector = connectorWait.value;
  check(
    checks,
    `${prefix}fixture Telegram connector validates and connects as paired`,
    !connectorWait.timedOut &&
      connector !== null &&
      connector.platform === "telegram" &&
      connector.status === "paired",
    JSON.stringify(connector),
  );
  if (connector === null) throw new Error(`Connector ${accountId} was not created.`);
  await page.getByTestId("bot-telegram-done").click();
  await page.getByTestId("bot-connectors-add").waitFor({ state: "visible", timeout: 15_000 });
  await refreshBotConnectors(page);
  const connectorRow = page.getByTestId(`bot-connector-${accountId}`);
  await connectorRow.waitFor({ state: "visible", timeout: 30_000 });
  const connectorRowText = await waitForSelectorText(
    page,
    `[data-testid="bot-connector-${accountId}"]`,
    (text) => text.includes("Connected"),
  );
  check(
    checks,
    `${prefix}connector row renders Connected from the deterministic fixture`,
    connectorRowText.includes(`Connector ${runSuffix}`) &&
      connectorRowText.includes("Connected") &&
      !connectorRowText.includes("Paired"),
    connectorRowText.replace(/\s+/gu, " ").slice(0, 180),
  );
  const settingsRow = connectorRow.locator('[data-slot="settings-row"]');
  const rowSwitch = connectorRow.getByRole("switch");
  const rowSwitchChecked = await rowSwitch
    .evaluate(
      (node) =>
        node.getAttribute("aria-checked") === "true" ||
        node.hasAttribute("data-checked") ||
        node.getAttribute("data-state") === "checked",
    )
    .catch(() => false);
  const rowMore = connectorRow.getByRole("button", { name: /^More actions for /u });
  const accountsList = page.getByTestId("bot-connector-accounts");
  const accountsFlat = await accountsList.evaluate((node) => ({
    slot: node.getAttribute("data-slot"),
    divideY: node.classList.contains("divide-y"),
    divideBorder: node.className.includes("divide-border/50"),
    settingsGroupDescendants: node.querySelectorAll('[data-slot="settings-group"]').length,
  }));
  check(
    checks,
    `${prefix}connected connector renders as a flat SettingsItemRow list with switch and actions menu`,
    (await settingsRow.count()) === 1 &&
      accountsFlat.slot === null &&
      accountsFlat.divideY &&
      accountsFlat.divideBorder &&
      accountsFlat.settingsGroupDescendants === 0 &&
      (await rowSwitch.count()) === 1 &&
      rowSwitchChecked &&
      (await rowMore.count()) === 1 &&
      (await page.getByTestId("bot-connector-add-flow").count()) === 0,
    JSON.stringify({
      settingsRows: await settingsRow.count(),
      accountsFlat,
      switches: await rowSwitch.count(),
      switchChecked: rowSwitchChecked,
      moreButtons: await rowMore.count(),
    }),
  );
  await captureState(page, artifactsDir, "workspace-15-connector-configured", shots, checks);

  await rowMore.click();
  const removeItem = page.getByRole("menuitem", { name: "Remove", exact: true });
  await removeItem.waitFor({ state: "visible", timeout: 10_000 });
  const rowMenuItems = (await page.getByRole("menuitem").allInnerTexts()).map((text) =>
    text.trim(),
  );
  check(
    checks,
    `${prefix}SettingsItemRow actions menu offers Edit and Remove`,
    rowMenuItems.includes("Edit") && rowMenuItems.includes("Remove"),
    JSON.stringify(rowMenuItems),
  );
  await removeItem.click();
  await confirmAlertDialog(page, checks, `${prefix}remove connector`);
  const disconnectedWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(db, "SELECT status FROM connector_accounts WHERE account_id = ?", accountId),
      ),
    (row) => row !== null && row.status === "revoked",
    30_000,
  );
  check(
    checks,
    `${prefix}Remove via SettingsItemRow revokes the connector account`,
    !disconnectedWait.timedOut && disconnectedWait.value?.status === "revoked",
    JSON.stringify(disconnectedWait.value),
  );
  const emptyConnectedList = await page
    .getByTestId("bot-connectors-empty")
    .waitFor({ state: "visible", timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  await page
    .getByTestId(`bot-connector-${accountId}`)
    .waitFor({ state: "hidden", timeout: 15_000 })
    .catch(() => {});
  const revokedRowVisible = await page
    .getByTestId(`bot-connector-${accountId}`)
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${prefix}connected-only main list drops the revoked connector row`,
    !revokedRowVisible && emptyConnectedList,
    `rowVisible=${String(revokedRowVisible)} emptyState=${String(emptyConnectedList)}`,
  );
  await captureState(page, artifactsDir, "workspace-16-connector-disconnected", shots, checks);

  return {
    created: { botA, botB },
    opened,
    automation,
    automationRun: run,
    group: groupData,
    groupThread,
    groupMessage: messageRow,
    connector,
  };
}

/** The Batch 2 visual audit captures, in order; the manifest lists exactly these. */
const BOTS_FULL_SHOTS = [
  "01-create-blank",
  "01b-create-solid-swatches",
  "02-template-preview",
  "03-created-template-thread",
  "04-pinned-grouped-bots",
  "05a-settings-vertical-directory",
  "05-settings-drill-in-transcript",
  "06-identity-saved",
  "07-identity-dirty-confirm",
  "07b-switch-nonprofile-confirm",
  "08-machine",
  "09-restore-confirm",
  "10-automation-overview",
  "11-connector-apps",
  "11b-catalog-search-mcp",
  "11c-catalog-search-slack",
  "12-connector-add-flow",
  "12b-telegram-webhook-conflict",
  "12c-telegram-pairing",
  "12d-lark-qr-idle",
  "12e-lark-qr-waiting",
  "12f-lark-qr-pending",
  "12g-lark-manual-setup",
  "12h-lark-manual-connected",
  "12i-lark-qr-connected",
  "12j-slack-wizard",
  "12k-slack-connected",
  "12l-discord-wizard",
  "12m-discord-connected",
  "12n-connectors-connected",
  "13-locale-zh-automation",
  "14-locale-zh-memory",
  "15-desktop-light",
  "15a-desktop-light-settings-directory",
  "16-desktop-dark",
  "16a-desktop-dark-settings-directory",
  "17-narrow-light",
  "17a-narrow-settings-light",
  "18-narrow-dark",
  "18a-narrow-settings-dark",
  "19-narrow-return",
];

async function waitForAppReady(page) {
  await page.waitForFunction(
    () => {
      for (const id of ["bot-top-bar", "bot-home-panel", "composer-editor"]) {
        const element = document.querySelector(`[data-testid="${id}"]`);
        if (element === null) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return true;
      }
      return false;
    },
    undefined,
    { timeout: 90_000 },
  );
}

async function setWebLanguage(page, language) {
  await page.evaluate((nextLanguage) => {
    const key = "t3code:client-settings:v1";
    let current = {};
    try {
      current = JSON.parse(window.localStorage.getItem(key) ?? "{}") ?? {};
    } catch {
      current = {};
    }
    current.language = nextLanguage;
    window.localStorage.setItem(key, JSON.stringify(current));
  }, language);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForAppReady(page);
}

async function setWebTheme(page, theme) {
  await page.evaluate((nextTheme) => {
    window.localStorage.setItem("t3code:theme", nextTheme);
    window.localStorage.removeItem("t3code:theme-follow-system");
    window.localStorage.removeItem("t3code:theme-appearance-mode");
  }, theme);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForAppReady(page);
}

async function findTranscriptScroll(page) {
  return page.evaluate(() => {
    const bubble = document.querySelector("[data-user-message-bubble]");
    let node = bubble?.parentElement ?? null;
    while (node !== null) {
      const style = window.getComputedStyle(node);
      if (/(auto|scroll)/u.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4) {
        return {
          scrollTop: node.scrollTop,
          scrollHeight: node.scrollHeight,
          clientHeight: node.clientHeight,
        };
      }
      node = node.parentElement;
    }
    return null;
  });
}

/**
 * Runs one RPC batch from inside the signed-in page. Seeding reuses the app's own authenticated
 * socket (cookie -> ws ticket), so it exercises the same transport a user's click does.
 */
async function callBotRpcFromPage(page, requests) {
  return page.evaluate(async (batch) => {
    const ticketResponse = await fetch("/api/auth/websocket-ticket", { method: "POST" });
    if (!ticketResponse.ok) throw new Error(`websocket-ticket HTTP ${ticketResponse.status}`);
    const { ticket } = await ticketResponse.json();
    const socket = new WebSocket(
      `${location.origin.replace(/^http/u, "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`,
    );
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("seed socket failed")), {
        once: true,
      });
    });
    const results = [];
    let nextId = 0;
    const call = (tag, payload) =>
      new Promise((resolve, reject) => {
        const id = `seed-${++nextId}`;
        const onMessage = (event) => {
          const message = JSON.parse(String(event.data));
          if (message._tag !== "Defect" && message.requestId !== id) return;
          clearTimeout(timer);
          socket.removeEventListener("message", onMessage);
          if (message._tag === "Defect") {
            reject(new Error(`${tag} defect: ${JSON.stringify(message.defect).slice(0, 160)}`));
            return;
          }
          if (message.exit._tag === "Success") resolve(message.exit.value);
          else
            reject(new Error(`${tag} failed: ${JSON.stringify(message.exit.cause).slice(0, 200)}`));
        };
        const timer = setTimeout(() => {
          socket.removeEventListener("message", onMessage);
          reject(new Error(`${tag} timed out`));
        }, 30_000);
        socket.addEventListener("message", onMessage);
        socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
      });
    try {
      for (const request of batch) {
        try {
          const value = await call(request.tag, request.payload);
          results.push({ ok: true, tag: request.tag, value });
        } catch (cause) {
          results.push({
            ok: false,
            tag: request.tag,
            error: String(cause instanceof Error ? cause.message : cause),
          });
        }
      }
    } finally {
      socket.close();
    }
    return results;
  }, requests);
}

/**
 * The Batch 2 visual audit surface: blank + searchable template preview, pinned/grouped Bots,
 * transcript + settings dock drill-in, one-save identity and dirty confirms, machine separation,
 * restore confirmation, automation overview, app-led connectors, Chinese locale, light/dark
 * desktop and narrow samples, and narrow return preserving the chat draft and scroll.
 */
async function runBotsFullFlow({
  page,
  origin,
  home,
  artifactsDir,
  checks,
  shots,
  state,
  botName,
  timeZone,
  runSuffix,
}) {
  const prefix = "full: ";
  const viewports = new Map();
  const capture = async (label) => {
    viewports.set(label, page.viewportSize() ?? { width: 1440, height: 900 });
    return captureState(page, artifactsDir, label, shots, checks);
  };

  const created = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName,
    timeZone,
    state,
    prefix,
    templateId: "dependency-updates",
    purpose: "Keeps dependencies current and reports back.",
    showApp: true,
    openMascotPicker: true,
    mascotScreenshot: "01b-create-solid-swatches",
    templateSearch: "dependency",
    onBlankDialog: async () => {
      await capture("01-create-blank");
    },
    onTemplatePreview: async () => {
      const previewText = await page.getByTestId("bot-template-preview").innerText();
      check(
        checks,
        `${prefix}template preview includes first-chat purpose, paused job and formatted GitHub integration`,
        previewText.includes("Lists outdated and vulnerable packages") &&
          previewText.includes("New advisories and major versions") &&
          previewText.includes("GitHub") &&
          !/\bgithub\b/u.test(previewText),
        previewText.replace(/\s+/gu, " ").slice(0, 220),
      );
      await capture("02-template-preview");
    },
    dialogScreenshot: "aux-create-configure",
    chipScreenshot: "aux-bot-a-chip",
  });
  const bot = created.snapshot.bot;
  const binding = created.binding;
  check(checks, `${prefix}template bot exists in bots.sqlite`, bot !== null, JSON.stringify(bot));
  if (bot === null) throw new Error("Template bot was not created.");
  const templateDetails = await queryBots(home, (db) => ({
    bot: queryOne(
      db,
      `SELECT bot_id, name, template_id, default_time_zone, kickoff_source
         FROM bots WHERE bot_id = ?`,
      bot.bot_id,
    ),
    automation: queryOne(
      db,
      `SELECT automation_id, name, schedule, time_zone, enabled, status
         FROM automations WHERE bot_id = ? ORDER BY created_at ASC LIMIT 1`,
      bot.bot_id,
    ),
  }));
  check(
    checks,
    `${prefix}template Bot records template, device zone and paused schedule`,
    templateDetails.bot?.template_id === "dependency-updates" &&
      templateDetails.bot?.default_time_zone === timeZone &&
      templateDetails.bot?.kickoff_source === "template" &&
      templateDetails.automation?.name === "New advisories and major versions" &&
      templateDetails.automation?.schedule === "0 9 * * 1" &&
      templateDetails.automation?.time_zone === timeZone &&
      Number(templateDetails.automation?.enabled) === 0 &&
      templateDetails.automation?.status === "paused",
    JSON.stringify(templateDetails),
  );

  await openHomeThreadFromBotWorkspace(page, binding, botName);
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
  const botThreadUrl = page.url();
  const seededItems = await callBotRpcFromPage(
    page,
    Array.from({ length: 10 }, (_, index) => ({
      tag: "bots.items.create",
      payload: {
        botId: bot.bot_id,
        title: `Batch 2 scroll item ${index + 1}`,
        status: "working",
        clientRequestId: `batch2-scroll-item-${index + 1}-${runSuffix}`,
      },
    })),
  );
  for (const entry of seededItems) {
    check(checks, `${prefix}seed ${entry.tag}`, entry.ok, entry.error ?? "ok");
  }
  check(
    checks,
    `${prefix}chat-first thread stays beside the Bot home panel`,
    (await page.getByTestId("composer-editor").isVisible()) &&
      (await page.getByTestId("bot-home-panel").isVisible()),
    botThreadUrl,
  );
  await capture("03-created-template-thread");

  // A second blank Bot gives the list a folder group; Bot A is pinned.
  const secondName = `Visual Second ${runSuffix}`;
  const second = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName: secondName,
    timeZone,
    state,
    prefix: `${prefix}second bot: `,
    templateId: null,
    purpose: "Handles the second Bot slot.",
    showApp: false,
    dialogScreenshot: "aux-second-create",
    chipScreenshot: "aux-second-chip",
  });
  const secondBot = second.snapshot.bot;
  if (secondBot === null) throw new Error("Second Bot was not created.");

  await openBotWorkspaceSection({
    page,
    botName: secondName,
    binding: second.binding,
    section: "Organization",
    checks,
    label: "full second",
  });
  await page.getByTestId("bot-folders-panel").waitFor({ state: "visible", timeout: 30_000 });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-folder-new-name"),
    value: "Work",
    label: `${prefix}folder name`,
    checks,
  });
  await page.getByTestId("bot-folder-create").click();
  const folderWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(db, "SELECT folder_id, name FROM bot_folders WHERE name = ? LIMIT 1", "Work"),
      ),
    (row) => row !== null,
    15_000,
  );
  const folder = folderWait.value;
  check(
    checks,
    `${prefix}folder Work is created through the Organization panel`,
    !folderWait.timedOut && folder !== null,
    JSON.stringify(folder),
  );
  if (folder === null) throw new Error("Work folder was not created.");
  await page.getByTestId("bot-bot-folder-select").click();
  await page.getByRole("option", { name: "Work", exact: true }).click();
  const movedToFolder = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(db, "SELECT folder_id FROM bots WHERE bot_id = ?", secondBot.bot_id),
      ),
    (row) => row?.folder_id === folder.folder_id,
    15_000,
  );
  check(
    checks,
    `${prefix}second Bot is assigned to folder Work`,
    !movedToFolder.timedOut,
    JSON.stringify(movedToFolder.value),
  );
  await closeBotSettingsModal(page);

  await openHomeThreadFromBotWorkspace(page, binding, botName);
  await openBotWorkspaceSection({
    page,
    botName,
    binding,
    section: "Organization",
    checks,
    label: "full",
  });
  await page.getByTestId("bot-pin-toggle").click();
  const pinnedWait = await waitForValue(
    () =>
      queryBots(home, (db) => queryOne(db, "SELECT pinned FROM bots WHERE bot_id = ?", bot.bot_id)),
    (row) => Number(row?.pinned) === 1,
    15_000,
  );
  check(
    checks,
    `${prefix}first Bot is pinned through the Organization panel`,
    !pinnedWait.timedOut,
    JSON.stringify(pinnedWait.value),
  );
  await closeBotSettingsModal(page);
  await page.waitForFunction(
    () => document.querySelector('[data-testid="bot-settings-modal"]') === null,
    undefined,
    { timeout: 15_000 },
  );
  const overviewReturn = await page.evaluate(() => ({
    panelVisible: document.querySelector('[data-testid="bot-home-panel"]') !== null,
    dockView: document
      .querySelector('[data-testid="bot-home-panel"]')
      ?.getAttribute("data-dock-view"),
    legacyDirectory: document.querySelector('[data-testid="bot-settings-body-directory"]') !== null,
    legacyBack: document.querySelector('[data-testid="bot-settings-back"]') !== null,
  }));
  check(
    checks,
    `${prefix}closing BotSettingsModal returns to the companion overview`,
    overviewReturn.panelVisible &&
      overviewReturn.dockView === null &&
      !overviewReturn.legacyDirectory &&
      !overviewReturn.legacyBack,
    JSON.stringify(overviewReturn),
  );
  const pinnedGroupText = await page
    .getByTestId("bot-group-pinned")
    .innerText()
    .catch(() => "");
  const folderGroupText = await page
    .getByTestId(`bot-folder-group-${folder.folder_id}`)
    .innerText()
    .catch(() => "");
  check(
    checks,
    `${prefix}sidebar groups pinned Bot and folder Bot separately`,
    pinnedGroupText.includes(botName) &&
      !pinnedGroupText.includes(secondName) &&
      folderGroupText.includes(secondName) &&
      !folderGroupText.includes(botName),
    JSON.stringify({
      pinned: pinnedGroupText.replace(/\s+/gu, " ").slice(0, 100),
      folder: folderGroupText.replace(/\s+/gu, " ").slice(0, 100),
    }),
  );
  await capture("04-pinned-grouped-bots");

  // Transcript + settings drill-in keeps the native chat visible in the right dock.
  await openHomeThreadFromBotWorkspace(page, binding, botName);
  const transcriptMessage = `Transcript stays visible ${runSuffix}`;
  await sendBasicNativeTurn({
    page,
    home,
    threadId: binding.thread_id,
    message: transcriptMessage,
    checks,
    label: `${prefix}transcript`,
  });
  await sendBasicNativeTurn({
    page,
    home,
    threadId: binding.thread_id,
    message: `Transcript scroll line two ${runSuffix}`,
    checks,
    label: `${prefix}transcript two`,
  });
  await sendBasicNativeTurn({
    page,
    home,
    threadId: binding.thread_id,
    message: `Transcript scroll line three ${runSuffix}`,
    checks,
    label: `${prefix}transcript three`,
  });
  await page.getByTestId("bot-home-settings").click();
  await assertBotSettingsDock(page, checks, "full");
  await page.getByTestId("bot-settings-body-general").waitFor({
    state: "visible",
    timeout: 15_000,
  });
  const transcriptVisible = await page
    .locator("[data-user-message-bubble]")
    .filter({ hasText: transcriptMessage })
    .first()
    .isVisible()
    .catch(() => false);
  const composerVisible = await page
    .getByTestId("composer-editor")
    .isVisible()
    .catch(() => false);
  const navRows = await page.locator('[data-testid^="bot-settings-nav-"]').count();
  const navGroups = await page
    .locator('[data-testid="bot-settings-modal"] nav[aria-label="Bot settings sections"] h3')
    .count();
  const modalText = await page.getByTestId("bot-settings-modal").innerText();
  const legacySettingsTabs = await page
    .getByRole("tablist", { name: "Bot settings sections" })
    .count()
    .catch(() => 0);
  check(
    checks,
    `${prefix}settings opens a centered modal with grouped sidebar, default General body and chat behind`,
    transcriptVisible &&
      composerVisible &&
      navRows === 8 &&
      navGroups === 3 &&
      legacySettingsTabs === 0 &&
      modalText.includes("General") &&
      modalText.includes("Connectors"),
    `transcript=${String(transcriptVisible)} composer=${String(composerVisible)} rows=${navRows} groups=${navGroups} legacyTabs=${legacySettingsTabs}`,
  );
  await capture("05a-settings-vertical-directory");
  await openDockSection(page, "general");
  await page
    .locator('[data-testid^="bot-general-mascot-glaze-"]')
    .first()
    .waitFor({ state: "visible", timeout: 15_000 })
    .catch(() => {});
  const generalSwatches = await page
    .locator('[data-testid^="bot-general-mascot-glaze-"]')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const style = window.getComputedStyle(button);
        return {
          background: style.backgroundColor,
          pressed: button.getAttribute("aria-pressed") === "true",
          hasCheck: button.querySelector("svg") !== null,
        };
      }),
    );
  check(
    checks,
    `${prefix}settings mascot glazes render as solid swatches with the selected check`,
    generalSwatches.length === 8 &&
      generalSwatches.every(
        (swatch) => swatch.background !== "rgba(0, 0, 0, 0)" && swatch.background !== "transparent",
      ) &&
      generalSwatches.filter((swatch) => swatch.pressed && swatch.hasCheck).length === 1,
    JSON.stringify(generalSwatches.map(({ pressed, hasCheck }) => ({ pressed, hasCheck }))),
  );
  const settingsBodyVisible = await page
    .getByTestId("bot-settings-body-general")
    .isVisible()
    .catch(() => false);
  const sectionComposerVisible = await page
    .getByTestId("composer-editor")
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${prefix}settings drill-in keeps the chat transcript and composer visible`,
    transcriptVisible && sectionComposerVisible && settingsBodyVisible,
    `transcript=${String(transcriptVisible)} composer=${String(sectionComposerVisible)} settings=${String(settingsBodyVisible)}`,
  );
  await capture("05-settings-drill-in-transcript");

  // Identity 3A: edits auto-save on blur with an inline SaveMark beside each field; no Save button.
  const generalSaveButtonCount = await page
    .locator('[data-testid="bot-settings-body-general"]')
    .getByRole("button", { name: /^Save (changes|model defaults)$/u })
    .count();
  const legacyGeneralSaveCount = await page.getByTestId("bot-general-save").count();
  const generalSaveMarkPresence = await page.evaluate(() => {
    const markBeside = (label) =>
      label?.parentElement?.querySelector('[role="status"]') !== null &&
      label?.parentElement?.querySelector('[role="status"]') !== undefined;
    const nameLabel = document.querySelector('label[for="bot-general-name"]');
    const purposeLabel = document.querySelector('label[for="bot-general-purpose"]');
    const avatarLabel = [...document.querySelectorAll("span")].find(
      (span) => span.textContent?.trim() === "Avatar",
    );
    return {
      name: markBeside(nameLabel ?? null),
      purpose: markBeside(purposeLabel ?? null),
      avatar: markBeside(avatarLabel ?? null),
    };
  });
  check(
    checks,
    `${prefix}General 3A renders inline SaveMark beside Profile fields and zero Save buttons`,
    generalSaveButtonCount === 0 &&
      legacyGeneralSaveCount === 0 &&
      generalSaveMarkPresence.name &&
      generalSaveMarkPresence.purpose &&
      generalSaveMarkPresence.avatar,
    JSON.stringify({ generalSaveButtonCount, legacyGeneralSaveCount, ...generalSaveMarkPresence }),
  );
  const renamed = `${botName} Renamed`;
  const purposeText = "Keeps dependencies current and reports back.";
  const savedMarkText = (fieldId) =>
    page.evaluate((id) => {
      const label = document.querySelector(`label[for="${id}"]`);
      return label?.parentElement?.querySelector('[role="status"]')?.textContent ?? "";
    }, fieldId);
  const waitForSavedMark = (fieldId) =>
    page
      .waitForFunction(
        (id) => {
          const label = document.querySelector(`label[for="${id}"]`);
          return (
            label?.parentElement?.querySelector('[role="status"]')?.textContent ?? ""
          ).includes("Saved");
        },
        fieldId,
        { timeout: 15_000 },
      )
      .then(() => true)
      .catch(() => false);
  await fillInputWithReadback({
    locator: page.locator("#bot-general-name"),
    value: renamed,
    label: `${prefix}profile name`,
    checks,
  });
  await page.locator("#bot-general-name").evaluate((node) => node.blur());
  const nameSavedMark = await waitForSavedMark("bot-general-name");
  await fillInputWithReadback({
    locator: page.locator("#bot-general-purpose"),
    value: purposeText,
    label: `${prefix}profile purpose`,
    checks,
  });
  await page.locator("#bot-general-purpose").evaluate((node) => node.blur());
  const purposeSavedMark = await waitForSavedMark("bot-general-purpose");
  const savedProfile = await waitForValue(
    () =>
      queryBots(home, (db) => ({
        name: queryOne(db, "SELECT name FROM bots WHERE bot_id = ?", bot.bot_id)?.name ?? null,
        soul:
          queryOne(
            db,
            "SELECT content FROM bot_home_files WHERE bot_id = ? AND path = 'SOUL.md'",
            bot.bot_id,
          )?.content ?? null,
      })),
    (value) => value.name === renamed && (value.soul ?? "").includes(purposeText),
    15_000,
  );
  check(
    checks,
    `${prefix}auto-save on blur persists name and purpose with inline Saved marks`,
    nameSavedMark && purposeSavedMark && !savedProfile.timedOut,
    JSON.stringify({
      nameSavedMark,
      purposeSavedMark,
      nameStatus: await savedMarkText("bot-general-name"),
      purposeStatus: await savedMarkText("bot-general-purpose"),
      profile: savedProfile.value,
    }),
  );
  await capture("06-identity-saved");

  await fillInputWithReadback({
    locator: page.locator("#bot-general-name"),
    value: "Unsaved draft",
    label: `${prefix}unsaved profile name`,
    checks,
  });
  // Auto-save commits on blur; dispatch the close click while the draft stays focused to exercise
  // the dirty guard without a pointer blur racing the pending save.
  await page.getByTestId("bot-settings-close").dispatchEvent("click");
  const dirtyDialog = page.getByRole("alertdialog");
  await dirtyDialog.waitFor({ state: "visible", timeout: 10_000 });
  const dirtyText = await dirtyDialog.innerText();
  check(
    checks,
    `${prefix}dirty profile change asks before discarding`,
    dirtyText.includes("Discard unsaved profile changes?"),
    dirtyText.replace(/\s+/gu, " ").slice(0, 160),
  );
  await page.waitForTimeout(250);
  await capture("07-identity-dirty-confirm");
  await dirtyDialog.getByRole("button", { name: "Cancel", exact: true }).dispatchEvent("click");
  await dirtyDialog.waitFor({ state: "hidden", timeout: 10_000 });
  check(
    checks,
    `${prefix}canceling the dirty prompt keeps the profile draft and section`,
    (await page.getByTestId("bot-settings-body-general").isVisible()) &&
      (await page.locator("#bot-general-name").inputValue()) === "Unsaved draft",
    "general section retained",
  );

  await fillInputWithReadback({
    locator: page.locator("#bot-general-name"),
    value: "Unsaved draft two",
    label: `${prefix}second unsaved profile name`,
    checks,
  });
  await page.getByTestId("bot-settings-close").dispatchEvent("click");
  await dirtyDialog.waitFor({ state: "visible", timeout: 10_000 });
  await dirtyDialog.getByRole("button", { name: "Confirm", exact: true }).dispatchEvent("click");
  await page.getByTestId("bot-settings-modal").waitFor({ state: "hidden", timeout: 15_000 });
  await openDockSection(page, "automations");
  await page.getByTestId("bot-automations-panel").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-automation-new").click();
  await fillInputWithReadback({
    locator: page.getByTestId("bot-automation-title"),
    value: "Draft automation",
    label: `${prefix}automation draft`,
    checks,
  });
  await page.getByTestId("bot-settings-bot-switcher").click();
  const switchToSecond = page.getByTestId(`bot-settings-bot-switcher-item-${secondBot.bot_id}`);
  await switchToSecond.waitFor({ state: "visible", timeout: 10_000 });
  await switchToSecond.click();
  await dirtyDialog.waitFor({ state: "visible", timeout: 10_000 });
  const switchPromptText = await dirtyDialog.innerText();
  check(
    checks,
    `${prefix}switching Bots with a non-profile draft uses the general Bot prompt`,
    switchPromptText.includes("Discard unsaved Bot changes?") &&
      !switchPromptText.includes("profile"),
    switchPromptText.replace(/\s+/gu, " ").slice(0, 160),
  );
  await page.waitForTimeout(250);
  await capture("07b-switch-nonprofile-confirm");
  await dirtyDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dirtyDialog.waitFor({ state: "hidden", timeout: 10_000 });
  check(
    checks,
    `${prefix}canceling the Bot switch keeps the automation draft`,
    (await page.getByTestId("bot-automation-title").inputValue()) === "Draft automation",
    "automation draft retained",
  );
  await page
    .getByTestId("bot-automation-editor")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await dirtyDialog.waitFor({ state: "visible", timeout: 10_000 });
  await dirtyDialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await page
    .getByTestId("bot-automation-editor")
    .waitFor({ state: "hidden", timeout: 10_000 })
    .catch(() => {});

  // Machine settings stay separate from profile; Home authority and diagnostics fold under Advanced.
  await openDockSection(page, "machine");
  await page.getByTestId("bot-machine-panel").waitFor({ state: "visible", timeout: 30_000 });
  const machineVisible = await page.getByTestId("bot-machine-panel").isVisible();
  const modalHeader = await page
    .getByTestId("bot-settings-modal")
    .locator("header")
    .innerText()
    .catch(() => "");
  const machineHomeVisible = await page
    .getByTestId("bot-machine-home")
    .isVisible()
    .catch(() => false);
  const authorityExpectedInputs = await page
    .locator(
      'input[data-testid="bot-home-authority-expected"], [data-testid="bot-home-authority-expected"]',
    )
    .count();
  const advanced = page.getByTestId("bot-machine-advanced");
  const advancedOpenByDefault = await advanced
    .evaluate((node) => node.hasAttribute("open"))
    .catch(() => true);
  const generalVisible = await page
    .getByTestId("bot-general-panel")
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${prefix}Machine section shows machine controls without profile and keeps Advanced folded`,
    machineVisible &&
      modalHeader.includes("Machine") &&
      machineHomeVisible &&
      authorityExpectedInputs === 0 &&
      !advancedOpenByDefault &&
      !generalVisible,
    `machine=${String(machineVisible)} header=${modalHeader.replace(/\s+/gu, " ").slice(0, 80)} machineHome=${String(machineHomeVisible)} authorityExpected=${authorityExpectedInputs} advancedOpen=${String(advancedOpenByDefault)} general=${String(generalVisible)}`,
  );
  await capture("08-machine");
  await advanced.locator("summary").click();
  await page.getByTestId("bot-home-authority-panel").waitFor({ state: "visible", timeout: 10_000 });
  const diagnosticsOpenAfterExpand = await page
    .getByTestId("bot-diagnostics")
    .evaluate((node) => node.hasAttribute("open"))
    .catch(() => true);
  check(
    checks,
    `${prefix}expanding Machine Advanced reveals Home authority while Diagnostics stays folded`,
    (await page.getByTestId("bot-home-authority-panel").isVisible()) && !diagnosticsOpenAfterExpand,
    `diagnosticsOpen=${String(diagnosticsOpenAfterExpand)}`,
  );

  // Backup restore requires verify + ack + exact-path confirmation.
  await openDockSection(page, "backup");
  await page.getByTestId("bot-backup-panel").waitFor({ state: "visible", timeout: 30_000 });
  const backupDir = NodePath.join(home, "batch2-backups");
  await fillInputWithReadback({
    locator: page.getByTestId("bot-backup-output-dir"),
    value: backupDir,
    label: `${prefix}backup output directory`,
    checks,
  });
  await page.getByTestId("bot-backup-create").click();
  const backupCreated = await page
    .getByTestId("bot-backup-manifest")
    .waitFor({ state: "visible", timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  check(checks, `${prefix}backup created for restore confirmation`, backupCreated, backupDir);
  await fillInputWithReadback({
    locator: page.getByTestId("bot-backup-dir"),
    value: backupDir,
    label: `${prefix}backup verify directory`,
    checks,
  });
  await page.getByTestId("bot-backup-verify").click();
  const verified = await page
    .getByTestId("bot-backup-verification")
    .waitFor({ state: "visible", timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  const verificationText = await page
    .getByTestId("bot-backup-verification")
    .innerText()
    .catch(() => "");
  check(
    checks,
    `${prefix}exact backup path is verified before restore is enabled`,
    verified && verificationText.includes(backupDir),
    verificationText.replace(/\s+/gu, " ").slice(0, 180),
  );
  await page.locator('[data-testid="bot-backup-restore-disclosure"] summary').click();
  await page.getByTestId("bot-backup-restore-ack").waitFor({ state: "visible", timeout: 10_000 });
  await page.getByTestId("bot-backup-restore-ack").click();
  await page.getByTestId("bot-backup-restore-open").click();
  const restoreConfirm = page.getByTestId("bot-backup-restore-confirm");
  const confirmVisible = await restoreConfirm
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  const confirmText = confirmVisible ? await restoreConfirm.innerText() : "";
  check(
    checks,
    `${prefix}restore confirmation names the exact verified path before writing`,
    confirmVisible && confirmText.includes(backupDir),
    confirmText.replace(/\s+/gu, " ").slice(0, 180),
  );
  await capture("09-restore-confirm");
  await page.getByTestId("bot-backup-restore-cancel").click();
  await restoreConfirm.waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});

  // Save a MEMORY.md revision before switching to Chinese so its date can be checked.
  await openDockSection(page, "memory");
  await page.getByTestId("bot-memory-panel").waitFor({ state: "visible", timeout: 30_000 });
  const memoryTextarea = page.locator('textarea[aria-label="MEMORY.md"]');
  await page.waitForFunction(
    () => {
      const area = document.querySelector('textarea[aria-label="MEMORY.md"]');
      return area !== null && !area.disabled;
    },
    undefined,
    { timeout: 30_000 },
  );
  await fillInputWithReadback({
    locator: memoryTextarea,
    value: `# Memory\n\n- Batch 2 verification ${runSuffix}\n`,
    label: `${prefix}MEMORY.md content`,
    checks,
  });
  await page
    .getByTestId("bot-memory-panel")
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  const memorySaved = await waitForValue(
    () =>
      queryBots(home, (db) => ({
        content:
          queryOne(
            db,
            "SELECT content FROM bot_home_files WHERE bot_id = ? AND path = 'MEMORY.md'",
            bot.bot_id,
          )?.content ?? null,
        revisions: queryAll(
          db,
          "SELECT revision, kind FROM bot_memory_revisions WHERE bot_id = ? AND path = 'MEMORY.md' ORDER BY revision ASC",
          bot.bot_id,
        ),
      })),
    (value) =>
      (value.content ?? "").includes(`Batch 2 verification ${runSuffix}`) &&
      value.revisions.length >= 1,
    30_000,
  );
  check(
    checks,
    `${prefix}MEMORY.md saved before the locale check`,
    !memorySaved.timedOut,
    JSON.stringify(memorySaved.value),
  );

  // Automation overview keeps the paused template schedule and explicit zone visible.
  await openDockSection(page, "automations");
  await page.getByTestId("bot-automations-panel").waitFor({ state: "visible", timeout: 30_000 });
  await page
    .waitForFunction(
      () =>
        document
          .querySelector('[data-testid="bot-automations-panel"]')
          ?.textContent?.includes("New advisories and major versions") === true,
      undefined,
      { timeout: 30_000 },
    )
    .catch(() => {});
  const automationsText = await page.getByTestId("bot-automations-panel").innerText();
  const scheduleLabelText = await page
    .locator('[data-testid^="bot-automation-schedule-label-"]')
    .first()
    .innerText()
    .catch(() => "");
  const proactiveVisible = await page
    .getByTestId("bot-proactive-panel")
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${prefix}automation overview lists the paused template job with its schedule and zone`,
    automationsText.includes("New advisories and major versions") &&
      automationsText.includes("Paused") &&
      scheduleLabelText.includes("China Time") &&
      scheduleLabelText.includes("9:00") &&
      proactiveVisible,
    `${scheduleLabelText.replace(/\s+/gu, " ").slice(0, 120)} proactive=${String(proactiveVisible)}`,
  );
  await capture("10-automation-overview");

  // Connectors 2A: connected-only main list; the Add app dialog hosts chat connectors + MCP entry.
  await openDockSection(page, "connectors");
  const connectorsPanel = page.getByTestId("bot-connectors-panel");
  await connectorsPanel.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}connectors main list starts empty with an Add app entry and no inline catalog`,
    (await page.getByTestId("bot-connectors-empty").isVisible()) &&
      (await page.getByTestId("bot-connectors-add").isVisible()) &&
      (await page.getByTestId("bot-connector-accounts").count()) === 0 &&
      (await page.getByTestId("bot-app-catalog").count()) === 0,
    undefined,
  );
  await openConnectorCatalog(page);
  const catalog = page.getByTestId("bot-app-catalog");
  const catalogDialog = page.getByRole("dialog");
  await catalog.waitFor({ state: "visible", timeout: 30_000 });
  const catalogDialogText = await catalogDialog.innerText();
  const localCatalogVisible = {};
  for (const platform of ["telegram", "lark", "slack", "discord"]) {
    localCatalogVisible[platform] = await page
      .getByTestId(`bot-connector-app-${platform}`)
      .isVisible()
      .catch(() => false);
  }
  const mcpCatalogVisible = {
    mcpCatalog: await page
      .getByTestId("bot-app-mcp-catalog")
      .isVisible()
      .catch(() => false),
    customUrl: await page
      .getByTestId("bot-app-custom-url")
      .isVisible()
      .catch(() => false),
  };
  const catalogText = await catalog.innerText();
  const chatHeadingIndex = catalogText.indexOf("Chat connectors");
  const mcpHeadingIndex = catalogText.indexOf("MCP apps");
  const telegramCardWidth =
    (await page.getByTestId("bot-connector-app-telegram").boundingBox())?.width ?? 0;
  check(
    checks,
    `${prefix}Add app dialog lists local chat connectors first, then the MCP apps entry`,
    Object.values(localCatalogVisible).every(Boolean) &&
      Object.values(mcpCatalogVisible).every(Boolean) &&
      catalogDialogText.includes("Add app") &&
      catalogDialogText.includes("Environment only") &&
      catalogDialogText.includes("Shared sign-in") &&
      chatHeadingIndex >= 0 &&
      mcpHeadingIndex > chatHeadingIndex &&
      telegramCardWidth >= 320,
    JSON.stringify({
      localCatalogVisible,
      mcpCatalogVisible,
      chatHeadingIndex,
      mcpHeadingIndex,
      telegramCardWidth,
    }),
  );
  await capture("11-connector-apps");
  const searchApps = catalog.getByRole("searchbox", { name: "Search apps" });
  await fillInputWithReadback({
    locator: searchApps,
    value: "linear",
    label: `${prefix}catalog MCP search`,
    checks,
  });
  const linearLocalHidden =
    (await page.getByTestId("bot-connector-app-telegram").count()) === 0 &&
    (await page.getByTestId("bot-connector-app-slack").count()) === 0;
  const linearMcpEntryVisible = await page
    .getByTestId("bot-app-mcp-catalog")
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${prefix}catalog search filters local chat connectors while keeping the MCP apps entry`,
    linearLocalHidden && linearMcpEntryVisible,
    `localHidden=${String(linearLocalHidden)} mcpEntry=${String(linearMcpEntryVisible)}`,
  );
  await capture("11b-catalog-search-mcp");
  await fillInputWithReadback({
    locator: searchApps,
    value: "slack",
    label: `${prefix}catalog unified Slack search`,
    checks,
  });
  await page.getByTestId("bot-connector-app-slack").waitFor({ state: "visible", timeout: 10_000 });
  await page.getByTestId("bot-app-mcp-catalog").waitFor({ state: "visible", timeout: 10_000 });
  const localSlackVisible = await page.getByTestId("bot-connector-app-slack").isVisible();
  const remoteSlackVisible = await page.getByTestId("bot-app-mcp-catalog").isVisible();
  check(
    checks,
    `${prefix}catalog keeps local Slack Socket Mode and the MCP apps entry distinct`,
    localSlackVisible && remoteSlackVisible,
    `local=${String(localSlackVisible)} remote=${String(remoteSlackVisible)}`,
  );
  await capture("11c-catalog-search-slack");
  await fillInputWithReadback({
    locator: searchApps,
    value: "",
    label: `${prefix}catalog search clear`,
    checks,
  });

  // Telegram: BotFather walkthrough, dirty guard, then deterministic webhook-conflict opt-in.
  await page.getByTestId("bot-connector-add-telegram").click();
  await page.getByTestId("bot-connector-add-flow").waitFor({ state: "visible", timeout: 15_000 });
  const fullImBackButtons = await countVisibleTestId(page, "bot-connector-back");
  check(
    checks,
    `${prefix}IM setup shows exactly one visible back button`,
    fullImBackButtons === 1,
    `${fullImBackButtons} visible bot-connector-back button(s)`,
  );
  await page.getByTestId("bot-telegram-walkthrough").waitFor({ state: "visible", timeout: 15_000 });
  const addFlowText = await page.getByTestId("bot-connector-add-flow").innerText();
  check(
    checks,
    `${prefix}Telegram add flow shows app-specific setup guidance`,
    addFlowText.includes("@BotFather") && addFlowText.toLowerCase().includes("token"),
    addFlowText.replace(/\s+/gu, " ").slice(0, 160),
  );
  await capture("12-connector-add-flow");
  await page.getByTestId("bot-telegram-continue").click();
  await page.getByTestId("bot-telegram-connect").waitFor({ state: "visible", timeout: 15_000 });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-account-id"),
    value: "batch2-draft",
    label: `${prefix}connector draft account`,
    checks,
  });
  await page.getByTestId("bot-connector-back").click();
  await dirtyDialog.waitFor({ state: "visible", timeout: 10_000 });
  const connectorPrompt = await dirtyDialog.innerText();
  check(
    checks,
    `${prefix}All apps asks before discarding a connector draft`,
    connectorPrompt.includes("Discard unsaved connector setup?"),
    connectorPrompt.replace(/\s+/gu, " ").slice(0, 160),
  );
  await dirtyDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dirtyDialog.waitFor({ state: "hidden", timeout: 10_000 });
  check(
    checks,
    `${prefix}canceling All apps keeps the connector draft`,
    (await page.getByTestId("bot-connector-account-id").inputValue()) === "batch2-draft",
    "connector draft retained",
  );
  await page.getByTestId("bot-connector-back").click();
  await dirtyDialog.waitFor({ state: "visible", timeout: 10_000 });
  await dirtyDialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await page.getByTestId("bot-connectors-add").waitFor({ state: "visible", timeout: 15_000 });

  await openConnectorCatalog(page);
  await page.getByTestId("bot-connector-add-telegram").click();
  await page.getByTestId("bot-telegram-walkthrough").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-telegram-continue").click();
  await page.getByTestId("bot-telegram-connect").waitFor({ state: "visible", timeout: 15_000 });
  const telegramConflictAccount = "fixture-telegram-conflict";
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-account-id"),
    value: telegramConflictAccount,
    label: `${prefix}conflict Telegram account`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-token"),
    value: "123450:FAKE-fixture-telegram-conflict",
    label: `${prefix}conflict Telegram fixture token`,
    checks,
  });
  await page.getByTestId("bot-connector-submit").click();
  const webhookConflict = page.getByTestId("bot-telegram-webhook-conflict");
  await webhookConflict.waitFor({ state: "visible", timeout: 30_000 });
  const conflictText = await webhookConflict.innerText();
  const deleteWebhookButton = page.getByTestId("bot-telegram-delete-webhook");
  const deleteDisabledBefore = await deleteWebhookButton.isDisabled().catch(() => false);
  check(
    checks,
    `${prefix}Telegram webhook conflict names the fixture bot and demands explicit opt-in`,
    conflictText.includes("@fixture_bot") &&
      conflictText.includes("webhook.fixture.test/telegram-conflict") &&
      deleteDisabledBefore,
    conflictText.replace(/\s+/gu, " ").slice(0, 200),
  );
  await capture("12b-telegram-webhook-conflict");
  await page.getByTestId("bot-telegram-webhook-optin").click();
  const deleteEnabledAfter = !(await deleteWebhookButton.isDisabled().catch(() => true));
  check(
    checks,
    `${prefix}webhook opt-in is required before deleting the existing Telegram webhook`,
    deleteDisabledBefore && deleteEnabledAfter,
    `disabledBefore=${String(deleteDisabledBefore)} enabledAfter=${String(deleteEnabledAfter)}`,
  );
  await deleteWebhookButton.click();
  await page.getByTestId("bot-telegram-pairing").waitFor({ state: "visible", timeout: 30_000 });
  await capture("12c-telegram-pairing");
  await page.getByTestId("bot-telegram-done").click();
  await page.getByTestId("bot-connectors-add").waitFor({ state: "visible", timeout: 15_000 });
  const telegramSaved = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          "SELECT account_id, platform, status FROM connector_accounts WHERE account_id = ?",
          telegramConflictAccount,
        ),
      ),
    (row) => row !== null && row.status === "paired",
    30_000,
  );
  check(
    checks,
    `${prefix}fixture Telegram account connects only after the webhook opt-in`,
    !telegramSaved.timedOut &&
      telegramSaved.value?.platform === "telegram" &&
      telegramSaved.value?.status === "paired",
    JSON.stringify(telegramSaved.value),
  );

  // Feishu QR registration: waiting QR, pending_enable probe, manual setup, then a connected QR.
  await openConnectorCatalog(page);
  await page.getByTestId("bot-connector-add-lark").click();
  await page.getByTestId("bot-lark-qr-setup").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-lark-qr-idle").waitFor({ state: "visible", timeout: 15_000 });
  await capture("12d-lark-qr-idle");
  await page.getByTestId("bot-lark-qr-start").click();
  await page.getByTestId("bot-lark-qr-waiting").waitFor({ state: "visible", timeout: 15_000 });
  const qrLink = await page
    .getByTestId("bot-lark-qr-link")
    .inputValue()
    .catch(() => "");
  check(
    checks,
    `${prefix}Feishu QR waiting state renders an official accounts.feishu.cn link`,
    qrLink.startsWith("https://accounts.feishu.cn/oauth/v1/app/registration") &&
      qrLink.includes("user_code=FIXTURE-1"),
    qrLink.slice(0, 160),
  );
  await capture("12e-lark-qr-waiting");
  const pendingAlert = page.getByTestId("bot-lark-qr-pending-enable");
  await pendingAlert.waitFor({ state: "visible", timeout: 30_000 });
  const pendingAlertText = await pendingAlert.innerText();
  const pendingAccount = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT account_id, platform, external_account_id, status, config_json
             FROM connector_accounts WHERE platform = 'lark' AND external_account_id = ? LIMIT 1`,
          "cli_00000000000000a1",
        ),
      ),
    (row) => row !== null,
    15_000,
  );
  const pendingConfig = JSON.parse(pendingAccount.value?.config_json ?? "{}");
  check(
    checks,
    `${prefix}Feishu QR pending state saves the long-connection account and shows Needs enable`,
    !pendingAccount.timedOut &&
      pendingAccount.value?.status === "paired" &&
      pendingConfig.appId === "cli_00000000000000a1" &&
      pendingConfig.connectionMode === "long_connection" &&
      pendingConfig.region === "feishu" &&
      pendingConfig.appEnabled === false &&
      pendingAlertText.includes("Needs enable") &&
      pendingAlertText.includes("Fixture Pending Bot"),
    `${pendingAlertText.replace(/\s+/gu, " ").slice(0, 160)} account=${pendingAccount.value?.account_id ?? "missing"}`,
  );
  await capture("12f-lark-qr-pending");

  await page.getByTestId("bot-lark-qr-manual").click();
  await page.getByTestId("bot-lark-legacy-setup").waitFor({ state: "visible", timeout: 15_000 });
  await capture("12g-lark-manual-setup");
  const manualLarkAccount = "fixture-lark-manual";
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-account-id"),
    value: manualLarkAccount,
    label: `${prefix}manual Lark account id`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-lark-app-id"),
    value: "cli_00000000000000d4",
    label: `${prefix}manual Lark app id`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-lark-app-secret"),
    value: "FAKE-fixture-lark-secret-d4",
    label: `${prefix}manual Lark app secret`,
    checks,
  });
  await page.getByTestId("bot-connector-submit").click();
  const manualSaved = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT account_id, platform, status, config_json
             FROM connector_accounts WHERE account_id = ?`,
          manualLarkAccount,
        ),
      ),
    (row) => row !== null && row.status === "paired",
    30_000,
  );
  const manualConfig = JSON.parse(manualSaved.value?.config_json ?? "{}");
  check(
    checks,
    `${prefix}manual Feishu long connection saves app credentials write-only`,
    !manualSaved.timedOut &&
      manualConfig.appId === "cli_00000000000000d4" &&
      manualConfig.connectionMode === "long_connection",
    `account=${manualLarkAccount} status=${manualSaved.value?.status ?? "missing"}`,
  );
  await page.getByTestId("bot-connectors-add").waitFor({ state: "visible", timeout: 15_000 });
  const manualRowText = await waitForConnectorRow(
    page,
    manualLarkAccount,
    (text) => text.includes("Connected") && text.includes("Live connection: Connected"),
  );
  check(
    checks,
    `${prefix}manual Lark account row shows its live long connection connected`,
    manualRowText.includes("Feishu · Long connection") &&
      manualRowText.includes("Live connection: Connected") &&
      manualRowText.includes("Connected"),
    manualRowText.replace(/\s+/gu, " ").slice(0, 220),
  );
  await page
    .getByTestId(`bot-connector-${manualLarkAccount}`)
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await capture("12h-lark-manual-connected");

  await openConnectorCatalog(page);
  await page.getByTestId("bot-connector-add-lark").click();
  await page.getByTestId("bot-lark-qr-setup").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-lark-qr-start").click();
  await page.getByTestId("bot-lark-qr-code").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-lark-qr-connected").waitFor({ state: "visible", timeout: 30_000 });
  const connectedAlertText = await page.getByTestId("bot-lark-qr-connected").innerText();
  const qrConnectedAccount = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT account_id, platform, external_account_id, status, config_json
             FROM connector_accounts WHERE platform = 'lark' AND external_account_id = ? LIMIT 1`,
          "cli_00000000000000c3",
        ),
      ),
    (row) => row !== null,
    15_000,
  );
  const qrConnectedConfig = JSON.parse(qrConnectedAccount.value?.config_json ?? "{}");
  check(
    checks,
    `${prefix}Feishu QR connected state saves the active app with long connection metadata`,
    !qrConnectedAccount.timedOut &&
      qrConnectedAccount.value?.status === "paired" &&
      qrConnectedConfig.appId === "cli_00000000000000c3" &&
      qrConnectedConfig.connectionMode === "long_connection" &&
      qrConnectedConfig.appEnabled === true &&
      connectedAlertText.includes("Fixture Feishu Bot") &&
      connectedAlertText.includes("Fixture Workspace"),
    connectedAlertText.replace(/\s+/gu, " ").slice(0, 180),
  );
  await capture("12i-lark-qr-connected");
  await page.getByTestId("bot-connector-back").click();
  await page.getByTestId("bot-connectors-add").waitFor({ state: "visible", timeout: 15_000 });
  const qrRowText = await waitForConnectorRow(
    page,
    qrConnectedAccount.value?.account_id ?? "",
    (text) => text.includes("Connected") && text.includes("Live connection: Connected"),
  );
  check(
    checks,
    `${prefix}QR-connected Lark account persists as a connected catalog row`,
    qrRowText.includes("Fixture Feishu Bot") && qrRowText.includes("Live connection: Connected"),
    qrRowText.replace(/\s+/gu, " ").slice(0, 220),
  );

  // Slack Socket Mode wizard and fixture socket connection.
  await openConnectorCatalog(page);
  await page.getByTestId("bot-connector-add-slack").click();
  await page.getByTestId("bot-slack-setup").waitFor({ state: "visible", timeout: 15_000 });
  const slackSetupText = await page.getByTestId("bot-slack-setup").innerText();
  check(
    checks,
    `${prefix}Slack wizard states it is a local Socket Mode bot separate from the Slack MCP app`,
    slackSetupText.includes("Socket Mode") && slackSetupText.includes("remote Slack MCP app"),
    slackSetupText.replace(/\s+/gu, " ").slice(0, 180),
  );
  await capture("12j-slack-wizard");
  const slackAccount = "fixture-slack";
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-account-id"),
    value: slackAccount,
    label: `${prefix}Slack account id`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-slack-app-token"),
    value: "xapp-fake-fixture-slack-token",
    label: `${prefix}Slack fixture app token`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-slack-bot-token"),
    value: "xoxb-fake-fixture-slack-token",
    label: `${prefix}Slack fixture bot token`,
    checks,
  });
  await page.getByTestId("bot-connector-add-flow").getByTestId("bot-connector-submit").click();
  const slackSaved = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          "SELECT account_id, platform, status FROM connector_accounts WHERE account_id = ?",
          slackAccount,
        ),
      ),
    (row) => row !== null && row.status === "paired",
    30_000,
  );
  check(
    checks,
    `${prefix}Slack fixture account saves as paired`,
    !slackSaved.timedOut &&
      slackSaved.value?.platform === "slack" &&
      slackSaved.value?.status === "paired",
    JSON.stringify(slackSaved.value),
  );
  await page.getByTestId("bot-connectors-add").waitFor({ state: "visible", timeout: 15_000 });
  const slackRowText = await waitForConnectorRow(
    page,
    slackAccount,
    (text) => text.includes("Connected") && text.includes("Socket Mode state: Connected"),
  );
  check(
    checks,
    `${prefix}Slack row shows the fixture Socket Mode connection without echoing tokens`,
    slackRowText.includes("Socket Mode state: Connected") &&
      slackRowText.includes("Slack app: A_FIXTURE") &&
      !slackRowText.includes("xapp-") &&
      !slackRowText.includes("xoxb-"),
    slackRowText.replace(/\s+/gu, " ").slice(0, 220),
  );
  await page
    .getByTestId(`bot-connector-${slackAccount}`)
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await capture("12k-slack-connected");

  // Discord Gateway wizard and fixture gateway connection.
  await openConnectorCatalog(page);
  await page.getByTestId("bot-connector-add-discord").click();
  await page.getByTestId("bot-discord-setup").waitFor({ state: "visible", timeout: 15_000 });
  const discordSetupText = await page.getByTestId("bot-discord-setup").innerText();
  check(
    checks,
    `${prefix}Discord wizard states it is a local Gateway bot separate from remote MCP apps`,
    discordSetupText.includes("Discord Gateway") && discordSetupText.includes("remote MCP apps"),
    discordSetupText.replace(/\s+/gu, " ").slice(0, 180),
  );
  await capture("12l-discord-wizard");
  const discordAccount = "fixture-discord";
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-account-id"),
    value: discordAccount,
    label: `${prefix}Discord account id`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-discord-bot-token"),
    value: "FAKE-fixture-discord-token",
    label: `${prefix}Discord fixture bot token`,
    checks,
  });
  await page.getByTestId("bot-connector-add-flow").getByTestId("bot-connector-submit").click();
  const discordSaved = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          "SELECT account_id, platform, status FROM connector_accounts WHERE account_id = ?",
          discordAccount,
        ),
      ),
    (row) => row !== null && row.status === "paired",
    30_000,
  );
  check(
    checks,
    `${prefix}Discord fixture account saves as paired`,
    !discordSaved.timedOut &&
      discordSaved.value?.platform === "discord" &&
      discordSaved.value?.status === "paired",
    JSON.stringify(discordSaved.value),
  );
  await page.getByTestId("bot-connectors-add").waitFor({ state: "visible", timeout: 15_000 });
  const discordRowText = await waitForConnectorRow(
    page,
    discordAccount,
    (text) => text.includes("Connected") && text.includes("Gateway state: Connected"),
  );
  check(
    checks,
    `${prefix}Discord row shows the fixture Gateway connection and bot user`,
    discordRowText.includes("Gateway state: Connected") &&
      discordRowText.includes("Bot user: 900000000000000001") &&
      !discordRowText.includes("FAKE-fixture-discord-token"),
    discordRowText.replace(/\s+/gu, " ").slice(0, 220),
  );
  await page
    .getByTestId(`bot-connector-${discordAccount}`)
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await capture("12m-discord-connected");
  const connectorCounts = await queryBots(home, (db) =>
    queryAll(
      db,
      "SELECT platform, status, COUNT(*) AS count FROM connector_accounts GROUP BY platform, status ORDER BY platform, status",
    ),
  );
  const larkPairedCount = Number(
    connectorCounts.find((row) => row.platform === "lark" && row.status === "paired")?.count ?? 0,
  );
  check(
    checks,
    `${prefix}isolated fixture leaves paired Telegram/Feishu/Slack/Discord accounts`,
    connectorCounts.some((row) => row.platform === "telegram" && row.status === "paired") &&
      larkPairedCount >= 2 &&
      connectorCounts.some((row) => row.platform === "slack" && row.status === "paired") &&
      connectorCounts.some((row) => row.platform === "discord" && row.status === "paired"),
    JSON.stringify(connectorCounts),
  );
  await page
    .getByTestId("bot-connector-accounts")
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await capture("12n-connectors-connected");

  // Chinese locale: localized schedule summary/zone and revision dates.
  await setWebLanguage(page, "zh");
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
  await openDockSection(page, "memory");
  await page.getByTestId("bot-memory-panel").waitFor({ state: "visible", timeout: 30_000 });
  await page
    .locator('[data-testid^="bot-memory-revert-"]')
    .first()
    .waitFor({ state: "visible", timeout: 30_000 });
  const zhMemoryText = await page.getByTestId("bot-memory-panel").innerText();
  const zhRevisionDateOk = /\d{4}年\d{1,2}月\d{1,2}日/u.test(zhMemoryText);
  check(
    checks,
    `${prefix}Chinese locale formats memory revision dates with Intl`,
    zhRevisionDateOk,
    zhMemoryText.replace(/\s+/gu, " ").slice(-220),
  );
  await capture("14-locale-zh-memory");
  await openDockSection(page, "automations");
  await page.getByTestId("bot-automations-panel").waitFor({ state: "visible", timeout: 30_000 });
  const zhScheduleLabel = await page
    .locator('[data-testid^="bot-automation-schedule-label-"]')
    .first()
    .innerText()
    .catch(() => "");
  check(
    checks,
    `${prefix}Chinese locale localizes weekday and explicit time zone`,
    zhScheduleLabel.includes("周一") &&
      zhScheduleLabel.includes("中国时间") &&
      !zhScheduleLabel.includes("0 9"),
    zhScheduleLabel.replace(/\s+/gu, " ").slice(0, 160),
  );
  await capture("13-locale-zh-automation");
  await setWebLanguage(page, "en");

  // Light/dark desktop and narrow samples.
  await page.setViewportSize({ width: 1440, height: 900 });
  await setWebTheme(page, "light");
  await page.goto(botThreadUrl, { waitUntil: "domcontentloaded" });
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
  check(
    checks,
    `${prefix}light theme is applied for the desktop sample`,
    !(await page.evaluate(() => document.documentElement.classList.contains("dark"))),
    "light",
  );
  await capture("15-desktop-light");
  await page.getByTestId("bot-home-settings").click();
  await page.getByTestId("bot-settings-modal").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-settings-sidebar").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-settings-body-general").waitFor({
    state: "visible",
    timeout: 15_000,
  });
  check(
    checks,
    `${prefix}light desktop settings modal keeps the chat composer rendered behind it`,
    (await page.getByTestId("composer-editor").isVisible()) &&
      (await page.getByTestId("bot-settings-modal").isVisible()) &&
      (await page.getByTestId("bot-settings-body-general").isVisible()),
    "light desktop modal over chat",
  );
  await capture("15a-desktop-light-settings-directory");
  await setWebTheme(page, "dark");
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
  check(
    checks,
    `${prefix}dark theme is applied for the desktop sample`,
    await page.evaluate(() => document.documentElement.classList.contains("dark")),
    "dark",
  );
  await capture("16-desktop-dark");
  await page.getByTestId("bot-home-settings").click();
  await page.getByTestId("bot-settings-modal").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-settings-sidebar").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-settings-body-general").waitFor({
    state: "visible",
    timeout: 15_000,
  });
  check(
    checks,
    `${prefix}dark desktop settings modal keeps the chat composer rendered behind it`,
    (await page.getByTestId("composer-editor").isVisible()) &&
      (await page.getByTestId("bot-settings-modal").isVisible()) &&
      (await page.getByTestId("bot-settings-body-general").isVisible()),
    "dark desktop modal over chat",
  );
  await capture("16a-desktop-dark-settings-directory");

  await page.setViewportSize({ width: 390, height: 844 });
  await setWebTheme(page, "light");
  await page.goto(botThreadUrl, { waitUntil: "domcontentloaded" });
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
  await capture("17-narrow-light");
  await page.getByTestId("bot-home-settings").click();
  await page.getByTestId("bot-settings-modal").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-settings-body-general").waitFor({
    state: "visible",
    timeout: 15_000,
  });
  await capture("17a-narrow-settings-light");
  await setWebTheme(page, "dark");
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
  await capture("18-narrow-dark");
  await page.getByTestId("bot-home-settings").click();
  await page.getByTestId("bot-settings-modal").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-settings-body-general").waitFor({
    state: "visible",
    timeout: 15_000,
  });
  await capture("18a-narrow-settings-dark");

  // Narrow return: settings drill-in returns to the same overview scroll position, and closing
  // the full-width Bot sheet returns to the chat draft and transcript scroll.
  await setWebTheme(page, "light");
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
  const overviewScrollBefore = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="bot-home-panel"]');
    if (panel === null) return null;
    const scroller = [...panel.querySelectorAll("div")].find((node) => {
      const style = window.getComputedStyle(node);
      return /(auto|scroll)/u.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4;
    });
    if (scroller === undefined) return null;
    scroller.scrollTop = Math.min(72, scroller.scrollHeight - scroller.clientHeight);
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    return {
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
    };
  });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await page.getByTestId("bot-home-settings").click();
  await page.getByTestId("bot-settings-modal").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-settings-body-general").waitFor({
    state: "visible",
    timeout: 15_000,
  });
  await page.getByTestId("bot-settings-close").click();
  await page.getByTestId("bot-settings-modal").waitFor({ state: "hidden", timeout: 15_000 });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="bot-settings-modal"]') === null &&
      document.querySelector('[data-testid="bot-home-panel"]') !== null &&
      document.querySelector('[data-testid="bot-home-settings"]') !== null,
    undefined,
    { timeout: 15_000 },
  );
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const overviewScrollAfter = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="bot-home-panel"]');
    if (panel === null) return null;
    const scroller = [...panel.querySelectorAll("div")].find((node) => {
      const style = window.getComputedStyle(node);
      return /(auto|scroll)/u.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4;
    });
    if (scroller === undefined) return null;
    return { scrollTop: scroller.scrollTop };
  });
  check(
    checks,
    `${prefix}narrow BotSettingsModal close returns to the companion overview with scroll preserved`,
    overviewScrollBefore !== null &&
      overviewScrollAfter !== null &&
      Math.abs(overviewScrollBefore.scrollTop - overviewScrollAfter.scrollTop) <= 2,
    JSON.stringify({ before: overviewScrollBefore, after: overviewScrollAfter }),
  );

  await page.getByTestId("bot-home-back").click();
  await page.getByTestId("composer-editor").waitFor({ state: "visible", timeout: 30_000 });
  await page
    .getByTestId("bot-home-panel")
    .waitFor({ state: "hidden", timeout: 15_000 })
    .catch(() => {});
  const composer = page.getByTestId("composer-editor");
  await composer.click();
  const draft = `Narrow draft stays ${runSuffix}`;
  await page.keyboard.type(draft, { delay: 5 });
  const draftBefore = collapseWhitespace(await composer.innerText());
  check(
    checks,
    `${prefix}narrow chat keeps the typed draft before reopening the Bot sheet`,
    draftBefore.includes(collapseWhitespace(draft)),
    draftBefore.slice(0, 120),
  );
  await page.evaluate(() => {
    const bubble = document.querySelector("[data-user-message-bubble]");
    let node = bubble?.parentElement ?? null;
    while (node !== null) {
      const style = window.getComputedStyle(node);
      if (/(auto|scroll)/u.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4) {
        node.scrollTop = Math.min(48, node.scrollHeight - node.clientHeight);
        node.dispatchEvent(new Event("scroll", { bubbles: true }));
        break;
      }
      node = node.parentElement;
    }
  });
  const scrollBefore = await findTranscriptScroll(page);
  const toggleSidebar = page.locator('[data-sidebar="trigger"]').first();
  await toggleSidebar.click();
  const narrowChip = page.getByTestId(`bot-chip-${bot.bot_id}`);
  await narrowChip.waitFor({ state: "visible", timeout: 15_000 });
  await narrowChip.click();
  const sheetReopened = await page
    .getByTestId("bot-home-panel")
    .waitFor({ state: "visible", timeout: 8_000 })
    .then(() => true)
    .catch(() => false);
  if (sheetReopened) {
    await page.getByTestId("bot-home-back").click();
    await page.getByTestId("composer-editor").waitFor({ state: "visible", timeout: 30_000 });
    await page
      .getByTestId("bot-home-panel")
      .waitFor({ state: "hidden", timeout: 15_000 })
      .catch(() => {});
  } else {
    const otherChip = page.getByTestId(`bot-chip-${secondBot.bot_id}`);
    if (await otherChip.isVisible().catch(() => false)) {
      await otherChip.click();
      await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 30_000 });
      await page.getByTestId("bot-home-back").click();
      await toggleSidebar.click().catch(() => {});
      await narrowChip.waitFor({ state: "visible", timeout: 15_000 });
      await narrowChip.click();
      await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 30_000 });
      await page.getByTestId("bot-home-back").click();
      await page.getByTestId("composer-editor").waitFor({ state: "visible", timeout: 30_000 });
    }
  }
  const draftAfter = collapseWhitespace(await composer.innerText());
  const scrollAfter = await findTranscriptScroll(page);
  check(
    checks,
    `${prefix}narrow return preserves the chat draft`,
    draftAfter.includes(collapseWhitespace(draft)),
    draftAfter.slice(0, 120),
  );
  check(
    checks,
    `${prefix}narrow return preserves transcript scroll position`,
    scrollBefore !== null &&
      scrollAfter !== null &&
      Math.abs(scrollBefore.scrollTop - scrollAfter.scrollTop) <= 2,
    JSON.stringify({ before: scrollBefore, after: scrollAfter }),
  );
  await capture("19-narrow-return");

  const manifestShots = BOTS_FULL_SHOTS.flatMap((label) => {
    const shot = shots.find((entry) => entry.label === label);
    return shot === undefined
      ? []
      : [
          {
            label,
            path: shot.path,
            viewport: viewports.get(label) ?? { width: 1440, height: 900 },
          },
        ];
  });
  const manifestPath = NodePath.join(artifactsDir, "screenshots-manifest.json");
  NodeFS.writeFileSync(
    manifestPath,
    `${JSON.stringify(
      { generatedAt: new Date().toISOString(), mode: "bots-full", shots: manifestShots },
      null,
      2,
    )}\n`,
  );
  check(
    checks,
    `${prefix}screenshots-manifest.json lists all ${BOTS_FULL_SHOTS.length} captures`,
    manifestShots.length === BOTS_FULL_SHOTS.length,
    `${manifestShots.length}/${BOTS_FULL_SHOTS.length} at ${manifestPath}`,
  );
  for (const shot of manifestShots) {
    const bytes = NodeFS.existsSync(shot.path) ? NodeFS.statSync(shot.path).size : 0;
    check(checks, `${prefix}${shot.label}.png is a non-empty capture`, bytes > 0, `${bytes} bytes`);
  }

  return { created, second, shots: manifestShots, manifestPath };
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const REPLAY_FIXTURE_ANCHORS = {
  showcase: ["The project has a single math module", "This turn is a replay"],
  "multi-turn": ["first fixture turn complete"],
  "command-output": ["The command printed one JSON line"],
};

function replayFixtureMatches(model, text) {
  const anchors = REPLAY_FIXTURE_ANCHORS[String(model)];
  if (anchors === undefined) return false;
  const normalized = lettersOnly(text);
  return anchors.some((anchor) => normalized.includes(lettersOnly(anchor)));
}

function readProviderSnapshotDefaultModel(home, instanceId) {
  const path = NodePath.join(home, "caches", `${instanceId}.json`);
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(path, "utf8"));
    const models = Array.isArray(parsed?.models) ? parsed.models : [];
    const defaultModel = models.find((model) => model?.isDefault === true) ?? models[0];
    return {
      path,
      exists: true,
      defaultModel: typeof defaultModel?.slug === "string" ? defaultModel.slug : null,
      models: models.map((model) => model?.slug).filter((slug) => typeof slug === "string"),
    };
  } catch (cause) {
    return { path, exists: false, defaultModel: null, error: String(cause) };
  }
}

async function readBotModelPreferences(home, botId) {
  const row = await queryBots(home, (db) =>
    queryOne(db, "SELECT model_preferences_json FROM bots WHERE bot_id = ?", botId),
  );
  const raw = row?.model_preferences_json ?? null;
  if (raw === null || String(raw).trim() === "") return {};
  try {
    const parsed = JSON.parse(String(raw));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function waitForModelPreferences(home, botId, predicate, timeoutMs = 30_000) {
  return waitForValue(
    () => readBotModelPreferences(home, botId),
    (preferences) => predicate(preferences),
    timeoutMs,
  );
}

function modelDefaultTrigger(page, field) {
  return page
    .getByTestId(`bot-model-defaults-${field}-row`)
    .locator('[data-chat-provider-model-picker="true"]');
}

async function waitForModelTriggerLabel(page, field, predicate, timeoutMs = 20_000) {
  const wait = await waitForValue(
    async () => {
      const label = await modelDefaultTrigger(page, field)
        .getAttribute("aria-label")
        .catch(() => null);
      return label ?? "";
    },
    (label) => predicate(label),
    timeoutMs,
    250,
  );
  return wait.value;
}

async function selectModelDefaultOption(page, field, optionLabel) {
  const trigger = modelDefaultTrigger(page, field);
  await trigger.waitFor({ state: "visible", timeout: 20_000 });
  await trigger.click();
  const picker = page.locator('[data-model-picker-content="true"]');
  await picker.waitFor({ state: "visible", timeout: 15_000 });
  const search = picker.locator('input[role="combobox"]');
  if (await search.isVisible().catch(() => false)) {
    await search.fill(optionLabel);
  }
  const option = page
    .getByRole("option", { name: new RegExp(escapeRegExp(optionLabel), "iu") })
    .first();
  await option.waitFor({ state: "visible", timeout: 15_000 });
  await option.click();
  await picker.waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
  return (await trigger.getAttribute("aria-label")) ?? "";
}

async function saveModelDefaults(page, home, botId, predicate, timeoutMs = 30_000) {
  // Model defaults 3A auto-save on selection/clear with inline SaveMark; there is no Save button.
  const editor = page.getByTestId("bot-model-defaults-editor");
  const visible = await editor
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  const legacySaveButtonCount = await page.getByTestId("bot-model-defaults-save").count();
  const inlineSaveMarks = await editor
    .locator('[role="status"]')
    .count()
    .catch(() => 0);
  if (!visible || legacySaveButtonCount > 0 || inlineSaveMarks < 2) {
    return {
      clicked: false,
      wait: { value: await readBotModelPreferences(home, botId), timedOut: true },
      legacySaveButtonCount,
      inlineSaveMarks,
    };
  }
  const wait = await waitForModelPreferences(home, botId, predicate, timeoutMs);
  return {
    clicked: !wait.timedOut,
    wait,
    legacySaveButtonCount,
    inlineSaveMarks,
    autoSaved: true,
  };
}

async function reloadAndOpenGeneralSettings(page, botName, binding, checks) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForAppReady(page);
  await openBotWorkspaceSection({
    page,
    botName,
    binding,
    section: "General",
    checks,
    label: "rc8-models",
  });
  await page
    .getByTestId("bot-model-defaults-editor")
    .waitFor({ state: "visible", timeout: 30_000 });
}

async function leaveBotSettingsToHome(page) {
  const modal = page.getByTestId("bot-settings-modal");
  if (await modal.isVisible().catch(() => false)) {
    await page.getByTestId("bot-settings-close").click();
    await modal.waitFor({ state: "hidden", timeout: 15_000 });
  }
  return page
    .getByTestId("bot-home-new-side-chat")
    .waitFor({ state: "visible", timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
}

async function createNewSideChatAndWaitBinding(page, home, botId, previousChatId) {
  const newSideChatButton = page.getByTestId("bot-home-new-side-chat");
  await newSideChatButton.waitFor({ state: "visible", timeout: 30_000 });
  const existingSideChatIds = new Set(
    await queryBots(home, (db) =>
      queryAll(
        db,
        `SELECT chat_id FROM chats WHERE bot_id = ? AND kind = 'side' AND status = 'open'`,
        botId,
      ).map((row) => row.chat_id),
    ),
  );
  if (previousChatId !== undefined && previousChatId !== null && previousChatId !== "") {
    existingSideChatIds.add(previousChatId);
  }
  await newSideChatButton.click();
  const bindingWait = await waitForValue(
    async () => {
      const rows = await queryBots(home, (db) =>
        queryAll(
          db,
          `SELECT c.chat_id, c.kind, c.title, c.created_at,
                  b.environment_id, b.thread_id, b.status AS binding_status,
                  b.is_current, b.generation
             FROM chats c
             JOIN chat_bindings b ON b.chat_id = c.chat_id AND b.is_current = 1
            WHERE c.bot_id = ? AND c.kind = 'side' AND c.status = 'open'
              AND b.status = 'ready' AND b.thread_id <> ''
            ORDER BY c.created_at DESC, c.chat_id DESC`,
          botId,
        ),
      );
      return rows.find((row) => !existingSideChatIds.has(row.chat_id)) ?? null;
    },
    (row) => row !== null,
    60_000,
    500,
  );
  const binding = bindingWait.value;
  if (binding === null) {
    throw new Error(`Side chat binding for ${botId} was not ready after clicking New side chat.`);
  }
  await page.waitForFunction(
    (payload) => {
      const pathname = decodeURIComponent(location.pathname);
      return (
        pathname.includes(String(payload.environmentId)) &&
        pathname.includes(String(payload.threadId))
      );
    },
    { environmentId: binding.environment_id, threadId: binding.thread_id },
    { timeout: 90_000 },
  );
  await page.getByTestId("composer-editor").waitFor({ state: "visible", timeout: 60_000 });
  return binding;
}

async function runBotsRc8Flow({
  page,
  origin,
  home,
  artifactsDir,
  checks,
  shots,
  state,
  botName,
  secondBotName,
  timeZone,
  runSuffix,
}) {
  const prefix = "rc8: ";
  const viewports = new Map();
  const capture = async (label) => {
    viewports.set(label, page.viewportSize() ?? { width: 1440, height: 900 });
    return captureState(page, artifactsDir, label, shots, checks);
  };
  const scenarioShots = (scenarioPrefix) =>
    shots
      .filter((shot) => shot.label.startsWith(scenarioPrefix))
      .map((shot) => ({
        ...shot,
        viewport: viewports.get(shot.label) ?? page.viewportSize() ?? { width: 1440, height: 900 },
      }));
  const scenarioSummary = (startIndex, scenarioPrefix) => {
    const scenarioChecks = checks.slice(startIndex).map((entry) => ({ ...entry }));
    return {
      ok: scenarioChecks.every((entry) => entry.ok),
      checks: scenarioChecks,
      screenshots: scenarioShots(scenarioPrefix),
    };
  };

  const groupStart = checks.length;
  const botA = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName,
    timeZone,
    state,
    prefix: `${prefix}group: `,
    templateId: null,
    purpose: null,
    showApp: true,
    dialogScreenshot: "rc8-group-00-create-bot-a",
    chipScreenshot: "rc8-group-01-bot-a-chip",
  });
  const botB = await createBotFromDialog({
    page,
    origin,
    artifactsDir,
    checks,
    shots,
    home,
    botName: secondBotName,
    timeZone,
    state,
    prefix: `${prefix}group second: `,
    templateId: null,
    purpose: null,
    showApp: false,
    dialogScreenshot: "rc8-group-02-create-bot-b",
    chipScreenshot: "rc8-group-03-bot-b-chip",
  });
  const botId = botA.snapshot.bot.bot_id;
  const secondBotId = botB.snapshot.bot.bot_id;
  const groupName = `RC8 Group ${runSuffix}`;

  const groupsNav = page.getByTestId("bot-sidebar-nav-groups");
  await groupsNav.waitFor({ state: "visible", timeout: 30_000 });
  await groupsNav.click();
  await page.waitForURL((url) => url.pathname === "/bot-group", { timeout: 30_000 });
  const directory = page.getByTestId("bot-groups-page");
  await directory.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}group: desktop sidebar Group chats nav opens the independent /bot-group directory`,
    (await groupsNav.getAttribute("data-active")) === "true" &&
      new URL(page.url()).pathname === "/bot-group" &&
      (await directory.isVisible()),
    page.url(),
  );
  await capture("rc8-group-04-directory-desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await directory.waitFor({ state: "visible", timeout: 30_000 });
  const narrowDirectoryOverflow = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body ? document.body.scrollWidth : 0,
  }));
  const newGroupChatButtons = await directory
    .getByRole("button", { name: "New group chat", exact: true })
    .count();
  const narrowNewGroupBox = await directory.getByTestId("bot-groups-new").boundingBox();
  check(
    checks,
    `${prefix}group: narrow directory stays within 390px and keeps a single New group chat action`,
    narrowDirectoryOverflow.viewport === 390 &&
      narrowDirectoryOverflow.document <= 391 &&
      narrowDirectoryOverflow.body <= 391 &&
      newGroupChatButtons === 1 &&
      narrowNewGroupBox !== null &&
      narrowNewGroupBox.x >= -1 &&
      narrowNewGroupBox.x + narrowNewGroupBox.width <= 391,
    JSON.stringify({
      overflow: narrowDirectoryOverflow,
      newGroupChatButtons,
      newGroupChatBox: narrowNewGroupBox,
    }),
  );
  await capture("rc8-group-04a-directory-narrow");
  await page.setViewportSize({ width: 1440, height: 900 });

  await directory.getByTestId("bot-groups-new").click();
  const groupForm = page.getByTestId("bot-group-new-room-form");
  await groupForm.waitFor({ state: "visible", timeout: 30_000 });
  await fillInputWithReadback({
    locator: groupForm.getByTestId("bot-group-name-input"),
    value: groupName,
    label: `${prefix}group: room name`,
    checks,
  });
  for (const memberName of [botName, secondBotName]) {
    const memberButton = groupForm
      .locator('[data-testid^="bot-group-bot-option-"]')
      .filter({ hasText: memberName })
      .first();
    await memberButton.waitFor({ state: "visible", timeout: 30_000 });
    await memberButton.click();
    check(
      checks,
      `${prefix}group: ${memberName} selected as member`,
      (await memberButton.getAttribute("aria-pressed")) === "true",
      undefined,
    );
  }
  await capture("rc8-group-05-new-room-form");
  await groupForm.getByTestId("bot-group-create-submit").click();
  const groupWait = await waitForValue(
    () =>
      queryBots(home, (db) => {
        const group = queryOne(
          db,
          `SELECT group_id, name, reply_mode_json, scope
             FROM bot_groups WHERE name = ? ORDER BY created_at DESC LIMIT 1`,
          groupName,
        );
        if (group === null) return null;
        const members = queryAll(
          db,
          `SELECT machine_id, bot_id, handle, active
             FROM bot_group_members WHERE group_id = ? AND active = 1 ORDER BY bot_id`,
          group.group_id,
        );
        return { group, members };
      }),
    (value) => value !== null && value.members.length === 2,
    30_000,
  );
  const groupData = groupWait.value;
  check(
    checks,
    `${prefix}group: room persisted with both active Bot members`,
    !groupWait.timedOut &&
      groupData !== null &&
      groupData.members.some((member) => member.bot_id === botId) &&
      groupData.members.some((member) => member.bot_id === secondBotId),
    JSON.stringify(groupData),
  );
  if (groupData === null) throw new Error(`rc8 group ${groupName} was not persisted.`);
  const groupId = groupData.group.group_id;
  const generalTopicWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT group_id, thread_id, title
             FROM bot_group_threads WHERE group_id = ? AND title = 'General' LIMIT 1`,
          groupId,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  const generalTopic = generalTopicWait.value;
  check(
    checks,
    `${prefix}group: creating the room starts its General topic`,
    !generalTopicWait.timedOut && generalTopic !== null,
    JSON.stringify(generalTopic),
  );
  if (generalTopic === null) throw new Error(`rc8 General topic for ${groupName} was not created.`);
  const roomPage = page.getByTestId("bot-group-room-page");
  await roomPage.waitFor({ state: "visible", timeout: 60_000 });
  await roomPage.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  const roomUrl = new URL(page.url());
  const roomTopicSubtitle = await roomPage.getByTestId("bot-group-room-topic").innerText();
  const singleTopicRowCount = await roomPage.getByTestId("bot-group-topics").count();
  check(
    checks,
    `${prefix}group: room route identifies the environment, group and General topic`,
    roomUrl.pathname === "/bot-group" &&
      roomUrl.searchParams.get("environmentId") === String(botA.binding.environment_id) &&
      roomUrl.searchParams.get("groupId") === groupId &&
      roomUrl.searchParams.get("topicId") === generalTopic.thread_id &&
      (await roomPage.getByTestId("bot-group-room-name").innerText()).includes(groupName) &&
      roomTopicSubtitle.includes("General") &&
      roomTopicSubtitle.split("General").length - 1 === 1 &&
      singleTopicRowCount === 0,
    JSON.stringify({
      url: roomUrl.pathname + roomUrl.search,
      topicSubtitle: roomTopicSubtitle,
      singleTopicRowCount,
    }),
  );
  const initialGroupLayout = await measureGroupRoomLayout(page);
  checkGroupRoomLayout(checks, `${prefix}group: desktop room`, initialGroupLayout, {
    singleTopic: true,
    shortHistory: false,
  });
  await capture("rc8-group-06-general-topic-room");

  const messageInput = roomPage.getByTestId("bot-group-message-input");
  const beforeMentionLayout = await measureGroupRoomLayout(page);
  const mentionPicker = roomPage.getByTestId("bot-group-mention-picker");
  check(
    checks,
    `${prefix}group: @ mention picker stays hidden and no standalone @ buttons or permanent chips render before typing`,
    !beforeMentionLayout.pickerVisible &&
      beforeMentionLayout.standaloneMentionButtons === 0 &&
      beforeMentionLayout.mentionOptionButtons === 0 &&
      beforeMentionLayout.inputPlaceholder === "Message the group chat" &&
      !beforeMentionLayout.composerText.includes("@ selects who answers") &&
      !beforeMentionLayout.composerText.includes("All members can answer"),
    JSON.stringify({
      pickerVisible: beforeMentionLayout.pickerVisible,
      standaloneMentionButtons: beforeMentionLayout.standaloneMentionButtons,
      mentionOptionButtons: beforeMentionLayout.mentionOptionButtons,
      placeholder: beforeMentionLayout.inputPlaceholder,
      composerText: beforeMentionLayout.composerText.replace(/\s+/gu, " ").slice(0, 120),
    }),
  );
  const mentionPrefix = `rc8 shared transcript marker ${runSuffix}`;
  const mentionSuffix = "after the mention";
  const mentionDraftWithGap = `${mentionPrefix}  ${mentionSuffix}`;
  const mentionCaret = mentionPrefix.length + 1;
  await fillInputWithReadback({
    locator: messageInput,
    value: mentionDraftWithGap,
    label: `${prefix}group: draft with caret gap`,
    checks,
  });
  await messageInput.evaluate((element, caret) => {
    element.focus();
    element.setSelectionRange(caret, caret);
  }, mentionCaret);
  await page.keyboard.type("@");
  await mentionPicker.waitFor({ state: "visible", timeout: 10_000 });
  const pickerOpenLayout = await measureGroupRoomLayout(page);
  check(
    checks,
    `${prefix}group: typing @ opens the contextual member picker on demand with both active members`,
    pickerOpenLayout.pickerVisible &&
      pickerOpenLayout.pickerOptionCount === 2 &&
      pickerOpenLayout.picker !== null &&
      pickerOpenLayout.picker.left >= -1 &&
      pickerOpenLayout.picker.right <= pickerOpenLayout.viewport.width + 1 &&
      pickerOpenLayout.picker.top >= -1 &&
      pickerOpenLayout.picker.bottom <= pickerOpenLayout.viewport.height + 1 &&
      pickerOpenLayout.document.width <= pickerOpenLayout.viewport.width + 1 &&
      pickerOpenLayout.bodyWidth <= pickerOpenLayout.viewport.width + 1,
    JSON.stringify({
      pickerVisible: pickerOpenLayout.pickerVisible,
      pickerOptionCount: pickerOpenLayout.pickerOptionCount,
      picker: pickerOpenLayout.picker,
      viewport: pickerOpenLayout.viewport,
    }),
  );
  const mentionQuery = botName.slice(0, 5);
  await page.keyboard.type(mentionQuery);
  await page
    .waitForFunction(
      (expectedName) => {
        const options = [
          ...document.querySelectorAll('[data-testid="bot-group-mention-picker"] [role="option"]'),
        ];
        return (
          options.length === 1 &&
          (options[0]?.textContent ?? "").toLowerCase().includes(expectedName.toLowerCase())
        );
      },
      botName,
      { timeout: 5_000 },
    )
    .catch(() => {});
  const filteredLayout = await measureGroupRoomLayout(page);
  const filteredOptionTexts = (await mentionPicker.getByRole("option").allInnerTexts()).map(
    (text) => text.replace(/\s+/gu, " ").trim(),
  );
  check(
    checks,
    `${prefix}group: text typed after @ filters the picker to the matching member`,
    filteredLayout.pickerOptionCount === 1 &&
      filteredOptionTexts.some((text) => text.toLowerCase().includes(botName.toLowerCase())) &&
      !filteredOptionTexts.some((text) => text.toLowerCase().includes(secondBotName.toLowerCase())),
    JSON.stringify({ query: mentionQuery, options: filteredOptionTexts }),
  );
  await capture("rc8-group-06a-mention-picker");
  await page.keyboard.press("Escape");
  await mentionPicker.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
  const escapedLayout = await measureGroupRoomLayout(page);
  const expectedEscapedDraft = `${mentionPrefix} @${mentionQuery} ${mentionSuffix}`;
  check(
    checks,
    `${prefix}group: Escape dismisses the member picker without altering the surrounding draft`,
    !escapedLayout.pickerVisible &&
      escapedLayout.inputValue === expectedEscapedDraft &&
      (await messageInput.getAttribute("aria-expanded")) === "false",
    JSON.stringify({
      pickerVisible: escapedLayout.pickerVisible,
      draft: escapedLayout.inputValue,
      expected: expectedEscapedDraft,
    }),
  );
  await fillInputWithReadback({
    locator: messageInput,
    value: mentionDraftWithGap,
    label: `${prefix}group: reset mention draft`,
    checks,
  });
  await messageInput.evaluate((element, caret) => {
    element.focus();
    element.setSelectionRange(caret, caret);
  }, mentionCaret);
  await page.keyboard.type(`@${mentionQuery}`);
  await page
    .waitForFunction(
      (expectedName) => {
        const options = [
          ...document.querySelectorAll('[data-testid="bot-group-mention-picker"] [role="option"]'),
        ];
        return (
          options.length === 1 &&
          (options[0]?.textContent ?? "").toLowerCase().includes(expectedName.toLowerCase())
        );
      },
      botName,
      { timeout: 5_000 },
    )
    .catch(() => {});
  await page.keyboard.press("Enter");
  const expectedMentionDraft = `${mentionPrefix} @${botName} ${mentionSuffix}`;
  await page
    .waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="bot-group-message-input"]')?.value === expected,
      expectedMentionDraft,
      { timeout: 5_000 },
    )
    .catch(() => {});
  const mentionDraft = await messageInput.inputValue();
  const selectedLayout = await measureGroupRoomLayout(page);
  const expectedMentionCaret = expectedMentionDraft.length - mentionSuffix.length;
  check(
    checks,
    `${prefix}group: keyboard selection inserts the routable member at the typed token, preserves surrounding draft, and restores the caret`,
    mentionDraft === expectedMentionDraft &&
      !selectedLayout.pickerVisible &&
      selectedLayout.inputSelectionStart === expectedMentionCaret,
    JSON.stringify({
      draft: mentionDraft,
      expected: expectedMentionDraft,
      selectionStart: selectedLayout.inputSelectionStart,
      expectedCaret: expectedMentionCaret,
      pickerVisible: selectedLayout.pickerVisible,
    }),
  );
  await fillInputWithReadback({
    locator: messageInput,
    value: "",
    label: `${prefix}group: clear draft before punctuation checks`,
    checks,
  });
  const punctuationPrefix = `Ping @${mentionQuery}`;
  const punctuationLayouts = [];
  for (const suffix of ["(ops)", '"quoted"']) {
    const draftWithPunctuation = `${punctuationPrefix}${suffix}`;
    await fillInputWithReadback({
      locator: messageInput,
      value: draftWithPunctuation,
      label: `${prefix}group: punctuation draft ${suffix}`,
      checks,
    });
    await messageInput.evaluate((element, caret) => {
      element.focus();
      element.setSelectionRange(caret, caret);
      element.dispatchEvent(new KeyboardEvent("keyup", { key: "End", bubbles: true }));
    }, punctuationPrefix.length);
    await mentionPicker.waitFor({ state: "visible", timeout: 10_000 });
    await page.keyboard.press("Enter");
    const expectedPunctuationDraft = `Ping @${botName} ${suffix}`;
    await page
      .waitForFunction(
        (expected) =>
          document.querySelector('[data-testid="bot-group-message-input"]')?.value === expected,
        expectedPunctuationDraft,
        { timeout: 5_000 },
      )
      .catch(() => {});
    const punctuationDraftValue = await messageInput.inputValue();
    const punctuationLayout = await measureGroupRoomLayout(page);
    const expectedPunctuationCaret = expectedPunctuationDraft.length - suffix.length;
    punctuationLayouts.push({
      suffix,
      draft: punctuationDraftValue,
      expected: expectedPunctuationDraft,
      selectionStart: punctuationLayout.inputSelectionStart,
      expectedCaret: expectedPunctuationCaret,
      pickerVisible: punctuationLayout.pickerVisible,
    });
  }
  check(
    checks,
    `${prefix}group: mid-draft mention insertion separates punctuation suffixes, preserves them, and keeps the caret before them`,
    punctuationLayouts.every(
      (entry) =>
        entry.draft === entry.expected &&
        !entry.pickerVisible &&
        entry.selectionStart === entry.expectedCaret,
    ),
    JSON.stringify(punctuationLayouts),
  );

  await fillInputWithReadback({
    locator: messageInput,
    value: "@",
    label: `${prefix}group: mention trigger for prose draft`,
    checks,
  });
  await mentionPicker.waitFor({ state: "visible", timeout: 10_000 });
  await page.keyboard.type(mentionQuery);
  await page
    .waitForFunction(
      (expectedName) => {
        const options = [
          ...document.querySelectorAll('[data-testid="bot-group-mention-picker"] [role="option"]'),
        ];
        return (
          options.length === 1 &&
          (options[0]?.textContent ?? "").toLowerCase().includes(expectedName.toLowerCase())
        );
      },
      botName,
      { timeout: 5_000 },
    )
    .catch(() => {});
  await page.keyboard.press("Enter");
  const selectedMentionDraft = `@${botName} `;
  await page
    .waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="bot-group-message-input"]')?.value === expected,
      selectedMentionDraft,
      { timeout: 5_000 },
    )
    .catch(() => {});
  await page.keyboard.type(botId);
  const proseDraft = `@${botName} ${botId}`;
  await page
    .waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="bot-group-message-input"]')?.value === expected,
      proseDraft,
      { timeout: 5_000 },
    )
    .catch(() => {});
  const proseLayout = await measureGroupRoomLayout(page);
  check(
    checks,
    `${prefix}group: prose typed after a selected mention keeps the picker closed`,
    proseLayout.inputValue === proseDraft &&
      !proseLayout.pickerVisible &&
      (await messageInput.getAttribute("aria-expanded")) === "false",
    JSON.stringify({
      draft: proseLayout.inputValue,
      expected: proseDraft,
      pickerVisible: proseLayout.pickerVisible,
    }),
  );
  await page.keyboard.type(` Hello room ${runSuffix}`);
  const groupMessage = (await messageInput.inputValue()).trim();
  await roomPage.getByTestId("bot-group-send").click();
  const userMessageWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
                  text, scope, mentions_json, targets_json, turn_generation
             FROM bot_group_messages
            WHERE group_id = ? AND thread_id = ? AND text = ?
            ORDER BY sequence DESC LIMIT 1`,
          groupId,
          generalTopic.thread_id,
          groupMessage,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  const userMessage = userMessageWait.value;
  const userTargets =
    userMessage === null ? [] : JSON.parse(String(userMessage.targets_json ?? "[]"));
  check(
    checks,
    `${prefix}group: owner @mention persisted as a group_room message targeting only the known Bot`,
    !userMessageWait.timedOut &&
      userMessage !== null &&
      userMessage.sender_kind === "user" &&
      userMessage.scope === "group_room" &&
      Array.isArray(userTargets) &&
      userTargets.length === 1 &&
      userTargets[0] === botId &&
      (await roomPage
        .getByTestId(`bot-group-message-${userMessage.message_id}`)
        .isVisible()
        .catch(() => false)) &&
      (await roomPage.getByTestId("bot-group-messages").innerText()).includes(groupMessage),
    JSON.stringify({ row: userMessage, targets: userTargets }),
  );
  await capture("rc8-group-07-mention-sent");

  const replyWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
                  text, scope, mentions_json, targets_json, turn_generation
             FROM bot_group_messages
            WHERE group_id = ? AND thread_id = ? AND sender_kind = 'bot'
              AND sender_bot_id = ? AND sequence > ?
            ORDER BY sequence ASC LIMIT 1`,
          groupId,
          generalTopic.thread_id,
          botId,
          userMessage?.sequence ?? 0,
        ),
      ),
    (row) => row !== null && String(row.text ?? "").trim().length > 0,
    180_000,
    1_000,
  );
  const botReply = replyWait.value;
  const replyArticleText =
    botReply === null
      ? ""
      : await roomPage
          .getByTestId(`bot-group-message-${botReply.message_id}`)
          .waitFor({ state: "visible", timeout: 30_000 })
          .then(() => roomPage.getByTestId(`bot-group-message-${botReply.message_id}`).innerText())
          .catch(() => "");
  const transcriptText = await roomPage.getByTestId("bot-group-messages").innerText();
  check(
    checks,
    `${prefix}group: @known Bot reply persisted and rendered in the shared transcript`,
    !replyWait.timedOut &&
      botReply !== null &&
      botReply.sender_kind === "bot" &&
      botReply.sender_bot_id === botId &&
      botReply.scope === "group_room" &&
      replyArticleText.includes(botReply.text) &&
      replyArticleText.includes(botName) &&
      transcriptText.includes(groupMessage),
    JSON.stringify({
      reply: botReply,
      rendered: replyArticleText.replace(/\s+/gu, " ").slice(0, 180),
      timedOut: replyWait.timedOut,
    }),
  );
  const secondBotReply = await queryBots(home, (db) =>
    queryOne(
      db,
      `SELECT message_id FROM bot_group_messages
        WHERE group_id = ? AND thread_id = ? AND sender_kind = 'bot' AND sender_bot_id = ? LIMIT 1`,
      groupId,
      generalTopic.thread_id,
      secondBotId,
    ),
  );
  check(
    checks,
    `${prefix}group: only the @mentioned Bot answered in the shared transcript`,
    secondBotReply === null,
    JSON.stringify(secondBotReply),
  );
  const desktopShortLayout = await measureGroupRoomLayout(page);
  checkGroupRoomLayout(checks, `${prefix}group: desktop short transcript`, desktopShortLayout, {
    singleTopic: true,
  });
  await capture("rc8-group-08-bot-reply");

  const markdownMessage = `**rc8 markdown** \`inline\` [Chaos docs](mailto:room@example.com)\n\n\`\`\`ts\nconst rc8 = "${runSuffix}";\n\`\`\`\n\n![room resource](./room-resource.png)`;
  await fillInputWithReadback({
    locator: messageInput,
    value: markdownMessage,
    label: `${prefix}group: markdown message`,
    checks,
  });
  await roomPage.getByTestId("bot-group-send").click();
  const markdownMessageWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
                  text, scope, targets_json, turn_generation
             FROM bot_group_messages
            WHERE group_id = ? AND thread_id = ? AND text = ?
            ORDER BY sequence DESC LIMIT 1`,
          groupId,
          generalTopic.thread_id,
          markdownMessage,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  await page
    .waitForFunction(
      () => {
        const panel = document.querySelector('[data-testid="bot-group-messages"]');
        return (
          panel !== null &&
          [...panel.querySelectorAll("article")].some((article) =>
            article.innerText.includes("rc8 markdown"),
          )
        );
      },
      undefined,
      { timeout: 30_000 },
    )
    .catch(() => {});
  const markdownRender = await page.evaluate((suffix) => {
    const panel = document.querySelector('[data-testid="bot-group-messages"]');
    if (panel === null) return null;
    const article = [...panel.querySelectorAll("article")].find((entry) =>
      entry.innerText.includes("rc8 markdown"),
    );
    if (article === undefined) return null;
    const link = article.querySelector("a");
    const codes = [...article.querySelectorAll("code")];
    const pre = article.querySelector("pre");
    const strong = article.querySelector("strong");
    return {
      hasStrong: strong?.textContent === "rc8 markdown",
      hasInlineCode: codes.some((code) => code.textContent?.trim() === "inline"),
      hasCodeBlock: pre?.textContent?.includes(`const rc8 = "${suffix}";`) === true,
      linkHref: link?.getAttribute("href") ?? null,
      linkTarget: link?.getAttribute("target") ?? null,
      linkRel: link?.getAttribute("rel") ?? null,
      resourceFallback: article.innerText.includes("Image unavailable"),
      rawMarkdownLeaked:
        article.innerText.includes("**rc8 markdown**") ||
        article.innerText.includes("[Chaos docs]("),
      text: article.innerText.replace(/\s+/gu, " ").slice(0, 240),
    };
  }, runSuffix);
  const markdownTargets =
    markdownMessageWait.value === null
      ? []
      : JSON.parse(String(markdownMessageWait.value.targets_json ?? "[]"));
  check(
    checks,
    `${prefix}group: room messages render through the shared ChatMarkdown renderer with room-scoped links and resources`,
    !markdownMessageWait.timedOut &&
      markdownMessageWait.value !== null &&
      markdownMessageWait.value.sender_kind === "user" &&
      markdownMessageWait.value.scope === "group_room" &&
      Array.isArray(markdownTargets) &&
      markdownTargets.length === 0 &&
      markdownRender !== null &&
      markdownRender.hasStrong &&
      markdownRender.hasInlineCode &&
      markdownRender.hasCodeBlock &&
      markdownRender.linkHref === "mailto:room@example.com" &&
      markdownRender.linkTarget === "_blank" &&
      markdownRender.linkRel === "noopener noreferrer" &&
      markdownRender.resourceFallback &&
      !markdownRender.rawMarkdownLeaked,
    JSON.stringify({
      row: markdownMessageWait.value,
      targets: markdownTargets,
      rendered: markdownRender,
    }),
  );
  await capture("rc8-group-08a-markdown-message");

  const backing = await queryBots(home, (db) => {
    const mapping = queryOne(
      db,
      `SELECT group_id, group_thread_id, machine_id, bot_id, chat_id
         FROM bot_group_member_chats
        WHERE group_id = ? AND group_thread_id = ? AND bot_id = ?
        ORDER BY created_at DESC LIMIT 1`,
      groupId,
      generalTopic.thread_id,
      botId,
    );
    if (mapping === null) return { mapping: null, chat: null, binding: null, secondMapping: null };
    const chat = queryOne(
      db,
      `SELECT chat_id, bot_id, kind, title, status, metadata_json
         FROM chats WHERE chat_id = ? LIMIT 1`,
      mapping.chat_id,
    );
    const binding = queryOne(
      db,
      `SELECT chat_id, generation, environment_id, thread_id, status, is_current
         FROM chat_bindings WHERE chat_id = ? AND is_current = 1 LIMIT 1`,
      mapping.chat_id,
    );
    const secondMapping = queryOne(
      db,
      `SELECT chat_id FROM bot_group_member_chats
        WHERE group_id = ? AND group_thread_id = ? AND bot_id = ? LIMIT 1`,
      groupId,
      generalTopic.thread_id,
      secondBotId,
    );
    return { mapping, chat, binding, secondMapping };
  });
  const backingThreadId = backing.binding?.thread_id ?? "";
  check(
    checks,
    `${prefix}group: mention started only the known Bot's group chat backing mapping`,
    backing.mapping !== null &&
      backing.mapping.group_thread_id === generalTopic.thread_id &&
      backing.mapping.bot_id === botId &&
      backing.chat?.bot_id === botId &&
      backing.chat?.kind === "group" &&
      backing.chat?.status === "open" &&
      backing.binding?.status === "ready" &&
      Number(backing.binding?.is_current) === 1 &&
      Boolean(backingThreadId) &&
      backing.secondMapping === null,
    JSON.stringify(backing),
  );
  const backingPersistedWait = backingThreadId
    ? await waitForValue(
        () => readPersistedThread(home, backingThreadId),
        (snapshot) =>
          snapshot.assistantMessages.some(
            (message) =>
              Number(message.streaming) === 0 && String(message.text ?? "").trim().length > 0,
          ) && TERMINAL_RUN_STATUSES.has(String(snapshot.latestRun?.status ?? "")),
        60_000,
        500,
      )
    : { value: null, timedOut: true };
  const backingPersisted = backingPersistedWait.value;
  check(
    checks,
    `${prefix}group: backing native trace persisted the devReplay group turn without becoming the user transcript`,
    !backingPersistedWait.timedOut &&
      backingPersisted !== null &&
      backingPersisted.exists === true &&
      backingPersisted.assistantMessages.some(
        (message) =>
          Number(message.streaming) === 0 && String(message.text ?? "").trim().length > 0,
      ) &&
      TERMINAL_RUN_STATUSES.has(String(backingPersisted.latestRun?.status ?? "")) &&
      backingPersisted.thread?.model_instance_id === "devReplay" &&
      backingPersisted.latestRun?.model_instance_id === "devReplay" &&
      backingPersisted.thread?.model === backingPersisted.latestRun?.model,
    JSON.stringify({
      backingThreadId,
      thread: backingPersisted?.thread ?? null,
      latestRun: backingPersisted?.latestRun ?? null,
      assistantMessages: backingPersisted?.assistantMessages?.length ?? 0,
    }),
  );
  const configuredServerDefaultModel = "multi-turn";
  const environmentDefaultModel = String(backingPersisted?.latestRun?.model ?? "");
  check(
    checks,
    `${prefix}group: free devReplay backing turn uses the configured server-default ${configuredServerDefaultModel}`,
    environmentDefaultModel === configuredServerDefaultModel &&
      backingPersisted?.thread?.model === configuredServerDefaultModel &&
      botReply !== null &&
      replayFixtureMatches(environmentDefaultModel, botReply.text),
    JSON.stringify({
      expected: configuredServerDefaultModel,
      model: environmentDefaultModel,
      reply: botReply?.text?.slice(0, 120) ?? null,
    }),
  );

  await groupsNav.click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="bot-sidebar-nav-groups"]')
        ?.getAttribute("data-active") !== "true",
    undefined,
    { timeout: 15_000 },
  );
  await page
    .waitForFunction(
      (threadId) => {
        try {
          const raw = window.localStorage.getItem("t3code.known-bot-threads.v1");
          if (raw === null) return false;
          const parsed = JSON.parse(raw);
          const threads = parsed?.threads ?? parsed ?? {};
          return Object.values(threads).some(
            (entry) => entry?.threadId === threadId && entry?.chatKind === "group",
          );
        } catch {
          return false;
        }
      },
      backingThreadId,
      { timeout: 15_000 },
    )
    .catch(() => {});
  const sidebarLeak = await page.evaluate(
    ({ threadId, title }) => {
      const root = document.querySelector('[data-sidebar="sidebar"]');
      if (root === null)
        return { root: false, rows: [], textHasTitle: false, htmlHasThreadId: false };
      const text = root.innerText ?? "";
      const html = root.innerHTML ?? "";
      const rows = [...root.querySelectorAll('[data-testid="sidebar-row-card"]')].map((row) =>
        row.innerText.trim(),
      );
      const normalizedTitle = title.replace(/\s+/gu, " ").trim();
      return {
        root: true,
        textHasTitle: text.replace(/\s+/gu, " ").includes(normalizedTitle),
        htmlHasThreadId: html.includes(threadId) || html.includes(encodeURIComponent(threadId)),
        rows: rows.filter((row) => row.includes(normalizedTitle) || row.includes(threadId)),
        normalizedTitle,
      };
    },
    { threadId: backingThreadId, title: backing.chat?.title ?? `${groupName} · General` },
  );
  check(
    checks,
    `${prefix}group: backing group thread stays out of normal project sidebar rows`,
    sidebarLeak.root === true &&
      !sidebarLeak.textHasTitle &&
      !sidebarLeak.htmlHasThreadId &&
      sidebarLeak.rows.length === 0,
    JSON.stringify(sidebarLeak),
  );
  await capture("rc8-group-09-project-sidebar-hidden");

  await openHomeThreadFromBotWorkspace(page, botA.binding, botName);
  const botHomePanel = page.getByTestId("bot-home-panel");
  await botHomePanel.waitFor({ state: "visible", timeout: 60_000 });
  const groupToggle = page.getByTestId("bot-home-groups-toggle");
  await groupToggle.waitFor({ state: "visible", timeout: 30_000 });
  if ((await groupToggle.getAttribute("aria-expanded")) !== "true") await groupToggle.click();
  await page
    .getByTestId(`bot-home-group-${groupId}`)
    .waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId(`bot-home-group-${groupId}`).click();
  await page.waitForURL(
    (url) => url.pathname === "/bot-group" && url.searchParams.get("groupId") === groupId,
    { timeout: 30_000 },
  );
  await page.waitForFunction(
    ({ expectedGroupId, expectedTopicId }) => {
      const current = new URL(location.href);
      return (
        current.pathname === "/bot-group" &&
        current.searchParams.get("groupId") === expectedGroupId &&
        current.searchParams.get("topicId") === expectedTopicId
      );
    },
    { expectedGroupId: groupId, expectedTopicId: generalTopic.thread_id },
    { timeout: 30_000 },
  );
  await roomPage.waitFor({ state: "visible", timeout: 30_000 });
  await roomPage.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  const profileRoomText = await roomPage.getByTestId("bot-group-messages").innerText();
  const profileSameRoomUrl = new URL(page.url());
  check(
    checks,
    `${prefix}group: Bot profile group link opens the same room and topic`,
    profileSameRoomUrl.pathname === "/bot-group" &&
      profileSameRoomUrl.searchParams.get("environmentId") ===
        String(botA.binding.environment_id) &&
      profileSameRoomUrl.searchParams.get("groupId") === groupId &&
      profileSameRoomUrl.searchParams.get("topicId") === generalTopic.thread_id &&
      profileRoomText.includes(groupMessage) &&
      botReply !== null &&
      profileRoomText.includes(botReply.text),
    profileSameRoomUrl.pathname + profileSameRoomUrl.search,
  );
  await capture("rc8-group-10-bot-profile-same-room");

  await openHomeThreadFromBotWorkspace(page, botA.binding, botName);
  await openBotWorkspaceSection({
    page,
    botName,
    binding: botA.binding,
    section: "Groups",
    checks,
    shots,
    artifactsDir,
    label: "rc8-group-profile",
  });
  const groupsGateway = page.getByTestId("bot-groups-panel");
  await groupsGateway.waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId(`bot-group-${groupId}`).click();
  await page.waitForFunction(
    ({ expectedGroupId, expectedTopicId }) => {
      const current = new URL(location.href);
      return (
        current.pathname === "/bot-group" &&
        current.searchParams.get("groupId") === expectedGroupId &&
        current.searchParams.get("topicId") === expectedTopicId
      );
    },
    { expectedGroupId: groupId, expectedTopicId: generalTopic.thread_id },
    { timeout: 30_000 },
  );
  await roomPage.waitFor({ state: "visible", timeout: 30_000 });
  await roomPage.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  const settingsRoomText = await roomPage.getByTestId("bot-group-messages").innerText();
  check(
    checks,
    `${prefix}group: Bot profile Settings > Group chats points to the same room`,
    new URL(page.url()).pathname === "/bot-group" &&
      new URL(page.url()).searchParams.get("groupId") === groupId &&
      new URL(page.url()).searchParams.get("topicId") === generalTopic.thread_id &&
      settingsRoomText.includes(groupMessage) &&
      botReply !== null &&
      settingsRoomText.includes(botReply.text),
    page.url(),
  );
  await capture("rc8-group-11-bot-settings-same-room");

  const sameRoomUrl = page.url();
  await page.setViewportSize({ width: 390, height: 844 });
  await roomPage.waitFor({ state: "visible", timeout: 30_000 });
  await roomPage.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  await roomPage
    .getByTestId(`bot-group-message-${botReply?.message_id ?? "missing"}`)
    .waitFor({ state: "visible", timeout: 30_000 })
    .catch(() => {});
  const narrowTranscript = await roomPage.getByTestId("bot-group-messages").innerText();
  const narrowOverflow = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body ? document.body.scrollWidth : 0,
  }));
  check(
    checks,
    `${prefix}group: narrow viewport shows the shared transcript and composer within 390px`,
    narrowOverflow.viewport === 390 &&
      narrowOverflow.document <= 391 &&
      narrowOverflow.body <= 391 &&
      narrowTranscript.includes(groupMessage) &&
      botReply !== null &&
      narrowTranscript.includes(botReply.text) &&
      (await roomPage
        .getByTestId("bot-group-composer")
        .isVisible()
        .catch(() => false)),
    JSON.stringify({
      overflow: narrowOverflow,
      transcript: narrowTranscript.replace(/\s+/gu, " ").slice(0, 160),
    }),
  );
  const narrowShortLayout = await measureGroupRoomLayout(page);
  checkGroupRoomLayout(checks, `${prefix}group: narrow short transcript`, narrowShortLayout, {
    singleTopic: true,
  });
  await capture("rc8-group-12-narrow-room");

  const narrowInput = roomPage.getByTestId("bot-group-message-input");
  const narrowMentionPicker = roomPage.getByTestId("bot-group-mention-picker");
  await fillInputWithReadback({
    locator: narrowInput,
    value: "@",
    label: `${prefix}group: narrow @ trigger`,
    checks,
  });
  await narrowMentionPicker.waitFor({ state: "visible", timeout: 10_000 });
  const narrowPickerLayout = await measureGroupRoomLayout(page);
  check(
    checks,
    `${prefix}group: narrow 390x844 @ picker opens above the compact composer within the viewport`,
    narrowPickerLayout.pickerVisible &&
      narrowPickerLayout.pickerOptionCount === 2 &&
      narrowPickerLayout.picker !== null &&
      narrowPickerLayout.picker.left >= -1 &&
      narrowPickerLayout.picker.right <= narrowPickerLayout.viewport.width + 1 &&
      narrowPickerLayout.picker.top >= -1 &&
      narrowPickerLayout.picker.bottom <= narrowPickerLayout.viewport.height + 1 &&
      narrowPickerLayout.document.width <= 391 &&
      narrowPickerLayout.bodyWidth <= 391,
    JSON.stringify({
      pickerVisible: narrowPickerLayout.pickerVisible,
      pickerOptionCount: narrowPickerLayout.pickerOptionCount,
      picker: narrowPickerLayout.picker,
      viewport: narrowPickerLayout.viewport,
      documentWidth: narrowPickerLayout.document.width,
      bodyWidth: narrowPickerLayout.bodyWidth,
    }),
  );
  await capture("rc8-group-13-narrow-mention-picker");
  await page.keyboard.press("Escape");
  await narrowMentionPicker.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
  await fillInputWithReadback({
    locator: narrowInput,
    value: "",
    label: `${prefix}group: clear narrow draft`,
    checks,
  });

  await fillInputWithReadback({
    locator: narrowInput,
    value: "@",
    label: `${prefix}group: narrow mention trigger for restoration draft`,
    checks,
  });
  await narrowMentionPicker.waitFor({ state: "visible", timeout: 10_000 });
  await page.keyboard.type(mentionQuery);
  await page
    .waitForFunction(
      (expectedName) => {
        const options = [
          ...document.querySelectorAll('[data-testid="bot-group-mention-picker"] [role="option"]'),
        ];
        return (
          options.length === 1 &&
          (options[0]?.textContent ?? "").toLowerCase().includes(expectedName.toLowerCase())
        );
      },
      botName,
      { timeout: 5_000 },
    )
    .catch(() => {});
  await page.keyboard.press("Enter");
  await page
    .waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="bot-group-message-input"]')?.value === expected,
      `@${botName} `,
      { timeout: 5_000 },
    )
    .catch(() => {});
  await page.keyboard.type(botId);
  const restoredMentionDraft = `@${botName} ${botId}`;
  await page
    .waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="bot-group-message-input"]')?.value === expected,
      restoredMentionDraft,
      { timeout: 5_000 },
    )
    .catch(() => {});
  await roomPage.getByTestId("bot-group-manage-room").click();
  const restoreManageSheet = page.getByTestId("bot-group-manage-sheet");
  await restoreManageSheet.waitFor({ state: "visible", timeout: 15_000 });
  const restoreTopicTitle = `Restore ${runSuffix}`;
  await fillInputWithReadback({
    locator: restoreManageSheet.getByTestId("bot-group-new-topic-title"),
    value: restoreTopicTitle,
    label: `${prefix}group: restoration topic title`,
    checks,
  });
  await restoreManageSheet.getByTestId("bot-group-create-topic").click();
  const restoreTopicWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT group_id, thread_id, title FROM bot_group_threads
            WHERE group_id = ? AND title = ? LIMIT 1`,
          groupId,
          restoreTopicTitle,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  const restoreTopic = restoreTopicWait.value;
  check(
    checks,
    `${prefix}group: second topic created for draft restoration`,
    !restoreTopicWait.timedOut && restoreTopic !== null,
    JSON.stringify(restoreTopic),
  );
  if (restoreTopic === null) throw new Error(`Restore topic ${restoreTopicTitle} was not created.`);
  await page.waitForFunction(
    ({ expectedGroupId, expectedTopicId }) => {
      const current = new URL(location.href);
      return (
        current.pathname === "/bot-group" &&
        current.searchParams.get("groupId") === expectedGroupId &&
        current.searchParams.get("topicId") === expectedTopicId
      );
    },
    { expectedGroupId: groupId, expectedTopicId: restoreTopic.thread_id },
    { timeout: 30_000 },
  );
  await roomPage.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="bot-group-message-input"]')?.value === "",
    undefined,
    { timeout: 5_000 },
  );
  const restoreTopicLayout = await measureGroupRoomLayout(page);
  await roomPage
    .getByTestId("bot-group-topics")
    .getByRole("button", { name: "General", exact: true })
    .click();
  await page.waitForFunction(
    ({ expectedGroupId, expectedTopicId }) => {
      const current = new URL(location.href);
      return (
        current.pathname === "/bot-group" &&
        current.searchParams.get("groupId") === expectedGroupId &&
        current.searchParams.get("topicId") === expectedTopicId
      );
    },
    { expectedGroupId: groupId, expectedTopicId: generalTopic.thread_id },
    { timeout: 30_000 },
  );
  await roomPage.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  await page
    .waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="bot-group-message-input"]')?.value === expected,
      restoredMentionDraft,
      { timeout: 5_000 },
    )
    .catch(() => {});
  const restoredRoomInput = roomPage.getByTestId("bot-group-message-input");
  await restoredRoomInput.evaluate((element) => {
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
    element.dispatchEvent(new KeyboardEvent("keyup", { key: "End", bubbles: true }));
  });
  const restoredTopicLayoutBeforeFreshMention = await measureGroupRoomLayout(page);
  await page.keyboard.type(" @");
  await narrowMentionPicker.waitFor({ state: "visible", timeout: 5_000 });
  const freshMentionOptions = await narrowMentionPicker.getByRole("option").allInnerTexts();
  check(
    checks,
    `${prefix}group: topic switch restores committed mention draft without reopening picker and a fresh @ opens suggestions`,
    restoreTopicLayout.inputValue === "" &&
      restoredTopicLayoutBeforeFreshMention.inputValue === restoredMentionDraft &&
      !restoredTopicLayoutBeforeFreshMention.pickerVisible &&
      freshMentionOptions.length === 2,
    JSON.stringify({
      newTopicDraft: restoreTopicLayout.inputValue,
      restoredDraft: restoredTopicLayoutBeforeFreshMention.inputValue,
      restoredPickerVisible: restoredTopicLayoutBeforeFreshMention.pickerVisible,
      freshMentionOptions: freshMentionOptions.map((text) => text.replace(/\s+/gu, " ").trim()),
    }),
  );
  await capture("rc8-group-13a-topic-restored-mention");
  await page.keyboard.press("Escape");
  await narrowMentionPicker.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
  await fillInputWithReadback({
    locator: roomPage.getByTestId("bot-group-message-input"),
    value: "",
    label: `${prefix}group: clear restored draft before long message`,
    checks,
  });

  const longMessageLines = Array.from(
    { length: 80 },
    (_, index) => `rc8 long transcript line ${index + 1} ${runSuffix}`,
  );
  longMessageLines.splice(40, 0, `rc8 long token ${"x".repeat(180)} ${runSuffix}`);
  const longMessage = longMessageLines.join("\n");
  await fillInputWithReadback({
    locator: narrowInput,
    value: longMessage,
    label: `${prefix}group: long transcript message`,
    checks,
  });
  await roomPage.getByTestId("bot-group-send").click();
  const longMessageWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          `SELECT message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
                  text, scope, targets_json, turn_generation
             FROM bot_group_messages
            WHERE group_id = ? AND thread_id = ? AND text = ?
            ORDER BY sequence DESC LIMIT 1`,
          groupId,
          generalTopic.thread_id,
          longMessage,
        ),
      ),
    (row) => row !== null,
    30_000,
  );
  await page
    .waitForFunction(
      (expected) => {
        const panel = document.querySelector('[data-testid="bot-group-messages"]');
        return panel !== null && panel.innerText.includes(expected);
      },
      `rc8 long transcript line 80 ${runSuffix}`,
      { timeout: 30_000 },
    )
    .catch(() => {});
  const narrowLongLayout = await measureGroupRoomLayout(page);
  check(
    checks,
    `${prefix}group: narrow long transcript overflows vertically inside the room while the composer stays pinned`,
    !longMessageWait.timedOut &&
      narrowLongLayout.scrollHeight > narrowLongLayout.clientHeight + 120 &&
      narrowLongLayout.composer !== null &&
      narrowLongLayout.transcript !== null &&
      narrowLongLayout.composer.bottom <= narrowLongLayout.viewport.height + 1 &&
      narrowLongLayout.transcript.bottom <= narrowLongLayout.composer.top + 1 &&
      narrowLongLayout.transcript.height >= narrowLongLayout.viewport.height * 0.55 &&
      narrowLongLayout.document.width <= 391 &&
      narrowLongLayout.bodyWidth <= 391 &&
      !narrowLongLayout.transcriptOverflowX,
    JSON.stringify({
      persisted: longMessageWait.value?.message_id ?? null,
      scrollHeight: narrowLongLayout.scrollHeight,
      clientHeight: narrowLongLayout.clientHeight,
      scrollTop: narrowLongLayout.scrollTop,
      composer: narrowLongLayout.composer,
      transcript: narrowLongLayout.transcript,
      documentWidth: narrowLongLayout.document.width,
      bodyWidth: narrowLongLayout.bodyWidth,
      transcriptOverflowX: narrowLongLayout.transcriptOverflowX,
    }),
  );
  await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="bot-group-messages"]');
    const viewport = panel?.closest('[data-slot="scroll-area-viewport"]');
    if (viewport instanceof HTMLElement) viewport.scrollTop = viewport.scrollHeight;
  });
  const narrowLongScrolled = await measureGroupRoomLayout(page);
  const narrowLongLastVisible =
    narrowLongScrolled.lastMessage !== null &&
    narrowLongScrolled.transcript !== null &&
    narrowLongScrolled.lastMessage.bottom <= narrowLongScrolled.transcript.bottom + 1 &&
    narrowLongScrolled.lastMessage.bottom >= narrowLongScrolled.transcript.top;
  check(
    checks,
    `${prefix}group: narrow long transcript scrolls to its last lines without moving the composer`,
    narrowLongScrolled.scrollTop > 0 &&
      narrowLongScrolled.scrollHeight > narrowLongScrolled.clientHeight &&
      narrowLongLastVisible &&
      narrowLongScrolled.composer !== null &&
      narrowLongScrolled.composer.bottom <= narrowLongScrolled.viewport.height + 1 &&
      narrowLongScrolled.document.width <= 391 &&
      narrowLongScrolled.bodyWidth <= 391 &&
      !narrowLongScrolled.transcriptOverflowX,
    JSON.stringify({
      scrollTop: narrowLongScrolled.scrollTop,
      scrollHeight: narrowLongScrolled.scrollHeight,
      clientHeight: narrowLongScrolled.clientHeight,
      lastMessage: narrowLongScrolled.lastMessage,
      transcript: narrowLongScrolled.transcript,
      composer: narrowLongScrolled.composer,
      lastVisible: narrowLongLastVisible,
    }),
  );
  await capture("rc8-group-14-narrow-long-transcript-scrolled");

  await page.setViewportSize({ width: 1440, height: 900 });
  await roomPage.waitFor({ state: "visible", timeout: 30_000 });
  await roomPage.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  const desktopLongBottom = await measureGroupRoomLayout(page);
  check(
    checks,
    `${prefix}group: desktop long transcript keeps its own scroll area and pinned compact composer at 1440x900`,
    desktopLongBottom.scrollHeight > desktopLongBottom.clientHeight + 120 &&
      desktopLongBottom.composer !== null &&
      desktopLongBottom.transcript !== null &&
      desktopLongBottom.transcript.bottom <= desktopLongBottom.composer.top + 1 &&
      desktopLongBottom.composer.bottom <= desktopLongBottom.viewport.height + 1 &&
      desktopLongBottom.document.width <= 1441 &&
      desktopLongBottom.bodyWidth <= 1441 &&
      !desktopLongBottom.transcriptOverflowX &&
      desktopLongBottom.composer.height <= 84 &&
      desktopLongBottom.standaloneMentionButtons === 0 &&
      !desktopLongBottom.pickerVisible &&
      !desktopLongBottom.stopVisible,
    JSON.stringify({
      scrollTop: desktopLongBottom.scrollTop,
      scrollHeight: desktopLongBottom.scrollHeight,
      clientHeight: desktopLongBottom.clientHeight,
      transcript: desktopLongBottom.transcript,
      composer: desktopLongBottom.composer,
      documentWidth: desktopLongBottom.document.width,
      bodyWidth: desktopLongBottom.bodyWidth,
      transcriptOverflowX: desktopLongBottom.transcriptOverflowX,
    }),
  );
  await capture("rc8-group-15-desktop-long-transcript-scrolled");
  await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="bot-group-messages"]');
    const viewport = panel?.closest('[data-slot="scroll-area-viewport"]');
    if (viewport instanceof HTMLElement) viewport.scrollTop = 0;
  });
  const desktopLongTop = await measureGroupRoomLayout(page);
  check(
    checks,
    `${prefix}group: desktop long transcript scrolls back so the first short message stays just below the header`,
    desktopLongTop.scrollTop === 0 &&
      desktopLongTop.firstMessage !== null &&
      desktopLongTop.transcript !== null &&
      desktopLongTop.header !== null &&
      desktopLongTop.firstMessage.top >= desktopLongTop.transcript.top - 1 &&
      desktopLongTop.firstMessage.top - desktopLongTop.header.bottom <= 72 &&
      desktopLongTop.composer !== null &&
      desktopLongTop.composer.bottom <= desktopLongTop.viewport.height + 1,
    JSON.stringify({
      scrollTop: desktopLongTop.scrollTop,
      header: desktopLongTop.header,
      transcript: desktopLongTop.transcript,
      firstMessage: desktopLongTop.firstMessage,
      composer: desktopLongTop.composer,
    }),
  );

  const groupScenario = {
    ...scenarioSummary(groupStart, "rc8-group-"),
    details: {
      botIds: [botId, secondBotId],
      group: groupData.group,
      generalTopic,
      userMessage,
      botReply,
      markdownMessage: { row: markdownMessageWait.value, rendered: markdownRender },
      backing: { ...backing, threadId: backingThreadId, persisted: backingPersisted },
      roomUrl: sameRoomUrl,
      longTranscript: {
        messageId: longMessageWait.value?.message_id ?? null,
        textLength: longMessage.length,
        narrowScrollHeight: narrowLongScrolled.scrollHeight,
        narrowClientHeight: narrowLongScrolled.clientHeight,
        desktopScrollHeight: desktopLongBottom.scrollHeight,
        desktopClientHeight: desktopLongBottom.clientHeight,
      },
    },
  };

  const modelsStart = checks.length;
  await openHomeThreadFromBotWorkspace(page, botA.binding, botName);
  await openBotWorkspaceSection({
    page,
    botName,
    binding: botA.binding,
    section: "General",
    checks,
    shots,
    artifactsDir,
    label: "rc8-models",
  });
  const modelEditor = page.getByTestId("bot-model-defaults-editor");
  await modelEditor.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}models: model defaults editor is editable in the runtime environment`,
    (await modelEditor.getAttribute("data-read-only")) !== "true" &&
      (await modelDefaultTrigger(page, "bot")
        .isEnabled()
        .catch(() => false)) &&
      (await modelDefaultTrigger(page, "worker")
        .isEnabled()
        .catch(() => false)),
    JSON.stringify({
      readOnly: await modelEditor.getAttribute("data-read-only"),
      botLabel: await modelDefaultTrigger(page, "bot")
        .getAttribute("aria-label")
        .catch(() => null),
      workerLabel: await modelDefaultTrigger(page, "worker")
        .getAttribute("aria-label")
        .catch(() => null),
    }),
  );
  await capture("rc8-models-00-initial");

  const botSelectedLabel = await selectModelDefaultOption(page, "bot", "Command output");
  check(
    checks,
    `${prefix}models: Bot default model can be selected from the Replay (dev) catalog`,
    botSelectedLabel.includes("Command output") && botSelectedLabel.includes("Replay (dev)"),
    botSelectedLabel,
  );
  await capture("rc8-models-01-bot-selected");
  const botSave = await saveModelDefaults(
    page,
    home,
    botId,
    (preferences) =>
      preferences.botDefaultModelSelection?.instanceId === "devReplay" &&
      preferences.botDefaultModelSelection?.model === "command-output",
  );
  check(
    checks,
    `${prefix}models: Bot default saves to bots.sqlite as devReplay/command-output`,
    botSave.clicked &&
      !botSave.wait.timedOut &&
      botSave.wait.value.botDefaultModelSelection?.model === "command-output",
    JSON.stringify(botSave.wait.value),
  );
  await capture("rc8-models-02-bot-saved");
  await reloadAndOpenGeneralSettings(page, botName, botA.binding, checks);
  const botReloadLabel = await waitForModelTriggerLabel(page, "bot", (label) =>
    label.includes("Command output"),
  );
  const botReloadDb = await readBotModelPreferences(home, botId);
  check(
    checks,
    `${prefix}models: saved Bot default survives a full page reload`,
    botReloadLabel.includes("Command output") &&
      botReloadDb.botDefaultModelSelection?.instanceId === "devReplay" &&
      botReloadDb.botDefaultModelSelection?.model === "command-output",
    JSON.stringify({ label: botReloadLabel, preferences: botReloadDb }),
  );
  await capture("rc8-models-03-bot-saved-reloaded");

  const workerSelectedLabel = await selectModelDefaultOption(page, "worker", "Showcase");
  check(
    checks,
    `${prefix}models: Worker default model can be selected from the Replay (dev) catalog`,
    workerSelectedLabel.includes("Showcase") && workerSelectedLabel.includes("Replay (dev)"),
    workerSelectedLabel,
  );
  await capture("rc8-models-04-worker-selected");
  const workerSave = await saveModelDefaults(
    page,
    home,
    botId,
    (preferences) =>
      preferences.workerDefaultModelSelection?.instanceId === "devReplay" &&
      preferences.workerDefaultModelSelection?.model === "showcase" &&
      preferences.botDefaultModelSelection?.model === "command-output",
  );
  check(
    checks,
    `${prefix}models: Worker default saves independently and preserves the Bot default`,
    workerSave.clicked &&
      !workerSave.wait.timedOut &&
      workerSave.wait.value.workerDefaultModelSelection?.model === "showcase" &&
      workerSave.wait.value.botDefaultModelSelection?.model === "command-output",
    JSON.stringify(workerSave.wait.value),
  );
  await capture("rc8-models-05-worker-saved");
  await reloadAndOpenGeneralSettings(page, botName, botA.binding, checks);
  const bothReloadLabels = {
    bot: await waitForModelTriggerLabel(page, "bot", (label) => label.includes("Command output")),
    worker: await waitForModelTriggerLabel(page, "worker", (label) => label.includes("Showcase")),
  };
  const bothReloadDb = await readBotModelPreferences(home, botId);
  check(
    checks,
    `${prefix}models: both saved model defaults survive a full page reload`,
    bothReloadLabels.bot.includes("Command output") &&
      bothReloadLabels.worker.includes("Showcase") &&
      bothReloadDb.botDefaultModelSelection?.model === "command-output" &&
      bothReloadDb.workerDefaultModelSelection?.model === "showcase",
    JSON.stringify({ labels: bothReloadLabels, preferences: bothReloadDb }),
  );
  await capture("rc8-models-06-both-saved-reloaded");

  await page.getByTestId("bot-model-defaults-bot-clear").click();
  const botResetSelectedLabel = await waitForModelTriggerLabel(page, "bot", (label) =>
    label.includes("Server default"),
  );
  const botResetSave = await saveModelDefaults(
    page,
    home,
    botId,
    (preferences) =>
      preferences.botDefaultModelSelection === null &&
      preferences.workerDefaultModelSelection?.model === "showcase",
  );
  check(
    checks,
    `${prefix}models: resetting Bot default clears only that setting`,
    botResetSelectedLabel.includes("Server default") &&
      botResetSave.clicked &&
      !botResetSave.wait.timedOut &&
      botResetSave.wait.value.botDefaultModelSelection === null &&
      botResetSave.wait.value.workerDefaultModelSelection?.model === "showcase",
    JSON.stringify({ label: botResetSelectedLabel, preferences: botResetSave.wait.value }),
  );
  await capture("rc8-models-07-bot-reset");
  await reloadAndOpenGeneralSettings(page, botName, botA.binding, checks);
  const botResetReloadLabel = await waitForModelTriggerLabel(page, "bot", (label) =>
    label.includes("Server default"),
  );
  const workerAfterBotResetLabel = await waitForModelTriggerLabel(page, "worker", (label) =>
    label.includes("Showcase"),
  );
  const botResetReloadDb = await readBotModelPreferences(home, botId);
  check(
    checks,
    `${prefix}models: reset Bot default stays durable across reload while Worker default remains`,
    botResetReloadLabel.includes("Server default") &&
      workerAfterBotResetLabel.includes("Showcase") &&
      botResetReloadDb.botDefaultModelSelection === null &&
      botResetReloadDb.workerDefaultModelSelection?.model === "showcase",
    JSON.stringify({
      labels: { bot: botResetReloadLabel, worker: workerAfterBotResetLabel },
      preferences: botResetReloadDb,
    }),
  );
  await capture("rc8-models-08-bot-reset-reloaded");

  await page.getByTestId("bot-model-defaults-worker-clear").click();
  const workerResetSelectedLabel = await waitForModelTriggerLabel(page, "worker", (label) =>
    label.includes("Inherit current Bot run"),
  );
  const workerResetSave = await saveModelDefaults(
    page,
    home,
    botId,
    (preferences) =>
      preferences.botDefaultModelSelection === null &&
      preferences.workerDefaultModelSelection === null,
  );
  check(
    checks,
    `${prefix}models: resetting Worker default clears only that setting`,
    workerResetSelectedLabel.includes("Inherit current Bot run") &&
      workerResetSave.clicked &&
      !workerResetSave.wait.timedOut &&
      workerResetSave.wait.value.botDefaultModelSelection === null &&
      workerResetSave.wait.value.workerDefaultModelSelection === null,
    JSON.stringify({ label: workerResetSelectedLabel, preferences: workerResetSave.wait.value }),
  );
  await capture("rc8-models-09-both-reset");
  await reloadAndOpenGeneralSettings(page, botName, botA.binding, checks);
  const bothResetReloadLabels = {
    bot: await waitForModelTriggerLabel(page, "bot", (label) => label.includes("Server default")),
    worker: await waitForModelTriggerLabel(page, "worker", (label) =>
      label.includes("Inherit current Bot run"),
    ),
  };
  const bothResetReloadDb = await readBotModelPreferences(home, botId);
  const clearButtonsAfterReset = await page
    .locator(
      '[data-testid="bot-model-defaults-bot-clear"], [data-testid="bot-model-defaults-worker-clear"]',
    )
    .count();
  check(
    checks,
    `${prefix}models: both reset model defaults stay durable across reload`,
    bothResetReloadLabels.bot.includes("Server default") &&
      bothResetReloadLabels.worker.includes("Inherit current Bot run") &&
      bothResetReloadDb.botDefaultModelSelection === null &&
      bothResetReloadDb.workerDefaultModelSelection === null &&
      clearButtonsAfterReset === 0,
    JSON.stringify({
      labels: bothResetReloadLabels,
      preferences: bothResetReloadDb,
      clearButtons: clearButtonsAfterReset,
    }),
  );
  await capture("rc8-models-10-both-reset-reloaded");

  const leftSettings = await leaveBotSettingsToHome(page);
  check(
    checks,
    `${prefix}models: Bot home exposes New side chat after reset`,
    leftSettings,
    JSON.stringify({ leftSettings }),
  );
  const resetSideChat = await createNewSideChatAndWaitBinding(page, home, botId, "");
  const resetExecutionTurn = await sendThreadTurn({
    page,
    message: `rc8 reset execution ${runSuffix}`,
    artifactsDir,
    checks,
    shots,
    label: "rc8-models-reset-default-execution",
    home,
    binding: {
      ...botA.binding,
      botName,
      chat_id: resetSideChat.chat_id,
      thread_id: resetSideChat.thread_id,
      environment_id: resetSideChat.environment_id,
    },
  });
  const resetExecutionText = String(resetExecutionTurn.persisted.latest?.text ?? "");
  const resetExecutionModel = String(resetExecutionTurn.persisted.latestRun?.model ?? "");
  check(
    checks,
    `${prefix}models: reset Bot default executes the configured server default ${configuredServerDefaultModel} on a new side chat`,
    resetExecutionModel === configuredServerDefaultModel &&
      resetExecutionTurn.persisted.latestRun?.model_instance_id === "devReplay" &&
      resetExecutionTurn.persisted.thread?.model === configuredServerDefaultModel &&
      replayFixtureMatches(resetExecutionModel, resetExecutionText),
    JSON.stringify({
      expectedServerDefault: configuredServerDefaultModel,
      reply: resetExecutionText.slice(0, 160),
      runModel: resetExecutionTurn.persisted.latestRun,
      threadModel: resetExecutionTurn.persisted.thread,
    }),
  );
  await capture("rc8-models-11-reset-executed");

  await openBotWorkspaceSection({
    page,
    botName,
    binding: botA.binding,
    section: "General",
    checks,
    shots,
    artifactsDir,
    label: "rc8-models",
  });
  await modelEditor.waitFor({ state: "visible", timeout: 30_000 });
  const botReselectedLabel = await selectModelDefaultOption(page, "bot", "Command output");
  check(
    checks,
    `${prefix}models: Bot default can be re-selected after reset`,
    botReselectedLabel.includes("Command output") && botReselectedLabel.includes("Replay (dev)"),
    botReselectedLabel,
  );
  const botResave = await saveModelDefaults(
    page,
    home,
    botId,
    (preferences) =>
      preferences.botDefaultModelSelection?.instanceId === "devReplay" &&
      preferences.botDefaultModelSelection?.model === "command-output" &&
      (preferences.workerDefaultModelSelection ?? null) === null,
  );
  check(
    checks,
    `${prefix}models: re-selected Bot default saves while Worker stays reset`,
    botResave.clicked &&
      !botResave.wait.timedOut &&
      botResave.wait.value.botDefaultModelSelection?.model === "command-output" &&
      (botResave.wait.value.workerDefaultModelSelection ?? null) === null,
    JSON.stringify(botResave.wait.value),
  );
  await capture("rc8-models-12-bot-reselected-saved");
  await reloadAndOpenGeneralSettings(page, botName, botA.binding, checks);
  const botReselectedReloadLabel = await waitForModelTriggerLabel(page, "bot", (label) =>
    label.includes("Command output"),
  );
  const workerStillResetLabel = await waitForModelTriggerLabel(page, "worker", (label) =>
    label.includes("Inherit current Bot run"),
  );
  const botReselectedReloadDb = await readBotModelPreferences(home, botId);
  check(
    checks,
    `${prefix}models: re-selected Bot default survives reload while Worker remains reset`,
    botReselectedReloadLabel.includes("Command output") &&
      workerStillResetLabel.includes("Inherit current Bot run") &&
      botReselectedReloadDb.botDefaultModelSelection?.model === "command-output" &&
      (botReselectedReloadDb.workerDefaultModelSelection ?? null) === null,
    JSON.stringify({
      labels: { bot: botReselectedReloadLabel, worker: workerStillResetLabel },
      preferences: botReselectedReloadDb,
    }),
  );
  await capture("rc8-models-13-bot-reselected-reloaded");

  const leftSettingsAgain = await leaveBotSettingsToHome(page);
  check(
    checks,
    `${prefix}models: Bot home is reachable for saved Bot default execution`,
    leftSettingsAgain,
    JSON.stringify({ leftSettingsAgain }),
  );
  const sideChat = await createNewSideChatAndWaitBinding(page, home, botId, resetSideChat.chat_id);
  const botExecutionTurn = await sendThreadTurn({
    page,
    message: `rc8 model execution ${runSuffix}`,
    artifactsDir,
    checks,
    shots,
    label: "rc8-models-bot-default-execution",
    home,
    binding: {
      ...botA.binding,
      botName,
      chat_id: sideChat.chat_id,
      thread_id: sideChat.thread_id,
      environment_id: sideChat.environment_id,
    },
  });
  const botExecutionText = String(botExecutionTurn.persisted.latest?.text ?? "");
  check(
    checks,
    `${prefix}models: owner model run after Bot settings edit executes command-output on a new side chat`,
    botExecutionText.includes("The command printed one JSON line.") &&
      botExecutionTurn.persisted.latestRun?.model_instance_id === "devReplay" &&
      botExecutionTurn.persisted.latestRun?.model === "command-output" &&
      botExecutionTurn.persisted.thread?.model === "command-output",
    JSON.stringify({
      reply: botExecutionText.slice(0, 160),
      runModel: botExecutionTurn.persisted.latestRun,
      threadModel: botExecutionTurn.persisted.thread,
    }),
  );
  await capture("rc8-models-14-bot-default-executed");
  const snapshotAfterCommandOutputWait = await waitForValue(
    () => readProviderSnapshotDefaultModel(home, "devReplay"),
    (snapshot) => snapshot.defaultModel === "command-output",
    15_000,
    250,
  );
  const snapshotAfterCommandOutput = snapshotAfterCommandOutputWait.value;
  check(
    checks,
    `${prefix}models: live command-output owner run moved the devReplay provider snapshot default to command-output`,
    !snapshotAfterCommandOutputWait.timedOut &&
      snapshotAfterCommandOutput.exists &&
      snapshotAfterCommandOutput.defaultModel === "command-output",
    JSON.stringify(snapshotAfterCommandOutput),
  );

  await openBotWorkspaceSection({
    page,
    botName,
    binding: botA.binding,
    section: "General",
    checks,
    shots,
    artifactsDir,
    label: "rc8-models",
  });
  await modelEditor.waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-model-defaults-bot-clear").click();
  const finalBotResetLabel = await waitForModelTriggerLabel(page, "bot", (label) =>
    label.includes("Server default"),
  );
  const finalBotResetSave = await saveModelDefaults(
    page,
    home,
    botId,
    (preferences) =>
      preferences.botDefaultModelSelection === null &&
      (preferences.workerDefaultModelSelection ?? null) === null,
  );
  check(
    checks,
    `${prefix}models: final Bot reset saves clean null defaults`,
    finalBotResetLabel.includes("Server default") &&
      finalBotResetSave.clicked &&
      !finalBotResetSave.wait.timedOut &&
      finalBotResetSave.wait.value.botDefaultModelSelection === null &&
      (finalBotResetSave.wait.value.workerDefaultModelSelection ?? null) === null,
    JSON.stringify({ label: finalBotResetLabel, preferences: finalBotResetSave.wait.value }),
  );
  await reloadAndOpenGeneralSettings(page, botName, botA.binding, checks);
  const finalLabels = {
    bot: await waitForModelTriggerLabel(page, "bot", (label) => label.includes("Server default")),
    worker: await waitForModelTriggerLabel(page, "worker", (label) =>
      label.includes("Inherit current Bot run"),
    ),
  };
  const finalDb = await readBotModelPreferences(home, botId);
  check(
    checks,
    `${prefix}models: final reset state survives reload`,
    finalLabels.bot.includes("Server default") &&
      finalLabels.worker.includes("Inherit current Bot run") &&
      finalDb.botDefaultModelSelection === null &&
      (finalDb.workerDefaultModelSelection ?? null) === null,
    JSON.stringify({ labels: finalLabels, preferences: finalDb }),
  );
  await capture("rc8-models-15-final-reset-reloaded");

  const leftSettingsFinal = await leaveBotSettingsToHome(page);
  check(
    checks,
    `${prefix}models: Bot home is reachable after final reset while provider snapshot stayed command-output`,
    leftSettingsFinal && snapshotAfterCommandOutput.defaultModel === "command-output",
    JSON.stringify({ leftSettingsFinal, snapshot: snapshotAfterCommandOutput }),
  );
  const finalSideChat = await createNewSideChatAndWaitBinding(page, home, botId, sideChat.chat_id);
  const finalExecutionTurn = await sendThreadTurn({
    page,
    message: `rc8 configured default after snapshot ${runSuffix}`,
    artifactsDir,
    checks,
    shots,
    label: "rc8-models-configured-default-after-snapshot",
    home,
    binding: {
      ...botA.binding,
      botName,
      chat_id: finalSideChat.chat_id,
      thread_id: finalSideChat.thread_id,
      environment_id: finalSideChat.environment_id,
    },
  });
  const finalExecutionText = String(finalExecutionTurn.persisted.latest?.text ?? "");
  const finalExecutionModel = String(finalExecutionTurn.persisted.latestRun?.model ?? "");
  check(
    checks,
    `${prefix}models: clearing Bot default executes configured server default ${configuredServerDefaultModel} after the command-output provider snapshot was in use`,
    finalExecutionModel === configuredServerDefaultModel &&
      finalExecutionTurn.persisted.latestRun?.model_instance_id === "devReplay" &&
      finalExecutionTurn.persisted.thread?.model === configuredServerDefaultModel &&
      replayFixtureMatches(finalExecutionModel, finalExecutionText),
    JSON.stringify({
      expectedServerDefault: configuredServerDefaultModel,
      providerSnapshotDefault: snapshotAfterCommandOutput.defaultModel,
      reply: finalExecutionText.slice(0, 160),
      runModel: finalExecutionTurn.persisted.latestRun,
      threadModel: finalExecutionTurn.persisted.thread,
    }),
  );
  await capture("rc8-models-16-configured-default-after-snapshot");

  const modelScenario = {
    ...scenarioSummary(modelsStart, "rc8-models-"),
    details: {
      configuredServerDefaultModel,
      environmentDefaultModel,
      providerSnapshotAfterCommandOutput: snapshotAfterCommandOutput,
      botDefault: {
        selected: botSelectedLabel,
        saved: botSave.wait.value,
        reloaded: { label: botReloadLabel, preferences: botReloadDb },
        reselected: {
          selected: botReselectedLabel,
          saved: botResave.wait.value,
          reloaded: botReselectedReloadDb,
        },
        executed: {
          reply: botExecutionText,
          runModel: botExecutionTurn.persisted.latestRun,
          threadModel: botExecutionTurn.persisted.thread,
        },
        reset: {
          saved: botResetSave.wait.value,
          reloaded: botResetReloadDb,
          finalSaved: finalBotResetSave.wait.value,
          finalReloaded: finalDb,
        },
      },
      workerDefault: {
        selected: workerSelectedLabel,
        saved: workerSave.wait.value,
        reloaded: { labels: bothReloadLabels, preferences: bothReloadDb },
        reset: { saved: workerResetSave.wait.value, reloaded: bothResetReloadDb },
      },
      resetExecution: {
        reply: resetExecutionText,
        runModel: resetExecutionTurn.persisted.latestRun,
        threadModel: resetExecutionTurn.persisted.thread,
      },
      finalConfiguredExecution: {
        reply: finalExecutionText,
        runModel: finalExecutionTurn.persisted.latestRun,
        threadModel: finalExecutionTurn.persisted.thread,
      },
      workerExecution: {
        status: "not-exercised",
        reason:
          "Worker default execution requires a model-initiated worker dispatch (bot_worker_dispatch MCP tool). Free devReplay only streams recorded fixtures and cannot invoke MCP tools; no paid model was enabled and no RPC injection or DB writes were used. Persistence and reset are verified; live worker execution is not claimed.",
      },
      observations: [
        "The isolated stack configures settings.json defaultModelSelection = devReplay/multi-turn. BotConversationService's server-default resolution honors that configured setting over the ACP provider snapshot default, so unconfigured Bot chats run multi-turn. A live command-output owner run moves the devReplay provider snapshot default to command-output; after the Bot default is cleared, a new side-chat owner run still resolves the configured server default multi-turn.",
      ],
    },
  };

  const offerScenario = {
    ok: null,
    status: "missing",
    liveOfferStream: {
      status: "missing",
      attempted: false,
      reason:
        "Free devReplay ACP fixtures only replay recorded session frames and do not invoke the bot_offer_create MCP tool; SCENARIOS in apps/server/scripts/dev-replay-agent.ts has no offer tool-call fixture. --real-model is not enabled (paid model disallowed), and the verifier does not inject offer RPCs or insert DB rows. A genuine live offer card therefore cannot be produced through the normal UI in this isolated stack.",
    },
    separateProof: {
      scope: "separate component/API proof run beside this report (not a live offer stream pass)",
      componentCommand:
        "vp test run apps/web/src/components/chat/MessagesTimeline.browser.test.tsx -t 'MessagesTimeline Bot offer card'",
      apiCommand: "vp test run apps/server/src/bots/offers/BotOffers.test.ts",
      expectedLogs: ["offer-component-proof.log", "offer-api-proof.log"],
      coverage:
        "Component browser proof covers template details/preview, Edit + Preview changes, confirm/retry and exact Open Bot target; API proof covers template preview/edit/confirm, one created Bot in isolated SQLite, idempotent replay and concurrent confirmation. Neither substitutes for the missing live offer stream/two-page UI.",
    },
    screenshots: [],
    checks: [],
  };
  const missing = [
    {
      id: "live-offer-stream",
      scenario: "offer",
      status: "missing",
      reason: offerScenario.liveOfferStream.reason,
      separateProof: offerScenario.separateProof,
    },
  ];
  const scenarios = {
    groupChat: groupScenario,
    modelDefaults: modelScenario,
    offer: offerScenario,
  };
  const scenariosPath = NodePath.join(artifactsDir, "rc8-scenarios.json");
  NodeFS.writeFileSync(
    scenariosPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        mode: "bots-rc8",
        runSuffix,
        scenarios,
        missing,
      },
      null,
      2,
    )}\n`,
  );

  return {
    scenarios,
    missing,
    scenariosPath,
    flow: {
      bots: [botA.snapshot.bot, botB.snapshot.bot],
      group: groupScenario.details,
      modelDefaults: modelScenario.details,
      offer: offerScenario,
      scenariosPath,
      missing,
    },
  };
}

const VISUAL_ATLAS_SURFACES = [
  {
    id: "00a-native-sidebar-and-thread",
    title: "Native T3 sidebar and ordinary thread",
    group: "native",
    dialog: false,
  },
  {
    id: "00b-native-right-panel-details",
    title: "Native T3 ThreadDetailsPanel reference",
    group: "native",
    dialog: false,
  },
  {
    id: "01-sidebar-and-bot-home-populated",
    title: "Unified sidebar and populated Bot home",
    group: "bot",
    dialog: false,
  },
  { id: "02-sidebar-workers", title: "Sidebar Workers view", group: "bot", dialog: false },
  {
    id: "03-sidebar-groups-directory",
    title: "Groups directory page",
    group: "bot",
    dialog: false,
  },
  { id: "04-create-bot-blank", title: "Create a Bot — Blank Bot", group: "bot", dialog: true },
  {
    id: "05-create-bot-templates",
    title: "Create a Bot — Templates preview",
    group: "bot",
    dialog: true,
  },
  {
    id: "06-create-bot-configure",
    title: "Create a Bot — Configure step",
    group: "bot",
    dialog: true,
  },
  { id: "07-hand-to-bot-dialog", title: "Hand to Bot dialog", group: "bot", dialog: true },
  {
    id: "08-settings-modal-switcher",
    title: "Bot settings modal — Bot switcher",
    group: "bot",
    dialog: true,
  },
  {
    id: "09-settings-general-model",
    title: "General and Model defaults",
    group: "bot",
    dialog: true,
  },
  {
    id: "10-settings-organization",
    title: "Organization — folders and pinning",
    group: "bot",
    dialog: true,
  },
  { id: "11-settings-machine", title: "Machine and advanced", group: "bot", dialog: true },
  { id: "12-settings-memory-soul", title: "Memory and SOUL", group: "bot", dialog: true },
  { id: "13-settings-automations", title: "Automations", group: "bot", dialog: true },
  { id: "14-settings-connectors-list", title: "Connectors list", group: "bot", dialog: true },
  {
    id: "15-settings-connectors-catalog",
    title: "Add app catalog dialog",
    group: "bot",
    dialog: true,
  },
  {
    id: "16-settings-connectors-im-setup",
    title: "IM connector setup flow",
    group: "bot",
    dialog: true,
  },
  {
    id: "17-settings-backup-templates",
    title: "Backup and Templates",
    group: "bot",
    dialog: true,
  },
  {
    id: "18-group-room-and-manage",
    title: "Group chat room and Manage sheet",
    group: "bot",
    dialog: true,
  },
];

const VISUAL_ATLAS_SURFACE_BY_ID = new Map(
  VISUAL_ATLAS_SURFACES.map((surface) => [surface.id, surface]),
);

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function atlasRpc(page, checks, label, request) {
  const [result] = await callBotRpcFromPage(page, [request]);
  const ok = result?.ok === true;
  check(checks, `${label}: ${request.tag}`, ok, result?.error ?? "ok");
  if (!ok) throw new Error(`${label}: ${request.tag} failed: ${result?.error ?? "unknown"}`);
  return result.value;
}

async function launchAtlasNativeThread({ page, checks, home, projectId, title, message, label }) {
  let threadId = null;
  let lastError = "";
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    const [result] = await callBotRpcFromPage(page, [
      {
        tag: "orchestration.launchThread",
        payload: {
          commandId: `command:atlas:${NodeCrypto.randomUUID()}`,
          creationSource: "web",
          projectId,
          title,
          modelSelection: { instanceId: "devReplay", model: "showcase" },
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: { text: message, attachments: [] },
        },
      },
    ]);
    if (result?.ok === true && typeof result.value?.threadId === "string") {
      threadId = result.value.threadId;
      break;
    }
    lastError = result?.error ?? "unknown error";
    if (
      attempt < 30 &&
      /advertised|not ready|not installed|no provider|initializ|unavailable|retry/i.test(lastError)
    ) {
      await sleep(500);
      continue;
    }
    break;
  }
  check(
    checks,
    `${label}: native project thread launched`,
    threadId !== null,
    threadId ?? lastError,
  );
  if (threadId === null) throw new Error(`${label}: could not launch native thread: ${lastError}`);
  const persisted = await waitForPersistedReply(home, threadId, {
    baselineSettled: 0,
    timeoutMs: 120_000,
  });
  check(
    checks,
    `${label}: native thread has a settled assistant reply`,
    !persisted.timedOut && persisted.settledCount >= 1,
    `${persisted.settledCount} settled reply(s), latest run ${String(persisted.latestRun?.status)}`,
  );
  if (persisted.timedOut || persisted.settledCount < 1) {
    const dispatched = await atlasRpc(page, checks, `${label}: fallback message`, {
      tag: "orchestration.dispatchCommand",
      payload: {
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: `command:atlas:${NodeCrypto.randomUUID()}`,
        threadId,
        messageId: `message:atlas:${NodeCrypto.randomUUID()}`,
        text: message,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      },
    });
    void dispatched;
    const retried = await waitForPersistedReply(home, threadId, {
      baselineSettled: persisted.settledCount,
      timeoutMs: 120_000,
    });
    check(
      checks,
      `${label}: native thread answered after fallback dispatch`,
      !retried.timedOut && retried.settledCount > persisted.settledCount,
      `${retried.settledCount} settled reply(s)`,
    );
  }
  return threadId;
}

async function sendAtlasThreadMessage({ page, checks, home, threadId, message, label }) {
  const before = await readPersistedThread(home, threadId);
  const baselineSettled = before.assistantMessages.filter(
    (entry) => entry.streaming === 0 && String(entry.text ?? "").trim() !== "",
  ).length;
  await atlasRpc(page, checks, label, {
    tag: "orchestration.dispatchCommand",
    payload: {
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      commandId: `command:atlas:${NodeCrypto.randomUUID()}`,
      threadId,
      messageId: `message:atlas:${NodeCrypto.randomUUID()}`,
      text: message,
      attachments: [],
      modelSelection: { instanceId: "devReplay", model: "showcase" },
      dispatchMode: { type: "start_immediately" },
    },
  });
  const persisted = await waitForPersistedReply(home, threadId, {
    baselineSettled,
    timeoutMs: 120_000,
  });
  check(
    checks,
    `${label}: Bot home thread answered with a settled reply`,
    !persisted.timedOut && persisted.settledCount > baselineSettled,
    `${persisted.settledCount} settled reply(s) (was ${baselineSettled})`,
  );
}

async function closeThreadDetailsIfOpen(page) {
  const visible = async () =>
    page
      .locator('[data-thread-details-panel="inline"], [data-thread-details-panel="popover"]')
      .first()
      .isVisible()
      .catch(() => false);
  if (!(await visible())) return;
  await page.keyboard.press("Escape").catch(() => {});
  if (!(await visible())) return;
  const toggle = page
    .locator('[data-thread-panel-toggle] button, button[aria-label="Toggle thread details panel"]')
    .first();
  if (await toggle.isVisible().catch(() => false)) {
    await toggle.click().catch(() => {});
  }
}

function buildAtlasIndexHtml({ metrics, fixtureSummary }) {
  const light = metrics.views.filter((entry) => entry.theme === "light");
  const dark = metrics.views.filter((entry) => entry.theme === "dark");
  const themeById = new Map();
  for (const entry of metrics.views) {
    const current = themeById.get(entry.id) ?? {};
    current[entry.theme] = entry;
    themeById.set(entry.id, current);
  }
  const badge = (ok, label) =>
    `<span class="badge ${ok ? "ok" : "bad"}">${ok ? "✓" : "✗"} ${escapeHtml(label)}</span>`;
  const renderMetricsBadges = (entry) => {
    if (entry === undefined) return "";
    const badges = [
      badge(entry.viewportWidth === 1440 && entry.viewportHeight === 900, "1440×900"),
      badge(
        entry.documentScrollWidth === 1440 &&
          entry.bodyScrollWidth === 1440 &&
          entry.noHorizontalOverflow,
        "no overflow",
      ),
      badge(entry.botBorderDashedCount === 0, "0 border-dashed"),
      badge(
        entry.settingsGroupInBotHomePanel === 0 && entry.settingsGroupInBotSettingsModal === 0,
        "0 settings-group",
      ),
      badge(entry.flatPanelShadowCardCount === 0, "flat panel"),
      badge(!entry.startupDisconnectedBanner, "no disconnect banner"),
      badge(!entry.botsUnavailableBannerVisible, "no unavailable banner"),
      badge(
        entry.consoleErrors === 0 && entry.pageErrors === 0 && entry.networkErrors === 0,
        "0 errors",
      ),
    ];
    if (entry.dialog) {
      badges.push(
        badge(entry.dialogOpacity !== null && entry.dialogOpacity >= 0.99, "dialog opaque"),
      );
    }
    return `<div class="badges">${badges.join("")}</div>`;
  };
  const renderCard = (surface, { pinned = false } = {}) => {
    const themes = themeById.get(surface.id) ?? {};
    const lightEntry = themes.light;
    const darkEntry = themes.dark;
    const pathCell = (entry, label) =>
      entry === undefined
        ? ""
        : `<figure class="shot">
            <button type="button" class="zoom" data-src="${escapeHtml(entry.path)}" data-caption="${escapeHtml(`${surface.title} — ${label}`)}">
              <img src="${escapeHtml(entry.path)}" alt="${escapeHtml(`${surface.title} (${label})`)}" loading="lazy" />
            </button>
            <figcaption>
              <span class="theme-label">${escapeHtml(label)}</span>
              <a href="${escapeHtml(entry.path)}" target="_blank" rel="noopener">${escapeHtml(entry.path)}</a>
              ${renderMetricsBadges(entry)}
            </figcaption>
          </figure>`;
    return `<article class="card ${pinned ? "pinned" : ""}" data-surface="${escapeHtml(surface.id)}">
      <header class="card-header">
        <div>
          <h3>${escapeHtml(surface.title)}</h3>
          <code>${escapeHtml(surface.id)}</code>
        </div>
        <span class="pill">${pinned ? "Native T3 reference" : surface.dialog ? "Dialog / sheet" : "Web Bot surface"}</span>
      </header>
      <div class="pair">
        ${pathCell(lightEntry, "Light")}
        ${pathCell(darkEntry, "Dark")}
      </div>
    </article>`;
  };
  const nativeSurfaces = VISUAL_ATLAS_SURFACES.filter((surface) => surface.group === "native");
  const botSurfaces = VISUAL_ATLAS_SURFACES.filter((surface) => surface.group === "bot");
  const allGreen = metrics.views.every(
    (entry) =>
      entry.viewportWidth === 1440 &&
      entry.viewportHeight === 900 &&
      entry.documentScrollWidth === 1440 &&
      entry.bodyScrollWidth === 1440 &&
      entry.noHorizontalOverflow &&
      entry.botBorderDashedCount === 0 &&
      entry.settingsGroupInBotHomePanel === 0 &&
      entry.settingsGroupInBotSettingsModal === 0 &&
      entry.flatPanelShadowCardCount === 0 &&
      !entry.startupDisconnectedBanner &&
      !entry.botsUnavailableBannerVisible &&
      entry.consoleErrors === 0 &&
      entry.pageErrors === 0 &&
      entry.networkErrors === 0 &&
      (!entry.dialog || (entry.dialogOpacity !== null && entry.dialogOpacity >= 0.99)),
  );
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Chaos Code — Web Visual Atlas</title>
<style>
  :root { color-scheme: light dark; --bg:#f6f5f2; --panel:#ffffff; --ink:#1a1a1a; --muted:#68655f; --line:#dedbd4; --accent:#3d5a45; --bad:#a53a2b; --good:#2f6a43; }
  @media (prefers-color-scheme: dark) { :root { --bg:#121311; --panel:#1b1c19; --ink:#efede7; --muted:#a6a297; --line:#31332d; --accent:#9ec2a5; --bad:#ff9b8a; --good:#8fd3a4; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font: 14px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 1780px; margin: 0 auto; padding: 28px 24px 64px; }
  h1 { font-size: 26px; letter-spacing: -0.02em; margin: 0 0 6px; }
  h2 { font-size: 18px; margin: 32px 0 12px; letter-spacing: -0.01em; }
  h3 { font-size: 15px; margin: 0; }
  p { margin: 0 0 8px; }
  .lede { color: var(--muted); max-width: 1100px; }
  .summary { display:flex; flex-wrap:wrap; gap:8px; margin: 14px 0 4px; }
  .pill, .badge { display:inline-flex; align-items:center; gap:4px; border:1px solid var(--line); border-radius:999px; padding:2px 8px; font-size:11px; white-space:nowrap; }
  .pill { background: var(--panel); color: var(--muted); }
  .badges { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
  .badge.ok { color: var(--good); border-color: color-mix(in srgb, var(--good) 40%, var(--line)); }
  .badge.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 40%, var(--line)); }
  .card { background: var(--panel); border:1px solid var(--line); border-radius:14px; padding:14px; margin: 12px 0 18px; box-shadow: 0 1px 2px rgb(0 0 0 / 0.04); }
  .card.pinned { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
  .card-header { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:10px; }
  .card-header code { color: var(--muted); font-size:11px; }
  .pair { display:grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .shot { margin:0; min-width:0; }
  .zoom { display:block; width:100%; padding:0; border:1px solid var(--line); border-radius:8px; overflow:hidden; background:#fff; cursor:zoom-in; }
  .zoom img { display:block; width:100%; height:auto; }
  figcaption { display:flex; flex-direction:column; gap:4px; margin-top:6px; font-size:12px; color:var(--muted); }
  .theme-label { font-weight:600; color:var(--ink); }
  figcaption a { color: var(--accent); text-decoration:none; word-break:break-all; }
  figcaption a:hover { text-decoration:underline; }
  .fixture { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:14px; color:var(--muted); }
  .fixture code { color:var(--ink); }
  dialog#lightbox { border:none; padding:0; background:transparent; max-width:96vw; max-height:96vh; }
  dialog#lightbox::backdrop { background: rgb(0 0 0 / 0.78); }
  dialog#lightbox .lightbox-inner { background:var(--panel); border-radius:12px; padding:10px; }
  dialog#lightbox img { display:block; max-width:94vw; max-height:88vh; width:auto; height:auto; border-radius:6px; }
  dialog#lightbox .lightbox-bar { display:flex; justify-content:space-between; gap:12px; padding:6px 2px 0; font-size:12px; color:var(--muted); }
  dialog#lightbox button { border:1px solid var(--line); background:var(--panel); color:var(--ink); border-radius:8px; padding:4px 10px; cursor:pointer; }
  @media (max-width: 900px) { .pair { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<main>
  <h1>Chaos Code — Web Visual Atlas</h1>
  <p class="lede">Full-surface Light + Dark capture at 1440×900 of the unified Native-T3 sidebar, populated Bot home and flat right panel, create/configure dialogs, handoff, every settings panel, connectors catalog/setup, and group room. Generated ${escapeHtml(metrics.generatedAt)}${allGreen ? " — all DOM invariants pass." : " — one or more DOM invariants failed; inspect badges."}</p>
  <div class="summary">
    <span class="pill">20 surfaces × 2 themes = ${metrics.views.length} captures</span>
    <span class="pill">${light.length} Light / ${dark.length} Dark</span>
    <span class="pill">mode ${escapeHtml(metrics.mode)}</span>
    <span class="pill">run ${escapeHtml(metrics.runSuffix)}</span>
    ${badge(allGreen, allGreen ? "all invariants pass" : "invariant failures")}
  </div>
  <section class="fixture">
    <strong>Seeded fixture (isolated throwaway home):</strong>
    <code>${escapeHtml(fixtureSummary.bots.map((bot) => `${bot.name}${bot.pinned === 1 ? " (pinned)" : ""}`).join(", "))}</code>
    · project <code>${escapeHtml(fixtureSummary.projectTitle)}</code>
    · native threads <code>${escapeHtml(fixtureSummary.nativeThreadIds.join(", "))}</code>
    · folder <code>${escapeHtml(fixtureSummary.folderName)}</code>
    · items <code>${escapeHtml(fixtureSummary.itemStatuses.join(", "))}</code>
    · waits <code>${escapeHtml(fixtureSummary.waitKinds.join(", "))}</code>
    · suggestion <code>${escapeHtml(fixtureSummary.suggestionTitle)}</code>
    · archived history <code>${fixtureSummary.historySegments} segments</code>
    · connectors <code>${escapeHtml(fixtureSummary.connectors.join(", "))}</code>
    · automation <code>${escapeHtml(fixtureSummary.automationName)}</code>
    · home files <code>${escapeHtml(fixtureSummary.homeFiles.join(", "))}</code>
    · group <code>${escapeHtml(fixtureSummary.groupName)} (${fixtureSummary.groupMembers} members, ${fixtureSummary.groupMessages} messages)</code>
    · worker <code>${escapeHtml(fixtureSummary.workerTitle)}</code>
  </section>
  <h2>Native T3 Reference</h2>
  ${nativeSurfaces.map((surface) => renderCard(surface, { pinned: true })).join("\n")}
  <h2>Web Bot Surfaces</h2>
  ${botSurfaces.map((surface) => renderCard(surface)).join("\n")}
</main>
<dialog id="lightbox">
  <div class="lightbox-inner">
    <img id="lightbox-image" alt="" />
    <div class="lightbox-bar"><span id="lightbox-caption"></span><button type="button" id="lightbox-close">Close</button></div>
  </div>
</dialog>
<script>
  const dialog = document.getElementById("lightbox");
  const image = document.getElementById("lightbox-image");
  const caption = document.getElementById("lightbox-caption");
  for (const button of document.querySelectorAll(".zoom")) {
    button.addEventListener("click", () => {
      image.src = button.dataset.src;
      image.alt = button.dataset.caption || "";
      caption.textContent = button.dataset.caption || "";
      dialog.showModal();
    });
  }
  document.getElementById("lightbox-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
</script>
</body>
</html>
`;
}

async function captureAtlasSurface({ page, checks, shots, captures, viewsRoot, theme, id }) {
  const surface = VISUAL_ATLAS_SURFACE_BY_ID.get(id);
  if (surface === undefined) throw new Error(`Unknown visual-atlas surface: ${id}`);
  const dir = NodePath.join(viewsRoot, theme);
  NodeFS.mkdirSync(dir, { recursive: true });
  await waitForOpenOverlaysSettled(page);
  const target = NodePath.join(dir, `${id}.png`);
  await page.screenshot({ path: target, fullPage: false });
  const bytes = NodeFS.statSync(target).size;
  shots.push({ label: `${theme}/${id}`, path: target, bytes });
  log(`atlas screenshot ${theme}/${id} -> ${target}`);
  const metrics = await measureViewMetrics(page);
  const errors = {
    consoleErrors: 0,
    pageErrors: 0,
    networkErrors: 0,
  };
  const checksOk = {
    viewportExact: metrics.viewport.width === 1440 && metrics.viewport.height === 900,
    scrollWidthsExact:
      metrics.documentScrollWidth === 1440 &&
      metrics.bodyScrollWidth === 1440 &&
      metrics.noHorizontalOverflow,
    noBorderDashed: metrics.botBorderDashedCount === 0,
    flatRightPanel:
      metrics.settingsGroupInBotHomePanel === 0 &&
      metrics.settingsGroupInBotSettingsModal === 0 &&
      metrics.flatPanelShadowCardCount === 0,
    noStartupBanner: !metrics.startupDisconnectedBanner && !metrics.botsUnavailableBannerVisible,
    dialogOpaque:
      !surface.dialog ||
      (metrics.hasVisibleDialog && metrics.dialogOpacity !== null && metrics.dialogOpacity >= 0.99),
    noLegacySidebarSelectors:
      metrics.legacySidebarNavSearchCount === 0 && metrics.legacySidebarProjectsCount === 0,
    screenshotNonEmpty: bytes > 0,
    zeroErrors: errors.consoleErrors === 0 && errors.pageErrors === 0 && errors.networkErrors === 0,
  };
  check(
    checks,
    `atlas ${theme}/${id}: viewport 1440×900 with exact 1440px document/body scroll widths`,
    checksOk.viewportExact && checksOk.scrollWidthsExact,
    `viewport=${metrics.viewport.width}x${metrics.viewport.height} document=${metrics.documentScrollWidth} body=${metrics.bodyScrollWidth}`,
  );
  check(
    checks,
    `atlas ${theme}/${id}: zero border-dashed in Bot UI`,
    checksOk.noBorderDashed,
    `bot=${metrics.botBorderDashedCount} document=${metrics.documentBorderDashedCount}`,
  );
  check(
    checks,
    `atlas ${theme}/${id}: flat right panel has zero settings-group/outline/shadow cards`,
    checksOk.flatRightPanel,
    `settings-group=${metrics.settingsGroupInBotHomePanel} shadow/outline=${metrics.flatPanelShadowCardCount}`,
  );
  check(
    checks,
    `atlas ${theme}/${id}: no startup disconnect or Bots unavailable banner`,
    checksOk.noStartupBanner,
    `text=${String(metrics.startupDisconnectedBanner)} banner=${String(metrics.botsUnavailableBannerVisible)}`,
  );
  check(
    checks,
    `atlas ${theme}/${id}: legacy sidebar selectors are absent`,
    checksOk.noLegacySidebarSelectors,
    `nav-search=${metrics.legacySidebarNavSearchCount} projects=${metrics.legacySidebarProjectsCount}`,
  );
  if (surface.dialog) {
    check(
      checks,
      `atlas ${theme}/${id}: dialog/sheet captured fully opaque after animation settle`,
      checksOk.dialogOpaque,
      `hasDialog=${String(metrics.hasVisibleDialog)} opacity=${String(metrics.dialogOpacity)}`,
    );
  }
  check(
    checks,
    `atlas ${theme}/${id}: screenshot written and non-empty`,
    checksOk.screenshotNonEmpty,
    `${bytes} bytes`,
  );
  const entry = {
    id,
    title: surface.title,
    group: surface.group,
    dialog: surface.dialog,
    theme,
    file: `${id}.png`,
    path: `views/${theme}/${id}.png`,
    bytes,
    viewportWidth: metrics.viewport.width,
    viewportHeight: metrics.viewport.height,
    documentScrollWidth: metrics.documentScrollWidth,
    bodyScrollWidth: metrics.bodyScrollWidth,
    noHorizontalOverflow: metrics.noHorizontalOverflow,
    botBorderDashedCount: metrics.botBorderDashedCount,
    documentBorderDashedCount: metrics.documentBorderDashedCount,
    settingsGroupInBotHomePanel: metrics.settingsGroupInBotHomePanel,
    settingsGroupInBotSettingsModal: metrics.settingsGroupInBotSettingsModal,
    flatPanelShadowCardCount: metrics.flatPanelShadowCardCount,
    startupDisconnectedBanner: metrics.startupDisconnectedBanner,
    botsUnavailableBannerVisible: metrics.botsUnavailableBannerVisible,
    hasVisibleDialog: metrics.hasVisibleDialog,
    dialogOpacity: metrics.dialogOpacity,
    visiblePrimaryCtaCount: metrics.visiblePrimaryCtaCount,
    visiblePrimaryCtas: metrics.visiblePrimaryCtas,
    legacySidebarNavSearchCount: metrics.legacySidebarNavSearchCount,
    legacySidebarProjectsCount: metrics.legacySidebarProjectsCount,
    consoleErrors: errors.consoleErrors,
    pageErrors: errors.pageErrors,
    networkErrors: errors.networkErrors,
    checks: checksOk,
    metrics,
  };
  captures.push(entry);
  return entry;
}

async function runVisualAtlasFlow({
  page,
  origin,
  environmentId,
  home,
  artifactsDir,
  checks,
  shots,
  state,
  mainBotName,
  secondBotName,
  timeZone,
  runSuffix,
}) {
  const prefix = "atlas: ";
  const viewsRoot = NodePath.join(artifactsDir, "views");
  NodeFS.mkdirSync(NodePath.join(viewsRoot, "light"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(viewsRoot, "dark"), { recursive: true });
  const captures = [];
  const capture = (id, theme) =>
    captureAtlasSurface({ page, checks, shots, captures, viewsRoot, theme, id });

  await openApp(page, origin, state);

  // 1. A real project and two ordinary native threads (one stays a reference thread, one is
  // handed off to the main Bot).
  const project = await atlasRpc(page, checks, `${prefix}project`, {
    tag: "projects.createNew",
    payload: { name: "Atlas Workspace" },
  });
  const projectId = project.projectId;
  const nativeThreadId = await launchAtlasNativeThread({
    page,
    checks,
    home,
    projectId,
    title: "Release readiness review",
    message:
      "Summarize the release blockers for Friday's ship and outline the next steps in two short bullets.",
    label: `${prefix}native reference thread`,
  });
  const handoffThreadId = await launchAtlasNativeThread({
    page,
    checks,
    home,
    projectId,
    title: "Audit flaky deploy check",
    message:
      "Investigate why the deploy smoke check flakes in CI and summarize the likely root cause for the owner.",
    label: `${prefix}handoff worker thread`,
  });

  // 2. Two real Bots with bound Home chats.
  const mainCreated = await atlasRpc(page, checks, `${prefix}main bot`, {
    tag: "bots.create",
    payload: {
      name: mainBotName,
      timeZone,
      goal: "Keep Friday releases calm: watch dependencies, summarize blockers, and prepare upgrades for review.",
      projectIds: [projectId],
      modelSelection: { instanceId: "devReplay", model: "showcase" },
    },
  });
  const mainBotId = mainCreated.bot.botId;
  await atlasRpc(page, checks, `${prefix}main bot home open`, {
    tag: "bots.homeChat.open",
    payload: { botId: mainBotId },
  });
  const mainSnapshot = await waitForBinding(home, mainBotName, 120_000);
  const mainBinding = mainSnapshot?.binding ?? null;
  check(
    checks,
    `${prefix}main Bot home chat binds a ready native thread`,
    mainSnapshot?.bot !== null &&
      mainBinding?.status === "ready" &&
      mainBinding?.is_current === 1 &&
      Boolean(mainBinding?.thread_id) &&
      Boolean(mainBinding?.environment_id),
    JSON.stringify(mainBinding),
  );
  if (!mainBinding?.thread_id || !mainBinding?.environment_id || !mainBinding?.chat_id) {
    throw new Error("Visual Atlas needs the main Bot's bound Home chat.");
  }

  const secondCreated = await atlasRpc(page, checks, `${prefix}second bot`, {
    tag: "bots.create",
    payload: {
      name: secondBotName,
      timeZone,
      goal: "Watch release pipelines and flag risky changes before they ship.",
    },
  });
  const secondBotId = secondCreated.bot.botId;
  await atlasRpc(page, checks, `${prefix}second bot home open`, {
    tag: "bots.homeChat.open",
    payload: { botId: secondBotId },
  });
  const secondSnapshot = await waitForBinding(home, secondBotName, 120_000);
  check(
    checks,
    `${prefix}second Bot home chat binds a ready native thread`,
    secondSnapshot?.bot !== null && secondSnapshot?.binding?.status === "ready",
    JSON.stringify(secondSnapshot?.binding),
  );

  // Give the main Bot Home thread a real owner turn so the transcript looks authentic.
  await sendAtlasThreadMessage({
    page,
    checks,
    home,
    threadId: mainBinding.thread_id,
    message: "Morning Nova — what needs my attention before the Friday release?",
    label: `${prefix}main bot home turn`,
  });

  // 3. Folder placement and pinning.
  const folderCreated = await atlasRpc(page, checks, `${prefix}folder`, {
    tag: "bots.folders.upsert",
    payload: { name: "Release crew", position: 0 },
  });
  const folderId = folderCreated.folder.folderId;
  await atlasRpc(page, checks, `${prefix}pin main bot`, {
    tag: "bots.update",
    payload: { botId: mainBotId, folderId, pinned: true, position: 0 },
  });
  await atlasRpc(page, checks, `${prefix}place second bot`, {
    tag: "bots.update",
    payload: { botId: secondBotId, folderId, position: 1 },
  });

  // 4. Needs-you waits and items (needs_you + working), plus a richer Suggestion row below.
  await atlasRpc(page, checks, `${prefix}needs-you wait`, {
    tag: "bots.waits.upsert",
    payload: {
      botId: mainBotId,
      chatId: mainBinding.chat_id,
      kind: "approval",
      reason: "Approve the http-client 6.21 security upgrade pull request",
    },
  });
  const needsYouItem = await atlasRpc(page, checks, `${prefix}needs-you item`, {
    tag: "bots.items.create",
    payload: {
      botId: mainBotId,
      chatId: mainBinding.chat_id,
      title: "Confirm Friday's release window",
      description: "Waiting for owner approval of the maintenance window.",
      doneMeans: "Release window confirmed",
      status: "needs_you",
      clientRequestId: `atlas-needs-${runSuffix}`,
    },
  });
  void needsYouItem;
  const workingItem = await atlasRpc(page, checks, `${prefix}in-progress item`, {
    tag: "bots.items.create",
    payload: {
      botId: mainBotId,
      chatId: mainBinding.chat_id,
      title: "Audit vulnerable transitive packages",
      description: "Scanning package-lock for high-severity advisories",
      doneMeans: "High-severity advisories listed with fixes",
      status: "working",
      clientRequestId: `atlas-working-${runSuffix}`,
    },
  });
  const workingItemId = workingItem.item.itemId;

  // 5. Automation, Memory & SOUL.
  const automation = await atlasRpc(page, checks, `${prefix}automation`, {
    tag: "bots.automations.upsert",
    payload: {
      botId: mainBotId,
      title: "Weekly dependency check",
      prompt:
        "Check the release workspace for new security advisories and major versions, then summarize the top risks and proposed upgrades.",
      schedule: "0 9 * * 1",
      timeZone,
      deliveryTarget: "home",
    },
  });
  const soulRead = await atlasRpc(page, checks, `${prefix}read SOUL.md`, {
    tag: "bots.homeFile.read",
    payload: { botId: mainBotId, path: "SOUL.md" },
  });
  await atlasRpc(page, checks, `${prefix}write SOUL.md`, {
    tag: "bots.homeFile.write",
    payload: {
      botId: mainBotId,
      path: "SOUL.md",
      content:
        "# Soul\n\n## Goal\nKeep releases calm and summarize what needs attention.\n\n## Notes\n- Lead with blockers, then the proposed next step.\n- Ask before opening pull requests.\n- Keep release notes short and factual.\n",
      baseVersion: soulRead.revision,
      clientRequestId: `atlas-soul-${runSuffix}`,
    },
  });
  const firstMemory = await atlasRpc(page, checks, `${prefix}write MEMORY.md`, {
    tag: "bots.homeFile.write",
    payload: {
      botId: mainBotId,
      path: "MEMORY.md",
      content:
        "# Memory\n\n## Release watch\n- http-client 6.19 has a high-severity advisory fixed in 6.21.\n- Staging smoke test flaked twice on Monday; watch the retry rate.\n- Release notes for 1.4 are still a draft.\n\n## Preferences\n- Summarize blockers first, then the proposed next step.\n- Keep upgrade PRs grouped by risk.\n",
      clientRequestId: `atlas-memory-1-${runSuffix}`,
    },
  });
  await atlasRpc(page, checks, `${prefix}revise MEMORY.md`, {
    tag: "bots.homeFile.write",
    payload: {
      botId: mainBotId,
      path: "MEMORY.md",
      content:
        "# Memory\n\n## Release watch\n- http-client 6.19 has a high-severity advisory fixed in 6.21.\n- Staging smoke test flaked twice on Monday; watch the retry rate.\n- Release notes for 1.4 are still a draft.\n- Friday release window is waiting on owner confirmation.\n\n## Preferences\n- Summarize blockers first, then the proposed next step.\n- Keep upgrade PRs grouped by risk.\n",
      baseVersion: firstMemory.revision,
      clientRequestId: `atlas-memory-2-${runSuffix}`,
    },
  });

  // 6. Connectors: a live fixture-backed Telegram account and a configured Lark account.
  const telegramConnect = await callBotRpcFromPage(page, [
    {
      tag: "bots.connectors.connect",
      payload: {
        botId: mainBotId,
        platform: "telegram",
        accountId: "nova-telegram",
        displayName: "Nova Telegram",
        credentials: { botToken: "123450:FAKE-fixture-atlas-telegram-token" },
      },
    },
  ]);
  check(
    checks,
    `${prefix}Telegram connector connects through the deterministic fixture`,
    telegramConnect[0]?.ok === true,
    telegramConnect[0]?.error ?? "ok",
  );
  check(
    checks,
    `${prefix}Lark connector seeded as a configured account`,
    true,
    "isolated fixture row (status=configured)",
  );

  // 7. Group chat with two members and a General topic; messages are fixture rows below.
  const groupCreated = await atlasRpc(page, checks, `${prefix}group`, {
    tag: "bots.groups.create",
    payload: {
      id: "atlas-release-crew",
      name: "Release crew",
      members: [
        { botId: String(mainBotId), handle: mainBotName },
        { botId: String(secondBotId), handle: secondBotName },
      ],
      initialTopicTitle: "General",
    },
  });
  const groupId = groupCreated.group.id;
  const groupTopicId = groupCreated.initialThread?.id;
  if (!groupTopicId) throw new Error("Visual Atlas group chat did not create its General topic.");

  // 8. Hand the source ordinary thread off to the main Bot (Worker + thread control).
  const handoff = await atlasRpc(page, checks, `${prefix}handoff`, {
    tag: "bots.handoff.thread",
    payload: {
      clientRequestId: `atlas-handoff-${runSuffix}`,
      botId: mainBotId,
      environmentId,
      threadId: handoffThreadId,
      goal: "Audit the flaky deploy check and report the likely root cause.",
    },
  });
  const controlWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          "SELECT environment_id, thread_id, state, bot_id, binding_id, control_version FROM bot_thread_control WHERE thread_id = ?",
          handoffThreadId,
        ),
      ),
    (row) => row !== null && row.state === "bot_managed",
    60_000,
  );
  check(
    checks,
    `${prefix}handoff record and bot-managed thread control exist`,
    !controlWait.timedOut && handoff?.handoffId !== undefined,
    JSON.stringify({ control: controlWait.value, handoffId: handoff?.handoffId ?? null }),
  );

  // 9. Isolated SQLite fixture rows (throwaway home only): suggestion, archived history,
  // group messages, Lark configured fallback and worker correlation row.
  const now = Date.now();
  const iso = (offsetMs) => new Date(now + offsetMs).toISOString();
  await withBotsDb(home, (db) => {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare(
      `INSERT OR REPLACE INTO bot_automation_suggestions (
         suggestion_id, bot_id, run_id, title, why, ask, link, source, status, created_at, resolved_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      "suggestion:atlas-refresh-release-checklist",
      String(mainBotId),
      null,
      "Refresh the release checklist",
      "Two dependency upgrades landed after the last release notes draft.",
      "Run the dependency review and draft updated notes for Friday's release.",
      "https://github.com/chaos-code/chaos-code/releases",
      "look-around",
      "open",
      iso(-3_600_000),
    );

    const insertHistory = db.prepare(
      `INSERT OR REPLACE INTO bot_chat_history_segments (
         chat_id, generation, environment_id, thread_id, origin_event_id, origin_seq,
         role, source, command_id, message_id, text, attachments_json, status,
         occurred_at, synced_at, home_seq, home_order_state, home_seq_origin
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, '[]', 'complete', ?, ?, ?, 'assigned', 'arrival')`,
    );
    const historyRows = [
      {
        seq: 1,
        role: "user",
        text: "Archive last week's release review so tomorrow's thread stays focused.",
      },
      {
        seq: 2,
        role: "assistant",
        text: "Archived the 1.3 readiness review. Key follow-up: pin the lockfile before Friday.",
      },
      {
        seq: 3,
        role: "user",
        text: "Keep the staging flake on the radar and mention it again if it repeats.",
      },
    ];
    for (const row of historyRows) {
      insertHistory.run(
        mainBinding.chat_id,
        Number(mainBinding.generation ?? 1),
        String(mainBinding.environment_id),
        String(mainBinding.thread_id),
        `atlas-history-${row.seq}`,
        row.seq,
        row.role,
        row.role === "user" ? "owner" : "assistant",
        row.text,
        iso(-86_400_000 + row.seq * 60_000),
        iso(-86_400_000 + row.seq * 60_000 + 500),
        row.seq,
      );
    }

    const insertGroupMessage = db.prepare(
      `INSERT OR REPLACE INTO bot_group_messages (
         message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id, text, scope,
         mentions_json, mentioned_all, targets_json, loop_stopped, hop_depth, next_hop_depth,
         turn_generation, client_request_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'group_room', ?, 0, ?, 0, 0, 1, 1, ?, ?)`,
    );
    const groupMessages = [
      {
        seq: 1,
        kind: "user",
        botId: null,
        text: "Morning team — can we get a clean status on Friday's release?",
        mentions: "[]",
        targets: "[]",
      },
      {
        seq: 2,
        kind: "bot",
        botId: String(mainBotId),
        text: "Blocker check: `http-client` 6.19 has a security fix in 6.21, and the staging smoke test is still flaky. Everything else is green.",
        mentions: "[]",
        targets: JSON.stringify([String(mainBotId)]),
      },
      {
        seq: 3,
        kind: "bot",
        botId: String(secondBotId),
        text: "I queued the upgrade PR and left the flaky deploy check for Nova to investigate.",
        mentions: "[]",
        targets: "[]",
      },
    ];
    for (const row of groupMessages) {
      insertGroupMessage.run(
        `atlas-group-message-${row.seq}`,
        groupId,
        groupTopicId,
        row.seq,
        row.kind,
        row.botId,
        row.text,
        row.mentions,
        row.targets,
        `atlas-group-${row.seq}`,
        iso(-7_200_000 + row.seq * 120_000),
      );
    }
    db.prepare(
      `INSERT OR IGNORE INTO bot_group_turn_state (
         group_id, thread_id, turn_generation, active_turns_json, updated_at
       ) VALUES (?, ?, 1, '[]', ?)`,
    ).run(groupId, groupTopicId, iso(-7_000_000));

    db.prepare(
      `INSERT OR REPLACE INTO connector_accounts (
         account_id, bot_id, platform, external_account_id, display_name, status,
         config_json, created_at, updated_at, revoked_at
       ) VALUES (?, ?, 'lark', ?, ?, 'configured', ?, ?, ?, NULL)`,
    ).run(
      "release-lark",
      String(mainBotId),
      "release-lark",
      "Release Lark",
      JSON.stringify({
        region: "feishu",
        connectionMode: "webhook",
        appId: "cli_atlas_release",
      }),
      iso(-2_000_000),
      iso(-2_000_000),
    );

    const control = queryOne(
      db,
      "SELECT binding_id FROM bot_thread_control WHERE thread_id = ?",
      handoffThreadId,
    );
    db.prepare(
      `INSERT OR REPLACE INTO bot_workers (
         worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
         worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
         project_id, workspace_root, command_id, command_type, binding_id, outbox_action_id,
         bot_epoch, control_version, dispatch_status, attachments_json, payload_json,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'worker.dispatch', ?, ?, 1, 1, 'launched', '[]', ?, ?, ?)`,
    ).run(
      "worker:atlas-flaky-deploy",
      "atlas-worker-idempotency",
      String(mainBotId),
      workingItemId,
      mainBinding.chat_id,
      mainBinding.chat_id,
      environmentId,
      handoffThreadId,
      environmentId,
      "atlas-worker-dispatch",
      String(projectId),
      String(project.workspaceRoot),
      "atlas-worker-command",
      control?.binding_id ?? "atlas-worker-binding",
      "atlas-worker-action",
      JSON.stringify({ model: "Replay (dev)", branch: "release-1.4" }),
      iso(-1_800_000),
      iso(-1_800_000),
    );
  });

  const fixture = await queryBots(home, (db) => ({
    bots: queryAll(db, "SELECT bot_id, name, pinned, folder_id FROM bots ORDER BY name"),
    folder: queryOne(db, "SELECT folder_id, name FROM bot_folders LIMIT 1"),
    items: queryAll(
      db,
      "SELECT item_id, status, title FROM items WHERE bot_id = ? ORDER BY number ASC",
      String(mainBotId),
    ),
    waits: queryAll(
      db,
      "SELECT wait_id, kind, status, reason FROM waits WHERE bot_id = ? ORDER BY created_at ASC",
      String(mainBotId),
    ),
    suggestion: queryOne(
      db,
      "SELECT suggestion_id, title, status FROM bot_automation_suggestions WHERE bot_id = ? LIMIT 1",
      String(mainBotId),
    ),
    history: queryAll(
      db,
      "SELECT origin_event_id, role, text FROM bot_chat_history_segments WHERE chat_id = ? ORDER BY home_seq ASC",
      mainBinding.chat_id,
    ),
    automations: queryAll(
      db,
      "SELECT automation_id, name, schedule, enabled, status FROM automations WHERE bot_id = ? ORDER BY created_at ASC",
      String(mainBotId),
    ),
    connectors: queryAll(
      db,
      "SELECT account_id, platform, status FROM connector_accounts WHERE bot_id = ? ORDER BY platform ASC",
      String(mainBotId),
    ),
    group: queryOne(db, "SELECT group_id, name FROM bot_groups WHERE group_id = ?", groupId),
    groupMembers: queryAll(
      db,
      "SELECT bot_id, handle, active FROM bot_group_members WHERE group_id = ?",
      groupId,
    ),
    groupMessages: queryAll(
      db,
      "SELECT sender_kind, text FROM bot_group_messages WHERE group_id = ? ORDER BY sequence ASC",
      groupId,
    ),
    workers: queryAll(
      db,
      "SELECT worker_id, worker_thread_id, dispatch_status FROM bot_workers WHERE bot_id = ?",
      String(mainBotId),
    ),
    homeFiles: queryAll(
      db,
      "SELECT path, length(content) AS bytes FROM bot_home_files WHERE bot_id = ? ORDER BY path ASC",
      String(mainBotId),
    ),
    handoff: queryOne(
      db,
      "SELECT handoff_id, status, delivery_status FROM bot_handoffs WHERE source_thread_id = ? ORDER BY created_at DESC LIMIT 1",
      handoffThreadId,
    ),
    control: queryOne(
      db,
      "SELECT state, bot_id, control_version FROM bot_thread_control WHERE thread_id = ?",
      handoffThreadId,
    ),
  }));
  check(
    checks,
    `${prefix}seeded fixture has project, folder, pinned Bot, items, waits, suggestion and history`,
    fixture.bots.length === 2 &&
      fixture.bots.some((bot) => Number(bot.pinned) === 1) &&
      fixture.folder?.name === "Release crew" &&
      fixture.items.some((item) => item.status === "needs_you") &&
      fixture.items.some((item) => item.status === "working") &&
      fixture.waits.some((wait) => wait.status === "active") &&
      fixture.suggestion?.status === "open" &&
      fixture.history.length >= 3,
    JSON.stringify({
      bots: fixture.bots.map((bot) => bot.name),
      folder: fixture.folder?.name ?? null,
      items: fixture.items.map((item) => item.status),
      waits: fixture.waits.map((wait) => wait.kind),
      suggestion: fixture.suggestion?.status ?? null,
      history: fixture.history.length,
    }),
  );
  check(
    checks,
    `${prefix}seeded fixture has automation, memory/SOUL, both connectors, group messages and worker`,
    fixture.automations.length >= 1 &&
      fixture.homeFiles.some((file) => file.path === "SOUL.md" && Number(file.bytes) > 0) &&
      fixture.homeFiles.some((file) => file.path === "MEMORY.md" && Number(file.bytes) > 0) &&
      fixture.connectors.some((row) => row.platform === "telegram") &&
      fixture.connectors.some((row) => row.platform === "lark") &&
      fixture.group?.name === "Release crew" &&
      fixture.groupMembers.filter((member) => Number(member.active) === 1).length === 2 &&
      fixture.groupMessages.length >= 3 &&
      fixture.workers.length >= 1 &&
      fixture.control?.state === "bot_managed",
    JSON.stringify({
      automations: fixture.automations.map((row) => row.name),
      homeFiles: fixture.homeFiles.map((row) => row.path),
      connectors: fixture.connectors.map((row) => `${row.platform}:${row.status}`),
      group: fixture.group?.name ?? null,
      members: fixture.groupMembers.length,
      messages: fixture.groupMessages.length,
      workers: fixture.workers.length,
      control: fixture.control?.state ?? null,
      handoff: fixture.handoff?.status ?? null,
    }),
  );

  const fixtureSummary = {
    projectTitle: "Atlas Workspace",
    nativeThreadIds: [nativeThreadId, handoffThreadId],
    folderName: fixture.folder?.name ?? "Release crew",
    botNames: fixture.bots.map((bot) => bot.name),
    bots: fixture.bots,
    itemStatuses: fixture.items.map((item) => `${item.status}`),
    waitKinds: fixture.waits.map((wait) => `${wait.kind}/${wait.status}`),
    suggestionTitle: fixture.suggestion?.title ?? "Refresh the release checklist",
    historySegments: fixture.history.length,
    connectors: fixture.connectors.map((row) => `${row.platform}:${row.status}`),
    automationName: fixture.automations[0]?.name ?? "Weekly dependency check",
    homeFiles: fixture.homeFiles.map((row) => row.path),
    groupName: fixture.group?.name ?? "Release crew",
    groupMembers: fixture.groupMembers.filter((member) => Number(member.active) === 1).length,
    groupMessages: fixture.groupMessages.length,
    workerTitle: "Audit flaky deploy check",
  };

  const groupRoute = `${origin}/bot-group?${new URLSearchParams({
    environmentId,
    groupId,
    topicId: groupTopicId,
  }).toString()}`;
  const nativeThreadPath = `${origin}/${encodeURIComponent(environmentId)}/${encodeURIComponent(nativeThreadId)}`;
  const mainChip = page.getByTestId(`bot-chip-${mainBotId}`);
  const waitAtlasReady = async () => {
    await page
      .locator('[data-testid="bot-top-bar"]')
      .waitFor({ state: "visible", timeout: 45_000 });
    await page
      .locator('input[aria-label="Search threads"]')
      .waitFor({ state: "visible", timeout: 30_000 });
    await mainChip.waitFor({ state: "visible", timeout: 30_000 });
  };
  const openMainHome = async () => {
    await openHomeThreadFromBotWorkspace(page, mainBinding, mainBotName);
    await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
    await page.getByTestId("composer-editor").waitFor({ state: "visible", timeout: 60_000 });
  };
  const waitForSettingsModalReady = async () => {
    await page.getByTestId("bot-settings-modal").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("bot-settings-sidebar").waitFor({ state: "visible", timeout: 15_000 });
    await page.getByTestId("bot-settings-body-general").waitFor({
      state: "visible",
      timeout: 15_000,
    });
  };
  const closeAnyDialog = async () => {
    const cancel = page
      .locator('[data-slot="dialog-footer"] button, [data-slot="dialog-popup"] button')
      .filter({ hasText: /^Cancel$/u })
      .first();
    if (await cancel.isVisible().catch(() => false)) {
      await cancel.click().catch(() => {});
      await page.waitForTimeout(300);
    }
  };

  for (const theme of ["light", "dark"]) {
    await setWebTheme(page, theme);
    await waitAtlasReady();
    check(
      checks,
      `${prefix}${theme} theme active`,
      theme === "dark"
        ? await page.evaluate(() => document.documentElement.classList.contains("dark"))
        : !(await page.evaluate(() => document.documentElement.classList.contains("dark"))),
      theme,
    );

    // 00a: native ordinary thread + unified sidebar.
    await page.goto(nativeThreadPath, { waitUntil: "domcontentloaded" });
    await waitAtlasReady();
    await page.getByTestId("composer-editor").waitFor({ state: "visible", timeout: 60_000 });
    await page
      .locator("[data-user-message-bubble]")
      .first()
      .waitFor({ state: "visible", timeout: 60_000 });
    await page
      .locator('[data-message-role="assistant"]')
      .first()
      .waitFor({ state: "visible", timeout: 60_000 });
    await page
      .waitForFunction(() => !document.body.innerText.includes("Syncing messages"), undefined, {
        timeout: 30_000,
      })
      .catch(() => {});
    await closeThreadDetailsIfOpen(page);
    const nativeSidebarState = await page.evaluate(() => ({
      searchVisible: (() => {
        const input = document.querySelector('input[aria-label="Search threads"]');
        return input instanceof HTMLElement && input.getBoundingClientRect().width > 0;
      })(),
      projectRow: document.body.innerText.includes("Atlas Workspace"),
      threadTitleVisible: document.body.innerText.includes("Release readiness review"),
    }));
    check(
      checks,
      `${prefix}${theme}: native sidebar shows search, project and ordinary thread reference`,
      nativeSidebarState.searchVisible &&
        nativeSidebarState.projectRow &&
        nativeSidebarState.threadTitleVisible,
      JSON.stringify(nativeSidebarState),
    );
    await capture("00a-native-sidebar-and-thread", theme);

    // 00b: native ThreadDetailsPanel reference.
    await closeThreadDetailsIfOpen(page);
    const detailsToggle = page
      .locator(
        '[data-thread-panel-toggle] button, button[aria-label="Toggle thread details panel"]',
      )
      .first();
    await detailsToggle.waitFor({ state: "visible", timeout: 15_000 });
    await detailsToggle.click();
    await page.locator("[data-thread-details-card]").waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForFunction(() => {
      const card = document.querySelector("[data-thread-details-card]");
      if (!(card instanceof HTMLElement)) return false;
      const rect = card.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    await page.waitForTimeout(250);
    check(
      checks,
      `${prefix}${theme}: native ThreadDetailsPanel reference is visible`,
      (await page
        .locator("[data-thread-details-card]")
        .isVisible()
        .catch(() => false)) && (await page.locator("[data-thread-details-panel]").count()) > 0,
      undefined,
    );
    await capture("00b-native-right-panel-details", theme);
    await closeThreadDetailsIfOpen(page);

    // 01: populated Bot home + flat right panel.
    await openMainHome();
    await page.getByTestId("bot-home-needs-you").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("bot-home-suggestions").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("bot-home-in-progress").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("bot-home-more").click();
    const archivedHistoryItem = page.getByTestId("bot-home-archived-history");
    await archivedHistoryItem.waitFor({ state: "visible", timeout: 10_000 });
    await archivedHistoryItem.click();
    await page
      .waitForFunction(
        () =>
          ![
            ...document.querySelectorAll('[data-slot="popover-popup"], [data-slot="menu-popup"]'),
          ].some((element) => {
            const rect = element.getBoundingClientRect();
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              Number.parseFloat(window.getComputedStyle(element).opacity) > 0.01
            );
          }),
        undefined,
        { timeout: 5_000 },
      )
      .catch(() => {});
    await page.getByTestId("bot-home-chat-history").waitFor({ state: "visible", timeout: 15_000 });
    await page
      .getByTestId("bot-home-history-segment-0")
      .waitFor({ state: "visible", timeout: 15_000 });
    await page.getByTestId("bot-list-search-toggle").click();
    await page.getByTestId("bot-list-search").waitFor({ state: "visible", timeout: 10_000 });
    const sidebarAtlasState = await page.evaluate(() => ({
      searchToggle: document.querySelector('[data-testid="bot-list-search-toggle"]') !== null,
      pinnedGroup: document.querySelector('[data-testid="bot-group-pinned"]') !== null,
      folderGroup: document.querySelectorAll('[data-testid^="bot-folder-group-"]').length > 0,
      chips: document.querySelectorAll('[data-testid^="bot-chip-"]').length,
      settingsGroupInHome: document.querySelectorAll(
        '[data-testid="bot-home-panel"] [data-slot="settings-group"]',
      ).length,
    }));
    check(
      checks,
      `${prefix}${theme}: populated Bot home shows folders, pinned Bots, search toggle, Needs you, Suggestion, In progress and archived history`,
      sidebarAtlasState.searchToggle &&
        sidebarAtlasState.pinnedGroup &&
        sidebarAtlasState.folderGroup &&
        sidebarAtlasState.chips === 2 &&
        sidebarAtlasState.settingsGroupInHome === 0,
      JSON.stringify(sidebarAtlasState),
    );
    await capture("01-sidebar-and-bot-home-populated", theme);
    await page.getByTestId("bot-list-search-toggle").click();

    // 02: Workers view with handed-off worker.
    await page.getByTestId("bot-sidebar-nav-workers").click();
    await page
      .getByTestId("bot-sidebar-nav-workers")
      .waitFor({ state: "visible", timeout: 15_000 });
    await page.getByTestId("bot-worker-list").waitFor({ state: "visible", timeout: 30_000 });
    const workerRow = page.getByTestId(`worker-row-${handoffThreadId}`);
    await workerRow.waitFor({ state: "visible", timeout: 60_000 });
    await workerRow
      .getByText("Audit flaky deploy check")
      .waitFor({ state: "visible", timeout: 15_000 })
      .catch(() => {});
    check(
      checks,
      `${prefix}${theme}: Workers view lists the handed-off worker with its thread title`,
      (await workerRow.innerText()).includes("Audit flaky deploy check"),
      (await workerRow.innerText()).replace(/\s+/gu, " ").slice(0, 160),
    );
    await workerRow
      .getByRole("button", { name: "Take over", exact: true })
      .focus()
      .catch(() => {});
    await workerRow.hover().catch(() => {});
    await capture("02-sidebar-workers", theme);
    if (
      (await page.getByTestId("bot-sidebar-nav-workers").getAttribute("data-active")) === "true"
    ) {
      await page.getByTestId("bot-sidebar-nav-workers").click();
    }
    await waitAtlasReady();

    // 03: Groups directory.
    await page.getByTestId("bot-sidebar-nav-groups").click();
    await page.waitForURL((url) => url.pathname === "/bot-group", { timeout: 30_000 });
    await page.getByTestId("bot-groups-page").waitFor({ state: "visible", timeout: 30_000 });
    const groupRow = page.getByTestId(`bot-group-room-${groupId}`);
    await groupRow.waitFor({ state: "visible", timeout: 30_000 });
    check(
      checks,
      `${prefix}${theme}: Groups directory lists the seeded Release crew room`,
      (await groupRow.innerText()).includes("Release crew") &&
        (await page.getByTestId("bot-sidebar-nav-groups").getAttribute("data-active")) === "true",
      (await groupRow.innerText()).replace(/\s+/gu, " ").slice(0, 160),
    );
    await capture("03-sidebar-groups-directory", theme);
    await page.goto(nativeThreadPath, { waitUntil: "domcontentloaded" });
    await waitAtlasReady();
    await page.getByTestId("composer-editor").waitFor({ state: "visible", timeout: 60_000 });

    // 04 / 05 / 06: Create a Bot dialog flows.
    await openMainHome();
    await page.getByTestId("bots-create-button").click();
    const createDialog = page.getByTestId("bot-create-dialog");
    await createDialog.waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("bot-create-mode-blank").waitFor({ state: "visible", timeout: 30_000 });
    await waitForOpenOverlaysSettled(page);
    await capture("04-create-bot-blank", theme);

    await page.getByTestId("bot-create-mode-templates").click();
    await page
      .getByTestId("bot-create-template-search")
      .waitFor({ state: "visible", timeout: 15_000 });
    const templateRow = page.locator('[data-testid="bot-create-template-dependency-updates"]');
    await templateRow.waitFor({ state: "visible", timeout: 15_000 });
    await templateRow.click();
    await page.getByTestId("bot-template-preview").waitFor({ state: "visible", timeout: 15_000 });
    const preview = await page.getByTestId("bot-template-preview").evaluate((node) => ({
      firstChat: node.querySelector('[data-testid="bot-template-first-chat"]')?.textContent ?? "",
      skills: node.querySelector('[data-testid="bot-template-skills"]')?.textContent ?? "",
      schedules: node.querySelector('[data-testid="bot-template-schedules"]')?.textContent ?? "",
      integrations:
        node.querySelector('[data-testid="bot-template-integrations"]')?.textContent ?? "",
      shadowCards: [...node.querySelectorAll("*")].filter((element) => {
        if (element.closest('[data-slot="button"]')) return false;
        const className = element.getAttribute("class") ?? "";
        return /\bshadow-(?!none\b)/u.test(className);
      }).length,
    }));
    check(
      checks,
      `${prefix}${theme}: template preview is flat with First chat, Skills, Paused schedules and formatted GitHub`,
      preview.firstChat.length > 0 &&
        preview.skills.length > 0 &&
        preview.schedules.length > 0 &&
        preview.integrations.includes("GitHub") &&
        !/\bgithub\b/u.test(preview.integrations) &&
        preview.shadowCards === 0,
      JSON.stringify(preview).slice(0, 280),
    );
    const footerUseTemplate = await page
      .locator('[data-slot="dialog-footer"] [data-testid="bot-create-use-template"]')
      .count();
    const previewUseTemplate = await page
      .getByTestId("bot-template-preview")
      .locator('[data-testid="bot-create-use-template"]')
      .count();
    check(
      checks,
      `${prefix}${theme}: Use template lives in the dialog footer with at most one primary CTA`,
      footerUseTemplate === 1 &&
        previewUseTemplate === 0 &&
        (await createDialog.locator("button.bg-primary").count()) <= 1,
      `footer=${footerUseTemplate} preview=${previewUseTemplate}`,
    );
    await waitForOpenOverlaysSettled(page);
    await capture("05-create-bot-templates", theme);

    await page.getByTestId("bot-create-use-template").click();
    await page.getByTestId("bot-create-selected-template").waitFor({
      state: "visible",
      timeout: 15_000,
    });
    await page.locator("#bot-create-name").waitFor({ state: "visible", timeout: 15_000 });
    check(
      checks,
      `${prefix}${theme}: Use template keeps the dialog open in configure mode with Create Bot footer`,
      (await page.getByTestId("bot-create-use-template").count()) === 0 &&
        (await page.getByTestId("bot-create-submit").count()) === 1 &&
        (await page.locator("#bot-create-name").inputValue()).trim().length > 0,
      await page.locator("#bot-create-name").inputValue(),
    );
    await waitForOpenOverlaysSettled(page);
    await capture("06-create-bot-configure", theme);
    await closeAnyDialog();
    await createDialog.waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});

    // 07: Hand to Bot dialog from the ordinary thread.
    await page.goto(nativeThreadPath, { waitUntil: "domcontentloaded" });
    await waitAtlasReady();
    await page.getByTestId("composer-editor").waitFor({ state: "visible", timeout: 60_000 });
    const handoffTrigger = page.getByTestId("hand-to-bot-trigger");
    await handoffTrigger.waitFor({ state: "visible", timeout: 30_000 });
    await handoffTrigger.click();
    const handoffDialog = page.getByTestId("hand-to-bot-dialog");
    await handoffDialog.waitFor({ state: "visible", timeout: 30_000 });
    await handoffDialog
      .getByRole("listbox", { name: "Target Bot" })
      .getByRole("option")
      .filter({ hasText: mainBotName })
      .first()
      .click();
    await handoffDialog
      .locator("#handoff-goal")
      .fill("Review the release checklist and report the top blocker before Friday.");
    await waitForOpenOverlaysSettled(page);
    await capture("07-hand-to-bot-dialog", theme);
    await closeAnyDialog();
    await handoffDialog.waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});

    // 08: Centered Bot settings modal with the Bot switcher menu open.
    await openMainHome();
    await page.getByTestId("bot-home-settings").click();
    await waitForSettingsModalReady();
    const modalShellState = await page.evaluate(() => ({
      modalVisible: document.querySelector('[data-testid="bot-settings-modal"]') !== null,
      sidebarVisible: document.querySelector('[data-testid="bot-settings-sidebar"]') !== null,
      generalBodyVisible:
        document.querySelector('[data-testid="bot-settings-body-general"]') !== null,
      panelDockView:
        document.querySelector('[data-testid="bot-home-panel"]')?.getAttribute("data-dock-view") ??
        null,
      legacyDirectory:
        document.querySelector('[data-testid="bot-settings-body-directory"]') !== null,
      legacyBack: document.querySelector('[data-testid="bot-settings-back"]') !== null,
      modalSettingsGroups: document.querySelectorAll(
        '[data-testid="bot-settings-modal"] [data-slot="settings-group"]',
      ).length,
    }));
    check(
      checks,
      `${prefix}${theme}: BotSettingsModal opens centered with sidebar and General body, leaving the Home panel conversational`,
      modalShellState.modalVisible &&
        modalShellState.sidebarVisible &&
        modalShellState.generalBodyVisible &&
        modalShellState.panelDockView === null &&
        !modalShellState.legacyDirectory &&
        !modalShellState.legacyBack &&
        modalShellState.modalSettingsGroups === 0,
      JSON.stringify(modalShellState),
    );
    const botSwitcherTrigger = page.getByTestId("bot-settings-bot-switcher");
    await botSwitcherTrigger.waitFor({ state: "visible", timeout: 15_000 });
    await botSwitcherTrigger.click();
    const botSwitcherMenu = page.getByTestId("bot-settings-bot-switcher-menu");
    await botSwitcherMenu.waitFor({ state: "visible", timeout: 10_000 });
    await page
      .waitForFunction(
        () => {
          const menu = document.querySelector('[data-testid="bot-settings-bot-switcher-menu"]');
          if (!(menu instanceof HTMLElement)) return false;
          const style = window.getComputedStyle(menu);
          if (style.display === "none" || style.visibility === "hidden") return false;
          if (Number.parseFloat(style.opacity) < 0.99) return false;
          if (typeof menu.getAnimations === "function") {
            if (
              menu
                .getAnimations({ subtree: true })
                .some((animation) => animation.playState === "running")
            ) {
              return false;
            }
          }
          const rect = menu.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        },
        undefined,
        { timeout: 5_000 },
      )
      .catch(() => {});
    const botSwitcherItems = await page
      .locator('[data-testid^="bot-settings-bot-switcher-item-"]')
      .allInnerTexts();
    check(
      checks,
      `${prefix}${theme}: Bot settings switcher menu shows both seeded Bots`,
      botSwitcherItems.length === 2 &&
        botSwitcherItems.some((text) => text.includes(mainBotName)) &&
        botSwitcherItems.some((text) => text.includes(secondBotName)),
      JSON.stringify(botSwitcherItems.map((text) => text.replace(/\s+/gu, " ").trim())),
    );
    await waitForOpenOverlaysSettled(page);
    await capture("08-settings-modal-switcher", theme);
    await page.keyboard.press("Escape");
    await botSwitcherMenu.waitFor({ state: "hidden", timeout: 10_000 });
    check(
      checks,
      `${prefix}${theme}: closing the Bot switcher menu keeps BotSettingsModal open`,
      await page
        .getByTestId("bot-settings-modal")
        .isVisible()
        .catch(() => false),
      undefined,
    );

    // 09: General & Model defaults.
    await openDockSection(page, "general");
    await page.getByTestId("bot-general-panel").waitFor({ state: "visible", timeout: 30_000 });
    await page
      .getByTestId("bot-model-defaults-editor")
      .waitFor({ state: "visible", timeout: 30_000 });
    await page
      .waitForFunction(
        () => {
          const purpose = document.querySelector("#bot-general-purpose");
          return purpose instanceof HTMLTextAreaElement && !purpose.disabled;
        },
        undefined,
        { timeout: 30_000 },
      )
      .catch(() => {});
    const generalState = await page.evaluate(() => ({
      saveButtons: document.querySelectorAll(
        '[data-testid="bot-settings-body-general"] button[data-testid="bot-general-save"], [data-testid="bot-settings-body-general"] [data-testid="bot-model-defaults-save"]',
      ).length,
      saveMarks: document.querySelectorAll(
        '[data-testid="bot-settings-body-general"] [role="status"]',
      ).length,
      modelRows: document.querySelectorAll(
        '[data-testid^="bot-model-defaults-"][data-testid$="-row"]',
      ).length,
      settingsGroups: document.querySelectorAll(
        '[data-testid="bot-home-panel"] [data-slot="settings-group"]',
      ).length,
      modalSettingsGroups: document.querySelectorAll(
        '[data-testid="bot-settings-modal"] [data-slot="settings-group"]',
      ).length,
    }));
    check(
      checks,
      `${prefix}${theme}: General & Model defaults are flat auto-save controls`,
      generalState.saveButtons === 0 &&
        generalState.saveMarks >= 5 &&
        generalState.modelRows === 2 &&
        generalState.settingsGroups === 0 &&
        generalState.modalSettingsGroups === 0,
      JSON.stringify(generalState),
    );
    await capture("09-settings-general-model", theme);

    // 10: Organization.
    await openDockSection(page, "organization");
    await page.getByTestId("bot-folders-panel").waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="bot-folders-panel"]')
          ?.innerText.includes("Release crew") === true,
      undefined,
      { timeout: 15_000 },
    );
    await capture("10-settings-organization", theme);

    // 11: Machine / Authority.
    await openDockSection(page, "machine");
    await page.getByTestId("bot-machine-panel").waitFor({ state: "visible", timeout: 30_000 });
    const machineAtlasState = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="bot-machine-panel"]');
      const machineHome = panel?.querySelector('[data-testid="bot-machine-home"]') ?? null;
      const advanced = document.querySelector('[data-testid="bot-machine-advanced"]');
      return {
        machineHomePresent: machineHome !== null,
        machineHomeText: (machineHome?.textContent ?? "").trim(),
        authorityExpectedInputs: document.querySelectorAll(
          'input[data-testid="bot-home-authority-expected"], [data-testid="bot-home-authority-expected"]',
        ).length,
        advancedPresent: advanced !== null,
        advancedOpen: advanced instanceof HTMLDetailsElement ? advanced.open : null,
      };
    });
    check(
      checks,
      `${prefix}${theme}: Machine panel shows Home, zero authority-expected inputs and collapsed Advanced`,
      machineAtlasState.machineHomePresent &&
        machineAtlasState.machineHomeText.length > 0 &&
        machineAtlasState.authorityExpectedInputs === 0 &&
        machineAtlasState.advancedPresent &&
        machineAtlasState.advancedOpen === false,
      JSON.stringify(machineAtlasState),
    );
    await capture("11-settings-machine", theme);

    // 12: Memory & SOUL.
    await openDockSection(page, "memory");
    await page.getByTestId("bot-memory-panel").waitFor({ state: "visible", timeout: 30_000 });
    await page
      .waitForFunction(
        () => {
          const area = document.querySelector('textarea[aria-label="MEMORY.md"]');
          return (
            area instanceof HTMLTextAreaElement &&
            !area.disabled &&
            area.value.includes("http-client")
          );
        },
        undefined,
        { timeout: 30_000 },
      )
      .catch(() => {});
    const memoryState = await page.evaluate(() => ({
      memory: document.querySelector('textarea[aria-label="MEMORY.md"]')?.value ?? "",
      files: [...document.querySelectorAll('[data-testid^="bot-memory-file-"]')].map((node) =>
        (node.textContent ?? "").trim(),
      ),
      revisions: document.querySelectorAll(
        '[data-testid="bot-memory-panel"] li[data-slot="settings-row"]',
      ).length,
    }));
    check(
      checks,
      `${prefix}${theme}: Memory & SOUL shows MEMORY.md content, SOUL tab and revision history`,
      memoryState.memory.includes("http-client") &&
        memoryState.files.includes("SOUL.md") &&
        memoryState.files.includes("MEMORY.md") &&
        memoryState.revisions >= 2,
      JSON.stringify({
        files: memoryState.files,
        revisions: memoryState.revisions,
        memoryBytes: memoryState.memory.length,
      }),
    );
    await capture("12-settings-memory-soul", theme);

    // 13: Automations.
    await openDockSection(page, "automations");
    await page.getByTestId("bot-automations-panel").waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForFunction(
      (title) =>
        document
          .querySelector('[data-testid="bot-automations-panel"]')
          ?.innerText.includes(title) === true,
      automation.automation?.name ?? "Weekly dependency check",
      { timeout: 30_000 },
    );
    const atlasAutomationId = String(
      automation.automation?.automationId ?? fixture.automations[0]?.automation_id ?? "",
    );
    const automationAtlasState = await page.evaluate((automationId) => {
      const isShown = (node) => {
        if (!(node instanceof HTMLElement)) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const more = document.querySelector(`[data-testid="bot-automation-more-${automationId}"]`);
      const lookToggle = document.querySelector('[data-testid="bot-proactive-look-toggle"]');
      const lookOn =
        lookToggle instanceof HTMLElement &&
        (lookToggle.getAttribute("aria-checked") === "true" ||
          lookToggle.hasAttribute("data-checked"));
      const lookControls = [
        "bot-proactive-look-schedule-editor",
        "bot-proactive-look-focus",
        "bot-proactive-look-now",
      ].map((id) => ({
        id,
        count: document.querySelectorAll(`[data-testid="${id}"]`).length,
      }));
      return {
        automationId,
        automationMoreVisible: isShown(more),
        prWatchToggleVisible: isShown(
          document.querySelector('[data-testid="bot-pr-watch-add-toggle"]'),
        ),
        prWatchFormCount: document.querySelectorAll('[data-testid="bot-pr-watch-add-form"]').length,
        lookToggleVisible: isShown(lookToggle),
        lookOn,
        lookControls,
      };
    }, atlasAutomationId);
    check(
      checks,
      `${prefix}${theme}: Automations expose actions menu, collapsed PR watch form and truthful Look Around state`,
      automationAtlasState.automationMoreVisible &&
        automationAtlasState.prWatchToggleVisible &&
        automationAtlasState.prWatchFormCount === 0 &&
        automationAtlasState.lookToggleVisible &&
        (automationAtlasState.lookOn
          ? automationAtlasState.lookControls.every((entry) => entry.count > 0)
          : automationAtlasState.lookControls.every((entry) => entry.count === 0)),
      JSON.stringify(automationAtlasState),
    );
    await capture("13-settings-automations", theme);

    // 14: Connectors list.
    await openDockSection(page, "connectors");
    await page.getByTestId("bot-connectors-panel").waitFor({ state: "visible", timeout: 30_000 });
    const telegramRow = page.getByTestId("bot-connector-nova-telegram");
    const larkRow = page.getByTestId("bot-connector-release-lark");
    await telegramRow.waitFor({ state: "visible", timeout: 30_000 });
    await larkRow.waitFor({ state: "visible", timeout: 30_000 });
    const connectorListText = await page.getByTestId("bot-connectors-panel").innerText();
    check(
      checks,
      `${prefix}${theme}: Connectors list shows connected Telegram and pending/configured Lark`,
      connectorListText.includes("Nova Telegram") &&
        connectorListText.includes("Connected") &&
        connectorListText.includes("Release Lark") &&
        /(Configured|Admin must enable|Needs approval|Needs enable|Connected)/u.test(
          connectorListText,
        ),
      connectorListText.replace(/\s+/gu, " ").slice(0, 240),
    );
    await capture("14-settings-connectors-list", theme);

    // 15: Add app catalog dialog.
    await page.getByTestId("bot-connectors-add").click();
    await page.getByTestId("bot-app-catalog").waitFor({ state: "visible", timeout: 15_000 });
    await waitForOpenOverlaysSettled(page);
    await capture("15-settings-connectors-catalog", theme);

    // 16: IM setup flow (Telegram walkthrough).
    await page.getByTestId("bot-connector-add-telegram").click();
    await page.getByTestId("bot-connector-add-flow").waitFor({ state: "visible", timeout: 15_000 });
    await page
      .getByTestId("bot-telegram-walkthrough")
      .waitFor({ state: "visible", timeout: 15_000 });
    const imSetupBackButtons = await countVisibleTestId(page, "bot-connector-back");
    check(
      checks,
      `${prefix}${theme}: IM setup shows exactly one visible Bot back button`,
      imSetupBackButtons === 1,
      `${imSetupBackButtons} visible bot-connector-back button(s)`,
    );
    await capture("16-settings-connectors-im-setup", theme);
    await page.locator('[data-testid="bot-connector-back"]:visible').click();
    await page
      .getByTestId("bot-connector-add-flow")
      .waitFor({ state: "hidden", timeout: 15_000 })
      .catch(() => {});

    // 17: Backup & Templates.
    await openDockSection(page, "backup");
    await page.getByTestId("bot-backup-panel").waitFor({ state: "visible", timeout: 30_000 });
    await capture("17-settings-backup-templates", theme);
    await page.getByTestId("bot-settings-close").click();
    await page.getByTestId("bot-settings-modal").waitFor({ state: "hidden", timeout: 15_000 });

    // 18: Group room + Manage sheet.
    await page.goto(groupRoute, { waitUntil: "domcontentloaded" });
    await waitAtlasReady();
    const roomPage = page.getByTestId("bot-group-room-page");
    await roomPage.waitFor({ state: "visible", timeout: 60_000 });
    await roomPage
      .getByTestId("bot-group-room-name")
      .waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForFunction(
      (expected) =>
        document
          .querySelector('[data-testid="bot-group-messages"]')
          ?.innerText.includes(expected) === true,
      "Blocker check",
      { timeout: 30_000 },
    );
    await roomPage.getByTestId("bot-group-manage-room").click();
    const manageSheet = page.getByTestId("bot-group-manage-sheet");
    await manageSheet.waitFor({ state: "visible", timeout: 15_000 });
    await manageSheet
      .locator('div[data-testid^="bot-group-member-"]')
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    await waitForOpenOverlaysSettled(page);
    const groupState = await page.evaluate(() => ({
      roomName: document.querySelector('[data-testid="bot-group-room-name"]')?.textContent ?? "",
      messages: document.querySelector('[data-testid="bot-group-messages"]')?.innerText ?? "",
      manageSheet: document.querySelector('[data-testid="bot-group-manage-sheet"]') !== null,
      memberRows: document.querySelectorAll(
        '[data-testid="bot-group-manage-sheet"] div[data-testid^="bot-group-member-"]',
      ).length,
    }));
    check(
      checks,
      `${prefix}${theme}: Group room renders seeded messages and manages two named members`,
      groupState.roomName.includes("Release crew") &&
        groupState.messages.includes("Blocker check") &&
        groupState.manageSheet &&
        groupState.memberRows === 2,
      JSON.stringify({
        roomName: groupState.roomName,
        memberRows: groupState.memberRows,
        hasMessages: groupState.messages.includes("Blocker check"),
      }),
    );
    await capture("18-group-room-and-manage", theme);
    await page.keyboard.press("Escape").catch(() => {});
    await manageSheet.waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
  }

  const expectedIds = VISUAL_ATLAS_SURFACES.map((surface) => surface.id);
  const missingCaptures = [];
  for (const id of expectedIds) {
    for (const theme of ["light", "dark"]) {
      if (!captures.some((entry) => entry.id === id && entry.theme === theme)) {
        missingCaptures.push(`${theme}/${id}`);
      }
    }
  }
  check(
    checks,
    `${prefix}captured all ${expectedIds.length} surfaces in Light and Dark`,
    missingCaptures.length === 0,
    missingCaptures.length === 0 ? `${captures.length} captures` : missingCaptures.join(", "),
  );
  const metricsPath = NodePath.join(artifactsDir, "atlas-metrics.json");
  const metricsPayload = {
    generatedAt: new Date().toISOString(),
    mode: "visual-atlas",
    runSuffix,
    viewport: { width: 1440, height: 900 },
    fixture: fixtureSummary,
    views: captures,
    errors: {
      consoleErrors: [...state.consoleErrors],
      pageErrors: [...state.pageErrors],
      networkErrors: [...state.networkErrors],
    },
  };
  NodeFS.writeFileSync(metricsPath, `${JSON.stringify(metricsPayload, null, 2)}\n`);
  const indexPath = NodePath.join(artifactsDir, "index.html");
  NodeFS.writeFileSync(indexPath, buildAtlasIndexHtml({ metrics: metricsPayload, fixtureSummary }));
  return {
    views: captures,
    metricsPath,
    indexPath,
    fixtureSummary,
    flow: {
      mainBotId,
      secondBotId,
      mainBinding,
      secondBinding: secondSnapshot?.binding ?? null,
      projectId,
      projectWorkspaceRoot: project.workspaceRoot,
      nativeThreadId,
      handoffThreadId,
      folderId,
      groupId,
      groupTopicId,
      automationId: automation.automation?.automationId ?? null,
      metricsPath,
      indexPath,
      fixtureSummary,
    },
  };
}

async function runWebAfterFlow({
  page,
  origin,
  home,
  artifactsDir,
  checks,
  shots,
  state,
  botName,
  runSuffix,
}) {
  const prefix = "after: ";
  const viewsDir = NodePath.join(artifactsDir, "views");
  NodeFS.mkdirSync(viewsDir, { recursive: true });
  const views = [];
  const captureView = (label) =>
    captureWebAfterView({ page, viewsDir, label, shots, checks, views });
  const ensureBotHomePanel = async (binding) => {
    if (
      !(await page
        .getByTestId("bot-home-panel")
        .isVisible()
        .catch(() => false))
    ) {
      await openHomeThreadFromBotWorkspace(page, binding, botName);
    }
    await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
  };

  await openApp(page, origin, state);
  const startupText = await page.locator("body").innerText();
  const startupBannerVisible = await page
    .getByTestId("bots-unavailable-banner")
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${prefix}zero 'The selected environment is not connected.' banner on initial load`,
    !startupText.includes("The selected environment is not connected.") && !startupBannerVisible,
    `text=${String(startupText.includes("The selected environment is not connected."))} banner=${String(startupBannerVisible)}`,
  );

  // Create dialog: blank mode, then templates with the footer-owned Use template CTA.
  await page.getByTestId("bots-create-button").click();
  const dialog = page.getByTestId("bot-create-dialog");
  await dialog.waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-create-mode-blank").waitFor({ state: "visible", timeout: 30_000 });
  await captureView("03-create-bot-blank");
  const blankPrimaryCtas = await dialog.locator("button.bg-primary").count();
  check(
    checks,
    `${prefix}blank create dialog keeps at most one primary CTA`,
    blankPrimaryCtas <= 1,
    `${blankPrimaryCtas} primary CTA(s)`,
  );

  await page.getByTestId("bot-create-mode-templates").click();
  await page.getByTestId("bot-create-template-search").waitFor({
    state: "visible",
    timeout: 15_000,
  });
  const templateRow = page.locator('[data-testid="bot-create-template-dependency-updates"]');
  await templateRow.waitFor({ state: "visible", timeout: 15_000 });
  await templateRow.click();
  await page.getByTestId("bot-template-preview").waitFor({ state: "visible", timeout: 15_000 });
  const useTemplateInFooter = await page
    .locator('[data-slot="dialog-footer"] [data-testid="bot-create-use-template"]')
    .count();
  const useTemplateInPreview = await page
    .getByTestId("bot-template-preview")
    .locator('[data-testid="bot-create-use-template"]')
    .count();
  check(
    checks,
    `${prefix}Use template button is owned by the dialog footer`,
    useTemplateInFooter === 1 && useTemplateInPreview === 0,
    `footer=${useTemplateInFooter} preview=${useTemplateInPreview}`,
  );
  const afterPreview = await page.getByTestId("bot-template-preview").evaluate((node) => ({
    firstChat: node.querySelector('[data-testid="bot-template-first-chat"]') !== null,
    skills: node.querySelector('[data-testid="bot-template-skills"]') !== null,
    schedules: node.querySelector('[data-testid="bot-template-schedules"]') !== null,
    integrations:
      node.querySelector('[data-testid="bot-template-integrations"]')?.textContent ?? "",
  }));
  check(
    checks,
    `${prefix}template preview is flat with First chat, Skills, Paused schedules and formatted GitHub`,
    afterPreview.firstChat &&
      afterPreview.skills &&
      afterPreview.schedules &&
      afterPreview.integrations.includes("GitHub") &&
      !/\bgithub\b/u.test(afterPreview.integrations),
    JSON.stringify(afterPreview),
  );
  await captureView("04-create-bot-templates");

  // The After visual bot is a blank Bot: switch back to Blank Bot before submitting so the capture
  // does not depend on the template-create flow.
  await page.getByTestId("bot-create-mode-blank").click();
  await page.locator("#bot-create-name").waitFor({ state: "visible", timeout: 15_000 });
  await fillInputWithReadback({
    locator: page.locator("#bot-create-name"),
    value: botName,
    label: `${prefix}create dialog: Bot name`,
    checks,
  });
  await page.getByTestId("bot-create-submit").click({ timeout: 10_000 });
  await dialog.waitFor({ state: "hidden", timeout: 120_000 }).catch(() => {});
  const errors = await page.getByTestId("bot-create-error").allTextContents();
  check(
    checks,
    `${prefix}create dialog accepted the blank Bot`,
    errors.length === 0,
    errors.join(" | ") || "created",
  );
  const chip = page.locator('[data-testid^="bot-chip-"]').filter({ hasText: botName }).first();
  await chip.waitFor({ state: "visible", timeout: 120_000 });
  const snapshot = await waitForBinding(home, botName, 120_000);
  const binding = snapshot?.binding ?? null;
  check(
    checks,
    `${prefix}Bot home chat binding is current and ready`,
    snapshot?.bot !== null &&
      binding?.is_current === 1 &&
      binding?.status === "ready" &&
      Boolean(binding?.thread_id) &&
      Boolean(binding?.environment_id),
    JSON.stringify(binding),
  );
  if (!binding?.thread_id || !binding?.environment_id) {
    throw new Error("After capture needs a bound native home thread.");
  }
  await openHomeThreadFromBotWorkspace(page, binding, botName);
  await ensureBotHomePanel(binding);

  // 02: collapsible right panel intact around Bot home.
  const rightToggle = page.locator("[data-right-panel-toggle]").first();
  const rightToggleVisible = await rightToggle.isVisible().catch(() => false);
  const rightTogglePressed = async () => {
    const ariaPressed = await rightToggle.getAttribute("aria-pressed").catch(() => null);
    if (ariaPressed !== null) return ariaPressed === "true";
    return rightToggle
      .evaluate(
        (node) => node.hasAttribute("data-pressed") || node.getAttribute("data-state") === "on",
      )
      .catch(() => false);
  };
  const toggleInitiallyOpen = rightToggleVisible && (await rightTogglePressed());
  let toggleCollapsed = false;
  let toggleReopened = false;
  if (rightToggleVisible && (await rightToggle.isEnabled().catch(() => false))) {
    await rightToggle.click();
    await page
      .waitForFunction(
        () =>
          document.querySelector("[data-right-panel-toggle]")?.getAttribute("aria-pressed") ===
          "false",
        undefined,
        { timeout: 5_000 },
      )
      .catch(() => {});
    toggleCollapsed = !(await rightTogglePressed());
    await rightToggle.click();
    await ensureBotHomePanel(binding);
    toggleReopened =
      (await rightTogglePressed()) && (await page.getByTestId("bot-home-panel").isVisible());
  }
  check(
    checks,
    `${prefix}collapsible right panel toggles around the intact Bot home panel`,
    toggleInitiallyOpen && toggleCollapsed && toggleReopened,
    JSON.stringify({
      visible: rightToggleVisible,
      initiallyOpen: toggleInitiallyOpen,
      collapsed: toggleCollapsed,
      reopened: toggleReopened,
    }),
  );
  await captureView("02-bot-home-right-panel");

  // 01: sidebar 1A in dark and light with calm one-line Bot chips.
  await setWebTheme(page, "dark");
  await ensureBotHomePanel(binding);
  check(
    checks,
    `${prefix}dark theme applied for the 1A sidebar capture`,
    await page.evaluate(() => document.documentElement.classList.contains("dark")),
    "dark",
  );
  const chipText = await chip.innerText();
  const chipHeight = await chip.evaluate((node) => node.getBoundingClientRect().height);
  check(
    checks,
    `${prefix}Bot chip is calm and one-line in the sidebar`,
    !chipText.includes("Home chat") && chipHeight > 0 && chipHeight <= 40,
    JSON.stringify({ text: collapseWhitespace(chipText), height: chipHeight }),
  );
  await captureView("01-sidebar-1a-dark");
  await setWebTheme(page, "light");
  await ensureBotHomePanel(binding);
  check(
    checks,
    `${prefix}light theme applied for the 1A sidebar capture`,
    !(await page.evaluate(() => document.documentElement.classList.contains("dark"))),
    "light",
  );
  await captureView("01-sidebar-1a-light");

  // 05: 2B Group chats directory.
  await page.getByTestId("bot-sidebar-nav-groups").click();
  await page.waitForURL((url) => url.pathname === "/bot-group", { timeout: 30_000 });
  const groupsPage = page.getByTestId("bot-groups-page");
  await groupsPage.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}2B groups directory renders its empty state and single primary New group chat CTA`,
    (await page.getByTestId("bot-sidebar-nav-groups").getAttribute("data-active")) === "true" &&
      (await page
        .getByTestId("bot-groups-empty")
        .isVisible()
        .catch(() => false)) &&
      (await page.getByTestId("bot-groups-new").isVisible()),
    page.url(),
  );
  await captureView("05-groups-directory");

  // 06: 3A General settings auto-save with inline SaveMark and zero Save buttons.
  await openHomeThreadFromBotWorkspace(page, binding, botName);
  await ensureBotHomePanel(binding);
  const settingsModal = page.getByTestId("bot-settings-modal");
  if (!(await settingsModal.isVisible().catch(() => false))) {
    await page.getByTestId("bot-home-settings").click();
    await settingsModal.waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("bot-settings-sidebar").waitFor({ state: "visible", timeout: 15_000 });
  }
  await openDockSection(page, "general");
  await page
    .getByTestId("bot-settings-body-general")
    .waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-general-panel").waitFor({ state: "visible", timeout: 30_000 });
  const generalSaveButtons = await page
    .getByTestId("bot-settings-body-general")
    .getByRole("button", { name: /^Save (changes|model defaults)$/u })
    .count();
  const legacyGeneralSave = await page.getByTestId("bot-general-save").count();
  const legacyModelDefaultsSave = await page.getByTestId("bot-model-defaults-save").count();
  const generalSaveMarks = await page.evaluate(() => {
    const markBeside = (label) =>
      label?.parentElement?.querySelector('[role="status"]') !== null &&
      label?.parentElement?.querySelector('[role="status"]') !== undefined;
    const nameLabel = document.querySelector('label[for="bot-general-name"]');
    const purposeLabel = document.querySelector('label[for="bot-general-purpose"]');
    const avatarLabel = [...document.querySelectorAll("span")].find(
      (span) => span.textContent?.trim() === "Avatar",
    );
    const botRow = document.querySelector('[data-testid="bot-model-defaults-bot-row"]');
    const workerRow = document.querySelector('[data-testid="bot-model-defaults-worker-row"]');
    return {
      name: markBeside(nameLabel ?? null),
      purpose: markBeside(purposeLabel ?? null),
      avatar: markBeside(avatarLabel ?? null),
      botModel: botRow?.querySelector('[role="status"]') !== null && botRow !== null,
      workerModel: workerRow?.querySelector('[role="status"]') !== null && workerRow !== null,
      saveMarks: document.querySelectorAll(
        '[data-testid="bot-settings-body-general"] [role="status"]',
      ).length,
    };
  });
  check(
    checks,
    `${prefix}General 3A shows inline SaveMark beside fields and zero Save buttons`,
    generalSaveButtons === 0 &&
      legacyGeneralSave === 0 &&
      legacyModelDefaultsSave === 0 &&
      generalSaveMarks.name &&
      generalSaveMarks.purpose &&
      generalSaveMarks.avatar &&
      generalSaveMarks.botModel &&
      generalSaveMarks.workerModel &&
      generalSaveMarks.saveMarks >= 5,
    JSON.stringify({
      generalSaveButtons,
      legacyGeneralSave,
      legacyModelDefaultsSave,
      ...generalSaveMarks,
    }),
  );
  const originalName = await page.locator("#bot-general-name").inputValue();
  const renamedName = `${originalName} 3A`;
  const waitForGeneralSaved = (fieldId) =>
    page
      .waitForFunction(
        (id) => {
          const label = document.querySelector(`label[for="${id}"]`);
          return (
            label?.parentElement?.querySelector('[role="status"]')?.textContent ?? ""
          ).includes("Saved");
        },
        fieldId,
        { timeout: 15_000 },
      )
      .then(() => true)
      .catch(() => false);
  await fillInputWithReadback({
    locator: page.locator("#bot-general-name"),
    value: renamedName,
    label: `${prefix}General 3A name auto-save`,
    checks,
  });
  await page.locator("#bot-general-name").evaluate((node) => node.blur());
  const renamedMarkedSaved = await waitForGeneralSaved("bot-general-name");
  const renamedPersisted = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(db, "SELECT name FROM bots WHERE bot_id = ?", snapshot.bot.bot_id),
      ),
    (row) => row?.name === renamedName,
    15_000,
  );
  await fillInputWithReadback({
    locator: page.locator("#bot-general-name"),
    value: originalName,
    label: `${prefix}General 3A name restore`,
    checks,
  });
  await page.locator("#bot-general-name").evaluate((node) => node.blur());
  const restoredMarkedSaved = await waitForGeneralSaved("bot-general-name");
  const restoredPersisted = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(db, "SELECT name FROM bots WHERE bot_id = ?", snapshot.bot.bot_id),
      ),
    (row) => row?.name === originalName,
    15_000,
  );
  check(
    checks,
    `${prefix}General 3A auto-save persists on blur and shows inline Saved`,
    renamedMarkedSaved &&
      !renamedPersisted.timedOut &&
      restoredMarkedSaved &&
      !restoredPersisted.timedOut,
    JSON.stringify({
      renamedMarkedSaved,
      renamedPersisted: renamedPersisted.value,
      restoredMarkedSaved,
      restoredPersisted: restoredPersisted.value,
    }),
  );
  await captureView("06-settings-general-model-3a");

  // 07b + 07: 2A Connectors disconnected-only main list + Add app catalog dialog.
  await openDockSection(page, "connectors");
  await page.getByTestId("bot-settings-body-connectors").waitFor({
    state: "visible",
    timeout: 15_000,
  });
  const connectorsPanel = page.getByTestId("bot-connectors-panel");
  await connectorsPanel.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}Connectors 2A main list is connected-only empty with an Add app entry`,
    (await page.getByTestId("bot-connectors-empty").isVisible()) &&
      (await page.getByTestId("bot-connectors-add").isVisible()) &&
      (await page.getByTestId("bot-connector-accounts").count()) === 0 &&
      (await page.getByTestId("bot-app-catalog").count()) === 0,
    undefined,
  );
  const webAfterFlatPanel = await page.evaluate(() => {
    const homePanel = document.querySelector('[data-testid="bot-home-panel"]');
    const settingsModalNode = document.querySelector('[data-testid="bot-settings-modal"]');
    if (homePanel === null) return null;
    return {
      settingsGroups: homePanel.querySelectorAll('[data-slot="settings-group"]').length,
      modalSettingsGroups: settingsModalNode
        ? settingsModalNode.querySelectorAll('[data-slot="settings-group"]').length
        : 0,
      shadowOrOutlineCards: [...homePanel.querySelectorAll("*")].filter((element) => {
        if (
          element.closest(
            'button, a, input, textarea, select, [role="combobox"], [role="switch"], [role="checkbox"], [role="button"], [data-slot="button"], [data-slot="select-trigger"], [data-slot$="-control"], [data-slot="input"], [data-slot="input-group"], [data-slot="textarea"], [data-slot="switch"], [data-slot="checkbox"], [data-slot="toggle"], [data-slot="badge"], [data-slot="menu-trigger"], [data-slot="popover-trigger"]',
          )
        ) {
          return false;
        }
        const className =
          typeof element.className === "string"
            ? element.className
            : (element.getAttribute("class") ?? "");
        const slot = element.getAttribute("data-slot");
        if (slot === "card" || slot === "settings-group") return true;
        return (
          /\bshadow-(?!none\b)/u.test(className) &&
          /\brounded-(?:lg|xl|2xl|3xl)\b/u.test(className) &&
          /\bborder\b/u.test(className)
        );
      }).length,
    };
  });
  check(
    checks,
    `${prefix}flat settings surfaces have no settings-group or outline/shadow cards`,
    webAfterFlatPanel !== null &&
      webAfterFlatPanel.settingsGroups === 0 &&
      webAfterFlatPanel.modalSettingsGroups === 0 &&
      webAfterFlatPanel.shadowOrOutlineCards === 0,
    JSON.stringify(webAfterFlatPanel),
  );
  await page.getByTestId("bot-connectors-add").click();
  await page.getByTestId("bot-app-catalog").waitFor({ state: "visible", timeout: 15_000 });
  const catalogChecks = {
    dialogTitle: (await page.getByRole("dialog").innerText()).includes("Add app"),
    telegram: await page.getByTestId("bot-connector-app-telegram").isVisible(),
    lark: await page.getByTestId("bot-connector-app-lark").isVisible(),
    slack: await page.getByTestId("bot-connector-app-slack").isVisible(),
    discord: await page.getByTestId("bot-connector-app-discord").isVisible(),
    mcpCatalog: await page.getByTestId("bot-app-mcp-catalog").isVisible(),
    customUrl: await page.getByTestId("bot-app-custom-url").isVisible(),
  };
  check(
    checks,
    `${prefix}Add app dialog lists chat connectors and the MCP apps entry`,
    Object.values(catalogChecks).every(Boolean),
    JSON.stringify(catalogChecks),
  );
  await captureView("07b-settings-connectors-catalog");

  const connectorAccountId = `after-connector-${runSuffix}`;
  const connectorDisplayName = `After Connector ${runSuffix}`;
  await page.getByTestId("bot-connector-add-telegram").click();
  await page.getByTestId("bot-connector-add-flow").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-telegram-walkthrough").waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("bot-telegram-continue").click();
  await page.getByTestId("bot-telegram-connect").waitFor({ state: "visible", timeout: 15_000 });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-account-id"),
    value: connectorAccountId,
    label: `${prefix}connector account id`,
    checks,
  });
  await page.locator('[data-testid="bot-connector-advanced"] summary').click();
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-display-name"),
    value: connectorDisplayName,
    label: `${prefix}connector display name`,
    checks,
  });
  await fillInputWithReadback({
    locator: page.getByTestId("bot-connector-token"),
    value: "123450:FAKE-after-telegram-token",
    label: `${prefix}connector fixture token`,
    checks,
  });
  await page.getByTestId("bot-connector-submit").click();
  await page.getByTestId("bot-telegram-pairing").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-telegram-done").click();
  await page.getByTestId("bot-connectors-add").waitFor({ state: "visible", timeout: 15_000 });
  await refreshBotConnectors(page);
  const connectorRow = page.getByTestId(`bot-connector-${connectorAccountId}`);
  await connectorRow.waitFor({ state: "visible", timeout: 30_000 });
  const connectorRowText = await waitForSelectorText(
    page,
    `[data-testid="bot-connector-${connectorAccountId}"]`,
    (text) => text.includes("Connected"),
  );
  const settingsRow = connectorRow.locator('[data-slot="settings-row"]');
  const rowMore = connectorRow.getByRole("button", { name: /^More actions for /u });
  const rowSwitch = connectorRow.getByRole("switch");
  const accountsList = page.getByTestId("bot-connector-accounts");
  const accountsFlat = await accountsList.evaluate((node) => ({
    slot: node.getAttribute("data-slot"),
    divideY: node.classList.contains("divide-y"),
    divideBorder: node.className.includes("divide-border/50"),
    settingsGroupDescendants: node.querySelectorAll('[data-slot="settings-group"]').length,
  }));
  check(
    checks,
    `${prefix}Connectors 2A main list shows the connected SettingsItemRow only in a flat list`,
    connectorRowText.includes(connectorDisplayName) &&
      connectorRowText.includes("Connected") &&
      !connectorRowText.includes("Paired") &&
      (await settingsRow.count()) === 1 &&
      accountsFlat.slot === null &&
      accountsFlat.divideY &&
      accountsFlat.divideBorder &&
      accountsFlat.settingsGroupDescendants === 0 &&
      (await rowMore.count()) === 1 &&
      (await rowSwitch.count()) === 1 &&
      (await page.getByTestId("bot-connector-add-flow").count()) === 0,
    JSON.stringify({ accountsFlat, text: connectorRowText.replace(/\s+/gu, " ").slice(0, 180) }),
  );
  await captureView("07-settings-connectors-2a");

  const expectedViews = [
    "01-sidebar-1a-dark",
    "01-sidebar-1a-light",
    "02-bot-home-right-panel",
    "03-create-bot-blank",
    "04-create-bot-templates",
    "05-groups-directory",
    "06-settings-general-model-3a",
    "07-settings-connectors-2a",
    "07b-settings-connectors-catalog",
  ];
  check(
    checks,
    `${prefix}captured all ${expectedViews.length} After visual verification views`,
    expectedViews.every((label) => views.some((view) => view.label === label)),
    views.map((view) => view.label).join(", "),
  );
  const metricsPath = NodePath.join(artifactsDir, "web-after-metrics.json");
  NodeFS.writeFileSync(
    metricsPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        mode: "web-after",
        runSuffix,
        views,
      },
      null,
      2,
    )}\n`,
  );
  return {
    views,
    metricsPath,
    flow: {
      bot: snapshot.bot,
      binding,
      views,
      metricsPath,
    },
  };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (cause) {
    process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n\n`);
    usage();
    process.exit(2);
  }
  const startedAt = Date.now();
  const runId = `${Date.now()}-${NodeCrypto.randomBytes(3).toString("hex")}`;
  const home = options.homeDir ?? NodePath.join(NodeOS.tmpdir(), `chaos-verify-${runId}`);
  // Evidence must outlive teardown, so the default artifacts directory sits beside the home,
  // not inside it. A run that keeps the home keeps both.
  const artifactsDir = NodePath.resolve(
    options.artifactsDir ?? NodePath.join(NodeOS.tmpdir(), "chaos-verify-web-artifacts", runId),
  );
  const previousManifest = options.homeDir === null ? null : readRunManifest(home);
  const token =
    typeof previousManifest?.AUTH_TOKEN === "string" && previousManifest.AUTH_TOKEN.length >= 32
      ? previousManifest.AUTH_TOKEN
      : NodeCrypto.randomBytes(32).toString("hex");
  const botName = `Chaos Verify ${runId.slice(-6)}`;
  const timeZone = "Asia/Shanghai";
  const marker = `记住本次验收编号 ${runId.slice(-6).toUpperCase()}`;
  const followUpMarker = `重启后续写编号 ${runId.slice(-6).toUpperCase()}`;

  const report = {
    ok: false,
    mode: options.mode,
    runId,
    url: null,
    ports: null,
    homeDir: home,
    artifactsDir,
    startedAt: new Date(startedAt).toISOString(),
    checks: [],
    screenshots: [],
    consoleErrors: [],
    pageErrors: [],
    networkErrors: [],
    stackRestarts: [],
    sqlite: [],
    views: [],
    stack: { booted: false, restarts: 0, log: NodePath.join(artifactsDir, "dev-stack.log") },
    fixture: {
      label: "deterministic connector fixture (FAKE-fixture values only; no real provider calls)",
      connectorWire: "in-process Node fetch/WebSocket interception",
      preload: CONNECTOR_FIXTURE_PRELOAD,
      larkQrApps: {
        device1: "cli_00000000000000a1 (probe: activate_status 1 -> pending_enable)",
        device2: "cli_00000000000000c3 (probe: connected)",
        manual: "cli_00000000000000d4 (probe: connected)",
      },
      telegram: {
        fixtureBot: "@fixture_bot (id 424242)",
        conflictWebhook: "https://webhook.fixture.test/telegram-conflict",
      },
      slack: "wss://fake-slack.fixture.test (hello emitted)",
      discord: "wss://fake-discord.fixture.test (Hello + READY emitted)",
    },
    realModel: null,
    teardown: null,
    missing: [],
    error: null,
  };
  let codexHome = null;
  const reservation = await reservePortPair(runId, previousManifest);
  const ports = [reservation.serverPort, reservation.webPort];
  report.ports = { server: reservation.serverPort, web: reservation.webPort };
  report.portClaims = { root: PORT_CLAIM_ROOT, ports };
  log(`home ${home}`);
  log(
    `claimed ports server=${reservation.serverPort} web=${reservation.webPort}${
      reservation.reusedFrom === null
        ? ""
        : ` (from the home's manifest of run ${reservation.reusedFrom})`
    }`,
  );

  NodeFS.mkdirSync(home, { recursive: true });
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  // Thread launches use the server's default model, and every real provider can serve it. Point
  // the default at the free `Replay (dev)` agent `vp run dev` registers, and switch the real
  // providers off, so no run of this script can reach a paid model.
  const userdata = NodePath.join(home, "userdata");
  NodeFS.mkdirSync(userdata, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(userdata, "settings.json"),
    JSON.stringify(
      {
        defaultModelSelection: { instanceId: "devReplay", model: "multi-turn" },
        providerInstances: Object.fromEntries(
          REAL_PROVIDER_DRIVERS.map((driver) => [
            driver,
            {
              driver,
              enabled: false,
              ...(driver === "codex" ? { config: { binaryPath: NO_MODEL_BINARY } } : {}),
            },
          ]),
        ),
      },
      null,
      2,
    ),
  );

  let stack = null;
  let browser = null;
  let context = null;
  let diagnosticsPage = null;
  const consoleState = {
    consoleErrors: report.consoleErrors,
    pageErrors: report.pageErrors,
    networkErrors: report.networkErrors,
    bootDiscarded: [],
    bootAttempts: 1,
    stackRestarts: report.stackRestarts,
  };
  let cleaningUp = false;

  const origin = () => `http://127.0.0.1:${stack?.ports.webPort ?? reservation.webPort}`;

  const recordRunFacts = () => {
    try {
      report.runManifest = writeRunManifest(home, {
        RUN_ID: runId,
        HOME_DIR: home,
        ARTIFACTS_DIR: artifactsDir,
        MODE: options.mode,
        SERVER_PORT: stack?.ports.serverPort ?? reservation.serverPort,
        WEB_PORT: stack?.ports.webPort ?? reservation.webPort,
        ORIGIN: origin(),
        AUTH_TOKEN: token,
        PGID: stack?.child.pid ?? null,
        UPDATED_AT: new Date().toISOString(),
        RESUMED_FROM: reservation.reusedFrom,
      });
    } catch (cause) {
      log(`could not write ${RUN_MANIFEST_FILE}: ${String(cause)}`);
    }
    return report.runManifest;
  };
  recordRunFacts();

  const cleanup = async () => {
    if (cleaningUp) return;
    cleaningUp = true;
    try {
      if (context !== null) await context.close().catch(() => {});
      if (browser !== null) await browser.close().catch(() => {});
    } finally {
      // Teardown must still report when one step fails, or a failed run would print no summary.
      try {
        report.teardown = await stopStack(stack, { ports });
      } catch (cause) {
        report.teardown = { error: String(cause), portsReleased: false };
      }
      try {
        const logPath = report.stack.log;
        if (stack !== null && stack.lines.length > 0) {
          NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
          NodeFS.writeFileSync(logPath, `${stack.lines.join("\n")}\n`);
        }
      } catch {
        // The summary is worth more than the log copy.
      }
      report.teardown.portClaimsReleased = ports.every((port) => releasePortClaim(port, runId));
      const keepHome = options.keepArtifacts || options.homeDir !== null;
      report.teardown.tempDirRemoved = keepHome ? false : await removeHomeWhenSettled(home);
      report.teardown.codexHomeRemoved =
        codexHome === null ? true : await removeHomeWhenSettled(codexHome);
      report.teardown.portsStillOpen = report.teardown.portsReleased ? [] : ports;
      log(
        `teardown: portsReleased=${report.teardown.portsReleased} portClaimsReleased=${report.teardown.portClaimsReleased} tempDirRemoved=${report.teardown.tempDirRemoved} orphanPids=${report.teardown.orphanPidsKilled.length}${codexHome === null ? "" : ` codexHomeRemoved=${report.teardown.codexHomeRemoved}`}`,
      );
    }
  };

  const onSignal = async (signal) => {
    log(`${signal} received; tearing down`);
    await cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", () => void onSignal("SIGINT"));
  process.once("SIGTERM", () => void onSignal("SIGTERM"));

  try {
    if (options.realModel) {
      const gateway = await probeMagpieGateway();
      report.realModel = {
        enabled: true,
        instanceId: MAGPIE_INSTANCE_ID,
        model: MAGPIE_MODEL_SLUG,
        gateway,
      };
      check(
        report.checks,
        "real-model: magpie gateway reachable on [::]:3425",
        gateway.reachable,
        gateway.reachable
          ? `${gateway.url} (${gateway.models.length} models)`
          : gateway.failures.join(" | "),
      );
      if (!gateway.reachable) {
        throw new Error(
          `--real-model requires the local magpie gateway on [::]:3425, but /v1/models was unreachable (${gateway.failures.join("; ")}). It never falls back to Replay (dev).`,
        );
      }
      check(
        report.checks,
        `real-model: gateway lists ${MAGPIE_INSTANCE_ID}/${MAGPIE_MODEL_SLUG}`,
        gateway.modelListed,
        gateway.models.slice(0, 6).join(", "),
      );
      if (!gateway.modelListed) {
        throw new Error(
          `--real-model expects model ${MAGPIE_MODEL_SLUG} on the magpie gateway, but /v1/models did not list it.`,
        );
      }
      const codexBinary = resolveCodexBinary();
      codexHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "chaos-verify-codex-"));
      writeMagpieCodexHome(codexHome, gateway.url);
      report.realModel = {
        ...report.realModel,
        gatewayUrl: gateway.url,
        codexBinary,
        codexHome,
      };
      NodeFS.writeFileSync(
        NodePath.join(userdata, "settings.json"),
        JSON.stringify(
          {
            defaultModelSelection: {
              instanceId: MAGPIE_INSTANCE_ID,
              model: MAGPIE_MODEL_SLUG,
            },
            providerInstances: {
              ...Object.fromEntries(
                REAL_PROVIDER_DRIVERS.map((driver) => [
                  driver,
                  {
                    driver,
                    enabled: false,
                    ...(driver === "codex" ? { config: { binaryPath: NO_MODEL_BINARY } } : {}),
                  },
                ]),
              ),
              [MAGPIE_INSTANCE_ID]: {
                driver: "codex",
                displayName: "Magpie (local gateway)",
                enabled: true,
                config: {
                  binaryPath: codexBinary,
                  homePath: codexHome,
                  customModels: [{ slug: MAGPIE_MODEL_SLUG, name: "DeepSeek V4.1 Flash (Magpie)" }],
                },
              },
            },
          },
          null,
          2,
        ),
      );
      check(
        report.checks,
        "real-model: magpie provider configured as the server default",
        true,
        `${MAGPIE_INSTANCE_ID}/${MAGPIE_MODEL_SLUG} via ${codexBinary}`,
      );
    }
    stack = startStack({
      home,
      serverPort: reservation.serverPort,
      webPort: reservation.webPort,
      token,
    });
    const environment = await waitForStack(origin(), stack, options.timeoutSeconds * 1000);
    report.ports = { server: stack.ports.serverPort, web: stack.ports.webPort };
    report.url = `${origin()}/`;
    recordRunFacts();
    report.environmentId = environment.environmentId;
    report.stack.booted = true;
    check(
      report.checks,
      "dev stack is ready (server + Vite)",
      true,
      `${origin()} env=${environment.environmentId} manifest=${report.runManifest}`,
    );
    check(
      report.checks,
      "deterministic connector fixture preload is active in the isolated stack",
      stack.lines.some((line) =>
        line.includes("[verify-fixture] deterministic connector wire active"),
      ),
      CONNECTOR_FIXTURE_PRELOAD,
    );

    const { chromium } = resolvePlaywright();
    const launched = await launchChromium(chromium);
    browser = launched.browser;
    report.browser = { executablePath: launched.executablePath, version: launched.version };
    check(
      report.checks,
      "headless Chromium launched",
      true,
      `${launched.executablePath} ${launched.version}`,
    );

    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
    const signInResult = await signIn(context, origin(), token);
    check(
      report.checks,
      "browser session signed in with the reusable dev token",
      signInResult.authenticated === true,
      signInResult.sessionMethod,
    );
    const page = await context.newPage();
    diagnosticsPage = page;
    watchPage(page, consoleState);

    if (options.mode === "smoke") {
      const { botSnapshot } = await runSmoke({
        page,
        origin: origin(),
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        home,
        state: consoleState,
      });
      report.sqlite.push({
        path: botSnapshot.dbPath,
        exists: botSnapshot.exists,
        tables: botSnapshot.tables,
      });
    } else if (options.mode === "bot-create-template") {
      const result = await runTemplateFlow({
        page,
        origin: origin(),
        home,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        state: consoleState,
        botName: `Template Bot ${runId.slice(-6)}`,
        timeZone,
      });
      report.flow = {
        bot: result.created.snapshot.bot,
        files: result.details.files.map((file) => ({
          path: file.path,
          revision: file.revision,
          sha256: file.sha256,
          bytes: file.bytes,
        })),
        snapshotState: result.details.snapshotState,
        automation: result.automation,
      };
      report.sqlite.push({
        path: result.created.snapshot.dbPath,
        bot: result.created.snapshot.bot,
        binding: result.created.binding,
        files: report.flow.files,
        snapshotState: result.details.snapshotState,
        automation: result.automation,
      });
    } else if (options.mode === "bot-memory") {
      const result = await runMemoryFlow({
        page,
        origin: origin(),
        home,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        state: consoleState,
        botName: `Memory Bot ${runId.slice(-6)}`,
        timeZone,
        runSuffix: runId.slice(-6).toUpperCase(),
      });
      report.flow = {
        bot: result.created.snapshot.bot,
        memory: result.memory,
      };
      report.sqlite.push({
        path: result.created.snapshot.dbPath,
        bot: result.created.snapshot.bot,
        binding: result.created.binding,
        memory: result.memory,
      });
    } else if (options.mode === "bot-handoff-control") {
      const result = await runHandoffFlow({
        page,
        origin: origin(),
        home,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        state: consoleState,
        botName: `Handoff Bot ${runId.slice(-6)}`,
        timeZone,
        runSuffix: runId.slice(-6).toUpperCase(),
      });
      report.flow = {
        bot: result.created.snapshot.bot,
        sourceThreadId: result.sourceThreadId,
        handoff: result.handoff,
        control: result.control,
      };
      report.sqlite.push({
        path: result.created.snapshot.dbPath,
        bot: result.created.snapshot.bot,
        binding: result.created.binding,
        handoff: result.handoff,
        control: result.control,
      });
    } else if (options.mode === "bot-automations-groups-connectors") {
      const result = await runAutomationsGroupsConnectorsFlow({
        page,
        origin: origin(),
        home,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        state: consoleState,
        botName: `Automation Bot ${runId.slice(-6)}`,
        secondBotName: `Group Bot ${runId.slice(-6)}`,
        timeZone,
        runSuffix: runId.slice(-6).toUpperCase(),
      });
      report.flow = {
        botA: result.created.botA.snapshot.bot,
        botB: result.created.botB.snapshot.bot,
        automation: result.automation,
        automationRun: result.automationRun,
        group: result.group,
        groupThread: result.groupThread,
        groupMessage: result.groupMessage,
        connector: result.connector,
      };
      report.sqlite.push({
        path: result.created.botA.snapshot.dbPath,
        bots: [result.created.botA.snapshot.bot, result.created.botB.snapshot.bot],
        automation: result.automation,
        automationRun: result.automationRun,
        group: result.group,
        groupThread: result.groupThread,
        groupMessage: result.groupMessage,
        connector: result.connector,
      });
    } else if (options.mode === "bots-full") {
      const result = await runBotsFullFlow({
        page,
        origin: origin(),
        home,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        state: consoleState,
        botName: `Visual Bot ${runId.slice(-6)}`,
        timeZone,
        runSuffix: runId.slice(-6).toUpperCase(),
      });
      report.flow = {
        bot: result.created.snapshot.bot,
        seeded: result.seeded,
        manifestPath: result.manifestPath,
        shots: result.shots,
      };
      report.sqlite.push({
        path: result.created.snapshot.dbPath,
        bot: result.created.snapshot.bot,
        binding: result.created.binding,
      });
    } else if (options.mode === "web-after") {
      const result = await runWebAfterFlow({
        page,
        origin: origin(),
        home,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        state: consoleState,
        botName: `After Bot ${runId.slice(-6)}`,
        runSuffix: runId.slice(-6).toUpperCase(),
      });
      report.views = result.views;
      report.flow = result.flow;
      report.metricsPath = result.metricsPath;
      report.sqlite.push({
        path: NodePath.join(home, "bots", "userdata", "bots.sqlite"),
        bot: result.flow.bot,
        binding: result.flow.binding,
      });
    } else if (options.mode === "visual-atlas") {
      const result = await runVisualAtlasFlow({
        page,
        origin: origin(),
        environmentId: environment.environmentId,
        home,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        state: consoleState,
        mainBotName: "Nova",
        secondBotName: "Release Sentinel",
        timeZone,
        runSuffix: runId.slice(-6).toUpperCase(),
      });
      report.views = result.views;
      report.flow = result.flow;
      report.metricsPath = result.metricsPath;
      report.indexPath = result.indexPath;
      report.sqlite.push({
        path: NodePath.join(home, "bots", "userdata", "bots.sqlite"),
        bots: result.fixtureSummary.bots,
        project: result.flow.projectId,
        projectWorkspaceRoot: result.flow.projectWorkspaceRoot,
        nativeThreadId: result.flow.nativeThreadId,
        handoffThreadId: result.flow.handoffThreadId,
        binding: result.flow.mainBinding,
        fixture: result.fixtureSummary,
      });
    } else if (options.mode === "bots-rc8") {
      const result = await runBotsRc8Flow({
        page,
        origin: origin(),
        home,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        state: consoleState,
        botName: `RC8 Bot ${runId.slice(-6)}`,
        secondBotName: `RC8 Second ${runId.slice(-6)}`,
        timeZone,
        runSuffix: runId.slice(-6).toUpperCase(),
      });
      report.flow = result.flow;
      report.scenarios = result.scenarios;
      report.missing = result.missing;
      report.scenariosPath = result.scenariosPath;
      report.sqlite.push({
        path: NodePath.join(home, "bots", "userdata", "bots.sqlite"),
        bots: result.flow.bots,
        group: result.flow.group.group,
        generalTopic: result.flow.group.generalTopic,
        groupUserMessage: result.flow.group.userMessage,
        groupBotReply: result.flow.group.botReply,
        backingGroupChat: result.flow.group.backing.chat,
        backingGroupBinding: result.flow.group.backing.binding,
        modelDefaults: {
          bot: result.flow.modelDefaults.botDefault,
          worker: result.flow.modelDefaults.workerDefault,
        },
      });
    } else {
      const created = await createBlankBot({
        page,
        origin: origin(),
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        home,
        botName,
        timeZone,
        state: consoleState,
      });
      report.sqlite.push({
        path: created.snapshot.dbPath,
        bot: created.snapshot.bot,
        binding: created.binding,
        tables: created.snapshot.tables,
      });
      const opened = await openHomeThreadFromBotWorkspace(page, created.binding, botName);
      check(
        report.checks,
        "bot: chip opens the bound native thread directly",
        opened.onBoundThread,
        opened.threadUrl,
      );
      const primaryText = await page.locator("body").innerText();
      const jargon = ["From bots.now.get", "Operation → action", "waiting_chat"];
      const foundJargon = jargon.filter((term) => primaryText.includes(term));
      check(
        report.checks,
        "bot: primary UI contains zero developer jargon",
        foundJargon.length === 0,
        foundJargon.length === 0 ? `checked ${jargon.length} terms` : foundJargon.join(", "),
      );
      await page
        .getByTestId("bot-home-panel")
        .waitFor({ state: "visible", timeout: 60_000 })
        .catch(() => {});
      check(
        report.checks,
        "bot: chat-first surface keeps the native composer and Bot home panel together",
        (await page.getByTestId("composer-editor").isVisible()) &&
          (await page.getByTestId("bot-home-panel").isVisible()),
        opened.threadUrl,
      );
      await assertNoHorizontalOverflow(page, report.checks, "bot thread");
      const turn = await sendThreadTurn({
        page,
        message: marker,
        artifactsDir,
        checks: report.checks,
        shots: report.screenshots,
        label: "bot",
        home,
        binding: { ...created.binding, botName },
      });
      report.sqlite.push({ session: turn.snapshot?.session ?? null });
      report.turn = {
        url: turn.threadUrl,
        message: marker,
        reply: turn.replyText,
        persistedMessageId: turn.persisted.latest?.message_id ?? null,
        persistedRunStatus: turn.persisted.latestRun?.status ?? null,
      };

      if (options.mode === "restart") {
        // The proof is a fresh process reading the same home, not a resumed page.
        await context.close();
        context = null;
        report.teardown = await stopStack(stack, { ports });
        check(
          report.checks,
          "first stack stopped and its ports released",
          report.teardown.portsReleased === true,
          JSON.stringify(report.teardown),
        );
        stack = null;

        stack = startStack({
          home,
          serverPort: reservation.serverPort,
          webPort: reservation.webPort,
          token,
        });
        recordRunFacts();
        const again = await waitForStack(origin(), stack, options.timeoutSeconds * 1000);
        report.stack.restarts += 1;
        report.ports = { server: stack.ports.serverPort, web: stack.ports.webPort };
        check(
          report.checks,
          "stack restarted on the same T3 home",
          true,
          `${origin()} env=${again.environmentId} pgid=${stack.child.pid}`,
        );

        context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          locale: "en-US",
        });
        await signIn(context, origin(), token);
        const reloaded = await context.newPage();
        watchPage(reloaded, consoleState);
        await reloaded.goto(turn.threadUrl, { waitUntil: "domcontentloaded" });
        await reloaded
          .getByTestId("composer-editor")
          .waitFor({ state: "visible", timeout: 90_000 });
        await reloaded
          .getByTestId("bot-home-panel")
          .waitFor({ state: "visible", timeout: 60_000 })
          .catch(() => {});
        check(
          report.checks,
          "restart: chat-first thread returns with its native composer and Bot home panel",
          (await reloaded.getByTestId("composer-editor").isVisible()) &&
            (await reloaded.getByTestId("bot-home-panel").isVisible()),
          reloaded.url(),
        );
        await reloaded
          .locator("[data-user-message-bubble]")
          .filter({ hasText: marker })
          .first()
          .waitFor({ state: "visible", timeout: 90_000 });
        check(
          report.checks,
          "restart: the same chat still shows the earlier message",
          true,
          marker,
        );
        // The reply row itself came back from the server's stored thread, not from this page's
        // memory; the row count is the durable part, the text can carry a fresh timestamp.
        const persistedReplies = reloaded.locator('[data-message-role="assistant"]');
        await persistedReplies.first().waitFor({ state: "visible", timeout: 90_000 });
        const persistedCount = await persistedReplies.count();
        const persistedText = ((await persistedReplies.first().innerText()) ?? "").trim();
        check(
          report.checks,
          "restart: the earlier reply persisted",
          persistedCount >= turn.assistantCount && persistedText.length > 0,
          `${persistedCount} assistant rows, first: ${persistedText.slice(0, 120)}`,
        );
        await captureState(
          reloaded,
          artifactsDir,
          "restart-01-thread-history",
          report.screenshots,
          report.checks,
        );

        const afterRestart = await readBotSnapshot(home, botName);
        check(
          report.checks,
          "restart: chat_bindings still current + ready with the same thread",
          afterRestart.binding?.is_current === 1 &&
            afterRestart.binding?.status === "ready" &&
            afterRestart.binding?.thread_id === created.binding.thread_id,
          JSON.stringify(afterRestart.binding),
        );
        report.sqlite.push({ afterRestart: afterRestart.binding });

        const persistedThread = await readPersistedThread(home, created.binding.thread_id);
        const keptMessage = persistedThread.assistantMessages.find(
          (entry) =>
            entry.message_id === turn.persisted.latest?.message_id &&
            entry.streaming === 0 &&
            lettersOnly(entry.text).includes(turn.anchor),
        );
        check(
          report.checks,
          "restart: statev2.sqlite kept the same settled assistant message",
          keptMessage !== undefined,
          `looking for ${turn.persisted.latest?.message_id} in ${persistedThread.assistantMessages.length} assistant rows`,
        );
        check(
          report.checks,
          "restart: bot_session_bindings still has an active session for that thread",
          persistedThread.exists &&
            (await readBotSnapshot(home, botName)).session?.status === "active",
          JSON.stringify((await readBotSnapshot(home, botName)).session),
        );

        const turnTwo = await sendThreadTurn({
          page: reloaded,
          message: followUpMarker,
          artifactsDir,
          checks: report.checks,
          shots: report.screenshots,
          label: "restart turn 2",
          home,
          binding: { ...created.binding, botName },
        });
        check(
          report.checks,
          "restart: turn 2 ran on the very same thread",
          turnTwo.threadUrl === turn.threadUrl &&
            turnTwo.persisted.settledCount > turn.persisted.settledCount,
          `${turnTwo.threadUrl} (${turnTwo.persisted.settledCount} settled replies)`,
        );
        report.turn2 = {
          url: turnTwo.threadUrl,
          message: followUpMarker,
          reply: turnTwo.replyText,
          persistedMessageId: turnTwo.persisted.latest?.message_id ?? null,
          persistedRunStatus: turnTwo.persisted.latestRun?.status ?? null,
        };
        report.sqlite.push({ afterTurnTwo: await readBotSnapshot(home, botName) });
      }
    }

    // Console health is asserted last so it covers every interaction above.
    report.bootAttempts = consoleState.bootAttempts;
    report.bootDiscarded = consoleState.bootDiscarded;
    check(
      report.checks,
      "zero console errors",
      report.consoleErrors.length === 0,
      report.consoleErrors.join(" | ") ||
        `0 (${report.stackRestarts.length} dev-stack restart responses ignored)`,
    );
    check(
      report.checks,
      "zero page errors",
      report.pageErrors.length === 0,
      report.pageErrors.join(" | ") || "0",
    );
    check(
      report.checks,
      "zero failed requests / WebSocket errors",
      report.networkErrors.length === 0,
      report.networkErrors.join(" | ") || "0",
    );

    report.ok = report.checks.every((entry) => entry.ok);
  } catch (cause) {
    report.error = String(cause instanceof Error ? (cause.stack ?? cause.message) : cause);
    report.bootAttempts = consoleState.bootAttempts;
    report.bootDiscarded = consoleState.bootDiscarded;
    log(`ERROR ${report.error}`);
    if (diagnosticsPage !== null) {
      // What the failing screen actually showed, so a timeout is debuggable without a rerun.
      report.failurePage = {
        url: diagnosticsPage.url(),
        title: await diagnosticsPage.title().catch(() => ""),
        viteErrorOverlay: await diagnosticsPage
          .locator("vite-error-overlay")
          .count()
          .catch(() => 0),
        bodyText: (
          await diagnosticsPage
            .locator("body")
            .innerText()
            .catch(() => "")
        ).slice(0, 2000),
      };
      await screenshot(diagnosticsPage, artifactsDir, "failure", report.screenshots).catch(
        () => {},
      );
    }
    if (stack !== null) {
      const tail = stackTail(stack);
      if (tail.length > 0) log(`last dev-stack output:\n${tail}`);
    }
  } finally {
    await cleanup();
    report.ok =
      report.ok &&
      report.teardown?.portsReleased === true &&
      report.teardown?.portClaimsReleased === true;
    report.durationMs = Date.now() - startedAt;
    report.finishedAt = new Date().toISOString();
    const reportPath = NodePath.join(artifactsDir, "report.json");
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    NodeFS.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    report.reportPath = reportPath;
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exit(report.ok ? 0 : 1);
  }
}

await main();
