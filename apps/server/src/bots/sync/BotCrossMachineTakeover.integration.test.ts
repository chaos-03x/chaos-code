// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-timers -- the takeover proof spawns three real server OS processes, drives their loopback HTTP endpoints and prints their PIDs, ports and epochs.
import * as NodeBuffer from "node:buffer";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { BotWsRpcGroup, WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import * as BotHomeSnapshot from "./BotHomeSnapshot.ts";

const TakeoverRpcGroup = WsRpcGroup.merge(BotWsRpcGroup);

class TakeoverProofError extends Schema.TaggedError<TakeoverProofError>()("TakeoverProofError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

const BIN_PATH = NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url));
const REPO_ROOT = NodePath.resolve(NodePath.dirname(BIN_PATH), "../../..");
const READY_MARKER = "T3 Code server is ready.";
const DEV_URL = "http://127.0.0.1:5733";
const SOUL_CONTENT = "# Soul\nYou are the takeover proof bot.\n";
const MEMORY_CONTENT = "# Memory\n- initial fact: takeover proof\n";
const WAIT_ID = "takeover-wait-1";
const WAIT_REASON = "Owner reply pending";

const isTakeoverProofError = Schema.is(TakeoverProofError);

const proofError = (detail: string, cause?: unknown): TakeoverProofError =>
  new TakeoverProofError({
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const errorOf = (cause: unknown): TakeoverProofError =>
  isTakeoverProofError(cause)
    ? cause
    : proofError(cause instanceof Error ? cause.message : String(cause), cause);

const tryPromise = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: errorOf });

type ExecResult = { readonly status: number; readonly text: string };

/**
 * A `serve` process spawned for this test: its own base dir, SQLite files, port and PID.
 */
interface ServerHandle {
  readonly label: string;
  readonly baseDir: string;
  readonly port: number;
  readonly origin: string;
  readonly pid: number;
  readonly child: NodeChildProcess.ChildProcess;
  readonly exited: Promise<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }>;
  readonly output: () => string;
}

const reservePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(proofError("could not reserve a loopback port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });

const serverEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [
    "T3CODE_HOME",
    "T3CODE_DEV_AUTH_TOKEN",
    "T3CODE_BOTS_DISABLED",
    "CHAOS_BOTS_DISABLED",
    "T3CODE_MODE",
    "T3CODE_PORT",
    "T3CODE_HOST",
    "VITE_DEV_SERVER_URL",
    "T3CODE_DEV_ALLOWED_ORIGINS",
  ]) {
    delete env[name];
  }
  env["T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD"] = "0";
  // The replay agent honours this cap, so recorded turns finish without test-time pacing.
  env["T3_DEV_REPLAY_MAX_DELAY_MS"] = "0";
  return env;
};

const prepareBaseDir = (baseDir: string): void => {
  const userdata = NodePath.join(baseDir, "userdata");
  NodeFS.mkdirSync(userdata, { recursive: true });
  const settings = {
    defaultModelSelection: { instanceId: "devReplay", model: "showcase" },
    providerInstances: {
      codex: { driver: "codex", enabled: false, config: { binaryPath: "/usr/bin/false" } },
      claudeAgent: { driver: "claudeAgent", enabled: false },
      cursor: { driver: "cursor", enabled: false },
      fx: { driver: "fx", enabled: false },
      kiro: { driver: "kiro", enabled: false },
      muse: { driver: "muse", enabled: false },
      pi: { driver: "pi", enabled: false },
      opencode: { driver: "opencode", enabled: false },
      antigravity: { driver: "antigravity", enabled: false },
    },
  };
  NodeFS.writeFileSync(NodePath.join(userdata, "settings.json"), JSON.stringify(settings));
};

const spawnServer = (
  label: string,
  baseDir: string,
  port: number,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<ServerHandle> =>
  new Promise((resolve, reject) => {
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
        DEV_URL,
        "--no-browser",
      ],
      {
        cwd: REPO_ROOT,
        env: { ...serverEnv(), ...extraEnv },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const stdout = child.stdout;
    const stderr = child.stderr;
    if (stdout === null || stderr === null) {
      child.kill("SIGKILL");
      reject(proofError(`${label} stdio was not piped`));
      return;
    }
    const pid = child.pid;
    if (pid === undefined) {
      child.kill("SIGKILL");
      reject(proofError(`${label} did not receive a PID`));
      return;
    }
    let output = "";
    let settled = false;
    const exited = new Promise<{
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    }>((done) => {
      child.once("exit", (code, signal) => done({ code, signal }));
    });
    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(proofError(`${label} (pid ${pid}): ${reason}\n${output.slice(-8000)}`));
    };
    const inspect = () => {
      if (settled) return;
      if (output.includes(READY_MARKER)) {
        settled = true;
        resolve({
          label,
          baseDir,
          port,
          origin: `http://127.0.0.1:${port}`,
          pid,
          child,
          exited,
          output: () => output,
        });
      }
    };
    stdout.on("data", (chunk: NodeBuffer.Buffer) => {
      output += chunk.toString("utf8");
      inspect();
    });
    stderr.on("data", (chunk: NodeBuffer.Buffer) => {
      output += chunk.toString("utf8");
    });
    child.once("error", (error) => fail(`spawn failed: ${error.message}`));
    void exited.then(({ code, signal }) => {
      if (!settled)
        fail(`exited before readiness (code ${String(code)}, signal ${String(signal)})`);
    });
  });

const terminate = async (handle: ServerHandle, graceMs = 2_000): Promise<void> => {
  if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
    await handle.exited;
    return;
  }
  handle.child.kill("SIGTERM");
  const stopped = await Promise.race([
    handle.exited.then(() => true),
    new Promise<boolean>((resolve) => {
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- bounded grace period before escalating SIGKILL on a spawned server process.
      setTimeout(() => resolve(false), graceMs);
    }),
  ]);
  if (!stopped && handle.child.exitCode === null && handle.child.signalCode === null) {
    handle.child.kill("SIGKILL");
    await handle.exited;
  }
};

const removeTree = (root: string): void => {
  const visit = (target: string) => {
    let stat: NodeFS.Stats;
    try {
      stat = NodeFS.lstatSync(target);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      try {
        NodeFS.chmodSync(target, 0o700);
      } catch {}
      for (const entry of NodeFS.readdirSync(target)) {
        visit(NodePath.join(target, entry));
      }
    } else {
      try {
        NodeFS.chmodSync(target, 0o600);
      } catch {}
    }
  };
  visit(root);
  NodeFS.rmSync(root, { recursive: true, force: true });
};

const execFile = (
  file: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.ExecFileOptions,
): Promise<{ readonly stdout: string; readonly stderr: string }> =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(file, [...args], options, (error, stdout, stderr) => {
      if (error !== null) {
        reject(proofError(`${error.message}\n${String(stderr)}`));
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });

const issueSession = async (baseDir: string): Promise<string> => {
  const result = await execFile(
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
      "bot-takeover",
    ],
    {
      cwd: REPO_ROOT,
      env: serverEnv(),
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
    },
  );
  const token = result.stdout.trim();
  if (token.length === 0) throw proofError(`auth session issue printed no token for ${baseDir}`);
  return token;
};

const jsonRequest = async (
  url: string,
  init: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  },
): Promise<ExecResult> => {
  const response = await fetch(url, {
    ...(init.method === undefined ? {} : { method: init.method }),
    ...(init.headers === undefined ? {} : { headers: init.headers }),
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  return { status: response.status, text: await response.text() };
};

const parseJson = (label: string, text: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw proofError(`${label} did not answer a JSON object: ${text.slice(0, 400)}`);
  }
  return parsed as Record<string, unknown>;
};

const mintPeerLinkCode = async (origin: string, sessionToken: string): Promise<string> => {
  const response = await jsonRequest(`${origin}/api/auth/pairing-token`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${sessionToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ access: "auto", purpose: "peer-link" }),
  });
  if (response.status !== 200) {
    throw proofError(`pairing-token HTTP ${response.status}: ${response.text.slice(0, 400)}`);
  }
  const body = parseJson("pairing-token", response.text);
  const credential = body["credential"];
  if (typeof credential !== "string" || credential.length === 0) {
    throw proofError(`pairing-token returned no credential: ${response.text.slice(0, 400)}`);
  }
  return credential;
};

interface TestPeerSession {
  readonly token: string;
  readonly peerEnvironmentId: string;
}

const sha256HexText = (text: string): string =>
  NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");

const mintPeerLinkSession = async (
  origin: string,
  pairingCode: string,
  peerEnvironmentId = "takeover-proof-peer",
): Promise<TestPeerSession> => {
  const redirectUri = "http://127.0.0.1/t3code-peer-link";
  const registered = await jsonRequest(`${origin}/oauth/mcp/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "takeover-proof-peer",
      redirect_uris: [redirectUri],
      software_id: "t3code-peer-link",
      peer_environment_id: peerEnvironmentId,
    }),
  });
  if (registered.status !== 201) {
    throw proofError(`oauth register HTTP ${registered.status}: ${registered.text.slice(0, 400)}`);
  }
  const clientId = parseJson("oauth register", registered.text)["client_id"];
  if (typeof clientId !== "string" || clientId.length === 0) {
    throw proofError("oauth register returned no client_id");
  }
  const verifier = NodeCrypto.randomBytes(32).toString("base64url");
  const challenge = NodeCrypto.createHash("sha256").update(verifier).digest("base64url");
  const state = NodeCrypto.randomBytes(16).toString("base64url");
  const decided = await jsonRequest(`${origin}/oauth/mcp/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      authorization: {
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
        resource: `${origin}/mcp`,
      },
      decision: { _tag: "pairing-code", access: "auto", code: pairingCode },
    }),
  });
  if (decided.status !== 200) {
    throw proofError(`oauth decision HTTP ${decided.status}: ${decided.text.slice(0, 400)}`);
  }
  const redirectTo = parseJson("oauth decision", decided.text)["redirectTo"];
  if (typeof redirectTo !== "string") throw proofError("oauth decision returned no redirectTo");
  const redirect = new URL(redirectTo);
  if (redirect.searchParams.get("state") !== state) {
    throw proofError("oauth decision returned another state");
  }
  const code = redirect.searchParams.get("code");
  if (code === null) throw proofError(`oauth decision returned no code: ${redirectTo}`);
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource: `${origin}/mcp`,
  });
  const token = await jsonRequest(`${origin}/oauth/mcp/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (token.status !== 200) {
    throw proofError(`oauth token HTTP ${token.status}: ${token.text.slice(0, 400)}`);
  }
  const accessToken = parseJson("oauth token", token.text)["access_token"];
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw proofError("oauth token returned no access_token");
  }
  return { token: accessToken, peerEnvironmentId };
};

const makePeerRequest = (
  session: TestPeerSession,
  fields: {
    readonly purpose: "transfer-snapshot" | "execute-turn" | "revoke";
    readonly targetMachineId: string;
    readonly botId: string;
    readonly epoch: number;
    readonly switchId: string;
    readonly expiresAt?: number;
    readonly commandId?: string;
    readonly textSha256?: string;
  },
) => ({
  v: 2,
  purpose: fields.purpose,
  issuer: session.peerEnvironmentId,
  targetMachineId: fields.targetMachineId,
  botId: fields.botId,
  epoch: fields.epoch,
  switchId: fields.switchId,
  expiresAt: fields.expiresAt ?? 4_102_444_800_000,
  ...(fields.commandId === undefined ? {} : { commandId: fields.commandId }),
  ...(fields.textSha256 === undefined ? {} : { textSha256: fields.textSha256 }),
});

const testPeerRequest = (session: TestPeerSession, body: Record<string, unknown>) => {
  const text = String(body["text"] ?? "");
  const commandId = String(body["commandId"] ?? "");
  const switchId =
    typeof body["switchId"] === "string" && body["switchId"].length > 0
      ? body["switchId"]
      : "takeover-proof-switch";
  return makePeerRequest(session, {
    purpose: "execute-turn",
    targetMachineId: String(body["targetMachineId"] ?? ""),
    botId: String(body["botId"] ?? ""),
    epoch: Number(body["expectedEpoch"] ?? 0),
    switchId,
    commandId,
    textSha256: sha256HexText(text),
  });
};

const postExecuteTurn = async (
  origin: string,
  bearer: TestPeerSession | undefined,
  body: Record<string, unknown>,
): Promise<ExecResult> =>
  jsonRequest(`${origin}/bot-switch/execute-turn`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer.token}` }),
    },
    body: JSON.stringify(
      bearer === undefined ? body : { ...body, request: testPeerRequest(bearer, body) },
    ),
  });

const readEnvironmentId = (baseDir: string): string => {
  const raw = NodeFS.readFileSync(
    NodePath.join(baseDir, "userdata", "environment-id"),
    "utf8",
  ).trim();
  if (raw.length === 0) throw proofError(`environment-id is empty under ${baseDir}`);
  return raw;
};

const botsDbPath = (baseDir: string): string =>
  NodePath.join(baseDir, "bots", "userdata", "bots.sqlite");

const queryRows = <Row>(
  dbPath: string,
  statement: string,
  bindings: ReadonlyArray<string | number | null> = [],
): ReadonlyArray<Row> => {
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(statement).all(...bindings) as unknown as ReadonlyArray<Row>;
  } finally {
    db.close();
  }
};

const mutateDb = (dbPath: string, run: (db: NodeSqlite.DatabaseSync) => void): void => {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    run(db);
  } finally {
    db.close();
  }
};

interface AutomationRow {
  readonly automation_id: string;
  readonly bot_id: string;
  readonly name: string;
  readonly schedule: string | null;
  readonly time_zone: string;
  readonly enabled: number;
  readonly status: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly updated_at: string;
}

interface ProactiveRow {
  readonly bot_id: string;
  readonly look_around_json: string | null;
  readonly tidy_up_json: string | null;
  readonly updated_at: string;
}

const scheduleSnapshots = (baseDir: string, botId: string) => {
  const dbPath = botsDbPath(baseDir);
  return {
    automations: queryRows<AutomationRow>(
      dbPath,
      "SELECT automation_id, bot_id, name, schedule, time_zone, enabled, status, next_run_at, last_run_at, updated_at " +
        "FROM automations WHERE bot_id = ? ORDER BY automation_id",
      [botId],
    ),
    proactive: queryRows<ProactiveRow>(
      dbPath,
      "SELECT bot_id, look_around_json, tidy_up_json, updated_at " +
        "FROM bot_proactive_settings WHERE bot_id = ? ORDER BY bot_id",
      [botId],
    ),
  };
};

const insertStaleHomeRows = (baseDir: string, botId: string): void => {
  const soul = "# Stale soul on A\n";
  const stale = "# Deleted before arrival\n";
  mutateDb(botsDbPath(baseDir), (db) => {
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare(
      "INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision, sha256, bytes) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      botId,
      "SOUL.md",
      soul,
      "2025-01-01T00:00:00.000Z",
      7,
      sha256HexText(soul),
      Buffer.byteLength(soul, "utf8"),
    );
    db.prepare(
      "INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision, sha256, bytes) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      botId,
      "STALE.md",
      stale,
      "2025-01-01T00:00:00.000Z",
      3,
      sha256HexText(stale),
      Buffer.byteLength(stale, "utf8"),
    );
  });
};

const insertArchivedAutomation = (baseDir: string, botId: string, automationId: string): void => {
  mutateDb(botsDbPath(baseDir), (db) => {
    db.prepare(
      "INSERT INTO automations (automation_id, bot_id, name, schedule, time_zone, enabled, status, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, 'UTC', 1, 'archived', ?, ?)",
    ).run(
      automationId,
      botId,
      "Archived schedule",
      "0 1 * * *",
      "2025-01-01T00:00:00.000Z",
      "2025-01-01T00:00:00.000Z",
    );
  });
};

const insertNonHScheduleRows = (baseDir: string, botId: string): void => {
  const nowIso = "2025-01-01T00:00:00.000Z";
  mutateDb(botsDbPath(baseDir), (db) => {
    db.prepare(
      "INSERT INTO automations (automation_id, bot_id, name, schedule, time_zone, enabled, status, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, 'UTC', 1, 'active', ?, ?)",
    ).run(`${botId}-active`, botId, "Active source schedule", "0 2 * * *", nowIso, nowIso);
    db.prepare(
      "INSERT INTO automations (automation_id, bot_id, name, schedule, time_zone, enabled, status, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, 'UTC', 1, 'archived', ?, ?)",
    ).run(`${botId}-archived`, botId, "Archived source schedule", "0 3 * * *", nowIso, nowIso);
    db.prepare(
      "INSERT INTO bot_proactive_settings (bot_id, look_around_json, tidy_up_json, updated_at) " +
        "VALUES (?, ?, ?, ?)",
    ).run(
      botId,
      '{"on":true,"every":"every-4h","focus":"source"}',
      '{"on":false,"at":"03:00"}',
      nowIso,
    );
  });
};

const buildColdTransferBundle = (
  botId: string,
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
) => {
  const entries = files.map((file, index) => {
    const bytes = new TextEncoder().encode(file.content);
    return {
      file: {
        path: file.path,
        sha256: BotHomeSnapshot.sha256Hex(bytes),
        bytes: bytes.byteLength,
        revision: index + 1,
      },
      payload: BotHomeSnapshot.encodeSnapshotBlobPayload(bytes),
    };
  });
  const manifestFiles = entries.map((entry) => entry.file);
  const version = manifestFiles.length;
  const manifest = {
    botId,
    version,
    files: manifestFiles,
    manifestDigest: BotHomeSnapshot.computeManifestDigest({
      botId,
      version,
      files: manifestFiles,
    }),
  };
  const blobs: Record<string, string> = {};
  for (const entry of entries) blobs[entry.file.sha256] = entry.payload;
  return { manifest, blobs };
};

const postPeerRoute = async (
  origin: string,
  session: TestPeerSession,
  path: string,
  body: Record<string, unknown>,
): Promise<ExecResult> =>
  jsonRequest(`${origin}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${session.token}`,
    },
    body: JSON.stringify(body),
  });

interface CoordinatorRow {
  readonly active_machine_id: string;
  readonly active_epoch: number;
  readonly status: string;
  readonly pending_switch_id: string | null;
}

interface HomeFileRow {
  readonly path: string;
  readonly content: string;
}

interface WaitRow {
  readonly status: string;
  readonly reason: string;
}

interface ChatRow {
  readonly kind: string;
  readonly status: string;
}

interface BindingRow {
  readonly thread_id: string;
  readonly status: string;
  readonly environment_id: string;
  readonly is_current: number;
}

interface MirrorRow {
  readonly role: string;
  readonly text: string;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly command_id: string | null;
}

interface CountRow {
  readonly count: number;
}

const connectRpcClient = (origin: string, sessionToken: string) =>
  Effect.gen(function* () {
    const ticket = yield* tryPromise(async () => {
      const response = await jsonRequest(`${origin}/api/auth/websocket-ticket`, {
        method: "POST",
        headers: { authorization: `Bearer ${sessionToken}` },
      });
      if (response.status !== 200) {
        throw proofError(
          `websocket-ticket HTTP ${response.status}: ${response.text.slice(0, 400)}`,
        );
      }
      const value = parseJson("websocket-ticket", response.text)["ticket"];
      if (typeof value !== "string" || value.length === 0) {
        throw proofError("websocket-ticket returned no ticket");
      }
      return value;
    });
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(
          Socket.layerWebSocket(
            `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
          ),
        ),
        Layer.provide(RpcSerialization.layerJson),
        Layer.provide(NodeWS.layerWebSocketConstructor),
      ),
    );
    return yield* RpcClient.make(TakeoverRpcGroup).pipe(Effect.provideContext(protocol));
  });

const note = (message: string) => Effect.logInfo(`[takeover] ${message}`);

it.live(
  "runs a bot from H to A to B across three real server processes, SIGKILLs A and fences its restart",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-bot-takeover-"));
        const dirH = NodePath.join(root, "H");
        const dirA = NodePath.join(root, "A");
        const dirB = NodePath.join(root, "B");
        for (const dir of [dirH, dirA, dirB]) prepareBaseDir(dir);
        const spawned: ServerHandle[] = [];
        const spawnTracked = (
          label: string,
          baseDir: string,
          port: number,
          extraEnv: Readonly<Record<string, string>> = {},
        ) =>
          tryPromise(async () => {
            const handle = await spawnServer(label, baseDir, port, extraEnv);
            spawned.push(handle);
            return handle;
          });

        return yield* Effect.gen(function* () {
          const [portH, portA, portB] = yield* tryPromise(() =>
            Promise.all([reservePort(), reservePort(), reservePort()]),
          );
          const [procH, procA, procB] = yield* Effect.all(
            [
              spawnTracked("H", dirH, portH),
              spawnTracked("A", dirA, portA),
              spawnTracked("B", dirB, portB),
            ],
            { concurrency: "unbounded" },
          );
          const envH = readEnvironmentId(dirH);
          const envA = readEnvironmentId(dirA);
          const envB = readEnvironmentId(dirB);
          yield* note(`spawned H pid=${procH.pid} port=${portH} env=${envH}`);
          yield* note(`spawned A pid=${procA.pid} port=${portA} env=${envA}`);
          yield* note(`spawned B pid=${procB.pid} port=${portB} env=${envB}`);

          const [tokenH, tokenA, tokenB] = yield* tryPromise(() =>
            Promise.all([issueSession(dirH), issueSession(dirA), issueSession(dirB)]),
          );
          const [clientH, clientA, clientB] = yield* Effect.all(
            [
              connectRpcClient(procH.origin, tokenH),
              connectRpcClient(procA.origin, tokenA),
              connectRpcClient(procB.origin, tokenB),
            ],
            { concurrency: "unbounded" },
          );

          const waitForDevReplay = (label: string, client: typeof clientH) =>
            client[WS_METHODS.subscribeServerConfig]({}).pipe(
              Stream.filter((event) => {
                const providers =
                  event.type === "snapshot"
                    ? event.config.providers
                    : event.type === "providerStatuses"
                      ? event.payload.providers
                      : [];
                return providers.some(
                  (provider) =>
                    provider.instanceId === "devReplay" &&
                    provider.enabled &&
                    provider.installed &&
                    provider.models.some((model) => model.slug === "showcase"),
                );
              }),
              Stream.runHead,
              Effect.timeout("45 seconds"),
              Effect.flatMap(
                Option.match({
                  onNone: () =>
                    Effect.fail(proofError(`${label} devReplay never advertised showcase`)),
                  onSome: () => Effect.void,
                }),
              ),
            );
          yield* Effect.all(
            [
              waitForDevReplay("H", clientH),
              waitForDevReplay("A", clientA),
              waitForDevReplay("B", clientB),
            ],
            { concurrency: "unbounded" },
          );

          const [codeA, codeB, codeHForA, codeHForB] = yield* tryPromise(() =>
            Promise.all([
              mintPeerLinkCode(procA.origin, tokenA),
              mintPeerLinkCode(procB.origin, tokenB),
              mintPeerLinkCode(procH.origin, tokenH),
              mintPeerLinkCode(procH.origin, tokenH),
            ]),
          );
          const linkHA = yield* clientH[WS_METHODS.peerLinksLink]({
            url: procA.origin,
            pairingCode: codeA,
            access: "auto",
          });
          assert.equal(String(linkHA.environmentId), envA);
          const linkHB = yield* clientH[WS_METHODS.peerLinksLink]({
            url: procB.origin,
            pairingCode: codeB,
            access: "auto",
          });
          assert.equal(String(linkHB.environmentId), envB);
          const linkAH = yield* clientA[WS_METHODS.peerLinksLink]({
            url: procH.origin,
            pairingCode: codeHForA,
            access: "auto",
          });
          assert.equal(String(linkAH.environmentId), envH);
          const linkBH = yield* clientB[WS_METHODS.peerLinksLink]({
            url: procH.origin,
            pairingCode: codeHForB,
            access: "auto",
          });
          assert.equal(String(linkBH.environmentId), envH);
          const linksH = yield* clientH[WS_METHODS.peerLinksList]({});
          assert.deepEqual(
            linksH.links.map((link) => String(link.environmentId)).toSorted(),
            [envA, envB].toSorted(),
          );
          yield* note(`linked H<->A and H<->B with authenticated peer-link sessions`);

          const created = yield* clientH[WS_METHODS.botCreate]({
            name: "Takeover Bot",
            timeZone: "UTC",
          });
          const botId = created.bot.botId;
          const homeChatId = created.homeChat.chatId;
          assert.equal(created.bot.status, "active");
          assert.equal(created.homeChat.kind, "home");
          assert.equal(created.homeChat.status, "open");
          const soulWrite = yield* clientH[WS_METHODS.botHomeFileWrite]({
            botId,
            path: "SOUL.md",
            content: SOUL_CONTENT,
            clientRequestId: "takeover-soul",
          });
          assert.equal(soulWrite.path, "SOUL.md");
          assert.equal(soulWrite.content, SOUL_CONTENT);
          assert.isAbove(soulWrite.revision, 0);
          const memoryWrite = yield* clientH[WS_METHODS.botHomeFileWrite]({
            botId,
            path: "MEMORY.md",
            content: MEMORY_CONTENT,
            clientRequestId: "takeover-memory",
          });
          assert.equal(memoryWrite.path, "MEMORY.md");
          assert.equal(memoryWrite.content, MEMORY_CONTENT);
          assert.isAbove(memoryWrite.revision, 0);
          const automation = yield* clientH[WS_METHODS.botAutomationsUpsert]({
            botId,
            title: "Daily review",
            prompt: "Review the day.",
            schedule: "0 9 * * *",
            timeZone: "UTC",
          });
          assert.equal(automation.automation.schedule, "0 9 * * *");
          const wait = yield* clientH[WS_METHODS.botWaitUpsert]({
            botId,
            waitId: WAIT_ID,
            chatId: homeChatId,
            kind: "event",
            reason: WAIT_REASON,
          });
          assert.equal(wait.wait.status, "active");
          const hAutomations = queryRows<{
            readonly schedule: string | null;
            readonly time_zone: string;
          }>(botsDbPath(dirH), "SELECT schedule, time_zone FROM automations WHERE bot_id = ?", [
            botId,
          ]);
          assert.equal(hAutomations.length, 1);
          assert.equal(hAutomations[0]?.schedule, "0 9 * * *");
          assert.equal(hAutomations[0]?.time_zone, "UTC");
          const hWait = queryRows<WaitRow>(
            botsDbPath(dirH),
            "SELECT status, reason FROM waits WHERE bot_id = ? AND wait_id = ?",
            [botId, WAIT_ID],
          )[0];
          assert.equal(hWait?.status, "active");
          assert.equal(hWait?.reason, WAIT_REASON);
          const hSoul = yield* clientH[WS_METHODS.botHomeFileRead]({ botId, path: "SOUL.md" });
          const hMemory = yield* clientH[WS_METHODS.botHomeFileRead]({ botId, path: "MEMORY.md" });
          assert.equal(hSoul.content, SOUL_CONTENT);
          assert.equal(hMemory.content, MEMORY_CONTENT);
          yield* note(
            `created bot=${botId} homeChat=${homeChatId} on H with one cron row and an open wait`,
          );
          const proactiveBefore = yield* clientH[WS_METHODS.botProactiveSave]({
            botId,
            lookAround: {
              enabled: true,
              schedule: "0 9 * * *",
              focus: "before the switch",
            },
            tidyUp: { enabled: false, schedule: "0 3 * * *" },
          });
          assert.equal(proactiveBefore.lookAround.focus, "before the switch");
          insertArchivedAutomation(dirH, botId, `${botId}-archived-on-h`);
          insertStaleHomeRows(dirA, botId);
          const hSchedulesBeforeSwitch = scheduleSnapshots(dirH, botId);
          assert.equal(hSchedulesBeforeSwitch.automations.length, 2);
          assert.equal(hSchedulesBeforeSwitch.proactive.length, 1);

          const moveHA = yield* clientH[WS_METHODS.botSwitchMove]({
            botId,
            targetEnvironmentId: EnvironmentId.make(envA),
            expectedEpoch: 1,
            clientRequestId: "takeover-move-h-to-a",
          });
          assert.isFalse(moveHA.replayed);
          assert.equal(moveHA.fromMachineId, envH);
          assert.equal(moveHA.toMachineId, envA);
          assert.equal(moveHA.expectedEpoch, 1);
          assert.equal(moveHA.newEpoch, 2);
          assert.isTrue(moveHA.revokedSource);
          assert.equal(moveHA.state.activeMachineId, envA);
          assert.equal(moveHA.state.activeEpoch, 2);
          assert.equal(moveHA.state.status, "active");
          assert.isNull(moveHA.state.pendingSwitchId);

          const stateA = queryRows<CoordinatorRow>(
            botsDbPath(dirA),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [botId],
          )[0];
          assert.ok(stateA, "A has no coordinator state after move H->A");
          assert.equal(stateA.active_machine_id, envA);
          assert.equal(Number(stateA.active_epoch), 2);
          assert.equal(stateA.status, "active");
          assert.isNull(stateA.pending_switch_id);
          const automationsA = queryRows<CountRow>(
            botsDbPath(dirA),
            "SELECT COUNT(*) AS count FROM automations",
          )[0]?.count;
          assert.equal(Number(automationsA), 0);
          const waitsA = queryRows<WaitRow>(
            botsDbPath(dirA),
            "SELECT status, reason FROM waits WHERE bot_id = ? AND wait_id = ?",
            [botId, WAIT_ID],
          )[0];
          assert.equal(waitsA?.status, "active");
          assert.equal(waitsA?.reason, WAIT_REASON);
          const filesA = queryRows<HomeFileRow>(
            botsDbPath(dirA),
            "SELECT path, content FROM bot_home_files WHERE bot_id = ? ORDER BY path",
            [botId],
          );
          assert.deepEqual(
            filesA.map((file) => [file.path, file.content]),
            [
              ["MEMORY.md", MEMORY_CONTENT],
              ["SOUL.md", SOUL_CONTENT],
            ],
            "stale Home rows on A were pruned and manifest rows transferred",
          );
          const soulRevisionA = queryRows<{ readonly revision: number }>(
            botsDbPath(dirA),
            "SELECT revision FROM bot_home_files WHERE bot_id = ? AND path = 'SOUL.md'",
            [botId],
          )[0]?.revision;
          assert.isAtLeast(Number(soulRevisionA), 8, "A's Home revision never goes backwards");
          assert.deepEqual(
            scheduleSnapshots(dirH, botId),
            hSchedulesBeforeSwitch,
            "a successful switch leaves H's schedules byte-for-byte unchanged",
          );
          yield* note(
            `move H->A epoch 1->2 active on A with 0 automations, transferred wait and pruned stale home files`,
          );

          const proactive1 = yield* clientH[WS_METHODS.botProactiveSave]({
            botId,
            lookAround: {
              enabled: true,
              schedule: "0 9 * * *",
              focus: "first takeover pass",
            },
            tidyUp: { enabled: false, schedule: "0 3 * * *" },
          });
          assert.equal(proactive1.lookAround.focus, "first takeover pass");
          const run1 = yield* clientH[WS_METHODS.botProactiveRunNow]({
            botId,
            kind: "look_around",
          });
          assert.equal(run1.run.trigger, "look-around");
          assert.equal(run1.run.status, "dispatched");
          assert.isTrue(run1.run.modelWoken);
          assert.isTrue(run1.run.wakeBot);
          assert.equal(run1.run.epoch, 2);
          const runId1 = run1.run.runId;

          const lookChatId = `proactive:look-around:${botId}`;
          const mirrorA = queryRows<MirrorRow>(
            botsDbPath(dirH),
            "SELECT role, text, environment_id, thread_id, command_id FROM bot_chat_history_segments WHERE chat_id = ? AND environment_id = ? ORDER BY origin_seq",
            [lookChatId, envA],
          );
          assert.equal(mirrorA.length, 2);
          const homeMirror = queryRows<MirrorRow>(
            botsDbPath(dirH),
            "SELECT role, text, environment_id, thread_id, command_id FROM bot_chat_history_segments WHERE chat_id = ?",
            [homeChatId],
          );
          assert.lengthOf(homeMirror, 0, "a forwarded look-around never pollutes Home's history");
          const aUser = mirrorA.find((row) => row.role === "user");
          const aAssistant = mirrorA.find((row) => row.role === "assistant");
          assert.ok(aUser, "H mirror is missing Turn 1 user event from A");
          assert.ok(aAssistant, "H mirror is missing Turn 1 assistant event from A");
          assert.include(aUser.text, "first takeover pass");
          assert.include(aAssistant.text, "clamp");
          assert.equal(aUser.command_id, `bot-look-around:${runId1}`);
          assert.equal(aAssistant.command_id, `bot-look-around:${runId1}`);
          const bindingA = queryRows<BindingRow>(
            botsDbPath(dirA),
            "SELECT thread_id, status, environment_id, is_current FROM chat_bindings WHERE chat_id = ? AND bot_id = ?",
            [lookChatId, botId],
          ).find((row) => row.status === "ready" && row.is_current === 1);
          assert.ok(bindingA, "A has no ready look-around chat binding");
          assert.equal(bindingA.thread_id, aUser.thread_id);
          assert.equal(aUser.thread_id, aAssistant.thread_id);
          yield* note(
            `Turn 1 via H ran native devReplay on A pid=${procA.pid} thread=${aUser.thread_id} run=${runId1}; H mirror ingested ${mirrorA.length} events`,
          );

          // A second bot exercises source demotion on a non-H machine and the restarted-source fence.
          const bot2Created = yield* clientH[WS_METHODS.botCreate]({
            name: "Fence Bot",
            timeZone: "UTC",
          });
          const bot2Id = bot2Created.bot.botId;
          const moveBot2HA = yield* clientH[WS_METHODS.botSwitchMove]({
            botId: bot2Id,
            targetEnvironmentId: EnvironmentId.make(envA),
            expectedEpoch: 1,
            clientRequestId: "takeover-move-bot2-h-to-a",
          });
          assert.equal(moveBot2HA.newEpoch, 2);
          assert.equal(moveBot2HA.state.activeMachineId, envA);
          insertNonHScheduleRows(dirA, bot2Id);
          const bot2SourceSchedulesBefore = scheduleSnapshots(dirA, bot2Id);
          // A conflicting home authority on B makes the prepare fail before any target mutation.
          mutateDb(botsDbPath(dirB), (db) => {
            db.prepare(
              "INSERT INTO bot_coordinator_state (" +
                "bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at, " +
                "active_switch_id, home_machine_id" +
                ") VALUES (?, 'machine-OTHER', 1, 'recovering', NULL, ?, 'switch-conflict', 'machine-OTHER-HOME')",
            ).run(bot2Id, "2025-01-01T00:00:00.000Z");
          });
          const failedMove = yield* clientH[WS_METHODS.botSwitchMove]({
            botId: bot2Id,
            targetEnvironmentId: EnvironmentId.make(envB),
            expectedEpoch: 2,
            clientRequestId: "takeover-move-bot2-failed",
          }).pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(failedMove), "home-authority mismatch must fail the move");
          const failedBot2State = queryRows<CoordinatorRow>(
            botsDbPath(dirH),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [bot2Id],
          )[0];
          assert.equal(failedBot2State?.active_machine_id, envA);
          assert.equal(Number(failedBot2State?.active_epoch), 2);
          assert.equal(failedBot2State?.status, "active");
          assert.isNull(failedBot2State?.pending_switch_id);
          assert.deepEqual(
            scheduleSnapshots(dirA, bot2Id),
            bot2SourceSchedulesBefore,
            "a compensated switch restores the non-H source rows exactly",
          );
          const conflictingB = queryRows<CoordinatorRow>(
            botsDbPath(dirB),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [bot2Id],
          )[0];
          assert.equal(conflictingB?.active_machine_id, "machine-OTHER");
          assert.equal(conflictingB?.status, "recovering");
          mutateDb(botsDbPath(dirB), (db) => {
            db.prepare("DELETE FROM bot_coordinator_state WHERE bot_id = ?").run(bot2Id);
          });

          // Non-H source rows for bot1 must be demoted on success, leaving archived rows untouched.
          insertNonHScheduleRows(dirA, botId);
          const bot1SourceSchedulesBefore = scheduleSnapshots(dirA, botId);
          const bot1HSchedulesBefore = scheduleSnapshots(dirH, botId);

          const moveAB = yield* clientH[WS_METHODS.botSwitchMove]({
            botId,
            targetEnvironmentId: EnvironmentId.make(envB),
            expectedEpoch: 2,
            clientRequestId: "takeover-move-a-to-b",
          });
          assert.isFalse(moveAB.replayed);
          assert.equal(moveAB.fromMachineId, envA);
          assert.equal(moveAB.toMachineId, envB);
          assert.equal(moveAB.expectedEpoch, 2);
          assert.equal(moveAB.newEpoch, 3);
          assert.isTrue(moveAB.revokedSource);
          assert.equal(moveAB.state.activeMachineId, envB);
          assert.equal(moveAB.state.activeEpoch, 3);
          assert.equal(moveAB.state.status, "active");
          assert.isNull(moveAB.state.pendingSwitchId);
          assert.isTrue(
            moveAB.materializedDir.startsWith(
              `${NodePath.join(dirB, "bots", "userdata", "snapshots")}${NodePath.sep}${botId}${NodePath.sep}`,
            ),
            `materializedDir was ${moveAB.materializedDir}`,
          );

          const stateB = queryRows<CoordinatorRow>(
            botsDbPath(dirB),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [botId],
          )[0];
          assert.ok(stateB, "B has no coordinator state after move A->B");
          assert.equal(stateB.active_machine_id, envB);
          assert.equal(Number(stateB.active_epoch), 3);
          assert.equal(stateB.status, "active");
          assert.isNull(stateB.pending_switch_id);
          const filesB = queryRows<HomeFileRow>(
            botsDbPath(dirB),
            "SELECT path, content FROM bot_home_files WHERE bot_id = ? ORDER BY path",
            [botId],
          );
          assert.deepEqual(
            filesB.map((file) => [file.path, file.content]),
            [
              ["MEMORY.md", MEMORY_CONTENT],
              ["SOUL.md", SOUL_CONTENT],
            ],
          );
          assert.equal(
            NodeFS.readFileSync(NodePath.join(moveAB.materializedDir, "MEMORY.md"), "utf8"),
            MEMORY_CONTENT,
          );
          assert.equal(
            NodeFS.readFileSync(NodePath.join(moveAB.materializedDir, "SOUL.md"), "utf8"),
            SOUL_CONTENT,
          );
          const waitsB = queryRows<WaitRow>(
            botsDbPath(dirB),
            "SELECT status, reason FROM waits WHERE bot_id = ? AND wait_id = ?",
            [botId, WAIT_ID],
          )[0];
          assert.equal(waitsB?.status, "active");
          assert.equal(waitsB?.reason, WAIT_REASON);
          const chatB = queryRows<ChatRow>(
            botsDbPath(dirB),
            "SELECT kind, status FROM chats WHERE chat_id = ? AND bot_id = ?",
            [homeChatId, botId],
          )[0];
          assert.equal(chatB?.kind, "home");
          assert.equal(chatB?.status, "open");
          const bindingB = queryRows<BindingRow>(
            botsDbPath(dirB),
            "SELECT thread_id, status, environment_id, is_current FROM chat_bindings WHERE chat_id = ? AND bot_id = ?",
            [homeChatId, botId],
          ).find((row) => row.status === "ready" && row.is_current === 1);
          assert.ok(bindingB, "B has no ready Home chat binding");
          assert.isAbove(bindingB.thread_id.length, 0);
          assert.equal(bindingB.environment_id, envB);
          const automationsB = queryRows<CountRow>(
            botsDbPath(dirB),
            "SELECT COUNT(*) AS count FROM automations",
          )[0]?.count;
          assert.equal(Number(automationsB), 0);
          const revokedA = queryRows<CoordinatorRow>(
            botsDbPath(dirA),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [botId],
          )[0];
          assert.equal(revokedA?.active_machine_id, "revoked-superseded");
          assert.equal(revokedA?.status, "recovering");
          assert.equal(Number(revokedA?.active_epoch), 3);
          const stateHAfter = queryRows<CoordinatorRow>(
            botsDbPath(dirH),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [botId],
          )[0];
          assert.equal(stateHAfter?.active_machine_id, envB);
          assert.equal(Number(stateHAfter?.active_epoch), 3);
          assert.equal(stateHAfter?.status, "active");
          assert.deepEqual(
            scheduleSnapshots(dirH, botId),
            bot1HSchedulesBefore,
            "switching the source bot on A never touches H's schedules",
          );
          const bot1SourceAfter = scheduleSnapshots(dirA, botId);
          const activeAfter = bot1SourceAfter.automations.find(
            (row) => row.automation_id === `${botId}-active`,
          );
          const archivedAfter = bot1SourceAfter.automations.find(
            (row) => row.automation_id === `${botId}-archived`,
          );
          assert.equal(Number(activeAfter?.enabled), 0);
          assert.equal(activeAfter?.status, "paused");
          assert.notEqual(
            activeAfter?.updated_at,
            bot1SourceSchedulesBefore.automations.find(
              (row) => row.automation_id === `${botId}-active`,
            )?.updated_at,
          );
          assert.deepEqual(
            archivedAfter,
            bot1SourceSchedulesBefore.automations.find(
              (row) => row.automation_id === `${botId}-archived`,
            ),
            "a non-H machine's archived schedule row stays untouched",
          );
          const proactiveOnA = JSON.parse(
            bot1SourceAfter.proactive[0]?.look_around_json ?? "{}",
          ) as { readonly on?: boolean };
          assert.isFalse(proactiveOnA.on, "a non-H machine's proactive look-around is paused");
          assert.equal(
            bot1SourceAfter.proactive[0]?.tidy_up_json,
            bot1SourceSchedulesBefore.proactive[0]?.tidy_up_json,
          );
          yield* note(
            `move A->B epoch 2->3 active on B pid=${procB.pid} thread=${bindingB.thread_id} with files, wait, ready binding and 0 automations; A revoked`,
          );

          assert.isTrue(procA.child.kill("SIGKILL"));
          const exitA = yield* tryPromise(() => procA.exited);
          assert.equal(exitA.signal, "SIGKILL");
          yield* note(
            `SIGKILL A pid=${procA.pid} port=${portA} exit signal=${String(exitA.signal)}`,
          );

          const moveBot2AB = yield* clientH[WS_METHODS.botSwitchMove]({
            botId: bot2Id,
            targetEnvironmentId: EnvironmentId.make(envB),
            expectedEpoch: 2,
            sourceOffline: true,
            clientRequestId: "takeover-move-bot2-a-to-b-offline",
          });
          assert.equal(moveBot2AB.fromMachineId, envA);
          assert.equal(moveBot2AB.toMachineId, envB);
          assert.equal(moveBot2AB.newEpoch, 3);
          assert.isFalse(moveBot2AB.revokedSource);
          const bot2StateB = queryRows<CoordinatorRow>(
            botsDbPath(dirB),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [bot2Id],
          )[0];
          assert.equal(bot2StateB?.active_machine_id, envB);
          assert.equal(Number(bot2StateB?.active_epoch), 3);
          assert.equal(bot2StateB?.status, "active");
          const staleBot2A = queryRows<CoordinatorRow>(
            botsDbPath(dirA),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [bot2Id],
          )[0];
          assert.equal(
            staleBot2A?.active_machine_id,
            envA,
            "A was offline for revoke, so its local row still looks active",
          );
          assert.equal(Number(staleBot2A?.active_epoch), 2);
          assert.equal(staleBot2A?.status, "active");

          const proactive2 = yield* clientH[WS_METHODS.botProactiveSave]({
            botId,
            lookAround: {
              enabled: true,
              schedule: "0 9 * * *",
              focus: "second takeover pass",
            },
            tidyUp: { enabled: false, schedule: "0 3 * * *" },
          });
          assert.equal(proactive2.lookAround.focus, "second takeover pass");
          const run2 = yield* clientH[WS_METHODS.botProactiveRunNow]({
            botId,
            kind: "look_around",
          });
          assert.equal(run2.run.trigger, "look-around");
          assert.equal(run2.run.status, "dispatched");
          assert.isTrue(run2.run.modelWoken);
          assert.equal(run2.run.epoch, 3);
          const runId2 = run2.run.runId;
          assert.notEqual(runId2, runId1);

          const allMirror = queryRows<MirrorRow>(
            botsDbPath(dirH),
            "SELECT role, text, environment_id, thread_id, command_id FROM bot_chat_history_segments WHERE chat_id = ?",
            [lookChatId],
          );
          const bindingLookB = queryRows<BindingRow>(
            botsDbPath(dirB),
            "SELECT thread_id, status, environment_id, is_current FROM chat_bindings WHERE chat_id = ? AND bot_id = ?",
            [lookChatId, botId],
          ).find((row) => row.status === "ready" && row.is_current === 1);
          assert.ok(bindingLookB, "B has no ready look-around chat binding");
          const mirrorFromA = allMirror.filter((row) => row.environment_id === envA);
          const mirrorFromB = allMirror.filter((row) => row.environment_id === envB);
          assert.equal(mirrorFromA.length, 2);
          assert.equal(mirrorFromB.length, 2);
          assert.ok(
            mirrorFromA.some(
              (row) => row.role === "user" && row.text.includes("first takeover pass"),
            ),
          );
          assert.ok(
            mirrorFromA.some((row) => row.role === "assistant" && row.text.includes("clamp")),
          );
          assert.ok(
            mirrorFromB.some(
              (row) => row.role === "user" && row.text.includes("second takeover pass"),
            ),
          );
          assert.ok(
            mirrorFromB.some((row) => row.role === "assistant" && row.text.includes("clamp")),
          );
          assert.ok(mirrorFromA.every((row) => row.command_id === `bot-look-around:${runId1}`));
          assert.ok(mirrorFromB.every((row) => row.command_id === `bot-look-around:${runId2}`));
          assert.ok(mirrorFromB.every((row) => row.thread_id === bindingLookB.thread_id));
          assert.notEqual(mirrorFromA[0]?.thread_id, mirrorFromB[0]?.thread_id);
          yield* note(
            `Turn 2 via H ran native devReplay on B thread=${bindingB.thread_id} run=${runId2}; H mirror holds Turn 1 from A (${envA}) and Turn 2 from B (${envB})`,
          );

          const portA2 = yield* tryPromise(() => reservePort());
          const procA2 = yield* spawnTracked("A-restarted", dirA, portA2);
          assert.equal(readEnvironmentId(dirA), envA);
          yield* note(`restarted A pid=${procA2.pid} port=${portA2} against the same base dir`);
          const stateA2 = queryRows<CoordinatorRow>(
            botsDbPath(dirA),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [botId],
          )[0];
          assert.ok(stateA2, "restarted A lost its coordinator state");
          assert.equal(stateA2.active_machine_id, "revoked-superseded");
          assert.equal(stateA2.status, "recovering");
          assert.equal(Number(stateA2.active_epoch), 3);
          assert.isNull(stateA2.pending_switch_id);

          const tokenA2 = yield* tryPromise(() => issueSession(dirA));
          const clientA2 = yield* connectRpcClient(procA2.origin, tokenA2);
          const codeA2 = yield* tryPromise(() => mintPeerLinkCode(procA2.origin, tokenA2));
          const peerSessionA2 = yield* tryPromise(() => mintPeerLinkSession(procA2.origin, codeA2));

          const unauthenticated = yield* tryPromise(() =>
            postExecuteTurn(procA2.origin, undefined, {
              targetMachineId: envA,
              botId,
              expectedEpoch: 3,
              commandId: "takeover-unauthenticated",
              text: "no bearer must not run",
              timeoutMs: 5_000,
            }),
          );
          assert.equal(unauthenticated.status, 401);
          assert.equal(
            parseJson("unauthenticated execute-turn", unauthenticated.text)["error"],
            "unauthorized",
          );

          const oldEpoch = yield* tryPromise(() =>
            postExecuteTurn(procA2.origin, peerSessionA2, {
              targetMachineId: envA,
              botId,
              expectedEpoch: 2,
              commandId: "takeover-old-epoch",
              text: "old epoch must not run",
              timeoutMs: 5_000,
            }),
          );
          assert.equal(oldEpoch.status, 409);
          assert.equal(
            parseJson("old-epoch execute-turn", oldEpoch.text)["error"],
            "coordinator_not_active",
          );

          const newEpoch = yield* tryPromise(() =>
            postExecuteTurn(procA2.origin, peerSessionA2, {
              targetMachineId: envA,
              botId,
              expectedEpoch: 3,
              commandId: "takeover-new-epoch",
              text: "new epoch must not run",
              timeoutMs: 5_000,
            }),
          );
          assert.equal(newEpoch.status, 409);
          assert.equal(
            parseJson("new-epoch execute-turn", newEpoch.text)["error"],
            "coordinator_not_active",
          );

          const missingGrant = yield* tryPromise(() =>
            jsonRequest(`${procA2.origin}/bot-switch/execute-turn`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${peerSessionA2.token}`,
              },
              body: JSON.stringify({
                targetMachineId: envA,
                botId,
                expectedEpoch: 3,
                commandId: "takeover-missing-grant",
                text: "no grant must not run",
                timeoutMs: 5_000,
              }),
            }),
          );
          assert.equal(missingGrant.status, 400);
          assert.equal(
            parseJson("missing-request execute-turn", missingGrant.text)["error"],
            "invalid_request",
          );
          const invalidGrant = yield* tryPromise(() =>
            jsonRequest(`${procA2.origin}/bot-switch/execute-turn`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${peerSessionA2.token}`,
              },
              body: JSON.stringify({
                targetMachineId: envA,
                botId,
                expectedEpoch: 3,
                commandId: "takeover-invalid-grant",
                text: "invalid grant must not run",
                grant: "not-a-valid-grant",
                timeoutMs: 5_000,
              }),
            }),
          );
          assert.equal(invalidGrant.status, 409);
          assert.equal(
            parseJson("legacy-grant execute-turn", invalidGrant.text)["error"],
            "protocol_version_mismatch",
          );
          assert.match(
            String(parseJson("legacy-grant execute-turn", invalidGrant.text)["message"]),
            /Update both machines/,
          );

          const staleBot2StateA2 = queryRows<CoordinatorRow>(
            botsDbPath(dirA),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [bot2Id],
          )[0];
          assert.equal(staleBot2StateA2?.active_machine_id, envA);
          assert.equal(Number(staleBot2StateA2?.active_epoch), 2);
          assert.equal(staleBot2StateA2?.status, "active");
          const selfFenceRun = yield* clientA2[WS_METHODS.botProactiveRunNow]({
            botId: bot2Id,
            kind: "look_around",
          });
          assert.equal(
            selfFenceRun.run.status,
            "dispatch_failed",
            "restarted A's stale active row must fail closed on H confirmation",
          );
          assert.deepEqual(
            queryRows<CoordinatorRow>(
              botsDbPath(dirA),
              "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
              [bot2Id],
            )[0],
            staleBot2StateA2,
          );

          const stateA2After = queryRows<CoordinatorRow>(
            botsDbPath(dirA),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [botId],
          )[0];
          assert.deepEqual(stateA2After, stateA2);
          yield* note(
            `restarted A pid=${procA2.pid} kept bot1 revoked and fenced bot2's stale active row; expectedEpoch 2 and expectedEpoch 3 both answered HTTP 409`,
          );

          const [coldPairingCode, otherPairingCode] = yield* tryPromise(() =>
            Promise.all([
              mintPeerLinkCode(procB.origin, tokenB),
              mintPeerLinkCode(procB.origin, tokenB),
            ]),
          );
          const coldHome = yield* tryPromise(() =>
            mintPeerLinkSession(procB.origin, coldPairingCode, "cold-home-peer"),
          );
          const otherHome = yield* tryPromise(() =>
            mintPeerLinkSession(procB.origin, otherPairingCode, "other-home-peer"),
          );

          // Paused state survives activation and still refuses turns.
          const bot3Created = yield* clientH[WS_METHODS.botCreate]({
            name: "Paused Bot",
            timeZone: "UTC",
          });
          const bot3Id = bot3Created.bot.botId;
          yield* clientH[WS_METHODS.botUpdate]({ botId: bot3Id, status: "paused" });
          const pausedSource = queryRows<{
            readonly status: string;
            readonly paused_at: string | null;
          }>(botsDbPath(dirH), "SELECT status, paused_at FROM bots WHERE bot_id = ?", [bot3Id])[0];
          assert.equal(pausedSource?.status, "paused");
          assert.ok(pausedSource?.paused_at, "pausing on H recorded a timestamp");
          const moveBot3HB = yield* clientH[WS_METHODS.botSwitchMove]({
            botId: bot3Id,
            targetEnvironmentId: EnvironmentId.make(envB),
            expectedEpoch: 1,
            clientRequestId: "takeover-move-paused-bot3",
          });
          assert.equal(moveBot3HB.newEpoch, 2);
          const pausedTarget = queryRows<{
            readonly status: string;
            readonly paused_at: string | null;
          }>(botsDbPath(dirB), "SELECT status, paused_at FROM bots WHERE bot_id = ?", [bot3Id])[0];
          assert.deepEqual(pausedTarget, pausedSource, "paused status and paused_at survive");
          const pausedTurnCommand = "takeover-paused-turn";
          const pausedTurnText = "paused bot must not execute";
          const pausedTurnRefused = yield* tryPromise(() =>
            jsonRequest(`${procB.origin}/bot-switch/execute-turn`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${coldHome.token}`,
              },
              body: JSON.stringify({
                targetMachineId: envB,
                botId: bot3Id,
                expectedEpoch: 2,
                commandId: pausedTurnCommand,
                text: pausedTurnText,
                timeoutMs: 5_000,
                request: makePeerRequest(coldHome, {
                  purpose: "execute-turn",
                  targetMachineId: envB,
                  botId: bot3Id,
                  epoch: 2,
                  switchId: moveBot3HB.switchId,
                  commandId: pausedTurnCommand,
                  textSha256: sha256HexText(pausedTurnText),
                }),
              }),
            }),
          );
          assert.equal(pausedTurnRefused.status, 409);
          assert.equal(
            parseJson("paused execute-turn", pausedTurnRefused.text)["error"],
            "bot_not_active",
          );

          // Cold target: prepare, lease expiry, renew, commit, replay and digest refusal.
          const coldBotId = "cold-replay-bot";
          const coldSwitchId = "cold-switch-1";
          const coldBundle = buildColdTransferBundle(coldBotId, [
            { path: "SOUL.md", content: "# Cold soul\n" },
          ]);
          const coldBundleOther = buildColdTransferBundle(coldBotId, [
            { path: "SOUL.md", content: "# Different cold soul\n" },
          ]);
          const coldPrepareBody = (bundle: ReturnType<typeof buildColdTransferBundle>) => ({
            targetMachineId: envB,
            botId: coldBotId,
            switchId: coldSwitchId,
            expectedNewEpoch: 2,
            manifest: bundle.manifest,
            blobs: bundle.blobs,
            botProfile: { name: "Cold Replay Bot", status: "active" },
            homeChatId: `home:${coldBotId}`,
            request: makePeerRequest(coldHome, {
              purpose: "transfer-snapshot",
              targetMachineId: envB,
              botId: coldBotId,
              epoch: 2,
              switchId: coldSwitchId,
            }),
          });
          const coldPreparedResponse = yield* tryPromise(() =>
            postPeerRoute(
              procB.origin,
              coldHome,
              "/bot-switch/transfer-snapshot",
              coldPrepareBody(coldBundle),
            ),
          );
          assert.equal(coldPreparedResponse.status, 200, coldPreparedResponse.text.slice(0, 400));
          const coldPrepared = parseJson("cold prepare", coldPreparedResponse.text);
          assert.equal(coldPrepared["prepared"], true);
          assert.equal(coldPrepared["snapshotDigest"], coldBundle.manifest.manifestDigest);
          const coldPreparedReplay = yield* tryPromise(() =>
            postPeerRoute(
              procB.origin,
              coldHome,
              "/bot-switch/transfer-snapshot",
              coldPrepareBody(coldBundle),
            ),
          );
          assert.equal(coldPreparedReplay.status, 200);
          assert.deepEqual(
            parseJson("cold prepare replay", coldPreparedReplay.text),
            coldPrepared,
            "replaying the same (switchId, digest) returns the original prepare result",
          );
          const coldDifferentDigest = yield* tryPromise(() =>
            postPeerRoute(
              procB.origin,
              coldHome,
              "/bot-switch/transfer-snapshot",
              coldPrepareBody(coldBundleOther),
            ),
          );
          assert.equal(coldDifferentDigest.status, 409);
          assert.equal(
            parseJson("cold different digest", coldDifferentDigest.text)["error"],
            "snapshot_digest_mismatch",
          );

          mutateDb(botsDbPath(dirB), (db) => {
            db.prepare(
              "UPDATE bot_switch_prepares SET lease_expires_at = 0 WHERE switch_id = ?",
            ).run(coldSwitchId);
          });
          const coldCommitBody = {
            targetMachineId: envB,
            botId: coldBotId,
            switchId: coldSwitchId,
            expectedEpoch: 2,
            snapshotDigest: coldBundle.manifest.manifestDigest,
          };
          const coldExpired = yield* tryPromise(() =>
            postPeerRoute(procB.origin, coldHome, "/bot-switch/commit-activation", coldCommitBody),
          );
          assert.equal(coldExpired.status, 409);
          assert.equal(parseJson("cold expired", coldExpired.text)["error"], "lease_expired");
          assert.lengthOf(
            queryRows<CoordinatorRow>(
              botsDbPath(dirB),
              "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
              [coldBotId],
            ),
            0,
          );
          const coldRenew = yield* tryPromise(() =>
            postPeerRoute(procB.origin, coldHome, "/bot-switch/renew-lease", {
              targetMachineId: envB,
              botId: coldBotId,
              switchId: coldSwitchId,
              expectedNewEpoch: 2,
              snapshotDigest: coldBundle.manifest.manifestDigest,
            }),
          );
          assert.equal(coldRenew.status, 200, coldRenew.text.slice(0, 400));
          assert.isTrue(parseJson("cold renew", coldRenew.text)["renewed"]);
          const coldCommittedResponse = yield* tryPromise(() =>
            postPeerRoute(procB.origin, coldHome, "/bot-switch/commit-activation", coldCommitBody),
          );
          assert.equal(coldCommittedResponse.status, 200, coldCommittedResponse.text.slice(0, 400));
          const coldCommitted = parseJson("cold commit", coldCommittedResponse.text);
          assert.equal(coldCommitted["activated"], true);
          assert.equal(coldCommitted["ready"], true);
          assert.isAtLeast(Number(coldCommitted["activeSessionBindings"]), 1);
          const coldCommitReplay = yield* tryPromise(() =>
            postPeerRoute(procB.origin, coldHome, "/bot-switch/commit-activation", coldCommitBody),
          );
          assert.equal(coldCommitReplay.status, 200);
          assert.deepEqual(
            parseJson("cold commit replay", coldCommitReplay.text),
            coldCommitted,
            "replaying the same committed (switchId, digest) is a no-op with the same result",
          );
          const coldCommitOtherDigest = yield* tryPromise(() =>
            postPeerRoute(procB.origin, coldHome, "/bot-switch/commit-activation", {
              ...coldCommitBody,
              snapshotDigest: coldBundleOther.manifest.manifestDigest,
            }),
          );
          assert.equal(coldCommitOtherDigest.status, 409);
          assert.equal(
            parseJson("cold commit other digest", coldCommitOtherDigest.text)["error"],
            "snapshot_digest_mismatch",
          );
          const coldState = queryRows<{
            readonly active_machine_id: string;
            readonly active_epoch: number;
            readonly home_machine_id: string | null;
          }>(
            botsDbPath(dirB),
            "SELECT active_machine_id, active_epoch, home_machine_id FROM bot_coordinator_state WHERE bot_id = ?",
            [coldBotId],
          )[0];
          assert.equal(coldState?.active_machine_id, envB);
          assert.equal(Number(coldState?.active_epoch), 2);
          assert.equal(coldState?.home_machine_id, "cold-home-peer");
          const coldForeignCommit = yield* tryPromise(() =>
            postPeerRoute(procB.origin, otherHome, "/bot-switch/commit-activation", {
              targetMachineId: envB,
              botId: coldBotId,
              switchId: "foreign-switch",
              expectedEpoch: 3,
              snapshotDigest: coldBundle.manifest.manifestDigest,
            }),
          );
          assert.equal(coldForeignCommit.status, 403, "a mismatched home authority is refused");
          assert.equal(
            parseJson("cold foreign home", coldForeignCommit.text)["error"],
            "home_authority_mismatch",
          );
          assert.deepEqual(
            queryRows<{
              readonly active_machine_id: string;
              readonly active_epoch: number;
              readonly home_machine_id: string | null;
            }>(
              botsDbPath(dirB),
              "SELECT active_machine_id, active_epoch, home_machine_id FROM bot_coordinator_state WHERE bot_id = ?",
              [coldBotId],
            )[0],
            coldState,
            "the refused request leaves the recorded home authority unchanged",
          );

          // A bots-DB-disabled target answers a stable 503 bots_disabled, never 200.
          const dirDisabled = NodePath.join(root, "Disabled");
          prepareBaseDir(dirDisabled);
          const portDisabled = yield* tryPromise(() => reservePort());
          const procDisabled = yield* spawnTracked("Disabled", dirDisabled, portDisabled, {
            CHAOS_BOTS_DISABLED: "1",
          });
          const envDisabled = readEnvironmentId(dirDisabled);
          const tokenDisabled = yield* tryPromise(() => issueSession(dirDisabled));
          const codeDisabled = yield* tryPromise(() =>
            mintPeerLinkCode(procDisabled.origin, tokenDisabled),
          );
          const disabledPeer = yield* tryPromise(() =>
            mintPeerLinkSession(procDisabled.origin, codeDisabled, "disabled-peer"),
          );
          const disabledBundle = buildColdTransferBundle("disabled-bot", [
            { path: "SOUL.md", content: "# Disabled\n" },
          ]);
          const disabledPrepare = yield* tryPromise(() =>
            postPeerRoute(procDisabled.origin, disabledPeer, "/bot-switch/transfer-snapshot", {
              targetMachineId: envDisabled,
              botId: "disabled-bot",
              switchId: "disabled-switch",
              expectedNewEpoch: 2,
              manifest: disabledBundle.manifest,
              blobs: disabledBundle.blobs,
              request: makePeerRequest(disabledPeer, {
                purpose: "transfer-snapshot",
                targetMachineId: envDisabled,
                botId: "disabled-bot",
                epoch: 2,
                switchId: "disabled-switch",
              }),
            }),
          );
          assert.equal(disabledPrepare.status, 503);
          assert.equal(
            parseJson("disabled prepare", disabledPrepare.text)["error"],
            "bots_disabled",
          );
          const disabledCommit = yield* tryPromise(() =>
            postPeerRoute(procDisabled.origin, disabledPeer, "/bot-switch/commit-activation", {
              targetMachineId: envDisabled,
              botId: "disabled-bot",
              switchId: "disabled-switch",
              expectedEpoch: 2,
              snapshotDigest: disabledBundle.manifest.manifestDigest,
            }),
          );
          assert.equal(disabledCommit.status, 503);
          assert.equal(parseJson("disabled commit", disabledCommit.text)["error"], "bots_disabled");

          // Commit failure (readiness cannot be proven) compensates the target and leaves H rows alone.
          const botFailCreated = yield* clientH[WS_METHODS.botCreate]({
            name: "Compensated Bot",
            timeZone: "UTC",
          });
          const botFailId = botFailCreated.bot.botId;
          yield* clientH[WS_METHODS.botAutomationsUpsert]({
            botId: botFailId,
            title: "Compensated schedule",
            prompt: "Keep this schedule intact.",
            schedule: "0 8 * * *",
            timeZone: "UTC",
          });
          insertArchivedAutomation(dirH, botFailId, `${botFailId}-archived-on-h`);
          yield* clientH[WS_METHODS.botProactiveSave]({
            botId: botFailId,
            lookAround: {
              enabled: true,
              schedule: "0 8 * * *",
              focus: "compensation check",
            },
            tidyUp: { enabled: false, schedule: "0 3 * * *" },
          });
          const failedHSchedulesBefore = scheduleSnapshots(dirH, botFailId);
          mutateDb(botsDbPath(dirB), (db) => {
            db.exec("DROP TABLE bot_session_bindings");
          });
          const failedCommitMove = yield* clientH[WS_METHODS.botSwitchMove]({
            botId: botFailId,
            targetEnvironmentId: EnvironmentId.make(envB),
            expectedEpoch: 1,
            clientRequestId: "takeover-move-compensated-commit",
          }).pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(failedCommitMove), "commit without readiness must fail");
          const compensatedHState = queryRows<CoordinatorRow>(
            botsDbPath(dirH),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [botFailId],
          )[0];
          assert.equal(compensatedHState?.active_machine_id, envH);
          assert.equal(Number(compensatedHState?.active_epoch), 1);
          assert.equal(compensatedHState?.status, "active");
          assert.isNull(compensatedHState?.pending_switch_id);
          assert.lengthOf(
            queryRows<CoordinatorRow>(
              botsDbPath(dirB),
              "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
              [botFailId],
            ),
            0,
            "a failed commit leaves no active coordinator row on the target",
          );
          const compensatedSwitchRow = queryRows<{
            readonly status: string;
            readonly new_epoch: number | null;
          }>(
            botsDbPath(dirH),
            "SELECT status, new_epoch FROM bot_switch_log WHERE bot_id = ? ORDER BY created_at DESC LIMIT 1",
            [botFailId],
          )[0];
          assert.equal(compensatedSwitchRow?.status, "failed");
          assert.isNull(compensatedSwitchRow?.new_epoch);
          assert.deepEqual(
            scheduleSnapshots(dirH, botFailId),
            failedHSchedulesBefore,
            "a compensated switch leaves H's automations and proactive settings byte-for-byte unchanged",
          );
          yield* note(
            `verified paused preservation, cold-target replay/home-authority/lease renewal, disabled target 503, and commit-failure compensation`,
          );
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* Effect.forEach(
                spawned,
                (handle) => tryPromise(() => terminate(handle)).pipe(Effect.ignore),
                { concurrency: "unbounded", discard: true },
              );
              yield* Effect.sync(() => removeTree(root));
            }),
          ),
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
