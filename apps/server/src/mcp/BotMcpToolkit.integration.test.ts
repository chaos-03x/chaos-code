// oxlint-disable effecttsgo/node-builtin-import -- node builtins hash fake peer keys, build real git fixtures and provision test worktrees.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { BotWorkerDispatchResult } from "@t3tools/contracts/botMcp";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ServerProvider } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  createDeterministicAttachmentId,
  resolveAttachmentPath,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ThreadControlStore from "../bots/control/ThreadControlStore.ts";
import * as BotAutomationService from "../bots/automations/BotAutomationService.ts";
import * as BotMemoryState from "../bots/memory/memoryState.ts";
import * as BotHandoffService from "../bots/handoff/BotHandoffService.ts";
import * as BotMcpService from "../bots/mcp/BotMcpService.ts";
import * as BotWebhookService from "../bots/webhooks/BotWebhookService.ts";
import * as WorkerModelSelection from "../bots/workers/workerModelSelection.ts";
import * as BotDatabase from "../bots/persistence/BotDatabase.ts";
import * as BotPrWatchBridge from "../bots/github/BotPrWatchBridge.ts";
import * as BotConversationService from "../bots/runtime/BotConversationService.ts";
import * as BotRuntimeLayer from "../bots/runtime/BotRuntimeLayer.ts";
import * as BotService from "../bots/runtime/BotService.ts";
import * as BotUpstreamHooks from "../bots/runtime/BotUpstreamHooks.ts";
import * as BotSchema from "../bots/store/BotSchema.ts";
import * as BotRepository from "../bots/store/BotRepository.ts";
import * as BotCoordinatorSwitch from "../bots/sync/BotCoordinatorSwitch.ts";
import * as BotHomeSnapshot from "../bots/sync/BotHomeSnapshot.ts";
import * as BotSwitchPeerHttp from "../bots/sync/BotSwitchPeerHttp.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("env-bot-mcp");
const providerInstanceId = ProviderInstanceId.make("codex");
const boundThreadId = ThreadId.make("thread-bot-bound");
const boundProviderSessionId = "session-bot-bound";

const memoryPath = "memory/notes.md";

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bot-mcp-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const threadScope = (
  threadId: ThreadId,
  providerSessionId: string,
  instanceId: ProviderInstanceId = providerInstanceId,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  // Production derives this from the provider session (McpSessionRegistry.issue), so a rebuilt
  // session carries a new namespace here exactly as it does there.
  requestNamespace: providerSessionId,
  thread: {
    threadId,
    providerSessionId,
    providerInstanceId: instanceId,
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"] as const),
});

const boundScope = threadScope(boundThreadId, boundProviderSessionId);

interface LayerHarnessOptions {
  readonly includeAutomation?: boolean | undefined;
  readonly includeConversation?: boolean | undefined;
  readonly automationCalls?: Array<string> | undefined;
  readonly launchControl?: { failNext: boolean } | undefined;
  readonly includeNativePrWatch?: boolean | undefined;
  readonly nativePrWatchRejects?: string | undefined;
  readonly threadProjections?: Readonly<
    Record<
      string,
      {
        readonly runs: ReadonlyArray<Record<string, unknown>>;
        readonly messages: ReadonlyArray<Record<string, unknown>>;
        readonly providerThreads?: ReadonlyArray<Record<string, unknown>> | undefined;
      }
    >
  >;
  readonly offerEventSink?: EventSink.EventSinkV2["Service"] | undefined;
  readonly offerProjectionStore?: ProjectionStore.ProjectionStoreV2["Service"] | undefined;
  readonly providers?: ReadonlyArray<ServerProvider> | undefined;
  /**
   * Uses a real Orchestrator control hook instead of the fake sendToThread control check.
   * "unavailable" serves the production no-op hook, which rejects bot sends with
   * control_unavailable exactly as a server without a bot control store does.
   */
  readonly orchestratorControlHook?: "real" | "unavailable" | undefined;
}

const layerProjectionThreads = (
  projections: NonNullable<LayerHarnessOptions["threadProjections"]>,
) =>
  Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const base = yield* ThreadManagementService.ThreadManagementService;
      return ThreadManagementService.ThreadManagementService.of({
        ...base,
        getThreadProjection: (threadId) => {
          const projection = projections[String(threadId)];
          return projection === undefined
            ? base.getThreadProjection(threadId)
            : Effect.succeed({
                ...McpToolAccessTestkit.idleThreadProjection(
                  McpToolAccessTestkit.liveThreadShell(threadId),
                ),
                runs: projection.runs,
                messages: projection.messages,
                ...(projection.providerThreads === undefined
                  ? {}
                  : { providerThreads: projection.providerThreads }),
              } as never);
        },
      });
    }),
  ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer));

const mcpTestProvider = Schema.decodeSync(ServerProvider)({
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

const mcpDisabledProvider = Schema.decodeSync(ServerProvider)({
  ...mcpTestProvider,
  instanceId: ProviderInstanceId.make("disabled-provider"),
  enabled: false,
  installed: false,
  status: "disabled",
  auth: { status: "unauthenticated" },
});

const mcpErroredProvider = Schema.decodeSync(ServerProvider)({
  ...mcpTestProvider,
  instanceId: ProviderInstanceId.make("error-provider"),
  status: "error",
  message: "Provider is broken",
});

const mcpUnauthenticatedProvider = Schema.decodeSync(ServerProvider)({
  ...mcpTestProvider,
  instanceId: ProviderInstanceId.make("unauthenticated-provider"),
  auth: { status: "unauthenticated" },
});

const mcpEmptyCatalogProvider = Schema.decodeSync(ServerProvider)({
  ...mcpTestProvider,
  instanceId: ProviderInstanceId.make("empty-catalog-provider"),
  models: [],
});

const mcpTestProviders = [
  mcpTestProvider,
  mcpDisabledProvider,
  mcpErroredProvider,
  mcpUnauthenticatedProvider,
  mcpEmptyCatalogProvider,
] as const;

const workerOptionDescriptor = {
  id: "reasoningEffort",
  label: "Reasoning",
  type: "select" as const,
  options: [
    { id: "low", label: "Low", isDefault: true },
    { id: "high", label: "High" },
  ],
  currentValue: "low",
};

const workerModelProviders = [
  Schema.decodeSync(ServerProvider)({
    ...mcpTestProvider,
    instanceId: providerInstanceId,
    models: [
      {
        slug: "codex-model",
        name: "Codex option model",
        isCustom: false,
        isDefault: true,
        capabilities: { optionDescriptors: [workerOptionDescriptor] },
      },
    ],
  }),
  Schema.decodeSync(ServerProvider)({
    ...mcpTestProvider,
    instanceId: ProviderInstanceId.make("claude-options"),
    driver: ProviderDriverKind.make("claude"),
    models: [
      {
        slug: "claude-model",
        name: "Claude option model",
        isCustom: false,
        isDefault: true,
        capabilities: { optionDescriptors: [workerOptionDescriptor] },
      },
    ],
  }),
] as const;

const projectServiceStub = {
  getById: () => Effect.succeedNone,
  getByWorkspaceRoot: () => Effect.succeedNone,
  workspaceScanDirectory: Effect.succeed,
} as unknown as ProjectService.ProjectService["Service"];

const runtimeProjectService = (
  runtimeState: RuntimeHarnessState,
): ProjectService.ProjectService["Service"] =>
  ({
    getById: (projectId: ProjectId) =>
      Effect.sync(() => {
        const workspaceRoot = runtimeState.projectWorkspaceRoots.get(String(projectId));
        return workspaceRoot === undefined
          ? Option.none()
          : Option.some({ id: projectId, workspaceRoot } as never);
      }),
    getByWorkspaceRoot: () => Effect.succeedNone,
    workspaceScanDirectory: Effect.succeed,
  }) as unknown as ProjectService.ProjectService["Service"];

const layerServerConfigForGit = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-bot-mcp-git-",
}).pipe(Layer.provide(NodeServices.layer));

const layerGitAndProjectSupportFor = (projectService: ProjectService.ProjectService["Service"]) =>
  Layer.merge(
    GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer)),
    Layer.succeed(ProjectService.ProjectService, projectService),
  ).pipe(
    Layer.provide(layerServerConfigForGit),
    Layer.provide(NodeServices.layer),
    Layer.provide(PlatformNodeCrypto.layer),
  );

const layerGitAndProjectSupport = layerGitAndProjectSupportFor(projectServiceStub);

interface RuntimeHarnessState {
  readonly threadLaunches: Array<ThreadLaunchService.ThreadLaunchInput>;
  readonly threadMessages: Array<ThreadManagementService.ThreadManagementSendInput>;
  readonly projectWorkspaceRoots: Map<string, string>;
  readonly threadShells: Map<string, OrchestrationV2ThreadShell>;
  readonly worktrees: Array<{
    readonly threadId: ThreadId;
    readonly branch: string;
    readonly path: string;
    readonly baseRef: string;
  }>;
  callerRuntimeMode?: RuntimeMode | undefined;
  callerInteractionMode?: ProviderInteractionMode | undefined;
  beforeSendToThread?:
    | ((input: ThreadManagementService.ThreadManagementSendInput) => Effect.Effect<void>)
    | undefined;
  readonly remotePeer: {
    readonly threads: Map<string, { readonly threadId: ThreadId; readonly runId: RunId }>;
    readonly launches: Array<{ readonly key: string; readonly params: Record<string, unknown> }>;
    readonly sends: Array<{
      readonly key: string;
      readonly params: Record<string, unknown>;
      readonly threadId: ThreadId;
    }>;
    readonly provisions: Array<Record<string, unknown>>;
    readonly attempts: Array<{
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly toolName: string;
    }>;
    disconnectAfterCreate: boolean;
    nextId: number;
  };
}

const makeRuntimeHarnessState = (): RuntimeHarnessState => ({
  threadLaunches: [],
  threadMessages: [],
  projectWorkspaceRoots: new Map(),
  threadShells: new Map(),
  worktrees: [],
  remotePeer: {
    threads: new Map(),
    launches: [],
    sends: [],
    provisions: [],
    attempts: [],
    disconnectAfterCreate: false,
    nextId: 0,
  },
});

let launchCount = 0;

const layerConversationTestSupport = (
  options?: {
    readonly launchControl?: { failNext: boolean } | undefined;
    readonly providers?: ReadonlyArray<ServerProvider> | undefined;
  },
  runtimeState?: RuntimeHarnessState,
  machineEnvironmentId: EnvironmentId = environmentId,
) =>
  Layer.mergeAll(
    Layer.succeed(
      ThreadLaunchService.ThreadLaunchService,
      ThreadLaunchService.ThreadLaunchService.of({
        launch: (input) => {
          runtimeState?.threadLaunches.push(input);
          if (options?.launchControl?.failNext === true) {
            options.launchControl.failNext = false;
            return Effect.fail(
              new ThreadLaunchService.ThreadLaunchError({
                operation: "create-thread",
                commandId: input.commandId,
                projectId: input.projectId,
                cause: new Error("simulated thread launch failure"),
              }),
            );
          }
          launchCount += 1;
          const threadId = ThreadId.make(`thread:bot-mcp-native-${launchCount}`);
          return Effect.sync(() => {
            let createdWorktreePath: string | null =
              input.workspaceStrategy.type === "existing_worktree"
                ? input.workspaceStrategy.worktreePath
                : null;
            if (input.workspaceStrategy.type === "worktree" && runtimeState !== undefined) {
              const repoRoot = runtimeState.projectWorkspaceRoots.get(String(input.projectId));
              if (repoRoot !== undefined) {
                const branch =
                  input.workspaceStrategy.branch ?? `bot-worker-worktree-${launchCount}`;
                const worktreePath = NodePath.join(
                  NodePath.dirname(repoRoot),
                  `bot-worker-worktree-${launchCount}`,
                );
                NodeChildProcess.execFileSync(
                  "git",
                  [
                    "-C",
                    repoRoot,
                    "worktree",
                    "add",
                    "-b",
                    branch,
                    worktreePath,
                    input.workspaceStrategy.baseRef,
                  ],
                  { stdio: "pipe" },
                );
                createdWorktreePath = worktreePath;
                runtimeState.worktrees.push({
                  threadId,
                  branch,
                  path: worktreePath,
                  baseRef: input.workspaceStrategy.baseRef,
                });
              }
            }
            if (runtimeState !== undefined) {
              const shell = McpToolAccessTestkit.liveThreadShell(threadId);
              runtimeState.threadShells.set(String(threadId), {
                ...shell,
                projectId: input.projectId,
                worktreePath: createdWorktreePath,
                runtimeMode: input.runtimeMode,
                interactionMode: input.interactionMode,
              });
            }
            return {
              threadId,
              projection: {} as never,
              resumed: false,
            };
          });
        },
        checkWorktreeBase: () => Effect.void,
        isNonGitProject: () => Effect.succeed(false),
        childWorktreeRepositories: () => Effect.undefined,
        resolveClientWorkspaceStrategy: () => Effect.succeed({ type: "root" }),
        retryPreparation: () => Effect.die("unused in the bot MCP harness"),
        prepareRun: () => Effect.void,
      }),
    ),
    Layer.succeed(
      ManagedProjectFolders.ManagedProjectFolders,
      ManagedProjectFolders.ManagedProjectFolders.of({
        scratchRoot: Effect.succeedSome("/tmp/bot-mcp-scratch"),
        settledScratchRoot: Effect.succeedSome("/tmp/bot-mcp-scratch"),
        relocateScratchProject: Effect.void,
        ensureScratchProject: Effect.succeed({
          projectId: ProjectId.make("project:bot-mcp-native"),
        }),
        isScratchProject: () => Effect.succeed(true),
        folderForThread: () => Effect.succeedNone,
        namedProjectsRoot: "/tmp/bot-mcp-projects",
        createNamedProject: () => Effect.die("unused in the bot MCP harness"),
      }),
    ),
    Layer.succeed(
      ServerEnvironment.ServerEnvironment,
      ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(machineEnvironmentId),
        getDescriptor: Effect.succeed({ environmentId: machineEnvironmentId } as never),
      }),
    ),
    ProviderRegistryMock.layer(options?.providers ?? mcpTestProviders),
  );

const memorySecretStore = (): ServerSecretStore.ServerSecretStore["Service"] => {
  const values = new Map<string, Uint8Array>();
  return ServerSecretStore.ServerSecretStore.of({
    get: (name) =>
      Effect.sync(() => {
        const value = values.get(name);
        return value === undefined ? Option.none() : Option.some(Uint8Array.from(value));
      }),
    set: (name, value) =>
      Effect.sync(() => {
        values.set(name, Uint8Array.from(value));
      }),
    create: (name, value) =>
      Effect.sync(() => {
        values.set(name, Uint8Array.from(value));
      }),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = values.get(name);
        if (existing !== undefined && existing.byteLength > 0) return Uint8Array.from(existing);
        const generated = Uint8Array.from(NodeCrypto.randomBytes(bytes));
        values.set(name, generated);
        return Uint8Array.from(generated);
      }),
    remove: (name) =>
      Effect.sync(() => {
        values.delete(name);
      }),
  });
};

const layerHarness = (
  stateDir: string,
  migrations: ReadonlyArray<BotDatabase.BotMigration> = BotSchema.BOT_FULL_MIGRATIONS,
  options?: LayerHarnessOptions,
) => {
  const layerDatabase = BotDatabase.layerBotDatabase(stateDir, migrations).pipe(
    Layer.provide(NodeServices.layer),
  );
  const layerRepository = BotRepository.layer.pipe(Layer.provideMerge(layerDatabase));
  const layerBotService = BotService.layer.pipe(Layer.provideMerge(layerRepository));
  const layerControl = ThreadControlStore.layer.pipe(Layer.provideMerge(layerRepository));
  const layerHandoff = BotHandoffService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(layerControl, layerBotService, layerRepository, layerDatabase),
    ),
  );
  const layerScheduler = Layer.succeed(
    Scheduler.Scheduler,
    Scheduler.Scheduler.of({ register: () => Effect.void }),
  );
  const sharedDependencies = Layer.merge(layerRepository, layerScheduler);
  const automationCalls = options?.automationCalls;
  const realAutomationLayer = BotAutomationService.layerWithOptions({}).pipe(
    Layer.provideMerge(sharedDependencies),
  );
  const spyAutomationLayer = Layer.effect(
    BotAutomationService.BotAutomationService,
    Effect.gen(function* () {
      const built = yield* Effect.scoped(Layer.build(BotAutomationService.layerWithOptions({})));
      const real = Context.get(built, BotAutomationService.BotAutomationService);
      return BotAutomationService.BotAutomationService.of({
        ...real,
        listAutomations: (botId) =>
          Effect.suspend(() => {
            automationCalls!.push(`list:${botId}`);
            return real.listAutomations(botId);
          }),
        saveAutomation: (input) =>
          Effect.suspend(() => {
            automationCalls!.push(`save:${input.botId}:${input.name}`);
            return real.saveAutomation(input);
          }),
      });
    }),
  ).pipe(Layer.provideMerge(sharedDependencies));
  const layerAutomation =
    options?.includeAutomation === false
      ? undefined
      : automationCalls === undefined
        ? realAutomationLayer
        : spyAutomationLayer;
  const layerConversation =
    options?.includeConversation === false
      ? undefined
      : BotConversationService.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(layerBotService, layerRepository, layerDatabase)),
          Layer.provideMerge(
            layerConversationTestSupport({ launchControl: options?.launchControl }),
          ),
        );
  const nativePrWatchLayer =
    options?.includeNativePrWatch === false
      ? Layer.empty
      : Layer.succeed(
          PullRequestWatchService.PullRequestWatchService,
          PullRequestWatchService.PullRequestWatchService.of({
            setWatching: (input) =>
              options?.nativePrWatchRejects === undefined
                ? Effect.sync(() => {
                    const host = (input.target.host ?? "github.com").toLowerCase();
                    const repository = (input.target.repository ?? "").toLowerCase();
                    const number = input.target.number ?? 0;
                    return {
                      host,
                      repository,
                      number,
                      url: input.target.url ?? `https://${host}/${repository}/pull/${number}`,
                      watching: input.watching,
                      wasWatching: false,
                    };
                  })
                : Effect.fail(
                    new PullRequestWatchService.PullRequestWatchFailedError({
                      cause: new Error(options.nativePrWatchRejects),
                    }),
                  ),
          }),
        );
  const threadLayer =
    options?.threadProjections === undefined
      ? McpToolAccessTestkit.liveThreadsLayer
      : layerProjectionThreads(options.threadProjections);
  const layerOfferNotice =
    options?.offerEventSink !== undefined && options.offerProjectionStore !== undefined
      ? Layer.merge(
          Layer.succeed(EventSink.EventSinkV2, options.offerEventSink),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, options.offerProjectionStore),
        )
      : Layer.empty;
  const layerWebhook = BotWebhookService.layer.pipe(
    Layer.provideMerge(layerDatabase),
    Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, memorySecretStore())),
  );
  const baseWithoutConversation = McpHttpServer.layerBotToolkit.pipe(
    // The PR watch bridge is production wiring: upstream PR transitions reach it through
    // makeBotPrWatchEventHookLayer, exactly as server.ts mounts them.
    Layer.provideMerge(BotPrWatchBridge.layer),
    Layer.provideMerge(layerWebhook),
    Layer.provideMerge(nativePrWatchLayer),
    Layer.provideMerge(layerHandoff),
    Layer.provideMerge(layerScheduler),
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(threadLayer),
    Layer.provideMerge(layerOfferNotice),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(PlatformNodeCrypto.layer),
    Layer.provideMerge(layerGitAndProjectSupport),
  );
  const base =
    layerConversation === undefined
      ? baseWithoutConversation
      : baseWithoutConversation.pipe(Layer.provideMerge(layerConversation));
  return layerAutomation === undefined ? base : base.pipe(Layer.provideMerge(layerAutomation));
};

/**
 * The production wiring: the bot toolkit sits on the bot runtime, so MCP memory writes and the
 * snapshot store that remote hosts receive share one database.
 */
const layerRuntimeThreadManagement = (
  runtimeState: RuntimeHarnessState,
  threadProjections?: LayerHarnessOptions["threadProjections"],
) =>
  Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const base = yield* ThreadManagementService.ThreadManagementService;
      const receipts = Option.getOrUndefined(
        yield* Effect.serviceOption(CommandReceiptStore.CommandReceiptStoreV2),
      );
      return ThreadManagementService.ThreadManagementService.of({
        ...base,
        getThreadShell: (threadId) => {
          const override = runtimeState.threadShells.get(String(threadId));
          if (override !== undefined) return Effect.succeed(override);
          return base.getThreadShell(threadId).pipe(
            Effect.map((shell) =>
              shell === null
                ? null
                : {
                    ...shell,
                    runtimeMode: runtimeState.callerRuntimeMode ?? shell.runtimeMode,
                    interactionMode: runtimeState.callerInteractionMode ?? shell.interactionMode,
                  },
            ),
          );
        },
        getThreadProjection: (threadId) => {
          const projection = threadProjections?.[String(threadId)];
          return projection === undefined
            ? base.getThreadProjection(threadId)
            : Effect.succeed({
                ...McpToolAccessTestkit.idleThreadProjection(
                  McpToolAccessTestkit.liveThreadShell(threadId),
                ),
                runs: projection.runs,
                messages: projection.messages,
                ...(projection.providerThreads === undefined
                  ? {}
                  : { providerThreads: projection.providerThreads }),
              } as never);
        },
        sendToThread: (input) =>
          Effect.gen(function* () {
            const before = runtimeState.beforeSendToThread;
            if (before !== undefined) yield* before(input);
            if (input.botControl !== undefined) {
              const control = yield* Effect.serviceOption(ThreadControlStore.ThreadControlStore);
              if (Option.isSome(control)) {
                const state = yield* control.value
                  .getState(environmentId, input.threadId)
                  .pipe(Effect.orDie);
                const valid =
                  state.state === "bot_managed" &&
                  state.botId === input.botControl.botId &&
                  state.bindingId === input.botControl.bindingId &&
                  state.controlVersion === input.botControl.expectedControlVersion;
                if (!valid) {
                  return yield* Effect.fail(
                    new BotUpstreamHooks.BotOrchestrationControlRejectedError({
                      threadId: String(input.threadId),
                      commandId: String(input.commandId),
                      reason: `Thread ${input.threadId} is ${state.state} at control version ${state.controlVersion}; bot control version ${input.botControl.expectedControlVersion} was rejected.`,
                      code:
                        state.state === "user_taken_over"
                          ? "thread_not_bot_managed"
                          : "stale_control",
                    }) as never,
                  );
                }
              }
            }
            runtimeState.threadMessages.push(input);
            const runId = RunId.make(
              `run:bot-mcp-native:${input.threadId}:${String(input.commandId)}`,
            );
            if (receipts !== undefined) {
              yield* receipts
                .upsert({
                  commandId: input.commandId,
                  threadId: input.threadId,
                  commandType: "message.dispatch",
                  acceptedAt: yield* DateTime.now,
                  resultSequence: 1,
                  status: "accepted",
                  error: null,
                })
                .pipe(Effect.ignore);
            }
            return {
              dispatch: { replayed: false, sequence: 0, storedEvents: [] } as never,
              message: { id: input.messageId, threadId: input.threadId, runId } as never,
              run: { id: runId, threadId: input.threadId } as never,
              turnItem: null,
              delivery: "queued" as const,
            } satisfies ThreadManagementService.ThreadManagementSendResult;
          }),
      });
    }),
  ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer));

/**
 * The real ThreadManagementService (backed by a real Orchestrator) for the control-hook tests.
 * `sendToThread` delegates to the real dispatch path; the optional `beforeSendToThread` hook only
 * simulates a concurrent takeover, never a fabricated rejection.
 */
const layerRealOrchestratorThreadManagement = (
  runtimeState: RuntimeHarnessState,
  threadProjections?: LayerHarnessOptions["threadProjections"],
) =>
  Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const base = yield* ThreadManagementService.ThreadManagementService;
      return ThreadManagementService.ThreadManagementService.of({
        ...base,
        getThreadShell: (threadId) => {
          const override = runtimeState.threadShells.get(String(threadId));
          if (override !== undefined) return Effect.succeed(override);
          return base.getThreadShell(threadId).pipe(
            Effect.map((shell) =>
              shell === null
                ? null
                : {
                    ...shell,
                    runtimeMode: runtimeState.callerRuntimeMode ?? shell.runtimeMode,
                    interactionMode: runtimeState.callerInteractionMode ?? shell.interactionMode,
                  },
            ),
          );
        },
        getThreadProjection: (threadId) => {
          const projection = threadProjections?.[String(threadId)];
          return projection === undefined
            ? base.getThreadProjection(threadId)
            : Effect.succeed({
                ...McpToolAccessTestkit.idleThreadProjection(
                  McpToolAccessTestkit.liveThreadShell(threadId),
                ),
                runs: projection.runs,
                messages: projection.messages,
                ...(projection.providerThreads === undefined
                  ? {}
                  : { providerThreads: projection.providerThreads }),
              } as never);
        },
        sendToThread: (input) =>
          Effect.gen(function* () {
            const before = runtimeState.beforeSendToThread;
            if (before !== undefined) yield* before(input);
            return yield* base.sendToThread(input);
          }),
      });
    }),
  ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer));

const REMOTE_PEER_ENVIRONMENT_ID = EnvironmentId.make("env-remote-peer");

const layerFakePeerForwarding = (
  runtimeState: RuntimeHarnessState,
  allowedEnvironmentIds: ReadonlySet<string> = new Set([String(REMOTE_PEER_ENVIRONMENT_ID)]),
) =>
  Layer.succeed(
    PeerForwarding.PeerForwarding,
    PeerForwarding.PeerForwarding.of({
      call: ((scope, tool, environmentId, params) => {
        const record =
          typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
        if (!allowedEnvironmentIds.has(String(environmentId))) {
          return Effect.fail(
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `This environment is not linked to ${environmentId}. t3_environment_links lists the linked ones.`,
            }),
          );
        }
        if (tool.name !== "t3_thread_launch" && tool.name !== "t3_thread_send") {
          return Effect.fail(
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `The fake remote peer only handles t3_thread_launch and t3_thread_send, not ${tool.name}.`,
            }),
          );
        }
        const clientRequestId =
          typeof record["clientRequestId"] === "string" ? record["clientRequestId"] : "";
        const key = `fwd:${NodeCrypto.createHash("sha256")
          .update(`${scope.requestNamespace}\n${clientRequestId}`, "utf8")
          .digest("hex")}`;
        runtimeState.remotePeer.attempts.push({ key, environmentId, toolName: tool.name });
        if (tool.name === "t3_thread_send") {
          const threadId = String(record["threadId"] ?? "");
          const thread = [...runtimeState.remotePeer.threads.values()].find(
            (entry) => String(entry.threadId) === threadId,
          );
          if (thread === undefined) {
            return Effect.fail(
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `The fake remote peer has no thread ${threadId}.`,
              }),
            );
          }
          runtimeState.remotePeer.sends.push({ key, params: record, threadId: thread.threadId });
          return Effect.succeed({
            threadId: thread.threadId,
            messageId: MessageId.make(`message:remote-peer:${runtimeState.remotePeer.nextId}`),
            runId: thread.runId,
            status: "running",
            delivery: "queued",
          } as never);
        }
        const existing = runtimeState.remotePeer.threads.get(key);
        if (existing !== undefined) {
          return Effect.succeed({
            threadId: existing.threadId,
            projectId: ProjectId.make(
              typeof record["projectId"] === "string"
                ? record["projectId"]
                : "project:remote-peer-scratch",
            ),
            modelSelection: { instanceId: providerInstanceId, model: "mock-model" },
            runId: null,
            status: null,
          } as never);
        }
        runtimeState.remotePeer.nextId += 1;
        const created = {
          threadId: ThreadId.make(`thread:remote-peer-${runtimeState.remotePeer.nextId}`),
          runId: RunId.make(`run:remote-peer-${runtimeState.remotePeer.nextId}`),
        };
        runtimeState.remotePeer.threads.set(key, created);
        runtimeState.remotePeer.launches.push({ key, params: record });
        if (runtimeState.remotePeer.disconnectAfterCreate) {
          runtimeState.remotePeer.disconnectAfterCreate = false;
          return Effect.fail(
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message:
                "The connection to the linked environment dropped before its reply arrived. The call may still have run there. Retry a read once.",
            }),
          );
        }
        return Effect.succeed({
          threadId: created.threadId,
          projectId: ProjectId.make(
            typeof record["projectId"] === "string"
              ? record["projectId"]
              : "project:remote-peer-scratch",
          ),
          modelSelection: { instanceId: providerInstanceId, model: "mock-model" },
          runId: null,
          status: null,
        } as never);
      }) as PeerForwarding.PeerForwarding["Service"]["call"],
      readThread: () =>
        Effect.fail(new OrchestratorMcpFailure({ code: "orchestration_error", message: "unused" })),
      interruptThread: () =>
        Effect.fail(new OrchestratorMcpFailure({ code: "orchestration_error", message: "unused" })),
      waitForThread: () =>
        Effect.fail(new OrchestratorMcpFailure({ code: "orchestration_error", message: "unused" })),
      links: (scope) =>
        Effect.succeed({
          environmentId: scope.environmentId,
          links: [],
          notListed: "Not listed: not linked yet.",
        }),
    }),
  );

const layerFakePeerLinks = (runtimeState: RuntimeHarnessState) =>
  Layer.succeed(PeerLinks.PeerLinks, {
    resolve: (target: EnvironmentId) =>
      Effect.succeed({
        link: {},
        url: `http://${String(target).toLowerCase()}.test`,
        token: "fake-peer-token",
        capabilities: {},
        fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(String(input));
          const body =
            typeof init?.body === "string"
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : {};
          if (url.pathname === "/bot-switch/provision-worker") {
            runtimeState.remotePeer.provisions.push(body);
            return new Response(
              JSON.stringify({
                provisioned: true,
                machineId: body["targetMachineId"],
                botId: body["botId"],
                threadId: body["threadId"],
                bindingId: body["bindingId"],
                controlVersion: body["controlVersion"],
                homeMachineId: (body["request"] as { readonly issuer?: unknown } | undefined)
                  ?.issuer,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ error: "not_found" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      }),
  } as unknown as PeerLinks.PeerLinks["Service"]);

const layerRuntimeHarness = (
  stateDir: string,
  options?: LayerHarnessOptions,
  runtimeState: RuntimeHarnessState = makeRuntimeHarnessState(),
) => {
  const orchestratorControlHook = options?.orchestratorControlHook;
  const threadManagementLayer =
    orchestratorControlHook === undefined
      ? layerRuntimeThreadManagement(runtimeState, options?.threadProjections)
      : layerRealOrchestratorThreadManagement(runtimeState, options?.threadProjections);
  const baseLayer = McpHttpServer.layerBotToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(threadManagementLayer),
    Layer.provideMerge(
      CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(PlatformNodeCrypto.layer),
    Layer.provideMerge(layerGitAndProjectSupportFor(runtimeProjectService(runtimeState))),
  );
  const withControlHook =
    orchestratorControlHook === "unavailable"
      ? baseLayer.pipe(Layer.provideMerge(BotUpstreamHooks.layerBotOrchestrationControlHookNoop))
      : orchestratorControlHook === "real"
        ? baseLayer.pipe(Layer.provideMerge(BotRuntimeLayer.layerBotOrchestrationControlHook))
        : baseLayer;
  return withControlHook.pipe(
    Layer.provideMerge(BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false })),
    Layer.provideMerge(
      layerConversationTestSupport(
        { launchControl: options?.launchControl, providers: options?.providers },
        runtimeState,
      ),
    ),
    Layer.provideMerge(layerFakePeerForwarding(runtimeState)),
    Layer.provideMerge(layerFakePeerLinks(runtimeState)),
    Layer.orDie,
  );
};

const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });

const decodeBotWorkerDispatchResult = Schema.decodeUnknownEffect(BotWorkerDispatchResult);

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text"
    ? (JSON.parse(text.text) as Record<string, unknown>)
    : undefined;
};

const withTempDir = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-mcp-" });
    return yield* use(stateDir).pipe(
      Effect.ensuring(fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer));

/** Same, but on the real bot runtime layer; read-only snapshot trees need a writable chmod first. */
const withRuntimeDir = <A, E>(
  use: (
    stateDir: string,
    runtimeState: RuntimeHarnessState,
  ) => Effect.Effect<
    A,
    E,
    | BotRuntimeLayer.BotRuntimeServices
    | McpServer.McpServer
    | ThreadManagementService.ThreadManagementService
    | FileSystem.FileSystem
    | Path.Path
  >,
  options?: LayerHarnessOptions,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-mcp-runtime-" });
    const runtimeState = makeRuntimeHarnessState();
    return yield* use(stateDir, runtimeState).pipe(
      Effect.provide(layerRuntimeHarness(stateDir, options, runtimeState)),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const withAttachmentRuntimeDir = <A, E>(
  use: (
    stateDir: string,
    runtimeState: RuntimeHarnessState,
    config: ServerConfig.ServerConfig["Service"],
  ) => Effect.Effect<
    A,
    E,
    | BotRuntimeLayer.BotRuntimeServices
    | McpServer.McpServer
    | ThreadManagementService.ThreadManagementService
    | FileSystem.FileSystem
    | Path.Path
  >,
  options?: LayerHarnessOptions,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-mcp-attachment-runtime-" });
    const runtimeState = makeRuntimeHarnessState();
    const configContext = yield* Effect.scoped(
      Layer.build(ServerConfig.layerTest(process.cwd(), NodePath.join(stateDir, "server-config"))),
    );
    const config = Context.get(configContext, ServerConfig.ServerConfig);
    const layer = layerRuntimeHarness(stateDir, options, runtimeState).pipe(
      Layer.provideMerge(Layer.succeed(ServerConfig.ServerConfig, config)),
    );
    return yield* use(stateDir, runtimeState, config).pipe(
      Effect.provide(layer),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
          yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
      Effect.provideService(Path.Path, path),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const runGit = (cwd: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

const createTestGitRepo = (repoDir: string): void => {
  NodeFS.mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init"]);
  runGit(repoDir, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  NodeFS.writeFileSync(NodePath.join(repoDir, "README.md"), "# Worker repo\n");
  runGit(repoDir, ["add", "README.md"]);
  runGit(repoDir, [
    "-c",
    "user.name=Bot Worker Test",
    "-c",
    "user.email=bot-worker@example.com",
    "commit",
    "-m",
    "Initial commit",
  ]);
};

const seedWorkerDispatchContext = (
  botId: string,
  key = "worker",
  botOptions?: Parameters<typeof seedBot>[2],
) =>
  Effect.gen(function* () {
    yield* seedBot(botId, 1, botOptions);
    yield* bindSession({
      botId,
      threadId: boundThreadId,
      providerSessionId: boundProviderSessionId,
    });
    const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
    expect(opened.isError).toBe(false);
    const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
    const createdItem = yield* callTool(
      "bot_item_create",
      { clientRequestId: `${key}-item`, title: "Worker item", chatId },
      boundScope,
    );
    expect(createdItem.isError).toBe(false);
    const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
    return { chatId, itemId };
  });

/** Creates a real Orchestrator thread that the real control hook can gate a send on. */
const createOrchestratorWorkerThread = (commandPrefix: string, threadId: ThreadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${commandPrefix}:create`),
      threadId,
      projectId: ProjectId.make("project:mcp-test"),
      title: "Real orchestrator worker",
      modelSelection: { instanceId: providerInstanceId, model: "mock-model" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const sha256Hex = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const setBotProjectBindings = (
  botId: string,
  bindings: ReadonlyArray<{
    readonly projectId: string;
    readonly workspaceRoot?: string | null;
    readonly isPrimary?: boolean;
  }>,
) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          UPDATE bots
          SET project_bindings_json = ${JSON.stringify(bindings)}
          WHERE bot_id = ${botId}
        `,
      ),
    );
  });

const writeTinyPng = (filePath: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, TINY_PNG_BYTES);
};

const seededAt = "2026-01-01T00:00:00.000Z";

const seedChatRow = (input: {
  readonly botId: string;
  readonly chatId: string;
  readonly kind: string;
  readonly status?: string;
  readonly title?: string;
  readonly metadataJson?: string;
}) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          INSERT INTO chats (
            chat_id, bot_id, kind, title, status, metadata_json, created_epoch,
            created_at, updated_at
          ) VALUES (
            ${input.chatId},
            ${input.botId},
            ${input.kind},
            ${input.title ?? input.kind},
            ${input.status ?? "open"},
            ${input.metadataJson ?? "{}"},
            1,
            ${seededAt},
            ${seededAt}
          )
        `,
      ),
    );
  });

const seedRoomRows = (input: {
  readonly groupId: string;
  readonly name: string;
  readonly replyModeJson?: string;
  readonly members: ReadonlyArray<{
    readonly botId: string;
    readonly machineId?: string;
    readonly handle?: string;
  }>;
  readonly topics?: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* sql`
              INSERT INTO bot_groups (
                group_id, name, reply_mode_json, scope, created_at, updated_at
              ) VALUES (
                ${input.groupId},
                ${input.name},
                ${input.replyModeJson ?? '{"kind":"mentions"}'},
                'group_room',
                ${seededAt},
                ${seededAt}
              )
            `;
          for (const member of input.members) {
            const machineId = member.machineId ?? "local";
            const handle = member.handle ?? member.botId;
            yield* sql`
                INSERT INTO bot_group_members (
                  group_id, machine_id, bot_id, handle, session_id, active, joined_at, left_at
                ) VALUES (
                  ${input.groupId}, ${machineId}, ${member.botId}, ${handle},
                  NULL, 1, ${seededAt}, NULL
                )
              `;
          }
          for (const topic of input.topics ?? []) {
            yield* sql`
                INSERT INTO bot_group_threads (
                  group_id, thread_id, title, created_at, updated_at
                ) VALUES (
                  ${input.groupId}, ${topic.id}, ${topic.title}, ${seededAt}, ${seededAt}
                )
              `;
          }
        }),
      ),
    );
  });

const seedRoomMessage = (input: {
  readonly messageId: string;
  readonly groupId: string;
  readonly threadId: string;
  readonly sequence: number;
  readonly senderKind: "user" | "bot";
  readonly senderBotId?: string | null;
  readonly text: string;
  readonly clientRequestId: string;
}) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          INSERT INTO bot_group_messages (
            message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
            text, client_request_id, created_at
          ) VALUES (
            ${input.messageId}, ${input.groupId}, ${input.threadId}, ${input.sequence},
            ${input.senderKind}, ${input.senderBotId ?? null}, ${input.text},
            ${input.clientRequestId}, ${seededAt}
          )
        `,
      ),
    );
  });

const seedBot = (
  botId: string,
  activeEpoch = 1,
  options?: {
    /** null writes no preference so a bot can test missing-default failures. */
    readonly workerDefaultModelSelection?:
      | { readonly instanceId: ProviderInstanceId; readonly model: string }
      | null
      | undefined;
  },
) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const hasModelPreferencesColumn = yield* db.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(bots)`;
          return columns.some((column) => column.name === "model_preferences_json");
        }),
      ),
    );
    if (!hasModelPreferencesColumn) {
      yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql`
          INSERT INTO bots (bot_id, name, created_at, updated_at, active_epoch)
          VALUES (${botId}, ${botId}, ${seededAt}, ${seededAt}, ${activeEpoch})
        `,
        ),
      );
      return;
    }
    const modelPreferencesJson =
      options !== undefined && "workerDefaultModelSelection" in options
        ? options.workerDefaultModelSelection === null
          ? "{}"
          : JSON.stringify({
              workerDefaultModelSelection: options.workerDefaultModelSelection,
            })
        : JSON.stringify({
            workerDefaultModelSelection: {
              instanceId: providerInstanceId,
              model: "mock-model",
            },
          });
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
          INSERT INTO bots (
            bot_id, name, created_at, updated_at, active_epoch, model_preferences_json
          )
          VALUES (
            ${botId}, ${botId}, ${seededAt}, ${seededAt}, ${activeEpoch}, ${modelPreferencesJson}
          )
        `,
      ),
    );
  });

const setBotWorkerDefault = (
  botId: string,
  selection: {
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
    readonly options?: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>;
  } | null,
) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const json =
      selection === null ? "{}" : JSON.stringify({ workerDefaultModelSelection: selection });
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          UPDATE bots
          SET model_preferences_json = ${json}
          WHERE bot_id = ${botId}
        `,
      ),
    );
  });

const chatBindingFixtureBotId = "__bot_mcp_chat_binding_fixture__";

const fixtureChatIdFor = (botId: string, threadId: ThreadId) =>
  `fixture-chat-${botId}-${String(threadId).replace(/[^a-zA-Z0-9_-]/g, "-")}`;

const parseChatBindingId = (bindingId: string) => {
  const match = /^chat:(.+):g([1-9]\d*)$/.exec(bindingId);
  const generation = match === null ? undefined : Number(match[2]);
  return match?.[1] !== undefined &&
    generation !== undefined &&
    Number.isSafeInteger(generation) &&
    generation >= 1 &&
    match[2] === String(generation)
    ? { chatId: match[1], generation }
    : undefined;
};

const seedChatBindingWithSql = (
  sql: SqlClient.SqlClient,
  input: {
    readonly botId: string;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly bindingId: string;
  },
) =>
  Effect.gen(function* () {
    const tableRows = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name = 'chat_bindings'
      LIMIT 1
    `;
    if (tableRows.length === 0) return;
    const parsed = parseChatBindingId(input.bindingId);
    const chatId = parsed?.chatId ?? fixtureChatIdFor(input.botId, input.threadId);
    const generation = parsed?.generation ?? 1;
    const chatRows = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id FROM chats WHERE chat_id = ${chatId} LIMIT 1
    `;
    if (chatRows.length === 0) {
      yield* sql`
        INSERT OR IGNORE INTO bots (bot_id, name, created_at, updated_at, active_epoch)
        VALUES (
          ${chatBindingFixtureBotId},
          ${chatBindingFixtureBotId},
          ${seededAt},
          ${seededAt},
          1
        )
      `;
      yield* sql`
        INSERT INTO chats (
          chat_id,
          bot_id,
          kind,
          title,
          status,
          metadata_json,
          created_epoch,
          created_at,
          updated_at
        ) VALUES (
          ${chatId},
          ${chatBindingFixtureBotId},
          'side',
          NULL,
          'open',
          '{}',
          1,
          ${seededAt},
          ${seededAt}
        )
      `;
    }
    const environment = String(input.environmentId);
    const threadId = String(input.threadId);
    yield* sql`
      UPDATE chat_bindings
      SET is_current = 0
      WHERE is_current = 1
        AND (
          chat_id = ${chatId}
          OR (environment_id = ${environment} AND thread_id = ${threadId})
        )
    `;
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
        ${chatId},
        ${generation},
        ${input.botId},
        ${environment},
        ${threadId},
        'ready',
        NULL,
        1,
        NULL,
        ${seededAt},
        ${seededAt}
      )
      ON CONFLICT (chat_id, generation) DO UPDATE SET
        bot_id = excluded.bot_id,
        environment_id = excluded.environment_id,
        thread_id = excluded.thread_id,
        status = 'ready',
        operation_id = NULL,
        is_current = 1,
        failure_json = NULL,
        updated_at = excluded.updated_at
    `;
  });

const bindSession = (options: {
  readonly botId: string;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly instanceId?: ProviderInstanceId;
  readonly epoch?: number;
  readonly bindingId?: string;
  readonly roleKind?: "conversation" | "work";
  readonly controlVersion?: number | null;
  readonly sessionMode?: BotMcpService.BotSessionMode;
  readonly environmentId?: EnvironmentId;
}) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const instanceId = options.instanceId ?? providerInstanceId;
    const epoch = options.epoch ?? 1;
    const roleKind = options.roleKind ?? "conversation";
    const bindingEnvironmentId = options.environmentId ?? environmentId;
    const bindingId =
      options.bindingId ??
      (roleKind === "conversation"
        ? `chat:${fixtureChatIdFor(options.botId, options.threadId)}:g1`
        : `binding-${options.botId}-${options.threadId}-${options.providerSessionId}`);
    yield* db.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
            botId: options.botId,
            environmentId: bindingEnvironmentId,
            threadId: options.threadId,
            providerInstanceId: instanceId,
            providerSessionId: options.providerSessionId,
            bindingId,
            botEpoch: epoch,
            roleKind,
            controlVersion: options.controlVersion ?? 0,
            ...(options.sessionMode === undefined ? {} : { sessionMode: options.sessionMode }),
          });
          if (roleKind === "conversation") {
            yield* seedChatBindingWithSql(sql, {
              botId: options.botId,
              environmentId: bindingEnvironmentId,
              threadId: options.threadId,
              bindingId,
            });
          }
        }),
      ),
    );
  });

const setActiveEpoch = (botId: string, activeEpoch: number) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`UPDATE bots SET active_epoch = ${activeEpoch} WHERE bot_id = ${botId}`,
      ),
    );
  });

const setBotStatus = (botId: string, status: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`UPDATE bots SET status = ${status} WHERE bot_id = ${botId}`,
      ),
    );
  });

const countRevisions = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM bot_memory_revisions WHERE bot_id = ${botId}
        `,
      ),
    );
    return rows[0]?.count ?? 0;
  });

const chatBindingRow = (chatId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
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

const countItemComments = (itemId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM item_comments WHERE item_id = ${itemId}
        `,
      ),
    );
    return rows[0]?.count ?? 0;
  });

const countItems = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM items WHERE bot_id = ${botId}
        `,
      ),
    );
    return rows[0]?.count ?? 0;
  });

const countWaits = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM waits WHERE bot_id = ${botId}
        `,
      ),
    );
    return rows[0]?.count ?? 0;
  });

const pairGithubConnector = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`
          INSERT INTO connector_accounts (
            account_id,
            bot_id,
            platform,
            external_account_id,
            display_name,
            status,
            config_json,
            created_at,
            updated_at,
            revoked_at
          ) VALUES (
            ${`account-${botId}-github`},
            ${botId},
            'github',
            'octocat',
            'octocat',
            'paired',
            '{}',
            ${seededAt},
            ${seededAt},
            NULL
          )
          ON CONFLICT(bot_id, platform, external_account_id) DO UPDATE SET
            status = 'paired',
            updated_at = excluded.updated_at,
            revoked_at = NULL
        `,
      ),
    );
  });

const prKeySqlAliases = (prKey: string): readonly [string, string] => {
  const aliases = BotPrWatchBridge.botPrKeyAliases(prKey).map((alias) => alias.toLowerCase());
  return [aliases[0] ?? prKey.toLowerCase(), aliases[1] ?? aliases[0] ?? prKey.toLowerCase()];
};

const prWatchRows = (prKey: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const [alias, legacy] = prKeySqlAliases(prKey);
    return yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly watch_id: string;
            readonly bot_id: string;
            readonly item_id: string;
            readonly pr_key: string;
            readonly head_sha: string;
            readonly status: string;
            readonly wait_id: string;
            readonly deadline_at: string | null;
            readonly end_reason: string | null;
          }>`
          SELECT watch_id, bot_id, item_id, pr_key, head_sha, status, wait_id, deadline_at, end_reason
          FROM bot_pr_watches
          WHERE lower(pr_key) IN (${alias}, ${legacy})
          ORDER BY created_at ASC, watch_id ASC
        `,
      ),
    );
  });

const prWatchWakeAutomations = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    return yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly automation_id: string;
            readonly bot_id: string;
            readonly kind: string;
            readonly enabled: number;
            readonly status: string;
          }>`
          SELECT automation_id, bot_id, kind, enabled, status
          FROM automations
          WHERE bot_id = ${botId}
          ORDER BY created_at ASC, automation_id ASC
        `,
      ),
    );
  });

const prWatchDeliveries = (prKey: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const [alias, legacy] = prKeySqlAliases(prKey);
    return yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly watch_id: string;
            readonly head_sha: string;
            readonly event_kind: string;
            readonly wake_bot: number;
            readonly outcome: string;
          }>`
          SELECT watch_id, head_sha, event_kind, wake_bot, outcome
          FROM bot_pr_watch_deliveries
          WHERE lower(pr_key) IN (${alias}, ${legacy})
          ORDER BY created_at ASC, delivery_id ASC
        `,
      ),
    );
  });

/** Every external CI failure event that reached this bot as an automation run (the wake itself). */
const prWatchWakeRuns = (botId: string, prKey: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const [alias, legacy] = prKeySqlAliases(prKey);
    return yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly automation_id: string;
            readonly head_sha: string;
            readonly event_kind: string;
            readonly status: string;
          }>`
          SELECT automation_id, head_sha, event_kind, status
          FROM bot_automation_runs
          WHERE bot_id = ${botId} AND lower(pr_key) IN (${alias}, ${legacy})
          ORDER BY created_at ASC, run_id ASC
        `,
      ),
    );
  });

const activeEpoch = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly active_epoch: number }>`
          SELECT active_epoch FROM bots WHERE bot_id = ${botId}
        `,
      ),
    );
    return Number(rows[0]?.active_epoch ?? 0);
  });

const REMOTE_MACHINE_B = EnvironmentId.make("machine-b");
const REMOTE_MACHINE_H = EnvironmentId.make("machine-h");
const REMOTE_SWITCH_ID = "switch-remote-1";
const REMOTE_EPOCH = 2;

const encodeTestJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeTestJsonRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const remotePeerAuth: EnvironmentAuth.EnvironmentAuth["Service"] = {
  authenticateMcpClient: (request: { readonly headers: Record<string, string | undefined> }) => {
    const header = request.headers["authorization"] ?? "";
    const bearer = header.replace(/^Bearer /i, "");
    if (bearer !== String(REMOTE_MACHINE_B) && bearer !== String(REMOTE_MACHINE_H)) {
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

const remoteBaseLayer = (
  stateDir: string,
  machineId: EnvironmentId,
  runtimeState: RuntimeHarnessState,
  peerLinks: PeerLinks.PeerLinks["Service"],
  allowedPeerEnvironments: ReadonlySet<string>,
  threadProjections?: LayerHarnessOptions["threadProjections"],
) =>
  BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false }).pipe(
    Layer.provideMerge(layerConversationTestSupport({}, runtimeState, machineId)),
    Layer.provideMerge(layerRuntimeThreadManagement(runtimeState, threadProjections)),
    Layer.provideMerge(
      CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
    ),
    Layer.provideMerge(Layer.succeed(PeerLinks.PeerLinks, peerLinks)),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-mcp-remote-" })),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ProviderInstanceRegistry.layerEmpty),
    Layer.provideMerge(Layer.succeed(EnvironmentAuth.EnvironmentAuth, remotePeerAuth)),
    Layer.provideMerge(layerFakePeerForwarding(runtimeState, allowedPeerEnvironments)),
    Layer.provideMerge(layerGitAndProjectSupport),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(PlatformNodeCrypto.layer),
  );

type RemoteBaseServices = Layer.Success<ReturnType<typeof remoteBaseLayer>>;

type RemoteCallToolError =
  | McpSchema.McpErrorBase
  | McpSchema.InternalError
  | McpSchema.InvalidParams;

interface RemoteMachine {
  readonly machineId: EnvironmentId;
  readonly baseContext: Context.Context<RemoteBaseServices>;
  readonly runtimeState: RuntimeHarnessState;
  readonly callTool: (
    name: string,
    args: Record<string, unknown>,
    scope: McpInvocationContext.McpInvocationScope,
  ) => Effect.Effect<McpSchema.CallToolResult, RemoteCallToolError, never>;
  readonly executeTrustedHomeMcp: (
    input: BotHomeSnapshot.BotSwitchPeerHomeMcpInput,
  ) => Effect.Effect<BotHomeSnapshot.BotSwitchPeerHomeMcpResult>;
  readonly database: BotDatabase.BotDatabase["Service"];
  readonly repository: BotRepository.BotRepository["Service"];
}

const buildRemoteMachine = (
  stateDir: string,
  machineId: EnvironmentId,
  runtimeState: RuntimeHarnessState,
  peerLinks: PeerLinks.PeerLinks["Service"],
  allowedPeerEnvironments: ReadonlySet<string>,
  threadProjections?: LayerHarnessOptions["threadProjections"],
) =>
  Effect.gen(function* () {
    const baseContext = yield* Layer.build(
      remoteBaseLayer(
        stateDir,
        machineId,
        runtimeState,
        peerLinks,
        allowedPeerEnvironments,
        threadProjections,
      ),
    );
    const toolkitContext = yield* Layer.build(
      McpHttpServer.layerBotToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(Layer.succeedContext(baseContext)),
      ),
    );
    const database = yield* Effect.service(BotDatabase.BotDatabase).pipe(
      Effect.provideContext(baseContext),
    );
    const repository = yield* Effect.service(BotRepository.BotRepository).pipe(
      Effect.provideContext(baseContext),
    );
    const mcp = yield* Effect.service(BotMcpService.BotMcpService).pipe(
      Effect.provideContext(baseContext),
    );
    const callTool: RemoteMachine["callTool"] = (name, args, scope) =>
      Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        return yield* server.callTool({ name, arguments: args });
      }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
        Effect.provideContext(toolkitContext),
      );
    const executeTrustedHomeMcp: RemoteMachine["executeTrustedHomeMcp"] = (input) =>
      mcp.executeTrustedHomeMcp(input).pipe(Effect.provideContext(baseContext));
    return {
      machineId,
      baseContext,
      runtimeState,
      callTool,
      executeTrustedHomeMcp,
      database,
      repository,
    } satisfies RemoteMachine;
  }).pipe(Effect.orDie);

const withRemoteBotMachines = <A, E>(
  use: (machines: {
    readonly b: RemoteMachine;
    readonly h: RemoteMachine;
    readonly forwardedPaths: Array<string>;
    readonly prWatchCalls: Array<
      Parameters<PullRequestWatchService.PullRequestWatchService["Service"]["setWatching"]>[0]
    >;
  }) => Effect.Effect<A, E>,
  options?: {
    readonly bPeerLinks?: PeerLinks.PeerLinks["Service"] | undefined;
    readonly threadProjections?: LayerHarnessOptions["threadProjections"] | undefined;
  },
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectory({ prefix: "t3-bot-mcp-remote-" });
    const bDir = path.join(root, "machine-b");
    const hDir = path.join(root, "machine-h");
    yield* fs.makeDirectory(bDir, { recursive: true });
    yield* fs.makeDirectory(hDir, { recursive: true });
    const forwardedPaths: Array<string> = [];
    const hState = makeRuntimeHarnessState();
    const bState = makeRuntimeHarnessState();
    const handlers: Record<string, (request: Request) => Promise<Response>> = {};
    const makePeerFetch =
      (recordForwardedPath: boolean): typeof fetch =>
      (input: string | URL | Request, init?: RequestInit) => {
        const target = String(input);
        const url = new URL(target);
        if (recordForwardedPath) forwardedPaths.push(url.pathname);
        const handler = handlers[url.hostname];
        if (handler === undefined) {
          return Promise.reject(new Error(`no machine answers at ${url.hostname}`));
        }
        return handler(
          new Request(target, {
            method: init?.method ?? "POST",
            headers: new Headers(init?.headers as Record<string, string> | undefined),
            body: init?.body ?? null,
          }),
        );
      };
    const hPeerLinks = {
      resolve: (target: EnvironmentId) =>
        Effect.succeed({
          link: {},
          url: `http://${String(target).toLowerCase()}.test`,
          token: String(REMOTE_MACHINE_H),
          fetchImpl: makePeerFetch(false),
          capabilities: {},
        }),
    } as unknown as PeerLinks.PeerLinks["Service"];
    const h = yield* buildRemoteMachine(
      hDir,
      REMOTE_MACHINE_H,
      hState,
      hPeerLinks,
      new Set([String(REMOTE_MACHINE_B), String(REMOTE_MACHINE_H)]),
    );
    const prWatchCalls: Array<
      Parameters<PullRequestWatchService.PullRequestWatchService["Service"]["setWatching"]>[0]
    > = [];
    const hPrWatchService = PullRequestWatchService.PullRequestWatchService.of({
      setWatching: (input) =>
        Effect.sync(() => {
          prWatchCalls.push(input);
          const host = (input.target.host ?? "github.com").toLowerCase();
          const repository = (input.target.repository ?? "").toLowerCase();
          const number = input.target.number ?? 0;
          return {
            host,
            repository,
            number,
            url: input.target.url ?? `https://${host}/${repository}/pull/${number}`,
            watching: input.watching,
            wasWatching: false,
          };
        }),
    });
    const hWeb = HttpRouter.toWebHandler(
      BotSwitchPeerHttp.layer.pipe(
        Layer.provideMerge(Layer.succeedContext(h.baseContext)),
        Layer.provideMerge(
          Layer.succeed(PullRequestWatchService.PullRequestWatchService, hPrWatchService),
        ),
      ),
      { disableLogger: true },
    );
    handlers[`${String(REMOTE_MACHINE_H).toLowerCase()}.test`] = hWeb.handler as unknown as (
      request: Request,
    ) => Promise<Response>;
    const defaultBPeerLinks = {
      resolve: (target: EnvironmentId) =>
        Effect.succeed({
          link: {},
          url: `http://${String(target).toLowerCase()}.test`,
          token: String(REMOTE_MACHINE_B),
          fetchImpl: makePeerFetch(true),
          capabilities: {},
        }),
    } as unknown as PeerLinks.PeerLinks["Service"];
    const b = yield* buildRemoteMachine(
      bDir,
      REMOTE_MACHINE_B,
      bState,
      options?.bPeerLinks ?? defaultBPeerLinks,
      new Set([String(REMOTE_PEER_ENVIRONMENT_ID), String(REMOTE_MACHINE_H)]),
      options?.threadProjections,
    );
    const bWeb = HttpRouter.toWebHandler(
      BotSwitchPeerHttp.layer.pipe(Layer.provideMerge(Layer.succeedContext(b.baseContext))),
      { disableLogger: true },
    );
    handlers[`${String(REMOTE_MACHINE_B).toLowerCase()}.test`] = bWeb.handler as unknown as (
      request: Request,
    ) => Promise<Response>;
    return yield* use({ b, h, forwardedPaths, prWatchCalls }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Effect.promise(() => hWeb.dispose()).pipe(Effect.ignore);
          yield* Effect.promise(() => bWeb.dispose()).pipe(Effect.ignore);
          yield* BotRuntimeLayer.makeBotStateDirWritable(bDir).pipe(Effect.ignore);
          yield* BotRuntimeLayer.makeBotStateDirWritable(hDir).pipe(Effect.ignore);
          yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore);
        }).pipe(Effect.ignore),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const seedRemoteChat = (input: {
  readonly botId: string;
  readonly chatId: string;
  readonly kind: "home" | "side";
  readonly title?: string;
}) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
        INSERT INTO chats (
          chat_id, bot_id, kind, title, status, parent_chat_id, metadata_json,
          created_epoch, created_at, updated_at, archived_at, closed_at
        ) VALUES (
          ${input.chatId},
          ${input.botId},
          ${input.kind},
          ${input.title ?? null},
          'open',
          NULL,
          ${encodeTestJson({})},
          1,
          ${seededAt},
          ${seededAt},
          NULL,
          NULL
        )
      `,
      ),
    );
  });

const seedLookAroundRun = (botId: string, runId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
        INSERT INTO bot_automation_runs (
          run_id, automation_id, bot_id, trigger, dedupe_key, status, wake_bot,
          model_woken, created_at, updated_at
        ) VALUES (
          ${runId},
          ${`look-around:${botId}`},
          ${botId},
          'look-around',
          ${`look-around:${runId}`},
          'dispatching',
          1,
          1,
          ${seededAt},
          ${seededAt}
        )
      `,
      ),
    );
  });

const seedCoordinatorRow = (input: {
  readonly botId: string;
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly status?: string;
  readonly activeSwitchId: string | null;
  readonly homeMachineId: string | null;
}) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
        INSERT INTO bot_coordinator_state (
          bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
          active_switch_id, home_machine_id
        ) VALUES (
          ${input.botId},
          ${input.activeMachineId},
          ${input.activeEpoch},
          ${input.status ?? "active"},
          NULL,
          ${seededAt},
          ${input.activeSwitchId},
          ${input.homeMachineId}
        )
        ON CONFLICT(bot_id) DO UPDATE SET
          active_machine_id = excluded.active_machine_id,
          active_epoch = excluded.active_epoch,
          status = excluded.status,
          pending_switch_id = excluded.pending_switch_id,
          updated_at = excluded.updated_at,
          active_switch_id = excluded.active_switch_id,
          home_machine_id = excluded.home_machine_id
      `,
      ),
    );
  });

const countAutomations = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM automations WHERE bot_id = ${botId}
        `,
      ),
    );
    return rows[0]?.count ?? 0;
  });

const countWorkers = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM bot_workers WHERE bot_id = ${botId}
        `,
      ),
    );
    return rows[0]?.count ?? 0;
  });

const countSuggestions = (botId: string) =>
  Effect.gen(function* () {
    const db = yield* BotDatabase.BotDatabase;
    const rows = yield* db.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM bot_automation_suggestions WHERE bot_id = ${botId}
        `,
      ),
    );
    return rows[0]?.count ?? 0;
  });

const seedRemoteCoordinatorSetup = (input: {
  readonly b: RemoteMachine;
  readonly h: RemoteMachine;
  readonly botId: string;
  readonly chatId: string;
  readonly bind?: {
    readonly threadId: ThreadId;
    readonly providerSessionId: string;
    readonly bindingId?: string;
    readonly sessionMode?: BotMcpService.BotSessionMode;
  };
}) =>
  Effect.gen(function* () {
    yield* seedBot(input.botId, REMOTE_EPOCH).pipe(Effect.provideContext(input.b.baseContext));
    yield* seedBot(input.botId, REMOTE_EPOCH).pipe(Effect.provideContext(input.h.baseContext));
    for (const machine of [input.b, input.h]) {
      yield* seedCoordinatorRow({
        botId: input.botId,
        activeMachineId: String(REMOTE_MACHINE_B),
        activeEpoch: REMOTE_EPOCH,
        activeSwitchId: REMOTE_SWITCH_ID,
        homeMachineId: String(REMOTE_MACHINE_H),
      }).pipe(Effect.provideContext(machine.baseContext));
      yield* seedRemoteChat({
        botId: input.botId,
        chatId: input.chatId,
        kind: "home",
        title: "Home",
      }).pipe(Effect.provideContext(machine.baseContext));
    }
    if (input.bind !== undefined) {
      yield* bindSession({
        botId: input.botId,
        threadId: input.bind.threadId,
        providerSessionId: input.bind.providerSessionId,
        bindingId: input.bind.bindingId ?? `chat:${input.chatId}:g1`,
        epoch: REMOTE_EPOCH,
        environmentId: REMOTE_MACHINE_B,
        ...(input.bind.sessionMode === undefined ? {} : { sessionMode: input.bind.sessionMode }),
      }).pipe(Effect.provideContext(input.b.baseContext));
    }
  });

const remoteHomeMcpInput = (
  botId: string,
  overrides: Partial<BotHomeSnapshot.BotSwitchPeerHomeMcpInput> = {},
): BotHomeSnapshot.BotSwitchPeerHomeMcpInput => ({
  botId,
  operation: "item.list",
  mode: "read",
  roleKind: "conversation",
  environmentId: String(REMOTE_MACHINE_B),
  threadId: "thread-b",
  epoch: REMOTE_EPOCH,
  switchId: REMOTE_SWITCH_ID,
  callerNamespace: "bot:remote-test",
  payload: {},
  ...overrides,
});

it.effect("a bound session writes and reads bot memory with baseVersion checks", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const written = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "write-1", path: memoryPath, content: "first", baseVersion: 0 },
        boundScope,
      );
      expect(written.isError).toBe(false);
      expect(written.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 1,
        content: "first",
        epoch: 1,
        replayed: false,
      });

      const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(read.isError).toBe(false);
      expect(read.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 1,
        content: "first",
        epoch: 1,
      });

      const stale = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "write-stale",
          path: memoryPath,
          content: "second",
          baseVersion: 0,
        },
        boundScope,
      );
      expect(stale.isError).toBe(true);
      expect(declaredFailure(stale)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const updated = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "write-2",
          path: memoryPath,
          content: "second",
          baseVersion: 1,
        },
        boundScope,
      );
      expect(updated.isError).toBe(false);
      expect(updated.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 2,
        content: "second",
        replayed: false,
      });

      const readUpdated = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(readUpdated.isError).toBe(false);
      expect(readUpdated.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 2,
        content: "second",
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("P0-2: MCP writes fail while a maintenance restore holds the gate", () =>
  withRuntimeDir(() =>
    Effect.gen(function* () {
      yield* seedBot("bot-gated");
      yield* bindSession({
        botId: "bot-gated",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const gate = yield* BotRuntimeLayer.BotMaintenanceGate;
      const blocked = yield* gate.runExclusive(
        callTool(
          "bot_memory_write",
          { clientRequestId: "gated-write", path: memoryPath, content: "blocked", baseVersion: 0 },
          boundScope,
        ),
      );
      expect(blocked.isError).toBe(true);
      expect(declaredFailure(blocked)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "orchestration_error",
        message: expect.stringContaining("maintenance_restore_in_progress"),
      });
      expect(yield* countRevisions("bot-gated")).toBe(0);

      const blockedAsk = yield* gate.runExclusive(
        callTool(
          "bot_ask_owner",
          { clientRequestId: "gated-ask", title: "Blocked ask", question: "Proceed?" },
          boundScope,
        ),
      );
      expect(blockedAsk.isError).toBe(true);
      expect(declaredFailure(blockedAsk)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "orchestration_error",
        message: expect.stringContaining("maintenance_restore_in_progress"),
      });
      expect(yield* countItems("bot-gated")).toBe(0);
      expect(yield* countWaits("bot-gated")).toBe(0);

      // The identical write is accepted once the restore releases the gate.
      const allowed = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "gated-write", path: memoryPath, content: "allowed", baseVersion: 0 },
        boundScope,
      );
      expect(allowed.isError).toBe(false);
      expect(allowed.structuredContent).toMatchObject({
        botId: "bot-gated",
        content: "allowed",
        revision: 1,
        replayed: false,
      });

      // So is the ask that was rejected while the gate was held.
      const allowedAsk = yield* callTool(
        "bot_ask_owner",
        { clientRequestId: "gated-ask", title: "Allowed ask", question: "Proceed?" },
        boundScope,
      );
      expect(allowedAsk.isError).toBe(false);
      expect(allowedAsk.structuredContent).toMatchObject({
        botId: "bot-gated",
        replayed: false,
        item: { title: "Allowed ask", number: 1, status: "needs_you" },
        wait: { status: "active" },
      });
    }),
  ),
);

it.effect("replays the same clientRequestId after reopen without a duplicate revision", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      let persistedItemId = "";
      let persistedCommentId = "";
      yield* Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const written = yield* callTool(
          "bot_memory_write",
          { clientRequestId: "persist-1", path: memoryPath, content: "durable", baseVersion: 0 },
          boundScope,
        );
        expect(written.isError).toBe(false);
        expect(written.structuredContent).toMatchObject({
          botId: "bot-1",
          revision: 1,
          content: "durable",
          replayed: false,
        });
        const item = yield* callTool(
          "bot_item_create",
          { clientRequestId: "persist-item", title: "Durable item" },
          boundScope,
        );
        expect(item.isError).toBe(false);
        expect(item.structuredContent).toMatchObject({ replayed: false });
        persistedItemId = (item.structuredContent as { item: { itemId: string } }).item.itemId;
        const comment = yield* callTool(
          "bot_item_comment",
          {
            clientRequestId: "persist-comment",
            itemId: persistedItemId,
            body: "Durable comment",
          },
          boundScope,
        );
        expect(comment.isError).toBe(false);
        expect(comment.structuredContent).toMatchObject({ replayed: false });
        persistedCommentId = (comment.structuredContent as { comment: { commentId: string } })
          .comment.commentId;
        const db = yield* BotDatabase.BotDatabase;
        yield* db.close;
      }).pipe(Effect.provide(layerHarness(stateDir)));

      yield* Effect.gen(function* () {
        const replay = yield* callTool(
          "bot_memory_write",
          { clientRequestId: "persist-1", path: memoryPath, content: "durable", baseVersion: 0 },
          boundScope,
        );
        expect(replay.isError).toBe(false);
        expect(replay.structuredContent).toMatchObject({
          botId: "bot-1",
          path: memoryPath,
          revision: 1,
          content: "durable",
          epoch: 1,
          replayed: true,
        });

        const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
        expect(read.isError).toBe(false);
        expect(read.structuredContent).toMatchObject({
          botId: "bot-1",
          revision: 1,
          content: "durable",
        });
        expect(yield* countRevisions("bot-1")).toBe(1);

        const itemReplay = yield* callTool(
          "bot_item_create",
          { clientRequestId: "persist-item", title: "Durable item" },
          boundScope,
        );
        expect(itemReplay.isError).toBe(false);
        expect(itemReplay.structuredContent).toMatchObject({
          replayed: true,
          item: { itemId: persistedItemId, title: "Durable item" },
        });
        const commentReplay = yield* callTool(
          "bot_item_comment",
          {
            clientRequestId: "persist-comment",
            itemId: persistedItemId,
            body: "Durable comment",
          },
          boundScope,
        );
        expect(commentReplay.isError).toBe(false);
        expect(commentReplay.structuredContent).toMatchObject({
          replayed: true,
          comment: { commentId: persistedCommentId, body: "Durable comment" },
        });
        expect(yield* countItems("bot-1")).toBe(1);
        expect(yield* countItemComments(persistedItemId)).toBe(1);
      }).pipe(Effect.provide(layerHarness(stateDir)));
    }),
  ),
);

it.effect("rejects reusing a clientRequestId for different content", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const first = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "dup-key", path: memoryPath, content: "alpha", baseVersion: 0 },
        boundScope,
      );
      expect(first.isError).toBe(false);

      const conflict = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "dup-key", path: memoryPath, content: "beta", baseVersion: 0 },
        boundScope,
      );
      expect(conflict.isError).toBe(true);
      expect(declaredFailure(conflict)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });
      expect(JSON.stringify(declaredFailure(conflict))).toContain("dup-key");

      const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(read.structuredContent).toMatchObject({ revision: 1, content: "alpha" });
      expect(yield* countRevisions("bot-1")).toBe(1);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("rejects unbound threads and mismatched session credentials", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const ordinaryScope = threadScope(ThreadId.make("thread-ordinary"), "session-ordinary");
      const unboundRead = yield* callTool("bot_memory_read", { path: memoryPath }, ordinaryScope);
      expect(unboundRead.isError).toBe(true);
      expect(declaredFailure(unboundRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const unboundWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "unbound-write", path: memoryPath, content: "nope", baseVersion: 0 },
        ordinaryScope,
      );
      expect(unboundWrite.isError).toBe(true);
      expect(declaredFailure(unboundWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const mismatchedInstance = threadScope(
        boundThreadId,
        boundProviderSessionId,
        ProviderInstanceId.make("claude"),
      );
      const instanceRead = yield* callTool(
        "bot_memory_read",
        { path: memoryPath },
        mismatchedInstance,
      );
      expect(instanceRead.isError).toBe(true);
      expect(declaredFailure(instanceRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const mismatchedSession = threadScope(boundThreadId, "session-someone-else");
      const sessionWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "wrong-session", path: memoryPath, content: "nope", baseVersion: 0 },
        mismatchedSession,
      );
      expect(sessionWrite.isError).toBe(true);
      expect(declaredFailure(sessionWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const outsideClient: McpInvocationContext.McpInvocationScope = {
        environmentId,
        requestNamespace: "outside-client",
        thread: undefined,
        client: { sessionId: "outside", label: "CLI", access: "full-access" },
        issuedAt: 0,
        capabilities: new Set(["orchestration"] as const),
      };
      const outsideRead = yield* callTool("bot_memory_read", { path: memoryPath }, outsideClient);
      expect(outsideRead.isError).toBe(true);
      expect(declaredFailure(outsideRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "thread_credential_required",
      });

      expect(yield* countRevisions("bot-1")).toBe(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("rejects stale epoch bindings after the bot's active epoch advances", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1", 1);
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
        epoch: 1,
      });

      const accepted = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "epoch-1", path: memoryPath, content: "before", baseVersion: 0 },
        boundScope,
      );
      expect(accepted.isError).toBe(false);

      const expectedEpochMismatch = yield* callTool(
        "bot_memory_read",
        { path: memoryPath, expectedEpoch: 2 },
        boundScope,
      );
      expect(expectedEpochMismatch.isError).toBe(true);
      expect(declaredFailure(expectedEpochMismatch)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      yield* setActiveEpoch("bot-1", 2);

      const staleRead = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(staleRead.isError).toBe(true);
      expect(declaredFailure(staleRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const staleWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "epoch-2", path: memoryPath, content: "after", baseVersion: 0 },
        boundScope,
      );
      expect(staleWrite.isError).toBe(true);
      expect(declaredFailure(staleWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      expect(yield* countRevisions("bot-1")).toBe(1);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect(
  "refuses missing, needs_rebuild, and pending bindings without backfilling after restart",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const missingThreadId = ThreadId.make("thread-needs-rebuild");
        const missingScope = threadScope(missingThreadId, "session-real");
        const pendingThreadId = ThreadId.make("thread-pending-binding");
        const pendingScope = threadScope(pendingThreadId, "pending");

        yield* Effect.gen(function* () {
          yield* seedBot("bot-1");
          const db = yield* BotDatabase.BotDatabase;
          yield* db.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                // A control record and an owner-looking row must not cause TOFU auto-claiming.
                yield* sql`
                  INSERT INTO bot_thread_control (
                    environment_id, thread_id, state, bot_id, binding_id, control_version, updated_at
                  ) VALUES (
                    ${String(environmentId)}, ${String(missingThreadId)},
                    'bot_managed', 'bot-1', 'b-missing', 1, ${seededAt}
                  )
                `;
                yield* sql`
                  INSERT INTO bot_session_bindings (
                    bot_id, session_id, created_at, environment_id, thread_id,
                    provider_instance_id, provider_session_id, epoch, binding_id,
                    bot_epoch, role_kind, control_version, status, updated_at
                  ) VALUES (
                    'bot-1', 'session-real', ${seededAt}, ${String(environmentId)},
                    ${String(missingThreadId)}, 'codex', '', 1, 'b-missing',
                    1, 'conversation', 0, 'needs_rebuild', ${seededAt}
                  )
                `;
                yield* sql`
                  INSERT INTO bot_session_bindings (
                    bot_id, session_id, created_at, environment_id, thread_id,
                    provider_instance_id, provider_session_id, epoch, binding_id,
                    bot_epoch, role_kind, control_version, status, updated_at
                  ) VALUES (
                    'bot-1', 'pending', ${seededAt}, ${String(environmentId)},
                    ${String(pendingThreadId)}, 'codex', 'pending', 1, 'b-pending',
                    1, 'conversation', 0, 'active', ${seededAt}
                  )
                `;
              }),
            ),
          );
          const missingRead = yield* callTool(
            "bot_memory_read",
            { path: memoryPath },
            missingScope,
          );
          expect(missingRead.isError).toBe(true);
          expect(declaredFailure(missingRead)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "capability_denied",
          });
          const pendingRead = yield* callTool(
            "bot_memory_read",
            { path: memoryPath },
            pendingScope,
          );
          expect(pendingRead.isError).toBe(true);
          expect(declaredFailure(pendingRead)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "capability_denied",
          });
          yield* db.close;
        }).pipe(Effect.provide(layerHarness(stateDir)));

        yield* Effect.gen(function* () {
          const missingAfterRestart = yield* callTool(
            "bot_memory_read",
            { path: memoryPath },
            missingScope,
          );
          expect(missingAfterRestart.isError).toBe(true);
          expect(declaredFailure(missingAfterRestart)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "capability_denied",
          });
          const db = yield* BotDatabase.BotDatabase;
          const rows = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly session_id: string;
                  readonly provider_session_id: string;
                  readonly status: string;
                  readonly binding_id: string;
                }>`
                SELECT session_id, provider_session_id, status, binding_id
                FROM bot_session_bindings
                WHERE thread_id = ${String(missingThreadId)}
              `,
            ),
          );
          expect(rows).toEqual([
            {
              session_id: "session-real",
              provider_session_id: "",
              status: "needs_rebuild",
              binding_id: "b-missing",
            },
          ]);
        }).pipe(Effect.provide(layerHarness(stateDir)));
      }),
    ),
);

it.effect("refuses old sessions after takeover and handback until a fresh binding is issued", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      const store = yield* ThreadControlStore.ThreadControlStore;
      const threadId = ThreadId.make("thread-takeover-mcp");
      const beforeSession = "session-before-takeover";
      const bound = yield* store.bindToBot(environmentId, threadId, "bot-1", "b1", 0);
      expect(bound.controlVersion).toBe(1);
      yield* bindSession({
        botId: "bot-1",
        threadId,
        providerSessionId: beforeSession,
        bindingId: "b1",
        epoch: 1,
        roleKind: "work",
        controlVersion: 1,
      });
      const beforeScope = threadScope(threadId, beforeSession);
      const first = yield* callTool("bot_memory_read", { path: memoryPath }, beforeScope);
      expect(first.isError).toBe(false);
      expect(first.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        content: null,
      });

      const taken = yield* store.takeOverByUser(environmentId, threadId);
      expect(taken.state).toBe("user_taken_over");
      expect(taken.controlVersion).toBe(2);
      const afterTakeover = yield* callTool("bot_memory_read", { path: memoryPath }, beforeScope);
      expect(afterTakeover.isError).toBe(true);
      expect(declaredFailure(afterTakeover)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const handedBack = yield* store.handBackToBot(environmentId, threadId, "bot-1", "b1", 2);
      expect(handedBack.state).toBe("bot_managed");
      expect(handedBack.controlVersion).toBe(3);
      const afterHandbackOld = yield* callTool(
        "bot_memory_read",
        { path: memoryPath },
        beforeScope,
      );
      expect(afterHandbackOld.isError).toBe(true);
      expect(declaredFailure(afterHandbackOld)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const transferred = yield* store.transferToBot(environmentId, threadId, "bot-1", "b2", 3);
      expect(transferred.state).toBe("bot_managed");
      expect(transferred.bindingId).toBe("b2");
      expect(transferred.controlVersion).toBe(4);
      const oldStillRefused = yield* callTool("bot_memory_read", { path: memoryPath }, beforeScope);
      expect(oldStillRefused.isError).toBe(true);
      expect(declaredFailure(oldStillRefused)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const afterSession = "session-after-handover";
      yield* bindSession({
        botId: "bot-1",
        threadId,
        providerSessionId: afterSession,
        bindingId: "b2",
        epoch: 1,
        roleKind: "work",
        controlVersion: 4,
      });
      const afterScope = threadScope(threadId, afterSession);
      const freshRead = yield* callTool("bot_memory_read", { path: memoryPath }, afterScope);
      expect(freshRead.isError).toBe(false);
      expect(freshRead.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        content: null,
      });
      const oldAfterFresh = yield* callTool("bot_memory_read", { path: memoryPath }, beforeScope);
      expect(oldAfterFresh.isError).toBe(true);
      expect(declaredFailure(oldAfterFresh)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("refuses writes for paused bots, inactive coordinators, and cross-bot control", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* setBotStatus("bot-1", "paused");
      const pausedWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "paused-1", path: memoryPath, content: "nope", baseVersion: 0 },
        boundScope,
      );
      expect(pausedWrite.isError).toBe(true);
      expect(declaredFailure(pausedWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      const pausedRead = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(pausedRead.isError).toBe(false);
      yield* setBotStatus("bot-1", "active");

      const db = yield* BotDatabase.BotDatabase;
      yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
          INSERT INTO bot_coordinator_state (
            bot_id, active_machine_id, active_epoch, status, updated_at
          ) VALUES ('bot-1', ${String(environmentId)}, 1, 'recovering', ${seededAt})
        `,
        ),
      );
      const recoveringWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "recovering-1", path: memoryPath, content: "nope", baseVersion: 0 },
        boundScope,
      );
      expect(recoveringWrite.isError).toBe(true);
      expect(declaredFailure(recoveringWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
            UPDATE bot_coordinator_state
            SET status = 'active'
            WHERE bot_id = 'bot-1'
          `,
        ),
      );
      const activeWrite = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "active-1", path: memoryPath, content: "allowed", baseVersion: 0 },
        boundScope,
      );
      expect(activeWrite.isError).toBe(false);

      const crossThreadId = ThreadId.make("thread-cross-bot");
      const store = yield* ThreadControlStore.ThreadControlStore;
      yield* store.bindToBot(environmentId, crossThreadId, "bot-1", "b-cross", 0);
      yield* seedBot("bot-2");
      yield* bindSession({
        botId: "bot-2",
        threadId: crossThreadId,
        providerSessionId: "session-bot-2-cross",
        bindingId: "b-cross",
        epoch: 1,
        roleKind: "work",
        controlVersion: 1,
      });
      const crossScope = threadScope(crossThreadId, "session-bot-2-cross");
      const crossRead = yield* callTool("bot_memory_read", { path: memoryPath }, crossScope);
      expect(crossRead.isError).toBe(true);
      expect(declaredFailure(crossRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      expect(yield* countRevisions("bot-2")).toBe(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect(
  "refuses conversation writes from the old coordinator even at a matching epoch while allowing worker reports",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const botId = "bot-authority";
        yield* seedBot(botId, 1);
        const db = yield* BotDatabase.BotDatabase;
        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
              ) VALUES (
                ${botId}, ${String(environmentId)}, 1, 'active', NULL, ${seededAt}
              )
            `,
          ),
        );
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
          epoch: 1,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "authority-item", title: "Work on W", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        const initialWrite = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "authority-before",
            path: memoryPath,
            content: "before",
            baseVersion: 0,
          },
          boundScope,
        );
        expect(initialWrite.isError).toBe(false);

        // The coordinator moves to machine B at epoch 2; machine A still holds old rows.
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`UPDATE bots SET active_epoch = 2 WHERE bot_id = ${botId}`;
              yield* sql`
                UPDATE bot_coordinator_state
                SET active_machine_id = 'machine-B', active_epoch = 2, updated_at = ${seededAt}
                WHERE bot_id = ${botId}
              `;
            }),
          ),
        );

        // A forged conversation binding on A that claims the new epoch 2 is still refused.
        const forgedThreadId = ThreadId.make("thread-forged-on-a");
        yield* bindSession({
          botId,
          threadId: forgedThreadId,
          providerSessionId: "session-forged-on-a",
          epoch: 2,
        });
        const forgedScope = threadScope(forgedThreadId, "session-forged-on-a");
        const forgedWrite = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "authority-forged",
            path: memoryPath,
            content: "forged",
            baseVersion: 0,
          },
          forgedScope,
        );
        expect(forgedWrite.isError).toBe(true);
        expect(declaredFailure(forgedWrite)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
          message: expect.stringContaining("no longer the active coordinator"),
        });
        const staleWrite = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "authority-stale",
            path: memoryPath,
            content: "stale",
            baseVersion: 0,
          },
          boundScope,
        );
        expect(staleWrite.isError).toBe(true);
        expect(declaredFailure(staleWrite)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        // A real conversation binding on the new coordinator B can still write at epoch 2.
        const bThreadId = ThreadId.make("thread-conversation-on-b");
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId,
                environmentId: "machine-B",
                threadId: String(bThreadId),
                providerInstanceId,
                providerSessionId: "session-conversation-on-b",
                bindingId: "chat:b:g1",
                botEpoch: 2,
                roleKind: "conversation",
                controlVersion: 0,
              });
              yield* seedChatBindingWithSql(sql, {
                botId,
                environmentId: EnvironmentId.make("machine-B"),
                threadId: bThreadId,
                bindingId: "chat:b:g1",
              });
            }),
          ),
        );
        const bScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(bThreadId, "session-conversation-on-b"),
          environmentId: EnvironmentId.make("machine-B"),
        };
        const bWrite = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "authority-b-write",
            path: memoryPath,
            // A's successful write is revision 1 already, so B must name it as its basis.
            content: "from B",
            baseVersion: 1,
          },
          bScope,
        );
        expect(bWrite.isError).toBe(false);
        expect(bWrite.structuredContent).toMatchObject({ content: "from B", epoch: 2 });

        // A work binding on machine W reports on its item and reads memory, but coordinator-only
        // writes such as comments and memory writes stay denied on the canonical policy.
        const workerEnvironmentId = EnvironmentId.make("machine-W");
        const workerThreadId = ThreadId.make("thread-work-on-w");
        const workerBindingId = "binding-work-w";
        const store = yield* ThreadControlStore.ThreadControlStore;
        const workerControl = yield* store.bindToBot(
          workerEnvironmentId,
          workerThreadId,
          botId,
          workerBindingId,
          0,
        );
        expect(workerControl.state).toBe("bot_managed");
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMcpService.issueBotSessionBindingWithSql(sql, {
              botId,
              environmentId: String(workerEnvironmentId),
              threadId: String(workerThreadId),
              providerInstanceId,
              providerSessionId: "session-work-on-w",
              bindingId: workerBindingId,
              botEpoch: 1,
              roleKind: "work",
              controlVersion: workerControl.controlVersion,
            }),
          ),
        );
        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
              INSERT INTO bot_workers (
                worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                project_id, workspace_root, command_id, command_type, binding_id,
                outbox_action_id, bot_epoch, control_version, dispatch_status,
                created_at, updated_at, payload_json
              ) VALUES (
                'worker-on-w', 'authority-worker-w', ${botId}, ${itemId}, ${chatId}, ${chatId},
                ${String(workerEnvironmentId)}, ${String(workerThreadId)},
                ${String(workerEnvironmentId)}, 'authority-dispatch-w',
                NULL, NULL, 'command:authority-dispatch-w', 'worker.dispatch', ${workerBindingId},
                'outbox-authority-w', 1, ${workerControl.controlVersion}, 'running',
                ${seededAt}, ${seededAt}, '{}'
              )
            `,
          ),
        );
        const workerScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(workerThreadId, "session-work-on-w"),
          environmentId: workerEnvironmentId,
        };
        const report = yield* callTool(
          "bot_worker_report",
          { workerId: "worker-on-w", clientRequestId: "worker-report-w", body: "Finished on W" },
          workerScope,
        );
        expect(report.isError).toBe(false);
        expect(report.structuredContent).toMatchObject({ botId, workerId: "worker-on-w", itemId });
        const comment = yield* callTool(
          "bot_item_comment",
          { clientRequestId: "worker-comment-w", itemId, body: "Comment from W" },
          workerScope,
        );
        expect(comment.isError).toBe(true);
        expect(declaredFailure(comment)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        const workerWrite = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "worker-write-w",
            path: memoryPath,
            content: "worker must not write memory",
            baseVersion: 0,
          },
          workerScope,
        );
        expect(workerWrite.isError).toBe(true);
        expect(declaredFailure(workerWrite)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        const afterWorkerRead = yield* callTool("bot_memory_read", { path: memoryPath }, bScope);
        expect(afterWorkerRead.isError).toBe(false);
        expect(afterWorkerRead.structuredContent).toMatchObject({ content: "from B" });
        expect(yield* countRevisions(botId)).toBe(2);
        expect(yield* countItemComments(itemId)).toBe(1);
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect(
  "rejects coordinator-only MCP tools on a work binding even on the active coordinator machine while worker tools succeed",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const botId = "bot-work-escalation";
        yield* seedBot(botId);
        const db = yield* BotDatabase.BotDatabase;
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
                INSERT INTO bot_coordinator_state (
                  bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at
                ) VALUES (
                  ${botId}, ${String(environmentId)}, 1, 'active', NULL, ${seededAt}
                )
              `;
              yield* sql`
                INSERT INTO chats (
                  chat_id, bot_id, kind, title, status, metadata_json, created_epoch,
                  created_at, updated_at
                ) VALUES (
                  'chat-work-escalation', ${botId}, 'side', 'Worker chat', 'open', '{}', 1,
                  ${seededAt}, ${seededAt}
                )
              `;
              yield* sql`
                INSERT INTO items (
                  item_id, bot_id, chat_id, number, client_request_id, create_request_json,
                  title, description, done_means, status, version, snoozed_until, close_note,
                  last_activity_at, created_at, updated_at, closed_at
                ) VALUES (
                  'item-work-escalation', ${botId}, 'chat-work-escalation', 1, NULL, NULL,
                  'Work item', NULL, NULL, 'working', 1, NULL, NULL,
                  ${seededAt}, ${seededAt}, ${seededAt}, NULL
                )
              `;
            }),
          ),
        );
        const threadId = ThreadId.make("thread-work-escalation");
        const providerSessionId = "session-work-escalation";
        const bindingId = "binding-work-escalation";
        const store = yield* ThreadControlStore.ThreadControlStore;
        const control = yield* store.bindToBot(environmentId, threadId, botId, bindingId, 0);
        expect(control.state).toBe("bot_managed");
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId,
                environmentId,
                threadId,
                providerInstanceId,
                providerSessionId,
                bindingId,
                botEpoch: 1,
                roleKind: "work",
                controlVersion: control.controlVersion,
              });
              yield* sql`
                INSERT INTO bot_workers (
                  worker_id, idempotency_key, bot_id, item_id, chat_id, origin_chat_id,
                  worker_environment_id, worker_thread_id, target_environment_id, dispatch_id,
                  project_id, workspace_root, command_id, command_type, binding_id,
                  outbox_action_id, bot_epoch, control_version, dispatch_status,
                  created_at, updated_at, payload_json
                ) VALUES (
                  'worker-work-escalation', 'work-escalation-idem', ${botId},
                  'item-work-escalation', 'chat-work-escalation', 'chat-work-escalation',
                  ${String(environmentId)}, ${String(threadId)}, ${String(environmentId)},
                  'dispatch-work-escalation', NULL, NULL,
                  'command:dispatch-work-escalation', 'worker.dispatch', ${bindingId},
                  'outbox-work-escalation', 1, ${control.controlVersion}, 'running',
                  ${seededAt}, ${seededAt}, '{}'
                )
              `;
            }),
          ),
        );
        const scope = threadScope(threadId, providerSessionId);

        const coordinatorOnlyCalls = [
          [
            "bot_memory_write",
            { clientRequestId: "work-memory", path: memoryPath, content: "nope", baseVersion: 0 },
          ],
          ["bot_chat_reset", { chatId: "chat-work-reset", title: "Reset by worker" }],
          [
            "bot_automation_upsert",
            {
              automationId: "work-auto",
              name: "Worker automation",
              schedule: "FREQ=DAILY;BYHOUR=9",
              timeZone: "UTC",
              config: { prompt: "Nope" },
            },
          ],
          [
            "bot_webhook_manage",
            {
              action: "get",
              automationId: "work-auto",
            },
          ],
          [
            "bot_worker_dispatch",
            {
              clientRequestId: "work-dispatch",
              itemId: "item-work-escalation",
              chatId: "chat-work-escalation",
              targetEnvironmentId: environmentId,
              workerThreadId: "thread-work-escalation-target",
              payload: { prompt: "Nope" },
            },
          ],
          ["bot_room_list", {}],
          ["bot_room_read", { groupId: "room", threadId: "topic" }],
          [
            "bot_room_post",
            { clientRequestId: "work-room", groupId: "room", threadId: "topic", text: "Nope" },
          ],
        ] as const;
        for (const [name, args] of coordinatorOnlyCalls) {
          const denied = yield* callTool(name, args, scope);
          expect(denied.isError, name).toBe(true);
          expect(declaredFailure(denied), name).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "capability_denied",
          });
        }
        expect(yield* countRevisions(botId)).toBe(0);

        const report = yield* callTool(
          "bot_worker_report",
          {
            workerId: "worker-work-escalation",
            clientRequestId: "work-escalation-report",
            body: "Finished on the coordinator machine",
          },
          scope,
        );
        expect(report.isError).toBe(false);
        expect(report.structuredContent).toMatchObject({
          botId,
          workerId: "worker-work-escalation",
          itemId: "item-work-escalation",
          delivered: false,
        });
        const comment = yield* callTool(
          "bot_item_comment",
          {
            clientRequestId: "work-escalation-comment",
            itemId: "item-work-escalation",
            body: "Comment from work binding",
          },
          scope,
        );
        expect(comment.isError).toBe(true);
        expect(declaredFailure(comment)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        for (const [name, args] of [
          ["bot_memory_read", { path: memoryPath }],
          ["bot_chat_list", {}],
          ["bot_item_list", {}],
          ["bot_automation_list", {}],
          ["bot_worker_list", { itemId: "item-work-escalation" }],
        ] as const) {
          const allowed = yield* callTool(name, args, scope);
          expect(allowed.isError, name).toBe(false);
        }
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect(
  "fails closed without a matching current ready chat binding for conversation bindings",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* seedBot("bot-2");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
          bindingId: "chat:chat-fixture-1:g2",
        });
        const db = yield* BotDatabase.BotDatabase;
        const denied = (clientRequestId: string) =>
          Effect.gen(function* () {
            const result = yield* callTool(
              "bot_memory_write",
              { clientRequestId, path: memoryPath, content: "denied", baseVersion: 0 },
              boundScope,
            );
            expect(result.isError, clientRequestId).toBe(true);
            expect(declaredFailure(result), clientRequestId).toMatchObject({
              _tag: "OrchestratorMcpFailure",
              code: "capability_denied",
            });
          });
        const allowed = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "chat-binding-allowed",
            path: memoryPath,
            content: "allowed",
            baseVersion: 0,
          },
          boundScope,
        );
        expect(allowed.isError).toBe(false);

        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE chat_bindings
              SET bot_id = 'bot-2'
              WHERE chat_id = 'chat-fixture-1' AND generation = 2
            `,
          ),
        );
        yield* denied("chat-binding-wrong-bot");

        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE chat_bindings
              SET bot_id = 'bot-1', generation = 1
              WHERE chat_id = 'chat-fixture-1' AND generation = 2
            `,
          ),
        );
        yield* denied("chat-binding-wrong-generation");

        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE chat_bindings
              SET generation = 2, status = 'superseded'
              WHERE chat_id = 'chat-fixture-1' AND generation = 1
            `,
          ),
        );
        yield* denied("chat-binding-not-ready");

        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE chat_bindings
              SET status = 'ready', is_current = 0
              WHERE chat_id = 'chat-fixture-1' AND generation = 2
            `,
          ),
        );
        yield* denied("chat-binding-not-current");

        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              DELETE FROM chat_bindings
              WHERE chat_id = 'chat-fixture-1' AND generation = 2
            `,
          ),
        );
        yield* denied("chat-binding-missing");

        const plainThreadId = ThreadId.make("thread-plain-binding");
        const plainSessionId = "session-plain-binding";
        yield* bindSession({
          botId: "bot-1",
          threadId: plainThreadId,
          providerSessionId: plainSessionId,
          bindingId: "chat:chat-plain-binding:g1",
        });
        const plainScope = threadScope(plainThreadId, plainSessionId);
        const plainAllowed = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "plain-binding-allowed",
            path: memoryPath,
            content: "allowed",
            // Memory was already written earlier in this test, so the current revision is 1.
            baseVersion: 1,
          },
          plainScope,
        );
        expect(plainAllowed.isError).toBe(false);
        yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              DELETE FROM chat_bindings
              WHERE thread_id = ${String(plainThreadId)}
            `,
          ),
        );
        const plainDenied = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "plain-binding-missing",
            path: memoryPath,
            content: "denied",
            baseVersion: 0,
          },
          plainScope,
        );
        expect(plainDenied.isError).toBe(true);
        expect(declaredFailure(plainDenied)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect(
  "fails closed for malformed conversation binding ids even when a ready chat binding exists",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* seedBot("bot-1");
        for (const [index, bindingId] of [
          "legacy-binding",
          "chat:chat-plain-binding:g0",
          "chat:chat-plain-binding:g01",
        ].entries()) {
          const legacyThreadId = ThreadId.make(`thread-legacy-binding-${index}`);
          const legacySessionId = `session-legacy-binding-${index}`;
          yield* bindSession({
            botId: "bot-1",
            threadId: legacyThreadId,
            providerSessionId: legacySessionId,
            bindingId,
          });
          expect(yield* chatBindingRow(fixtureChatIdFor("bot-1", legacyThreadId))).toMatchObject({
            status: "ready",
            is_current: 1,
            thread_id: String(legacyThreadId),
          });
          const legacyScope = threadScope(legacyThreadId, legacySessionId);
          const read = yield* callTool("bot_memory_read", { path: memoryPath }, legacyScope);
          expect(read.isError, bindingId).toBe(true);
          expect(declaredFailure(read), bindingId).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "capability_denied",
            message: expect.stringContaining("malformed binding id"),
          });
          const write = yield* callTool(
            "bot_memory_write",
            {
              clientRequestId: `legacy-write-${index}`,
              path: memoryPath,
              content: "denied",
              baseVersion: 0,
            },
            legacyScope,
          );
          expect(write.isError, bindingId).toBe(true);
          expect(declaredFailure(write), bindingId).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "capability_denied",
          });
        }
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect("bot_chat_open fails cleanly through MCP when BotConversationService is absent", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
      expect(opened.isError).toBe(true);
      expect(declaredFailure(opened)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_unavailable",
        message:
          "BotConversationService is unavailable; cannot open or reset chats without native thread binding.",
      });
      const reset = yield* callTool("bot_chat_reset", {}, boundScope);
      expect(reset.isError).toBe(true);
      expect(declaredFailure(reset)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_unavailable",
      });
    }).pipe(
      Effect.provide(
        layerHarness(stateDir, BotSchema.BOT_FULL_MIGRATIONS, { includeConversation: false }),
      ),
    ),
  ),
);

it.effect("rejects a mismatched botId claim and keeps each bot's memory isolated", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const secondThreadId = ThreadId.make("thread-bot-two");
      const secondSessionId = "session-bot-two";
      const secondScope = threadScope(secondThreadId, secondSessionId);

      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* seedBot("bot-2");
      yield* bindSession({
        botId: "bot-2",
        threadId: secondThreadId,
        providerSessionId: secondSessionId,
      });

      const secondPath = "memory/second.md";
      const secondWritten = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "second-1", path: secondPath, content: "bot-2 secret", baseVersion: 0 },
        secondScope,
      );
      expect(secondWritten.isError).toBe(false);
      expect(secondWritten.structuredContent).toMatchObject({
        botId: "bot-2",
        revision: 1,
        content: "bot-2 secret",
      });

      const spoofedRead = yield* callTool(
        "bot_memory_read",
        { path: secondPath, botId: "bot-2" },
        boundScope,
      );
      expect(spoofedRead.isError).toBe(true);
      expect(declaredFailure(spoofedRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const spoofedWrite = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "spoof-1",
          path: secondPath,
          content: "hijacked",
          botId: "bot-2",
          baseVersion: 0,
        },
        boundScope,
      );
      expect(spoofedWrite.isError).toBe(true);
      expect(declaredFailure(spoofedWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const isolatedRead = yield* callTool("bot_memory_read", { path: secondPath }, boundScope);
      expect(isolatedRead.isError).toBe(false);
      expect(isolatedRead.structuredContent).toMatchObject({
        botId: "bot-1",
        revision: 0,
        content: null,
      });

      const secondRead = yield* callTool("bot_memory_read", { path: secondPath }, secondScope);
      expect(secondRead.isError).toBe(false);
      expect(secondRead.structuredContent).toMatchObject({
        botId: "bot-2",
        revision: 1,
        content: "bot-2 secret",
      });
      expect(yield* countRevisions("bot-2")).toBe(1);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("undoes bot memory revisions idempotently with clientRequestId", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const first = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "m-1", path: memoryPath, content: "# v1", baseVersion: 0 },
        boundScope,
      );
      expect(first.isError).toBe(false);
      const second = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "m-2", path: memoryPath, content: "# v2", baseVersion: 1 },
        boundScope,
      );
      expect(second.isError).toBe(false);

      const undo = yield* callTool(
        "bot_memory_undo",
        { clientRequestId: "undo-1", revision: 1 },
        boundScope,
      );
      expect(undo.isError).toBe(false);
      expect(undo.structuredContent).toMatchObject({
        botId: "bot-1",
        path: memoryPath,
        revision: 3,
        content: "# v1",
        revertedFromRevision: 1,
        epoch: 1,
        replayed: false,
      });

      const replay = yield* callTool(
        "bot_memory_undo",
        { clientRequestId: "undo-1", revision: 1 },
        boundScope,
      );
      expect(replay.isError).toBe(false);
      expect(replay.structuredContent).toMatchObject({
        revision: 3,
        content: "# v1",
        revertedFromRevision: 1,
        replayed: true,
      });
      expect(yield* countRevisions("bot-1")).toBe(3);

      const conflict = yield* callTool(
        "bot_memory_undo",
        { clientRequestId: "undo-1", revision: 2 },
        boundScope,
      );
      expect(conflict.isError).toBe(true);
      expect(declaredFailure(conflict)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const missing = yield* callTool("bot_memory_undo", { revision: 99 }, boundScope);
      expect(missing.isError).toBe(true);
      expect(declaredFailure(missing)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(read.structuredContent).toMatchObject({ revision: 3, content: "# v1" });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect(
  "replaying an old memory undo after a newer write keeps the newer revision and snapshot on Home",
  () =>
    withRuntimeDir((_stateDir) =>
      Effect.gen(function* () {
        const snapshot = yield* BotHomeSnapshot.BotHomeSnapshot;
        const botId = "bot-undo-replay";
        yield* seedBot(botId, 1);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
          epoch: 1,
        });
        const first = yield* callTool(
          "bot_memory_write",
          { clientRequestId: "replay-write-1", path: memoryPath, content: "# v1", baseVersion: 0 },
          boundScope,
        );
        expect(first.isError).toBe(false);
        const second = yield* callTool(
          "bot_memory_write",
          { clientRequestId: "replay-write-2", path: memoryPath, content: "# v2", baseVersion: 1 },
          boundScope,
        );
        expect(second.isError).toBe(false);
        const undo = yield* callTool(
          "bot_memory_undo",
          { clientRequestId: "replay-undo-1", revision: 1 },
          boundScope,
        );
        expect(undo.isError, JSON.stringify(declaredFailure(undo))).toBe(false);
        expect(undo.structuredContent).toMatchObject({
          revision: 3,
          content: "# v1",
          replayed: false,
        });
        const newest = yield* callTool(
          "bot_memory_write",
          { clientRequestId: "replay-write-3", path: memoryPath, content: "# v4", baseVersion: 3 },
          boundScope,
        );
        expect(newest.isError, JSON.stringify(declaredFailure(newest))).toBe(false);
        expect(newest.structuredContent).toMatchObject({ revision: 4, content: "# v4" });

        const replay = yield* callTool(
          "bot_memory_undo",
          { clientRequestId: "replay-undo-1", revision: 1 },
          boundScope,
        );
        expect(replay.isError, JSON.stringify(declaredFailure(replay))).toBe(false);
        expect(replay.structuredContent).toMatchObject({
          revision: 3,
          content: "# v1",
          replayed: true,
        });

        const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
        expect(read.structuredContent).toMatchObject({ revision: 4, content: "# v4" });
        const snapshotFile = Option.getOrThrow(yield* snapshot.readFile(botId, memoryPath));
        expect(snapshotFile.content).toBe("# v4");
        expect((yield* snapshot.exportSnapshotManifest(botId)).version).toBe(4);
      }),
    ),
);

it.effect(
  "searches only the bound bot's memory, forgets durably with a tombstone, and undo restores it",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const secondThreadId = ThreadId.make("thread-search-bot-two");
        const secondSessionId = "session-search-bot-two";
        const secondScope = threadScope(secondThreadId, secondSessionId);
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        yield* seedBot("bot-2");
        yield* bindSession({
          botId: "bot-2",
          threadId: secondThreadId,
          providerSessionId: secondSessionId,
        });

        const memory = "# Memory\n- 2026-12-01 deploy at noon\n- 2026-12-02 lunch\n";
        for (const [path, content] of [
          ["MEMORY.md", memory],
          ["memory/release.md", "- deploy checklist\n"],
          ["memory/journal/nested.md", "- deploy nested\n"],
          ["SOUL.md", "- deploy soul\n"],
        ] as const) {
          const written = yield* callTool(
            "bot_memory_write",
            { clientRequestId: `seed-${path}`, path, content, baseVersion: 0 },
            boundScope,
          );
          expect(written.isError, JSON.stringify(declaredFailure(written))).toBe(false);
        }
        const other = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "seed-other",
            path: "MEMORY.md",
            content: "- deploy other bot\n",
            baseVersion: 0,
          },
          secondScope,
        );
        expect(other.isError).toBe(false);

        const all = yield* callTool("bot_memory_search", { query: "deploy" }, boundScope);
        expect(all.isError, JSON.stringify(declaredFailure(all))).toBe(false);
        expect(all.structuredContent).toMatchObject({
          botId: "bot-1",
          query: "deploy",
          truncated: false,
          scannedFiles: 2,
        });
        expect(
          (all.structuredContent as { results: ReadonlyArray<{ path: string }> }).results.map(
            (match) => match.path,
          ),
        ).toEqual(["MEMORY.md", "memory/release.md"]);

        const capped = yield* callTool(
          "bot_memory_search",
          { query: "deploy", limit: 1 },
          boundScope,
        );
        expect(capped.isError).toBe(false);
        expect(capped.structuredContent).toMatchObject({ truncated: true });
        expect(
          (capped.structuredContent as { results: ReadonlyArray<unknown> }).results,
        ).toHaveLength(1);

        const preForget = yield* callTool("bot_memory_read", { path: "MEMORY.md" }, boundScope);
        expect(preForget.structuredContent).toMatchObject({ revision: 1, content: memory });
        const beforeForgetRevisions = yield* countRevisions("bot-1");
        const forgotten = yield* callTool(
          "bot_memory_forget",
          { fact: "deploy at noon", clientRequestId: "forget-1" },
          boundScope,
        );
        expect(forgotten.isError, JSON.stringify(declaredFailure(forgotten))).toBe(false);
        const forgetContent = forgotten.structuredContent as {
          readonly forgotten: boolean;
          readonly removed: number;
          readonly replayed: boolean;
          readonly revision: number;
          readonly content: string;
          readonly files: ReadonlyArray<{ readonly path: string; readonly revision: number }>;
        };
        expect(forgetContent).toMatchObject({
          botId: "bot-1",
          forgotten: true,
          removed: 1,
          replayed: false,
        });
        expect(forgetContent.content).not.toContain("deploy at noon");
        expect(forgetContent.content).toContain("lunch");
        expect(forgetContent.files.map((file) => file.path)).toEqual(["MEMORY.md"]);
        expect(yield* countRevisions("bot-1")).toBe(beforeForgetRevisions + 1);

        const noonSearch = yield* callTool("bot_memory_search", { query: "noon" }, boundScope);
        expect(noonSearch.isError).toBe(false);
        expect(noonSearch.structuredContent).toMatchObject({ results: [] });

        const replay = yield* callTool(
          "bot_memory_forget",
          { fact: "deploy at noon", clientRequestId: "forget-1" },
          boundScope,
        );
        expect(replay.isError).toBe(false);
        expect(replay.structuredContent).toMatchObject({
          forgotten: true,
          removed: 0,
          replayed: true,
          revision: forgetContent.revision,
        });
        expect(yield* countRevisions("bot-1")).toBe(beforeForgetRevisions + 1);

        const resurrect = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "resurrect-1",
            path: "MEMORY.md",
            content: `${forgetContent.content}- 2026-12-03 deploy at noon\n`,
            baseVersion: forgetContent.revision,
          },
          boundScope,
        );
        expect(resurrect.isError).toBe(true);
        expect(declaredFailure(resurrect)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(
          (yield* callTool("bot_memory_read", { path: "MEMORY.md" }, boundScope)).structuredContent,
        ).toMatchObject({ content: forgetContent.content });

        const undone = yield* callTool(
          "bot_memory_undo",
          { clientRequestId: "undo-forget-1", revision: 1 },
          boundScope,
        );
        expect(undone.isError, JSON.stringify(declaredFailure(undone))).toBe(false);
        expect(undone.structuredContent).toMatchObject({ content: memory });
        const restored = yield* callTool("bot_memory_search", { query: "noon" }, boundScope);
        expect(restored.isError).toBe(false);
        expect(restored.structuredContent).toMatchObject({
          results: [{ path: "MEMORY.md", line: 2, text: "- 2026-12-01 deploy at noon" }],
        });
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect("a tidy-up's removed lines stay guarded from stale MEMORY.md writes for 14 days", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-tidy-guard");
      yield* bindSession({
        botId: "bot-tidy-guard",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const memory = [
        "# Memory",
        "- 2026-12-01 09:00 Fact alpha",
        "- 2026-12-01 10:00 Fact beta",
        "- 2026-12-01 11:00 Fact gamma",
        "- 2026-12-01 12:00 Fact delta",
        "- 2026-12-01 13:00 Fact epsilon",
      ].join("\n");
      const seeded = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "seed-tidy-guard", path: "MEMORY.md", content: memory, baseVersion: 0 },
        boundScope,
      );
      expect(seeded.isError).toBe(false);
      const tidiedContent = memory
        .split("\n")
        .filter((line) => !line.includes("Fact alpha"))
        .join("\n");
      const tidiedWrite = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "tidy-guard-removed",
          path: "MEMORY.md",
          content: tidiedContent,
          baseVersion: 1,
        },
        boundScope,
      );
      expect(tidiedWrite.isError, JSON.stringify(declaredFailure(tidiedWrite))).toBe(false);
      const tidyRevision = (tidiedWrite.structuredContent as { revision: number }).revision;
      const removedLine = memory.split("\n").find((line) => line.includes("Fact alpha")) ?? "";
      const tidyMillis = DateTime.toEpochMillis(DateTime.makeUnsafe("2027-01-01T10:00:00.000Z"));
      const database = yield* BotDatabase.BotDatabase;
      yield* database.transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          BotMemoryState.writeBotMemoryState(
            sql,
            "bot-tidy-guard",
            BotMemoryState.recordTidyUpRemovedLines(
              BotMemoryState.emptyBotMemoryState(),
              [removedLine],
              tidyMillis,
              tidyMillis,
            ),
            "2027-01-01T10:00:00.000Z",
          ),
        ),
      );

      const stale = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "stale-readd-1",
          path: "MEMORY.md",
          content: memory,
          baseVersion: tidyRevision,
        },
        boundScope,
      );
      expect(stale.isError).toBe(true);
      expect(declaredFailure(stale)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const fresh = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "fresh-write-1",
          path: "MEMORY.md",
          content: `${tidiedContent}\n- 2027-01-02 14:00 Fact zeta\n`,
          baseVersion: tidyRevision,
        },
        boundScope,
      );
      expect(fresh.isError, JSON.stringify(declaredFailure(fresh))).toBe(false);
      expect(fresh.structuredContent).toMatchObject({ revision: tidyRevision + 1 });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("opens, lists and resets chats on the bound bot", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const empty = yield* callTool("bot_chat_list", {}, boundScope);
      expect(empty.isError).toBe(false);
      expect(empty.structuredContent).toMatchObject({ botId: "bot-1", chats: [] });

      const openedHome = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
      expect(openedHome.isError).toBe(false);
      expect(openedHome.structuredContent).toMatchObject({
        botId: "bot-1",
        epoch: 1,
        created: true,
        chat: {
          kind: "home",
          status: "open",
          title: "Home",
          environmentId: String(environmentId),
          locationState: "ready",
          threadId: expect.stringMatching(/^thread:bot-mcp-native-/),
          metadata: {
            environmentId: String(environmentId),
            locationState: "ready",
            threadId: expect.stringMatching(/^thread:bot-mcp-native-/),
          },
        },
      });
      const openedHomeContent = openedHome.structuredContent as {
        chat: { chatId: string; metadata: { threadId: string } };
      };
      const homeChatId = openedHomeContent.chat.chatId;
      const homeThreadId = openedHomeContent.chat.metadata.threadId;
      const homeBinding = yield* chatBindingRow(homeChatId);
      expect(homeBinding).toMatchObject({
        status: "ready",
        is_current: 1,
        thread_id: homeThreadId,
        environment_id: String(environmentId),
      });

      const homeAgain = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
      expect(homeAgain.isError).toBe(false);
      expect(homeAgain.structuredContent).toMatchObject({
        created: false,
        chat: { chatId: homeChatId, metadata: { threadId: homeThreadId } },
      });

      const side = yield* callTool(
        "bot_chat_open",
        { kind: "side", title: "Side investigation", chatId: "chat-side-1" },
        boundScope,
      );
      expect(side.isError).toBe(false);
      expect(side.structuredContent).toMatchObject({
        created: true,
        chat: {
          chatId: "chat-side-1",
          kind: "side",
          title: "Side investigation",
          parentChatId: homeChatId,
          metadata: {
            parentChatId: homeChatId,
            environmentId: String(environmentId),
            locationState: "ready",
            threadId: expect.stringMatching(/^thread:bot-mcp-native-/),
          },
        },
      });
      const sideThreadId = (side.structuredContent as { chat: { metadata: { threadId: string } } })
        .chat.metadata.threadId;
      const sideBinding = yield* chatBindingRow("chat-side-1");
      expect(sideBinding).toMatchObject({
        status: "ready",
        is_current: 1,
        thread_id: sideThreadId,
        environment_id: String(environmentId),
      });

      const sideAgain = yield* callTool(
        "bot_chat_open",
        { kind: "side", title: "Side investigation", chatId: "chat-side-1" },
        boundScope,
      );
      expect(sideAgain.isError).toBe(false);
      expect(sideAgain.structuredContent).toMatchObject({
        created: false,
        chat: { chatId: "chat-side-1", metadata: { threadId: sideThreadId } },
      });

      const listed = yield* callTool("bot_chat_list", {}, boundScope);
      expect(listed.isError).toBe(false);
      expect((listed.structuredContent as { chats: ReadonlyArray<unknown> }).chats).toHaveLength(2);
      const sideOnly = yield* callTool("bot_chat_list", { kind: "side" }, boundScope);
      expect(sideOnly.structuredContent).toMatchObject({
        chats: [{ chatId: "chat-side-1" }],
      });

      const reset = yield* callTool(
        "bot_chat_reset",
        {
          chatId: "chat-home-2",
          title: "Fresh home",
          metadata: { customNote: "kept", environmentId: "spoofed", threadId: "spoofed" },
        },
        boundScope,
      );
      expect(reset.isError).toBe(false);
      expect(reset.structuredContent).toMatchObject({
        botId: "bot-1",
        epoch: 1,
        previousChatId: homeChatId,
        archivedChat: {
          chatId: homeChatId,
          status: "archived",
          environmentId: String(environmentId),
          locationState: "closed",
          threadId: homeThreadId,
          metadata: {
            environmentId: String(environmentId),
            locationState: "closed",
            threadId: homeThreadId,
          },
        },
        chat: {
          chatId: "chat-home-2",
          kind: "home",
          status: "open",
          title: "Fresh home",
          environmentId: String(environmentId),
          locationState: "ready",
          threadId: expect.stringMatching(/^thread:bot-mcp-native-/),
          metadata: {
            customNote: "kept",
            environmentId: String(environmentId),
            threadId: expect.stringMatching(/^thread:bot-mcp-native-/),
          },
        },
        homeChat: {
          chatId: "chat-home-2",
          kind: "home",
          status: "open",
          title: "Fresh home",
          environmentId: String(environmentId),
          locationState: "ready",
          threadId: expect.stringMatching(/^thread:bot-mcp-native-/),
          metadata: {
            previousChatId: homeChatId,
            customNote: "kept",
            environmentId: String(environmentId),
            locationState: "ready",
            threadId: expect.stringMatching(/^thread:bot-mcp-native-/),
          },
        },
      });
      const resetThreadId = (
        reset.structuredContent as { homeChat: { metadata: { threadId: string } } }
      ).homeChat.metadata.threadId;
      expect(resetThreadId).not.toBe(homeThreadId);
      const listedAfterReset = yield* callTool("bot_chat_list", { kind: "home" }, boundScope);
      const listedChats = (
        listedAfterReset.structuredContent as {
          chats: ReadonlyArray<{ chatId: string; title: string; metadata: unknown }>;
        }
      ).chats;
      expect(listedChats.find((chat) => chat.chatId === "chat-home-2")).toMatchObject({
        chatId: "chat-home-2",
        title: "Fresh home",
        metadata: {
          customNote: "kept",
          environmentId: String(environmentId),
          threadId: resetThreadId,
        },
      });
      expect(yield* chatBindingRow(homeChatId)).toMatchObject({
        status: "superseded",
        is_current: 0,
        thread_id: homeThreadId,
      });
      expect(yield* chatBindingRow("chat-home-2")).toMatchObject({
        status: "ready",
        is_current: 1,
        thread_id: resetThreadId,
        environment_id: String(environmentId),
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("bot_chat_reset rejects another bot's chat id without launching a thread", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const bot1Home = yield* callTool(
        "bot_chat_open",
        { kind: "home", chatId: "chat-owned-by-bot-1", title: "Bot one home" },
        boundScope,
      );
      expect(bot1Home.isError).toBe(false);

      yield* seedBot("bot-2");
      const bot2ThreadId = ThreadId.make("thread-bot-two-chat");
      const bot2SessionId = "session-bot-two-chat";
      yield* bindSession({
        botId: "bot-2",
        threadId: bot2ThreadId,
        providerSessionId: bot2SessionId,
      });
      const bot2Scope = threadScope(bot2ThreadId, bot2SessionId);
      const launchesBefore = launchCount;
      const reset = yield* callTool("bot_chat_reset", { chatId: "chat-owned-by-bot-1" }, bot2Scope);
      expect(reset.isError).toBe(true);
      expect(declaredFailure(reset)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: expect.stringMatching(/^(invalid_request|conflict)$/),
      });
      expect(launchCount).toBe(launchesBefore);
      expect(yield* chatBindingRow("chat-owned-by-bot-1")).toMatchObject({
        status: "ready",
        is_current: 1,
      });
      const stillOpen = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
      expect(stillOpen.isError).toBe(false);
      expect(stillOpen.structuredContent).toMatchObject({
        created: false,
        chat: { chatId: "chat-owned-by-bot-1" },
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect(
  "bot_room_list and bot_room_read expose only exact active membership and bound topic history",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* seedBot("bot-2");
        yield* seedChatRow({ botId: "bot-1", chatId: "chat-room-home", kind: "home" });
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
          bindingId: "chat:chat-room-home:g1",
        });
        yield* seedRoomRows({
          groupId: "empty-room",
          name: "Empty room",
          members: [
            { botId: "bot-1", machineId: "local", handle: "Alice" },
            { botId: "bot-2", machineId: "mac-mini", handle: "Bob" },
          ],
        });
        yield* seedRoomRows({
          groupId: "topic-room",
          name: "Topic room",
          members: [
            { botId: "bot-1", machineId: "local", handle: "Alice" },
            { botId: "bot-2", machineId: "local", handle: "Bob" },
          ],
          topics: [
            { id: "t1", title: "Topic one" },
            { id: "t2", title: "Topic two" },
          ],
        });
        yield* seedRoomRows({
          groupId: "other-room",
          name: "Other room",
          members: [{ botId: "bot-2", machineId: "local", handle: "Bob" }],
          topics: [{ id: "other-topic", title: "Other" }],
        });
        yield* seedRoomMessage({
          messageId: "msg-t1-1",
          groupId: "topic-room",
          threadId: "t1",
          sequence: 1,
          senderKind: "user",
          text: "hello topic one",
          clientRequestId: "seed-t1-1",
        });
        yield* seedRoomMessage({
          messageId: "msg-t1-2",
          groupId: "topic-room",
          threadId: "t1",
          sequence: 2,
          senderKind: "bot",
          senderBotId: "bot-2",
          text: "@Alice hi from Bob",
          clientRequestId: "seed-t1-2",
        });
        yield* seedRoomMessage({
          messageId: "msg-t2-1",
          groupId: "topic-room",
          threadId: "t2",
          sequence: 3,
          senderKind: "user",
          text: "private topic two",
          clientRequestId: "seed-t2-1",
        });
        yield* seedRoomMessage({
          messageId: "msg-other-1",
          groupId: "other-room",
          threadId: "other-topic",
          sequence: 1,
          senderKind: "user",
          text: "other tenant secret",
          clientRequestId: "seed-other-1",
        });

        const listed = yield* callTool("bot_room_list", {}, boundScope);
        expect(listed.isError, JSON.stringify(declaredFailure(listed))).toBe(false);
        expect(listed.structuredContent).toMatchObject({
          botId: "bot-1",
          epoch: 1,
          hostMachineId: String(environmentId),
          roomsTruncated: false,
          rooms: [
            {
              groupId: "empty-room",
              name: "Empty room",
              hostMachineId: String(environmentId),
              self: { botId: "bot-1", handle: "Alice", machineId: "local", available: true },
              members: [
                { botId: "bot-1", handle: "Alice", available: true },
                { botId: "bot-2", handle: "Bob", machineId: "mac-mini", available: false },
              ],
              topics: [],
              topicsTruncated: false,
            },
            {
              groupId: "topic-room",
              name: "Topic room",
              topics: [
                { threadId: "t1", title: "Topic one" },
                { threadId: "t2", title: "Topic two" },
              ],
              topicsTruncated: false,
            },
          ],
        });
        const roomIds = (
          listed.structuredContent as { rooms: ReadonlyArray<{ groupId: string }> }
        ).rooms.map((room) => room.groupId);
        expect(roomIds).not.toContain("other-room");

        const newest = yield* callTool(
          "bot_room_read",
          { groupId: "topic-room", threadId: "t1", limit: 1 },
          boundScope,
        );
        expect(newest.isError, JSON.stringify(declaredFailure(newest))).toBe(false);
        expect(newest.structuredContent).toMatchObject({
          botId: "bot-1",
          epoch: 1,
          topic: { threadId: "t1", title: "Topic one" },
          messages: [
            {
              messageId: "msg-t1-2",
              threadId: "t1",
              senderKind: "bot",
              senderBotId: "bot-2",
              senderHandle: "Bob",
              text: "@Alice hi from Bob",
              textTruncated: false,
            },
          ],
          hasMoreOlder: true,
          nextBeforeSequence: 2,
        });
        const older = yield* callTool(
          "bot_room_read",
          { groupId: "topic-room", threadId: "t1", limit: 1, beforeSequence: 2 },
          boundScope,
        );
        expect(older.isError).toBe(false);
        expect(older.structuredContent).toMatchObject({
          messages: [{ messageId: "msg-t1-1", text: "hello topic one" }],
          hasMoreOlder: false,
          nextBeforeSequence: null,
        });
        expect(
          (older.structuredContent as { messages: ReadonlyArray<{ text: string }> }).messages
            .map((message) => message.text)
            .join(" "),
        ).not.toContain("private topic two");

        const missingTopic = yield* callTool(
          "bot_room_read",
          { groupId: "topic-room", threadId: "missing-topic" },
          boundScope,
        );
        expect(missingTopic.isError).toBe(true);
        expect(declaredFailure(missingTopic)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        const db = yield* BotDatabase.BotDatabase;
        const threads = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ readonly thread_id: string }>`
              SELECT thread_id FROM bot_group_threads
              WHERE group_id = 'topic-room'
              ORDER BY thread_id ASC
            `,
          ),
        );
        expect(threads.map((row) => row.thread_id)).toEqual(["t1", "t2"]);

        const otherRoom = yield* callTool(
          "bot_room_read",
          { groupId: "other-room", threadId: "other-topic" },
          boundScope,
        );
        expect(otherRoom.isError).toBe(true);
        expect(declaredFailure(otherRoom)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        const missingRoom = yield* callTool(
          "bot_room_read",
          { groupId: "missing-room", threadId: "other-topic" },
          boundScope,
        );
        expect(missingRoom.isError).toBe(true);
        const missingRoomFailure = declaredFailure(missingRoom);
        expect(missingRoomFailure).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_unavailable",
        });
        expect(String(missingRoomFailure?.["message"])).toContain(
          "no trusted room-store peer transport",
        );

        const bot2ThreadId = ThreadId.make("thread-room-bot-2");
        const bot2SessionId = "session-room-bot-2";
        yield* bindSession({
          botId: "bot-2",
          threadId: bot2ThreadId,
          providerSessionId: bot2SessionId,
          bindingId: "chat:chat-room-home-bot2:g1",
        });
        const bot2Scope = threadScope(bot2ThreadId, bot2SessionId);
        const bot2List = yield* callTool("bot_room_list", {}, bot2Scope);
        expect(bot2List.isError).toBe(false);
        expect(
          (bot2List.structuredContent as { rooms: ReadonlyArray<{ groupId: string }> }).rooms.map(
            (room) => room.groupId,
          ),
        ).toContain("other-room");
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect(
  "bot_room_post requires an owner-directed Home run and posts once with explicit target and idempotent replay",
  () =>
    withTempDir((stateDir) => {
      const projections: Record<
        string,
        {
          runs: Array<Record<string, unknown>>;
          messages: Array<Record<string, unknown>>;
        }
      > = {
        [String(boundThreadId)]: {
          runs: [{ id: "run-owner-1", status: "running", userMessageId: "msg-owner-1" }],
          messages: [
            {
              id: "msg-owner-1",
              role: "user",
              createdBy: "user",
              creationSource: "web",
              text: "Please tell Bob in the room",
            },
          ],
        },
      };
      return Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* seedBot("bot-2");
        yield* seedBot("bot-3");
        yield* seedChatRow({ botId: "bot-1", chatId: "chat-post-home", kind: "home" });
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
          bindingId: "chat:chat-post-home:g1",
        });
        yield* seedRoomRows({
          groupId: "room-main",
          name: "Main room",
          members: [
            { botId: "bot-1", machineId: "local", handle: "Alice" },
            { botId: "bot-2", machineId: "local", handle: "Bob" },
            { botId: "bot-3", machineId: "local", handle: "Carol" },
          ],
          topics: [{ id: "topic-1", title: "Release topic" }],
        });
        yield* seedRoomRows({
          groupId: "room-other",
          name: "Other room",
          members: [{ botId: "bot-2", machineId: "local", handle: "Bob" }],
          topics: [{ id: "topic-x", title: "X" }],
        });

        const posted = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-1",
            groupId: "room-main",
            threadId: "topic-1",
            text: "@Bob please check the release",
          },
          boundScope,
        );
        expect(posted.isError, JSON.stringify(declaredFailure(posted))).toBe(false);
        expect(posted.structuredContent).toMatchObject({
          botId: "bot-1",
          epoch: 1,
          groupId: "room-main",
          threadId: "topic-1",
          replayed: false,
          targets: ["bot-2"],
          hopDepth: 0,
          nextHopDepth: 1,
          loopStopped: false,
          turnGeneration: 0,
          message: {
            groupId: "room-main",
            threadId: "topic-1",
            senderKind: "bot",
            senderBotId: "bot-1",
            senderHandle: "Alice",
            text: "@Bob please check the release",
            mentionedAll: false,
          },
        });
        const messageId = (posted.structuredContent as { message: { messageId: string } }).message
          .messageId;

        const replay = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-1",
            groupId: "room-main",
            threadId: "topic-1",
            text: "@Bob please check the release",
          },
          boundScope,
        );
        expect(replay.isError).toBe(false);
        expect(replay.structuredContent).toMatchObject({
          replayed: true,
          message: { messageId },
        });

        const db = yield* BotDatabase.BotDatabase;
        const countMessages = () =>
          db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly count: number }>`
                SELECT COUNT(*) AS count FROM bot_group_messages
                WHERE group_id = 'room-main' AND thread_id = 'topic-1'
              `,
            ),
          );
        const rowsAfterReplay = yield* countMessages();
        expect(rowsAfterReplay[0]?.count).toBe(1);
        const turnRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ readonly active_turns_json: string }>`
              SELECT active_turns_json FROM bot_group_turn_state
              WHERE group_id = 'room-main' AND thread_id = 'topic-1'
            `,
          ),
        );
        expect(JSON.parse(turnRows[0]?.active_turns_json ?? "[]")).toMatchObject([
          { botId: "bot-2", hopDepth: 1, status: "active" },
        ]);

        const conflict = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-1",
            groupId: "room-main",
            threadId: "topic-1",
            text: "different message",
          },
          boundScope,
        );
        expect(conflict.isError).toBe(true);
        expect(declaredFailure(conflict)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });

        const broadcast = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-broadcast",
            groupId: "room-main",
            threadId: "topic-1",
            text: "@everyone status update",
          },
          boundScope,
        );
        expect(broadcast.isError).toBe(false);
        expect(broadcast.structuredContent).toMatchObject({
          targets: [],
          message: { mentionedAll: false },
        });
        const turnRowsAfterBroadcast = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ readonly active_turns_json: string }>`
              SELECT active_turns_json FROM bot_group_turn_state
              WHERE group_id = 'room-main' AND thread_id = 'topic-1'
            `,
          ),
        );
        expect(JSON.parse(turnRowsAfterBroadcast[0]?.active_turns_json ?? "[]")).toHaveLength(1);

        const missingTopic = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-missing-topic",
            groupId: "room-main",
            threadId: "missing-topic",
            text: "no implicit topic",
          },
          boundScope,
        );
        expect(missingTopic.isError).toBe(true);
        expect(declaredFailure(missingTopic)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        const threads = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ readonly thread_id: string }>`
              SELECT thread_id FROM bot_group_threads WHERE group_id = 'room-main'
            `,
          ),
        );
        expect(threads.map((row) => row.thread_id)).toEqual(["topic-1"]);

        const nonMember = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-nonmember",
            groupId: "room-other",
            threadId: "topic-x",
            text: "not a member",
          },
          boundScope,
        );
        expect(nonMember.isError).toBe(true);
        expect(declaredFailure(nonMember)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        // An automation/agent-originated run in Home is not owner authorization.
        projections[String(boundThreadId)] = {
          runs: [{ id: "run-auto", status: "running", userMessageId: "msg-auto" }],
          messages: [
            {
              id: "msg-auto",
              role: "user",
              createdBy: "agent",
              creationSource: "server",
              text: "automation prompt",
            },
          ],
        };
        const agentRun = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-agent-run",
            groupId: "room-main",
            threadId: "topic-1",
            text: "should not post",
          },
          boundScope,
        );
        expect(agentRun.isError).toBe(true);
        expect(declaredFailure(agentRun)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        expect((yield* countMessages())[0]?.count).toBe(2);

        // No active run is refused instead of guessing an owner turn.
        projections[String(boundThreadId)] = { runs: [], messages: [] };
        const noRun = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-no-run",
            groupId: "room-main",
            threadId: "topic-1",
            text: "should not post either",
          },
          boundScope,
        );
        expect(noRun.isError).toBe(true);
        expect(declaredFailure(noRun)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        // A bot woken in the same room topic replies normally, never through bot_room_post.
        projections[String(boundThreadId)] = {
          runs: [{ id: "run-owner-1", status: "running", userMessageId: "msg-owner-1" }],
          messages: [
            {
              id: "msg-owner-1",
              role: "user",
              createdBy: "user",
              creationSource: "web",
              text: "Please tell Bob in the room",
            },
          ],
        };
        const groupThreadId = ThreadId.make("thread-room-group-session");
        const groupSessionId = "session-room-group-session";
        yield* seedChatRow({
          botId: "bot-1",
          chatId: "chat-room-group-session",
          kind: "group",
          metadataJson: JSON.stringify({
            kind: "group",
            groupId: "room-main",
            groupThreadId: "topic-1",
            machineId: "local",
            memberActive: true,
          }),
        });
        yield* bindSession({
          botId: "bot-1",
          threadId: groupThreadId,
          providerSessionId: groupSessionId,
          bindingId: "chat:chat-room-group-session:g1",
        });
        const groupScope = threadScope(groupThreadId, groupSessionId);
        const duplicate = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-duplicate",
            groupId: "room-main",
            threadId: "topic-1",
            text: "duplicate final reply",
          },
          groupScope,
        );
        expect(duplicate.isError).toBe(true);
        expect(declaredFailure(duplicate)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        expect(String(declaredFailure(duplicate)?.["message"])).toContain("Reply normally");
        expect((yield* countMessages())[0]?.count).toBe(2);

        const groupRead = yield* callTool(
          "bot_room_read",
          { groupId: "room-main", threadId: "topic-1" },
          groupScope,
        );
        expect(groupRead.isError).toBe(false);
        expect(groupRead.structuredContent).toMatchObject({
          messages: [{ messageId }, { text: "@everyone status update" }],
        });

        // Look-around session mode is fenced from writing rooms.
        yield* seedBot("bot-look");
        yield* seedChatRow({ botId: "bot-look", chatId: "chat-look-home", kind: "home" });
        const lookThreadId = ThreadId.make("thread-room-look");
        const lookSessionId = "session-room-look";
        yield* bindSession({
          botId: "bot-look",
          threadId: lookThreadId,
          providerSessionId: lookSessionId,
          bindingId: "chat:chat-look-home:g1",
          sessionMode: "look_around",
        });
        const lookScope = threadScope(lookThreadId, lookSessionId);
        const lookWrite = yield* callTool(
          "bot_room_post",
          {
            clientRequestId: "room-post-look",
            groupId: "room-main",
            threadId: "topic-1",
            text: "look around cannot post",
          },
          lookScope,
        );
        expect(lookWrite.isError).toBe(true);
        expect(declaredFailure(lookWrite)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
      }).pipe(
        Effect.provide(
          layerHarness(stateDir, BotSchema.BOT_FULL_MIGRATIONS, { threadProjections: projections }),
        ),
      );
    }),
);

it.effect(
  "bot_chat_reset from the current Home thread succeeds and a launch failure keeps the previous Home usable",
  () =>
    withTempDir((stateDir) => {
      const launchControl = { failNext: false };
      return Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const openedHome = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(openedHome.isError).toBe(false);
        const home = openedHome.structuredContent as {
          chat: { chatId: string; metadata: { threadId: string } };
        };
        const homeChatId = home.chat.chatId;
        const homeThreadId = ThreadId.make(home.chat.metadata.threadId);

        const db = yield* BotDatabase.BotDatabase;
        const homeSessionId = "session-home-turn";
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMcpService.issueBotSessionBindingWithSql(sql, {
              botId: "bot-1",
              environmentId,
              threadId: homeThreadId,
              providerInstanceId,
              providerSessionId: homeSessionId,
              bindingId: `chat:${homeChatId}:g1`,
              botEpoch: 1,
              roleKind: "conversation",
              controlVersion: 0,
            }),
          ),
        );
        const homeTurnScope = threadScope(homeThreadId, homeSessionId);
        const resetFromHome = yield* callTool("bot_chat_reset", {}, homeTurnScope);
        expect(resetFromHome.isError).toBe(false);
        expect(resetFromHome.structuredContent).toMatchObject({
          botId: "bot-1",
          archivedChat: { chatId: homeChatId, status: "archived" },
          homeChat: {
            kind: "home",
            status: "open",
            metadata: {
              previousChatId: homeChatId,
              environmentId: String(environmentId),
              locationState: "ready",
              threadId: expect.stringMatching(/^thread:bot-mcp-native-/),
            },
          },
        });
        const sessionRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly status: string }>`
                SELECT status
                FROM bot_session_bindings
                WHERE thread_id = ${String(homeThreadId)}
                  AND provider_session_id = ${homeSessionId}
                ORDER BY created_at DESC
                LIMIT 1
              `,
          ),
        );
        expect(sessionRows[0]?.status).toBe("active");

        // A failed replacement launch leaves the current Home chat and its ready binding intact.
        yield* seedBot("bot-reset-fail");
        yield* bindSession({
          botId: "bot-reset-fail",
          threadId: ThreadId.make("thread-reset-fail"),
          providerSessionId: "session-reset-fail",
        });
        const resetFailScope = threadScope(
          ThreadId.make("thread-reset-fail"),
          "session-reset-fail",
        );
        const currentHome = yield* callTool("bot_chat_open", { kind: "home" }, resetFailScope);
        expect(currentHome.isError).toBe(false);
        const currentChatId = (currentHome.structuredContent as { chat: { chatId: string } }).chat
          .chatId;
        const currentBinding = yield* chatBindingRow(currentChatId);
        expect(currentBinding).toMatchObject({ status: "ready", is_current: 1 });
        launchControl.failNext = true;
        const failedReset = yield* callTool("bot_chat_reset", {}, resetFailScope);
        expect(failedReset.isError).toBe(true);
        expect(declaredFailure(failedReset)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });
        const afterFailedReset = yield* callTool("bot_chat_open", { kind: "home" }, resetFailScope);
        expect(afterFailedReset.isError).toBe(false);
        expect(afterFailedReset.structuredContent).toMatchObject({
          created: false,
          chat: {
            chatId: currentChatId,
            status: "open",
            metadata: {
              locationState: "ready",
              threadId: currentBinding?.thread_id,
            },
          },
        });
        expect(yield* chatBindingRow(currentChatId)).toMatchObject({
          status: "ready",
          is_current: 1,
          thread_id: currentBinding?.thread_id,
        });
      }).pipe(
        Effect.provide(layerHarness(stateDir, BotSchema.BOT_FULL_MIGRATIONS, { launchControl })),
      );
    }),
);

it.effect("creates, lists, updates and comments on bot items with conflict checks", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const created = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-1", title: "Fix login" },
        boundScope,
      );
      expect(created.isError).toBe(false);
      expect(created.structuredContent).toMatchObject({
        botId: "bot-1",
        epoch: 1,
        replayed: false,
        item: { botId: "bot-1", number: 1, title: "Fix login", status: "planned", version: 1 },
      });
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

      const replay = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-1", title: "Fix login" },
        boundScope,
      );
      expect(replay.isError).toBe(false);
      expect(replay.structuredContent).toMatchObject({
        replayed: true,
        item: { itemId, number: 1 },
      });
      expect(yield* countItems("bot-1")).toBe(1);

      const conflict = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-1", title: "Different work" },
        boundScope,
      );
      expect(conflict.isError).toBe(true);
      expect(declaredFailure(conflict)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const second = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-2", title: "Needs input", status: "needs_you" },
        boundScope,
      );
      expect(second.isError).toBe(false);
      expect(second.structuredContent).toMatchObject({
        item: { number: 2, status: "needs_you" },
      });

      const listed = yield* callTool("bot_item_list", {}, boundScope);
      expect(listed.isError).toBe(false);
      expect((listed.structuredContent as { items: ReadonlyArray<unknown> }).items).toHaveLength(2);
      const filtered = yield* callTool("bot_item_list", { status: "needs_you" }, boundScope);
      expect(filtered.structuredContent).toMatchObject({
        items: [{ title: "Needs input", status: "needs_you" }],
      });

      const updated = yield* callTool(
        "bot_item_update",
        {
          itemId,
          expectedVersion: 1,
          title: "Fix login flow",
          status: "needs_you",
        },
        boundScope,
      );
      expect(updated.isError).toBe(false);
      expect(updated.structuredContent).toMatchObject({
        item: { itemId, title: "Fix login flow", status: "needs_you", version: 2 },
      });

      const stale = yield* callTool(
        "bot_item_update",
        { itemId, expectedVersion: 1, title: "Hijacked" },
        boundScope,
      );
      expect(stale.isError).toBe(true);
      expect(declaredFailure(stale)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });
      const unchanged = yield* callTool("bot_item_list", {}, boundScope);
      expect(unchanged.structuredContent).toMatchObject({
        items: [{ itemId, title: "Fix login flow", version: 2 }, { title: "Needs input" }],
      });

      const comment = yield* callTool(
        "bot_item_comment",
        { clientRequestId: "comment-1", itemId, body: "Root cause found" },
        boundScope,
      );
      expect(comment.isError).toBe(false);
      expect(comment.structuredContent).toMatchObject({
        replayed: false,
        comment: { itemId, authorKind: "bot", body: "Root cause found" },
      });
      const commentId = (comment.structuredContent as { comment: { commentId: string } }).comment
        .commentId;

      const commentReplay = yield* callTool(
        "bot_item_comment",
        { clientRequestId: "comment-1", itemId, body: "Root cause found" },
        boundScope,
      );
      expect(commentReplay.isError).toBe(false);
      expect(commentReplay.structuredContent).toMatchObject({
        replayed: true,
        comment: { commentId, body: "Root cause found" },
      });

      const commentConflict = yield* callTool(
        "bot_item_comment",
        { clientRequestId: "comment-1", itemId, body: "Different comment" },
        boundScope,
      );
      expect(commentConflict.isError).toBe(true);
      expect(declaredFailure(commentConflict)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });
      expect(yield* countItemComments(itemId)).toBe(1);

      const done = yield* callTool(
        "bot_item_update",
        { itemId, expectedVersion: 2, status: "done", closeNote: "Shipped" },
        boundScope,
      );
      expect(done.isError).toBe(false);
      expect(done.structuredContent).toMatchObject({
        item: { status: "done", version: 3, closeNote: "Shipped" },
      });
      const doneItem = done.structuredContent as { item: { closedAt: string | null } };
      expect(doneItem.item.closedAt).not.toBeNull();
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("upserts and resolves waits, and lists and upserts automations", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const created = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-1", title: "Ship release" },
        boundScope,
      );
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

      const wait = yield* callTool(
        "bot_wait_upsert",
        {
          waitId: "wait-1",
          itemId,
          kind: "decision",
          reason: "Ship the release?",
          metadata: { ask: "decision" },
        },
        boundScope,
      );
      expect(wait.isError).toBe(false);
      expect(wait.structuredContent).toMatchObject({
        botId: "bot-1",
        epoch: 1,
        wait: {
          waitId: "wait-1",
          botId: "bot-1",
          itemId,
          kind: "decision",
          reason: "Ship the release?",
          status: "active",
          metadata: { ask: "decision" },
        },
      });

      const upserted = yield* callTool(
        "bot_wait_upsert",
        { waitId: "wait-1", itemId, kind: "decision", reason: "Ship v2?" },
        boundScope,
      );
      expect(upserted.isError).toBe(false);
      expect(upserted.structuredContent).toMatchObject({
        wait: { waitId: "wait-1", reason: "Ship v2?", status: "active" },
      });

      const resolved = yield* callTool(
        "bot_wait_resolve",
        { waitId: "wait-1", resolution: "Yes" },
        boundScope,
      );
      expect(resolved.isError).toBe(false);
      expect(resolved.structuredContent).toMatchObject({
        wait: { waitId: "wait-1", status: "resolved", resolution: "Yes" },
      });
      const resolvedWait = resolved.structuredContent as {
        wait: { resolvedAt: string | null };
      };
      expect(resolvedWait.wait.resolvedAt).not.toBeNull();

      const resolveAgain = yield* callTool(
        "bot_wait_resolve",
        { waitId: "wait-1", status: "cancelled", resolution: "Ignored" },
        boundScope,
      );
      expect(resolveAgain.isError).toBe(false);
      expect(resolveAgain.structuredContent).toMatchObject({
        wait: { waitId: "wait-1", status: "resolved", resolution: "Yes" },
      });

      const before = yield* callTool("bot_automation_list", {}, boundScope);
      expect(before.isError).toBe(false);
      expect(before.structuredContent).toMatchObject({ automations: [] });

      const saved = yield* callTool(
        "bot_automation_upsert",
        {
          automationId: "auto-1",
          name: "Daily triage",
          schedule: "FREQ=DAILY;BYHOUR=9",
          timeZone: "America/New_York",
          enabled: true,
          config: { prompt: "Triage issues" },
        },
        boundScope,
      );
      expect(saved.isError).toBe(false);
      expect(saved.structuredContent).toMatchObject({
        botId: "bot-1",
        epoch: 1,
        automation: {
          automationId: "auto-1",
          botId: "bot-1",
          name: "Daily triage",
          timeZone: "America/New_York",
          enabled: true,
          status: "active",
          config: { prompt: "Triage issues" },
        },
      });

      const updated = yield* callTool(
        "bot_automation_upsert",
        {
          automationId: "auto-1",
          name: "Updated triage",
          timeZone: "America/New_York",
          enabled: false,
          status: "paused",
        },
        boundScope,
      );
      expect(updated.isError).toBe(false);
      expect(updated.structuredContent).toMatchObject({
        automation: {
          automationId: "auto-1",
          name: "Updated triage",
          enabled: false,
          status: "paused",
        },
      });

      const invalidZone = yield* callTool(
        "bot_automation_upsert",
        { automationId: "auto-bad", name: "Bad zone", timeZone: "Mars/Olympus" },
        boundScope,
      );
      expect(invalidZone.isError).toBe(true);
      expect(declaredFailure(invalidZone)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const listed = yield* callTool("bot_automation_list", {}, boundScope);
      expect(listed.isError).toBe(false);
      expect(listed.structuredContent).toMatchObject({
        automations: [{ automationId: "auto-1", name: "Updated triage" }],
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect(
  "bot_webhook_manage creates, reads, signs, rotates and deletes an automation webhook",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const automation = yield* callTool(
          "bot_automation_upsert",
          {
            automationId: "auto-webhook",
            name: "Incoming webhook",
            eventSource: "webhook",
            timeZone: "UTC",
            config: { prompt: "Handle the webhook payload." },
          },
          boundScope,
        );
        expect(automation.isError).toBe(false);

        const beforeCreate = yield* callTool(
          "bot_webhook_manage",
          { action: "get", automationId: "auto-webhook" },
          boundScope,
        );
        expect(beforeCreate.isError).toBe(false);
        expect(beforeCreate.structuredContent).toMatchObject({ webhook: null });

        const created = yield* callTool(
          "bot_webhook_manage",
          { action: "create", automationId: "auto-webhook" },
          boundScope,
        );
        expect(created.isError).toBe(false);
        const createdWebhook = (
          created.structuredContent as {
            webhook: { hookId: string; localPath: string; reachability: string };
          }
        ).webhook;
        expect(createdWebhook.hookId.startsWith("bwh_")).toBe(true);
        expect(createdWebhook.reachability).toBe("local_only");
        expect(createdWebhook.localPath).toContain("/api/hooks/");

        const fetched = yield* callTool(
          "bot_webhook_manage",
          { action: "get", automationId: "auto-webhook" },
          boundScope,
        );
        expect(fetched.isError).toBe(false);
        expect(fetched.structuredContent).toMatchObject({
          botId: "bot-1",
          webhook: { hookId: createdWebhook.hookId, localPath: createdWebhook.localPath },
        });
        expect((fetched.structuredContent as { hmacSecret?: string }).hmacSecret).toBeUndefined();

        const signed = yield* callTool(
          "bot_webhook_manage",
          { action: "set_hmac", automationId: "auto-webhook" },
          boundScope,
        );
        expect(signed.isError).toBe(false);
        const secret = (signed.structuredContent as { hmacSecret?: string }).hmacSecret;
        expect(typeof secret).toBe("string");
        expect((secret ?? "").length).toBeGreaterThanOrEqual(32);
        expect(signed.structuredContent).toMatchObject({
          webhook: { hmacEnabled: true },
        });
        const fetchedSigned = yield* callTool(
          "bot_webhook_manage",
          { action: "get", automationId: "auto-webhook" },
          boundScope,
        );
        expect(
          (fetchedSigned.structuredContent as { hmacSecret?: string }).hmacSecret,
        ).toBeUndefined();

        const rotated = yield* callTool(
          "bot_webhook_manage",
          { action: "rotate", automationId: "auto-webhook" },
          boundScope,
        );
        expect(rotated.isError).toBe(false);
        expect(
          (rotated.structuredContent as { webhook: { localPath: string } }).webhook.localPath,
        ).not.toBe(createdWebhook.localPath);

        const hmacRotated = yield* callTool(
          "bot_webhook_manage",
          { action: "set_hmac", automationId: "auto-webhook", rotateSecret: true },
          boundScope,
        );
        expect(hmacRotated.isError).toBe(false);
        expect((hmacRotated.structuredContent as { hmacSecret?: string }).hmacSecret).not.toBe(
          secret,
        );

        const disabled = yield* callTool(
          "bot_webhook_manage",
          { action: "disable_hmac", automationId: "auto-webhook" },
          boundScope,
        );
        expect(disabled.isError).toBe(false);
        expect(disabled.structuredContent).toMatchObject({
          webhook: { hmacEnabled: false },
        });

        const deleted = yield* callTool(
          "bot_webhook_manage",
          { action: "delete", automationId: "auto-webhook" },
          boundScope,
        );
        expect(deleted.isError).toBe(false);
        expect(deleted.structuredContent).toMatchObject({ webhook: null, deleted: true });
        const afterDelete = yield* callTool(
          "bot_webhook_manage",
          { action: "get", automationId: "auto-webhook" },
          boundScope,
        );
        expect(afterDelete.structuredContent).toMatchObject({ webhook: null });
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect("a bot's PR watch never reaches the watch table", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      // The wake channel the preamble points at. Pairing a GitHub account is the owner's job; the
      // bot only asks to watch, and arming the watch must be enough to wake it.
      yield* pairGithubConnector("bot-1");
      const created = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-pr-watch", title: "Watch PR owner/repo#12" },
        boundScope,
      );
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

      // The only production entry the preamble offers for watching a pull request by hand.
      const armed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#12 at 1a2b3c4d",
          dueAt: "2026-01-01T02:00:00.000Z",
          prKey: "owner/repo#12",
          headSha: "1a2b3c4d",
        },
        boundScope,
      );
      expect(armed.isError).toBe(false);

      const watches = yield* prWatchRows("owner/repo#12");
      expect(watches).toHaveLength(1);
      expect(watches[0]).toMatchObject({
        bot_id: "bot-1",
        item_id: itemId,
        pr_key: "github.com/owner/repo#12",
        head_sha: "1a2b3c4d",
        status: "active",
        deadline_at: "2026-01-01T02:00:00.000Z",
      });

      // Asking again for the same commit is the same watch, not a second one.
      const repeated = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Still watching owner/repo#12 at 1a2b3c4d",
          dueAt: "2026-01-01T02:00:00.000Z",
          prKey: "owner/repo#12",
          headSha: "1a2b3c4d",
        },
        boundScope,
      );
      expect(repeated.isError).toBe(false);
      const afterRepeat = yield* prWatchRows("owner/repo#12");
      expect(afterRepeat).toHaveLength(1);
      expect(afterRepeat[0]?.watch_id).toBe(watches[0]?.watch_id);
      expect(yield* countWaits("bot-1")).toBe(1);

      // The production hook chain, mounted exactly as server.ts mounts it.
      const bridge = yield* BotPrWatchBridge.BotPrWatchBridge;
      const deliverUpstream = (event: BotUpstreamHooks.BotPrWatchEvent) =>
        Effect.gen(function* () {
          const eventHook = yield* BotUpstreamHooks.BotPrWatchEventHook;
          yield* eventHook.onPullRequestEvent(event);
        }).pipe(Effect.provide(BotUpstreamHooks.makeBotPrWatchEventHookLayer(bridge)));

      const ciFailed = {
        threadId: boundThreadId,
        projectId: ProjectId.make("project:bot-mcp-pr-watch"),
        prKey: "owner/repo#12",
        headSha: "1a2b3c4d",
        eventKind: "ci_failed",
      } satisfies BotUpstreamHooks.BotPrWatchEvent;

      yield* deliverUpstream(ciFailed);
      const firstDeliveries = yield* prWatchDeliveries("owner/repo#12");
      expect(firstDeliveries).toHaveLength(1);
      expect(firstDeliveries[0]).toMatchObject({
        head_sha: "1a2b3c4d",
        event_kind: "ci_failed",
        wake_bot: 1,
        outcome: "worker_retry",
      });
      const woken = yield* prWatchWakeRuns("bot-1", "owner/repo#12");
      expect(woken).toHaveLength(1);
      expect(woken[0]).toMatchObject({ event_kind: "ci_failed", head_sha: "1a2b3c4d" });

      // A replay of the same commit's failure must not wake the bot a second time.
      yield* deliverUpstream(ciFailed);
      expect(yield* prWatchDeliveries("owner/repo#12")).toHaveLength(1);
      expect(yield* prWatchWakeRuns("bot-1", "owner/repo#12")).toHaveLength(1);

      // The worker pushed a fix, so the bot re-arms the same wait at the new commit.
      const rearmed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#12 at 9f8e7d6c",
          dueAt: "2026-01-01T03:00:00.000Z",
          prKey: "owner/repo#12",
          headSha: "9f8e7d6c",
        },
        boundScope,
      );
      expect(rearmed.isError).toBe(false);
      const afterRearm = yield* prWatchRows("owner/repo#12");
      expect(afterRearm).toHaveLength(1);
      expect(afterRearm[0]).toMatchObject({
        watch_id: watches[0]?.watch_id,
        head_sha: "9f8e7d6c",
        status: "active",
        deadline_at: "2026-01-01T03:00:00.000Z",
      });
      expect(yield* countWaits("bot-1")).toBe(1);

      // The previous commit is history: its failure must not wake the bot again.
      yield* deliverUpstream({
        ...ciFailed,
        headSha: "9f8e7d6c",
        eventKind: "ci_passed",
      });
      // Nor may a late event on the old commit.
      yield* deliverUpstream({
        ...ciFailed,
        eventKind: "changes_requested",
      });
      const afterRearmDeliveries = yield* prWatchDeliveries("owner/repo#12");
      expect(
        afterRearmDeliveries
          .map((row) => `${row.head_sha}/${row.event_kind}`)
          .sort((left, right) => left.localeCompare(right)),
      ).toEqual(["1a2b3c4d/ci_failed", "9f8e7d6c/ci_passed"]);

      // Cancelling the wait ends the watch, so nothing wakes the bot afterwards.
      const waitId = (rearmed.structuredContent as { wait: { waitId: string } }).wait.waitId;
      const cancelled = yield* callTool(
        "bot_wait_resolve",
        { waitId, status: "cancelled", resolution: "Owner cancelled the watch" },
        boundScope,
      );
      expect(cancelled.isError).toBe(false);
      const afterCancel = yield* prWatchRows("owner/repo#12");
      expect(afterCancel).toHaveLength(1);
      expect(afterCancel[0]).toMatchObject({
        status: "cancelled",
        end_reason: "Owner cancelled the watch",
      });
      // A fresh, otherwise-new event on the watched commit lands nowhere once the watch ended.
      yield* deliverUpstream({
        ...ciFailed,
        headSha: "9f8e7d6c",
        eventKind: "approved",
      });
      expect(yield* prWatchDeliveries("owner/repo#12")).toHaveLength(2);
      expect(yield* prWatchWakeRuns("bot-1", "owner/repo#12")).toHaveLength(2);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect(
  "a PR watch armed while a custom github.* automation is active still gets a channel that really wakes",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        yield* pairGithubConnector("bot-1");
        const custom = yield* callTool(
          "bot_automation_upsert",
          {
            automationId: "issues-only",
            name: "Issues only",
            kind: "event",
            eventSource: "github.issues",
            timeZone: "UTC",
            enabled: true,
            config: { prompt: "Triage issues" },
          },
          boundScope,
        );
        expect(custom.isError).toBe(false);

        const created = yield* callTool(
          "bot_item_create",
          { clientRequestId: "item-custom-source", title: "Watch a pull request" },
          boundScope,
        );
        const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;
        const armed = yield* callTool(
          "bot_wait_upsert",
          {
            itemId,
            kind: "external_ci",
            reason: "Watching pull request owner/repo#44 at abc12345",
            prKey: "owner/repo#44",
            headSha: "abc12345",
          },
          boundScope,
        );
        expect(armed.isError).toBe(false);
        expect(yield* prWatchRows("owner/repo#44")).toHaveLength(1);

        const bridge = yield* BotPrWatchBridge.BotPrWatchBridge;
        yield* Effect.gen(function* () {
          const eventHook = yield* BotUpstreamHooks.BotPrWatchEventHook;
          yield* eventHook.onPullRequestEvent({
            threadId: boundThreadId,
            projectId: ProjectId.make("project:custom-source"),
            prKey: "owner/repo#44",
            headSha: "abc12345",
            eventKind: "ci_failed",
          });
        }).pipe(Effect.provide(BotUpstreamHooks.makeBotPrWatchEventHookLayer(bridge)));

        expect(yield* prWatchDeliveries("owner/repo#44")).toHaveLength(1);
        const wakes = yield* prWatchWakeRuns("bot-1", "owner/repo#44");
        expect(wakes).toHaveLength(1);
        expect(wakes[0]).toMatchObject({ event_kind: "ci_failed", head_sha: "abc12345" });
        // The custom-source automation stays active and untouched.
        const automations = yield* prWatchWakeAutomations("bot-1");
        expect(
          automations.some(
            (automation) =>
              automation.automation_id === "issues-only" && automation.status === "active",
          ),
        ).toBe(true);
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect("a watched pull request keeps waking the bot after a server restart", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      let watchCount = 0;
      yield* Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        yield* pairGithubConnector("bot-1");
        const created = yield* callTool(
          "bot_item_create",
          { clientRequestId: "restart-item", title: "Watch PR through a restart" },
          boundScope,
        );
        const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;
        const armed = yield* callTool(
          "bot_wait_upsert",
          {
            itemId,
            kind: "external_ci",
            reason: "Watching pull request owner/repo#21 at aaaabbbb",
            prKey: "owner/repo#21",
            headSha: "aaaabbbb",
          },
          boundScope,
        );
        expect(armed.isError).toBe(false);
        expect(yield* prWatchRows("owner/repo#21")).toHaveLength(1);
        // The restart boundary: a fresh process opens the same database.
        yield* (yield* BotDatabase.BotDatabase).close;
      }).pipe(Effect.provide(layerHarness(stateDir)));

      yield* Effect.gen(function* () {
        const watches = yield* prWatchRows("owner/repo#21");
        watchCount = watches.length;
        expect(watches).toHaveLength(1);
        expect(watches[0]).toMatchObject({ status: "active", head_sha: "aaaabbbb" });

        // The production hook chain in the new process still finds the watch and wakes once.
        const bridge = yield* BotPrWatchBridge.BotPrWatchBridge;
        const visible = yield* bridge.listWatches({ prKey: "owner/repo#21", status: "active" });
        expect(visible).toHaveLength(1);
        const direct = yield* bridge.ingestPrEvent({
          botId: "bot-1",
          prKey: "owner/repo#21",
          headSha: "aaaabbbb",
          eventKind: "ci_failed",
          source: "t3_watch",
        });
        expect(direct.reason).toBeNull();
        expect(direct.delivered).toBe(true);
        const deliverUpstream = (event: BotUpstreamHooks.BotPrWatchEvent) =>
          Effect.gen(function* () {
            const eventHook = yield* BotUpstreamHooks.BotPrWatchEventHook;
            yield* eventHook.onPullRequestEvent(event);
          }).pipe(Effect.provide(BotUpstreamHooks.makeBotPrWatchEventHookLayer(bridge)));

        // A redelivery of the same commit after the restart is still one wake, not two.
        yield* deliverUpstream({
          threadId: boundThreadId,
          projectId: null,
          prKey: "owner/repo#21",
          headSha: "aaaabbbb",
          eventKind: "ci_failed",
        });

        expect(yield* prWatchDeliveries("owner/repo#21")).toHaveLength(1);
        expect(yield* prWatchWakeRuns("bot-1", "owner/repo#21")).toHaveLength(1);

        // A redelivery of the same commit after the restart is still one wake, not two.
        yield* deliverUpstream({
          threadId: boundThreadId,
          projectId: null,
          prKey: "owner/repo#21",
          headSha: "aaaabbbb",
          eventKind: "ci_failed",
        });
        expect(yield* prWatchDeliveries("owner/repo#21")).toHaveLength(1);
        expect(yield* prWatchWakeRuns("bot-1", "owner/repo#21")).toHaveLength(1);
      }).pipe(Effect.provide(layerHarness(stateDir)));
      expect(watchCount).toBe(1);
    }),
  ),
);

it.effect("two bots on one machine each watch their own pull request", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const secondThreadId = ThreadId.make("thread-bot-bound-2");
      const secondProviderSessionId = "session-bot-bound-2";
      const secondScope = threadScope(secondThreadId, secondProviderSessionId);

      yield* seedBot("bot-1");
      yield* seedBot("bot-2");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      // The second bot runs on the same machine and shares the same bot database.
      yield* bindSession({
        botId: "bot-2",
        threadId: secondThreadId,
        providerSessionId: secondProviderSessionId,
      });
      yield* pairGithubConnector("bot-1");
      yield* pairGithubConnector("bot-2");

      const items = new Map<string, string>();
      for (const [botId, scope, requestId] of [
        ["bot-1", boundScope, "item-watch-bot-1"],
        ["bot-2", secondScope, "item-watch-bot-2"],
      ] as const) {
        const created = yield* callTool(
          "bot_item_create",
          { clientRequestId: requestId, title: `Watch a pull request for ${botId}` },
          scope,
        );
        expect(created.isError).toBe(false);
        items.set(botId, (created.structuredContent as { item: { itemId: string } }).item.itemId);
      }
      const prByBot = new Map([
        ["bot-1", "owner/repo#31"],
        ["bot-2", "owner/repo#32"],
      ]);

      for (const [botId, scope, headSha] of [
        ["bot-1", boundScope, "aaaa1111"],
        ["bot-2", secondScope, "bbbb2222"],
      ] as const) {
        const prKey = prByBot.get(botId)!;
        const armed = yield* callTool(
          "bot_wait_upsert",
          {
            itemId: items.get(botId)!,
            kind: "external_ci",
            reason: `Watching pull request ${prKey} at ${headSha}`,
            prKey,
            headSha,
          },
          scope,
        );
        expect(
          armed.isError,
          `${botId} could not arm its own watch: ${JSON.stringify(declaredFailure(armed))}`,
        ).toBe(false);
        const watches = yield* prWatchRows(prKey);
        expect(watches).toHaveLength(1);
        expect(watches[0]).toMatchObject({ bot_id: botId, head_sha: headSha, status: "active" });
        // Each bot owns its own wake channel: a shared id would let one bot's channel answer for
        // the other and hide a bot that can never be woken.
        const wakeChannels = yield* prWatchWakeAutomations(botId);
        expect(wakeChannels).toHaveLength(1);
        expect(wakeChannels[0]).toMatchObject({ bot_id: botId, kind: "event" });
        expect(wakeChannels[0]?.automation_id).not.toBe(
          (yield* prWatchWakeAutomations(botId === "bot-1" ? "bot-2" : "bot-1"))[0]?.automation_id,
        );
      }

      // The production hook chain, mounted exactly as server.ts mounts it.
      const bridge = yield* BotPrWatchBridge.BotPrWatchBridge;
      const deliverUpstream = (event: BotUpstreamHooks.BotPrWatchEvent) =>
        Effect.gen(function* () {
          const eventHook = yield* BotUpstreamHooks.BotPrWatchEventHook;
          yield* eventHook.onPullRequestEvent(event);
        }).pipe(Effect.provide(BotUpstreamHooks.makeBotPrWatchEventHookLayer(bridge)));

      for (const [botId, headSha] of [
        ["bot-1", "aaaa1111"],
        ["bot-2", "bbbb2222"],
      ] as const) {
        yield* deliverUpstream({
          threadId: boundThreadId,
          projectId: null,
          prKey: prByBot.get(botId)!,
          headSha,
          eventKind: "ci_failed",
        });
        const wakes = yield* prWatchWakeRuns(botId, prByBot.get(botId)!);
        expect(wakes).toHaveLength(1);
        expect(wakes[0]).toMatchObject({ event_kind: "ci_failed", head_sha: headSha });
      }
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect(
  "a PR watch arms its native watch and wake channel without any GitHub connector row",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        const db = yield* BotDatabase.BotDatabase;
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        // No GitHub connector account is paired: the internal wake channel rides T3's native
        // source-control watch instead of an external bot connector.
        const created = yield* callTool(
          "bot_item_create",
          { clientRequestId: "item-channel-unpaired", title: "Watch without a connector row" },
          boundScope,
        );
        const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

        const armed = yield* callTool(
          "bot_wait_upsert",
          {
            itemId,
            kind: "external_ci",
            reason: "Watching pull request owner/repo#61 at eeee5555",
            prKey: "owner/repo#61",
            headSha: "eeee5555",
          },
          boundScope,
        );
        expect(
          armed.isError,
          `an unpaired bot must still arm a native watch: ${JSON.stringify(declaredFailure(armed))}`,
        ).toBe(false);
        const watches = yield* prWatchRows("owner/repo#61");
        expect(watches).toHaveLength(1);
        expect(watches[0]).toMatchObject({ pr_key: "github.com/owner/repo#61" });
        expect(yield* countWaits("bot-1")).toBe(1);
        const channels = yield* prWatchWakeAutomations("bot-1");
        expect(channels).toHaveLength(1);
        expect(channels[0]).toMatchObject({
          automation_id: "auto-pr-watch:bot-1",
          kind: "event",
          enabled: 1,
          status: "active",
        });
        const connectors = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM connector_accounts WHERE bot_id = 'bot-1'
            `,
          ),
        );
        expect(connectors[0]?.count ?? 0).toBe(0);
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect("a PR watch whose native watch cannot be armed writes nothing and says why", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const created = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-channel-unpaired", title: "Watch with no native source control" },
        boundScope,
      );
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

      const armed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#61 at eeee5555",
          prKey: "owner/repo#61",
          headSha: "eeee5555",
        },
        boundScope,
      );
      const failure = declaredFailure(armed);
      expect(armed.isError, "a watch that cannot be monitored must refuse the request").toBe(true);
      expect(failure).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      // The model must be able to act on the message: tell the owner, promise nothing.
      expect(String(failure?.["message"]).toLowerCase()).toContain("pull request");
      // Nothing was written: no watch that can never fire, and no wait standing on it.
      expect(yield* prWatchRows("owner/repo#61")).toHaveLength(0);
      expect(yield* countWaits("bot-1")).toBe(0);
    }).pipe(
      Effect.provide(
        layerHarness(stateDir, BotSchema.BOT_FULL_MIGRATIONS, { includeNativePrWatch: false }),
      ),
    ),
  ),
);

it.effect("a PR watch whose wake channel id belongs elsewhere writes nothing", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* seedBot("bot-2");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* pairGithubConnector("bot-1");
      // Another bot already owns the id this bot's wake channel would take.
      const db = yield* BotDatabase.BotDatabase;
      yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql`
            INSERT INTO automations (
              automation_id,
              bot_id,
              kind,
              name,
              time_zone,
              enabled,
              status,
              event_source,
              config_json,
              created_at,
              updated_at
            ) VALUES (
              ${"auto-pr-watch:bot-1"},
              ${"bot-2"},
              'event',
              'Someone else',
              'UTC',
              1,
              'active',
              'github',
              '{}',
              ${seededAt},
              ${seededAt}
            )
          `,
        ),
      );

      const created = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-channel-taken", title: "Watch with a taken channel id" },
        boundScope,
      );
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

      const armed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#62 at ffff6666",
          prKey: "owner/repo#62",
          headSha: "ffff6666",
        },
        boundScope,
      );
      expect(armed.isError, "a channel that cannot be armed must refuse the watch").toBe(true);
      expect(yield* prWatchRows("owner/repo#62")).toHaveLength(0);
      expect(yield* countWaits("bot-1")).toBe(0);
      // The other bot's automation is untouched.
      expect(yield* prWatchWakeAutomations("bot-2")).toHaveLength(1);
      expect(yield* prWatchWakeAutomations("bot-1")).toHaveLength(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("a PR watch never re-enables a wake channel the owner paused", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* pairGithubConnector("bot-1");
      const created = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-paused-channel", title: "Watch after pausing its channel" },
        boundScope,
      );
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

      const armed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#81 at aaaa8181",
          prKey: "owner/repo#81",
          headSha: "aaaa8181",
        },
        boundScope,
      );
      expect(
        armed.isError,
        `the first watch must arm the channel: ${JSON.stringify(declaredFailure(armed))}`,
      ).toBe(false);
      const channelId = "auto-pr-watch:bot-1";
      // Pausing the internal wake channel from the automations surface persists exactly this row
      // state; the retry path must read it, not rewrite it.
      const setChannelState = (state: { enabled: number; status: string }) =>
        Effect.gen(function* () {
          const db = yield* BotDatabase.BotDatabase;
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                UPDATE automations
                SET enabled = ${state.enabled}, status = ${state.status}
                WHERE automation_id = ${channelId}
              `,
            ),
          );
        });
      yield* setChannelState({ enabled: 0, status: "paused" });

      // A new watch must never write the owner's decision away.
      const refused = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#82 at bbbb8282",
          prKey: "owner/repo#82",
          headSha: "bbbb8282",
        },
        boundScope,
      );
      expect(refused.isError, "a paused channel must refuse the watch").toBe(true);
      const failure = declaredFailure(refused);
      expect(failure).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "invalid_request" });
      // The model must be able to act: tell the owner the channel is paused and can be resumed.
      expect(String(failure?.["message"]).toLowerCase()).toContain("paused");
      const channels = yield* prWatchWakeAutomations("bot-1");
      expect(channels).toHaveLength(1);
      expect(channels[0]).toMatchObject({ automation_id: channelId, enabled: 0, status: "paused" });
      expect(yield* prWatchRows("owner/repo#82")).toHaveLength(0);

      // Resuming is the owner's call; only then does arming work again.
      yield* setChannelState({ enabled: 1, status: "active" });
      const rearmed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#82 at bbbb8282",
          prKey: "owner/repo#82",
          headSha: "bbbb8282",
        },
        boundScope,
      );
      expect(
        rearmed.isError,
        `a resumed channel must arm again: ${JSON.stringify(declaredFailure(rearmed))}`,
      ).toBe(false);
      expect(yield* prWatchRows("owner/repo#82")).toHaveLength(1);
      expect(yield* prWatchWakeAutomations("bot-1")).toHaveLength(1);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("a worker session cannot arm a PR watch through the coordinator-only wait tool", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* pairGithubConnector("bot-1");
      const store = yield* ThreadControlStore.ThreadControlStore;
      const workerThreadId = ThreadId.make("thread-worker-watch");
      const workerSessionId = "session-worker-watch";
      yield* store.bindToBot(environmentId, workerThreadId, "bot-1", "worker-b1", 0);
      yield* bindSession({
        botId: "bot-1",
        threadId: workerThreadId,
        providerSessionId: workerSessionId,
        bindingId: "worker-b1",
        epoch: 1,
        roleKind: "work",
        controlVersion: 1,
      });
      const workerScope = threadScope(workerThreadId, workerSessionId);

      const repository = yield* BotRepository.BotRepository;
      const item = yield* repository.createItem({
        botId: "bot-1",
        title: "Worker arms its own watch",
      });

      const armed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId: item.itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#63 at 99998888",
          prKey: "owner/repo#63",
          headSha: "99998888",
        },
        workerScope,
      );
      expect(armed.isError).toBe(true);
      expect(declaredFailure(armed)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      expect(yield* prWatchRows("owner/repo#63")).toHaveLength(0);
      expect(yield* prWatchWakeAutomations("bot-1")).toHaveLength(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("a read-only session arms no PR watch wake channel", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-look-watch");
      yield* pairGithubConnector("bot-look-watch");
      const lookThreadId = ThreadId.make("thread-bot-look-watch");
      const lookProviderSessionId = "session-bot-look-watch";
      yield* bindSession({
        botId: "bot-look-watch",
        threadId: lookThreadId,
        providerSessionId: lookProviderSessionId,
        sessionMode: "look_around",
      });
      const lookScope = threadScope(lookThreadId, lookProviderSessionId);

      const repository = yield* BotRepository.BotRepository;
      const item = yield* repository.createItem({
        botId: "bot-look-watch",
        title: "A watch a read-only run must not arm",
      });

      const armed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId: item.itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#71 at aaaa7777",
          prKey: "owner/repo#71",
          headSha: "aaaa7777",
        },
        lookScope,
      );
      expect(armed.isError, "looking around can only read").toBe(true);
      expect(declaredFailure(armed)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      // A read-only run must not leave a user-visible automation behind either.
      expect(yield* prWatchWakeAutomations("bot-look-watch")).toHaveLength(0);
      expect(yield* prWatchRows("owner/repo#71")).toHaveLength(0);
      expect(yield* countWaits("bot-look-watch")).toBe(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("an incomplete PR watch request arms no wake channel", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* pairGithubConnector("bot-1");

      const created = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-shape-gate", title: "An incomplete watch request" },
        boundScope,
      );
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

      // prKey without headSha can never become a watch, so it must not arm a channel first.
      const noSha = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#72",
          prKey: "owner/repo#72",
        },
        boundScope,
      );
      expect(noSha.isError).toBe(true);
      expect(declaredFailure(noSha)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });
      expect(yield* prWatchWakeAutomations("bot-1")).toHaveLength(0);
      expect(yield* prWatchRows("owner/repo#72")).toHaveLength(0);
      expect(yield* countWaits("bot-1")).toBe(0);

      // Same for a request with no item to land the wake on.
      const noItem = yield* callTool(
        "bot_wait_upsert",
        {
          kind: "external_ci",
          reason: "Watching pull request owner/repo#73 at bbbb8888",
          prKey: "owner/repo#73",
          headSha: "bbbb8888",
        },
        boundScope,
      );
      expect(noItem.isError).toBe(true);
      expect(declaredFailure(noItem)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });
      expect(yield* prWatchWakeAutomations("bot-1")).toHaveLength(0);
      expect(yield* prWatchRows("owner/repo#73")).toHaveLength(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("a PR watch with no stated deadline still expires after two hours", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* pairGithubConnector("bot-1");

      const created = yield* callTool(
        "bot_item_create",
        { clientRequestId: "item-default-deadline", title: "Watch without a deadline" },
        boundScope,
      );
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

      // The preamble promises a two-hour default, so a watch the bot does not time-box must still
      // end instead of waiting forever.
      const armed = yield* callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#51 at dddd4444",
          prKey: "owner/repo#51",
          headSha: "dddd4444",
        },
        boundScope,
      );
      expect(armed.isError).toBe(false);

      const watches = yield* prWatchRows("owner/repo#51");
      expect(watches).toHaveLength(1);
      const deadlineAt = watches[0]?.deadline_at ?? null;
      expect(deadlineAt).not.toBeNull();
      const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
      const deadlineMillis =
        deadlineAt === null ? 0 : DateTime.toEpochMillis(DateTime.makeUnsafe(deadlineAt));
      const expectedMillis = nowMillis + 2 * 60 * 60 * 1000;
      expect(Math.abs(deadlineMillis - expectedMillis)).toBeLessThan(5 * 60 * 1000);

      // The wait the bot sees carries the same deadline, not a bare null.
      expect((armed.structuredContent as { wait: { dueAt: string | null } }).wait.dueAt).toBe(
        deadlineAt,
      );

      // And the deadline really ends it.
      const bridge = yield* BotPrWatchBridge.BotPrWatchBridge;
      const expired = yield* bridge.expireDueWatches(
        DateTime.formatIso(
          DateTime.makeUnsafe(DateTime.toEpochMillis(DateTime.makeUnsafe(deadlineAt!)) + 60_000),
        ),
      );
      expect(expired).toHaveLength(1);
      expect(expired[0]?.endReason).toBe("deadline_expired");
      const afterExpiry = yield* prWatchRows("owner/repo#51");
      expect(afterExpiry[0]).toMatchObject({ status: "expired", end_reason: "deadline_expired" });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("asks the owner by creating a needs_you item and wait atomically", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      const asked = yield* callTool(
        "bot_ask_owner",
        {
          clientRequestId: "ask-1",
          title: "Approve prod deploy",
          question: "Deploy now?",
          ask: "approval",
          metadata: { env: "prod" },
        },
        boundScope,
      );
      expect(asked.isError).toBe(false);
      expect(asked.structuredContent).toMatchObject({
        botId: "bot-1",
        epoch: 1,
        replayed: false,
        item: {
          botId: "bot-1",
          number: 1,
          title: "Approve prod deploy",
          status: "needs_you",
          version: 1,
        },
        wait: {
          botId: "bot-1",
          kind: "approval",
          reason: "Deploy now?",
          status: "active",
          metadata: { ask: "approval", env: "prod" },
        },
      });
      const askedItem = (
        asked.structuredContent as {
          item: { itemId: string };
          wait: { waitId: string; itemId: string };
        }
      ).item;
      const askedWaitId = (asked.structuredContent as { wait: { waitId: string } }).wait.waitId;
      const askedWait = (asked.structuredContent as { wait: { itemId: string } }).wait;
      expect(askedWait.itemId).toBe(askedItem.itemId);

      const replay = yield* callTool(
        "bot_ask_owner",
        {
          clientRequestId: "ask-1",
          title: "Approve prod deploy",
          question: "Deploy now?",
          ask: "approval",
          metadata: { env: "prod" },
        },
        boundScope,
      );
      expect(replay.isError).toBe(false);
      expect(replay.structuredContent).toMatchObject({
        replayed: true,
        item: { itemId: askedItem.itemId },
        wait: { waitId: askedWaitId },
      });
      expect(yield* countItems("bot-1")).toBe(1);

      const conflict = yield* callTool(
        "bot_ask_owner",
        { clientRequestId: "ask-1", title: "Something else" },
        boundScope,
      );
      expect(conflict.isError).toBe(true);
      expect(declaredFailure(conflict)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const withoutWait = yield* callTool(
        "bot_ask_owner",
        {
          itemId: askedItem.itemId,
          expectedVersion: 1,
          title: "Approve prod deploy (updated)",
          ask: null,
        },
        boundScope,
      );
      expect(withoutWait.isError).toBe(false);
      expect(withoutWait.structuredContent).toMatchObject({
        item: {
          itemId: askedItem.itemId,
          title: "Approve prod deploy (updated)",
          status: "needs_you",
          version: 2,
        },
        wait: null,
      });

      const staleUpdate = yield* callTool(
        "bot_ask_owner",
        { itemId: askedItem.itemId, expectedVersion: 1, title: "Stale" },
        boundScope,
      );
      expect(staleUpdate.isError).toBe(true);
      expect(declaredFailure(staleUpdate)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const defaultAsk = yield* callTool(
        "bot_ask_owner",
        { title: "Pick a database", ask: "decision" },
        boundScope,
      );
      expect(defaultAsk.isError).toBe(false);
      expect(defaultAsk.structuredContent).toMatchObject({
        item: { title: "Pick a database", status: "needs_you", number: 2 },
        wait: { kind: "decision", reason: "Pick a database", status: "active" },
      });

      const omittedAsk = yield* callTool(
        "bot_ask_owner",
        { title: "Choose a release date", question: null },
        boundScope,
      );
      expect(omittedAsk.isError).toBe(false);
      expect(omittedAsk.structuredContent).toMatchObject({
        item: { title: "Choose a release date", status: "needs_you", number: 3 },
        wait: { kind: "decision", reason: "Choose a release date", status: "active" },
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("rejects spoofed botId claims, cross-bot resources and stale epochs", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      const secondThreadId = ThreadId.make("thread-bot-two");
      const secondSessionId = "session-bot-two";
      const secondScope = threadScope(secondThreadId, secondSessionId);

      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* seedBot("bot-2");
      yield* bindSession({
        botId: "bot-2",
        threadId: secondThreadId,
        providerSessionId: secondSessionId,
      });

      const secondItem = yield* callTool(
        "bot_item_create",
        { clientRequestId: "bot2-item", title: "Bot 2 item" },
        secondScope,
      );
      expect(secondItem.isError).toBe(false);
      const secondItemId = (secondItem.structuredContent as { item: { itemId: string } }).item
        .itemId;
      const secondWait = yield* callTool(
        "bot_wait_upsert",
        { waitId: "wait-bot2", itemId: secondItemId, kind: "decision", reason: "Bot 2 wait" },
        secondScope,
      );
      expect(secondWait.isError).toBe(false);
      const secondAutomation = yield* callTool(
        "bot_automation_upsert",
        { automationId: "auto-bot2", name: "Bot 2 auto", timeZone: "UTC" },
        secondScope,
      );
      expect(secondAutomation.isError).toBe(false);

      const spoofedList = yield* callTool("bot_item_list", { botId: "bot-2" }, boundScope);
      expect(spoofedList.isError).toBe(true);
      expect(declaredFailure(spoofedList)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const spoofedEpoch = yield* callTool("bot_item_list", { expectedEpoch: 2 }, boundScope);
      expect(spoofedEpoch.isError).toBe(true);
      expect(declaredFailure(spoofedEpoch)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const spoofedCreate = yield* callTool(
        "bot_item_create",
        { clientRequestId: "spoof", title: "Spoofed", botId: "bot-2" },
        boundScope,
      );
      expect(spoofedCreate.isError).toBe(true);
      expect(declaredFailure(spoofedCreate)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const crossUpdate = yield* callTool(
        "bot_item_update",
        { itemId: secondItemId, expectedVersion: 1, title: "Hijacked" },
        boundScope,
      );
      expect(crossUpdate.isError).toBe(true);
      expect(declaredFailure(crossUpdate)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const crossComment = yield* callTool(
        "bot_item_comment",
        { clientRequestId: "spoof-comment", itemId: secondItemId, body: "Hijacked" },
        boundScope,
      );
      expect(crossComment.isError).toBe(true);
      expect(declaredFailure(crossComment)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const crossResolve = yield* callTool(
        "bot_wait_resolve",
        { waitId: "wait-bot2", resolution: "Hijacked" },
        boundScope,
      );
      expect(crossResolve.isError).toBe(true);
      expect(declaredFailure(crossResolve)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const crossAutomation = yield* callTool(
        "bot_automation_upsert",
        { automationId: "auto-bot2", name: "Hijacked", timeZone: "UTC" },
        boundScope,
      );
      expect(crossAutomation.isError).toBe(true);
      expect(declaredFailure(crossAutomation)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const isolatedItems = yield* callTool("bot_item_list", {}, boundScope);
      expect(isolatedItems.structuredContent).toMatchObject({ items: [] });
      const secondItems = yield* callTool("bot_item_list", {}, secondScope);
      expect(secondItems.structuredContent).toMatchObject({
        botId: "bot-2",
        items: [{ itemId: secondItemId, title: "Bot 2 item", status: "planned" }],
      });
      const secondAutomations = yield* callTool("bot_automation_list", {}, secondScope);
      expect(secondAutomations.structuredContent).toMatchObject({
        automations: [{ automationId: "auto-bot2", name: "Bot 2 auto" }],
      });

      yield* setActiveEpoch("bot-1", 2);
      const staleRead = yield* callTool("bot_item_list", {}, boundScope);
      expect(staleRead.isError).toBe(true);
      expect(declaredFailure(staleRead)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      const staleWrite = yield* callTool(
        "bot_ask_owner",
        { title: "Should be refused" },
        boundScope,
      );
      expect(staleWrite.isError).toBe(true);
      expect(declaredFailure(staleWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      expect(yield* countItems("bot-1")).toBe(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("rejects traversal and absolute Bot Home paths on read and write", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });

      for (const path of [
        "../secret.md",
        "/etc/passwd",
        "skills/../../escape.md",
        "memory\\..\\escape.md",
        "./memory/notes.md",
        ".env",
      ]) {
        const read = yield* callTool("bot_memory_read", { path }, boundScope);
        expect(read.isError).toBe(true);
        expect(declaredFailure(read)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });

        const write = yield* callTool(
          "bot_memory_write",
          { clientRequestId: `bad-${path}`, path, content: "nope", baseVersion: 0 },
          boundScope,
        );
        expect(write.isError).toBe(true);
        expect(declaredFailure(write)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
      }

      expect(yield* countRevisions("bot-1")).toBe(0);
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("keeps MCP memory in the read-only snapshot across an A to B coordinator switch", () =>
  withRuntimeDir((stateDir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const coordinator = yield* BotCoordinatorSwitch.BotCoordinatorSwitch;
      const snapshot = yield* BotHomeSnapshot.BotHomeSnapshot;

      const botId = "bot-switch";
      const homePath = "memory.md";
      yield* seedBot(botId, 1);
      yield* bindSession({
        botId,
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
        epoch: 1,
      });
      yield* coordinator.registerCoordinator(botId, String(environmentId));
      expect(yield* activeEpoch(botId)).toBe(1);

      const first = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "switch-write-1",
          path: homePath,
          content: "# Committed on A\n",
          baseVersion: 0,
        },
        boundScope,
      );
      expect(first.isError).toBe(false);
      expect(first.structuredContent).toMatchObject({ revision: 1, epoch: 1 });

      const second = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "switch-write-2",
          path: homePath,
          content: "# Superseded on A\n",
          baseVersion: 1,
        },
        boundScope,
      );
      expect(second.isError).toBe(false);
      expect(second.structuredContent).toMatchObject({ revision: 2, epoch: 1 });

      const undo = yield* callTool(
        "bot_memory_undo",
        { clientRequestId: "switch-undo-1", revision: 1 },
        boundScope,
      );
      expect(undo.isError).toBe(false);
      expect(undo.structuredContent).toMatchObject({
        revision: 3,
        content: "# Committed on A\n",
        replayed: false,
      });

      const manifestBeforeSwitch = yield* snapshot.exportSnapshotManifest(botId);
      expect(manifestBeforeSwitch.files.map((file) => file.path)).toEqual([homePath]);
      expect(manifestBeforeSwitch.version).toBe(3);

      const preflight = yield* coordinator.preflight(botId, "machine-B", {
        connected: true,
        modelAvailable: true,
        repoMapped: true,
        requiredTools: ["read_file", "write_file"],
        availableTools: ["read_file", "write_file", "terminal"],
        authValid: true,
      });
      expect(preflight.ok).toBe(true);
      yield* coordinator.initiateSwitch(botId, "machine-B", {
        switchId: "switch-mcp-1",
        expectedEpoch: 1,
        sourceOffline: false,
      });
      const committed = yield* coordinator.commitSwitch(botId, "switch-mcp-1", "machine-B");
      expect(committed.newEpoch).toBe(2);
      expect(yield* activeEpoch(botId)).toBe(2);

      const staleWrite = yield* callTool(
        "bot_memory_write",
        {
          clientRequestId: "switch-write-late",
          path: homePath,
          content: "# Late from A\n",
          baseVersion: 0,
        },
        boundScope,
      );
      expect(staleWrite.isError).toBe(true);
      expect(declaredFailure(staleWrite)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const manifest = yield* snapshot.exportSnapshotManifest(botId);
      expect(manifest).toEqual(manifestBeforeSwitch);

      const materialized = yield* BotHomeSnapshot.materializeReadOnlySnapshot(
        path.join(stateDir, "snapshot-for-b"),
        manifest,
        snapshot.fetchBlob,
      );
      expect(materialized.version).toBe(3);
      const onDisk = yield* fs.readFile(path.join(materialized.currentPath, homePath));
      expect(new TextDecoder().decode(onDisk)).toBe("# Committed on A\n");
      const stat = yield* fs.stat(path.join(materialized.currentPath, homePath));
      expect(stat.mode & 0o777).toBe(0o444);
    }),
  ),
);

it.effect(
  "a handed-off thread requires an explicit runtime binding before bot MCP tools accept writes",
  () =>
    withRuntimeDir((_stateDir) =>
      Effect.gen(function* () {
        const handoff = yield* BotHandoffService.BotHandoffService;
        const bots = yield* BotService.BotService;
        const store = yield* ThreadControlStore.ThreadControlStore;
        const created = yield* bots.createBotBlank({ name: "Handoff MCP Bot" });
        const botId = created.bot.botId;
        const handoffThreadId = ThreadId.make("thread-handoff-mcp");
        const handoffProviderSessionId = "session-handoff-mcp";
        const result = yield* handoff.handOffThread({
          sourceEnvironmentId: environmentId,
          sourceThreadId: handoffThreadId,
          messagePosition: 2,
          target: { kind: "existing", botId },
          goal: "Pick up the handed-off work",
          clientRequestId: "handoff-mcp-e2e",
          notifyBot: async () => handoffProviderSessionId,
        });
        expect(result.replayed).toBe(false);

        const handoffScope = threadScope(handoffThreadId, handoffProviderSessionId);
        const beforeIssue = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "handoff-before-issue",
            path: memoryPath,
            content: "too early",
            baseVersion: 0,
          },
          handoffScope,
        );
        expect(beforeIssue.isError).toBe(true);
        expect(declaredFailure(beforeIssue)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        const db = yield* BotDatabase.BotDatabase;
        const control = yield* store.getState(environmentId, handoffThreadId);
        expect(control).toMatchObject({
          state: "bot_managed",
          botId,
          bindingId: result.bindingId,
          controlVersion: 1,
        });
        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMcpService.issueBotSessionBindingWithSql(sql, {
              botId,
              environmentId,
              threadId: handoffThreadId,
              providerInstanceId,
              providerSessionId: handoffProviderSessionId,
              bindingId: result.bindingId,
              botEpoch: 1,
              roleKind: "work",
              controlVersion: control.controlVersion,
            }),
          ),
        );

        const deniedWrite = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "handoff-write",
            path: memoryPath,
            content: "from handoff",
            baseVersion: 0,
          },
          handoffScope,
        );
        expect(deniedWrite.isError).toBe(true);
        expect(declaredFailure(deniedWrite)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        const acceptedAsk = yield* callTool(
          "bot_ask_owner",
          { clientRequestId: "handoff-ask", title: "Confirm the handoff" },
          handoffScope,
        );
        expect(acceptedAsk.isError).toBe(true);
        expect(declaredFailure(acceptedAsk)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        const spoofedScope = threadScope(handoffThreadId, "session-someone-else");
        const spoofed = yield* callTool(
          "bot_memory_write",
          { clientRequestId: "handoff-spoof", path: memoryPath, content: "stolen", baseVersion: 0 },
          spoofedScope,
        );
        expect(spoofed.isError).toBe(true);
        expect(declaredFailure(spoofed)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        const pinnedRead = yield* callTool("bot_memory_read", { path: memoryPath }, handoffScope);
        expect(pinnedRead.isError).toBe(false);
        expect(pinnedRead.structuredContent).toMatchObject({
          botId,
          revision: 0,
          content: null,
        });

        yield* setActiveEpoch(botId, 2);
        const stale = yield* callTool("bot_memory_read", { path: memoryPath }, handoffScope);
        expect(stale.isError).toBe(true);
        expect(declaredFailure(stale)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
      }),
    ),
);

it.effect("initializes memory tools on the V1 BotDatabase scaffold", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const written = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "v1-write", path: memoryPath, content: "v1 scaffold", baseVersion: 0 },
        boundScope,
      );
      expect(written.isError).toBe(false);
      expect(written.structuredContent).toMatchObject({
        revision: 1,
        content: "v1 scaffold",
        replayed: false,
      });
      const read = yield* callTool("bot_memory_read", { path: memoryPath }, boundScope);
      expect(read.isError).toBe(false);
      expect(read.structuredContent).toMatchObject({ revision: 1, content: "v1 scaffold" });
    }).pipe(Effect.provide(layerHarness(stateDir, BotDatabase.CORE_BOT_MIGRATIONS))),
  ),
);

it.effect(
  "an authenticated session dispatches, lists and reports a bot worker, and spoofed, paused or revoked sessions are refused",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* seedBot("bot-worker");
        yield* bindSession({
          botId: "bot-worker",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "worker-item-1", title: "Dispatch a worker", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        const workerEnvironmentId = EnvironmentId.make("env-bot-mcp-worker");

        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "worker-dispatch-1",
            itemId,
            chatId,
            targetEnvironmentId: workerEnvironmentId,
            workerThreadId: "thread-bot-mcp-worker-1",
            projectId: "project-bot-mcp",
            payload: { prompt: "Run the checks" },
          },
          boundScope,
        );
        expect(dispatched.isError).toBe(false);
        const dispatchContent = dispatched.structuredContent as Record<string, unknown>;
        expect(dispatchContent).toMatchObject({
          botId: "bot-worker",
          epoch: 1,
          itemId,
          chatId,
          dispatchId: "worker-dispatch-1",
          commandId: "command:bot:worker-dispatch:worker-dispatch-1",
          targetEnvironmentId: workerEnvironmentId,
          workerThreadId: "thread-bot-mcp-worker-1",
          dispatchStatus: "planned",
          replayed: false,
        });
        const workerId = String(dispatchContent["workerId"]);
        const bindingId = String(dispatchContent["bindingId"]);
        expect(bindingId.length).toBeGreaterThan(0);
        expect(dispatchContent["controlVersion"]).toBe(1);

        const db = yield* BotDatabase.BotDatabase;
        const workerRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly worker_id: string;
                readonly binding_id: string;
                readonly control_version: number;
                readonly dispatch_id: string;
                readonly command_id: string;
                readonly item_id: string;
                readonly chat_id: string;
              }>`
                SELECT
                  worker_id,
                  binding_id,
                  control_version,
                  dispatch_id,
                  command_id,
                  item_id,
                  chat_id
                FROM bot_workers
                WHERE worker_id = ${workerId}
                LIMIT 1
              `,
          ),
        );
        expect(workerRows).toHaveLength(1);
        expect(workerRows[0]).toMatchObject({
          binding_id: bindingId,
          control_version: 1,
          dispatch_id: "worker-dispatch-1",
          command_id: "command:bot:worker-dispatch:worker-dispatch-1",
          item_id: itemId,
          chat_id: chatId,
        });
        const outboxRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly operation_id: string | null;
                readonly step_key: string | null;
                readonly command_id: string | null;
                readonly binding_id: string | null;
                readonly control_version: number | null;
                readonly status: string;
              }>`
                SELECT operation_id, step_key, command_id, binding_id, control_version, status
                FROM bot_outbox_actions
                WHERE action_id = ${String(dispatchContent["outboxActionId"])}
                LIMIT 1
              `,
          ),
        );
        expect(outboxRows).toHaveLength(1);
        expect(outboxRows[0]).toMatchObject({
          operation_id: "worker-dispatch-1",
          step_key: "dispatch",
          command_id: "command:bot:worker-dispatch:worker-dispatch-1",
          binding_id: bindingId,
          control_version: 1,
          status: "pending",
        });

        const replay = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "worker-dispatch-1",
            itemId,
            chatId,
            targetEnvironmentId: workerEnvironmentId,
            workerThreadId: "thread-bot-mcp-worker-1",
            projectId: "project-bot-mcp",
            payload: { prompt: "Run the checks" },
          },
          boundScope,
        );
        expect(replay.isError).toBe(false);
        expect(replay.structuredContent).toMatchObject({ workerId, replayed: true });

        const listed = yield* callTool("bot_worker_list", { itemId }, boundScope);
        expect(listed.isError).toBe(false);
        expect(listed.structuredContent).toMatchObject({
          botId: "bot-worker",
          epoch: 1,
          workers: [
            {
              workerId,
              itemId,
              chatId,
              dispatchId: "worker-dispatch-1",
              commandId: "command:bot:worker-dispatch:worker-dispatch-1",
              bindingId,
              controlVersion: 1,
              controlState: "bot_managed",
              dispatchStatus: "planned",
            },
          ],
        });

        const reported = yield* callTool(
          "bot_worker_report",
          {
            workerId,
            clientRequestId: "worker-report-1",
            body: "The worker finished the checks",
          },
          boundScope,
        );
        expect(reported.isError).toBe(false);
        expect(reported.structuredContent).toMatchObject({
          botId: "bot-worker",
          epoch: 1,
          workerId,
          itemId,
          chatId,
          destination: "chat",
          handedOver: false,
          delivered: false,
        });
        expect(yield* countItemComments(itemId)).toBe(1);

        const reportReplay = yield* callTool(
          "bot_worker_report",
          {
            workerId,
            clientRequestId: "worker-report-1",
            body: "The worker finished the checks",
          },
          boundScope,
        );
        expect(reportReplay.isError).toBe(false);
        expect(reportReplay.structuredContent).toMatchObject({
          commentId: (reported.structuredContent as { commentId: string }).commentId,
        });
        expect(yield* countItemComments(itemId)).toBe(1);

        const closedTarget = yield* callTool(
          "bot_worker_report",
          {
            workerId,
            body: "Must not be routed",
            deliveryChatId: "chat-closed-target",
          },
          boundScope,
        );
        expect(closedTarget.isError).toBe(true);
        expect(declaredFailure(closedTarget)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(yield* countItemComments(itemId)).toBe(1);

        const spoofedScope = threadScope(boundThreadId, "session-bot-spoofed");
        const spoofedDispatch = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "worker-dispatch-spoofed",
            itemId,
            chatId,
            workerThreadId: "thread-bot-mcp-worker-2",
            payload: { prompt: "Hijack" },
          },
          spoofedScope,
        );
        expect(spoofedDispatch.isError).toBe(true);
        expect(declaredFailure(spoofedDispatch)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        const spoofedReport = yield* callTool(
          "bot_worker_report",
          { workerId, body: "Spoofed report" },
          spoofedScope,
        );
        expect(spoofedReport.isError).toBe(true);

        yield* setBotStatus("bot-worker", "paused");
        const pausedDispatch = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "worker-dispatch-paused",
            itemId,
            chatId,
            workerThreadId: "thread-bot-mcp-worker-3",
            payload: { prompt: "Paused" },
          },
          boundScope,
        );
        expect(pausedDispatch.isError).toBe(true);
        expect(declaredFailure(pausedDispatch)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        yield* setBotStatus("bot-worker", "active");

        yield* db.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMcpService.revokeBotSessionBindingsForThreadWithSql(sql, {
              environmentId,
              threadId: boundThreadId,
              revokedAt: "2026-01-02T00:00:00.000Z",
            }),
          ),
        );
        const revokedList = yield* callTool("bot_worker_list", { itemId }, boundScope);
        expect(revokedList.isError).toBe(true);
        expect(declaredFailure(revokedList)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
      }).pipe(Effect.provide(layerHarness(stateDir))),
    ),
);

it.effect(
  "a superseded non-Home machine fails closed without leaving an unclaimable local wake when Home is unreachable",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-inactive-coordinator-report";
        const session = "session-bot-inactive-coordinator-report";
        const scope = threadScope(boundThreadId, session);
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: session,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, scope);
        expect(opened.isError).toBe(false);
        const chat = (
          opened.structuredContent as {
            chat: { chatId: string; metadata: { threadId: string } };
          }
        ).chat;
        const chatId = chat.chatId;
        const itemResult = yield* callTool(
          "bot_item_create",
          { clientRequestId: "inactive-coordinator-item", title: "Report after move", chatId },
          scope,
        );
        expect(itemResult.isError).toBe(false);
        const itemId = (itemResult.structuredContent as { item: { itemId: string } }).item.itemId;
        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "inactive-coordinator-dispatch",
            itemId,
            chatId,
            payload: { prompt: "Run on the old coordinator" },
          },
          scope,
        );
        expect(dispatched.isError).toBe(false);
        const dispatchContent = dispatched.structuredContent as Record<string, unknown>;
        const workerId = String(dispatchContent["workerId"]);
        const workerThreadId = ThreadId.make(String(dispatchContent["workerThreadId"]));
        const workerSession = "session-inactive-coordinator-worker";
        yield* bindSession({
          botId,
          threadId: workerThreadId,
          providerSessionId: workerSession,
          roleKind: "work",
          bindingId: String(dispatchContent["bindingId"]),
          controlVersion: Number(dispatchContent["controlVersion"]),
        });

        const database = yield* BotDatabase.BotDatabase;
        // The coordinator moved to machine-B at epoch 2 while this machine is not Home: it is a
        // superseded non-Home machine and keeps only history for the old worker binding.
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`UPDATE bots SET active_epoch = 2 WHERE bot_id = ${botId}`;
              yield* sql`
                INSERT INTO bot_coordinator_state (
                  bot_id, active_machine_id, active_epoch, status, pending_switch_id, updated_at,
                  home_machine_id
                ) VALUES (
                  ${botId}, 'machine-B', 2, 'active', NULL, ${seededAt}, 'machine-H'
                )
                ON CONFLICT(bot_id) DO UPDATE SET
                  active_machine_id = excluded.active_machine_id,
                  active_epoch = excluded.active_epoch,
                  status = excluded.status,
                  pending_switch_id = excluded.pending_switch_id,
                  home_machine_id = excluded.home_machine_id,
                  updated_at = excluded.updated_at
              `;
            }),
          ),
        );

        const report = yield* callTool(
          "bot_worker_report",
          {
            workerId,
            clientRequestId: "inactive-coordinator-report",
            kind: "completed",
            body: "Finished on the old coordinator",
          },
          threadScope(workerThreadId, workerSession),
        );
        expect(report.isError).toBe(true);
        expect(declaredFailure(report)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          message: expect.stringContaining("Home machine machine-H"),
        });

        const outboxRows = () =>
          database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly action_id: string;
                  readonly status: string;
                  readonly last_error: string | null;
                  readonly target_environment_id: string;
                }>`
                  SELECT action_id, status, last_error, target_environment_id
                  FROM bot_outbox_actions
                  WHERE bot_id = ${botId} AND command_type = 'worker.report'
                  ORDER BY action_id ASC
                `,
            ),
          );
        // No unclaimable local wake may be left behind for the old coordinator.
        expect(yield* outboxRows()).toHaveLength(0);
        // Running ticks on both the old and new coordinators never wakes from a local pending row.
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        yield* BotRuntimeLayer.runBotBackgroundTick(EnvironmentId.make("machine-B"));
        expect(yield* outboxRows()).toHaveLength(0);
        expect(
          runtime.threadMessages.filter((message) =>
            message.text.includes("Finished on the old coordinator"),
          ),
        ).toHaveLength(0);
      }),
    ),
);

it.effect(
  "worker reports wake a live bot once for completion, failure and needs_input and stay quiet for progress or history",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-worker-wake";
        const session = "session-bot-worker-wake";
        const scope = threadScope(boundThreadId, session);
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: session,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, scope);
        expect(opened.isError).toBe(false);
        const chat = (
          opened.structuredContent as {
            chat: { chatId: string; metadata: { threadId: string } };
          }
        ).chat;
        const chatId = chat.chatId;
        const homeThreadId = chat.metadata.threadId;
        const itemResult = yield* callTool(
          "bot_item_create",
          { clientRequestId: "wake-item", title: "Worker wake item", chatId },
          scope,
        );
        expect(itemResult.isError).toBe(false);
        const itemId = (itemResult.structuredContent as { item: { itemId: string } }).item.itemId;

        const dispatchWorker = (key: string, targetItemId = itemId) =>
          Effect.gen(function* () {
            const dispatched = yield* callTool(
              "bot_worker_dispatch",
              {
                clientRequestId: `wake-dispatch-${key}`,
                itemId: targetItemId,
                chatId,
                payload: { prompt: `Run worker ${key}` },
              },
              scope,
            );
            expect(dispatched.isError).toBe(false);
            const content = dispatched.structuredContent as Record<string, unknown>;
            const workerId = String(content["workerId"]);
            const workerThreadId = ThreadId.make(String(content["workerThreadId"]));
            const workerSession = `session-worker-${key}`;
            yield* bindSession({
              botId,
              threadId: workerThreadId,
              providerSessionId: workerSession,
              roleKind: "work",
              bindingId: String(content["bindingId"]),
              controlVersion: Number(content["controlVersion"]),
            });
            return {
              workerId,
              workerThreadId,
              workerScope: threadScope(workerThreadId, workerSession),
            };
          });

        const report = (
          worker: {
            readonly workerId: string;
            readonly workerScope: McpInvocationContext.McpInvocationScope;
          },
          key: string,
          kind: string,
          body: string,
        ) =>
          callTool(
            "bot_worker_report",
            {
              workerId: worker.workerId,
              clientRequestId: `wake-report-${key}`,
              kind,
              body,
            },
            worker.workerScope,
          );

        const wakesWith = (body: string) =>
          runtime.threadMessages.filter(
            (message) => String(message.threadId) === homeThreadId && message.text.includes(body),
          );

        const completed = yield* dispatchWorker("completed");
        const completedBody = "The checks passed";
        const completedReport = yield* report(completed, "completed", "completed", completedBody);
        expect(completedReport.isError).toBe(false);
        expect(completedReport.structuredContent).toMatchObject({ delivered: false });
        expect(wakesWith(completedBody)).toHaveLength(0);
        const db = yield* BotDatabase.BotDatabase;
        const wakeRows = () =>
          db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly action_id: string; readonly status: string }>`
                  SELECT action_id, status
                  FROM bot_outbox_actions
                  WHERE bot_id = ${botId} AND command_type = 'worker.report'
                  ORDER BY action_id ASC
                `,
            ),
          );
        // The report and its pending wake commit together; the next scan is what sends it.
        expect(yield* wakeRows()).toHaveLength(1);
        expect((yield* wakeRows())[0]?.status).toBe("pending");
        // Replaying the same report before its queued wake is scanned is still one comment and one wake.
        const completedReplay = yield* report(completed, "completed", "completed", completedBody);
        expect(completedReplay.isError).toBe(false);
        expect(completedReplay.structuredContent).toMatchObject({
          commentId: (completedReport.structuredContent as { commentId: string }).commentId,
        });
        expect(yield* wakeRows()).toHaveLength(1);
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(completedBody)).toHaveLength(1);
        const completedWake = wakesWith(completedBody)[0];
        expect(completedWake).toBeDefined();
        // The wake turn only carries the report; the provider hook supplies the preamble.
        expect(completedWake?.text).not.toContain("You are bot-worker-wake");
        expect(completedWake?.text).not.toContain("## Core rules");
        expect(completedWake?.text).not.toContain("## SOUL.md");
        const deliveredReplay = yield* report(completed, "completed", "completed", completedBody);
        expect(deliveredReplay.structuredContent).toMatchObject({ delivered: true });
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(completedBody)).toHaveLength(1);
        expect(yield* countItemComments(itemId)).toBe(1);

        const failed = yield* dispatchWorker("failed");
        const failedBody = "The build failed";
        expect((yield* report(failed, "failed", "failed", failedBody)).isError).toBe(false);
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(failedBody)).toHaveLength(1);
        expect(wakesWith(failedBody)[0]?.text).toContain("failed");

        const needsInput = yield* dispatchWorker("needs-input");
        const needsInputBody = "Which database should I migrate?";
        expect(
          (yield* report(needsInput, "needs_input", "needs_input", needsInputBody)).isError,
        ).toBe(false);
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(needsInputBody)).toHaveLength(1);
        expect(wakesWith(needsInputBody)[0]?.text).toContain("bot_ask_owner");

        const progress = yield* dispatchWorker("progress");
        const progressBody = "Halfway through the tests";
        const progressReport = yield* report(progress, "progress", "progress", progressBody);
        expect(progressReport.isError).toBe(false);
        expect(progressReport.structuredContent).toMatchObject({ delivered: false });
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(progressBody)).toHaveLength(0);
        expect(yield* countItemComments(itemId)).toBe(4);

        // A report queued before the owner took the worker over must not wake after takeover.
        const taken = yield* dispatchWorker("taken");
        const takenBody = "Result queued before takeover";
        const takenReport = yield* report(taken, "taken", "completed", takenBody);
        expect(takenReport.isError).toBe(false);
        const handoff = yield* BotHandoffService.BotHandoffService;
        yield* handoff.takeOverWorker({
          workerEnvironmentId: environmentId,
          workerThreadId: taken.workerThreadId,
        });
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(takenBody)).toHaveLength(0);
        expect(yield* countItemComments(itemId)).toBe(5);

        // An archived/cancelled item keeps the report as history only.
        const archivedItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "wake-item-cancelled", title: "Cancelled item", chatId },
          scope,
        );
        expect(archivedItem.isError).toBe(false);
        const archivedItemId = (archivedItem.structuredContent as { item: { itemId: string } }).item
          .itemId;
        const cancelledWorker = yield* dispatchWorker("cancelled", archivedItemId);
        const cancelled = yield* callTool(
          "bot_item_update",
          { itemId: archivedItemId, status: "canceled" },
          scope,
        );
        expect(cancelled.isError).toBe(false);
        const cancelledBody = "Finished after the item was cancelled";
        const cancelledReport = yield* report(
          cancelledWorker,
          "cancelled",
          "completed",
          cancelledBody,
        );
        expect(cancelledReport.isError).toBe(false);
        expect(cancelledReport.structuredContent).toMatchObject({
          retainedOnly: true,
          delivered: false,
        });
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(cancelledBody)).toHaveLength(0);
        expect(yield* countItemComments(archivedItemId)).toBe(1);

        // A paused bot records the report but does not wake until it is active again.
        const pausedWorker = yield* dispatchWorker("paused");
        const pausedBody = "Finished while the bot was paused";
        expect((yield* report(pausedWorker, "paused", "completed", pausedBody)).isError).toBe(
          false,
        );
        yield* setBotStatus(botId, "paused");
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(pausedBody)).toHaveLength(0);
        expect(yield* countItemComments(itemId)).toBe(6);
        yield* setBotStatus(botId, "active");
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(pausedBody)).toHaveLength(1);

        // An archived bot records the report but does not wake.
        const archivedBotWorker = yield* dispatchWorker("archived-bot");
        const archivedBotBody = "Finished while the bot was archived";
        expect(
          (yield* report(archivedBotWorker, "archived-bot", "completed", archivedBotBody)).isError,
        ).toBe(false);
        yield* setBotStatus(botId, "archived");
        yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
        expect(wakesWith(archivedBotBody)).toHaveLength(0);
        expect(yield* countItemComments(itemId)).toBe(7);
      }),
    ),
);

it.effect(
  "stage 2 adversarial P1-4: a cross-environment dispatch with attachments is refused before any launch",
  () =>
    withRuntimeDir(() =>
      Effect.gen(function* () {
        const botId = "bot-remote-attachment-guard";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "remote-attachment-item", title: "Remote checks", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        const attachments = [
          { path: "/tmp/spec.pdf", name: "spec.pdf", mediaType: "application/pdf" },
        ];

        const refused = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "remote-attachment-dispatch",
            itemId,
            chatId,
            // The caller sits in env-bot-mcp; the target is a linked peer.
            targetEnvironmentId: "env-remote-peer",
            attachments,
            payload: { prompt: "Read the attached spec" },
          },
          boundScope,
        );
        expect(refused.isError).toBe(true);
        const failure = declaredFailure(refused);
        expect(failure).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        expect(String(failure?.["message"])).toContain("cannot carry attachments");

        // No worker row or outbox action was created for the refused dispatch.
        const db = yield* BotDatabase.BotDatabase;
        const workers = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly worker_id: string }>`
                SELECT worker_id
                FROM bot_workers
                WHERE bot_id = ${botId} AND dispatch_id = ${"remote-attachment-dispatch"}
              `,
          ),
        );
        expect(workers).toHaveLength(0);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch launches a local native worker thread when no worker thread is reserved",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-launch";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "local-worker-item", title: "Local worker", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const launched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "local-worker-launch",
            itemId,
            chatId,
            payload: { prompt: "Run the local worker" },
          },
          boundScope,
        );
        expect(launched.isError).toBe(false);
        const content = launched.structuredContent as Record<string, unknown>;
        const workerThreadId = String(content["workerThreadId"] ?? "");
        expect(workerThreadId.length).toBeGreaterThan(0);
        expect(content).toMatchObject({
          targetEnvironmentId: environmentId,
          dispatchStatus: "launched",
          remoteThreadKey: workerThreadId,
          replayed: false,
        });
        const remoteCommandKey = String(content["remoteCommandKey"] ?? "");
        expect(remoteCommandKey).toMatch(/^bot-worker-send:[0-9a-f]{64}$/);

        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadLaunches[0]).toMatchObject({
          projectId: ProjectId.make("project:bot-mcp-native"),
          title: "Run the local worker",
          workspaceStrategy: { type: "root" },
          createdBy: "agent",
          creationSource: "mcp",
        });
        expect(String(runtime.threadLaunches[0]?.commandId ?? "")).toMatch(
          /^bot-worker-launch:[0-9a-f]{64}$/,
        );
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadMessages[0]).toMatchObject({
          projectId: ProjectId.make("project:bot-mcp-native"),
          threadId: workerThreadId,
          text: "Run the local worker",
          mode: "queue",
        });
        expect(String(runtime.threadMessages[0]?.commandId ?? "")).toBe(remoteCommandKey);

        const db = yield* BotDatabase.BotDatabase;
        const rows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly worker_environment_id: string;
                readonly target_environment_id: string;
                readonly worker_thread_id: string;
                readonly remote_thread_key: string | null;
                readonly remote_command_key: string | null;
                readonly remote_run_id: string | null;
                readonly dispatch_status: string;
              }>`
                SELECT
                  worker_environment_id,
                  target_environment_id,
                  worker_thread_id,
                  remote_thread_key,
                  remote_command_key,
                  remote_run_id,
                  dispatch_status
                FROM bot_workers
                WHERE bot_id = ${botId} AND dispatch_id = ${"local-worker-launch"}
              `,
          ),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          worker_environment_id: String(environmentId),
          target_environment_id: String(environmentId),
          worker_thread_id: workerThreadId,
          remote_thread_key: workerThreadId,
          remote_command_key: remoteCommandKey,
          dispatch_status: "launched",
        });
        expect(String(rows[0]?.remote_run_id ?? "")).toContain("run:bot-mcp-native:");
        const outboxRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly status: string;
                readonly command_id: string | null;
                readonly run_id: string | null;
              }>`
                SELECT status, command_id, run_id
                FROM bot_outbox_actions
                WHERE action_id = ${String(content["outboxActionId"])}
                LIMIT 1
              `,
          ),
        );
        expect(outboxRows).toHaveLength(1);
        expect(outboxRows[0]).toMatchObject({
          status: "completed",
          command_id: remoteCommandKey,
          run_id: rows[0]?.remote_run_id,
        });
      }),
    ),
);

it.effect(
  "bot_worker_dispatch honors explicit modelSelection and resolves worktree baseRef locally",
  () =>
    withRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const repoDir = NodePath.join(stateDir, "repo");
        createTestGitRepo(repoDir);
        runtime.projectWorkspaceRoots.set("project:git-repo", repoDir);
        const botId = "bot-local-selection-worktree";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "selection-worktree");
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        runtime.worktrees.splice(0);
        const selection = { instanceId: providerInstanceId, model: "mock-model" };

        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "local-selection-worktree",
            itemId,
            chatId,
            projectId: "project:git-repo",
            workspaceRoot: repoDir,
            modelSelection: selection,
            workspaceStrategy: { type: "worktree" },
            payload: { prompt: "Edit the repo in an isolated worktree" },
          },
          boundScope,
        );
        expect(dispatched.isError, JSON.stringify(declaredFailure(dispatched))).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadLaunches[0]).toMatchObject({
          projectId: ProjectId.make("project:git-repo"),
          modelSelection: selection,
          workspaceStrategy: { type: "worktree", baseRef: "main" },
        });
        expect(runtime.threadLaunches[0]?.workspaceStrategy.type).toBe("worktree");
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadMessages[0]?.modelSelection).toEqual(selection);
        expect(runtime.worktrees).toHaveLength(1);
        expect(runtime.worktrees[0]?.baseRef).toBe("main");
        expect(runtime.worktrees[0]?.path).not.toBe(repoDir);
        expect(NodeFS.existsSync(runtime.worktrees[0]!.path)).toBe(true);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch fails closed for unknown, disabled, errored, or unauthenticated modelSelection",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-invalid-selection";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "invalid-selection");
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const selections = [
          {
            label: "unknown-model",
            selection: { instanceId: providerInstanceId, model: "missing-model" },
          },
          {
            label: "unknown-provider",
            selection: {
              instanceId: ProviderInstanceId.make("missing-provider"),
              model: "mock-model",
            },
          },
          {
            label: "disabled-provider",
            selection: {
              instanceId: ProviderInstanceId.make("disabled-provider"),
              model: "mock-model",
            },
          },
          {
            label: "errored-provider",
            selection: {
              instanceId: ProviderInstanceId.make("error-provider"),
              model: "mock-model",
            },
          },
          {
            label: "unauthenticated-provider",
            selection: {
              instanceId: ProviderInstanceId.make("unauthenticated-provider"),
              model: "mock-model",
            },
          },
        ] as const;
        for (const { label, selection } of selections) {
          const rejected = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: `invalid-selection-${label}`,
              itemId,
              chatId,
              modelSelection: selection,
              payload: { prompt: "This selection must not launch" },
            },
            boundScope,
          );
          expect(rejected.isError, label).toBe(true);
          expect(declaredFailure(rejected), label).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
        }
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch fails closed for worktree isolation on scratch without a project",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-scratch-worktree";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "scratch-worktree");
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        for (const [label, workspaceStrategy] of [
          ["worktree", { type: "worktree" as const }],
          ["existing", { type: "existing_worktree" as const, worktreePath: "/tmp/not-a-project" }],
        ] as const) {
          const rejected = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: `scratch-worktree-${label}`,
              itemId,
              chatId,
              workspaceStrategy,
              payload: { prompt: "Scratch cannot host a worktree" },
            },
            boundScope,
          );
          expect(rejected.isError, label).toBe(true);
          const failure = declaredFailure(rejected);
          expect(failure, label).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
          expect(String(failure?.["message"]), label).toContain(
            "worktree isolation requires a bound or specified git project",
          );
        }
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch accepts an explicit modelSelection from a provider that advertises no models",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-empty-catalog-selection";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(
          botId,
          "empty-catalog-selection",
        );
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const selection = {
          instanceId: ProviderInstanceId.make("empty-catalog-provider"),
          model: "unlisted-model",
        };
        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "empty-catalog-selection",
            itemId,
            chatId,
            modelSelection: selection,
            payload: { prompt: "Use the provider that lists no models yet" },
          },
          boundScope,
        );
        expect(dispatched.isError, JSON.stringify(declaredFailure(dispatched))).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadLaunches[0]?.modelSelection).toEqual(selection);
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadMessages[0]?.modelSelection).toEqual(selection);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch validates existing_worktree.worktreePath against the project's git worktrees",
  () =>
    withRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const repoDir = NodePath.join(stateDir, "repo");
        createTestGitRepo(repoDir);
        runtime.projectWorkspaceRoots.set("project:git-repo", repoDir);
        const botId = "bot-local-existing-worktree";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "existing-worktree");
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const outsideDir = NodePath.join(stateDir, "outside-worktree");
        NodeFS.mkdirSync(outsideDir, { recursive: true });
        const rejected = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "existing-worktree-outside",
            itemId,
            chatId,
            projectId: "project:git-repo",
            workspaceRoot: repoDir,
            workspaceStrategy: { type: "existing_worktree", worktreePath: outsideDir },
            payload: { prompt: "Launch into an arbitrary host directory" },
          },
          boundScope,
        );
        expect(rejected.isError).toBe(true);
        expect(declaredFailure(rejected)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(String(declaredFailure(rejected)?.["message"])).toContain(
          "worktreePath must be one of the project's git worktrees",
        );
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);

        const worktreePath = NodePath.join(stateDir, "linked-worktree");
        runGit(repoDir, ["worktree", "add", "-b", "feature-existing", worktreePath, "main"]);
        const accepted = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "existing-worktree-linked",
            itemId,
            chatId,
            projectId: "project:git-repo",
            workspaceRoot: repoDir,
            workspaceStrategy: { type: "existing_worktree", worktreePath },
            payload: { prompt: "Launch into the registered worktree" },
          },
          boundScope,
        );
        expect(accepted.isError, JSON.stringify(declaredFailure(accepted))).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(1);
        const launch = runtime.threadLaunches[0];
        expect(launch?.workspaceStrategy.type).toBe("existing_worktree");
        if (launch?.workspaceStrategy.type === "existing_worktree") {
          expect(NodeFS.realpathSync(launch.workspaceStrategy.worktreePath)).toBe(
            NodeFS.realpathSync(worktreePath),
          );
        }
      }),
    ),
);

it.effect(
  "bot_worker_dispatch rejects an existing_worktree named through the raw caller workspaceRoot even with attachments",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const repoServerside = NodePath.join(stateDir, "trusted-repo");
        const otherRepoDir = NodePath.join(stateDir, "other-repo");
        createTestGitRepo(repoServerside);
        createTestGitRepo(otherRepoDir);
        runtime.projectWorkspaceRoots.set("project:git-repo", repoServerside);
        const botId = "bot-local-untrusted-existing-worktree";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(
          botId,
          "untrusted-existing-worktree",
        );
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const otherRepoFile = NodePath.join(otherRepoDir, "secret.txt");
        NodeFS.writeFileSync(otherRepoFile, "not for this project\n", "utf8");
        const otherWorktreePath = NodePath.join(stateDir, "other-linked-worktree");
        runGit(otherRepoDir, ["worktree", "add", "-b", "other-linked", otherWorktreePath, "main"]);
        for (const worktreePath of [otherRepoDir, otherWorktreePath]) {
          const rejected = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: `untrusted-existing-worktree-${NodePath.basename(worktreePath)}`,
              itemId,
              chatId,
              projectId: "project:git-repo",
              // Raw caller input points at an arbitrary repository with its own worktrees.
              workspaceRoot: otherRepoDir,
              workspaceStrategy: { type: "existing_worktree", worktreePath },
              attachments: [{ path: otherRepoFile }],
              payload: { prompt: "Enter another project's worktree with an attachment" },
            },
            boundScope,
          );
          expect(rejected.isError, worktreePath).toBe(true);
          expect(declaredFailure(rejected), worktreePath).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
          expect(String(declaredFailure(rejected)?.["message"]), worktreePath).toContain(
            "worktreePath must be one of the project's git worktrees",
          );
        }
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch isolates two parallel worktree workers in distinct git worktrees and branches",
  () =>
    withRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const repoDir = NodePath.join(stateDir, "repo");
        createTestGitRepo(repoDir);
        runtime.projectWorkspaceRoots.set("project:git-repo", repoDir);
        const botId = "bot-local-parallel-worktrees";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "parallel-worktree");
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        runtime.worktrees.splice(0);

        const dispatch = (worker: number) =>
          callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: `parallel-worktree-${worker}`,
              itemId,
              chatId,
              projectId: "project:git-repo",
              workspaceRoot: repoDir,
              workspaceStrategy: { type: "worktree" },
              payload: { prompt: `Parallel worker ${worker}` },
            },
            boundScope,
          );
        const [first, second] = yield* Effect.all([dispatch(1), dispatch(2)], {
          concurrency: 2,
        });
        expect(first.isError, JSON.stringify(declaredFailure(first))).toBe(false);
        expect(second.isError, JSON.stringify(declaredFailure(second))).toBe(false);
        const firstThreadId = String(
          (first.structuredContent as Record<string, unknown>)["workerThreadId"] ?? "",
        );
        const secondThreadId = String(
          (second.structuredContent as Record<string, unknown>)["workerThreadId"] ?? "",
        );
        expect(firstThreadId.length).toBeGreaterThan(0);
        expect(secondThreadId.length).toBeGreaterThan(0);
        expect(firstThreadId).not.toBe(secondThreadId);

        expect(runtime.threadLaunches).toHaveLength(2);
        for (const launch of runtime.threadLaunches) {
          expect(launch.projectId).toBe(ProjectId.make("project:git-repo"));
          expect(launch.workspaceStrategy).toMatchObject({ type: "worktree", baseRef: "main" });
        }
        expect(runtime.worktrees).toHaveLength(2);
        const [worktreeOne, worktreeTwo] = runtime.worktrees;
        if (worktreeOne === undefined || worktreeTwo === undefined) {
          throw new Error("expected two worktrees");
        }
        expect(worktreeOne.path).not.toBe(repoDir);
        expect(worktreeTwo.path).not.toBe(repoDir);
        expect(worktreeOne.path).not.toBe(worktreeTwo.path);
        expect(worktreeOne.branch).not.toBe(worktreeTwo.branch);
        expect(NodeFS.existsSync(worktreeOne.path)).toBe(true);
        expect(NodeFS.existsSync(worktreeTwo.path)).toBe(true);
        expect(runGit(repoDir, ["worktree", "list", "--porcelain"])).toContain(worktreeOne.path);
        expect(runGit(repoDir, ["worktree", "list", "--porcelain"])).toContain(worktreeTwo.path);
        expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");

        NodeFS.writeFileSync(NodePath.join(worktreeOne.path, "worker-one.txt"), "one\n");
        NodeFS.writeFileSync(NodePath.join(worktreeTwo.path, "worker-two.txt"), "two\n");
        expect(NodeFS.existsSync(NodePath.join(worktreeTwo.path, "worker-one.txt"))).toBe(false);
        expect(NodeFS.existsSync(NodePath.join(worktreeOne.path, "worker-two.txt"))).toBe(false);
        expect(NodeFS.existsSync(NodePath.join(repoDir, "worker-one.txt"))).toBe(false);
        expect(NodeFS.existsSync(NodePath.join(repoDir, "worker-two.txt"))).toBe(false);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch binds worker control and session before sending the local worker prompt",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-prebind";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "prebind-item", title: "Prebind worker", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const database = yield* BotDatabase.BotDatabase;
        const control = yield* ThreadControlStore.ThreadControlStore;
        const controlAtSend: string[] = [];
        const sessionBindingsAtSend: number[] = [];
        runtime.beforeSendToThread = (input) =>
          Effect.gen(function* () {
            const state = yield* control.getState(environmentId, input.threadId).pipe(
              Effect.map((value) => value.state),
              Effect.orElseSucceed(() => "error"),
            );
            controlAtSend.push(state);
            const count = yield* database
              .transaction(
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (sql) =>
                    sql<{ readonly count: number }>`
                    SELECT COUNT(*) AS count
                    FROM bot_session_bindings
                    WHERE bot_id = ${botId}
                      AND environment_id = ${String(environmentId)}
                      AND thread_id = ${String(input.threadId)}
                  `,
                ),
              )
              .pipe(
                Effect.map((rows) => Number(rows[0]?.count ?? 0)),
                Effect.orElseSucceed(() => -1),
              );
            sessionBindingsAtSend.push(count);
          });

        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "prebind-dispatch",
            itemId,
            chatId,
            payload: { prompt: "Run after binding" },
          },
          boundScope,
        );
        expect(dispatched.isError).toBe(false);
        expect(controlAtSend).toEqual(["bot_managed"]);
        expect(sessionBindingsAtSend[0]).toBeGreaterThan(0);
        const content = dispatched.structuredContent as Record<string, unknown>;
        expect(String(content["remoteCommandKey"] ?? "")).toMatch(/^bot-worker-send:[0-9a-f]{64}$/);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch names native launch and send commands from the persisted dispatch, not the session",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botA = "bot-scoped-worker-a";
        const botB = "bot-scoped-worker-b";
        const threadA = boundThreadId;
        const sessionA = boundProviderSessionId;
        const threadB = ThreadId.make("thread-bot-scoped-b");
        const sessionB = "session-bot-scoped-b";
        const scopeB = threadScope(threadB, sessionB);
        yield* seedBot(botA);
        yield* seedBot(botB);
        yield* bindSession({ botId: botA, threadId: threadA, providerSessionId: sessionA });
        yield* bindSession({ botId: botB, threadId: threadB, providerSessionId: sessionB });
        const openedA = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        const openedB = yield* callTool("bot_chat_open", { kind: "home" }, scopeB);
        expect(openedA.isError).toBe(false);
        expect(openedB.isError).toBe(false);
        const chatA = (openedA.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const chatB = (openedB.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const itemA = yield* callTool(
          "bot_item_create",
          { clientRequestId: "scoped-item-a", title: "Scoped A", chatId: chatA },
          boundScope,
        );
        const itemB = yield* callTool(
          "bot_item_create",
          { clientRequestId: "scoped-item-b", title: "Scoped B", chatId: chatB },
          scopeB,
        );
        expect(itemA.isError).toBe(false);
        expect(itemB.isError).toBe(false);
        const itemIdA = (itemA.structuredContent as { item: { itemId: string } }).item.itemId;
        const itemIdB = (itemB.structuredContent as { item: { itemId: string } }).item.itemId;
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const sharedArgs = {
          clientRequestId: "shared-w1",
          payload: { prompt: "Run the shared request id" },
        };
        const dispatchedA = yield* callTool(
          "bot_worker_dispatch",
          { ...sharedArgs, itemId: itemIdA, chatId: chatA },
          boundScope,
        );
        const dispatchedB = yield* callTool(
          "bot_worker_dispatch",
          { ...sharedArgs, itemId: itemIdB, chatId: chatB },
          scopeB,
        );
        expect(dispatchedA.isError).toBe(false);
        expect(dispatchedB.isError).toBe(false);
        const contentA = dispatchedA.structuredContent as Record<string, unknown>;
        const contentB = dispatchedB.structuredContent as Record<string, unknown>;
        const workerThreadA = String(contentA["workerThreadId"] ?? "");
        const workerThreadB = String(contentB["workerThreadId"] ?? "");
        expect(workerThreadA.length).toBeGreaterThan(0);
        expect(workerThreadB.length).toBeGreaterThan(0);
        expect(workerThreadA).not.toBe(workerThreadB);
        expect(String(contentA["remoteCommandKey"] ?? "")).not.toBe(
          String(contentB["remoteCommandKey"] ?? ""),
        );
        expect(runtime.threadLaunches).toHaveLength(2);
        expect(runtime.threadMessages).toHaveLength(2);
        const launchCommandIds = runtime.threadLaunches.map((launch) => String(launch.commandId));
        const sendCommandIds = runtime.threadMessages.map((message) => String(message.commandId));
        expect(new Set(launchCommandIds).size).toBe(2);
        expect(new Set(sendCommandIds).size).toBe(2);
        for (const commandId of launchCommandIds) {
          expect(commandId).toMatch(/^bot-worker-launch:[0-9a-f]{64}$/);
        }
        for (const commandId of sendCommandIds) {
          expect(commandId).toMatch(/^bot-worker-send:[0-9a-f]{64}$/);
        }

        // A rebuilt provider session on the same thread re-sends one of them: the persisted
        // dispatch owns the native command ids, so the replay names the same launch and send.
        const rebuiltSession = "session-bot-scoped-rebuilt";
        yield* bindSession({ botId: botA, threadId: threadA, providerSessionId: rebuiltSession });
        const rebuilt = yield* callTool(
          "bot_worker_dispatch",
          { ...sharedArgs, itemId: itemIdA, chatId: chatA },
          threadScope(threadA, rebuiltSession),
        );
        expect(rebuilt.isError).toBe(false);
        expect(rebuilt.structuredContent).toMatchObject({
          workerThreadId: workerThreadA,
          replayed: true,
        });
        expect(runtime.threadLaunches).toHaveLength(2);
        expect(runtime.threadMessages).toHaveLength(2);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch caps a local worker launch to the caller's narrowed runtime mode",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-narrow-mode";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "narrow-mode-item", title: "Narrow mode worker", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        runtime.callerRuntimeMode = "auto-accept-edits";
        runtime.callerInteractionMode = "plan";

        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "narrow-mode-dispatch",
            itemId,
            chatId,
            payload: { prompt: "Never escalate above the caller mode" },
          },
          boundScope,
        );
        expect(dispatched.isError).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadLaunches[0]).toMatchObject({
          runtimeMode: "auto-accept-edits",
          interactionMode: "plan",
        });
        expect(runtime.threadLaunches[0]?.runtimeMode).not.toBe("full-access");
        expect(runtime.threadMessages).toHaveLength(1);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch records an orphan local worker thread cleanly for retry when prompt send fails",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-send-failure";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "send-failure-item", title: "Send failure", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        runtime.beforeSendToThread = (input) =>
          Effect.die(
            new ThreadManagementService.ThreadManagementDurableRunProjectionError({
              threadId: input.threadId,
              messageId: MessageId.make(String(input.commandId)),
            }),
          );

        const failed = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "send-failure-dispatch",
            itemId,
            chatId,
            payload: { prompt: "Retry after a failed send" },
          },
          boundScope,
        );
        expect(failed.isError).toBe(true);
        expect(declaredFailure(failed)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });
        expect(runtime.threadLaunches).toHaveLength(1);
        const db = yield* BotDatabase.BotDatabase;
        const workerRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly worker_thread_id: string;
                readonly dispatch_status: string;
              }>`SELECT worker_thread_id, dispatch_status FROM bot_workers WHERE bot_id = ${botId}`,
          ),
        );
        expect(workerRows).toHaveLength(1);
        expect(workerRows[0]?.worker_thread_id.length).toBeGreaterThan(0);
        expect(workerRows[0]?.dispatch_status).toBe("unknown_outcome");

        // A retry resumes the recorded thread instead of leaking a second launch.
        runtime.beforeSendToThread = undefined;
        const retried = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "send-failure-dispatch",
            itemId,
            chatId,
            payload: { prompt: "Retry after a failed send" },
          },
          boundScope,
        );
        expect(retried.isError).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadMessages[0]?.threadId).toBe(
          ThreadId.make(workerRows[0]!.worker_thread_id),
        );
        expect(retried.structuredContent).toMatchObject({
          workerThreadId: workerRows[0]!.worker_thread_id,
          dispatchStatus: "launched",
        });
      }),
    ),
);

it.effect(
  "bot_worker_dispatch forwards caller-thread image and workspace file attachments to a local worker",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-attachments";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "local-attachments");
        const callerSegment = toSafeThreadAttachmentSegment(String(boundThreadId));
        expect(callerSegment).toBeTruthy();
        const imagePath = NodePath.join(
          config.attachmentsDir,
          `${callerSegment}-${NodeCrypto.randomUUID()}.png`,
        );
        writeTinyPng(imagePath);
        const workspaceDir = NodePath.join(stateDir, "workspace-attachments");
        NodeFS.mkdirSync(workspaceDir, { recursive: true });
        const workspaceFile = NodePath.join(workspaceDir, "notes.txt");
        const workspaceBytes = Buffer.from("hello worker\n", "utf8");
        NodeFS.writeFileSync(workspaceFile, workspaceBytes);
        yield* setBotProjectBindings(botId, [
          { projectId: "project:attachments-workspace", workspaceRoot: workspaceDir },
        ]);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "local-attachments-dispatch",
            itemId,
            chatId,
            workspaceRoot: workspaceDir,
            attachments: [{ path: imagePath }, { path: workspaceFile, mediaType: "text/plain" }],
            payload: { prompt: "Review the attached image and file" },
          },
          boundScope,
        );
        expect(dispatched.isError, JSON.stringify(declaredFailure(dispatched))).toBe(false);
        const content = dispatched.structuredContent as {
          readonly workerThreadId: string;
          readonly bindingId: string;
        };
        const workerThreadId = ThreadId.make(content.workerThreadId);
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadMessages).toHaveLength(1);
        const sent = runtime.threadMessages[0];
        expect(sent?.botControl).toEqual({
          botId,
          bindingId: content.bindingId,
          expectedControlVersion: 1,
        });
        expect(sent?.attachments).toHaveLength(2);
        const [imageAttachment, fileAttachment] = sent?.attachments ?? [];
        const expectedImageId = `${createDeterministicAttachmentId(
          String(workerThreadId),
          `local-attachments-dispatch:0:${sha256Hex(TINY_PNG_BYTES)}`,
        )}-png`;
        expect(imageAttachment).toMatchObject({
          type: "image",
          id: expectedImageId,
          name: NodePath.basename(imagePath),
          mimeType: "image/png",
          sizeBytes: TINY_PNG_BYTES.byteLength,
        });
        const expectedFileId = `${createDeterministicAttachmentId(
          String(workerThreadId),
          `local-attachments-dispatch:1:${sha256Hex(workspaceBytes)}`,
        )}-txt`;
        expect(fileAttachment).toMatchObject({
          type: "file",
          id: expectedFileId,
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: workspaceBytes.byteLength,
        });
        const storedImagePath = resolveAttachmentPath({
          attachmentsDir: config.attachmentsDir,
          attachment: imageAttachment!,
        });
        expect(storedImagePath).toBeTruthy();
        expect(NodeFS.readFileSync(storedImagePath!).equals(TINY_PNG_BYTES)).toBe(true);
        const storedFilePath = resolveAttachmentPath({
          attachmentsDir: config.attachmentsDir,
          attachment: fileAttachment!,
        });
        expect(storedFilePath).toBeTruthy();
        expect(NodeFS.readFileSync(storedFilePath!, "utf8")).toBe("hello worker\n");
      }),
    ),
);

it.effect(
  "bot_worker_dispatch allows an attachment owned by another chat thread of the target bot",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-chat-attachment";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "chat-attachment");
        const ownedThreadId = "thread-owned-chat-attachment";
        yield* seedChatRow({
          botId,
          chatId: "chat-owned-attachment",
          kind: "side",
          metadataJson: JSON.stringify({ threadId: ownedThreadId }),
        });
        const ownedSegment = toSafeThreadAttachmentSegment(ownedThreadId);
        expect(ownedSegment).toBeTruthy();
        const attachmentPath = NodePath.join(
          config.attachmentsDir,
          `${ownedSegment}-${NodeCrypto.randomUUID()}.png`,
        );
        writeTinyPng(attachmentPath);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "chat-owned-attachment-dispatch",
            itemId,
            chatId,
            attachments: [{ path: attachmentPath }],
            payload: { prompt: "Use the chat attachment" },
          },
          boundScope,
        );
        expect(dispatched.isError, JSON.stringify(declaredFailure(dispatched))).toBe(false);
        expect(runtime.threadMessages[0]?.attachments).toHaveLength(1);
        expect(runtime.threadMessages[0]?.attachments[0]).toMatchObject({
          type: "image",
          name: NodePath.basename(attachmentPath),
          mimeType: "image/png",
        });
      }),
    ),
);

it.effect(
  "bot_worker_dispatch forwards attachments on a follow-up to an existing local worker thread",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-attachment-followup";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "attachment-followup");
        const callerSegment = toSafeThreadAttachmentSegment(String(boundThreadId));
        expect(callerSegment).toBeTruthy();
        const imagePath = NodePath.join(
          config.attachmentsDir,
          `${callerSegment}-${NodeCrypto.randomUUID()}.png`,
        );
        writeTinyPng(imagePath);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const first = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "local-followup-launch",
            itemId,
            chatId,
            payload: { prompt: "Launch the local worker" },
          },
          boundScope,
        );
        expect(first.isError, JSON.stringify(declaredFailure(first))).toBe(false);
        const workerThreadId = String(
          (first.structuredContent as { readonly workerThreadId: string }).workerThreadId,
        );
        const followUp = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "local-followup-attachment",
            itemId,
            chatId,
            workerThreadId,
            attachments: [{ path: imagePath }],
            payload: { prompt: "Follow up with the image" },
          },
          boundScope,
        );
        expect(followUp.isError, JSON.stringify(declaredFailure(followUp))).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadMessages).toHaveLength(2);
        expect(runtime.threadMessages[1]?.threadId).toBe(ThreadId.make(workerThreadId));
        expect(runtime.threadMessages[1]?.attachments).toHaveLength(1);
        expect(runtime.threadMessages[1]?.attachments[0]).toMatchObject({
          type: "image",
          name: NodePath.basename(imagePath),
          mimeType: "image/png",
        });
      }),
    ),
);

it.effect(
  "bot_worker_dispatch writes the same deterministic attachment when retried after a lost prompt reply",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-attachment-retry";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "attachment-retry");
        const workspaceDir = NodePath.join(stateDir, "workspace-retry");
        NodeFS.mkdirSync(workspaceDir, { recursive: true });
        const workspaceFile = NodePath.join(workspaceDir, "retry.txt");
        const workspaceBytes = Buffer.from("retry bytes\n", "utf8");
        NodeFS.writeFileSync(workspaceFile, workspaceBytes);
        yield* setBotProjectBindings(botId, [
          { projectId: "project:attachment-retry", workspaceRoot: workspaceDir },
        ]);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        runtime.beforeSendToThread = () => Effect.die(new Error("simulated lost prompt reply"));
        const args = {
          clientRequestId: "local-attachment-retry-dispatch",
          itemId,
          chatId,
          workspaceRoot: workspaceDir,
          attachments: [{ path: workspaceFile }],
          payload: { prompt: "Retry with the attachment" },
        };

        const failed = yield* callTool("bot_worker_dispatch", args, boundScope);
        expect(failed.isError).toBe(true);
        expect(declaredFailure(failed)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadMessages).toHaveLength(0);
        const db = yield* BotDatabase.BotDatabase;
        const workerRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly worker_thread_id: string }>`
                SELECT worker_thread_id
                FROM bot_workers
                WHERE bot_id = ${botId} AND dispatch_id = ${"local-attachment-retry-dispatch"}
              `,
          ),
        );
        const workerThreadId = ThreadId.make(workerRows[0]!.worker_thread_id);
        const expectedId = `${createDeterministicAttachmentId(
          String(workerThreadId),
          `local-attachment-retry-dispatch:0:${sha256Hex(workspaceBytes)}`,
        )}-txt`;
        const expectedPath = NodePath.join(config.attachmentsDir, `${expectedId}.txt`);
        expect(NodeFS.existsSync(expectedPath)).toBe(true);
        expect(NodeFS.readFileSync(expectedPath, "utf8")).toBe("retry bytes\n");

        runtime.beforeSendToThread = undefined;
        const retried = yield* callTool("bot_worker_dispatch", args, boundScope);
        expect(retried.isError, JSON.stringify(declaredFailure(retried))).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadMessages[0]?.attachments[0]).toMatchObject({
          type: "file",
          id: expectedId,
          name: "retry.txt",
          mimeType: "application/octet-stream",
          sizeBytes: Buffer.byteLength("retry bytes\n"),
        });
        const storedPath = resolveAttachmentPath({
          attachmentsDir: config.attachmentsDir,
          attachment: runtime.threadMessages[0]!.attachments[0]!,
        });
        expect(storedPath).toBe(expectedPath);
        expect(NodeFS.readFileSync(storedPath!, "utf8")).toBe("retry bytes\n");
      }),
    ),
);

it.effect(
  "bot_worker_dispatch rejects missing, directory, escaping, out-of-bounds and other-thread local attachments",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-attachment-fence";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "attachment-fence");
        const workspaceDir = NodePath.join(stateDir, "workspace-fence");
        NodeFS.mkdirSync(workspaceDir, { recursive: true });
        const missingPath = NodePath.join(workspaceDir, "missing.txt");
        const directoryPath = NodePath.join(workspaceDir, "nested");
        NodeFS.mkdirSync(directoryPath, { recursive: true });
        const evilSiblingDir = `${workspaceDir}-evil`;
        NodeFS.mkdirSync(evilSiblingDir, { recursive: true });
        const outsidePath = NodePath.join(evilSiblingDir, "host.txt");
        NodeFS.writeFileSync(outsidePath, "outside\n", "utf8");
        const symlinkPath = NodePath.join(workspaceDir, "escape.txt");
        NodeFS.symlinkSync(outsidePath, symlinkPath);
        const otherThreadSegment = toSafeThreadAttachmentSegment("thread-other-owner");
        expect(otherThreadSegment).toBeTruthy();
        const otherThreadPath = NodePath.join(
          config.attachmentsDir,
          `${otherThreadSegment}-${NodeCrypto.randomUUID()}.png`,
        );
        writeTinyPng(otherThreadPath);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const cases: ReadonlyArray<readonly [string, string]> = [
          ["missing", missingPath],
          ["directory", directoryPath],
          ["symlink-escape", symlinkPath],
          ["out-of-bounds", outsidePath],
          ["other-thread", otherThreadPath],
        ];
        for (const [name, path] of cases) {
          const rejected = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: `local-attachment-fence-${name}`,
              itemId,
              chatId,
              workspaceRoot: workspaceDir,
              attachments: [{ path }],
              payload: { prompt: `Reject ${name}` },
            },
            boundScope,
          );
          expect(rejected.isError, name).toBe(true);
          const failure = declaredFailure(rejected);
          expect(failure, name).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
          expect(String(failure?.["message"]), name).toContain("Attachment");
        }
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);
      }),
    ),
);

it.effect("bot_worker_dispatch rejects oversized local image and file attachments", () =>
  withAttachmentRuntimeDir((stateDir, runtime) =>
    Effect.gen(function* () {
      const botId = "bot-local-attachment-limits";
      const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "attachment-limits");
      const workspaceDir = NodePath.join(stateDir, "workspace-limits");
      NodeFS.mkdirSync(workspaceDir, { recursive: true });
      const largeImagePath = NodePath.join(workspaceDir, "large.png");
      NodeFS.writeFileSync(largeImagePath, TINY_PNG_BYTES);
      NodeFS.truncateSync(largeImagePath, 10 * 1024 * 1024 + 1);
      const largeFilePath = NodePath.join(workspaceDir, "large.bin");
      NodeFS.writeFileSync(largeFilePath, Buffer.alloc(0));
      NodeFS.truncateSync(largeFilePath, 50 * 1024 * 1024 + 1);
      yield* setBotProjectBindings(botId, [
        { projectId: "project:attachment-limits", workspaceRoot: workspaceDir },
      ]);
      runtime.threadLaunches.splice(0);
      runtime.threadMessages.splice(0);

      for (const [name, path] of [
        ["image", largeImagePath],
        ["file", largeFilePath],
      ] as const) {
        const rejected = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: `local-attachment-limit-${name}`,
            itemId,
            chatId,
            workspaceRoot: workspaceDir,
            attachments: [{ path }],
            payload: { prompt: `Reject oversized ${name}` },
          },
          boundScope,
        );
        expect(rejected.isError, name).toBe(true);
        expect(declaredFailure(rejected), name).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(String(declaredFailure(rejected)?.["message"]), name).toContain("too large");
      }
      expect(runtime.threadLaunches).toHaveLength(0);
      expect(runtime.threadMessages).toHaveLength(0);
    }),
  ),
);

it.effect(
  "bot_worker_dispatch blocks a taken-over worker follow-up with attachments without sending it",
  () =>
    withAttachmentRuntimeDir((_stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-taken-over-attachment";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "taken-over-attachment");
        const callerSegment = toSafeThreadAttachmentSegment(String(boundThreadId));
        expect(callerSegment).toBeTruthy();
        const imagePath = NodePath.join(
          config.attachmentsDir,
          `${callerSegment}-${NodeCrypto.randomUUID()}.png`,
        );
        writeTinyPng(imagePath);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const launched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "taken-over-launch",
            itemId,
            chatId,
            payload: { prompt: "Launch the worker" },
          },
          boundScope,
        );
        expect(launched.isError, JSON.stringify(declaredFailure(launched))).toBe(false);
        const workerThreadId = String(
          (launched.structuredContent as { readonly workerThreadId: string }).workerThreadId,
        );
        const handoff = yield* BotHandoffService.BotHandoffService;
        yield* handoff.takeOverWorker({
          workerEnvironmentId: environmentId,
          workerThreadId: ThreadId.make(workerThreadId),
        });
        const followUp = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "taken-over-followup",
            itemId,
            chatId,
            workerThreadId,
            attachments: [{ path: imagePath }],
            payload: { prompt: "Follow up after takeover" },
          },
          boundScope,
        );
        expect(followUp.isError).toBe(true);
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadLaunches).toHaveLength(1);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch records blocked and sends nothing when sendToThread rejects stale bot control",
  () =>
    withAttachmentRuntimeDir((_stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-stale-control";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "stale-control");
        const callerSegment = toSafeThreadAttachmentSegment(String(boundThreadId));
        expect(callerSegment).toBeTruthy();
        const imagePath = NodePath.join(
          config.attachmentsDir,
          `${callerSegment}-${NodeCrypto.randomUUID()}.png`,
        );
        writeTinyPng(imagePath);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const launched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "stale-control-launch",
            itemId,
            chatId,
            payload: { prompt: "Launch the worker" },
          },
          boundScope,
        );
        expect(launched.isError, JSON.stringify(declaredFailure(launched))).toBe(false);
        const workerThreadId = String(
          (launched.structuredContent as { readonly workerThreadId: string }).workerThreadId,
        );
        const control = yield* ThreadControlStore.ThreadControlStore;
        runtime.beforeSendToThread = () =>
          control
            .takeOverByUser(environmentId, ThreadId.make(workerThreadId))
            .pipe(Effect.orDie, Effect.asVoid);
        const followUp = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "stale-control-followup",
            itemId,
            chatId,
            workerThreadId,
            attachments: [{ path: imagePath }],
            payload: { prompt: "Follow up with stale control" },
          },
          boundScope,
        );
        runtime.beforeSendToThread = undefined;
        expect(followUp.isError).toBe(true);
        expect(declaredFailure(followUp)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(runtime.threadMessages).toHaveLength(1);
        const db = yield* BotDatabase.BotDatabase;
        const workerRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly dispatch_status: string }>`
                SELECT dispatch_status
                FROM bot_workers
                WHERE bot_id = ${botId} AND dispatch_id = ${"stale-control-followup"}
              `,
          ),
        );
        expect(workerRows[0]?.dispatch_status).toBe("blocked");
        const outboxRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly action_id: string }>`
                SELECT action_id
                FROM bot_outbox_actions
                WHERE operation_id = ${"stale-control-followup"}
              `,
          ),
        );
        expect(outboxRows).toHaveLength(0);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch blocks with invalid_request through the real Orchestrator control hook after a takeover",
  () =>
    withAttachmentRuntimeDir(
      (stateDir, runtime) =>
        Effect.gen(function* () {
          const botId = "bot-real-orchestrator-takeover";
          const { chatId, itemId } = yield* seedWorkerDispatchContext(
            botId,
            "real-orchestrator-takeover",
          );
          const workspaceDir = NodePath.join(stateDir, "workspace-real-orchestrator");
          NodeFS.mkdirSync(workspaceDir, { recursive: true });
          const workspaceFile = NodePath.join(workspaceDir, "followup.txt");
          NodeFS.writeFileSync(workspaceFile, "follow-up bytes\n", "utf8");
          yield* setBotProjectBindings(botId, [
            { projectId: "project:mcp-test", workspaceRoot: workspaceDir },
          ]);
          const workerThreadId = ThreadId.make("thread-real-orchestrator-takeover");
          yield* createOrchestratorWorkerThread("real-orchestrator-takeover", workerThreadId);
          const control = yield* ThreadControlStore.ThreadControlStore;
          runtime.beforeSendToThread = (input) =>
            control.takeOverByUser(environmentId, input.threadId).pipe(Effect.orDie, Effect.asVoid);
          runtime.threadLaunches.splice(0);
          runtime.threadMessages.splice(0);
          const args = {
            clientRequestId: "real-orchestrator-takeover",
            itemId,
            chatId,
            workerThreadId,
            attachments: [{ path: workspaceFile }],
            payload: { prompt: "Follow up after a real takeover" },
          };
          const rejected = yield* callTool("bot_worker_dispatch", args, boundScope);
          runtime.beforeSendToThread = undefined;
          expect(rejected.isError).toBe(true);
          expect(declaredFailure(rejected)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
          expect(String(declaredFailure(rejected)?.["message"])).toContain("user_taken_over");
          const db = yield* BotDatabase.BotDatabase;
          const selectWorker = () =>
            db.transaction(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql<{
                    readonly dispatch_status: string;
                    readonly outbox_action_id: string;
                  }>`
                    SELECT dispatch_status, outbox_action_id
                    FROM bot_workers
                    WHERE bot_id = ${botId} AND dispatch_id = ${"real-orchestrator-takeover"}
                  `,
              ),
            );
          const afterRejected = yield* selectWorker();
          expect(afterRejected).toHaveLength(1);
          expect(afterRejected[0]?.dispatch_status).toBe("blocked");
          expect(afterRejected[0]?.outbox_action_id.length).toBeGreaterThan(0);
          // Non-retryable: the same clientRequestId replays the blocked record rather than
          // re-dispatching through the Orchestrator.
          const replay = yield* callTool("bot_worker_dispatch", args, boundScope);
          expect(replay.isError, JSON.stringify(declaredFailure(replay))).toBe(false);
          expect(replay.structuredContent).toMatchObject({
            replayed: true,
            dispatchStatus: "blocked",
          });
          expect(runtime.threadLaunches).toHaveLength(0);
        }),
      { orchestratorControlHook: "real" },
    ),
);

it.effect(
  "bot_worker_dispatch records unknown_outcome orchestration_error when the real Orchestrator control store is unavailable",
  () =>
    withAttachmentRuntimeDir(
      (stateDir, runtime) =>
        Effect.gen(function* () {
          const botId = "bot-real-orchestrator-unavailable";
          const { chatId, itemId } = yield* seedWorkerDispatchContext(
            botId,
            "real-orchestrator-unavailable",
          );
          const workspaceDir = NodePath.join(stateDir, "workspace-real-orchestrator-unavailable");
          NodeFS.mkdirSync(workspaceDir, { recursive: true });
          const workspaceFile = NodePath.join(workspaceDir, "followup.txt");
          NodeFS.writeFileSync(workspaceFile, "follow-up bytes\n", "utf8");
          yield* setBotProjectBindings(botId, [
            { projectId: "project:mcp-test", workspaceRoot: workspaceDir },
          ]);
          const workerThreadId = ThreadId.make("thread-real-orchestrator-unavailable");
          yield* createOrchestratorWorkerThread("real-orchestrator-unavailable", workerThreadId);
          runtime.threadLaunches.splice(0);
          runtime.threadMessages.splice(0);
          const args = {
            clientRequestId: "real-orchestrator-unavailable",
            itemId,
            chatId,
            workerThreadId,
            attachments: [{ path: workspaceFile }],
            payload: { prompt: "Follow up while the control store is unavailable" },
          };
          const failed = yield* callTool("bot_worker_dispatch", args, boundScope);
          expect(failed.isError).toBe(true);
          expect(declaredFailure(failed)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "orchestration_error",
          });
          expect(String(declaredFailure(failed)?.["message"])).toContain(
            "Bot control is unavailable",
          );
          const db = yield* BotDatabase.BotDatabase;
          const workerRows = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly dispatch_status: string; readonly outbox_action_id: string }>`
                  SELECT dispatch_status, outbox_action_id
                  FROM bot_workers
                  WHERE bot_id = ${botId} AND dispatch_id = ${"real-orchestrator-unavailable"}
                `,
            ),
          );
          expect(workerRows).toHaveLength(1);
          expect(workerRows[0]?.dispatch_status).toBe("unknown_outcome");
          expect(workerRows[0]?.outbox_action_id.length).toBeGreaterThan(0);
          const outboxRows = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly action_id: string }>`
                  SELECT action_id
                  FROM bot_outbox_actions
                  WHERE action_id = ${workerRows[0]?.outbox_action_id ?? ""}
                `,
            ),
          );
          expect(outboxRows).toHaveLength(0);
          // Retryable: the same clientRequestId re-attempts the adapter and fails the same way.
          const retried = yield* callTool("bot_worker_dispatch", args, boundScope);
          expect(retried.isError).toBe(true);
          expect(declaredFailure(retried)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "orchestration_error",
          });
          const afterRetry = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly dispatch_status: string }>`
                  SELECT dispatch_status
                  FROM bot_workers
                  WHERE bot_id = ${botId} AND dispatch_id = ${"real-orchestrator-unavailable"}
                `,
            ),
          );
          expect(afterRetry).toHaveLength(1);
          expect(afterRetry[0]?.dispatch_status).toBe("unknown_outcome");
          expect(runtime.threadLaunches).toHaveLength(0);
        }),
      { orchestratorControlHook: "unavailable" },
    ),
);

it.effect(
  "bot_worker_dispatch replays a blocked adapter failure with the assigned non-empty outboxActionId",
  () => {
    const launchControl = { failNext: false };
    return withRuntimeDir(
      (_stateDir, runtime) =>
        Effect.gen(function* () {
          const botId = "bot-blocked-adapter-replay";
          const { chatId, itemId } = yield* seedWorkerDispatchContext(
            botId,
            "blocked-adapter-replay",
          );
          runtime.threadLaunches.splice(0);
          runtime.threadMessages.splice(0);
          launchControl.failNext = true;
          const args = {
            clientRequestId: "blocked-adapter-replay",
            itemId,
            chatId,
            payload: { prompt: "Fail the launch adapter once" },
          };
          const blocked = yield* callTool("bot_worker_dispatch", args, boundScope);
          expect(blocked.isError).toBe(true);
          expect(declaredFailure(blocked)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
          const db = yield* BotDatabase.BotDatabase;
          const firstRows = yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly dispatch_status: string; readonly outbox_action_id: string }>`
                  SELECT dispatch_status, outbox_action_id
                  FROM bot_workers
                  WHERE bot_id = ${botId} AND dispatch_id = ${"blocked-adapter-replay"}
                `,
            ),
          );
          expect(firstRows).toHaveLength(1);
          expect(firstRows[0]?.dispatch_status).toBe("blocked");
          expect(firstRows[0]?.outbox_action_id.length).toBeGreaterThan(0);
          const replay = yield* callTool("bot_worker_dispatch", args, boundScope);
          expect(replay.isError, JSON.stringify(declaredFailure(replay))).toBe(false);
          const content = yield* decodeBotWorkerDispatchResult(replay.structuredContent).pipe(
            Effect.orDie,
          );
          expect(content.replayed).toBe(true);
          expect(content.dispatchStatus).toBe("blocked");
          expect(content.outboxActionId).toBe(firstRows[0]?.outbox_action_id);
          expect(content.outboxActionId.length).toBeGreaterThan(0);
          // The replay never re-ran the failed launch adapter.
          expect(runtime.threadLaunches).toHaveLength(1);
          expect(runtime.threadMessages).toHaveLength(0);
          // A legacy row with no stored outbox id still projects a deterministic non-empty id.
          yield* db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
                  UPDATE bot_workers
                  SET outbox_action_id = ''
                  WHERE bot_id = ${botId} AND dispatch_id = ${"blocked-adapter-replay"}
                `,
            ),
          );
          const legacyReplay = yield* callTool("bot_worker_dispatch", args, boundScope);
          expect(legacyReplay.isError, JSON.stringify(declaredFailure(legacyReplay))).toBe(false);
          const legacyContent = yield* decodeBotWorkerDispatchResult(
            legacyReplay.structuredContent,
          ).pipe(Effect.orDie);
          expect(legacyContent.replayed).toBe(true);
          expect(legacyContent.dispatchStatus).toBe("blocked");
          expect(legacyContent.outboxActionId).toBe(`worker-action:${legacyContent.workerId}`);
        }),
      { launchControl },
    );
  },
);

it.effect(
  "retries a known-thread attachment follow-up after unknown_outcome, completes its outbox record and replays it",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-known-adapter-retry";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "known-adapter-retry");
        const workspaceDir = NodePath.join(stateDir, "workspace-known-adapter-retry");
        NodeFS.mkdirSync(workspaceDir, { recursive: true });
        const workspaceFile = NodePath.join(workspaceDir, "followup.txt");
        NodeFS.writeFileSync(workspaceFile, "follow-up bytes\n", "utf8");
        yield* setBotProjectBindings(botId, [
          { projectId: "project:known-adapter-retry", workspaceRoot: workspaceDir },
        ]);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const launched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "known-adapter-retry-launch",
            itemId,
            chatId,
            payload: { prompt: "Launch the worker" },
          },
          boundScope,
        );
        expect(launched.isError, JSON.stringify(declaredFailure(launched))).toBe(false);
        const workerThreadId = String(
          (launched.structuredContent as { readonly workerThreadId: string }).workerThreadId,
        );
        runtime.beforeSendToThread = () => Effect.die(new Error("simulated lost prompt reply"));
        const args = {
          clientRequestId: "known-adapter-retry",
          itemId,
          chatId,
          workerThreadId,
          attachments: [{ path: workspaceFile }],
          payload: { prompt: "Follow up with the attachment" },
        };
        const failed = yield* callTool("bot_worker_dispatch", args, boundScope);
        expect(failed.isError).toBe(true);
        expect(declaredFailure(failed)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });
        expect(runtime.threadMessages).toHaveLength(1);
        const db = yield* BotDatabase.BotDatabase;
        const failedRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly dispatch_status: string }>`
                SELECT dispatch_status
                FROM bot_workers
                WHERE bot_id = ${botId} AND dispatch_id = ${"known-adapter-retry"}
              `,
          ),
        );
        expect(failedRows[0]?.dispatch_status).toBe("unknown_outcome");
        const failedOutbox = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly action_id: string }>`
                SELECT action_id
                FROM bot_outbox_actions
                WHERE operation_id = ${"known-adapter-retry"}
              `,
          ),
        );
        expect(failedOutbox).toHaveLength(0);

        runtime.beforeSendToThread = undefined;
        const retried = yield* callTool("bot_worker_dispatch", args, boundScope);
        expect(retried.isError, JSON.stringify(declaredFailure(retried))).toBe(false);
        const content = retried.structuredContent as {
          readonly workerId: string;
          readonly outboxActionId: string;
          readonly dispatchStatus: string;
          readonly replayed: boolean;
        };
        expect(content.replayed).toBe(false);
        expect(content.dispatchStatus).toBe("launched");
        expect(runtime.threadMessages).toHaveLength(2);
        expect(runtime.threadMessages[1]?.attachments).toHaveLength(1);
        const outboxRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly status: string;
                readonly command_id: string | null;
                readonly target_thread_id: string | null;
              }>`
                SELECT status, command_id, target_thread_id
                FROM bot_outbox_actions
                WHERE action_id = ${content.outboxActionId}
              `,
          ),
        );
        expect(outboxRows).toHaveLength(1);
        expect(outboxRows[0]).toMatchObject({
          status: "completed",
          target_thread_id: workerThreadId,
        });
        expect(outboxRows[0]?.command_id).toBe(runtime.threadMessages[1]?.commandId);

        const third = yield* callTool("bot_worker_dispatch", args, boundScope);
        expect(third.isError, JSON.stringify(declaredFailure(third))).toBe(false);
        const thirdContent = third.structuredContent as typeof content;
        expect(thirdContent.replayed).toBe(true);
        expect(thirdContent.workerId).toBe(content.workerId);
        expect(thirdContent.outboxActionId).toBe(content.outboxActionId);
        expect(runtime.threadMessages).toHaveLength(2);
      }),
    ),
);

it.effect("keeps attachment-free local follow-ups pending in BotActionOutbox until drained", () =>
  withRuntimeDir((_stateDir, runtime) =>
    Effect.gen(function* () {
      const botId = "bot-local-followup-outbox";
      const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "followup-outbox");
      runtime.threadLaunches.splice(0);
      runtime.threadMessages.splice(0);
      const launched = yield* callTool(
        "bot_worker_dispatch",
        {
          clientRequestId: "followup-outbox-launch",
          itemId,
          chatId,
          payload: { prompt: "Launch the worker" },
        },
        boundScope,
      );
      expect(launched.isError, JSON.stringify(declaredFailure(launched))).toBe(false);
      const workerThreadId = String(
        (launched.structuredContent as { readonly workerThreadId: string }).workerThreadId,
      );
      runtime.threadMessages.splice(0);
      const followUp = yield* callTool(
        "bot_worker_dispatch",
        {
          clientRequestId: "followup-outbox",
          itemId,
          chatId,
          workerThreadId,
          payload: { prompt: "Stay on the outbox until drained" },
        },
        boundScope,
      );
      expect(followUp.isError, JSON.stringify(declaredFailure(followUp))).toBe(false);
      const content = followUp.structuredContent as {
        readonly outboxActionId: string;
        readonly dispatchStatus: string;
      };
      expect(content.dispatchStatus).toBe("planned");
      expect(runtime.threadMessages).toHaveLength(0);
      const db = yield* BotDatabase.BotDatabase;
      const pendingRows = yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly status: string }>`
                SELECT status
                FROM bot_outbox_actions
                WHERE action_id = ${content.outboxActionId}
              `,
        ),
      );
      expect(pendingRows[0]?.status).toBe("pending");

      yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
      expect(runtime.threadMessages).toHaveLength(1);
      expect(runtime.threadMessages[0]?.threadId).toBe(ThreadId.make(workerThreadId));
      const completedRows = yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly status: string }>`
                SELECT status
                FROM bot_outbox_actions
                WHERE action_id = ${content.outboxActionId}
              `,
        ),
      );
      expect(completedRows[0]?.status).toBe("accepted");
    }),
  ),
);

it.effect(
  "bot_worker_dispatch rejects an attachment whose thread segment only shares a caller prefix",
  () =>
    withAttachmentRuntimeDir((_stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-segment-collision";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "segment-collision");
        const callerThreadId = ThreadId.make("thread-abc");
        const callerSessionId = "session-thread-abc";
        yield* bindSession({
          botId,
          threadId: callerThreadId,
          providerSessionId: callerSessionId,
        });
        const scope = threadScope(callerThreadId, callerSessionId);
        const collisionSegment = toSafeThreadAttachmentSegment("thread-abc-def");
        expect(collisionSegment).toBe("thread-abc-def");
        const collisionPath = NodePath.join(
          config.attachmentsDir,
          `${collisionSegment}-${NodeCrypto.randomUUID()}.png`,
        );
        writeTinyPng(collisionPath);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const rejected = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "segment-collision",
            itemId,
            chatId,
            attachments: [{ path: collisionPath }],
            payload: { prompt: "Reject the prefix collision" },
          },
          scope,
        );
        expect(rejected.isError).toBe(true);
        expect(declaredFailure(rejected)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(String(declaredFailure(rejected)?.["message"])).toContain("outside");
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch follows the existing worker shell project and workspace on a follow-up",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-second-project-followup";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "second-project");
        const primaryDir = NodePath.join(stateDir, "primary-workspace");
        const secondaryDir = NodePath.join(stateDir, "secondary-workspace");
        const secondaryWorktree = NodePath.join(stateDir, "secondary-worktree");
        NodeFS.mkdirSync(primaryDir, { recursive: true });
        NodeFS.mkdirSync(secondaryDir, { recursive: true });
        NodeFS.mkdirSync(secondaryWorktree, { recursive: true });
        const primaryFile = NodePath.join(primaryDir, "primary.txt");
        const secondaryFile = NodePath.join(secondaryDir, "secondary.txt");
        const worktreeFile = NodePath.join(secondaryWorktree, "worktree.txt");
        NodeFS.writeFileSync(primaryFile, "primary\n", "utf8");
        NodeFS.writeFileSync(secondaryFile, "secondary\n", "utf8");
        NodeFS.writeFileSync(worktreeFile, "worktree\n", "utf8");
        yield* setBotProjectBindings(botId, [
          { projectId: "project-primary", workspaceRoot: primaryDir, isPrimary: true },
          { projectId: "project-secondary", workspaceRoot: secondaryDir },
        ]);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const launched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "second-project-launch",
            itemId,
            chatId,
            payload: { prompt: "Launch the worker in the primary project" },
          },
          boundScope,
        );
        expect(launched.isError, JSON.stringify(declaredFailure(launched))).toBe(false);
        expect(runtime.threadLaunches[0]?.projectId).toBe(ProjectId.make("project-primary"));
        const workerThreadId = String(
          (launched.structuredContent as { readonly workerThreadId: string }).workerThreadId,
        );
        const shell = McpToolAccessTestkit.liveThreadShell(ThreadId.make(workerThreadId));
        runtime.threadShells.set(workerThreadId, {
          ...shell,
          projectId: ProjectId.make("project-secondary"),
          worktreePath: secondaryWorktree,
        });
        runtime.threadMessages.splice(0);

        const followUp = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "second-project-followup",
            itemId,
            chatId,
            workerThreadId,
            attachments: [{ path: worktreeFile }, { path: secondaryFile }],
            payload: { prompt: "Follow up in the second project" },
          },
          boundScope,
        );
        expect(followUp.isError, JSON.stringify(declaredFailure(followUp))).toBe(false);
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadMessages[0]?.projectId).toBe(ProjectId.make("project-secondary"));
        expect(runtime.threadMessages[0]?.attachments).toHaveLength(2);

        const primaryRejected = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "second-project-primary-reject",
            itemId,
            chatId,
            workerThreadId,
            attachments: [{ path: primaryFile }],
            payload: { prompt: "Do not read the primary project file" },
          },
          boundScope,
        );
        expect(primaryRejected.isError).toBe(true);
        expect(declaredFailure(primaryRejected)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(runtime.threadMessages).toHaveLength(1);

        const mismatch = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "second-project-mismatch",
            itemId,
            chatId,
            workerThreadId,
            projectId: "project-primary",
            attachments: [{ path: secondaryFile }],
            payload: { prompt: "Explicit project must match the shell" },
          },
          boundScope,
        );
        expect(mismatch.isError).toBe(true);
        expect(declaredFailure(mismatch)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(String(declaredFailure(mismatch)?.["message"])).toContain("belongs to project");
        expect(runtime.threadMessages).toHaveLength(1);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch refuses an attachment reachable only through raw target.workspaceRoot",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-untrusted-root";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "untrusted-root");
        const boundDir = NodePath.join(stateDir, "bound-workspace");
        const untrustedDir = NodePath.join(stateDir, "untrusted-workspace");
        NodeFS.mkdirSync(boundDir, { recursive: true });
        NodeFS.mkdirSync(untrustedDir, { recursive: true });
        const untrustedFile = NodePath.join(untrustedDir, "secret.txt");
        NodeFS.writeFileSync(untrustedFile, "not reachable via the fence\n", "utf8");
        yield* setBotProjectBindings(botId, [
          { projectId: "project-bound-root", workspaceRoot: boundDir },
        ]);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        const rejected = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "untrusted-root",
            itemId,
            chatId,
            workspaceRoot: untrustedDir,
            attachments: [{ path: untrustedFile }],
            payload: { prompt: "Try the raw workspaceRoot as an attachment fence" },
          },
          boundScope,
        );
        expect(rejected.isError).toBe(true);
        expect(declaredFailure(rejected)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(String(declaredFailure(rejected)?.["message"])).toContain("outside");
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);
      }),
    ),
);

it.effect(
  "content-addressed worker attachment ids keep changed bytes separate from the cached original",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime, config) =>
      Effect.gen(function* () {
        const botId = "bot-local-changed-bytes";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "changed-bytes");
        const workspaceDir = NodePath.join(stateDir, "workspace-changed-bytes");
        NodeFS.mkdirSync(workspaceDir, { recursive: true });
        const sourceFile = NodePath.join(workspaceDir, "data.txt");
        const firstBytes = Buffer.from("first bytes\n", "utf8");
        const secondBytes = Buffer.from("second bytes\n", "utf8");
        NodeFS.writeFileSync(sourceFile, firstBytes);
        yield* setBotProjectBindings(botId, [
          { projectId: "project:changed-bytes", workspaceRoot: workspaceDir },
        ]);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        runtime.beforeSendToThread = () => Effect.die(new Error("simulated lost prompt reply"));
        const args = {
          clientRequestId: "changed-bytes-dispatch",
          itemId,
          chatId,
          workerThreadId: undefined,
          attachments: [{ path: sourceFile }],
          payload: { prompt: "Attach the first bytes" },
        };
        const failed = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: args.clientRequestId,
            itemId,
            chatId,
            attachments: args.attachments,
            payload: args.payload,
          },
          boundScope,
        );
        expect(failed.isError).toBe(true);
        const db = yield* BotDatabase.BotDatabase;
        const workerRows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly worker_thread_id: string }>`
                SELECT worker_thread_id
                FROM bot_workers
                WHERE bot_id = ${botId} AND dispatch_id = ${args.clientRequestId}
              `,
          ),
        );
        const workerThreadId = ThreadId.make(workerRows[0]!.worker_thread_id);
        const firstId = `${createDeterministicAttachmentId(
          String(workerThreadId),
          `changed-bytes-dispatch:0:${sha256Hex(firstBytes)}`,
        )}-txt`;
        const secondId = `${createDeterministicAttachmentId(
          String(workerThreadId),
          `changed-bytes-dispatch:0:${sha256Hex(secondBytes)}`,
        )}-txt`;
        expect(firstId).not.toBe(secondId);
        const firstPath = NodePath.join(config.attachmentsDir, `${firstId}.txt`);
        const secondPath = NodePath.join(config.attachmentsDir, `${secondId}.txt`);
        expect(NodeFS.readFileSync(firstPath, "utf8")).toBe("first bytes\n");

        NodeFS.writeFileSync(sourceFile, secondBytes);
        runtime.beforeSendToThread = undefined;
        const retried = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: args.clientRequestId,
            itemId,
            chatId,
            attachments: args.attachments,
            payload: args.payload,
          },
          boundScope,
        );
        expect(retried.isError, JSON.stringify(declaredFailure(retried))).toBe(false);
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadMessages[0]?.attachments[0]?.id).toBe(secondId);
        expect(NodeFS.readFileSync(firstPath, "utf8")).toBe("first bytes\n");
        expect(NodeFS.readFileSync(secondPath, "utf8")).toBe("second bytes\n");
        expect(
          NodeFS.readdirSync(config.attachmentsDir).filter((name) => name.endsWith(".part")),
        ).toEqual([]);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch rejects invalid attachment media types, empty images and mismatched bytes",
  () =>
    withAttachmentRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-invalid-attachment";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "invalid-attachment");
        const workspaceDir = NodePath.join(stateDir, "workspace-invalid-attachment");
        NodeFS.mkdirSync(workspaceDir, { recursive: true });
        const emptyImage = NodePath.join(workspaceDir, "empty.png");
        NodeFS.writeFileSync(emptyImage, Buffer.alloc(0));
        const textFile = NodePath.join(workspaceDir, "note.txt");
        NodeFS.writeFileSync(textFile, "plain text\n", "utf8");
        yield* setBotProjectBindings(botId, [
          { projectId: "project:invalid-attachment", workspaceRoot: workspaceDir },
        ]);
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const cases: ReadonlyArray<{
          readonly key: string;
          readonly path: string;
          readonly mediaType?: string;
          readonly message: string;
        }> = [
          { key: "empty-image", path: emptyImage, message: "empty" },
          {
            key: "malformed-media-type",
            path: textFile,
            mediaType: "text/plain; charset=utf-8",
            message: "valid MIME",
          },
          {
            key: "declared-png-text",
            path: textFile,
            mediaType: "image/png",
            message: "image/png",
          },
        ];
        for (const testCase of cases) {
          const rejected = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: `invalid-attachment-${testCase.key}`,
              itemId,
              chatId,
              attachments: [
                {
                  path: testCase.path,
                  ...(testCase.mediaType === undefined ? {} : { mediaType: testCase.mediaType }),
                },
              ],
              payload: { prompt: `Reject ${testCase.key}` },
            },
            boundScope,
          );
          expect(rejected.isError, testCase.key).toBe(true);
          expect(declaredFailure(rejected), testCase.key).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
          expect(String(declaredFailure(rejected)?.["message"]), testCase.key).toContain(
            testCase.message,
          );
        }

        const tooMany = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "invalid-attachment-too-many",
            itemId,
            chatId,
            attachments: Array.from({ length: 101 }, (_, index) => ({
              path: NodePath.join(workspaceDir, `missing-${index}.txt`),
            })),
            payload: { prompt: "Reject too many attachments" },
          },
          boundScope,
        );
        expect(tooMany.isError).toBe(true);
        expect(String(declaredFailure(tooMany)?.["message"])).toContain("up to 100");
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);
      }),
    ),
);

it.effect("bot_worker_dispatch enforces the 100 MiB total attachment budget before streaming", () =>
  withAttachmentRuntimeDir((stateDir, runtime) =>
    Effect.gen(function* () {
      const botId = "bot-local-total-budget";
      const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "total-budget");
      const workspaceDir = NodePath.join(stateDir, "workspace-total-budget");
      NodeFS.mkdirSync(workspaceDir, { recursive: true });
      const paths = [1, 2, 3].map((index) => {
        const path = NodePath.join(workspaceDir, `chunk-${index}.bin`);
        NodeFS.writeFileSync(path, Buffer.alloc(0));
        NodeFS.truncateSync(path, 40 * 1024 * 1024);
        return path;
      });
      yield* setBotProjectBindings(botId, [
        { projectId: "project:total-budget", workspaceRoot: workspaceDir },
      ]);
      runtime.threadLaunches.splice(0);
      runtime.threadMessages.splice(0);
      const rejected = yield* callTool(
        "bot_worker_dispatch",
        {
          clientRequestId: "total-budget",
          itemId,
          chatId,
          attachments: paths.map((path) => ({ path })),
          payload: { prompt: "Reject the oversized total" },
        },
        boundScope,
      );
      expect(rejected.isError).toBe(true);
      expect(declaredFailure(rejected)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });
      expect(String(declaredFailure(rejected)?.["message"])).toContain("100 MiB");
      expect(runtime.threadLaunches).toHaveLength(0);
      expect(runtime.threadMessages).toHaveLength(0);
    }),
  ),
);

it.effect(
  "bot_worker_dispatch refuses local attachments without ServerConfig while empty dispatches still launch",
  () =>
    withRuntimeDir((stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-local-attachment-no-config";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "attachment-no-config");
        const workspaceDir = NodePath.join(stateDir, "workspace-no-config");
        NodeFS.mkdirSync(workspaceDir, { recursive: true });
        const workspaceFile = NodePath.join(workspaceDir, "note.txt");
        NodeFS.writeFileSync(workspaceFile, "no config\n", "utf8");
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const rejected = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "local-attachment-no-config",
            itemId,
            chatId,
            workspaceRoot: workspaceDir,
            attachments: [{ path: workspaceFile }],
            payload: { prompt: "Cannot forward without config" },
          },
          boundScope,
        );
        expect(rejected.isError).toBe(true);
        expect(declaredFailure(rejected)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        expect(String(declaredFailure(rejected)?.["message"]).toLowerCase()).toContain(
          "attachments",
        );
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.threadMessages).toHaveLength(0);

        const launched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "local-no-attachments-no-config",
            itemId,
            chatId,
            workspaceRoot: workspaceDir,
            payload: { prompt: "Launch without attachments" },
          },
          boundScope,
        );
        expect(launched.isError, JSON.stringify(declaredFailure(launched))).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(1);
        expect(runtime.threadMessages).toHaveLength(1);
        expect(runtime.threadMessages[0]?.attachments).toEqual([]);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch forwards a blank remote dispatch through PeerForwarding and records the peer's accepted keys",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-remote-worker-env";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "remote-launch-item", title: "Check the peer", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        const peerEnvironmentId = EnvironmentId.make("env-remote-peer");
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);

        const result = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "review-worker-without-reserved-thread",
            itemId,
            chatId,
            targetEnvironmentId: peerEnvironmentId,
            payload: { prompt: "Start the worker" },
          },
          boundScope,
        );
        expect(result.isError).toBe(false);
        const content = result.structuredContent as Record<string, unknown>;
        const peerThreadId = String(content["workerThreadId"] ?? "");
        expect(peerThreadId).toMatch(/^thread:remote-peer-/);
        expect(content).toMatchObject({
          targetEnvironmentId: peerEnvironmentId,
          dispatchStatus: "launched",
          remoteThreadKey: peerThreadId,
          replayed: false,
        });

        expect(runtime.remotePeer.launches).toHaveLength(1);
        const launch = runtime.remotePeer.launches[0];
        if (launch === undefined) throw new Error("expected one remote launch");
        expect(launch.params).toMatchObject({ scratch: true });
        expect(launch.params["message"]).toBeUndefined();
        expect(String(launch.params["clientRequestId"] ?? "")).toMatch(
          /^bot-worker-launch:[0-9a-f]{64}$/,
        );
        expect(runtime.remotePeer.sends).toHaveLength(1);
        const send = runtime.remotePeer.sends[0];
        if (send === undefined) throw new Error("expected one remote send");
        expect(send.params).toMatchObject({
          threadId: peerThreadId,
          message: "Start the worker",
        });
        expect(String(send.params["clientRequestId"] ?? "")).toMatch(
          /^bot-worker-send:[0-9a-f]{64}$/,
        );
        expect(runtime.remotePeer.provisions).toHaveLength(1);
        expect(runtime.remotePeer.provisions[0]).toMatchObject({
          targetMachineId: String(peerEnvironmentId),
          botId: String(content["botId"] ?? botId),
          threadId: peerThreadId,
          bindingId: String(content["bindingId"] ?? ""),
          controlVersion: Number(content["controlVersion"] ?? 0),
        });
        expect(String(content["remoteCommandKey"] ?? "")).toBe(send.key);
        expect(String(content["remoteCommandKey"] ?? "")).toMatch(/^fwd:[0-9a-f]{64}$/);
        expect(runtime.threadLaunches).toHaveLength(0);

        const db = yield* BotDatabase.BotDatabase;
        const rows = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly worker_environment_id: string;
                readonly target_environment_id: string;
                readonly worker_thread_id: string;
                readonly remote_thread_key: string | null;
                readonly remote_command_key: string | null;
                readonly remote_run_id: string | null;
                readonly dispatch_status: string;
              }>`
                SELECT
                  worker_environment_id,
                  target_environment_id,
                  worker_thread_id,
                  remote_thread_key,
                  remote_command_key,
                  remote_run_id,
                  dispatch_status
                FROM bot_workers
                WHERE bot_id = ${botId}
                  AND dispatch_id = ${"review-worker-without-reserved-thread"}
              `,
          ),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          worker_environment_id: "env-remote-peer",
          target_environment_id: "env-remote-peer",
          worker_thread_id: peerThreadId,
          remote_thread_key: peerThreadId,
          remote_command_key: send.key,
          dispatch_status: "launched",
        });
        expect(String(rows[0]?.remote_run_id ?? "")).toMatch(/^run:remote-peer-/);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch forwards explicit modelSelection and workspaceStrategy to a linked peer and rejects remote scratch worktrees",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-remote-selection-worktree";
        const { chatId, itemId } = yield* seedWorkerDispatchContext(botId, "remote-selection");
        const peerEnvironmentId = EnvironmentId.make("env-remote-peer");
        runtime.threadLaunches.splice(0);
        runtime.threadMessages.splice(0);
        runtime.remotePeer.launches.splice(0);
        runtime.remotePeer.attempts.splice(0);
        const selection = { instanceId: providerInstanceId, model: "mock-model" };

        const forwarded = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "remote-selection-worktree",
            itemId,
            chatId,
            targetEnvironmentId: peerEnvironmentId,
            projectId: "project:remote-worktree",
            modelSelection: selection,
            workspaceStrategy: { type: "worktree", branch: "feature/remote-worker" },
            payload: { prompt: "Run in a remote worktree" },
          },
          boundScope,
        );
        expect(forwarded.isError, JSON.stringify(declaredFailure(forwarded))).toBe(false);
        expect(runtime.threadLaunches).toHaveLength(0);
        expect(runtime.remotePeer.launches).toHaveLength(1);
        const launch = runtime.remotePeer.launches[0];
        if (launch === undefined) throw new Error("expected one remote launch");
        expect(launch.params).toMatchObject({
          projectId: "project:remote-worktree",
          modelSelection: selection,
          workspaceStrategy: { type: "worktree", branch: "feature/remote-worker" },
        });
        expect(launch.params["message"]).toBeUndefined();
        expect(launch.params["scratch"]).toBeUndefined();
        const send = runtime.remotePeer.sends[0];
        if (send === undefined) throw new Error("expected one remote send");
        expect(send.params).toMatchObject({
          message: "Run in a remote worktree",
        });

        const scratchRejected = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "remote-scratch-worktree",
            itemId,
            chatId,
            targetEnvironmentId: peerEnvironmentId,
            workspaceStrategy: { type: "worktree" },
            payload: { prompt: "Remote scratch cannot host a worktree" },
          },
          boundScope,
        );
        expect(scratchRejected.isError).toBe(true);
        const failure = declaredFailure(scratchRejected);
        expect(failure).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        expect(String(failure?.["message"])).toContain(
          "worktree isolation requires a bound or specified git project",
        );
        expect(runtime.remotePeer.launches).toHaveLength(1);
        expect(runtime.remotePeer.attempts).toHaveLength(2);
        expect(runtime.remotePeer.sends).toHaveLength(1);
      }),
    ),
);

it.live(
  "remote worker.dispatch through executeTrustedHomeMcp preserves modelSelection and workspaceStrategy",
  () =>
    withRemoteBotMachines(({ b, h }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-trusted-dispatch";
        const chatId = "chat-remote-trusted-dispatch";
        yield* seedRemoteCoordinatorSetup({ b, h, botId, chatId });
        const item = yield* h.repository
          .createItem({ botId, chatId, title: "Trusted remote worker" })
          .pipe(Effect.provideContext(h.baseContext));
        h.runtimeState.remotePeer.launches.splice(0);
        h.runtimeState.remotePeer.sends.splice(0);
        h.runtimeState.remotePeer.provisions.splice(0);
        h.runtimeState.remotePeer.attempts.splice(0);
        const selection = { instanceId: providerInstanceId, model: "mock-model" };
        const result = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "worker.dispatch",
            mode: "write",
            environmentId: String(REMOTE_MACHINE_B),
            threadId: String(boundThreadId),
            roleKind: "conversation",
            payload: {
              clientRequestId: "trusted-remote-dispatch",
              itemId: item.itemId,
              chatId,
              projectId: "project:trusted-remote",
              modelSelection: selection,
              workspaceStrategy: { type: "worktree", branch: "feature/trusted-remote" },
              payload: { prompt: "Dispatch through trusted Home MCP" },
            },
          }),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.result).toMatchObject({
          targetEnvironmentId: String(REMOTE_MACHINE_B),
          dispatchStatus: "launched",
        });
        expect(h.runtimeState.remotePeer.launches).toHaveLength(1);
        const launch = h.runtimeState.remotePeer.launches[0];
        if (launch === undefined) throw new Error("expected one remote launch");
        expect(launch.params).toMatchObject({
          projectId: "project:trusted-remote",
          modelSelection: selection,
          workspaceStrategy: { type: "worktree", branch: "feature/trusted-remote" },
        });
        expect(launch.params["message"]).toBeUndefined();
        expect(String(launch.params["clientRequestId"] ?? "")).toMatch(
          /^bot-worker-launch:[0-9a-f]{64}$/,
        );
        const send = h.runtimeState.remotePeer.sends[0];
        if (send === undefined) throw new Error("expected one remote send");
        expect(send.params).toMatchObject({ message: "Dispatch through trusted Home MCP" });
        const launchedThread = [...h.runtimeState.remotePeer.threads.values()][0];
        if (launchedThread === undefined) throw new Error("expected one remote thread");
        const bControl = yield* b.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly state: string;
                readonly bot_id: string | null;
              }>`
              SELECT state, bot_id
              FROM bot_thread_control
              WHERE environment_id = ${String(REMOTE_MACHINE_B)}
                AND thread_id = ${String(launchedThread.threadId)}
              LIMIT 1
            `,
          ),
        );
        expect(bControl[0]).toMatchObject({ state: "bot_managed", bot_id: botId });
        expect(yield* countWorkers(botId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
      }),
    ),
);

it.effect(
  "bot_worker_dispatch recovers a remote launch after the peer created the thread but the reply was lost",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-remote-disconnect";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "remote-disconnect-item", title: "Recover remote", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        const peerEnvironmentId = EnvironmentId.make("env-remote-peer");
        const args = {
          clientRequestId: "remote-disconnect-retry",
          itemId,
          chatId,
          targetEnvironmentId: peerEnvironmentId,
          payload: { prompt: "Recover the remote worker" },
        };

        runtime.remotePeer.disconnectAfterCreate = true;
        const lost = yield* callTool("bot_worker_dispatch", args, boundScope);
        expect(lost.isError).toBe(true);
        expect(declaredFailure(lost)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });
        expect(runtime.remotePeer.launches).toHaveLength(1);
        expect(runtime.remotePeer.threads.size).toBe(1);
        expect(runtime.remotePeer.attempts).toHaveLength(1);
        const launch = runtime.remotePeer.launches[0];
        if (launch === undefined) throw new Error("expected one remote launch");
        const remoteThread = runtime.remotePeer.threads.get(launch.key);
        if (remoteThread === undefined) throw new Error("expected one remote thread");

        const db = yield* BotDatabase.BotDatabase;
        const selectWorkers = () =>
          db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly worker_id: string;
                  readonly dispatch_id: string;
                  readonly command_id: string;
                  readonly worker_thread_id: string;
                  readonly remote_command_key: string | null;
                  readonly remote_run_id: string | null;
                  readonly dispatch_status: string;
                }>`
                  SELECT
                    worker_id,
                    dispatch_id,
                    command_id,
                    worker_thread_id,
                    remote_command_key,
                    remote_run_id,
                    dispatch_status
                  FROM bot_workers
                  WHERE bot_id = ${botId} AND dispatch_id = ${"remote-disconnect-retry"}
                `,
            ),
          );
        const afterLost = yield* selectWorkers();
        expect(afterLost).toHaveLength(1);
        expect(afterLost[0]).toMatchObject({
          dispatch_id: "remote-disconnect-retry",
          command_id: "command:bot:worker-dispatch:remote-disconnect-retry",
          worker_thread_id: "",
          remote_command_key: null,
          dispatch_status: "unknown_outcome",
        });
        const workerId = String(afterLost[0]?.worker_id ?? "");

        const recovered = yield* callTool("bot_worker_dispatch", args, boundScope);
        expect(recovered.isError).toBe(false);
        const send = runtime.remotePeer.sends[0];
        if (send === undefined) throw new Error("expected one remote send");
        const content = recovered.structuredContent as Record<string, unknown>;
        expect(content).toMatchObject({
          workerId,
          workerThreadId: remoteThread.threadId,
          targetEnvironmentId: peerEnvironmentId,
          dispatchStatus: "launched",
          remoteThreadKey: remoteThread.threadId,
          remoteCommandKey: send.key,
          replayed: false,
        });

        // The retry sent the same forwarded launch key; the peer replayed its created thread, the
        // target got provisioned, and the prompt went out through t3_thread_send.
        expect(runtime.remotePeer.attempts).toHaveLength(3);
        expect(runtime.remotePeer.attempts[0]?.key).toBe(launch.key);
        expect(runtime.remotePeer.attempts[1]?.key).toBe(launch.key);
        expect(runtime.remotePeer.attempts[2]?.key).toBe(send.key);
        expect(runtime.remotePeer.provisions).toHaveLength(1);
        expect(runtime.remotePeer.launches).toHaveLength(1);
        expect(runtime.remotePeer.threads.size).toBe(1);

        const afterRecovery = yield* selectWorkers();
        expect(afterRecovery).toHaveLength(1);
        expect(afterRecovery[0]).toMatchObject({
          worker_id: workerId,
          dispatch_id: "remote-disconnect-retry",
          worker_thread_id: remoteThread.threadId,
          remote_command_key: send.key,
          remote_run_id: remoteThread.runId,
          dispatch_status: "launched",
        });
      }),
    ),
);

it.effect(
  "bot_worker_dispatch replays the same worker when the reply was lost, the session was rebuilt and the side chat closed",
  () =>
    withRuntimeDir((_stateDir, runtime) =>
      Effect.gen(function* () {
        const botId = "bot-dispatch-identity";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        // The side chat is the original requester; closing it migrates the worker and item to Home.
        const openedSide = yield* callTool(
          "bot_chat_open",
          { kind: "side", title: "Dispatch identity" },
          boundScope,
        );
        expect(openedSide.isError).toBe(false);
        const chatId = (openedSide.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "identity-item", title: "Identity worker", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        const peerEnvironmentId = EnvironmentId.make("env-remote-peer");
        const args = {
          clientRequestId: "identity-dispatch",
          itemId,
          chatId,
          targetEnvironmentId: peerEnvironmentId,
          payload: { prompt: "Run once, however often this is retried" },
        };

        // 1. The peer creates the worker thread, but its reply never reaches Home.
        runtime.remotePeer.disconnectAfterCreate = true;
        const lost = yield* callTool("bot_worker_dispatch", args, boundScope);
        expect(lost.isError).toBe(true);
        expect(runtime.remotePeer.threads.size).toBe(1);
        const launch = runtime.remotePeer.launches[0];
        if (launch === undefined) throw new Error("expected one remote launch");
        const remoteThread = runtime.remotePeer.threads.get(launch.key);
        if (remoteThread === undefined) throw new Error("expected one remote thread");

        const db = yield* BotDatabase.BotDatabase;
        const selectWorkers = () =>
          db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly worker_id: string;
                  readonly chat_id: string;
                  readonly origin_chat_id: string | null;
                  readonly dispatch_status: string;
                  readonly worker_thread_id: string;
                }>`
                  SELECT worker_id, chat_id, origin_chat_id, dispatch_status, worker_thread_id
                  FROM bot_workers
                  WHERE bot_id = ${botId} AND dispatch_id = ${"identity-dispatch"}
                `,
            ),
          );
        const afterLost = yield* selectWorkers();
        expect(afterLost).toHaveLength(1);
        expect(afterLost[0]).toMatchObject({
          chat_id: chatId,
          origin_chat_id: chatId,
          dispatch_status: "unknown_outcome",
          worker_thread_id: "",
        });
        const workerId = String(afterLost[0]?.worker_id ?? "");

        // 2. A rebuilt session has to authenticate on its own: before it is bound, the same
        //    request is refused even though the old session's worker record exists.
        const rebuiltSession = "session-bot-dispatch-rebuilt";
        const unbound = yield* callTool(
          "bot_worker_dispatch",
          args,
          threadScope(boundThreadId, rebuiltSession),
        );
        expect(unbound.isError).toBe(true);
        expect(String(declaredFailure(unbound)?.["message"])).toContain(
          "No active bot session binding",
        );
        expect(runtime.remotePeer.launches).toHaveLength(1);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: rebuiltSession,
        });
        const rebuiltScope = threadScope(boundThreadId, rebuiltSession);

        // 3. The side chat closes; its worker, item and report route move to Home.
        const bots = yield* BotService.BotService;
        yield* bots.closeSideChat({ botId, chatId });

        // 4. The same request from the rebuilt session is the same dispatch: one worker, one thread.
        const replayed = yield* callTool("bot_worker_dispatch", args, rebuiltScope);
        expect(replayed.isError).toBe(false);
        expect(replayed.structuredContent).toMatchObject({
          workerId,
          dispatchStatus: "launched",
          workerThreadId: remoteThread.threadId,
          remoteThreadKey: remoteThread.threadId,
          targetEnvironmentId: peerEnvironmentId,
        });
        const send = runtime.remotePeer.sends[0];
        if (send === undefined) throw new Error("expected one remote send");
        expect(runtime.remotePeer.attempts).toHaveLength(3);
        expect(runtime.remotePeer.attempts[0]?.key).toBe(launch.key);
        expect(runtime.remotePeer.attempts[1]?.key).toBe(launch.key);
        expect(runtime.remotePeer.attempts[2]?.key).toBe(send.key);
        expect(runtime.remotePeer.provisions).toHaveLength(1);
        expect(runtime.remotePeer.launches).toHaveLength(1);
        expect(runtime.remotePeer.threads.size).toBe(1);
        const afterReplay = yield* selectWorkers();
        expect(afterReplay).toHaveLength(1);
        expect(afterReplay[0]).toMatchObject({
          worker_id: workerId,
          dispatch_status: "launched",
          worker_thread_id: remoteThread.threadId,
        });

        // 5. A changed payload under the same dispatch id is refused; no second worker appears.
        const changed = yield* callTool(
          "bot_worker_dispatch",
          { ...args, payload: { prompt: "A different job under the same id" } },
          rebuiltScope,
        );
        expect(changed.isError).toBe(true);
        expect(String(declaredFailure(changed)?.["message"])).toContain(
          "already used for a different worker dispatch",
        );
        expect(yield* selectWorkers()).toHaveLength(1);
        expect(runtime.remotePeer.launches).toHaveLength(1);

        // 6. A late worker report still lands on Home, not on the closed side chat.
        const workerSession = "session-worker-reporter";
        const workerThread = ThreadId.make("thread-bot-worker-reporter");
        const workerBindingId = `binding-${botId}-${String(workerThread)}-${workerSession}`;
        const controlStore = yield* ThreadControlStore.ThreadControlStore;
        const workerControl = yield* controlStore.bindToBot(
          environmentId,
          workerThread,
          botId,
          workerBindingId,
          0,
        );
        yield* bindSession({
          botId,
          threadId: workerThread,
          providerSessionId: workerSession,
          roleKind: "work",
          bindingId: workerBindingId,
          controlVersion: workerControl.controlVersion,
        });
        const reported = yield* callTool(
          "bot_worker_report",
          { workerId, body: "The worker finished after the side chat closed." },
          threadScope(workerThread, workerSession),
        );
        expect(reported.isError).toBe(false);
        expect(reported.structuredContent).toMatchObject({
          workerId,
          destination: "home",
          handedOver: true,
        });
        const comments = yield* db.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly body: string }>`
                SELECT body FROM item_comments WHERE item_id = ${itemId} ORDER BY created_at ASC
              `,
          ),
        );
        expect(comments.map((comment) => comment.body)).toContain(
          "The worker finished after the side chat closed.",
        );
      }),
    ),
);

it.effect("bot_worker_dispatch fails closed for an unlinked peer", () =>
  withRuntimeDir((_stateDir, runtime) =>
    Effect.gen(function* () {
      const botId = "bot-unlinked-peer";
      yield* seedBot(botId);
      yield* bindSession({
        botId,
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
      expect(opened.isError).toBe(false);
      const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
      const createdItem = yield* callTool(
        "bot_item_create",
        { clientRequestId: "unlinked-item", title: "Unlinked peer", chatId },
        boundScope,
      );
      expect(createdItem.isError).toBe(false);
      const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;

      const result = yield* callTool(
        "bot_worker_dispatch",
        {
          clientRequestId: "unlinked-peer-dispatch",
          itemId,
          chatId,
          targetEnvironmentId: "env-unlinked-peer",
          payload: { prompt: "Try the unlinked peer" },
        },
        boundScope,
      );
      expect(result.isError).toBe(true);
      const failure = declaredFailure(result);
      expect(failure).toMatchObject({ _tag: "OrchestratorMcpFailure" });
      expect(["capability_denied", "invalid_request"]).toContain(String(failure?.["code"]));
      expect(String(failure?.["message"] ?? "")).toMatch(/not linked|unavailable/i);
      expect(runtime.remotePeer.launches).toHaveLength(0);
      expect(runtime.remotePeer.attempts).toHaveLength(0);

      const db = yield* BotDatabase.BotDatabase;
      const rows = yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly dispatch_status: string; readonly worker_thread_id: string }>`
                SELECT dispatch_status, worker_thread_id
                FROM bot_workers
                WHERE bot_id = ${botId} AND dispatch_id = ${"unlinked-peer-dispatch"}
              `,
        ),
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ dispatch_status: "blocked", worker_thread_id: "" });
    }),
  ),
);

it.effect(
  "stage 2 adversarial R1: a cross-machine dispatch records the worker's own environment",
  () =>
    withRuntimeDir(() =>
      Effect.gen(function* () {
        const botId = "bot-remote-worker-env";
        yield* seedBot(botId);
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const opened = yield* callTool("bot_chat_open", { kind: "home" }, boundScope);
        expect(opened.isError).toBe(false);
        const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
        const createdItem = yield* callTool(
          "bot_item_create",
          { clientRequestId: "remote-worker-env-item", title: "Check the peer", chatId },
          boundScope,
        );
        expect(createdItem.isError).toBe(false);
        const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
        const peerEnvironmentId = EnvironmentId.make("env-remote-peer");

        const dispatched = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "remote-worker-env-dispatch",
            itemId,
            chatId,
            // The caller sits in env-bot-mcp; the worker itself runs on the peer.
            targetEnvironmentId: peerEnvironmentId,
            workerThreadId: "thread-remote-peer-worker",
            payload: { prompt: "Check the peer" },
          },
          boundScope,
        );
        expect(dispatched.isError).toBe(false);
        expect(dispatched.structuredContent).toMatchObject({
          targetEnvironmentId: peerEnvironmentId,
          workerThreadId: "thread-remote-peer-worker",
          dispatchStatus: "planned",
          replayed: false,
        });

        const db = yield* BotDatabase.BotDatabase;
        const workerEnvironments = (dispatchId: string) =>
          db.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{
                  readonly worker_environment_id: string;
                  readonly target_environment_id: string;
                }>`
                  SELECT worker_environment_id, target_environment_id
                  FROM bot_workers
                  WHERE bot_id = ${botId} AND dispatch_id = ${dispatchId}
                `,
            ),
          );
        // The record names where the worker runs, so a client opening it reaches the peer.
        expect(yield* workerEnvironments("remote-worker-env-dispatch")).toEqual([
          { worker_environment_id: "env-remote-peer", target_environment_id: "env-remote-peer" },
        ]);
        const handoff = yield* BotHandoffService.BotHandoffService;
        const listed = yield* handoff.listWorkers({ botId, itemId });
        expect(listed.map((worker) => String(worker.workerEnvironmentId))).toEqual([
          "env-remote-peer",
        ]);

        // Naming the worker's own environment must not make the dispatch look local: the peer
        // still cannot carry attachments.
        const refused = yield* callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "remote-worker-env-attachments",
            itemId,
            chatId,
            targetEnvironmentId: peerEnvironmentId,
            workerThreadId: "thread-remote-peer-worker-2",
            attachments: [
              { path: "/tmp/spec.pdf", name: "spec.pdf", mediaType: "application/pdf" },
            ],
            payload: { prompt: "Read the attached spec" },
          },
          boundScope,
        );
        expect(refused.isError).toBe(true);
        const failure = declaredFailure(refused);
        expect(failure).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        expect(String(failure?.["message"])).toContain("cannot carry attachments");
        expect(yield* workerEnvironments("remote-worker-env-attachments")).toEqual([]);
      }),
    ),
);

it.effect("bot_suggest records suggestions in a look-around session that cannot write", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-look");
      yield* bindSession({
        botId: "bot-look",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
        sessionMode: "look_around",
      });

      const read = yield* callTool("bot_memory_read", { path: "MEMORY.md" }, boundScope);
      expect(read.isError).toBe(false);

      const writeRefused = yield* callTool(
        "bot_memory_write",
        { clientRequestId: "look-write", path: memoryPath, content: "nope", baseVersion: 0 },
        boundScope,
      );
      expect(writeRefused.isError).toBe(true);
      expect(declaredFailure(writeRefused)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
        message: "Looking around can only read. Suggest this as a next step instead.",
      });

      // A suggestion needs a live look-around run to belong to.
      const noRun = yield* callTool(
        "bot_suggest",
        { title: "Review PR #1", why: "waiting on you", ask: "Review it?" },
        boundScope,
      );
      expect(noRun.isError).toBe(false);
      expect(noRun.structuredContent).toMatchObject({
        botId: "bot-look",
        status: "refused",
        refusal: "Only a look-around run can suggest next steps.",
      });

      const db = yield* BotDatabase.BotDatabase;
      yield* db.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
            INSERT INTO bot_automation_runs (
              run_id,
              automation_id,
              bot_id,
              trigger,
              dedupe_key,
              status,
              wake_bot,
              model_woken,
              created_at,
              updated_at
            ) VALUES (
              'run-look-1',
              'look-around:bot-look',
              'bot-look',
              'look-around',
              'look-around:1',
              'dispatching',
              1,
              1,
              ${seededAt},
              ${seededAt}
            )
          `,
        ),
      );

      const accepted = yield* callTool(
        "bot_suggest",
        {
          title: "Review PR #1",
          why: "waiting on you",
          ask: "Review it?",
          link: "https://github.com/o/r/pull/1",
        },
        boundScope,
      );
      expect(accepted.isError).toBe(false);
      expect(accepted.structuredContent).toMatchObject({
        botId: "bot-look",
        status: "open",
        refusal: null,
      });
      expect(
        String((accepted.structuredContent as Record<string, unknown>).suggestionId).length,
      ).toBeGreaterThan(0);

      const repeated = yield* callTool(
        "bot_suggest",
        {
          title: "Review PR #1",
          why: "waiting on you",
          ask: "Review it?",
          link: "https://github.com/o/r/pull/1",
        },
        boundScope,
      );
      expect(repeated.isError).toBe(false);
      expect(repeated.structuredContent).toMatchObject({
        status: "refused",
        refusal: "Already suggested in this run.",
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("P0-2: bot_suggest is capability_denied outside a Look Around turn", () =>
  withTempDir((stateDir) =>
    Effect.gen(function* () {
      yield* seedBot("bot-suggest-mode");

      // Memory upkeep (reply-only) has no tools at all, bot_suggest included.
      const replyThreadId = ThreadId.make("thread-bot-reply-only");
      const replyProviderSessionId = "session-bot-reply-only";
      yield* bindSession({
        botId: "bot-suggest-mode",
        threadId: replyThreadId,
        providerSessionId: replyProviderSessionId,
        sessionMode: "reply_only",
      });
      const replyRefused = yield* callTool(
        "bot_suggest",
        { title: "Review PR #2", why: "waiting on you", ask: "Review it?" },
        threadScope(replyThreadId, replyProviderSessionId),
      );
      expect(replyRefused.isError).toBe(true);
      expect(declaredFailure(replyRefused)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
        message: "bot_suggest is only available during a Look Around turn.",
      });

      // A standard Home chat session may not suggest work either.
      const standardThreadId = ThreadId.make("thread-bot-standard-home");
      const standardProviderSessionId = "session-bot-standard-home";
      yield* bindSession({
        botId: "bot-suggest-mode",
        threadId: standardThreadId,
        providerSessionId: standardProviderSessionId,
      });
      const standardRefused = yield* callTool(
        "bot_suggest",
        { title: "Review PR #3", why: "waiting on you", ask: "Review it?" },
        threadScope(standardThreadId, standardProviderSessionId),
      );
      expect(standardRefused.isError).toBe(true);
      expect(declaredFailure(standardRefused)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
        message: "bot_suggest is only available during a Look Around turn.",
      });

      // A look-around session passes the mode gate (it still needs a live look-around run).
      const lookThreadId = ThreadId.make("thread-bot-look-ok");
      const lookProviderSessionId = "session-bot-look-ok";
      yield* bindSession({
        botId: "bot-suggest-mode",
        threadId: lookThreadId,
        providerSessionId: lookProviderSessionId,
        sessionMode: "look_around",
      });
      const lookAllowed = yield* callTool(
        "bot_suggest",
        { title: "Review PR #4", why: "waiting on you", ask: "Review it?" },
        threadScope(lookThreadId, lookProviderSessionId),
      );
      expect(lookAllowed.isError).toBe(false);
      expect(lookAllowed.structuredContent).toMatchObject({
        botId: "bot-suggest-mode",
        status: "refused",
        refusal: "Only a look-around run can suggest next steps.",
      });
    }).pipe(Effect.provide(layerHarness(stateDir))),
  ),
);

it.effect("routes bot automation tools through the provided shared BotAutomationService", () =>
  withTempDir((stateDir) => {
    const calls: Array<string> = [];
    return Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      const saved = yield* callTool(
        "bot_automation_upsert",
        {
          automationId: "shared-auto",
          name: "Shared rule",
          schedule: "0 9 * * *",
          timeZone: "UTC",
        },
        boundScope,
      );
      expect(saved.isError).toBe(false);
      expect(saved.structuredContent).toMatchObject({
        botId: "bot-1",
        epoch: 1,
        automation: { automationId: "shared-auto", name: "Shared rule", timeZone: "UTC" },
      });
      const listed = yield* callTool("bot_automation_list", {}, boundScope);
      expect(listed.isError).toBe(false);
      expect(listed.structuredContent).toMatchObject({
        botId: "bot-1",
        automations: [{ automationId: "shared-auto", name: "Shared rule" }],
      });
      expect(calls).toEqual(["save:bot-1:Shared rule", "list:bot-1"]);
    }).pipe(
      Effect.provide(
        layerHarness(stateDir, BotSchema.BOT_FULL_MIGRATIONS, { automationCalls: calls }),
      ),
    );
  }),
);

it.effect(
  "falls back to a BotAutomationService on the shared database when none is in context",
  () =>
    withTempDir((stateDir) =>
      Effect.gen(function* () {
        yield* seedBot("bot-1");
        yield* bindSession({
          botId: "bot-1",
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        });
        const saved = yield* callTool(
          "bot_automation_upsert",
          {
            automationId: "fallback-auto",
            name: "Fallback rule",
            schedule: "0 9 * * *",
            timeZone: "UTC",
          },
          boundScope,
        );
        expect(saved.isError).toBe(false);
        const listed = yield* callTool("bot_automation_list", {}, boundScope);
        expect(listed.isError).toBe(false);
        expect(listed.structuredContent).toMatchObject({
          automations: [{ automationId: "fallback-auto", name: "Fallback rule" }],
        });
      }).pipe(
        Effect.provide(
          layerHarness(stateDir, BotSchema.BOT_FULL_MIGRATIONS, { includeAutomation: false }),
        ),
      ),
    ),
);

it.effect("applies shared automation validation to MCP upserts and list", () =>
  withTempDir((stateDir) => {
    const secondThreadId = ThreadId.make("thread-bot-auto-two");
    const secondSessionId = "session-bot-auto-two";
    const secondScope = threadScope(secondThreadId, secondSessionId);
    return Effect.gen(function* () {
      yield* seedBot("bot-1");
      yield* bindSession({
        botId: "bot-1",
        threadId: boundThreadId,
        providerSessionId: boundProviderSessionId,
      });
      yield* seedBot("bot-2");
      yield* bindSession({
        botId: "bot-2",
        threadId: secondThreadId,
        providerSessionId: secondSessionId,
      });
      const repo = yield* BotRepository.BotRepository;
      const foreignChat = yield* repo.createChat({ botId: "bot-2", kind: "side" });

      // A not-yet-connected event draft saves; enabling it is refused until paired.
      const draft = yield* callTool(
        "bot_automation_upsert",
        {
          automationId: "slack-draft",
          kind: "event",
          name: "Slack draft",
          eventSource: "slack",
          eventName: "mentioned",
          timeZone: "UTC",
          enabled: false,
          status: "paused",
          config: { ownerEpoch: 99, nextRunAt: "2099-01-01T00:00:00.000Z", prompt: "Read Slack" },
        },
        boundScope,
      );
      expect(draft.isError).toBe(false);
      expect(draft.structuredContent).toMatchObject({
        automation: {
          automationId: "slack-draft",
          enabled: false,
          status: "paused",
          nextRunAt: null,
        },
      });
      const draftConfig = (
        draft.structuredContent as { automation: { config: Record<string, unknown> } }
      ).automation.config;
      expect(draftConfig).toMatchObject({ prompt: "Read Slack" });
      expect(draftConfig.ownerEpoch).toBeUndefined();
      expect(draftConfig.nextRunAt).toBeUndefined();

      const enableDenied = yield* callTool(
        "bot_automation_upsert",
        {
          automationId: "slack-draft",
          kind: "event",
          name: "Slack draft",
          eventSource: "slack",
          eventName: "mentioned",
          timeZone: "UTC",
          enabled: true,
          status: "active",
        },
        boundScope,
      );
      expect(enableDenied.isError).toBe(true);
      expect(declaredFailure(enableDenied)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      // Scheduler-owned config and top-level trigger timestamps cannot be forged.
      const scheduled = yield* callTool(
        "bot_automation_upsert",
        {
          automationId: "forged-schedule",
          name: "Forged schedule",
          schedule: "0 9 * * *",
          timeZone: "UTC",
          nextRunAt: "2099-01-01T00:00:00.000Z",
          lastRunAt: "2000-01-01T00:00:00.000Z",
          config: { ownerEpoch: 7, resumeFloorMs: 0, prompt: "Run" },
        },
        boundScope,
      );
      expect(scheduled.isError).toBe(false);
      expect(scheduled.structuredContent).toMatchObject({
        automation: {
          automationId: "forged-schedule",
          nextRunAt: null,
          lastRunAt: null,
        },
      });
      const scheduledConfig = (
        scheduled.structuredContent as { automation: { config: Record<string, unknown> } }
      ).automation.config;
      expect(scheduledConfig).toMatchObject({ prompt: "Run" });
      expect(scheduledConfig.ownerEpoch).toBeUndefined();
      expect(scheduledConfig.resumeFloorMs).toBeUndefined();
      expect(scheduledConfig.pausedAt).toBeUndefined();

      const badSchedule = yield* callTool(
        "bot_automation_upsert",
        { automationId: "bad-schedule", name: "Bad", schedule: "0 9 * *", timeZone: "UTC" },
        boundScope,
      );
      expect(badSchedule.isError).toBe(true);
      expect(declaredFailure(badSchedule)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const badZone = yield* callTool(
        "bot_automation_upsert",
        { automationId: "bad-zone", name: "Bad zone", timeZone: "Mars/Olympus" },
        boundScope,
      );
      expect(badZone.isError).toBe(true);
      expect(declaredFailure(badZone)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      // A chat owned by another bot is refused.
      const crossChat = yield* callTool(
        "bot_automation_upsert",
        {
          automationId: "cross-chat",
          name: "Cross chat",
          timeZone: "UTC",
          chatId: foreignChat.chatId,
        },
        boundScope,
      );
      expect(crossChat.isError).toBe(true);
      expect(declaredFailure(crossChat)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      // Overwriting another bot's automation id is refused.
      const crossOwner = yield* callTool(
        "bot_automation_upsert",
        { automationId: "forged-schedule", name: "Hijack", timeZone: "UTC" },
        secondScope,
      );
      expect(crossOwner.isError).toBe(true);
      expect(declaredFailure(crossOwner)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      const listed = yield* callTool("bot_automation_list", {}, boundScope);
      expect(listed.isError).toBe(false);
      const automations = (
        listed.structuredContent as {
          automations: Array<{
            automationId: string;
            botId: string;
            config: Record<string, unknown>;
          }>;
        }
      ).automations;
      expect(automations.map((entry) => entry.automationId).sort()).toEqual([
        "forged-schedule",
        "slack-draft",
      ]);
      expect(automations.every((entry) => entry.botId === "bot-1")).toBe(true);
      const listedDraft = automations.find((entry) => entry.automationId === "slack-draft");
      expect(listedDraft?.config).toMatchObject({ prompt: "Read Slack" });
      expect(listedDraft?.config.ownerEpoch).toBeUndefined();
      const listedScheduled = automations.find((entry) => entry.automationId === "forged-schedule");
      expect(listedScheduled?.config).toMatchObject({ prompt: "Run" });
      expect(listedScheduled?.config.resumeFloorMs).toBeUndefined();

      const otherList = yield* callTool("bot_automation_list", {}, secondScope);
      expect(otherList.isError).toBe(false);
      expect(otherList.structuredContent).toMatchObject({ automations: [] });
    }).pipe(Effect.provide(layerHarness(stateDir)));
  }),
);

it.live(
  "remote coordinator B forwards item, ask, suggest, automation and worker MCP calls to H without split-brain writes on B",
  () =>
    withRemoteBotMachines(({ b, h, forwardedPaths }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-full";
        const chatId = "chat-remote-full";
        const lookThreadId = ThreadId.make("thread-b-look");
        const lookSessionId = "session-b-look";
        const lookChatId = "chat-remote-look";
        yield* seedBot(botId, REMOTE_EPOCH).pipe(Effect.provideContext(b.baseContext));
        yield* seedBot(botId, REMOTE_EPOCH).pipe(Effect.provideContext(h.baseContext));
        for (const machine of [b, h]) {
          yield* seedCoordinatorRow({
            botId,
            activeMachineId: String(REMOTE_MACHINE_B),
            activeEpoch: REMOTE_EPOCH,
            activeSwitchId: REMOTE_SWITCH_ID,
            homeMachineId: String(REMOTE_MACHINE_H),
          }).pipe(Effect.provideContext(machine.baseContext));
          yield* seedRemoteChat({ botId, chatId, kind: "home", title: "Home" }).pipe(
            Effect.provideContext(machine.baseContext),
          );
        }
        yield* seedRemoteChat({ botId, chatId: lookChatId, kind: "side", title: "Look" }).pipe(
          Effect.provideContext(b.baseContext),
        );
        yield* bindSession({
          botId,
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
          bindingId: `chat:${chatId}:g1`,
          epoch: REMOTE_EPOCH,
          environmentId: REMOTE_MACHINE_B,
        }).pipe(Effect.provideContext(b.baseContext));
        yield* bindSession({
          botId,
          threadId: lookThreadId,
          providerSessionId: lookSessionId,
          bindingId: `chat:${lookChatId}:g1`,
          epoch: REMOTE_EPOCH,
          environmentId: REMOTE_MACHINE_B,
          sessionMode: "look_around",
        }).pipe(Effect.provideContext(b.baseContext));
        const bScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(boundThreadId, boundProviderSessionId),
          environmentId: REMOTE_MACHINE_B,
        };
        const lookScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(lookThreadId, lookSessionId),
          environmentId: REMOTE_MACHINE_B,
        };

        const created = yield* b.callTool(
          "bot_item_create",
          { clientRequestId: "remote-item-1", title: "Created on H", chatId },
          bScope,
        );
        expect(created.isError, JSON.stringify(declaredFailure(created))).toBe(false);
        expect(created.structuredContent).toMatchObject({
          botId,
          epoch: REMOTE_EPOCH,
          item: { title: "Created on H", status: "planned" },
          replayed: false,
        });
        const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

        const listed = yield* b.callTool("bot_item_list", {}, bScope);
        expect(listed.isError).toBe(false);
        expect(listed.structuredContent).toMatchObject({
          botId,
          epoch: REMOTE_EPOCH,
          items: [{ itemId, title: "Created on H" }],
        });

        const asked = yield* b.callTool(
          "bot_ask_owner",
          {
            clientRequestId: "remote-ask-1",
            title: "Need a decision",
            question: "Proceed with the remote change?",
            chatId,
          },
          bScope,
        );
        expect(asked.isError, JSON.stringify(declaredFailure(asked))).toBe(false);
        expect(asked.structuredContent).toMatchObject({
          botId,
          epoch: REMOTE_EPOCH,
          item: { title: "Need a decision", status: "needs_you" },
          wait: { status: "active", reason: "Proceed with the remote change?" },
          replayed: false,
        });

        yield* seedLookAroundRun(botId, "run-remote-look-1").pipe(
          Effect.provideContext(h.baseContext),
        );
        const suggested = yield* b.callTool(
          "bot_suggest",
          { title: "Next step", why: "The checks passed", ask: "Run the next check" },
          lookScope,
        );
        expect(suggested.isError, JSON.stringify(declaredFailure(suggested))).toBe(false);
        expect(suggested.structuredContent).toMatchObject({
          botId,
          status: "open",
          refusal: null,
        });
        expect((suggested.structuredContent as { suggestionId: string }).suggestionId).toBeTruthy();

        const automation = yield* b.callTool(
          "bot_automation_upsert",
          {
            automationId: "remote-auto-1",
            name: "Remote automation",
            schedule: "FREQ=DAILY;BYHOUR=9",
            timeZone: "UTC",
            config: { prompt: "Check the remote work" },
          },
          bScope,
        );
        expect(automation.isError, JSON.stringify(declaredFailure(automation))).toBe(false);
        expect(automation.structuredContent).toMatchObject({
          botId,
          epoch: REMOTE_EPOCH,
          automation: { automationId: "remote-auto-1", name: "Remote automation" },
        });

        const dispatched = yield* b.callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "remote-dispatch-1",
            itemId,
            chatId,
            payload: { prompt: "Run the worker on B" },
          },
          bScope,
        );
        expect(dispatched.isError, JSON.stringify(declaredFailure(dispatched))).toBe(false);
        const dispatchContent = dispatched.structuredContent as {
          workerId: string;
          workerThreadId: string;
          bindingId: string;
          controlVersion: number;
          targetEnvironmentId: string;
        };
        expect(dispatchContent).toMatchObject({
          botId,
          epoch: REMOTE_EPOCH,
          itemId,
          chatId,
          targetEnvironmentId: String(REMOTE_MACHINE_B),
          controlVersion: 1,
          dispatchStatus: "launched",
        });
        expect(dispatchContent.workerThreadId).toBeTruthy();

        const workerThreadId = ThreadId.make(dispatchContent.workerThreadId);
        // Fault fix FA-H2: the remote worker dispatch provisioned B's own thread control and
        // placeholder work binding over /bot-switch/provision-worker, before the prompt ran.
        const provisionedControl = yield* b.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly state: string;
                readonly bot_id: string | null;
                readonly binding_id: string | null;
                readonly control_version: number;
              }>`
              SELECT state, bot_id, binding_id, control_version
              FROM bot_thread_control
              WHERE environment_id = ${String(REMOTE_MACHINE_B)}
                AND thread_id = ${String(workerThreadId)}
              LIMIT 1
            `,
          ),
        );
        expect(provisionedControl[0]).toMatchObject({
          state: "bot_managed",
          bot_id: botId,
          binding_id: dispatchContent.bindingId,
          control_version: dispatchContent.controlVersion,
        });
        const provisionedBinding = yield* b.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly role_kind: string;
                readonly binding_id: string;
                readonly status: string;
                readonly bot_epoch: number;
                readonly control_version: number;
              }>`
              SELECT role_kind, binding_id, status, bot_epoch, control_version
              FROM bot_session_bindings
              WHERE bot_id = ${botId}
                AND environment_id = ${String(REMOTE_MACHINE_B)}
                AND thread_id = ${String(workerThreadId)}
                AND role_kind = 'work'
                AND status = 'active'
              ORDER BY updated_at DESC
              LIMIT 1
            `,
          ),
        );
        expect(provisionedBinding[0]).toMatchObject({
          role_kind: "work",
          binding_id: dispatchContent.bindingId,
          status: "active",
          bot_epoch: REMOTE_EPOCH,
          control_version: dispatchContent.controlVersion,
        });
        // The first real provider session pins its active work binding (onSessionPrepared) and
        // can immediately report through B's session resolution to Home.
        const workerSessionId = "session-worker-remote";
        yield* bindSession({
          botId,
          threadId: workerThreadId,
          providerSessionId: workerSessionId,
          roleKind: "work",
          bindingId: dispatchContent.bindingId,
          epoch: REMOTE_EPOCH,
          environmentId: REMOTE_MACHINE_B,
          controlVersion: dispatchContent.controlVersion,
        }).pipe(Effect.provideContext(b.baseContext));
        const workerScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(workerThreadId, workerSessionId),
          environmentId: REMOTE_MACHINE_B,
        };
        const reported = yield* b.callTool(
          "bot_worker_report",
          {
            workerId: dispatchContent.workerId,
            clientRequestId: "remote-report-1",
            kind: "completed",
            body: "Finished on B and reported to H",
          },
          workerScope,
        );
        expect(reported.isError, JSON.stringify(declaredFailure(reported))).toBe(false);
        expect(reported.structuredContent).toMatchObject({
          botId,
          epoch: REMOTE_EPOCH,
          workerId: dispatchContent.workerId,
          itemId,
          destination: "chat",
          handedOver: false,
          delivered: false,
        });

        expect(forwardedPaths).toEqual([
          "/bot-switch/home-mcp",
          "/bot-switch/home-mcp",
          "/bot-switch/home-mcp",
          "/bot-switch/home-mcp",
          "/bot-switch/home-mcp",
          "/bot-switch/home-mcp",
          "/bot-switch/home-mcp",
        ]);

        // Everything persisted on H; B's SQLite has no split-brain business rows.
        expect(yield* countItems(botId).pipe(Effect.provideContext(h.baseContext))).toBe(2);
        expect(yield* countWaits(botId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
        expect(yield* countAutomations(botId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
        expect(yield* countWorkers(botId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
        expect(yield* countSuggestions(botId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
        expect(yield* countItemComments(itemId).pipe(Effect.provideContext(h.baseContext))).toBe(1);

        expect(yield* countItems(botId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
        expect(yield* countWaits(botId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
        expect(yield* countAutomations(botId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
        expect(yield* countWorkers(botId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
        expect(yield* countSuggestions(botId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
        expect(yield* countItemComments(itemId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
      }),
    ),
);

it.live(
  "a remote worker launched on B is provisioned on B and can immediately report through B to H",
  () =>
    withRemoteBotMachines(({ b, h }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-worker-provision";
        const chatId = "chat-remote-worker-provision";
        yield* seedRemoteCoordinatorSetup({
          b,
          h,
          botId,
          chatId,
          bind: {
            threadId: boundThreadId,
            providerSessionId: boundProviderSessionId,
          },
        });
        const item = yield* h.repository
          .createItem({ botId, chatId, title: "Worker provisioned on B" })
          .pipe(Effect.provideContext(h.baseContext));
        const bScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(boundThreadId, boundProviderSessionId),
          environmentId: REMOTE_MACHINE_B,
        };
        const dispatched = yield* b.callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "worker-provision-report",
            itemId: item.itemId,
            chatId,
            payload: { prompt: "Run and report from B" },
          },
          bScope,
        );
        expect(dispatched.isError, JSON.stringify(declaredFailure(dispatched))).toBe(false);
        const content = dispatched.structuredContent as {
          workerId: string;
          workerThreadId: string;
          bindingId: string;
          controlVersion: number;
          targetEnvironmentId: string;
          dispatchStatus: string;
        };
        expect(content).toMatchObject({
          targetEnvironmentId: String(REMOTE_MACHINE_B),
          dispatchStatus: "launched",
        });
        const workerThreadId = ThreadId.make(content.workerThreadId);
        const controlRows = yield* b.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly state: string;
                readonly bot_id: string | null;
                readonly binding_id: string | null;
                readonly control_version: number;
              }>`
              SELECT state, bot_id, binding_id, control_version
              FROM bot_thread_control
              WHERE environment_id = ${String(REMOTE_MACHINE_B)}
                AND thread_id = ${String(workerThreadId)}
              LIMIT 1
            `,
          ),
        );
        expect(controlRows[0]).toMatchObject({
          state: "bot_managed",
          bot_id: botId,
          binding_id: content.bindingId,
          control_version: content.controlVersion,
        });
        const bindingRows = yield* b.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly role_kind: string;
                readonly binding_id: string;
                readonly status: string;
                readonly bot_epoch: number;
                readonly control_version: number;
              }>`
              SELECT role_kind, binding_id, status, bot_epoch, control_version
              FROM bot_session_bindings
              WHERE bot_id = ${botId}
                AND environment_id = ${String(REMOTE_MACHINE_B)}
                AND thread_id = ${String(workerThreadId)}
                AND role_kind = 'work'
                AND status = 'active'
              ORDER BY updated_at DESC
              LIMIT 1
            `,
          ),
        );
        expect(bindingRows[0]).toMatchObject({
          role_kind: "work",
          binding_id: content.bindingId,
          status: "active",
          bot_epoch: REMOTE_EPOCH,
          control_version: content.controlVersion,
        });
        // Simulate the worker's first provider session being prepared on B: it reads the
        // provisioned control row and issues the real active work binding used by MCP calls.
        const built = yield* Effect.scoped(
          Layer.build(
            BotRuntimeLayer.layerBotMcpIdentityHook.pipe(
              Layer.provideMerge(Layer.succeedContext(b.baseContext)),
            ),
          ),
        );
        const identity = Context.get(built, BotUpstreamHooks.BotMcpIdentityHook);
        const workerProviderSessionId = ProviderSessionId.make("session-worker-provisioned-on-b");
        yield* identity.onSessionPrepared({
          threadId: workerThreadId,
          providerInstanceId,
          providerSessionId: workerProviderSessionId,
        });
        const workerScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(workerThreadId, String(workerProviderSessionId)),
          environmentId: REMOTE_MACHINE_B,
        };
        const reported = yield* b.callTool(
          "bot_worker_report",
          {
            workerId: content.workerId,
            clientRequestId: "report-provisioned-worker",
            kind: "completed",
            body: "Provisioned worker reported from B",
          },
          workerScope,
        );
        expect(reported.isError, JSON.stringify(declaredFailure(reported))).toBe(false);
        expect(reported.structuredContent).toMatchObject({
          botId,
          workerId: content.workerId,
          itemId: item.itemId,
        });
        expect(
          yield* countItemComments(item.itemId).pipe(Effect.provideContext(h.baseContext)),
        ).toBe(1);
      }),
    ),
);

it.live(
  "replaying an old remote memory undo after a newer write keeps the newer revision and snapshot on B",
  () =>
    withRemoteBotMachines(({ b, h }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-undo-replay";
        const chatId = "chat-remote-undo-replay";
        const remoteMemoryPath = "MEMORY.md";
        yield* seedRemoteCoordinatorSetup({
          b,
          h,
          botId,
          chatId,
          bind: {
            threadId: boundThreadId,
            providerSessionId: boundProviderSessionId,
          },
        });
        const bScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(boundThreadId, boundProviderSessionId),
          environmentId: REMOTE_MACHINE_B,
        };
        const first = yield* b.callTool(
          "bot_memory_write",
          {
            clientRequestId: "remote-replay-write-1",
            path: remoteMemoryPath,
            content: "# v1",
            baseVersion: 0,
          },
          bScope,
        );
        expect(first.isError, JSON.stringify(declaredFailure(first))).toBe(false);
        expect(first.structuredContent).toMatchObject({ revision: 1, content: "# v1" });
        const second = yield* b.callTool(
          "bot_memory_write",
          {
            clientRequestId: "remote-replay-write-2",
            path: remoteMemoryPath,
            content: "# v2",
            baseVersion: 1,
          },
          bScope,
        );
        expect(second.isError, JSON.stringify(declaredFailure(second))).toBe(false);
        expect(second.structuredContent).toMatchObject({ revision: 2, content: "# v2" });
        const undo = yield* b.callTool(
          "bot_memory_undo",
          { clientRequestId: "remote-replay-undo-1", revision: 1 },
          bScope,
        );
        expect(undo.isError, JSON.stringify(declaredFailure(undo))).toBe(false);
        expect(undo.structuredContent).toMatchObject({
          revision: 3,
          content: "# v1",
          replayed: false,
        });
        const newest = yield* b.callTool(
          "bot_memory_write",
          {
            clientRequestId: "remote-replay-write-3",
            path: remoteMemoryPath,
            content: "# v4",
            baseVersion: 3,
          },
          bScope,
        );
        expect(newest.isError, JSON.stringify(declaredFailure(newest))).toBe(false);
        expect(newest.structuredContent).toMatchObject({ revision: 4, content: "# v4" });

        const replay = yield* b.callTool(
          "bot_memory_undo",
          { clientRequestId: "remote-replay-undo-1", revision: 1 },
          bScope,
        );
        expect(replay.isError, JSON.stringify(declaredFailure(replay))).toBe(false);
        expect(replay.structuredContent).toMatchObject({
          revision: 3,
          content: "# v1",
          replayed: true,
        });

        const read = yield* b.callTool("bot_memory_read", { path: remoteMemoryPath }, bScope);
        expect(read.isError).toBe(false);
        expect(read.structuredContent).toMatchObject({ revision: 4, content: "# v4" });
        const bSnapshot = yield* Effect.service(BotHomeSnapshot.BotHomeSnapshot).pipe(
          Effect.provideContext(b.baseContext),
        );
        expect(Option.getOrThrow(yield* bSnapshot.readFile(botId, remoteMemoryPath)).content).toBe(
          "# v4",
        );
        expect((yield* bSnapshot.exportSnapshotManifest(botId)).version).toBe(4);
        const hRow = yield* h.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly content: string; readonly revision: number }>`
              SELECT content, revision FROM bot_home_files
              WHERE bot_id = ${botId} AND path = ${remoteMemoryPath} LIMIT 1
            `,
          ),
        );
        expect(hRow[0]).toMatchObject({ content: "# v4", revision: 4 });
      }),
    ),
);

it.live(
  "remote forget and search stay on Home, mirror back to B, and block stale resurrection",
  () =>
    withRemoteBotMachines(({ b, h }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-forget-search";
        const chatId = "chat-remote-forget-search";
        yield* seedRemoteCoordinatorSetup({
          b,
          h,
          botId,
          chatId,
          bind: {
            threadId: boundThreadId,
            providerSessionId: boundProviderSessionId,
          },
        });
        const bScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(boundThreadId, boundProviderSessionId),
          environmentId: REMOTE_MACHINE_B,
        };
        const seeded = yield* b.callTool(
          "bot_memory_write",
          {
            clientRequestId: "remote-search-write",
            path: "MEMORY.md",
            content: "# Memory\n- 2026-12-01 deploy at noon\n- 2026-12-02 keep this\n",
            baseVersion: 0,
          },
          bScope,
        );
        expect(seeded.isError, JSON.stringify(declaredFailure(seeded))).toBe(false);
        expect(seeded.structuredContent).toMatchObject({ revision: 1 });

        const found = yield* b.callTool("bot_memory_search", { query: "deploy" }, bScope);
        expect(found.isError, JSON.stringify(declaredFailure(found))).toBe(false);
        expect(found.structuredContent).toMatchObject({
          botId,
          epoch: REMOTE_EPOCH,
          results: [{ path: "MEMORY.md", line: 2, text: "- 2026-12-01 deploy at noon" }],
        });

        const forgotten = yield* b.callTool(
          "bot_memory_forget",
          { fact: "deploy at noon", clientRequestId: "remote-forget-1" },
          bScope,
        );
        expect(forgotten.isError, JSON.stringify(declaredFailure(forgotten))).toBe(false);
        const forgetContent = forgotten.structuredContent as {
          readonly revision: number;
          readonly content: string;
          readonly files: ReadonlyArray<{
            readonly path: string;
            readonly revision: number;
            readonly content: string;
          }>;
        };
        expect(forgetContent).toMatchObject({
          forgotten: true,
          removed: 1,
          replayed: false,
          revision: 2,
        });
        expect(forgetContent.content).not.toContain("deploy at noon");
        expect(forgetContent.content).toContain("keep this");
        expect(forgetContent.files).toHaveLength(1);

        const hRow = yield* h.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly content: string; readonly revision: number }>`
                SELECT content, revision FROM bot_home_files
                WHERE bot_id = ${botId} AND path = 'MEMORY.md' LIMIT 1
              `,
          ),
        );
        expect(hRow[0]).toMatchObject({ content: forgetContent.content, revision: 2 });
        const bRow = yield* b.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly content: string; readonly revision: number }>`
                SELECT content, revision FROM bot_home_files
                WHERE bot_id = ${botId} AND path = 'MEMORY.md' LIMIT 1
              `,
          ),
        );
        expect(bRow[0]).toMatchObject({ content: forgetContent.content, revision: 2 });

        const replay = yield* b.callTool(
          "bot_memory_forget",
          { fact: "deploy at noon", clientRequestId: "remote-forget-1" },
          bScope,
        );
        expect(replay.isError, JSON.stringify(declaredFailure(replay))).toBe(false);
        expect(replay.structuredContent).toMatchObject({
          forgotten: true,
          removed: 0,
          replayed: true,
          revision: 2,
        });

        const missing = yield* b.callTool("bot_memory_search", { query: "noon" }, bScope);
        expect(missing.isError).toBe(false);
        expect(missing.structuredContent).toMatchObject({ results: [] });

        const resurrect = yield* b.callTool(
          "bot_memory_write",
          {
            clientRequestId: "remote-resurrect-1",
            path: "MEMORY.md",
            content: `${forgetContent.content}- 2026-12-03 deploy at noon\n`,
            baseVersion: 2,
          },
          bScope,
        );
        expect(resurrect.isError).toBe(true);
        expect(declaredFailure(resurrect)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
        const hAfter = yield* h.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly content: string; readonly revision: number }>`
                SELECT content, revision FROM bot_home_files
                WHERE bot_id = ${botId} AND path = 'MEMORY.md' LIMIT 1
              `,
          ),
        );
        expect(hAfter[0]).toMatchObject({ content: forgetContent.content, revision: 2 });
      }),
    ),
);

it.live("work-role escalation is rejected on B and on H without writing either store", () =>
  withRemoteBotMachines(({ b, h, forwardedPaths }) =>
    Effect.gen(function* () {
      const botId = "bot-remote-work-escalation";
      const chatId = "chat-remote-work-escalation";
      yield* seedRemoteCoordinatorSetup({ b, h, botId, chatId });

      const workThreadId = ThreadId.make("thread-remote-work-escalation");
      const workerSessionId = "session-remote-work-escalation";
      const workBindingId = "binding-remote-work-escalation";
      const bStore = yield* Effect.service(ThreadControlStore.ThreadControlStore).pipe(
        Effect.provideContext(b.baseContext),
      );
      const control = yield* bStore.bindToBot(
        REMOTE_MACHINE_B,
        workThreadId,
        botId,
        workBindingId,
        0,
      );
      yield* bindSession({
        botId,
        threadId: workThreadId,
        providerSessionId: workerSessionId,
        roleKind: "work",
        bindingId: workBindingId,
        epoch: REMOTE_EPOCH,
        environmentId: REMOTE_MACHINE_B,
        controlVersion: control.controlVersion,
      }).pipe(Effect.provideContext(b.baseContext));
      const workerScope: McpInvocationContext.McpInvocationScope = {
        ...threadScope(workThreadId, workerSessionId),
        environmentId: REMOTE_MACHINE_B,
      };

      const calls: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
        ["bot_memory_undo", { clientRequestId: "esc-undo", revision: 1 }],
        ["bot_chat_open", { kind: "home" }],
        ["bot_chat_reset", { chatId: "chat-esc-reset" }],
        ["bot_item_create", { clientRequestId: "esc-create", title: "Nope", chatId }],
        ["bot_item_update", { itemId: "item-esc", title: "Nope" }],
        ["bot_item_comment", { itemId: "item-esc", clientRequestId: "esc-comment", body: "Nope" }],
        ["bot_wait_upsert", { itemId: "item-esc", reason: "Nope" }],
        ["bot_wait_resolve", { waitId: "wait-esc" }],
        [
          "bot_automation_upsert",
          {
            automationId: "esc-auto",
            name: "Escalation",
            schedule: "FREQ=DAILY;BYHOUR=9",
            timeZone: "UTC",
            config: { prompt: "Nope" },
          },
        ],
        ["bot_ask_owner", { clientRequestId: "esc-ask", title: "Nope" }],
        [
          "bot_worker_dispatch",
          {
            clientRequestId: "esc-dispatch",
            itemId: "item-esc",
            chatId,
            payload: { prompt: "Nope" },
          },
        ],
        ["bot_suggest", { title: "Nope", why: "Nope", ask: "Nope" }],
        ["bot_room_list", {}],
        ["bot_room_read", { groupId: "room", threadId: "topic" }],
        [
          "bot_room_post",
          { clientRequestId: "esc-room", groupId: "room", threadId: "topic", text: "Nope" },
        ],
      ];
      for (const [name, args] of calls) {
        const denied = yield* b.callTool(name, args, workerScope);
        expect(denied.isError, name).toBe(true);
        expect(declaredFailure(denied), name).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
      }
      expect(forwardedPaths).toEqual([]);

      // H refuses the same work-role operations even if called directly, while worker read tools
      // and worker.report are the only work-role operations it accepts.
      const coordinatorOnlyOps = [
        ["memory.undo", "write"],
        ["chat.open", "write"],
        ["chat.reset", "write"],
        ["item.create", "write"],
        ["item.update", "write"],
        ["item.comment", "write"],
        ["item.reassign", "write"],
        ["wait.upsert", "write"],
        ["wait.resolve", "write"],
        ["automation.upsert", "write"],
        ["owner.ask", "write"],
        ["worker.dispatch", "write"],
        ["suggest", "read"],
        ["room.list", "read"],
        ["room.read", "read"],
        ["room.post", "write"],
      ] as const;
      for (const [operation, mode] of coordinatorOnlyOps) {
        const result = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation,
            mode,
            roleKind: "work",
            threadId: String(workThreadId),
            bindingId: workBindingId,
            payload: {},
          }),
        );
        expect(result, operation).toMatchObject({ ok: false, code: "capability_denied" });
      }
      for (const operation of [
        "chat.list",
        "item.list",
        "automation.list",
        "worker.list",
      ] as const) {
        const result = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation,
            mode: "read",
            roleKind: "work",
            threadId: String(workThreadId),
            bindingId: workBindingId,
            payload: {},
          }),
        );
        expect(result, operation).toMatchObject({ ok: true });
      }

      for (const machine of [b, h]) {
        const ctx = Effect.provideContext(machine.baseContext);
        expect(yield* countItems(botId).pipe(ctx)).toBe(0);
        expect(yield* countWaits(botId).pipe(ctx)).toBe(0);
        expect(yield* countAutomations(botId).pipe(ctx)).toBe(0);
        expect(yield* countWorkers(botId).pipe(ctx)).toBe(0);
        expect(yield* countSuggestions(botId).pipe(ctx)).toBe(0);
      }
    }),
  ),
);

it.live(
  "look_around and tidy_up session modes restrict writes on B and on H while allowing reads and Look Around suggestions",
  () =>
    withRemoteBotMachines(({ b, h, forwardedPaths }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-modes";
        const chatId = "chat-remote-modes";
        const lookThreadId = ThreadId.make("thread-remote-look");
        const lookSessionId = "session-remote-look";
        const lookChatId = "chat-remote-look";
        const tidyThreadId = ThreadId.make("thread-remote-tidy");
        const tidySessionId = "session-remote-tidy";
        const tidyChatId = "chat-remote-tidy";
        yield* seedRemoteCoordinatorSetup({
          b,
          h,
          botId,
          chatId,
          bind: {
            threadId: boundThreadId,
            providerSessionId: boundProviderSessionId,
          },
        });
        yield* seedRemoteChat({ botId, chatId: lookChatId, kind: "side", title: "Look" }).pipe(
          Effect.provideContext(b.baseContext),
        );
        yield* seedRemoteChat({ botId, chatId: tidyChatId, kind: "side", title: "Tidy" }).pipe(
          Effect.provideContext(b.baseContext),
        );
        yield* bindSession({
          botId,
          threadId: lookThreadId,
          providerSessionId: lookSessionId,
          bindingId: `chat:${lookChatId}:g1`,
          epoch: REMOTE_EPOCH,
          environmentId: REMOTE_MACHINE_B,
          sessionMode: "look_around",
        }).pipe(Effect.provideContext(b.baseContext));
        yield* bindSession({
          botId,
          threadId: tidyThreadId,
          providerSessionId: tidySessionId,
          bindingId: `chat:${tidyChatId}:g1`,
          epoch: REMOTE_EPOCH,
          environmentId: REMOTE_MACHINE_B,
          sessionMode: "reply_only",
        }).pipe(Effect.provideContext(b.baseContext));
        yield* seedLookAroundRun(botId, "run-remote-look-modes").pipe(
          Effect.provideContext(h.baseContext),
        );
        const lookScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(lookThreadId, lookSessionId),
          environmentId: REMOTE_MACHINE_B,
        };
        const tidyScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(tidyThreadId, tidySessionId),
          environmentId: REMOTE_MACHINE_B,
        };

        const lookWrite = yield* b.callTool(
          "bot_item_create",
          { clientRequestId: "look-write", title: "Look write", chatId },
          lookScope,
        );
        expect(lookWrite.isError).toBe(true);
        expect(declaredFailure(lookWrite)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
          message: expect.stringContaining("Looking around can only read"),
        });
        const lookRead = yield* b.callTool("bot_item_list", {}, lookScope);
        expect(lookRead.isError).toBe(false);
        const lookSuggest = yield* b.callTool(
          "bot_suggest",
          { title: "Next step", why: "Checks passed", ask: "Run the next check" },
          lookScope,
        );
        expect(lookSuggest.isError, JSON.stringify(declaredFailure(lookSuggest))).toBe(false);
        expect(lookSuggest.structuredContent).toMatchObject({ status: "open", refusal: null });

        const tidyWrite = yield* b.callTool(
          "bot_item_create",
          { clientRequestId: "tidy-write", title: "Tidy write", chatId },
          tidyScope,
        );
        expect(tidyWrite.isError).toBe(true);
        expect(declaredFailure(tidyWrite)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        const tidyRead = yield* b.callTool("bot_item_list", {}, tidyScope);
        expect(tidyRead.isError).toBe(true);
        expect(declaredFailure(tidyRead)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        const tidySuggest = yield* b.callTool(
          "bot_suggest",
          { title: "Tidy suggestion", why: "Nope", ask: "Nope" },
          tidyScope,
        );
        expect(tidySuggest.isError).toBe(true);
        expect(declaredFailure(tidySuggest)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        // H enforces the same session-mode rules when called directly.
        const lookWriteOnH = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "item.create",
            mode: "write",
            sessionMode: "look_around",
            payload: { clientRequestId: "h-look-write", title: "No", chatId },
          }),
        );
        expect(lookWriteOnH).toMatchObject({ ok: false, code: "capability_denied" });
        const lookReadOnH = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "item.list",
            mode: "read",
            sessionMode: "look_around",
            payload: {},
          }),
        );
        expect(lookReadOnH).toMatchObject({ ok: true });
        const lookSuggestOnH = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "suggest",
            mode: "read",
            sessionMode: "look_around",
            payload: { title: "Next step", why: "Checks passed", ask: "Run the next check" },
          }),
        );
        expect(lookSuggestOnH).toMatchObject({ ok: true });
        const tidyWriteOnH = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "item.create",
            mode: "write",
            sessionMode: "reply_only",
            payload: { clientRequestId: "h-tidy-write", title: "No", chatId },
          }),
        );
        expect(tidyWriteOnH).toMatchObject({ ok: false, code: "capability_denied" });
        const tidyReadOnH = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "item.list",
            mode: "read",
            sessionMode: "reply_only",
            payload: {},
          }),
        );
        expect(tidyReadOnH).toMatchObject({ ok: true });
        const tidySuggestOnH = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "suggest",
            mode: "read",
            sessionMode: "reply_only",
            payload: { title: "Tidy suggestion", why: "Nope", ask: "Nope" },
          }),
        );
        expect(tidySuggestOnH).toMatchObject({
          ok: false,
          code: "capability_denied",
          message: "bot_suggest is only available during a Look Around turn.",
        });
        const tidyUpWriteOnH = yield* h.executeTrustedHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "item.create",
            mode: "write",
            sessionMode: "tidy_up",
            payload: { clientRequestId: "h-tidy-up-write", title: "No", chatId },
          }),
        );
        expect(tidyUpWriteOnH).toMatchObject({ ok: false, code: "capability_denied" });

        expect(forwardedPaths).toEqual(["/bot-switch/home-mcp", "/bot-switch/home-mcp"]);
        expect(yield* countItems(botId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
        expect(yield* countItems(botId).pipe(Effect.provideContext(h.baseContext))).toBe(0);
        expect(yield* countSuggestions(botId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
        expect(yield* countSuggestions(botId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
      }),
    ),
);

it.live(
  "remote room list, read and post use the trusted Home MCP transport with exact membership",
  () => {
    const projections: NonNullable<LayerHarnessOptions["threadProjections"]> = {
      [String(boundThreadId)]: {
        runs: [{ id: "run-owner-remote", status: "running", userMessageId: "msg-owner-remote" }],
        messages: [
          {
            id: "msg-owner-remote",
            role: "user",
            createdBy: "user",
            creationSource: "web",
            text: "Please post to the room",
          },
        ],
      },
    };
    return withRemoteBotMachines(
      ({ b, h, forwardedPaths }) =>
        Effect.gen(function* () {
          const botId = "bot-remote-rooms";
          const chatId = "chat-remote-rooms";
          yield* seedRemoteCoordinatorSetup({
            b,
            h,
            botId,
            chatId,
            bind: {
              threadId: boundThreadId,
              providerSessionId: boundProviderSessionId,
            },
          });
          yield* h.database.transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                yield* sql`
                    INSERT INTO bot_groups (
                      group_id, name, reply_mode_json, scope, created_at, updated_at
                    ) VALUES (
                      'remote-room', 'Remote room', '{"kind":"mentions"}', 'group_room',
                      ${seededAt}, ${seededAt}
                    )
                  `;
                yield* sql`
                    INSERT INTO bot_group_members (
                      group_id, machine_id, bot_id, handle, session_id, active, joined_at, left_at
                    ) VALUES (
                      'remote-room', 'local', ${botId}, 'Alice', NULL, 1, ${seededAt}, NULL
                    )
                  `;
                yield* sql`
                    INSERT INTO bot_group_threads (
                      group_id, thread_id, title, created_at, updated_at
                    ) VALUES (
                      'remote-room', 'topic-r', 'Remote topic', ${seededAt}, ${seededAt}
                    )
                  `;
                yield* sql`
                    INSERT INTO bot_group_messages (
                      message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id,
                      text, client_request_id, created_at
                    ) VALUES (
                      'msg-remote-1', 'remote-room', 'topic-r', 1, 'user', NULL,
                      'hello remote room', 'seed-remote-1', ${seededAt}
                    )
                  `;
              }),
            ),
          );
          const bScope: McpInvocationContext.McpInvocationScope = {
            ...threadScope(boundThreadId, boundProviderSessionId),
            environmentId: REMOTE_MACHINE_B,
          };

          const listed = yield* b.callTool("bot_room_list", {}, bScope);
          expect(listed.isError, JSON.stringify(declaredFailure(listed))).toBe(false);
          expect(listed.structuredContent).toMatchObject({
            botId,
            epoch: REMOTE_EPOCH,
            hostMachineId: String(REMOTE_MACHINE_H),
            rooms: [
              {
                groupId: "remote-room",
                name: "Remote room",
                hostMachineId: String(REMOTE_MACHINE_H),
                self: { botId, handle: "Alice", machineId: "local", available: true },
                topics: [{ threadId: "topic-r", title: "Remote topic" }],
              },
            ],
          });

          const read = yield* b.callTool(
            "bot_room_read",
            { groupId: "remote-room", threadId: "topic-r" },
            bScope,
          );
          expect(read.isError, JSON.stringify(declaredFailure(read))).toBe(false);
          expect(read.structuredContent).toMatchObject({
            botId,
            epoch: REMOTE_EPOCH,
            messages: [{ messageId: "msg-remote-1", text: "hello remote room" }],
          });

          const posted = yield* b.callTool(
            "bot_room_post",
            {
              clientRequestId: "remote-room-post-1",
              groupId: "remote-room",
              threadId: "topic-r",
              text: "hello from the moved bot",
            },
            bScope,
          );
          expect(posted.isError, JSON.stringify(declaredFailure(posted))).toBe(false);
          expect(posted.structuredContent).toMatchObject({
            botId,
            epoch: REMOTE_EPOCH,
            groupId: "remote-room",
            threadId: "topic-r",
            replayed: false,
            message: {
              senderKind: "bot",
              senderBotId: botId,
              senderHandle: "Alice",
              text: "hello from the moved bot",
            },
            targets: [],
            hopDepth: 0,
          });
          const replay = yield* b.callTool(
            "bot_room_post",
            {
              clientRequestId: "remote-room-post-1",
              groupId: "remote-room",
              threadId: "topic-r",
              text: "hello from the moved bot",
            },
            bScope,
          );
          expect(replay.isError).toBe(false);
          expect(replay.structuredContent).toMatchObject({ replayed: true });
          const hMessages = yield* h.database.transaction(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{
                readonly sender_kind: string;
                readonly sender_bot_id: string | null;
                readonly text: string;
              }>`
                SELECT sender_kind, sender_bot_id, text FROM bot_group_messages
                WHERE group_id = 'remote-room' AND thread_id = 'topic-r'
                ORDER BY sequence ASC
              `,
            ),
          );
          expect(hMessages).toEqual([
            { sender_kind: "user", sender_bot_id: null, text: "hello remote room" },
            { sender_kind: "bot", sender_bot_id: botId, text: "hello from the moved bot" },
          ]);
          expect(forwardedPaths).toContain("/bot-switch/home-mcp");
        }),
      { threadProjections: projections },
    );
  },
);

it.live("unreachable H fails closed with OrchestratorMcpFailure and writes zero rows to B", () => {
  const unreachablePeerLinks = {
    resolve: (target: EnvironmentId) =>
      Effect.succeed({
        link: {},
        url: `http://${String(target).toLowerCase()}.test`,
        token: String(REMOTE_MACHINE_B),
        fetchImpl: (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch,
        capabilities: {},
      }),
  } as unknown as PeerLinks.PeerLinks["Service"];
  return withRemoteBotMachines(
    ({ b, h }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-unreachable";
        const chatId = "chat-remote-unreachable";
        yield* seedRemoteCoordinatorSetup({
          b,
          h,
          botId,
          chatId,
          bind: {
            threadId: boundThreadId,
            providerSessionId: boundProviderSessionId,
          },
        });
        const bScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(boundThreadId, boundProviderSessionId),
          environmentId: REMOTE_MACHINE_B,
        };
        const itemWrite = yield* b.callTool(
          "bot_item_create",
          { clientRequestId: "unreachable-item", title: "Not applied", chatId },
          bScope,
        );
        expect(itemWrite.isError).toBe(true);
        const itemFailure = declaredFailure(itemWrite);
        expect(itemFailure).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });
        expect(String(itemFailure?.["message"])).toContain("machine-h");
        expect(String(itemFailure?.["message"])).toContain("item.create");

        const askWrite = yield* b.callTool(
          "bot_ask_owner",
          { clientRequestId: "unreachable-ask", title: "Not applied" },
          bScope,
        );
        expect(askWrite.isError).toBe(true);
        expect(declaredFailure(askWrite)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });

        const roomList = yield* b.callTool("bot_room_list", {}, bScope);
        expect(roomList.isError).toBe(true);
        const roomListFailure = declaredFailure(roomList);
        expect(roomListFailure).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });
        expect(String(roomListFailure?.["message"])).toContain("machine-h");
        expect(String(roomListFailure?.["message"])).toContain("room.list");

        const roomRead = yield* b.callTool(
          "bot_room_read",
          { groupId: "remote-room", threadId: "topic-r" },
          bScope,
        );
        expect(roomRead.isError).toBe(true);
        const roomReadFailure = declaredFailure(roomRead);
        expect(roomReadFailure).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "orchestration_error",
        });
        expect(String(roomReadFailure?.["message"])).toContain("room.read");

        for (const machine of [b, h]) {
          const ctx = Effect.provideContext(machine.baseContext);
          expect(yield* countItems(botId).pipe(ctx)).toBe(0);
          expect(yield* countWaits(botId).pipe(ctx)).toBe(0);
        }
      }),
    { bPeerLinks: unreachablePeerLinks },
  );
});

it.live(
  "in-flight worker.report from B succeeds on H after the bot moves back B to H, and a taken-over thread is refused",
  () =>
    withRemoteBotMachines(({ b, h, forwardedPaths }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-inflight-report";
        const chatId = "chat-remote-inflight";
        yield* seedRemoteCoordinatorSetup({
          b,
          h,
          botId,
          chatId,
          bind: {
            threadId: boundThreadId,
            providerSessionId: boundProviderSessionId,
          },
        });
        const bScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(boundThreadId, boundProviderSessionId),
          environmentId: REMOTE_MACHINE_B,
        };
        const created = yield* b.callTool(
          "bot_item_create",
          { clientRequestId: "inflight-item", title: "In-flight worker item", chatId },
          bScope,
        );
        expect(created.isError, JSON.stringify(declaredFailure(created))).toBe(false);
        const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;

        const dispatched = yield* b.callTool(
          "bot_worker_dispatch",
          {
            clientRequestId: "inflight-dispatch",
            itemId,
            chatId,
            payload: { prompt: "Finish and report back" },
          },
          bScope,
        );
        expect(dispatched.isError, JSON.stringify(declaredFailure(dispatched))).toBe(false);
        const dispatchContent = dispatched.structuredContent as {
          workerId: string;
          workerThreadId: string;
          bindingId: string;
          controlVersion: number;
        };
        const workerThreadId = ThreadId.make(dispatchContent.workerThreadId);
        expect(yield* countWorkers(botId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
        expect(yield* countWorkers(botId).pipe(Effect.provideContext(b.baseContext))).toBe(0);

        // The bot moves back from B to H: H is now the active coordinator at epoch 3 and B's
        // local coordinator view has no active switch left.
        const movedEpoch = REMOTE_EPOCH + 1;
        yield* seedCoordinatorRow({
          botId,
          activeMachineId: String(REMOTE_MACHINE_H),
          activeEpoch: movedEpoch,
          activeSwitchId: "switch-back-home",
          homeMachineId: String(REMOTE_MACHINE_H),
        }).pipe(Effect.provideContext(h.baseContext));
        yield* seedCoordinatorRow({
          botId,
          activeMachineId: String(REMOTE_MACHINE_H),
          activeEpoch: movedEpoch,
          activeSwitchId: null,
          homeMachineId: String(REMOTE_MACHINE_H),
        }).pipe(Effect.provideContext(b.baseContext));
        yield* setActiveEpoch(botId, movedEpoch).pipe(Effect.provideContext(b.baseContext));

        // B still owns the worker thread control and session binding until the report lands.
        // The remote dispatch already provisioned bot_thread_control on B at this control version.
        const workerSessionId = "session-inflight-worker";
        yield* bindSession({
          botId,
          threadId: workerThreadId,
          providerSessionId: workerSessionId,
          roleKind: "work",
          bindingId: dispatchContent.bindingId,
          epoch: movedEpoch,
          environmentId: REMOTE_MACHINE_B,
          controlVersion: dispatchContent.controlVersion,
        }).pipe(Effect.provideContext(b.baseContext));
        const workerScope: McpInvocationContext.McpInvocationScope = {
          ...threadScope(workerThreadId, workerSessionId),
          environmentId: REMOTE_MACHINE_B,
        };

        const reported = yield* b.callTool(
          "bot_worker_report",
          {
            workerId: dispatchContent.workerId,
            clientRequestId: "inflight-report-1",
            kind: "completed",
            body: "Finished after the bot moved back to H",
          },
          workerScope,
        );
        expect(reported.isError, JSON.stringify(declaredFailure(reported))).toBe(false);
        expect(reported.structuredContent).toMatchObject({
          botId,
          epoch: movedEpoch,
          workerId: dispatchContent.workerId,
          itemId,
          destination: "chat",
          delivered: false,
        });
        expect(yield* countItemComments(itemId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
        expect(yield* countItemComments(itemId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
        expect(forwardedPaths.at(-1)).toBe("/bot-switch/home-mcp");

        // Once the worker thread was taken over on H, the same late report is refused.
        yield* h.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
            UPDATE bot_thread_control
            SET state = 'user_owned', updated_at = ${seededAt}
            WHERE environment_id = ${String(REMOTE_MACHINE_B)}
              AND thread_id = ${String(workerThreadId)}
          `,
          ),
        );
        const refused = yield* b.callTool(
          "bot_worker_report",
          {
            workerId: dispatchContent.workerId,
            clientRequestId: "inflight-report-2",
            kind: "completed",
            body: "Late report after takeover",
          },
          workerScope,
        );
        expect(refused.isError).toBe(true);
        expect(declaredFailure(refused)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
        });
        expect(yield* countItemComments(itemId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
        expect(yield* countItemComments(itemId).pipe(Effect.provideContext(b.baseContext))).toBe(0);
      }),
    ),
);

it.live(
  "a stale Home MCP write cannot commit after a concurrent switch moves coordinator authority",
  () =>
    withRemoteBotMachines(({ b, h }) =>
      Effect.gen(function* () {
        const botId = "bot-stale-home-mcp";
        const chatId = "chat-stale-home-mcp";
        yield* seedRemoteCoordinatorSetup({ b, h, botId, chatId });
        const mcp = yield* Effect.service(BotMcpService.BotMcpService).pipe(
          Effect.provideContext(h.baseContext),
        );
        let fenceSeen = false;
        const racingMcp = BotMcpService.BotMcpService.of({
          ...mcp,
          executeTrustedHomeMcp: (input) =>
            Effect.gen(function* () {
              fenceSeen = input.authorityFence !== undefined;
              // Simulate a switch committing after the peer route's pre-check but before the
              // Home MCP mutation's own transaction runs.
              yield* h.database
                .transaction(
                  Effect.flatMap(
                    SqlClient.SqlClient,
                    (sql) =>
                      sql`
                        UPDATE bot_coordinator_state
                        SET active_machine_id = ${String(REMOTE_MACHINE_H)},
                          active_epoch = ${REMOTE_EPOCH + 1},
                          active_switch_id = 'switch-new',
                          updated_at = ${seededAt}
                        WHERE bot_id = ${botId}
                      `,
                  ),
                )
                .pipe(Effect.orDie);
              return yield* mcp.executeTrustedHomeMcp(input);
            }),
        });
        const executeHomeMcp = BotSwitchPeerHttp.makeExecuteHomeMcp({
          localMachineId: String(REMOTE_MACHINE_H),
          database: h.database,
          services: { mcp: racingMcp },
        });
        const result = yield* executeHomeMcp(
          remoteHomeMcpInput(botId, {
            operation: "item.create",
            mode: "write",
            payload: {
              clientRequestId: "stale-home-mcp-write",
              title: "Must not commit after the switch",
              chatId,
            },
          }),
        ).pipe(Effect.provideContext(h.baseContext));
        expect(fenceSeen).toBe(true);
        expect(result).toMatchObject({ ok: false, code: "capability_denied" });
        expect(yield* countItems(botId).pipe(Effect.provideContext(h.baseContext))).toBe(0);
      }),
    ),
);

it.live("proxied bot_suggest is refused while Home holds the maintenance gate", () =>
  withRemoteBotMachines(({ b, h }) =>
    Effect.gen(function* () {
      const botId = "bot-gated-remote-suggest";
      const chatId = "chat-gated-remote-suggest";
      const lookChatId = "chat-gated-remote-look";
      const lookThreadId = ThreadId.make("thread-gated-remote-look");
      const lookSessionId = "session-gated-remote-look";
      yield* seedRemoteCoordinatorSetup({ b, h, botId, chatId });
      yield* seedRemoteChat({ botId, chatId: lookChatId, kind: "side", title: "Look" }).pipe(
        Effect.provideContext(b.baseContext),
      );
      yield* bindSession({
        botId,
        threadId: lookThreadId,
        providerSessionId: lookSessionId,
        bindingId: `chat:${lookChatId}:g1`,
        epoch: REMOTE_EPOCH,
        environmentId: REMOTE_MACHINE_B,
        sessionMode: "look_around",
      }).pipe(Effect.provideContext(b.baseContext));
      yield* seedLookAroundRun(botId, "run-gated-remote-look").pipe(
        Effect.provideContext(h.baseContext),
      );
      const lookScope: McpInvocationContext.McpInvocationScope = {
        ...threadScope(lookThreadId, lookSessionId),
        environmentId: REMOTE_MACHINE_B,
      };
      const gate = yield* Effect.service(BotRuntimeLayer.BotMaintenanceGate).pipe(
        Effect.provideContext(h.baseContext),
      );
      const blocked = yield* gate.runExclusive(
        b.callTool(
          "bot_suggest",
          { title: "Gated suggestion", why: "Home is restoring", ask: "Wait for restore" },
          lookScope,
        ),
      );
      expect(blocked.isError).toBe(true);
      expect(declaredFailure(blocked)).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "orchestration_error",
        message: expect.stringContaining("maintenance_restore_in_progress"),
      });
      expect(yield* countSuggestions(botId).pipe(Effect.provideContext(h.baseContext))).toBe(0);

      const allowed = yield* b.callTool(
        "bot_suggest",
        { title: "Allowed suggestion", why: "Restore finished", ask: "Run it now" },
        lookScope,
      );
      expect(allowed.isError, JSON.stringify(declaredFailure(allowed))).toBe(false);
      expect(allowed.structuredContent).toMatchObject({ status: "open", refusal: null });
      expect(yield* countSuggestions(botId).pipe(Effect.provideContext(h.baseContext))).toBe(1);
    }),
  ),
);

it.live(
  "ensureLocalChat materializes and reuses a ready chat on the active coordinator and refuses stale authority",
  () =>
    withRemoteBotMachines(({ b, h }) =>
      Effect.gen(function* () {
        const botId = "bot-remote-ensure-chat";
        const chatId = "chat-remote-ensure-chat";
        yield* seedRemoteCoordinatorSetup({ b, h, botId, chatId });
        const bConversation = yield* Effect.service(
          BotConversationService.BotConversationService,
        ).pipe(Effect.provideContext(b.baseContext));
        const ensureLocalChat = BotSwitchPeerHttp.makeEnsureLocalChat({
          localMachineId: String(REMOTE_MACHINE_B),
          database: b.database,
          conversation: bConversation,
        });
        const input = {
          botId,
          chatId: "chat-ensured-side",
          chatKind: "side" as const,
          title: "Ensured side chat",
          metadata: { customNote: "kept" },
          generation: 1,
          expectedEpoch: REMOTE_EPOCH,
          switchId: REMOTE_SWITCH_ID,
        };
        const first = yield* ensureLocalChat(input).pipe(Effect.provideContext(b.baseContext));
        expect(first).toMatchObject({
          chatId: "chat-ensured-side",
          environmentId: String(REMOTE_MACHINE_B),
          generation: 1,
        });
        expect(first.threadId.length).toBeGreaterThan(0);

        // A second call with updated title/metadata keeps the existing ready thread.
        const second = yield* ensureLocalChat({
          ...input,
          title: "Renamed side chat",
          metadata: { customNote: "updated" },
        }).pipe(Effect.provideContext(b.baseContext));
        expect(second.threadId).toBe(first.threadId);
        const chatRow = yield* b.database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly title: string; readonly metadata_json: string }>`
                SELECT title, metadata_json FROM chats WHERE chat_id = 'chat-ensured-side' LIMIT 1
              `,
          ),
        );
        const metadata = decodeTestJsonRecord(chatRow[0]?.metadata_json ?? "{}");
        expect(chatRow[0]?.title).toBe("Renamed side chat");
        expect(metadata).toMatchObject({
          customNote: "updated",
          environmentId: String(REMOTE_MACHINE_B),
          threadId: first.threadId,
          generation: 1,
        });

        // An incremented generation supersedes the old binding and creates a fresh thread.
        const third = yield* ensureLocalChat({
          ...input,
          title: "Regenerated side chat",
          metadata: { customNote: "regenerated" },
          generation: 2,
        }).pipe(Effect.provideContext(b.baseContext));
        expect(third.generation).toBe(2);
        expect(third.threadId).not.toBe(first.threadId);

        // Explicit modes travel through ensure-chat; proactive chats always force the safe modes.
        const explicitModes = yield* ensureLocalChat({
          ...input,
          chatId: "chat-ensured-explicit-modes",
          chatKind: "side",
          title: "Explicit modes chat",
          metadata: { customNote: "modes" },
          runtimeMode: "auto-accept-edits",
          interactionMode: "plan",
        }).pipe(Effect.provideContext(b.baseContext));
        expect(explicitModes.threadId.length).toBeGreaterThan(0);
        expect(b.runtimeState.threadLaunches.at(-1)).toMatchObject({
          runtimeMode: "auto-accept-edits",
          interactionMode: "plan",
        });

        const proactiveLook = yield* ensureLocalChat({
          ...input,
          chatId: "chat-ensured-proactive-look",
          chatKind: "side",
          title: "Proactive look",
          metadata: { proactiveKind: "look_around", hidden: true, sessionMode: "look_around" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }).pipe(Effect.provideContext(b.baseContext));
        expect(proactiveLook.threadId.length).toBeGreaterThan(0);
        expect(b.runtimeState.threadLaunches.at(-1)).toMatchObject({
          runtimeMode: "approval-required",
          interactionMode: "plan",
        });

        const proactiveTidy = yield* ensureLocalChat({
          ...input,
          chatId: "chat-ensured-proactive-tidy",
          chatKind: "side",
          title: "Proactive tidy",
          metadata: { proactiveKind: "tidy_up", hidden: true, sessionMode: "reply_only" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }).pipe(Effect.provideContext(b.baseContext));
        expect(proactiveTidy.threadId.length).toBeGreaterThan(0);
        expect(b.runtimeState.threadLaunches.at(-1)).toMatchObject({
          runtimeMode: "approval-required",
          interactionMode: "plan",
        });

        // Once this machine is no longer the active coordinator at the exact epoch/switch, it
        // refuses to materialize the chat.
        yield* seedCoordinatorRow({
          botId,
          activeMachineId: String(REMOTE_MACHINE_H),
          activeEpoch: REMOTE_EPOCH,
          activeSwitchId: "switch-other",
          homeMachineId: String(REMOTE_MACHINE_H),
        }).pipe(Effect.provideContext(b.baseContext));
        const refused = yield* Effect.flip(
          ensureLocalChat(input).pipe(Effect.provideContext(b.baseContext)),
        );
        expect(refused._tag).toBe("BotSwitchPeerError");
        if (refused._tag === "BotSwitchPeerError") {
          expect(refused.code).toBe("coordinator_not_active");
        }
      }),
    ),
);

it.live("remote executeTrustedHomeMcp wait.upsert arms PullRequestWatchService on H", () =>
  withRemoteBotMachines(({ b, h, prWatchCalls }) =>
    Effect.gen(function* () {
      const botId = "bot-remote-pr-watch";
      const chatId = "chat-remote-pr-watch";
      yield* seedRemoteCoordinatorSetup({
        b,
        h,
        botId,
        chatId,
        bind: {
          threadId: boundThreadId,
          providerSessionId: boundProviderSessionId,
        },
      });
      yield* pairGithubConnector(botId).pipe(Effect.provideContext(h.baseContext));
      const bScope: McpInvocationContext.McpInvocationScope = {
        ...threadScope(boundThreadId, boundProviderSessionId),
        environmentId: REMOTE_MACHINE_B,
      };
      const created = yield* b.callTool(
        "bot_item_create",
        { clientRequestId: "remote-pr-watch-item", title: "Remote PR watch", chatId },
        bScope,
      );
      expect(created.isError, JSON.stringify(declaredFailure(created))).toBe(false);
      const itemId = (created.structuredContent as { item: { itemId: string } }).item.itemId;
      const armed = yield* b.callTool(
        "bot_wait_upsert",
        {
          itemId,
          kind: "external_ci",
          reason: "Watching pull request owner/repo#99 at deadbeef",
          prKey: "owner/repo#99",
          headSha: "deadbeef",
        },
        bScope,
      );
      expect(armed.isError, JSON.stringify(declaredFailure(armed))).toBe(false);
      expect(prWatchCalls).toHaveLength(1);
      expect(prWatchCalls[0]).toMatchObject({
        threadId: boundThreadId,
        target: { host: "github.com", repository: "owner/repo", number: 99 },
        watching: true,
      });
      expect(
        yield* prWatchRows("owner/repo#99").pipe(Effect.provideContext(h.baseContext)),
      ).toHaveLength(1);
    }),
  ),
);

it.effect(
  "bot_offer_create works through the bot MCP toolkit only after binding the chat and writes one notice",
  () =>
    withTempDir((stateDir) => {
      let writeCalls = 0;
      const items = new Map<string, unknown>();
      const events: Array<{ readonly type: string; readonly payload: unknown }> = [];
      const eventSink = {
        write: (input: {
          readonly events: ReadonlyArray<{
            readonly type: string;
            readonly threadId: string;
            readonly payload: unknown;
          }>;
        }) =>
          Effect.sync(() => {
            writeCalls += 1;
            for (const event of input.events) {
              const payload = event.payload as {
                readonly type?: string;
                readonly id?: string;
              };
              events.push({ type: event.type, payload });
              if (event.type === "turn-item.updated" && payload.type === "system_notice") {
                items.set(`${String(event.threadId)}:${String(payload.id)}`, payload);
              }
            }
            return [];
          }),
      } as unknown as EventSink.EventSinkV2["Service"];
      const projectionStore = {
        getTurnItem: (input: { readonly threadId: string; readonly itemId: string }) =>
          Effect.succeed(items.get(`${String(input.threadId)}:${String(input.itemId)}`) ?? null),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"];
      const projections = {
        [String(boundThreadId)]: {
          runs: [
            { id: "run-offer-mcp-1", userMessageId: "message-offer-mcp-1", status: "running" },
          ],
          messages: [
            {
              id: "message-offer-mcp-1",
              role: "user",
              createdBy: "user",
              creationSource: "web",
              text: "Set up a separate release Bot.",
            },
          ],
        },
      };
      return Effect.gen(function* () {
        yield* seedBot("bot-offer");
        const database = yield* BotDatabase.BotDatabase;
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              yield* sql`
              INSERT INTO chats (
                chat_id, bot_id, kind, title, status, metadata_json, created_epoch,
                created_at, updated_at
              ) VALUES (
                'chat-offer', 'bot-offer', 'home', 'Home', 'open', '{}', 1,
                ${seededAt}, ${seededAt}
              )
            `;
              yield* sql`
              INSERT INTO chat_bindings (
                chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
                is_current, failure_json, created_at, updated_at
              ) VALUES (
                'chat-offer', 1, 'bot-offer', ${String(environmentId)}, ${String(boundThreadId)},
                'ready', NULL, 1, NULL, ${seededAt}, ${seededAt}
              )
            `;
              yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
                botId: "bot-offer",
                environmentId,
                threadId: boundThreadId,
                providerInstanceId,
                providerSessionId: boundProviderSessionId,
                bindingId: "chat:chat-offer:g1",
                botEpoch: 1,
                roleKind: "conversation",
                controlVersion: 0,
              });
            }),
          ),
        );

        const args = {
          clientRequestId: "mcp-offer-1",
          name: "Release Bot MCP",
          purpose: "Watch releases from MCP.",
        };
        const first = yield* callTool("bot_offer_create", args, boundScope);
        expect(first.isError).toBe(false);
        const firstResult = first.structuredContent as {
          readonly offered: boolean;
          readonly offerId: string;
          readonly state: string;
        };
        expect(firstResult.offered).toBe(true);
        expect(firstResult.state).toBe("open");
        expect(firstResult.offerId).toMatch(/^bot-offer:/);
        expect(writeCalls).toBe(1);
        expect(events).toHaveLength(1);
        const payload = events[0]?.payload as {
          readonly type?: string;
          readonly message?: string;
          readonly botOffer?: { readonly offerId?: string };
        };
        expect(payload.type).toBe("system_notice");
        expect(payload.botOffer?.offerId).toBe(firstResult.offerId);
        expect(payload.message).toContain("Nothing is created until you confirm it");
        // Sanity: the tool did not create a Bot.
        const botCount = yield* database.transaction(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM bots`,
          ),
        );
        expect(botCount[0]?.count).toBe(1);

        const replay = yield* callTool("bot_offer_create", args, boundScope);
        expect(replay.isError).toBe(false);
        expect((replay.structuredContent as { readonly offerId: string }).offerId).toBe(
          firstResult.offerId,
        );
        expect(writeCalls).toBe(1);

        const conflict = yield* callTool(
          "bot_offer_create",
          { ...args, name: "Different Name" },
          boundScope,
        );
        expect(conflict.isError).toBe(true);
        expect(declaredFailure(conflict)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });

        const missingTemplate = yield* callTool(
          "bot_offer_create",
          {
            clientRequestId: "mcp-offer-2",
            name: "Another Bot",
            purpose: "Do work.",
            templateId: "missing-template",
          },
          boundScope,
        );
        expect(missingTemplate.isError).toBe(true);
        expect(declaredFailure(missingTemplate)).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "invalid_request",
        });
      }).pipe(
        Effect.provide(
          layerHarness(stateDir, BotSchema.BOT_FULL_MIGRATIONS, {
            threadProjections: projections,
            offerEventSink: eventSink,
            offerProjectionStore: projectionStore,
          }),
        ),
      );
    }),
);

const readWorkerModelMetadata = (workerId: string) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql<{
          readonly payload_json: string;
          readonly outbox_payload_json: string | null;
        }>`
          SELECT w.payload_json, o.payload_json AS outbox_payload_json
          FROM bot_workers w
          LEFT JOIN bot_outbox_actions o ON o.action_id = w.outbox_action_id
          WHERE w.worker_id = ${workerId}
          LIMIT 1
        `,
      ),
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          worker: WorkerModelSelection.decodeWorkerDispatchPayload(row.payload_json),
          outbox:
            row.outbox_payload_json === null
              ? null
              : WorkerModelSelection.decodeWorkerDispatchPayload(row.outbox_payload_json),
        };
  });

const seedDispatchSetup = (input: {
  readonly botId: string;
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly workerDefaultModelSelection?: {
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
  } | null;
}) =>
  Effect.gen(function* () {
    const scope = threadScope(boundThreadId, boundProviderSessionId, input.instanceId);
    yield* seedBot(input.botId, 1, {
      workerDefaultModelSelection: input.workerDefaultModelSelection ?? null,
    });
    yield* bindSession({
      botId: input.botId,
      threadId: boundThreadId,
      providerSessionId: boundProviderSessionId,
      instanceId: input.instanceId,
    });
    const opened = yield* callTool("bot_chat_open", { kind: "home" }, scope);
    expect(opened.isError, JSON.stringify(declaredFailure(opened))).toBe(false);
    const chatId = (opened.structuredContent as { chat: { chatId: string } }).chat.chatId;
    const createdItem = yield* callTool(
      "bot_item_create",
      { clientRequestId: `${input.key}-item`, title: "Model selection item", chatId },
      scope,
    );
    expect(createdItem.isError).toBe(false);
    const itemId = (createdItem.structuredContent as { item: { itemId: string } }).item.itemId;
    return { scope, chatId, itemId };
  });

const workerModelRuns = (selection: {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly options?: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>;
}) => {
  const providerThreadId = "provider-thread:active-caller";
  const providerSessionId = "provider-session:active-caller";
  return {
    [String(boundThreadId)]: {
      runs: [
        {
          id: "run-active-caller",
          threadId: boundThreadId,
          ordinal: 1,
          providerInstanceId: selection.instanceId,
          modelSelection: selection,
          providerThreadId,
          userMessageId: "message-active-caller",
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: "2026-01-01T00:00:00.000Z",
          startedAt: "2026-01-01T00:00:00.000Z",
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      messages: [],
      providerThreads: [
        {
          id: providerThreadId,
          providerInstanceId: selection.instanceId,
          providerSessionId,
        },
      ],
    },
  };
};

it.effect(
  "bot_worker_dispatch inherits the unique active caller run's selection with options, then prefers a valid configured Worker default and explicit overrides",
  () => {
    const claudeInstance = ProviderInstanceId.make("claude-options");
    const codexInstance = providerInstanceId;
    const activeSelection = {
      instanceId: codexInstance,
      model: "codex-model",
      options: [{ id: "reasoningEffort", value: "high" as const }],
    };
    const configured = {
      instanceId: claudeInstance,
      model: "claude-model",
      options: [{ id: "reasoningEffort", value: "low" as const }],
    };
    const explicit = {
      instanceId: codexInstance,
      model: "codex-model",
      options: [{ id: "reasoningEffort", value: "low" as const }],
    };
    return withRuntimeDir(
      (_stateDir, runtime) =>
        Effect.gen(function* () {
          const botId = "bot-worker-inherit-run";
          const { scope, chatId, itemId } = yield* seedDispatchSetup({
            botId,
            key: "inherit-run",
            instanceId: codexInstance,
            workerDefaultModelSelection: null,
          });
          runtime.threadLaunches.splice(0);
          runtime.threadMessages.splice(0);
          const first = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "inherit-active-run",
              itemId,
              chatId,
              payload: { prompt: "Inherit caller model" },
            },
            scope,
          );
          expect(first.isError, JSON.stringify(declaredFailure(first))).toBe(false);
          expect(runtime.threadLaunches[0]?.modelSelection).toEqual(activeSelection);
          expect(runtime.threadMessages[0]?.modelSelection).toEqual(activeSelection);
          const firstContent = first.structuredContent as Record<string, unknown>;
          const metadata = yield* readWorkerModelMetadata(String(firstContent["workerId"]));
          expect(metadata?.worker.metadata?.requestedModelSelection).toBeNull();
          expect(metadata?.worker.metadata?.modelSelection).toEqual(activeSelection);
          expect(metadata?.outbox?.metadata?.modelSelection).toEqual(activeSelection);

          yield* setBotWorkerDefault(botId, configured);
          const defaulted = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "prefer-configured-default",
              itemId,
              chatId,
              payload: { prompt: "Use the Worker default" },
            },
            scope,
          );
          expect(defaulted.isError, JSON.stringify(declaredFailure(defaulted))).toBe(false);
          expect(runtime.threadLaunches[1]?.modelSelection).toEqual(configured);

          const explicitDispatch = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "explicit-wins",
              itemId,
              chatId,
              modelSelection: explicit,
              payload: { prompt: "Explicit model wins" },
            },
            scope,
          );
          expect(explicitDispatch.isError, JSON.stringify(declaredFailure(explicitDispatch))).toBe(
            false,
          );
          expect(runtime.threadLaunches[2]?.modelSelection).toEqual(explicit);
        }),
      { providers: workerModelProviders, threadProjections: workerModelRuns(activeSelection) },
    );
  },
);

it.effect(
  "bot_worker_dispatch fails a fresh launch with no unique active run and no configured Worker default, then honors explicit default and explicit reset",
  () =>
    withRuntimeDir(
      (_stateDir, runtime) =>
        Effect.gen(function* () {
          const instanceId = providerInstanceId;
          const botId = "bot-worker-missing-selection";
          const { scope, chatId, itemId } = yield* seedDispatchSetup({
            botId,
            key: "missing-selection",
            instanceId,
            workerDefaultModelSelection: null,
          });
          runtime.threadLaunches.splice(0);
          runtime.threadMessages.splice(0);
          const missing = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "missing-run-and-default",
              itemId,
              chatId,
              payload: { prompt: "Must fail clearly" },
            },
            scope,
          );
          expect(missing.isError).toBe(true);
          const failure = declaredFailure(missing);
          expect(failure).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
          expect(String(failure?.["message"])).toContain("no unique active run");
          expect(String(failure?.["message"])).toContain("no configured Worker default");
          expect(runtime.threadLaunches).toHaveLength(0);

          const selection = {
            instanceId,
            model: "codex-model",
            options: [{ id: "reasoningEffort", value: "high" as const }],
          };
          yield* setBotWorkerDefault(botId, selection);
          const configured = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "configured-default",
              itemId,
              chatId,
              payload: { prompt: "Configured default works" },
            },
            scope,
          );
          expect(configured.isError, JSON.stringify(declaredFailure(configured))).toBe(false);
          expect(runtime.threadLaunches[0]?.modelSelection).toEqual(selection);

          yield* setBotWorkerDefault(botId, null);
          const reset = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "reset-default-fails",
              itemId,
              chatId,
              payload: { prompt: "Reset means no default" },
            },
            scope,
          );
          expect(reset.isError).toBe(true);
          expect(declaredFailure(reset)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
        }),
      { providers: workerModelProviders },
    ),
);

it.effect(
  "bot_worker_dispatch freezes the resolved selection across a retry after defaults change and preserves an existing worker's model unless overridden",
  () =>
    withRuntimeDir(
      (_stateDir, runtime) =>
        Effect.gen(function* () {
          const instanceId = providerInstanceId;
          const botId = "bot-worker-freeze-model";
          const { scope, chatId, itemId } = yield* seedDispatchSetup({
            botId,
            key: "freeze-model",
            instanceId,
            workerDefaultModelSelection: null,
          });
          const initialSelection = {
            instanceId,
            model: "codex-model",
            options: [{ id: "reasoningEffort", value: "high" as const }],
          };
          const changedSelection = {
            instanceId,
            model: "codex-model",
            options: [{ id: "reasoningEffort", value: "low" as const }],
          };
          yield* setBotWorkerDefault(botId, initialSelection);
          runtime.threadLaunches.splice(0);
          runtime.threadMessages.splice(0);
          runtime.beforeSendToThread = () => Effect.die(new Error("simulated lost prompt reply"));

          const failed = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "freeze-retry",
              itemId,
              chatId,
              payload: { prompt: "Retry with the original model" },
            },
            scope,
          );
          expect(failed.isError).toBe(true);
          expect(declaredFailure(failed)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "orchestration_error",
          });
          expect(runtime.threadLaunches).toHaveLength(1);
          expect(runtime.threadLaunches[0]?.modelSelection).toEqual(initialSelection);

          yield* setBotWorkerDefault(botId, changedSelection);
          runtime.beforeSendToThread = undefined;
          const retried = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "freeze-retry",
              itemId,
              chatId,
              payload: { prompt: "Retry with the original model" },
            },
            scope,
          );
          expect(retried.isError, JSON.stringify(declaredFailure(retried))).toBe(false);
          expect(runtime.threadLaunches).toHaveLength(1);
          expect(runtime.threadMessages).toHaveLength(1);
          expect(runtime.threadMessages[0]?.modelSelection).toEqual(initialSelection);
          const retriedContent = retried.structuredContent as Record<string, unknown>;
          const metadata = yield* readWorkerModelMetadata(String(retriedContent["workerId"]));
          expect(metadata?.worker.metadata?.modelSelection).toEqual(initialSelection);
          expect(metadata?.outbox?.metadata?.modelSelection).toEqual(initialSelection);

          const workerThreadId = String(retriedContent["workerThreadId"]);
          const followUp = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "existing-worker-preserve",
              itemId,
              chatId,
              workerThreadId,
              payload: { prompt: "Continue with the worker's own model" },
            },
            scope,
          );
          expect(followUp.isError, JSON.stringify(declaredFailure(followUp))).toBe(false);
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          expect(runtime.threadLaunches).toHaveLength(1);
          expect(runtime.threadMessages).toHaveLength(2);
          expect(runtime.threadMessages[1]?.modelSelection).toBeUndefined();

          const overridden = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "existing-worker-override",
              itemId,
              chatId,
              workerThreadId,
              modelSelection: changedSelection,
              payload: { prompt: "Override the worker model explicitly" },
            },
            scope,
          );
          expect(overridden.isError, JSON.stringify(declaredFailure(overridden))).toBe(false);
          yield* BotRuntimeLayer.runBotBackgroundTick(environmentId);
          expect(runtime.threadMessages).toHaveLength(3);
          expect(runtime.threadMessages[2]?.modelSelection).toEqual(changedSelection);
        }),
      { providers: workerModelProviders },
    ),
);

it.effect(
  "bot_worker_dispatch fails a fresh launch when the configured Worker default names no available provider",
  () =>
    withRuntimeDir(
      (_stateDir, runtime) =>
        Effect.gen(function* () {
          const instanceId = providerInstanceId;
          const botId = "bot-worker-no-provider";
          const selection = {
            instanceId: ProviderInstanceId.make("disabled-provider"),
            model: "mock-model",
          };
          const { scope, chatId, itemId } = yield* seedDispatchSetup({
            botId,
            key: "no-provider",
            instanceId,
            workerDefaultModelSelection: selection,
          });
          runtime.threadLaunches.splice(0);
          const failed = yield* callTool(
            "bot_worker_dispatch",
            {
              clientRequestId: "no-provider-dispatch",
              itemId,
              chatId,
              payload: { prompt: "Must fail without a provider" },
            },
            scope,
          );
          expect(failed.isError).toBe(true);
          expect(declaredFailure(failed)).toMatchObject({
            _tag: "OrchestratorMcpFailure",
            code: "invalid_request",
          });
          expect(runtime.threadLaunches).toHaveLength(0);
        }),
      { providers: mcpTestProviders },
    ),
);
