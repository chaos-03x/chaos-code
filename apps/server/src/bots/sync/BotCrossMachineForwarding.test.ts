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
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as Mirror from "../runtime/BotChatHistoryMirror.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PeerGrantKey from "../../peer/PeerGrantKey.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as BotCoordinatorSwitch from "./BotCoordinatorSwitch.ts";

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
    PeerGrantKey.layerTest(),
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
        const history = yield* mirror.readChatHistory({ chatId: "home:remote" });
        assert.deepEqual(
          history.map((segment) => [segment.role, segment.text]),
          [
            ["user", "Hello from H"],
            ["assistant", "Forwarded reply from B"],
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

      // A bot without a coordinator row is pre-coordination and still runs here.
      yield* sql`DELETE FROM bot_coordinator_state WHERE bot_id = ${BOT_ID}`;
      const noRow = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
        botId: BOT_ID,
        text: "Hello without a coordinator row",
        commandId: "cmd-local-2",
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
          const result = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
            botId: BOT_ID,
            text: "Hello from H",
            commandId: "cmd-forward-bad",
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
        },
      ),
    );
    assert.equal(tooLarge._tag, "BotSwitchPeerError");
    assert.include(tooLarge.reason, "could not be read");
  }),
);
