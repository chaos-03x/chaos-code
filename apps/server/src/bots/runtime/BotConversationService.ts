// oxlint-disable-next-line effecttsgo/node-builtin-import -- resetHomeChat mints a chat id locally before its native thread exists.
import * as NodeCrypto from "node:crypto";

import { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BotChatId, BotId } from "@t3tools/contracts/botMcp";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import {
  BindingId,
  BotCoreFailure,
  ChatGeneration,
  ControlVersion,
  OperationId,
  type ChatLocation,
  type ThreadRole,
} from "../core/BotCoreTypes.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import { ensureBotGroupMemberChatsMachineIdSchema } from "../store/BotSchema.ts";
import { botTemplate } from "../catalog/botTemplates.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotHomeAuthorityClient from "../sync/BotHomeAuthorityClient.ts";
import * as BotService from "./BotService.ts";
import * as BotTurnRouter from "./BotTurnRouter.ts";

export class BotConversationError extends Schema.TaggedError<BotConversationError>()(
  "BotConversationError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/**
 * A group chat preparation lost its room eligibility before the binding was finalized: the topic
 * was deleted, the member seat left, or the turn it served is no longer current.
 */
export class BotGroupChatIneligibleError extends Schema.TaggedError<BotGroupChatIneligibleError>()(
  "BotGroupChatIneligibleError",
  {
    groupId: Schema.String,
    threadId: Schema.String,
    reason: Schema.Literals([
      "group_not_found",
      "topic_not_found",
      "member_inactive",
      "turn_invalid",
    ]),
  },
) {
  override get message(): string {
    return `Bot group chat ${this.groupId}/${this.threadId} is no longer eligible: ${this.reason}.`;
  }
}

export const isBotGroupChatIneligibleError = Schema.is(BotGroupChatIneligibleError);

export interface BotConversationCreateInput {
  readonly name?: string | undefined;
  readonly mascot?: string | null | undefined;
  readonly templateId?: string | undefined;
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly preferredEnvironmentId?: string | undefined;
  readonly modelSelection?: ModelSelection | null | undefined;
  readonly timeZone?: string | undefined;
  readonly goal?: string | undefined;
  readonly soulContent?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly callerNamespace?: string | undefined;
  readonly botId?: string | undefined;
  readonly activeEpoch?: number | undefined;
  readonly onSeedSchedule?: BotService.SeedScheduleHook | undefined;
  /**
   * Create the Bot and its logical Home chat without launching an H thread yet; a caller about to
   * move the Bot to a reachable remote defaultMachine uses this so H never leaks an orphan thread.
   */
  readonly deferHomeThread?: boolean | undefined;
}

export interface BotChatLocationView {
  readonly chat: BotRepository.ChatRecord;
  readonly location: Option.Option<ChatLocation>;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly generation: number | null;
  readonly locationState: "preparing" | "ready" | "failed" | "closed" | undefined;
}

export type BotModelSelectionSource =
  | "explicit"
  | "explicit_default"
  | "bot_preference"
  | "legacy"
  | "environment";

export interface ResolvedBotModelSelection {
  readonly modelSelection: ModelSelection | undefined;
  readonly source: BotModelSelectionSource;
  readonly inherited: boolean;
}

export interface BotModelDefaultsView {
  readonly botDefaultModelSelection?: ModelSelection | null | undefined;
  readonly workerDefaultModelSelection?: ModelSelection | null | undefined;
}

/** Metadata marker for a deliberate chat-level model choice, never a resolved default. */
export const BOT_CHAT_MODEL_SELECTION_EXPLICIT_KEY = "modelSelectionExplicit";

export interface BotConversationCreateResult {
  readonly bot: BotRepository.BotRecord;
  readonly homeChat: BotChatLocationView;
  readonly skills: ReadonlyArray<string>;
  readonly automations: ReadonlyArray<BotRepository.AutomationRecord>;
}

export interface BotHomeChatResetInput {
  readonly botId: string;
  readonly chatId?: string | undefined;
  readonly title?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface BotHomeChatResetResult {
  readonly archivedChat: BotChatLocationView | null;
  readonly homeChat: BotChatLocationView;
}

export interface BotSideChatOpenInput {
  readonly botId: string;
  readonly title: string;
}

export interface BotGroupChatLookupInput {
  readonly botId: string;
  readonly groupId: string;
  readonly groupThreadId: string;
  readonly machineId?: string | undefined;
}

export interface BotGroupChatReadyInput extends BotGroupChatLookupInput {
  readonly title?: string | null | undefined;
  /** The group turn this preparation serves; validated with `generation` while it is in flight. */
  readonly turnId?: string | undefined;
  readonly generation?: number | undefined;
}

interface BotGroupEligibilityGuard {
  readonly groupId: string;
  readonly groupThreadId: string;
  readonly botId: string;
  readonly machineId: string;
  readonly turnId?: string | undefined;
  readonly generation?: number | undefined;
}

export interface BotSideChatCloseResult {
  readonly chat: BotChatLocationView;
  readonly handover: BotService.CloseSideChatResult["handover"];
  readonly migration: BotService.CloseSideChatResult["migration"];
}

export class BotConversationService extends Context.Service<
  BotConversationService,
  {
    readonly createBot: (
      input: BotConversationCreateInput,
    ) => Effect.Effect<
      BotConversationCreateResult,
      BotRepository.BotRepositoryError | BotConversationError
    >;
    readonly openHomeChat: (
      botId: string,
    ) => Effect.Effect<BotChatLocationView, BotRepository.BotRepositoryError>;
    readonly openSideChat: (
      input: BotSideChatOpenInput,
    ) => Effect.Effect<BotChatLocationView, BotRepository.BotRepositoryError>;
    readonly resetHomeChat: (
      input: BotHomeChatResetInput,
    ) => Effect.Effect<
      BotHomeChatResetResult,
      BotRepository.BotRepositoryError | BotConversationError
    >;
    readonly closeSideChat: (
      input: BotService.CloseSideChatInput,
    ) => Effect.Effect<BotSideChatCloseResult, BotRepository.BotRepositoryError>;
    readonly ensureChatReady: (
      botId: string,
      chatId: string,
      options?: {
        readonly runtimeMode?: RuntimeMode | undefined;
        readonly interactionMode?: ProviderInteractionMode | undefined;
      },
    ) => Effect.Effect<BotChatLocationView, BotRepository.BotRepositoryError>;
    /**
     * Activation-only chat readiness on the machine that is taking over as coordinator. The
     * coordinator row is still `recovering` while its Home chat is materialized, so this path
     * accepts a local recovering row and refuses every other inactive state.
     */
    readonly ensureActivationChatReady: (
      botId: string,
      chatId: string,
    ) => Effect.Effect<BotChatLocationView, BotRepository.BotRepositoryError>;
    /**
     * Records a binding another machine reported ready (for example the target of a committed
     * bot move) without launching any local thread.
     */
    readonly syncRemoteChatBinding: (input: {
      readonly botId: string;
      readonly chatId: string;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly generation?: number | undefined;
    }) => Effect.Effect<BotChatLocationView, BotConversationError>;
    /**
     * A bot's own background chat, one per kind, kept apart from Home. It always launches at
     * `approval-required`/`plan`: a proactive run may not write or escalate on its own.
     */
    readonly ensureProactiveChatReady: (
      botId: string,
      kind: "look_around" | "tidy_up",
    ) => Effect.Effect<BotChatLocationView, BotRepository.BotRepositoryError>;
    /**
     * The logical chat record of a proactive run, without launching a thread here. H uses it as the
     * explicit target when it forwards the run to another machine.
     */
    readonly ensureProactiveChat: (
      botId: string,
      kind: "look_around" | "tidy_up",
    ) => Effect.Effect<BotRepository.ChatRecord, BotRepository.BotRepositoryError>;
    readonly getChatView: (
      chatId: string,
    ) => Effect.Effect<BotChatLocationView, BotRepository.BotRepositoryError>;
    /** The one Bot model resolver: explicit call/chat choice, Bot default, legacy hint, environment. */
    readonly resolveChatModelSelection: (input: {
      readonly botId: string;
      readonly chatId: string;
      readonly explicitModelSelection?: ModelSelection | null | undefined;
    }) => Effect.Effect<ResolvedBotModelSelection, BotRepository.BotRepositoryError>;
    /**
     * Records a deliberate model pick on the exact bound conversation for this environment.
     * Returns false when no current ready conversation binding matches the thread.
     */
    readonly rememberExplicitChatModelSelection: (input: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<boolean, BotRepository.BotRepositoryError>;
    /** Saved model defaults for Bot RPC views, including the read-only legacy Home hint. */
    readonly describeBotModelDefaults: (
      bot: BotRepository.BotRecord,
    ) => Effect.Effect<BotModelDefaultsView, BotRepository.BotRepositoryError>;
    /** Each (group, thread, bot) gets its own `group` chat and native thread, never Home. */
    readonly ensureGroupChatReady: (
      input: BotGroupChatReadyInput,
    ) => Effect.Effect<
      BotChatLocationView,
      BotRepository.BotRepositoryError | BotGroupChatIneligibleError
    >;
    readonly getGroupChatView: (
      input: BotGroupChatLookupInput,
    ) => Effect.Effect<BotChatLocationView | null, BotRepository.BotRepositoryError>;
    readonly getChatLocation: (
      chatId: string,
    ) => Effect.Effect<Option.Option<ChatLocation>, BotRepository.BotRepositoryError>;
    readonly listChatsWithLocations: (
      botId: string,
      options?: BotRepository.ListChatsOptions,
    ) => Effect.Effect<ReadonlyArray<BotChatLocationView>, BotRepository.BotRepositoryError>;
    readonly resolveThreadRole: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<ThreadRole, BotRepository.BotRepositoryError>;
    /**
     * Ends a bot's first run only when a real Home chat turn completed: the current ready
     * binding must still point at an open Home chat whose bot is still pending. Returns whether
     * this call consumed the pending kickoff.
     */
    readonly markKickoffDeliveredForHomeThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<boolean, BotRepository.BotRepositoryError>;
    /**
     * Records that the one-shot first greeting was delivered, without consuming the owner's
     * pending first-run rules. Returns whether this call consumed the pending greeting.
     */
    readonly markFirstGreetingDeliveredForHomeThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<boolean, BotRepository.BotRepositoryError>;
  }
>()("t3/bots/runtime/BotConversationService") {}

const DEFAULT_BOT_NAME = "New bot";
const HOME_CHAT_TITLE = "Home";

const trimOrNull = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const parseMetadata = (raw: string | null | undefined): Record<string, unknown> => {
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

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isProactiveChatMetadata = (metadata: Readonly<Record<string, unknown>>): boolean =>
  metadata["proactiveKind"] !== undefined ||
  metadata["sessionMode"] === "look_around" ||
  metadata["sessionMode"] === "tidy_up";
const isBotRepositoryStorageError = Schema.is(BotRepository.BotRepositoryStorageError);
const decodeBotCoreFailure = Schema.decodeUnknownOption(BotCoreFailure);
const decodeModelSelection = Schema.decodeUnknownOption(ModelSelection);

const errorMessageOf = (cause: unknown): string => {
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof (cause as { readonly message?: unknown }).message === "string"
  ) {
    const message = (cause as { readonly message: string }).message;
    if (message.length > 0) return message;
  }
  return String(cause);
};

const storageError = (operation: string, cause: unknown): BotRepository.BotRepositoryError =>
  isBotRepositoryStorageError(cause) || BotRepository.isBotRepositoryDomainError(cause)
    ? cause
    : new BotRepository.BotRepositoryStorageError({ operation, cause });

const peerFailureToBotCoreFailure = (cause: unknown): BotCoreFailure => {
  const record =
    typeof cause === "object" && cause !== null
      ? (cause as { readonly code?: unknown; readonly reason?: unknown })
      : undefined;
  const code = typeof record?.code === "string" ? record.code : "";
  const message =
    typeof record?.reason === "string" && record.reason.length > 0
      ? record.reason
      : errorMessageOf(cause);
  switch (code) {
    case "timeout":
    case "unreachable":
    case "no_peer_link":
    case "no_peer_links":
      return { code: "target_offline", message, retryable: true };
    case "http_501":
    case "ensure_chat_handler_not_configured":
    case "not_found":
      return { code: "missing_capability", message, retryable: false };
    case "epoch_stale":
    case "coordinator_not_active":
    case "coordinator_unavailable":
    case "wrong_machine":
    case "coordinator_changed":
      return { code: "stale_identity", message, retryable: false };
    case "invalid_request":
    case "invalid_chat_id":
    case "invalid_generation":
    case "invalid_epoch":
    case "invalid_title":
    case "invalid_thread_id":
    case "chat_id_mismatch":
    case "environment_mismatch":
    case "redirect_refused":
      return { code: "invalid_request", message, retryable: false };
    default:
      return { code: "unknown_outcome", message, retryable: true };
  }
};

interface ChatBindingRow {
  readonly chat_id: string;
  readonly generation: number;
  readonly bot_id: string;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly status: string;
  readonly operation_id: string | null;
  readonly is_current: number;
  readonly failure_json: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ChatRow {
  readonly chat_id: string;
  readonly bot_id: string;
  readonly kind: string;
  readonly title: string | null;
  readonly status: string;
  readonly parent_chat_id: string | null;
  readonly metadata_json: string;
  readonly created_epoch: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
  readonly closed_at: string | null;
}

const toChatRecord = (row: ChatRow): BotRepository.ChatRecord => ({
  chatId: row.chat_id,
  botId: row.bot_id,
  kind: row.kind as BotRepository.ChatRecord["kind"],
  title: row.title,
  status: row.status as BotRepository.ChatRecord["status"],
  parentChatId: row.parent_chat_id,
  metadata: parseMetadata(row.metadata_json),
  createdEpoch: Number(row.created_epoch),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  archivedAt: row.archived_at,
  closedAt: row.closed_at,
});

const decodeFailure = (raw: string | null): BotCoreFailure => {
  if (raw !== null) {
    try {
      const decoded = decodeBotCoreFailure(JSON.parse(raw) as unknown);
      if (Option.isSome(decoded)) return decoded.value;
    } catch {
      // A malformed failure is still a failure; fall through to the generic reason.
    }
  }
  return {
    code: "unknown_outcome",
    message: "The bot chat could not be opened.",
    retryable: true,
  };
};

const modelSelectionFromMetadata = (
  metadata: Readonly<Record<string, unknown>>,
): ModelSelection | undefined => {
  const decoded = decodeModelSelection(metadata["modelSelection"]);
  return Option.getOrUndefined(decoded);
};

/** Marks a caller-supplied chat model choice, keeping it distinct from a resolved default. */
export const withExplicitChatModelSelectionMetadata = (
  metadata: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> | undefined => {
  if (metadata === undefined || modelSelectionFromMetadata(metadata) === undefined) return metadata;
  return { ...metadata, [BOT_CHAT_MODEL_SELECTION_EXPLICIT_KEY]: true };
};

const isExplicitChatModelSelection = (metadata: Readonly<Record<string, unknown>>): boolean =>
  metadata[BOT_CHAT_MODEL_SELECTION_EXPLICIT_KEY] === true;

const bindingOperationId = (chatId: string, generation: number): string =>
  BotService.conversationBindingCommandId(chatId, generation);

const locationFor = (
  chat: BotRepository.ChatRecord,
  row: ChatBindingRow | undefined,
): ChatLocation | null => {
  if (row === undefined) return null;
  const generation = ChatGeneration.make(Number(row.generation));
  const ref =
    row.thread_id.length === 0
      ? null
      : {
          environmentId: EnvironmentId.make(row.environment_id),
          threadId: ThreadId.make(row.thread_id),
        };
  switch (row.status) {
    case "ready":
      if (ref !== null && row.is_current === 1 && chat.status === "open") {
        return { state: "ready", ref, generation };
      }
      return ref === null ? { state: "closed" } : { state: "closed", lastRef: ref };
    case "superseded":
    case "closed":
      return ref === null ? { state: "closed" } : { state: "closed", lastRef: ref };
    case "preparing":
      return {
        state: "preparing",
        opId: OperationId.make(
          row.operation_id ?? bindingOperationId(chat.chatId, Number(row.generation)),
        ),
      };
    case "failed":
      return {
        state: "failed",
        opId: OperationId.make(
          row.operation_id ?? bindingOperationId(chat.chatId, Number(row.generation)),
        ),
        reason: decodeFailure(row.failure_json),
      };
    default:
      return null;
  }
};

const viewFor = (
  chat: BotRepository.ChatRecord,
  row: ChatBindingRow | undefined,
): BotChatLocationView => {
  const location = locationFor(chat, row);
  const hasThread =
    row !== undefined &&
    row.thread_id.length > 0 &&
    (row.status === "ready" || row.status === "superseded" || row.status === "closed");
  return {
    chat,
    location: location === null ? Option.none() : Option.some(location),
    environmentId: hasThread && row !== undefined ? EnvironmentId.make(row.environment_id) : null,
    threadId: hasThread && row !== undefined ? ThreadId.make(row.thread_id) : null,
    generation: row === undefined ? null : Number(row.generation),
    locationState: location === null ? undefined : location.state,
  };
};

const tableExistsWithSql = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

const ineligibleGroupChat = (
  input: { readonly groupId: string; readonly groupThreadId: string },
  reason: BotGroupChatIneligibleError["reason"],
) =>
  new BotGroupChatIneligibleError({
    groupId: input.groupId,
    threadId: input.groupThreadId,
    reason,
  });

/** Named topics require their room, topic, active member seat and (when supplied) current turn. */
const checkGroupChatEligibilityWithSql = Effect.fn(
  "BotConversationService.checkGroupChatEligibilityWithSql",
)(function* (sql: SqlClient.SqlClient, input: BotGroupEligibilityGuard) {
  const groupThreadId = input.groupThreadId.trim();
  if (groupThreadId.length === 0) return null;
  if (!(yield* tableExistsWithSql(sql, "bot_groups"))) return null;
  const groupRows = yield* sql<{ readonly group_id: string }>`
      SELECT group_id FROM bot_groups WHERE group_id = ${input.groupId} LIMIT 1
    `;
  if (groupRows.length === 0) return ineligibleGroupChat(input, "group_not_found");
  const memberRows = (yield* tableExistsWithSql(sql, "bot_group_members"))
    ? yield* sql<{ readonly present: number }>`
        SELECT 1 AS present FROM bot_group_members WHERE group_id = ${input.groupId} LIMIT 1
      `
    : [];
  const threadRows = (yield* tableExistsWithSql(sql, "bot_group_threads"))
    ? yield* sql<{ readonly present: number }>`
        SELECT 1 AS present FROM bot_group_threads WHERE group_id = ${input.groupId} LIMIT 1
      `
    : [];
  if (memberRows.length === 0 && threadRows.length === 0) return null;
  const topicRows = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM bot_group_threads
      WHERE group_id = ${input.groupId} AND thread_id = ${groupThreadId}
      LIMIT 1
    `;
  if (topicRows.length === 0) return ineligibleGroupChat(input, "topic_not_found");
  const machineId = input.machineId.trim();
  const memberSeatRows =
    machineId.length === 0
      ? yield* sql<{ readonly active: number }>`
          SELECT active FROM bot_group_members
          WHERE group_id = ${input.groupId} AND bot_id = ${input.botId}
          ORDER BY active DESC LIMIT 1
        `
      : yield* sql<{ readonly active: number }>`
          SELECT active FROM bot_group_members
          WHERE group_id = ${input.groupId}
            AND machine_id = ${machineId}
            AND bot_id = ${input.botId}
          LIMIT 1
        `;
  if (Number(memberSeatRows[0]?.active ?? 0) !== 1) {
    return ineligibleGroupChat(input, "member_inactive");
  }
  if (input.turnId === undefined && input.generation === undefined) return null;
  const turnId = input.turnId?.trim() ?? "";
  const generation = input.generation;
  if (turnId.length === 0 || generation === undefined || !Number.isInteger(generation)) {
    return ineligibleGroupChat(input, "turn_invalid");
  }
  if (!(yield* tableExistsWithSql(sql, "bot_group_turn_state"))) {
    return ineligibleGroupChat(input, "turn_invalid");
  }
  const turnRows = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM bot_group_turn_state AS state,
           json_each(state.active_turns_json) AS turn
      WHERE state.group_id = ${input.groupId}
        AND state.thread_id = ${groupThreadId}
        AND state.turn_generation = ${generation}
        AND json_extract(turn.value, '$.turnId') = ${turnId}
        AND json_extract(turn.value, '$.generation') = ${generation}
        AND json_extract(turn.value, '$.botId') = ${input.botId}
        AND (
          ${machineId.length === 0 ? 1 : 0} = 1
          OR json_extract(turn.value, '$.machineId') = ${machineId}
        )
        AND json_extract(turn.value, '$.status') IN ('active', 'dispatched')
      LIMIT 1
    `;
  if (turnRows.length === 0) return ineligibleGroupChat(input, "turn_invalid");
  return null;
});

type LaunchOutcome =
  | {
      readonly ok: true;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }
  | {
      readonly ok: false;
      readonly environmentId: EnvironmentId;
      readonly failure: BotCoreFailure;
    };

const make = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;
  const bots = yield* BotService.BotService;
  const database = yield* BotDatabase.BotDatabase;
  if (database.enabled) {
    yield* database
      .transaction(Effect.flatMap(SqlClient.SqlClient, ensureBotGroupMemberChatsMachineIdSchema))
      .pipe(Effect.orDie);
  }

  const serverEnvironmentAtMake = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const serverSettingsAtMake = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const providerRegistryAtMake = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);

  // One ensureChatReady launch at a time per chat, so two callers never launch competing threads.
  const chatReadyLocks = new Map<string, Semaphore.Semaphore>();
  const withChatReadyLock = Effect.fn("BotConversationService.withChatReadyLock")(function* <
    A,
    E,
    R,
  >(chatId: string, effect: Effect.Effect<A, E, R>) {
    let lock = chatReadyLocks.get(chatId);
    if (lock === undefined) {
      const fresh = yield* Semaphore.make(1);
      const existing = chatReadyLocks.get(chatId);
      if (existing === undefined) {
        chatReadyLocks.set(chatId, fresh);
        lock = fresh;
      } else {
        lock = existing;
      }
    }
    return yield* lock.withPermits(1)(effect);
  });

  const run = <A, E>(operation: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    database.transaction(effect).pipe(Effect.mapError((cause) => storageError(operation, cause)));

  const resolveLocalEnvironmentId = Effect.fn("BotConversationService.resolveLocalEnvironmentId")(
    function* () {
      const environmentAtCall = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
      const environment = Option.isSome(environmentAtCall)
        ? environmentAtCall
        : serverEnvironmentAtMake;
      if (Option.isNone(environment)) return EnvironmentId.make("local");
      return yield* environment.value.getEnvironmentId.pipe(
        Effect.orElseSucceed(() => EnvironmentId.make("local")),
      );
    },
  );

  const resolveDefaultModelSelection = Effect.fn(
    "BotConversationService.resolveDefaultModelSelection",
  )(function* () {
    // A configured server default is the user's explicit "Server default" choice. Do not replace
    // it with a provider snapshot default (or silently fall back when it is unavailable).
    const settingsAtCall = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const settings = Option.isSome(settingsAtCall) ? settingsAtCall : serverSettingsAtMake;
    if (Option.isSome(settings)) {
      const configured = yield* settings.value.getSettings.pipe(
        Effect.map((current) => current.defaultModelSelection),
        Effect.orElseSucceed(() => null),
      );
      if (configured !== null) return configured satisfies ModelSelection;
    }
    const registryAtCall = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const registry = Option.isSome(registryAtCall) ? registryAtCall : providerRegistryAtMake;
    if (Option.isNone(registry)) return undefined;
    const providers = yield* registry.value.getProviders.pipe(
      Effect.orElseSucceed(() => [] as ReadonlyArray<ServerProvider>),
    );
    const provider = providers.find(
      (candidate) =>
        candidate.enabled &&
        candidate.installed &&
        candidate.status !== "disabled" &&
        candidate.status !== "error" &&
        candidate.auth.status !== "unauthenticated",
    );
    const model = provider?.models.find((candidate) => candidate.isDefault) ?? provider?.models[0];
    if (provider === undefined || model === undefined) return undefined;
    return { instanceId: provider.instanceId, model: model.slug } satisfies ModelSelection;
  });

  const readBindingRow = (chatId: string) =>
    run(
      "readChatBinding",
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<ChatBindingRow>`
          SELECT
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
          FROM chat_bindings
          WHERE chat_id = ${chatId}
          ORDER BY generation DESC
          LIMIT 1
        `,
      ),
    ).pipe(Effect.map((rows) => rows[0]));

  const readChatRow = (chatId: string) =>
    run(
      "readChat",
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<ChatRow>`
          SELECT
            chat_id,
            bot_id,
            kind,
            title,
            status,
            parent_chat_id,
            metadata_json,
            created_epoch,
            created_at,
            updated_at,
            archived_at,
            closed_at
          FROM chats
          WHERE chat_id = ${chatId}
          LIMIT 1
        `,
      ),
    ).pipe(Effect.map((rows) => rows[0]));

  const readChatRowsForBot = (botId: string) =>
    run(
      "readChatRowsForBot",
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<ChatRow>`
          SELECT
            chat_id,
            bot_id,
            kind,
            title,
            status,
            parent_chat_id,
            metadata_json,
            created_epoch,
            created_at,
            updated_at,
            archived_at,
            closed_at
          FROM chats
          WHERE bot_id = ${botId}
          ORDER BY created_at ASC, chat_id ASC
        `,
      ),
    );

  const readBindingRowsForBot = (botId: string) =>
    run(
      "readChatBindingsForBot",
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<ChatBindingRow>`
          SELECT
            b.chat_id,
            b.generation,
            b.bot_id,
            b.environment_id,
            b.thread_id,
            b.status,
            b.operation_id,
            b.is_current,
            b.failure_json,
            b.created_at,
            b.updated_at
          FROM chat_bindings AS b
          JOIN chats AS c ON c.chat_id = b.chat_id
          WHERE c.bot_id = ${botId}
          ORDER BY b.chat_id ASC, b.generation DESC
        `,
      ),
    );

  const latestLegacyHomeSelection = Effect.fnUntraced(function* (botId: string) {
    const homes = yield* repository
      .listChats(botId, { kind: "home" })
      .pipe(Effect.orElseSucceed((): ReadonlyArray<BotRepository.ChatRecord> => []));
    const home = homes.filter((chat) => chat.status === "open").at(-1) ?? homes.at(-1);
    if (home === undefined || isExplicitChatModelSelection(home.metadata)) return undefined;
    return modelSelectionFromMetadata(home.metadata);
  });

  const explicitChatModelSelection = (
    chat: BotRepository.ChatRecord,
  ): ModelSelection | undefined => {
    const selection = modelSelectionFromMetadata(chat.metadata);
    if (selection === undefined) return undefined;
    if (chat.kind === "home" && !isExplicitChatModelSelection(chat.metadata)) return undefined;
    return selection;
  };

  const resolveBotSelection = Effect.fnUntraced(function* (input: {
    readonly bot: BotRepository.BotRecord;
    readonly chat: BotRepository.ChatRecord | null;
    readonly explicitModelSelection: ModelSelection | null | undefined;
  }): Effect.fn.Return<ResolvedBotModelSelection, BotRepository.BotRepositoryError> {
    if (input.explicitModelSelection !== undefined) {
      if (input.explicitModelSelection !== null) {
        return {
          modelSelection: input.explicitModelSelection,
          source: "explicit",
          inherited: false,
        };
      }
      return {
        modelSelection: yield* resolveDefaultModelSelection(),
        source: "explicit_default",
        inherited: false,
      };
    }
    if (input.chat !== null) {
      const chatChoice = explicitChatModelSelection(input.chat);
      if (chatChoice !== undefined) {
        return { modelSelection: chatChoice, source: "explicit", inherited: false };
      }
    }
    const preference = input.bot.modelPreferences.botDefaultModelSelection;
    if (preference !== undefined) {
      if (preference !== null) {
        return { modelSelection: preference, source: "bot_preference", inherited: true };
      }
      return {
        modelSelection: yield* resolveDefaultModelSelection(),
        source: "environment",
        inherited: true,
      };
    }
    let legacy: ModelSelection | undefined;
    if (input.chat !== null && input.chat.kind === "home") {
      legacy = isExplicitChatModelSelection(input.chat.metadata)
        ? undefined
        : modelSelectionFromMetadata(input.chat.metadata);
    } else {
      legacy = yield* latestLegacyHomeSelection(input.bot.botId);
    }
    if (legacy !== undefined) {
      return { modelSelection: legacy, source: "legacy", inherited: true };
    }
    return {
      modelSelection: yield* resolveDefaultModelSelection(),
      source: "environment",
      inherited: true,
    };
  });

  const resolveChatModelSelection: BotConversationService["Service"]["resolveChatModelSelection"] =
    Effect.fn("BotConversationService.resolveChatModelSelection")(function* (input) {
      const bot = yield* repository.getBot(input.botId);
      const row = yield* readChatRow(input.chatId);
      if (row === undefined) {
        return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: input.chatId });
      }
      return yield* resolveBotSelection({
        bot,
        chat: toChatRecord(row),
        explicitModelSelection: input.explicitModelSelection,
      });
    });

  const rememberExplicitChatModelSelection: BotConversationService["Service"]["rememberExplicitChatModelSelection"] =
    Effect.fn("BotConversationService.rememberExplicitChatModelSelection")(function* (input) {
      return yield* run(
        "rememberChatModelSelection",
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const rows = yield* sql<{
              readonly bot_id: string;
              readonly chat_id: string;
              readonly generation: number;
              readonly metadata_json: string;
            }>`
              SELECT cb.bot_id, cb.chat_id, cb.generation, c.metadata_json
              FROM chat_bindings AS cb
              JOIN chats AS c ON c.chat_id = cb.chat_id AND c.bot_id = cb.bot_id
              WHERE cb.environment_id = ${input.environmentId}
                AND cb.thread_id = ${input.threadId}
                AND cb.is_current = 1
                AND cb.status = 'ready'
              LIMIT 1
            `;
            const row = rows[0];
            if (row === undefined) return false;
            const current = parseMetadata(row.metadata_json);
            const existing = modelSelectionFromMetadata(current);
            if (
              existing !== undefined &&
              isExplicitChatModelSelection(current) &&
              modelSelectionsEqual(existing, input.modelSelection)
            ) {
              return true;
            }
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            const metadata = {
              ...current,
              modelSelection: input.modelSelection,
              [BOT_CHAT_MODEL_SELECTION_EXPLICIT_KEY]: true,
            };
            yield* sql`
              UPDATE chats
              SET metadata_json = ${encodeJson(metadata)}, updated_at = ${nowIso}
              WHERE chat_id = ${row.chat_id}
            `;
            yield* appendChatChange(sql, row.bot_id, row.chat_id, Number(row.generation), nowIso);
            return true;
          }),
        ),
      );
    });

  const describeBotModelDefaults: BotConversationService["Service"]["describeBotModelDefaults"] =
    Effect.fn("BotConversationService.describeBotModelDefaults")(function* (bot) {
      const persistedBotDefault = bot.modelPreferences.botDefaultModelSelection;
      const botDefault =
        persistedBotDefault === undefined
          ? yield* latestLegacyHomeSelection(bot.botId)
          : persistedBotDefault;
      const workerDefault = bot.modelPreferences.workerDefaultModelSelection;
      return {
        ...(botDefault === undefined ? {} : { botDefaultModelSelection: botDefault }),
        ...(workerDefault === undefined ? {} : { workerDefaultModelSelection: workerDefault }),
      } satisfies BotModelDefaultsView;
    });

  const appendChatChange = (
    sql: SqlClient.SqlClient,
    botId: string,
    chatId: string,
    version: number,
    nowIso: string,
    deleted = false,
  ) =>
    sql`
      INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
      VALUES ('chat', ${chatId}, ${botId}, ${version}, ${deleted ? 1 : 0}, ${nowIso})
    `;

  const markPreparing = (input: {
    readonly chat: BotRepository.ChatRecord;
    readonly generation: number;
    readonly environmentId: EnvironmentId;
  }) =>
    run(
      "markChatBindingPreparing",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const operationId = bindingOperationId(input.chat.chatId, input.generation);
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
              ${input.chat.chatId},
              ${input.generation},
              ${input.chat.botId},
              ${input.environmentId},
              '',
              'preparing',
              ${operationId},
              0,
              NULL,
              ${nowIso},
              ${nowIso}
            )
            ON CONFLICT (chat_id, generation) DO UPDATE SET
              environment_id = excluded.environment_id,
              operation_id = excluded.operation_id,
              status = 'preparing',
              thread_id = '',
              is_current = 0,
              failure_json = NULL,
              updated_at = excluded.updated_at
          `;
        }),
      ),
    );

  type MarkReadyResult =
    | { readonly kind: "ready" }
    | { readonly kind: "conflict"; readonly winning: ChatBindingRow }
    | { readonly kind: "ineligible"; readonly error: BotGroupChatIneligibleError };

  const markReady = (input: {
    readonly chat: BotRepository.ChatRecord;
    readonly generation: number;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection | undefined;
    readonly groupGuard?: BotGroupEligibilityGuard | undefined;
  }): Effect.Effect<
    MarkReadyResult,
    BotRepository.BotRepositoryStorageError | BotRepository.BotRepositoryDomainError
  > =>
    run(
      "markChatBindingReady",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          // The native launch happened outside this transaction. Re-check room eligibility in the
          // same transaction that finalizes the binding so a concurrent topic deletion or member
          // leave cannot be overwritten by a stale ready row.
          const ineligible =
            input.groupGuard === undefined
              ? null
              : yield* checkGroupChatEligibilityWithSql(sql, input.groupGuard);
          if (ineligible !== null) return { kind: "ineligible" as const, error: ineligible };
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const operationId = bindingOperationId(input.chat.chatId, input.generation);
          const currentRows = yield* sql<ChatBindingRow>`
            SELECT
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
            FROM chat_bindings
            WHERE chat_id = ${input.chat.chatId}
              AND is_current = 1
              AND status = 'ready'
              AND trim(thread_id) <> ''
            LIMIT 1
          `;
          const current = currentRows[0];
          if (current !== undefined && current.thread_id !== String(input.threadId)) {
            yield* sql`
              UPDATE chat_bindings
              SET status = 'superseded', is_current = 0, updated_at = ${nowIso}
              WHERE chat_id = ${input.chat.chatId}
                AND generation = ${input.generation}
                AND status = 'preparing'
            `;
            return { kind: "conflict" as const, winning: current };
          }
          yield* sql`
            UPDATE chat_bindings
            SET is_current = 0, updated_at = ${nowIso}
            WHERE chat_id = ${input.chat.chatId} AND is_current = 1
          `;
          yield* sql`
            UPDATE chat_bindings
            SET is_current = 0, updated_at = ${nowIso}
            WHERE environment_id = ${input.environmentId}
              AND thread_id = ${input.threadId}
              AND is_current = 1
              AND chat_id <> ${input.chat.chatId}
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
              ${input.chat.chatId},
              ${input.generation},
              ${input.chat.botId},
              ${input.environmentId},
              ${input.threadId},
              'ready',
              ${operationId},
              1,
              NULL,
              ${nowIso},
              ${nowIso}
            )
            ON CONFLICT (chat_id, generation) DO UPDATE SET
              environment_id = excluded.environment_id,
              thread_id = excluded.thread_id,
              status = 'ready',
              operation_id = excluded.operation_id,
              is_current = 1,
              failure_json = NULL,
              updated_at = excluded.updated_at
          `;
          const existingChat = yield* sql<{ readonly metadata_json: string }>`
            SELECT metadata_json FROM chats WHERE chat_id = ${input.chat.chatId} LIMIT 1
          `;
          const metadata = {
            ...parseMetadata(existingChat[0]?.metadata_json),
            environmentId: String(input.environmentId),
            threadId: String(input.threadId),
            generation: input.generation,
            locationState: "ready" as const,
            ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
          };
          yield* sql`
            UPDATE chats
            SET metadata_json = ${encodeJson(metadata)}, updated_at = ${nowIso}
            WHERE chat_id = ${input.chat.chatId}
          `;
          yield* appendChatChange(
            sql,
            input.chat.botId,
            input.chat.chatId,
            input.generation,
            nowIso,
          );
          return { kind: "ready" as const };
        }),
      ),
    );

  const markFailed = (input: {
    readonly chat: BotRepository.ChatRecord;
    readonly generation: number;
    readonly environmentId: EnvironmentId;
    readonly failure: BotCoreFailure;
  }) =>
    run(
      "markChatBindingFailed",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const operationId = bindingOperationId(input.chat.chatId, input.generation);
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
              ${input.chat.chatId},
              ${input.generation},
              ${input.chat.botId},
              ${input.environmentId},
              '',
              'failed',
              ${operationId},
              0,
              ${encodeJson(input.failure)},
              ${nowIso},
              ${nowIso}
            )
            ON CONFLICT (chat_id, generation) DO UPDATE SET
              status = 'failed',
              failure_json = excluded.failure_json,
              is_current = 0,
              updated_at = excluded.updated_at
          `;
        }),
      ),
    );

  const launchChatThread = Effect.fn("BotConversationService.launchChatThread")(function* (input: {
    readonly bot: BotRepository.BotRecord;
    readonly chatId: string;
    readonly generation: number;
    readonly environmentId: EnvironmentId;
    readonly preferredModelSelection: ModelSelection | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly interactionMode?: ProviderInteractionMode | undefined;
  }) {
    const fail = (failure: BotCoreFailure): LaunchOutcome => ({
      ok: false,
      environmentId: input.environmentId,
      failure,
    });
    const launch = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
    if (Option.isNone(launch)) {
      return fail({
        code: "missing_capability",
        message: "Thread launch is unavailable on this server.",
        retryable: true,
      });
    }
    const managedFolders = yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders);
    if (Option.isNone(managedFolders)) {
      return fail({
        code: "missing_capability",
        message: "Project folders are unavailable on this server.",
        retryable: true,
      });
    }
    const projectBinding = input.bot.projectBindings[0];
    const projectId =
      projectBinding === undefined
        ? yield* managedFolders.value.ensureScratchProject.pipe(
            Effect.map((created) => created.projectId),
            Effect.catchCause(() => Effect.succeed(null)),
          )
        : ProjectId.make(projectBinding.projectId);
    if (projectId === null) {
      return fail({
        code: "missing_capability",
        message: "The Scratch project for a project-less bot could not be created.",
        retryable: true,
      });
    }
    const modelSelection = input.preferredModelSelection ?? (yield* resolveDefaultModelSelection());
    if (modelSelection === undefined) {
      return fail({
        code: "missing_capability",
        message: "No enabled provider is available to open a bot chat.",
        retryable: true,
      });
    }
    const result = yield* launch.value
      .launch({
        commandId: CommandId.make(bindingOperationId(input.chatId, input.generation)),
        projectId,
        title: input.bot.name,
        modelSelection,
        runtimeMode: input.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
        workspaceStrategy: { type: "root" },
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.exit);
    if (Exit.isFailure(result)) {
      const cause = Cause.squash(result.cause);
      const tag =
        typeof cause === "object" && cause !== null && "_tag" in cause
          ? String((cause as { readonly _tag: unknown })._tag)
          : "";
      return fail({
        code:
          tag === "ThreadManagementProviderInstanceDisabledError"
            ? "missing_capability"
            : tag === "ThreadLaunchError"
              ? "invalid_request"
              : "unknown_outcome",
        message: errorMessageOf(cause),
        retryable: true,
      });
    }
    return {
      ok: true,
      environmentId: input.environmentId,
      threadId: result.value.threadId,
    } satisfies LaunchOutcome;
  });

  const nextGenerationFor = (existing: ChatBindingRow | undefined): number => {
    if (existing === undefined) return 1;
    const staleReady =
      existing.status === "ready" &&
      (existing.is_current !== 1 || existing.thread_id.trim().length === 0);
    return existing.status === "closed" || existing.status === "superseded" || staleReady
      ? Number(existing.generation) + 1
      : Number(existing.generation);
  };

  const syncRemoteChatBinding: BotConversationService["Service"]["syncRemoteChatBinding"] =
    Effect.fn("BotConversationService.syncRemoteChatBinding")(function* (input) {
      const environmentId = String(input.environmentId).trim();
      const threadId = String(input.threadId).trim();
      if (threadId.length === 0) {
        return yield* new BotConversationError({
          operation: "syncRemoteChatBinding",
          message: "threadId must not be empty",
        });
      }
      if (environmentId.length === 0) {
        return yield* new BotConversationError({
          operation: "syncRemoteChatBinding",
          message: "environmentId must not be empty",
        });
      }
      if (
        input.generation !== undefined &&
        (!Number.isInteger(input.generation) || input.generation < 1)
      ) {
        return yield* new BotConversationError({
          operation: "syncRemoteChatBinding",
          message: "generation must be a positive integer",
        });
      }
      const result = yield* run(
        "syncRemoteChatBinding",
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const chatRows = yield* sql<ChatRow>`
              SELECT
                chat_id,
                bot_id,
                kind,
                title,
                status,
                parent_chat_id,
                metadata_json,
                created_epoch,
                created_at,
                updated_at,
                archived_at,
                closed_at
              FROM chats
              WHERE chat_id = ${input.chatId}
              LIMIT 1
            `;
            const chatRow = chatRows[0];
            if (chatRow === undefined || chatRow.bot_id !== input.botId) {
              return { kind: "missing" as const };
            }
            const existingRows = yield* sql<ChatBindingRow>`
              SELECT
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
              FROM chat_bindings
              WHERE chat_id = ${input.chatId}
              ORDER BY generation DESC
              LIMIT 1
            `;
            const existing = existingRows[0];
            const sameTarget =
              existing !== undefined &&
              existing.environment_id === environmentId &&
              existing.thread_id === threadId &&
              existing.status === "ready" &&
              existing.is_current === 1;
            const nextGeneration =
              input.generation ??
              (sameTarget ? Number(existing.generation) : nextGenerationFor(existing));
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE chat_bindings
              SET is_current = 0, updated_at = ${nowIso}
              WHERE chat_id = ${input.chatId} AND is_current = 1
            `;
            yield* sql`
              UPDATE chat_bindings
              SET is_current = 0, updated_at = ${nowIso}
              WHERE environment_id = ${environmentId}
                AND thread_id = ${threadId}
                AND is_current = 1
                AND chat_id <> ${input.chatId}
            `;
            const operationId = bindingOperationId(input.chatId, nextGeneration);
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
                ${input.chatId},
                ${nextGeneration},
                ${input.botId},
                ${environmentId},
                ${threadId},
                'ready',
                ${operationId},
                1,
                NULL,
                ${nowIso},
                ${nowIso}
              )
              ON CONFLICT (chat_id, generation) DO UPDATE SET
                environment_id = excluded.environment_id,
                thread_id = excluded.thread_id,
                status = 'ready',
                operation_id = excluded.operation_id,
                is_current = 1,
                failure_json = NULL,
                updated_at = excluded.updated_at
            `;
            const metadata = {
              ...parseMetadata(chatRow.metadata_json),
              environmentId,
              threadId,
              generation: nextGeneration,
              locationState: "ready" as const,
            };
            yield* sql`
              UPDATE chats
              SET metadata_json = ${encodeJson(metadata)}, updated_at = ${nowIso}
              WHERE chat_id = ${input.chatId}
            `;
            yield* appendChatChange(sql, input.botId, input.chatId, nextGeneration, nowIso);
            const updatedRows = yield* sql<ChatBindingRow>`
              SELECT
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
              FROM chat_bindings
              WHERE chat_id = ${input.chatId}
              ORDER BY generation DESC
              LIMIT 1
            `;
            return {
              kind: "ok" as const,
              chat: toChatRecord(chatRow),
              row: updatedRows[0],
            };
          }),
        ),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new BotConversationError({
              operation: "syncRemoteChatBinding",
              message: errorMessageOf(cause),
              cause,
            }),
        ),
      );
      if (result.kind === "missing") {
        return yield* new BotConversationError({
          operation: "syncRemoteChatBinding",
          message: `Chat ${input.chatId} was not found for bot ${input.botId}.`,
        });
      }
      return viewFor(result.chat, result.row);
    });

  const ensureChatThreadReady = Effect.fn("BotConversationService.ensureChatThreadReady")(
    function* (input: {
      readonly bot: BotRepository.BotRecord;
      readonly chat: BotRepository.ChatRecord;
      readonly generation: number;
      readonly explicitModelSelection?: ModelSelection | null | undefined;
      readonly runtimeMode?: RuntimeMode | undefined;
      readonly interactionMode?: ProviderInteractionMode | undefined;
      readonly allowRecoveringLocalCoordinator?: boolean | undefined;
      readonly groupGuard?: BotGroupEligibilityGuard | undefined;
      readonly onGroupIneligible?: ((error: BotGroupChatIneligibleError) => void) | undefined;
    }) {
      const existing = yield* readBindingRow(input.chat.chatId);
      if (input.groupGuard !== undefined) {
        const ineligible = yield* run(
          "checkGroupChatEligibility",
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            checkGroupChatEligibilityWithSql(sql, input.groupGuard!),
          ),
        );
        if (ineligible !== null) {
          input.onGroupIneligible?.(ineligible);
          return viewFor(input.chat, existing);
        }
      }
      const localEnvironmentId = yield* resolveLocalEnvironmentId();
      const authority = yield* BotTurnRouter.resolveAuthoritativeChatTarget({
        database,
        localEnvironmentId,
        botId: input.bot.botId,
      }).pipe(Effect.mapError((cause) => storageError("readBotCoordinatorAuthority", cause)));
      let effectiveAuthority = authority;
      if (authority.kind === "inactive" && input.allowRecoveringLocalCoordinator === true) {
        const coordinator = yield* BotTurnRouter.readBotCoordinatorStateFailClosed(
          database,
          input.bot.botId,
        ).pipe(Effect.mapError((cause) => storageError("readBotCoordinatorAuthority", cause)));
        if (
          coordinator !== null &&
          coordinator.status === "recovering" &&
          coordinator.activeMachineId === String(localEnvironmentId)
        ) {
          effectiveAuthority = {
            kind: "local",
            epoch: coordinator.activeEpoch,
            switchId: coordinator.activeSwitchId,
          };
        }
      }
      if (effectiveAuthority.kind === "inactive") {
        return yield* new BotRepository.BotValidationError({
          field: "botId",
          reason: `bot ${input.bot.botId} coordinator is inactive (${effectiveAuthority.status} on ${effectiveAuthority.machineId || "unknown"}): ${effectiveAuthority.reason}`,
        });
      }
      // A proactive chat (look-around or tidy-up) always launches in the safe modes, whichever
      // machine ensures it and even when the caller omitted or supplied looser modes.
      const proactiveChat = isProactiveChatMetadata(input.chat.metadata);
      const effectiveRuntimeMode: RuntimeMode | undefined = proactiveChat
        ? "approval-required"
        : input.runtimeMode;
      const effectiveInteractionMode: ProviderInteractionMode | undefined = proactiveChat
        ? "plan"
        : input.interactionMode;
      if (effectiveAuthority.kind === "remote") {
        if (
          existing !== undefined &&
          existing.status === "ready" &&
          existing.is_current === 1 &&
          existing.environment_id === effectiveAuthority.machineId &&
          existing.thread_id.trim().length > 0 &&
          Number(existing.generation) === input.generation
        ) {
          return viewFor(input.chat, existing);
        }
        const remoteEnvironmentId = EnvironmentId.make(effectiveAuthority.machineId);
        yield* markPreparing({
          chat: input.chat,
          generation: input.generation,
          environmentId: remoteEnvironmentId,
        });
        const resolvedSelection = yield* resolveBotSelection({
          bot: input.bot,
          chat: input.chat,
          explicitModelSelection: input.explicitModelSelection,
        });
        const explicitChatSelection =
          resolvedSelection.source === "explicit" ? resolvedSelection.modelSelection : undefined;
        const ensured = yield* BotHomeAuthorityClient.ensureRemoteChatOnPeer({
          localMachineId: String(localEnvironmentId),
          targetMachineId: effectiveAuthority.machineId,
          botId: input.bot.botId,
          chatId: input.chat.chatId,
          chatKind:
            input.chat.kind === "home" ? "home" : input.chat.kind === "group" ? "group" : "side",
          title: input.chat.title,
          metadata: input.chat.metadata,
          generation: input.generation,
          ...(effectiveRuntimeMode === undefined ? {} : { runtimeMode: effectiveRuntimeMode }),
          ...(effectiveInteractionMode === undefined
            ? {}
            : { interactionMode: effectiveInteractionMode }),
          expectedEpoch: effectiveAuthority.epoch,
          switchId: effectiveAuthority.switchId,
        }).pipe(Effect.exit);
        if (Exit.isFailure(ensured)) {
          if (Cause.hasInterruptsOnly(ensured.cause)) return yield* Effect.interrupt;
          const cause = Cause.squash(ensured.cause);
          yield* markFailed({
            chat: input.chat,
            generation: input.generation,
            environmentId: remoteEnvironmentId,
            failure: peerFailureToBotCoreFailure(cause),
          });
          const row = yield* readBindingRow(input.chat.chatId);
          return viewFor(input.chat, row);
        }
        const remote = ensured.value;
        const ready = yield* markReady({
          chat: input.chat,
          generation: input.generation,
          environmentId: EnvironmentId.make(remote.environmentId),
          threadId: ThreadId.make(remote.threadId),
          modelSelection: explicitChatSelection,
          ...(input.groupGuard === undefined ? {} : { groupGuard: input.groupGuard }),
        });
        if (ready.kind === "ineligible") {
          input.onGroupIneligible?.(ready.error);
        }
        const row = yield* readBindingRow(input.chat.chatId);
        return viewFor(input.chat, row);
      }
      if (
        existing !== undefined &&
        existing.status === "ready" &&
        existing.is_current === 1 &&
        existing.environment_id === String(localEnvironmentId) &&
        existing.thread_id.trim().length > 0 &&
        Number(existing.generation) === input.generation
      ) {
        return viewFor(input.chat, existing);
      }
      const environmentId = localEnvironmentId;
      yield* markPreparing({
        chat: input.chat,
        generation: input.generation,
        environmentId,
      });
      const resolvedSelection = yield* resolveBotSelection({
        bot: input.bot,
        chat: input.chat,
        explicitModelSelection: input.explicitModelSelection,
      });
      const explicitChatSelection =
        resolvedSelection.source === "explicit" ? resolvedSelection.modelSelection : undefined;
      const outcome = yield* launchChatThread({
        bot: input.bot,
        chatId: input.chat.chatId,
        generation: input.generation,
        environmentId,
        preferredModelSelection: resolvedSelection.modelSelection,
        runtimeMode: effectiveRuntimeMode,
        interactionMode: effectiveInteractionMode,
      });
      if (outcome.ok) {
        const ready = yield* markReady({
          chat: input.chat,
          generation: input.generation,
          environmentId: outcome.environmentId,
          threadId: outcome.threadId,
          modelSelection: explicitChatSelection,
          ...(input.groupGuard === undefined ? {} : { groupGuard: input.groupGuard }),
        });
        if (ready.kind === "ineligible") {
          yield* compensateOrphanChatThread({
            chatId: input.chat.chatId,
            threadId: outcome.threadId,
            generation: input.generation,
          });
          input.onGroupIneligible?.(ready.error);
        } else if (ready.kind === "conflict") {
          yield* compensateOrphanChatThread({
            chatId: input.chat.chatId,
            threadId: outcome.threadId,
            generation: input.generation,
          });
        }
      } else {
        const ineligible =
          input.groupGuard === undefined
            ? null
            : yield* run(
                "checkGroupChatEligibility",
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  checkGroupChatEligibilityWithSql(sql, input.groupGuard!),
                ),
              );
        if (ineligible !== null) {
          input.onGroupIneligible?.(ineligible);
        } else {
          yield* markFailed({
            chat: input.chat,
            generation: input.generation,
            environmentId: outcome.environmentId,
            failure: outcome.failure,
          });
        }
      }
      const row = yield* readBindingRow(input.chat.chatId);
      return viewFor(input.chat, row);
    },
  );

  const createBot: BotConversationService["Service"]["createBot"] = Effect.fn(
    "BotConversationService.createBot",
  )(function* (input) {
    const environmentId = yield* resolveLocalEnvironmentId();
    const projectBindings =
      input.projectBindings ??
      (input.projectIds === undefined
        ? undefined
        : input.projectIds.map((projectId) => ({ projectId })));
    const goal = trimOrNull(input.goal);
    const templateId = trimOrNull(input.templateId);
    const common = {
      clientRequestId: input.clientRequestId,
      callerNamespace: input.callerNamespace,
      botId: input.botId,
      projectBindings,
      defaultMachine: input.defaultMachine ?? input.preferredEnvironmentId ?? null,
      mascot: input.mascot ?? null,
      activeEpoch: input.activeEpoch,
      conversation: {
        environmentId: String(environmentId),
        timeZone: input.timeZone,
        goal,
        soulContent: trimOrNull(input.soulContent),
        modelSelection: input.modelSelection,
      },
    } satisfies Partial<BotService.CreateBotBlankInput>;

    let created: BotService.BotCreationResult;
    if (templateId === null) {
      created = yield* bots.createBotBlank({
        ...common,
        name: input.name ?? DEFAULT_BOT_NAME,
        conversation: {
          ...common.conversation,
          kickoffSource: goal === null ? "blank" : "handoff_goal",
        },
      });
    } else if (botTemplate(templateId) !== null) {
      created = yield* bots.createBotFromTemplate({
        ...common,
        templateId,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.onSeedSchedule === undefined ? {} : { onSeedSchedule: input.onSeedSchedule }),
        conversation: { ...common.conversation, kickoffSource: "template" },
      });
    } else {
      const templates = yield* bots.listCustomTemplates();
      if (!templates.some((template) => template.templateId === templateId)) {
        return yield* new BotRepository.BotValidationError({
          field: "templateId",
          reason: `unknown template ${templateId}`,
        });
      }
      created = yield* bots.createBotFromCustomTemplate({
        ...common,
        templateId,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.onSeedSchedule === undefined ? {} : { onSeedSchedule: input.onSeedSchedule }),
        conversation: { ...common.conversation, kickoffSource: "template" },
      });
    }

    const refreshedChats = yield* repository.listChats(created.bot.botId);
    const homeChatRecord =
      refreshedChats.find((chat) => chat.chatId === created.homeChat.chatId) ?? created.homeChat;
    const existingBinding = yield* readBindingRow(homeChatRecord.chatId);
    const homeChat =
      input.deferHomeThread === true
        ? viewFor(homeChatRecord, existingBinding)
        : yield* ensureChatThreadReady({
            bot: created.bot,
            chat: homeChatRecord,
            generation: nextGenerationFor(existingBinding),
            explicitModelSelection: input.modelSelection,
          });
    return {
      bot: created.bot,
      homeChat,
      skills: created.skills,
      automations: created.automations,
    } satisfies BotConversationCreateResult;
  });

  const openHomeChat: BotConversationService["Service"]["openHomeChat"] = Effect.fn(
    "BotConversationService.openHomeChat",
  )(function* (botId) {
    const bot = yield* repository.getBot(botId);
    const chat = yield* bots.openOrGetHomeChat(botId);
    const existingBinding = yield* readBindingRow(chat.chatId);
    return yield* ensureChatThreadReady({
      bot,
      chat,
      generation: nextGenerationFor(existingBinding),
    });
  });

  const openSideChat: BotConversationService["Service"]["openSideChat"] = Effect.fn(
    "BotConversationService.openSideChat",
  )(function* (input) {
    const bot = yield* repository.getBot(input.botId);
    const chat = yield* bots.openSideChat(input.botId, input.title);
    const existingBinding = yield* readBindingRow(chat.chatId);
    return yield* ensureChatThreadReady({
      bot,
      chat,
      generation: nextGenerationFor(existingBinding),
    });
  });

  const ensureChatReadyUnlocked = Effect.fn("BotConversationService.ensureChatReadyUnlocked")(
    function* (
      botId: string,
      chatId: string,
      options?: {
        readonly runtimeMode?: RuntimeMode | undefined;
        readonly interactionMode?: ProviderInteractionMode | undefined;
        readonly groupGuard?: BotGroupEligibilityGuard | undefined;
        readonly onGroupIneligible?: ((error: BotGroupChatIneligibleError) => void) | undefined;
      },
    ) {
      const bot = yield* repository.getBot(botId);
      const chats = yield* repository.listChats(botId);
      const chat = chats.find((candidate) => candidate.chatId === chatId);
      if (chat === undefined) {
        return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: chatId });
      }
      if (chat.status !== "open") {
        if (options?.groupGuard !== undefined && options.onGroupIneligible !== undefined) {
          const ineligible = yield* run(
            "checkGroupChatEligibility",
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              checkGroupChatEligibilityWithSql(sql, options.groupGuard!),
            ),
          );
          if (ineligible !== null) {
            options.onGroupIneligible(ineligible);
            return viewFor(chat, yield* readBindingRow(chatId));
          }
        }
        return yield* new BotRepository.BotValidationError({
          field: "chatId",
          reason: `chat ${chatId} is ${chat.status}; only an open chat can be made ready`,
        });
      }
      const existing = yield* readBindingRow(chatId);
      const generation = nextGenerationFor(existing);
      return yield* ensureChatThreadReady({
        bot,
        chat,
        generation,
        ...(options?.runtimeMode === undefined ? {} : { runtimeMode: options.runtimeMode }),
        ...(options?.interactionMode === undefined
          ? {}
          : { interactionMode: options.interactionMode }),
        ...(options?.groupGuard === undefined ? {} : { groupGuard: options.groupGuard }),
        ...(options?.onGroupIneligible === undefined
          ? {}
          : { onGroupIneligible: options.onGroupIneligible }),
      });
    },
  );

  const ensureChatReady: BotConversationService["Service"]["ensureChatReady"] = Effect.fn(
    "BotConversationService.ensureChatReady",
  )(function* (botId, chatId, options) {
    return yield* withChatReadyLock(chatId, ensureChatReadyUnlocked(botId, chatId, options));
  });

  const ensureActivationChatReady: BotConversationService["Service"]["ensureActivationChatReady"] =
    Effect.fn("BotConversationService.ensureActivationChatReady")(function* (botId, chatId) {
      return yield* withChatReadyLock(
        chatId,
        Effect.gen(function* () {
          const bot = yield* repository.getBot(botId);
          const chats = yield* repository.listChats(botId);
          const chat = chats.find((candidate) => candidate.chatId === chatId);
          if (chat === undefined) {
            return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: chatId });
          }
          if (chat.status !== "open") {
            return yield* new BotRepository.BotValidationError({
              field: "chatId",
              reason: `chat ${chatId} is ${chat.status}; only an open chat can be made ready`,
            });
          }
          const existing = yield* readBindingRow(chatId);
          const generation = nextGenerationFor(existing);
          return yield* ensureChatThreadReady({
            bot,
            chat,
            generation,
            allowRecoveringLocalCoordinator: true,
          });
        }),
      );
    });

  /** Where each proactive kind's chat lives: its id, title and the session mode it runs under. */
  const PROACTIVE_CHATS = {
    look_around: { id: "look-around", title: "Look around", sessionMode: "look_around" },
    tidy_up: { id: "tidy-up", title: "Memory upkeep", sessionMode: "reply_only" },
  } as const;

  const ensureProactiveChat: BotConversationService["Service"]["ensureProactiveChat"] = Effect.fn(
    "BotConversationService.ensureProactiveChat",
  )(function* (botId, kind) {
    const proactive = PROACTIVE_CHATS[kind];
    // Namespaced by bot so two bots never share a proactive chat, and none is ever Home.
    const chatId = `proactive:${proactive.id}:${botId}`;
    const chats = yield* repository.listChats(botId);
    return (
      chats.find((candidate) => candidate.chatId === chatId) ??
      (yield* repository.createChat({
        botId,
        kind: "side",
        chatId,
        title: proactive.title,
        metadata: {
          proactiveKind: kind,
          hidden: true,
          sessionMode: proactive.sessionMode,
        },
      }))
    );
  });

  const ensureProactiveChatReady: BotConversationService["Service"]["ensureProactiveChatReady"] =
    Effect.fn("BotConversationService.ensureProactiveChatReady")(function* (botId, kind) {
      const proactive = PROACTIVE_CHATS[kind];
      // Namespaced by bot so two bots never share a proactive chat, and none is ever Home.
      const chatId = `proactive:${proactive.id}:${botId}`;
      return yield* withChatReadyLock(
        chatId,
        Effect.gen(function* () {
          const bot = yield* repository.getBot(botId);
          const chat = yield* ensureProactiveChat(botId, kind);
          const existing = yield* readBindingRow(chatId);
          if (chat.status !== "open") {
            return viewFor(chat, existing);
          }
          return yield* ensureChatThreadReady({
            bot,
            chat,
            generation: nextGenerationFor(existing),
            runtimeMode: "approval-required",
            interactionMode: "plan",
          });
        }),
      );
    });

  const compensateOrphanChatThread = Effect.fn("BotConversationService.compensateOrphanChatThread")(
    function* (input: {
      readonly chatId: string;
      readonly threadId: ThreadId;
      readonly generation: number;
    }) {
      const management = yield* Effect.serviceOption(
        ThreadManagementService.ThreadManagementService,
      );
      if (Option.isNone(management)) return;
      yield* management.value
        .dispatch({
          type: "thread.delete",
          commandId: CommandId.make(
            `${bindingOperationId(input.chatId, input.generation)}:orphan-cleanup`,
          ),
          threadId: input.threadId,
        })
        .pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Failed to compensate an orphan bot chat thread", {
                  chatId: input.chatId,
                  threadId: input.threadId,
                  cause,
                }).pipe(Effect.asVoid),
          ),
        );
    },
  );

  const resetHomeChat: BotConversationService["Service"]["resetHomeChat"] = Effect.fn(
    "BotConversationService.resetHomeChat",
  )(function* (input) {
    const bot = yield* repository.getBot(input.botId);
    const chats = yield* repository.listChats(input.botId);
    const currentHome = chats.find((chat) => chat.kind === "home" && chat.status === "open");
    const requestedChatId = trimOrNull(input.chatId);
    if (input.chatId !== undefined && requestedChatId === null) {
      return yield* new BotRepository.BotValidationError({
        field: "chatId",
        reason: "must not be empty",
      });
    }
    const newChatId = requestedChatId ?? `chat-${NodeCrypto.randomUUID()}`;
    const existingChat = yield* readChatRow(newChatId);
    if (existingChat !== undefined) {
      return yield* new BotRepository.BotConflictError({
        entity: "chat",
        id: newChatId,
        reason: "chat already exists",
      });
    }
    const localEnvironmentId = yield* resolveLocalEnvironmentId();
    const authority = yield* BotTurnRouter.resolveAuthoritativeChatTarget({
      database,
      localEnvironmentId,
      botId: input.botId,
    }).pipe(Effect.mapError((cause) => storageError("readBotCoordinatorAuthority", cause)));
    if (authority.kind === "inactive") {
      return yield* new BotRepository.BotValidationError({
        field: "botId",
        reason: `bot ${input.botId} coordinator is inactive (${authority.status} on ${authority.machineId || "unknown"}): ${authority.reason}`,
      });
    }
    const requestedMetadataSelection =
      input.metadata === undefined ? undefined : modelSelectionFromMetadata(input.metadata);
    const currentHomeExplicit =
      currentHome === undefined ? undefined : explicitChatModelSelection(currentHome);
    const explicitSelection = requestedMetadataSelection ?? currentHomeExplicit;
    const resolvedSelection = yield* resolveBotSelection({
      bot,
      chat: currentHome ?? null,
      explicitModelSelection: explicitSelection,
    });
    const overrideMetadata =
      explicitSelection === undefined
        ? {}
        : {
            modelSelection: explicitSelection,
            [BOT_CHAT_MODEL_SELECTION_EXPLICIT_KEY]: true,
          };
    const currentLegacyHint =
      currentHome !== undefined && !isExplicitChatModelSelection(currentHome.metadata)
        ? modelSelectionFromMetadata(currentHome.metadata)
        : undefined;
    const carriedLegacyHint =
      explicitSelection === undefined &&
      bot.modelPreferences.botDefaultModelSelection === undefined &&
      currentLegacyHint !== undefined
        ? { modelSelection: currentLegacyHint }
        : {};
    const title = trimOrNull(input.title) ?? HOME_CHAT_TITLE;
    if (authority.kind === "remote") {
      const remoteEnvironmentId = EnvironmentId.make(authority.machineId);
      const baseMetadata = {
        ...input.metadata,
        ...carriedLegacyHint,
        ...overrideMetadata,
        generation: 1,
      };
      // Make the new Home chat ready on the remote coordinator BEFORE archiving the old Home
      // here: an offline peer must fail this reset with the old Home untouched, never leave the
      // old chat archived next to a failed new one.
      const ensured = yield* BotHomeAuthorityClient.ensureRemoteChatOnPeer({
        localMachineId: String(localEnvironmentId),
        targetMachineId: authority.machineId,
        botId: input.botId,
        chatId: newChatId,
        chatKind: "home",
        title,
        metadata: baseMetadata,
        generation: 1,
        expectedEpoch: authority.epoch,
        switchId: authority.switchId,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new BotConversationError({
              operation: "resetHomeChat",
              message: `Home chat ${newChatId} could not be made ready on ${authority.machineId}: ${errorMessageOf(cause)}`,
              cause,
            }),
        ),
      );
      const generation =
        Number.isInteger(ensured.generation) && ensured.generation > 0 ? ensured.generation : 1;
      const metadata = {
        ...baseMetadata,
        environmentId: String(remoteEnvironmentId),
        threadId: ensured.threadId,
        generation,
        locationState: "ready" as const,
      };
      yield* run(
        "swapHomeChat",
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            if (currentHome !== undefined) {
              yield* sql`
                UPDATE chats
                SET status = 'archived', archived_at = ${nowIso}, updated_at = ${nowIso}
                WHERE chat_id = ${currentHome.chatId}
              `;
              yield* sql`
                UPDATE chat_bindings
                SET status = 'superseded', is_current = 0, updated_at = ${nowIso}
                WHERE chat_id = ${currentHome.chatId}
                  AND status NOT IN ('closed', 'superseded')
              `;
              yield* appendChatChange(
                sql,
                input.botId,
                currentHome.chatId,
                currentHome.createdEpoch,
                nowIso,
              );
            }
            yield* sql`
              INSERT INTO chats (
                chat_id,
                bot_id,
                kind,
                title,
                status,
                parent_chat_id,
                metadata_json,
                created_epoch,
                created_at,
                updated_at,
                archived_at,
                closed_at
              ) VALUES (
                ${newChatId},
                ${input.botId},
                'home',
                ${title},
                'open',
                NULL,
                ${encodeJson(metadata)},
                ${bot.activeEpoch},
                ${nowIso},
                ${nowIso},
                NULL,
                NULL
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
                ${newChatId},
                ${generation},
                ${input.botId},
                ${String(remoteEnvironmentId)},
                ${ensured.threadId},
                'ready',
                ${bindingOperationId(newChatId, generation)},
                1,
                NULL,
                ${nowIso},
                ${nowIso}
              )
            `;
            yield* appendChatChange(sql, input.botId, newChatId, generation, nowIso);
          }),
        ),
      );
      const updatedChats = yield* repository.listChats(input.botId);
      const newHome = updatedChats.find((chat) => chat.chatId === newChatId);
      if (newHome === undefined) {
        return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: newChatId });
      }
      const archived =
        currentHome === undefined
          ? null
          : (updatedChats.find((chat) => chat.chatId === currentHome.chatId) ?? null);
      const newBinding = yield* readBindingRow(newChatId);
      const archivedRow = archived === null ? undefined : yield* readBindingRow(archived.chatId);
      return {
        archivedChat: archived === null ? null : viewFor(archived, archivedRow),
        homeChat: viewFor(newHome, newBinding),
      } satisfies BotHomeChatResetResult;
    }
    const environmentId = localEnvironmentId;
    const outcome = yield* launchChatThread({
      bot,
      chatId: newChatId,
      generation: 1,
      environmentId,
      preferredModelSelection: resolvedSelection.modelSelection,
    });
    if (!outcome.ok) {
      return yield* new BotConversationError({
        operation: "resetHomeChat",
        message: outcome.failure.message,
      });
    }

    yield* run(
      "swapHomeChat",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          if (currentHome !== undefined) {
            yield* sql`
              UPDATE chats
              SET status = 'archived', archived_at = ${nowIso}, updated_at = ${nowIso}
              WHERE chat_id = ${currentHome.chatId}
            `;
            yield* sql`
              UPDATE chat_bindings
              SET status = 'superseded', is_current = 0, updated_at = ${nowIso}
              WHERE chat_id = ${currentHome.chatId}
                AND status NOT IN ('closed', 'superseded')
            `;
            yield* appendChatChange(
              sql,
              input.botId,
              currentHome.chatId,
              currentHome.createdEpoch,
              nowIso,
            );
          }
          const metadata = {
            ...input.metadata,
            ...carriedLegacyHint,
            ...overrideMetadata,
            environmentId: String(environmentId),
            threadId: String(outcome.threadId),
            generation: 1,
            locationState: "ready" as const,
          };
          yield* sql`
            INSERT INTO chats (
              chat_id,
              bot_id,
              kind,
              title,
              status,
              parent_chat_id,
              metadata_json,
              created_epoch,
              created_at,
              updated_at,
              archived_at,
              closed_at
            ) VALUES (
              ${newChatId},
              ${input.botId},
              'home',
              ${title},
              'open',
              NULL,
              ${encodeJson(metadata)},
              ${bot.activeEpoch},
              ${nowIso},
              ${nowIso},
              NULL,
              NULL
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
              ${newChatId},
              1,
              ${input.botId},
              ${environmentId},
              ${outcome.threadId},
              'ready',
              ${bindingOperationId(newChatId, 1)},
              1,
              NULL,
              ${nowIso},
              ${nowIso}
            )
          `;
          yield* appendChatChange(sql, input.botId, newChatId, 1, nowIso);
        }),
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : compensateOrphanChatThread({
              chatId: newChatId,
              threadId: outcome.threadId,
              generation: 1,
            }).pipe(Effect.andThen(Effect.failCause(cause))),
      ),
    );

    const updatedChats = yield* repository.listChats(input.botId);
    const newHome = updatedChats.find((chat) => chat.chatId === newChatId);
    if (newHome === undefined) {
      return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: newChatId });
    }
    const archived =
      currentHome === undefined
        ? null
        : (updatedChats.find((chat) => chat.chatId === currentHome.chatId) ?? null);
    const newHomeRow = yield* readBindingRow(newChatId);
    const archivedRow = archived === null ? undefined : yield* readBindingRow(archived.chatId);
    return {
      archivedChat: archived === null ? null : viewFor(archived, archivedRow),
      homeChat: viewFor(newHome, newHomeRow),
    } satisfies BotHomeChatResetResult;
  });

  const closeSideChat: BotConversationService["Service"]["closeSideChat"] = Effect.fn(
    "BotConversationService.closeSideChat",
  )(function* (input) {
    // BotService owns the single transaction that migrates workers/items/waits/outbox routes to
    // Home, closes the side chat and its bindings, and enqueues the Home summary action.
    const closed = yield* bots.closeSideChat(input);
    const chatRow = yield* readChatRow(input.chatId);
    if (chatRow === undefined) {
      return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: input.chatId });
    }
    const bindingRow = yield* readBindingRow(input.chatId);
    return {
      chat: viewFor(toChatRecord(chatRow), bindingRow),
      handover: closed.handover,
      migration: closed.migration,
    } satisfies BotSideChatCloseResult;
  });

  const getChatView: BotConversationService["Service"]["getChatView"] = Effect.fn(
    "BotConversationService.getChatView",
  )(function* (chatId) {
    const chat = yield* readChatRow(chatId);
    if (chat === undefined) {
      return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: chatId });
    }
    const row = yield* readBindingRow(chatId);
    return viewFor(toChatRecord(chat), row);
  });

  /**
   * Drops only rows this invocation created for an ineligible group chat. A pre-existing chat and
   * its mapping are left alone; only the preparing binding generation this call wrote is cleared.
   */
  const cleanupIneligibleGroupChat = (input: {
    readonly chatId: string;
    readonly removeChat: boolean;
  }) =>
    run(
      "cleanupIneligibleGroupChat",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          if (input.removeChat) {
            yield* sql`DELETE FROM bot_group_member_chats WHERE chat_id = ${input.chatId}`;
            yield* sql`DELETE FROM chat_bindings WHERE chat_id = ${input.chatId}`;
            yield* sql`DELETE FROM bot_changes WHERE resource_kind = 'chat' AND resource_id = ${input.chatId}`;
            yield* sql`DELETE FROM chats WHERE chat_id = ${input.chatId} AND kind = 'group'`;
            return;
          }
          yield* sql`
            DELETE FROM chat_bindings
            WHERE chat_id = ${input.chatId} AND status = 'preparing'
          `;
        }),
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Failed to clean up an ineligible group chat", {
              chatId: input.chatId,
              cause,
            }).pipe(Effect.asVoid),
      ),
    );

  const ensureGroupChatReady: BotConversationService["Service"]["ensureGroupChatReady"] = Effect.fn(
    "BotConversationService.ensureGroupChatReady",
  )(function* (input) {
    const bot = yield* repository.getBot(input.botId);
    const title = trimOrNull(input.title) ?? `Group ${input.groupId}`;
    const machineId = input.machineId ?? "";
    const guard: BotGroupEligibilityGuard = {
      groupId: input.groupId,
      groupThreadId: input.groupThreadId,
      botId: input.botId,
      machineId,
      ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
      ...(input.generation === undefined ? {} : { generation: input.generation }),
    };
    const resolved = yield* run(
      "ensureGroupChatReady",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const ineligible = yield* checkGroupChatEligibilityWithSql(sql, guard);
        if (ineligible !== null) return { kind: "ineligible" as const, error: ineligible };
        const existing = yield* sql<{ readonly chat_id: string }>`
            SELECT chat_id
            FROM bot_group_member_chats
            WHERE group_id = ${input.groupId}
              AND group_thread_id = ${input.groupThreadId}
              AND machine_id = ${machineId}
              AND bot_id = ${input.botId}
            LIMIT 1
          `;
        const mapped = existing[0];
        if (mapped !== undefined) {
          return {
            kind: "ok" as const,
            chatId: mapped.chat_id,
            createdChat: false,
          };
        }

        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const candidateChatId = `chat-${NodeCrypto.randomUUID()}`;
        const metadata = {
          kind: "group",
          groupId: input.groupId,
          groupThreadId: input.groupThreadId,
          machineId,
          memberActive: true,
        };
        yield* sql`
            INSERT INTO chats (
              chat_id,
              bot_id,
              kind,
              title,
              status,
              parent_chat_id,
              metadata_json,
              created_epoch,
              created_at,
              updated_at,
              archived_at,
              closed_at
            ) VALUES (
              ${candidateChatId},
              ${input.botId},
              'group',
              ${title},
              'open',
              NULL,
              ${encodeJson(metadata)},
              ${bot.activeEpoch},
              ${nowIso},
              ${nowIso},
              NULL,
              NULL
            )
          `;
        // Two concurrent callers can both mint a chat row; the mapping's primary key picks
        // one winner and the loser drops its unlinked row instead of leaking an orphan chat.
        yield* sql`
            INSERT OR IGNORE INTO bot_group_member_chats (
              group_id,
              group_thread_id,
              machine_id,
              bot_id,
              chat_id,
              created_at,
              updated_at
            ) VALUES (
              ${input.groupId},
              ${input.groupThreadId},
              ${machineId},
              ${input.botId},
              ${candidateChatId},
              ${nowIso},
              ${nowIso}
            )
          `;
        const bound = yield* sql<{ readonly chat_id: string }>`
            SELECT chat_id
            FROM bot_group_member_chats
            WHERE group_id = ${input.groupId}
              AND group_thread_id = ${input.groupThreadId}
              AND machine_id = ${machineId}
              AND bot_id = ${input.botId}
            LIMIT 1
          `;
        const winner = bound[0]?.chat_id;
        if (winner === undefined) {
          return yield* new BotRepository.BotRepositoryStorageError({
            operation: "ensureGroupChatReady",
            cause: new Error("group member chat mapping was not persisted"),
          });
        }
        if (winner !== candidateChatId) {
          yield* sql`DELETE FROM chats WHERE chat_id = ${candidateChatId}`;
          return { kind: "ok" as const, chatId: winner, createdChat: false };
        }
        return { kind: "ok" as const, chatId: winner, createdChat: true };
      }),
    );
    if (resolved.kind === "ineligible") return yield* resolved.error;
    const ineligibleErrors: Array<BotGroupChatIneligibleError> = [];
    const view = yield* withChatReadyLock(
      resolved.chatId,
      ensureChatReadyUnlocked(input.botId, resolved.chatId, {
        groupGuard: guard,
        onGroupIneligible: (error) => {
          ineligibleErrors.push(error);
        },
      }),
    );
    const ineligibleError = ineligibleErrors[0];
    if (ineligibleError !== undefined) {
      yield* cleanupIneligibleGroupChat({
        chatId: resolved.chatId,
        removeChat: resolved.createdChat,
      });
      return yield* ineligibleError;
    }
    return view;
  });

  const getGroupChatView: BotConversationService["Service"]["getGroupChatView"] = Effect.fn(
    "BotConversationService.getGroupChatView",
  )(function* (input) {
    const machineId = input.machineId ?? "";
    const rows = yield* run(
      "getGroupChatView",
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly chat_id: string }>`
          SELECT chat_id
          FROM bot_group_member_chats
          WHERE group_id = ${input.groupId}
            AND group_thread_id = ${input.groupThreadId}
            AND machine_id = ${machineId}
            AND bot_id = ${input.botId}
          LIMIT 1
        `,
      ),
    );
    const chatId = rows[0]?.chat_id;
    if (chatId === undefined) return null;
    return yield* getChatView(chatId);
  });

  const getChatLocation: BotConversationService["Service"]["getChatLocation"] = Effect.fn(
    "BotConversationService.getChatLocation",
  )(function* (chatId) {
    const chat = yield* readChatRow(chatId);
    if (chat === undefined) return Option.none<ChatLocation>();
    const row = yield* readBindingRow(chatId);
    const location = locationFor(toChatRecord(chat), row);
    return location === null ? Option.none<ChatLocation>() : Option.some(location);
  });

  const listChatsWithLocations: BotConversationService["Service"]["listChatsWithLocations"] =
    Effect.fn("BotConversationService.listChatsWithLocations")(function* (botId, options) {
      const chatRows = yield* readChatRowsForBot(botId);
      const bindingRows = yield* readBindingRowsForBot(botId);
      const latest = new Map<string, ChatBindingRow>();
      for (const row of bindingRows) {
        if (!latest.has(row.chat_id)) latest.set(row.chat_id, row);
      }
      const kind = options?.kind;
      const status = options?.status;
      return chatRows
        .map(toChatRecord)
        .filter((chat) => (kind === undefined ? true : chat.kind === kind))
        .filter((chat) => (status === undefined ? true : chat.status === status))
        .map((chat) => viewFor(chat, latest.get(chat.chatId)));
    });

  const resolveThreadRole: BotConversationService["Service"]["resolveThreadRole"] = Effect.fn(
    "BotConversationService.resolveThreadRole",
  )(function* (environmentId, threadId) {
    const [conversation, control] = yield* run(
      "readThreadRole",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.all([
          sql<{ readonly chat_id: string; readonly bot_id: string; readonly generation: number }>`
            SELECT chat_id, bot_id, generation
            FROM chat_bindings
            WHERE environment_id = ${environmentId}
              AND thread_id = ${threadId}
              AND is_current = 1
              AND status = 'ready'
            LIMIT 1
          `,
          sql<{
            readonly state: string;
            readonly bot_id: string | null;
            readonly binding_id: string | null;
            readonly control_version: number;
          }>`
            SELECT state, bot_id, binding_id, control_version
            FROM bot_thread_control
            WHERE environment_id = ${environmentId} AND thread_id = ${threadId}
            LIMIT 1
          `,
        ]),
      ),
    );
    const conversationRow = conversation[0];
    if (conversationRow !== undefined) {
      return {
        kind: "conversation",
        botId: BotId.make(conversationRow.bot_id),
        chatId: BotChatId.make(conversationRow.chat_id),
        generation: ChatGeneration.make(Number(conversationRow.generation)),
      } satisfies ThreadRole;
    }
    const controlRow = control[0];
    if (
      controlRow !== undefined &&
      (controlRow.state === "bot_managed" || controlRow.state === "user_taken_over") &&
      controlRow.bot_id !== null &&
      controlRow.binding_id !== null
    ) {
      return {
        kind: "work",
        control: {
          state: controlRow.state,
          botId: BotId.make(controlRow.bot_id),
          bindingId: BindingId.make(controlRow.binding_id),
          version: ControlVersion.make(Number(controlRow.control_version)),
        },
      } satisfies ThreadRole;
    }
    return { kind: "ordinary" } satisfies ThreadRole;
  });

  const markKickoffDeliveredForHomeThread: BotConversationService["Service"]["markKickoffDeliveredForHomeThread"] =
    Effect.fn("BotConversationService.markKickoffDeliveredForHomeThread")(
      function* (environmentId, threadId) {
        return yield* run(
          "markKickoffDeliveredForHomeThread",
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              const rows = yield* sql<{ readonly bot_id: string }>`
                SELECT b.bot_id
                FROM chat_bindings AS cb
                JOIN chats AS c ON c.chat_id = cb.chat_id
                JOIN bots AS b ON b.bot_id = cb.bot_id
                WHERE cb.environment_id = ${environmentId}
                  AND cb.thread_id = ${threadId}
                  AND cb.is_current = 1
                  AND cb.status = 'ready'
                  AND c.kind = 'home'
                  AND b.kickoff_status = 'pending'
                LIMIT 1
              `;
              const row = rows[0];
              if (row === undefined) return false;
              const deliveredAt = DateTime.formatIso(yield* DateTime.now);
              yield* sql`
                UPDATE bots
                SET kickoff_status = 'delivered', updated_at = ${deliveredAt}
                WHERE bot_id = ${row.bot_id} AND kickoff_status = 'pending'
              `;
              return true;
            }),
          ),
        );
      },
    );

  const markFirstGreetingDeliveredForHomeThread: BotConversationService["Service"]["markFirstGreetingDeliveredForHomeThread"] =
    Effect.fn("BotConversationService.markFirstGreetingDeliveredForHomeThread")(
      function* (environmentId, threadId) {
        return yield* run(
          "markFirstGreetingDeliveredForHomeThread",
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.gen(function* () {
              const rows = yield* sql<{ readonly bot_id: string }>`
                SELECT b.bot_id
                FROM chat_bindings AS cb
                JOIN chats AS c ON c.chat_id = cb.chat_id
                JOIN bots AS b ON b.bot_id = cb.bot_id
                WHERE cb.environment_id = ${environmentId}
                  AND cb.thread_id = ${threadId}
                  AND cb.is_current = 1
                  AND cb.status = 'ready'
                  AND c.kind = 'home'
                  AND b.first_greeting_status = 'pending'
                LIMIT 1
              `;
              const row = rows[0];
              if (row === undefined) return false;
              const deliveredAt = DateTime.formatIso(yield* DateTime.now);
              yield* sql`
                UPDATE bots
                SET first_greeting_status = 'delivered', updated_at = ${deliveredAt}
                WHERE bot_id = ${row.bot_id} AND first_greeting_status = 'pending'
              `;
              return true;
            }),
          ),
        );
      },
    );

  return BotConversationService.of({
    createBot,
    openHomeChat,
    openSideChat,
    ensureChatReady,
    ensureActivationChatReady,
    syncRemoteChatBinding,
    ensureProactiveChatReady,
    ensureProactiveChat,
    ensureGroupChatReady,
    resetHomeChat,
    closeSideChat,
    getChatView,
    resolveChatModelSelection,
    rememberExplicitChatModelSelection,
    describeBotModelDefaults,
    getGroupChatView,
    getChatLocation,
    listChatsWithLocations,
    resolveThreadRole,
    markKickoffDeliveredForHomeThread,
    markFirstGreetingDeliveredForHomeThread,
  });
});

export const layer: Layer.Layer<
  BotConversationService,
  never,
  BotDatabase.BotDatabase | BotRepository.BotRepository | BotService.BotService
> = Layer.effect(BotConversationService, make);
