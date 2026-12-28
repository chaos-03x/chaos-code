import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotOfferTemplateListResult } from "@t3tools/contracts/botMcp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as ProviderRegistryMock from "../../provider/testUtils/providerRegistryMock.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../mcp/McpToolAccess.testkit.ts";
import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRuntimeLayer from "../runtime/BotRuntimeLayer.ts";
import * as BotService from "../runtime/BotService.ts";

const environmentId = EnvironmentId.make("env-offer-template-tool");
const providerInstanceId = ProviderInstanceId.make("codex");
const boundThreadId = ThreadId.make("thread-offer-template-tool");
const boundProviderSessionId = "session-offer-template-tool";
const seededAt = "2026-12-01T00:00:00.000Z";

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

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "offer-template-tool-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "offer-template-tool-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const ownerMessage = {
  id: "message-owner-template-tool",
  role: "user",
  createdBy: "user",
  creationSource: "web",
  text: "Set up a separate Bot using a template.",
};

const scopeFor = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: boundProviderSessionId,
  thread: {
    threadId: boundThreadId,
    providerSessionId: boundProviderSessionId,
    providerInstanceId,
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
});

const layerRuntime = (stateDir: string) => {
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-bot-offer-template-tool-",
    environmentDescriptor: {
      environmentId,
      label: "Bot offer template tool",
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
  const threads = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const real = yield* ThreadManagementService.ThreadManagementService;
      return ThreadManagementService.ThreadManagementService.of({
        ...real,
        getThreadProjection: (threadId) =>
          threadId === boundThreadId
            ? Effect.succeed({
                ...McpToolAccessTestkit.idleThreadProjection(
                  McpToolAccessTestkit.liveThreadShell(threadId),
                ),
                runs: [
                  {
                    id: "run-offer-template-tool",
                    userMessageId: ownerMessage.id,
                    status: "running",
                  },
                ],
                messages: [ownerMessage],
              } as never)
            : real.getThreadProjection(threadId),
      });
    }),
  ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer));
  return McpHttpServer.layerBotToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(threads),
    Layer.provideMerge(runtime),
  );
};

const seedBoundBot = () =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO bots (bot_id, name, created_at, updated_at, active_epoch, status)
            VALUES ('bot-offer-tool', 'Planner', ${seededAt}, ${seededAt}, 1, 'active')
          `;
          yield* sql`
            INSERT INTO chats (
              chat_id, bot_id, kind, title, status, metadata_json, created_epoch, created_at, updated_at
            ) VALUES (
              'chat-offer-tool', 'bot-offer-tool', 'home', 'Home', 'open', '{}', 1,
              ${seededAt}, ${seededAt}
            )
          `;
          yield* sql`
            INSERT INTO chat_bindings (
              chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
              is_current, failure_json, created_at, updated_at
            ) VALUES (
              'chat-offer-tool', 1, 'bot-offer-tool', ${String(environmentId)},
              ${String(boundThreadId)}, 'ready', NULL, 1, NULL, ${seededAt}, ${seededAt}
            )
          `;
          yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
            botId: "bot-offer-tool",
            environmentId,
            threadId: boundThreadId,
            providerInstanceId,
            providerSessionId: boundProviderSessionId,
            bindingId: "chat:chat-offer-tool:g1",
            botEpoch: 1,
            roleKind: "conversation",
            controlVersion: 0,
          });
        }),
      ),
    );
  });

const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server.callTool({ name, arguments: args });
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

const cleanupStateDir = (stateDir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* BotRuntimeLayer.makeBotStateDirWritable(stateDir);
    yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.ignore);
  }).pipe(Effect.ignore);

it.live(
  "bot_offer_template_list works through the registered toolkit and stays inside a bound thread",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectory({ prefix: "t3-bot-offer-template-tool-" });
      return yield* Effect.gen(function* () {
        yield* seedBoundBot();
        const bots = yield* BotService.BotService;
        yield* bots.saveCustomTemplate({
          templateId: "personal-offer-template",
          name: "Personal Offer Template",
          description: "Summarizes personal offer work.",
          template: { skills: [], schedules: [], soul: "PRIVATE SOUL" },
        });

        const server = yield* McpServer.McpServer;
        expect(server.tools.map(({ tool }) => tool.name)).toContain("bot_offer_template_list");
        const onlyWithThread = yield* callTool(
          "bot_offer_template_list",
          {},
          {
            ...scopeFor(),
            thread: undefined,
          },
        ).pipe(Effect.exit);
        expect(Exit.isFailure(onlyWithThread)).toBe(true);
        const response = yield* callTool("bot_offer_template_list", {}, scopeFor());
        expect(response.isError).toBe(false);
        const result = response.structuredContent as BotOfferTemplateListResult;
        expect(result.botId).toBe("bot-offer-tool");
        expect(result.epoch).toBe(1);
        expect(result.templates.some((entry) => entry.templateId === "pr-review")).toBe(true);
        expect(
          result.templates.find((entry) => entry.templateId === "personal-offer-template"),
        ).toEqual({
          templateId: "personal-offer-template",
          name: "Personal Offer Template",
          line: "Summarizes personal offer work.",
        });
        expect(JSON.stringify(result)).not.toContain("PRIVATE SOUL");

        const outside = yield* callTool(
          "bot_offer_template_list",
          {},
          {
            ...scopeFor(),
            thread: undefined,
            client: {
              sessionId: "outside-client",
              label: "Outside client",
              access: "full-access",
            },
          },
        ).pipe(Effect.exit);
        expect(Exit.isFailure(outside)).toBe(true);
      }).pipe(
        Effect.provide(layerRuntime(stateDir).pipe(Layer.orDie)),
        Effect.ensuring(cleanupStateDir(stateDir)),
        Effect.provideService(Path.Path, path),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
