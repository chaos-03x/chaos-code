// oxlint-disable effecttsgo/node-builtin-import -- the forwarding proof serves the peer execute-turn route from a real Node HTTP server.
import * as NodeBuffer from "node:buffer";
import * as NodeHttp from "node:http";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as Mirror from "../runtime/BotChatHistoryMirror.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";

const BOT_ID = "bot-forwarding";
const LOCAL_MACHINE = "machine-h";
const REMOTE_MACHINE = "machine-b";
const PEER_TOKEN = "forwarding-peer-token";

class ForwardingServerError extends Schema.TaggedError<ForwardingServerError>()(
  "ForwardingServerError",
  { reason: Schema.String },
) {
  override get message(): string {
    return `Forwarding test server failed: ${this.reason}`;
  }
}

interface ForwardingEnv {
  readonly root: string;
  readonly stateDir: string;
  readonly dbPath: string;
}

interface PeerServerHandle {
  readonly url: string;
  readonly requests: Array<Readonly<Record<string, unknown>>>;
  readonly close: () => Promise<void>;
}

type TestServices =
  | BotRepository.BotRepository
  | BotPersistence.BotDatabase
  | Mirror.BotChatHistoryMirror
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope
  | ServerEnvironment.ServerEnvironment;

const serverEnvironmentLayer = Layer.succeed(
  ServerEnvironment.ServerEnvironment,
  ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(EnvironmentId.make(LOCAL_MACHINE)),
    getDescriptor: Effect.die("unused"),
  }),
);

const appLayer = (env: ForwardingEnv, peerUrl: string) => {
  const sqlite = NodeSqliteClient.layer({ filename: env.dbPath });
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: env.stateDir,
    dbPath: env.dbPath,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  const peerLinks = {
    resolve: () =>
      Effect.succeed({
        link: {},
        url: peerUrl,
        token: PEER_TOKEN,
        capabilities: {},
      }),
  } as unknown as PeerLinks.PeerLinks["Service"];
  return Layer.mergeAll(
    BotRepository.layer.pipe(Layer.provide(database)),
    Mirror.layer(env.stateDir).pipe(Layer.provide(database)),
    database,
    serverEnvironmentLayer,
    Layer.succeed(PeerLinks.PeerLinks, peerLinks),
  ).pipe(Layer.provideMerge(sqlite), Layer.provide(NodeServices.layer));
};

const withForwardingEnv = <A, E>(
  peerUrl: string,
  use: (env: ForwardingEnv) => Effect.Effect<A, E, TestServices>,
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
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-forwarding-" });
    const env: ForwardingEnv = {
      root,
      stateDir: path.join(root, "state"),
      dbPath: path.join(root, "state", "bots.sqlite"),
    };
    yield* fs.makeDirectory(env.stateDir, { recursive: true });
    return yield* use(env).pipe(
      Effect.provide(appLayer(env, peerUrl)),
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const startPeerServer = (
  handler: (body: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>,
): Effect.Effect<PeerServerHandle, ForwardingServerError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const requests: Array<Readonly<Record<string, unknown>>> = [];
      const handle = yield* Effect.tryPromise({
        try: () =>
          new Promise<PeerServerHandle>((resolve, reject) => {
            const server = NodeHttp.createServer((request, response) => {
              const chunks: Array<NodeBuffer.Buffer> = [];
              request.on("data", (chunk: NodeBuffer.Buffer) => chunks.push(chunk));
              request.on("end", () => {
                if (request.url !== "/bot-switch/execute-turn") {
                  response.statusCode = 404;
                  response.end();
                  return;
                }
                const body = JSON.parse(
                  NodeBuffer.Buffer.concat(chunks).toString("utf8"),
                ) as Readonly<Record<string, unknown>>;
                requests.push(body);
                response.statusCode = 200;
                response.setHeader("content-type", "application/json");
                response.end(JSON.stringify(handler(body)));
              });
            });
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (address === null || typeof address === "string") {
                reject(new Error("peer did not bind a TCP port"));
                return;
              }
              let closed = false;
              resolve({
                url: `http://127.0.0.1:${address.port}`,
                requests,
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
          }),
        catch: (cause) =>
          new ForwardingServerError({
            reason: cause instanceof Error ? cause.message : String(cause),
          }),
      });
      return handle;
    }),
    (handle) => Effect.promise(() => handle.close()),
  );

it.effect("forwards a turn to a remote active coordinator and mirrors its reply and memory", () =>
  Effect.gen(function* () {
    const peer = yield* startPeerServer((body) => ({
      ok: true,
      machineId: REMOTE_MACHINE,
      botId: String(body["botId"]),
      botEpoch: Number(body["expectedEpoch"]),
      chatId: "home:remote",
      threadId: "thread-remote",
      runId: "run-remote",
      replyText: "Forwarded reply from B",
      events: [
        {
          originEventId: "cmd-forward-1:user",
          originSeq: 0,
          role: "user",
          commandId: "cmd-forward-1",
          messageId: "bot-switch-user-message:cmd-forward-1",
          text: String(body["text"]),
          status: "complete",
          occurredAt: "2026-12-23T00:00:00.000Z",
        },
        {
          originEventId: "cmd-forward-1:assistant",
          originSeq: 1,
          role: "assistant",
          commandId: "cmd-forward-1",
          messageId: "remote-assistant-1",
          text: "Forwarded reply from B",
          status: "complete",
          occurredAt: "2026-12-23T00:00:01.000Z",
        },
      ],
      memoryFiles: [{ path: "MEMORY.md", content: "memory written on B", revision: 3 }],
    }));
    yield* withForwardingEnv(peer.url, (env) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const repository = yield* BotRepository.BotRepository;
        const mirror = yield* Mirror.BotChatHistoryMirror;
        yield* repository.createBot({ botId: BOT_ID, name: "Forwarding" });
        yield* repository.writeHomeFile({
          botId: BOT_ID,
          path: "MEMORY.md",
          content: "memory from before the move",
        });
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
          ) VALUES (${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z')
        `;
        const result = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
          botId: BOT_ID,
          text: "Hello from H",
          commandId: "cmd-forward-1",
        });
        assert.equal(result.executedOnMachineId, REMOTE_MACHINE);
        assert.equal(result.threadId, "thread-remote");
        assert.equal(result.runId, "run-remote");
        assert.equal(result.replyText, "Forwarded reply from B");
        assert.lengthOf(peer.requests, 1);
        assert.equal(peer.requests[0]?.["targetMachineId"], REMOTE_MACHINE);
        assert.equal(peer.requests[0]?.["expectedEpoch"], 2);
        assert.equal(peer.requests[0]?.["text"], "Hello from H");
        const history = yield* mirror.readChatHistory({ chatId: "home:remote" });
        assert.deepEqual(
          history.map((segment) => [segment.role, segment.text]),
          [
            ["user", "Hello from H"],
            ["assistant", "Forwarded reply from B"],
          ],
        );
        const memory = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
        assert.equal(memory.content, "memory written on B");
        assert.isTrue(env.stateDir.length > 0);
      }),
    );
  }),
);

it.effect("executes locally when this machine is the active coordinator", () =>
  withForwardingEnv("http://127.0.0.1:9", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repository = yield* BotRepository.BotRepository;
      yield* repository.createBot({ botId: BOT_ID, name: "Local" });
      const home = yield* repository.getHomeChat(BOT_ID);
      yield* sql`
        INSERT INTO bot_coordinator_state (
          bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
        ) VALUES (${BOT_ID}, ${LOCAL_MACHINE}, 1, 'active', NULL, '2026-12-23T00:00:00.000Z')
      `;
      const conversation = {
        ensureChatReady: (_botId: string, chatId: string) =>
          Effect.succeed({
            chat: { chatId },
            threadId: ThreadId.make("thread-local"),
            environmentId: EnvironmentId.make(LOCAL_MACHINE),
            location: null,
            generation: 1,
            locationState: "ready",
          }),
      } as unknown as BotConversationService.BotConversationService["Service"];
      const threadManagement = {
        getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project-1") }),
        sendToThread: () => Effect.succeed({ run: { id: RunId.make("run-local") } }),
        waitForThread: () =>
          Effect.succeed({
            threadId: ThreadId.make("thread-local"),
            run: null,
            timedOut: false,
          }),
        getThreadProjection: () =>
          Effect.succeed({
            messages: [
              {
                id: MessageId.make("assistant-local"),
                role: "assistant",
                runId: RunId.make("run-local"),
                text: "Local reply",
              },
            ],
          }),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"];
      const result = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
        botId: BOT_ID,
        text: "Hello locally",
        commandId: "cmd-local-1",
      }).pipe(
        Effect.provideService(BotConversationService.BotConversationService, conversation),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threadManagement),
      );
      assert.equal(result.executedOnMachineId, LOCAL_MACHINE);
      assert.equal(result.chatId, home.chatId);
      assert.equal(result.replyText, "Local reply");
    }),
  ),
);

it.effect("fails closed on a paused or revoked coordinator instead of executing on H", () =>
  Effect.gen(function* () {
    const peer = yield* startPeerServer(() => {
      throw new Error("a refused bot must never reach the peer");
    });
    yield* withForwardingEnv(peer.url, () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const repository = yield* BotRepository.BotRepository;
        yield* repository.createBot({ botId: BOT_ID, name: "Forwarding" });
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
          ) VALUES (${BOT_ID}, ${LOCAL_MACHINE}, 2, 'paused_switching', NULL, '2026-12-23T00:00:00.000Z')
        `;
        const refused = yield* Effect.flip(
          BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
            botId: BOT_ID,
            text: "Do not run this",
            commandId: "cmd-paused-1",
          }),
        );
        assert.equal(refused._tag, "BotSwitchPeerError");
        assert.equal(refused.code, "coordinator_not_active");
        assert.lengthOf(peer.requests, 0);
        yield* sql`
          UPDATE bot_coordinator_state
          SET active_machine_id = 'revoked-superseded', status = 'recovering'
          WHERE bot_id = ${BOT_ID}
        `;
        const revoked = yield* Effect.flip(
          BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
            botId: BOT_ID,
            text: "Do not run this either",
            commandId: "cmd-revoked-1",
          }),
        );
        assert.equal(revoked._tag, "BotSwitchPeerError");
        assert.equal(revoked.code, "coordinator_not_active");
        assert.lengthOf(peer.requests, 0);
      }),
    );
  }),
);
