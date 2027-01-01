import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerProvider } from "@t3tools/contracts/server";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProviderRegistryMock from "../../provider/testUtils/providerRegistryMock.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as WorkerModelSelection from "../workers/workerModelSelection.ts";
import * as BotHandoffService from "./BotHandoffService.ts";

type HarnessServices =
  | BotHandoffService.BotHandoffService
  | BotService.BotService
  | BotRepository.BotRepository
  | ThreadControlStore.ThreadControlStore
  | BotPersistence.BotDatabase;

interface HarnessOptions {
  readonly conversation?: boolean | undefined;
  readonly failLaunch?: boolean | undefined;
}

const handoffProvider = Schema.decodeSync(ServerProvider)({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [
    {
      slug: "mock-model",
      name: "Mock model",
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
});

const sourceEnvironment = EnvironmentId.make("env-source");
const workerEnvironment = EnvironmentId.make("env-remote-worker");

const conversationSupportLayer = (options?: HarnessOptions) =>
  Layer.mergeAll(
    Layer.effect(
      ThreadLaunchService.ThreadLaunchService,
      Effect.sync(() => {
        let launches = 0;
        return ThreadLaunchService.ThreadLaunchService.of({
          launch: (input) => {
            if (options?.failLaunch === true) {
              return Effect.fail(
                new ThreadLaunchService.ThreadLaunchError({
                  operation: "create-thread",
                  commandId: input.commandId,
                  projectId: input.projectId,
                  cause: new Error("simulated thread launch failure"),
                }),
              );
            }
            return Effect.sync(() => {
              launches += 1;
              return {
                threadId: ThreadId.make(`thread:bot-handoff-native-${launches}`),
                projection: {} as never,
                resumed: false,
              };
            });
          },
          checkWorktreeBase: () => Effect.void,
          isNonGitProject: () => Effect.succeed(false),
          childWorktreeRepositories: () => Effect.undefined,
          resolveClientWorkspaceStrategy: () => Effect.succeed({ type: "root" }),
          retryPreparation: () => Effect.die("unused in the bot handoff harness"),
          prepareRun: () => Effect.void,
        });
      }),
    ),
    Layer.succeed(
      ManagedProjectFolders.ManagedProjectFolders,
      ManagedProjectFolders.ManagedProjectFolders.of({
        scratchRoot: Effect.succeedSome("/tmp/bot-handoff-scratch"),
        settledScratchRoot: Effect.succeedSome("/tmp/bot-handoff-scratch"),
        relocateScratchProject: Effect.void,
        ensureScratchProject: Effect.succeed({
          projectId: ProjectId.make("project:bot-handoff-native"),
        }),
        isScratchProject: () => Effect.succeed(true),
        folderForThread: () => Effect.succeedNone,
        namedProjectsRoot: "/tmp/bot-handoff-projects",
        createNamedProject: () => Effect.die("unused in the bot handoff harness"),
      }),
    ),
    Layer.succeed(
      ServerEnvironment.ServerEnvironment,
      ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(sourceEnvironment),
        getDescriptor: Effect.succeed({ environmentId: sourceEnvironment } as never),
      }),
    ),
    ProviderRegistryMock.layer([handoffProvider]),
  );

const harnessLayer = (stateDir: string, options?: HarnessOptions) => {
  const database = BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
  );
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  const botService = BotService.layer.pipe(Layer.provideMerge(repository));
  const threadControl = ThreadControlStore.layer.pipe(Layer.provideMerge(repository));
  const base = Layer.mergeAll(botService, threadControl);
  if (options?.conversation !== true) {
    return BotHandoffService.layer.pipe(Layer.provideMerge(base));
  }
  const conversation = BotConversationService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(botService, repository, database)),
    Layer.provideMerge(conversationSupportLayer(options)),
  );
  return BotHandoffService.layer.pipe(Layer.provideMerge(Layer.mergeAll(base, conversation)));
};

const withHandoff = <A, E>(
  stateDir: string,
  use: Effect.Effect<A, E, HarnessServices>,
  options?: HarnessOptions,
) => use.pipe(Effect.provide(harnessLayer(stateDir, options)));

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, never>,
): Effect.Effect<A, E | PlatformError.PlatformError, never> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-handoff-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

class SimulatedNotifyFailure extends Schema.TaggedError<SimulatedNotifyFailure>()(
  "SimulatedNotifyFailure",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

interface OutboxCheckRow {
  readonly action_id: string;
  readonly idempotency_key: string;
  readonly target_environment_id: string;
  readonly target_thread_id: string | null;
  readonly command_type: string;
  readonly operation_id: string | null;
  readonly step_key: string | null;
  readonly command_id: string | null;
  readonly item_id: string | null;
  readonly bot_id: string;
  readonly bot_epoch: number;
  readonly control_version: number | null;
  readonly binding_id: string | null;
  readonly status: string;
}

const outboxRowsForKey = (idempotencyKey: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    return yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<OutboxCheckRow>`
          SELECT
            action_id,
            idempotency_key,
            target_environment_id,
            target_thread_id,
            command_type,
            operation_id,
            step_key,
            command_id,
            item_id,
            bot_id,
            bot_epoch,
            control_version,
            binding_id,
            status
          FROM bot_outbox_actions
          WHERE idempotency_key = ${idempotencyKey}
        `,
      ),
    );
  });

const workerPayloadJson = (workerId: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly payload_json: string }>`
            SELECT payload_json
            FROM bot_workers
            WHERE worker_id = ${workerId}
            LIMIT 1
          `,
      ),
    );
    return rows[0]?.payload_json;
  });

const outboxPayloadJson = (actionId: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly payload_json: string }>`
            SELECT payload_json
            FROM bot_outbox_actions
            WHERE action_id = ${actionId}
            LIMIT 1
          `,
      ),
    );
    return rows[0]?.payload_json;
  });

const flowError = (error: BotHandoffService.BotHandoffServiceError) => {
  assert.equal(error._tag, "BotHandoffFlowError");
  if (error._tag !== "BotHandoffFlowError") throw new Error("expected BotHandoffFlowError");
  return error;
};

const handoffRow = (handoffId: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly status: string;
            readonly delivery_status: string;
            readonly delivery_binding_version: number | null;
            readonly delivered_at: string | null;
            readonly observed_existing_run: number;
            readonly session_id: string | null;
          }>`
            SELECT
              status,
              delivery_status,
              delivery_binding_version,
              delivered_at,
              observed_existing_run,
              session_id
            FROM bot_handoffs
            WHERE handoff_id = ${handoffId}
            LIMIT 1
          `,
      ),
    );
    return rows[0];
  });

const botKickoffSource = (botId: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly kickoff_source: string | null }>`
            SELECT kickoff_source FROM bots WHERE bot_id = ${botId} LIMIT 1
          `,
      ),
    );
    return rows[0]?.kickoff_source ?? null;
  });

const chatBindingRow = (chatId: string) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly status: string;
            readonly is_current: number;
            readonly thread_id: string;
            readonly environment_id: string;
            readonly generation: number;
          }>`
            SELECT status, is_current, thread_id, environment_id, generation
            FROM chat_bindings
            WHERE chat_id = ${chatId}
            ORDER BY generation DESC
            LIMIT 1
          `,
      ),
    );
    return rows[0];
  });

describe("BotHandoffService", () => {
  it.effect(
    "hands off to an existing bot in a side chat and creates an item only for a non-empty goal",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const control = yield* ThreadControlStore.ThreadControlStore;

            const existing = yield* bots.createBotBlank({ name: "Existing Bot" });
            const notifications: Array<BotHandoffService.HandoffNotification> = [];
            const blankThread = ThreadId.make("thread-source-blank");
            const blank = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: blankThread,
              messagePosition: 3,
              target: { kind: "existing", botId: existing.bot.botId },
              goal: "   ",
              clientRequestId: "handoff-existing-blank",
              notifyBot: async (notification) => {
                notifications.push(notification);
                return "session-blank";
              },
            });

            assert.equal(blank.replayed, false);
            assert.equal(blank.itemId, null);
            assert.equal(blank.botId, existing.bot.botId);
            assert.equal(notifications.length, 1);
            assert.equal(notifications[0]?.goal, null);
            assert.equal(notifications[0]?.itemId, null);
            assert.equal(notifications[0]?.chatId, blank.chatId);

            const chats = yield* repository.listChats(existing.bot.botId);
            const sideChat = chats.find((chat) => chat.chatId === blank.chatId);
            assert.equal(sideChat?.kind, "side");
            assert.equal(sideChat?.status, "open");
            assert.equal(sideChat?.parentChatId, existing.homeChat.chatId);
            assert.equal((yield* repository.listItems(existing.bot.botId)).length, 0);

            const blankControl = yield* control.getState(sourceEnvironment, blankThread);
            assert.equal(blankControl.state, "bot_managed");
            assert.equal(blankControl.botId, existing.bot.botId);
            assert.equal(blankControl.bindingId, blank.bindingId);
            assert.equal(blankControl.controlVersion, 1);

            const goalThread = ThreadId.make("thread-source-goal");
            const withGoal = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: goalThread,
              messagePosition: 5,
              target: { kind: "existing", botId: existing.bot.botId },
              goal: "  Fix the flaky login test  ",
              clientRequestId: "handoff-existing-goal",
              notifyBot: async () => "session-goal",
            });
            assert.equal(withGoal.replayed, false);
            assert.notEqual(withGoal.chatId, blank.chatId);
            assert.equal(typeof withGoal.itemId, "string");
            const itemId = withGoal.itemId;
            if (itemId === null) throw new Error("expected an item");
            const item = yield* repository.getItem(itemId);
            assert.equal(item.title, "Fix the flaky login test");
            assert.equal(item.chatId, withGoal.chatId);
            assert.equal(item.botId, existing.bot.botId);
            assert.equal((yield* repository.listItems(existing.bot.botId)).length, 1);
            assert.equal((yield* repository.listChats(existing.bot.botId)).length, 3);
          }),
        ),
      ),
  );

  it.effect(
    "creates a template bot in Home Chat and replays the original result across a database reopen",
    () =>
      withTempDir((stateDir) => {
        const sourceThread = ThreadId.make("thread-template");
        const buildInput = (
          notifyBot: BotHandoffService.HandoffNotify,
        ): BotHandoffService.HandOffThreadInput => ({
          sourceEnvironmentId: sourceEnvironment,
          sourceThreadId: sourceThread,
          messagePosition: 2,
          target: {
            kind: "new_template",
            templateId: "dependency-updates",
            name: "Upgrade Bot",
          },
          goal: "Upgrade dependencies",
          clientRequestId: "handoff-template-1",
          notifyBot,
        });

        return Effect.gen(function* () {
          const original = yield* withHandoff(
            stateDir,
            Effect.gen(function* () {
              const handoff = yield* BotHandoffService.BotHandoffService;
              const repository = yield* BotRepository.BotRepository;
              const control = yield* ThreadControlStore.ThreadControlStore;
              const result = yield* handoff.handOffThread(buildInput(async () => "session-home"));
              assert.equal(result.replayed, false);
              const bot = yield* repository.getBot(result.botId);
              assert.equal(bot.templateId, "dependency-updates");
              const home = yield* repository.getHomeChat(result.botId);
              assert.equal(home.chatId, result.chatId);
              assert.equal(home.kind, "home");
              assert.equal((yield* repository.listChats(result.botId)).length, 1);
              const items = yield* repository.listItems(result.botId);
              assert.equal(items.length, 1);
              assert.equal(items[0]?.itemId, result.itemId);
              assert.equal(items[0]?.chatId, result.chatId);
              const state = yield* control.getState(sourceEnvironment, sourceThread);
              assert.equal(state.state, "bot_managed");
              assert.equal(state.botId, result.botId);
              assert.equal(state.bindingId, result.bindingId);
              assert.equal(state.controlVersion, 1);
              return result;
            }),
          );

          let notifyCalls = 0;
          yield* withHandoff(
            stateDir,
            Effect.gen(function* () {
              const handoff = yield* BotHandoffService.BotHandoffService;
              const repository = yield* BotRepository.BotRepository;
              const control = yield* ThreadControlStore.ThreadControlStore;
              const replay = yield* handoff.handOffThread(
                buildInput(async () => {
                  notifyCalls += 1;
                  return "should-not-notify";
                }),
              );
              assert.equal(notifyCalls, 0);
              assert.deepStrictEqual(replay, { ...original, replayed: true });
              assert.equal((yield* repository.listBots()).length, 1);
              assert.equal((yield* repository.listChats(original.botId)).length, 1);
              assert.equal((yield* repository.listItems(original.botId)).length, 1);
              const state = yield* control.getState(sourceEnvironment, sourceThread);
              assert.equal(state.state, "bot_managed");
              assert.equal(state.controlVersion, 1);
            }),
          );
        });
      }),
  );

  it.effect(
    "restores the previous thread control owner on notify failure and never overwrites a concurrent owner move",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const bots = yield* BotService.BotService;
            const control = yield* ThreadControlStore.ThreadControlStore;

            const existing = yield* bots.createBotBlank({ name: "Owner Bot" });

            const failedThread = ThreadId.make("thread-notify-fail");
            const before = yield* control.getState(sourceEnvironment, failedThread);
            assert.equal(before.state, "user_owned");
            const failure = flowError(
              yield* Effect.flip(
                handoff.handOffThread({
                  sourceEnvironmentId: sourceEnvironment,
                  sourceThreadId: failedThread,
                  messagePosition: 1,
                  target: { kind: "existing", botId: existing.bot.botId },
                  goal: "Try the handoff",
                  clientRequestId: "handoff-notify-fail",
                  notifyBot: async () => {
                    throw new Error("bot refused");
                  },
                }),
              ),
            );
            assert.equal(failure.stage, "notify");
            assert.equal(failure.placement, "restored");
            const restored = yield* control.getState(sourceEnvironment, failedThread);
            assert.equal(restored.state, "user_owned");
            assert.equal(restored.botId, null);
            assert.equal(restored.bindingId, null);
            assert.equal(restored.controlVersion, before.controlVersion + 2);

            const concurrentThread = ThreadId.make("thread-notify-concurrent");
            const concurrentFailure = flowError(
              yield* Effect.flip(
                handoff.handOffThread({
                  sourceEnvironmentId: sourceEnvironment,
                  sourceThreadId: concurrentThread,
                  messagePosition: 4,
                  target: { kind: "existing", botId: existing.bot.botId },
                  clientRequestId: "handoff-notify-concurrent",
                  notifyBot: () =>
                    Effect.gen(function* () {
                      yield* control.takeOverByUser(sourceEnvironment, concurrentThread);
                      return yield* new SimulatedNotifyFailure({
                        detail: "owner took over during notify",
                      });
                    }),
                }),
              ),
            );
            assert.equal(concurrentFailure.stage, "notify");
            assert.equal(concurrentFailure.placement, "moved-since");
            const taken = yield* control.getState(sourceEnvironment, concurrentThread);
            assert.equal(taken.state, "user_taken_over");
            assert.equal(taken.botId, existing.bot.botId);
            assert.equal(taken.controlVersion, 2);
          }),
        ),
      ),
  );

  it.effect(
    "dispatches a worker to a remote environment atomically and rolls back everything on a control conflict",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const control = yield* ThreadControlStore.ThreadControlStore;

            const createdBot = yield* bots.createBotBlank({
              name: "Coordinator Bot",
              defaultMachine: "coordinator-mac",
            });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Run remote build",
            });
            const workerThread = ThreadId.make("thread-remote-1");
            const payload = { prompt: "Run the tests on the remote machine", attempt: 1 };
            const dispatchInput: BotHandoffService.DispatchWorkerForItemInput = {
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-remote-1",
              payload,
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-remote-1",
            };
            const dispatched = yield* handoff.dispatchWorkerForItem(dispatchInput);
            assert.equal(dispatched.replayed, false);
            assert.equal(dispatched.workerEnvironmentId, workerEnvironment);
            assert.notEqual(workerEnvironment, bot.defaultMachine);

            const state = yield* control.getState(workerEnvironment, workerThread);
            assert.equal(state.state, "bot_managed");
            assert.equal(state.botId, bot.botId);
            assert.equal(state.bindingId, dispatched.bindingId);
            assert.equal(state.controlVersion, 1);

            const links = yield* repository.listItemLinks(item.itemId);
            assert.equal(links.length, 1);
            assert.equal(links[0]?.kind, "worker");
            assert.equal(links[0]?.ref, `${workerEnvironment}:${workerThread}`);

            const workers = yield* handoff.listWorkers({ botId: bot.botId, itemId: item.itemId });
            assert.equal(workers.length, 1);
            assert.equal(workers[0]?.workerId, dispatched.workerId);
            assert.equal(workers[0]?.commandId, "command-remote-1");
            assert.equal(workers[0]?.bindingId, dispatched.bindingId);
            assert.deepStrictEqual(workers[0]?.payload, payload);
            assert.equal(workers[0]?.control.state, "bot_managed");
            assert.equal(workers[0]?.control.controlVersion, 1);

            const outboxRows = yield* outboxRowsForKey("dispatch-remote-1");
            assert.equal(outboxRows.length, 1);
            assert.equal(outboxRows[0]?.action_id, dispatched.outboxActionId);
            assert.equal(outboxRows[0]?.target_environment_id, workerEnvironment);
            assert.equal(outboxRows[0]?.target_thread_id, workerThread);
            assert.equal(outboxRows[0]?.command_type, "bot.worker.dispatch");
            assert.equal(outboxRows[0]?.operation_id, "dispatch-remote-1");
            assert.equal(outboxRows[0]?.step_key, "dispatch");
            assert.equal(outboxRows[0]?.command_id, "command-remote-1");
            assert.equal(dispatched.dispatchId, "dispatch-remote-1");
            assert.equal(outboxRows[0]?.item_id, item.itemId);
            assert.equal(outboxRows[0]?.bot_id, bot.botId);
            assert.equal(outboxRows[0]?.bot_epoch, bot.activeEpoch);
            assert.equal(outboxRows[0]?.control_version, 1);
            assert.isNotNull(outboxRows[0]?.binding_id);
            assert.equal(outboxRows[0]?.binding_id, dispatched.bindingId);
            assert.equal(outboxRows[0]?.status, "pending");

            const replay = yield* handoff.dispatchWorkerForItem(dispatchInput);
            assert.equal(replay.replayed, true);
            assert.equal(replay.workerId, dispatched.workerId);
            assert.equal(replay.bindingId, dispatched.bindingId);
            assert.equal(replay.outboxActionId, dispatched.outboxActionId);
            assert.equal((yield* handoff.listWorkers({ itemId: item.itemId })).length, 1);
            assert.equal((yield* repository.listItemLinks(item.itemId)).length, 1);
            assert.equal((yield* outboxRowsForKey("dispatch-remote-1")).length, 1);
            assert.equal(
              (yield* control.getState(workerEnvironment, workerThread)).controlVersion,
              1,
            );

            const blockedItem = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Blocked remote build",
            });
            const blockedThread = ThreadId.make("thread-remote-blocked");
            yield* control.bindToBot(
              workerEnvironment,
              blockedThread,
              "other-bot",
              "other-binding",
              0,
            );
            const conflict = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                ...dispatchInput,
                itemId: blockedItem.itemId,
                workerThreadId: blockedThread,
                commandId: "command-remote-2",
                idempotencyKey: "dispatch-remote-2",
              }),
            );
            assert.equal(conflict._tag, "ThreadControlInvalidTransitionError");
            assert.equal((yield* handoff.listWorkers({ itemId: blockedItem.itemId })).length, 0);
            assert.equal((yield* repository.listItemLinks(blockedItem.itemId)).length, 0);
            assert.equal((yield* outboxRowsForKey("dispatch-remote-2")).length, 0);
            const blockedControl = yield* control.getState(workerEnvironment, blockedThread);
            assert.equal(blockedControl.state, "bot_managed");
            assert.equal(blockedControl.botId, "other-bot");
            assert.equal(blockedControl.controlVersion, 1);
          }),
        ),
      ),
  );

  it.effect(
    "re-dispatches a worker thread owned by the same bot and rejects taken-over or foreign threads",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const control = yield* ThreadControlStore.ThreadControlStore;

            const createdBot = yield* bots.createBotBlank({ name: "Redispatch Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Run sequentially",
            });
            const workerThread = ThreadId.make("thread-redispatch-1");
            const first = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-redispatch-1",
              payload: { prompt: "First pass" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-redispatch-1",
            });
            assert.equal(first.controlVersion, 1);
            const afterFirst = yield* control.getState(workerEnvironment, workerThread);
            assert.equal(afterFirst.state, "bot_managed");
            assert.equal(afterFirst.botId, bot.botId);
            assert.equal(afterFirst.bindingId, first.bindingId);

            const database = yield* BotPersistence.BotDatabase;
            yield* database.transaction(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const nowIso = "2026-01-01T00:00:00.000Z";
                yield* sql`
                  INSERT INTO bot_session_bindings (
                    bot_id,
                    session_id,
                    created_at,
                    environment_id,
                    thread_id,
                    provider_instance_id,
                    provider_session_id,
                    epoch,
                    binding_id,
                    bot_epoch,
                    role_kind,
                    control_version,
                    status,
                    revoked_at,
                    updated_at
                  ) VALUES
                  (
                    ${bot.botId},
                    ${"session-redispatch-active"},
                    ${nowIso},
                    ${workerEnvironment},
                    ${workerThread},
                    ${"codex"},
                    ${"provider-session-redispatch-active"},
                    ${bot.activeEpoch},
                    ${first.bindingId},
                    ${bot.activeEpoch},
                    ${"work"},
                    ${first.controlVersion},
                    ${"active"},
                    NULL,
                    ${nowIso}
                  ),
                  (
                    ${bot.botId},
                    ${"session-redispatch-revoked"},
                    ${nowIso},
                    ${workerEnvironment},
                    ${workerThread},
                    ${"codex"},
                    ${"provider-session-redispatch-revoked"},
                    ${bot.activeEpoch},
                    ${"revoked-binding"},
                    ${bot.activeEpoch},
                    ${"work"},
                    ${first.controlVersion},
                    ${"revoked"},
                    ${nowIso},
                    ${nowIso}
                  )
                `;
              }),
            );

            const second = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-redispatch-2",
              payload: { prompt: "Second pass" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-redispatch-2",
            });
            assert.equal(second.replayed, false);
            assert.notEqual(second.workerId, first.workerId);
            assert.notEqual(second.bindingId, first.bindingId);
            assert.equal(second.controlVersion, 2);
            const afterSecond = yield* control.getState(workerEnvironment, workerThread);
            assert.equal(afterSecond.state, "bot_managed");
            assert.equal(afterSecond.botId, bot.botId);
            assert.equal(afterSecond.bindingId, second.bindingId);
            assert.equal(afterSecond.controlVersion, 2);
            const sessionRows = yield* database.transaction(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                return yield* sql<{
                  readonly session_id: string;
                  readonly status: string;
                  readonly binding_id: string;
                  readonly control_version: number;
                }>`
                  SELECT session_id, status, binding_id, control_version
                  FROM bot_session_bindings
                  WHERE bot_id = ${bot.botId}
                    AND environment_id = ${workerEnvironment}
                    AND thread_id = ${workerThread}
                  ORDER BY session_id ASC
                `;
              }),
            );
            const activeRow = sessionRows.find(
              (row) => row.session_id === "session-redispatch-active",
            );
            assert.deepEqual(activeRow, {
              session_id: "session-redispatch-active",
              status: "active",
              binding_id: second.bindingId,
              control_version: second.controlVersion,
            });
            const revokedRow = sessionRows.find(
              (row) => row.session_id === "session-redispatch-revoked",
            );
            assert.deepEqual(revokedRow, {
              session_id: "session-redispatch-revoked",
              status: "revoked",
              binding_id: "revoked-binding",
              control_version: first.controlVersion,
            });
            const workers = yield* handoff.listWorkers({ itemId: item.itemId });
            assert.deepEqual(
              workers.map((worker) => worker.workerId).sort(),
              [first.workerId, second.workerId].sort(),
            );
            assert.equal(
              workers.find((worker) => worker.workerId === second.workerId)?.bindingId,
              second.bindingId,
            );

            // A user takeover keeps the thread out of the bot's reach on re-dispatch.
            yield* handoff.takeOverWorker({
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
            });
            const takenOverState = yield* control.getState(workerEnvironment, workerThread);
            assert.equal(takenOverState.state, "user_taken_over");
            const takenError = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                botId: bot.botId,
                itemId: item.itemId,
                chatId: home.chatId,
                workerEnvironmentId: workerEnvironment,
                workerThreadId: workerThread,
                commandId: "command-redispatch-taken",
                payload: { prompt: "After takeover" },
                botEpoch: bot.activeEpoch,
                idempotencyKey: "dispatch-redispatch-taken",
              }),
            );
            assert.equal(takenError._tag, "ThreadControlInvalidTransitionError");
            assert.equal(
              (yield* control.getState(workerEnvironment, workerThread)).state,
              "user_taken_over",
            );

            // A thread managed by another bot is rejected without stealing it.
            const foreignThread = ThreadId.make("thread-redispatch-foreign");
            yield* control.bindToBot(
              workerEnvironment,
              foreignThread,
              "other-bot",
              "other-binding",
              0,
            );
            const foreignError = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                botId: bot.botId,
                itemId: item.itemId,
                chatId: home.chatId,
                workerEnvironmentId: workerEnvironment,
                workerThreadId: foreignThread,
                commandId: "command-redispatch-foreign",
                payload: { prompt: "Foreign thread" },
                botEpoch: bot.activeEpoch,
                idempotencyKey: "dispatch-redispatch-foreign",
              }),
            );
            assert.equal(foreignError._tag, "ThreadControlInvalidTransitionError");
            const foreignState = yield* control.getState(workerEnvironment, foreignThread);
            assert.equal(foreignState.state, "bot_managed");
            assert.equal(foreignState.botId, "other-bot");
            assert.equal(foreignState.controlVersion, 1);
          }),
        ),
      ),
  );

  it.effect("appends item bot_changes for worker dispatch, report, takeover and handback", () =>
    withTempDir((stateDir) =>
      withHandoff(
        stateDir,
        Effect.gen(function* () {
          const handoff = yield* BotHandoffService.BotHandoffService;
          const repository = yield* BotRepository.BotRepository;
          const bots = yield* BotService.BotService;
          const database = yield* BotPersistence.BotDatabase;

          const createdBot = yield* bots.createBotBlank({ name: "Worker Changes Bot" });
          const bot = createdBot.bot;
          const home = yield* bots.openOrGetHomeChat(bot.botId);
          const item = yield* repository.createItem({
            botId: bot.botId,
            chatId: home.chatId,
            title: "Emit worker changes",
          });
          const workerThread = ThreadId.make("thread-worker-changes-1");

          const readItemChanges = () =>
            database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly resource_kind: string;
                    readonly resource_id: string;
                    readonly bot_id: string;
                    readonly version: number;
                    readonly deleted: number;
                  }>`
                    SELECT resource_kind, resource_id, bot_id, version, deleted
                    FROM bot_changes
                    WHERE resource_kind = 'item' AND bot_id = ${bot.botId}
                    ORDER BY seq ASC
                  `,
              ),
            );

          assert.equal((yield* readItemChanges()).length, 0);

          const dispatched = yield* handoff.dispatchWorkerForItem({
            botId: bot.botId,
            itemId: item.itemId,
            chatId: home.chatId,
            workerEnvironmentId: workerEnvironment,
            workerThreadId: workerThread,
            commandId: "command-worker-changes-1",
            payload: { prompt: "Work the change item" },
            botEpoch: bot.activeEpoch,
            idempotencyKey: "dispatch-worker-changes-1",
          });
          const afterDispatch = yield* readItemChanges();
          assert.equal(afterDispatch.length, 1);
          assert.equal(afterDispatch[0]?.resource_id, `worker:${dispatched.workerId}`);
          assert.equal(afterDispatch[0]?.bot_id, bot.botId);
          assert.equal(afterDispatch[0]?.version, 1);
          assert.equal(afterDispatch[0]?.deleted, 0);

          const report = yield* handoff.routeWorkerReport({
            botId: bot.botId,
            workerId: dispatched.workerId,
            kind: "completed",
            clientRequestId: "worker-changes-report-1",
            body: "Finished the change item",
          });
          assert.equal(report.ok, true);
          const afterReport = yield* readItemChanges();
          assert.equal(afterReport.length, 2);
          assert.equal(afterReport[1]?.resource_id, `worker:${dispatched.workerId}`);
          assert.equal(afterReport[1]?.bot_id, bot.botId);
          assert.isAtLeast(afterReport[1]?.version ?? 0, afterDispatch[0]?.version ?? 0);

          const taken = yield* handoff.takeOverWorker({
            workerEnvironmentId: workerEnvironment,
            workerThreadId: workerThread,
          });
          const afterTakeOver = yield* readItemChanges();
          assert.equal(afterTakeOver.length, 3);
          assert.equal(afterTakeOver[2]?.resource_id, `thread:${workerThread}`);
          assert.equal(afterTakeOver[2]?.bot_id, bot.botId);
          assert.equal(afterTakeOver[2]?.version, 2);

          const handedBack = yield* handoff.handBackWorker({
            workerEnvironmentId: workerEnvironment,
            workerThreadId: workerThread,
            botId: bot.botId,
            bindingId: dispatched.bindingId,
            expectedVersion: taken.control.controlVersion,
          });
          assert.equal(handedBack.control.state, "bot_managed");
          const afterHandBack = yield* readItemChanges();
          assert.equal(afterHandBack.length, 4);
          assert.equal(afterHandBack[3]?.resource_id, `thread:${workerThread}`);
          assert.equal(afterHandBack[3]?.bot_id, bot.botId);
          assert.equal(afterHandBack[3]?.version, 3);
        }),
      ),
    ),
  );

  it.effect(
    "quarantines queued bot commands on takeover and does not revive them on handback",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const control = yield* ThreadControlStore.ThreadControlStore;

            const createdBot = yield* bots.createBotBlank({ name: "Takeover Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Watch the worker",
            });
            const workerThread = ThreadId.make("thread-takeover-1");
            const dispatched = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-takeover-dispatch",
              payload: { prompt: "Keep working" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-takeover-1",
            });
            const commandId = CommandId.make("command-bot-queued");
            const guard = yield* control.registerBotQueuedCommand(
              workerEnvironment,
              commandId,
              workerThread,
              bot.botId,
              dispatched.bindingId,
              dispatched.controlVersion,
            );
            assert.equal(guard.status, "active");

            const taken = yield* handoff.takeOverWorker({
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
            });
            assert.equal(taken.workerId, dispatched.workerId);
            assert.equal(taken.control.state, "user_taken_over");
            assert.equal(taken.control.controlVersion, 2);
            const quarantined = Option.getOrThrow(yield* control.getQueuedCommandGuard(commandId));
            assert.equal(quarantined.status, "quarantined");

            const handedBack = yield* handoff.handBackWorker({
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              botId: bot.botId,
              bindingId: dispatched.bindingId,
              expectedVersion: taken.control.controlVersion,
            });
            assert.equal(handedBack.control.state, "bot_managed");
            assert.equal(handedBack.control.controlVersion, 3);
            const stillQuarantined = Option.getOrThrow(
              yield* control.getQueuedCommandGuard(commandId),
            );
            assert.equal(stillQuarantined.status, "quarantined");

            const rejected = yield* Effect.flip(
              control.verifyDispatchAllowed(
                {
                  kind: "bot",
                  botId: bot.botId,
                  bindingId: dispatched.bindingId,
                  expectedVersion: handedBack.control.controlVersion,
                  commandId,
                },
                workerEnvironment,
                workerThread,
              ),
            );
            assert.equal(rejected._tag, "ThreadControlDispatchRejectedError");
            if (rejected._tag === "ThreadControlDispatchRejectedError") {
              assert.include(rejected.reason, "quarantined");
            }
            const workers = yield* handoff.listWorkers({ botId: bot.botId });
            assert.equal(workers.length, 1);
            assert.equal(workers[0]?.control.state, "bot_managed");
            assert.equal(workers[0]?.control.controlVersion, 3);
          }),
        ),
      ),
  );

  it.effect(
    "routes a worker report to an open side chat and falls back to Home Chat after the side chat closes",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;

            const createdBot = yield* bots.createBotBlank({ name: "Routing Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const side = yield* bots.openSideChat(bot.botId, "Handoff side chat");
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: side.chatId,
              title: "Collect worker evidence",
            });
            const workerThread = ThreadId.make("thread-report-1");
            const dispatched = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: side.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-report-1",
              payload: { prompt: "Collect evidence" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-report-1",
            });

            const openReport = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              originChatId: side.chatId,
              body: "Found the failing test",
            });
            assert.equal(openReport.ok, true);
            if (!openReport.ok) throw new Error("expected an open chat route");
            assert.equal(openReport.destination, "chat");
            assert.equal(openReport.chatId, side.chatId);
            assert.equal(openReport.sessionId, side.chatId);
            assert.equal(openReport.handedOver, false);
            assert.equal(openReport.itemId, item.itemId);
            const firstComments = yield* repository.listItemComments(item.itemId);
            assert.equal(firstComments.length, 1);
            assert.equal(firstComments[0]?.authorKind, "worker");
            assert.equal(firstComments[0]?.authorId, dispatched.workerId);
            assert.equal(firstComments[0]?.body, "Found the failing test");

            const closed = yield* bots.closeSideChat({
              botId: bot.botId,
              chatId: side.chatId,
            });
            assert.equal(closed.chat.status, "closed");

            const migratedWorkers = yield* handoff.listWorkers({ botId: bot.botId });
            assert.equal(migratedWorkers.length, 1);
            assert.equal(migratedWorkers[0]?.chatId, home.chatId);
            assert.equal(migratedWorkers[0]?.originChatId, side.chatId);

            const fallbackReport = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              originChatId: side.chatId,
              body: "Evidence after the side chat closed",
            });
            assert.equal(fallbackReport.ok, true);
            if (!fallbackReport.ok) throw new Error("expected a home chat fallback");
            assert.equal(fallbackReport.destination, "home");
            assert.equal(fallbackReport.chatId, home.chatId);
            assert.equal(fallbackReport.sessionId, home.chatId);
            assert.equal(fallbackReport.handedOver, true);

            // A late report without an origin chat still follows the migrated delivery chat.
            const migratedReport = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              body: "Late evidence via the migrated route",
            });
            assert.equal(migratedReport.ok, true);
            if (!migratedReport.ok) throw new Error("expected a migrated home route");
            assert.equal(migratedReport.chatId, home.chatId);
            assert.equal(migratedReport.destination, "home");
            assert.equal(migratedReport.handedOver, true);

            // An explicit closed target fails honestly instead of being silently rerouted.
            const explicitClosed = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              explicitDeliveryChatId: side.chatId,
              body: "Must not be rerouted silently",
            });
            assert.equal(explicitClosed.ok, false);
            if (explicitClosed.ok) throw new Error("expected an explicit closed target failure");
            assert.equal(explicitClosed.error, "target_chat_missing");

            const explicitMissing = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              explicitDeliveryChatId: "chat-does-not-exist",
              body: "Must not be rerouted silently",
            });
            assert.equal(explicitMissing.ok, false);
            if (explicitMissing.ok) throw new Error("expected an explicit missing target failure");
            assert.equal(explicitMissing.error, "target_chat_missing");

            const otherBot = yield* bots.createBotBlank({ name: "Other Bot" });
            const explicitWrongBot = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              explicitDeliveryChatId: otherBot.homeChat.chatId,
              body: "Wrong bot target",
            });
            assert.equal(explicitWrongBot.ok, false);
            if (explicitWrongBot.ok) throw new Error("expected a wrong-bot target failure");
            assert.equal(explicitWrongBot.error, "target_chat_missing");

            const explicitOpen = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              explicitDeliveryChatId: home.chatId,
              body: "Explicit open Home target",
            });
            assert.equal(explicitOpen.ok, true);
            if (!explicitOpen.ok) throw new Error("expected an explicit open target");
            assert.equal(explicitOpen.chatId, home.chatId);
            assert.equal(explicitOpen.destination, "home");

            const secondComments = yield* repository.listItemComments(item.itemId);
            assert.equal(secondComments.length, 4);
            const bodies = secondComments.map((comment) => comment.body);
            assert.include(bodies, "Found the failing test");
            assert.include(bodies, "Evidence after the side chat closed");
            assert.include(bodies, "Late evidence via the migrated route");
            assert.notInclude(bodies, "Must not be rerouted silently");
            assert.notInclude(bodies, "Wrong bot target");
            assert.equal(openReport.retainedOnly, false);
            // Handing the chat over to Home is a route change, not a loss of ownership.
            assert.equal(fallbackReport.retainedOnly, false);
            assert.equal(migratedReport.retainedOnly, false);
          }),
        ),
      ),
  );

  it.effect(
    "a worker report wake uses the active coordinator epoch instead of the worker's old epoch",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const database = yield* BotPersistence.BotDatabase;

            const createdBot = yield* bots.createBotBlank({ name: "Epoch Wake Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Report after a re-coordination",
            });
            const workerThread = ThreadId.make("thread-report-epoch-1");
            const dispatched = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-report-epoch-1",
              payload: { prompt: "Collect evidence" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-report-epoch-1",
            });
            const now = "2026-01-01T00:00:00.000Z";
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  yield* sql`UPDATE bots SET active_epoch = 2 WHERE bot_id = ${bot.botId}`;
                  yield* sql`
                    INSERT INTO bot_coordinator_state (
                      bot_id, active_machine_id, active_epoch, status, pending_switch_id,
                      updated_at
                    ) VALUES (
                      ${bot.botId}, ${String(sourceEnvironment)}, 2, 'active', NULL, ${now}
                    )
                  `;
                }),
              ),
            );

            const report = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              kind: "completed",
              clientRequestId: "epoch-report",
              body: "Finished after the coordinator stayed here at a new epoch",
            });
            assert.equal(report.ok, true);
            if (!report.ok) throw new Error("expected a routed report");
            assert.equal(report.wakeDelivered, false);

            const rows = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly bot_epoch: number;
                    readonly target_environment_id: string;
                    readonly status: string;
                  }>`
                    SELECT bot_epoch, target_environment_id, status
                    FROM bot_outbox_actions
                    WHERE bot_id = ${bot.botId} AND command_type = 'worker.report'
                  `,
              ),
            );
            assert.lengthOf(rows, 1);
            assert.equal(Number(rows[0]?.bot_epoch), 2);
            assert.equal(rows[0]?.target_environment_id, String(sourceEnvironment));
            assert.equal(rows[0]?.status, "pending");
          }),
          { conversation: true },
        ),
      ),
  );

  it.effect(
    "a worker report on Home enqueues an authority=home wake for a remote active coordinator",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const database = yield* BotPersistence.BotDatabase;

            const createdBot = yield* bots.createBotBlank({ name: "Home Forward Wake Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Report forwarded from Home to the active coordinator",
            });
            const workerThread = ThreadId.make("thread-report-home-forward");
            const dispatched = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-report-home-forward",
              payload: { prompt: "Collect evidence" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-report-home-forward",
            });
            const now = "2026-01-01T00:00:00.000Z";
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  yield* sql`UPDATE bots SET active_epoch = 2 WHERE bot_id = ${bot.botId}`;
                  yield* sql`
                    INSERT INTO bot_coordinator_state (
                      bot_id, active_machine_id, active_epoch, status, pending_switch_id,
                      updated_at, active_switch_id, home_machine_id
                    ) VALUES (
                      ${bot.botId}, 'machine-B', 2, 'active', NULL, ${now}, 'switch-b',
                      ${String(sourceEnvironment)}
                    )
                    ON CONFLICT(bot_id) DO UPDATE SET
                      active_machine_id = excluded.active_machine_id,
                      active_epoch = excluded.active_epoch,
                      status = excluded.status,
                      pending_switch_id = excluded.pending_switch_id,
                      updated_at = excluded.updated_at,
                      active_switch_id = excluded.active_switch_id,
                      home_machine_id = excluded.home_machine_id
                  `;
                }),
              ),
            );

            const report = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              kind: "completed",
              clientRequestId: "home-forward-report",
              body: "Finished on the moved coordinator",
            });
            assert.equal(report.ok, true);
            if (!report.ok) throw new Error("expected a routed Home report");
            assert.equal(report.retainedOnly, false);
            assert.equal(report.wakeDelivered, false);

            const rows = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly authority: string;
                    readonly target_environment_id: string;
                    readonly bot_epoch: number;
                    readonly status: string;
                  }>`
                    SELECT authority, target_environment_id, bot_epoch, status
                    FROM bot_outbox_actions
                    WHERE bot_id = ${bot.botId} AND command_type = 'worker.report'
                  `,
              ),
            );
            assert.lengthOf(rows, 1);
            assert.equal(rows[0]?.authority, "home");
            assert.equal(rows[0]?.target_environment_id, "machine-B");
            assert.equal(Number(rows[0]?.bot_epoch), 2);
            assert.equal(rows[0]?.status, "pending");
          }),
          { conversation: true },
        ),
      ),
  );

  it.effect(
    "a superseded non-Home machine keeps a worker report as history and enqueues no wake",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const database = yield* BotPersistence.BotDatabase;

            const createdBot = yield* bots.createBotBlank({ name: "Superseded History Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Report retained on a superseded machine",
            });
            const workerThread = ThreadId.make("thread-report-superseded");
            const dispatched = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-report-superseded",
              payload: { prompt: "Collect evidence" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-report-superseded",
            });
            const now = "2026-01-01T00:00:00.000Z";
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  yield* sql`UPDATE bots SET active_epoch = 2 WHERE bot_id = ${bot.botId}`;
                  yield* sql`
                    INSERT INTO bot_coordinator_state (
                      bot_id, active_machine_id, active_epoch, status, pending_switch_id,
                      updated_at, active_switch_id, home_machine_id
                    ) VALUES (
                      ${bot.botId}, 'machine-B', 2, 'active', NULL, ${now}, 'switch-b',
                      'machine-H'
                    )
                    ON CONFLICT(bot_id) DO UPDATE SET
                      active_machine_id = excluded.active_machine_id,
                      active_epoch = excluded.active_epoch,
                      status = excluded.status,
                      pending_switch_id = excluded.pending_switch_id,
                      updated_at = excluded.updated_at,
                      active_switch_id = excluded.active_switch_id,
                      home_machine_id = excluded.home_machine_id
                  `;
                }),
              ),
            );

            const report = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              kind: "completed",
              clientRequestId: "superseded-report",
              body: "Late report from a superseded machine",
            });
            assert.equal(report.ok, true);
            if (!report.ok) throw new Error("expected a retained report");
            assert.equal(report.retainedOnly, true);
            assert.equal(report.wakeDelivered, false);

            const rows = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly action_id: string }>`
                    SELECT action_id
                    FROM bot_outbox_actions
                    WHERE bot_id = ${bot.botId} AND command_type = 'worker.report'
                  `,
              ),
            );
            assert.lengthOf(rows, 0);
          }),
          { conversation: true },
        ),
      ),
  );

  it.effect("a worker report fails closed when the coordinator state cannot be read", () =>
    withTempDir((stateDir) =>
      withHandoff(
        stateDir,
        Effect.gen(function* () {
          const handoff = yield* BotHandoffService.BotHandoffService;
          const repository = yield* BotRepository.BotRepository;
          const bots = yield* BotService.BotService;
          const database = yield* BotPersistence.BotDatabase;

          const createdBot = yield* bots.createBotBlank({ name: "Broken Coordinator Store Bot" });
          const bot = createdBot.bot;
          const home = yield* bots.openOrGetHomeChat(bot.botId);
          const item = yield* repository.createItem({
            botId: bot.botId,
            chatId: home.chatId,
            title: "Report with unreadable coordinator state",
          });
          const workerThread = ThreadId.make("thread-report-broken-coordinator");
          const dispatched = yield* handoff.dispatchWorkerForItem({
            botId: bot.botId,
            itemId: item.itemId,
            chatId: home.chatId,
            workerEnvironmentId: workerEnvironment,
            workerThreadId: workerThread,
            commandId: "command-report-broken-coordinator",
            payload: { prompt: "Collect evidence" },
            botEpoch: bot.activeEpoch,
            idempotencyKey: "dispatch-report-broken-coordinator",
          });
          yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) => sql`DROP TABLE bot_coordinator_state`),
          );

          const exit = yield* Effect.exit(
            handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              kind: "completed",
              clientRequestId: "broken-coordinator-report",
              body: "Must not silently default to local coordination",
            }),
          );
          assert.equal(exit._tag, "Failure");

          const rows = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly action_id: string }>`
                    SELECT action_id
                    FROM bot_outbox_actions
                    WHERE bot_id = ${bot.botId} AND command_type = 'worker.report'
                  `,
            ),
          );
          assert.lengthOf(rows, 0);
        }),
        { conversation: true },
      ),
    ),
  );

  it.effect(
    "keeps a taken-over worker's late report as history without claiming the new ownership",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;

            const createdBot = yield* bots.createBotBlank({ name: "Ownership Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Work the owner took over",
            });
            const workerThread = ThreadId.make("thread-ownership-1");
            const dispatched = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-ownership-1",
              payload: { prompt: "Work until the owner steps in" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-ownership-1",
            });
            const before = yield* repository.getItem(item.itemId);
            // Seed an older activity stamp: the frozen test clock cannot show a touch by itself.
            const seededActivity = "2000-01-01T00:00:00.000Z";
            const database = yield* BotPersistence.BotDatabase;
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`
                  UPDATE items SET last_activity_at = ${seededActivity} WHERE item_id = ${item.itemId}
                `,
              ),
            );

            // The owner takes the worker over mid-run.
            const taken = yield* handoff.takeOverWorker({
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
            });
            assert.equal(taken.control.state, "user_taken_over");
            assert.equal(taken.control.controlVersion, 2);

            // The worker's late result is still recorded, but it does not claim the new ownership
            // and it does not make the item look freshly worked on.
            const late = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              body: "The run finished after the owner took over",
            });
            assert.equal(late.ok, true);
            if (!late.ok) throw new Error("expected a retained report");
            assert.equal(late.retainedOnly, true);
            assert.equal(late.chatId, home.chatId);
            const comments = yield* repository.listItemComments(item.itemId);
            assert.equal(comments.length, 1);
            assert.equal(comments[0]?.body, "The run finished after the owner took over");
            const after = yield* repository.getItem(item.itemId);
            assert.equal(after.status, before.status);
            assert.equal(after.lastActivityAt, seededActivity);
            assert.equal(
              (yield* handoff.listWorkers({ botId: bot.botId }))[0]?.control.state,
              "user_taken_over",
            );

            // Handing it back makes the worker the owner again, so a later report is live.
            const handedBack = yield* handoff.handBackWorker({
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              botId: bot.botId,
              bindingId: dispatched.bindingId,
              expectedVersion: taken.control.controlVersion,
            });
            assert.equal(handedBack.control.state, "bot_managed");
            const resumed = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              body: "Back in charge, the run continued",
            });
            assert.equal(resumed.ok, true);
            if (!resumed.ok) throw new Error("expected a live report");
            assert.equal(resumed.retainedOnly, false);
            const resumedItem = yield* repository.getItem(item.itemId);
            assert.notEqual(resumedItem.lastActivityAt, seededActivity);
          }),
        ),
      ),
  );

  it.effect(
    "records a late worker report on an archived item as history, not as new activity",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;

            const createdBot = yield* bots.createBotBlank({ name: "Archived Item Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Owner already closed this",
            });
            const workerThread = ThreadId.make("thread-archived-1");
            const dispatched = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              workerThreadId: workerThread,
              commandId: "command-archived-1",
              payload: { prompt: "A long job" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-archived-1",
            });
            const archived = yield* repository.updateItem({
              itemId: item.itemId,
              status: "done",
              closeNote: "Owner finished it",
            });
            const seededActivity = "2000-01-01T00:00:00.000Z";
            const database = yield* BotPersistence.BotDatabase;
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) => sql`
                  UPDATE items SET last_activity_at = ${seededActivity} WHERE item_id = ${item.itemId}
                `,
              ),
            );
            const commentsBefore = yield* repository.listItemComments(item.itemId);

            const late = yield* handoff.routeWorkerReport({
              botId: bot.botId,
              workerId: dispatched.workerId,
              body: "The long job finished anyway",
            });
            assert.equal(late.ok, true);
            if (!late.ok) throw new Error("expected a retained report");
            assert.equal(late.retainedOnly, true);

            const comments = yield* repository.listItemComments(item.itemId);
            assert.equal(comments.length, commentsBefore.length + 1);
            assert.equal(comments.at(-1)?.body, "The long job finished anyway");
            const after = yield* repository.getItem(item.itemId);
            assert.equal(after.status, "done");
            assert.equal(after.closeNote, "Owner finished it");
            assert.equal(after.version, archived.version);
            assert.equal(after.lastActivityAt, seededActivity);
          }),
        ),
      ),
  );

  it.effect("refuses to bind a launched worker thread a user already took over", () =>
    withTempDir((stateDir) =>
      withHandoff(
        stateDir,
        Effect.gen(function* () {
          const handoff = yield* BotHandoffService.BotHandoffService;
          const repository = yield* BotRepository.BotRepository;
          const bots = yield* BotService.BotService;
          const control = yield* ThreadControlStore.ThreadControlStore;

          const createdBot = yield* bots.createBotBlank({ name: "Late Bind Bot" });
          const bot = createdBot.bot;
          const home = yield* bots.openOrGetHomeChat(bot.botId);
          const item = yield* repository.createItem({
            botId: bot.botId,
            chatId: home.chatId,
            title: "Owned before the prompt",
          });
          const launchedThread = ThreadId.make("thread-taken-before-bind");
          // The adapter hands back a thread the owner already owns: the bot must not reclaim it.
          const refused = yield* Effect.flip(
            handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              targetEnvironmentId: workerEnvironment,
              payload: { prompt: "Start work" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-taken-before-bind",
              remoteDispatchAdapter: () =>
                Effect.gen(function* () {
                  // The owner takes the freshly created thread over before the bot binds it.
                  const bound = yield* control.bindToBot(
                    workerEnvironment,
                    launchedThread,
                    bot.botId,
                    "theirs",
                    0,
                  );
                  yield* control.takeOverByUser(workerEnvironment, launchedThread);
                  return {
                    ok: true as const,
                    threadId: launchedThread,
                    acceptedCommandKey: "fwd:taken-before-bind",
                    runId: `run-${bound.controlVersion}`,
                  };
                }).pipe(
                  Effect.catchCause(() =>
                    Effect.succeed({
                      ok: false as const,
                      code: "target_rejected" as const,
                      message: "the takeover setup failed",
                    }),
                  ),
                ),
            }),
          );
          assert.equal(refused._tag, "BotHandoffCapabilityError");
          if (refused._tag !== "BotHandoffCapabilityError") return;
          assert.equal(refused.code, "target_rejected");
          assert.equal(refused.retryable, false);
          assert.match(refused.reason, /refusing to overwrite its ownership/);

          // The user's ownership stands and the dispatch is recorded as blocked, not launched.
          const state = yield* control.getState(workerEnvironment, launchedThread);
          assert.notEqual(state.state, "bot_managed");
          assert.equal(state.botId, bot.botId);
          const workers = yield* handoff.listWorkers({ itemId: item.itemId });
          assert.equal(workers.length, 1);
          assert.equal(workers[0]?.dispatchStatus, "blocked");
          assert.equal(workers[0]?.control.state, state.state);
          assert.equal(
            (yield* outboxRowsForKey("dispatch-taken-before-bind")).filter(
              (row) => row.status === "completed",
            ).length,
            0,
          );
        }),
      ),
    ),
  );

  it.effect(
    "keeps a queued handoff pending_delivery until delivery evidence confirms it and guards the binding version",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const bots = yield* BotService.BotService;
            const control = yield* ThreadControlStore.ThreadControlStore;
            const existing = yield* bots.createBotBlank({ name: "Queued Bot" });

            let notifyCalls = 0;
            const queuedThread = ThreadId.make("thread-queued-handoff");
            const queued = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: queuedThread,
              messagePosition: 4,
              target: { kind: "existing", botId: existing.bot.botId },
              goal: "Wait for delivery",
              clientRequestId: "handoff-queued-1",
              notifyBot: async () => {
                notifyCalls += 1;
                return { delivered: false, queued: true, actionId: "handoff-action-1" };
              },
            });
            assert.equal(queued.replayed, false);
            assert.equal(queued.deliveryStatus, "pending_delivery");
            assert.equal(queued.sessionId, "handoff-action-1");
            assert.equal(notifyCalls, 1);
            const pendingRow = yield* handoffRow(queued.handoffId);
            assert.equal(pendingRow?.status, "pending_delivery");
            assert.equal(pendingRow?.delivery_status, "pending_delivery");
            assert.equal(pendingRow?.delivered_at, null);
            assert.equal(pendingRow?.delivery_binding_version, 1);
            assert.equal(pendingRow?.session_id, "handoff-action-1");
            assert.equal(
              (yield* control.getState(sourceEnvironment, queuedThread)).controlVersion,
              1,
            );

            const replay = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: queuedThread,
              messagePosition: 4,
              target: { kind: "existing", botId: existing.bot.botId },
              goal: "Wait for delivery",
              clientRequestId: "handoff-queued-1",
              notifyBot: async () => {
                notifyCalls += 1;
                return "should-not-be-called";
              },
            });
            assert.equal(replay.replayed, true);
            assert.equal(replay.deliveryStatus, "pending_delivery");
            assert.equal(notifyCalls, 1);

            const delivered = yield* handoff.markHandoffDelivered(queued.handoffId, {
              sessionId: "session-confirmed-1",
            });
            assert.equal(delivered.delivered, true);
            assert.equal(delivered.status, "completed");
            assert.equal(delivered.sessionId, "session-confirmed-1");
            assert.equal(delivered.reason, null);
            const completedRow = yield* handoffRow(queued.handoffId);
            assert.equal(completedRow?.status, "completed");
            assert.equal(completedRow?.delivery_status, "delivered");
            assert.isNotNull(completedRow?.delivered_at);
            assert.equal(completedRow?.session_id, "session-confirmed-1");

            // A later user takeover between enqueue and the late retry must never be rolled back.
            const supersededThread = ThreadId.make("thread-queued-superseded");
            const superseded = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: supersededThread,
              messagePosition: 1,
              target: { kind: "existing", botId: existing.bot.botId },
              clientRequestId: "handoff-queued-2",
              notifyBot: () => ({
                status: "pending_delivery",
                actionId: "handoff-action-2",
              }),
            });
            assert.equal(superseded.deliveryStatus, "pending_delivery");
            yield* control.takeOverByUser(sourceEnvironment, supersededThread);
            const late = yield* handoff.markHandoffDelivered(superseded.handoffId);
            assert.equal(late.delivered, false);
            assert.equal(late.status, "pending_delivery");
            assert.equal(late.reason, "binding_version_mismatch");
            assert.equal((yield* handoffRow(superseded.handoffId))?.status, "pending_delivery");
            assert.equal(
              (yield* control.getState(sourceEnvironment, supersededThread)).state,
              "user_taken_over",
            );
          }),
        ),
      ),
  );

  it.effect(
    "rejects the source work thread as the receiving chat and observes a busy source without starting a duplicate turn",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const bots = yield* BotService.BotService;
            const repository = yield* BotRepository.BotRepository;
            const existing = yield* bots.createBotBlank({ name: "Target Bot" });
            const sourceThread = ThreadId.make("thread-source-busy");

            const rejected = yield* Effect.flip(
              handoff.handOffThread({
                sourceEnvironmentId: sourceEnvironment,
                sourceThreadId: sourceThread,
                messagePosition: 1,
                target: { kind: "existing", botId: existing.bot.botId },
                targetChatId: String(sourceThread),
                clientRequestId: "handoff-self-chat",
                notifyBot: async () => "never",
              }),
            );
            assert.equal(rejected._tag, "BotHandoffValidationError");
            if (rejected._tag === "BotHandoffValidationError") {
              assert.equal(rejected.field, "targetChatId");
            }

            const closedSide = yield* bots.openSideChat(existing.bot.botId, "Closed target");
            yield* bots.closeSideChat({ botId: existing.bot.botId, chatId: closedSide.chatId });
            const closedTarget = yield* Effect.flip(
              handoff.handOffThread({
                sourceEnvironmentId: sourceEnvironment,
                sourceThreadId: sourceThread,
                messagePosition: 1,
                target: { kind: "existing", botId: existing.bot.botId },
                targetChatId: closedSide.chatId,
                clientRequestId: "handoff-closed-chat",
                notifyBot: async () => "never",
              }),
            );
            assert.equal(closedTarget._tag, "BotHandoffValidationError");

            const notifications: Array<BotHandoffService.HandoffNotification> = [];
            const chatsBefore = (yield* repository.listChats(existing.bot.botId)).length;
            const busy = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: sourceThread,
              messagePosition: 7,
              target: { kind: "existing", botId: existing.bot.botId },
              targetChatId: existing.homeChat.chatId,
              sourceThreadBusy: true,
              goal: "Observe the in-flight run",
              clientRequestId: "handoff-busy-1",
              notifyBot: async (notification) => {
                notifications.push(notification);
                return "session-busy";
              },
            });
            assert.equal(busy.replayed, false);
            assert.equal(busy.observedExistingRun, true);
            assert.equal(busy.kickoff, "observed_existing_run");
            assert.equal(busy.chatId, existing.homeChat.chatId);
            assert.equal(busy.deliveryStatus, "delivered");
            assert.equal(notifications.length, 1);
            assert.equal(notifications[0]?.observedExistingRun, true);
            assert.equal(notifications[0]?.chatId, existing.homeChat.chatId);
            // No side chat was opened for the explicit target chat.
            assert.equal((yield* repository.listChats(existing.bot.botId)).length, chatsBefore);
            assert.equal((yield* handoffRow(busy.handoffId))?.observed_existing_run, 1);
          }),
        ),
      ),
  );

  it.effect(
    "an empty goal creates no premature item and enters the handoff_no_goal ask-first flow",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const notifications: Array<BotHandoffService.HandoffNotification> = [];
            const blank = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: ThreadId.make("thread-new-blank"),
              messagePosition: 2,
              target: { kind: "new_blank", name: "Ask First Bot" },
              goal: "   ",
              clientRequestId: "handoff-new-blank",
              notifyBot: async (notification) => {
                notifications.push(notification);
                return "session-ask-first";
              },
            });
            assert.equal(blank.itemId, null);
            assert.equal(blank.kickoff, "handoff_no_goal");
            assert.equal(notifications[0]?.goal, null);
            assert.equal(notifications[0]?.itemId, null);
            assert.equal(notifications[0]?.observedExistingRun, false);
            assert.equal((yield* repository.listItems(blank.botId)).length, 0);
            assert.equal(yield* botKickoffSource(blank.botId), "handoff_no_goal");

            const withGoal = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: ThreadId.make("thread-new-goal"),
              messagePosition: 2,
              target: { kind: "new_blank", name: "Goal Bot" },
              goal: "Ship the fix",
              clientRequestId: "handoff-new-goal",
              notifyBot: async () => "session-goal",
            });
            assert.equal(withGoal.kickoff, "handoff_goal");
            assert.isNotNull(withGoal.itemId);
            assert.equal((yield* repository.listItems(withGoal.botId)).length, 1);
            assert.equal(yield* botKickoffSource(withGoal.botId), "handoff_goal");
          }),
        ),
      ),
  );

  it.effect("binds a new_blank bot's Home chat to a ready native thread before notify", () =>
    withTempDir((stateDir) =>
      withHandoff(
        stateDir,
        Effect.gen(function* () {
          const handoff = yield* BotHandoffService.BotHandoffService;
          const repository = yield* BotRepository.BotRepository;
          const result = yield* handoff.handOffThread({
            sourceEnvironmentId: sourceEnvironment,
            sourceThreadId: ThreadId.make("thread-native-home"),
            messagePosition: 1,
            target: { kind: "new_blank", name: "Native Home Bot" },
            goal: "Ship with a bound home",
            clientRequestId: "handoff-native-home",
            notifyBot: async () => "session-native-home",
          });
          assert.equal(result.replayed, false);
          const home = yield* repository.getHomeChat(result.botId);
          assert.equal(home.chatId, result.chatId);
          const binding = yield* chatBindingRow(home.chatId);
          assert.equal(binding?.status, "ready");
          assert.equal(binding?.is_current, 1);
          assert.equal(binding?.environment_id, String(sourceEnvironment));
          assert.isAbove(binding?.thread_id.length ?? 0, 0);
          assert.match(binding?.thread_id ?? "", /^thread:bot-handoff-native-/);

          // A notify failure must not leave the newly created bot without a bound Home thread.
          const failure = flowError(
            yield* Effect.flip(
              handoff.handOffThread({
                sourceEnvironmentId: sourceEnvironment,
                sourceThreadId: ThreadId.make("thread-native-home-notify-fail"),
                messagePosition: 1,
                target: { kind: "new_blank", name: "Notify Fail Native Bot" },
                clientRequestId: "handoff-native-home-notify-fail",
                notifyBot: async () => {
                  throw new Error("notify unavailable");
                },
              }),
            ),
          );
          assert.equal(failure.stage, "notify");
          const database = yield* BotPersistence.BotDatabase;
          const rows = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly bot_id: string; readonly chat_id: string | null }>`
                    SELECT bot_id, chat_id
                    FROM bot_handoffs
                    WHERE handoff_id = ${failure.handoffId}
                    LIMIT 1
                  `,
            ),
          );
          const failedRow = rows[0];
          assert.isDefined(failedRow);
          if (failedRow === undefined || failedRow.chat_id === null) {
            throw new Error("expected the failed handoff to resolve its Home chat");
          }
          const failedHome = yield* repository.getHomeChat(failedRow.bot_id);
          assert.equal(failedHome.chatId, failedRow.chat_id);
          const failedBinding = yield* chatBindingRow(failedHome.chatId);
          assert.equal(failedBinding?.status, "ready");
          assert.equal(failedBinding?.is_current, 1);
          assert.isAbove(failedBinding?.thread_id.length ?? 0, 0);
        }),
        { conversation: true },
      ),
    ),
  );

  it.effect(
    "notifyBot effects keep caller services so the receiving chat becomes ready on this environment",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const bots = yield* BotService.BotService;
            const conversation = yield* Effect.serviceOption(
              BotConversationService.BotConversationService,
            );
            assert.isTrue(Option.isSome(conversation));
            if (Option.isNone(conversation)) return;
            const existing = yield* bots.createBotBlank({ name: "Notify Ready Bot" });
            const notifications: Array<BotHandoffService.HandoffNotification> = [];
            const result = yield* handoff.handOffThread({
              sourceEnvironmentId: sourceEnvironment,
              sourceThreadId: ThreadId.make("thread-notify-ready"),
              messagePosition: 2,
              target: { kind: "existing", botId: existing.bot.botId },
              goal: "Make the receiving chat ready from notify",
              clientRequestId: "handoff-notify-ready",
              notifyBot: (notification) => {
                notifications.push(notification);
                return Effect.gen(function* () {
                  const ready = yield* conversation.value.ensureChatReady(
                    notification.botId,
                    notification.chatId,
                  );
                  assert.equal(ready.locationState, "ready");
                  return "session-notify-ready";
                });
              },
            });
            assert.equal(result.replayed, false);
            assert.equal(result.deliveryStatus, "delivered");
            assert.equal(result.sessionId, "session-notify-ready");
            assert.equal(notifications.length, 1);
            const binding = yield* chatBindingRow(result.chatId);
            assert.equal(binding?.status, "ready");
            assert.equal(binding?.is_current, 1);
            assert.equal(binding?.environment_id, String(sourceEnvironment));
            assert.isAbove(binding?.thread_id.length ?? 0, 0);
            assert.match(binding?.thread_id ?? "", /^thread:bot-handoff-native-/);
          }),
          { conversation: true },
        ),
      ),
  );

  it.effect(
    "a new_blank handoff fails before ownership move or notify when its Home thread cannot launch",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const control = yield* ThreadControlStore.ThreadControlStore;
            const sourceThreadId = ThreadId.make("thread-native-home-launch-fail");
            const before = yield* control.getState(sourceEnvironment, sourceThreadId);
            let notifyCalls = 0;
            const failure = flowError(
              yield* Effect.flip(
                handoff.handOffThread({
                  sourceEnvironmentId: sourceEnvironment,
                  sourceThreadId,
                  messagePosition: 1,
                  target: { kind: "new_blank", name: "Launch Fail Native Bot" },
                  goal: "Do not move the source thread",
                  clientRequestId: "handoff-native-home-launch-fail",
                  notifyBot: async () => {
                    notifyCalls += 1;
                    return "should-not-notify";
                  },
                }),
              ),
            );
            assert.equal(notifyCalls, 0);
            assert.equal(failure.stage, "move");
            const after = yield* control.getState(sourceEnvironment, sourceThreadId);
            assert.equal(after.state, "user_owned");
            assert.equal(after.controlVersion, before.controlVersion);
            const row = yield* handoffRow(failure.handoffId);
            assert.notEqual(row?.status, "completed");
            assert.notEqual(row?.status, "pending_delivery");
          }),
          { conversation: true, failLaunch: true },
        ),
      ),
  );

  it.effect(
    "a dispatch whose target is another environment is cross-machine even from the caller's own worker",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const created = yield* bots.createBotBlank({ name: "Cross Env Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Cross-environment work",
            });
            const attachments = [
              { path: "/tmp/spec.pdf", name: "spec.pdf", mediaType: "application/pdf" },
            ];

            // The origin is this environment while the requested target is the linked peer.
            const blocked = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                botId: bot.botId,
                itemId: item.itemId,
                chatId: home.chatId,
                workerEnvironmentId: workerEnvironment,
                originEnvironmentId: workerEnvironment,
                targetEnvironmentId: sourceEnvironment,
                dispatchId: "dispatch-cross-env-attachments",
                attachments,
                payload: { prompt: "Read the attached spec", attachments },
                botEpoch: bot.activeEpoch,
                idempotencyKey: "dispatch-cross-env-attachments-key",
              }),
            );
            assert.equal(blocked._tag, "BotHandoffCapabilityError");
            if (blocked._tag !== "BotHandoffCapabilityError") return;
            assert.equal(blocked.code, "attachments_unsupported");
            assert.deepEqual(blocked.preservedFiles, attachments);
            assert.equal((yield* handoff.listWorkers({ itemId: item.itemId })).length, 0);

            // Without a reserved thread or a connected remote adapter, the gap is typed, not silent.
            const noThread = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                botId: bot.botId,
                itemId: item.itemId,
                chatId: home.chatId,
                workerEnvironmentId: workerEnvironment,
                originEnvironmentId: workerEnvironment,
                targetEnvironmentId: sourceEnvironment,
                dispatchId: "dispatch-cross-env-no-thread",
                payload: { prompt: "Run remotely" },
                botEpoch: bot.activeEpoch,
                idempotencyKey: "dispatch-cross-env-no-thread-key",
              }),
            );
            assert.equal(noThread._tag, "BotHandoffCapabilityError");
            if (noThread._tag !== "BotHandoffCapabilityError") return;
            assert.equal(noThread.code, "capability_unavailable");
            assert.match(noThread.reason, /remote dispatch adapter/);

            // A same-environment dispatch without a thread also needs a launcher.
            const localNoThread = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                botId: bot.botId,
                itemId: item.itemId,
                chatId: home.chatId,
                workerEnvironmentId: workerEnvironment,
                originEnvironmentId: workerEnvironment,
                dispatchId: "dispatch-local-no-thread",
                payload: { prompt: "Run locally" },
                botEpoch: bot.activeEpoch,
                idempotencyKey: "dispatch-local-no-thread-key",
              }),
            );
            assert.equal(localNoThread._tag, "BotHandoffCapabilityError");
            if (localNoThread._tag !== "BotHandoffCapabilityError") return;
            assert.equal(localNoThread.code, "capability_unavailable");
            assert.match(localNoThread.reason, /thread-launch adapter/);
          }),
        ),
      ),
  );

  it.effect(
    "forwards modelSelection and workspaceStrategy to local and remote worker dispatch adapters",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const created = yield* bots.createBotBlank({ name: "Worker Options Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Forward worker options",
            });
            const modelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
            };
            const workspaceStrategy = {
              type: "worktree" as const,
              baseRef: "main",
              branch: "feature/worker-options",
            };

            const localTargets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            const local = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              dispatchId: "dispatch-options-local",
              projectId: "project-options-local",
              workspaceRoot: "/workspace/options-local",
              modelSelection,
              workspaceStrategy,
              payload: { prompt: "Run locally with worker options" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-options-local-key",
              localLaunchAdapter: async (target) => {
                localTargets.push(target);
                return {
                  ok: true,
                  threadId: ThreadId.make("thread-local-options"),
                  acceptedCommandKey: "local-accepted-options",
                };
              },
            });
            assert.equal(local.dispatchStatus, "launched");
            assert.equal(localTargets.length, 1);
            assert.deepStrictEqual(localTargets[0]?.modelSelection, modelSelection);
            assert.deepStrictEqual(localTargets[0]?.workspaceStrategy, workspaceStrategy);

            const remoteTargets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            const remote = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              originEnvironmentId: sourceEnvironment,
              targetEnvironmentId: workerEnvironment,
              dispatchId: "dispatch-options-remote",
              projectId: "project-options-remote",
              workspaceRoot: "/workspace/options-remote",
              modelSelection,
              workspaceStrategy,
              payload: { prompt: "Run remotely with worker options" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-options-remote-key",
              remoteDispatchAdapter: async (target) => {
                remoteTargets.push(target);
                return {
                  ok: true,
                  threadId: ThreadId.make("thread-remote-options"),
                  acceptedCommandKey: "fwd:accepted-options",
                };
              },
            });
            assert.equal(remote.dispatchStatus, "launched");
            assert.equal(remoteTargets.length, 1);
            assert.deepStrictEqual(remoteTargets[0]?.modelSelection, modelSelection);
            assert.deepStrictEqual(remoteTargets[0]?.workspaceStrategy, workspaceStrategy);
          }),
        ),
      ),
  );

  it.effect(
    "a cross-machine dispatch persists the stable command id and accepted remote keys, never launches twice, and reports the attachment forwarding limit honestly",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const control = yield* ThreadControlStore.ThreadControlStore;

            const createdBot = yield* bots.createBotBlank({ name: "Remote Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Remote worker task",
            });
            const acceptedThread = ThreadId.make("thread-remote-accepted");
            const adapterCalls: Array<BotHandoffService.WorkerDispatchTarget> = [];
            const dispatchInput: BotHandoffService.DispatchWorkerForItemInput = {
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              targetEnvironmentId: workerEnvironment,
              dispatchId: "dispatch-remote-adapter-1",
              projectId: "project-remote",
              workspaceRoot: "/workspace/remote",
              payload: { prompt: "Run the remote task" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-remote-adapter-key-1",
              remoteDispatchAdapter: async (target) => {
                adapterCalls.push(target);
                return {
                  ok: true,
                  threadId: acceptedThread,
                  acceptedCommandKey: "fwd:accepted-command-1",
                  runId: "run-remote-1",
                };
              },
            };
            const dispatched = yield* handoff.dispatchWorkerForItem(dispatchInput);
            assert.equal(dispatched.replayed, false);
            assert.equal(dispatched.dispatchId, "dispatch-remote-adapter-1");
            assert.equal(
              dispatched.commandId,
              "command:bot:worker-dispatch:dispatch-remote-adapter-1",
            );
            assert.equal(dispatched.workerThreadId, acceptedThread);
            assert.equal(dispatched.targetEnvironmentId, workerEnvironment);
            assert.equal(dispatched.dispatchStatus, "launched");
            assert.equal(dispatched.remoteThreadKey, String(acceptedThread));
            assert.equal(dispatched.remoteCommandKey, "fwd:accepted-command-1");
            assert.equal(dispatched.controlVersion, 1);
            assert.equal(adapterCalls.length, 1);
            assert.equal(
              adapterCalls[0]?.commandId,
              "command:bot:worker-dispatch:dispatch-remote-adapter-1",
            );
            assert.equal(adapterCalls[0]?.projectId, "project-remote");
            assert.equal(adapterCalls[0]?.workspaceRoot, "/workspace/remote");
            assert.equal(adapterCalls[0]?.workerThreadId, null);

            const workerState = yield* control.getState(workerEnvironment, acceptedThread);
            assert.equal(workerState.state, "bot_managed");
            assert.equal(workerState.botId, bot.botId);
            assert.equal(workerState.bindingId, dispatched.bindingId);
            assert.equal(workerState.controlVersion, 1);

            const outboxRows = yield* outboxRowsForKey("dispatch-remote-adapter-key-1");
            assert.equal(outboxRows.length, 1);
            assert.equal(outboxRows[0]?.operation_id, "dispatch-remote-adapter-1");
            assert.equal(outboxRows[0]?.step_key, "dispatch");
            assert.equal(outboxRows[0]?.command_id, "fwd:accepted-command-1");
            assert.equal(outboxRows[0]?.target_environment_id, workerEnvironment);
            assert.equal(outboxRows[0]?.target_thread_id, acceptedThread);
            assert.equal(outboxRows[0]?.binding_id, dispatched.bindingId);
            assert.equal(outboxRows[0]?.control_version, 1);
            assert.equal(outboxRows[0]?.status, "completed");

            const links = yield* repository.listItemLinks(item.itemId);
            assert.equal(links.length, 1);
            assert.equal(links[0]?.ref, `${workerEnvironment}:${acceptedThread}`);

            const replay = yield* handoff.dispatchWorkerForItem(dispatchInput);
            assert.equal(replay.replayed, true);
            assert.equal(replay.workerId, dispatched.workerId);
            assert.equal(replay.outboxActionId, dispatched.outboxActionId);
            assert.equal(replay.workerThreadId, acceptedThread);
            assert.equal(replay.remoteThreadKey, String(acceptedThread));
            assert.equal(replay.remoteCommandKey, "fwd:accepted-command-1");
            assert.equal(adapterCalls.length, 1);
            assert.equal((yield* handoff.listWorkers({ itemId: item.itemId })).length, 1);
            assert.equal((yield* outboxRowsForKey("dispatch-remote-adapter-key-1")).length, 1);
            assert.equal(
              (yield* control.getState(workerEnvironment, acceptedThread)).controlVersion,
              1,
            );

            const attachmentItem = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Remote worker with attachments",
            });
            const attachments = [
              { path: "/tmp/spec.pdf", name: "spec.pdf", mediaType: "application/pdf" },
            ];
            let blockedAdapterCalls = 0;
            const blocked = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                botId: bot.botId,
                itemId: attachmentItem.itemId,
                chatId: home.chatId,
                workerEnvironmentId: workerEnvironment,
                targetEnvironmentId: workerEnvironment,
                dispatchId: "dispatch-remote-attachments",
                payload: { prompt: "Read the attached spec", attachments },
                attachments,
                botEpoch: bot.activeEpoch,
                idempotencyKey: "dispatch-remote-attachments-key",
                remoteDispatchAdapter: async () => {
                  blockedAdapterCalls += 1;
                  return {
                    ok: true,
                    threadId: ThreadId.make("should-not-launch"),
                    acceptedCommandKey: "should-not-launch",
                  };
                },
              }),
            );
            assert.equal(blocked._tag, "BotHandoffCapabilityError");
            if (blocked._tag !== "BotHandoffCapabilityError") {
              throw new Error("expected BotHandoffCapabilityError");
            }
            assert.equal(blocked.code, "attachments_unsupported");
            assert.equal(blocked.preservedFiles.length, 1);
            assert.deepStrictEqual(blocked.preservedFiles[0], attachments[0]);
            assert.equal(blockedAdapterCalls, 0);
            assert.equal((yield* handoff.listWorkers({ itemId: attachmentItem.itemId })).length, 0);

            const supported = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: attachmentItem.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              targetEnvironmentId: workerEnvironment,
              dispatchId: "dispatch-remote-attachments-ok",
              payload: { prompt: "Read the attached spec", attachments },
              attachments,
              remoteSupportsAttachments: true,
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-remote-attachments-ok-key",
              remoteDispatchAdapter: async () => ({
                ok: true,
                threadId: ThreadId.make("thread-remote-with-attachments"),
                acceptedCommandKey: "fwd:accepted-attachments",
              }),
            });
            assert.equal(supported.dispatchStatus, "launched");
            const stored = yield* handoff.listWorkers({ itemId: attachmentItem.itemId });
            assert.equal(stored.length, 1);
            assert.deepStrictEqual(stored[0]?.attachments, attachments);
          }),
        ),
      ),
  );

  it.effect(
    "retries a blank dispatch after an unknown outcome with the same dispatch id and command id, then completes registration once",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const control = yield* ThreadControlStore.ThreadControlStore;
            const createdBot = yield* bots.createBotBlank({ name: "Recovery Bot" });
            const bot = createdBot.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Recover lost remote reply",
            });
            const acceptedThread = ThreadId.make("thread-remote-recovered");
            const targets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            let calls = 0;
            const input: BotHandoffService.DispatchWorkerForItemInput = {
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              targetEnvironmentId: workerEnvironment,
              dispatchId: "dispatch-unknown-recovery",
              commandId: "command-unknown-recovery",
              payload: { prompt: "Recover the remote worker" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-unknown-recovery-key",
              remoteDispatchAdapter: async (target) => {
                targets.push(target);
                calls += 1;
                if (calls === 1) {
                  return {
                    ok: false,
                    code: "unknown_outcome",
                    message: "connection dropped after the peer created the thread",
                    retryable: true,
                  };
                }
                return {
                  ok: true,
                  threadId: acceptedThread,
                  acceptedCommandKey: "fwd:recovered-accepted",
                  runId: "run-recovered-remote",
                };
              },
            };

            const lost = yield* Effect.flip(handoff.dispatchWorkerForItem(input));
            assert.equal(lost._tag, "BotHandoffCapabilityError");
            if (lost._tag !== "BotHandoffCapabilityError") return;
            assert.equal(lost.code, "unknown_outcome");
            assert.equal(lost.retryable, true);
            assert.equal(lost.dispatchId, "dispatch-unknown-recovery");
            assert.equal(calls, 1);
            assert.equal(targets.length, 1);
            const firstWorkers = yield* handoff.listWorkers({ itemId: item.itemId });
            assert.equal(firstWorkers.length, 1);
            const firstWorker = firstWorkers[0];
            if (firstWorker === undefined) return;
            assert.equal(firstWorker.dispatchStatus, "unknown_outcome");
            assert.equal(firstWorker.dispatchId, "dispatch-unknown-recovery");
            assert.equal(firstWorker.commandId, "command-unknown-recovery");
            assert.equal(firstWorker.workerThreadId, "");
            assert.equal(firstWorker.remoteCommandKey, null);
            assert.equal((yield* outboxRowsForKey("dispatch-unknown-recovery-key")).length, 0);

            const recovered = yield* handoff.dispatchWorkerForItem(input);
            assert.equal(calls, 2);
            assert.equal(targets.length, 2);
            assert.equal(targets[1]?.dispatchId, "dispatch-unknown-recovery");
            assert.equal(targets[1]?.commandId, "command-unknown-recovery");
            assert.equal(targets[1]?.workerThreadId, null);
            assert.equal(recovered.workerId, firstWorker.workerId);
            assert.equal(recovered.dispatchId, "dispatch-unknown-recovery");
            assert.equal(recovered.commandId, "command-unknown-recovery");
            assert.equal(recovered.workerThreadId, acceptedThread);
            assert.equal(recovered.dispatchStatus, "launched");
            assert.equal(recovered.remoteThreadKey, String(acceptedThread));
            assert.equal(recovered.remoteCommandKey, "fwd:recovered-accepted");
            assert.equal(recovered.replayed, false);

            const workers = yield* handoff.listWorkers({ itemId: item.itemId });
            assert.equal(workers.length, 1);
            assert.equal(workers[0]?.workerId, firstWorker.workerId);
            assert.equal(workers[0]?.dispatchStatus, "launched");
            assert.equal(workers[0]?.remoteRunId, "run-recovered-remote");
            assert.equal(workers[0]?.control.state, "bot_managed");
            assert.equal((yield* repository.listItemLinks(item.itemId)).length, 1);
            const outboxRows = yield* outboxRowsForKey("dispatch-unknown-recovery-key");
            assert.equal(outboxRows.length, 1);
            assert.equal(outboxRows[0]?.command_id, "fwd:recovered-accepted");
            assert.equal(outboxRows[0]?.target_thread_id, acceptedThread);
            assert.equal(outboxRows[0]?.status, "completed");
            assert.equal(
              (yield* control.getState(workerEnvironment, acceptedThread)).state,
              "bot_managed",
            );
          }),
        ),
      ),
  );

  it.effect(
    "retries an adapter-backed known-thread dispatch after unknown_outcome without a pending outbox row",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const created = yield* bots.createBotBlank({ name: "Known Thread Adapter Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Retry a known-thread follow-up",
            });
            const workerThread = ThreadId.make("thread-adapter-known");
            let adapterCalls = 0;
            let promptCalls = 0;
            const input: BotHandoffService.DispatchWorkerForItemInput = {
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              workerThreadId: workerThread,
              dispatchId: "dispatch-known-adapter",
              commandId: "command-known-adapter",
              payload: { prompt: "Follow up on the reserved thread" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-known-adapter-key",
              localLaunchAdapter: () => {
                adapterCalls += 1;
                return {
                  ok: true,
                  threadId: workerThread,
                  deferredPrompt: () => {
                    promptCalls += 1;
                    if (promptCalls === 1) {
                      return Effect.succeed({
                        ok: false,
                        code: "unknown_outcome",
                        message: "prompt reply was lost",
                        retryable: true,
                      });
                    }
                    return Effect.succeed({
                      ok: true,
                      acceptedCommandKey: "accepted-known-adapter",
                      runId: "run-known-adapter",
                    });
                  },
                };
              },
            };

            const lost = yield* Effect.flip(handoff.dispatchWorkerForItem(input));
            assert.equal(lost._tag, "BotHandoffCapabilityError");
            if (lost._tag !== "BotHandoffCapabilityError") return;
            assert.equal(lost.code, "unknown_outcome");
            assert.equal(lost.retryable, true);
            assert.equal(adapterCalls, 1);
            assert.equal(promptCalls, 1);
            assert.equal((yield* outboxRowsForKey(input.idempotencyKey)).length, 0);
            const failedWorkers = yield* handoff.listWorkers({ itemId: item.itemId });
            assert.equal(failedWorkers.length, 1);
            assert.equal(failedWorkers[0]?.dispatchStatus, "unknown_outcome");

            const retried = yield* handoff.dispatchWorkerForItem(input);
            assert.equal(adapterCalls, 2);
            assert.equal(promptCalls, 2);
            assert.equal(retried.replayed, false);
            assert.equal(retried.dispatchStatus, "launched");
            assert.equal(retried.workerId, failedWorkers[0]?.workerId);
            const outboxRows = yield* outboxRowsForKey(input.idempotencyKey);
            assert.equal(outboxRows.length, 1);
            assert.equal(outboxRows[0]?.action_id, retried.outboxActionId);
            assert.equal(outboxRows[0]?.status, "completed");
            assert.equal(outboxRows[0]?.command_id, "accepted-known-adapter");
            assert.equal(outboxRows[0]?.target_thread_id, workerThread);

            const replay = yield* handoff.dispatchWorkerForItem(input);
            assert.equal(replay.replayed, true);
            assert.equal(replay.workerId, retried.workerId);
            assert.equal(replay.outboxActionId, retried.outboxActionId);
            assert.equal(adapterCalls, 2);
          }),
        ),
      ),
  );

  it.effect(
    "retries a blank planned dispatch after a crash with the persisted dispatch and command ids",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const database = yield* BotPersistence.BotDatabase;
            const created = yield* bots.createBotBlank({ name: "Planned Recovery Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Recover a planned worker",
            });
            const acceptedThread = ThreadId.make("thread-planned-recovered");
            const storedAttachments = [
              { path: "/tmp/planned-spec.pdf", name: "spec.pdf", mediaType: "application/pdf" },
            ];
            const storedPayload = { prompt: "Recover the planned launch", attempt: 2 };
            const nowIso = "2026-01-01T00:00:00.000Z";
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`
                    INSERT INTO bot_workers (
                      worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                      worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                      project_id, workspace_root, command_id, command_type, binding_id,
                      outbox_action_id, bot_epoch, control_version, dispatch_status,
                      attachments_json, payload_json, created_at, updated_at
                    ) VALUES (
                      'worker-planned-recovery', 'planned-recovery-key', ${bot.botId},
                      ${item.itemId}, ${home.chatId}, ${home.chatId},
                      ${String(workerEnvironment)}, '', ${String(workerEnvironment)},
                      'dispatch-planned', 'project-planned', '/workspace/planned',
                      'command:planned-persisted', 'bot.worker.dispatch', 'binding-planned',
                      '', 1, 0, 'planned', ${JSON.stringify(storedAttachments)},
                      ${JSON.stringify(storedPayload)}, ${nowIso}, ${nowIso}
                    )
                  `,
              ),
            );
            const targets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            const dispatched = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              targetEnvironmentId: workerEnvironment,
              dispatchId: "dispatch-planned",
              commandId: "command:planned-persisted",
              projectId: "project-planned",
              workspaceRoot: "/workspace/planned",
              attachments: storedAttachments,
              remoteSupportsAttachments: true,
              payload: storedPayload,
              botEpoch: bot.activeEpoch,
              idempotencyKey: "planned-recovery-key",
              remoteDispatchAdapter: async (target) => {
                targets.push(target);
                return {
                  ok: true,
                  threadId: acceptedThread,
                  acceptedCommandKey: "fwd:planned-recovered",
                  runId: "run-planned-recovered",
                };
              },
            });
            assert.equal(targets.length, 1);
            assert.equal(targets[0]?.dispatchId, "dispatch-planned");
            assert.equal(targets[0]?.commandId, "command:planned-persisted");
            assert.equal(targets[0]?.projectId, "project-planned");
            assert.equal(targets[0]?.workspaceRoot, "/workspace/planned");
            assert.deepStrictEqual(targets[0]?.attachments, storedAttachments);
            assert.equal(dispatched.workerId, "worker-planned-recovery");
            assert.equal(dispatched.dispatchStatus, "launched");
            assert.equal(dispatched.workerThreadId, acceptedThread);
            assert.equal(dispatched.remoteCommandKey, "fwd:planned-recovered");
            const outboxRows = yield* outboxRowsForKey("planned-recovery-key");
            assert.equal(outboxRows.length, 1);
            assert.equal(outboxRows[0]?.status, "completed");
            assert.equal(outboxRows[0]?.command_id, "fwd:planned-recovered");
            const workers = yield* handoff.listWorkers({ itemId: item.itemId });
            assert.equal(workers.length, 1);
            assert.equal(workers[0]?.dispatchStatus, "launched");
            assert.equal(workers[0]?.remoteRunId, "run-planned-recovered");
          }),
        ),
      ),
  );

  it.effect(
    "rejects a retry whose project, workspace root or attachments differ from the stored worker request",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const created = yield* bots.createBotBlank({ name: "Conflict Retry Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Guard stored dispatch fields",
            });
            const acceptedThread = ThreadId.make("thread-conflict-retry");
            let adapterCalls = 0;
            const baseInput: BotHandoffService.DispatchWorkerForItemInput = {
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: workerEnvironment,
              targetEnvironmentId: workerEnvironment,
              dispatchId: "dispatch-conflict-retry",
              projectId: "project-stored",
              workspaceRoot: "/workspace/stored",
              attachments: [
                { path: "/tmp/stored.pdf", name: "stored.pdf", mediaType: "application/pdf" },
              ],
              remoteSupportsAttachments: true,
              payload: { prompt: "Keep the stored request" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-conflict-retry-key",
              remoteDispatchAdapter: async () => {
                adapterCalls += 1;
                return {
                  ok: true,
                  threadId: acceptedThread,
                  acceptedCommandKey: "fwd:conflict-retry",
                  runId: "run-conflict-retry",
                };
              },
            };
            const dispatched = yield* handoff.dispatchWorkerForItem(baseInput);
            assert.equal(dispatched.dispatchStatus, "launched");
            assert.equal(adapterCalls, 1);

            const projectConflict = yield* Effect.flip(
              handoff.dispatchWorkerForItem({ ...baseInput, projectId: "project-other" }),
            );
            assert.equal(projectConflict._tag, "BotHandoffConflictError");
            const workspaceConflict = yield* Effect.flip(
              handoff.dispatchWorkerForItem({ ...baseInput, workspaceRoot: "/workspace/other" }),
            );
            assert.equal(workspaceConflict._tag, "BotHandoffConflictError");
            const attachmentsConflict = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                ...baseInput,
                attachments: [{ path: "/tmp/other.pdf", name: "other.pdf" }],
              }),
            );
            assert.equal(attachmentsConflict._tag, "BotHandoffConflictError");
            assert.equal(adapterCalls, 1);
            assert.equal((yield* handoff.listWorkers({ itemId: item.itemId })).length, 1);
            assert.equal((yield* outboxRowsForKey("dispatch-conflict-retry-key")).length, 1);

            // A different provider session (a rebuilt one) and a newer epoch are not part of the
            // request: the same dispatch is still recognised and no second worker appears.
            const rebuilt = yield* handoff.dispatchWorkerForItem({
              ...baseInput,
              idempotencyKey: "dispatch-conflict-retry-key-rebuilt-session",
              botEpoch: bot.activeEpoch + 1,
            });
            assert.equal(rebuilt.replayed, true);
            assert.equal(rebuilt.workerId, dispatched.workerId);
            assert.equal(rebuilt.dispatchId, dispatched.dispatchId);
            assert.equal(adapterCalls, 1);
            assert.equal((yield* handoff.listWorkers({ itemId: item.itemId })).length, 1);

            // A changed payload under the same dispatch id is still a conflict.
            const payloadConflict = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                ...baseInput,
                payload: { prompt: "A different request" },
              }),
            );
            assert.equal(payloadConflict._tag, "BotHandoffConflictError");
          }),
        ),
      ),
  );

  it.effect(
    "resolves explicit, per-bot and caller worker model selections with options and records them",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const created = yield* bots.createBotBlank({ name: "Worker Selection Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Resolve worker model selections",
            });
            const explicitHigh: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "high" }],
            };
            const explicitLow: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model-alt",
              options: [{ id: "reasoningEffort", value: "low" }],
            };
            const botDefault: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "medium" }],
            };
            const callerSelection: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "minimal" }],
            };
            const targets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            const adapter =
              (threadId: string): BotHandoffService.WorkerDispatchAdapter =>
              (target) => {
                targets.push(target);
                return {
                  ok: true,
                  threadId: ThreadId.make(threadId),
                  acceptedCommandKey: `accepted-${threadId}`,
                };
              };
            const dispatch = (
              suffix: string,
              options: {
                readonly modelSelection?: ModelSelection | undefined;
                readonly workerDefaultModelSelection?: ModelSelection | undefined;
                readonly callerModelSelection?: ModelSelection | undefined;
              },
              payload: unknown,
            ) =>
              handoff.dispatchWorkerForItem({
                botId: bot.botId,
                itemId: item.itemId,
                chatId: home.chatId,
                workerEnvironmentId: sourceEnvironment,
                dispatchId: `dispatch-selection-${suffix}`,
                commandId: `command-selection-${suffix}`,
                payload,
                botEpoch: bot.activeEpoch,
                idempotencyKey: `dispatch-selection-key-${suffix}`,
                localLaunchAdapter: adapter(`thread-selection-${suffix}`),
                ...options,
              });

            const explicit = yield* dispatch(
              "explicit",
              {
                modelSelection: explicitHigh,
                workerDefaultModelSelection: botDefault,
                callerModelSelection: callerSelection,
              },
              { prompt: "Explicit selection", effort: "high" },
            );
            const secondExplicit = yield* dispatch(
              "explicit-low",
              { modelSelection: explicitLow },
              { prompt: "Second explicit selection", effort: "low" },
            );
            const defaulted = yield* dispatch(
              "default",
              {
                workerDefaultModelSelection: botDefault,
                callerModelSelection: callerSelection,
              },
              { prompt: "Bot default selection" },
            );
            const inherited = yield* dispatch(
              "caller",
              { callerModelSelection: callerSelection },
              { prompt: "Caller selection" },
            );
            const none = yield* dispatch("none", {}, { prompt: "No selection" });

            assert.deepStrictEqual(targets[0]?.modelSelection, explicitHigh);
            assert.deepStrictEqual(targets[1]?.modelSelection, explicitLow);
            assert.deepStrictEqual(targets[2]?.modelSelection, botDefault);
            assert.deepStrictEqual(targets[3]?.modelSelection, callerSelection);
            assert.isUndefined(targets[4]?.modelSelection);

            const explicitJson = yield* workerPayloadJson(explicit.workerId);
            assert.isDefined(explicitJson);
            const explicitDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              explicitJson ?? "null",
            );
            assert.deepStrictEqual(explicitDecoded.payload, {
              prompt: "Explicit selection",
              effort: "high",
            });
            assert.deepStrictEqual(explicitDecoded.metadata?.requestedModelSelection, explicitHigh);
            assert.deepStrictEqual(explicitDecoded.metadata?.modelSelection, explicitHigh);

            const defaultJson = yield* workerPayloadJson(defaulted.workerId);
            const defaultDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              defaultJson ?? "null",
            );
            assert.isNull(defaultDecoded.metadata?.requestedModelSelection ?? null);
            assert.deepStrictEqual(defaultDecoded.metadata?.modelSelection, botDefault);

            const callerJson = yield* workerPayloadJson(inherited.workerId);
            const callerDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              callerJson ?? "null",
            );
            assert.deepStrictEqual(callerDecoded.metadata?.modelSelection, callerSelection);

            const secondOutboxJson = yield* outboxPayloadJson(secondExplicit.outboxActionId);
            const secondOutboxDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              secondOutboxJson ?? "null",
            );
            assert.deepStrictEqual(secondOutboxDecoded.metadata?.modelSelection, explicitLow);
            assert.deepStrictEqual(secondOutboxDecoded.payload, {
              prompt: "Second explicit selection",
              effort: "low",
            });

            const noneJson = yield* workerPayloadJson(none.workerId);
            const noneDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              noneJson ?? "null",
            );
            assert.isNull(noneDecoded.metadata?.modelSelection ?? null);
          }),
        ),
      ),
  );

  it.effect(
    "reuses the initial resolved worker selection on retries after defaults or caller change",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const created = yield* bots.createBotBlank({ name: "Retry Selection Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Freeze the resolved selection",
            });
            const initialDefault: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "high" }],
            };
            const changedDefault: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model-alt",
              options: [{ id: "reasoningEffort", value: "low" }],
            };
            const targets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            let calls = 0;
            const input: BotHandoffService.DispatchWorkerForItemInput = {
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              dispatchId: "dispatch-retry-selection",
              commandId: "command-retry-selection",
              payload: { prompt: "Retry with the original selection" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-retry-selection-key",
              workerDefaultModelSelection: initialDefault,
              callerModelSelection: changedDefault,
              localLaunchAdapter: async (target) => {
                targets.push(target);
                calls += 1;
                if (calls === 1) {
                  return {
                    ok: false,
                    code: "unknown_outcome",
                    message: "simulated lost launch reply",
                    retryable: true,
                  };
                }
                return {
                  ok: true,
                  threadId: ThreadId.make("thread-retry-selection"),
                  acceptedCommandKey: "accepted-retry-selection",
                };
              },
            };

            const lost = yield* Effect.flip(handoff.dispatchWorkerForItem(input));
            assert.equal(lost._tag, "BotHandoffCapabilityError");
            assert.equal(calls, 1);
            assert.deepStrictEqual(targets[0]?.modelSelection, initialDefault);

            const retried = yield* handoff.dispatchWorkerForItem({
              ...input,
              workerDefaultModelSelection: changedDefault,
              callerModelSelection: initialDefault,
            });
            assert.equal(calls, 2);
            assert.deepStrictEqual(targets[1]?.modelSelection, initialDefault);
            assert.equal(retried.dispatchStatus, "launched");

            const stored = yield* workerPayloadJson(retried.workerId);
            const storedDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              stored ?? "null",
            );
            assert.deepStrictEqual(storedDecoded.metadata?.modelSelection, initialDefault);
            const outbox = yield* outboxPayloadJson(retried.outboxActionId);
            const outboxDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              outbox ?? "null",
            );
            assert.deepStrictEqual(outboxDecoded.metadata?.modelSelection, initialDefault);

            const replay = yield* handoff.dispatchWorkerForItem({
              ...input,
              workerDefaultModelSelection: changedDefault,
              callerModelSelection: changedDefault,
            });
            assert.equal(replay.replayed, true);
            assert.equal(calls, 2);
          }),
        ),
      ),
  );

  it.effect(
    "freezes caller-inherited worker selection and treats explicit selection as request identity",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const created = yield* bots.createBotBlank({ name: "Caller Freeze Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Inherit caller selection once",
            });
            const firstCaller: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "high" }],
            };
            const secondCaller: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "low" }],
            };
            const targets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            let calls = 0;
            const input: BotHandoffService.DispatchWorkerForItemInput = {
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              dispatchId: "dispatch-caller-freeze",
              commandId: "command-caller-freeze",
              payload: { prompt: "Inherit the caller model" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-caller-freeze-key",
              callerModelSelection: firstCaller,
              localLaunchAdapter: async (target) => {
                targets.push(target);
                calls += 1;
                if (calls === 1) {
                  return {
                    ok: false,
                    code: "unknown_outcome",
                    message: "simulated lost reply",
                    retryable: true,
                  };
                }
                return {
                  ok: true,
                  threadId: ThreadId.make("thread-caller-freeze"),
                  acceptedCommandKey: "accepted-caller-freeze",
                };
              },
            };
            yield* Effect.flip(handoff.dispatchWorkerForItem(input));
            const retried = yield* handoff.dispatchWorkerForItem({
              ...input,
              callerModelSelection: secondCaller,
            });
            assert.deepStrictEqual(targets[1]?.modelSelection, firstCaller);
            assert.equal(retried.dispatchStatus, "launched");

            const explicitItem = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Explicit request identity",
            });
            let explicitCalls = 0;
            const explicitInput: BotHandoffService.DispatchWorkerForItemInput = {
              botId: bot.botId,
              itemId: explicitItem.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              dispatchId: "dispatch-explicit-identity",
              commandId: "command-explicit-identity",
              payload: { prompt: "Keep explicit selection identity" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-explicit-identity-key",
              modelSelection: firstCaller,
              localLaunchAdapter: async () => {
                explicitCalls += 1;
                return {
                  ok: true,
                  threadId: ThreadId.make("thread-explicit-identity"),
                  acceptedCommandKey: "accepted-explicit-identity",
                };
              },
            };
            const dispatched = yield* handoff.dispatchWorkerForItem(explicitInput);
            const replay = yield* handoff.dispatchWorkerForItem({
              ...explicitInput,
              modelSelection: firstCaller,
              callerModelSelection: secondCaller,
            });
            assert.equal(replay.replayed, true);
            assert.equal(replay.workerId, dispatched.workerId);
            assert.equal(explicitCalls, 1);
            const changedSelection = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                ...explicitInput,
                modelSelection: secondCaller,
              }),
            );
            assert.equal(changedSelection._tag, "BotHandoffConflictError");
            const droppedSelection = yield* Effect.flip(
              handoff.dispatchWorkerForItem({
                ...explicitInput,
                modelSelection: undefined,
              }),
            );
            assert.equal(droppedSelection._tag, "BotHandoffConflictError");
            assert.equal(explicitCalls, 1);
          }),
        ),
      ),
  );

  it.effect(
    "preserves an existing worker's model on follow-up unless the request overrides it",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const created = yield* bots.createBotBlank({ name: "Follow-up Model Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Follow up on the worker",
            });
            const workerThreadId = ThreadId.make("thread-followup-model");
            const botDefault: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "medium" }],
            };
            const caller: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "minimal" }],
            };
            const override: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "high" }],
            };
            const targets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            const adapter =
              (commandKey: string): BotHandoffService.WorkerDispatchAdapter =>
              (target) => {
                targets.push(target);
                return {
                  ok: true,
                  threadId: workerThreadId,
                  acceptedCommandKey: commandKey,
                };
              };
            const followUp = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              workerThreadId,
              dispatchId: "dispatch-followup-default",
              commandId: "command-followup-default",
              payload: { prompt: "Continue with the worker's own model" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-followup-default-key",
              workerDefaultModelSelection: botDefault,
              callerModelSelection: caller,
              localLaunchAdapter: adapter("accepted-followup-default"),
            });
            assert.isUndefined(targets[0]?.modelSelection);
            const followUpJson = yield* workerPayloadJson(followUp.workerId);
            const followUpDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              followUpJson ?? "null",
            );
            assert.isNull(followUpDecoded.metadata?.modelSelection ?? null);
            assert.isNull(followUpDecoded.metadata?.requestedModelSelection ?? null);
            assert.deepStrictEqual(followUpDecoded.payload, {
              prompt: "Continue with the worker's own model",
            });
            const followUpOutbox = yield* outboxPayloadJson(followUp.outboxActionId);
            const followUpOutboxDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              followUpOutbox ?? "null",
            );
            assert.isNull(followUpOutboxDecoded.metadata?.modelSelection ?? null);

            const explicitFollowUp = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              workerThreadId,
              dispatchId: "dispatch-followup-override",
              commandId: "command-followup-override",
              payload: { prompt: "Switch the worker model explicitly" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-followup-override-key",
              modelSelection: override,
              workerDefaultModelSelection: botDefault,
              callerModelSelection: caller,
              localLaunchAdapter: adapter("accepted-followup-override"),
            });
            assert.deepStrictEqual(targets[1]?.modelSelection, override);
            const overrideJson = yield* workerPayloadJson(explicitFollowUp.workerId);
            const overrideDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              overrideJson ?? "null",
            );
            assert.deepStrictEqual(overrideDecoded.metadata?.requestedModelSelection, override);
            assert.deepStrictEqual(overrideDecoded.metadata?.modelSelection, override);

            const replay = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              workerThreadId,
              dispatchId: "dispatch-followup-default",
              commandId: "command-followup-default",
              payload: { prompt: "Continue with the worker's own model" },
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-followup-default-key",
              workerDefaultModelSelection: override,
              callerModelSelection: override,
              localLaunchAdapter: adapter("should-not-run"),
            });
            assert.equal(replay.replayed, true);
            assert.equal(targets.length, 2);
          }),
        ),
      ),
  );

  it.effect(
    "recovers a partially launched worker's selection and retries legacy rows without metadata",
    () =>
      withTempDir((stateDir) =>
        withHandoff(
          stateDir,
          Effect.gen(function* () {
            const handoff = yield* BotHandoffService.BotHandoffService;
            const repository = yield* BotRepository.BotRepository;
            const bots = yield* BotService.BotService;
            const database = yield* BotPersistence.BotDatabase;
            const created = yield* bots.createBotBlank({ name: "Recovery Selection Bot" });
            const bot = created.bot;
            const home = yield* bots.openOrGetHomeChat(bot.botId);
            const item = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Recover the initial selection",
            });
            const recordedSelection: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "high" }],
            };
            const newDefault: ModelSelection = {
              instanceId: ProviderInstanceId.make("codex"),
              model: "mock-model",
              options: [{ id: "reasoningEffort", value: "low" }],
            };
            const recoveredThreadId = ThreadId.make("thread-partial-selection");
            const storedPayload = { prompt: "Resume the partially launched worker" };
            const nowIso = "2026-01-01T00:00:00.000Z";
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`
                    INSERT INTO bot_workers (
                      worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                      worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                      project_id, workspace_root, command_id, command_type, binding_id,
                      outbox_action_id, bot_epoch, control_version, dispatch_status,
                      attachments_json, payload_json, created_at, updated_at
                    ) VALUES (
                      'worker-partial-selection', 'dispatch-partial-selection-key', ${bot.botId},
                      ${item.itemId}, ${home.chatId}, ${home.chatId},
                      ${String(sourceEnvironment)}, ${String(recoveredThreadId)},
                      ${String(sourceEnvironment)}, 'dispatch-partial-selection', NULL, NULL,
                      'command-partial-selection', 'bot.worker.dispatch', 'binding-partial',
                      '', 1, 0, 'planned', '[]',
                      ${WorkerModelSelection.encodeWorkerDispatchPayload(storedPayload, {
                        version: 1,
                        requestedModelSelection: null,
                        modelSelection: recordedSelection,
                      })},
                      ${nowIso}, ${nowIso}
                    )
                  `,
              ),
            );
            const targets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            const recovered = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: item.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              dispatchId: "dispatch-partial-selection",
              commandId: "command-partial-selection",
              payload: storedPayload,
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-partial-selection-key",
              workerDefaultModelSelection: newDefault,
              callerModelSelection: newDefault,
              localLaunchAdapter: async (target) => {
                targets.push(target);
                return {
                  ok: true,
                  threadId: recoveredThreadId,
                  acceptedCommandKey: "accepted-partial-selection",
                };
              },
            });
            assert.equal(recovered.dispatchStatus, "launched");
            assert.equal(targets[0]?.workerThreadId, recoveredThreadId);
            assert.deepStrictEqual(targets[0]?.modelSelection, recordedSelection);
            assert.deepStrictEqual(targets[0]?.payload, storedPayload);
            const recoveredOutbox = yield* outboxPayloadJson(recovered.outboxActionId);
            const recoveredOutboxDecoded = WorkerModelSelection.decodeWorkerDispatchPayload(
              recoveredOutbox ?? "null",
            );
            assert.deepStrictEqual(
              recoveredOutboxDecoded.metadata?.modelSelection,
              recordedSelection,
            );

            const legacyItem = yield* repository.createItem({
              botId: bot.botId,
              chatId: home.chatId,
              title: "Retry a legacy worker row",
            });
            const legacyPayload = { prompt: "Legacy row recovery" };
            yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`
                    INSERT INTO bot_workers (
                      worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                      worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                      project_id, workspace_root, command_id, command_type, binding_id,
                      outbox_action_id, bot_epoch, control_version, dispatch_status,
                      attachments_json, payload_json, created_at, updated_at
                    ) VALUES (
                      'worker-legacy-selection', 'dispatch-legacy-selection-key', ${bot.botId},
                      ${legacyItem.itemId}, ${home.chatId}, ${home.chatId},
                      ${String(sourceEnvironment)}, '', ${String(sourceEnvironment)},
                      'dispatch-legacy-selection', NULL, NULL, 'command-legacy-selection',
                      'bot.worker.dispatch', 'binding-legacy', '', 1, 0, 'planned', '[]',
                      ${JSON.stringify(legacyPayload)}, ${nowIso}, ${nowIso}
                    )
                  `,
              ),
            );
            const legacyTargets: Array<BotHandoffService.WorkerDispatchTarget> = [];
            const legacyRecovered = yield* handoff.dispatchWorkerForItem({
              botId: bot.botId,
              itemId: legacyItem.itemId,
              chatId: home.chatId,
              workerEnvironmentId: sourceEnvironment,
              dispatchId: "dispatch-legacy-selection",
              commandId: "command-legacy-selection",
              payload: legacyPayload,
              botEpoch: bot.activeEpoch,
              idempotencyKey: "dispatch-legacy-selection-key",
              workerDefaultModelSelection: newDefault,
              callerModelSelection: newDefault,
              localLaunchAdapter: async (target) => {
                legacyTargets.push(target);
                return {
                  ok: true,
                  threadId: ThreadId.make("thread-legacy-selection"),
                  acceptedCommandKey: "accepted-legacy-selection",
                };
              },
            });
            assert.equal(legacyRecovered.dispatchStatus, "launched");
            assert.deepStrictEqual(legacyTargets[0]?.payload, legacyPayload);
            assert.isUndefined(legacyTargets[0]?.modelSelection);
            const legacyWorkers = yield* handoff.listWorkers({ itemId: legacyItem.itemId });
            assert.deepStrictEqual(legacyWorkers[0]?.payload, legacyPayload);
          }),
        ),
      ),
  );
});
