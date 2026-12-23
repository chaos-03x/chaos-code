// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local outcome ids; ids are not replay seeds or credentials.
import * as NodeCrypto from "node:crypto";

import { isQuietBotResult, quietBotResultText } from "@t3tools/shared/botQuietResult";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";

export const BOT_RUN_OUTCOME_CONSUMER_KINDS = [
  "group",
  "automation",
  "connector",
  "sidechat_close",
  "first_run",
  "look_around",
  "tidy_up",
] as const;
export type BotRunOutcomeConsumerKind = (typeof BOT_RUN_OUTCOME_CONSUMER_KINDS)[number];

export type BotRunOutcomeStatus = "pending" | "settled" | "delivered" | "failed" | "cancelled";

export interface BotNativeProjectionRun {
  readonly id: string;
  readonly status: string;
  readonly userMessageId?: string | null | undefined;
}

export interface BotNativeProjectionMessage {
  readonly id: string;
  readonly role: string;
  readonly runId?: string | null | undefined;
  readonly text?: string | null | undefined;
  readonly streaming?: boolean | undefined;
}

export interface BotNativeThreadProjection {
  readonly runs: ReadonlyArray<BotNativeProjectionRun>;
  readonly messages: ReadonlyArray<BotNativeProjectionMessage>;
}

/**
 * One continuation hop of a business execution: a native run that continues a previous run after
 * an interruption, a usage limit or a manual restart. Spec 2D′ §6 owns resolving the chain and
 * settling it; this is the persisted shape it reads and appends to.
 */
export interface BotRunContinuation {
  readonly runId: string;
  readonly parentRunId: string;
  readonly relation: "restart" | "usage_limit" | "manual";
  readonly threadId: string;
  readonly observedAt: string;
}

export interface BotRunOutcomeRecord {
  readonly outcomeId: string;
  readonly botId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly commandId: string;
  readonly userMessageId: string | null;
  readonly runId: string | null;
  readonly consumerKind: BotRunOutcomeConsumerKind;
  readonly consumerRef: Readonly<Record<string, unknown>>;
  readonly status: BotRunOutcomeStatus;
  readonly finalText: string | null;
  readonly quiet: boolean;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly settledAt: string | null;
  readonly deliveredAt: string | null;
  /** The environment that executed the run; recorded separately from the registering host. */
  readonly executionEnvironmentId: string | null;
  readonly executionGeneration: number | null;
  readonly bindingVersion: number | null;
  readonly bindingId: string | null;
  /** The first native run bound to this business execution. Never overwritten once set. */
  readonly rootRunId: string | null;
  /** The native run that currently answers this business execution (follows continuations). */
  readonly answeringRunId: string | null;
  readonly continuations: ReadonlyArray<BotRunContinuation>;
}

export type BotRunOutcomeDeliverResult =
  | { readonly status: "delivered" }
  | {
      readonly status: "retry";
      readonly errorCode?: string | undefined;
      readonly errorMessage?: string | undefined;
    }
  | {
      readonly status: "permanent_failure";
      readonly errorCode: string;
      readonly errorMessage?: string | undefined;
    };

export type BotRunOutcomeDeliverer = (
  outcome: BotRunOutcomeRecord,
) => Effect.Effect<BotRunOutcomeDeliverResult, unknown>;

export type BotRunOutcomeExtraction =
  | { readonly kind: "pending" }
  | { readonly kind: "missing_run" }
  | { readonly kind: "run_failed"; readonly runId: string; readonly runStatus: string }
  | { readonly kind: "missing_reply"; readonly runId: string }
  | {
      readonly kind: "settled";
      readonly runId: string;
      readonly rawText: string;
      readonly finalText: string;
      readonly quiet: boolean;
    };

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "canceled",
  "interrupted",
  "aborted",
  "error",
]);

const trimmedOrNull = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

/**
 * Decides one run's outcome from a native thread projection. Matching is strictly by run id or
 * user message id — never by position, so a projection that dropped or reordered runs reads as
 * inconclusive rather than fabricating a failure for a run that may still be alive.
 */
export function extractSettledRunOutcome(
  projection: BotNativeThreadProjection | null,
  locator: { readonly runId?: string | null; readonly userMessageId?: string | null },
): BotRunOutcomeExtraction {
  if (projection === null) {
    return { kind: "pending" };
  }
  const wantedRunId = trimmedOrNull(locator.runId);
  const wantedUserMessageId = trimmedOrNull(locator.userMessageId);
  const matched =
    wantedRunId !== null
      ? projection.runs.find((run) => String(run.id) === wantedRunId)
      : wantedUserMessageId !== null
        ? projection.runs.find(
            (run) =>
              run.userMessageId !== null &&
              run.userMessageId !== undefined &&
              String(run.userMessageId) === wantedUserMessageId,
          )
        : undefined;
  if (matched === undefined) {
    return { kind: "missing_run" };
  }
  const matchedId = String(matched.id);
  const runStatus = String(matched.status);
  const normalizedStatus = runStatus.toLowerCase();
  if (!TERMINAL_RUN_STATUSES.has(normalizedStatus)) {
    return { kind: "pending" };
  }
  if (normalizedStatus !== "completed") {
    return { kind: "run_failed", runId: matchedId, runStatus };
  }
  const streamingReply = projection.messages.some(
    (message) =>
      message.role === "assistant" &&
      message.streaming === true &&
      message.runId !== null &&
      message.runId !== undefined &&
      String(message.runId) === matchedId,
  );
  if (streamingReply) {
    return { kind: "pending" };
  }
  const replies = projection.messages.filter(
    (message) =>
      message.role === "assistant" &&
      message.streaming !== true &&
      message.runId !== null &&
      message.runId !== undefined &&
      String(message.runId) === matchedId,
  );
  if (replies.length === 0) {
    return { kind: "missing_reply", runId: matchedId };
  }
  const texts = replies
    .map((message) => (typeof message.text === "string" ? message.text : ""))
    .filter((text) => text.trim().length > 0);
  const rawText = texts.join("\n\n");
  const deliverable = texts
    .filter((text) => !isQuietBotResult(text))
    .map((text) => quietBotResultText(text).trim())
    .filter((text) => text.length > 0);
  const quiet = deliverable.length === 0;
  const finalText = quiet ? "" : deliverable.join("\n\n");
  return { kind: "settled", runId: matchedId, rawText, finalText, quiet };
}

export class BotRunOutcomeStorageError extends Schema.TaggedError<BotRunOutcomeStorageError>()(
  "BotRunOutcomeStorageError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Bot run outcome storage operation ${this.operation} failed.`;
  }
}

export type BotRunOutcomeServiceError = BotRunOutcomeStorageError;

const isBotRunOutcomeStorageError = Schema.is(BotRunOutcomeStorageError);

export interface RegisterBotRunOutcomeInput {
  readonly outcomeId?: string | undefined;
  readonly botId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly commandId: string;
  readonly consumerKind: BotRunOutcomeConsumerKind;
  readonly consumerRef?: Readonly<Record<string, unknown>> | undefined;
  readonly userMessageId?: string | null | undefined;
  readonly runId?: string | null | undefined;
  /** The environment that executes the run, when it differs from the registering host. */
  readonly executionEnvironmentId?: string | null | undefined;
  readonly executionGeneration?: number | null | undefined;
  readonly bindingVersion?: number | null | undefined;
  readonly bindingId?: string | null | undefined;
}

export interface ListBotRunOutcomesFilter {
  readonly environmentId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly consumerKind?: BotRunOutcomeConsumerKind | undefined;
  readonly limit?: number | undefined;
}

export interface ReconcileBotRunOutcomesInput {
  readonly environmentId: string;
  readonly threadId?: string | undefined;
  readonly readProjection: (
    environmentId: string,
    threadId: string,
  ) => Effect.Effect<BotNativeThreadProjection | null, unknown>;
  readonly deliverers?:
    | Partial<Record<BotRunOutcomeConsumerKind, BotRunOutcomeDeliverer>>
    | undefined;
  readonly limit?: number | undefined;
  /** Grace window before a missing run or reply is treated as a permanent failure. */
  readonly missingGraceMs?: number | undefined;
  readonly nowMillis?: number | undefined;
  /** Skips every outcome for a bot this environment may not reconcile (e.g. not active coordinator). */
  readonly canReconcileBot?: ((botId: string) => Effect.Effect<boolean, never>) | undefined;
}

export interface ReconcileBotRunOutcomesResult {
  readonly scanned: number;
  readonly settled: number;
  readonly delivered: number;
  readonly failed: number;
  readonly pending: number;
  readonly retried: number;
}

export interface BotRunOutcomeServiceShape {
  readonly registerPending: (
    input: RegisterBotRunOutcomeInput,
  ) => Effect.Effect<BotRunOutcomeRecord, BotRunOutcomeServiceError>;
  readonly getOutcome: (
    outcomeId: string,
  ) => Effect.Effect<BotRunOutcomeRecord | null, BotRunOutcomeServiceError>;
  readonly getByCommand: (
    commandId: string,
    consumerKind: BotRunOutcomeConsumerKind,
  ) => Effect.Effect<BotRunOutcomeRecord | null, BotRunOutcomeServiceError>;
  readonly listPendingOrSettled: (
    filter?: ListBotRunOutcomesFilter | undefined,
  ) => Effect.Effect<ReadonlyArray<BotRunOutcomeRecord>, BotRunOutcomeServiceError>;
  readonly markCancelledForBot: (
    botId: string,
    reason: string,
  ) => Effect.Effect<number, BotRunOutcomeServiceError>;
  readonly reconcileOutcomes: (
    input: ReconcileBotRunOutcomesInput,
  ) => Effect.Effect<ReconcileBotRunOutcomesResult, BotRunOutcomeServiceError>;
}

interface BotRunOutcomeRow {
  readonly outcome_id: string;
  readonly bot_id: string;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly command_id: string;
  readonly user_message_id: string | null;
  readonly run_id: string | null;
  readonly consumer_kind: string;
  readonly consumer_ref_json: string;
  readonly status: string;
  readonly final_text: string | null;
  readonly quiet: number;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly settled_at: string | null;
  readonly delivered_at: string | null;
  readonly execution_environment_id?: string | null;
  readonly execution_generation?: number | null;
  readonly binding_version?: number | null;
  readonly binding_id?: string | null;
  readonly root_run_id?: string | null;
  readonly answering_run_id?: string | null;
  readonly continuations_json?: string | null;
}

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

const serializeJson = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "{}";
  } catch {
    return "{}";
  }
};

const parseContinuations = (value: string | null): ReadonlyArray<BotRunContinuation> => {
  if (value === null || value.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is BotRunContinuation =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as { runId?: unknown }).runId === "string" &&
        typeof (entry as { parentRunId?: unknown }).parentRunId === "string",
    );
  } catch {
    return [];
  }
};

const rowToOutcome = (row: BotRunOutcomeRow): BotRunOutcomeRecord => ({
  outcomeId: row.outcome_id,
  botId: row.bot_id,
  environmentId: row.environment_id,
  threadId: row.thread_id,
  commandId: row.command_id,
  userMessageId: row.user_message_id,
  runId: row.run_id,
  consumerKind: row.consumer_kind as BotRunOutcomeConsumerKind,
  consumerRef: parseJsonObject(row.consumer_ref_json),
  status: row.status as BotRunOutcomeStatus,
  finalText: row.final_text,
  quiet: Number(row.quiet) === 1,
  errorCode: row.error_code,
  errorMessage: row.error_message,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  settledAt: row.settled_at,
  deliveredAt: row.delivered_at,
  executionEnvironmentId: row.execution_environment_id ?? null,
  executionGeneration:
    row.execution_generation === null || row.execution_generation === undefined
      ? null
      : Number(row.execution_generation),
  bindingVersion:
    row.binding_version === null || row.binding_version === undefined
      ? null
      : Number(row.binding_version),
  bindingId: row.binding_id ?? null,
  rootRunId: row.root_run_id ?? null,
  answeringRunId: row.answering_run_id ?? null,
  continuations: parseContinuations(row.continuations_json ?? null),
});

const getByCommandSql = Effect.fn("BotRunOutcomeService.getByCommandSql")(function* (
  sql: SqlClient.SqlClient,
  commandId: string,
  consumerKind: BotRunOutcomeConsumerKind,
) {
  const rows = yield* sql<BotRunOutcomeRow>`
    SELECT * FROM bot_run_outcomes
    WHERE command_id = ${commandId} AND consumer_kind = ${consumerKind}
    LIMIT 1
  `;
  return rows[0] === undefined ? null : rowToOutcome(rows[0]);
});

const getOutcomeSql = Effect.fn("BotRunOutcomeService.getOutcomeSql")(function* (
  sql: SqlClient.SqlClient,
  outcomeId: string,
) {
  const rows = yield* sql<BotRunOutcomeRow>`
    SELECT * FROM bot_run_outcomes WHERE outcome_id = ${outcomeId} LIMIT 1
  `;
  return rows[0] === undefined ? null : rowToOutcome(rows[0]);
});

const delivererErrorMessage = (cause: Cause.Cause<unknown>): string => {
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) {
    const value: unknown = failure.value;
    if (typeof value === "string" && value.length > 0) {
      return value.slice(0, 1000);
    }
    if (typeof value === "object" && value !== null && "message" in value) {
      const message = (value as { readonly message?: unknown }).message;
      if (typeof message === "string" && message.length > 0) {
        return message.slice(0, 1000);
      }
    }
  }
  const pretty = Cause.pretty(cause);
  return pretty.length > 1000 ? pretty.slice(0, 1000) : pretty;
};

const runDeliverer = (
  deliverer: BotRunOutcomeDeliverer,
  outcome: BotRunOutcomeRecord,
): Effect.Effect<BotRunOutcomeDeliverResult> =>
  Effect.suspend(
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- injected deliverer boundary is typed unknown and every cause is caught into a retry result here
    () => deliverer(outcome),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.succeed({
        status: "retry",
        errorCode: "deliverer_error",
        errorMessage: delivererErrorMessage(cause),
      } satisfies BotRunOutcomeDeliverResult),
    ),
  );

const makeBotRunOutcomeService = Effect.fn("BotRunOutcomeService.make")(function* (
  database: BotPersistence.BotDatabase["Service"],
): Effect.fn.Return<BotRunOutcomeServiceShape> {
  const reconcileLock = yield* Semaphore.make(1);
  const runDb = Effect.fn("BotRunOutcomeService.runDb")(function* <A, E>(
    operation: string,
    effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  ): Effect.fn.Return<A, BotRunOutcomeServiceError> {
    return yield* database
      .transaction(effect)
      .pipe(
        Effect.mapError((cause) =>
          isBotRunOutcomeStorageError(cause)
            ? cause
            : new BotRunOutcomeStorageError({ operation, cause }),
        ),
      );
  });

  const registerPending: BotRunOutcomeServiceShape["registerPending"] = Effect.fn(
    "BotRunOutcomeService.registerPending",
  )(function* (input) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    return yield* runDb(
      "registerPending",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const existing = yield* getByCommandSql(sql, input.commandId, input.consumerKind);
        if (existing !== null) {
          if (existing.status !== "pending") {
            return existing;
          }
          const userMessageId =
            existing.userMessageId ?? trimmedOrNull(input.userMessageId) ?? null;
          const runId = existing.runId ?? trimmedOrNull(input.runId) ?? null;
          // Root run is the first native run bound to this business execution and is never
          // overwritten; the answering run follows it and is filled in when the send returns.
          const rootRunId = existing.rootRunId ?? trimmedOrNull(input.runId) ?? null;
          const answeringRunId = existing.answeringRunId ?? trimmedOrNull(input.runId) ?? null;
          const executionEnvironmentId =
            existing.executionEnvironmentId ??
            trimmedOrNull(input.executionEnvironmentId) ??
            input.environmentId;
          const executionGeneration =
            existing.executionGeneration ?? input.executionGeneration ?? null;
          const bindingVersion = existing.bindingVersion ?? input.bindingVersion ?? null;
          const bindingId = existing.bindingId ?? trimmedOrNull(input.bindingId) ?? null;
          if (
            userMessageId === existing.userMessageId &&
            runId === existing.runId &&
            rootRunId === existing.rootRunId &&
            answeringRunId === existing.answeringRunId &&
            executionEnvironmentId === existing.executionEnvironmentId &&
            executionGeneration === existing.executionGeneration &&
            bindingVersion === existing.bindingVersion &&
            bindingId === existing.bindingId
          ) {
            return existing;
          }
          const rows = yield* sql<BotRunOutcomeRow>`
            UPDATE bot_run_outcomes
            SET
              user_message_id = ${userMessageId},
              run_id = ${runId},
              root_run_id = ${rootRunId},
              answering_run_id = ${answeringRunId},
              execution_environment_id = ${executionEnvironmentId},
              execution_generation = ${executionGeneration},
              binding_version = ${bindingVersion},
              binding_id = ${bindingId},
              updated_at = ${nowIso}
            WHERE outcome_id = ${existing.outcomeId} AND status = 'pending'
            RETURNING *
          `;
          return rows[0] === undefined ? existing : rowToOutcome(rows[0]);
        }
        const outcomeId = trimmedOrNull(input.outcomeId) ?? `outcome-${NodeCrypto.randomUUID()}`;
        const runId = trimmedOrNull(input.runId) ?? null;
        const rows = yield* sql<BotRunOutcomeRow>`
          INSERT INTO bot_run_outcomes (
            outcome_id,
            bot_id,
            environment_id,
            thread_id,
            command_id,
            user_message_id,
            run_id,
            consumer_kind,
            consumer_ref_json,
            status,
            final_text,
            quiet,
            error_code,
            error_message,
            created_at,
            updated_at,
            settled_at,
            delivered_at,
            execution_environment_id,
            execution_generation,
            binding_version,
            binding_id,
            root_run_id,
            answering_run_id,
            continuations_json
          ) VALUES (
            ${outcomeId},
            ${input.botId},
            ${input.environmentId},
            ${input.threadId},
            ${input.commandId},
            ${trimmedOrNull(input.userMessageId) ?? null},
            ${runId},
            ${input.consumerKind},
            ${serializeJson(input.consumerRef ?? {})},
            'pending',
            NULL,
            0,
            NULL,
            NULL,
            ${nowIso},
            ${nowIso},
            NULL,
            NULL,
            ${trimmedOrNull(input.executionEnvironmentId) ?? input.environmentId},
            ${input.executionGeneration ?? null},
            ${input.bindingVersion ?? null},
            ${trimmedOrNull(input.bindingId) ?? null},
            ${runId},
            ${runId},
            '[]'
          )
          ON CONFLICT (command_id, consumer_kind) DO NOTHING
          RETURNING *
        `;
        if (rows[0] !== undefined) {
          return rowToOutcome(rows[0]);
        }
        const raced = yield* getByCommandSql(sql, input.commandId, input.consumerKind);
        if (raced !== null) {
          return raced;
        }
        return yield* new BotRunOutcomeStorageError({ operation: "registerPending" });
      }),
    );
  });

  const getOutcome: BotRunOutcomeServiceShape["getOutcome"] = Effect.fn(
    "BotRunOutcomeService.getOutcome",
  )(function* (outcomeId) {
    return yield* runDb(
      "getOutcome",
      Effect.flatMap(SqlClient.SqlClient, (sql) => getOutcomeSql(sql, outcomeId)),
    );
  });

  const getByCommand: BotRunOutcomeServiceShape["getByCommand"] = Effect.fn(
    "BotRunOutcomeService.getByCommand",
  )(function* (commandId, consumerKind) {
    return yield* runDb(
      "getByCommand",
      Effect.flatMap(SqlClient.SqlClient, (sql) => getByCommandSql(sql, commandId, consumerKind)),
    );
  });

  const listPendingOrSettled: BotRunOutcomeServiceShape["listPendingOrSettled"] = Effect.fn(
    "BotRunOutcomeService.listPendingOrSettled",
  )(function* (filter) {
    const environmentId = filter?.environmentId ?? null;
    const threadId = filter?.threadId ?? null;
    const consumerKind = filter?.consumerKind ?? null;
    const limit = Math.max(1, Math.min(filter?.limit ?? 100, 1000));
    return yield* runDb(
      "listPendingOrSettled",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<BotRunOutcomeRow>`
          SELECT * FROM bot_run_outcomes
          WHERE status IN ('pending', 'settled')
            AND (${environmentId} IS NULL OR environment_id = ${environmentId})
            AND (${threadId} IS NULL OR thread_id = ${threadId})
            AND (${consumerKind} IS NULL OR consumer_kind = ${consumerKind})
          ORDER BY updated_at ASC, outcome_id ASC
          LIMIT ${limit}
        `;
        return rows.map(rowToOutcome);
      }),
    );
  });

  const markCancelledForBot: BotRunOutcomeServiceShape["markCancelledForBot"] = Effect.fn(
    "BotRunOutcomeService.markCancelledForBot",
  )(function* (botId, reason) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    return yield* runDb(
      "markCancelledForBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ readonly outcome_id: string }>`
          UPDATE bot_run_outcomes
          SET
            status = 'cancelled',
            error_code = 'cancelled',
            error_message = ${reason},
            updated_at = ${nowIso}
          WHERE bot_id = ${botId} AND status IN ('pending', 'settled')
          RETURNING outcome_id
        `;
        return rows.length;
      }),
    );
  });

  const reconcileOutcomesUnlocked = Effect.fn("BotRunOutcomeService.reconcileOutcomes")(function* (
    input: ReconcileBotRunOutcomesInput,
  ) {
    const candidateLimit = Math.max(1, Math.min(input.limit ?? 100, 1000));
    const graceMs = input.missingGraceMs ?? 15_000;
    const clockNowMillis = input.nowMillis ?? DateTime.toEpochMillis(yield* DateTime.now);
    const candidates = yield* runDb(
      "reconcileOutcomes.scan",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const threadId = input.threadId ?? null;
        return yield* sql<BotRunOutcomeRow>`
          SELECT * FROM bot_run_outcomes
          WHERE environment_id = ${input.environmentId}
            AND (${threadId} IS NULL OR thread_id = ${threadId})
            AND (
              status IN ('pending', 'settled')
              OR (status = 'failed' AND delivered_at IS NULL)
            )
          ORDER BY updated_at ASC, outcome_id ASC
          LIMIT ${candidateLimit}
        `;
      }),
    );

    const projectionCache = new Map<string, BotNativeThreadProjection | null>();
    const readProjection = Effect.fn("BotRunOutcomeService.readProjection")(function* (
      environmentId: string,
      threadId: string,
    ) {
      const key = `${environmentId}\u0000${threadId}`;
      if (projectionCache.has(key)) {
        return projectionCache.get(key) ?? null;
      }
      const projection = yield* Effect.suspend(() =>
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- injected projection reader is typed unknown and any cause reads as inconclusive (null)
        input.readProjection(environmentId, threadId),
      ).pipe(Effect.catchCause(() => Effect.succeed(null as BotNativeThreadProjection | null)));
      projectionCache.set(key, projection);
      return projection;
    });

    let settledCount = 0;
    let deliveredCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    let retriedCount = 0;

    for (const candidate of candidates) {
      if (input.canReconcileBot !== undefined) {
        const canReconcileBot = input.canReconcileBot;
        const allowed = yield* Effect.suspend(() => canReconcileBot(candidate.bot_id)).pipe(
          Effect.catchCause(() => Effect.succeed(false)),
        );
        if (!allowed) continue;
      }
      let row = rowToOutcome(candidate);
      const nowIso = DateTime.formatIso(yield* DateTime.now);

      if (row.status === "pending") {
        const projection = yield* readProjection(row.environmentId, row.threadId);
        const extraction = extractSettledRunOutcome(projection, {
          runId: row.runId,
          userMessageId: row.userMessageId,
        });
        if (extraction.kind === "pending") {
          pendingCount += 1;
          continue;
        }
        if (
          (extraction.kind === "missing_run" || extraction.kind === "missing_reply") &&
          clockNowMillis - Date.parse(row.createdAt) < graceMs
        ) {
          pendingCount += 1;
          continue;
        }
        if (extraction.kind === "run_failed") {
          const updated = yield* runDb(
            "reconcileOutcomes.failRun",
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<BotRunOutcomeRow>`
                UPDATE bot_run_outcomes
                SET
                  status = 'failed',
                  run_id = ${extraction.runId},
                  error_code = ${`run_${extraction.runStatus}`},
                  settled_at = ${nowIso},
                  updated_at = ${nowIso}
                WHERE outcome_id = ${row.outcomeId} AND status = 'pending'
                RETURNING *
              `;
              return rows[0] === undefined ? null : rowToOutcome(rows[0]);
            }),
          );
          if (updated !== null) {
            row = updated;
            failedCount += 1;
          }
        } else if (extraction.kind === "missing_run") {
          const updated = yield* runDb(
            "reconcileOutcomes.failMissingRun",
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<BotRunOutcomeRow>`
                UPDATE bot_run_outcomes
                SET
                  status = 'failed',
                  error_code = 'run_not_found',
                  settled_at = ${nowIso},
                  updated_at = ${nowIso}
                WHERE outcome_id = ${row.outcomeId} AND status = 'pending'
                RETURNING *
              `;
              return rows[0] === undefined ? null : rowToOutcome(rows[0]);
            }),
          );
          if (updated !== null) {
            row = updated;
            failedCount += 1;
          }
        } else if (extraction.kind === "missing_reply") {
          const updated = yield* runDb(
            "reconcileOutcomes.failMissingReply",
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<BotRunOutcomeRow>`
                UPDATE bot_run_outcomes
                SET
                  status = 'failed',
                  run_id = ${extraction.runId},
                  error_code = 'missing_run_assistant_reply',
                  settled_at = ${nowIso},
                  updated_at = ${nowIso}
                WHERE outcome_id = ${row.outcomeId} AND status = 'pending'
                RETURNING *
              `;
              return rows[0] === undefined ? null : rowToOutcome(rows[0]);
            }),
          );
          if (updated !== null) {
            row = updated;
            failedCount += 1;
          }
        } else {
          const updated = yield* runDb(
            "reconcileOutcomes.settle",
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<BotRunOutcomeRow>`
                UPDATE bot_run_outcomes
                SET
                  status = 'settled',
                  run_id = ${extraction.runId},
                  final_text = ${extraction.finalText},
                  quiet = ${extraction.quiet ? 1 : 0},
                  settled_at = ${nowIso},
                  updated_at = ${nowIso}
                WHERE outcome_id = ${row.outcomeId} AND status = 'pending'
                RETURNING *
              `;
              return rows[0] === undefined ? null : rowToOutcome(rows[0]);
            }),
          );
          if (updated !== null) {
            row = updated;
            settledCount += 1;
          }
        }
        if (row.status === "pending") {
          pendingCount += 1;
          continue;
        }
        if (row.status === "failed" && row.deliveredAt !== null) {
          continue;
        }
      }

      const deliverer = input.deliverers?.[row.consumerKind];
      if (deliverer === undefined) {
        continue;
      }
      const result = yield* runDeliverer(deliverer, row);
      const deliveredAt = DateTime.formatIso(yield* DateTime.now);

      if (result.status === "delivered") {
        const updated = yield* runDb(
          "reconcileOutcomes.delivered",
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            if (row.status === "settled") {
              const rows = yield* sql<BotRunOutcomeRow>`
                UPDATE bot_run_outcomes
                SET
                  status = 'delivered',
                  delivered_at = ${deliveredAt},
                  error_code = NULL,
                  error_message = NULL,
                  updated_at = ${deliveredAt}
                WHERE outcome_id = ${row.outcomeId} AND status = 'settled'
                RETURNING *
              `;
              return rows[0] === undefined ? null : rowToOutcome(rows[0]);
            }
            const rows = yield* sql<BotRunOutcomeRow>`
              UPDATE bot_run_outcomes
              SET
                delivered_at = ${deliveredAt},
                updated_at = ${deliveredAt}
              WHERE outcome_id = ${row.outcomeId} AND status = 'failed' AND delivered_at IS NULL
              RETURNING *
            `;
            return rows[0] === undefined ? null : rowToOutcome(rows[0]);
          }),
        );
        if (updated !== null) {
          deliveredCount += 1;
        }
      } else if (result.status === "retry") {
        yield* runDb(
          "reconcileOutcomes.retry",
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
            UPDATE bot_run_outcomes
            SET
              error_code = COALESCE(${result.errorCode ?? null}, error_code),
              error_message = COALESCE(${result.errorMessage ?? null}, error_message),
              updated_at = ${deliveredAt}
            WHERE outcome_id = ${row.outcomeId} AND status IN ('settled', 'failed')
          `,
          ),
        );
        retriedCount += 1;
      } else {
        const updated = yield* runDb(
          "reconcileOutcomes.permanentFailure",
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<BotRunOutcomeRow>`
              UPDATE bot_run_outcomes
              SET
                status = 'failed',
                delivered_at = ${deliveredAt},
                error_code = ${result.errorCode},
                error_message = ${result.errorMessage ?? null},
                updated_at = ${deliveredAt}
              WHERE outcome_id = ${row.outcomeId} AND status IN ('settled', 'failed')
              RETURNING *
            `;
            return rows[0] === undefined ? null : rowToOutcome(rows[0]);
          }),
        );
        if (updated !== null) {
          failedCount += 1;
        }
      }
    }

    return {
      scanned: candidates.length,
      settled: settledCount,
      delivered: deliveredCount,
      failed: failedCount,
      pending: pendingCount,
      retried: retriedCount,
    } satisfies ReconcileBotRunOutcomesResult;
  });

  const reconcileOutcomes: BotRunOutcomeServiceShape["reconcileOutcomes"] = (input) =>
    reconcileLock.withPermits(1)(reconcileOutcomesUnlocked(input));

  return {
    registerPending,
    getOutcome,
    getByCommand,
    listPendingOrSettled,
    markCancelledForBot,
    reconcileOutcomes,
  };
});

export const initBotRunOutcomeSchema: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient> =
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(`
      CREATE TABLE IF NOT EXISTS bot_run_outcomes (
        outcome_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        command_id TEXT NOT NULL,
        user_message_id TEXT,
        run_id TEXT,
        consumer_kind TEXT NOT NULL CHECK (
          consumer_kind IN (
            'group',
            'automation',
            'connector',
            'sidechat_close',
            'first_run',
            'look_around',
            'tidy_up'
          )
        ),
        consumer_ref_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('pending', 'settled', 'delivered', 'failed', 'cancelled')
        ),
        final_text TEXT,
        quiet INTEGER NOT NULL DEFAULT 0 CHECK (quiet IN (0, 1)),
        error_code TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        settled_at TEXT,
        delivered_at TEXT,
        execution_environment_id TEXT,
        execution_generation INTEGER,
        binding_version INTEGER,
        binding_id TEXT,
        root_run_id TEXT,
        answering_run_id TEXT,
        continuations_json TEXT
      )
    `);
    // A database that created this table before V8 (or through this schema alone) still gets the
    // business execution identity columns; each addition is idempotent.
    const existingColumns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${"bot_run_outcomes"})
    `;
    const present = new Set(existingColumns.map((column) => column.name));
    for (const [column, definition] of [
      ["execution_environment_id", "TEXT"],
      ["execution_generation", "INTEGER"],
      ["binding_version", "INTEGER"],
      ["binding_id", "TEXT"],
      ["root_run_id", "TEXT"],
      ["answering_run_id", "TEXT"],
      ["continuations_json", "TEXT"],
    ] as const) {
      if (present.has(column)) continue;
      yield* sql.unsafe(`ALTER TABLE bot_run_outcomes ADD COLUMN ${column} ${definition}`);
    }
    yield* sql.unsafe(`
      CREATE UNIQUE INDEX IF NOT EXISTS bot_run_outcomes_command_consumer_uidx
      ON bot_run_outcomes (command_id, consumer_kind)
    `);
    yield* sql.unsafe(`
      CREATE INDEX IF NOT EXISTS bot_run_outcomes_pending_idx
      ON bot_run_outcomes (status, environment_id, updated_at)
    `);
    yield* sql.unsafe(`
      CREATE INDEX IF NOT EXISTS bot_run_outcomes_thread_run_idx
      ON bot_run_outcomes (environment_id, thread_id, run_id)
    `);
  });

export class BotRunOutcomeService extends Context.Service<
  BotRunOutcomeService,
  BotRunOutcomeServiceShape
>()("t3/bots/execution/BotRunOutcomeService") {}

export const layer: Layer.Layer<BotRunOutcomeService, never, BotPersistence.BotDatabase> =
  Layer.effect(
    BotRunOutcomeService,
    Effect.gen(function* () {
      const database = yield* BotPersistence.BotDatabase;
      yield* database.transaction(initBotRunOutcomeSchema).pipe(Effect.orDie);
      return yield* makeBotRunOutcomeService(database);
    }),
  );
