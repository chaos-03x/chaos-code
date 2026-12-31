import { assert, it } from "@effect/vitest";
import { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const environmentId = EnvironmentId.make("environment:thread-read-test");
const environmentDescriptor = descriptorOf(environmentId, "Thread read test");
const projectId = "project:thread-read-test";
const parentThreadId = ThreadId.make("thread:read-parent");
const targetThreadId = ThreadId.make("thread:read-target");
const now = DateTime.makeUnsafe("2026-12-31T12:00:00.000Z");
const providerInstanceId = ProviderInstanceId.make("codex");

const makeScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider-session-thread-read-test",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session-thread-read-test",
    providerInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const makeShell = (threadId: ThreadId, title: string): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(threadId, { activeRunId: null }),
  projectId: projectId as OrchestrationV2ThreadShell["projectId"],
  title,
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
  lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
  createdAt: now,
  updatedAt: now,
});

const makeRow = (position: number, text: string): OrchestrationV2ProjectedTurnItem => {
  const itemId = TurnItemId.make(`turn-item:${position}`);
  return {
    position,
    visibility: "local",
    sourceThreadId: targetThreadId,
    sourceItemId: itemId,
    item: {
      id: itemId,
      threadId: targetThreadId,
      runId: RunId.make("run:read-target"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: position,
      type: "reasoning",
      text,
      streaming: false,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    },
  };
};

const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-mcp-thread-read-test-",
  name: "mcp-thread-read-test",
  environmentDescriptor,
});

it.layer(layerBase)("OrchestratorMcpService thread read side effects", (it) => {
  it.effect(
    "pages an ordinary non-child thread with afterPosition/nextPosition and dispatches no completion acknowledgement",
    () =>
      Effect.gen(function* () {
        const parentShell = makeShell(parentThreadId, "Caller");
        const targetShell = makeShell(targetThreadId, "Ordinary thread");
        const parentProjection: OrchestrationV2ThreadProjection = idleThreadProjection(parentShell);
        const targetProjection: OrchestrationV2ThreadProjection = idleThreadProjection(targetShell);
        const rows = [
          makeRow(0, "first"),
          makeRow(1, "second"),
          makeRow(2, "third"),
          makeRow(3, "fourth"),
        ];
        const dispatched: Array<string> = [];
        const emptyDispatchResult: Orchestrator.OrchestratorV2DispatchResult = {
          sequence: 1,
          storedEvents: [],
        };

        const layer = OrchestratorMcpService.layer.pipe(
          Layer.provide(
            Layer.effect(
              ThreadManagementService.ThreadManagementService,
              Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
                ThreadManagementService.ThreadManagementService.of({
                  ...real,
                  getThreadShell: (threadId) =>
                    Effect.succeed(
                      threadId === parentThreadId
                        ? parentShell
                        : threadId === targetThreadId
                          ? targetShell
                          : null,
                    ),
                  getThreadRecords: (threadId) =>
                    Effect.succeed(
                      threadId === parentThreadId ? parentProjection : targetProjection,
                    ),
                  getProjectThreadRecords: (input) =>
                    Effect.succeed(
                      input.threadId === parentThreadId ? parentProjection : targetProjection,
                    ),
                  getRunCount: () => Effect.succeed(0),
                  getTimelinePage: (_threadId, options) => {
                    const remaining = rows.filter(
                      (row) =>
                        row.position > (options.afterPosition ?? -1) &&
                        row.position < (options.beforePosition ?? Number.POSITIVE_INFINITY),
                    );
                    const items = remaining.slice(0, options.limit);
                    return Effect.succeed({
                      items,
                      totalItems: rows.length,
                      hasMore: remaining.length > items.length,
                      hasEarlier: false,
                    });
                  },
                  dispatch: (command) =>
                    Effect.sync(() => {
                      dispatched.push(command.type);
                      return emptyDispatchResult;
                    }),
                }),
              ),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const first = yield* service.readThread(makeScope(), {
            threadId: targetThreadId,
            afterPosition: 0,
            limit: 2,
          });
          assert.deepStrictEqual(
            first.items.map((item) => item.position),
            [1, 2],
          );
          assert.equal(first.nextPosition, 2);
          assert.isTrue(first.hasMore);

          const second = yield* service.readThread(makeScope(), {
            threadId: targetThreadId,
            afterPosition: first.nextPosition ?? undefined,
            limit: 2,
          });
          assert.deepStrictEqual(
            second.items.map((item) => item.position),
            [3],
          );
          assert.equal(second.nextPosition, 3);
          assert.isFalse(second.hasMore);
          assert.deepStrictEqual(dispatched, []);
        }).pipe(Effect.provide(layer));
      }),
  );
});
