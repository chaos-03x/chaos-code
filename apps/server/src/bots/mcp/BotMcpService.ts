// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local bot entity ids; ids are not replay seeds or credentials.
import * as NodeCrypto from "node:crypto";

import {
  BotMemoryReadResult,
  BotMemoryWriteResult,
  OrchestratorMcpFailure,
  canonicalJsonDigest,
  type BotAskOwnerInput,
  type BotAskOwnerResult,
  type BotAutomationListInput,
  type BotAutomationListResult,
  type BotAutomationUpsertInput,
  type BotAutomationUpsertResult,
  type BotChatListInput,
  type BotChatListResult,
  type BotChatOpenInput,
  type BotChatOpenResult,
  type BotChatResetInput,
  type BotChatResetResult,
  type BotItemCommentInput,
  type BotItemCommentResult,
  type BotItemCreateInput,
  type BotItemCreateResult,
  type BotItemListInput,
  type BotItemListResult,
  type BotItemUpdateInput,
  type BotItemUpdateResult,
  type BotMcpAskKind,
  type BotMcpAutomationStatus,
  type BotMcpAutomationView,
  type BotMcpChatKind,
  type BotMcpChatStatus,
  type BotMcpChatView,
  type BotMcpItemAuthorKind,
  type BotMcpItemCommentView,
  type BotMcpItemStatus,
  type BotMcpItemView,
  type BotMcpWaitStatus,
  type BotMcpWaitView,
  type BotMemoryReadInput,
  type BotMemoryUndoInput,
  type BotMemoryUndoResult,
  type BotMemoryWriteInput,
  type BotSessionBinding,
  type BotWaitResolveInput,
  type BotWaitResolveResult,
  type BotWaitUpsertInput,
  type BotWaitUpsertResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { isKnownTimeZone, unknownTimeZoneMessage } from "../automations/scheduleParsing.ts";
import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";

const BOT_MCP_COLUMNS: ReadonlyArray<{
  readonly table: "bots" | "bot_session_bindings" | "bot_home_files" | "bot_memory_revisions";
  readonly column: string;
  readonly definition: string;
}> = [
  {
    table: "bots",
    column: "active_epoch",
    definition: "INTEGER NOT NULL DEFAULT 1",
  },
  {
    table: "bot_session_bindings",
    column: "environment_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "thread_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "provider_instance_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "provider_session_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "epoch",
    definition: "INTEGER NOT NULL DEFAULT 1",
  },
  {
    table: "bot_home_files",
    column: "revision",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "bot_memory_revisions",
    column: "path",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_memory_revisions",
    column: "digest",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_memory_revisions",
    column: "client_request_id",
    definition: "TEXT",
  },
];

const tableColumns = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`.pipe(
    Effect.map((rows) => new Set(rows.map((row) => row.name))),
  );

/**
 * BotDatabase's V1 scaffold predates the MCP binding and memory request fields.
 * Add them on this database's own connection, idempotently, without touching T3's
 * main persistence migrations.
 */
export const ensureBotMcpSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columnsByTable = new Map<string, Set<string>>();
  for (const { table } of BOT_MCP_COLUMNS) {
    if (columnsByTable.has(table)) continue;
    columnsByTable.set(table, yield* tableColumns(sql, table));
  }
  for (const { table, column, definition } of BOT_MCP_COLUMNS) {
    const columns = columnsByTable.get(table);
    if (columns === undefined || columns.has(column)) continue;
    columns.add(column);
    yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
  yield* sql`
    UPDATE bot_session_bindings
    SET provider_session_id = session_id
    WHERE provider_session_id = '' AND session_id <> ''
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_session_bindings_identity_idx
    ON bot_session_bindings (environment_id, thread_id)
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bot_memory_revisions_client_request_idx
    ON bot_memory_revisions (bot_id, client_request_id)
    WHERE client_request_id IS NOT NULL
  `;
});

interface BindingRow {
  readonly bot_id: string;
  readonly active_epoch: number;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly provider_instance_id: string;
  readonly provider_session_id: string;
  readonly epoch: number;
}

const bindingFailure = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const invalidRequest = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export interface UpsertBotSessionBindingInput {
  readonly botId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly providerInstanceId?: string | undefined;
  readonly providerSessionId?: string | undefined;
  readonly epoch?: number | undefined;
}

const readBotActiveEpochWithSql = Effect.fn("BotMcpService.readBotActiveEpochWithSql")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const rows = yield* sql<{ readonly active_epoch: number }>`
      SELECT active_epoch
      FROM bots
      WHERE bot_id = ${botId}
      LIMIT 1
    `;
  return Number(rows[0]?.active_epoch ?? 1);
});

/**
 * Writes a session binding for a thread the bot owns. A binding that already pinned provider
 * credentials is kept as-is: pinning is one-way for a session, and a fresh session must not
 * overwrite it.
 */
export const upsertBotSessionBindingWithSql = Effect.fn(
  "BotMcpService.upsertBotSessionBindingWithSql",
)(function* (sql: SqlClient.SqlClient, input: UpsertBotSessionBindingInput) {
  const providerInstanceId = input.providerInstanceId ?? "";
  const providerSessionId = input.providerSessionId ?? "";
  const existingRows = yield* sql<BindingRow>`
    SELECT
      b.bot_id,
      b.active_epoch,
      s.environment_id,
      s.thread_id,
      s.provider_instance_id,
      s.provider_session_id,
      s.epoch
    FROM bot_session_bindings s
    JOIN bots b ON b.bot_id = s.bot_id
    WHERE s.bot_id = ${input.botId}
      AND s.environment_id = ${input.environmentId}
      AND s.thread_id = ${input.threadId}
    ORDER BY s.created_at ASC
    LIMIT 1
  `;
  const existing = existingRows[0];
  const epoch = input.epoch ?? (yield* readBotActiveEpochWithSql(sql, input.botId));
  const sessionId =
    providerSessionId !== ""
      ? providerSessionId
      : `${input.environmentId}:${input.threadId}:pending`;
  if (existing !== undefined) {
    if (existing.provider_instance_id !== "" || existing.provider_session_id !== "") return;
    yield* sql`
      UPDATE bot_session_bindings
      SET
        provider_instance_id = ${providerInstanceId},
        provider_session_id = ${providerSessionId},
        session_id = ${sessionId},
        epoch = ${epoch}
      WHERE bot_id = ${input.botId}
        AND environment_id = ${input.environmentId}
        AND thread_id = ${input.threadId}
        AND provider_instance_id = ''
        AND provider_session_id = ''
    `;
    return;
  }
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO bot_session_bindings (
      bot_id,
      session_id,
      created_at,
      environment_id,
      thread_id,
      provider_instance_id,
      provider_session_id,
      epoch
    ) VALUES (
      ${input.botId},
      ${sessionId},
      ${nowIso},
      ${input.environmentId},
      ${input.threadId},
      ${providerInstanceId},
      ${providerSessionId},
      ${epoch}
    )
  `;
});

const tableExistsWithSql = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = ${table}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0] !== undefined));

const tableHasColumnWithSql = (sql: SqlClient.SqlClient, table: string, column: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table})
  `.pipe(Effect.map((rows) => rows.some((row) => row.name === column)));

const botOwnsThreadWithSql = Effect.fn("BotMcpService.botOwnsThreadWithSql")(function* (
  sql: SqlClient.SqlClient,
  environmentId: string,
  threadId: string,
  botId: string,
) {
  if (yield* tableExistsWithSql(sql, "bot_thread_control")) {
    const rows = yield* sql<{ readonly bot_id: string }>`
      SELECT bot_id
      FROM bot_thread_control
      WHERE environment_id = ${environmentId}
        AND thread_id = ${threadId}
        AND state = 'bot_managed'
        AND bot_id = ${botId}
      LIMIT 1
    `;
    if (rows[0] !== undefined) return true;
  }
  if (
    (yield* tableExistsWithSql(sql, "chats")) &&
    (yield* tableHasColumnWithSql(sql, "chats", "thread_id"))
  ) {
    const rows = yield* sql<{ readonly bot_id: string }>`
      SELECT bot_id
      FROM chats
      WHERE thread_id = ${threadId}
        AND bot_id = ${botId}
        AND status = 'open'
      LIMIT 1
    `;
    if (rows[0] !== undefined) return true;
  }
  return false;
});

const discoverThreadOwnersWithSql = Effect.fn("BotMcpService.discoverThreadOwnersWithSql")(
  function* (sql: SqlClient.SqlClient, environmentId: string, threadId: string) {
    const owners = new Set<string>();
    if (yield* tableExistsWithSql(sql, "bot_thread_control")) {
      const rows = yield* sql<{ readonly bot_id: string | null }>`
        SELECT DISTINCT bot_id
        FROM bot_thread_control
        WHERE environment_id = ${environmentId}
          AND thread_id = ${threadId}
          AND state = 'bot_managed'
      `;
      for (const row of rows) {
        if (row.bot_id !== null && row.bot_id !== "") owners.add(row.bot_id);
      }
    }
    if (
      (yield* tableExistsWithSql(sql, "chats")) &&
      (yield* tableHasColumnWithSql(sql, "chats", "thread_id"))
    ) {
      const rows = yield* sql<{ readonly bot_id: string | null }>`
        SELECT DISTINCT bot_id
        FROM chats
        WHERE thread_id = ${threadId}
          AND status = 'open'
      `;
      for (const row of rows) {
        if (row.bot_id !== null && row.bot_id !== "") owners.add(row.bot_id);
      }
    }
    return [...owners];
  },
);

const resolveBindingWithSql = Effect.fn("BotMcpService.resolveBindingWithSql")(function* (
  sql: SqlClient.SqlClient,
  scope: McpInvocationContext.McpInvocationScope,
) {
  const thread = scope.thread;
  if (thread === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_credential_required",
      message:
        "Bot tools act as a bound T3 thread session, so they need an agent running inside a bound thread.",
    });
  }
  const rows = yield* sql<BindingRow>`
    SELECT
      b.bot_id,
      b.active_epoch,
      s.environment_id,
      s.thread_id,
      s.provider_instance_id,
      s.provider_session_id,
      s.epoch
    FROM bot_session_bindings s
    JOIN bots b ON b.bot_id = s.bot_id
    WHERE s.environment_id = ${scope.environmentId}
      AND s.thread_id = ${thread.threadId}
    LIMIT 2
  `;
  const row = rows[0];
  if (row === undefined) {
    const owners = yield* discoverThreadOwnersWithSql(sql, scope.environmentId, thread.threadId);
    if (owners.length === 0) {
      return yield* bindingFailure(
        "This thread is not bound to a bot. Bot tools are only available to sessions bound to a bot.",
      );
    }
    if (owners.length > 1) {
      return yield* bindingFailure(
        "Multiple bots own this thread; refuse to guess which bot owns this session.",
      );
    }
    const botId = owners[0]!;
    const botRows = yield* sql<{ readonly active_epoch: number }>`
      SELECT active_epoch
      FROM bots
      WHERE bot_id = ${botId}
      LIMIT 1
    `;
    const bot = botRows[0];
    if (bot === undefined) {
      return yield* bindingFailure(
        "This thread is not bound to a bot. Bot tools are only available to sessions bound to a bot.",
      );
    }
    const activeEpoch = Number(bot.active_epoch);
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO bot_session_bindings (
        bot_id,
        session_id,
        created_at,
        environment_id,
        thread_id,
        provider_instance_id,
        provider_session_id,
        epoch
      ) VALUES (
        ${botId},
        ${thread.providerSessionId},
        ${nowIso},
        ${scope.environmentId},
        ${thread.threadId},
        ${thread.providerInstanceId},
        ${thread.providerSessionId},
        ${activeEpoch}
      )
    `;
    return {
      botId,
      environmentId: scope.environmentId,
      threadId: thread.threadId,
      providerInstanceId: thread.providerInstanceId,
      providerSessionId: thread.providerSessionId,
      epoch: activeEpoch,
    };
  }
  if (rows.length > 1) {
    return yield* bindingFailure(
      "Multiple bot bindings match this thread; refuse to guess which bot owns this session.",
    );
  }
  if (row.epoch !== row.active_epoch) {
    return yield* bindingFailure(
      `This bot session binding is from epoch ${row.epoch}, but bot ${row.bot_id} is now at epoch ${row.active_epoch}. Rebind a fresh session before using bot tools.`,
    );
  }
  const pinned = row.provider_instance_id !== "" || row.provider_session_id !== "";
  if (pinned) {
    if (
      row.provider_instance_id !== thread.providerInstanceId ||
      row.provider_session_id !== thread.providerSessionId
    ) {
      return yield* bindingFailure(
        "This session's provider instance or provider session does not match the bot binding.",
      );
    }
    return {
      botId: row.bot_id,
      environmentId: scope.environmentId,
      threadId: thread.threadId,
      providerInstanceId: thread.providerInstanceId,
      providerSessionId: row.provider_session_id,
      epoch: row.epoch,
    };
  }
  const owned = yield* botOwnsThreadWithSql(sql, scope.environmentId, thread.threadId, row.bot_id);
  if (!owned) {
    return yield* bindingFailure(
      "This thread is not owned by the bot bound to this session, so its pending binding cannot be pinned.",
    );
  }
  const pinnedRows = yield* sql<{
    readonly bot_id: string;
    readonly environment_id: string;
    readonly thread_id: string;
    readonly provider_instance_id: string;
    readonly provider_session_id: string;
    readonly epoch: number;
  }>`
    UPDATE bot_session_bindings
    SET
      provider_instance_id = ${thread.providerInstanceId},
      provider_session_id = ${thread.providerSessionId},
      session_id = ${thread.providerSessionId}
    WHERE bot_id = ${row.bot_id}
      AND environment_id = ${scope.environmentId}
      AND thread_id = ${thread.threadId}
      AND provider_instance_id = ''
      AND provider_session_id = ''
    RETURNING
      bot_id,
      environment_id,
      thread_id,
      provider_instance_id,
      provider_session_id,
      epoch
  `;
  const pinnedRow = pinnedRows[0];
  if (pinnedRow === undefined) {
    return yield* bindingFailure(
      "This session's provider instance or provider session does not match the bot binding.",
    );
  }
  return {
    botId: pinnedRow.bot_id,
    environmentId: scope.environmentId,
    threadId: thread.threadId,
    providerInstanceId: thread.providerInstanceId,
    providerSessionId: pinnedRow.provider_session_id,
    epoch: Number(pinnedRow.epoch),
  };
});

const assertClaims = Effect.fn("BotMcpService.assertClaims")(function* (
  binding: BotSessionBinding,
  input: { readonly botId?: string | undefined; readonly expectedEpoch?: number | undefined },
) {
  if (input.botId !== undefined && input.botId !== binding.botId) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "The provided botId does not match the bot bound to this session. Bot tools never act on a caller-provided botId.",
    });
  }
  if (input.expectedEpoch !== undefined && input.expectedEpoch !== binding.epoch) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `expectedEpoch ${input.expectedEpoch} does not match the bound bot's active epoch ${binding.epoch}.`,
    });
  }
});

const memoryDigest = (path: string, content: string): string =>
  canonicalJsonDigest({ path, content });

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);

/**
 * Bot Home paths come from a model, so they go through the same validation as the snapshot
 * store: a normalized relative path that can never escape the bot's home directory.
 */
const validateMemoryPath = (path: string): Effect.Effect<void, OrchestratorMcpFailure> =>
  BotHomeSnapshot.validateBotHomePath(path).pipe(
    Effect.mapError((error) => invalidRequest(error.message)),
  );

/**
 * Mirror a committed memory file into the read-only snapshot store so exports handed to a
 * remote host carry it. `syncFile` is idempotent, so replays heal an earlier sync that failed
 * after the memory row committed. Without a snapshot service (standalone toolkits) this is a no-op.
 */
const syncSnapshotFile = Effect.fn("BotMcpService.syncSnapshotFile")(function* (
  injected: BotHomeSnapshot.BotHomeSnapshot["Service"] | undefined,
  botId: string,
  path: string,
  content: string,
) {
  // The MCP toolkit builds its own service from the database alone, so a runtime that
  // provided the snapshot store still reaches this call through the fiber's context.
  const snapshot =
    injected ?? Option.getOrUndefined(yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot));
  if (snapshot === undefined) return;
  yield* snapshot.syncFile(botId, path, content).pipe(
    Effect.asVoid,
    Effect.mapError((error) =>
      isOrchestratorMcpFailure(error)
        ? error
        : new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "The bot home snapshot store is unavailable.",
          }),
    ),
  );
});

const mapStorageFailure = (
  error:
    | OrchestratorMcpFailure
    | BotDatabase.BotDatabaseError
    | BotDatabase.BotDatabaseDisabledError
    | SqlError,
): OrchestratorMcpFailure =>
  isOrchestratorMcpFailure(error)
    ? error
    : new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "The bot persistence store is unavailable.",
      });

interface HomeFileRow {
  readonly content: string;
  readonly revision: number;
  readonly updated_at: string;
}

interface RevisionRequestRow {
  readonly revision: number;
  readonly path: string;
  readonly content: string;
  readonly digest: string;
  readonly created_at: string;
}

interface MemoryRevisionRow {
  readonly bot_id: string;
  readonly revision: number;
  readonly content: string;
  readonly created_at: string;
  readonly path: string;
  readonly digest: string;
  readonly client_request_id: string | null;
  readonly kind: string;
  readonly reverted_from_revision: number | null;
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

interface ItemRow {
  readonly item_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly number: number;
  readonly client_request_id: string | null;
  readonly create_request_json: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly done_means: string | null;
  readonly status: string;
  readonly version: number;
  readonly snoozed_until: string | null;
  readonly close_note: string | null;
  readonly last_activity_at: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly closed_at: string | null;
}

interface ItemCommentRow {
  readonly comment_id: string;
  readonly item_id: string;
  readonly client_request_id: string | null;
  readonly author_kind: string;
  readonly author_id: string | null;
  readonly body: string;
  readonly created_at: string;
}

interface WaitRow {
  readonly wait_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly item_id: string | null;
  readonly kind: string;
  readonly reason: string;
  readonly status: string;
  readonly due_at: string | null;
  readonly resolution: string | null;
  readonly metadata_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly resolved_at: string | null;
}

interface AutomationRow {
  readonly automation_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly kind: string;
  readonly name: string;
  readonly description: string | null;
  readonly schedule: string | null;
  readonly time_zone: string;
  readonly enabled: number;
  readonly status: string;
  readonly event_source: string | null;
  readonly event_name: string | null;
  readonly config_json: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const optionalTrimmed = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const serializeJson = (value: unknown): string => JSON.stringify(value) ?? "{}";

const parseJsonObject = (value: string): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const newId = (prefix: string): string => `${prefix}-${NodeCrypto.randomUUID()}`;

const isOneOf = <T extends string>(values: readonly T[], value: string): value is T =>
  (values as readonly string[]).includes(value);

const CHAT_KINDS: readonly BotMcpChatKind[] = ["home", "side", "automation", "external", "group"];
const CHAT_STATUSES: readonly BotMcpChatStatus[] = ["open", "archived", "closed"];
const ITEM_STATUSES: readonly BotMcpItemStatus[] = [
  "planned",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
];
const ITEM_AUTHOR_KINDS: readonly BotMcpItemAuthorKind[] = ["owner", "bot", "worker", "system"];
const WAIT_STATUSES: readonly BotMcpWaitStatus[] = ["active", "resolved", "cancelled", "expired"];
const AUTOMATION_STATUSES: readonly BotMcpAutomationStatus[] = ["active", "paused", "archived"];

const toChatKind = (value: string): BotMcpChatKind => (isOneOf(CHAT_KINDS, value) ? value : "side");
const toChatStatus = (value: string): BotMcpChatStatus =>
  isOneOf(CHAT_STATUSES, value) ? value : "open";
const toItemStatus = (value: string): BotMcpItemStatus =>
  isOneOf(ITEM_STATUSES, value) ? value : "planned";
const toAuthorKind = (value: string): BotMcpItemAuthorKind =>
  isOneOf(ITEM_AUTHOR_KINDS, value) ? value : "system";
const toWaitStatus = (value: string): BotMcpWaitStatus =>
  isOneOf(WAIT_STATUSES, value) ? value : "active";
const toAutomationStatus = (value: string): BotMcpAutomationStatus =>
  isOneOf(AUTOMATION_STATUSES, value) ? value : "active";

const isItemTerminal = (status: BotMcpItemStatus): boolean =>
  status === "done" || status === "canceled";
const isWaitTerminal = (status: BotMcpWaitStatus): boolean => status !== "active";

const toChatView = (row: ChatRow): BotMcpChatView => ({
  chatId: row.chat_id,
  botId: row.bot_id,
  kind: toChatKind(row.kind),
  title: row.title,
  status: toChatStatus(row.status),
  parentChatId: row.parent_chat_id,
  metadata: parseJsonObject(row.metadata_json),
  createdEpoch: Number(row.created_epoch),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  archivedAt: row.archived_at,
  closedAt: row.closed_at,
});

const toItemView = (row: ItemRow): BotMcpItemView => ({
  itemId: row.item_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  number: Number(row.number),
  title: row.title,
  description: row.description,
  doneMeans: row.done_means,
  status: toItemStatus(row.status),
  version: Number(row.version),
  snoozedUntil: row.snoozed_until,
  closeNote: row.close_note,
  lastActivityAt: row.last_activity_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  closedAt: row.closed_at,
});

const toItemCommentView = (row: ItemCommentRow): BotMcpItemCommentView => ({
  commentId: row.comment_id,
  itemId: row.item_id,
  authorKind: toAuthorKind(row.author_kind),
  authorId: row.author_id,
  body: row.body,
  createdAt: row.created_at,
});

const toWaitView = (row: WaitRow): BotMcpWaitView => ({
  waitId: row.wait_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  itemId: row.item_id,
  kind: row.kind,
  reason: row.reason,
  status: toWaitStatus(row.status),
  dueAt: row.due_at,
  resolution: row.resolution,
  metadata: parseJsonObject(row.metadata_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  resolvedAt: row.resolved_at,
});

const toAutomationView = (row: AutomationRow): BotMcpAutomationView => ({
  automationId: row.automation_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  kind: row.kind,
  name: row.name,
  description: row.description,
  schedule: row.schedule,
  timeZone: row.time_zone,
  enabled: Number(row.enabled) === 1,
  status: toAutomationStatus(row.status),
  eventSource: row.event_source,
  eventName: row.event_name,
  config: parseJsonObject(row.config_json),
  nextRunAt: row.next_run_at,
  lastRunAt: row.last_run_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const requireOwnedChatRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  chatId: string,
) {
  const rows = yield* sql<ChatRow>`
    SELECT * FROM chats WHERE chat_id = ${chatId} AND bot_id = ${botId} LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) {
    return yield* invalidRequest(`Bot chat "${chatId}" was not found for the bound bot.`);
  }
  return row;
});

const requireOwnedItemRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  itemId: string,
) {
  const rows = yield* sql<ItemRow>`
    SELECT * FROM items WHERE item_id = ${itemId} AND bot_id = ${botId} LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) {
    return yield* invalidRequest(`Bot item "${itemId}" was not found for the bound bot.`);
  }
  return row;
});

const requireOwnedWaitRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  waitId: string,
) {
  const rows = yield* sql<WaitRow>`
    SELECT * FROM waits WHERE wait_id = ${waitId} AND bot_id = ${botId} LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) {
    return yield* invalidRequest(`Bot wait "${waitId}" was not found for the bound bot.`);
  }
  return row;
});

interface UpsertWaitSqlInput {
  readonly waitId?: string | undefined;
  readonly chatId?: string | null | undefined;
  readonly itemId?: string | null | undefined;
  readonly kind?: string | undefined;
  readonly reason: string;
  readonly status?: BotMcpWaitStatus | undefined;
  readonly dueAt?: string | null | undefined;
  readonly resolution?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

const upsertWaitWithSql = Effect.fn("BotMcpService.upsertWaitWithSql")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  input: UpsertWaitSqlInput,
): Effect.fn.Return<BotMcpWaitView, OrchestratorMcpFailure | SqlError> {
  const reason = input.reason.trim();
  if (reason.length === 0) {
    return yield* invalidRequest("Wait reason must not be empty.");
  }
  const status = input.status ?? "active";
  const explicitWaitId = optionalTrimmed(input.waitId);
  if (input.waitId !== undefined && explicitWaitId === null) {
    return yield* invalidRequest("waitId must not be empty.");
  }
  const chatId = optionalTrimmed(input.chatId);
  if (chatId !== null) yield* requireOwnedChatRow(sql, botId, chatId);
  const itemId = optionalTrimmed(input.itemId);
  if (itemId !== null) yield* requireOwnedItemRow(sql, botId, itemId);
  const kind = optionalTrimmed(input.kind) ?? "event";
  const metadataJson = serializeJson(input.metadata ?? {});
  const waitId = explicitWaitId ?? newId("wait");
  const existingRows = yield* sql<WaitRow>`
    SELECT * FROM waits WHERE wait_id = ${waitId} LIMIT 1
  `;
  const existing = existingRows[0];
  if (existing !== undefined && existing.bot_id !== botId) {
    return yield* invalidRequest(`Bot wait "${waitId}" belongs to another bot.`);
  }
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const resolvedAt = isWaitTerminal(status) ? (existing?.resolved_at ?? nowIso) : null;
  if (existing === undefined) {
    yield* sql`
      INSERT INTO waits (
        wait_id,
        bot_id,
        chat_id,
        item_id,
        kind,
        reason,
        status,
        due_at,
        resolution,
        metadata_json,
        created_at,
        updated_at,
        resolved_at
      ) VALUES (
        ${waitId},
        ${botId},
        ${chatId},
        ${itemId},
        ${kind},
        ${reason},
        ${status},
        ${input.dueAt ?? null},
        ${input.resolution ?? null},
        ${metadataJson},
        ${nowIso},
        ${nowIso},
        ${resolvedAt}
      )
    `;
  } else {
    yield* sql`
      UPDATE waits
      SET
        chat_id = ${chatId},
        item_id = ${itemId},
        kind = ${kind},
        reason = ${reason},
        status = ${status},
        due_at = ${input.dueAt ?? null},
        resolution = ${input.resolution ?? null},
        metadata_json = ${metadataJson},
        updated_at = ${nowIso},
        resolved_at = ${resolvedAt}
      WHERE wait_id = ${waitId} AND bot_id = ${botId}
    `;
  }
  if (itemId !== null) {
    yield* sql`
      UPDATE items
      SET last_activity_at = ${nowIso}, updated_at = ${nowIso}
      WHERE item_id = ${itemId} AND bot_id = ${botId}
    `;
  }
  const rows = yield* sql<WaitRow>`SELECT * FROM waits WHERE wait_id = ${waitId} LIMIT 1`;
  const row = rows[0];
  if (row === undefined) {
    return yield* invalidRequest(`Bot wait "${waitId}" was not found after saving.`);
  }
  return toWaitView(row);
});

export class BotMcpService extends Context.Service<
  BotMcpService,
  {
    readonly resolveCallerBinding: (
      scope: McpInvocationContext.McpInvocationScope,
    ) => Effect.Effect<BotSessionBinding, OrchestratorMcpFailure>;
    readonly readMemory: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotMemoryReadInput,
    ) => Effect.Effect<BotMemoryReadResult, OrchestratorMcpFailure>;
    readonly writeMemory: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotMemoryWriteInput,
    ) => Effect.Effect<BotMemoryWriteResult, OrchestratorMcpFailure>;
    readonly undoMemory: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotMemoryUndoInput,
    ) => Effect.Effect<BotMemoryUndoResult, OrchestratorMcpFailure>;
    readonly listChats: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotChatListInput,
    ) => Effect.Effect<BotChatListResult, OrchestratorMcpFailure>;
    readonly openChat: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotChatOpenInput,
    ) => Effect.Effect<BotChatOpenResult, OrchestratorMcpFailure>;
    readonly resetChat: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotChatResetInput,
    ) => Effect.Effect<BotChatResetResult, OrchestratorMcpFailure>;
    readonly createItem: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotItemCreateInput,
    ) => Effect.Effect<BotItemCreateResult, OrchestratorMcpFailure>;
    readonly listItems: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotItemListInput,
    ) => Effect.Effect<BotItemListResult, OrchestratorMcpFailure>;
    readonly updateItem: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotItemUpdateInput,
    ) => Effect.Effect<BotItemUpdateResult, OrchestratorMcpFailure>;
    readonly addItemComment: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotItemCommentInput,
    ) => Effect.Effect<BotItemCommentResult, OrchestratorMcpFailure>;
    readonly upsertWait: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotWaitUpsertInput,
    ) => Effect.Effect<BotWaitUpsertResult, OrchestratorMcpFailure>;
    readonly resolveWait: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotWaitResolveInput,
    ) => Effect.Effect<BotWaitResolveResult, OrchestratorMcpFailure>;
    readonly listAutomations: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotAutomationListInput,
    ) => Effect.Effect<BotAutomationListResult, OrchestratorMcpFailure>;
    readonly upsertAutomation: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotAutomationUpsertInput,
    ) => Effect.Effect<BotAutomationUpsertResult, OrchestratorMcpFailure>;
    readonly askOwner: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotAskOwnerInput,
    ) => Effect.Effect<BotAskOwnerResult, OrchestratorMcpFailure>;
  }
>()("t3/bots/mcp/BotMcpService") {}

const makeBotMcpService = Effect.fn("BotMcpService.make")(function* (
  database: BotDatabase.BotDatabase["Service"],
  snapshot?: BotHomeSnapshot.BotHomeSnapshot["Service"] | undefined,
) {
  yield* database.transaction(ensureBotMcpSchema).pipe(Effect.orDie);

  const resolveCallerBinding = Effect.fn("BotMcpService.resolveCallerBinding")(function* (
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    return yield* database
      .transaction(Effect.flatMap(SqlClient.SqlClient, (sql) => resolveBindingWithSql(sql, scope)))
      .pipe(Effect.mapError(mapStorageFailure));
  });

  const withBot = <A, E extends OrchestratorMcpFailure | SqlError>(
    scope: McpInvocationContext.McpInvocationScope,
    input: { readonly botId?: string | undefined; readonly expectedEpoch?: number | undefined },
    effect: (sql: SqlClient.SqlClient, binding: BotSessionBinding) => Effect.Effect<A, E>,
  ): Effect.Effect<A, OrchestratorMcpFailure> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const binding = yield* resolveBindingWithSql(sql, scope);
          yield* assertClaims(binding, input);
          return yield* effect(sql, binding);
        }),
      )
      .pipe(Effect.mapError(mapStorageFailure));

  const readMemory = Effect.fn("BotMcpService.readMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryReadInput,
  ) {
    yield* validateMemoryPath(input.path);
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const rows = yield* sql<HomeFileRow>`
          SELECT content, revision, updated_at
          FROM bot_home_files
          WHERE bot_id = ${binding.botId} AND path = ${input.path}
          LIMIT 1
        `;
        const file = rows[0];
        return {
          botId: binding.botId,
          path: input.path,
          revision: file?.revision ?? 0,
          content: file?.content ?? null,
          updatedAt: file?.updated_at ?? null,
          epoch: binding.epoch,
        };
      }),
    );
  });

  const writeMemory = Effect.fn("BotMcpService.writeMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryWriteInput,
  ) {
    yield* validateMemoryPath(input.path);
    const written = yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const digest = memoryDigest(input.path, input.content);
        const existingRows = yield* sql<RevisionRequestRow>`
          SELECT revision, path, content, digest, created_at
          FROM bot_memory_revisions
          WHERE bot_id = ${binding.botId} AND client_request_id = ${input.clientRequestId}
          LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined) {
          if (
            existing.digest === digest &&
            existing.path === input.path &&
            existing.content === input.content
          ) {
            return {
              botId: binding.botId,
              path: existing.path,
              revision: existing.revision,
              content: existing.content,
              createdAt: existing.created_at,
              epoch: binding.epoch,
              replayed: true,
            };
          }
          return yield* invalidRequest(
            `clientRequestId "${input.clientRequestId}" was already used for a different bot_memory_write. Retry with identical content or use a new clientRequestId.`,
          );
        }
        const fileRows = yield* sql<{ readonly revision: number }>`
          SELECT revision
          FROM bot_home_files
          WHERE bot_id = ${binding.botId} AND path = ${input.path}
          LIMIT 1
        `;
        const currentVersion = fileRows[0]?.revision ?? 0;
        if (input.baseVersion !== undefined && input.baseVersion !== currentVersion) {
          return yield* invalidRequest(
            `Version conflict for "${input.path}": baseVersion ${input.baseVersion} is stale; the latest revision is ${currentVersion}. Read it again and retry with a new clientRequestId.`,
          );
        }
        const nextRows = yield* sql<{ readonly revision: number }>`
          SELECT COALESCE(MAX(revision), 0) + 1 AS revision
          FROM bot_memory_revisions
          WHERE bot_id = ${binding.botId}
        `;
        const revision = nextRows[0]?.revision ?? 1;
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO bot_memory_revisions (
            bot_id,
            revision,
            content,
            created_at,
            path,
            digest,
            client_request_id
          )
          VALUES (
            ${binding.botId},
            ${revision},
            ${input.content},
            ${createdAt},
            ${input.path},
            ${digest},
            ${input.clientRequestId}
          )
        `;
        yield* sql`
          INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
          VALUES (
            ${binding.botId},
            ${input.path},
            ${input.content},
            ${createdAt},
            ${revision}
          )
          ON CONFLICT(bot_id, path) DO UPDATE SET
            content = excluded.content,
            updated_at = excluded.updated_at,
            revision = excluded.revision
        `;
        return {
          botId: binding.botId,
          path: input.path,
          revision,
          content: input.content,
          createdAt,
          epoch: binding.epoch,
          replayed: false,
        };
      }),
    );
    // Sync on replays too: it is a no-op when the blob is already stored, and it heals a
    // previous sync that failed after the memory row committed.
    yield* syncSnapshotFile(snapshot, written.botId, written.path, written.content);
    return written;
  });

  const undoMemory = Effect.fn("BotMcpService.undoMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryUndoInput,
  ) {
    const undone = yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const targetRows = yield* sql<MemoryRevisionRow>`
          SELECT
            bot_id,
            revision,
            content,
            created_at,
            path,
            digest,
            client_request_id,
            kind,
            reverted_from_revision
          FROM bot_memory_revisions
          WHERE bot_id = ${binding.botId} AND revision = ${input.revision}
          LIMIT 1
        `;
        const target = targetRows[0];
        if (target === undefined) {
          return yield* invalidRequest(
            `Bot memory revision ${input.revision} was not found for the bound bot.`,
          );
        }
        if (target.path.trim().length === 0) {
          return yield* invalidRequest(
            `Bot memory revision ${input.revision} has no file path to restore.`,
          );
        }
        yield* validateMemoryPath(target.path);
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        if (input.clientRequestId !== undefined && clientRequestId === null) {
          return yield* invalidRequest("clientRequestId must not be empty.");
        }
        if (clientRequestId !== null) {
          const existingRows = yield* sql<MemoryRevisionRow>`
            SELECT
              bot_id,
              revision,
              content,
              created_at,
              path,
              digest,
              client_request_id,
              kind,
              reverted_from_revision
            FROM bot_memory_revisions
            WHERE bot_id = ${binding.botId} AND client_request_id = ${clientRequestId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (
              existing.kind === "undo" &&
              Number(existing.reverted_from_revision) === Number(target.revision) &&
              existing.path === target.path &&
              existing.content === target.content
            ) {
              return {
                botId: binding.botId,
                path: existing.path,
                revision: Number(existing.revision),
                content: existing.content,
                revertedFromRevision: Number(existing.reverted_from_revision),
                createdAt: existing.created_at,
                epoch: binding.epoch,
                replayed: true,
              };
            }
            return yield* invalidRequest(
              `clientRequestId "${clientRequestId}" was already used for a different bot_memory_undo. Retry with identical input or use a new clientRequestId.`,
            );
          }
        }
        const digest = memoryDigest(target.path, target.content);
        const nextRows = yield* sql<{ readonly revision: number }>`
          SELECT COALESCE(MAX(revision), 0) + 1 AS revision
          FROM bot_memory_revisions
          WHERE bot_id = ${binding.botId}
        `;
        const revision = Number(nextRows[0]?.revision ?? 1);
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO bot_memory_revisions (
            bot_id,
            revision,
            content,
            created_at,
            path,
            digest,
            client_request_id,
            kind,
            reverted_from_revision
          ) VALUES (
            ${binding.botId},
            ${revision},
            ${target.content},
            ${createdAt},
            ${target.path},
            ${digest},
            ${clientRequestId},
            'undo',
            ${Number(target.revision)}
          )
        `;
        yield* sql`
          INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
          VALUES (${binding.botId}, ${target.path}, ${target.content}, ${createdAt}, ${revision})
          ON CONFLICT(bot_id, path) DO UPDATE SET
            content = excluded.content,
            updated_at = excluded.updated_at,
            revision = excluded.revision
        `;
        return {
          botId: binding.botId,
          path: target.path,
          revision,
          content: target.content,
          revertedFromRevision: Number(target.revision),
          createdAt,
          epoch: binding.epoch,
          replayed: false,
        };
      }),
    );
    // Same as writeMemory: a replay re-syncs, which is a no-op unless an earlier sync failed.
    yield* syncSnapshotFile(snapshot, undone.botId, undone.path, undone.content);
    return undone;
  });

  const listChats = Effect.fn("BotMcpService.listChats")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotChatListInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const kind = input.kind ?? null;
        const status = input.status ?? null;
        const rows = yield* sql<ChatRow>`
          SELECT *
          FROM chats
          WHERE bot_id = ${binding.botId}
            AND (${kind} IS NULL OR kind = ${kind})
            AND (${status} IS NULL OR status = ${status})
          ORDER BY created_at ASC, chat_id ASC
        `;
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          chats: rows.map(toChatView),
        };
      }),
    );
  });

  const openChat = Effect.fn("BotMcpService.openChat")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotChatOpenInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const kind = input.kind ?? "side";
        const explicitChatId = optionalTrimmed(input.chatId);
        if (input.chatId !== undefined && explicitChatId === null) {
          return yield* invalidRequest("chatId must not be empty.");
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        if (kind === "home") {
          const openHomeRows = yield* sql<ChatRow>`
            SELECT *
            FROM chats
            WHERE bot_id = ${binding.botId} AND kind = 'home' AND status = 'open'
            ORDER BY created_at DESC, chat_id DESC
            LIMIT 1
          `;
          const openHome = openHomeRows[0];
          if (openHome !== undefined) {
            return {
              botId: binding.botId,
              epoch: binding.epoch,
              chat: toChatView(openHome),
              created: false,
            };
          }
          if (explicitChatId !== null) {
            const duplicateRows = yield* sql<{ readonly chat_id: string }>`
              SELECT chat_id FROM chats WHERE chat_id = ${explicitChatId} LIMIT 1
            `;
            if (duplicateRows[0] !== undefined) {
              return yield* invalidRequest(`Bot chat "${explicitChatId}" already exists.`);
            }
          }
          const chatId = explicitChatId ?? newId("chat");
          const title = optionalTrimmed(input.title) ?? "Home";
          const metadataJson = serializeJson(input.metadata ?? {});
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
              ${chatId},
              ${binding.botId},
              'home',
              ${title},
              'open',
              NULL,
              ${metadataJson},
              ${binding.epoch},
              ${nowIso},
              ${nowIso},
              NULL,
              NULL
            )
          `;
          const createdRows = yield* sql<ChatRow>`
            SELECT * FROM chats WHERE chat_id = ${chatId} LIMIT 1
          `;
          const created = createdRows[0];
          if (created === undefined) {
            return yield* invalidRequest(`Bot chat "${chatId}" was not found after creating.`);
          }
          return {
            botId: binding.botId,
            epoch: binding.epoch,
            chat: toChatView(created),
            created: true,
          };
        }

        const homeRows = yield* sql<ChatRow>`
          SELECT *
          FROM chats
          WHERE bot_id = ${binding.botId} AND kind = 'home' AND status = 'open'
          ORDER BY created_at DESC, chat_id DESC
          LIMIT 1
        `;
        let home = homeRows[0];
        if (home === undefined) {
          const homeChatId = newId("chat");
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
              ${homeChatId},
              ${binding.botId},
              'home',
              'Home',
              'open',
              NULL,
              '{}',
              ${binding.epoch},
              ${nowIso},
              ${nowIso},
              NULL,
              NULL
            )
          `;
          const insertedHome = yield* sql<ChatRow>`
            SELECT * FROM chats WHERE chat_id = ${homeChatId} LIMIT 1
          `;
          home = insertedHome[0];
          if (home === undefined) {
            return yield* invalidRequest("The bound bot's home chat could not be opened.");
          }
        }
        if (explicitChatId !== null) {
          const existingRows = yield* sql<ChatRow>`
            SELECT * FROM chats WHERE chat_id = ${explicitChatId} LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (
              existing.bot_id === binding.botId &&
              existing.kind === "side" &&
              existing.parent_chat_id === home.chat_id
            ) {
              return {
                botId: binding.botId,
                epoch: binding.epoch,
                chat: toChatView(existing),
                created: false,
              };
            }
            return yield* invalidRequest(`Bot chat "${explicitChatId}" already exists.`);
          }
        }
        const chatId = explicitChatId ?? newId("chat");
        const title = optionalTrimmed(input.title) ?? "Side chat";
        const metadataJson = serializeJson({
          ...input.metadata,
          parentChatId: home.chat_id,
        });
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
            ${chatId},
            ${binding.botId},
            'side',
            ${title},
            'open',
            ${home.chat_id},
            ${metadataJson},
            ${binding.epoch},
            ${nowIso},
            ${nowIso},
            NULL,
            NULL
          )
        `;
        const createdRows = yield* sql<ChatRow>`
          SELECT * FROM chats WHERE chat_id = ${chatId} LIMIT 1
        `;
        const created = createdRows[0];
        if (created === undefined) {
          return yield* invalidRequest(`Bot chat "${chatId}" was not found after creating.`);
        }
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          chat: toChatView(created),
          created: true,
        };
      }),
    );
  });

  const resetChat = Effect.fn("BotMcpService.resetChat")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotChatResetInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const explicitChatId = optionalTrimmed(input.chatId);
        if (input.chatId !== undefined && explicitChatId === null) {
          return yield* invalidRequest("chatId must not be empty.");
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const currentRows = yield* sql<ChatRow>`
          SELECT *
          FROM chats
          WHERE bot_id = ${binding.botId} AND kind = 'home' AND status = 'open'
          ORDER BY created_at DESC, chat_id DESC
          LIMIT 1
        `;
        const current = currentRows[0];
        let archivedChat: BotMcpChatView | null = null;
        if (current !== undefined) {
          const archived = yield* sql<ChatRow>`
            UPDATE chats
            SET status = 'archived', archived_at = ${nowIso}, updated_at = ${nowIso}
            WHERE chat_id = ${current.chat_id} AND bot_id = ${binding.botId}
            RETURNING *
          `;
          const archivedRow = archived[0];
          archivedChat =
            archivedRow === undefined
              ? toChatView({
                  ...current,
                  status: "archived",
                  archived_at: nowIso,
                  updated_at: nowIso,
                })
              : toChatView(archivedRow);
        }
        if (explicitChatId !== null) {
          const duplicateRows = yield* sql<{ readonly chat_id: string }>`
            SELECT chat_id FROM chats WHERE chat_id = ${explicitChatId} LIMIT 1
          `;
          if (duplicateRows[0] !== undefined) {
            return yield* invalidRequest(`Bot chat "${explicitChatId}" already exists.`);
          }
        }
        const chatId = explicitChatId ?? newId("chat");
        const title = input.title === undefined ? "Home" : optionalTrimmed(input.title);
        const metadataJson = serializeJson(input.metadata ?? {});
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
            ${chatId},
            ${binding.botId},
            'home',
            ${title},
            'open',
            NULL,
            ${metadataJson},
            ${binding.epoch},
            ${nowIso},
            ${nowIso},
            NULL,
            NULL
          )
        `;
        const createdRows = yield* sql<ChatRow>`
          SELECT * FROM chats WHERE chat_id = ${chatId} LIMIT 1
        `;
        const homeChat = createdRows[0];
        if (homeChat === undefined) {
          return yield* invalidRequest(`Bot chat "${chatId}" was not found after resetting.`);
        }
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          archivedChat,
          homeChat: toChatView(homeChat),
        };
      }),
    );
  });

  const createItem = Effect.fn("BotMcpService.createItem")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemCreateInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const title = input.title.trim();
        if (title.length === 0) return yield* invalidRequest("Item title must not be empty.");
        const status = input.status ?? "planned";
        if (!isOneOf(ITEM_STATUSES, status)) {
          return yield* invalidRequest("status must be a bot item status.");
        }
        const explicitItemId = optionalTrimmed(input.itemId);
        if (input.itemId !== undefined && explicitItemId === null) {
          return yield* invalidRequest("itemId must not be empty.");
        }
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        if (clientRequestId === null) {
          return yield* invalidRequest("clientRequestId must not be empty.");
        }
        const chatId = optionalTrimmed(input.chatId);
        if (chatId !== null) yield* requireOwnedChatRow(sql, binding.botId, chatId);
        const description = input.description ?? null;
        const doneMeans = input.doneMeans ?? null;
        const snoozedUntil = input.snoozedUntil ?? null;
        const requestJson = serializeJson({
          itemId: explicitItemId,
          chatId,
          title,
          description,
          doneMeans,
          status,
          snoozedUntil,
        });
        const existingRows = yield* sql<ItemRow>`
          SELECT *
          FROM items
          WHERE bot_id = ${binding.botId} AND client_request_id = ${clientRequestId}
          LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined) {
          if (existing.create_request_json === requestJson) {
            return {
              botId: binding.botId,
              epoch: binding.epoch,
              item: toItemView(existing),
              replayed: true,
            };
          }
          return yield* invalidRequest(
            `clientRequestId "${clientRequestId}" was already used for a different bot_item_create. Retry with identical fields or use a new clientRequestId.`,
          );
        }
        const itemId = explicitItemId ?? newId("item");
        if (explicitItemId !== null) {
          const duplicateRows = yield* sql<{ readonly item_id: string }>`
            SELECT item_id FROM items WHERE item_id = ${itemId} LIMIT 1
          `;
          if (duplicateRows[0] !== undefined) {
            return yield* invalidRequest(`Bot item "${itemId}" already exists.`);
          }
        }
        const numberRows = yield* sql<{ readonly number: number }>`
          SELECT COALESCE(MAX(number), 0) + 1 AS number
          FROM items
          WHERE bot_id = ${binding.botId}
        `;
        const number = Number(numberRows[0]?.number ?? 1);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const closedAt = isItemTerminal(status) ? nowIso : null;
        yield* sql`
          INSERT INTO items (
            item_id,
            bot_id,
            chat_id,
            number,
            client_request_id,
            create_request_json,
            title,
            description,
            done_means,
            status,
            version,
            snoozed_until,
            close_note,
            last_activity_at,
            created_at,
            updated_at,
            closed_at
          ) VALUES (
            ${itemId},
            ${binding.botId},
            ${chatId},
            ${number},
            ${clientRequestId},
            ${requestJson},
            ${title},
            ${description},
            ${doneMeans},
            ${status},
            1,
            ${snoozedUntil},
            NULL,
            ${nowIso},
            ${nowIso},
            ${nowIso},
            ${closedAt}
          )
        `;
        const createdRows = yield* sql<ItemRow>`
          SELECT * FROM items WHERE item_id = ${itemId} LIMIT 1
        `;
        const created = createdRows[0];
        if (created === undefined) {
          return yield* invalidRequest(`Bot item "${itemId}" was not found after creating.`);
        }
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          item: toItemView(created),
          replayed: false,
        };
      }),
    );
  });

  const listItems = Effect.fn("BotMcpService.listItems")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemListInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const status = input.status ?? null;
        const rows = yield* sql<ItemRow>`
          SELECT *
          FROM items
          WHERE bot_id = ${binding.botId}
            AND (${status} IS NULL OR status = ${status})
          ORDER BY number ASC, item_id ASC
        `;
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          items: rows.map(toItemView),
        };
      }),
    );
  });

  const updateItem = Effect.fn("BotMcpService.updateItem")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemUpdateInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const current = yield* requireOwnedItemRow(sql, binding.botId, input.itemId);
        const currentVersion = Number(current.version);
        if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
          return yield* invalidRequest(
            `Version conflict for bot item "${input.itemId}": expectedVersion ${input.expectedVersion} is stale; the latest version is ${currentVersion}. Read it again and retry.`,
          );
        }
        const title = input.title === undefined ? current.title : input.title.trim();
        if (title.length === 0) return yield* invalidRequest("Item title must not be empty.");
        const status = input.status ?? toItemStatus(current.status);
        const description =
          input.description === undefined ? current.description : input.description;
        const doneMeans = input.doneMeans === undefined ? current.done_means : input.doneMeans;
        const snoozedUntil =
          input.snoozedUntil === undefined ? current.snoozed_until : input.snoozedUntil;
        const wasTerminal = isItemTerminal(toItemStatus(current.status));
        const nextTerminal = isItemTerminal(status);
        let closeNote = input.closeNote === undefined ? current.close_note : input.closeNote;
        if (wasTerminal && !nextTerminal) closeNote = null;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const closedAt = nextTerminal ? (current.closed_at ?? nowIso) : null;
        const updatedRows = yield* sql<ItemRow>`
          UPDATE items
          SET
            title = ${title},
            description = ${description},
            done_means = ${doneMeans},
            status = ${status},
            version = ${currentVersion + 1},
            snoozed_until = ${snoozedUntil},
            close_note = ${closeNote},
            last_activity_at = ${nowIso},
            updated_at = ${nowIso},
            closed_at = ${closedAt}
          WHERE item_id = ${input.itemId} AND bot_id = ${binding.botId}
          RETURNING *
        `;
        const row = updatedRows[0];
        if (row === undefined) {
          return yield* invalidRequest(
            `Bot item "${input.itemId}" was not found for the bound bot.`,
          );
        }
        return { botId: binding.botId, epoch: binding.epoch, item: toItemView(row) };
      }),
    );
  });

  const addItemComment = Effect.fn("BotMcpService.addItemComment")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemCommentInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        if (input.body.trim().length === 0) {
          return yield* invalidRequest("Comment body must not be empty.");
        }
        const authorKind = input.authorKind ?? "bot";
        const authorId = optionalTrimmed(input.authorId);
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        if (clientRequestId === null) {
          return yield* invalidRequest("clientRequestId must not be empty.");
        }
        yield* requireOwnedItemRow(sql, binding.botId, input.itemId);
        const existingRows = yield* sql<ItemCommentRow>`
          SELECT *
          FROM item_comments
          WHERE item_id = ${input.itemId} AND client_request_id = ${clientRequestId}
          LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined) {
          if (
            existing.author_kind === authorKind &&
            existing.author_id === authorId &&
            existing.body === input.body
          ) {
            return {
              botId: binding.botId,
              epoch: binding.epoch,
              comment: toItemCommentView(existing),
              replayed: true,
            };
          }
          return yield* invalidRequest(
            `clientRequestId "${clientRequestId}" was already used for a different bot_item_comment. Retry with identical body or use a new clientRequestId.`,
          );
        }
        const commentId = newId("comment");
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO item_comments (
            comment_id,
            item_id,
            client_request_id,
            author_kind,
            author_id,
            body,
            created_at
          ) VALUES (
            ${commentId},
            ${input.itemId},
            ${clientRequestId},
            ${authorKind},
            ${authorId},
            ${input.body},
            ${nowIso}
          )
        `;
        yield* sql`
          UPDATE items
          SET last_activity_at = ${nowIso}, updated_at = ${nowIso}
          WHERE item_id = ${input.itemId} AND bot_id = ${binding.botId}
        `;
        const rows = yield* sql<ItemCommentRow>`
          SELECT * FROM item_comments WHERE comment_id = ${commentId} LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* invalidRequest(
            `Bot item comment "${commentId}" was not found after saving.`,
          );
        }
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          comment: toItemCommentView(row),
          replayed: false,
        };
      }),
    );
  });

  const upsertWait = Effect.fn("BotMcpService.upsertWait")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWaitUpsertInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const wait = yield* upsertWaitWithSql(sql, binding.botId, input);
        return { botId: binding.botId, epoch: binding.epoch, wait };
      }),
    );
  });

  const resolveWait = Effect.fn("BotMcpService.resolveWait")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWaitResolveInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const current = yield* requireOwnedWaitRow(sql, binding.botId, input.waitId);
        if (toWaitStatus(current.status) !== "active") {
          return {
            botId: binding.botId,
            epoch: binding.epoch,
            wait: toWaitView(current),
          };
        }
        const status = input.status ?? "resolved";
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const resolution = input.resolution === undefined ? current.resolution : input.resolution;
        const updatedRows = yield* sql<WaitRow>`
          UPDATE waits
          SET
            status = ${status},
            resolution = ${resolution},
            resolved_at = ${nowIso},
            updated_at = ${nowIso}
          WHERE wait_id = ${input.waitId} AND bot_id = ${binding.botId}
          RETURNING *
        `;
        const row = updatedRows[0];
        if (row === undefined) {
          return yield* invalidRequest(
            `Bot wait "${input.waitId}" was not found for the bound bot.`,
          );
        }
        return { botId: binding.botId, epoch: binding.epoch, wait: toWaitView(row) };
      }),
    );
  });

  const listAutomations = Effect.fn("BotMcpService.listAutomations")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotAutomationListInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const rows = yield* sql<AutomationRow>`
          SELECT *
          FROM automations
          WHERE bot_id = ${binding.botId}
          ORDER BY created_at ASC, automation_id ASC
        `;
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          automations: rows.map(toAutomationView),
        };
      }),
    );
  });

  const upsertAutomation = Effect.fn("BotMcpService.upsertAutomation")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotAutomationUpsertInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const timeZone = input.timeZone.trim();
        if (timeZone.length === 0 || !isKnownTimeZone(timeZone)) {
          return yield* invalidRequest(unknownTimeZoneMessage(input.timeZone));
        }
        const name = input.name.trim();
        if (name.length === 0) return yield* invalidRequest("Automation name must not be empty.");
        const explicitAutomationId = optionalTrimmed(input.automationId);
        if (input.automationId !== undefined && explicitAutomationId === null) {
          return yield* invalidRequest("automationId must not be empty.");
        }
        const chatId = optionalTrimmed(input.chatId);
        if (chatId !== null) yield* requireOwnedChatRow(sql, binding.botId, chatId);
        const status = input.status ?? "active";
        const enabled = input.enabled ?? status === "active";
        const kind = optionalTrimmed(input.kind) ?? "schedule";
        const configJson = serializeJson(input.config ?? {});
        const automationId = explicitAutomationId ?? newId("automation");
        const existingRows = yield* sql<AutomationRow>`
          SELECT * FROM automations WHERE automation_id = ${automationId} LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined && existing.bot_id !== binding.botId) {
          return yield* invalidRequest(`Bot automation "${automationId}" belongs to another bot.`);
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        if (existing === undefined) {
          yield* sql`
            INSERT INTO automations (
              automation_id,
              bot_id,
              chat_id,
              kind,
              name,
              description,
              schedule,
              time_zone,
              enabled,
              status,
              event_source,
              event_name,
              config_json,
              next_run_at,
              last_run_at,
              created_at,
              updated_at
            ) VALUES (
              ${automationId},
              ${binding.botId},
              ${chatId},
              ${kind},
              ${name},
              ${optionalTrimmed(input.description)},
              ${optionalTrimmed(input.schedule)},
              ${timeZone},
              ${enabled ? 1 : 0},
              ${status},
              ${optionalTrimmed(input.eventSource)},
              ${optionalTrimmed(input.eventName)},
              ${configJson},
              ${optionalTrimmed(input.nextRunAt)},
              ${optionalTrimmed(input.lastRunAt)},
              ${nowIso},
              ${nowIso}
            )
          `;
        } else {
          yield* sql`
            UPDATE automations
            SET
              chat_id = ${chatId},
              kind = ${kind},
              name = ${name},
              description = ${optionalTrimmed(input.description)},
              schedule = ${optionalTrimmed(input.schedule)},
              time_zone = ${timeZone},
              enabled = ${enabled ? 1 : 0},
              status = ${status},
              event_source = ${optionalTrimmed(input.eventSource)},
              event_name = ${optionalTrimmed(input.eventName)},
              config_json = ${configJson},
              next_run_at = ${optionalTrimmed(input.nextRunAt)},
              last_run_at = ${optionalTrimmed(input.lastRunAt)},
              updated_at = ${nowIso}
            WHERE automation_id = ${automationId} AND bot_id = ${binding.botId}
          `;
        }
        const rows = yield* sql<AutomationRow>`
          SELECT * FROM automations WHERE automation_id = ${automationId} LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* invalidRequest(
            `Bot automation "${automationId}" was not found after saving.`,
          );
        }
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          automation: toAutomationView(row),
        };
      }),
    );
  });

  const askOwner = Effect.fn("BotMcpService.askOwner")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotAskOwnerInput,
  ) {
    return yield* withBot(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const title = input.title.trim();
        if (title.length === 0) return yield* invalidRequest("Ask title must not be empty.");
        const explicitItemId = optionalTrimmed(input.itemId);
        if (input.itemId !== undefined && explicitItemId === null) {
          return yield* invalidRequest("itemId must not be empty.");
        }
        const chatId = optionalTrimmed(input.chatId);
        if (chatId !== null) yield* requireOwnedChatRow(sql, binding.botId, chatId);
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        if (input.clientRequestId !== undefined && clientRequestId === null) {
          return yield* invalidRequest("clientRequestId must not be empty.");
        }
        const askKind: BotMcpAskKind | null = input.ask === null ? null : (input.ask ?? "decision");
        const metadata = input.metadata ?? {};
        const question = optionalTrimmed(input.question) ?? title;
        const nowIso = DateTime.formatIso(yield* DateTime.now);

        let itemRow: ItemRow;
        if (explicitItemId !== null) {
          const current = yield* requireOwnedItemRow(sql, binding.botId, explicitItemId);
          const currentVersion = Number(current.version);
          if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
            return yield* invalidRequest(
              `Version conflict for bot item "${explicitItemId}": expectedVersion ${input.expectedVersion} is stale; the latest version is ${currentVersion}. Read it again and retry.`,
            );
          }
          const description =
            input.description === undefined ? current.description : input.description;
          const doneMeans = input.doneMeans === undefined ? current.done_means : input.doneMeans;
          const snoozedUntil =
            input.snoozedUntil === undefined ? current.snoozed_until : input.snoozedUntil;
          const closeNote = isItemTerminal(toItemStatus(current.status))
            ? null
            : current.close_note;
          const updatedRows = yield* sql<ItemRow>`
            UPDATE items
            SET
              title = ${title},
              description = ${description},
              done_means = ${doneMeans},
              status = 'needs_you',
              version = ${currentVersion + 1},
              snoozed_until = ${snoozedUntil},
              close_note = ${closeNote},
              last_activity_at = ${nowIso},
              updated_at = ${nowIso},
              closed_at = NULL
            WHERE item_id = ${explicitItemId} AND bot_id = ${binding.botId}
            RETURNING *
          `;
          const updated = updatedRows[0];
          if (updated === undefined) {
            return yield* invalidRequest(
              `Bot item "${explicitItemId}" was not found for the bound bot.`,
            );
          }
          itemRow = updated;
        } else {
          const description = input.description ?? null;
          const doneMeans = input.doneMeans ?? null;
          const snoozedUntil = input.snoozedUntil ?? null;
          const requestJson = serializeJson({
            itemId: null,
            chatId,
            title,
            description,
            doneMeans,
            status: "needs_you",
            snoozedUntil,
          });
          if (clientRequestId !== null) {
            const existingRows = yield* sql<ItemRow>`
              SELECT *
              FROM items
              WHERE bot_id = ${binding.botId} AND client_request_id = ${clientRequestId}
              LIMIT 1
            `;
            const existing = existingRows[0];
            if (existing !== undefined) {
              if (existing.create_request_json === requestJson) {
                const waitRows = yield* sql<WaitRow>`
                  SELECT *
                  FROM waits
                  WHERE bot_id = ${binding.botId} AND item_id = ${existing.item_id} AND status = 'active'
                  ORDER BY created_at DESC, wait_id DESC
                  LIMIT 1
                `;
                const activeWait = waitRows[0];
                return {
                  botId: binding.botId,
                  epoch: binding.epoch,
                  item: toItemView(existing),
                  wait: activeWait === undefined ? null : toWaitView(activeWait),
                  replayed: true,
                };
              }
              return yield* invalidRequest(
                `clientRequestId "${clientRequestId}" was already used for a different bot_ask_owner. Retry with identical fields or use a new clientRequestId.`,
              );
            }
          }
          const numberRows = yield* sql<{ readonly number: number }>`
            SELECT COALESCE(MAX(number), 0) + 1 AS number
            FROM items
            WHERE bot_id = ${binding.botId}
          `;
          const number = Number(numberRows[0]?.number ?? 1);
          const itemId = newId("item");
          yield* sql`
            INSERT INTO items (
              item_id,
              bot_id,
              chat_id,
              number,
              client_request_id,
              create_request_json,
              title,
              description,
              done_means,
              status,
              version,
              snoozed_until,
              close_note,
              last_activity_at,
              created_at,
              updated_at,
              closed_at
            ) VALUES (
              ${itemId},
              ${binding.botId},
              ${chatId},
              ${number},
              ${clientRequestId},
              ${clientRequestId === null ? null : requestJson},
              ${title},
              ${description},
              ${doneMeans},
              'needs_you',
              1,
              ${snoozedUntil},
              NULL,
              ${nowIso},
              ${nowIso},
              ${nowIso},
              NULL
            )
          `;
          const createdRows = yield* sql<ItemRow>`
            SELECT * FROM items WHERE item_id = ${itemId} LIMIT 1
          `;
          const created = createdRows[0];
          if (created === undefined) {
            return yield* invalidRequest(`Bot item "${itemId}" was not found after creating.`);
          }
          itemRow = created;
        }

        let wait: BotMcpWaitView | null = null;
        if (askKind !== null) {
          wait = yield* upsertWaitWithSql(sql, binding.botId, {
            chatId,
            itemId: itemRow.item_id,
            kind: askKind,
            reason: question,
            status: "active",
            metadata: { ...metadata, ask: askKind },
          });
          const refreshedRows = yield* sql<ItemRow>`
            SELECT * FROM items WHERE item_id = ${itemRow.item_id} AND bot_id = ${binding.botId} LIMIT 1
          `;
          const refreshed = refreshedRows[0];
          if (refreshed !== undefined) itemRow = refreshed;
        }
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          item: toItemView(itemRow),
          wait,
          replayed: false,
        };
      }),
    );
  });

  return BotMcpService.of({
    resolveCallerBinding,
    readMemory,
    writeMemory,
    undoMemory,
    listChats,
    openChat,
    resetChat,
    createItem,
    listItems,
    updateItem,
    addItemComment,
    upsertWait,
    resolveWait,
    listAutomations,
    upsertAutomation,
    askOwner,
  });
});

export const layerFromDatabase = (
  database: BotDatabase.BotDatabase["Service"],
  snapshot?: BotHomeSnapshot.BotHomeSnapshot["Service"] | undefined,
): Layer.Layer<BotMcpService> => Layer.effect(BotMcpService, makeBotMcpService(database, snapshot));

export const layer = Layer.effect(
  BotMcpService,
  Effect.gen(function* () {
    const database = yield* BotDatabase.BotDatabase;
    const snapshot = Option.getOrUndefined(
      yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot),
    );
    return yield* makeBotMcpService(database, snapshot);
  }),
);
