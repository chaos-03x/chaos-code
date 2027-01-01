// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local handoff and worker ids; ids are not replay seeds or credentials.
import * as NodeCrypto from "node:crypto";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotWorkerReportKind, BotWorkerWorkspaceStrategy } from "@t3tools/contracts/botMcp";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as ThreadControlStore from "../control/ThreadControlStore.ts";
import {
  LINEAGE_PARENT_CHANGED,
  handOverThread,
  type HandOverPlacement,
  type HandOverThreadOutcome,
} from "../domain/handOverFlow.ts";
import {
  routeWorkerMail,
  type BotChatTarget,
  type MailRouteFailureCode,
  type MailRouteResult,
} from "../domain/mailRouting.ts";
import {
  rebindBotSessionBindingWithSql,
  upsertBotSessionBindingWithSql,
} from "../mcp/BotMcpService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotConversationService from "../runtime/BotConversationService.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotTurnRouter from "../runtime/BotTurnRouter.ts";
import * as BotHomeWriterGuard from "../store/BotHomeWriterGuard.ts";
import * as BotRepository from "../store/BotRepository.ts";
import { resolveItemRecipientWithSql } from "../items/BotItemReassignment.ts";
import * as WorkerModelSelection from "../workers/workerModelSelection.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";

export const BOT_WORKER_DISPATCH_COMMAND_TYPE = "bot.worker.dispatch";
export const BOT_WORKER_REPORT_WAKE_COMMAND_TYPE =
  BotActionOutbox.BOT_WORKER_REPORT_WAKE_COMMAND_TYPE;
export const BOT_HANDOFF_WORKER_LINK_KIND = "worker";

export class BotHandoffValidationError extends Schema.TaggedError<BotHandoffValidationError>()(
  "BotHandoffValidationError",
  {
    field: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid ${this.field}: ${this.reason}.`;
  }
}

export class BotHandoffNotFoundError extends Schema.TaggedError<BotHandoffNotFoundError>()(
  "BotHandoffNotFoundError",
  {
    entity: Schema.Literals(["handoff", "worker"]),
    id: Schema.String,
  },
) {
  override get message(): string {
    return `Bot handoff ${this.entity} ${this.id} was not found.`;
  }
}

export class BotHandoffConflictError extends Schema.TaggedError<BotHandoffConflictError>()(
  "BotHandoffConflictError",
  {
    entity: Schema.Literals(["handoff", "worker"]),
    id: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot handoff ${this.entity} ${this.id} conflicts: ${this.reason}.`;
  }
}

export class BotHandoffIdempotencyConflictError extends Schema.TaggedError<BotHandoffIdempotencyConflictError>()(
  "BotHandoffIdempotencyConflictError",
  {
    clientRequestId: Schema.String,
    existingHandoffId: Schema.String,
  },
) {
  override get message(): string {
    return `clientRequestId ${this.clientRequestId} was already used for a different handoff (existing ${this.existingHandoffId}).`;
  }
}

export class BotHandoffFlowError extends Schema.TaggedError<BotHandoffFlowError>()(
  "BotHandoffFlowError",
  {
    handoffId: Schema.String,
    stage: Schema.Literals(["move", "notify"]),
    placement: Schema.optional(Schema.Literals(["restored", "moved-since", "left"])),
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot handoff ${this.handoffId} failed during ${this.stage}: ${this.reason}`;
  }
}

export class BotHandoffCapabilityError extends Schema.TaggedError<BotHandoffCapabilityError>()(
  "BotHandoffCapabilityError",
  {
    code: Schema.String,
    dispatchId: Schema.String,
    reason: Schema.String,
    retryable: Schema.Boolean,
    preservedFiles: Schema.Array(Schema.Unknown),
  },
) {
  override get message(): string {
    return `Worker dispatch ${this.dispatchId} blocked (${this.code}): ${this.reason}`;
  }
}

export type HandOffTarget =
  | {
      readonly kind: "existing";
      readonly botId: string;
    }
  | {
      readonly kind: "new_blank";
      readonly name: string;
      readonly defaultMachine?: string | null | undefined;
      readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
      readonly mascot?: string | null | undefined;
    }
  | {
      readonly kind: "new_template";
      readonly templateId: string;
      readonly name: string;
      readonly defaultMachine?: string | null | undefined;
      readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
      readonly mascot?: string | null | undefined;
      readonly timeZone?: string | undefined;
    };

export interface HandoffNotification {
  readonly handoffId: string;
  readonly botId: string;
  readonly chatId: string;
  readonly itemId: string | null;
  readonly bindingId: string;
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceThreadId: ThreadId;
  readonly messagePosition: number;
  readonly goal: string | null;
  /** The source thread already has an active run, so the bot observes it instead of starting a competing turn. */
  readonly observedExistingRun: boolean;
}

/**
 * What the bot notification handler did. A plain string is a synchronously confirmed session id.
 * An outbox enqueue returns `{ delivered: false, queued: true }` (or `status: "pending_delivery"`):
 * the handoff is then only pending delivery, never completed.
 */
export type HandoffNotifyOutcome =
  | string
  | {
      readonly delivered?: boolean | undefined;
      readonly queued?: boolean | undefined;
      readonly status?: "delivered" | "pending_delivery" | undefined;
      readonly sessionId?: string | null | undefined;
      readonly actionId?: string | null | undefined;
      readonly runId?: string | null | undefined;
    };

export type HandoffNotifyResult =
  | HandoffNotifyOutcome
  | Promise<HandoffNotifyOutcome>
  | Effect.Effect<HandoffNotifyOutcome, Error, never>;

export type HandoffNotify = (notification: HandoffNotification) => HandoffNotifyResult;

export type HandoffDeliveryStatus = "delivered" | "pending_delivery";

export type HandoffKickoff = "observed_existing_run" | "handoff_goal" | "handoff_no_goal";

export interface HandOffThreadInput {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceThreadId: ThreadId;
  readonly messagePosition: number;
  readonly target: HandOffTarget;
  readonly goal?: string | null | undefined;
  /** Explicit receiving business chat for an existing bot. It can never be the source work thread. */
  readonly targetChatId?: string | null | undefined;
  /** The source work thread already has an active running turn; observe it instead of starting another. */
  readonly sourceThreadBusy?: boolean | undefined;
  readonly clientRequestId: string;
  readonly notifyBot: HandoffNotify;
}

export interface HandoffResult {
  readonly handoffId: string;
  readonly botId: string;
  readonly chatId: string;
  readonly itemId: string | null;
  readonly bindingId: string;
  readonly replayed: boolean;
  readonly deliveryStatus: HandoffDeliveryStatus;
  readonly sessionId: string | null;
  readonly observedExistingRun: boolean;
  readonly kickoff: HandoffKickoff;
}

export interface MarkHandoffDeliveredOptions {
  readonly sessionId?: string | null | undefined;
}

export interface MarkHandoffDeliveredResult {
  readonly handoffId: string;
  readonly delivered: boolean;
  readonly status: "completed" | "pending_delivery";
  readonly sessionId: string | null;
  readonly reason: string | null;
}

export interface WorkerDispatchAttachment {
  readonly path: string;
  readonly name?: string | undefined;
  readonly mediaType?: string | undefined;
}

export interface WorkerDispatchTarget {
  readonly dispatchId: string;
  readonly botId: string;
  readonly itemId: string;
  readonly chatId: string;
  readonly commandId: string;
  readonly targetEnvironmentId: EnvironmentId;
  readonly projectId: string | null;
  readonly workspaceRoot: string | null;
  readonly workerThreadId: ThreadId | null;
  readonly payload: unknown;
  readonly attachments: ReadonlyArray<WorkerDispatchAttachment>;
  readonly modelSelection?: ModelSelection | undefined;
  readonly workspaceStrategy?: BotWorkerWorkspaceStrategy | undefined;
}

export type WorkerDispatchCapabilityCode =
  | "attachments_unsupported"
  | "capability_unavailable"
  | "target_rejected"
  | "unknown_outcome";

export interface WorkerDispatchFailureOutcome {
  readonly ok: false;
  readonly code: WorkerDispatchCapabilityCode;
  readonly message: string;
  readonly retryable?: boolean | undefined;
}

export interface WorkerDispatchSuccessOutcome {
  readonly ok: true;
  readonly threadId: ThreadId;
  /** The command key the target environment actually accepted (already namespaced there). */
  readonly acceptedCommandKey: string;
  readonly runId?: string | null | undefined;
}

export interface WorkerDispatchPromptSuccess {
  readonly ok: true;
  readonly acceptedCommandKey: string;
  readonly runId?: string | null | undefined;
}

export type WorkerDispatchPromptOutcome =
  | WorkerDispatchPromptSuccess
  | WorkerDispatchFailureOutcome;

export interface WorkerDispatchPromptContext {
  readonly bindingId: string;
  readonly controlVersion: number;
  readonly botEpoch: number;
}

export interface WorkerDispatchDeferredOutcome {
  readonly ok: true;
  readonly threadId: ThreadId;
  /**
   * The thread exists idle. BotHandoffService calls this only after committing bot_thread_control
   * and bot_session_bindings so the worker's very first bot tool call can authenticate.
   */
  readonly deferredPrompt: (
    context: WorkerDispatchPromptContext,
  ) => Effect.Effect<WorkerDispatchPromptOutcome, never>;
}

export type WorkerDispatchAdapterOutcome =
  | WorkerDispatchSuccessOutcome
  | WorkerDispatchDeferredOutcome
  | WorkerDispatchFailureOutcome;

export class WorkerDispatchAdapterError extends Schema.TaggedError<WorkerDispatchAdapterError>()(
  "WorkerDispatchAdapterError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export type WorkerDispatchAdapter = (
  target: WorkerDispatchTarget,
) =>
  | WorkerDispatchAdapterOutcome
  | Promise<WorkerDispatchAdapterOutcome>
  | Effect.Effect<WorkerDispatchAdapterOutcome, WorkerDispatchAdapterError, never>;

export interface DispatchWorkerForItemInput {
  readonly botId: string;
  readonly itemId: string;
  readonly chatId: string;
  readonly workerEnvironmentId: EnvironmentId;
  /** The environment the caller dispatches from; defaults to `workerEnvironmentId`. */
  readonly originEnvironmentId?: EnvironmentId | undefined;
  readonly workerThreadId?: ThreadId | undefined;
  readonly commandId?: string | undefined;
  readonly dispatchId?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  /** Per-Bot Worker default, supplied by Bot-owned settings when configured. */
  readonly workerDefaultModelSelection?: ModelSelection | null | undefined;
  /** Actual selection of the bound caller run, inherited by a new tracked worker with no override. */
  readonly callerModelSelection?: ModelSelection | null | undefined;
  readonly workspaceStrategy?: BotWorkerWorkspaceStrategy | undefined;
  readonly targetEnvironmentId?: EnvironmentId | undefined;
  readonly attachments?: ReadonlyArray<WorkerDispatchAttachment> | undefined;
  /** The remote transport can forward the dispatch's attachments. Off by default, as PeerForwarding is. */
  readonly remoteSupportsAttachments?: boolean | undefined;
  readonly remoteDispatchAdapter?: WorkerDispatchAdapter | undefined;
  readonly localLaunchAdapter?: WorkerDispatchAdapter | undefined;
  readonly payload: unknown;
  readonly botEpoch: number;
  readonly idempotencyKey: string;
  readonly commandType?: string | undefined;
}

export type WorkerDispatchStatus =
  | "planned"
  | "launched"
  | "blocked"
  | "failed"
  | "unknown_outcome";

export interface WorkerDispatchResult {
  readonly workerId: string;
  readonly botId: string;
  readonly itemId: string;
  readonly chatId: string;
  readonly workerEnvironmentId: EnvironmentId;
  readonly workerThreadId: ThreadId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly dispatchId: string;
  readonly commandId: string;
  readonly bindingId: string;
  readonly outboxActionId: string;
  readonly botEpoch: number;
  readonly controlVersion: number;
  readonly dispatchStatus: WorkerDispatchStatus;
  readonly remoteThreadKey: string | null;
  readonly remoteCommandKey: string | null;
  readonly replayed: boolean;
}

export interface BotWorkerRecord {
  readonly workerId: string;
  readonly idempotencyKey: string;
  readonly botId: string;
  readonly itemId: string;
  readonly chatId: string;
  readonly originChatId: string | null;
  readonly workerEnvironmentId: EnvironmentId;
  readonly workerThreadId: ThreadId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly dispatchId: string;
  readonly commandId: string;
  readonly commandType: string;
  readonly bindingId: string;
  readonly outboxActionId: string;
  readonly botEpoch: number;
  readonly controlVersion: number;
  readonly dispatchStatus: WorkerDispatchStatus;
  readonly remoteThreadKey: string | null;
  readonly remoteCommandKey: string | null;
  readonly remoteRunId: string | null;
  readonly projectId: string | null;
  readonly workspaceRoot: string | null;
  readonly attachments: ReadonlyArray<WorkerDispatchAttachment>;
  readonly payload: unknown;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkerWithControl extends BotWorkerRecord {
  readonly control: ThreadControlStore.ThreadControlStateRecord;
}

export interface ListWorkersFilter {
  readonly botId?: string | undefined;
  readonly itemId?: string | undefined;
}

export interface TakeOverWorkerInput {
  readonly workerEnvironmentId: EnvironmentId;
  readonly workerThreadId: ThreadId;
}

export interface HandBackWorkerInput {
  readonly workerEnvironmentId: EnvironmentId;
  readonly workerThreadId: ThreadId;
  readonly botId: string;
  readonly bindingId: string;
  readonly expectedVersion: number;
}

export interface RouteWorkerReportInput {
  readonly botId: string;
  readonly workerId: string;
  readonly originChatId?: string | null | undefined;
  /** Explicit delivery chat. A closed, missing or wrong-bot chat fails instead of being rerouted. */
  readonly explicitDeliveryChatId?: string | null | undefined;
  readonly clientRequestId?: string | undefined;
  readonly kind?: BotWorkerReportKind | undefined;
  readonly body: string;
}

export type WorkerReportRouteResult =
  | {
      readonly ok: true;
      readonly workerId: string;
      readonly botId: string;
      readonly itemId: string;
      readonly commentId: string;
      readonly chatId: string;
      readonly sessionId: string;
      readonly destination: "chat" | "home";
      readonly handedOver: boolean;
      /** True only once the durable wake action has a real target receipt. */
      readonly wakeDelivered: boolean;
      /** The worker no longer owns its thread; the report is history, not a live result. */
      readonly retainedOnly: boolean;
    }
  | {
      readonly ok: false;
      readonly workerId: string;
      readonly botId: string;
      readonly itemId: string;
      readonly commentId: null;
      readonly error: MailRouteFailureCode;
    };

export type BotHandoffServiceError =
  | BotHandoffValidationError
  | BotHandoffNotFoundError
  | BotHandoffConflictError
  | BotHandoffIdempotencyConflictError
  | BotHandoffFlowError
  | BotHandoffCapabilityError
  | BotRepository.BotRepositoryError
  | ThreadControlStore.ThreadControlError
  | BotActionOutbox.BotOutboxError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | SqlError.SqlError;

const BOT_HANDOFFS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS bot_handoffs (
    handoff_id TEXT PRIMARY KEY,
    client_request_id TEXT NOT NULL UNIQUE,
    request_json TEXT NOT NULL,
    source_environment_id TEXT NOT NULL,
    source_thread_id TEXT NOT NULL,
    message_position INTEGER NOT NULL,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('existing', 'new_blank', 'new_template')),
    goal TEXT,
    bot_id TEXT NOT NULL,
    chat_id TEXT,
    item_id TEXT,
    binding_id TEXT NOT NULL,
    session_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'completed', 'pending_delivery')),
    delivery_status TEXT NOT NULL DEFAULT 'pending_delivery' CHECK (delivery_status IN ('delivered', 'pending_delivery')),
    delivery_binding_version INTEGER,
    delivered_at TEXT,
    observed_existing_run INTEGER NOT NULL DEFAULT 0,
    failure_stage TEXT,
    failure_placement TEXT,
    failure_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`;

const BOT_WORKERS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS bot_workers (
    worker_id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    bot_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    origin_chat_id TEXT,
    worker_environment_id TEXT NOT NULL,
    worker_thread_id TEXT NOT NULL,
    target_environment_id TEXT NOT NULL DEFAULT '',
    dispatch_id TEXT NOT NULL DEFAULT '',
    project_id TEXT,
    workspace_root TEXT,
    command_id TEXT NOT NULL,
    command_type TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    outbox_action_id TEXT NOT NULL,
    bot_epoch INTEGER NOT NULL,
    control_version INTEGER NOT NULL,
    dispatch_status TEXT NOT NULL DEFAULT 'planned',
    remote_thread_key TEXT,
    remote_command_key TEXT,
    remote_run_id TEXT,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`;

export const initBotHandoffSchema = Effect.fn("BotHandoffService.initBotHandoffSchema")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql.unsafe(BOT_HANDOFFS_TABLE_SQL);
  // Early installs constrained `status` to pending/failed/completed. SQLite cannot widen a CHECK
  // in place, so rebuild the small handoff ledger once while preserving every row.
  const tableRows = yield* sql<{ readonly sql: string | null }>`
    SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'bot_handoffs'
    LIMIT 1
  `;
  const tableSql = tableRows[0]?.sql ?? "";
  if (!tableSql.includes("pending_delivery") || !tableSql.includes("observed_existing_run")) {
    yield* sql.unsafe(`DROP TABLE IF EXISTS bot_handoffs__rebuild`);
    yield* sql.unsafe(`ALTER TABLE bot_handoffs RENAME TO bot_handoffs__rebuild`);
    yield* sql.unsafe(BOT_HANDOFFS_TABLE_SQL);
    yield* sql.unsafe(`
      INSERT INTO bot_handoffs (
        handoff_id,
        client_request_id,
        request_json,
        source_environment_id,
        source_thread_id,
        message_position,
        target_kind,
        goal,
        bot_id,
        chat_id,
        item_id,
        binding_id,
        session_id,
        status,
        failure_stage,
        failure_placement,
        failure_reason,
        created_at,
        updated_at,
        delivery_status,
        delivered_at
      )
      SELECT
        handoff_id,
        client_request_id,
        request_json,
        source_environment_id,
        source_thread_id,
        message_position,
        target_kind,
        goal,
        bot_id,
        chat_id,
        item_id,
        binding_id,
        session_id,
        status,
        failure_stage,
        failure_placement,
        failure_reason,
        created_at,
        updated_at,
        CASE WHEN status = 'completed' THEN 'delivered' ELSE 'pending_delivery' END,
        CASE WHEN status = 'completed' THEN updated_at ELSE NULL END
      FROM bot_handoffs__rebuild
    `);
    yield* sql.unsafe(`DROP TABLE bot_handoffs__rebuild`);
  } else {
    const columns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${"bot_handoffs"})
    `;
    const present = new Set(columns.map((column) => column.name));
    for (const [name, definition] of [
      ["delivery_status", "TEXT NOT NULL DEFAULT 'pending_delivery'"],
      ["delivery_binding_version", "INTEGER"],
      ["delivered_at", "TEXT"],
      ["observed_existing_run", "INTEGER NOT NULL DEFAULT 0"],
    ] as const) {
      if (!present.has(name)) {
        yield* sql.unsafe(`ALTER TABLE bot_handoffs ADD COLUMN ${name} ${definition}`);
      }
    }
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_handoffs_source_idx
    ON bot_handoffs (source_environment_id, source_thread_id)
  `;

  yield* sql.unsafe(BOT_WORKERS_TABLE_SQL);
  const workerColumns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bot_workers"})
  `;
  const workerPresent = new Set(workerColumns.map((column) => column.name));
  for (const [name, definition] of [
    ["origin_chat_id", "TEXT"],
    ["target_environment_id", "TEXT NOT NULL DEFAULT ''"],
    ["dispatch_id", "TEXT NOT NULL DEFAULT ''"],
    ["project_id", "TEXT"],
    ["workspace_root", "TEXT"],
    ["dispatch_status", "TEXT NOT NULL DEFAULT 'planned'"],
    ["remote_thread_key", "TEXT"],
    ["remote_command_key", "TEXT"],
    ["remote_run_id", "TEXT"],
    ["attachments_json", "TEXT NOT NULL DEFAULT '[]'"],
  ] as const) {
    if (!workerPresent.has(name)) {
      yield* sql.unsafe(`ALTER TABLE bot_workers ADD COLUMN ${name} ${definition}`);
    }
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_workers_bot_idx
    ON bot_workers (bot_id, created_at, worker_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_workers_item_idx
    ON bot_workers (item_id, created_at, worker_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_workers_thread_idx
    ON bot_workers (worker_environment_id, worker_thread_id)
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bot_workers_dispatch_idx
    ON bot_workers (bot_id, dispatch_id)
    WHERE dispatch_id <> ''
  `;
});

interface HandoffRow {
  readonly handoff_id: string;
  readonly client_request_id: string;
  readonly request_json: string;
  readonly source_environment_id: string;
  readonly source_thread_id: string;
  readonly message_position: number;
  readonly target_kind: string;
  readonly goal: string | null;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly item_id: string | null;
  readonly binding_id: string;
  readonly session_id: string | null;
  readonly status: string;
  readonly failure_stage: string | null;
  readonly failure_placement: string | null;
  readonly failure_reason: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly delivery_status: string;
  readonly delivery_binding_version: number | null;
  readonly delivered_at: string | null;
  readonly observed_existing_run: number;
}

interface WorkerRow {
  readonly worker_id: string;
  readonly idempotency_key: string;
  readonly bot_id: string;
  readonly item_id: string;
  readonly chat_id: string;
  readonly origin_chat_id: string | null;
  readonly worker_environment_id: string;
  readonly worker_thread_id: string;
  readonly target_environment_id: string;
  readonly dispatch_id: string;
  readonly project_id: string | null;
  readonly workspace_root: string | null;
  readonly command_id: string;
  readonly command_type: string;
  readonly binding_id: string;
  readonly outbox_action_id: string;
  readonly bot_epoch: number;
  readonly control_version: number;
  readonly dispatch_status: string;
  readonly remote_thread_key: string | null;
  readonly remote_command_key: string | null;
  readonly remote_run_id: string | null;
  readonly attachments_json: string;
  readonly payload_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

const newId = (prefix: string): string => `${prefix}-${NodeCrypto.randomUUID()}`;

const optionalTrimmed = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const normalizeGoal = (goal: string | null | undefined): string | null => optionalTrimmed(goal);

const serializeJson = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return "null";
  }
};

const parseJson = (value: string): unknown => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

const describeCause = (cause: unknown): string => {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  try {
    return JSON.stringify(cause) ?? String(cause);
  } catch {
    return String(cause);
  }
};

const isTagged = (value: unknown, tag: string): boolean =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  (value as { readonly _tag?: unknown })._tag === tag;

const normalizeTargetForRequest = (target: HandOffTarget): Record<string, unknown> => {
  if (target.kind === "existing") {
    return { kind: "existing", botId: target.botId.trim() };
  }
  if (target.kind === "new_blank") {
    return {
      kind: "new_blank",
      name: target.name.trim(),
      defaultMachine: optionalTrimmed(target.defaultMachine),
      projectBindings: target.projectBindings ?? [],
      mascot: optionalTrimmed(target.mascot),
    };
  }
  return {
    kind: "new_template",
    templateId: target.templateId.trim(),
    name: target.name.trim(),
    defaultMachine: optionalTrimmed(target.defaultMachine),
    projectBindings: target.projectBindings ?? [],
    mascot: optionalTrimmed(target.mascot),
    timeZone: optionalTrimmed(target.timeZone),
  };
};

const buildHandoffRequestJson = (
  input: HandOffThreadInput,
  goal: string | null,
  messagePosition: number,
): string =>
  JSON.stringify({
    sourceEnvironmentId: input.sourceEnvironmentId,
    sourceThreadId: input.sourceThreadId,
    messagePosition,
    target: normalizeTargetForRequest(input.target),
    goal,
    ...(optionalTrimmed(input.targetChatId) === null
      ? {}
      : { targetChatId: optionalTrimmed(input.targetChatId) }),
  });

const sideChatIdForHandoff = (handoffId: string): string => `chat-${handoffId}-side`;

const kickoffForHandoff = (goal: string | null, observedExistingRun: boolean): HandoffKickoff =>
  observedExistingRun
    ? "observed_existing_run"
    : goal === null
      ? "handoff_no_goal"
      : "handoff_goal";

const rowToHandoffResult = (row: HandoffRow, replayed: boolean): HandoffResult => {
  const observedExistingRun = Number(row.observed_existing_run ?? 0) === 1;
  return {
    handoffId: row.handoff_id,
    botId: row.bot_id,
    chatId: row.chat_id ?? "",
    itemId: row.item_id,
    bindingId: row.binding_id,
    replayed,
    deliveryStatus: row.status === "pending_delivery" ? "pending_delivery" : "delivered",
    sessionId: row.session_id,
    observedExistingRun,
    kickoff: kickoffForHandoff(row.goal, observedExistingRun),
  };
};

const normalizeAttachments = (
  attachments: ReadonlyArray<WorkerDispatchAttachment>,
): ReadonlyArray<WorkerDispatchAttachment> => {
  const normalized: Array<WorkerDispatchAttachment> = [];
  for (const attachment of attachments) {
    const path = attachment.path.trim();
    if (path.length === 0) continue;
    normalized.push({
      path,
      ...(attachment.name === undefined ? {} : { name: attachment.name }),
      ...(attachment.mediaType === undefined ? {} : { mediaType: attachment.mediaType }),
    });
  }
  return normalized;
};

const parseAttachmentsJson = (raw: string): ReadonlyArray<WorkerDispatchAttachment> => {
  const parsed = parseJson(raw);
  if (!Array.isArray(parsed)) return [];
  const attachments: Array<WorkerDispatchAttachment> = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record["path"] !== "string" || record["path"].trim().length === 0) continue;
    attachments.push({
      path: record["path"],
      ...(typeof record["name"] === "string" ? { name: record["name"] } : {}),
      ...(typeof record["mediaType"] === "string" ? { mediaType: record["mediaType"] } : {}),
    });
  }
  return normalizeAttachments(attachments);
};

const asDispatchStatus = (value: string): WorkerDispatchStatus =>
  value === "planned" ||
  value === "launched" ||
  value === "blocked" ||
  value === "failed" ||
  value === "unknown_outcome"
    ? value
    : "planned";

const rowToWorkerRecord = (row: WorkerRow): BotWorkerRecord => ({
  workerId: row.worker_id,
  idempotencyKey: row.idempotency_key,
  botId: row.bot_id,
  itemId: row.item_id,
  chatId: row.chat_id,
  originChatId: row.origin_chat_id,
  workerEnvironmentId: row.worker_environment_id as EnvironmentId,
  workerThreadId: row.worker_thread_id as ThreadId,
  targetEnvironmentId: (row.target_environment_id || row.worker_environment_id) as EnvironmentId,
  dispatchId: row.dispatch_id || row.idempotency_key,
  commandId: row.command_id,
  commandType: row.command_type,
  bindingId: row.binding_id,
  outboxActionId: row.outbox_action_id,
  botEpoch: Number(row.bot_epoch),
  controlVersion: Number(row.control_version),
  dispatchStatus: asDispatchStatus(row.dispatch_status),
  remoteThreadKey: row.remote_thread_key,
  remoteCommandKey: row.remote_command_key,
  remoteRunId: row.remote_run_id,
  projectId: row.project_id,
  workspaceRoot: row.workspace_root,
  attachments: parseAttachmentsJson(row.attachments_json ?? "[]"),
  payload: WorkerModelSelection.decodeWorkerDispatchPayload(row.payload_json).payload,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const rowToWorkerDispatchResult = (row: WorkerRow, replayed: boolean): WorkerDispatchResult => ({
  workerId: row.worker_id,
  botId: row.bot_id,
  itemId: row.item_id,
  chatId: row.chat_id,
  workerEnvironmentId: row.worker_environment_id as EnvironmentId,
  workerThreadId: row.worker_thread_id as ThreadId,
  targetEnvironmentId: (row.target_environment_id || row.worker_environment_id) as EnvironmentId,
  dispatchId: row.dispatch_id || row.idempotency_key,
  commandId: row.command_id,
  bindingId: row.binding_id,
  // Legacy rows predating the assigned id still project a deterministic non-empty id so the
  // MCP result keeps its non-empty contract on a replay.
  outboxActionId:
    row.outbox_action_id.length > 0 ? row.outbox_action_id : `worker-action:${row.worker_id}`,
  botEpoch: Number(row.bot_epoch),
  controlVersion: Number(row.control_version),
  dispatchStatus: asDispatchStatus(row.dispatch_status),
  remoteThreadKey: row.remote_thread_key,
  remoteCommandKey: row.remote_command_key,
  replayed,
});

const ownerKey = (state: ThreadControlStore.ThreadControlStateRecord): string =>
  `${state.state}|${state.botId ?? ""}|${state.bindingId ?? ""}|${state.controlVersion}`;

const chatToTarget = (chat: BotRepository.ChatRecord): BotChatTarget => {
  const open = chat.status === "open";
  const kind =
    chat.kind === "home" || chat.kind === "side" || chat.kind === "automation"
      ? chat.kind
      : chat.kind === "group"
        ? "group-member"
        : "user-named";
  return {
    id: chat.chatId,
    kind,
    open,
    sessionId: open ? chat.chatId : null,
    title: chat.title,
  };
};

const normalizedDispatchRequest = (input: DispatchWorkerForItemInput) => {
  const idempotencyKey = input.idempotencyKey.trim();
  const dispatchId = optionalTrimmed(input.dispatchId) ?? idempotencyKey;
  const commandId = optionalTrimmed(input.commandId) ?? `command:bot:worker-dispatch:${dispatchId}`;
  const targetEnvironmentId = input.targetEnvironmentId ?? input.workerEnvironmentId;
  const workerThreadId = input.workerThreadId?.trim() ?? "";
  const projectId = optionalTrimmed(input.projectId);
  const workspaceRoot = optionalTrimmed(input.workspaceRoot);
  const attachments = normalizeAttachments(input.attachments ?? []);
  const attachmentsDigest = BotActionOutbox.computePayloadDigest(attachments);
  return {
    botId: input.botId.trim(),
    itemId: input.itemId.trim(),
    chatId: input.chatId.trim(),
    idempotencyKey,
    dispatchId,
    commandId,
    targetEnvironmentId,
    workerThreadId,
    projectId,
    workspaceRoot,
    attachments,
    attachmentsDigest,
    requestedModelSelection: input.modelSelection ?? null,
  };
};

/**
 * The dispatch id and original request content decide whether a persisted worker record is the same
 * dispatch. The provider session, epoch and current chat are not request content: a side chat that
 * migrated to Home moved only `chat_id`, so `origin_chat_id` still names it.
 */
const workerRequestMatches = (
  row: WorkerRow,
  input: DispatchWorkerForItemInput,
  commandType: string,
  payloadDigest: string,
): boolean => {
  const decodedStored = WorkerModelSelection.decodeWorkerDispatchPayload(row.payload_json);
  let storedPayloadDigest: string;
  try {
    storedPayloadDigest = BotActionOutbox.computePayloadDigest(decodedStored.payload);
  } catch {
    return false;
  }
  const normalized = normalizedDispatchRequest(input);
  const requestedModelSelectionMatches =
    decodedStored.metadata === undefined ||
    BotActionOutbox.computePayloadDigest(decodedStored.metadata.requestedModelSelection) ===
      BotActionOutbox.computePayloadDigest(normalized.requestedModelSelection);
  const storedDispatchId = row.dispatch_id || row.idempotency_key;
  const storedTargetEnvironment = row.target_environment_id || row.worker_environment_id;
  const storedAttachmentsDigest = BotActionOutbox.computePayloadDigest(
    parseAttachmentsJson(row.attachments_json ?? "[]"),
  );
  const requestedChatId = input.chatId.trim();
  const chatMatches =
    row.chat_id === requestedChatId || (row.origin_chat_id ?? "").trim() === requestedChatId;
  return (
    row.bot_id === input.botId.trim() &&
    row.item_id === input.itemId.trim() &&
    chatMatches &&
    row.worker_environment_id === input.workerEnvironmentId &&
    storedTargetEnvironment === normalized.targetEnvironmentId &&
    (normalized.workerThreadId === "" || row.worker_thread_id === normalized.workerThreadId) &&
    storedDispatchId === normalized.dispatchId &&
    row.command_id === normalized.commandId &&
    row.command_type === commandType &&
    optionalTrimmed(row.project_id) === normalized.projectId &&
    optionalTrimmed(row.workspace_root) === normalized.workspaceRoot &&
    storedAttachmentsDigest === normalized.attachmentsDigest &&
    storedPayloadDigest === payloadDigest &&
    requestedModelSelectionMatches
  );
};

const normalizeHandoffNotifyOutcome = (
  raw: HandoffNotifyOutcome,
): {
  readonly delivered: boolean;
  readonly sessionRef: string;
  readonly queuedActionId: string | null;
} => {
  if (typeof raw === "string") {
    return { delivered: true, sessionRef: raw, queuedActionId: null };
  }
  const queued =
    raw.queued === true || raw.status === "pending_delivery" || raw.delivered === false;
  if (queued) {
    const actionId = optionalTrimmed(raw.actionId);
    const ref = actionId ?? optionalTrimmed(raw.sessionId) ?? "";
    return { delivered: false, sessionRef: ref, queuedActionId: actionId };
  }
  return {
    delivered: true,
    sessionRef:
      optionalTrimmed(raw.sessionId) ??
      optionalTrimmed(raw.runId) ??
      optionalTrimmed(raw.actionId) ??
      "",
    queuedActionId: null,
  };
};

const notifyPromise = (
  notify: HandoffNotify,
  input: HandoffNotification,
  runPromiseExit: (
    effect: Effect.Effect<HandoffNotifyOutcome, Error, never>,
  ) => Promise<Exit.Exit<HandoffNotifyOutcome, Error>> = Effect.runPromiseExit,
): Promise<HandoffNotifyOutcome> => {
  const result = notify(input);
  if (Effect.isEffect(result)) {
    const effect = result as Effect.Effect<HandoffNotifyOutcome, Error, never>;
    return runPromiseExit(effect).then((exit) => {
      if (Exit.isSuccess(exit)) return exit.value;
      throw Cause.squash(exit.cause);
    });
  }
  if (result instanceof Promise) {
    return result;
  }
  return Promise.resolve(result);
};

const resolveWorkerDispatchOutcome = (
  adapter: WorkerDispatchAdapter,
  target: WorkerDispatchTarget,
): Effect.Effect<WorkerDispatchAdapterOutcome> =>
  // Adapter failures are data (a structured outcome), never defects that hide the dispatch record.
  Effect.promise(async (): Promise<WorkerDispatchAdapterOutcome> => {
    const raw = adapter(target);
    if (Effect.isEffect(raw)) {
      const exit = await Effect.runPromiseExit(raw);
      if (Exit.isSuccess(exit)) return exit.value;
      return {
        ok: false,
        code: "unknown_outcome",
        message: describeCause(Cause.squash(exit.cause)),
        retryable: true,
      };
    }
    return await Promise.resolve(raw);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.succeed<WorkerDispatchAdapterOutcome>({
        ok: false,
        code: "unknown_outcome",
        message: describeCause(Cause.squash(cause)),
        retryable: true,
      }),
    ),
  );

const recordCompletedOutboxAction = Effect.fn("BotHandoffService.recordCompletedOutboxAction")(
  function* (input: {
    readonly action: BotActionOutbox.BotOutboxActionInput;
    readonly acceptedCommandKey: string;
    readonly runId?: string | null | undefined;
    readonly nowIso: string;
    readonly localMachineId: string | null;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const { action } = input;
    const matches = yield* sql<{ readonly action_id: string }>`
      SELECT action_id
      FROM bot_outbox_actions
      WHERE action_id = ${action.actionId}
        OR idempotency_key = ${action.idempotencyKey}
        OR (
          ${action.operationId ?? null} IS NOT NULL
          AND ${action.stepKey ?? null} IS NOT NULL
          AND operation_id = ${action.operationId ?? null}
          AND step_key = ${action.stepKey ?? null}
        )
      ORDER BY action_id ASC
      LIMIT 2
    `;
    if (matches.length > 1) {
      return yield* new BotHandoffConflictError({
        entity: "worker",
        id: action.operationId ?? action.actionId,
        reason: "outbox action identity resolves to more than one row",
      });
    }
    let actionId = matches[0]?.action_id;
    if (actionId === undefined) {
      const authority = yield* BotHomeWriterGuard.localOutboxAuthority(sql, {
        botId: action.botId,
        localMachineId: input.localMachineId,
      }).pipe(Effect.orElseSucceed(() => "coordinator" as const));
      const enqueued = yield* BotActionOutbox.enqueueWithBusinessEffect(
        { ...action, authority },
        Effect.void,
      );
      actionId = enqueued.actionId;
    }
    yield* sql`
      UPDATE bot_outbox_actions
      SET
        status = 'completed',
        command_id = ${input.acceptedCommandKey},
        run_id = ${input.runId ?? null},
        target_thread_id = COALESCE(target_thread_id, ${action.targetThreadId ?? null}),
        attempt_number = CASE WHEN attempt_number < 1 THEN 1 ELSE attempt_number END,
        last_error = NULL,
        updated_at = ${input.nowIso}
      WHERE action_id = ${actionId}
    `;
    return actionId;
  },
);

const rejectPendingOutboxAction = Effect.fnUntraced(function* (actionId: string, reason: string) {
  if (actionId.length === 0) return;
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly status: string }>`
    SELECT status
    FROM bot_outbox_actions
    WHERE action_id = ${actionId}
    LIMIT 1
  `;
  const status = rows[0]?.status;
  if (status !== "pending") return;
  yield* BotActionOutbox.reject(actionId, reason);
});

const movedError = (message: string): Error => {
  const error = new Error(`${LINEAGE_PARENT_CHANGED}: ${message}`);
  (error as Error & { code?: string }).code = LINEAGE_PARENT_CHANGED;
  return error;
};

const markRestoreConflict = (error: unknown): Error => {
  if (
    isTagged(error, "ThreadControlVersionConflictError") ||
    isTagged(error, "ThreadControlInvalidTransitionError")
  ) {
    return movedError(describeCause(error));
  }
  return error instanceof Error ? error : new Error(describeCause(error));
};

export class BotHandoffService extends Context.Service<
  BotHandoffService,
  {
    readonly handOffThread: (
      input: HandOffThreadInput,
    ) => Effect.Effect<HandoffResult, BotHandoffServiceError>;
    readonly markHandoffDelivered: (
      handoffId: string,
      options?: MarkHandoffDeliveredOptions,
    ) => Effect.Effect<MarkHandoffDeliveredResult, BotHandoffServiceError>;
    readonly dispatchWorkerForItem: (
      input: DispatchWorkerForItemInput,
    ) => Effect.Effect<WorkerDispatchResult, BotHandoffServiceError>;
    readonly takeOverWorker: (
      input: TakeOverWorkerInput,
    ) => Effect.Effect<WorkerWithControl, BotHandoffServiceError>;
    readonly handBackWorker: (
      input: HandBackWorkerInput,
    ) => Effect.Effect<WorkerWithControl, BotHandoffServiceError>;
    readonly listWorkers: (
      filter?: ListWorkersFilter,
    ) => Effect.Effect<ReadonlyArray<WorkerWithControl>, BotHandoffServiceError>;
    readonly routeWorkerReport: (
      input: RouteWorkerReportInput,
    ) => Effect.Effect<WorkerReportRouteResult, BotHandoffServiceError>;
  }
>()("t3/bots/handoff/BotHandoffService") {}

const appendHandoffChangeWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  change: {
    readonly resourceKind: string;
    readonly resourceId: string;
    readonly botId: string | null;
    readonly version: number;
    readonly deleted: boolean;
  },
) {
  const changeTable = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_changes' LIMIT 1
  `;
  if (changeTable.length === 0) return;
  const maxRows = yield* sql<{ readonly max_version: number | null }>`
    SELECT MAX(version) AS max_version
    FROM bot_changes
    WHERE resource_kind = ${change.resourceKind} AND resource_id = ${change.resourceId}
  `;
  const effectiveVersion = Math.max(change.version, Number(maxRows[0]?.max_version ?? 0));
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
    VALUES (
      ${change.resourceKind},
      ${change.resourceId},
      ${change.botId},
      ${effectiveVersion},
      ${change.deleted ? 1 : 0},
      ${createdAt}
    )
  `;
});

const make = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;
  const bots = yield* BotService.BotService;
  const controlStore = yield* ThreadControlStore.ThreadControlStore;
  const database = yield* BotPersistence.BotDatabase;
  // Only H's own delivery may outrun the coordinator epoch, and only on the bot's recorded Home.
  const localEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const localMachineId = Option.isSome(localEnvironment)
    ? yield* localEnvironment.value.getEnvironmentId.pipe(
        Effect.map((id) => String(id)),
        Effect.orElseSucceed(() => null),
      )
    : null;
  const conversationServiceAtMake = yield* Effect.serviceOption(
    BotConversationService.BotConversationService,
  );
  const resolveConversationService = Effect.fnUntraced(function* () {
    const provided = Option.isSome(conversationServiceAtMake)
      ? conversationServiceAtMake
      : yield* Effect.serviceOption(BotConversationService.BotConversationService);
    return Option.getOrUndefined(provided);
  });

  yield* database
    .transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* initBotHandoffSchema(sql);
        yield* BotActionOutbox.initOutboxSchema;
      }),
    )
    .pipe(Effect.orDie);

  const markPendingHandoffFailed = (handoffId: string, reason: string) =>
    database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          UPDATE bot_handoffs
          SET
            status = 'failed',
            failure_reason = ${reason},
            updated_at = ${nowIso}
          WHERE handoff_id = ${handoffId}
            AND status = 'pending'
        `;
      }),
    );

  const markHandoffFailed = (
    handoffId: string,
    stage: string | null,
    placement: string | null,
    reason: string,
  ) =>
    database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          UPDATE bot_handoffs
          SET
            status = 'failed',
            failure_stage = ${stage},
            failure_placement = ${placement},
            failure_reason = ${reason},
            updated_at = ${nowIso}
          WHERE handoff_id = ${handoffId}
            AND status <> 'completed'
            AND status <> 'pending_delivery'
        `;
      }),
    );

  const handOffThread: BotHandoffService["Service"]["handOffThread"] = Effect.fn(
    "BotHandoffService.handOffThread",
  )(function* (input) {
    const clientRequestId = input.clientRequestId.trim();
    if (clientRequestId.length === 0) {
      return yield* new BotHandoffValidationError({
        field: "clientRequestId",
        reason: "must not be empty",
      });
    }
    if (String(input.sourceEnvironmentId).trim().length === 0) {
      return yield* new BotHandoffValidationError({
        field: "sourceEnvironmentId",
        reason: "must not be empty",
      });
    }
    if (String(input.sourceThreadId).trim().length === 0) {
      return yield* new BotHandoffValidationError({
        field: "sourceThreadId",
        reason: "must not be empty",
      });
    }
    if (!Number.isInteger(input.messagePosition) || input.messagePosition < 0) {
      return yield* new BotHandoffValidationError({
        field: "messagePosition",
        reason: "must be a non-negative integer",
      });
    }
    const target = input.target;
    if (target.kind === "existing" && target.botId.trim().length === 0) {
      return yield* new BotHandoffValidationError({
        field: "target.botId",
        reason: "must not be empty",
      });
    }
    if (
      (target.kind === "new_blank" || target.kind === "new_template") &&
      target.name.trim().length === 0
    ) {
      return yield* new BotHandoffValidationError({
        field: "target.name",
        reason: "must not be empty",
      });
    }
    if (target.kind === "new_template" && target.templateId.trim().length === 0) {
      return yield* new BotHandoffValidationError({
        field: "target.templateId",
        reason: "must not be empty",
      });
    }
    if (typeof input.notifyBot !== "function") {
      return yield* new BotHandoffValidationError({
        field: "notifyBot",
        reason: "must be a function",
      });
    }
    const requestedTargetChatId = optionalTrimmed(input.targetChatId);
    if (
      input.targetChatId !== undefined &&
      input.targetChatId !== null &&
      requestedTargetChatId === null
    ) {
      return yield* new BotHandoffValidationError({
        field: "targetChatId",
        reason: "must not be empty",
      });
    }
    if (requestedTargetChatId !== null && requestedTargetChatId === String(input.sourceThreadId)) {
      return yield* new BotHandoffValidationError({
        field: "targetChatId",
        reason: "the source work thread can never serve as the receiving business chat",
      });
    }
    if (requestedTargetChatId !== null && target.kind !== "existing") {
      return yield* new BotHandoffValidationError({
        field: "targetChatId",
        reason: "only supported when handing off to an existing bot",
      });
    }

    const goal = normalizeGoal(input.goal);
    const observedExistingRun = input.sourceThreadBusy === true;
    const requestJson = buildHandoffRequestJson(input, goal, input.messagePosition);

    const reservation = yield* database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<HandoffRow>`
          SELECT *
          FROM bot_handoffs
          WHERE client_request_id = ${clientRequestId}
          LIMIT 1
        `;
        const existing = rows[0];
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        if (existing !== undefined) {
          if (existing.request_json !== requestJson) {
            return yield* new BotHandoffIdempotencyConflictError({
              clientRequestId,
              existingHandoffId: existing.handoff_id,
            });
          }
          if (existing.status === "completed" || existing.status === "pending_delivery") {
            return { row: existing, replayed: true } as const;
          }
          if (existing.status === "pending") {
            return yield* new BotHandoffConflictError({
              entity: "handoff",
              id: existing.handoff_id,
              reason: "handoff is already in progress",
            });
          }
          const reset = yield* sql<HandoffRow>`
            UPDATE bot_handoffs
            SET
              status = 'pending',
              failure_stage = NULL,
              failure_placement = NULL,
              failure_reason = NULL,
              updated_at = ${nowIso}
            WHERE handoff_id = ${existing.handoff_id}
            RETURNING *
          `;
          return { row: reset[0] ?? existing, replayed: false } as const;
        }

        const handoffId = newId("handoff");
        const bindingId = newId("binding");
        const botId = target.kind === "existing" ? target.botId.trim() : newId("bot");
        const itemId = goal === null ? null : newId("item");
        yield* sql`
          INSERT INTO bot_handoffs (
            handoff_id,
            client_request_id,
            request_json,
            source_environment_id,
            source_thread_id,
            message_position,
            target_kind,
            goal,
            bot_id,
            chat_id,
            item_id,
            binding_id,
            session_id,
            status,
            delivery_status,
            observed_existing_run,
            failure_stage,
            failure_placement,
            failure_reason,
            created_at,
            updated_at
          ) VALUES (
            ${handoffId},
            ${clientRequestId},
            ${requestJson},
            ${input.sourceEnvironmentId},
            ${input.sourceThreadId},
            ${input.messagePosition},
            ${target.kind},
            ${goal},
            ${botId},
            NULL,
            ${itemId},
            ${bindingId},
            NULL,
            'pending',
            'pending_delivery',
            ${observedExistingRun ? 1 : 0},
            NULL,
            NULL,
            NULL,
            ${nowIso},
            ${nowIso}
          )
        `;
        const insertedRows = yield* sql<HandoffRow>`
          SELECT *
          FROM bot_handoffs
          WHERE handoff_id = ${handoffId}
          LIMIT 1
        `;
        const inserted = insertedRows[0];
        if (inserted === undefined) {
          return yield* new BotHandoffConflictError({
            entity: "handoff",
            id: handoffId,
            reason: "handoff row disappeared after insert",
          });
        }
        return { row: inserted, replayed: false } as const;
      }),
    );

    if (reservation.replayed) {
      return rowToHandoffResult(reservation.row, true);
    }
    const row = reservation.row;
    const handoffId = row.handoff_id;

    const flow = Effect.gen(function* () {
      const runContext = yield* Effect.context<never>();
      const runPromise = Effect.runPromiseWith(runContext);
      const runPromiseExit = Effect.runPromiseExitWith(runContext);
      let botId = row.bot_id;
      let chatId: string | null = row.chat_id;
      const kickoffSource = goal === null ? "handoff_no_goal" : "handoff_goal";
      const conversation = {
        kickoffSource,
        ...(goal === null ? {} : { goal }),
      } as const;
      if (target.kind === "existing") {
        const bot = yield* repository.getBot(botId);
        botId = bot.botId;
      } else if (target.kind === "new_blank") {
        const created = yield* bots.createBotBlank({
          botId,
          name: target.name.trim(),
          clientRequestId: `${clientRequestId}:bot`,
          projectBindings: target.projectBindings,
          defaultMachine: target.defaultMachine,
          mascot: target.mascot,
          conversation,
        });
        botId = created.bot.botId;
        chatId = chatId ?? created.homeChat.chatId;
      } else {
        const created = yield* bots.createBotFromTemplate({
          templateId: target.templateId.trim(),
          name: target.name.trim(),
          clientRequestId: `${clientRequestId}:bot`,
          botId,
          projectBindings: target.projectBindings,
          defaultMachine: target.defaultMachine,
          mascot: target.mascot,
          timeZone: target.timeZone,
          conversation,
        });
        botId = created.bot.botId;
        chatId = chatId ?? created.homeChat.chatId;
      }

      if (chatId === null && requestedTargetChatId !== null) {
        const chats = yield* repository.listChats(botId);
        const requestedChat = chats.find((chat) => chat.chatId === requestedTargetChatId);
        if (requestedChat === undefined) {
          return yield* new BotHandoffValidationError({
            field: "targetChatId",
            reason: `chat ${requestedTargetChatId} was not found for bot ${botId}`,
          });
        }
        if (requestedChat.status !== "open") {
          return yield* new BotHandoffValidationError({
            field: "targetChatId",
            reason: `chat ${requestedTargetChatId} is ${requestedChat.status}, not open`,
          });
        }
        chatId = requestedChat.chatId;
      }
      if (chatId === null) {
        if (target.kind === "existing") {
          const sideChatId = sideChatIdForHandoff(handoffId);
          const chats = yield* repository.listChats(botId);
          const existingSide = chats.find((chat) => chat.chatId === sideChatId);
          if (existingSide !== undefined) {
            chatId = existingSide.chatId;
          } else {
            const home = yield* bots.openOrGetHomeChat(botId);
            const title =
              goal === null ? `Thread handoff: ${input.sourceThreadId}` : goal.slice(0, 120);
            const createdChat = yield* repository.createChat({
              botId,
              kind: "side",
              chatId: sideChatId,
              title,
              parentChatId: home.chatId,
              metadata: {
                parentChatId: home.chatId,
                handoffId,
                sourceEnvironmentId: input.sourceEnvironmentId,
                sourceThreadId: input.sourceThreadId,
                messagePosition: input.messagePosition,
              },
            });
            chatId = createdChat.chatId;
          }
        } else {
          const created = yield* bots.openOrGetHomeChat(botId);
          chatId = created.chatId;
        }
      }
      if (chatId === null) {
        return yield* new BotHandoffConflictError({
          entity: "handoff",
          id: handoffId,
          reason: "handoff chat was not resolved",
        });
      }
      if (chatId === String(input.sourceThreadId)) {
        return yield* new BotHandoffValidationError({
          field: "targetChatId",
          reason: "the source work thread can never serve as the receiving business chat",
        });
      }
      if (target.kind === "new_blank" || target.kind === "new_template") {
        const conversationService = yield* resolveConversationService();
        if (conversationService !== undefined) {
          const view = yield* conversationService.ensureChatReady(botId, chatId);
          if (
            view.locationState !== "ready" ||
            view.threadId === null ||
            String(view.threadId).trim().length === 0
          ) {
            const reason = `bot chat ${chatId} is not ready (${view.locationState ?? "unbound"})`;
            yield* markHandoffFailed(handoffId, "move", null, reason).pipe(Effect.ignore);
            return yield* new BotHandoffFlowError({
              handoffId,
              stage: "move",
              reason,
            });
          }
        }
      }
      if (row.chat_id !== chatId) {
        yield* database.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE bot_handoffs
              SET chat_id = ${chatId}, updated_at = ${DateTime.formatIso(yield* DateTime.now)}
              WHERE handoff_id = ${handoffId}
            `;
          }),
        );
      }

      let itemId: string | null = row.item_id;
      if (goal !== null) {
        const plannedItemId = itemId ?? newId("item");
        const item = yield* bots.createItem({
          botId,
          chatId,
          itemId: plannedItemId,
          clientRequestId: `${clientRequestId}:item`,
          title: goal,
          description: `Handed off from thread ${input.sourceThreadId}`,
        });
        itemId = item.itemId;
        if (row.item_id !== itemId) {
          yield* database.transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
                UPDATE bot_handoffs
                SET item_id = ${itemId}, updated_at = ${DateTime.formatIso(yield* DateTime.now)}
                WHERE handoff_id = ${handoffId}
              `;
            }),
          );
        }
      } else {
        itemId = null;
      }

      const bindingId = row.binding_id;
      const beforeState = yield* controlStore.getState(
        input.sourceEnvironmentId,
        input.sourceThreadId,
      );
      const beforeKey = ownerKey(beforeState);
      const boundVersion = beforeState.controlVersion + 1;
      const notification: HandoffNotification = {
        handoffId,
        botId,
        chatId,
        itemId,
        bindingId,
        sourceEnvironmentId: input.sourceEnvironmentId,
        sourceThreadId: input.sourceThreadId,
        messagePosition: input.messagePosition,
        goal,
        observedExistingRun,
      };
      // `handOverThread` carries one string back; the exact delivery outcome (confirmed vs queued
      // in the async outbox) stays here so completion is never inferred from an enqueue.
      let delivery = {
        delivered: true,
        sessionRef: "",
        queuedActionId: null as string | null,
      };

      const moveEffect = Effect.gen(function* () {
        if (beforeState.state === "user_owned") {
          yield* controlStore.bindToBot(
            input.sourceEnvironmentId,
            input.sourceThreadId,
            botId,
            bindingId,
            beforeState.controlVersion,
          );
        } else if (beforeState.state === "bot_managed") {
          yield* controlStore.transferToBot(
            input.sourceEnvironmentId,
            input.sourceThreadId,
            botId,
            bindingId,
            beforeState.controlVersion,
          );
        } else {
          yield* controlStore.handBackToBot(
            input.sourceEnvironmentId,
            input.sourceThreadId,
            botId,
            bindingId,
            beforeState.controlVersion,
          );
        }
      });

      const restoreEffect = Effect.gen(function* () {
        if (
          beforeState.state === "bot_managed" &&
          beforeState.botId !== null &&
          beforeState.bindingId !== null
        ) {
          yield* controlStore.transferToBot(
            input.sourceEnvironmentId,
            input.sourceThreadId,
            beforeState.botId,
            beforeState.bindingId,
            boundVersion,
          );
        } else {
          yield* controlStore.releaseToUser(
            input.sourceEnvironmentId,
            input.sourceThreadId,
            boundVersion,
          );
        }
      });

      const outcome: HandOverThreadOutcome = yield* Effect.promise(() =>
        handOverThread({
          currentOwner: async () => {
            try {
              const latest = await runPromise(
                controlStore.getState(input.sourceEnvironmentId, input.sourceThreadId),
              );
              if (
                latest.state === "bot_managed" &&
                latest.botId === botId &&
                latest.bindingId === bindingId &&
                latest.controlVersion === boundVersion
              ) {
                return beforeKey;
              }
              return ownerKey(latest);
            } catch {
              return "unknown";
            }
          },
          move: async () => {
            await runPromise(moveEffect);
          },
          notify: async () => {
            const raw = await notifyPromise(input.notifyBot, notification, runPromiseExit);
            delivery = normalizeHandoffNotifyOutcome(raw);
            return delivery.sessionRef;
          },
          restore: async () => {
            try {
              await runPromise(restoreEffect);
            } catch (error) {
              throw markRestoreConflict(error);
            }
          },
        }),
      );

      if (!outcome.ok) {
        const placement: HandOverPlacement | null =
          outcome.stage === "notify" ? outcome.placement : null;
        const reason = describeCause(outcome.error);
        yield* markHandoffFailed(handoffId, outcome.stage, placement, reason).pipe(Effect.ignore);
        return yield* new BotHandoffFlowError({
          handoffId,
          stage: outcome.stage,
          ...(outcome.stage === "notify" ? { placement: outcome.placement } : {}),
          reason,
        });
      }

      const delivered = delivery.delivered && outcome.ok;
      const finalSessionId =
        delivery.sessionRef.length > 0 ? delivery.sessionRef : outcome.sessionId;
      const finalStatus = delivered ? "completed" : "pending_delivery";
      const completed = yield* database.transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE bot_handoffs
            SET
              status = ${finalStatus},
              delivery_status = ${delivered ? "delivered" : "pending_delivery"},
              delivery_binding_version = ${boundVersion},
              delivered_at = ${delivered ? nowIso : null},
              session_id = ${finalSessionId},
              observed_existing_run = ${observedExistingRun ? 1 : 0},
              chat_id = ${chatId},
              item_id = ${itemId},
              failure_stage = NULL,
              failure_placement = NULL,
              failure_reason = NULL,
              updated_at = ${nowIso}
            WHERE handoff_id = ${handoffId}
          `;
          // The moved thread now belongs to the bot: a pending binding lets its first turn pin
          // the provider session its MCP calls present. An already-pinned binding is kept.
          yield* upsertBotSessionBindingWithSql(sql, {
            botId,
            environmentId: input.sourceEnvironmentId,
            threadId: input.sourceThreadId,
          });
          const rows = yield* sql<HandoffRow>`
            SELECT *
            FROM bot_handoffs
            WHERE handoff_id = ${handoffId}
            LIMIT 1
          `;
          const updated = rows[0];
          if (updated === undefined) {
            return yield* new BotHandoffConflictError({
              entity: "handoff",
              id: handoffId,
              reason: "handoff row disappeared after completion",
            });
          }
          return updated;
        }),
      );

      return rowToHandoffResult(completed, false);
    });

    return yield* flow.pipe(
      Effect.onError(() =>
        markPendingHandoffFailed(handoffId, "handoff did not complete").pipe(Effect.ignore),
      ),
    );
  });

  const markHandoffDelivered: BotHandoffService["Service"]["markHandoffDelivered"] = Effect.fn(
    "BotHandoffService.markHandoffDelivered",
  )(function* (handoffIdInput, options) {
    const handoffId = handoffIdInput.trim();
    if (handoffId.length === 0) {
      return yield* new BotHandoffValidationError({
        field: "handoffId",
        reason: "must not be empty",
      });
    }
    const row = yield* database.transaction(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<HandoffRow>`
          SELECT *
          FROM bot_handoffs
          WHERE handoff_id = ${handoffId}
          LIMIT 1
        `,
      ),
    );
    const existing = row[0];
    if (existing === undefined) {
      return yield* new BotHandoffNotFoundError({ entity: "handoff", id: handoffId });
    }
    if (existing.status === "completed") {
      return {
        handoffId,
        delivered: true,
        status: "completed",
        sessionId: existing.session_id,
        reason: null,
      } satisfies MarkHandoffDeliveredResult;
    }
    if (existing.status !== "pending_delivery") {
      return yield* new BotHandoffConflictError({
        entity: "handoff",
        id: handoffId,
        reason: `cannot mark handoff delivered from status ${existing.status}`,
      });
    }
    // Delivery evidence may only complete the handoff while the moved binding is still the current
    // one: a later user takeover must never be rolled back by a late retry.
    const control = yield* controlStore.getState(
      existing.source_environment_id as EnvironmentId,
      existing.source_thread_id as ThreadId,
    );
    const expectedVersion = existing.delivery_binding_version;
    const bindingStillMatches =
      control.state === "bot_managed" &&
      control.botId === existing.bot_id &&
      control.bindingId === existing.binding_id &&
      (expectedVersion === null || control.controlVersion === Number(expectedVersion));
    if (!bindingStillMatches) {
      return {
        handoffId,
        delivered: false,
        status: "pending_delivery",
        sessionId: existing.session_id,
        reason: "binding_version_mismatch",
      } satisfies MarkHandoffDeliveredResult;
    }
    const sessionId = optionalTrimmed(options?.sessionId) ?? existing.session_id;
    yield* database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          UPDATE bot_handoffs
          SET
            status = 'completed',
            delivery_status = 'delivered',
            delivered_at = ${nowIso},
            session_id = ${sessionId},
            updated_at = ${nowIso}
          WHERE handoff_id = ${handoffId}
            AND status = 'pending_delivery'
        `;
      }),
    );
    return {
      handoffId,
      delivered: true,
      status: "completed",
      sessionId,
      reason: null,
    } satisfies MarkHandoffDeliveredResult;
  });

  const dispatchWorkerForItem: BotHandoffService["Service"]["dispatchWorkerForItem"] = Effect.fn(
    "BotHandoffService.dispatchWorkerForItem",
  )(function* (input) {
    const idempotencyKey = input.idempotencyKey.trim();
    if (idempotencyKey.length === 0) {
      return yield* new BotHandoffValidationError({
        field: "idempotencyKey",
        reason: "must not be empty",
      });
    }
    if (!Number.isInteger(input.botEpoch) || input.botEpoch < 1) {
      return yield* new BotHandoffValidationError({
        field: "botEpoch",
        reason: "must be a positive integer",
      });
    }
    const normalized: DispatchWorkerForItemInput = {
      ...input,
      botId: input.botId.trim(),
      itemId: input.itemId.trim(),
      chatId: input.chatId.trim(),
      commandId: optionalTrimmed(input.commandId) ?? undefined,
      idempotencyKey,
    };
    if (
      normalized.botId.length === 0 ||
      normalized.itemId.length === 0 ||
      normalized.chatId.length === 0
    ) {
      return yield* new BotHandoffValidationError({
        field: "dispatchWorkerForItem",
        reason: "botId, itemId and chatId must not be empty",
      });
    }
    const dispatch = normalizedDispatchRequest(normalized);
    if (dispatch.dispatchId.length === 0) {
      return yield* new BotHandoffValidationError({
        field: "dispatchId",
        reason: "must not be empty",
      });
    }
    // The worker runs wherever `targetEnvironmentId` says; `workerEnvironmentId` is the origin of
    // the call. Comparing the two is what makes a peer dispatch cross-machine at all.
    const originEnvironmentId = input.originEnvironmentId ?? normalized.workerEnvironmentId;
    const crossMachine =
      input.remoteDispatchAdapter !== undefined ||
      String(dispatch.targetEnvironmentId) !== String(originEnvironmentId);
    // PeerForwarding refuses to forward attachments today. Report that capability gap honestly and
    // keep the original files instead of silently launching a worker without them. This runs
    // before the thread requirement: a cross-machine dispatch with attachments is refused for its
    // attachments, not for a thread id the caller could not have known.
    if (
      crossMachine &&
      dispatch.attachments.length > 0 &&
      input.remoteSupportsAttachments !== true
    ) {
      return yield* new BotHandoffCapabilityError({
        code: "attachments_unsupported",
        dispatchId: dispatch.dispatchId,
        reason:
          "A dispatch to a linked environment cannot carry attachments yet; the original files are preserved.",
        retryable: false,
        preservedFiles: dispatch.attachments,
      });
    }
    const adapter = input.remoteDispatchAdapter ?? input.localLaunchAdapter;
    if (dispatch.workerThreadId.length === 0 && adapter === undefined) {
      return yield* new BotHandoffCapabilityError({
        code: "capability_unavailable",
        dispatchId: dispatch.dispatchId,
        reason: crossMachine
          ? `Creating a worker thread on ${dispatch.targetEnvironmentId} requires a connected remote dispatch adapter; pass the reserved workerThreadId or connect the environment.`
          : "Creating a worker thread here requires a thread-launch adapter; pass the reserved workerThreadId.",
        retryable: true,
        preservedFiles: dispatch.attachments,
      });
    }
    const commandType = optionalTrimmed(input.commandType) ?? BOT_WORKER_DISPATCH_COMMAND_TYPE;
    const payloadDigest = BotActionOutbox.computePayloadDigest(normalized.payload);
    const attachmentsJson = serializeJson(dispatch.attachments);
    const knownThread = dispatch.workerThreadId.length > 0;
    const resolvedModelSelection = WorkerModelSelection.resolveWorkerDispatchModelSelection({
      explicitModelSelection: normalized.modelSelection,
      workerDefaultModelSelection: normalized.workerDefaultModelSelection,
      callerModelSelection: normalized.callerModelSelection,
      existingWorkerThread: knownThread,
    });
    const freshMetadata: WorkerModelSelection.WorkerDispatchMetadata = {
      version: 1,
      requestedModelSelection: normalized.modelSelection ?? null,
      modelSelection: resolvedModelSelection ?? null,
    };
    const payloadJson = WorkerModelSelection.encodeWorkerDispatchPayload(
      normalized.payload,
      freshMetadata,
    );

    // Phase 1: persist the dispatch identity before any side effect on the target environment.
    const persisted:
      | { readonly kind: "replayed"; readonly result: WorkerDispatchResult }
      | {
          readonly kind: "retrying";
          readonly result: WorkerDispatchResult;
          readonly bindingId: string;
          readonly outboxActionId: string;
          readonly storedProjectId: string | null;
          readonly storedWorkspaceRoot: string | null;
          readonly storedAttachments: ReadonlyArray<WorkerDispatchAttachment>;
          readonly storedPayload: unknown;
          readonly storedMetadata: WorkerModelSelection.WorkerDispatchMetadata | undefined;
        }
      | {
          readonly kind: "fresh";
          readonly result: WorkerDispatchResult;
          readonly bindingId: string;
          readonly outboxActionId: string;
        } = yield* database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const existingRows = yield* sql<WorkerRow>`
            SELECT *
            FROM bot_workers
            WHERE idempotency_key = ${idempotencyKey}
              OR (bot_id = ${dispatch.botId} AND dispatch_id = ${dispatch.dispatchId})
            LIMIT 2
          `;
        if (existingRows.length > 1) {
          return yield* new BotHandoffConflictError({
            entity: "worker",
            id: dispatch.dispatchId,
            reason: "dispatchId and idempotencyKey resolve to different worker records",
          });
        }
        const existing = existingRows[0];
        if (existing !== undefined) {
          if (!workerRequestMatches(existing, normalized, commandType, payloadDigest)) {
            return yield* new BotHandoffConflictError({
              entity: "worker",
              id: existing.worker_id,
              reason: "idempotencyKey was already used for a different worker dispatch",
            });
          }
          // A blank launch stopped after planning or with an unknown outcome (a crash or a lost
          // reply) re-invokes the same deterministic adapter with the persisted dispatch id and
          // command id so the target replays its own idempotent record.
          if (
            (!knownThread || adapter !== undefined) &&
            (existing.dispatch_status === "planned" ||
              existing.dispatch_status === "unknown_outcome")
          ) {
            const decodedExisting = WorkerModelSelection.decodeWorkerDispatchPayload(
              existing.payload_json,
            );
            return {
              kind: "retrying" as const,
              result: rowToWorkerDispatchResult(existing, false),
              bindingId: existing.binding_id,
              outboxActionId:
                existing.outbox_action_id.length > 0
                  ? existing.outbox_action_id
                  : newId("worker-action"),
              storedProjectId: optionalTrimmed(existing.project_id),
              storedWorkspaceRoot: optionalTrimmed(existing.workspace_root),
              storedAttachments: parseAttachmentsJson(existing.attachments_json ?? "[]"),
              storedPayload: decodedExisting.payload,
              storedMetadata: decodedExisting.metadata,
            };
          }
          return {
            kind: "replayed" as const,
            result: rowToWorkerDispatchResult(existing, true),
          };
        }

        yield* repository.getBot(normalized.botId);
        const item = yield* repository.getItem(normalized.itemId);
        if (item.botId !== normalized.botId || item.assigneeKind !== "bot") {
          return yield* new BotHandoffValidationError({
            field: "itemId",
            reason:
              item.botId !== normalized.botId
                ? "item belongs to another bot"
                : "item is currently assigned to the owner",
          });
        }
        const chatRows = yield* sql<{ readonly chat_id: string }>`
            SELECT chat_id
            FROM chats
            WHERE chat_id = ${normalized.chatId}
              AND bot_id = ${normalized.botId}
            LIMIT 1
          `;
        if (chatRows[0] === undefined) {
          return yield* new BotHandoffValidationError({
            field: "chatId",
            reason: "chat does not belong to the bot",
          });
        }

        const workerId = newId("worker");
        const bindingId = newId("binding");
        const outboxActionId = newId("worker-action");
        const nowIso = DateTime.formatIso(yield* DateTime.now);

        if (!knownThread) {
          yield* sql`
              INSERT INTO bot_workers (
                worker_id,
                idempotency_key,
                bot_id,
                item_id,
                chat_id,
                origin_chat_id,
                worker_environment_id,
                worker_thread_id,
                target_environment_id,
                dispatch_id,
                project_id,
                workspace_root,
                command_id,
                command_type,
                binding_id,
                outbox_action_id,
                bot_epoch,
                control_version,
                dispatch_status,
                attachments_json,
                payload_json,
                created_at,
                updated_at
              ) VALUES (
                ${workerId},
                ${idempotencyKey},
                ${dispatch.botId},
                ${dispatch.itemId},
                ${dispatch.chatId},
                ${dispatch.chatId},
                ${normalized.workerEnvironmentId},
                '',
                ${dispatch.targetEnvironmentId},
                ${dispatch.dispatchId},
                ${dispatch.projectId},
                ${dispatch.workspaceRoot},
                ${dispatch.commandId},
                ${commandType},
                ${bindingId},
                ${outboxActionId},
                ${normalized.botEpoch},
                0,
                'planned',
                ${attachmentsJson},
                ${payloadJson},
                ${nowIso},
                ${nowIso}
              )
            `;
          const insertedRows = yield* sql<WorkerRow>`
              SELECT * FROM bot_workers WHERE worker_id = ${workerId} LIMIT 1
            `;
          const inserted = insertedRows[0];
          if (inserted === undefined) {
            return yield* new BotHandoffConflictError({
              entity: "worker",
              id: workerId,
              reason: "worker row disappeared after insert",
            });
          }
          return {
            kind: "fresh" as const,
            result: rowToWorkerDispatchResult(inserted, false),
            bindingId,
            outboxActionId,
          };
        }

        const currentControl = yield* controlStore.getState(
          dispatch.targetEnvironmentId,
          dispatch.workerThreadId as ThreadId,
        );
        const rebinding =
          currentControl.state === "bot_managed" && currentControl.botId === dispatch.botId;
        const bound = rebinding
          ? yield* controlStore.rebindToBot(
              dispatch.targetEnvironmentId,
              dispatch.workerThreadId as ThreadId,
              dispatch.botId,
              bindingId,
              currentControl.controlVersion,
            )
          : yield* controlStore.bindToBot(
              dispatch.targetEnvironmentId,
              dispatch.workerThreadId as ThreadId,
              dispatch.botId,
              bindingId,
              currentControl.controlVersion,
            );
        // The worker thread acts through the bot's tools: write its pending binding now so its
        // first MCP call can pin the provider session it actually runs in.
        yield* upsertBotSessionBindingWithSql(sql, {
          botId: dispatch.botId,
          environmentId: dispatch.targetEnvironmentId,
          threadId: dispatch.workerThreadId as ThreadId,
        });
        if (rebinding) {
          yield* rebindBotSessionBindingWithSql(sql, {
            botId: dispatch.botId,
            environmentId: dispatch.targetEnvironmentId,
            threadId: dispatch.workerThreadId as ThreadId,
            bindingId,
            controlVersion: bound.controlVersion,
          });
        }

        const insertKnownThreadWorkerRow = Effect.fn(
          "BotHandoffService.insertKnownThreadWorkerRow",
        )(function* (outboxActionIdForRow: string) {
          const txSql = yield* SqlClient.SqlClient;
          yield* repository.linkItemResource({
            itemId: dispatch.itemId,
            kind: BOT_HANDOFF_WORKER_LINK_KIND,
            ref: `${dispatch.targetEnvironmentId}:${dispatch.workerThreadId}`,
            label: `Worker thread ${dispatch.workerThreadId} on ${dispatch.targetEnvironmentId}`,
          });
          const insertedAt = DateTime.formatIso(yield* DateTime.now);
          yield* txSql`
                INSERT INTO bot_workers (
                  worker_id,
                  idempotency_key,
                  bot_id,
                  item_id,
                  chat_id,
                  origin_chat_id,
                  worker_environment_id,
                  worker_thread_id,
                  target_environment_id,
                  dispatch_id,
                  project_id,
                  workspace_root,
                  command_id,
                  command_type,
                  binding_id,
                  outbox_action_id,
                  bot_epoch,
                  control_version,
                  dispatch_status,
                  attachments_json,
                  payload_json,
                  created_at,
                  updated_at
                ) VALUES (
                  ${workerId},
                  ${idempotencyKey},
                  ${dispatch.botId},
                  ${dispatch.itemId},
                  ${dispatch.chatId},
                  ${dispatch.chatId},
                  ${normalized.workerEnvironmentId},
                  ${dispatch.workerThreadId},
                  ${dispatch.targetEnvironmentId},
                  ${dispatch.dispatchId},
                  ${dispatch.projectId},
                  ${dispatch.workspaceRoot},
                  ${dispatch.commandId},
                  ${commandType},
                  ${bindingId},
                  ${outboxActionIdForRow},
                  ${normalized.botEpoch},
                  ${bound.controlVersion},
                  'planned',
                  ${attachmentsJson},
                  ${payloadJson},
                  ${insertedAt},
                  ${insertedAt}
                )
              `;
        });

        let resultOutboxActionId = outboxActionId;
        if (adapter === undefined) {
          const action: BotActionOutbox.BotOutboxActionInput = {
            actionId: outboxActionId,
            idempotencyKey,
            targetEnvironmentId: dispatch.targetEnvironmentId,
            targetThreadId: dispatch.workerThreadId as ThreadId,
            commandType,
            payload: WorkerModelSelection.withWorkerDispatchMetadata(
              normalized.payload,
              freshMetadata,
            ),
            operationId: dispatch.dispatchId,
            stepKey: "dispatch",
            commandId: dispatch.commandId,
            itemId: dispatch.itemId,
            botId: dispatch.botId,
            botEpoch: normalized.botEpoch,
            controlVersion: bound.controlVersion,
            bindingId,
            authority: yield* BotHomeWriterGuard.localOutboxAuthority(sql, {
              botId: dispatch.botId,
              localMachineId,
            }).pipe(Effect.orElseSucceed(() => "coordinator" as const)),
          };
          const enqueued = yield* BotActionOutbox.enqueueWithBusinessEffect(
            action,
            insertKnownThreadWorkerRow(outboxActionId),
          );
          resultOutboxActionId = enqueued.actionId;
        } else {
          // An adapter-backed dispatch records its completed outbox row only after the target
          // accepts the prompt; a pending row here would race the local drainer or stick rejected
          // when the adapter retries its own idempotent launch. The assigned id is still stored on
          // the worker row so a blocked/failed replay returns the same non-empty id.
          yield* insertKnownThreadWorkerRow(outboxActionId);
        }
        const insertedRows = yield* sql<WorkerRow>`
            SELECT * FROM bot_workers WHERE worker_id = ${workerId} LIMIT 1
          `;
        const inserted = insertedRows[0];
        if (inserted === undefined) {
          return yield* new BotHandoffConflictError({
            entity: "worker",
            id: workerId,
            reason: "worker row disappeared after insert",
          });
        }
        if (adapter === undefined) {
          yield* appendHandoffChangeWithSql(sql, {
            resourceKind: "item",
            resourceId: `worker:${workerId}`,
            botId: dispatch.botId,
            version: Math.max(1, bound.controlVersion),
            deleted: false,
          });
        }
        return {
          kind: "fresh" as const,
          result: {
            ...rowToWorkerDispatchResult(inserted, false),
            outboxActionId: resultOutboxActionId,
          },
          bindingId,
          outboxActionId: resultOutboxActionId,
        };
      }),
    );

    if (persisted.kind === "replayed" || adapter === undefined) {
      return persisted.result;
    }

    const storedThreadId =
      persisted.kind === "retrying" && persisted.result.workerThreadId.length > 0
        ? persisted.result.workerThreadId
        : null;
    const targetMetadata: WorkerModelSelection.WorkerDispatchMetadata =
      persisted.kind === "retrying"
        ? (persisted.storedMetadata ?? {
            version: 1,
            requestedModelSelection: normalized.modelSelection ?? null,
            modelSelection: normalized.modelSelection ?? null,
          })
        : freshMetadata;
    const targetModelSelection =
      persisted.kind === "retrying"
        ? persisted.storedMetadata !== undefined
          ? (persisted.storedMetadata.modelSelection ?? undefined)
          : normalized.modelSelection
        : resolvedModelSelection;
    const target: WorkerDispatchTarget = {
      dispatchId: persisted.kind === "retrying" ? persisted.result.dispatchId : dispatch.dispatchId,
      botId: dispatch.botId,
      itemId: dispatch.itemId,
      chatId: dispatch.chatId,
      commandId: persisted.kind === "retrying" ? persisted.result.commandId : dispatch.commandId,
      targetEnvironmentId: dispatch.targetEnvironmentId,
      projectId: persisted.kind === "retrying" ? persisted.storedProjectId : dispatch.projectId,
      workspaceRoot:
        persisted.kind === "retrying" ? persisted.storedWorkspaceRoot : dispatch.workspaceRoot,
      workerThreadId: knownThread ? (dispatch.workerThreadId as ThreadId) : storedThreadId,
      payload: persisted.kind === "retrying" ? persisted.storedPayload : normalized.payload,
      attachments:
        persisted.kind === "retrying" ? persisted.storedAttachments : dispatch.attachments,
      ...(targetModelSelection === undefined ? {} : { modelSelection: targetModelSelection }),
      ...(normalized.workspaceStrategy === undefined
        ? {}
        : { workspaceStrategy: normalized.workspaceStrategy }),
    };
    const outcome = yield* resolveWorkerDispatchOutcome(adapter, target);
    if (!outcome.ok) {
      const failedStatus: WorkerDispatchStatus =
        outcome.code === "unknown_outcome"
          ? "unknown_outcome"
          : outcome.code === "target_rejected" || outcome.code === "capability_unavailable"
            ? "blocked"
            : "failed";
      yield* database.transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE bot_workers
            SET dispatch_status = ${failedStatus}, updated_at = ${nowIso}
            WHERE worker_id = ${persisted.result.workerId}
          `;
          yield* rejectPendingOutboxAction(persisted.outboxActionId, outcome.message);
          yield* appendHandoffChangeWithSql(sql, {
            resourceKind: "item",
            resourceId: `worker:${persisted.result.workerId}`,
            botId: dispatch.botId,
            version: 1,
            deleted: false,
          });
        }),
      );
      return yield* new BotHandoffCapabilityError({
        code: outcome.code,
        dispatchId: target.dispatchId,
        reason: outcome.message,
        retryable: outcome.retryable ?? true,
        preservedFiles: target.attachments,
      });
    }
    const acceptedThreadId = outcome.threadId;
    if (knownThread && String(acceptedThreadId) !== dispatch.workerThreadId) {
      yield* database.transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE bot_workers
            SET dispatch_status = 'failed', updated_at = ${nowIso}
            WHERE worker_id = ${persisted.result.workerId}
          `;
          yield* rejectPendingOutboxAction(
            persisted.outboxActionId,
            `dispatch adapter accepted thread ${acceptedThreadId}, not the reserved ${dispatch.workerThreadId}`,
          );
          yield* appendHandoffChangeWithSql(sql, {
            resourceKind: "item",
            resourceId: `worker:${persisted.result.workerId}`,
            botId: dispatch.botId,
            version: 1,
            deleted: false,
          });
        }),
      );
      return yield* new BotHandoffCapabilityError({
        code: "target_rejected",
        dispatchId: target.dispatchId,
        reason: `dispatch adapter accepted thread ${acceptedThreadId}, not the reserved ${dispatch.workerThreadId}`,
        retryable: false,
        preservedFiles: target.attachments,
      });
    }

    // Phase 2a: make the new worker thread bot-managed and give its first bot tool call a session
    // binding before any prompt can start executing on it. A retry of an already-bound thread
    // reuses the existing control version instead of failing the transition.
    let boundVersion = persisted.result.controlVersion;
    if (!knownThread) {
      const currentControl = yield* controlStore.getState(
        dispatch.targetEnvironmentId,
        acceptedThreadId,
      );
      const alreadyBound =
        currentControl.state === "bot_managed" &&
        currentControl.botId === dispatch.botId &&
        currentControl.bindingId === persisted.bindingId;
      // A brand-new worker thread for this dispatch is user_owned. Any other pre-existing state
      // belongs to someone else — most often a user who took the thread over — and taking it back
      // would overwrite that ownership. The dispatch is recorded as blocked instead.
      if (!alreadyBound && currentControl.controlVersion > 0) {
        yield* database.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE bot_workers
              SET
                dispatch_status = 'blocked',
                worker_thread_id = ${acceptedThreadId},
                remote_thread_key = ${String(acceptedThreadId)},
                updated_at = ${nowIso}
              WHERE worker_id = ${persisted.result.workerId}
            `;
            yield* rejectPendingOutboxAction(
              persisted.outboxActionId,
              `Thread ${acceptedThreadId} belongs to ${currentControl.state}; the dispatch did not start there.`,
            ).pipe(Effect.ignore);
            yield* appendHandoffChangeWithSql(sql, {
              resourceKind: "item",
              resourceId: `worker:${persisted.result.workerId}`,
              botId: dispatch.botId,
              version: 1,
              deleted: false,
            });
          }),
        );
        return yield* new BotHandoffCapabilityError({
          code: "target_rejected",
          dispatchId: target.dispatchId,
          reason: `Worker thread ${acceptedThreadId} is ${currentControl.state}${currentControl.botId === null ? "" : ` by ${currentControl.botId}`}; refusing to overwrite its ownership.`,
          retryable: false,
          preservedFiles: target.attachments,
        });
      }
      boundVersion = yield* database.transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          let version = currentControl.controlVersion;
          if (!alreadyBound) {
            const bound = yield* controlStore.bindToBot(
              dispatch.targetEnvironmentId,
              acceptedThreadId,
              dispatch.botId,
              persisted.bindingId,
              currentControl.controlVersion,
            );
            version = bound.controlVersion;
          }
          yield* upsertBotSessionBindingWithSql(sql, {
            botId: dispatch.botId,
            environmentId: dispatch.targetEnvironmentId,
            threadId: acceptedThreadId,
          });
          yield* repository.linkItemResource({
            itemId: dispatch.itemId,
            kind: BOT_HANDOFF_WORKER_LINK_KIND,
            ref: `${dispatch.targetEnvironmentId}:${acceptedThreadId}`,
            label: `Worker thread ${acceptedThreadId} on ${dispatch.targetEnvironmentId}`,
          });
          yield* sql`
            UPDATE bot_workers
            SET
              worker_thread_id = ${acceptedThreadId},
              remote_thread_key = ${String(acceptedThreadId)},
              control_version = ${version},
              updated_at = ${nowIso}
            WHERE worker_id = ${persisted.result.workerId}
          `;
          return version;
        }),
      );
    }

    let promptSuccess: WorkerDispatchPromptSuccess;
    if ("deferredPrompt" in outcome) {
      const promptOutcome = yield* outcome.deferredPrompt({
        bindingId: persisted.bindingId,
        controlVersion: boundVersion,
        botEpoch: normalized.botEpoch,
      });
      if (!promptOutcome.ok) {
        const failedPromptStatus: WorkerDispatchStatus =
          promptOutcome.code === "unknown_outcome"
            ? "unknown_outcome"
            : promptOutcome.code === "target_rejected" ||
                promptOutcome.code === "capability_unavailable"
              ? "blocked"
              : "failed";
        yield* database.transaction(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE bot_workers
              SET
                dispatch_status = ${failedPromptStatus},
                worker_thread_id = ${acceptedThreadId},
                remote_thread_key = ${String(acceptedThreadId)},
                control_version = ${boundVersion},
                updated_at = ${nowIso}
              WHERE worker_id = ${persisted.result.workerId}
            `;
            yield* rejectPendingOutboxAction(persisted.outboxActionId, promptOutcome.message);
            yield* appendHandoffChangeWithSql(sql, {
              resourceKind: "item",
              resourceId: `worker:${persisted.result.workerId}`,
              botId: dispatch.botId,
              version: 1,
              deleted: false,
            });
          }),
        );
        return yield* new BotHandoffCapabilityError({
          code: promptOutcome.code,
          dispatchId: target.dispatchId,
          reason: promptOutcome.message,
          retryable: promptOutcome.retryable ?? true,
          preservedFiles: target.attachments,
        });
      }
      promptSuccess = promptOutcome;
    } else {
      promptSuccess = outcome;
    }

    // Phase 2b: record the command keys the target actually accepted. The prompt is already sent,
    // so the outbox action is recorded completed instead of sitting pending for the bot to send
    // the same work again.
    const launched = yield* database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const acceptedCommandKey = promptSuccess.acceptedCommandKey;
        const runId = promptSuccess.runId ?? null;
        const outboxActionId = yield* recordCompletedOutboxAction({
          localMachineId,
          action: {
            actionId: persisted.outboxActionId,
            idempotencyKey,
            targetEnvironmentId: dispatch.targetEnvironmentId,
            targetThreadId: acceptedThreadId,
            commandType,
            payload: WorkerModelSelection.withWorkerDispatchMetadata(
              target.payload,
              targetMetadata,
            ),
            operationId: target.dispatchId,
            stepKey: "dispatch",
            commandId: acceptedCommandKey,
            itemId: dispatch.itemId,
            botId: dispatch.botId,
            botEpoch: normalized.botEpoch,
            controlVersion: boundVersion,
            bindingId: persisted.bindingId,
          },
          acceptedCommandKey,
          runId,
          nowIso,
        });
        yield* sql`
          UPDATE bot_workers
          SET
            worker_thread_id = ${acceptedThreadId},
            remote_thread_key = ${String(acceptedThreadId)},
            remote_command_key = ${acceptedCommandKey},
            remote_run_id = ${runId},
            control_version = ${boundVersion},
            dispatch_status = 'launched',
            outbox_action_id = ${outboxActionId},
            updated_at = ${nowIso}
          WHERE worker_id = ${persisted.result.workerId}
        `;
        const rows = yield* sql<WorkerRow>`
          SELECT * FROM bot_workers WHERE worker_id = ${persisted.result.workerId} LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* new BotHandoffConflictError({
            entity: "worker",
            id: persisted.result.workerId,
            reason: "worker row disappeared after launch",
          });
        }
        yield* appendHandoffChangeWithSql(sql, {
          resourceKind: "item",
          resourceId: `worker:${persisted.result.workerId}`,
          botId: dispatch.botId,
          version: Math.max(1, boundVersion),
          deleted: false,
        });
        return rowToWorkerDispatchResult(row, false);
      }),
    );
    return launched;
  });

  const effectiveEnvironmentOf = (row: WorkerRow): EnvironmentId =>
    (row.target_environment_id || row.worker_environment_id) as EnvironmentId;

  const findWorkerByThread = (workerEnvironmentId: EnvironmentId, workerThreadId: ThreadId) =>
    database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<WorkerRow>`
          SELECT *
          FROM bot_workers
          WHERE (worker_environment_id = ${workerEnvironmentId}
              OR target_environment_id = ${workerEnvironmentId})
            AND worker_thread_id = ${workerThreadId}
          ORDER BY created_at DESC, worker_id DESC
          LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* new BotHandoffNotFoundError({
            entity: "worker",
            id: `${workerEnvironmentId}:${workerThreadId}`,
          });
        }
        return row;
      }),
    );

  const takeOverWorker: BotHandoffService["Service"]["takeOverWorker"] = Effect.fn(
    "BotHandoffService.takeOverWorker",
  )(function* (input) {
    const row = yield* findWorkerByThread(input.workerEnvironmentId, input.workerThreadId);
    const control = yield* controlStore.takeOverByUser(
      effectiveEnvironmentOf(row),
      input.workerThreadId,
    );
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        appendHandoffChangeWithSql(sql, {
          resourceKind: "item",
          resourceId: `thread:${input.workerThreadId}`,
          botId: row.bot_id,
          version: Math.max(1, control.controlVersion),
          deleted: false,
        }),
      ),
    );
    return { ...rowToWorkerRecord(row), control } satisfies WorkerWithControl;
  });

  const handBackWorker: BotHandoffService["Service"]["handBackWorker"] = Effect.fn(
    "BotHandoffService.handBackWorker",
  )(function* (input) {
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
      return yield* new BotHandoffValidationError({
        field: "expectedVersion",
        reason: "must be a non-negative integer",
      });
    }
    const row = yield* findWorkerByThread(input.workerEnvironmentId, input.workerThreadId);
    if (row.bot_id !== input.botId || row.binding_id !== input.bindingId) {
      return yield* new BotHandoffConflictError({
        entity: "worker",
        id: row.worker_id,
        reason: "handback botId/bindingId does not match the worker binding",
      });
    }
    const control = yield* controlStore.handBackToBot(
      effectiveEnvironmentOf(row),
      input.workerThreadId,
      input.botId,
      input.bindingId,
      input.expectedVersion,
    );
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        appendHandoffChangeWithSql(sql, {
          resourceKind: "item",
          resourceId: `thread:${input.workerThreadId}`,
          botId: row.bot_id,
          version: Math.max(1, control.controlVersion),
          deleted: false,
        }),
      ),
    );
    return { ...rowToWorkerRecord(row), control } satisfies WorkerWithControl;
  });

  const listWorkers: BotHandoffService["Service"]["listWorkers"] = Effect.fn(
    "BotHandoffService.listWorkers",
  )(function* (filter = {}) {
    const botId = optionalTrimmed(filter.botId);
    const itemId = optionalTrimmed(filter.itemId);
    const rows = yield* database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<WorkerRow>`
          SELECT *
          FROM bot_workers
          WHERE (${botId} IS NULL OR bot_id = ${botId})
            AND (${itemId} IS NULL OR item_id = ${itemId})
          ORDER BY created_at ASC, worker_id ASC
        `;
      }),
    );
    const workers: Array<WorkerWithControl> = [];
    for (const row of rows) {
      const control = yield* controlStore.getState(
        effectiveEnvironmentOf(row),
        row.worker_thread_id as ThreadId,
      );
      workers.push({ ...rowToWorkerRecord(row), control });
    }
    return workers;
  });

  const routeWorkerReport: BotHandoffService["Service"]["routeWorkerReport"] = Effect.fn(
    "BotHandoffService.routeWorkerReport",
  )(function* (input) {
    const body = input.body.trim();
    if (body.length === 0) {
      return yield* new BotHandoffValidationError({
        field: "body",
        reason: "must not be empty",
      });
    }
    const worker = yield* database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<WorkerRow>`
          SELECT *
          FROM bot_workers
          WHERE worker_id = ${input.workerId}
          LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined || row.bot_id !== input.botId) {
          return yield* new BotHandoffNotFoundError({
            entity: "worker",
            id: input.workerId,
          });
        }
        return row;
      }),
    );

    const reportClientRequestId = optionalTrimmed(input.clientRequestId);
    const reportKind = input.kind ?? "completed";
    const explicitRequested =
      input.explicitDeliveryChatId !== undefined && input.explicitDeliveryChatId !== null;
    const explicitChatId = optionalTrimmed(input.explicitDeliveryChatId);
    if (explicitRequested && explicitChatId === null) {
      return yield* new BotHandoffValidationError({
        field: "explicitDeliveryChatId",
        reason: "must not be empty",
      });
    }

    const resolvedRecipient = yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        resolveItemRecipientWithSql(sql, worker.item_id),
      ),
    );
    if (resolvedRecipient.kind === "missing") {
      return yield* new BotRepository.BotNotFoundError({
        entity: "item",
        id: worker.item_id,
      });
    }
    const itemClosed = resolvedRecipient.kind === "closed";
    const recipientBotId =
      resolvedRecipient.kind === "bot" ? resolvedRecipient.botId : resolvedRecipient.item.bot_id;
    const recipientChatId = resolvedRecipient.kind === "bot" ? resolvedRecipient.chatId : null;
    const recipientAssignmentVersion =
      resolvedRecipient.kind === "owner" ? 0 : resolvedRecipient.assignmentVersion;

    // Re-read whether the worker still owns its thread. A late report is history: it may not
    // touch an item the owner archived, and it may not speak for a thread someone took over.
    const retainedByOwnership = yield* Effect.gen(function* () {
      if (itemClosed) return true;
      const workerThreadId = optionalTrimmed(worker.worker_thread_id);
      if (workerThreadId === null) return false;
      const control = yield* controlStore.getState(
        effectiveEnvironmentOf(worker),
        workerThreadId as ThreadId,
      );
      const stillOwned =
        control.state === "bot_managed" &&
        control.botId === worker.bot_id &&
        control.bindingId === worker.binding_id;
      return !stillOwned;
    }).pipe(Effect.orElseSucceed(() => true));

    const chats = yield* repository
      .listChats(recipientBotId)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotRepository.ChatRecord>));
    const homeChat = chats.find((chat) => chat.kind === "home" && chat.status === "open");

    let target:
      | {
          readonly chatId: string;
          readonly sessionId: string;
          readonly destination: "chat" | "home";
          readonly handedOver: boolean;
        }
      | undefined;
    if (explicitChatId !== null) {
      // Explicit delivery targets fail honestly instead of being silently rerouted to Home.
      const explicitChat = chats.find((chat) => chat.chatId === explicitChatId);
      const deliverable =
        explicitChat !== undefined &&
        explicitChat.botId === recipientBotId &&
        explicitChat.status === "open";
      if (!deliverable) {
        return {
          ok: false,
          workerId: worker.worker_id,
          botId: worker.bot_id,
          itemId: worker.item_id,
          commentId: null,
          error: "target_chat_missing",
        } satisfies WorkerReportRouteResult;
      }
      target = {
        chatId: explicitChatId,
        sessionId: explicitChatId,
        destination: explicitChat.kind === "home" ? "home" : "chat",
        handedOver: false,
      };
    } else if (resolvedRecipient.kind === "owner") {
      const preserved =
        resolvedRecipient.item.chat_id === null
          ? undefined
          : chats.find(
              (chat) =>
                chat.chatId === resolvedRecipient.item.chat_id &&
                chat.botId === recipientBotId &&
                chat.status === "open" &&
                (chat.kind === "home" || chat.kind === "side"),
            );
      const chosen = preserved ?? homeChat;
      if (chosen === undefined) {
        return {
          ok: false,
          workerId: worker.worker_id,
          botId: worker.bot_id,
          itemId: worker.item_id,
          commentId: null,
          error: "target_chat_missing",
        } satisfies WorkerReportRouteResult;
      }
      target = {
        chatId: chosen.chatId,
        sessionId: chosen.chatId,
        destination: chosen.kind === "home" ? "home" : "chat",
        handedOver: false,
      };
    } else if (recipientBotId !== worker.bot_id) {
      // Reassigned to another Bot: ignore the old worker chat and route to the new assignee's
      // current Home/item chat (or the validated explicit chat), never the old Bot's chat.
      const desired =
        recipientChatId === null
          ? undefined
          : chats.find(
              (chat) =>
                chat.chatId === recipientChatId &&
                chat.botId === recipientBotId &&
                chat.status === "open",
            );
      const route: MailRouteResult = routeWorkerMail({
        ownerChat: desired === undefined ? null : chatToTarget(desired),
        home:
          homeChat === undefined
            ? { id: "", kind: "home" as const, open: false, sessionId: null }
            : chatToTarget(homeChat),
      });
      if (!route.ok) {
        return {
          ok: false,
          workerId: worker.worker_id,
          botId: worker.bot_id,
          itemId: worker.item_id,
          commentId: null,
          error: route.error,
        } satisfies WorkerReportRouteResult;
      }
      target = {
        chatId: route.chatId,
        sessionId: route.sessionId,
        destination: route.destination,
        handedOver:
          route.handedOver || (recipientChatId !== null && recipientChatId !== route.chatId),
      };
    } else {
      // Same Bot: the worker's active chat is its delivery route. closeSideChat moves it to the
      // bot's open Home chat while keeping origin_chat_id as provenance.
      const deliveryChatId = optionalTrimmed(worker.chat_id) ?? optionalTrimmed(input.originChatId);
      const deliveryChat = chats.find((chat) => chat.chatId === deliveryChatId);
      const migrated =
        worker.origin_chat_id !== null &&
        worker.origin_chat_id !== undefined &&
        worker.chat_id !== worker.origin_chat_id;
      const route: MailRouteResult = routeWorkerMail({
        ownerChat: deliveryChat === undefined ? null : chatToTarget(deliveryChat),
        home:
          homeChat === undefined
            ? { id: "", kind: "home" as const, open: false, sessionId: null }
            : chatToTarget(homeChat),
      });
      if (!route.ok) {
        return {
          ok: false,
          workerId: worker.worker_id,
          botId: worker.bot_id,
          itemId: worker.item_id,
          commentId: null,
          error: route.error,
        } satisfies WorkerReportRouteResult;
      }
      const handedOver = route.handedOver || migrated;
      const destination =
        migrated && route.destination === "chat" && deliveryChat?.kind === "home"
          ? ("home" as const)
          : route.destination;
      target = {
        chatId: route.chatId,
        sessionId: route.sessionId,
        destination,
        handedOver,
      };
    }

    const bot = yield* repository
      .getBot(recipientBotId)
      .pipe(Effect.catchTags({ BotNotFoundError: () => Effect.succeed(null) }));

    // Only the active coordinator drains a local wake. On Home, a bot coordinated by another
    // machine still enqueues an authority=home wake so H's outbox can forward it.
    const coordinatorRoute =
      resolvedRecipient.kind === "bot" && !itemClosed
        ? yield* database.transaction(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const local = optionalTrimmed(localMachineId);
              const homeVerdict = yield* BotHomeWriterGuard.classifyLocalHomeWriter(sql, {
                botId: recipientBotId,
                localMachineId: local,
              });
              const authority =
                homeVerdict.kind === "local" ? ("home" as const) : ("coordinator" as const);
              const rows = yield* sql<{
                readonly active_machine_id: string;
                readonly active_epoch: number;
                readonly status: string;
              }>`
                SELECT active_machine_id, active_epoch, status
                FROM bot_coordinator_state
                WHERE bot_id = ${recipientBotId}
                LIMIT 1
              `;
              const row = rows[0];
              const fallbackEpoch = bot?.activeEpoch ?? 1;
              if (row === undefined) {
                return {
                  localCoordinator: true,
                  homeForwarding: false,
                  targetEnvironmentId: local,
                  epoch: fallbackEpoch,
                  authority,
                };
              }
              const activeMachine = optionalTrimmed(row.active_machine_id);
              const activeCoordinator =
                row.status === "active" &&
                activeMachine !== null &&
                !BotTurnRouter.isBotCoordinatorSentinelMachineId(activeMachine);
              const localCoordinator =
                activeCoordinator && local !== null && activeMachine === local;
              const homeForwarding =
                activeCoordinator &&
                homeVerdict.kind === "local" &&
                local !== null &&
                activeMachine !== local;
              const parsedEpoch = Number(row.active_epoch);
              return {
                localCoordinator,
                homeForwarding,
                targetEnvironmentId: localCoordinator
                  ? local
                  : homeForwarding
                    ? activeMachine
                    : null,
                epoch:
                  Number.isFinite(parsedEpoch) && parsedEpoch > 0 ? parsedEpoch : fallbackEpoch,
                authority,
              };
            }),
          )
        : {
            localCoordinator: false,
            homeForwarding: false,
            targetEnvironmentId: null,
            epoch: bot?.activeEpoch ?? 1,
            authority: "coordinator" as const,
          };
    const deliveryUnavailable =
      resolvedRecipient.kind === "bot" &&
      !(coordinatorRoute.localCoordinator || coordinatorRoute.homeForwarding);
    const historyOnly = retainedByOwnership || deliveryUnavailable;
    const effectiveCommentRequestId =
      reportClientRequestId ??
      `worker-report:${NodeCrypto.createHash("sha256")
        .update(`${worker.worker_id}\u0000${reportKind}\u0000${body}`)
        .digest("hex")
        .slice(0, 32)}`;
    const addComment = repository.addItemComment({
      itemId: worker.item_id,
      authorKind: "worker",
      authorId: worker.worker_id,
      body,
      ...(historyOnly ? { touchActivity: false } : {}),
      clientRequestId: effectiveCommentRequestId,
    });
    const wakeEligible =
      resolvedRecipient.kind === "bot" &&
      reportKind !== "progress" &&
      !retainedByOwnership &&
      !deliveryUnavailable;
    let comment: BotRepository.ItemCommentRecord | null = null;
    let wakeAction: BotActionOutbox.BotOutboxAction | null = null;
    if (
      wakeEligible &&
      bot?.status === "active" &&
      (coordinatorRoute.localCoordinator || coordinatorRoute.homeForwarding) &&
      coordinatorRoute.targetEnvironmentId !== null
    ) {
      const wakeEnvironmentId = coordinatorRoute.targetEnvironmentId;
      const wakeKey = NodeCrypto.createHash("sha256")
        .update(`${worker.worker_id}\u0000${effectiveCommentRequestId}\u0000${recipientBotId}`)
        .digest("hex")
        .slice(0, 32);
      const actionId = `worker-report:${wakeKey}`;
      const enqueued = yield* database.transaction(
        Effect.gen(function* () {
          const existing = yield* BotActionOutbox.get(actionId);
          if (Option.isSome(existing)) {
            return {
              action: existing.value,
              businessResult: yield* addComment,
            } as const;
          }
          return yield* BotActionOutbox.enqueueWithBusinessEffectResult(
            {
              actionId,
              idempotencyKey: actionId,
              targetEnvironmentId: wakeEnvironmentId,
              targetThreadId: null,
              commandType: BOT_WORKER_REPORT_WAKE_COMMAND_TYPE,
              payload: {
                workerId: worker.worker_id,
                workerBotId: worker.bot_id,
                recipientBotId,
                assignmentVersion: recipientAssignmentVersion,
                itemId: worker.item_id,
                kind: reportKind,
                body,
                explicitDeliveryChatId: explicitChatId,
              },
              itemId: worker.item_id,
              botId: recipientBotId,
              botEpoch: coordinatorRoute.epoch,
              authority: coordinatorRoute.authority,
            },
            addComment,
          );
        }),
      );
      wakeAction = enqueued.action;
      comment = enqueued.businessResult ?? (yield* addComment);
    }
    if (comment === null) {
      comment = yield* addComment;
    }
    yield* database.transaction(
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.gen(function* () {
          yield* appendHandoffChangeWithSql(sql, {
            resourceKind: "item",
            resourceId: `worker:${worker.worker_id}`,
            botId: worker.bot_id,
            version: 1,
            deleted: false,
          });
          if (recipientBotId !== worker.bot_id) {
            yield* appendHandoffChangeWithSql(sql, {
              resourceKind: "item",
              resourceId: `worker:${worker.worker_id}`,
              botId: recipientBotId,
              version: 1,
              deleted: false,
            });
          }
        }),
      ),
    );
    const wakeDelivered =
      wakeAction !== null &&
      (wakeAction.status === "accepted" || wakeAction.status === "completed");
    return {
      ok: true,
      workerId: worker.worker_id,
      botId: worker.bot_id,
      itemId: worker.item_id,
      commentId: comment.commentId,
      chatId: target.chatId,
      sessionId: target.sessionId,
      destination: target.destination,
      handedOver: target.handedOver,
      wakeDelivered,
      retainedOnly: retainedByOwnership || deliveryUnavailable,
    } satisfies WorkerReportRouteResult;
  });

  return BotHandoffService.of({
    handOffThread,
    markHandoffDelivered,
    dispatchWorkerForItem,
    takeOverWorker,
    handBackWorker,
    listWorkers,
    routeWorkerReport,
  });
});

export const layer: Layer.Layer<
  BotHandoffService,
  never,
  | BotRepository.BotRepository
  | BotService.BotService
  | ThreadControlStore.ThreadControlStore
  | BotPersistence.BotDatabase
> = Layer.effect(BotHandoffService, make);
