import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as BotUpstreamHooks from "../bots/runtime/BotUpstreamHooks.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const environmentId = EnvironmentId.make("env-bot-hooks-test");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };
const now = DateTime.makeUnsafe(0);

const idleAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: providerInstanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("Bot hook tests do not open provider sessions."),
};

const supportLayer = (hook: BotUpstreamHooks.BotTurnContextHook["Service"]) =>
  Layer.mergeAll(
    Layer.succeed(BotUpstreamHooks.BotTurnContextHook, hook),
    Layer.succeed(
      ServerEnvironment.ServerEnvironment,
      ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(environmentId),
        getDescriptor: Effect.succeed({ environmentId } as never),
      }),
    ),
  );

const hookLayer = (hook: BotUpstreamHooks.BotTurnContextHook["Service"]) =>
  ProviderReplayHarness.layerWithRegistry(
    { name: "bot-hooks" },
    ProviderAdapterRegistry.layerSingle(idleAdapter),
    { runEffectWorker: false },
  ).pipe(Layer.provideMerge(supportLayer(hook)));

const threadOf = (threadId: ThreadId): OrchestrationV2AppThread => ({
  id: threadId,
  projectId: ProjectId.make("project:bot-hooks"),
  title: `Thread ${threadId}`,
  providerInstanceId,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const runOf = (
  threadId: ThreadId,
  runId: RunId,
  messageId: MessageId,
  status: OrchestrationV2Run["status"] = "completed",
): OrchestrationV2Run => ({
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId,
  modelSelection,
  providerThreadId: null,
  userMessageId: messageId,
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
});

const terminalEvents = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly userText: string | null;
  readonly assistantText: string | null;
  readonly runStatus?: OrchestrationV2Run["status"];
  readonly userCreatedBy?: "user" | "agent" | "system";
}): ReadonlyArray<OrchestrationV2DomainEvent> => {
  const events: Array<OrchestrationV2DomainEvent> = [
    {
      id: EventId.make(`event:${input.threadId}:created`),
      type: "thread.created",
      threadId: input.threadId,
      occurredAt: now,
      payload: threadOf(input.threadId),
    },
  ];
  if (input.userText !== null) {
    events.push({
      id: EventId.make(`event:${input.threadId}:message`),
      type: "message.updated",
      threadId: input.threadId,
      runId: input.runId,
      occurredAt: now,
      payload: {
        id: input.messageId,
        threadId: input.threadId,
        runId: input.runId,
        nodeId: null,
        role: "user",
        text: input.userText,
        attachments: [],
        streaming: false,
        createdBy: input.userCreatedBy ?? "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
      },
    });
  }
  if (input.assistantText !== null) {
    events.push({
      id: EventId.make(`event:${input.threadId}:assistant`),
      type: "turn-item.updated",
      threadId: input.threadId,
      runId: input.runId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(`item:${input.threadId}:assistant`),
        threadId: input.threadId,
        runId: input.runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "assistant_message",
        phase: "final_answer",
        messageId: MessageId.make(`message:${input.threadId}:assistant`),
        text: input.assistantText,
        streaming: false,
      },
    });
  }
  events.push({
    id: EventId.make(`event:${input.threadId}:run`),
    type: "run.updated",
    threadId: input.threadId,
    runId: input.runId,
    occurredAt: now,
    payload: runOf(input.threadId, input.runId, input.messageId, input.runStatus),
  });
  return events;
};

const baseHook = (overrides: {
  readonly onTurnCompleted?: BotUpstreamHooks.BotTurnContextHook["Service"]["onTurnCompleted"];
  readonly isBotThread?: BotUpstreamHooks.BotTurnContextHook["Service"]["isBotThread"];
}): BotUpstreamHooks.BotTurnContextHook["Service"] =>
  BotUpstreamHooks.BotTurnContextHook.of({
    resolveTurnContext: () => Effect.succeed(null),
    onTurnContextDelivered: () => Effect.void,
    ...(overrides.onTurnCompleted === undefined
      ? {}
      : { onTurnCompleted: overrides.onTurnCompleted }),
    ...(overrides.isBotThread === undefined ? {} : { isBotThread: overrides.isBotThread }),
  });

it.effect("a NO_REPLY reply does not count as a bot assistant reply", () =>
  Effect.gen(function* () {
    const completed = yield* Queue.unbounded<BotUpstreamHooks.BotTurnCompletedInput>();
    const hook = baseHook({
      onTurnCompleted: (input) => Queue.offer(completed, input).pipe(Effect.asVoid),
    });
    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const quietThread = ThreadId.make("thread:bot-quiet");
      const quietRun = RunId.make("run:bot-quiet");
      yield* sink.write({
        events: terminalEvents({
          threadId: quietThread,
          runId: quietRun,
          messageId: MessageId.make("message:bot-quiet"),
          userText: "Anything to report?",
          assistantText: "NO_REPLY",
        }),
      });
      const quiet = yield* Queue.take(completed);
      assert.equal(quiet.threadId, quietThread);
      assert.equal(quiet.runId, quietRun);
      assert.isTrue(quiet.ownerTurn);
      assert.isFalse(quiet.hasAssistantReply);

      const substantiveThread = ThreadId.make("thread:bot-substantive");
      const substantiveRun = RunId.make("run:bot-substantive");
      yield* sink.write({
        events: terminalEvents({
          threadId: substantiveThread,
          runId: substantiveRun,
          messageId: MessageId.make("message:bot-substantive"),
          userText: "Anything to report?",
          assistantText: "Shipped the fix.",
        }),
      });
      const substantive = yield* Queue.take(completed);
      assert.equal(substantive.threadId, substantiveThread);
      assert.equal(substantive.runId, substantiveRun);
      assert.isTrue(substantive.ownerTurn);
      assert.isTrue(substantive.hasAssistantReply);
    }).pipe(Effect.provide(hookLayer(hook)), Effect.scoped);
  }),
);

it.effect(
  "first-run owner turns use canonical slash detection and fail closed without a message",
  () =>
    Effect.gen(function* () {
      const completed = yield* Queue.unbounded<BotUpstreamHooks.BotTurnCompletedInput>();
      const hook = baseHook({
        onTurnCompleted: (input) => Queue.offer(completed, input).pipe(Effect.asVoid),
      });
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const clearThread = ThreadId.make("thread:bot-clear");
        yield* sink.write({
          events: terminalEvents({
            threadId: clearThread,
            runId: RunId.make("run:bot-clear"),
            messageId: MessageId.make("message:bot-clear"),
            userText: "/clear",
            assistantText: "Cleared.",
          }),
        });
        const slashCompletion = yield* Queue.take(completed);
        assert.equal(slashCompletion.threadId, clearThread);
        assert.isFalse(slashCompletion.ownerTurn);
        assert.isTrue(slashCompletion.hasAssistantReply);

        const pathThread = ThreadId.make("thread:bot-path");
        const pathRun = RunId.make("run:bot-path");
        yield* sink.write({
          events: terminalEvents({
            threadId: pathThread,
            runId: pathRun,
            messageId: MessageId.make("message:bot-path"),
            userText: "/Users/me/repo fix this",
            assistantText: "Fixed.",
          }),
        });
        const pathCompletion = yield* Queue.take(completed);
        assert.equal(pathCompletion.threadId, pathThread);
        assert.equal(pathCompletion.runId, pathRun);
        assert.isTrue(pathCompletion.ownerTurn);
        assert.isTrue(pathCompletion.hasAssistantReply);

        const missingMessageThread = ThreadId.make("thread:bot-missing-message");
        yield* sink.write({
          events: terminalEvents({
            threadId: missingMessageThread,
            runId: RunId.make("run:bot-missing-message"),
            messageId: MessageId.make("message:bot-missing-message"),
            userText: null,
            assistantText: "No user message.",
          }),
        });
        const missingCompletion = yield* Queue.take(completed);
        assert.equal(missingCompletion.threadId, missingMessageThread);
        assert.isFalse(missingCompletion.ownerTurn);
        assert.equal(yield* Queue.size(completed), 0);
      }).pipe(Effect.provide(hookLayer(hook)), Effect.scoped);
    }),
);

it.effect(
  "agent-created and failed bot runs still reach onTurnCompleted with ownerTurn false",
  () =>
    Effect.gen(function* () {
      const completed = yield* Queue.unbounded<BotUpstreamHooks.BotTurnCompletedInput>();
      const hook = baseHook({
        onTurnCompleted: (input) => Queue.offer(completed, input).pipe(Effect.asVoid),
      });
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const agentThread = ThreadId.make("thread:bot-agent-run");
        yield* sink.write({
          events: terminalEvents({
            threadId: agentThread,
            runId: RunId.make("run:bot-agent"),
            messageId: MessageId.make("message:bot-agent"),
            userText: "Automation prompt",
            userCreatedBy: "agent",
            assistantText: "Agent finished.",
          }),
        });
        const agentCompletion = yield* Queue.take(completed);
        assert.equal(agentCompletion.threadId, agentThread);
        assert.equal(agentCompletion.status, "completed");
        assert.isFalse(agentCompletion.ownerTurn);
        assert.isTrue(agentCompletion.hasAssistantReply);

        const failedThread = ThreadId.make("thread:bot-failed-run");
        yield* sink.write({
          events: terminalEvents({
            threadId: failedThread,
            runId: RunId.make("run:bot-failed"),
            messageId: MessageId.make("message:bot-failed"),
            userText: "Owner prompt",
            assistantText: null,
            runStatus: "failed",
          }),
        });
        const failedCompletion = yield* Queue.take(completed);
        assert.equal(failedCompletion.threadId, failedThread);
        assert.equal(failedCompletion.status, "failed");
        assert.isFalse(failedCompletion.ownerTurn);
        assert.isFalse(failedCompletion.hasAssistantReply);
        assert.equal(yield* Queue.size(completed), 0);
      }).pipe(Effect.provide(hookLayer(hook)), Effect.scoped);
    }),
);

it.effect("non-bot terminal runs skip thread-record reads and bot hooks", () =>
  Effect.gen(function* () {
    const botReads: Array<ThreadId> = [];
    const completed = yield* Queue.unbounded<BotUpstreamHooks.BotTurnCompletedInput>();
    const botThreadId = ThreadId.make("thread:bot-terminal");
    const ordinaryThreadId = ThreadId.make("thread:ordinary-terminal");
    const hook = baseHook({
      onTurnCompleted: (input) => Queue.offer(completed, input).pipe(Effect.asVoid),
      isBotThread: ({ threadId }) => Effect.succeed(threadId === botThreadId),
    });
    const layer = ProviderReplayHarness.layerWithRegistry(
      { name: "bot-hooks-reads" },
      ProviderAdapterRegistry.layerSingle(idleAdapter),
      {
        runEffectWorker: false,
        wrapProjectionStore: (store): ProjectionStore.ProjectionStoreV2Shape => ({
          ...store,
          getThreadRecords: (threadId, sections, filter) => {
            const fields: ReadonlyArray<string> = sections;
            if (
              fields.includes("messages") &&
              fields.includes("turnItems") &&
              (filter?.turnItemTypes?.includes("assistant_message") ?? false)
            ) {
              botReads.push(threadId);
            }
            return store.getThreadRecords(threadId, sections, filter);
          },
        }),
      },
    ).pipe(Layer.provideMerge(supportLayer(hook)));

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: terminalEvents({
          threadId: ordinaryThreadId,
          runId: RunId.make("run:ordinary-terminal"),
          messageId: MessageId.make("message:ordinary-terminal"),
          userText: "Hello",
          assistantText: "Hi",
        }),
      });
      yield* sink.write({
        events: terminalEvents({
          threadId: botThreadId,
          runId: RunId.make("run:bot-terminal"),
          messageId: MessageId.make("message:bot-terminal"),
          userText: "Hello",
          assistantText: "Hi",
        }),
      });
      const completion = yield* Queue.take(completed);
      assert.equal(completion.threadId, botThreadId);
      assert.equal(yield* Queue.size(completed), 0);
      assert.deepEqual(botReads, [botThreadId]);
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);
