import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { BOT_TEMPLATE_SKILL_TEXT } from "../catalog/botTemplateSkills.ts";
import {
  BOT_TEMPLATES,
  BOT_TEMPLATE_SETUP_FILE,
  botTemplate,
  type BotTemplate,
  type BotTemplateSchedule,
  type BotTemplateSkill,
} from "../catalog/botTemplates.ts";
import {
  botNow,
  type BotExternalWait,
  type BotItemNeedInput,
  type BotNeed,
  type BotNow,
  type BotNowInput,
} from "../domain/botNow.ts";
import {
  handOverThread,
  type HandOverThreadOutcome,
  type HandOverThreadSteps,
} from "../domain/handOverFlow.ts";
import {
  handOverClosedSideChat,
  type BotChatTarget,
  type ClosedSideChatHandoverResult,
  type ClosedSideChatReason,
} from "../domain/mailRouting.ts";
import { computeCanonicalPayloadDigest } from "../core/BotCoreTypes.ts";
import * as BotMemoryGuard from "../memory/memoryGuard.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotMemoryWriteGuard from "../memory/memoryWriteGuard.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotHomeWriterGuard from "../store/BotHomeWriterGuard.ts";
import * as BotHomeWriteIntent from "../store/BotHomeWriteIntent.ts";
import * as BotRepository from "../store/BotRepository.ts";
import * as BotHomeWriteIntentDelivery from "../sync/BotHomeWriteIntentDelivery.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";

export const BOT_CHAT_CLOSE_SUMMARY_COMMAND_TYPE = "chat.close.summary";
export const BOT_FIRST_GREETING_COMMAND_TYPE = BotActionOutbox.BOT_FIRST_GREETING_COMMAND_TYPE;
/** Identity derived from the Bot row, so a created Bot can only ever have one first greeting. */
export const firstGreetingActionId = (botId: string): string => `first-greeting:${botId}`;

export interface ClosedSideChatMigrationSummary {
  readonly fromChatId: string;
  readonly toChatId: string;
  readonly reason: ClosedSideChatReason;
  /** Workers whose active report route moved to the Home chat (origin_chat_id keeps provenance). */
  readonly migratedWorkerIds: ReadonlyArray<string>;
  readonly migratedItemIds: ReadonlyArray<string>;
  readonly migratedWaitIds: ReadonlyArray<string>;
  readonly pendingOutboxActionIds: ReadonlyArray<string>;
  /** Pending actions cancelled because they could only reach the closing side chat's thread. */
  readonly cancelledOutboxActionIds?: ReadonlyArray<string>;
  /**
   * Actions already claimed or dispatched into the closing thread. Their outcome is unknown, so
   * they are never mutated here and stay visible for receipt reconciliation.
   */
  readonly unresolvedOutboxActionIds?: ReadonlyArray<string>;
  /** In-flight automation runs whose delivery and execution routes moved to Home. */
  readonly migratedAutomationRunIds?: ReadonlyArray<string>;
  readonly summaryActionId: string;
  readonly clean: boolean;
}

export type BotKickoffSource = "template" | "handoff_goal" | "handoff_no_goal" | "blank";

/** The creation-time facts a Bot conversation needs beside the bot row itself. */
export interface BotConversationSeed {
  readonly environmentId?: string | undefined;
  readonly timeZone?: string | undefined;
  readonly goal?: string | null | undefined;
  readonly soulContent?: string | null | undefined;
  readonly kickoffSource?: BotKickoffSource | undefined;
  readonly modelSelection?: ModelSelection | null | undefined;
}

export interface CreateBotBlankInput {
  readonly name: string;
  readonly clientRequestId?: string | undefined;
  readonly callerNamespace?: string | undefined;
  readonly botId?: string | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly activeEpoch?: number | undefined;
  readonly conversation?: BotConversationSeed | undefined;
}

export interface SeedScheduleInput {
  readonly botId: string;
  readonly templateId: string;
  readonly schedule: BotTemplateSchedule;
  readonly timeZone: string;
}

export type SeedScheduleHook = (
  input: SeedScheduleInput,
) => Effect.Effect<void, BotRepository.BotRepositoryError>;

export interface CreateBotFromTemplateInput {
  readonly templateId: string;
  readonly name?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly callerNamespace?: string | undefined;
  readonly botId?: string | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly timeZone?: string | undefined;
  readonly onSeedSchedule?: SeedScheduleHook | undefined;
  readonly conversation?: BotConversationSeed | undefined;
}

export interface BotCustomSkillDefinition {
  readonly name: string;
  readonly content: string;
}

export interface BotCustomTemplateDefinition {
  readonly skills?: ReadonlyArray<string | BotCustomSkillDefinition> | undefined;
  readonly schedules?: ReadonlyArray<BotTemplateSchedule> | undefined;
  readonly soul?: string | undefined;
  readonly memory?: string | undefined;
  readonly setup?: unknown;
}

export interface SaveCustomTemplateInput {
  readonly templateId?: string | undefined;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly template: BotCustomTemplateDefinition;
}

export interface CreateBotFromCustomTemplateInput {
  readonly templateId: string;
  readonly name?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly callerNamespace?: string | undefined;
  readonly botId?: string | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly timeZone?: string | undefined;
  readonly onSeedSchedule?: SeedScheduleHook | undefined;
  readonly conversation?: BotConversationSeed | undefined;
}

export interface CopyBotInput {
  readonly sourceBotId: string;
  readonly name: string;
  readonly includeMemory: boolean;
  readonly clientRequestId?: string | undefined;
  readonly callerNamespace?: string | undefined;
  readonly botId?: string | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
}

export interface BotCreationResult {
  readonly bot: BotRepository.BotRecord;
  readonly homeChat: BotRepository.ChatRecord;
  readonly skills: ReadonlyArray<string>;
  readonly automations: ReadonlyArray<BotRepository.AutomationRecord>;
}

export interface ResetHomeChatOptions {
  readonly chatId?: string | undefined;
  readonly title?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface CloseSideChatInput {
  readonly botId: string;
  readonly chatId: string;
  readonly reason?: ClosedSideChatReason | undefined;
  readonly pendingRuns?: readonly string[] | undefined;
  readonly pendingWaits?: readonly string[] | undefined;
  readonly pendingSystemWaits?: readonly string[] | undefined;
}

export interface CloseSideChatResult {
  readonly chat: BotRepository.ChatRecord;
  readonly handover: ClosedSideChatHandoverResult;
  readonly migration: ClosedSideChatMigrationSummary;
}

interface ResolvedSkill {
  readonly name: string;
  readonly content: string;
}

interface ResolvedCustomTemplate {
  readonly skills: ReadonlyArray<ResolvedSkill>;
  readonly schedules: ReadonlyArray<BotTemplateSchedule>;
  readonly soul: string | undefined;
  readonly memory: string | undefined;
  readonly setup: unknown;
}

const DEFAULT_TIME_ZONE = "UTC";
const BOT_SOUL_PATH = "SOUL.md";
const BOT_MEMORY_PATH = "MEMORY.md";
const BOT_CREATE_OPERATION = "bots.create";
const BOT_COPY_OPERATION = "bots.copy";
/** Wait kinds that a system or external event resolves, so closing a chat never loses them. */
const SYSTEM_WAIT_KINDS: ReadonlySet<string> = new Set([
  "event",
  "external",
  "external_ci",
  "ci",
  "timer",
]);

interface CreationIdentity {
  readonly callerNamespace: string;
  readonly operation: string;
  readonly clientRequestId: string | undefined;
  readonly digest: string;
}

const normalizeTimeZone = (timeZone: string | undefined): string => {
  const trimmed = timeZone?.trim();
  return trimmed === undefined || trimmed.length === 0 ? DEFAULT_TIME_ZONE : trimmed;
};

const uniqueStrings = (values: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(values),
];

const trimOrNull = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

/** The deterministic launch command a chat's native binding uses from its first generation. */
export const conversationBindingCommandId = (chatId: string, generation: number): string =>
  `command:bot:chat-open:${chatId}:g${generation}`;

const normalizeProjectBindings = (
  bindings: ReadonlyArray<BotRepository.BotProjectBinding> | undefined,
): ReadonlyArray<BotRepository.BotProjectBinding> =>
  (bindings ?? []).map((binding) => ({
    projectId: binding.projectId.trim(),
    workspaceRoot: trimOrNull(binding.workspaceRoot),
    isPrimary: binding.isPrimary ?? false,
  }));

const createIdentity = (
  operation: string,
  callerNamespace: string | undefined,
  clientRequestId: string | undefined,
  payload: unknown,
): CreationIdentity => ({
  callerNamespace: trimOrNull(callerNamespace) ?? "service",
  operation,
  clientRequestId: trimOrNull(clientRequestId) ?? undefined,
  digest: computeCanonicalPayloadDigest(payload),
});

const skillPath = (name: string): string => `skills/${name}/SKILL.md`;

const creationModelPreferences = (modelSelection: ModelSelection | null | undefined) =>
  modelSelection === undefined
    ? {}
    : { modelPreferences: { botDefaultModelSelection: modelSelection } };

const encodeJsonCodec = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = (value: unknown): string => encodeJsonCodec(value);

const parseMetadataJson = (raw: string | null | undefined): Record<string, unknown> => {
  if (raw === null || raw === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const COPY_SKIP_ROOT_DIRECTORIES = new Set(["chats", "history"]);
const COPY_SKIP_ROOT_FILES = new Set(["models.json", "settings.json"]);
const COPY_SECRET_PATH_PATTERN = /(?:token|secret|credential|auth)/i;
const COPY_CHAT_REFERENCE_KEYS = new Set([
  "chatId",
  "deliveryChatId",
  "executionChatId",
  "targetChatId",
]);
const COPY_SCHEDULER_OWNED_CONFIG_KEYS = new Set([
  "ownerEpoch",
  "nextRunAt",
  "lastRunAt",
  "pausedAt",
  "resumedAt",
  "executableAfterMs",
  "resumeFloorMs",
]);
const COPY_FOREIGN_ID_KEYS = new Set([
  "itemId",
  "waitId",
  "workerId",
  "bindingId",
  "handoffId",
  "accountId",
  "threadId",
  "botId",
]);

/**
 * A copy only carries portable Home content. Chat history, credentials and model settings stay
 * behind, and only a normalized relative path can describe a copyable Home file.
 */
const isPortableCopiedHomePath = (path: string): boolean => {
  if (BotMemoryState.isBotMemoryStatePath(path)) return false;
  if (path.length === 0 || path.startsWith("/") || path.includes("\\") || path.includes("\0")) {
    return false;
  }
  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        segment.length === 0 || segment === "." || segment === ".." || segment.startsWith("."),
    )
  ) {
    return false;
  }
  const root = (segments[0] ?? "").toLowerCase();
  if (COPY_SKIP_ROOT_DIRECTORIES.has(root)) return false;
  if (segments.length === 1 && COPY_SKIP_ROOT_FILES.has(root)) return false;
  return !segments.some(
    (segment) => segment.toLowerCase() === ".env" || COPY_SECRET_PATH_PATTERN.test(segment),
  );
};

/** SOUL.md and every skill file always travel with a copy; the rest is optional memory. */
const isAlwaysCopiedHomePath = (path: string): boolean =>
  path === BOT_SOUL_PATH || path.startsWith("skills/");

interface CopiedAutomationFields {
  readonly chatId: string | null;
  readonly config: Readonly<Record<string, unknown>>;
  readonly enabled: boolean;
  readonly status: BotRepository.AutomationStatus;
}

/**
 * Source automations may point at the source Bot's chats, items, waits, workers, accounts or
 * threads. None of those exist on the copy, so every reference is either remapped to the copy's
 * Home chat or stripped and marked for rebinding before the automation is allowed to run.
 */
const sanitizeCopiedAutomation = (input: {
  readonly automation: BotRepository.AutomationRecord;
  readonly sourceBotId: string;
  readonly targetBotId: string;
  readonly sourceHomeChatId: string | null;
  readonly targetHomeChatId: string;
  readonly nowMillis: number;
}): CopiedAutomationFields => {
  const rebindReasons: Array<string> = [];
  const noteRebind = (reason: string): void => {
    if (!rebindReasons.includes(reason)) rebindReasons.push(reason);
  };
  const sanitizeValue = (value: unknown, key: string | null): unknown => {
    if (key !== null && COPY_SCHEDULER_OWNED_CONFIG_KEYS.has(key)) {
      return undefined;
    }
    if (key !== null && COPY_CHAT_REFERENCE_KEYS.has(key)) {
      if (typeof value !== "string") {
        if (value === null || value === undefined) return value;
        noteRebind(`config.${key} targeted a source chat instead of Home`);
        return undefined;
      }
      const reference = value.trim();
      if (reference.length === 0) return value;
      if (input.sourceHomeChatId !== null && reference === input.sourceHomeChatId) {
        return input.targetHomeChatId;
      }
      noteRebind(`config.${key} targeted a source chat instead of Home`);
      return undefined;
    }
    if (key !== null && COPY_FOREIGN_ID_KEYS.has(key)) {
      if (typeof value !== "string") {
        if (value === null || value === undefined) return value;
        noteRebind(`config.${key} referenced source runtime state`);
        return undefined;
      }
      const reference = value.trim();
      if (reference.length === 0) return value;
      if (key === "botId") {
        if (reference === input.sourceBotId) return input.targetBotId;
        noteRebind("config.botId referenced another bot");
        return undefined;
      }
      noteRebind(`config.${key} referenced source runtime state`);
      return undefined;
    }
    if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, key));
    if (isPlainRecord(value)) {
      const next: Record<string, unknown> = {};
      for (const [childKey, childValue] of Object.entries(value)) {
        const sanitized = sanitizeValue(childValue, childKey);
        if (sanitized !== undefined) next[childKey] = sanitized;
      }
      return next;
    }
    return value;
  };

  let chatId: string | null = null;
  if (input.automation.chatId !== null) {
    if (input.automation.chatId === input.sourceHomeChatId) {
      chatId = input.targetHomeChatId;
    } else {
      noteRebind("automation targeted a source side chat");
    }
  }
  const eventSource = input.automation.eventSource?.trim() ?? "";
  if (eventSource.length > 0) {
    noteRebind(`automation event source ${eventSource} needs a paired connector`);
  }
  if (input.automation.config.prWatch !== undefined) {
    noteRebind("config.prWatch needs a paired GitHub connector");
  }
  if (input.automation.kind !== "schedule") {
    noteRebind(`automation kind ${input.automation.kind} needs an external binding`);
  }

  const sanitized = sanitizeValue(input.automation.config, null);
  const config: Record<string, unknown> = {
    ...(isPlainRecord(sanitized) ? sanitized : {}),
    copiedFrom: {
      botId: input.sourceBotId,
      automationId: input.automation.automationId,
    },
  };
  const needsRebind = rebindReasons.length > 0;
  if (needsRebind) {
    config.needsRebind = true;
    config.rebindReason = rebindReasons.join("; ");
    config.pausedAt = input.nowMillis;
  }
  return {
    chatId,
    config,
    enabled: needsRebind ? false : input.automation.enabled,
    status: needsRebind ? "paused" : input.automation.status,
  };
};

const resolveCustomSkill = Effect.fn("BotService.resolveCustomSkill")(function* (
  entry: unknown,
  index: number,
) {
  if (typeof entry === "string") {
    if (!(entry in BOT_TEMPLATE_SKILL_TEXT)) {
      return yield* new BotRepository.BotValidationError({
        field: "skills",
        reason: `unknown skill ${entry}`,
      });
    }
    return {
      name: entry,
      content: BOT_TEMPLATE_SKILL_TEXT[entry as BotTemplateSkill],
    } satisfies ResolvedSkill;
  }
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return yield* new BotRepository.BotValidationError({
      field: "skills",
      reason: `skill at index ${index} must be a skill name or { name, content }`,
    });
  }
  const record = entry as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const content = typeof record.content === "string" ? record.content : "";
  if (name.length === 0 || name.includes("/") || name.includes("\\") || name.includes("..")) {
    return yield* new BotRepository.BotValidationError({
      field: "skills",
      reason: `skill at index ${index} has an invalid name`,
    });
  }
  if (content.length === 0) {
    return yield* new BotRepository.BotValidationError({
      field: "skills",
      reason: `skill ${name} must have content`,
    });
  }
  return { name, content } satisfies ResolvedSkill;
});

const resolveCustomSchedule = Effect.fn("BotService.resolveCustomSchedule")(function* (
  entry: unknown,
  index: number,
  templateName: string,
) {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return yield* new BotRepository.BotValidationError({
      field: "schedules",
      reason: `schedule at index ${index} must be an object`,
    });
  }
  const record = entry as Record<string, unknown>;
  const rrule = typeof record.rrule === "string" ? record.rrule.trim() : "";
  const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
  if (rrule.length === 0 || prompt.length === 0) {
    return yield* new BotRepository.BotValidationError({
      field: "schedules",
      reason: `schedule at index ${index} needs rrule and prompt`,
    });
  }
  const id =
    typeof record.id === "string" && record.id.trim().length > 0
      ? record.id.trim()
      : `schedule-${index + 1}`;
  const when =
    typeof record.when === "string" && record.when.trim().length > 0
      ? record.when.trim()
      : "When scheduled";
  const what =
    typeof record.what === "string" && record.what.trim().length > 0
      ? record.what.trim()
      : templateName;
  return { id, when, what, rrule, prompt, enabledByDefault: false } satisfies BotTemplateSchedule;
});

const resolveCustomTemplate = Effect.fn("BotService.resolveCustomTemplate")(function* (
  record: BotRepository.CustomTemplateRecord,
) {
  const raw = record.template;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return yield* new BotRepository.BotValidationError({
      field: "template",
      reason: `custom template ${record.templateId} is not an object`,
    });
  }
  const definition = raw as Record<string, unknown>;
  const rawSkills = Array.isArray(definition.skills) ? definition.skills : [];
  const skills: ResolvedSkill[] = [];
  for (let index = 0; index < rawSkills.length; index += 1) {
    skills.push(yield* resolveCustomSkill(rawSkills[index], index));
  }
  const rawSchedules = Array.isArray(definition.schedules) ? definition.schedules : [];
  const schedules: BotTemplateSchedule[] = [];
  for (let index = 0; index < rawSchedules.length; index += 1) {
    schedules.push(yield* resolveCustomSchedule(rawSchedules[index], index, record.name));
  }
  return {
    skills,
    schedules,
    soul: typeof definition.soul === "string" ? definition.soul : undefined,
    memory: typeof definition.memory === "string" ? definition.memory : undefined,
    setup: definition.setup,
  } satisfies ResolvedCustomTemplate;
});

export interface BotOfferTemplateInspection {
  readonly templateId: string;
  readonly name: string;
  readonly line: string;
  readonly firstChat: string | null;
  readonly needsSetup: string | null;
  readonly skills: ReadonlyArray<string>;
  readonly schedules: ReadonlyArray<{ readonly when: string; readonly what: string }>;
  readonly fingerprint: string;
}

export const inspectBotOfferTemplate = Effect.fn("BotService.inspectBotOfferTemplate")(
  function* (input: {
    readonly templateId: string;
    readonly customTemplate: BotRepository.CustomTemplateRecord | null;
  }) {
    const builtIn = botTemplate(input.templateId);
    if (builtIn !== null) {
      return {
        templateId: builtIn.id,
        name: builtIn.name,
        line: builtIn.line,
        firstChat: builtIn.firstChat,
        needsSetup: builtIn.needsSetup ?? null,
        skills: [...builtIn.skills],
        schedules: builtIn.schedules.map((schedule) => ({
          when: schedule.when,
          what: schedule.what,
        })),
        fingerprint: canonicalJsonDigest({ kind: "builtin", template: builtIn }),
      } satisfies BotOfferTemplateInspection;
    }
    const record = input.customTemplate;
    if (record === null) return null;
    const resolved = yield* resolveCustomTemplate(record);
    return {
      templateId: record.templateId,
      name: record.name,
      line: record.description ?? "",
      firstChat: null,
      needsSetup: null,
      skills: resolved.skills.map((skill) => skill.name),
      schedules: resolved.schedules.map((schedule) => ({
        when: schedule.when,
        what: schedule.what,
      })),
      fingerprint: canonicalJsonDigest({
        kind: "custom",
        templateId: record.templateId,
        name: record.name,
        description: record.description,
        category: record.category,
        mascot: record.mascot,
        template: record.template,
      }),
    } satisfies BotOfferTemplateInspection;
  },
);

const make = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;
  const homeSnapshot = Option.getOrUndefined(
    yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot),
  );
  const database = yield* Effect.serviceOption(BotPersistence.BotDatabase);
  // Captured once so a side chat closed before its Home chat has a binding still addresses the
  // machine it runs on, instead of a literal placeholder no drainer owns.
  const localEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const capturedEnvironmentId = Option.isSome(localEnvironment)
    ? yield* localEnvironment.value.getEnvironmentId.pipe(
        Effect.map((id) => String(id)),
        Effect.orElseSucceed(() => null),
      )
    : null;
  const resolveLocalEnvironmentId = Effect.fnUntraced(function* () {
    if (capturedEnvironmentId !== null) return capturedEnvironmentId;
    const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
    if (Option.isNone(environment)) return null;
    return yield* environment.value.getEnvironmentId.pipe(
      Effect.map((id) => String(id)),
      Effect.orElseSucceed(() => null),
    );
  });

  const isBotRepositoryStorageError = Schema.is(BotRepository.BotRepositoryStorageError);
  const storageError = (operation: string, cause: unknown): BotRepository.BotRepositoryError =>
    isBotRepositoryStorageError(cause) || BotRepository.isBotRepositoryDomainError(cause)
      ? cause
      : new BotRepository.BotRepositoryStorageError({ operation, cause });

  /**
   * Creation-time conversation state is written in the same transaction as the Bot row. The bot
   * database owns the SQL connection, so a nested transaction here joins the create transaction
   * and leaves the create call itself with no SQL requirement.
   */
  const runInBotDatabase = <A, E>(
    operation: string,
    effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  ): Effect.Effect<A, BotRepository.BotRepositoryError> =>
    Option.isNone(database)
      ? Effect.fail(
          new BotRepository.BotRepositoryStorageError({
            operation,
            cause: new Error("The bot database is unavailable for this Bot service."),
          }),
        )
      : database.value
          .transaction(effect)
          .pipe(Effect.mapError((cause) => storageError(operation, cause)));

  const runCreateTransaction = <A, E>(
    operation: string,
    effect: Effect.Effect<A, E>,
  ): Effect.Effect<A, E | BotRepository.BotRepositoryError> =>
    repository.transaction(operation, effect);

  const syncHomeFile = Effect.fn("BotService.syncHomeFile")(function* (
    botId: string,
    path: string,
    content: string,
    revision: number,
  ) {
    const snapshot =
      homeSnapshot ??
      Option.getOrUndefined(yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot));
    if (snapshot === undefined) return;
    if (Option.isNone(database)) return;
    const current = yield* database.value
      .transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly revision: number; readonly content: string }>`
            SELECT revision, content
            FROM bot_home_files
            WHERE bot_id = ${botId} AND path = ${path}
            LIMIT 1
          `,
        ),
      )
      .pipe(
        Effect.map((rows) => rows[0] ?? null),
        Effect.mapError((cause) => storageError("syncHomeFile", cause)),
      );
    if (current === null || current.content !== content || Number(current.revision) !== revision) {
      return;
    }
    yield* snapshot.syncFile(botId, path, content).pipe(
      Effect.mapError(
        (cause) =>
          new BotRepository.BotRepositoryStorageError({
            operation: "syncHomeFile",
            cause,
          }),
      ),
    );
  });

  const openOrGetHomeChat: BotService["Service"]["openOrGetHomeChat"] = Effect.fn(
    "BotService.openOrGetHomeChat",
  )(function* (botId) {
    const openHomes = yield* repository.listChats(botId, { kind: "home", status: "open" });
    const existing = openHomes.at(-1) ?? openHomes[0];
    if (existing !== undefined) return existing;
    return yield* repository.createChat({ botId, kind: "home", title: "Home" });
  });

  const parseCreationResultJson = (raw: string | null): Record<string, unknown> => {
    if (raw === null) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  };

  const replayCreation = Effect.fn("BotService.replayCreation")(function* (
    existing: BotRepository.BotRequestRecord,
    skills: ReadonlyArray<string>,
  ) {
    const parsed = parseCreationResultJson(existing.resultJson);
    const botId = existing.resultId ?? (typeof parsed.botId === "string" ? parsed.botId : null);
    if (botId === null) {
      return yield* new BotRepository.BotRepositoryStorageError({
        operation: "replayCreation",
        cause: new Error("Completed bot request has no result botId."),
      });
    }
    const bot = yield* repository.getBot(botId);
    const chats = yield* repository.listChats(botId);
    const requestedHomeChatId = typeof parsed.homeChatId === "string" ? parsed.homeChatId : null;
    const homeChat =
      (requestedHomeChatId === null
        ? undefined
        : chats.find((chat) => chat.chatId === requestedHomeChatId)) ??
      chats.find((chat) => chat.kind === "home" && chat.status === "open") ??
      (yield* openOrGetHomeChat(botId));
    const automations = yield* repository.listAutomations(botId);
    return { bot, homeChat, skills, automations } satisfies BotCreationResult;
  });

  const lookupCreationReplay = Effect.fn("BotService.lookupCreationReplay")(function* (
    identity: CreationIdentity,
    skills: ReadonlyArray<string>,
  ) {
    if (identity.clientRequestId === undefined) return null;
    const existing = yield* repository.getBotRequest({
      callerNamespace: identity.callerNamespace,
      operation: identity.operation,
      clientRequestId: identity.clientRequestId,
    });
    if (existing === null) return null;
    if (existing.payloadDigest !== identity.digest) {
      return yield* new BotRepository.BotIdempotencyConflictError({
        entity: "bot",
        clientRequestId: identity.clientRequestId,
        existingId: existing.resultId ?? existing.resultJson ?? identity.clientRequestId,
      });
    }
    if (existing.status !== "completed") {
      return yield* new BotRepository.BotConflictError({
        entity: "bot",
        id: existing.resultId ?? identity.clientRequestId,
        reason: "create request is not completed",
      });
    }
    return yield* replayCreation(existing, skills);
  });

  const completeCreationRequest = (
    identity: CreationIdentity,
    botId: string,
    homeChatId: string,
  ): Effect.Effect<void, BotRepository.BotRepositoryError> =>
    identity.clientRequestId === undefined
      ? Effect.void
      : repository.completeBotRequest({
          callerNamespace: identity.callerNamespace,
          operation: identity.operation,
          clientRequestId: identity.clientRequestId,
          payloadDigest: identity.digest,
          botId,
          homeChatId,
        });

  const createRequestedBot = (
    identity: CreationIdentity,
    input: Omit<
      BotRepository.CreateBotInput,
      "clientRequestId" | "callerNamespace" | "operation" | "payloadDigest"
    >,
  ) =>
    repository.createBot({
      ...input,
      clientRequestId: identity.clientRequestId,
      callerNamespace: identity.callerNamespace,
      operation: identity.operation,
      payloadDigest: identity.digest,
      deferRequestCompletion: identity.clientRequestId !== undefined,
    });

  const enqueueFirstGreeting = Effect.fn("BotService.enqueueFirstGreeting")(function* (input: {
    readonly botId: string;
    readonly botEpoch: number;
    readonly environmentId: string | undefined;
  }) {
    const targetEnvironmentId = trimOrNull(input.environmentId) ?? capturedEnvironmentId ?? "local";
    const actionId = firstGreetingActionId(input.botId);
    yield* runInBotDatabase(
      "enqueueFirstGreeting",
      BotActionOutbox.enqueueWithBusinessEffect(
        {
          actionId,
          idempotencyKey: actionId,
          targetEnvironmentId: EnvironmentId.make(targetEnvironmentId),
          targetThreadId: null,
          commandType: BOT_FIRST_GREETING_COMMAND_TYPE,
          payload: { kind: "first_greeting", botId: input.botId },
          itemId: null,
          botId: input.botId,
          botEpoch: input.botEpoch,
          controlVersion: null,
          bindingId: null,
        },
        Effect.void,
      ),
    ).pipe(Effect.asVoid);
  });

  const assertOrdinaryHomePath = (
    path: string,
  ): Effect.Effect<void, BotRepository.BotValidationError> =>
    BotHomeSnapshot.validateBotHomePath(path).pipe(
      Effect.mapError(
        (error) =>
          new BotRepository.BotValidationError({
            field: "path",
            reason: error.reason,
          }),
      ),
      Effect.asVoid,
    );

  const writeHomeFileWithSnapshot = Effect.fn("BotService.writeHomeFileWithSnapshot")(function* (
    input: BotRepository.WriteHomeFileInput,
  ) {
    yield* assertOrdinaryHomePath(input.path);
    const protectedWrite = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // A replayed request returns the stored revision; it must not be re-validated against
      // tombstones added after the original write, and it changes no state.
      const clientRequestId = input.clientRequestId?.trim() ?? "";
      if (clientRequestId.length > 0) {
        const existing = yield* sql<{ readonly revision: number }>`
          SELECT revision FROM bot_memory_revisions
          WHERE bot_id = ${input.botId} AND client_request_id = ${clientRequestId}
          LIMIT 1
        `;
        if (existing[0] !== undefined) {
          return yield* repository.writeHomeFile(input);
        }
      }
      const memoryState = yield* BotMemoryState.readBotMemoryState(sql, input.botId);
      const beforeRows = yield* sql<{ readonly content: string }>`
        SELECT content FROM bot_home_files
        WHERE bot_id = ${input.botId} AND path = ${input.path}
        LIMIT 1
      `;
      const now = yield* DateTime.now;
      const guarded = BotMemoryWriteGuard.checkBotMemoryWrite({
        path: input.path,
        beforeContent: beforeRows[0]?.content ?? "",
        content: input.content,
        state: memoryState,
        now: DateTime.toEpochMillis(now),
        sourceKind: "owner_manual",
      });
      if (!guarded.allowed) {
        return yield* new BotRepository.BotValidationError({
          field: "content",
          reason: guarded.violation.detail,
        });
      }
      // The repository refuses a write this machine is not the Home writer for, so creation-time
      // seeding, the ws RPC and every other caller share one gate.
      const written = yield* repository.writeHomeFile(input);
      if (!written.replayed && input.path === "MEMORY.md") {
        const cleared = BotMemoryState.clearTidyUpRemovalsForContent(memoryState, written.content);
        if (cleared.cleared > 0) {
          yield* BotMemoryState.writeBotMemoryState(
            sql,
            input.botId,
            cleared.state,
            DateTime.formatIso(now),
          );
        }
      }
      return written;
    });
    const result = Option.isNone(database)
      ? yield* repository.writeHomeFile(input)
      : yield* database.value
          .transaction(protectedWrite)
          .pipe(Effect.mapError((cause) => storageError("writeHomeFile", cause)));
    // A replayed request returns the stored revision without writing, so syncing it would push
    // an old payload over newer snapshot state.
    if (!result.replayed) {
      yield* syncHomeFile(result.botId, result.path, result.content, result.revision);
    }
    return result;
  });

  const undoMemoryRevisionWithSnapshot = Effect.fn("BotService.undoMemoryRevisionWithSnapshot")(
    function* (input: BotRepository.UndoMemoryRevisionInput) {
      const protectedUndo = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const targetRows = yield* sql<{
          readonly path: string;
        }>`
          SELECT path FROM bot_memory_revisions
          WHERE bot_id = ${input.botId} AND revision = ${input.revision}
          LIMIT 1
        `;
        const target = targetRows[0];
        if (target === undefined) {
          return yield* repository.undoMemoryRevision(input);
        }
        yield* assertOrdinaryHomePath(target.path);
        const result = yield* repository.undoMemoryRevision(input);
        if (!result.replayed) {
          const now = yield* DateTime.now;
          const memoryState = yield* BotMemoryState.readBotMemoryState(sql, input.botId);
          const cleared = BotMemoryState.clearBotMemoryProtectionForRestoredContent(
            memoryState,
            result.content,
          );
          if (cleared.clearedTombstones > 0 || cleared.clearedTidyUpRemovals > 0) {
            yield* BotMemoryState.writeBotMemoryState(
              sql,
              result.botId,
              cleared.state,
              DateTime.formatIso(now),
            );
          }
        }
        return result;
      });
      const result = Option.isNone(database)
        ? yield* repository.undoMemoryRevision(input)
        : yield* database.value
            .transaction(protectedUndo)
            .pipe(Effect.mapError((cause) => storageError("undoMemoryRevision", cause)));
      yield* syncHomeFile(result.botId, result.path, result.content, result.revision);
      return result;
    },
  );

  /**
   * The creation-time conversation facts belong to the create request itself: they are written in
   * the same transaction that completes it, so a replay never re-runs them. Re-seeding after a
   * replay would push the payload's old SOUL.md over edits made since the Bot was created.
   */
  const seedConversation = Effect.fn("BotService.seedConversation")(function* (input: {
    readonly botId: string;
    readonly homeChatId: string;
    readonly conversation: BotConversationSeed;
    readonly soulContent: string | null;
    readonly clientRequestId: string | undefined;
  }) {
    if (input.soulContent !== null) {
      yield* writeHomeFileWithSnapshot({
        botId: input.botId,
        path: BOT_SOUL_PATH,
        content: input.soulContent,
        ...(input.clientRequestId === undefined
          ? {}
          : { clientRequestId: `${input.clientRequestId}:soul` }),
      });
    }
    const timeZone = normalizeTimeZone(input.conversation.timeZone);
    const kickoffSource = input.conversation.kickoffSource ?? "blank";
    const goal = trimOrNull(input.conversation.goal);
    yield* runInBotDatabase(
      "seedConversation",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE bots
            SET
              default_time_zone = COALESCE(default_time_zone, ${timeZone}),
              kickoff_source = COALESCE(kickoff_source, ${kickoffSource}),
              kickoff_status = COALESCE(kickoff_status, 'pending'),
              updated_at = ${nowIso}
            WHERE bot_id = ${input.botId}
          `;
          const chatRows = yield* sql<{ readonly metadata_json: string }>`
            SELECT metadata_json FROM chats WHERE chat_id = ${input.homeChatId} LIMIT 1
          `;
          const existingMetadata = parseMetadataJson(chatRows[0]?.metadata_json);
          const metadata = {
            ...existingMetadata,
            ...(goal === null ? {} : { goal }),
            ...(input.conversation.modelSelection === undefined ||
            input.conversation.modelSelection === null
              ? {}
              : { modelSelection: input.conversation.modelSelection }),
          };
          yield* sql`
            UPDATE chats
            SET metadata_json = ${encodeJson(metadata)}, updated_at = ${nowIso}
            WHERE chat_id = ${input.homeChatId}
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
              ${input.homeChatId},
              1,
              ${input.botId},
              '',
              '',
              'preparing',
              ${conversationBindingCommandId(input.homeChatId, 1)},
              0,
              NULL,
              ${nowIso},
              ${nowIso}
            )
            ON CONFLICT (chat_id, generation) DO NOTHING
          `;
        }),
      ),
    );
  });

  const seedSchedule = Effect.fn("BotService.seedSchedule")(function* (params: {
    readonly botId: string;
    readonly templateId: string;
    readonly schedule: BotTemplateSchedule;
    readonly timeZone: string;
    readonly chatId: string;
    readonly clientRequestId?: string | undefined;
    readonly onSeedSchedule?: SeedScheduleHook | undefined;
  }) {
    if (params.onSeedSchedule !== undefined) {
      yield* params.onSeedSchedule({
        botId: params.botId,
        templateId: params.templateId,
        schedule: params.schedule,
        timeZone: params.timeZone,
      });
    }
    return yield* repository.upsertAutomation({
      automationId: `${params.botId}:${params.templateId}:${params.schedule.id}`,
      botId: params.botId,
      chatId: params.chatId,
      kind: "schedule",
      name: params.schedule.what,
      description: params.schedule.when,
      schedule: params.schedule.rrule,
      timeZone: params.timeZone,
      enabled: false,
      status: "paused",
      config: {
        templateId: params.templateId,
        scheduleId: params.schedule.id,
        when: params.schedule.when,
        what: params.schedule.what,
        prompt: params.schedule.prompt,
      },
    });
  });

  const createBotBlank: BotService["Service"]["createBotBlank"] = Effect.fn(
    "BotService.createBotBlank",
  )(function* (input) {
    const identity = createIdentity(
      BOT_CREATE_OPERATION,
      input.callerNamespace,
      input.clientRequestId,
      {
        operation: BOT_CREATE_OPERATION,
        kind: "blank",
        name: input.name.trim(),
        templateId: null,
        customTemplateId: null,
        mascot: trimOrNull(input.mascot),
        description: null,
        modelSelection: input.conversation?.modelSelection ?? null,
        projectBindings: normalizeProjectBindings(input.projectBindings),
        defaultMachine: trimOrNull(input.defaultMachine),
        activeEpoch: input.activeEpoch ?? 1,
        timeZone: trimOrNull(input.conversation?.timeZone),
        seedSchedules: [],
        soulContent: trimOrNull(input.conversation?.soulContent),
        ...(trimOrNull(input.conversation?.goal) === null
          ? {}
          : { goal: trimOrNull(input.conversation?.goal) }),
        ...((input.conversation?.kickoffSource ?? "blank") === "blank"
          ? {}
          : { kickoffSource: input.conversation?.kickoffSource ?? "blank" }),
        memoryContent: null,
        setup: null,
        explicitBotId: trimOrNull(input.botId),
      },
    );
    return yield* runCreateTransaction(
      "createBotBlank",
      Effect.gen(function* () {
        const replay = yield* lookupCreationReplay(identity, []);
        if (replay !== null) return replay;
        const bot = yield* createRequestedBot(identity, {
          name: input.name,
          botId: input.botId,
          projectBindings: input.projectBindings,
          defaultMachine: input.defaultMachine,
          mascot: input.mascot,
          activeEpoch: input.activeEpoch,
          ...creationModelPreferences(input.conversation?.modelSelection),
        });
        const homeChat = yield* openOrGetHomeChat(bot.botId);
        yield* enqueueFirstGreeting({
          botId: bot.botId,
          botEpoch: bot.activeEpoch,
          environmentId: input.conversation?.environmentId,
        });
        if (input.conversation !== undefined) {
          yield* seedConversation({
            botId: bot.botId,
            homeChatId: homeChat.chatId,
            conversation: input.conversation,
            soulContent: trimOrNull(input.conversation.soulContent),
            clientRequestId: identity.clientRequestId,
          });
        }
        yield* completeCreationRequest(identity, bot.botId, homeChat.chatId);
        return { bot, homeChat, skills: [], automations: [] } satisfies BotCreationResult;
      }),
    );
  });

  const createBotFromTemplate: BotService["Service"]["createBotFromTemplate"] = Effect.fn(
    "BotService.createBotFromTemplate",
  )(function* (input) {
    const template = botTemplate(input.templateId);
    if (template === null) {
      return yield* new BotRepository.BotValidationError({
        field: "templateId",
        reason: `unknown template ${input.templateId}`,
      });
    }
    const timeZone = normalizeTimeZone(input.conversation?.timeZone ?? input.timeZone);
    const skillPaths = template.skills.map(skillPath);
    const setup = {
      templateId: template.id,
      name: template.name,
      line: template.line,
      firstChat: template.firstChat,
      watches: template.watches,
      does: template.does,
      reports: template.reports,
      connectors: template.connectors,
      needsSetup: template.needsSetup ?? null,
      schedules: template.schedules,
      events: template.events,
      skills: template.skills,
    };
    const identity = createIdentity(
      BOT_CREATE_OPERATION,
      input.callerNamespace,
      input.clientRequestId,
      {
        operation: BOT_CREATE_OPERATION,
        kind: "template",
        templateId: template.id,
        customTemplateId: null,
        name: (input.name ?? template.name).trim(),
        mascot: trimOrNull(input.mascot ?? template.mascot),
        description: null,
        modelSelection: input.conversation?.modelSelection ?? null,
        projectBindings: normalizeProjectBindings(input.projectBindings),
        defaultMachine: trimOrNull(input.defaultMachine),
        timeZone,
        seedSchedules: template.schedules,
        skills: template.skills.map((skill) => ({
          name: skill,
          path: skillPath(skill),
          content: BOT_TEMPLATE_SKILL_TEXT[skill],
        })),
        soulContent: trimOrNull(input.conversation?.soulContent),
        ...(trimOrNull(input.conversation?.goal) === null
          ? {}
          : { goal: trimOrNull(input.conversation?.goal) }),
        ...((input.conversation?.kickoffSource ?? "template") === "template"
          ? {}
          : { kickoffSource: input.conversation?.kickoffSource ?? "template" }),
        memoryContent: null,
        setup,
        explicitBotId: trimOrNull(input.botId),
      },
    );
    const requestClientRequestId = (suffix: string): string | undefined =>
      identity.clientRequestId === undefined ? undefined : `${identity.clientRequestId}:${suffix}`;
    return yield* runCreateTransaction(
      "createBotFromTemplate",
      Effect.gen(function* () {
        const replay = yield* lookupCreationReplay(identity, skillPaths);
        if (replay !== null) return replay;
        const bot = yield* createRequestedBot(identity, {
          name: input.name ?? template.name,
          templateId: template.id,
          botId: input.botId,
          projectBindings: input.projectBindings,
          defaultMachine: input.defaultMachine,
          mascot: input.mascot ?? template.mascot,
          ...creationModelPreferences(input.conversation?.modelSelection),
        });
        const homeChat = yield* openOrGetHomeChat(bot.botId);
        yield* enqueueFirstGreeting({
          botId: bot.botId,
          botEpoch: bot.activeEpoch,
          environmentId: input.conversation?.environmentId,
        });
        const skills: string[] = [];
        for (const skill of template.skills) {
          yield* writeHomeFileWithSnapshot({
            botId: bot.botId,
            path: skillPath(skill),
            content: BOT_TEMPLATE_SKILL_TEXT[skill],
            clientRequestId: requestClientRequestId(`skill:${skill}`),
          });
          skills.push(skillPath(skill));
        }
        yield* writeHomeFileWithSnapshot({
          botId: bot.botId,
          path: BOT_TEMPLATE_SETUP_FILE,
          content: encodeJson(setup),
          clientRequestId: requestClientRequestId("setup"),
        });
        const automations = yield* Effect.forEach(template.schedules, (schedule) =>
          seedSchedule({
            botId: bot.botId,
            templateId: template.id,
            schedule,
            timeZone,
            chatId: homeChat.chatId,
            clientRequestId: identity.clientRequestId,
            onSeedSchedule: input.onSeedSchedule,
          }),
        );
        if (input.conversation !== undefined) {
          yield* seedConversation({
            botId: bot.botId,
            homeChatId: homeChat.chatId,
            conversation: input.conversation,
            soulContent: trimOrNull(input.conversation.soulContent),
            clientRequestId: identity.clientRequestId,
          });
        }
        yield* completeCreationRequest(identity, bot.botId, homeChat.chatId);
        return { bot, homeChat, skills, automations } satisfies BotCreationResult;
      }),
    );
  });

  const createBotFromCustomTemplate: BotService["Service"]["createBotFromCustomTemplate"] =
    Effect.fn("BotService.createBotFromCustomTemplate")(function* (input) {
      const templates = yield* repository.listCustomTemplates();
      const record = templates.find((candidate) => candidate.templateId === input.templateId);
      if (record === undefined) {
        return yield* new BotRepository.BotNotFoundError({
          entity: "template",
          id: input.templateId,
        });
      }
      const definition = yield* resolveCustomTemplate(record);
      const timeZone = normalizeTimeZone(input.conversation?.timeZone ?? input.timeZone);
      const skillPaths = definition.skills.map((skill) => skillPath(skill.name));
      const identity = createIdentity(
        BOT_CREATE_OPERATION,
        input.callerNamespace,
        input.clientRequestId,
        {
          operation: BOT_CREATE_OPERATION,
          kind: "custom-template",
          templateId: record.templateId,
          customTemplateId: record.templateId,
          name: (input.name ?? record.name).trim(),
          mascot: trimOrNull(input.mascot ?? record.mascot ?? undefined),
          description: record.description,
          modelSelection: input.conversation?.modelSelection ?? null,
          projectBindings: normalizeProjectBindings(input.projectBindings),
          defaultMachine: trimOrNull(input.defaultMachine),
          timeZone,
          seedSchedules: definition.schedules,
          skills: definition.skills.map((skill) => ({
            name: skill.name,
            path: skillPath(skill.name),
            content: skill.content,
          })),
          soulContent: trimOrNull(input.conversation?.soulContent) ?? definition.soul ?? null,
          ...(trimOrNull(input.conversation?.goal) === null
            ? {}
            : { goal: trimOrNull(input.conversation?.goal) }),
          ...((input.conversation?.kickoffSource ?? "template") === "template"
            ? {}
            : { kickoffSource: input.conversation?.kickoffSource ?? "template" }),
          memoryContent: definition.memory ?? null,
          setup: definition.setup ?? null,
          explicitBotId: trimOrNull(input.botId),
        },
      );
      const requestClientRequestId = (suffix: string): string | undefined =>
        identity.clientRequestId === undefined
          ? undefined
          : `${identity.clientRequestId}:${suffix}`;
      return yield* runCreateTransaction(
        "createBotFromCustomTemplate",
        Effect.gen(function* () {
          const replay = yield* lookupCreationReplay(identity, skillPaths);
          if (replay !== null) return replay;
          const bot = yield* createRequestedBot(identity, {
            name: input.name ?? record.name,
            templateId: record.templateId,
            botId: input.botId,
            projectBindings: input.projectBindings,
            defaultMachine: input.defaultMachine,
            mascot: input.mascot ?? record.mascot ?? undefined,
            ...creationModelPreferences(input.conversation?.modelSelection),
          });
          const homeChat = yield* openOrGetHomeChat(bot.botId);
          yield* enqueueFirstGreeting({
            botId: bot.botId,
            botEpoch: bot.activeEpoch,
            environmentId: input.conversation?.environmentId,
          });
          const skills: string[] = [];
          for (const skill of definition.skills) {
            yield* writeHomeFileWithSnapshot({
              botId: bot.botId,
              path: skillPath(skill.name),
              content: skill.content,
              clientRequestId: requestClientRequestId(`skill:${skill.name}`),
            });
            skills.push(skillPath(skill.name));
          }
          if (definition.memory !== undefined) {
            yield* writeHomeFileWithSnapshot({
              botId: bot.botId,
              path: BOT_MEMORY_PATH,
              content: definition.memory,
              clientRequestId: requestClientRequestId("memory"),
            });
          }
          if (definition.setup !== undefined) {
            yield* writeHomeFileWithSnapshot({
              botId: bot.botId,
              path: BOT_TEMPLATE_SETUP_FILE,
              content: encodeJson(definition.setup),
              clientRequestId: requestClientRequestId("setup"),
            });
          }
          const automations = yield* Effect.forEach(definition.schedules, (schedule) =>
            seedSchedule({
              botId: bot.botId,
              templateId: record.templateId,
              schedule,
              timeZone,
              chatId: homeChat.chatId,
              clientRequestId: identity.clientRequestId,
              onSeedSchedule: input.onSeedSchedule,
            }),
          );
          if (input.conversation !== undefined) {
            yield* seedConversation({
              botId: bot.botId,
              homeChatId: homeChat.chatId,
              conversation: input.conversation,
              // One SOUL.md write per request: the caller's override replaces the template's soul
              // instead of racing it under the same client request id.
              soulContent: trimOrNull(input.conversation.soulContent) ?? definition.soul ?? null,
              clientRequestId: identity.clientRequestId,
            });
          } else if (definition.soul !== undefined) {
            yield* writeHomeFileWithSnapshot({
              botId: bot.botId,
              path: BOT_SOUL_PATH,
              content: definition.soul,
              clientRequestId: requestClientRequestId("soul"),
            });
          }
          yield* completeCreationRequest(identity, bot.botId, homeChat.chatId);
          return { bot, homeChat, skills, automations } satisfies BotCreationResult;
        }),
      );
    });

  const copyBot: BotService["Service"]["copyBot"] = Effect.fn("BotService.copyBot")(
    function* (input) {
      const identity = createIdentity(
        BOT_COPY_OPERATION,
        input.callerNamespace,
        input.clientRequestId,
        {
          operation: BOT_COPY_OPERATION,
          kind: "copy",
          sourceBotId: input.sourceBotId.trim(),
          name: input.name.trim(),
          includeMemory: input.includeMemory,
          projectBindings:
            input.projectBindings === undefined
              ? { kind: "inherit" }
              : { kind: "set", value: normalizeProjectBindings(input.projectBindings) },
          defaultMachine:
            input.defaultMachine === undefined
              ? { kind: "inherit" }
              : { kind: "set", value: trimOrNull(input.defaultMachine) },
          mascot:
            input.mascot === undefined
              ? { kind: "inherit" }
              : { kind: "set", value: trimOrNull(input.mascot) },
          explicitBotId: trimOrNull(input.botId),
        },
      );
      const requestClientRequestId = (suffix: string): string | undefined =>
        identity.clientRequestId === undefined
          ? undefined
          : `${identity.clientRequestId}:${suffix}`;
      return yield* repository.transaction(
        "copyBot",
        Effect.gen(function* () {
          const source = yield* repository.getBot(input.sourceBotId);
          // The authoritative list of Home files is the source Bot's own row set, never a
          // hardcoded SOUL.md/MEMORY.md pair: skills and memory notes live in subdirectories.
          const sourceHomeFiles = yield* runInBotDatabase(
            "copyBot",
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql<{ readonly path: string; readonly content: string }>`
                SELECT path, content
                FROM bot_home_files
                WHERE bot_id = ${source.botId}
                ORDER BY path ASC
              `,
            ),
          );
          const sourceMemoryState = yield* runInBotDatabase(
            "copyBot",
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              BotMemoryState.readBotMemoryState(sql, source.botId),
            ),
          );
          const portableSourceFiles = sourceHomeFiles
            .filter((file) => isPortableCopiedHomePath(file.path))
            .map((file) => ({
              path: file.path,
              content: BotMemoryGuard.filterForgottenLines(
                file.content,
                sourceMemoryState.forgotten,
              ).content,
            }));
          const skillPaths = portableSourceFiles
            .filter((file) => file.path.startsWith("skills/"))
            .map((file) => file.path);
          const replay = yield* lookupCreationReplay(identity, skillPaths);
          if (replay !== null) return replay;
          const bot = yield* createRequestedBot(identity, {
            name: input.name,
            templateId: source.templateId,
            botId: input.botId,
            projectBindings: input.projectBindings ?? source.projectBindings,
            defaultMachine:
              input.defaultMachine === undefined ? source.defaultMachine : input.defaultMachine,
            mascot: input.mascot === undefined ? source.mascot : input.mascot,
          });
          const homeChat = yield* openOrGetHomeChat(bot.botId);
          yield* enqueueFirstGreeting({
            botId: bot.botId,
            botEpoch: bot.activeEpoch,
            environmentId: undefined,
          });
          const filesToCopy = portableSourceFiles.filter(
            (file) => input.includeMemory || isAlwaysCopiedHomePath(file.path),
          );
          const skills: string[] = [];
          for (const file of filesToCopy) {
            yield* writeHomeFileWithSnapshot({
              botId: bot.botId,
              path: file.path,
              content: file.content,
              clientRequestId: requestClientRequestId(`home:${file.path}`),
            });
            if (file.path.startsWith("skills/")) skills.push(file.path);
          }

          const sourceChats = yield* repository.listChats(source.botId);
          const sourceHomeChatId =
            sourceChats.find((chat) => chat.kind === "home" && chat.status === "open")?.chatId ??
            sourceChats.find((chat) => chat.kind === "home")?.chatId ??
            null;
          const sourceAutomations = yield* repository.listAutomations(source.botId);
          const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
          const automations = yield* Effect.forEach(sourceAutomations, (automation) => {
            const sanitized = sanitizeCopiedAutomation({
              automation,
              sourceBotId: source.botId,
              targetBotId: bot.botId,
              sourceHomeChatId,
              targetHomeChatId: homeChat.chatId,
              nowMillis,
            });
            return repository.upsertAutomation({
              automationId: `${bot.botId}:copy:${automation.automationId}`,
              botId: bot.botId,
              chatId: sanitized.chatId,
              kind: automation.kind,
              name: automation.name,
              description: automation.description,
              schedule: automation.schedule,
              timeZone: automation.timeZone,
              enabled: sanitized.enabled,
              status: sanitized.status,
              eventSource: automation.eventSource,
              eventName: automation.eventName,
              config: sanitized.config,
            });
          });
          yield* completeCreationRequest(identity, bot.botId, homeChat.chatId);
          return { bot, homeChat, skills, automations } satisfies BotCreationResult;
        }),
      );
    },
  );

  const resetHomeChat: BotService["Service"]["resetHomeChat"] = Effect.fn(
    "BotService.resetHomeChat",
  )(function* (botId, options = {}) {
    return yield* repository.resetHomeChat({
      botId,
      chatId: options.chatId,
      title: options.title,
      metadata: options.metadata,
    });
  });

  const openSideChat: BotService["Service"]["openSideChat"] = Effect.fn("BotService.openSideChat")(
    function* (botId, title) {
      const home = yield* openOrGetHomeChat(botId);
      return yield* repository.createChat({
        botId,
        kind: "side",
        title,
        parentChatId: home.chatId,
        metadata: { parentChatId: home.chatId },
      });
    },
  );

  const closeSideChat: BotService["Service"]["closeSideChat"] = Effect.fn(
    "BotService.closeSideChat",
  )(function* (input) {
    const chats = yield* repository.listChats(input.botId);
    const side = chats.find((chat) => chat.chatId === input.chatId);
    if (side === undefined) {
      return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: input.chatId });
    }
    if (side.kind !== "side") {
      return yield* new BotRepository.BotValidationError({
        field: "chatId",
        reason: "must reference a side chat",
      });
    }
    const home = yield* openOrGetHomeChat(input.botId);
    const homeTarget: BotChatTarget = {
      id: home.chatId,
      kind: "home",
      open: home.status === "open",
      sessionId: home.status === "open" ? home.chatId : null,
      title: home.title,
    };
    const reason = input.reason ?? "closed";
    // One transaction migrates every active worker, item, wait and outbox route to Home, closes
    // the side chat and its bindings, and records a summary action addressed to Home.
    const closed = yield* runInBotDatabase(
      "closeSideChat",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* BotActionOutbox.initOutboxSchema;
          // The database, not the caller, is authoritative about what this side chat still owns:
          // a close must hand over the work that really exists.
          const bindingRows = yield* sql<{ readonly thread_id: string }>`
            SELECT thread_id
            FROM chat_bindings
            WHERE chat_id = ${input.chatId}
            ORDER BY generation ASC
          `;
          const bindingThreadIds = [
            ...new Set(
              bindingRows
                .map((row) => row.thread_id)
                .filter((threadId) => threadId.trim().length > 0),
            ),
          ];
          const chatRunRows = yield* sql<{ readonly run_id: string }>`
            SELECT run_id
            FROM chat_runs
            WHERE bot_id = ${input.botId}
              AND chat_id = ${input.chatId}
              AND status NOT IN ('completed', 'failed', 'cancelled')
            ORDER BY created_at ASC, rowid ASC, run_id ASC
          `;
          const automationRunRows = yield* sql<{ readonly run_id: string }>`
            SELECT run_id
            FROM bot_automation_runs
            WHERE bot_id = ${input.botId}
              AND (execution_chat_id = ${input.chatId} OR delivery_chat_id = ${input.chatId})
              AND status IN ('pending', 'dispatching', 'dispatched')
            ORDER BY created_at ASC, rowid ASC, run_id ASC
          `;
          const activeWaitRows = yield* sql<{
            readonly wait_id: string;
            readonly kind: string;
          }>`
            SELECT wait_id, kind
            FROM waits
            WHERE bot_id = ${input.botId}
              AND chat_id = ${input.chatId}
              AND status = 'active'
            ORDER BY created_at ASC, rowid ASC, wait_id ASC
          `;
          const activeSystemWaitIds = activeWaitRows
            .filter((row) => SYSTEM_WAIT_KINDS.has(row.kind))
            .map((row) => row.wait_id);
          const activeOwnerWaitIds = activeWaitRows
            .filter((row) => !SYSTEM_WAIT_KINDS.has(row.kind))
            .map((row) => row.wait_id);

          // A message that can only be sent into the closing side chat's own thread would
          // otherwise dispatch against a thread nothing is bound to any more. A pending one is
          // cancelled with provenance; a claimed or already-dispatched one is never guessed at.
          const closingOutboxRows = yield* sql<{
            readonly action_id: string;
            readonly status: string;
            readonly target_thread_id: string | null;
          }>`
            SELECT action_id, status, target_thread_id
            FROM bot_outbox_actions
            WHERE bot_id = ${input.botId}
              AND status IN ('pending', 'claimed', 'dispatched_unknown')
              AND (
                item_id IN (
                  SELECT item_id FROM items
                  WHERE bot_id = ${input.botId} AND chat_id = ${input.chatId}
                )
                OR ${sql.in("target_thread_id", bindingThreadIds)}
              )
            ORDER BY created_at ASC, rowid ASC, action_id ASC
          `;
          const targetsClosingThread = (row: {
            readonly target_thread_id: string | null;
          }): boolean =>
            row.target_thread_id !== null && bindingThreadIds.includes(row.target_thread_id);
          const cancelledOutboxActionIds = closingOutboxRows
            .filter((row) => row.status === "pending" && targetsClosingThread(row))
            .map((row) => row.action_id);
          const unresolvedOutboxActionIds = closingOutboxRows
            .filter((row) => row.status !== "pending" && targetsClosingThread(row))
            .map((row) => row.action_id);
          if (cancelledOutboxActionIds.length > 0) {
            yield* sql`
              UPDATE bot_outbox_actions
              SET
                status = 'cancelled',
                lease_id = NULL,
                lease_expires_at = NULL,
                last_error = ${`Cancelled: side chat ${input.chatId} closed; handed over to ${home.chatId}`},
                updated_at = ${nowIso}
              WHERE bot_id = ${input.botId}
                AND status = 'pending'
                AND ${sql.in("action_id", cancelledOutboxActionIds)}
            `;
          }

          const workerRows = yield* sql<{
            readonly worker_id: string;
            readonly item_id: string;
          }>`
            SELECT worker_id, item_id
            FROM bot_workers
            WHERE bot_id = ${input.botId}
              AND (
                chat_id = ${input.chatId}
                OR item_id IN (
                  SELECT item_id FROM items
                  WHERE bot_id = ${input.botId} AND chat_id = ${input.chatId}
                )
              )
            ORDER BY created_at ASC, rowid ASC, worker_id ASC
          `;
          const migratedWorkerIds = workerRows.map((row) => row.worker_id);
          yield* sql`
            UPDATE bot_workers
            SET chat_id = ${home.chatId}, updated_at = ${nowIso}
            WHERE bot_id = ${input.botId} AND chat_id = ${input.chatId}
          `;

          const itemRows = yield* sql<{ readonly item_id: string }>`
            SELECT item_id
            FROM items
            WHERE bot_id = ${input.botId}
              AND chat_id = ${input.chatId}
              AND status NOT IN ('done', 'canceled')
            ORDER BY created_at ASC, rowid ASC, item_id ASC
          `;
          const migratedItemIds = itemRows.map((row) => row.item_id);
          for (const itemId of migratedItemIds) {
            // Origin provenance lives in an item link: items keep one active chat_id.
            yield* sql`
              INSERT OR IGNORE INTO item_links (item_id, kind, ref, label, created_at)
              VALUES (${itemId}, 'chat-origin', ${input.chatId}, ${`Original chat ${input.chatId}`}, ${nowIso})
            `;
          }
          yield* sql`
            UPDATE items
            SET chat_id = ${home.chatId}, updated_at = ${nowIso}
            WHERE bot_id = ${input.botId}
              AND chat_id = ${input.chatId}
              AND status NOT IN ('done', 'canceled')
          `;

          const migratedWaitIds = activeWaitRows.map((row) => row.wait_id);
          yield* sql`
            UPDATE waits
            SET chat_id = ${home.chatId}, updated_at = ${nowIso}
            WHERE bot_id = ${input.botId}
              AND chat_id = ${input.chatId}
              AND status = 'active'
          `;

          // An in-flight automation run keeps executing, so its delivery (and, while it is still
          // pending, its execution) route follows the work to Home instead of a closed chat.
          const migratedAutomationRunIds = automationRunRows.map((row) => row.run_id);
          if (migratedAutomationRunIds.length > 0) {
            yield* sql`
              UPDATE bot_automation_runs
              SET delivery_chat_id = ${home.chatId}, updated_at = ${nowIso}
              WHERE bot_id = ${input.botId}
                AND delivery_chat_id = ${input.chatId}
                AND status IN ('pending', 'dispatching', 'dispatched')
            `;
            yield* sql`
              UPDATE bot_automation_runs
              SET execution_chat_id = ${home.chatId}, updated_at = ${nowIso}
              WHERE bot_id = ${input.botId}
                AND execution_chat_id = ${input.chatId}
                AND status = 'pending'
            `;
          }

          const pendingOutboxActionIds: Array<string> = [];
          for (const itemId of migratedItemIds) {
            const outboxRows = yield* sql<{ readonly action_id: string }>`
              SELECT action_id
              FROM bot_outbox_actions
              WHERE bot_id = ${input.botId}
                AND item_id = ${itemId}
                AND status = 'pending'
              ORDER BY created_at ASC, rowid ASC, action_id ASC
            `;
            for (const row of outboxRows) {
              if (!pendingOutboxActionIds.includes(row.action_id)) {
                pendingOutboxActionIds.push(row.action_id);
              }
            }
          }

          const closedChat = yield* repository.closeChat(input.chatId);
          yield* sql`
            UPDATE chat_bindings
            SET status = 'closed', is_current = 0, updated_at = ${nowIso}
            WHERE chat_id = ${input.chatId}
          `;

          const bot = yield* repository.getBot(input.botId);
          const homeBindingRows = yield* sql<{
            readonly environment_id: string;
            readonly thread_id: string;
          }>`
            SELECT environment_id, thread_id
            FROM chat_bindings
            WHERE chat_id = ${home.chatId}
              AND is_current = 1
              AND status = 'ready'
            LIMIT 1
          `;
          const homeBinding = homeBindingRows[0];
          const coordinatorRows = yield* sql<{ readonly active_machine_id: string }>`
            SELECT active_machine_id
            FROM bot_coordinator_state
            WHERE bot_id = ${input.botId}
            LIMIT 1
          `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<{ active_machine_id: string }>));
          const capturedEnvironmentId = yield* resolveLocalEnvironmentId();
          // A summary this machine cannot address would sit undrained forever, so it is skipped
          // rather than pinned to a placeholder environment no coordinator owns.
          const targetEnvironmentId =
            [
              homeBinding?.environment_id ?? "",
              coordinatorRows[0]?.active_machine_id ?? "",
              capturedEnvironmentId ?? "",
            ]
              .map((candidate) => candidate.trim())
              .find((candidate) => candidate.length > 0) ?? null;
          const targetThreadId =
            homeBinding !== undefined && homeBinding.thread_id.length > 0
              ? homeBinding.thread_id
              : null;
          const clean =
            migratedWorkerIds.length === 0 &&
            migratedItemIds.length === 0 &&
            migratedWaitIds.length === 0 &&
            pendingOutboxActionIds.length === 0 &&
            cancelledOutboxActionIds.length === 0 &&
            unresolvedOutboxActionIds.length === 0 &&
            migratedAutomationRunIds.length === 0;
          // Handing over anything real means the handover happened, even when no run or wait
          // numbers exist: a migrated item, worker, automation run or retired outbox action is
          // work that moved. An empty side chat hands over nothing.
          const handover = handOverClosedSideChat({
            sideChatId: input.chatId,
            reason,
            home: homeTarget,
            pendingRuns: uniqueStrings([
              ...(input.pendingRuns ?? []),
              ...chatRunRows.map((row) => row.run_id),
              ...migratedAutomationRunIds,
            ]),
            pendingWaits: uniqueStrings([...(input.pendingWaits ?? []), ...activeOwnerWaitIds]),
            systemWaits: uniqueStrings([
              ...(input.pendingSystemWaits ?? []),
              ...activeSystemWaitIds,
            ]),
          });
          const resolvedHandover: ClosedSideChatHandoverResult = handover.ok
            ? {
                ...handover,
                handedOver:
                  handover.handedOver ||
                  migratedWorkerIds.length > 0 ||
                  migratedItemIds.length > 0 ||
                  migratedAutomationRunIds.length > 0 ||
                  cancelledOutboxActionIds.length > 0,
              }
            : handover;
          const summaryActionId = `chat-close-summary:${input.chatId}`;
          const summaryPayload = {
            kind: "side_chat_closed",
            fromChatId: input.chatId,
            toChatId: home.chatId,
            reason,
            migratedWorkerIds,
            migratedItemIds,
            migratedWaitIds,
            pendingOutboxActionIds,
            cancelledOutboxActionIds,
            unresolvedOutboxActionIds,
            migratedAutomationRunIds,
            counts: {
              workers: migratedWorkerIds.length,
              items: migratedItemIds.length,
              waits: migratedWaitIds.length,
              pendingOutboxActions: pendingOutboxActionIds.length,
              cancelledOutboxActions: cancelledOutboxActionIds.length,
              unresolvedOutboxActions: unresolvedOutboxActionIds.length,
              automationRuns: migratedAutomationRunIds.length,
            },
            clean,
            handedOver: resolvedHandover.ok ? resolvedHandover.handedOver : false,
          };
          let enqueuedActionId = "";
          if (targetEnvironmentId === null) {
            yield* Effect.logWarning(
              "Closed a side chat without a summary delivery: no environment owns this bot yet",
              { botId: input.botId, chatId: input.chatId },
            );
          } else {
            // H's own summary survives an epoch change only when this machine is the bot's Home.
            const summaryAuthority = yield* BotHomeWriterGuard.localOutboxAuthority(sql, {
              botId: input.botId,
              localMachineId: capturedEnvironmentId,
            }).pipe(Effect.orElseSucceed(() => "coordinator" as const));
            const enqueued = yield* BotActionOutbox.enqueueWithBusinessEffect(
              {
                actionId: summaryActionId,
                idempotencyKey: summaryActionId,
                targetEnvironmentId: EnvironmentId.make(targetEnvironmentId),
                targetThreadId,
                commandType: BOT_CHAT_CLOSE_SUMMARY_COMMAND_TYPE,
                payload: summaryPayload,
                itemId: null,
                botId: input.botId,
                botEpoch: bot.activeEpoch,
                controlVersion: null,
                bindingId: null,
                authority: summaryAuthority,
              },
              Effect.void,
            );
            enqueuedActionId = enqueued.actionId;
          }
          return {
            chat: closedChat,
            handover: resolvedHandover,
            migration: {
              fromChatId: input.chatId,
              toChatId: home.chatId,
              reason,
              migratedWorkerIds,
              migratedItemIds,
              migratedWaitIds,
              pendingOutboxActionIds,
              cancelledOutboxActionIds,
              unresolvedOutboxActionIds,
              migratedAutomationRunIds,
              summaryActionId: enqueuedActionId,
              clean,
            } satisfies ClosedSideChatMigrationSummary,
          };
        }),
      ),
    );
    return {
      chat: closed.chat,
      handover: closed.handover,
      migration: closed.migration,
    } satisfies CloseSideChatResult;
  });

  const readHomeFile: BotService["Service"]["readHomeFile"] = (botId, path) =>
    assertOrdinaryHomePath(path).pipe(Effect.andThen(repository.readHomeFile(botId, path)));

  const writeHomeFile: BotService["Service"]["writeHomeFile"] = (input) =>
    writeHomeFileWithSnapshot(input);

  const listMemoryRevisions: BotService["Service"]["listMemoryRevisions"] = (botId, options) =>
    repository
      .listMemoryRevisions(botId, options)
      .pipe(
        Effect.map((revisions) =>
          revisions.filter((revision) => !BotMemoryState.isBotMemoryStatePath(revision.path)),
        ),
      );

  const undoMemoryRevision: BotService["Service"]["undoMemoryRevision"] = (input) =>
    undoMemoryRevisionWithSnapshot(input);

  const listHomeWriteIntents: BotService["Service"]["listHomeWriteIntents"] = Effect.fn(
    "BotService.listHomeWriteIntents",
  )(function* (input) {
    yield* repository.getBot(input.botId);
    return yield* runInBotDatabase(
      "listHomeWriteIntents",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        BotHomeWriteIntent.listOpenBotHomeWriteIntents(sql, {
          botId: input.botId,
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.includeClosed === undefined ? {} : { includeClosed: input.includeClosed }),
        }),
      ),
    );
  });

  const verifyHomeWriteCommit = Effect.fn("BotService.verifyHomeWriteCommit")(function* (input: {
    readonly botId: string;
    readonly fallbackEpoch: number;
    readonly intent: BotHomeWriteIntent.BotHomeWriteIntent;
    readonly localMachineId: string | null;
  }) {
    const authority = yield* runInBotDatabase(
      "verifyHomeWriteCommit",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        BotHomeWriteIntentDelivery.readHomeAuthorityWithSql(sql, {
          botId: input.botId,
          localMachineId: input.localMachineId,
        }),
      ),
    );
    if (authority === null) {
      const digest = canonicalJsonDigest({
        path: input.intent.path,
        content: input.intent.content,
      });
      const committedRevision = yield* runInBotDatabase(
        "verifyHomeWriteCommit",
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const rows = yield* sql<{
              readonly revision: number;
              readonly path: string;
              readonly digest: string;
            }>`
              SELECT revision, path, digest
              FROM bot_memory_revisions
              WHERE bot_id = ${input.botId} AND client_request_id = ${input.intent.clientRequestId}
              LIMIT 1
            `;
            const row = rows[0];
            if (row === undefined) return null;
            return row.path === input.intent.path && row.digest === digest
              ? Number(row.revision)
              : null;
          }),
        ),
      );
      return committedRevision === null
        ? ({ kind: "not_committed" } as const)
        : { kind: "committed" as const, revision: committedRevision };
    }
    if (authority.unmigrated) {
      return {
        kind: "unverified" as const,
        detail: "this bot store cannot prove which machine owns Home",
      };
    }
    const homeMachineId = authority.homeMachineId;
    if (homeMachineId === null) {
      return { kind: "unverified" as const, detail: "no Home machine is recorded" };
    }
    const switchId = authority.activeSwitchId;
    if (switchId === null) {
      return {
        kind: "unverified" as const,
        detail: `bot ${input.botId} has no active switch authorizing a Home write`,
      };
    }
    if (input.localMachineId === null) {
      return { kind: "unverified" as const, detail: "this server has no environment id" };
    }
    const outcome = yield* BotHomeWriteIntentDelivery.pushHomeWriteIntentToHome({
      intent: input.intent,
      homeMachineId,
      executionEpoch: authority.activeEpoch > 0 ? authority.activeEpoch : input.fallbackEpoch,
      switchId,
      localMachineId: input.localMachineId,
      // H checks the clientRequestId replay before baseVersion, so an impossible version probes
      // commit status without ever writing an uncommitted intent.
      baseVersion: Number.MAX_SAFE_INTEGER,
    });
    if (outcome.committed) {
      return { kind: "committed" as const, revision: outcome.revision };
    }
    if (outcome.reason === "version_conflict") {
      return { kind: "not_committed" as const };
    }
    if (outcome.reason === "authority_rejected" || outcome.reason === "unknown") {
      return { kind: "unverified" as const, detail: outcome.detail };
    }
    return { kind: "unverified" as const, detail: outcome.detail };
  });

  const retryHomeWriteIntent: BotService["Service"]["retryHomeWriteIntent"] = Effect.fn(
    "BotService.retryHomeWriteIntent",
  )(function* (input) {
    const bot = yield* repository.getBot(input.botId);
    const localMachineId = yield* resolveLocalEnvironmentId();
    const snapshot = yield* runInBotDatabase(
      "retryHomeWriteIntent",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const intent = yield* BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
            botId: input.botId,
            intentId: input.intentId,
          });
          if (intent === null) {
            return yield* new BotRepository.BotNotFoundError({
              entity: "intent",
              id: input.intentId,
            });
          }
          // Only a pending row may be sent again. Committed, rejected and conflicted rows keep
          // their recorded outcome; a conflict needs a fresh read and a new intent.
          if (intent.status !== "pending") {
            return { kind: "done" as const, intent };
          }
          const authority = yield* BotHomeWriteIntentDelivery.readHomeAuthorityWithSql(sql, {
            botId: input.botId,
            localMachineId,
          });
          return { kind: "open" as const, intent, authority };
        }),
      ),
    );
    if (snapshot.kind === "done") return snapshot.intent;
    if (snapshot.authority === null) {
      // This machine is Home: keep the local commit fast path.
      const result = yield* runInBotDatabase(
        "retryHomeWriteIntent",
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const intent = yield* BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
              botId: input.botId,
              intentId: input.intentId,
            });
            if (intent === null) {
              return yield* new BotRepository.BotNotFoundError({
                entity: "intent",
                id: input.intentId,
              });
            }
            if (intent.status !== "pending") {
              return { intent, committedNow: false, replayed: false } as const;
            }
            yield* BotHomeWriterGuard.assertLocalHomeWriter(sql, {
              botId: input.botId,
              localMachineId,
              operation: "retryHomeWriteIntent",
            });
            const outcome = yield* BotHomeWriteIntent.commitHomeWrite(sql, {
              botId: intent.botId,
              path: intent.path,
              clientRequestId: intent.clientRequestId,
              baseVersion: intent.baseVersion,
              content: intent.content,
            });
            if (outcome.status === "committed") {
              const noted = yield* BotHomeWriteIntent.noteBotHomeWriteIntentAttempt(sql, {
                intentId: intent.intentId,
                status: "committed",
                committedRevision: outcome.revision,
                conflictReason: null,
                lastError: null,
              });
              return {
                intent: noted ?? intent,
                committedNow: true,
                replayed: outcome.replayed,
                committedRevision: outcome.revision,
              } as const;
            }
            if (outcome.status === "rejected") {
              const noted = yield* BotHomeWriteIntent.noteBotHomeWriteIntentAttempt(sql, {
                intentId: intent.intentId,
                status: "rejected",
                conflictReason: null,
                lastError: outcome.detail,
              });
              return {
                intent: noted ?? intent,
                committedNow: false,
                replayed: false,
                committedRevision: null,
              } as const;
            }
            const conflictReason = `Version conflict for "${intent.path}": baseVersion ${intent.baseVersion} is stale; the latest revision is ${outcome.currentVersion}. Read it again and retry with a new clientRequestId.`;
            const noted = yield* BotHomeWriteIntent.noteBotHomeWriteIntentAttempt(sql, {
              intentId: intent.intentId,
              status: "conflict",
              conflictReason,
              lastError: null,
            });
            return {
              intent: noted ?? intent,
              committedNow: false,
              replayed: false,
              committedRevision: null,
            } as const;
          }),
        ),
      );
      if (result.committedNow && !result.replayed && result.committedRevision !== null) {
        yield* syncHomeFile(
          result.intent.botId,
          result.intent.path,
          result.intent.content,
          result.committedRevision,
        );
      }
      return result.intent;
    }
    if (snapshot.authority.unmigrated) {
      yield* runInBotDatabase(
        "retryHomeWriteIntent",
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          BotHomeWriterGuard.assertLocalHomeWriter(sql, {
            botId: input.botId,
            localMachineId,
            operation: "retryHomeWriteIntent",
          }),
        ),
      );
      return snapshot.intent;
    }
    const homeMachineId = snapshot.authority.homeMachineId;
    if (homeMachineId === null) {
      return yield* new BotRepository.BotConflictError({
        entity: "bot",
        id: input.botId,
        reason: "has no recorded Home machine for the write intent",
      });
    }
    const switchId = snapshot.authority.activeSwitchId;
    if (switchId === null) {
      return yield* new BotRepository.BotConflictError({
        entity: "bot",
        id: input.botId,
        reason: `has no switch authorizing its coordinator lease, so Home ${homeMachineId} would refuse the write`,
      });
    }
    if (localMachineId === null) {
      return yield* new BotRepository.BotValidationError({
        field: "environment",
        reason: "cannot determine this server's environment id to retry the Home write",
      });
    }
    if (Option.isNone(database)) {
      return yield* new BotRepository.BotRepositoryStorageError({
        operation: "retryHomeWriteIntent",
        cause: new Error("The bot database is unavailable for this Bot service."),
      });
    }
    const delivered = yield* BotHomeWriteIntentDelivery.deliverHomeWriteIntentAttempt({
      database: database.value,
      intent: snapshot.intent,
      homeMachineId,
      executionEpoch:
        snapshot.authority.activeEpoch > 0 ? snapshot.authority.activeEpoch : bot.activeEpoch,
      switchId,
      localMachineId,
    }).pipe(Effect.mapError((cause) => storageError("retryHomeWriteIntent", cause)));
    const updated = yield* runInBotDatabase(
      "retryHomeWriteIntent",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
          botId: input.botId,
          intentId: input.intentId,
        }),
      ),
    );
    if (delivered.status === "committed") {
      yield* syncHomeFile(
        snapshot.intent.botId,
        snapshot.intent.path,
        snapshot.intent.content,
        delivered.revision,
      );
    } else if (delivered.status === "conflict" && delivered.currentContent !== undefined) {
      yield* syncHomeFile(
        snapshot.intent.botId,
        snapshot.intent.path,
        delivered.currentContent,
        delivered.currentRevision ?? delivered.currentVersion,
      ).pipe(Effect.ignore);
    }
    return updated ?? snapshot.intent;
  });

  const abandonHomeWriteIntent: BotService["Service"]["abandonHomeWriteIntent"] = Effect.fn(
    "BotService.abandonHomeWriteIntent",
  )(function* (input) {
    const bot = yield* repository.getBot(input.botId);
    const localMachineId = yield* resolveLocalEnvironmentId();
    const initial = yield* runInBotDatabase(
      "abandonHomeWriteIntent",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
          botId: input.botId,
          intentId: input.intentId,
        }),
      ),
    );
    if (initial === null) {
      return yield* new BotRepository.BotNotFoundError({
        entity: "intent",
        id: input.intentId,
      });
    }
    if (initial.status !== "pending" && initial.status !== "conflict") {
      return yield* new BotRepository.BotConflictError({
        entity: "intent",
        id: input.intentId,
        reason:
          initial.status === "committed"
            ? `is already committed at revision ${String(initial.committedRevision ?? "unknown")}; abandoning only stops local retries and cannot change a committed Home revision`
            : `is already ${initial.status}; only pending or conflicted intents can be abandoned`,
      });
    }
    const verification = yield* verifyHomeWriteCommit({
      botId: input.botId,
      fallbackEpoch: bot.activeEpoch,
      intent: initial,
      localMachineId,
    });
    if (verification.kind === "committed") {
      yield* runInBotDatabase(
        "abandonHomeWriteIntent",
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const current = yield* BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
              botId: input.botId,
              intentId: input.intentId,
            });
            if (current === null) {
              return yield* new BotRepository.BotNotFoundError({
                entity: "intent",
                id: input.intentId,
              });
            }
            if (current.status === "pending" || current.status === "conflict") {
              yield* BotHomeWriteIntent.noteBotHomeWriteIntentAttempt(sql, {
                intentId: current.intentId,
                status: "committed",
                committedRevision: verification.revision,
                conflictReason: null,
                lastError: null,
              });
            }
          }),
        ),
      );
      return yield* new BotRepository.BotConflictError({
        entity: "intent",
        id: input.intentId,
        reason: `is already committed at revision ${verification.revision}; abandoning only stops local retries and cannot change a committed Home revision`,
      });
    }
    const trimmedNote = input.note?.trim();
    const baseNote =
      trimmedNote === undefined || trimmedNote.length === 0
        ? "the owner stopped retrying this write"
        : trimmedNote;
    const note =
      verification.kind === "unverified"
        ? `${baseNote}; commit status could not be verified (提交状态未能核实): ${verification.detail}`
        : baseNote;
    return yield* runInBotDatabase(
      "abandonHomeWriteIntent",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const intent = yield* BotHomeWriteIntent.readBotHomeWriteIntentById(sql, {
            botId: input.botId,
            intentId: input.intentId,
          });
          if (intent === null) {
            return yield* new BotRepository.BotNotFoundError({
              entity: "intent",
              id: input.intentId,
            });
          }
          if (intent.status !== "pending" && intent.status !== "conflict") {
            return yield* new BotRepository.BotConflictError({
              entity: "intent",
              id: input.intentId,
              reason:
                intent.status === "committed"
                  ? `is already committed at revision ${String(intent.committedRevision ?? "unknown")}; abandoning only stops local retries and cannot change a committed Home revision`
                  : `is already ${intent.status}; only pending or conflicted intents can be abandoned`,
            });
          }
          const abandoned = yield* BotHomeWriteIntent.abandonBotHomeWriteIntent(sql, {
            botId: input.botId,
            intentId: input.intentId,
            note,
          });
          if (abandoned === null) {
            return yield* new BotRepository.BotConflictError({
              entity: "intent",
              id: input.intentId,
              reason: "is no longer pending or conflicted",
            });
          }
          return abandoned;
        }),
      ),
    );
  });

  const createItem: BotService["Service"]["createItem"] = (input) => repository.createItem(input);

  const listItems: BotService["Service"]["listItems"] = (botId, options) =>
    repository.listItems(botId, options);

  const updateItem: BotService["Service"]["updateItem"] = (input) => repository.updateItem(input);

  const addItemComment: BotService["Service"]["addItemComment"] = (input) =>
    repository.addItemComment(input);

  const linkItemResource: BotService["Service"]["linkItemResource"] = (input) =>
    repository.linkItemResource(input);

  const upsertWait: BotService["Service"]["upsertWait"] = (input) => repository.upsertWait(input);

  const resolveWait: BotService["Service"]["resolveWait"] = (input) =>
    repository.resolveWait(input);

  const getBotNow: BotService["Service"]["getBotNow"] = Effect.fn("BotService.getBotNow")(
    function* (botId, input = {}) {
      // A read must not create a Home chat. An existing open Home is only a source for its id.
      const openHomes = yield* repository.listChats(botId, { kind: "home", status: "open" });
      const homeChatId = input.homeChatId ?? openHomes[0]?.chatId;
      const items = yield* repository.listItems(botId);
      const waits = yield* repository.listActiveWaits({ botId });

      const itemNeeds: BotItemNeedInput[] = [];
      for (const item of items) {
        if (item.status !== "needs_you" && item.status !== "waiting") continue;
        itemNeeds.push({
          key: item.itemId,
          status: item.status,
          title: item.title,
          ...(item.chatId === null ? {} : { chatId: item.chatId }),
        });
      }

      const externalWaits: BotExternalWait[] = [];
      const waitAsks: BotNeed[] = [];
      for (const wait of waits) {
        const ask = typeof wait.metadata.ask === "string" ? wait.metadata.ask : wait.kind;
        const chatId = wait.chatId ?? undefined;
        if (ask === "decision" || ask === "approval" || ask === "owner-action") {
          if (ask === "approval") {
            const tool = typeof wait.metadata.tool === "string" ? wait.metadata.tool : undefined;
            waitAsks.push({
              kind: "approval",
              key: `wait:${wait.waitId}`,
              title: wait.reason,
              ...(chatId === undefined ? {} : { chatId }),
              ...(tool === undefined ? {} : { tool }),
            });
          } else {
            waitAsks.push({
              kind: ask,
              key: `wait:${wait.waitId}`,
              title: wait.reason,
              ...(chatId === undefined ? {} : { chatId }),
            });
          }
          continue;
        }
        externalWaits.push({
          key: `wait:${wait.waitId}`,
          label: wait.reason,
          reason: wait.reason,
          ...(chatId === undefined ? {} : { chatId }),
        });
      }

      return botNow({
        ...input,
        items: [...itemNeeds, ...(input.items ?? [])],
        asks: [...waitAsks, ...(input.asks ?? [])],
        externalWaits: [...externalWaits, ...(input.externalWaits ?? [])],
        ...(homeChatId === undefined ? {} : { homeChatId }),
      });
    },
  );

  const handOffThreadToBot: BotService["Service"]["handOffThreadToBot"] = (
    steps: HandOverThreadSteps,
  ): Effect.Effect<HandOverThreadOutcome> => Effect.promise(() => handOverThread(steps));

  const listTemplates: BotService["Service"]["listTemplates"] = () =>
    Effect.succeed(BOT_TEMPLATES as ReadonlyArray<BotTemplate>);

  const saveCustomTemplate: BotService["Service"]["saveCustomTemplate"] = (input) =>
    repository.saveCustomTemplate(input);

  const listCustomTemplates: BotService["Service"]["listCustomTemplates"] = () =>
    repository.listCustomTemplates();

  const deleteCustomTemplate: BotService["Service"]["deleteCustomTemplate"] = (templateId) =>
    repository.deleteCustomTemplate(templateId);

  return BotService.of({
    createBotBlank,
    createBotFromTemplate,
    createBotFromCustomTemplate,
    copyBot,
    openOrGetHomeChat,
    resetHomeChat,
    openSideChat,
    closeSideChat,
    readHomeFile,
    writeHomeFile,
    listMemoryRevisions,
    undoMemoryRevision,
    listHomeWriteIntents,
    retryHomeWriteIntent,
    abandonHomeWriteIntent,
    createItem,
    listItems,
    updateItem,
    addItemComment,
    linkItemResource,
    upsertWait,
    resolveWait,
    getBotNow,
    handOffThreadToBot,
    listTemplates,
    saveCustomTemplate,
    listCustomTemplates,
    deleteCustomTemplate,
  });
});

export class BotService extends Context.Service<
  BotService,
  {
    readonly createBotBlank: (
      input: CreateBotBlankInput,
    ) => Effect.Effect<BotCreationResult, BotRepository.BotRepositoryError>;
    readonly createBotFromTemplate: (
      input: CreateBotFromTemplateInput,
    ) => Effect.Effect<BotCreationResult, BotRepository.BotRepositoryError>;
    readonly createBotFromCustomTemplate: (
      input: CreateBotFromCustomTemplateInput,
    ) => Effect.Effect<BotCreationResult, BotRepository.BotRepositoryError>;
    readonly copyBot: (
      input: CopyBotInput,
    ) => Effect.Effect<BotCreationResult, BotRepository.BotRepositoryError>;
    readonly openOrGetHomeChat: (
      botId: string,
    ) => Effect.Effect<BotRepository.ChatRecord, BotRepository.BotRepositoryError>;
    readonly resetHomeChat: (
      botId: string,
      options?: ResetHomeChatOptions,
    ) => Effect.Effect<BotRepository.ResetHomeChatResult, BotRepository.BotRepositoryError>;
    readonly openSideChat: (
      botId: string,
      title: string,
    ) => Effect.Effect<BotRepository.ChatRecord, BotRepository.BotRepositoryError>;
    readonly closeSideChat: (
      input: CloseSideChatInput,
    ) => Effect.Effect<CloseSideChatResult, BotRepository.BotRepositoryError>;
    readonly readHomeFile: (
      botId: string,
      path: string,
    ) => Effect.Effect<BotRepository.HomeFileReadResult, BotRepository.BotRepositoryError>;
    readonly writeHomeFile: (
      input: BotRepository.WriteHomeFileInput,
    ) => Effect.Effect<BotRepository.WriteHomeFileResult, BotRepository.BotRepositoryError>;
    readonly listMemoryRevisions: (
      botId: string,
      options?: BotRepository.ListMemoryRevisionsOptions,
    ) => Effect.Effect<
      ReadonlyArray<BotRepository.MemoryRevisionRecord>,
      BotRepository.BotRepositoryError
    >;
    readonly undoMemoryRevision: (
      input: BotRepository.UndoMemoryRevisionInput,
    ) => Effect.Effect<BotRepository.UndoMemoryRevisionResult, BotRepository.BotRepositoryError>;
    readonly listHomeWriteIntents: (input: {
      readonly botId: string;
      readonly limit?: number | undefined;
      readonly includeClosed?: boolean | undefined;
    }) => Effect.Effect<
      ReadonlyArray<BotHomeWriteIntent.BotHomeWriteIntent>,
      BotRepository.BotRepositoryError
    >;
    readonly retryHomeWriteIntent: (input: {
      readonly botId: string;
      readonly intentId: string;
    }) => Effect.Effect<BotHomeWriteIntent.BotHomeWriteIntent, BotRepository.BotRepositoryError>;
    readonly abandonHomeWriteIntent: (input: {
      readonly botId: string;
      readonly intentId: string;
      readonly note?: string | undefined;
    }) => Effect.Effect<BotHomeWriteIntent.BotHomeWriteIntent, BotRepository.BotRepositoryError>;
    readonly createItem: (
      input: BotRepository.CreateItemInput,
    ) => Effect.Effect<BotRepository.ItemRecord, BotRepository.BotRepositoryError>;
    readonly listItems: (
      botId: string,
      options?: BotRepository.ListItemsOptions,
    ) => Effect.Effect<ReadonlyArray<BotRepository.ItemRecord>, BotRepository.BotRepositoryError>;
    readonly updateItem: (
      input: BotRepository.UpdateItemInput,
    ) => Effect.Effect<BotRepository.ItemRecord, BotRepository.BotRepositoryError>;
    readonly addItemComment: (
      input: BotRepository.AddItemCommentInput,
    ) => Effect.Effect<BotRepository.ItemCommentRecord, BotRepository.BotRepositoryError>;
    readonly linkItemResource: (
      input: BotRepository.LinkItemResourceInput,
    ) => Effect.Effect<BotRepository.ItemLinkRecord, BotRepository.BotRepositoryError>;
    readonly upsertWait: (
      input: BotRepository.UpsertWaitInput,
    ) => Effect.Effect<BotRepository.WaitRecord, BotRepository.BotRepositoryError>;
    readonly resolveWait: (
      input: string | BotRepository.ResolveWaitInput,
    ) => Effect.Effect<BotRepository.WaitRecord, BotRepository.BotRepositoryError>;
    readonly getBotNow: (
      botId: string,
      input?: BotNowInput,
    ) => Effect.Effect<BotNow, BotRepository.BotRepositoryError>;
    readonly handOffThreadToBot: (
      steps: HandOverThreadSteps,
    ) => Effect.Effect<HandOverThreadOutcome>;
    readonly listTemplates: () => Effect.Effect<ReadonlyArray<BotTemplate>>;
    readonly saveCustomTemplate: (
      input: SaveCustomTemplateInput,
    ) => Effect.Effect<BotRepository.CustomTemplateRecord, BotRepository.BotRepositoryError>;
    readonly listCustomTemplates: () => Effect.Effect<
      ReadonlyArray<BotRepository.CustomTemplateRecord>,
      BotRepository.BotRepositoryError
    >;
    readonly deleteCustomTemplate: (
      templateId: string,
    ) => Effect.Effect<boolean, BotRepository.BotRepositoryError>;
  }
>()("t3/bots/runtime/BotService") {}

export const layer: Layer.Layer<BotService, never, BotRepository.BotRepository> = Layer.effect(
  BotService,
  make,
);
