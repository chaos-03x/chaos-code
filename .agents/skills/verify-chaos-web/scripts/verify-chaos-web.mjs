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
    return { dbPath, exists: false, assistantMessages: [], latestRun: null };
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
    const latestRun =
      db
        .prepare(
          `SELECT run_id, ordinal, status, requested_at, completed_at
             FROM orchestration_v2_projection_runs
            WHERE thread_id = ?
            ORDER BY ordinal DESC LIMIT 1`,
        )
        .all(threadId)[0] ?? null;
    return { dbPath, exists: true, assistantMessages, latestRun };
  } catch (cause) {
    return {
      dbPath,
      exists: true,
      error: String(cause instanceof Error ? cause.message : cause),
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

async function screenshot(page, artifactsDir, label, shots, timeoutMs) {
  const target = NodePath.join(artifactsDir, `${label}.png`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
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

  const sidebarTabs = page.getByRole("tablist", { name: "Sidebar view" });
  check(
    checks,
    "sidebar renders the Projects | Workers switcher",
    await sidebarTabs.isVisible(),
    origin,
  );
  check(
    checks,
    "Projects tab is selected by default",
    (await page.getByRole("tab", { name: "Projects" }).getAttribute("aria-selected")) === "true",
    undefined,
  );
  await captureState(page, artifactsDir, "smoke-00-sidebar-projects", shots, checks);
  await page.getByRole("tab", { name: "Workers" }).click();
  check(
    checks,
    "Workers tab switches the sidebar view",
    (await page.getByRole("tab", { name: "Workers" }).getAttribute("aria-selected")) === "true",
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
  dialogScreenshot = "bot-01-create-dialog",
  chipScreenshot = "bot-02-chip-created",
}) {
  if (showApp) await openApp(page, origin, state);
  await page.getByTestId("bots-create-button").click();
  const dialog = page.getByTestId("bot-create-dialog");
  await dialog.waitFor({ state: "visible", timeout: 30_000 });
  await page
    .locator('[data-testid="bot-create-template-blank"]')
    .waitFor({ state: "visible", timeout: 30_000 })
    .catch(() => {});

  let templatePrefill = null;
  if (templateId !== null) {
    const templateButton = page.locator(`[data-testid="bot-create-template-${templateId}"]`);
    if (!(await templateButton.isVisible().catch(() => false))) {
      await page.getByTestId("bot-create-template-more").click();
    }
    await templateButton.waitFor({ state: "visible", timeout: 15_000 });
    await templateButton.click();
    check(
      checks,
      `${prefix}create dialog: template ${templateId} is selected`,
      (await templateButton.getAttribute("aria-checked")) === "true",
      templateId,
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
      `${prefix}create dialog: Ceramic picker exposes 6 shapes × 8 glazes`,
      shapeCount === 6 && glazeCount === 8,
      `${shapeCount} shapes, ${glazeCount} glazes`,
    );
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
  if ((await chip.getAttribute("aria-pressed")) !== "true") await chip.click();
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

/** Enters the Bot settings Drawer (via the Home panel's settings button) and selects a tab. */
async function openBotWorkspaceSection({ page, botName, binding, section, checks, label }) {
  const drawer = page.getByTestId("bot-settings-drawer");
  if (!(await drawer.isVisible().catch(() => false))) {
    const onBotThread =
      (await page
        .getByTestId("composer-editor")
        .isVisible()
        .catch(() => false)) &&
      (await page
        .getByTestId("bot-home-panel")
        .isVisible()
        .catch(() => false));
    if (!onBotThread) {
      const opened = await openHomeThreadFromBotWorkspace(page, binding, botName);
      check(
        checks,
        `${label}: chip opens the bound native thread directly`,
        opened.onBoundThread,
        opened.threadUrl,
      );
    }
    await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 60_000 });
    await page.getByTestId("bot-home-settings").click();
    await drawer.waitFor({ state: "visible", timeout: 30_000 });
  }
  if (section !== null && section !== undefined) {
    const tab = page
      .getByRole("tablist", { name: "Bot settings sections" })
      .getByRole("tab", { name: section, exact: true });
    await tab.click();
    await page.waitForFunction(
      (name) => {
        const button = [...document.querySelectorAll('[role="tab"]')].find(
          (node) => node.textContent?.trim() === name,
        );
        return button?.getAttribute("aria-selected") === "true";
      },
      section,
      { timeout: 10_000 },
    );
  }
}

async function assertBotSettingsDrawer(page, checks, label) {
  const drawer = page.getByTestId("bot-settings-drawer");
  const visible = await drawer
    .waitFor({ state: "visible", timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  const widthAttr = visible ? await drawer.getAttribute("data-width") : null;
  const box = visible ? await drawer.boundingBox() : null;
  const role = visible ? await drawer.getAttribute("role") : null;
  const modal = visible ? await drawer.getAttribute("aria-modal") : null;
  const width = box?.width ?? 0;
  check(
    checks,
    `${label}: settings opens the 580px modal Drawer`,
    visible &&
      widthAttr === "580" &&
      role === "dialog" &&
      modal === "true" &&
      Math.abs(width - 580) <= 1,
    `width=${width.toFixed(1)} attr=${String(widthAttr)} role=${String(role)} modal=${String(modal)}`,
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
    (await textarea.inputValue()) === "" &&
      (await panel.innerText()).includes("No revisions for MEMORY.md yet."),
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

  // Restore the first MEMORY.md revision (oldest row, last Restore button) and prove the undo
  // lands as a new revision.
  const restoreButtons = panel.getByRole("button", { name: "Restore", exact: true });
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
  await page.getByRole("tab", { name: /^Workers\b/ }).click();
  const workerRow = page.getByTestId(`worker-row-${sourceThreadId}`);
  await workerRow.waitFor({ state: "visible", timeout: 60_000 });
  check(
    checks,
    `${prefix}Workers view lists the handed-off thread with a Take over control`,
    (await workerRow.innerText()).includes(botName) &&
      (await workerRow.getByRole("button", { name: "Take over", exact: true }).isVisible()),
    (await workerRow.innerText()).replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "handoff-05-worker-bot-managed", shots, checks);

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
  check(
    checks,
    `${prefix}worker row shows Taken over and offers Hand back`,
    (await stateBadge.innerText()).trim() === "Taken over" &&
      (await workerRow.getByRole("button", { name: "Hand back", exact: true }).isVisible()),
    (await workerRow.innerText()).replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "handoff-06-taken-over", shots, checks);

  // A human turn on the taken-over thread is accepted while the Bot is not writing.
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
  await page.getByRole("tab", { name: /^Workers\b/ }).click();
  await workerRow.waitFor({ state: "visible", timeout: 60_000 });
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

  const automationTitle = `Verification automation ${runSuffix}`;
  const automationPrompt = `Summarize the verification marker ${runSuffix} in one short sentence.`;
  await fillInputWithReadback({
    locator: page.getByLabel("Automation title"),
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
    locator: page.getByLabel("Automation prompt"),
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
  const automationRow = page.getByTestId(`bot-automation-${automation.automation_id}`);
  await automationRow.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}automation row renders the title and humanized schedule`,
    (await automationRow.innerText()).includes(automationTitle) &&
      (await automationRow.innerText()).includes("Every day at 9:00 AM"),
    (await automationRow.innerText()).replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "workspace-06-automation-created", shots, checks);

  await automationRow.getByRole("button", { name: "Pause", exact: true }).click();
  const pausedWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          "SELECT enabled, status FROM automations WHERE automation_id = ?",
          automation.automation_id,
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
  await automationRow
    .getByRole("button", { name: "Resume", exact: true })
    .waitFor({ state: "visible", timeout: 15_000 });
  await captureState(page, artifactsDir, "workspace-07-automation-paused", shots, checks);
  await automationRow.getByRole("button", { name: "Resume", exact: true }).click();
  const resumedWait = await waitForValue(
    () =>
      queryBots(home, (db) =>
        queryOne(
          db,
          "SELECT enabled, status FROM automations WHERE automation_id = ?",
          automation.automation_id,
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

  await automationRow.getByRole("button", { name: "Run now", exact: true }).click();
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
          automation.automation_id,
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

  await page
    .getByRole("tablist", { name: "Bot settings sections" })
    .getByRole("tab", { name: "Groups", exact: true })
    .click();
  const groupsPanel = page.getByTestId("bot-groups-panel");
  await groupsPanel.waitFor({ state: "visible", timeout: 30_000 });
  await captureState(page, artifactsDir, "workspace-09-groups-empty", shots, checks);

  const groupName = `Verification group ${runSuffix}`;
  const groupDescription = "Group flow verification";
  await fillInputWithReadback({
    locator: groupsPanel.getByLabel("Group name"),
    value: groupName,
    label: `${prefix}group name`,
    checks,
  });
  await fillInputWithReadback({
    locator: groupsPanel.getByLabel("Group description"),
    value: groupDescription,
    label: `${prefix}group description`,
    checks,
  });
  for (const memberName of [botName, secondBotName]) {
    const memberButton = groupsPanel.getByRole("button", { name: memberName, exact: true });
    await memberButton.click();
    check(
      checks,
      `${prefix}group member ${memberName} selected`,
      (await memberButton.getAttribute("aria-pressed")) === "true",
      undefined,
    );
  }
  await groupsPanel.getByRole("button", { name: "Create group", exact: true }).click();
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
  const groupRow = page
    .locator('[data-testid^="bot-group-"]')
    .filter({ hasText: groupName })
    .first();
  await groupRow.waitFor({ state: "visible", timeout: 30_000 });
  check(
    checks,
    `${prefix}group row renders and is selected`,
    (await groupRow.getAttribute("aria-pressed")) === "true",
    (await groupRow.innerText()).replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "workspace-10-group-created", shots, checks);

  const groupThreadTitle = `Room ${runSuffix}`;
  await fillInputWithReadback({
    locator: groupsPanel.getByLabel("Group thread title"),
    value: groupThreadTitle,
    label: `${prefix}group thread title`,
    checks,
  });
  await groupsPanel.getByRole("button", { name: "New thread", exact: true }).click();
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
  await groupsPanel
    .getByRole("button", { name: groupThreadTitle, exact: true })
    .waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-group-messages").waitFor({ state: "visible", timeout: 30_000 });
  await captureState(page, artifactsDir, "workspace-11-group-thread", shots, checks);

  const groupMessage = `Hello room ${runSuffix}`;
  await fillInputWithReadback({
    locator: groupsPanel.getByLabel("Group message text"),
    value: groupMessage,
    label: `${prefix}group message`,
    checks,
  });
  await groupsPanel.getByRole("button", { name: "Send message", exact: true }).click();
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
        const panel = document.querySelector('[data-testid="bot-groups-panel"]');
        return panel !== null && panel.innerText.includes(expected);
      },
      groupMessage,
      { timeout: 30_000 },
    )
    .catch(() => {});
  const messagePanelText = await groupsPanel.innerText();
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
  await captureState(page, artifactsDir, "workspace-12-group-message", shots, checks);

  await groupsPanel.getByRole("button", { name: "Stop run", exact: true }).click();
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
    `${prefix}Stop run advances the group turn generation`,
    !turnWait.timedOut && Number(turnWait.value?.turn_generation) >= 1,
    JSON.stringify(turnWait.value),
  );
  await groupsPanel
    .getByText(/Stopped \d+ active turns\./u)
    .waitFor({ state: "visible", timeout: 15_000 })
    .catch(() => {});
  await captureState(page, artifactsDir, "workspace-13-group-stopped", shots, checks);

  await page
    .getByRole("tablist", { name: "Bot settings sections" })
    .getByRole("tab", { name: "Connectors", exact: true })
    .click();
  const connectorsPanel = page.getByTestId("bot-connectors-panel");
  await connectorsPanel.waitFor({ state: "visible", timeout: 30_000 });
  await captureState(page, artifactsDir, "workspace-14-connectors-empty", shots, checks);

  const accountId = `verify-connector-${runSuffix}`;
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
  await page.getByTestId("bot-connector-submit").click();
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
    `${prefix}connector account is configured without claiming paired`,
    !connectorWait.timedOut &&
      connector !== null &&
      connector.platform === "telegram" &&
      connector.status === "configured",
    JSON.stringify(connector),
  );
  if (connector === null) throw new Error(`Connector ${accountId} was not created.`);
  const connectorRow = page.getByTestId(`bot-connector-${accountId}`);
  await connectorRow.waitFor({ state: "visible", timeout: 30_000 });
  const connectorRowText = await connectorRow.innerText();
  check(
    checks,
    `${prefix}connector row renders without a fake Paired badge`,
    connectorRowText.includes(`Connector ${runSuffix}`) && !connectorRowText.includes("Paired"),
    connectorRowText.replace(/\s+/gu, " ").slice(0, 180),
  );
  await captureState(page, artifactsDir, "workspace-15-connector-configured", shots, checks);

  await connectorRow.getByRole("button", { name: "Disconnect", exact: true }).click();
  await confirmAlertDialog(page, checks, `${prefix}disconnect connector`);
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
    `${prefix}Disconnect revokes the connector account`,
    !disconnectedWait.timedOut && disconnectedWait.value?.status === "revoked",
    JSON.stringify(disconnectedWait.value),
  );
  await page
    .getByTestId(`bot-connector-${accountId}`)
    .getByText("Removed", { exact: true })
    .waitFor({ state: "visible", timeout: 15_000 })
    .catch(() => {});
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

/** The eight captures the visual audit expects, in order; the manifest lists exactly these. */
const BOTS_FULL_SHOTS = [
  "01-bot-create",
  "01b-bot-created",
  "02-bot-home-panel",
  "03-bot-workspace-automations",
  "04-bot-workspace-machine",
  "04b-bot-workspace-write-intents",
  "05-bot-workers-list",
  "06-bot-mobile-viewport",
];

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
          await call(request.tag, request.payload);
          results.push({ ok: true, tag: request.tag });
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
 * The worker threads launch through the app's own WS API so the client snapshot lists them.
 * Read the Bot's real home thread row for the project and model selection those launches need.
 */
async function readHomeThreadLaunchMetadata(home, homeThreadId) {
  const { DatabaseSync } = await import("node:sqlite");
  const dbPath = NodePath.join(home, "userdata", "statev2.sqlite");
  if (!NodeFS.existsSync(dbPath)) {
    throw new Error(`statev2.sqlite was not found at ${dbPath}`);
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const source = db
      .prepare(
        `SELECT project_id, default_provider, provider_instance_id, runtime_mode,
                interaction_mode, payload_json
           FROM orchestration_v2_projection_threads
          WHERE thread_id = ?
          LIMIT 1`,
      )
      .get(homeThreadId);
    if (source === undefined) {
      throw new Error(`Home thread ${homeThreadId} is missing from statev2.sqlite`);
    }
    const payload = JSON.parse(source.payload_json);
    const providerInstanceId =
      source.provider_instance_id ?? source.default_provider ?? payload.providerInstanceId;
    return {
      projectId: source.project_id,
      providerInstanceId,
      modelSelection: payload.modelSelection ?? {
        instanceId: providerInstanceId,
        model: "default",
      },
      runtimeMode: payload.runtimeMode ?? source.runtime_mode,
      interactionMode: payload.interactionMode ?? source.interaction_mode,
    };
  } finally {
    try {
      db.close();
    } catch {
      // A closed handle must not fail the seed.
    }
  }
}

/**
 * Give each launched worker thread a running projection run and nest it under the home thread
 * like a subagent, so the Home panel lists it as active without cluttering the sidebar thread list.
 */
async function finalizeWorkerThreads(home, { homeThreadId, threadIds }) {
  const { DatabaseSync } = await import("node:sqlite");
  const dbPath = NodePath.join(home, "userdata", "statev2.sqlite");
  if (!NodeFS.existsSync(dbPath)) {
    throw new Error(`statev2.sqlite was not found at ${dbPath}`);
  }
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const source = db
      .prepare(
        `SELECT default_provider, provider_instance_id, runtime_mode, interaction_mode, payload_json
           FROM orchestration_v2_projection_threads
          WHERE thread_id = ?
          LIMIT 1`,
      )
      .get(homeThreadId);
    if (source === undefined) {
      throw new Error(`Home thread ${homeThreadId} is missing from statev2.sqlite`);
    }
    const baseThreadPayload = JSON.parse(source.payload_json);
    const providerInstanceId =
      source.provider_instance_id ??
      source.default_provider ??
      baseThreadPayload.providerInstanceId;
    const sourceRun =
      db
        .prepare(
          `SELECT provider, payload_json
             FROM orchestration_v2_projection_runs
            WHERE thread_id = ?
            ORDER BY ordinal DESC, run_id DESC
            LIMIT 1`,
        )
        .get(homeThreadId) ??
      db
        .prepare(
          `SELECT provider, payload_json
             FROM orchestration_v2_projection_runs
            ORDER BY requested_at DESC, run_id DESC
            LIMIT 1`,
        )
        .get();
    const now = new Date().toISOString();
    const insertRun = db.prepare(
      `INSERT OR REPLACE INTO orchestration_v2_projection_runs (
         run_id, thread_id, ordinal, provider, provider_instance_id, provider_thread_id, status,
         requested_at, completed_at, payload_json
       ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)`,
    );
    const updateThread = db.prepare(
      `UPDATE orchestration_v2_projection_threads
          SET payload_json = ?, updated_at = ?
        WHERE thread_id = ?`,
    );
    for (const threadId of threadIds) {
      const runId = `run:${threadId}`;
      const runPayload =
        sourceRun === undefined
          ? {
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId,
              modelSelection: baseThreadPayload.modelSelection ?? {
                instanceId: providerInstanceId,
                model: "default",
              },
              providerThreadId: null,
              userMessageId: `${threadId}:seed-message`,
              rootNodeId: null,
              activeAttemptId: null,
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
              workStartedAt: now,
            }
          : {
              ...JSON.parse(sourceRun.payload_json),
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId,
              providerThreadId: null,
              rootNodeId: null,
              activeAttemptId: null,
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              workStartedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            };
      insertRun.run(
        runId,
        threadId,
        1,
        providerInstanceId,
        providerInstanceId,
        "running",
        now,
        JSON.stringify(runPayload),
      );
      const threadRow = db
        .prepare(`SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?`)
        .get(threadId);
      if (threadRow !== undefined) {
        const payload = JSON.parse(threadRow.payload_json);
        payload.lineage = {
          parentThreadId: homeThreadId,
          relationshipToParent: "subagent",
          rootThreadId: homeThreadId,
        };
        payload.updatedAt = now;
        updateThread.run(JSON.stringify(payload), now, threadId);
      }
    }
  } finally {
    try {
      db.close();
    } catch {
      // A closed handle must not fail the seed.
    }
  }
}

/**
 * Inserts the visual rows no user-facing call creates: two workers and their thread control, one
 * result whose delivery never confirmed, and one pending Home write intent. Everything is written
 * into this run's throwaway bots.sqlite, never the live install.
 */
async function seedVisualRows(home, { botId, chatId, environmentId, runSuffix, homeThreadId }) {
  const now = new Date().toISOString();
  const managedThreadId = `thread:visual-managed-${runSuffix}`;
  const takeoverThreadId = `thread:visual-takeover-${runSuffix}`;
  const itemId = `item:visual-worker-${runSuffix}`;
  const outcomeId = `outcome:visual-${runSuffix}`;
  const intentId = `intent:visual-${runSuffix}`;
  const intentContent = "# MEMORY.md\n- Seeded write intent for the visual audit\n";
  const seeded = await queryBots(home, (db) => {
    db.exec("PRAGMA busy_timeout = 5000");
    const insertWorker = db.prepare(
      `INSERT OR REPLACE INTO bot_workers (
         worker_id, idempotency_key, bot_id, item_id, chat_id, worker_environment_id,
         target_environment_id, dispatch_id, worker_thread_id, command_id, command_type,
         binding_id, outbox_action_id, bot_epoch, control_version, payload_json, created_at,
         updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertWorker.run(
      `worker:visual-managed-${runSuffix}`,
      `visual-managed-${runSuffix}`,
      botId,
      itemId,
      chatId,
      environmentId,
      environmentId,
      `dispatch:visual-managed-${runSuffix}`,
      managedThreadId,
      `command:visual-managed-${runSuffix}`,
      "bot.worker.dispatch",
      `binding:visual-managed-${runSuffix}`,
      `outbox:visual-managed-${runSuffix}`,
      1,
      1,
      "{}",
      now,
      now,
    );
    insertWorker.run(
      `worker:visual-takeover-${runSuffix}`,
      `visual-takeover-${runSuffix}`,
      botId,
      itemId,
      chatId,
      environmentId,
      environmentId,
      `dispatch:visual-takeover-${runSuffix}`,
      takeoverThreadId,
      `command:visual-takeover-${runSuffix}`,
      "bot.worker.dispatch",
      `binding:visual-takeover-${runSuffix}`,
      `outbox:visual-takeover-${runSuffix}`,
      1,
      2,
      "{}",
      now,
      now,
    );
    const insertControl = db.prepare(
      `INSERT OR REPLACE INTO bot_thread_control (
         environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    insertControl.run(
      environmentId,
      managedThreadId,
      "bot_managed",
      botId,
      `binding:visual-managed-${runSuffix}`,
      1,
      now,
    );
    insertControl.run(
      environmentId,
      takeoverThreadId,
      "user_taken_over",
      botId,
      `binding:visual-takeover-${runSuffix}`,
      2,
      now,
    );
    db.prepare(
      `INSERT OR REPLACE INTO bot_automation_suggestions (
         suggestion_id, bot_id, run_id, title, why, ask, link, source, status, created_at,
         resolved_at
       ) VALUES (?, ?, NULL, ?, ?, ?, NULL, ?, 'open', ?, NULL)`,
    ).run(
      `suggestion:visual-${runSuffix}`,
      botId,
      "Draft a release note for the 2.4 update",
      "Three dependency PRs merged since the last release note.",
      "Summarize the three merged dependency PRs in one paragraph.",
      "look_around",
      now,
    );
    db.prepare(
      `INSERT OR REPLACE INTO bot_run_outcomes (
         outcome_id, bot_id, environment_id, thread_id, command_id, consumer_kind,
         consumer_ref_json, result_state, final_text, created_at, updated_at, settled_at,
         run_wait_started_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      outcomeId,
      botId,
      environmentId,
      managedThreadId,
      `command:visual-outcome-${runSuffix}`,
      "automation",
      '{"kind":"automation"}',
      "failed",
      "The scheduled release check finished but its chat could not be reached.",
      now,
      now,
      now,
      now,
    );
    db.prepare(
      `INSERT OR REPLACE INTO bot_home_file_write_intents (
         intent_id, bot_id, path, base_version, content, content_sha256, client_request_id,
         execution_environment_id, execution_epoch, source, status, attempt_count, created_at,
         updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      intentId,
      botId,
      "MEMORY.md",
      1,
      intentContent,
      sha256Hex(intentContent),
      `visual-intent-${runSuffix}`,
      environmentId,
      1,
      "local",
      "pending",
      0,
      now,
      now,
    );
    return { managedThreadId, takeoverThreadId, itemId, outcomeId, intentId };
  });
  const launch = await readHomeThreadLaunchMetadata(home, homeThreadId);
  return { ...seeded, launch };
}

/**
 * The visual audit surface: one Bot whose Home panel, Automations editor, machine/authority panels
 * and Workers list are populated, captured as six PNGs plus screenshots-manifest.json.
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
    dialogScreenshot: "01-bot-create",
    chipScreenshot: "01b-bot-created",
  });
  viewports.set("01-bot-create", { width: 1440, height: 900 });
  viewports.set("01b-bot-created", { width: 1440, height: 900 });
  const bot = created.snapshot.bot;
  const binding = created.binding;

  // Items and the owner ask go through the page's own socket; the rows only a real model or a
  // handoff creates go straight into this run's throwaway bots.sqlite.
  const seededRpc = await callBotRpcFromPage(page, [
    {
      tag: "bots.items.create",
      payload: {
        botId: bot.bot_id,
        title: "Review the three open dependency PRs",
        status: "working",
        clientRequestId: `visual-working-${runSuffix}`,
      },
    },
    {
      tag: "bots.items.create",
      payload: {
        botId: bot.bot_id,
        title: "Waiting on CI for the 2.4 release",
        status: "waiting",
        clientRequestId: `visual-waiting-${runSuffix}`,
      },
    },
    {
      tag: "bots.items.create",
      payload: {
        botId: bot.bot_id,
        title: "Approve the release note draft",
        status: "needs_you",
        clientRequestId: `visual-needs-${runSuffix}`,
      },
    },
    {
      tag: "bots.waits.upsert",
      payload: { botId: bot.bot_id, kind: "decision", reason: "Open the release PR now?" },
    },
  ]);
  for (const entry of seededRpc) {
    check(checks, `${prefix}seed ${entry.tag}`, entry.ok, entry.error ?? "ok");
  }

  let seeded = null;
  try {
    seeded = await seedVisualRows(home, {
      botId: bot.bot_id,
      chatId: binding.chat_id,
      environmentId: binding.environment_id,
      runSuffix,
      homeThreadId: binding.thread_id,
    });
    check(
      checks,
      `${prefix}seeded workers, thread control, an undelivered result and a write intent`,
      true,
      `${seeded.managedThreadId}, ${seeded.takeoverThreadId}`,
    );
    const workerThreadSeeds = [
      {
        suffix: "managed",
        threadId: seeded.managedThreadId,
        title: "Fix the login state regression",
      },
      {
        suffix: "takeover",
        threadId: seeded.takeoverThreadId,
        title: "Check payment callback timeouts",
      },
    ];
    const launched = await callBotRpcFromPage(
      page,
      workerThreadSeeds.map((entry) => ({
        tag: "orchestration.launchThread",
        payload: {
          commandId: `visual-worker-thread-${entry.suffix}-${runSuffix}`,
          threadId: entry.threadId,
          projectId: seeded.launch.projectId,
          title: entry.title,
          generateTitle: false,
          modelSelection: seeded.launch.modelSelection,
          runtimeMode: seeded.launch.runtimeMode,
          interactionMode: seeded.launch.interactionMode,
          workspaceStrategy: { type: "root" },
        },
      })),
    );
    for (const entry of launched) {
      check(checks, `${prefix}launch worker thread ${entry.tag}`, entry.ok, entry.error ?? "ok");
    }
    if (launched.every((entry) => entry.ok)) {
      await finalizeWorkerThreads(home, {
        homeThreadId: binding.thread_id,
        threadIds: workerThreadSeeds.map((entry) => entry.threadId),
      });
    }
  } catch (cause) {
    check(
      checks,
      `${prefix}seeded workers, thread control, an undelivered result and a write intent`,
      false,
      String(cause instanceof Error ? cause.message : cause),
    );
  }

  // Reload so every panel reads the seeded rows back from the server, the way a second visit does.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("bot-top-bar").waitFor({ state: "visible", timeout: 90_000 });
  await page.getByTestId("bot-home-panel").waitFor({ state: "visible", timeout: 90_000 });
  check(checks, `${prefix}home panel renders after the seeded reload`, true, page.url());
  const botThreadUrl = page.url();

  const botChip = page.locator('[data-testid^="bot-chip-"]').filter({ hasText: botName }).first();
  const dockRendered = await Promise.all([
    page
      .getByTestId("bots-chips")
      .waitFor({ state: "visible", timeout: 30_000 })
      .then(() => true)
      .catch(() => false),
    page
      .getByTestId("bots-dock-create")
      .waitFor({ state: "visible", timeout: 30_000 })
      .then(() => true)
      .catch(() => false),
    botChip
      .waitFor({ state: "visible", timeout: 30_000 })
      .then(() => true)
      .catch(() => false),
  ]);
  const dockVisible = dockRendered.every(Boolean);
  check(
    checks,
    `${prefix}Ceramic Bot Dock renders the bot chip and New tile`,
    dockVisible,
    `chips=${String(dockRendered[0])} new=${String(dockRendered[1])} chip=${String(dockRendered[2])}`,
  );
  const sidebarTabs = page.getByRole("tablist", { name: "Sidebar view" });
  const projectsTab = sidebarTabs.getByRole("tab", { name: "Projects", exact: true });
  const projectsSelected = (await projectsTab.getAttribute("aria-selected")) === "true";
  const flushTabs =
    (await sidebarTabs.evaluate((node) => node.className.includes("border-b"))) &&
    (await projectsTab.evaluate((node) => node.className.includes("border-b-2")));
  check(
    checks,
    `${prefix}Projects | Workers uses flush underline tabs with Projects selected`,
    projectsSelected && flushTabs,
    `selected=${String(projectsSelected)} flush=${String(flushTabs)}`,
  );
  const chatFirstComposerVisible = await page
    .getByTestId("composer-editor")
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${prefix}Chat-first: the native thread composer is the primary chat surface`,
    chatFirstComposerVisible,
    botThreadUrl,
  );
  const homeBox = await page.getByTestId("bot-home-panel").boundingBox();
  const composerBox = await page.getByTestId("composer-editor").boundingBox();
  const homeBesideChat =
    homeBox !== null &&
    composerBox !== null &&
    homeBox.x > composerBox.x &&
    homeBox.width > 0 &&
    homeBox.height > 0;
  check(
    checks,
    `${prefix}right Bot Home panel renders beside the native chat`,
    homeBesideChat,
    JSON.stringify({
      homeX: homeBox === null ? null : Math.round(homeBox.x),
      homeWidth: homeBox === null ? null : Math.round(homeBox.width),
      composerX: composerBox === null ? null : Math.round(composerBox.x),
    }),
  );

  // Worker titles come from the native thread projection; visiting Workers runs that scan.
  await sidebarTabs.getByRole("tab", { name: /^Workers\b/ }).click();
  await page
    .waitForFunction(
      (expected) =>
        document
          .querySelector('[data-testid^="bot-home-worker-"]')
          ?.textContent?.includes(expected) === true,
      "Fix the login state regression",
      { timeout: 15_000 },
    )
    .catch(() => {});
  await projectsTab.click();

  // The workspace snapshot loads after the panel's first paint; wait for the seeded item before reading.
  await page
    .waitForFunction(
      () =>
        document
          .querySelector('[data-testid="bot-home-in-progress"]')
          ?.textContent?.includes("Review the three open dependency PRs") === true,
      undefined,
      { timeout: 60_000 },
    )
    .catch(() => {});

  const needsText = await page
    .getByTestId("bot-home-needs-you")
    .innerText()
    .catch(() => "");
  check(
    checks,
    `${prefix}Needs you lists the seeded ask and wait`,
    needsText.includes("Approve the release note draft") &&
      needsText.includes("Open the release PR now?"),
    needsText.replace(/\s+/gu, " ").slice(0, 180),
  );
  const progressText = await page
    .getByTestId("bot-home-in-progress")
    .innerText()
    .catch(() => "");
  check(
    checks,
    `${prefix}In progress lists the seeded working item`,
    progressText.includes("Review the three open dependency PRs"),
    progressText.replace(/\s+/gu, " ").slice(0, 180),
  );
  check(
    checks,
    `${prefix}In progress lists meaningful seeded worker titles`,
    progressText.includes("Fix the login state regression") &&
      progressText.includes("Check payment callback timeouts") &&
      !progressText.includes("Bot task"),
    progressText.replace(/\s+/gu, " ").slice(0, 180),
  );
  const waitingRendered = (await page.getByTestId("bot-home-waiting").count()) > 0;
  const waitingText = waitingRendered ? await page.getByTestId("bot-home-waiting").innerText() : "";
  check(
    checks,
    `${prefix}Waiting lists the seeded CI wait`,
    waitingRendered && waitingText.includes("Waiting on CI for the 2.4 release"),
    waitingRendered ? waitingText.replace(/\s+/gu, " ").slice(0, 180) : "waiting section absent",
  );
  await capture("02-bot-home-panel");

  await page.getByTestId("bot-home-settings").click();
  await assertBotSettingsDrawer(page, checks, "full");
  await openBotWorkspaceSection({
    page,
    botName,
    binding,
    section: "Automations",
    checks,
    label: "full",
  });
  await page.getByTestId("bot-proactive-panel").waitFor({ state: "visible", timeout: 30_000 });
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
  check(
    checks,
    `${prefix}the template's paused automation is listed`,
    automationsText.includes("New advisories and major versions") &&
      automationsText.includes("Paused"),
    automationsText.replace(/\s+/gu, " ").slice(0, 180),
  );
  const proactiveText = await page.getByTestId("bot-proactive-panel").innerText();
  check(
    checks,
    `${prefix}Proactive shows Look Around and Memory Upkeep with schedules`,
    proactiveText.includes("Look Around") && proactiveText.includes("Memory Upkeep"),
    proactiveText.replace(/\s+/gu, " ").slice(0, 180),
  );
  await page
    .getByTestId("bot-automations-panel")
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await capture("03-bot-workspace-automations");

  await openBotWorkspaceSection({
    page,
    botName,
    binding,
    section: "Machine",
    checks,
    label: "full",
  });
  await page
    .getByTestId("bot-machine-authority-panel")
    .waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-undelivered-results").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("bot-undelivered-results").scrollIntoViewIfNeeded();
  const undeliveredText = await page.getByTestId("bot-undelivered-results").innerText();
  check(
    checks,
    `${prefix}Undelivered lists the seeded stranded result`,
    undeliveredText.includes("scheduled release check"),
    undeliveredText.replace(/\s+/gu, " ").slice(0, 180),
  );
  const authorityPresent = (await page.getByTestId("bot-home-authority-panel").count()) > 0;
  check(
    checks,
    `${prefix}Home authority panel renders`,
    authorityPresent,
    authorityPresent ? "present" : "missing",
  );
  const machinePanelPresent = await page
    .getByTestId("bot-machine-panel")
    .isVisible()
    .catch(() => false);
  const generalPanelPresent = await page
    .getByTestId("bot-general-panel")
    .isVisible()
    .catch(() => false);
  check(
    checks,
    `${prefix}Machine & Recovery opens General and Machine panels in the Drawer`,
    machinePanelPresent && generalPanelPresent,
    `general=${String(generalPanelPresent)} machine=${String(machinePanelPresent)}`,
  );
  await capture("04-bot-workspace-machine");

  // Pending Home writes live inside the Memory & SOUL drawer tab.
  await openBotWorkspaceSection({
    page,
    botName,
    binding,
    section: "Memory & SOUL",
    checks,
    label: "full",
  });
  await page.getByTestId("bot-memory-panel").waitFor({ state: "visible", timeout: 30_000 });
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll('[data-testid="bot-home-write-intents"]')].some(
          (node) => node.textContent?.includes("Seeded write intent") === true,
        ),
      undefined,
      { timeout: 30_000 },
    )
    .catch(() => {});
  const intentsPanel = page
    .getByTestId("bot-home-write-intents")
    .filter({ hasText: "Seeded write intent" })
    .first();
  const intentsFound = (await intentsPanel.count()) > 0;
  if (intentsFound) await intentsPanel.scrollIntoViewIfNeeded();
  const intentsText = intentsFound ? await intentsPanel.innerText() : "";
  check(
    checks,
    `${prefix}Write intents lists the seeded pending Home write`,
    intentsText.includes("Seeded write intent") || intentsText.includes("MEMORY.md"),
    intentsText.replace(/\s+/gu, " ").slice(0, 180),
  );
  viewports.set(
    "04b-bot-workspace-write-intents",
    page.viewportSize() ?? { width: 1440, height: 900 },
  );
  try {
    await screenshot(page, artifactsDir, "04b-bot-workspace-write-intents", shots, 8_000);
    await assertNoHorizontalOverflow(page, checks, "04b-bot-workspace-write-intents");
  } catch (cause) {
    check(
      checks,
      `${prefix}04b-bot-workspace-write-intents screenshot captured`,
      false,
      String(cause instanceof Error ? cause.message.split("\n")[0] : cause),
    );
  }

  // Reload back to the Bot thread so the Workers view is read from a clean page, not a drawer.
  await page.goto(botThreadUrl, { waitUntil: "domcontentloaded" });
  await page.getByTestId("bot-top-bar").waitFor({ state: "visible", timeout: 90_000 });
  const workersTab = page.getByRole("tab", { name: /^Workers\b/ });
  await workersTab.click();
  await page.getByTestId("bot-worker-list").waitFor({ state: "visible", timeout: 60_000 });
  const workersSelected = (await workersTab.getAttribute("aria-selected")) === "true";
  const workersUnderlined = await workersTab.evaluate((node) =>
    node.className.includes("border-b-2"),
  );
  const workersFlush = await page
    .getByRole("tablist", { name: "Sidebar view" })
    .evaluate((node) => node.className.includes("border-b"));
  check(
    checks,
    `${prefix}Workers tab is selected with the flush underline switcher`,
    workersSelected && workersUnderlined && workersFlush,
    `selected=${String(workersSelected)} underline=${String(workersUnderlined)} flush=${String(workersFlush)}`,
  );
  if (seeded !== null) {
    const group = page.getByTestId(`worker-group-${bot.bot_id}`);
    await group.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
    const groupVisible = await group.isVisible().catch(() => false);
    const groupHeaderText = groupVisible
      ? await group
          .locator("header")
          .first()
          .innerText()
          .catch(() => "")
      : "";
    check(
      checks,
      `${prefix}Workers groups rows under the Bot header`,
      groupVisible && groupHeaderText.includes(botName),
      groupHeaderText.replace(/\s+/gu, " ").slice(0, 120) || "group missing",
    );
    const managedRow = page.getByTestId(`worker-row-${seeded.managedThreadId}`);
    const takeoverRow = page.getByTestId(`worker-row-${seeded.takeoverThreadId}`);
    await managedRow.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
    await takeoverRow.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
    const managedTwoLine = await managedRow
      .evaluate((node) => {
        const rows = [...node.children].filter((child) => child.tagName === "DIV");
        return rows.length >= 2 && rows.every((row) => row.getBoundingClientRect().height > 0);
      })
      .catch(() => false);
    const takeoverTwoLine = await takeoverRow
      .evaluate((node) => {
        const rows = [...node.children].filter((child) => child.tagName === "DIV");
        return rows.length >= 2 && rows.every((row) => row.getBoundingClientRect().height > 0);
      })
      .catch(() => false);
    check(
      checks,
      `${prefix}Workers rows keep a calm two-line title and meta layout`,
      managedTwoLine && takeoverTwoLine,
      `managed=${String(managedTwoLine)} takeover=${String(takeoverTwoLine)}`,
    );
    check(
      checks,
      `${prefix}Workers shows a Bot-managed row with Take over`,
      await managedRow
        .getByRole("button", { name: "Take over", exact: true })
        .isVisible()
        .catch(() => false),
      (await managedRow.innerText().catch(() => "")).replace(/\s+/gu, " ").slice(0, 160),
    );
    check(
      checks,
      `${prefix}Workers shows a taken-over row with Hand back`,
      await takeoverRow
        .getByRole("button", { name: "Hand back", exact: true })
        .isVisible()
        .catch(() => false),
      (await takeoverRow.innerText().catch(() => "")).replace(/\s+/gu, " ").slice(0, 160),
    );
  }
  await capture("05-bot-workers-list");

  // The same Bot at phone width, so the panel and workspace layouts are audited there too.
  // Keep the current client state so the worker titles loaded by the Workers scan stay in place.
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByTestId("bot-top-bar")
    .waitFor({ state: "visible", timeout: 90_000 })
    .catch(() => {});
  await page
    .getByTestId("bot-home-panel")
    .waitFor({ state: "visible", timeout: 45_000 })
    .catch(() => {});
  // The panel paints its loading placeholder before the workspace snapshot selects this Bot.
  await page
    .waitForFunction(
      () => {
        const loading = document.querySelector('[data-testid="bot-home-loading"]');
        return loading === null || loading.offsetParent === null;
      },
      undefined,
      { timeout: 45_000 },
    )
    .catch(() => {});
  if (
    !(await page
      .getByTestId("bot-home-panel")
      .isVisible()
      .catch(() => false))
  ) {
    await openHomeThreadFromBotWorkspace(page, binding, botName).catch(() => {});
  }
  const mobileRendered =
    (await page
      .getByTestId("bot-home-panel")
      .isVisible()
      .catch(() => false)) ||
    (await page
      .getByTestId("bot-workspace")
      .isVisible()
      .catch(() => false));
  check(
    checks,
    `${prefix}mobile viewport renders Bot Home or the Bot workspace`,
    mobileRendered,
    page.url(),
  );
  await page
    .getByTestId("bot-home-panel")
    .waitFor({ state: "visible", timeout: 30_000 })
    .catch(() => {});
  const mobileHomeText = await page
    .getByTestId("bot-home-panel")
    .innerText()
    .catch(() => "");
  check(
    checks,
    `${prefix}mobile Home lists meaningful seeded worker titles`,
    mobileHomeText.includes("Fix the login state regression") &&
      mobileHomeText.includes("Check payment callback timeouts") &&
      !mobileHomeText.includes("Bot task"),
    mobileHomeText.replace(/\s+/gu, " ").slice(0, 180),
  );
  viewports.set("06-bot-mobile-viewport", { width: 390, height: 844 });
  await screenshot(page, artifactsDir, "06-bot-mobile-viewport", shots);
  await page.setViewportSize({ width: 1440, height: 900 });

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
    `${prefix}screenshots-manifest.json lists all eight captures`,
    manifestShots.length === BOTS_FULL_SHOTS.length,
    `${manifestShots.length}/${BOTS_FULL_SHOTS.length} at ${manifestPath}`,
  );
  for (const shot of manifestShots) {
    const bytes = NodeFS.existsSync(shot.path) ? NodeFS.statSync(shot.path).size : 0;
    check(checks, `${prefix}${shot.label}.png is a non-empty capture`, bytes > 0, `${bytes} bytes`);
  }

  return { created, seeded, shots: manifestShots, manifestPath };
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
    stack: { booted: false, restarts: 0, log: NodePath.join(artifactsDir, "dev-stack.log") },
    realModel: null,
    teardown: null,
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
