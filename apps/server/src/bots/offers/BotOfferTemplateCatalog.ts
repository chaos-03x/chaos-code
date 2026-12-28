import {
  BOT_OFFER_TEMPLATE_LIST_MAX,
  BOT_OFFER_TEMPLATE_NAME_MAX_LENGTH,
  BOT_OFFER_TEMPLATE_SUMMARY_MAX_LENGTH,
  BotOfferTemplateId,
  type BotOfferTemplateListInput,
  type BotOfferTemplateListResult,
  type BotOfferTemplateSummary,
  type BotSessionBinding,
} from "@t3tools/contracts/botMcp";
import {
  linkOriginIsFenced,
  type OrchestrationV2LinkOrigin,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotHomeWriterGuard from "../store/BotHomeWriterGuard.ts";

const capabilityDenied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const invalidRequest = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const capabilityUnavailable = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_unavailable", message });

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);
const isBotOfferTemplateId = Schema.is(BotOfferTemplateId);

const mapTemplateFailure = (error: unknown): OrchestratorMcpFailure =>
  isOrchestratorMcpFailure(error)
    ? error
    : new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "Could not read Bot templates from this Bot's Home.",
      });

const parseJsonObject = (value: string): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Readonly<Record<string, unknown>>)
      : {};
  } catch {
    return {};
  }
};

const normalizeOneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

const truncateOneLine = (value: string, maxLength: number): string => {
  const normalized = normalizeOneLine(value);
  if (normalized.length <= maxLength) return normalized;
  let end = Math.max(0, maxLength - 1);
  const code = normalized.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${normalized.slice(0, end).trimEnd()}…`;
};

export interface BotOfferTemplateCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly line: string;
}

export interface BuildBotOfferTemplateCatalogInput {
  readonly templates: ReadonlyArray<BotOfferTemplateCatalogEntry>;
  readonly customTemplates: ReadonlyArray<BotRepository.CustomTemplateRecord>;
}

export interface BuiltBotOfferTemplateCatalog {
  readonly templates: ReadonlyArray<BotOfferTemplateSummary>;
  readonly templatesTruncated: boolean;
}

/**
 * Bounded, compact discovery data only: exact ids, names and one-line summaries. Personal templates
 * must pass the same offer-template validation used by `bot_offer_create`; shadowed ids are skipped.
 */
export const buildBotOfferTemplateCatalog = Effect.fn("BotOfferTemplateCatalog.build")(function* (
  input: BuildBotOfferTemplateCatalogInput,
) {
  const templates: Array<BotOfferTemplateSummary> = [];
  const seen = new Set<string>();
  let truncated = false;

  const add = (entry: BotOfferTemplateSummary) => {
    if (seen.has(entry.templateId)) return;
    seen.add(entry.templateId);
    if (templates.length >= BOT_OFFER_TEMPLATE_LIST_MAX) {
      truncated = true;
      return;
    }
    templates.push(entry);
  };

  for (const template of input.templates) {
    const templateId = template.id.trim();
    const name = truncateOneLine(template.name, BOT_OFFER_TEMPLATE_NAME_MAX_LENGTH);
    if (templateId.length === 0 || name.length === 0) continue;
    if (!isBotOfferTemplateId(templateId)) continue;
    add({
      templateId: BotOfferTemplateId.make(templateId),
      name,
      line: truncateOneLine(template.line, BOT_OFFER_TEMPLATE_SUMMARY_MAX_LENGTH),
    });
  }

  for (const record of input.customTemplates) {
    const templateId = record.templateId;
    if (templateId.length === 0 || templateId.length > 256 || templateId.trim() !== templateId) {
      continue;
    }
    if (seen.has(templateId) || input.templates.some((template) => template.id === templateId)) {
      continue;
    }
    const name = truncateOneLine(record.name, BOT_OFFER_TEMPLATE_NAME_MAX_LENGTH);
    if (name.length === 0) continue;
    const inspection = yield* BotService.inspectBotOfferTemplate({
      templateId,
      customTemplate: record,
    }).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catchTags({
        BotValidationError: () => Effect.succeed({ ok: false as const }),
      }),
      Effect.mapError(mapTemplateFailure),
    );
    if (!inspection.ok || inspection.value === null) continue;
    add({
      templateId: BotOfferTemplateId.make(inspection.value.templateId),
      name,
      line: truncateOneLine(inspection.value.line, BOT_OFFER_TEMPLATE_SUMMARY_MAX_LENGTH),
    });
  }

  return {
    templates,
    templatesTruncated: truncated,
  } satisfies BuiltBotOfferTemplateCatalog;
});

export interface OfferRunMessageLike {
  readonly id?: unknown;
  readonly role?: unknown;
  readonly createdBy?: unknown;
  readonly creationSource?: unknown;
  readonly text?: unknown;
  readonly scheduledTaskId?: unknown;
  readonly notification?: unknown;
  readonly delegatedCompletion?: unknown;
  readonly senderThreadId?: unknown;
  readonly linkedSender?: unknown;
}

const BOT_OFFER_NON_OWNER_MESSAGE_PREFIXES = [
  "bot-automation-message:",
  "bot-connector-message:",
  "bot-group-turn-message:",
  "bot-look-around-message:",
  "bot-tidy-up-message:",
  "outbox-message:",
] as const;

/** Same owner-directed run test as `bot_offer_create`, shared here without opening a write path. */
export const isOwnerDirectedBotOfferMessage = (
  message: OfferRunMessageLike | undefined,
): boolean => {
  if (message === undefined) return false;
  if (message.role !== "user" || message.createdBy !== "user") return false;
  if (message.scheduledTaskId !== undefined && message.scheduledTaskId !== null) return false;
  if (message.notification !== undefined && message.notification !== null) return false;
  if (message.delegatedCompletion !== undefined && message.delegatedCompletion !== null) {
    return false;
  }
  if (message.senderThreadId !== undefined || message.linkedSender !== undefined) return false;
  if (message.creationSource === "mcp" || message.creationSource === "provider") return false;
  const id = typeof message.id === "string" ? message.id : String(message.id ?? "");
  if (BOT_OFFER_NON_OWNER_MESSAGE_PREFIXES.some((prefix) => id.startsWith(prefix))) return false;
  if (id.startsWith("bot-worker")) return false;
  const text = typeof message.text === "string" ? message.text : "";
  if (/^\s*\/[^\s/]+(?:\s|$)/u.test(text)) return false;
  return true;
};

const chatIdFromBindingId = (bindingId: string): string | null => {
  const match = /^chat:(.+):g([1-9]\d*)$/.exec(bindingId);
  return match?.[1] ?? null;
};

const linkedRefusal = (origin: OrchestrationV2LinkOrigin): OrchestratorMcpFailure =>
  capabilityDenied(
    `This work was started from ${origin.label} through a linked environment, so it cannot list Bot offer templates. A link paired with full access is not limited this way.`,
  );

const assertNoFencedLink = Effect.fnUntraced(function* (
  scope: McpInvocationContext.McpInvocationScope,
  binding: BotSessionBinding,
  threadManagement: ThreadManagementService.ThreadManagementService["Service"] | undefined,
) {
  if (scope.client?.linked === true) {
    const origin: OrchestrationV2LinkOrigin = {
      sessionId: scope.client.sessionId,
      label: scope.client.label,
      access: scope.client.access,
    };
    if (linkOriginIsFenced(origin)) return yield* linkedRefusal(origin);
  }
  if (threadManagement !== undefined && typeof threadManagement.getThreadShell === "function") {
    const shell = yield* threadManagement
      .getThreadShell(binding.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell?.linkOrigin !== undefined && linkOriginIsFenced(shell.linkOrigin)) {
      return yield* linkedRefusal(shell.linkOrigin);
    }
  }
});

const resolveLocalMachineId = Effect.fnUntraced(function* (binding: BotSessionBinding) {
  const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  if (Option.isSome(environment)) {
    return yield* environment.value.getEnvironmentId.pipe(
      Effect.map(String),
      Effect.orElseSucceed(() => String(binding.environmentId)),
    );
  }
  return String(binding.environmentId);
});

interface ActiveTemplateBindingRow {
  readonly binding_id: string;
  readonly role_kind: string;
  readonly session_mode: string | null;
}

interface BoundTemplateChatRow {
  readonly chat_id: string;
  readonly kind: string;
  readonly status: string;
  readonly metadata_json: string;
}

const authorizeTemplateDiscoveryWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  scope: McpInvocationContext.McpInvocationScope,
  request: BotOfferTemplateListInput,
  binding: BotSessionBinding,
  localMachineId: string,
) {
  if (!scope.capabilities.has("orchestration")) {
    return yield* capabilityDenied("This credential cannot control threads.");
  }
  if (request.botId !== undefined && request.botId !== binding.botId) {
    return yield* invalidRequest(
      "The provided botId does not match the bot bound to this session. Bot tools never act on a caller-provided botId.",
    );
  }
  if (request.expectedEpoch !== undefined && request.expectedEpoch !== binding.epoch) {
    return yield* invalidRequest(
      `expectedEpoch ${request.expectedEpoch} does not match the bound bot's active epoch ${binding.epoch}.`,
    );
  }

  const bindingRows = yield* sql<ActiveTemplateBindingRow>`
    SELECT binding_id, role_kind, session_mode
    FROM bot_session_bindings
    WHERE bot_id = ${binding.botId}
      AND environment_id = ${String(binding.environmentId)}
      AND thread_id = ${String(binding.threadId)}
      AND provider_instance_id = ${String(binding.providerInstanceId)}
      AND provider_session_id = ${binding.providerSessionId}
      AND status = 'active'
    LIMIT 2
  `;
  if (bindingRows.length !== 1) {
    return yield* capabilityDenied(
      "The bound Bot session is no longer active; list templates from a current owner-directed Home or side chat.",
    );
  }
  const activeBinding = bindingRows[0]!;
  if (activeBinding.role_kind !== "conversation") {
    return yield* capabilityDenied(
      "bot_offer_template_list is only available to a Bot conversation, never a worker session.",
    );
  }
  if ((activeBinding.session_mode ?? "").trim().length > 0) {
    return yield* capabilityDenied(
      "bot_offer_template_list is only allowed during an owner-directed private Home or side chat run, not in a read-only or proactive session.",
    );
  }

  const botColumns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('bots')
  `;
  if (botColumns.some((column) => column.name === "status")) {
    const botRows = yield* sql<{ readonly status: string }>`
      SELECT status FROM bots WHERE bot_id = ${binding.botId} LIMIT 1
    `;
    const botStatus = botRows[0]?.status;
    if (botStatus === undefined) {
      return yield* capabilityDenied("The bot bound to this session no longer exists.");
    }
    if (botStatus !== "active") {
      return yield* capabilityDenied(
        `Bot ${binding.botId} is ${botStatus}; refusing template discovery for a non-active bot.`,
      );
    }
  }

  const homeVerdict = yield* BotHomeWriterGuard.classifyLocalHomeWriter(sql, {
    botId: binding.botId,
    localMachineId,
  });
  if (homeVerdict.kind === "not_home") {
    return yield* capabilityDenied(
      `Bot ${binding.botId} is homed on ${homeVerdict.homeMachineId}; Bot templates can only be listed on its Home machine${localMachineId.length === 0 ? "" : `, not ${localMachineId}`}.`,
    );
  }
  if (homeVerdict.kind === "unmigrated") {
    return yield* capabilityDenied(
      `Bot ${binding.botId} has no recorded Home authority column in this bot store, so Bot templates cannot be safely listed here; use the Home machine after the store is migrated.`,
    );
  }

  const chatId = chatIdFromBindingId(activeBinding.binding_id);
  if (chatId === null) {
    return yield* capabilityDenied(
      "The bound conversation has a malformed chat binding; list templates from a current owner-directed Home or side chat.",
    );
  }
  const chatRows = yield* sql<BoundTemplateChatRow>`
    SELECT chat_id, kind, status, metadata_json
    FROM chats
    WHERE chat_id = ${chatId} AND bot_id = ${binding.botId}
    LIMIT 1
  `;
  const chat = chatRows[0];
  if (chat === undefined) {
    return yield* capabilityDenied(
      "bot_offer_template_list requires the bound session's current private Home or side chat; no chat row matches this binding.",
    );
  }
  if (chat.kind !== "home" && chat.kind !== "side") {
    return yield* capabilityDenied(
      "bot_offer_template_list is only allowed from the Bot's current owner-directed private Home or side chat; automation, external and group chats cannot list offer templates.",
    );
  }
  if (chat.status !== "open") {
    return yield* capabilityDenied(
      "bot_offer_template_list requires an open private Home or side chat; archived and closed chats cannot list offer templates.",
    );
  }
  const metadata = parseJsonObject(chat.metadata_json);
  if (
    metadata["proactiveKind"] !== undefined ||
    metadata["hidden"] === true ||
    typeof metadata["sessionMode"] === "string"
  ) {
    return yield* capabilityDenied(
      "bot_offer_template_list is only allowed from an owner-directed private Home or side chat, never a proactive or hidden run chat.",
    );
  }
  if (chat.kind === "home") {
    const currentHomeRows = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id
      FROM chats
      WHERE bot_id = ${binding.botId} AND kind = 'home' AND status = 'open'
      ORDER BY updated_at DESC, chat_id DESC
      LIMIT 1
    `;
    if (currentHomeRows[0]?.chat_id !== chat.chat_id) {
      return yield* capabilityDenied(
        "bot_offer_template_list requires the Bot's current open private Home chat; older or non-current chats cannot list offer templates.",
      );
    }
  }
});

export interface ListBotOfferTemplatesInput {
  readonly scope: McpInvocationContext.McpInvocationScope;
  readonly request: BotOfferTemplateListInput;
  readonly binding: BotSessionBinding;
  readonly database: BotPersistence.BotDatabase["Service"];
  readonly bots: Pick<BotService.BotService["Service"], "listTemplates" | "listCustomTemplates">;
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"] | undefined;
}

/**
 * Read-only offer template discovery. Authorization matches `bot_offer_create` (active bound
 * conversation, owner-directed private Home or side chat, local Home authority) with no write.
 */
export const listBotOfferTemplates = Effect.fn("BotOfferTemplateCatalog.list")(function* (
  input: ListBotOfferTemplatesInput,
) {
  const thread = input.scope.thread;
  if (thread === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_credential_required",
      message:
        "Bot offer template discovery acts as a bound Chaos thread session, so it needs an agent running inside a bound thread.",
    });
  }
  if (
    input.scope.environmentId !== input.binding.environmentId ||
    thread.threadId !== input.binding.threadId ||
    thread.providerInstanceId !== input.binding.providerInstanceId ||
    thread.providerSessionId !== input.binding.providerSessionId
  ) {
    return yield* capabilityDenied(
      "The session scope does not match the bound Bot conversation used for template discovery.",
    );
  }
  const localMachineId = yield* resolveLocalMachineId(input.binding);
  yield* assertNoFencedLink(input.scope, input.binding, input.threadManagement);

  yield* input.database
    .transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        authorizeTemplateDiscoveryWithSql(
          sql,
          input.scope,
          input.request,
          input.binding,
          localMachineId,
        ),
      ),
    )
    .pipe(Effect.mapError(mapTemplateFailure));

  if (input.threadManagement === undefined) {
    return yield* capabilityUnavailable(
      "bot_offer_template_list requires the bound chat's thread projection to verify the active owner-directed run; no templates were listed.",
    );
  }
  const projectionRead = yield* input.threadManagement
    .getThreadProjection(input.binding.threadId)
    .pipe(
      Effect.map((projection) => ({ ok: true as const, projection })),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Bot offer template discovery could not read the bound chat", {
              botId: input.binding.botId,
              threadId: String(input.binding.threadId),
              cause,
            }).pipe(Effect.as({ ok: false as const })),
      ),
    );
  if (!projectionRead.ok) {
    return yield* capabilityUnavailable(
      "bot_offer_template_list could not read the bound chat's thread projection to verify the active owner-directed run; no templates were listed.",
    );
  }
  const activeRuns = projectionRead.projection.runs.filter(
    (run) => run.status === "running" || run.status === "starting",
  );
  if (activeRuns.length === 0) {
    return yield* capabilityDenied(
      "bot_offer_template_list requires an active owner-directed run in the Bot's current private Home or side chat; the bound thread has no active run, so no templates were listed.",
    );
  }
  for (const run of activeRuns) {
    const userMessage = projectionRead.projection.messages.find(
      (message) => String(message.id) === String(run.userMessageId),
    );
    if (!isOwnerDirectedBotOfferMessage(userMessage)) {
      return yield* capabilityDenied(
        "bot_offer_template_list is only allowed during a run started by an owner message in the Bot's private Home or side chat; workers, automations, first greetings, connectors, group turns, external chats and model-initiated turns cannot list offer templates.",
      );
    }
  }

  const templates = yield* input.bots.listTemplates().pipe(Effect.mapError(mapTemplateFailure));
  const customTemplates = yield* input.bots
    .listCustomTemplates()
    .pipe(Effect.mapError(mapTemplateFailure));
  const catalog = yield* buildBotOfferTemplateCatalog({ templates, customTemplates });
  return {
    botId: input.binding.botId,
    epoch: input.binding.epoch,
    templates: [...catalog.templates],
    templatesTruncated: catalog.templatesTruncated,
  } satisfies BotOfferTemplateListResult;
});
