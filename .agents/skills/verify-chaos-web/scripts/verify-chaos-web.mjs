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

function usage() {
  process.stdout.write(
    [
      "Usage: node .agents/skills/verify-chaos-web/scripts/verify-chaos-web.mjs --mode <smoke|bot-create|restart>",
      "         [--keep-artifacts] [--artifacts-dir <dir>] [--home-dir <dir>] [--timeout <seconds>]",
      "",
      "  smoke        app boots cleanly, Bot sidebar and top bar render, zero console/page errors.",
      "  bot-create   blank Bot created through the UI dialog, native thread bound, one real turn.",
      "  restart      bot-create, then a full stack restart on the same home: history persists and",
      "               a follow-up turn still answers.",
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
    else if (options.mode === null && ["smoke", "bot-create", "restart"].includes(arg)) {
      options.mode = arg;
    } else if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!["smoke", "bot-create", "restart"].includes(options.mode ?? "")) {
    throw new Error(
      `--mode must be one of smoke, bot-create, restart (got ${String(options.mode)})`,
    );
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
      const bot = queryOne(db, "SELECT bot_id, name, status FROM bots WHERE name = ?", botName);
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
          `SELECT binding_id, environment_id, thread_id, provider_instance_id, status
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

async function screenshot(page, artifactsDir, label, shots) {
  const target = NodePath.join(artifactsDir, `${label}.png`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  await page.screenshot({ path: target, fullPage: false });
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
  const response = await context.request.post(`${origin}/api/auth/browser-session`, {
    data: { credential: token },
  });
  if (!response.ok()) {
    throw new Error(
      `Sign-in failed: HTTP ${response.status()} ${await response.text().catch(() => "")}`.trim(),
    );
  }
  return response.json();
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
  await screenshot(page, artifactsDir, "smoke-01-sidebar-workers", shots);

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
  await openApp(page, origin, state);
  await page.getByTestId("bots-create-button").click();
  const dialog = page.getByTestId("bot-create-dialog");
  await dialog.waitFor({ state: "visible", timeout: 30_000 });
  await fillInputWithReadback({
    locator: page.locator("#bot-create-name"),
    value: botName,
    label: "create dialog: Bot name",
    checks,
  });
  if (timeZone !== null) {
    const timezoneInput = page.locator("#bot-create-timezone");
    if (!(await timezoneInput.isVisible().catch(() => false))) {
      // Time zone lives inside the Advanced disclosure, which starts collapsed.
      await page.locator('[data-testid="bot-create-advanced"] summary').click();
    }
    await fillInputWithReadback({
      locator: timezoneInput,
      value: timeZone,
      label: "create dialog: time zone",
      checks,
    });
  }
  await screenshot(page, artifactsDir, "bot-01-create-dialog", shots);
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
    "create dialog accepted the Bot",
    errors.length === 0,
    errors.join(" | ") || `submitted via ${submittedWith}`,
  );
  await page
    .locator('[data-testid^="bot-chip-"]')
    .first()
    .waitFor({ state: "visible", timeout: 120_000 });
  await screenshot(page, artifactsDir, "bot-02-chip-created", shots);

  const snapshot = await waitForBinding(home, botName, 120_000);
  const binding = snapshot?.binding ?? null;
  check(
    checks,
    "bot row exists in bots.sqlite",
    snapshot?.bot !== null,
    JSON.stringify(snapshot?.bot),
  );
  check(
    checks,
    "home chat binding is current and ready",
    binding?.is_current === 1 && binding?.status === "ready" && Boolean(binding?.thread_id),
    JSON.stringify(binding),
  );
  if (!binding?.thread_id || !binding?.environment_id) {
    throw new Error("No native thread was bound to the new Bot's home chat; see binding above.");
  }
  return { snapshot, binding };
}

/** Bot chip -> bound native thread directly; workspace "Open thread" and retry stay as fallbacks. */
async function openHomeThreadFromBotWorkspace(page, binding) {
  const chip = page.locator('[data-testid^="bot-chip-"]').first();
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
    teardown: null,
    error: null,
  };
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
      report.teardown.portsStillOpen = report.teardown.portsReleased ? [] : ports;
      log(
        `teardown: portsReleased=${report.teardown.portsReleased} portClaimsReleased=${report.teardown.portClaimsReleased} tempDirRemoved=${report.teardown.tempDirRemoved} orphans=${report.teardown.orphanPidsKilled.length}`,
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
      const opened = await openHomeThreadFromBotWorkspace(page, created.binding);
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
        await screenshot(reloaded, artifactsDir, "restart-01-thread-history", report.screenshots);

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
