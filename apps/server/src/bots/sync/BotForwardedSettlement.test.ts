import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as HttpRouter from "effect/http/HttpRouter";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as BotTurnContextService from "../runtime/BotTurnContextService.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";

/**
 * B answered a forwarded turn with `settlement`; H's assembly dropped it, so every forwarded run
 * fell back to `pending` and the pull then rediscovered what the turn already carried. Two
 * separate databases and environment ids: only H's client talking to B's real routes sees the field.
 */

const HOME = "machine-H";
const EXECUTOR = "machine-B";
const BOT = "bot-forwarded-settlement";
const SWITCH = "switch-forwarded-settlement";
const EPOCH = 4;
const REMOTE_THREAD = "thread-executor-home";
const COMMAND = "cmd-forwarded-settlement";
const ACCOUNT = "tg-forwarded-settlement";
const EVENT = "9001";
const CONNECTOR_COMMAND = `bot-connector:telegram:${ACCOUNT}:${EVENT}`;
/** The executor's own terminal instant, as its projection really holds it. */
const COMPLETED_AT_MILLIS = Date.UTC(2026, 1, 3, 4, 5, 6, 789);
const SEEDED_AT = "2026-02-03T00:00:00.000Z";

interface Files {
  readonly root: string;
  readonly homeDir: string;
  readonly executorDir: string;
}

const withFiles = <A, E>(
  use: (files: Files) => Effect.Effect<A, E, Scope.Scope>,
): Effect.Effect<A, E | PlatformError.PlatformError, never> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-forwarded-settlement-" });
    const files: Files = {
      root,
      homeDir: path.join(root, "home"),
      executorDir: path.join(root, "executor"),
    };
    yield* fs.makeDirectory(files.homeDir, { recursive: true });
    yield* fs.makeDirectory(files.executorDir, { recursive: true });
    return yield* use(files).pipe(
      Effect.ensuring(fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

/**
 * One machine's bot database, built once and handed to everything above it by value: the routes and
 * the test's own seeding must share a single connection.
 */
const buildBotDatabase = (dir: string) =>
  Effect.gen(function* () {
    const dbPath = `${dir}/bots.sqlite`;
    const built = yield* Layer.build(
      BotPersistence.layerBotDatabaseFromSqlClient({
        stateDir: dir,
        dbPath,
        migrations: BotSchema.BOT_FULL_MIGRATIONS,
      }).pipe(
        Layer.provide(NodeSqliteClient.layer({ filename: dbPath })),
        Layer.provide(NodeServices.layer),
      ),
    );
    return yield* Effect.service(BotPersistence.BotDatabase).pipe(Effect.provideContext(built));
  }).pipe(Effect.orDie);

const environmentLayer = (machineId: string) =>
  Layer.succeed(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(EnvironmentId.make(machineId)),
      getDescriptor: Effect.succeed({
        environmentId: EnvironmentId.make(machineId),
        label: machineId,
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "test",
        capabilities: {},
      } as never),
    }),
  );

/**
 * Each peer link proves the environment it belongs to, exactly as production's link sessions do:
 * the bearer is the environment id, and the admitted session carries it as `penv`.
 */
const peerAuth: EnvironmentAuth.EnvironmentAuth["Service"] = {
  authenticateMcpClient: (request: { readonly headers: Record<string, string | undefined> }) => {
    const header = request.headers["authorization"] ?? "";
    const bearer = header.replace(/^Bearer /i, "");
    if (bearer !== HOME && bearer !== EXECUTOR) {
      return Effect.fail(new Error("no such peer link") as never);
    }
    return Effect.succeed({
      sessionId: `session-${bearer}`,
      label: bearer,
      access: "operate" as const,
      peerLink: true,
      peerEnvironmentId: EnvironmentId.make(bearer),
    });
  },
} as unknown as EnvironmentAuth.EnvironmentAuth["Service"];

/**
 * The executor's own orchestrator: one thread, one run that really finished, and its final reply.
 * This stands in for the provider work the peer route drives — never for the route itself.
 */
const executorThread = {
  getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project-executor") }),
  sendToThread: () => Effect.succeed({ run: { id: RunId.make("run-executor") } }),
  waitForThread: () =>
    Effect.succeed({ threadId: ThreadId.make(REMOTE_THREAD), run: null, timedOut: false }),
  getThreadProjection: () =>
    Effect.succeed({
      runs: [
        {
          id: RunId.make("run-executor"),
          status: "completed",
          completedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS),
          requestedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS - 3_000),
          startedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS - 2_000),
        },
      ],
      messages: [
        {
          id: MessageId.make("message-executor-user"),
          role: "user",
          runId: RunId.make("run-executor"),
          text: "the forwarded question",
          streaming: false,
        },
        {
          id: MessageId.make("message-executor-reply"),
          role: "assistant",
          runId: RunId.make("run-executor"),
          text: "Forwarded reply from B",
          streaming: false,
        },
      ],
    }),
  interruptThread: () => Effect.void,
} as unknown as ThreadManagementService.ThreadManagementService["Service"];

const localThreadControl = {
  getState: () => Effect.succeed(null),
} as unknown as ThreadControlStore.ThreadControlStore["Service"];

const localConversation = {
  getChatLocation: () => Effect.succeedNone,
  ensureChatReady: (_botId: string, chatId: string) =>
    Effect.succeed({
      chat: { chatId },
      threadId: ThreadId.make(REMOTE_THREAD),
      environmentId: EnvironmentId.make(EXECUTOR),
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

type WebHandler = (request: Request) => Promise<Response>;

it.live("the settlement and terminal instant B reported reach H's own business result", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const base = (
        database: BotPersistence.BotDatabase["Service"],
        machineId: string,
        dbLayer: Layer.Layer<BotPersistence.BotDatabase>,
      ) => {
        const repositoryLayer = BotRepository.layer.pipe(Layer.provide(dbLayer));
        return Layer.mergeAll(
          Layer.succeed(BotPersistence.BotDatabase, database),
          repositoryLayer,
          BotRunOutcomeService.layer.pipe(Layer.provide(dbLayer)),
          BotTurnContextService.layer.pipe(Layer.provide(repositoryLayer)),
          Layer.succeed(ThreadControlStore.ThreadControlStore, localThreadControl),
          environmentLayer(machineId),
          Layer.succeed(EnvironmentAuth.EnvironmentAuth, peerAuth),
          Layer.succeed(ThreadManagementService.ThreadManagementService, executorThread),
          Layer.succeed(BotConversationService.BotConversationService, localConversation),
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-forwarded-settlement-" }),
          ServerSettings.layerTest(),
          ProviderInstanceRegistry.layerEmpty,
        ).pipe(Layer.provideMerge(NodeServices.layer));
      };

      const homeDatabase = yield* buildBotDatabase(files.homeDir);
      const executorDatabase = yield* buildBotDatabase(files.executorDir);
      const homeDbLayer = Layer.succeed(BotPersistence.BotDatabase, homeDatabase);
      const executorDbLayer = Layer.succeed(BotPersistence.BotDatabase, executorDatabase);

      // A peer link's bearer is the machine holding it, which is the request's issuer.
      let handlers: Record<string, WebHandler> = {};
      // The URL names the target machine; the bearer names the caller's own link.
      const peerFetch = ((input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers as Record<string, string> | undefined);
        const target = String(input);
        const host = new URL(target).hostname;
        const handler = handlers[host];
        if (handler === undefined) {
          return Promise.reject(new Error(`no machine answers at ${host}`));
        }
        return handler(
          new Request(String(input), {
            method: init?.method ?? "POST",
            headers,
            body: init?.body ?? null,
          }),
        );
      }) as typeof fetch;
      const makePeerLinks = (localMachineId: string) =>
        ({
          resolve: (environmentId: EnvironmentId) =>
            Effect.succeed({
              link: {},
              url: `http://${String(environmentId)}.test`,
              // The link's bearer is the caller's own environment id: identity, not the target.
              token: localMachineId,
              fetchImpl: peerFetch,
              capabilities: {},
            }),
        }) as unknown as PeerLinks.PeerLinks["Service"];
      const homePeerLinks = makePeerLinks(HOME);
      const executorPeerLinks = makePeerLinks(EXECUTOR);

      const homeBase = Layer.mergeAll(
        base(homeDatabase, HOME, homeDbLayer),
        Layer.succeed(PeerLinks.PeerLinks, homePeerLinks),
      );
      const executorBase = Layer.mergeAll(
        base(executorDatabase, EXECUTOR, executorDbLayer),
        Layer.succeed(PeerLinks.PeerLinks, executorPeerLinks),
      );

      const homeContext = yield* Effect.orDie(Layer.build(homeBase));
      const executorContext = yield* Effect.orDie(Layer.build(executorBase));
      const homeRepository = yield* Effect.orDie(
        Effect.service(BotRepository.BotRepository).pipe(Effect.provideContext(homeContext)),
      );
      const homeOutcomes = yield* Effect.orDie(
        Effect.service(BotRunOutcomeService.BotRunOutcomeService).pipe(
          Effect.provideContext(homeContext),
        ),
      );
      const homeTurnContext = yield* Effect.orDie(
        Effect.service(BotTurnContextService.BotTurnContextService).pipe(
          Effect.provideContext(homeContext),
        ),
      );
      const executorRepository = yield* Effect.orDie(
        Effect.service(BotRepository.BotRepository).pipe(Effect.provideContext(executorContext)),
      );

      const homeWeb = HttpRouter.toWebHandler(
        BotSwitchPeerHttp.layer.pipe(Layer.provideMerge(Layer.succeedContext(homeContext))),
        { disableLogger: true },
      );
      const executorWeb = HttpRouter.toWebHandler(
        BotSwitchPeerHttp.layer.pipe(Layer.provideMerge(Layer.succeedContext(executorContext))),
        { disableLogger: false },
      );
      // A URL's host is case-insensitive, so the map is keyed by the normalized name.
      handlers = {
        [`${HOME.toLowerCase()}.test`]: homeWeb.handler as unknown as WebHandler,
        [`${EXECUTOR.toLowerCase()}.test`]: executorWeb.handler as unknown as WebHandler,
      };

      // Both machines hold the same bot and the same Home chat: a switch migrated Home to B.
      const homeBot = yield* homeRepository.createBot({ botId: BOT, name: "Forwarded" });
      const homeChat = yield* homeRepository.getHomeChat(homeBot.botId);
      yield* executorRepository.createBot({ botId: BOT, name: "Forwarded" });
      const executorHome = yield* executorRepository.getHomeChat(BOT);
      yield* executorRepository.closeChat(executorHome.chatId);
      yield* executorRepository.createChat({
        botId: BOT,
        kind: "home",
        chatId: homeChat.chatId,
        title: "Home",
      });

      // H owns the switch and names B as the active coordinator at that epoch.
      yield* homeDatabase.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* sql`
                INSERT INTO bot_coordinator_state (
                  bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                  active_switch_id, home_machine_id
                ) VALUES (
                  ${BOT}, ${EXECUTOR}, ${EPOCH}, 'active', NULL, ${SEEDED_AT},
                  ${SWITCH}, ${HOME}
                )
              `;
            yield* sql`
                INSERT INTO bot_switch_log (
                  switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
                  source_offline, status, in_flight_json, created_at, updated_at
                ) VALUES (
                  ${SWITCH}, ${BOT}, ${HOME}, ${EXECUTOR}, ${EPOCH - 1}, ${EPOCH}, 0, 'ready', '[]',
                  ${SEEDED_AT}, ${SEEDED_AT}
                )
              `;
          }),
        ),
      );
      // B's row names the same switch and the same Home authority, so it re-confirms per turn.
      yield* executorDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${BOT}, ${EXECUTOR}, ${EPOCH}, 'active', NULL, ${SEEDED_AT}, ${SWITCH}, ${HOME}
              )
            `,
        ),
      );

      const forwarded = yield* BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
        botId: BOT,
        text: "Hello from H",
        commandId: COMMAND,
        chatId: homeChat.chatId,
      }).pipe(
        Effect.provideContext(
          Context.add(homeContext, PeerLinks.PeerLinks, homePeerLinks as never) as never,
        ),
      );
      assert.equal(forwarded.executedOnMachineId, EXECUTOR);
      assert.equal(forwarded.replyText, "Forwarded reply from B");
      // What B's own runner decided must survive the boundary: a 200 alone says nothing.
      assert.equal(forwarded.settlement, "success");
      assert.equal(
        Date.parse(forwarded.settlementCompletedAt ?? ""),
        COMPLETED_AT_MILLIS,
        "the executor's end instant arrives as ISO, never as DateTime.Utc(...)",
      );

      const dispatchInbound = BotRuntimeLayer.makeBotConnectorInboundDispatcher({
        environmentId: EnvironmentId.make(HOME),
        database: homeDatabase,
        repository: homeRepository,
        conversation: localConversation,
        turnContext: homeTurnContext,
        threadManagement: executorThread,
        threadControl: localThreadControl,
        runOutcomes: homeOutcomes,
      });
      const dispatched = yield* dispatchInbound({
        account: {
          accountId: ACCOUNT,
          botId: BOT,
          platform: "telegram",
          externalAccountId: "tg-bot",
          displayName: null,
          status: "connected",
          config: {},
          createdAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
          revokedAt: null,
        },
        message: {
          kind: "external_message",
          trust: "untrusted_external_data",
          canMutateBotConfig: false,
          eventId: EVENT,
          platform: "telegram",
          accountId: ACCOUNT,
          sender: { senderId: "777", displayName: "Maya" },
          origin: { chatId: "500", messageId: "301" },
          text: "connector question",
          attachments: [],
          receivedAt: SEEDED_AT,
        },
        route: {
          inboundEventId: EVENT,
          platform: "telegram",
          accountId: ACCOUNT,
          origin: { chatId: "500", messageId: "301" },
        },
      } as never).pipe(
        Effect.provideContext(
          Context.add(homeContext, PeerLinks.PeerLinks, homePeerLinks as never) as never,
        ),
      );
      assert.isTrue(
        (dispatched as { readonly dispatched?: boolean }).dispatched,
        "the connector turn was forwarded, not declined",
      );

      const settled = yield* homeOutcomes.getByCommand(CONNECTOR_COMMAND, "connector");
      assert.isNotNull(settled);
      // H's own row now records the executor's real verdict instead of falling back to pending.
      assert.equal(settled?.resultState, "success");
      assert.equal(settled?.finalText, "Forwarded reply from B");
      assert.equal(settled?.executionEnvironmentId, EXECUTOR);
      const lastSettlement = settled?.evidence["lastSettlement"] as
        | { readonly completedAt?: string | null }
        | undefined;
      assert.equal(
        Date.parse(lastSettlement?.completedAt ?? ""),
        COMPLETED_AT_MILLIS,
        "the executor's end instant is part of H's settlement evidence",
      );

      yield* Effect.promise(() => homeWeb.dispose());
      yield* Effect.promise(() => executorWeb.dispose());
    }),
  ),
);
