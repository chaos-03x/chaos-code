import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerProvider } from "@t3tools/contracts/server";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProviderRegistryMock from "../../provider/testUtils/providerRegistryMock.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotRunOutcomeService from "../execution/BotRunOutcomeService.ts";
import * as BotGroups from "../groups/BotGroupService.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import * as BotConversationService from "./BotConversationService.ts";
import * as BotService from "./BotService.ts";

const providerInstanceId = ProviderInstanceId.make("codex");
const providerModel = "mock-model";
const provider = Schema.decodeSync(ServerProvider)({
  instanceId: providerInstanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [
    {
      slug: providerModel,
      name: "Mock model",
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
});

interface RaceScript {
  readonly launched: Array<string>;
  readonly deleted: Array<string>;
  onLaunch: (commandId: string) => Effect.Effect<ThreadId>;
}

const makeRaceLayer = (stateDir: string, script: RaceScript) => {
  const database = BotDatabase.layerBotDatabase(stateDir, BotSchema.BOT_FULL_MIGRATIONS).pipe(
    Layer.provide(NodeServices.layer),
  );
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  const botService = BotService.layer.pipe(Layer.provideMerge(repository));
  const launchLayer = Layer.succeed(
    ThreadLaunchService.ThreadLaunchService,
    ThreadLaunchService.ThreadLaunchService.of({
      launch: (
        input: Parameters<ThreadLaunchService.ThreadLaunchService["Service"]["launch"]>[0],
      ) =>
        Effect.gen(function* () {
          script.launched.push(String(input.commandId));
          const threadId = yield* script.onLaunch(String(input.commandId));
          return { threadId, projection: {} as never, resumed: false };
        }),
      checkWorktreeBase: () => Effect.void,
      isNonGitProject: () => Effect.succeed(false),
      childWorktreeRepositories: () => Effect.undefined,
      resolveClientWorkspaceStrategy: () => Effect.succeed({ type: "root" }),
      retryPreparation: () => Effect.die(new Error("unused in race test")),
      prepareRun: () => Effect.void,
    } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
  );
  const foldersLayer = Layer.succeed(
    ManagedProjectFolders.ManagedProjectFolders,
    ManagedProjectFolders.ManagedProjectFolders.of({
      scratchRoot: Effect.succeedSome("/tmp/bot-conversation-race-scratch"),
      settledScratchRoot: Effect.succeedSome("/tmp/bot-conversation-race-scratch"),
      relocateScratchProject: Effect.void,
      ensureScratchProject: Effect.succeed({
        projectId: ProjectId.make("project:bot-conversation-race"),
      }),
      isScratchProject: () => Effect.succeed(true),
      folderForThread: () => Effect.succeedNone,
      namedProjectsRoot: "/tmp/bot-conversation-race-projects",
      createNamedProject: () => Effect.die(new Error("unused in race test")),
    }),
  );
  const threadManagementLayer = Layer.succeed(
    ThreadManagementService.ThreadManagementService,
    ThreadManagementService.ThreadManagementService.of({
      dispatch: (
        command: Parameters<
          ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
        >[0],
      ) =>
        Effect.sync(() => {
          const threadId = "threadId" in command ? String(command.threadId) : "";
          script.deleted.push(`${command.type}:${threadId}`);
          return { sequence: 1, storedEvents: [] };
        }),
    } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
  );
  const localEnvironmentId = EnvironmentId.make("local");
  const conversation = BotConversationService.layer.pipe(
    Layer.provideMerge(botService),
    Layer.provideMerge(repository),
    Layer.provideMerge(database),
    Layer.provideMerge(launchLayer),
    Layer.provideMerge(foldersLayer),
    Layer.provideMerge(threadManagementLayer),
    Layer.provideMerge(ProviderRegistryMock.layer([provider])),
    Layer.provideMerge(
      Layer.succeed(
        ServerEnvironment.ServerEnvironment,
        ServerEnvironment.ServerEnvironment.of({
          getEnvironmentId: Effect.succeed(localEnvironmentId),
          getDescriptor: Effect.succeed({ environmentId: localEnvironmentId } as never),
        }),
      ),
    ),
    Layer.provideMerge(ServerSettings.layerTest({})),
  );
  const groups = BotGroups.layer.pipe(Layer.provideMerge(database));
  const outcomes = BotRunOutcomeService.layer.pipe(Layer.provideMerge(database));
  return Layer.mergeAll(conversation, groups, outcomes);
};

type RaceServices = Layer.Success<ReturnType<typeof makeRaceLayer>>;

const withRaceRuntime = <A, E>(
  use: (script: RaceScript) => Effect.Effect<A, E, RaceServices>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-conversation-race-" });
    const script: RaceScript = {
      launched: [],
      deleted: [],
      onLaunch: () => Effect.sync(() => ThreadId.make(`thread:race-${script.launched.length}`)),
    };
    return yield* use(script).pipe(
      Effect.provide(makeRaceLayer(stateDir, script).pipe(Layer.orDie)),
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
      Effect.provideService(Path.Path, path),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

describe("BotConversationService group topic deletion interleavings", () => {
  it.live("deleting a topic before prepare rejects the chat without recreating its mapping", () =>
    withRaceRuntime((script) =>
      Effect.gen(function* () {
        const conversation = yield* BotConversationService.BotConversationService;
        const groups = yield* BotGroups.BotGroupService;
        const database = yield* BotDatabase.BotDatabase;
        const created = yield* conversation.createBot({ name: "Race bot" });
        const botId = created.bot.botId;
        const launchedBefore = script.launched.length;
        const groupId = "review-group";
        const threadId = "review-topic";
        yield* groups.createGroup({
          id: groupId,
          name: "Room",
          members: [{ botId, handle: "Alice" }],
        });
        yield* groups.newThread({ groupId, id: threadId, title: "Test" });
        yield* groups.sendMessage({
          groupId,
          threadId,
          senderKind: "user",
          text: "@Alice go",
          clientRequestId: "race-msg-1",
        });

        let ineligibleReason: string | null = null;
        let deletedInExecutor = false;
        const driven = yield* groups.drivePendingGroupTurns({
          executor: (turn) =>
            Effect.gen(function* () {
              deletedInExecutor = yield* groups.deleteThread({ groupId, threadId });
              const ensured = yield* conversation
                .ensureGroupChatReady({
                  botId,
                  groupId,
                  groupThreadId: threadId,
                  machineId: turn.turn.machineId,
                  turnId: turn.turn.turnId,
                  generation: turn.turn.generation,
                })
                .pipe(Effect.result);
              if (Result.isFailure(ensured)) {
                if (ensured.failure._tag === "BotGroupChatIneligibleError") {
                  ineligibleReason = ensured.failure.reason;
                }
                return { status: "stopped" as const };
              }
              return { status: "failed" as const, error: "ensure unexpectedly succeeded" };
            }).pipe(Effect.orDie),
        });
        assert.isTrue(deletedInExecutor);
        assert.equal(ineligibleReason, "topic_not_found");
        assert.equal(driven.stopped, 1);
        assert.equal(driven.failed, 0);
        assert.equal(script.launched.length, launchedBefore);

        // Even a caller without turn identity cannot recreate a chat for a deleted topic.
        const direct = yield* conversation
          .ensureGroupChatReady({
            botId,
            groupId,
            groupThreadId: threadId,
            machineId: "local",
          })
          .pipe(Effect.result);
        assert.isTrue(Result.isFailure(direct));
        if (Result.isFailure(direct)) {
          assert.equal(direct.failure._tag, "BotGroupChatIneligibleError");
        }

        const counts = yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              const mappings = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM bot_group_member_chats
                  WHERE group_id = ${groupId}
                `;
              const chats = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM chats WHERE kind = 'group'
                `;
              return {
                mappings: Number(mappings[0]?.count ?? 0),
                chats: Number(chats[0]?.count ?? 0),
              };
            }),
          ),
        );
        assert.deepEqual(counts, { mappings: 0, chats: 0 });
        assert.equal(script.launched.length, launchedBefore);
      }),
    ),
  );

  it.live(
    "deleting a topic during launch rejects the binding, removes only own rows, and compensates the new thread",
    () =>
      withRaceRuntime((script) =>
        Effect.gen(function* () {
          const conversation = yield* BotConversationService.BotConversationService;
          const groups = yield* BotGroups.BotGroupService;
          const database = yield* BotDatabase.BotDatabase;
          const created = yield* conversation.createBot({ name: "Bind race bot" });
          const botId = created.bot.botId;
          const groupId = "bind-group";
          const threadId = "bind-topic";
          const keptThreadId = "keep-topic";
          yield* groups.createGroup({
            id: groupId,
            name: "Room",
            members: [{ botId, handle: "Alice" }],
          });
          yield* groups.newThread({ groupId, id: threadId, title: "Race" });
          yield* groups.newThread({ groupId, id: keptThreadId, title: "Keep" });
          const kept = yield* conversation.ensureGroupChatReady({
            botId,
            groupId,
            groupThreadId: keptThreadId,
            machineId: "local",
          });
          assert.equal(kept.locationState, "ready");
          yield* groups.sendMessage({
            groupId,
            threadId,
            senderKind: "user",
            text: "@Alice go",
            clientRequestId: "bind-msg-1",
          });
          const state = yield* groups.getTurnState(groupId, threadId);
          const turn = state.activeTurns[0];
          assert.isDefined(turn);
          if (turn === undefined) return;

          let launchThreadId = "";
          script.onLaunch = () =>
            Effect.gen(function* () {
              launchThreadId = `thread:bind-race-${script.launched.length}`;
              yield* groups.deleteThread({ groupId, threadId });
              return ThreadId.make(launchThreadId);
            }).pipe(Effect.orDie);
          const ensured = yield* conversation
            .ensureGroupChatReady({
              botId,
              groupId,
              groupThreadId: threadId,
              machineId: turn.machineId,
              turnId: turn.turnId,
              generation: turn.generation,
            })
            .pipe(Effect.result);
          assert.isTrue(Result.isFailure(ensured));
          if (Result.isFailure(ensured)) {
            assert.equal(ensured.failure._tag, "BotGroupChatIneligibleError");
            if (ensured.failure._tag === "BotGroupChatIneligibleError") {
              assert.equal(ensured.failure.reason, "topic_not_found");
            }
          }
          assert.isTrue(launchThreadId.length > 0);
          assert.include(script.deleted, `thread.delete:${launchThreadId}`);

          const counts = yield* database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                const raceMappings = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM bot_group_member_chats
                  WHERE group_id = ${groupId} AND group_thread_id = ${threadId}
                `;
                const keptMappings = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM bot_group_member_chats
                  WHERE group_id = ${groupId} AND group_thread_id = ${keptThreadId}
                `;
                const bindings = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM chat_bindings
                  WHERE thread_id = ${launchThreadId}
                `;
                const groupChats = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM chats WHERE kind = 'group'
                `;
                return {
                  raceMappings: Number(raceMappings[0]?.count ?? 0),
                  keptMappings: Number(keptMappings[0]?.count ?? 0),
                  bindings: Number(bindings[0]?.count ?? 0),
                  groupChats: Number(groupChats[0]?.count ?? 0),
                };
              }),
            ),
          );
          assert.deepEqual(counts, {
            raceMappings: 0,
            keptMappings: 1,
            bindings: 0,
            groupChats: 1,
          });
          const keptAfter = yield* conversation.getChatView(kept.chat.chatId);
          assert.equal(keptAfter.locationState, "ready");
          assert.isNull(
            yield* conversation.getGroupChatView({
              botId,
              groupId,
              groupThreadId: threadId,
              machineId: "local",
            }),
          );
        }),
      ),
  );

  it.live(
    "deleting a topic after send converges to stopped and keeps the original outcome key",
    () =>
      withRaceRuntime((script) =>
        Effect.gen(function* () {
          const conversation = yield* BotConversationService.BotConversationService;
          const groups = yield* BotGroups.BotGroupService;
          const runOutcomes = yield* BotRunOutcomeService.BotRunOutcomeService;
          const database = yield* BotDatabase.BotDatabase;
          const created = yield* conversation.createBot({ name: "Send race bot" });
          const botId = created.bot.botId;
          const groupId = "send-group";
          const threadId = "send-topic";
          yield* groups.createGroup({
            id: groupId,
            name: "Room",
            members: [{ botId, handle: "Alice" }],
          });
          yield* groups.newThread({ groupId, id: threadId, title: "Send" });
          yield* groups.sendMessage({
            groupId,
            threadId,
            senderKind: "user",
            text: "@Alice go",
            clientRequestId: "send-msg-1",
          });

          let sentCommandId: string | null = null;
          let sentThreadId: string | null = null;
          let commandId: string | null = null;
          const driven = yield* groups.drivePendingGroupTurns({
            executor: (turn) =>
              Effect.gen(function* () {
                const ensured = yield* conversation.ensureGroupChatReady({
                  botId,
                  groupId,
                  groupThreadId: threadId,
                  machineId: turn.turn.machineId,
                  turnId: turn.turn.turnId,
                  generation: turn.turn.generation,
                });
                assert.equal(ensured.locationState, "ready");
                const nativeThreadId = String(ensured.threadId);
                sentThreadId = nativeThreadId;
                sentCommandId = `bot-group-turn:${turn.turn.turnId}`;
                commandId = sentCommandId;
                // Simulate the send committing, then the topic being deleted before the
                // driver records its dispatched status. The outcome row keeps the original
                // command id and is interrupted by the delete transaction.
                yield* runOutcomes.registerPending({
                  botId,
                  environmentId: "local",
                  threadId: nativeThreadId,
                  commandId: sentCommandId,
                  consumerKind: "group",
                  consumerRef: {
                    groupId,
                    threadId,
                    turnId: turn.turn.turnId,
                    botId: turn.turn.botId,
                    machineId: turn.turn.machineId,
                    generation: turn.turn.generation,
                  },
                  userMessageId: `bot-group-turn-message:${turn.turn.turnId}`,
                  runId: null,
                });
                assert.isTrue(yield* groups.deleteThread({ groupId, threadId }));
                return {
                  status: "dispatched_async" as const,
                  threadId: nativeThreadId,
                  runId: "run-send-race",
                  environmentId: "local",
                };
              }).pipe(Effect.orDie),
          });
          assert.equal(driven.stopped, 1);
          assert.equal(driven.failed, 0);
          assert.equal(driven.dispatched, 0);
          assert.isNotNull(sentCommandId);
          assert.isNotNull(sentThreadId);
          assert.isNotNull(commandId);
          if (commandId === null || sentThreadId === null) return;
          // The already-sent native command is not undone by deleting the topic mapping.
          assert.notInclude(script.deleted, `thread.delete:${sentThreadId}`);
          const outcome = yield* runOutcomes.getByCommand(commandId, "group");
          assert.isNotNull(outcome);
          assert.equal(outcome?.commandId, commandId);
          assert.equal(outcome?.resultState, "interrupted");
          assert.equal(outcome?.errorCode, "topic_deleted");
          assert.equal(outcome?.resultRevision, 1);
          const outcomeRows = yield* database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly count: number }>`
                SELECT COUNT(*) AS count FROM bot_run_outcomes
                WHERE command_id = ${commandId} AND consumer_kind = 'group'
              `,
            ),
          );
          assert.equal(Number(outcomeRows[0]?.count ?? 0), 1);

          const again = yield* groups.drivePendingGroupTurns({
            executor: () => Effect.die(new Error("deleted topic must not be dispatched again")),
            checkDispatchedTurn: () =>
              Effect.die(new Error("deleted topic must not be reconciled again")),
          });
          assert.equal(again.scanned, 0);
          assert.equal(again.failed, 0);
        }),
      ),
  );

  it.live(
    "deleting a topic before reply settlement converges to stopped and a sibling room completes",
    () =>
      withRaceRuntime((script) =>
        Effect.gen(function* () {
          const conversation = yield* BotConversationService.BotConversationService;
          const groups = yield* BotGroups.BotGroupService;
          const created = yield* conversation.createBot({ name: "Sibling race bot" });
          const botId = created.bot.botId;
          const groupA = "group-a";
          const groupB = "group-b";
          const threadA = "topic-a";
          const threadB = "topic-b";
          for (const [groupId, threadId] of [
            [groupA, threadA],
            [groupB, threadB],
          ] as const) {
            yield* groups.createGroup({
              id: groupId,
              name: groupId,
              members: [{ botId, handle: "Alice" }],
            });
            yield* groups.newThread({ groupId, id: threadId, title: `Topic ${groupId}` });
            yield* groups.sendMessage({
              groupId,
              threadId,
              senderKind: "user",
              text: "@Alice go",
              clientRequestId: `sib-msg-${groupId}`,
            });
          }

          // Dispatch both turns to native threads so they are reconciled on the next pass.
          const first = yield* groups.drivePendingGroupTurns({
            executor: (turn) =>
              Effect.gen(function* () {
                const ensured = yield* conversation.ensureGroupChatReady({
                  botId,
                  groupId: turn.group.id,
                  groupThreadId: turn.threadId ?? "",
                  machineId: turn.turn.machineId,
                  turnId: turn.turn.turnId,
                  generation: turn.turn.generation,
                });
                const nativeThreadId = String(ensured.threadId);
                return {
                  status: "dispatched_async" as const,
                  threadId: nativeThreadId,
                  runId: `run-${turn.group.id}`,
                  environmentId: "local",
                };
              }).pipe(Effect.orDie),
          });
          assert.equal(first.dispatched, 2);
          assert.equal(first.failed, 0);

          const second = yield* groups.drivePendingGroupTurns({
            checkDispatchedTurn: (turn) =>
              Effect.gen(function* () {
                if (turn.group.id === groupA) {
                  assert.isTrue(yield* groups.deleteThread({ groupId: groupA, threadId: threadA }));
                  return { status: "completed" as const, text: "late reply" };
                }
                return { status: "completed" as const, text: "sibling reply" };
              }).pipe(Effect.orDie),
          });
          assert.equal(second.stopped, 1);
          assert.equal(second.replied, 1);
          assert.equal(second.failed, 0);

          const topicA = yield* groups.listThreads(groupA);
          assert.lengthOf(topicA, 0);
          const messagesA = yield* groups.listMessages(groupA, threadA);
          assert.lengthOf(messagesA, 0);
          const messagesB = yield* groups.listMessages(groupB, threadB);
          assert.deepEqual(
            messagesB.map((message) => message.text),
            ["@Alice go", "sibling reply"],
          );
          assert.isTrue(script.deleted.length === 0);
        }),
      ),
  );

  it.live(
    "a quiet result after its topic deletion settles stopped while a sibling room answers",
    () =>
      withRaceRuntime(() =>
        Effect.gen(function* () {
          const conversation = yield* BotConversationService.BotConversationService;
          const groups = yield* BotGroups.BotGroupService;
          const created = yield* conversation.createBot({ name: "Quiet race bot" });
          const botId = created.bot.botId;
          const groupA = "quiet-group-a";
          const groupB = "quiet-group-b";
          const threadA = "quiet-topic-a";
          const threadB = "quiet-topic-b";
          for (const [groupId, threadId] of [
            [groupA, threadA],
            [groupB, threadB],
          ] as const) {
            yield* groups.createGroup({
              id: groupId,
              name: groupId,
              members: [{ botId, handle: "Alice" }],
            });
            yield* groups.newThread({ groupId, id: threadId, title: `Topic ${groupId}` });
            yield* groups.sendMessage({
              groupId,
              threadId,
              senderKind: "user",
              text: "@Alice go",
              clientRequestId: `quiet-msg-${groupId}`,
            });
          }
          const driven = yield* groups.drivePendingGroupTurns({
            executor: (turn) =>
              Effect.gen(function* () {
                if (turn.group.id === groupA) {
                  assert.isTrue(yield* groups.deleteThread({ groupId: groupA, threadId: threadA }));
                  return { status: "quiet" as const };
                }
                return { status: "replied" as const, text: "sibling reply" };
              }).pipe(Effect.orDie),
          });
          assert.equal(driven.stopped, 1);
          assert.equal(driven.replied, 1);
          assert.equal(driven.failed, 0);
          const messagesB = yield* groups.listMessages(groupB, threadB);
          assert.deepEqual(
            messagesB.map((message) => message.text),
            ["@Alice go", "sibling reply"],
          );
        }),
      ),
  );
});
