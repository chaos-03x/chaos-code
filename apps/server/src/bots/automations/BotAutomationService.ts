// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local run and suggestion ids; ids are not replay seeds or credentials.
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
import * as BotRepository from "../store/BotRepository.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotHomeSnapshot from "../sync/BotHomeSnapshot.ts";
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
  },
) {
  override get message(): string {
    return this.reason ?? "The automation could not be dispatched.";
  }
}

export type BotAutomationServiceError =
  | BotAutomationOwnershipError
  | BotAutomationConnectorMissingError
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
        pr_key TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        event_kind TEXT NOT NULL,
        automation_id TEXT NOT NULL,
        source TEXT NOT NULL,
        source_event_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (pr_key, head_sha, event_kind)
      )
    `;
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
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly schedule?: string | null | undefined;
  readonly timeZone: string;
  readonly enabled?: boolean | undefined;
  readonly status?: BotRepository.AutomationStatus | undefined;
  readonly eventSource?: string | null | undefined;
  readonly eventName?: string | null | undefined;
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
}

export interface ExternalEventInput {
  readonly source: string;
  readonly eventId: string;
  readonly eventKind?: string | undefined;
  readonly prKey?: string | undefined;
  readonly headSha?: string | undefined;
  readonly payload?: Readonly<Record<string, unknown>> | undefined;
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
  readonly content: string;
  readonly baseVersion?: number | undefined;
  readonly clientRequestId?: string | undefined;
  readonly expectedEpoch?: number | undefined;
}

export interface TidyUpResult {
  readonly run: BotAutomationRunRecord;
  readonly path: string;
  readonly revision: number;
  readonly content: string;
  readonly previousContent: string | null;
  readonly diff: string;
  readonly replayed: boolean;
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

export type LookAroundToolDecision =
  | { readonly decision: "allow" }
  | { readonly decision: "deny"; readonly reason: string };

export interface BotAutomationServiceOptions {
  readonly botTimeoutMs?: number | undefined;
  readonly catchUpWindowMs?: number | undefined;
  readonly hangTimeoutMs?: number | undefined;
  readonly dispatchTimeoutMs?: number | undefined;
  readonly localMachineId?: string | undefined;
  readonly dispatch?:
    | ((input: {
        readonly automation: BotRepository.AutomationRecord;
        readonly run: BotAutomationRunRecord;
        readonly executionChatId: string;
        readonly deliveryChatId: string | null;
        readonly wakeBot: boolean;
        readonly targetDestination: "chat" | "home";
      }) => Effect.Effect<void, BotAutomationDispatchError>)
    | undefined;
}

const READ_TOOLS: ReadonlySet<string> = new Set([
  "Read",
  "Grep",
  "Glob",
  "LS",
  "TodoWrite",
  "ToolSearch",
]);
const DENIED_TOOL_REASON_PREFIX = "Looking around can only read";
const GIT_READ_SUBCOMMANDS = new Set(["log", "show", "diff", "status", "rev-parse", "ls-files"]);
const GH_READ_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: new Set(["view", "list", "checks", "diff"]),
  issue: new Set(["view", "list"]),
  run: new Set(["view", "list"]),
};
const GIT_BRANCH_LISTING_FLAGS = new Set(["-a", "-r", "--all", "--remotes"]);

function shellWordRefusal(args: readonly string[], program: string): string | null {
  for (const word of args) {
    if (word.startsWith(">") || word.startsWith("<")) {
      return `${DENIED_TOOL_REASON_PREFIX}: redirection writes or reads outside the allow-list.`;
    }
    if (program === "git") {
      if (
        word.startsWith("-c") ||
        word.startsWith("--output") ||
        word.startsWith("--ext-diff") ||
        word.startsWith("--textconv") ||
        word.startsWith("--exec") ||
        word.startsWith("--upload-pack")
      ) {
        return `${DENIED_TOOL_REASON_PREFIX}: "${word}" makes git more than a read.`;
      }
    }
    if (program === "gh") {
      if (
        word === "--method" ||
        word.startsWith("--method=") ||
        word === "--input" ||
        word.startsWith("--input=") ||
        word === "--field" ||
        word.startsWith("--field=") ||
        word === "--raw-field" ||
        word.startsWith("--raw-field=") ||
        word === "--web" ||
        word.startsWith("--web=") ||
        word === "-X" ||
        /^-[^-]*[XfF]/.test(word) ||
        /^-R./.test(word) ||
        (word.includes("://") && !word.startsWith("https://github.com/"))
      ) {
        return `${DENIED_TOOL_REASON_PREFIX}: "${word}" makes gh more than a read.`;
      }
    }
  }
  return null;
}

function shellPartDecision(part: string): LookAroundToolDecision {
  const trimmed = part.trim();
  if (trimmed.length === 0) {
    return {
      decision: "deny",
      reason: `${DENIED_TOOL_REASON_PREFIX}: an empty command runs nothing.`,
    };
  }
  if (
    trimmed.includes("|") ||
    trimmed.includes("`") ||
    trimmed.includes("$(") ||
    trimmed.includes("&") ||
    trimmed.includes("(") ||
    trimmed.includes(")")
  ) {
    return {
      decision: "deny",
      reason: `${DENIED_TOOL_REASON_PREFIX}: shell syntax is not a read.`,
    };
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  const [program, ...rest] = words;
  if (program === undefined) {
    return {
      decision: "deny",
      reason: `${DENIED_TOOL_REASON_PREFIX}: an empty command runs nothing.`,
    };
  }
  if (program === "git") {
    const subcommand = rest[0];
    if (subcommand !== undefined && GIT_READ_SUBCOMMANDS.has(subcommand)) {
      const refusal = shellWordRefusal(rest.slice(1), program);
      return refusal === null ? { decision: "allow" } : { decision: "deny", reason: refusal };
    }
    if (subcommand === "branch") {
      const flags = rest.slice(1);
      if (flags.length > 0 && flags.every((flag) => GIT_BRANCH_LISTING_FLAGS.has(flag))) {
        return { decision: "allow" };
      }
      return {
        decision: "deny",
        reason: `${DENIED_TOOL_REASON_PREFIX}: git branch may only list branches.`,
      };
    }
    return {
      decision: "deny",
      reason: `${DENIED_TOOL_REASON_PREFIX}: git ${subcommand ?? ""} isn't a read.`,
    };
  }
  if (program === "gh") {
    const group = rest[0];
    const subcommand = rest[1];
    const allowed = group === undefined ? undefined : GH_READ_SUBCOMMANDS[group];
    if (group !== undefined && subcommand !== undefined && allowed?.has(subcommand)) {
      const refusal = shellWordRefusal(rest.slice(2), program);
      return refusal === null ? { decision: "allow" } : { decision: "deny", reason: refusal };
    }
    return {
      decision: "deny",
      reason: `${DENIED_TOOL_REASON_PREFIX}: gh ${[group, subcommand].filter(Boolean).join(" ")} isn't a read.`,
    };
  }
  return { decision: "deny", reason: `${DENIED_TOOL_REASON_PREFIX}: "${program}" isn't a read.` };
}

/** Read-only policy for built-in look-around runs: anything not proven to be a read is denied. */
export function lookAroundToolDecision(toolName: string, input: unknown): LookAroundToolDecision {
  if (READ_TOOLS.has(toolName)) {
    return { decision: "allow" };
  }
  if (toolName === "Bash" || toolName === "PowerShell") {
    const command =
      typeof input === "object" && input !== null && "command" in input
        ? (input as { readonly command?: unknown }).command
        : undefined;
    if (typeof command !== "string") {
      return { decision: "deny", reason: `${DENIED_TOOL_REASON_PREFIX}: the command is missing.` };
    }
    const parts = command.split(/\s*(?:&&|;|\n)\s*/).filter((part) => part.length > 0);
    if (parts.length === 0) {
      return {
        decision: "deny",
        reason: `${DENIED_TOOL_REASON_PREFIX}: an empty command runs nothing.`,
      };
    }
    for (const part of parts) {
      const decision = shellPartDecision(part);
      if (decision.decision === "deny") {
        return decision;
      }
    }
    return { decision: "allow" };
  }
  return {
    decision: "deny",
    reason: `${DENIED_TOOL_REASON_PREFIX}: the ${toolName} tool isn't allowed; suggest anything else as a next step instead.`,
  };
}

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

const readConfig = (config: Readonly<Record<string, unknown>>): BotAutomationConfig =>
  config as BotAutomationConfig;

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

const newId = (prefix: string): string => `${prefix}-${NodeCrypto.randomUUID()}`;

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

const listRunRows = Effect.fn("BotAutomationService.listRunRows")(function* (
  sql: SqlClient.SqlClient,
  filter: ListRunsFilter,
) {
  const botId = filter.botId ?? null;
  const automationId = filter.automationId ?? null;
  const limit = Math.max(1, Math.min(filter.limit ?? 1000, 5000));
  const rows = yield* sql<RunRow>`
    SELECT * FROM bot_automation_runs
    WHERE (${botId} IS NULL OR bot_id = ${botId})
      AND (${automationId} IS NULL OR automation_id = ${automationId})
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
      epoch = ${epoch}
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
      dispatched_at = ${nowIso},
      updated_at = ${nowIso},
      error_code = NULL,
      error_message = NULL
    WHERE run_id = ${runId}
    RETURNING *
  `;
  return rows[0] === undefined ? null : rowToRun(rows[0]);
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
  | "coordinator_other_machine";

type BotExecutionEligibility =
  | { readonly eligible: true; readonly reason: null; readonly activeEpoch: number }
  | {
      readonly eligible: false;
      readonly reason: BotExecutionIneligibleReason;
      readonly activeEpoch: number;
    };

const validEpoch = (value: unknown, fallback: number): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
};

const stripLegacyOwnerEpoch = (
  config: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const sanitized: Record<string, unknown> = { ...config };
  delete sanitized.ownerEpoch;
  return sanitized;
};

const automationResumeFloorMs = (config: BotAutomationConfig): number | undefined => {
  for (const key of ["executableAfterMs", "resumeFloorMs"] as const) {
    const value = config[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
};

const resolveBotExecutionEligibility = Effect.fn(
  "BotAutomationService.resolveBotExecutionEligibility",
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
        localMachineId !== undefined &&
        String(coordinator.active_machine_id) !== localMachineId
      ) {
        return {
          eligible: false,
          reason: "coordinator_other_machine",
          activeEpoch,
        } satisfies BotExecutionEligibility;
      }
      return { eligible: true, reason: null, activeEpoch } satisfies BotExecutionEligibility;
    }
  }
  return {
    eligible: true,
    reason: null,
    activeEpoch: fallbackEpoch,
  } satisfies BotExecutionEligibility;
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
        readonly resultNote?: string | undefined;
        readonly delivered?: boolean | undefined;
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
      input: TidyUpInput,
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

      const getEligibility = Effect.fnUntraced(function* (botId: string) {
        return yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) =>
            resolveBotExecutionEligibility(sql, botId, localMachineId),
          ),
        );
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
                        : "the bot coordinator is not active",
          });
        }
        return eligibility;
      });

      const assertConnectorPaired = Effect.fnUntraced(function* (botId: string, platform: string) {
        const paired = yield* withSql(
          Effect.flatMap(SqlClient.SqlClient, (sql) => isConnectorPairedSql(sql, botId, platform)),
        );
        if (!paired) {
          return yield* new BotAutomationConnectorMissingError({ botId, platform });
        }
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
            const eligibility = yield* resolveBotExecutionEligibility(
              sql,
              automation.botId,
              localMachineId,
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
              return { claimed: false as const, run: failed ?? currentRun };
            }
            if (!eligibility.eligible) {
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
            if (currentRun.trigger !== "manual") {
              const floorMs = automationResumeFloorMs(readConfig(automation.config));
              const boundary = yield* getBotResumeBoundary(sql, automation.botId);
              const scheduledMs =
                millisFromIso(currentRun.scheduledFor) ??
                millisFromIso(currentRun.createdAt) ??
                nowMillis;
              if (
                (floorMs !== undefined && scheduledMs < floorMs) ||
                isBeforeResumeBoundary(scheduledMs, boundary)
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
            const next = yield* markRunDispatching(sql, runId, eligibility.activeEpoch, nowIso);
            return { claimed: next !== null, run: next };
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
        const recheckDispatchEligibility = Effect.fnUntraced(function* (
          runEpoch: number,
          errorNowIso: string,
        ) {
          return yield* withSql(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const eligibility = yield* resolveBotExecutionEligibility(
                sql,
                automation.botId,
                localMachineId,
              );
              if (eligibility.eligible && eligibility.activeEpoch === runEpoch) {
                return { ok: true as const, epoch: eligibility.activeEpoch };
              }
              const code = eligibility.eligible ? "stale_epoch" : eligibility.reason;
              const message = eligibility.eligible
                ? "The bot's execution epoch changed before this run started."
                : eligibility.reason === "bot_paused" ||
                    eligibility.reason === "bot_archived" ||
                    eligibility.reason === "bot_not_active" ||
                    eligibility.reason === "bot_missing"
                  ? "The bot is not active, so the run was skipped."
                  : "The bot coordinator is no longer active on this machine.";
              const updated = yield* markRunTerminal(
                sql,
                runId,
                "skipped_closed",
                code,
                message,
                errorNowIso,
              );
              return { ok: false as const, run: updated };
            }),
          );
        });
        const initialEligibility = yield* recheckDispatchEligibility(run.epoch, nowIso);
        if (!initialEligibility.ok) {
          return initialEligibility.run ?? run;
        }
        const config = readConfig(automation.config);
        const homeChat = yield* repository.getHomeChat(automation.botId);
        const chats = yield* repository.listChats(automation.botId);
        const targets = chats.map(mapChatTarget);
        const home = mapChatTarget(homeChat);
        const plannedExecutionChatId = config.executionChatId ?? automation.chatId ?? null;
        let executionKind: AutomationTargetKind;
        if (config.targetKind !== undefined) {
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
          if (config.deliveryChatId != null) {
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
        const wakeBot = config.wakeBot ?? true;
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
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`UPDATE automations SET enabled = 0, status = 'archived', updated_at = ${nowIso} WHERE automation_id = ${automation.automationId}`,
              ),
            );
            yield* rememberItemEnded(
              run.itemId,
              "Wait could not start: no dispatcher is configured.",
            );
          }
          return failed ?? run;
        }
        if (wakeBot && dispatch !== undefined) {
          const beforeDispatch = yield* recheckDispatchEligibility(run.epoch, nowIso);
          if (!beforeDispatch.ok) {
            return beforeDispatch.run ?? run;
          }
          const timeoutMs =
            config.dispatchTimeoutMs ?? options.dispatchTimeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
          const hookAttempt = yield* dispatch({
            automation,
            run,
            executionChatId: routed.chatId,
            deliveryChatId,
            wakeBot,
            targetDestination: routed.destination,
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
            const failureReason =
              failure !== undefined &&
              typeof failure.message === "string" &&
              failure.message.length > 0
                ? failure.message
                : undefined;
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
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (sql) =>
                    sql`UPDATE automations SET enabled = 0, status = 'archived', updated_at = ${nowIso} WHERE automation_id = ${automation.automationId}`,
                ),
              );
            }
            return failed ?? run;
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
                },
                nowIso,
              ),
            ),
          );
          if (isWaitAutomation(automation)) {
            yield* withSql(
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`UPDATE automations SET enabled = 0, status = 'archived', updated_at = ${nowIso} WHERE automation_id = ${automation.automationId}`,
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
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) =>
                sql`UPDATE automations SET enabled = 0, status = 'archived', updated_at = ${nowIso} WHERE automation_id = ${automation.automationId}`,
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
        const planned = yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const touched = new Set<string>();
            const toDispatch: Array<{ readonly automationId: string; readonly runId: string }> = [];
            const eligibilityByBot = new Map<string, BotExecutionEligibility>();
            const botBoundaryByBot = new Map<string, BotResumeBoundary>();
            const getEligibilityFor = Effect.fn("BotAutomationService.tick.eligibilityFor")(
              function* (botId: string) {
                const cached = eligibilityByBot.get(botId);
                if (cached !== undefined) {
                  return cached;
                }
                const eligibility = yield* resolveBotExecutionEligibility(
                  sql,
                  botId,
                  localMachineId,
                );
                eligibilityByBot.set(botId, eligibility);
                return eligibility;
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
              const eligibility = yield* getEligibilityFor(automation.botId);
              if (eligibility.reason === "bot_missing" || !eligibility.eligible) {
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
              const config = readConfig(automation.config);
              const floorMs = automationResumeFloorMs(config);
              const boundary = yield* getBotBoundaryFor(automation.botId);
              const catchUpWindowMs =
                config.catchUpWindowMs ?? options.catchUpWindowMs ?? DEFAULT_CATCH_UP_WINDOW_MS;
              const scheduledMs =
                millisFromIso(run.scheduledFor) ?? millisFromIso(run.createdAt) ?? nowMillis;
              if (
                run.trigger !== "manual" &&
                ((floorMs !== undefined && scheduledMs < floorMs) ||
                  isBeforeResumeBoundary(scheduledMs, boundary))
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
                const eligibility = yield* getEligibilityFor(automation.botId);
                if (!eligibility.eligible) {
                  return;
                }
                if (
                  tickOptions?.expectedEpoch !== undefined &&
                  eligibility.activeEpoch !== tickOptions.expectedEpoch
                ) {
                  return;
                }
                const config = readConfig(automation.config);
                const floorMs = automationResumeFloorMs(config);
                const boundary = yield* getBotBoundaryFor(automation.botId);
                if (isWaitAutomation(automation)) {
                  const by = config.once?.by;
                  if (typeof by !== "number" || by > nowMillis) {
                    return;
                  }
                  const existingRuns = yield* sql<RunRow>`
                    SELECT * FROM bot_automation_runs
                    WHERE automation_id = ${automation.automationId}
                    ORDER BY created_at ASC, run_id ASC
                  `;
                  const alreadyEnded = existingRuns.some((row) => {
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
                  if (alreadyEnded) {
                    return;
                  }
                  if (
                    (floorMs !== undefined && by < floorMs) ||
                    isBeforeResumeBoundary(by, boundary)
                  ) {
                    const skipped = yield* insertRun(sql, {
                      automationId: automation.automationId,
                      botId: automation.botId,
                      trigger: "wait",
                      dedupeKey: `wait:${by}`,
                      status: "skipped_missed",
                      scheduledFor: isoFromMillis(by),
                      wakeBot: config.wakeBot ?? true,
                      itemId: config.itemId ?? config.once?.itemId ?? null,
                      context: {
                        ...automation.config,
                        itemId: config.itemId ?? config.once?.itemId ?? null,
                        waitId: config.waitId ?? config.once?.waitId ?? null,
                        endReason: "before_resume_floor",
                      },
                      errorCode: "before_resume_floor",
                      errorMessage: "The wait ended inside a paused window before resume.",
                      epoch: eligibility.activeEpoch,
                      createdAt: nowIso,
                      finishedAt: nowIso,
                    });
                    touched.add(skipped.run.runId);
                    yield* sql`
                      UPDATE automations
                      SET enabled = 0, status = 'archived', updated_at = ${nowIso}
                      WHERE automation_id = ${automation.automationId}
                    `;
                    return;
                  }
                  const itemId = config.itemId ?? config.once?.itemId ?? null;
                  const inserted = yield* insertRun(sql, {
                    automationId: automation.automationId,
                    botId: automation.botId,
                    trigger: "wait",
                    dedupeKey: `wait:${by}`,
                    status: "pending",
                    scheduledFor: isoFromMillis(by),
                    wakeBot: config.wakeBot ?? true,
                    itemId,
                    context: {
                      ...automation.config,
                      itemId,
                      waitId: config.waitId ?? config.once?.waitId ?? null,
                    },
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
        return [...results.values()];
      });

      const saveAutomation: BotAutomationService["Service"]["saveAutomation"] = Effect.fnUntraced(
        function* (input: SaveAutomationInput) {
          const timeZone = input.timeZone.trim();
          if (timeZone.length === 0 || !isKnownTimeZone(timeZone)) {
            return yield* new BotRepository.BotInvalidTimeZoneError({
              timeZone: input.timeZone,
            });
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
              return yield* new BotRepository.BotValidationError({
                field: "schedule",
                reason: scheduleError,
              });
            }
          }
          const sanitizedConfig = stripLegacyOwnerEpoch(input.config ?? {});
          if (input.expectedEpoch !== undefined) {
            yield* assertExpectedEpoch(input.botId, input.expectedEpoch);
          }
          const eventSource = input.eventSource?.trim() || undefined;
          const platform =
            eventSource !== undefined
              ? connectorPlatformFor(eventSource)
              : sanitizedConfig.prWatch !== undefined
                ? "github"
                : undefined;
          if (platform !== undefined) {
            yield* assertConnectorPaired(input.botId, platform);
          }
          const existing =
            input.automationId === undefined
              ? null
              : yield* withSql(
                  Effect.flatMap(SqlClient.SqlClient, (sql) =>
                    getAutomationRow(sql, input.automationId ?? ""),
                  ),
                );
          const existingConfig = existing === null ? {} : stripLegacyOwnerEpoch(existing.config);
          const config: Record<string, unknown> = { ...sanitizedConfig };
          for (const key of [
            "pausedAt",
            "resumedAt",
            "executableAfterMs",
            "resumeFloorMs",
          ] as const) {
            if (!(key in config) && key in existingConfig) {
              config[key] = existingConfig[key];
            }
          }
          const nextStatus: BotRepository.AutomationStatus = input.status ?? "active";
          const nextEnabled = input.enabled ?? nextStatus === "active";
          const wasActive = existing !== null && existing.enabled && existing.status === "active";
          const nextIsActive = nextEnabled && nextStatus === "active";
          if (existing !== null && !wasActive && nextIsActive) {
            // Re-enabling an automation that stayed `status: 'active'` must move the resume floor
            // too, or the tick backfills everything that came due while it was disabled.
            const nowMillis = yield* nowMillisEffect;
            const previousFloor = automationResumeFloorMs(readConfig(existingConfig));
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
            ...(input.kind === undefined ? {} : { kind: input.kind }),
            name: input.name,
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
            timeZone,
            ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.eventSource === undefined ? {} : { eventSource: input.eventSource }),
            ...(input.eventName === undefined ? {} : { eventName: input.eventName }),
            config,
          });
        },
      );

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
          const nowMillis = yield* nowMillisEffect;
          const existingConfig = stripLegacyOwnerEpoch(automation.config);
          const config: Record<string, unknown> = { ...existingConfig };
          const wasActive = automation.enabled && automation.status === "active";
          if (!enabled) {
            if (wasActive || typeof config.pausedAt !== "number") {
              config.pausedAt = nowMillis;
            }
            delete config.resumedAt;
          } else if (!wasActive) {
            const previousFloor = automationResumeFloorMs(readConfig(existingConfig));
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
        const inserted = yield* withSql(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const eligibility = yield* resolveBotExecutionEligibility(
              sql,
              automation.botId,
              localMachineId,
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
          return yield* withSql(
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
              const rows = yield* sql<{ readonly automation_id: string }>`
                DELETE FROM automations WHERE automation_id = ${automation.automationId}
                RETURNING automation_id
              `;
              return rows.length > 0;
            }),
          );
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
            readonly resultNote?: string | undefined;
            readonly delivered?: boolean | undefined;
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
              if (run.status !== "dispatched" && run.status !== "dispatching") {
                return run;
              }
              const updated = yield* sql<RunRow>`
                UPDATE bot_automation_runs
                SET
                  status = 'completed',
                  delivery_status = ${input?.delivered === false ? "noted" : run.wakeBot ? "delivered" : "noted"},
                  result_note = COALESCE(${input?.resultNote ?? null}, result_note),
                  finished_at = ${nowIso},
                  updated_at = ${nowIso}
                WHERE run_id = ${runId}
                RETURNING *
              `;
              return updated[0] === undefined ? run : rowToRun(updated[0]);
            }),
          );
        },
      );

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
          const source = input.source.trim();
          const eventId = input.eventId.trim();
          if (source.length === 0 || eventId.length === 0) {
            return yield* new BotRepository.BotValidationError({
              field: "event",
              reason: "source and eventId must not be empty",
            });
          }
          const prKey = input.prKey?.trim() || undefined;
          const headSha = input.headSha?.trim() || undefined;
          const payload = input.payload ?? {};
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
              const platform = connectorPlatformFor(source);
              const paired = yield* isConnectorPairedSql(sql, automation.botId, platform);
              if (!paired) {
                return yield* new BotAutomationConnectorMissingError({
                  botId: automation.botId,
                  platform,
                });
              }
              const eventKind =
                input.eventKind?.trim() ||
                (typeof payload.eventKind === "string" ? payload.eventKind : undefined) ||
                config.eventKind ||
                automation.eventName ||
                source;
              if (
                automation.eventSource !== null &&
                automation.eventSource.length > 0 &&
                automation.eventSource !== source
              ) {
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
                  readonly pr_key: string;
                  readonly head_sha: string;
                  readonly event_kind: string;
                  readonly automation_id: string;
                }>`
                  SELECT pr_key, head_sha, event_kind, automation_id
                  FROM bot_pr_watch_events
                  WHERE pr_key = ${prKey} AND head_sha = ${headSha} AND event_kind = ${eventKind}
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
                yield* sql`
                  INSERT INTO bot_pr_watch_events (
                    pr_key, head_sha, event_kind, automation_id, source, source_event_id, created_at
                  ) VALUES (
                    ${prKey}, ${headSha}, ${eventKind}, ${automation.automationId}, ${source}, ${eventId}, ${nowIso}
                  )
                  ON CONFLICT(pr_key, head_sha, event_kind) DO NOTHING
                `;
              }
              const itemId = config.itemId ?? config.once?.itemId ?? null;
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
                resultNote = "Look around finished.";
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
              const inserted = yield* insertRun(sql, {
                automationId: lookAroundAutomationId(botId),
                botId,
                trigger: "look-around",
                dedupeKey: `look-around:${nowMillis}:${NodeCrypto.randomUUID()}`,
                status: runStatus,
                scheduledFor: nowIso,
                wakeBot: true,
                context: { ...contextInput, outcome: input.outcome },
                errorCode,
                errorMessage,
                resultNote,
                epoch: bot.activeEpoch,
                createdAt: nowIso,
                finishedAt: nowIso,
                modelWoken: classification === "success",
                deliveryStatus: classification === "success" ? "noted" : "not_applicable",
              });
              const storedState = yield* upsertLookState(sql, {
                botId,
                kind: "look-around",
                consecutiveFailures: nextState.consecutiveFailures,
                suppressed: nextState.suppressed,
                disabled: nextState.disabled,
                disabledReason: nextState.disabledReason,
                lastOutcome: nextState.lastOutcome,
                lastError: nextState.lastError,
                lastRunId: inserted.run.runId,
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
                    runId: inserted.run.runId,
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
                run: inserted.run,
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

      const runTidyUp: BotAutomationService["Service"]["runTidyUp"] = Effect.fnUntraced(function* (
        botId: string,
        input: TidyUpInput,
      ) {
        yield* assertExpectedEpoch(botId, input.expectedEpoch);
        const bot = yield* repository.getBot(botId);
        const path = input.path?.trim() || "MEMORY.md";
        const before = yield* repository.readHomeFile(botId, path);
        const written = yield* repository.writeHomeFile({
          botId,
          path,
          content: input.content,
          baseVersion: input.baseVersion ?? before.revision,
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        });
        yield* syncHomeFile(botId, path, written.content);
        const diff = memoryDiff(before.content, input.content);
        const nowMillis = yield* nowMillisEffect;
        const nowIso = isoFromMillis(nowMillis);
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
                content: input.content,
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
          content: input.content,
          previousContent: before.content,
          diff,
          replayed: written.replayed,
        } satisfies TidyUpResult;
      });

      const undoTidyUp: BotAutomationService["Service"]["undoTidyUp"] = Effect.fnUntraced(
        function* (botId: string, revision: number, undoOptions?: TidyUpUndoOptions) {
          yield* assertExpectedEpoch(botId, undoOptions?.expectedEpoch);
          const bot = yield* repository.getBot(botId);
          const revisions = yield* repository.listMemoryRevisions(botId);
          const target = revisions.find((entry) => entry.revision === revision);
          if (target === undefined) {
            return yield* new BotRepository.BotMemoryRevisionNotFoundError({ botId, revision });
          }
          const beforeFile = yield* repository.readHomeFile(botId, target.path);
          const undo = yield* repository.undoMemoryRevision({
            botId,
            revision,
            ...(undoOptions?.clientRequestId === undefined
              ? {}
              : { clientRequestId: undoOptions.clientRequestId }),
          });
          yield* syncHomeFile(botId, undo.path, undo.content);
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
                  revertedFromRevision: revision,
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
              const now = yield* nowMillisEffect;
              yield* tick(now);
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
        return yield* Effect.succeed(lookAroundToolDecision(toolName, input));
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
        cancelRun,
        listRuns,
        recordExternalEvent,
        getHomepageCard,
        closeWait,
        recordLookAroundOutcome,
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
