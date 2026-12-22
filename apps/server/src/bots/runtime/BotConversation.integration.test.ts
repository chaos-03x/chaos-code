import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer } from "effect/ai";

import { BOT_TEMPLATE_SKILL_TEXT } from "../catalog/botTemplateSkills.ts";
import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotConversationService from "./BotConversationService.ts";
import * as BotRuntimeLayer from "./BotRuntimeLayer.ts";
import * as BotService from "./BotService.ts";
import * as BotUpstreamHooks from "./BotUpstreamHooks.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProviderRegistryMock from "../../provider/testUtils/providerRegistryMock.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../mcp/McpToolAccess.testkit.ts";
import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";

const environmentId = EnvironmentId.make("env-bot-conversation");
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

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bot-conversation-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-conversation-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const threadScope = (
  threadId: ThreadId,
  providerSessionId: ProviderSessionId,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "bot-conversation-test",
  thread: {
    threadId,
    providerSessionId: String(providerSessionId),
    providerInstanceId,
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"] as const),
});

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

const layerConversationRuntime = (stateDir: string) => {
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-bot-conversation-",
    environmentDescriptor: {
      environmentId,
      label: "Bot conversation",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
    providerRegistry: ProviderRegistryMock.layer([provider]),
    settings: {
      providerInstances: {
        [providerInstanceId]: { driver: "codex", enabled: true, config: {} },
      },
    },
  });
  const runtime = BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false }).pipe(
    Layer.orDie,
    Layer.provideMerge(base),
  );
  const hooks = BotRuntimeLayer.layerBotUpstreamHooks.pipe(
    Layer.provide(runtime),
    Layer.provide(base),
  );
  const mcp = McpHttpServer.layerBotToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
    Layer.provide(runtime),
  );
  return Layer.mergeAll(runtime, hooks, mcp);
};

type ConversationServices = Layer.Success<ReturnType<typeof layerConversationRuntime>>;

const cleanupStateDir = (stateDir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
    yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
  }).pipe(Effect.ignore);

const withConversationRuntime = <A, E>(
  use: (stateDir: string) => Effect.Effect<A, E, ConversationServices>,
): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-conversation-" });
    return yield* use(stateDir).pipe(
      Effect.provide(layerConversationRuntime(stateDir).pipe(Layer.orDie)),
      Effect.ensuring(cleanupStateDir(stateDir)),
      Effect.provideService(Path.Path, path),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const bindingRows = (chatId: string) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    return yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly generation: number;
            readonly status: string;
            readonly is_current: number;
            readonly thread_id: string;
            readonly environment_id: string;
          }>`
          SELECT generation, status, is_current, thread_id, environment_id
          FROM chat_bindings
          WHERE chat_id = ${chatId}
          ORDER BY generation DESC
        `,
      ),
    );
  });

const botRow = (botId: string) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    const rows = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly default_time_zone: string | null;
            readonly kickoff_source: string | null;
            readonly kickoff_status: string | null;
            readonly template_id: string | null;
          }>`
          SELECT default_time_zone, kickoff_source, kickoff_status, template_id
          FROM bots
          WHERE bot_id = ${botId}
          LIMIT 1
        `,
      ),
    );
    return rows[0];
  });

const sessionBindingRows = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    return yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly bot_id: string;
            readonly binding_id: string;
            readonly status: string;
            readonly role_kind: string;
            readonly bot_epoch: number;
          }>`
          SELECT bot_id, binding_id, status, role_kind, bot_epoch
          FROM bot_session_bindings
          WHERE thread_id = ${threadId}
          ORDER BY created_at DESC
        `,
      ),
    );
  });

it.live("project-less bots.create opens a real native thread in the Scratch project", () =>
  withConversationRuntime(() =>
    Effect.gen(function* () {
      const conversation = yield* BotConversationService.BotConversationService;
      const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
      const threads = yield* ThreadManagementService.ThreadManagementService;

      const created = yield* conversation.createBot({
        name: "Blank projectless bot",
        timeZone: "UTC",
      });
      assert.deepStrictEqual(created.bot.projectBindings, []);
      assert.isNotNull(created.homeChat.threadId);
      assert.equal(created.homeChat.locationState, "ready");
      const homeThreadId = created.homeChat.threadId;
      if (homeThreadId === null) return;

      const rows = yield* bindingRows(created.homeChat.chat.chatId);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.status, "ready");
      assert.equal(rows[0]?.is_current, 1);
      assert.equal(rows[0]?.thread_id, String(homeThreadId));
      assert.equal(rows[0]?.environment_id, String(environmentId));

      const scratch = yield* folders.ensureScratchProject;
      const projection = yield* threads.getThreadProjection(homeThreadId);
      assert.equal(projection.thread.projectId, scratch.projectId);
      assert.equal(projection.thread.title, "Blank projectless bot");
    }),
  ),
);

it.live("template creation seeds files, schedules, time zone and a native thread together", () =>
  withConversationRuntime(() =>
    Effect.gen(function* () {
      const conversation = yield* BotConversationService.BotConversationService;
      const bots = yield* BotService.BotService;
      const repository = yield* BotRepository.BotRepository;

      const created = yield* conversation.createBot({
        templateId: "dependency-updates",
        name: "Dependency bot",
        timeZone: "Asia/Shanghai",
        goal: "Keep dependencies current",
        soulContent: "# Soul\nShip careful dependency updates.",
      });
      assert.isNotNull(created.homeChat.threadId);
      assert.equal(created.homeChat.locationState, "ready");

      const row = yield* botRow(created.bot.botId);
      assert.equal(row?.default_time_zone, "Asia/Shanghai");
      assert.equal(row?.kickoff_source, "template");
      assert.equal(row?.kickoff_status, "pending");
      assert.equal(row?.template_id, "dependency-updates");
      assert.equal(
        (yield* bots.readHomeFile(created.bot.botId, "SOUL.md")).content,
        "# Soul\nShip careful dependency updates.",
      );
      assert.equal(
        (yield* repository.readHomeFile(created.bot.botId, "skills/dependency-upgrade/SKILL.md"))
          .content,
        BOT_TEMPLATE_SKILL_TEXT["dependency-upgrade"],
      );
      const automations = yield* repository.listAutomations(created.bot.botId);
      assert.equal(automations.length, 1);
      assert.isFalse(automations[0]?.enabled);
      assert.equal(automations[0]?.status, "paused");
      assert.equal(created.homeChat.chat.metadata["goal"], "Keep dependencies current");
    }),
  ),
);

it.live(
  "runtime MCP identity and turn context issue a binding, write memory and inject the bot home",
  () =>
    withConversationRuntime((stateDir) =>
      Effect.gen(function* () {
        const conversation = yield* BotConversationService.BotConversationService;
        const bots = yield* BotService.BotService;
        const identity = yield* BotUpstreamHooks.BotMcpIdentityHook;
        const turnContext = yield* BotUpstreamHooks.BotTurnContextHook;
        const snapshot = yield* BotHomeSnapshot.BotHomeSnapshot;

        const created = yield* conversation.createBot({
          name: "Memory bot",
          soulContent: "# Soul\nRemember the acceptance number.",
        });
        const homeThreadId = created.homeChat.threadId;
        if (homeThreadId === null) return;
        const providerSessionId = ProviderSessionId.make(`session-${created.bot.botId}`);

        yield* identity.onSessionPrepared({
          threadId: homeThreadId,
          providerInstanceId,
          providerSessionId,
        });
        const bindings = yield* sessionBindingRows(homeThreadId);
        assert.equal(bindings.length, 1);
        assert.equal(bindings[0]?.status, "active");
        assert.equal(bindings[0]?.role_kind, "conversation");
        assert.equal(bindings[0]?.binding_id, `chat:${created.homeChat.chat.chatId}:g1`);

        const written = yield* callTool(
          "bot_memory_write",
          {
            clientRequestId: "memory-write-1",
            path: "MEMORY.md",
            content: "The acceptance number is 47.",
          },
          threadScope(homeThreadId, providerSessionId),
        );
        assert.isFalse(written.isError, JSON.stringify(written.content[0] ?? {}));
        assert.equal(
          (yield* bots.readHomeFile(created.bot.botId, "MEMORY.md")).content,
          "The acceptance number is 47.",
        );
        const synced = yield* snapshot.readFile(created.bot.botId, "MEMORY.md");
        assert.isTrue(Option.isSome(synced));
        assert.equal(Option.getOrUndefined(synced)?.content, "The acceptance number is 47.");

        const injected = yield* turnContext.resolveTurnContext({
          threadId: homeThreadId,
          runId: RunId.make("run-first"),
          providerInstanceId,
          providerSessionId,
          providerThreadId: ProviderThreadId.make("provider-thread-first"),
          isFreshSession: true,
        });
        assert.isString(injected);
        if (injected === null) return;
        assert.include(injected, "Memory bot");
        assert.include(injected, "## SOUL.md");
        assert.include(injected, "## MEMORY.md");
        assert.include(injected, "The acceptance number is 47.");
        assert.include(injected, "Bot Home files");
        assert.include(injected, "read-only copy of Bot Home");
        assert.include(
          injected,
          (yield* Path.Path).join(stateDir, "runtime-home", created.bot.botId),
        );
        assert.equal((yield* botRow(created.bot.botId))?.kickoff_status, "delivered");

        const delta = yield* turnContext.resolveTurnContext({
          threadId: homeThreadId,
          runId: RunId.make("run-second"),
          providerInstanceId,
          providerSessionId,
          providerThreadId: ProviderThreadId.make("provider-thread-first"),
          isFreshSession: false,
        });
        assert.isNull(delta);
      }),
    ),
);

it.live("a user message on the Home conversation thread never takes over the thread", () =>
  withConversationRuntime(() =>
    Effect.gen(function* () {
      const conversation = yield* BotConversationService.BotConversationService;
      const control = yield* ThreadControlStore.ThreadControlStore;
      const database = yield* BotDatabase.BotDatabase;

      const created = yield* conversation.createBot({ name: "Conversation bot" });
      const homeThreadId = created.homeChat.threadId;
      if (homeThreadId === null) return;

      const taken = yield* control.takeOverByUser(environmentId, homeThreadId);
      assert.equal(taken.state, "user_owned");
      assert.equal(taken.controlVersion, 0);
      const role = yield* conversation.resolveThreadRole(environmentId, homeThreadId);
      assert.equal(role.kind, "conversation");
      const rows = yield* database.transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM bot_thread_control
              WHERE environment_id = ${environmentId} AND thread_id = ${homeThreadId}
            `,
        ),
      );
      assert.equal(Number(rows[0]?.count ?? 0), 0);
    }),
  ),
);

it.live(
  "home reset prepares the new thread before swapping and keeps the old thread readable",
  () =>
    withConversationRuntime(() =>
      Effect.gen(function* () {
        const conversation = yield* BotConversationService.BotConversationService;
        const repository = yield* BotRepository.BotRepository;
        const threads = yield* ThreadManagementService.ThreadManagementService;

        const created = yield* conversation.createBot({ name: "Reset bot" });
        const oldChat = created.homeChat;
        const oldThreadId = oldChat.threadId;
        if (oldThreadId === null) return;

        const reset = yield* conversation.resetHomeChat({ botId: created.bot.botId });
        assert.notEqual(reset.homeChat.chat.chatId, oldChat.chat.chatId);
        assert.isNotNull(reset.homeChat.threadId);
        assert.notEqual(reset.homeChat.threadId, oldThreadId);
        assert.equal(reset.homeChat.locationState, "ready");

        const chats = yield* repository.listChats(created.bot.botId);
        const archived = chats.find((chat) => chat.chatId === oldChat.chat.chatId);
        assert.equal(archived?.status, "archived");
        const oldLocation = yield* conversation.getChatLocation(oldChat.chat.chatId);
        assert.isTrue(Option.isSome(oldLocation));
        const location = Option.getOrUndefined(oldLocation);
        if (location?.state !== "closed") return;
        assert.equal(location.lastRef?.threadId, oldThreadId);
        const listed = yield* conversation.listChatsWithLocations(created.bot.botId);
        const oldView = listed.find((view) => view.chat.chatId === oldChat.chat.chatId);
        assert.equal(oldView?.threadId, oldThreadId);
        assert.equal(oldView?.locationState, "closed");

        const oldBindings = yield* bindingRows(oldChat.chat.chatId);
        assert.equal(oldBindings[0]?.status, "superseded");
        assert.equal(oldBindings[0]?.is_current, 0);
        const newBindings = yield* bindingRows(reset.homeChat.chat.chatId);
        assert.equal(newBindings[0]?.status, "ready");
        assert.equal(newBindings[0]?.is_current, 1);
        // The archived chat still points at its live native thread.
        const oldProjection = yield* threads.getThreadProjection(oldThreadId);
        assert.equal(oldProjection.thread.id, oldThreadId);
      }),
    ),
);

it.live("reopening the database resolves the same home chat and thread without relaunching", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-conversation-restart-" });
    const first = yield* Effect.scoped(
      Effect.gen(function* () {
        const conversation = yield* BotConversationService.BotConversationService;
        const created = yield* conversation.createBot({ name: "Restart bot" });
        return {
          botId: created.bot.botId,
          chatId: created.homeChat.chat.chatId,
          threadId: created.homeChat.threadId,
        };
      }).pipe(
        Effect.provide(
          BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false }).pipe(
            Layer.orDie,
            Layer.provideMerge(
              McpToolkitSupport.makeMcpTestBaseLayer({
                prefix: "t3-bot-conversation-restart-",
                providerRegistry: ProviderRegistryMock.layer([provider]),
                settings: {
                  providerInstances: {
                    [providerInstanceId]: { driver: "codex", enabled: true, config: {} },
                  },
                },
              }),
            ),
          ),
        ),
      ),
    );
    assert.isNotNull(first.threadId);
    if (first.threadId === null) return;

    yield* Effect.scoped(
      Effect.gen(function* () {
        const conversation = yield* BotConversationService.BotConversationService;
        const opened = yield* conversation.openHomeChat(first.botId);
        assert.equal(opened.chat.chatId, first.chatId);
        assert.equal(opened.threadId, first.threadId);
        assert.equal(opened.locationState, "ready");
      }).pipe(
        Effect.provide(
          BotRuntimeLayer.layerWithOptions({ stateDir, disabled: false }).pipe(
            Layer.orDie,
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    );
    yield* cleanupStateDir(stateDir);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("ordinary T3 threads stay outside bot identity and turn context", () =>
  withConversationRuntime(() =>
    Effect.gen(function* () {
      const identity = yield* BotUpstreamHooks.BotMcpIdentityHook;
      const turnContext = yield* BotUpstreamHooks.BotTurnContextHook;
      const conversation = yield* BotConversationService.BotConversationService;
      const ordinaryThreadId = ThreadId.make("thread-ordinary");
      const providerSessionId = ProviderSessionId.make("session-ordinary");

      const valid = yield* identity.isSessionBindingValid({
        threadId: ordinaryThreadId,
        providerInstanceId,
        providerSessionId,
      });
      assert.isTrue(valid);
      yield* identity.onSessionPrepared({
        threadId: ordinaryThreadId,
        providerInstanceId,
        providerSessionId,
      });
      assert.equal((yield* sessionBindingRows(ordinaryThreadId)).length, 0);
      const injected = yield* turnContext.resolveTurnContext({
        threadId: ordinaryThreadId,
        runId: RunId.make("run-ordinary"),
        providerInstanceId,
        providerSessionId,
        providerThreadId: ProviderThreadId.make("provider-thread-ordinary"),
        isFreshSession: true,
      });
      assert.isNull(injected);
      const role = yield* conversation.resolveThreadRole(environmentId, ordinaryThreadId);
      assert.equal(role.kind, "ordinary");
    }),
  ),
);
