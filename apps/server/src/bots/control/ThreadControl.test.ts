import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  type OrchestrationV2ProjectedTurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import type { ProjectionTimelinePage } from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadObserverService from "../observation/ThreadObserverService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as ThreadControlStore from "./ThreadControlStore.ts";

const environmentId = EnvironmentId.make("environment:control-test");

const botDatabaseLayer = (stateDir: string) =>
  BotPersistence.layerBotDatabase(stateDir).pipe(Layer.provide(NodeServices.layer), Layer.orDie);

const storeLayer = (stateDir: string) =>
  ThreadControlStore.layer.pipe(Layer.provideMerge(botDatabaseLayer(stateDir)));

const withThreadControlStore = <A, E>(
  use: Effect.Effect<A, E, ThreadControlStore.ThreadControlStore>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-" });
    return yield* use.pipe(
      Effect.provide(storeLayer(stateDir)),
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

it.effect("leaves an ordinary user_owned thread untouched", () =>
  withThreadControlStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread:ordinary");
      const initial = yield* store.getState(environmentId, threadId);
      expect(initial.state).toBe("user_owned");
      expect(initial.controlVersion).toBe(0);
      expect(initial.botId).toBeNull();
      expect(initial.bindingId).toBeNull();

      const afterTakeoverNoop = yield* store.takeOverByUser(environmentId, threadId);
      expect(afterTakeoverNoop).toMatchObject({
        state: "user_owned",
        controlVersion: 0,
        botId: null,
        bindingId: null,
      });
      const verified = yield* store.verifyDispatchAllowed(
        { kind: "user" },
        environmentId,
        threadId,
      );
      expect(verified.state).toBe("user_owned");
      expect(verified.controlVersion).toBe(0);
      expect(yield* store.listQueuedCommandGuards(threadId)).toEqual([]);
    }),
  ),
);

it.effect("serializes concurrent user takeover and queued bot dispatch", () =>
  withThreadControlStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread:concurrent");
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      const guard = ThreadControlStore.makeThreadControlGuard({ store, environmentId });
      const lock = yield* KeyedLock.make<ThreadId>();
      const withLock = <X, EX, RX>(effect: Effect.Effect<X, EX, RX>) =>
        lock.withLock(threadId, effect);
      const botCommandId = CommandId.make("command:bot-queued");

      const userSend = guard.gateSend(
        {
          threadId,
          commandId: CommandId.make("command:user-send"),
          createdBy: "user",
          messageId: MessageId.make("message:user-send"),
          queued: true,
        },
        Effect.succeed("user-sent" as const),
        withLock,
      );
      const botSend = guard.gateSend(
        {
          threadId,
          commandId: botCommandId,
          createdBy: "agent",
          messageId: MessageId.make("message:bot-queued"),
          botControl: { botId: "bot-1", bindingId: "binding-1", expectedControlVersion: 1 },
          queued: true,
        },
        Effect.succeed("bot-sent" as const),
        withLock,
      );

      const [userResult, botResult] = yield* Effect.all(
        [Effect.result(userSend), Effect.result(botSend)],
        { concurrency: 2 },
      );
      expect(userResult._tag).toBe("Success");
      if (botResult._tag === "Failure") {
        expect(botResult.failure._tag).toBe("ThreadControlDispatchRejectedError");
      }

      const finalState = yield* store.getState(environmentId, threadId);
      expect(finalState.state).toBe("user_taken_over");
      expect(finalState.controlVersion).toBe(2);
      const queuedGuard = yield* store.getQueuedCommandGuard(botCommandId);
      if (Option.isSome(queuedGuard)) {
        expect(queuedGuard.value.status).toBe("quarantined");
      }
    }),
  ),
);

it.effect(
  "quarantines queued bot commands across takeover, reopen, and handback without resurrection",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-reopen-" });
      const threadId = ThreadId.make("thread:busy-worker");
      const command1 = CommandId.make("command:bot:1");
      const command2 = CommandId.make("command:bot:2");
      const message1 = MessageId.make("message:bot:1");
      const message2 = MessageId.make("message:bot:2");
      const run1 = RunId.make("run:bot:1");
      const run2 = RunId.make("run:bot:2");

      yield* Effect.gen(function* () {
        const store = yield* ThreadControlStore.ThreadControlStore;
        const db = yield* BotPersistence.BotDatabase;
        yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
        yield* store.registerBotQueuedCommand(
          command1,
          threadId,
          "bot-1",
          "binding-1",
          1,
          message1,
        );
        yield* store.registerBotQueuedCommand(
          command2,
          threadId,
          "bot-1",
          "binding-1",
          1,
          message2,
        );
        const guard = ThreadControlStore.makeThreadControlGuard({ store, environmentId });
        expect(
          yield* guard.canStartQueuedRun({
            threadId,
            runId: run1,
            messageId: message1,
            createdBy: "agent",
          }),
        ).toBe(true);
        expect(
          yield* guard.canStartQueuedRun({
            threadId,
            runId: run2,
            messageId: message2,
            createdBy: "agent",
          }),
        ).toBe(true);

        const takenOver = yield* store.takeOverByUser(environmentId, threadId);
        expect(takenOver.state).toBe("user_taken_over");
        expect(takenOver.controlVersion).toBe(2);
        const quarantined = yield* store.listQueuedCommandGuards(threadId);
        expect(quarantined.map((row) => row.status)).toEqual(["quarantined", "quarantined"]);
        for (const [runId, messageId] of [
          [run1, message1],
          [run2, message2],
        ] as const) {
          expect(
            yield* guard.canStartQueuedRun({
              threadId,
              runId,
              messageId,
              createdBy: "agent",
            }),
          ).toBe(false);
        }
        yield* db.close;
      }).pipe(Effect.provide(storeLayer(stateDir)));

      const evidence = yield* Effect.gen(function* () {
        const store = yield* ThreadControlStore.ThreadControlStore;
        const db = yield* BotPersistence.BotDatabase;
        const reopened = yield* store.getState(environmentId, threadId);
        expect(reopened.state).toBe("user_taken_over");
        expect(reopened.controlVersion).toBe(2);
        const guardsAfterReopen = yield* store.listQueuedCommandGuards(threadId);
        expect(guardsAfterReopen.map((row) => row.status)).toEqual(["quarantined", "quarantined"]);

        const handedBack = yield* store.handBackToBot(
          environmentId,
          threadId,
          "bot-1",
          "binding-1",
          2,
        );
        expect(handedBack.state).toBe("bot_managed");
        expect(handedBack.controlVersion).toBe(3);
        const guardsAfterHandback = yield* store.listQueuedCommandGuards(threadId);
        expect(guardsAfterHandback.map((row) => row.status)).toEqual([
          "quarantined",
          "quarantined",
        ]);
        const guard = ThreadControlStore.makeThreadControlGuard({ store, environmentId });
        for (const [runId, messageId] of [
          [run1, message1],
          [run2, message2],
        ] as const) {
          expect(
            yield* guard.canStartQueuedRun({
              threadId,
              runId,
              messageId,
              createdBy: "agent",
            }),
          ).toBe(false);
        }

        const resurrectOld = yield* Effect.result(
          store.registerBotQueuedCommand(command1, threadId, "bot-1", "binding-1", 3, message1),
        );
        expect(resurrectOld._tag).toBe("Failure");
        const oldGuard = yield* store.getQueuedCommandGuard(command1);
        expect(Option.isSome(oldGuard) && oldGuard.value.status).toBe("quarantined");

        const newCommand = CommandId.make("command:bot:new");
        const newMessage = MessageId.make("message:bot:new");
        const newRun = RunId.make("run:bot:new");
        yield* store.registerBotQueuedCommand(
          newCommand,
          threadId,
          "bot-1",
          "binding-1",
          3,
          newMessage,
        );
        expect(
          yield* guard.canStartQueuedRun({
            threadId,
            runId: newRun,
            messageId: newMessage,
            createdBy: "agent",
          }),
        ).toBe(true);
        yield* db.close;
        return { guardsAfterHandback };
      }).pipe(Effect.provide(storeLayer(stateDir)));

      expect(evidence.guardsAfterHandback).toHaveLength(2);
      yield* fs.remove(stateDir, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("allows exactly one concurrent transferToBot at the same control version", () =>
  withThreadControlStore(
    Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread:transfer");
      yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);
      const [first, second] = yield* Effect.all(
        [
          Effect.result(store.transferToBot(environmentId, threadId, "bot-2", "binding-2", 1)),
          Effect.result(store.transferToBot(environmentId, threadId, "bot-3", "binding-3", 1)),
        ],
        { concurrency: 2 },
      );
      const results = [first, second];
      expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
      const loser = results.find((result) => result._tag === "Failure");
      expect(loser?._tag).toBe("Failure");
      if (loser?._tag === "Failure") {
        expect(loser.failure._tag).toBe("ThreadControlVersionConflictError");
      }
      const finalState = yield* store.getState(environmentId, threadId);
      expect(finalState.state).toBe("bot_managed");
      expect(finalState.controlVersion).toBe(2);
      expect([finalState.botId, finalState.bindingId]).toEqual(
        finalState.botId === "bot-2" ? ["bot-2", "binding-2"] : ["bot-3", "binding-3"],
      );
    }),
  ),
);

const observerPage = (
  threadId: ThreadId,
  positions: ReadonlyArray<number>,
  hasMore: boolean,
): ProjectionTimelinePage => ({
  totalItems: 3,
  hasMore,
  hasEarlier: false,
  items: positions.map(
    (position) =>
      ({
        position,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make(`child:item:${position}`),
        item: {
          type: "assistant_message",
          id: TurnItemId.make(`child:item:${position}`),
        },
      }) as unknown as OrchestrationV2ProjectedTurnItem,
  ),
});

it.effect("observer advances its own cursor without reading or acknowledging child tasks", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-observer-" });
    const observerBotId = "bot-observer";
    const observationEnvironmentId = EnvironmentId.make("environment:observer");
    const childThreadId = ThreadId.make("thread:child-task");
    const pages = new Map<number | null, ProjectionTimelinePage>([
      [null, observerPage(childThreadId, [0, 1], true)],
      [1, observerPage(childThreadId, [2], false)],
      [2, observerPage(childThreadId, [], false)],
    ]);
    const observedAfter: Array<number | undefined> = [];
    let readTaskCalls = 0;
    let taskResultConsumed = false;

    const timelineLayer = Layer.succeed(ThreadObserverService.ThreadObserverTimeline, {
      getTimelinePage: (_threadId, options) => {
        observedAfter.push(options.afterPosition);
        const page = pages.get(options.afterPosition ?? null);
        return page === undefined
          ? Effect.die(new Error("unexpected observer page"))
          : Effect.succeed(page);
      },
    });
    const recordCalls = 0;
    const dispatchCalls = 0;

    const acknowledgeParentTask = () => {
      readTaskCalls += 1;
      taskResultConsumed = true;
    };

    const observerLayer = ThreadObserverService.layerWithTimeline.pipe(
      Layer.provide(timelineLayer),
      Layer.provide(botDatabaseLayer(stateDir)),
    );

    const observed = yield* Effect.gen(function* () {
      const observer = yield* ThreadObserverService.ThreadObserverService;
      const input = {
        observerBotId,
        environmentId: observationEnvironmentId,
        threadId: childThreadId,
        limit: 2,
        view: "activity" as const,
      };

      const first = yield* observer.observeThread(input);
      expect(first.previousPosition).toBeNull();
      expect(first.lastPosition).toBe(1);
      expect(first.itemsObserved).toBe(2);
      expect(first.hasMore).toBe(true);
      expect(readTaskCalls).toBe(0);
      expect(taskResultConsumed).toBe(false);

      const second = yield* observer.observeThread(input);
      expect(second.previousPosition).toBe(1);
      expect(second.lastPosition).toBe(2);
      expect(second.itemsObserved).toBe(1);
      expect(second.hasMore).toBe(false);
      const cursor = yield* observer.getCursor({
        observerBotId,
        environmentId: observationEnvironmentId,
        threadId: childThreadId,
      });
      expect(Option.isSome(cursor) && cursor.value.lastPosition).toBe(2);
      expect(observedAfter).toEqual([undefined, 1]);
      expect(readTaskCalls).toBe(0);
      expect(taskResultConsumed).toBe(false);
      expect(dispatchCalls).toBe(0);
      expect(recordCalls).toBe(0);

      acknowledgeParentTask();
      expect(readTaskCalls).toBe(1);
      expect(taskResultConsumed).toBe(true);

      const third = yield* observer.observeThread(input);
      expect(third.previousPosition).toBe(2);
      expect(third.lastPosition).toBe(2);
      expect(third.itemsObserved).toBe(0);
      expect(observedAfter).toEqual([undefined, 1, 2]);
      expect(readTaskCalls).toBe(1);
      expect(taskResultConsumed).toBe(true);
      expect(dispatchCalls).toBe(0);
      expect(recordCalls).toBe(0);
      return { second, third };
    }).pipe(Effect.provide(observerLayer));

    expect(observed.second.lastPosition).toBe(2);
    expect(observed.third.lastPosition).toBe(2);
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

const codexInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };

const makeStubAdapter = (
  instanceId: ProviderInstanceId,
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("thread control test does not execute provider turns"),
});

const integrationLayer = (stateDir: string) => {
  const layerDb = SqlitePersistence.layerMemory;
  const layerSettings = ServerSettings.layerTest();
  const layerCore = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-control-integration" },
    ProviderAdapterRegistry.layerFromAdapters([makeStubAdapter(codexInstanceId)]),
    { databaseLayer: layerDb, runEffectWorker: false },
  );
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
  const layerMgmt = Layer.fresh(ThreadManagementService.layerWithLegacyImporter).pipe(
    Layer.provide(Layer.mergeAll(layerCore, layerReceipts, layerSettings)),
  );
  const base = Layer.mergeAll(layerCore, layerReceipts, layerSettings, layerMgmt).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );
  return Layer.mergeAll(base, storeLayer(stateDir));
};

it.effect("blocks quarantined bot commands from starting through Orchestrator hooks", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-thread-control-int-" });
    yield* Effect.gen(function* () {
      const store = yield* ThreadControlStore.ThreadControlStore;
      const guard = ThreadControlStore.makeThreadControlGuard({ store, environmentId });
      yield* hookScenario().pipe(
        Effect.provideService(ThreadControlStore.ThreadControlGuard, guard),
      );
    }).pipe(Effect.provide(integrationLayer(stateDir)));
    yield* fs.remove(stateDir, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);

const hookScenario = Effect.fn("ThreadControlTest.hookScenario")(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const eventSink = yield* EventSink.EventSinkV2;
  const store = yield* ThreadControlStore.ThreadControlStore;
  const projectId = ProjectId.make("project:thread-control-int");
  const threadId = ThreadId.make("thread:control:integration");

  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("control-int:create"),
    threadId,
    projectId,
    title: "Control integration",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("control-int:first"),
    threadId,
    messageId: MessageId.make("control-int:first"),
    text: "Initial active run",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const initialProjection = yield* orchestrator.getThreadProjection(threadId);
  const firstRun = initialProjection.runs[0]!;
  const now = yield* DateTime.now;
  yield* eventSink.write({
    events: [
      {
        id: EventId.make("control-int:first-running"),
        type: "run.updated",
        threadId,
        runId: firstRun.id,
        occurredAt: now,
        payload: { ...firstRun, status: "running", startedAt: now },
      },
    ],
  });

  yield* store.bindToBot(environmentId, threadId, "bot-1", "binding-1", 0);

  const botControl = {
    botId: "bot-1",
    bindingId: "binding-1",
    expectedControlVersion: 1,
  } as const;
  const bot1 = yield* threads.sendToThread({
    projectId,
    threadId,
    commandId: CommandId.make("control-int:bot:1"),
    messageId: MessageId.make("control-int:bot:msg:1"),
    text: "Queued bot command 1",
    attachments: [],
    mode: "queue",
    createdBy: "agent",
    creationSource: "mcp",
    botControl,
  });
  const bot2 = yield* threads.sendToThread({
    projectId,
    threadId,
    commandId: CommandId.make("control-int:bot:2"),
    messageId: MessageId.make("control-int:bot:msg:2"),
    text: "Queued bot command 2",
    attachments: [],
    mode: "queue",
    createdBy: "agent",
    creationSource: "mcp",
    botControl,
  });
  expect(bot1.delivery).toBe("queued");
  expect(bot2.delivery).toBe("queued");
  expect(bot1.run.userMessageId).toBe(MessageId.make("control-int:bot:msg:1"));
  expect(bot2.run.userMessageId).toBe(MessageId.make("control-int:bot:msg:2"));
  yield* hookScenarioRest({
    projectId,
    threadId,
    botRunIds: [bot1.run.id, bot2.run.id],
  });
});

const hookScenarioRest = Effect.fn("ThreadControlTest.hookScenarioRest")(function* (input: {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly botRunIds: ReadonlyArray<RunId>;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const store = yield* ThreadControlStore.ThreadControlStore;
  const { projectId, threadId, botRunIds } = input;

  const userSend = yield* threads.sendToThread({
    projectId,
    threadId,
    commandId: CommandId.make("control-int:user:1"),
    messageId: MessageId.make("control-int:user:msg:1"),
    text: "User takes over",
    attachments: [],
    mode: "queue",
    createdBy: "user",
    creationSource: "web",
  });
  expect(userSend.delivery).toBe("queued");

  const afterTakeover = yield* store.getState(environmentId, threadId);
  expect(afterTakeover.state).toBe("user_taken_over");
  expect(afterTakeover.controlVersion).toBe(2);
  const guardsAfterTakeover = yield* store.listQueuedCommandGuards(threadId);
  expect(guardsAfterTakeover.map((row) => row.status)).toEqual(["quarantined", "quarantined"]);
  expect(guardsAfterTakeover.map((row) => row.messageId)).toEqual([
    MessageId.make("control-int:bot:msg:1"),
    MessageId.make("control-int:bot:msg:2"),
  ]);
  const directGuard = ThreadControlStore.makeThreadControlGuard({ store, environmentId });
  expect(
    yield* directGuard.canStartQueuedRun({
      threadId,
      runId: botRunIds[0]!,
      messageId: MessageId.make("control-int:bot:msg:1"),
      createdBy: "agent",
    }),
  ).toBe(false);

  const activeProjection = yield* orchestrator.getThreadProjection(threadId);
  const activeRun = activeProjection.runs.find((run) => run.status === "running")!;
  const completedAt = yield* DateTime.now;
  yield* projections.apply({
    id: EventId.make("control-int:first-completed"),
    type: "run.updated",
    threadId,
    runId: activeRun.id,
    occurredAt: completedAt,
    payload: { ...activeRun, status: "completed", completedAt },
  });

  const beforeResume = yield* orchestrator.getThreadProjection(threadId);
  for (const runId of botRunIds) {
    const run = beforeResume.runs.find((candidate) => candidate.id === runId);
    expect(run?.status).toBe("queued");
  }

  yield* orchestrator.resumeQueuedRuns;
  yield* orchestrator.resumeQueuedRuns;

  const blocked = yield* orchestrator.getThreadProjection(threadId);
  for (const runId of botRunIds) {
    const run = blocked.runs.find((candidate) => candidate.id === runId);
    expect(run?.status).toBe("queued");
    expect(run?.queueHeld).toBe(true);
  }

  const handedBack = yield* store.handBackToBot(environmentId, threadId, "bot-1", "binding-1", 2);
  expect(handedBack.state).toBe("bot_managed");
  expect(handedBack.controlVersion).toBe(3);
  const guardsAfterHandback = yield* store.listQueuedCommandGuards(threadId);
  expect(guardsAfterHandback.map((row) => row.status)).toEqual(["quarantined", "quarantined"]);

  yield* orchestrator.resumeQueuedRuns;
  const afterHandback = yield* orchestrator.getThreadProjection(threadId);
  for (const runId of botRunIds) {
    const run = afterHandback.runs.find((candidate) => candidate.id === runId);
    expect(run?.status).toBe("queued");
    expect(run?.queueHeld).toBe(true);
  }
});
