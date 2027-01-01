// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local bot entity ids; sha256 mirrors PeerForwarding's scoped request key; realpathSync validates worktree paths and streaming attachment stores use node:fs/promises.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  CommandId,
  EnvironmentId,
  GitRefName,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  BotAskOwnerInput,
  BotAutomationListInput,
  BotAutomationPauseInput,
  BotAutomationUpsertInput,
  BotChatListInput,
  BotChatOpenInput,
  BotChatResetInput,
  BotItemCommentInput,
  BotItemCreateInput,
  BotItemListInput,
  BotItemReassignInput,
  BotItemReassignResult,
  BotItemUpdateInput,
  BotMemoryForgetInput,
  BotMemoryForgetResult,
  BotMemoryReadInput,
  BotMemoryReadResult,
  BotMemorySearchInput,
  BotMemorySearchResult,
  BotMemoryUndoInput,
  BotMemoryWriteResult,
  BotOfferCreateInput,
  type BotOfferCreateResult,
  BotRoomListInput,
  BotRoomPostInput,
  BotRoomReadInput,
  BotWaitResolveInput,
  BotWaitUpsertInput,
  BotWebhookManageInput,
  BotWebhookManageResult,
  BotWorkerDispatchInput,
  BotWorkerListInput,
  BotWorkerReportInput,
  type BotAskOwnerResult,
  type BotAutomationListResult,
  type BotAutomationPauseResult,
  type BotAutomationUpsertResult,
  type BotChatListResult,
  type BotChatOpenResult,
  type BotChatResetResult,
  type BotItemCommentResult,
  type BotItemCreateResult,
  type BotItemListResult,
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
  type BotMemoryForgetFile,
  type BotMemoryUndoResult,
  type BotMemoryWriteInput,
  type BotRoomListResult,
  type BotRoomMemberView,
  type BotRoomMessageView,
  type BotRoomPostResult,
  type BotRoomReadResult,
  type BotRoomTopicView,
  type BotRoomView,
  type BotSessionBinding,
  type BotWaitResolveResult,
  type BotWaitUpsertResult,
  type BotWorkerDispatchResult,
  type BotWorkerListResult,
  type BotWorkerReportResult,
} from "@t3tools/contracts/botMcp";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  getProviderAttachmentLimitError,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import {
  attachmentFileExtension,
  createDeterministicAttachmentId,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPath,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import { inferImageExtension } from "../../imageMime.ts";
import { LOOK_AROUND_REFUSAL } from "../automations/botLookAroundPrompt.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as BotWebhookService from "../webhooks/BotWebhookService.ts";
import { BotMaintenanceGate } from "../core/BotMaintenanceGate.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as OrchestrationMcp from "../../mcp/OrchestratorMcpService.ts";
import { resolveInteractionMode, resolveRuntimeMode } from "../../mcp/delegatedTaskModes.ts";
import { readCaller } from "../../mcp/threadAccess.ts";
import { OrchestratorToolkit } from "../../mcp/toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "../../mcp/toolkits/project/tools.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { DispatchModeLimit } from "../../orchestration-v2/DispatchModeLimit.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as PullRequestWatchService from "../../pullRequest/PullRequestWatchService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as BotOffers from "../offers/BotOffers.ts";
import * as BotOfferStore from "../offers/BotOfferStore.ts";
import * as BotHandoffService from "../handoff/BotHandoffService.ts";
import * as BotGroupService from "../groups/BotGroupService.ts";
import * as BotPrWatchBridge from "../github/BotPrWatchBridge.ts";
import * as BotMemoryGuard from "../memory/memoryGuard.ts";
import * as BotMemorySearch from "../memory/memorySearch.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotMemoryWriteGuard from "../memory/memoryWriteGuard.ts";
import * as BotDatabase from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotUpstreamHooks from "../runtime/BotUpstreamHooks.ts";
import * as BotRepository from "../store/BotRepository.ts";
import {
  allocateNextItemNumberWithSql,
  getItemAssignmentVersionWithSql,
  listItemLegacyAliasesWithSql,
  reassignItemWithSql,
  resolveItemHandoffStatusWithSql,
} from "../items/BotItemReassignment.ts";
import { assertLocalHomeWriter } from "../store/BotHomeWriterGuard.ts";
import * as BotHomeAuthorityClient from "../sync/BotHomeAuthorityClient.ts";
import * as BotCoordinatorSwitch from "../sync/BotCoordinatorSwitch.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotHomeWriteIntentDelivery from "../sync/BotHomeWriteIntentDelivery.ts";
import * as BotHomeWriteIntent from "../store/BotHomeWriteIntent.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";

/**
 * How long a pull request watch lives when the bot states no deadline. The preamble promises the
 * model a two-hour default, so an un-timed PR watch must still end instead of waiting forever.
 */
const PR_WATCH_DEFAULT_HORIZON_HOURS = 2;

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
    table: "bot_session_bindings",
    column: "binding_id",
    definition: "TEXT NOT NULL DEFAULT ''",
  },
  {
    table: "bot_session_bindings",
    column: "bot_epoch",
    definition: "INTEGER NOT NULL DEFAULT 1",
  },
  {
    table: "bot_session_bindings",
    column: "role_kind",
    definition: "TEXT NOT NULL DEFAULT 'conversation'",
  },
  {
    table: "bot_session_bindings",
    column: "session_mode",
    definition: "TEXT NOT NULL DEFAULT 'standard'",
  },
  {
    table: "bot_session_bindings",
    column: "control_version",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  {
    table: "bot_session_bindings",
    column: "status",
    definition: "TEXT NOT NULL DEFAULT 'needs_rebuild'",
  },
  {
    table: "bot_session_bindings",
    column: "revoked_at",
    definition: "TEXT",
  },
  {
    table: "bot_session_bindings",
    column: "updated_at",
    definition: "TEXT",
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
    CREATE INDEX IF NOT EXISTS bot_session_bindings_identity_idx
    ON bot_session_bindings (environment_id, thread_id)
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bot_memory_revisions_client_request_idx
    ON bot_memory_revisions (bot_id, client_request_id)
    WHERE client_request_id IS NOT NULL
  `;
});

export const BotSuggestInputSchema = Schema.Struct({
  title: Schema.String,
  why: Schema.String,
  ask: Schema.String,
  link: Schema.optional(Schema.String),
});
export type BotSuggestInput = typeof BotSuggestInputSchema.Type;

export const BotSuggestResultSchema = Schema.Struct({
  botId: Schema.String,
  suggestionId: Schema.NullOr(Schema.String),
  status: Schema.Literals(["open", "refused"]),
  refusal: Schema.NullOr(Schema.String),
});
export type BotSuggestResult = typeof BotSuggestResultSchema.Type;

interface BindingRow {
  readonly bot_id: string;
  readonly binding_id: string;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly provider_instance_id: string;
  readonly provider_session_id: string;
  readonly epoch: number;
  readonly role_kind: string;
  readonly control_version: number;
  readonly session_mode?: string | null | undefined;
  readonly status: string;
}

const bindingFailure = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const invalidRequest = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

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

const isPlaceholderProviderSessionId = (value: string): boolean => {
  const trimmed = value.trim();
  return (
    trimmed.length === 0 ||
    trimmed === "pending" ||
    trimmed.startsWith("pending:") ||
    trimmed.endsWith(":pending")
  );
};

export class BotSessionBindingValidationError extends Schema.TaggedError<BotSessionBindingValidationError>()(
  "BotSessionBindingValidationError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface UpsertBotSessionBindingInput {
  readonly botId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly providerInstanceId?: string | undefined;
  readonly providerSessionId?: string | undefined;
  readonly epoch?: number | undefined;
}

/** How a bound session is held: look-around and tidy-up sessions may only read plus `bot_suggest`. */
export const BOT_SESSION_MODES = ["look_around", "reply_only"] as const;
export type BotSessionMode = (typeof BOT_SESSION_MODES)[number];

export interface IssueBotSessionBindingInput {
  readonly botId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly providerInstanceId: string;
  readonly providerSessionId: string;
  readonly bindingId: string;
  readonly botEpoch: number;
  readonly roleKind: "conversation" | "work";
  readonly controlVersion?: number | null | undefined;
  /** Marks a session the server dispatches for a read-only run. */
  readonly sessionMode?: BotSessionMode | null | undefined;
}

export interface RevokeBotSessionBindingsForThreadInput {
  readonly environmentId: string;
  readonly threadId: string;
  readonly revokedAt: string;
}

export interface RevokeBotSessionBindingsForBotInput {
  readonly botId: string;
  readonly revokedAt: string;
}

const readBotActiveEpochWithSql = Effect.fn("BotMcpService.readBotActiveEpochWithSql")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  if (yield* tableExistsWithSql(sql, "bot_coordinator_state")) {
    const coordinatorRows = yield* sql<{ readonly active_epoch: number }>`
      SELECT active_epoch
      FROM bot_coordinator_state
      WHERE bot_id = ${botId}
      LIMIT 1
    `;
    if (coordinatorRows[0] !== undefined) return Number(coordinatorRows[0].active_epoch);
  }
  const rows = yield* sql<{ readonly active_epoch: number }>`
    SELECT active_epoch
    FROM bots
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  return Number(rows[0]?.active_epoch ?? 1);
});

export const issueBotSessionBindingWithSql = Effect.fn(
  "BotMcpService.issueBotSessionBindingWithSql",
)(function* (sql: SqlClient.SqlClient, input: IssueBotSessionBindingInput) {
  const botId = input.botId.trim();
  const environmentId = input.environmentId.trim();
  const threadId = input.threadId.trim();
  const providerInstanceId = input.providerInstanceId.trim();
  const providerSessionId = input.providerSessionId.trim();
  const bindingId = input.bindingId.trim();
  const controlVersion = input.controlVersion ?? 0;
  if (botId.length === 0 || environmentId.length === 0 || threadId.length === 0) {
    return yield* new BotSessionBindingValidationError({
      reason: "botId, environmentId and threadId must not be empty.",
    });
  }
  if (providerInstanceId.length === 0) {
    return yield* new BotSessionBindingValidationError({
      reason: "providerInstanceId must not be empty.",
    });
  }
  if (isPlaceholderProviderSessionId(providerSessionId)) {
    return yield* new BotSessionBindingValidationError({
      reason: "providerSessionId must be a real provider session, not a pending placeholder.",
    });
  }
  if (bindingId.length === 0 || bindingId === "pending") {
    return yield* new BotSessionBindingValidationError({
      reason: "bindingId must be an explicit non-pending identifier.",
    });
  }
  if (!Number.isInteger(input.botEpoch) || input.botEpoch < 1) {
    return yield* new BotSessionBindingValidationError({
      reason: "botEpoch must be a positive integer.",
    });
  }
  if (!Number.isInteger(controlVersion) || controlVersion < 0) {
    return yield* new BotSessionBindingValidationError({
      reason: "controlVersion must be a non-negative integer.",
    });
  }
  const sessionMode = input.sessionMode ?? "";
  if (sessionMode !== "" && !(BOT_SESSION_MODES as readonly string[]).includes(sessionMode)) {
    return yield* new BotSessionBindingValidationError({
      reason: `sessionMode must be one of ${BOT_SESSION_MODES.join(", ")}.`,
    });
  }
  if (!(yield* tableHasColumnWithSql(sql, "bot_session_bindings", "status"))) {
    return yield* new BotSessionBindingValidationError({
      reason: "The bot MCP binding schema is not initialized.",
    });
  }
  const hasSessionMode = yield* tableHasColumnWithSql(sql, "bot_session_bindings", "session_mode");
  const existingRows = yield* sql<{
    readonly bot_id: string;
    readonly session_id: string;
    readonly environment_id: string;
    readonly thread_id: string;
    readonly provider_instance_id: string;
    readonly provider_session_id: string;
    readonly binding_id: string;
    readonly status: string;
    readonly bot_epoch: number;
    readonly role_kind: string;
    readonly control_version: number;
  }>`
    SELECT
      bot_id,
      session_id,
      environment_id,
      thread_id,
      provider_instance_id,
      provider_session_id,
      binding_id,
      status,
      bot_epoch,
      role_kind,
      control_version
    FROM bot_session_bindings
    WHERE bot_id = ${botId}
      AND session_id = ${providerSessionId}
    LIMIT 1
  `;
  const existing = existingRows[0];
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  if (existing !== undefined) {
    const sameActiveBinding =
      existing.status === "active" &&
      existing.environment_id === environmentId &&
      existing.thread_id === threadId &&
      existing.provider_instance_id === providerInstanceId &&
      existing.provider_session_id === providerSessionId &&
      existing.binding_id === bindingId &&
      Number(existing.bot_epoch) === input.botEpoch &&
      existing.role_kind === input.roleKind &&
      Number(existing.control_version) === controlVersion;
    if (sameActiveBinding) {
      if (hasSessionMode) {
        yield* sql`
          UPDATE bot_session_bindings
          SET updated_at = ${nowIso}, revoked_at = NULL, session_mode = ${sessionMode}
          WHERE bot_id = ${botId} AND session_id = ${providerSessionId}
        `;
      } else {
        yield* sql`
          UPDATE bot_session_bindings
          SET updated_at = ${nowIso}, revoked_at = NULL
          WHERE bot_id = ${botId} AND session_id = ${providerSessionId}
        `;
      }
      return;
    }
    return yield* new BotSessionBindingValidationError({
      reason:
        existing.status === "revoked"
          ? `Provider session ${providerSessionId} belonged to a revoked binding and cannot be reused; rebuild the provider session.`
          : `Provider session ${providerSessionId} already belongs to another bot binding.`,
    });
  }
  yield* sql`
    UPDATE bot_session_bindings
    SET status = 'revoked', revoked_at = ${nowIso}, updated_at = ${nowIso}
    WHERE bot_id = ${botId}
      AND environment_id = ${environmentId}
      AND thread_id = ${threadId}
      AND status = 'active'
  `;
  if (hasSessionMode) {
    yield* sql`
      INSERT INTO bot_session_bindings (
        bot_id,
        session_id,
        created_at,
        environment_id,
        thread_id,
        provider_instance_id,
        provider_session_id,
        epoch,
        binding_id,
        bot_epoch,
        role_kind,
        control_version,
        session_mode,
        status,
        revoked_at,
        updated_at
      ) VALUES (
        ${botId},
        ${providerSessionId},
        ${nowIso},
        ${environmentId},
        ${threadId},
        ${providerInstanceId},
        ${providerSessionId},
        ${input.botEpoch},
        ${bindingId},
        ${input.botEpoch},
        ${input.roleKind},
        ${controlVersion},
        ${sessionMode},
        'active',
        NULL,
        ${nowIso}
      )
    `;
  } else {
    yield* sql`
      INSERT INTO bot_session_bindings (
        bot_id,
        session_id,
        created_at,
        environment_id,
        thread_id,
        provider_instance_id,
        provider_session_id,
        epoch,
        binding_id,
        bot_epoch,
        role_kind,
        control_version,
        status,
        revoked_at,
        updated_at
      ) VALUES (
        ${botId},
        ${providerSessionId},
        ${nowIso},
        ${environmentId},
        ${threadId},
        ${providerInstanceId},
        ${providerSessionId},
        ${input.botEpoch},
        ${bindingId},
        ${input.botEpoch},
        ${input.roleKind},
        ${controlVersion},
        'active',
        NULL,
        ${nowIso}
      )
    `;
  }
});

const revokeBindingsWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  revokedAt: string,
  filter:
    | { readonly botId: string }
    | { readonly environmentId: string; readonly threadId: string },
) {
  if (!(yield* tableExistsWithSql(sql, "bot_session_bindings"))) return;
  if (!(yield* tableHasColumnWithSql(sql, "bot_session_bindings", "status"))) return;
  const hasRevokedAt = yield* tableHasColumnWithSql(sql, "bot_session_bindings", "revoked_at");
  const hasUpdatedAt = yield* tableHasColumnWithSql(sql, "bot_session_bindings", "updated_at");
  if ("botId" in filter) {
    if (hasRevokedAt && hasUpdatedAt) {
      yield* sql`
        UPDATE bot_session_bindings
        SET status = 'revoked', revoked_at = ${revokedAt}, updated_at = ${revokedAt}
        WHERE bot_id = ${filter.botId} AND status = 'active'
      `;
    } else {
      yield* sql`
        UPDATE bot_session_bindings
        SET status = 'revoked'
        WHERE bot_id = ${filter.botId} AND status = 'active'
      `;
    }
    return;
  }
  if (hasRevokedAt && hasUpdatedAt) {
    yield* sql`
      UPDATE bot_session_bindings
      SET status = 'revoked', revoked_at = ${revokedAt}, updated_at = ${revokedAt}
      WHERE environment_id = ${filter.environmentId}
        AND thread_id = ${filter.threadId}
        AND status = 'active'
    `;
  } else {
    yield* sql`
      UPDATE bot_session_bindings
      SET status = 'revoked'
      WHERE environment_id = ${filter.environmentId}
        AND thread_id = ${filter.threadId}
        AND status = 'active'
    `;
  }
});

export const revokeBotSessionBindingsForThreadWithSql = Effect.fn(
  "BotMcpService.revokeBotSessionBindingsForThreadWithSql",
)(function* (sql: SqlClient.SqlClient, input: RevokeBotSessionBindingsForThreadInput) {
  yield* revokeBindingsWithSql(sql, input.revokedAt, {
    environmentId: input.environmentId,
    threadId: input.threadId,
  });
});

export const revokeBotSessionBindingsForBotWithSql = Effect.fn(
  "BotMcpService.revokeBotSessionBindingsForBotWithSql",
)(function* (sql: SqlClient.SqlClient, input: RevokeBotSessionBindingsForBotInput) {
  yield* revokeBindingsWithSql(sql, input.revokedAt, { botId: input.botId });
});

/**
 * Legacy handoff placeholder writer. Pending rows never carry a trusted runtime identity:
 * they are recorded as `needs_rebuild` and only an explicit issue with real provider identity
 * can create an active credential. Active bindings are kept as-is.
 */
export const upsertBotSessionBindingWithSql = Effect.fn(
  "BotMcpService.upsertBotSessionBindingWithSql",
)(function* (sql: SqlClient.SqlClient, input: UpsertBotSessionBindingInput) {
  const providerInstanceId = input.providerInstanceId ?? "";
  const rawProviderSessionId = input.providerSessionId ?? "";
  const providerSessionId = isPlaceholderProviderSessionId(rawProviderSessionId)
    ? ""
    : rawProviderSessionId;
  const existingRows = yield* sql<{
    readonly session_id: string;
    readonly provider_instance_id: string;
    readonly provider_session_id: string;
    readonly status: string;
  }>`
    SELECT
      s.session_id,
      s.provider_instance_id,
      s.provider_session_id,
      s.status
    FROM bot_session_bindings s
    JOIN bots b ON b.bot_id = s.bot_id
    WHERE s.bot_id = ${input.botId}
      AND s.environment_id = ${input.environmentId}
      AND s.thread_id = ${input.threadId}
    ORDER BY s.created_at ASC
    LIMIT 1
  `;
  const existing = existingRows[0];
  if (existing !== undefined) {
    if (existing.status === "active" || existing.status === "revoked") return;
    if (existing.provider_instance_id !== "" || existing.provider_session_id !== "") return;
    const sessionId = providerSessionId !== "" ? providerSessionId : existing.session_id;
    const epoch = input.epoch ?? (yield* readBotActiveEpochWithSql(sql, input.botId));
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE bot_session_bindings
      SET
        provider_instance_id = ${providerInstanceId},
        provider_session_id = ${providerSessionId},
        session_id = ${sessionId},
        epoch = ${epoch},
        bot_epoch = ${epoch},
        status = 'needs_rebuild',
        updated_at = ${nowIso}
      WHERE bot_id = ${input.botId}
        AND environment_id = ${input.environmentId}
        AND thread_id = ${input.threadId}
        AND session_id = ${existing.session_id}
        AND status NOT IN ('active', 'revoked')
    `;
    return;
  }
  const epoch = input.epoch ?? (yield* readBotActiveEpochWithSql(sql, input.botId));
  const sessionId =
    providerSessionId !== ""
      ? providerSessionId
      : `${input.environmentId}:${input.threadId}:pending`;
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
      epoch,
      binding_id,
      bot_epoch,
      role_kind,
      control_version,
      status,
      revoked_at,
      updated_at
    ) VALUES (
      ${input.botId},
      ${sessionId},
      ${nowIso},
      ${input.environmentId},
      ${input.threadId},
      ${providerInstanceId},
      ${providerSessionId},
      ${epoch},
      '',
      ${epoch},
      'work',
      0,
      'needs_rebuild',
      NULL,
      ${nowIso}
    )
  `;
});

export interface RebindBotSessionBindingInput {
  readonly botId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bindingId: string;
  readonly controlVersion: number;
}

/**
 * Updates an active work session binding to match the thread's rotated control binding on
 * same-bot worker re-dispatch. Never revives `revoked` or placeholder rows.
 */
export const rebindBotSessionBindingWithSql = Effect.fn(
  "BotMcpService.rebindBotSessionBindingWithSql",
)(function* (sql: SqlClient.SqlClient, input: RebindBotSessionBindingInput) {
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    UPDATE bot_session_bindings
    SET
      binding_id = ${input.bindingId},
      control_version = ${input.controlVersion},
      updated_at = ${nowIso}
    WHERE bot_id = ${input.botId}
      AND environment_id = ${input.environmentId}
      AND thread_id = ${input.threadId}
      AND role_kind = 'work'
      AND status = 'active'
  `;
});

interface ThreadControlCheckRow {
  readonly state: string;
  readonly bot_id: string | null;
  readonly binding_id: string | null;
  readonly control_version: number;
}

interface CoordinatorStateCheckRow {
  readonly active_machine_id: string;
  readonly active_epoch: number;
  readonly status: string;
}

interface BotAuthorityRow {
  readonly activeEpoch: number;
  readonly coordinator: CoordinatorStateCheckRow | undefined;
  readonly botStatus: string | undefined;
}

const readBotAuthorityWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const hasBotStatus = yield* tableHasColumnWithSql(sql, "bots", "status");
  let botActiveEpoch: number;
  let botStatus: string | undefined;
  if (hasBotStatus) {
    const rows = yield* sql<{ readonly active_epoch: number; readonly status: string }>`
      SELECT active_epoch, status
      FROM bots
      WHERE bot_id = ${botId}
      LIMIT 1
    `;
    const bot = rows[0];
    if (bot === undefined) {
      return yield* bindingFailure("The bot bound to this session no longer exists.");
    }
    botActiveEpoch = Number(bot.active_epoch ?? 1);
    botStatus = bot.status;
  } else {
    const rows = yield* sql<{ readonly active_epoch: number }>`
      SELECT active_epoch
      FROM bots
      WHERE bot_id = ${botId}
      LIMIT 1
    `;
    const bot = rows[0];
    if (bot === undefined) {
      return yield* bindingFailure("The bot bound to this session no longer exists.");
    }
    botActiveEpoch = Number(bot.active_epoch ?? 1);
  }
  let coordinator: CoordinatorStateCheckRow | undefined;
  if (yield* tableExistsWithSql(sql, "bot_coordinator_state")) {
    const rows = yield* sql<CoordinatorStateCheckRow>`
      SELECT active_machine_id, active_epoch, status
      FROM bot_coordinator_state
      WHERE bot_id = ${botId}
      LIMIT 1
    `;
    coordinator = rows[0];
  }
  return {
    activeEpoch: coordinator === undefined ? botActiveEpoch : Number(coordinator.active_epoch),
    coordinator,
    botStatus,
  } satisfies BotAuthorityRow;
});

type BotMcpBindingAccess = "coordinator" | "worker";

const resolveBindingWithSql = Effect.fn("BotMcpService.resolveBindingWithSql")(function* (
  sql: SqlClient.SqlClient,
  scope: McpInvocationContext.McpInvocationScope,
  mode: "read" | "write",
  access: BotMcpBindingAccess = "coordinator",
) {
  const thread = scope.thread;
  if (thread === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_credential_required",
      message:
        "Bot tools act as a bound Chaos thread session, so they need an agent running inside a bound thread.",
    });
  }
  if (
    isPlaceholderProviderSessionId(thread.providerSessionId) ||
    thread.providerInstanceId.trim().length === 0
  ) {
    return yield* bindingFailure(
      "This session has no real provider identity, so it cannot act as a bot.",
    );
  }
  const rows = yield* sql<BindingRow>`
    SELECT
      s.bot_id,
      s.binding_id,
      s.environment_id,
      s.thread_id,
      s.provider_instance_id,
      s.provider_session_id,
      s.bot_epoch AS epoch,
      s.role_kind,
      s.control_version,
      s.session_mode,
      s.status
    FROM bot_session_bindings s
    JOIN bots b ON b.bot_id = s.bot_id
    WHERE s.environment_id = ${scope.environmentId}
      AND s.thread_id = ${thread.threadId}
      AND s.provider_instance_id = ${thread.providerInstanceId}
      AND s.provider_session_id = ${thread.providerSessionId}
      AND s.status = 'active'
    LIMIT 2
  `;
  if (rows.length === 0) {
    return yield* bindingFailure(
      "No active bot session binding matches this thread and provider session. Bot tools require an explicitly issued runtime binding.",
    );
  }
  if (rows.length > 1) {
    return yield* bindingFailure(
      "Multiple bot bindings match this thread and provider session; refuse to guess which bot owns this session.",
    );
  }
  const row = rows[0]!;
  if (
    isPlaceholderProviderSessionId(row.provider_session_id) ||
    row.binding_id.trim().length === 0 ||
    row.binding_id.trim() === "pending"
  ) {
    return yield* bindingFailure(
      "This bot session binding has no usable binding identity; rebuild the session binding before using bot tools.",
    );
  }
  if (row.role_kind !== "conversation" && row.role_kind !== "work") {
    return yield* bindingFailure("This bot session binding has an unknown thread role.");
  }
  const isConversation = row.role_kind === "conversation";
  const isWork = row.role_kind === "work";
  if (isWork && access === "coordinator") {
    return yield* bindingFailure(
      "Work session bindings may only call worker bot tools, never coordinator-only bot tools.",
    );
  }
  const bindingEpoch = Number(row.epoch);
  const authority = yield* readBotAuthorityWithSql(sql, row.bot_id);
  if (mode === "write" && authority.botStatus !== undefined && authority.botStatus !== "active") {
    return yield* bindingFailure(
      `Bot ${row.bot_id} is ${authority.botStatus}; refusing bot writes for a non-active bot.`,
    );
  }
  const coordinator = authority.coordinator;
  if (coordinator !== undefined) {
    const requireCoordinator = isConversation || access === "coordinator";
    if (requireCoordinator) {
      if (coordinator.status !== "active") {
        return yield* bindingFailure(
          `Bot coordinator is ${coordinator.status}; refusing bot session operations until it is active.`,
        );
      }
      if (coordinator.active_machine_id !== row.environment_id) {
        return yield* bindingFailure(
          "This machine is no longer the active coordinator for this bot.",
        );
      }
      if (Number(coordinator.active_epoch) !== bindingEpoch) {
        return yield* bindingFailure(
          `This bot session binding is from epoch ${bindingEpoch}, but bot ${row.bot_id} is now at epoch ${Number(coordinator.active_epoch)}. Rebind a fresh session before using bot tools.`,
        );
      }
    } else if (isWork && authority.botStatus !== undefined && authority.botStatus !== "active") {
      return yield* bindingFailure(
        `Bot ${row.bot_id} is ${authority.botStatus}; refusing bot session operations for a non-active bot.`,
      );
    }
  } else if (bindingEpoch !== authority.activeEpoch) {
    return yield* bindingFailure(
      `This bot session binding is from epoch ${bindingEpoch}, but bot ${row.bot_id} is now at epoch ${authority.activeEpoch}. Rebind a fresh session before using bot tools.`,
    );
  }
  if (isConversation) {
    const chatBindingMatch = /^chat:(.+):g([1-9]\d*)$/.exec(row.binding_id);
    const chatId = chatBindingMatch?.[1];
    const generation = chatBindingMatch === null ? undefined : Number(chatBindingMatch[2]);
    if (
      chatId === undefined ||
      generation === undefined ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      chatBindingMatch?.[2] !== String(generation)
    ) {
      return yield* bindingFailure(
        "This conversation binding has a malformed binding id; expected chat:<chatId>:g<generation>.",
      );
    }
    if (yield* tableExistsWithSql(sql, "chat_bindings")) {
      const chatBindings = yield* sql<{ readonly chat_id: string }>`
        SELECT chat_id
        FROM chat_bindings
        WHERE bot_id = ${row.bot_id}
          AND chat_id = ${chatId}
          AND generation = ${generation}
          AND environment_id = ${row.environment_id}
          AND thread_id = ${row.thread_id}
          AND is_current = 1
          AND status = 'ready'
        LIMIT 1
      `;
      if (chatBindings.length === 0) {
        return yield* bindingFailure(
          "This conversation binding has no current ready chat binding on this machine.",
        );
      }
    }
  }
  const controlTableExists = yield* tableExistsWithSql(sql, "bot_thread_control");
  if (isWork && !controlTableExists) {
    return yield* bindingFailure(
      "Work bindings require a bot-managed thread control record, but the control table is missing.",
    );
  }
  if (controlTableExists) {
    const controlRows = yield* sql<ThreadControlCheckRow>`
      SELECT state, bot_id, binding_id, control_version
      FROM bot_thread_control
      WHERE environment_id = ${scope.environmentId}
        AND thread_id = ${thread.threadId}
      LIMIT 1
    `;
    const control = controlRows[0];
    if (control === undefined) {
      if (isWork) {
        return yield* bindingFailure(
          "This thread has no bot-managed control record for the work session binding.",
        );
      }
    } else {
      if (control.state !== "bot_managed" || control.bot_id !== row.bot_id) {
        return yield* bindingFailure(
          `This thread control is ${control.state}${control.bot_id === null ? "" : ` by another bot`}, so this bot session can no longer act on it.`,
        );
      }
      if (control.binding_id !== row.binding_id) {
        return yield* bindingFailure(
          "This bot session binding no longer matches the thread's current binding.",
        );
      }
      if (Number(control.control_version) !== Number(row.control_version)) {
        return yield* bindingFailure(
          `This bot session binding is at control version ${row.control_version}, but the thread is at ${control.control_version}.`,
        );
      }
    }
  }
  return {
    botId: row.bot_id,
    environmentId: scope.environmentId,
    threadId: thread.threadId,
    providerInstanceId: thread.providerInstanceId,
    providerSessionId: thread.providerSessionId,
    epoch: authority.activeEpoch,
    roleKind: row.role_kind === "work" ? ("work" as const) : ("conversation" as const),
    bindingId: row.binding_id,
    sessionMode: row.session_mode ?? "",
  };
});

type ResolvedBotBinding = BotSessionBinding & {
  readonly roleKind: "conversation" | "work";
  readonly bindingId: string;
  readonly sessionMode?: string | undefined;
};

/** A session the server dispatched for a read-only run may not change anything but its suggestions. */
const assertSessionModeAllows = (
  mode: "read" | "write",
  sessionMode: string | undefined,
): Effect.Effect<void, OrchestratorMcpFailure> =>
  mode === "write" && (sessionMode === "look_around" || sessionMode === "reply_only")
    ? Effect.fail(
        new OrchestratorMcpFailure({ code: "capability_denied", message: LOOK_AROUND_REFUSAL }),
      )
    : Effect.void;

const HOME_MCP_OPERATION_MODES: Readonly<
  Record<BotHomeSnapshot.BotHomeMcpOperation, "read" | "write">
> = {
  "memory.read": "read",
  "memory.search": "read",
  "memory.undo": "write",
  "memory.forget": "write",
  "chat.list": "read",
  "chat.open": "write",
  "chat.reset": "write",
  "item.list": "read",
  "item.create": "write",
  "item.update": "write",
  "item.reassign": "write",
  "item.comment": "write",
  "wait.upsert": "write",
  "wait.resolve": "write",
  "automation.list": "read",
  "automation.upsert": "write",
  "automation.pause": "write",
  "webhook.manage": "write",
  "owner.ask": "write",
  "worker.dispatch": "write",
  "worker.list": "read",
  "worker.report": "write",
  "room.list": "read",
  "room.read": "read",
  "room.post": "write",
  // A suggestion is the one write a read-only look session may make, so it resolves as a read.
  suggest: "read",
};

const HOME_MCP_WORK_ALLOWED_OPERATIONS: ReadonlySet<BotHomeSnapshot.BotHomeMcpOperation> = new Set([
  "memory.read",
  "chat.list",
  "item.list",
  "automation.list",
  "worker.list",
  "worker.report",
]);

export const assertBotMcpOperationRoleAllows = (
  roleKind: "conversation" | "work",
  operation: BotHomeSnapshot.BotHomeMcpOperation,
): Effect.Effect<void, OrchestratorMcpFailure> =>
  roleKind === "work" && !HOME_MCP_WORK_ALLOWED_OPERATIONS.has(operation)
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Work session bindings may only call worker read tools and worker.report, never coordinator-only tool ${operation}.`,
        }),
      )
    : Effect.void;

type OrchestratorMcpFailureCode = OrchestratorMcpFailure["code"];

const ORCHESTRATOR_MCP_FAILURE_CODES = new Set<OrchestratorMcpFailureCode>([
  "capability_denied",
  "parent_not_active",
  "provider_unavailable",
  "model_unavailable",
  "runtime_mode_escalation_denied",
  "interaction_mode_escalation_denied",
  "task_not_found",
  "task_not_cancellable",
  "thread_not_found",
  "run_not_found",
  "thread_not_sendable",
  "thread_not_interruptible",
  "invalid_request",
  "orchestration_error",
  "thread_credential_required",
  "target_required",
  "capability_unavailable",
]);

const peerErrorCodeToMcpCode = (code: string | undefined): OrchestratorMcpFailureCode => {
  if (code === undefined) return "orchestration_error";
  if (code.endsWith("_handler_not_configured")) return "capability_unavailable";
  if (
    code === "coordinator_not_active" ||
    code === "epoch_stale" ||
    code === "home_authority_mismatch" ||
    code === "home_authority_unknown" ||
    code === "bot_not_active" ||
    code === "request_invalid" ||
    code === "not_home" ||
    code === "authority_rejected"
  ) {
    return "capability_denied";
  }
  return "orchestration_error";
};

const decodeTrustedPayload = <A>(
  operation: BotHomeSnapshot.BotHomeMcpOperation,
  payload: unknown,
  decode: (value: unknown) => Option.Option<A>,
): Effect.Effect<A, OrchestratorMcpFailure> =>
  Effect.fromOption(decode(payload), () =>
    invalidRequest(`The payload for ${operation} is malformed.`),
  );

const assertClaims = Effect.fn("BotMcpService.assertClaims")(function* (
  binding: BotSessionBinding & { readonly sessionMode?: string | undefined },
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
const isBotHomeWriteIntentError = Schema.is(BotHomeWriteIntent.BotHomeWriteIntentError);

/**
 * Bot Home paths come from a model, so they go through the same validation as the snapshot
 * store: a normalized relative path that can never escape the bot's home directory.
 */
const validateMemoryPath = (path: string): Effect.Effect<void, OrchestratorMcpFailure> =>
  BotHomeSnapshot.validateBotHomePath(path).pipe(
    Effect.mapError((error) => invalidRequest(error.message)),
  );

/**
 * Mirror a committed memory file into the read-only snapshot store. Only syncs while the file's
 * current mirror revision and content match, so a replayed old write never rolls the snapshot back.
 */
const syncSnapshotFile = Effect.fn("BotMcpService.syncSnapshotFile")(function* (
  database: BotDatabase.BotDatabase["Service"],
  injected: BotHomeSnapshot.BotHomeSnapshot["Service"] | undefined,
  botId: string,
  path: string,
  content: string,
  revision?: number,
) {
  // The MCP toolkit builds its own service from the database alone, so a runtime that
  // provided the snapshot store still reaches this call through the fiber's context.
  const snapshot =
    injected ?? Option.getOrUndefined(yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot));
  if (snapshot === undefined) return;
  const current = yield* database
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
      Effect.catchCause(() => Effect.succeed(null)),
    );
  if (
    current === null ||
    current.content !== content ||
    (revision !== undefined && Number(current.revision) !== revision)
  ) {
    return;
  }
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

/** Applies a mirrored Home file only when its revision strictly advances the local copy. */
const upsertMonotonicHomeFileMirror = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly botId: string;
    readonly path: string;
    readonly content: string;
    readonly updatedAt: string;
    readonly revision: number;
  },
) {
  const advanced = yield* sql<{ readonly revision: number }>`
    INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
    VALUES (
      ${input.botId}, ${input.path}, ${input.content}, ${input.updatedAt}, ${input.revision}
    )
    ON CONFLICT(bot_id, path) DO UPDATE SET
      content = excluded.content,
      updated_at = excluded.updated_at,
      revision = excluded.revision
    WHERE excluded.revision > bot_home_files.revision
    RETURNING revision
  `;
  if (advanced.length === 0) return false;
  const changeTable = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_changes' LIMIT 1
  `;
  if (changeTable.length > 0) {
    yield* sql`
      INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
      VALUES (
        'home_file',
        ${`${input.botId}:${input.path}`},
        ${input.botId},
        ${input.revision},
        0,
        ${input.updatedAt}
      )
    `;
  }
  return true;
});

const appendMcpBotChangeWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  resourceKind: "item" | "wait",
  resourceId: string,
  version: number,
) {
  const changeTable = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_changes' LIMIT 1
  `;
  if (changeTable.length === 0) return;
  const maxRows = yield* sql<{ readonly max_version: number | null }>`
    SELECT MAX(version) AS max_version
    FROM bot_changes
    WHERE resource_kind = ${resourceKind} AND resource_id = ${resourceId}
  `;
  const effectiveVersion = Math.max(version, Number(maxRows[0]?.max_version ?? 0));
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
    VALUES (${resourceKind}, ${resourceId}, ${botId}, ${effectiveVersion}, 0, ${createdAt})
  `;
});

const mapStorageFailure = (
  error:
    | OrchestratorMcpFailure
    | BotDatabase.BotDatabaseError
    | BotDatabase.BotDatabaseDisabledError
    | SqlError.SqlError,
): OrchestratorMcpFailure =>
  isOrchestratorMcpFailure(error)
    ? error
    : new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "The bot persistence store is unavailable.",
      });

const mapAutomationFailure = (
  error:
    | BotAutomationService.BotAutomationServiceError
    | BotWebhookService.BotWebhookServiceError
    | OrchestratorMcpFailure,
): OrchestratorMcpFailure => {
  if (isOrchestratorMcpFailure(error)) return error;
  switch (error._tag) {
    case "BotInvalidTimeZoneError":
    case "BotValidationError":
    case "BotAutomationConnectorMissingError":
    case "BotAutomationOwnershipError":
    case "BotNotFoundError":
    case "BotConflictError":
    case "BotIdempotencyConflictError":
    case "BotMemoryVersionConflictError":
    case "BotMemoryRevisionNotFoundError":
    case "BotItemVersionConflictError":
      return invalidRequest(error.message);
    default:
      return new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "The bot persistence store is unavailable.",
      });
  }
};

const mapPrWatchFailure = (
  error: BotPrWatchBridge.BotPrWatchBridgeError | OrchestratorMcpFailure,
): OrchestratorMcpFailure => {
  if (isOrchestratorMcpFailure(error)) return error;
  switch (error._tag) {
    case "BotPrWatchNotFoundError":
    case "BotValidationError":
    case "BotNotFoundError":
    case "BotConflictError":
      return invalidRequest(error.message);
    default:
      return new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "The bot persistence store is unavailable.",
      });
  }
};

const mapConversationFailure = (
  error:
    | BotRepository.BotRepositoryError
    | BotConversationService.BotConversationError
    | OrchestratorMcpFailure,
): OrchestratorMcpFailure => {
  if (isOrchestratorMcpFailure(error)) return error;
  if (error._tag === "BotConversationError") {
    return new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: error.message,
    });
  }
  return mapAutomationFailure(error);
};

const conversationServiceUnavailable = () =>
  new OrchestratorMcpFailure({
    code: "capability_unavailable",
    message:
      "BotConversationService is unavailable; cannot open or reset chats without native thread binding.",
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
  readonly assignee_kind?: "bot" | "owner";
  readonly created_by_bot_id?: string | null;
  readonly assignmentVersion?: number;
  readonly handoffStatus?: "none" | "waiting_to_notify" | "notified" | "pending_delivery";
  readonly handoffError?: string | null;
  readonly legacyAliases?: ReadonlyArray<{
    readonly botId: string;
    readonly botName?: string | null;
    readonly number: number;
  }>;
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

const describeAdapterError = (error: unknown): string => {
  const direct =
    error instanceof Error
      ? error.message
      : typeof error === "object" &&
          error !== null &&
          "message" in error &&
          typeof (error as { readonly message?: unknown }).message === "string"
        ? (error as { readonly message: string }).message
        : String(error);
  const base = direct.trim().length > 0 ? direct : "The worker dispatch failed.";
  if (typeof error === "object" && error !== null && "cause" in error) {
    const cause = (error as { readonly cause?: unknown }).cause;
    const detail =
      cause instanceof Error ? cause.message : typeof cause === "string" ? cause : undefined;
    if (detail !== undefined && detail.trim().length > 0 && !base.includes(detail)) {
      return `${base} ${detail}`;
    }
  }
  return base;
};

const errorTagOf = (error: unknown): string | undefined =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  typeof (error as { readonly _tag?: unknown })._tag === "string"
    ? (error as { readonly _tag: string })._tag
    : undefined;

const workerPromptText = (payload: unknown): string => {
  if (typeof payload === "string" && payload.trim().length > 0) return payload;
  if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    for (const key of ["prompt", "message", "text", "task"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim().length > 0) return value;
    }
  }
  const serialized = serializeJson(payload);
  return serialized !== "null" && serialized !== "{}" && serialized.trim().length > 0
    ? serialized
    : "Run the dispatched worker task.";
};

const workerTitle = (promptText: string): string => {
  const firstLine =
    promptText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const title = firstLine.slice(0, 80).trim();
  return title.length > 0 ? title : "Bot worker";
};

// Same derivation as PeerForwarding.scopedRequestId: the peer sees this namespaced key.
const forwardedWorkerCommandKey = (
  scope: McpInvocationContext.McpInvocationScope,
  clientRequestId: string,
): string => {
  const digest = NodeCrypto.createHash("sha256")
    .update(`${scope.requestNamespace}\n${clientRequestId}`, "utf8")
    .digest("hex");
  return `fwd:${digest}`;
};

/**
 * The transport identity of a worker dispatch is its persisted dispatch id, never the calling
 * provider session: a rebuilt session must retry into the same native launch instead of creating a
 * second worker thread. The bot id keeps identical caller-supplied ids from two bots apart.
 */
const workerDispatchNamespace = (botId: string): string => `bot-worker-dispatch:${botId}`;

// Native worker launch/send commands are scoped to the persisted dispatch id so identical
// caller-supplied ids from two bots never share a thread command receipt, while a retry from a
// rebuilt provider session replays the original one instead of launching a second thread.
const stableWorkerCommandId = (
  prefix: "bot-worker-launch" | "bot-worker-send",
  botId: string,
  dispatchId: string,
): string => {
  const digest = NodeCrypto.createHash("sha256")
    .update(`${botId}\n${dispatchId}`, "utf8")
    .digest("hex");
  return `${prefix}:${digest}`;
};

const validateWorkerModelSelection = Effect.fn("BotMcpService.validateWorkerModelSelection")(
  function* (
    providers: ReadonlyArray<ServerProvider>,
    selection: ModelSelection,
  ): Effect.fn.Return<ModelSelection, OrchestratorMcpFailure> {
    const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
    if (provider === undefined) {
      return yield* invalidRequest(`Provider instance ${selection.instanceId} is not registered.`);
    }
    const problems: Array<string> = [];
    if (!isProviderAvailable(provider)) {
      problems.push(provider.unavailableReason ?? "Provider driver is unavailable.");
    }
    if (!provider.enabled) problems.push("Provider instance is disabled.");
    if (!provider.installed) problems.push("Provider executable is not installed.");
    if (provider.status === "disabled") problems.push("Provider status is disabled.");
    if (provider.status === "error") {
      problems.push(provider.message ?? "Provider status is error.");
    }
    if (provider.auth.status === "unauthenticated") {
      problems.push("Provider is not authenticated.");
    }
    if (problems.length > 0) {
      return yield* invalidRequest(
        `Provider ${selection.instanceId} is unavailable: ${problems.join(" ")}`,
      );
    }
    // A provider that advertises no models yet accepts any slug, as OrchestrationMcp does.
    if (provider.models.length === 0) return selection;
    const model =
      provider.models.find((candidate) => candidate.slug === selection.model) ??
      provider.models.find((candidate) =>
        candidate.aliases?.some((alias) => alias.toLowerCase() === selection.model.toLowerCase()),
      );
    if (model === undefined) {
      return yield* invalidRequest(
        `Model ${selection.model} is not advertised by provider ${selection.instanceId}.`,
      );
    }
    if (selection.options === undefined) return selection;
    const validatedOptions = yield* OrchestrationMcp.validateModelOptions(
      provider,
      selection.model,
      selection.options,
      model,
    ).pipe(Effect.mapError((error) => invalidRequest(error.message)));
    return validatedOptions === undefined || validatedOptions === selection.options
      ? selection
      : { ...selection, options: validatedOptions };
  },
);

const NON_REPOSITORY_FATAL =
  /^fatal: (?:not a git repository|gitfile does not point to a valid repository)/im;

const defaultWorkerWorktreeStrategy = Effect.fnUntraced(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  workspaceRoot: string,
) {
  const unreadable = new OrchestratorMcpFailure({
    code: "orchestration_error",
    message:
      "Could not read the project's current branch for the new worktree. Retry, or pass workspaceStrategy.baseRef.",
  });
  const commit = yield* git
    .execute({
      operation: "BotMcpService.defaultWorkerWorktreeStrategy",
      cwd: workspaceRoot,
      args: ["rev-parse", "--verify", "--quiet", "HEAD"],
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    })
    .pipe(Effect.orElseSucceed(() => null));
  if (commit?.exitCode === 1 || (commit !== null && NON_REPOSITORY_FATAL.test(commit.stderr)))
    return undefined;
  if (commit?.exitCode !== 0) return yield* unreadable;
  const head = yield* git
    .execute({
      operation: "BotMcpService.defaultWorkerWorktreeStrategy",
      cwd: workspaceRoot,
      args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    })
    .pipe(Effect.orElseSucceed(() => null));
  if (head?.exitCode === 1) return undefined;
  const branch = head?.exitCode === 0 ? head.stdout.trim() : "";
  if (branch.length === 0) return yield* unreadable;
  return { type: "worktree" as const, baseRef: branch };
});

const uncertainRemoteOutcomePattern =
  /may still have run|dropped before its reply|outcome is unknown|took too long|timed out|timeout/i;
const unavailableRemoteTargetPattern =
  /not linked|unknown link|no link to|offline or asleep|did not run there|refused to start an mcp session/i;

const classifyRemoteWorkerError = (
  error: unknown,
): BotHandoffService.WorkerDispatchFailureOutcome => {
  const message = describeAdapterError(error);
  if (isOrchestratorMcpFailure(error)) {
    if (error.code === "capability_unavailable" || unavailableRemoteTargetPattern.test(message)) {
      return { ok: false, code: "capability_unavailable", message, retryable: true };
    }
    if (uncertainRemoteOutcomePattern.test(message)) {
      return { ok: false, code: "unknown_outcome", message, retryable: true };
    }
    if (error.code === "orchestration_error") {
      return { ok: false, code: "unknown_outcome", message, retryable: true };
    }
    return { ok: false, code: "target_rejected", message };
  }
  return { ok: false, code: "unknown_outcome", message, retryable: true };
};

const localUncertainErrorTags = new Set([
  "ThreadManagementProjectionLoadError",
  "ThreadManagementProjectThreadsListError",
  "ThreadManagementDurableRunProjectionError",
]);

const BOT_CONTROL_REJECTION_CAUSE_DEPTH = 8;

/**
 * The Orchestrator wraps a control rejection in `OrchestratorCommandRejectedError`, and the
 * thread-management / dispatch layers may wrap it once more. Walk the cause chain so a
 * deterministic takeover or an unavailable control store keeps its original classification.
 */
const findBotOrchestrationControlRejection = (
  error: unknown,
): BotUpstreamHooks.BotOrchestrationControlRejectedError | undefined => {
  let current: unknown = error;
  for (let depth = 0; depth <= BOT_CONTROL_REJECTION_CAUSE_DEPTH; depth += 1) {
    if (BotUpstreamHooks.isBotOrchestrationControlRejectedError(current)) return current;
    if (typeof current !== "object" || current === null || !("cause" in current)) return undefined;
    const cause = (current as { readonly cause?: unknown }).cause;
    if (cause === current) return undefined;
    current = cause;
  }
  return undefined;
};

const classifyLocalWorkerError = (
  error: unknown,
): BotHandoffService.WorkerDispatchFailureOutcome => {
  const message = describeAdapterError(error);
  if (isOrchestratorMcpFailure(error)) return classifyRemoteWorkerError(error);
  const controlRejection = findBotOrchestrationControlRejection(error);
  if (controlRejection !== undefined) {
    const rejectionMessage = controlRejection.message;
    return controlRejection.code === "control_unavailable"
      ? { ok: false, code: "unknown_outcome", message: rejectionMessage, retryable: true }
      : { ok: false, code: "target_rejected", message: rejectionMessage, retryable: false };
  }
  const tag = errorTagOf(error);
  if (
    tag === "ScratchUnavailableError" ||
    tag === "ScratchFolderError" ||
    tag === "ScratchProjectError"
  ) {
    return { ok: false, code: "capability_unavailable", message, retryable: true };
  }
  if (tag !== undefined && localUncertainErrorTags.has(tag)) {
    return { ok: false, code: "unknown_outcome", message, retryable: true };
  }
  if (tag === "ThreadLaunchError" || (tag !== undefined && tag.startsWith("ThreadManagement"))) {
    return { ok: false, code: "target_rejected", message, retryable: false };
  }
  return { ok: false, code: "unknown_outcome", message, retryable: true };
};

type LocalWorkerAttachmentFailure = {
  readonly ok: false;
  readonly code: "target_rejected" | "attachments_unsupported" | "unknown_outcome";
  readonly message: string;
  readonly retryable: boolean;
};

interface PreparedWorkerAttachment {
  readonly index: number;
  readonly sourcePath: string;
  readonly realPath: string;
  readonly dev: number;
  readonly ino: number;
  readonly sizeBytes: number;
  readonly name: string;
  readonly mimeType: string;
  readonly type: "image" | "file";
}

type PreparedWorkerAttachments =
  | { readonly ok: true; readonly attachments: ReadonlyArray<PreparedWorkerAttachment> }
  | LocalWorkerAttachmentFailure;

type InspectWorkerAttachmentsInput = {
  readonly attachments: ReadonlyArray<{
    readonly path: string;
    readonly name?: string | undefined;
    readonly mediaType?: string | undefined;
  }>;
  readonly attachmentsDir: string;
  readonly allowedThreadIds: ReadonlyArray<string>;
  readonly workspaceRoots: ReadonlyArray<string>;
};

const WORKER_ATTACHMENT_FALLBACK_MIME_TYPE = "application/octet-stream";
const WORKER_ATTACHMENT_NAME_MAX_CHARS = 255;
const WORKER_ATTACHMENT_MIME_TYPE_MAX_CHARS = 100;
const WORKER_ATTACHMENT_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const WORKER_ATTACHMENT_HEADER_BYTES = 64;
const WORKER_ATTACHMENT_CHUNK_BYTES = 64 * 1024;
const WORKER_ATTACHMENT_MIME_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
const WORKER_ATTACHMENT_NAME_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
const WORKER_ATTACHMENT_NO_FOLLOW_FLAG = NodeFS.constants.O_NOFOLLOW ?? 0;

const rejectWorkerAttachment = (message: string): LocalWorkerAttachmentFailure => ({
  ok: false,
  code: "target_rejected",
  message,
  retryable: false,
});

class WorkerAttachmentFsError extends Schema.TaggedError<WorkerAttachmentFsError>()(
  "WorkerAttachmentFsError",
  {
    operation: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

const unknownWorkerAttachment = (message: string): LocalWorkerAttachmentFailure => ({
  ok: false,
  code: "unknown_outcome",
  message,
  retryable: true,
});

const errorCodeOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error
    ? typeof (error as { readonly code?: unknown }).code === "string"
      ? (error as { readonly code: string }).code
      : undefined
    : undefined;

const isStrictPathChild = (root: string, candidate: string): boolean => {
  const relative = NodePath.relative(root, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(relative)
  );
};

const realDirectoryOrNull = async (candidate: string): Promise<string | null> => {
  try {
    const resolved = await NodeFSP.realpath(candidate);
    const stat = await NodeFSP.stat(resolved);
    return stat.isDirectory() ? resolved : null;
  } catch {
    return null;
  }
};

const parseDeclaredWorkerMediaType = (
  value: string | undefined,
): { readonly ok: true; readonly value: string | null } | LocalWorkerAttachmentFailure => {
  const declared = optionalTrimmed(value);
  if (declared === null) return { ok: true, value: null };
  if (
    declared.length > WORKER_ATTACHMENT_MIME_TYPE_MAX_CHARS ||
    !WORKER_ATTACHMENT_MIME_PATTERN.test(declared)
  ) {
    return rejectWorkerAttachment(`Attachment media type '${declared}' is not a valid MIME type.`);
  }
  const lower = declared.toLowerCase();
  return { ok: true, value: lower === "image/jpg" ? "image/jpeg" : lower };
};

const inspectWorkerAttachmentsAsync = async (
  input: InspectWorkerAttachmentsInput,
): Promise<PreparedWorkerAttachments> => {
  if (input.attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    return rejectWorkerAttachment(
      `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message or question response.`,
    );
  }
  const attachmentsDirReal = await realDirectoryOrNull(input.attachmentsDir);
  const allowedSegments = new Set<string>();
  for (const threadId of input.allowedThreadIds) {
    const segment = toSafeThreadAttachmentSegment(threadId);
    if (segment !== null) allowedSegments.add(segment);
  }
  const workspaceRootsReal = new Set<string>();
  for (const root of input.workspaceRoots) {
    const realRoot = await realDirectoryOrNull(root);
    if (realRoot !== null) workspaceRootsReal.add(realRoot);
  }
  const prepared: Array<PreparedWorkerAttachment> = [];
  let totalBytes = 0;
  for (const [index, attachment] of input.attachments.entries()) {
    const sourcePath = attachment.path;
    if (sourcePath.length === 0 || sourcePath.trim().length === 0) {
      return rejectWorkerAttachment("An attachment has an empty path.");
    }
    if (sourcePath.includes("\0")) {
      return rejectWorkerAttachment(`Attachment path '${sourcePath}' contains a NUL byte.`);
    }
    const path = sourcePath.trim();
    let realPath: string;
    try {
      realPath = await NodeFSP.realpath(path);
    } catch {
      return rejectWorkerAttachment(
        `Attachment '${sourcePath}' was not found or cannot be resolved.`,
      );
    }
    let handle: NodeFSP.FileHandle;
    try {
      handle = await NodeFSP.open(
        realPath,
        NodeFS.constants.O_RDONLY | WORKER_ATTACHMENT_NO_FOLLOW_FLAG,
      );
    } catch {
      return rejectWorkerAttachment(`Attachment '${sourcePath}' could not be inspected.`);
    }
    try {
      const fdStat = await handle.stat();
      if (!fdStat.isFile()) {
        return rejectWorkerAttachment(`Attachment '${sourcePath}' is not a regular file.`);
      }
      let linkStat: NodeFS.Stats;
      try {
        linkStat = await NodeFSP.lstat(realPath);
      } catch {
        return rejectWorkerAttachment(`Attachment '${sourcePath}' could not be inspected.`);
      }
      if (linkStat.isSymbolicLink() || linkStat.dev !== fdStat.dev || linkStat.ino !== fdStat.ino) {
        return rejectWorkerAttachment(`Attachment '${sourcePath}' changed while it was inspected.`);
      }
      let recheckedPath: string;
      try {
        recheckedPath = await NodeFSP.realpath(path);
      } catch {
        return rejectWorkerAttachment(`Attachment '${sourcePath}' could not be inspected.`);
      }
      if (recheckedPath !== realPath) {
        return rejectWorkerAttachment(`Attachment '${sourcePath}' changed while it was inspected.`);
      }
      const basename = NodePath.basename(realPath);
      const parsedSegment = parseThreadSegmentFromAttachmentId(basename.split(".", 1)[0] ?? "");
      const inAttachmentsDir =
        attachmentsDirReal !== null &&
        NodePath.dirname(realPath) === attachmentsDirReal &&
        !basename.toLowerCase().endsWith(".part") &&
        parsedSegment !== null &&
        allowedSegments.has(parsedSegment);
      const inWorkspace = [...workspaceRootsReal].some((root) => isStrictPathChild(root, realPath));
      if (!inAttachmentsDir && !inWorkspace) {
        return rejectWorkerAttachment(
          `Attachment '${sourcePath}' is outside this worker's allowed attachment and workspace directories.`,
        );
      }
      if (fdStat.size === 0) {
        return rejectWorkerAttachment(`Attachment '${sourcePath}' is empty.`);
      }
      if (fdStat.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
        return rejectWorkerAttachment(
          `Attachment '${sourcePath}' is too large; attachments can be up to 50 MiB.`,
        );
      }
      if (totalBytes + fdStat.size > WORKER_ATTACHMENT_MAX_TOTAL_BYTES) {
        return rejectWorkerAttachment("Attachments can total at most 100 MiB per worker dispatch.");
      }
      const headerLength = Math.min(WORKER_ATTACHMENT_HEADER_BYTES, fdStat.size);
      const headerBuffer = Buffer.allocUnsafe(headerLength);
      let headerRead = 0;
      while (headerRead < headerLength) {
        const read = await handle.read(
          headerBuffer,
          headerRead,
          headerLength - headerRead,
          headerRead,
        );
        if (read.bytesRead <= 0) break;
        headerRead += read.bytesRead;
      }
      if (headerRead !== headerLength) {
        return rejectWorkerAttachment(`Attachment '${sourcePath}' could not be read.`);
      }
      const header = headerBuffer.subarray(0, headerRead);
      const name = optionalTrimmed(attachment.name) ?? basename;
      if (name.length === 0 || name.length > WORKER_ATTACHMENT_NAME_MAX_CHARS) {
        return rejectWorkerAttachment(
          `Attachment name for '${sourcePath}' must be between 1 and ${WORKER_ATTACHMENT_NAME_MAX_CHARS} characters.`,
        );
      }
      if (
        WORKER_ATTACHMENT_NAME_CONTROL_PATTERN.test(name) ||
        name.includes("/") ||
        name.includes("\\")
      ) {
        return rejectWorkerAttachment(
          `Attachment name '${name}' contains characters that are not allowed.`,
        );
      }
      const declaredResult = parseDeclaredWorkerMediaType(attachment.mediaType);
      if (!declaredResult.ok) return declaredResult;
      const declared = declaredResult.value;
      const sniffed = imageMimeTypeFromBytes(header);
      let mimeType: string;
      let type: "image" | "file";
      if (sniffed !== null) {
        if (declared !== null && declared.startsWith("image/") && declared !== sniffed) {
          return rejectWorkerAttachment(
            `Attachment '${sourcePath}' declares ${declared} but its bytes are ${sniffed}.`,
          );
        }
        mimeType = sniffed;
        type = "image";
      } else if (declared === "image/svg+xml" && NodePath.extname(name).toLowerCase() === ".svg") {
        mimeType = declared;
        type = "image";
      } else if (
        (declared === "image/heic" || declared === "image/heif") &&
        /\.hei[cf]$/i.test(name)
      ) {
        mimeType = declared;
        type = "image";
      } else if (declared !== null && declared.startsWith("image/")) {
        return rejectWorkerAttachment(
          `Attachment '${sourcePath}' declares ${declared} but its bytes are not a supported image.`,
        );
      } else {
        mimeType = declared ?? WORKER_ATTACHMENT_FALLBACK_MIME_TYPE;
        type = "file";
      }
      if (type === "image" && fdStat.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
        return rejectWorkerAttachment(
          `Attachment '${sourcePath}' is too large; images can be up to 10 MiB.`,
        );
      }
      totalBytes += fdStat.size;
      prepared.push({
        index,
        sourcePath,
        realPath,
        dev: fdStat.dev,
        ino: fdStat.ino,
        sizeBytes: fdStat.size,
        name,
        mimeType,
        type,
      });
    } finally {
      await handle.close().catch(() => undefined);
    }
  }
  const limitError = getProviderAttachmentLimitError(
    prepared.map((attachment) => ({ type: attachment.type, sizeBytes: attachment.sizeBytes })),
  );
  if (limitError !== undefined) {
    return rejectWorkerAttachment(limitError);
  }
  return { ok: true, attachments: prepared };
};

const inspectWorkerAttachments = (
  input: InspectWorkerAttachmentsInput,
): Effect.Effect<PreparedWorkerAttachments> =>
  Effect.tryPromise({
    try: () => inspectWorkerAttachmentsAsync(input),
    catch: (error) =>
      new WorkerAttachmentFsError({
        operation: "inspect",
        reason: describeAdapterError(error),
      }),
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed<PreparedWorkerAttachments>(
        unknownWorkerAttachment(`Could not inspect worker attachments: ${error.reason}`),
      ),
    ),
  );

const verifyStoredWorkerAttachment = async (
  destination: string,
  expectedSize: number,
  expectedDigest: string,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly failure: LocalWorkerAttachmentFailure }
> => {
  try {
    const linkStat = await NodeFSP.lstat(destination);
    if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.size !== expectedSize) {
      return {
        ok: false,
        failure: rejectWorkerAttachment(
          `Stored attachment '${NodePath.basename(destination)}' does not match this dispatch.`,
        ),
      };
    }
    const handle = await NodeFSP.open(
      destination,
      NodeFS.constants.O_RDONLY | WORKER_ATTACHMENT_NO_FOLLOW_FLAG,
    );
    try {
      const fdStat = await handle.stat();
      if (
        !fdStat.isFile() ||
        fdStat.dev !== linkStat.dev ||
        fdStat.ino !== linkStat.ino ||
        fdStat.size !== expectedSize
      ) {
        return {
          ok: false,
          failure: rejectWorkerAttachment(
            `Stored attachment '${NodePath.basename(destination)}' changed while it was verified.`,
          ),
        };
      }
      const hash = NodeCrypto.createHash("sha256");
      const buffer = Buffer.allocUnsafe(WORKER_ATTACHMENT_CHUNK_BYTES);
      let position = 0;
      while (position < expectedSize) {
        const read = await handle.read(
          buffer,
          0,
          Math.min(buffer.byteLength, expectedSize - position),
          position,
        );
        if (read.bytesRead <= 0) break;
        position += read.bytesRead;
        hash.update(buffer.subarray(0, read.bytesRead));
      }
      if (position !== expectedSize || hash.digest("hex") !== expectedDigest) {
        return {
          ok: false,
          failure: rejectWorkerAttachment(
            `Stored attachment '${NodePath.basename(destination)}' does not match this dispatch.`,
          ),
        };
      }
      return { ok: true };
    } finally {
      await handle.close().catch(() => undefined);
    }
  } catch (error) {
    return {
      ok: false,
      failure: unknownWorkerAttachment(
        `Could not verify stored attachment '${NodePath.basename(destination)}': ${describeAdapterError(error)}`,
      ),
    };
  }
};

const materializeWorkerAttachmentsAsync = async (input: {
  readonly attachments: ReadonlyArray<PreparedWorkerAttachment>;
  readonly attachmentsDir: string;
  readonly threadId: ThreadId;
  readonly dispatchId: string;
}): Promise<
  | { readonly ok: true; readonly attachments: ReadonlyArray<ChatAttachment> }
  | LocalWorkerAttachmentFailure
> => {
  const materialized: Array<ChatAttachment> = [];
  const newlyPublishedPaths: Array<string> = [];
  let totalMaterializedBytes = 0;
  await NodeFSP.mkdir(input.attachmentsDir, { recursive: true });
  const cleanupPublished = async () => {
    for (const published of newlyPublishedPaths.splice(0)) {
      await NodeFSP.unlink(published).catch(() => undefined);
    }
  };
  const fail = async (
    failure: LocalWorkerAttachmentFailure,
  ): Promise<LocalWorkerAttachmentFailure> => {
    await cleanupPublished();
    return failure;
  };
  try {
    for (const prepared of input.attachments) {
      let sourceHandle: NodeFSP.FileHandle | null = null;
      let partHandle: NodeFSP.FileHandle | null = null;
      let partPath: string | null = null;
      try {
        try {
          sourceHandle = await NodeFSP.open(
            prepared.realPath,
            NodeFS.constants.O_RDONLY | WORKER_ATTACHMENT_NO_FOLLOW_FLAG,
          );
        } catch {
          return await fail(
            rejectWorkerAttachment(`Attachment '${prepared.sourcePath}' could not be read.`),
          );
        }
        const fdStat = await sourceHandle.stat();
        if (!fdStat.isFile() || fdStat.dev !== prepared.dev || fdStat.ino !== prepared.ino) {
          return await fail(
            rejectWorkerAttachment(
              `Attachment '${prepared.sourcePath}' changed after it was inspected.`,
            ),
          );
        }
        const linkStat = await NodeFSP.lstat(prepared.realPath);
        if (
          linkStat.isSymbolicLink() ||
          linkStat.dev !== prepared.dev ||
          linkStat.ino !== prepared.ino
        ) {
          return await fail(
            rejectWorkerAttachment(
              `Attachment '${prepared.sourcePath}' changed after it was inspected.`,
            ),
          );
        }
        const rechecked = await NodeFSP.realpath(prepared.sourcePath.trim());
        if (rechecked !== prepared.realPath) {
          return await fail(
            rejectWorkerAttachment(
              `Attachment '${prepared.sourcePath}' changed after it was inspected.`,
            ),
          );
        }
        if (fdStat.size === 0 || fdStat.size !== prepared.sizeBytes) {
          return await fail(
            rejectWorkerAttachment(
              `Attachment '${prepared.sourcePath}' changed after it was inspected.`,
            ),
          );
        }
        const maxBytes =
          prepared.type === "image"
            ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
            : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
        if (fdStat.size > maxBytes) {
          return await fail(
            rejectWorkerAttachment(
              `Attachment '${prepared.sourcePath}' is too large for its type.`,
            ),
          );
        }
        if (totalMaterializedBytes + fdStat.size > WORKER_ATTACHMENT_MAX_TOTAL_BYTES) {
          return await fail(
            rejectWorkerAttachment("Attachments can total at most 100 MiB per worker dispatch."),
          );
        }
        partPath = NodePath.join(
          input.attachmentsDir,
          `.bot-worker-${NodeCrypto.randomUUID()}.part`,
        );
        partHandle = await NodeFSP.open(partPath, "wx");
        const hash = NodeCrypto.createHash("sha256");
        const chunk = Buffer.allocUnsafe(WORKER_ATTACHMENT_CHUNK_BYTES);
        let bytesReadTotal = 0;
        let position = 0;
        while (true) {
          const read = await sourceHandle.read(chunk, 0, chunk.byteLength, position);
          if (read.bytesRead <= 0) break;
          bytesReadTotal += read.bytesRead;
          if (
            bytesReadTotal > fdStat.size ||
            bytesReadTotal > maxBytes ||
            totalMaterializedBytes + bytesReadTotal > WORKER_ATTACHMENT_MAX_TOTAL_BYTES
          ) {
            return await fail(
              rejectWorkerAttachment(
                `Attachment '${prepared.sourcePath}' changed while it was being copied.`,
              ),
            );
          }
          hash.update(chunk.subarray(0, read.bytesRead));
          let written = 0;
          while (written < read.bytesRead) {
            const write = await partHandle.write(
              chunk,
              written,
              read.bytesRead - written,
              position + written,
            );
            if (write.bytesWritten <= 0) {
              throw new Error("The attachment part file could not be written.");
            }
            written += write.bytesWritten;
          }
          position += read.bytesRead;
        }
        if (
          bytesReadTotal !== fdStat.size ||
          bytesReadTotal !== prepared.sizeBytes ||
          bytesReadTotal <= 0
        ) {
          return await fail(
            rejectWorkerAttachment(
              `Attachment '${prepared.sourcePath}' changed while it was being copied.`,
            ),
          );
        }
        await partHandle.sync();
        await partHandle.close();
        partHandle = null;
        const digest = hash.digest("hex");
        const baseId = createDeterministicAttachmentId(
          String(input.threadId),
          `${input.dispatchId}:${prepared.index}:${digest}`,
        );
        if (baseId === null) {
          return await fail(
            rejectWorkerAttachment(
              `Could not create an attachment identifier for worker thread ${input.threadId}.`,
            ),
          );
        }
        const extension =
          prepared.type === "image"
            ? inferImageExtension({ mimeType: prepared.mimeType, fileName: prepared.name })
            : attachmentFileExtension(prepared.name);
        const normalizedExtension = extension.replace(/^\./, "").toLowerCase();
        const idSuffix = /^[a-z0-9]{1,10}$/.test(normalizedExtension) ? normalizedExtension : "bin";
        const id = ChatAttachmentId.make(`${baseId}-${idSuffix}`);
        const shared = {
          id,
          name: prepared.name,
          mimeType: prepared.mimeType,
          sizeBytes: bytesReadTotal,
        };
        const attachment: ChatAttachment =
          prepared.type === "image" ? { type: "image", ...shared } : { type: "file", ...shared };
        const destination = resolveAttachmentPath({
          attachmentsDir: input.attachmentsDir,
          attachment,
        });
        if (destination === null) {
          return await fail(
            rejectWorkerAttachment(
              `Could not resolve a storage path for attachment '${prepared.name}'.`,
            ),
          );
        }
        await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
        let publishedNew = false;
        let alreadyExists = false;
        try {
          await NodeFSP.link(partPath, destination);
          publishedNew = true;
        } catch (error) {
          if (errorCodeOf(error) === "EEXIST") {
            alreadyExists = true;
          } else {
            try {
              await NodeFSP.copyFile(partPath, destination, NodeFS.constants.COPYFILE_EXCL);
              publishedNew = true;
            } catch (copyError) {
              if (errorCodeOf(copyError) === "EEXIST") {
                alreadyExists = true;
              } else {
                return await fail(
                  unknownWorkerAttachment(
                    `Could not store attachment '${prepared.name}': ${describeAdapterError(copyError)}`,
                  ),
                );
              }
            }
          }
        }
        if (publishedNew) newlyPublishedPaths.push(destination);
        if (alreadyExists) {
          const verified = await verifyStoredWorkerAttachment(destination, bytesReadTotal, digest);
          if (!verified.ok) return await fail(verified.failure);
        }
        totalMaterializedBytes += bytesReadTotal;
        materialized.push(attachment);
      } catch (error) {
        return await fail(
          unknownWorkerAttachment(
            `Could not store attachment '${prepared.name}': ${describeAdapterError(error)}`,
          ),
        );
      } finally {
        if (partHandle !== null) await partHandle.close().catch(() => undefined);
        if (sourceHandle !== null) await sourceHandle.close().catch(() => undefined);
        if (partPath !== null) await NodeFSP.unlink(partPath).catch(() => undefined);
      }
    }
  } catch (error) {
    return await fail(
      unknownWorkerAttachment(`Could not store worker attachments: ${describeAdapterError(error)}`),
    );
  }
  return { ok: true, attachments: materialized };
};

const materializeWorkerAttachments = (input: {
  readonly attachments: ReadonlyArray<PreparedWorkerAttachment>;
  readonly attachmentsDir: string;
  readonly threadId: ThreadId;
  readonly dispatchId: string;
}): Effect.Effect<
  | { readonly ok: true; readonly attachments: ReadonlyArray<ChatAttachment> }
  | LocalWorkerAttachmentFailure
> =>
  Effect.tryPromise({
    try: () => materializeWorkerAttachmentsAsync(input),
    catch: (error) =>
      new WorkerAttachmentFsError({
        operation: "materialize",
        reason: describeAdapterError(error),
      }),
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        unknownWorkerAttachment(`Could not store worker attachments: ${error.reason}`),
      ),
    ),
  );

interface LocalWorkerLaunchServices {
  readonly scope: McpInvocationContext.McpInvocationScope;
  readonly serverConfig: ServerConfig.ServerConfig["Service"] | undefined;
  readonly threadLaunch: ThreadLaunchService.ThreadLaunchService["Service"] | undefined;
  readonly managedProjectFolders:
    | ManagedProjectFolders.ManagedProjectFolders["Service"]
    | undefined;
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"] | undefined;
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"] | undefined;
  readonly repository: BotRepository.BotRepository["Service"] | undefined;
  readonly projectService?: ProjectService.ProjectService["Service"] | undefined;
  readonly gitVcsDriver?: GitVcsDriver.GitVcsDriver["Service"] | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

const localWorkerLaunchAdapter =
  (services: LocalWorkerLaunchServices): BotHandoffService.WorkerDispatchAdapter =>
  (target) => {
    const missing: Array<string> = [];
    if (services.threadLaunch === undefined) missing.push("ThreadLaunchService");
    if (services.managedProjectFolders === undefined) missing.push("ManagedProjectFolders");
    if (services.threadManagement === undefined) missing.push("ThreadManagementService");
    if (services.providerRegistry === undefined) missing.push("ProviderRegistry");
    if (missing.length > 0) {
      return Effect.succeed({
        ok: false,
        code: "capability_unavailable",
        message: `Creating a worker thread here requires ${missing.join(", ")} on this server.`,
        retryable: true,
      });
    }
    const threadLaunch = services.threadLaunch!;
    const managedProjectFolders = services.managedProjectFolders!;
    const threadManagement = services.threadManagement!;
    const providerRegistry = services.providerRegistry!;
    const repository = services.repository;
    const { runtimeMode, interactionMode } = services;
    // The native launch and send commands are named by the persisted dispatch, so a retry from a
    // rebuilt provider session replays the same thread instead of launching a second one.
    const launchCommandId = stableWorkerCommandId(
      "bot-worker-launch",
      target.botId,
      target.dispatchId,
    );
    const sendCommandId = stableWorkerCommandId("bot-worker-send", target.botId, target.dispatchId);
    const promptText = workerPromptText(target.payload);
    const title = workerTitle(promptText);
    return Effect.gen(function* () {
      const serverConfig = services.serverConfig;
      if (target.attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
        return {
          ok: false as const,
          code: "target_rejected" as const,
          message: `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message or question response.`,
          retryable: false,
        };
      }
      if (target.attachments.length > 0 && serverConfig === undefined) {
        return {
          ok: false as const,
          code: "attachments_unsupported" as const,
          message:
            "Local worker dispatch cannot forward attachments because this server has no attachments directory configured.",
          retryable: false,
        };
      }
      const explicitProjectId = optionalTrimmed(target.projectId);
      const explicitProjectIdValue =
        explicitProjectId === null ? null : ProjectId.make(explicitProjectId);
      let repositoryBot: BotRepository.BotRecord | undefined;
      if (repository !== undefined) {
        repositoryBot = yield* repository.getBot(target.botId);
      }
      let existingShell: OrchestrationV2ThreadShell | null = null;
      if (target.workerThreadId !== null) {
        existingShell = yield* threadManagement.getThreadShell(target.workerThreadId);
        if (existingShell === null) {
          return {
            ok: false as const,
            code: "target_rejected" as const,
            message: `Worker thread ${target.workerThreadId} was not found on this server.`,
            retryable: false,
          };
        }
        if (explicitProjectIdValue !== null && explicitProjectIdValue !== existingShell.projectId) {
          return {
            ok: false as const,
            code: "target_rejected" as const,
            message: `Worker thread ${target.workerThreadId} belongs to project ${existingShell.projectId}, not ${explicitProjectIdValue}.`,
            retryable: false,
          };
        }
      }
      let projectId: ProjectId | null =
        existingShell !== null ? existingShell.projectId : explicitProjectIdValue;
      if (existingShell === null && projectId === null && repositoryBot !== undefined) {
        const firstBinding = repositoryBot.projectBindings[0];
        const boundProjectId = optionalTrimmed(firstBinding?.projectId);
        if (boundProjectId !== null) projectId = ProjectId.make(boundProjectId);
      }
      const scratchFallback = existingShell === null && projectId === null;
      let scratchWorkspaceRoot: string | null = null;
      if (projectId === null) {
        const scratch = yield* managedProjectFolders.ensureScratchProject;
        projectId = scratch.projectId;
        const scratchRoot = yield* managedProjectFolders.scratchRoot.pipe(
          Effect.orElseSucceed((): Option.Option<string> => Option.none()),
        );
        if (Option.isSome(scratchRoot)) {
          scratchWorkspaceRoot = optionalTrimmed(scratchRoot.value);
        }
      }
      const resolvedProjectId = projectId;
      const matchingBinding = repositoryBot?.projectBindings.find(
        (binding) => optionalTrimmed(binding.projectId) === String(resolvedProjectId),
      );
      const bindingWorkspaceRoot = optionalTrimmed(matchingBinding?.workspaceRoot);
      let projectWorkspaceRoot: string | null = null;
      if (services.projectService !== undefined) {
        const project = yield* services.projectService
          .getById(resolvedProjectId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isSome(project)) {
          projectWorkspaceRoot = optionalTrimmed(project.value.workspaceRoot);
        }
      }
      // Only roots the server resolved itself may validate an existing worktree: the raw
      // target.workspaceRoot is caller input and must never enter the attachment fence or the
      // git worktree registry check.
      const trustedProjectRoot = projectWorkspaceRoot ?? bindingWorkspaceRoot;
      let workspaceRoot: string | null =
        existingShell !== null
          ? (optionalTrimmed(existingShell.worktreePath) ??
            projectWorkspaceRoot ??
            bindingWorkspaceRoot)
          : (optionalTrimmed(target.workspaceRoot) ??
            (scratchFallback ? null : (bindingWorkspaceRoot ?? projectWorkspaceRoot)));
      const requestedWorkspaceStrategy = target.workspaceStrategy;
      if (
        requestedWorkspaceStrategy !== undefined &&
        (requestedWorkspaceStrategy.type === "worktree" ||
          requestedWorkspaceStrategy.type === "existing_worktree") &&
        scratchFallback
      ) {
        return yield* invalidRequest(
          "worktree isolation requires a bound or specified git project.",
        );
      }
      let workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy = {
        type: "root",
      };
      if (requestedWorkspaceStrategy !== undefined) {
        if (requestedWorkspaceStrategy.type === "worktree") {
          let baseRef = requestedWorkspaceStrategy.baseRef;
          if (baseRef === undefined) {
            const git = services.gitVcsDriver;
            if (workspaceRoot !== null && git !== undefined) {
              const remoteDefault = yield* git.resolvePrimaryRemoteName(workspaceRoot).pipe(
                Effect.flatMap((remoteName) =>
                  git
                    .resolveDefaultBranchName(workspaceRoot, remoteName)
                    .pipe(
                      Effect.map((branch) =>
                        branch === null ? null : GitRefName.make(`${remoteName}/${branch}`),
                      ),
                    ),
                ),
                Effect.orElseSucceed(() => null),
              );
              if (remoteDefault !== null) {
                baseRef = remoteDefault;
              } else {
                const fallback = yield* defaultWorkerWorktreeStrategy(git, workspaceRoot);
                baseRef =
                  fallback?.type === "worktree"
                    ? GitRefName.make(fallback.baseRef)
                    : GitRefName.make("HEAD");
              }
            } else {
              baseRef = GitRefName.make("HEAD");
            }
          }
          workspaceStrategy = { ...requestedWorkspaceStrategy, baseRef };
        } else if (requestedWorkspaceStrategy.type === "existing_worktree") {
          // Same fence as t3_thread_launch: an existing worktree must be a worktree Git registered
          // for this project, never an arbitrary host directory the model names.
          const git = services.gitVcsDriver;
          if (git === undefined || trustedProjectRoot === null) {
            return yield* invalidRequest(
              "worktreePath must be one of the project's git worktrees. t3_worktree_list shows them.",
            );
          }
          const real = (candidate: string) =>
            Effect.sync((): string | null => {
              try {
                return NodeFS.realpathSync(candidate);
              } catch {
                return null;
              }
            });
          const registered = yield* git
            .listWorktreePaths(trustedProjectRoot)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
          const requested = yield* real(requestedWorkspaceStrategy.worktreePath);
          let matched: string | null = null;
          for (const candidate of registered) {
            if (requested !== null && (yield* real(candidate)) === requested) {
              matched = candidate;
              break;
            }
          }
          if (matched === null) {
            return yield* invalidRequest(
              "worktreePath must be one of the project's git worktrees. t3_worktree_list shows them.",
            );
          }
          workspaceStrategy = { ...requestedWorkspaceStrategy, worktreePath: matched };
        } else {
          workspaceStrategy = requestedWorkspaceStrategy;
        }
      }
      const providers = yield* providerRegistry.getProviders;
      const cwd =
        workspaceStrategy.type === "existing_worktree"
          ? workspaceStrategy.worktreePath
          : (workspaceRoot ?? undefined);
      let preparedAttachments: ReadonlyArray<PreparedWorkerAttachment> = [];
      const attachmentsDir = serverConfig?.attachmentsDir ?? null;
      if (target.attachments.length > 0) {
        if (attachmentsDir === null) {
          return {
            ok: false as const,
            code: "attachments_unsupported" as const,
            message:
              "Local worker dispatch cannot forward attachments because this server has no attachments directory configured.",
            retryable: false,
          };
        }
        const allowedThreadIds = new Set<string>();
        const callerThread = McpInvocationContext.callerThread(services.scope);
        if (callerThread !== undefined) allowedThreadIds.add(String(callerThread.threadId));
        if (services.scope.thread !== undefined) {
          allowedThreadIds.add(String(services.scope.thread.threadId));
        }
        if (repository !== undefined) {
          const chats = yield* repository.listChats(target.botId);
          for (const chat of chats) {
            const chatThreadId = chat.metadata["threadId"];
            if (typeof chatThreadId === "string" && chatThreadId.trim().length > 0) {
              allowedThreadIds.add(chatThreadId.trim());
            }
          }
        }
        // Only server-resolved roots are fenced: raw target.workspaceRoot is caller input and must
        // never let a follow-up or launch attach arbitrary host files.
        const workspaceRoots: Array<string> = [];
        if (existingShell !== null) {
          const worktreePath = optionalTrimmed(existingShell.worktreePath);
          if (worktreePath !== null) workspaceRoots.push(worktreePath);
          if (projectWorkspaceRoot !== null) workspaceRoots.push(projectWorkspaceRoot);
          if (bindingWorkspaceRoot !== null) workspaceRoots.push(bindingWorkspaceRoot);
        } else {
          if (projectWorkspaceRoot !== null) workspaceRoots.push(projectWorkspaceRoot);
          if (bindingWorkspaceRoot !== null) workspaceRoots.push(bindingWorkspaceRoot);
          if (scratchFallback && scratchWorkspaceRoot !== null) {
            workspaceRoots.push(scratchWorkspaceRoot);
          }
          if (workspaceStrategy.type === "existing_worktree") {
            workspaceRoots.push(workspaceStrategy.worktreePath);
          }
        }
        const prepared = yield* inspectWorkerAttachments({
          attachments: target.attachments,
          attachmentsDir,
          allowedThreadIds: [...allowedThreadIds],
          workspaceRoots,
        });
        if (!prepared.ok) return prepared;
        preparedAttachments = prepared.attachments;
      }
      const sendPrompt = Effect.fn("BotMcpService.localWorkerSendPrompt")(function* (
        threadId: ThreadId,
        projectId: ProjectId,
        context: BotHandoffService.WorkerDispatchPromptContext,
        modelSelection?: ModelSelection,
      ) {
        let attachments: ReadonlyArray<ChatAttachment> = [];
        if (preparedAttachments.length > 0) {
          if (attachmentsDir === null) {
            return {
              ok: false as const,
              code: "attachments_unsupported" as const,
              message:
                "Local worker dispatch cannot forward attachments because this server has no attachments directory configured.",
              retryable: false,
            };
          }
          const materialized = yield* materializeWorkerAttachments({
            attachments: preparedAttachments,
            attachmentsDir,
            threadId,
            dispatchId: target.dispatchId,
          });
          if (!materialized.ok) return materialized;
          attachments = materialized.attachments;
        }
        return yield* threadManagement
          .sendToThread({
            projectId,
            commandId: CommandId.make(sendCommandId),
            threadId,
            messageId: MessageId.make(sendCommandId),
            text: promptText,
            attachments,
            ...(modelSelection === undefined ? {} : { modelSelection }),
            mode: "queue",
            createdBy: "agent",
            creationSource: "mcp",
            botControl: {
              botId: target.botId,
              bindingId: context.bindingId,
              expectedControlVersion: context.controlVersion,
            },
          })
          .pipe(
            Effect.provideService(DispatchModeLimit, { runtimeMode, interactionMode }),
            Effect.map((sent) => ({
              ok: true as const,
              acceptedCommandKey: sendCommandId,
              runId: String(sent.run.id),
            })),
            Effect.catch((error) => Effect.succeed(classifyLocalWorkerError(error))),
            Effect.catchDefect((defect) =>
              Effect.succeed({
                ok: false as const,
                code: "unknown_outcome" as const,
                message: describeAdapterError(defect),
                retryable: true,
              }),
            ),
          );
      });
      if (target.modelSelection !== undefined) {
        const validated = yield* validateWorkerModelSelection(
          OrchestrationMcp.withWorkspaceModels(providers, cwd),
          target.modelSelection,
        );
        if (target.workerThreadId !== null) {
          const existingThreadId = target.workerThreadId;
          return {
            ok: true as const,
            threadId: existingThreadId,
            deferredPrompt: (context: BotHandoffService.WorkerDispatchPromptContext) =>
              sendPrompt(existingThreadId, resolvedProjectId, context, validated),
          };
        }
        const launched = yield* threadLaunch
          .launch({
            commandId: CommandId.make(launchCommandId),
            projectId: resolvedProjectId,
            title,
            modelSelection: validated,
            runtimeMode,
            interactionMode,
            workspaceStrategy,
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(Effect.provideService(DispatchModeLimit, { runtimeMode, interactionMode }));
        return {
          ok: true as const,
          threadId: launched.threadId,
          deferredPrompt: (context: BotHandoffService.WorkerDispatchPromptContext) =>
            sendPrompt(launched.threadId, resolvedProjectId, context, validated),
        };
      }
      if (target.workerThreadId !== null) {
        const existingThreadId = target.workerThreadId;
        return {
          ok: true as const,
          threadId: existingThreadId,
          deferredPrompt: (context: BotHandoffService.WorkerDispatchPromptContext) =>
            sendPrompt(existingThreadId, resolvedProjectId, context),
        };
      }
      return {
        ok: false as const,
        code: "target_rejected" as const,
        message:
          "Cannot launch a new worker without a model selection: the bound caller thread has no unique active run and this Bot has no configured Worker default. Set a Worker default model in Bot settings or pass an explicit modelSelection.",
        retryable: false,
      };
    }).pipe(
      Effect.catch((error) => Effect.succeed(classifyLocalWorkerError(error))),
      Effect.catchDefect((defect) =>
        Effect.succeed({
          ok: false as const,
          code: "unknown_outcome" as const,
          message: describeAdapterError(defect),
          retryable: true,
        }),
      ),
    );
  };

const remoteWorkerDispatchAdapter =
  (input: {
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly peerForwarding: PeerForwarding.PeerForwarding["Service"] | undefined;
    readonly localMachineId: string;
    readonly switchId: string;
  }): BotHandoffService.WorkerDispatchAdapter =>
  (target) => {
    const { peerForwarding } = input;
    if (peerForwarding === undefined) {
      return Effect.succeed({
        ok: false,
        code: "capability_unavailable",
        message: `Cannot create a worker thread on ${target.targetEnvironmentId}: linked environments are unavailable on this server.`,
        retryable: true,
      });
    }
    const launchRequestId = stableWorkerCommandId(
      "bot-worker-launch",
      target.botId,
      target.dispatchId,
    );
    const sendRequestId = stableWorkerCommandId("bot-worker-send", target.botId, target.dispatchId);
    // PeerForwarding scopes every forwarded request id by the caller's request namespace. That
    // namespace is the provider session, which a rebuild replaces, so it is pinned to the bot's
    // dispatch here: the peer replays the thread this dispatch already created instead of making
    // a second one.
    const scope = {
      ...input.scope,
      requestNamespace: workerDispatchNamespace(target.botId),
    };
    const promptText = workerPromptText(target.payload);
    const title = workerTitle(promptText);
    const projectId = optionalTrimmed(target.projectId);
    const requestedWorkspaceStrategy = target.workspaceStrategy;
    const worktreeRequested =
      requestedWorkspaceStrategy?.type === "worktree" ||
      requestedWorkspaceStrategy?.type === "existing_worktree";
    if (projectId === null && worktreeRequested) {
      return Effect.succeed({
        ok: false,
        code: "target_rejected",
        message: "worktree isolation requires a bound or specified git project.",
      });
    }
    // Launch idle (no message), provision the target-side control/binding, then send the prompt:
    // the worker's first tool call must already be able to resolve its bot session on the target.
    const launchParams = {
      ...(projectId === null
        ? { scratch: true }
        : {
            projectId: ProjectId.make(projectId),
            workspaceStrategy: requestedWorkspaceStrategy ?? { type: "root" as const },
          }),
      ...(target.modelSelection === undefined ? {} : { modelSelection: target.modelSelection }),
      title,
      clientRequestId: launchRequestId,
    };
    const knownThreadId = target.workerThreadId;
    if (knownThreadId === null && target.modelSelection === undefined) {
      return Effect.succeed({
        ok: false as const,
        code: "target_rejected" as const,
        message:
          "Cannot launch a new worker on the linked environment without a model selection: the bound caller thread has no unique active run and this Bot has no configured Worker default. Set a Worker default model in Bot settings or pass an explicit modelSelection.",
        retryable: false,
      });
    }
    const promptFor =
      (threadId: ThreadId): BotHandoffService.WorkerDispatchDeferredOutcome["deferredPrompt"] =>
      (context) =>
        Effect.gen(function* () {
          const provisioned = yield* BotHomeAuthorityClient.provisionRemoteWorkerOnPeer({
            localMachineId: input.localMachineId,
            targetMachineId: target.targetEnvironmentId,
            botId: target.botId,
            epoch: context.botEpoch,
            switchId: input.switchId,
            threadId: String(threadId),
            bindingId: context.bindingId,
            controlVersion: context.controlVersion,
          }).pipe(Effect.result);
          if (Result.isFailure(provisioned)) {
            const error = provisioned.failure;
            return {
              ok: false as const,
              code:
                error.code === "no_peer_links" || error.code === "no_peer_link"
                  ? ("capability_unavailable" as const)
                  : ("target_rejected" as const),
              message: `Worker target ${target.targetEnvironmentId} could not be provisioned: ${error.reason}`,
              retryable: true,
            };
          }
          const sent = yield* peerForwarding.call(
            scope,
            OrchestratorToolkit.tools.t3_thread_send,
            target.targetEnvironmentId,
            {
              threadId,
              message: promptText.slice(0, 120_000),
              mode: "queue" as const,
              clientRequestId: sendRequestId,
            },
          );
          return {
            ok: true as const,
            acceptedCommandKey: forwardedWorkerCommandKey(scope, sendRequestId),
            runId: sent.runId === undefined ? null : String(sent.runId),
          };
        }).pipe(
          Effect.catch((error) => Effect.succeed(classifyRemoteWorkerError(error))),
          Effect.catchDefect((defect) =>
            Effect.succeed({
              ok: false as const,
              code: "unknown_outcome" as const,
              message: describeAdapterError(defect),
              retryable: true,
            }),
          ),
        );
    if (knownThreadId !== null) {
      return Effect.succeed({
        ok: true as const,
        threadId: knownThreadId,
        deferredPrompt: promptFor(knownThreadId),
      });
    }
    return Effect.gen(function* () {
      const launched = yield* peerForwarding.call(
        scope,
        ProjectToolkit.tools.t3_thread_launch,
        target.targetEnvironmentId,
        launchParams,
      );
      return {
        ok: true as const,
        threadId: launched.threadId,
        deferredPrompt: promptFor(launched.threadId),
      };
    }).pipe(
      Effect.catch((error) => Effect.succeed(classifyRemoteWorkerError(error))),
      Effect.catchDefect((defect) =>
        Effect.succeed({
          ok: false as const,
          code: "unknown_outcome" as const,
          message: describeAdapterError(defect),
          retryable: true,
        }),
      ),
    );
  };

const isOneOf = <T extends string>(values: readonly T[], value: string): value is T =>
  (values as readonly string[]).includes(value);

const BOT_OFFER_NON_OWNER_MESSAGE_PREFIXES = [
  "bot-automation-message:",
  "bot-connector-message:",
  "bot-group-turn-message:",
  "bot-look-around-message:",
  "bot-tidy-up-message:",
  "outbox-message:",
] as const;

interface OfferRunMessageLike {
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

const isOwnerDirectedOfferMessage = (message: OfferRunMessageLike | undefined): boolean => {
  if (message === undefined) return false;
  if (message.role !== "user" || message.createdBy !== "user") return false;
  if (message.scheduledTaskId !== undefined && message.scheduledTaskId !== null) {
    return false;
  }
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

const toMcpChatLocationView = (
  view: BotConversationService.BotChatLocationView,
): BotMcpChatView => ({
  chatId: view.chat.chatId,
  botId: view.chat.botId,
  kind: toChatKind(view.chat.kind),
  title: view.chat.title,
  status: toChatStatus(view.chat.status),
  parentChatId: view.chat.parentChatId,
  metadata: {
    ...view.chat.metadata,
    ...(view.threadId === null ? {} : { threadId: String(view.threadId) }),
    ...(view.environmentId === null ? {} : { environmentId: String(view.environmentId) }),
    ...(view.generation === null ? {} : { generation: view.generation }),
    ...(view.locationState === undefined ? {} : { locationState: view.locationState }),
  },
  environmentId: view.environmentId,
  threadId: view.threadId,
  ...(view.generation === null ? {} : { generation: view.generation }),
  ...(view.locationState === undefined ? {} : { locationState: view.locationState }),
  createdEpoch: view.chat.createdEpoch,
  createdAt: view.chat.createdAt,
  updatedAt: view.chat.updatedAt,
  archivedAt: view.chat.archivedAt,
  closedAt: view.chat.closedAt,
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
  ...(row.assignee_kind === undefined ? {} : { assigneeKind: row.assignee_kind }),
  ...(row.assignmentVersion === undefined ? {} : { assignmentVersion: row.assignmentVersion }),
  ...(row.handoffStatus === undefined ? {} : { handoffStatus: row.handoffStatus }),
  ...(row.handoffError === undefined ? {} : { handoffError: row.handoffError }),
  ...(row.legacyAliases === undefined ? {} : { legacyAliases: row.legacyAliases }),
});

const enrichItemRowWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  row: ItemRow,
): Effect.fn.Return<ItemRow, SqlError.SqlError> {
  const assigneeKind = row.assignee_kind === "owner" ? ("owner" as const) : ("bot" as const);
  const assignmentVersion = yield* getItemAssignmentVersionWithSql(sql, row.item_id);
  const handoff = yield* resolveItemHandoffStatusWithSql(
    sql,
    row.item_id,
    assigneeKind,
    assignmentVersion,
  );
  const legacyAliases = yield* listItemLegacyAliasesWithSql(sql, {
    item_id: row.item_id,
    bot_id: row.bot_id,
    number: Number(row.number),
  });
  return {
    ...row,
    assignee_kind: assigneeKind,
    created_by_bot_id: row.created_by_bot_id ?? row.bot_id,
    assignmentVersion,
    handoffStatus: handoff.status,
    handoffError: handoff.error,
    legacyAliases,
  };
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

const toAutomationView = (automation: BotRepository.AutomationRecord): BotMcpAutomationView => ({
  automationId: automation.automationId,
  botId: automation.botId,
  chatId: automation.chatId,
  kind: automation.kind,
  name: automation.name,
  description: automation.description,
  schedule: automation.schedule,
  timeZone: automation.timeZone,
  enabled: automation.enabled,
  status: toAutomationStatus(automation.status),
  eventSource: automation.eventSource,
  eventName: automation.eventName,
  config: automation.config,
  nextRunAt: automation.nextRunAt,
  lastRunAt: automation.lastRunAt,
  createdAt: automation.createdAt,
  updatedAt: automation.updatedAt,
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
    SELECT * FROM items
    WHERE item_id = ${itemId} AND bot_id = ${botId} AND assignee_kind = 'bot'
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) {
    return yield* invalidRequest(`Bot item "${itemId}" was not found for the bound bot.`);
  }
  return row;
});

interface WaitAccessRow extends WaitRow {
  readonly item_bot_id: string | null;
  readonly item_assignee_kind: string | null;
}

const waitAccessibleToBot = (row: WaitAccessRow, botId: string): boolean => {
  if (row.item_id === null) {
    return row.bot_id === botId;
  }
  return row.item_assignee_kind === "bot" && row.item_bot_id === botId;
};

const requireAccessibleWaitRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  waitId: string,
) {
  const rows = yield* sql<WaitAccessRow>`
    SELECT w.*, i.bot_id AS item_bot_id, i.assignee_kind AS item_assignee_kind
    FROM waits AS w
    LEFT JOIN items AS i ON i.item_id = w.item_id
    WHERE w.wait_id = ${waitId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined || !waitAccessibleToBot(row, botId)) {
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
): Effect.fn.Return<BotMcpWaitView, OrchestratorMcpFailure | SqlError.SqlError> {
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
  const requestedItemId = optionalTrimmed(input.itemId);
  if (requestedItemId !== null) yield* requireOwnedItemRow(sql, botId, requestedItemId);
  const kind = optionalTrimmed(input.kind) ?? "event";
  const metadataJson = serializeJson(input.metadata ?? {});
  const waitId = explicitWaitId ?? newId("wait");
  const existingRows = yield* sql<WaitRow>`
    SELECT * FROM waits WHERE wait_id = ${waitId} LIMIT 1
  `;
  const existing = existingRows[0];
  let itemId: string | null = requestedItemId;
  if (existing !== undefined) {
    if (existing.item_id === null) {
      if (existing.bot_id !== botId) {
        return yield* invalidRequest(`Bot wait "${waitId}" belongs to another bot.`);
      }
    } else {
      const existingItemRows = yield* sql<{
        readonly bot_id: string;
        readonly assignee_kind: string;
      }>`
        SELECT bot_id, assignee_kind FROM items WHERE item_id = ${existing.item_id} LIMIT 1
      `;
      const existingItem = existingItemRows[0];
      if (
        existingItem === undefined ||
        existingItem.assignee_kind !== "bot" ||
        existingItem.bot_id !== botId
      ) {
        return yield* invalidRequest(`Bot wait "${waitId}" belongs to another bot.`);
      }
      if (input.itemId === undefined) {
        itemId = existing.item_id;
      }
    }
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
      WHERE wait_id = ${waitId}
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
    readonly searchMemory: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotMemorySearchInput,
    ) => Effect.Effect<BotMemorySearchResult, OrchestratorMcpFailure>;
    readonly forgetMemory: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotMemoryForgetInput,
    ) => Effect.Effect<BotMemoryForgetResult, OrchestratorMcpFailure>;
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
    readonly reassignItem: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotItemReassignInput,
    ) => Effect.Effect<BotItemReassignResult, OrchestratorMcpFailure>;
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
    readonly pauseAutomation: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotAutomationPauseInput,
    ) => Effect.Effect<BotAutomationPauseResult, OrchestratorMcpFailure>;
    readonly manageWebhook: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotWebhookManageInput,
    ) => Effect.Effect<BotWebhookManageResult, OrchestratorMcpFailure>;
    readonly askOwner: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotAskOwnerInput,
    ) => Effect.Effect<BotAskOwnerResult, OrchestratorMcpFailure>;
    readonly dispatchWorker: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotWorkerDispatchInput,
    ) => Effect.Effect<BotWorkerDispatchResult, OrchestratorMcpFailure>;
    readonly listWorkerDispatches: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotWorkerListInput,
    ) => Effect.Effect<BotWorkerListResult, OrchestratorMcpFailure>;
    readonly reportWorker: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotWorkerReportInput,
    ) => Effect.Effect<BotWorkerReportResult, OrchestratorMcpFailure>;
    readonly listRooms: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotRoomListInput,
    ) => Effect.Effect<BotRoomListResult, OrchestratorMcpFailure>;
    readonly readRoom: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotRoomReadInput,
    ) => Effect.Effect<BotRoomReadResult, OrchestratorMcpFailure>;
    readonly postRoom: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotRoomPostInput,
    ) => Effect.Effect<BotRoomPostResult, OrchestratorMcpFailure>;
    readonly proposeBotOffer: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotOfferCreateInput,
    ) => Effect.Effect<BotOfferCreateResult, OrchestratorMcpFailure>;
    readonly suggest: (
      scope: McpInvocationContext.McpInvocationScope,
      input: BotSuggestInput,
    ) => Effect.Effect<BotSuggestResult, OrchestratorMcpFailure>;
    readonly executeTrustedHomeMcp: (
      input: BotHomeSnapshot.BotSwitchPeerHomeMcpInput,
    ) => Effect.Effect<BotHomeSnapshot.BotSwitchPeerHomeMcpResult>;
  }
>()("t3/bots/mcp/BotMcpService") {}

const makeBotMcpService = Effect.fn("BotMcpService.make")(function* (
  database: BotDatabase.BotDatabase["Service"],
  snapshot?: BotHomeSnapshot.BotHomeSnapshot["Service"] | undefined,
) {
  yield* database.transaction(ensureBotMcpSchema).pipe(Effect.orDie);

  // Maintenance restores replace the whole bot store; write tools fail fast instead of racing
  // the swap. Captured at construction and re-resolved per call for standalone harnesses.
  const maintenanceGateAtMake = yield* Effect.serviceOption(BotMaintenanceGate);
  const authorityLockAtMake = yield* Effect.serviceOption(
    BotCoordinatorSwitch.BotSwitchAuthorityLock,
  );
  const withSwitchAuthorityLock = Effect.fn("BotMcpService.withSwitchAuthorityLock")(function* <
    A,
    E,
    R,
  >(effect: Effect.Effect<A, E, R>) {
    const lock = Option.isSome(authorityLockAtMake)
      ? authorityLockAtMake
      : yield* Effect.serviceOption(BotCoordinatorSwitch.BotSwitchAuthorityLock);
    if (Option.isNone(lock)) return yield* effect;
    return yield* lock.value.withLock(effect);
  });
  const pullRequestWatchAtMake = yield* Effect.serviceOption(
    PullRequestWatchService.PullRequestWatchService,
  );
  const orchestratorAtMake = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  const resolvePullRequestWatchService = Effect.fnUntraced(function* () {
    if (Option.isSome(pullRequestWatchAtMake)) return pullRequestWatchAtMake.value;
    return Option.getOrUndefined(
      yield* Effect.serviceOption(PullRequestWatchService.PullRequestWatchService),
    );
  });
  const resolveOrchestrator = Effect.fnUntraced(function* () {
    if (Option.isSome(orchestratorAtMake)) return orchestratorAtMake.value;
    return Option.getOrUndefined(yield* Effect.serviceOption(Orchestrator.OrchestratorV2));
  });
  const withMaintenanceWrite = Effect.fn("BotMcpService.withMaintenanceWrite")(function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) {
    const gate = Option.isSome(maintenanceGateAtMake)
      ? maintenanceGateAtMake
      : yield* Effect.serviceOption(BotMaintenanceGate);
    if (Option.isNone(gate)) return yield* effect;
    return yield* gate.value.runWrite(
      effect,
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message:
            "Bot database maintenance restore is in progress (maintenance_restore_in_progress); retry after restore completes.",
        }),
    );
  });

  const conversationServiceAtMake = yield* Effect.serviceOption(
    BotConversationService.BotConversationService,
  );
  const resolveConversationService = Effect.fnUntraced(function* () {
    const provided = Option.isSome(conversationServiceAtMake)
      ? conversationServiceAtMake
      : yield* Effect.serviceOption(BotConversationService.BotConversationService);
    if (Option.isNone(provided)) {
      return yield* conversationServiceUnavailable();
    }
    return provided.value;
  });
  const repositoryAtMake = yield* Effect.serviceOption(BotRepository.BotRepository);
  const resolveRepository = Effect.fnUntraced(function* () {
    const provided = Option.isSome(repositoryAtMake)
      ? repositoryAtMake
      : yield* Effect.serviceOption(BotRepository.BotRepository);
    return Option.getOrUndefined(provided);
  });
  const threadLaunchAtMake = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
  const resolveThreadLaunch = Effect.fnUntraced(function* () {
    if (Option.isSome(threadLaunchAtMake)) return threadLaunchAtMake.value;
    return Option.getOrUndefined(
      yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService),
    );
  });
  const managedProjectFoldersAtMake = yield* Effect.serviceOption(
    ManagedProjectFolders.ManagedProjectFolders,
  );
  const resolveManagedProjectFolders = Effect.fnUntraced(function* () {
    if (Option.isSome(managedProjectFoldersAtMake)) return managedProjectFoldersAtMake.value;
    return Option.getOrUndefined(
      yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders),
    );
  });
  const threadManagementAtMake = yield* Effect.serviceOption(
    ThreadManagementService.ThreadManagementService,
  );
  const resolveThreadManagement = Effect.fnUntraced(function* () {
    if (Option.isSome(threadManagementAtMake)) return threadManagementAtMake.value;
    return Option.getOrUndefined(
      yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService),
    );
  });
  const providerRegistryAtMake = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const resolveProviderRegistry = Effect.fnUntraced(function* () {
    if (Option.isSome(providerRegistryAtMake)) return providerRegistryAtMake.value;
    return Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry));
  });
  const gitVcsDriverAtMake = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
  const resolveGitVcsDriver = Effect.fnUntraced(function* () {
    if (Option.isSome(gitVcsDriverAtMake)) return gitVcsDriverAtMake.value;
    return Option.getOrUndefined(yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver));
  });
  const projectServiceAtMake = yield* Effect.serviceOption(ProjectService.ProjectService);
  const resolveProjectService = Effect.fnUntraced(function* () {
    if (Option.isSome(projectServiceAtMake)) return projectServiceAtMake.value;
    return Option.getOrUndefined(yield* Effect.serviceOption(ProjectService.ProjectService));
  });
  const peerForwardingAtMake = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  const resolvePeerForwarding = Effect.fnUntraced(function* () {
    if (Option.isSome(peerForwardingAtMake)) return peerForwardingAtMake.value;
    return Option.getOrUndefined(yield* Effect.serviceOption(PeerForwarding.PeerForwarding));
  });

  let fallbackGroupService: BotGroupService.BotGroupService["Service"] | undefined;
  const resolveGroupService = Effect.fnUntraced(function* () {
    const provided = yield* Effect.serviceOption(BotGroupService.BotGroupService);
    if (Option.isSome(provided)) return provided.value;
    if (fallbackGroupService !== undefined) return fallbackGroupService;
    const layer = BotGroupService.layerWithOptions({}).pipe(
      Layer.provideMerge(Layer.succeed(BotDatabase.BotDatabase, database)),
    );
    const context = yield* Effect.scoped(Layer.build(layer));
    const service = Context.get(context, BotGroupService.BotGroupService);
    fallbackGroupService = service;
    return service;
  });

  const resolveCallerBinding = Effect.fn("BotMcpService.resolveCallerBinding")(function* (
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    return yield* database
      .transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) => resolveBindingWithSql(sql, scope, "read")),
      )
      .pipe(Effect.mapError(mapStorageFailure));
  });

  const withBot = <A, E extends OrchestratorMcpFailure | SqlError.SqlError>(
    scope: McpInvocationContext.McpInvocationScope,
    input: { readonly botId?: string | undefined; readonly expectedEpoch?: number | undefined },
    effect: (sql: SqlClient.SqlClient, binding: ResolvedBotBinding) => Effect.Effect<A, E>,
    options?: {
      readonly mode?: "read" | "write" | undefined;
      readonly access?: BotMcpBindingAccess | undefined;
    },
  ): Effect.Effect<A, OrchestratorMcpFailure> =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const binding = yield* resolveBindingWithSql(
            sql,
            scope,
            options?.mode ?? "read",
            options?.access,
          );
          yield* assertClaims(binding, input);
          yield* assertSessionModeAllows(options?.mode ?? "read", binding.sessionMode);
          return yield* effect(sql, binding);
        }),
      )
      .pipe(Effect.mapError(mapStorageFailure));

  const withBotWrite = <A, E extends OrchestratorMcpFailure | SqlError.SqlError>(
    scope: McpInvocationContext.McpInvocationScope,
    input: { readonly botId?: string | undefined; readonly expectedEpoch?: number | undefined },
    effect: (sql: SqlClient.SqlClient, binding: ResolvedBotBinding) => Effect.Effect<A, E>,
    options?: { readonly access?: BotMcpBindingAccess | undefined },
  ): Effect.Effect<A, OrchestratorMcpFailure> =>
    withBot(scope, input, effect, { mode: "write", access: options?.access });

  const unmigratedHomeFailure = (
    operation: BotHomeSnapshot.BotHomeMcpOperation,
    mode: "read" | "write",
    binding: ResolvedBotBinding,
  ) =>
    invalidRequest(
      mode === "write"
        ? `Bot ${binding.botId} has no recorded Home authority column in this bot store, so its Home files may only be written on the Home machine: ${operation} was not written here.`
        : `Bot ${binding.botId} has no recorded Home authority column in this bot store, so ${operation} cannot be safely answered here; use the Home machine after the store is migrated.`,
    );

  const forwardHomeMcp = Effect.fnUntraced(function* <A>(input: {
    readonly operation: BotHomeSnapshot.BotHomeMcpOperation;
    readonly mode: "read" | "write";
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly binding: ResolvedBotBinding;
    readonly authority: Extract<
      BotHomeAuthorityClient.RemoteHomePeerContext,
      { readonly kind: "remote" }
    >;
    readonly payload: unknown;
  }): Effect.fn.Return<A, OrchestratorMcpFailure> {
    const { operation, mode, scope, binding, authority, payload } = input;
    yield* assertBotMcpOperationRoleAllows(binding.roleKind, operation);
    const switchId =
      operation === "worker.report" && binding.roleKind === "work"
        ? (authority.activeSwitchId ?? "worker-report")
        : authority.activeSwitchId;
    if (switchId === null || switchId.trim().length === 0) {
      return yield* invalidRequest(
        `Bot ${binding.botId} has no switch authorizing its coordinator lease, so Home ${authority.homeMachineId} would refuse ${operation}.`,
      );
    }
    const result = yield* BotHomeAuthorityClient.forwardHomeMcpToHome({
      botId: binding.botId,
      operation,
      mode,
      roleKind: binding.roleKind,
      ...(binding.sessionMode === undefined || binding.sessionMode === ""
        ? {}
        : { sessionMode: binding.sessionMode }),
      ...(binding.bindingId.trim().length === 0 ? {} : { bindingId: binding.bindingId }),
      environmentId: String(binding.environmentId),
      threadId: String(binding.threadId),
      epoch: binding.epoch,
      switchId,
      callerNamespace: scope.requestNamespace,
      payload,
      localMachineId: String(binding.environmentId),
      homeMachineId: authority.homeMachineId,
    }).pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({
            code: peerErrorCodeToMcpCode(error.code),
            message: `Home machine ${authority.homeMachineId} could not complete ${operation}: ${error.reason}`,
          }),
      ),
    );
    if (!result.ok) {
      return yield* new OrchestratorMcpFailure({
        code: ORCHESTRATOR_MCP_FAILURE_CODES.has(result.code as OrchestratorMcpFailureCode)
          ? (result.code as OrchestratorMcpFailureCode)
          : "orchestration_error",
        message: result.message,
      });
    }
    return result.result as A;
  });

  const withHomeRoutedBotDetailed = Effect.fn("BotMcpService.withHomeRoutedBotDetailed")(function* <
    A,
    E extends OrchestratorMcpFailure | SqlError.SqlError,
  >(
    operation: BotHomeSnapshot.BotHomeMcpOperation,
    mode: "read" | "write",
    scope: McpInvocationContext.McpInvocationScope,
    input: { readonly botId?: string | undefined; readonly expectedEpoch?: number | undefined },
    runLocal: (sql: SqlClient.SqlClient, binding: ResolvedBotBinding) => Effect.Effect<A, E>,
    options?: { readonly access?: BotMcpBindingAccess | undefined },
  ): Effect.fn.Return<
    { readonly kind: "local"; readonly value: A } | { readonly kind: "remote"; readonly value: A },
    OrchestratorMcpFailure
  > {
    const outcome = yield* database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const binding = yield* resolveBindingWithSql(sql, scope, mode, options?.access);
          yield* assertClaims(binding, input);
          yield* assertSessionModeAllows(mode, binding.sessionMode);
          yield* assertBotMcpOperationRoleAllows(binding.roleKind, operation);
          const route = yield* BotHomeAuthorityClient.resolveRemoteHomePeerContext(sql, {
            botId: binding.botId,
            localMachineId: String(binding.environmentId),
          });
          if (route.kind === "unmigrated") {
            return yield* unmigratedHomeFailure(operation, mode, binding);
          }
          if (route.kind === "remote") {
            return { kind: "remote" as const, binding, authority: route };
          }
          return { kind: "local" as const, value: yield* runLocal(sql, binding) };
        }),
      )
      .pipe(Effect.mapError(mapStorageFailure));
    if (outcome.kind === "local") return { kind: "local" as const, value: outcome.value };
    const value = yield* forwardHomeMcp<A>({
      operation,
      mode,
      scope,
      binding: outcome.binding,
      authority: outcome.authority,
      payload: input,
    });
    return { kind: "remote" as const, value };
  });

  const withHomeRoutedBot = Effect.fn("BotMcpService.withHomeRoutedBot")(function* <
    A,
    E extends OrchestratorMcpFailure | SqlError.SqlError,
  >(
    operation: BotHomeSnapshot.BotHomeMcpOperation,
    mode: "read" | "write",
    scope: McpInvocationContext.McpInvocationScope,
    input: { readonly botId?: string | undefined; readonly expectedEpoch?: number | undefined },
    runLocal: (sql: SqlClient.SqlClient, binding: ResolvedBotBinding) => Effect.Effect<A, E>,
    options?: { readonly access?: BotMcpBindingAccess | undefined },
  ): Effect.fn.Return<A, OrchestratorMcpFailure> {
    const routed = yield* withHomeRoutedBotDetailed(
      operation,
      mode,
      scope,
      input,
      runLocal,
      options,
    );
    return routed.value;
  });

  const authorizeHomeRouted = (
    operation: BotHomeSnapshot.BotHomeMcpOperation,
    mode: "read" | "write",
    scope: McpInvocationContext.McpInvocationScope,
    input: { readonly botId?: string | undefined; readonly expectedEpoch?: number | undefined },
    access?: BotMcpBindingAccess,
  ): Effect.Effect<
    | { readonly kind: "local"; readonly binding: ResolvedBotBinding }
    | {
        readonly kind: "remote";
        readonly binding: ResolvedBotBinding;
        readonly authority: Extract<
          BotHomeAuthorityClient.RemoteHomePeerContext,
          { readonly kind: "remote" }
        >;
      },
    OrchestratorMcpFailure
  > =>
    database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const binding = yield* resolveBindingWithSql(sql, scope, mode, access);
          yield* assertClaims(binding, input);
          yield* assertSessionModeAllows(mode, binding.sessionMode);
          yield* assertBotMcpOperationRoleAllows(binding.roleKind, operation);
          const route = yield* BotHomeAuthorityClient.resolveRemoteHomePeerContext(sql, {
            botId: binding.botId,
            localMachineId: String(binding.environmentId),
          });
          if (route.kind === "unmigrated") {
            return yield* unmigratedHomeFailure(operation, mode, binding);
          }
          if (route.kind === "remote") {
            return { kind: "remote" as const, binding, authority: route };
          }
          return { kind: "local" as const, binding };
        }),
      )
      .pipe(Effect.mapError(mapStorageFailure));

  const resolveHandoffService = Effect.fnUntraced(function* () {
    const handoff = yield* Effect.serviceOption(BotHandoffService.BotHandoffService);
    if (Option.isNone(handoff)) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Bot worker dispatch is unavailable on this server.",
      });
    }
    return handoff.value;
  });

  // Production provides the one shared BotAutomationService into the toolkit. Standalone unit
  // tests that mount only the database still get the same rule module on that shared connection.
  let fallbackAutomationService: BotAutomationService.BotAutomationService["Service"] | undefined;
  const resolveAutomationService = Effect.fnUntraced(function* () {
    const provided = yield* Effect.serviceOption(BotAutomationService.BotAutomationService);
    if (Option.isSome(provided)) return provided.value;
    if (fallbackAutomationService !== undefined) return fallbackAutomationService;
    const repositoryLayer = BotRepository.layer.pipe(
      Layer.provideMerge(Layer.succeed(BotDatabase.BotDatabase, database)),
    );
    const baseDependencies = Layer.merge(
      repositoryLayer,
      Layer.succeed(
        Scheduler.Scheduler,
        Scheduler.Scheduler.of({
          register: Effect.fn("BotMcpService.silentScheduler.register")(() => Effect.void),
        }),
      ),
    );
    const dependencies =
      snapshot === undefined
        ? baseDependencies
        : Layer.merge(baseDependencies, Layer.succeed(BotHomeSnapshot.BotHomeSnapshot, snapshot));
    const context = yield* Effect.scoped(
      Layer.build(BotAutomationService.layerWithOptions({}).pipe(Layer.provideMerge(dependencies))),
    );
    const service = Context.get(context, BotAutomationService.BotAutomationService);
    fallbackAutomationService = service;
    return service;
  });

  // Webhook management shares the server's BotWebhookService so the URL and token lifecycle match
  // HTTP delivery. Standalone harnesses with only the database need a ServerSecretStore to build one.
  let fallbackWebhookService: BotWebhookService.BotWebhookService["Service"] | undefined;
  const resolveWebhookService = Effect.fnUntraced(function* () {
    const provided = yield* Effect.serviceOption(BotWebhookService.BotWebhookService);
    if (Option.isSome(provided)) return provided.value;
    if (fallbackWebhookService !== undefined) return fallbackWebhookService;
    const secretStore = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
    if (Option.isNone(secretStore)) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_unavailable",
        message: "Bot webhooks are unavailable on this server.",
      });
    }
    const dependencies = Layer.merge(
      Layer.succeed(BotDatabase.BotDatabase, database),
      Layer.succeed(ServerSecretStore.ServerSecretStore, secretStore.value),
    );
    const context = yield* Effect.scoped(
      Layer.build(BotWebhookService.layer.pipe(Layer.provideMerge(dependencies))),
    );
    const service = Context.get(context, BotWebhookService.BotWebhookService);
    fallbackWebhookService = service;
    return service;
  });

  const mapHandoffFailure = (
    error: BotHandoffService.BotHandoffServiceError,
  ): OrchestratorMcpFailure => {
    const message =
      "message" in error && typeof error.message === "string" && error.message.length > 0
        ? error.message
        : "Bot worker request failed.";
    switch (error._tag) {
      case "BotHandoffNotFoundError":
        return new OrchestratorMcpFailure({ code: "task_not_found", message });
      case "BotHandoffValidationError":
      case "BotHandoffConflictError":
      case "BotHandoffIdempotencyConflictError":
      case "BotHandoffFlowError":
        return new OrchestratorMcpFailure({ code: "invalid_request", message });
      case "BotHandoffCapabilityError":
        return new OrchestratorMcpFailure({
          code:
            error.code === "attachments_unsupported" || error.code === "capability_unavailable"
              ? "capability_denied"
              : error.code === "target_rejected"
                ? "invalid_request"
                : "orchestration_error",
          message,
        });
      default:
        return new OrchestratorMcpFailure({ code: "orchestration_error", message });
    }
  };

  const MEMORY_SEARCH_FILE_CHARS = BotMemorySearch.BOT_MEMORY_SEARCH_LIMITS.maxFileBytes;

  const searchMemoryWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotMemorySearchInput,
  ) {
    const state = yield* BotMemoryState.readBotMemoryState(sql, binding.botId);
    const maxFiles = BotMemorySearch.BOT_MEMORY_SEARCH_LIMITS.maxFiles;
    const rows = yield* sql<{
      readonly path: string;
      readonly content: string;
      readonly full_length: number;
    }>`
      SELECT
        path,
        substr(content, 1, ${MEMORY_SEARCH_FILE_CHARS}) AS content,
        length(content) AS full_length
      FROM bot_home_files
      WHERE bot_id = ${binding.botId}
        AND (path = 'MEMORY.md' OR path LIKE 'memory/%')
      ORDER BY CASE WHEN path = 'MEMORY.md' THEN 0 ELSE 1 END, path ASC
      LIMIT ${maxFiles + 1}
    `;
    const files = rows
      .filter((row) => BotMemorySearch.isSearchableMemoryPath(row.path))
      .map((row) => ({
        path: row.path,
        content: row.content,
        clipped: Number(row.full_length) > MEMORY_SEARCH_FILE_CHARS,
      }));
    const searched = BotMemorySearch.searchBotMemory({
      files: files.slice(0, maxFiles),
      query: input.query,
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      tombstones: state.forgotten,
      inventoryTruncated: rows.length > maxFiles || files.length > maxFiles,
    });
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      query: input.query,
      ...searched,
    } satisfies BotMemorySearchResult;
  });

  interface ForgetRevisionRow {
    readonly revision: number;
    readonly path: string;
    readonly content: string;
    readonly client_request_id: string | null;
  }

  const readCurrentMemoryFileWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    botId: string,
  ) {
    const rows = yield* sql<{
      readonly revision: number;
      readonly content: string;
    }>`
      SELECT revision, content
      FROM bot_home_files
      WHERE bot_id = ${botId} AND path = 'MEMORY.md'
      LIMIT 1
    `;
    return {
      revision: Number(rows[0]?.revision ?? 0),
      content: rows[0]?.content ?? null,
    };
  });

  const forgetMemoryWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotMemoryForgetInput,
  ) {
    const fact = input.fact.trim();
    if (fact.length === 0) {
      return yield* invalidRequest("fact must not be empty.");
    }
    const clientRequestId = optionalTrimmed(input.clientRequestId);
    if (input.clientRequestId !== undefined && clientRequestId === null) {
      return yield* invalidRequest("clientRequestId must not be empty.");
    }
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const nowMillis = DateTime.toEpochMillis(now);
    const digest = BotMemoryGuard.memoryFactDigest(fact);
    const state = yield* BotMemoryState.readBotMemoryState(sql, binding.botId);
    const currentMemory = () => readCurrentMemoryFileWithSql(sql, binding.botId);
    if (clientRequestId !== null) {
      const prefix = `${clientRequestId}:`;
      const existingRows = yield* sql<ForgetRevisionRow>`
        SELECT revision, path, content, client_request_id
        FROM bot_memory_revisions
        WHERE bot_id = ${binding.botId}
          AND client_request_id IS NOT NULL
          AND (
            client_request_id = ${clientRequestId}
            OR substr(client_request_id, 1, ${prefix.length}) = ${prefix}
          )
        ORDER BY revision ASC
      `;
      const tombstone = state.forgotten.find((entry) => entry.digest === digest);
      if (existingRows.length > 0) {
        if (tombstone?.requestId !== clientRequestId) {
          return yield* invalidRequest(
            `clientRequestId "${clientRequestId}" was already used for a different bot memory operation. Retry with a new clientRequestId.`,
          );
        }
        const files: BotMemoryForgetFile[] = existingRows.map((row) => ({
          path: row.path,
          revision: Number(row.revision),
          content: row.content,
        }));
        const primary = existingRows.find((row) => row.client_request_id === clientRequestId);
        if (primary !== undefined) {
          return {
            botId: binding.botId,
            epoch: binding.epoch,
            forgotten: true,
            alreadyForgotten: true,
            removed: 0,
            replayed: true,
            path: primary.path,
            revision: Number(primary.revision),
            content: primary.content,
            files,
          } satisfies BotMemoryForgetResult;
        }
        const current = yield* currentMemory();
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          forgotten: false,
          alreadyForgotten: true,
          removed: 0,
          replayed: true,
          path: "MEMORY.md",
          revision: current.revision,
          content: current.content,
          files: [],
        } satisfies BotMemoryForgetResult;
      }
      if (tombstone?.requestId === clientRequestId) {
        const current = yield* currentMemory();
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          forgotten: false,
          alreadyForgotten: true,
          removed: 0,
          replayed: true,
          path: "MEMORY.md",
          revision: current.revision,
          content: current.content,
          files: [],
        } satisfies BotMemoryForgetResult;
      }
    }
    const added = BotMemoryState.addMemoryTombstone(
      state,
      fact,
      nowMillis,
      clientRequestId ?? undefined,
    );
    const nextState = added.state;
    const rows = yield* sql<{
      readonly path: string;
      readonly content: string;
      readonly revision: number;
    }>`
      SELECT path, content, revision
      FROM bot_home_files
      WHERE bot_id = ${binding.botId}
        AND (path = 'MEMORY.md' OR path LIKE 'memory/%')
      ORDER BY CASE WHEN path = 'MEMORY.md' THEN 0 ELSE 1 END, path ASC
    `;
    const changed: Array<{
      readonly path: string;
      readonly content: string;
    }> = [];
    let removed = 0;
    for (const row of rows) {
      if (!BotMemorySearch.isSearchableMemoryPath(row.path)) continue;
      const filtered = BotMemoryGuard.filterForgottenLines(row.content, nextState.forgotten);
      if (filtered.removedCount > 0) {
        removed += filtered.removedCount;
        changed.push({ path: row.path, content: filtered.content });
      }
    }
    const files: BotMemoryForgetFile[] = [];
    if (changed.length > 0) {
      const nextRows = yield* sql<{ readonly revision: number }>`
        SELECT COALESCE(MAX(revision), 0) + 1 AS revision
        FROM bot_memory_revisions
        WHERE bot_id = ${binding.botId}
      `;
      let revision = Number(nextRows[0]?.revision ?? 1);
      for (const [index, file] of changed.entries()) {
        const requestKey =
          clientRequestId === null
            ? null
            : index === 0
              ? clientRequestId
              : `${clientRequestId}:${file.path}`;
        const fileDigest = memoryDigest(file.path, file.content);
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
            ${file.content},
            ${nowIso},
            ${file.path},
            ${fileDigest},
            ${requestKey},
            'write',
            NULL
          )
        `;
        yield* sql`
          INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
          VALUES (${binding.botId}, ${file.path}, ${file.content}, ${nowIso}, ${revision})
          ON CONFLICT(bot_id, path) DO UPDATE SET
            content = excluded.content,
            updated_at = excluded.updated_at,
            revision = excluded.revision
        `;
        files.push({ path: file.path, revision, content: file.content });
        revision += 1;
      }
    }
    yield* BotMemoryState.writeBotMemoryState(sql, binding.botId, nextState, nowIso);
    const primaryFile = files[0];
    const current = yield* currentMemory();
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      forgotten: removed > 0,
      alreadyForgotten: added.alreadyForgotten,
      removed,
      replayed: false,
      path: primaryFile?.path ?? "MEMORY.md",
      revision: primaryFile?.revision ?? current.revision,
      content: primaryFile?.content ?? current.content,
      files,
    } satisfies BotMemoryForgetResult;
  });

  const readMemoryWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotMemoryReadInput,
  ) {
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
    } satisfies BotMemoryReadResult;
  });

  const readLocalMemoryMirror = (binding: ResolvedBotBinding, input: BotMemoryReadInput) =>
    database
      .transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) => readMemoryWithSql(sql, binding, input)),
      )
      .pipe(Effect.mapError(mapStorageFailure));

  const readMemory = Effect.fn("BotMcpService.readMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryReadInput,
  ) {
    yield* validateMemoryPath(input.path);
    const route = yield* authorizeHomeRouted("memory.read", "read", scope, input, "worker");
    if (route.kind === "local") {
      return yield* readLocalMemoryMirror(route.binding, input);
    }
    const switchId = route.authority.activeSwitchId;
    if (switchId === null || switchId.trim().length === 0) {
      return yield* invalidRequest(
        `Bot ${route.binding.botId} has no switch authorizing its coordinator lease, so Home ${route.authority.homeMachineId} would refuse memory.read.`,
      );
    }
    const forwarded = yield* BotHomeAuthorityClient.forwardHomeMcpToHome({
      botId: route.binding.botId,
      operation: "memory.read",
      mode: "read",
      roleKind: route.binding.roleKind,
      ...(route.binding.sessionMode === undefined || route.binding.sessionMode === ""
        ? {}
        : { sessionMode: route.binding.sessionMode }),
      ...(route.binding.bindingId.trim().length === 0
        ? {}
        : { bindingId: route.binding.bindingId }),
      environmentId: String(route.binding.environmentId),
      threadId: String(route.binding.threadId),
      epoch: route.binding.epoch,
      switchId,
      callerNamespace: scope.requestNamespace,
      payload: { path: input.path },
      localMachineId: String(route.binding.environmentId),
      homeMachineId: route.authority.homeMachineId,
    }).pipe(Effect.result);
    if (Result.isFailure(forwarded)) {
      const error = forwarded.failure;
      yield* Effect.logWarning(
        "Bot memory read could not reach Home; answering from this machine's last mirror",
        {
          botId: route.binding.botId,
          path: input.path,
          homeMachineId: route.authority.homeMachineId,
          code: error.code,
          reason: error.reason,
        },
      );
      return yield* readLocalMemoryMirror(route.binding, input);
    }
    const response = forwarded.success;
    if (!response.ok) {
      return yield* new OrchestratorMcpFailure({
        code: ORCHESTRATOR_MCP_FAILURE_CODES.has(response.code as OrchestratorMcpFailureCode)
          ? (response.code as OrchestratorMcpFailureCode)
          : "orchestration_error",
        message: response.message,
      });
    }
    const authoritative = response.result as BotMemoryReadResult;
    if (authoritative.content !== null && authoritative.revision > 0) {
      const updatedAt = authoritative.updatedAt ?? DateTime.formatIso(yield* DateTime.now);
      yield* database
        .transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            upsertMonotonicHomeFileMirror(sql, {
              botId: route.binding.botId,
              path: input.path,
              content: authoritative.content!,
              updatedAt,
              revision: authoritative.revision,
            }),
          ),
        )
        .pipe(Effect.ignore);
      yield* syncSnapshotFile(
        database,
        snapshot,
        route.binding.botId,
        input.path,
        authoritative.content,
        authoritative.revision,
      );
    }
    return {
      botId: route.binding.botId,
      path: input.path,
      revision: authoritative.revision,
      content: authoritative.content,
      updatedAt: authoritative.updatedAt ?? null,
      epoch: route.binding.epoch,
    } satisfies BotMemoryReadResult;
  });

  const assertMemoryWriteAllowedWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: BotSessionBinding,
    input: {
      readonly path: string;
      readonly beforeContent: string;
      readonly content: string;
    },
  ) {
    const state = yield* BotMemoryState.readBotMemoryState(sql, binding.botId);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const guarded = BotMemoryWriteGuard.checkBotMemoryWrite({
      path: input.path,
      beforeContent: input.beforeContent,
      content: input.content,
      state,
      now,
      sourceKind: "agent",
    });
    if (!guarded.allowed) {
      return yield* invalidRequest(guarded.violation.detail);
    }
  });

  const writeMemoryLocallyWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: BotSessionBinding,
    input: BotMemoryWriteInput,
  ) {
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
    const fileRows = yield* sql<{ readonly revision: number; readonly content: string }>`
      SELECT revision, content
      FROM bot_home_files
      WHERE bot_id = ${binding.botId} AND path = ${input.path}
      LIMIT 1
    `;
    const currentVersion = fileRows[0]?.revision ?? 0;
    // `baseVersion` is required on every path, local included: an unchecked write could overwrite
    // a newer revision a person already saw.
    if (input.baseVersion !== currentVersion) {
      return yield* invalidRequest(
        `Version conflict for "${input.path}": baseVersion ${input.baseVersion} is stale; the latest revision is ${currentVersion}. Read it again and retry with a new clientRequestId.`,
      );
    }
    yield* assertMemoryWriteAllowedWithSql(sql, binding, {
      path: input.path,
      beforeContent: fileRows[0]?.content ?? "",
      content: input.content,
    });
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
  });

  /**
   * Sends one durable write intent to H and records what H answered. H is the only writer, so the
   * result of this call is either H's committed revision or a failure: an unreachable Home leaves
   * the intent `pending` (recoverable) and is never reported as a successful write.
   */
  const deliverHomeWriteIntent = Effect.fn("BotMcpService.deliverHomeWriteIntent")(
    function* (input: {
      readonly intent: BotHomeWriteIntent.BotHomeWriteIntent;
      readonly homeMachineId: string;
      readonly executionEpoch: number;
      readonly switchId: string;
      readonly localMachineId: string;
      readonly bindingEpoch: number;
    }) {
      const fail = (message: string) =>
        new OrchestratorMcpFailure({ code: "orchestration_error", message });
      const result = yield* BotHomeWriteIntentDelivery.deliverHomeWriteIntentAttempt({
        database,
        intent: input.intent,
        homeMachineId: input.homeMachineId,
        executionEpoch: input.executionEpoch,
        switchId: input.switchId,
        localMachineId: input.localMachineId,
      }).pipe(Effect.mapError(mapStorageFailure));

      if (result.status === "committed") {
        return {
          botId: input.intent.botId,
          path: input.intent.path,
          revision: result.revision,
          content: input.intent.content,
          createdAt: DateTime.formatIso(yield* DateTime.now),
          epoch: input.bindingEpoch,
          replayed: result.replayed,
        } satisfies BotMemoryWriteResult;
      }
      if (result.status === "conflict") {
        if (result.currentContent !== undefined) {
          const currentRevision = result.currentRevision ?? result.currentVersion;
          const updatedAt = DateTime.formatIso(yield* DateTime.now);
          yield* database
            .transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                upsertMonotonicHomeFileMirror(sql, {
                  botId: input.intent.botId,
                  path: input.intent.path,
                  content: result.currentContent!,
                  updatedAt,
                  revision: currentRevision,
                }),
              ),
            )
            .pipe(Effect.ignore);
          yield* syncSnapshotFile(
            database,
            snapshot,
            input.intent.botId,
            input.intent.path,
            result.currentContent,
            currentRevision,
          ).pipe(Effect.ignore);
        }
        return yield* invalidRequest(result.conflictReason);
      }
      if (result.status === "rejected") {
        return yield* fail(
          `Home machine ${input.homeMachineId} refused the write to "${input.intent.path}": ${result.lastError}`,
        );
      }
      if (result.cause === "no_peer_links") {
        return yield* fail(
          `Home machine ${input.homeMachineId} cannot be reached: this server has no peer link service. The write to "${input.intent.path}" was NOT applied; it is kept as a recoverable intent (${input.intent.clientRequestId}).`,
        );
      }
      if (result.cause === "no_peer_link") {
        return yield* fail(
          `Home machine ${input.homeMachineId} cannot be reached on any peer link. The write to "${input.intent.path}" was NOT applied; it is kept as a recoverable intent (${input.intent.clientRequestId}).`,
        );
      }
      if (result.cause === "transport") {
        return yield* fail(
          `Home machine ${input.homeMachineId} is unreachable (${result.detail}). The write to "${input.intent.path}" was NOT applied; it is kept as a recoverable intent (${input.intent.clientRequestId}).`,
        );
      }
      return yield* fail(result.lastError);
    },
  );

  const writeMemory = Effect.fn("BotMcpService.writeMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryWriteInput,
  ) {
    yield* validateMemoryPath(input.path);
    const prepared = yield* withBotWrite(scope, input, (sql, binding) =>
      Effect.gen(function* () {
        const authority = yield* BotHomeWriteIntentDelivery.readHomeAuthorityWithSql(sql, {
          botId: binding.botId,
          localMachineId: binding.environmentId,
        });
        // An un-migrated store cannot prove this machine is Home, and the shared guard refuses
        // the local write; say so here instead of minting a revision on an executing machine.
        if (authority !== null && authority.unmigrated) {
          return yield* invalidRequest(
            `Bot ${binding.botId} has no recorded Home authority column in this bot store, so its Home files may only be written on the Home machine: ${input.path} was not written here.`,
          );
        }
        const homeMachineId =
          authority !== null &&
          authority.homeMachineId !== null &&
          authority.homeMachineId !== binding.environmentId
            ? authority.homeMachineId
            : null;
        if (homeMachineId === null) {
          const written = yield* writeMemoryLocallyWithSql(sql, binding, input);
          return { kind: "local" as const, written, binding };
        }
        const mirrorRows = yield* sql<{ readonly content: string }>`
          SELECT content
          FROM bot_home_files
          WHERE bot_id = ${binding.botId} AND path = ${input.path}
          LIMIT 1
        `;
        yield* assertMemoryWriteAllowedWithSql(sql, binding, {
          path: input.path,
          beforeContent: mirrorRows[0]?.content ?? "",
          content: input.content,
        });
        // This machine executes for a Home on another machine: H is the only writer, so the model's
        // read-only snapshot never becomes authoritative here. A write is a structured intent that
        // names the exact baseVersion it read; without one there is nothing H could check.
        if (input.baseVersion === undefined) {
          return yield* invalidRequest(
            `baseVersion is required to write "${input.path}" on the machine that executes a moved bot: read the file first and pass the revision you read.`,
          );
        }
        if (authority?.activeSwitchId === null || authority?.activeSwitchId === undefined) {
          return yield* invalidRequest(
            `Bot ${binding.botId} has no switch authorizing its coordinator lease, so Home ${homeMachineId} would refuse the write.`,
          );
        }
        const intent = yield* BotHomeWriteIntent.recordBotHomeWriteIntent(sql, {
          botId: binding.botId,
          path: input.path,
          baseVersion: input.baseVersion,
          content: input.content,
          clientRequestId: input.clientRequestId,
          executionEnvironmentId: binding.environmentId,
          executionEpoch: authority.activeEpoch > 0 ? authority.activeEpoch : binding.epoch,
          source: "mcp",
        }).pipe(
          Effect.mapError((cause) =>
            isBotHomeWriteIntentError(cause)
              ? new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message })
              : cause,
          ),
        );
        return {
          kind: "intent" as const,
          intent,
          homeMachineId,
          executionEpoch: authority!.activeEpoch > 0 ? authority!.activeEpoch : binding.epoch,
          switchId: authority!.activeSwitchId,
          binding,
        };
      }),
    );
    if (prepared.kind === "local") {
      // Sync on replays too: it is a no-op when the blob is already stored, and it heals a
      // previous sync that failed after the memory row committed.
      yield* syncSnapshotFile(
        database,
        snapshot,
        prepared.written.botId,
        prepared.written.path,
        prepared.written.content,
        prepared.written.revision,
      );
      return prepared.written;
    }
    if (prepared.intent.status === "committed" && prepared.intent.committedRevision !== null) {
      return {
        botId: prepared.intent.botId,
        path: prepared.intent.path,
        revision: prepared.intent.committedRevision,
        content: prepared.intent.content,
        createdAt: prepared.intent.committedAt ?? prepared.intent.updatedAt,
        epoch: prepared.binding.epoch,
        replayed: true,
      } satisfies BotMemoryWriteResult;
    }
    if (prepared.intent.status === "conflict") {
      return yield* invalidRequest(
        prepared.intent.conflictReason ??
          `Version conflict for "${prepared.intent.path}": read it again and retry with a new clientRequestId.`,
      );
    }
    if (prepared.intent.status === "rejected") {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `Home refused the write to "${prepared.intent.path}": ${prepared.intent.lastError ?? "rejected"}`,
      });
    }
    const written = yield* deliverHomeWriteIntent({
      intent: prepared.intent,
      homeMachineId: prepared.homeMachineId,
      executionEpoch: prepared.executionEpoch,
      switchId: prepared.switchId,
      localMachineId: prepared.binding.environmentId,
      bindingEpoch: prepared.binding.epoch,
    });
    yield* syncSnapshotFile(
      database,
      snapshot,
      written.botId,
      written.path,
      written.content,
      written.revision,
    );
    return written;
  });

  const undoMemoryWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotMemoryUndoInput,
  ) {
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
    const state = yield* BotMemoryState.readBotMemoryState(sql, binding.botId);
    const cleared = BotMemoryState.clearBotMemoryProtectionForRestoredContent(
      state,
      target.content,
    );
    if (cleared.clearedTombstones > 0 || cleared.clearedTidyUpRemovals > 0) {
      yield* BotMemoryState.writeBotMemoryState(sql, binding.botId, cleared.state, createdAt);
    }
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
  });

  const syncUndoSnapshotIfCurrent = Effect.fnUntraced(function* (undone: BotMemoryUndoResult) {
    const rows = yield* database
      .transaction(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{ readonly revision: number; readonly content: string }>`
            SELECT revision, content
            FROM bot_home_files
            WHERE bot_id = ${undone.botId} AND path = ${undone.path}
            LIMIT 1
          `,
        ),
      )
      .pipe(Effect.mapError(mapStorageFailure));
    const current = rows[0];
    if (
      current === undefined ||
      Number(current.revision) !== Number(undone.revision) ||
      current.content !== undone.content
    ) {
      return;
    }
    yield* syncSnapshotFile(
      database,
      snapshot,
      undone.botId,
      undone.path,
      undone.content,
      Number(undone.revision),
    );
  });

  const undoMemory = Effect.fn("BotMcpService.undoMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryUndoInput,
  ) {
    const routed = yield* withHomeRoutedBotDetailed(
      "memory.undo",
      "write",
      scope,
      input,
      (sql, binding) => undoMemoryWithSql(sql, binding, input),
    );
    const undone = routed.value;
    if (routed.kind === "local") {
      // Local undo already wrote bot_home_files atomically inside undoMemoryWithSql. Only sync
      // the snapshot when this undo is still the file's current revision, so replaying an old
      // undo after a newer write never rolls the snapshot back.
      yield* syncUndoSnapshotIfCurrent(undone);
      return undone;
    }
    // Remote undo mirrors Home's content/revision forward-only, and lifts the local mirror's
    // tombstones and tidy-up guards for restored content just as Home's authorized undo did.
    yield* database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
            VALUES (
              ${undone.botId}, ${undone.path}, ${undone.content},
              ${undone.createdAt}, ${undone.revision}
            )
            ON CONFLICT(bot_id, path) DO UPDATE SET
              content = excluded.content,
              updated_at = excluded.updated_at,
              revision = excluded.revision
            WHERE excluded.revision > bot_home_files.revision
          `;
          const state = yield* BotMemoryState.readBotMemoryState(sql, undone.botId);
          const cleared = BotMemoryState.clearBotMemoryProtectionForRestoredContent(
            state,
            undone.content,
          );
          if (cleared.clearedTombstones > 0 || cleared.clearedTidyUpRemovals > 0) {
            yield* BotMemoryState.writeBotMemoryState(
              sql,
              undone.botId,
              cleared.state,
              undone.createdAt,
            );
          }
        }),
      )
      .pipe(Effect.mapError(mapStorageFailure));
    yield* syncUndoSnapshotIfCurrent(undone);
    return undone;
  });

  const searchMemory = Effect.fn("BotMcpService.searchMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemorySearchInput,
  ) {
    const query = input.query.trim();
    if (query.length === 0) {
      return yield* invalidRequest("query must not be empty.");
    }
    if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1)) {
      return yield* invalidRequest("limit must be a positive integer.");
    }
    return yield* withHomeRoutedBot("memory.search", "read", scope, input, (sql, binding) =>
      searchMemoryWithSql(sql, binding, { ...input, query }),
    );
  });

  const forgetMemory = Effect.fn("BotMcpService.forgetMemory")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotMemoryForgetInput,
  ) {
    const routed = yield* withHomeRoutedBotDetailed(
      "memory.forget",
      "write",
      scope,
      input,
      (sql, binding) => forgetMemoryWithSql(sql, binding, input),
    );
    if (routed.kind === "local") {
      for (const file of routed.value.files) {
        yield* syncSnapshotFile(
          database,
          snapshot,
          routed.value.botId,
          file.path,
          file.content,
          file.revision,
        );
      }
      return routed.value;
    }
    const result = routed.value;
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const nowMillis = DateTime.toEpochMillis(now);
    if (result.files.length > 0) {
      yield* database
        .transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            Effect.forEach(
              result.files,
              (file) =>
                sql`
                INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
                VALUES (
                  ${result.botId}, ${file.path}, ${file.content},
                  ${nowIso}, ${file.revision}
                )
                ON CONFLICT(bot_id, path) DO UPDATE SET
                  content = excluded.content,
                  updated_at = excluded.updated_at,
                  revision = excluded.revision
                WHERE excluded.revision > bot_home_files.revision
              `,
            ),
          ),
        )
        .pipe(Effect.ignore);
      for (const file of result.files) {
        yield* syncSnapshotFile(
          database,
          snapshot,
          result.botId,
          file.path,
          file.content,
          file.revision,
        ).pipe(Effect.ignore);
      }
    }
    yield* database
      .transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const state = yield* BotMemoryState.readBotMemoryState(sql, result.botId);
            const added = BotMemoryState.addMemoryTombstone(
              state,
              input.fact,
              nowMillis,
              optionalTrimmed(input.clientRequestId) ?? undefined,
            );
            yield* BotMemoryState.writeBotMemoryState(sql, result.botId, added.state, nowIso);
          }),
        ),
      )
      .pipe(Effect.ignore);
    return result;
  });

  const listChatsWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotChatListInput,
  ) {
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
  });

  const listChats = Effect.fn("BotMcpService.listChats")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotChatListInput,
  ) {
    return yield* withHomeRoutedBot(
      "chat.list",
      "read",
      scope,
      input,
      (sql, binding) => listChatsWithSql(sql, binding, input),
      { access: "worker" },
    );
  });

  const openChatWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotChatOpenInput,
  ) {
    const kind = input.kind ?? "side";
    const explicitChatId = optionalTrimmed(input.chatId);
    if (input.chatId !== undefined && explicitChatId === null) {
      return yield* invalidRequest("chatId must not be empty.");
    }
    const conversation = yield* resolveConversationService();
    const readOpenHome = () =>
      conversation.listChatsWithLocations(binding.botId, { kind: "home", status: "open" }).pipe(
        Effect.map((views) => views.at(-1)),
        Effect.mapError(mapConversationFailure),
      );
    const readChat = (chatId: string) =>
      conversation
        .getChatView(chatId)
        .pipe(
          Effect.catchTags({ BotNotFoundError: () => Effect.undefined }),
          Effect.mapError(mapConversationFailure),
        );

    if (kind === "home") {
      const openHome = yield* readOpenHome();
      if (openHome !== undefined) {
        const view = yield* conversation
          .openHomeChat(binding.botId)
          .pipe(Effect.mapError(mapConversationFailure));
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          chat: toMcpChatLocationView(view),
          created: false,
        } satisfies BotChatOpenResult;
      }
      if (explicitChatId !== null) {
        const duplicate = yield* readChat(explicitChatId);
        if (duplicate !== undefined) {
          return yield* invalidRequest(`Bot chat "${explicitChatId}" already exists.`);
        }
      }
      const needsCustomHome =
        explicitChatId !== null || input.title !== undefined || input.metadata !== undefined;
      if (needsCustomHome) {
        const repository = yield* resolveRepository();
        if (repository !== undefined) {
          const customHomeMetadata = BotConversationService.withExplicitChatModelSelectionMetadata(
            input.metadata,
          );
          const created = yield* repository
            .createChat({
              botId: binding.botId,
              kind: "home",
              ...(explicitChatId === null ? {} : { chatId: explicitChatId }),
              title: optionalTrimmed(input.title) ?? "Home",
              ...(customHomeMetadata === undefined ? {} : { metadata: customHomeMetadata }),
            })
            .pipe(Effect.mapError(mapConversationFailure));
          const view = yield* conversation
            .ensureChatReady(binding.botId, created.chatId)
            .pipe(Effect.mapError(mapConversationFailure));
          return {
            botId: binding.botId,
            epoch: binding.epoch,
            chat: toMcpChatLocationView(view),
            created: true,
          } satisfies BotChatOpenResult;
        }
      }
      const view = yield* conversation
        .openHomeChat(binding.botId)
        .pipe(Effect.mapError(mapConversationFailure));
      return {
        botId: binding.botId,
        epoch: binding.epoch,
        chat: toMcpChatLocationView(view),
        created: true,
      } satisfies BotChatOpenResult;
    }

    const title = optionalTrimmed(input.title) ?? "Side chat";
    if (explicitChatId !== null) {
      const existing = yield* readChat(explicitChatId);
      if (existing !== undefined) {
        const openHome = yield* readOpenHome();
        const homeChatId = openHome?.chat.chatId ?? null;
        if (
          existing.chat.botId !== binding.botId ||
          existing.chat.kind !== "side" ||
          existing.chat.parentChatId !== homeChatId
        ) {
          return yield* invalidRequest(`Bot chat "${explicitChatId}" already exists.`);
        }
        const view = yield* conversation
          .ensureChatReady(binding.botId, existing.chat.chatId)
          .pipe(Effect.mapError(mapConversationFailure));
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          chat: toMcpChatLocationView(view),
          created: false,
        } satisfies BotChatOpenResult;
      }
    }
    if (explicitChatId !== null || input.metadata !== undefined) {
      const repository = yield* resolveRepository();
      if (repository !== undefined) {
        const openHome = yield* readOpenHome();
        const homeChatId =
          openHome?.chat.chatId ??
          (yield* conversation
            .openHomeChat(binding.botId)
            .pipe(Effect.mapError(mapConversationFailure))).chat.chatId;
        const created = yield* repository
          .createChat({
            botId: binding.botId,
            kind: "side",
            ...(explicitChatId === null ? {} : { chatId: explicitChatId }),
            title,
            parentChatId: homeChatId,
            metadata: { ...input.metadata, parentChatId: homeChatId },
          })
          .pipe(Effect.mapError(mapConversationFailure));
        const view = yield* conversation
          .ensureChatReady(binding.botId, created.chatId)
          .pipe(Effect.mapError(mapConversationFailure));
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          chat: toMcpChatLocationView(view),
          created: true,
        } satisfies BotChatOpenResult;
      }
    }
    const view = yield* conversation
      .openSideChat({ botId: binding.botId, title })
      .pipe(Effect.mapError(mapConversationFailure));
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      chat: toMcpChatLocationView(view),
      created: true,
    } satisfies BotChatOpenResult;
  });

  const openChat = Effect.fn("BotMcpService.openChat")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotChatOpenInput,
  ) {
    const route = yield* authorizeHomeRouted("chat.open", "write", scope, input);
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotChatOpenResult>({
        operation: "chat.open",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* openChatWithBinding(route.binding, input);
  });

  const resetChatWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotChatResetInput,
  ) {
    const explicitChatId = optionalTrimmed(input.chatId);
    if (input.chatId !== undefined && explicitChatId === null) {
      return yield* invalidRequest("chatId must not be empty.");
    }
    const conversation = yield* resolveConversationService();
    const resetInput = {
      botId: binding.botId,
      ...(explicitChatId === null ? {} : { chatId: explicitChatId }),
      ...(input.title === undefined || input.title === null ? {} : { title: input.title }),
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    };
    const reset = yield* conversation
      .resetHomeChat(resetInput)
      .pipe(Effect.mapError(mapConversationFailure));
    const archivedChat =
      reset.archivedChat === null ? null : toMcpChatLocationView(reset.archivedChat);
    const homeChatView = toMcpChatLocationView(reset.homeChat);
    const previousChatId = reset.archivedChat?.chat.chatId;
    const homeChat =
      previousChatId === undefined
        ? homeChatView
        : {
            ...homeChatView,
            metadata: { ...homeChatView.metadata, previousChatId },
          };
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      archivedChat,
      homeChat,
      previousChatId: previousChatId ?? null,
      chat: homeChat,
    } satisfies BotChatResetResult;
  });

  const resetChat = Effect.fn("BotMcpService.resetChat")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotChatResetInput,
  ) {
    const route = yield* authorizeHomeRouted("chat.reset", "write", scope, input);
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotChatResetResult>({
        operation: "chat.reset",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* resetChatWithBinding(route.binding, input);
  });

  const ROOM_MESSAGE_TEXT_MAX_CHARS = 4_000;
  const truncateRoomMessageText = (
    text: string,
  ): { readonly text: string; readonly truncated: boolean } => {
    if (text.length <= ROOM_MESSAGE_TEXT_MAX_CHARS) return { text, truncated: false };
    let end = ROOM_MESSAGE_TEXT_MAX_CHARS;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    return { text: text.slice(0, end), truncated: true };
  };

  const mapRoomFailure = (error: BotGroupService.BotGroupServiceError): OrchestratorMcpFailure => {
    switch (error._tag) {
      case "BotGroupNotFoundError":
        return new OrchestratorMcpFailure({
          code: "capability_unavailable",
          message: `Room ${error.groupId} is not available in the bot's Home room store on this machine. Rooms hosted on another machine have no trusted room-store peer transport in this release, so the request failed closed.`,
        });
      case "BotGroupMemberLeftError":
        return new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Bot ${error.botId} is not an active member of room ${error.groupId} on the bound machine.`,
        });
      case "BotGroupThreadNotFoundError":
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Topic ${error.threadId} does not exist in room ${error.groupId}; room tools never create topics implicitly.`,
        });
      case "BotGroupClientRequestConflictError":
        return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
      case "BotGroupAmbiguousMemberError":
        return new OrchestratorMcpFailure({ code: "capability_denied", message: error.message });
      case "BotGroupInvalidInputError":
      case "BotGroupValidationError":
        return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
      default:
        return new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
    }
  };

  const mapRoomMemberView = (member: BotGroupService.BotRoomMemberSummary): BotRoomMemberView => ({
    botId: member.botId,
    handle: member.handle,
    machineId: member.machineId,
    mentionKey: member.mentionKey,
    available: member.available,
  });

  const mapRoomTopicView = (thread: BotGroupService.BotGroupThreadRecord): BotRoomTopicView => ({
    threadId: thread.id,
    title: thread.title,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  });

  const mapRoomSummaryView = (room: BotGroupService.BotRoomSummaryRecord): BotRoomView => ({
    groupId: room.group.id,
    name: room.group.name,
    scope: room.group.scope,
    replyMode: room.group.replyMode,
    hostMachineId: room.hostMachineId,
    self: mapRoomMemberView(room.self),
    members: room.members.map(mapRoomMemberView),
    membersTruncated: room.membersTruncated,
    topics: room.topics.map(mapRoomTopicView),
    topicsTruncated: room.topicsTruncated,
    createdAt: room.group.createdAt,
    updatedAt: room.group.updatedAt,
  });

  const handleForRoomSender = (
    members: ReadonlyArray<BotGroupService.BotRoomMemberSummary>,
    senderBotId: string | null,
    senderMachineId?: string | null | undefined,
  ): string | null => {
    if (senderBotId === null) return null;
    const matches = members.filter(
      (member) =>
        member.botId === senderBotId &&
        (senderMachineId === undefined ||
          senderMachineId === null ||
          member.machineId === senderMachineId),
    );
    return matches.length === 1 ? matches[0]!.handle : null;
  };

  const mapRoomMessageView = (
    message: BotGroupService.BotGroupMessageRecord,
    fallbackThreadId: string,
    senderHandle: string | null,
  ): BotRoomMessageView => {
    const bounded = truncateRoomMessageText(message.text);
    return {
      messageId: message.id,
      groupId: message.groupId,
      threadId: message.threadId ?? fallbackThreadId,
      sequence: message.sequence,
      senderKind: message.senderKind,
      senderBotId: message.senderBotId,
      senderHandle,
      text: bounded.text,
      textTruncated: bounded.truncated,
      scope: message.scope,
      mentions: message.mentions,
      mentionedAll: message.mentionedAll,
      targets: message.targets,
      loopStopped: message.loopStopped,
      hopDepth: message.hopDepth,
      nextHopDepth: message.nextHopDepth,
      createdAt: message.createdAt,
    };
  };

  const chatIdFromBindingId = (bindingId: string): string | null => {
    const match = /^chat:(.+):g([1-9]\d*)$/.exec(bindingId);
    return match?.[1] ?? null;
  };

  interface BoundChatRowForRoom {
    readonly chatId: string;
    readonly kind: string;
    readonly status: string;
    readonly metadata: Readonly<Record<string, unknown>>;
  }

  const readBoundChatForRoomWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
  ) {
    const chatId = chatIdFromBindingId(binding.bindingId);
    if (chatId === null || !(yield* tableExistsWithSql(sql, "chats"))) return null;
    const rows = yield* sql<{
      readonly kind: string;
      readonly status: string;
      readonly metadata_json: string;
    }>`
      SELECT kind, status, metadata_json
      FROM chats
      WHERE chat_id = ${chatId} AND bot_id = ${binding.botId}
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) return null;
    return {
      chatId,
      kind: row.kind,
      status: row.status,
      metadata: parseJsonObject(row.metadata_json),
    } satisfies BoundChatRowForRoom;
  });

  const isCurrentOpenHomeChatWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    chatId: string,
  ) {
    const rows = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id
      FROM chats
      WHERE bot_id = ${binding.botId} AND kind = 'home' AND status = 'open'
      ORDER BY updated_at DESC, chat_id DESC
      LIMIT 1
    `;
    return rows[0]?.chat_id === chatId;
  });

  const roomPostChatFailure = (
    bound: BoundChatRowForRoom | null,
    currentHome: boolean,
    input: BotRoomPostInput,
  ): OrchestratorMcpFailure | null => {
    if (bound === null) {
      return new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "bot_room_post requires an owner-directed private Home chat run, but this session is not bound to a Home chat; no room message was posted.",
      });
    }
    if (bound.kind === "group") {
      const groupId =
        typeof bound.metadata["groupId"] === "string" ? bound.metadata["groupId"] : "";
      const groupThreadId =
        typeof bound.metadata["groupThreadId"] === "string" ? bound.metadata["groupThreadId"] : "";
      if (groupId === input.groupId && groupThreadId === input.threadId) {
        return new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "You were woken in this room topic. Reply normally in your final message so the room turn records it once; bot_room_post never duplicates an in-room reply.",
        });
      }
      return new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "bot_room_post is only allowed from an owner-directed private Home run, not from a group room turn. Reply normally in the room topic where you were woken.",
      });
    }
    const proactive =
      bound.metadata["proactiveKind"] !== undefined || bound.metadata["hidden"] === true;
    const sessionMode = typeof bound.metadata["sessionMode"] === "string";
    if (
      bound.kind !== "home" ||
      bound.status !== "open" ||
      proactive ||
      sessionMode ||
      !currentHome
    ) {
      return new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "bot_room_post is only allowed from the bot's current open private Home chat during an owner-directed run; side, automation, external, proactive, archived or closed chats cannot post to rooms.",
      });
    }
    return null;
  };

  const verifyOwnerDirectedHomeRunForRoomPost = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotRoomPostInput,
  ) {
    const boundState = yield* database
      .transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const bound = yield* readBoundChatForRoomWithSql(sql, binding);
            const currentHome =
              bound === null
                ? false
                : yield* isCurrentOpenHomeChatWithSql(sql, binding, bound.chatId);
            return { bound, currentHome };
          }),
        ),
      )
      .pipe(Effect.mapError(mapStorageFailure));
    const chatFailure = roomPostChatFailure(boundState.bound, boundState.currentHome, input);
    if (chatFailure !== null) return yield* chatFailure;
    const threadManagement = yield* resolveThreadManagement();
    if (threadManagement === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_unavailable",
        message:
          "bot_room_post requires a server-verified owner-directed Home run, but this machine has no thread projection service to verify the active turn; no room message was posted. Reply normally when woken in a room topic, or ask the owner to send the request from Home.",
      });
    }
    const projection = yield* threadManagement
      .getThreadProjection(ThreadId.make(String(binding.threadId)))
      .pipe(
        Effect.map((value) => ({ ok: true as const, value })),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Bot room post could not read the bound Home thread", {
                botId: binding.botId,
                threadId: String(binding.threadId),
                cause,
              }).pipe(Effect.as({ ok: false as const })),
        ),
      );
    if (!projection.ok) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_unavailable",
        message:
          "bot_room_post could not read the bound Home thread projection to verify the active owner turn; no room message was posted.",
      });
    }
    const activeRuns = projection.value.runs.filter(
      (run) => run.status === "running" || run.status === "starting",
    );
    if (activeRuns.length === 0) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "bot_room_post requires an active owner-directed Home run; the bound Home thread has no active run, so no room message was posted.",
      });
    }
    for (const run of activeRuns) {
      const userMessage = projection.value.messages.find(
        (message) => message.id === run.userMessageId,
      );
      const ownerDirected =
        userMessage !== undefined &&
        userMessage.role === "user" &&
        userMessage.createdBy === "user" &&
        userMessage.scheduledTaskId === undefined &&
        userMessage.notification === undefined &&
        userMessage.delegatedCompletion === undefined &&
        !/^\s*\/[^\s/]+(?:\s|$)/u.test(userMessage.text);
      if (!ownerDirected) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "bot_room_post is only allowed during a run started by an owner message in the private Home chat; automations, proactive runs, group turns, workers and model-initiated turns cannot post to rooms.",
        });
      }
    }
  });

  const listRoomsForBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    hostMachineId: string,
    _input: BotRoomListInput,
  ) {
    const groups = yield* resolveGroupService();
    const listed = yield* groups
      .listMemberRooms({
        botId: binding.botId,
        environmentId: String(binding.environmentId),
        hostMachineId,
      })
      .pipe(Effect.mapError(mapRoomFailure));
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      hostMachineId: listed.hostMachineId,
      rooms: listed.rooms.map(mapRoomSummaryView),
      roomsTruncated: listed.roomsTruncated,
    } satisfies BotRoomListResult;
  });

  const readRoomForBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    hostMachineId: string,
    input: BotRoomReadInput,
  ) {
    const groups = yield* resolveGroupService();
    const read = yield* groups
      .readMemberRoom({
        botId: binding.botId,
        environmentId: String(binding.environmentId),
        hostMachineId,
        groupId: input.groupId,
        threadId: input.threadId,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.beforeSequence === undefined ? {} : { beforeSequence: input.beforeSequence }),
      })
      .pipe(Effect.mapError(mapRoomFailure));
    const room = mapRoomSummaryView(read.room);
    const messages = read.messages.map((message) =>
      mapRoomMessageView(
        message,
        input.threadId,
        handleForRoomSender(read.room.members, message.senderBotId, message.senderMachineId),
      ),
    );
    const firstMessage = read.messages[0];
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      room,
      topic: mapRoomTopicView(read.topic),
      messages,
      hasMoreOlder: read.hasMoreOlder,
      hasMoreNewer: read.hasMoreNewer,
      latestSequence: read.latestSequence,
      nextBeforeSequence:
        read.hasMoreOlder && firstMessage !== undefined ? firstMessage.sequence : null,
    } satisfies BotRoomReadResult;
  });

  const postRoomForBindingWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    hostMachineId: string,
    input: BotRoomPostInput,
  ) {
    const bound = yield* readBoundChatForRoomWithSql(sql, binding);
    const currentHome =
      bound === null ? false : yield* isCurrentOpenHomeChatWithSql(sql, binding, bound.chatId);
    const chatFailure = roomPostChatFailure(bound, currentHome, input);
    if (chatFailure !== null) return yield* chatFailure;
    const groups = yield* resolveGroupService();
    const posted = yield* groups
      .postMemberRoom({
        botId: binding.botId,
        environmentId: String(binding.environmentId),
        hostMachineId,
        groupId: input.groupId,
        threadId: input.threadId,
        clientRequestId: input.clientRequestId,
        text: input.text,
        hopDepth: 0,
      })
      .pipe(Effect.mapError(mapRoomFailure));
    const message = mapRoomMessageView(posted.route.message, input.threadId, posted.sender.handle);
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      groupId: input.groupId,
      threadId: input.threadId,
      message,
      replayed: posted.route.replayed,
      targets: posted.route.targets,
      hopDepth: posted.route.hopDepth,
      nextHopDepth: posted.route.nextHopDepth,
      loopStopped: posted.route.loopStopped,
      turnGeneration: posted.route.turnGeneration,
    } satisfies BotRoomPostResult;
  });

  const listRooms = Effect.fn("BotMcpService.listRooms")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotRoomListInput,
  ) {
    const routed = yield* withHomeRoutedBotDetailed(
      "room.list",
      "read",
      scope,
      input,
      (_sql, binding) => listRoomsForBinding(binding, String(binding.environmentId), input),
    );
    return routed.value;
  });

  const readRoom = Effect.fn("BotMcpService.readRoom")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotRoomReadInput,
  ) {
    const routed = yield* withHomeRoutedBotDetailed(
      "room.read",
      "read",
      scope,
      input,
      (_sql, binding) => readRoomForBinding(binding, String(binding.environmentId), input),
    );
    return routed.value;
  });

  const postRoom = Effect.fn("BotMcpService.postRoom")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotRoomPostInput,
  ) {
    const route = yield* authorizeHomeRouted("room.post", "write", scope, input);
    yield* verifyOwnerDirectedHomeRunForRoomPost(route.binding, input);
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotRoomPostResult>({
        operation: "room.post",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    const expectedBindingId = route.binding.bindingId;
    const expectedThreadId = route.binding.threadId;
    const routed = yield* withHomeRoutedBotDetailed(
      "room.post",
      "write",
      scope,
      input,
      (sql, binding) => {
        if (binding.bindingId !== expectedBindingId || binding.threadId !== expectedThreadId) {
          return Effect.fail(
            new OrchestratorMcpFailure({
              code: "capability_denied",
              message:
                "The bound Home session changed before bot_room_post could commit; no room message was posted.",
            }),
          );
        }
        return postRoomForBindingWithSql(sql, binding, String(binding.environmentId), input);
      },
    );
    return routed.value;
  });

  const proposeBotOffer = Effect.fn("BotMcpService.proposeBotOffer")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotOfferCreateInput,
  ) {
    const name = input.name.trim();
    const purpose = input.purpose.trim();
    const templateId = optionalTrimmed(input.templateId ?? null);
    const clientRequestId = optionalTrimmed(input.clientRequestId);
    if (clientRequestId === null) {
      return yield* invalidRequest("bot_offer_create requires a stable clientRequestId.");
    }
    if (name.length === 0 || name.length > 64) {
      return yield* invalidRequest("Bot offer name must be 1 to 64 characters after trimming.");
    }
    if (purpose.length === 0 || purpose.length > 1000) {
      return yield* invalidRequest(
        "Bot offer purpose must be 1 to 1000 characters after trimming.",
      );
    }
    if (templateId !== null && templateId.length > 256) {
      return yield* invalidRequest("Bot offer templateId must be 1 to 256 characters.");
    }

    const notHomeOfferMessage = (error: {
      readonly botId: string;
      readonly homeMachineId: string | null;
      readonly localMachineId: string | null;
    }): string =>
      error.homeMachineId === null
        ? `Bot ${error.botId} has no recorded Home authority column in this bot store, so bot_offer_create cannot prove this machine is its Home writer. Bot offers can only be proposed on the Bot's Home machine.`
        : `Bot ${error.botId} is homed on ${error.homeMachineId}; bot_offer_create may only rewrite its Home on ${error.homeMachineId}${error.localMachineId === null ? "" : `, not ${error.localMachineId}`}. Bot offers can only be proposed on the Bot's Home machine.`;

    const boundState = yield* database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const binding = yield* resolveBindingWithSql(sql, scope, "write");
          yield* assertClaims(binding, input);
          yield* assertSessionModeAllows("write", binding.sessionMode);
          const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
          const localMachineId = Option.isSome(environment)
            ? String(yield* environment.value.getEnvironmentId)
            : String(binding.environmentId);
          yield* assertLocalHomeWriter(sql, {
            botId: binding.botId,
            localMachineId,
            operation: "mcp:bot-offer-create",
          });
          const chat = yield* readBoundChatForRoomWithSql(sql, binding);
          if (chat === null) {
            return yield* bindingFailure(
              "bot_offer_create requires the bound session's current private Home or side chat; no chat row matches this binding.",
            );
          }
          if (chat.kind !== "home" && chat.kind !== "side") {
            return yield* bindingFailure(
              "bot_offer_create is only allowed from the Bot's current owner-directed private Home or side chat; automation, external and group chats cannot propose a Bot.",
            );
          }
          if (chat.status !== "open") {
            return yield* bindingFailure(
              "bot_offer_create requires an open private Home or side chat; archived and closed chats cannot propose a Bot.",
            );
          }
          const proactive =
            chat.metadata["proactiveKind"] !== undefined ||
            chat.metadata["hidden"] === true ||
            typeof chat.metadata["sessionMode"] === "string";
          if (proactive) {
            return yield* bindingFailure(
              "bot_offer_create is only allowed from an owner-directed private Home or side chat, never a proactive or hidden run chat.",
            );
          }
          const currentHome =
            chat.kind === "side"
              ? true
              : yield* isCurrentOpenHomeChatWithSql(sql, binding, chat.chatId);
          if (!currentHome) {
            return yield* bindingFailure(
              "bot_offer_create requires the Bot's current open private Home chat; older or non-current chats cannot propose a Bot.",
            );
          }
          return { binding, chat, localMachineId };
        }),
      )
      .pipe(
        Effect.catchTags({
          BotHomeWriteNotHomeError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({
                code: "capability_denied",
                message: notHomeOfferMessage(error),
              }),
            ),
        }),
        Effect.mapError(mapStorageFailure),
      );

    const threadManagement = yield* resolveThreadManagement();
    if (threadManagement === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_unavailable",
        message:
          "bot_offer_create requires the bound chat's thread projection to verify the active owner-directed run; no offer was created.",
      });
    }
    const projectionRead = yield* threadManagement
      .getThreadProjection(ThreadId.make(String(boundState.binding.threadId)))
      .pipe(
        Effect.map((projection) => ({ ok: true as const, projection })),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Bot offer could not read the bound chat projection", {
                botId: boundState.binding.botId,
                threadId: String(boundState.binding.threadId),
                cause,
              }).pipe(Effect.as({ ok: false as const })),
        ),
      );
    if (!projectionRead.ok) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_unavailable",
        message:
          "bot_offer_create could not read the bound chat's thread projection to verify the active owner-directed run; no offer was created.",
      });
    }
    const activeRuns = projectionRead.projection.runs.filter(
      (run) => run.status === "running" || run.status === "starting",
    );
    if (activeRuns.length === 0) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "bot_offer_create requires an active owner-directed run in the Bot's current private Home or side chat; the bound thread has no active run, so no offer was created.",
      });
    }
    for (const run of activeRuns) {
      const userMessage = projectionRead.projection.messages.find(
        (message) => String(message.id) === String(run.userMessageId),
      );
      if (!isOwnerDirectedOfferMessage(userMessage)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "bot_offer_create is only allowed during a run started by an owner message in the Bot's private Home or side chat; workers, automations, first greetings, connectors, group turns, external chats and model-initiated turns cannot propose a Bot.",
        });
      }
    }
    const ownerRun = activeRuns[0]!;

    const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
    const destinationEnvironmentId = String(boundState.binding.environmentId);
    let destinationLabel = destinationEnvironmentId;
    if (Option.isSome(environment)) {
      const descriptor = yield* environment.value.getDescriptor.pipe(
        Effect.orElseSucceed(() => null),
      );
      const descriptorLabel =
        descriptor !== null &&
        typeof descriptor === "object" &&
        "label" in descriptor &&
        typeof (descriptor as { readonly label?: unknown }).label === "string"
          ? (descriptor as { readonly label: string }).label.trim()
          : "";
      if (
        descriptor !== null &&
        String(descriptor.environmentId) === destinationEnvironmentId &&
        descriptorLabel.length > 0
      ) {
        destinationLabel = descriptorLabel;
      }
    }

    const offerId = BotOfferStore.deriveBotOfferId({
      botId: boundState.binding.botId,
      chatId: boundState.chat.chatId,
      clientRequestId,
    });
    const payloadDigest = BotOfferStore.botOfferPayloadDigest({
      botId: boundState.binding.botId,
      chatId: boundState.chat.chatId,
      name,
      purpose,
      templateId,
    });
    const expectedBindingId = boundState.binding.bindingId;
    const expectedThreadId = boundState.binding.threadId;
    const expectedEpoch = boundState.binding.epoch;
    const expectedBotId = boundState.binding.botId;
    const expectedChatId = boundState.chat.chatId;
    const expectedTemplateId = templateId;
    const expectedName = name;
    const expectedPurpose = purpose;
    const expectedRunId = String(ownerRun.id);

    const writeResult = yield* database
      .transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const binding = yield* resolveBindingWithSql(sql, scope, "write");
          yield* assertClaims(binding, input);
          yield* assertSessionModeAllows("write", binding.sessionMode);
          if (
            binding.bindingId !== expectedBindingId ||
            binding.threadId !== expectedThreadId ||
            binding.epoch !== expectedEpoch ||
            binding.botId !== expectedBotId
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message:
                "The bound Home or side session changed before bot_offer_create could commit; no offer was created. Retry from the current owner-directed chat.",
            });
          }
          yield* assertLocalHomeWriter(sql, {
            botId: binding.botId,
            localMachineId: boundState.localMachineId,
            operation: "mcp:bot-offer-create",
          });
          const chat = yield* readBoundChatForRoomWithSql(sql, binding);
          const currentHome =
            chat !== null && chat.kind === "home"
              ? yield* isCurrentOpenHomeChatWithSql(sql, binding, chat.chatId)
              : chat?.kind === "side";
          if (
            chat === null ||
            chat.chatId !== expectedChatId ||
            (chat.kind !== "home" && chat.kind !== "side") ||
            chat.status !== "open" ||
            chat.metadata["proactiveKind"] !== undefined ||
            chat.metadata["hidden"] === true ||
            typeof chat.metadata["sessionMode"] === "string" ||
            !currentHome
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message:
                "The bound chat is no longer an open, current, owner-directed private Home or side chat; no offer was created.",
            });
          }

          const existingRow = yield* BotOfferStore.readBotOfferRowWithSql(sql, offerId);
          if (existingRow !== null) {
            if (existingRow.payload_digest !== payloadDigest) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `clientRequestId "${clientRequestId}" was already used for a different Bot offer proposal. Retry with a new clientRequestId.`,
              });
            }
            const record = yield* BotOfferStore.decodeBotOfferRecordJson(existingRow.result_json);
            return { kind: "replayed" as const, record };
          }

          const template = yield* BotOffers.inspectOfferTemplateWithSql(sql, templateId);
          if (template.status === "missing") {
            return yield* invalidRequest(
              `Template ${templateId ?? "unknown"} does not exist; no offer was created.`,
            );
          }
          if (template.status === "invalid") {
            return yield* invalidRequest(
              `Template ${templateId ?? "unknown"} is invalid: ${template.reason}; no offer was created.`,
            );
          }
          const takenBy = yield* BotOfferStore.nameTakenWithSql(sql, name);
          if (takenBy !== null) {
            return {
              kind: "name_taken" as const,
              result: {
                offered: false as const,
                reason: "name_taken" as const,
                message: `Your owner already has a Bot named ${name}; no offer was shown. Pick another name.`,
              } satisfies BotOfferCreateResult,
            };
          }
          const botRows = yield* sql<{ readonly name: string }>`
            SELECT name FROM bots WHERE bot_id = ${binding.botId} LIMIT 1
          `;
          const botName = botRows[0]?.name ?? binding.botId;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const record = BotOffers.buildOpenBotOfferRecord({
            offerId,
            proposer: {
              botId: binding.botId,
              botName,
              chatId: chat.chatId,
              threadId: String(binding.threadId),
              runId: expectedRunId,
            },
            proposal: {
              name: expectedName,
              purpose: expectedPurpose,
              templateId: expectedTemplateId,
            },
            destination: {
              environmentId: destinationEnvironmentId,
              label: destinationLabel,
            },
            nowIso,
          });
          const inserted = yield* BotOfferStore.insertBotOfferWithSql(sql, {
            offerId,
            payloadDigest,
            record,
            nowIso,
          });
          if (inserted.kind === "existing") {
            if (inserted.row.payload_digest !== payloadDigest) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `clientRequestId "${clientRequestId}" was already used for a different Bot offer proposal. Retry with a new clientRequestId.`,
              });
            }
            return { kind: "replayed" as const, record: inserted.record };
          }
          yield* BotOfferStore.appendBotOfferChangeWithSql(sql, {
            offerId,
            botId: binding.botId,
            version: 1,
            createdAt: nowIso,
          });
          return { kind: "created" as const, record };
        }),
      )
      .pipe(
        Effect.catchTags({
          BotHomeWriteNotHomeError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({
                code: "capability_denied",
                message: notHomeOfferMessage(error),
              }),
            ),
          BotOfferNotFoundError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: error.message,
              }),
            ),
          BotRepositoryStorageError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: error.message,
              }),
            ),
        }),
        Effect.mapError(mapStorageFailure),
      );

    if (writeResult.kind === "name_taken") {
      return writeResult.result;
    }
    const record = writeResult.record;
    if (record.state !== "open") {
      return {
        offered: true,
        offerId: record.offerId,
        state: record.state,
        message:
          record.state === "created"
            ? `This Bot offer was already confirmed; it created Bot ${record.createdBotId ?? record.offerId}.`
            : `This Bot offer for ${record.proposal.name} was already dismissed by your owner; no card is active.`,
      } satisfies BotOfferCreateResult;
    }
    const eventSink = yield* Effect.serviceOption(EventSink.EventSinkV2);
    const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
    if (Option.isNone(eventSink) || Option.isNone(projections)) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_unavailable",
        message: `The Bot offer was saved as ${record.offerId}, but its card could not be shown because timeline notice services are unavailable on this server. Retry bot_offer_create with the same clientRequestId to show the card without creating another offer.`,
      });
    }
    yield* BotOffers.ensureBotOfferNotice({
      eventSink: eventSink.value,
      projections: projections.value,
      record,
    }).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Bot offer notice failed after saving the offer", {
          offerId: record.offerId,
          error,
        }),
      ),
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Bot offer ${record.offerId} was saved, but its card could not be added to the originating chat. Retry bot_offer_create with the same clientRequestId to show the card without creating another offer.`,
          }),
      ),
    );
    return {
      offered: true,
      offerId: record.offerId,
      state: record.state,
      message: `Your owner now sees a card proposing ${record.proposal.name}. Nothing is created until they confirm it; confirming creates a separate Bot with this purpose.`,
    } satisfies BotOfferCreateResult;
  });

  const createItemWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotItemCreateInput,
  ) {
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
          WHERE created_by_bot_id = ${binding.botId}
            AND client_request_id = ${clientRequestId}
          LIMIT 1
        `;
    const existing = existingRows[0];
    if (existing !== undefined) {
      if (existing.create_request_json === requestJson) {
        const enriched = yield* enrichItemRowWithSql(sql, existing);
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          item: toItemView(enriched),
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
    const number = yield* allocateNextItemNumberWithSql(sql, binding.botId);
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
            closed_at,
            assignee_kind,
            created_by_bot_id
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
            ${closedAt},
            'bot',
            ${binding.botId}
          )
        `;
    const createdRows = yield* sql<ItemRow>`
          SELECT * FROM items WHERE item_id = ${itemId} LIMIT 1
        `;
    const rawCreated = createdRows[0];
    if (rawCreated === undefined) {
      return yield* invalidRequest(`Bot item "${itemId}" was not found after creating.`);
    }
    const created = yield* enrichItemRowWithSql(sql, rawCreated);
    yield* appendMcpBotChangeWithSql(
      sql,
      binding.botId,
      "item",
      created.item_id,
      Number(created.version),
    );
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      item: toItemView(created),
      replayed: false,
    };
  });

  const createItem = Effect.fn("BotMcpService.createItem")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemCreateInput,
  ) {
    return yield* withHomeRoutedBot("item.create", "write", scope, input, (sql, binding) =>
      createItemWithSql(sql, binding, input),
    );
  });

  const listItemsWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotItemListInput,
  ) {
    const status = input.status ?? null;
    const rows = yield* sql<ItemRow>`
      SELECT *
      FROM items
      WHERE bot_id = ${binding.botId}
        AND (${status} IS NULL OR status = ${status})
      ORDER BY number ASC, item_id ASC
    `;
    const enrichedRows = yield* Effect.forEach(rows, (row) => enrichItemRowWithSql(sql, row));
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      items: enrichedRows.map(toItemView),
    };
  });

  const listItems = Effect.fn("BotMcpService.listItems")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemListInput,
  ) {
    return yield* withHomeRoutedBot(
      "item.list",
      "read",
      scope,
      input,
      (sql, binding) => listItemsWithSql(sql, binding, input),
      { access: "worker" },
    );
  });

  const updateItemWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotItemUpdateInput,
  ) {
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
    const description = input.description === undefined ? current.description : input.description;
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
      return yield* invalidRequest(`Bot item "${input.itemId}" was not found for the bound bot.`);
    }
    yield* appendMcpBotChangeWithSql(sql, binding.botId, "item", row.item_id, Number(row.version));
    const enriched = yield* enrichItemRowWithSql(sql, row);
    return { botId: binding.botId, epoch: binding.epoch, item: toItemView(enriched) };
  });

  const updateItem = Effect.fn("BotMcpService.updateItem")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemUpdateInput,
  ) {
    return yield* withHomeRoutedBot(
      "item.update",
      "write",
      scope,
      input,
      (sql, binding) => updateItemWithSql(sql, binding, input),
      { access: "worker" },
    );
  });

  const addItemCommentWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotItemCommentInput,
  ) {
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
      return yield* invalidRequest(`Bot item comment "${commentId}" was not found after saving.`);
    }
    yield* appendMcpBotChangeWithSql(sql, binding.botId, "item", row.item_id, 1);
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      comment: toItemCommentView(row),
      replayed: false,
    };
  });

  const addItemComment = Effect.fn("BotMcpService.addItemComment")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemCommentInput,
  ) {
    return yield* withHomeRoutedBot(
      "item.comment",
      "write",
      scope,
      input,
      (sql, binding) => addItemCommentWithSql(sql, binding, input),
      { access: "worker" },
    );
  });

  const reassignItem = Effect.fn("BotMcpService.reassignItem")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotItemReassignInput,
  ) {
    const serverEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
    const localMachineId = Option.isSome(serverEnvironment)
      ? String(yield* serverEnvironment.value.getEnvironmentId)
      : null;
    return yield* withHomeRoutedBot("item.reassign", "write", scope, input, (sql, binding) =>
      reassignItemForBindingWithSql(
        sql,
        binding,
        input,
        scope.requestNamespace,
        localMachineId ?? String(binding.environmentId),
      ),
    );
  });

  const itemRecordToView = (record: {
    readonly itemId: string;
    readonly botId: string;
    readonly chatId: string | null;
    readonly number: number;
    readonly title: string;
    readonly description: string | null;
    readonly doneMeans: string | null;
    readonly status: BotMcpItemStatus;
    readonly version: number;
    readonly snoozedUntil: string | null;
    readonly closeNote: string | null;
    readonly lastActivityAt: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly closedAt: string | null;
    readonly assigneeKind?: "bot" | "owner";
    readonly assignmentVersion?: number;
    readonly handoffStatus?: "none" | "waiting_to_notify" | "notified" | "pending_delivery";
    readonly handoffError?: string | null;
    readonly legacyAliases?: ReadonlyArray<{
      readonly botId: string;
      readonly botName?: string | null;
      readonly number: number;
    }>;
  }): BotMcpItemView => ({
    itemId: record.itemId,
    botId: record.botId,
    chatId: record.chatId,
    number: record.number,
    title: record.title,
    description: record.description,
    doneMeans: record.doneMeans,
    status: record.status,
    version: record.version,
    snoozedUntil: record.snoozedUntil,
    closeNote: record.closeNote,
    lastActivityAt: record.lastActivityAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    closedAt: record.closedAt,
    ...(record.assigneeKind === undefined ? {} : { assigneeKind: record.assigneeKind }),
    ...(record.assignmentVersion === undefined
      ? {}
      : { assignmentVersion: record.assignmentVersion }),
    ...(record.handoffStatus === undefined ? {} : { handoffStatus: record.handoffStatus }),
    ...(record.handoffError === undefined ? {} : { handoffError: record.handoffError }),
    ...(record.legacyAliases === undefined ? {} : { legacyAliases: record.legacyAliases }),
  });

  const resolveBindingChatIdWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
  ) {
    const rows = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id
      FROM chat_bindings
      WHERE environment_id = ${String(binding.environmentId)}
        AND thread_id = ${String(binding.threadId)}
        AND is_current = 1
        AND status = 'ready'
      ORDER BY generation DESC
      LIMIT 1
    `;
    if (rows[0] !== undefined) return rows[0].chat_id;
    const prefix = "chat:";
    if (binding.bindingId.startsWith(prefix)) {
      const rest = binding.bindingId.slice(prefix.length);
      const separator = rest.lastIndexOf(":g");
      if (separator > 0) return rest.slice(0, separator);
    }
    return null;
  });

  const reassignItemForBindingWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotItemReassignInput,
    callerNamespace: string,
    localMachineId: string,
  ): Effect.fn.Return<BotItemReassignResult, OrchestratorMcpFailure | SqlError.SqlError> {
    const actorChatId = yield* resolveBindingChatIdWithSql(sql, binding);
    const outcome = yield* reassignItemWithSql(sql, {
      itemId: input.itemId,
      expectedVersion: input.expectedVersion,
      target: input.target,
      ...(input.note === undefined ? {} : { note: input.note }),
      ...(input.clientRequestId === undefined ? {} : { clientRequestId: input.clientRequestId }),
      callerNamespace,
      actor: {
        kind: "bot",
        id: binding.botId,
        ...(actorChatId === null ? {} : { chatId: actorChatId }),
      },
      localMachineId,
    }).pipe(
      Effect.mapError((error) =>
        SqlError.isSqlError(error)
          ? error
          : invalidRequest(
              typeof error === "object" && error !== null && "message" in error
                ? String((error as { readonly message: unknown }).message)
                : "Bot item reassignment failed.",
            ),
      ),
    );
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      item: itemRecordToView(outcome.item),
      event: outcome.event,
      unchanged: outcome.unchanged,
      replayed: outcome.replayed,
      handoffStatus: outcome.handoffStatus,
      handoffError: outcome.handoffError,
    } satisfies BotItemReassignResult;
  });

  /**
   * A watch only records deliveries; a wake needs an active GitHub event automation that
   * `deliverPrWatchEvent` matches on, so arming a watch guarantees that channel exists.
   * Strict on purpose: with nothing written yet, a channel that cannot be armed must refuse the
   * watch rather than commit one that can never fire.
   */
  const inspectPrWatchWakeChannel = Effect.fnUntraced(function* (botId: string) {
    const automationService = yield* resolveAutomationService();
    const automations = yield* automationService
      .listAutomations(botId)
      .pipe(Effect.mapError(mapAutomationFailure));
    // The same predicate delivery uses, so a channel this code considers present is one that will
    // actually receive the event.
    if (
      automations.some((automation) =>
        BotAutomationService.automationReceivesPrWatchEvent(automation),
      )
    ) {
      return { automationService, needsSave: false as const };
    }
    // Re-arming must never write an owner's pause away: this channel is a row on the surface
    // owners pause from, so a row that exists but is not active is their decision, not stale
    // state, and only they can undo it.
    const idleChannel = automations.find(
      (automation) =>
        automation.automationId === `auto-pr-watch:${botId}` &&
        !(automation.enabled && automation.status === "active"),
    );
    if (idleChannel !== undefined) {
      return yield* invalidRequest(
        idleChannel.status === "paused"
          ? "The pull request watch channel is paused, so a new watch would never wake you. Tell your owner the channel is paused and that resuming it in Automations lets watches wake you again; promise nothing until it is resumed."
          : `The pull request watch channel is ${idleChannel.status}, so a new watch would never wake you. Tell your owner the channel is ${idleChannel.status} and can be restored in Automations; promise nothing until it is active again.`,
      );
    }
    return { automationService, needsSave: true as const };
  });

  const armPrWatchWakeChannel = Effect.fnUntraced(function* (
    automationService: BotAutomationService.BotAutomationService["Service"],
    botId: string,
    chatId: string | null,
  ) {
    yield* automationService
      .saveAutomation({
        // Automations are one global table, so the id must carry the bot: two bots on one machine
        // would otherwise collide on a fixed id and the second could never arm a watch.
        automationId: `auto-pr-watch:${botId}`,
        botId,
        ...(chatId === null ? {} : { chatId }),
        kind: "event",
        name: "Pull request watch",
        timeZone: "UTC",
        enabled: true,
        eventSource: "github",
        config: {
          prompt:
            "A pull request you watch changed. Read it fresh with gh (state, mergeable, checks, unresolved review threads) before acting, then end with the quiet marker if nothing needs your owner.",
        },
      })
      .pipe(
        // An unpaired GitHub account must reach the model as advice, not a silent no-op.
        Effect.catchTags({
          BotAutomationConnectorMissingError: () =>
            Effect.fail(
              invalidRequest(
                "GitHub is not connected for this bot, so a pull request cannot be watched. Tell your owner to connect GitHub, and do not promise to watch until it is connected.",
              ),
            ),
        }),
        Effect.mapError(mapAutomationFailure),
      );
  });

  /**
   * Arms T3's native pull request watch on the bot's bound thread. Without `link.watch` the
   * PullRequestWatchReactor ignores the pull request, so a Bot watch must not exist without it.
   * Fails honestly when T3 cannot watch (no native service/host, PR already ended, rejected).
   */
  const armNativePrWatch = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    prKey: string,
  ) {
    const parts = BotPrWatchBridge.parseBotPrKey(prKey);
    if (parts === null) {
      return yield* invalidRequest(
        `prKey "${prKey}" must be owner/repo#123 or <host>/owner/repo#123.`,
      );
    }
    const watches = yield* resolvePullRequestWatchService();
    if (watches !== undefined) {
      const result = yield* watches
        .setWatching({
          threadId: binding.threadId,
          target: {
            host: parts.host,
            repository: parts.repository,
            number: parts.number,
          },
          watching: true,
        })
        .pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
            const error = Cause.findErrorOption(cause);
            const detail =
              Option.isSome(error) &&
              typeof error.value === "object" &&
              error.value !== null &&
              "message" in error.value &&
              typeof error.value.message === "string"
                ? error.value.message
                : `T3 could not arm a native pull request watch for ${prKey}.`;
            return Effect.fail(
              invalidRequest(
                `T3 could not arm a native pull request watch for ${prKey}: ${detail}`,
              ),
            );
          }),
        );
      if (!result.watching) {
        return yield* invalidRequest(
          result.state === "merged" || result.state === "closed"
            ? `Pull request ${prKey} is already ${result.state}; there is nothing to watch.`
            : `T3 could not arm a native pull request watch for ${prKey}.`,
        );
      }
      return;
    }
    const orchestrator = yield* resolveOrchestrator();
    if (orchestrator === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "T3's native pull request watch service is unavailable on this server, so a pull request cannot be watched. Tell your owner to connect a supported source-control host and restart T3 Code.",
      });
    }
    const definition =
      sourceControlDefinitions.findByPublicHost(parts.host) ??
      sourceControlDefinitions.findByRepositoryKey(`${parts.host}/${parts.repository}`);
    const url = definition?.changeRequestUrl({
      host: parts.host,
      repository: parts.repository,
      number: parts.number,
    });
    if (url === null || url === undefined) {
      return yield* invalidRequest(
        `T3 cannot build a pull request URL for ${prKey}; pass a host with a known source-control integration.`,
      );
    }
    yield* orchestrator
      .dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(
          `server:bot-pr-watch:${binding.threadId}:${NodeCrypto.randomUUID()}`,
        ),
        threadId: binding.threadId,
        host: parts.host,
        repository: parts.repository,
        number: parts.number,
        watching: true,
        link: { url, source: "agent" },
      })
      .pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
          const error = Cause.findErrorOption(cause);
          const detail =
            Option.isSome(error) &&
            typeof error.value === "object" &&
            error.value !== null &&
            "message" in error.value &&
            typeof error.value.message === "string"
              ? error.value.message
              : `T3 could not arm a native pull request watch for ${prKey}.`;
          return Effect.fail(
            invalidRequest(`T3 could not arm a native pull request watch for ${prKey}: ${detail}`),
          );
        }),
      );
  });

  const maybeArmPrWatchWakeChannel = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotWaitUpsertInput,
  ) {
    // The wake channel and native watch are armed before any write, but only for a request that
    // can become a watch. Authorization already ran, so a read-only session was refused first.
    const rawPrKey = optionalTrimmed(input.prKey);
    if (
      rawPrKey !== null &&
      optionalTrimmed(input.headSha) !== null &&
      optionalTrimmed(input.itemId) !== null &&
      Option.isSome(yield* Effect.serviceOption(BotPrWatchBridge.BotPrWatchBridge))
    ) {
      const channel = yield* inspectPrWatchWakeChannel(binding.botId);
      yield* armNativePrWatch(binding, BotPrWatchBridge.normalizeBotPrKey(rawPrKey));
      if (channel.needsSave) {
        yield* armPrWatchWakeChannel(channel.automationService, binding.botId, null);
      }
    }
  });

  const upsertWaitWithSqlAndBinding = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotWaitUpsertInput,
  ) {
    const rawPrKey = optionalTrimmed(input.prKey);
    const prKey = rawPrKey === null ? null : BotPrWatchBridge.normalizeBotPrKey(rawPrKey);
    const headSha = optionalTrimmed(input.headSha);
    const wantsWatch = input.prKey !== undefined || input.headSha !== undefined;
    // A pull request wait is a durable watch: without the watch row, no CI or review
    // transition can ever wake this bot, however patiently it waits.
    const bridge = wantsWatch
      ? yield* Effect.serviceOption(BotPrWatchBridge.BotPrWatchBridge)
      : Option.none<BotPrWatchBridge.BotPrWatchBridge["Service"]>();
    if (wantsWatch) {
      if (prKey === null || headSha === null) {
        return yield* invalidRequest(
          "prKey and headSha must both be set to watch a pull request; pass owner/repo#123 or <host>/owner/repo#123 and the commit you just read.",
        );
      }
      if (optionalTrimmed(input.itemId) === null) {
        return yield* invalidRequest(
          "Watching a pull request needs an itemId so the wake lands on the work it belongs to.",
        );
      }
      if (Option.isNone(bridge)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Pull request watches are unavailable on this server.",
        });
      }
    }
    // A PR watch the bot did not time-box still gets the default the preamble promises.
    // Ordinary waits keep their own semantics: this only fills a missing due date on the
    // pull request path.
    const watchInput: BotWaitUpsertInput =
      prKey === null || optionalTrimmed(input.dueAt) !== null
        ? input
        : {
            ...input,
            dueAt: DateTime.formatIso(
              DateTime.add(yield* DateTime.now, {
                hours: PR_WATCH_DEFAULT_HORIZON_HOURS,
              }),
            ),
          };
    // A pull request owns one active watch. Asking again for the same commit refreshes it;
    // asking at the new commit a worker pushed moves that watch instead of growing a second
    // one, so the previous commit's events stop waking the bot.
    const activeWatches =
      prKey !== null && Option.isSome(bridge)
        ? yield* bridge.value
            .listWatches({
              botId: binding.botId,
              itemId: optionalTrimmed(input.itemId) ?? undefined,
              prKey,
              status: "active",
            })
            .pipe(Effect.mapError(mapPrWatchFailure))
        : [];
    const sameCommit =
      headSha === null ? undefined : activeWatches.find((watch) => watch.headSha === headSha);
    const movable =
      sameCommit === undefined
        ? [...activeWatches].sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]
        : undefined;
    const ownedWaitId = sameCommit?.waitId ?? movable?.waitId;
    const wait = yield* upsertWaitWithSql(
      sql,
      binding.botId,
      ownedWaitId === undefined ? watchInput : { ...watchInput, waitId: ownedWaitId },
    );
    if (prKey === null || headSha === null || Option.isNone(bridge)) {
      yield* appendMcpBotChangeWithSql(sql, binding.botId, "wait", wait.waitId, 1);
      return { botId: binding.botId, epoch: binding.epoch, wait };
    }
    const registration =
      movable === undefined
        ? yield* bridge.value
            .registerPrWatch({
              botId: binding.botId,
              itemId: wait.itemId ?? "",
              prKey,
              headSha,
              deadlineAt: wait.dueAt,
              source: "t3_watch",
              waitId: wait.waitId,
            })
            .pipe(Effect.mapError(mapPrWatchFailure))
        : yield* bridge.value
            .rearmAfterFix({
              watchId: movable.watchId,
              newHeadSha: headSha,
              deadlineAt: wait.dueAt,
            })
            .pipe(Effect.mapError(mapPrWatchFailure));
    const registeredWait = toWaitView(
      yield* requireAccessibleWaitRow(sql, binding.botId, registration.wait.waitId),
    );
    yield* appendMcpBotChangeWithSql(sql, binding.botId, "wait", registeredWait.waitId, 1);
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      wait: registeredWait,
    };
  });

  const upsertWait = Effect.fn("BotMcpService.upsertWait")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWaitUpsertInput,
  ) {
    const route = yield* authorizeHomeRouted("wait.upsert", "write", scope, input, "worker");
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotWaitUpsertResult>({
        operation: "wait.upsert",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    yield* maybeArmPrWatchWakeChannel(route.binding, input);
    return yield* database
      .transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          upsertWaitWithSqlAndBinding(sql, route.binding, input),
        ),
      )
      .pipe(Effect.mapError(mapStorageFailure));
  });

  const resolveWaitWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotWaitResolveInput,
  ) {
    const current = yield* requireAccessibleWaitRow(sql, binding.botId, input.waitId);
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
      WHERE wait_id = ${input.waitId}
      RETURNING *
    `;
    const row = updatedRows[0];
    if (row === undefined) {
      return yield* invalidRequest(`Bot wait "${input.waitId}" was not found for the bound bot.`);
    }
    yield* appendMcpBotChangeWithSql(sql, binding.botId, "wait", row.wait_id, 1);
    // Ending the wait ends the watch it was standing on: a cancelled or closed watch must
    // stop waking the bot, and expiry stays with the deadline sweep so it reports a reason.
    const bridge = yield* Effect.serviceOption(BotPrWatchBridge.BotPrWatchBridge);
    if (Option.isSome(bridge) && status !== "expired") {
      const watches = yield* bridge.value
        .listWatches({ botId: binding.botId, itemId: row.item_id ?? undefined })
        .pipe(Effect.mapError(mapPrWatchFailure));
      for (const watch of watches) {
        if (watch.waitId !== input.waitId || watch.status !== "active") continue;
        yield* bridge.value
          .endWatch({
            watchId: watch.watchId,
            status: status === "cancelled" ? "cancelled" : "closed",
            reason:
              resolution !== null && resolution.trim().length > 0
                ? resolution.trim()
                : status === "cancelled"
                  ? "watch_cancelled"
                  : "watch_resolved",
          })
          .pipe(Effect.mapError(mapPrWatchFailure));
      }
    }
    return { botId: binding.botId, epoch: binding.epoch, wait: toWaitView(row) };
  });

  const resolveWait = Effect.fn("BotMcpService.resolveWait")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWaitResolveInput,
  ) {
    return yield* withHomeRoutedBot(
      "wait.resolve",
      "write",
      scope,
      input,
      (sql, binding) => resolveWaitWithSql(sql, binding, input),
      { access: "worker" },
    );
  });

  const listAutomationsWithBinding = Effect.fnUntraced(function* (binding: ResolvedBotBinding) {
    const automationService = yield* resolveAutomationService();
    const automations = yield* automationService
      .listAutomations(binding.botId)
      .pipe(Effect.mapError(mapAutomationFailure));
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      automations: automations.map(toAutomationView),
    };
  });

  const listAutomations = Effect.fn("BotMcpService.listAutomations")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotAutomationListInput,
  ) {
    const route = yield* authorizeHomeRouted("automation.list", "read", scope, input, "worker");
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotAutomationListResult>({
        operation: "automation.list",
        mode: "read",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* listAutomationsWithBinding(route.binding);
  });

  const upsertAutomationWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotAutomationUpsertInput,
  ) {
    const name = input.name.trim();
    if (name.length === 0) return yield* invalidRequest("Automation name must not be empty.");
    const explicitAutomationId = optionalTrimmed(input.automationId);
    if (input.automationId !== undefined && explicitAutomationId === null) {
      return yield* invalidRequest("automationId must not be empty.");
    }
    const automationService = yield* resolveAutomationService();
    const saved = yield* automationService
      .saveAutomation({
        ...(explicitAutomationId === null ? {} : { automationId: explicitAutomationId }),
        botId: binding.botId,
        ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        name,
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
        timeZone: input.timeZone,
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.eventSource === undefined ? {} : { eventSource: input.eventSource }),
        ...(input.eventName === undefined ? {} : { eventName: input.eventName }),
        config: (input.config ?? {}) as BotAutomationService.BotAutomationConfig,
      })
      .pipe(Effect.mapError(mapAutomationFailure));
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      automation: toAutomationView(saved),
    };
  });

  const upsertAutomation = Effect.fn("BotMcpService.upsertAutomation")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotAutomationUpsertInput,
  ) {
    const route = yield* authorizeHomeRouted("automation.upsert", "write", scope, input);
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotAutomationUpsertResult>({
        operation: "automation.upsert",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* upsertAutomationWithBinding(route.binding, input);
  });

  const pauseAutomationWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotAutomationPauseInput,
  ) {
    const automationId = input.automationId.trim();
    if (automationId.length === 0) {
      return yield* invalidRequest("automationId must not be empty.");
    }
    const automationService = yield* resolveAutomationService();
    const owned = yield* automationService
      .listAutomations(binding.botId)
      .pipe(Effect.mapError(mapAutomationFailure));
    if (!owned.some((candidate) => candidate.automationId === automationId)) {
      return yield* invalidRequest(`Automation ${automationId} was not found for this bot.`);
    }
    const paused = yield* automationService
      .pauseAutomation(automationId)
      .pipe(Effect.mapError(mapAutomationFailure));
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      automation: toAutomationView(paused),
    };
  });

  const pauseAutomation = Effect.fn("BotMcpService.pauseAutomation")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotAutomationPauseInput,
  ) {
    const route = yield* authorizeHomeRouted("automation.pause", "write", scope, input);
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotAutomationPauseResult>({
        operation: "automation.pause",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* pauseAutomationWithBinding(route.binding, input);
  });

  const manageWebhookWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotWebhookManageInput,
  ) {
    const automationId = input.automationId.trim();
    if (automationId.length === 0) {
      return yield* invalidRequest("automationId must not be empty.");
    }
    const service = yield* resolveWebhookService();
    const target = { botId: binding.botId, automationId };
    switch (input.action) {
      case "get": {
        const webhook = yield* service
          .getWebhook(target)
          .pipe(Effect.mapError(mapAutomationFailure));
        return { botId: binding.botId, epoch: binding.epoch, webhook };
      }
      case "create": {
        const result = yield* service
          .createWebhook({
            ...target,
            ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
            ...(input.hmacSecret === undefined ? {} : { hmacSecret: input.hmacSecret }),
          })
          .pipe(Effect.mapError(mapAutomationFailure));
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          webhook: result.webhook,
          ...(result.hmacSecret === undefined ? {} : { hmacSecret: result.hmacSecret }),
        };
      }
      case "rotate": {
        const result = yield* service
          .rotateWebhook(target)
          .pipe(Effect.mapError(mapAutomationFailure));
        return { botId: binding.botId, epoch: binding.epoch, webhook: result.webhook };
      }
      case "set_hmac": {
        const result = yield* service
          .updateWebhookSignature({
            ...target,
            hmacEnabled: true,
            ...(input.hmacSecret === undefined ? {} : { hmacSecret: input.hmacSecret }),
            ...(input.rotateSecret === undefined ? {} : { rotateSecret: input.rotateSecret }),
          })
          .pipe(Effect.mapError(mapAutomationFailure));
        return {
          botId: binding.botId,
          epoch: binding.epoch,
          webhook: result.webhook,
          ...(result.hmacSecret === undefined ? {} : { hmacSecret: result.hmacSecret }),
        };
      }
      case "disable_hmac": {
        const result = yield* service
          .updateWebhookSignature({ ...target, hmacEnabled: false })
          .pipe(Effect.mapError(mapAutomationFailure));
        return { botId: binding.botId, epoch: binding.epoch, webhook: result.webhook };
      }
      case "delete": {
        const deleted = yield* service
          .deleteWebhook(target)
          .pipe(Effect.mapError(mapAutomationFailure));
        return { botId: binding.botId, epoch: binding.epoch, webhook: null, deleted };
      }
    }
  });

  const manageWebhook = Effect.fn("BotMcpService.manageWebhook")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWebhookManageInput,
  ) {
    const route = yield* authorizeHomeRouted("webhook.manage", "write", scope, input);
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotWebhookManageResult>({
        operation: "webhook.manage",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* withSwitchAuthorityLock(
      database
        .transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const binding = yield* resolveBindingWithSql(sql, scope, "write");
            const currentRoute = yield* BotHomeAuthorityClient.resolveRemoteHomePeerContext(sql, {
              botId: binding.botId,
              localMachineId: String(binding.environmentId),
            });
            if (currentRoute.kind === "unmigrated") {
              return yield* unmigratedHomeFailure("webhook.manage", "write", binding);
            }
            if (currentRoute.kind === "remote") {
              return yield* new OrchestratorMcpFailure({
                code: "capability_denied",
                message: `Bot ${binding.botId} Home authority moved to ${currentRoute.homeMachineId} before webhook.manage could commit; refusing the stale local write.`,
              });
            }
            return binding;
          }),
        )
        .pipe(
          Effect.mapError(mapStorageFailure),
          Effect.flatMap((binding) => manageWebhookWithBinding(binding, input)),
        ),
    );
  });

  const askOwnerWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    binding: ResolvedBotBinding,
    input: BotAskOwnerInput,
  ) {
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
      const description = input.description === undefined ? current.description : input.description;
      const doneMeans = input.doneMeans === undefined ? current.done_means : input.doneMeans;
      const snoozedUntil =
        input.snoozedUntil === undefined ? current.snoozed_until : input.snoozedUntil;
      const closeNote = isItemTerminal(toItemStatus(current.status)) ? null : current.close_note;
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
              WHERE created_by_bot_id = ${binding.botId}
                AND client_request_id = ${clientRequestId}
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
            const enrichedExisting = yield* enrichItemRowWithSql(sql, existing);
            return {
              botId: binding.botId,
              epoch: binding.epoch,
              item: toItemView(enrichedExisting),
              wait: activeWait === undefined ? null : toWaitView(activeWait),
              replayed: true,
            };
          }
          return yield* invalidRequest(
            `clientRequestId "${clientRequestId}" was already used for a different bot_ask_owner. Retry with identical fields or use a new clientRequestId.`,
          );
        }
      }
      const number = yield* allocateNextItemNumberWithSql(sql, binding.botId);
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
              closed_at,
              assignee_kind,
              created_by_bot_id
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
              NULL,
              'bot',
              ${binding.botId}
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
    yield* appendMcpBotChangeWithSql(
      sql,
      binding.botId,
      "item",
      itemRow.item_id,
      Number(itemRow.version),
    );
    if (wait !== null) {
      yield* appendMcpBotChangeWithSql(sql, binding.botId, "wait", wait.waitId, 1);
    }
    const enrichedItemRow = yield* enrichItemRowWithSql(sql, itemRow);
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      item: toItemView(enrichedItemRow),
      wait,
      replayed: false,
    };
  });

  const askOwner = Effect.fn("BotMcpService.askOwner")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotAskOwnerInput,
  ) {
    return yield* withHomeRoutedBot(
      "owner.ask",
      "write",
      scope,
      input,
      (sql, binding) => askOwnerWithSql(sql, binding, input),
      { access: "worker" },
    );
  });

  /**
   * The actual active run of the server-bound caller thread. Only an unambiguous run whose provider
   * instance matches the verified binding is eligible; its modelSelection is authoritative. MCP
   * credentials carry a thread-scoped credential id, not the projection's provider session id.
   */
  const resolveCallerRunModelSelection = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    const threadManagement = yield* resolveThreadManagement();
    if (threadManagement === undefined) return undefined;
    const projection = yield* threadManagement
      .getThreadProjection(ThreadId.make(String(binding.threadId)))
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Caller thread projection could not be read for worker inherit", {
                botId: binding.botId,
                threadId: String(binding.threadId),
                cause,
              }).pipe(Effect.as(null)),
        ),
      );
    if (projection === null) return undefined;
    const activeRuns = (projection.runs ?? []).filter((run) =>
      ThreadManagementService.isActiveRun(run),
    );
    if (activeRuns.length === 0) return undefined;
    const callerThread = scope.thread;
    const providerThreads = projection.providerThreads ?? [];
    const trustedHomeBinding = binding.providerSessionId.startsWith("home-mcp:");
    const eligible =
      callerThread === undefined || trustedHomeBinding
        ? activeRuns
        : activeRuns.filter((run) => {
            if (
              run.providerInstanceId !== undefined &&
              run.providerInstanceId !== callerThread.providerInstanceId
            ) {
              return false;
            }
            if (run.providerThreadId !== null) {
              const providerThread = providerThreads.find(
                (candidate) => candidate.id === run.providerThreadId,
              );
              if (
                providerThread !== undefined &&
                providerThread.providerInstanceId !== callerThread.providerInstanceId
              ) {
                return false;
              }
            }
            return true;
          });
    if (eligible.length !== 1) return undefined;
    return eligible[0]!.modelSelection;
  });

  const dispatchWorkerWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWorkerDispatchInput,
    options?: { readonly localMachineId?: string | undefined },
  ) {
    yield* database
      .transaction(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          requireOwnedItemRow(sql, binding.botId, input.itemId),
        ),
      )
      .pipe(
        Effect.mapError((error) =>
          isOrchestratorMcpFailure(error) ? error : mapStorageFailure(error),
        ),
      );
    const handoff = yield* resolveHandoffService();
    const dispatchId = optionalTrimmed(input.dispatchId) ?? input.clientRequestId;
    const targetEnvironmentId = input.targetEnvironmentId ?? scope.environmentId;
    // The calling environment is the origin; the requested target may be a linked peer. Passing
    // both lets the handoff service enforce cross-machine capabilities (attachments today), while
    // the worker record names the environment the worker itself runs in.
    const originEnvironmentId = scope.environmentId;
    const localMachineId = options?.localMachineId ?? String(scope.environmentId);
    const commandId =
      optionalTrimmed(input.commandId) ?? `command:bot:worker-dispatch:${dispatchId}`;
    const launchesThread = optionalTrimmed(input.workerThreadId) === null;
    const localTarget = String(targetEnvironmentId) === localMachineId;
    const repository = yield* resolveRepository();
    const workerDefaultModelSelection =
      repository === undefined
        ? undefined
        : (yield* repository.getBot(binding.botId).pipe(Effect.mapError(mapConversationFailure)))
            .modelPreferences.workerDefaultModelSelection;
    const callerModelSelection =
      launchesThread &&
      input.modelSelection === undefined &&
      (workerDefaultModelSelection === undefined || workerDefaultModelSelection === null)
        ? yield* resolveCallerRunModelSelection(binding, scope)
        : undefined;
    const localLaunchAdapter =
      localTarget && (launchesThread || (input.attachments?.length ?? 0) > 0)
        ? yield* Effect.gen(function* () {
            const threadManagement = yield* resolveThreadManagement();
            if (threadManagement === undefined) {
              return yield* new OrchestratorMcpFailure({
                code: "capability_unavailable",
                message:
                  "Creating a local worker thread requires ThreadManagementService on this server.",
              });
            }
            const caller = yield* readCaller().pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(
                ThreadManagementService.ThreadManagementService,
                threadManagement,
              ),
            );
            const runtimeMode = yield* resolveRuntimeMode(caller.limits.runtimeMode, undefined);
            const interactionMode = yield* resolveInteractionMode(
              caller.limits.interactionMode,
              undefined,
            );
            const serverConfig = Option.getOrUndefined(
              yield* Effect.serviceOption(ServerConfig.ServerConfig),
            );
            return localWorkerLaunchAdapter({
              scope,
              serverConfig,
              threadLaunch: yield* resolveThreadLaunch(),
              managedProjectFolders: yield* resolveManagedProjectFolders(),
              threadManagement,
              providerRegistry: yield* resolveProviderRegistry(),
              repository: yield* resolveRepository(),
              projectService: yield* resolveProjectService(),
              gitVcsDriver: yield* resolveGitVcsDriver(),
              runtimeMode,
              interactionMode,
            });
          }).pipe(
            Effect.catchDefect((defect) =>
              Effect.fail(
                new OrchestratorMcpFailure({
                  code: "capability_unavailable",
                  message: `Cannot verify the caller's mode limits for a local worker launch: ${describeAdapterError(defect)}`,
                }),
              ),
            ),
          )
        : undefined;
    const remoteAuthority =
      launchesThread && !localTarget
        ? yield* database
            .transaction(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                BotHomeWriteIntentDelivery.readHomeAuthorityWithSql(sql, {
                  botId: binding.botId,
                  localMachineId,
                }),
              ),
            )
            .pipe(Effect.mapError(mapStorageFailure))
        : null;
    const remoteDispatchAdapter =
      launchesThread && !localTarget
        ? remoteWorkerDispatchAdapter({
            scope,
            peerForwarding: yield* resolvePeerForwarding(),
            localMachineId,
            switchId: remoteAuthority?.activeSwitchId ?? "worker-provision",
          })
        : undefined;
    const result = yield* handoff
      .dispatchWorkerForItem({
        botId: binding.botId,
        itemId: input.itemId,
        chatId: input.chatId,
        workerEnvironmentId: targetEnvironmentId,
        targetEnvironmentId,
        originEnvironmentId,
        ...(input.workerThreadId === undefined ? {} : { workerThreadId: input.workerThreadId }),
        commandId,
        dispatchId,
        projectId: input.projectId ?? null,
        workspaceRoot: input.workspaceRoot ?? null,
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
        ...(workerDefaultModelSelection === undefined ? {} : { workerDefaultModelSelection }),
        ...(callerModelSelection === undefined ? {} : { callerModelSelection }),
        ...(input.workspaceStrategy === undefined
          ? {}
          : { workspaceStrategy: input.workspaceStrategy }),
        attachments: input.attachments ?? [],
        payload: input.payload,
        botEpoch: binding.epoch,
        // A dispatch's identity is its persisted dispatch id; the caller's provider session is not
        // part of it, so a rebuilt session retries into the same worker record.
        idempotencyKey: `bot-mcp:${binding.botId}:worker-dispatch:${dispatchId}`,
        ...(localLaunchAdapter === undefined ? {} : { localLaunchAdapter }),
        ...(remoteDispatchAdapter === undefined ? {} : { remoteDispatchAdapter }),
      })
      .pipe(Effect.mapError(mapHandoffFailure));
    return {
      botId: result.botId,
      epoch: binding.epoch,
      workerId: result.workerId,
      itemId: result.itemId,
      chatId: result.chatId,
      dispatchId: result.dispatchId,
      commandId: result.commandId,
      targetEnvironmentId: result.targetEnvironmentId,
      workerThreadId: result.workerThreadId.length > 0 ? result.workerThreadId : null,
      bindingId: result.bindingId,
      outboxActionId: result.outboxActionId,
      controlVersion: result.controlVersion,
      dispatchStatus: result.dispatchStatus,
      remoteThreadKey: result.remoteThreadKey,
      remoteCommandKey: result.remoteCommandKey,
      replayed: result.replayed,
    } satisfies BotWorkerDispatchResult;
  });

  const dispatchWorker = Effect.fn("BotMcpService.dispatchWorker")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWorkerDispatchInput,
  ) {
    const route = yield* authorizeHomeRouted("worker.dispatch", "write", scope, input);
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotWorkerDispatchResult>({
        operation: "worker.dispatch",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* dispatchWorkerWithBinding(route.binding, scope, input);
  });

  const listWorkerDispatchesWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotWorkerListInput,
  ) {
    const handoff = yield* resolveHandoffService();
    const workers = yield* handoff
      .listWorkers({ botId: binding.botId, itemId: input.itemId })
      .pipe(Effect.mapError(mapHandoffFailure));
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      workers: workers.map((worker) => ({
        workerId: worker.workerId,
        botId: worker.botId,
        itemId: worker.itemId,
        chatId: worker.chatId,
        originChatId: worker.originChatId,
        targetEnvironmentId: worker.targetEnvironmentId,
        workerThreadId: worker.workerThreadId.length > 0 ? worker.workerThreadId : null,
        dispatchId: worker.dispatchId,
        commandId: worker.commandId,
        commandType: worker.commandType,
        bindingId: worker.bindingId,
        controlVersion: worker.control.controlVersion,
        dispatchStatus: worker.dispatchStatus,
        remoteThreadKey: worker.remoteThreadKey,
        remoteCommandKey: worker.remoteCommandKey,
        controlState: worker.control.state,
        createdAt: worker.createdAt,
        updatedAt: worker.updatedAt,
      })),
    } satisfies BotWorkerListResult;
  });

  const listWorkerDispatches = Effect.fn("BotMcpService.listWorkerDispatches")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWorkerListInput,
  ) {
    const route = yield* authorizeHomeRouted("worker.list", "read", scope, input, "worker");
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotWorkerListResult>({
        operation: "worker.list",
        mode: "read",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* listWorkerDispatchesWithBinding(route.binding, input);
  });

  const reportWorkerWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotWorkerReportInput,
  ) {
    const handoff = yield* resolveHandoffService();
    const result = yield* handoff
      .routeWorkerReport({
        botId: binding.botId,
        workerId: input.workerId,
        body: input.body,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.clientRequestId === undefined ? {} : { clientRequestId: input.clientRequestId }),
        ...(input.deliveryChatId === undefined
          ? {}
          : { explicitDeliveryChatId: input.deliveryChatId }),
      })
      .pipe(Effect.mapError(mapHandoffFailure));
    if (!result.ok) {
      return yield* invalidRequest(
        `Worker report could not be routed to the explicit delivery chat (${result.error}).`,
      );
    }
    return {
      botId: binding.botId,
      epoch: binding.epoch,
      workerId: result.workerId,
      itemId: result.itemId,
      commentId: result.commentId,
      chatId: result.chatId,
      destination: result.destination,
      handedOver: result.handedOver,
      delivered: result.wakeDelivered,
      retainedOnly: result.retainedOnly,
    } satisfies BotWorkerReportResult;
  });

  const reportWorker = Effect.fn("BotMcpService.reportWorker")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotWorkerReportInput,
  ) {
    const route = yield* authorizeHomeRouted("worker.report", "write", scope, input, "worker");
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotWorkerReportResult>({
        operation: "worker.report",
        mode: "write",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* reportWorkerWithBinding(route.binding, input);
  });

  const suggestWithBinding = Effect.fnUntraced(function* (
    binding: ResolvedBotBinding,
    input: BotSuggestInput,
  ) {
    // Only a Look Around turn may suggest work: Home chats, worker chats and tidy-up runs may not.
    if (binding.sessionMode !== "look_around") {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "bot_suggest is only available during a Look Around turn.",
      });
    }
    const automationService = yield* resolveAutomationService();
    const outcome = yield* automationService
      .recordSuggestionFromTool(binding.botId, {
        title: input.title,
        why: input.why,
        ask: input.ask,
        ...(input.link === undefined ? {} : { link: input.link }),
      })
      .pipe(Effect.mapError(mapAutomationFailure));
    if (!outcome.ok) {
      return {
        botId: binding.botId,
        suggestionId: null,
        status: "refused",
        refusal: outcome.refusal,
      } satisfies BotSuggestResult;
    }
    return {
      botId: binding.botId,
      suggestionId: outcome.suggestion.suggestionId,
      status: "open",
      refusal: null,
    } satisfies BotSuggestResult;
  });

  const suggest = Effect.fn("BotMcpService.suggest")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    input: BotSuggestInput,
  ) {
    // A suggestion is the one write a read-only look session may make, so it resolves as a read.
    const route = yield* authorizeHomeRouted("suggest", "read", scope, {});
    if (route.kind === "remote") {
      return yield* forwardHomeMcp<BotSuggestResult>({
        operation: "suggest",
        mode: "read",
        scope,
        binding: route.binding,
        authority: route.authority,
        payload: input,
      });
    }
    return yield* suggestWithBinding(route.binding, input);
  });

  /**
   * Re-checks the coordinator authority fence inside the same SQLite write transaction that
   * commits a Home MCP mutation, so a switch that commits after the peer route's pre-check cannot
   * let a stale epoch/switch write land. The only exception is an in-flight worker report whose
   * worker thread is still bot-managed on this Home.
   */
  const assertHomeMcpAuthorityFenceWithSql = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly botId: string;
      readonly issuer: string;
      readonly epoch: number;
      readonly switchId: string;
      readonly operation: BotHomeSnapshot.BotHomeMcpOperation;
      readonly roleKind: "conversation" | "work";
      readonly bindingId: string;
      readonly environmentId: string;
      readonly threadId: string;
    },
  ): Effect.fn.Return<void, OrchestratorMcpFailure | SqlError.SqlError> {
    if (yield* tableExistsWithSql(sql, "bot_coordinator_state")) {
      const hasSwitchColumn = yield* tableHasColumnWithSql(
        sql,
        "bot_coordinator_state",
        "active_switch_id",
      );
      const rows = hasSwitchColumn
        ? yield* sql<{
            readonly active_machine_id: string;
            readonly active_epoch: number;
            readonly status: string;
            readonly active_switch_id: string | null;
          }>`
            SELECT active_machine_id, active_epoch, status, active_switch_id
            FROM bot_coordinator_state
            WHERE bot_id = ${input.botId}
            LIMIT 1
          `
        : yield* sql<{
            readonly active_machine_id: string;
            readonly active_epoch: number;
            readonly status: string;
            readonly active_switch_id: null;
          }>`
            SELECT active_machine_id, active_epoch, status, NULL AS active_switch_id
            FROM bot_coordinator_state
            WHERE bot_id = ${input.botId}
            LIMIT 1
          `;
      const row = rows[0];
      if (
        row !== undefined &&
        row.status === "active" &&
        row.active_machine_id === input.issuer &&
        Number(row.active_epoch) === input.epoch &&
        row.active_switch_id === input.switchId
      ) {
        return;
      }
    }
    if (
      input.roleKind === "work" &&
      (input.operation === "worker.report" || input.operation === "memory.read")
    ) {
      const bindingId = input.bindingId.trim();
      if (
        bindingId.length > 0 &&
        (yield* tableExistsWithSql(sql, "bot_workers")) &&
        (yield* tableExistsWithSql(sql, "bot_thread_control"))
      ) {
        const workers = yield* sql<{ readonly worker_id: string }>`
          SELECT w.worker_id
          FROM bot_workers w
          JOIN bot_thread_control c
            ON c.thread_id = w.worker_thread_id
           AND c.bot_id = w.bot_id
           AND c.binding_id = w.binding_id
           AND (
             c.environment_id = w.worker_environment_id
             OR c.environment_id = w.target_environment_id
           )
          WHERE w.bot_id = ${input.botId}
            AND w.binding_id = ${bindingId}
            AND w.worker_thread_id = ${input.threadId}
            AND (
              w.worker_environment_id = ${input.environmentId}
              OR w.target_environment_id = ${input.environmentId}
            )
            AND c.state = 'bot_managed'
            AND c.bot_id = ${input.botId}
            AND c.binding_id = ${bindingId}
          LIMIT 1
        `;
        if (workers.length > 0) return;
      }
    }
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `Bot ${input.botId} coordinator authority changed before ${input.operation} could commit; refusing the stale epoch/switch write.`,
    });
  });

  const executeTrustedHomeMcp = Effect.fn("BotMcpService.executeTrustedHomeMcp")(function* (
    input: BotHomeSnapshot.BotSwitchPeerHomeMcpInput,
  ) {
    const run = Effect.gen(function* () {
      if (
        input.botId.trim().length === 0 ||
        input.environmentId.trim().length === 0 ||
        input.threadId.trim().length === 0 ||
        input.callerNamespace.trim().length === 0 ||
        input.switchId.trim().length === 0 ||
        !Number.isInteger(input.epoch) ||
        input.epoch < 1
      ) {
        return yield* invalidRequest(
          "Trusted Home MCP execution requires a valid bot, session, epoch and switch.",
        );
      }
      const expectedMode = HOME_MCP_OPERATION_MODES[input.operation];
      if (input.mode !== expectedMode) {
        return yield* invalidRequest(
          `Home MCP operation ${input.operation} requires mode ${expectedMode}, not ${input.mode}.`,
        );
      }
      const authorityFence: BotHomeSnapshot.BotHomeMcpAuthorityFence = input.authorityFence ?? {
        issuer: input.environmentId,
        epoch: input.epoch,
        switchId: input.switchId,
        operation: input.operation,
        roleKind: input.roleKind,
        bindingId: input.bindingId ?? "",
      };
      if (
        authorityFence.issuer !== input.environmentId ||
        authorityFence.epoch !== input.epoch ||
        authorityFence.switchId !== input.switchId ||
        authorityFence.operation !== input.operation ||
        authorityFence.roleKind !== input.roleKind ||
        (authorityFence.bindingId ?? "") !== (input.bindingId ?? "")
      ) {
        return yield* invalidRequest(
          "The Home MCP authority fence does not match the trusted execution request.",
        );
      }
      yield* assertBotMcpOperationRoleAllows(input.roleKind, input.operation);
      yield* assertSessionModeAllows(input.mode, input.sessionMode);
      if (
        input.mode === "write" &&
        input.sessionMode !== undefined &&
        input.sessionMode.trim().length > 0
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: LOOK_AROUND_REFUSAL,
        });
      }
      const serverEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
      if (Option.isNone(serverEnvironment)) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message:
            "The local machine identity is unavailable; refusing trusted Home MCP execution.",
        });
      }
      const localMachineId = String(yield* serverEnvironment.value.getEnvironmentId);
      yield* database
        .transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            assertLocalHomeWriter(sql, {
              botId: input.botId,
              localMachineId,
              operation: `home-mcp:${input.operation}`,
            }),
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            cause._tag === "BotHomeWriteNotHomeError"
              ? invalidRequest(cause.message)
              : mapStorageFailure(cause),
          ),
        );
      if (input.mode === "write") {
        const authority = yield* database
          .transaction(
            Effect.flatMap(SqlClient.SqlClient, (sql) => readBotAuthorityWithSql(sql, input.botId)),
          )
          .pipe(Effect.mapError(mapStorageFailure));
        if (authority.botStatus !== undefined && authority.botStatus !== "active") {
          return yield* bindingFailure(
            `Bot ${input.botId} is ${authority.botStatus}; refusing bot writes for a non-active bot.`,
          );
        }
      }
      const binding: ResolvedBotBinding = {
        botId: input.botId,
        environmentId: EnvironmentId.make(input.environmentId),
        threadId: ThreadId.make(input.threadId),
        providerInstanceId: ProviderInstanceId.make("home-mcp"),
        providerSessionId: `home-mcp:${input.bindingId ?? input.threadId}`,
        epoch: input.epoch,
        roleKind: input.roleKind,
        bindingId: input.bindingId ?? "",
        sessionMode: input.sessionMode ?? "",
      };
      const scope: McpInvocationContext.McpInvocationScope = {
        environmentId: binding.environmentId,
        requestNamespace: input.callerNamespace,
        thread: undefined,
        client: undefined,
        issuedAt: 0,
        capabilities: new Set(["orchestration"]),
      };
      const verifyAuthorityFence = (sql: SqlClient.SqlClient) =>
        assertHomeMcpAuthorityFenceWithSql(sql, {
          botId: input.botId,
          issuer: authorityFence.issuer,
          epoch: authorityFence.epoch,
          switchId: authorityFence.switchId,
          operation: authorityFence.operation,
          roleKind: authorityFence.roleKind,
          bindingId: authorityFence.bindingId ?? input.bindingId ?? "",
          environmentId: input.environmentId,
          threadId: input.threadId,
        });
      const runSql = <A, E extends OrchestratorMcpFailure | SqlError.SqlError>(
        effect: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>,
      ) =>
        database
          .transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* verifyAuthorityFence(sql);
              return yield* effect(sql);
            }),
          )
          .pipe(Effect.mapError(mapStorageFailure));
      const runFenced = <A, E extends OrchestratorMcpFailure | SqlError.SqlError, R>(
        effect: Effect.Effect<A, E, R>,
      ) =>
        database
          .transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* verifyAuthorityFence(sql);
              return yield* effect;
            }),
          )
          .pipe(Effect.mapError(mapStorageFailure));
      const runLockedFence = Effect.fn("BotMcpService.runLockedFence")(function* <
        A,
        E extends OrchestratorMcpFailure | SqlError.SqlError,
        R,
      >(effect: Effect.Effect<A, E, R>) {
        const runWithFence = Effect.gen(function* () {
          yield* database
            .transaction(Effect.flatMap(SqlClient.SqlClient, verifyAuthorityFence))
            .pipe(Effect.mapError(mapStorageFailure));
          return yield* effect;
        });
        return yield* withSwitchAuthorityLock(runWithFence);
      });
      switch (input.operation) {
        case "memory.read": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotMemoryReadInput),
          );
          yield* validateMemoryPath(payload.path);
          return yield* runSql((sql) => readMemoryWithSql(sql, binding, payload));
        }
        case "memory.search": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotMemorySearchInput),
          );
          return yield* runSql((sql) => searchMemoryWithSql(sql, binding, payload));
        }
        case "memory.undo": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotMemoryUndoInput),
          );
          const undone = yield* runLockedFence(
            runSql((sql) => undoMemoryWithSql(sql, binding, payload)),
          );
          yield* syncUndoSnapshotIfCurrent(undone);
          return undone;
        }
        case "memory.forget": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotMemoryForgetInput),
          );
          const forgotten = yield* runLockedFence(
            runSql((sql) => forgetMemoryWithSql(sql, binding, payload)),
          );
          for (const file of forgotten.files) {
            yield* syncSnapshotFile(
              database,
              snapshot,
              forgotten.botId,
              file.path,
              file.content,
              file.revision,
            );
          }
          return forgotten;
        }
        case "chat.list": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotChatListInput),
          );
          return yield* runSql((sql) => listChatsWithSql(sql, binding, payload));
        }
        case "chat.open": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotChatOpenInput),
          );
          return yield* runLockedFence(openChatWithBinding(binding, payload));
        }
        case "chat.reset": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotChatResetInput),
          );
          return yield* runLockedFence(resetChatWithBinding(binding, payload));
        }
        case "item.list": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotItemListInput),
          );
          return yield* runSql((sql) => listItemsWithSql(sql, binding, payload));
        }
        case "item.create": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotItemCreateInput),
          );
          return yield* runSql((sql) => createItemWithSql(sql, binding, payload));
        }
        case "item.update": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotItemUpdateInput),
          );
          return yield* runSql((sql) => updateItemWithSql(sql, binding, payload));
        }
        case "item.comment": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotItemCommentInput),
          );
          return yield* runSql((sql) => addItemCommentWithSql(sql, binding, payload));
        }
        case "item.reassign": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotItemReassignInput),
          );
          return yield* runSql((sql) =>
            reassignItemForBindingWithSql(
              sql,
              binding,
              payload,
              input.callerNamespace,
              localMachineId,
            ),
          );
        }
        case "wait.upsert": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotWaitUpsertInput),
          );
          // Arm external services before taking the SQLite write transaction: runLockedFence
          // already verified the authority fence and holds the switch authority lock, and the
          // upsert transaction re-checks the fence before committing any Home write.
          return yield* runLockedFence(
            Effect.gen(function* () {
              yield* maybeArmPrWatchWakeChannel(binding, payload);
              return yield* database
                .transaction(
                  Effect.gen(function* () {
                    const sql = yield* SqlClient.SqlClient;
                    yield* verifyAuthorityFence(sql);
                    return yield* upsertWaitWithSqlAndBinding(sql, binding, payload);
                  }),
                )
                .pipe(Effect.mapError(mapStorageFailure));
            }),
          );
        }
        case "wait.resolve": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotWaitResolveInput),
          );
          return yield* runSql((sql) => resolveWaitWithSql(sql, binding, payload));
        }
        case "automation.list": {
          yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotAutomationListInput),
          );
          return yield* runFenced(listAutomationsWithBinding(binding));
        }
        case "automation.upsert": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotAutomationUpsertInput),
          );
          return yield* runFenced(upsertAutomationWithBinding(binding, payload));
        }
        case "automation.pause": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotAutomationPauseInput),
          );
          return yield* runFenced(pauseAutomationWithBinding(binding, payload));
        }
        case "webhook.manage": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotWebhookManageInput),
          );
          return yield* runLockedFence(manageWebhookWithBinding(binding, payload));
        }
        case "owner.ask": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotAskOwnerInput),
          );
          return yield* runSql((sql) => askOwnerWithSql(sql, binding, payload));
        }
        case "worker.dispatch": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotWorkerDispatchInput),
          );
          return yield* runLockedFence(
            dispatchWorkerWithBinding(binding, scope, payload, { localMachineId }),
          );
        }
        case "worker.list": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotWorkerListInput),
          );
          return yield* runFenced(listWorkerDispatchesWithBinding(binding, payload));
        }
        case "worker.report": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotWorkerReportInput),
          );
          return yield* runFenced(reportWorkerWithBinding(binding, payload));
        }
        case "suggest": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotSuggestInputSchema),
          );
          return yield* runFenced(suggestWithBinding(binding, payload));
        }
        case "room.list": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotRoomListInput),
          );
          return yield* runSql(() => listRoomsForBinding(binding, localMachineId, payload));
        }
        case "room.read": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotRoomReadInput),
          );
          return yield* runSql(() => readRoomForBinding(binding, localMachineId, payload));
        }
        case "room.post": {
          const payload = yield* decodeTrustedPayload(
            input.operation,
            input.payload,
            Schema.decodeUnknownOption(BotRoomPostInput),
          );
          return yield* runSql((sql) =>
            postRoomForBindingWithSql(sql, binding, localMachineId, payload),
          );
        }
      }
    });
    const gated =
      input.mode === "write" || input.operation === "suggest" ? withMaintenanceWrite(run) : run;
    return yield* gated.pipe(
      Effect.map((result) => ({ ok: true as const, result })),
      Effect.catch((error) =>
        Effect.succeed({
          ok: false as const,
          code: isOrchestratorMcpFailure(error) ? error.code : "orchestration_error",
          message: isOrchestratorMcpFailure(error) ? error.message : describeAdapterError(error),
        }),
      ),
      Effect.catchDefect((defect) =>
        Effect.succeed({
          ok: false as const,
          code: "orchestration_error",
          message: describeAdapterError(defect),
        }),
      ),
    );
  });

  return BotMcpService.of({
    resolveCallerBinding,
    executeTrustedHomeMcp,
    readMemory,
    writeMemory: Effect.fn("BotMcpService.writeMemory")((scope, input) =>
      withMaintenanceWrite(writeMemory(scope, input)),
    ),
    undoMemory: Effect.fn("BotMcpService.undoMemory")((scope, input) =>
      withMaintenanceWrite(undoMemory(scope, input)),
    ),
    searchMemory,
    forgetMemory: Effect.fn("BotMcpService.forgetMemory")((scope, input) =>
      withMaintenanceWrite(forgetMemory(scope, input)),
    ),
    listChats,
    openChat: Effect.fn("BotMcpService.openChat")((scope, input) =>
      withMaintenanceWrite(openChat(scope, input)),
    ),
    resetChat: Effect.fn("BotMcpService.resetChat")((scope, input) =>
      withMaintenanceWrite(resetChat(scope, input)),
    ),
    createItem: Effect.fn("BotMcpService.createItem")((scope, input) =>
      withMaintenanceWrite(createItem(scope, input)),
    ),
    listItems,
    updateItem: Effect.fn("BotMcpService.updateItem")((scope, input) =>
      withMaintenanceWrite(updateItem(scope, input)),
    ),
    addItemComment: Effect.fn("BotMcpService.addItemComment")((scope, input) =>
      withMaintenanceWrite(addItemComment(scope, input)),
    ),
    reassignItem: Effect.fn("BotMcpService.reassignItem")((scope, input) =>
      withMaintenanceWrite(reassignItem(scope, input)),
    ),
    upsertWait: Effect.fn("BotMcpService.upsertWait")((scope, input) =>
      withMaintenanceWrite(upsertWait(scope, input)),
    ),
    resolveWait: Effect.fn("BotMcpService.resolveWait")((scope, input) =>
      withMaintenanceWrite(resolveWait(scope, input)),
    ),
    listAutomations,
    upsertAutomation: Effect.fn("BotMcpService.upsertAutomation")((scope, input) =>
      withMaintenanceWrite(upsertAutomation(scope, input)),
    ),
    pauseAutomation: Effect.fn("BotMcpService.pauseAutomation")((scope, input) =>
      withMaintenanceWrite(pauseAutomation(scope, input)),
    ),
    manageWebhook: Effect.fn("BotMcpService.manageWebhookWrite")((scope, input) =>
      withMaintenanceWrite(manageWebhook(scope, input)),
    ),
    askOwner: Effect.fn("BotMcpService.askOwner")((scope, input) =>
      withMaintenanceWrite(askOwner(scope, input)),
    ),
    dispatchWorker: Effect.fn("BotMcpService.dispatchWorker")((scope, input) =>
      withMaintenanceWrite(dispatchWorker(scope, input)),
    ),
    listWorkerDispatches,
    reportWorker: Effect.fn("BotMcpService.reportWorker")((scope, input) =>
      withMaintenanceWrite(reportWorker(scope, input)),
    ),
    listRooms,
    readRoom,
    postRoom: Effect.fn("BotMcpService.postRoom")((scope, input) =>
      withMaintenanceWrite(postRoom(scope, input)),
    ),
    proposeBotOffer: Effect.fn("BotMcpService.proposeBotOffer")((scope, input) =>
      withMaintenanceWrite(proposeBotOffer(scope, input)),
    ),
    suggest: Effect.fn("BotMcpService.suggest")((scope, input) =>
      withMaintenanceWrite(suggest(scope, input)),
    ),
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

export interface BotWorkerDispatchServices {
  readonly threadLaunch?: ThreadLaunchService.ThreadLaunchService["Service"] | undefined;
  readonly managedProjectFolders?:
    | ManagedProjectFolders.ManagedProjectFolders["Service"]
    | undefined;
  readonly threadManagement?:
    | ThreadManagementService.ThreadManagementService["Service"]
    | undefined;
  readonly providerRegistry?: ProviderRegistry.ProviderRegistry["Service"] | undefined;
  readonly peerForwarding?: PeerForwarding.PeerForwarding["Service"] | undefined;
  readonly repository?: BotRepository.BotRepository["Service"] | undefined;
  readonly projectService?: ProjectService.ProjectService["Service"] | undefined;
  readonly gitVcsDriver?: GitVcsDriver.GitVcsDriver["Service"] | undefined;
  readonly pullRequestWatch?:
    | PullRequestWatchService.PullRequestWatchService["Service"]
    | undefined;
  readonly orchestrator?: Orchestrator.OrchestratorV2["Service"] | undefined;
  readonly eventSink?: EventSink.EventSinkV2["Service"] | undefined;
  readonly projectionStore?: ProjectionStore.ProjectionStoreV2["Service"] | undefined;
}

/**
 * Supplies the production services a bot worker launch needs to the shared service instance.
 * The toolkit captures them from the live server graph so standalone harnesses without them
 * still fail with a typed capability gap instead of crashing.
 */
export const withWorkerDispatchServices = (
  service: BotMcpService["Service"],
  services: BotWorkerDispatchServices,
): BotMcpService["Service"] => {
  const withServices = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> => {
    let provided = effect;
    if (services.threadLaunch !== undefined) {
      provided = provided.pipe(
        Effect.provideService(ThreadLaunchService.ThreadLaunchService, services.threadLaunch),
      );
    }
    if (services.managedProjectFolders !== undefined) {
      provided = provided.pipe(
        Effect.provideService(
          ManagedProjectFolders.ManagedProjectFolders,
          services.managedProjectFolders,
        ),
      );
    }
    if (services.threadManagement !== undefined) {
      provided = provided.pipe(
        Effect.provideService(
          ThreadManagementService.ThreadManagementService,
          services.threadManagement,
        ),
      );
    }
    if (services.providerRegistry !== undefined) {
      provided = provided.pipe(
        Effect.provideService(ProviderRegistry.ProviderRegistry, services.providerRegistry),
      );
    }
    if (services.peerForwarding !== undefined) {
      provided = provided.pipe(
        Effect.provideService(PeerForwarding.PeerForwarding, services.peerForwarding),
      );
    }
    if (services.repository !== undefined) {
      provided = provided.pipe(
        Effect.provideService(BotRepository.BotRepository, services.repository),
      );
    }
    if (services.projectService !== undefined) {
      provided = provided.pipe(
        Effect.provideService(ProjectService.ProjectService, services.projectService),
      );
    }
    if (services.gitVcsDriver !== undefined) {
      provided = provided.pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, services.gitVcsDriver),
      );
    }
    if (services.pullRequestWatch !== undefined) {
      provided = provided.pipe(
        Effect.provideService(
          PullRequestWatchService.PullRequestWatchService,
          services.pullRequestWatch,
        ),
      );
    }
    if (services.orchestrator !== undefined) {
      provided = provided.pipe(
        Effect.provideService(Orchestrator.OrchestratorV2, services.orchestrator),
      );
    }
    if (services.eventSink !== undefined) {
      provided = provided.pipe(Effect.provideService(EventSink.EventSinkV2, services.eventSink));
    }
    if (services.projectionStore !== undefined) {
      provided = provided.pipe(
        Effect.provideService(ProjectionStore.ProjectionStoreV2, services.projectionStore),
      );
    }
    return provided;
  };
  return BotMcpService.of({
    ...service,
    dispatchWorker: Effect.fn("BotMcpService.withWorkerDispatchServices.dispatchWorker")(
      (scope, input) => withServices(service.dispatchWorker(scope, input)),
    ),
    upsertWait: Effect.fn("BotMcpService.withWorkerDispatchServices.upsertWait")((scope, input) =>
      withServices(service.upsertWait(scope, input)),
    ),
    postRoom: Effect.fn("BotMcpService.withWorkerDispatchServices.postRoom")((scope, input) =>
      withServices(service.postRoom(scope, input)),
    ),
    proposeBotOffer: Effect.fn("BotMcpService.withWorkerDispatchServices.proposeBotOffer")(
      (scope, input) => withServices(service.proposeBotOffer(scope, input)),
    ),
    executeTrustedHomeMcp: Effect.fn(
      "BotMcpService.withWorkerDispatchServices.executeTrustedHomeMcp",
    )((input) => withServices(service.executeTrustedHomeMcp(input))),
  });
};
