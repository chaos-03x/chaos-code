import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Scope from "effect/Scope";
import * as HttpRouter from "effect/http/HttpRouter";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as BotTurnContextService from "../runtime/BotTurnContextService.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";

const HOME = "machine-H";
const REMOTE = "machine-R";
const OTHER = "machine-O";
const SWITCH_ID = "switch-h-to-r";
const BASE = Date.UTC(2027, 0, 1, 9, 0, 0, 0);
const COMPLETED_AT_MILLIS = BASE + 5_000;
const SEEDED_AT = "2027-01-01T00:00:00.000Z";
const REMOTE_THREAD = "thread-remote-b";
const LOCAL_THREAD_C = "thread-local-c";
const REMOTE_RUN = "run-remote-b";
const LOCAL_RUN_C = "run-local-c";

const silentSchedulerLayer = Layer.succeed(
  Scheduler.Scheduler,
  Scheduler.Scheduler.of({ register: () => Effect.void }),
);

interface Files {
  readonly root: string;
  readonly homeDir: string;
  readonly remoteDir: string;
}

const withFiles = <A, E>(
  use: (files: Files) => Effect.Effect<A, E, Scope.Scope>,
): Effect.Effect<A, E | PlatformError.PlatformError, never> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-forwarded-automation-" });
    const files: Files = {
      root,
      homeDir: path.join(root, "home"),
      remoteDir: path.join(root, "remote"),
    };
    yield* fs.makeDirectory(files.homeDir, { recursive: true });
    yield* fs.makeDirectory(files.remoteDir, { recursive: true });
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

const peerAuth: EnvironmentAuth.EnvironmentAuth["Service"] = {
  authenticateMcpClient: (request: { readonly headers: Record<string, string | undefined> }) => {
    const bearer = (request.headers["authorization"] ?? "").replace(/^Bearer /i, "");
    if (bearer !== HOME && bearer !== REMOTE && bearer !== OTHER) {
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

const localThreadControl = {
  getState: () => Effect.succeed(null),
  bindManaged: () => Effect.succeed({ bindingId: "binding-1", controlVersion: 1 }),
  recordDispatch: () => Effect.void,
} as unknown as ThreadControlStore.ThreadControlStore["Service"];

const makeConversationStub = (
  machineId: string,
  threadId: string,
  roles?: Map<
    string,
    { readonly botId: string; readonly chatId: string; readonly generation: number }
  >,
) =>
  ({
    getChatLocation: () => Effect.succeedNone,
    resolveThreadRole: (_envId: EnvironmentId, id: ThreadId) => {
      const role = roles?.get(String(id));
      return Effect.succeed(
        role === undefined
          ? ({ kind: "none" } as const)
          : {
              kind: "conversation" as const,
              botId: role.botId,
              chatId: role.chatId,
              generation: role.generation,
            },
      );
    },
    ensureChatReady: (_botId: string, chatId: string) =>
      Effect.succeed({
        chat: { chatId },
        threadId: ThreadId.make(threadId),
        environmentId: EnvironmentId.make(machineId),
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
  }) as unknown as BotConversationService.BotConversationService["Service"];

type WebHandler = (request: Request) => Promise<Response>;

const buildHarness = (
  files: Files,
  options?: {
    readonly homeMachineId?: string;
    readonly remoteEpoch?: number;
  },
) =>
  Effect.gen(function* () {
    const homeId = options?.homeMachineId ?? HOME;
    const remoteSends: Array<string> = [];
    const homeSends: Array<{ readonly threadId: string; readonly commandId: string }> = [];
    let remoteMode: "pass" | "conn-refused" | "drop-before-send" | "drop-after-execute" = "pass";
    let remoteRunStatus: "completed" | "running" = "completed";
    let remoteReceipts: CommandReceiptStore.CommandReceiptStoreV2Shape | undefined;

    const remoteThread = {
      getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project-remote") }),
      sendToThread: (input: { readonly commandId: CommandId; readonly threadId: ThreadId }) =>
        Effect.gen(function* () {
          remoteSends.push(String(input.commandId));
          if (remoteReceipts !== undefined) {
            yield* remoteReceipts
              .upsert({
                commandId: input.commandId,
                threadId: input.threadId,
                commandType: "message.dispatch",
                acceptedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS - 1_000),
                resultSequence: 0,
                status: "accepted",
                error: null,
              })
              .pipe(Effect.orDie);
          }
          return { run: { id: RunId.make(REMOTE_RUN) } };
        }),
      waitForThread: () =>
        Effect.succeed({ threadId: ThreadId.make(REMOTE_THREAD), run: null, timedOut: false }),
      getThreadProjection: () =>
        Effect.succeed({
          runs: [
            {
              id: RunId.make(REMOTE_RUN),
              status: remoteRunStatus,
              userMessageId: MessageId.make("bot-switch-user-message:remote"),
              ...(remoteRunStatus === "completed"
                ? { completedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS) }
                : {}),
            },
          ],
          messages:
            remoteRunStatus === "completed"
              ? [
                  {
                    id: MessageId.make("msg-remote-reply"),
                    role: "assistant",
                    runId: RunId.make(REMOTE_RUN),
                    text: "Remote automation finished",
                    streaming: false,
                  },
                ]
              : [],
        }),
      interruptThread: () => Effect.void,
    } as unknown as ThreadManagementService.ThreadManagementService["Service"];

    const homeThread = {
      getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project-home") }),
      sendToThread: (input: { readonly commandId: CommandId; readonly threadId: ThreadId }) =>
        Effect.sync(() => {
          homeSends.push({
            threadId: String(input.threadId),
            commandId: String(input.commandId),
          });
          return { run: { id: RunId.make(LOCAL_RUN_C) } };
        }),
      waitForThread: () =>
        Effect.succeed({ threadId: ThreadId.make(LOCAL_THREAD_C), run: null, timedOut: false }),
      getThreadProjection: () =>
        Effect.succeed({
          runs: [
            {
              id: RunId.make(LOCAL_RUN_C),
              status: "completed",
              completedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS),
            },
          ],
          messages: [
            {
              id: MessageId.make("msg-local-reply"),
              role: "assistant",
              runId: RunId.make(LOCAL_RUN_C),
              text: "Local C finished",
              streaming: false,
            },
          ],
        }),
      interruptThread: () => Effect.void,
    } as unknown as ThreadManagementService.ThreadManagementService["Service"];

    const homeDatabase = yield* buildBotDatabase(files.homeDir);
    const remoteDatabase = yield* buildBotDatabase(files.remoteDir);
    const homeDbLayer = Layer.succeed(BotPersistence.BotDatabase, homeDatabase);
    const remoteDbLayer = Layer.succeed(BotPersistence.BotDatabase, remoteDatabase);
    const homeThreadRoles = new Map<
      string,
      { readonly botId: string; readonly chatId: string; readonly generation: number }
    >();
    const homeConversation = makeConversationStub(homeId, LOCAL_THREAD_C, homeThreadRoles);
    const remoteConversation = makeConversationStub(REMOTE, REMOTE_THREAD);

    let handlers: Record<string, WebHandler> = {};
    const peerFetch = ((input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers as Record<string, string> | undefined);
      const url = String(input);
      const host = new URL(url).hostname;
      const handler = handlers[host];
      if (handler === undefined) {
        return Promise.reject(
          Object.assign(new Error(`connect ECONNREFUSED ${host}`), { code: "ECONNREFUSED" }),
        );
      }
      if (host === `${REMOTE.toLowerCase()}.test`) {
        if (remoteMode === "conn-refused") {
          return Promise.reject(
            Object.assign(new Error(`connect ECONNREFUSED ${host}`), { code: "ECONNREFUSED" }),
          );
        }
        if (remoteMode === "drop-before-send" && url.includes("/bot-switch/execute-turn")) {
          return Promise.reject(new Error("transport dropped before answer"));
        }
        if (remoteMode === "drop-after-execute" && url.includes("/bot-switch/execute-turn")) {
          return handler(
            new Request(url, {
              method: init?.method ?? "POST",
              headers,
              body: init?.body ?? null,
            }),
          ).then(() => {
            throw new Error("transport dropped after remote execute");
          });
        }
      }
      return handler(
        new Request(url, {
          method: init?.method ?? "POST",
          headers,
          body: init?.body ?? null,
        }),
      );
    }) as typeof fetch;

    const makePeerLinks = (callerId: string) =>
      ({
        resolve: (environmentId: EnvironmentId) =>
          Effect.succeed({
            link: {},
            url: `http://${String(environmentId)}.test`,
            token: callerId,
            fetchImpl: peerFetch,
            capabilities: {},
          }),
      }) as unknown as PeerLinks.PeerLinks["Service"];

    const homePeerLinks = makePeerLinks(homeId);
    const remotePeerLinks = makePeerLinks(REMOTE);

    const buildBase = (
      database: BotPersistence.BotDatabase["Service"],
      machineId: string,
      dbLayer: Layer.Layer<BotPersistence.BotDatabase>,
      t3Path: string,
      threadManagement: ThreadManagementService.ThreadManagementService["Service"],
      conversation: BotConversationService.BotConversationService["Service"],
      peerLinks: PeerLinks.PeerLinks["Service"],
    ) => {
      const repositoryLayer = BotRepository.layer.pipe(Layer.provide(dbLayer));
      const receiptsLayer = CommandReceiptStore.layer.pipe(
        Layer.provide(SqlitePersistence.layerFromPath(t3Path)),
        Layer.orDie,
      );
      return Layer.mergeAll(
        Layer.succeed(BotPersistence.BotDatabase, database),
        repositoryLayer,
        BotRunOutcomeService.layer.pipe(Layer.provide(dbLayer)),
        BotTurnContextService.layer.pipe(Layer.provide(repositoryLayer)),
        receiptsLayer,
        Layer.succeed(ThreadControlStore.ThreadControlStore, localThreadControl),
        environmentLayer(machineId),
        Layer.succeed(EnvironmentAuth.EnvironmentAuth, peerAuth),
        Layer.succeed(ThreadManagementService.ThreadManagementService, threadManagement),
        Layer.succeed(BotConversationService.BotConversationService, conversation),
        Layer.succeed(PeerLinks.PeerLinks, peerLinks),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-forwarded-auto-" }),
        ServerSettings.layerTest(),
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(NodeServices.layer));
    };

    const homeContext = yield* Effect.orDie(
      Layer.build(
        buildBase(
          homeDatabase,
          homeId,
          homeDbLayer,
          `${files.homeDir}/t3.sqlite`,
          homeThread,
          homeConversation,
          homePeerLinks,
        ),
      ),
    );
    const remoteContext = yield* Effect.orDie(
      Layer.build(
        buildBase(
          remoteDatabase,
          REMOTE,
          remoteDbLayer,
          `${files.remoteDir}/t3.sqlite`,
          remoteThread,
          remoteConversation,
          remotePeerLinks,
        ),
      ),
    );

    remoteReceipts = yield* Effect.orDie(
      Effect.service(CommandReceiptStore.CommandReceiptStoreV2).pipe(
        Effect.provideContext(remoteContext),
      ),
    );
    const homeRepository = yield* Effect.orDie(
      Effect.service(BotRepository.BotRepository).pipe(Effect.provideContext(homeContext)),
    );
    const remoteRepository = yield* Effect.orDie(
      Effect.service(BotRepository.BotRepository).pipe(Effect.provideContext(remoteContext)),
    );
    const homeOutcomes = yield* Effect.orDie(
      Effect.service(BotRunOutcomeService.BotRunOutcomeService).pipe(
        Effect.provideContext(homeContext),
      ),
    );

    const homeWeb = HttpRouter.toWebHandler(
      BotSwitchPeerHttp.layer.pipe(Layer.provideMerge(Layer.succeedContext(homeContext))),
      { disableLogger: true },
    );
    const remoteWeb = HttpRouter.toWebHandler(
      BotSwitchPeerHttp.layer.pipe(Layer.provideMerge(Layer.succeedContext(remoteContext))),
      { disableLogger: true },
    );
    handlers = {
      [`${homeId.toLowerCase()}.test`]: homeWeb.handler as unknown as WebHandler,
      [`${REMOTE.toLowerCase()}.test`]: remoteWeb.handler as unknown as WebHandler,
    };

    const coordinatorTurnServices: BotRuntimeLayer.BotCoordinatorTurnServices = {
      environmentId: EnvironmentId.make(homeId),
      database: homeDatabase,
      repository: homeRepository,
      peerLinks: homePeerLinks,
      mirror: undefined,
      conversation: homeConversation,
      threadManagement: homeThread,
    };

    const dispatch = BotRuntimeLayer.makeBotAutomationDispatcher({
      currentEnvironmentId: EnvironmentId.make(homeId),
      database: homeDatabase,
      repository: homeRepository,
      botConversation: homeConversation,
      coordinatorTurnServices,
      threadManagement: homeThread,
      threadControl: localThreadControl,
      runOutcomes: homeOutcomes,
    });

    const automationContext = yield* Effect.orDie(
      Layer.build(
        BotAutomationService.layerWithOptions({
          localMachineId: homeId,
          dispatch,
        }).pipe(
          Layer.provide(silentSchedulerLayer),
          Layer.provideMerge(Layer.succeed(BotRepository.BotRepository, homeRepository)),
          Layer.provideMerge(Layer.succeed(BotPersistence.BotDatabase, homeDatabase)),
        ),
      ),
    );
    const automations = yield* Effect.orDie(
      Effect.service(BotAutomationService.BotAutomationService).pipe(
        Effect.provideContext(automationContext),
      ),
    );

    const deliverers = BotRuntimeLayer.makeBotRunOutcomeDeliverers({
      automations,
      database: homeDatabase,
    });
    const outcomeReader = BotRuntimeLayer.makeBotRunOutcomeProjectionReader({
      peerLinks: homePeerLinks,
      database: homeDatabase,
      localMachineId: homeId,
      turnServices: coordinatorTurnServices,
      runOutcomes: homeOutcomes,
    });

    const reconcile = (nowMillis = BASE + 10_000) =>
      homeOutcomes.reconcileOutcomes({
        environmentId: homeId,
        nowMillis,
        deliverers,
        readProjection: () => Effect.succeed(null),
        readOutcomeProjection: outcomeReader,
        canReconcileBot: () => Effect.succeed(true),
        modelStartGraceMs: 0,
        finalReplyGraceMs: 0,
      });

    const botA = yield* homeRepository.createBot({ name: "Alpha" });
    const botB = yield* homeRepository.createBot({ name: "Beta" });
    const botC = yield* homeRepository.createBot({ name: "Gamma" });
    const homeB = yield* homeRepository.getHomeChat(botB.botId);
    const homeC = yield* homeRepository.getHomeChat(botC.botId);
    homeThreadRoles.set(LOCAL_THREAD_C, {
      botId: botC.botId,
      chatId: homeC.chatId,
      generation: 1,
    });

    // Mirror Bot B and its Home chat onto R.
    yield* remoteRepository.createBot({ botId: botB.botId, name: "Beta" });
    const remoteDefaultHome = yield* remoteRepository.getHomeChat(botB.botId);
    yield* remoteRepository.closeChat(remoteDefaultHome.chatId);
    yield* remoteRepository.createChat({
      botId: botB.botId,
      kind: "home",
      chatId: homeB.chatId,
      title: "Home",
    });

    // Seed local binding for C on H.
    yield* homeDatabase.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          INSERT INTO chat_bindings (
            chat_id, generation, bot_id, environment_id, thread_id, status, is_current,
            created_at, updated_at
          ) VALUES (
            ${homeC.chatId}, 1, ${botC.botId}, ${homeId}, ${LOCAL_THREAD_C},
            'ready', 1, ${SEEDED_AT}, ${SEEDED_AT}
          )
        `,
      ),
    );

    const remoteEpoch = options?.remoteEpoch ?? 2;
    yield* homeDatabase.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id, home_machine_id
            ) VALUES (
              ${botA.botId}, ${HOME}, 1, 'active', NULL, ${SEEDED_AT}, 'switch-a', ${HOME}
            )
          `;
          yield* sql`
            INSERT INTO bot_coordinator_state (
              bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
              active_switch_id, home_machine_id
            ) VALUES (
              ${botB.botId}, ${REMOTE}, 2, 'active', NULL, ${SEEDED_AT}, ${SWITCH_ID}, ${HOME}
            )
          `;
          yield* sql`
            INSERT INTO bot_switch_log (
              switch_id, bot_id, from_machine_id, to_machine_id, expected_epoch, new_epoch,
              source_offline, status, in_flight_json, created_at, updated_at
            ) VALUES (
              ${SWITCH_ID}, ${botB.botId}, ${HOME}, ${REMOTE}, 1, 2, 0, 'ready', '[]',
              ${SEEDED_AT}, ${SEEDED_AT}
            )
          `;
        }),
      ),
    );
    yield* remoteDatabase.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
            active_switch_id, home_machine_id
          ) VALUES (
            ${botB.botId}, ${REMOTE}, ${remoteEpoch}, 'active', NULL, ${SEEDED_AT}, ${SWITCH_ID},
            ${HOME}
          )
        `,
      ),
    );

    const item = yield* homeRepository.createItem({ botId: botA.botId, title: "Release" });
    yield* automations.saveAutomation({
      automationId: "wait-hr",
      botId: botA.botId,
      kind: "wait",
      name: "Wait",
      timeZone: "UTC",
      config: {
        once: { by: BASE + 1_000, itemId: item.itemId },
        itemId: item.itemId,
        wakeBot: true,
        prompt: "Review release on remote B",
      },
    });
    const moveToB = yield* homeRepository.reassignItem({
      itemId: item.itemId,
      expectedVersion: item.version,
      target: { kind: "bot", botId: botB.botId },
      callerNamespace: "ws:owner",
      actor: { kind: "owner", id: "ws:owner" },
      clientRequestId: "move-to-b",
      localMachineId: HOME,
    });

    const dispose = Effect.gen(function* () {
      yield* Effect.promise(() => homeWeb.dispose()).pipe(Effect.ignore);
      yield* Effect.promise(() => remoteWeb.dispose()).pipe(Effect.ignore);
    });

    return {
      homeDatabase,
      homeRepository,
      homeOutcomes,
      automations,
      dispatch,
      botA,
      botB,
      botC,
      homeB,
      homeC,
      item,
      moveToB,
      remoteSends,
      homeSends,
      setRemoteMode: (next: typeof remoteMode) => {
        remoteMode = next;
      },
      setRemoteRunStatus: (next: typeof remoteRunStatus) => {
        remoteRunStatus = next;
      },
      reconcile,
      dispose,
    };
  });

const withHarness = <A, E>(
  options: Parameters<typeof buildHarness>[1],
  use: (harness: Effect.Success<ReturnType<typeof buildHarness>>) => Effect.Effect<A, E>,
) =>
  withFiles((files) =>
    buildHarness(files, options).pipe(
      Effect.flatMap((harness) => use(harness).pipe(Effect.ensuring(harness.dispose))),
    ),
  );

it.live(
  "H->R happy path forwards reassigned wait once, never executes locally on H, and settles once",
  () =>
    withHarness(undefined, (h) =>
      Effect.gen(function* () {
        yield* h.automations.tick(BASE + 1_000);
        assert.lengthOf(h.homeSends, 0);
        assert.lengthOf(h.remoteSends, 1);

        const afterDispatch = (yield* h.automations.listRuns("wait-hr"))[0]!;
        assert.equal(afterDispatch.status, "dispatched");
        assert.equal(afterDispatch.nativeEnvironmentId, REMOTE);
        assert.equal(afterDispatch.nativeThreadId, REMOTE_THREAD);
        assert.equal(afterDispatch.nativeRunId, REMOTE_RUN);
        assert.equal(afterDispatch.nativeCommandId, `bot-automation:${afterDispatch.runId}`);
        assert.deepStrictEqual(h.remoteSends, [`bot-automation:${afterDispatch.runId}`]);

        const firstReconcile = yield* h.reconcile(BASE + 10_000);
        assert.equal(firstReconcile.delivered, 1);
        const settled = (yield* h.automations.listRuns("wait-hr"))[0]!;
        assert.equal(settled.status, "completed");
        assert.equal(settled.deliveryStatus, "delivered");
        assert.equal(settled.executionStatus, "completed");

        // Repeating ticks and reconciles produces zero extra sends or deliveries.
        yield* h.automations.tick(BASE + 61_000);
        const secondReconcile = yield* h.reconcile(BASE + 62_000);
        assert.equal(secondReconcile.delivered, 0);
        assert.lengthOf(h.homeSends, 0);
        assert.lengthOf(h.remoteSends, 1);
      }),
    ),
);

it.live(
  "R disconnect/reconnect recovers both pre-wire peer_link_unavailable and mid-flight drops",
  () =>
    Effect.gen(function* () {
      // 2a: Pre-wire ECONNREFUSED defers as pending / peer_link_unavailable, then forwards once.
      yield* withHarness(undefined, (h) =>
        Effect.gen(function* () {
          h.setRemoteMode("conn-refused");
          yield* h.automations.tick(BASE + 1_000);
          assert.lengthOf(h.homeSends, 0);
          assert.lengthOf(h.remoteSends, 0);
          const deferred = (yield* h.automations.listRuns("wait-hr"))[0]!;
          assert.equal(deferred.status, "pending");
          assert.equal(deferred.errorCode, "peer_link_unavailable");
          assert.isNull(
            yield* h.homeOutcomes.getByCommand(`bot-automation:${deferred.runId}`, "automation"),
          );

          h.setRemoteMode("pass");
          yield* h.automations.tick(BASE + 61_000);
          assert.lengthOf(h.homeSends, 0);
          assert.deepStrictEqual(h.remoteSends, [`bot-automation:${deferred.runId}`]);
          const delivered = yield* h.reconcile(BASE + 70_000);
          assert.equal(delivered.delivered, 1);
          const completed = (yield* h.automations.listRuns("wait-hr"))[0]!;
          assert.equal(completed.status, "completed");
          assert.equal(completed.nativeThreadId, REMOTE_THREAD);
          assert.equal(completed.nativeRunId, REMOTE_RUN);
        }),
      );

      // 2b: Mid-flight drop preserves forwardIntent, reconciles not_executed, resends once.
      yield* withHarness(undefined, (h) =>
        Effect.gen(function* () {
          h.setRemoteMode("drop-before-send");
          yield* h.automations.tick(BASE + 1_000);
          assert.lengthOf(h.homeSends, 0);
          assert.lengthOf(h.remoteSends, 0);
          const dispatched = (yield* h.automations.listRuns("wait-hr"))[0]!;
          assert.equal(dispatched.status, "dispatched");
          assert.equal(dispatched.nativeEnvironmentId, REMOTE);
          assert.equal(dispatched.nativeCommandId, `bot-automation:${dispatched.runId}`);

          // Still offline: reconcile leaves it pending with zero sends.
          h.setRemoteMode("conn-refused");
          const offlineReconcile = yield* h.reconcile(BASE + 10_000);
          assert.equal(offlineReconcile.delivered, 0);
          assert.lengthOf(h.remoteSends, 0);

          // R reconnects (B stays on R): not_executed triggers one resend and settles once.
          h.setRemoteMode("pass");
          const reconnectedReconcile = yield* h.reconcile(BASE + 60_000);
          assert.equal(reconnectedReconcile.delivered, 1);
          assert.lengthOf(h.homeSends, 0);
          assert.deepStrictEqual(h.remoteSends, [`bot-automation:${dispatched.runId}`]);
          const settledReconcile = yield* h.reconcile(BASE + 120_000);
          assert.equal(settledReconcile.delivered, 0);
          const completed = (yield* h.automations.listRuns("wait-hr"))[0]!;
          assert.equal(completed.status, "completed");
          assert.equal(completed.nativeThreadId, REMOTE_THREAD);
          assert.equal(completed.nativeRunId, REMOTE_RUN);
        }),
      );
    }),
);

it.live("paused remote target B defers until resumed on H, then forwards once to R", () =>
  withHarness(undefined, (h) =>
    Effect.gen(function* () {
      yield* h.homeRepository.updateBot({ botId: h.botB.botId, status: "paused" });
      yield* h.automations.tick(BASE + 1_000);
      assert.lengthOf(h.homeSends, 0);
      assert.lengthOf(h.remoteSends, 0);
      const deferred = (yield* h.automations.listRuns("wait-hr"))[0]!;
      assert.equal(deferred.status, "pending");
      assert.equal(deferred.errorCode, "target_bot_paused");

      yield* h.homeRepository.updateBot({ botId: h.botB.botId, status: "active" });
      yield* h.automations.tick(BASE + 61_000);
      assert.lengthOf(h.homeSends, 0);
      assert.lengthOf(h.remoteSends, 1);
      yield* h.reconcile(BASE + 70_000);
      assert.equal((yield* h.automations.listRuns("wait-hr"))[0]?.status, "completed");
    }),
  ),
);

it.live(
  "reassignment to C before due and while deferred during R disconnect executes only on C",
  () =>
    Effect.gen(function* () {
      // 4a: Reassigned to C before due.
      yield* withHarness(undefined, (h) =>
        Effect.gen(function* () {
          yield* h.homeRepository.reassignItem({
            itemId: h.item.itemId,
            expectedVersion: h.moveToB.item.version,
            target: { kind: "bot", botId: h.botC.botId },
            callerNamespace: "ws:owner",
            actor: { kind: "owner", id: "ws:owner" },
            clientRequestId: "move-to-c-before-due",
            localMachineId: HOME,
          });
          yield* h.automations.tick(BASE + 1_000);
          assert.lengthOf(h.remoteSends, 0);
          assert.lengthOf(h.homeSends, 1);
          assert.equal(h.homeSends[0]?.threadId, LOCAL_THREAD_C);
        }),
      );

      // 4b: Reassigned to C while deferred during R disconnect.
      yield* withHarness(undefined, (h) =>
        Effect.gen(function* () {
          h.setRemoteMode("conn-refused");
          yield* h.automations.tick(BASE + 1_000);
          assert.lengthOf(h.remoteSends, 0);
          assert.lengthOf(h.homeSends, 0);
          const deferred = (yield* h.automations.listRuns("wait-hr"))[0]!;
          assert.equal(deferred.status, "pending");
          assert.equal(deferred.errorCode, "peer_link_unavailable");

          yield* h.homeRepository.reassignItem({
            itemId: h.item.itemId,
            expectedVersion: h.moveToB.item.version,
            target: { kind: "bot", botId: h.botC.botId },
            callerNamespace: "ws:owner",
            actor: { kind: "owner", id: "ws:owner" },
            clientRequestId: "move-to-c-while-deferred",
            localMachineId: HOME,
          });
          h.setRemoteMode("pass");
          yield* h.automations.tick(BASE + 61_000);
          assert.lengthOf(h.remoteSends, 0);
          assert.lengthOf(h.homeSends, 1);
          assert.equal(h.homeSends[0]?.threadId, LOCAL_THREAD_C);
        }),
      );
    }),
);

it.live(
  "old machine epoch mismatch rejects with 409, discards forwardIntent, and non-Home never forwards",
  () =>
    Effect.gen(function* () {
      // 5a: Stale epoch 1 on R rejects H's epoch 2 forward without executing anywhere.
      yield* withHarness({ remoteEpoch: 1 }, (h) =>
        Effect.gen(function* () {
          yield* h.automations.tick(BASE + 1_000);
          assert.lengthOf(h.homeSends, 0);
          assert.lengthOf(h.remoteSends, 0);
          const deferred = (yield* h.automations.listRuns("wait-hr"))[0]!;
          assert.equal(deferred.status, "pending");
          assert.equal(deferred.errorCode, "target_not_coordinator");
          assert.isNull(
            yield* h.homeOutcomes.getByCommand(`bot-automation:${deferred.runId}`, "automation"),
          );
          const wait = (yield* h.automations.listAutomations(h.botA.botId)).find(
            (row) => row.automationId === "wait-hr",
          );
          assert.equal(wait?.status, "active");
          assert.isTrue(wait?.enabled);
        }),
      );

      // 5b: Non-Home machine neither schedules nor forwards.
      yield* withHarness({ homeMachineId: OTHER }, (h) =>
        Effect.gen(function* () {
          yield* h.automations.tick(BASE + 1_000);
          assert.lengthOf(h.homeSends, 0);
          assert.lengthOf(h.remoteSends, 0);
          assert.lengthOf(yield* h.automations.listRuns("wait-hr"), 0);

          const automation = (yield* h.automations.listAutomations(h.botA.botId)).find(
            (row) => row.automationId === "wait-hr",
          )!;
          const dueIso = DateTime.formatIso(DateTime.makeUnsafe(BASE + 1_000));
          const syntheticRun: BotAutomationService.BotAutomationRunRecord = {
            runId: "run-non-home-guard",
            automationId: automation.automationId,
            botId: h.botA.botId,
            trigger: "wait",
            dedupeKey: "wait:once",
            status: "dispatching",
            scheduledFor: dueIso,
            startedAt: dueIso,
            dispatchedAt: null,
            finishedAt: null,
            modelWoken: false,
            wakeBot: true,
            deliveryStatus: "pending",
            executionChatId: h.homeB.chatId,
            deliveryChatId: h.homeB.chatId,
            targetDestination: "home",
            itemId: h.item.itemId,
            epoch: 1,
            resultNote: null,
            errorCode: null,
            errorMessage: null,
            eventSource: null,
            eventId: null,
            prKey: null,
            headSha: null,
            eventKind: null,
            context: {},
            createdAt: dueIso,
            updatedAt: dueIso,
            nativeEnvironmentId: null,
            nativeThreadId: null,
            nativeRunId: null,
            nativeCommandId: null,
            nativeUserMessageId: null,
            executionStatus: null,
          };
          const refused = yield* Effect.flip(
            h.dispatch({
              automation: { ...automation, botId: h.botB.botId, chatId: h.homeB.chatId },
              run: syntheticRun,
              executionChatId: h.homeB.chatId,
              deliveryChatId: h.homeB.chatId,
              wakeBot: true,
              targetDestination: "home",
              targetAssignmentVersion: h.moveToB.item.assignmentVersion ?? 1,
              targetBotEpoch: 2,
              targetItemId: h.item.itemId,
            }),
          );
          assert.equal(refused.code, "target_not_coordinator");
          assert.lengthOf(h.homeSends, 0);
          assert.lengthOf(h.remoteSends, 0);
        }),
      );
    }),
);
