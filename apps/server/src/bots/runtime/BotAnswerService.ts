import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { computeCanonicalPayloadDigest, Decision, OriginalRequest } from "../core/BotCoreTypes.ts";
import * as BotActionOutbox from "../outbox/BotActionOutbox.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotHomeWriterGuard from "../store/BotHomeWriterGuard.ts";
import * as BotRepository from "../store/BotRepository.ts";
import { resolveItemRecipientWithSql } from "../items/BotItemReassignment.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";

/**
 * The single authoritative pending-decision handler (architecture §6 答复).
 *
 * A decision is recorded once, atomically, together with its delivery intent. Any other device
 * that answers the same wait afterwards learns it is resolved and creates nothing, so a request
 * resumes exactly once even when desktop and mobile race.
 */

export const BOT_ANSWER_OPERATION = "bots.answer" as const;
export const BOT_ANSWER_DELIVERY_STEP = "deliver" as const;

/** Stable business keys; they are what makes a retry or a second device harmless. */
export const botAnswerOperationId = (waitId: string): string => `answer:${waitId}`;
export const botAnswerCommandId = (waitId: string): string => `command:bot:answer:${waitId}`;
export const botAnswerActionId = (waitId: string): string =>
  `${botAnswerOperationId(waitId)}:${BOT_ANSWER_DELIVERY_STEP}`;

/**
 * Human-facing Bot questions. `metadata.ask` wins over `kind`, because the MCP ask tool records
 * how the owner answers there; a `decision`/`owner-action` ask without it is still a question.
 */
export const BOT_QUESTION_WAIT_KINDS: ReadonlySet<string> = new Set([
  "owner",
  "needs_you",
  "question",
  "decision",
  "approval",
  "owner-action",
]);

/** Requests a provider run is blocked on. They are only answerable through a native origin. */
export const NATIVE_REQUEST_WAIT_KINDS: ReadonlySet<string> = new Set([
  "approval",
  "native_request",
  "native_approval",
]);

/** Passive waits: visible, never on the needs-you badge, never answerable by a human decision. */
export const EVENT_WAIT_KINDS: ReadonlySet<string> = new Set([
  "event",
  "external",
  "external_ci",
  "ci",
  "timer",
]);

export class BotAnswerValidationError extends Schema.TaggedError<BotAnswerValidationError>()(
  "BotAnswerValidationError",
  {
    field: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid ${this.field}: ${this.reason}.`;
  }
}

export const BOT_ANSWER_CONFLICT_REASONS = [
  "client_request_id_reused",
  "version_conflict",
  "request_in_progress",
  "already_resolved",
] as const;
export type BotAnswerConflictReason = (typeof BOT_ANSWER_CONFLICT_REASONS)[number];

export class BotAnswerConflictError extends Schema.TaggedError<BotAnswerConflictError>()(
  "BotAnswerConflictError",
  {
    reason: Schema.Literals(BOT_ANSWER_CONFLICT_REASONS),
    botId: Schema.optional(Schema.String),
    waitId: Schema.optional(Schema.String),
    clientRequestId: Schema.optional(Schema.String),
    expectedVersion: Schema.optional(Schema.Number),
    actualVersion: Schema.optional(Schema.Number),
  },
) {
  override get message(): string {
    return `Bot answer for wait ${this.waitId ?? "<unknown>"} conflicts (${this.reason}).`;
  }
}

export class BotAnswerStorageError extends Schema.TaggedError<BotAnswerStorageError>()(
  "BotAnswerStorageError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Bot answer storage operation ${this.operation} failed.`;
  }
}

export type BotAnswerError =
  | BotAnswerConflictError
  | BotAnswerValidationError
  | BotAnswerStorageError
  | BotActionOutbox.BotOutboxError
  | BotRepository.BotNotFoundError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | SqlError.SqlError;

export type AnswerDecision = Decision;
export type AnswerOriginalRequest = OriginalRequest;

/** How a wait is answered, decided by its kind plus its recorded origin. */
export type BotAnswerWaitClassification =
  | { readonly kind: "bot_question" }
  | { readonly kind: "native_runtime_request"; readonly origin: AnswerOriginalRequest }
  | { readonly kind: "event_wait" }
  | { readonly kind: "unsupported"; readonly reason: string };

/**
 * What the target environment says about the exact request a decision was created for. `live`
 * alone is not enough: the run id must still be the original run.
 */
export type NativeOriginalRequestStatus =
  | { readonly state: "live"; readonly runId?: RunId | undefined }
  | { readonly state: "ended"; readonly reason?: string | undefined }
  | { readonly state: "version_mismatch"; readonly actualVersion: number }
  | { readonly state: "unknown"; readonly reason?: string | undefined };

export interface AnswerDecisionInput {
  readonly kind: "approve" | "reject" | "answer";
  readonly text?: string | undefined;
}

export interface AnswerWaitSnapshot {
  readonly waitId: string;
  readonly botId: string;
  readonly kind: string;
  readonly status: BotRepository.WaitStatus;
  readonly version: number;
  readonly resolution: string | null;
  readonly resolvedAt: string | null;
  readonly decision: AnswerDecision | null;
}

export interface AnswerItemSnapshot {
  readonly itemId: string;
  readonly status: BotRepository.ItemStatus;
  readonly version: number;
}

export type BotAnswerOutcome = "applied" | "already_resolved" | "stale_original_request";

export interface AnswerResult {
  readonly outcome: BotAnswerOutcome;
  readonly applied: boolean;
  readonly replayed: boolean;
  readonly alreadyResolved: boolean;
  readonly botId: string;
  readonly waitId: string;
  readonly wait: AnswerWaitSnapshot;
  readonly item: AnswerItemSnapshot | null;
  /** The one outbox action this decision created, when its target was resolvable. */
  readonly deliveryActionId: string | null;
  readonly deliveryCommandId: string | null;
  readonly deliveryDeferredReason: string | null;
  readonly resolvedBy: {
    readonly callerNamespace: string;
    readonly clientRequestId: string;
    readonly decision: AnswerDecision;
    readonly resolvedAt: string;
  } | null;
  readonly staleOriginalRequest: boolean;
  readonly notice: string | null;
}

export interface AnswerPendingInput {
  readonly callerNamespace: string;
  readonly botId: string;
  readonly waitId: string;
  /** The wait version the client is answering; a mismatch means it answered a superseded ask. */
  readonly expectedVersion?: number | undefined;
  readonly clientRequestId: string;
  readonly decision: AnswerDecisionInput;
  /** A caller that must own the resolution gets a typed conflict instead of `already_resolved`. */
  readonly requireApply?: boolean | undefined;
  /**
   * A live probe of the original native request. It runs before the decision transaction, so no
   * lock is held while another machine or provider is asked.
   */
  readonly verifyOriginalRequest?:
    | ((origin: AnswerOriginalRequest) => Effect.Effect<NativeOriginalRequestStatus, never>)
    | undefined;
}

export const NATIVE_DECISION_DELIVERY_OUTCOMES = [
  "deliver",
  "stale",
  "verification_unavailable",
  "already_delivered",
  "not_found",
] as const;
export type NativeDecisionDeliveryOutcome = (typeof NATIVE_DECISION_DELIVERY_OUTCOMES)[number];

export interface NativeDecisionDeliveryResult {
  readonly outcome: NativeDecisionDeliveryOutcome;
  readonly actionId: string;
  readonly waitId: string | null;
  readonly botId: string | null;
  /** The origin the decision was created for, never whatever runs on the thread now. */
  readonly origin: AnswerOriginalRequest | null;
  readonly commandId: string | null;
  readonly decision: AnswerDecision | null;
  readonly staleOriginalRequest: boolean;
  readonly notice: string | null;
}

export interface BotAnswerServiceShape {
  readonly answerPending: (
    input: AnswerPendingInput,
  ) => Effect.Effect<AnswerResult, BotAnswerError>;
  /**
   * Applies a native decision only while its original request is still live. An ended request or a
   * different run keeps the owner's decision and reports it stale instead of approving a newer run.
   */
  readonly deliverNativeDecision: (
    actionId: string,
    verifyTargetRequest: (
      origin: AnswerOriginalRequest,
    ) => Effect.Effect<NativeOriginalRequestStatus, never>,
  ) => Effect.Effect<NativeDecisionDeliveryResult, BotAnswerError>;
}

export class BotAnswerService extends Context.Service<BotAnswerService, BotAnswerServiceShape>()(
  "t3/bots/runtime/BotAnswerService",
) {}

interface WaitRow {
  readonly wait_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly item_id: string | null;
  readonly kind: string;
  readonly reason: string;
  readonly status: string;
  readonly resolution: string | null;
  readonly metadata_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly resolved_at: string | null;
}

interface ItemRow {
  readonly item_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly status: string;
  readonly version: number;
  readonly assignee_kind?: "bot" | "owner";
}

interface ChatRow {
  readonly chat_id: string;
  readonly status: string;
  readonly kind: string;
}

interface BoundThreadRow {
  readonly environment_id: string;
  readonly thread_id: string;
}

interface AnswerTarget {
  readonly kind: "chat" | "native";
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const parseMetadata = (json: string): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const serializeJson = (value: unknown): string => JSON.stringify(value) ?? "null";

const optionalTrimmed = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const toWaitStatus = (value: string): BotRepository.WaitStatus =>
  (BotRepository.WAIT_STATUSES as ReadonlyArray<string>).includes(value)
    ? (value as BotRepository.WaitStatus)
    : "active";

const toItemStatus = (value: string): BotRepository.ItemStatus =>
  (BotRepository.ITEM_STATUSES as ReadonlyArray<string>).includes(value)
    ? (value as BotRepository.ItemStatus)
    : "planned";

const decodeOriginValue = Schema.decodeUnknownOption(OriginalRequest);
const decodeDecisionValue = Schema.decodeUnknownOption(Decision);

const decodeOrigin = (value: unknown): Option.Option<AnswerOriginalRequest> =>
  value === undefined || value === null ? Option.none() : decodeOriginValue(value);

const decodeDecision = (value: unknown): Option.Option<AnswerDecision> =>
  value === undefined || value === null ? Option.none() : decodeDecisionValue(value);

/**
 * The waits table has no version column, so a wait's decision version lives in its metadata. A
 * fresh wait starts at 1 and every resolution bumps it, which is what `expectedVersion` compares.
 */
const waitVersionOf = (metadata: Readonly<Record<string, unknown>>): number => {
  const version = metadata.version;
  return typeof version === "number" && Number.isInteger(version) && version >= 0 ? version : 1;
};

export const classifyWait = (wait: {
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}): BotAnswerWaitClassification => {
  if (wait.metadata.origin !== undefined && wait.metadata.origin !== null) {
    const origin = decodeOrigin(wait.metadata.origin);
    return Option.isSome(origin)
      ? { kind: "native_runtime_request", origin: origin.value }
      : {
          kind: "unsupported",
          reason: "wait metadata declares an origin that is not a valid original request",
        };
  }
  const explicitAsk = typeof wait.metadata.ask === "string" ? wait.metadata.ask : null;
  const effective = explicitAsk ?? wait.kind;
  // A bare `approval` without `metadata.ask` is a native request whose origin was never recorded;
  // an owner-facing approval ask always carries `metadata.ask`, so it is never mistaken for one.
  if (effective === "approval" && explicitAsk === null) {
    return {
      kind: "unsupported",
      reason: "an approval wait without metadata.ask must carry its original request origin",
    };
  }
  if (BOT_QUESTION_WAIT_KINDS.has(effective)) return { kind: "bot_question" };
  if (EVENT_WAIT_KINDS.has(effective)) return { kind: "event_wait" };
  if (NATIVE_REQUEST_WAIT_KINDS.has(effective)) {
    return {
      kind: "unsupported",
      reason: "a native runtime request must carry its original request origin",
    };
  }
  return {
    kind: "unsupported",
    reason: `wait kind ${JSON.stringify(effective)} is not answerable`,
  };
};

const decisionPhrase = (decision: AnswerDecision): string =>
  decision.kind === "answer"
    ? `answered: ${decision.text ?? ""}`.trim()
    : decision.kind === "approve"
      ? "approved"
      : "rejected";

const waitSnapshot = (row: WaitRow): AnswerWaitSnapshot => {
  const metadata = parseMetadata(row.metadata_json);
  const answer = metadata.answer;
  const nested =
    typeof answer === "object" && answer !== null
      ? (answer as { readonly decision?: unknown }).decision
      : undefined;
  const decision = Option.getOrNull(decodeDecision(nested ?? metadata.decision));
  return {
    waitId: row.wait_id,
    botId: row.bot_id,
    kind: row.kind,
    status: toWaitStatus(row.status),
    version: waitVersionOf(metadata),
    resolution: row.resolution,
    resolvedAt: row.resolved_at,
    decision,
  };
};

const storedResolution = (row: WaitRow): AnswerResult["resolvedBy"] => {
  const answer = parseMetadata(row.metadata_json).answer;
  if (typeof answer !== "object" || answer === null) return null;
  const record = answer as Record<string, unknown>;
  const callerNamespace = record.callerNamespace;
  const clientRequestId = record.clientRequestId;
  const decision = Option.getOrNull(decodeDecision(record.decision));
  const resolvedAt = record.resolvedAt;
  if (
    typeof callerNamespace !== "string" ||
    typeof clientRequestId !== "string" ||
    decision === null ||
    typeof resolvedAt !== "string"
  ) {
    return null;
  }
  return { callerNamespace, clientRequestId, decision, resolvedAt };
};

const itemSnapshot = (row: ItemRow): AnswerItemSnapshot => ({
  itemId: row.item_id,
  status: toItemStatus(row.status),
  version: Number(row.version),
});

const alreadyResolvedResult = (row: WaitRow, item: AnswerItemSnapshot | null): AnswerResult => ({
  outcome: "already_resolved",
  applied: false,
  replayed: false,
  alreadyResolved: true,
  botId: row.bot_id,
  waitId: row.wait_id,
  wait: waitSnapshot(row),
  item,
  deliveryActionId: null,
  deliveryCommandId: null,
  deliveryDeferredReason: null,
  resolvedBy: storedResolution(row),
  staleOriginalRequest: false,
  notice: null,
});

const requireText = Effect.fn("BotAnswerService.requireText")(function* (
  field: string,
  value: string,
) {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return yield* new BotAnswerValidationError({ field, reason: "must not be empty" });
  }
  return trimmed;
});

const normalizeDecision = Effect.fn("BotAnswerService.normalizeDecision")(function* (
  input: AnswerDecisionInput,
) {
  const text = optionalTrimmed(input.text);
  if (input.kind === "answer") {
    if (text === null) {
      return yield* new BotAnswerValidationError({
        field: "decision.text",
        reason: "must not be empty when the decision is an answer",
      });
    }
    return { kind: "answer", text } satisfies AnswerDecision;
  }
  return (
    text === null ? { kind: input.kind } : { kind: input.kind, text }
  ) satisfies AnswerDecision;
});

/** The decoded shape of a stored answer, so a replay returns exactly what the first caller got. */
const AnswerResultSchema = Schema.Struct({
  outcome: Schema.Literals(["applied", "already_resolved", "stale_original_request"]),
  applied: Schema.Boolean,
  replayed: Schema.Boolean,
  alreadyResolved: Schema.Boolean,
  botId: Schema.String,
  waitId: Schema.String,
  wait: Schema.Struct({
    waitId: Schema.String,
    botId: Schema.String,
    kind: Schema.String,
    status: Schema.Literals(BotRepository.WAIT_STATUSES),
    version: Schema.Number,
    resolution: Schema.NullOr(Schema.String),
    resolvedAt: Schema.NullOr(Schema.String),
    decision: Schema.NullOr(Decision),
  }),
  item: Schema.NullOr(
    Schema.Struct({
      itemId: Schema.String,
      status: Schema.Literals(BotRepository.ITEM_STATUSES),
      version: Schema.Number,
    }),
  ),
  deliveryActionId: Schema.NullOr(Schema.String),
  deliveryCommandId: Schema.NullOr(Schema.String),
  deliveryDeferredReason: Schema.NullOr(Schema.String),
  resolvedBy: Schema.NullOr(
    Schema.Struct({
      callerNamespace: Schema.String,
      clientRequestId: Schema.String,
      decision: Decision,
      resolvedAt: Schema.String,
    }),
  ),
  staleOriginalRequest: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
});

const decodeAnswerResult = Schema.decodeUnknownOption(AnswerResultSchema);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const completeAnswerRequest = Effect.fn("BotAnswerService.completeAnswerRequest")(
  function* (input: {
    readonly sql: SqlClient.SqlClient;
    readonly callerNamespace: string;
    readonly clientRequestId: string;
    readonly waitId: string;
    readonly payloadDigest: string;
    readonly updatedAt: string;
    readonly result: AnswerResult;
  }) {
    yield* input.sql`
    UPDATE bot_requests
    SET
      status = 'completed',
      result_kind = 'bot_answer',
      result_id = ${input.waitId},
      result_json = ${serializeJson(input.result)},
      updated_at = ${input.updatedAt}
    WHERE caller_namespace = ${input.callerNamespace}
      AND operation = ${BOT_ANSWER_OPERATION}
      AND client_request_id = ${input.clientRequestId}
      AND payload_digest = ${input.payloadDigest}
      AND status = 'in_progress'
  `;
    return input.result;
  },
);

export const layer: Layer.Layer<BotAnswerService, never, BotPersistence.BotDatabase> = Layer.effect(
  BotAnswerService,
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    // H is only the delivery authority on the machine its bot store records as Home; everywhere
    // else the outbox keeps `coordinator` so an epoch change still freezes the action (§18.4).
    const localEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
    const localMachineId = Option.isSome(localEnvironment)
      ? yield* localEnvironment.value.getEnvironmentId.pipe(
          Effect.map((id) => String(id)),
          Effect.orElseSucceed(() => null),
        )
      : null;

    const runTransaction = Effect.fnUntraced(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ): Effect.fn.Return<
      A,
      | E
      | BotPersistence.BotDatabaseError
      | BotPersistence.BotDatabaseDisabledError
      | SqlError.SqlError,
      Exclude<R, SqlClient.SqlClient>
    > {
      return yield* database.transaction(effect);
    });

    const loadWait = Effect.fn("BotAnswerService.loadWait")(function* (waitId: string) {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<WaitRow>`
          SELECT * FROM waits WHERE wait_id = ${waitId} LIMIT 1
        `;
      return Option.fromUndefinedOr(rows[0]);
    });

    const loadItem = Effect.fn("BotAnswerService.loadItem")(function* (itemId: string) {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<ItemRow>`
          SELECT item_id, bot_id, chat_id, status, version, assignee_kind
          FROM items
          WHERE item_id = ${itemId}
          LIMIT 1
        `;
      return Option.fromUndefinedOr(rows[0]);
    });

    const loadWaitWithItem = Effect.fn("BotAnswerService.loadWaitWithItem")(function* (
      waitId: string,
    ) {
      const wait = yield* loadWait(waitId);
      if (Option.isNone(wait))
        return Option.none<{ readonly wait: WaitRow; readonly item: ItemRow | null }>();
      const item =
        wait.value.item_id === null ? null : Option.getOrNull(yield* loadItem(wait.value.item_id));
      return Option.some({ wait: wait.value, item });
    });

    /** The chat a Bot question resumes, falling back to the open Home chat when it closed. */
    const resolveResumeChat = Effect.fn("BotAnswerService.resolveResumeChat")(function* (
      botId: string,
      chatId: string | null,
    ) {
      const sql = yield* SqlClient.SqlClient;
      const own =
        chatId === null
          ? []
          : yield* sql<ChatRow>`
                SELECT chat_id, status, kind FROM chats WHERE chat_id = ${chatId} LIMIT 1
              `;
      const current = own[0];
      if (current !== undefined && current.status === "open") return current.chat_id;
      const homes = yield* sql<ChatRow>`
          SELECT chat_id, status, kind
          FROM chats
          WHERE bot_id = ${botId} AND kind = 'home' AND status = 'open'
          ORDER BY created_at DESC, chat_id DESC
          LIMIT 1
        `;
      return homes[0]?.chat_id ?? current?.chat_id ?? null;
    });

    const resolveChatTarget = Effect.fn("BotAnswerService.resolveChatTarget")(function* (
      chatId: string | null,
    ) {
      if (chatId === null) return Option.none<AnswerTarget>();
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<BoundThreadRow>`
          SELECT environment_id, thread_id
          FROM chat_bindings
          WHERE chat_id = ${chatId}
            AND is_current = 1
            AND status = 'ready'
            AND environment_id <> ''
            AND thread_id <> ''
          ORDER BY generation DESC
          LIMIT 1
        `;
      const row = rows[0];
      return row === undefined
        ? Option.none<AnswerTarget>()
        : Option.some<AnswerTarget>({
            kind: "chat",
            environmentId: row.environment_id as EnvironmentId,
            threadId: row.thread_id as ThreadId,
          });
    });

    const activeEpochOf = Effect.fn("BotAnswerService.activeEpochOf")(function* (botId: string) {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly active_epoch: number }>`
          SELECT active_epoch FROM bots WHERE bot_id = ${botId} LIMIT 1
        `;
      const row = rows[0];
      if (row === undefined) {
        return yield* new BotRepository.BotNotFoundError({ entity: "bot", id: botId });
      }
      return Number(row.active_epoch);
    });

    const appendChange = Effect.fnUntraced(function* (
      sql: SqlClient.SqlClient,
      change: {
        readonly resourceKind: string;
        readonly resourceId: string;
        readonly botId: string;
        readonly version: number;
        readonly createdAt: string;
      },
    ) {
      yield* sql`
          INSERT INTO bot_changes (
            resource_kind, resource_id, bot_id, version, deleted, created_at
          ) VALUES (
            ${change.resourceKind},
            ${change.resourceId},
            ${change.botId},
            ${change.version},
            0,
            ${change.createdAt}
          )
        `;
    });

    const enqueueDelivery = Effect.fn("BotAnswerService.enqueueDelivery")(function* (input: {
      readonly wait: WaitRow;
      readonly botId: string;
      readonly botEpoch: number;
      readonly target: AnswerTarget;
      readonly commandType: string;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly step?: "deliver" | "notify_assignee";
    }) {
      const waitId = input.wait.wait_id;
      const step = input.step ?? "deliver";
      const actionId =
        step === "deliver"
          ? botAnswerActionId(waitId)
          : `${botAnswerOperationId(waitId)}:notify_assignee`;
      const commandId =
        step === "deliver" ? botAnswerCommandId(waitId) : `${botAnswerCommandId(waitId)}:assignee`;
      const sql = yield* SqlClient.SqlClient;
      const authority = yield* BotHomeWriterGuard.localOutboxAuthority(sql, {
        botId: input.botId,
        localMachineId,
      }).pipe(Effect.orElseSucceed(() => "coordinator" as const));
      return yield* BotActionOutbox.enqueueWithBusinessEffect(
        {
          actionId,
          idempotencyKey: actionId,
          targetEnvironmentId: input.target.environmentId,
          targetThreadId: input.target.threadId,
          commandType: input.commandType,
          payload: input.payload,
          operationId: botAnswerOperationId(waitId),
          stepKey: step,
          commandId,
          itemId: input.wait.item_id,
          botId: input.botId,
          botEpoch: input.botEpoch,
          authority,
        },
        Effect.void,
      );
    });

    /**
     * Clears the item's badge only when this was the last human wait on it. A remaining passive
     * wait keeps the item `waiting`; otherwise the answer puts it back in the Bot's hands.
     */
    const settleItem = Effect.fn("BotAnswerService.settleItem")(function* (input: {
      readonly sql: SqlClient.SqlClient;
      readonly wait: WaitRow;
      readonly callerNamespace: string;
      readonly body: string;
      readonly nowIso: string;
    }) {
      const itemId = input.wait.item_id;
      if (itemId === null) return null;
      const item = yield* loadItem(itemId);
      if (Option.isNone(item)) return null;
      const remaining = yield* input.sql<Pick<WaitRow, "kind" | "metadata_json">>`
          SELECT kind, metadata_json FROM waits WHERE item_id = ${itemId} AND status = 'active'
        `;
      const stillAsks = remaining.some(
        (row) =>
          classifyWait({ kind: row.kind, metadata: parseMetadata(row.metadata_json) }).kind !==
          "event_wait",
      );
      const current = item.value;
      if (stillAsks) return itemSnapshot(current);
      const clearing = current.status === "needs_you";
      const nextStatus = clearing
        ? remaining.length === 0
          ? "working"
          : "waiting"
        : current.status;
      const nextVersion = clearing ? Number(current.version) + 1 : Number(current.version);
      const updated = yield* input.sql<ItemRow>`
          UPDATE items
          SET
            status = ${nextStatus},
            version = ${nextVersion},
            last_activity_at = ${input.nowIso},
            updated_at = ${input.nowIso}
          WHERE item_id = ${itemId}
          RETURNING item_id, bot_id, chat_id, status, version, assignee_kind
        `;
      const row = updated[0] ?? { ...current, status: nextStatus, version: nextVersion };
      yield* input.sql`
          INSERT INTO item_comments (
            comment_id, item_id, client_request_id, author_kind, author_id, body, created_at
          ) VALUES (
            ${`comment:answer:${input.wait.wait_id}`},
            ${itemId},
            NULL,
            'owner',
            ${input.callerNamespace},
            ${input.body},
            ${input.nowIso}
          )
          ON CONFLICT (comment_id) DO NOTHING
        `;
      if (clearing) {
        yield* appendChange(input.sql, {
          resourceKind: "item",
          resourceId: itemId,
          botId: row.bot_id,
          version: nextVersion,
          createdAt: input.nowIso,
        });
      }
      return itemSnapshot(row);
    });

    const answerPending: BotAnswerServiceShape["answerPending"] = Effect.fn(
      "BotAnswerService.answerPending",
    )(function* (input) {
      const callerNamespace = yield* requireText("callerNamespace", input.callerNamespace);
      const botId = yield* requireText("botId", input.botId);
      const waitId = yield* requireText("waitId", input.waitId);
      const clientRequestId = yield* requireText("clientRequestId", input.clientRequestId);
      if (
        input.expectedVersion !== undefined &&
        (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0)
      ) {
        return yield* new BotAnswerValidationError({
          field: "expectedVersion",
          reason: "must be a non-negative integer",
        });
      }
      const decision = yield* normalizeDecision(input.decision);

      // Classification and the native liveness probe run before the write transaction, so an
      // unreachable provider never blocks the owner's decision from being recorded.
      const preflight = yield* runTransaction(loadWaitWithItem(waitId));
      if (Option.isNone(preflight)) {
        return yield* new BotRepository.BotNotFoundError({ entity: "wait", id: waitId });
      }
      const preflightWait = preflight.value.wait;
      const preflightItem = preflight.value.item;
      if (
        preflightWait.bot_id !== botId &&
        (preflightItem === null || preflightItem.bot_id !== botId)
      ) {
        return yield* new BotAnswerValidationError({
          field: "botId",
          reason: `wait ${waitId} belongs to another bot`,
        });
      }
      const preflightClassification = classifyWait({
        kind: preflightWait.kind,
        metadata: parseMetadata(preflightWait.metadata_json),
      });
      if (preflightClassification.kind === "event_wait") {
        return yield* new BotAnswerValidationError({
          field: "waitId",
          reason: `wait ${waitId} is a passive event wait and is not answerable`,
        });
      }
      if (preflightClassification.kind === "unsupported") {
        return yield* new BotAnswerValidationError({
          field: "kind",
          reason: preflightClassification.reason,
        });
      }
      const nativeStatus =
        preflightClassification.kind === "native_runtime_request" &&
        input.verifyOriginalRequest !== undefined &&
        preflightWait.status === "active"
          ? yield* input.verifyOriginalRequest(preflightClassification.origin)
          : null;

      return yield* runTransaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const payloadDigest = computeCanonicalPayloadDigest({
            operation: BOT_ANSWER_OPERATION,
            botId,
            waitId,
            expectedVersion: input.expectedVersion ?? null,
            requireApply: input.requireApply ?? false,
            decision: { kind: decision.kind, text: decision.text ?? null },
          });

          // 1. The request ledger decides replay, conflict, or a fresh attempt.
          const existingRows = yield* sql<{
            readonly payload_digest: string;
            readonly status: string;
            readonly result_json: string | null;
          }>`
              SELECT payload_digest, status, result_json
              FROM bot_requests
              WHERE caller_namespace = ${callerNamespace}
                AND operation = ${BOT_ANSWER_OPERATION}
                AND client_request_id = ${clientRequestId}
              LIMIT 1
            `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (existing.payload_digest !== payloadDigest) {
              return yield* new BotAnswerConflictError({
                reason: "client_request_id_reused",
                botId,
                waitId,
                clientRequestId,
              });
            }
            if (existing.status === "completed" && existing.result_json !== null) {
              const stored = decodeJson(existing.result_json);
              const replayed = decodeAnswerResult(stored);
              if (Option.isSome(replayed)) {
                return { ...replayed.value, replayed: true } satisfies AnswerResult;
              }
            }
            return yield* new BotAnswerConflictError({
              reason: "request_in_progress",
              botId,
              waitId,
              clientRequestId,
            });
          }
          yield* sql`
              INSERT INTO bot_requests (
                caller_namespace, operation, client_request_id, payload_digest, status,
                created_at, updated_at
              ) VALUES (
                ${callerNamespace},
                ${BOT_ANSWER_OPERATION},
                ${clientRequestId},
                ${payloadDigest},
                'in_progress',
                ${nowIso},
                ${nowIso}
              )
            `;

          const completeRequest = (result: AnswerResult) =>
            completeAnswerRequest({
              sql,
              callerNamespace,
              clientRequestId,
              waitId,
              payloadDigest,
              updatedAt: nowIso,
              result,
            });

          // 2. The wait itself decides whether this answer is still the only one.
          const current = yield* loadWaitWithItem(waitId);
          if (Option.isNone(current)) {
            return yield* new BotRepository.BotNotFoundError({ entity: "wait", id: waitId });
          }
          const wait = current.value.wait;
          const itemRow = current.value.item;
          if (wait.bot_id !== botId && (itemRow === null || itemRow.bot_id !== botId)) {
            return yield* new BotAnswerValidationError({
              field: "botId",
              reason: `wait ${waitId} belongs to another bot`,
            });
          }
          const classification = classifyWait({
            kind: wait.kind,
            metadata: parseMetadata(wait.metadata_json),
          });
          if (classification.kind === "event_wait") {
            return yield* new BotAnswerValidationError({
              field: "waitId",
              reason: `wait ${waitId} is a passive event wait and is not answerable`,
            });
          }
          if (classification.kind === "unsupported") {
            return yield* new BotAnswerValidationError({
              field: "kind",
              reason: classification.reason,
            });
          }
          const waitVersion = waitVersionOf(parseMetadata(wait.metadata_json));
          if (wait.status !== "active") {
            if (input.requireApply === true) {
              return yield* new BotAnswerConflictError({
                reason: "already_resolved",
                botId,
                waitId,
                clientRequestId,
                actualVersion: waitVersion,
              });
            }
            return yield* completeRequest(
              alreadyResolvedResult(wait, itemRow === null ? null : itemSnapshot(itemRow)),
            );
          }
          if (input.expectedVersion !== undefined && input.expectedVersion !== waitVersion) {
            return yield* new BotAnswerConflictError({
              reason: "version_conflict",
              botId,
              waitId,
              clientRequestId,
              expectedVersion: input.expectedVersion,
              actualVersion: waitVersion,
            });
          }

          const stale =
            nativeStatus !== null &&
            (nativeStatus.state === "ended" ||
              nativeStatus.state === "version_mismatch" ||
              (nativeStatus.state === "live" &&
                classification.kind === "native_runtime_request" &&
                classification.origin.runId !== undefined &&
                nativeStatus.runId !== undefined &&
                nativeStatus.runId !== classification.origin.runId));
          const originalRequestId =
            classification.kind === "native_runtime_request"
              ? classification.origin.requestId
              : waitId;
          const staleNotice = stale
            ? nativeStatus?.state === "version_mismatch"
              ? `Your decision for request ${originalRequestId} was saved, but the request is now at version ${nativeStatus.actualVersion}, so nothing was approved.`
              : `Your decision for request ${originalRequestId} was saved, but the original request already ended, so nothing was approved.`
            : null;

          // 3. One transaction: the decision, the badge, the delivery intent, the change feed.
          const nextVersion = waitVersion + 1;
          const metadata = parseMetadata(wait.metadata_json);
          const nextMetadata = serializeJson({
            ...metadata,
            version: nextVersion,
            answer: {
              callerNamespace,
              clientRequestId,
              decision,
              resolvedAt: nowIso,
              ...(stale ? { staleOriginalRequest: true, notice: staleNotice } : {}),
            },
            ...(stale ? { stale_original_request: true } : {}),
          });
          const resolvedRows = yield* sql<WaitRow>`
              UPDATE waits
              SET
                status = 'resolved',
                resolution = ${decision.kind},
                metadata_json = ${nextMetadata},
                resolved_at = ${nowIso},
                updated_at = ${nowIso}
              WHERE wait_id = ${waitId} AND status = 'active'
              RETURNING *
            `;
          const resolved = resolvedRows[0];
          if (resolved === undefined) {
            // Defensive: only a concurrent resolver inside this database can empty this UPDATE.
            const latest = yield* loadWait(waitId);
            if (Option.isNone(latest)) {
              return yield* new BotRepository.BotNotFoundError({ entity: "wait", id: waitId });
            }
            const latestItem =
              latest.value.item_id === null
                ? null
                : Option.getOrNull(yield* loadItem(latest.value.item_id));
            return yield* completeRequest(
              alreadyResolvedResult(
                latest.value,
                latestItem === null ? null : itemSnapshot(latestItem),
              ),
            );
          }

          const body = `Owner ${decisionPhrase(decision)}: ${wait.reason}`;
          const settledItem = yield* settleItem({
            sql,
            wait,
            callerNamespace,
            body,
            nowIso,
          });

          let deliveryActionId: string | null = null;
          let deliveryCommandId: string | null = null;
          let deliveryDeferredReason: string | null = null;
          const recipient =
            wait.item_id === null ? null : yield* resolveItemRecipientWithSql(sql, wait.item_id);
          const ownerRecipient = recipient?.kind === "owner";
          const targetBotId = recipient?.kind === "bot" ? recipient.botId : wait.bot_id;
          const reassignedBot =
            recipient?.kind === "bot" && recipient.botId !== wait.bot_id
              ? { botId: recipient.botId, chatId: recipient.chatId }
              : null;

          const enqueueOriginalChatDelivery = Effect.fnUntraced(function* () {
            const resumeChatId = yield* resolveResumeChat(wait.bot_id, wait.chat_id);
            const target = yield* resolveChatTarget(resumeChatId);
            if (Option.isNone(target)) {
              deliveryDeferredReason = "chat_unbound";
              return;
            }
            const botEpoch = yield* activeEpochOf(wait.bot_id);
            const action = yield* enqueueDelivery({
              wait,
              botId: wait.bot_id,
              botEpoch,
              target: target.value,
              commandType: "chat.turn",
              payload: { waitId, botId: wait.bot_id, chatId: resumeChatId, text: body, decision },
            });
            deliveryActionId = action.actionId;
            deliveryCommandId = action.commandId ?? botAnswerCommandId(waitId);
          });

          const enqueueAssigneeNotification = Effect.fnUntraced(function* (assignee: {
            readonly botId: string;
            readonly chatId: string | null;
          }) {
            const resumeChatId =
              assignee.chatId ?? (yield* resolveResumeChat(assignee.botId, null));
            const target = yield* resolveChatTarget(resumeChatId);
            if (Option.isNone(target)) {
              deliveryDeferredReason ??= "assignee_chat_unbound";
              return;
            }
            const botEpoch = yield* activeEpochOf(assignee.botId);
            yield* enqueueDelivery({
              wait,
              botId: assignee.botId,
              botEpoch,
              target: target.value,
              commandType: "chat.turn",
              payload: {
                waitId,
                botId: assignee.botId,
                chatId: resumeChatId,
                text: body,
                decision,
                itemId: wait.item_id,
                assignmentVersion: recipient?.kind === "bot" ? recipient.assignmentVersion : 0,
              },
              step: "notify_assignee",
            });
          });

          if (stale) {
            deliveryDeferredReason = "stale_original_request";
          } else if (classification.kind === "native_runtime_request") {
            // Native runtime requests always answer the original blocked run once.
            const botEpoch = yield* activeEpochOf(wait.bot_id);
            const action = yield* enqueueDelivery({
              wait,
              botId: wait.bot_id,
              botEpoch,
              target: {
                kind: "native",
                environmentId: classification.origin.environmentId,
                threadId: classification.origin.threadId,
              },
              commandType: "native.decision",
              payload: {
                waitId,
                botId: wait.bot_id,
                commandId: botAnswerCommandId(waitId),
                requestId: classification.origin.requestId,
                origin: classification.origin,
                decision,
              },
            });
            deliveryActionId = action.actionId;
            deliveryCommandId = action.commandId ?? botAnswerCommandId(waitId);
            if (reassignedBot !== null) {
              yield* enqueueAssigneeNotification(reassignedBot);
            }
          } else if (ownerRecipient) {
            // Owner-assigned item: never wake a Bot as current assignee, but still deliver the
            // answer to the original waiting chat/run when there was one.
            if (wait.chat_id !== null) {
              yield* enqueueOriginalChatDelivery();
            } else {
              deliveryDeferredReason = "assignee_owner";
            }
          } else if (reassignedBot !== null) {
            // Deliver the answer to the original waiting run once, then notify the current Bot.
            yield* enqueueOriginalChatDelivery();
            yield* enqueueAssigneeNotification(reassignedBot);
          } else {
            // Same bot (or item without an assignee): keep the original delivery channel.
            void targetBotId;
            yield* enqueueOriginalChatDelivery();
          }

          const changeBotIds = new Set<string>([wait.bot_id]);
          if (itemRow !== null) changeBotIds.add(itemRow.bot_id);
          for (const changeBotId of changeBotIds) {
            yield* appendChange(sql, {
              resourceKind: "wait",
              resourceId: waitId,
              botId: changeBotId,
              version: nextVersion,
              createdAt: nowIso,
            });
          }

          return yield* completeRequest({
            outcome: stale ? "stale_original_request" : "applied",
            applied: true,
            replayed: false,
            alreadyResolved: false,
            botId,
            waitId,
            wait: waitSnapshot(resolved),
            item: settledItem,
            deliveryActionId,
            deliveryCommandId,
            deliveryDeferredReason,
            resolvedBy: { callerNamespace, clientRequestId, decision, resolvedAt: nowIso },
            staleOriginalRequest: stale,
            notice: staleNotice,
          });
        }),
      );
    });

    const deliverNativeDecision: BotAnswerServiceShape["deliverNativeDecision"] = Effect.fn(
      "BotAnswerService.deliverNativeDecision",
    )(function* (actionId, verifyTargetRequest) {
      const action = yield* runTransaction(BotActionOutbox.get(actionId));
      if (Option.isNone(action)) {
        return {
          outcome: "not_found",
          actionId,
          waitId: null,
          botId: null,
          origin: null,
          commandId: null,
          decision: null,
          staleOriginalRequest: false,
          notice: null,
        } satisfies NativeDecisionDeliveryResult;
      }
      const row = action.value;
      const payload = parseMetadata(row.payloadJson);
      const origin = decodeOrigin(payload.origin);
      const decision = Option.getOrNull(decodeDecision(payload.decision));
      const waitId = typeof payload.waitId === "string" ? payload.waitId : null;
      const commandId = row.commandId ?? (waitId === null ? null : botAnswerCommandId(waitId));
      if (Option.isNone(origin) || decision === null) {
        return {
          outcome: "verification_unavailable",
          actionId,
          waitId,
          botId: row.botId,
          origin: Option.getOrNull(origin),
          commandId,
          decision,
          staleOriginalRequest: false,
          notice: "The delivery action has no usable original request; nothing was approved.",
        } satisfies NativeDecisionDeliveryResult;
      }
      if (row.status === "accepted" || row.status === "completed") {
        return {
          outcome: "already_delivered",
          actionId,
          waitId,
          botId: row.botId,
          origin: origin.value,
          commandId,
          decision,
          staleOriginalRequest: false,
          notice: null,
        } satisfies NativeDecisionDeliveryResult;
      }

      const status = yield* verifyTargetRequest(origin.value);
      const runMismatch =
        status.state === "live" &&
        origin.value.runId !== undefined &&
        status.runId !== undefined &&
        status.runId !== origin.value.runId;
      if (status.state === "unknown") {
        return {
          outcome: "verification_unavailable",
          actionId,
          waitId,
          botId: row.botId,
          origin: origin.value,
          commandId,
          decision,
          staleOriginalRequest: false,
          notice:
            status.reason ??
            `Request ${origin.value.requestId} could not be verified; nothing was approved.`,
        } satisfies NativeDecisionDeliveryResult;
      }
      if (status.state === "live" && !runMismatch) {
        return {
          outcome: "deliver",
          actionId,
          waitId,
          botId: row.botId,
          origin: origin.value,
          commandId,
          decision,
          staleOriginalRequest: false,
          notice: null,
        } satisfies NativeDecisionDeliveryResult;
      }

      const notice =
        status.state === "version_mismatch"
          ? `Request ${origin.value.requestId} was superseded by version ${status.actualVersion}; your decision was saved, but nothing was approved.`
          : `Request ${origin.value.requestId} already ended; your decision was saved, but nothing was approved.`;
      yield* runTransaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          if (waitId === null) return;
          const rows = yield* sql<WaitRow>`SELECT * FROM waits WHERE wait_id = ${waitId} LIMIT 1`;
          const wait = rows[0];
          if (wait === undefined) return;
          const metadata = parseMetadata(wait.metadata_json);
          const nextMetadata = serializeJson({
            ...metadata,
            stale_original_request: true,
            stale_notice: notice,
          });
          yield* sql`
              UPDATE waits SET metadata_json = ${nextMetadata}, updated_at = ${nowIso}
              WHERE wait_id = ${waitId}
            `;
          yield* appendChange(sql, {
            resourceKind: "wait",
            resourceId: waitId,
            botId: wait.bot_id,
            version: waitVersionOf(metadata),
            createdAt: nowIso,
          });
        }),
      );
      const cancelled = yield* runTransaction(BotActionOutbox.cancel(actionId, notice)).pipe(
        Effect.orElseSucceed(() => row),
      );
      return {
        outcome: "stale",
        actionId: cancelled.actionId,
        waitId,
        botId: row.botId,
        origin: origin.value,
        commandId,
        decision,
        staleOriginalRequest: true,
        notice,
      } satisfies NativeDecisionDeliveryResult;
    });

    return BotAnswerService.of({ answerPending, deliverNativeDecision });
  }),
);
