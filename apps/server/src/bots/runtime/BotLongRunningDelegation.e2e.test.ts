import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";

import { botSwitchMoveMode } from "../../../../../packages/client-runtime/src/bots/botState.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotCoordinatorSwitch from "../sync/BotCoordinatorSwitch.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotAnswerService from "./BotAnswerService.ts";
import * as BotRuntimeLayer from "./BotRuntimeLayer.ts";
import * as BotService from "./BotService.ts";

const BOT_ID = "bot-p1-4-long-running";
const MACHINE_HOME = "machine-h";
const MACHINE_A = "machine-a";
const MACHINE_B = "machine-b";
const MACHINE_C = "machine-c";
const MOBILE_CALLER = "mobile-ios-app";
const DESKTOP_CALLER = "desktop-macbook";
const MOBILE_SOURCE_ENV = "mobile-ios-device";
const HOME_THREAD = "thread-home-a";
const WORKER_THREAD = "thread-worker-a";
const NOW_ISO = "2027-01-01T00:00:00.000Z";

const environmentLayer = Layer.succeed(
  ServerEnvironment.ServerEnvironment,
  ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(EnvironmentId.make(MACHINE_HOME)),
    getDescriptor: Effect.succeed({ environmentId: EnvironmentId.make(MACHINE_HOME) } as never),
  }),
);

const silentSchedulerLayer = Layer.succeed(
  Scheduler.Scheduler,
  Scheduler.Scheduler.of({ register: () => Effect.void }),
);

const passingProbe = (
  overrides: Partial<BotCoordinatorSwitch.PreflightProbe> = {},
): BotCoordinatorSwitch.PreflightProbe => ({
  connected: true,
  modelAvailable: true,
  repoMapped: true,
  requiredTools: [],
  availableTools: [],
  authValid: true,
  ...overrides,
});

interface SwitchTransportState {
  readonly transport: BotCoordinatorSwitch.BotSwitchPeerTransport;
  readonly unreachable: Set<string>;
  readonly retainedAddresses: Set<string>;
  readonly probes: Array<BotCoordinatorSwitch.BotSwitchPeerProbeTargetInput>;
  readonly transfers: Array<BotCoordinatorSwitch.BotSwitchPeerTransferSnapshotInput>;
  readonly commits: Array<BotCoordinatorSwitch.BotSwitchPeerCommitSnapshotInput>;
  readonly revocations: Array<BotCoordinatorSwitch.BotSwitchPeerRevokeInput>;
}

const makeSwitchTransport = (root: string): SwitchTransportState => {
  const unreachable = new Set<string>();
  const retainedAddresses = new Set([MACHINE_HOME, MACHINE_A, MACHINE_B, MACHINE_C]);
  const probes: Array<BotCoordinatorSwitch.BotSwitchPeerProbeTargetInput> = [];
  const transfers: Array<BotCoordinatorSwitch.BotSwitchPeerTransferSnapshotInput> = [];
  const commits: Array<BotCoordinatorSwitch.BotSwitchPeerCommitSnapshotInput> = [];
  const revocations: Array<BotCoordinatorSwitch.BotSwitchPeerRevokeInput> = [];
  const materialized = new Map<string, { readonly dir: string; readonly files: number }>();

  const transport: BotCoordinatorSwitch.BotSwitchPeerTransport = {
    supportsMachine: (machineId) => retainedAddresses.has(machineId),
    probeTarget: (input) =>
      Effect.suspend(() => {
        probes.push(input);
        if (unreachable.has(input.targetMachineId)) {
          return Effect.fail(
            new BotCoordinatorSwitch.BotSwitchPeerError({
              machineId: input.targetMachineId,
              operation: "probeTarget",
              reason: `machine ${input.targetMachineId} is unreachable`,
            }),
          );
        }
        return Effect.succeed({
          connected: true,
          modelAvailable: true,
          repoMapped: true,
          requiredTools: [...(input.requiredTools ?? [])],
          availableTools: [...(input.requiredTools ?? [])],
          authValid: true,
          unresolvedHomeConflicts: [],
        });
      }),
    transferSnapshotAndMaterialize: (input) =>
      Effect.sync(() => {
        transfers.push(input);
        const dir = `${root}/materialized/${input.targetMachineId}/${input.botId}`;
        const files = input.manifest.files.length;
        materialized.set(input.switchId, { dir, files });
        return {
          snapshotDigest: input.manifest.manifestDigest,
          materializedDir: dir,
          verifiedFiles: files,
        };
      }),
    commitSnapshotActivation: (input) =>
      Effect.sync(() => {
        commits.push(input);
        const stored = materialized.get(input.switchId);
        return {
          activated: true as const,
          snapshotDigest: input.snapshotDigest,
          materializedDir:
            stored?.dir ?? `${root}/materialized/${input.targetMachineId}/${input.botId}`,
          verifiedFiles: stored?.files ?? 1,
          leaseExpiresAt: 4_102_444_800_000,
          ready: true,
          activeSessionBindings: 1,
        };
      }),
    abortSnapshotActivation: () =>
      Effect.succeed({ aborted: true as const, clearedCoordinator: false }),
    demoteSourceSchedules: () => Effect.succeed({ demoted: false }),
    restoreSourceSchedules: () => Effect.void,
    revokeOldCoordinator: (input) =>
      Effect.suspend(() => {
        revocations.push(input);
        if (unreachable.has(input.machineId)) {
          return Effect.fail(
            new BotCoordinatorSwitch.BotSwitchPeerError({
              machineId: input.machineId,
              operation: "revokeOldCoordinator",
              reason: `machine ${input.machineId} is unreachable`,
            }),
          );
        }
        return Effect.void;
      }),
  };

  return {
    transport,
    unreachable,
    retainedAddresses,
    probes,
    transfers,
    commits,
    revocations,
  };
};

type HarnessServices =
  | BotRuntimeLayer.BotRuntimeServices
  | BotAutomationService.BotAutomationService
  | ServerEnvironment.ServerEnvironment;

interface HarnessEnvironment {
  readonly root: string;
  readonly stateDir: string;
  readonly dbPath: string;
  readonly transportState: SwitchTransportState;
  readonly automationDispatches: Array<string>;
}

const buildHarnessLayer = (environment: HarnessEnvironment) => {
  const runtime = BotRuntimeLayer.layerWithOptions({
    stateDir: environment.stateDir,
    disabled: false,
    peerTransport: environment.transportState.transport,
  }).pipe(Layer.orDie, Layer.provideMerge(environmentLayer));
  const automations = BotAutomationService.layerWithOptions({
    localMachineId: MACHINE_B,
    dispatch: (input) =>
      Effect.sync(() => {
        environment.automationDispatches.push(input.automation.automationId);
      }),
  }).pipe(Layer.provide(silentSchedulerLayer), Layer.provideMerge(runtime));
  return Layer.mergeAll(runtime, automations);
};

const withBotEnvironment = <A, E>(
  use: (environment: HarnessEnvironment) => Effect.Effect<A, E, HarnessServices>,
): Effect.Effect<A, E | PlatformError.PlatformError, never> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-p1-4-e2e-" });
    const stateDir = path.join(root, "state");
    yield* fs.makeDirectory(stateDir, { recursive: true });
    const environment: HarnessEnvironment = {
      root,
      stateDir,
      dbPath: path.join(stateDir, "bots.sqlite"),
      transportState: makeSwitchTransport(root),
      automationDispatches: [],
    };
    const layer = buildHarnessLayer(environment);
    return yield* use(environment).pipe(
      Effect.provide(layer),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

interface OutboxRow {
  readonly action_id: string;
  readonly idempotency_key: string | null;
  readonly target_environment_id: string;
  readonly target_thread_id: string | null;
  readonly command_type: string;
  readonly payload_json: string;
  readonly operation_id: string | null;
  readonly step_key: string | null;
  readonly command_id: string | null;
  readonly item_id: string | null;
  readonly bot_id: string;
  readonly bot_epoch: number;
  readonly status: string;
  readonly authority: string | null;
  readonly run_id: string | null;
  readonly receipt_sequence: number | null;
}

interface ChangeRow {
  readonly seq: number;
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly bot_id: string | null;
  readonly version: number;
  readonly deleted: number;
}

interface RequestRow {
  readonly caller_namespace: string;
  readonly operation: string;
  readonly client_request_id: string;
  readonly status: string;
  readonly result_id: string | null;
  readonly result_json: string | null;
}

interface CountRow {
  readonly count: number;
}

const listOutboxRows = Effect.gen(function* () {
  const database = yield* BotPersistence.BotDatabase;
  return yield* database.transaction(
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) =>
        sql<OutboxRow>`
          SELECT
            action_id, idempotency_key, target_environment_id, target_thread_id,
            command_type, payload_json, operation_id, step_key, command_id, item_id,
            bot_id, bot_epoch, status, authority, run_id, receipt_sequence
          FROM bot_outbox_actions
          WHERE bot_id = ${BOT_ID}
          ORDER BY created_at ASC, action_id ASC
        `,
    ),
  );
});

const waitChanges = (waitId: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    return yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<ChangeRow>`
            SELECT seq, resource_kind, resource_id, bot_id, version, deleted
            FROM bot_changes
            WHERE resource_kind = 'wait' AND resource_id = ${waitId}
            ORDER BY seq ASC
          `,
      ),
    );
  });

it.effect(
  "runs the P1-4 long-running delegation path end to end on real services and SQLite V13",
  () =>
    withBotEnvironment((environment) =>
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const repository = yield* BotRepository.BotRepository;
        const handoff = yield* BotHandoffService.BotHandoffService;
        const answer = yield* BotAnswerService.BotAnswerService;
        const coordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
        const homeSnapshot = yield* BotHomeSnapshot.BotHomeSnapshot;
        const outbox = yield* BotActionOutbox.BotActionOutbox;
        const mcp = yield* BotMcpService.BotMcpService;
        const automations = yield* BotAutomationService.BotAutomationService;
        const control = yield* ThreadControlStore.ThreadControlStore;
        const database = yield* BotPersistence.BotDatabase;
        const { transportState } = environment;
        const transport = transportState.transport;

        const health = yield* database.health;
        assert.isTrue(health.enabled);
        assert.equal(health.schemaVersion, 13, "the real bot SQLite store is migrated to V13");
        assert.equal(health.latestMigrationVersion, 13);

        // Step 1: mobile handoff to always-on Home survives with no desktop session active.
        const created = yield* bots.createBotBlank({
          botId: BOT_ID,
          name: "Long Running Delegation Bot",
          callerNamespace: MOBILE_CALLER,
          clientRequestId: "mobile-ios-create-1",
        });
        const bot = created.bot;
        const homeChat = created.homeChat;
        assert.equal(bot.status, "active");
        assert.equal(homeChat.kind, "home");
        assert.equal(homeChat.status, "open");

        const registered = yield* coordinator.registerCoordinator(BOT_ID, MACHINE_HOME, {
          initialEpoch: 1,
        });
        assert.equal(registered.activeMachineId, MACHINE_HOME);
        assert.equal(registered.activeEpoch, 1);

        const mobileCreateRequest = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<RequestRow>`
                SELECT caller_namespace, operation, client_request_id, status, result_id, result_json
                FROM bot_requests
                WHERE caller_namespace = ${MOBILE_CALLER}
                  AND operation = 'bots.create'
                  AND client_request_id = 'mobile-ios-create-1'
                LIMIT 1
              `,
          ),
        );
        assert.lengthOf(mobileCreateRequest, 1);
        assert.equal(mobileCreateRequest[0]?.status, "completed");
        assert.equal(mobileCreateRequest[0]?.result_id, BOT_ID);

        const notifications: Array<BotHandoffService.HandoffNotification> = [];
        const handoffResult = yield* handoff.handOffThread({
          sourceEnvironmentId: EnvironmentId.make(MOBILE_SOURCE_ENV),
          sourceThreadId: ThreadId.make("thread-mobile-handoff-1"),
          messagePosition: 4,
          target: { kind: "existing", botId: BOT_ID },
          targetChatId: homeChat.chatId,
          goal: "Ship the release while I am away",
          clientRequestId: "mobile-ios-handoff-1",
          notifyBot: (notification) => {
            notifications.push(notification);
            return Effect.succeed("mobile-session-1");
          },
        });
        assert.isFalse(handoffResult.replayed);
        assert.equal(handoffResult.botId, BOT_ID);
        assert.equal(handoffResult.chatId, homeChat.chatId);
        assert.equal(handoffResult.deliveryStatus, "delivered");
        assert.equal(handoffResult.sessionId, "mobile-session-1");
        assert.lengthOf(notifications, 1);
        assert.equal(notifications[0]?.chatId, homeChat.chatId);
        const itemId = handoffResult.itemId;
        assert.isNotNull(itemId);
        if (itemId === null) return;

        const handoffItem = yield* repository.getItem(itemId);
        assert.equal(handoffItem.botId, BOT_ID);
        assert.equal(handoffItem.chatId, homeChat.chatId);
        assert.equal(handoffItem.title, "Ship the release while I am away");
        assert.equal(handoffItem.status, "planned");

        // No desktop client ever connected or wrote anything; Home's own work and outbox stay put.
        const desktopRequests = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<CountRow>`
                SELECT COUNT(*) AS count FROM bot_requests
                WHERE caller_namespace LIKE 'desktop-%'
              `,
          ),
        );
        assert.equal(Number(desktopRequests[0]?.count ?? 0), 0);
        const desktopBindings = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<CountRow>`
                SELECT COUNT(*) AS count FROM chat_bindings
                WHERE environment_id LIKE 'desktop-%'
              `,
          ),
        );
        assert.equal(Number(desktopBindings[0]?.count ?? 0), 0);
        const firstGreeting = yield* outbox.get(BotService.firstGreetingActionId(BOT_ID));
        assert.isTrue(Option.isSome(firstGreeting));
        if (Option.isSome(firstGreeting)) {
          assert.equal(firstGreeting.value.status, "pending");
          assert.equal(firstGreeting.value.targetEnvironmentId, MACHINE_HOME);
        }
        const mobileControl = yield* control.getState(
          EnvironmentId.make(MOBILE_SOURCE_ENV),
          ThreadId.make("thread-mobile-handoff-1"),
        );
        assert.equal(mobileControl.state, "bot_managed");
        assert.equal(mobileControl.botId, BOT_ID);

        // The Bot Home snapshot already holds durable content on always-on Home.
        yield* homeSnapshot.syncFile(BOT_ID, "SOUL.md", "# Soul\nKeep the long-running work.\n");
        yield* homeSnapshot.syncFile(BOT_ID, "MEMORY.md", "# Memory\n- release handed off\n");

        // Move execution to machine A while Home stays the authority and keeps its durable data.
        const moveToA = yield* coordinator.moveBot({
          botId: BOT_ID,
          targetMachineId: MACHINE_A,
          switchId: "switch-online-h-to-a",
          expectedEpoch: 1,
          clientRequestId: "move-online-h-to-a",
          peerTransport: transport,
          homeSnapshot,
        });
        assert.isFalse(moveToA.replayed);
        assert.equal(moveToA.fromMachineId, MACHINE_HOME);
        assert.equal(moveToA.toMachineId, MACHINE_A);
        assert.equal(moveToA.newEpoch, 2);
        assert.equal(moveToA.state.activeMachineId, MACHINE_A);
        assert.equal(moveToA.state.activeEpoch, 2);
        assert.equal(moveToA.state.status, "active");
        assert.lengthOf(transportState.transfers, 1);
        assert.equal((yield* repository.getItem(itemId)).status, "planned");

        const homeBinding = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status,
                operation_id, is_current, failure_json, created_at, updated_at
              ) VALUES (
                ${homeChat.chatId}, 1, ${BOT_ID}, ${MACHINE_A}, ${HOME_THREAD}, 'ready',
                NULL, 1, NULL, ${NOW_ISO}, ${NOW_ISO}
              )
            `,
          ),
        );
        void homeBinding;

        // Step 2: a Worker bound to execution machine A reports needs_input and completion to Home.
        const dispatched = yield* handoff.dispatchWorkerForItem({
          botId: BOT_ID,
          itemId,
          chatId: homeChat.chatId,
          workerEnvironmentId: EnvironmentId.make(MACHINE_A),
          workerThreadId: ThreadId.make(WORKER_THREAD),
          commandId: "command-worker-a-1",
          payload: { prompt: "Execute the release checklist" },
          botEpoch: 2,
          idempotencyKey: "dispatch-worker-a-1",
        });
        assert.isFalse(dispatched.replayed);
        assert.equal(dispatched.dispatchStatus, "planned");
        assert.equal(dispatched.workerEnvironmentId, MACHINE_A);
        assert.equal(dispatched.targetEnvironmentId, MACHINE_A);
        assert.equal(dispatched.botEpoch, 2);

        const workerControl = yield* control.getState(
          EnvironmentId.make(MACHINE_A),
          ThreadId.make(WORKER_THREAD),
        );
        assert.equal(workerControl.state, "bot_managed");
        assert.equal(workerControl.botId, BOT_ID);
        assert.equal(workerControl.bindingId, dispatched.bindingId);

        const workerLinks = yield* repository.listItemLinks(itemId);
        assert.isTrue(
          workerLinks.some(
            (link) =>
              link.kind === BotHandoffService.BOT_HANDOFF_WORKER_LINK_KIND &&
              link.ref === `${MACHINE_A}:${WORKER_THREAD}`,
          ),
        );

        const needsInputReport = yield* handoff.routeWorkerReport({
          botId: BOT_ID,
          workerId: dispatched.workerId,
          kind: "needs_input",
          clientRequestId: "mobile-ios-worker-needs-input-1",
          body: "Need approval to publish the release",
        });
        assert.isTrue(needsInputReport.ok);
        if (!needsInputReport.ok) return;
        assert.isFalse(needsInputReport.retainedOnly);
        assert.equal(needsInputReport.chatId, homeChat.chatId);

        const completedReport = yield* handoff.routeWorkerReport({
          botId: BOT_ID,
          workerId: dispatched.workerId,
          kind: "completed",
          clientRequestId: "mobile-ios-worker-completed-1",
          body: "Release checklist complete",
        });
        assert.isTrue(completedReport.ok);
        if (!completedReport.ok) return;
        assert.isFalse(completedReport.retainedOnly);
        assert.equal(completedReport.chatId, homeChat.chatId);

        const workerComments = yield* repository.listItemComments(itemId);
        assert.lengthOf(workerComments, 2);
        assert.isTrue(
          workerComments.every(
            (comment) =>
              comment.authorKind === "worker" && comment.authorId === dispatched.workerId,
          ),
        );
        assert.deepStrictEqual(
          workerComments.map((comment) => comment.body).toSorted(),
          ["Need approval to publish the release", "Release checklist complete"].toSorted(),
        );
        const workerWakeRows = (yield* listOutboxRows).filter(
          (row) => row.command_type === BotHandoffService.BOT_WORKER_REPORT_WAKE_COMMAND_TYPE,
        );
        assert.lengthOf(workerWakeRows, 2);
        for (const row of workerWakeRows) {
          assert.equal(row.authority, "home");
          assert.equal(row.target_environment_id, MACHINE_A);
          assert.equal(row.bot_epoch, 2);
          assert.equal(row.item_id, itemId);
          assert.equal(row.status, "pending");
        }

        // Step 3: an unanswered decision wait; desktop and mobile answer it at the same time.
        const needsYouItem = yield* bots.updateItem({ itemId, status: "needs_you" });
        assert.equal(needsYouItem.status, "needs_you");
        const wait = yield* bots.upsertWait({
          waitId: "wait-rollout-approval",
          botId: BOT_ID,
          chatId: homeChat.chatId,
          itemId,
          kind: "decision",
          reason: "Approve the production rollout?",
        });
        assert.equal(wait.status, "active");

        // This is A's live session binding at epoch 2; it must be fenced after takeover.
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMcpService.issueBotSessionBindingWithSql(sql, {
              botId: BOT_ID,
              environmentId: MACHINE_A,
              threadId: HOME_THREAD,
              providerInstanceId: "codex",
              providerSessionId: "provider-session-stale-a",
              bindingId: `chat:${homeChat.chatId}:g1`,
              botEpoch: 2,
              roleKind: "conversation",
              controlVersion: 0,
            }),
          ),
        );

        const answers = yield* Effect.all(
          [
            answer.answerPending({
              callerNamespace: DESKTOP_CALLER,
              botId: BOT_ID,
              waitId: wait.waitId,
              clientRequestId: "answer-desktop-1",
              decision: { kind: "approve" },
            }),
            answer.answerPending({
              callerNamespace: MOBILE_CALLER,
              botId: BOT_ID,
              waitId: wait.waitId,
              clientRequestId: "answer-mobile-1",
              decision: { kind: "approve" },
            }),
          ],
          { concurrency: "unbounded" },
        );
        const applied = answers.filter((result) => result.applied);
        const duplicates = answers.filter((result) => !result.applied);
        assert.lengthOf(applied, 1, "exactly one concurrent answer resolves the wait");
        assert.lengthOf(duplicates, 1, "the other client sees the idempotent duplicate outcome");
        const winner = applied[0];
        const loser = duplicates[0];
        assert.isDefined(winner);
        assert.isDefined(loser);
        if (winner === undefined || loser === undefined) return;

        assert.equal(winner.outcome, "applied");
        assert.isFalse(winner.replayed);
        assert.isTrue(winner.applied);
        assert.isFalse(winner.alreadyResolved);
        assert.equal(winner.wait.status, "resolved");
        assert.equal(winner.wait.resolution, "approve");
        assert.equal(winner.wait.version, 2);
        assert.equal(winner.item?.status, "working");
        assert.equal(winner.deliveryActionId, BotAnswerService.botAnswerActionId(wait.waitId));
        assert.equal(winner.deliveryCommandId, BotAnswerService.botAnswerCommandId(wait.waitId));

        assert.equal(loser.outcome, "already_resolved");
        assert.isFalse(loser.replayed);
        assert.isFalse(loser.applied);
        assert.isTrue(loser.alreadyResolved);
        assert.isNull(loser.deliveryActionId);
        assert.isNull(loser.deliveryCommandId);
        assert.equal(loser.resolvedBy?.callerNamespace, winner.resolvedBy?.callerNamespace);

        const answerOutboxRows = (yield* listOutboxRows).filter(
          (row) => row.operation_id === `answer:${wait.waitId}`,
        );
        assert.lengthOf(answerOutboxRows, 1, "the answer race enqueues one original delivery");
        const answerAction = answerOutboxRows[0];
        assert.isDefined(answerAction);
        if (answerAction === undefined) return;
        assert.equal(answerAction.action_id, BotAnswerService.botAnswerActionId(wait.waitId));
        assert.equal(answerAction.step_key, "deliver");
        assert.equal(answerAction.command_type, "chat.turn");
        assert.equal(answerAction.command_id, BotAnswerService.botAnswerCommandId(wait.waitId));
        assert.equal(answerAction.target_environment_id, MACHINE_A);
        assert.equal(answerAction.target_thread_id, HOME_THREAD);
        assert.equal(answerAction.item_id, itemId);
        assert.equal(answerAction.bot_epoch, 2);
        assert.equal(answerAction.authority, "home");
        assert.equal(answerAction.status, "pending");

        const waitDismissals = yield* waitChanges(wait.waitId);
        assert.lengthOf(waitDismissals, 1, "bot_changes emits one wait dismissal for the card");
        assert.equal(waitDismissals[0]?.resource_id, wait.waitId);
        assert.equal(Number(waitDismissals[0]?.version), 2);
        assert.equal(Number(waitDismissals[0]?.deleted), 0);
        const storedWait = yield* repository.getWait(wait.waitId);
        assert.equal(storedWait.status, "resolved");
        assert.equal(storedWait.metadata.version, 2);
        const storedItem = yield* repository.getItem(itemId);
        assert.equal(storedItem.status, "working");

        const answerRequests = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<RequestRow>`
                SELECT caller_namespace, operation, client_request_id, status, result_id, result_json
                FROM bot_requests
                WHERE operation = ${BotAnswerService.BOT_ANSWER_OPERATION}
                  AND client_request_id IN ('answer-desktop-1', 'answer-mobile-1')
                ORDER BY caller_namespace ASC
              `,
          ),
        );
        assert.deepStrictEqual(
          answerRequests.map((request) => request.caller_namespace).toSorted(),
          [DESKTOP_CALLER, MOBILE_CALLER].toSorted(),
        );
        assert.isTrue(answerRequests.every((request) => request.status === "completed"));

        // Step 4: machine A has a retained address but is offline; preflight tells the truth.
        const inflight = yield* coordinator.recordInflightAction(
          BOT_ID,
          "inflight-old-a",
          MACHINE_A,
          2,
          "send weekly status to owner",
        );
        assert.equal(inflight.outcome, "unknown");

        yield* outbox.enqueueWithBusinessEffect(
          {
            actionId: "action-old-unknown",
            idempotencyKey: "action-old-unknown",
            targetEnvironmentId: MACHINE_A,
            targetThreadId: "thread-old-a",
            commandType: "chat.turn",
            payload: { text: "old in-flight reply" },
            operationId: "old-command-op",
            stepKey: "deliver",
            commandId: "command-old-original",
            itemId,
            botId: BOT_ID,
            botEpoch: 2,
            authority: "coordinator",
          },
          Effect.void,
        );
        const claimedOld = yield* outbox.claimPending("action-old-unknown", 2);
        assert.lengthOf(claimedOld, 1);
        const oldLeaseId = claimedOld[0]?.leaseId;
        assert.isDefined(oldLeaseId);
        if (oldLeaseId === null || oldLeaseId === undefined) return;
        const oldUnknown = yield* outbox.markDispatchedUnknown("action-old-unknown", {
          leaseId: oldLeaseId,
          commandId: "command-old-original",
          targetThreadId: "thread-old-a",
        });
        assert.equal(oldUnknown.status, "dispatched_unknown");
        assert.equal(oldUnknown.commandId, "command-old-original");

        yield* outbox.enqueueWithBusinessEffect(
          {
            actionId: "action-old-pending",
            idempotencyKey: "action-old-pending",
            targetEnvironmentId: MACHINE_A,
            targetThreadId: "thread-old-a",
            commandType: "chat.turn",
            payload: { text: "stale pending outbound" },
            commandId: "command-old-pending",
            itemId,
            botId: BOT_ID,
            botEpoch: 2,
            authority: "coordinator",
          },
          Effect.void,
        );

        const stateBeforePreflight = Option.getOrThrow(
          yield* coordinator.getCoordinatorState(BOT_ID),
        );
        assert.equal(stateBeforePreflight.activeMachineId, MACHINE_A);
        assert.equal(stateBeforePreflight.activeEpoch, 2);

        const preflight = yield* coordinator.preflight(
          BOT_ID,
          MACHINE_B,
          passingProbe({
            sourceReachability: "unreachable",
            homeReachable: true,
          }),
        );
        assert.isTrue(preflight.ok);
        assert.equal(preflight.sourceReachability, "unreachable");
        assert.isTrue(preflight.homeReachable);
        assert.equal(preflight.lastConfirmedAt, stateBeforePreflight.updatedAt);
        const unresolvedInflight = preflight.unresolvedActions.find(
          (action) => action.actionId === "inflight-old-a",
        );
        assert.isDefined(unresolvedInflight);
        assert.equal(unresolvedInflight?.source, "inflight");
        assert.equal(unresolvedInflight?.status, "unknown");
        const unresolvedOutbox = preflight.unresolvedActions.find(
          (action) => action.actionId === "action-old-unknown",
        );
        assert.isDefined(unresolvedOutbox);
        assert.equal(unresolvedOutbox?.source, "outbox");
        assert.equal(unresolvedOutbox?.status, "dispatched_unknown");
        assert.equal(unresolvedOutbox?.commandId, "command-old-original");
        assert.isEmpty(
          preflight.unresolvedActions.filter((action) => action.actionId === "action-old-pending"),
        );
        assert.deepStrictEqual(
          preflight.sourceBoundWorkers.map((worker) => [
            worker.workerId,
            worker.workerEnvironmentId,
            worker.workerThreadId,
            worker.itemId,
          ]),
          [[dispatched.workerId, MACHINE_A, WORKER_THREAD, itemId]],
        );
        assert.equal(botSwitchMoveMode(preflight), "offline_takeover");
        assert.isTrue(transportState.unreachable.size === 0);
        assert.isTrue(transportState.retainedAddresses.has(MACHINE_A));
        transportState.unreachable.add(MACHINE_A);
        assert.isTrue(transportState.transport.supportsMachine?.(MACHINE_A) === true);
        assert.equal(botSwitchMoveMode(preflight), "offline_takeover");

        const offlineMoveInput = {
          botId: BOT_ID,
          targetMachineId: MACHINE_B,
          switchId: "switch-offline-a-to-b",
          expectedEpoch: 2,
          sourceOffline: true,
          clientRequestId: "move-offline-a-to-b",
          callerNamespace: MOBILE_CALLER,
          peerTransport: transport,
          homeSnapshot,
        } as const;
        const movedToB = yield* coordinator.moveBot(offlineMoveInput);
        assert.isFalse(movedToB.replayed);
        assert.equal(movedToB.switchId, "switch-offline-a-to-b");
        assert.equal(movedToB.fromMachineId, MACHINE_A);
        assert.equal(movedToB.toMachineId, MACHINE_B);
        assert.equal(movedToB.expectedEpoch, 2);
        assert.equal(movedToB.newEpoch, 3);
        assert.isFalse(movedToB.revokedSource, "offline source A could not be revoked");
        assert.isAbove(movedToB.verifiedFiles, 0);
        assert.match(movedToB.snapshotDigest, /^[0-9a-f]{64}$/);
        assert.equal(movedToB.state.activeMachineId, MACHINE_B);
        assert.equal(movedToB.state.activeEpoch, 3);
        assert.equal(movedToB.state.status, "active");
        assert.isNull(movedToB.state.pendingSwitchId);
        assert.equal((yield* repository.getBot(BOT_ID)).activeEpoch, 3);

        const switchRecord = Option.getOrThrow(
          yield* coordinator.getSwitch("switch-offline-a-to-b"),
        );
        assert.equal(switchRecord.status, "ready");
        assert.isTrue(switchRecord.sourceOffline);
        assert.equal(switchRecord.fromMachineId, MACHINE_A);
        assert.equal(switchRecord.toMachineId, MACHINE_B);
        assert.equal(switchRecord.expectedEpoch, 2);
        assert.equal(switchRecord.newEpoch, 3);
        assert.deepStrictEqual(
          switchRecord.inFlightActions.map((action) => [
            action.actionId,
            action.machineId,
            action.epoch,
            action.outcome,
          ]),
          [["inflight-old-a", MACHINE_A, 2, "unknown"]],
        );
        const switchCounts = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<CountRow>`
                SELECT COUNT(*) AS count FROM bot_switch_log
                WHERE switch_id = 'switch-offline-a-to-b'
              `,
          ),
        );
        assert.equal(Number(switchCounts[0]?.count ?? 0), 1);
        assert.lengthOf(transportState.transfers, 2);
        assert.lengthOf(transportState.commits, 2);
        assert.isTrue(
          transportState.revocations.some((revocation) => revocation.machineId === MACHINE_A),
        );

        const replay = yield* coordinator.moveBot(offlineMoveInput);
        assert.isTrue(replay.replayed);
        assert.equal(replay.switchId, "switch-offline-a-to-b");
        assert.equal(replay.newEpoch, 3);
        assert.equal(replay.state.activeMachineId, MACHINE_B);
        assert.equal(replay.state.activeEpoch, 3);
        assert.lengthOf(
          transportState.transfers,
          2,
          "a stable switchId replay never transfers twice",
        );
        assert.lengthOf(transportState.commits, 2);
        const switchCountsAfterReplay = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<CountRow>`
                SELECT COUNT(*) AS count FROM bot_switch_log
                WHERE switch_id = 'switch-offline-a-to-b'
              `,
          ),
        );
        assert.equal(Number(switchCountsAfterReplay[0]?.count ?? 0), 1);
        assert.equal((yield* repository.getBot(BOT_ID)).activeEpoch, 3);

        const workersAfterMove = yield* handoff.listWorkers({ botId: BOT_ID });
        assert.lengthOf(workersAfterMove, 1);
        const retainedWorker = workersAfterMove[0];
        assert.isDefined(retainedWorker);
        if (retainedWorker === undefined) return;
        assert.equal(retainedWorker.workerId, dispatched.workerId);
        assert.equal(retainedWorker.workerEnvironmentId, MACHINE_A);
        assert.equal(retainedWorker.targetEnvironmentId, MACHINE_A);
        assert.equal(retainedWorker.itemId, itemId);
        assert.equal(retainedWorker.control.state, "bot_managed");
        assert.equal(retainedWorker.control.bindingId, dispatched.bindingId);
        assert.isTrue(
          (yield* repository.listItemLinks(itemId)).some(
            (link) =>
              link.kind === BotHandoffService.BOT_HANDOFF_WORKER_LINK_KIND &&
              link.ref === `${MACHINE_A}:${WORKER_THREAD}`,
          ),
        );
        assert.lengthOf(yield* repository.listItemComments(itemId), 3);

        // Step 5: late machine A is fenced on every autonomous path with its old epoch.
        const staleAuthorize = yield* Effect.flip(
          coordinator.assertCoordinatorAuthorized(BOT_ID, MACHINE_A, 2),
        );
        assert.equal(staleAuthorize._tag, "BotEpochStaleError");
        if (staleAuthorize._tag === "BotEpochStaleError") {
          assert.equal(staleAuthorize.activeEpoch, 3);
          assert.equal(staleAuthorize.activeMachineId, MACHINE_B);
          assert.equal(staleAuthorize.operation, "authorize");
        }

        const staleInflight = yield* Effect.flip(
          coordinator.recordInflightAction(BOT_ID, "inflight-late-a", MACHINE_A, 2, "late send"),
        );
        assert.equal(staleInflight._tag, "BotEpochStaleError");
        const staleDispatch = yield* Effect.flip(
          coordinator.dispatchAction(BOT_ID, "dispatch-late-a", MACHINE_A, 2, { kind: "late" }),
        );
        assert.equal(staleDispatch._tag, "BotEpochStaleError");
        assert.isTrue(Option.isNone(yield* coordinator.getDispatch("dispatch-late-a")));

        // The stale A conversation session cannot dispatch a new Worker against Home.
        const staleScope = {
          environmentId: EnvironmentId.make(MACHINE_A),
          requestNamespace: "stale-machine-a",
          thread: {
            threadId: ThreadId.make(HOME_THREAD),
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerSessionId: "provider-session-stale-a",
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        } satisfies McpInvocationContext.McpInvocationScope;
        const outboxBeforeStaleDispatch = yield* listOutboxRows;
        const staleWorkerDispatch = yield* Effect.flip(
          mcp.dispatchWorker(staleScope, {
            clientRequestId: "stale-a-worker-dispatch",
            itemId,
            chatId: homeChat.chatId,
            payload: { prompt: "stale worker dispatch" },
          }),
        );
        assert.equal(staleWorkerDispatch.code, "capability_denied");
        assert.include(staleWorkerDispatch.message, "no longer the active coordinator");
        assert.lengthOf(yield* handoff.listWorkers({ botId: BOT_ID }), 1);
        assert.deepStrictEqual(
          (yield* listOutboxRows).map((row) => row.action_id),
          outboxBeforeStaleDispatch.map((row) => row.action_id),
        );

        // A stale epoch outbound row cannot be claimed at the new epoch.
        const staleClaim = yield* Effect.flip(outbox.claimPending("action-old-pending", 3));
        assert.equal(staleClaim._tag, "BotOutboxEpochRejectedError");
        if (staleClaim._tag === "BotOutboxEpochRejectedError") {
          assert.equal(staleClaim.actionEpoch, 2);
          assert.equal(staleClaim.activeEpoch, 3);
        }
        const pendingOld = yield* outbox.get("action-old-pending");
        assert.isTrue(Option.isSome(pendingOld));
        if (Option.isSome(pendingOld)) assert.equal(pendingOld.value.status, "pending");

        // A stale local turn attempt cannot reach the thread manager.
        const threadSends: Array<unknown> = [];
        const threadManagementStub = {
          getThreadShell: () => Effect.succeed(null),
          sendToThread: (input: unknown) =>
            Effect.sync(() => {
              threadSends.push(input);
              return {} as never;
            }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];
        const staleOutbound = yield* Effect.flip(
          BotRuntimeLayer.sendBotThreadTurn(
            {
              database,
              threadManagement: threadManagementStub,
              threadControl: control,
            },
            {
              environmentId: EnvironmentId.make(MACHINE_A),
              botId: BOT_ID,
              threadId: "thread-old-a",
              text: "stale outbound turn",
              commandId: "command-stale-outbound",
              messageId: "message-stale-outbound",
            },
          ),
        );
        assert.equal(staleOutbound.code, "coordinator_not_active");
        assert.lengthOf(threadSends, 0);

        // A stale schedule tick creates no run and old-epoch runNow is refused.
        const due = DateTime.toEpochMillis(DateTime.makeUnsafe("2027-01-01T09:00:00.000Z"));
        const dtstart = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-31T00:00:00.000Z"));
        yield* automations.saveAutomation({
          automationId: "auto-long-running-daily",
          botId: BOT_ID,
          chatId: homeChat.chatId,
          name: "Daily status",
          schedule: "0 9 * * *",
          timeZone: "UTC",
          config: { dtstart, prompt: "Summarize progress" },
        });
        const staleEpochTick = yield* automations.tick(due, { expectedEpoch: 2 });
        assert.lengthOf(staleEpochTick, 0);
        assert.lengthOf(environment.automationDispatches, 0);
        const staleRunNow = yield* Effect.flip(
          automations.runNow("auto-long-running-daily", { nowMillis: due, expectedEpoch: 2 }),
        );
        assert.equal(staleRunNow._tag, "BotAutomationOwnershipError");
        if (staleRunNow._tag === "BotAutomationOwnershipError") {
          assert.equal(staleRunNow.expectedEpoch, 2);
          assert.equal(staleRunNow.activeEpoch, 3);
        }
        assert.lengthOf(yield* automations.listRuns("auto-long-running-daily"), 0);

        const staleDispatches: Array<string> = [];
        const staleAutomationLayer = BotAutomationService.layerWithOptions({
          localMachineId: MACHINE_A,
          confirmHomeAuthority: () =>
            Effect.succeed({
              confirmed: false as const,
              reason: "Home moved the bot to machine-b at epoch 3",
              code: "coordinator_not_active",
            }),
          dispatch: (input) =>
            Effect.sync(() => {
              staleDispatches.push(input.automation.automationId);
            }),
        }).pipe(
          Layer.provide(silentSchedulerLayer),
          Layer.provideMerge(
            Layer.merge(
              Layer.succeed(BotRepository.BotRepository, repository),
              Layer.succeed(BotPersistence.BotDatabase, database),
            ),
          ),
        );
        const staleAResult = yield* Effect.gen(function* () {
          const staleAutomations = yield* BotAutomationService.BotAutomationService;
          const ticked = yield* staleAutomations.tick(due + 1_000);
          const refusedRunNow = yield* Effect.flip(
            staleAutomations.runNow("auto-long-running-daily", {
              nowMillis: due,
              expectedEpoch: 2,
            }),
          );
          return { ticked, refusedRunNow };
        }).pipe(Effect.provide(staleAutomationLayer));
        assert.lengthOf(staleAResult.ticked, 0);
        assert.equal(staleAResult.refusedRunNow._tag, "BotAutomationOwnershipError");
        assert.lengthOf(staleDispatches, 0);
        assert.lengthOf(yield* automations.listRuns("auto-long-running-daily"), 0);

        const currentTick = yield* automations.tick(due);
        assert.lengthOf(currentTick, 1);
        assert.equal(currentTick[0]?.status, "dispatched");
        assert.equal(currentTick[0]?.trigger, "scheduled");
        assert.equal(currentTick[0]?.epoch, 3);
        assert.deepStrictEqual(environment.automationDispatches, ["auto-long-running-daily"]);
        yield* automations.tick(due + 1_000);
        assert.lengthOf(yield* automations.listRuns("auto-long-running-daily"), 1);
        assert.lengthOf(environment.automationDispatches, 1);

        const staleAfterCurrentTick = yield* Effect.gen(function* () {
          const staleAutomations = yield* BotAutomationService.BotAutomationService;
          return yield* staleAutomations.tick(due + 2_000);
        }).pipe(Effect.provide(staleAutomationLayer));
        assert.lengthOf(staleAfterCurrentTick, 0);
        assert.lengthOf(staleDispatches, 0);
        assert.lengthOf(yield* automations.listRuns("auto-long-running-daily"), 1);

        // The old in-flight command reconciles by its original command id, with no replay.
        const lookupCalls: Array<{
          readonly actionId: string;
          readonly commandId: string | null;
        }> = [];
        const reconciled = yield* outbox.reconcileWithTargetReceipt(
          "action-old-unknown",
          MACHINE_A,
          (action) =>
            Effect.sync(() => {
              lookupCalls.push({ actionId: action.actionId, commandId: action.commandId });
              return {
                state: "found" as const,
                receipt: {
                  commandId: "command-old-original",
                  commandType: action.commandType,
                  targetThreadId: "thread-old-a",
                  receiptSequence: 7,
                  status: "accepted" as const,
                  acceptedAt: NOW_ISO,
                  runId: "run-old-1",
                  environmentId: MACHINE_A,
                },
              };
            }),
        );
        assert.deepStrictEqual(lookupCalls, [
          { actionId: "action-old-unknown", commandId: "command-old-original" },
        ]);
        assert.equal(reconciled.status, "accepted");
        assert.equal(reconciled.commandId, "command-old-original");
        assert.equal(reconciled.runId, "run-old-1");
        assert.equal(reconciled.receiptSequence, 7);
        assert.deepStrictEqual(
          (yield* listOutboxRows).map((row) => [row.action_id, row.status, row.command_id]),
          outboxBeforeStaleDispatch
            .map((row) =>
              row.action_id === "action-old-unknown"
                ? [row.action_id, "accepted", "command-old-original"]
                : [row.action_id, row.status, row.command_id],
            )
            .toSorted((left, right) => String(left[0]).localeCompare(String(right[0]))),
        );
        assert.lengthOf(yield* automations.listRuns("auto-long-running-daily"), 1);

        // Step 6: with Home H unreachable, a non-Home takeover is refused with home_unreachable
        // for both offline-source and online-source moves, without mutating coordinator state.
        yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE bot_coordinator_state
              SET home_machine_id = ${MACHINE_HOME}
              WHERE bot_id = ${BOT_ID}
            `,
          ),
        );
        const homeOfflinePreflight = yield* Effect.flip(
          coordinator.preflight(
            BOT_ID,
            MACHINE_C,
            passingProbe({ sourceReachability: "unreachable", homeReachable: false }),
          ),
        );
        assert.equal(homeOfflinePreflight._tag, "BotPreflightFailedError");
        if (homeOfflinePreflight._tag === "BotPreflightFailedError") {
          assert.include(homeOfflinePreflight.failures, "home_unreachable");
        }
        assert.equal(
          botSwitchMoveMode({
            ok: false,
            sourceReachability: "unreachable",
            homeReachable: false,
          }),
          "home_offline",
        );
        assert.equal(
          botSwitchMoveMode({
            ok: false,
            sourceReachability: "unreachable",
            homeReachable: true,
          }),
          "online",
        );

        const stateBeforeOfflineHomeAttempt = Option.getOrThrow(
          yield* coordinator.getCoordinatorState(BOT_ID),
        );
        assert.equal(stateBeforeOfflineHomeAttempt.activeMachineId, MACHINE_B);
        assert.equal(stateBeforeOfflineHomeAttempt.activeEpoch, 3);
        const switchRowsBefore = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<CountRow>`SELECT COUNT(*) AS count FROM bot_switch_log`,
          ),
        );
        const nonHomeCoordinatorLayer = BotCoordinatorSwitch.layerWithOptions({
          localMachineId: MACHINE_B,
          peerTransport: transport,
        }).pipe(
          Layer.provide(NodeSqliteClient.layer({ filename: environment.dbPath })),
          Layer.provide(NodeServices.layer),
        );
        for (const sourceOffline of [true, false]) {
          const switchId = `switch-home-offline-refused-${
            sourceOffline ? "source-offline" : "source-online"
          }`;
          const refusedMove = yield* Effect.flip(
            Effect.gen(function* () {
              const nonHomeCoordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
              return yield* nonHomeCoordinator.moveBot({
                botId: BOT_ID,
                targetMachineId: MACHINE_C,
                switchId,
                expectedEpoch: 3,
                sourceOffline,
                peerTransport: transport,
                homeSnapshot,
              });
            }).pipe(Effect.provide(nonHomeCoordinatorLayer)),
          );
          assert.equal(refusedMove._tag, "BotPreflightFailedError");
          if (refusedMove._tag === "BotPreflightFailedError") {
            assert.include(refusedMove.failures, "home_unreachable");
          }
          const stateAfterRefusal = Option.getOrThrow(
            yield* coordinator.getCoordinatorState(BOT_ID),
          );
          assert.equal(stateAfterRefusal.activeMachineId, MACHINE_B);
          assert.equal(stateAfterRefusal.activeEpoch, 3);
          assert.equal(stateAfterRefusal.status, "active");
          assert.isNull(stateAfterRefusal.pendingSwitchId);
          assert.equal((yield* repository.getBot(BOT_ID)).activeEpoch, 3);
          assert.isTrue(Option.isNone(yield* coordinator.getSwitch(switchId)));
        }

        const stateAfterOfflineHomeAttempt = Option.getOrThrow(
          yield* coordinator.getCoordinatorState(BOT_ID),
        );
        assert.equal(stateAfterOfflineHomeAttempt.activeMachineId, MACHINE_B);
        assert.equal(stateAfterOfflineHomeAttempt.activeEpoch, 3);
        assert.equal(stateAfterOfflineHomeAttempt.status, "active");
        assert.isNull(stateAfterOfflineHomeAttempt.pendingSwitchId);
        assert.equal((yield* repository.getBot(BOT_ID)).activeEpoch, 3);
        assert.isTrue(
          Option.isNone(yield* coordinator.getSwitch("switch-home-offline-refused-source-offline")),
        );
        assert.isTrue(
          Option.isNone(yield* coordinator.getSwitch("switch-home-offline-refused-source-online")),
        );
        const switchRowsAfter = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<CountRow>`SELECT COUNT(*) AS count FROM bot_switch_log`,
          ),
        );
        assert.equal(
          Number(switchRowsAfter[0]?.count ?? 0),
          Number(switchRowsBefore[0]?.count ?? 0),
        );
        const coordinatorRows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly active_machine_id: string;
                readonly active_epoch: number;
              }>`
                SELECT active_machine_id, active_epoch
                FROM bot_coordinator_state
                WHERE bot_id = ${BOT_ID}
              `,
          ),
        );
        assert.lengthOf(coordinatorRows, 1, "no split-brain second authority is created");
        assert.equal(coordinatorRows[0]?.active_machine_id, MACHINE_B);
        assert.equal(Number(coordinatorRows[0]?.active_epoch), 3);
      }),
    ),
);
