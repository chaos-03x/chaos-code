// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local outcome ids; ids are not replay seeds or credentials.
import * as NodeCrypto from "node:crypto";

import { isQuietBotResult, quietBotResultText } from "@t3tools/shared/botQuietResult";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotSchema from "../store/BotSchema.ts";
import {
  BOT_RUN_OUTCOME_CONSUMER_KINDS,
  BOT_RUN_OUTCOME_RESULT_STATES,
} from "../store/BotSchema.ts";

export { BOT_RUN_OUTCOME_CONSUMER_KINDS, BOT_RUN_OUTCOME_RESULT_STATES };

export type BotRunOutcomeConsumerKind = (typeof BOT_RUN_OUTCOME_CONSUMER_KINDS)[number];

/** The six result states. `unknown` is not terminal: only new reliable evidence may leave it. */
export type BotRunOutcomeResultState = (typeof BOT_RUN_OUTCOME_RESULT_STATES)[number];

export const TERMINAL_RESULT_STATES: ReadonlySet<BotRunOutcomeResultState> = new Set([
  "success",
  "quiet",
  "failed",
  "interrupted",
]);

/**
 * Legacy status words, derived for callers that predate the six-state model. Delivery is a fact on
 * its own (`deliveredAt`), so `settled` / `delivered` only say whether a terminal result reached its
 * target — never what the run itself produced.
 */
export type BotRunOutcomeStatus =
  | "pending"
  | "settled"
  | "delivered"
  | "failed"
  | "cancelled"
  | "unknown";

/** Timer A: from registration until the model is expected to have started. */
export const BOT_OUTCOME_MODEL_START_GRACE_MS = 120_000;
/** Timer B: from a terminal native run until its final reply is expected. */
export const BOT_OUTCOME_FINAL_REPLY_GRACE_MS = 120_000;
/** Due-scheduling for the reconcile scan; never business `updated_at` (spec M8). */
export const BOT_OUTCOME_RECHECK_BASE_MS = 5_000;
export const BOT_OUTCOME_RECHECK_MAX_MS = 300_000;
export const BOT_OUTCOME_RECHECK_SHORT_MS = 1_000;
/**
 * Delivery retries stop here and the row waits for a human. Automatic re-sending only repeats a
 * transport that already failed to confirm its send; after a few honest attempts the delivery is
 * a fact to review, never something to replay forever (spec §18.4).
 */
export const BOT_OUTCOME_DELIVERY_MAX_ATTEMPTS = 5;

/**
 * A native instant as the orchestrator projects it (`DateTime.Utc`), an ISO string, or epoch millis.
 * Callers outside the server pass strings; the projection passes its own value untouched.
 */
export type BotNativeInstant =
  | string
  | number
  | { readonly epochMilliseconds: number }
  | null
  | undefined;

export interface BotNativeProjectionRun {
  readonly id: string;
  readonly status: string;
  readonly userMessageId?: string | null | undefined;
  /** The executor's own terminal time; compared only as a lower bound for timer B. */
  readonly completedAt?: BotNativeInstant;
  readonly requestedAt?: BotNativeInstant;
  readonly startedAt?: BotNativeInstant;
  readonly restartContinuationOfRunId?: string | null | undefined;
  readonly usageLimitContinuationOfRunId?: string | null | undefined;
  readonly manualContinuationOfRunId?: string | null | undefined;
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
 * an interruption, a usage limit or a manual restart. Spec 2D′ §6 owns resolving the chain; this is
 * the persisted shape it reads and appends to.
 */
export interface BotRunContinuation {
  readonly runId: string;
  readonly parentRunId: string;
  readonly relation: "restart" | "usage_limit" | "manual";
  readonly threadId: string;
  readonly observedAt: string;
}

export interface BotRunOutcomeEvidence {
  readonly source: "projection" | "remote_projection" | "receipt" | "late_report";
  readonly observedAt?: string | undefined;
  readonly environmentId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly runStatus?: string | null | undefined;
  readonly completedAt?: string | null | undefined;
  readonly detail?: string | null | undefined;
  readonly deliverySuppressed?: boolean | undefined;
  readonly previousResultState?: string | undefined;
  readonly previousEvidence?: string | null | undefined;
}

export interface BotRunOutcomeRecord {
  readonly outcomeId: string;
  readonly botId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly commandId: string;
  readonly userMessageId: string | null;
  /** Legacy alias of `answeringRunId`. */
  readonly runId: string | null;
  readonly consumerKind: BotRunOutcomeConsumerKind;
  readonly consumerRef: Readonly<Record<string, unknown>>;
  readonly resultState: BotRunOutcomeResultState;
  readonly resultRevision: number;
  /** Legacy status derived from `resultState` + `deliveredAt`; never stored. */
  readonly status: BotRunOutcomeStatus;
  readonly finalText: string | null;
  /** Legacy flag: `resultState === "quiet"`. */
  readonly quiet: boolean;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly settledAt: string | null;
  readonly deliveredAt: string | null;
  readonly runWaitStartedAt: string;
  readonly terminalObservedAt: string | null;
  /** The first native run bound to this business execution. Never overwritten once set. */
  readonly rootRunId: string | null;
  /** The native run that currently answers this business execution (follows continuations). */
  readonly answeringRunId: string | null;
  readonly continuations: ReadonlyArray<BotRunContinuation>;
  /** The environment that executed the run; recorded separately from the registering host. */
  readonly executionEnvironmentId: string | null;
  readonly executionEpoch: number | null;
  readonly executionGeneration: number | null;
  readonly bindingId: string | null;
  readonly bindingVersion: number | null;
  readonly controlVersion: number | null;
  readonly originActionId: string | null;
  readonly deliveryActionId: string | null;
  readonly nextCheckAt: string | null;
  readonly archivedAt: string | null;
  readonly evidence: Readonly<Record<string, unknown>>;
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

/**
 * A consumer's settlement hook. `apply` is SQL only (it runs inside the settlement transaction);
 * `delivered` says the business write *is* the delivery, so `delivered_at` is written with it.
 */
export interface BotRunOutcomeSettler {
  readonly apply: (
    outcome: BotRunOutcomeRecord,
    evidence: BotRunOutcomeEvidence,
  ) => Effect.Effect<{ readonly delivered?: boolean } | void, unknown>;
}

export type BotRunObservation =
  | { readonly kind: "pending"; readonly runId: string | null }
  | { readonly kind: "unreadable"; readonly reason: string }
  | { readonly kind: "environment_mismatch"; readonly reason: string }
  | { readonly kind: "run_not_found"; readonly runId: string | null }
  | {
      readonly kind: "run_failed";
      readonly runId: string;
      readonly runStatus: string;
      readonly completedAt: string | null;
    }
  | {
      readonly kind: "run_interrupted";
      readonly runId: string;
      readonly runStatus: string;
      readonly completedAt: string | null;
    }
  | {
      readonly kind: "run_completed_no_reply";
      readonly runId: string;
      readonly completedAt: string | null;
    }
  | {
      readonly kind: "settled";
      readonly runId: string;
      readonly rawText: string;
      readonly finalText: string;
      readonly quiet: boolean;
      readonly completedAt: string | null;
    };

export type BotRunOutcomeExtraction =
  | { readonly kind: "pending" }
  | { readonly kind: "missing_run" }
  | { readonly kind: "run_failed"; readonly runId: string; readonly runStatus: string }
  | { readonly kind: "run_interrupted"; readonly runId: string; readonly runStatus: string }
  | { readonly kind: "missing_reply"; readonly runId: string }
  | {
      readonly kind: "settled";
      readonly runId: string;
      readonly rawText: string;
      readonly finalText: string;
      readonly quiet: boolean;
    };

/** Only these end a run as a failed run; interruptions are their own category (spec §5.1). */
const PROVIDER_FAILURE_STATUSES: ReadonlySet<string> = new Set(["failed", "error"]);
const INTERRUPTED_RUN_STATUSES: ReadonlySet<string> = new Set([
  "cancelled",
  "canceled",
  "interrupted",
  "aborted",
]);
const COMPLETED_RUN_STATUSES: ReadonlySet<string> = new Set(["completed"]);
const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  ...PROVIDER_FAILURE_STATUSES,
  ...INTERRUPTED_RUN_STATUSES,
  ...COMPLETED_RUN_STATUSES,
]);

const isoFromMillis = (millis: number): string => DateTime.formatIso(DateTime.makeUnsafe(millis));

const trimmedOrNull = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const instantToMillis = (value: BotNativeInstant): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "object") {
    const millis = value.epochMilliseconds;
    return Number.isFinite(millis) ? millis : null;
  }
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? millis : null;
};

const parseMillisOrNull = (value: string | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? millis : null;
};

export interface BotBusinessExecutionResolution {
  readonly rootRunId: string | null;
  readonly answeringRunId: string | null;
  readonly run: BotNativeProjectionRun | null;
  readonly continuations: ReadonlyArray<BotRunContinuation>;
}

const continuationChildOf = (
  runs: ReadonlyArray<BotNativeProjectionRun>,
  parentId: string,
): {
  readonly run: BotNativeProjectionRun;
  readonly relation: BotRunContinuation["relation"];
} | null => {
  const candidates: Array<{
    readonly run: BotNativeProjectionRun;
    readonly relation: BotRunContinuation["relation"];
  }> = [];
  for (const run of runs) {
    if (String(run.manualContinuationOfRunId ?? "") === parentId) {
      candidates.push({ run, relation: "manual" });
    }
    if (String(run.usageLimitContinuationOfRunId ?? "") === parentId) {
      candidates.push({ run, relation: "usage_limit" });
    }
    if (String(run.restartContinuationOfRunId ?? "") === parentId) {
      candidates.push({ run, relation: "restart" });
    }
  }
  if (candidates.length === 0) return null;
  const instantOf = (run: BotNativeProjectionRun): number =>
    instantToMillis(run.startedAt) ??
    instantToMillis(run.requestedAt) ??
    instantToMillis(run.completedAt) ??
    0;
  return [...candidates]
    .sort((left, right) => {
      const byTime = instantOf(left.run) - instantOf(right.run);
      if (byTime !== 0) return byTime;
      return String(left.run.id).localeCompare(String(right.run.id));
    })
    .at(-1)!;
};

/**
 * Follows one business execution's native runs (spec M4). Matching is strictly by run id or user
 * message id — never by position — and only this request's own continuation chain is followed, so
 * an unrelated later turn in the same thread can never supply the answer.
 */
export function resolveBusinessExecution(input: {
  readonly projection: BotNativeThreadProjection;
  readonly rootRunId?: string | null | undefined;
  readonly answeringRunId?: string | null | undefined;
  readonly userMessageId?: string | null | undefined;
  readonly continuations?: ReadonlyArray<BotRunContinuation> | undefined;
  readonly followManualContinuation?: boolean | undefined;
  readonly threadId?: string | undefined;
  readonly nowIso?: string | undefined;
}): BotBusinessExecutionResolution {
  const runs = input.projection.runs;
  const rootId = trimmedOrNull(input.rootRunId);
  const answeringId = trimmedOrNull(input.answeringRunId);
  const userMessageId = trimmedOrNull(input.userMessageId);
  // A known run id is authoritative. The user message id only recovers a run whose id was never
  // persisted (a send that crashed before recording it), so a stale run id can never borrow the
  // answer of a newer turn in the same thread.
  const knownRunId = answeringId ?? rootId;
  const anchor =
    knownRunId !== null
      ? runs.find((run) => String(run.id) === knownRunId)
      : userMessageId === null
        ? undefined
        : runs.find(
            (run) =>
              run.userMessageId !== null &&
              run.userMessageId !== undefined &&
              String(run.userMessageId) === userMessageId,
          );
  if (anchor === undefined) {
    return {
      rootRunId: rootId,
      answeringRunId: answeringId,
      run: null,
      continuations: input.continuations ?? [],
    };
  }
  const visited = new Set<string>([String(anchor.id)]);
  const continuations: Array<BotRunContinuation> = [...(input.continuations ?? [])];
  const known = new Set(continuations.map((entry) => entry.runId));
  let current = anchor;
  const followManual = input.followManualContinuation !== false;
  for (;;) {
    const child = continuationChildOf(runs, String(current.id));
    if (child === null) break;
    if (child.relation === "manual" && !followManual) break;
    const childId = String(child.run.id);
    // A cycle can only come from a malformed projection; stop instead of looping.
    if (visited.has(childId)) break;
    visited.add(childId);
    if (!known.has(childId)) {
      known.add(childId);
      continuations.push({
        runId: childId,
        parentRunId: String(current.id),
        relation: child.relation,
        threadId: input.threadId ?? "",
        // The caller's clock when it has one; otherwise the hop's own instant, never a fake now.
        observedAt:
          input.nowIso ??
          isoFromMillis(
            instantToMillis(child.run.startedAt) ?? instantToMillis(child.run.requestedAt) ?? 0,
          ),
      });
    }
    current = child.run;
  }
  return {
    rootRunId: rootId ?? String(anchor.id),
    answeringRunId: String(current.id),
    run: current,
    continuations,
  };
}

/**
 * Decides one run's outcome from a native thread projection. Matching is strictly by run id or
 * user message id — never by position, so a projection that dropped or reordered runs reads as
 * inconclusive rather than fabricating a failure for a run that may still be alive.
 */
export function extractSettledRunOutcome(
  projection: BotNativeThreadProjection | null,
  locator: {
    readonly runId?: string | null;
    readonly userMessageId?: string | null;
    readonly answeringRunId?: string | null;
    readonly continuations?: ReadonlyArray<BotRunContinuation> | undefined;
  },
): BotRunOutcomeExtraction {
  if (projection === null) {
    return { kind: "pending" };
  }
  const resolution = resolveBusinessExecution({
    projection,
    rootRunId: locator.runId,
    answeringRunId: locator.answeringRunId,
    userMessageId: locator.userMessageId,
    continuations: locator.continuations,
  });
  const matched = resolution.run;
  if (matched === null) {
    return { kind: "missing_run" };
  }
  const matchedId = String(matched.id);
  const runStatus = String(matched.status);
  const normalizedStatus = runStatus.toLowerCase();
  if (!TERMINAL_RUN_STATUSES.has(normalizedStatus)) {
    return { kind: "pending" };
  }
  if (PROVIDER_FAILURE_STATUSES.has(normalizedStatus)) {
    return { kind: "run_failed", runId: matchedId, runStatus };
  }
  if (INTERRUPTED_RUN_STATUSES.has(normalizedStatus)) {
    return { kind: "run_interrupted", runId: matchedId, runStatus };
  }
  const streamingReply = projection.messages.some(
    (message) =>
      message.role === "assistant" &&
      message.streaming === true &&
      message.runId !== null &&
      message.runId !== undefined &&
      String(message.runId) === matchedId,
  );
  // A streaming fragment is never a final reply; wait for the run to flush it.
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

/**
 * The classification the reconciler acts on (spec M3). A projection that could not be read stays
 * `unreadable` and never becomes a failure; only a readable projection that lacks the run, or a
 * completed run with no final reply, starts a grace timer.
 */
export function classifyRunObservation(
  projection: BotNativeThreadProjection | null,
  locator: {
    readonly runId?: string | null;
    readonly userMessageId?: string | null;
    readonly answeringRunId?: string | null;
    readonly continuations?: ReadonlyArray<BotRunContinuation> | undefined;
    readonly readError?: string | null | undefined;
    readonly environmentMismatch?: string | null | undefined;
    readonly threadId?: string | undefined;
    readonly nowIso?: string | undefined;
  },
): BotRunObservation & { readonly continuations: ReadonlyArray<BotRunContinuation> } {
  if (locator.environmentMismatch !== null && locator.environmentMismatch !== undefined) {
    return {
      kind: "environment_mismatch",
      reason: locator.environmentMismatch,
      continuations: locator.continuations ?? [],
    };
  }
  if (projection === null) {
    return {
      kind: "unreadable",
      reason: locator.readError ?? "The native thread projection could not be read.",
      continuations: locator.continuations ?? [],
    };
  }
  const resolution = resolveBusinessExecution({
    projection,
    rootRunId: locator.runId,
    answeringRunId: locator.answeringRunId,
    userMessageId: locator.userMessageId,
    continuations: locator.continuations,
    ...(locator.threadId === undefined ? {} : { threadId: locator.threadId }),
    ...(locator.nowIso === undefined ? {} : { nowIso: locator.nowIso }),
  });
  const matched = resolution.run;
  if (matched === null) {
    return {
      kind: "run_not_found",
      runId: trimmedOrNull(locator.runId),
      continuations: resolution.continuations,
    };
  }
  const extraction = extractSettledRunOutcome(projection, {
    runId: matched.id,
    answeringRunId: null,
    userMessageId: null,
    continuations: resolution.continuations,
  });
  const completedMillis = instantToMillis(matched.completedAt);
  const completedAt = completedMillis === null ? null : isoFromMillis(completedMillis);
  switch (extraction.kind) {
    case "pending":
      return {
        kind: "pending",
        runId: String(matched.id),
        continuations: resolution.continuations,
      };
    case "missing_run":
      return {
        kind: "run_not_found",
        runId: trimmedOrNull(locator.runId),
        continuations: resolution.continuations,
      };
    case "run_failed":
      return {
        kind: "run_failed",
        runId: extraction.runId,
        runStatus: extraction.runStatus,
        completedAt,
        continuations: resolution.continuations,
      };
    case "run_interrupted":
      return {
        kind: "run_interrupted",
        runId: extraction.runId,
        runStatus: extraction.runStatus,
        completedAt,
        continuations: resolution.continuations,
      };
    case "missing_reply":
      return {
        kind: "run_completed_no_reply",
        runId: extraction.runId,
        completedAt,
        continuations: resolution.continuations,
      };
    case "settled":
      return {
        kind: "settled",
        runId: extraction.runId,
        rawText: extraction.rawText,
        finalText: extraction.finalText,
        quiet: extraction.quiet,
        completedAt,
        continuations: resolution.continuations,
      };
  }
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
  readonly executionEpoch?: number | null | undefined;
  readonly executionGeneration?: number | null | undefined;
  readonly bindingVersion?: number | null | undefined;
  readonly bindingId?: string | null | undefined;
  readonly controlVersion?: number | null | undefined;
  readonly originActionId?: string | null | undefined;
  /**
   * Extra durable evidence written with the pending row (for example the forwarded execution
   * intent H must be able to recover from after a crash). Merged into existing pending rows.
   */
  readonly evidence?: Readonly<Record<string, unknown>> | undefined;
}

export interface RecordForwardResendResultInput {
  readonly outcomeId: string;
  readonly executedOnMachineId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly executionEpoch?: number | null | undefined;
  readonly executionGeneration?: number | null | undefined;
}

export type RecordForwardResendResultOutcome =
  | { readonly kind: "updated"; readonly outcome: BotRunOutcomeRecord }
  | { readonly kind: "evidence_only"; readonly outcome: BotRunOutcomeRecord };

export interface SettleBotRunOutcomeInput {
  readonly outcomeId: string;
  readonly resultState: Exclude<BotRunOutcomeResultState, "pending">;
  readonly answeringRunId?: string | null | undefined;
  readonly finalText?: string | null | undefined;
  readonly errorCode?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
  /** The native run's own terminal time; timer B takes the later of it and H's observation. */
  readonly completedAt?: string | null | undefined;
  readonly continuations?: ReadonlyArray<BotRunContinuation> | undefined;
  readonly evidence?: BotRunOutcomeEvidence | undefined;
  readonly nowMillis?: number | undefined;
  /**
   * SQL-only business settlement executed in the same transaction as the result CAS. Returning
   * `{ delivered: true }` means this write *is* the delivery (an H-local consumer).
   */
  readonly apply?: BotRunOutcomeSettler["apply"] | undefined;
  /** Extra columns to write with the settlement, e.g. the pending delivery action id. */
  readonly deliveryActionId?: string | null | undefined;
  /** Rejects the write with `stale` when the row is no longer at this revision. */
  readonly expectedRevision?: number | undefined;
  /** Only these states may move; defaults to `pending` and `unknown`. */
  readonly fromStates?: ReadonlyArray<BotRunOutcomeResultState> | undefined;
}

export type SettleBotRunOutcomeResult =
  | { readonly status: "settled"; readonly outcome: BotRunOutcomeRecord }
  | { readonly status: "stale"; readonly outcome: BotRunOutcomeRecord | null }
  | {
      readonly status: "ineligible";
      readonly reason: string;
      readonly outcome: BotRunOutcomeRecord;
    };

export interface ReconcileBotRunOutcomesInput {
  readonly environmentId: string;
  readonly threadId?: string | undefined;
  readonly readProjection: (
    environmentId: string,
    threadId: string,
  ) => Effect.Effect<BotNativeThreadProjection | null, unknown>;
  /**
   * Per-row projection source when the reader needs the row's own run identity (a remote pull asks
   * the executor about one business execution). Takes priority over `readProjection`.
   */
  readonly readOutcomeProjection?:
    | ((outcome: BotRunOutcomeRecord) => Effect.Effect<BotNativeThreadProjection | null, unknown>)
    | undefined;
  readonly canReconcileBot?: ((botId: string) => Effect.Effect<boolean, never>) | undefined;
  readonly settler?: ((outcome: BotRunOutcomeRecord) => BotRunOutcomeSettler | null) | undefined;
  readonly deliverers?:
    | Partial<Record<BotRunOutcomeConsumerKind, BotRunOutcomeDeliverer>>
    | undefined;
  readonly limit?: number | undefined;
  /** Timer A: from registration until the model is expected to have started. */
  readonly modelStartGraceMs?: number | undefined;
  /** Timer B: from a terminal run until its final reply is expected. */
  readonly finalReplyGraceMs?: number | undefined;
  /** Compatibility for callers that pass one window: it maps onto both timers once. */
  readonly missingGraceMs?: number | undefined;
  readonly nowMillis?: number | undefined;
}

export interface ReconcileBotRunOutcomesResult {
  readonly scanned: number;
  readonly settled: number;
  readonly delivered: number;
  readonly failed: number;
  readonly interrupted: number;
  readonly pending: number;
  readonly deferred: number;
  readonly retried: number;
}

export interface BotRunOutcomeServiceShape {
  readonly registerPending: (
    input: RegisterBotRunOutcomeInput,
  ) => Effect.Effect<BotRunOutcomeRecord, BotRunOutcomeServiceError>;
  /** CAS: only a pending row whose resend cap was never set may move to resendAttempts = 1. */
  readonly markForwardResendAttempt: (
    outcomeId: string,
  ) => Effect.Effect<BotRunOutcomeRecord | null, BotRunOutcomeServiceError>;
  /** Deletes a pending forward intent only when it was provably never sent or matched to a run. */
  readonly discardUnexecutedForwardIntent: (
    commandId: string,
    consumerKind: BotRunOutcomeConsumerKind,
  ) => Effect.Effect<boolean, BotRunOutcomeServiceError>;
  /**
   * Records a resend's actual execution machine on the pending row it belongs to. A row that no
   * longer accepts a pending update keeps its state; the execution evidence lands in its evidence.
   */
  readonly recordForwardResendResult: (
    input: RecordForwardResendResultInput,
  ) => Effect.Effect<RecordForwardResendResultOutcome | null, BotRunOutcomeServiceError>;
  readonly getOutcome: (
    outcomeId: string,
  ) => Effect.Effect<BotRunOutcomeRecord | null, BotRunOutcomeServiceError>;
  readonly getByCommand: (
    commandId: string,
    consumerKind: BotRunOutcomeConsumerKind,
  ) => Effect.Effect<BotRunOutcomeRecord | null, BotRunOutcomeServiceError>;
  /** A machine switch: the old environment's open results become explicitly unknown. */
  readonly markEnvironmentOutcomesUnknown: (input: {
    readonly botId: string;
    readonly fromEnvironmentId: string;
    readonly toEnvironmentId: string;
    readonly newEpoch?: number | null | undefined;
    readonly nowMillis?: number | undefined;
  }) => Effect.Effect<ReadonlyArray<BotRunOutcomeRecord>, BotRunOutcomeServiceError>;
  /** Later reliable evidence corrects an `unknown` result at most once per revision. */
  readonly correctOutcome: (
    input: SettleBotRunOutcomeInput,
  ) => Effect.Effect<SettleBotRunOutcomeResult, BotRunOutcomeServiceError>;
  readonly settleOutcome: (
    input: SettleBotRunOutcomeInput,
  ) => Effect.Effect<SettleBotRunOutcomeResult, BotRunOutcomeServiceError>;
  /** Hides an `unknown` row from the review list without deleting evidence. */
  readonly archiveOutcome: (outcomeId: string) => Effect.Effect<boolean, BotRunOutcomeServiceError>;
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
  readonly consumer_kind: string;
  readonly consumer_ref_json: string;
  readonly result_state: string;
  readonly result_revision: number;
  readonly final_text: string | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly settled_at: string | null;
  readonly delivered_at: string | null;
  readonly run_wait_started_at: string;
  readonly terminal_observed_at: string | null;
  readonly root_run_id: string | null;
  readonly answering_run_id: string | null;
  readonly continuations_json: string;
  readonly execution_environment_id: string | null;
  readonly execution_epoch: number | null;
  readonly execution_generation: number | null;
  readonly binding_id: string | null;
  readonly binding_version: number | null;
  readonly control_version: number | null;
  readonly origin_action_id: string | null;
  readonly delivery_action_id: string | null;
  readonly next_check_at: string | null;
  readonly archived_at: string | null;
  readonly evidence_json: string | null;
}

const parseJsonObject = (value: string | null): Readonly<Record<string, unknown>> => {
  if (value === null) return {};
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

const legacyStatusOf = (
  resultState: BotRunOutcomeResultState,
  deliveredAt: string | null,
): BotRunOutcomeStatus => {
  switch (resultState) {
    case "pending":
      return "pending";
    case "unknown":
      return deliveredAt === null ? "unknown" : "delivered";
    case "interrupted":
      return deliveredAt === null ? "cancelled" : "delivered";
    case "failed":
      return deliveredAt === null ? "failed" : "delivered";
    case "success":
    case "quiet":
      return deliveredAt === null ? "settled" : "delivered";
  }
};

const rowToOutcome = (row: BotRunOutcomeRow): BotRunOutcomeRecord => {
  const resultState = (BOT_RUN_OUTCOME_RESULT_STATES as ReadonlyArray<string>).includes(
    row.result_state,
  )
    ? (row.result_state as BotRunOutcomeResultState)
    : "unknown";
  const answeringRunId = row.answering_run_id;
  return {
    outcomeId: row.outcome_id,
    botId: row.bot_id,
    environmentId: row.environment_id,
    threadId: row.thread_id,
    commandId: row.command_id,
    userMessageId: row.user_message_id,
    runId: answeringRunId,
    consumerKind: row.consumer_kind as BotRunOutcomeConsumerKind,
    consumerRef: parseJsonObject(row.consumer_ref_json),
    resultState,
    resultRevision: Number(row.result_revision ?? 0),
    status: legacyStatusOf(resultState, row.delivered_at),
    finalText: row.final_text,
    quiet: resultState === "quiet",
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    settledAt: row.settled_at,
    deliveredAt: row.delivered_at,
    runWaitStartedAt: row.run_wait_started_at,
    terminalObservedAt: row.terminal_observed_at,
    rootRunId: row.root_run_id,
    answeringRunId,
    continuations: parseContinuations(row.continuations_json),
    executionEnvironmentId: row.execution_environment_id,
    executionEpoch:
      row.execution_epoch === null || row.execution_epoch === undefined
        ? null
        : Number(row.execution_epoch),
    executionGeneration:
      row.execution_generation === null || row.execution_generation === undefined
        ? null
        : Number(row.execution_generation),
    bindingId: row.binding_id,
    bindingVersion:
      row.binding_version === null || row.binding_version === undefined
        ? null
        : Number(row.binding_version),
    controlVersion:
      row.control_version === null || row.control_version === undefined
        ? null
        : Number(row.control_version),
    originActionId: row.origin_action_id,
    deliveryActionId: row.delivery_action_id,
    nextCheckAt: row.next_check_at,
    archivedAt: row.archived_at,
    evidence: parseJsonObject(row.evidence_json),
  };
};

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

const recheckBackoffMs = (attempt: number): number =>
  Math.min(
    BOT_OUTCOME_RECHECK_BASE_MS * 3 ** Math.max(0, Math.min(attempt, 10)),
    BOT_OUTCOME_RECHECK_MAX_MS,
  );

const attemptCountOf = (outcome: BotRunOutcomeRecord): number => {
  const value = outcome.evidence.reconcileAttempts;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
};

/** Delivery attempts, kept apart from the reconcile counter so a retry can back off on its own. */
const deliveryAttemptsOf = (outcome: BotRunOutcomeRecord): number => {
  const value = outcome.evidence.deliveryAttempts;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
};

/**
 * Timer B's anchor (spec §18.2, ruled): the later of the executor's `completedAt` and H's first
 * observation. A missing or invalid timestamp falls back to H's observation, so a machine with a
 * lagging clock can never spend H's grace window for it.
 */
export const finalReplyAnchorMs = (
  completedAt: string | null | undefined,
  terminalObservedAt: string | null | undefined,
  nowMillis: number,
): number => {
  const observed = parseMillisOrNull(terminalObservedAt) ?? nowMillis;
  const completed = parseMillisOrNull(completedAt);
  if (completed === null) return observed;
  return Math.max(observed, completed);
};

/**
 * One definition of U11's move fact, shared by the outcome service and the switch commit: the old
 * environment's open rows become `unknown`, archived, and settlement-less. Since `unknown` is not
 * terminal `settled_at` stays NULL, and the archive blocks review only, never correction.
 */
export const markEnvironmentOutcomesUnknownSql = Effect.fn(
  "BotRunOutcomeService.markEnvironmentOutcomesUnknownSql",
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly botId: string;
    readonly fromEnvironmentId: string;
    readonly toEnvironmentId: string;
    readonly newEpoch: number | null;
    readonly nowMillis: number;
  },
) {
  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(input.nowMillis));
  const detail = `The bot moved from ${input.fromEnvironmentId} to ${input.toEnvironmentId} at epoch ${input.newEpoch ?? "unknown"}; the old run's result is unknown until evidence arrives.`;
  const rows = yield* sql<BotRunOutcomeRow>`
    UPDATE bot_run_outcomes
    SET
      result_state = 'unknown',
      result_revision = result_revision + 1,
      error_code = 'execution_environment_changed',
      error_message = ${detail},
      settled_at = NULL,
      next_check_at = NULL,
      archived_at = COALESCE(archived_at, ${nowIso}),
      evidence_json = json_set(
        COALESCE(evidence_json, '{}'),
        '$.lastSettlement',
        json_object(
          'source', 'projection',
          'observedAt', ${nowIso},
          'detail', ${detail},
          'previousResultState', result_state
        )
      ),
      updated_at = ${nowIso}
    WHERE bot_id = ${input.botId}
      AND environment_id = ${input.fromEnvironmentId}
      AND result_state = 'pending'
    RETURNING *
  `;
  return rows.map(rowToOutcome);
});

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
          if (existing.resultState !== "pending") {
            return existing;
          }
          const userMessageId = existing.userMessageId ?? trimmedOrNull(input.userMessageId);
          const rootRunId = existing.rootRunId ?? trimmedOrNull(input.runId);
          const answeringRunId = existing.answeringRunId ?? trimmedOrNull(input.runId);
          // A forwarded intent is registered before the executor answers, when the native thread
          // is not known yet. The later registration fills it in; a known thread is never replaced.
          const threadId =
            existing.threadId.trim().length === 0 && input.threadId.trim().length > 0
              ? input.threadId.trim()
              : existing.threadId;
          const executionEnvironmentId =
            existing.executionEnvironmentId ??
            trimmedOrNull(input.executionEnvironmentId) ??
            input.environmentId;
          const executionEpoch = existing.executionEpoch ?? input.executionEpoch ?? null;
          const executionGeneration =
            existing.executionGeneration ?? input.executionGeneration ?? null;
          const bindingVersion = existing.bindingVersion ?? input.bindingVersion ?? null;
          const bindingId = existing.bindingId ?? trimmedOrNull(input.bindingId);
          const controlVersion = existing.controlVersion ?? input.controlVersion ?? null;
          const originActionId = existing.originActionId ?? trimmedOrNull(input.originActionId);
          const evidence =
            input.evidence === undefined
              ? existing.evidence
              : { ...existing.evidence, ...input.evidence };
          const evidenceJson =
            input.evidence === undefined
              ? serializeJson(existing.evidence)
              : serializeJson(evidence);
          const existingEvidenceJson = serializeJson(existing.evidence);
          if (
            userMessageId === existing.userMessageId &&
            rootRunId === existing.rootRunId &&
            answeringRunId === existing.answeringRunId &&
            threadId === existing.threadId &&
            executionEnvironmentId === existing.executionEnvironmentId &&
            executionEpoch === existing.executionEpoch &&
            executionGeneration === existing.executionGeneration &&
            bindingVersion === existing.bindingVersion &&
            bindingId === existing.bindingId &&
            controlVersion === existing.controlVersion &&
            originActionId === existing.originActionId &&
            evidenceJson === existingEvidenceJson
          ) {
            return existing;
          }
          const rows = yield* sql<BotRunOutcomeRow>`
            UPDATE bot_run_outcomes
            SET
              thread_id = ${threadId},
              user_message_id = ${userMessageId},
              root_run_id = ${rootRunId},
              answering_run_id = ${answeringRunId},
              execution_environment_id = ${executionEnvironmentId},
              execution_epoch = ${executionEpoch},
              execution_generation = ${executionGeneration},
              binding_version = ${bindingVersion},
              binding_id = ${bindingId},
              control_version = ${controlVersion},
              origin_action_id = ${originActionId},
              evidence_json = ${evidenceJson},
              updated_at = ${nowIso}
            WHERE outcome_id = ${existing.outcomeId} AND result_state = 'pending'
            RETURNING *
          `;
          return rows[0] === undefined ? existing : rowToOutcome(rows[0]);
        }
        const outcomeId = trimmedOrNull(input.outcomeId) ?? `outcome-${NodeCrypto.randomUUID()}`;
        const runId = trimmedOrNull(input.runId);
        const rows = yield* sql<BotRunOutcomeRow>`
          INSERT INTO bot_run_outcomes (
            outcome_id,
            bot_id,
            environment_id,
            thread_id,
            command_id,
            user_message_id,
            consumer_kind,
            consumer_ref_json,
            result_state,
            result_revision,
            final_text,
            error_code,
            error_message,
            created_at,
            updated_at,
            settled_at,
            delivered_at,
            run_wait_started_at,
            terminal_observed_at,
            root_run_id,
            answering_run_id,
            continuations_json,
            execution_environment_id,
            execution_epoch,
            execution_generation,
            binding_id,
            binding_version,
            control_version,
            origin_action_id,
            delivery_action_id,
            next_check_at,
            archived_at,
            evidence_json
          ) VALUES (
            ${outcomeId},
            ${input.botId},
            ${input.environmentId},
            ${input.threadId},
            ${input.commandId},
            ${trimmedOrNull(input.userMessageId) ?? null},
            ${input.consumerKind},
            ${serializeJson(input.consumerRef ?? {})},
            'pending',
            0,
            NULL,
            NULL,
            NULL,
            ${nowIso},
            ${nowIso},
            NULL,
            NULL,
            ${nowIso},
            NULL,
            ${runId},
            ${runId},
            '[]',
            ${trimmedOrNull(input.executionEnvironmentId) ?? input.environmentId},
            ${input.executionEpoch ?? null},
            ${input.executionGeneration ?? null},
            ${trimmedOrNull(input.bindingId)},
            ${input.bindingVersion ?? null},
            ${input.controlVersion ?? null},
            ${trimmedOrNull(input.originActionId)},
            NULL,
            NULL,
            NULL,
            ${input.evidence === undefined ? null : serializeJson(input.evidence)}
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

  const markForwardResendAttempt: BotRunOutcomeServiceShape["markForwardResendAttempt"] = Effect.fn(
    "BotRunOutcomeService.markForwardResendAttempt",
  )(function* (outcomeId) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    return yield* runDb(
      "markForwardResendAttempt",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<BotRunOutcomeRow>`
            UPDATE bot_run_outcomes
            SET
              evidence_json = json_set(
                COALESCE(evidence_json, '{}'),
                '$.forwardIntent.resendAttempts', 1,
                '$.forwardIntent.resentAt', ${nowIso}
              ),
              updated_at = ${nowIso}
            WHERE outcome_id = ${outcomeId}
              AND result_state = 'pending'
              AND json_extract(
                COALESCE(evidence_json, '{}'),
                '$.forwardIntent.resendAttempts'
              ) IS NULL
            RETURNING *
          `;
        return rows[0] === undefined ? null : rowToOutcome(rows[0]);
      }),
    );
  });

  const recordForwardResendResult: BotRunOutcomeServiceShape["recordForwardResendResult"] =
    Effect.fn("BotRunOutcomeService.recordForwardResendResult")(function* (input) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* runDb(
        "recordForwardResendResult",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const updatedRows = yield* sql<BotRunOutcomeRow>`
            UPDATE bot_run_outcomes
            SET
              environment_id = ${input.executedOnMachineId},
              execution_environment_id = ${input.executedOnMachineId},
              execution_epoch = COALESCE(${input.executionEpoch ?? null}, execution_epoch),
              execution_generation = ${input.executionGeneration ?? null},
              thread_id = ${input.threadId},
              root_run_id = COALESCE(root_run_id, ${input.runId}),
              answering_run_id = COALESCE(answering_run_id, ${input.runId}),
              updated_at = ${nowIso}
            WHERE outcome_id = ${input.outcomeId}
              AND result_state = 'pending'
            RETURNING *
          `;
          const updated = updatedRows[0];
          if (updated !== undefined) {
            return { kind: "updated" as const, outcome: rowToOutcome(updated) };
          }
          const currentRows = yield* sql<BotRunOutcomeRow>`
            SELECT * FROM bot_run_outcomes WHERE outcome_id = ${input.outcomeId} LIMIT 1
          `;
          const current = currentRows[0];
          if (current === undefined) return null;
          const evidence = {
            executedOnMachineId: input.executedOnMachineId,
            previousEnvironmentId: current.environment_id,
            threadId: input.threadId,
            runId: input.runId,
            executionEpoch: input.executionEpoch ?? null,
            executionGeneration: input.executionGeneration ?? null,
            recordedAt: nowIso,
          };
          const rows = yield* sql<BotRunOutcomeRow>`
            UPDATE bot_run_outcomes
            SET
              evidence_json = json_set(
                COALESCE(evidence_json, '{}'),
                '$.forwardResendResult', json(${serializeJson(evidence)})
              ),
              updated_at = ${nowIso}
            WHERE outcome_id = ${input.outcomeId}
              AND result_state <> 'pending'
            RETURNING *
          `;
          const row = rows[0] ?? current;
          return { kind: "evidence_only" as const, outcome: rowToOutcome(row) };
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

  const settleOutcomeUnlocked = Effect.fn("BotRunOutcomeService.settleOutcome")(function* (
    input: SettleBotRunOutcomeInput,
  ): Effect.fn.Return<SettleBotRunOutcomeResult, BotRunOutcomeServiceError> {
    const nowMillis = input.nowMillis ?? DateTime.toEpochMillis(yield* DateTime.now);
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMillis));
    const fromStates = input.fromStates ?? ["pending", "unknown"];
    return yield* runDb(
      "settleOutcome",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* getOutcomeSql(sql, input.outcomeId);
        if (current === null) return { status: "stale" as const, outcome: null };
        if (!fromStates.includes(current.resultState)) {
          return current.resultState === input.resultState
            ? ({ status: "settled" as const, outcome: current } satisfies SettleBotRunOutcomeResult)
            : ({ status: "stale" as const, outcome: current } satisfies SettleBotRunOutcomeResult);
        }
        if (
          input.expectedRevision !== undefined &&
          input.expectedRevision !== current.resultRevision
        ) {
          return { status: "stale" as const, outcome: current };
        }
        const terminal = input.resultState !== "unknown";
        // A terminal result no longer needs the resend payload H kept while the intent was open;
        // an `unknown` row keeps it so a later scan can still verify or resend by commandId.
        const priorEvidence: Record<string, unknown> = { ...current.evidence };
        if (terminal) delete priorEvidence.forwardIntent;
        // A local settlement that still owes a delivery says so here, so a crash between this
        // commit and the delivery can be finished by a later scan. A restore freeze does not, so
        // it is never re-delivered.
        const owesDelivery =
          terminal &&
          input.deliveryActionId === undefined &&
          input.evidence?.deliverySuppressed !== true;
        const evidence: Readonly<Record<string, unknown>> = {
          ...priorEvidence,
          ...(owesDelivery ? { deliveryOwed: true } : {}),
          lastSettlement: {
            ...input.evidence,
            previousResultState: current.resultState,
            previousEvidence: serializeJson(priorEvidence),
          },
        };
        const nextRevision = current.resultRevision + 1;
        const continuations =
          input.continuations === undefined ? current.continuations : input.continuations;
        const rows = yield* sql<BotRunOutcomeRow>`
          UPDATE bot_run_outcomes
          SET
            result_state = ${input.resultState},
            result_revision = ${nextRevision},
            answering_run_id = COALESCE(${trimmedOrNull(input.answeringRunId)}, answering_run_id),
            final_text = COALESCE(${input.finalText ?? null}, final_text),
            error_code = ${input.errorCode ?? null},
            error_message = ${input.errorMessage ?? null},
            settled_at = ${terminal ? nowIso : null},
            terminal_observed_at = COALESCE(terminal_observed_at, ${nowIso}),
            continuations_json = ${serializeJson(continuations)},
            delivery_action_id = COALESCE(
              ${trimmedOrNull(input.deliveryActionId)},
              delivery_action_id
            ),
            next_check_at = NULL,
            evidence_json = ${serializeJson(evidence)},
            updated_at = ${nowIso}
          WHERE outcome_id = ${input.outcomeId}
            AND result_state = ${current.resultState}
            AND result_revision = ${current.resultRevision}
          RETURNING *
        `;
        const written = rows[0];
        if (written === undefined) {
          // Another settler won the same revision; hand back the row it wrote.
          const raced = yield* getOutcomeSql(sql, input.outcomeId);
          return { status: "stale" as const, outcome: raced };
        }
        const settled = rowToOutcome(written);
        if (input.apply !== undefined) {
          // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- injected consumer settlement hook is typed unknown; every cause becomes a storage error below
          const applied = yield* input
            .apply(settled, {
              source: "projection",
              ...input.evidence,
            })
            .pipe(
              Effect.mapError((cause) =>
                isBotRunOutcomeStorageError(cause)
                  ? cause
                  : new BotRunOutcomeStorageError({ operation: "settleOutcome.apply", cause }),
              ),
            );
          const delivered = applied !== null && applied !== undefined && applied.delivered === true;
          if (delivered) {
            const stamped = yield* sql<BotRunOutcomeRow>`
              UPDATE bot_run_outcomes
              SET delivered_at = COALESCE(delivered_at, ${nowIso}), updated_at = ${nowIso}
              WHERE outcome_id = ${input.outcomeId}
              RETURNING *
            `;
            return {
              status: "settled" as const,
              outcome: stamped[0] === undefined ? settled : rowToOutcome(stamped[0]),
            };
          }
        }
        return { status: "settled" as const, outcome: settled };
      }),
    );
  });

  const settleOutcome: BotRunOutcomeServiceShape["settleOutcome"] = (input) =>
    settleOutcomeUnlocked(input);

  const correctOutcome: BotRunOutcomeServiceShape["correctOutcome"] = (input) =>
    settleOutcomeUnlocked({ ...input, fromStates: input.fromStates ?? ["unknown"] });

  const archiveOutcome: BotRunOutcomeServiceShape["archiveOutcome"] = Effect.fn(
    "BotRunOutcomeService.archiveOutcome",
  )(function* (outcomeId) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    return yield* runDb(
      "archiveOutcome",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ readonly outcome_id: string }>`
          UPDATE bot_run_outcomes
          SET archived_at = COALESCE(archived_at, ${nowIso}), updated_at = ${nowIso}
          WHERE outcome_id = ${outcomeId} AND result_state = 'unknown'
          RETURNING outcome_id
        `;
        return rows.length > 0;
      }),
    );
  });

  const markEnvironmentOutcomesUnknown: BotRunOutcomeServiceShape["markEnvironmentOutcomesUnknown"] =
    Effect.fn("BotRunOutcomeService.markEnvironmentOutcomesUnknown")(function* (input) {
      const nowMillis = input.nowMillis ?? DateTime.toEpochMillis(yield* DateTime.now);
      return yield* runDb(
        "markEnvironmentOutcomesUnknown",
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          markEnvironmentOutcomesUnknownSql(sql, {
            botId: input.botId,
            fromEnvironmentId: input.fromEnvironmentId,
            toEnvironmentId: input.toEnvironmentId,
            newEpoch: input.newEpoch ?? null,
            nowMillis,
          }),
        ),
      );
    });

  const reconcileOutcomesUnlocked = Effect.fn("BotRunOutcomeService.reconcileOutcomes")(function* (
    input: ReconcileBotRunOutcomesInput,
  ) {
    const candidateLimit = Math.max(1, Math.min(input.limit ?? 100, 1000));
    // Callers that still pass one window keep their old single value for both timers (spec M3).
    const modelStartGraceMs =
      input.modelStartGraceMs ?? input.missingGraceMs ?? BOT_OUTCOME_MODEL_START_GRACE_MS;
    const finalReplyGraceMs =
      input.finalReplyGraceMs ?? input.missingGraceMs ?? BOT_OUTCOME_FINAL_REPLY_GRACE_MS;
    const clockNowMillis = input.nowMillis ?? DateTime.toEpochMillis(yield* DateTime.now);
    /**
     * Finishes one already-terminal row's delivery. Idempotent: a delivered row is left alone, a
     * retry only records the delivery error and its own next attempt, and a row with no deliverer
     * or an exhausted retry budget stops being scanned instead of being re-sent forever (§18.4).
     */
    const deliverSettled = Effect.fn("BotRunOutcomeService.deliverSettled")(function* (
      row: BotRunOutcomeRecord,
    ): Effect.fn.Return<"delivered" | "retried" | "skipped", BotRunOutcomeServiceError> {
      if (row.deliveredAt !== null) return "delivered" as const;
      // `unknown` and `pending` are not results yet: nothing may be delivered for them (§4.4).
      if (!TERMINAL_RESULT_STATES.has(row.resultState)) return "skipped" as const;
      // Only a settlement that recorded an owed delivery is picked up here: a restored or frozen
      // row never is. A permanent verdict is final for this revision.
      if (row.evidence.deliveryOwed !== true) return "skipped" as const;
      if (row.evidence.deliveryPermanent !== undefined) return "skipped" as const;
      const deliveredAt = DateTime.formatIso(DateTime.makeUnsafe(clockNowMillis));
      const deliverer = input.deliverers?.[row.consumerKind];
      if (deliverer === undefined) {
        // A kind without a deliverer would otherwise satisfy the terminal scan predicate forever
        // and starve every row behind it. Keep the verdict; record the refusal as its own fact.
        yield* runDb(
          "reconcileOutcomes.noDeliverer",
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
                UPDATE bot_run_outcomes
                SET
                  evidence_json = json_set(
                    COALESCE(evidence_json, '{}'),
                    '$.deliveryPermanent', 'no_deliverer'
                  ),
                  updated_at = ${deliveredAt}
                WHERE outcome_id = ${row.outcomeId}
              `,
          ),
        );
        return "skipped" as const;
      }
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- injected deliverer is typed unknown; every cause is caught into a retry result here
      const result = yield* Effect.suspend(() => deliverer(row)).pipe(
        Effect.catchCause(() =>
          Effect.succeed<BotRunOutcomeDeliverResult>({
            status: "retry",
            errorCode: "deliverer_error",
          }),
        ),
      );
      if (result.status === "delivered") {
        yield* runDb(
          "reconcileOutcomes.delivered",
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
                UPDATE bot_run_outcomes
                SET delivered_at = COALESCE(delivered_at, ${deliveredAt}),
                  next_check_at = NULL,
                  evidence_json = json_remove(
                    COALESCE(evidence_json, '{}'),
                    '$.deliveryOwed',
                    '$.deliveryAttempts',
                    '$.deliveryLastError',
                    '$.deliveryLastErrorMessage'
                  ),
                  updated_at = ${deliveredAt}
                WHERE outcome_id = ${row.outcomeId}
              `,
          ),
        );
        return "delivered" as const;
      }
      const attempts = deliveryAttemptsOf(row) + 1;
      if (result.status === "retry" && attempts < BOT_OUTCOME_DELIVERY_MAX_ATTEMPTS) {
        const nextIso = DateTime.formatIso(
          DateTime.makeUnsafe(clockNowMillis + recheckBackoffMs(attempts)),
        );
        // The delivery error is a delivery fact, never the run's verdict: it lives in evidence and
        // its own next attempt keeps a persistently failing row out of the head of the queue.
        yield* runDb(
          "reconcileOutcomes.retry",
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
                UPDATE bot_run_outcomes
                SET
                  next_check_at = ${nextIso},
                  evidence_json = json_set(
                    COALESCE(evidence_json, '{}'),
                    '$.deliveryAttempts', ${attempts},
                    '$.deliveryLastError', ${result.errorCode ?? null},
                    '$.deliveryLastErrorMessage', ${result.errorMessage ?? null}
                  ),
                  updated_at = ${deliveredAt}
                WHERE outcome_id = ${row.outcomeId}
              `,
          ),
        );
        return "retried" as const;
      }
      // A permanent delivery failure — or an exhausted retry budget — is a delivery fact, not a new
      // run result: the original reply stays readable and the row stops automatic delivery so a
      // human decides what happens next (§18.4: never blindly re-send).
      const exhausted = result.status === "retry";
      const permanentCode = exhausted ? "delivery_retries_exhausted" : result.errorCode;
      if (exhausted) {
        // The run's own verdict stays untouched; only the delivery evidence names the exhaustion.
        yield* runDb(
          "reconcileOutcomes.retryExhausted",
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
                UPDATE bot_run_outcomes
                SET
                  evidence_json = json_set(
                    COALESCE(evidence_json, '{}'),
                    '$.deliveryAttempts', ${attempts},
                    '$.deliveryPermanent', ${permanentCode},
                    '$.deliveryLastError', ${result.errorCode ?? null},
                    '$.deliveryLastErrorMessage', ${result.errorMessage ?? null}
                  ),
                  updated_at = ${deliveredAt}
                WHERE outcome_id = ${row.outcomeId}
              `,
          ),
        );
        return "skipped" as const;
      }
      yield* runDb(
        "reconcileOutcomes.permanentFailure",
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
              UPDATE bot_run_outcomes
              SET
                error_code = ${permanentCode},
                error_message = ${result.errorMessage ?? null},
                evidence_json = json_set(
                  COALESCE(evidence_json, '{}'),
                  '$.deliveryAttempts', ${attempts},
                  '$.deliveryPermanent', ${permanentCode},
                  '$.deliveryLastError', ${result.errorCode ?? null},
                  '$.deliveryLastErrorMessage', ${result.errorMessage ?? null}
                ),
                updated_at = ${deliveredAt}
              WHERE outcome_id = ${row.outcomeId}
            `,
        ),
      );
      return "skipped" as const;
    });

    const candidates = yield* runDb(
      "reconcileOutcomes.scan",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const threadId = input.threadId ?? null;
        const nowIso = DateTime.formatIso(DateTime.makeUnsafe(clockNowMillis));
        // Rows that cannot progress move their own `next_check_at` so they never block the queue
        // (U3); a terminal row with no delivery is scanned so a crash cannot leave it un-notified, and
        // an `unknown` row only under the remote reader's two gates. A row inside timer B's reply wait
        // is re-read every tick so a late reply settles at once (U1); every other row keeps its backoff.
        return yield* sql<BotRunOutcomeRow>`
            SELECT * FROM bot_run_outcomes
            WHERE (${threadId} IS NULL OR thread_id = ${threadId})
              AND (
                (
                  result_state = 'pending'
                  AND (
                    next_check_at IS NULL
                    OR next_check_at <= ${nowIso}
                    OR json_extract(COALESCE(evidence_json, '{}'), '$.lastObservation.kind') IN (
                      'run_completed_waiting_for_reply',
                      'run_interrupted_waiting_for_continuation'
                    )
                  )
                )
                OR (
                  result_state IN ('success', 'quiet', 'failed', 'interrupted')
                  AND delivered_at IS NULL
                  AND (next_check_at IS NULL OR next_check_at <= ${nowIso})
                  AND json_extract(COALESCE(evidence_json, '{}'), '$.deliveryOwed') = 1
                  AND json_extract(COALESCE(evidence_json, '{}'), '$.deliveryPermanent') IS NULL
                )
                OR (
                  result_state = 'unknown'
                  AND delivered_at IS NULL
                  AND (next_check_at IS NULL OR next_check_at <= ${nowIso})
                  AND EXISTS (
                    SELECT 1
                    FROM bot_coordinator_state AS coordinator
                    WHERE coordinator.bot_id = bot_run_outcomes.bot_id
                      AND coordinator.active_machine_id = bot_run_outcomes.environment_id
                      AND coordinator.active_switch_id IS NOT NULL
                      AND trim(coordinator.active_switch_id) <> ''
                  )
                )
              )
            ORDER BY COALESCE(next_check_at, created_at) ASC, outcome_id ASC
            LIMIT ${candidateLimit}
          `;
      }),
    );

    const projectionCache = new Map<string, BotNativeThreadProjection | null>();
    const readProjection = Effect.fn("BotRunOutcomeService.readProjection")(function* (
      outcome: BotRunOutcomeRecord,
    ) {
      // A forwarded intent row has no thread id yet; its projection is about one command, never the
      // empty thread every other open intent shares.
      const key =
        outcome.threadId.length === 0
          ? `${outcome.environmentId}\u0000command:${outcome.commandId}`
          : `${outcome.environmentId}\u0000${outcome.threadId}`;
      const cached = projectionCache.get(key);
      if (cached !== undefined) return cached;
      const readOnce: Effect.Effect<BotNativeThreadProjection | null, unknown> = Effect.suspend(
        () => {
          const reader = input.readOutcomeProjection;
          return reader === undefined
            ? input.readProjection(outcome.environmentId, outcome.threadId)
            : reader(outcome);
        },
      );
      // Any cause reads as inconclusive: a projection that could not be read is never evidence.
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the injected reader's error type is unknown; every cause becomes null here
      const projection = yield* readOnce.pipe(
        Effect.catchCause(() => Effect.succeed(null as BotNativeThreadProjection | null)),
      );
      projectionCache.set(key, projection);
      return projection;
    });

    let settledCount = 0;
    let deliveredCount = 0;
    let failedCount = 0;
    let interruptedCount = 0;
    let pendingCount = 0;
    let deferredCount = 0;
    let retriedCount = 0;

    const scheduleNextCheck = (
      outcome: BotRunOutcomeRecord,
      delayMs: number,
      extraEvidence: Readonly<Record<string, unknown>>,
      scheduleOptions?: { readonly resetAttempts?: boolean },
    ) =>
      runDb(
        "reconcileOutcomes.schedule",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nextIso = DateTime.formatIso(
            DateTime.makeUnsafe(clockNowMillis + Math.max(0, delayMs)),
          );
          const evidence = {
            ...outcome.evidence,
            reconcileAttempts:
              scheduleOptions?.resetAttempts === true ? 0 : attemptCountOf(outcome) + 1,
            lastObservation: { ...extraEvidence, observedAt: nextIso },
          };
          yield* sql`
              UPDATE bot_run_outcomes
              SET next_check_at = ${nextIso}, evidence_json = ${serializeJson(evidence)}
              WHERE outcome_id = ${outcome.outcomeId}
                AND result_state IN ('pending', 'unknown')
                AND result_revision = ${outcome.resultRevision}
            `;
        }),
      );

    const noteTerminalObservation = (outcome: BotRunOutcomeRecord) =>
      outcome.terminalObservedAt !== null
        ? Effect.succeed(outcome.terminalObservedAt)
        : runDb(
            "reconcileOutcomes.terminalObserved",
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const observedIso = DateTime.formatIso(DateTime.makeUnsafe(clockNowMillis));
              const rows = yield* sql<{ readonly terminal_observed_at: string | null }>`
                  UPDATE bot_run_outcomes
                  SET terminal_observed_at = ${observedIso}
                  WHERE outcome_id = ${outcome.outcomeId} AND terminal_observed_at IS NULL
                  RETURNING terminal_observed_at
                `;
              return rows[0]?.terminal_observed_at ?? observedIso;
            }),
          );

    for (const candidate of candidates) {
      let row = rowToOutcome(candidate);
      // A terminal row only needs its delivery finished: re-reading its run could contradict a
      // verdict that already committed. Delivery is idempotent, so a second scan is harmless.
      // An `unknown` row is not terminal either: it re-reads the executor's projection and only
      // later reliable evidence may correct it into a real result (§4.4).
      if (row.resultState !== "pending" && row.resultState !== "unknown") {
        const delivered = yield* deliverSettled(row);
        if (delivered === "delivered") deliveredCount += 1;
        else if (delivered === "retried") retriedCount += 1;
        continue;
      }
      const correcting = row.resultState === "unknown";
      // Only a local run needs this machine to be the bot's active coordinator; a forwarded one
      // is reconciled where its business record lives. An `unknown` row was already gated by the
      // scan's active-machine predicate, so a stale coordinator row here says nothing about it.
      const remoteExecution =
        row.executionEnvironmentId !== null && row.executionEnvironmentId !== input.environmentId;
      if (input.canReconcileBot !== undefined && !remoteExecution && !correcting) {
        const canReconcileBot = input.canReconcileBot;
        const allowed = yield* Effect.suspend(() => canReconcileBot(row.botId)).pipe(
          Effect.catchCause(() => Effect.succeed(false)),
        );
        if (!allowed) {
          // Spec M3's second mismatch condition: this environment does not coordinate the bot, so
          // what it can read says nothing about the run. Keep it pending; only a switch (M9) may
          // turn it unknown, and it must never be settled or delivered from here.
          yield* scheduleNextCheck(row, recheckBackoffMs(attemptCountOf(row)), {
            kind: "environment_mismatch",
            detail: `This machine does not coordinate bot ${row.botId}, so it cannot settle that run.`,
          });
          deferredCount += 1;
          continue;
        }
      }
      const projection = yield* readProjection(row);
      const observation = classifyRunObservation(projection, {
        runId: row.rootRunId ?? row.answeringRunId,
        answeringRunId: row.answeringRunId,
        userMessageId: row.userMessageId,
        continuations: row.continuations,
        threadId: row.threadId,
        nowIso: DateTime.formatIso(DateTime.makeUnsafe(clockNowMillis)),
        readError:
          projection === null
            ? `Thread ${row.threadId} on ${row.environmentId} could not be read.`
            : null,
      });

      if (
        observation.continuations.length > row.continuations.length &&
        row.resultState === "pending"
      ) {
        yield* runDb(
          "reconcileOutcomes.continuations",
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`
                UPDATE bot_run_outcomes
                SET continuations_json = ${serializeJson(observation.continuations)}
                WHERE outcome_id = ${row.outcomeId} AND result_state = 'pending'
              `,
          ),
        );
        row = { ...row, continuations: observation.continuations };
      }

      const settle = (
        resultState: Exclude<BotRunOutcomeResultState, "pending">,
        fields: Partial<SettleBotRunOutcomeInput>,
      ) => {
        const write = {
          outcomeId: row.outcomeId,
          resultState,
          // One CAS for both paths: the revision and the state the row is actually in.
          expectedRevision: row.resultRevision,
          fromStates: [correcting ? ("unknown" as const) : ("pending" as const)],
          nowMillis: clockNowMillis,
          ...(input.settler === undefined ? {} : { apply: input.settler(row)?.apply }),
          ...fields,
        };
        // A correction reuses `correctOutcome`; a first settlement reuses `settleOutcome`.
        return correcting ? correctOutcome(write) : settleOutcomeUnlocked(write);
      };

      let terminalRow: BotRunOutcomeRecord | null = null;
      let outcomeKind: "success" | "quiet" | "failed" | "interrupted" | null = null;

      switch (observation.kind) {
        case "unreadable":
        case "environment_mismatch": {
          // Never a failure: keep the row pending and retry after the backoff.
          yield* scheduleNextCheck(row, recheckBackoffMs(attemptCountOf(row)), {
            kind: observation.kind,
            detail: observation.reason,
          });
          pendingCount += 1;
          continue;
        }
        case "run_not_found": {
          if (correcting) {
            // A readable projection that simply lacks the run is not evidence of a result: the old
            // machine's thread may be trimmed. Keep the row unknown and look again later.
            yield* scheduleNextCheck(row, recheckBackoffMs(attemptCountOf(row)), {
              kind: "unknown_run_not_found",
            });
            pendingCount += 1;
            continue;
          }
          const runWaitStarted = Date.parse(row.runWaitStartedAt);
          // An unparseable registration instant must never settle a row as failed on its first
          // tick: without a start time, the honest reading is that the grace has not elapsed.
          const waited = Number.isFinite(runWaitStarted) ? clockNowMillis - runWaitStarted : 0;
          if (waited < modelStartGraceMs) {
            const remaining = modelStartGraceMs - Math.max(0, waited);
            yield* scheduleNextCheck(
              row,
              Math.min(remaining, recheckBackoffMs(attemptCountOf(row))),
              {
                kind: "run_not_found_waiting_for_start",
              },
            );
            pendingCount += 1;
            continue;
          }
          const result = yield* settle("failed", {
            errorCode: "run_not_found",
            errorMessage: `No native run started for command ${row.commandId} within ${modelStartGraceMs}ms.`,
            evidence: {
              source: "projection",
              detail: "The readable projection has no matching run.",
            },
          });
          if (result.status === "settled") {
            terminalRow = result.outcome;
            outcomeKind = "failed";
          }
          break;
        }
        case "run_failed": {
          const result = yield* settle("failed", {
            answeringRunId: observation.runId,
            errorCode: `run_${observation.runStatus}`,
            errorMessage: `The provider reported the run as ${observation.runStatus}.`,
            completedAt: observation.completedAt,
            evidence: {
              source: "projection",
              runId: observation.runId,
              runStatus: observation.runStatus,
            },
          });
          if (result.status === "settled") {
            terminalRow = result.outcome;
            outcomeKind = "failed";
          }
          break;
        }
        case "run_interrupted": {
          const observedAt = yield* noteTerminalObservation(row);
          const anchor = finalReplyAnchorMs(observation.completedAt, observedAt, clockNowMillis);
          const remaining = finalReplyGraceMs - (clockNowMillis - anchor);
          if (remaining > 0) {
            // A continuation may still pick the work up inside the same window (U2), so the
            // recheck waits for the deadline itself, never earlier.
            yield* scheduleNextCheck(row, Math.min(remaining, finalReplyGraceMs), {
              kind: "run_interrupted_waiting_for_continuation",
              runId: observation.runId,
            });
            pendingCount += 1;
            continue;
          }
          const result = yield* settle("interrupted", {
            answeringRunId: observation.runId,
            errorCode: `run_${observation.runStatus}`,
            errorMessage: `The run was interrupted and no continuation answered within ${finalReplyGraceMs}ms.`,
            completedAt: observation.completedAt,
            evidence: {
              source: "projection",
              runId: observation.runId,
              runStatus: observation.runStatus,
            },
          });
          if (result.status === "settled") {
            terminalRow = result.outcome;
            outcomeKind = "interrupted";
          }
          break;
        }
        case "run_completed_no_reply": {
          const observedAt = yield* noteTerminalObservation(row);
          const anchor = finalReplyAnchorMs(observation.completedAt, observedAt, clockNowMillis);
          const remaining = finalReplyGraceMs - (clockNowMillis - anchor);
          if (remaining > 0) {
            yield* scheduleNextCheck(row, Math.min(remaining, finalReplyGraceMs), {
              kind: "run_completed_waiting_for_reply",
              runId: observation.runId,
            });
            pendingCount += 1;
            continue;
          }
          const result = yield* settle("failed", {
            answeringRunId: observation.runId,
            errorCode: "missing_run_assistant_reply",
            errorMessage: `The run completed without a final reply within ${finalReplyGraceMs}ms.`,
            completedAt: observation.completedAt,
            evidence: { source: "projection", runId: observation.runId },
          });
          if (result.status === "settled") {
            terminalRow = result.outcome;
            outcomeKind = "failed";
          }
          break;
        }
        case "settled": {
          const resultState = observation.quiet ? "quiet" : "success";
          const result = yield* settle(resultState, {
            answeringRunId: observation.runId,
            finalText: observation.finalText,
            completedAt: observation.completedAt,
            evidence: {
              source: "projection",
              runId: observation.runId,
              runStatus: "completed",
            },
          });
          if (result.status === "settled") {
            terminalRow = result.outcome;
            outcomeKind = observation.quiet ? "quiet" : "success";
          }
          break;
        }
        case "pending": {
          // A still-active run on an `unknown` row gets the normal recheck backoff rather than the
          // one-second live cadence: nothing is waiting on this old result right now.
          // A healthy live active run resets `reconcileAttempts` so a single transient unreadable
          // projection later starts at base backoff instead of jumping to the 300s ceiling.
          yield* scheduleNextCheck(
            row,
            correcting ? recheckBackoffMs(attemptCountOf(row)) : BOT_OUTCOME_RECHECK_SHORT_MS,
            {
              kind: "run_active",
              runId: observation.runId,
            },
            correcting ? undefined : { resetAttempts: true },
          );
          pendingCount += 1;
          continue;
        }
      }

      if (terminalRow === null) {
        // The CAS missed: another settler wrote this revision, or a stop did.
        const current = yield* getOutcome(row.outcomeId);
        if (current !== null && current.resultState === "pending") {
          pendingCount += 1;
        } else {
          deferredCount += 1;
        }
        continue;
      }
      row = terminalRow;
      if (outcomeKind === "failed") failedCount += 1;
      else if (outcomeKind === "interrupted") interruptedCount += 1;
      else settledCount += 1;

      // An external consumer keeps its own delivery path; H-local consumers already delivered by
      // writing their business record inside the settlement transaction.
      const delivered = yield* deliverSettled(row);
      if (delivered === "delivered") deliveredCount += 1;
      else if (delivered === "retried") retriedCount += 1;
    }

    return {
      scanned: candidates.length,
      settled: settledCount,
      delivered: deliveredCount,
      failed: failedCount,
      interrupted: interruptedCount,
      pending: pendingCount,
      deferred: deferredCount,
      retried: retriedCount,
    } satisfies ReconcileBotRunOutcomesResult;
  });

  const reconcileOutcomes: BotRunOutcomeServiceShape["reconcileOutcomes"] = (input) =>
    reconcileLock.withPermits(1)(reconcileOutcomesUnlocked(input));

  const discardUnexecutedForwardIntent: BotRunOutcomeServiceShape["discardUnexecutedForwardIntent"] =
    (commandId, consumerKind) =>
      reconcileLock.withPermits(1)(
        runDb(
          "discardUnexecutedForwardIntent",
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<{ readonly outcome_id: string }>`
              DELETE FROM bot_run_outcomes
              WHERE command_id = ${commandId}
                AND consumer_kind = ${consumerKind}
                AND result_state = 'pending'
                AND thread_id = ''
                AND root_run_id IS NULL
                AND answering_run_id IS NULL
                AND json_extract(evidence_json, '$.forwardIntent') IS NOT NULL
                AND COALESCE(json_extract(evidence_json, '$.forwardIntent.resendAttempts'), 0) = 0
              RETURNING outcome_id
            `;
            return rows.length > 0;
          }),
        ),
      );

  return {
    registerPending,
    markForwardResendAttempt,
    discardUnexecutedForwardIntent,
    recordForwardResendResult,
    getOutcome,
    getByCommand,
    markEnvironmentOutcomesUnknown,
    correctOutcome,
    settleOutcome,
    archiveOutcome,
    reconcileOutcomes,
  };
});

/** The runtime DDL for a store that builds the outcome table before its migrator reaches V9. */
export const initBotRunOutcomeSchema: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient> =
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // The V9 migration owns the shape; running the same function here keeps one definition for
    // both paths (a fresh store's layer build and a pre-V9 store's migration).
    yield* BotSchema.ensureBotRunOutcomeSettlementSchema(sql);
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
