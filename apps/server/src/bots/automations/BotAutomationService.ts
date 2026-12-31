// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local run and suggestion ids; ids are not replay seeds or credentials.
// oxlint-disable effecttsgo/global-date -- Pure UTC wall-clock slot helpers read Date fields outside an Effect runtime.
import * as NodeCrypto from "node:crypto";

import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { isQuietBotResult } from "@t3tools/shared/botQuietResult";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import {
  botAutomationCardRows,
  botAutomationCardView,
  botNextRun,
  botRunningRow,
  rankAutomationCardRows,
  type AutomationCardActivity,
  type AutomationCardBot,
  type AutomationCardRunStatus,
  type BotAutomationCardRow,
  type BotAutomationRow,
} from "../automations/automationCard.ts";
import {
  routeAutomationTarget,
  type AutomationTargetKind,
  type BotChatTarget,
} from "../domain/mailRouting.ts";
import * as BotMaintenanceGate from "../core/BotMaintenanceGate.ts";
import * as BotMemoryGuard from "../memory/memoryGuard.ts";
import * as BotMemoryLines from "../memory/botMemoryLines.ts";
import * as BotMemoryState from "../memory/memoryState.ts";
import * as BotRepository from "../store/BotRepository.ts";
import { assertLocalHomeWriter } from "../store/BotHomeWriterGuard.ts";
import { resolveItemRecipientWithSql } from "../items/BotItemReassignment.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
import * as BotPrWatchBridge from "../github/BotPrWatchBridge.ts";
import * as BotTurnRouter from "../runtime/BotTurnRouter.ts";
import * as BotLookAroundPrompt from "./botLookAroundPrompt.ts";
import * as BotMemoryTidyUpOps from "./botMemoryTidyUpOps.ts";
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter,
} from "./scheduleOccurrences.ts";
import { getAutomationScheduleInputError, isKnownTimeZone } from "./scheduleParsing.ts";

export const BOT_AUTOMATION_RUN_STATUSES = [
  "pending",
  "dispatching",
  "dispatched",
  "completed",
  "skipped_precheck",
  "skipped_missed",
  "skipped_unavailable",
  "skipped_needs_interactive_auth",
  "skipped_expired",
  "skipped_closed",
  "skipped_declined",
  "skipped_duplicate",
  "skipped_quota",
  "skipped_sleep",
  "coalesced",
  "dispatch_failed",
  "failed",
  "cancelled",
  "frozen_unknown",
] as const;
export type BotAutomationRunStatus = (typeof BOT_AUTOMATION_RUN_STATUSES)[number];

export const BOT_AUTOMATION_RUN_TRIGGERS = [
  "scheduled",
  "manual",
  "event",
  "wait",
  "look-around",
  "tidy-up",
] as const;
export type BotAutomationRunTrigger = (typeof BOT_AUTOMATION_RUN_TRIGGERS)[number];

export const LOOK_FAILURES_TO_TURN_OFF = 10;
export const DEFAULT_CATCH_UP_WINDOW_MS = 60 * 60 * 1000;
export const DEFAULT_HANG_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_DISPATCH_TIMEOUT_MS = 30 * 1000;
export const USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS = 60 * 60 * 1000;
const LOOK_AROUND_DEFAULT_INTERVAL_MS = 4 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PROACTIVE_LOOK_AROUND_TICK_CAP = 8;
// One tidy-up per background tick: a model turn can take a while, and due bots stay due for the next tick.
const PROACTIVE_TIDY_UP_TICK_CAP = 1;
const PROACTIVE_LOOK_AROUND_SUGGESTION_CAP = 5;
const EVENT_ONLY_DTSTART = DateTime.toEpochMillis(DateTime.makeUnsafe("9999-01-01T00:00:00.000Z"));

export const SUGGESTION_STATUSES = ["open", "accepted", "dismissed"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export class BotAutomationOwnershipError extends Schema.TaggedError<BotAutomationOwnershipError>()(
  "BotAutomationOwnershipError",
  {
    botId: Schema.String,
    automationId: Schema.optional(Schema.String),
    expectedEpoch: Schema.Int,
    activeEpoch: Schema.Int,
  },
) {
  override get message(): string {
    return `Bot ${this.botId} is at epoch ${this.activeEpoch}, not expected epoch ${this.expectedEpoch}; this host may not schedule its automations.`;
  }
}

export class BotAutomationConnectorMissingError extends Schema.TaggedError<BotAutomationConnectorMissingError>()(
  "BotAutomationConnectorMissingError",
  {
    botId: Schema.String,
    platform: Schema.String,
  },
) {
  override get message(): string {
    return `The ${this.platform} connector is not connected for bot ${this.botId}, so this watch cannot be promised until it is connected.`;
  }
}

export class BotAutomationDispatchError extends Schema.TaggedError<BotAutomationDispatchError>()(
  "BotAutomationDispatchError",
  {
    reason: Schema.optional(Schema.String),
    code: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.reason ?? "The automation could not be dispatched.";
  }
}

const isBotAutomationDispatchError = Schema.is(BotAutomationDispatchError);

const botAutomationDispatchFailure = (
  failure: unknown,
): { readonly code?: string; readonly message?: string } => {
  if (isBotAutomationDispatchError(failure)) {
    const reason = failure.reason;
    const message =
      reason !== undefined && reason.length > 0
        ? reason
        : failure.message.length > 0
          ? failure.message
          : undefined;
    return {
      ...(failure.code !== undefined && failure.code.length > 0 ? { code: failure.code } : {}),
      ...(message === undefined ? {} : { message }),
    };
  }
  if (typeof failure === "object" && failure !== null) {
    const record = failure as { readonly message?: unknown };
    if (typeof record.message === "string" && record.message.length > 0) {
      return { message: record.message };
    }
  }
  return {};
};

export type BotAutomationServiceError =
  | BotAutomationOwnershipError
  | BotAutomationConnectorMissingError
  | BotAutomationDispatchError
  | BotRepository.BotRepositoryError
  | SqlError.SqlError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError;

export const initBotAutomationSchema = Effect.fn("BotAutomationService.initBotAutomationSchema")(
  function* (sql: SqlClient.SqlClient) {
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_automation_runs (
        run_id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        trigger TEXT NOT NULL,
        dedupe_key TEXT NOT NULL,
        status TEXT NOT NULL,
        scheduled_for TEXT,
        execution_chat_id TEXT,
        delivery_chat_id TEXT,
        target_destination TEXT,
        wake_bot INTEGER NOT NULL DEFAULT 1,
        model_woken INTEGER NOT NULL DEFAULT 0,
        delivery_status TEXT NOT NULL DEFAULT 'not_applicable',
        item_id TEXT,
        context_json TEXT NOT NULL DEFAULT '{}',
        event_source TEXT,
        event_id TEXT,
        pr_key TEXT,
        head_sha TEXT,
        event_kind TEXT,
        error_code TEXT,
        error_message TEXT,
        result_note TEXT,
        epoch INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        dispatched_at TEXT,
        finished_at TEXT,
        native_environment_id TEXT,
        native_thread_id TEXT,
        native_run_id TEXT,
        native_command_id TEXT,
        native_user_message_id TEXT,
        execution_status TEXT,
        UNIQUE (automation_id, dedupe_key)
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_automation_runs_bot_status_idx
      ON bot_automation_runs (bot_id, status, created_at)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_automation_runs_automation_idx
      ON bot_automation_runs (automation_id, created_at)
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_automation_suggestions (
        suggestion_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        run_id TEXT,
        title TEXT NOT NULL,
        why TEXT NOT NULL,
        ask TEXT NOT NULL,
        link TEXT,
        source TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        resolved_at TEXT
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS bot_automation_suggestions_bot_status_idx
      ON bot_automation_suggestions (bot_id, status, created_at)
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_pr_watch_events (
        bot_id TEXT NOT NULL,
        pr_key TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        event_kind TEXT NOT NULL,
        automation_id TEXT NOT NULL,
        source TEXT NOT NULL,
        source_event_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (bot_id, pr_key, head_sha, event_kind)
      )
    `;
    const prWatchEventColumns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info('bot_pr_watch_events')
    `;
    if (!prWatchEventColumns.some((column) => column.name === "bot_id")) {
      yield* sql`DROP TABLE IF EXISTS bot_pr_watch_events_v4`;
      yield* sql`
        CREATE TABLE bot_pr_watch_events_v4 (
          bot_id TEXT NOT NULL,
          pr_key TEXT NOT NULL,
          head_sha TEXT NOT NULL,
          event_kind TEXT NOT NULL,
          automation_id TEXT NOT NULL,
          source TEXT NOT NULL,
          source_event_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (bot_id, pr_key, head_sha, event_kind)
        )
      `;
      yield* sql`
        INSERT INTO bot_pr_watch_events_v4 (
          bot_id,
          pr_key,
          head_sha,
          event_kind,
          automation_id,
          source,
          source_event_id,
          created_at
        )
        SELECT
          COALESCE(
            (SELECT a.bot_id FROM automations a WHERE a.automation_id = old.automation_id),
            'unknown'
          ),
          old.pr_key,
          old.head_sha,
          old.event_kind,
          old.automation_id,
          old.source,
          old.source_event_id,
          old.created_at
        FROM bot_pr_watch_events AS old
      `;
      yield* sql`DROP TABLE bot_pr_watch_events`;
      yield* sql`ALTER TABLE bot_pr_watch_events_v4 RENAME TO bot_pr_watch_events`;
    }
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_look_around_state (
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('look-around', 'tidy-up')),
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        suppressed INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0,
        disabled_reason TEXT,
        last_outcome TEXT,
        last_error TEXT,
        last_run_id TEXT,
        last_looked_at TEXT,
        next_due_at TEXT,
        usage_limited_until TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (bot_id, kind)
      )
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_automation_bot_pauses (
        bot_id TEXT PRIMARY KEY,
        resumed_at TEXT NOT NULL,
        paused_at TEXT,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_proactive_settings (
        bot_id TEXT PRIMARY KEY REFERENCES bots(bot_id) ON DELETE CASCADE,
        look_around_json TEXT,
        tidy_up_json TEXT,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS bot_automation_bot_pause_watermarks (
        bot_id TEXT PRIMARY KEY,
        paused_watermark_ms INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
    const botColumns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info('bots')
    `;
    if (botColumns.some((column) => column.name === "status")) {
      yield* sql.unsafe(`
        CREATE TRIGGER IF NOT EXISTS bot_automation_bot_resume_trigger
        AFTER UPDATE OF status ON bots
        WHEN OLD.status <> 'active' AND NEW.status = 'active'
        BEGIN
          INSERT OR REPLACE INTO bot_automation_bot_pauses (bot_id, resumed_at, paused_at, updated_at)
          VALUES (NEW.bot_id, NEW.updated_at, OLD.paused_at, NEW.updated_at);
        END
      `);
    }
  },
);

export interface BotAutomationOnceConfig {
  readonly by?: number | undefined;
  readonly waitId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly systemWait?: boolean | undefined;
}

export interface BotAutomationPrWatchConfig {
  readonly prKey?: string | undefined;
  readonly eventKind?: string | undefined;
}

export interface BotAutomationConfig {
  readonly prompt?: string | undefined;
  readonly executionChatId?: string | null | undefined;
  readonly deliveryChatId?: string | null | undefined;
  readonly targetKind?: AutomationTargetKind | undefined;
  readonly allowHomeFallback?: boolean | undefined;
  readonly wakeBot?: boolean | undefined;
  readonly resultsTo?: "chat" | "none" | undefined;
  readonly once?: BotAutomationOnceConfig | undefined;
  readonly dtstart?: number | undefined;
  readonly catchUpWindowMs?: number | undefined;
  readonly hangTimeoutMs?: number | undefined;
  readonly dispatchTimeoutMs?: number | undefined;
  readonly pausedAt?: number | undefined;
  readonly resumedAt?: number | undefined;
  readonly executableAfterMs?: number | undefined;
  readonly resumeFloorMs?: number | undefined;
  readonly itemId?: string | undefined;
  readonly waitId?: string | undefined;
  readonly prWatch?: BotAutomationPrWatchConfig | undefined;
  readonly eventKind?: string | undefined;
  readonly discussionKey?: string | undefined;
  readonly [key: string]: unknown;
}

export interface BotAutomationRunRecord {
  readonly runId: string;
  readonly automationId: string;
  readonly botId: string;
  readonly trigger: BotAutomationRunTrigger;
  readonly dedupeKey: string;
  readonly status: BotAutomationRunStatus;
  readonly scheduledFor: string | null;
  readonly executionChatId: string | null;
  readonly deliveryChatId: string | null;
  readonly targetDestination: "chat" | "home" | null;
  readonly wakeBot: boolean;
  readonly modelWoken: boolean;
  readonly deliveryStatus: "not_applicable" | "pending" | "delivered" | "noted" | "failed";
  readonly itemId: string | null;
  readonly context: Readonly<Record<string, unknown>>;
  readonly eventSource: string | null;
  readonly eventId: string | null;
  readonly prKey: string | null;
  readonly headSha: string | null;
  readonly eventKind: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly resultNote: string | null;
  readonly epoch: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly dispatchedAt: string | null;
  readonly finishedAt: string | null;
  readonly nativeEnvironmentId: string | null;
  readonly nativeThreadId: string | null;
  readonly nativeRunId: string | null;
  readonly nativeCommandId: string | null;
  readonly nativeUserMessageId: string | null;
  readonly executionStatus: BotAutomationExecutionStatus | null;
}

export interface BotAutomationSuggestionRecord {
  readonly suggestionId: string;
  readonly botId: string;
  readonly runId: string | null;
  readonly title: string;
  readonly why: string;
  readonly ask: string;
  readonly link: string | null;
  readonly source: string | null;
  readonly status: SuggestionStatus;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

export interface BotLookAroundStateRecord {
  readonly botId: string;
  readonly kind: "look-around" | "tidy-up";
  readonly consecutiveFailures: number;
  readonly suppressed: boolean;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
  readonly lastOutcome: string | null;
  readonly lastError: string | null;
  readonly lastRunId: string | null;
  readonly lastLookedAt: string | null;
  readonly nextDueAt: string | null;
  readonly usageLimitedUntil: string | null;
  readonly updatedAt: string;
}

export interface SaveAutomationInput {
  readonly automationId?: string | undefined;
  readonly botId: string;
  readonly chatId?: string | null | undefined;
  readonly kind?: string | undefined;
  /** Explicit trigger shape; inferred from `event:<source>` / `once:<iso>` when omitted. */
  readonly triggerKind?: "schedule" | "event" | "once" | undefined;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly schedule?: string | null | undefined;
  readonly timeZone: string;
  readonly enabled?: boolean | undefined;
  readonly status?: BotRepository.AutomationStatus | undefined;
  readonly eventSource?: string | null | undefined;
  readonly eventName?: string | null | undefined;
  /** ISO instant a one-shot automation runs at. */
  readonly onceAt?: string | null | undefined;
  readonly config?: BotAutomationConfig | undefined;
  readonly expectedEpoch?: number | undefined;
}

export interface BotAutomationPrecondition {
  readonly expectedEpoch?: number | undefined;
}

export interface TickOptions extends BotAutomationPrecondition {
  readonly dispatch?: boolean | undefined;
}

export interface RunNowOptions extends BotAutomationPrecondition {
  readonly nowMillis?: number | undefined;
  readonly dedupeKey?: string | undefined;
  readonly trigger?: BotAutomationRunTrigger | undefined;
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

export interface ListRunsFilter {
  readonly botId?: string | undefined;
  readonly automationId?: string | undefined;
  readonly limit?: number | undefined;
  /** Excludes the built-in proactive and PR-watch channels before applying the SQL limit. */
  readonly excludeInternal?: boolean | undefined;
}

export interface ExternalEventInput {
  readonly source: string;
  readonly eventId: string;
  readonly eventKind?: string | undefined;
  readonly prKey?: string | undefined;
  readonly headSha?: string | undefined;
  readonly payload?: Readonly<Record<string, unknown>> | undefined;
  /** Optional per-event execution chat routing; the stored automation config is not changed. */
  readonly executionChatId?: string | null | undefined;
  readonly targetKind?: AutomationTargetKind | undefined;
  readonly allowHomeFallback?: boolean | undefined;
}

export interface RecordExternalEventResult {
  readonly accepted: boolean;
  readonly deduplicated: boolean;
  readonly coalesced: boolean;
  readonly reason: string | null;
  readonly run: BotAutomationRunRecord | null;
  readonly eventRun: BotAutomationRunRecord | null;
}

export interface LookAroundSuggestionInput {
  readonly suggestionId?: string | undefined;
  readonly title: string;
  readonly why: string;
  readonly ask: string;
  readonly link?: string | undefined;
  readonly source?: string | undefined;
}

export interface LookAroundOutcomeInput {
  readonly outcome: "success" | "failure" | "quota_exhausted" | "sleep";
  readonly error?: string | undefined;
  readonly resetsAt?: number | undefined;
  readonly usageLimitedUntil?: number | undefined;
  readonly nextDueAt?: number | undefined;
  readonly nowMillis?: number | undefined;
  readonly suggestions?: ReadonlyArray<LookAroundSuggestionInput> | undefined;
  readonly context?: Readonly<Record<string, unknown>> | undefined;
  /** False when a local read-only review produced the suggestions without a model run. */
  readonly modelWoken?: boolean | undefined;
  /** Marks the quiet NO_REPLY outcome of a look-around turn. */
  readonly quiet?: boolean | undefined;
  /** Existing look-around run row to settle instead of inserting a second run. */
  readonly runId?: string | undefined;
}

export interface RecordSuggestionInput {
  readonly title: string;
  readonly why: string;
  readonly ask: string;
  readonly link?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly nowMillis?: number | undefined;
}

export type RecordSuggestionResult =
  | { readonly ok: true; readonly suggestion: BotAutomationSuggestionRecord }
  | { readonly ok: false; readonly refusal: string };

export interface RunLookAroundOptions {
  readonly nowMillis?: number | undefined;
  /** Overrides the bot's saved focus for this single look. */
  readonly focus?: string | undefined;
  readonly expectedEpoch?: number | undefined;
}

export type LookAroundRunOutcome =
  | "completed"
  | "quiet"
  | "failed"
  | "disabled"
  | "quota"
  | "runner_unavailable";

export interface RunLookAroundResult {
  readonly outcome: LookAroundRunOutcome;
  readonly botId: string;
  readonly run: BotAutomationRunRecord | null;
  /** The exact prompt the model turn received (or would have, without a runner). */
  readonly prompt: string;
  readonly failures: number;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly suggestions: ReadonlyArray<BotAutomationSuggestionRecord>;
}

export interface BotLookAroundSetting {
  readonly on: boolean;
  readonly every?: "every-4h" | "every-2h" | "twice-daily" | "mornings" | undefined;
  readonly weekdaysOnly?: boolean | undefined;
  readonly focus?: string | undefined;
  readonly since?: number | undefined;
  readonly schedule?: string | undefined;
}

export interface BotTidyUpSetting {
  readonly on: boolean;
  readonly every?: "night" | "week" | undefined;
  readonly at?: string | undefined;
  readonly since?: number | undefined;
  readonly schedule?: string | undefined;
}

export interface SaveProactiveSettingsInput {
  readonly lookAround?: BotLookAroundSetting | null | undefined;
  readonly tidyUp?: BotTidyUpSetting | null | undefined;
}

export interface BotProactiveSettingsRecord {
  readonly botId: string;
  readonly lookAround: BotLookAroundSetting | null;
  readonly tidyUp: BotTidyUpSetting | null;
  /** Memory revision the newest changed tidy-up wrote, cleared by an undo or an unchanged run. */
  readonly lastTidyRevisionId?: number | null | undefined;
  /** Null until the owner saves settings: the record then carries the documented defaults. */
  readonly updatedAt: string | null;
}

export interface PrWatchAutomationEventInput {
  readonly botId: string;
  readonly prKey: string;
  readonly headSha: string;
  readonly eventKind: string;
  readonly watchSource?: string | undefined;
  readonly watchId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly payload?: Readonly<Record<string, unknown>> | undefined;
}

export interface PrWatchAutomationDeliveryResult {
  readonly attempted: number;
  readonly accepted: boolean;
  readonly deduplicated: boolean;
  readonly coalesced: boolean;
  readonly woken: boolean;
  readonly runId: string | null;
  readonly automationId: string | null;
  readonly reason: string | null;
}

export interface LookAroundOutcomeResult {
  readonly run: BotAutomationRunRecord;
  readonly state: BotLookAroundStateRecord;
  readonly classification: "success" | "failure" | "quota" | "sleep";
  readonly notified: boolean;
  readonly failures: number;
  readonly suppressed: boolean;
  readonly disabled: boolean;
  readonly suggestions: ReadonlyArray<BotAutomationSuggestionRecord>;
}

export interface TidyUpInput {
  readonly path?: string | undefined;
  /** Legacy direct write: the whole new file content, written without model ops. */
  readonly content?: string | undefined;
  readonly baseVersion?: number | undefined;
  readonly clientRequestId?: string | undefined;
  readonly expectedEpoch?: number | undefined;
  /** Raw ops reply JSON from the tool-free Tidy-up turn, or a replay in a test. */
  readonly opsReplyJson?: string | undefined;
  /** Checked ops to apply directly, for a replay without a model turn. */
  readonly ops?: ReadonlyArray<unknown> | undefined;
  readonly nowMillis?: number | undefined;
}

export interface TidyUpResult {
  readonly run: BotAutomationRunRecord;
  readonly path: string;
  readonly revision: number;
  readonly content: string;
  readonly previousContent: string | null;
  readonly diff: string;
  readonly replayed: boolean;
  /** True when the ops left MEMORY.md and every topic file as they were. */
  readonly unchanged?: boolean | undefined;
  readonly appliedCount?: number | undefined;
  readonly skippedReasons?: ReadonlyArray<string> | undefined;
  readonly demotedPaths?: ReadonlyArray<string> | undefined;
  /** Every non-MEMORY.md file the tidy-up wrote, with the revisions needed to revert them. */
  readonly touchedFiles?: TidyUpTouchedFile[] | undefined;
}

/** A demoted topic file or `memory/archive.md` a tidy-up wrote, with the revisions undo needs. */
export interface TidyUpTouchedFile {
  readonly path: string;
  /** Memory revision the tidy-up wrote for this file. */
  readonly revision: number;
  /** Revision the file had before the tidy-up, 0 when the tidy-up created it. */
  readonly previousRevision: number;
}

export interface TidyUpUndoOptions {
  readonly clientRequestId?: string | undefined;
  readonly expectedEpoch?: number | undefined;
}

export interface TidyUpUndoResult {
  readonly undo: BotRepository.UndoMemoryRevisionResult;
  readonly run: BotAutomationRunRecord;
  readonly diff: string;
}

export interface LinkConnectorInput {
  readonly botId: string;
  readonly platform: string;
  readonly externalAccountId: string;
  readonly displayName?: string | null | undefined;
}

export type WaitEndReason = "expired" | "closed" | "declined" | "cancelled";

export type HomepageCardBot = AutomationCardBot & { readonly botId: string };

export interface BotHomepageCardView {
  readonly shown: ReadonlyArray<BotAutomationCardRow>;
  readonly rows: ReadonlyArray<BotAutomationCardRow>;
  readonly listed: number;
  readonly listedPaused: number;
  readonly nextRun: BotAutomationCardRow | null;
  readonly runningRow: BotAutomationCardRow | null;
}

export type LookAroundToolDecision = BotLookAroundPrompt.LookAroundToolDecision;

/** The native T3 run a dispatcher started; stored on the run so its terminal state is observable. */
export interface BotAutomationDispatchReceipt {
  readonly environmentId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly commandId?: string | null | undefined;
  readonly userMessageId?: string | null | undefined;
  readonly chatId?: string | null | undefined;
  /** The run's final reply, when the dispatcher could read it; NO_REPLY marks a quiet look. */
  readonly finalReply?: string | null | undefined;
}

export type BotAutomationExecutionStatus = "completed" | "failed" | "cancelled" | "quiet";

/** A thread another project has open right now, fed into a look's prompt. */
export interface BotObservedOpenThread {
  readonly threadId: string;
  readonly title: string;
  readonly summary: string;
  readonly updatedAt: string;
}

export interface BotLookAroundDispatchInput {
  readonly botId: string;
  readonly prompt: string;
  readonly runId: string;
  readonly focus: string | null;
  readonly nextDueAt?: number | undefined;
}

export interface BotTidyUpModelTurnInput {
  readonly botId: string;
  readonly prompt: string;
  /** The model run's own limit; the executor interrupts first, then settles (spec §18.8). */
  readonly timeoutMs?: number | undefined;
  /** The MEMORY.md revision the prompt was built from; recovery checks it before applying. */
  readonly baseVersion?: number | undefined;
  /** The tidy-up's idempotency key, carried so a recovered apply never writes twice. */
  readonly clientRequestId?: string | undefined;
}

/**
 * The chats a tidy-up reads (spec M10 / F6): the owner's lines and the bot's replies to them, from
 * the owner's own chats only, newest first. Internal proactive chats and group rooms are excluded
 * by the reader, so a look-around or another room's conversation never becomes personal memory.
 */
export interface BotTidyUpChatsReadResult {
  readonly chats: ReadonlyArray<BotMemoryTidyUpOps.TidyUpChat>;
  /**
   * Last segment rowid actually included in this read. The tidy-up cursor advances here so
   * omitted segments stay unread next run and same-timestamp/late rows are never skipped.
   */
  readonly coveredThrough?: BotMemoryTidyUpOps.TidyUpCursor | undefined;
}

export type BotTidyUpChatsRead =
  | ReadonlyArray<BotMemoryTidyUpOps.TidyUpChat>
  | BotTidyUpChatsReadResult;

export interface BotTidyUpChatsInput {
  readonly botId: string;
  /**
   * Only chats whose history moved after this instant. Kept as a legacy bound; the keyset
   * `after` cursor is authoritative when present.
   */
  readonly fromMillis: number;
  /** Upper bound captured before the chats are read, so a run never misses what arrives during it. */
  readonly throughMillis: number;
  readonly nowMillis: number;
  /** Monotonic rowid after which unprocessed segments are read, including same-timestamp rows. */
  readonly after?:
    | {
        readonly throughRowid: number;
        readonly throughMillis?: number | undefined;
      }
    | undefined;
}

export interface BotHomeAuthorityConfirmationRequest {
  readonly botId: string;
  readonly homeMachineId: string;
  readonly expectedEpoch: number;
  readonly switchId: string;
}

export type BotHomeAuthorityConfirmation =
  | { readonly confirmed: true; readonly leaseExpiresAt: number }
  | {
      readonly confirmed: false;
      readonly reason: string;
      readonly code?: string | undefined;
    };

export interface BotAutomationServiceOptions {
  readonly botTimeoutMs?: number | undefined;
  readonly catchUpWindowMs?: number | undefined;
  readonly hangTimeoutMs?: number | undefined;
  readonly dispatchTimeoutMs?: number | undefined;
  readonly localMachineId?: string | undefined;
  /**
   * Live Home-authority confirmation used before a non-Home machine may fire schedules or
   * dispatch external work. Absent means fail closed for non-Home coordinators.
   */
  readonly confirmHomeAuthority?:
    | ((input: BotHomeAuthorityConfirmationRequest) => Effect.Effect<BotHomeAuthorityConfirmation>)
    | undefined;
  readonly dispatch?:
    | ((input: {
        readonly automation: BotRepository.AutomationRecord;
        readonly run: BotAutomationRunRecord;
        readonly executionChatId: string;
        readonly deliveryChatId: string | null;
        readonly wakeBot: boolean;
        readonly targetDestination: "chat" | "home";
        readonly targetAssignmentVersion?: number | undefined;
        readonly targetBotEpoch?: number | undefined;
        readonly targetItemId?: string | null | undefined;
      }) => Effect.Effect<void | BotAutomationDispatchReceipt, BotAutomationDispatchError>)
    | undefined;
  /** Runs one real read-only Look around model turn for a bot. */
  readonly dispatchLookAround?:
    | ((
        input: BotLookAroundDispatchInput,
      ) => Effect.Effect<void | BotAutomationDispatchReceipt, BotAutomationDispatchError>)
    | undefined;
  /** Runs one tool-free Tidy-up model turn and returns its raw JSON ops reply. */
  readonly runTidyUpModelTurn?:
    | ((input: BotTidyUpModelTurnInput) => Effect.Effect<string, BotAutomationDispatchError>)
    | undefined;
  /**
   * Reads the owner chats a tidy-up should consider, out of H's authoritative history. Absent means
   * no recent chat input is available on this machine; the tidy-up still runs on MEMORY.md alone.
   */
  readonly readTidyUpChats?:
    | ((
        input: BotTidyUpChatsInput,
      ) => Effect.Effect<BotTidyUpChatsRead, BotAutomationDispatchError>)
    | undefined;
  /** The open threads of every project the bot is not in, for a look to read. */
  readonly observeOpenThreads?:
    | ((botId: string) => Effect.Effect<ReadonlyArray<BotObservedOpenThread>, never>)
    | undefined;
}

export {
  LOOK_AROUND_DISALLOWED_TOOLS,
  LOOK_AROUND_REFUSAL,
  lookAroundPrompt,
} from "./botLookAroundPrompt.ts";
export { lookAroundToolDecision } from "./botLookAroundPrompt.ts";
export { SUGGEST_REFUSALS } from "./botLookAroundPrompt.ts";

interface RunRow {
  readonly run_id: string;
  readonly automation_id: string;
  readonly bot_id: string;
  readonly trigger: string;
  readonly dedupe_key: string;
  readonly status: string;
  readonly scheduled_for: string | null;
  readonly execution_chat_id: string | null;
  readonly delivery_chat_id: string | null;
  readonly target_destination: string | null;
  readonly wake_bot: number;
  readonly model_woken: number;
  readonly delivery_status: string;
  readonly item_id: string | null;
  readonly context_json: string;
  readonly event_source: string | null;
  readonly event_id: string | null;
  readonly pr_key: string | null;
  readonly head_sha: string | null;
  readonly event_kind: string | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly result_note: string | null;
  readonly epoch: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly started_at: string | null;
  readonly dispatched_at: string | null;
  readonly finished_at: string | null;
  readonly native_environment_id: string | null;
  readonly native_thread_id: string | null;
  readonly native_run_id: string | null;
  readonly native_command_id: string | null;
  readonly native_user_message_id: string | null;
  readonly execution_status: string | null;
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
  readonly enabled: number | boolean;
  readonly status: string;
  readonly event_source: string | null;
  readonly event_name: string | null;
  readonly config_json: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SuggestionRow {
  readonly suggestion_id: string;
  readonly bot_id: string;
  readonly run_id: string | null;
  readonly title: string;
  readonly why: string;
  readonly ask: string;
  readonly link: string | null;
  readonly source: string | null;
  readonly status: string;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

interface LookStateRow {
  readonly bot_id: string;
  readonly kind: string;
  readonly consecutive_failures: number;
  readonly suppressed: number;
  readonly disabled: number;
  readonly disabled_reason: string | null;
  readonly last_outcome: string | null;
  readonly last_error: string | null;
  readonly last_run_id: string | null;
  readonly last_looked_at: string | null;
  readonly next_due_at: string | null;
  readonly usage_limited_until: string | null;
  readonly updated_at: string;
}

const isoFromMillis = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const millisFromIso = (iso: string | null | undefined): number | null => {
  if (iso === null || iso === undefined || iso.trim().length === 0) {
    return null;
  }
  try {
    return DateTime.toEpochMillis(DateTime.makeUnsafe(iso));
  } catch {
    return null;
  }
};

const nowMillisEffect = Effect.map(DateTime.now, (now) => DateTime.toEpochMillis(now));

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

const proactiveErrorMessage = (cause: Cause.Cause<unknown>): string => {
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) {
    const value: unknown = failure.value;
    if (typeof value === "object" && value !== null && "message" in value) {
      const message = (value as { readonly message?: unknown }).message;
      if (typeof message === "string" && message.length > 0) return message;
    }
  }
  return "Proactive maintenance failed.";
};

const readConfig = (config: Readonly<Record<string, unknown>>): BotAutomationConfig =>
  config as BotAutomationConfig;

const normalizeExecutionStatus = (value: string): BotAutomationExecutionStatus | null => {
  switch (value) {
    case "completed":
    case "failed":
    case "cancelled":
    case "quiet":
      return value;
    default:
      return null;
  }
};

const rowToRun = (row: RunRow): BotAutomationRunRecord => ({
  runId: row.run_id,
  automationId: row.automation_id,
  botId: row.bot_id,
  trigger: row.trigger as BotAutomationRunTrigger,
  dedupeKey: row.dedupe_key,
  status: row.status as BotAutomationRunStatus,
  scheduledFor: row.scheduled_for,
  executionChatId: row.execution_chat_id,
  deliveryChatId: row.delivery_chat_id,
  targetDestination:
    row.target_destination === "chat" || row.target_destination === "home"
      ? row.target_destination
      : null,
  wakeBot: Number(row.wake_bot) === 1,
  modelWoken: Number(row.model_woken) === 1,
  deliveryStatus: row.delivery_status as BotAutomationRunRecord["deliveryStatus"],
  itemId: row.item_id,
  context: parseJsonObject(row.context_json),
  eventSource: row.event_source,
  eventId: row.event_id,
  prKey: row.pr_key,
  headSha: row.head_sha,
  eventKind: row.event_kind,
  errorCode: row.error_code,
  errorMessage: row.error_message,
  resultNote: row.result_note,
  epoch: Number(row.epoch),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  startedAt: row.started_at,
  dispatchedAt: row.dispatched_at,
  finishedAt: row.finished_at,
  nativeEnvironmentId: row.native_environment_id,
  nativeThreadId: row.native_thread_id,
  nativeRunId: row.native_run_id,
  nativeCommandId: row.native_command_id,
  nativeUserMessageId: row.native_user_message_id,
  executionStatus:
    row.execution_status === null || row.execution_status === undefined
      ? null
      : normalizeExecutionStatus(row.execution_status),
});

const rowToAutomation = (row: AutomationRow): BotRepository.AutomationRecord => ({
  automationId: row.automation_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  kind: row.kind,
  name: row.name,
  description: row.description,
  schedule: row.schedule,
  timeZone: row.time_zone,
  enabled: Number(row.enabled) === 1,
  status: row.status as BotRepository.AutomationStatus,
  eventSource: row.event_source,
  eventName: row.event_name,
  config: parseJsonObject(row.config_json),
  nextRunAt: row.next_run_at,
  lastRunAt: row.last_run_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const rowToSuggestion = (row: SuggestionRow): BotAutomationSuggestionRecord => ({
  suggestionId: row.suggestion_id,
  botId: row.bot_id,
  runId: row.run_id,
  title: row.title,
  why: row.why,
  ask: row.ask,
  link: row.link,
  source: row.source,
  status: row.status as SuggestionStatus,
  createdAt: row.created_at,
  resolvedAt: row.resolved_at,
});

const rowToLookState = (row: LookStateRow): BotLookAroundStateRecord => ({
  botId: row.bot_id,
  kind: row.kind === "tidy-up" ? "tidy-up" : "look-around",
  consecutiveFailures: Number(row.consecutive_failures),
  suppressed: Number(row.suppressed) === 1,
  disabled: Number(row.disabled) === 1,
  disabledReason: row.disabled_reason,
  lastOutcome: row.last_outcome,
  lastError: row.last_error,
  lastRunId: row.last_run_id,
  lastLookedAt: row.last_looked_at,
  nextDueAt: row.next_due_at,
  usageLimitedUntil: row.usage_limited_until,
  updatedAt: row.updated_at,
});

const isWaitAutomation = (automation: Pick<BotRepository.AutomationRecord, "kind" | "config">) =>
  automation.kind === "wait" || readConfig(automation.config).once !== undefined;

const isAutomationActive = (
  automation: Pick<BotRepository.AutomationRecord, "enabled" | "status">,
) => automation.enabled && automation.status === "active";

const safeNextOccurrence = (
  schedule: string,
  dtstart: number,
  after: number,
  timeZone: string,
): number | null => {
  try {
    return nextAutomationOccurrenceAfter(schedule, dtstart, after, timeZone);
  } catch {
    return null;
  }
};

const safeLatestOccurrence = (
  schedule: string,
  dtstart: number,
  now: number,
  timeZone: string,
): number | null => {
  try {
    return latestAutomationOccurrenceAtOrBefore(schedule, dtstart, now, timeZone);
  } catch {
    return null;
  }
};

const connectorPlatformFor = (source: string): string =>
  (source.split(".")[0] ?? source).trim().toLowerCase();

/** Automation event sources are matched case-insensitively and stored in canonical lower-case. */
const normalizeEventSource = (source: string | null | undefined): string | null => {
  const trimmed = source?.trim();
  return trimmed === undefined || trimmed.length === 0 ? null : trimmed.toLowerCase();
};

/** Generic Bot webhooks need no external connector pairing. */
const isGenericWebhookSource = (source: string | null | undefined): boolean =>
  normalizeEventSource(source) === "webhook";

/**
 * The one rule that decides whether an event automation receives PR watch deliveries. The
 * deliverer and anyone arming a watch read it here so the two can never disagree:
 * `recordExternalEvent` is called with source `github`, so only an automation with no source or
 * exactly `github` can receive a PR watch event.
 */
export const automationReceivesPrWatchEvent = (
  automation: Pick<
    BotRepository.AutomationRecord,
    "kind" | "enabled" | "status" | "eventSource" | "eventName"
  >,
  eventKind?: string | undefined,
): boolean => {
  if (automation.kind !== "event" || !isAutomationActive(automation)) return false;
  const source = normalizeEventSource(automation.eventSource);
  if (source !== null && source !== "github") {
    return false;
  }
  const name = automation.eventName?.trim();
  return name === undefined || name.length === 0 || name === eventKind;
};

/** The PR watch wake channel is internal plumbing, never a user-visible automation. */
export const isInternalBotAutomation = (automation: {
  readonly automationId: string;
  readonly botId: string;
}): boolean => automation.automationId === `auto-pr-watch:${automation.botId}`;

const newId = (prefix: string): string => `${prefix}-${NodeCrypto.randomUUID()}`;

const SUGGESTION_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "over",
  "the",
  "this",
  "that",
  "to",
  "with",
  "about",
  "after",
  "before",
  "you",
  "your",
]);

/** Alphanumeric words a title introduces, with `pull request` folded into `pr`. */
const suggestionTokens = (title: string): ReadonlySet<string> => {
  const normalized = title
    .toLowerCase()
    .replace(/\bpull\s+requests?\b/g, " pr ")
    .replace(/\bprs\b/g, " pr ");
  const tokens = new Set<string>();
  for (const raw of normalized.split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || SUGGESTION_STOPWORDS.has(raw)) continue;
    tokens.add(raw);
  }
  return tokens;
};

/** Two reworded titles name the same work when most of the shorter title's words overlap. */
const suggestionTokensMatch = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean => {
  if (left.size < 2 || right.size < 2) return false;
  const shared = [...left].filter((token) => right.has(token)).length;
  if (shared < 2) return false;
  const numbers = (set: ReadonlySet<string>): string =>
    [...set]
      .filter((token) => /^\d+$/.test(token))
      .sort()
      .join(",");
  // A title naming a different number names different work, never a repeat.
  if (numbers(left) !== numbers(right)) return false;
  const union = new Set([...left, ...right]).size;
  const jaccard = shared / union;
  const containment = shared / Math.min(left.size, right.size);
  return jaccard >= 0.6 || containment >= 0.6;
};

const getRunRow = (sql: SqlClient.SqlClient, runId: string) =>
  sql<RunRow>`SELECT * FROM bot_automation_runs WHERE run_id = ${runId} LIMIT 1`;

const getRun = Effect.fn("BotAutomationService.getRun")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
) {
  const rows = yield* getRunRow(sql, runId);
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

const findRunByDedupe = Effect.fn("BotAutomationService.findRunByDedupe")(function* (
  sql: SqlClient.SqlClient,
  automationId: string,
  dedupeKey: string,
) {
  const rows = yield* sql<RunRow>`
    SELECT * FROM bot_automation_runs
    WHERE automation_id = ${automationId} AND dedupe_key = ${dedupeKey}
    LIMIT 1
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

interface InsertRunInput {
  readonly automationId: string;
  readonly botId: string;
  readonly trigger: BotAutomationRunTrigger;
  readonly dedupeKey: string;
  readonly status: BotAutomationRunStatus;
  readonly scheduledFor?: string | null;
  readonly wakeBot: boolean;
  readonly itemId?: string | null;
  readonly context?: Readonly<Record<string, unknown>>;
  readonly eventSource?: string | null;
  readonly eventId?: string | null;
  readonly prKey?: string | null;
  readonly headSha?: string | null;
  readonly eventKind?: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly resultNote?: string | null;
  readonly epoch: number;
  readonly createdAt: string;
  readonly finishedAt?: string | null;
  readonly modelWoken?: boolean;
  readonly deliveryStatus?: BotAutomationRunRecord["deliveryStatus"];
}

const insertRun = Effect.fn("BotAutomationService.insertRun")(function* (
  sql: SqlClient.SqlClient,
  input: InsertRunInput,
) {
  const existing = yield* findRunByDedupe(sql, input.automationId, input.dedupeKey);
  if (existing !== null) {
    return { inserted: false as const, run: existing };
  }
  const runId = newId("run");
  const rows = yield* sql<RunRow>`
    INSERT INTO bot_automation_runs (
      run_id,
      automation_id,
      bot_id,
      trigger,
      dedupe_key,
      status,
      scheduled_for,
      wake_bot,
      model_woken,
      delivery_status,
      item_id,
      context_json,
      event_source,
      event_id,
      pr_key,
      head_sha,
      event_kind,
      error_code,
      error_message,
      result_note,
      epoch,
      created_at,
      updated_at,
      finished_at
    ) VALUES (
      ${runId},
      ${input.automationId},
      ${input.botId},
      ${input.trigger},
      ${input.dedupeKey},
      ${input.status},
      ${input.scheduledFor ?? null},
      ${input.wakeBot ? 1 : 0},
      ${input.modelWoken === true ? 1 : 0},
      ${input.deliveryStatus ?? "not_applicable"},
      ${input.itemId ?? null},
      ${serializeJson(input.context ?? {})},
      ${input.eventSource ?? null},
      ${input.eventId ?? null},
      ${input.prKey ?? null},
      ${input.headSha ?? null},
      ${input.eventKind ?? null},
      ${input.errorCode ?? null},
      ${input.errorMessage ?? null},
      ${input.resultNote ?? null},
      ${input.epoch},
      ${input.createdAt},
      ${input.createdAt},
      ${input.finishedAt ?? null}
    )
    RETURNING *
  `;
  const row = rows[0];
  if (row === undefined) {
    return yield* Effect.die(new Error("Automation run insert returned no row."));
  }
  return { inserted: true as const, run: rowToRun(row) };
});

interface WaitRunInsertInput {
  readonly automation: BotRepository.AutomationRecord;
  readonly by: number;
  readonly itemId: string | null;
  readonly status: BotAutomationRunStatus;
  readonly epoch: number;
  readonly nowIso: string;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly endReason?: string | undefined;
  readonly deliveryStatus?: BotAutomationRunRecord["deliveryStatus"] | undefined;
  readonly finished?: boolean | undefined;
}

const insertWaitRun = Effect.fn("BotAutomationService.insertWaitRun")(function* (
  sql: SqlClient.SqlClient,
  input: WaitRunInsertInput,
) {
  const config = readConfig(input.automation.config);
  return yield* insertRun(sql, {
    automationId: input.automation.automationId,
    botId: input.automation.botId,
    trigger: "wait",
    dedupeKey: `wait:${input.by}`,
    status: input.status,
    scheduledFor: isoFromMillis(input.by),
    wakeBot: config.wakeBot ?? true,
    ...(input.deliveryStatus === undefined ? {} : { deliveryStatus: input.deliveryStatus }),
    itemId: input.itemId,
    context: {
      ...input.automation.config,
      itemId: input.itemId,
      waitId: config.waitId ?? config.once?.waitId ?? null,
      ...(input.endReason === undefined ? {} : { endReason: input.endReason }),
    },
    ...(input.errorCode === undefined ? {} : { errorCode: input.errorCode }),
    ...(input.errorMessage === undefined ? {} : { errorMessage: input.errorMessage }),
    epoch: input.epoch,
    createdAt: input.nowIso,
    ...(input.finished === true ? { finishedAt: input.nowIso } : {}),
  });
});

const listRunRows = Effect.fn("BotAutomationService.listRunRows")(function* (
  sql: SqlClient.SqlClient,
  filter: ListRunsFilter,
) {
  const botId = filter.botId ?? null;
  const automationId = filter.automationId ?? null;
  const excludeInternal = filter.excludeInternal === true ? 1 : 0;
  const limit = Math.max(1, Math.min(filter.limit ?? 1000, 5000));
  const rows = yield* sql<RunRow>`
    SELECT * FROM bot_automation_runs
    WHERE (${botId} IS NULL OR bot_id = ${botId})
      AND (${automationId} IS NULL OR automation_id = ${automationId})
      AND (
        ${excludeInternal} = 0
        OR (
          automation_id NOT LIKE 'auto-pr-watch:%'
          AND automation_id NOT LIKE 'look-around:%'
          AND automation_id NOT LIKE 'tidy-up:%'
        )
      )
    ORDER BY created_at ASC, run_id ASC
    LIMIT ${limit}
  `;
  return rows.map(rowToRun);
});

const markRunDispatching = Effect.fn("BotAutomationService.markRunDispatching")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  epoch: number,
  nowIso: string,
) {
  const rows = yield* sql<RunRow>`
    UPDATE bot_automation_runs
    SET
      status = 'dispatching',
      started_at = COALESCE(started_at, ${nowIso}),
      updated_at = ${nowIso},
      epoch = ${epoch},
      error_code = NULL,
      error_message = NULL,
      finished_at = NULL
    WHERE run_id = ${runId} AND status = 'pending'
    RETURNING *
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

const markRunDispatched = Effect.fn("BotAutomationService.markRunDispatched")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  data: {
    readonly executionChatId: string;
    readonly deliveryChatId: string | null;
    readonly targetDestination: "chat" | "home";
    readonly nativeEnvironmentId?: string | null | undefined;
    readonly nativeThreadId?: string | null | undefined;
    readonly nativeRunId?: string | null | undefined;
    readonly nativeCommandId?: string | null | undefined;
    readonly nativeUserMessageId?: string | null | undefined;
  },
  nowIso: string,
) {
  const rows = yield* sql<RunRow>`
    UPDATE bot_automation_runs
    SET
      status = 'dispatched',
      model_woken = 1,
      wake_bot = 1,
      delivery_status = 'pending',
      execution_chat_id = ${data.executionChatId},
      delivery_chat_id = ${data.deliveryChatId},
      target_destination = ${data.targetDestination},
      native_environment_id = COALESCE(${data.nativeEnvironmentId ?? null}, native_environment_id),
      native_thread_id = COALESCE(${data.nativeThreadId ?? null}, native_thread_id),
      native_run_id = COALESCE(${data.nativeRunId ?? null}, native_run_id),
      native_command_id = COALESCE(${data.nativeCommandId ?? null}, native_command_id),
      native_user_message_id = COALESCE(${data.nativeUserMessageId ?? null}, native_user_message_id),
      dispatched_at = ${nowIso},
      updated_at = ${nowIso},
      error_code = NULL,
      error_message = NULL
    WHERE run_id = ${runId} AND status = 'dispatching'
    RETURNING *
  `;
  const updated = rows[0];
  if (updated !== undefined) return rowToRun(updated);
  // A run cancelled or settled while its dispatch was in flight must never be overwritten by the
  // late receipt: return the row as it now stands so the caller reports the real state.
  const current = yield* sql<RunRow>`
    SELECT * FROM bot_automation_runs WHERE run_id = ${runId} LIMIT 1
  `;
  return current[0] === undefined ? null : rowToRun(current[0]);
});

const markRunNoted = Effect.fn("BotAutomationService.markRunNoted")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  data: {
    readonly executionChatId: string;
    readonly deliveryChatId: string | null;
    readonly targetDestination: "chat" | "home";
    readonly resultNote: string;
  },
  nowIso: string,
) {
  const rows = yield* sql<RunRow>`
    UPDATE bot_automation_runs
    SET
      status = 'completed',
      model_woken = 0,
      wake_bot = 0,
      delivery_status = 'noted',
      result_note = ${data.resultNote},
      execution_chat_id = ${data.executionChatId},
      delivery_chat_id = ${data.deliveryChatId},
      target_destination = ${data.targetDestination},
      dispatched_at = ${nowIso},
      finished_at = ${nowIso},
      updated_at = ${nowIso},
      error_code = NULL,
      error_message = NULL
    WHERE run_id = ${runId}
    RETURNING *
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

const markRunTargetFailed = Effect.fn("BotAutomationService.markRunTargetFailed")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  errorCode: string,
  errorMessage: string,
  nowIso: string,
) {
  const rows = yield* sql<RunRow>`
    UPDATE bot_automation_runs
    SET
      status = 'dispatch_failed',
      model_woken = 0,
      delivery_status = 'failed',
      execution_chat_id = NULL,
      delivery_chat_id = NULL,
      target_destination = NULL,
      error_code = ${errorCode},
      error_message = ${errorMessage},
      finished_at = ${nowIso},
      updated_at = ${nowIso}
    WHERE run_id = ${runId}
    RETURNING *
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

const markRunDispatchFailed = Effect.fn("BotAutomationService.markRunDispatchFailed")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  errorCode: string,
  errorMessage: string,
  nowIso: string,
) {
  const rows = yield* sql<RunRow>`
    UPDATE bot_automation_runs
    SET
      status = 'dispatch_failed',
      model_woken = 0,
      delivery_status = 'failed',
      error_code = ${errorCode},
      error_message = ${errorMessage},
      finished_at = ${nowIso},
      updated_at = ${nowIso}
    WHERE run_id = ${runId}
    RETURNING *
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

const markRunFailed = Effect.fn("BotAutomationService.markRunFailed")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  errorCode: string,
  errorMessage: string,
  nowIso: string,
) {
  const rows = yield* sql<RunRow>`
    UPDATE bot_automation_runs
    SET
      status = 'failed',
      model_woken = 0,
      delivery_status = 'failed',
      error_code = ${errorCode},
      error_message = ${errorMessage},
      finished_at = ${nowIso},
      updated_at = ${nowIso}
    WHERE run_id = ${runId}
    RETURNING *
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

const markRunTerminal = Effect.fn("BotAutomationService.markRunTerminal")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  status: BotAutomationRunStatus,
  errorCode: string | null,
  errorMessage: string | null,
  nowIso: string,
) {
  const rows = yield* sql<RunRow>`
    UPDATE bot_automation_runs
    SET
      status = ${status},
      error_code = ${errorCode},
      error_message = ${errorMessage},
      finished_at = COALESCE(finished_at, ${nowIso}),
      updated_at = ${nowIso}
    WHERE run_id = ${runId}
    RETURNING *
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

const markRunDeferredPending = Effect.fn("BotAutomationService.markRunDeferredPending")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  errorCode: string,
  errorMessage: string,
  nowIso: string,
) {
  const rows = yield* sql<RunRow>`
    UPDATE bot_automation_runs
    SET
      status = 'pending',
      model_woken = 0,
      delivery_status = 'pending',
      error_code = ${errorCode},
      error_message = ${errorMessage},
      finished_at = NULL,
      updated_at = ${nowIso}
    WHERE run_id = ${runId} AND status IN ('pending', 'dispatching')
    RETURNING *
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
});

const archiveWaitAutomation = Effect.fn("BotAutomationService.archiveWaitAutomation")(function* (
  sql: SqlClient.SqlClient,
  automationId: string,
  nowIso: string,
) {
  yield* sql`
    UPDATE automations
    SET enabled = 0, status = 'archived', updated_at = ${nowIso}
    WHERE automation_id = ${automationId}
  `;
});

const waitAutomationAlreadyEnded = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  automationId: string,
) {
  const existingRuns = yield* sql<RunRow>`
    SELECT * FROM bot_automation_runs
    WHERE automation_id = ${automationId}
    ORDER BY created_at ASC, run_id ASC
  `;
  return existingRuns.some((row) => {
    const run = rowToRun(row);
    return (
      run.trigger === "wait" ||
      run.trigger === "event" ||
      run.trigger === "manual" ||
      run.status === "skipped_expired" ||
      run.status === "skipped_closed" ||
      run.status === "skipped_declined"
    );
  });
});

/** Codes that mean a reassigned wait run is deferred for its target, not missed. */
const DEFERRED_RECIPIENT_CODES = [
  "target_bot_paused",
  "target_not_coordinator",
  "target_coordinator_switching",
  "target_coordinator_authority_unconfirmed",
  "stale_reassignment_recipient",
  "stale_reassignment_version",
  "stale_target_epoch",
  "item_assigned_to_owner",
  "source_bot_paused",
] as const;
/** Dispatch-hook rejections that return the run to pending instead of failing the wait. */
const DEFERRABLE_DISPATCH_CODES = [
  ...DEFERRED_RECIPIENT_CODES,
  "target_bot_not_active",
  "coordinator_unavailable",
  "peer_link_unavailable",
] as const;
type DeferrableDispatchCode = (typeof DEFERRABLE_DISPATCH_CODES)[number];

const DEFERRABLE_DISPATCH_CODE_SET: ReadonlySet<string> = new Set(DEFERRABLE_DISPATCH_CODES);

const isDeferrableDispatchCode = (
  code: string | null | undefined,
): code is DeferrableDispatchCode =>
  code !== null && code !== undefined && DEFERRABLE_DISPATCH_CODE_SET.has(code);

/** One-shot waits deferred by any deferrable code bypass the catch-up/resume expiry checks. */
const isDeferredWaitRun = (
  run: Pick<BotAutomationRunRecord, "trigger" | "errorCode">,
  automation: Pick<BotRepository.AutomationRecord, "kind" | "config">,
): boolean =>
  run.trigger === "wait" && isWaitAutomation(automation) && isDeferrableDispatchCode(run.errorCode);

interface EventRoutingOverride {
  readonly executionChatId?: string | null;
  readonly targetKind?: AutomationTargetKind;
  readonly allowHomeFallback?: boolean;
}

const AUTOMATION_TARGET_KINDS: ReadonlySet<string> = new Set<AutomationTargetKind>([
  "home",
  "side",
  "automation",
  "user-named",
  "group-member",
  "system-wait",
]);

/** Reads the per-event routing override persisted on the run, ignoring malformed fields. */
const readEventRouting = (
  context: Readonly<Record<string, unknown>>,
): EventRoutingOverride | undefined => {
  const raw = context.eventRouting;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const candidate = raw as Record<string, unknown>;
  const executionChatId =
    candidate.executionChatId === null || typeof candidate.executionChatId === "string"
      ? candidate.executionChatId
      : undefined;
  const targetKind =
    typeof candidate.targetKind === "string" && AUTOMATION_TARGET_KINDS.has(candidate.targetKind)
      ? (candidate.targetKind as AutomationTargetKind)
      : undefined;
  const allowHomeFallback =
    typeof candidate.allowHomeFallback === "boolean" ? candidate.allowHomeFallback : undefined;
  if (
    executionChatId === undefined &&
    targetKind === undefined &&
    allowHomeFallback === undefined
  ) {
    return undefined;
  }
  return {
    ...(executionChatId === undefined ? {} : { executionChatId }),
    ...(targetKind === undefined ? {} : { targetKind }),
    ...(allowHomeFallback === undefined ? {} : { allowHomeFallback }),
  };
};

/** One routing helper for the first dispatch and every deferred retry. */
const applyEventRouting = (
  config: BotAutomationConfig,
  eventRouting: EventRoutingOverride | undefined,
): BotAutomationConfig =>
  eventRouting === undefined
    ? config
    : {
        ...config,
        ...(eventRouting.executionChatId === undefined
          ? {}
          : { executionChatId: eventRouting.executionChatId }),
        ...(eventRouting.targetKind === undefined ? {} : { targetKind: eventRouting.targetKind }),
        ...(eventRouting.allowHomeFallback === undefined
          ? {}
          : { allowHomeFallback: eventRouting.allowHomeFallback }),
      };

const getAutomationRow = Effect.fn("BotAutomationService.getAutomationRow")(function* (
  sql: SqlClient.SqlClient,
  automationId: string,
) {
  const rows = yield* sql<AutomationRow>`
    SELECT * FROM automations WHERE automation_id = ${automationId} LIMIT 1
  `;
  return rows[0] === undefined ? null : rowToAutomation(rows[0]);
});

type BotExecutionIneligibleReason =
  | "bot_missing"
  | "bot_paused"
  | "bot_archived"
  | "bot_not_active"
  | "coordinator_paused_switching"
  | "coordinator_recovering"
  | "coordinator_not_active"
  | "coordinator_other_machine"
  | "coordinator_authority_unconfirmed";

interface BotExecutionAuthority {
  readonly homeMachineId: string;
  readonly expectedEpoch: number;
  readonly switchId: string;
}

type BotExecutionEligibility =
  | {
      readonly eligible: true;
      readonly reason: null;
      readonly activeEpoch: number;
      readonly authority: BotExecutionAuthority | null;
      readonly executionLocation: "local" | "remote_via_home";
      readonly activeMachineId: string | null;
      readonly homeMachineId: string | null;
    }
  | {
      readonly eligible: false;
      readonly reason: BotExecutionIneligibleReason;
      readonly activeEpoch: number;
    };

const validEpoch = (value: unknown, fallback: number): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
};

const SCHEDULER_OWNED_CONFIG_KEYS = [
  "ownerEpoch",
  "nextRunAt",
  "lastRunAt",
  "pausedAt",
  "resumedAt",
  "executableAfterMs",
  "resumeFloorMs",
] as const;

const SCHEDULER_WATERMARK_CONFIG_KEYS = [
  "pausedAt",
  "resumedAt",
  "executableAfterMs",
  "resumeFloorMs",
] as const;

const preserveSchedulerWatermarks = (
  config: Record<string, unknown>,
  rawExistingConfig: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  for (const key of SCHEDULER_WATERMARK_CONFIG_KEYS) {
    if (!(key in config) && key in rawExistingConfig) {
      config[key] = rawExistingConfig[key];
    }
  }
  return config;
};

/** Callers never set ownership, pause windows or the next trigger; the service owns those fields. */
const sanitizeAutomationConfig = (
  config: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const sanitized: Record<string, unknown> = { ...config };
  for (const key of SCHEDULER_OWNED_CONFIG_KEYS) {
    delete sanitized[key];
  }
  return sanitized;
};

const automationConnectorPlatform = (input: {
  readonly automationId?: string | undefined;
  readonly botId?: string | undefined;
  readonly eventSource: string | null;
  readonly config: Readonly<Record<string, unknown>>;
}): string | undefined => {
  const eventSource = normalizeEventSource(input.eventSource) ?? undefined;
  if (
    input.automationId !== undefined &&
    input.botId !== undefined &&
    isInternalBotAutomation({ automationId: input.automationId, botId: input.botId }) &&
    (eventSource === undefined || eventSource === "github")
  ) {
    // The internal PR watch wake channel receives native T3 source-control events, never
    // connector webhooks, so it needs no external connector pairing to arm or fire.
    return undefined;
  }
  if (isGenericWebhookSource(eventSource)) {
    return undefined;
  }
  if (eventSource !== undefined) {
    return connectorPlatformFor(eventSource);
  }
  return readConfig(input.config).prWatch !== undefined ? "github" : undefined;
};

const nextProactiveScheduleDueAt = (
  schedule: string | undefined,
  slotMillis: number | null,
  nowMillis: number,
): number | null => {
  const trimmed = schedule?.trim();
  if (trimmed === undefined || trimmed.length === 0) return null;
  const after = Math.max(slotMillis ?? nowMillis, nowMillis);
  try {
    const next = nextAutomationOccurrenceAfter(trimmed, after, after, "UTC");
    return Number.isFinite(next) && next > after ? next : null;
  } catch {
    return null;
  }
};

const hasProactiveSchedule = (setting: { readonly schedule?: string | undefined }): boolean => {
  const trimmed = setting.schedule?.trim();
  return trimmed !== undefined && trimmed.length > 0;
};

const lookAroundIntervalFor = (setting: BotLookAroundSetting): number => {
  switch (setting.every) {
    case "every-2h":
      return 2 * HOUR_MS;
    case "twice-daily":
      return 12 * HOUR_MS;
    case "mornings":
      return DAY_MS;
    default:
      return LOOK_AROUND_DEFAULT_INTERVAL_MS;
  }
};

const isWeekendUtc = (nowMillis: number): boolean => {
  const day = new Date(nowMillis).getUTCDay();
  return day === 0 || day === 6;
};

/** Next look-around slot after a run, aligned to the cadence slot and never in the past. */
const nextLookAroundDueAt = (
  setting: BotLookAroundSetting,
  slotMillis: number | null,
  nowMillis: number,
): number => {
  const scheduled = nextProactiveScheduleDueAt(setting.schedule, slotMillis, nowMillis);
  if (scheduled !== null) return scheduled;
  const interval = lookAroundIntervalFor(setting);
  let next = (slotMillis ?? nowMillis) + interval;
  while (next <= nowMillis) {
    next += interval;
  }
  return next;
};

const TIDY_UP_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const tidyUpClock = (
  setting: BotTidyUpSetting,
): { readonly hour: number; readonly minute: number } => {
  const at =
    typeof setting.at === "string" && TIDY_UP_TIME_PATTERN.test(setting.at) ? setting.at : "03:00";
  return { hour: Number(at.slice(0, 2)), minute: Number(at.slice(3, 5)) };
};

/** First tidy-up slot strictly after `afterMillis` in UTC at the configured wall time. */
const firstTidyUpSlotAfter = (setting: BotTidyUpSetting, afterMillis: number): number => {
  const scheduled = nextProactiveScheduleDueAt(setting.schedule, null, afterMillis);
  if (scheduled !== null) return scheduled;
  const { hour, minute } = tidyUpClock(setting);
  const day = new Date(afterMillis);
  let candidate = Date.UTC(
    day.getUTCFullYear(),
    day.getUTCMonth(),
    day.getUTCDate(),
    hour,
    minute,
    0,
    0,
  );
  while (candidate <= afterMillis) {
    candidate += DAY_MS;
  }
  return candidate;
};

/** Next slot after a run keeps the configured wall time and drops backlogged intervals. */
const nextTidyUpDueAt = (
  setting: BotTidyUpSetting,
  slotMillis: number,
  nowMillis: number,
): number => {
  const scheduled = nextProactiveScheduleDueAt(setting.schedule, slotMillis, nowMillis);
  if (scheduled !== null) return scheduled;
  const period = setting.every === "week" ? 7 * DAY_MS : DAY_MS;
  let next = slotMillis + period;
  while (next <= nowMillis) {
    next += period;
  }
  return next;
};

/** Deterministic, reversible memory compaction: whitespace, duplicate lines and blank runs. */
export function tidyMemoryContent(content: string): string {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const compacted: Array<string> = [];
  let blankRun = 0;
  for (const raw of lines) {
    const line = raw.replace(/[ \t]+$/g, "");
    if (line.trim().length === 0) {
      blankRun += 1;
      if (blankRun > 1) continue;
      compacted.push("");
      continue;
    }
    blankRun = 0;
    if (compacted.length > 0 && compacted[compacted.length - 1] === line) {
      continue;
    }
    compacted.push(line);
  }
  while (compacted.length > 0 && compacted[compacted.length - 1] === "") {
    compacted.pop();
  }
  return compacted.length === 0 ? "" : `${compacted.join("\n")}\n`;
}

const ISO_ONCE_AT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const parseOnceAtMillis = (value: string): number | null => {
  const trimmed = value.trim();
  if (!ISO_ONCE_AT_PATTERN.test(trimmed)) return null;
  const millis = Date.parse(trimmed);
  return Number.isFinite(millis) ? millis : null;
};

const normalizeProactiveSchedule = (
  field: string,
  schedule: string | undefined,
): string | undefined | BotRepository.BotValidationError => {
  if (schedule === undefined) return undefined;
  if (typeof schedule !== "string") {
    return new BotRepository.BotValidationError({
      field,
      reason: "must be a string",
    });
  }
  const trimmed = schedule.trim();
  if (trimmed.length === 0) {
    return new BotRepository.BotValidationError({
      field,
      reason: "must not be empty",
    });
  }
  const error = getAutomationScheduleInputError(trimmed, "Invalid proactive schedule.", {}, "UTC");
  if (error !== null) {
    return new BotRepository.BotValidationError({
      field,
      reason: error,
    });
  }
  return trimmed;
};

const normalizeLookAroundSetting = (
  input: BotLookAroundSetting,
): BotLookAroundSetting | BotRepository.BotValidationError => {
  if (typeof input.on !== "boolean") {
    return new BotRepository.BotValidationError({
      field: "lookAround.on",
      reason: "must be a boolean",
    });
  }
  if (
    input.every !== undefined &&
    !["every-4h", "every-2h", "twice-daily", "mornings"].includes(input.every)
  ) {
    return new BotRepository.BotValidationError({
      field: "lookAround.every",
      reason: "must be every-4h, every-2h, twice-daily, or mornings",
    });
  }
  if (input.weekdaysOnly !== undefined && typeof input.weekdaysOnly !== "boolean") {
    return new BotRepository.BotValidationError({
      field: "lookAround.weekdaysOnly",
      reason: "must be a boolean",
    });
  }
  if (input.focus !== undefined && typeof input.focus !== "string") {
    return new BotRepository.BotValidationError({
      field: "lookAround.focus",
      reason: "must be a string",
    });
  }
  if (
    input.since !== undefined &&
    (typeof input.since !== "number" || !Number.isFinite(input.since))
  ) {
    return new BotRepository.BotValidationError({
      field: "lookAround.since",
      reason: "must be a millisecond timestamp",
    });
  }
  const schedule = normalizeProactiveSchedule("lookAround.schedule", input.schedule);
  if (isBotValidationError(schedule)) return schedule;
  return {
    on: input.on,
    every: input.every ?? "every-4h",
    weekdaysOnly: input.weekdaysOnly ?? schedule === undefined,
    focus: input.focus ?? "",
    ...(schedule === undefined ? {} : { schedule }),
    ...(input.since === undefined ? {} : { since: input.since }),
  };
};

const normalizeTidyUpSetting = (
  input: BotTidyUpSetting,
): BotTidyUpSetting | BotRepository.BotValidationError => {
  if (typeof input.on !== "boolean") {
    return new BotRepository.BotValidationError({
      field: "tidyUp.on",
      reason: "must be a boolean",
    });
  }
  if (input.every !== undefined && input.every !== "night" && input.every !== "week") {
    return new BotRepository.BotValidationError({
      field: "tidyUp.every",
      reason: "must be night or week",
    });
  }
  if (input.at !== undefined && !TIDY_UP_TIME_PATTERN.test(input.at)) {
    return new BotRepository.BotValidationError({
      field: "tidyUp.at",
      reason: "must be an HH:MM time",
    });
  }
  if (
    input.since !== undefined &&
    (typeof input.since !== "number" || !Number.isFinite(input.since))
  ) {
    return new BotRepository.BotValidationError({
      field: "tidyUp.since",
      reason: "must be a millisecond timestamp",
    });
  }
  const schedule = normalizeProactiveSchedule("tidyUp.schedule", input.schedule);
  if (isBotValidationError(schedule)) return schedule;
  return {
    on: input.on,
    every: input.every ?? "night",
    at: input.at ?? "03:00",
    ...(schedule === undefined ? {} : { schedule }),
    ...(input.since === undefined ? {} : { since: input.since }),
  };
};

const parseLookAroundSetting = (json: string | null): BotLookAroundSetting | null => {
  if (json === null) return null;
  const parsed = parseJsonObject(json);
  if (typeof parsed.on !== "boolean") return null;
  const normalized = normalizeLookAroundSetting(parsed as unknown as BotLookAroundSetting);
  return isBotValidationError(normalized) ? null : normalized;
};

const parseTidyUpSetting = (json: string | null): BotTidyUpSetting | null => {
  if (json === null) return null;
  const parsed = parseJsonObject(json);
  if (typeof parsed.on !== "boolean") return null;
  const normalized = normalizeTidyUpSetting(parsed as unknown as BotTidyUpSetting);
  return isBotValidationError(normalized) ? null : normalized;
};

const isBotValidationError = Schema.is(BotRepository.BotValidationError);

const automationResumeFloorMs = (config: BotAutomationConfig): number | undefined => {
  for (const key of ["executableAfterMs", "resumeFloorMs"] as const) {
    const value = config[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
};

const automationRuleError = (input: {
  readonly name?: string | undefined;
  readonly schedule: string | null | undefined;
  readonly timeZone: string;
}): BotRepository.BotRepositoryError | null => {
  if (input.name !== undefined && input.name.trim().length === 0) {
    return new BotRepository.BotValidationError({ field: "name", reason: "must not be empty" });
  }
  const timeZone = input.timeZone.trim();
  if (timeZone.length === 0 || !isKnownTimeZone(timeZone)) {
    return new BotRepository.BotInvalidTimeZoneError({ timeZone: input.timeZone });
  }
  const schedule = input.schedule?.trim();
  if (schedule !== undefined && schedule.length > 0) {
    const scheduleError = getAutomationScheduleInputError(
      schedule,
      "Invalid automation trigger.",
      {},
      timeZone,
    );
    if (scheduleError !== null) {
      return new BotRepository.BotValidationError({ field: "schedule", reason: scheduleError });
    }
  }
  return null;
};

const inspectBotExecutionEligibility = Effect.fn(
  "BotAutomationService.inspectBotExecutionEligibility",
)(function* (sql: SqlClient.SqlClient, botId: string, localMachineId: string | undefined) {
  const botRows = yield* sql<{
    readonly status?: string | null;
    readonly active_epoch?: number | null;
  }>`SELECT * FROM bots WHERE bot_id = ${botId} LIMIT 1`;
  const botRow = botRows[0];
  if (botRow === undefined) {
    return {
      eligible: false,
      reason: "bot_missing",
      activeEpoch: 1,
    } satisfies BotExecutionEligibility;
  }
  const fallbackEpoch = validEpoch(botRow.active_epoch, 1);
  const status =
    typeof botRow.status === "string" && botRow.status.length > 0 ? botRow.status : "active";
  if (status !== "active") {
    return {
      eligible: false,
      reason:
        status === "paused"
          ? "bot_paused"
          : status === "archived"
            ? "bot_archived"
            : "bot_not_active",
      activeEpoch: fallbackEpoch,
    } satisfies BotExecutionEligibility;
  }
  const coordinatorTable = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema
    WHERE type = 'table' AND name = 'bot_coordinator_state'
    LIMIT 1
  `;
  if (coordinatorTable.length > 0) {
    const coordinatorColumns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${"bot_coordinator_state"})
    `;
    const hasHomeMachine = coordinatorColumns.some((column) => column.name === "home_machine_id");
    const hasActiveSwitch = coordinatorColumns.some((column) => column.name === "active_switch_id");
    const coordinatorRows = yield* sql<{
      readonly active_machine_id: string;
      readonly active_epoch: number;
      readonly status: string;
    }>`
      SELECT active_machine_id, active_epoch, status
      FROM bot_coordinator_state
      WHERE bot_id = ${botId}
      LIMIT 1
    `;
    const coordinator = coordinatorRows[0];
    if (coordinator !== undefined) {
      const activeEpoch = validEpoch(coordinator.active_epoch, fallbackEpoch);
      const rawEpochNumber = Number(coordinator.active_epoch);
      const rawEpochValid = Number.isInteger(rawEpochNumber) && rawEpochNumber >= 1;
      const activeMachineId = String(coordinator.active_machine_id ?? "").trim();
      let homeMachineId: string | null = null;
      if (hasHomeMachine) {
        const homeRows = yield* sql<{ readonly home_machine_id: string | null }>`
          SELECT home_machine_id
          FROM bot_coordinator_state
          WHERE bot_id = ${botId}
          LIMIT 1
        `;
        const recordedHome = homeRows[0]?.home_machine_id;
        homeMachineId =
          typeof recordedHome === "string" && recordedHome.trim().length > 0
            ? recordedHome.trim()
            : null;
      }
      if (coordinator.status !== "active") {
        return {
          eligible: false,
          reason:
            coordinator.status === "paused_switching"
              ? "coordinator_paused_switching"
              : coordinator.status === "recovering"
                ? "coordinator_recovering"
                : "coordinator_not_active",
          activeEpoch,
        } satisfies BotExecutionEligibility;
      }
      if (
        activeMachineId.length === 0 ||
        BotTurnRouter.isBotCoordinatorSentinelMachineId(activeMachineId)
      ) {
        return {
          eligible: false,
          reason: "coordinator_not_active",
          activeEpoch,
        } satisfies BotExecutionEligibility;
      }
      if (localMachineId !== undefined && activeMachineId !== localMachineId) {
        if (homeMachineId === localMachineId && rawEpochValid) {
          return {
            eligible: true,
            reason: null,
            activeEpoch,
            authority: null,
            executionLocation: "remote_via_home",
            activeMachineId,
            homeMachineId,
          } satisfies BotExecutionEligibility;
        }
        return {
          eligible: false,
          reason: !rawEpochValid ? "coordinator_not_active" : "coordinator_other_machine",
          activeEpoch,
        } satisfies BotExecutionEligibility;
      }
      let authority: BotExecutionAuthority | null = null;
      if (
        homeMachineId !== null &&
        localMachineId !== undefined &&
        homeMachineId !== localMachineId
      ) {
        const switchRows = hasActiveSwitch
          ? yield* sql<{ readonly active_switch_id: string | null }>`
              SELECT active_switch_id
              FROM bot_coordinator_state
              WHERE bot_id = ${botId}
              LIMIT 1
            `
          : [];
        authority = {
          homeMachineId,
          expectedEpoch: activeEpoch,
          switchId: (switchRows[0]?.active_switch_id ?? "").trim(),
        };
      }
      return {
        eligible: true,
        reason: null,
        activeEpoch,
        authority,
        executionLocation: "local",
        activeMachineId,
        homeMachineId,
      } satisfies BotExecutionEligibility;
    }
  }
  return {
    eligible: true,
    reason: null,
    activeEpoch: fallbackEpoch,
    authority: null,
    executionLocation: "local",
    activeMachineId: localMachineId ?? null,
    homeMachineId: null,
  } satisfies BotExecutionEligibility;
});

const readBotHomeMachineId = Effect.fn("BotAutomationService.readBotHomeMachineId")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const coordinatorTable = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema
    WHERE type = 'table' AND name = 'bot_coordinator_state'
    LIMIT 1
  `;
  if (coordinatorTable.length === 0) return null;
  const coordinatorColumns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bot_coordinator_state"})
  `;
  if (!coordinatorColumns.some((column) => column.name === "home_machine_id")) return null;
  const homeRows = yield* sql<{ readonly home_machine_id: string | null }>`
    SELECT home_machine_id
    FROM bot_coordinator_state
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  const recordedHome = homeRows[0]?.home_machine_id;
  return typeof recordedHome === "string" && recordedHome.trim().length > 0
    ? recordedHome.trim()
    : null;
});

const resolveBotExecutionEligibility = Effect.fn(
  "BotAutomationService.resolveBotExecutionEligibility",
)(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  localMachineId: string | undefined,
  options?: { readonly authorityConfirmed?: boolean | undefined },
) {
  const eligibility = yield* inspectBotExecutionEligibility(sql, botId, localMachineId);
  if (
    eligibility.eligible &&
    eligibility.authority !== null &&
    options?.authorityConfirmed !== true
  ) {
    return {
      eligible: false,
      reason: "coordinator_authority_unconfirmed",
      activeEpoch: eligibility.activeEpoch,
    } satisfies BotExecutionEligibility;
  }
  return eligibility;
});

interface EffectiveRecipient {
  readonly kind: "owner" | "bot";
  readonly effectiveBotId: string;
  readonly itemId: string | null;
  readonly chatId: string | null;
  readonly assignmentVersion: number;
  readonly reassigned: boolean;
}

/**
 * Resolves who a run's associated item currently belongs to. The source automation keeps its
 * own lifecycle checks; this only decides the recipient of this run.
 */
const resolveEffectiveRecipient = Effect.fn("BotAutomationService.resolveEffectiveRecipient")(
  function* (
    sql: SqlClient.SqlClient,
    automation: Pick<BotRepository.AutomationRecord, "botId" | "config">,
  ) {
    const config = readConfig(automation.config);
    const itemId = config.itemId ?? config.once?.itemId ?? null;
    if (itemId === null || itemId.length === 0) {
      return {
        kind: "bot",
        effectiveBotId: automation.botId,
        itemId: null,
        chatId: null,
        assignmentVersion: 0,
        reassigned: false,
      } satisfies EffectiveRecipient;
    }
    const recipient = yield* resolveItemRecipientWithSql(sql, itemId);
    if (recipient.kind === "owner") {
      return {
        kind: "owner",
        effectiveBotId: automation.botId,
        itemId,
        chatId: null,
        assignmentVersion: recipient.assignmentVersion,
        reassigned: false,
      } satisfies EffectiveRecipient;
    }
    if (recipient.kind === "bot") {
      return {
        kind: "bot",
        effectiveBotId: recipient.botId,
        itemId,
        chatId: recipient.chatId,
        assignmentVersion: recipient.assignmentVersion,
        reassigned: recipient.botId !== automation.botId,
      } satisfies EffectiveRecipient;
    }
    return {
      kind: "bot",
      effectiveBotId: automation.botId,
      itemId,
      chatId: null,
      assignmentVersion: 0,
      reassigned: false,
    } satisfies EffectiveRecipient;
  },
);

/** Checks the reassigned target bot's own lifecycle and coordinator, never the source's epoch. */
const checkRecipientEligibility = Effect.fn("BotAutomationService.checkRecipientEligibility")(
  function* (
    sql: SqlClient.SqlClient,
    sourceBotId: string,
    recipient: EffectiveRecipient,
    getRecipientEligibility: (
      botId: string,
    ) => Effect.Effect<
      BotExecutionEligibility,
      SqlError.SqlError | BotPersistence.BotDatabaseError | BotPersistence.BotDatabaseDisabledError
    >,
    localMachineId: string | undefined,
  ) {
    if (recipient.kind !== "bot" || !recipient.reassigned) {
      return { state: "ready" as const, targetEpoch: 0 };
    }
    const targetEligibility = yield* getRecipientEligibility(recipient.effectiveBotId);
    const resolved = yield* resolveBotExecutionEligibility(
      sql,
      recipient.effectiveBotId,
      localMachineId,
      { authorityConfirmed: targetEligibility.eligible },
    );
    const targetEpoch = resolved.activeEpoch;
    if (resolved.eligible) {
      if (resolved.executionLocation === "remote_via_home" && localMachineId !== undefined) {
        const sourceHomeMachineId = yield* readBotHomeMachineId(sql, sourceBotId);
        if (sourceHomeMachineId !== null && sourceHomeMachineId !== localMachineId) {
          return {
            state: "defer" as const,
            code: "target_not_coordinator",
            message: "Source bot does not share this Home; waiting for its coordinator.",
          };
        }
      }
      return { state: "ready" as const, targetEpoch };
    }
    switch (resolved.reason) {
      case "bot_paused":
        return {
          state: "defer" as const,
          code: "target_bot_paused",
          message: "Target bot is paused; waiting to resume.",
        };
      case "coordinator_paused_switching":
      case "coordinator_recovering":
        return {
          state: "defer" as const,
          code: "target_coordinator_switching",
          message: "Target bot is switching machines; waiting for the switch to finish.",
        };
      case "coordinator_other_machine":
      case "coordinator_not_active":
        return {
          state: "defer" as const,
          code: "target_not_coordinator",
          message: "Target bot is not coordinated by this machine; waiting for its coordinator.",
        };
      case "coordinator_authority_unconfirmed":
        return {
          state: "defer" as const,
          code: "target_coordinator_authority_unconfirmed",
          message: "Target bot's Home authority could not be confirmed; waiting to resume.",
        };
      case "bot_archived":
        return {
          state: "skip_terminal" as const,
          code: "target_bot_archived",
          message: "Target bot is archived; the run was skipped.",
        };
      case "bot_missing":
      case "bot_not_active":
        return {
          state: "skip_terminal" as const,
          code: "target_bot_not_active",
          message: "Target bot is not active; the run was skipped.",
        };
    }
  },
);

type RecipientCheckFailure =
  | { readonly state: "defer"; readonly code: string; readonly message: string }
  | { readonly state: "skip_terminal"; readonly code: string; readonly message: string };

/** Applies a recipient eligibility failure to an existing run and archives ended waits. */
const applyRecipientFailure = Effect.fn("BotAutomationService.applyRecipientFailure")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly automation: Pick<BotRepository.AutomationRecord, "automationId" | "kind" | "config">;
    readonly runId: string;
    readonly check: RecipientCheckFailure;
    readonly nowIso: string;
  },
) {
  if (input.check.state === "defer") {
    return yield* markRunDeferredPending(
      sql,
      input.runId,
      input.check.code,
      input.check.message,
      input.nowIso,
    );
  }
  const skipped = yield* markRunTerminal(
    sql,
    input.runId,
    "skipped_closed",
    input.check.code,
    input.check.message,
    input.nowIso,
  );
  if (isWaitAutomation(input.automation)) {
    yield* archiveWaitAutomation(sql, input.automation.automationId, input.nowIso);
  }
  return skipped;
});

/**
 * A bot's paused window has two ends that matter for scheduling: the wall-clock resume time
 * recorded by the `bots` status trigger, and the furthest `tick(nowMillis)` this machine saw the
 * bot paused. The second closes the gap where the trigger's `updated_at` is earlier than the
 * paused window a tick already observed with a simulated, future or skewed clock.
 */
interface BotResumeBoundary {
  readonly resumeFloorMs: number | null;
  readonly pausedThroughMs: number | null;
}

const getBotResumeBoundary = Effect.fn("BotAutomationService.getBotResumeBoundary")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const pauseRows = yield* sql<{ readonly resumed_at: string | null }>`
    SELECT resumed_at FROM bot_automation_bot_pauses WHERE bot_id = ${botId} LIMIT 1
  `;
  const watermarkRows = yield* sql<{ readonly paused_watermark_ms: number | null }>`
    SELECT paused_watermark_ms FROM bot_automation_bot_pause_watermarks
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  const watermark = Number(watermarkRows[0]?.paused_watermark_ms);
  return {
    resumeFloorMs: millisFromIso(pauseRows[0]?.resumed_at),
    pausedThroughMs: Number.isFinite(watermark) ? watermark : null,
  } satisfies BotResumeBoundary;
});

/** Occurrences strictly before a resume are missed; occurrences inside an observed pause never run. */
const isBeforeResumeBoundary = (scheduledMs: number, boundary: BotResumeBoundary): boolean =>
  (boundary.resumeFloorMs !== null && scheduledMs < boundary.resumeFloorMs) ||
  (boundary.pausedThroughMs !== null && scheduledMs <= boundary.pausedThroughMs);

const recordBotPauseWatermark = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  nowMillis: number,
  nowIso: string,
) {
  yield* sql`
    INSERT INTO bot_automation_bot_pause_watermarks (bot_id, paused_watermark_ms, updated_at)
    VALUES (${botId}, ${nowMillis}, ${nowIso})
    ON CONFLICT(bot_id) DO UPDATE SET
      paused_watermark_ms = excluded.paused_watermark_ms,
      updated_at = excluded.updated_at
    WHERE excluded.paused_watermark_ms >
      bot_automation_bot_pause_watermarks.paused_watermark_ms
  `;
});

const isConnectorPairedSql = Effect.fn("BotAutomationService.isConnectorPaired")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  platform: string,
) {
  const rows = yield* sql<{ readonly account_id: string }>`
    SELECT account_id FROM connector_accounts
    WHERE bot_id = ${botId} AND platform = ${platform} AND status = 'paired'
    LIMIT 1
  `;
  return rows.length > 0;
});

const missingConnectorPlatformSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  automation: Pick<
    BotRepository.AutomationRecord,
    "botId" | "automationId" | "eventSource" | "config"
  >,
) {
  const platform = automationConnectorPlatform({
    automationId: automation.automationId,
    botId: automation.botId,
    eventSource: automation.eventSource,
    config: automation.config,
  });
  if (platform === undefined) return undefined;
  const paired = yield* isConnectorPairedSql(sql, automation.botId, platform);
  return paired ? undefined : platform;
});

interface ProactiveSettingsRow {
  readonly bot_id: string;
  readonly look_around_json: string | null;
  readonly tidy_up_json: string | null;
  readonly updated_at: string;
}

const rowToProactiveSettings = (row: ProactiveSettingsRow): BotProactiveSettingsRecord => ({
  botId: row.bot_id,
  lookAround: parseLookAroundSetting(row.look_around_json),
  tidyUp: parseTidyUpSetting(row.tidy_up_json),
  updatedAt: row.updated_at,
});

/** The revision a client can offer one-step undo for: the newest changed tidy-up's result. */
const readLastTidyRevisionId = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const rows = yield* sql<RunRow>`
    SELECT * FROM bot_automation_runs
    WHERE bot_id = ${botId} AND trigger = 'tidy-up'
    ORDER BY rowid DESC
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) return null;
  const context = parseJsonObject(row.context_json);
  // The newest undo run clears it, and an unchanged run never offers an undo.
  if (context.kind !== "tidy-up") return null;
  if (context.unchanged === true || context.changed === false) return null;
  const revision =
    typeof context.revision === "number" ? context.revision : Number(context.revision);
  return Number.isInteger(revision) && revision > 0 ? revision : null;
});

const getProactiveSettingsSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const rows = yield* sql<ProactiveSettingsRow>`
    SELECT * FROM bot_proactive_settings WHERE bot_id = ${botId} LIMIT 1
  `;
  return rows[0] === undefined ? null : rowToProactiveSettings(rows[0]);
});

/** The record a Bot with no saved row reads: the same defaults the editors start from. */
const defaultProactiveSettings = (
  botId: string,
  lastTidyRevisionId: number | null,
): BotProactiveSettingsRecord => ({
  botId,
  // `ws.ts` maps these to the same "0 9 * * *" and "0 3 * * *" schedules a null read produced.
  lookAround: { on: false, focus: "" },
  tidyUp: { on: false, at: "03:00" },
  lastTidyRevisionId,
  updatedAt: null,
});

const getLookState = Effect.fn("BotAutomationService.getLookState")(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  kind: "look-around" | "tidy-up",
) {
  const rows = yield* sql<LookStateRow>`
    SELECT * FROM bot_look_around_state
    WHERE bot_id = ${botId} AND kind = ${kind}
    LIMIT 1
  `;
  return rows[0] === undefined ? null : rowToLookState(rows[0]);
});

const upsertLookState = Effect.fn("BotAutomationService.upsertLookState")(function* (
  sql: SqlClient.SqlClient,
  state: BotLookAroundStateRecord,
) {
  yield* sql`
    INSERT INTO bot_look_around_state (
      bot_id,
      kind,
      consecutive_failures,
      suppressed,
      disabled,
      disabled_reason,
      last_outcome,
      last_error,
      last_run_id,
      last_looked_at,
      next_due_at,
      usage_limited_until,
      updated_at
    ) VALUES (
      ${state.botId},
      ${state.kind},
      ${state.consecutiveFailures},
      ${state.suppressed ? 1 : 0},
      ${state.disabled ? 1 : 0},
      ${state.disabledReason},
      ${state.lastOutcome},
      ${state.lastError},
      ${state.lastRunId},
      ${state.lastLookedAt},
      ${state.nextDueAt},
      ${state.usageLimitedUntil},
      ${state.updatedAt}
    )
    ON CONFLICT(bot_id, kind) DO UPDATE SET
      consecutive_failures = excluded.consecutive_failures,
      suppressed = excluded.suppressed,
      disabled = excluded.disabled,
      disabled_reason = excluded.disabled_reason,
      last_outcome = excluded.last_outcome,
      last_error = excluded.last_error,
      last_run_id = excluded.last_run_id,
      last_looked_at = excluded.last_looked_at,
      next_due_at = excluded.next_due_at,
      usage_limited_until = excluded.usage_limited_until,
      updated_at = excluded.updated_at
  `;
  return state;
});

const insertSuggestion = Effect.fn("BotAutomationService.insertSuggestion")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly suggestionId?: string | undefined;
    readonly botId: string;
    readonly runId: string | null;
    readonly title: string;
    readonly why: string;
    readonly ask: string;
    readonly link?: string | undefined;
    readonly source?: string | undefined;
    readonly createdAt: string;
  },
) {
  const suggestionId = input.suggestionId ?? newId("suggestion");
  const rows = yield* sql<SuggestionRow>`
    INSERT INTO bot_automation_suggestions (
      suggestion_id,
      bot_id,
      run_id,
      title,
      why,
      ask,
      link,
      source,
      status,
      created_at,
      resolved_at
    ) VALUES (
      ${suggestionId},
      ${input.botId},
      ${input.runId},
      ${input.title},
      ${input.why},
      ${input.ask},
      ${input.link ?? null},
      ${input.source ?? null},
      'open',
      ${input.createdAt},
      NULL
    )
    ON CONFLICT(suggestion_id) DO NOTHING
    RETURNING *
  `;
  const inserted = rows[0];
  if (inserted !== undefined) {
    return rowToSuggestion(inserted);
  }
  const existing = yield* sql<SuggestionRow>`
    SELECT * FROM bot_automation_suggestions WHERE suggestion_id = ${suggestionId} LIMIT 1
  `;
  const row = existing[0];
  if (row === undefined) {
    return yield* Effect.die(new Error("Automation suggestion was neither inserted nor found."));
  }
  return rowToSuggestion(row);
});

const memoryDiff = (before: string | null, after: string): string => {
  const oldLines = before === null ? [] : before.split("\n");
  const newLines = after.split("\n");
  const rows = oldLines.length;
  const columns = newLines.length;
  const lcs: Array<Array<number>> = Array.from({ length: rows + 1 }, () =>
    Array.from({ length: columns + 1 }, () => 0),
  );
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      const current = lcs[i];
      const next = lcs[i + 1];
      if (current === undefined || next === undefined) {
        continue;
      }
      const oldLine = oldLines[i];
      const newLine = newLines[j];
      current[j] =
        oldLine === newLine ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, current[j + 1] ?? 0);
    }
  }
  const diff: string[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    if (oldLines[i] === newLines[j]) {
      diff.push(` ${oldLines[i] ?? ""}`);
      i += 1;
      j += 1;
    } else if ((lcs[i + 1]?.[j] ?? 0) >= (lcs[i]?.[j + 1] ?? 0)) {
      diff.push(`-${oldLines[i] ?? ""}`);
      i += 1;
    } else {
      diff.push(`+${newLines[j] ?? ""}`);
      j += 1;
    }
  }
  while (i < rows) {
    diff.push(`-${oldLines[i] ?? ""}`);
    i += 1;
  }
  while (j < columns) {
    diff.push(`+${newLines[j] ?? ""}`);
    j += 1;
  }
  return diff.join("\n");
};

const mapChatTarget = (chat: BotRepository.ChatRecord): BotChatTarget => {
  const kind: BotChatTarget["kind"] =
    chat.kind === "external" ? "user-named" : chat.kind === "group" ? "group-member" : chat.kind;
  const open = chat.status === "open";
  const metadataSessionId =
    typeof chat.metadata.sessionId === "string" && chat.metadata.sessionId.length > 0
      ? chat.metadata.sessionId
      : null;
  return {
    id: chat.chatId,
    kind,
    open,
    sessionId: open ? (metadataSessionId ?? chat.chatId) : null,
    title: chat.title,
    ...(chat.kind === "group"
      ? {
          memberActive: chat.metadata.memberActive !== false && chat.metadata.leftAt === undefined,
        }
      : {}),
  };
};

const toCardRunStatus = (status: BotAutomationRunStatus): AutomationCardRunStatus => {
  switch (status) {
    case "pending":
    case "dispatching":
    case "dispatched":
    case "completed":
    case "skipped_precheck":
    case "skipped_missed":
    case "skipped_unavailable":
    case "skipped_needs_interactive_auth":
    case "dispatch_failed":
    case "failed":
      return "dispatch_failed";
    case "frozen_unknown":
      return "dispatch_failed";
    case "skipped_expired":
    case "skipped_closed":
    case "skipped_declined":
    case "skipped_duplicate":
    case "skipped_quota":
    case "skipped_sleep":
    case "coalesced":
    case "cancelled":
      return status === "skipped_expired" ? "skipped_missed" : "skipped_unavailable";
  }
};

const isCardFailedStatus = (status: BotAutomationRunStatus): boolean =>
  status === "dispatch_failed" || status === "failed" || status === "frozen_unknown";

const isInFlightStatus = (status: BotAutomationRunStatus): boolean =>
  status === "pending" || status === "dispatching" || status === "dispatched";

const BUILTIN_LOOK_AROUND_PREFIX = "look-around:";
const BUILTIN_TIDY_UP_PREFIX = "tidy-up:";

const lookAroundAutomationId = (botId: string): string => `${BUILTIN_LOOK_AROUND_PREFIX}${botId}`;
const tidyUpAutomationId = (botId: string): string => `${BUILTIN_TIDY_UP_PREFIX}${botId}`;

export class BotAutomationService extends Context.Service<
  BotAutomationService,
  {
    readonly registerWithScheduler: (name?: string) => Effect.Effect<void, never, Scope.Scope>;
    readonly tick: (
      nowMillis: number,
      options?: TickOptions | undefined,
    ) => Effect.Effect<ReadonlyArray<BotAutomationRunRecord>, BotAutomationServiceError>;
    readonly saveAutomation: (
      input: SaveAutomationInput,
    ) => Effect.Effect<BotRepository.AutomationRecord, BotAutomationServiceError>;
    readonly listAutomations: (
      botId: string,
    ) => Effect.Effect<ReadonlyArray<BotRepository.AutomationRecord>, BotAutomationServiceError>;
    readonly saveProactiveSettings: (
      botId: string,
      input: SaveProactiveSettingsInput,
    ) => Effect.Effect<BotProactiveSettingsRecord, BotAutomationServiceError>;
    readonly getProactiveSettings: (
      botId: string,
    ) => Effect.Effect<BotProactiveSettingsRecord | null, BotAutomationServiceError>;
    readonly deliverPrWatchEvent: (
      input: PrWatchAutomationEventInput,
    ) => Effect.Effect<PrWatchAutomationDeliveryResult, BotAutomationServiceError>;
    readonly deleteAutomation: (
      automationId: string,
      options?: BotAutomationPrecondition | undefined,
    ) => Effect.Effect<boolean, BotAutomationServiceError>;
    readonly setAutomationEnabled: (
      automationId: string,
      enabled: boolean,
      options?: BotAutomationPrecondition | undefined,
    ) => Effect.Effect<BotRepository.AutomationRecord, BotAutomationServiceError>;
    readonly pauseAutomation: (
      automationId: string,
      options?: BotAutomationPrecondition | undefined,
    ) => Effect.Effect<BotRepository.AutomationRecord, BotAutomationServiceError>;
    readonly resumeAutomation: (
      automationId: string,
      options?: BotAutomationPrecondition | undefined,
    ) => Effect.Effect<BotRepository.AutomationRecord, BotAutomationServiceError>;
    readonly runNow: (
      automationId: string,
      options?: RunNowOptions | undefined,
    ) => Effect.Effect<BotAutomationRunRecord, BotAutomationServiceError>;
    readonly completeRun: (
      runId: string,
      input?: {
        readonly resultNote?: string | null | undefined;
        readonly delivered?: boolean | undefined;
        readonly quiet?: boolean | undefined;
        readonly executionStatus?: "completed" | "quiet" | undefined;
        readonly nativeThreadId?: string | null | undefined;
        readonly nativeRunId?: string | null | undefined;
      },
    ) => Effect.Effect<BotAutomationRunRecord, BotAutomationServiceError>;
    readonly failDispatchedRun: (
      runId: string,
      input: {
        readonly errorCode: string;
        readonly errorMessage: string;
        readonly executionStatus?: "failed" | "cancelled" | undefined;
      },
    ) => Effect.Effect<BotAutomationRunRecord, BotAutomationServiceError>;
    readonly cancelRun: (
      runId: string,
      options?: BotAutomationPrecondition | undefined,
    ) => Effect.Effect<BotAutomationRunRecord, BotAutomationServiceError>;
    readonly listRuns: (
      filter?: ListRunsFilter | string | undefined,
    ) => Effect.Effect<ReadonlyArray<BotAutomationRunRecord>, BotAutomationServiceError>;
    readonly recordExternalEvent: (
      automationId: string,
      input: ExternalEventInput,
      options?: BotAutomationPrecondition | undefined,
    ) => Effect.Effect<RecordExternalEventResult, BotAutomationServiceError>;
    readonly getHomepageCard: (
      bot: HomepageCardBot,
      nowMillis?: number | undefined,
    ) => Effect.Effect<BotHomepageCardView, BotAutomationServiceError>;
    readonly closeWait: (
      automationId: string,
      reason: WaitEndReason,
      options?: BotAutomationPrecondition | undefined,
    ) => Effect.Effect<BotAutomationRunRecord, BotAutomationServiceError>;
    readonly recordLookAroundOutcome: (
      botId: string,
      input: LookAroundOutcomeInput,
    ) => Effect.Effect<LookAroundOutcomeResult, BotAutomationServiceError>;
    readonly recordSuggestionFromTool: (
      botId: string,
      input: RecordSuggestionInput,
    ) => Effect.Effect<RecordSuggestionResult, BotAutomationServiceError>;
    readonly runLookAroundNow: (
      botId: string,
      options?: RunLookAroundOptions | undefined,
    ) => Effect.Effect<RunLookAroundResult, BotAutomationServiceError>;
    readonly listSuggestions: (
      botId: string,
      status?: SuggestionStatus | undefined,
    ) => Effect.Effect<ReadonlyArray<BotAutomationSuggestionRecord>, BotAutomationServiceError>;
    readonly acceptSuggestion: (
      suggestionId: string,
    ) => Effect.Effect<BotAutomationSuggestionRecord, BotAutomationServiceError>;
    readonly dismissSuggestion: (
      suggestionId: string,
    ) => Effect.Effect<BotAutomationSuggestionRecord, BotAutomationServiceError>;
    readonly checkLookAroundTool: (
      toolName: string,
      input: unknown,
    ) => Effect.Effect<LookAroundToolDecision>;
    readonly runTidyUp: (
      botId: string,
      input?: TidyUpInput | undefined,
    ) => Effect.Effect<TidyUpResult, BotAutomationServiceError>;
    readonly undoTidyUp: (
      botId: string,
      revision: number,
      options?: TidyUpUndoOptions | undefined,
    ) => Effect.Effect<TidyUpUndoResult, BotAutomationServiceError>;
    readonly linkConnectorAccount: (
      input: LinkConnectorInput,
    ) => Effect.Effect<void, BotAutomationServiceError>;
    readonly disconnectConnectorAccount: (
      botId: string,
      platform: string,
    ) => Effect.Effect<void, BotAutomationServiceError>;
  }
>()("t3/bots/automations/BotAutomationService") {}

const DEFAULT_LOOK_STATE = {
  consecutiveFailures: 0,
  suppressed: false,
  disabled: false,
  disabledReason: null,
  lastOutcome: null,
  lastError: null,
  lastRunId: null,
  lastLookedAt: null,
  nextDueAt: null,
  usageLimitedUntil: null,
} as const;

export const layerWithOptions = (
  options: BotAutomationServiceOptions = {},
): Layer.Layer<
  BotAutomationService,
  never,
  BotRepository.BotRepository | BotPersistence.BotDatabase | Scheduler.Scheduler
> =>
  Layer.effect(
    BotAutomationService,
    Effect.gen(function* () {
      const repository = yield* BotRepository.BotRepository;
      const database = yield* BotPersistence.BotDatabase;
      const scheduler = yield* Scheduler.Scheduler;
      const environmentOption = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
      const environmentMachineId = Option.isSome(environmentOption)
        ? String(yield* environmentOption.value.getEnvironmentId)
        : undefined;
      const configuredMachineId = options.localMachineId?.trim();
      const localMachineId =
        configuredMachineId !== undefined && configuredMachineId.length > 0
          ? configuredMachineId
          : environmentMachineId;

      const withSql = <A, E>(
        effect: Effect.Effect<A, E, SqlClient.SqlClient>,
      ): Effect.Effect<
        A,
        | E
        | SqlError.SqlError
        | BotPersistence.BotDatabaseError
        | BotPersistence.BotDatabaseDisabledError
      > => database.transaction(effect);

      yield* withSql(
        Effect.flatMap(SqlClient.SqlClient, (sql) => initBotAutomationSchema(sql)),
      ).pipe(Effect.orDie);

      // Tidy-up writes authoritative memory, so the read-only snapshot store must see the same
      // bytes or a later export and backup would miss them. Captured here, resolved again per
      // call so a runtime that builds this service before the snapshot layer still finds it.
      const injectedSnapshot = yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot);
      // Due PR watches expire on the same production tick; absent in isolated module tests.
      const injectedPrWatchBridge = yield* Effect.serviceOption(BotPrWatchBridge.BotPrWatchBridge);
      // Maintenance gate pauses scheduler-driven ticks during restores; absent in module tests.
      const maintenanceGateAtMake = yield* Effect.serviceOption(
        BotMaintenanceGate.BotMaintenanceGate,
      );

      const syncHomeFile = Effect.fn("BotAutomationService.syncHomeFile")(function* (
        botId: string,
        path: string,
        content: string,
      ) {
        const snapshot =
          Option.getOrUndefined(injectedSnapshot) ??
          Option.getOrUndefined(yield* Effect.serviceOption(BotHomeSnapshot.BotHomeSnapshot));
        if (snapshot === undefined) return;
        yield* snapshot.syncFile(botId, path, content).pipe(
          Effect.mapError(
            (cause) =>
              new BotRepository.BotRepositoryStorageError({
                operation: "syncHomeFile",
                cause,
              }),
          ),
        );
      });

      /**
       * Home memory writes must happen on the Home machine. Judging at the operation's entry keeps
       * a tidy-up or its undo from doing half its work before failing; the repository write itself
       * stays the last line of defense.
       */
      const assertLocalHomeWriterFor = Effect.fnUntraced(function* (
        operation: string,
        botId: string,
      ) {
        yield* database.transaction(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            assertLocalHomeWriter(sql, {
              botId,
              localMachineId: localMachineId ?? null,
              operation,
            }),
          ),
        );
      });

      const demoteLocalSchedulesForBot = Effect.fnUntraced(function* (botId: string) {
        const nowIso = isoFromMillis(yield* nowMillisEffect);
        yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE automations
              SET enabled = 0,
                status = 'paused',
                updated_at = ${nowIso}
              WHERE bot_id = ${botId}
                AND enabled = 1
                AND status = 'active'
            `;
            const proactiveRows = yield* sql<{
              readonly look_around_json: string | null;
              readonly tidy_up_json: string | null;
            }>`
              SELECT look_around_json, tidy_up_json
              FROM bot_proactive_settings
              WHERE bot_id = ${botId}
              LIMIT 1
            `;
            const row = proactiveRows[0];
            if (row === undefined) return;
            const pause = (raw: string | null): string | null => {
              if (raw === null) return null;
              const parsed = parseJsonObject(raw);
              if (parsed["on"] !== true) return raw;
              return serializeJson({ ...parsed, on: false });
            };
            const nextLook = pause(row.look_around_json);
            const nextTidy = pause(row.tidy_up_json);
            if (nextLook === row.look_around_json && nextTidy === row.tidy_up_json) return;
            yield* sql`
              UPDATE bot_proactive_settings
              SET look_around_json = ${nextLook},
                tidy_up_json = ${nextTidy},
                updated_at = ${nowIso}
              WHERE bot_id = ${botId}
            `;
          }),
        ).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("Bot local schedules could not be demoted", { botId, cause }),
          ),
        );
      });

      const confirmHomeAuthority = Effect.fnUntraced(function* (
        botId: string,
        authority: BotExecutionAuthority,
      ) {
        if (authority.switchId.length === 0) {
          return {
            confirmed: false as const,
            reason: `bot ${botId} has no switch authorizing its coordinator lease`,
            code: "coordinator_not_active",
          } satisfies BotHomeAuthorityConfirmation;
        }
        const confirm = options.confirmHomeAuthority;
        if (confirm === undefined) {
          return {
            confirmed: false as const,
            reason: `bot ${botId} cannot confirm its Home authority on ${authority.homeMachineId}`,
            code: "coordinator_unconfirmed",
          } satisfies BotHomeAuthorityConfirmation;
        }
        const result = yield* confirm({
          botId,
          homeMachineId: authority.homeMachineId,
          expectedEpoch: authority.expectedEpoch,
          switchId: authority.switchId,
        });
        if (!result.confirmed) {
          const reason = result.reason.toLowerCase();
          const epochAdvanced =
            result.code === "coordinator_not_active" ||
            result.code === "bot_not_active" ||
            reason.includes("not active") ||
            reason.includes("epoch");
          if (epochAdvanced) {
            yield* demoteLocalSchedulesForBot(botId);
            yield* Effect.logWarning(
              "Bot local schedules were demoted after Home authority changed",
              {
                botId,
                homeMachineId: authority.homeMachineId,
                expectedEpoch: authority.expectedEpoch,
                reason: result.reason,
              },
            );
          }
        }
        return result;
      });

      const confirmEligibility = Effect.fnUntraced(function* (
        botId: string,
        eligibility: BotExecutionEligibility,
      ) {
        if (!eligibility.eligible || eligibility.authority === null) {
          return eligibility;
        }
        const confirmation = yield* confirmHomeAuthority(botId, eligibility.authority);
        if (confirmation.confirmed) {
          return eligibility;
        }
        return {
          eligible: false,
          reason: "coordinator_authority_unconfirmed",
          activeEpoch: eligibility.activeEpoch,
        } satisfies BotExecutionEligibility;
      });

      const getEligibility = Effect.fnUntraced(function* (botId: string) {
        const raw = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            inspectBotExecutionEligibility(sql, botId, localMachineId),
          ),
        );
        return yield* confirmEligibility(botId, raw);
      });

      const assertExpectedEpoch = Effect.fnUntraced(function* (
        botId: string,
        expectedEpoch: number | undefined,
      ) {
        if (expectedEpoch === undefined) {
          return;
        }
        const eligibility = yield* getEligibility(botId);
        if (eligibility.reason === "bot_missing") {
          return yield* new BotRepository.BotNotFoundError({ entity: "bot", id: botId });
        }
        if (eligibility.activeEpoch !== expectedEpoch) {
          return yield* new BotAutomationOwnershipError({
            botId,
            expectedEpoch,
            activeEpoch: eligibility.activeEpoch,
          });
        }
      });

      const assertAutomationOwnership = Effect.fnUntraced(function* (
        automation: BotRepository.AutomationRecord,
        expectedEpoch: number | undefined,
      ) {
        if (expectedEpoch === undefined) {
          return;
        }
        const eligibility = yield* getEligibility(automation.botId);
        if (eligibility.reason === "bot_missing") {
          return yield* new BotRepository.BotNotFoundError({
            entity: "bot",
            id: automation.botId,
          });
        }
        if (eligibility.activeEpoch !== expectedEpoch) {
          return yield* new BotAutomationOwnershipError({
            botId: automation.botId,
            automationId: automation.automationId,
            expectedEpoch,
            activeEpoch: eligibility.activeEpoch,
          });
        }
      });

      const requireExecutableBot = Effect.fnUntraced(function* (
        botId: string,
        automationId: string | undefined,
        expectedEpoch: number | undefined,
      ) {
        const eligibility = yield* getEligibility(botId);
        if (eligibility.reason === "bot_missing") {
          return yield* new BotRepository.BotNotFoundError({ entity: "bot", id: botId });
        }
        if (expectedEpoch !== undefined && eligibility.activeEpoch !== expectedEpoch) {
          return yield* new BotAutomationOwnershipError({
            botId,
            ...(automationId === undefined ? {} : { automationId }),
            expectedEpoch,
            activeEpoch: eligibility.activeEpoch,
          });
        }
        if (!eligibility.eligible) {
          return yield* new BotRepository.BotConflictError({
            entity: "bot",
            id: botId,
            reason:
              eligibility.reason === "bot_paused"
                ? "the bot is paused and cannot run automations"
                : eligibility.reason === "bot_archived"
                  ? "the bot is archived and cannot run automations"
                  : eligibility.reason === "coordinator_paused_switching"
                    ? "the bot coordinator is switching machines"
                    : eligibility.reason === "coordinator_recovering"
                      ? "the bot coordinator is recovering on its target machine"
                      : eligibility.reason === "coordinator_other_machine"
                        ? "the bot is coordinated by another machine"
                        : eligibility.reason === "coordinator_authority_unconfirmed"
                          ? "the bot's Home authority could not be confirmed (coordinator_authority_unconfirmed)"
                          : "the bot coordinator is not active",
          });
        }
        return eligibility;
      });

      const rememberItemEnded = Effect.fnUntraced(function* (
        itemId: string | null | undefined,
        body: string,
      ) {
        if (itemId === null || itemId === undefined || itemId.length === 0) {
          return;
        }
        yield* repository
          .addItemComment({
            itemId,
            authorKind: "system",
            body,
          })
          .pipe(
            Effect.catchTags({
              BotNotFoundError: () => Effect.void,
              BotValidationError: () => Effect.void,
            }),
          );
      });

      const dispatchPendingRun = Effect.fn("BotAutomationService.dispatchPendingRun")(function* (
        automation: BotRepository.AutomationRecord,
        runId: string,
        nowMillis: number,
      ) {
        const nowIso = isoFromMillis(nowMillis);
        const preEligibility = yield* getEligibility(automation.botId);
        const claimed = yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const currentRows = yield* getRunRow(sql, runId);
            const current = currentRows[0];
            if (current === undefined || current.status !== "pending") {
              return {
                claimed: false as const,
                run: current === undefined ? null : rowToRun(current),
              };
            }
            const currentRun = rowToRun(current);
            const recipient = yield* resolveEffectiveRecipient(sql, automation);
            const reassignedWait =
              recipient.kind === "bot" &&
              recipient.reassigned &&
              currentRun.trigger === "wait" &&
              isWaitAutomation(automation);
            const eligibility = yield* resolveBotExecutionEligibility(
              sql,
              automation.botId,
              localMachineId,
              { authorityConfirmed: preEligibility.eligible },
            );
            if (eligibility.reason === "bot_missing") {
              const failed = yield* markRunTerminal(
                sql,
                runId,
                "skipped_closed",
                "bot_not_active",
                "The bot no longer exists, so the run was skipped.",
                nowIso,
              );
              if (reassignedWait) {
                yield* archiveWaitAutomation(sql, automation.automationId, nowIso);
              }
              return { claimed: false as const, run: failed ?? currentRun };
            }
            if (!eligibility.eligible) {
              if (eligibility.reason === "coordinator_authority_unconfirmed") {
                const failed = yield* markRunTerminal(
                  sql,
                  runId,
                  "skipped_closed",
                  "coordinator_authority_unconfirmed",
                  "The bot's Home authority could not be confirmed, so the run was skipped.",
                  nowIso,
                );
                return { claimed: false as const, run: failed ?? currentRun };
              }
              if (reassignedWait && eligibility.reason === "bot_paused") {
                const deferred = yield* markRunDeferredPending(
                  sql,
                  runId,
                  "source_bot_paused",
                  "Source bot is paused; the reassigned wait will fire when it resumes.",
                  nowIso,
                );
                return { claimed: false as const, run: deferred ?? currentRun };
              }
              if (
                eligibility.reason === "bot_paused" ||
                eligibility.reason === "bot_archived" ||
                eligibility.reason === "bot_not_active"
              ) {
                const failed = yield* markRunTerminal(
                  sql,
                  runId,
                  "skipped_closed",
                  "bot_not_active",
                  "The bot is not active, so the run was skipped.",
                  nowIso,
                );
                if (reassignedWait) {
                  yield* archiveWaitAutomation(sql, automation.automationId, nowIso);
                }
                return { claimed: false as const, run: failed ?? currentRun };
              }
              return { claimed: false as const, run: currentRun };
            }
            if (eligibility.activeEpoch !== currentRun.epoch) {
              const failed = yield* markRunTerminal(
                sql,
                runId,
                "skipped_closed",
                "stale_epoch",
                "The bot's execution epoch changed before this run started.",
                nowIso,
              );
              return { claimed: false as const, run: failed ?? currentRun };
            }
            let targetEpoch: number | undefined;
            if (recipient.kind === "bot" && recipient.reassigned) {
              const check = yield* checkRecipientEligibility(
                sql,
                automation.botId,
                recipient,
                getEligibility,
                localMachineId,
              );
              if (check.state === "defer" || check.state === "skip_terminal") {
                const updated = yield* applyRecipientFailure(sql, {
                  automation,
                  runId,
                  check,
                  nowIso,
                });
                return { claimed: false as const, run: updated ?? currentRun };
              }
              targetEpoch = check.targetEpoch;
            }
            const deferredWait = isDeferredWaitRun(currentRun, automation);
            if (currentRun.trigger !== "manual" && !deferredWait) {
              const floorMs = automationResumeFloorMs(readConfig(automation.config));
              const boundary = yield* getBotResumeBoundary(sql, automation.botId);
              const scheduledMs =
                millisFromIso(currentRun.scheduledFor) ??
                millisFromIso(currentRun.createdAt) ??
                nowMillis;
              if (
                (floorMs !== undefined && scheduledMs < floorMs) ||
                (!reassignedWait && isBeforeResumeBoundary(scheduledMs, boundary))
              ) {
                const failed = yield* markRunTerminal(
                  sql,
                  runId,
                  "skipped_missed",
                  "before_resume_floor",
                  "The run was scheduled before the pause/resume boundary.",
                  nowIso,
                );
                return { claimed: false as const, run: failed ?? currentRun };
              }
            }
            const missingPlatform = yield* missingConnectorPlatformSql(sql, automation);
            if (missingPlatform !== undefined) {
              const skipped = yield* markRunTerminal(
                sql,
                runId,
                "skipped_precheck",
                "connector_missing",
                `The ${missingPlatform} connector is not connected, so the run was skipped.`,
                nowIso,
              );
              return { claimed: false as const, run: skipped ?? currentRun };
            }
            const next = yield* markRunDispatching(sql, runId, eligibility.activeEpoch, nowIso);
            return next === null
              ? { claimed: false as const, run: currentRun }
              : { claimed: true as const, run: next, recipient, targetEpoch };
          }),
        );
        if (!claimed.claimed) {
          if (claimed.run !== null) {
            return claimed.run;
          }
          return yield* new BotRepository.BotNotFoundError({ entity: "automation", id: runId });
        }
        const run = claimed.run;
        if (run === null) {
          return yield* new BotRepository.BotNotFoundError({ entity: "automation", id: runId });
        }
        const recipient = claimed.recipient;
        const capturedTargetEpoch = claimed.targetEpoch;
        const reassignedWait =
          recipient.kind === "bot" &&
          recipient.reassigned &&
          run.trigger === "wait" &&
          isWaitAutomation(automation);
        const recheckDispatchEligibility = Effect.fnUntraced(function* (
          runEpoch: number,
          errorNowIso: string,
        ) {
          const confirmed = yield* getEligibility(automation.botId);
          return yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const eligibility = yield* resolveBotExecutionEligibility(
                sql,
                automation.botId,
                localMachineId,
                { authorityConfirmed: confirmed.eligible },
              );
              if (eligibility.eligible && eligibility.activeEpoch === runEpoch) {
                return { ok: true as const, epoch: eligibility.activeEpoch };
              }
              if (reassignedWait && !eligibility.eligible && eligibility.reason === "bot_paused") {
                const deferred = yield* markRunDeferredPending(
                  sql,
                  runId,
                  "source_bot_paused",
                  "Source bot is paused; the reassigned wait will fire when it resumes.",
                  errorNowIso,
                );
                return { ok: false as const, run: deferred };
              }
              const code = eligibility.eligible ? "stale_epoch" : eligibility.reason;
              const message = eligibility.eligible
                ? "The bot's execution epoch changed before this run started."
                : eligibility.reason === "bot_paused" ||
                    eligibility.reason === "bot_archived" ||
                    eligibility.reason === "bot_not_active" ||
                    eligibility.reason === "bot_missing"
                  ? "The bot is not active, so the run was skipped."
                  : eligibility.reason === "coordinator_authority_unconfirmed"
                    ? "The bot's Home authority could not be confirmed, so the run was skipped."
                    : "The bot coordinator is no longer active on this machine.";
              const updated = yield* markRunTerminal(
                sql,
                runId,
                "skipped_closed",
                code,
                message,
                errorNowIso,
              );
              if (
                reassignedWait &&
                !eligibility.eligible &&
                (eligibility.reason === "bot_archived" ||
                  eligibility.reason === "bot_missing" ||
                  eligibility.reason === "bot_not_active")
              ) {
                yield* archiveWaitAutomation(sql, automation.automationId, errorNowIso);
              }
              return { ok: false as const, run: updated };
            }),
          );
        });
        const initialEligibility = yield* recheckDispatchEligibility(run.epoch, nowIso);
        if (!initialEligibility.ok) {
          return initialEligibility.run ?? run;
        }
        const eventRouting = readEventRouting(run.context);
        const config = applyEventRouting(readConfig(automation.config), eventRouting);
        const routedAutomation =
          eventRouting === undefined
            ? automation
            : {
                ...automation,
                config: applyEventRouting(readConfig(automation.config), eventRouting),
              };
        const recheckRecipient = Effect.fnUntraced(function* (errorNowIso: string) {
          return yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const fresh = yield* resolveEffectiveRecipient(sql, automation);
              if (fresh.kind !== recipient.kind) {
                const reverted = yield* markRunDeferredPending(
                  sql,
                  runId,
                  "stale_reassignment_recipient",
                  "The item's recipient changed before dispatch.",
                  errorNowIso,
                );
                return { ok: false as const, run: reverted };
              }
              let freshTargetEpoch: number | undefined;
              if (fresh.kind === "bot" && fresh.reassigned) {
                const check = yield* checkRecipientEligibility(
                  sql,
                  automation.botId,
                  fresh,
                  getEligibility,
                  localMachineId,
                );
                if (check.state === "defer" || check.state === "skip_terminal") {
                  const updated = yield* applyRecipientFailure(sql, {
                    automation,
                    runId,
                    check,
                    nowIso: errorNowIso,
                  });
                  return { ok: false as const, run: updated };
                }
                freshTargetEpoch = check.targetEpoch;
              }
              if (fresh.effectiveBotId !== recipient.effectiveBotId) {
                const reverted = yield* markRunDeferredPending(
                  sql,
                  runId,
                  "stale_reassignment_recipient",
                  "The item's recipient changed before dispatch.",
                  errorNowIso,
                );
                return { ok: false as const, run: reverted };
              }
              if (fresh.assignmentVersion !== recipient.assignmentVersion) {
                const reverted = yield* markRunDeferredPending(
                  sql,
                  runId,
                  "stale_reassignment_version",
                  "The item's assignment changed before dispatch.",
                  errorNowIso,
                );
                return { ok: false as const, run: reverted };
              }
              if (
                capturedTargetEpoch !== undefined &&
                freshTargetEpoch !== undefined &&
                freshTargetEpoch !== capturedTargetEpoch
              ) {
                const reverted = yield* markRunDeferredPending(
                  sql,
                  runId,
                  "stale_target_epoch",
                  "The target bot's execution epoch changed before dispatch.",
                  errorNowIso,
                );
                return { ok: false as const, run: reverted };
              }
              return {
                ok: true as const,
                recipient: fresh,
                targetEpoch: freshTargetEpoch ?? capturedTargetEpoch,
              };
            }),
          );
        });
        let effectiveBotId = automation.botId;
        let recipientItemChatId: string | null = null;
        let itemOwnerAssigned = false;
        if (recipient.kind === "owner") {
          itemOwnerAssigned = true;
        } else if (recipient.kind === "bot" && recipient.effectiveBotId !== automation.botId) {
          effectiveBotId = recipient.effectiveBotId;
          recipientItemChatId = recipient.chatId;
        }
        const automationEventSource = normalizeEventSource(automation.eventSource);
        if (
          effectiveBotId !== automation.botId &&
          automationEventSource !== null &&
          !isGenericWebhookSource(automationEventSource) &&
          !(isInternalBotAutomation(automation) && automationEventSource === "github")
        ) {
          const platform = connectorPlatformFor(automationEventSource);
          const paired = yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              isConnectorPairedSql(sql, effectiveBotId, platform),
            ),
          );
          if (!paired) {
            const skipped = yield* withSql(
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const updated = yield* markRunTerminal(
                  sql,
                  runId,
                  "skipped_unavailable",
                  "target_connector_missing",
                  `Target bot ${effectiveBotId} lacks the ${platform} connector; delivery is pending.`,
                  nowIso,
                );
                if (updated === null) return updated;
                const rows = yield* sql<RunRow>`
                  UPDATE bot_automation_runs
                  SET delivery_status = 'pending', wake_bot = 0, updated_at = ${nowIso}
                  WHERE run_id = ${runId}
                  RETURNING *
                `;
                return rows[0] === undefined ? updated : rowToRun(rows[0]);
              }),
            );
            return skipped ?? run;
          }
        }
        const homeChat = yield* repository.getHomeChat(effectiveBotId);
        const chats = yield* repository.listChats(effectiveBotId);
        const targets = chats.map(mapChatTarget);
        const home = mapChatTarget(homeChat);
        const reassignedToOtherBot = effectiveBotId !== automation.botId;
        const pinnedWebhookChatId =
          reassignedToOtherBot &&
          automationEventSource === "webhook" &&
          config.allowHomeFallback === false &&
          typeof config.executionChatId === "string" &&
          config.executionChatId.trim().length > 0
            ? config.executionChatId
            : null;
        const plannedExecutionChatId = reassignedToOtherBot
          ? (pinnedWebhookChatId ?? recipientItemChatId ?? home.id)
          : (config.executionChatId ?? automation.chatId ?? null);
        let executionKind: AutomationTargetKind;
        if (reassignedToOtherBot) {
          const planned = targets.find((target) => target.id === plannedExecutionChatId);
          executionKind = planned?.kind === "home" ? "home" : "user-named";
        } else if (config.targetKind !== undefined) {
          executionKind = config.targetKind;
        } else if (!plannedExecutionChatId) {
          executionKind = config.once?.systemWait === true ? "system-wait" : "home";
        } else {
          const planned = targets.find((target) => target.id === plannedExecutionChatId);
          executionKind =
            planned?.kind === "group-member"
              ? "group-member"
              : planned?.kind === "home"
                ? "home"
                : config.once?.systemWait === true
                  ? "system-wait"
                  : "user-named";
        }
        const allowHomeFallback = config.allowHomeFallback ?? executionKind === "system-wait";
        const routed = routeAutomationTarget({
          kind: executionKind,
          chatId: plannedExecutionChatId,
          chats: targets,
          home,
          allowHomeFallback,
        });
        if (!routed.ok) {
          const failed = yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              markRunTargetFailed(
                sql,
                runId,
                routed.error,
                routed.error === "member_left_group"
                  ? "The bot is no longer a member of that group room, so the automation can't run there."
                  : "The target chat is gone or closed, so the automation can't run there.",
                nowIso,
              ),
            ),
          );
          yield* rememberItemEnded(
            run.itemId,
            routed.error === "member_left_group"
              ? "Automation could not run: the bot left the group room."
              : "Automation could not run: its target chat is missing.",
          );
          return failed ?? run;
        }
        let deliveryChatId: string | null = null;
        if (config.resultsTo !== "none") {
          if (effectiveBotId !== automation.botId) {
            deliveryChatId = routed.chatId;
          } else if (config.deliveryChatId != null) {
            const deliveryKind: AutomationTargetKind =
              config.deliveryChatId === home.id ? "home" : "user-named";
            const deliveryRoute = routeAutomationTarget({
              kind: deliveryKind,
              chatId: config.deliveryChatId,
              chats: targets,
              home,
              allowHomeFallback: false,
            });
            if (!deliveryRoute.ok) {
              const failed = yield* withSql(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  markRunTargetFailed(
                    sql,
                    runId,
                    deliveryRoute.error,
                    "The automation's delivery chat is gone or closed.",
                    nowIso,
                  ),
                ),
              );
              yield* rememberItemEnded(
                run.itemId,
                "Automation could not deliver: its resulting chat is missing.",
              );
              return failed ?? run;
            }
            deliveryChatId = deliveryRoute.chatId;
          } else {
            deliveryChatId = routed.chatId;
          }
        }
        const wakeBot = (config.wakeBot ?? true) && !itemOwnerAssigned;
        const dispatch = options.dispatch;
        if (wakeBot && dispatch === undefined) {
          const failed = yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              markRunFailed(
                sql,
                runId,
                "dispatcher_missing",
                "No automation dispatcher is configured on this server.",
                nowIso,
              ),
            ),
          );
          if (isWaitAutomation(automation)) {
            yield* withSql(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                archiveWaitAutomation(sql, automation.automationId, nowIso),
              ),
            );
            yield* rememberItemEnded(
              run.itemId,
              "Wait could not start: no dispatcher is configured.",
            );
          }
          return failed ?? run;
        }
        let dispatchReceipt: BotAutomationDispatchReceipt | undefined;
        if (wakeBot && dispatch !== undefined) {
          const beforeDispatch = yield* recheckDispatchEligibility(run.epoch, nowIso);
          if (!beforeDispatch.ok) {
            return beforeDispatch.run ?? run;
          }
          const recipientRecheck = yield* recheckRecipient(nowIso);
          if (!recipientRecheck.ok) {
            return recipientRecheck.run ?? run;
          }
          const timeoutMs =
            config.dispatchTimeoutMs ?? options.dispatchTimeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
          const dispatchAutomation =
            effectiveBotId === automation.botId
              ? routedAutomation
              : { ...routedAutomation, botId: effectiveBotId, chatId: routed.chatId };
          const hookAttempt = yield* dispatch({
            automation: dispatchAutomation,
            run,
            executionChatId: routed.chatId,
            deliveryChatId,
            wakeBot,
            targetDestination: routed.destination,
            targetAssignmentVersion: recipientRecheck.recipient.assignmentVersion,
            targetBotEpoch: recipientRecheck.targetEpoch,
            targetItemId: recipientRecheck.recipient.itemId,
          }).pipe(Effect.exit, Effect.timeoutOption(timeoutMs));
          const hookOutcome: "ok" | "failed" | "timeout" = Option.isNone(hookAttempt)
            ? "timeout"
            : Exit.isSuccess(hookAttempt.value)
              ? "ok"
              : "failed";
          if (hookOutcome === "timeout" || hookOutcome === "failed") {
            const failure =
              Option.isNone(hookAttempt) || Exit.isSuccess(hookAttempt.value)
                ? undefined
                : Option.getOrUndefined(Cause.findErrorOption(hookAttempt.value.cause));
            const failureInfo = botAutomationDispatchFailure(failure);
            if (hookOutcome === "failed" && isDeferrableDispatchCode(failureInfo.code)) {
              const deferred = yield* withSql(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  markRunDeferredPending(
                    sql,
                    runId,
                    failureInfo.code ?? "dispatch_deferred",
                    failureInfo.message ?? "The automation was deferred until its target is ready.",
                    nowIso,
                  ),
                ),
              );
              return deferred ?? run;
            }
            const failureReason = failureInfo.message;
            const failed = yield* withSql(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                markRunDispatchFailed(
                  sql,
                  runId,
                  hookOutcome === "timeout" ? "dispatch_timeout" : "dispatch_error",
                  hookOutcome === "timeout"
                    ? "The automation did not start within its time limit."
                    : (failureReason ?? "The automation could not start."),
                  nowIso,
                ),
              ),
            );
            if (isWaitAutomation(automation)) {
              yield* withSql(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  archiveWaitAutomation(sql, automation.automationId, nowIso),
                ),
              );
            }
            return failed ?? run;
          }
          if (!Option.isNone(hookAttempt) && Exit.isSuccess(hookAttempt.value)) {
            const hookValue = hookAttempt.value.value;
            if (typeof hookValue === "object" && hookValue !== null) {
              dispatchReceipt = hookValue;
            }
          }
        }
        if (wakeBot) {
          const dispatched = yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              markRunDispatched(
                sql,
                runId,
                {
                  executionChatId: routed.chatId,
                  deliveryChatId,
                  targetDestination: routed.destination,
                  nativeEnvironmentId: dispatchReceipt?.environmentId ?? null,
                  nativeThreadId: dispatchReceipt?.threadId ?? null,
                  nativeRunId: dispatchReceipt?.runId ?? null,
                  nativeCommandId: dispatchReceipt?.commandId ?? null,
                  nativeUserMessageId: dispatchReceipt?.userMessageId ?? null,
                },
                nowIso,
              ),
            ),
          );
          if (isWaitAutomation(automation)) {
            yield* withSql(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                archiveWaitAutomation(sql, automation.automationId, nowIso),
              ),
            );
            yield* rememberItemEnded(run.itemId, "Wait fired and started its run.");
          }
          return dispatched ?? run;
        }
        const beforeNote = yield* recheckDispatchEligibility(run.epoch, nowIso);
        if (!beforeNote.ok) {
          return beforeNote.run ?? run;
        }
        const noteRecipientRecheck = yield* recheckRecipient(nowIso);
        if (!noteRecipientRecheck.ok) {
          return noteRecipientRecheck.run ?? run;
        }
        const note =
          typeof config.prompt === "string" && config.prompt.trim().length > 0
            ? config.prompt.trim()
            : automation.name;
        const noted = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            markRunNoted(
              sql,
              runId,
              {
                executionChatId: routed.chatId,
                deliveryChatId,
                targetDestination: routed.destination,
                resultNote: note,
              },
              nowIso,
            ),
          ),
        );
        if (isWaitAutomation(automation)) {
          yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              archiveWaitAutomation(sql, automation.automationId, nowIso),
            ),
          );
          yield* rememberItemEnded(run.itemId, "Wait fired and recorded its note.");
        }
        return noted ?? run;
      });

      const dispatchIsolated = Effect.fnUntraced(function* (
        automation: BotRepository.AutomationRecord,
        runId: string,
        nowMillis: number,
      ) {
        const config = readConfig(automation.config);
        const timeoutMs =
          config.dispatchTimeoutMs ?? options.dispatchTimeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
        const attempt = yield* dispatchPendingRun(automation, runId, nowMillis).pipe(
          Effect.exit,
          Effect.timeoutOption(timeoutMs),
        );
        const outcome:
          | { readonly kind: "ok"; readonly run: BotAutomationRunRecord }
          | { readonly kind: "failed" | "timeout" } = Option.isNone(attempt)
          ? { kind: "timeout" }
          : Exit.isSuccess(attempt.value)
            ? { kind: "ok", run: attempt.value.value }
            : { kind: "failed" };
        if (outcome.kind === "ok") {
          return outcome.run;
        }
        const nowIso = isoFromMillis(nowMillis);
        const failed = yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<RunRow>`
              UPDATE bot_automation_runs
              SET
                status = 'dispatch_failed',
                model_woken = 0,
                delivery_status = 'failed',
                error_code = ${outcome.kind === "timeout" ? "dispatch_timeout" : "dispatch_error"},
                error_message = ${
                  outcome.kind === "timeout"
                    ? "The automation did not start within its time limit."
                    : "The automation could not start."
                },
                finished_at = ${nowIso},
                updated_at = ${nowIso}
              WHERE run_id = ${runId} AND status IN ('pending', 'dispatching')
              RETURNING *
            `;
            if (rows[0] !== undefined) {
              return rowToRun(rows[0]);
            }
            const current = yield* getRunRow(sql, runId);
            return current[0] === undefined ? null : rowToRun(current[0]);
          }),
        );
        if (failed !== null) {
          return failed;
        }
        return yield* new BotRepository.BotNotFoundError({ entity: "automation", id: runId });
      });

      /** Every `memory/<topic>.md` file with its content and revision, read in one query. */
      const readMemoryFiles = (botId: string) =>
        withSql(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly path: string;
                readonly content: string;
                readonly revision: number;
              }>`
              SELECT path, content, revision FROM bot_home_files
              WHERE bot_id = ${botId} AND path LIKE 'memory/%'
              ORDER BY path ASC
            `,
          ),
        ).pipe(
          Effect.map((rows) => {
            const contents: Record<string, string> = {};
            const revisions: Record<string, number> = {};
            for (const row of rows) {
              const name = row.path.slice("memory/".length).replace(/\.md$/, "");
              if (name.length > 0 && !name.includes("/")) {
                contents[name] = row.content;
                revisions[name] = Number(row.revision);
              }
            }
            return { contents, revisions };
          }),
        );

      const recordTidyUpRun = Effect.fnUntraced(function* (input: {
        readonly botId: string;
        readonly epoch: number;
        readonly context: Readonly<Record<string, unknown>>;
        readonly resultNote: string;
        readonly dedupeKey: string;
        readonly nowIso: string;
        readonly slotIso: string;
      }) {
        const inserted = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            insertRun(sql, {
              automationId: tidyUpAutomationId(input.botId),
              botId: input.botId,
              trigger: "tidy-up",
              dedupeKey: input.dedupeKey,
              status: "completed",
              scheduledFor: input.slotIso,
              wakeBot: false,
              modelWoken: false,
              deliveryStatus: "noted",
              resultNote: input.resultNote,
              context: input.context,
              epoch: input.epoch,
              createdAt: input.nowIso,
              finishedAt: input.nowIso,
            }),
          ),
        );
        return inserted.run;
      });

      // An empty window is pinned once, before the first read: a failed run must resume from that
      // start, and only a successful apply may advance the ceiling (spec M10 / §18.3).

      const readTidyUpWindow = Effect.fnUntraced(function* (
        botId: string,
        nowMillis: number,
      ): Effect.fn.Return<
        | {
            readonly kind: "ok";
            readonly chats: ReadonlyArray<BotMemoryTidyUpOps.TidyUpChat>;
            readonly coveredThrough?: BotMemoryTidyUpOps.TidyUpCursor | undefined;
          }
        | { readonly kind: "unreadable"; readonly reason: string }
        | {
            readonly kind: "no_reader";
            readonly chats: ReadonlyArray<BotMemoryTidyUpOps.TidyUpChat>;
          }
      > {
        const state = yield* withSql(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{
                readonly tidy_through_ms: number | null;
                readonly tidy_first_from_ms: number | null;
                readonly tidy_through_rowid: number | null;
              }>`
              SELECT
                tidy_through_ms,
                tidy_first_from_ms,
                tidy_through_rowid
              FROM bot_look_around_state
              WHERE bot_id = ${botId} AND kind = 'tidy-up'
            `,
          ),
        ).pipe(Effect.orElseSucceed(() => []));
        const through =
          state[0]?.tidy_through_ms === null || state[0]?.tidy_through_ms === undefined
            ? 0
            : Number(state[0].tidy_through_ms);
        const rawThroughRowid =
          state[0]?.tidy_through_rowid === null || state[0]?.tidy_through_rowid === undefined
            ? 0
            : Number(state[0].tidy_through_rowid);
        const throughRowid =
          Number.isInteger(rawThroughRowid) && rawThroughRowid > 0 ? rawThroughRowid : 0;
        const firstFrom =
          state[0]?.tidy_first_from_ms === null || state[0]?.tidy_first_from_ms === undefined
            ? nowMillis - BotMemoryTidyUpOps.TIDY_UP_FIRST_LOOKBACK_MS
            : Number(state[0].tidy_first_from_ms);
        const readFrom = Math.max(
          0,
          through > 0
            ? through
            : Number.isFinite(firstFrom)
              ? firstFrom
              : nowMillis - BotMemoryTidyUpOps.TIDY_UP_FIRST_LOOKBACK_MS,
        );
        if (state[0]?.tidy_first_from_ms === null || state[0]?.tidy_first_from_ms === undefined) {
          // First run: pin the window start so a failed run resumes from here, never later.
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                INSERT INTO bot_look_around_state (bot_id, kind, updated_at, tidy_first_from_ms)
                VALUES (${botId}, 'tidy-up', ${isoFromMillis(nowMillis)}, ${readFrom})
                ON CONFLICT(bot_id, kind) DO UPDATE SET
                  tidy_first_from_ms = COALESCE(
                    bot_look_around_state.tidy_first_from_ms,
                    excluded.tidy_first_from_ms
                  ),
                  updated_at = excluded.updated_at
              `,
            ),
          ).pipe(Effect.ignore);
        }
        if (options.readTidyUpChats === undefined) {
          return { kind: "no_reader" as const, chats: [] };
        }
        const after =
          throughRowid > 0
            ? {
                throughRowid,
                ...(through > 0 ? { throughMillis: through } : {}),
              }
            : undefined;
        const read = yield* options
          .readTidyUpChats({
            botId,
            fromMillis: readFrom,
            throughMillis: nowMillis,
            nowMillis,
            ...(after === undefined ? {} : { after }),
          })
          .pipe(Effect.catchCause(() => Effect.succeed(null as BotTidyUpChatsRead | null)));
        if (read === null) {
          return { kind: "unreadable" as const, reason: "the chat history read failed" };
        }
        const normalized: BotTidyUpChatsReadResult = Array.isArray(read)
          ? { chats: read as ReadonlyArray<BotMemoryTidyUpOps.TidyUpChat> }
          : (read as BotTidyUpChatsReadResult);
        const coveredThrough = normalized.coveredThrough;
        return {
          kind: "ok" as const,
          chats: normalized.chats,
          ...(coveredThrough === undefined ? {} : { coveredThrough }),
        };
      });

      const applyTidyUpOpsToHome = Effect.fnUntraced(function* (
        bot: BotRepository.BotRecord,
        path: string,
        before: BotRepository.HomeFileReadResult,
        input: TidyUpInput,
        nowMillis: number,
        nowIso: string,
      ) {
        const botId = bot.botId;
        if (path !== "MEMORY.md") {
          return yield* new BotRepository.BotValidationError({
            field: "path",
            reason: "a tidy-up applies ops to MEMORY.md only",
          });
        }
        const memory = before.content ?? "";
        const today = nowIso.slice(0, 10);
        const beforeMemoryFiles = yield* readMemoryFiles(botId);
        const memoryState = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMemoryState.readBotMemoryState(sql, botId),
          ),
        );
        let tombstones = memoryState.forgotten;
        const promptMemory = BotMemoryGuard.filterForgottenLines(memory, tombstones).content;
        const promptTopics = Object.fromEntries(
          Object.entries(beforeMemoryFiles.contents).map(([name, text]) => [
            name,
            BotMemoryGuard.filterForgottenLines(text, tombstones).content,
          ]),
        );
        const snapshot = BotMemoryTidyUpOps.memorySnapshot(promptMemory);
        let coveredThrough: BotMemoryTidyUpOps.TidyUpCursor | undefined;
        // Only a run that read its own window may advance the ceiling; a recovered reply
        // (opsReplyJson) read no chats, so its window is not known here.
        let readWindowForModel = false;
        let ops: readonly unknown[] | null;
        if (input.ops !== undefined) {
          ops = input.ops;
        } else if (input.opsReplyJson !== undefined) {
          ops = BotMemoryTidyUpOps.parseTidyUpOpsReply(input.opsReplyJson);
        } else if (options.runTidyUpModelTurn !== undefined) {
          // F6: recent owner chats are the input a tidy-up reasons over, not an empty list.
          const window = yield* readTidyUpWindow(botId, nowMillis);
          if (window.kind === "unreadable") {
            return yield* new BotAutomationDispatchError({
              reason: `The tidy-up could not read its recent chats: ${window.reason}`,
            });
          }
          coveredThrough = window.kind === "ok" ? window.coveredThrough : undefined;
          readWindowForModel = true;
          const prompt = BotMemoryTidyUpOps.tidyUpOpsPrompt({
            snapshot,
            files: Object.entries(promptTopics).map(([name, text]) => ({
              name,
              text,
            })),
            chats: window.chats,
          });
          // A failed model turn is a failed tidy-up, never an unchanged memory.
          const reply = yield* options.runTidyUpModelTurn({
            botId,
            prompt,
            timeoutMs: BotMemoryTidyUpOps.TIDY_UP_RUN_LIMIT_MS,
            baseVersion: input.baseVersion ?? before.revision,
            ...(input.clientRequestId === undefined
              ? {}
              : { clientRequestId: input.clientRequestId }),
          });
          ops = BotMemoryTidyUpOps.parseTidyUpOpsReply(reply);
          if (ops === null) {
            return yield* new BotAutomationDispatchError({
              reason: "The tidy-up reply did not contain a valid JSON ops array.",
            });
          }
        } else {
          return yield* new BotRepository.BotValidationError({
            field: "content",
            reason: "a tidy-up needs content, ops, opsReplyJson, or a model runner",
          });
        }

        // The owner may edit memory while the model runs. Re-read everything the reply acts on
        // and refuse to write when MEMORY.md moved on; the atomic write checks the rest.
        const freshMemory = yield* repository.readHomeFile(botId, "MEMORY.md");
        const freshMemoryFiles = yield* readMemoryFiles(botId);
        const freshArchive = yield* repository.readHomeFile(botId, "memory/archive.md");
        // A forget may have committed while the model turn ran; re-read the durable state with
        // the fresh files so nothing the model echoed back from chat can restore a tombstoned fact.
        const freshMemoryState = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMemoryState.readBotMemoryState(sql, botId),
          ),
        );
        tombstones = freshMemoryState.forgotten;
        const expectedVersion = input.baseVersion ?? before.revision;
        if (freshMemory.revision !== expectedVersion) {
          // A crash between writing memory and settling the outcome can replay the exact same
          // tidy-up. The idempotency key proves that revision was this tidy-up's own write, so
          // return the applied result instead of applying the ops a second time; a different
          // writer's revision still conflicts.
          const replayRows =
            input.clientRequestId === undefined
              ? []
              : yield* withSql(
                  Effect.flatMap(
                    SqlClient.SqlClient,
                    (sql) =>
                      sql<{
                        readonly revision: number;
                        readonly content: string;
                      }>`
                        SELECT revision, content FROM bot_memory_revisions
                        WHERE bot_id = ${botId}
                          AND client_request_id = ${input.clientRequestId}
                          AND path = ${path}
                        LIMIT 1
                      `,
                  ),
                );
          const replay = replayRows[0];
          if (replay !== undefined && input.clientRequestId !== undefined) {
            // Writes and the 14-day guard state commit in one transaction, so a recovered replay
            // only reports that revision and never re-records removals undone since.
            const replayRun = yield* recordTidyUpRun({
              botId,
              epoch: bot.activeEpoch,
              dedupeKey: `tidy-up:${path}:${Number(replay.revision)}:${input.clientRequestId}`,
              resultNote: "Tidy-up memory ops were already applied.",
              slotIso: nowIso,
              nowIso,
              context: {
                kind: "tidy-up",
                path,
                revision: Number(replay.revision),
                previousRevision: expectedVersion,
                content: replay.content,
                diff: "",
                appliedCount: 0,
                skippedReasons: ["already applied"],
                unchanged: true,
                replayed: true,
              },
            });
            return {
              run: replayRun,
              path,
              revision: Number(replay.revision),
              content: replay.content,
              previousContent: before.content,
              diff: "",
              replayed: true,
              unchanged: true,
              appliedCount: 0,
              skippedReasons: ["already applied"],
            };
          }
          return yield* new BotRepository.BotMemoryVersionConflictError({
            botId,
            path: "MEMORY.md",
            expectedVersion,
            currentVersion: freshMemory.revision,
          });
        }
        const driftedArchive =
          freshArchive.revision !== (beforeMemoryFiles.revisions["archive"] ?? 0);
        const driftedTopic = driftedArchive
          ? "archive"
          : ([
              ...new Set([
                ...Object.keys(beforeMemoryFiles.revisions),
                ...Object.keys(freshMemoryFiles.revisions),
              ]),
            ].find(
              (name) =>
                name !== "archive" &&
                (beforeMemoryFiles.revisions[name] ?? 0) !==
                  (freshMemoryFiles.revisions[name] ?? 0),
            ) ?? null);
        if (driftedTopic !== null) {
          return yield* new BotRepository.BotMemoryVersionConflictError({
            botId,
            path: `memory/${driftedTopic}.md`,
            expectedVersion:
              driftedTopic === "archive"
                ? (beforeMemoryFiles.revisions["archive"] ?? 0)
                : (beforeMemoryFiles.revisions[driftedTopic] ?? 0),
            currentVersion:
              driftedTopic === "archive"
                ? freshArchive.revision
                : (freshMemoryFiles.revisions[driftedTopic] ?? 0),
          });
        }

        const sanitizedFreshMemory = BotMemoryGuard.filterForgottenLines(
          freshMemory.content ?? "",
          tombstones,
        ).content;
        const sanitizedFreshTopics = Object.fromEntries(
          Object.entries(freshMemoryFiles.contents).map(([name, text]) => [
            name,
            BotMemoryGuard.filterForgottenLines(text, tombstones).content,
          ]),
        );
        const sanitizedFreshArchive = BotMemoryGuard.filterForgottenLines(
          freshArchive.content ?? "",
          tombstones,
        ).content;
        const sanitizedMemoryChanged = sanitizedFreshMemory !== (freshMemory.content ?? "");
        const applied =
          ops === null
            ? null
            : BotMemoryTidyUpOps.applyTidyUpOps({
                memory: sanitizedFreshMemory,
                ops,
                topicFiles: sanitizedFreshTopics,
                archiveContent: sanitizedFreshArchive || undefined,
                today,
              });
        const skippedReasons =
          applied === null ? ["the tidy-up reply had no ops array"] : applied.skippedReasons;
        const clientRequestId = input.clientRequestId;
        const demotedFiles = Object.fromEntries(
          Object.entries(applied?.demotedFiles ?? {}).map(([topic, content]) => [
            topic,
            BotMemoryGuard.filterForgottenLines(content, tombstones).content,
          ]),
        );
        const archiveContent =
          applied === null || applied.archiveContent === null
            ? null
            : BotMemoryGuard.filterForgottenLines(applied.archiveContent, tombstones).content;
        const nextMemory = BotMemoryGuard.filterForgottenLines(
          applied === null ? sanitizedFreshMemory : applied.nextMemory,
          tombstones,
        ).content;
        // Topic files and the archive first, then MEMORY.md, all in one transaction: a line
        // MEMORY.md loses is always kept somewhere, and a conflict writes nothing at all.
        const writes: Array<{
          readonly path: string;
          readonly content: string;
          readonly baseVersion: number;
          readonly clientRequestId?: string | undefined;
        }> = [];
        const demotedPaths: string[] = [];
        for (const [topic, content] of Object.entries(demotedFiles)) {
          const filePath = `memory/${topic}.md`;
          demotedPaths.push(filePath);
          writes.push({
            path: filePath,
            content,
            baseVersion: freshMemoryFiles.revisions[topic] ?? 0,
            ...(clientRequestId === undefined
              ? {}
              : { clientRequestId: `${clientRequestId}:${filePath}` }),
          });
        }
        if (archiveContent !== null) {
          writes.push({
            path: "memory/archive.md",
            content: archiveContent,
            baseVersion: freshArchive.revision,
            ...(clientRequestId === undefined
              ? {}
              : { clientRequestId: `${clientRequestId}:memory/archive.md` }),
          });
        }
        const changed = sanitizedMemoryChanged || nextMemory !== sanitizedFreshMemory;
        if (changed) {
          writes.push({
            path: "MEMORY.md",
            content: nextMemory,
            baseVersion: freshMemory.revision,
            ...(clientRequestId === undefined ? {} : { clientRequestId }),
          });
        }
        let revision = freshMemory.revision;
        let replayed = false;
        const touchedFiles: TidyUpTouchedFile[] = [];
        const removedLines = BotMemoryLines.botMemoryChange(
          sanitizedFreshMemory,
          nextMemory,
        ).removed.map(({ line }) => line);
        if (writes.length > 0) {
          // The files and the 14-day tidy-up guard state commit in one database transaction;
          // snapshot mirroring only happens after that authority commit succeeds.
          const written = yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const results = yield* repository.writeHomeFilesAtomic({ botId, writes });
              if (removedLines.length > 0 && results.some((result) => !result.replayed)) {
                const state = yield* BotMemoryState.readBotMemoryState(sql, botId);
                yield* BotMemoryState.writeBotMemoryState(
                  sql,
                  botId,
                  BotMemoryState.recordTidyUpRemovedLines(
                    state,
                    removedLines,
                    nowMillis,
                    nowMillis,
                  ),
                  nowIso,
                );
              }
              return results;
            }),
          );
          for (const result of written) {
            yield* syncHomeFile(botId, result.path, result.content);
            if (result.path === "MEMORY.md") {
              revision = result.revision;
              replayed = result.replayed;
            } else {
              const baseVersion =
                writes.find((write) => write.path === result.path)?.baseVersion ?? 0;
              touchedFiles.push({
                path: result.path,
                revision: result.revision,
                previousRevision: baseVersion,
              });
            }
          }
        }
        const diff = changed ? memoryDiff(freshMemory.content, nextMemory) : "";
        const appliedCount = applied?.appliedCount ?? 0;
        const unchanged = writes.length === 0;
        // A model-driven tidy-up advances only to the last segment its reader actually included.
        // Zero included segments leave the cursor untouched: never invent a synthetic now sentinel
        // that could skip same-millisecond rows arriving next.
        const nextCursor = readWindowForModel ? coveredThrough : undefined;
        const nextRowid = nextCursor === undefined ? 0 : Number(nextCursor.throughRowid);
        if (nextCursor !== undefined && Number.isInteger(nextRowid) && nextRowid > 0) {
          const nextMillis = Number(nextCursor.throughMillis ?? 0);
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                INSERT INTO bot_look_around_state (
                  bot_id,
                  kind,
                  updated_at,
                  tidy_through_ms,
                  tidy_through_rowid
                )
                VALUES (
                  ${botId},
                  'tidy-up',
                  ${nowIso},
                  ${Number.isFinite(nextMillis) ? nextMillis : 0},
                  ${nextRowid}
                )
                ON CONFLICT(bot_id, kind) DO UPDATE SET
                  tidy_through_ms = excluded.tidy_through_ms,
                  tidy_through_rowid = excluded.tidy_through_rowid,
                  updated_at = excluded.updated_at
                WHERE excluded.tidy_through_rowid > COALESCE(
                    bot_look_around_state.tidy_through_rowid,
                    0
                  )
              `,
            ),
          ).pipe(Effect.ignore);
        }
        const run = yield* recordTidyUpRun({
          botId,
          epoch: bot.activeEpoch,
          dedupeKey: `tidy-up:${path}:${revision}:${clientRequestId ?? NodeCrypto.randomUUID()}`,
          resultNote: unchanged
            ? ops === null
              ? "Tidy-up reply had no usable ops array."
              : "Tidy-up found MEMORY.md unchanged."
            : "Tidy-up applied memory ops.",
          slotIso: nowIso,
          nowIso,
          context: {
            kind: "tidy-up",
            path,
            revision,
            previousRevision: freshMemory.revision,
            previousContent: freshMemory.content,
            content: nextMemory,
            diff,
            appliedCount,
            skippedReasons,
            demotedPaths,
            touchedFiles,
            unchanged,
          },
        });
        return {
          run,
          path,
          revision,
          content: nextMemory,
          previousContent: freshMemory.content,
          diff,
          replayed,
          unchanged,
          appliedCount,
          skippedReasons,
          demotedPaths,
          touchedFiles,
        } satisfies TidyUpResult;
      });

      const performTidyUp = Effect.fnUntraced(function* (botId: string, input: TidyUpInput = {}) {
        yield* assertExpectedEpoch(botId, input.expectedEpoch);
        yield* assertLocalHomeWriterFor("runTidyUp", botId);
        const bot = yield* repository.getBot(botId);
        const path = input.path?.trim() || "MEMORY.md";
        yield* BotHomeSnapshot.validateBotHomePath(path).pipe(
          Effect.mapError(
            (error) =>
              new BotRepository.BotValidationError({
                field: "path",
                reason: error.reason,
              }),
          ),
        );
        const before = yield* repository.readHomeFile(botId, path);
        const nowMillis = input.nowMillis ?? (yield* nowMillisEffect);
        const nowIso = isoFromMillis(nowMillis);
        if (input.content === undefined) {
          return yield* applyTidyUpOpsToHome(bot, path, before, input, nowMillis, nowIso);
        }
        const legacyState = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            BotMemoryState.readBotMemoryState(sql, botId),
          ),
        );
        const legacyContent = BotMemoryGuard.filterForgottenLines(
          input.content,
          legacyState.forgotten,
        ).content;
        const written = yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const result = yield* repository.writeHomeFile({
              botId,
              path,
              content: legacyContent,
              baseVersion: input.baseVersion ?? before.revision,
              ...(input.clientRequestId === undefined
                ? {}
                : { clientRequestId: input.clientRequestId }),
            });
            if (!result.replayed) {
              const legacyRemoved = BotMemoryLines.botMemoryChange(
                before.content ?? "",
                result.content,
              ).removed.map(({ line }) => line);
              if (legacyRemoved.length > 0) {
                const state = yield* BotMemoryState.readBotMemoryState(sql, botId);
                yield* BotMemoryState.writeBotMemoryState(
                  sql,
                  botId,
                  BotMemoryState.recordTidyUpRemovedLines(
                    state,
                    legacyRemoved,
                    nowMillis,
                    nowMillis,
                  ),
                  nowIso,
                );
              }
            }
            return result;
          }),
        );
        yield* syncHomeFile(botId, path, written.content);
        const diff = memoryDiff(before.content, written.content);
        const dedupeKey = `tidy-up:${path}:${written.revision}:${input.clientRequestId ?? NodeCrypto.randomUUID()}`;
        const inserted = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            insertRun(sql, {
              automationId: tidyUpAutomationId(botId),
              botId,
              trigger: "tidy-up",
              dedupeKey,
              status: "completed",
              scheduledFor: nowIso,
              wakeBot: false,
              modelWoken: false,
              deliveryStatus: "noted",
              resultNote: `Tidy-up revised ${path}.`,
              context: {
                kind: "tidy-up",
                path,
                revision: written.revision,
                previousRevision: before.revision,
                previousContent: before.content,
                content: written.content,
                diff,
              },
              epoch: bot.activeEpoch,
              createdAt: nowIso,
              finishedAt: nowIso,
            }),
          ),
        );
        return {
          run: inserted.run,
          path,
          revision: written.revision,
          content: written.content,
          previousContent: before.content,
          diff,
          replayed: written.replayed,
        } satisfies TidyUpResult;
      });

      const collectLookAroundSuggestions = Effect.fnUntraced(function* (
        bot: BotRepository.BotRecord,
        nowMillis: number,
      ) {
        const needsYou = yield* repository.listItems(bot.botId, { status: "needs_you" });
        const activeWaits = yield* repository.listActiveWaits({ botId: bot.botId });
        const automations = yield* repository.listAutomations(bot.botId);
        const automationNames = new Map(
          automations.map((automation) => [automation.automationId, automation.name] as const),
        );
        const failingRows = yield* withSql(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<RunRow>`
            SELECT * FROM bot_automation_runs
            WHERE bot_id = ${bot.botId}
              AND status IN ('dispatch_failed', 'failed', 'frozen_unknown')
            ORDER BY created_at DESC, run_id DESC
            LIMIT 25
          `,
          ),
        );
        const existingRows = yield* withSql(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{
              readonly suggestion_id: string;
              readonly title: string;
              readonly link: string | null;
              readonly status: string;
            }>`
            SELECT suggestion_id, title, link, status
            FROM bot_automation_suggestions
            WHERE bot_id = ${bot.botId}
          `,
          ),
        );
        const seenIds = new Set(existingRows.map((row) => row.suggestion_id));
        const seenOpenPairs = new Set(
          existingRows
            .filter((row) => row.status === "open")
            .map((row) => `${row.title}\u0000${row.link ?? ""}`),
        );
        const suggestions: Array<LookAroundSuggestionInput> = [];
        const push = (suggestion: LookAroundSuggestionInput): void => {
          if (suggestions.length >= PROACTIVE_LOOK_AROUND_SUGGESTION_CAP) return;
          if (suggestion.suggestionId !== undefined && seenIds.has(suggestion.suggestionId)) return;
          const pair = `${suggestion.title}\u0000${suggestion.link ?? ""}`;
          if (seenOpenPairs.has(pair)) return;
          if (suggestion.suggestionId !== undefined) seenIds.add(suggestion.suggestionId);
          seenOpenPairs.add(pair);
          suggestions.push(suggestion);
        };
        for (const item of needsYou) {
          push({
            suggestionId: `look-around:item:${item.itemId}`,
            title: `Answer: ${item.title}`,
            why: `Item #${item.number} is waiting for your answer.`,
            ask: `Answer "${item.title}"?`,
            link: `item:${item.itemId}`,
            source: "look-around",
          });
        }
        for (const wait of activeWaits) {
          const dueAt = millisFromIso(wait.dueAt);
          if (dueAt === null || dueAt > nowMillis) continue;
          push({
            suggestionId: `look-around:wait:${wait.waitId}`,
            title: `Follow up: ${wait.reason}`,
            why: `The wait is past its ${wait.dueAt ?? "deadline"}.`,
            ask: `Follow up on "${wait.reason}"?`,
            link: `wait:${wait.waitId}`,
            source: "look-around",
          });
        }
        for (const row of failingRows) {
          const run = rowToRun(row);
          const name = automationNames.get(run.automationId) ?? run.automationId;
          push({
            suggestionId: `look-around:run:${run.runId}`,
            title: `Fix: ${name}`,
            why: run.errorMessage ?? `A run ended ${run.status}.`,
            ask: `Review the failed automation ${name}?`,
            link: `run:${run.runId}`,
            source: "look-around",
          });
        }
        return suggestions;
      });

      const suggestionKeyOf = (entry: {
        readonly title: string;
        readonly link: string | null;
      }): string =>
        BotLookAroundPrompt.suggestionKey(
          entry.link === null ? { title: entry.title } : { title: entry.title, link: entry.link },
        );

      const matchesSuggestion = (
        candidateKey: string,
        candidateTitle: string,
        key: string,
        titleKey: string,
      ): boolean => {
        if (candidateKey === key) return true;
        if (
          titleKey !== "" &&
          BotLookAroundPrompt.suggestionTitleKey(candidateTitle) === titleKey
        ) {
          return true;
        }
        // Link-less suggestions are the same work even when the model rewords the title.
        return (
          candidateKey.startsWith("title:") &&
          key.startsWith("title:") &&
          suggestionTokensMatch(suggestionTokens(candidateTitle), suggestionTokens(titleKey))
        );
      };

      const readSuggestionRowsFor = (botId: string) =>
        withSql(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<SuggestionRow>`
              SELECT * FROM bot_automation_suggestions
              WHERE bot_id = ${botId}
              ORDER BY created_at ASC, suggestion_id ASC
            `,
          ),
        ).pipe(Effect.map((rows) => rows.map(rowToSuggestion)));

      const lookHistoryFor = (
        suggestions: ReadonlyArray<BotAutomationSuggestionRecord>,
        nowMillis: number,
      ): BotLookAroundPrompt.LookAroundHistory => {
        const entry = (title: string, link: string | null) =>
          link === null ? { title } : { title, link };
        const within = (resolvedAt: string | null, windowMs: number): boolean =>
          resolvedAt !== null && nowMillis - (millisFromIso(resolvedAt) ?? 0) <= windowMs;
        return {
          open: suggestions
            .filter((suggestion) => suggestion.status === "open")
            .map((suggestion) => entry(suggestion.title, suggestion.link)),
          started: suggestions
            .filter(
              (suggestion) =>
                suggestion.status === "accepted" &&
                within(suggestion.resolvedAt, BotLookAroundPrompt.STARTED_RECALL_MS),
            )
            .map((suggestion) => entry(suggestion.title, suggestion.link)),
          dismissed: suggestions
            .filter(
              (suggestion) =>
                suggestion.status === "dismissed" &&
                within(suggestion.resolvedAt, BotLookAroundPrompt.DISMISSED_FOR_MS),
            )
            .map((suggestion) => entry(suggestion.title, suggestion.link)),
        };
      };

      const recordSuggestionFromTool = Effect.fnUntraced(function* (
        botId: string,
        input: RecordSuggestionInput,
      ) {
        yield* repository.getBot(botId);
        const nowMillis = input.nowMillis ?? (yield* nowMillisEffect);
        const nowIso = isoFromMillis(nowMillis);
        const title = input.title.trim();
        const why = input.why.trim();
        const ask = input.ask.trim();
        const link = input.link?.trim() ?? "";
        const refuse = (refusal: string): RecordSuggestionResult => ({ ok: false, refusal });
        const limits = BotLookAroundPrompt.SUGGESTION_LIMITS;
        if (
          title.length === 0 ||
          title.length > limits.title ||
          why.length === 0 ||
          why.length > limits.why ||
          ask.length === 0 ||
          ask.length > limits.ask ||
          /[\r\n]/.test(title) ||
          /[\r\n]/.test(why)
        ) {
          return refuse(BotLookAroundPrompt.SUGGEST_REFUSALS.malformed);
        }
        const key = BotLookAroundPrompt.suggestionKey(link === "" ? { title } : { title, link });
        const titleKey = BotLookAroundPrompt.suggestionTitleKey(title);
        return yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const runRows =
              input.runId === undefined || input.runId === null
                ? yield* sql<RunRow>`
                    SELECT * FROM bot_automation_runs
                    WHERE bot_id = ${botId}
                      AND trigger = 'look-around'
                      AND status IN ('pending', 'dispatching', 'dispatched')
                    ORDER BY created_at DESC, run_id DESC
                    LIMIT 1
                  `
                : yield* sql<RunRow>`
                    SELECT * FROM bot_automation_runs
                    WHERE bot_id = ${botId}
                      AND run_id = ${input.runId}
                      AND trigger = 'look-around'
                      AND status IN ('pending', 'dispatching', 'dispatched')
                    LIMIT 1
                  `;
            const runRow = runRows[0];
            if (runRow === undefined) {
              return refuse(BotLookAroundPrompt.SUGGEST_REFUSALS.notALook);
            }
            const rows = (yield* sql<SuggestionRow>`
              SELECT * FROM bot_automation_suggestions
              WHERE bot_id = ${botId}
              ORDER BY created_at ASC, suggestion_id ASC
            `).map(rowToSuggestion);
            const thisRun = rows.filter((entry) => entry.runId === runRow.run_id);
            if (thisRun.some((entry) => suggestionKeyOf(entry) === key)) {
              return refuse(BotLookAroundPrompt.SUGGEST_REFUSALS.repeated);
            }
            if (thisRun.length >= limits.perRun) {
              return refuse(BotLookAroundPrompt.SUGGEST_REFUSALS.full);
            }
            if (
              rows.some(
                (entry) =>
                  entry.status === "dismissed" &&
                  entry.resolvedAt !== null &&
                  nowMillis - (millisFromIso(entry.resolvedAt) ?? 0) <=
                    BotLookAroundPrompt.DISMISSED_FOR_MS &&
                  matchesSuggestion(suggestionKeyOf(entry), entry.title, key, titleKey),
              )
            ) {
              return refuse(BotLookAroundPrompt.SUGGEST_REFUSALS.dismissed);
            }
            if (
              rows.some(
                (entry) =>
                  entry.status === "accepted" &&
                  entry.resolvedAt !== null &&
                  nowMillis - (millisFromIso(entry.resolvedAt) ?? 0) <=
                    BotLookAroundPrompt.STARTED_RECALL_MS &&
                  matchesSuggestion(suggestionKeyOf(entry), entry.title, key, titleKey),
              )
            ) {
              return refuse(BotLookAroundPrompt.SUGGEST_REFUSALS.started);
            }
            if (
              BotLookAroundPrompt.containsSecretLike(`${title}\n${why}\n${ask}`) ||
              (link !== "" && BotLookAroundPrompt.linkCarriesCredential(link))
            ) {
              return refuse(BotLookAroundPrompt.SUGGEST_REFUSALS.secret);
            }
            const source = BotLookAroundPrompt.suggestionSource(link === "" ? undefined : link);
            // Suggested again: it keeps its id and age, so on screen it neither moves nor reads as new.
            const earlier = rows.find(
              (entry) => entry.status === "open" && suggestionKeyOf(entry) === key,
            );
            if (earlier !== undefined) {
              const updated = yield* sql<SuggestionRow>`
                UPDATE bot_automation_suggestions
                SET
                  run_id = ${runRow.run_id},
                  title = ${title},
                  why = ${why},
                  ask = ${ask},
                  link = ${link === "" ? null : link},
                  source = ${source ?? null}
                WHERE suggestion_id = ${earlier.suggestionId}
                RETURNING *
              `;
              return {
                ok: true as const,
                suggestion: rowToSuggestion(
                  updated[0] ?? {
                    suggestion_id: earlier.suggestionId,
                    bot_id: botId,
                    run_id: runRow.run_id,
                    title,
                    why,
                    ask,
                    link: link === "" ? null : link,
                    source: source ?? null,
                    status: earlier.status,
                    created_at: earlier.createdAt,
                    resolved_at: earlier.resolvedAt,
                  },
                ),
              };
            }
            const inserted = yield* insertSuggestion(sql, {
              botId,
              runId: runRow.run_id,
              title,
              why,
              ask,
              ...(link === "" ? {} : { link }),
              ...(source === undefined ? {} : { source }),
              createdAt: nowIso,
            });
            return { ok: true as const, suggestion: inserted };
          }),
        );
      });

      const lookAroundStateOrNull = (botId: string) =>
        withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) => getLookState(sql, botId, "look-around")),
        );

      const finalizeLookAroundRun = Effect.fnUntraced(function* (input: {
        readonly botId: string;
        readonly runId: string;
        readonly nowMillis: number;
        readonly nextDueAt: number;
        readonly failure: string | null;
        readonly quiet: boolean;
      }) {
        const nowIso = isoFromMillis(input.nowMillis);
        return yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const existing = yield* getLookState(sql, input.botId, "look-around");
            const base = existing ?? { ...DEFAULT_LOOK_STATE };
            let nextState: BotLookAroundRecordState;
            let failed = false;
            if (input.failure === null) {
              nextState = {
                ...base,
                consecutiveFailures: 0,
                suppressed: false,
                lastOutcome: "success",
                lastError: null,
                lastLookedAt: nowIso,
                nextDueAt: isoFromMillis(input.nextDueAt),
                updatedAt: nowIso,
              };
            } else {
              const failures = base.consecutiveFailures + 1;
              const disabled = base.disabled || failures >= LOOK_FAILURES_TO_TURN_OFF;
              nextState = {
                ...base,
                consecutiveFailures: failures,
                suppressed: failures > 1,
                disabled,
                disabledReason: disabled
                  ? (base.disabledReason ?? input.failure)
                  : base.disabledReason,
                lastOutcome: "failure",
                lastError: input.failure,
                updatedAt: nowIso,
              };
              failed = true;
            }
            const updated = yield* sql<RunRow>`
              UPDATE bot_automation_runs
              SET
                status = ${failed ? "dispatch_failed" : "completed"},
                delivery_status = ${failed ? "not_applicable" : "noted"},
                execution_status = ${failed ? "failed" : input.quiet ? "quiet" : "completed"},
                error_code = ${failed ? "look_around_failed" : null},
                error_message = ${input.failure},
                result_note = ${
                  failed
                    ? null
                    : input.quiet
                      ? "Look around finished quietly."
                      : "Look around finished."
                },
                started_at = COALESCE(started_at, ${nowIso}),
                finished_at = ${nowIso},
                updated_at = ${nowIso}
              WHERE run_id = ${input.runId}
              RETURNING *
            `;
            const stored = yield* upsertLookState(sql, {
              botId: input.botId,
              kind: "look-around",
              consecutiveFailures: nextState.consecutiveFailures,
              suppressed: nextState.suppressed,
              disabled: nextState.disabled,
              disabledReason: nextState.disabledReason,
              lastOutcome: nextState.lastOutcome,
              lastError: nextState.lastError,
              lastRunId: input.runId,
              lastLookedAt: nextState.lastLookedAt,
              nextDueAt: nextState.nextDueAt,
              usageLimitedUntil: nextState.usageLimitedUntil,
              updatedAt: nowIso,
            });
            return {
              run: updated[0] === undefined ? null : rowToRun(updated[0]),
              state: stored,
              failures: nextState.consecutiveFailures,
              disabled: nextState.disabled,
            };
          }),
        );
      });

      const performLookAround = Effect.fnUntraced(function* (input: {
        readonly bot: BotRepository.BotRecord;
        readonly setting: BotLookAroundSetting | null;
        readonly focus: string | null;
        readonly slotMillis: number;
        readonly nowMillis: number;
        readonly epoch: number;
        readonly requireRunner: boolean;
      }): Effect.fn.Return<RunLookAroundResult, BotAutomationServiceError> {
        const botId = input.bot.botId;
        const nowMillis = input.nowMillis;
        const settings =
          input.setting ??
          (yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) => getProactiveSettingsSql(sql, botId)),
          ))?.lookAround ??
          null;
        const setting: BotLookAroundSetting = settings ?? { on: true };
        const focus =
          input.focus !== null && input.focus.trim() !== ""
            ? input.focus.trim()
            : setting.focus === undefined || setting.focus.trim() === ""
              ? null
              : setting.focus.trim();
        const nextDueAt = nextLookAroundDueAt(setting, input.slotMillis, nowMillis);
        const history = lookHistoryFor(yield* readSuggestionRowsFor(botId), nowMillis);
        const observedThreads =
          options.observeOpenThreads === undefined ? [] : yield* options.observeOpenThreads(botId);
        const prompt = BotLookAroundPrompt.lookAroundPrompt({
          focus: focus ?? "",
          history,
          observedThreads,
        });
        const runner = options.dispatchLookAround;
        if (runner === undefined) {
          const state = yield* lookAroundStateOrNull(botId);
          if (input.requireRunner) {
            return {
              outcome: "runner_unavailable",
              botId,
              run: null,
              prompt,
              failures: state?.consecutiveFailures ?? 0,
              disabled: state?.disabled ?? false,
              error: "No look-around runner is configured on this server.",
              suggestions: [],
            };
          }
          // A harness without a model runner keeps the deterministic read-only review.
          const suggestions = yield* collectLookAroundSuggestions(input.bot, nowMillis);
          const recorded = yield* recordLookAroundOutcome(botId, {
            outcome: "success",
            nowMillis,
            nextDueAt,
            suggestions,
            modelWoken: false,
          });
          return {
            outcome: "completed",
            botId,
            run: recorded.run,
            prompt,
            failures: recorded.failures,
            disabled: recorded.disabled,
            error: null,
            suggestions: recorded.suggestions,
          };
        }
        const nowIso = isoFromMillis(nowMillis);
        const inserted = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            insertRun(sql, {
              automationId: lookAroundAutomationId(botId),
              botId,
              trigger: "look-around",
              dedupeKey: `look-around:run:${botId}:${nowMillis}:${NodeCrypto.randomUUID()}`,
              status: "dispatching",
              scheduledFor: nowIso,
              wakeBot: true,
              modelWoken: true,
              deliveryStatus: "not_applicable",
              context: { kind: "look-around", focus, prompt },
              epoch: input.epoch,
              createdAt: nowIso,
            }),
          ),
        );
        const dispatched = yield* runner({
          botId,
          prompt,
          runId: inserted.run.runId,
          focus,
          nextDueAt,
        }).pipe(
          Effect.map((receipt) => ({ ok: true as const, receipt: receipt ?? null })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error: error.message })),
        );
        if (
          dispatched.ok &&
          dispatched.receipt !== null &&
          dispatched.receipt.finalReply === undefined
        ) {
          const receipt = dispatched.receipt;
          const dispatchedRun = yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              markRunDispatched(
                sql,
                inserted.run.runId,
                {
                  executionChatId: receipt.chatId ?? "",
                  deliveryChatId: null,
                  targetDestination: "home",
                  nativeEnvironmentId: receipt.environmentId ?? null,
                  nativeThreadId: receipt.threadId ?? null,
                  nativeRunId: receipt.runId ?? null,
                  nativeCommandId: receipt.commandId ?? null,
                  nativeUserMessageId: receipt.userMessageId ?? null,
                },
                nowIso,
              ),
            ),
          );
          const state = yield* lookAroundStateOrNull(botId);
          return {
            outcome: "completed",
            botId,
            run: dispatchedRun ?? inserted.run,
            prompt,
            failures: state?.consecutiveFailures ?? 0,
            disabled: state?.disabled ?? false,
            error: null,
            suggestions: [],
          };
        }
        const failure = dispatched.ok ? null : dispatched.error;
        const finalReply = dispatched.ok ? (dispatched.receipt?.finalReply ?? null) : null;
        const quiet = finalReply !== null && isQuietBotResult(finalReply);
        const finalized = yield* finalizeLookAroundRun({
          botId,
          runId: inserted.run.runId,
          nowMillis,
          nextDueAt,
          failure,
          quiet,
        });
        const suggestions = (yield* readSuggestionRowsFor(botId)).filter(
          (suggestion) => suggestion.runId === inserted.run.runId,
        );
        return {
          outcome:
            failure !== null
              ? ("failed" as const)
              : quiet
                ? ("quiet" as const)
                : ("completed" as const),
          botId,
          run: finalized.run,
          prompt,
          failures: finalized.failures,
          disabled: finalized.disabled,
          error: failure,
          suggestions,
        };
      });

      const runLookAroundNow = Effect.fnUntraced(function* (
        botId: string,
        runOptions?: RunLookAroundOptions,
      ): Effect.fn.Return<RunLookAroundResult, BotAutomationServiceError> {
        yield* assertExpectedEpoch(botId, runOptions?.expectedEpoch);
        const bot = yield* repository.getBot(botId);
        const nowMillis = runOptions?.nowMillis ?? (yield* nowMillisEffect);
        const state = yield* lookAroundStateOrNull(botId);
        const failures = state?.consecutiveFailures ?? 0;
        if (state?.disabled === true) {
          return {
            outcome: "disabled",
            botId,
            run: null,
            prompt: "",
            failures,
            disabled: true,
            error: state.disabledReason,
            suggestions: [],
          };
        }
        const limitedUntil = state === null ? null : millisFromIso(state.usageLimitedUntil);
        if (limitedUntil !== null && limitedUntil > nowMillis) {
          return {
            outcome: "quota",
            botId,
            run: null,
            prompt: "",
            failures,
            disabled: false,
            error: null,
            suggestions: [],
          };
        }
        const nextDue = state === null ? null : millisFromIso(state.nextDueAt);
        return yield* performLookAround({
          bot,
          setting: null,
          focus: runOptions?.focus ?? null,
          slotMillis: nextDue === null ? nowMillis : Math.min(nextDue, nowMillis),
          nowMillis,
          epoch: bot.activeEpoch,
          requireRunner: true,
        });
      });

      const recordTidyUpFailureState = Effect.fnUntraced(function* (
        botId: string,
        existing: BotLookAroundStateRecord | null,
        error: string,
        nowMillis: number,
      ) {
        const failures = (existing?.consecutiveFailures ?? 0) + 1;
        const disabled = existing?.disabled === true || failures >= LOOK_FAILURES_TO_TURN_OFF;
        const nowIso = isoFromMillis(nowMillis);
        yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            upsertLookState(sql, {
              botId,
              kind: "tidy-up",
              consecutiveFailures: failures,
              suppressed: failures > 1,
              disabled,
              disabledReason: disabled ? (existing?.disabledReason ?? error) : null,
              lastOutcome: "failure",
              lastError: error,
              lastRunId: existing?.lastRunId ?? null,
              lastLookedAt: existing?.lastLookedAt ?? null,
              nextDueAt: existing?.nextDueAt ?? null,
              usageLimitedUntil: existing?.usageLimitedUntil ?? null,
              updatedAt: nowIso,
            }),
          ),
        );
      });

      const runProactiveMaintenance = Effect.fnUntraced(function* (
        bots: ReadonlyArray<BotRepository.BotRecord>,
        nowMillis: number,
        nowIso: string,
        knownEligibility?: ReadonlyMap<string, BotExecutionEligibility>,
      ) {
        const proactiveRuns: Array<BotAutomationRunRecord> = [];
        interface LookCandidate {
          readonly bot: BotRepository.BotRecord;
          readonly setting: BotLookAroundSetting;
          readonly state: BotLookAroundStateRecord;
          readonly dueAt: number;
          readonly epoch: number;
        }
        interface TidyCandidate {
          readonly bot: BotRepository.BotRecord;
          readonly setting: BotTidyUpSetting;
          readonly state: BotLookAroundStateRecord | null;
          readonly dueAt: number;
          readonly epoch: number;
        }
        const lookCandidates: Array<LookCandidate> = [];
        const tidyCandidates: Array<TidyCandidate> = [];

        const loadState = (botId: string, kind: "look-around" | "tidy-up") =>
          withSql(Effect.flatMap(SqlClient.SqlClient, (sql) => getLookState(sql, botId, kind)));

        const armState = (
          botId: string,
          kind: "look-around" | "tidy-up",
          existing: BotLookAroundStateRecord | null,
          nextDueAt: number,
        ) =>
          withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              upsertLookState(sql, {
                botId,
                kind,
                consecutiveFailures: existing?.consecutiveFailures ?? 0,
                suppressed: existing?.suppressed ?? false,
                disabled: existing?.disabled ?? false,
                disabledReason: existing?.disabledReason ?? null,
                lastOutcome: existing?.lastOutcome ?? null,
                lastError: existing?.lastError ?? null,
                lastRunId: existing?.lastRunId ?? null,
                lastLookedAt: existing?.lastLookedAt ?? null,
                nextDueAt: isoFromMillis(nextDueAt),
                usageLimitedUntil: existing?.usageLimitedUntil ?? null,
                updatedAt: nowIso,
              }),
            ),
          );

        const logProactiveWarning = (message: string, botId: string, cause: unknown) =>
          Effect.logWarning(message, { botId, cause });

        for (const bot of bots) {
          if (bot.status !== "active") continue;
          const prepared = yield* Effect.gen(function* () {
            const eligibility =
              knownEligibility?.get(bot.botId) ?? (yield* getEligibility(bot.botId));
            if (!eligibility.eligible) return null;
            const settings = yield* withSql(
              Effect.flatMap(SqlClient.SqlClient, (sql) => getProactiveSettingsSql(sql, bot.botId)),
            );
            if (settings === null) return null;
            return { settings, epoch: eligibility.activeEpoch };
          }).pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                logProactiveWarning(
                  "Proactive maintenance could not inspect bot",
                  bot.botId,
                  cause,
                ).pipe(Effect.as(null)),
            ),
          );
          if (prepared === null) continue;

          const lookSetting = prepared.settings.lookAround;
          if (
            lookSetting !== null &&
            lookSetting.on &&
            (lookSetting.since === undefined || nowMillis >= lookSetting.since)
          ) {
            yield* Effect.gen(function* () {
              const state = yield* loadState(bot.botId, "look-around");
              if (state !== null && state.disabled) return;
              if (
                state !== null &&
                state.usageLimitedUntil !== null &&
                (millisFromIso(state.usageLimitedUntil) ?? 0) > nowMillis
              ) {
                return;
              }
              const dueAt = millisFromIso(state?.nextDueAt);
              if (dueAt === null) {
                yield* armState(
                  bot.botId,
                  "look-around",
                  state,
                  nextLookAroundDueAt(lookSetting, null, nowMillis),
                );
                return;
              }
              if (dueAt > nowMillis) return;
              if (
                !hasProactiveSchedule(lookSetting) &&
                lookSetting.weekdaysOnly !== false &&
                isWeekendUtc(nowMillis)
              ) {
                return;
              }
              const inFlight = yield* withSql(
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (sql) => sql<{ readonly run_id: string }>`
                  SELECT run_id FROM bot_automation_runs
                  WHERE automation_id = ${lookAroundAutomationId(bot.botId)}
                    AND status IN ('pending', 'dispatching', 'dispatched')
                  LIMIT 1
                `,
                ),
              );
              if (inFlight.length > 0) return;
              lookCandidates.push({
                bot,
                setting: lookSetting,
                epoch: prepared.epoch,
                state: state ?? {
                  botId: bot.botId,
                  kind: "look-around",
                  consecutiveFailures: 0,
                  suppressed: false,
                  disabled: false,
                  disabledReason: null,
                  lastOutcome: null,
                  lastError: null,
                  lastRunId: null,
                  lastLookedAt: null,
                  nextDueAt: null,
                  usageLimitedUntil: null,
                  updatedAt: nowIso,
                },
                dueAt,
              });
            }).pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  logProactiveWarning(
                    "Proactive look-around could not be prepared",
                    bot.botId,
                    cause,
                  ),
              ),
            );
          }

          const tidySetting = prepared.settings.tidyUp;
          if (
            tidySetting !== null &&
            tidySetting.on &&
            (tidySetting.since === undefined || nowMillis >= tidySetting.since)
          ) {
            yield* Effect.gen(function* () {
              const state = yield* loadState(bot.botId, "tidy-up");
              if (state !== null && state.disabled) return;
              const dueAt = millisFromIso(state?.nextDueAt);
              if (dueAt === null) {
                yield* armState(
                  bot.botId,
                  "tidy-up",
                  state,
                  firstTidyUpSlotAfter(tidySetting, nowMillis),
                );
                return;
              }
              if (dueAt > nowMillis) return;
              tidyCandidates.push({
                bot,
                setting: tidySetting,
                state,
                dueAt,
                epoch: prepared.epoch,
              });
            }).pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  logProactiveWarning("Proactive tidy-up could not be prepared", bot.botId, cause),
              ),
            );
          }
        }

        const byDueThenBot = (
          a: { readonly bot: BotRepository.BotRecord; readonly dueAt: number },
          b: { readonly bot: BotRepository.BotRecord; readonly dueAt: number },
        ): number =>
          a.dueAt - b.dueAt ||
          a.bot.createdAt.localeCompare(b.bot.createdAt) ||
          a.bot.botId.localeCompare(b.bot.botId);

        lookCandidates.sort(byDueThenBot);
        for (const candidate of lookCandidates.slice(0, PROACTIVE_LOOK_AROUND_TICK_CAP)) {
          const run = yield* Effect.gen(function* () {
            const liveEligibility = yield* getEligibility(candidate.bot.botId);
            if (!liveEligibility.eligible || liveEligibility.activeEpoch !== candidate.epoch) {
              return null;
            }
            const result = yield* performLookAround({
              bot: candidate.bot,
              setting: candidate.setting,
              focus: null,
              slotMillis: candidate.dueAt,
              nowMillis,
              epoch: candidate.epoch,
              requireRunner: false,
            });
            return result.run;
          }).pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.gen(function* () {
                  yield* logProactiveWarning(
                    "Proactive look-around failed",
                    candidate.bot.botId,
                    cause,
                  );
                  const failed = yield* recordLookAroundOutcome(candidate.bot.botId, {
                    outcome: "failure",
                    error: proactiveErrorMessage(cause),
                    nowMillis,
                  }).pipe(
                    Effect.catchCauseIf(
                      (failureCause) => !Cause.hasInterruptsOnly(failureCause),
                      (failureCause) =>
                        logProactiveWarning(
                          "Proactive look-around failure could not be recorded",
                          candidate.bot.botId,
                          failureCause,
                        ).pipe(Effect.as(null)),
                    ),
                  );
                  return failed === null ? null : failed.run;
                }),
            ),
          );
          if (run !== null) {
            proactiveRuns.push(run);
          }
        }

        tidyCandidates.sort(byDueThenBot);
        for (const candidate of tidyCandidates.slice(0, PROACTIVE_TIDY_UP_TICK_CAP)) {
          const run = yield* Effect.gen(function* () {
            const memory = yield* repository.readHomeFile(candidate.bot.botId, "MEMORY.md");
            const original = memory.content;
            const tidied = original === null ? null : tidyMemoryContent(original);
            let runRecord: BotAutomationRunRecord;
            if (options.runTidyUpModelTurn !== undefined) {
              const result = yield* performTidyUp(candidate.bot.botId, {
                path: "MEMORY.md",
                baseVersion: memory.revision,
                clientRequestId: `proactive-tidy:${candidate.bot.botId}:${candidate.dueAt}`,
                expectedEpoch: candidate.epoch,
                nowMillis,
              });
              runRecord = result.run;
            } else if (original === null || tidied === null || tidied === original) {
              const inserted = yield* withSql(
                Effect.flatMap(SqlClient.SqlClient, (sql) =>
                  insertRun(sql, {
                    automationId: tidyUpAutomationId(candidate.bot.botId),
                    botId: candidate.bot.botId,
                    trigger: "tidy-up",
                    dedupeKey: `tidy-up:slot:${candidate.dueAt}`,
                    status: "completed",
                    scheduledFor: isoFromMillis(candidate.dueAt),
                    wakeBot: false,
                    modelWoken: false,
                    deliveryStatus: "noted",
                    resultNote:
                      original === null
                        ? "Tidy-up found no MEMORY.md to tidy."
                        : "Tidy-up found MEMORY.md already tidy.",
                    context: {
                      kind: "tidy-up",
                      path: "MEMORY.md",
                      revision: memory.revision,
                      changed: false,
                    },
                    epoch: candidate.epoch,
                    createdAt: nowIso,
                    finishedAt: nowIso,
                  }),
                ),
              );
              runRecord = inserted.run;
            } else {
              const result = yield* performTidyUp(candidate.bot.botId, {
                path: "MEMORY.md",
                content: tidied,
                baseVersion: memory.revision,
                clientRequestId: `proactive-tidy:${candidate.bot.botId}:${candidate.dueAt}`,
                expectedEpoch: candidate.epoch,
              });
              runRecord = result.run;
            }
            yield* withSql(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                upsertLookState(sql, {
                  botId: candidate.bot.botId,
                  kind: "tidy-up",
                  consecutiveFailures: 0,
                  suppressed: false,
                  disabled: candidate.state?.disabled ?? false,
                  disabledReason: candidate.state?.disabledReason ?? null,
                  lastOutcome: "success",
                  lastError: null,
                  lastRunId: runRecord.runId,
                  lastLookedAt: nowIso,
                  nextDueAt: isoFromMillis(
                    nextTidyUpDueAt(candidate.setting, candidate.dueAt, nowMillis),
                  ),
                  usageLimitedUntil: null,
                  updatedAt: nowIso,
                }),
              ),
            );
            return runRecord;
          }).pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.gen(function* () {
                  yield* logProactiveWarning(
                    "Proactive tidy-up failed",
                    candidate.bot.botId,
                    cause,
                  );
                  yield* recordTidyUpFailureState(
                    candidate.bot.botId,
                    candidate.state,
                    proactiveErrorMessage(cause),
                    nowMillis,
                  ).pipe(
                    Effect.catchCauseIf(
                      (failureCause) => !Cause.hasInterruptsOnly(failureCause),
                      (failureCause) =>
                        logProactiveWarning(
                          "Proactive tidy-up failure could not be recorded",
                          candidate.bot.botId,
                          failureCause,
                        ),
                    ),
                  );
                  return null;
                }),
            ),
          );
          if (run !== null) {
            proactiveRuns.push(run);
          }
        }

        return proactiveRuns;
      });

      const tick: BotAutomationService["Service"]["tick"] = Effect.fnUntraced(function* (
        nowMillis: number,
        tickOptions?: TickOptions,
      ) {
        const nowIso = isoFromMillis(nowMillis);
        const bots = yield* repository.listBots();
        // A tick is the only place a simulated or skewed clock can be observed directly, so it
        // records how far each paused bot's window reached before the bot comes back.
        const pausedBots = bots.filter((bot) => bot.status !== "active");
        if (pausedBots.length > 0) {
          yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.forEach(
                pausedBots,
                (bot) => recordBotPauseWatermark(sql, bot.botId, nowMillis, nowIso),
                { discard: true },
              ),
            ),
          );
        }
        const automations: Array<BotRepository.AutomationRecord> = [];
        for (const bot of bots) {
          const listed = yield* repository.listAutomations(bot.botId).pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.logWarning("Bot automation tick could not list automations for bot", {
                  botId: bot.botId,
                  cause,
                }).pipe(Effect.as([] as ReadonlyArray<BotRepository.AutomationRecord>)),
            ),
          );
          automations.push(...listed);
        }
        const automationById = new Map(
          automations.map((automation) => [automation.automationId, automation] as const),
        );
        const eligibilityByBot = new Map<string, BotExecutionEligibility>();
        for (const bot of bots) {
          const eligibility = yield* getEligibility(bot.botId);
          eligibilityByBot.set(bot.botId, eligibility);
        }
        const planned = yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const touched = new Set<string>();
            const toDispatch: Array<{ readonly automationId: string; readonly runId: string }> = [];
            const botBoundaryByBot = new Map<string, BotResumeBoundary>();
            const getEligibilityFor = (botId: string): Effect.Effect<BotExecutionEligibility> =>
              Effect.succeed(
                eligibilityByBot.get(botId) ?? {
                  eligible: false,
                  reason: "bot_missing",
                  activeEpoch: 1,
                },
              );
            const getBotBoundaryFor = Effect.fn("BotAutomationService.tick.botBoundaryFor")(
              function* (botId: string) {
                const cached = botBoundaryByBot.get(botId);
                if (cached !== undefined) {
                  return cached;
                }
                const boundary = yield* getBotResumeBoundary(sql, botId);
                botBoundaryByBot.set(botId, boundary);
                return boundary;
              },
            );
            const pendingRows = yield* sql<RunRow>`
              SELECT * FROM bot_automation_runs
              WHERE status = 'pending'
              ORDER BY created_at ASC, run_id ASC
            `;
            for (const row of pendingRows) {
              const run = rowToRun(row);
              const automation = automationById.get(run.automationId);
              if (automation === undefined) {
                yield* markRunTerminal(
                  sql,
                  run.runId,
                  "skipped_closed",
                  "automation_not_found",
                  "The automation no longer exists.",
                  nowIso,
                );
                touched.add(run.runId);
                continue;
              }
              if (!isAutomationActive(automation)) {
                yield* markRunTerminal(
                  sql,
                  run.runId,
                  "skipped_closed",
                  "automation_not_active",
                  "The automation was stopped or closed before this run started.",
                  nowIso,
                );
                touched.add(run.runId);
                continue;
              }
              const config = readConfig(automation.config);
              const recipient = yield* resolveEffectiveRecipient(sql, automation);
              const reassignedWait =
                recipient.kind === "bot" &&
                recipient.reassigned &&
                run.trigger === "wait" &&
                isWaitAutomation(automation);
              const eligibility = yield* getEligibilityFor(automation.botId);
              if (eligibility.reason === "bot_missing" || !eligibility.eligible) {
                if (eligibility.reason === "coordinator_authority_unconfirmed") {
                  yield* markRunTerminal(
                    sql,
                    run.runId,
                    "skipped_closed",
                    "coordinator_authority_unconfirmed",
                    "The bot's Home authority could not be confirmed, so this pending run was skipped.",
                    nowIso,
                  );
                  touched.add(run.runId);
                  continue;
                }
                if (reassignedWait && eligibility.reason === "bot_paused") {
                  yield* markRunDeferredPending(
                    sql,
                    run.runId,
                    "source_bot_paused",
                    "Source bot is paused; the reassigned wait will fire when it resumes.",
                    nowIso,
                  );
                  touched.add(run.runId);
                  continue;
                }
                if (
                  eligibility.reason === "bot_missing" ||
                  eligibility.reason === "bot_paused" ||
                  eligibility.reason === "bot_archived" ||
                  eligibility.reason === "bot_not_active"
                ) {
                  yield* markRunTerminal(
                    sql,
                    run.runId,
                    "skipped_closed",
                    "bot_not_active",
                    "The bot is not active, so this pending run was skipped.",
                    nowIso,
                  );
                  if (reassignedWait) {
                    yield* archiveWaitAutomation(sql, automation.automationId, nowIso);
                  }
                  touched.add(run.runId);
                }
                continue;
              }
              if (
                tickOptions?.expectedEpoch !== undefined &&
                eligibility.activeEpoch !== tickOptions.expectedEpoch
              ) {
                continue;
              }
              if (run.epoch !== eligibility.activeEpoch) {
                yield* markRunTerminal(
                  sql,
                  run.runId,
                  "skipped_closed",
                  "stale_epoch",
                  "The bot's execution epoch changed before this run started.",
                  nowIso,
                );
                touched.add(run.runId);
                continue;
              }
              const deferredWait = isDeferredWaitRun(run, automation);
              if (recipient.kind === "bot" && recipient.reassigned) {
                const check = yield* checkRecipientEligibility(
                  sql,
                  automation.botId,
                  recipient,
                  getEligibilityFor,
                  localMachineId,
                );
                if (check.state === "defer" || check.state === "skip_terminal") {
                  yield* applyRecipientFailure(sql, {
                    automation,
                    runId: run.runId,
                    check,
                    nowIso,
                  });
                  touched.add(run.runId);
                  continue;
                }
              }
              if (!deferredWait) {
                const floorMs = automationResumeFloorMs(config);
                const boundary = yield* getBotBoundaryFor(automation.botId);
                const catchUpWindowMs =
                  config.catchUpWindowMs ?? options.catchUpWindowMs ?? DEFAULT_CATCH_UP_WINDOW_MS;
                const scheduledMs =
                  millisFromIso(run.scheduledFor) ?? millisFromIso(run.createdAt) ?? nowMillis;
                if (
                  run.trigger !== "manual" &&
                  ((floorMs !== undefined && scheduledMs < floorMs) ||
                    (!reassignedWait && isBeforeResumeBoundary(scheduledMs, boundary)))
                ) {
                  yield* markRunTerminal(
                    sql,
                    run.runId,
                    "skipped_missed",
                    "before_resume_floor",
                    "The run was scheduled before the pause/resume boundary.",
                    nowIso,
                  );
                  touched.add(run.runId);
                  continue;
                }
                if (nowMillis - scheduledMs > catchUpWindowMs) {
                  yield* markRunTerminal(
                    sql,
                    run.runId,
                    "skipped_missed",
                    "catch_up_expired",
                    "The run missed its catch-up window.",
                    nowIso,
                  );
                  touched.add(run.runId);
                  continue;
                }
              }
              toDispatch.push({ automationId: automation.automationId, runId: run.runId });
            }
            const inflightRows = yield* sql<RunRow>`
              SELECT * FROM bot_automation_runs
              WHERE status IN ('dispatching', 'dispatched')
              ORDER BY created_at ASC, run_id ASC
            `;
            for (const row of inflightRows) {
              const run = rowToRun(row);
              const automation = automationById.get(run.automationId);
              const config = automation ? readConfig(automation.config) : undefined;
              const hangTimeoutMs =
                config?.hangTimeoutMs ?? options.hangTimeoutMs ?? DEFAULT_HANG_TIMEOUT_MS;
              const inflightSince =
                millisFromIso(run.dispatchedAt) ??
                millisFromIso(run.startedAt) ??
                millisFromIso(run.updatedAt) ??
                millisFromIso(run.createdAt) ??
                nowMillis;
              if (nowMillis - inflightSince >= hangTimeoutMs) {
                const rows = yield* sql<RunRow>`
                  UPDATE bot_automation_runs
                  SET
                    status = 'frozen_unknown',
                    error_code = 'delivery_result_unknown',
                    error_message = ${"The run stopped responding; its delivery result is unknown."},
                    finished_at = COALESCE(finished_at, ${nowIso}),
                    updated_at = ${nowIso}
                  WHERE run_id = ${run.runId} AND status IN ('dispatching', 'dispatched')
                  RETURNING *
                `;
                if (rows[0] !== undefined) {
                  touched.add(run.runId);
                }
              }
            }
            for (const automation of automations) {
              const attempt = yield* Effect.gen(function* () {
                if (!isAutomationActive(automation)) {
                  return;
                }
                const config = readConfig(automation.config);
                const eligibility = yield* getEligibilityFor(automation.botId);
                if (!eligibility.eligible) {
                  const waitBy = config.once?.by;
                  if (
                    isWaitAutomation(automation) &&
                    typeof waitBy === "number" &&
                    waitBy <= nowMillis &&
                    (eligibility.reason === "bot_paused" ||
                      eligibility.reason === "bot_archived" ||
                      eligibility.reason === "bot_missing")
                  ) {
                    const recipient = yield* resolveEffectiveRecipient(sql, automation);
                    if (
                      recipient.kind === "bot" &&
                      recipient.reassigned &&
                      !(yield* waitAutomationAlreadyEnded(sql, automation.automationId))
                    ) {
                      const itemId = config.itemId ?? config.once?.itemId ?? null;
                      if (eligibility.reason === "bot_paused") {
                        const inserted = yield* insertWaitRun(sql, {
                          automation,
                          by: waitBy,
                          itemId,
                          status: "pending",
                          deliveryStatus: "pending",
                          errorCode: "source_bot_paused",
                          errorMessage: "Source bot is paused; waiting to resume.",
                          epoch: eligibility.activeEpoch,
                          nowIso,
                        });
                        touched.add(inserted.run.runId);
                      } else {
                        const inserted = yield* insertWaitRun(sql, {
                          automation,
                          by: waitBy,
                          itemId,
                          status: "skipped_closed",
                          endReason: eligibility.reason,
                          errorCode: eligibility.reason,
                          errorMessage:
                            eligibility.reason === "bot_archived"
                              ? "The source bot is archived, so the reassigned wait was skipped."
                              : "The source bot no longer exists, so the reassigned wait was skipped.",
                          epoch: eligibility.activeEpoch,
                          nowIso,
                          finished: true,
                        });
                        touched.add(inserted.run.runId);
                        yield* archiveWaitAutomation(sql, automation.automationId, nowIso);
                      }
                    }
                  }
                  return;
                }
                if (
                  tickOptions?.expectedEpoch !== undefined &&
                  eligibility.activeEpoch !== tickOptions.expectedEpoch
                ) {
                  return;
                }
                const floorMs = automationResumeFloorMs(config);
                const boundary = yield* getBotBoundaryFor(automation.botId);
                if (isWaitAutomation(automation)) {
                  const by = config.once?.by;
                  if (typeof by !== "number" || by > nowMillis) {
                    return;
                  }
                  if (yield* waitAutomationAlreadyEnded(sql, automation.automationId)) {
                    return;
                  }
                  const itemId = config.itemId ?? config.once?.itemId ?? null;
                  const recipient = yield* resolveEffectiveRecipient(sql, automation);
                  const reassignedWait = recipient.kind === "bot" && recipient.reassigned;
                  if (
                    (floorMs !== undefined && by < floorMs) ||
                    (!reassignedWait && isBeforeResumeBoundary(by, boundary))
                  ) {
                    const skipped = yield* insertWaitRun(sql, {
                      automation,
                      by,
                      itemId,
                      status: "skipped_missed",
                      endReason: "before_resume_floor",
                      errorCode: "before_resume_floor",
                      errorMessage: "The wait ended inside a paused window before resume.",
                      epoch: eligibility.activeEpoch,
                      nowIso,
                      finished: true,
                    });
                    touched.add(skipped.run.runId);
                    yield* archiveWaitAutomation(sql, automation.automationId, nowIso);
                    return;
                  }
                  if (recipient.kind === "bot" && recipient.reassigned) {
                    const check = yield* checkRecipientEligibility(
                      sql,
                      automation.botId,
                      recipient,
                      getEligibilityFor,
                      localMachineId,
                    );
                    if (check.state === "defer") {
                      const inserted = yield* insertWaitRun(sql, {
                        automation,
                        by,
                        itemId,
                        status: "pending",
                        deliveryStatus: "pending",
                        errorCode: check.code,
                        errorMessage: check.message,
                        epoch: eligibility.activeEpoch,
                        nowIso,
                      });
                      touched.add(inserted.run.runId);
                      return;
                    }
                    if (check.state === "skip_terminal") {
                      const inserted = yield* insertWaitRun(sql, {
                        automation,
                        by,
                        itemId,
                        status: "skipped_closed",
                        endReason: check.code,
                        errorCode: check.code,
                        errorMessage: check.message,
                        epoch: eligibility.activeEpoch,
                        nowIso,
                        finished: true,
                      });
                      touched.add(inserted.run.runId);
                      yield* archiveWaitAutomation(sql, automation.automationId, nowIso);
                      return;
                    }
                  }
                  const inserted = yield* insertWaitRun(sql, {
                    automation,
                    by,
                    itemId,
                    status: "pending",
                    epoch: eligibility.activeEpoch,
                    nowIso,
                  });
                  touched.add(inserted.run.runId);
                  if (inserted.inserted) {
                    toDispatch.push({
                      automationId: automation.automationId,
                      runId: inserted.run.runId,
                    });
                  }
                  return;
                }
                if (!automation.schedule || automation.schedule.trim().length === 0) {
                  return;
                }
                const dtstart =
                  typeof config.dtstart === "number"
                    ? config.dtstart
                    : (millisFromIso(automation.createdAt) ?? nowMillis);
                const latest = safeLatestOccurrence(
                  automation.schedule,
                  dtstart,
                  nowMillis,
                  automation.timeZone,
                );
                if (latest === null) {
                  return;
                }
                if (
                  (floorMs !== undefined && latest < floorMs) ||
                  isBeforeResumeBoundary(latest, boundary)
                ) {
                  return;
                }
                const dedupeKey = `scheduled:${latest}`;
                const existing = yield* findRunByDedupe(sql, automation.automationId, dedupeKey);
                if (existing !== null) {
                  return;
                }
                const recipient = yield* resolveEffectiveRecipient(sql, automation);
                if (recipient.kind === "bot" && recipient.reassigned) {
                  const check = yield* checkRecipientEligibility(
                    sql,
                    automation.botId,
                    recipient,
                    getEligibilityFor,
                    localMachineId,
                  );
                  if (check.state === "defer" || check.state === "skip_terminal") {
                    // Do not queue a recurring run for a target that cannot start it; otherwise
                    // every stalled tick would accumulate a backlog that bursts on resume.
                    const next = safeNextOccurrence(
                      automation.schedule,
                      dtstart,
                      nowMillis,
                      automation.timeZone,
                    );
                    if (next !== null) {
                      yield* sql`
                        UPDATE automations
                        SET next_run_at = ${isoFromMillis(next)}
                        WHERE automation_id = ${automation.automationId}
                      `;
                    }
                    return;
                  }
                }
                const itemId = config.itemId ?? null;
                const inserted = yield* insertRun(sql, {
                  automationId: automation.automationId,
                  botId: automation.botId,
                  trigger: "scheduled",
                  dedupeKey,
                  status: "pending",
                  scheduledFor: isoFromMillis(latest),
                  wakeBot: config.wakeBot ?? true,
                  itemId,
                  context: { ...automation.config },
                  epoch: eligibility.activeEpoch,
                  createdAt: nowIso,
                });
                touched.add(inserted.run.runId);
                if (inserted.inserted) {
                  toDispatch.push({
                    automationId: automation.automationId,
                    runId: inserted.run.runId,
                  });
                }
                const next = safeNextOccurrence(
                  automation.schedule,
                  dtstart,
                  nowMillis,
                  automation.timeZone,
                );
                if (next !== null) {
                  yield* sql`
                    UPDATE automations
                    SET next_run_at = ${isoFromMillis(next)}
                    WHERE automation_id = ${automation.automationId}
                  `;
                }
              }).pipe(Effect.exit);
              if (Exit.isFailure(attempt)) {
                if (Cause.hasInterruptsOnly(attempt.cause)) {
                  return yield* Effect.failCause(attempt.cause);
                }
                yield* Effect.logWarning("Bot automation tick skipped an automation", {
                  automationId: automation.automationId,
                  botId: automation.botId,
                  cause: attempt.cause,
                });
              }
            }
            return { touched: [...touched], toDispatch };
          }),
        );
        const results = new Map<string, BotAutomationRunRecord>();
        const loadTouched = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
          if (ids.length === 0) {
            return;
          }
          const records = yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const found: Array<BotAutomationRunRecord> = [];
              for (const id of ids) {
                const rows = yield* getRunRow(sql, id);
                if (rows[0] !== undefined) {
                  found.push(rowToRun(rows[0]));
                }
              }
              return found;
            }),
          );
          for (const record of records) {
            results.set(record.runId, record);
          }
        });
        yield* loadTouched(planned.touched);
        if (tickOptions?.dispatch !== false && planned.toDispatch.length > 0) {
          yield* Effect.forEach(
            planned.toDispatch,
            (entry) =>
              Effect.gen(function* () {
                const automation = automationById.get(entry.automationId);
                if (automation === undefined) {
                  return;
                }
                const attempt = yield* Effect.exit(
                  dispatchIsolated(automation, entry.runId, nowMillis),
                );
                if (Exit.isSuccess(attempt)) {
                  results.set(attempt.value.runId, attempt.value);
                  return;
                }
                if (Cause.hasInterruptsOnly(attempt.cause)) {
                  return yield* Effect.failCause(attempt.cause);
                }
                yield* Effect.logWarning("Bot automation tick could not dispatch a due run", {
                  automationId: entry.automationId,
                  runId: entry.runId,
                  cause: attempt.cause,
                });
              }),
            { concurrency: "unbounded", discard: true },
          );
        }
        const proactiveRuns = yield* runProactiveMaintenance(
          bots,
          nowMillis,
          nowIso,
          eligibilityByBot,
        ).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("Bot automation tick proactive maintenance failed", {
                cause,
              }).pipe(Effect.as([] as ReadonlyArray<BotAutomationRunRecord>)),
          ),
        );
        for (const run of proactiveRuns) {
          results.set(run.runId, run);
        }
        const prWatchBridge =
          Option.getOrUndefined(injectedPrWatchBridge) ??
          Option.getOrUndefined(yield* Effect.serviceOption(BotPrWatchBridge.BotPrWatchBridge));
        if (prWatchBridge !== undefined) {
          // A machine switch carries open waits but not the machine-local watch table, so rebuild
          // every watch its surviving wait still names before expiring anything: a moved bot keeps
          // watching instead of silently forgetting.
          for (const bot of bots) {
            const recovered = yield* Effect.exit(prWatchBridge.recoverWatchesFromWaits(bot.botId));
            if (Exit.isFailure(recovered)) {
              if (Cause.hasInterruptsOnly(recovered.cause)) {
                return yield* Effect.interrupt;
              }
              yield* Effect.logWarning("Bot automation tick could not recover PR watches", {
                botId: bot.botId,
                cause: recovered.cause,
              });
            }
          }
          const expired = yield* Effect.exit(prWatchBridge.expireDueWatches(nowIso));
          if (Exit.isFailure(expired)) {
            if (Cause.hasInterruptsOnly(expired.cause)) {
              return yield* Effect.interrupt;
            }
            yield* Effect.logWarning("Bot automation tick could not expire PR watches", {
              cause: expired.cause,
            });
          }
        }
        return [...results.values()];
      });

      const assertChatOwnedByBot = Effect.fnUntraced(function* (
        botId: string,
        field: string,
        chatId: string | null | undefined,
      ) {
        const trimmed = chatId?.trim();
        if (trimmed === undefined || trimmed.length === 0) return;
        const rows = yield* withSql(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ readonly bot_id: string }>`
            SELECT bot_id FROM chats WHERE chat_id = ${trimmed} LIMIT 1
          `,
          ),
        );
        const chat = rows[0];
        if (chat === undefined) {
          return yield* new BotRepository.BotValidationError({
            field,
            reason: `chat ${trimmed} was not found`,
          });
        }
        if (chat.bot_id !== botId) {
          return yield* new BotRepository.BotValidationError({
            field,
            reason: "chat belongs to another bot",
          });
        }
      });

      const assertAutomationPreconditions = Effect.fnUntraced(function* (
        automation: BotRepository.AutomationRecord,
      ) {
        const ruleError = automationRuleError({
          schedule: automation.schedule,
          timeZone: automation.timeZone,
        });
        if (ruleError !== null) {
          return yield* ruleError;
        }
        const missingPlatform = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            missingConnectorPlatformSql(sql, automation),
          ),
        );
        if (missingPlatform !== undefined) {
          return yield* new BotAutomationConnectorMissingError({
            botId: automation.botId,
            platform: missingPlatform,
          });
        }
      });

      const saveAutomation: BotAutomationService["Service"]["saveAutomation"] = Effect.fnUntraced(
        function* (input: SaveAutomationInput) {
          const timeZone = input.timeZone.trim();
          const rawSchedule = input.schedule?.trim() ?? "";
          const lowerSchedule = rawSchedule.toLowerCase();
          const explicitKind = input.kind?.trim().toLowerCase() ?? "";
          const wantsEvent =
            input.triggerKind === "event" ||
            lowerSchedule.startsWith("event:") ||
            (normalizeEventSource(input.eventSource) !== null && rawSchedule.length === 0);
          const wantsOnce =
            !wantsEvent &&
            (input.triggerKind === "once" ||
              explicitKind === "once" ||
              lowerSchedule.startsWith("once:") ||
              (input.onceAt?.trim() ?? "").length > 0);
          const eventSource = wantsOnce
            ? null
            : (normalizeEventSource(input.eventSource) ??
              (lowerSchedule.startsWith("event:")
                ? normalizeEventSource(rawSchedule.slice("event:".length))
                : null));
          if (wantsEvent && (eventSource === null || eventSource.length === 0)) {
            return yield* new BotRepository.BotValidationError({
              field: "eventSource",
              reason: "an event automation needs an event source",
            });
          }
          let onceAt: string | null = null;
          let onceMillis: number | null = null;
          if (wantsOnce) {
            const fromSchedule = lowerSchedule.startsWith("once:")
              ? rawSchedule.slice("once:".length).trim()
              : "";
            const rawOnce =
              (input.onceAt?.trim() ?? "") ||
              fromSchedule ||
              (rawSchedule.startsWith("once:") ? "" : rawSchedule);
            const millis = parseOnceAtMillis(rawOnce);
            if (millis === null) {
              return yield* new BotRepository.BotValidationError({
                field: "onceAt",
                reason: "must be an ISO date and time with a UTC or offset suffix",
              });
            }
            onceMillis = millis;
            onceAt = isoFromMillis(millis);
          }
          const triggerKind: "schedule" | "event" | "once" = wantsEvent
            ? "event"
            : wantsOnce
              ? "once"
              : "schedule";
          const ruleError = automationRuleError({
            name: input.name,
            schedule: triggerKind === "schedule" ? input.schedule : null,
            timeZone: input.timeZone,
          });
          if (ruleError !== null) {
            return yield* ruleError;
          }
          const sanitizedConfig = sanitizeAutomationConfig(input.config ?? {});
          if (
            typeof sanitizedConfig.executionChatId === "string" &&
            sanitizedConfig.executionChatId.trim().length > 0
          ) {
            yield* assertChatOwnedByBot(
              input.botId,
              "config.executionChatId",
              sanitizedConfig.executionChatId,
            );
          }
          if (
            typeof sanitizedConfig.deliveryChatId === "string" &&
            sanitizedConfig.deliveryChatId.trim().length > 0
          ) {
            yield* assertChatOwnedByBot(
              input.botId,
              "config.deliveryChatId",
              sanitizedConfig.deliveryChatId,
            );
          }
          if (input.expectedEpoch !== undefined) {
            yield* assertExpectedEpoch(input.botId, input.expectedEpoch);
          }
          yield* assertChatOwnedByBot(input.botId, "chatId", input.chatId);
          const existing =
            input.automationId === undefined
              ? null
              : yield* withSql(
                  Effect.flatMap(SqlClient.SqlClient, (sql) =>
                    getAutomationRow(sql, input.automationId ?? ""),
                  ),
                );
          if (existing !== null && existing.botId !== input.botId) {
            return yield* new BotRepository.BotValidationError({
              field: "automationId",
              reason: "automation belongs to another bot",
            });
          }
          const rawExistingConfig = existing === null ? {} : existing.config;
          const config = preserveSchedulerWatermarks({ ...sanitizedConfig }, rawExistingConfig);
          if (triggerKind === "once" && onceMillis !== null) {
            const existingOnce =
              typeof config.once === "object" && config.once !== null && !Array.isArray(config.once)
                ? (config.once as Record<string, unknown>)
                : {};
            // `config.once.by` is the epoch instant the scheduler fires; `next_run_at` mirrors it.
            config.once = { ...existingOnce, by: onceMillis };
          } else if (triggerKind === "event") {
            delete config.once;
          }
          const nextStatus: BotRepository.AutomationStatus = input.status ?? "active";
          const nextEnabled = input.enabled ?? nextStatus === "active";
          const wasActive = existing !== null && existing.enabled && existing.status === "active";
          const nextIsActive = nextEnabled && nextStatus === "active";
          const platform = automationConnectorPlatform({
            automationId: existing?.automationId ?? input.automationId,
            botId: input.botId,
            eventSource,
            config,
          });
          if (nextIsActive && platform !== undefined) {
            const paired = yield* withSql(
              Effect.flatMap(SqlClient.SqlClient, (sql) =>
                isConnectorPairedSql(sql, input.botId, platform),
              ),
            );
            if (!paired) {
              return yield* new BotAutomationConnectorMissingError({
                botId: input.botId,
                platform,
              });
            }
          }
          if (existing !== null && !wasActive && nextIsActive) {
            // Re-enabling an automation that stayed `status: 'active'` must move the resume floor
            // too, or the tick backfills everything that came due while it was disabled.
            const nowMillis = yield* nowMillisEffect;
            const previousFloor = automationResumeFloorMs(readConfig(rawExistingConfig));
            config.resumedAt = nowMillis;
            config.executableAfterMs =
              previousFloor === undefined ? nowMillis : Math.max(previousFloor, nowMillis);
            delete config.pausedAt;
          } else if (existing !== null && wasActive && !nextIsActive) {
            const nowMillis = yield* nowMillisEffect;
            if (typeof config.pausedAt !== "number") {
              config.pausedAt = nowMillis;
            }
            delete config.resumedAt;
          } else if (existing === null && !nextIsActive) {
            const nowMillis = yield* nowMillisEffect;
            if (typeof config.pausedAt !== "number") {
              config.pausedAt = nowMillis;
            }
          }
          return yield* repository.upsertAutomation({
            ...(input.automationId === undefined ? {} : { automationId: input.automationId }),
            botId: input.botId,
            ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
            kind:
              triggerKind === "event"
                ? "event"
                : triggerKind === "once"
                  ? "once"
                  : (input.kind ?? "schedule"),
            name: input.name,
            ...(input.description === undefined ? {} : { description: input.description }),
            schedule: triggerKind === "schedule" ? (input.schedule ?? null) : null,
            timeZone,
            ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
            ...(input.status === undefined ? {} : { status: input.status }),
            eventSource: triggerKind === "once" ? null : eventSource,
            ...(triggerKind === "once" && onceAt !== null ? { nextRunAt: onceAt } : {}),
            ...(input.eventName === undefined ? {} : { eventName: input.eventName }),
            config,
          });
        },
      );

      const listAutomations: BotAutomationService["Service"]["listAutomations"] = Effect.fnUntraced(
        function* (botId: string) {
          return yield* repository.listAutomations(botId);
        },
      );

      const saveProactiveSettings: BotAutomationService["Service"]["saveProactiveSettings"] =
        Effect.fnUntraced(function* (botId: string, input: SaveProactiveSettingsInput) {
          if (input.lookAround === undefined && input.tidyUp === undefined) {
            return yield* new BotRepository.BotValidationError({
              field: "settings",
              reason: "at least one of lookAround or tidyUp must be provided",
            });
          }
          yield* repository.getBot(botId);
          const nextLookAround =
            input.lookAround === undefined || input.lookAround === null
              ? input.lookAround
              : normalizeLookAroundSetting(input.lookAround);
          if (isBotValidationError(nextLookAround)) {
            return yield* nextLookAround;
          }
          const nextTidyUp =
            input.tidyUp === undefined || input.tidyUp === null
              ? input.tidyUp
              : normalizeTidyUpSetting(input.tidyUp);
          if (isBotValidationError(nextTidyUp)) {
            return yield* nextTidyUp;
          }
          const nowIso = isoFromMillis(yield* nowMillisEffect);
          return yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const existingRows = yield* sql<ProactiveSettingsRow>`
                SELECT * FROM bot_proactive_settings WHERE bot_id = ${botId} LIMIT 1
              `;
              const existing = existingRows[0];
              const lookAroundJson =
                nextLookAround === undefined
                  ? (existing?.look_around_json ?? null)
                  : nextLookAround === null
                    ? null
                    : serializeJson(nextLookAround);
              const tidyUpJson =
                nextTidyUp === undefined
                  ? (existing?.tidy_up_json ?? null)
                  : nextTidyUp === null
                    ? null
                    : serializeJson(nextTidyUp);
              yield* sql`
                INSERT INTO bot_proactive_settings (
                  bot_id, look_around_json, tidy_up_json, updated_at
                ) VALUES (
                  ${botId}, ${lookAroundJson}, ${tidyUpJson}, ${nowIso}
                )
                ON CONFLICT(bot_id) DO UPDATE SET
                  look_around_json = excluded.look_around_json,
                  tidy_up_json = excluded.tidy_up_json,
                  updated_at = excluded.updated_at
              `;
              if (nextLookAround !== undefined) {
                yield* sql`
                  INSERT INTO bot_look_around_state (bot_id, kind, updated_at)
                  VALUES (${botId}, 'look-around', ${nowIso})
                  ON CONFLICT(bot_id, kind) DO UPDATE SET
                    consecutive_failures = 0,
                    suppressed = 0,
                    disabled = 0,
                    disabled_reason = NULL,
                    next_due_at = NULL,
                    usage_limited_until = NULL,
                    updated_at = excluded.updated_at
                `;
              }
              if (nextTidyUp !== undefined) {
                yield* sql`
                  INSERT INTO bot_look_around_state (bot_id, kind, updated_at)
                  VALUES (${botId}, 'tidy-up', ${nowIso})
                  ON CONFLICT(bot_id, kind) DO UPDATE SET
                    consecutive_failures = 0,
                    suppressed = 0,
                    disabled = 0,
                    disabled_reason = NULL,
                    next_due_at = NULL,
                    usage_limited_until = NULL,
                    updated_at = excluded.updated_at
                `;
              }
              return {
                botId,
                lookAround: parseLookAroundSetting(lookAroundJson),
                tidyUp: parseTidyUpSetting(tidyUpJson),
                lastTidyRevisionId: yield* readLastTidyRevisionId(sql, botId),
                updatedAt: nowIso,
              } satisfies BotProactiveSettingsRecord;
            }),
          );
        });

      const getProactiveSettings: BotAutomationService["Service"]["getProactiveSettings"] =
        Effect.fnUntraced(function* (botId: string) {
          yield* repository.getBot(botId);
          return yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                const settings = yield* getProactiveSettingsSql(sql, botId);
                const lastTidyRevisionId = yield* readLastTidyRevisionId(sql, botId);
                // A Bot whose owner never saved settings still reports the tidy-up a client may
                // undo, so `Undo last tidy` survives a reload.
                if (settings === null) return defaultProactiveSettings(botId, lastTidyRevisionId);
                return { ...settings, lastTidyRevisionId };
              }),
            ),
          );
        });

      const deliverPrWatchEvent: BotAutomationService["Service"]["deliverPrWatchEvent"] =
        Effect.fnUntraced(function* (input: PrWatchAutomationEventInput) {
          const prKey = BotPrWatchBridge.normalizeBotPrKey(input.prKey);
          const headSha = input.headSha.trim();
          const eventKind = input.eventKind.trim();
          if (prKey.length === 0 || headSha.length === 0 || eventKind.length === 0) {
            return yield* new BotRepository.BotValidationError({
              field: "event",
              reason: "prKey, headSha and eventKind must not be empty",
            });
          }
          const watchSource = input.watchSource?.trim() || "unknown";
          const automations = yield* repository.listAutomations(input.botId).pipe(
            Effect.catchTags({
              BotNotFoundError: () =>
                Effect.succeed([] as ReadonlyArray<BotRepository.AutomationRecord>),
            }),
          );
          const candidates = automations
            .filter((automation) => automationReceivesPrWatchEvent(automation, eventKind))
            .sort(
              (a, b) =>
                a.createdAt.localeCompare(b.createdAt) ||
                a.automationId.localeCompare(b.automationId),
            );
          const baseOutcome = {
            attempted: 0,
            accepted: false,
            deduplicated: false,
            coalesced: false,
            woken: false,
            runId: null,
            automationId: null,
            reason: "no_matching_automation",
          } satisfies PrWatchAutomationDeliveryResult;
          if (candidates.length === 0) {
            return baseOutcome;
          }
          const payload: Record<string, unknown> = {
            ...input.payload,
            eventKind,
            watchSource,
            ...(input.watchId === undefined ? {} : { watchId: input.watchId }),
            ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
          };
          let attempted = 0;
          let lastReason: string | null = "no_matching_automation";
          for (const automation of candidates) {
            attempted += 1;
            const outcome = yield* recordExternalEvent(automation.automationId, {
              source: "github",
              eventId: `prwatch:${watchSource}:${prKey}:${headSha}:${eventKind}`,
              eventKind,
              prKey,
              headSha,
              payload,
            }).pipe(
              Effect.map((result) => ({ ok: true as const, result })),
              Effect.catchTags({
                BotAutomationConnectorMissingError: () =>
                  Effect.succeed({ ok: false as const, reason: "connector_missing" }),
                BotAutomationOwnershipError: () =>
                  Effect.succeed({ ok: false as const, reason: "ownership_conflict" }),
                BotValidationError: () =>
                  Effect.succeed({ ok: false as const, reason: "validation_error" }),
                BotNotFoundError: () =>
                  Effect.succeed({ ok: false as const, reason: "automation_missing" }),
              }),
            );
            if (!outcome.ok) {
              return {
                attempted,
                accepted: false,
                deduplicated: false,
                coalesced: false,
                woken: false,
                runId: null,
                automationId: automation.automationId,
                reason: outcome.reason,
              } satisfies PrWatchAutomationDeliveryResult;
            }
            const result = outcome.result;
            if (result.accepted) {
              if (result.coalesced) {
                return {
                  attempted,
                  accepted: true,
                  deduplicated: false,
                  coalesced: true,
                  woken: false,
                  runId: result.run?.runId ?? null,
                  automationId: automation.automationId,
                  reason: "coalesced",
                } satisfies PrWatchAutomationDeliveryResult;
              }
              return {
                attempted,
                accepted: true,
                deduplicated: false,
                coalesced: false,
                woken: result.run?.modelWoken === true,
                runId: result.run?.runId ?? null,
                automationId: automation.automationId,
                reason: null,
              } satisfies PrWatchAutomationDeliveryResult;
            }
            if (result.deduplicated) {
              return {
                attempted,
                accepted: false,
                deduplicated: true,
                coalesced: false,
                woken: false,
                runId: result.run?.runId ?? null,
                automationId: automation.automationId,
                reason: result.reason ?? "duplicate_pr_commit",
              } satisfies PrWatchAutomationDeliveryResult;
            }
            lastReason = result.reason ?? "not_accepted";
            if (
              result.reason === "bot_paused" ||
              result.reason === "bot_archived" ||
              result.reason === "bot_not_active" ||
              result.reason === "coordinator_paused_switching" ||
              result.reason === "coordinator_recovering" ||
              result.reason === "coordinator_not_active" ||
              result.reason === "coordinator_other_machine"
            ) {
              break;
            }
          }
          return {
            ...baseOutcome,
            attempted,
            reason: lastReason,
          } satisfies PrWatchAutomationDeliveryResult;
        });

      const getAutomationOrThrow = Effect.fnUntraced(function* (automationId: string) {
        const automation = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) => getAutomationRow(sql, automationId)),
        );
        if (automation === null) {
          return yield* new BotRepository.BotNotFoundError({
            entity: "automation",
            id: automationId,
          });
        }
        return automation;
      });

      const setAutomationEnabled: BotAutomationService["Service"]["setAutomationEnabled"] =
        Effect.fnUntraced(function* (
          automationId: string,
          enabled: boolean,
          precondition?: BotAutomationPrecondition,
        ) {
          const automation = yield* getAutomationOrThrow(automationId);
          yield* assertAutomationOwnership(automation, precondition?.expectedEpoch);
          if (enabled) {
            yield* assertAutomationPreconditions(automation);
          }
          const nowMillis = yield* nowMillisEffect;
          const rawExistingConfig = automation.config;
          const existingConfig = sanitizeAutomationConfig(rawExistingConfig);
          const config = preserveSchedulerWatermarks({ ...existingConfig }, rawExistingConfig);
          const wasActive = automation.enabled && automation.status === "active";
          if (!enabled) {
            if (wasActive || typeof config.pausedAt !== "number") {
              config.pausedAt = nowMillis;
            }
            delete config.resumedAt;
          } else if (!wasActive) {
            const previousFloor = automationResumeFloorMs(readConfig(rawExistingConfig));
            config.resumedAt = nowMillis;
            config.executableAfterMs =
              previousFloor === undefined ? nowMillis : Math.max(previousFloor, nowMillis);
            delete config.pausedAt;
          }
          return yield* repository.upsertAutomation({
            automationId: automation.automationId,
            botId: automation.botId,
            ...(automation.chatId === null ? {} : { chatId: automation.chatId }),
            kind: automation.kind,
            name: automation.name,
            ...(automation.description === null ? {} : { description: automation.description }),
            ...(automation.schedule === null ? {} : { schedule: automation.schedule }),
            timeZone: automation.timeZone,
            enabled,
            status: enabled ? "active" : "paused",
            ...(automation.eventSource === null ? {} : { eventSource: automation.eventSource }),
            ...(automation.eventName === null ? {} : { eventName: automation.eventName }),
            config,
            ...(automation.nextRunAt === null ? {} : { nextRunAt: automation.nextRunAt }),
            ...(automation.lastRunAt === null ? {} : { lastRunAt: automation.lastRunAt }),
          });
        });

      const pauseAutomation: BotAutomationService["Service"]["pauseAutomation"] = Effect.fnUntraced(
        function* (automationId: string, precondition?: BotAutomationPrecondition) {
          return yield* setAutomationEnabled(automationId, false, precondition);
        },
      );

      const resumeAutomation: BotAutomationService["Service"]["resumeAutomation"] =
        Effect.fnUntraced(function* (
          automationId: string,
          precondition?: BotAutomationPrecondition,
        ) {
          return yield* setAutomationEnabled(automationId, true, precondition);
        });

      const recordWaitEnd = Effect.fnUntraced(function* (
        automation: BotRepository.AutomationRecord,
        reason: WaitEndReason,
        nowMillis: number,
      ) {
        const nowIso = isoFromMillis(nowMillis);
        const config = readConfig(automation.config);
        const itemId = config.itemId ?? config.once?.itemId ?? null;
        const status: BotAutomationRunStatus =
          reason === "expired"
            ? "skipped_expired"
            : reason === "closed"
              ? "skipped_closed"
              : reason === "declined"
                ? "skipped_declined"
                : "cancelled";
        const preEligibility = yield* getEligibility(automation.botId);
        const inserted = yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const eligibility = yield* resolveBotExecutionEligibility(
              sql,
              automation.botId,
              localMachineId,
              { authorityConfirmed: preEligibility.eligible },
            );
            const runs = yield* sql<RunRow>`
              SELECT * FROM bot_automation_runs
              WHERE automation_id = ${automation.automationId}
              ORDER BY created_at ASC, run_id ASC
            `;
            const fired = runs.some((row) => {
              const run = rowToRun(row);
              return run.trigger === "wait" || run.trigger === "event" || run.trigger === "manual";
            });
            if (fired) {
              return { inserted: false as const, run: null };
            }
            const result = yield* insertRun(sql, {
              automationId: automation.automationId,
              botId: automation.botId,
              trigger: "wait",
              dedupeKey: `wait-end:${reason}`,
              status,
              scheduledFor: isoFromMillis(nowMillis),
              wakeBot: false,
              itemId,
              context: {
                ...automation.config,
                itemId,
                waitId: config.waitId ?? config.once?.waitId ?? null,
                endReason: reason,
              },
              errorCode: `wait_${reason}`,
              errorMessage: `The wait ended (${reason}) before it ran.`,
              resultNote: `Wait ended: ${reason}`,
              epoch: eligibility.activeEpoch,
              createdAt: nowIso,
              finishedAt: nowIso,
              modelWoken: false,
              deliveryStatus: "not_applicable",
            });
            if (result.inserted) {
              yield* sql`
                UPDATE automations
                SET enabled = 0, status = 'archived', updated_at = ${nowIso}
                WHERE automation_id = ${automation.automationId}
              `;
            }
            return result;
          }),
        );
        if (inserted.run === null) {
          return yield* new BotRepository.BotConflictError({
            entity: "automation",
            id: automation.automationId,
            reason: "the wait already ran and cannot be ended again",
          });
        }
        if (inserted.inserted) {
          yield* rememberItemEnded(itemId, `Wait ended: ${reason}.`);
        }
        return inserted.run;
      });

      const closeWait: BotAutomationService["Service"]["closeWait"] = Effect.fnUntraced(function* (
        automationId: string,
        reason: WaitEndReason,
        precondition?: BotAutomationPrecondition,
      ) {
        const automation = yield* getAutomationOrThrow(automationId);
        yield* assertAutomationOwnership(automation, precondition?.expectedEpoch);
        const now = yield* nowMillisEffect;
        return yield* recordWaitEnd(automation, reason, now);
      });

      const deleteAutomation: BotAutomationService["Service"]["deleteAutomation"] =
        Effect.fnUntraced(function* (
          automationId: string,
          precondition?: BotAutomationPrecondition,
        ) {
          const automation = yield* getAutomationOrThrow(automationId);
          yield* assertAutomationOwnership(automation, precondition?.expectedEpoch);
          const now = yield* nowMillisEffect;
          const nowIso = isoFromMillis(now);
          if (isWaitAutomation(automation)) {
            yield* recordWaitEnd(automation, "declined", now).pipe(
              Effect.catchTags({
                BotConflictError: () => Effect.void,
              }),
            );
          }
          const result = yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
                UPDATE bot_automation_runs
                SET
                  status = 'cancelled',
                  error_code = COALESCE(error_code, 'automation_deleted'),
                  error_message = COALESCE(error_message, 'The automation was deleted.'),
                  finished_at = COALESCE(finished_at, ${nowIso}),
                  updated_at = ${nowIso}
                WHERE automation_id = ${automation.automationId}
                  AND status IN ('pending', 'dispatching', 'dispatched')
              `;
              const webhookTable = yield* sql<{ readonly name: string }>`
                SELECT name FROM sqlite_schema
                WHERE type = 'table' AND name = 'bot_webhooks'
                LIMIT 1
              `;
              const webhookRows =
                webhookTable.length === 0
                  ? []
                  : yield* sql<{
                      readonly token_ref: string;
                      readonly hmac_secret_ref: string | null;
                    }>`
                      SELECT token_ref, hmac_secret_ref
                      FROM bot_webhooks
                      WHERE automation_id = ${automation.automationId}
                    `;
              const rows = yield* sql<{ readonly automation_id: string }>`
                DELETE FROM automations WHERE automation_id = ${automation.automationId}
                RETURNING automation_id
              `;
              return {
                deleted: rows.length > 0,
                secretRefs: webhookRows.flatMap((row) =>
                  row.hmac_secret_ref === null
                    ? [row.token_ref]
                    : [row.token_ref, row.hmac_secret_ref],
                ),
              };
            }),
          );
          if (!result.deleted) return false;
          yield* BotRepository.removeBotWebhookSecrets(result.secretRefs, {
            operation: "deleteAutomation",
            botId: automation.botId,
            automationId: automation.automationId,
          });
          return true;
        });

      const runNow: BotAutomationService["Service"]["runNow"] = Effect.fnUntraced(function* (
        automationId: string,
        runOptions?: RunNowOptions,
      ) {
        const automation = yield* getAutomationOrThrow(automationId);
        const eligibility = yield* requireExecutableBot(
          automation.botId,
          automation.automationId,
          runOptions?.expectedEpoch,
        );
        yield* assertAutomationPreconditions(automation);
        const nowMillis = runOptions?.nowMillis ?? (yield* nowMillisEffect);
        const nowIso = isoFromMillis(nowMillis);
        const config = readConfig(automation.config);
        const extraContext = runOptions?.context ?? {};
        const dedupeKey =
          runOptions?.dedupeKey ??
          `${runOptions?.trigger ?? "manual"}:${nowMillis}:${NodeCrypto.randomUUID()}`;
        const itemId = config.itemId ?? config.once?.itemId ?? null;
        const inserted = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            insertRun(sql, {
              automationId: automation.automationId,
              botId: automation.botId,
              trigger: runOptions?.trigger ?? "manual",
              dedupeKey,
              status: "pending",
              scheduledFor: nowIso,
              wakeBot: config.wakeBot ?? true,
              itemId,
              context: { ...automation.config, ...extraContext },
              epoch: eligibility.activeEpoch,
              createdAt: nowIso,
            }),
          ),
        );
        if (!inserted.inserted) {
          return inserted.run;
        }
        return yield* dispatchIsolated(automation, inserted.run.runId, nowMillis);
      });

      const completeRun: BotAutomationService["Service"]["completeRun"] = Effect.fnUntraced(
        function* (
          runId: string,
          input?: {
            readonly resultNote?: string | null | undefined;
            readonly delivered?: boolean | undefined;
            readonly quiet?: boolean | undefined;
            readonly executionStatus?: "completed" | "quiet" | undefined;
            readonly nativeThreadId?: string | null | undefined;
            readonly nativeRunId?: string | null | undefined;
          },
        ) {
          const nowIso = isoFromMillis(yield* nowMillisEffect);
          return yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* getRunRow(sql, runId);
              const current = rows[0];
              if (current === undefined) {
                return yield* new BotRepository.BotNotFoundError({
                  entity: "automation",
                  id: runId,
                });
              }
              const run = rowToRun(current);
              if (run.status === "completed") {
                return run;
              }
              if (
                run.status !== "dispatched" &&
                run.status !== "dispatching" &&
                run.status !== "frozen_unknown"
              ) {
                return run;
              }
              const quiet = input?.quiet === true;
              const executionStatus = quiet ? "quiet" : (input?.executionStatus ?? "completed");
              const deliveryStatus = quiet
                ? "noted"
                : input?.delivered === false
                  ? "noted"
                  : run.wakeBot
                    ? "delivered"
                    : "noted";
              const updated = yield* sql<RunRow>`
                UPDATE bot_automation_runs
                SET
                  status = 'completed',
                  delivery_status = ${deliveryStatus},
                  execution_status = ${executionStatus},
                  result_note = COALESCE(${input?.resultNote ?? null}, result_note),
                  native_thread_id = COALESCE(${input?.nativeThreadId ?? null}, native_thread_id),
                  native_run_id = COALESCE(${input?.nativeRunId ?? null}, native_run_id),
                  error_code = NULL,
                  error_message = NULL,
                  finished_at = ${nowIso},
                  updated_at = ${nowIso}
                WHERE run_id = ${runId}
                  AND status IN ('dispatched', 'dispatching', 'frozen_unknown')
                RETURNING *
              `;
              return updated[0] === undefined ? run : rowToRun(updated[0]);
            }),
          );
        },
      );

      const failDispatchedRun: BotAutomationService["Service"]["failDispatchedRun"] =
        Effect.fnUntraced(function* (
          runId: string,
          input: {
            readonly errorCode: string;
            readonly errorMessage: string;
            readonly executionStatus?: "failed" | "cancelled" | undefined;
          },
        ) {
          const nowIso = isoFromMillis(yield* nowMillisEffect);
          return yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* getRunRow(sql, runId);
              const current = rows[0];
              if (current === undefined) {
                return yield* new BotRepository.BotNotFoundError({
                  entity: "automation",
                  id: runId,
                });
              }
              const run = rowToRun(current);
              if (
                run.status !== "dispatched" &&
                run.status !== "dispatching" &&
                run.status !== "frozen_unknown"
              ) {
                return run;
              }
              const cancelled = input.executionStatus === "cancelled";
              const nextStatus = cancelled ? "cancelled" : "failed";
              const executionStatus = cancelled ? "cancelled" : "failed";
              const updated = yield* sql<RunRow>`
                UPDATE bot_automation_runs
                SET
                  status = ${nextStatus},
                  execution_status = ${executionStatus},
                  error_code = ${input.errorCode},
                  error_message = ${input.errorMessage},
                  finished_at = COALESCE(finished_at, ${nowIso}),
                  updated_at = ${nowIso}
                WHERE run_id = ${runId}
                  AND status IN ('dispatched', 'dispatching', 'frozen_unknown')
                RETURNING *
              `;
              return updated[0] === undefined ? run : rowToRun(updated[0]);
            }),
          );
        });

      const cancelRun: BotAutomationService["Service"]["cancelRun"] = Effect.fnUntraced(function* (
        runId: string,
        precondition?: BotAutomationPrecondition,
      ) {
        const nowIso = isoFromMillis(yield* nowMillisEffect);
        const current = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) => getRun(sql, runId)),
        );
        if (current === null) {
          return yield* new BotRepository.BotNotFoundError({ entity: "automation", id: runId });
        }
        yield* assertExpectedEpoch(current.botId, precondition?.expectedEpoch);
        if (!isInFlightStatus(current.status)) {
          return current;
        }
        const updated = yield* withSql(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<RunRow>`
              UPDATE bot_automation_runs
              SET
                status = 'cancelled',
                error_code = 'cancelled',
                error_message = 'The run was cancelled.',
                finished_at = COALESCE(finished_at, ${nowIso}),
                updated_at = ${nowIso}
              WHERE run_id = ${runId} AND status IN ('pending', 'dispatching', 'dispatched')
              RETURNING *
            `,
          ),
        );
        const row = updated[0];
        return row === undefined ? current : rowToRun(row);
      });

      const listRuns: BotAutomationService["Service"]["listRuns"] = Effect.fnUntraced(function* (
        filter?: ListRunsFilter | string,
      ) {
        const normalized: ListRunsFilter =
          typeof filter === "string" ? { automationId: filter } : (filter ?? {});
        return yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) => listRunRows(sql, normalized)),
        );
      });

      const recordExternalEvent: BotAutomationService["Service"]["recordExternalEvent"] =
        Effect.fnUntraced(function* (
          automationId: string,
          input: ExternalEventInput,
          precondition?: BotAutomationPrecondition,
        ) {
          const nowMillis = yield* nowMillisEffect;
          const nowIso = isoFromMillis(nowMillis);
          const source = input.source.trim().toLowerCase();
          const eventId = input.eventId.trim();
          if (source.length === 0 || eventId.length === 0) {
            return yield* new BotRepository.BotValidationError({
              field: "event",
              reason: "source and eventId must not be empty",
            });
          }
          const rawPrKey = input.prKey?.trim() || undefined;
          const prKey =
            rawPrKey === undefined ? undefined : BotPrWatchBridge.normalizeBotPrKey(rawPrKey);
          const prKeyAliasesLower =
            rawPrKey === undefined
              ? []
              : BotPrWatchBridge.botPrKeyAliases(rawPrKey).map((alias) => alias.toLowerCase());
          const prKeyLower = prKey?.toLowerCase() ?? null;
          const prKeyLegacy = prKeyAliasesLower.find((alias) => alias !== prKeyLower) ?? prKeyLower;
          const headSha = input.headSha?.trim() || undefined;
          const payload = input.payload ?? {};
          const eventAutomation = yield* getAutomationOrThrow(automationId);
          const eventEligibility = yield* getEligibility(eventAutomation.botId);
          const outcome = yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const automation = yield* getAutomationRow(sql, automationId);
              if (automation === null) {
                return yield* new BotRepository.BotNotFoundError({
                  entity: "automation",
                  id: automationId,
                });
              }
              const config = readConfig(automation.config);
              const eligibility = yield* resolveBotExecutionEligibility(
                sql,
                automation.botId,
                localMachineId,
                { authorityConfirmed: eventEligibility.eligible },
              );
              if (eligibility.reason === "bot_missing") {
                return yield* new BotRepository.BotNotFoundError({
                  entity: "automation",
                  id: automation.botId,
                });
              }
              const activeEpoch = eligibility.activeEpoch;
              if (
                precondition?.expectedEpoch !== undefined &&
                activeEpoch !== precondition.expectedEpoch
              ) {
                return yield* new BotAutomationOwnershipError({
                  botId: automation.botId,
                  automationId: automation.automationId,
                  expectedEpoch: precondition.expectedEpoch,
                  activeEpoch,
                });
              }
              if (
                !(isInternalBotAutomation(automation) && source === "github") &&
                !isGenericWebhookSource(source)
              ) {
                const platform = connectorPlatformFor(source);
                const paired = yield* isConnectorPairedSql(sql, automation.botId, platform);
                if (!paired) {
                  return yield* new BotAutomationConnectorMissingError({
                    botId: automation.botId,
                    platform,
                  });
                }
              }
              const eventKind =
                input.eventKind?.trim() ||
                (typeof payload.eventKind === "string" ? payload.eventKind : undefined) ||
                config.eventKind ||
                automation.eventName ||
                source;
              const automationEventSource = normalizeEventSource(automation.eventSource);
              if (automationEventSource !== null && automationEventSource !== source) {
                return yield* new BotRepository.BotValidationError({
                  field: "source",
                  reason: "event source does not match the automation",
                });
              }
              if (
                automation.eventName !== null &&
                automation.eventName.length > 0 &&
                automation.eventName !== eventKind
              ) {
                return yield* new BotRepository.BotValidationError({
                  field: "eventKind",
                  reason: "event kind does not match the automation",
                });
              }
              const dedupeKey = `event:${source}:${eventId}`;
              const existing = yield* findRunByDedupe(sql, automation.automationId, dedupeKey);
              if (existing !== null) {
                return {
                  result: {
                    accepted: false,
                    deduplicated: true,
                    coalesced: false,
                    reason: "duplicate_event",
                    run: existing,
                    eventRun: existing,
                  } satisfies RecordExternalEventResult,
                  dispatchRunId: null,
                };
              }
              if (!isAutomationActive(automation)) {
                // An ineligible event must not write a run row: the dedupe key is per event, so a
                // skipped row would burn it and the redelivered event could never run later.
                return {
                  result: {
                    accepted: false,
                    deduplicated: false,
                    coalesced: false,
                    reason: "automation_not_active",
                    run: null,
                    eventRun: null,
                  } satisfies RecordExternalEventResult,
                  dispatchRunId: null,
                };
              }
              if (!eligibility.eligible) {
                return {
                  result: {
                    accepted: false,
                    deduplicated: false,
                    coalesced: false,
                    reason: eligibility.reason,
                    run: null,
                    eventRun: null,
                  } satisfies RecordExternalEventResult,
                  dispatchRunId: null,
                };
              }
              if (prKey !== undefined && headSha !== undefined) {
                const seen = yield* sql<{
                  readonly bot_id: string;
                  readonly pr_key: string;
                  readonly head_sha: string;
                  readonly event_kind: string;
                  readonly automation_id: string;
                }>`
                  SELECT bot_id, pr_key, head_sha, event_kind, automation_id
                  FROM bot_pr_watch_events
                  WHERE bot_id = ${automation.botId}
                    AND lower(pr_key) IN (${prKeyLower}, ${prKeyLegacy})
                    AND head_sha = ${headSha}
                    AND event_kind = ${eventKind}
                  LIMIT 1
                `;
                if (seen[0] !== undefined) {
                  const duplicate = yield* insertRun(sql, {
                    automationId: automation.automationId,
                    botId: automation.botId,
                    trigger: "event",
                    dedupeKey,
                    status: "skipped_duplicate",
                    scheduledFor: nowIso,
                    wakeBot: config.wakeBot ?? true,
                    itemId: config.itemId ?? config.once?.itemId ?? null,
                    context: { ...payload, eventKind, duplicateOf: seen[0].automation_id },
                    eventSource: source,
                    eventId,
                    prKey,
                    headSha,
                    eventKind,
                    errorCode: "duplicate_pr_commit",
                    errorMessage: "This pull request commit was already delivered to a watcher.",
                    epoch: activeEpoch,
                    createdAt: nowIso,
                    finishedAt: nowIso,
                  });
                  return {
                    result: {
                      accepted: false,
                      deduplicated: true,
                      coalesced: false,
                      reason: "duplicate_pr_commit",
                      run: duplicate.run,
                      eventRun: duplicate.run,
                    } satisfies RecordExternalEventResult,
                    dispatchRunId: null,
                  };
                }
              }
              const discussionKey =
                prKey ??
                (typeof payload.discussionKey === "string"
                  ? payload.discussionKey
                  : typeof payload.threadKey === "string"
                    ? payload.threadKey
                    : config.discussionKey);
              if (discussionKey !== undefined) {
                const activeRows = yield* sql<RunRow>`
                  SELECT * FROM bot_automation_runs
                  WHERE automation_id = ${automation.automationId}
                    AND status IN ('pending', 'dispatching', 'dispatched')
                  ORDER BY created_at ASC, run_id ASC
                `;
                const parent = activeRows.map(rowToRun).find((candidate) => {
                  if (candidate.prKey !== null && candidate.prKey === prKey) {
                    return true;
                  }
                  const parentKey =
                    typeof candidate.context.discussionKey === "string"
                      ? candidate.context.discussionKey
                      : typeof candidate.context.threadKey === "string"
                        ? candidate.context.threadKey
                        : undefined;
                  return parentKey !== undefined && parentKey === discussionKey;
                });
                if (parent !== undefined) {
                  const coalesced = yield* insertRun(sql, {
                    automationId: automation.automationId,
                    botId: automation.botId,
                    trigger: "event",
                    dedupeKey,
                    status: "coalesced",
                    scheduledFor: nowIso,
                    wakeBot: config.wakeBot ?? true,
                    modelWoken: false,
                    itemId: config.itemId ?? config.once?.itemId ?? null,
                    context: {
                      ...payload,
                      eventKind,
                      discussionKey,
                      coalescedIntoRunId: parent.runId,
                    },
                    eventSource: source,
                    eventId,
                    prKey: prKey ?? null,
                    headSha: headSha ?? null,
                    eventKind,
                    errorCode: "coalesced",
                    errorMessage:
                      "The event folded into the run already in progress for this discussion.",
                    epoch: activeEpoch,
                    createdAt: nowIso,
                    finishedAt: nowIso,
                  });
                  return {
                    result: {
                      accepted: true,
                      deduplicated: false,
                      coalesced: true,
                      reason: "coalesced",
                      run: parent,
                      eventRun: coalesced.run,
                    } satisfies RecordExternalEventResult,
                    dispatchRunId: null,
                  };
                }
              }
              if (prKey !== undefined && headSha !== undefined) {
                const claimed = yield* sql<{ readonly source_event_id: string }>`
                  INSERT INTO bot_pr_watch_events (
                    bot_id,
                    pr_key,
                    head_sha,
                    event_kind,
                    automation_id,
                    source,
                    source_event_id,
                    created_at
                  ) VALUES (
                    ${automation.botId},
                    ${prKey},
                    ${headSha},
                    ${eventKind},
                    ${automation.automationId},
                    ${source},
                    ${eventId},
                    ${nowIso}
                  )
                  ON CONFLICT(bot_id, pr_key, head_sha, event_kind) DO NOTHING
                  RETURNING source_event_id
                `;
                if (claimed.length === 0) {
                  // Another source or watcher claimed this commit between the check and insert.
                  const duplicate = yield* insertRun(sql, {
                    automationId: automation.automationId,
                    botId: automation.botId,
                    trigger: "event",
                    dedupeKey,
                    status: "skipped_duplicate",
                    scheduledFor: nowIso,
                    wakeBot: config.wakeBot ?? true,
                    itemId: config.itemId ?? config.once?.itemId ?? null,
                    context: { ...payload, eventKind, duplicateOf: "another_source" },
                    eventSource: source,
                    eventId,
                    prKey,
                    headSha,
                    eventKind,
                    errorCode: "duplicate_pr_commit",
                    errorMessage: "This pull request commit was already delivered to a watcher.",
                    epoch: activeEpoch,
                    createdAt: nowIso,
                    finishedAt: nowIso,
                  });
                  return {
                    result: {
                      accepted: false,
                      deduplicated: true,
                      coalesced: false,
                      reason: "duplicate_pr_commit",
                      run: duplicate.run,
                      eventRun: duplicate.run,
                    } satisfies RecordExternalEventResult,
                    dispatchRunId: null,
                  };
                }
              }
              const itemId = config.itemId ?? config.once?.itemId ?? null;
              const eventRouting =
                input.executionChatId !== undefined ||
                input.targetKind !== undefined ||
                input.allowHomeFallback !== undefined
                  ? {
                      ...(input.executionChatId === undefined
                        ? {}
                        : { executionChatId: input.executionChatId }),
                      ...(input.targetKind === undefined ? {} : { targetKind: input.targetKind }),
                      ...(input.allowHomeFallback === undefined
                        ? {}
                        : { allowHomeFallback: input.allowHomeFallback }),
                    }
                  : undefined;
              const inserted = yield* insertRun(sql, {
                automationId: automation.automationId,
                botId: automation.botId,
                trigger: "event",
                dedupeKey,
                status: "pending",
                scheduledFor: nowIso,
                wakeBot: config.wakeBot ?? true,
                itemId,
                context: {
                  ...payload,
                  eventKind,
                  ...(discussionKey === undefined ? {} : { discussionKey }),
                  ...(eventRouting === undefined ? {} : { eventRouting }),
                },
                eventSource: source,
                eventId,
                prKey: prKey ?? null,
                headSha: headSha ?? null,
                eventKind,
                epoch: activeEpoch,
                createdAt: nowIso,
              });
              return {
                result: {
                  accepted: true,
                  deduplicated: false,
                  coalesced: false,
                  reason: null,
                  run: inserted.run,
                  eventRun: inserted.run,
                } satisfies RecordExternalEventResult,
                dispatchRunId: inserted.inserted ? inserted.run.runId : null,
              };
            }),
          );
          if (outcome.dispatchRunId === null) {
            return outcome.result;
          }
          const automation = yield* getAutomationOrThrow(automationId);
          const run = yield* dispatchIsolated(automation, outcome.dispatchRunId, nowMillis);
          const config = readConfig(automation.config);
          if (isWaitAutomation(automation)) {
            const waitId = config.waitId ?? config.once?.waitId;
            if (waitId !== undefined) {
              yield* repository
                .resolveWait({
                  waitId,
                  status: "resolved",
                  resolution: `event:${source}:${eventId}`,
                })
                .pipe(
                  Effect.catchTags({
                    BotNotFoundError: () => Effect.void,
                  }),
                );
            }
            yield* rememberItemEnded(run.itemId, "Wait resolved by an event.");
          }
          return {
            accepted: true,
            deduplicated: false,
            coalesced: false,
            reason: null,
            run,
            eventRun: run,
          };
        });

      const getHomepageCard: BotAutomationService["Service"]["getHomepageCard"] = Effect.fnUntraced(
        function* (bot: HomepageCardBot, nowMillisInput?: number) {
          const now = nowMillisInput ?? (yield* nowMillisEffect);
          const automations = yield* repository.listAutomations(bot.botId);
          const runs = yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) => listRunRows(sql, { botId: bot.botId })),
          );
          const lookState = yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              getLookState(sql, bot.botId, "look-around"),
            ),
          );
          const latestRunByAutomation = new Map<string, BotAutomationRunRecord>();
          for (const run of runs) {
            latestRunByAutomation.set(run.automationId, run);
          }
          const automationIds = new Set(automations.map((automation) => automation.automationId));
          const automationRows: Array<BotAutomationRow> = [];
          const waitRows: Array<BotAutomationRow> = [];
          for (const automation of automations) {
            const config = readConfig(automation.config);
            const lastRun = latestRunByAutomation.get(automation.automationId);
            const createdAt = millisFromIso(automation.createdAt) ?? now;
            const runAt = lastRun
              ? (millisFromIso(
                  lastRun.finishedAt ??
                    lastRun.dispatchedAt ??
                    lastRun.updatedAt ??
                    lastRun.createdAt,
                ) ?? now)
              : now;
            const mappedLastRun =
              lastRun === undefined
                ? undefined
                : { status: toCardRunStatus(lastRun.status), at: runAt };
            const enabled = automation.enabled && automation.status === "active";
            const failing = lastRun !== undefined && isCardFailedStatus(lastRun.status);
            const dtstart =
              typeof config.dtstart === "number"
                ? config.dtstart
                : automation.schedule
                  ? createdAt
                  : EVENT_ONLY_DTSTART;
            if (isWaitAutomation(automation)) {
              const by = config.once?.by;
              waitRows.push({
                key: automation.automationId,
                automation: {
                  id: automation.automationId,
                  name: automation.name,
                  enabled,
                  dtstart,
                  nextRunAt: typeof by === "number" ? by : now,
                  ...(typeof by === "number" ? { once: { by } } : {}),
                },
                failing,
                createdAt,
                ...(mappedLastRun === undefined ? {} : { lastRun: mappedLastRun }),
              });
            } else {
              const nextRunAt = automation.schedule
                ? (safeNextOccurrence(automation.schedule, dtstart, now, automation.timeZone) ??
                  dtstart)
                : EVENT_ONLY_DTSTART;
              automationRows.push({
                key: automation.automationId,
                automation: {
                  id: automation.automationId,
                  name: automation.name,
                  enabled,
                  dtstart,
                  nextRunAt,
                },
                failing,
                createdAt,
                ...(mappedLastRun === undefined ? {} : { lastRun: mappedLastRun }),
              });
            }
          }
          const inProgress = new Map<
            string,
            { readonly kind: string; readonly automationId: string }
          >();
          for (const run of runs) {
            if (!isInFlightStatus(run.status)) {
              continue;
            }
            if (
              automationIds.has(run.automationId) ||
              run.automationId === lookAroundAutomationId(bot.botId) ||
              run.automationId === tidyUpAutomationId(bot.botId)
            ) {
              inProgress.set(run.automationId, { kind: "run", automationId: run.automationId });
            }
          }
          const lookRunActive = inProgress.has(lookAroundAutomationId(bot.botId));
          const lookStateForCard =
            lookState === null
              ? undefined
              : {
                  ...(lookState.lastLookedAt !== null
                    ? { lastLookedAt: millisFromIso(lookState.lastLookedAt) ?? undefined }
                    : {}),
                  ...(lookState.nextDueAt !== null
                    ? { nextAt: millisFromIso(lookState.nextDueAt) ?? undefined }
                    : {}),
                  ...(!lookState.disabled &&
                  !lookRunActive &&
                  (lookState.nextDueAt === null
                    ? false
                    : (millisFromIso(lookState.nextDueAt) ?? Number.POSITIVE_INFINITY) <= now &&
                      (lookState.usageLimitedUntil === null ||
                        (millisFromIso(lookState.usageLimitedUntil) ?? 0) <= now))
                    ? { dueNow: true as const }
                    : {}),
                  running: lookRunActive,
                  ...(lookState.lastError !== null &&
                  lookState.consecutiveFailures > 0 &&
                  !lookState.disabled &&
                  lookState.lastOutcome === "failure"
                    ? { error: lookState.lastError }
                    : {}),
                };
          const effectiveBot: AutomationCardBot = lookState?.disabled
            ? {
                ...bot,
                lookAround: {
                  on: false,
                  every: bot.lookAround?.every ?? "every-4h",
                  weekdaysOnly: bot.lookAround?.weekdaysOnly ?? true,
                  focus: bot.lookAround?.focus ?? "",
                  ...(bot.lookAround?.since === undefined ? {} : { since: bot.lookAround.since }),
                },
              }
            : bot;
          const activity: AutomationCardActivity = {
            automations: automationRows,
            waits: waitRows,
            inProgress: [...inProgress.values()],
            ...(lookStateForCard === undefined ? {} : { upNext: { state: lookStateForCard } }),
          };
          const cardRows = botAutomationCardRows(effectiveBot, activity, now);
          const ordered = rankAutomationCardRows(cardRows);
          const view = botAutomationCardView(ordered);
          return {
            shown: view.shown,
            rows: ordered,
            listed: view.listed,
            listedPaused: view.listedPaused,
            nextRun: botNextRun(ordered),
            runningRow: botRunningRow(ordered),
          };
        },
      );

      const recordLookAroundOutcome: BotAutomationService["Service"]["recordLookAroundOutcome"] =
        Effect.fnUntraced(function* (botId: string, input: LookAroundOutcomeInput) {
          const bot = yield* repository.getBot(botId);
          const nowMillis = input.nowMillis ?? (yield* nowMillisEffect);
          const nowIso = isoFromMillis(nowMillis);
          const quiet = input.quiet === true;
          const outcome = yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const existing = yield* getLookState(sql, botId, "look-around");
              const base = existing ?? { ...DEFAULT_LOOK_STATE };
              const classification: LookAroundOutcomeResult["classification"] =
                input.outcome === "success"
                  ? "success"
                  : input.outcome === "failure"
                    ? "failure"
                    : input.outcome === "quota_exhausted"
                      ? "quota"
                      : "sleep";
              let nextState: BotLookAroundRecordState;
              let notified = false;
              let runStatus: BotAutomationRunStatus;
              let errorCode: string | null = null;
              let errorMessage: string | null = null;
              let resultNote: string | null = null;
              if (classification === "success") {
                nextState = {
                  ...base,
                  consecutiveFailures: 0,
                  suppressed: false,
                  lastOutcome: "success",
                  lastError: null,
                  lastLookedAt: nowIso,
                  nextDueAt: isoFromMillis(
                    input.nextDueAt ?? nowMillis + LOOK_AROUND_DEFAULT_INTERVAL_MS,
                  ),
                  updatedAt: nowIso,
                };
                runStatus = "completed";
                resultNote = quiet ? "Look around finished quietly." : "Look around finished.";
              } else if (classification === "failure") {
                const failures = base.consecutiveFailures + 1;
                const disabled = base.disabled || failures >= LOOK_FAILURES_TO_TURN_OFF;
                const lastError = input.error?.trim() || "Look around failed.";
                notified =
                  !base.disabled && (failures === 1 || failures === LOOK_FAILURES_TO_TURN_OFF);
                nextState = {
                  ...base,
                  consecutiveFailures: failures,
                  suppressed: failures > 1,
                  disabled,
                  disabledReason: disabled
                    ? (base.disabledReason ?? lastError)
                    : base.disabledReason,
                  lastOutcome: "failure",
                  lastError,
                  updatedAt: nowIso,
                };
                runStatus = "dispatch_failed";
                errorCode = "look_around_failed";
                errorMessage = lastError;
              } else if (classification === "quota") {
                const limitedUntil =
                  input.usageLimitedUntil ??
                  input.resetsAt ??
                  nowMillis + USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS;
                notified = base.lastOutcome !== "quota_exhausted";
                nextState = {
                  ...base,
                  lastOutcome: "quota_exhausted",
                  lastError: null,
                  usageLimitedUntil: isoFromMillis(limitedUntil),
                  nextDueAt: isoFromMillis(limitedUntil),
                  updatedAt: nowIso,
                };
                runStatus = "skipped_quota";
                errorCode = "usage_limit";
                resultNote = "Look around paused by a usage limit.";
              } else {
                nextState = {
                  ...base,
                  lastOutcome: "sleep",
                  lastError: null,
                  updatedAt: nowIso,
                };
                runStatus = "skipped_sleep";
                errorCode = "host_sleep";
                resultNote = "Look around missed while the host slept.";
              }
              const contextInput = input.context ?? {};
              const modelWoken = classification === "success" && (input.modelWoken ?? true);
              const existingRunId = input.runId?.trim();
              let run: BotAutomationRunRecord;
              if (existingRunId !== undefined && existingRunId.length > 0) {
                const existingRunRows = yield* getRunRow(sql, existingRunId);
                const existingRun = existingRunRows[0];
                if (existingRun !== undefined) {
                  const previousRun = rowToRun(existingRun);
                  const nextContext = serializeJson({
                    ...previousRun.context,
                    ...contextInput,
                    outcome: input.outcome,
                  });
                  const updated = yield* sql<RunRow>`
                    UPDATE bot_automation_runs
                    SET
                      status = ${runStatus},
                      context_json = ${nextContext},
                      error_code = ${errorCode},
                      error_message = ${errorMessage},
                      result_note = ${resultNote},
                      model_woken = ${modelWoken ? 1 : 0},
                      delivery_status = ${classification === "success" ? "noted" : "not_applicable"},
                      execution_status = ${
                        classification === "success"
                          ? quiet
                            ? "quiet"
                            : "completed"
                          : classification === "failure"
                            ? "failed"
                            : null
                      },
                      started_at = COALESCE(started_at, ${nowIso}),
                      finished_at = ${nowIso},
                      updated_at = ${nowIso}
                    WHERE run_id = ${existingRunId}
                    RETURNING *
                  `;
                  run = updated[0] === undefined ? previousRun : rowToRun(updated[0]);
                } else {
                  const inserted = yield* insertRun(sql, {
                    automationId: lookAroundAutomationId(botId),
                    botId,
                    trigger: "look-around",
                    dedupeKey: `look-around:${nowMillis}:${NodeCrypto.randomUUID()}`,
                    status: runStatus,
                    scheduledFor: nowIso,
                    wakeBot: input.modelWoken ?? true,
                    context: { ...contextInput, outcome: input.outcome },
                    errorCode,
                    errorMessage,
                    resultNote,
                    epoch: bot.activeEpoch,
                    createdAt: nowIso,
                    finishedAt: nowIso,
                    modelWoken,
                    deliveryStatus: classification === "success" ? "noted" : "not_applicable",
                  });
                  run = inserted.run;
                }
              } else {
                const inserted = yield* insertRun(sql, {
                  automationId: lookAroundAutomationId(botId),
                  botId,
                  trigger: "look-around",
                  dedupeKey: `look-around:${nowMillis}:${NodeCrypto.randomUUID()}`,
                  status: runStatus,
                  scheduledFor: nowIso,
                  wakeBot: input.modelWoken ?? true,
                  context: { ...contextInput, outcome: input.outcome },
                  errorCode,
                  errorMessage,
                  resultNote,
                  epoch: bot.activeEpoch,
                  createdAt: nowIso,
                  finishedAt: nowIso,
                  modelWoken,
                  deliveryStatus: classification === "success" ? "noted" : "not_applicable",
                });
                run = inserted.run;
              }
              const storedState = yield* upsertLookState(sql, {
                botId,
                kind: "look-around",
                consecutiveFailures: nextState.consecutiveFailures,
                suppressed: nextState.suppressed,
                disabled: nextState.disabled,
                disabledReason: nextState.disabledReason,
                lastOutcome: nextState.lastOutcome,
                lastError: nextState.lastError,
                lastRunId: run.runId,
                lastLookedAt: nextState.lastLookedAt,
                nextDueAt: nextState.nextDueAt,
                usageLimitedUntil: nextState.usageLimitedUntil,
                updatedAt: nowIso,
              });
              const suggestions = yield* Effect.forEach(
                input.suggestions ?? [],
                (suggestion) =>
                  insertSuggestion(sql, {
                    suggestionId: suggestion.suggestionId,
                    botId,
                    runId: run.runId,
                    title: suggestion.title,
                    why: suggestion.why,
                    ask: suggestion.ask,
                    link: suggestion.link,
                    source: suggestion.source,
                    createdAt: nowIso,
                  }),
                { concurrency: 1 },
              );
              return {
                run,
                state: storedState,
                classification,
                notified,
                failures: nextState.consecutiveFailures,
                suppressed: nextState.suppressed,
                disabled: nextState.disabled,
                suggestions,
              } satisfies LookAroundOutcomeResult;
            }),
          );
          return outcome;
        });

      const listSuggestions: BotAutomationService["Service"]["listSuggestions"] = Effect.fnUntraced(
        function* (botId: string, status?: SuggestionStatus) {
          const resolvedStatus = status ?? null;
          return yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<SuggestionRow>`
                SELECT * FROM bot_automation_suggestions
                WHERE bot_id = ${botId}
                  AND (${resolvedStatus} IS NULL OR status = ${resolvedStatus})
                ORDER BY created_at ASC, suggestion_id ASC
              `;
              return rows.map(rowToSuggestion);
            }),
          );
        },
      );

      const resolveSuggestion = Effect.fnUntraced(function* (
        suggestionId: string,
        status: Exclude<SuggestionStatus, "open">,
      ) {
        const nowIso = isoFromMillis(yield* nowMillisEffect);
        return yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<SuggestionRow>`
              SELECT * FROM bot_automation_suggestions WHERE suggestion_id = ${suggestionId} LIMIT 1
            `;
            const existing = rows[0];
            if (existing === undefined) {
              return yield* new BotRepository.BotNotFoundError({
                entity: "template",
                id: suggestionId,
              });
            }
            // Accepting a suggestion starts Home work; only the Home machine may take it on.
            if (status === "accepted") {
              yield* assertLocalHomeWriter(sql, {
                botId: existing.bot_id,
                localMachineId: localMachineId ?? null,
                operation: "acceptSuggestion",
              });
            }
            if (existing.status !== "open") {
              return rowToSuggestion(existing);
            }
            const updated = yield* sql<SuggestionRow>`
              UPDATE bot_automation_suggestions
              SET status = ${status}, resolved_at = ${nowIso}
              WHERE suggestion_id = ${suggestionId}
              RETURNING *
            `;
            const row = updated[0];
            if (row === undefined) {
              return rowToSuggestion(existing);
            }
            return rowToSuggestion(row);
          }),
        );
      });

      const runTidyUp: BotAutomationService["Service"]["runTidyUp"] = performTidyUp;

      /**
       * The tidy-up run a client may undo: the non-MEMORY.md files it wrote and the MEMORY.md
       * revision it started from. Clients holding `lastTidyRevisionId` pass the run's own result
       * revision; older callers pass that earlier revision directly.
       */
      const findTidyUpRunForUndo = Effect.fnUntraced(function* (botId: string, revision: number) {
        const runs = yield* withSql(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql<{ readonly context_json: string }>`
              SELECT context_json FROM bot_automation_runs
              WHERE bot_id = ${botId} AND trigger = 'tidy-up'
              ORDER BY rowid DESC
              LIMIT 50
            `,
          ),
        );
        const contexts = runs.map((row) => parseJsonObject(row.context_json));
        const written =
          contexts.find((context) => context.kind === "tidy-up" && context.revision === revision) ??
          null;
        const match =
          written ??
          contexts.find(
            (context) => context.kind === "tidy-up" && context.previousRevision === revision,
          ) ??
          null;
        const raw = match?.touchedFiles;
        const touchedFiles: TidyUpTouchedFile[] = [];
        if (Array.isArray(raw)) {
          for (const value of raw) {
            if (typeof value !== "object" || value === null) continue;
            const record = value as {
              readonly path?: unknown;
              readonly revision?: unknown;
              readonly previousRevision?: unknown;
            };
            if (
              typeof record.path !== "string" ||
              record.path.length === 0 ||
              record.path === "MEMORY.md" ||
              typeof record.revision !== "number" ||
              !Number.isInteger(record.revision) ||
              record.revision < 1
            ) {
              continue;
            }
            touchedFiles.push({
              path: record.path,
              revision: record.revision,
              previousRevision:
                typeof record.previousRevision === "number" ? record.previousRevision : 0,
            });
          }
        }
        const previousRevision =
          typeof match?.previousRevision === "number" &&
          Number.isInteger(match.previousRevision) &&
          match.previousRevision >= 0
            ? match.previousRevision
            : null;
        return {
          touchedFiles,
          /** Set only when `revision` is the tidy-up's own result revision. */
          restoreFromPrevious: written === null ? null : previousRevision,
        };
      });

      const undoTidyUp: BotAutomationService["Service"]["undoTidyUp"] = Effect.fnUntraced(
        function* (botId: string, revision: number, undoOptions?: TidyUpUndoOptions) {
          yield* assertExpectedEpoch(botId, undoOptions?.expectedEpoch);
          yield* assertLocalHomeWriterFor("undoTidyUp", botId);
          const bot = yield* repository.getBot(botId);
          const revisions = yield* repository.listMemoryRevisions(botId);
          const target = revisions.find((entry) => entry.revision === revision);
          if (target === undefined) {
            return yield* new BotRepository.BotMemoryRevisionNotFoundError({ botId, revision });
          }
          yield* BotHomeSnapshot.validateBotHomePath(target.path).pipe(
            Effect.mapError(
              (error) =>
                new BotRepository.BotValidationError({
                  field: "path",
                  reason: error.reason,
                }),
            ),
          );
          const restoredContents: string[] = [];
          const beforeFile = yield* repository.readHomeFile(botId, target.path);
          const tidyRun = yield* findTidyUpRunForUndo(botId, revision);
          const touchedFiles = tidyRun.touchedFiles;
          const revertedFiles: Array<{
            readonly path: string;
            readonly revision: number;
            readonly revertedRevision: number;
          }> = [];
          const fileUndoRequestId = (path: string): { readonly clientRequestId?: string } =>
            undoOptions?.clientRequestId === undefined
              ? {}
              : { clientRequestId: `${undoOptions.clientRequestId}:${path}` };
          for (const entry of touchedFiles) {
            if (entry.previousRevision > 0) {
              const reverted = yield* repository.undoMemoryRevision({
                botId,
                revision: entry.previousRevision,
                ...fileUndoRequestId(entry.path),
              });
              yield* syncHomeFile(botId, reverted.path, reverted.content);
              restoredContents.push(reverted.content);
              revertedFiles.push({
                path: reverted.path,
                revision: reverted.revision,
                revertedRevision: entry.previousRevision,
              });
              continue;
            }
            // The tidy-up created this file: its pre-tidy state is no content at all.
            const current = yield* repository.readHomeFile(botId, entry.path);
            if ((current.content ?? "") === "") continue;
            const cleared = yield* repository.writeHomeFile({
              botId,
              path: entry.path,
              content: "",
              baseVersion: current.revision,
              ...fileUndoRequestId(entry.path),
            });
            yield* syncHomeFile(botId, cleared.path, cleared.content);
            revertedFiles.push({
              path: cleared.path,
              revision: cleared.revision,
              revertedRevision: 0,
            });
          }
          // A tidy-up's own revision holds its result, so undo restores the revision before it;
          // `0` means MEMORY.md did not exist yet. Older callers pass that earlier revision.
          const restoreFrom = tidyRun.restoreFromPrevious;
          const restoredFrom = restoreFrom ?? revision;
          const undo: BotRepository.UndoMemoryRevisionResult =
            restoreFrom === null || restoreFrom > 0
              ? yield* repository.undoMemoryRevision({
                  botId,
                  revision: restoreFrom ?? revision,
                  ...(undoOptions?.clientRequestId === undefined
                    ? {}
                    : { clientRequestId: undoOptions.clientRequestId }),
                })
              : yield* repository
                  .writeHomeFile({
                    botId,
                    path: target.path,
                    content: "",
                    baseVersion: beforeFile.revision,
                    ...(undoOptions?.clientRequestId === undefined
                      ? {}
                      : { clientRequestId: undoOptions.clientRequestId }),
                  })
                  .pipe(Effect.map((written) => ({ ...written, revertedFromRevision: 0 })));
          yield* syncHomeFile(botId, undo.path, undo.content);
          restoredContents.push(undo.content);
          yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.gen(function* () {
                let state = yield* BotMemoryState.readBotMemoryState(sql, botId);
                let clearedTombstones = 0;
                let clearedTidyUpRemovals = 0;
                for (const content of restoredContents) {
                  const cleared = BotMemoryState.clearBotMemoryProtectionForRestoredContent(
                    state,
                    content,
                  );
                  state = cleared.state;
                  clearedTombstones += cleared.clearedTombstones;
                  clearedTidyUpRemovals += cleared.clearedTidyUpRemovals;
                }
                if (clearedTombstones > 0 || clearedTidyUpRemovals > 0) {
                  const nowIso = isoFromMillis(yield* nowMillisEffect);
                  yield* BotMemoryState.writeBotMemoryState(sql, botId, state, nowIso);
                }
              }),
            ),
          );
          const previous = beforeFile.content;
          const diff = memoryDiff(previous, undo.content);
          const nowMillis = yield* nowMillisEffect;
          const nowIso = isoFromMillis(nowMillis);
          const dedupeKey = `tidy-up-undo:${revision}:${undo.revision}:${undoOptions?.clientRequestId ?? NodeCrypto.randomUUID()}`;
          const inserted = yield* withSql(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              insertRun(sql, {
                automationId: tidyUpAutomationId(botId),
                botId,
                trigger: "tidy-up",
                dedupeKey,
                status: "completed",
                scheduledFor: nowIso,
                wakeBot: false,
                modelWoken: false,
                deliveryStatus: "noted",
                resultNote: `Tidy-up undid revision ${revision}.`,
                context: {
                  kind: "tidy-up-undo",
                  path: undo.path,
                  revision: undo.revision,
                  revertedRevision: restoredFrom,
                  revertedFromRevision: undo.revertedFromRevision,
                  revertedFiles,
                  previousContent: previous,
                  content: undo.content,
                  diff,
                },
                epoch: bot.activeEpoch,
                createdAt: nowIso,
                finishedAt: nowIso,
              }),
            ),
          );
          return {
            undo,
            run: inserted.run,
            diff,
          } satisfies TidyUpUndoResult;
        },
      );

      const linkConnectorAccount: BotAutomationService["Service"]["linkConnectorAccount"] =
        Effect.fnUntraced(function* (input: LinkConnectorInput) {
          const bot = yield* repository.getBot(input.botId);
          const platform = input.platform.trim().toLowerCase();
          if (platform.length === 0) {
            return yield* new BotRepository.BotValidationError({
              field: "platform",
              reason: "must not be empty",
            });
          }
          const nowIso = isoFromMillis(yield* nowMillisEffect);
          const accountId = newId("account");
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
              INSERT INTO connector_accounts (
                account_id,
                bot_id,
                platform,
                external_account_id,
                display_name,
                status,
                config_json,
                created_at,
                updated_at,
                revoked_at
              ) VALUES (
                ${accountId},
                ${bot.botId},
                ${platform},
                ${input.externalAccountId},
                ${input.displayName ?? null},
                'paired',
                '{}',
                ${nowIso},
                ${nowIso},
                NULL
              )
              ON CONFLICT(bot_id, platform, external_account_id) DO UPDATE SET
                display_name = excluded.display_name,
                status = 'paired',
                updated_at = excluded.updated_at,
                revoked_at = NULL
            `,
            ),
          );
        });

      const disconnectConnectorAccount: BotAutomationService["Service"]["disconnectConnectorAccount"] =
        Effect.fnUntraced(function* (botId: string, platform: string) {
          const normalized = platform.trim().toLowerCase();
          const nowIso = isoFromMillis(yield* nowMillisEffect);
          yield* withSql(
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`
              UPDATE connector_accounts
              SET status = 'revoked', revoked_at = ${nowIso}, updated_at = ${nowIso}
              WHERE bot_id = ${botId} AND platform = ${normalized}
            `,
            ),
          );
        });

      const registerWithScheduler: BotAutomationService["Service"]["registerWithScheduler"] =
        Effect.fnUntraced(function* (name = "bot-automations") {
          yield* scheduler.register(
            name,
            Effect.gen(function* () {
              const maintenanceGate = Option.isSome(maintenanceGateAtMake)
                ? maintenanceGateAtMake
                : yield* Effect.serviceOption(BotMaintenanceGate.BotMaintenanceGate);
              const runTick = Effect.gen(function* () {
                const now = yield* nowMillisEffect;
                yield* tick(now);
              });
              if (Option.isSome(maintenanceGate)) {
                yield* maintenanceGate.value.runBackground(runTick).pipe(Effect.asVoid);
              } else {
                yield* runTick;
              }
            }).pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) => Effect.logWarning("Bot automation tick failed", { cause }),
              ),
            ),
          );
        });

      const acceptSuggestion = Effect.fn("BotAutomationService.acceptSuggestion")(function* (
        suggestionId: string,
      ) {
        return yield* resolveSuggestion(suggestionId, "accepted");
      });
      const dismissSuggestion = Effect.fn("BotAutomationService.dismissSuggestion")(function* (
        suggestionId: string,
      ) {
        return yield* resolveSuggestion(suggestionId, "dismissed");
      });
      const checkLookAroundTool = Effect.fn("BotAutomationService.checkLookAroundTool")(function* (
        toolName: string,
        input: unknown,
      ) {
        return yield* Effect.succeed(BotLookAroundPrompt.lookAroundToolDecision(toolName, input));
      });

      return BotAutomationService.of({
        registerWithScheduler,
        tick,
        saveAutomation,
        deleteAutomation,
        setAutomationEnabled,
        pauseAutomation,
        resumeAutomation,
        runNow,
        completeRun,
        failDispatchedRun,
        cancelRun,
        listRuns,
        recordExternalEvent,
        listAutomations,
        saveProactiveSettings,
        getProactiveSettings,
        deliverPrWatchEvent,
        getHomepageCard,
        closeWait,
        recordLookAroundOutcome,
        recordSuggestionFromTool,
        runLookAroundNow,
        listSuggestions,
        acceptSuggestion,
        dismissSuggestion,
        checkLookAroundTool,
        runTidyUp,
        undoTidyUp,
        linkConnectorAccount,
        disconnectConnectorAccount,
      });
    }),
  );

export const layer = layerWithOptions();

interface BotLookAroundRecordState {
  readonly consecutiveFailures: number;
  readonly suppressed: boolean;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
  readonly lastOutcome: string | null;
  readonly lastError: string | null;
  readonly lastLookedAt: string | null;
  readonly nextDueAt: string | null;
  readonly usageLimitedUntil: string | null;
  readonly updatedAt: string;
}
