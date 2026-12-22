// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local handoff and worker ids; ids are not replay seeds or credentials.
import * as NodeCrypto from "node:crypto";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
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
import { upsertBotSessionBindingWithSql } from "../mcp/BotMcpService.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotService from "../runtime/BotService.ts";
import * as BotRepository from "../store/BotRepository.ts";

export const BOT_WORKER_DISPATCH_COMMAND_TYPE = "bot.worker.dispatch";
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
}

export type HandoffNotifyResult = string | Promise<string> | Effect.Effect<string, Error, never>;

export type HandoffNotify = (notification: HandoffNotification) => HandoffNotifyResult;

export interface HandOffThreadInput {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceThreadId: ThreadId;
  readonly messagePosition: number;
  readonly target: HandOffTarget;
  readonly goal?: string | null | undefined;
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
}

export interface DispatchWorkerForItemInput {
  readonly botId: string;
  readonly itemId: string;
  readonly chatId: string;
  readonly workerEnvironmentId: EnvironmentId;
  readonly workerThreadId: ThreadId;
  readonly commandId: string;
  readonly payload: unknown;
  readonly botEpoch: number;
  readonly idempotencyKey: string;
  readonly commandType?: string | undefined;
}

export interface WorkerDispatchResult {
  readonly workerId: string;
  readonly botId: string;
  readonly itemId: string;
  readonly chatId: string;
  readonly workerEnvironmentId: EnvironmentId;
  readonly workerThreadId: ThreadId;
  readonly commandId: string;
  readonly bindingId: string;
  readonly outboxActionId: string;
  readonly botEpoch: number;
  readonly controlVersion: number;
  readonly replayed: boolean;
}

export interface BotWorkerRecord {
  readonly workerId: string;
  readonly idempotencyKey: string;
  readonly botId: string;
  readonly itemId: string;
  readonly chatId: string;
  readonly workerEnvironmentId: EnvironmentId;
  readonly workerThreadId: ThreadId;
  readonly commandId: string;
  readonly commandType: string;
  readonly bindingId: string;
  readonly outboxActionId: string;
  readonly botEpoch: number;
  readonly controlVersion: number;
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
  readonly originChatId: string;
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
  | BotRepository.BotRepositoryError
  | ThreadControlStore.ThreadControlError
  | BotActionOutbox.BotOutboxError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | SqlError.SqlError;

export const initBotHandoffSchema = Effect.fn("BotHandoffService.initBotHandoffSchema")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`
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
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'completed')),
      failure_stage TEXT,
      failure_placement TEXT,
      failure_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_handoffs_source_idx
    ON bot_handoffs (source_environment_id, source_thread_id)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_workers (
      worker_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      bot_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      worker_environment_id TEXT NOT NULL,
      worker_thread_id TEXT NOT NULL,
      command_id TEXT NOT NULL,
      command_type TEXT NOT NULL,
      binding_id TEXT NOT NULL,
      outbox_action_id TEXT NOT NULL,
      bot_epoch INTEGER NOT NULL,
      control_version INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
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
}

interface WorkerRow {
  readonly worker_id: string;
  readonly idempotency_key: string;
  readonly bot_id: string;
  readonly item_id: string;
  readonly chat_id: string;
  readonly worker_environment_id: string;
  readonly worker_thread_id: string;
  readonly command_id: string;
  readonly command_type: string;
  readonly binding_id: string;
  readonly outbox_action_id: string;
  readonly bot_epoch: number;
  readonly control_version: number;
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
  });

const sideChatIdForHandoff = (handoffId: string): string => `chat-${handoffId}-side`;

const rowToHandoffResult = (row: HandoffRow, replayed: boolean): HandoffResult => ({
  handoffId: row.handoff_id,
  botId: row.bot_id,
  chatId: row.chat_id ?? "",
  itemId: row.item_id,
  bindingId: row.binding_id,
  replayed,
});

const rowToWorkerRecord = (row: WorkerRow): BotWorkerRecord => ({
  workerId: row.worker_id,
  idempotencyKey: row.idempotency_key,
  botId: row.bot_id,
  itemId: row.item_id,
  chatId: row.chat_id,
  workerEnvironmentId: row.worker_environment_id as EnvironmentId,
  workerThreadId: row.worker_thread_id as ThreadId,
  commandId: row.command_id,
  commandType: row.command_type,
  bindingId: row.binding_id,
  outboxActionId: row.outbox_action_id,
  botEpoch: Number(row.bot_epoch),
  controlVersion: Number(row.control_version),
  payload: parseJson(row.payload_json),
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
  commandId: row.command_id,
  bindingId: row.binding_id,
  outboxActionId: row.outbox_action_id,
  botEpoch: Number(row.bot_epoch),
  controlVersion: Number(row.control_version),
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

const workerRequestMatches = (
  row: WorkerRow,
  input: DispatchWorkerForItemInput,
  commandType: string,
  payloadDigest: string,
): boolean => {
  let storedPayloadDigest: string;
  try {
    storedPayloadDigest = BotActionOutbox.computePayloadDigest(parseJson(row.payload_json));
  } catch {
    return false;
  }
  return (
    row.bot_id === input.botId &&
    row.item_id === input.itemId &&
    row.chat_id === input.chatId &&
    row.worker_environment_id === input.workerEnvironmentId &&
    row.worker_thread_id === input.workerThreadId &&
    row.command_id === input.commandId &&
    row.command_type === commandType &&
    row.bot_epoch === input.botEpoch &&
    row.idempotency_key === input.idempotencyKey &&
    storedPayloadDigest === payloadDigest
  );
};

const notifyPromise = (notify: HandoffNotify, input: HandoffNotification): Promise<string> => {
  const result = notify(input);
  if (Effect.isEffect(result)) {
    const effect = result as Effect.Effect<string, Error, never>;
    return Effect.runPromiseExit(effect).then((exit) => {
      if (Exit.isSuccess(exit)) return exit.value;
      throw Cause.squash(exit.cause);
    });
  }
  if (result instanceof Promise) {
    return result;
  }
  return Promise.resolve(result);
};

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

const make = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;
  const bots = yield* BotService.BotService;
  const controlStore = yield* ThreadControlStore.ThreadControlStore;
  const database = yield* BotPersistence.BotDatabase;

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

    const goal = normalizeGoal(input.goal);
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
          if (existing.status === "completed") {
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
      const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
      let botId = row.bot_id;
      let chatId: string | null = row.chat_id;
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
        });
        botId = created.bot.botId;
        chatId = chatId ?? created.homeChat.chatId;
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
          notify: async () => notifyPromise(input.notifyBot, notification),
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

      yield* database.transaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE bot_handoffs
            SET
              status = 'completed',
              session_id = ${outcome.sessionId},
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
        }),
      );

      return {
        handoffId,
        botId,
        chatId,
        itemId,
        bindingId,
        replayed: false,
      } satisfies HandoffResult;
    });

    return yield* flow.pipe(
      Effect.onError(() =>
        markPendingHandoffFailed(handoffId, "handoff did not complete").pipe(Effect.ignore),
      ),
    );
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
    if (input.commandId.trim().length === 0) {
      return yield* new BotHandoffValidationError({
        field: "commandId",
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
      commandId: input.commandId.trim(),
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
    const commandType = optionalTrimmed(input.commandType) ?? BOT_WORKER_DISPATCH_COMMAND_TYPE;
    const payloadJson = serializeJson(normalized.payload);
    const payloadDigest = BotActionOutbox.computePayloadDigest(normalized.payload);

    return yield* database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const existingRows = yield* sql<WorkerRow>`
          SELECT *
          FROM bot_workers
          WHERE idempotency_key = ${idempotencyKey}
          LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined) {
          if (!workerRequestMatches(existing, normalized, commandType, payloadDigest)) {
            return yield* new BotHandoffConflictError({
              entity: "worker",
              id: existing.worker_id,
              reason: "idempotencyKey was already used for a different worker dispatch",
            });
          }
          return rowToWorkerDispatchResult(existing, true);
        }

        yield* repository.getBot(normalized.botId);
        const item = yield* repository.getItem(normalized.itemId);
        if (item.botId !== normalized.botId) {
          return yield* new BotHandoffValidationError({
            field: "itemId",
            reason: "item belongs to another bot",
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
        const currentControl = yield* controlStore.getState(
          normalized.workerEnvironmentId,
          normalized.workerThreadId,
        );
        const bound = yield* controlStore.bindToBot(
          normalized.workerEnvironmentId,
          normalized.workerThreadId,
          normalized.botId,
          bindingId,
          currentControl.controlVersion,
        );
        // The worker thread acts through the bot's tools: write its pending binding now so its
        // first MCP call can pin the provider session it actually runs in.
        yield* upsertBotSessionBindingWithSql(sql, {
          botId: normalized.botId,
          environmentId: normalized.workerEnvironmentId,
          threadId: normalized.workerThreadId,
        });

        const action: BotActionOutbox.BotOutboxActionInput = {
          actionId: outboxActionId,
          idempotencyKey,
          targetEnvironmentId: normalized.workerEnvironmentId,
          targetThreadId: normalized.workerThreadId,
          commandType,
          payload: normalized.payload,
          itemId: normalized.itemId,
          botId: normalized.botId,
          botEpoch: normalized.botEpoch,
          controlVersion: bound.controlVersion,
          bindingId,
        };

        const enqueued = yield* BotActionOutbox.enqueueWithBusinessEffect(
          action,
          Effect.gen(function* () {
            const txSql = yield* SqlClient.SqlClient;
            yield* repository.linkItemResource({
              itemId: normalized.itemId,
              kind: BOT_HANDOFF_WORKER_LINK_KIND,
              ref: `${normalized.workerEnvironmentId}:${normalized.workerThreadId}`,
              label: `Worker thread ${normalized.workerThreadId} on ${normalized.workerEnvironmentId}`,
            });
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            yield* txSql`
              INSERT INTO bot_workers (
                worker_id,
                idempotency_key,
                bot_id,
                item_id,
                chat_id,
                worker_environment_id,
                worker_thread_id,
                command_id,
                command_type,
                binding_id,
                outbox_action_id,
                bot_epoch,
                control_version,
                payload_json,
                created_at,
                updated_at
              ) VALUES (
                ${workerId},
                ${idempotencyKey},
                ${normalized.botId},
                ${normalized.itemId},
                ${normalized.chatId},
                ${normalized.workerEnvironmentId},
                ${normalized.workerThreadId},
                ${normalized.commandId},
                ${commandType},
                ${bindingId},
                ${outboxActionId},
                ${normalized.botEpoch},
                ${bound.controlVersion},
                ${payloadJson},
                ${nowIso},
                ${nowIso}
              )
            `;
          }),
        );

        return {
          workerId,
          botId: normalized.botId,
          itemId: normalized.itemId,
          chatId: normalized.chatId,
          workerEnvironmentId: normalized.workerEnvironmentId,
          workerThreadId: normalized.workerThreadId,
          commandId: normalized.commandId,
          bindingId,
          outboxActionId: enqueued.actionId,
          botEpoch: normalized.botEpoch,
          controlVersion: bound.controlVersion,
          replayed: false,
        } satisfies WorkerDispatchResult;
      }),
    );
  });

  const findWorkerByThread = (workerEnvironmentId: EnvironmentId, workerThreadId: ThreadId) =>
    database.transaction(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<WorkerRow>`
          SELECT *
          FROM bot_workers
          WHERE worker_environment_id = ${workerEnvironmentId}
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
      input.workerEnvironmentId,
      input.workerThreadId,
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
      input.workerEnvironmentId,
      input.workerThreadId,
      input.botId,
      input.bindingId,
      input.expectedVersion,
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
        row.worker_environment_id as EnvironmentId,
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

    const homeChat = yield* bots.openOrGetHomeChat(input.botId);
    const chats = yield* repository.listChats(input.botId);
    const originChat = chats.find((chat) => chat.chatId === input.originChatId);
    const route: MailRouteResult = routeWorkerMail({
      ownerChat: originChat === undefined ? null : chatToTarget(originChat),
      home: chatToTarget(homeChat),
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
    const comment = yield* repository.addItemComment({
      itemId: worker.item_id,
      authorKind: "worker",
      authorId: worker.worker_id,
      body,
    });
    return {
      ok: true,
      workerId: worker.worker_id,
      botId: worker.bot_id,
      itemId: worker.item_id,
      commentId: comment.commentId,
      chatId: route.chatId,
      sessionId: route.sessionId,
      destination: route.destination,
      handedOver: route.handedOver,
    } satisfies WorkerReportRouteResult;
  });

  return BotHandoffService.of({
    handOffThread,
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
