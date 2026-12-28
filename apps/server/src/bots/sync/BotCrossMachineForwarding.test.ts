// oxlint-disable effecttsgo/node-builtin-import -- the forwarding proof serves the peer execute-turn route from a real Node HTTP server.
import * as NodeBuffer from "node:buffer";
import * as NodeHttp from "node:http";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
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

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as Mirror from "../runtime/BotChatHistoryMirror.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as BotCoordinatorSwitch from "./BotCoordinatorSwitch.ts";
import * as BotHomeSnapshot from "./BotHomeSnapshot.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotHomeWriteIntent from "../store/BotHomeWriteIntent.ts";
import * as BotHomeWriteIntentDelivery from "./BotHomeWriteIntentDelivery.ts";
import { rebindHomeAuthority } from "./BotHomeAuthority.ts";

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
  | BotMcpService.BotMcpService
  | BotService.BotService
  | Mirror.BotChatHistoryMirror
  | BotHomeSnapshot.BotHomeSnapshot
  | SqlClient.SqlClient
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope
  | ServerEnvironment.ServerEnvironment;

const localMachineLayer = (machineId: string) =>
  Layer.succeed(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(EnvironmentId.make(machineId)),
      getDescriptor: Effect.die("unused"),
    }),
  );

const appLayer = (env: ForwardingEnv, peerUrl: string, localMachineId = LOCAL_MACHINE) => {
  const sqlite = NodeSqliteClient.layer({ filename: env.dbPath });
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: env.stateDir,
    dbPath: env.dbPath,
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  });
  const repositoryLayer = BotRepository.layer.pipe(Layer.provide(database));
  const peerLinks = {
    resolve: () =>
      Effect.succeed({
        link: {},
        url: peerUrl,
        token: PEER_TOKEN,
        capabilities: {},
        fetchImpl: fetch,
      }),
  } as unknown as PeerLinks.PeerLinks["Service"];
  return Layer.mergeAll(
    repositoryLayer,
    Mirror.layer(env.stateDir).pipe(Layer.provide(database)),
    BotMcpService.layer.pipe(Layer.provide(database)),
    BotService.layer.pipe(Layer.provide(Layer.mergeAll(repositoryLayer, database))),
    BotHomeSnapshot.layer(env.stateDir),
    database,
    localMachineLayer(localMachineId),
    Layer.succeed(PeerLinks.PeerLinks, peerLinks),
  ).pipe(Layer.provideMerge(sqlite), Layer.provide(NodeServices.layer));
};

const withForwardingEnv = <A, E>(
  peerUrl: string,
  use: (env: ForwardingEnv) => Effect.Effect<A, E, TestServices>,
  localMachineId = LOCAL_MACHINE,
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
      Effect.provide(appLayer(env, peerUrl, localMachineId)),
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const startPeerServer = (
  handler: (
    body: Readonly<Record<string, unknown>>,
    path: string,
  ) => Readonly<Record<string, unknown>> | Promise<Readonly<Record<string, unknown>>>,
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
                const path = request.url ?? "";
                if (
                  path !== "/bot-switch/execute-turn" &&
                  path !== "/bot-switch/home-write" &&
                  path !== "/bot-switch/home-mcp"
                ) {
                  response.statusCode = 404;
                  response.end();
                  return;
                }
                const body = JSON.parse(
                  NodeBuffer.Buffer.concat(chunks).toString("utf8"),
                ) as Readonly<Record<string, unknown>>;
                requests.push(body);
                void Promise.resolve()
                  .then(() => handler(body, path))
                  .then(
                    (answer) => {
                      response.statusCode = 200;
                      response.setHeader("content-type", "application/json");
                      response.end(JSON.stringify(answer));
                    },
                    (cause) => {
                      response.statusCode = 500;
                      response.setHeader("content-type", "application/json");
                      response.end(
                        JSON.stringify({
                          error: cause instanceof Error ? cause.message : String(cause),
                        }),
                      );
                    },
                  );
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

it.effect(
  "forwards a turn with an explicit target and never lets the remote memory answer overwrite Home",
  () =>
    Effect.gen(function* () {
      const peer = yield* startPeerServer((body) => ({
        ok: true,
        machineId: REMOTE_MACHINE,
        botId: String(body["botId"]),
        botEpoch: Number(body["expectedEpoch"]),
        chatId: "home:remote",
        threadId: "thread-remote",
        generation: 2,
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
        // The shape a failed remote read produced before 2C′: empty content at revision 0. It must
        // never reach Home now, because a forwarded turn writes nothing back.
        memoryFiles: [{ path: "MEMORY.md", content: "", revision: 0 }],
      }));
      yield* withForwardingEnv(peer.url, (env) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const repository = yield* BotRepository.BotRepository;
          const mirror = yield* Mirror.BotChatHistoryMirror;
          yield* repository.createBot({ botId: BOT_ID, name: "Forwarding" });
          const homeChat = yield* repository.getHomeChat(BOT_ID);
          yield* repository.writeHomeFile({
            botId: BOT_ID,
            path: "MEMORY.md",
            content: "memory from before the move",
          });
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id
            ) VALUES (
              ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
              'switch-forward-1'
            )
          `;
          const result = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
            botId: BOT_ID,
            text: "Hello from H",
            commandId: "cmd-forward-1",
            chatId: homeChat.chatId,
          });
          assert.equal(result.executedOnMachineId, REMOTE_MACHINE);
          assert.equal(result.threadId, "thread-remote");
          assert.equal(result.runId, "run-remote");
          assert.equal(result.replyText, "Forwarded reply from B");
          assert.equal(result.mirrorDropped, 0);
          assert.lengthOf(peer.requests, 1);
          assert.equal(peer.requests[0]?.["targetMachineId"], REMOTE_MACHINE);
          assert.equal(peer.requests[0]?.["expectedEpoch"], 2);
          assert.equal(peer.requests[0]?.["text"], "Hello from H");
          const sentTarget = peer.requests[0]?.["target"] as
            | { readonly chatId?: string; readonly kind?: string }
            | undefined;
          assert.equal(sentTarget?.chatId, homeChat.chatId);
          assert.equal(sentTarget?.kind, "home");
          const history = yield* mirror.readChatHistory({ chatId: "home:remote" });
          assert.deepEqual(
            history.map((segment) => [segment.role, segment.text, segment.homeSeq]),
            [
              ["user", "Hello from H", 1],
              ["assistant", "Forwarded reply from B", 2],
            ],
          );
          const generationTwo = yield* mirror.readChatHistory({
            chatId: "home:remote",
            generation: 2,
          });
          assert.deepEqual(
            generationTwo.map((segment) => [segment.role, segment.text]),
            [
              ["user", "Hello from H"],
              ["assistant", "Forwarded reply from B"],
            ],
          );
          // F1: a remote memory answer (empty, revision 0) never overwrites Home.
          const memory = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
          assert.equal(memory.content, "memory from before the move");
          assert.equal(memory.revision, 1);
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
        resolveChatModelSelection: () =>
          Effect.succeed({
            modelSelection: undefined,
            source: "environment" as const,
            inherited: true,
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
        // A real projection always carries the run itself; settlement matches on it, never on
        // message position.
        getThreadProjection: () =>
          Effect.succeed({
            runs: [{ id: RunId.make("run-local"), status: "completed" }],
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
        chatId: home.chatId,
      }).pipe(
        Effect.provideService(BotConversationService.BotConversationService, conversation),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threadManagement),
      );
      assert.equal(result.executedOnMachineId, LOCAL_MACHINE);
      assert.equal(result.chatId, home.chatId);
      assert.equal(result.replyText, "Local reply");

      // A bot without a coordinator row is pre-coordination and still runs here.
      yield* sql`DELETE FROM bot_coordinator_state WHERE bot_id = ${BOT_ID}`;
      const noRow = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
        botId: BOT_ID,
        text: "Hello without a coordinator row",
        commandId: "cmd-local-2",
        chatId: home.chatId,
      }).pipe(
        Effect.provideService(BotConversationService.BotConversationService, conversation),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threadManagement),
      );
      assert.equal(noRow.executedOnMachineId, LOCAL_MACHINE);
      assert.equal(noRow.chatId, home.chatId);
      assert.equal(noRow.replyText, "Local reply");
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
            chatId: "home",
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
            chatId: "home",
          }),
        );
        assert.equal(revoked._tag, "BotSwitchPeerError");
        assert.equal(revoked.code, "coordinator_not_active");
        assert.lengthOf(peer.requests, 0);
      }),
    );
  }),
);

it.effect(
  "a malformed forwarded mirror event is dropped with a count instead of failing the completed turn",
  () =>
    Effect.gen(function* () {
      const peer = yield* startPeerServer(() => ({
        ok: true,
        machineId: REMOTE_MACHINE,
        botId: BOT_ID,
        botEpoch: 2,
        chatId: "home:remote",
        threadId: "thread-remote",
        generation: 3,
        runId: "run-remote",
        replyText: "Remote reply",
        events: [
          { originEventId: "not-a-complete-event" },
          {
            originEventId: "cmd-forward-bad:user",
            originSeq: 0,
            role: "user",
            commandId: "cmd-forward-bad",
            messageId: "bot-switch-user-message:cmd-forward-bad",
            text: "Hello from H",
            status: "complete",
            occurredAt: "2026-12-23T00:00:00.000Z",
          },
          {
            originEventId: "cmd-forward-bad:assistant",
            originSeq: 1,
            role: "assistant",
            commandId: "cmd-forward-bad",
            messageId: "remote-assistant-bad",
            text: "Remote reply",
            status: "complete",
            occurredAt: "2026-12-23T00:00:01.000Z",
          },
        ],
      }));
      yield* withForwardingEnv(peer.url, () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const repository = yield* BotRepository.BotRepository;
          const mirror = yield* Mirror.BotChatHistoryMirror;
          yield* repository.createBot({ botId: BOT_ID, name: "Forwarding" });
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id
            ) VALUES (
              ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
              'switch-forward-bad'
            )
          `;
          const homeChat = yield* repository.getHomeChat(BOT_ID);
          const result = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
            botId: BOT_ID,
            text: "Hello from H",
            commandId: "cmd-forward-bad",
            chatId: homeChat.chatId,
          });
          assert.equal(result.replyText, "Remote reply");
          assert.equal(result.mirrorDropped, 1);
          const history = yield* mirror.readChatHistory({ chatId: "home:remote", generation: 3 });
          assert.deepEqual(
            history.map((segment) => [segment.role, segment.text]),
            [
              ["user", "Hello from H"],
              ["assistant", "Remote reply"],
            ],
          );
        }),
      );
    }),
);

it.effect("fails closed with coordinator_unavailable when coordinator state cannot be read", () =>
  withForwardingEnv("http://127.0.0.1:9", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repository = yield* BotRepository.BotRepository;
      yield* repository.createBot({ botId: BOT_ID, name: "Broken Coordinator" });
      yield* sql`DROP TABLE bot_coordinator_state`;
      const refused = yield* Effect.flip(
        BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
          botId: BOT_ID,
          text: "Must not run",
          commandId: "cmd-broken-1",
          chatId: "home",
        }),
      );
      assert.equal(refused._tag, "BotSwitchPeerError");
      if (refused._tag === "BotSwitchPeerError") {
        assert.equal(refused.code, "coordinator_unavailable");
      }
    }),
  ),
);

it.effect(
  "sendBotThreadTurn gates on the active coordinator and still allows no coordinator row",
  () =>
    withForwardingEnv("http://127.0.0.1:9", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const repository = yield* BotRepository.BotRepository;
        const database = yield* BotPersistence.BotDatabase;
        yield* repository.createBot({ botId: BOT_ID, name: "Thread Turn" });
        const sent: Array<unknown> = [];
        const threadControl = {
          getState: () =>
            Effect.succeed({
              state: "bot_managed" as const,
              botId: BOT_ID,
              bindingId: "binding-1",
              controlVersion: 1,
            }),
        } as unknown as ThreadControlStore.ThreadControlStore["Service"];
        const threadManagement = {
          getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project-1") }),
          sendToThread: (input: unknown) =>
            Effect.sync(() => {
              sent.push(input);
              return { run: { id: RunId.make("run-1") } };
            }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];
        yield* sql`
        INSERT INTO bot_coordinator_state (
          bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
        ) VALUES (${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z')
      `;
        const refused = yield* Effect.flip(
          BotRuntimeLayer.sendBotThreadTurn(
            { threadManagement, threadControl, database },
            {
              environmentId: EnvironmentId.make(LOCAL_MACHINE),
              botId: BOT_ID,
              threadId: "thread-1",
              text: "Must not send",
              commandId: "cmd-thread-1",
              messageId: "msg-thread-1",
              mode: "queue",
              createdBy: "agent",
            },
          ),
        );
        assert.equal(refused._tag, "BotAutomationDispatchError");
        assert.equal(refused.code, "coordinator_not_active");
        assert.include(refused.reason ?? "", "coordinator_not_active");
        assert.lengthOf(sent, 0);

        yield* sql`DELETE FROM bot_coordinator_state WHERE bot_id = ${BOT_ID}`;
        const allowed = yield* BotRuntimeLayer.sendBotThreadTurn(
          { threadManagement, threadControl, database },
          {
            environmentId: EnvironmentId.make(LOCAL_MACHINE),
            botId: BOT_ID,
            threadId: "thread-1",
            text: "Can send without a coordinator row",
            commandId: "cmd-thread-2",
            messageId: "msg-thread-2",
            mode: "queue",
            createdBy: "agent",
          },
        );
        assert.equal(String(allowed.run.id), "run-1");
        assert.lengthOf(sent, 1);
      }),
    ),
);

it.effect("peer requests refuse redirects and cap response bodies", () =>
  Effect.gen(function* () {
    const seen: Array<RequestInit | undefined> = [];
    const redirecting = ((_input: unknown, init?: RequestInit) => {
      seen.push(init);
      return Promise.resolve(
        new Response(null, {
          status: 307,
          headers: { location: "http://127.0.0.1:9/steal" },
        }),
      );
    }) as typeof fetch;
    const redirected = yield* Effect.flip(
      BotCoordinatorSwitch.executeRemoteBotTurn(
        { url: "http://127.0.0.1:9", token: "secret", fetchImpl: redirecting },
        {
          targetMachineId: REMOTE_MACHINE,
          botId: BOT_ID,
          expectedEpoch: 2,
          commandId: "cmd-redirect",
          text: "hi",
          target: { chatId: "home", kind: "home" },
        },
      ),
    );
    assert.equal(redirected._tag, "BotSwitchPeerError");
    assert.equal(seen[0]?.redirect, "manual");
    assert.include(redirected.reason, "redirect");

    const oversized = (() => {
      const response = new Response("small", { status: 200 });
      response.headers.set(
        "content-length",
        String(BotCoordinatorSwitch.BOT_SWITCH_PEER_MAX_BODY_BYTES + 1),
      );
      return Promise.resolve(response);
    }) as typeof fetch;
    const tooLarge = yield* Effect.flip(
      BotCoordinatorSwitch.executeRemoteBotTurn(
        { url: "http://127.0.0.1:9", fetchImpl: oversized },
        {
          targetMachineId: REMOTE_MACHINE,
          botId: BOT_ID,
          expectedEpoch: 2,
          commandId: "cmd-too-large",
          text: "hi",
          target: { chatId: "home", kind: "home" },
        },
      ),
    );
    assert.equal(tooLarge._tag, "BotSwitchPeerError");
    assert.include(tooLarge.reason, "could not be read");
  }),
);

const asExecuteLocalTurn = (
  repository: BotRepository.BotRepository["Service"],
  conversation: unknown,
  threadManagement: unknown,
) =>
  BotSwitchPeerHttp.makeExecuteLocalTurn({
    localMachineId: LOCAL_MACHINE,
    repository,
    conversation: conversation as BotConversationService.BotConversationService["Service"],
    threadManagement:
      threadManagement as ThreadManagementService.ThreadManagementService["Service"],
  });

it.effect(
  "refuses a turn whose side chat is closed or missing and never answers in the Home chat",
  () =>
    withForwardingEnv("http://127.0.0.1:9", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const repository = yield* BotRepository.BotRepository;
        yield* repository.createBot({ botId: BOT_ID, name: "Targets" });
        const home = yield* repository.getHomeChat(BOT_ID);
        const side = yield* repository.createChat({ botId: BOT_ID, kind: "side", title: "Side" });
        yield* repository.closeChat(side.chatId);
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
          ) VALUES (${BOT_ID}, ${LOCAL_MACHINE}, 1, 'active', NULL, '2026-12-23T00:00:00.000Z')
        `;
        const sent: Array<unknown> = [];
        const conversation = {
          ensureChatReady: () => Effect.die("a refused target must never be made ready"),
          getChatLocation: () => Effect.succeedNone,
        };
        const threadManagement = {
          getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project-1") }),
          sendToThread: (input: unknown) =>
            Effect.sync(() => {
              sent.push(input);
              return { run: { id: RunId.make("run-local") } };
            }),
        };
        const closed = yield* Effect.flip(
          BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
            botId: BOT_ID,
            text: "Answer in the closed side chat",
            commandId: "cmd-closed-side",
            chatId: side.chatId,
          }).pipe(
            Effect.provideService(
              BotConversationService.BotConversationService,
              conversation as unknown as BotConversationService.BotConversationService["Service"],
            ),
            Effect.provideService(
              ThreadManagementService.ThreadManagementService,
              threadManagement as unknown as ThreadManagementService.ThreadManagementService["Service"],
            ),
          ),
        );
        assert.equal(closed._tag, "BotSwitchPeerError");
        if (closed._tag === "BotSwitchPeerError") {
          assert.equal(closed.code, "target_chat_closed");
        }
        const missing = yield* Effect.flip(
          BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
            botId: BOT_ID,
            text: "Answer in a chat that does not exist",
            commandId: "cmd-missing-side",
            chatId: "chat-nobody-created",
          }).pipe(
            Effect.provideService(
              BotConversationService.BotConversationService,
              conversation as unknown as BotConversationService.BotConversationService["Service"],
            ),
            Effect.provideService(
              ThreadManagementService.ThreadManagementService,
              threadManagement as unknown as ThreadManagementService.ThreadManagementService["Service"],
            ),
          ),
        );
        assert.equal(missing._tag, "BotSwitchPeerError");
        if (missing._tag === "BotSwitchPeerError") {
          assert.equal(missing.code, "target_chat_missing");
        }
        assert.lengthOf(sent, 0, "no turn may land in any chat, Home included");

        // The receiving machine refuses a turn with no target and a closed target, and never
        // falls through to its Home chat.
        const prepared = asExecuteLocalTurn(
          repository,
          {
            ensureChatReady: () => Effect.die("a refused target must never be made ready"),
            getChatLocation: () => Effect.succeedNone,
          },
          threadManagement,
        );
        const noTarget = yield* Effect.flip(
          prepared({
            targetMachineId: LOCAL_MACHINE,
            botId: BOT_ID,
            expectedEpoch: 1,
            commandId: "cmd-no-target",
            text: "hi",
          }),
        );
        assert.equal(noTarget._tag, "BotSwitchPeerError");
        if (noTarget._tag === "BotSwitchPeerError") {
          assert.equal(noTarget.code, "target_chat_missing");
        }
        const closedRemote = yield* Effect.flip(
          prepared({
            targetMachineId: LOCAL_MACHINE,
            botId: BOT_ID,
            expectedEpoch: 1,
            commandId: "cmd-closed-remote",
            text: "hi",
            target: { chatId: side.chatId, kind: "side" },
          }),
        );
        assert.equal(closedRemote._tag, "BotSwitchPeerError");
        if (closedRemote._tag === "BotSwitchPeerError") {
          assert.equal(closedRemote.code, "target_chat_closed");
        }
        const missingHome = yield* Effect.flip(
          prepared({
            targetMachineId: LOCAL_MACHINE,
            botId: BOT_ID,
            expectedEpoch: 1,
            commandId: "cmd-missing-home-remote",
            text: "hi",
            target: { chatId: "home-nobody-migrated", kind: "home" },
          }),
        );
        assert.equal(missingHome._tag, "BotSwitchPeerError");
        if (missingHome._tag === "BotSwitchPeerError") {
          assert.equal(missingHome.code, "target_chat_missing");
        }
        assert.lengthOf(sent, 0, "a refused remote target never sends on Home");
        assert.equal(home.kind, "home");

        // A side chat H holds but this machine has never seen is materialized on demand, then
        // gets its native thread from the normal chat-ready path.
        const demanded = yield* repository.createChat({
          botId: BOT_ID,
          kind: "side",
          chatId: "chat-side-only-on-h",
          title: "Side",
        });
        assert.equal(demanded.chatId, "chat-side-only-on-h");
        const readyCalls: Array<string> = [];
        const withMaterialization = asExecuteLocalTurn(
          repository,
          {
            getChatLocation: () => Effect.succeedNone,
            ensureChatReady: (botId: string, chatId: string) =>
              Effect.sync(() => {
                readyCalls.push(`${botId}:${chatId}`);
                return { threadId: null, chat: { chatId } };
              }),
          },
          threadManagement,
        );
        const notReady = yield* Effect.flip(
          withMaterialization({
            targetMachineId: LOCAL_MACHINE,
            botId: BOT_ID,
            expectedEpoch: 1,
            commandId: "cmd-materialized",
            text: "hi",
            target: {
              chatId: "chat-materialized-on-demand",
              kind: "side",
              title: "Materialized",
            },
          }),
        );
        assert.equal(notReady._tag, "BotSwitchPeerError");
        if (notReady._tag === "BotSwitchPeerError") {
          assert.equal(notReady.code, "chat_not_ready");
        }
        assert.deepEqual(readyCalls, [`${BOT_ID}:chat-materialized-on-demand`]);
        const materialized = yield* repository.listChats(BOT_ID);
        assert.isTrue(
          materialized.some((chat) => chat.chatId === "chat-materialized-on-demand"),
          "H's side chat is created on demand here",
        );
        assert.lengthOf(sent, 0);
      }),
    ),
);

it.effect("refuses a target whose addressed binding generation is older than this machine's", () =>
  withForwardingEnv("http://127.0.0.1:9", () =>
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      yield* repository.createBot({ botId: BOT_ID, name: "Stale Target" });
      const side = yield* repository.createChat({ botId: BOT_ID, kind: "side", title: "Side" });
      const prepared = asExecuteLocalTurn(
        repository,
        {
          getChatLocation: () =>
            Effect.succeedSome({ state: "ready", generation: 2, ref: {} } as never),
          ensureChatReady: () => Effect.die("a stale target must never be made ready"),
        },
        { getThreadShell: () => Effect.die("no shell is read for a stale target") },
      );
      const stale = yield* Effect.flip(
        prepared({
          targetMachineId: LOCAL_MACHINE,
          botId: BOT_ID,
          expectedEpoch: 1,
          commandId: "cmd-stale-target",
          text: "hi",
          target: { chatId: side.chatId, kind: "side", generation: 1 },
        }),
      );
      assert.equal(stale._tag, "BotSwitchPeerError");
      if (stale._tag === "BotSwitchPeerError") {
        assert.equal(stale.code, "target_binding_stale");
      }
    }),
  ),
);

it.effect("keeps multi-turn cross-machine history in H's order on the second turn too", () =>
  Effect.gen(function* () {
    const peer = yield* startPeerServer((body) => {
      const commandId = String(body["commandId"]);
      const turn = commandId === "cmd-turn-1" ? 0 : 2;
      const occurredAt = (seconds: number) => `2026-12-23T00:00:0${turn + seconds}.000Z`;
      return {
        ok: true,
        machineId: REMOTE_MACHINE,
        botId: String(body["botId"]),
        botEpoch: Number(body["expectedEpoch"]),
        chatId: "chat-shared",
        threadId: "thread-shared",
        generation: 1,
        runId: `run-${commandId}`,
        replyText: `reply for ${commandId}`,
        // Both turns reuse originSeq 0 and 1, the bug that used to interleave them.
        events: [
          {
            originEventId: `${commandId}:user`,
            originSeq: 0,
            role: "user",
            commandId,
            messageId: `bot-switch-user-message:${commandId}`,
            text: `question for ${commandId}`,
            status: "complete",
            occurredAt: occurredAt(0),
          },
          {
            originEventId: `${commandId}:assistant`,
            originSeq: 1,
            role: "assistant",
            commandId,
            messageId: `assistant-${commandId}`,
            text: `reply for ${commandId}`,
            status: "complete",
            occurredAt: occurredAt(1),
          },
        ],
      };
    });
    yield* withForwardingEnv(peer.url, () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const repository = yield* BotRepository.BotRepository;
        const mirror = yield* Mirror.BotChatHistoryMirror;
        yield* repository.createBot({ botId: BOT_ID, name: "History" });
        const home = yield* repository.getHomeChat(BOT_ID);
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
            active_switch_id
          ) VALUES (
            ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
            'switch-history'
          )
        `;
        for (const commandId of ["cmd-turn-1", "cmd-turn-2"]) {
          yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
            botId: BOT_ID,
            text: `question for ${commandId}`,
            commandId,
            chatId: home.chatId,
          });
        }
        const history = yield* mirror.readChatHistory({ chatId: "chat-shared" });
        assert.deepEqual(
          history.map((segment) => [segment.role, segment.text, segment.homeSeq]),
          [
            ["user", "question for cmd-turn-1", 1],
            ["assistant", "reply for cmd-turn-1", 2],
            ["user", "question for cmd-turn-2", 3],
            ["assistant", "reply for cmd-turn-2", 4],
          ],
        );
        assert.isTrue(history.every((segment) => segment.homeOrderState === "assigned"));
      }),
    );
  }),
);

it.effect("Home refuses a stale write intent, never overwrites, and commits one revision", () =>
  withForwardingEnv("http://127.0.0.1:9", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const database = yield* BotPersistence.BotDatabase;
      const repository = yield* BotRepository.BotRepository;
      yield* repository.createBot({ botId: BOT_ID, name: "Home Writer" });
      yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "v1" });
      yield* sql`
        INSERT INTO bot_coordinator_state (
          bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
          active_switch_id, home_machine_id
        ) VALUES (
          ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
          'switch-write', ${LOCAL_MACHINE}
        )
      `;
      const commit = BotSwitchPeerHttp.makeCommitHomeWriteIntent({
        localMachineId: LOCAL_MACHINE,
        database,
      });
      const stale = yield* commit({
        botId: BOT_ID,
        sourceMachineId: REMOTE_MACHINE,
        path: "MEMORY.md",
        baseVersion: 0,
        content: "stale overwrite",
        clientRequestId: "intent-stale",
        executionEpoch: 2,
        switchId: "switch-write",
      });
      assert.deepEqual(stale, {
        committed: false,
        reason: "version_conflict",
        currentVersion: 1,
        currentRevision: 1,
        currentContent: "v1",
      });
      const afterStale = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
      assert.equal(afterStale.content, "v1");
      assert.equal(afterStale.revision, 1);

      const foreign = yield* commit({
        botId: BOT_ID,
        sourceMachineId: "machine-other",
        path: "MEMORY.md",
        baseVersion: 1,
        content: "foreign overwrite",
        clientRequestId: "intent-foreign",
        executionEpoch: 2,
        switchId: "switch-write",
      });
      assert.equal(foreign.committed, false);
      if (!foreign.committed && foreign.reason === "authority_rejected") {
        assert.isTrue(foreign.detail.startsWith("coordinator_unavailable:"));
      } else {
        assert.fail("foreign coordinator must be rejected as authority_rejected");
      }

      const classify = (input: {
        readonly sourceMachineId?: string;
        readonly executionEpoch?: number;
        readonly switchId?: string;
        readonly clientRequestId: string;
      }) =>
        commit({
          botId: BOT_ID,
          sourceMachineId: input.sourceMachineId ?? REMOTE_MACHINE,
          path: "MEMORY.md",
          baseVersion: 1,
          content: "classification probe",
          clientRequestId: input.clientRequestId,
          executionEpoch: input.executionEpoch ?? 2,
          switchId: input.switchId ?? "switch-write",
        });
      const refusalCode = (input: Parameters<typeof classify>[0]) =>
        classify(input).pipe(
          Effect.map((result) => {
            assert.equal(result.committed, false);
            if (result.committed) return "";
            if (result.reason !== "authority_rejected") return "";
            return result.detail.slice(0, result.detail.indexOf(":"));
          }),
        );

      yield* sql`
        UPDATE bot_coordinator_state SET status = 'paused_switching' WHERE bot_id = ${BOT_ID}
      `;
      assert.equal(
        yield* refusalCode({ clientRequestId: "classify-switching" }),
        "coordinator_switching",
      );
      yield* sql`
        UPDATE bot_coordinator_state SET status = 'recovering' WHERE bot_id = ${BOT_ID}
      `;
      assert.equal(
        yield* refusalCode({ clientRequestId: "classify-recovering" }),
        "coordinator_recovering",
      );
      yield* sql`
        UPDATE bot_coordinator_state SET status = 'active' WHERE bot_id = ${BOT_ID}
      `;
      assert.equal(
        yield* refusalCode({ clientRequestId: "classify-epoch", executionEpoch: 3 }),
        "epoch_mismatch",
      );
      assert.equal(
        yield* refusalCode({ clientRequestId: "classify-switch", switchId: "switch-other" }),
        "switch_mismatch",
      );
      yield* sql`
        UPDATE bot_coordinator_state SET home_machine_id = 'machine-other' WHERE bot_id = ${BOT_ID}
      `;
      assert.equal(yield* refusalCode({ clientRequestId: "classify-not-home" }), "not_home");
      yield* sql`
        UPDATE bot_coordinator_state SET home_machine_id = ${LOCAL_MACHINE} WHERE bot_id = ${BOT_ID}
      `;
      yield* sql`UPDATE bots SET status = 'paused' WHERE bot_id = ${BOT_ID}`;
      assert.equal(yield* refusalCode({ clientRequestId: "classify-paused" }), "bot_paused");
      yield* sql`UPDATE bots SET status = 'archived' WHERE bot_id = ${BOT_ID}`;
      assert.equal(yield* refusalCode({ clientRequestId: "classify-archived" }), "bot_archived");
      yield* sql`UPDATE bots SET status = 'active' WHERE bot_id = ${BOT_ID}`;

      const committed = yield* commit({
        botId: BOT_ID,
        sourceMachineId: REMOTE_MACHINE,
        path: "MEMORY.md",
        baseVersion: 1,
        content: "v2",
        clientRequestId: "intent-ok",
        executionEpoch: 2,
        switchId: "switch-write",
      });
      assert.deepEqual(committed, { committed: true, revision: 2, replayed: false });
      const replay = yield* commit({
        botId: BOT_ID,
        sourceMachineId: REMOTE_MACHINE,
        path: "MEMORY.md",
        baseVersion: 1,
        content: "v2",
        clientRequestId: "intent-ok",
        executionEpoch: 2,
        switchId: "switch-write",
      });
      assert.deepEqual(replay, { committed: true, revision: 2, replayed: true });
      const after = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
      assert.equal(after.content, "v2");
      assert.equal(after.revision, 2);
      const revisions = yield* sql<{ readonly revision: number }>`
        SELECT revision FROM bot_memory_revisions
        WHERE bot_id = ${BOT_ID} AND path = 'MEMORY.md'
        ORDER BY revision
      `;
      assert.deepEqual(
        revisions.map((row) => Number(row.revision)),
        [1, 2],
      );
    }),
  ),
);

it.effect(
  "the machine holding a pending intent retries it against the current Home and keeps one revision",
  () =>
    Effect.gen(function* () {
      const homeRevisions: Array<{
        readonly clientRequestId: string;
        readonly path: string;
        readonly content: string;
        readonly revision: number;
      }> = [];
      let homeVersion = 1;
      const peer = yield* startPeerServer((body, path) => {
        if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
        const clientRequestId = String(body["clientRequestId"]);
        const content = String(body["content"]);
        const existing = homeRevisions.find(
          (revision) => revision.clientRequestId === clientRequestId,
        );
        if (existing !== undefined) {
          if (existing.path === String(body["path"]) && existing.content === content) {
            return { committed: true, revision: existing.revision, replayed: true };
          }
          return { committed: false, reason: "version_conflict", currentVersion: homeVersion };
        }
        if (Number(body["baseVersion"]) !== homeVersion) {
          return { committed: false, reason: "version_conflict", currentVersion: homeVersion };
        }
        homeVersion += 1;
        homeRevisions.push({
          clientRequestId,
          path: String(body["path"]),
          content,
          revision: homeVersion,
        });
        return { committed: true, revision: homeVersion, replayed: false };
      });
      yield* withForwardingEnv(
        "http://127.0.0.1:9",
        (env) =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const database = yield* BotPersistence.BotDatabase;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const workingPeerLinks = {
              resolve: () =>
                Effect.succeed({
                  link: {},
                  url: peer.url,
                  token: PEER_TOKEN,
                  capabilities: {},
                }),
            } as unknown as PeerLinks.PeerLinks["Service"];
            yield* repository.createBot({ botId: BOT_ID, name: "Retry On Executor" });
            yield* repository.writeHomeFile({
              botId: BOT_ID,
              path: "MEMORY.md",
              content: "before",
            });
            yield* sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
                'switch-current', ${LOCAL_MACHINE}
              )
            `;
            const recordIntent = (input: {
              readonly clientRequestId: string;
              readonly content: string;
              readonly baseVersion: number;
            }) =>
              database.transaction(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                    botId: BOT_ID,
                    path: "MEMORY.md",
                    content: input.content,
                    baseVersion: input.baseVersion,
                    clientRequestId: input.clientRequestId,
                    executionEnvironmentId: REMOTE_MACHINE,
                    // Stale on purpose: retry must use the current coordinator epoch, not this.
                    executionEpoch: 1,
                    source: "mcp",
                  }),
                ),
              );

            // Home unreachable: the row stays pending, records the failed attempt, and a later
            // retry still succeeds.
            const unreachableIntent = yield* recordIntent({
              clientRequestId: "intent-cross-unreachable",
              content: "written from B",
              baseVersion: 1,
            });
            const stillPending = yield* bots.retryHomeWriteIntent({
              botId: BOT_ID,
              intentId: unreachableIntent.intentId,
            });
            assert.equal(stillPending.status, "pending");
            assert.equal(stillPending.attemptCount, 1);
            assert.isString(stillPending.lastError);
            assert.lengthOf(homeRevisions, 0);
            assert.lengthOf(peer.requests, 0);

            const committed = yield* bots
              .retryHomeWriteIntent({
                botId: BOT_ID,
                intentId: unreachableIntent.intentId,
              })
              .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
            assert.equal(committed.status, "committed");
            assert.equal(committed.committedRevision, 2);
            assert.equal(committed.attemptCount, 2);
            assert.lengthOf(homeRevisions, 1);
            assert.lengthOf(peer.requests, 1);
            assert.equal(peer.requests[0]?.["clientRequestId"], "intent-cross-unreachable");
            assert.equal(peer.requests[0]?.["executionEpoch"], 2);
            assert.equal(peer.requests[0]?.["switchId"], "switch-current");
            const snapshot = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
            assert.equal(snapshot.content, "written from B");
            assert.equal(snapshot.revision, 2);

            // A committed row is returned as-is: no new request, no second revision.
            const alreadyCommitted = yield* bots
              .retryHomeWriteIntent({
                botId: BOT_ID,
                intentId: unreachableIntent.intentId,
              })
              .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
            assert.equal(alreadyCommitted.status, "committed");
            assert.equal(alreadyCommitted.committedRevision, 2);
            assert.equal(alreadyCommitted.attemptCount, 2);
            assert.lengthOf(peer.requests, 1);
            assert.lengthOf(homeRevisions, 1);

            // H already committed this clientRequestId though B still had it pending: the retry
            // gets H's replayed revision and never mints another one.
            homeVersion = 3;
            homeRevisions.push({
              clientRequestId: "intent-cross-replayed",
              path: "MEMORY.md",
              content: "already on H",
              revision: 3,
            });
            const replayedIntent = yield* recordIntent({
              clientRequestId: "intent-cross-replayed",
              content: "already on H",
              baseVersion: 2,
            });
            const replayed = yield* bots
              .retryHomeWriteIntent({
                botId: BOT_ID,
                intentId: replayedIntent.intentId,
              })
              .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
            assert.equal(replayed.status, "committed");
            assert.equal(replayed.committedRevision, 3);
            assert.lengthOf(homeRevisions, 2);
            const replayedSnapshot = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
            assert.equal(replayedSnapshot.content, "already on H");
            assert.equal(replayedSnapshot.revision, 3);

            // A stale base conflicts: Home keeps its content and B keeps both the proposal and the
            // conflict reason naming the current version.
            const conflictIntent = yield* recordIntent({
              clientRequestId: "intent-cross-conflict",
              content: "stale from B",
              baseVersion: 1,
            });
            const conflicted = yield* bots
              .retryHomeWriteIntent({
                botId: BOT_ID,
                intentId: conflictIntent.intentId,
              })
              .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
            assert.equal(conflicted.status, "conflict");
            assert.equal(conflicted.content, "stale from B");
            assert.include(conflicted.conflictReason ?? "", "latest revision is 3");
            assert.equal(conflicted.attemptCount, 1);
            assert.lengthOf(homeRevisions, 2);
            const afterConflict = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
            assert.equal(afterConflict.content, "already on H");
            assert.equal(afterConflict.revision, 3);
            assert.isTrue(env.stateDir.length > 0);
          }),
        REMOTE_MACHINE,
      );
    }),
);

it.effect("an interleaved retry that times out cannot revert a committed write intent", () =>
  Effect.gen(function* () {
    let arrivals = 0;
    let resolveFirstArrived!: () => void;
    const firstArrived = new Promise<void>((resolve) => {
      resolveFirstArrived = resolve;
    });
    let resolveBothArrived!: () => void;
    const bothArrived = new Promise<void>((resolve) => {
      resolveBothArrived = resolve;
    });
    let releaseFirstResponse!: () => void;
    const firstResponseGate = new Promise<void>((resolve) => {
      releaseFirstResponse = resolve;
    });
    let releaseSecondResponse!: () => void;
    const secondResponseGate = new Promise<void>((resolve) => {
      releaseSecondResponse = resolve;
    });
    const peer = yield* startPeerServer(async (body, path) => {
      if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
      const arrival = ++arrivals;
      if (arrival === 1) {
        resolveFirstArrived();
        await firstResponseGate;
        return { committed: true, revision: 2, replayed: false };
      }
      if (arrival === 2) {
        resolveBothArrived();
        await secondResponseGate;
        return { committed: false, reason: "unknown", detail: "timed out" };
      }
      throw new Error("unexpected extra attempt");
    });
    yield* withForwardingEnv(
      "http://127.0.0.1:9",
      (env) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const bots = yield* BotService.BotService;
          const workingPeerLinks = {
            resolve: () =>
              Effect.succeed({
                link: {},
                url: peer.url,
                token: PEER_TOKEN,
                capabilities: {},
              }),
          } as unknown as PeerLinks.PeerLinks["Service"];
          yield* repository.createBot({ botId: BOT_ID, name: "Concurrent Retry" });
          yield* repository.writeHomeFile({
            botId: BOT_ID,
            path: "MEMORY.md",
            content: "before",
          });
          yield* sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
                'switch-current', ${LOCAL_MACHINE}
              )
            `;
          const intent = yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                botId: BOT_ID,
                path: "MEMORY.md",
                content: "committed by one retry",
                baseVersion: 1,
                clientRequestId: "intent-interleaved-commit-timeout",
                executionEnvironmentId: REMOTE_MACHINE,
                executionEpoch: 2,
                source: "mcp",
              }),
            ),
          );
          const retry = () =>
            bots
              .retryHomeWriteIntent({ botId: BOT_ID, intentId: intent.intentId })
              .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
          const first = yield* retry().pipe(Effect.forkChild({ startImmediately: true }));
          yield* Effect.promise(() => firstArrived);
          const second = yield* retry().pipe(Effect.forkChild({ startImmediately: true }));
          yield* Effect.promise(() => bothArrived);
          releaseFirstResponse();
          const firstResult = yield* Fiber.join(first);
          assert.equal(firstResult.status, "committed");
          assert.equal(firstResult.committedRevision, 2);
          releaseSecondResponse();
          const secondResult = yield* Fiber.join(second);
          const row = yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
                botId: BOT_ID,
                intentId: intent.intentId,
              }),
            ),
          );
          assert.equal(row?.status, "committed");
          assert.equal(row?.committedRevision, 2);
          assert.equal(row?.attemptCount, 2);
          assert.isNull(row?.conflictReason);
          assert.isNull(row?.lastError);
          assert.equal(secondResult.status, "committed");
          assert.equal(secondResult.committedRevision, 2);
          assert.equal(secondResult.attemptCount, 2);
          assert.isTrue(env.stateDir.length > 0);
        }),
      REMOTE_MACHINE,
    );
  }),
);

it.effect("late retry answers after abandon keep the rejected row and the owner's evidence", () =>
  Effect.gen(function* () {
    interface RetryGate {
      readonly late: "pending" | "conflict";
      readonly arrived: Promise<void>;
      readonly resolveArrived: () => void;
      readonly gate: Promise<void>;
      readonly release: () => void;
    }
    const gates = new Map<string, RetryGate>();
    const peer = yield* startPeerServer(async (body, path) => {
      if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
      if (Number(body["baseVersion"]) === Number.MAX_SAFE_INTEGER) {
        return { committed: false, reason: "version_conflict", currentVersion: 1 };
      }
      const gate = gates.get(String(body["clientRequestId"]));
      if (gate === undefined) throw new Error("unexpected write intent retry");
      gate.resolveArrived();
      await gate.gate;
      return gate.late === "conflict"
        ? { committed: false, reason: "version_conflict", currentVersion: 1 }
        : { committed: false, reason: "unknown", detail: "timed out" };
    });
    yield* withForwardingEnv(
      "http://127.0.0.1:9",
      (env) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const bots = yield* BotService.BotService;
          const workingPeerLinks = {
            resolve: () =>
              Effect.succeed({
                link: {},
                url: peer.url,
                token: PEER_TOKEN,
                capabilities: {},
              }),
          } as unknown as PeerLinks.PeerLinks["Service"];
          yield* repository.createBot({ botId: BOT_ID, name: "Abandon In Flight" });
          yield* repository.writeHomeFile({
            botId: BOT_ID,
            path: "MEMORY.md",
            content: "before",
          });
          yield* sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
                'switch-current', ${LOCAL_MACHINE}
              )
            `;
          const runScenario = (input: {
            readonly id: string;
            readonly late: "pending" | "conflict";
          }) =>
            Effect.gen(function* () {
              let resolveArrived!: () => void;
              const arrived = new Promise<void>((resolve) => {
                resolveArrived = resolve;
              });
              let release!: () => void;
              const gate = new Promise<void>((resolve) => {
                release = resolve;
              });
              gates.set(input.id, {
                late: input.late,
                arrived,
                resolveArrived,
                gate,
                release,
              });
              const intent = yield* database.transaction(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                    botId: BOT_ID,
                    path: "MEMORY.md",
                    content: `proposal ${input.id}`,
                    baseVersion: 1,
                    clientRequestId: input.id,
                    executionEnvironmentId: REMOTE_MACHINE,
                    executionEpoch: 2,
                    source: "mcp",
                  }),
                ),
              );
              const retryFiber = yield* bots
                .retryHomeWriteIntent({ botId: BOT_ID, intentId: intent.intentId })
                .pipe(
                  Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks),
                  Effect.forkChild({ startImmediately: true }),
                );
              yield* Effect.promise(() => arrived);
              const abandoned = yield* bots
                .abandonHomeWriteIntent({
                  botId: BOT_ID,
                  intentId: intent.intentId,
                  note: "owner changed their mind",
                })
                .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
              assert.equal(abandoned.status, "rejected");
              assert.include(abandoned.lastError ?? "", "abandoned_by_owner:");
              assert.include(abandoned.lastError ?? "", "owner changed their mind");
              release();
              yield* Fiber.join(retryFiber);
              const row = yield* database.transaction(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
                    botId: BOT_ID,
                    intentId: intent.intentId,
                  }),
                ),
              );
              assert.equal(row?.status, "rejected");
              assert.include(row?.lastError ?? "", "abandoned_by_owner:");
              assert.include(row?.lastError ?? "", "owner changed their mind");
              assert.isNull(row?.conflictReason);
              assert.equal(row?.attemptCount, 1);
              assert.isNull(row?.committedRevision);
            });
          yield* runScenario({ id: "intent-abandon-late-pending", late: "pending" });
          yield* runScenario({ id: "intent-abandon-late-conflict", late: "conflict" });
          assert.isTrue(env.stateDir.length > 0);
        }),
      REMOTE_MACHINE,
    );
  }),
);

it.effect(
  "abandon verifies the commit result first: refuses committed writes and marks unreachable checks",
  () =>
    Effect.gen(function* () {
      const homeRevisions: Array<{
        readonly clientRequestId: string;
        readonly path: string;
        readonly content: string;
        readonly revision: number;
      }> = [];
      let homeVersion = 1;
      const peer = yield* startPeerServer((body, path) => {
        if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
        const clientRequestId = String(body["clientRequestId"]);
        const content = String(body["content"]);
        const existing = homeRevisions.find(
          (revision) => revision.clientRequestId === clientRequestId,
        );
        if (existing !== undefined) {
          if (existing.path === String(body["path"]) && existing.content === content) {
            return { committed: true, revision: existing.revision, replayed: true };
          }
          return { committed: false, reason: "version_conflict", currentVersion: homeVersion };
        }
        if (Number(body["baseVersion"]) !== homeVersion) {
          return { committed: false, reason: "version_conflict", currentVersion: homeVersion };
        }
        homeVersion += 1;
        homeRevisions.push({
          clientRequestId,
          path: String(body["path"]),
          content,
          revision: homeVersion,
        });
        return { committed: true, revision: homeVersion, replayed: false };
      });
      yield* withForwardingEnv(
        "http://127.0.0.1:9",
        (env) =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const database = yield* BotPersistence.BotDatabase;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const workingPeerLinks = {
              resolve: () =>
                Effect.succeed({
                  link: {},
                  url: peer.url,
                  token: PEER_TOKEN,
                  capabilities: {},
                }),
            } as unknown as PeerLinks.PeerLinks["Service"];
            yield* repository.createBot({ botId: BOT_ID, name: "Abandon On Executor" });
            yield* repository.writeHomeFile({
              botId: BOT_ID,
              path: "MEMORY.md",
              content: "before",
            });
            yield* sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
                'switch-current', ${LOCAL_MACHINE}
              )
            `;
            const recordIntent = (input: {
              readonly clientRequestId: string;
              readonly content: string;
              readonly baseVersion: number;
            }) =>
              database.transaction(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                    botId: BOT_ID,
                    path: "MEMORY.md",
                    content: input.content,
                    baseVersion: input.baseVersion,
                    clientRequestId: input.clientRequestId,
                    executionEnvironmentId: REMOTE_MACHINE,
                    executionEpoch: 1,
                    source: "mcp",
                  }),
                ),
              );

            // Home unreachable: abandon is allowed, but the note records that commit status could
            // not be verified and Home is still untouched.
            const unreachableIntent = yield* recordIntent({
              clientRequestId: "intent-abandon-unreachable",
              content: "never sent",
              baseVersion: 1,
            });
            const abandonedUnreachable = yield* bots.abandonHomeWriteIntent({
              botId: BOT_ID,
              intentId: unreachableIntent.intentId,
              note: "drop it",
            });
            assert.equal(abandonedUnreachable.status, "rejected");
            assert.include(abandonedUnreachable.lastError ?? "", "abandoned_by_owner: drop it");
            assert.include(
              abandonedUnreachable.lastError ?? "",
              "commit status could not be verified",
            );
            assert.include(abandonedUnreachable.lastError ?? "", "提交状态未能核实");
            assert.lengthOf(homeRevisions, 0);
            const beforeReachable = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
            assert.equal(beforeReachable.content, "before");
            assert.equal(beforeReachable.revision, 1);

            // Home reachable and the write was never committed: the probe does not commit it, so
            // abandon succeeds without touching Home.
            const uncommittedIntent = yield* recordIntent({
              clientRequestId: "intent-abandon-reachable",
              content: "also never sent",
              baseVersion: 1,
            });
            const abandonedReachable = yield* bots
              .abandonHomeWriteIntent({
                botId: BOT_ID,
                intentId: uncommittedIntent.intentId,
                note: "not wanted",
              })
              .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
            assert.equal(abandonedReachable.status, "rejected");
            assert.include(abandonedReachable.lastError ?? "", "abandoned_by_owner: not wanted");
            assert.notInclude(abandonedReachable.lastError ?? "", "could not be verified");
            assert.lengthOf(peer.requests, 1);
            assert.equal(peer.requests[0]?.["baseVersion"], Number.MAX_SAFE_INTEGER);
            assert.lengthOf(homeRevisions, 0);
            const afterProbe = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
            assert.equal(afterProbe.content, "before");
            assert.equal(afterProbe.revision, 1);

            // Home already committed this clientRequestId: abandon is refused, the row is marked
            // committed, and no second revision is created.
            homeRevisions.push({
              clientRequestId: "intent-abandon-committed",
              path: "MEMORY.md",
              content: "already committed",
              revision: 2,
            });
            homeVersion = 2;
            const committedIntent = yield* recordIntent({
              clientRequestId: "intent-abandon-committed",
              content: "already committed",
              baseVersion: 1,
            });
            const refused = yield* Effect.flip(
              bots
                .abandonHomeWriteIntent({
                  botId: BOT_ID,
                  intentId: committedIntent.intentId,
                  note: "try to abandon",
                })
                .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks)),
            );
            assert.equal(refused._tag, "BotConflictError");
            if (refused._tag === "BotConflictError") {
              assert.include(refused.message, "already committed");
              assert.notInclude(refused.message.toLowerCase(), "undo");
            }
            const committedRow = yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
                  botId: BOT_ID,
                  intentId: committedIntent.intentId,
                }),
              ),
            );
            assert.equal(committedRow?.status, "committed");
            assert.equal(committedRow?.committedRevision, 2);
            assert.lengthOf(homeRevisions, 1);
            assert.equal(peer.requests.at(-1)?.["baseVersion"], Number.MAX_SAFE_INTEGER);
            const afterRefusal = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
            assert.equal(afterRefusal.content, "before");
            assert.equal(afterRefusal.revision, 1);
            assert.isTrue(env.stateDir.length > 0);
          }),
        REMOTE_MACHINE,
      );
    }),
);

it.effect(
  "a write intent whose Home is unreachable is not reported as success and stays recoverable",
  () =>
    Effect.gen(function* () {
      const peer = yield* startPeerServer((body, path) => {
        if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
        if (body["clientRequestId"] === "intent-conflict") {
          return { committed: false, reason: "version_conflict", currentVersion: 2 };
        }
        return { committed: true, revision: 2, replayed: false };
      });
      yield* withForwardingEnv("http://127.0.0.1:9", (env) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const mcp = yield* BotMcpService.BotMcpService;
          yield* repository.createBot({ botId: BOT_ID, name: "Remote Writer" });
          const home = yield* repository.getHomeChat(BOT_ID);
          yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "before" });
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id, home_machine_id
            ) VALUES (
              ${BOT_ID}, 'machine-b', 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
              'switch-b', 'machine-h'
            )
          `;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                  botId: BOT_ID,
                  environmentId: "machine-b",
                  threadId: "thread-b",
                  providerInstanceId: "codex",
                  providerSessionId: "session-b",
                  bindingId: `chat:${home.chatId}:g1`,
                  botEpoch: 2,
                  roleKind: "conversation",
                  controlVersion: 0,
                });
                const nowIso = "2026-12-23T00:00:00.000Z";
                yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                    is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    ${home.chatId}, 1, ${BOT_ID}, 'machine-b', 'thread-b', 'ready', NULL, 1, NULL,
                    ${nowIso}, ${nowIso}
                  )
                `;
              }),
            ),
          );
          const scope = {
            environmentId: EnvironmentId.make("machine-b"),
            thread: {
              threadId: ThreadId.make("thread-b"),
              providerInstanceId: "codex",
              providerSessionId: "session-b",
            },
          } as never;
          const unreachable = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-1",
              path: "MEMORY.md",
              content: "written on B",
              baseVersion: 1,
            }),
          );
          assert.equal(unreachable._tag, "OrchestratorMcpFailure");
          const snapshot = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
          assert.equal(snapshot.content, "before");
          assert.equal(snapshot.revision, 1);
          const pendingRows = yield* sql<{
            readonly status: string;
            readonly base_version: number;
            readonly attempt_count: number;
            readonly last_error: string | null;
          }>`
            SELECT status, base_version, attempt_count, last_error
            FROM bot_home_file_write_intents
            WHERE bot_id = ${BOT_ID} AND client_request_id = 'intent-1'
          `;
          assert.equal(pendingRows[0]?.status, "pending");
          assert.equal(Number(pendingRows[0]?.base_version), 1);
          assert.equal(Number(pendingRows[0]?.attempt_count), 1);
          assert.isString(pendingRows[0]?.last_error);

          // The same clientRequestId retried while Home is reachable is the same intent, and this
          // time it commits and updates this machine's read-only snapshot to H's revision.
          const workingPeerLinks = {
            resolve: () =>
              Effect.succeed({
                link: {},
                url: peer.url,
                token: PEER_TOKEN,
                capabilities: {},
              }),
          } as unknown as PeerLinks.PeerLinks["Service"];
          const recovered = yield* mcp
            .writeMemory(scope, {
              clientRequestId: "intent-1",
              path: "MEMORY.md",
              content: "written on B",
              baseVersion: 1,
            })
            .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
          assert.equal(recovered.revision, 2);
          assert.equal(recovered.content, "written on B");
          const committedRows = yield* sql<{
            readonly status: string;
            readonly committed_revision: number | null;
          }>`
            SELECT status, committed_revision
            FROM bot_home_file_write_intents
            WHERE bot_id = ${BOT_ID} AND client_request_id = 'intent-1'
          `;
          assert.equal(committedRows[0]?.status, "committed");
          assert.equal(Number(committedRows[0]?.committed_revision), 2);
          const afterRecovery = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
          assert.equal(afterRecovery.content, "written on B");
          assert.equal(afterRecovery.revision, 2);

          // A conflicting intent is refused and never overwrites the snapshot.
          const conflict = yield* Effect.flip(
            mcp
              .writeMemory(scope, {
                clientRequestId: "intent-conflict",
                path: "MEMORY.md",
                content: "conflicting write",
                baseVersion: 1,
              })
              .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks)),
          );
          assert.equal(conflict._tag, "OrchestratorMcpFailure");
          const afterConflict = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
          assert.equal(afterConflict.content, "written on B");
          assert.equal(afterConflict.revision, 2);
          const conflictRows = yield* sql<{ readonly status: string }>`
            SELECT status FROM bot_home_file_write_intents
            WHERE bot_id = ${BOT_ID} AND client_request_id = 'intent-conflict'
          `;
          assert.equal(conflictRows[0]?.status, "conflict");

          // A baseVersion-less remote write is refused before anything is sent. The field is
          // required by the contract, so the call is cast to keep exercising the runtime guard an
          // older or hand-written client could still hit.
          const noVersion = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-no-version",
              path: "MEMORY.md",
              content: "no version",
            } as unknown as Parameters<typeof mcp.writeMemory>[1]),
          );
          assert.equal(noVersion._tag, "OrchestratorMcpFailure");
          assert.isTrue(env.stateDir.length > 0);
        }),
      );
    }),
);

it.effect(
  "an unknown or malformed Home answer keeps the intent pending and the same clientRequestId replays to a commit",
  () =>
    Effect.gen(function* () {
      const attempts = new Map<string, number>();
      const peer = yield* startPeerServer((body, path) => {
        if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
        const key = String(body["clientRequestId"]);
        const attempt = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, attempt);
        if (key === "intent-unknown-reason") {
          return { committed: false, reason: "peer_upgraded", detail: "unknown to this build" };
        }
        if (key === "intent-malformed") {
          return {};
        }
        if (key === "intent-rejected") {
          return {
            committed: false,
            reason: "authority_rejected",
            detail: "coordinator_unavailable: not the coordinator",
          };
        }
        // First answer is an unknown reason; the retry with the same clientRequestId commits.
        if (attempt === 1) {
          return { committed: false, reason: "transient_home_busy", detail: "try again" };
        }
        return { committed: true, revision: 2, replayed: true };
      });
      yield* withForwardingEnv(peer.url, (env) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const mcp = yield* BotMcpService.BotMcpService;
          yield* repository.createBot({ botId: BOT_ID, name: "Remote Writer" });
          const home = yield* repository.getHomeChat(BOT_ID);
          yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "before" });
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id, home_machine_id
            ) VALUES (
              ${BOT_ID}, 'machine-b', 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
              'switch-b', 'machine-h'
            )
          `;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                  botId: BOT_ID,
                  environmentId: "machine-b",
                  threadId: "thread-b",
                  providerInstanceId: "codex",
                  providerSessionId: "session-b",
                  bindingId: `chat:${home.chatId}:g1`,
                  botEpoch: 2,
                  roleKind: "conversation",
                  controlVersion: 0,
                });
                const nowIso = "2026-12-23T00:00:00.000Z";
                yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                    is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    ${home.chatId}, 1, ${BOT_ID}, 'machine-b', 'thread-b', 'ready', NULL, 1, NULL,
                    ${nowIso}, ${nowIso}
                  )
                `;
              }),
            ),
          );
          const scope = {
            environmentId: EnvironmentId.make("machine-b"),
            thread: {
              threadId: ThreadId.make("thread-b"),
              providerInstanceId: "codex",
              providerSessionId: "session-b",
            },
          } as never;
          const intentRow = (clientRequestId: string) =>
            sql<{
              readonly status: string;
              readonly committed_revision: number | null;
              readonly attempt_count: number;
              readonly last_error: string | null;
            }>`
              SELECT status, committed_revision, attempt_count, last_error
              FROM bot_home_file_write_intents
              WHERE bot_id = ${BOT_ID} AND client_request_id = ${clientRequestId}
            `;

          // An unknown reason is not an explicit rejection: the intent stays pending and
          // recoverable, and the local snapshot is untouched.
          const unknown = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-unknown-reason",
              path: "MEMORY.md",
              content: "unknown reason write",
              baseVersion: 1,
            }),
          );
          assert.equal(unknown._tag, "OrchestratorMcpFailure");
          if (unknown._tag === "OrchestratorMcpFailure") {
            assert.include(unknown.message, "kept recoverable");
          }
          const unknownRows = yield* intentRow("intent-unknown-reason");
          assert.equal(unknownRows[0]?.status, "pending");
          assert.isNull(unknownRows[0]?.committed_revision);
          assert.isString(unknownRows[0]?.last_error);
          assert.equal((yield* repository.readHomeFile(BOT_ID, "MEMORY.md")).content, "before");

          // A malformed (truncated) Home answer is the same: pending, never terminal.
          const malformed = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-malformed",
              path: "MEMORY.md",
              content: "malformed answer write",
              baseVersion: 1,
            }),
          );
          assert.equal(malformed._tag, "OrchestratorMcpFailure");
          const malformedRows = yield* intentRow("intent-malformed");
          assert.equal(malformedRows[0]?.status, "pending");
          assert.isNull(malformedRows[0]?.committed_revision);
          assert.equal((yield* repository.readHomeFile(BOT_ID, "MEMORY.md")).content, "before");

          // Retrying the same clientRequestId asks H again and commits once H answers.
          const firstTry = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-retry",
              path: "MEMORY.md",
              content: "written on B",
              baseVersion: 1,
            }),
          );
          assert.equal(firstTry._tag, "OrchestratorMcpFailure");
          assert.equal((yield* intentRow("intent-retry"))[0]?.status, "pending");
          const retried = yield* mcp.writeMemory(scope, {
            clientRequestId: "intent-retry",
            path: "MEMORY.md",
            content: "written on B",
            baseVersion: 1,
          });
          assert.equal(retried.revision, 2);
          assert.isTrue(retried.replayed);
          assert.equal(retried.content, "written on B");
          const retriedRows = yield* intentRow("intent-retry");
          assert.equal(retriedRows[0]?.status, "committed");
          assert.equal(Number(retriedRows[0]?.committed_revision), 2);

          // A transient authority refusal (the coordinator is unavailable) stays pending and
          // retryable; a repeat asks H again instead of locking the intent as rejected.
          const rejected = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-rejected",
              path: "MEMORY.md",
              content: "refused write",
              baseVersion: 2,
            }),
          );
          assert.equal(rejected._tag, "OrchestratorMcpFailure");
          const rejectedRows = yield* intentRow("intent-rejected");
          assert.equal(rejectedRows[0]?.status, "pending");
          assert.equal(Number(rejectedRows[0]?.attempt_count), 1);
          assert.include(rejectedRows[0]?.last_error ?? "", "coordinator_unavailable");
          const rejectedAgain = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-rejected",
              path: "MEMORY.md",
              content: "refused write",
              baseVersion: 2,
            }),
          );
          assert.equal(rejectedAgain._tag, "OrchestratorMcpFailure");
          assert.equal(attempts.get("intent-rejected"), 2);
          const rejectedAgainRows = yield* intentRow("intent-rejected");
          assert.equal(rejectedAgainRows[0]?.status, "pending");
          assert.equal(Number(rejectedAgainRows[0]?.attempt_count), 2);
          assert.equal(
            (yield* repository.readHomeFile(BOT_ID, "MEMORY.md")).content,
            "written on B",
          );
          // MCP undo is a local Home write too, so it is refused on the executing machine.
          const undoRefused = yield* Effect.flip(mcp.undoMemory(scope, { revision: 1 }));
          assert.equal(undoRefused._tag, "OrchestratorMcpFailure");
          if (undoRefused._tag === "OrchestratorMcpFailure") {
            assert.include(undoRefused.message, "machine-h");
          }
          assert.isTrue(env.stateDir.length > 0);
        }),
      );
    }),
);

it.effect(
  "a transient paused refusal stays pending and retries after resume, while permanent refusals are rejected",
  () =>
    Effect.gen(function* () {
      const attempts = new Map<string, number>();
      const peer = yield* startPeerServer((body, path) => {
        if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
        const key = String(body["clientRequestId"]);
        const attempt = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, attempt);
        if (key === "intent-paused-resume") {
          if (attempt === 1) {
            return {
              committed: false,
              reason: "authority_rejected",
              detail: "bot_paused: bot bot-forwarding is paused; refusing a Home write",
            };
          }
          return { committed: true, revision: 2, replayed: false };
        }
        if (key === "intent-not-home") {
          return {
            committed: false,
            reason: "authority_rejected",
            detail: "not_home: bot bot-forwarding is homed on machine-other, not machine-h",
          };
        }
        if (key === "intent-archived") {
          return {
            committed: false,
            reason: "authority_rejected",
            detail: "bot_archived: bot bot-forwarding is archived; refusing a Home write",
          };
        }
        throw new Error(`unexpected write intent ${key}`);
      });
      yield* withForwardingEnv(peer.url, (env) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const mcp = yield* BotMcpService.BotMcpService;
          yield* repository.createBot({ botId: BOT_ID, name: "Paused Writer" });
          const home = yield* repository.getHomeChat(BOT_ID);
          yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "before" });
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id, home_machine_id
            ) VALUES (
              ${BOT_ID}, 'machine-b', 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
              'switch-b', 'machine-h'
            )
          `;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                  botId: BOT_ID,
                  environmentId: "machine-b",
                  threadId: "thread-b",
                  providerInstanceId: "codex",
                  providerSessionId: "session-b",
                  bindingId: `chat:${home.chatId}:g1`,
                  botEpoch: 2,
                  roleKind: "conversation",
                  controlVersion: 0,
                });
                const nowIso = "2026-12-23T00:00:00.000Z";
                yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                    is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    ${home.chatId}, 1, ${BOT_ID}, 'machine-b', 'thread-b', 'ready', NULL, 1, NULL,
                    ${nowIso}, ${nowIso}
                  )
                `;
              }),
            ),
          );
          const scope = {
            environmentId: EnvironmentId.make("machine-b"),
            thread: {
              threadId: ThreadId.make("thread-b"),
              providerInstanceId: "codex",
              providerSessionId: "session-b",
            },
          } as never;
          const intentRow = (clientRequestId: string) =>
            sql<{
              readonly status: string;
              readonly committed_revision: number | null;
              readonly attempt_count: number;
              readonly last_error: string | null;
            }>`
              SELECT status, committed_revision, attempt_count, last_error
              FROM bot_home_file_write_intents
              WHERE bot_id = ${BOT_ID} AND client_request_id = ${clientRequestId}
            `;

          // A paused Home is a transient authority refusal: the intent stays pending with the
          // error recorded, and the same clientRequestId succeeds after the bot resumes.
          const paused = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-paused-resume",
              path: "MEMORY.md",
              content: "written after resume",
              baseVersion: 1,
            }),
          );
          assert.equal(paused._tag, "OrchestratorMcpFailure");
          const pausedRow = (yield* intentRow("intent-paused-resume"))[0];
          assert.equal(pausedRow?.status, "pending");
          assert.equal(Number(pausedRow?.attempt_count), 1);
          assert.include(pausedRow?.last_error ?? "", "bot_paused");
          assert.equal((yield* repository.readHomeFile(BOT_ID, "MEMORY.md")).content, "before");

          const resumed = yield* mcp.writeMemory(scope, {
            clientRequestId: "intent-paused-resume",
            path: "MEMORY.md",
            content: "written after resume",
            baseVersion: 1,
          });
          assert.equal(resumed.revision, 2);
          assert.equal(resumed.content, "written after resume");
          const resumedRow = (yield* intentRow("intent-paused-resume"))[0];
          assert.equal(resumedRow?.status, "committed");
          assert.equal(Number(resumedRow?.attempt_count), 2);
          assert.equal(Number(resumedRow?.committed_revision), 2);
          assert.equal(attempts.get("intent-paused-resume"), 2);

          // B's mirrored bot_home_files write emits a bot_changes row so clients see the file.
          const changes = yield* sql<{
            readonly resource_kind: string;
            readonly resource_id: string;
            readonly bot_id: string;
            readonly version: number;
            readonly deleted: number;
          }>`
            SELECT resource_kind, resource_id, bot_id, version, deleted
            FROM bot_changes
            WHERE resource_kind = 'home_file' AND resource_id = ${`${BOT_ID}:MEMORY.md`}
            ORDER BY seq DESC
            LIMIT 1
          `;
          assert.equal(changes[0]?.resource_kind, "home_file");
          assert.equal(changes[0]?.resource_id, `${BOT_ID}:MEMORY.md`);
          assert.equal(changes[0]?.bot_id, BOT_ID);
          assert.equal(Number(changes[0]?.version), 2);
          assert.equal(Number(changes[0]?.deleted), 0);

          // not_home is permanent: the intent is terminal rejected and a repeat never asks H again.
          const notHome = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-not-home",
              path: "MEMORY.md",
              content: "refused by not_home",
              baseVersion: 2,
            }),
          );
          assert.equal(notHome._tag, "OrchestratorMcpFailure");
          const notHomeRow = (yield* intentRow("intent-not-home"))[0];
          assert.equal(notHomeRow?.status, "rejected");
          assert.equal(Number(notHomeRow?.attempt_count), 1);
          assert.include(notHomeRow?.last_error ?? "", "not_home");
          const notHomeAgain = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-not-home",
              path: "MEMORY.md",
              content: "refused by not_home",
              baseVersion: 2,
            }),
          );
          assert.equal(notHomeAgain._tag, "OrchestratorMcpFailure");
          assert.equal(attempts.get("intent-not-home"), 1);
          assert.equal(Number((yield* intentRow("intent-not-home"))[0]?.attempt_count), 1);

          // bot_archived is permanent too.
          const archived = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-archived",
              path: "MEMORY.md",
              content: "refused by bot_archived",
              baseVersion: 2,
            }),
          );
          assert.equal(archived._tag, "OrchestratorMcpFailure");
          const archivedRow = (yield* intentRow("intent-archived"))[0];
          assert.equal(archivedRow?.status, "rejected");
          assert.equal(Number(archivedRow?.attempt_count), 1);
          assert.include(archivedRow?.last_error ?? "", "bot_archived");
          const archivedAgain = yield* Effect.flip(
            mcp.writeMemory(scope, {
              clientRequestId: "intent-archived",
              path: "MEMORY.md",
              content: "refused by bot_archived",
              baseVersion: 2,
            }),
          );
          assert.equal(archivedAgain._tag, "OrchestratorMcpFailure");
          assert.equal(attempts.get("intent-archived"), 1);
          assert.equal(
            (yield* repository.readHomeFile(BOT_ID, "MEMORY.md")).content,
            "written after resume",
          );
          assert.isTrue(env.stateDir.length > 0);
        }),
      );
    }),
);

it.effect("B-side snapshot activation emits bot_changes for every bot_home_files write", () =>
  withForwardingEnv("http://127.0.0.1:9", (env) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const database = yield* BotPersistence.BotDatabase;
      const repository = yield* BotRepository.BotRepository;
      const botId = "bot-activation-changes";
      yield* repository.createBot({ botId, name: "Activated Changes" });
      const content = "# Activated memory\n";
      const bytes = new TextEncoder().encode(content);
      const sha256 = BotHomeSnapshot.sha256Hex(bytes);
      const files = [{ path: "MEMORY.md", sha256, bytes: bytes.byteLength, revision: 1 }];
      const manifest = {
        botId,
        version: 1,
        files,
        manifestDigest: BotHomeSnapshot.computeManifestDigest({ botId, version: 1, files }),
      };
      const blobs = { [sha256]: BotHomeSnapshot.encodeSnapshotBlobPayload(bytes) };
      const prepare = BotSwitchPeerHttp.makePrepareLocalCoordinator(database);
      const commit = BotSwitchPeerHttp.makeCommitLocalCoordinator(database);
      const transfer = {
        snapshotDigest: manifest.manifestDigest,
        materializedDir: `${env.root}/snapshots/${botId}`,
        verifiedFiles: 1,
      };
      yield* prepare({
        machineId: REMOTE_MACHINE,
        botId,
        switchId: "switch-activation-changes",
        expectedNewEpoch: 2,
        transfer,
        manifest,
        blobs,
        homeMachineId: LOCAL_MACHINE,
        leaseExpiresAt: 4_102_444_800_000,
      });
      const activated = yield* commit({
        machineId: REMOTE_MACHINE,
        botId,
        switchId: "switch-activation-changes",
        expectedNewEpoch: 2,
        snapshotDigest: manifest.manifestDigest,
        homeMachineId: LOCAL_MACHINE,
      });
      assert.isTrue(activated.activated);
      const changes = yield* sql<{
        readonly resource_kind: string;
        readonly resource_id: string;
        readonly bot_id: string;
        readonly version: number;
        readonly deleted: number;
      }>`
          SELECT resource_kind, resource_id, bot_id, version, deleted
          FROM bot_changes
          WHERE resource_kind = 'home_file' AND resource_id = ${`${botId}:MEMORY.md`}
        `;
      assert.lengthOf(changes, 1);
      assert.equal(changes[0]?.bot_id, botId);
      assert.equal(Number(changes[0]?.version), 1);
      assert.equal(Number(changes[0]?.deleted), 0);
      const homeFile = yield* repository.readHomeFile(botId, "MEMORY.md");
      assert.equal(homeFile.content, content);
      assert.equal(homeFile.revision, 1);
    }),
  ),
);

it.effect(
  "a Home write the executor never got confirmed survives a restart and completes once",
  () =>
    Effect.gen(function* () {
      const peer = yield* startPeerServer((_body, path) => {
        if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
        return { committed: true, revision: 2, replayed: false };
      });
      yield* withForwardingEnv("http://127.0.0.1:9", () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const mcp = yield* BotMcpService.BotMcpService;
          yield* repository.createBot({ botId: BOT_ID, name: "Restarted Writer" });
          const home = yield* repository.getHomeChat(BOT_ID);
          yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "before" });
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id, home_machine_id
            ) VALUES (
              ${BOT_ID}, 'machine-b', 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
              'switch-b', 'machine-h'
            )
          `;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                  botId: BOT_ID,
                  environmentId: "machine-b",
                  threadId: "thread-b",
                  providerInstanceId: "codex",
                  providerSessionId: "session-b",
                  bindingId: `chat:${home.chatId}:g1`,
                  botEpoch: 2,
                  roleKind: "conversation",
                  controlVersion: 0,
                });
                const nowIso = "2026-12-23T00:00:00.000Z";
                yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                    is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    ${home.chatId}, 1, ${BOT_ID}, 'machine-b', 'thread-b', 'ready', NULL, 1, NULL,
                    ${nowIso}, ${nowIso}
                  )
                `;
              }),
            ),
          );
          const scope = {
            environmentId: EnvironmentId.make("machine-b"),
            thread: {
              threadId: ThreadId.make("thread-b"),
              providerInstanceId: "codex",
              providerSessionId: "session-b",
            },
          } as never;
          const write = {
            clientRequestId: "intent-restart",
            path: "MEMORY.md",
            content: "written after the restart",
            baseVersion: 1,
          };

          // Home is unreachable, so the intent is recorded here and the write is refused: this
          // machine never reports an unconfirmed Home write as a success.
          const unreachable = yield* Effect.flip(mcp.writeMemory(scope, write));
          assert.equal(unreachable._tag, "OrchestratorMcpFailure");
          assert.equal((yield* repository.readHomeFile(BOT_ID, "MEMORY.md")).content, "before");
          const pending = yield* BotHomeWriteIntent.readBotHomeWriteIntent(sql, {
            botId: BOT_ID,
            clientRequestId: write.clientRequestId,
          });
          assert.equal(pending?.status, "pending");
          assert.equal(pending?.attemptCount, 1);

          // Restart: a fresh service over the same files. The pending intent is still readable,
          // and retrying the same clientRequestId with Home reachable commits it: H is asked once
          // and this machine's read-only copy is healed to H's revision. H's own single commit
          // and replay are covered against a real store by the stale-intent case above.
          const restarted = yield* Effect.service(BotMcpService.BotMcpService).pipe(
            Effect.provide(BotMcpService.layerFromDatabase(database)),
          );
          const workingPeerLinks = {
            resolve: () =>
              Effect.succeed({
                link: {},
                url: peer.url,
                token: PEER_TOKEN,
                capabilities: {},
              }),
          } as unknown as PeerLinks.PeerLinks["Service"];
          const completed = yield* restarted
            .writeMemory(scope, write)
            .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
          assert.equal(completed.revision, 2);
          assert.equal(completed.content, write.content);
          assert.isFalse(completed.replayed);
          assert.lengthOf(peer.requests, 1, "the restarted process asked Home exactly once");
          assert.equal(peer.requests[0]?.["clientRequestId"], write.clientRequestId);
          assert.equal(
            (yield* repository.readHomeFile(BOT_ID, "MEMORY.md")).content,
            write.content,
          );
          const committed = yield* BotHomeWriteIntent.readBotHomeWriteIntent(sql, {
            botId: BOT_ID,
            clientRequestId: write.clientRequestId,
          });
          assert.equal(committed?.status, "committed");
          assert.equal(committed?.committedRevision, 2);
          assert.equal(committed?.attemptCount, 2);

          // A third call is the same committed write: nothing new is asked, nothing is written.
          const replayed = yield* restarted
            .writeMemory(scope, write)
            .pipe(Effect.provideService(PeerLinks.PeerLinks, workingPeerLinks));
          assert.equal(replayed.revision, 2);
          assert.isTrue(replayed.replayed);
          assert.lengthOf(peer.requests, 1, "a committed intent never reaches Home again");
        }),
      );
    }),
);

it.effect(
  "MCP refuses a local Home write when the coordinator store cannot prove who owns Home",
  () =>
    withForwardingEnv("http://127.0.0.1:9", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const repository = yield* BotRepository.BotRepository;
        const mcp = yield* BotMcpService.BotMcpService;
        yield* repository.createBot({ botId: BOT_ID, name: "Legacy Store Writer" });
        const home = yield* repository.getHomeChat(BOT_ID);
        yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "before" });
        // A pre-V7 coordinator table has no home_machine_id column: the guard must refuse the
        // local write instead of treating the missing column as "this machine is Home".
        yield* sql`DROP TABLE bot_coordinator_state`;
        yield* sql`
          CREATE TABLE bot_coordinator_state (
            bot_id TEXT PRIMARY KEY,
            active_machine_id TEXT NOT NULL,
            active_epoch INTEGER NOT NULL,
            status TEXT NOT NULL,
            pending_switch_id TEXT,
            updated_at TEXT NOT NULL
          )
        `;
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, updated_at
          ) VALUES (${BOT_ID}, ${LOCAL_MACHINE}, 1, 'active', '2026-12-23T00:00:00.000Z')
        `;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId: BOT_ID,
                environmentId: LOCAL_MACHINE,
                threadId: "thread-b",
                providerInstanceId: "codex",
                providerSessionId: "session-b",
                bindingId: `chat:${home.chatId}:g1`,
                botEpoch: 1,
                roleKind: "conversation",
                controlVersion: 0,
              });
              const nowIso = "2026-12-23T00:00:00.000Z";
              yield* sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                  is_current, failure_json, created_at, updated_at
                ) VALUES (
                  ${home.chatId}, 1, ${BOT_ID}, ${LOCAL_MACHINE}, 'thread-b', 'ready', NULL, 1,
                  NULL, ${nowIso}, ${nowIso}
                )
              `;
            }),
          ),
        );
        const scope = {
          environmentId: EnvironmentId.make(LOCAL_MACHINE),
          thread: {
            threadId: ThreadId.make("thread-b"),
            providerInstanceId: "codex",
            providerSessionId: "session-b",
          },
        } as never;
        const refused = yield* Effect.flip(
          mcp.writeMemory(scope, {
            clientRequestId: "legacy-store-write",
            path: "MEMORY.md",
            content: "written on an un-migrated store",
            baseVersion: 1,
          }),
        );
        assert.equal(refused._tag, "OrchestratorMcpFailure");
        if (refused._tag === "OrchestratorMcpFailure") {
          assert.include(refused.message, "Home authority");
        }
        assert.equal((yield* repository.readHomeFile(BOT_ID, "MEMORY.md")).content, "before");
        const revisions = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM bot_memory_revisions WHERE bot_id = ${BOT_ID}
        `;
        assert.equal(Number(revisions[0]?.count), 1);
      }),
    ),
);

it.effect(
  "an explicit re-bind restores a changed Home authority, and without it requests stay fenced",
  () =>
    withForwardingEnv("http://127.0.0.1:9", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const database = yield* BotPersistence.BotDatabase;
        const repository = yield* BotRepository.BotRepository;
        yield* repository.createBot({ botId: BOT_ID, name: "Rebind" });
        yield* sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
            active_switch_id, home_machine_id
          ) VALUES (
            ${BOT_ID}, ${LOCAL_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
            'switch-1', 'machine-old-home'
          )
        `;
        yield* sql`
          CREATE TABLE IF NOT EXISTS bot_switch_prepares (
            switch_id TEXT PRIMARY KEY,
            bot_id TEXT NOT NULL,
            home_machine_id TEXT
          )
        `;
        yield* sql`
          INSERT INTO bot_switch_prepares (switch_id, bot_id, home_machine_id)
          VALUES ('switch-2', ${BOT_ID}, 'machine-old-home')
        `;
        const stale = yield* Effect.flip(
          BotSwitchPeerHttp.checkLocalCoordinatorActive(database, LOCAL_MACHINE, {
            botId: BOT_ID,
            expectedEpoch: 2,
            expectedHomeMachineId: "machine-new-home",
          }),
        );
        assert.equal(stale._tag, "BotSwitchPeerError");
        if (stale._tag === "BotSwitchPeerError") {
          assert.equal(stale.code, "home_authority_mismatch");
        }
        const mismatch = yield* Effect.flip(
          rebindHomeAuthority(database, {
            botId: BOT_ID,
            expectedHomeMachineId: "machine-not-recorded",
            homeMachineId: "machine-new-home",
          }),
        );
        assert.equal(mismatch._tag, "BotSwitchConflictError");
        const rebound = yield* rebindHomeAuthority(database, {
          botId: BOT_ID,
          expectedHomeMachineId: "machine-old-home",
          homeMachineId: "machine-new-home",
        });
        assert.equal(rebound.previousHomeMachineId, "machine-old-home");
        assert.equal(rebound.homeMachineId, "machine-new-home");
        assert.equal(rebound.reboundPreparations, 1);
        const active = yield* BotSwitchPeerHttp.checkLocalCoordinatorActive(
          database,
          LOCAL_MACHINE,
          {
            botId: BOT_ID,
            expectedEpoch: 2,
            expectedHomeMachineId: "machine-new-home",
          },
        );
        assert.equal(active.activeMachineId, LOCAL_MACHINE);
        assert.equal(active.activeEpoch, 2);
        // Epoch fencing is untouched by a re-bind.
        const state = yield* sql<{
          readonly active_machine_id: string;
          readonly active_epoch: number;
          readonly status: string;
          readonly active_switch_id: string;
          readonly home_machine_id: string;
        }>`
          SELECT active_machine_id, active_epoch, status, active_switch_id, home_machine_id
          FROM bot_coordinator_state WHERE bot_id = ${BOT_ID}
        `;
        assert.equal(state[0]?.active_machine_id, LOCAL_MACHINE);
        assert.equal(Number(state[0]?.active_epoch), 2);
        assert.equal(state[0]?.status, "active");
        assert.equal(state[0]?.active_switch_id, "switch-1");
        assert.equal(state[0]?.home_machine_id, "machine-new-home");
        const prepare = yield* sql<{ readonly home_machine_id: string }>`
          SELECT home_machine_id FROM bot_switch_prepares WHERE switch_id = 'switch-2'
        `;
        assert.equal(prepare[0]?.home_machine_id, "machine-new-home");
        const noop = yield* Effect.flip(
          rebindHomeAuthority(database, {
            botId: BOT_ID,
            expectedHomeMachineId: "machine-new-home",
            homeMachineId: "machine-new-home",
          }),
        );
        assert.equal(noop._tag, "BotValidationError");
      }),
    ),
);

it.effect(
  "a transient authority refusal is capped at five attempts and a newer local epoch supersedes the intent",
  () =>
    Effect.gen(function* () {
      let refusal: "transient" | "epoch_mismatch" = "transient";
      const peer = yield* startPeerServer((_body, path) => {
        if (path !== "/bot-switch/home-write") throw new Error("unexpected path");
        return refusal === "epoch_mismatch"
          ? {
              committed: false,
              reason: "authority_rejected",
              detail: "epoch_mismatch: bot bot-forwarding is at epoch 3, not 2",
            }
          : {
              committed: false,
              reason: "authority_rejected",
              detail: "coordinator_unavailable: not the coordinator right now",
            };
      });
      yield* withForwardingEnv(peer.url, (env) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          yield* repository.createBot({ botId: BOT_ID, name: "Capped Writer" });
          yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "before" });
          const recordIntent = (clientRequestId: string) =>
            database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                  botId: BOT_ID,
                  path: "MEMORY.md",
                  baseVersion: 1,
                  content: `write ${clientRequestId}`,
                  clientRequestId,
                  executionEnvironmentId: LOCAL_MACHINE,
                  executionEpoch: 2,
                  source: "mcp",
                }),
              ),
            );
          const deliver = (intent: BotHomeWriteIntent.BotHomeWriteIntent) =>
            BotHomeWriteIntentDelivery.deliverHomeWriteIntentAttempt({
              database,
              intent,
              homeMachineId: REMOTE_MACHINE,
              executionEpoch: 2,
              switchId: "switch-b",
              localMachineId: LOCAL_MACHINE,
            });
          const readIntent = (intentId: string) =>
            database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotHomeWriteIntent.readBotHomeWriteIntentById(sql, { botId: BOT_ID, intentId }),
              ),
            );

          let intent = yield* recordIntent("intent-transient-cap");
          for (let attempt = 1; attempt <= 5; attempt += 1) {
            const result = yield* deliver(intent);
            if (attempt < 5) {
              assert.equal(result.status, "pending");
            } else {
              assert.equal(result.status, "rejected");
              if (result.status === "rejected") {
                assert.include(result.lastError, "transient authority refusals exhausted (5)");
              }
            }
            intent = (yield* readIntent(intent.intentId)) ?? intent;
          }
          const capped = yield* readIntent(intent.intentId);
          assert.equal(capped?.status, "rejected");
          assert.include(capped?.lastError ?? "", "transient authority refusals exhausted (5)");
          assert.equal(Number(capped?.attemptCount), 5);

          refusal = "epoch_mismatch";
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id, home_machine_id
            ) VALUES (
              ${BOT_ID}, ${LOCAL_MACHINE}, 3, 'active', NULL, '2026-12-23T00:00:00.000Z',
              'switch-c', ${LOCAL_MACHINE}
            )
          `;
          const supersededIntent = yield* recordIntent("intent-superseded");
          const superseded = yield* deliver(supersededIntent);
          assert.equal(superseded.status, "rejected");
          if (superseded.status === "rejected") {
            assert.include(superseded.lastError, "superseded by switch");
          }
          const supersededRow = yield* readIntent(supersededIntent.intentId);
          assert.equal(supersededRow?.status, "rejected");
          assert.include(supersededRow?.lastError ?? "", "superseded by switch");
          assert.isTrue(env.stateDir.length > 0);
        }),
      );
    }),
);

it.effect(
  "editing MEMORY.md on H while B is active is immediately seen by bot_memory_read on B and the next write succeeds without conflict",
  () =>
    Effect.gen(function* () {
      let homeContent = "# Memory\nedited on H";
      let homeRevision = 2;
      const peer = yield* startPeerServer((body, path) => {
        if (path === "/bot-switch/home-mcp") {
          assert.equal(body["operation"], "memory.read");
          const payload = body["payload"] as { readonly path?: string } | null;
          return {
            ok: true,
            result: {
              botId: body["botId"],
              path: payload?.path ?? "MEMORY.md",
              revision: homeRevision,
              content: homeContent,
              updatedAt: "2026-12-23T00:00:05.000Z",
              epoch: body["epoch"],
            },
          };
        }
        if (path === "/bot-switch/home-write") {
          const baseVersion = Number(body["baseVersion"]);
          if (baseVersion !== homeRevision) {
            return {
              committed: false,
              reason: "version_conflict",
              currentVersion: homeRevision,
              currentRevision: homeRevision,
              currentContent: homeContent,
            };
          }
          homeContent = String(body["content"]);
          homeRevision += 1;
          return { committed: true, revision: homeRevision, replayed: false };
        }
        throw new Error(`unexpected path ${path}`);
      });
      yield* withForwardingEnv(peer.url, (env) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const database = yield* BotPersistence.BotDatabase;
          const repository = yield* BotRepository.BotRepository;
          const mcp = yield* BotMcpService.BotMcpService;
          yield* repository.createBot({ botId: BOT_ID, name: "H edit seen on B" });
          const home = yield* repository.getHomeChat(BOT_ID);
          yield* repository.writeHomeFile({
            botId: BOT_ID,
            path: "MEMORY.md",
            content: "# Memory\nbefore",
          });
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id, home_machine_id
            ) VALUES (
              ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
              'switch-b', ${LOCAL_MACHINE}
            )
          `;
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                  botId: BOT_ID,
                  environmentId: REMOTE_MACHINE,
                  threadId: "thread-b",
                  providerInstanceId: "codex",
                  providerSessionId: "session-b",
                  bindingId: `chat:${home.chatId}:g1`,
                  botEpoch: 2,
                  roleKind: "conversation",
                  controlVersion: 0,
                });
                const nowIso = "2026-12-23T00:00:00.000Z";
                yield* sql`
                  INSERT INTO chat_bindings (
                    chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                    is_current, failure_json, created_at, updated_at
                  ) VALUES (
                    ${home.chatId}, 1, ${BOT_ID}, ${REMOTE_MACHINE}, 'thread-b', 'ready', NULL, 1,
                    NULL, ${nowIso}, ${nowIso}
                  )
                `;
              }),
            ),
          );
          const scope = {
            environmentId: EnvironmentId.make(REMOTE_MACHINE),
            thread: {
              threadId: ThreadId.make("thread-b"),
              providerInstanceId: "codex",
              providerSessionId: "session-b",
            },
          } as never;

          const read = yield* mcp.readMemory(scope, { path: "MEMORY.md" });
          assert.equal(read.content, "# Memory\nedited on H");
          assert.equal(read.revision, 2);
          const mirror = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
          assert.equal(mirror.content, "# Memory\nedited on H");
          assert.equal(mirror.revision, 2);

          const written = yield* mcp.writeMemory(scope, {
            clientRequestId: "write-after-h-edit",
            path: "MEMORY.md",
            content: "# Memory\nwritten from B",
            baseVersion: read.revision,
          });
          assert.equal(written.content, "# Memory\nwritten from B");
          assert.equal(written.revision, 3);
          assert.isFalse(written.replayed);
          const after = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
          assert.equal(after.content, "# Memory\nwritten from B");
          assert.equal(after.revision, 3);
          assert.lengthOf(peer.requests, 2);
          assert.equal(peer.requests[0]?.["operation"], "memory.read");
          assert.equal(peer.requests[1]?.["clientRequestId"], "write-after-h-edit");
          assert.isTrue(env.stateDir.length > 0);
        }),
      );
    }),
);

it.effect(
  "replaying an old write clientRequestId after a newer write never rolls back snapshot or bot_home_files",
  () =>
    Effect.gen(function* () {
      const peer = yield* startPeerServer((body, path) => {
        if (path !== "/bot-switch/home-write") throw new Error(`unexpected path ${path}`);
        if (body["clientRequestId"] === "remote-old-replay") {
          return { committed: true, revision: 2, replayed: true };
        }
        throw new Error(`unexpected write ${String(body["clientRequestId"])}`);
      });
      yield* withForwardingEnv(
        peer.url,
        (env) =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const database = yield* BotPersistence.BotDatabase;
            const repository = yield* BotRepository.BotRepository;
            const mcp = yield* BotMcpService.BotMcpService;
            const bots = yield* BotService.BotService;
            const snapshot = yield* BotHomeSnapshot.BotHomeSnapshot;

            // Local Home: replaying an older committed write returns its old revision but must
            // never push its old content over the newer mirror row or snapshot.
            const localBotId = "bot-local-replay";
            yield* repository.createBot({ botId: localBotId, name: "Local replay" });
            const localHome = yield* repository.getHomeChat(localBotId);
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                    botId: localBotId,
                    environmentId: REMOTE_MACHINE,
                    threadId: "thread-local-replay",
                    providerInstanceId: "codex",
                    providerSessionId: "session-local-replay",
                    bindingId: `chat:${localHome.chatId}:g1`,
                    botEpoch: 1,
                    roleKind: "conversation",
                    controlVersion: 0,
                  });
                  const nowIso = "2026-12-23T00:00:00.000Z";
                  yield* sql`
                    INSERT INTO chat_bindings (
                      chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                      is_current, failure_json, created_at, updated_at
                    ) VALUES (
                      ${localHome.chatId}, 1, ${localBotId}, ${REMOTE_MACHINE},
                      'thread-local-replay', 'ready', NULL, 1, NULL, ${nowIso}, ${nowIso}
                    )
                  `;
                }),
              ),
            );
            const localScope = {
              environmentId: EnvironmentId.make(REMOTE_MACHINE),
              thread: {
                threadId: ThreadId.make("thread-local-replay"),
                providerInstanceId: "codex",
                providerSessionId: "session-local-replay",
              },
            } as never;
            const v1 = yield* mcp.writeMemory(localScope, {
              clientRequestId: "local-old-write",
              path: "MEMORY.md",
              content: "# v1",
              baseVersion: 0,
            });
            assert.equal(v1.revision, 1);
            const v2 = yield* mcp.writeMemory(localScope, {
              clientRequestId: "local-new-write",
              path: "MEMORY.md",
              content: "# v2",
              baseVersion: 1,
            });
            assert.equal(v2.revision, 2);
            const versionBeforeReplay = (yield* snapshot.exportSnapshotManifest(localBotId))
              .version;
            const replayedLocal = yield* mcp.writeMemory(localScope, {
              clientRequestId: "local-old-write",
              path: "MEMORY.md",
              content: "# v1",
              baseVersion: 0,
            });
            assert.equal(replayedLocal.revision, 1);
            assert.isTrue(replayedLocal.replayed);
            assert.equal(replayedLocal.content, "# v1");
            const localMirror = yield* repository.readHomeFile(localBotId, "MEMORY.md");
            assert.equal(localMirror.content, "# v2");
            assert.equal(localMirror.revision, 2);
            const snapshotFile = Option.getOrThrow(
              yield* snapshot.readFile(localBotId, "MEMORY.md"),
            );
            assert.equal(snapshotFile.content, "# v2");
            assert.equal(
              (yield* snapshot.exportSnapshotManifest(localBotId)).version,
              versionBeforeReplay,
            );

            // Remote executor: a pending old intent whose write H replays at revision 2 after the
            // mirror already holds revision 3 must not roll either mirror or snapshot back.
            yield* repository.createBot({ botId: BOT_ID, name: "Remote replay" });
            const home = yield* repository.getHomeChat(BOT_ID);
            yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "# v1" });
            yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "# v2" });
            yield* repository.writeHomeFile({ botId: BOT_ID, path: "MEMORY.md", content: "# v3" });
            yield* snapshot.syncFile(BOT_ID, "MEMORY.md", "# v3");
            const snapshotVersionBefore = (yield* snapshot.exportSnapshotManifest(BOT_ID)).version;
            yield* sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${BOT_ID}, ${REMOTE_MACHINE}, 2, 'active', NULL, '2026-12-23T00:00:00.000Z',
                'switch-b', ${LOCAL_MACHINE}
              )
            `;
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                    botId: BOT_ID,
                    environmentId: REMOTE_MACHINE,
                    threadId: "thread-b",
                    providerInstanceId: "codex",
                    providerSessionId: "session-b",
                    bindingId: `chat:${home.chatId}:g1`,
                    botEpoch: 2,
                    roleKind: "conversation",
                    controlVersion: 0,
                  });
                  const nowIso = "2026-12-23T00:00:00.000Z";
                  yield* sql`
                    INSERT INTO chat_bindings (
                      chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                      is_current, failure_json, created_at, updated_at
                    ) VALUES (
                      ${home.chatId}, 1, ${BOT_ID}, ${REMOTE_MACHINE}, 'thread-b', 'ready', NULL,
                      1, NULL, ${nowIso}, ${nowIso}
                    )
                  `;
                }),
              ),
            );
            const oldIntent = yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
                  botId: BOT_ID,
                  path: "MEMORY.md",
                  baseVersion: 2,
                  content: "# v1",
                  clientRequestId: "remote-old-replay",
                  executionEnvironmentId: REMOTE_MACHINE,
                  executionEpoch: 2,
                  source: "mcp",
                }),
              ),
            );
            const retried = yield* bots.retryHomeWriteIntent({
              botId: BOT_ID,
              intentId: oldIntent.intentId,
            });
            assert.equal(retried.status, "committed");
            assert.equal(retried.committedRevision, 2);
            const remoteMirror = yield* repository.readHomeFile(BOT_ID, "MEMORY.md");
            assert.equal(remoteMirror.content, "# v3");
            assert.equal(remoteMirror.revision, 3);
            const remoteSnapshotFile = Option.getOrThrow(
              yield* snapshot.readFile(BOT_ID, "MEMORY.md"),
            );
            assert.equal(remoteSnapshotFile.content, "# v3");
            assert.equal(
              (yield* snapshot.exportSnapshotManifest(BOT_ID)).version,
              snapshotVersionBefore,
            );
            assert.lengthOf(peer.requests, 1);
            assert.isTrue(env.stateDir.length > 0);
          }),
        REMOTE_MACHINE,
      );
    }),
);
