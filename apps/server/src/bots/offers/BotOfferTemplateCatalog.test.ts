import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  BOT_OFFER_TEMPLATE_LIST_MAX,
  BOT_OFFER_TEMPLATE_NAME_MAX_LENGTH,
  BOT_OFFER_TEMPLATE_SUMMARY_MAX_LENGTH,
  type BotOfferTemplateListResult,
  type BotSessionBinding,
} from "@t3tools/contracts/botMcp";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotMcpService from "../mcp/BotMcpService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotSchema from "../store/BotSchema.ts";
import { BOT_TEMPLATES } from "../catalog/botTemplates.ts";
import * as BotOfferTemplateCatalog from "./BotOfferTemplateCatalog.ts";

const environmentId = EnvironmentId.make("env-offer-templates");
const providerInstanceId = ProviderInstanceId.make("codex");
const threadId = ThreadId.make("thread-offer-templates");
const providerSessionId = "session-offer-templates";
const seededAt = "2026-12-01T00:00:00.000Z";

const makeLayer = () => {
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const database = BotPersistence.layerBotDatabaseFromSqlClient({
    stateDir: "/tmp/bot-offer-template-catalog-test",
    dbPath: ":memory:",
    migrations: BotSchema.BOT_FULL_MIGRATIONS,
  }).pipe(Layer.provideMerge(sqlite));
  const repository = BotRepository.layer.pipe(Layer.provideMerge(database));
  return BotService.layer.pipe(Layer.provideMerge(repository));
};

const scopeFor = (
  overrides: Partial<McpInvocationContext.McpInvocationScope> = {},
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: providerSessionId,
  thread: { threadId, providerSessionId, providerInstanceId },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
  ...overrides,
});

const bindingFor = (epoch = 1): BotSessionBinding => ({
  botId: "bot-1",
  environmentId,
  threadId,
  providerInstanceId,
  providerSessionId,
  epoch,
});

interface SeedOptions {
  readonly chatId?: string;
  readonly chatKind?: "home" | "side" | "external" | "group" | "automation";
  readonly chatStatus?: string;
  readonly metadataJson?: string;
  readonly roleKind?: "conversation" | "work";
  readonly sessionMode?: "look_around" | "reply_only";
  readonly botStatus?: string;
  readonly homeMachineId?: string;
  readonly revoked?: boolean;
}

const resetState = () =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* sql`DELETE FROM bot_coordinator_state`;
          yield* sql`DELETE FROM bot_thread_control`;
          yield* sql`DELETE FROM bot_session_bindings`;
          yield* sql`DELETE FROM chat_bindings`;
          yield* sql`DELETE FROM chats`;
          yield* sql`DELETE FROM bots`;
        }),
      ),
    );
  });

const seedBoundBot = (options: SeedOptions = {}) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const chatId = options.chatId ?? "chat-1";
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO bots (bot_id, name, created_at, updated_at, active_epoch, status)
            VALUES ('bot-1', 'Planner', ${seededAt}, ${seededAt}, 1, ${options.botStatus ?? "active"})
          `;
          yield* sql`
            INSERT INTO chats (
              chat_id, bot_id, kind, title, status, metadata_json, created_epoch, created_at, updated_at
            ) VALUES (
              ${chatId}, 'bot-1', ${options.chatKind ?? "home"}, 'Home',
              ${options.chatStatus ?? "open"}, ${options.metadataJson ?? "{}"}, 1,
              ${seededAt}, ${seededAt}
            )
          `;
          yield* sql`
            INSERT INTO chat_bindings (
              chat_id, generation, bot_id, environment_id, thread_id, status, operation_id,
              is_current, failure_json, created_at, updated_at
            ) VALUES (
              ${chatId}, 1, 'bot-1', ${String(environmentId)}, ${String(threadId)}, 'ready',
              NULL, 1, NULL, ${seededAt}, ${seededAt}
            )
          `;
          yield* BotMcpService.issueBotSessionBindingWithSql(sql, {
            botId: "bot-1",
            environmentId,
            threadId,
            providerInstanceId,
            providerSessionId,
            bindingId: `chat:${chatId}:g1`,
            botEpoch: 1,
            roleKind: options.roleKind ?? "conversation",
            controlVersion: 0,
            ...(options.sessionMode === undefined ? {} : { sessionMode: options.sessionMode }),
          });
          if (options.homeMachineId !== undefined) {
            yield* sql`
              INSERT INTO bot_coordinator_state (
                bot_id, active_machine_id, active_epoch, status, updated_at, home_machine_id
              ) VALUES (
                'bot-1', ${String(environmentId)}, 1, 'active', ${seededAt},
                ${options.homeMachineId}
              )
            `;
          }
          if (options.revoked === true) {
            yield* sql`
              UPDATE bot_session_bindings
              SET status = 'revoked'
              WHERE bot_id = 'bot-1'
            `;
          }
        }),
      ),
    );
  });

const ownerMessage = {
  id: "message-owner-1",
  role: "user",
  createdBy: "user",
  creationSource: "web",
  text: "Set up a separate release bot using a template.",
};

const projectionService = (
  message: Record<string, unknown> = ownerMessage,
  runStatus = "running",
  shellLinkOrigin?: {
    readonly sessionId: string;
    readonly label: string;
    readonly access?: "read-only" | "auto-accept-edits" | "auto" | "full-access";
  },
): ThreadManagementService.ThreadManagementService["Service"] =>
  ({
    getThreadProjection: () =>
      Effect.succeed({
        runs: [{ id: "run-1", userMessageId: message["id"], status: runStatus }],
        messages: [message],
      }),
    getThreadShell: () =>
      Effect.succeed({
        id: threadId,
        deletedAt: null,
        ...(shellLinkOrigin === undefined ? {} : { linkOrigin: shellLinkOrigin }),
      }),
  }) as unknown as ThreadManagementService.ThreadManagementService["Service"];

const callList = (options?: {
  readonly scope?: McpInvocationContext.McpInvocationScope;
  readonly request?: Parameters<typeof BotOfferTemplateCatalog.listBotOfferTemplates>[0]["request"];
  readonly binding?: BotSessionBinding;
  readonly threadManagement?: ThreadManagementService.ThreadManagementService["Service"] | null;
}) =>
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const bots = yield* BotService.BotService;
    const threadManagement =
      options?.threadManagement === undefined
        ? projectionService()
        : options.threadManagement === null
          ? undefined
          : options.threadManagement;
    return yield* BotOfferTemplateCatalog.listBotOfferTemplates({
      scope: options?.scope ?? scopeFor(),
      request: options?.request ?? {},
      binding: options?.binding ?? bindingFor(),
      database,
      bots,
      threadManagement,
    });
  });

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);

const expectFailureCode = <R, E>(
  effect: Effect.Effect<unknown, E, R>,
  expectedCode: OrchestratorMcpFailure["code"],
): Effect.Effect<void, never, R> =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(effect);
    expect(Exit.isFailure(exit)).toBe(true);
    if (!Exit.isFailure(exit)) return;
    const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
    expect(isOrchestratorMcpFailure(error), String(error)).toBe(true);
    if (isOrchestratorMcpFailure(error)) expect(error.code).toBe(expectedCode);
  });

const customRecord = (input: {
  readonly templateId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly template?: unknown;
}): BotRepository.CustomTemplateRecord => ({
  templateId: input.templateId,
  name: input.name,
  description: input.description ?? null,
  category: null,
  mascot: null,
  template: input.template ?? { skills: [], schedules: [] },
  createdAt: seededAt,
  updatedAt: seededAt,
});

describe("BotOfferTemplateCatalog", () => {
  it.effect(
    "compacts built-in and valid personal templates, drops invalid or shadowed entries, and bounds fields and count",
    () =>
      Effect.gen(function* () {
        const secrets = ["PRIVATE SOUL", "PRIVATE MEMORY", "credential-token", "enabledByDefault"];
        const catalog = yield* BotOfferTemplateCatalog.buildBotOfferTemplateCatalog({
          templates: BOT_TEMPLATES,
          customTemplates: [
            customRecord({
              templateId: "valid-custom",
              name: "  Custom\nTemplate  ",
              description: `  Handles\n  custom work ${"x".repeat(BOT_OFFER_TEMPLATE_SUMMARY_MAX_LENGTH + 50)}`,
              template: {
                soul: "PRIVATE SOUL",
                memory: "PRIVATE MEMORY",
                setup: { token: "credential-token" },
                schedules: [
                  {
                    id: "weekly",
                    when: "Mondays",
                    what: "Weekly report",
                    rrule: "0 9 * * 1",
                    prompt: "credential-token",
                    enabledByDefault: false,
                  },
                ],
                skills: [],
              },
            }),
            customRecord({
              templateId: "invalid-custom",
              name: "Invalid Custom",
              template: { skills: ["definitely-not-a-skill"] },
            }),
            customRecord({
              templateId: "release",
              name: "Shadowed Release",
              description: "Should not replace the built-in release template.",
              template: { skills: [] },
            }),
            customRecord({
              templateId: "long-name",
              name: "N".repeat(BOT_OFFER_TEMPLATE_NAME_MAX_LENGTH + 20),
              description: "Long name is still compact.",
              template: { skills: [] },
            }),
          ],
        });

        const custom = catalog.templates.filter((entry) => entry.templateId === "valid-custom");
        expect(custom).toHaveLength(1);
        expect(custom[0]?.name).toBe("Custom Template");
        expect(custom[0]?.line.startsWith("Handles custom work x")).toBe(true);
        expect(custom[0]?.line.length).toBeLessThanOrEqual(BOT_OFFER_TEMPLATE_SUMMARY_MAX_LENGTH);
        expect(catalog.templates.some((entry) => entry.templateId === "invalid-custom")).toBe(
          false,
        );
        const release = catalog.templates.find((entry) => entry.templateId === "release");
        expect(release?.name).toBe("Release readiness");
        const longName = catalog.templates.find((entry) => entry.templateId === "long-name");
        expect(longName?.name.length).toBeLessThanOrEqual(BOT_OFFER_TEMPLATE_NAME_MAX_LENGTH);
        expect(JSON.stringify(catalog)).not.toContain("\n");
        for (const secret of secrets) expect(JSON.stringify(catalog)).not.toContain(secret);
        expect(catalog.templatesTruncated).toBe(false);
        for (const entry of catalog.templates) {
          expect(Object.keys(entry).toSorted()).toEqual(["line", "name", "templateId"]);
        }

        const bounded = yield* BotOfferTemplateCatalog.buildBotOfferTemplateCatalog({
          templates: Array.from({ length: BOT_OFFER_TEMPLATE_LIST_MAX + 3 }, (_, index) => ({
            id: `builtin-${index}`,
            name: `Builtin ${index}`,
            line: `Built-in summary ${index}`,
          })),
          customTemplates: [
            customRecord({
              templateId: "eligible-after-cap",
              name: "Eligible After Cap",
              description: "Still marks truncation.",
              template: { skills: [] },
            }),
          ],
        });
        expect(bounded.templates).toHaveLength(BOT_OFFER_TEMPLATE_LIST_MAX);
        expect(bounded.templatesTruncated).toBe(true);
        expect(bounded.templates.some((entry) => entry.templateId === "eligible-after-cap")).toBe(
          false,
        );
      }),
  );

  it.effect(
    "lists only compact built-ins and eligible personal templates for an owner-directed Home run",
    () =>
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        yield* bots.saveCustomTemplate({
          templateId: "valid-custom",
          name: "Valid Custom",
          description: "Does custom work.\nSecond line.",
          template: {
            soul: "PRIVATE SOUL",
            memory: "PRIVATE MEMORY",
            setup: { token: "credential-token" },
            skills: [],
            schedules: [],
          },
        });
        yield* bots.saveCustomTemplate({
          templateId: "invalid-custom",
          name: "Invalid Custom",
          description: "Invalid templates are ineligible.",
          template: { skills: ["definitely-not-a-skill"] },
        });
        yield* bots.saveCustomTemplate({
          templateId: "release",
          name: "Shadowed Release",
          description: "A personal template shadowed by the built-in id.",
          template: { skills: [] },
        });
        yield* seedBoundBot();

        const result = yield* callList();
        const typed: BotOfferTemplateListResult = result;
        expect(typed.botId).toBe("bot-1");
        expect(typed.epoch).toBe(1);
        expect(typed.templatesTruncated).toBe(false);
        expect(typed.templates.some((entry) => entry.templateId === "pr-review")).toBe(true);
        const custom = typed.templates.find((entry) => entry.templateId === "valid-custom");
        expect(custom).toEqual({
          templateId: "valid-custom",
          name: "Valid Custom",
          line: "Does custom work. Second line.",
        });
        expect(typed.templates.some((entry) => entry.templateId === "invalid-custom")).toBe(false);
        const release = typed.templates.find((entry) => entry.templateId === "release");
        expect(release?.name).toBe("Release readiness");
        const json = JSON.stringify(typed);
        for (const secret of ["PRIVATE SOUL", "PRIVATE MEMORY", "credential-token"]) {
          expect(json).not.toContain(secret);
        }
        const database = yield* BotPersistence.BotDatabase;
        const counts = yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              const customTemplates = yield* sql<{ readonly count: number }>`
                SELECT COUNT(*) AS count FROM custom_templates
              `;
              const automations = yield* sql<{ readonly count: number }>`
                SELECT COUNT(*) AS count FROM automations
              `;
              return {
                customTemplates: Number(customTemplates[0]?.count ?? 0),
                automations: Number(automations[0]?.count ?? 0),
              };
            }),
          ),
        );
        expect(counts).toEqual({ customTemplates: 3, automations: 0 });
      }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("allows a current owner-directed open side chat just like bot_offer_create", () =>
    Effect.gen(function* () {
      yield* seedBoundBot({ chatId: "chat-side", chatKind: "side" });
      const result = yield* callList();
      expect(result.botId).toBe("bot-1");
      expect(result.templates.length).toBeGreaterThan(0);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect(
    "rejects stale claims and bindings, workers, non-owner runs, non-private chats, read-only sessions and non-Home machines",
    () =>
      Effect.gen(function* () {
        yield* seedBoundBot();
        yield* expectFailureCode(callList({ request: { botId: "other-bot" } }), "invalid_request");
        yield* expectFailureCode(callList({ request: { expectedEpoch: 2 } }), "invalid_request");
        yield* expectFailureCode(
          callList({ scope: scopeFor({ capabilities: new Set() }) }),
          "capability_denied",
        );
        yield* expectFailureCode(
          callList({
            scope: scopeFor({ thread: undefined }),
          }),
          "thread_credential_required",
        );
        yield* expectFailureCode(
          callList({
            scope: scopeFor({
              client: {
                sessionId: "link-session",
                label: "Remote machine",
                access: "read-only",
                linked: true,
              },
            }),
          }),
          "capability_denied",
        );
        yield* expectFailureCode(
          callList({
            threadManagement: projectionService(ownerMessage, "running", {
              sessionId: "link-session",
              label: "Remote machine",
              access: "read-only",
            }),
          }),
          "capability_denied",
        );
        yield* expectFailureCode(callList({ threadManagement: null }), "capability_unavailable");

        for (const forbidden of [
          { ...ownerMessage, id: "bot-automation-message:run-1", createdBy: "agent" },
          { ...ownerMessage, id: "bot-connector-message:telegram:acct:1", createdBy: "agent" },
          { ...ownerMessage, id: "outbox-message:first-greeting:bot-1", createdBy: "agent" },
          { ...ownerMessage, createdBy: "agent", creationSource: "mcp" },
          { ...ownerMessage, scheduledTaskId: "task-1" },
          { ...ownerMessage, senderThreadId: "thread-other" },
          { ...ownerMessage, text: "/review this" },
        ]) {
          yield* expectFailureCode(
            callList({ threadManagement: projectionService(forbidden) }),
            "capability_denied",
          );
        }
        yield* expectFailureCode(
          callList({ threadManagement: projectionService(ownerMessage, "completed") }),
          "capability_denied",
        );

        for (const seed of [
          { roleKind: "work" as const },
          { chatKind: "external" as const },
          { chatKind: "group" as const },
          { chatStatus: "closed" },
          { metadataJson: '{"proactiveKind":"look_around"}' },
          { metadataJson: '{"hidden":true}' },
          { metadataJson: '{"sessionMode":"look_around"}' },
          { sessionMode: "look_around" as const },
          { sessionMode: "reply_only" as const },
          { botStatus: "paused" },
          { homeMachineId: "other-machine" },
        ]) {
          yield* resetState();
          yield* seedBoundBot(seed);
          yield* expectFailureCode(callList(), "capability_denied");
        }

        yield* resetState();
        yield* seedBoundBot({ revoked: true });
        yield* expectFailureCode(callList(), "capability_denied");
      }).pipe(Effect.provide(makeLayer())),
  );
});
