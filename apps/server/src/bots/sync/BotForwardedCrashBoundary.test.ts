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
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as HttpRouter from "effect/http/HttpRouter";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotCoordinatorSwitch from "./BotCoordinatorSwitch.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";

/**
 * E3-1 recovery: H persists the execution intent before forwarding and recovers it by the original
 * command id from the executor after a crash. These cases cross every breakpoint: before send, B
 * received while H lost the answer, B finished before H registered, result registered before
 * business settlement, and a switch while the intent was open.
 */

const HOME = "machine-H";
const EXECUTOR = "machine-B";
const BOT = "bot-forwarded-crash";
const SWITCH = "switch-forwarded-crash";
const EPOCH = 6;
const REMOTE_THREAD = "thread-crash-home";
const COMMAND = "cmd-forwarded-crash";
const USER_MESSAGE = `bot-switch-user-message:${COMMAND}`;
const RUN_ID = "run-crash";
const REPLY = "Forwarded answer kept on the executor";
const COMPLETED_AT_MILLIS = Date.UTC(2026, 2, 4, 5, 6, 7, 890);
const SEEDED_AT = "2026-03-04T00:00:00.000Z";
const FUTURE_MILLIS = 4_102_444_800_000;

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

interface Harness {
  readonly homeDatabase: BotPersistence.BotDatabase["Service"];
  readonly executorDatabase: BotPersistence.BotDatabase["Service"];
  readonly homeRepository: BotRepository.BotRepository["Service"];
  readonly homeOutcomes: BotRunOutcomeService.BotRunOutcomeService["Service"];
  readonly homeContext: Context.Context<never>;
  readonly homeChatId: string;
  readonly sends: Array<string>;
  readonly setProjection: (state: {
    readonly status: "running" | "completed" | "failed";
    readonly replyText?: string;
  }) => void;
  readonly setMode: (
    mode: "pass" | "reject-before-send" | "drop-after-execute" | "fire-and-forget",
  ) => void;
  readonly setExecutorHandler: (handler: WebHandler | undefined) => void;
  readonly setMachineHandler: (machineId: string, handler: WebHandler | undefined) => void;
  /** B's own unmodified routes, so a test can wrap one without losing the others. */
  readonly executorHandler: WebHandler;
  readonly makeOutcomeReader: (
    runOutcomes: BotRunOutcomeService.BotRunOutcomeService["Service"],
  ) => (
    outcome: BotRunOutcomeService.BotRunOutcomeRecord,
  ) => Effect.Effect<BotRunOutcomeService.BotNativeThreadProjection | null>;
  readonly waitForSend: Effect.Effect<void>;
  readonly reconcile: (
    extra?: Partial<BotRunOutcomeService.ReconcileBotRunOutcomesInput>,
  ) => Effect.Effect<
    BotRunOutcomeService.ReconcileBotRunOutcomesResult,
    BotRunOutcomeService.BotRunOutcomeServiceError
  >;
  readonly dispatch: (
    commandId?: string,
  ) => Effect.Effect<unknown, BotCoordinatorSwitch.BotSwitchPeerError>;
  readonly dispose: Effect.Effect<void, never, never>;
}

const buildHarness = (files: Files) =>
  Effect.gen(function* () {
    const sends: Array<string> = [];
    const firstSend = yield* Deferred.make<void>();
    let projectionState: { status: "running" | "completed" | "failed"; replyText: string } = {
      status: "running",
      replyText: REPLY,
    };
    let executorReceipts: CommandReceiptStore.CommandReceiptStoreV2Shape | undefined;
    const executorThread = {
      getThreadShell: () => Effect.succeed({ projectId: ProjectId.make("project-executor") }),
      sendToThread: (input: { readonly commandId: CommandId; readonly threadId: ThreadId }) =>
        Effect.gen(function* () {
          sends.push(String(input.commandId));
          yield* Deferred.succeed(firstSend, undefined).pipe(Effect.ignore);
          if (executorReceipts !== undefined) {
            yield* executorReceipts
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
          return { run: { id: RunId.make(RUN_ID) } };
        }),
      waitForThread: () =>
        Effect.succeed({ threadId: ThreadId.make(REMOTE_THREAD), run: null, timedOut: false }),
      getThreadProjection: () =>
        Effect.succeed({
          runs: [
            {
              id: RunId.make(RUN_ID),
              status: projectionState.status,
              userMessageId: MessageId.make(USER_MESSAGE),
              ...(projectionState.status === "running"
                ? {}
                : { completedAt: DateTime.makeUnsafe(COMPLETED_AT_MILLIS) }),
            },
          ],
          messages: [
            {
              id: MessageId.make(USER_MESSAGE),
              role: "user",
              runId: RunId.make(RUN_ID),
              text: "Hello from H",
              streaming: false,
            },
            ...(projectionState.status === "completed"
              ? [
                  {
                    id: MessageId.make("message-crash-reply"),
                    role: "assistant",
                    runId: RunId.make(RUN_ID),
                    text: projectionState.replyText,
                    streaming: false,
                  },
                ]
              : []),
          ],
        }),
      interruptThread: () => Effect.void,
    } as unknown as ThreadManagementService.ThreadManagementService["Service"];

    const base = (
      database: BotPersistence.BotDatabase["Service"],
      machineId: string,
      dbLayer: Layer.Layer<BotPersistence.BotDatabase>,
      t3Path: string,
    ) => {
      const receiptsLayer = CommandReceiptStore.layer.pipe(
        Layer.provide(SqlitePersistence.layerFromPath(t3Path)),
        Layer.orDie,
      );
      return Layer.mergeAll(
        Layer.succeed(BotPersistence.BotDatabase, database),
        BotRepository.layer.pipe(Layer.provide(dbLayer)),
        BotRunOutcomeService.layer.pipe(Layer.provide(dbLayer)),
        receiptsLayer,
        environmentLayer(machineId),
        Layer.succeed(EnvironmentAuth.EnvironmentAuth, peerAuth),
        Layer.succeed(ThreadManagementService.ThreadManagementService, executorThread),
        Layer.succeed(BotConversationService.BotConversationService, localConversation),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-forwarded-crash-" }),
        ServerSettings.layerTest(),
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(NodeServices.layer));
    };

    const homeDatabase = yield* buildBotDatabase(files.homeDir);
    const executorDatabase = yield* buildBotDatabase(files.executorDir);
    const homeDbLayer = Layer.succeed(BotPersistence.BotDatabase, homeDatabase);
    const executorDbLayer = Layer.succeed(BotPersistence.BotDatabase, executorDatabase);

    let handlers: Record<string, WebHandler> = {};
    let mode: "pass" | "reject-before-send" | "drop-after-execute" | "fire-and-forget" = "pass";
    const peerFetch = ((input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers as Record<string, string> | undefined);
      const host = new URL(String(input)).hostname;
      const handler = handlers[host];
      if (handler === undefined) {
        return Promise.reject(new Error(`no machine answers at ${host}`));
      }
      const request = new Request(String(input), {
        method: init?.method ?? "POST",
        headers,
        body: init?.body ?? null,
      });
      if (host === `${EXECUTOR.toLowerCase()}.test`) {
        if (mode === "reject-before-send") {
          return Promise.reject(new Error("H died before the request reached B"));
        }
        if (mode === "drop-after-execute") {
          return handler(request).then(
            () => {
              throw new Error("H died before receiving B's answer");
            },
            (cause) => {
              throw cause;
            },
          );
        }
        if (mode === "fire-and-forget") {
          void handler(request).catch(() => undefined);
          return Promise.reject(new Error("H died while B was still executing"));
        }
      }
      return handler(request);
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
        base(homeDatabase, HOME, homeDbLayer, `${files.homeDir}/t3.sqlite`),
        Layer.succeed(PeerLinks.PeerLinks, homePeerLinks),
      ),
    ).pipe(Effect.orDie);
    const executorContext = yield* Layer.build(
      Layer.mergeAll(
        base(executorDatabase, EXECUTOR, executorDbLayer, `${files.executorDir}/t3.sqlite`),
        Layer.succeed(PeerLinks.PeerLinks, executorPeerLinks),
      ),
    ).pipe(Effect.orDie);
    executorReceipts = yield* Effect.service(CommandReceiptStore.CommandReceiptStoreV2).pipe(
      Effect.provideContext(executorContext),
      Effect.orDie,
    );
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
    handlers = {
      [`${HOME.toLowerCase()}.test`]: homeWeb.handler as unknown as WebHandler,
      [`${EXECUTOR.toLowerCase()}.test`]: executorWeb.handler as unknown as WebHandler,
    };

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
    yield* executorDatabase.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
            INSERT INTO bot_thread_control (
              environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
            ) VALUES (
              ${EXECUTOR}, ${REMOTE_THREAD}, 'bot_managed', ${BOT}, 'binding-crash', 1,
              ${SEEDED_AT}
            )
          `,
      ),
    );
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

    const turnServices = {
      environmentId: EnvironmentId.make(HOME),
      database: homeDatabase,
      repository: homeRepository,
      conversation: localConversation,
      threadManagement: executorThread,
      peerLinks: homePeerLinks,
      mirror: undefined,
    };
    const makeOutcomeReader: Harness["makeOutcomeReader"] = (runOutcomes) =>
      BotRuntimeLayer.makeBotRunOutcomeProjectionReader({
        peerLinks: homePeerLinks,
        database: homeDatabase,
        localMachineId: HOME,
        turnServices,
        runOutcomes,
      });
    const outcomeReader = makeOutcomeReader(homeOutcomes);
    const reconcile: Harness["reconcile"] = (extra) =>
      homeOutcomes.reconcileOutcomes({
        environmentId: HOME,
        readProjection: () => Effect.succeed(null),
        readOutcomeProjection: outcomeReader,
        canReconcileBot: () => Effect.succeed(true),
        modelStartGraceMs: 0,
        finalReplyGraceMs: 0,
        ...extra,
      });
    const dispatch: Harness["dispatch"] = (commandId = COMMAND) =>
      BotRuntimeLayer.executeBotTurnOnActiveCoordinator({
        botId: BOT,
        text: "Hello from H",
        commandId,
        chatId: homeChat.chatId,
        forwardOutcome: {
          consumerKind: "connector",
          consumerRef: {
            platform: "telegram",
            accountId: "tg-crash",
            inboundEventId: "event-crash",
          },
          userMessageId: USER_MESSAGE,
        },
      }).pipe(
        Effect.provideContext(
          Context.add(homeContext, PeerLinks.PeerLinks, homePeerLinks as never) as never,
        ),
      );

    let disposed = false;
    const dispose = Effect.gen(function* () {
      if (disposed) return;
      disposed = true;
      yield* Effect.promise(() => homeWeb.dispose()).pipe(Effect.ignore);
      yield* Effect.promise(() => executorWeb.dispose()).pipe(Effect.ignore);
    });
    return {
      homeDatabase,
      executorDatabase,
      homeRepository,
      homeOutcomes,
      homeContext,
      homeChatId: homeChat.chatId,
      sends,
      executorHandler: executorWeb.handler as unknown as WebHandler,
      waitForSend: Deferred.await(firstSend),
      setProjection: (state) => {
        projectionState = {
          status: state.status,
          replyText: state.replyText ?? projectionState.replyText,
        };
      },
      setMode: (next) => {
        mode = next;
      },
      setExecutorHandler: (handler) => {
        if (handler === undefined) {
          delete handlers[`${EXECUTOR.toLowerCase()}.test`];
        } else {
          handlers[`${EXECUTOR.toLowerCase()}.test`] = handler;
        }
      },
      setMachineHandler: (machineId, handler) => {
        const host = `${machineId.toLowerCase()}.test`;
        if (handler === undefined) {
          delete handlers[host];
        } else {
          handlers[host] = handler;
        }
      },
      makeOutcomeReader,
      reconcile,
      dispatch,
      dispose,
    } satisfies Harness;
  });

const withHarness = <A, E>(
  files: Files,
  use: (harness: Harness) => Effect.Effect<A, E>,
): Effect.Effect<A, E | PlatformError.PlatformError, never> =>
  withFiles((files) =>
    buildHarness(files).pipe(
      Effect.orDie,
      Effect.flatMap((harness) => use(harness).pipe(Effect.ensuring(harness.dispose))),
    ),
  );

const outcomeRows = (harness: Harness) =>
  harness.homeDatabase.transaction(
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) =>
        sql<{
          readonly outcome_id: string;
          readonly thread_id: string;
          readonly command_id: string;
          readonly result_state: string;
          readonly result_revision: number;
          readonly final_text: string | null;
          readonly delivered_at: string | null;
          readonly archived_at: string | null;
          readonly error_code: string | null;
          readonly error_message: string | null;
          readonly environment_id: string;
          readonly execution_environment_id: string | null;
          readonly answering_run_id: string | null;
          readonly evidence_json: string | null;
        }>`SELECT * FROM bot_run_outcomes ORDER BY created_at ASC`,
    ),
  );

type BreakpointError =
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | BotRunOutcomeService.BotRunOutcomeServiceError
  | BotCoordinatorSwitch.BotSwitchPeerError
  | SqlError.SqlError;

const runBreakpoint = (use: (harness: Harness) => Effect.Effect<void, BreakpointError>) =>
  withFiles((files) => withHarness(files, use).pipe(Effect.orDie));

it.live("breakpoint 1: a crash before send is verified as not executed and resent once", () =>
  runBreakpoint((harness) =>
    Effect.gen(function* () {
      harness.setMode("reject-before-send");
      yield* Effect.exit(harness.dispatch());
      const before = yield* outcomeRows(harness);
      assert.lengthOf(before, 1, "the intent row is durable before any send");
      assert.equal(before[0]?.thread_id, "", "the native thread id is still unknown");
      assert.equal(before[0]?.result_state, "pending");
      assert.lengthOf(harness.sends, 0, "B never received the first attempt");

      harness.setMode("pass");
      harness.setProjection({ status: "completed" });
      const delivered: Array<string> = [];
      const result = yield* harness.reconcile({
        deliverers: {
          connector: (outcome) =>
            Effect.sync(() => {
              delivered.push(outcome.outcomeId);
            }).pipe(Effect.as({ status: "delivered" as const })),
        },
      });
      assert.equal(result.settled, 1, "the resent result settled the same outcome row");
      assert.equal(result.delivered, 1);
      assert.lengthOf(harness.sends, 1, "B executed exactly once");
      const after = yield* outcomeRows(harness);
      assert.equal(after[0]?.result_state, "success");
      assert.equal(after[0]?.final_text, REPLY);
      assert.equal(after[0]?.thread_id, REMOTE_THREAD);
      assert.equal(after[0]?.answering_run_id, RUN_ID);
      assert.equal(after[0]?.result_revision, 1);
      assert.deepEqual(delivered, [after[0]?.outcome_id]);

      const again = yield* harness.reconcile({
        deliverers: {
          connector: (outcome) =>
            Effect.sync(() => {
              delivered.push(outcome.outcomeId);
            }).pipe(Effect.as({ status: "delivered" as const })),
        },
        nowMillis: FUTURE_MILLIS,
      });
      assert.equal(again.settled, 0);
      assert.equal(again.delivered, 0, "a settled, delivered result is never delivered twice");
      assert.lengthOf(harness.sends, 1, "the restart re-executed nothing");
      assert.deepEqual(delivered, [after[0]?.outcome_id]);
    }),
  ),
);

it.live(
  "breakpoint 2: B accepted while H lost the answer; H waits without resending, then recovers",
  () =>
    runBreakpoint((harness) =>
      Effect.gen(function* () {
        harness.setMode("fire-and-forget");
        yield* Effect.exit(harness.dispatch());
        // B accepted the command (receipt exists) and is still running its turn.
        yield* harness.waitForSend;
        harness.setMode("pass");
        const waiting = yield* harness.reconcile({
          nowMillis: FUTURE_MILLIS,
        });
        assert.lengthOf(harness.sends, 1, "the receipt proves execution; nothing was resent");
        assert.equal(waiting.pending, 1);
        const before = yield* outcomeRows(harness);
        assert.equal(before[0]?.result_state, "pending");
        assert.lengthOf(harness.sends, 1, "a still-running run is waited for, never re-sent");

        harness.setProjection({ status: "completed" });
        const delivered: Array<string> = [];
        const recovered = yield* harness.reconcile({
          nowMillis: FUTURE_MILLIS + 60_000,
          deliverers: {
            connector: (outcome) =>
              Effect.sync(() => {
                delivered.push(outcome.outcomeId);
              }).pipe(Effect.as({ status: "delivered" as const })),
          },
        });
        assert.equal(recovered.settled, 1);
        assert.equal(recovered.delivered, 1);
        assert.lengthOf(harness.sends, 1, "the finished run is recovered, not re-executed");
        const after = yield* outcomeRows(harness);
        assert.equal(after[0]?.result_state, "success");
        assert.equal(after[0]?.final_text, REPLY);
        assert.equal(after[0]?.thread_id, REMOTE_THREAD);
        assert.equal(after[0]?.answering_run_id, RUN_ID);
        assert.deepEqual(delivered, [after[0]?.outcome_id]);
      }),
    ),
);

it.live(
  "breakpoint 3: B finished but H registered no result; the command id recovers it once",
  () =>
    runBreakpoint((harness) =>
      Effect.gen(function* () {
        harness.setMode("drop-after-execute");
        harness.setProjection({ status: "completed" });
        yield* Effect.exit(harness.dispatch());
        assert.lengthOf(harness.sends, 1, "B really executed");
        harness.setMode("pass");
        const before = yield* outcomeRows(harness);
        assert.lengthOf(before, 1);
        assert.equal(before[0]?.result_state, "pending");
        assert.equal(before[0]?.thread_id, "", "H died before recording the native identity");

        const delivered: Array<string> = [];
        const recovered = yield* harness.reconcile({
          deliverers: {
            connector: (outcome) =>
              Effect.sync(() => {
                delivered.push(outcome.outcomeId);
              }).pipe(Effect.as({ status: "delivered" as const })),
          },
        });
        assert.equal(recovered.settled, 1);
        assert.equal(recovered.delivered, 1);
        assert.lengthOf(harness.sends, 1, "the completed result is pulled, never re-executed");
        const after = yield* outcomeRows(harness);
        assert.equal(after[0]?.result_state, "success");
        assert.equal(after[0]?.final_text, REPLY);
        assert.equal(after[0]?.thread_id, REMOTE_THREAD);
        assert.equal(after[0]?.answering_run_id, RUN_ID);
        assert.equal(after[0]?.result_revision, 1, "the real result settled exactly once");
        assert.deepEqual(delivered, [after[0]?.outcome_id]);
      }),
    ),
);

it.live(
  "breakpoint 4: a settled result survives a crash before business settlement and delivers once",
  () =>
    runBreakpoint((harness) =>
      Effect.gen(function* () {
        harness.setMode("pass");
        harness.setProjection({ status: "completed" });
        yield* harness.dispatch();
        const before = yield* outcomeRows(harness);
        assert.equal(before[0]?.result_state, "success", "H registered the real result");
        assert.isNull(before[0]?.delivered_at, "the business settlement had not happened yet");
        const evidence = JSON.parse(before[0]?.evidence_json ?? "{}") as {
          readonly deliveryOwed?: boolean;
        };
        assert.equal(evidence.deliveryOwed, true);

        const delivered: Array<string> = [];
        const first = yield* harness.reconcile({
          deliverers: {
            connector: (outcome) =>
              Effect.sync(() => {
                delivered.push(outcome.outcomeId);
              }).pipe(Effect.as({ status: "delivered" as const })),
          },
        });
        assert.equal(first.delivered, 1);
        assert.equal(first.settled, 0, "delivery never re-settles a terminal result");
        const after = yield* outcomeRows(harness);
        assert.isNotNull(after[0]?.delivered_at);
        assert.equal(after[0]?.result_revision, 1);
        assert.deepEqual(delivered, [before[0]?.outcome_id]);

        const second = yield* harness.reconcile({
          deliverers: {
            connector: (outcome) =>
              Effect.sync(() => {
                delivered.push(outcome.outcomeId);
              }).pipe(Effect.as({ status: "delivered" as const })),
          },
          nowMillis: FUTURE_MILLIS,
        });
        assert.equal(second.delivered, 0);
        assert.deepEqual(delivered, [before[0]?.outcome_id]);
        assert.lengthOf(harness.sends, 1);
      }),
    ),
);

it.live(
  "breakpoint 5: a switch while the intent is open archives it unknown and never resends",
  () =>
    runBreakpoint((harness) =>
      Effect.gen(function* () {
        harness.setMode("drop-after-execute");
        harness.setProjection({ status: "completed" });
        yield* Effect.exit(harness.dispatch());
        assert.lengthOf(harness.sends, 1);
        const before = yield* outcomeRows(harness);
        assert.equal(before[0]?.result_state, "pending");

        yield* harness.homeOutcomes.markEnvironmentOutcomesUnknown({
          botId: BOT,
          fromEnvironmentId: EXECUTOR,
          toEnvironmentId: "machine-C",
          newEpoch: EPOCH + 1,
        });
        yield* harness.homeDatabase.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
            UPDATE bot_coordinator_state
            SET active_machine_id = 'machine-C',
                active_epoch = ${EPOCH + 1},
                active_switch_id = 'switch-forwarded-crash-c'
            WHERE bot_id = ${BOT}
          `,
          ),
        );
        const moved = yield* outcomeRows(harness);
        assert.equal(moved[0]?.result_state, "unknown");
        assert.isNotNull(moved[0]?.archived_at);
        assert.equal(moved[0]?.error_code, "execution_environment_changed");

        // Recovery on the new machine must not resend the old intent to anyone.
        const scanned = yield* harness.reconcile({ nowMillis: FUTURE_MILLIS });
        assert.equal(scanned.scanned, 0, "the archived old-environment row is not pulled on C");
        assert.lengthOf(harness.sends, 1, "no blind resend on the new machine");
        const after = yield* outcomeRows(harness);
        assert.equal(after[0]?.result_state, "unknown");
        assert.equal(after[0]?.result_revision, 1, "the switch did not settle a result");
      }),
    ),
);

const switchCoordinatorToC = (harness: Harness) =>
  harness.homeDatabase.transaction(
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`
        UPDATE bot_coordinator_state
        SET active_machine_id = 'machine-C',
            active_epoch = ${EPOCH + 1},
            active_switch_id = 'switch-forwarded-crash-c'
        WHERE bot_id = ${BOT}
      `,
    ),
  );

const interceptResendMarkerWrite = (
  service: BotRunOutcomeService.BotRunOutcomeService["Service"],
  hooks: {
    readonly before?: () => Effect.Effect<void>;
    readonly after?: () => Effect.Effect<void>;
  },
) =>
  new Proxy(service, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      const name = String(property);
      if (name !== "registerPending" && name !== "markForwardResendAttempt") {
        return value.bind(target);
      }
      return (...args: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          if (hooks.before !== undefined) yield* hooks.before();
          const result = yield* (
            value as (...callArgs: ReadonlyArray<unknown>) => Effect.Effect<unknown>
          ).apply(target, [...args]);
          if (hooks.after !== undefined) yield* hooks.after();
          return result;
        });
    },
  }) as BotRunOutcomeService.BotRunOutcomeService["Service"];

const installNewMachineHandler = (harness: Harness) => {
  const sends: Array<Readonly<Record<string, unknown>>> = [];
  harness.setMachineHandler("machine-C", async (request) => {
    const path = new URL(request.url).pathname;
    if (!path.endsWith("/bot-switch/execute-turn")) {
      return new Response("not found", { status: 404 });
    }
    const body = (await request.json()) as Readonly<Record<string, unknown>>;
    sends.push(body);
    return Response.json({
      ok: true,
      machineId: "machine-C",
      botId: BOT,
      botEpoch: EPOCH + 1,
      chatId: harness.homeChatId,
      threadId: "thread-from-c",
      runId: "run-from-c",
      replyText: "Reply from the new machine",
      settlement: "success",
      settlementCompletedAt: DateTime.formatIso(DateTime.makeUnsafe(COMPLETED_AT_MILLIS)),
      events: [],
    });
  });
  return sends;
};

const installNotExecutedStatus = (harness: Harness) => {
  const real = harness.executorHandler;
  harness.setMachineHandler(EXECUTOR, async (request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/bot-switch/run-status")) {
      return Response.json({
        state: "not_executed",
        reason: "B never accepted this command",
      });
    }
    return real(request);
  });
};

it.live("a switch after not_executed is read and before the resend marker stops the resend", () =>
  runBreakpoint((harness) =>
    Effect.gen(function* () {
      const newMachineSends = installNewMachineHandler(harness);
      installNotExecutedStatus(harness);
      harness.setMode("reject-before-send");
      yield* Effect.exit(harness.dispatch());
      assert.lengthOf(harness.sends, 0);
      const before = yield* outcomeRows(harness);
      assert.equal(before[0]?.result_state, "pending");
      assert.equal(before[0]?.thread_id, "");
      harness.setMode("pass");

      let switched = false;
      const switchOnce = Effect.fn("switchOnce")(function* () {
        if (switched) return;
        switched = true;
        yield* switchCoordinatorToC(harness).pipe(Effect.orDie);
      });
      const wrapped = interceptResendMarkerWrite(harness.homeOutcomes, {
        before: () => switchOnce(),
      });
      yield* harness.reconcile({
        nowMillis: FUTURE_MILLIS,
        readOutcomeProjection: harness.makeOutcomeReader(wrapped),
      });
      assert.isTrue(switched, "the coordinator changed before the marker was written");
      assert.lengthOf(
        newMachineSends,
        0,
        "a switch before the marker must stop the resend from reaching the new machine",
      );
      const after = yield* outcomeRows(harness);
      assert.equal(after[0]?.result_state, "unknown");
      assert.equal(after[0]?.error_code, "forward_intent_unverified");
      assert.include(after[0]?.error_message ?? "", "coordinator");
      const evidence = JSON.parse(after[0]?.evidence_json ?? "{}") as {
        readonly forwardIntent?: { readonly resendAttempts?: number };
      };
      assert.equal(evidence.forwardIntent?.resendAttempts, 1);
      assert.equal(after[0]?.execution_environment_id, EXECUTOR);
    }),
  ),
);

it.live(
  "a switch after the resend marker and before execute stops the resend on the new machine",
  () =>
    runBreakpoint((harness) =>
      Effect.gen(function* () {
        const newMachineSends = installNewMachineHandler(harness);
        installNotExecutedStatus(harness);
        harness.setMode("reject-before-send");
        yield* Effect.exit(harness.dispatch());
        assert.lengthOf(harness.sends, 0);
        harness.setMode("pass");

        let switched = false;
        const switchOnce = Effect.fn("switchOnce")(function* () {
          if (switched) return;
          switched = true;
          yield* switchCoordinatorToC(harness).pipe(Effect.orDie);
        });
        const wrapped = interceptResendMarkerWrite(harness.homeOutcomes, {
          after: () => switchOnce(),
        });
        yield* harness.reconcile({
          nowMillis: FUTURE_MILLIS,
          readOutcomeProjection: harness.makeOutcomeReader(wrapped),
        });
        assert.isTrue(switched, "the coordinator changed after the marker was written");
        assert.lengthOf(
          newMachineSends,
          0,
          "a switch after the marker must stop the resend before execute",
        );
        const after = yield* outcomeRows(harness);
        assert.equal(after[0]?.result_state, "unknown");
        assert.equal(after[0]?.error_code, "forward_intent_unverified");
        assert.include(after[0]?.error_message ?? "", "coordinator");
        const evidence = JSON.parse(after[0]?.evidence_json ?? "{}") as {
          readonly forwardIntent?: { readonly resendAttempts?: number };
        };
        assert.equal(evidence.forwardIntent?.resendAttempts, 1);
        assert.equal(after[0]?.execution_environment_id, EXECUTOR);
      }),
    ),
);

it.live("two concurrent resend markers allow only one of them to send", () =>
  runBreakpoint((harness) =>
    Effect.gen(function* () {
      let arrived = 0;
      let releaseBoth!: () => void;
      const bothArrived = new Promise<void>((resolve) => {
        releaseBoth = resolve;
      });
      const real = harness.executorHandler;
      harness.setMachineHandler(EXECUTOR, async (request) => {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/bot-switch/run-status")) {
          arrived += 1;
          if (arrived === 2) releaseBoth();
          await bothArrived;
          return Response.json({
            state: "not_executed",
            reason: "B never accepted this command",
          });
        }
        return real(request);
      });
      harness.setMode("reject-before-send");
      yield* Effect.exit(harness.dispatch());
      assert.lengthOf(harness.sends, 0);
      harness.setMode("pass");
      harness.setProjection({ status: "completed" });
      const outcome = yield* harness.homeOutcomes.getByCommand(COMMAND, "connector");
      assert.isNotNull(outcome);
      if (outcome === null) return;
      const reader = harness.makeOutcomeReader(harness.homeOutcomes);
      const first = yield* reader(outcome).pipe(Effect.forkChild({ startImmediately: true }));
      const second = yield* reader(outcome).pipe(Effect.forkChild({ startImmediately: true }));
      yield* Effect.promise(() => bothArrived);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      assert.lengthOf(harness.sends, 1, "the resend marker is a CAS, so only one send wins");
      const after = yield* outcomeRows(harness);
      const evidence = JSON.parse(after[0]?.evidence_json ?? "{}") as {
        readonly forwardIntent?: { readonly resendAttempts?: number };
      };
      assert.equal(evidence.forwardIntent?.resendAttempts, 1);
      assert.equal(after[0]?.execution_environment_id, EXECUTOR);
    }),
  ),
);

it.live("resend registration corrects a pending row and records evidence when the row closed", () =>
  runBreakpoint((harness) =>
    Effect.gen(function* () {
      const real = harness.executorHandler;
      harness.setMachineHandler(EXECUTOR, async (request) => {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/bot-switch/run-status")) {
          return Response.json({
            state: "not_executed",
            reason: "B never accepted this command",
          });
        }
        const answer = await real(request);
        const payload = (await answer.json()) as Readonly<Record<string, unknown>>;
        return Response.json({ ...payload, machineId: "machine-C" });
      });
      harness.setMode("reject-before-send");
      yield* Effect.exit(harness.dispatch("cmd-resend-corrected"));
      yield* Effect.exit(harness.dispatch("cmd-resend-closed"));
      assert.lengthOf(harness.sends, 0);
      harness.setMode("pass");
      harness.setProjection({ status: "completed" });
      const correctedOutcome = yield* harness.homeOutcomes.getByCommand(
        "cmd-resend-corrected",
        "connector",
      );
      const closedOutcome = yield* harness.homeOutcomes.getByCommand(
        "cmd-resend-closed",
        "connector",
      );
      assert.isNotNull(correctedOutcome);
      assert.isNotNull(closedOutcome);
      if (correctedOutcome === null || closedOutcome === null) return;
      let closedOnce = false;
      const outcomes = new Proxy(harness.homeOutcomes, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver);
          if (typeof value !== "function") return value;
          if (String(property) !== "recordForwardResendResult") return value.bind(target);
          return (...args: ReadonlyArray<unknown>) =>
            Effect.gen(function* () {
              const input = args[0] as { readonly outcomeId?: string } | undefined;
              if (input?.outcomeId === closedOutcome.outcomeId && !closedOnce) {
                closedOnce = true;
                yield* target.markEnvironmentOutcomesUnknown({
                  botId: BOT,
                  fromEnvironmentId: EXECUTOR,
                  toEnvironmentId: "machine-C",
                  newEpoch: EPOCH + 1,
                  nowMillis: COMPLETED_AT_MILLIS,
                });
              }
              return yield* (
                value as (...callArgs: ReadonlyArray<unknown>) => Effect.Effect<unknown>
              ).apply(target, [...args]);
            });
        },
      }) as BotRunOutcomeService.BotRunOutcomeService["Service"];
      const reader = harness.makeOutcomeReader(outcomes);
      yield* reader(correctedOutcome);
      yield* reader(closedOutcome);
      assert.isTrue(closedOnce);

      const rows = yield* outcomeRows(harness);
      const corrected = rows.find((row) => row.command_id === "cmd-resend-corrected");
      assert.equal(corrected?.result_state, "pending");
      assert.equal(corrected?.environment_id, "machine-C");
      assert.equal(corrected?.execution_environment_id, "machine-C");
      assert.equal(corrected?.thread_id, REMOTE_THREAD);
      assert.equal(corrected?.answering_run_id, RUN_ID);

      const closed = rows.find((row) => row.command_id === "cmd-resend-closed");
      assert.equal(closed?.result_state, "unknown");
      assert.isNotNull(closed?.archived_at);
      assert.equal(closed?.environment_id, EXECUTOR);
      assert.equal(closed?.execution_environment_id, EXECUTOR);
      const closedEvidence = JSON.parse(closed?.evidence_json ?? "{}") as {
        readonly forwardIntent?: { readonly resendAttempts?: number };
        readonly forwardResendResult?: {
          readonly executedOnMachineId?: string;
          readonly previousEnvironmentId?: string;
          readonly threadId?: string;
          readonly runId?: string;
        };
      };
      assert.equal(closedEvidence.forwardIntent?.resendAttempts, 1);
      assert.equal(closedEvidence.forwardResendResult?.executedOnMachineId, "machine-C");
      assert.equal(closedEvidence.forwardResendResult?.previousEnvironmentId, EXECUTOR);
      assert.equal(closedEvidence.forwardResendResult?.threadId, REMOTE_THREAD);
      assert.equal(closedEvidence.forwardResendResult?.runId, RUN_ID);
    }),
  ),
);

it.live("breakpoint 6: a repeated not_executed answer never sends the intent a second time", () =>
  runBreakpoint((harness) =>
    Effect.gen(function* () {
      const real = harness.executorHandler;
      harness.setExecutorHandler(async (request) => {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/bot-switch/run-status")) {
          return Response.json({
            state: "not_executed",
            reason: "B never accepted this command",
          });
        }
        const answer = await real(request);
        if (path.endsWith("/bot-switch/execute-turn")) {
          throw new Error("H died before B's answer reached it");
        }
        return answer;
      });

      yield* Effect.exit(harness.dispatch());
      assert.lengthOf(harness.sends, 1, "B executed the first attempt");
      const before = yield* outcomeRows(harness);
      assert.equal(before[0]?.thread_id, "", "H died before recording the native identity");

      // First recovery asks B, hears "not executed", and re-sends exactly once.
      const first = yield* harness.reconcile({ nowMillis: FUTURE_MILLIS });
      assert.equal(first.settled, 0, "an unprovable resend settles nothing");
      assert.lengthOf(harness.sends, 2, "the one permitted resend really reached B");
      const attempted = yield* outcomeRows(harness);
      const evidence = JSON.parse(attempted[0]?.evidence_json ?? "{}") as {
        readonly forwardIntent?: {
          readonly resendAttempts?: number;
          readonly resentAt?: string;
        };
      };
      assert.equal(evidence.forwardIntent?.resendAttempts, 1);
      assert.isString(evidence.forwardIntent?.resentAt);
      assert.equal(attempted[0]?.result_state, "unknown");
      assert.equal(attempted[0]?.error_code, "forward_intent_unverified");

      // The next recovery hears the same answer: the cap holds and nothing is sent again.
      const second = yield* harness.reconcile({ nowMillis: FUTURE_MILLIS + 60_000 });
      assert.equal(second.settled, 0);
      assert.lengthOf(harness.sends, 2, "a repeated not_executed never sends a second resend");
      const after = yield* outcomeRows(harness);
      assert.equal(after[0]?.result_state, "unknown", "the intent waits for evidence");
      assert.equal(after[0]?.result_revision, 1);
    }),
  ),
);
