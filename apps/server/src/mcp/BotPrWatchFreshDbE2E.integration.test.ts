import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { ServerProvider } from "@t3tools/contracts/server";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { ProviderChangeRequestDetail } from "@t3tools/source-control-core/server/PullRequestProvider";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as BotAutomationService from "../bots/automations/BotAutomationService.ts";
import * as BotPrWatchBridge from "../bots/github/BotPrWatchBridge.ts";
import * as BotMcpService from "../bots/mcp/BotMcpService.ts";
import * as BotDatabase from "../bots/persistence/BotDatabase.ts";
import * as BotRuntimeLayer from "../bots/runtime/BotRuntimeLayer.ts";
import * as BotUpstreamHooks from "../bots/runtime/BotUpstreamHooks.ts";
import * as BotRepository from "../bots/store/BotRepository.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as AgentPullRequestEnds from "../orchestration-v2/AgentPullRequestEnds.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as PullRequestWatchReactor from "../orchestration-v2/PullRequestWatchReactor.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";

const environmentId = EnvironmentId.make("env-bot-pr-watch-e2e");
const providerInstanceId = ProviderInstanceId.make("codex");
const providerModel = "mock-model";
const projectId = ProjectId.make("project-bot-pr-watch-e2e");
const threadId = ThreadId.make("thread-bot-pr-watch-e2e");
const workspaceRoot = "/workspace/bot-pr-watch-e2e";
const createdAt = "2027-01-01T00:00:00.000Z";

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bot-pr-watch-e2e", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-pr-watch-e2e", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const provider = Schema.decodeSync(ServerProvider)({
  instanceId: providerInstanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2027-01-01T00:00:00.000Z",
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

const project: OrchestrationProjectShell = {
  id: projectId,
  title: "PR watch E2E",
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/owner/repo",
    displayName: "owner/repo",
    provider: SourceControlProviderKind.make("github"),
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/owner/repo.git",
    },
    owner: "owner",
    name: "repo",
  },
  createdAt,
  updatedAt: createdAt,
};

const detailFor = (input: {
  readonly headSha: string;
  readonly state: "open" | "merged";
  readonly checks: PullRequestDetail["checks"];
}): ProviderChangeRequestDetail => ({
  number: 42,
  title: "Watched pull request",
  body: "",
  url: "https://github.com/owner/repo/pull/42",
  author: { login: "bot-user", name: null, avatarUrl: null },
  state: input.state,
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  headSha: input.headSha,
  baseBranch: "main",
  createdAt,
  updatedAt: "2027-01-01T00:10:00.000Z",
  mergedAt: input.state === "merged" ? "2027-01-01T00:10:00.000Z" : null,
  closedAt: null,
  mergeCommitSha: input.state === "merged" ? "merge000000000000000000000000000000000001" : null,
  mergedBy: input.state === "merged" ? { login: "owner", name: null, avatarUrl: null } : null,
  reviewers: [],
  labels: [],
  checks: input.checks,
  reviewRequestLogins: [],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: true,
    verdicts: [],
    requestReviewers: false,
  },
});

it.effect(
  "fresh database: unprefixed bot PR watch arms native link.watch, wakes once on CI failure, tracks SHA-2 and resolves on merge",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-pr-watch-e2e-" });
        return yield* Effect.gen(function* () {
          let headSha = "sha-1";
          let state: "open" | "merged" = "open";
          let checks: PullRequestDetail["checks"] = [
            { name: "ci", status: "failure", description: null, url: null, required: true },
          ];
          const pullRequestProvider = fakePullRequestProvider("github", {
            getChangeRequestSummary: () =>
              Effect.succeed({
                number: 42,
                title: "Watched pull request",
                url: "https://github.com/owner/repo/pull/42",
                state,
                isDraft: false,
                headBranch: "feature",
                baseBranch: "main",
                author: { login: "bot-user", name: null, avatarUrl: null },
                updatedAt: "2027-01-01T00:10:00.000Z",
                // The watch starts while CI is pending, so the first observed failure is news.
                checksState: state === "open" ? "pending" : "failing",
              }),
            getChangeRequest: () =>
              Effect.succeed({
                ...detailFor({ headSha, state, checks }),
                reviewRequestLogins: [],
              }),
            getChangeRequestChecks: () => Effect.succeed({ state, checks }),
            getChangeRequestActivity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
            getChangeRequestWatchFingerprint: () =>
              Effect.succeed({
                status: `${state}:${headSha}:${checks.map((check) => `${check.name}:${check.status}`).join(",")}`,
                remarks: `${state}:${headSha}`,
              }),
          });
          const prHarness = yield* makePullRequestServiceHarness({
            projects: [project],
            providers: [pullRequestProvider],
          });

          const orchestrationAdapter = {
            instanceId: providerInstanceId,
            driver: ProviderDriverKind.make("codex"),
            getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
            planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
            openSession: () => Effect.die("sessions are not used by the PR watch E2E"),
          } as ProviderAdapter.ProviderAdapter["Service"];
          const base = McpToolkitSupport.makeMcpTestBaseLayer({
            prefix: "t3-bot-pr-watch-e2e-",
            name: "bot-pr-watch-e2e",
            environmentDescriptor: {
              environmentId,
              label: "Bot PR watch E2E",
              platform: { os: "darwin", arch: "arm64" },
              serverVersion: "test",
              capabilities: { repositoryIdentity: false },
            },
            adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([orchestrationAdapter]),
            providerRegistry: ProviderRegistryMock.layer([provider]),
            settings: {
              providerInstances: {
                [providerInstanceId]: { driver: "codex", enabled: true, config: {} },
              },
            },
          });
          const runtimeLayer = BotRuntimeLayer.layerWithOptions({
            stateDir,
            disabled: false,
          }).pipe(Layer.orDie, Layer.provideMerge(base));
          const runtimeContext = yield* Layer.build(runtimeLayer);

          const wakes: Array<string> = [];
          const automationLayer = BotAutomationService.layerWithOptions({
            localMachineId: String(environmentId),
            dispatch: (input) =>
              Effect.sync(() => {
                wakes.push(
                  `${input.run.prKey ?? ""}:${input.run.headSha ?? ""}:${input.run.eventKind ?? ""}`,
                );
              }),
          }).pipe(Layer.provideMerge(Layer.succeedContext(runtimeContext)));
          const automationContext = yield* Layer.build(automationLayer);

          const watchLayer = PullRequestWatchService.layer.pipe(
            Layer.provide(prHarness.layer),
            Layer.provideMerge(Layer.succeedContext(runtimeContext)),
          );
          const watchContext = yield* Layer.build(watchLayer);

          const hookLayer = Layer.unwrap(
            Effect.gen(function* () {
              const bridge = yield* BotPrWatchBridge.BotPrWatchBridge;
              return BotUpstreamHooks.makeBotPrWatchEventHookLayer(bridge);
            }),
          ).pipe(Layer.provideMerge(Layer.succeedContext(runtimeContext)));
          const hookContext = yield* Layer.build(hookLayer);
          const agentPullRequestEndsContext = yield* Layer.build(AgentPullRequestEnds.layer);

          const services = Context.merge(
            Context.merge(Context.merge(runtimeContext, automationContext), watchContext),
            Context.merge(hookContext, agentPullRequestEndsContext),
          );
          const toolkitLayer = McpHttpServer.layerBotToolkit.pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
            Layer.provideMerge(Layer.succeedContext(services)),
            Layer.provideMerge(NodeServices.layer),
            Layer.provideMerge(NodeCrypto.layer),
            Layer.orDie,
          );
          const toolkitContext = yield* Layer.build(toolkitLayer);
          const fullContext = Context.merge(services, toolkitContext);

          return yield* Effect.gen(function* () {
            const database = yield* BotDatabase.BotDatabase;
            const repository = yield* BotRepository.BotRepository;
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const eventHook = yield* BotUpstreamHooks.BotPrWatchEventHook;

            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("bot-pr-e2e-thread-create"),
              threadId,
              projectId,
              title: "Bot PR watch E2E",
              modelSelection: { instanceId: providerInstanceId, model: providerModel },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            const bot = yield* repository.createBot({
              botId: "bot-pr-e2e",
              name: "PR Watch E2E Bot",
            });
            const home = yield* repository.getHomeChat(bot.botId);
            const providerSessionId = "session-bot-pr-e2e";
            const bindingId = `chat:${home.chatId}:g1`;
            yield* database.transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                Effect.gen(function* () {
                  yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                    botId: bot.botId,
                    environmentId,
                    threadId,
                    providerInstanceId,
                    providerSessionId,
                    bindingId,
                    botEpoch: 1,
                    roleKind: "conversation",
                    controlVersion: 0,
                  });
                  yield* sql`
                      INSERT INTO chat_bindings (
                        chat_id,
                        generation,
                        bot_id,
                        environment_id,
                        thread_id,
                        status,
                        operation_id,
                        is_current,
                        failure_json,
                        created_at,
                        updated_at
                      ) VALUES (
                        ${home.chatId},
                        1,
                        ${bot.botId},
                        ${String(environmentId)},
                        ${String(threadId)},
                        'ready',
                        NULL,
                        1,
                        NULL,
                        ${createdAt},
                        ${createdAt}
                      )
                      ON CONFLICT (chat_id, generation) DO UPDATE SET
                        environment_id = excluded.environment_id,
                        thread_id = excluded.thread_id,
                        status = 'ready',
                        is_current = 1,
                        updated_at = excluded.updated_at
                    `;
                }),
              ),
            );

            const scope: McpInvocationContext.McpInvocationScope = {
              environmentId,
              requestNamespace: providerSessionId,
              thread: {
                threadId,
                providerSessionId,
                providerInstanceId,
              },
              client: undefined,
              issuedAt: 0,
              capabilities: new Set(["orchestration"] as const),
            };
            const server = yield* McpServer.McpServer;
            const callTool = (name: string, args: Record<string, unknown>) =>
              server
                .callTool({ name, arguments: args })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
                  Effect.provideService(McpSchema.McpServerClient, client),
                  Effect.provideContext(fullContext),
                );

            const created = yield* callTool("bot_item_create", {
              clientRequestId: "bot-pr-e2e-item",
              title: "Watch PR owner/repo#42",
            });
            expect(created.isError, JSON.stringify(created.content[0] ?? {})).toBe(false);
            const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

            const armed = yield* callTool("bot_wait_upsert", {
              itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#42 at sha-1",
              prKey: "owner/repo#42",
              headSha: "sha-1",
            });
            expect(armed.isError, JSON.stringify(armed.content[0] ?? {})).toBe(false);

            const rawRows = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly pr_key: string;
                    readonly head_sha: string;
                    readonly status: string;
                  }>`SELECT pr_key, head_sha, status FROM bot_pr_watches`,
              ),
            );
            expect(rawRows).toHaveLength(1);
            expect(rawRows[0]).toMatchObject({
              pr_key: "github.com/owner/repo#42",
              head_sha: "sha-1",
              status: "active",
            });
            const connectorRows = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count FROM connector_accounts WHERE bot_id = ${bot.botId}
                  `,
              ),
            );
            expect(connectorRows[0]?.count ?? 0).toBe(0);

            const linked = yield* orchestrator.getThreadShell(threadId);
            const linkedPr = linked?.pullRequests?.find((link) => link.number === 42);
            expect(linkedPr).toMatchObject({
              host: "github.com",
              repository: "owner/repo",
              number: 42,
              source: "agent",
            });
            expect(linkedPr?.watch).toBeDefined();

            const reactor = yield* PullRequestWatchReactor.makeWithSource(prHarness.service);
            yield* reactor.sweep;
            yield* worker.drain();

            const deliveriesAfterFailure = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly head_sha: string;
                    readonly event_kind: string;
                    readonly outcome: string;
                    readonly wake_bot: number;
                  }>`
                    SELECT head_sha, event_kind, outcome, wake_bot
                    FROM bot_pr_watch_deliveries
                    ORDER BY created_at ASC, delivery_id ASC
                  `,
              ),
            );
            expect(deliveriesAfterFailure).toEqual([
              {
                head_sha: "sha-1",
                event_kind: "ci_failed",
                outcome: "worker_retry",
                wake_bot: 1,
              },
            ]);
            expect(
              wakes.filter((wake) => wake === "github.com/owner/repo#42:sha-1:ci_failed"),
            ).toHaveLength(1);
            // The Bot acted on the wake before the next event; settle its run so later events
            // are not folded into this one.
            const automationService = yield* BotAutomationService.BotAutomationService;
            const firstRuns = yield* automationService.listRuns("auto-pr-watch:bot-pr-e2e");
            expect(firstRuns).toHaveLength(1);
            yield* automationService.completeRun(firstRuns[0]!.runId);

            // A repeated poll of the same commit must not wake the bot again.
            yield* reactor.sweep;
            yield* worker.drain();
            expect(
              wakes.filter((wake) => wake === "github.com/owner/repo#42:sha-1:ci_failed"),
            ).toHaveLength(1);

            // Worker pushed SHA-2: the bot re-arms the same PR watch at the new commit.
            headSha = "sha-2";
            checks = [
              { name: "ci", status: "pending", description: null, url: null, required: true },
            ];
            const rearmed = yield* callTool("bot_wait_upsert", {
              itemId,
              kind: "external_ci",
              reason: "Watching pull request owner/repo#42 at sha-2",
              prKey: "owner/repo#42",
              headSha: "sha-2",
            });
            expect(rearmed.isError, JSON.stringify(rearmed.content[0] ?? {})).toBe(false);
            const reference = {
              projectId,
              host: "github.com",
              repository: "owner/repo",
              number: 42,
            };
            yield* prHarness.service.invalidate({ reference });
            yield* reactor.sweep;
            yield* worker.drain();
            const trackedShell = yield* orchestrator.getThreadShell(threadId);
            const trackedPr = trackedShell?.pullRequests?.find((link) => link.number === 42);
            expect(trackedPr?.watch?.headSha).toBe("sha-2");

            // A late event for the old commit must not wake the bot either.
            yield* eventHook.onPullRequestEvent({
              threadId,
              projectId,
              prKey: "github.com/owner/repo#42",
              headSha: "sha-1",
              eventKind: "ci_failed",
            });
            expect(
              wakes.filter((wake) => wake === "github.com/owner/repo#42:sha-1:ci_failed"),
            ).toHaveLength(1);

            // The PR merges on SHA-2: the reactor notices, and the bot watch and its wait resolve.
            state = "merged";
            yield* prHarness.service.invalidate({ reference });
            yield* reactor.sweep;
            yield* worker.drain();
            expect(wakes, JSON.stringify(wakes)).toContain("github.com/owner/repo#42:sha-2:merged");

            const finalWatches = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly status: string;
                    readonly end_reason: string | null;
                  }>`SELECT status, end_reason FROM bot_pr_watches`,
              ),
            );
            expect(finalWatches).toEqual([{ status: "merged", end_reason: "pr_merged" }]);
            const finalWaits = yield* database.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly status: string;
                    readonly resolution: string | null;
                  }>`SELECT status, resolution FROM waits WHERE bot_id = ${bot.botId}`,
              ),
            );
            expect(finalWaits).toEqual([{ status: "resolved", resolution: "pr_merged" }]);
            const finalShell = yield* orchestrator.getThreadShell(threadId);
            const finalPr = finalShell?.pullRequests?.find((link) => link.number === 42);
            expect(finalPr?.watch).toBeUndefined();
            expect(
              wakes.filter((wake) => wake === "github.com/owner/repo#42:sha-2:merged"),
            ).toHaveLength(1);
          }).pipe(Effect.provideContext(fullContext));
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
              yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
            }).pipe(Effect.ignore),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
);
