// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local watch and wait ids; ids are not replay seeds or credentials.
/**
 * Bridges T3 pull-request watcher signals (and webhook/poll signals) onto Bot Items and Waits.
 *
 * The delivery ledger is keyed by (botId, prKey, headSha, eventKind), independent of source and
 * watcher count, so two watchers can never wake the same Bot twice for one commit. Re-arming after
 * a fix pushes a new head SHA while leaving the old SHA's ledger rows in place.
 */
import * as NodeCrypto from "node:crypto";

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

import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "../../sourceControl/threadPullRequests.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";

export const PR_WATCH_SOURCES = ["t3_watch", "webhook", "poll"] as const;
export type PrWatchSource = (typeof PR_WATCH_SOURCES)[number];

export interface BotPrKeyParts {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
}

/**
 * Parses `owner/repo#31` (GitHub shorthand) or `<host>/<owner>/<repo>#31` (including nested
 * repository paths) into a host-scoped pull request identity. Unknown/malformed input is null.
 */
export const parseBotPrKey = (raw: string): BotPrKeyParts | null => {
  const trimmed = raw.trim();
  const hash = trimmed.lastIndexOf("#");
  if (hash <= 0 || hash === trimmed.length - 1) return null;
  const numberText = trimmed.slice(hash + 1).trim();
  if (!/^[0-9]+$/.test(numberText)) return null;
  const number = Number(numberText);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  const path = trimmed.slice(0, hash).trim();
  const segments = path.split("/");
  if (segments.length < 2 || segments.some((segment) => segment.length === 0)) return null;
  const host = segments.length === 2 ? "github.com" : segments[0]!;
  const repository = segments.length === 2 ? segments.join("/") : segments.slice(1).join("/");
  const normalized = normalizeThreadPullRequestKey({ host, repository, number });
  return {
    host: normalized.host,
    repository: normalized.repository,
    number: normalized.number,
  };
};

/** The canonical `<host>/<owner>/<repo>#<N>` form T3's native pull request keys use. */
export const normalizeBotPrKey = (raw: string): string => {
  const parts = parseBotPrKey(raw);
  return parts === null ? raw.trim() : threadPullRequestKeyOf(parts);
};

export const botPrKeyAliases = (raw: string): ReadonlyArray<string> => {
  const canonical = normalizeBotPrKey(raw);
  const aliases = new Set<string>([canonical.toLowerCase()]);
  const parts = parseBotPrKey(canonical);
  // Legacy rows stored GitHub's shorthand `owner/repo#N` without the host.
  if (parts !== null && parts.host === "github.com") {
    aliases.add(`${parts.repository}#${parts.number}`.toLowerCase());
  }
  return [...aliases];
};

/** Canonical key plus its lower-cased legacy alias for SQL matching of old rows. */
const prKeyMatch = (raw: string) => {
  const canonical = normalizeBotPrKey(raw);
  const lower = canonical.toLowerCase();
  const legacy = botPrKeyAliases(raw).find((alias) => alias !== lower) ?? lower;
  return { canonical, lower, legacy };
};

export const PR_WATCH_EVENT_KINDS = [
  "ci_pending",
  "ci_passed",
  "ci_failed",
  "changes_requested",
  "approved",
  "merged",
  "closed",
] as const;
export type PrWatchEventKind = (typeof PR_WATCH_EVENT_KINDS)[number];

export const PR_WATCH_STATUSES = ["active", "merged", "closed", "expired", "cancelled"] as const;
export type PrWatchStatus = (typeof PR_WATCH_STATUSES)[number];

export const EXTERNAL_CI_WAIT_KIND = "external_ci" as const;
export const PR_WATCH_DEADLINE_EXPIRED_REASON = "deadline_expired" as const;
export const PR_WATCH_MERGED_REASON = "pr_merged" as const;
export const PR_WATCH_CLOSED_REASON = "pr_closed" as const;
const SUPERSEDED_BY_RECOVERED_WAIT_REASON = "superseded by recovered wait";

export type PrWatchOutcome =
  | "passive_wait"
  | "ready_to_merge"
  | "worker_retry"
  | "owner_decision"
  | "merge_approval"
  | "merged"
  | "closed";

export interface PrWatchEventClassification {
  readonly outcome: PrWatchOutcome;
  readonly actionable: boolean;
  readonly needsOwnerAction: boolean;
  readonly wakesBot: boolean;
}

export const classifyPrWatchEvent = (eventKind: PrWatchEventKind): PrWatchEventClassification => {
  switch (eventKind) {
    case "ci_pending":
      return {
        outcome: "passive_wait",
        actionable: false,
        needsOwnerAction: false,
        wakesBot: false,
      };
    case "ci_passed":
      return {
        outcome: "ready_to_merge",
        actionable: true,
        needsOwnerAction: false,
        wakesBot: true,
      };
    case "ci_failed":
      // A CI failure wakes the worker to retry; it is not an owner decision or merge approval.
      return {
        outcome: "worker_retry",
        actionable: true,
        needsOwnerAction: false,
        wakesBot: true,
      };
    case "changes_requested":
      return {
        outcome: "owner_decision",
        actionable: true,
        needsOwnerAction: true,
        wakesBot: true,
      };
    case "approved":
      return {
        outcome: "merge_approval",
        actionable: true,
        needsOwnerAction: true,
        wakesBot: true,
      };
    case "merged":
      return {
        outcome: "merged",
        actionable: false,
        needsOwnerAction: false,
        wakesBot: true,
      };
    case "closed":
      return {
        outcome: "closed",
        actionable: false,
        needsOwnerAction: false,
        wakesBot: true,
      };
  }
};

export class BotPrWatchNotFoundError extends Schema.TaggedError<BotPrWatchNotFoundError>()(
  "BotPrWatchNotFoundError",
  {
    watchId: Schema.String,
  },
) {
  override get message(): string {
    return `PR watch ${this.watchId} was not found.`;
  }
}

export type BotPrWatchBridgeError =
  | BotPrWatchNotFoundError
  | BotRepository.BotRepositoryError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | SqlError.SqlError;

const PR_WATCH_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS bot_pr_watches (
    watch_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES items(item_id) ON DELETE CASCADE,
    pr_key TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    source TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (
      status IN ('active', 'merged', 'closed', 'expired', 'cancelled')
    ),
    wait_id TEXT NOT NULL,
    deadline_at TEXT,
    end_reason TEXT,
    ended_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watches_active_idx
    ON bot_pr_watches (bot_id, pr_key, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watches_deadline_idx
    ON bot_pr_watches (status, deadline_at)`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watches_item_idx
    ON bot_pr_watches (item_id, status, created_at)`,
  `CREATE TABLE IF NOT EXISTS bot_pr_watch_deliveries (
    delivery_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
    watch_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    pr_key TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    event_kind TEXT NOT NULL,
    source TEXT NOT NULL,
    detail_json TEXT,
    outcome TEXT NOT NULL,
    needs_owner_action INTEGER NOT NULL DEFAULT 0,
    wake_bot INTEGER NOT NULL DEFAULT 0,
    wait_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (bot_id, pr_key, head_sha, event_kind)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watch_deliveries_bot_idx
    ON bot_pr_watch_deliveries (bot_id, created_at, delivery_id)`,
  `CREATE INDEX IF NOT EXISTS bot_pr_watch_deliveries_watch_idx
    ON bot_pr_watch_deliveries (watch_id, created_at)`,
] as const;

/** Own additive schema; idempotent across restarts and existing Bot databases. */
export const initBotPrWatchSchema = Effect.fn("BotPrWatchBridge.initBotPrWatchSchema")(function* (
  sql: SqlClient.SqlClient,
) {
  for (const statement of PR_WATCH_SCHEMA) {
    yield* sql.unsafe(statement);
  }
});

export interface RegisterPrWatchInput {
  readonly botId: string;
  readonly itemId: string;
  readonly prKey: string;
  readonly headSha: string;
  readonly deadlineAt?: string | null | undefined;
  readonly source?: PrWatchSource | undefined;
  /** Reuse an existing wait row (the MCP wait the bot already asked for) instead of minting one. */
  readonly waitId?: string | undefined;
  /** Reuse the watch id a surviving wait still names, so a move keeps the same watch identity. */
  readonly watchId?: string | undefined;
}

export interface IngestPrEventInput {
  readonly botId: string;
  readonly prKey: string;
  readonly headSha: string;
  readonly eventKind: PrWatchEventKind;
  readonly source?: PrWatchSource | undefined;
  readonly detail?: unknown;
}

export interface RearmAfterFixInput {
  readonly watchId: string;
  readonly newHeadSha: string;
  readonly deadlineAt?: string | null | undefined;
}

export interface EndPrWatchInput {
  readonly watchId: string;
  readonly status: "cancelled" | "closed" | "merged" | "expired";
  readonly reason: string;
}

export interface BotPrWatchRecord {
  readonly watchId: string;
  readonly botId: string;
  readonly itemId: string;
  readonly prKey: string;
  readonly headSha: string;
  readonly source: PrWatchSource;
  readonly status: PrWatchStatus;
  readonly waitId: string;
  readonly deadlineAt: string | null;
  readonly endReason: string | null;
  readonly endedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotPrWatchRegistration extends BotPrWatchRecord {
  readonly wait: BotRepository.WaitRecord;
  readonly watch: BotPrWatchRecord;
}

export interface RearmAfterFixResult extends BotPrWatchRegistration {
  readonly previousHeadSha: string;
}

export interface PrWatchFollowUpOutcome {
  readonly attempted: number;
  readonly accepted: boolean;
  readonly deduplicated: boolean;
  readonly coalesced: boolean;
  readonly woken: boolean;
  readonly runId: string | null;
  readonly automationId: string | null;
  readonly reason: string | null;
}

export const NO_PR_WATCH_FOLLOW_UP: PrWatchFollowUpOutcome = {
  attempted: 0,
  accepted: false,
  deduplicated: false,
  coalesced: false,
  woken: false,
  runId: null,
  automationId: null,
  reason: null,
};

export interface PrWatchDeliveryInput {
  readonly botId: string;
  readonly prKey: string;
  readonly headSha: string;
  readonly eventKind: PrWatchEventKind;
  readonly source: PrWatchSource;
  readonly watchId: string;
  readonly itemId: string;
  readonly detail: unknown;
}

export interface BotPrWatchBridgeOptions {
  /** Injectable delivery seam; when omitted the bridge uses the shared BotAutomationService. */
  readonly deliverEvent?:
    | ((input: PrWatchDeliveryInput) => Effect.Effect<PrWatchFollowUpOutcome, never>)
    | undefined;
}

export type PrWatchIngestRejectionReason =
  | "duplicate_delivery"
  | "stale_head_sha"
  | "no_active_watch"
  | "bot_missing"
  | "bot_paused"
  | "bot_archived"
  | "bot_not_active"
  | "coordinator_paused_switching"
  | "coordinator_recovering"
  | "coordinator_not_active";

type PrWatchEligibilityRejectionReason = Exclude<
  PrWatchIngestRejectionReason,
  "duplicate_delivery" | "stale_head_sha" | "no_active_watch"
>;

export interface IngestPrEventResult {
  readonly delivered: boolean;
  readonly duplicate: boolean;
  readonly stale: boolean;
  readonly accepted: boolean;
  readonly wakeBot: boolean;
  readonly actionable: boolean;
  readonly needsOwnerAction: boolean;
  readonly outcome: PrWatchOutcome | null;
  readonly reason: PrWatchIngestRejectionReason | null;
  readonly botId: string;
  readonly prKey: string;
  readonly headSha: string;
  readonly eventKind: PrWatchEventKind;
  readonly source: PrWatchSource;
  readonly watchId: string | null;
  readonly itemId: string | null;
  readonly waitId: string | null;
  readonly waitStatus: BotRepository.WaitStatus | null;
  readonly watchStatus: PrWatchStatus | null;
  readonly itemStatus: BotRepository.ItemStatus | null;
  readonly deliveryId: string | null;
  readonly followUp: PrWatchFollowUpOutcome;
}

type IngestPrEventBase = Omit<IngestPrEventResult, "followUp">;

export interface BotPrWatchDeliveryRecord {
  readonly deliveryId: string;
  readonly botId: string;
  readonly watchId: string;
  readonly itemId: string;
  readonly prKey: string;
  readonly headSha: string;
  readonly eventKind: PrWatchEventKind;
  readonly source: PrWatchSource;
  readonly detail: unknown;
  readonly outcome: PrWatchOutcome;
  readonly needsOwnerAction: boolean;
  readonly wakeBot: boolean;
  readonly waitId: string | null;
  readonly createdAt: string;
}

export interface ListPrWatchesFilter {
  readonly botId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly prKey?: string | undefined;
  readonly headSha?: string | undefined;
  readonly status?: PrWatchStatus | undefined;
}

export interface ListPrWatchDeliveriesFilter {
  readonly botId?: string | undefined;
  readonly prKey?: string | undefined;
  readonly headSha?: string | undefined;
  readonly eventKind?: PrWatchEventKind | undefined;
}

interface WatchRow {
  readonly watch_id: string;
  readonly bot_id: string;
  readonly item_id: string;
  readonly pr_key: string;
  readonly head_sha: string;
  readonly source: string;
  readonly status: string;
  readonly wait_id: string;
  readonly deadline_at: string | null;
  readonly end_reason: string | null;
  readonly ended_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface DeliveryRow {
  readonly delivery_id: string;
  readonly bot_id: string;
  readonly watch_id: string;
  readonly item_id: string;
  readonly pr_key: string;
  readonly head_sha: string;
  readonly event_kind: string;
  readonly source: string;
  readonly detail_json: string | null;
  readonly outcome: string;
  readonly needs_owner_action: number | boolean;
  readonly wake_bot: number | boolean;
  readonly wait_id: string | null;
  readonly created_at: string;
}

const newWatchId = (): string => `prwatch-${NodeCrypto.randomUUID()}`;
const newWaitId = (): string => `wait-${NodeCrypto.randomUUID()}`;
const newDeliveryId = (): string => `prdelivery-${NodeCrypto.randomUUID()}`;

const requireText = Effect.fnUntraced(function* (field: string, value: string | undefined) {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0) {
    return yield* new BotRepository.BotValidationError({
      field,
      reason: "must not be empty",
    });
  }
  return trimmed;
});

const normalizeIso = Effect.fnUntraced(function* (field: string, value: string) {
  const trimmed = value.trim();
  const parsed = DateTime.make(trimmed);
  if (Option.isNone(parsed)) {
    return yield* new BotRepository.BotValidationError({
      field,
      reason: "must be an ISO-8601 date-time",
    });
  }
  return DateTime.formatIso(parsed.value);
});

const InvalidDeadlineResolutionSchema = Schema.Struct({
  reason: Schema.Literal("invalid_deadline"),
  rawDueAt: Schema.NullOr(Schema.String),
});
const encodeInvalidDeadlineResolution = Schema.encodeSync(
  Schema.fromJsonString(InvalidDeadlineResolutionSchema),
);

const normalizeDeadlineAt = Effect.fnUntraced(function* (
  value: string | null | undefined,
): Effect.fn.Return<string | null, BotRepository.BotValidationError> {
  if (value === undefined || value === null) return null;
  if (value.trim().length === 0) {
    return yield* new BotRepository.BotValidationError({
      field: "deadlineAt",
      reason: "must not be empty when provided",
    });
  }
  return yield* normalizeIso("deadlineAt", value);
});

const requireSource = (field: string, value: string | undefined): PrWatchSource | null => {
  if (value === undefined) return null;
  return (PR_WATCH_SOURCES as ReadonlyArray<string>).includes(value)
    ? (value as PrWatchSource)
    : null;
};

const requireEventKind = (value: string): PrWatchEventKind | null =>
  (PR_WATCH_EVENT_KINDS as ReadonlyArray<string>).includes(value)
    ? (value as PrWatchEventKind)
    : null;

const toWatchRecord = (row: WatchRow): BotPrWatchRecord => ({
  watchId: row.watch_id,
  botId: row.bot_id,
  itemId: row.item_id,
  prKey: normalizeBotPrKey(row.pr_key),
  headSha: row.head_sha,
  source: (PR_WATCH_SOURCES as ReadonlyArray<string>).includes(row.source)
    ? (row.source as PrWatchSource)
    : "t3_watch",
  status: (PR_WATCH_STATUSES as ReadonlyArray<string>).includes(row.status)
    ? (row.status as PrWatchStatus)
    : "active",
  waitId: row.wait_id,
  deadlineAt: row.deadline_at,
  endReason: row.end_reason,
  endedAt: row.ended_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const parseDetail = (value: string | null): unknown => {
  if (value === null) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

const toDeliveryRecord = (row: DeliveryRow): BotPrWatchDeliveryRecord => ({
  deliveryId: row.delivery_id,
  botId: row.bot_id,
  watchId: row.watch_id,
  itemId: row.item_id,
  prKey: normalizeBotPrKey(row.pr_key),
  headSha: row.head_sha,
  eventKind: requireEventKind(row.event_kind) ?? "ci_pending",
  source: (PR_WATCH_SOURCES as ReadonlyArray<string>).includes(row.source)
    ? (row.source as PrWatchSource)
    : "t3_watch",
  detail: parseDetail(row.detail_json),
  outcome: row.outcome as PrWatchOutcome,
  needsOwnerAction: Number(row.needs_owner_action) === 1,
  wakeBot: Number(row.wake_bot) === 1,
  waitId: row.wait_id,
  createdAt: row.created_at,
});

const serializeDetail = (detail: unknown): string | null => {
  if (detail === undefined) return null;
  try {
    return JSON.stringify(detail) ?? null;
  } catch {
    return JSON.stringify(String(detail));
  }
};

const resolveBotWatchEligibility = Effect.fn("BotPrWatchBridge.resolveBotWatchEligibility")(
  function* (
    sql: SqlClient.SqlClient,
    botId: string,
  ): Effect.fn.Return<PrWatchEligibilityRejectionReason | null, SqlError.SqlError> {
    const botRows = yield* sql<{ readonly status?: string | null }>`
    SELECT * FROM bots WHERE bot_id = ${botId} LIMIT 1
  `;
    const botRow = botRows[0];
    if (botRow === undefined) return "bot_missing" as const;
    const status =
      typeof botRow.status === "string" && botRow.status.length > 0 ? botRow.status : "active";
    if (status !== "active") {
      return status === "paused"
        ? ("bot_paused" as const)
        : status === "archived"
          ? ("bot_archived" as const)
          : ("bot_not_active" as const);
    }
    const coordinatorTable = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema
    WHERE type = 'table' AND name = 'bot_coordinator_state'
    LIMIT 1
  `;
    if (coordinatorTable.length > 0) {
      const coordinatorRows = yield* sql<{ readonly status: string }>`
      SELECT status FROM bot_coordinator_state WHERE bot_id = ${botId} LIMIT 1
    `;
      const coordinator = coordinatorRows[0];
      if (coordinator !== undefined && coordinator.status !== "active") {
        return coordinator.status === "paused_switching"
          ? ("coordinator_paused_switching" as const)
          : coordinator.status === "recovering"
            ? ("coordinator_recovering" as const)
            : ("coordinator_not_active" as const);
      }
    }
    return null;
  },
);

const waitPassiveMetadata = (input: {
  readonly watchId: string;
  readonly prKey: string;
  readonly headSha: string;
  readonly source: PrWatchSource;
  readonly eventKind?: PrWatchEventKind | undefined;
  readonly outcome?: PrWatchOutcome | undefined;
  readonly needsOwnerAction?: boolean | undefined;
}): Readonly<Record<string, unknown>> => ({
  watchId: input.watchId,
  prKey: input.prKey,
  headSha: input.headSha,
  source: input.source,
  passive: true,
  needsOwnerAction: input.needsOwnerAction ?? false,
  ...(input.eventKind === undefined ? {} : { eventKind: input.eventKind }),
  ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
});

const make = Effect.fn("BotPrWatchBridge.make")(function* (options: BotPrWatchBridgeOptions = {}) {
  const repository = yield* BotRepository.BotRepository;
  const database = yield* BotPersistence.BotDatabase;

  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    database.transaction(effect);

  yield* withSql(Effect.flatMap(SqlClient.SqlClient, (sql) => initBotPrWatchSchema(sql))).pipe(
    Effect.orDie,
  );

  // Delivers a waking event to the bot's event automations without double-waking on a commit.
  // The shared BotAutomationService is the production seam; tests may inject the same contract.
  const deliverFollowUp = Effect.fnUntraced(function* (input: PrWatchDeliveryInput) {
    if (options.deliverEvent !== undefined) {
      return yield* options.deliverEvent(input);
    }
    const automation = yield* Effect.serviceOption(BotAutomationService.BotAutomationService);
    if (Option.isNone(automation)) {
      return {
        ...NO_PR_WATCH_FOLLOW_UP,
        reason: "no_delivery_target",
      };
    }
    const attempt = yield* Effect.exit(
      automation.value.deliverPrWatchEvent({
        botId: input.botId,
        prKey: input.prKey,
        headSha: input.headSha,
        eventKind: input.eventKind,
        watchSource: input.source,
        watchId: input.watchId,
        itemId: input.itemId,
        payload: {
          ...(typeof input.detail === "object" &&
          input.detail !== null &&
          !Array.isArray(input.detail)
            ? (input.detail as Readonly<Record<string, unknown>>)
            : {}),
          detail: input.detail,
          watchId: input.watchId,
        },
      }),
    );
    if (Exit.isSuccess(attempt)) {
      const outcome = attempt.value;
      return {
        attempted: outcome.attempted,
        accepted: outcome.accepted,
        deduplicated: outcome.deduplicated,
        coalesced: outcome.coalesced,
        woken: outcome.woken,
        runId: outcome.runId,
        automationId: outcome.automationId,
        reason: outcome.reason,
      } satisfies PrWatchFollowUpOutcome;
    }
    if (Cause.hasInterruptsOnly(attempt.cause)) {
      return yield* Effect.interrupt;
    }
    yield* Effect.logWarning("PR watch follow-up delivery failed", {
      botId: input.botId,
      prKey: input.prKey,
      headSha: input.headSha,
      eventKind: input.eventKind,
      cause: attempt.cause,
    });
    return {
      ...NO_PR_WATCH_FOLLOW_UP,
      attempted: 1,
      reason: "delivery_error",
    } satisfies PrWatchFollowUpOutcome;
  });

  const getWatchRow = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, watchId: string) {
    const rows = yield* sql<WatchRow>`
      SELECT * FROM bot_pr_watches WHERE watch_id = ${watchId} LIMIT 1
    `;
    return rows[0];
  });

  const requireWatchRow = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, watchId: string) {
    const row = yield* getWatchRow(sql, watchId);
    if (row === undefined) return yield* new BotPrWatchNotFoundError({ watchId });
    return row;
  });

  const setItemStatus = Effect.fnUntraced(function* (
    repositoryService: BotRepository.BotRepository["Service"],
    itemId: string,
    status: "waiting" | "needs_you",
  ) {
    const item = yield* repositoryService.getItem(itemId);
    if (item.status === "done" || item.status === "canceled" || item.status === status) return item;
    return yield* repositoryService.updateItem({ itemId, status });
  });

  const setItemWaitingUnlessNeedsYou = Effect.fnUntraced(function* (
    repositoryService: BotRepository.BotRepository["Service"],
    itemId: string,
  ) {
    const item = yield* repositoryService.getItem(itemId);
    if (item.status === "needs_you") return item;
    return yield* setItemStatus(repositoryService, itemId, "waiting");
  });

  const addSystemComment = Effect.fnUntraced(function* (
    repositoryService: BotRepository.BotRepository["Service"],
    itemId: string,
    body: string,
  ) {
    yield* repositoryService.addItemComment({ itemId, authorKind: "system", body }).pipe(
      Effect.catchTags({
        BotNotFoundError: () => Effect.void,
        BotValidationError: () => Effect.void,
      }),
    );
  });

  const registerPrWatchInternal = Effect.fnUntraced(function* (
    input: RegisterPrWatchInput,
    options: { readonly preserveNeedsYou?: boolean } = {},
  ) {
    const markItemWaiting = (itemId: string) =>
      options.preserveNeedsYou === true
        ? setItemWaitingUnlessNeedsYou(repository, itemId)
        : setItemStatus(repository, itemId, "waiting");
    const botId = yield* requireText("botId", input.botId);
    const itemId = yield* requireText("itemId", input.itemId);
    const rawPrKey = yield* requireText("prKey", input.prKey);
    const { canonical: prKey, lower: prKeyLower, legacy: prKeyLegacy } = prKeyMatch(rawPrKey);
    const headSha = yield* requireText("headSha", input.headSha);
    const source = input.source ?? "t3_watch";
    if (requireSource("source", source) === null) {
      return yield* new BotRepository.BotValidationError({
        field: "source",
        reason: "must be t3_watch, webhook, or poll",
      });
    }
    const deadlineAt = yield* normalizeDeadlineAt(input.deadlineAt);

    return yield* withSql(
      Effect.gen(function* () {
        const bot = yield* repository.getBot(botId);
        const item = yield* repository.getItem(itemId);
        if (item.botId !== bot.botId) {
          return yield* new BotRepository.BotValidationError({
            field: "itemId",
            reason: "item belongs to another bot",
          });
        }
        const sql = yield* SqlClient.SqlClient;

        const existingRows = yield* sql<WatchRow>`
          SELECT * FROM bot_pr_watches
          WHERE bot_id = ${botId}
            AND item_id = ${itemId}
            AND lower(pr_key) IN (${prKeyLower}, ${prKeyLegacy})
            AND head_sha = ${headSha}
            AND status = 'active'
          ORDER BY created_at ASC, watch_id ASC
          LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined) {
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const wait = yield* repository.upsertWait({
            waitId: existing.wait_id,
            botId,
            itemId,
            kind: EXTERNAL_CI_WAIT_KIND,
            reason: `Watching pull request ${prKey} at ${headSha.slice(0, 12)}`,
            status: "active",
            dueAt: deadlineAt ?? existing.deadline_at,
            metadata: waitPassiveMetadata({
              watchId: existing.watch_id,
              prKey,
              headSha,
              source: existing.source as PrWatchSource,
              eventKind: "ci_pending",
              outcome: "passive_wait",
              needsOwnerAction: false,
            }),
          });
          yield* sql`
            UPDATE bot_pr_watches
            SET
              pr_key = ${prKey},
              deadline_at = ${deadlineAt ?? existing.deadline_at},
              source = ${existing.source},
              updated_at = ${nowIso}
            WHERE watch_id = ${existing.watch_id}
          `;
          const watch = toWatchRecord(yield* requireWatchRow(sql, existing.watch_id));
          yield* repository.linkItemResource({
            itemId,
            kind: "pr",
            ref: prKey,
            label: headSha,
          });
          yield* markItemWaiting(itemId);
          return { ...watch, wait, watch } satisfies BotPrWatchRegistration;
        }

        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const watchId = input.watchId?.trim() ? input.watchId.trim() : newWatchId();
        const waitId = input.waitId?.trim() ? input.waitId.trim() : newWaitId();
        const wait = yield* repository.upsertWait({
          waitId,
          botId,
          itemId,
          kind: EXTERNAL_CI_WAIT_KIND,
          reason: `Watching pull request ${prKey} at ${headSha.slice(0, 12)}`,
          status: "active",
          dueAt: deadlineAt,
          metadata: waitPassiveMetadata({
            watchId,
            prKey,
            headSha,
            source,
            eventKind: "ci_pending",
            outcome: "passive_wait",
            needsOwnerAction: false,
          }),
        });
        yield* sql`
          INSERT INTO bot_pr_watches (
            watch_id,
            bot_id,
            item_id,
            pr_key,
            head_sha,
            source,
            status,
            wait_id,
            deadline_at,
            end_reason,
            ended_at,
            created_at,
            updated_at
          ) VALUES (
            ${watchId},
            ${botId},
            ${itemId},
            ${prKey},
            ${headSha},
            ${source},
            'active',
            ${waitId},
            ${deadlineAt},
            NULL,
            NULL,
            ${nowIso},
            ${nowIso}
          )
        `;
        yield* repository.linkItemResource({
          itemId,
          kind: "pr",
          ref: prKey,
          label: headSha,
        });
        yield* markItemWaiting(itemId);
        const watch = toWatchRecord(yield* requireWatchRow(sql, watchId));
        return { ...watch, wait, watch } satisfies BotPrWatchRegistration;
      }),
    );
  });

  const registerPrWatch: BotPrWatchBridge["Service"]["registerPrWatch"] = Effect.fn(
    "BotPrWatchBridge.registerPrWatch",
  )(function* (input) {
    return yield* registerPrWatchInternal(input);
  });

  const ingestPrEvent: BotPrWatchBridge["Service"]["ingestPrEvent"] = Effect.fn(
    "BotPrWatchBridge.ingestPrEvent",
  )(function* (input) {
    const botId = yield* requireText("botId", input.botId);
    const rawPrKey = yield* requireText("prKey", input.prKey);
    const { canonical: prKey, lower: prKeyLower, legacy: prKeyLegacy } = prKeyMatch(rawPrKey);
    const headSha = yield* requireText("headSha", input.headSha);
    const eventKind = requireEventKind(input.eventKind);
    if (eventKind === null) {
      return yield* new BotRepository.BotValidationError({
        field: "eventKind",
        reason: "is not a pull request watch event kind",
      });
    }
    const source = input.source ?? "t3_watch";
    if (requireSource("source", source) === null) {
      return yield* new BotRepository.BotValidationError({
        field: "source",
        reason: "must be t3_watch, webhook, or poll",
      });
    }
    const classification = classifyPrWatchEvent(eventKind);

    const base: IngestPrEventBase = yield* withSql(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const detailJson = serializeDetail(input.detail);

        const duplicateRows = yield* sql<DeliveryRow>`
          SELECT * FROM bot_pr_watch_deliveries
          WHERE bot_id = ${botId}
            AND lower(pr_key) IN (${prKeyLower}, ${prKeyLegacy})
            AND head_sha = ${headSha}
            AND event_kind = ${eventKind}
          LIMIT 1
        `;
        const existingDelivery = duplicateRows[0];
        if (existingDelivery !== undefined) {
          return {
            delivered: false,
            duplicate: true,
            stale: false,
            accepted: false,
            wakeBot: false,
            actionable: false,
            needsOwnerAction: false,
            outcome: null,
            reason: "duplicate_delivery",
            botId,
            prKey,
            headSha,
            eventKind,
            source,
            watchId: existingDelivery.watch_id,
            itemId: existingDelivery.item_id,
            waitId: existingDelivery.wait_id,
            waitStatus: null,
            watchStatus: null,
            itemStatus: null,
            deliveryId: existingDelivery.delivery_id,
          } satisfies IngestPrEventBase;
        }

        const eligibilityReason = yield* resolveBotWatchEligibility(sql, botId);
        if (eligibilityReason !== null) {
          return {
            delivered: false,
            duplicate: false,
            stale: false,
            accepted: false,
            wakeBot: false,
            actionable: false,
            needsOwnerAction: false,
            outcome: null,
            reason: eligibilityReason,
            botId,
            prKey,
            headSha,
            eventKind,
            source,
            watchId: null,
            itemId: null,
            waitId: null,
            waitStatus: null,
            watchStatus: null,
            itemStatus: null,
            deliveryId: null,
          } satisfies IngestPrEventBase;
        }

        const activeRows = yield* sql<WatchRow>`
          SELECT * FROM bot_pr_watches
          WHERE bot_id = ${botId}
            AND lower(pr_key) IN (${prKeyLower}, ${prKeyLegacy})
            AND status = 'active'
          ORDER BY created_at ASC, watch_id ASC
        `;
        const matchingActive = activeRows.find((row) => row.head_sha === headSha);
        if (matchingActive === undefined) {
          const stale = activeRows.length > 0;
          return {
            delivered: false,
            duplicate: false,
            stale,
            accepted: false,
            wakeBot: false,
            actionable: false,
            needsOwnerAction: false,
            outcome: null,
            reason: stale ? "stale_head_sha" : "no_active_watch",
            botId,
            prKey,
            headSha,
            eventKind,
            source,
            watchId: null,
            itemId: null,
            waitId: null,
            waitStatus: null,
            watchStatus: null,
            itemStatus: null,
            deliveryId: null,
          } satisfies IngestPrEventBase;
        }

        const watch = toWatchRecord(matchingActive);
        const deliveryId = newDeliveryId();
        const inserted = yield* sql<{ readonly delivery_id: string }>`
          INSERT INTO bot_pr_watch_deliveries (
            delivery_id,
            bot_id,
            watch_id,
            item_id,
            pr_key,
            head_sha,
            event_kind,
            source,
            detail_json,
            outcome,
            needs_owner_action,
            wake_bot,
            wait_id,
            created_at
          ) VALUES (
            ${deliveryId},
            ${botId},
            ${watch.watchId},
            ${watch.itemId},
            ${prKey},
            ${headSha},
            ${eventKind},
            ${source},
            ${detailJson},
            ${classification.outcome},
            ${classification.needsOwnerAction ? 1 : 0},
            ${classification.wakesBot ? 1 : 0},
            ${watch.waitId},
            ${nowIso}
          )
          ON CONFLICT(bot_id, pr_key, head_sha, event_kind) DO NOTHING
          RETURNING delivery_id
        `;
        if (inserted.length === 0) {
          return {
            delivered: false,
            duplicate: true,
            stale: false,
            accepted: false,
            wakeBot: false,
            actionable: false,
            needsOwnerAction: false,
            outcome: null,
            reason: "duplicate_delivery",
            botId,
            prKey,
            headSha,
            eventKind,
            source,
            watchId: watch.watchId,
            itemId: watch.itemId,
            waitId: watch.waitId,
            waitStatus: null,
            watchStatus: null,
            itemStatus: null,
            deliveryId: null,
          } satisfies IngestPrEventBase;
        }

        const terminal = eventKind === "merged" || eventKind === "closed" ? eventKind : null;
        let wait: BotRepository.WaitRecord | null = null;
        if (terminal !== null) {
          const endReason = terminal === "merged" ? PR_WATCH_MERGED_REASON : PR_WATCH_CLOSED_REASON;
          const nextStatus = terminal === "merged" ? "merged" : "closed";
          yield* sql`
            UPDATE bot_pr_watches
            SET
              status = ${nextStatus},
              end_reason = ${endReason},
              ended_at = ${nowIso},
              updated_at = ${nowIso}
            WHERE watch_id = ${watch.watchId}
          `;
          wait = yield* repository.resolveWait({
            waitId: watch.waitId,
            status: "resolved",
            resolution: endReason,
          });
          yield* addSystemComment(
            repository,
            watch.itemId,
            `Pull request ${prKey} ${eventKind}: watch ended (${endReason}).`,
          );
        } else {
          wait = yield* repository.upsertWait({
            waitId: watch.waitId,
            botId,
            itemId: watch.itemId,
            kind: EXTERNAL_CI_WAIT_KIND,
            reason: `Watching pull request ${prKey} at ${headSha.slice(0, 12)}`,
            status: "active",
            dueAt: watch.deadlineAt,
            metadata: waitPassiveMetadata({
              watchId: watch.watchId,
              prKey,
              headSha,
              source,
              eventKind,
              outcome: classification.outcome,
              needsOwnerAction: classification.needsOwnerAction,
            }),
          });
          yield* sql`
            UPDATE bot_pr_watches
            SET updated_at = ${nowIso}
            WHERE watch_id = ${watch.watchId}
          `;
          if (classification.needsOwnerAction) {
            yield* setItemStatus(repository, watch.itemId, "needs_you");
          } else {
            yield* setItemStatus(repository, watch.itemId, "waiting");
          }
        }

        const updatedWatch = toWatchRecord(yield* requireWatchRow(sql, watch.watchId));
        const item = yield* repository.getItem(watch.itemId);
        return {
          delivered: true,
          duplicate: false,
          stale: false,
          accepted: true,
          wakeBot: classification.wakesBot,
          actionable: classification.actionable,
          needsOwnerAction: classification.needsOwnerAction,
          outcome: classification.outcome,
          reason: null,
          botId,
          prKey,
          headSha,
          eventKind,
          source,
          watchId: updatedWatch.watchId,
          itemId: updatedWatch.itemId,
          waitId: updatedWatch.waitId,
          waitStatus: wait.status,
          watchStatus: updatedWatch.status,
          itemStatus: item.status,
          deliveryId,
        } satisfies IngestPrEventBase;
      }),
    );
    const followUp =
      base.delivered && base.wakeBot && base.watchId !== null && base.itemId !== null
        ? yield* deliverFollowUp({
            botId: base.botId,
            prKey: base.prKey,
            headSha: base.headSha,
            eventKind: base.eventKind,
            source: base.source,
            watchId: base.watchId,
            itemId: base.itemId,
            detail: input.detail,
          })
        : NO_PR_WATCH_FOLLOW_UP;
    return { ...base, followUp };
  });

  const rearmAfterFix: BotPrWatchBridge["Service"]["rearmAfterFix"] = Effect.fn(
    "BotPrWatchBridge.rearmAfterFix",
  )(function* (input) {
    const watchId = yield* requireText("watchId", input.watchId);
    const newHeadSha = yield* requireText("newHeadSha", input.newHeadSha);
    const requestedDeadlineAt = yield* normalizeDeadlineAt(input.deadlineAt);

    return yield* withSql(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const existing = yield* requireWatchRow(sql, watchId);
        if (existing.status === "merged" || existing.status === "closed") {
          return yield* new BotRepository.BotValidationError({
            field: "watchId",
            reason: "cannot re-arm a watch whose pull request already ended",
          });
        }
        const previousHeadSha = existing.head_sha;
        const deadlineAt = requestedDeadlineAt ?? existing.deadline_at;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const watch = toWatchRecord(existing);
        const wait = yield* repository.upsertWait({
          waitId: watch.waitId,
          botId: watch.botId,
          itemId: watch.itemId,
          kind: EXTERNAL_CI_WAIT_KIND,
          reason: `Watching pull request ${watch.prKey} at ${newHeadSha.slice(0, 12)}`,
          status: "active",
          dueAt: deadlineAt,
          metadata: waitPassiveMetadata({
            watchId: watch.watchId,
            prKey: watch.prKey,
            headSha: newHeadSha,
            source: watch.source,
            eventKind: "ci_pending",
            outcome: "passive_wait",
            needsOwnerAction: false,
          }),
        });
        yield* sql`
          UPDATE bot_pr_watches
          SET
            pr_key = ${watch.prKey},
            head_sha = ${newHeadSha},
            status = 'active',
            deadline_at = ${deadlineAt},
            end_reason = NULL,
            ended_at = NULL,
            updated_at = ${nowIso}
          WHERE watch_id = ${watchId}
        `;
        yield* setItemStatus(repository, watch.itemId, "waiting");
        const updated = toWatchRecord(yield* requireWatchRow(sql, watchId));
        return {
          ...updated,
          wait,
          watch: updated,
          previousHeadSha,
        } satisfies RearmAfterFixResult;
      }),
    );
  });

  const expireDueWatches: BotPrWatchBridge["Service"]["expireDueWatches"] = Effect.fn(
    "BotPrWatchBridge.expireDueWatches",
  )(function* (nowIsoInput) {
    const nowIso = yield* normalizeIso("nowIso", nowIsoInput);
    return yield* withSql(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const dueRows = yield* sql<WatchRow>`
          SELECT * FROM bot_pr_watches
          WHERE status = 'active'
            AND deadline_at IS NOT NULL
            AND deadline_at <= ${nowIso}
          ORDER BY deadline_at ASC, created_at ASC, watch_id ASC
        `;
        const expired: Array<BotPrWatchRegistration> = [];
        for (const row of dueRows) {
          const watch = toWatchRecord(row);
          yield* sql`
            UPDATE bot_pr_watches
            SET
              status = 'expired',
              end_reason = ${PR_WATCH_DEADLINE_EXPIRED_REASON},
              ended_at = ${nowIso},
              updated_at = ${nowIso}
            WHERE watch_id = ${watch.watchId} AND status = 'active'
          `;
          const wait = yield* repository.resolveWait({
            waitId: watch.waitId,
            status: "expired",
            resolution: PR_WATCH_DEADLINE_EXPIRED_REASON,
          });
          yield* addSystemComment(
            repository,
            watch.itemId,
            `Pull request ${watch.prKey} watch deadline expired at ${watch.deadlineAt ?? "its deadline"}; read the pull request fresh before acting.`,
          );
          const updated = toWatchRecord(yield* requireWatchRow(sql, watch.watchId));
          expired.push({ ...updated, wait, watch: updated });
        }
        return expired;
      }),
    );
  });

  /**
   * Ends an active watch early: the bot's owner cancelled the watch, or the pull request closed or
   * merged without a hook. The wait resolves with the same reason so no passive wait dangles.
   */
  const endWatch: BotPrWatchBridge["Service"]["endWatch"] = Effect.fn("BotPrWatchBridge.endWatch")(
    function* (input) {
      const watchId = yield* requireText("watchId", input.watchId);
      const reason = yield* requireText("reason", input.reason);
      return yield* withSql(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const existing = yield* requireWatchRow(sql, watchId);
          if (existing.status !== "active") {
            // Ending an ended watch is a no-op replay, not an error: two machines may both report.
            return toWatchRecord(existing);
          }
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
          UPDATE bot_pr_watches
          SET
            status = ${input.status},
            end_reason = ${reason},
            ended_at = ${nowIso},
            updated_at = ${nowIso}
          WHERE watch_id = ${watchId} AND status = 'active'
        `;
          yield* repository.resolveWait({
            waitId: existing.wait_id,
            status: input.status === "expired" ? "expired" : "resolved",
            resolution: reason,
          });
          yield* addSystemComment(
            repository,
            existing.item_id,
            `Pull request ${existing.pr_key} watch ended (${reason}).`,
          );
          return toWatchRecord(yield* requireWatchRow(sql, watchId));
        }),
      );
    },
  );

  /**
   * Rebuilds a watch that survived a machine switch as a wait but not as a watch row. A switch
   * carries open waits; the watch table itself is machine-local additive schema. An active
   * external-CI wait whose metadata names its pull request is enough to restore the watch, so a
   * moved bot keeps being woken instead of silently forgetting what it was watching.
   */
  const supersedeExtraWatches = Effect.fnUntraced(function* (
    sql: SqlClient.SqlClient,
    extras: ReadonlyArray<{ readonly watch_id: string; readonly wait_id: string }>,
    keepWaitId: string,
  ) {
    if (extras.length === 0) return;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    for (const extra of extras) {
      yield* sql`
        UPDATE bot_pr_watches
        SET
          status = 'cancelled',
          end_reason = ${SUPERSEDED_BY_RECOVERED_WAIT_REASON},
          ended_at = ${nowIso},
          updated_at = ${nowIso}
        WHERE watch_id = ${extra.watch_id} AND status = 'active'
      `;
      if (extra.wait_id !== keepWaitId) {
        yield* repository.resolveWait({
          waitId: extra.wait_id,
          status: "resolved",
          resolution: SUPERSEDED_BY_RECOVERED_WAIT_REASON,
        });
      }
    }
  });

  const recoverWatchesFromWaits: BotPrWatchBridge["Service"]["recoverWatchesFromWaits"] = Effect.fn(
    "BotPrWatchBridge.recoverWatchesFromWaits",
  )(function* (botIdInput) {
    const botId = yield* requireText("botId", botIdInput);
    return yield* withSql(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const waitRows = yield* sql<{
          readonly wait_id: string;
          readonly item_id: string | null;
          readonly metadata_json: string;
          readonly due_at: string | null;
        }>`
          SELECT wait_id, item_id, metadata_json, due_at
          FROM waits
          WHERE bot_id = ${botId} AND status = 'active' AND kind = ${EXTERNAL_CI_WAIT_KIND}
          ORDER BY created_at DESC, rowid DESC
        `;
        const recovered: Array<BotPrWatchRegistration> = [];
        const claimedWaitKeys = new Set<string>();
        for (const row of waitRows) {
          if (row.item_id === null) continue;
          const metadata = parseDetail(row.metadata_json);
          if (typeof metadata !== "object" || metadata === null) continue;
          const record = metadata as Readonly<Record<string, unknown>>;
          const rawPrKey = typeof record["prKey"] === "string" ? record["prKey"].trim() : "";
          const prKeyMatchValue = rawPrKey.length === 0 ? null : prKeyMatch(rawPrKey);
          const prKey = prKeyMatchValue?.canonical ?? "";
          const headSha = typeof record["headSha"] === "string" ? record["headSha"].trim() : "";
          if (prKeyMatchValue === null || headSha.length === 0) continue;
          const { lower: prKeyLower, legacy: prKeyLegacy } = prKeyMatchValue;
          const dueAtExit = yield* Effect.exit(normalizeDeadlineAt(row.due_at));
          if (Exit.isFailure(dueAtExit)) {
            yield* Effect.logWarning(
              "Cancelling PR watch recovery for a wait with an invalid deadline",
              {
                botId,
                waitId: row.wait_id,
                reason: Cause.pretty(dueAtExit.cause),
              },
            );
            const cancelled = yield* Effect.exit(
              repository.resolveWait({
                waitId: row.wait_id,
                status: "cancelled",
                resolution: encodeInvalidDeadlineResolution({
                  reason: "invalid_deadline",
                  rawDueAt: row.due_at,
                }),
              }),
            );
            if (Exit.isFailure(cancelled)) {
              yield* Effect.logWarning("Failed to cancel PR watch wait with an invalid deadline", {
                botId,
                waitId: row.wait_id,
                status: "cancel_failed",
                rawDueAt: row.due_at,
                reason: Cause.pretty(cancelled.cause),
              });
            }
            continue;
          }
          const dueAt = dueAtExit.value;
          const sourceInput = record["source"];
          const source =
            typeof sourceInput === "string"
              ? (requireSource("source", sourceInput) ?? "t3_watch")
              : "t3_watch";
          const watchId = typeof record["watchId"] === "string" ? record["watchId"].trim() : "";
          const waitKey = `${row.item_id}\u0000${prKey}`;
          if (claimedWaitKeys.has(waitKey)) {
            yield* repository.resolveWait({
              waitId: row.wait_id,
              status: "resolved",
              resolution: SUPERSEDED_BY_RECOVERED_WAIT_REASON,
            });
            continue;
          }
          claimedWaitKeys.add(waitKey);
          const activeRows = yield* sql<{
            readonly watch_id: string;
            readonly head_sha: string;
            readonly wait_id: string;
            readonly source: string;
            readonly deadline_at: string | null;
          }>`
            SELECT watch_id, head_sha, wait_id, source, deadline_at FROM bot_pr_watches
            WHERE bot_id = ${botId}
              AND item_id = ${row.item_id}
              AND lower(pr_key) IN (${prKeyLower}, ${prKeyLegacy})
              AND status = 'active'
            ORDER BY created_at ASC, watch_id ASC
          `;
          const sameWait = activeRows.find((active) => active.wait_id === row.wait_id);
          if (sameWait !== undefined) {
            const extras = activeRows.filter((active) => active.watch_id !== sameWait.watch_id);
            const headChanged = sameWait.head_sha !== headSha;
            const changed =
              headChanged || sameWait.deadline_at !== dueAt || sameWait.source !== source;
            if (changed) {
              const nowIso = DateTime.formatIso(yield* DateTime.now);
              yield* sql`
                UPDATE bot_pr_watches
                SET
                  pr_key = ${prKey},
                  head_sha = ${headSha},
                  source = ${source},
                  deadline_at = ${dueAt},
                  updated_at = ${nowIso}
                WHERE watch_id = ${sameWait.watch_id}
              `;
              if (headChanged) {
                yield* repository.linkItemResource({
                  itemId: row.item_id,
                  kind: "pr",
                  ref: prKey,
                  label: headSha,
                });
                yield* setItemWaitingUnlessNeedsYou(repository, row.item_id);
              }
            }
            yield* supersedeExtraWatches(sql, extras, row.wait_id);
            if (changed || extras.length > 0) {
              const updated = toWatchRecord(yield* requireWatchRow(sql, sameWait.watch_id));
              const wait = yield* repository.getWait(row.wait_id);
              recovered.push({ ...updated, wait, watch: updated });
            }
            continue;
          }
          const existing = activeRows[0];
          if (existing !== undefined) {
            const headChanged = existing.head_sha !== headSha;
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              UPDATE bot_pr_watches
              SET
                pr_key = ${prKey},
                head_sha = ${headSha},
                source = ${source},
                wait_id = ${row.wait_id},
                deadline_at = ${dueAt},
                status = 'active',
                end_reason = NULL,
                ended_at = NULL,
                updated_at = ${nowIso}
              WHERE watch_id = ${existing.watch_id}
            `;
            yield* supersedeExtraWatches(sql, activeRows.slice(1), row.wait_id);
            if (headChanged) {
              yield* repository.linkItemResource({
                itemId: row.item_id,
                kind: "pr",
                ref: prKey,
                label: headSha,
              });
              yield* setItemWaitingUnlessNeedsYou(repository, row.item_id);
            }
            const updated = toWatchRecord(yield* requireWatchRow(sql, existing.watch_id));
            const wait = yield* repository.getWait(row.wait_id);
            recovered.push({ ...updated, wait, watch: updated });
            continue;
          }
          const registration = yield* registerPrWatchInternal(
            {
              botId,
              itemId: row.item_id,
              prKey,
              headSha,
              deadlineAt: dueAt,
              source,
              waitId: row.wait_id,
              ...(watchId.length === 0 ? {} : { watchId }),
            },
            { preserveNeedsYou: true },
          );
          recovered.push(registration);
        }
        return recovered;
      }),
    );
  });

  const getWatch: BotPrWatchBridge["Service"]["getWatch"] = Effect.fn("BotPrWatchBridge.getWatch")(
    function* (watchId) {
      const row = yield* withSql(
        Effect.flatMap(SqlClient.SqlClient, (sql) => getWatchRow(sql, watchId)),
      );
      return row === undefined ? null : toWatchRecord(row);
    },
  );

  const listWatches: BotPrWatchBridge["Service"]["listWatches"] = Effect.fn(
    "BotPrWatchBridge.listWatches",
  )(function* (filter) {
    return yield* withSql(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const botId = filter?.botId ?? null;
        const itemId = filter?.itemId ?? null;
        const prKeyMatchValue = filter?.prKey === undefined ? null : prKeyMatch(filter.prKey);
        const prKeyLower = prKeyMatchValue?.lower ?? null;
        const prKeyLegacy = prKeyMatchValue?.legacy ?? null;
        const headSha = filter?.headSha ?? null;
        const status = filter?.status ?? null;
        const rows = yield* sql<WatchRow>`
          SELECT * FROM bot_pr_watches
          WHERE (${botId} IS NULL OR bot_id = ${botId})
            AND (${itemId} IS NULL OR item_id = ${itemId})
            AND (
              ${prKeyLower} IS NULL
              OR lower(pr_key) IN (${prKeyLower}, ${prKeyLegacy})
            )
            AND (${headSha} IS NULL OR head_sha = ${headSha})
            AND (${status} IS NULL OR status = ${status})
          ORDER BY created_at ASC, watch_id ASC
        `;
        return rows.map(toWatchRecord);
      }),
    );
  });

  const listDeliveries: BotPrWatchBridge["Service"]["listDeliveries"] = Effect.fn(
    "BotPrWatchBridge.listDeliveries",
  )(function* (filter) {
    return yield* withSql(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const botId = filter?.botId ?? null;
        const prKeyMatchValue = filter?.prKey === undefined ? null : prKeyMatch(filter.prKey);
        const prKeyLower = prKeyMatchValue?.lower ?? null;
        const prKeyLegacy = prKeyMatchValue?.legacy ?? null;
        const headSha = filter?.headSha ?? null;
        const eventKind = filter?.eventKind ?? null;
        const rows = yield* sql<DeliveryRow>`
          SELECT * FROM bot_pr_watch_deliveries
          WHERE (${botId} IS NULL OR bot_id = ${botId})
            AND (
              ${prKeyLower} IS NULL
              OR lower(pr_key) IN (${prKeyLower}, ${prKeyLegacy})
            )
            AND (${headSha} IS NULL OR head_sha = ${headSha})
            AND (${eventKind} IS NULL OR event_kind = ${eventKind})
          ORDER BY created_at ASC, delivery_id ASC
        `;
        return rows.map(toDeliveryRecord);
      }),
    );
  });

  return BotPrWatchBridge.of({
    registerPrWatch,
    ingestPrEvent,
    rearmAfterFix,
    endWatch,
    recoverWatchesFromWaits,
    expireDueWatches,
    getWatch,
    listWatches,
    listDeliveries,
  });
});

export class BotPrWatchBridge extends Context.Service<
  BotPrWatchBridge,
  {
    readonly registerPrWatch: (
      input: RegisterPrWatchInput,
    ) => Effect.Effect<BotPrWatchRegistration, BotPrWatchBridgeError>;
    readonly ingestPrEvent: (
      input: IngestPrEventInput,
    ) => Effect.Effect<IngestPrEventResult, BotPrWatchBridgeError>;
    readonly rearmAfterFix: (
      input: RearmAfterFixInput,
    ) => Effect.Effect<RearmAfterFixResult, BotPrWatchBridgeError>;
    readonly endWatch: (
      input: EndPrWatchInput,
    ) => Effect.Effect<BotPrWatchRecord, BotPrWatchBridgeError>;
    readonly recoverWatchesFromWaits: (
      botId: string,
    ) => Effect.Effect<ReadonlyArray<BotPrWatchRegistration>, BotPrWatchBridgeError>;
    readonly expireDueWatches: (
      nowIso: string,
    ) => Effect.Effect<ReadonlyArray<BotPrWatchRegistration>, BotPrWatchBridgeError>;
    readonly getWatch: (
      watchId: string,
    ) => Effect.Effect<BotPrWatchRecord | null, BotPrWatchBridgeError>;
    readonly listWatches: (
      filter?: ListPrWatchesFilter,
    ) => Effect.Effect<ReadonlyArray<BotPrWatchRecord>, BotPrWatchBridgeError>;
    readonly listDeliveries: (
      filter?: ListPrWatchDeliveriesFilter,
    ) => Effect.Effect<ReadonlyArray<BotPrWatchDeliveryRecord>, BotPrWatchBridgeError>;
  }
>()("t3/bots/github/BotPrWatchBridge") {}

export const layerWithOptions = (
  options: BotPrWatchBridgeOptions = {},
): Layer.Layer<BotPrWatchBridge, never, BotRepository.BotRepository | BotPersistence.BotDatabase> =>
  Layer.effect(BotPrWatchBridge, make(options));

export const layer = layerWithOptions();
