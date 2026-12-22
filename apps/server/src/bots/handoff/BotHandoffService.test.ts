import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotHandoffService from "./BotHandoffService.ts";

type HarnessServices =
  | BotHandoffService.BotHandoffService
  | BotService.BotService
  | BotRepository.BotRepository
  | ThreadControlStore.ThreadControlStore
  | BotPersistence.BotDatabase;

const harnessLayer = (stateDir: string) => {
  const database = BotPersistence.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
  );
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  const botService = BotService.layer.pipe(Layer.provideMerge(repository));
  const threadControl = ThreadControlStore.layer.pipe(Layer.provideMerge(repository));
  return BotHandoffService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(botService, threadControl)),
  );
};

const withHandoff = <A, E>(stateDir: string, use: Effect.Effect<A, E, HarnessServices>) =>
  use.pipe(Effect.provide(harnessLayer(stateDir)));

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

const sourceEnvironment = EnvironmentId.make("env-source");
const workerEnvironment = EnvironmentId.make("env-remote-worker");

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

const flowError = (error: BotHandoffService.BotHandoffServiceError) => {
  assert.equal(error._tag, "BotHandoffFlowError");
  if (error._tag !== "BotHandoffFlowError") throw new Error("expected BotHandoffFlowError");
  return error;
};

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
            const secondComments = yield* repository.listItemComments(item.itemId);
            assert.equal(secondComments.length, 2);
            const bodies = secondComments.map((comment) => comment.body);
            assert.include(bodies, "Found the failing test");
            assert.include(bodies, "Evidence after the side chat closed");
          }),
        ),
      ),
  );
});
