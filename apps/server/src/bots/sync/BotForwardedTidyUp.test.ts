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
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as BotTurnContextService from "../runtime/BotTurnContextService.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSwitchPeerHttp from "./BotSwitchPeerHttp.ts";

/**
 * A forwarded tidy-up keeps its own outcome row so a lost reply has something to reconcile. The
 * `automation` kind carries five constraints: no ops JSON in a chat, no ordinary automation
 * failure or duplicate wake, never listed as owed, unrelated runs untouched, and no memory
 * applied twice.
 */

const HOME = "machine-H";
const EXECUTOR = "machine-B";
const BOT = "bot-forwarded-tidy-up";
const SWITCH = "switch-forwarded-tidy-up";
const EPOCH = 4;
const REMOTE_THREAD = "thread-executor-tidy";
const COMPLETED_AT_MILLIS = Date.UTC(2026, 1, 4, 5, 6, 7, 890);
const SEEDED_AT = "2026-02-04T00:00:00.000Z";
/** The tidy-up turn answers with nothing but its ops array: the JSON that must never reach a chat. */
const TIDY_REPLY = '[{"op":"retire","line":"L1#abcd","reason":"superseded"}]';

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
    const root = yield* fs.makeTempDirectory({ prefix: "t3-forwarded-tidy-up-" });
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
          text: "tidy-up prompt",
          streaming: false,
        },
        {
          id: MessageId.make("message-executor-reply"),
          role: "assistant",
          runId: RunId.make("run-executor"),
          text: TIDY_REPLY,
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
  ensureProactiveChat: (botId: string, kind: "look_around" | "tidy_up") =>
    Effect.succeed({
      chatId: `proactive:${kind === "tidy_up" ? "tidy-up" : "look-around"}:${botId}`,
      botId,
      kind: "side",
      status: "open",
      title: kind === "tidy_up" ? "Memory upkeep" : "Look around",
      metadata: { proactiveKind: kind, hidden: true },
    }),
} as unknown as BotConversationService.BotConversationService["Service"];

type WebHandler = (request: Request) => Promise<Response>;

it.live("a forwarded tidy-up leaves H an outcome row with the executor's settlement", () =>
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
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-forwarded-tidy-up-" }),
          ServerSettings.layerTest(),
          ProviderInstanceRegistry.layerEmpty,
        ).pipe(Layer.provideMerge(NodeServices.layer));
      };

      const homeDatabase = yield* buildBotDatabase(files.homeDir);
      const executorDatabase = yield* buildBotDatabase(files.executorDir);
      const homeDbLayer = Layer.succeed(BotPersistence.BotDatabase, homeDatabase);
      const executorDbLayer = Layer.succeed(BotPersistence.BotDatabase, executorDatabase);

      let handlers: Record<string, WebHandler> = {};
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
              token: localMachineId,
              fetchImpl: peerFetch,
              capabilities: {},
            }),
        }) as unknown as PeerLinks.PeerLinks["Service"];
      const homePeerLinks = makePeerLinks(HOME);
      const executorPeerLinks = makePeerLinks(EXECUTOR);

      const homeContext = yield* Effect.orDie(
        Layer.build(
          Layer.mergeAll(
            base(homeDatabase, HOME, homeDbLayer),
            Layer.succeed(PeerLinks.PeerLinks, homePeerLinks),
          ),
        ),
      );
      const executorContext = yield* Effect.orDie(
        Layer.build(
          Layer.mergeAll(
            base(executorDatabase, EXECUTOR, executorDbLayer),
            Layer.succeed(PeerLinks.PeerLinks, executorPeerLinks),
          ),
        ),
      );
      const homeRepository = yield* Effect.orDie(
        Effect.service(BotRepository.BotRepository).pipe(Effect.provideContext(homeContext)),
      );
      const homeOutcomes = yield* Effect.orDie(
        Effect.service(BotRunOutcomeService.BotRunOutcomeService).pipe(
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
        { disableLogger: true },
      );
      handlers = {
        [`${HOME.toLowerCase()}.test`]: homeWeb.handler as unknown as WebHandler,
        [`${EXECUTOR.toLowerCase()}.test`]: executorWeb.handler as unknown as WebHandler,
      };

      yield* homeRepository.createBot({ botId: BOT, name: "Forwarded tidy-up" });
      yield* executorRepository.createBot({ botId: BOT, name: "Forwarded tidy-up" });
      const tidyChatId = `proactive:tidy-up:${BOT}`;
      yield* homeRepository.createChat({
        botId: BOT,
        kind: "side",
        chatId: tidyChatId,
        title: "Memory upkeep",
        metadata: { proactiveKind: "tidy_up", hidden: true, sessionMode: "reply_only" },
      });
      yield* executorRepository.createChat({
        botId: BOT,
        kind: "side",
        chatId: tidyChatId,
        title: "Memory upkeep",
        metadata: { proactiveKind: "tidy_up", hidden: true, sessionMode: "reply_only" },
      });
      const lookChatId = `proactive:look-around:${BOT}`;
      yield* homeRepository.createChat({
        botId: BOT,
        kind: "side",
        chatId: lookChatId,
        title: "Look around",
        metadata: { proactiveKind: "look_around", hidden: true, sessionMode: "look_around" },
      });
      yield* executorRepository.createChat({
        botId: BOT,
        kind: "side",
        chatId: lookChatId,
        title: "Look around",
        metadata: { proactiveKind: "look_around", hidden: true, sessionMode: "look_around" },
      });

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

      const runTidyUpModelTurn = BotRuntimeLayer.makeBotTidyUpModelTurn({
        currentEnvironmentId: EnvironmentId.make(HOME),
        database: homeDatabase,
        repository: homeRepository,
        botConversation: localConversation,
        threadManagement: executorThread,
        threadControl: localThreadControl,
        coordinatorTurnServices: {
          environmentId: EnvironmentId.make(HOME),
          database: homeDatabase,
          repository: homeRepository,
          conversation: localConversation,
          threadManagement: executorThread,
          peerLinks: homePeerLinks,
          mirror: undefined,
        },
        runOutcomes: homeOutcomes,
      });

      const reply = yield* runTidyUpModelTurn({
        botId: BOT,
        prompt: "Tidy-up: tidy your memory",
        baseVersion: 0,
        clientRequestId: `proactive-tidy:${BOT}:due-1`,
      }).pipe(
        Effect.provideContext(
          Context.add(homeContext, PeerLinks.PeerLinks, homePeerLinks as never) as never,
        ),
      );
      assert.equal(reply, TIDY_REPLY);

      const rows = yield* homeDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{
              readonly command_id: string;
              readonly consumer_kind: string;
              readonly result_state: string;
              readonly final_text: string | null;
              readonly execution_environment_id: string | null;
              readonly consumer_ref_json: string;
              readonly evidence_json: string | null;
            }>`
              SELECT command_id, consumer_kind, result_state, final_text,
                execution_environment_id, consumer_ref_json, evidence_json
              FROM bot_run_outcomes
              WHERE bot_id = ${BOT}
            `,
        ),
      );
      assert.lengthOf(rows, 1, "H recorded its own outcome row for the forwarded tidy-up");
      const row = rows[0];
      assert.isTrue(row?.command_id.startsWith("bot-tidy-up:"));
      assert.equal(row?.consumer_kind, "automation");
      assert.equal(row?.result_state, "success");
      assert.equal(row?.final_text, TIDY_REPLY);
      assert.equal(row?.execution_environment_id, EXECUTOR);
      const tidyRef = JSON.parse(row?.consumer_ref_json ?? "{}") as {
        readonly chatId?: string;
        readonly baseVersion?: number;
        readonly clientRequestId?: string;
      };
      assert.equal(tidyRef.chatId, tidyChatId);
      const evidence = JSON.parse(row?.evidence_json ?? "{}") as {
        readonly deliveryOwed?: boolean;
        readonly lastSettlement?: { readonly completedAt?: string | null };
      };
      assert.equal(
        evidence.deliveryOwed,
        true,
        "the tidy-up reply still owes H's memory apply after the outcome settles",
      );
      assert.equal(
        Date.parse(evidence.lastSettlement?.completedAt ?? ""),
        COMPLETED_AT_MILLIS,
        "the executor's end instant is part of H's settlement evidence",
      );
      assert.equal(tidyRef.baseVersion, 0);
      assert.equal(tidyRef.clientRequestId, `proactive-tidy:${BOT}:due-1`);

      // The recovery deliverer applies the recovered reply against the recorded base version,
      // using the tidy-up's idempotency key, and marks the delivery once.
      const tidyApplies: Array<{
        readonly botId: string;
        readonly opsReplyJson?: string | undefined;
        readonly baseVersion?: number | undefined;
        readonly clientRequestId?: string | undefined;
      }> = [];
      // Every method the deliverer could reach is recorded, so a tidy-up delivery that wandered
      // into the ordinary automation branches would show up instead of passing silently.
      const delivererCalls: string[] = [];
      const tidyAutomations = {
        completeRun: (runId: string) =>
          Effect.sync(() => {
            delivererCalls.push(`completeRun:${runId}`);
          }),
        failDispatchedRun: (runId: string) =>
          Effect.sync(() => {
            delivererCalls.push(`failDispatchedRun:${runId}`);
          }),
        recordLookAroundOutcome: (botId: string) =>
          Effect.sync(() => {
            delivererCalls.push(`recordLookAroundOutcome:${botId}`);
          }),
        runTidyUp: (
          botId: string,
          input: {
            readonly opsReplyJson?: string | undefined;
            readonly baseVersion?: number | undefined;
            readonly clientRequestId?: string | undefined;
          },
        ) =>
          Effect.sync(() => {
            tidyApplies.push({ botId, ...input });
          }).pipe(
            Effect.as({
              run: { runId: "run-recovered-tidy" },
              path: "MEMORY.md",
              revision: 1,
              content: "memory",
              previousContent: "memory",
              diff: "",
              replayed: false,
            } as never),
          ),
      } as unknown as BotAutomationService.BotAutomationService["Service"];
      const deliverers = BotRuntimeLayer.makeBotRunOutcomeDeliverers({
        automations: tidyAutomations,
        database: homeDatabase,
      });
      // Constraint 4 needs an unrelated automation with an in-flight run: a tidy-up delivery must
      // not settle, reschedule or re-notify anyone else's work.
      yield* homeDatabase.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO automations (
                automation_id, bot_id, kind, name, time_zone, enabled, status,
                config_json, created_at, updated_at
              ) VALUES (
                ${"auto-unrelated"}, ${BOT}, 'schedule', 'Daily digest', 'UTC', 1, 'active',
                '{}', ${SEEDED_AT}, ${SEEDED_AT}
              )
            `;
            yield* sql`
              INSERT INTO bot_automation_runs (
                run_id, automation_id, bot_id, trigger, dedupe_key, status, wake_bot,
                model_woken, delivery_status, context_json, epoch, created_at, updated_at
              ) VALUES (
                ${"run-unrelated"}, ${"auto-unrelated"}, ${BOT}, 'schedule',
                ${"unrelated-1"}, 'dispatched', 1, 0, 'pending', '{}', ${EPOCH},
                ${SEEDED_AT}, ${SEEDED_AT}
              )
            `;
          }),
        ),
      );
      const reconciled = yield* homeOutcomes.reconcileOutcomes({
        environmentId: HOME,
        readProjection: () => Effect.succeed(null),
        readOutcomeProjection: () => Effect.succeed(null),
        deliverers,
      });
      assert.equal(reconciled.delivered, 1);
      assert.deepEqual(tidyApplies, [
        {
          botId: BOT,
          opsReplyJson: TIDY_REPLY,
          baseVersion: 0,
          clientRequestId: `proactive-tidy:${BOT}:due-1`,
        },
      ]);
      // Constraint 1: the reply is the tidy-up's ops JSON, and the only surface it reached was the
      // memory apply. Nothing completed an automation run, whose result note is what a chat would
      // show: a JSON ops array can never surface as a message to the owner.
      assert.deepEqual(
        delivererCalls,
        [],
        "a tidy-up delivery never completes, fails or re-notifies an automation run",
      );
      // Constraints 2 and 4: the bot holds exactly the unrelated run seeded above, still in flight
      // and still owing its own delivery. A tidy-up delivery adds no run and wakes nobody else.
      const runsAfterDelivery = yield* homeDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{
              readonly run_id: string;
              readonly status: string;
              readonly delivery_status: string;
              readonly model_woken: number;
            }>`
              SELECT run_id, status, delivery_status, model_woken
              FROM bot_automation_runs
              WHERE bot_id = ${BOT}
              ORDER BY run_id ASC
            `,
        ),
      );
      assert.deepEqual(
        runsAfterDelivery.map((run) => [
          run.run_id,
          run.status,
          run.delivery_status,
          run.model_woken,
        ]),
        [["run-unrelated", "dispatched", "pending", 0]],
        "a tidy-up delivery leaves unrelated automation runs exactly as it found them",
      );
      const deliveredRow = yield* homeOutcomes.getByCommand(row?.command_id ?? "", "automation");
      assert.isNotNull(deliveredRow?.deliveredAt);
      assert.equal(deliveredRow?.resultRevision, 1, "delivery never re-settles the result");
      const again = yield* homeOutcomes.reconcileOutcomes({
        environmentId: HOME,
        readProjection: () => Effect.succeed(null),
        readOutcomeProjection: () => Effect.succeed(null),
        deliverers,
        nowMillis: Date.UTC(2026, 11, 25),
      });
      assert.equal(again.delivered, 0);
      assert.lengthOf(tidyApplies, 1, "the recovered memory apply is delivered exactly once");

      const homeTurnContext = yield* Effect.orDie(
        Effect.service(BotTurnContextService.BotTurnContextService).pipe(
          Effect.provideContext(homeContext),
        ),
      );
      const homeChatBefore = yield* homeRepository.getHomeChat(BOT);
      const botBefore = yield* homeDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly kickoff_status: string | null }>`
              SELECT kickoff_status FROM bots WHERE bot_id = ${BOT} LIMIT 1
            `,
        ),
      );
      const dispatchLookAround = BotRuntimeLayer.makeBotLookAroundDispatcher({
        currentEnvironmentId: EnvironmentId.make(HOME),
        database: homeDatabase,
        repository: homeRepository,
        botConversation: localConversation,
        turnContext: homeTurnContext,
        coordinatorTurnServices: {
          environmentId: EnvironmentId.make(HOME),
          database: homeDatabase,
          repository: homeRepository,
          conversation: localConversation,
          threadManagement: executorThread,
          peerLinks: homePeerLinks,
          mirror: undefined,
        },
        threadManagement: executorThread,
        threadControl: localThreadControl,
        runOutcomes: homeOutcomes,
      });
      const lookReceipt = yield* dispatchLookAround({
        botId: BOT,
        prompt: "Look around prompt",
        runId: "run-forwarded-look",
        focus: null,
      }).pipe(
        Effect.provideContext(
          Context.add(homeContext, PeerLinks.PeerLinks, homePeerLinks as never) as never,
        ),
      );
      assert.isDefined(lookReceipt);
      if (lookReceipt === undefined) return;
      assert.equal(lookReceipt.chatId, lookChatId);
      assert.equal(lookReceipt.environmentId, EXECUTOR);
      const lookRows = yield* homeDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{
              readonly result_state: string;
              readonly consumer_ref_json: string;
            }>`
              SELECT result_state, consumer_ref_json FROM bot_run_outcomes
              WHERE bot_id = ${BOT} AND consumer_kind = 'look_around'
            `,
        ),
      );
      assert.lengthOf(lookRows, 1);
      assert.equal(lookRows[0]?.result_state, "success");
      const lookRef = JSON.parse(lookRows[0]?.consumer_ref_json ?? "{}") as {
        readonly chatId?: string;
      };
      assert.equal(lookRef.chatId, lookChatId);
      const homeChatAfter = yield* homeRepository.getHomeChat(BOT);
      assert.equal(homeChatAfter.chatId, homeChatBefore.chatId);
      assert.notEqual(homeChatAfter.chatId, lookChatId);
      assert.equal(homeChatAfter.metadata.proactiveKind, undefined);
      assert.notEqual(homeChatAfter.metadata.hidden, true);
      const botAfter = yield* homeDatabase.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly kickoff_status: string | null }>`
              SELECT kickoff_status FROM bots WHERE bot_id = ${BOT} LIMIT 1
            `,
        ),
      );
      assert.equal(botAfter[0]?.kickoff_status, botBefore[0]?.kickoff_status);
      const executorLookChats = yield* executorRepository.listChats(BOT);
      const executorLook = executorLookChats.find((chat) => chat.chatId === lookChatId);
      assert.equal(executorLook?.metadata.sessionMode, "look_around");
      assert.equal(executorLook?.metadata.proactiveKind, "look_around");
      assert.equal(executorLook?.metadata.hidden, true);

      yield* Effect.promise(() => homeWeb.dispose());
      yield* Effect.promise(() => executorWeb.dispose());
    }),
  ),
);
