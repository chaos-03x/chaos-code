// oxlint-disable effecttsgo/node-builtin-import -- the cross-machine proof serves the real switch handler from two Node servers, spawns a separate receiver process, and hashes file bytes.
import * as NodeBuffer from "node:buffer";
import * as NodeChildProcess from "node:child_process";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as Coordinator from "./BotCoordinatorSwitch.ts";
import * as Home from "./BotHomeSnapshot.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";

const BOT_ID = "bot-cross-machine-switch";

class PeerServerError extends Schema.TaggedError<PeerServerError>()("PeerServerError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return `Bot switch peer server failed: ${this.reason}`;
  }
}

interface SwitchEnv {
  readonly root: string;
  readonly dirH: string;
  readonly dirA: string;
  readonly dirB: string;
  readonly dbH: string;
}

type TransferBehavior = "healthy" | "http_500" | "corrupt_blob" | "wrong_digest";

interface MutableProbeCapabilities {
  modelAvailable: boolean;
  repoMapped: boolean;
  availableTools: ReadonlyArray<string>;
  authValid: boolean;
}

interface PeerServerMode {
  readonly probe: MutableProbeCapabilities;
  transfer: TransferBehavior;
  revokeCalls: number;
  commitCalls: number;
  abortCalls: number;
  revokeLegacyAck: boolean;
  /** Home authority ids the peer was told about, in request order. */
  readonly homeMachineIds: Array<string | undefined>;
  readonly revokeHomeMachineIds: Array<string | undefined>;
}

interface PeerServerHandle {
  readonly machineId: string;
  readonly url: string;
  readonly mode: PeerServerMode;
  readonly close: () => Promise<void>;
}

type HostServices =
  | Coordinator.BotCoordinatorSwitch
  | Home.BotHomeSnapshot
  | BotPersistence.BotDatabase
  | BotRepository.BotRepository
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope;

const hostLayer = (env: SwitchEnv, transport: Coordinator.BotSwitchPeerTransport) => {
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: env.dirH,
    dbPath: env.dbH,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  return Layer.mergeAll(
    Home.layer(`${env.dirH}/home`),
    Coordinator.layerWithOptions({
      peerTransport: transport,
      localMachineId: "machine-H",
    }),
    BotRepository.layer.pipe(Layer.provide(database)),
    database,
  ).pipe(
    Layer.provideMerge(NodeSqliteClient.layer({ filename: env.dbH })),
    Layer.provide(NodeServices.layer),
  );
};

const withSwitchEnv = <A, E>(
  use: (
    env: SwitchEnv,
    context: {
      readonly peers: Map<string, string>;
      readonly transport: Coordinator.BotSwitchPeerTransport;
    },
  ) => Effect.Effect<A, E, HostServices>,
): Effect.Effect<
  A,
  | E
  | PlatformError.PlatformError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | BotPersistence.BotMigrationError
  | SqlError.SqlError,
  never
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-switch-http-" });
    const env: SwitchEnv = {
      root,
      dirH: path.join(root, "H"),
      dirA: path.join(root, "A"),
      dirB: path.join(root, "B"),
      dbH: path.join(root, "H", "bots.sqlite"),
    };
    yield* fs.makeDirectory(env.dirH, { recursive: true });
    yield* fs.makeDirectory(env.dirA, { recursive: true });
    yield* fs.makeDirectory(env.dirB, { recursive: true });
    const peers = new Map<string, string>();
    const transport = Coordinator.createHttpBotSwitchPeerTransport({
      resolveBaseUrl: (machineId) => peers.get(machineId),
      timeoutMs: 5000,
    });
    return yield* use(env, { peers, transport }).pipe(
      Effect.provide(hostLayer(env, transport)),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Home.makeSnapshotTreeWritable(root);
          yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const freshMode = (
  overrides: Partial<Home.BotSwitchPeerProbeCapabilities> = {},
): PeerServerMode => ({
  probe: {
    modelAvailable: true,
    repoMapped: true,
    availableTools: ["read_file", "write_file", "terminal"],
    authValid: true,
    ...overrides,
  },
  transfer: "healthy",
  revokeCalls: 0,
  commitCalls: 0,
  abortCalls: 0,
  revokeLegacyAck: false,
  homeMachineIds: [],
  revokeHomeMachineIds: [],
});

const startPeerServer = (input: {
  readonly machineId: string;
  readonly stateDir: string;
  readonly mode: PeerServerMode;
  readonly revokeLocalCoordinator?: boolean;
}): Effect.Effect<PeerServerHandle, PeerServerError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const prepared = new Map<
        string,
        {
          readonly botId: string;
          readonly targetMachineId: string;
          readonly expectedEpoch: number;
          readonly snapshotDigest: string;
          readonly materializedDir: string;
          readonly verifiedFiles: number;
          readonly leaseExpiresAt: number;
        }
      >();
      const handler = Home.createBotSwitchPeerHttpHandler({
        machineId: input.machineId,
        snapshotTarget: { stateDir: input.stateDir },
        probeLocalCapabilities: () => Effect.succeed(input.mode.probe),
        prepareLocalCoordinator: (request) =>
          Effect.sync(() => {
            input.mode.homeMachineIds.push(request.homeMachineId);
            const existing = prepared.get(request.switchId);
            if (
              existing !== undefined &&
              existing.snapshotDigest !== request.transfer.snapshotDigest
            ) {
              throw new Home.BotSwitchPeerError({
                machineId: input.machineId,
                operation: "prepareLocalCoordinator",
                reason: "switchId already exists with a different snapshot digest",
                code: "snapshot_digest_mismatch",
              });
            }
            if (existing === undefined) {
              prepared.set(request.switchId, {
                botId: request.botId,
                targetMachineId: request.machineId,
                expectedEpoch: request.expectedNewEpoch,
                snapshotDigest: request.transfer.snapshotDigest,
                materializedDir: request.transfer.materializedDir,
                verifiedFiles: request.transfer.verifiedFiles,
                leaseExpiresAt: request.leaseExpiresAt,
              });
            }
            const stored = prepared.get(request.switchId)!;
            return {
              prepared: true as const,
              snapshotDigest: stored.snapshotDigest,
              materializedDir: stored.materializedDir,
              verifiedFiles: stored.verifiedFiles,
              leaseExpiresAt: stored.leaseExpiresAt,
            };
          }),
        commitLocalCoordinator: (request) =>
          Effect.gen(function* () {
            input.mode.homeMachineIds.push(request.homeMachineId);
            const stored = prepared.get(request.switchId);
            if (stored === undefined) {
              return yield* new Home.BotSwitchPeerError({
                machineId: input.machineId,
                operation: "commitLocalCoordinator",
                reason: "switch was never prepared",
                code: "activation_not_prepared",
              });
            }
            if (stored.snapshotDigest !== request.snapshotDigest) {
              return yield* new Home.BotSwitchPeerError({
                machineId: input.machineId,
                operation: "commitLocalCoordinator",
                reason: "snapshot digest does not match the prepared switch",
                code: "snapshot_digest_mismatch",
              });
            }
            input.mode.commitCalls += 1;
            return {
              activated: true as const,
              homeChatId: `home:${request.botId}`,
              homeThreadId: `thread:${request.botId}`,
              snapshotDigest: stored.snapshotDigest,
              materializedDir: stored.materializedDir,
              verifiedFiles: stored.verifiedFiles,
              leaseExpiresAt: stored.leaseExpiresAt,
              ready: true,
              activeSessionBindings: 1,
            };
          }),
        abortLocalCoordinator: (request) =>
          Effect.sync(() => {
            prepared.delete(request.switchId);
            input.mode.abortCalls += 1;
            return { aborted: true as const, clearedCoordinator: true };
          }),
        demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
        restoreSourceSchedules: () => Effect.void,
        ...(input.revokeLocalCoordinator === false
          ? {}
          : {
              revokeLocalCoordinator: (request) =>
                Effect.sync(() => {
                  input.mode.revokeCalls += 1;
                  input.mode.revokeHomeMachineIds.push(request.homeMachineId);
                }),
            }),
      });
      return yield* Effect.tryPromise({
        try: () => listen(input.machineId, input.mode, handler),
        catch: (cause) =>
          new PeerServerError({ reason: cause instanceof Error ? cause.message : String(cause) }),
      });
    }),
    (handle) => Effect.promise(() => handle.close()),
  );

const listen = (
  machineId: string,
  mode: PeerServerMode,
  handler: Home.BotSwitchPeerHttpHandler,
  peerEnvironmentId = "machine-A",
): Promise<PeerServerHandle> =>
  new Promise((resolve, reject) => {
    const server = NodeHttp.createServer((request, response) => {
      const chunks: Array<NodeBuffer.Buffer> = [];
      request.on("data", (chunk: NodeBuffer.Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const raw = NodeBuffer.Buffer.concat(chunks).toString("utf8");
        const requestPath = request.url ?? "/";
        const headers = Object.fromEntries(
          Object.entries(request.headers).map(([key, value]) => [
            key.toLowerCase(),
            Array.isArray(value) ? value[0] : value,
          ]),
        );
        if (requestPath === Home.BOT_SWITCH_REVOKE_PATH && mode.revokeLegacyAck) {
          response.statusCode = 200;
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ revoked: true }));
          return;
        }
        if (requestPath === Home.BOT_SWITCH_TRANSFER_PATH && mode.transfer === "http_500") {
          response.statusCode = 500;
          response.setHeader("content-type", "text/plain");
          response.end("transfer exploded");
          return;
        }
        if (requestPath === Home.BOT_SWITCH_TRANSFER_PATH && mode.transfer === "wrong_digest") {
          response.statusCode = 200;
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              snapshotDigest: "0".repeat(64),
              materializedDir: "/nonexistent/lying-digest",
              verifiedFiles: 1,
            }),
          );
          return;
        }
        let body = raw;
        if (requestPath === Home.BOT_SWITCH_TRANSFER_PATH && mode.transfer === "corrupt_blob") {
          const parsed = JSON.parse(raw) as {
            manifest?: { files?: ReadonlyArray<{ sha256: string }> };
            blobs?: Record<string, string>;
          };
          const sha256 = parsed.manifest?.files?.[0]?.sha256;
          if (sha256 !== undefined && parsed.blobs !== undefined) {
            parsed.blobs[sha256] = "base64:AA==";
          }
          body = JSON.stringify(parsed);
        }
        // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- the Node HTTP callback runs outside any Effect fiber; this is the transport boundary under test.
        void Effect.runPromise(
          Effect.provide(
            handler({
              method: request.method ?? "GET",
              path: requestPath,
              headers,
              body,
              authenticatedPeer: {
                sessionId: "test-peer-session",
                label: "test peer",
                peerEnvironmentId,
              },
            }),
            NodeServices.layer,
          ),
        )
          .then((answer) => {
            response.statusCode = answer.status;
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify(answer.body));
          })
          .catch((cause: unknown) => {
            response.statusCode = 500;
            response.end(cause instanceof Error ? cause.message : String(cause));
          });
      });
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error(`${machineId} did not bind a TCP port`));
        return;
      }
      let closed = false;
      resolve({
        machineId,
        url: `http://127.0.0.1:${address.port}`,
        mode,
        close: async () => {
          if (closed) return;
          closed = true;
          await new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          });
        },
      });
    });
  });

const serverDir = NodePath.resolve(NodePath.dirname(new URL(import.meta.url).pathname), "../../..");

/**
 * A receiver in its own Node process: same handler, its own data directory, and no shared
 * memory with H. The parent only reaches it over loopback HTTP and reads its files from disk.
 */
const peerProcessScript = String.raw`
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeUrl from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";

const homeModule = await import(
  NodeUrl.pathToFileURL(NodePath.join(process.cwd(), "src/bots/sync/BotHomeSnapshot.ts")).href
);
const stateDir = process.env.PEER_STATE_DIR;
const machineId = process.env.PEER_MACHINE_ID;
const prepared = new Map();
const handler = homeModule.createBotSwitchPeerHttpHandler({
  machineId,
  snapshotTarget: { stateDir },
  probeLocalCapabilities: () =>
    Effect.succeed({
      modelAvailable: true,
      repoMapped: true,
      availableTools: ["read_file", "write_file"],
      authValid: true,
    }),
  prepareLocalCoordinator: (input) =>
    Effect.sync(() => {
      if (!prepared.has(input.switchId)) {
        prepared.set(input.switchId, {
          snapshotDigest: input.transfer.snapshotDigest,
          materializedDir: input.transfer.materializedDir,
          verifiedFiles: input.transfer.verifiedFiles,
          leaseExpiresAt: input.leaseExpiresAt,
        });
      }
      const stored = prepared.get(input.switchId);
      return {
        prepared: true,
        snapshotDigest: stored.snapshotDigest,
        materializedDir: stored.materializedDir,
        verifiedFiles: stored.verifiedFiles,
        leaseExpiresAt: stored.leaseExpiresAt,
      };
    }),
  commitLocalCoordinator: (input) =>
    Effect.sync(() => {
      const stored = prepared.get(input.switchId);
      if (stored === undefined || stored.snapshotDigest !== input.snapshotDigest) {
        return { activated: false };
      }
      return {
        activated: true,
        homeChatId: "home:" + input.botId,
        homeThreadId: "thread:" + input.botId,
        snapshotDigest: stored.snapshotDigest,
        materializedDir: stored.materializedDir,
        verifiedFiles: stored.verifiedFiles,
        leaseExpiresAt: stored.leaseExpiresAt,
        ready: true,
        activeSessionBindings: 1,
      };
    }),
  abortLocalCoordinator: (input) =>
    Effect.sync(() => {
      prepared.delete(input.switchId);
      return { aborted: true, clearedCoordinator: true };
    }),
  demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
  restoreSourceSchedules: () => Effect.void,
});

const server = NodeHttp.createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([key, value]) => [
        key.toLowerCase(),
        Array.isArray(value) ? value[0] : value,
      ]),
    );
    void Effect.runPromise(
      Effect.provide(
        handler({
          method: request.method ?? "GET",
          path: request.url ?? "/",
          headers,
          body: Buffer.concat(chunks).toString("utf8"),
          authenticatedPeer: {
            sessionId: "test-peer-session",
            label: "test peer",
            peerEnvironmentId: "machine-A",
          },
        }),
        NodeServices.layer,
      ),
    )
      .then((answer) => {
        response.statusCode = answer.status;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(answer.body));
      })
      .catch((cause) => {
        response.statusCode = 500;
        response.end(cause instanceof Error ? cause.message : String(cause));
      });
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
process.stdout.write(JSON.stringify({ port: address.port }) + "\n");
process.on("SIGTERM", () => {
  server.close();
  process.exit(0);
});
`;

interface PeerProcessHandle {
  readonly url: string;
  readonly pid: number | undefined;
  readonly kill: () => Promise<void>;
}

const spawnPeerProcess = (input: {
  readonly machineId: string;
  readonly stateDir: string;
}): Promise<PeerProcessHandle> =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      process.execPath,
      ["--experimental-strip-types", "--input-type=module", "-e", peerProcessScript],
      {
        cwd: serverDir,
        env: {
          ...process.env,
          PEER_MACHINE_ID: input.machineId,
          PEER_STATE_DIR: input.stateDir,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const stdout = child.stdout;
    const stderr = child.stderr;
    if (stdout === null || stderr === null) {
      reject(new PeerServerError({ reason: "peer process stdio was not piped" }));
      return;
    }
    let buffered = "";
    let stderrText = "";
    let settled = false;
    const exited = new Promise<number | null>((done) => {
      child.once("exit", (code) => done(code));
    });
    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      reject(new PeerServerError({ reason }));
    };
    stderr.on("data", (chunk: NodeBuffer.Buffer) => {
      stderrText += chunk.toString();
    });
    child.once("error", (error: Error) => fail(`spawn failed: ${error.message}`));
    void exited.then((code) => fail(`exited with code ${String(code)}. stderr: ${stderrText}`));
    stdout.on("data", (chunk: NodeBuffer.Buffer) => {
      buffered += chunk.toString();
      const newline = buffered.indexOf("\n");
      if (settled || newline === -1) return;
      let port: number;
      try {
        port = Number((JSON.parse(buffered.slice(0, newline)) as { port: number }).port);
      } catch {
        fail(`unreadable readiness line. stderr: ${stderrText}`);
        return;
      }
      settled = true;
      resolve({
        url: `http://127.0.0.1:${port}`,
        pid: child.pid,
        kill: async () => {
          if (child.exitCode !== null || child.signalCode !== null) return;
          child.kill("SIGTERM");
          await exited;
        },
      });
    });
  });

const startPeerProcess = (input: {
  readonly machineId: string;
  readonly stateDir: string;
}): Effect.Effect<PeerProcessHandle, PeerServerError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => spawnPeerProcess(input),
      catch: (cause) =>
        new PeerServerError({ reason: cause instanceof Error ? cause.message : String(cause) }),
    }),
    (handle) => Effect.promise(() => handle.kill()),
  );

const seedHome = Effect.gen(function* () {
  const repo = yield* BotRepository.BotRepository;
  const home = yield* Home.BotHomeSnapshot;
  yield* repo.createBot({ botId: BOT_ID, name: "Cross Machine Switch" });
  yield* home.syncFile(BOT_ID, "SOUL.md", "# Soul from H\n");
  yield* home.syncFile(BOT_ID, "MEMORY.md", "# Memory from H\n");
  yield* home.syncFile(BOT_ID, "skills/demo/SKILL.md", "---\nname: demo\n---\n");
  yield* home.syncFile(BOT_ID, "assets/pixels.bin", new Uint8Array([0, 255, 1, 254, 0, 128]));
});

const readText = (target: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFileString(target);
  });

const requestRows = (
  clientRequestId: string,
): Effect.Effect<
  ReadonlyArray<{ readonly status: string; readonly resultId: string | null }>,
  SqlError.SqlError,
  SqlClient.SqlClient
> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql<{ readonly status: string; readonly result_id: string | null }>`
      SELECT status, result_id
      FROM bot_requests
      WHERE client_request_id = ${clientRequestId}
    `.pipe(
      Effect.map((rows) => rows.map((row) => ({ status: row.status, resultId: row.result_id }))),
    ),
  );

const activeMachine = (botId: string) =>
  Effect.gen(function* () {
    const coordinator = yield* Coordinator.BotCoordinatorSwitch;
    return Option.getOrThrow(yield* coordinator.getCoordinatorState(botId));
  });

const preflightProbe = (): Coordinator.PreflightProbe => ({
  connected: true,
  modelAvailable: true,
  repoMapped: true,
  requiredTools: [],
  availableTools: [],
  authValid: true,
});

it.effect(
  "C03: unreachable and capability-failing targets fail preflight and leave machine A active at epoch 1",
  () =>
    withSwitchEnv((env, { peers }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        const homeDigest = (yield* home.exportSnapshotManifest(BOT_ID)).manifestDigest;

        peers.set("machine-B", "http://127.0.0.1:1");
        const unreachable = yield* coordinator
          .moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-B",
            switchId: "switch-c03-unreachable",
            clientRequestId: "move-c03",
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(unreachable._tag, "BotPreflightFailedError");
        if (unreachable._tag === "BotPreflightFailedError") {
          assert.isTrue(unreachable.failures.includes("peer_unreachable"));
        }
        const afterUnreachable = yield* activeMachine(BOT_ID);
        assert.equal(afterUnreachable.status, "active");
        assert.equal(afterUnreachable.activeMachineId, "machine-A");
        assert.equal(afterUnreachable.activeEpoch, 1);
        assert.isNull(afterUnreachable.pendingSwitchId);
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-c03-unreachable")));
        assert.deepStrictEqual(yield* requestRows("move-c03"), []);
        assert.equal((yield* home.exportSnapshotManifest(BOT_ID)).manifestDigest, homeDigest);

        const modeB = freshMode({ modelAvailable: false });
        const serverB = yield* startPeerServer({
          machineId: "machine-B",
          stateDir: env.dirB,
          mode: modeB,
        });
        peers.set("machine-B", serverB.url);
        const capabilityFailing = yield* coordinator
          .moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-B",
            switchId: "switch-c03-capability",
            clientRequestId: "move-c03",
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(capabilityFailing._tag, "BotPreflightFailedError");
        if (capabilityFailing._tag === "BotPreflightFailedError") {
          assert.isTrue(capabilityFailing.failures.includes("model"));
          assert.isFalse(capabilityFailing.failures.includes("connectivity"));
        }
        const afterCapability = yield* activeMachine(BOT_ID);
        assert.equal(afterCapability.status, "active");
        assert.equal(afterCapability.activeMachineId, "machine-A");
        assert.equal(afterCapability.activeEpoch, 1);
        assert.isNull(afterCapability.pendingSwitchId);
        assert.deepStrictEqual(yield* requestRows("move-c03"), []);
        assert.isFalse(yield* fs.exists(`${env.dirB}/snapshots`), "nothing reached machine B");

        // A rejected attempt releases its idempotency key, so fixing the target lets it proceed.
        modeB.probe.modelAvailable = true;
        const moved = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-c03-success",
          clientRequestId: "move-c03",
          homeSnapshot: home,
        });
        assert.isFalse(moved.replayed);
        assert.equal(moved.state.activeMachineId, "machine-B");
        assert.equal(moved.state.activeEpoch, 2);
        const ledger = yield* requestRows("move-c03");
        assert.deepStrictEqual(
          ledger.map((row) => row.status),
          ["completed"],
        );
        assert.equal(ledger[0]?.resultId, "switch-c03-success");
      }),
    ),
);

it.effect(
  "mid-transfer HTTP and digest failures roll machine A back to active at epoch 1 before any commit",
  () =>
    withSwitchEnv((env, { peers }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        const modeB = freshMode();
        const serverB = yield* startPeerServer({
          machineId: "machine-B",
          stateDir: env.dirB,
          mode: modeB,
        });
        peers.set("machine-B", serverB.url);

        modeB.transfer = "http_500";
        const httpFailure = yield* coordinator
          .moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-B",
            switchId: "switch-mid-http",
            clientRequestId: "move-mid",
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(httpFailure._tag, "BotSwitchPeerError");
        const afterHttp = yield* activeMachine(BOT_ID);
        assert.equal(afterHttp.status, "active");
        assert.equal(afterHttp.activeMachineId, "machine-A");
        assert.equal(afterHttp.activeEpoch, 1);
        assert.isNull(afterHttp.pendingSwitchId);
        const failedSwitch = Option.getOrThrow(yield* coordinator.getSwitch("switch-mid-http"));
        assert.equal(failedSwitch.status, "failed");
        assert.isNull(failedSwitch.newEpoch);
        assert.deepStrictEqual(yield* requestRows("move-mid"), []);
        assert.isFalse(yield* fs.exists(`${env.dirB}/snapshots`));

        modeB.transfer = "corrupt_blob";
        const digestFailure = yield* coordinator
          .moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-B",
            switchId: "switch-mid-digest",
            clientRequestId: "move-mid",
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(digestFailure._tag, "BotSwitchPeerError");
        const afterDigest = yield* activeMachine(BOT_ID);
        assert.equal(afterDigest.status, "active");
        assert.equal(afterDigest.activeMachineId, "machine-A");
        assert.equal(afterDigest.activeEpoch, 1);
        assert.isNull(afterDigest.pendingSwitchId);
        const digestSwitch = Option.getOrThrow(yield* coordinator.getSwitch("switch-mid-digest"));
        assert.equal(digestSwitch.status, "failed");
        assert.deepStrictEqual(yield* requestRows("move-mid"), []);
        assert.isFalse(
          yield* fs.exists(`${env.dirB}/snapshots`),
          "a corrupted transfer materialized nothing",
        );

        modeB.transfer = "wrong_digest";
        const lyingDigest = yield* coordinator
          .moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-B",
            switchId: "switch-mid-wrong-digest",
            clientRequestId: "move-mid",
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(lyingDigest._tag, "BotSwitchPeerError");
        if (lyingDigest._tag === "BotSwitchPeerError") {
          assert.equal(lyingDigest.operation, "verifySnapshotDigest");
        }
        const afterLyingDigest = yield* activeMachine(BOT_ID);
        assert.equal(afterLyingDigest.status, "active");
        assert.equal(afterLyingDigest.activeMachineId, "machine-A");
        assert.equal(afterLyingDigest.activeEpoch, 1);
        assert.isNull(afterLyingDigest.pendingSwitchId);
        const lyingSwitch = Option.getOrThrow(
          yield* coordinator.getSwitch("switch-mid-wrong-digest"),
        );
        assert.equal(lyingSwitch.status, "failed");
        assert.deepStrictEqual(yield* requestRows("move-mid"), []);
        assert.isFalse(yield* fs.exists(`${env.dirB}/snapshots`));

        modeB.transfer = "healthy";
        const moved = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-mid-healthy",
          clientRequestId: "move-mid",
          homeSnapshot: home,
        });
        assert.equal(moved.state.activeMachineId, "machine-B");
        assert.equal(moved.state.activeEpoch, 2);
        assert.equal(moved.verifiedFiles, 4);
      }),
    ),
);

it.effect(
  "happy path: B verifies the transferred bundle over HTTP, returns its own digest, and serves read-only Home files",
  () =>
    withSwitchEnv((env, { peers }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        const modeA = freshMode();
        const serverA = yield* startPeerServer({
          machineId: "machine-A",
          stateDir: env.dirA,
          mode: modeA,
        });
        const modeB = freshMode();
        const serverB = yield* startPeerServer({
          machineId: "machine-B",
          stateDir: env.dirB,
          mode: modeB,
        });
        peers.set("machine-A", serverA.url);
        peers.set("machine-B", serverB.url);
        const manifest = yield* home.exportSnapshotManifest(BOT_ID);

        const moved = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-happy",
          clientRequestId: "move-happy",
          requiredTools: ["read_file"],
          homeSnapshot: home,
        });
        assert.isFalse(moved.replayed);
        assert.equal(moved.fromMachineId, "machine-A");
        assert.equal(moved.toMachineId, "machine-B");
        assert.equal(moved.expectedEpoch, 1);
        assert.equal(moved.newEpoch, 2);
        assert.equal(moved.snapshotDigest, manifest.manifestDigest);
        assert.equal(moved.verifiedFiles, 4);
        assert.isTrue(moved.revokedSource);
        assert.equal(modeA.revokeCalls, 1);
        assert.equal(moved.state.status, "active");
        assert.equal(moved.state.activeMachineId, "machine-B");
        assert.equal(moved.state.activeEpoch, 2);
        assert.isNull(moved.state.pendingSwitchId);
        assert.isTrue(moved.materializedDir.startsWith(`${env.dirB}/snapshots/${BOT_ID}/`));

        const snapshotSwitch = Option.getOrThrow(yield* coordinator.getSwitch("switch-happy"));
        assert.equal(snapshotSwitch.status, "ready");
        assert.equal(snapshotSwitch.newEpoch, 2);
        assert.equal(snapshotSwitch.snapshotDigest, manifest.manifestDigest);

        assert.equal(
          yield* readText(path.join(moved.materializedDir, "SOUL.md")),
          "# Soul from H\n",
        );
        assert.equal(
          yield* readText(path.join(moved.materializedDir, "MEMORY.md")),
          "# Memory from H\n",
        );
        assert.equal(
          yield* readText(path.join(moved.materializedDir, "skills", "demo", "SKILL.md")),
          "---\nname: demo\n---\n",
        );
        const binary = yield* fs.readFile(path.join(moved.materializedDir, "assets", "pixels.bin"));
        assert.deepStrictEqual([...binary], [0, 255, 1, 254, 0, 128]);
        assert.equal(
          (yield* fs.stat(path.join(moved.materializedDir, "SOUL.md"))).mode & 0o777,
          0o444,
        );
        assert.equal((yield* fs.stat(moved.materializedDir)).mode & 0o777, 0o555);
        assert.equal(
          (yield* fs.stat(path.join(moved.materializedDir, "skills", "demo"))).mode & 0o777,
          0o555,
        );
        assert.equal(
          yield* fs.readLink(path.join(env.dirB, "snapshots", BOT_ID, "current")),
          path.basename(moved.materializedDir),
        );

        const replay = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-happy-retry",
          clientRequestId: "move-happy",
          requiredTools: ["read_file"],
          homeSnapshot: home,
        });
        assert.isTrue(replay.replayed);
        assert.equal(replay.switchId, "switch-happy");
        assert.equal(replay.newEpoch, 2);
        assert.equal((yield* activeMachine(BOT_ID)).activeEpoch, 2);
        assert.isTrue(Option.isNone(yield* coordinator.getSwitch("switch-happy-retry")));
        assert.equal(modeA.revokeCalls, 1, "a replay revokes nothing again");

        const reusedKey = yield* coordinator
          .moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-C",
            switchId: "switch-happy-other",
            clientRequestId: "move-happy",
            homeSnapshot: home,
          })
          .pipe(Effect.flip);
        assert.equal(reusedKey._tag, "BotSwitchConflictError");

        // The old coordinator machine is gone; B's materialized Home is all the new machine needs.
        yield* Effect.promise(() => serverA.close());
        assert.equal(
          yield* readText(path.join(moved.materializedDir, "SOUL.md")),
          "# Soul from H\n",
        );
        const dispatch = yield* coordinator.dispatchAction(BOT_ID, "dispatch-B-1", "machine-B", 2, {
          kind: "reply",
        });
        assert.equal(dispatch.epoch, 2);
        yield* coordinator.assertCoordinatorAuthorized(BOT_ID, "machine-B", 2);

        const cancelledAfterCommit = yield* coordinator
          .cancelSwitch(BOT_ID, "switch-happy")
          .pipe(Effect.flip);
        assert.equal(cancelledAfterCommit._tag, "BotSwitchIllegalStateError");
        const rolledBackAfterReady = yield* coordinator
          .rollbackSwitch(BOT_ID, "switch-happy", "machine-A")
          .pipe(Effect.flip);
        assert.equal(rolledBackAfterReady._tag, "BotSwitchIllegalStateError");
      }),
    ),
);

it.effect(
  "a round trip A→B→A and A→B→C keeps the recorded Home authority instead of the sender identity",
  () =>
    withSwitchEnv((env, { peers }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        const pendingAt = "2026-01-01T00:00:00.000Z";
        yield* sql`
          INSERT INTO bot_outbox_actions (
            action_id, idempotency_key, target_environment_id, command_type, payload_json,
            payload_digest, bot_id, bot_epoch, status, created_at, updated_at
          )
          VALUES
            ('first-greeting:round-trip', 'first-greeting:round-trip',
              'machine-A', 'first.greeting', '{}', 'digest-round-greeting',
              ${BOT_ID}, 1, 'pending', ${pendingAt}, ${pendingAt}),
            ('worker-report:round-trip', 'worker-report:round-trip',
              'machine-A', 'worker.report', '{}', 'digest-round-report',
              ${BOT_ID}, 1, 'pending', ${pendingAt}, ${pendingAt})
        `;
        const modeA = freshMode();
        const modeB = freshMode();
        const modeC = freshMode();
        const serverA = yield* startPeerServer({
          machineId: "machine-A",
          stateDir: env.dirA,
          mode: modeA,
        });
        const serverB = yield* startPeerServer({
          machineId: "machine-B",
          stateDir: env.dirB,
          mode: modeB,
        });
        const dirC = path.join(env.root, "C");
        yield* fs.makeDirectory(dirC, { recursive: true });
        const serverC = yield* startPeerServer({
          machineId: "machine-C",
          stateDir: dirC,
          mode: modeC,
        });
        peers.set("machine-A", serverA.url);
        peers.set("machine-B", serverB.url);
        peers.set("machine-C", serverC.url);

        // A→B: this machine is the original Home, and registerCoordinator records no Home
        // authority for it, so the fallback (its own environment id) travels with the request.
        const toB = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-round-trip-1",
          homeSnapshot: home,
        });
        assert.equal(toB.state.activeMachineId, "machine-B");
        assert.deepStrictEqual(modeB.homeMachineIds, ["machine-H", "machine-H"]);
        assert.deepStrictEqual(modeA.revokeHomeMachineIds, ["machine-H"]);
        const wakeRows = yield* sql<{
          readonly action_id: string;
          readonly status: string;
          readonly last_error: string | null;
        }>`
          SELECT action_id, status, last_error
          FROM bot_outbox_actions
          WHERE bot_id = ${BOT_ID}
            AND command_type IN ('first.greeting', 'worker.report')
          ORDER BY action_id ASC
        `;
        assert.equal(wakeRows.length, 2);
        for (const row of wakeRows) {
          assert.equal(row.status, "cancelled");
          assert.include(row.last_error ?? "", "machine-B");
        }
        const stuckRows = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count
          FROM bot_outbox_actions
          WHERE bot_id = ${BOT_ID}
            AND status IN ('pending', 'frozen_unknown')
        `;
        assert.equal(Number(stuckRows[0]?.count ?? 0), 0);

        // B→A: the source is now B, but the Home authority recorded for this bot is still the
        // original Home; a relayed switch must never record the relay as Home.
        const backToA = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-A",
          switchId: "switch-round-trip-2",
          homeSnapshot: home,
        });
        assert.equal(backToA.state.activeMachineId, "machine-A");
        assert.deepStrictEqual(modeA.homeMachineIds, ["machine-H", "machine-H"]);
        assert.deepStrictEqual(modeB.revokeHomeMachineIds, ["machine-H"]);

        // A→B→C: once a Home authority is recorded on the source store, that recorded value is
        // what travels. The local identity must not overwrite it.
        yield* sql`
          UPDATE bot_coordinator_state
          SET home_machine_id = 'machine-original-home'
          WHERE bot_id = ${BOT_ID}
        `;
        yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-round-trip-3",
          homeSnapshot: home,
          homeReachable: true,
        });
        const toC = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-C",
          switchId: "switch-round-trip-4",
          homeSnapshot: home,
          homeReachable: true,
        });
        assert.equal(toC.state.activeMachineId, "machine-C");
        assert.deepStrictEqual(modeC.homeMachineIds, [
          "machine-original-home",
          "machine-original-home",
        ]);
        assert.deepStrictEqual(modeB.revokeHomeMachineIds, ["machine-H", "machine-original-home"]);
      }),
    ),
);

it.effect(
  "offline-A takeover records unknown in-flight actions, and every stale epoch-1 write is rejected",
  () =>
    withSwitchEnv((env, { peers }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        const repo = yield* BotRepository.BotRepository;
        yield* repo.upsertWait({
          waitId: "wait-owner-1",
          botId: BOT_ID,
          kind: "ask",
          reason: "Approve the deploy?",
          status: "active",
        });
        const authorizedA1 = coordinator.assertCoordinatorAuthorized(BOT_ID, "machine-A", 1);
        const manifest = yield* home.exportSnapshotManifest(BOT_ID);
        yield* home.commitFile(BOT_ID, "MEMORY.md", "# Memory before the move\n", {
          baseVersion: manifest.version,
          epoch: 1,
          activeEpochCheck: authorizedA1,
        });
        yield* coordinator.recordInflightAction(
          BOT_ID,
          "action-A-unknown",
          "machine-A",
          1,
          "send chat reply",
        );
        yield* coordinator.createApproval(BOT_ID, "approval-A-1", "machine-A", 1, {
          kind: "send",
          text: "ship it?",
        });
        const modeA = freshMode();
        const serverA = yield* startPeerServer({
          machineId: "machine-A",
          stateDir: env.dirA,
          mode: modeA,
        });
        const modeB = freshMode();
        const serverB = yield* startPeerServer({
          machineId: "machine-B",
          stateDir: env.dirB,
          mode: modeB,
        });
        peers.set("machine-A", serverA.url);
        peers.set("machine-B", serverB.url);

        // A is gone before the operator decides to take the bot over manually.
        yield* Effect.promise(() => serverA.close());
        const moved = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-offline",
          clientRequestId: "move-offline",
          sourceOffline: true,
          homeSnapshot: home,
        });
        assert.isFalse(moved.revokedSource, "an offline A never fails the committed switch");
        assert.equal(moved.state.status, "active");
        assert.equal(moved.state.activeMachineId, "machine-B");
        assert.equal(moved.state.activeEpoch, 2);
        const switchRecord = Option.getOrThrow(yield* coordinator.getSwitch("switch-offline"));
        assert.isTrue(switchRecord.sourceOffline);
        assert.deepStrictEqual(
          switchRecord.inFlightActions.map((action) => [action.actionId, action.outcome]),
          [["action-A-unknown", "unknown"]],
        );

        const bSoul = path.join(moved.materializedDir, "SOUL.md");
        assert.equal(yield* readText(bSoul), "# Soul from H\n");
        assert.equal(
          yield* readText(path.join(moved.materializedDir, "MEMORY.md")),
          "# Memory before the move\n",
        );
        yield* coordinator.assertCoordinatorAuthorized(BOT_ID, "machine-B", 2);
        yield* coordinator.dispatchAction(BOT_ID, "dispatch-B-1", "machine-B", 2, {
          kind: "reply",
        });
        yield* coordinator.createApproval(BOT_ID, "approval-B-1", "machine-B", 2, {
          kind: "send",
        });
        yield* coordinator.commitApproval(BOT_ID, "approval-B-1", "machine-B", 2, "approved");
        const activeWaits = yield* repo.listActiveWaits({ botId: BOT_ID });
        assert.deepStrictEqual(
          activeWaits.map((wait) => wait.waitId),
          ["wait-owner-1"],
          "waiting work stays on H across the coordinator move",
        );

        const staleOperations: ReadonlyArray<
          readonly [string, Effect.Effect<void, { readonly _tag: string }>]
        > = [
          [
            "authorize",
            coordinator.assertCoordinatorAuthorized(BOT_ID, "machine-A", 1).pipe(Effect.asVoid),
          ],
          [
            "dispatch",
            coordinator
              .dispatchAction(BOT_ID, "dispatch-A-late", "machine-A", 1, { kind: "late" })
              .pipe(Effect.asVoid),
          ],
          [
            "inflight",
            coordinator
              .recordInflightAction(BOT_ID, "action-A-late", "machine-A", 1, "late reply")
              .pipe(Effect.asVoid),
          ],
          [
            "createApproval",
            coordinator
              .createApproval(BOT_ID, "approval-A-late", "machine-A", 1, { kind: "late" })
              .pipe(Effect.asVoid),
          ],
          [
            "commitApproval",
            coordinator
              .commitApproval(BOT_ID, "approval-A-1", "machine-A", 1, "approved")
              .pipe(Effect.asVoid),
          ],
          [
            "homeWrite",
            home
              .commitFile(BOT_ID, "SOUL.md", "# Stale soul from A\n", {
                baseVersion: 5,
                epoch: 1,
                activeEpochCheck: coordinator.assertCoordinatorAuthorized(BOT_ID, "machine-A", 1),
              })
              .pipe(Effect.asVoid),
          ],
        ];
        for (const [label, operation] of staleOperations) {
          const stale = yield* operation.pipe(Effect.flip);
          assert.equal(stale._tag, "BotEpochStaleError", `${label} must reject stale A`);
          assert.equal((stale as Coordinator.BotEpochStaleError).activeEpoch, 2);
          assert.equal((stale as Coordinator.BotEpochStaleError).activeMachineId, "machine-B");
        }
        assert.isTrue(Option.isNone(yield* coordinator.getDispatch("dispatch-A-late")));
        assert.isTrue(Option.isNone(yield* coordinator.getApproval("approval-A-late")));
        assert.equal(
          yield* readText(path.join(moved.materializedDir, "SOUL.md")),
          "# Soul from H\n",
        );
      }),
    ),
);

it.effect(
  "reconfirmCoordinator revives a recovering bot at a new epoch and never hijacks an active or paused one",
  () =>
    withSwitchEnv((_env) =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        yield* coordinator.preflight(BOT_ID, "machine-B", preflightProbe());
        yield* coordinator.initiateSwitch(BOT_ID, "machine-B", {
          switchId: "switch-reconfirm",
          expectedEpoch: 1,
          sourceOffline: true,
        });
        yield* coordinator.commitSwitch(BOT_ID, "switch-reconfirm", "machine-B");
        const recovering = yield* activeMachine(BOT_ID);
        assert.equal(recovering.status, "recovering");
        assert.equal(recovering.activeMachineId, "machine-B");
        assert.equal(recovering.activeEpoch, 2);
        assert.equal(recovering.pendingSwitchId, "switch-reconfirm");

        const staleEpoch = yield* coordinator
          .reconfirmCoordinator({
            botId: BOT_ID,
            machineId: "machine-B",
            expectedEpoch: 1,
          })
          .pipe(Effect.flip);
        assert.equal(staleEpoch._tag, "BotEpochStaleError");
        assert.equal((yield* activeMachine(BOT_ID)).status, "recovering");

        const revived = yield* coordinator.reconfirmCoordinator({
          botId: BOT_ID,
          machineId: "machine-B",
          expectedEpoch: 2,
        });
        assert.equal(revived.status, "active");
        assert.equal(revived.activeMachineId, "machine-B");
        assert.equal(revived.activeEpoch, 3);
        assert.isNull(revived.pendingSwitchId);
        yield* coordinator.assertCoordinatorAuthorized(BOT_ID, "machine-B", 3);
        for (const [machineId, epoch] of [
          ["machine-A", 1],
          ["machine-B", 2],
        ] as const) {
          const stale = yield* coordinator
            .assertCoordinatorAuthorized(BOT_ID, machineId, epoch)
            .pipe(Effect.flip);
          assert.equal(stale._tag, "BotEpochStaleError");
        }
        const superseded = Option.getOrThrow(yield* coordinator.getSwitch("switch-reconfirm"));
        assert.equal(superseded.status, "failed");

        const activeHijack = yield* coordinator
          .reconfirmCoordinator({ botId: BOT_ID, machineId: "machine-C" })
          .pipe(Effect.flip);
        assert.equal(activeHijack._tag, "BotSwitchIllegalStateError");
        assert.equal((yield* activeMachine(BOT_ID)).activeMachineId, "machine-B");

        yield* coordinator.preflight(BOT_ID, "machine-A", preflightProbe());
        yield* coordinator.initiateSwitch(BOT_ID, "machine-A", {
          switchId: "switch-paused",
          expectedEpoch: 3,
          sourceOffline: false,
        });
        const pausedState = yield* activeMachine(BOT_ID);
        assert.equal(pausedState.status, "paused_switching");
        const pausedHijack = yield* coordinator
          .reconfirmCoordinator({ botId: BOT_ID, machineId: "machine-C" })
          .pipe(Effect.flip);
        assert.equal(pausedHijack._tag, "BotSwitchIllegalStateError");
        assert.equal((yield* activeMachine(BOT_ID)).status, "paused_switching");
        const cancelled = yield* coordinator.cancelSwitch(BOT_ID, "switch-paused");
        assert.equal(cancelled.status, "failed");
        const stillB = yield* activeMachine(BOT_ID);
        assert.equal(stillB.status, "active");
        assert.equal(stillB.activeMachineId, "machine-B");
        assert.equal(stillB.activeEpoch, 3);
        assert.isTrue((yield* home.exportSnapshotManifest(BOT_ID)).files.length > 0);
      }),
    ),
);

it.effect(
  "moves the bot into a separate Node process and keeps the materialized Home readable after that process dies",
  () =>
    withSwitchEnv((env, { peers }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");

        const receiver = yield* startPeerProcess({
          machineId: "machine-B",
          stateDir: env.dirB,
        });
        assert.isDefined(receiver.pid);
        assert.notEqual(receiver.pid, process.pid);
        peers.set("machine-B", receiver.url);

        const moved = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-process",
          clientRequestId: "move-process",
          sourceOffline: true,
          sourceReachability: "unreachable",
          requiredTools: ["read_file"],
          homeSnapshot: home,
        });
        assert.isFalse(moved.replayed);
        assert.equal(moved.newEpoch, 2);
        assert.equal(moved.state.activeMachineId, "machine-B");
        assert.isTrue(moved.materializedDir.startsWith(`${env.dirB}/snapshots/${BOT_ID}/`));
        assert.equal(
          yield* readText(path.join(moved.materializedDir, "SOUL.md")),
          "# Soul from H\n",
        );
        assert.equal(
          yield* readText(path.join(moved.materializedDir, "skills", "demo", "SKILL.md")),
          "---\nname: demo\n---\n",
        );

        yield* Effect.promise(() => receiver.kill());
        assert.equal(
          yield* readText(path.join(moved.materializedDir, "SOUL.md")),
          "# Soul from H\n",
          "the Home outlives the receiver process",
        );
        yield* coordinator.dispatchAction(BOT_ID, "dispatch-process-B", "machine-B", 2, {
          kind: "reply",
        });
        const staleA = yield* coordinator
          .assertCoordinatorAuthorized(BOT_ID, "machine-A", 1)
          .pipe(Effect.flip);
        assert.equal(staleA._tag, "BotEpochStaleError");
        assert.equal((yield* activeMachine(BOT_ID)).activeEpoch, 2);
      }),
    ),
);

it.effect(
  "C04: interrupting a move mid-transfer restores the source and releases the idempotency key",
  () =>
    withSwitchEnv((env, { peers, transport }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        const modeB = freshMode();
        const serverB = yield* startPeerServer({
          machineId: "machine-B",
          stateDir: env.dirB,
          mode: modeB,
        });
        peers.set("machine-B", serverB.url);

        const transferStarted = yield* Deferred.make<void>();
        const transferGate = yield* Deferred.make<void>();
        const gatedTransport: Coordinator.BotSwitchPeerTransport = {
          ...transport,
          transferSnapshotAndMaterialize: (input) =>
            Deferred.succeed(transferStarted, undefined).pipe(
              Effect.andThen(Deferred.await(transferGate)),
              Effect.andThen(transport.transferSnapshotAndMaterialize(input)),
            ),
        };
        const move = (switchId: string, clientRequestId: string) =>
          coordinator.moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-B",
            switchId,
            expectedEpoch: 1,
            clientRequestId,
            peerTransport: gatedTransport,
            homeSnapshot: home,
          });

        const fiber = yield* move("switch-interrupt", "move-interrupt").pipe(Effect.forkScoped);
        yield* Deferred.await(transferStarted);
        const paused = yield* activeMachine(BOT_ID);
        assert.equal(paused.status, "paused_switching");
        assert.equal(paused.pendingSwitchId, "switch-interrupt");

        yield* Fiber.interrupt(fiber);

        const restored = yield* activeMachine(BOT_ID);
        assert.equal(restored.status, "active");
        assert.equal(restored.activeMachineId, "machine-A");
        assert.equal(restored.activeEpoch, 1);
        assert.isNull(restored.pendingSwitchId);
        const interrupted = Option.getOrThrow(yield* coordinator.getSwitch("switch-interrupt"));
        assert.equal(interrupted.status, "failed");
        assert.deepStrictEqual(yield* requestRows("move-interrupt"), []);
        assert.isFalse(
          yield* fs.exists(`${env.dirB}/snapshots`),
          "an interrupted transfer materialized nothing",
        );

        // The released key lets the same request run again instead of answering a stale conflict.
        const retried = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: "machine-B",
          switchId: "switch-interrupt-retry",
          expectedEpoch: 1,
          clientRequestId: "move-interrupt",
          homeSnapshot: home,
        });
        assert.isFalse(retried.replayed);
        assert.equal(retried.state.activeMachineId, "machine-B");
        assert.equal(retried.state.activeEpoch, 2);
        assert.deepStrictEqual(
          (yield* requestRows("move-interrupt")).map((row) => row.status),
          ["completed"],
        );
      }),
    ),
);

it.effect("moveBot only reports revokedSource true when the source peer confirms revocation", () =>
  withSwitchEnv((env, { peers }) =>
    Effect.gen(function* () {
      const repo = yield* BotRepository.BotRepository;
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      const home = yield* Home.BotHomeSnapshot;
      yield* seedHome;
      const confirmedBotId = "bot-cross-machine-revoke-confirmed";
      yield* repo.createBot({ botId: confirmedBotId, name: "Revoke Confirmed" });
      yield* home.syncFile(confirmedBotId, "SOUL.md", "# Confirmed soul\n");
      yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
      yield* coordinator.registerCoordinator(confirmedBotId, "machine-A2");

      const modeA = freshMode();
      const serverA = yield* startPeerServer({
        machineId: "machine-A",
        stateDir: env.dirA,
        mode: modeA,
        revokeLocalCoordinator: false,
      });
      const modeA2 = freshMode();
      const serverA2 = yield* startPeerServer({
        machineId: "machine-A2",
        stateDir: env.dirA,
        mode: modeA2,
      });
      const modeB = freshMode();
      const serverB = yield* startPeerServer({
        machineId: "machine-B",
        stateDir: env.dirB,
        mode: modeB,
      });
      peers.set("machine-A", serverA.url);
      peers.set("machine-A2", serverA2.url);
      peers.set("machine-B", serverB.url);

      const unconfirmed = yield* coordinator.moveBot({
        botId: BOT_ID,
        targetMachineId: "machine-B",
        switchId: "switch-revoke-unconfigured",
        homeSnapshot: home,
      });
      assert.isFalse(unconfirmed.revokedSource);
      assert.equal(modeA.revokeCalls, 0);
      assert.equal(unconfirmed.state.activeMachineId, "machine-B");
      assert.equal(unconfirmed.state.activeEpoch, 2);

      const confirmed = yield* coordinator.moveBot({
        botId: confirmedBotId,
        targetMachineId: "machine-B",
        switchId: "switch-revoke-confirmed",
        homeSnapshot: home,
      });
      assert.isTrue(confirmed.revokedSource);
      assert.equal(modeA2.revokeCalls, 1);
      assert.equal(confirmed.state.activeMachineId, "machine-B");
      assert.equal(confirmed.state.activeEpoch, 2);
    }),
  ),
);

it.effect("moveBot reports revokedSource false when a legacy source omits enforcedLocally", () =>
  withSwitchEnv((env, { peers }) =>
    Effect.gen(function* () {
      const repo = yield* BotRepository.BotRepository;
      const coordinator = yield* Coordinator.BotCoordinatorSwitch;
      const home = yield* Home.BotHomeSnapshot;
      yield* seedHome;
      const legacyBotId = "bot-cross-machine-revoke-legacy";
      yield* repo.createBot({ botId: legacyBotId, name: "Legacy Revoke Ack" });
      yield* home.syncFile(legacyBotId, "SOUL.md", "# Legacy ack soul\n");
      yield* coordinator.registerCoordinator(legacyBotId, "machine-A-legacy");

      const modeA = freshMode();
      modeA.revokeLegacyAck = true;
      const serverA = yield* startPeerServer({
        machineId: "machine-A-legacy",
        stateDir: env.dirA,
        mode: modeA,
      });
      const modeB = freshMode();
      const serverB = yield* startPeerServer({
        machineId: "machine-B-legacy",
        stateDir: env.dirB,
        mode: modeB,
      });
      peers.set("machine-A-legacy", serverA.url);
      peers.set("machine-B-legacy", serverB.url);

      const moved = yield* coordinator.moveBot({
        botId: legacyBotId,
        targetMachineId: "machine-B-legacy",
        switchId: "switch-revoke-legacy",
        homeSnapshot: home,
      });
      assert.isFalse(moved.revokedSource);
      assert.equal(modeA.revokeCalls, 0);
      assert.equal(moved.state.activeMachineId, "machine-B-legacy");
      assert.equal(moved.state.activeEpoch, 2);
    }),
  ),
);

it.effect(
  "lost commit response compensates the target and leaves the source active at its original epoch",
  () =>
    withSwitchEnv((env, { peers, transport }) =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        const modeB = freshMode();
        const serverB = yield* startPeerServer({
          machineId: "machine-B",
          stateDir: env.dirB,
          mode: modeB,
        });
        peers.set("machine-B", serverB.url);
        let abortWrapperCalls = 0;
        const lostResponseTransport: Coordinator.BotSwitchPeerTransport = {
          ...transport,
          commitSnapshotActivation: (input) =>
            transport.commitSnapshotActivation(input).pipe(
              Effect.andThen(
                Effect.fail(
                  new Coordinator.BotSwitchPeerError({
                    machineId: "machine-B",
                    operation: "commitSnapshotActivation",
                    reason: "simulated lost commit response",
                  }),
                ),
              ),
            ),
          abortSnapshotActivation: (input) =>
            transport.abortSnapshotActivation(input).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  abortWrapperCalls += 1;
                }),
              ),
            ),
        };
        const failed = yield* coordinator
          .moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-B",
            switchId: "switch-lost-commit",
            expectedEpoch: 1,
            homeSnapshot: home,
            peerTransport: lostResponseTransport,
          })
          .pipe(Effect.flip);
        assert.equal(failed._tag, "BotSwitchPeerError");
        assert.equal(modeB.commitCalls, 1);
        assert.equal(modeB.abortCalls, 1);
        assert.equal(abortWrapperCalls, 1);
        const restored = yield* activeMachine(BOT_ID);
        assert.equal(restored.status, "active");
        assert.equal(restored.activeMachineId, "machine-A");
        assert.equal(restored.activeEpoch, 1);
        assert.isNull(restored.pendingSwitchId);
        const switchRecord = Option.getOrThrow(yield* coordinator.getSwitch("switch-lost-commit"));
        assert.equal(switchRecord.status, "failed");
        assert.isNull(switchRecord.newEpoch);
      }),
    ),
);

it.effect(
  "markTargetReady failure leaves a remote source recovering with the active switch cleared",
  () =>
    withSwitchEnv((env, { peers, transport }) =>
      Effect.gen(function* () {
        const coordinator = yield* Coordinator.BotCoordinatorSwitch;
        const home = yield* Home.BotHomeSnapshot;
        yield* seedHome;
        yield* coordinator.registerCoordinator(BOT_ID, "machine-A");
        const modeB = freshMode();
        const serverB = yield* startPeerServer({
          machineId: "machine-B",
          stateDir: env.dirB,
          mode: modeB,
        });
        peers.set("machine-B", serverB.url);
        const db = new NodeSqlite.DatabaseSync(env.dbH);
        try {
          db.exec(
            `CREATE TRIGGER fail_mark_target_ready
             AFTER UPDATE OF status ON bot_coordinator_state
             WHEN NEW.status = 'recovering' AND NEW.bot_id = '${BOT_ID}'
             BEGIN
               UPDATE bot_switch_preflights
               SET snapshot_digest = '${"0".repeat(64)}'
               WHERE bot_id = NEW.bot_id;
             END`,
          );
        } finally {
          db.close();
        }
        const failed = yield* coordinator
          .moveBot({
            botId: BOT_ID,
            targetMachineId: "machine-B",
            switchId: "switch-mark-ready-fails",
            expectedEpoch: 1,
            homeSnapshot: home,
            peerTransport: transport,
          })
          .pipe(Effect.flip);
        assert.equal(failed._tag, "BotPreflightFailedError");
        assert.equal(modeB.commitCalls, 1);
        assert.equal(modeB.abortCalls, 1);
        // machine-A is a remote source: rolling H back as active at a new epoch would claim
        // authority the source never revoked, so H stays recovering with no stale active switch.
        const recovering = yield* activeMachine(BOT_ID);
        assert.equal(recovering.status, "recovering");
        assert.equal(recovering.activeMachineId, "machine-A");
        assert.equal(recovering.activeEpoch, 2);
        assert.isNull(recovering.pendingSwitchId);
        const sql = yield* SqlClient.SqlClient;
        const rawRows = yield* sql<{
          readonly status: string;
          readonly active_machine_id: string;
          readonly active_epoch: number;
          readonly active_switch_id: string | null;
        }>`
          SELECT status, active_machine_id, active_epoch, active_switch_id
          FROM bot_coordinator_state
          WHERE bot_id = ${BOT_ID}
        `;
        const raw = rawRows[0];
        assert.equal(raw?.status, "recovering");
        assert.equal(raw?.active_machine_id, "machine-A");
        assert.equal(Number(raw?.active_epoch), 2);
        assert.isNull(raw?.active_switch_id ?? null);
        const switchRecord = Option.getOrThrow(
          yield* coordinator.getSwitch("switch-mark-ready-fails"),
        );
        assert.equal(switchRecord.status, "failed");
        assert.equal(switchRecord.newEpoch, 2);
      }),
    ),
);

it.effect(
  "peer runner selects Home's live Bot model defaults after a move and fails closed on stale authority",
  () =>
    withSwitchEnv((env) =>
      Effect.gen(function* () {
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        const botId = "bot-peer-live-model";
        const nowIso = "2026-01-01T00:00:00.000Z";
        yield* repository.createBot({ botId, name: "Peer Live Model Bot" });
        const homeChat = yield* repository.getHomeChat(botId);
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                INSERT INTO bot_coordinator_state (
                  bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                  active_switch_id, home_machine_id
                ) VALUES (
                  ${botId}, 'machine-B', 2, 'active', NULL, ${nowIso},
                  'switch-peer-live-model', 'machine-H'
                )
              `;
              yield* sql`
                INSERT INTO bot_switch_log (
                  switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
                  source_offline, status, in_flight_json, created_at, updated_at
                ) VALUES (
                  'switch-peer-live-model', ${botId}, 'machine-H', 'machine-B', 1, 2,
                  0, 'ready', '[]', ${nowIso}, ${nowIso}
                )
              `;
            }),
          ),
        );
        const selection = (model: string): ModelSelection => ({
          instanceId: ProviderInstanceId.make("codex"),
          model,
        });
        const fallbackSelection = selection("local-snapshot-model");
        let localResolverCalls = 0;
        const conversation = {
          ensureChatReady: () =>
            Effect.succeed({
              chat: homeChat,
              location: Option.none(),
              environmentId: EnvironmentId.make("machine-B"),
              threadId: "thread-peer-live-model",
              generation: 1,
              locationState: "ready" as const,
            }),
          getChatLocation: () => Effect.succeedNone,
          resolveChatModelSelection: () =>
            Effect.sync(() => {
              localResolverCalls += 1;
              return {
                modelSelection: fallbackSelection,
                source: "bot_preference" as const,
                inherited: true,
              };
            }),
        } as unknown as Parameters<
          typeof BotSwitchPeerHttp.makeExecuteLocalTurn
        >[0]["conversation"];
        const sends: Array<Record<string, unknown>> = [];
        const threadManagement = {
          getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project:peer-model") }),
          sendToThread: (input: Record<string, unknown>) =>
            Effect.sync(() => {
              sends.push(input);
            }).pipe(Effect.as({ run: { id: "run:peer-live-model" } })),
          waitForThread: () => Effect.succeed({ timedOut: false, messages: [] }),
          getThreadProjection: () =>
            Effect.succeed({
              runs: [
                {
                  id: "run:peer-live-model",
                  status: "completed",
                  completedAt: "2026-01-01T00:00:01.000Z",
                },
              ],
              messages: [
                {
                  id: "reply-peer-live-model",
                  role: "assistant",
                  runId: "run:peer-live-model",
                  text: "live model reply",
                  streaming: false,
                },
              ],
            }),
        } as unknown as Parameters<
          typeof BotSwitchPeerHttp.makeExecuteLocalTurn
        >[0]["threadManagement"];

        const capturedConfirms: Array<Record<string, unknown>> = [];
        let homeSelection: Home.BotSwitchPeerResolvedModelSelection = {
          modelSelection: selection("home-live-a"),
          source: "bot_preference",
          inherited: true,
        };
        let omitSelection = false;
        let rejectConfirmCode: string | null = null;
        const homeHandler = Home.createBotSwitchPeerHttpHandler({
          machineId: "machine-H",
          snapshotTarget: { stateDir: env.dirH },
          probeLocalCapabilities: () =>
            Effect.succeed({
              modelAvailable: true,
              repoMapped: true,
              availableTools: [],
              authValid: true,
            }),
          confirmLocalCoordinator: (input) => {
            capturedConfirms.push(input as unknown as Record<string, unknown>);
            if (rejectConfirmCode !== null) {
              return Effect.fail(
                new Home.BotSwitchPeerError({
                  machineId: "machine-H",
                  operation: "confirmHomeCoordinator",
                  reason: "Home refused this coordinator authority",
                  code: rejectConfirmCode,
                }),
              );
            }
            return Effect.succeed({
              confirmed: true as const,
              activeMachineId: input.machineId,
              activeEpoch: input.expectedEpoch,
              activeSwitchId: input.switchId,
              leaseExpiresAt: 4_102_444_800_000,
              ...(omitSelection || input.chatId === undefined
                ? {}
                : { resolvedModelSelection: homeSelection }),
            });
          },
        });
        const homeServer = yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () => listen("machine-H", freshMode(), homeHandler, "machine-B"),
            catch: (cause) =>
              new PeerServerError({
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
          }),
          (handle) => Effect.promise(() => handle.close()),
        );
        const peerLinks = {
          resolve: () =>
            Effect.succeed({
              url: homeServer.url,
              token: "peer-model-token",
              fetchImpl: fetch,
            } as unknown as never),
        } as unknown as NonNullable<
          Parameters<typeof Coordinator.makeCoordinatorConfirmation>[0]["peerLinks"]
        >;
        const confirmCoordinator = Coordinator.makeCoordinatorConfirmation({
          cache: new Map<string, number>(),
          localMachineId: "machine-B",
          peerLinks,
        });
        const gate = BotSwitchPeerHttp.makeExecuteLocalTurnGate({
          database,
          localMachineId: "machine-B",
          confirmCoordinator,
          execute: BotSwitchPeerHttp.makeExecuteLocalTurn({
            localMachineId: "machine-B",
            repository,
            conversation,
            threadManagement,
          }),
        });
        const turn = (suffix: string) =>
          gate({
            targetMachineId: "machine-B",
            botId,
            expectedEpoch: 2,
            switchId: "switch-peer-live-model",
            issuer: "machine-H",
            commandId: `peer-live-model-${suffix}`,
            text: `hello ${suffix}`,
            target: { chatId: homeChat.chatId, kind: "home" },
          });

        const first = yield* turn("first");
        assert.equal(first.threadId, "thread-peer-live-model");
        assert.deepEqual(sends.at(-1)?.modelSelection, selection("home-live-a"));
        assert.equal(sends.at(-1)?.mode, "queue");
        assert.equal(capturedConfirms.at(-1)?.chatId, homeChat.chatId);
        assert.equal(localResolverCalls, 0);

        // Live edit at Home after the move is read again on the next turn; the chat confirmation
        // bypasses the lease cache precisely so an edit cannot stay stale.
        homeSelection = {
          modelSelection: selection("home-live-b"),
          source: "bot_preference",
          inherited: true,
        };
        const beforeSecond = capturedConfirms.length;
        yield* turn("second");
        assert.deepEqual(sends.at(-1)?.modelSelection, selection("home-live-b"));
        assert.isAtLeast(capturedConfirms.length, beforeSecond + 1);

        homeSelection = {
          modelSelection: selection("home-chat-override"),
          source: "explicit",
          inherited: false,
        };
        yield* turn("override");
        assert.deepEqual(sends.at(-1)?.modelSelection, selection("home-chat-override"));

        // An older Home that omits the new field keeps working from the executor's transferred
        // snapshot, while a new Home's live value still wins when present.
        omitSelection = true;
        yield* turn("legacy");
        assert.deepEqual(sends.at(-1)?.modelSelection, fallbackSelection);
        assert.equal(localResolverCalls, 1);
        omitSelection = false;

        rejectConfirmCode = "coordinator_not_active";
        const sendsBeforeRefusal = sends.length;
        const refused = yield* turn("stale-authority").pipe(Effect.flip);
        assert.equal(refused.code, "coordinator_not_active");
        assert.equal(sends.length, sendsBeforeRefusal);
      }),
    ),
);
