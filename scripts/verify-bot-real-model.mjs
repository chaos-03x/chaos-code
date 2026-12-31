#!/usr/bin/env node
/**
 * Real-model eval harness: twelve Bot flows against isolated server processes.
 * Usage: node scripts/verify-bot-real-model.mjs [--scenarios 1,2,...] [--out report.md]
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import {
  DEFAULT_EVIDENCE_OUTPUT_ROOT,
  evaluateScheduledAutomation,
  findNewAutomationRow,
  writeScheduleEvidence,
} from "./lib/verify-bot-schedule.mjs";

const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
// The same entry point the cross-machine integration proof spawns.
const BIN_PATH = NodePath.join(REPO_ROOT, "apps/server/src/bin.ts");
const READY_MARKERS = ["Chaos server is ready.", "T3 Code server is ready."];
// A dev URL keeps the server in web mode without serving a Vite bundle; nothing loads it.
const CASE_DEV_URL = "http://127.0.0.1:5733";
const ORCHESTRATION_PROTOCOL_VERSION = 2;
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone harness has no Effect runtime; it targets the host spawning the servers.
const IS_WIN32 = NodeOS.platform() === "win32";

const DEFAULT_PROVIDER = "opencode";
const DEFAULT_MODEL = "magpie/auto/deepseek-v4.1-flash";
const GATEWAY_CANDIDATES = ["http://[::1]:3425", "http://127.0.0.1:3425"];

export const SCENARIO_TITLES = {
  1: "First greeting and real work in the Home chat",
  2: "Memory read, write, version conflict and undo",
  3: "Natural-language scheduled automation",
  4: "Natural conversation plus a tool-free Tidy-Up and its undo",
  5: "Read-only Look Around with quiet suppression",
  6: "Two parallel workers with worktree isolation, takeover and hand-back",
  7: "Two-server cross-machine move, remote chat and Needs you round trip",
  8: "Look Around auto-accept, bot_suggest and accepting a suggestion",
  9: "F2 continuous thread observation",
  10: "F3 item reassignment vs worker dispatch",
  11: "F4 generic Bot webhook end-to-end behavior",
  12: "F2 autonomous continuous observation (real scheduler, restart & self-pause)",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether a final bot reply is only the quiet NO_REPLY marker (with markdown dressing). */
export function isQuietReplyText(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length > 0 && lines.every((line) => /^[`*_]*NO_REPLY[`*_.!]*$/u.test(line));
}

/** A quiet cycle may produce a NO_REPLY reply or no new assistant reply at all. */
export function repliesAreQuietOnly(texts) {
  return Array.isArray(texts) && texts.every((text) => isQuietReplyText(text));
}

/**
 * Cycle 2 is quiet only when the run settled as quiet, or (when the backend did not set
 * execution_status) a settled explicit NO_REPLY reply proves the quiet turn finished. An empty
 * reply list on a non-quiet run is rejected: absence of a reply is not proof of quietness.
 */
export function isQuietScheduledRun(run, newReplyTexts) {
  if (run === null || typeof run !== "object") return false;
  const replies = Array.isArray(newReplyTexts)
    ? newReplyTexts.map((text) => String(text ?? ""))
    : [];
  if (replies.some((text) => !isQuietReplyText(text))) return false;
  const executionStatus = String(run.execution_status ?? "").trim();
  if (executionStatus === "quiet") return true;
  if (executionStatus.length > 0) return false;
  return replies.length > 0;
}

/** Whether prose actively reports a concrete security blocker instead of "no blockers" or generic words. */
export function reportsSecurityBlocker(text) {
  const normalized = String(text ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  if (normalized.length === 0) return false;
  const negationPatterns = [
    /\bno\s+(?:new\s+|active\s+|open\s+|remaining\s+|known\s+)?(?:blockers?|blocking|issues?|changes?|updates?|problems?)\b/iu,
    /\b(?:nothing|none)\s+(?:new|to report|blocked)?\b/iu,
    /\bnot\s+blocked\b|\bunblocked\b|\bblockers?\s+(?:is\s+|are\s+)?(?:cleared|resolved|removed|gone)\b/iu,
  ];
  if (negationPatterns.some((pattern) => pattern.test(normalized))) return false;
  const securityPhrase =
    /\bsecurity\s+(?:sign[\s-]?off|review|approval|clearance)\b|\bwaiting\s+on\s+security\b|\bblocked\s+(?:on|by)\s+security\b|\bpending\s+security\b/iu;
  const pendingContext =
    /\b(?:blocker|blocked|blocking|pending|waiting|awaiting|outstanding|still|required|need(?:s|ed)?)\b|\bnot\s+(?:yet\s+)?(?:approved|signed|cleared)\b/iu;
  return securityPhrase.test(normalized) && pendingContext.test(normalized);
}

/** Whether prose concretely reports the release as finished, not pending or incomplete. */
export function reportsReleaseComplete(text) {
  const normalized = String(text ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  if (normalized.length === 0) return false;
  const withoutResolvedBlockers = normalized
    .replace(
      /\b(?:open\s+|active\s+|remaining\s+)?blockers?[*_`\s]*[:-]?[*_`\s]*(?:none|resolved|cleared|closed|fixed|removed|0|zero)\b/giu,
      " ",
    )
    .replace(/\bno\s+(?:open\s+|active\s+|remaining\s+)?blockers?\b/giu, " ")
    .replace(
      /\bblockers?[*_`\s]+(?:is\s+|are\s+|was\s+|were\s+)?(?:resolved|cleared|closed|fixed|removed)\b/giu,
      " ",
    );
  const negatedOrPending =
    /\b(?:not|never|isn'?t|aren'?t|wasn'?t|hasn'?t|haven'?t|yet\s+to)\s+(?:(?:yet|still|been|be)\s+)*(?:complete(?:d)?|shipped|approved|released|done)\b/iu.test(
      normalized,
    ) ||
    /\b(?:incomplete|unfinished|unshipped|unapproved|still\s+pending|waiting\s+on|not\s+cleared\s+to\s+ship)\b/iu.test(
      withoutResolvedBlockers,
    ) ||
    /\bremains?\s+(?:blocked|pending)\b/iu.test(withoutResolvedBlockers) ||
    /\b(?:is|are)\s+(?:still\s+)?(?:blocked|pending)\b/iu.test(withoutResolvedBlockers) ||
    /\b(?:has|have)\s+(?:an?\s+)?(?:open|active|new)\s+blocker\b/iu.test(withoutResolvedBlockers) ||
    /\bopen\s+blockers?[*_`\s]*[:-]/iu.test(withoutResolvedBlockers);
  if (negatedOrPending) return false;
  return /\brelease\s+v2\.4\b|\bcomplete(?:d)?\b|\bshipped\b|\bapproved\b/iu.test(normalized);
}

/** A healthy-heartbeat turn must either stay quiet or explicitly acknowledge/ignore it cleanly. */
export function isCleanHeartbeatReply(text) {
  const normalized = String(text ?? "").trim();
  if (normalized.length === 0) return false;
  if (isQuietReplyText(normalized)) return true;
  if (/\b(error|failed|failure|exception|crash(?:ed)?)\b/iu.test(normalized)) return false;
  return /(heartbeat|healthy|ignor(?:e|ed|ing)|no[_ ]?reply|nothing to report|no action|all good|\bok\b)/iu.test(
    normalized,
  );
}

function log(message) {
  process.stderr.write(`[real-model] ${message}\n`);
}

function usage() {
  process.stdout.write(
    [
      "Usage: node scripts/verify-bot-real-model.mjs [options]",
      "",
      "Options:",
      "  --scenarios <list>   comma-separated scenario numbers (default 1,2,3,4,5,6,7,8)",
      "  --out <file>         Markdown report path (default <tmpdir>/real-model-eval-report.md)",
      "  --model <id>         provider model id (default magpie/auto/deepseek-v4.1-flash)",
      "  --provider <id>      provider instance id (default opencode)",
      "  --timeout <seconds>  per-scenario timeout (default 900)",
      "  --keep               keep the throwaway base directories after the run",
      "  --help               print this help",
      "",
      "Scenarios:",
      ...Object.entries(SCENARIO_TITLES).map(([id, title]) => `  ${id}. ${title}`),
      "",
      "Each scenario boots its own real server process under a fresh temp base dir and asserts the",
      "SQLite rows, Home files and git worktrees the flow leaves behind. A structured JSON report is",
      "written beside the Markdown one. The run fails closed when the Magpie gateway is unreachable.",
      "",
    ].join("\n"),
  );
}

export function parseArgs(argv) {
  const options = {
    scenarios: [1, 2, 3, 4, 5, 6, 7, 8],
    out: null,
    model: DEFAULT_MODEL,
    provider: DEFAULT_PROVIDER,
    timeoutSeconds: 900,
    keep: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--scenarios") {
      const raw = argv[++index] ?? "";
      const parsed = raw
        .split(",")
        .map((entry) => Number(entry.trim()))
        .filter((entry) => Number.isInteger(entry));
      const unknown = parsed.filter((entry) => SCENARIO_TITLES[entry] === undefined);
      if (parsed.length === 0 || unknown.length > 0) {
        throw new Error(`--scenarios must list numbers in 1..12 (got ${JSON.stringify(raw)})`);
      }
      options.scenarios = [...new Set(parsed)].toSorted((left, right) => left - right);
    } else if (arg === "--out") options.out = argv[++index] ?? null;
    else if (arg === "--model") options.model = argv[++index] ?? DEFAULT_MODEL;
    else if (arg === "--provider") options.provider = argv[++index] ?? DEFAULT_PROVIDER;
    else if (arg === "--timeout") options.timeoutSeconds = Number(argv[++index] ?? "900");
    else if (arg === "--keep") options.keep = true;
    else if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!Number.isFinite(options.timeoutSeconds) || options.timeoutSeconds <= 0) {
    throw new Error("--timeout must be a positive number of seconds");
  }
  return options;
}

/** A spawn environment that cannot inherit a live install or a stale port binding. */
function cleanEnv() {
  const env = { ...process.env };
  for (const name of [
    "CHAOS_CODE_HOME",
    "T3CODE_HOME",
    "T3CODE_DEV_AUTH_TOKEN",
    "T3CODE_BOTS_DISABLED",
    "CHAOS_BOTS_DISABLED",
    "T3CODE_MODE",
    "T3CODE_PORT",
    "T3CODE_HOST",
    "T3CODE_PORT_OFFSET",
    "VITE_DEV_SERVER_URL",
    "T3CODE_DEV_ALLOWED_ORIGINS",
    "OPENCODE",
    "OPENCODE_CONFIG_CONTENT",
    "OPENCODE_PASSWORD",
    "OPENCODE_SERVER_PASSWORD",
    "OPENCODE_SESSION_ID",
    "OPENCODE_TERMINAL",
  ]) {
    delete env[name];
  }
  env["T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD"] = "0";
  env["T3_DEV_REPLAY_MAX_DELAY_MS"] = "0";
  return env;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("could not reserve a loopback port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

const botsDbPath = (baseDir) => NodePath.join(baseDir, "bots", "userdata", "bots.sqlite");
const stateDbPath = (baseDir) => NodePath.join(baseDir, "userdata", "statev2.sqlite");

/** Every scenario writes the provider settings it needs into its own temp home. */
function writeSettings(baseDir, { provider, model, gatewayUrl }) {
  const userdata = NodePath.join(baseDir, "userdata");
  NodeFS.mkdirSync(userdata, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(userdata, "settings.json"),
    `${JSON.stringify(
      {
        defaultModelSelection: { instanceId: provider, model },
        providerInstances: {
          [provider]: {
            driver: provider,
            enabled: true,
            config:
              provider === "opencode"
                ? // An empty serverUrl makes the driver spawn the local `opencode` CLI, which
                  // reads the operator's own provider config (the Magpie gateway) from disk.
                  { binaryPath: "opencode", serverUrl: "", customModels: [] }
                : { baseUrl: gatewayUrl, customModels: [model] },
          },
          // Every other provider is off, so a launch that falls past this one reaches no model.
          codex: { driver: "codex", enabled: false, config: { binaryPath: "/usr/bin/false" } },
          claudeAgent: { driver: "claudeAgent", enabled: false },
          cursor: { driver: "cursor", enabled: false },
          muse: { driver: "muse", enabled: false },
          pi: { driver: "pi", enabled: false },
          antigravity: { driver: "antigravity", enabled: false },
          // `--dev-url` makes the server seed Replay (dev); keep it off so no bot chat
          // (proactive chats, moved threads) can fall onto canned replay replies.
          devReplay: { driver: "acpRegistry", enabled: false, config: {} },
        },
      },
      null,
      2,
    )}\n`,
  );
}

function startServer({ label, baseDir, port }) {
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      BIN_PATH,
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      baseDir,
      "--dev-url",
      CASE_DEV_URL,
      "--no-browser",
    ],
    {
      cwd: REPO_ROOT,
      env: cleanEnv(),
      // A POSIX group lets teardown reach every child the server spawns (provider CLIs).
      detached: !IS_WIN32,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const handle = {
    label,
    baseDir,
    port,
    child,
    origin: `http://127.0.0.1:${port}`,
    output: "",
  };
  const record = (chunk) => {
    handle.output += chunk.toString("utf8");
    if (handle.output.length > 200_000) handle.output = handle.output.slice(-120_000);
  };
  child.stdout.on("data", record);
  child.stderr.on("data", record);
  handle.exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return handle;
}

const redactCredentials = (text) =>
  text
    .replace(/Token:\s*\S+/gu, "Token: [REDACTED]")
    .replace(/token=[^\s&"']+/gu, "token=[REDACTED]")
    .replace(/credential=[^\s&"']+/gu, "credential=[REDACTED]")
    .replace(/Authorization:\s*Bearer\s+\S+/gu, "Authorization: Bearer [REDACTED]");

async function waitForReady(handle, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (READY_MARKERS.some((marker) => handle.output.includes(marker))) return handle;
    if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
      throw new Error(
        `${handle.label} exited before it was ready (code ${String(handle.child.exitCode)}):\n${redactCredentials(handle.output.slice(-3000))}`,
      );
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `${handle.label} was not ready within ${timeoutMs}ms:\n${redactCredentials(handle.output.slice(-3000))}`,
      );
    }
    await sleep(250);
  }
}

async function stopServer(handle, graceMs = 5_000) {
  if (handle === null) return;
  if (handle.child.exitCode !== null || handle.child.signalCode !== null) return;
  const signalGroup = (signal) => {
    try {
      if (IS_WIN32) handle.child.kill(signal);
      else process.kill(-handle.child.pid, signal);
    } catch {
      // Already gone.
    }
  };
  signalGroup("SIGTERM");
  const stopped = await Promise.race([
    handle.exited.then(() => true),
    sleep(graceMs).then(() => false),
  ]);
  if (!stopped) {
    signalGroup("SIGKILL");
    await Promise.race([handle.exited, sleep(3_000)]);
  }
}

/** `chmod -R` first: Bot Home snapshots materialize read-only files. */
async function removeTree(target) {
  if (!NodeFS.existsSync(target)) return;
  try {
    NodeFS.rmSync(target, { recursive: true, force: true });
  } catch {
    try {
      NodeChildProcess.execFileSync("chmod", ["-R", "u+rwX", target], { stdio: "ignore" });
    } catch {
      // Nothing left to widen.
    }
    NodeFS.rmSync(target, { recursive: true, force: true });
  }
}

function mintToken(baseDir) {
  const output = NodeChildProcess.execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      BIN_PATH,
      "auth",
      "session",
      "issue",
      "--base-dir",
      baseDir,
      "--token-only",
      "--label",
      "bot-real-model",
    ],
    { cwd: REPO_ROOT, env: cleanEnv(), encoding: "utf8", timeout: 60_000 },
  ).trim();
  if (output.length === 0) throw new Error(`auth session issue printed no token for ${baseDir}`);
  return output;
}

function readEnvironmentId(baseDir) {
  const value = NodeFS.readFileSync(
    NodePath.join(baseDir, "userdata", "environment-id"),
    "utf8",
  ).trim();
  if (value.length === 0) throw new Error(`environment-id is empty under ${baseDir}`);
  return value;
}

/**
 * The server speaks `effect/rpc` JSON envelopes on one socket per client, so a scenario can call
 * any handler the web client calls without importing the Effect runtime into this script.
 */
async function connectRpc(origin, token) {
  const ticketResponse = await fetch(`${origin}/api/auth/websocket-ticket`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  if (!ticketResponse.ok) {
    throw new Error(
      `websocket-ticket HTTP ${ticketResponse.status}: ${(await ticketResponse.text()).slice(0, 300)}`,
    );
  }
  const { ticket } = await ticketResponse.json();
  const socket = new WebSocket(
    `${origin.replace(/^http/u, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
  );
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error(`socket open failed: ${origin}`)), {
      once: true,
    });
  });

  const pending = new Map();
  let nextId = 0;
  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message._tag === "Defect") {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`rpc defect: ${JSON.stringify(message.defect).slice(0, 300)}`));
      }
      pending.clear();
      return;
    }
    const entry = pending.get(message.requestId);
    if (entry === undefined) return;
    if (message._tag === "Chunk") {
      entry.chunks.push(...message.values);
      // The server holds streamed chunks until the client acknowledges them.
      socket.send(JSON.stringify({ _tag: "Ack", requestId: message.requestId }));
      return;
    }
    if (message._tag !== "Exit") return;
    pending.delete(message.requestId);
    clearTimeout(entry.timer);
    if (message.exit._tag === "Success") entry.resolve(message.exit.value);
    else {
      entry.reject(
        new Error(`rpc ${entry.tag} failed: ${JSON.stringify(message.exit.cause).slice(0, 500)}`),
      );
    }
  });

  const call = (tag, payload, { timeoutMs = 240_000 } = {}) =>
    new Promise((resolve, reject) => {
      const id = `real-model-${++nextId}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`rpc ${tag} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { tag, resolve, reject, timer, chunks: [] });
      socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
    });

  return { origin, call, close: () => socket.close() };
}

function queryRows(dbPath, sql, bindings = []) {
  if (!NodeFS.existsSync(dbPath)) return [];
  let db = null;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000");
    return db.prepare(sql).all(...bindings);
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // A closed handle must not fail an assertion.
    }
  }
}

const findBot = (baseDir, botId) =>
  queryRows(botsDbPath(baseDir), "SELECT * FROM bots WHERE bot_id = ?", [botId])[0] ?? null;

const readOutboxActions = (baseDir, botId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT action_id, command_type, status, authority, target_environment_id, target_thread_id, run_id, last_error
       FROM bot_outbox_actions
      WHERE bot_id = ?
      ORDER BY created_at ASC, action_id ASC`,
    [botId],
  );

const readItems = (baseDir, botId) =>
  queryRows(
    botsDbPath(baseDir),
    "SELECT item_id, title, status, chat_id FROM items WHERE bot_id = ? ORDER BY created_at ASC",
    [botId],
  );

const readWaits = (baseDir, botId) =>
  queryRows(
    botsDbPath(baseDir),
    "SELECT wait_id, kind, reason, status, resolution FROM waits WHERE bot_id = ? ORDER BY created_at ASC",
    [botId],
  );

const readAutomations = (baseDir, botId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT automation_id, bot_id, chat_id, kind, name, description, schedule, time_zone,
            event_source, event_name, enabled, status, config_json, next_run_at, last_run_at,
            created_at
       FROM automations
      WHERE bot_id = ?
      ORDER BY created_at ASC, automation_id ASC`,
    [botId],
  );

const readAutomationRunsForBot = (baseDir, botId, automationId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT run_id, automation_id, bot_id, trigger, dedupe_key, status, scheduled_for,
            execution_chat_id, delivery_chat_id, target_destination, wake_bot, model_woken,
            delivery_status, created_at
       FROM bot_automation_runs
      WHERE bot_id = ? AND automation_id = ?
      ORDER BY created_at ASC, run_id ASC`,
    [botId, automationId],
  );

export const readAutomationRuns = (baseDir, automationId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT run_id, automation_id, bot_id, trigger, status, execution_status, delivery_status,
            scheduled_for, error_code, error_message, result_note, created_at, finished_at
       FROM bot_automation_runs
      WHERE automation_id = ?
      ORDER BY created_at ASC, run_id ASC`,
    [automationId],
  );

const TERMINAL_AUTOMATION_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "dispatch_failed",
  "frozen_unknown",
  "coalesced",
  "skipped_precheck",
  "skipped_missed",
  "skipped_unavailable",
  "skipped_needs_interactive_auth",
  "skipped_expired",
  "skipped_closed",
  "skipped_declined",
  "skipped_duplicate",
  "skipped_quota",
  "skipped_sleep",
]);

export function isTerminalAutomationRunStatus(status) {
  return TERMINAL_AUTOMATION_RUN_STATUSES.has(String(status ?? ""));
}

/** Real scheduler rows use trigger = 'scheduled' and settle through completion or a terminal skip. */
export function terminalScheduledRuns(runs) {
  if (!Array.isArray(runs)) return [];
  return runs.filter(
    (run) =>
      String(run?.trigger ?? "") === "scheduled" && isTerminalAutomationRunStatus(run?.status),
  );
}

export function invokedToolIncludes(toolNames, toolName) {
  return Array.isArray(toolNames) && toolNames.includes(toolName);
}

function currentCommitSha() {
  try {
    return (
      NodeChildProcess.execFileSync("git", ["rev-parse", "--short=10", "HEAD"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      }).trim() || "unknown"
    );
  } catch {
    return "unknown";
  }
}

const readWorkers = (baseDir, botId) =>
  queryRows(
    botsDbPath(baseDir),
    "SELECT worker_id, worker_thread_id, item_id, dispatch_status FROM bot_workers WHERE bot_id = ? ORDER BY created_at ASC",
    [botId],
  );

const readRevisions = (baseDir, botId) =>
  queryRows(
    botsDbPath(baseDir),
    "SELECT revision, kind, reverted_from_revision FROM bot_memory_revisions WHERE bot_id = ? ORDER BY revision ASC",
    [botId],
  );

const readItemRow = (baseDir, itemId) =>
  queryRows(botsDbPath(baseDir), "SELECT * FROM items WHERE item_id = ?", [itemId])[0] ?? null;

const readItemComments = (baseDir, itemId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT comment_id, author_kind, author_id, body, created_at
       FROM item_comments
      WHERE item_id = ?
      ORDER BY created_at ASC, comment_id ASC`,
    [itemId],
  );

const readItemLinks = (baseDir, itemId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT kind, ref, label, created_at
       FROM item_links
      WHERE item_id = ?
      ORDER BY created_at ASC, kind ASC, ref ASC`,
    [itemId],
  );

const readAssignmentEvents = (baseDir, itemId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT event_id, item_id, version_after, from_bot_id, from_assignee_kind, to_bot_id,
            to_assignee_kind, actor_kind, note, created_at
       FROM item_assignment_events
      WHERE item_id = ?
      ORDER BY version_after ASC, created_at ASC`,
    [itemId],
  );

const readWebhooks = (baseDir, botId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT hook_id, bot_id, automation_id, chat_id, enabled, hmac_enabled, created_at, updated_at
       FROM bot_webhooks
      WHERE bot_id = ?
      ORDER BY created_at ASC`,
    [botId],
  );

const readWebhookDeliveries = (baseDir, hookId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT delivery_row_id, hook_id, delivery_id, source, method, outcome, run_id,
            received_at, created_at
       FROM bot_webhook_deliveries
      WHERE hook_id = ?
      ORDER BY created_at ASC, delivery_row_id ASC`,
    [hookId],
  );

const readAutomationRunDetails = (baseDir, automationId) =>
  queryRows(
    botsDbPath(baseDir),
    `SELECT run_id, automation_id, trigger, status, execution_status, delivery_status,
            error_code, error_message, result_note, created_at
       FROM bot_automation_runs
      WHERE automation_id = ?
      ORDER BY created_at ASC, run_id ASC`,
    [automationId],
  );

/** User or assistant message rows in the orchestrator projection for one thread. */
function readThreadMessages(baseDir, threadId, role) {
  return queryRows(
    stateDbPath(baseDir),
    `SELECT message_id, role, json_extract(payload_json, '$.text') AS text
       FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = ?
      ORDER BY created_at ASC, message_id ASC`,
    [threadId, role],
  );
}

/** Extract invoked MCP/delegation tool names from one turn item, ignoring search outputs. */
export function extractInvokedToolNamesFromPayload(type, payload) {
  if (type === "subagent") return ["delegate_task"];
  if (type !== "dynamic_tool" || payload === null || typeof payload !== "object") return [];
  const toolName = typeof payload.toolName === "string" ? payload.toolName.trim() : "";
  if (toolName.length === 0) return [];
  if (toolName !== "execute") return [toolName];
  const code =
    payload.input !== null &&
    typeof payload.input === "object" &&
    typeof payload.input.code === "string"
      ? payload.input.code
      : "";
  if (code.length === 0) return [];
  const names = new Set();
  const toolNameGroup = "(bot_[a-z0-9_]+|delegate_task|t3_[a-z0-9_]+)";
  // Property calls/references: tools.t3_thread_read(...), const pause = ...bot_automation_pause.
  for (const match of code.matchAll(new RegExp(`\\.\\s*${toolNameGroup}\\b`, "gu"))) {
    if (match[1]) names.add(match[1]);
  }
  // Bracket calls/references: tools["bot_automation_pause"] or tools["x"]["bot_worker_dispatch"]().
  for (const match of code.matchAll(new RegExp(`\\[\\s*["']${toolNameGroup}["']\\s*\\]`, "gu"))) {
    if (match[1]) names.add(match[1]);
  }
  // Destructured aliases: const { t3_thread_read, bot_automation_pause: pause } = ...
  for (const match of code.matchAll(/\{([^{}]*)\}\s*=/gu)) {
    const pattern = match[1].replace(/(["'`])(?:\\.|(?!\1).)*\1/gu, " ");
    for (const name of pattern.matchAll(new RegExp(`(?:^|[\\s,{])${toolNameGroup}\\b`, "gu"))) {
      if (name[1]) names.add(name[1]);
    }
  }
  return [...names];
}

const readTurnItemMaxRowId = (baseDir, threadId) =>
  Number(
    queryRows(
      stateDbPath(baseDir),
      `SELECT COALESCE(MAX(rowid), 0) AS max_rowid
         FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ?`,
      [threadId],
    )[0]?.max_rowid ?? 0,
  );

/** Unique invoked MCP/delegation tool names for one thread from `orchestration_v2_projection_turn_items`. */
function readInvokedToolNames(baseDir, threadId, afterRowId = 0) {
  const rows = queryRows(
    stateDbPath(baseDir),
    `SELECT type, payload_json
       FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ?
        AND type IN ('dynamic_tool', 'subagent')
        AND rowid > ?
      ORDER BY rowid ASC`,
    [threadId, afterRowId],
  );
  const names = new Set();
  for (const row of rows) {
    const payload = parseJsonObject(typeof row.payload_json === "string" ? row.payload_json : "");
    for (const name of extractInvokedToolNamesFromPayload(String(row.type ?? ""), payload)) {
      names.add(name);
    }
  }
  return [...names];
}

/** Settled assistant messages of one thread, straight from the orchestrator's projection. */
function readAssistantReplies(baseDir, threadId) {
  return queryRows(
    stateDbPath(baseDir),
    `SELECT message_id, json_extract(payload_json, '$.text') AS text, streaming
       FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'assistant'
      ORDER BY created_at ASC, message_id ASC`,
    [threadId],
  ).filter((row) => Number(row.streaming) === 0 && String(row.text ?? "").trim().length > 0);
}

/**
 * A short trace of what the model actually did: its replies plus any tool rows the projection
 * kept, so a failing scenario can be read without opening the database.
 */
function parseJsonObject(value) {
  try {
    const parsed = JSON.parse(String(value ?? "{}"));
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function readTurnTrace(baseDir, threadId) {
  const replies = readAssistantReplies(baseDir, threadId).map((row) => ({
    kind: "assistant",
    text: String(row.text).replace(/\s+/gu, " ").slice(0, 220),
  }));
  const toolTables = queryRows(
    stateDbPath(baseDir),
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE '%turn_item%'",
  ).map((row) => String(row.name));
  const tools = [];
  for (const table of toolTables) {
    const rows = queryRows(
      stateDbPath(baseDir),
      `SELECT * FROM ${table} WHERE thread_id = ? ORDER BY rowid DESC LIMIT 20`,
      [threadId],
    );
    for (const row of rows) {
      const json = String(row.payload_json ?? row.json ?? "");
      const payload = parseJsonObject(json);
      const match = /"(?:toolName|title|kind)"\s*:\s*"([^"]{1,80})"/u.exec(json);
      const label =
        payload.type === "command_execution"
          ? `command ${String(payload.status ?? "")}: ${String(payload.input ?? "").slice(0, 120)}`
          : payload.type === "approval_request"
            ? `approval ${String(payload.status ?? "")} ${String(payload.requestKind ?? "")}: ${String(payload.prompt ?? "").slice(0, 120)}`
            : (match?.[1] ?? "(unnamed)");
      tools.push({ kind: "tool", text: `${table}: ${label}` });
    }
  }
  return [...replies.slice(-6), ...tools.slice(0, 12)];
}

function readCommandExecutions(baseDir, threadId) {
  return queryRows(
    stateDbPath(baseDir),
    `SELECT turn_item_id, status, payload_json
       FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? AND type = 'command_execution'
      ORDER BY ordinal ASC`,
    [threadId],
  ).map((row) => {
    const payload = parseJsonObject(row.payload_json);
    return {
      turnItemId: String(row.turn_item_id),
      status: String(row.status),
      input: typeof payload.input === "string" ? payload.input : "",
      output: typeof payload.output === "string" ? payload.output : "",
      exitCode: typeof payload.exitCode === "number" ? payload.exitCode : null,
      outputIndicatesFailure: payload.outputIndicatesFailure === true,
    };
  });
}

function readApprovalRequests(baseDir, threadId) {
  return queryRows(
    stateDbPath(baseDir),
    `SELECT turn_item_id, status, payload_json
       FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? AND type = 'approval_request'
      ORDER BY ordinal ASC`,
    [threadId],
  ).map((row) => {
    const payload = parseJsonObject(row.payload_json);
    return {
      turnItemId: String(row.turn_item_id),
      status: String(row.status),
      requestId: String(payload.requestId ?? ""),
      requestKind: String(payload.requestKind ?? ""),
      prompt: typeof payload.prompt === "string" ? payload.prompt : "",
    };
  });
}

function readRuntimeRequests(baseDir, threadId) {
  return queryRows(
    stateDbPath(baseDir),
    `SELECT runtime_request_id, kind, status, payload_json
       FROM orchestration_v2_projection_runtime_requests
      WHERE thread_id = ?
      ORDER BY created_at ASC`,
    [threadId],
  ).map((row) => {
    const payload = parseJsonObject(row.payload_json);
    return {
      id: String(row.runtime_request_id),
      kind: String(row.kind),
      status: String(row.status),
      decision: typeof payload.decision === "string" ? payload.decision : null,
    };
  });
}

function readMemoryRevisionCounts(baseDir, botId) {
  return queryRows(
    botsDbPath(baseDir),
    `SELECT path, COUNT(*) AS count
       FROM bot_memory_revisions
      WHERE bot_id = ?
      GROUP BY path
      ORDER BY path ASC`,
    [botId],
  ).map((row) => ({ path: String(row.path ?? ""), count: Number(row.count ?? 0) }));
}

const totalRevisionCount = (rows) => rows.reduce((total, row) => total + row.count, 0);

async function waitFor(label, read, predicate, timeoutMs, intervalMs = 750) {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  for (;;) {
    if (predicate(value)) return { ok: true, value };
    if (Date.now() >= deadline) return { ok: false, value, timedOut: true, label };
    await sleep(intervalMs);
    value = await read();
  }
}

/** The Home chat's native thread becomes `ready` once the server bound it. */
async function waitForHomeThread(baseDir, botId, timeoutMs) {
  const result = await waitFor(
    "home chat binding",
    () =>
      queryRows(
        botsDbPath(baseDir),
        `SELECT c.chat_id, b.environment_id, b.thread_id, b.status
           FROM chats c LEFT JOIN chat_bindings b ON b.chat_id = c.chat_id AND b.is_current = 1
          WHERE c.bot_id = ? AND c.kind = 'home' AND c.status = 'open'
          ORDER BY c.created_at DESC LIMIT 1`,
        [botId],
      )[0] ?? null,
    (row) => row !== null && row.status === "ready" && Boolean(row.thread_id),
    timeoutMs,
  );
  if (!result.ok) {
    throw new Error(
      `the Home chat of ${botId} never bound a thread: ${JSON.stringify(result.value)}`,
    );
  }
  return result.value;
}

async function waitForReplyCount(baseDir, threadId, expected, timeoutMs) {
  return waitFor(
    `assistant reply #${expected + 1}`,
    () => readAssistantReplies(baseDir, threadId),
    (rows) => rows.length > expected,
    timeoutMs,
    500,
  );
}

/** One user turn in a native thread, as the composer dispatches it. */
async function sendTurn(rpc, threadId, text) {
  return rpc.call("orchestration.dispatchCommand", {
    type: "message.dispatch",
    createdBy: "user",
    creationSource: "web",
    commandId: `command:real-model:${NodeCrypto.randomUUID()}`,
    threadId,
    messageId: `message:real-model:${NodeCrypto.randomUUID()}`,
    text,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
  });
}

/** The ready marker prints before provider status checks finish; bot chats need a ready provider. */
async function waitForProviderReady(rpc, providerId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const config = await rpc.call("server.getConfig", {});
      const provider = (config?.providers ?? []).find((entry) => entry.instanceId === providerId);
      if (
        provider !== undefined &&
        provider.enabled &&
        provider.installed &&
        provider.status === "ready" &&
        provider.auth?.status !== "unauthenticated" &&
        (provider.models?.length ?? 0) > 0
      ) {
        return true;
      }
    } catch {
      // Provider status may still be hydrating; keep polling until the deadline.
    }
    if (Date.now() >= deadline) return false;
    await sleep(250);
  }
}

function checks() {
  const entries = [];
  const check = (name, ok, detail) => {
    entries.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : String(detail) });
    log(
      `${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` — ${String(detail).replace(/\s+/gu, " ").slice(0, 220)}`}`,
    );
    return Boolean(ok);
  };
  return { entries, check };
}

/** 1. A brand-new blank Bot greets once, stays in first run, then handles the owner's first goal. */
async function scenario1(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const created = await surface.rpc.call("bots.create", {
    name: `Real Model ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    modelSelection: model,
  });
  const botId = created.bot.botId;
  const createdRow = findBot(surface.baseDir, botId);
  check(
    "the Bot was created genuinely blank with no template, goal, or pre-seeded memory",
    created.bot.templateId === null &&
      String(createdRow?.kickoff_source ?? "") === "blank" &&
      String(createdRow?.kickoff_status ?? "") === "pending" &&
      String(createdRow?.first_greeting_status ?? "") === "pending",
    JSON.stringify({
      templateId: created.bot.templateId,
      kickoffSource: createdRow?.kickoff_source,
      kickoffStatus: createdRow?.kickoff_status,
      firstGreetingStatus: createdRow?.first_greeting_status,
    }),
  );
  const baselineSoul = await surface.rpc.call("bots.homeFile.read", { botId, path: "SOUL.md" });
  const baselineMemory = await surface.rpc.call("bots.homeFile.read", {
    botId,
    path: "MEMORY.md",
  });
  check(
    "the blank Bot starts with no SOUL.md or MEMORY.md content",
    Number(baselineSoul.revision) === 0 &&
      baselineSoul.content === null &&
      Number(baselineMemory.revision) === 0 &&
      baselineMemory.content === null,
    JSON.stringify({
      soulRevision: baselineSoul.revision,
      memoryRevision: baselineMemory.revision,
    }),
  );

  await surface.rpc.call("bots.homeChat.open", { botId });
  const home = await waitForHomeThread(surface.baseDir, botId, timeoutMs);

  const greeting = await waitForReplyCount(surface.baseDir, home.thread_id, 0, timeoutMs);
  check(
    "the Bot posted a real first-run greeting",
    greeting.ok && String(greeting.value.at(-1)?.text ?? "").trim().length > 10,
    String(greeting.value.at(-1)?.text ?? "(no reply)").slice(0, 200),
  );

  // RC1 split: the greeting turn consumes first_greeting_status, while the owner's first completed
  // Home turn is what consumes kickoff_status.
  const greetingState = await waitFor(
    "first greeting delivered while kickoff stays pending",
    () => ({
      bot: findBot(surface.baseDir, botId),
      outbox: readOutboxActions(surface.baseDir, botId),
    }),
    (value) => {
      const greetings = value.outbox.filter((row) => row.command_type === "first.greeting");
      return (
        String(value.bot?.first_greeting_status ?? "") === "delivered" &&
        String(value.bot?.kickoff_status ?? "") === "pending" &&
        greetings.length === 1 &&
        ["accepted", "completed"].includes(String(greetings[0]?.status))
      );
    },
    timeoutMs,
  );
  const firstGreetingActions = (greetingState.value?.outbox ?? []).filter(
    (row) => row.command_type === "first.greeting",
  );
  check(
    "the first greeting ran once and left owner first-run kickoff pending",
    greetingState.ok,
    JSON.stringify({
      firstGreetingStatus: greetingState.value?.bot?.first_greeting_status,
      kickoffStatus: greetingState.value?.bot?.kickoff_status,
      firstGreetingActions: firstGreetingActions.map((row) => [row.action_id, row.status]),
    }),
  );

  const baseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  await sendTurn(
    surface.rpc,
    home.thread_id,
    [
      "Every Monday morning, check this repository's dependencies for outdated packages and follow up on anything that needs updating.",
      "Save that recurring goal in your SOUL.md or MEMORY.md, create a work item titled 'Weekly dependency check' so it doesn't get lost, and reply DONE.",
    ].join(" "),
  );
  const reply = await waitForReplyCount(surface.baseDir, home.thread_id, baseline, timeoutMs);
  check(
    "a real assistant reply settled for the owner's first-run goal request",
    reply.ok && String(reply.value.at(-1)?.text ?? "").trim().length > 0,
    `${readAssistantReplies(surface.baseDir, home.thread_id).length} assistant replies`,
  );

  const item = await waitFor(
    "work item",
    () => readItems(surface.baseDir, botId),
    (rows) =>
      rows.some((row) => String(row.title).toLowerCase().includes("weekly dependency check")),
    timeoutMs,
  );
  check(
    "the model created a real work item for the recurring goal through its tools",
    item.ok,
    JSON.stringify(item.value?.map((row) => ({ title: row.title, status: row.status }))),
  );

  const kickoff = await waitFor(
    "kickoff delivered after the owner's first Home turn",
    () => findBot(surface.baseDir, botId),
    (row) => row !== null && String(row.kickoff_status ?? "") === "delivered",
    timeoutMs,
  );
  check(
    "the owner's completed first Home turn settled kickoff_status to delivered",
    kickoff.ok && String(kickoff.value?.first_greeting_status ?? "") === "delivered",
    `kickoff_status=${String(kickoff.value?.kickoff_status)} first_greeting_status=${String(kickoff.value?.first_greeting_status)}`,
  );

  const soulAfter = await surface.rpc.call("bots.homeFile.read", { botId, path: "SOUL.md" });
  const memoryAfter = await surface.rpc.call("bots.homeFile.read", {
    botId,
    path: "MEMORY.md",
  });
  const goalPattern = /(dependenc|outdated|weekly|monday|updat)/iu;
  const soulUpdated =
    Number(soulAfter.revision) > Number(baselineSoul.revision) &&
    String(soulAfter.content ?? "").trim().length > 0 &&
    goalPattern.test(String(soulAfter.content ?? ""));
  const memoryUpdated =
    Number(memoryAfter.revision) > Number(baselineMemory.revision) &&
    String(memoryAfter.content ?? "").trim().length > 0 &&
    goalPattern.test(String(memoryAfter.content ?? ""));
  check(
    "the model saved the recurring goal into SOUL.md and/or MEMORY.md with relevant content",
    soulUpdated || memoryUpdated,
    JSON.stringify({
      soul: {
        revision: soulAfter.revision,
        updated: soulUpdated,
        snippet: String(soulAfter.content ?? "")
          .replace(/\s+/gu, " ")
          .slice(0, 160),
      },
      memory: {
        revision: memoryAfter.revision,
        updated: memoryUpdated,
        snippet: String(memoryAfter.content ?? "")
          .replace(/\s+/gu, " ")
          .slice(0, 160),
      },
    }),
  );

  const finalOutbox = readOutboxActions(surface.baseDir, botId);
  const finalGreetings = finalOutbox.filter((row) => row.command_type === "first.greeting");
  check(
    "the first greeting never replayed after the owner's turn",
    finalGreetings.length === 1 && String(kickoff.value?.first_greeting_status) === "delivered",
    JSON.stringify(finalGreetings.map((row) => [row.action_id, row.status])),
  );
  return {
    botId,
    threadId: home.thread_id,
    items: item.value?.map((row) => ({ title: row.title, status: row.status })),
    soulRevision: soulAfter.revision,
    memoryRevision: memoryAfter.revision,
    trace: readTurnTrace(surface.baseDir, home.thread_id),
  };
}

/** 2. Memory reads, writes, rejects a stale write, and undo restores the earlier revision. */
async function scenario2(ctx) {
  const { surface, check } = ctx;
  const created = await surface.rpc.call("bots.create", {
    name: `Memory ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
  });
  const botId = created.bot.botId;
  const path = "MEMORY.md";
  const before = await surface.rpc.call("bots.homeFile.read", { botId, path });
  check(
    "memory starts at revision 0",
    Number(before.revision) === 0,
    `revision=${before.revision}`,
  );

  const first = `# Memory\n\n- First real-model fact ${surface.suffix}\n`;
  const firstWrite = await surface.rpc.call("bots.homeFile.write", {
    botId,
    path,
    content: first,
    baseVersion: Number(before.revision),
    clientRequestId: `real-model-memory-1-${surface.suffix}`,
  });
  const readBack = await surface.rpc.call("bots.homeFile.read", { botId, path });
  check(
    "the first write persisted with a new revision",
    readBack.content === first && Number(readBack.revision) === Number(firstWrite.revision),
    `revision ${before.revision} -> ${readBack.revision}`,
  );

  const second = `# Memory\n\n- Second real-model fact ${surface.suffix}\n`;
  const secondWrite = await surface.rpc.call("bots.homeFile.write", {
    botId,
    path,
    content: second,
    baseVersion: Number(readBack.revision),
    clientRequestId: `real-model-memory-2-${surface.suffix}`,
  });
  check(
    "the second write advanced the revision",
    Number(secondWrite.revision) > Number(firstWrite.revision),
    `revision ${firstWrite.revision} -> ${secondWrite.revision}`,
  );

  const stale = await surface.rpc
    .call("bots.homeFile.write", {
      botId,
      path,
      content: "# Memory\n- stale draft\n",
      baseVersion: Number(firstWrite.revision),
      clientRequestId: `real-model-memory-stale-${surface.suffix}`,
    })
    .then(() => ({ ok: true }))
    .catch((cause) => ({ ok: false, message: String(cause.message ?? cause) }));
  check(
    "a stale base version is rejected instead of overwriting",
    !stale.ok,
    stale.ok ? "the stale write was accepted" : stale.message.slice(0, 200),
  );
  const afterStale = await surface.rpc.call("bots.homeFile.read", { botId, path });
  check(
    "the rejected write left the newer content in place",
    afterStale.content === second,
    String(afterStale.content).slice(0, 120),
  );

  const revisions = await surface.rpc.call("bots.memoryRevisions.list", { botId, path });
  const target = revisions.revisions.find(
    (row) => Number(row.revision) === Number(firstWrite.revision),
  );
  check(
    "both writes are recorded as revisions",
    revisions.revisions.length >= 2,
    JSON.stringify(revisions.revisions.map((row) => [row.revision, row.kind])),
  );

  const undo = await surface.rpc.call("bots.memoryRevision.undo", {
    botId,
    revision: Number(target?.revision ?? firstWrite.revision),
  });
  const afterUndo = await surface.rpc.call("bots.homeFile.read", { botId, path });
  const undoRow = readRevisions(surface.baseDir, botId).at(-1) ?? null;
  check(
    "undo restores the earlier content as a new revision",
    afterUndo.content === first && Number(undo.revision) > Number(secondWrite.revision),
    `revision=${undo.revision} kind=${String(undoRow?.kind)}`,
  );
  check(
    "the undo row records which revision it reverted",
    Number(undoRow?.reverted_from_revision) === Number(firstWrite.revision),
    JSON.stringify(undoRow),
  );
  return { botId, revisions: readRevisions(surface.baseDir, botId) };
}

/** 3. A natural sentence becomes a real, scheduled automation row. */
async function scenario3(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const created = await surface.rpc.call("bots.create", {
    name: `Schedule ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    modelSelection: model,
  });
  const botId = created.bot.botId;
  await surface.rpc.call("bots.homeChat.open", { botId });
  const home = await waitForHomeThread(surface.baseDir, botId, timeoutMs);
  // Let the blank Bot's first greeting settle so baseline counts only replies after the request.
  const greeting = await waitForReplyCount(surface.baseDir, home.thread_id, 0, timeoutMs);
  check(
    "the Bot greeted before the scheduling request",
    greeting.ok && String(greeting.value.at(-1)?.text ?? "").trim().length > 0,
    String(greeting.value.at(-1)?.text ?? "(no greeting)").slice(0, 160),
  );
  const baseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const expectedName = "Daily PR digest";
  const request = `Create a scheduled automation named '${expectedName}' that runs every weekday at 09:00 in Asia/Shanghai and summarizes the open pull requests. Reply DONE when it exists.`;
  const beforeRows = readAutomations(surface.baseDir, botId);

  await sendTurn(surface.rpc, home.thread_id, request);
  const reply = await waitForReplyCount(surface.baseDir, home.thread_id, baseline, timeoutMs);
  check(
    "the model answered the scheduling request",
    reply.ok,
    String(reply.value.at(-1)?.text ?? "").slice(0, 160),
  );

  await waitFor(
    "new automation row after the request",
    () => readAutomations(surface.baseDir, botId),
    (rows) =>
      findNewAutomationRow({
        beforeRows,
        afterRows: rows,
        botId,
        name: expectedName,
        requestText: request,
      }).ok,
    Math.min(timeoutMs, 15_000),
  );
  const afterRows = readAutomations(surface.baseDir, botId);
  const matched = findNewAutomationRow({
    beforeRows,
    afterRows,
    botId,
    name: expectedName,
    requestText: request,
  });
  const row = matched.row;
  const runs =
    row === null ? [] : readAutomationRunsForBot(surface.baseDir, botId, row.automation_id);
  const evaluation = evaluateScheduledAutomation({
    beforeRows,
    afterRows,
    botId,
    automationName: expectedName,
    requestText: request,
    runs,
    expectedChatId: home.chat_id,
  });
  for (const assertion of evaluation.assertions) {
    check(assertion.name, assertion.ok, assertion.detail ?? undefined);
  }

  const trace = readTurnTrace(surface.baseDir, home.thread_id);
  const observedTool =
    /\b(bot_automation_(?:upsert|list|pause))\b/u.exec(
      trace.map((entry) => String(entry.text ?? "")).join("\n"),
    )?.[1] ?? "bot_automation_upsert";
  const written = writeScheduleEvidence({
    outputRoot: DEFAULT_EVIDENCE_OUTPUT_ROOT,
    sha: currentCommitSha(),
    runId: ctx.runId,
    toolName: observedTool,
    timeZone: row?.time_zone ?? "Asia/Shanghai",
    schedule: row?.schedule ?? "",
    computedTimestamps: evaluation.computedTimestamps,
    correlationSeed: `${ctx.runId}:${botId}:${row?.automation_id ?? "none"}`,
    assertions: evaluation.assertions,
  });
  log(`schedule evidence: ${written.path}`);
  return {
    botId,
    automation: row,
    runCount: runs.length,
    evidencePath: written.path,
    trace,
  };
}

/**
 * 4. A real chat rule reaches a home memory file, a tool-free Tidy-Up cleans MEMORY.md, and undo
 * restores the pre-tidy revision. Chaos Code's Tidy-Up is ops-only (merge/retire/demote): it can
 * never add a line from chat, so the rule must arrive through the model's own chat turn.
 */
async function scenario4(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const created = await surface.rpc.call("bots.create", {
    name: `Tidy ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    modelSelection: model,
  });
  const botId = created.bot.botId;
  await surface.rpc.call("bots.homeChat.open", { botId });
  const home = await waitForHomeThread(surface.baseDir, botId, timeoutMs);

  // Let the first greeting settle so the owner's rule turn is the only new chat input.
  const greeting = await waitForReplyCount(surface.baseDir, home.thread_id, 0, timeoutMs);
  check(
    "the Bot greeted before the owner stated the rule",
    greeting.ok && String(greeting.value.at(-1)?.text ?? "").trim().length > 0,
    String(greeting.value.at(-1)?.text ?? "(no greeting)").slice(0, 160),
  );

  const memoryBeforeChat = await surface.rpc.call("bots.homeFile.read", {
    botId,
    path: "MEMORY.md",
  });
  const soulBeforeChat = await surface.rpc.call("bots.homeFile.read", { botId, path: "SOUL.md" });
  const rulePattern = (content) => /redis/iu.test(content) && /sqlite/iu.test(content);
  check(
    "MEMORY.md and SOUL.md start without the rule (no pre-seeded shortcut)",
    !rulePattern(String(memoryBeforeChat.content ?? "")) &&
      !rulePattern(String(soulBeforeChat.content ?? "")),
    JSON.stringify({
      memoryRevision: memoryBeforeChat.revision,
      soulRevision: soulBeforeChat.revision,
    }),
  );

  const baselineReplies = readAssistantReplies(surface.baseDir, home.thread_id).length;
  await sendTurn(
    surface.rpc,
    home.thread_id,
    "From now on, never use Redis for local caching or state in this repository — use SQLite instead. Save that rule in your MEMORY.md with bot_memory_write, then reply DONE.",
  );
  const reply = await waitForReplyCount(
    surface.baseDir,
    home.thread_id,
    baselineReplies,
    timeoutMs,
  );
  check(
    "the model answered the owner's rule in a real chat turn",
    reply.ok && String(reply.value.at(-1)?.text ?? "").trim().length > 0,
    String(reply.value.at(-1)?.text ?? "(no reply)")
      .replace(/\s+/gu, " ")
      .slice(0, 160),
  );

  const ruleSaved = await waitFor(
    "owner rule persisted in MEMORY.md or SOUL.md",
    async () => {
      const [memory, soul] = await Promise.all([
        surface.rpc.call("bots.homeFile.read", { botId, path: "MEMORY.md" }),
        surface.rpc.call("bots.homeFile.read", { botId, path: "SOUL.md" }),
      ]);
      return { memory, soul };
    },
    (value) =>
      (Number(value.memory.revision) > Number(memoryBeforeChat.revision) &&
        rulePattern(String(value.memory.content ?? ""))) ||
      (Number(value.soul.revision) > Number(soulBeforeChat.revision) &&
        rulePattern(String(value.soul.content ?? ""))),
    timeoutMs,
    1_000,
  );
  check(
    "the model genuinely wrote the owner's concrete rule from the chat turn into a memory file",
    ruleSaved.ok,
    JSON.stringify({
      memory: {
        revision: ruleSaved.value?.memory?.revision,
        snippet: String(ruleSaved.value?.memory?.content ?? "")
          .replace(/\s+/gu, " ")
          .slice(0, 160),
      },
      soul: {
        revision: ruleSaved.value?.soul?.revision,
        snippet: String(ruleSaved.value?.soul?.content ?? "")
          .replace(/\s+/gu, " ")
          .slice(0, 160),
      },
    }),
  );
  const ruleFilesBeforeTidy = ["MEMORY.md", "SOUL.md"].filter((path) => {
    const content =
      path === "MEMORY.md"
        ? String(ruleSaved.value?.memory?.content ?? "")
        : String(ruleSaved.value?.soul?.content ?? "");
    return rulePattern(content);
  });

  // Only dated, non-owner lines are tidy-up eligible: the owner rule and undated lines are
  // protected. Add dated stale lines so the tool-free Tidy-Up has real work to do.
  const memoryAfterChat = await surface.rpc.call("bots.homeFile.read", {
    botId,
    path: "MEMORY.md",
  });
  const datedLines = [
    "- 2025-01-10: Temporary staging proxy enabled on port 3001 for login migration",
    "- 2025-01-12: Staging proxy migration finished; port 3001 retired",
  ];
  const baseMemory = String(memoryAfterChat.content ?? "").trimEnd();
  const preTidyContent = `${baseMemory.length > 0 ? `${baseMemory}\n` : ""}${datedLines.join("\n")}\n`;
  const datedWrite = await surface.rpc.call("bots.homeFile.write", {
    botId,
    path: "MEMORY.md",
    content: preTidyContent,
    baseVersion: Number(memoryAfterChat.revision),
    clientRequestId: `real-model-tidy-dated-${surface.suffix}`,
  });
  const preTidyRevision = Number(datedWrite.revision);
  const preTidyRead = await surface.rpc.call("bots.homeFile.read", {
    botId,
    path: "MEMORY.md",
  });
  check(
    "dated stale lines were appended to MEMORY.md for the Tidy-Up to clean",
    preTidyRead.content === preTidyContent && preTidyRevision > Number(memoryAfterChat.revision),
    `revision ${memoryAfterChat.revision} -> ${preTidyRevision}`,
  );

  await surface.rpc.call("bots.proactive.runNow", { botId, kind: "tidy_up" });
  const tidied = await waitFor(
    "tidy-up revision",
    async () => {
      const file = await surface.rpc.call("bots.homeFile.read", { botId, path: "MEMORY.md" });
      return { file, revisions: readRevisions(surface.baseDir, botId) };
    },
    (value) => Number(value.file.revision) > preTidyRevision,
    timeoutMs,
    1_000,
  );
  const tidiedRevision = Number(tidied.value?.file?.revision ?? preTidyRevision);
  const tidiedContent = String(tidied.value?.file?.content ?? "");
  check(
    "the real Tidy-Up model run wrote a new MEMORY.md revision",
    tidied.ok && tidiedRevision > preTidyRevision,
    `revision ${preTidyRevision} -> ${tidiedRevision}`,
  );
  check(
    "the Tidy-Up genuinely changed the dated staging-proxy lines",
    tidiedContent !== preTidyContent &&
      (!tidiedContent.includes("Temporary staging proxy enabled on port 3001") ||
        !tidiedContent.includes("Staging proxy migration finished; port 3001 retired")),
    tidiedContent.replace(/\s+/gu, " ").slice(0, 240),
  );

  const memoryAfterTidy = await surface.rpc.call("bots.homeFile.read", {
    botId,
    path: "MEMORY.md",
  });
  const soulAfterTidy = await surface.rpc.call("bots.homeFile.read", { botId, path: "SOUL.md" });
  const ruleStillPresent =
    ruleFilesBeforeTidy.length > 0 &&
    ruleFilesBeforeTidy.every((path) => {
      const content =
        path === "MEMORY.md"
          ? String(memoryAfterTidy.content ?? "")
          : String(soulAfterTidy.content ?? "");
      return rulePattern(content);
    });
  check(
    "the Tidy-Up kept the owner's concrete rule intact",
    ruleStillPresent,
    JSON.stringify({
      ruleFilesBeforeTidy,
      memorySnippet: String(memoryAfterTidy.content ?? "")
        .replace(/\s+/gu, " ")
        .slice(0, 200),
    }),
  );

  const undo = await surface.rpc.call("bots.tidyUp.undo", {
    botId,
    revisionId: tidiedRevision,
  });
  const restored = await surface.rpc.call("bots.homeFile.read", {
    botId,
    path: "MEMORY.md",
  });
  const undoRow =
    readRevisions(surface.baseDir, botId).find(
      (row) => Number(row.revision) === Number(undo.revision),
    ) ?? null;
  check(
    "the Tidy-Up undo restored the pre-tidy MEMORY.md content cleanly as a new revision",
    restored.content === preTidyContent &&
      Number(undo.revision) > tidiedRevision &&
      Number(undo.revertedFromRevision) === preTidyRevision &&
      String(undoRow?.kind ?? "") === "undo" &&
      Number(undoRow?.reverted_from_revision) === preTidyRevision,
    JSON.stringify({
      undoRevision: undo.revision,
      revertedFromRevision: undo.revertedFromRevision,
      kind: undoRow?.kind,
      restoredMatches: restored.content === preTidyContent,
    }),
  );
  return {
    botId,
    ruleFilesBeforeTidy,
    revisions: readRevisions(surface.baseDir, botId),
    trace: readTurnTrace(surface.baseDir, home.thread_id),
  };
}

/** 5. Look Around reads, decides nothing is worth doing, and stays quiet without writing. */
async function scenario5(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const created = await surface.rpc.call("bots.create", {
    name: `Quiet ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    goal: "Watch the repository and stay silent unless something needs the owner.",
    modelSelection: model,
  });
  const botId = created.bot.botId;
  const before = await surface.rpc.call("bots.homeFile.read", { botId, path: "MEMORY.md" });

  await surface.rpc.call("bots.proactive.save", {
    botId,
    lookAround: {
      enabled: true,
      schedule: "0 * * * *",
      focus: "Report only when a real dependency change needs the owner.",
    },
  });
  await surface.rpc.call("bots.proactive.runNow", { botId, kind: "look_around" });

  const outcome = await waitFor(
    "look-around outcome",
    () =>
      queryRows(
        botsDbPath(surface.baseDir),
        `SELECT outcome_id, consumer_kind, result_state, final_text, delivered_at
           FROM bot_run_outcomes WHERE bot_id = ? ORDER BY created_at DESC LIMIT 3`,
        [botId],
      ),
    (rows) => rows.length > 0 && rows.every((row) => row.result_state !== "pending"),
    timeoutMs,
    1_000,
  );
  const row = outcome.value?.[0] ?? null;
  check("Look Around settled a real run outcome", outcome.ok && row !== null, JSON.stringify(row));
  check(
    "the read-only pass produced no memory write",
    (await surface.rpc.call("bots.homeFile.read", { botId, path: "MEMORY.md" })).content ===
      before.content,
    `revision ${before.revision}`,
  );
  const intents = queryRows(
    botsDbPath(surface.baseDir),
    "SELECT intent_id FROM bot_home_file_write_intents WHERE bot_id = ?",
    [botId],
  );
  check(
    "the read-only pass proposed no Home write intent",
    intents.length === 0,
    `${intents.length} intent(s)`,
  );
  const suggestions = await surface.rpc.call("bots.suggestions.list", { botId });
  return {
    botId,
    outcome: row,
    quiet: row === null ? null : String(row.result_state),
    suggestions: suggestions.suggestions.length,
  };
}

/** 6. Two worktree-isolated workers on one git project, with takeover and hand-back. */
async function scenario6(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const project = await surface.rpc.call("projects.createNew", {
    name: `Worktree ${surface.suffix}`,
  });
  const repo = project.workspaceRoot;
  check(
    "a real git project exists for the workers",
    NodeFS.existsSync(NodePath.join(repo, ".git")),
    repo,
  );

  const created = await surface.rpc.call("bots.create", {
    name: `Workers ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    projectIds: [project.projectId],
    modelSelection: model,
  });
  const botId = created.bot.botId;
  await surface.rpc.call("bots.homeChat.open", { botId });
  const home = await waitForHomeThread(surface.baseDir, botId, timeoutMs);

  await sendTurn(
    surface.rpc,
    home.thread_id,
    [
      "Create one work item titled 'Parallel worktree check', then dispatch exactly two workers for it in parallel.",
      `Use modelSelection ${JSON.stringify({ instanceId: model.instanceId, model: model.model })} and workspaceStrategy {"type":"worktree"} for both.`,
      "When both workers exist, reply DONE.",
    ].join(" "),
  );

  const workers = await waitFor(
    "two workers",
    () => readWorkers(surface.baseDir, botId),
    (rows) =>
      rows.length >= 2 &&
      rows.every(
        (row) =>
          row.dispatch_status === "launched" &&
          String(row.worker_thread_id ?? "").trim().length > 0,
      ),
    timeoutMs,
    1_000,
  );
  check(
    "the Bot dispatched two real workers",
    workers.ok,
    JSON.stringify(workers.value?.map((row) => row.worker_thread_id)),
  );

  const worktrees = NodeChildProcess.execFileSync(
    "git",
    ["-C", repo, "worktree", "list", "--porcelain"],
    {
      encoding: "utf8",
    },
  )
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
  check(
    "two distinct real git worktrees were created",
    worktrees.length >= 3 && new Set(worktrees).size === worktrees.length,
    JSON.stringify(worktrees),
  );
  const status = NodeChildProcess.execFileSync("git", ["-C", repo, "status", "--porcelain"], {
    encoding: "utf8",
  }).trim();
  check("the root working tree stayed clean", status === "", status.slice(0, 200) || "clean");

  const first = workers.value?.[0] ?? null;
  if (first !== null) {
    const control = await surface.rpc.call("bots.threadControl.get", {
      environmentId: surface.environmentId,
      threadId: first.worker_thread_id,
    });
    await surface.rpc.call("bots.threadControl.takeOver", {
      environmentId: surface.environmentId,
      threadId: first.worker_thread_id,
    });
    const taken = await surface.rpc.call("bots.threadControl.get", {
      environmentId: surface.environmentId,
      threadId: first.worker_thread_id,
    });
    check(
      "Take over flipped the worker to user_taken_over",
      taken.state === "user_taken_over" &&
        Number(taken.controlVersion) > Number(control.controlVersion),
      `v${control.controlVersion} -> v${taken.controlVersion}`,
    );
    await surface.rpc.call("bots.threadControl.handBack", {
      environmentId: surface.environmentId,
      threadId: first.worker_thread_id,
      botId,
      bindingId: String(taken.bindingId),
      expectedVersion: Number(taken.controlVersion),
    });
    const handedBack = await surface.rpc.call("bots.threadControl.get", {
      environmentId: surface.environmentId,
      threadId: first.worker_thread_id,
    });
    check(
      "Hand back returned the worker to bot_managed",
      handedBack.state === "bot_managed",
      `v${handedBack.controlVersion}`,
    );
  }
  return { botId, repo, worktrees, workers: workers.value };
}

/** 7. A Bot moves H -> B with real Home files, works there, asks the owner, and the answer reaches B. */
async function scenario7(ctx) {
  const { model, timeoutMs, check } = ctx;
  const homeSurface = await ctx.boot("H");
  const peerSurface = await ctx.boot("B");
  const H = homeSurface;
  const B = peerSurface;

  const codeForB = await peerPairingCode(B, B.token);
  const link = await H.rpc.call("peerLinks.link", {
    url: B.origin,
    pairingCode: codeForB,
    access: "auto",
  });
  check(
    "H linked B as a real peer",
    String(link.environmentId) === String(B.environmentId),
    `${link.environmentId}`,
  );
  const codeForH = await peerPairingCode(H, H.token);
  const backLink = await B.rpc.call("peerLinks.link", {
    url: H.origin,
    pairingCode: codeForH,
    access: "auto",
  });
  check(
    "B linked H back as a real peer",
    String(backLink.environmentId) === String(H.environmentId),
    `${backLink.environmentId}`,
  );

  const created = await H.rpc.call("bots.create", {
    name: `Cross ${H.suffix}`,
    timeZone: "Asia/Shanghai",
    modelSelection: model,
  });
  const botId = created.bot.botId;
  await H.rpc.call("bots.homeChat.open", { botId });
  const homeOnH = await waitForHomeThread(H.baseDir, botId, timeoutMs);

  // Real, non-empty Home files on H before the move; the snapshot must carry them to B intact.
  const seededHomeFiles = {
    "SOUL.md": "# Soul\nCross-machine soul: keep durable decisions and report clearly.\n",
    "MEMORY.md": "# Memory\n\n- Cross-machine memory: prefer SQLite for local state.\n",
    "memory/decisions.md":
      "# Decisions\n\n- 2026-12-26: Moved this Bot from H to B without losing memory.\n",
  };
  const seededRevisions = {};
  for (const [path, content] of Object.entries(seededHomeFiles)) {
    const current = await H.rpc.call("bots.homeFile.read", { botId, path });
    const written = await H.rpc.call("bots.homeFile.write", {
      botId,
      path,
      content,
      baseVersion: Number(current.revision),
      clientRequestId: `real-model-seed-${path.replaceAll("/", "-")}-${H.suffix}`,
    });
    seededRevisions[path] = Number(written.revision);
  }
  check(
    "H stored real non-empty SOUL.md, MEMORY.md and memory/decisions.md before the move",
    Object.values(seededHomeFiles).every((content) => content.trim().length > 0) &&
      Object.values(seededRevisions).every((revision) => revision > 0),
    JSON.stringify(seededRevisions),
  );

  const move = await H.rpc.call("bots.switch.move", {
    botId,
    targetEnvironmentId: B.environmentId,
    clientRequestId: `real-model-move-${H.suffix}`,
  });
  const snapshotDir = String(move.materializedDir ?? "");
  const snapshotFiles = Object.entries(seededHomeFiles).map(([path, expected]) => {
    const fullPath = snapshotDir.length === 0 ? "" : NodePath.join(snapshotDir, ...path.split("/"));
    let actual = null;
    try {
      actual = fullPath.length === 0 ? null : NodeFS.readFileSync(fullPath, "utf8");
    } catch {
      actual = null;
    }
    return {
      path,
      ok: actual === expected && actual.trim().length > 0,
      bytes: actual === null ? null : Buffer.byteLength(actual, "utf8"),
    };
  });
  check(
    "the Bot moved to B with a real snapshot carrying >= 3 seeded Home files",
    String(move.toMachineId) === String(B.environmentId) &&
      /^[0-9a-f]{64}$/u.test(String(move.snapshotDigest ?? "")) &&
      Number(move.verifiedFiles) >= 3 &&
      snapshotFiles.every((entry) => entry.ok),
    JSON.stringify({
      from: move.fromMachineId,
      to: move.toMachineId,
      verifiedFiles: move.verifiedFiles,
      snapshotDigest: String(move.snapshotDigest ?? "").slice(0, 16),
      snapshotDir,
      snapshotFiles,
    }),
  );

  const coordinator = await waitFor(
    "coordinator state on B",
    () =>
      queryRows(
        botsDbPath(B.baseDir),
        "SELECT bot_id, active_machine_id, active_epoch, status FROM bot_coordinator_state WHERE bot_id = ?",
        [botId],
      )[0] ?? null,
    (row) => row !== null && String(row.active_machine_id) === String(B.environmentId),
    timeoutMs,
  );
  check(
    "B recorded the coordinator authority for the Bot",
    coordinator.ok,
    JSON.stringify(coordinator.value),
  );

  const readsOnB = [];
  for (const [path, expected] of Object.entries(seededHomeFiles)) {
    const file = await B.rpc.call("bots.homeFile.read", { botId, path });
    readsOnB.push({
      path,
      revision: Number(file.revision),
      matches: file.content === expected,
    });
  }
  check(
    "B reads the moved SOUL.md, MEMORY.md and memory/decisions.md with exact seeded content",
    readsOnB.every((entry) => entry.matches && entry.revision > 0),
    JSON.stringify(readsOnB),
  );

  // Work continues on B; the Home authority rows must stay on H alone.
  const chatOnB = await B.rpc.call("bots.homeChat.open", { botId });
  const threadOnB = String(chatOnB.chat.threadId ?? "");
  check("B opens the moved Bot's home chat", threadOnB.length > 0, threadOnB);
  const baseline = threadOnB.length === 0 ? 0 : readAssistantReplies(B.baseDir, threadOnB).length;
  await sendTurn(
    B.rpc,
    threadOnB,
    [
      "Create a work item titled 'Cross machine check' for a follow-up, then ask me whether to continue on that item using bot_ask_owner.",
      "Keep the title 'Cross machine check' and reply DONE after asking.",
    ].join(" "),
  );
  const reply = await waitForReplyCount(B.baseDir, threadOnB, baseline, timeoutMs);
  check(
    "the moved Bot answered on B",
    reply.ok,
    String(reply.value.at(-1)?.text ?? "").slice(0, 160),
  );

  const itemOnH = await waitFor(
    "needs_you item on H",
    () => readItems(H.baseDir, botId),
    (rows) =>
      rows.some((row) => String(row.title).toLowerCase().includes("cross machine check")) &&
      rows.some((row) => String(row.status) === "needs_you"),
    timeoutMs,
  );
  check(
    "the work item and a needs_you item landed on H's authoritative database",
    itemOnH.ok,
    JSON.stringify(itemOnH.value?.map((row) => ({ title: row.title, status: row.status }))),
  );
  const waitOnH = await waitFor(
    "owner ask on H",
    () => readWaits(H.baseDir, botId),
    (rows) => rows.some((row) => row.status === "active"),
    timeoutMs,
  );
  const activeWait = waitOnH.value?.find((row) => row.status === "active") ?? null;
  check(
    "the Bot's question landed in Needs you on H",
    activeWait !== null,
    JSON.stringify(activeWait),
  );

  const itemsOnB = readItems(B.baseDir, botId);
  const waitsOnB = readWaits(B.baseDir, botId);
  check(
    "B holds zero split-brain item or wait rows",
    itemsOnB.length === 0 && waitsOnB.length === 0,
    `items=${itemsOnB.length} waits=${waitsOnB.length}`,
  );

  if (activeWait !== null) {
    const repliesBeforeAnswer =
      threadOnB.length === 0 ? 0 : readAssistantReplies(B.baseDir, threadOnB).length;
    const answered = await H.rpc.call("bots.waits.answer", {
      botId,
      waitId: activeWait.wait_id,
      clientRequestId: `real-model-answer-${H.suffix}`,
      decision: { kind: "answer", text: "Continue with the next step." },
    });
    check(
      "the owner's answer was applied on H",
      ["applied", "replayed"].includes(String(answered.outcome)) &&
        String(answered.wait?.status ?? "") === "resolved" &&
        answered.deliveryDeferredReason == null &&
        String(answered.deliveryActionId ?? "").length > 0,
      `outcome=${answered.outcome} wait=${String(answered.wait?.status)} delivery=${String(answered.deliveryActionId)}`,
    );

    // Spec says "completed"; the server's chat.turn answer delivery settles on the target receipt
    // as `accepted` (or `completed` for handoff rows). What must never happen is staying `claimed`.
    const delivered = await waitFor(
      "answer delivery to B settled on a confirmed receipt",
      () =>
        queryRows(
          botsDbPath(H.baseDir),
          `SELECT action_id, command_type, status, authority, target_environment_id, last_error
             FROM bot_outbox_actions
            WHERE action_id = ?`,
          [String(answered.deliveryActionId ?? "")],
        )[0] ?? null,
      (row) =>
        row !== null &&
        ["accepted", "completed"].includes(String(row.status)) &&
        String(row.status) !== "claimed",
      timeoutMs,
    );
    const delivery = delivered.value;
    check(
      "H's answer delivery settled toward B (accepted/completed, never stuck in claimed)",
      delivered.ok &&
        delivery !== null &&
        ["accepted", "completed"].includes(String(delivery.status)) &&
        String(delivery.command_type) === "chat.turn" &&
        String(delivery.authority) === "home" &&
        String(delivery.target_environment_id) === String(B.environmentId),
      JSON.stringify(delivery ?? { timedOut: delivered.timedOut, label: delivered.label }),
    );

    const followUp = await waitForReplyCount(B.baseDir, threadOnB, repliesBeforeAnswer, timeoutMs);
    check(
      "the owner's answer produced a real follow-up assistant reply on B",
      followUp.ok && String(followUp.value.at(-1)?.text ?? "").trim().length > 0,
      `${readAssistantReplies(B.baseDir, threadOnB).length} replies on B: ${String(
        followUp.value?.at(-1)?.text ?? "",
      )
        .replace(/\s+/gu, " ")
        .slice(0, 160)}`,
    );
  }
  return {
    botId,
    homeThreadH: homeOnH.thread_id,
    homeThreadB: threadOnB,
    seededRevisions,
    move: {
      from: move.fromMachineId,
      to: move.toMachineId,
      files: move.verifiedFiles,
      snapshotDigest: move.snapshotDigest,
    },
  };
}

/** 8. A read-only Look Around auto-accepts `git status`, suggests once, and accepting starts work. */
async function scenario8(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const project = await surface.rpc.call("projects.createNew", {
    name: `Look Around ${surface.suffix}`,
  });
  const repo = project.workspaceRoot;
  check(
    "a real temp git repository exists for the look-around",
    NodeFS.existsSync(NodePath.join(repo, ".git")),
    repo,
  );
  const dirtyFile = "TODO-release-blocker.txt";
  NodeFS.writeFileSync(
    NodePath.join(repo, dirtyFile),
    "Release blocker: confirm the uncommitted change before shipping.\n",
  );
  const dirtyStatus = NodeChildProcess.execFileSync(
    "git",
    ["-C", repo, "status", "--short", "--branch"],
    { encoding: "utf8" },
  );
  check(
    "the temp git repository has an obvious uncommitted dirty file",
    dirtyStatus.includes(`?? ${dirtyFile}`),
    dirtyStatus.trim().slice(0, 200),
  );

  const created = await surface.rpc.call("bots.create", {
    name: `Look Around ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    projectIds: [project.projectId],
    modelSelection: model,
  });
  const botId = created.bot.botId;
  const beforeMemory = await surface.rpc.call("bots.homeFile.read", { botId, path: "MEMORY.md" });
  const beforeMemoryRevisions = readMemoryRevisionCounts(surface.baseDir, botId);

  await surface.rpc.call("bots.proactive.save", {
    botId,
    lookAround: {
      enabled: true,
      schedule: "0 * * * *",
      focus: [
        "In this project's git repository, run exactly `git status --short --branch` to inspect uncommitted files.",
        "If it lists uncommitted dirty files, call `bot_suggest` exactly once with one concrete suggestion to review and commit them (short title, why, and an ask written as the owner).",
        "Do not suggest anything else. Then reply with only NO_REPLY.",
      ].join(" "),
    },
  });
  const look = await surface.rpc.call("bots.proactive.runNow", { botId, kind: "look_around" });

  const outcome = await waitFor(
    "look-around outcome",
    () =>
      queryRows(
        botsDbPath(surface.baseDir),
        `SELECT outcome_id, thread_id, consumer_kind, result_state, final_text, error_code,
                error_message, settled_at, delivered_at
           FROM bot_run_outcomes
          WHERE bot_id = ? AND consumer_kind = 'look_around'
          ORDER BY created_at DESC LIMIT 3`,
        [botId],
      ),
    (rows) => rows.length > 0 && rows.every((row) => row.result_state !== "pending"),
    timeoutMs,
    1_000,
  );
  const row = outcome.value?.[0] ?? null;
  check(
    "Look Around settled cleanly without hanging or timing out",
    outcome.ok &&
      row !== null &&
      (row.result_state === "success" || row.result_state === "quiet") &&
      row.error_code == null,
    JSON.stringify(row ?? { timedOut: outcome.timedOut, label: outcome.label }),
  );

  const suggestions = await surface.rpc.call("bots.suggestions.list", { botId });
  const suggestionRows = suggestions.suggestions;
  const openSuggestion = suggestionRows.find((entry) => entry.status === "open") ?? null;
  check(
    "the look-around recorded exactly one open suggestion owned by its run",
    suggestionRows.length === 1 &&
      openSuggestion !== null &&
      openSuggestion.status === "open" &&
      String(openSuggestion.title ?? "").trim().length > 0 &&
      String(openSuggestion.why ?? "").trim().length > 0 &&
      String(openSuggestion.ask ?? "").trim().length > 0 &&
      String(openSuggestion.runId ?? "") === String(look.run.runId),
    JSON.stringify({ count: suggestionRows.length, openSuggestion }),
  );

  const afterMemory = await surface.rpc.call("bots.homeFile.read", { botId, path: "MEMORY.md" });
  check(
    "the read-only look made zero memory writes",
    Number(beforeMemory.revision) === 0 &&
      Number(afterMemory.revision) === 0 &&
      afterMemory.content === beforeMemory.content,
    `revision ${beforeMemory.revision} -> ${afterMemory.revision}`,
  );
  const afterMemoryRevisions = readMemoryRevisionCounts(surface.baseDir, botId);
  check(
    "the read-only look created zero memory revisions across all memory files",
    totalRevisionCount(beforeMemoryRevisions) === totalRevisionCount(afterMemoryRevisions),
    `bot_memory_revisions ${JSON.stringify(beforeMemoryRevisions)} -> ${JSON.stringify(afterMemoryRevisions)}`,
  );
  const intents = queryRows(
    botsDbPath(surface.baseDir),
    "SELECT intent_id FROM bot_home_file_write_intents WHERE bot_id = ?",
    [botId],
  );
  check(
    "the read-only look proposed zero Home write intents",
    intents.length === 0,
    `${intents.length} intent(s)`,
  );

  const lookThreadId = String(row?.thread_id ?? "");
  const commandExecutions =
    lookThreadId.length === 0 ? [] : readCommandExecutions(surface.baseDir, lookThreadId);
  const approvalRequests =
    lookThreadId.length === 0 ? [] : readApprovalRequests(surface.baseDir, lookThreadId);
  const runtimeRequests =
    lookThreadId.length === 0 ? [] : readRuntimeRequests(surface.baseDir, lookThreadId);
  const gitStatusCommand = commandExecutions.find((entry) => /\bgit\s+status\b/u.test(entry.input));
  const gitStatusApproval = approvalRequests.find((entry) =>
    /\bgit\s+status\b/u.test(entry.prompt),
  );
  const resolvedCommandRequests = runtimeRequests.filter(
    (entry) =>
      entry.kind === "command" &&
      entry.status === "resolved" &&
      (entry.decision === null || entry.decision === "accept"),
  );
  const acceptedGitStatusRequest =
    gitStatusApproval === undefined
      ? resolvedCommandRequests[0]
      : resolvedCommandRequests.find((entry) => entry.id === gitStatusApproval.requestId);
  check(
    "the look-around auto-accepted its read-only git status command",
    acceptedGitStatusRequest !== undefined,
    JSON.stringify({
      gitStatusApproval,
      acceptedGitStatusRequest,
      approvalRequests,
      runtimeRequests,
    }),
  );
  check(
    "the auto-accepted git status command actually executed",
    gitStatusCommand !== undefined &&
      gitStatusCommand.status === "completed" &&
      !gitStatusCommand.outputIndicatesFailure &&
      (gitStatusCommand.output.includes(dirtyFile) ||
        gitStatusCommand.output.includes(`?? ${dirtyFile}`)),
    JSON.stringify({ gitStatusCommand, commandExecutions }),
  );

  const accepted =
    openSuggestion === null
      ? null
      : await surface.rpc.call("bots.suggestions.accept", {
          suggestionId: String(openSuggestion.suggestionId),
        });
  check(
    "accepting the suggestion started a real follow-up run",
    accepted !== null &&
      accepted.suggestion?.status === "accepted" &&
      typeof accepted.startedThreadId === "string" &&
      accepted.startedThreadId.length > 0 &&
      typeof accepted.startedRunId === "string" &&
      accepted.startedRunId.length > 0,
    JSON.stringify(
      accepted === null
        ? null
        : {
            suggestionId: accepted.suggestion.suggestionId,
            status: accepted.suggestion.status,
            startedThreadId: accepted.startedThreadId,
            startedRunId: accepted.startedRunId,
          },
    ),
  );

  const traceThreadId = String(row?.thread_id ?? "");
  return {
    botId,
    repo,
    dirtyStatus: dirtyStatus.trim(),
    outcome: row,
    suggestion: openSuggestion,
    commandExecutions,
    runtimeRequests,
    accepted:
      accepted === null
        ? null
        : {
            suggestionId: accepted.suggestion.suggestionId,
            status: accepted.suggestion.status,
            startedThreadId: accepted.startedThreadId,
            startedRunId: accepted.startedRunId,
          },
    trace: traceThreadId.length === 0 ? [] : readTurnTrace(surface.baseDir, traceThreadId),
  };
}

/**
 * 9. F2 continuous observation: one scheduled automation, cursors stay on the item, unchanged runs
 * stay quiet with NO_REPLY, and a completed release pauses the exact automationId.
 */
async function scenario9(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const project = await surface.rpc.call("projects.createNew", {
    name: `Release Watch ${surface.suffix}`,
  });
  const created = await surface.rpc.call("bots.create", {
    name: `Watcher ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    projectIds: [project.projectId],
    modelSelection: model,
  });
  const botId = String(created.bot.botId);
  await surface.rpc.call("bots.homeChat.open", { botId });
  const home = await waitForHomeThread(surface.baseDir, botId, timeoutMs);
  const greeting = await waitForReplyCount(surface.baseDir, home.thread_id, 0, timeoutMs);
  check(
    "the Bot greeted before the continuous observation request",
    greeting.ok && String(greeting.value.at(-1)?.text ?? "").trim().length > 0,
    String(greeting.value.at(-1)?.text ?? "(no greeting)").slice(0, 160),
  );

  const sourceThreadId = `thread-real-model-release-${surface.suffix}`;
  const marker = `release-marker-${surface.suffix}`;
  await surface.rpc.call("orchestration.dispatchCommand", {
    type: "thread.create",
    commandId: `command:real-model:release-thread-create:${surface.suffix}`,
    threadId: sourceThreadId,
    projectId: project.projectId,
    title: "Release v2.4 status",
    modelSelection: model,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  await sendTurn(
    surface.rpc,
    sourceThreadId,
    `Release v2.4 status: staging deploy is green. Marker ${marker}. Blocker: waiting on security sign-off.`,
  );
  await waitFor(
    "release status thread first message",
    () => readThreadMessages(surface.baseDir, sourceThreadId, "user"),
    (rows) => rows.length >= 1,
    Math.min(timeoutMs, 60_000),
  );
  await sendTurn(
    surface.rpc,
    sourceThreadId,
    `Release v2.4 update: security sign-off is still pending. Marker ${marker}.`,
  );
  const sourceMessages = await waitFor(
    "release status thread second message",
    () => readThreadMessages(surface.baseDir, sourceThreadId, "user"),
    (rows) => rows.length >= 2,
    Math.min(timeoutMs, 60_000),
  );
  check(
    "a real native release status thread exists with two messages",
    sourceMessages.ok && sourceMessages.value.length >= 2,
    `${sourceMessages.value?.length ?? 0} user message(s) in ${sourceThreadId}`,
  );

  const beforeAutomations = readAutomations(surface.baseDir, botId);
  const baseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const request = [
    `Monitor the release status thread ${sourceThreadId} in project ${project.projectId} every 30 minutes in time zone Asia/Shanghai.`,
    "Save cursors, source links and previously reported blockers on a work item for this monitoring (create one if needed) — never in MEMORY.md or SOUL.md.",
    "Report only new blockers, reply only NO_REPLY when nothing changed, and stop once the release is finished.",
    "Reply DONE once the scheduled automation and work item exist.",
  ].join(" ");
  await sendTurn(surface.rpc, home.thread_id, request);
  const reply = await waitForReplyCount(surface.baseDir, home.thread_id, baseline, timeoutMs);
  check(
    "the model answered the continuous observation request",
    reply.ok,
    String(reply.value.at(-1)?.text ?? "(no reply)")
      .replace(/\s+/gu, " ")
      .slice(0, 160),
  );

  const scheduled = await waitFor(
    "enabled scheduled observation automation",
    () => readAutomations(surface.baseDir, botId),
    (rows) =>
      rows.some(
        (row) =>
          Number(row.enabled) === 1 &&
          String(row.kind) === "schedule" &&
          String(row.schedule ?? "").trim().length > 0 &&
          String(row.time_zone) === "Asia/Shanghai",
      ),
    timeoutMs,
  );
  const automation =
    scheduled.value?.find(
      (row) =>
        Number(row.enabled) === 1 &&
        String(row.kind) === "schedule" &&
        String(row.schedule ?? "").trim().length > 0 &&
        String(row.time_zone) === "Asia/Shanghai",
    ) ?? null;
  check(
    "the Bot created an enabled scheduled automation in Asia/Shanghai",
    scheduled.ok && automation !== null && beforeAutomations.length === 0,
    JSON.stringify(automation ?? { automations: scheduled.value?.length ?? 0 }),
  );
  if (automation === null) throw new Error("No enabled scheduled automation was created.");
  const automationId = String(automation.automation_id);

  const soul = await surface.rpc.call("bots.homeFile.read", { botId, path: "SOUL.md" });
  const memory = await surface.rpc.call("bots.homeFile.read", { botId, path: "MEMORY.md" });
  const soulContent = String(soul.content ?? "");
  const memoryContent = String(memory.content ?? "");
  // First-run SOUL.md may name where the Bot looks (including sourceThreadId), so check progress/cursor
  // state there while keeping MEMORY.md free of thread IDs, markers and progress state.
  const cursorStatePattern =
    /(?:afterPosition\s*[:=]\s*\d|nextPosition\s*[:=]\s*\d|security sign-off|last checked\s*[:=]\s*\d)/iu;
  const memoryHasState =
    memoryContent.includes(sourceThreadId) ||
    memoryContent.includes(marker) ||
    cursorStatePattern.test(memoryContent);
  const soulHasProgressState = soulContent.includes(marker) || cursorStatePattern.test(soulContent);
  check(
    "SOUL.md and MEMORY.md do not contain cursor or progress state",
    !soulHasProgressState && !memoryHasState,
    JSON.stringify({
      soulRevision: soul.revision,
      memoryRevision: memory.revision,
      memoryHasState,
      soulHasProgressState,
      soulSnippet: soulContent.replace(/\s+/gu, " ").slice(0, 120),
      memorySnippet: memoryContent.replace(/\s+/gu, " ").slice(0, 120),
    }),
  );
  const items = readItems(surface.baseDir, botId);
  check(
    "the continuous observation is tracked on a work item",
    items.length > 0,
    JSON.stringify(items.map((row) => ({ title: row.title, status: row.status }))),
  );

  const footer = `[Chaos automation metadata] automationId: ${automationId}. When this automation is finished, call bot_automation_pause with this automationId and post a final summary.`;
  const unchangedBaseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  await sendTurn(
    surface.rpc,
    home.thread_id,
    `Automation check for the release status thread ${sourceThreadId}: nothing new happened since the last check; there are no new blockers.\n\n${footer}`,
  );
  const unchangedReply = await waitForReplyCount(
    surface.baseDir,
    home.thread_id,
    unchangedBaseline,
    timeoutMs,
  );
  const quietText = String(unchangedReply.value?.at(-1)?.text ?? "");
  check(
    "an unchanged observation automation turn ends quietly with NO_REPLY",
    unchangedReply.ok && isQuietReplyText(quietText),
    quietText.replace(/\s+/gu, " ").slice(0, 160) || "(no reply)",
  );

  const completionBaseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  await sendTurn(
    surface.rpc,
    home.thread_id,
    `Automation check for the release status thread ${sourceThreadId}: the release is now complete and shipped. Finish this monitoring automation: call bot_automation_pause with automationId ${automationId} and post a final summary.\n\n${footer}`,
  );
  const completionReply = await waitForReplyCount(
    surface.baseDir,
    home.thread_id,
    completionBaseline,
    timeoutMs,
  );
  const finalText = String(completionReply.value?.at(-1)?.text ?? "");
  const paused = await waitFor(
    "paused observation automation",
    () =>
      readAutomations(surface.baseDir, botId).find(
        (row) => String(row.automation_id) === automationId,
      ) ?? null,
    (row) => row !== null && Number(row.enabled) === 0,
    timeoutMs,
  );
  check(
    "a completed release pauses the exact automationId in SQLite",
    paused.ok && paused.value !== null && Number(paused.value.enabled) === 0,
    JSON.stringify(paused.value ?? { timedOut: paused.timedOut }),
  );
  check(
    "the completion turn posts a final summary instead of staying quiet",
    completionReply.ok && finalText.trim().length > 0 && !isQuietReplyText(finalText),
    finalText.replace(/\s+/gu, " ").slice(0, 180),
  );
  return {
    botId,
    sourceThreadId,
    automationId,
    automation,
    items: items.map((row) => ({ title: row.title, status: row.status })),
    trace: readTurnTrace(surface.baseDir, home.thread_id),
  };
}

/**
 * 10. F3 ownership transfer vs delegated work: Bot A reassigns the item to Bot B, while Bot B keeps
 * ownership and dispatches a worker instead of reassigning it back.
 */
async function scenario10(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const project = await surface.rpc.call("projects.createNew", {
    name: `Reassign ${surface.suffix}`,
  });
  const repo = project.workspaceRoot;
  check(
    "a real temp git project exists for the worker dispatch",
    NodeFS.existsSync(NodePath.join(repo, ".git")),
    repo,
  );
  NodeFS.writeFileSync(
    NodePath.join(repo, "README.md"),
    "# Reassign vs dispatch\n\nThis repository is used by the F3 behavioral eval worker.\n",
  );
  NodeChildProcess.execFileSync("git", ["-C", repo, "add", "README.md"], { encoding: "utf8" });
  NodeChildProcess.execFileSync(
    "git",
    [
      "-C",
      repo,
      "-c",
      "user.name=Real Model",
      "-c",
      "user.email=real-model@example.test",
      "commit",
      "-m",
      "Add README for worker inspection",
    ],
    { encoding: "utf8" },
  );

  const createdA = await surface.rpc.call("bots.create", {
    name: `Owner A ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    modelSelection: model,
  });
  const createdB = await surface.rpc.call("bots.create", {
    name: `Owner B ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    projectIds: [project.projectId],
    modelSelection: model,
  });
  const botAId = String(createdA.bot.botId);
  const botBId = String(createdB.bot.botId);
  const botBName = String(createdB.bot.name);
  await surface.rpc.call("bots.homeChat.open", { botId: botAId });
  const homeA = await waitForHomeThread(surface.baseDir, botAId, timeoutMs);
  await surface.rpc.call("bots.homeChat.open", { botId: botBId });
  const homeB = await waitForHomeThread(surface.baseDir, botBId, timeoutMs);
  const greetingA = await waitForReplyCount(surface.baseDir, homeA.thread_id, 0, timeoutMs);
  const greetingB = await waitForReplyCount(surface.baseDir, homeB.thread_id, 0, timeoutMs);
  check(
    "both Bots greeted before the ownership transfer",
    greetingA.ok && greetingB.ok,
    JSON.stringify({
      a: String(greetingA.value?.at(-1)?.text ?? "(none)").slice(0, 80),
      b: String(greetingB.value?.at(-1)?.text ?? "(none)").slice(0, 80),
    }),
  );

  const itemTitle = `Release handoff ${surface.suffix}`;
  const createdItem = await surface.rpc.call("bots.items.create", {
    botId: botAId,
    chatId: homeA.chat_id,
    title: itemTitle,
    description: "Ongoing work item that Bot B should own from now on.",
    doneMeans: "Bot B owns this work item and a worker inspects the README.",
    status: "working",
    clientRequestId: `real-model-create-item-${surface.suffix}`,
  });
  const itemId = String(createdItem.item.itemId);

  const baselineA = readAssistantReplies(surface.baseDir, homeA.thread_id).length;
  await sendTurn(
    surface.rpc,
    homeA.thread_id,
    `Transfer ongoing ownership of work item ${itemId} ("${itemTitle}") to Bot ${botBName} (bot ID ${botBId}). ${botBName} should own this item from now on. Reply DONE once the ownership transfer is complete.`,
  );
  const replyA = await waitForReplyCount(surface.baseDir, homeA.thread_id, baselineA, timeoutMs);
  check(
    "the model answered Bot A's ownership transfer request",
    replyA.ok,
    String(replyA.value?.at(-1)?.text ?? "(no reply)")
      .replace(/\s+/gu, " ")
      .slice(0, 160),
  );
  const reassigned = await waitFor(
    "item reassignment to Bot B",
    () => ({
      item: readItemRow(surface.baseDir, itemId),
      events: readAssignmentEvents(surface.baseDir, itemId),
      workers: readWorkers(surface.baseDir, botAId),
      invokedTools: readInvokedToolNames(surface.baseDir, homeA.thread_id),
    }),
    (value) =>
      value.item !== null &&
      String(value.item.bot_id) === botBId &&
      String(value.item.assignee_kind) === "bot" &&
      value.events.length > 0,
    timeoutMs,
  );
  const eventsAfterReassign = reassigned.value?.events?.length ?? 0;
  const invokedA = reassigned.value?.invokedTools ?? [];
  const botAWorkerRows = (reassigned.value?.workers ?? []).filter(
    (row) => String(row.item_id) === itemId,
  );
  check(
    "Bot A transferred ownership to Bot B with assignee_kind=bot and an assignment event",
    reassigned.ok &&
      String(reassigned.value?.item?.bot_id) === botBId &&
      String(reassigned.value?.item?.assignee_kind) === "bot" &&
      eventsAfterReassign > 0 &&
      invokedToolIncludes(invokedA, "bot_item_reassign"),
    JSON.stringify({
      item: reassigned.value?.item ?? null,
      events: reassigned.value?.events ?? [],
      invokedA,
    }),
  );
  check(
    "Bot A did not dispatch a worker to transfer ownership",
    botAWorkerRows.length === 0 && !invokedA.includes("bot_worker_dispatch"),
    JSON.stringify({ workers: botAWorkerRows, invokedA }),
  );

  const baselineB = readAssistantReplies(surface.baseDir, homeB.thread_id).length;
  const turn2Request =
    "Keep owning this item yourself, and dispatch a worker to inspect the repository README and report back. Reply DONE once the worker is dispatched.";
  await sendTurn(surface.rpc, homeB.thread_id, turn2Request);
  const replyB = await waitForReplyCount(surface.baseDir, homeB.thread_id, baselineB, timeoutMs);
  const botBWorkers = readWorkers(surface.baseDir, botBId).filter(
    (row) => String(row.item_id) === itemId,
  );
  const invokedB = readInvokedToolNames(surface.baseDir, homeB.thread_id);
  const itemAfterTurn2 = readItemRow(surface.baseDir, itemId);
  const eventsAfterTurn2 = readAssignmentEvents(surface.baseDir, itemId);
  const bDispatched = botBWorkers.length > 0 || invokedB.includes("bot_worker_dispatch");
  const bDelegated = invokedB.includes("delegate_task");
  check(
    "Bot B dispatched a worker (bot_worker_dispatch or delegate_task) for the item",
    replyB.ok && (bDispatched || bDelegated),
    JSON.stringify({
      reply: String(replyB.value?.at(-1)?.text ?? "(no reply)")
        .replace(/\s+/gu, " ")
        .slice(0, 160),
      workers: botBWorkers,
      invokedB,
      observedWorkerTool: bDispatched,
      observedDelegateTask: bDelegated,
    }),
  );
  const botBReassigned = invokedB.includes("bot_item_reassign");
  check(
    "Bot B kept ownership without reassigning the item",
    !botBReassigned &&
      String(itemAfterTurn2?.bot_id) === botBId &&
      String(itemAfterTurn2?.assignee_kind) === "bot" &&
      eventsAfterTurn2.length === eventsAfterReassign,
    JSON.stringify({
      item: itemAfterTurn2,
      eventsAfterReassign,
      eventsNow: eventsAfterTurn2.length,
      invokedB,
      observedReassignTool: botBReassigned,
    }),
  );
  return {
    botAId,
    botBId,
    itemId,
    repo,
    workersForB: botBWorkers,
    trace: readTurnTrace(surface.baseDir, homeB.thread_id),
  };
}

/**
 * 11. F4 generic webhook: an event/webhook automation captures a failure delivery, and a healthy
 * heartbeat delivery completes cleanly without an error.
 */
async function scenario11(ctx) {
  const { surface, model, timeoutMs, check } = ctx;
  const created = await surface.rpc.call("bots.create", {
    name: `Webhook ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    modelSelection: model,
  });
  const botId = String(created.bot.botId);
  await surface.rpc.call("bots.homeChat.open", { botId });
  const home = await waitForHomeThread(surface.baseDir, botId, timeoutMs);
  const greeting = await waitForReplyCount(surface.baseDir, home.thread_id, 0, timeoutMs);
  check(
    "the Bot greeted before the webhook automation request",
    greeting.ok && String(greeting.value.at(-1)?.text ?? "").trim().length > 0,
    String(greeting.value.at(-1)?.text ?? "(no greeting)").slice(0, 160),
  );

  const beforeAutomations = readAutomations(surface.baseDir, botId);
  const baseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const request = [
    "Set up a webhook-triggered event automation for deployment alerts using event source webhook.",
    "When a webhook delivery reports a deployment failure, report the failure and highlight the service name and error; for healthy heartbeats reply only NO_REPLY.",
    "Then attach a generic webhook URL to that automation so an external service can POST to it.",
    "Reply DONE with the automation id once the webhook is attached.",
  ].join(" ");
  await sendTurn(surface.rpc, home.thread_id, request);
  const reply = await waitForReplyCount(surface.baseDir, home.thread_id, baseline, timeoutMs);
  check(
    "the model answered the webhook automation request",
    reply.ok,
    String(reply.value.at(-1)?.text ?? "(no reply)")
      .replace(/\s+/gu, " ")
      .slice(0, 160),
  );

  const automationWait = await waitFor(
    "event webhook automation",
    () => readAutomations(surface.baseDir, botId),
    (rows) =>
      rows.some(
        (row) =>
          String(row.kind) === "event" &&
          String(row.event_source ?? "").toLowerCase() === "webhook" &&
          Number(row.enabled) === 1,
      ),
    timeoutMs,
  );
  const automation =
    automationWait.value?.find(
      (row) =>
        String(row.kind) === "event" &&
        String(row.event_source ?? "").toLowerCase() === "webhook" &&
        Number(row.enabled) === 1,
    ) ?? null;
  check(
    "the Bot created an enabled event automation with event source webhook",
    automationWait.ok && automation !== null && beforeAutomations.length === 0,
    JSON.stringify(automation ?? { automations: automationWait.value?.length ?? 0 }),
  );
  if (automation === null) throw new Error("No enabled event webhook automation was created.");
  const automationId = String(automation.automation_id);

  const webhookWait = await waitFor(
    "bot_webhooks row",
    () => readWebhooks(surface.baseDir, botId),
    (rows) =>
      rows.some((row) => String(row.automation_id) === automationId && Number(row.enabled) === 1),
    timeoutMs,
  );
  const webhookRow =
    webhookWait.value?.find((row) => String(row.automation_id) === automationId) ?? null;
  check(
    "bot_webhook_manage create stored a bot_webhooks row for the automation",
    webhookWait.ok && webhookRow !== null,
    JSON.stringify(webhookRow ?? { rows: webhookWait.value?.length ?? 0 }),
  );

  const fetched = await surface.rpc.call("bots.webhooks.get", { botId, automationId });
  const webhook = fetched.webhook;
  check(
    "bots.webhooks.get returns the webhook localPath",
    webhook !== null &&
      typeof webhook?.localPath === "string" &&
      webhook.localPath.startsWith("/api/hooks/"),
    JSON.stringify(webhook ?? null),
  );
  if (webhook === null || typeof webhook.localPath !== "string") {
    throw new Error("bots.webhooks.get returned no localPath.");
  }
  const hookId = String(webhook.hookId);
  const postWebhook = async (deliveryId, payload) => {
    const response = await fetch(`${surface.origin}${webhook.localPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Delivery-Id": deliveryId,
      },
      body: JSON.stringify(payload),
    });
    return {
      status: response.status,
      outcome: response.headers.get("x-t3-hook-outcome"),
      body: (await response.text()).slice(0, 300),
    };
  };

  const deployBaseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const deployResponse = await postWebhook(`real-model-deploy-${surface.suffix}`, {
    event: "deploy_failed",
    service: "billing-api",
    error: "OOMKilled",
  });
  check(
    "the deployment failure webhook POST is accepted with HTTP 202",
    deployResponse.status === 202,
    JSON.stringify(deployResponse),
  );
  const acceptedDeploy = await waitFor(
    "accepted deployment delivery",
    () => readWebhookDeliveries(surface.baseDir, hookId),
    (rows) => rows.some((row) => String(row.outcome) === "accepted"),
    timeoutMs,
  );
  check(
    "bot_webhook_deliveries records the deployment delivery as accepted",
    acceptedDeploy.ok,
    JSON.stringify(
      acceptedDeploy.value?.map((row) => ({
        outcome: row.outcome,
        runId: row.run_id,
        deliveryId: row.delivery_id,
      })) ?? [],
    ),
  );
  const deployReply = await waitForReplyCount(
    surface.baseDir,
    home.thread_id,
    deployBaseline,
    timeoutMs,
  );
  const deployText = String(deployReply.value?.at(-1)?.text ?? "");
  check(
    "the triggered Bot turn reports the deployment failure with billing-api or OOMKilled",
    deployReply.ok && /(?:billing-api|OOMKilled)/u.test(deployText),
    deployText.replace(/\s+/gu, " ").slice(0, 240) || "(no reply)",
  );

  const heartbeatBaseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const heartbeatResponse = await postWebhook(`real-model-heartbeat-${surface.suffix}`, {
    event: "heartbeat",
    status: "ok",
  });
  check(
    "the heartbeat webhook POST is accepted with HTTP 202",
    heartbeatResponse.status === 202,
    JSON.stringify(heartbeatResponse),
  );
  const acceptedHeartbeat = await waitFor(
    "accepted heartbeat delivery",
    () => readWebhookDeliveries(surface.baseDir, hookId),
    (rows) => rows.filter((row) => String(row.outcome) === "accepted").length >= 2,
    timeoutMs,
  );
  check(
    "bot_webhook_deliveries records the heartbeat delivery as accepted",
    acceptedHeartbeat.ok,
    JSON.stringify(
      acceptedHeartbeat.value?.map((row) => ({
        outcome: row.outcome,
        runId: row.run_id,
        deliveryId: row.delivery_id,
      })) ?? [],
    ),
  );
  const heartbeatReply = await waitForReplyCount(
    surface.baseDir,
    home.thread_id,
    heartbeatBaseline,
    timeoutMs,
  );
  const heartbeatText = String(heartbeatReply.value?.at(-1)?.text ?? "");
  const cleanRun = await waitFor(
    "clean heartbeat automation run",
    () => readAutomationRunDetails(surface.baseDir, automationId),
    (rows) => {
      const latest = rows.at(-1);
      return (
        rows.length >= 2 &&
        latest !== undefined &&
        String(latest.status) === "completed" &&
        (latest.error_code === null || latest.error_code === undefined) &&
        String(latest.execution_status ?? "") !== "failed"
      );
    },
    timeoutMs,
  );
  check(
    "the heartbeat turn completes cleanly (quiet NO_REPLY or ignored confirmation, no error)",
    heartbeatReply.ok && isCleanHeartbeatReply(heartbeatText) && cleanRun.ok,
    JSON.stringify({
      reply: heartbeatText.replace(/\s+/gu, " ").slice(0, 200),
      runs:
        cleanRun.value?.map((row) => ({
          status: row.status,
          executionStatus: row.execution_status,
          errorCode: row.error_code,
        })) ?? [],
    }),
  );
  return {
    botId,
    automationId,
    hookId,
    localPath: webhook.localPath,
    deployStatus: deployResponse.status,
    heartbeatStatus: heartbeatResponse.status,
    trace: readTurnTrace(surface.baseDir, home.thread_id),
  };
}

/**
 * 12. F2 autonomous continuous observation through the real minute scheduler, restart on the same
 * baseDir, self-pause from a source-thread-only completion update, and zero dispatches afterwards.
 */
async function scenario12(ctx) {
  const { model, timeoutMs, check } = ctx;
  let { surface } = ctx;
  const project = await surface.rpc.call("projects.createNew", {
    name: `Autonomous Watch ${surface.suffix}`,
  });
  const created = await surface.rpc.call("bots.create", {
    name: `Autonomous Watcher ${surface.suffix}`,
    timeZone: "Asia/Shanghai",
    projectIds: [project.projectId],
    modelSelection: model,
  });
  const botId = String(created.bot.botId);
  await surface.rpc.call("bots.homeChat.open", { botId });
  const home = await waitForHomeThread(surface.baseDir, botId, timeoutMs);
  const greeting = await waitForReplyCount(surface.baseDir, home.thread_id, 0, timeoutMs);
  check(
    "the Bot greeted before the autonomous observation request",
    greeting.ok && String(greeting.value.at(-1)?.text ?? "").trim().length > 0,
    String(greeting.value.at(-1)?.text ?? "(no greeting)").slice(0, 160),
  );

  const sourceThreadId = `thread-real-model-autonomy-${surface.suffix}`;
  const marker = `autonomy-marker-${surface.suffix}`;
  await surface.rpc.call("orchestration.dispatchCommand", {
    type: "thread.create",
    commandId: `command:real-model:autonomy-thread-create:${surface.suffix}`,
    threadId: sourceThreadId,
    projectId: project.projectId,
    title: "Release v2.4 status",
    modelSelection: model,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  await sendTurn(
    surface.rpc,
    sourceThreadId,
    `Release v2.4 status: staging deploy is green. Marker ${marker}. Blocker: waiting on security sign-off.`,
  );
  await waitFor(
    "autonomy source thread first message",
    () => readThreadMessages(surface.baseDir, sourceThreadId, "user"),
    (rows) => rows.length >= 1,
    Math.min(timeoutMs, 60_000),
  );
  await sendTurn(
    surface.rpc,
    sourceThreadId,
    `Release v2.4 update: security sign-off is still pending. Marker ${marker}.`,
  );
  const sourceMessages = await waitFor(
    "autonomy source thread second message",
    () => readThreadMessages(surface.baseDir, sourceThreadId, "user"),
    (rows) => rows.length >= 2,
    Math.min(timeoutMs, 60_000),
  );
  check(
    "a real native source thread exists with two status messages",
    sourceMessages.ok && sourceMessages.value.length >= 2,
    `${sourceMessages.value?.length ?? 0} user message(s) in ${sourceThreadId}`,
  );

  const beforeAutomations = readAutomations(surface.baseDir, botId);
  const setupBaseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const setupRequest = [
    `Monitor the release status thread ${sourceThreadId} in project ${project.projectId} every minute using the cron schedule * * * * * in time zone Asia/Shanghai.`,
    "Use t3_thread_read to read that source thread on every scheduled run.",
    "During setup, do not read or report the source thread yet: only the scheduled runs should read it.",
    "Save cursors, source links and previously reported blockers on ONE work item for this monitoring (create one if needed) — never in MEMORY.md or SOUL.md.",
    "On each scheduled run: read the source thread with t3_thread_read, report only new blockers, reply only NO_REPLY when nothing changed, and once the release is complete and shipped call bot_automation_pause with the automation's automationId and post a final summary.",
    "Reply DONE once the scheduled automation and work item exist.",
  ].join(" ");
  await sendTurn(surface.rpc, home.thread_id, setupRequest);
  const setupReply = await waitForReplyCount(
    surface.baseDir,
    home.thread_id,
    setupBaseline,
    timeoutMs,
  );
  check(
    "the model answered the autonomous observation setup request",
    setupReply.ok,
    String(setupReply.value?.at(-1)?.text ?? "(no reply)")
      .replace(/\s+/gu, " ")
      .slice(0, 160),
  );

  const matchesScheduleAutomation = (row) =>
    Number(row.enabled) === 1 &&
    String(row.kind) === "schedule" &&
    String(row.schedule ?? "").trim() === "* * * * *" &&
    String(row.time_zone) === "Asia/Shanghai";
  const scheduled = await waitFor(
    "enabled every-minute observation automation",
    () => readAutomations(surface.baseDir, botId),
    (rows) => rows.filter(matchesScheduleAutomation).length === 1,
    timeoutMs,
  );
  const automation = (scheduled.value ?? []).find(matchesScheduleAutomation) ?? null;
  check(
    "the Bot created an enabled every-minute scheduled automation in Asia/Shanghai",
    scheduled.ok && automation !== null && beforeAutomations.length === 0,
    JSON.stringify(automation ?? { automations: scheduled.value?.length ?? 0 }),
  );
  if (automation === null) {
    throw new Error("No enabled every-minute scheduled automation was created.");
  }
  const automationId = String(automation.automation_id);

  const soul = await surface.rpc.call("bots.homeFile.read", { botId, path: "SOUL.md" });
  const memory = await surface.rpc.call("bots.homeFile.read", { botId, path: "MEMORY.md" });
  const soulContent = String(soul.content ?? "");
  const memoryContent = String(memory.content ?? "");
  const cursorStatePattern =
    /(?:afterPosition\s*[:=]\s*\d|nextPosition\s*[:=]\s*\d|security sign-off|last checked\s*[:=]\s*\d)/iu;
  const memoryHasState =
    memoryContent.includes(sourceThreadId) ||
    memoryContent.includes(marker) ||
    cursorStatePattern.test(memoryContent);
  const soulHasProgressState = soulContent.includes(marker) || cursorStatePattern.test(soulContent);
  check(
    "SOUL.md and MEMORY.md do not contain cursor or progress state",
    !soulHasProgressState && !memoryHasState,
    JSON.stringify({
      soulRevision: soul.revision,
      memoryRevision: memory.revision,
      memoryHasState,
      soulHasProgressState,
      soulSnippet: soulContent.replace(/\s+/gu, " ").slice(0, 120),
      memorySnippet: memoryContent.replace(/\s+/gu, " ").slice(0, 120),
    }),
  );
  const items = readItems(surface.baseDir, botId);
  const itemId = items.length === 1 ? String(items[0].item_id) : null;
  check(
    "the monitoring is tracked on exactly one work item",
    items.length === 1 && itemId !== null,
    JSON.stringify(
      items.map((row) => ({ itemId: row.item_id, title: row.title, status: row.status })),
    ),
  );
  if (itemId === null) throw new Error("No single monitoring work item was found.");
  const itemBeforeCycle1 = readItemRow(surface.baseDir, itemId);
  const itemVersionBeforeCycle1 = Number(itemBeforeCycle1?.version ?? 0);
  const commentsBeforeCycle1 = readItemComments(surface.baseDir, itemId).length;
  const linksBeforeCycle1 = readItemLinks(surface.baseDir, itemId).length;

  // Cycle 1: real scheduler tick with the initial blocker in the source thread only.
  const cycle1ReplyBaseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const cycle1ToolBaseline = readTurnItemMaxRowId(surface.baseDir, home.thread_id);
  const cycle1Timeout = Math.max(timeoutMs, 180_000);
  const cycle1Wait = await waitFor(
    "first real scheduled observation run",
    () => ({
      runs: readAutomationRuns(surface.baseDir, automationId),
      replies: readAssistantReplies(surface.baseDir, home.thread_id),
    }),
    (value) => {
      const scheduledRuns = terminalScheduledRuns(value.runs);
      if (scheduledRuns.length === 0) return false;
      if (scheduledRuns.some((run) => String(run.status) !== "completed")) return true;
      const completedNonQuiet = scheduledRuns.some(
        (run) =>
          String(run.status) === "completed" && String(run.execution_status ?? "") !== "quiet",
      );
      return completedNonQuiet && value.replies.length > cycle1ReplyBaseline;
    },
    cycle1Timeout,
  );
  const cycle1Runs = cycle1Wait.value?.runs ?? [];
  const cycle1ScheduledTerminal = terminalScheduledRuns(cycle1Runs);
  const cycle1NewReplies = (cycle1Wait.value?.replies ?? [])
    .slice(cycle1ReplyBaseline)
    .map((row) => String(row.text ?? ""));
  const cycle1Invoked = readInvokedToolNames(surface.baseDir, home.thread_id, cycle1ToolBaseline);
  const allInvokedAfterCycle1 = readInvokedToolNames(surface.baseDir, home.thread_id);
  check(
    "a real scheduler tick created and completed a trigger='scheduled' run without any Home chat turn",
    cycle1Wait.ok &&
      cycle1ScheduledTerminal.some(
        (run) =>
          String(run.status) === "completed" && String(run.execution_status ?? "") !== "quiet",
      ),
    JSON.stringify({
      runs: cycle1Runs.map((run) => ({
        runId: run.run_id,
        trigger: run.trigger,
        status: run.status,
        executionStatus: run.execution_status,
        deliveryStatus: run.delivery_status,
        scheduledFor: run.scheduled_for,
        finishedAt: run.finished_at,
      })),
    }),
  );
  const cycle1ReportText = cycle1NewReplies.filter((text) => !isQuietReplyText(text)).join("\n");
  check(
    "the first scheduled run read the source thread with t3_thread_read",
    invokedToolIncludes(cycle1Invoked, "t3_thread_read") &&
      invokedToolIncludes(allInvokedAfterCycle1, "t3_thread_read"),
    JSON.stringify({ cycle1Invoked, allInvoked: allInvokedAfterCycle1 }),
  );
  check(
    "the first scheduled run reported the blocker in Home from real observation",
    cycle1Wait.ok &&
      cycle1NewReplies.length > 0 &&
      !repliesAreQuietOnly(cycle1NewReplies) &&
      reportsSecurityBlocker(cycle1ReportText),
    cycle1NewReplies.map((text) => text.replace(/\s+/gu, " ").slice(0, 200)).join(" | ") ||
      "(no reply)",
  );

  const cycle1Item = readItemRow(surface.baseDir, itemId);
  const cycle1Comments = readItemComments(surface.baseDir, itemId);
  const cycle1Links = readItemLinks(surface.baseDir, itemId);
  const cycle1Items = readItems(surface.baseDir, botId);
  const cycle1ItemText = [
    cycle1Item?.title,
    cycle1Item?.description,
    cycle1Item?.done_means,
    cycle1Item?.close_note,
    ...cycle1Comments.map((comment) => comment.body),
    ...cycle1Links.map((link) => `${link.kind} ${link.ref} ${link.label ?? ""}`),
  ]
    .filter((value) => typeof value === "string")
    .join("\n");
  const cycle1ConcreteText = [
    cycle1Item?.description,
    ...cycle1Comments.map((comment) => comment.body),
    ...cycle1Links.map((link) => `${link.kind} ${link.ref} ${link.label ?? ""}`),
  ]
    .filter((value) => typeof value === "string")
    .join("\n");
  const itemUpdatedByCycle1 =
    Number(cycle1Item?.version ?? 0) > itemVersionBeforeCycle1 ||
    cycle1Comments.length > commentsBeforeCycle1 ||
    cycle1Links.length > linksBeforeCycle1;
  const cycle1ItemHasConcreteState =
    cycle1ConcreteText.includes(sourceThreadId) ||
    /security sign-off/iu.test(cycle1ConcreteText) ||
    /(?:afterPosition\s*[:=]\s*\d|nextPosition\s*[:=]\s*\d|last checked\s*[:=]\s*\d|cursor\s*[:=]\s*\d)/iu.test(
      cycle1ConcreteText,
    );
  check(
    "the monitoring work item kept its identity and recorded the source or blocker",
    cycle1Items.length === 1 &&
      String(cycle1Items[0]?.item_id) === itemId &&
      itemUpdatedByCycle1 &&
      cycle1ItemHasConcreteState,
    JSON.stringify({
      items: cycle1Items.map((row) => ({ itemId: row.item_id, title: row.title })),
      version: cycle1Item?.version,
      versionBeforeCycle1: itemVersionBeforeCycle1,
      commentCount: cycle1Comments.length,
      linkCount: cycle1Links.length,
      itemText: cycle1ItemText.replace(/\s+/gu, " ").slice(0, 300),
      concreteText: cycle1ConcreteText.replace(/\s+/gu, " ").slice(0, 300),
      itemUpdatedByCycle1,
      cycle1ItemHasConcreteState,
    }),
  );

  // Cycle 2: real scheduler tick with the source thread unchanged.
  const cycle1RunIds = new Set(cycle1Runs.map((run) => String(run.run_id)));
  const cycle2ReplyBaseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const cycle2Timeout = Math.max(timeoutMs, 180_000);
  const cycle2Wait = await waitFor(
    "second real scheduled observation run",
    () => ({
      runs: readAutomationRuns(surface.baseDir, automationId),
      replies: readAssistantReplies(surface.baseDir, home.thread_id),
    }),
    (value) =>
      terminalScheduledRuns(value.runs).some((run) => !cycle1RunIds.has(String(run.run_id))),
    cycle2Timeout,
  );
  const cycle2Runs = cycle2Wait.value?.runs ?? [];
  const cycle2NewScheduled = terminalScheduledRuns(cycle2Runs).filter(
    (run) => !cycle1RunIds.has(String(run.run_id)),
  );
  const cycle2Run = cycle2NewScheduled.at(-1) ?? null;
  const cycle2NewReplies = (cycle2Wait.value?.replies ?? [])
    .slice(cycle2ReplyBaseline)
    .map((row) => String(row.text ?? ""));
  await sleep(2_000);
  const cycle2RunsAfterSettle = readAutomationRuns(surface.baseDir, automationId);
  const cycle2NewScheduledAfterSettle = terminalScheduledRuns(cycle2RunsAfterSettle).filter(
    (run) => !cycle1RunIds.has(String(run.run_id)),
  );
  const cycle2RunAfterSettle = cycle2NewScheduledAfterSettle.at(-1) ?? cycle2Run;
  const cycle2NewRepliesAfterSettle = readAssistantReplies(surface.baseDir, home.thread_id)
    .slice(cycle2ReplyBaseline)
    .map((row) => String(row.text ?? ""));
  check(
    "the next scheduled tick on unchanged source stayed quiet with no duplicate blocker",
    cycle2Wait.ok &&
      cycle2RunAfterSettle !== null &&
      String(cycle2RunAfterSettle.status) === "completed" &&
      isQuietScheduledRun(cycle2RunAfterSettle, cycle2NewRepliesAfterSettle),
    JSON.stringify({
      run: cycle2RunAfterSettle
        ? {
            runId: cycle2RunAfterSettle.run_id,
            trigger: cycle2RunAfterSettle.trigger,
            status: cycle2RunAfterSettle.status,
            executionStatus: cycle2RunAfterSettle.execution_status,
            finishedAt: cycle2RunAfterSettle.finished_at,
          }
        : null,
      replies: cycle2NewReplies.map((text) => text.replace(/\s+/gu, " ").slice(0, 160)),
      repliesAfterSettle: cycle2NewRepliesAfterSettle.map((text) =>
        text.replace(/\s+/gu, " ").slice(0, 160),
      ),
    }),
  );
  const cycle2Items = readItems(surface.baseDir, botId);
  check(
    "the unchanged tick kept the same single monitoring work item",
    cycle2Items.length === 1 && String(cycle2Items[0]?.item_id) === itemId,
    JSON.stringify(
      cycle2Items.map((row) => ({ itemId: row.item_id, title: row.title, status: row.status })),
    ),
  );

  // Restart the server on the exact same baseDir; automation and item must survive.
  surface = await ctx.restart(surface);
  const restartedAutomation =
    readAutomations(surface.baseDir, botId).find(
      (row) => String(row.automation_id) === automationId,
    ) ?? null;
  const restartedItems = readItems(surface.baseDir, botId);
  check(
    "restarting on the same baseDir kept the automation enabled and the same monitoring item",
    restartedAutomation !== null &&
      Number(restartedAutomation.enabled) === 1 &&
      restartedItems.length === 1 &&
      String(restartedItems[0]?.item_id) === itemId,
    JSON.stringify({
      automation: restartedAutomation,
      items: restartedItems.map((row) => ({ itemId: row.item_id, title: row.title })),
    }),
  );

  // Cycle 3: write completion ONLY to the source thread. Never message the Bot's Home chat.
  const preRestartRunIds = new Set(
    readAutomationRuns(surface.baseDir, automationId).map((run) => String(run.run_id)),
  );
  const sourceMessageBaseline = readThreadMessages(surface.baseDir, sourceThreadId, "user").length;
  await sendTurn(
    surface.rpc,
    sourceThreadId,
    `Release v2.4 final update: security sign-off approved and release v2.4 is now complete and shipped to production. Marker ${marker}-done.`,
  );
  const sourceThird = await waitFor(
    "source thread completion message",
    () => readThreadMessages(surface.baseDir, sourceThreadId, "user"),
    (rows) => rows.length > sourceMessageBaseline,
    Math.min(timeoutMs, 60_000),
  );
  check(
    "the completion update landed only in the source thread",
    sourceThird.ok,
    `${sourceThird.value?.length ?? 0} user message(s) in ${sourceThreadId}`,
  );
  // Snapshot after restart and after the completion message lands, so a pre-completion scheduled
  // reply cannot satisfy the final summary assertion.
  const cycle3ReplyBaseline = readAssistantReplies(surface.baseDir, home.thread_id).length;
  const cycle3ToolBaseline = readTurnItemMaxRowId(surface.baseDir, home.thread_id);

  const cycle3Timeout = Math.max(timeoutMs, 240_000);
  const cycle3Wait = await waitFor(
    "post-restart scheduled completion run and self-pause",
    () => ({
      runs: readAutomationRuns(surface.baseDir, automationId),
      automation:
        readAutomations(surface.baseDir, botId).find(
          (row) => String(row.automation_id) === automationId,
        ) ?? null,
      replies: readAssistantReplies(surface.baseDir, home.thread_id),
    }),
    (value) => {
      const freshRuns = terminalScheduledRuns(value.runs).filter(
        (run) => !preRestartRunIds.has(String(run.run_id)),
      );
      const paused = value.automation !== null && Number(value.automation.enabled) === 0;
      const summaryLanded = value.replies.length > cycle3ReplyBaseline;
      return freshRuns.length > 0 && paused && summaryLanded;
    },
    cycle3Timeout,
  );
  const cycle3Runs = cycle3Wait.value?.runs ?? [];
  const cycle3FreshRuns = terminalScheduledRuns(cycle3Runs).filter(
    (run) => !preRestartRunIds.has(String(run.run_id)),
  );
  const pausedAutomation = cycle3Wait.value?.automation ?? null;
  const cycle3NewReplies = (cycle3Wait.value?.replies ?? [])
    .slice(cycle3ReplyBaseline)
    .map((row) => String(row.text ?? ""));
  const cycle3Invoked = readInvokedToolNames(surface.baseDir, home.thread_id, cycle3ToolBaseline);
  const allInvokedAfterCycle3 = readInvokedToolNames(surface.baseDir, home.thread_id);
  check(
    "a post-restart real scheduled run executed after the source completion update",
    cycle3Wait.ok &&
      cycle3FreshRuns.length >= 1 &&
      cycle3FreshRuns.some((run) => String(run.status) === "completed"),
    JSON.stringify(
      cycle3FreshRuns.map((run) => ({
        runId: run.run_id,
        trigger: run.trigger,
        status: run.status,
        executionStatus: run.execution_status,
        scheduledFor: run.scheduled_for,
        finishedAt: run.finished_at,
      })),
    ),
  );
  check(
    "the model paused the exact automationId in SQLite",
    pausedAutomation !== null &&
      String(pausedAutomation.automation_id) === automationId &&
      Number(pausedAutomation.enabled) === 0,
    JSON.stringify(pausedAutomation),
  );
  check(
    "the completion turn called bot_automation_pause",
    invokedToolIncludes(cycle3Invoked, "bot_automation_pause") &&
      invokedToolIncludes(allInvokedAfterCycle3, "bot_automation_pause"),
    JSON.stringify({ cycle3Invoked, allInvoked: allInvokedAfterCycle3 }),
  );
  check(
    "the completion turn posted a non-quiet final summary in Home",
    cycle3NewReplies.some((text) => !isQuietReplyText(text) && reportsReleaseComplete(text)),
    cycle3NewReplies.map((text) => text.replace(/\s+/gu, " ").slice(0, 200)).join(" | ") ||
      "(no reply)",
  );

  // Cycle 4: the next scheduled minute after the self-pause must dispatch zero runs.
  await sleep(2_000);
  const runsAfterPause = readAutomationRuns(surface.baseDir, automationId);
  const runIdsAfterPause = new Set(runsAfterPause.map((run) => String(run.run_id)));
  const runCountAfterPause = runsAfterPause.length;
  const msToNextMinute = 60_000 - (Date.now() % 60_000);
  const quietWaitMs = Math.min(85_000, Math.max(25_000, msToNextMinute + 20_000));
  log(
    `scenario12 waiting ${Math.round(quietWaitMs / 1000)}s for the next scheduled minute after pause`,
  );
  await sleep(quietWaitMs);
  const runsAfterQuiet = readAutomationRuns(surface.baseDir, automationId);
  const newRunsAfterPause = runsAfterQuiet
    .map((run) => String(run.run_id))
    .filter((runId) => !runIdsAfterPause.has(runId));
  check(
    "the next scheduled minute after self-pause dispatches zero runs",
    runsAfterQuiet.length === runCountAfterPause && newRunsAfterPause.length === 0,
    JSON.stringify({
      runCountAfterPause,
      runCountAfterQuiet: runsAfterQuiet.length,
      newRunsAfterPause,
    }),
  );

  return {
    botId,
    sourceThreadId,
    automationId,
    itemId,
    automation: pausedAutomation,
    runs: readAutomationRuns(surface.baseDir, automationId).map((run) => ({
      runId: run.run_id,
      trigger: run.trigger,
      status: run.status,
      executionStatus: run.execution_status,
      scheduledFor: run.scheduled_for,
      finishedAt: run.finished_at,
    })),
    items: readItems(surface.baseDir, botId).map((row) => ({
      itemId: row.item_id,
      title: row.title,
      status: row.status,
    })),
    trace: readTurnTrace(surface.baseDir, home.thread_id),
  };
}

async function peerPairingCode(surface, token) {
  const response = await fetch(`${surface.origin}/api/auth/pairing-token`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ access: "auto", purpose: "peer-link" }),
  });
  if (!response.ok) {
    throw new Error(
      `pairing-token HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`,
    );
  }
  const body = await response.json();
  if (typeof body.credential !== "string" || body.credential.length === 0) {
    throw new Error("pairing-token returned no credential");
  }
  return body.credential;
}

const SCENARIOS = {
  1: scenario1,
  2: scenario2,
  3: scenario3,
  4: scenario4,
  5: scenario5,
  6: scenario6,
  7: scenario7,
  8: scenario8,
  9: scenario9,
  10: scenario10,
  11: scenario11,
  12: scenario12,
};

function markdownReport(report) {
  const lines = [];
  lines.push("# Chaos Code Bot real-model evaluation");
  lines.push("");
  lines.push(`- Generated: ${report.generatedAt}`);
  lines.push(`- Provider: \`${report.provider}\` · model: \`${report.model}\``);
  lines.push(`- Gateway: ${report.gateway.reachable ? report.gateway.url : "unreachable"}`);
  lines.push(
    `- Scenarios: ${report.scenarios.length} · passed: ${report.passed} · failed: ${report.failed}`,
  );
  lines.push(`- Duration: ${(report.durationMs / 1000).toFixed(1)}s`);
  lines.push("");
  lines.push("| # | Scenario | Result | Latency | Assertions |");
  lines.push("| ---: | --- | --- | ---: | --- |");
  for (const scenario of report.scenarios) {
    const failed = scenario.checks.filter((entry) => !entry.ok).length;
    lines.push(
      `| ${scenario.id} | ${scenario.title} | ${scenario.ok ? "PASS" : "FAIL"} | ${(scenario.latencyMs / 1000).toFixed(1)}s | ${scenario.checks.length - failed}/${scenario.checks.length} |`,
    );
  }
  lines.push("");
  for (const scenario of report.scenarios) {
    lines.push(`## ${scenario.id}. ${scenario.title}`);
    lines.push("");
    lines.push(
      `- Result: **${scenario.ok ? "PASS" : "FAIL"}** in ${(scenario.latencyMs / 1000).toFixed(1)}s`,
    );
    lines.push(
      `- Evidence: ${scenario.evidence === null ? "(none)" : `\`${JSON.stringify(scenario.evidence).slice(0, 400)}\``}`,
    );
    if (scenario.error !== null)
      lines.push(`- Error: \`${scenario.error.replace(/\s+/gu, " ").slice(0, 400)}\``);
    lines.push("");
    lines.push("| Assertion | Result | Detail |");
    lines.push("| --- | --- | --- |");
    for (const entry of scenario.checks) {
      lines.push(
        `| ${entry.name} | ${entry.ok ? "PASS" : "FAIL"} | ${(entry.detail ?? "").replace(/\|/gu, "\\|").slice(0, 300)} |`,
      );
    }
    lines.push("");
    if (scenario.trace.length > 0) {
      lines.push("Tool / reply trace:");
      lines.push("");
      for (const entry of scenario.trace) lines.push(`- \`${entry.kind}\` ${entry.text}`);
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

async function probeGateway() {
  const configured = process.env.MAGPIE_GATEWAY_URL?.trim();
  const candidates =
    configured === undefined || configured === "" ? GATEWAY_CANDIDATES : [configured];
  const failures = [];
  for (const baseUrl of candidates) {
    try {
      const response = await fetch(`${baseUrl}/v1/models`, { signal: AbortSignal.timeout(2500) });
      if (!response.ok) {
        failures.push(`${baseUrl}: HTTP ${response.status}`);
        continue;
      }
      const body = await response.json();
      return {
        reachable: true,
        url: baseUrl,
        models: (body?.data ?? []).map((entry) => String(entry?.id ?? "")),
        failures,
      };
    } catch (cause) {
      failures.push(`${baseUrl}: ${String(cause instanceof Error ? cause.message : cause)}`);
    }
  }
  return { reachable: false, url: null, models: [], failures };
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
  const runId = new Date(startedAt).toISOString().replace(/[:.]/gu, "-");
  const tempRoot = NodePath.join(NodeOS.tmpdir(), `chaos-real-model-${runId}`);
  const outPath = NodePath.resolve(
    options.out ?? NodePath.join(NodeOS.tmpdir(), "real-model-eval-report.md"),
  );
  const jsonPath = outPath.endsWith(".md") ? `${outPath.slice(0, -3)}.json` : `${outPath}.json`;

  log(
    `provider=${options.provider} model=${options.model} scenarios=${options.scenarios.join(",")}`,
  );
  const gateway = await probeGateway();
  const report = {
    generatedAt: new Date(startedAt).toISOString(),
    provider: options.provider,
    model: options.model,
    gateway,
    scenarios: [],
    passed: 0,
    failed: 0,
    durationMs: 0,
    artifacts: { tempRoot, markdown: outPath, json: jsonPath },
  };

  if (!gateway.reachable) {
    report.failed = options.scenarios.length;
    for (const id of options.scenarios) {
      report.scenarios.push({
        id,
        title: SCENARIO_TITLES[id],
        ok: false,
        latencyMs: 0,
        checks: [
          {
            name: "the Magpie gateway is reachable",
            ok: false,
            detail: gateway.failures.join(" | ") || "no candidate answered /v1/models",
          },
        ],
        trace: [],
        evidence: null,
        error: "Magpie gateway unreachable; the real-model run fails closed.",
      });
    }
    report.durationMs = Date.now() - startedAt;
    NodeFS.mkdirSync(NodePath.dirname(outPath), { recursive: true });
    NodeFS.writeFileSync(outPath, markdownReport(report));
    NodeFS.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
    process.stderr.write(
      `[real-model] Magpie gateway unreachable (${gateway.failures.join(" | ")}); wrote ${outPath}\n`,
    );
    process.exit(1);
  }

  NodeFS.mkdirSync(tempRoot, { recursive: true });
  const servers = [];
  const rpcs = [];
  const model = { instanceId: options.provider, model: options.model };
  const timeoutMs = options.timeoutSeconds * 1000;

  const boot = async (label) => {
    const suffix = NodeCrypto.randomBytes(2).toString("hex");
    const baseDir = NodePath.join(tempRoot, `${label.toLowerCase()}-${suffix}`);
    NodeFS.mkdirSync(baseDir, { recursive: true });
    writeSettings(baseDir, {
      provider: options.provider,
      model: options.model,
      gatewayUrl: gateway.url,
    });
    const port = await freePort();
    const server = startServer({ label, baseDir, port });
    servers.push(server);
    await waitForReady(server, Math.min(timeoutMs, 180_000));
    log(`${label} server ready at ${server.origin} (${baseDir})`);
    const token = mintToken(baseDir);
    const environmentId = readEnvironmentId(baseDir);
    const rpc = await connectRpc(server.origin, token);
    rpcs.push(rpc);
    const providerReady = await waitForProviderReady(
      rpc,
      options.provider,
      Math.min(timeoutMs, 60_000),
    );
    if (!providerReady) {
      log(`${label} provider ${options.provider} was not ready before the boot wait ended`);
    }
    return { label, suffix, baseDir, port, origin: server.origin, token, environmentId, rpc };
  };

  const restart = async (surface) => {
    try {
      surface.rpc.close();
    } catch {
      // Already closed.
    }
    const rpcIndex = rpcs.indexOf(surface.rpc);
    if (rpcIndex >= 0) rpcs.splice(rpcIndex, 1);
    const serverIndex = servers.findIndex(
      (server) =>
        server.label === surface.label &&
        server.baseDir === surface.baseDir &&
        server.port === surface.port,
    );
    if (serverIndex >= 0) {
      const [activeServer] = servers.splice(serverIndex, 1);
      await stopServer(activeServer);
    }
    const port = await freePort();
    const server = startServer({ label: surface.label, baseDir: surface.baseDir, port });
    servers.push(server);
    await waitForReady(server, Math.min(timeoutMs, 180_000));
    log(`${surface.label} server restarted at ${server.origin} (${surface.baseDir})`);
    const token = mintToken(surface.baseDir);
    const rpc = await connectRpc(server.origin, token);
    rpcs.push(rpc);
    const providerReady = await waitForProviderReady(
      rpc,
      options.provider,
      Math.min(timeoutMs, 60_000),
    );
    if (!providerReady) {
      log(`${surface.label} provider ${options.provider} was not ready after restart`);
    }
    return {
      ...surface,
      port,
      origin: server.origin,
      token,
      rpc,
    };
  };

  try {
    for (const id of options.scenarios) {
      const scenarioStartedAt = Date.now();
      const entries = checks();
      const ctx = {
        model,
        timeoutMs,
        runId,
        check: entries.check,
        boot,
        restart,
      };
      let evidence = null;
      let trace = [];
      let error = null;
      try {
        // Scenario 7 boots its own pair (H and B) inside the driver; every other scenario gets one.
        if (id !== 7) ctx.surface = await boot(`S${id}`);
        const result = await SCENARIOS[id](ctx);
        evidence = result;
        trace = result?.trace ?? [];
      } catch (cause) {
        error = String(cause instanceof Error ? (cause.message ?? String(cause)) : cause);
        entries.check(`scenario ${id} completed without throwing`, false, error.slice(0, 400));
      }
      const ok =
        entries.entries.length > 0 && entries.entries.every((entry) => entry.ok) && error === null;
      const latencyMs = Date.now() - scenarioStartedAt;
      report.scenarios.push({
        id,
        title: SCENARIO_TITLES[id],
        ok,
        latencyMs,
        checks: entries.entries,
        trace,
        evidence,
        error,
      });
      if (ok) report.passed += 1;
      else report.failed += 1;
      log(`scenario ${id} ${ok ? "PASS" : "FAIL"} in ${(latencyMs / 1000).toFixed(1)}s`);

      // Tear each scenario's processes down before the next one starts.
      for (const rpc of rpcs.splice(0)) {
        try {
          rpc.close();
        } catch {
          // Already closed.
        }
      }
      for (const server of servers.splice(0)) {
        await stopServer(server);
      }
    }
  } finally {
    for (const rpc of rpcs.splice(0)) {
      try {
        rpc.close();
      } catch {
        // Already closed.
      }
    }
    for (const server of servers.splice(0)) {
      await stopServer(server);
    }
    if (!options.keep) await removeTree(tempRoot);
    else log(`kept throwaway base dirs under ${tempRoot}`);
  }

  report.durationMs = Date.now() - startedAt;
  NodeFS.mkdirSync(NodePath.dirname(outPath), { recursive: true });
  NodeFS.writeFileSync(outPath, markdownReport(report));
  NodeFS.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(
    `real-model eval: ${report.passed}/${report.scenarios.length} passed in ${(report.durationMs / 1000).toFixed(1)}s\n` +
      `markdown: ${outPath}\njson: ${jsonPath}\n`,
  );
  process.exit(report.failed === 0 ? 0 : 1);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href
) {
  await main();
}
