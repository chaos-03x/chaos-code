// oxlint-disable-next-line effecttsgo/node-builtin-import -- resetHomeChat mints a chat id locally before its native thread exists.
import * as NodeCrypto from "node:crypto";

import {
  BotChatId,
  BotId,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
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
import { botTemplate } from "../catalog/botTemplates.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as BotService from "./BotService.ts";

export class BotConversationError extends Schema.TaggedError<BotConversationError>()(
  "BotConversationError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface BotConversationCreateInput {
  readonly name?: string | undefined;
  readonly mascot?: string | null | undefined;
  readonly templateId?: string | undefined;
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly preferredEnvironmentId?: string | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly timeZone?: string | undefined;
  readonly goal?: string | undefined;
  readonly soulContent?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly callerNamespace?: string | undefined;
  readonly botId?: string | undefined;
  readonly activeEpoch?: number | undefined;
  readonly onSeedSchedule?: BotService.SeedScheduleHook | undefined;
}

export interface BotChatLocationView {
  readonly chat: BotRepository.ChatRecord;
  readonly location: Option.Option<ChatLocation>;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly generation: number | null;
  readonly locationState: "preparing" | "ready" | "failed" | "closed" | undefined;
}

export interface BotConversationCreateResult {
  readonly bot: BotRepository.BotRecord;
  readonly homeChat: BotChatLocationView;
  readonly skills: ReadonlyArray<string>;
  readonly automations: ReadonlyArray<BotRepository.AutomationRecord>;
}

export interface BotHomeChatResetInput {
  readonly botId: string;
  readonly chatId?: string | undefined;
}

export interface BotHomeChatResetResult {
  readonly archivedChat: BotChatLocationView | null;
  readonly homeChat: BotChatLocationView;
}

export interface BotSideChatOpenInput {
  readonly botId: string;
  readonly title: string;
}

export interface BotSideChatCloseResult {
  readonly chat: BotChatLocationView;
  readonly handover: BotService.CloseSideChatResult["handover"];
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
    readonly getChatView: (
      chatId: string,
    ) => Effect.Effect<BotChatLocationView, BotRepository.BotRepositoryError>;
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
  }
>()("t3/bots/runtime/BotConversationService") {}

const DEFAULT_BOT_NAME = "New bot";
const HOME_CHAT_TITLE = "Home";

const DEFAULT_TIME_ZONE = "UTC";

const normalizeTimeZone = (timeZone: string | undefined): string => {
  const trimmed = timeZone?.trim();
  return trimmed === undefined || trimmed.length === 0 ? DEFAULT_TIME_ZONE : trimmed;
};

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

  const run = <A, E>(operation: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    database.transaction(effect).pipe(Effect.mapError((cause) => storageError(operation, cause)));

  const resolveLocalEnvironmentId = Effect.fn("BotConversationService.resolveLocalEnvironmentId")(
    function* () {
      const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
      if (Option.isNone(environment)) return EnvironmentId.make("local");
      return yield* environment.value.getEnvironmentId.pipe(
        Effect.orElseSucceed(() => EnvironmentId.make("local")),
      );
    },
  );

  const resolveDefaultModelSelection = Effect.fn(
    "BotConversationService.resolveDefaultModelSelection",
  )(function* () {
    const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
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

  const markReady = (input: {
    readonly chat: BotRepository.ChatRecord;
    readonly generation: number;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection | undefined;
  }) =>
    run(
      "markChatBindingReady",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const operationId = bindingOperationId(input.chat.chatId, input.generation);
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
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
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

  const seedConversation = Effect.fn("BotConversationService.seedConversation")(function* (input: {
    readonly botId: string;
    readonly homeChatId: string;
    readonly templateId: string | null;
    readonly conversation: {
      readonly timeZone: string;
      readonly goal: string | null;
      readonly soulContent: string | null;
      readonly kickoffSource: BotService.BotKickoffSource;
      readonly modelSelection: ModelSelection | undefined;
    };
    readonly clientRequestId: string | undefined;
  }) {
    if (input.conversation.soulContent !== null) {
      const existingSoul = yield* bots.readHomeFile(input.botId, "SOUL.md");
      if ((existingSoul.content ?? "") !== input.conversation.soulContent) {
        yield* bots.writeHomeFile({
          botId: input.botId,
          path: "SOUL.md",
          content: input.conversation.soulContent,
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: `${input.clientRequestId}:soul` }),
        });
      }
    }
    yield* run(
      "seedConversation",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE bots
            SET
              default_time_zone = COALESCE(default_time_zone, ${input.conversation.timeZone}),
              kickoff_source = COALESCE(kickoff_source, ${input.conversation.kickoffSource}),
              kickoff_status = COALESCE(kickoff_status, 'pending'),
              updated_at = ${nowIso}
            WHERE bot_id = ${input.botId}
          `;
          const chatRows = yield* sql<{ readonly metadata_json: string }>`
            SELECT metadata_json FROM chats WHERE chat_id = ${input.homeChatId} LIMIT 1
          `;
          const metadata = {
            ...parseMetadata(chatRows[0]?.metadata_json),
            ...(input.conversation.goal === null ? {} : { goal: input.conversation.goal }),
            ...(input.conversation.modelSelection === undefined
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
              ${bindingOperationId(input.homeChatId, 1)},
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

  const ensureChatThreadReady = Effect.fn("BotConversationService.ensureChatThreadReady")(
    function* (input: {
      readonly bot: BotRepository.BotRecord;
      readonly chat: BotRepository.ChatRecord;
      readonly generation: number;
      readonly preferredModelSelection: ModelSelection | undefined;
    }) {
      const existing = yield* readBindingRow(input.chat.chatId);
      if (
        existing !== undefined &&
        (existing.status === "ready" ||
          existing.status === "closed" ||
          existing.status === "superseded")
      ) {
        return viewFor(input.chat, existing);
      }
      const environmentId = yield* resolveLocalEnvironmentId();
      yield* markPreparing({
        chat: input.chat,
        generation: input.generation,
        environmentId,
      });
      const preferredModelSelection =
        input.preferredModelSelection ?? modelSelectionFromMetadata(input.chat.metadata);
      const outcome = yield* launchChatThread({
        bot: input.bot,
        chatId: input.chat.chatId,
        generation: input.generation,
        environmentId,
        preferredModelSelection,
      });
      if (outcome.ok) {
        yield* markReady({
          chat: input.chat,
          generation: input.generation,
          environmentId: outcome.environmentId,
          threadId: outcome.threadId,
          modelSelection: preferredModelSelection,
        });
      } else {
        yield* markFailed({
          chat: input.chat,
          generation: input.generation,
          environmentId: outcome.environmentId,
          failure: outcome.failure,
        });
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
    const timeZone = normalizeTimeZone(input.timeZone);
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
        soulContent: input.soulContent ?? null,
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

    yield* seedConversation({
      botId: created.bot.botId,
      homeChatId: created.homeChat.chatId,
      templateId,
      conversation: {
        timeZone,
        goal,
        soulContent: trimOrNull(input.soulContent),
        kickoffSource:
          templateId === null ? (goal === null ? "blank" : "handoff_goal") : "template",
        modelSelection: input.modelSelection,
      },
      clientRequestId: input.clientRequestId,
    });

    const refreshedChats = yield* repository.listChats(created.bot.botId);
    const homeChatRecord =
      refreshedChats.find((chat) => chat.chatId === created.homeChat.chatId) ?? created.homeChat;
    const homeChat = yield* ensureChatThreadReady({
      bot: created.bot,
      chat: homeChatRecord,
      generation: 1,
      preferredModelSelection: input.modelSelection,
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
    return yield* ensureChatThreadReady({
      bot,
      chat,
      generation: 1,
      preferredModelSelection: modelSelectionFromMetadata(chat.metadata),
    });
  });

  const openSideChat: BotConversationService["Service"]["openSideChat"] = Effect.fn(
    "BotConversationService.openSideChat",
  )(function* (input) {
    const bot = yield* repository.getBot(input.botId);
    const chat = yield* bots.openSideChat(input.botId, input.title);
    return yield* ensureChatThreadReady({
      bot,
      chat,
      generation: 1,
      preferredModelSelection: modelSelectionFromMetadata(chat.metadata),
    });
  });

  const resetHomeChat: BotConversationService["Service"]["resetHomeChat"] = Effect.fn(
    "BotConversationService.resetHomeChat",
  )(function* (input) {
    const bot = yield* repository.getBot(input.botId);
    const chats = yield* repository.listChats(input.botId);
    const currentHome = chats.find((chat) => chat.kind === "home" && chat.status === "open");
    const requestedChatId = trimOrNull(input.chatId);
    const newChatId = requestedChatId ?? `chat-${NodeCrypto.randomUUID()}`;
    if (chats.some((chat) => chat.chatId === newChatId)) {
      return yield* new BotRepository.BotConflictError({
        entity: "chat",
        id: newChatId,
        reason: "chat already exists",
      });
    }
    const environmentId = yield* resolveLocalEnvironmentId();
    const preferredModelSelection =
      (currentHome === undefined ? undefined : modelSelectionFromMetadata(currentHome.metadata)) ??
      (yield* resolveDefaultModelSelection());
    const outcome = yield* launchChatThread({
      bot,
      chatId: newChatId,
      generation: 1,
      environmentId,
      preferredModelSelection,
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
              WHERE chat_id = ${currentHome.chatId} AND is_current = 1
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
            environmentId: String(environmentId),
            threadId: String(outcome.threadId),
            generation: 1,
            locationState: "ready" as const,
            ...(preferredModelSelection === undefined
              ? {}
              : { modelSelection: preferredModelSelection }),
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
              ${HOME_CHAT_TITLE},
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
    const closed = yield* bots.closeSideChat(input);
    yield* run(
      "closeChatBinding",
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE chat_bindings
            SET status = 'closed', is_current = 0, updated_at = ${nowIso}
            WHERE chat_id = ${input.chatId}
          `;
        }),
      ),
    );
    const chatRow = yield* readChatRow(input.chatId);
    if (chatRow === undefined) {
      return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: input.chatId });
    }
    const bindingRow = yield* readBindingRow(input.chatId);
    return {
      chat: viewFor(toChatRecord(chatRow), bindingRow),
      handover: closed.handover,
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

  return BotConversationService.of({
    createBot,
    openHomeChat,
    openSideChat,
    resetHomeChat,
    closeSideChat,
    getChatView,
    getChatLocation,
    listChatsWithLocations,
    resolveThreadRole,
  });
});

export const layer: Layer.Layer<
  BotConversationService,
  never,
  BotDatabase.BotDatabase | BotRepository.BotRepository | BotService.BotService
> = Layer.effect(BotConversationService, make);
