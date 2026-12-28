// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-timers -- the full-loop proof spawns three real server OS processes, drives their loopback HTTP and MCP endpoints, and inspects their SQLite files.
import * as NodeBuffer from "node:buffer";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { BotWsRpcGroup, WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

const FullLoopRpcGroup = WsRpcGroup.merge(BotWsRpcGroup);

class FullLoopProofError extends Schema.TaggedError<FullLoopProofError>()("FullLoopProofError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

const BIN_PATH = NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url));
const REPO_ROOT = NodePath.resolve(NodePath.dirname(BIN_PATH), "../../..");
const READY_MARKER = "Chaos server is ready.";
const DEV_URL = "http://127.0.0.1:5733";
const MEMORY_PATH = "MEMORY.md";
const MEMORY_V1 = "# Memory\n- initial cross-machine fact\n";
const MEMORY_V2 = "# Memory\n- updated by the moved bot on B\n";
const MCP_PROBE_INSTANCE = "mcpProbe";
const MCP_PROBE_MODEL = "probe";

const isFullLoopProofError = Schema.is(FullLoopProofError);

const proofError = (detail: string, cause?: unknown): FullLoopProofError =>
  new FullLoopProofError({
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const tryPromise = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      isFullLoopProofError(cause)
        ? cause
        : proofError(cause instanceof Error ? cause.message : String(cause), cause),
  });

const MCP_PROBE_AGENT_SOURCE = `import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const capturePath = process.argv[2];
const envThreadId = process.env.T3CODE_THREAD_ID ?? "";
const envAuth = process.env.T3_ACP_MCP_AUTHORIZATION ?? "";
const envEndpoint = process.env.T3_ACP_MCP_ENDPOINT ?? "";
const writeRecord = (record) => {
  if (!capturePath) return;
  try {
    NodeFS.appendFileSync(
      capturePath,
      JSON.stringify({ ...record, pid: process.pid, at: new Date().toISOString() }) + "\\n",
      "utf8",
    );
  } catch {}
};
if (envThreadId.length > 0 && envAuth.length > 0) {
  writeRecord({ kind: "mcp", threadId: envThreadId, authorization: envAuth, endpoint: envEndpoint });
}
const sessions = new Map();
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const extractAuth = (mcpServers) => {
  if (!Array.isArray(mcpServers)) return null;
  for (const server of mcpServers) {
    const headers = server?.headers;
    if (Array.isArray(headers)) {
      const auth = headers.find((entry) => String(entry?.name ?? "").toLowerCase() === "authorization");
      if (typeof auth?.value === "string" && auth.value.length > 0) return auth.value;
    }
    const env = server?.env;
    if (Array.isArray(env)) {
      const auth = env.find((entry) => entry?.name === "T3_ACP_MCP_AUTHORIZATION");
      if (typeof auth?.value === "string" && auth.value.length > 0) return auth.value;
    }
  }
  return null;
};
const handleRequest = async (message) => {
  const params = message.params ?? {};
  switch (message.method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [],
        agentInfo: { name: "full-loop-mcp-probe", version: "1" },
      };
    case "session/new":
    case "session/load":
    case "session/resume": {
      const sessionId = message.method === "session/new" ? NodeCrypto.randomUUID() : String(params.sessionId);
      sessions.set(sessionId, { promptCount: 0 });
      const auth = extractAuth(params.mcpServers);
      if (auth && envThreadId.length > 0 && envAuth.length === 0) {
        writeRecord({ kind: "mcp", threadId: envThreadId, authorization: auth, endpoint: envEndpoint });
      }
      return {
        ...(message.method === "session/new" ? { sessionId } : {}),
        models: {
          currentModelId: "probe",
          availableModels: [{ modelId: "probe", name: "Probe" }],
        },
      };
    }
    case "session/set_model":
    case "session/set_mode":
    case "session/set_config_option":
      return {};
    case "session/prompt": {
      const sessionId = String(params.sessionId);
      const session = sessions.get(sessionId) ?? { promptCount: 0 };
      session.promptCount += 1;
      sessions.set(sessionId, session);
      const prompt = Array.isArray(params.prompt)
        ? params.prompt.map((block) => (typeof block?.text === "string" ? block.text : "")).join("\\n")
        : String(params.prompt ?? "");
      const threadId = envThreadId.length > 0 ? envThreadId : sessionId;
      writeRecord({
        kind: "prompt",
        threadId,
        sessionId,
        text: prompt,
        promptCount: session.promptCount,
      });
      if (prompt.includes("HOLD_FOR_MCP") && capturePath) {
        const releasePath = capturePath + ".release-" + threadId;
        const deadline = Date.now() + 60000;
        while (Date.now() < deadline && !NodeFS.existsSync(releasePath)) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      writeRecord({
        kind: "done",
        threadId,
        sessionId,
        text: prompt,
        promptCount: session.promptCount,
      });
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "probe reply" },
          },
        },
      });
      return { stopReason: "end_turn" };
    }
    case "session/close":
      sessions.delete(String(params.sessionId));
      return {};
    case "authenticate":
      return {};
    default:
      throw Object.assign(new Error("Method not found: " + message.method), { code: -32601 });
  }
};
const input = NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  if (line.trim().length === 0) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === undefined) return;
  if (message.id === undefined || message.id === null) return;
  const id = message.id;
  handleRequest(message).then(
    (result) => send({ id, result }),
    (error) => send({ id, error: { code: error?.code ?? -32603, message: error?.message ?? String(error) } }),
  );
});
`;

type ExecResult = { readonly status: number; readonly text: string };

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
  env["T3_DEV_REPLAY_MAX_DELAY_MS"] = "0";
  return env;
};

const prepareBaseDir = (baseDir: string, agentScriptPath: string, capturePath: string): void => {
  const userdata = NodePath.join(baseDir, "userdata");
  NodeFS.mkdirSync(userdata, { recursive: true });
  const settings = {
    defaultModelSelection: { instanceId: MCP_PROBE_INSTANCE, model: MCP_PROBE_MODEL },
    providerInstances: {
      [MCP_PROBE_INSTANCE]: {
        displayName: "MCP Probe",
        driver: "acpRegistry",
        enabled: true,
        config: {
          source: "local",
          commandPath: process.execPath,
          commandArgs: [agentScriptPath, capturePath],
        },
      },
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
      "bot-full-loop",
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
  const credential = parseJson("pairing-token", response.text)["credential"];
  if (typeof credential !== "string" || credential.length === 0) {
    throw proofError(`pairing-token returned no credential: ${response.text.slice(0, 400)}`);
  }
  return credential;
};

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

const stateDbPath = (baseDir: string): string =>
  NodePath.join(baseDir, "userdata", "statev2.sqlite");

const queryRows = <Row>(
  dbPath: string,
  statement: string,
  bindings: ReadonlyArray<string | number | null> = [],
): ReadonlyArray<Row> => {
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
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
    return yield* RpcClient.make(FullLoopRpcGroup).pipe(Effect.provideContext(protocol));
  });

const note = (message: string) => Effect.logInfo(`[full-loop] ${message}`);

interface CaptureMcpRecord {
  readonly kind: "mcp";
  readonly threadId: string;
  readonly authorization: string;
  readonly endpoint: string;
  readonly pid: number;
  readonly at: string;
}

interface CapturePromptRecord {
  readonly kind: "prompt";
  readonly threadId: string;
  readonly sessionId: string;
  readonly text: string;
  readonly promptCount: number;
  readonly pid: number;
  readonly at: string;
}

interface CaptureDoneRecord {
  readonly kind: "done";
  readonly threadId: string;
  readonly sessionId: string;
  readonly text: string;
  readonly promptCount: number;
  readonly pid: number;
  readonly at: string;
}

type CaptureRecord = CaptureMcpRecord | CapturePromptRecord | CaptureDoneRecord;

const captureRecords = (capturePath: string): ReadonlyArray<CaptureRecord> => {
  let raw: string;
  try {
    raw = NodeFS.readFileSync(capturePath, "utf8");
  } catch {
    return [];
  }
  const records: Array<CaptureRecord> = [];
  for (const line of raw.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = JSON.parse(line) as CaptureRecord;
      if (parsed.kind === "mcp" || parsed.kind === "prompt" || parsed.kind === "done") {
        records.push(parsed);
      }
    } catch {}
  }
  return records;
};

const releaseThread = (capturePath: string, threadId: string): void => {
  NodeFS.writeFileSync(`${capturePath}.release-${threadId}`, "release\n", "utf8");
};

const waitForDone = (capturePath: string, substring: string, threadId?: string) =>
  waitUntil(`provider done for ${JSON.stringify(substring)}`, () => {
    const match = captureRecords(capturePath)
      .filter(
        (record): record is CaptureDoneRecord =>
          record.kind === "done" &&
          record.text.includes(substring) &&
          (threadId === undefined || record.threadId === threadId),
      )
      .at(-1);
    return match ?? null;
  });

const waitUntil = <A>(
  label: string,
  check: () => A | null | undefined | false,
  timeoutMs = 45_000,
  intervalMs = 200,
) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    // oxlint-disable-next-line t3code/no-polling-loop-in-tests -- the milestone is written by a separate server process's background tick or provider agent, so the only cross-process witness is polling its SQLite file or capture file.
    while (true) {
      const value = check();
      if (value !== null && value !== undefined && value !== false) return value;
      const now = yield* Clock.currentTimeMillis;
      if (now - started >= timeoutMs) return yield* proofError(`timed out waiting for ${label}`);
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- bounded poll while three real server processes run their schedulers and peer HTTP calls.
      yield* Effect.sleep(`${intervalMs} millis`);
    }
  });

const waitForMcpToken = (capturePath: string, threadId: string) =>
  waitUntil(`MCP credential for thread ${threadId}`, () => {
    const match = captureRecords(capturePath)
      .filter(
        (record): record is CaptureMcpRecord =>
          record.kind === "mcp" &&
          record.threadId === threadId &&
          record.authorization.trim().length > 0,
      )
      .at(-1);
    return match ?? null;
  });

const waitForPrompt = (capturePath: string, substring: string, threadId?: string) =>
  waitUntil(`provider prompt containing ${JSON.stringify(substring)}`, () => {
    const match = captureRecords(capturePath)
      .filter(
        (record): record is CapturePromptRecord =>
          record.kind === "prompt" &&
          record.text.includes(substring) &&
          (threadId === undefined || record.threadId === threadId),
      )
      .at(-1);
    return match ?? null;
  });

const promptSeen = (capturePath: string, substring: string, threadId?: string): boolean =>
  captureRecords(capturePath).some(
    (record) =>
      record.kind === "prompt" &&
      record.text.includes(substring) &&
      (threadId === undefined || record.threadId === threadId),
  );

interface McpToolResult {
  readonly isError?: boolean;
  readonly structuredContent?: Record<string, unknown>;
  readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
}

const mcpMessages = (text: string): ReadonlyArray<Record<string, unknown>> => {
  if (text.trim().length === 0) return [];
  if (text.startsWith("data:") || text.startsWith("event:")) {
    const messages: Array<Record<string, unknown>> = [];
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload.length === 0) continue;
      messages.push(JSON.parse(payload) as Record<string, unknown>);
    }
    return messages;
  }
  const parsed = JSON.parse(text) as unknown;
  return Array.isArray(parsed)
    ? (parsed as ReadonlyArray<Record<string, unknown>>)
    : [parsed as Record<string, unknown>];
};

const mcpCallTool = async (
  origin: string,
  authorization: string,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> => {
  const headers = {
    accept: "application/json, text/event-stream",
    authorization,
    "content-type": "application/json",
  };
  const initialize = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "full-loop-test", version: "1.0.0" },
      },
    }),
  });
  const initializeText = await initialize.text();
  if (!initialize.ok) {
    throw proofError(`MCP initialize HTTP ${initialize.status}: ${initializeText.slice(0, 400)}`);
  }
  const sessionId = initialize.headers.get("mcp-session-id");
  if (sessionId === null || sessionId.length === 0) {
    throw proofError("MCP initialize returned no mcp-session-id");
  }
  const response = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      ...headers,
      "mcp-session-id": sessionId,
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw proofError(`MCP ${name} HTTP ${response.status}: ${text.slice(0, 400)}`);
  }
  const messages = mcpMessages(text);
  const reply = messages.find((message) => message["id"] === 2);
  if (reply === undefined) {
    throw proofError(`MCP ${name} answered without a result: ${text.slice(0, 400)}`);
  }
  if (reply["error"] !== undefined) {
    throw proofError(`MCP ${name} JSON-RPC error: ${JSON.stringify(reply["error"])}`);
  }
  return reply["result"] as McpToolResult;
};

const structuredOf = (label: string, result: McpToolResult): Record<string, unknown> => {
  if (result.isError === true) {
    throw proofError(`${label} failed: ${result.content?.[0]?.text ?? JSON.stringify(result)}`);
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content?.[0]?.text;
  if (typeof text === "string") return JSON.parse(text) as Record<string, unknown>;
  throw proofError(`${label} returned no structured content: ${JSON.stringify(result)}`);
};

const expectMcpFailure = (label: string, result: McpToolResult): string => {
  if (result.isError !== true) {
    throw proofError(`${label} was expected to fail, got ${JSON.stringify(result)}`);
  }
  const text = result.content?.[0]?.text ?? JSON.stringify(result);
  return text;
};

const rowCount = (baseDir: string, table: string, botId: string): number => {
  const rows = queryRows<{ readonly count: number }>(
    botsDbPath(baseDir),
    `SELECT COUNT(*) AS count FROM ${table} WHERE bot_id = ?`,
    [botId],
  );
  return Number(rows[0]?.count ?? 0);
};

const coordinatorState = (baseDir: string, botId: string) =>
  queryRows<{
    readonly active_machine_id: string;
    readonly active_epoch: number;
    readonly status: string;
    readonly pending_switch_id: string | null;
    readonly active_switch_id: string | null;
    readonly home_machine_id: string | null;
  }>(
    botsDbPath(baseDir),
    "SELECT active_machine_id, active_epoch, status, pending_switch_id, active_switch_id, home_machine_id FROM bot_coordinator_state WHERE bot_id = ?",
    [botId],
  )[0];

const currentChatBinding = (baseDir: string, chatId: string) =>
  queryRows<{
    readonly environment_id: string;
    readonly thread_id: string;
    readonly generation: number;
    readonly status: string;
    readonly is_current: number;
  }>(
    botsDbPath(baseDir),
    "SELECT environment_id, thread_id, generation, status, is_current FROM chat_bindings WHERE chat_id = ? ORDER BY generation DESC LIMIT 1",
    [chatId],
  )[0];

it.live(
  "runs the cross-machine Bot Home-authority full loop across real H, B and W server processes",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-bot-full-loop-"));
        const agentScriptPath = NodePath.join(root, "mcp-probe-agent.mjs");
        NodeFS.writeFileSync(agentScriptPath, MCP_PROBE_AGENT_SOURCE, "utf8");
        const dirH = NodePath.join(root, "H");
        const dirB = NodePath.join(root, "B");
        const dirW = NodePath.join(root, "W");
        const captureH = NodePath.join(root, "capture-H.ndjson");
        const captureB = NodePath.join(root, "capture-B.ndjson");
        const captureW = NodePath.join(root, "capture-W.ndjson");
        prepareBaseDir(dirH, agentScriptPath, captureH);
        prepareBaseDir(dirB, agentScriptPath, captureB);
        prepareBaseDir(dirW, agentScriptPath, captureW);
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
          const [portH, portB, portW] = yield* tryPromise(() =>
            Promise.all([reservePort(), reservePort(), reservePort()]),
          );
          const [procH, procB, procW] = yield* Effect.all(
            [
              spawnTracked("H", dirH, portH),
              spawnTracked("B", dirB, portB),
              spawnTracked("W", dirW, portW),
            ],
            { concurrency: "unbounded" },
          );
          const envH = readEnvironmentId(dirH);
          const envB = readEnvironmentId(dirB);
          const envW = readEnvironmentId(dirW);
          yield* note(
            `spawned H pid=${procH.pid} env=${envH}; B pid=${procB.pid} env=${envB}; W pid=${procW.pid} env=${envW}`,
          );

          const [tokenH, tokenB, tokenW] = yield* tryPromise(() =>
            Promise.all([issueSession(dirH), issueSession(dirB), issueSession(dirW)]),
          );
          const [clientH, clientB, clientW] = yield* Effect.all(
            [
              connectRpcClient(procH.origin, tokenH),
              connectRpcClient(procB.origin, tokenB),
              connectRpcClient(procW.origin, tokenW),
            ],
            { concurrency: "unbounded" },
          );

          const waitForProvider = (label: string, client: typeof clientH) =>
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
                    provider.instanceId === MCP_PROBE_INSTANCE &&
                    provider.enabled &&
                    provider.installed &&
                    provider.models.some((model) => model.slug === MCP_PROBE_MODEL),
                );
              }),
              Stream.runHead,
              Effect.timeout("45 seconds"),
              Effect.flatMap(
                Option.match({
                  onNone: () =>
                    Effect.fail(proofError(`${label} MCP probe provider never advertised probe`)),
                  onSome: () => Effect.void,
                }),
              ),
            );

          yield* Effect.all(
            [
              waitForProvider("H", clientH),
              waitForProvider("B", clientB),
              waitForProvider("W", clientW),
            ],
            { concurrency: "unbounded" },
          );

          const [codeB, codeW, codeHForB, codeWForH] = yield* tryPromise(() =>
            Promise.all([
              mintPeerLinkCode(procB.origin, tokenB),
              mintPeerLinkCode(procW.origin, tokenW),
              mintPeerLinkCode(procH.origin, tokenH),
              mintPeerLinkCode(procH.origin, tokenH),
            ]),
          );
          const linkHB = yield* clientH[WS_METHODS.peerLinksLink]({
            url: procB.origin,
            pairingCode: codeB,
            access: "auto",
          });
          assert.equal(String(linkHB.environmentId), envB);
          const linkHW = yield* clientH[WS_METHODS.peerLinksLink]({
            url: procW.origin,
            pairingCode: codeW,
            access: "auto",
          });
          assert.equal(String(linkHW.environmentId), envW);
          const linkBH = yield* clientB[WS_METHODS.peerLinksLink]({
            url: procH.origin,
            pairingCode: codeHForB,
            access: "auto",
          });
          assert.equal(String(linkBH.environmentId), envH);
          const linkWH = yield* clientW[WS_METHODS.peerLinksLink]({
            url: procH.origin,
            pairingCode: codeWForH,
            access: "auto",
          });
          assert.equal(String(linkWH.environmentId), envH);
          yield* note(`linked H<->B, H<->W and B->H, W->H with real peer-link sessions`);

          const created = yield* clientH[WS_METHODS.botCreate]({
            name: "Full Loop Bot",
            timeZone: "UTC",
            clientRequestId: "full-loop-create",
          });
          const botId = String(created.bot.botId);
          const homeChatId = created.homeChat.chatId;
          const homeThreadOnH = String(created.homeChat.threadId);
          assert.equal(created.homeChat.kind, "home");
          assert.equal(created.homeChat.locationState, "ready");
          assert.equal(String(created.homeChat.environmentId), envH);
          yield* clientH[WS_METHODS.botHomeFileWrite]({
            botId,
            path: MEMORY_PATH,
            content: MEMORY_V1,
            clientRequestId: "full-loop-memory-v1",
          });

          // 1. Move H -> B and prove chat continuity plus B-side side-chat ensure.
          const moveHB = yield* clientH[WS_METHODS.botSwitchMove]({
            botId,
            targetEnvironmentId: EnvironmentId.make(envB),
            expectedEpoch: 1,
            clientRequestId: "full-loop-move-h-to-b",
          });
          assert.equal(moveHB.fromMachineId, envH);
          assert.equal(moveHB.toMachineId, envB);
          assert.equal(moveHB.newEpoch, 2);
          assert.equal(moveHB.state.activeMachineId, envB);
          assert.equal(moveHB.state.status, "active");
          const homeOpenedOnH = yield* clientH[WS_METHODS.botHomeChatOpen]({ botId });
          const homeOpenedOnB = yield* clientB[WS_METHODS.botHomeChatOpen]({ botId });
          assert.equal(String(homeOpenedOnH.chat.environmentId), envB);
          assert.equal(String(homeOpenedOnH.chat.threadId), String(homeOpenedOnB.chat.threadId));
          assert.equal(homeOpenedOnH.chat.locationState, "ready");
          const homeThreadOnB = String(homeOpenedOnB.chat.threadId ?? "");
          assert.isTrue(homeThreadOnB.length > 0);
          assert.notEqual(homeThreadOnB, homeThreadOnH);
          const hHomeBinding = currentChatBinding(dirH, homeChatId);
          assert.equal(hHomeBinding?.environment_id, envB);
          assert.equal(hHomeBinding?.thread_id, homeThreadOnB);
          assert.equal(hHomeBinding?.status, "ready");
          assert.equal(Number(hHomeBinding?.is_current), 1);
          const sideOpened = yield* clientH[WS_METHODS.botSideChatOpen]({
            botId,
            title: "Full loop side chat",
          });
          assert.equal(String(sideOpened.chat.environmentId), envB);
          assert.equal(sideOpened.chat.locationState, "ready");
          const sideThreadOnB = String(sideOpened.chat.threadId);
          const sideChatId = sideOpened.chat.chatId;
          const sideOnB = queryRows<{ readonly kind: string; readonly status: string }>(
            botsDbPath(dirB),
            "SELECT kind, status FROM chats WHERE chat_id = ? AND bot_id = ?",
            [sideChatId, botId],
          )[0];
          assert.equal(sideOnB?.kind, "side");
          assert.equal(sideOnB?.status, "open");
          const bSideBinding = currentChatBinding(dirB, sideChatId);
          assert.equal(bSideBinding?.environment_id, envB);
          assert.equal(bSideBinding?.thread_id, sideThreadOnB);
          assert.equal(bSideBinding?.status, "ready");
          const hSideBinding = currentChatBinding(dirH, sideChatId);
          assert.equal(hSideBinding?.environment_id, envB);
          assert.equal(hSideBinding?.thread_id, sideThreadOnB);
          yield* note(
            `scenario 1: moved H->B homeThread=${homeThreadOnB} sideThread=${sideThreadOnB} via /bot-switch/ensure-chat`,
          );

          // Drive one real B home turn so B issues a live conversation MCP session binding.
          yield* clientB[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: "message.dispatch",
            commandId: CommandId.make("full-loop-home-hello"),
            threadId: ThreadId.make(homeThreadOnB),
            messageId: MessageId.make("full-loop-home-hello-message"),
            text: "Full loop home hello HOLD_FOR_MCP",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* waitForPrompt(captureB, "Full loop home hello", homeThreadOnB);
          const standardTokenB = yield* waitForMcpToken(captureB, homeThreadOnB);
          yield* waitUntil("B standard conversation session binding", () => {
            const rows = queryRows<{
              readonly status: string;
              readonly session_mode: string;
              readonly provider_session_id: string;
            }>(
              botsDbPath(dirB),
              "SELECT status, session_mode, provider_session_id FROM bot_session_bindings WHERE bot_id = ? AND environment_id = ? AND thread_id = ? AND role_kind = 'conversation' AND status = 'active' ORDER BY updated_at DESC LIMIT 1",
              [botId, envB, homeThreadOnB],
            );
            return rows[0] ?? null;
          });
          yield* note(`captured live B MCP credential for home thread ${homeThreadOnB}`);

          // 2. Authoritative Home MCP proxy: every business write lands on H, never on B.
          const itemCreated = structuredOf(
            "bot_item_create",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_item_create", {
                clientRequestId: "full-loop-item-1",
                title: "Cross-machine authoritative item",
                chatId: homeChatId,
              }),
            ),
          );
          const itemId = String(
            (itemCreated["item"] as { readonly itemId?: unknown } | undefined)?.itemId ?? "",
          );
          assert.isTrue(itemId.length > 0);
          assert.equal(itemCreated["replayed"], false);
          const itemList = structuredOf(
            "bot_item_list",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_item_list", {}),
            ),
          );
          const listedItems = itemList["items"] as
            | ReadonlyArray<{ readonly itemId?: unknown; readonly title?: unknown }>
            | undefined;
          assert.isTrue(
            Array.isArray(listedItems) && listedItems.some((item) => item.itemId === itemId),
            "read-after-write through the Home proxy must return the newly created item",
          );

          const asked = structuredOf(
            "bot_ask_owner",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_ask_owner", {
                clientRequestId: "full-loop-ask-1",
                title: "Approve cross-machine wait",
                question: "Approve the cross-machine wait?",
                ask: "decision",
                chatId: homeChatId,
              }),
            ),
          );
          const askItem = asked["item"] as { readonly itemId?: unknown } | undefined;
          const askWait = asked["wait"] as { readonly waitId?: unknown } | undefined;
          const askItemId = String(askItem?.itemId ?? "");
          const waitId = String(askWait?.waitId ?? "");
          assert.isTrue(askItemId.length > 0);
          assert.isTrue(waitId.length > 0);

          const automationSaved = structuredOf(
            "bot_automation_upsert",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_automation_upsert", {
                automationId: "full-loop-auto-1",
                name: "Cross-machine automation",
                schedule: "FREQ=DAILY;BYHOUR=9",
                timeZone: "UTC",
                enabled: true,
                chatId: homeChatId,
                config: { prompt: "Cross-machine authoritative schedule" },
              }),
            ),
          );
          assert.equal(
            (automationSaved["automation"] as { readonly automationId?: unknown } | undefined)
              ?.automationId,
            "full-loop-auto-1",
          );

          const memoryWritten = structuredOf(
            "bot_memory_write",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_memory_write", {
                clientRequestId: "full-loop-memory-v2",
                path: MEMORY_PATH,
                content: MEMORY_V2,
                baseVersion: 1,
              }),
            ),
          );
          assert.equal(memoryWritten["content"], MEMORY_V2);
          assert.equal(Number(memoryWritten["revision"]), 2);
          assert.equal(memoryWritten["replayed"], false);
          const hMemoryRow = queryRows<{
            readonly content: string;
            readonly revision: number;
          }>(
            botsDbPath(dirH),
            "SELECT content, revision FROM bot_home_files WHERE bot_id = ? AND path = ?",
            [botId, MEMORY_PATH],
          )[0];
          assert.equal(hMemoryRow?.content, MEMORY_V2);
          assert.equal(Number(hMemoryRow?.revision), 2);
          const memoryReadOnB = structuredOf(
            "bot_memory_read on B after remote write",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_memory_read", {
                path: MEMORY_PATH,
              }),
            ),
          );
          assert.equal(memoryReadOnB["content"], MEMORY_V2);
          assert.equal(Number(memoryReadOnB["revision"]), 2);

          const memoryUndone = structuredOf(
            "bot_memory_undo via B proxy",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_memory_undo", {
                clientRequestId: "full-loop-memory-undo",
                revision: 1,
              }),
            ),
          );
          assert.equal(memoryUndone["content"], MEMORY_V1);
          assert.equal(Number(memoryUndone["revision"]), 3);
          const memoryReadAfterUndo = structuredOf(
            "bot_memory_read on B after remote undo",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_memory_read", {
                path: MEMORY_PATH,
              }),
            ),
          );
          assert.equal(memoryReadAfterUndo["content"], MEMORY_V1);
          assert.equal(Number(memoryReadAfterUndo["revision"]), 3);
          // A follow-up write from the mirrored revision must not conflict with Home.
          const memoryRewritten = structuredOf(
            "bot_memory_write on B after remote undo",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_memory_write", {
                clientRequestId: "full-loop-memory-v3",
                path: MEMORY_PATH,
                content: MEMORY_V2,
                baseVersion: 3,
              }),
            ),
          );
          assert.equal(memoryRewritten["content"], MEMORY_V2);
          assert.equal(Number(memoryRewritten["revision"]), 4);
          const memoryReadAfterRewrite = structuredOf(
            "bot_memory_read on B after follow-up write",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_memory_read", {
                path: MEMORY_PATH,
              }),
            ),
          );
          assert.equal(memoryReadAfterRewrite["content"], MEMORY_V2);
          assert.equal(Number(memoryReadAfterRewrite["revision"]), 4);

          // Look-around turn runs on B, producing a real look_around MCP session for bot_suggest.
          yield* clientH[WS_METHODS.botProactiveSave]({
            botId,
            lookAround: {
              enabled: false,
              schedule: "0 9 * * *",
              focus: "HOLD_FOR_MCP cross-machine look",
            },
            tidyUp: { enabled: false, schedule: "0 3 * * *" },
          });
          const lookFiber = yield* clientH[WS_METHODS.botProactiveRunNow]({
            botId,
            kind: "look_around",
          }).pipe(Effect.forkChild({ startImmediately: true }));
          const lookPrompt = yield* waitForPrompt(captureB, "HOLD_FOR_MCP cross-machine look");
          const lookThreadOnB = lookPrompt.threadId;
          const lookBindingOnB = yield* waitUntil("B look-around chat binding", () => {
            const row = queryRows<{
              readonly environment_id: string;
              readonly thread_id: string;
              readonly status: string;
            }>(
              botsDbPath(dirB),
              "SELECT environment_id, thread_id, status FROM chat_bindings WHERE bot_id = ? AND thread_id = ? AND status = 'ready' AND is_current = 1 ORDER BY generation DESC LIMIT 1",
              [botId, lookThreadOnB],
            )[0];
            return row?.environment_id === envB ? row : null;
          });
          assert.equal(lookBindingOnB.thread_id, lookThreadOnB);
          const lookTokenB = yield* waitForMcpToken(captureB, lookThreadOnB);
          yield* waitUntil("B look-around session binding", () => {
            const rows = queryRows<{ readonly status: string; readonly session_mode: string }>(
              botsDbPath(dirB),
              "SELECT status, session_mode FROM bot_session_bindings WHERE bot_id = ? AND environment_id = ? AND thread_id = ? AND role_kind = 'conversation' AND status = 'active' AND session_mode = 'look_around' ORDER BY updated_at DESC LIMIT 1",
              [botId, envB, lookThreadOnB],
            );
            return rows[0] ?? null;
          });
          const suggested = structuredOf(
            "bot_suggest",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, lookTokenB.authorization, "bot_suggest", {
                title: "Review cross-machine suggestion",
                why: "The moved bot suggested this while coordinated on B",
                ask: "Review the cross-machine suggestion now?",
              }),
            ),
          );
          assert.equal(suggested["status"], "open");
          const suggestionId = String(suggested["suggestionId"] ?? "");
          assert.isTrue(suggestionId.length > 0);
          releaseThread(captureB, lookThreadOnB);
          const lookRun = yield* Fiber.join(lookFiber);
          assert.equal(lookRun.run.status, "dispatched");
          yield* waitForDone(captureB, "HOLD_FOR_MCP cross-machine look", lookThreadOnB);

          assert.equal(rowCount(dirH, "items", botId), 2);
          assert.equal(rowCount(dirH, "waits", botId), 1);
          assert.equal(rowCount(dirH, "bot_automation_suggestions", botId), 1);
          assert.equal(rowCount(dirH, "automations", botId), 1);
          assert.equal(rowCount(dirH, "bot_memory_revisions", botId), 4);
          assert.equal(rowCount(dirB, "items", botId), 0);
          assert.equal(rowCount(dirB, "waits", botId), 0);
          assert.equal(rowCount(dirB, "bot_automation_suggestions", botId), 0);
          assert.equal(rowCount(dirB, "automations", botId), 0);
          assert.equal(rowCount(dirB, "bot_memory_revisions", botId), 0);

          const workspaceH = yield* clientH[WS_METHODS.botWorkspaceGet]({ botId });
          assert.isTrue(workspaceH.items.some((item) => item.itemId === itemId));
          assert.isTrue(workspaceH.items.some((item) => item.itemId === askItemId));
          assert.isTrue(workspaceH.waits.some((wait) => wait.waitId === waitId));
          const suggestionsH = yield* clientH[WS_METHODS.botSuggestionsList]({ botId });
          assert.isTrue(
            suggestionsH.suggestions.some((entry) => entry.suggestionId === suggestionId),
          );
          yield* note(
            `scenario 2: B MCP writes item=${itemId} ask=${askItemId} wait=${waitId} suggestion=${suggestionId} all landed on H with zero split-brain rows on B`,
          );

          // Fail closed when Home is unreachable from B.
          const originalLinks =
            queryRows<{ readonly urls_json: string }>(
              stateDbPath(dirB),
              "SELECT urls_json FROM peer_environment_links WHERE environment_id = ?",
              [envH],
            )[0]?.urls_json ?? "";
          assert.isTrue(originalLinks.length > 0);
          const deadPort = yield* tryPromise(() => reservePort());
          mutateDb(stateDbPath(dirB), (db) => {
            db.prepare(
              "UPDATE peer_environment_links SET urls_json = ? WHERE environment_id = ?",
            ).run(JSON.stringify([`http://127.0.0.1:${deadPort}`]), envH);
          });
          const failedWhenHomeDown = yield* tryPromise(() =>
            mcpCallTool(procB.origin, standardTokenB.authorization, "bot_item_create", {
              clientRequestId: "full-loop-item-unreachable",
              title: "Must not be written while Home is unreachable",
              chatId: homeChatId,
            }),
          );
          const failureText = expectMcpFailure(
            "bot_item_create with H unreachable",
            failedWhenHomeDown,
          );
          assert.match(failureText, /Home machine|could not complete|did not answer/i);
          assert.equal(rowCount(dirH, "items", botId), 2);
          assert.equal(rowCount(dirB, "items", botId), 0);
          mutateDb(stateDbPath(dirB), (db) => {
            db.prepare(
              "UPDATE peer_environment_links SET urls_json = ? WHERE environment_id = ?",
            ).run(originalLinks, envH);
          });
          const restoredRead = structuredOf(
            "bot_item_list after restoring H",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_item_list", {}),
            ),
          );
          assert.isTrue(
            Array.isArray(restoredRead["items"]) && restoredRead["items"].length === 2,
            "the proxy works again once the Home link is restored",
          );
          releaseThread(captureB, homeThreadOnB);
          yield* waitForDone(captureB, "Full loop home hello", homeThreadOnB);
          yield* note(
            `scenario 2 fail-closed: H unreachable refused the write without split-brain rows`,
          );

          // 3. Needs-you answer on H drains an authority=home chat.turn outbox row to B.
          const answered = yield* clientH[WS_METHODS.botWaitsAnswer]({
            botId,
            waitId,
            clientRequestId: "full-loop-answer-1",
            decision: { kind: "approve" },
          });
          assert.equal(answered.outcome, "applied");
          assert.equal(answered.wait.status, "resolved");
          assert.isNotNull(answered.deliveryActionId);
          const answerActionId = String(answered.deliveryActionId);
          const answerAction = yield* waitUntil("H answer outbox action delivered to B", () => {
            const rows = queryRows<{
              readonly status: string;
              readonly authority: string;
              readonly target_environment_id: string;
              readonly command_type: string;
            }>(
              botsDbPath(dirH),
              "SELECT status, authority, target_environment_id, command_type FROM bot_outbox_actions WHERE action_id = ?",
              [answerActionId],
            );
            const row = rows[0];
            return row !== undefined && ["accepted", "completed"].includes(row.status) ? row : null;
          });
          assert.equal(answerAction.authority, "home");
          assert.equal(answerAction.target_environment_id, envB);
          assert.equal(answerAction.command_type, "chat.turn");
          yield* waitForPrompt(captureB, "Approve the cross-machine wait?", homeThreadOnB);
          yield* waitForDone(captureB, "Approve the cross-machine wait?", homeThreadOnB);
          yield* note(
            `scenario 3: H drained authority=home chat.turn ${answerActionId} to B home thread ${homeThreadOnB}`,
          );

          // 4. Accepting a suggestion on H routes the ask to B.
          const acceptedSuggestion = yield* clientH[WS_METHODS.botSuggestionsAccept]({
            suggestionId,
          });
          assert.equal(acceptedSuggestion.suggestion.status, "accepted");
          assert.equal(String(acceptedSuggestion.startedThreadId), homeThreadOnB);
          assert.isNotNull(acceptedSuggestion.startedRunId);
          yield* waitForPrompt(captureB, "Review the cross-machine suggestion now?", homeThreadOnB);
          yield* waitForDone(captureB, "Review the cross-machine suggestion now?", homeThreadOnB);
          assert.isFalse(
            promptSeen(captureH, "Review the cross-machine suggestion now?"),
            "the accepted suggestion must execute on B, not locally on H",
          );
          yield* note(
            `scenario 4: H accepted suggestion ${suggestionId} and B ran ask on thread ${homeThreadOnB}`,
          );

          // 5. Worker reports from B and on H both land on H and wake the Bot on B.
          NodeFS.rmSync(`${captureB}.release-${homeThreadOnB}`, { force: true });
          yield* clientB[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: "message.dispatch",
            commandId: CommandId.make("full-loop-hold-workers"),
            threadId: ThreadId.make(homeThreadOnB),
            messageId: MessageId.make("full-loop-hold-workers-message"),
            text: "Hold B home for worker MCP HOLD_FOR_MCP",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* waitForPrompt(captureB, "Hold B home for worker MCP", homeThreadOnB);
          const workerB = structuredOf(
            "bot_worker_dispatch target B",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_worker_dispatch", {
                clientRequestId: "full-loop-worker-b",
                itemId,
                chatId: homeChatId,
                targetEnvironmentId: envB,
                modelSelection: { instanceId: MCP_PROBE_INSTANCE, model: MCP_PROBE_MODEL },
                payload: { prompt: "Run worker B for full loop" },
              }),
            ),
          );
          const workerBId = String(workerB["workerId"] ?? "");
          const workerBThreadId = String(workerB["workerThreadId"] ?? "");
          assert.isTrue(workerBId.length > 0);
          assert.equal(workerB["dispatchStatus"], "launched");
          assert.equal(workerB["targetEnvironmentId"], envB);
          yield* waitForPrompt(captureB, "Run worker B for full loop", workerBThreadId);
          const reportedFromB = structuredOf(
            "bot_worker_report from B",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_worker_report", {
                workerId: workerBId,
                clientRequestId: "full-loop-report-b",
                kind: "completed",
                body: "Worker on B finished full loop B",
              }),
            ),
          );
          assert.equal(reportedFromB["delivered"], false);
          assert.equal(reportedFromB["retainedOnly"], false);

          const workerH = structuredOf(
            "bot_worker_dispatch target H",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_worker_dispatch", {
                clientRequestId: "full-loop-worker-h",
                itemId,
                chatId: homeChatId,
                targetEnvironmentId: envH,
                modelSelection: { instanceId: MCP_PROBE_INSTANCE, model: MCP_PROBE_MODEL },
                payload: { prompt: "Run worker H for full loop HOLD_FOR_MCP" },
              }),
            ),
          );
          const workerHId = String(workerH["workerId"] ?? "");
          const workerHThreadId = String(workerH["workerThreadId"] ?? "");
          assert.isTrue(workerHId.length > 0);
          assert.equal(workerH["dispatchStatus"], "launched");
          assert.equal(workerH["targetEnvironmentId"], envH);
          yield* waitForPrompt(captureH, "Run worker H for full loop", workerHThreadId);
          const workerHTokenH = yield* waitForMcpToken(captureH, workerHThreadId);
          yield* waitUntil("H work session binding", () => {
            const rows = queryRows<{ readonly status: string }>(
              botsDbPath(dirH),
              "SELECT status FROM bot_session_bindings WHERE bot_id = ? AND environment_id = ? AND thread_id = ? AND role_kind = 'work' AND status = 'active' ORDER BY updated_at DESC LIMIT 1",
              [botId, envH, workerHThreadId],
            );
            return rows[0] ?? null;
          });
          const reportedOnH = structuredOf(
            "bot_worker_report on H",
            yield* tryPromise(() =>
              mcpCallTool(procH.origin, workerHTokenH.authorization, "bot_worker_report", {
                workerId: workerHId,
                clientRequestId: "full-loop-report-h",
                kind: "completed",
                body: "Worker on H finished full loop H",
              }),
            ),
          );
          assert.equal(reportedOnH["delivered"], false);
          assert.equal(reportedOnH["retainedOnly"], false);
          releaseThread(captureH, workerHThreadId);
          yield* waitForDone(captureH, "Run worker H for full loop", workerHThreadId);

          // W is the third real peer; dispatch a worker there and report through B's session.
          const workerW = structuredOf(
            "bot_worker_dispatch target W",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_worker_dispatch", {
                clientRequestId: "full-loop-worker-w",
                itemId,
                chatId: homeChatId,
                targetEnvironmentId: envW,
                modelSelection: { instanceId: MCP_PROBE_INSTANCE, model: MCP_PROBE_MODEL },
                payload: { prompt: "Run worker W for full loop" },
              }),
            ),
          );
          const workerWId = String(workerW["workerId"] ?? "");
          assert.equal(workerW["dispatchStatus"], "launched");
          assert.equal(workerW["targetEnvironmentId"], envW);
          const reportedFromW = structuredOf(
            "bot_worker_report for W worker via B",
            yield* tryPromise(() =>
              mcpCallTool(procB.origin, standardTokenB.authorization, "bot_worker_report", {
                workerId: workerWId,
                clientRequestId: "full-loop-report-w",
                kind: "completed",
                body: "Worker on W finished full loop W",
              }),
            ),
          );
          assert.equal(reportedFromW["delivered"], false);
          assert.equal(reportedFromW["retainedOnly"], false);
          releaseThread(captureB, homeThreadOnB);
          yield* waitForDone(captureB, "Hold B home for worker MCP", homeThreadOnB);
          yield* waitForPrompt(captureB, "Worker on B finished full loop B", homeThreadOnB);
          yield* waitForPrompt(captureB, "Worker on H finished full loop H", homeThreadOnB);
          yield* waitForPrompt(captureB, "Worker on W finished full loop W", homeThreadOnB);
          yield* waitForDone(captureB, "Worker on B finished full loop B", homeThreadOnB);
          yield* waitForDone(captureB, "Worker on H finished full loop H", homeThreadOnB);
          yield* waitForDone(captureB, "Worker on W finished full loop W", homeThreadOnB);

          const hWorkerReports = yield* waitUntil("H worker report wakes accepted by B", () => {
            const rows = queryRows<{
              readonly authority: string;
              readonly status: string;
              readonly target_environment_id: string;
            }>(
              botsDbPath(dirH),
              "SELECT authority, status, target_environment_id FROM bot_outbox_actions WHERE bot_id = ? AND command_type = 'worker.report' ORDER BY created_at ASC",
              [botId],
            );
            return rows.length >= 3 &&
              rows.every(
                (row) =>
                  row.authority === "home" &&
                  row.target_environment_id === envB &&
                  ["accepted", "completed"].includes(row.status),
              )
              ? rows
              : null;
          });
          assert.isAtLeast(hWorkerReports.length, 3);
          const hComments = queryRows<{ readonly body: string }>(
            botsDbPath(dirH),
            "SELECT body FROM item_comments WHERE item_id = ? ORDER BY created_at ASC",
            [itemId],
          );
          for (const body of [
            "Worker on B finished full loop B",
            "Worker on H finished full loop H",
            "Worker on W finished full loop W",
          ]) {
            assert.isTrue(
              hComments.some((comment) => comment.body === body),
              `H must retain the worker report comment ${JSON.stringify(body)}`,
            );
          }
          yield* note(
            `scenario 5: worker reports from B, on H and from W all landed on H and woke the Bot on B`,
          );

          // 6. Group chat mentioning the moved Bot on H routes the room turn to B.
          const group = yield* clientH[WS_METHODS.botGroupsCreate]({
            name: "Cross-machine group",
            memberBotIds: [botId],
          });
          const groupId = group.group.id;
          const groupThread = yield* clientH[WS_METHODS.botGroupsThreadNew]({
            groupId,
            title: "Full loop topic",
          });
          const groupThreadId = groupThread.thread.id;
          yield* clientH[WS_METHODS.botGroupsMessageSend]({
            groupId,
            threadId: groupThreadId,
            senderKind: "user",
            senderId: "owner",
            text: `@${botId} check the cross-machine group`,
            clientRequestId: "full-loop-group-message",
          });
          yield* waitForPrompt(captureB, "check the cross-machine group");
          yield* waitUntil("H group room bot reply recorded", () => {
            const rows = queryRows<{
              readonly sender_kind: string;
              readonly sender_bot_id: string | null;
              readonly text: string;
            }>(
              botsDbPath(dirH),
              "SELECT sender_kind, sender_bot_id, text FROM bot_group_messages WHERE group_id = ? AND thread_id = ? ORDER BY sequence ASC",
              [groupId, groupThreadId],
            );
            return rows.some(
              (row) =>
                row.sender_kind === "bot" &&
                row.sender_bot_id === botId &&
                row.text.trim().length > 0,
            )
              ? rows
              : null;
          });
          yield* note(`scenario 6: group message on H routed to B and recorded the bot reply`);

          // 7. Move back B -> H, initiated from Home H itself: Home chat rebinds cleanly to a
          // fresh H thread and H state is intact.
          const moveBH = yield* clientH[WS_METHODS.botSwitchMove]({
            botId,
            targetEnvironmentId: EnvironmentId.make(envH),
            expectedEpoch: 2,
            clientRequestId: "full-loop-move-b-to-h",
          });
          assert.equal(moveBH.fromMachineId, envB);
          assert.equal(moveBH.toMachineId, envH);
          assert.equal(moveBH.newEpoch, 3);
          assert.equal(moveBH.state.activeMachineId, envH);
          const homeOpenedBack = yield* clientH[WS_METHODS.botHomeChatOpen]({ botId });
          assert.equal(String(homeOpenedBack.chat.environmentId), envH);
          assert.equal(homeOpenedBack.chat.locationState, "ready");
          const homeThreadBackOnH = String(homeOpenedBack.chat.threadId);
          assert.notEqual(homeThreadBackOnH, homeThreadOnB);
          assert.notEqual(homeThreadBackOnH, homeThreadOnH);
          const hHomeBindingBack = currentChatBinding(dirH, homeChatId);
          assert.equal(hHomeBindingBack?.environment_id, envH);
          assert.equal(hHomeBindingBack?.thread_id, homeThreadBackOnH);
          assert.equal(hHomeBindingBack?.status, "ready");
          assert.equal(Number(hHomeBindingBack?.is_current), 1);
          const hStateBack = coordinatorState(dirH, botId);
          assert.equal(hStateBack?.active_machine_id, envH);
          assert.equal(Number(hStateBack?.active_epoch), 3);
          assert.equal(hStateBack?.status, "active");
          const workspaceBack = yield* clientH[WS_METHODS.botWorkspaceGet]({ botId });
          assert.isTrue(workspaceBack.items.some((item) => item.itemId === itemId));
          assert.isTrue(workspaceBack.items.some((item) => item.itemId === askItemId));
          const waitBack = queryRows<{
            readonly wait_id: string;
            readonly status: string;
          }>(
            botsDbPath(dirH),
            "SELECT wait_id, status FROM waits WHERE bot_id = ? AND wait_id = ?",
            [botId, waitId],
          )[0];
          assert.equal(waitBack?.wait_id, waitId);
          assert.equal(waitBack?.status, "resolved");
          const suggestionsBack = yield* clientH[WS_METHODS.botSuggestionsList]({ botId });
          assert.isTrue(
            suggestionsBack.suggestions.some((entry) => entry.suggestionId === suggestionId),
          );
          const memoryBack = yield* clientH[WS_METHODS.botHomeFileRead]({
            botId,
            path: MEMORY_PATH,
          });
          assert.equal(memoryBack.content, MEMORY_V2);
          assert.equal(rowCount(dirH, "automations", botId), 1);
          assert.equal(rowCount(dirH, "bot_memory_revisions", botId), 4);
          assert.equal(rowCount(dirB, "items", botId), 0);
          assert.equal(rowCount(dirB, "waits", botId), 0);
          assert.equal(rowCount(dirB, "bot_automation_suggestions", botId), 0);
          assert.equal(rowCount(dirB, "automations", botId), 0);
          yield* note(
            `scenario 7: moved B->H rebound home thread ${homeThreadOnB} -> ${homeThreadBackOnH} with all H state intact`,
          );

          // 8. Create a Bot on H with a live remote defaultMachine B: it activates on B and returns B homeChat.
          const createdRemote = yield* clientH[WS_METHODS.botCreate]({
            name: "Default Machine B Bot",
            defaultMachine: envB,
            timeZone: "UTC",
            clientRequestId: "full-loop-create-default-b",
          });
          const remoteBotId = String(createdRemote.bot.botId);
          assert.equal(createdRemote.bot.defaultMachine, envB);
          assert.equal(String(createdRemote.homeChat.environmentId), envB);
          assert.equal(createdRemote.homeChat.locationState, "ready");
          assert.isNotNull(createdRemote.homeChat.threadId);
          const remoteHomeThread = String(createdRemote.homeChat.threadId);
          const remoteStateH = coordinatorState(dirH, remoteBotId);
          assert.equal(remoteStateH?.active_machine_id, envB);
          assert.equal(Number(remoteStateH?.active_epoch), 2);
          assert.equal(remoteStateH?.status, "active");
          const remoteStateB = coordinatorState(dirB, remoteBotId);
          assert.equal(remoteStateB?.active_machine_id, envB);
          assert.equal(Number(remoteStateB?.active_epoch), 2);
          assert.equal(remoteStateB?.status, "active");
          assert.equal(remoteStateB?.home_machine_id, envH);
          const remoteBindingB = currentChatBinding(dirB, createdRemote.homeChat.chatId);
          assert.equal(remoteBindingB?.environment_id, envB);
          assert.equal(remoteBindingB?.thread_id, remoteHomeThread);
          assert.equal(remoteBindingB?.status, "ready");
          const reopenedRemote = yield* clientH[WS_METHODS.botHomeChatOpen]({
            botId: remoteBotId,
          });
          assert.equal(String(reopenedRemote.chat.environmentId), envB);
          assert.equal(String(reopenedRemote.chat.threadId), remoteHomeThread);
          // The new bot's first greeting survives the create-time move and executes on B.
          const greetingPrompt = yield* waitForPrompt(
            captureB,
            "Chaos: you were just created",
            remoteHomeThread,
          );
          assert.equal(greetingPrompt.threadId, remoteHomeThread);
          assert.isFalse(
            promptSeen(captureH, "Chaos: you were just created"),
            "the first greeting must execute on B, not on H",
          );
          yield* waitForDone(captureB, "Chaos: you were just created", remoteHomeThread);
          const remoteKickoff = yield* waitUntil("remote bot kickoff delivered on B", () => {
            const rows = queryRows<{ readonly kickoff_status: string | null }>(
              botsDbPath(dirB),
              "SELECT kickoff_status FROM bots WHERE bot_id = ?",
              [remoteBotId],
            );
            return rows[0]?.kickoff_status === "delivered" ? rows[0] : null;
          });
          assert.equal(remoteKickoff.kickoff_status, "delivered");
          const firstGreeting = yield* waitUntil("remote bot first greeting accepted on H", () => {
            const row = queryRows<{
              readonly authority: string;
              readonly target_environment_id: string;
              readonly status: string;
            }>(
              botsDbPath(dirH),
              "SELECT authority, target_environment_id, status FROM bot_outbox_actions WHERE bot_id = ? AND command_type = 'first.greeting'",
              [remoteBotId],
            )[0];
            return row !== undefined && ["accepted", "completed"].includes(String(row.status))
              ? row
              : null;
          });
          assert.equal(firstGreeting.authority, "home");
          assert.equal(firstGreeting.target_environment_id, envB);
          yield* note(
            `scenario 8: created bot ${remoteBotId} on H with defaultMachine B; active on B thread ${remoteHomeThread} and first greeting ran on B`,
          );

          assert.isTrue(procH.child.exitCode === null);
          assert.isTrue(procB.child.exitCode === null);
          assert.isTrue(procW.child.exitCode === null);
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
