import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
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
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";

/**
 * E3-1 boundary: a forward registers H's outcome only after the executor answers, so a crash in
 * that window leaves no row to scan and the finished run stays stranded on the executor. A gate,
 * not a claim of recovery: H persists no thread it could pull from before forwarding.
 */

const HOME = "machine-H";
const EXECUTOR = "machine-B";
const BOT = "bot-forwarded-crash";
const SWITCH = "switch-forwarded-crash";
const EPOCH = 6;
const REMOTE_THREAD = "thread-crash-home";
const COMMAND = "cmd-forwarded-crash";
const COMPLETED_AT_MILLIS = Date.UTC(2026, 2, 4, 5, 6, 7, 890);
const SEEDED_AT = "2026-03-04T00:00:00.000Z";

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
    const root = yield* fs.makeTempDirectory({ prefix: "t3-forwarded-crash-" });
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

/** Each link's bearer is the machine holding it, which is the request's issuer. */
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

/** Counts real sends on the executor, so the test can prove the restart re-executed nothing. */
const sends: Array<string> = [];
const executorThread = {
  getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project-executor") }),
  sendToThread: () =>
    Effect.sync(() => {
      sends.push("run-crash");
      return { run: { id: RunId.make("run-crash") } };
    }),
  waitForThread: () =>
    Effect.succeed({ threadId: ThreadId.make(REMOTE_THREAD), run: null, timedOut: false }),
  getThreadProjection: () =>
    Effect.succeed({
      runs: [
        {
          id: RunId.make("run-crash"),
          status: "completed",
          completedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS),
        },
      ],
      messages: [
        {
          id: MessageId.make("message-crash-reply"),
          role: "assistant",
          runId: RunId.make("run-crash"),
          text: "Forwarded answer kept on the executor",
          streaming: false,
        },
      ],
    }),
  interruptThread: () => Effect.void,
} as unknown as ThreadManagementService.ThreadManagementService["Service"];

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
} as unknown as BotConversationService.BotConversationService["Service"];

type WebHandler = (request: Request) => Promise<Response>;

it.live("a forward that dies before registration strands the result and re-fires nothing", () =>
  withFiles((files) =>
    Effect.gen(function* () {
      const base = (
        database: BotPersistence.BotDatabase["Service"],
        machineId: string,
        dbLayer: Layer.Layer<BotPersistence.BotDatabase>,
      ) =>
        Layer.mergeAll(
          Layer.succeed(BotPersistence.BotDatabase, database),
          BotRepository.layer.pipe(Layer.provide(dbLayer)),
          BotRunOutcomeService.layer.pipe(Layer.provide(dbLayer)),
          environmentLayer(machineId),
          Layer.succeed(EnvironmentAuth.EnvironmentAuth, peerAuth),
          Layer.succeed(ThreadManagementService.ThreadManagementService, executorThread),
          Layer.succeed(BotConversationService.BotConversationService, localConversation),
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-forwarded-crash-" }),
          ServerSettings.layerTest(),
          ProviderInstanceRegistry.layerEmpty,
        ).pipe(Layer.provideMerge(NodeServices.layer));

      const homeDatabase = yield* buildBotDatabase(files.homeDir);
      const executorDatabase = yield* buildBotDatabase(files.executorDir);
      const homeDbLayer = Layer.succeed(BotPersistence.BotDatabase, homeDatabase);
      const executorDbLayer = Layer.succeed(BotPersistence.BotDatabase, executorDatabase);

      // The URL names the target machine; the bearer names the caller's own link.
      let handlers: Record<string, WebHandler> = {};
      const peerFetch = ((input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers as Record<string, string> | undefined);
        const host = new URL(String(input)).hostname;
        const handler = handlers[host];
        return handler === undefined
          ? Promise.reject(new Error(`no machine answers at ${host}`))
          : handler(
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
              token: localMachineId,
              fetchImpl: peerFetch,
              capabilities: {},
            }),
        }) as unknown as PeerLinks.PeerLinks["Service"];
      const homePeerLinks = makePeerLinks(HOME);
      const executorPeerLinks = makePeerLinks(EXECUTOR);

      const homeContext = yield* Layer.build(
        Layer.mergeAll(
          base(homeDatabase, HOME, homeDbLayer),
          Layer.succeed(PeerLinks.PeerLinks, homePeerLinks),
        ),
      ).pipe(Effect.orDie);
      const executorContext = yield* Layer.build(
        Layer.mergeAll(
          base(executorDatabase, EXECUTOR, executorDbLayer),
          Layer.succeed(PeerLinks.PeerLinks, executorPeerLinks),
        ),
      ).pipe(Effect.orDie);
      const homeRepository = yield* Effect.service(BotRepository.BotRepository).pipe(
        Effect.provideContext(homeContext),
        Effect.orDie,
      );
      const homeOutcomes = yield* Effect.service(BotRunOutcomeService.BotRunOutcomeService).pipe(
        Effect.provideContext(homeContext),
        Effect.orDie,
      );
      const executorRepository = yield* Effect.service(BotRepository.BotRepository).pipe(
        Effect.provideContext(executorContext),
        Effect.orDie,
      );

      const homeWeb = HttpRouter.toWebHandler(
        BotSwitchPeerHttp.layer.pipe(Layer.provideMerge(Layer.succeedContext(homeContext))),
        { disableLogger: true },
      );
      const executorWeb = HttpRouter.toWebHandler(
        BotSwitchPeerHttp.layer.pipe(Layer.provideMerge(Layer.succeedContext(executorContext))),
        { disableLogger: true },
      );
      // A URL's host is case-insensitive, so the map is keyed by the normalized name.
      handlers = {
        [`${HOME.toLowerCase()}.test`]: homeWeb.handler as unknown as WebHandler,
        [`${EXECUTOR.toLowerCase()}.test`]: executorWeb.handler as unknown as WebHandler,
      };

      // Both machines hold the same bot and Home chat: a switch moved Home to B.
      const homeBot = yield* homeRepository.createBot({ botId: BOT, name: "Crash" });
      const homeChat = yield* homeRepository.getHomeChat(homeBot.botId);
      yield* executorRepository.createBot({ botId: BOT, name: "Crash" });
      const executorHome = yield* executorRepository.getHomeChat(BOT);
      yield* executorRepository.closeChat(executorHome.chatId);
      yield* executorRepository.createChat({
        botId: BOT,
        kind: "home",
        chatId: homeChat.chatId,
        title: "Home",
      });
      yield* homeDatabase.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                active_switch_id, home_machine_id
              ) VALUES (
                ${BOT}, ${EXECUTOR}, ${EPOCH}, 'active', NULL, ${SEEDED_AT}, ${SWITCH}, ${HOME}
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

      // H sends and B really executes. H then dies in the window between the remote answer and
      // its caller's `recordForwardedRunOutcome`: the durable state is exactly "forwarded, never
      // registered", which is what the assertions below read.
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
      assert.equal(forwarded.replyText, "Forwarded answer kept on the executor");
      assert.equal(forwarded.settlement, "success");
      assert.lengthOf(sends, 1, "B executed exactly once");

      const outcomes = yield* homeDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ readonly outcome_id: string }>`SELECT outcome_id FROM bot_run_outcomes`,
        ),
      );
      assert.lengthOf(outcomes, 0, "H died before any outcome row existed");
      const authorization = yield* homeDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly active_switch_id: string | null }>`
              SELECT active_switch_id FROM bot_coordinator_state WHERE bot_id = ${BOT}
            `,
        ),
      );
      assert.equal(
        authorization[0]?.active_switch_id,
        SWITCH,
        "the switch that authorized the forward is what a later pull would need",
      );

      // "Restart": the reconciler runs over the same files. Its readers are counters, so an
      // attempt to ask the executor is visible instead of silently answering "unreadable".
      let projectionReads = 0;
      const countRead = () => {
        projectionReads += 1;
        return Effect.succeed(null);
      };
      const reconciled = yield* homeOutcomes.reconcileOutcomes({
        environmentId: HOME,
        readProjection: countRead,
        readOutcomeProjection: countRead,
        canReconcileBot: () => Effect.succeed(true),
        finalReplyGraceMs: 0,
        modelStartGraceMs: 0,
      });
      assert.equal(reconciled.scanned, 0, "there is no outcome row to scan");
      assert.equal(reconciled.settled, 0);
      assert.equal(projectionReads, 0, "with no row, the executor is never asked");

      const after = yield* homeDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ readonly outcome_id: string }>`SELECT outcome_id FROM bot_run_outcomes`,
        ),
      );
      assert.lengthOf(after, 0, "no row exists for the reconciler to pull");
      assert.lengthOf(sends, 1, "the restart re-executed nothing");

      yield* Effect.promise(() => homeWeb.dispose());
      yield* Effect.promise(() => executorWeb.dispose());
    }),
  ),
);
