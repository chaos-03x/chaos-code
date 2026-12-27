import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as BotPersistence from "../bots/persistence/BotDatabase.ts";
import * as BotLookAroundPrompt from "../bots/automations/botLookAroundPrompt.ts";
import * as BotRuntimeLayer from "../bots/runtime/BotRuntimeLayer.ts";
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

const serverEnvironmentLayer = Layer.succeed(
  ServerEnvironment.ServerEnvironment,
  ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(environmentId),
    getDescriptor: Effect.succeed({ environmentId } as never),
  }),
);

const supportLayer = (hook: BotUpstreamHooks.BotTurnContextHook["Service"]) =>
  Layer.mergeAll(Layer.succeed(BotUpstreamHooks.BotTurnContextHook, hook), serverEnvironmentLayer);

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
  readonly checkProviderToolUse?: BotUpstreamHooks.BotTurnContextHook["Service"]["checkProviderToolUse"];
}): BotUpstreamHooks.BotTurnContextHook["Service"] =>
  BotUpstreamHooks.BotTurnContextHook.of({
    resolveTurnContext: () => Effect.succeed(null),
    onTurnContextDelivered: () => Effect.void,
    ...(overrides.onTurnCompleted === undefined
      ? {}
      : { onTurnCompleted: overrides.onTurnCompleted }),
    ...(overrides.isBotThread === undefined ? {} : { isBotThread: overrides.isBotThread }),
    ...(overrides.checkProviderToolUse === undefined
      ? {}
      : { checkProviderToolUse: overrides.checkProviderToolUse }),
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

const pendingCommandApprovalEvents = (input: {
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly sessionId: ProviderSessionId;
  readonly prompt: string;
}): ReadonlyArray<OrchestrationV2DomainEvent> => {
  const nodeId = NodeId.make(`node:${input.threadId}`);
  return [
    {
      id: EventId.make(`event:${input.threadId}:created:approval`),
      type: "thread.created",
      threadId: input.threadId,
      occurredAt: now,
      payload: threadOf(input.threadId),
    },
    {
      id: EventId.make(`event:${input.threadId}:session:approval`),
      type: "provider-session.attached",
      threadId: input.threadId,
      occurredAt: now,
      driver,
      providerInstanceId,
      payload: {
        id: input.sessionId,
        driver,
        providerInstanceId,
        status: "ready",
        cwd: "/repo",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilities,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    },
    {
      id: EventId.make(`event:${input.threadId}:request:approval`),
      type: "runtime-request.updated",
      threadId: input.threadId,
      nodeId,
      occurredAt: now,
      payload: {
        id: input.requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: input.sessionId,
        },
        createdAt: now,
        resolvedAt: null,
      },
    },
    {
      id: EventId.make(`event:${input.threadId}:item:approval`),
      type: "turn-item.updated",
      threadId: input.threadId,
      nodeId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(`item:${input.threadId}:approval`),
        threadId: input.threadId,
        runId: null,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        title: null,
        status: "waiting",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "approval_request",
        requestId: input.requestId,
        requestKind: "command",
        prompt: input.prompt,
      },
    },
  ];
};

it.effect(
  "a completed greeting run marks first greeting delivered while kickoff stays pending until the owner turn",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-hook-greeting-" });
      const runtime = BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false }).pipe(
        Layer.orDie,
      );
      const layer = BotRuntimeLayer.layerBotTurnContextHook.pipe(
        Layer.provideMerge(runtime),
        Layer.provideMerge(serverEnvironmentLayer),
        Layer.provide(NodeServices.layer),
      );
      const threadId = ThreadId.make("thread:greeting-without-thread-management");
      const runId = RunId.make("run:greeting-completed");
      const botId = "bot-greeting-hook";
      const homeChatId = "chat-greeting-hook-home";
      const nowIso = DateTime.formatIso(now);
      yield* Effect.gen(function* () {
        const hook = yield* BotUpstreamHooks.BotTurnContextHook;
        const database = yield* BotPersistence.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                INSERT INTO bots (bot_id, name, status, active_epoch, kickoff_status, created_at, updated_at)
                VALUES (${botId}, 'Greeting Hook Bot', 'active', 1, 'pending', ${nowIso}, ${nowIso})
                ON CONFLICT(bot_id) DO UPDATE SET kickoff_status = 'pending'
              `;
              yield* sql`
                INSERT INTO chats (chat_id, bot_id, kind, title, status, created_at, updated_at)
                VALUES (${homeChatId}, ${botId}, 'home', 'Home', 'open', ${nowIso}, ${nowIso})
              `;
              yield* sql`
                INSERT INTO chat_bindings (
                  chat_id, generation, bot_id, environment_id, thread_id, status, is_current, created_at, updated_at
                ) VALUES (
                  ${homeChatId}, 1, ${botId}, ${String(environmentId)}, ${String(threadId)}, 'ready', 1, ${nowIso}, ${nowIso}
                )
              `;
              yield* sql`
                INSERT INTO bot_outbox_actions (
                  action_id, idempotency_key, target_environment_id, target_thread_id, command_type,
                  payload_json, payload_digest, bot_id, bot_epoch, status, run_id, created_at, updated_at
                ) VALUES (
                  ${`first-greeting:${botId}`}, ${`first-greeting:${botId}`}, ${String(environmentId)},
                  ${String(threadId)}, 'first.greeting', '{"kind":"first_greeting"}', 'digest',
                  ${botId}, 1, 'accepted', ${String(runId)}, ${nowIso}, ${nowIso}
                )
              `;
            }),
          ),
        );
        yield* hook.onTurnCompleted!({
          environmentId,
          threadId,
          runId,
          status: "completed",
          ownerTurn: false,
          hasAssistantReply: true,
        });
        const greetingRows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly first_greeting_status: string; readonly kickoff_status: string }>`
              SELECT first_greeting_status, kickoff_status FROM bots WHERE bot_id = ${botId} LIMIT 1
            `,
          ),
        );
        assert.equal(greetingRows[0]?.first_greeting_status, "delivered");
        assert.equal(greetingRows[0]?.kickoff_status, "pending");
        yield* hook.onTurnCompleted!({
          environmentId,
          threadId,
          runId: RunId.make("run:owner-first-turn"),
          status: "completed",
          ownerTurn: true,
          hasAssistantReply: true,
        });
        const ownerRows = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly first_greeting_status: string; readonly kickoff_status: string }>`
              SELECT first_greeting_status, kickoff_status FROM bots WHERE bot_id = ${botId} LIMIT 1
            `,
          ),
        );
        assert.equal(ownerRows[0]?.first_greeting_status, "delivered");
        assert.equal(ownerRows[0]?.kickoff_status, "delivered");
      }).pipe(
        Effect.provide(layer),
        Effect.scoped,
        Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "look-around allowed commands auto-accept, disallowed writes decline, owner threads wait",
  () =>
    Effect.gen(function* () {
      const ownerThread = ThreadId.make("thread:owner-approval");
      const lookAllowedThread = ThreadId.make("thread:look-allowed-approval");
      const lookDeniedThread = ThreadId.make("thread:look-denied-approval");
      const ownerRequest = RuntimeRequestId.make("request:owner");
      const allowedRequest = RuntimeRequestId.make("request:look-allowed");
      const deniedRequest = RuntimeRequestId.make("request:look-denied");
      const checked: Array<{
        readonly threadId: string;
        readonly toolName: string;
        readonly toolInput: unknown;
      }> = [];
      const hook = baseHook({
        isBotThread: () => Effect.succeed(true),
        checkProviderToolUse: (input) =>
          Effect.sync(() => {
            checked.push({
              threadId: String(input.threadId),
              toolName: input.toolName,
              toolInput: input.toolInput,
            });
            if (input.threadId === ownerThread) return { allowed: true as const };
            const decision = BotLookAroundPrompt.lookAroundToolDecision(
              input.toolName,
              input.toolInput,
            );
            return decision.decision === "allow"
              ? { allowed: true as const, reason: "look-around-allowed" }
              : { allowed: false as const, reason: decision.reason };
          }),
      });
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const before = yield* sink.latestSequence();
        yield* sink.write({
          events: pendingCommandApprovalEvents({
            threadId: ownerThread,
            requestId: ownerRequest,
            sessionId: ProviderSessionId.make("session:owner"),
            prompt: "rm -rf /",
          }),
        });
        yield* sink.write({
          events: pendingCommandApprovalEvents({
            threadId: lookAllowedThread,
            requestId: allowedRequest,
            sessionId: ProviderSessionId.make("session:look-allowed"),
            prompt: "git status --short --branch",
          }),
        });
        yield* sink.write({
          events: pendingCommandApprovalEvents({
            threadId: lookDeniedThread,
            requestId: deniedRequest,
            sessionId: ProviderSessionId.make("session:look-denied"),
            prompt: "rm -rf /",
          }),
        });
        const resolutions = yield* sink
          .stream({ afterSequence: before, eventType: "runtime-request.updated" })
          .pipe(
            Stream.filter((stored) => {
              if (stored.event.type !== "runtime-request.updated") return false;
              const request = stored.event.payload;
              return (
                request.status === "resolved" &&
                (request.id === allowedRequest || request.id === deniedRequest)
              );
            }),
            Stream.take(2),
            Stream.runCollect,
            Effect.timeout("10 seconds"),
          );
        assert.equal(Array.from(resolutions).length, 2);
        const owner = yield* projections.getThreadProjection(ownerThread);
        assert.equal(owner.runtimeRequests[0]?.status, "pending");
        assert.isUndefined(owner.runtimeRequests[0]?.decision);
        const allowed = yield* projections.getThreadProjection(lookAllowedThread);
        assert.equal(allowed.runtimeRequests[0]?.status, "resolved");
        assert.equal(allowed.runtimeRequests[0]?.decision, "accept");
        const denied = yield* projections.getThreadProjection(lookDeniedThread);
        assert.equal(denied.runtimeRequests[0]?.status, "resolved");
        assert.equal(denied.runtimeRequests[0]?.decision, "decline");
        assert.isAtLeast(checked.length, 3);
        assert.isTrue(
          checked.some(
            (entry) =>
              entry.threadId === String(lookAllowedThread) &&
              entry.toolName === "Bash" &&
              typeof entry.toolInput === "object" &&
              entry.toolInput !== null &&
              (entry.toolInput as { readonly command?: unknown }).command ===
                "git status --short --branch",
          ),
        );
      }).pipe(Effect.provide(hookLayer(hook)), Effect.scoped);
    }),
);
