import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type * as BotDatabase from "../persistence/BotDatabase.ts";

import { CommandId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";

import type * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import {
  extractSettledRunOutcome,
  type BotNativeThreadProjection,
} from "./BotRunOutcomeService.ts";

/**
 * One bot turn on the machine that executes it (spec 2D′ M1 / M12).
 *
 * H's local path and the executor's peer path both call this, so the wait, the timeout-interrupt
 * rule and reply settlement exist once. The caller resolves the chat and sends the turn — each
 * already owns those — and the runner is handed the result, so it never guesses a chat.
 */
export type BotTurnSettlementKind =
  | "success"
  | "quiet"
  | "failed"
  | "interrupted"
  | "unknown"
  /** Still settling: the caller must keep the business execution pending. */
  | "pending";

export interface BotTurnSettlement {
  readonly kind: BotTurnSettlementKind;
  readonly runId: string | null;
  readonly finalText: string;
  readonly errorCode: string | null;
  /** The call interrupted its own timed-out run. */
  readonly timedOut: boolean;
}

export type BotTurnRunResult =
  | {
      readonly status: "sent";
      /** Null when the target accepted the turn but reported no run id. */
      readonly runId: string | null;
      readonly settlement: BotTurnSettlement;
      readonly timedOut: boolean;
    }
  | { readonly status: "rejected"; readonly code: string; readonly reason: string };

/**
 * Applies the per-turn session mode on the machine that runs the turn, before its thread is used
 * (#7). The mode is written to both the session binding and the chat metadata, so a proactive chat
 * keeps it and a moved bot re-applies it from the intent instead of a stale local row.
 */
const decodeJsonRecord = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJsonValue = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const applyBotTurnSessionMode = (
  database: BotDatabase.BotDatabase["Service"],
  input: {
    readonly botId: string;
    readonly environmentId: string;
    readonly threadId: string;
    readonly chatId: string | null | undefined;
    readonly mode: "look_around" | "reply_only" | null;
  },
): Effect.Effect<
  void,
  BotDatabase.BotDatabaseError | BotDatabase.BotDatabaseDisabledError | SqlError.SqlError
> =>
  database.transaction(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      // No mode means "clear": the column is NOT NULL, so an empty string is the absence marker.
      const mode = input.mode ?? "";
      yield* sql`
        UPDATE bot_session_bindings
        SET session_mode = ${mode}, updated_at = ${nowIso}
        WHERE bot_id = ${input.botId}
          AND environment_id = ${input.environmentId}
          AND thread_id = ${input.threadId}
          AND status = 'active'
      `;
      const chatId = input.chatId?.trim();
      if (chatId === undefined || chatId.length === 0) return;
      const rows = yield* sql<{ readonly metadata_json: string }>`
        SELECT metadata_json FROM chats WHERE chat_id = ${chatId} LIMIT 1
      `;
      const decoded = decodeJsonRecord(rows[0]?.metadata_json ?? "{}");
      const parsed = decoded._tag === "Some" ? decoded.value : undefined;
      const metadata: Record<string, unknown> =
        typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      const next: Record<string, unknown> = { ...metadata };
      if (input.mode === null) delete next.sessionMode;
      else next.sessionMode = input.mode;
      yield* sql`
        UPDATE chats
        SET metadata_json = ${encodeJsonValue(next)}, updated_at = ${nowIso}
        WHERE chat_id = ${chatId}
      `;
    }),
  );

export interface BotTurnSendResult {
  readonly runId: string | null;
}

/** A send that provably did not happen, with the reason the caller should report. */
export class BotTurnSendFailure extends Schema.TaggedError<BotTurnSendFailure>()(
  "BotTurnSendFailure",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface BotTurnRunnerInput {
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly projectId: string;
  readonly threadId: string;
  readonly commandId: string;
  /** Sends the turn. A refusal is a rejected turn, never a settlement. */
  readonly send: () => Effect.Effect<BotTurnSendResult, BotTurnSendFailure>;
  /** How long the caller lets the run work before it is interrupted. */
  readonly timeoutMs?: number | undefined;
  /** Bound on the post-interrupt wait; defaults to the run-settlement grace window. */
  readonly settleWindowMs?: number | undefined;
  /** How long to keep watching a finished run that has not flushed its reply yet. */
  readonly replyWindowMs?: number | undefined;
  readonly pollInterval?: number | undefined;
}

/**
 * The most a single bot turn may work before it is interrupted. Ten minutes is the tidy-up floor
 * (spec §18.8, Orca's own limit); the extra headroom keeps a caller from hitting the ceiling on a
 * legitimate long run, while still bounding a peer request. Documented here because H's own wait
 * and the executor's run limit must agree.
 */
export const BOT_TURN_MAX_TIMEOUT_MS = 15 * 60_000;
/** The default wait when the caller names no run limit. */
export const BOT_TURN_DEFAULT_TIMEOUT_MS = 30_000;
/** The post-interrupt wait for the run to report what it actually produced (spec M12). */
export const BOT_TURN_SETTLE_WINDOW_MS = 120_000;
/** The wait for a finished run to flush its final reply (F3). */
export const BOT_TURN_REPLY_WINDOW_MS = 30_000;

/** One clamp for every caller: the run's own limit, never the transport's convenience. */
export const clampBotTurnTimeoutMs = (timeoutMs: number | undefined): number =>
  Math.min(
    Math.max(1_000, Math.trunc(timeoutMs ?? BOT_TURN_DEFAULT_TIMEOUT_MS)),
    BOT_TURN_MAX_TIMEOUT_MS,
  );

/**
 * The full wait a caller must allow for one forwarded turn: the run limit, then the executor's
 * own interrupt settlement and reply flush. A transport that stops earlier would drop a result the
 * executor is still producing.
 */
export const botTurnTransportTimeoutMs = (timeoutMs: number | undefined): number =>
  clampBotTurnTimeoutMs(timeoutMs) + BOT_TURN_SETTLE_WINDOW_MS + BOT_TURN_REPLY_WINDOW_MS + 5_000;

const describeFailure = (cause: unknown): string =>
  typeof cause === "object" &&
  cause !== null &&
  typeof (cause as { readonly message?: unknown }).message === "string"
    ? (cause as { readonly message: string }).message
    : String(cause);

/**
 * Reads a run's settled answer. A streaming fragment is never a final reply (F3): the extraction
 * reports such a run `pending` until it flushes a non-streaming assistant message.
 */
export const settleFromProjection = (
  projection: BotNativeThreadProjection | null,
  runId: string | null,
  timedOut: boolean,
): BotTurnSettlement => {
  if (runId === null || projection === null) {
    // No run identity, or a projection that could not be read: the result is not known here.
    return { kind: "unknown", runId, finalText: "", errorCode: null, timedOut };
  }
  const extraction = extractSettledRunOutcome(projection, { runId });
  switch (extraction.kind) {
    case "pending":
      return { kind: "pending", runId, finalText: "", errorCode: null, timedOut };
    case "missing_run":
      return {
        kind: timedOut ? "interrupted" : "unknown",
        runId,
        finalText: "",
        errorCode: timedOut ? "turn_interrupted" : "run_not_found",
        timedOut,
      };
    case "run_failed":
      return {
        kind: "failed",
        runId: extraction.runId,
        finalText: "",
        errorCode: `run_${extraction.runStatus}`,
        timedOut,
      };
    case "run_interrupted":
      return {
        kind: "interrupted",
        runId: extraction.runId,
        finalText: "",
        errorCode: `run_${extraction.runStatus}`,
        timedOut,
      };
    case "missing_reply":
      return { kind: "pending", runId: extraction.runId, finalText: "", errorCode: null, timedOut };
    case "settled":
      return {
        kind: extraction.quiet ? "quiet" : "success",
        runId: extraction.runId,
        finalText: extraction.finalText,
        errorCode: null,
        timedOut,
      };
  }
};

const readProjection = (
  threadManagement: ThreadManagementService.ThreadManagementService["Service"],
  threadId: ThreadId,
): Effect.Effect<BotNativeThreadProjection | null> =>
  threadManagement.getThreadProjection(threadId).pipe(
    Effect.map((projection) => ({
      runs: projection.runs ?? [],
      messages: projection.messages ?? [],
    })),
    Effect.catchCause(() => Effect.succeed(null)),
  );

/**
 * Polls until the run reports a terminal answer or the window ends. A still-active run is
 * `pending`; a run that never confirms its end after the caller's timeout is `interrupted`,
 * never a fabricated failure (M12).
 */
const awaitSettlement = Effect.fn("BotTurnRunner.awaitSettlement")(function* (input: {
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly threadId: ThreadId;
  readonly runId: string;
  readonly windowMs: number;
  readonly timedOut: boolean;
  readonly interruptedOnExpiry: boolean;
  readonly pollInterval: number;
}): Effect.fn.Return<BotTurnSettlement> {
  const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
  const deadline = startedAt + Math.max(0, input.windowMs);
  for (;;) {
    const projection = yield* readProjection(input.threadManagement, input.threadId);
    const last = settleFromProjection(projection, input.runId, input.timedOut);
    if (last.kind !== "pending") return last;
    if (DateTime.toEpochMillis(yield* DateTime.now) >= deadline) {
      return input.interruptedOnExpiry
        ? { ...last, kind: "interrupted", errorCode: "turn_interrupted" }
        : last;
    }
    yield* Effect.sleep(`${input.pollInterval} millis`);
  }
});

/**
 * Sends one turn, waits for its run, and settles it. A timed-out send is interrupted first so a
 * late reply never lands, then awaited inside a bounded window (spec M12 / #10). A transport or
 * provider failure that proves nothing leaves the result `unknown`/`pending`, never `failed`.
 */
export const runBotTurn = Effect.fn("BotTurnRunner.run")(function* (
  input: BotTurnRunnerInput,
): Effect.fn.Return<BotTurnRunResult> {
  const threadId = ThreadId.make(input.threadId);
  const pollInterval = input.pollInterval ?? 250;
  const sent = yield* input
    .send()
    .pipe(
      Effect.catchCause((cause) => Effect.succeed({ failure: describeFailure(cause) } as const)),
    );
  if ("failure" in sent) {
    const lower = sent.failure.toLowerCase();
    return {
      status: "rejected" as const,
      code:
        lower.includes("taken over") ||
        lower.includes("stale") ||
        lower.includes("quarantin") ||
        lower.includes("bot_managed")
          ? "target_rejected"
          : lower.includes("not found")
            ? "thread_not_found"
            : "turn_send_failed",
      reason: sent.failure,
    };
  }

  if (sent.runId === null) {
    // Accepted without a run id: the caller reconciles it from its receipt or its projection.
    return {
      status: "sent" as const,
      runId: null,
      settlement: {
        kind: "unknown",
        runId: null,
        finalText: "",
        errorCode: null,
        timedOut: false,
      },
      timedOut: false,
    };
  }
  const runId = sent.runId;

  const waited = yield* input.threadManagement
    .waitForThread({
      projectId: ProjectId.make(input.projectId),
      threadId,
      runId: RunId.make(runId),
      timeoutMs: clampBotTurnTimeoutMs(input.timeoutMs),
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.succeed({ timedOut: true, failure: describeFailure(cause) } as const),
      ),
    );

  if ("failure" in waited) {
    // The wait itself broke (an unreadable thread, a provider error). That is not proof about
    // the run: settle from the projection when it is readable, otherwise say unknown.
    const projection = yield* readProjection(input.threadManagement, threadId);
    return {
      status: "sent" as const,
      runId,
      settlement: settleFromProjection(projection, runId, false),
      timedOut: false,
    };
  }

  if (!waited.timedOut) {
    const projection = yield* readProjection(input.threadManagement, threadId);
    const immediate = settleFromProjection(projection, runId, false);
    if (immediate.kind !== "pending") {
      return { status: "sent" as const, runId, settlement: immediate, timedOut: false };
    }
    // The run ended without a flushed reply yet: keep watching inside the reply window.
    const settled = yield* awaitSettlement({
      threadManagement: input.threadManagement,
      threadId,
      runId,
      windowMs: input.replyWindowMs ?? BOT_TURN_REPLY_WINDOW_MS,
      timedOut: false,
      interruptedOnExpiry: false,
      pollInterval,
    });
    return { status: "sent" as const, runId, settlement: settled, timedOut: false };
  }

  // Timed out: interrupt the run here first, then settle what actually happened.
  yield* input.threadManagement
    .interruptThread({
      projectId: ProjectId.make(input.projectId),
      commandId: CommandId.make(`bot-interrupt:${input.commandId}`),
      threadId,
      runId: RunId.make(runId),
      reason: `Bot turn ${input.commandId} timed out and was interrupted.`,
    })
    .pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logWarning("Bot turn could not interrupt its timed-out run", {
          commandId: input.commandId,
          cause,
        }),
      ),
    );
  const settled = yield* awaitSettlement({
    threadManagement: input.threadManagement,
    threadId,
    runId,
    windowMs: input.settleWindowMs ?? BOT_TURN_SETTLE_WINDOW_MS,
    timedOut: true,
    interruptedOnExpiry: true,
    pollInterval,
  });
  return { status: "sent" as const, runId, settlement: settled, timedOut: true };
});
