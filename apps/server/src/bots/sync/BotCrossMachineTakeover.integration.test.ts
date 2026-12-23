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
import {
  BotWsRpcGroup,
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_VERSION,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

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

const spawnServer = (label: string, baseDir: string, port: number): Promise<ServerHandle> =>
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
        env: serverEnv(),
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
  readonly privateKey: NodeCrypto.KeyObject;
}

const sha256HexText = (text: string): string =>
  NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");

const mintPeerLinkSession = async (
  origin: string,
  pairingCode: string,
): Promise<TestPeerSession> => {
  const redirectUri = "http://127.0.0.1/t3code-peer-link";
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const peerGrantPublicKey = publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64url");
  const peerEnvironmentId = "takeover-proof-peer";
  const registered = await jsonRequest(`${origin}/oauth/mcp/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "takeover-proof-peer",
      redirect_uris: [redirectUri],
      software_id: "t3code-peer-link",
      peer_environment_id: peerEnvironmentId,
      peer_grant_public_key: peerGrantPublicKey,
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
  return { token: accessToken, peerEnvironmentId, privateKey };
};

const signTestGrant = (session: TestPeerSession, body: Record<string, unknown>): string => {
  const targetMachineId = String(body["targetMachineId"] ?? "");
  const botId = String(body["botId"] ?? "");
  const epoch = Number(body["expectedEpoch"] ?? 0);
  const commandId = String(body["commandId"] ?? "");
  const text = String(body["text"] ?? "");
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      purpose: "execute-turn",
      issuer: session.peerEnvironmentId,
      targetMachineId,
      botId,
      epoch,
      switchId: "takeover-proof-switch",
      expiresAt: 4_102_444_800_000,
      commandId,
      textSha256: sha256HexText(text),
    }),
    "utf8",
  ).toString("base64url");
  const signature = NodeCrypto.sign(
    null,
    Buffer.from(payload, "utf8"),
    session.privateKey,
  ).toString("base64url");
  return `${payload}.${signature}`;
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
      bearer === undefined ? body : { ...body, grant: signTestGrant(bearer, body) },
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
        const spawnTracked = (label: string, baseDir: string, port: number) =>
          tryPromise(async () => {
            const handle = await spawnServer(label, baseDir, port);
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
          );
          yield* note(
            `move H->A epoch 1->2 active on A with 0 automations, transferred wait and home files`,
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

          const mirrorA = queryRows<MirrorRow>(
            botsDbPath(dirH),
            "SELECT role, text, environment_id, thread_id, command_id FROM bot_chat_history_segments WHERE chat_id = ? AND environment_id = ? ORDER BY origin_seq",
            [homeChatId, envA],
          );
          assert.equal(mirrorA.length, 2);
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
            [homeChatId, botId],
          ).find((row) => row.status === "ready" && row.is_current === 1);
          assert.ok(bindingA, "A has no ready Home chat binding");
          assert.equal(bindingA.thread_id, aUser.thread_id);
          assert.equal(aUser.thread_id, aAssistant.thread_id);
          yield* note(
            `Turn 1 via H ran native devReplay on A pid=${procA.pid} thread=${aUser.thread_id} run=${runId1}; H mirror ingested ${mirrorA.length} events`,
          );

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
          yield* note(
            `move A->B epoch 2->3 active on B pid=${procB.pid} thread=${bindingB.thread_id} with files, wait, ready binding and 0 automations; A revoked`,
          );

          assert.isTrue(procA.child.kill("SIGKILL"));
          const exitA = yield* tryPromise(() => procA.exited);
          assert.equal(exitA.signal, "SIGKILL");
          yield* note(
            `SIGKILL A pid=${procA.pid} port=${portA} exit signal=${String(exitA.signal)}`,
          );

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
            [homeChatId],
          );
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
          assert.ok(mirrorFromB.every((row) => row.thread_id === bindingB.thread_id));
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
          assert.equal(missingGrant.status, 403);
          assert.equal(
            parseJson("missing-grant execute-turn", missingGrant.text)["error"],
            "grant_required",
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
          assert.equal(invalidGrant.status, 403);
          assert.equal(
            parseJson("invalid-grant execute-turn", invalidGrant.text)["error"],
            "grant_invalid",
          );

          const stateA2After = queryRows<CoordinatorRow>(
            botsDbPath(dirA),
            "SELECT active_machine_id, active_epoch, status, pending_switch_id FROM bot_coordinator_state WHERE bot_id = ?",
            [botId],
          )[0];
          assert.deepEqual(stateA2After, stateA2);
          yield* note(
            `restarted A pid=${procA2.pid} kept revoked state; expectedEpoch 2 and expectedEpoch 3 both answered HTTP 409 coordinator_not_active`,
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
