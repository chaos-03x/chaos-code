// oxlint-disable effecttsgo/node-builtin-import -- reassignment allocates local ids, digests a stable outbox payload and resolves relative source paths.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import type {
  BotItemAssignmentEvent,
  BotItemAssigneeKind,
  BotItemHandoffStatus,
  BotItemLegacyAlias,
  BotItemReassignTarget,
} from "@t3tools/contracts/bots";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

export const BOT_ITEM_REASSIGN_NOTIFY_COMMAND_TYPE = "item.reassign.notify" as const;
export const BOT_ITEM_REASSIGN_OPERATION = "item.reassign" as const;

export const itemReassignActionKey = (itemId: string, assignmentVersion: number): string =>
  `item.reassign:${itemId}:${assignmentVersion}`;

export const itemReassignActionId = (itemId: string, assignmentVersion: number): string =>
  `item-reassign:${itemId}:${assignmentVersion}`;

// Domain errors shared with BotRepository. Keeping them here lets the shared
// transactional helpers fail with the repository's typed errors without a cycle.

export class BotNotFoundError extends Schema.TaggedError<BotNotFoundError>()("BotNotFoundError", {
  entity: Schema.Literals([
    "bot",
    "chat",
    "item",
    "wait",
    "revision",
    "template",
    "automation",
    "intent",
  ]),
  id: Schema.String,
}) {
  override get message(): string {
    return `Bot repository ${this.entity} ${this.id} was not found.`;
  }
}

export class BotConflictError extends Schema.TaggedError<BotConflictError>()("BotConflictError", {
  entity: Schema.Literals(["bot", "chat", "item", "wait", "template", "automation", "intent"]),
  id: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return `Bot repository ${this.entity} ${this.id} conflicts: ${this.reason}.`;
  }
}

export class BotIdempotencyConflictError extends Schema.TaggedError<BotIdempotencyConflictError>()(
  "BotIdempotencyConflictError",
  {
    entity: Schema.Literals(["bot", "item", "memory", "comment"]),
    clientRequestId: Schema.String,
    existingId: Schema.String,
  },
) {
  override get message(): string {
    return `clientRequestId ${this.clientRequestId} was already used for a different ${this.entity} request (existing ${this.existingId}).`;
  }
}

export class BotValidationError extends Schema.TaggedError<BotValidationError>()(
  "BotValidationError",
  {
    field: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Invalid ${this.field}: ${this.reason}.`;
  }
}

export class BotItemVersionConflictError extends Schema.TaggedError<BotItemVersionConflictError>()(
  "BotItemVersionConflictError",
  {
    itemId: Schema.String,
    expectedVersion: Schema.Int,
    currentVersion: Schema.Int,
  },
) {
  override get message(): string {
    return `Item ${this.itemId} expected version ${this.expectedVersion}, but is at version ${this.currentVersion}.`;
  }
}

export class BotItemReassignmentRejectedError extends Schema.TaggedError<BotItemReassignmentRejectedError>()(
  "BotItemReassignmentRejectedError",
  {
    code: Schema.String,
    reason: Schema.String,
    itemId: Schema.optional(Schema.String),
    targetBotId: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface BotDeleteBlockerItem {
  readonly kind: "owner_item";
  readonly itemId: string;
  readonly number: number;
  readonly title: string;
  readonly status: string;
}

export interface BotDeleteBlockerWorker {
  readonly kind: "active_worker";
  readonly workerId: string;
  readonly itemId: string;
  readonly workerThreadId: string;
  readonly status: string;
}

export interface BotDeleteBlockerConnector {
  readonly kind: "connector_account";
  readonly platform: string;
  readonly accountId: string;
  readonly externalAccountId: string;
  readonly status: string;
}

export interface BotDeleteBlockerWait {
  readonly kind: "active_wait";
  readonly waitId: string;
  readonly itemId: string;
  readonly itemBotId: string;
  readonly waitKind: string;
  readonly reason: string;
  readonly resolution: string;
}

export interface BotDeleteBlockerPrWatch {
  readonly kind: "active_pr_watch";
  readonly watchId: string;
  readonly itemId: string;
  readonly itemBotId: string;
  readonly prKey: string;
  readonly resolution: string;
}

export interface BotDeleteBlockerAutomation {
  readonly kind: "active_item_automation";
  readonly automationId: string;
  readonly itemId: string;
  readonly itemBotId: string;
  readonly automationKind: string;
  readonly name: string;
  readonly resolution: string;
}

export type BotDeleteBlocker =
  | BotDeleteBlockerItem
  | BotDeleteBlockerWorker
  | BotDeleteBlockerConnector
  | BotDeleteBlockerWait
  | BotDeleteBlockerPrWatch
  | BotDeleteBlockerAutomation;

export class BotDeleteBlockedError extends Schema.TaggedError<BotDeleteBlockedError>()(
  "BotDeleteBlockedError",
  {
    botId: Schema.String,
    blockers: Schema.Array(Schema.Unknown),
  },
) {
  override get message(): string {
    const list = this.blockers as ReadonlyArray<BotDeleteBlocker>;
    const parts = list.map((blocker) => {
      switch (blocker.kind) {
        case "owner_item":
          return `owner item #${blocker.number} (${blocker.itemId}, ${blocker.status})`;
        case "active_worker":
          return `active worker ${blocker.workerId} on item ${blocker.itemId}`;
        case "connector_account":
          return `${blocker.platform} connector ${blocker.accountId}`;
        case "active_wait":
          return `active ${blocker.waitKind} wait ${blocker.waitId} on item ${blocker.itemId} (now owned by bot ${blocker.itemBotId}): ${blocker.reason}. ${blocker.resolution}`;
        case "active_pr_watch":
          return `active PR watch ${blocker.watchId} on item ${blocker.itemId} (${blocker.prKey}, now owned by bot ${blocker.itemBotId}): ${blocker.resolution}`;
        case "active_item_automation":
          return `active ${blocker.automationKind} automation ${blocker.automationId} (${blocker.name}) linked to item ${blocker.itemId} (now owned by bot ${blocker.itemBotId}): ${blocker.resolution}`;
      }
    });
    return `Bot ${this.botId} cannot be deleted until these dependencies are migrated or ended: ${parts.join("; ")}.`;
  }
}

// Row / record shapes

export interface BotItemSqlRow {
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
  readonly assignee_kind: "bot" | "owner";
  readonly created_by_bot_id: string | null;
}

export type BotItemStatus = "planned" | "working" | "waiting" | "needs_you" | "done" | "canceled";

export interface BotItemRecord {
  readonly itemId: string;
  readonly botId: string;
  readonly chatId: string | null;
  readonly number: number;
  readonly clientRequestId: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly doneMeans: string | null;
  readonly status: BotItemStatus;
  readonly version: number;
  readonly snoozedUntil: string | null;
  readonly closeNote: string | null;
  readonly lastActivityAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
  readonly assigneeKind?: BotItemAssigneeKind;
  readonly createdByBotId?: string | null;
  readonly assignmentVersion?: number;
  readonly handoffStatus?: BotItemHandoffStatus;
  readonly handoffError?: string | null;
  readonly legacyAliases?: ReadonlyArray<BotItemLegacyAlias>;
  readonly assignmentEvents?: ReadonlyArray<BotItemAssignmentEvent>;
}

const ITEM_STATUSES: ReadonlyArray<string> = [
  "planned",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
];

const toItemStatus = (value: string): BotItemStatus =>
  (ITEM_STATUSES as ReadonlyArray<string>).includes(value) ? (value as BotItemStatus) : "planned";

const normalizeItemAssigneeKind = (value: string | null | undefined): BotItemAssigneeKind =>
  value === "owner" ? "owner" : "bot";

export const isBotItemClosed = (status: string): boolean =>
  status === "done" || status === "canceled";

/** Maps a raw `items` row to the shared camelCase item record. */
export const botItemRecordFromRow = (
  row: BotItemSqlRow,
  enrichment?: {
    readonly assignmentVersion?: number;
    readonly handoffStatus?: BotItemHandoffStatus;
    readonly handoffError?: string | null;
    readonly legacyAliases?: ReadonlyArray<BotItemLegacyAlias>;
    readonly assignmentEvents?: ReadonlyArray<BotItemAssignmentEvent>;
  },
): BotItemRecord => ({
  itemId: row.item_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  number: Number(row.number),
  clientRequestId: row.client_request_id,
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
  assigneeKind: normalizeItemAssigneeKind(row.assignee_kind),
  createdByBotId: row.created_by_bot_id,
  ...enrichment,
});

const parseJsonObject = (value: string): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as ReadonlyArray<unknown> extends never ? never : Readonly<Record<string, unknown>>)
      : {};
  } catch {
    return {};
  }
};

const stringifyJsonSafe = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return "null";
  }
};

const parseJsonSafe = (value: string): unknown => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

const optionalTrimmed = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

// Canonical payload JSON + digest (same shape as BotActionOutbox).

const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`).join(",")}}`;
};

const sha256Canonical = (value: unknown): string =>
  NodeCrypto.createHash("sha256").update(canonicalizeJson(value), "utf8").digest("hex");

// Item lookup + assignment state helpers

export const findItemRowWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
): Effect.fn.Return<BotItemSqlRow | null, SqlError.SqlError> {
  const rows = yield* sql<BotItemSqlRow>`
    SELECT
      item_id, bot_id, chat_id, number, client_request_id, create_request_json,
      title, description, done_means, status, version, snoozed_until, close_note,
      last_activity_at, created_at, updated_at, closed_at, assignee_kind,
      created_by_bot_id
    FROM items
    WHERE item_id = ${itemId}
    LIMIT 1
  `;
  return rows[0] ?? null;
});

export const requireItemRowWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
): Effect.fn.Return<BotItemSqlRow, BotNotFoundError | SqlError.SqlError> {
  const row = yield* findItemRowWithSql(sql, itemId);
  if (row === null) return yield* new BotNotFoundError({ entity: "item", id: itemId });
  return row;
});

export const getItemAssignmentVersionWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
): Effect.fn.Return<number, SqlError.SqlError> {
  const rows = yield* sql<{ readonly version: number | null }>`
    SELECT MAX(version_after) AS version
    FROM item_assignment_events
    WHERE item_id = ${itemId}
  `;
  return Number(rows[0]?.version ?? 0);
});

export interface ItemAssignmentEventWithNames extends BotItemAssignmentEvent {}

export const listItemAssignmentEventsWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
): Effect.fn.Return<ReadonlyArray<ItemAssignmentEventWithNames>, SqlError.SqlError> {
  const rows = yield* sql<{
    readonly event_id: string;
    readonly item_id: string;
    readonly version_after: number;
    readonly from_bot_id: string;
    readonly from_bot_name: string | null;
    readonly from_assignee_kind: string;
    readonly from_chat_id: string | null;
    readonly from_number: number;
    readonly to_bot_id: string;
    readonly to_bot_name: string | null;
    readonly to_assignee_kind: string;
    readonly to_chat_id: string | null;
    readonly to_number: number;
    readonly actor_kind: string;
    readonly actor_id: string | null;
    readonly note: string | null;
    readonly created_at: string;
  }>`
    SELECT
      e.event_id,
      e.item_id,
      e.version_after,
      e.from_bot_id,
      fb.name AS from_bot_name,
      e.from_assignee_kind,
      e.from_chat_id,
      e.from_number,
      e.to_bot_id,
      tb.name AS to_bot_name,
      e.to_assignee_kind,
      e.to_chat_id,
      e.to_number,
      e.actor_kind,
      e.actor_id,
      e.note,
      e.created_at
    FROM item_assignment_events AS e
    LEFT JOIN bots AS fb ON fb.bot_id = e.from_bot_id
    LEFT JOIN bots AS tb ON tb.bot_id = e.to_bot_id
    WHERE e.item_id = ${itemId}
    ORDER BY e.version_after ASC
  `;
  return rows.map((row) => ({
    eventId: row.event_id,
    itemId: row.item_id,
    versionAfter: Number(row.version_after),
    fromBotId: row.from_bot_id,
    ...(row.from_bot_name === null ? {} : { fromBotName: row.from_bot_name }),
    fromAssigneeKind: normalizeItemAssigneeKind(row.from_assignee_kind),
    fromChatId: row.from_chat_id,
    fromNumber: Number(row.from_number),
    toBotId: row.to_bot_id,
    ...(row.to_bot_name === null ? {} : { toBotName: row.to_bot_name }),
    toAssigneeKind: normalizeItemAssigneeKind(row.to_assignee_kind),
    toChatId: row.to_chat_id,
    toNumber: Number(row.to_number),
    actorKind:
      row.actor_kind === "owner" || row.actor_kind === "bot" || row.actor_kind === "system"
        ? row.actor_kind
        : "system",
    actorId: row.actor_id,
    note: row.note,
    createdAt: row.created_at,
  }));
});

export const listItemLegacyAliasesWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  item: Pick<BotItemSqlRow, "item_id" | "bot_id" | "number">,
): Effect.fn.Return<ReadonlyArray<BotItemLegacyAlias>, SqlError.SqlError> {
  const rows = yield* sql<{
    readonly from_bot_id: string;
    readonly from_bot_name: string | null;
    readonly from_number: number;
    readonly latest_version: number;
  }>`
    SELECT
      e.from_bot_id,
      MAX(fb.name) AS from_bot_name,
      e.from_number,
      MAX(e.version_after) AS latest_version
    FROM item_assignment_events AS e
    LEFT JOIN bots AS fb ON fb.bot_id = e.from_bot_id
    WHERE e.item_id = ${item.item_id}
      AND (e.from_bot_id <> ${item.bot_id} OR e.from_number <> ${Number(item.number)})
    GROUP BY e.from_bot_id, e.from_number
    ORDER BY latest_version DESC, e.from_bot_id ASC, e.from_number ASC
  `;
  return rows.map((row) => ({
    botId: row.from_bot_id,
    ...(row.from_bot_name === null ? {} : { botName: row.from_bot_name }),
    number: Number(row.from_number),
  }));
});

const handoffStatusFromOutboxRow = (
  row: { readonly status: string; readonly last_error: string | null } | undefined,
): { readonly status: BotItemHandoffStatus; readonly error: string | null } => {
  if (row === undefined) {
    return { status: "pending_delivery" as const, error: "handoff_action_missing" };
  }
  switch (row.status) {
    case "pending":
    case "claimed":
      return { status: "waiting_to_notify" as const, error: null };
    case "accepted":
    case "completed":
      return { status: "notified" as const, error: null };
    case "dispatched_unknown":
    case "frozen_unknown":
    case "rejected":
    case "cancelled":
      return {
        status: "pending_delivery" as const,
        error: row.last_error ?? row.status,
      };
    default:
      return { status: "pending_delivery" as const, error: row.last_error ?? row.status };
  }
};

export const resolveItemHandoffStatusWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  assigneeKind: BotItemAssigneeKind,
  assignmentVersion: number,
): Effect.fn.Return<
  { readonly status: BotItemHandoffStatus; readonly error: string | null },
  SqlError.SqlError
> {
  if (assignmentVersion <= 0 || assigneeKind === "owner") {
    return { status: "none" as const, error: null };
  }
  const rows = yield* sql<{
    readonly status: string;
    readonly last_error: string | null;
  }>`
    SELECT status, last_error
    FROM bot_outbox_actions
    WHERE idempotency_key = ${itemReassignActionKey(itemId, assignmentVersion)}
       OR action_id = ${itemReassignActionId(itemId, assignmentVersion)}
    LIMIT 1
  `;
  return handoffStatusFromOutboxRow(rows[0]);
});

export type ResolvedItemRecipient =
  | { readonly kind: "missing" }
  | {
      readonly kind: "closed";
      readonly item: BotItemSqlRow;
      readonly assignmentVersion: number;
    }
  | {
      readonly kind: "owner";
      readonly hostBotId: string;
      readonly item: BotItemSqlRow;
      readonly assignmentVersion: number;
    }
  | {
      readonly kind: "bot";
      readonly botId: string;
      readonly chatId: string | null;
      readonly item: BotItemSqlRow;
      readonly assignmentVersion: number;
    };

const findOpenChatForItemWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  preferredChatId: string | null,
) {
  if (preferredChatId !== null) {
    const preferred = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id
      FROM chats
      WHERE chat_id = ${preferredChatId}
        AND bot_id = ${botId}
        AND status = 'open'
        AND kind IN ('home', 'side')
      LIMIT 1
    `;
    if (preferred[0] !== undefined) return preferred[0].chat_id;
  }
  const homes = yield* sql<{ readonly chat_id: string }>`
    SELECT chat_id
    FROM chats
    WHERE bot_id = ${botId}
      AND kind = 'home'
      AND status = 'open'
    ORDER BY created_at DESC, chat_id DESC
    LIMIT 1
  `;
  return homes[0]?.chat_id ?? null;
});

export const resolveItemRecipientWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
): Effect.fn.Return<ResolvedItemRecipient, SqlError.SqlError> {
  const item = yield* findItemRowWithSql(sql, itemId);
  if (item === null) return { kind: "missing" as const };
  const assignmentVersion = yield* getItemAssignmentVersionWithSql(sql, itemId);
  if (isBotItemClosed(item.status)) {
    return { kind: "closed" as const, item, assignmentVersion };
  }
  if (normalizeItemAssigneeKind(item.assignee_kind) === "owner") {
    return {
      kind: "owner" as const,
      hostBotId: item.bot_id,
      item,
      assignmentVersion,
    };
  }
  const chatId = yield* findOpenChatForItemWithSql(sql, item.bot_id, item.chat_id);
  return {
    kind: "bot" as const,
    botId: item.bot_id,
    chatId,
    item,
    assignmentVersion,
  };
});

export const resolveItemByReferenceWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: { readonly itemId: string } | { readonly botId: string; readonly number: number },
): Effect.fn.Return<
  {
    readonly item: BotItemSqlRow;
    readonly movedFrom: BotItemLegacyAlias | null;
  },
  BotNotFoundError | SqlError.SqlError
> {
  if ("itemId" in input) {
    return { item: yield* requireItemRowWithSql(sql, input.itemId), movedFrom: null };
  }
  const currentRows = yield* sql<BotItemSqlRow>`
    SELECT
      item_id, bot_id, chat_id, number, client_request_id, create_request_json,
      title, description, done_means, status, version, snoozed_until, close_note,
      last_activity_at, created_at, updated_at, closed_at, assignee_kind,
      created_by_bot_id
    FROM items
    WHERE bot_id = ${input.botId} AND number = ${input.number}
    LIMIT 1
  `;
  if (currentRows[0] !== undefined) {
    return { item: currentRows[0], movedFrom: null };
  }
  const events = yield* sql<{
    readonly item_id: string;
    readonly from_bot_id: string;
    readonly from_number: number;
    readonly from_bot_name: string | null;
  }>`
    SELECT
      e.item_id,
      e.from_bot_id,
      e.from_number,
      b.name AS from_bot_name
    FROM item_assignment_events AS e
    LEFT JOIN bots AS b ON b.bot_id = e.from_bot_id
    WHERE e.from_bot_id = ${input.botId} AND e.from_number = ${input.number}
    ORDER BY e.version_after DESC
    LIMIT 1
  `;
  const moved = events[0];
  if (moved === undefined) {
    return yield* new BotNotFoundError({
      entity: "item",
      id: `${input.botId}#${input.number}`,
    });
  }
  const item = yield* requireItemRowWithSql(sql, moved.item_id);
  return {
    item,
    movedFrom: {
      botId: moved.from_bot_id,
      ...(moved.from_bot_name === null ? {} : { botName: moved.from_bot_name }),
      number: Number(moved.from_number),
    },
  };
});

export const resolveItemByLegacyAliasWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: { readonly botId: string; readonly number: number },
): Effect.fn.Return<
  {
    readonly item: BotItemSqlRow;
    readonly movedFrom: BotItemLegacyAlias | null;
  },
  BotNotFoundError | SqlError.SqlError
> {
  return yield* resolveItemByReferenceWithSql(sql, input);
});

export const enrichBotItemRowWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  row: BotItemSqlRow,
  options?: { readonly includeEvents?: boolean | undefined },
): Effect.fn.Return<BotItemRecord, SqlError.SqlError> {
  const assignmentVersion = yield* getItemAssignmentVersionWithSql(sql, row.item_id);
  const handoff = yield* resolveItemHandoffStatusWithSql(
    sql,
    row.item_id,
    normalizeItemAssigneeKind(row.assignee_kind),
    assignmentVersion,
  );
  const legacyAliases = yield* listItemLegacyAliasesWithSql(sql, row);
  const assignmentEvents =
    options?.includeEvents === true
      ? yield* listItemAssignmentEventsWithSql(sql, row.item_id)
      : undefined;
  return botItemRecordFromRow(row, {
    assignmentVersion,
    handoffStatus: handoff.status,
    handoffError: handoff.error,
    legacyAliases,
    ...(assignmentEvents === undefined ? {} : { assignmentEvents }),
  });
});

const ITEM_ENRICHMENT_BATCH_SIZE = 200;

const chunkArray = <T>(items: ReadonlyArray<T>, size: number): ReadonlyArray<ReadonlyArray<T>> => {
  const chunks: Array<ReadonlyArray<T>> = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

export const enrichBotItemRowsWithSql = Effect.fn("BotItemReassignment.enrichBotItemRowsWithSql")(
  function* (
    sql: SqlClient.SqlClient,
    rows: ReadonlyArray<BotItemSqlRow>,
  ): Effect.fn.Return<ReadonlyArray<BotItemRecord>, SqlError.SqlError> {
    if (rows.length === 0) {
      return [];
    }
    const itemIds = [...new Set(rows.map((row) => row.item_id))];
    const assignmentVersionByItemId = new Map<string, number>();
    const aliasGroupsByItemId = new Map<
      string,
      Array<{
        readonly fromBotId: string;
        readonly fromBotName: string | null;
        readonly fromNumber: number;
      }>
    >();
    for (const chunk of chunkArray(itemIds, ITEM_ENRICHMENT_BATCH_SIZE)) {
      const eventRows = yield* sql<{
        readonly item_id: string;
        readonly from_bot_id: string;
        readonly from_bot_name: string | null;
        readonly from_number: number;
        readonly latest_version: number;
      }>`
        SELECT
          e.item_id,
          e.from_bot_id,
          MAX(fb.name) AS from_bot_name,
          e.from_number,
          MAX(e.version_after) AS latest_version
        FROM item_assignment_events AS e
        LEFT JOIN bots AS fb ON fb.bot_id = e.from_bot_id
        WHERE e.item_id IN ${sql.in(chunk)}
        GROUP BY e.item_id, e.from_bot_id, e.from_number
        ORDER BY e.item_id ASC, latest_version DESC, e.from_bot_id ASC, e.from_number ASC
      `;
      for (const eventRow of eventRows) {
        const latestVersion = Number(eventRow.latest_version);
        const currentVersion = assignmentVersionByItemId.get(eventRow.item_id) ?? 0;
        if (latestVersion > currentVersion) {
          assignmentVersionByItemId.set(eventRow.item_id, latestVersion);
        }
        let groups = aliasGroupsByItemId.get(eventRow.item_id);
        if (groups === undefined) {
          groups = [];
          aliasGroupsByItemId.set(eventRow.item_id, groups);
        }
        groups.push({
          fromBotId: eventRow.from_bot_id,
          fromBotName: eventRow.from_bot_name,
          fromNumber: Number(eventRow.from_number),
        });
      }
    }

    const handoffPairs = new Map<string, { readonly key: string; readonly actionId: string }>();
    for (const row of rows) {
      const assignmentVersion = assignmentVersionByItemId.get(row.item_id) ?? 0;
      if (assignmentVersion <= 0 || normalizeItemAssigneeKind(row.assignee_kind) === "owner") {
        continue;
      }
      const key = itemReassignActionKey(row.item_id, assignmentVersion);
      if (!handoffPairs.has(key)) {
        handoffPairs.set(key, {
          key,
          actionId: itemReassignActionId(row.item_id, assignmentVersion),
        });
      }
    }

    const outboxByIdempotencyKey = new Map<
      string,
      { readonly status: string; readonly last_error: string | null }
    >();
    const outboxByActionId = new Map<
      string,
      { readonly status: string; readonly last_error: string | null }
    >();
    if (handoffPairs.size > 0) {
      const pairList = [...handoffPairs.values()];
      for (const chunk of chunkArray(pairList, ITEM_ENRICHMENT_BATCH_SIZE)) {
        const keys = chunk.map((entry) => entry.key);
        const actionIds = chunk.map((entry) => entry.actionId);
        const outboxRows = yield* sql<{
          readonly idempotency_key: string | null;
          readonly action_id: string;
          readonly status: string;
          readonly last_error: string | null;
        }>`
          SELECT idempotency_key, action_id, status, last_error
          FROM bot_outbox_actions
          WHERE ${sql.in("idempotency_key", keys)}
             OR ${sql.in("action_id", actionIds)}
        `;
        for (const outboxRow of outboxRows) {
          const summary = { status: outboxRow.status, last_error: outboxRow.last_error };
          if (
            outboxRow.idempotency_key !== null &&
            !outboxByIdempotencyKey.has(outboxRow.idempotency_key)
          ) {
            outboxByIdempotencyKey.set(outboxRow.idempotency_key, summary);
          }
          if (!outboxByActionId.has(outboxRow.action_id)) {
            outboxByActionId.set(outboxRow.action_id, summary);
          }
        }
      }
    }

    return rows.map((row) => {
      const assignmentVersion = assignmentVersionByItemId.get(row.item_id) ?? 0;
      const assigneeKind = normalizeItemAssigneeKind(row.assignee_kind);
      const handoff =
        assignmentVersion <= 0 || assigneeKind === "owner"
          ? { status: "none" as const, error: null }
          : handoffStatusFromOutboxRow(
              outboxByIdempotencyKey.get(itemReassignActionKey(row.item_id, assignmentVersion)) ??
                outboxByActionId.get(itemReassignActionId(row.item_id, assignmentVersion)),
            );
      const rowNumber = Number(row.number);
      const legacyAliases: ReadonlyArray<BotItemLegacyAlias> = (
        aliasGroupsByItemId.get(row.item_id) ?? []
      )
        .filter((entry) => entry.fromBotId !== row.bot_id || entry.fromNumber !== rowNumber)
        .map((entry) => ({
          botId: entry.fromBotId,
          ...(entry.fromBotName === null ? {} : { botName: entry.fromBotName }),
          number: entry.fromNumber,
        }));
      return botItemRecordFromRow(row, {
        assignmentVersion,
        handoffStatus: handoff.status,
        handoffError: handoff.error,
        legacyAliases,
      });
    });
  },
);

export const enrichItemViewsWithSql = enrichBotItemRowsWithSql;
export const enrichItemViewWithSql = enrichBotItemRowWithSql;

// Number allocation (single transactional allocator for every item creation
// and reassignment path).

export interface AllocateNextItemNumberOptions {
  readonly itemId?: string | undefined;
  readonly preferredNumber?: number | undefined;
}

export const allocateNextItemNumberWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  targetBotId: string,
  options?: AllocateNextItemNumberOptions,
): Effect.fn.Return<number, SqlError.SqlError> {
  const excludeItemId =
    options?.itemId !== undefined && options.itemId.length > 0 ? options.itemId : null;
  const numberUsedInItems = (number: number) =>
    sql<{ readonly found: number }>`
      SELECT 1 AS found
      FROM items
      WHERE bot_id = ${targetBotId}
        AND number = ${number}
        AND (${excludeItemId} IS NULL OR item_id <> ${excludeItemId})
      LIMIT 1
    `.pipe(Effect.map((rows) => rows.length > 0));

  const numberUsedInEvents = (number: number) =>
    sql<{ readonly found: number }>`
      SELECT 1 AS found
      FROM item_assignment_events
      WHERE (
          from_bot_id = ${targetBotId} AND from_number = ${number}
        )
        OR (
          to_bot_id = ${targetBotId} AND to_number = ${number}
        )
      LIMIT 1
    `.pipe(Effect.map((rows) => rows.length > 0));

  if (options?.itemId !== undefined && options.itemId.length > 0) {
    // Returning to a Bot that hosted this item before reclaims its prior local number.
    const priorRows = yield* sql<{
      readonly prior_number: number;
    }>`
      SELECT
        CASE
          WHEN to_bot_id = ${targetBotId} THEN to_number
          ELSE from_number
        END AS prior_number
      FROM item_assignment_events
      WHERE item_id = ${options.itemId}
        AND (from_bot_id = ${targetBotId} OR to_bot_id = ${targetBotId})
      ORDER BY version_after DESC
      LIMIT 1
    `;
    const prior = priorRows[0];
    if (prior !== undefined) {
      const priorNumber = Number(prior.prior_number);
      if (!(yield* numberUsedInItems(priorNumber))) {
        return priorNumber;
      }
    }
    if (
      options.preferredNumber !== undefined &&
      Number.isInteger(options.preferredNumber) &&
      options.preferredNumber >= 1 &&
      !(yield* numberUsedInItems(options.preferredNumber)) &&
      !(yield* numberUsedInEvents(options.preferredNumber))
    ) {
      return options.preferredNumber;
    }
  }

  const maxRows = yield* sql<{ readonly max_number: number | null }>`
    SELECT MAX(number) AS max_number
    FROM (
      SELECT number FROM items WHERE bot_id = ${targetBotId}
      UNION ALL
      SELECT from_number AS number FROM item_assignment_events WHERE from_bot_id = ${targetBotId}
      UNION ALL
      SELECT to_number AS number FROM item_assignment_events WHERE to_bot_id = ${targetBotId}
    )
  `;
  return Number(maxRows[0]?.max_number ?? 0) + 1;
});

// Relative file links: anchor to the source Bot's workspace before transfer.

const WINDOWS_DRIVE_ABSOLUTE_PATH = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_ABSOLUTE_PATH = /^\\\\/;
const isForeignAbsolutePath = (ref: string): boolean =>
  NodePath.isAbsolute(ref) ||
  ref.startsWith("/") ||
  WINDOWS_DRIVE_ABSOLUTE_PATH.test(ref) ||
  WINDOWS_UNC_ABSOLUTE_PATH.test(ref);

interface SourceProjectBindings {
  readonly roots: ReadonlyArray<string>;
  readonly projectIds: ReadonlyArray<string>;
}

const parseSourceProjectBindings = (projectBindingsJson: string | null): SourceProjectBindings => {
  if (projectBindingsJson === null) return { roots: [], projectIds: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(projectBindingsJson);
  } catch {
    return { roots: [], projectIds: [] };
  }
  if (!Array.isArray(parsed)) return { roots: [], projectIds: [] };
  const roots = new Set<string>();
  const projectIds = new Set<string>();
  for (const binding of parsed) {
    if (typeof binding !== "object" || binding === null || Array.isArray(binding)) continue;
    const record = binding as { readonly workspaceRoot?: unknown; readonly projectId?: unknown };
    const root = typeof record.workspaceRoot === "string" ? record.workspaceRoot.trim() : "";
    if (root.length > 0) {
      roots.add(root);
      continue;
    }
    const projectId = typeof record.projectId === "string" ? record.projectId.trim() : "";
    if (projectId.length > 0) projectIds.add(projectId);
  }
  return { roots: [...roots], projectIds: [...projectIds] };
};

const resolveSourceWorkspaceRoot = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  projectBindingsJson: string | null,
): Effect.fn.Return<string | null, SqlError.SqlError> {
  const bindings = parseSourceProjectBindings(projectBindingsJson);
  if (bindings.roots.length > 1) return null;
  if (bindings.roots.length === 1) return bindings.roots[0] ?? null;
  if (bindings.projectIds.length === 0) return null;
  const tableRows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema
    WHERE type = 'table' AND name = 'projection_projects'
    LIMIT 1
  `;
  if (tableRows.length === 0) return null;
  const rows = yield* sql<{ readonly workspace_root: string | null }>`
    SELECT DISTINCT workspace_root
    FROM projection_projects
    WHERE ${sql.in("project_id", [...bindings.projectIds])}
      AND workspace_root IS NOT NULL
      AND trim(workspace_root) <> ''
  `;
  const distinctRoots = new Set(
    rows.flatMap((row) => {
      const value = row.workspace_root?.trim() ?? "";
      return value.length > 0 ? [value] : [];
    }),
  );
  return distinctRoots.size === 1 ? (distinctRoots.values().next().value ?? null) : null;
});

export const resolveSourceFileLinksForTransferWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  fromBotId: string,
): Effect.fn.Return<void, SqlError.SqlError> {
  const botRows = yield* sql<{ readonly project_bindings_json: string | null }>`
    SELECT project_bindings_json FROM bots WHERE bot_id = ${fromBotId} LIMIT 1
  `;
  const root = yield* resolveSourceWorkspaceRoot(sql, botRows[0]?.project_bindings_json ?? null);
  if (root === null) return;
  const links = yield* sql<{
    readonly ref: string;
    readonly label: string | null;
    readonly created_at: string;
  }>`
    SELECT ref, label, created_at
    FROM item_links
    WHERE item_id = ${itemId} AND kind = 'file'
    ORDER BY ref ASC
  `;
  for (const link of links) {
    if (isForeignAbsolutePath(link.ref)) continue;
    const absolute = NodePath.resolve(root, link.ref);
    if (absolute === link.ref) continue;
    const existing = yield* sql<{ readonly ref: string }>`
      SELECT ref FROM item_links
      WHERE item_id = ${itemId} AND kind = 'file' AND ref = ${absolute}
      LIMIT 1
    `;
    if (existing[0] !== undefined) {
      yield* sql`
        DELETE FROM item_links
        WHERE item_id = ${itemId} AND kind = 'file' AND ref = ${link.ref}
      `;
      continue;
    }
    yield* sql`
      UPDATE item_links
      SET ref = ${absolute}
      WHERE item_id = ${itemId} AND kind = 'file' AND ref = ${link.ref}
    `;
  }
});

// Reassignment transaction

export interface BotItemReassignActor {
  readonly kind: "owner" | "bot";
  readonly id: string;
  readonly chatId?: string | null | undefined;
}

export interface ReassignItemWithSqlInput {
  readonly itemId: string;
  readonly expectedVersion: number;
  readonly target: BotItemReassignTarget;
  readonly note?: string | null | undefined;
  readonly clientRequestId?: string | null | undefined;
  readonly callerNamespace: string;
  readonly actor: BotItemReassignActor;
  readonly localMachineId?: string | null | undefined;
  readonly nowIso?: string | undefined;
}

export interface BotItemReassignOutcome {
  readonly item: BotItemRecord;
  readonly event: BotItemAssignmentEvent | null;
  readonly unchanged: boolean;
  readonly replayed: boolean;
  readonly handoffStatus: BotItemHandoffStatus;
  readonly handoffError: string | null;
  /** Non-null only on the first commit that enqueued a notification action. */
  readonly enqueuedActionId: string | null;
}

type CoordinatorRow = {
  readonly active_machine_id: string;
  readonly active_epoch: number;
  readonly status: string;
  readonly home_machine_id: string | null;
};

const readCoordinatorRowWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
): Effect.fn.Return<
  { readonly available: false } | { readonly available: true; readonly row: CoordinatorRow | null },
  SqlError.SqlError
> {
  const tableRows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_coordinator_state' LIMIT 1
  `;
  if (tableRows.length === 0) return { available: true, row: null };
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('bot_coordinator_state')
  `;
  if (!columns.some((column) => column.name === "home_machine_id")) {
    return { available: false };
  }
  const rows = yield* sql<CoordinatorRow>`
    SELECT active_machine_id, active_epoch, status, home_machine_id
    FROM bot_coordinator_state
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  return { available: true, row: rows[0] ?? null };
});

const ensureOpenHomeChatWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
  botActiveEpoch: number,
  nowIso: string,
): Effect.fn.Return<string, SqlError.SqlError> {
  const existing = yield* sql<{ readonly chat_id: string }>`
    SELECT chat_id FROM chats
    WHERE bot_id = ${botId} AND kind = 'home' AND status = 'open'
    ORDER BY created_at DESC, chat_id DESC
    LIMIT 1
  `;
  if (existing[0] !== undefined) return existing[0].chat_id;
  const chatId = `chat-${NodeCrypto.randomUUID()}`;
  yield* sql`
    INSERT INTO chats (
      chat_id, bot_id, kind, title, status, parent_chat_id, metadata_json,
      created_epoch, created_at, updated_at, archived_at, closed_at
    ) VALUES (
      ${chatId}, ${botId}, 'home', 'Home', 'open', NULL, '{}',
      ${Number.isInteger(botActiveEpoch) && botActiveEpoch >= 1 ? botActiveEpoch : 1},
      ${nowIso}, ${nowIso}, NULL, NULL
    )
  `;
  return chatId;
});

const appendItemChangeWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly itemId: string;
    readonly botId: string;
    readonly version: number;
    readonly createdAt: string;
  },
) {
  const table = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'bot_changes' LIMIT 1
  `;
  if (table.length === 0) return;
  const max = yield* sql<{ readonly max_version: number | null }>`
    SELECT MAX(version) AS max_version
    FROM bot_changes
    WHERE resource_kind = 'item' AND resource_id = ${input.itemId}
  `;
  const version = Math.max(input.version, Number(max[0]?.max_version ?? 0));
  yield* sql`
    INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
    VALUES ('item', ${input.itemId}, ${input.botId}, ${version}, 0, ${input.createdAt})
  `;
});

const storeReassignRequestCompleted = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly callerNamespace: string;
    readonly clientRequestId: string;
    readonly payloadDigest: string;
    readonly itemId: string;
    readonly result: BotItemReassignOutcome;
    readonly nowIso: string;
  },
) {
  const stored = {
    itemId: input.itemId,
    event: input.result.event,
    unchanged: input.result.unchanged,
    handoffStatus: input.result.handoffStatus,
    handoffError: input.result.handoffError,
  };
  yield* sql`
    UPDATE bot_requests
    SET
      status = 'completed',
      result_kind = 'item',
      result_id = ${input.itemId},
      result_json = ${stringifyJsonSafe(stored)},
      updated_at = ${input.nowIso}
    WHERE caller_namespace = ${input.callerNamespace}
      AND operation = ${BOT_ITEM_REASSIGN_OPERATION}
      AND client_request_id = ${input.clientRequestId}
      AND payload_digest = ${input.payloadDigest}
  `;
});

export const reassignItemWithSql = Effect.fn("BotItemReassignment.reassignItemWithSql")(function* (
  sql: SqlClient.SqlClient,
  input: ReassignItemWithSqlInput,
): Effect.fn.Return<
  BotItemReassignOutcome,
  | BotNotFoundError
  | BotConflictError
  | BotIdempotencyConflictError
  | BotValidationError
  | BotItemVersionConflictError
  | BotItemReassignmentRejectedError
  | SqlError.SqlError
> {
  const itemId = input.itemId.trim();
  if (itemId.length === 0) {
    return yield* new BotValidationError({ field: "itemId", reason: "must not be empty" });
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    return yield* new BotValidationError({
      field: "expectedVersion",
      reason: "must be a positive integer",
    });
  }
  const callerNamespace = input.callerNamespace.trim();
  if (callerNamespace.length === 0) {
    return yield* new BotValidationError({
      field: "callerNamespace",
      reason: "must not be empty",
    });
  }
  const clientRequestId = optionalTrimmed(input.clientRequestId);
  const note = optionalTrimmed(input.note);
  const actorId = input.actor.id.trim();
  if (actorId.length === 0) {
    return yield* new BotValidationError({ field: "actor", reason: "must not be empty" });
  }
  if (input.target.kind === "bot" && input.target.botId.trim().length === 0) {
    return yield* new BotValidationError({
      field: "target.botId",
      reason: "must not be empty",
    });
  }
  const normalizedTarget: BotItemReassignTarget =
    input.target.kind === "owner"
      ? { kind: "owner" }
      : {
          kind: "bot",
          botId: input.target.botId.trim(),
          ...(optionalTrimmed(input.target.chatId) === null
            ? {}
            : { chatId: optionalTrimmed(input.target.chatId) }),
        };
  const payloadDigest = sha256Canonical({
    itemId,
    expectedVersion: input.expectedVersion,
    target: normalizedTarget,
    note,
  });
  const nowIso = input.nowIso ?? DateTime.formatIso(yield* DateTime.now);

  // 1. Request ledger decides replay, conflict or fresh attempt before any auth/version work.
  if (clientRequestId !== null) {
    const existingRows = yield* sql<{
      readonly payload_digest: string;
      readonly status: string;
      readonly result_json: string | null;
    }>`
      SELECT payload_digest, status, result_json
      FROM bot_requests
      WHERE caller_namespace = ${callerNamespace}
        AND operation = ${BOT_ITEM_REASSIGN_OPERATION}
        AND client_request_id = ${clientRequestId}
      LIMIT 1
    `;
    const existing = existingRows[0];
    if (existing !== undefined) {
      if (existing.payload_digest !== payloadDigest) {
        return yield* new BotIdempotencyConflictError({
          entity: "item",
          clientRequestId,
          existingId: itemId,
        });
      }
      if (existing.status !== "completed" || existing.result_json === null) {
        return yield* new BotConflictError({
          entity: "item",
          id: itemId,
          reason: "a reassignment with this clientRequestId is already in progress",
        });
      }
      let stored: {
        readonly event?: BotItemAssignmentEvent | null;
        readonly unchanged?: boolean;
      } = {};
      const parsed = parseJsonSafe(existing.result_json);
      if (typeof parsed === "object" && parsed !== null) {
        stored = parsed as typeof stored;
      }
      const currentItem = yield* requireItemRowWithSql(sql, itemId);
      const currentVersion = yield* getItemAssignmentVersionWithSql(sql, itemId);
      const handoff = yield* resolveItemHandoffStatusWithSql(
        sql,
        itemId,
        normalizeItemAssigneeKind(currentItem.assignee_kind),
        currentVersion,
      );
      const enriched = yield* enrichBotItemRowWithSql(sql, currentItem, { includeEvents: true });
      return {
        item: enriched,
        event: stored.event ?? null,
        unchanged: stored.unchanged === true,
        replayed: true,
        handoffStatus: handoff.status,
        handoffError: handoff.error,
        enqueuedActionId: null,
      };
    }
    yield* sql`
      INSERT INTO bot_requests (
        caller_namespace, operation, client_request_id, payload_digest, status,
        created_at, updated_at
      ) VALUES (
        ${callerNamespace},
        ${BOT_ITEM_REASSIGN_OPERATION},
        ${clientRequestId},
        ${payloadDigest},
        'in_progress',
        ${nowIso},
        ${nowIso}
      )
    `;
  }

  const item = yield* requireItemRowWithSql(sql, itemId);
  const itemAssigneeKind = normalizeItemAssigneeKind(item.assignee_kind);

  // 2. Source write authority + terminal guard.
  if (input.actor.kind === "bot") {
    if (item.bot_id !== actorId || itemAssigneeKind !== "bot") {
      return yield* new BotItemReassignmentRejectedError({
        code: "item_not_assigned_to_bot",
        reason: `Item ${item.item_id} is not assigned to bot ${actorId}.`,
        itemId: item.item_id,
      });
    }
  }
  if (isBotItemClosed(item.status)) {
    return yield* new BotItemReassignmentRejectedError({
      code: "item_closed",
      reason: `Item ${item.item_id} is ${item.status}; reopen it before reassigning.`,
      itemId: item.item_id,
    });
  }

  // 3. Optimistic version check.
  const currentVersion = Number(item.version);
  if (currentVersion !== input.expectedVersion) {
    return yield* new BotItemVersionConflictError({
      itemId: item.item_id,
      expectedVersion: input.expectedVersion,
      currentVersion,
    });
  }

  const finishNoop = Effect.fnUntraced(function* (currentItem: BotItemSqlRow) {
    const assignmentVersion = yield* getItemAssignmentVersionWithSql(sql, itemId);
    const handoff = yield* resolveItemHandoffStatusWithSql(
      sql,
      itemId,
      normalizeItemAssigneeKind(currentItem.assignee_kind),
      assignmentVersion,
    );
    const enriched = yield* enrichBotItemRowWithSql(sql, currentItem, { includeEvents: true });
    const outcome: BotItemReassignOutcome = {
      item: enriched,
      event: null,
      unchanged: true,
      replayed: false,
      handoffStatus: handoff.status,
      handoffError: handoff.error,
      enqueuedActionId: null,
    };
    if (clientRequestId !== null) {
      yield* storeReassignRequestCompleted(sql, {
        callerNamespace,
        clientRequestId,
        payloadDigest,
        itemId,
        result: outcome,
        nowIso,
      });
    }
    return outcome;
  });

  // 4. Validate target and resolve target chat (never launches native threads here).
  let toBotId = item.bot_id;
  let nextAssigneeKind: BotItemAssigneeKind = "owner";
  let toChatId: string | null = item.chat_id;
  let toNumber = Number(item.number);
  let targetBotActiveEpoch = 1;
  let targetBotDefaultMachine: string | null = null;

  if (normalizedTarget.kind === "owner") {
    if (itemAssigneeKind === "owner") {
      return yield* finishNoop(item);
    }
    toBotId = item.bot_id;
    nextAssigneeKind = "owner";
    toChatId = item.chat_id;
    toNumber = Number(item.number);
  } else {
    const targetBotId = normalizedTarget.botId;
    const botRows = yield* sql<{
      readonly bot_id: string;
      readonly status: string;
      readonly active_epoch: number;
      readonly project_bindings_json: string | null;
      readonly default_machine: string | null;
    }>`
      SELECT bot_id, status, active_epoch, project_bindings_json, default_machine
      FROM bots
      WHERE bot_id = ${targetBotId}
      LIMIT 1
    `;
    const targetBot = botRows[0];
    if (targetBot === undefined) {
      return yield* new BotItemReassignmentRejectedError({
        code: "target_bot_unavailable",
        reason: `Target bot ${targetBotId} was not found on this Home.`,
        itemId,
        targetBotId,
      });
    }
    if (targetBot.status === "paused") {
      return yield* new BotItemReassignmentRejectedError({
        code: "target_bot_paused",
        reason: `Target bot ${targetBotId} is paused; resume it before assigning work to it.`,
        itemId,
        targetBotId,
      });
    }
    if (targetBot.status !== "active") {
      return yield* new BotItemReassignmentRejectedError({
        code: "target_bot_unavailable",
        reason: `Target bot ${targetBotId} is ${targetBot.status}; only an active bot can receive a reassignment.`,
        itemId,
        targetBotId,
      });
    }
    targetBotActiveEpoch = Number(targetBot.active_epoch) || 1;
    targetBotDefaultMachine = targetBot.default_machine;

    // Same authoritative Home check.
    const localMachineId = optionalTrimmed(input.localMachineId);
    const sourceCoordinator = yield* readCoordinatorRowWithSql(sql, item.bot_id);
    const targetCoordinator = yield* readCoordinatorRowWithSql(sql, targetBotId);
    if (!sourceCoordinator.available || !targetCoordinator.available) {
      return yield* new BotItemReassignmentRejectedError({
        code: "target_home_unavailable",
        reason: "The authoritative Home state for the target bot could not be verified.",
        itemId,
        targetBotId,
      });
    }
    if (localMachineId === null) {
      return yield* new BotItemReassignmentRejectedError({
        code: "target_home_unavailable",
        reason:
          "This machine's Home identity is unavailable; reassignment requires the authoritative Home.",
        itemId,
        targetBotId,
      });
    }
    const sourceHome = optionalTrimmed(sourceCoordinator.row?.home_machine_id ?? null);
    const targetHome = optionalTrimmed(targetCoordinator.row?.home_machine_id ?? null);
    if (
      (sourceHome !== null && sourceHome !== localMachineId) ||
      (targetHome !== null && targetHome !== localMachineId)
    ) {
      return yield* new BotItemReassignmentRejectedError({
        code: "different_home",
        reason: `Target bot ${targetBotId} belongs to a different Home; items can only be reassigned within the same Home.`,
        itemId,
        targetBotId,
      });
    }
    if (sourceHome === null && targetHome === null) {
      // Default single-machine Home: no explicit record means this machine is Home.
    }

    const explicitChatId = optionalTrimmed(normalizedTarget.chatId);
    if (explicitChatId !== null) {
      const chatRows = yield* sql<{
        readonly chat_id: string;
        readonly bot_id: string;
        readonly status: string;
        readonly kind: string;
      }>`
        SELECT chat_id, bot_id, status, kind FROM chats WHERE chat_id = ${explicitChatId} LIMIT 1
      `;
      const chat = chatRows[0];
      const valid =
        chat !== undefined &&
        chat.bot_id === targetBotId &&
        chat.status === "open" &&
        (chat.kind === "home" || chat.kind === "side");
      if (!valid) {
        return yield* new BotItemReassignmentRejectedError({
          code: "target_chat_invalid",
          reason:
            chat === undefined
              ? `Target chat ${explicitChatId} was not found.`
              : chat.bot_id !== targetBotId
                ? `Target chat ${explicitChatId} belongs to another bot.`
                : chat.status !== "open"
                  ? `Target chat ${explicitChatId} is ${chat.status}; choose an open chat.`
                  : `Target chat ${explicitChatId} is ${chat.kind}; only an open Home or side chat can receive items.`,
          itemId,
          targetBotId,
        });
      }
      toChatId = explicitChatId;
    } else if (itemAssigneeKind === "bot" && item.bot_id === targetBotId) {
      // Same Bot without an explicit target chat keeps the current open side/home chat untouched.
      return yield* finishNoop(item);
    } else if (itemAssigneeKind === "owner" && item.bot_id === targetBotId) {
      // Returning from owner to the same hosting Bot preserves its still-open chat.
      const preserved = yield* findOpenChatForItemWithSql(sql, targetBotId, item.chat_id);
      toChatId =
        preserved ??
        (yield* ensureOpenHomeChatWithSql(sql, targetBotId, targetBotActiveEpoch, nowIso));
    } else {
      toChatId = yield* ensureOpenHomeChatWithSql(sql, targetBotId, targetBotActiveEpoch, nowIso);
    }
    toBotId = targetBotId;
    nextAssigneeKind = "bot";
    toNumber =
      targetBotId === item.bot_id
        ? Number(item.number)
        : yield* allocateNextItemNumberWithSql(sql, targetBotId, {
            itemId,
            preferredNumber: Number(item.number),
          });

    if (itemAssigneeKind === "bot" && item.bot_id === targetBotId && item.chat_id === toChatId) {
      return yield* finishNoop(item);
    }
  }

  // 5. Cancel any unsent prior handoff notification for this item.
  yield* sql`
    UPDATE bot_outbox_actions
    SET
      status = 'cancelled',
      lease_id = NULL,
      lease_expires_at = NULL,
      last_error = 'superseded_by_reassignment',
      updated_at = ${nowIso}
    WHERE item_id = ${itemId}
      AND command_type = ${BOT_ITEM_REASSIGN_NOTIFY_COMMAND_TYPE}
      AND status IN ('pending', 'claimed')
  `;

  // 6. Mutate the item in place, preserving status, progress, comments, links and waits.
  const nextVersion = currentVersion + 1;
  if (nextAssigneeKind === "owner") {
    yield* sql`
      UPDATE items
      SET
        assignee_kind = 'owner',
        version = ${nextVersion},
        last_activity_at = ${nowIso},
        updated_at = ${nowIso}
      WHERE item_id = ${itemId}
    `;
  } else {
    if (targetBotIdForTransfer(item) !== toBotId) {
      yield* resolveSourceFileLinksForTransferWithSql(sql, itemId, item.bot_id);
    }
    const snoozedUntil = toBotId === item.bot_id ? item.snoozed_until : null;
    yield* sql`
      UPDATE items
      SET
        bot_id = ${toBotId},
        assignee_kind = 'bot',
        chat_id = ${toChatId},
        number = ${toNumber},
        version = ${nextVersion},
        snoozed_until = ${snoozedUntil},
        last_activity_at = ${nowIso},
        updated_at = ${nowIso}
      WHERE item_id = ${itemId}
    `;
  }

  // 7. Insert the immutable assignment event (no duplicate item comment).
  const eventId = `event-${NodeCrypto.randomUUID()}`;
  yield* sql`
    INSERT INTO item_assignment_events (
      event_id, item_id, version_after,
      from_bot_id, from_assignee_kind, from_chat_id, from_number,
      to_bot_id, to_assignee_kind, to_chat_id, to_number,
      actor_kind, actor_id, note, created_at
    ) VALUES (
      ${eventId},
      ${itemId},
      ${nextVersion},
      ${item.bot_id},
      ${itemAssigneeKind},
      ${item.chat_id},
      ${Number(item.number)},
      ${toBotId},
      ${nextAssigneeKind},
      ${toChatId},
      ${toNumber},
      ${input.actor.kind},
      ${actorId},
      ${note},
      ${nowIso}
    )
  `;

  const nameRows = yield* sql<{
    readonly from_bot_name: string | null;
    readonly to_bot_name: string | null;
  }>`
    SELECT
      (SELECT name FROM bots WHERE bot_id = ${item.bot_id}) AS from_bot_name,
      (SELECT name FROM bots WHERE bot_id = ${toBotId}) AS to_bot_name
  `;
  const event: BotItemAssignmentEvent = {
    eventId,
    itemId,
    versionAfter: nextVersion,
    fromBotId: item.bot_id,
    ...(nameRows[0]?.from_bot_name === null || nameRows[0]?.from_bot_name === undefined
      ? {}
      : { fromBotName: nameRows[0].from_bot_name }),
    fromAssigneeKind: itemAssigneeKind,
    fromChatId: item.chat_id,
    fromNumber: Number(item.number),
    toBotId,
    ...(nameRows[0]?.to_bot_name === null || nameRows[0]?.to_bot_name === undefined
      ? {}
      : { toBotName: nameRows[0].to_bot_name }),
    toAssigneeKind: nextAssigneeKind,
    toChatId,
    toNumber,
    actorKind: input.actor.kind,
    actorId,
    note,
    createdAt: nowIso,
  };

  // 8. Both Bot change streams refresh immediately.
  yield* appendItemChangeWithSql(sql, {
    itemId,
    botId: item.bot_id,
    version: nextVersion,
    createdAt: nowIso,
  });
  if (toBotId !== item.bot_id) {
    yield* appendItemChangeWithSql(sql, {
      itemId,
      botId: toBotId,
      version: nextVersion,
      createdAt: nowIso,
    });
  }

  // 9. Enqueue exactly one notification action for a Bot recipient (except self-actor-same-chat).
  let enqueuedActionId: string | null = null;
  if (normalizedTarget.kind === "bot" && nextAssigneeKind === "bot") {
    const selfActorSameChat =
      input.actor.kind === "bot" &&
      actorId === toBotId &&
      optionalTrimmed(input.actor.chatId) !== null &&
      optionalTrimmed(input.actor.chatId) === toChatId;
    if (!selfActorSameChat) {
      const targetCoordinator = yield* readCoordinatorRowWithSql(sql, toBotId);
      const coordinator =
        targetCoordinator.available && targetCoordinator.row !== null
          ? targetCoordinator.row
          : null;
      const targetEnvironmentId =
        optionalTrimmed(coordinator?.active_machine_id) ??
        optionalTrimmed(input.localMachineId) ??
        optionalTrimmed(targetBotDefaultMachine) ??
        "local";
      const targetEpoch =
        coordinator !== null && Number(coordinator.active_epoch) >= 1
          ? Number(coordinator.active_epoch)
          : targetBotActiveEpoch;
      const localMachineId = optionalTrimmed(input.localMachineId);
      const localIsHome =
        localMachineId !== null &&
        (() => {
          const home = optionalTrimmed(coordinator?.home_machine_id ?? null);
          return home === null || home === localMachineId;
        })();
      const authority = localIsHome ? ("home" as const) : ("coordinator" as const);
      const actionId = itemReassignActionId(itemId, nextVersion);
      const idempotencyKey = itemReassignActionKey(itemId, nextVersion);
      const payload = {
        itemId,
        assignmentVersion: nextVersion,
        fromBotId: item.bot_id,
        fromBotName: nameRows[0]?.from_bot_name ?? null,
        fromAssigneeKind: itemAssigneeKind,
        fromNumber: Number(item.number),
        toBotId,
        toChatId,
        toNumber,
        actorKind: input.actor.kind,
        note,
      };
      const payloadJson = canonicalizeJson(payload);
      yield* sql`
        INSERT INTO bot_outbox_actions (
          action_id, idempotency_key, target_environment_id, target_thread_id,
          command_type, payload_json, payload_digest, item_id, bot_id, bot_epoch,
          authority, status, created_at, updated_at
        ) VALUES (
          ${actionId},
          ${idempotencyKey},
          ${targetEnvironmentId},
          NULL,
          ${BOT_ITEM_REASSIGN_NOTIFY_COMMAND_TYPE},
          ${payloadJson},
          ${sha256Canonical(payload)},
          ${itemId},
          ${toBotId},
          ${targetEpoch},
          ${authority},
          'pending',
          ${nowIso},
          ${nowIso}
        )
      `;
      enqueuedActionId = actionId;
    }
  }

  const updatedRow = yield* requireItemRowWithSql(sql, itemId);
  const handoff = yield* resolveItemHandoffStatusWithSql(
    sql,
    itemId,
    nextAssigneeKind,
    nextVersion,
  );
  const enriched = yield* enrichBotItemRowWithSql(sql, updatedRow, { includeEvents: true });
  const outcome: BotItemReassignOutcome = {
    item: enriched,
    event,
    unchanged: false,
    replayed: false,
    handoffStatus: handoff.status,
    handoffError: handoff.error,
    enqueuedActionId,
  };

  // 10. Complete idempotency ledger record.
  if (clientRequestId !== null) {
    yield* storeReassignRequestCompleted(sql, {
      callerNamespace,
      clientRequestId,
      payloadDigest,
      itemId,
      result: outcome,
      nowIso,
    });
  }
  return outcome;
});

const targetBotIdForTransfer = (item: BotItemSqlRow): string => item.bot_id;

export const reassignItem = Effect.fn("BotItemReassignment.reassignItem")(function* (
  input: ReassignItemWithSqlInput,
): Effect.fn.Return<
  BotItemReassignOutcome,
  | BotNotFoundError
  | BotConflictError
  | BotIdempotencyConflictError
  | BotValidationError
  | BotItemVersionConflictError
  | BotItemReassignmentRejectedError
  | SqlError.SqlError,
  SqlClient.SqlClient
> {
  const sql = yield* SqlClient.SqlClient;
  return yield* reassignItemWithSql(sql, input);
});

// Keep parseJsonObject referenced for downstream callers/tests without widening the public API.
export const parseItemJsonObject = parseJsonObject;
