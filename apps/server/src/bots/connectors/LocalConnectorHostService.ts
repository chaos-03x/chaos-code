/**
 * Local connector host service for Telegram and Feishu / Lark accounts.
 *
 * Persists account state, event dedup, polling cursors, and outbound intent ledgers in bots.sqlite.
 * Reference model: Orca local connectors at commit fd496e64a (MIT).
 */
// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local connector account ids; ids are not replay seeds or credentials.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import { BotMaintenanceGate, type BotMaintenanceGateShape } from "../core/BotMaintenanceGate.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import {
  ConnectorExternalMessage,
  ConnectorOriginTopic,
  ConnectorReplyRoute,
  connectorEventKey,
  sanitizeExternalText,
  type ConnectorAttachment,
  type ConnectorIngestResult,
  type ConnectorInboundEvent,
  type ConnectorOutboundAttemptReason,
  type ConnectorOutboundAttemptResult,
  type ConnectorOutboundIntent,
  type ConnectorOutboundRecord,
  type ConnectorOutboundStatus,
  type ConnectorPlatform,
  type ConnectorNativeRun,
  type ConnectorRunOutcomeReplyInput,
  type ConnectorRunOutcomeReplyResult,
  type ConnectorRunOutcomeReplyStatus,
} from "./LocalConnectorContracts.ts";
import {
  normalizeLarkEvent,
  createHttpLarkTransport,
  verifyLarkWebhookEnvelope,
  verifyLarkWebhookSignature,
  type LarkConnectorTransport,
  type LarkNormalizationOptions,
  type LarkWebhookSignatureReason,
} from "./LarkConnectorAdapter.ts";
import {
  TelegramConnectorAdapter,
  createHttpTelegramTransport,
  type TelegramConnectorTransport,
  type TelegramNormalizationOptions,
} from "./TelegramConnectorAdapter.ts";

export class LocalConnectorHostError extends Schema.TaggedError<LocalConnectorHostError>()(
  "LocalConnectorHostError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Local connector host ${this.operation} failed: ${this.detail}`;
  }
}

const isLocalConnectorHostError = Schema.is(LocalConnectorHostError);

export type ConnectorAccountStatus = "paired" | "revoked" | "error" | "configured" | "disconnected";

export interface ConnectorAccountRecord {
  readonly accountId: string;
  readonly botId: string;
  readonly platform: ConnectorPlatform;
  readonly externalAccountId: string;
  readonly displayName: string | null;
  readonly status: ConnectorAccountStatus;
  readonly config: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revokedAt: string | null;
}

export interface ConnectConnectorAccountInput {
  readonly accountId?: string | undefined;
  readonly botId: string;
  readonly platform: ConnectorPlatform;
  readonly externalAccountId: string;
  readonly displayName?: string | undefined;
  readonly config?: Readonly<Record<string, unknown>> | undefined;
  readonly pairingCode?: string | undefined;
  readonly ownerExternalId?: string | undefined;
  readonly allowedSenderIds?: ReadonlyArray<string> | undefined;
  readonly botUsername?: string | undefined;
  readonly botOpenId?: string | undefined;
}

/** What a dispatcher reports after it tried to turn an inbound event into bot work. */
export interface ConnectorDispatchOutcome {
  /** True only when bot work was actually created for the event. */
  readonly dispatched: boolean;
  readonly reason?: string | undefined;
  /**
   * Marks a refusal as temporary (bot paused, coordinator switch, maintenance), so the
   * connector keeps the message queued for a retry instead of consuming it. The host cannot
   * tell a pause from a permanent refusal, so only the dispatcher can say.
   */
  readonly retryable?: boolean | undefined;
  /** Answer text the connector host sends back to the origin topic, when there is one. */
  readonly replyText?: string | undefined;
  /** The native run an async dispatcher started; reply settlement arrives later. */
  readonly nativeRun?: ConnectorNativeRun | undefined;
}

export interface ConnectorBackgroundTickResult {
  readonly accountsPolled: number;
  readonly accountsSkipped: number;
  readonly accountsFailed: number;
  readonly eventsAccepted: number;
  readonly eventsDispatched: number;
}

export interface IngestLarkWebhookInput {
  readonly accountId: string;
  readonly payload: unknown;
  readonly verificationToken?: string | undefined;
  /** Exact callback bytes; falls back to `JSON.stringify(payload)` when the caller has none. */
  readonly rawBody?: string | undefined;
  /** Feishu signature headers, required when the account has a `signingSecret`. */
  readonly signatureHeaders?:
    | {
        readonly timestamp?: string | undefined;
        readonly nonce?: string | undefined;
        readonly signature?: string | undefined;
      }
    | undefined;
}

export type LarkWebhookIngestResult =
  | { readonly kind: "challenge"; readonly challenge: string; readonly botWorkCreated: false }
  | {
      readonly kind: "event";
      readonly ingest: ConnectorIngestResult;
      readonly botWorkCreated: boolean;
    }
  | {
      readonly kind: "rejected";
      readonly eventKey: string;
      readonly reason: string;
      readonly botWorkCreated: false;
    };

/** Callback sets with an unverifiable signature; transports answer them with HTTP 401. */
const LARK_SIGNATURE_REJECTION_REASONS: Readonly<Record<LarkWebhookSignatureReason, string>> = {
  missing_signature: "signature_missing",
  invalid_signature: "signature_invalid",
  stale_timestamp: "signature_stale",
  replayed_nonce: "signature_replayed",
};

export const isLarkSignatureRejectionReason = (reason: string): boolean =>
  reason.startsWith("signature_");

export interface ListConnectorAccountsFilter {
  readonly botId?: string | undefined;
  readonly platform?: ConnectorPlatform | undefined;
  readonly activeOnly?: boolean | undefined;
}

export interface TelegramPollOnceResult {
  readonly accountId: string;
  readonly attempted: boolean;
  readonly rawUpdateCount: number;
  readonly events: ReadonlyArray<ConnectorIngestResult>;
  readonly lastUpdateId: number | null;
  readonly nextOffset: number | undefined;
}

export interface SendConnectorReplyInput {
  readonly inboundEventId: string;
  readonly platform: ConnectorPlatform;
  readonly accountId: string;
  readonly body: string;
  readonly requiresOwnerApprovalUrl?: string | undefined;
  readonly intentId?: string | undefined;
}

export interface ListInboundEventsFilter {
  readonly platform?: ConnectorPlatform | undefined;
  readonly accountId?: string | undefined;
}

export const OWNER_APPROVAL_NOTICE_HEADING = "Owner approval required";

export const buildOwnerApprovalNotice = (approvalUrl: string): string =>
  `${OWNER_APPROVAL_NOTICE_HEADING}. Open the authenticated T3 approval page to review this request: ${approvalUrl}\nReplying in this chat cannot approve it.`;

const LOCAL_CONNECTOR_HOST_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS bot_connector_inbound_events (
    platform TEXT NOT NULL,
    account_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    message_json TEXT NOT NULL,
    route_json TEXT NOT NULL,
    received_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    dispatch_status TEXT,
    PRIMARY KEY (platform, account_id, event_id)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_connector_inbound_events_account_idx
    ON bot_connector_inbound_events (account_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS bot_connector_outbound_intents (
    intent_id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    account_id TEXT NOT NULL,
    inbound_event_id TEXT NOT NULL,
    origin_json TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'frozen_unknown', 'failed')),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TEXT,
    acked_at TEXT,
    frozen_at TEXT,
    requires_owner_approval_url TEXT,
    external_message_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bot_connector_outbound_intents_inbound_idx
    ON bot_connector_outbound_intents (platform, account_id, inbound_event_id)`,
  `CREATE TABLE IF NOT EXISTS bot_connector_cursors (
    platform TEXT NOT NULL,
    account_id TEXT NOT NULL,
    cursor_key TEXT NOT NULL,
    cursor_value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (platform, account_id, cursor_key)
  )`,
] as const;

export const initLocalConnectorHostSchema: Effect.Effect<
  void,
  SqlError.SqlError,
  SqlClient.SqlClient
> = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const statement of LOCAL_CONNECTOR_HOST_SCHEMA) {
    yield* sql.unsafe(statement);
  }
  // Stores created before deferred dispatch shipped carry the older inbound row shape.
  const inboundColumns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bot_connector_inbound_events"})
  `;
  if (!inboundColumns.some((column) => column.name === "dispatch_status")) {
    yield* sql`ALTER TABLE bot_connector_inbound_events ADD COLUMN dispatch_status TEXT`;
  }
  // The platform's own id for a sent reply is the only receipt a later crash can be checked
  // against, so stores created before it existed gain the column instead of dropping the fact.
  const outboundColumns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${"bot_connector_outbound_intents"})
  `;
  if (!outboundColumns.some((column) => column.name === "external_message_id")) {
    yield* sql`ALTER TABLE bot_connector_outbound_intents ADD COLUMN external_message_id TEXT`;
  }
});

interface AccountRow {
  readonly account_id: string;
  readonly bot_id: string;
  readonly platform: string;
  readonly external_account_id: string;
  readonly display_name: string | null;
  readonly status: string;
  readonly config_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly revoked_at: string | null;
}

interface InboundRow {
  readonly message_json: string;
  readonly route_json: string;
}

interface InboundDispatchRow extends InboundRow {
  readonly dispatch_status: string | null;
}

interface OutboundRow {
  readonly intent_id: string;
  readonly platform: string;
  readonly account_id: string;
  readonly inbound_event_id: string;
  readonly origin_json: string;
  readonly body: string;
  readonly status: string;
  readonly attempt_count: number;
  readonly last_attempt_at: string | null;
  readonly acked_at: string | null;
  readonly frozen_at: string | null;
  readonly requires_owner_approval_url: string | null;
  readonly external_message_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CursorRow {
  readonly cursor_value: string;
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const parseJsonUnknown = (value: string): unknown => JSON.parse(value) as unknown;
const stringifyJson = (value: unknown): string => JSON.stringify(value) ?? "null";

const parseJsonRecord = (value: string): Readonly<Record<string, unknown>> =>
  asRecord(parseJsonUnknown(value)) ?? {};

const decodeExternalMessage = Schema.decodeUnknownSync(ConnectorExternalMessage);
const decodeReplyRoute = Schema.decodeUnknownSync(ConnectorReplyRoute);
const decodeOriginTopic = Schema.decodeUnknownSync(ConnectorOriginTopic);

const parseExternalMessageJson = (value: string): ConnectorExternalMessage =>
  decodeExternalMessage(parseJsonUnknown(value));

const parseReplyRouteJson = (value: string): ConnectorReplyRoute =>
  decodeReplyRoute(parseJsonUnknown(value));

const parseOriginJson = (value: string): ConnectorOriginTopic =>
  decodeOriginTopic(parseJsonUnknown(value));

const asPlatform = (value: string): ConnectorPlatform => {
  if (value === "telegram" || value === "lark") return value;
  throw new Error(`Unknown connector platform: ${value}`);
};

const asAccountStatus = (value: string): ConnectorAccountStatus => {
  if (
    value === "paired" ||
    value === "revoked" ||
    value === "error" ||
    value === "configured" ||
    value === "disconnected"
  ) {
    return value;
  }
  throw new Error(`Unknown connector account status: ${value}`);
};

const asOutboundStatus = (value: string): ConnectorOutboundStatus => {
  if (value === "pending" || value === "sent" || value === "frozen_unknown" || value === "failed") {
    return value;
  }
  throw new Error(`Unknown connector outbound status: ${value}`);
};

const CONNECTOR_CREDENTIAL_CONFIG_KEYS = [
  "botToken",
  "appSecret",
  "tenantAccessToken",
  "verificationToken",
  "signingSecret",
  "secretRef",
] as const;

/** Account views never carry connector credentials; transports read them from the raw config. */
const redactConnectorConfig = (
  config: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => {
  let redacted: Record<string, unknown> | undefined;
  for (const key of CONNECTOR_CREDENTIAL_CONFIG_KEYS) {
    if (!(key in config)) continue;
    redacted ??= { ...config };
    delete redacted[key];
  }
  return redacted ?? config;
};

const rowToAccount = (row: AccountRow): ConnectorAccountRecord => ({
  accountId: row.account_id,
  botId: row.bot_id,
  platform: asPlatform(row.platform),
  externalAccountId: row.external_account_id,
  displayName: row.display_name,
  status: asAccountStatus(row.status),
  config: redactConnectorConfig(parseJsonRecord(row.config_json)),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  revokedAt: row.revoked_at,
});

/** The account plus its unredacted config, for transports that must reach the platform. */
interface ConnectorAccountEntry {
  readonly account: ConnectorAccountRecord;
  readonly rawConfig: Readonly<Record<string, unknown>>;
}

const rowToAccountEntry = (row: AccountRow): ConnectorAccountEntry => ({
  account: rowToAccount(row),
  rawConfig: parseJsonRecord(row.config_json),
});

const rowToOutboundIntent = (row: OutboundRow): ConnectorOutboundIntent => ({
  intentId: row.intent_id,
  platform: asPlatform(row.platform),
  accountId: row.account_id,
  origin: parseOriginJson(row.origin_json),
  body: row.body,
  status: asOutboundStatus(row.status),
});

const rowToOutboundRecord = (row: OutboundRow): ConnectorOutboundRecord => ({
  intent: rowToOutboundIntent(row),
  attemptCount: row.attempt_count,
  ...(row.last_attempt_at !== null ? { lastAttemptAt: row.last_attempt_at } : {}),
  ...(row.acked_at !== null ? { ackedAt: row.acked_at } : {}),
  ...(row.frozen_at !== null ? { frozenAt: row.frozen_at } : {}),
  // The platform's own id for a reply that reached it. Its presence is the receipt a restart or a
  // later duplicate check reads instead of re-sending.
  ...(row.external_message_id !== null ? { externalMessageId: row.external_message_id } : {}),
});

const readOptionalString = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined => {
  const value = config[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const readOptionalStringArray = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): ReadonlyArray<string> | undefined => {
  const value = config[key];
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === "string");
};

interface TelegramHttpCredentials {
  readonly botToken: string;
  readonly apiBaseUrl?: string | undefined;
}

const telegramHttpCredentials = (
  config: Readonly<Record<string, unknown>>,
): TelegramHttpCredentials | undefined => {
  const botToken = readOptionalString(config, "botToken");
  if (botToken === undefined) return undefined;
  const apiBaseUrl = readOptionalString(config, "apiBaseUrl");
  return { botToken, ...(apiBaseUrl !== undefined ? { apiBaseUrl } : {}) };
};

interface LarkHttpCredentials {
  readonly appId: string;
  readonly appSecret: string;
  readonly apiBaseUrl?: string | undefined;
}

const larkHttpCredentials = (
  config: Readonly<Record<string, unknown>>,
): LarkHttpCredentials | undefined => {
  const appId = readOptionalString(config, "appId");
  const appSecret = readOptionalString(config, "appSecret");
  if (appId === undefined || appSecret === undefined) return undefined;
  const apiBaseUrl = readOptionalString(config, "apiBaseUrl");
  return { appId, appSecret, ...(apiBaseUrl !== undefined ? { apiBaseUrl } : {}) };
};

const telegramNormalizationOptions = (
  account: ConnectorAccountRecord,
): TelegramNormalizationOptions => {
  const botUsername = readOptionalString(account.config, "botUsername");
  const botUserId = readOptionalString(account.config, "botUserId");
  const ownerSenderId = readOptionalString(account.config, "ownerExternalId");
  const allowedSenderIds = readOptionalStringArray(account.config, "allowedSenderIds");
  const pairingCode = readOptionalString(account.config, "pairingCode");
  return {
    accountId: account.accountId,
    ...(botUsername !== undefined ? { botUsername } : {}),
    ...(botUserId !== undefined ? { botUserId } : {}),
    ...(ownerSenderId !== undefined ? { ownerSenderId } : {}),
    ...(allowedSenderIds !== undefined ? { allowedSenderIds } : {}),
    ...(pairingCode !== undefined ? { pairingCode } : {}),
  };
};

const larkNormalizationOptions = (account: ConnectorAccountRecord): LarkNormalizationOptions => {
  const botOpenId = readOptionalString(account.config, "botOpenId");
  const ownerSenderId = readOptionalString(account.config, "ownerExternalId");
  const allowedSenderIds = readOptionalStringArray(account.config, "allowedSenderIds");
  const pairingCode = readOptionalString(account.config, "pairingCode");
  return {
    accountId: account.accountId,
    ...(botOpenId !== undefined ? { botOpenId } : {}),
    ...(ownerSenderId !== undefined ? { ownerSenderId } : {}),
    ...(allowedSenderIds !== undefined ? { allowedSenderIds } : {}),
    ...(pairingCode !== undefined ? { pairingCode } : {}),
  };
};

const rejectedResult = (
  disposition: "rejected_unauthorized" | "rejected_unpaired",
  eventKey: string,
  reason: string,
): ConnectorIngestResult => ({
  disposition,
  eventKey,
  reason,
  botWorkCreated: false,
});

const acceptedResult = (
  eventKey: string,
  message: ConnectorExternalMessage,
  route: ConnectorReplyRoute,
  botWorkCreated: boolean,
): ConnectorIngestResult => ({
  disposition: "accepted",
  eventKey,
  message,
  route,
  botWorkCreated,
});

const currentNow = Effect.fn("LocalConnectorHostService.now")(function* () {
  return DateTime.formatIso(yield* DateTime.now);
});

const runTransaction = <A, E>(
  database: BotPersistence.BotDatabase["Service"],
  operation: string,
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
): Effect.Effect<A, LocalConnectorHostError> =>
  database.transaction(effect).pipe(
    Effect.provideService(BotPersistence.BotDatabase, database),
    Effect.mapError((cause) =>
      isLocalConnectorHostError(cause)
        ? cause
        : new LocalConnectorHostError({
            operation,
            detail: "SQLite transaction failed.",
            cause,
          }),
    ),
  );

const loadAccountEntry = (
  sql: SqlClient.SqlClient,
  accountId: string,
): Effect.Effect<ConnectorAccountEntry | undefined, SqlError.SqlError> =>
  sql<AccountRow>`
    SELECT account_id, bot_id, platform, external_account_id, display_name, status,
           config_json, created_at, updated_at, revoked_at
    FROM connector_accounts
    WHERE account_id = ${accountId}
    LIMIT 1
  `.pipe(Effect.map((rows) => (rows[0] === undefined ? undefined : rowToAccountEntry(rows[0]))));

const loadAccount = (
  sql: SqlClient.SqlClient,
  accountId: string,
): Effect.Effect<ConnectorAccountRecord | undefined, SqlError.SqlError> =>
  loadAccountEntry(sql, accountId).pipe(Effect.map((entry) => entry?.account));

const loadCursorValue = (
  sql: SqlClient.SqlClient,
  platform: ConnectorPlatform,
  accountId: string,
): Effect.Effect<number | null, SqlError.SqlError> =>
  sql<CursorRow>`
    SELECT cursor_value
    FROM bot_connector_cursors
    WHERE platform = ${platform} AND account_id = ${accountId} AND cursor_key = 'last_update_id'
    LIMIT 1
  `.pipe(
    Effect.map((rows) => {
      const row = rows[0];
      if (row === undefined) return null;
      const parsed = Number(row.cursor_value);
      return Number.isFinite(parsed) ? parsed : null;
    }),
  );

const writeCursorValue = (
  sql: SqlClient.SqlClient,
  platform: ConnectorPlatform,
  accountId: string,
  value: number,
  nowIso: string,
): Effect.Effect<void, SqlError.SqlError> =>
  sql`
    INSERT INTO bot_connector_cursors (platform, account_id, cursor_key, cursor_value, updated_at)
    VALUES (${platform}, ${accountId}, 'last_update_id', ${String(value)}, ${nowIso})
    ON CONFLICT(platform, account_id, cursor_key) DO UPDATE SET
      cursor_value = excluded.cursor_value,
      updated_at = excluded.updated_at
  `;

interface SendPreflightDispatch {
  readonly kind: "dispatch";
  readonly account: ConnectorAccountRecord;
  readonly rawConfig: Readonly<Record<string, unknown>>;
  readonly record: ConnectorOutboundRecord;
  readonly intentId: string;
  readonly finalBody: string;
}

interface SendPreflightBlocked {
  readonly kind: "blocked";
  readonly result: ConnectorOutboundAttemptResult;
}

type SendPreflight = SendPreflightDispatch | SendPreflightBlocked;

const blockedResult = (
  record: ConnectorOutboundRecord,
  reason: ConnectorOutboundAttemptReason,
): ConnectorOutboundAttemptResult => ({
  intent: record.intent,
  dispatched: false,
  reason,
});

/**
 * The platform's own id for a delivered reply, when its transport reports one: Lark's message id,
 * Telegram's `message_id`. Anything else leaves the intent `sent` under its own stable uuid, which
 * is all the evidence a restart can honour.
 */
const readExternalMessageId = (sent: unknown): string | null => {
  if (typeof sent !== "object" || sent === null) return null;
  const record = sent as { readonly externalMessageId?: unknown; readonly messageId?: unknown };
  const value =
    typeof record.externalMessageId === "string" && record.externalMessageId.trim().length > 0
      ? record.externalMessageId
      : typeof record.messageId === "string" && record.messageId.trim().length > 0
        ? record.messageId
        : null;
  return value === null ? null : value.trim();
};

const buildExternalMessage = (
  event: ConnectorInboundEvent,
): {
  readonly message: ConnectorExternalMessage;
  readonly route: ConnectorReplyRoute;
  readonly eventKey: string;
} => {
  const origin: ConnectorOriginTopic = { ...event.origin };
  const attachments: ReadonlyArray<ConnectorAttachment> = event.attachments.map((attachment) => ({
    ...attachment,
  }));
  const message: ConnectorExternalMessage = {
    kind: "external_message",
    trust: "untrusted_external_data",
    canMutateBotConfig: false,
    eventId: event.eventId,
    platform: event.platform,
    accountId: event.accountId,
    sender: { ...event.sender },
    origin: { ...origin },
    text: sanitizeExternalText(event.text),
    attachments,
    receivedAt: event.receivedAt,
  };
  const route: ConnectorReplyRoute = {
    inboundEventId: event.eventId,
    platform: event.platform,
    accountId: event.accountId,
    origin: { ...origin },
  };
  return { message, route, eventKey: connectorEventKey(event) };
};

/** Per-inbound-row delivery state. Absent means the row predates deferred dispatch. */
type DispatchStatus =
  | "dispatched"
  | "declined"
  | "deferred"
  | "replied"
  | "reply_pending"
  | "reply_unknown"
  | "reply_failed"
  | "completed_quiet"
  | "run_failed";

const DISPATCH_STATUSES: ReadonlySet<string> = new Set([
  "dispatched",
  "declined",
  "deferred",
  "replied",
  "reply_pending",
  "reply_unknown",
  "reply_failed",
  "completed_quiet",
  "run_failed",
]);

const parseDispatchStatus = (value: string | null): DispatchStatus | undefined =>
  value !== null && DISPATCH_STATUSES.has(value) ? (value as DispatchStatus) : undefined;

interface IngestOutcome {
  readonly result: ConnectorIngestResult;
  readonly dispatchStatus: DispatchStatus | undefined;
}

interface DispatchAcceptedOutcome {
  readonly result: ConnectorIngestResult;
  /** True when a retryable refusal kept the event unconsumed for a later poll. */
  readonly deferred: boolean;
}

type InboundMessageIngest = Extract<
  ConnectorIngestResult,
  { readonly disposition: "accepted" | "duplicate" }
>;

const isInboundMessageIngest = (result: ConnectorIngestResult): result is InboundMessageIngest =>
  result.disposition === "accepted" || result.disposition === "duplicate";

const ingestEventInTransaction = Effect.fn("LocalConnectorHostService.ingestEventInTransaction")(
  function* (
    sql: SqlClient.SqlClient,
    account: ConnectorAccountRecord,
    rawConfig: Readonly<Record<string, unknown>>,
    event: ConnectorInboundEvent,
    pairingCodeMatched: boolean,
    nowIso: string,
  ) {
    const eventKey = connectorEventKey(event);
    const existingRows = yield* sql<InboundDispatchRow>`
    SELECT message_json, route_json, dispatch_status
    FROM bot_connector_inbound_events
    WHERE platform = ${event.platform}
      AND account_id = ${event.accountId}
      AND event_id = ${event.eventId}
    LIMIT 1
  `;
    const existing = existingRows[0];
    if (existing !== undefined) {
      return {
        result: {
          disposition: "duplicate",
          eventKey,
          message: parseExternalMessageJson(existing.message_json),
          route: parseReplyRouteJson(existing.route_json),
          botWorkCreated: false,
        } satisfies ConnectorIngestResult,
        dispatchStatus: parseDispatchStatus(existing.dispatch_status),
      } satisfies IngestOutcome;
    }

    const pairingCode = readOptionalString(rawConfig, "pairingCode");
    const ownerExternalId = readOptionalString(rawConfig, "ownerExternalId");
    if (pairingCode !== undefined && ownerExternalId === undefined) {
      if (!pairingCodeMatched) {
        return {
          result: rejectedResult("rejected_unpaired", eventKey, "sender_not_paired"),
          dispatchStatus: undefined,
        } satisfies IngestOutcome;
      }
      // Pairing rewrites the stored config, so it must spread the unredacted copy or the
      // account's transport credentials would disappear.
      const nextConfig: Record<string, unknown> = {
        ...rawConfig,
        ownerExternalId: event.sender.senderId,
      };
      delete nextConfig.pairingCode;
      yield* sql`
      UPDATE connector_accounts
      SET config_json = ${stringifyJson(nextConfig)}, updated_at = ${nowIso}
      WHERE account_id = ${account.accountId}
    `;
    } else if (!event.isAllowedSender) {
      return {
        result: rejectedResult("rejected_unauthorized", eventKey, "sender_not_authorized"),
        dispatchStatus: undefined,
      } satisfies IngestOutcome;
    }

    const { message, route } = buildExternalMessage(event);
    yield* sql`
    INSERT INTO bot_connector_inbound_events (
      platform, account_id, event_id, event_key, message_json, route_json,
      received_at, created_at
    ) VALUES (
      ${event.platform}, ${event.accountId}, ${event.eventId}, ${eventKey},
      ${stringifyJson(message)}, ${stringifyJson(route)}, ${event.receivedAt}, ${nowIso}
    )
  `;
    return {
      result: acceptedResult(eventKey, message, route, false),
      dispatchStatus: undefined,
    } satisfies IngestOutcome;
  },
);

export interface LocalConnectorHostShape {
  readonly connectAccount: (
    input: ConnectConnectorAccountInput,
  ) => Effect.Effect<ConnectorAccountRecord, LocalConnectorHostError>;
  readonly disconnectAccount: (
    accountId: string,
  ) => Effect.Effect<ConnectorAccountRecord, LocalConnectorHostError>;
  readonly revokeAccount: (
    accountId: string,
  ) => Effect.Effect<ConnectorAccountRecord, LocalConnectorHostError>;
  readonly listAccounts: (
    filter?: ListConnectorAccountsFilter,
  ) => Effect.Effect<ReadonlyArray<ConnectorAccountRecord>, LocalConnectorHostError>;
  readonly getAccount: (
    accountId: string,
  ) => Effect.Effect<ConnectorAccountRecord | undefined, LocalConnectorHostError>;
  readonly pollTelegramOnce: (
    accountId: string,
  ) => Effect.Effect<TelegramPollOnceResult, LocalConnectorHostError>;
  /** Polls every Telegram account with a live transport, isolating failures per account. */
  readonly runConnectorBackgroundTick: () => Effect.Effect<
    ConnectorBackgroundTickResult,
    LocalConnectorHostError
  >;
  readonly handleLarkEvent: (
    accountId: string,
    rawEnvelope: unknown,
  ) => Effect.Effect<ConnectorIngestResult, LocalConnectorHostError>;
  /** Verifies and ingests a Lark callback: a URL challenge, or a verified event. */
  readonly ingestLarkWebhook: (
    input: IngestLarkWebhookInput,
  ) => Effect.Effect<LarkWebhookIngestResult, LocalConnectorHostError>;
  readonly sendReply: (
    input: SendConnectorReplyInput,
  ) => Effect.Effect<ConnectorOutboundAttemptResult, LocalConnectorHostError>;
  /** Delivers or settles a bot run's async reply for one inbound event, updating its status. */
  readonly handleBotRunOutcomeReply: (
    input: ConnectorRunOutcomeReplyInput,
  ) => Effect.Effect<ConnectorRunOutcomeReplyResult, LocalConnectorHostError>;
  readonly getOutboundRecord: (
    intentId: string,
  ) => Effect.Effect<ConnectorOutboundRecord | undefined, LocalConnectorHostError>;
  readonly listInboundEvents: (
    filter?: ListInboundEventsFilter,
  ) => Effect.Effect<ReadonlyArray<ConnectorAcceptedInboundRecord>, LocalConnectorHostError>;
  readonly getCursor: (
    platform: ConnectorPlatform,
    accountId: string,
  ) => Effect.Effect<number | undefined, LocalConnectorHostError>;
}

export interface ConnectorAcceptedInboundRecord {
  readonly message: ConnectorExternalMessage;
  readonly route: ConnectorReplyRoute;
}

export interface LocalConnectorHostOptions {
  readonly telegramTransport?:
    | TelegramConnectorTransport
    | ((account: ConnectorAccountRecord) => TelegramConnectorTransport | undefined)
    | undefined;
  readonly larkTransport?:
    | LarkConnectorTransport
    | ((account: ConnectorAccountRecord) => LarkConnectorTransport | undefined)
    | undefined;
  readonly dispatchInboundEvent?:
    | ((input: {
        readonly account: ConnectorAccountRecord;
        readonly message: ConnectorExternalMessage;
        readonly route: ConnectorReplyRoute;
      }) => Effect.Effect<ConnectorDispatchOutcome, LocalConnectorHostError>)
    | undefined;
  readonly sendTimeoutMs?: number | undefined;
  /**
   * Optional maintenance gate; the layer also picks up the ambient `BotMaintenanceGate`
   * service, and this option exists for callers that build the service by hand.
   */
  readonly maintenanceGate?: BotMaintenanceGateShape | undefined;
}

export class LocalConnectorHostService extends Context.Service<
  LocalConnectorHostService,
  LocalConnectorHostShape
>()("t3/bots/connectors/LocalConnectorHostService") {}

const newConnectorAccountId = (platform: ConnectorPlatform): string =>
  `connector-${platform}-${NodeCrypto.randomUUID()}`;

const makeService = (
  database: BotPersistence.BotDatabase["Service"],
  options: LocalConnectorHostOptions,
  maintenanceGateAtMake: Option.Option<BotMaintenanceGateShape>,
): LocalConnectorHostShape => {
  // Lark keeps its tenant token inside the transport, so one transport per account is reused
  // until its stored credentials change.
  const larkTransports = new Map<
    string,
    { readonly credentials: LarkHttpCredentials; readonly transport: LarkConnectorTransport }
  >();

  // Feishu retries callbacks; a verified nonce is remembered once so a replay cannot dispatch
  // the same event twice. Bounded and pruned by `verifyLarkWebhookSignature`.
  const larkSeenNonces = new Map<string, number>();

  // A maintenance restore swaps the whole bot store, so connector writes fail fast instead of
  // racing it. Captured at construction and re-resolved per call for standalone harnesses.
  const maintenanceGateOption = (): Effect.Effect<Option.Option<BotMaintenanceGateShape>> =>
    options.maintenanceGate !== undefined
      ? Effect.succeedSome(options.maintenanceGate)
      : Option.isSome(maintenanceGateAtMake)
        ? Effect.succeed(maintenanceGateAtMake)
        : Effect.serviceOption(BotMaintenanceGate);

  const withMaintenanceWrite = Effect.fn("LocalConnectorHostService.withMaintenanceWrite")(
    function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
      const gate = yield* maintenanceGateOption();
      if (Option.isNone(gate)) return yield* effect;
      return yield* gate.value.runWrite(
        effect,
        () =>
          new LocalConnectorHostError({
            operation: "maintenanceGate",
            detail:
              "maintenance_restore_in_progress: bot database maintenance restore is in progress; retry after restore completes.",
          }),
      );
    },
  );

  const resolveTelegramTransport = (
    account: ConnectorAccountRecord,
    rawConfig: Readonly<Record<string, unknown>>,
  ): TelegramConnectorTransport | undefined => {
    const injected =
      typeof options.telegramTransport === "function"
        ? options.telegramTransport(account)
        : options.telegramTransport;
    if (injected !== undefined) return injected;
    const credentials = telegramHttpCredentials(rawConfig);
    return credentials === undefined ? undefined : createHttpTelegramTransport(credentials);
  };

  const resolveLarkTransport = (
    account: ConnectorAccountRecord,
    rawConfig: Readonly<Record<string, unknown>>,
  ): LarkConnectorTransport | undefined => {
    const injected =
      typeof options.larkTransport === "function"
        ? options.larkTransport(account)
        : options.larkTransport;
    if (injected !== undefined) return injected;
    const credentials = larkHttpCredentials(rawConfig);
    if (credentials === undefined) return undefined;
    const cached = larkTransports.get(account.accountId);
    if (
      cached !== undefined &&
      cached.credentials.appId === credentials.appId &&
      cached.credentials.appSecret === credentials.appSecret &&
      cached.credentials.apiBaseUrl === credentials.apiBaseUrl
    ) {
      return cached.transport;
    }
    const transport = createHttpLarkTransport(credentials);
    if (account.accountId.length > 0) {
      larkTransports.set(account.accountId, { credentials, transport });
    }
    return transport;
  };

  const loadEntry = (accountId: string) =>
    runTransaction(
      database,
      "loadAccountEntry",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* loadAccountEntry(sql, accountId);
      }),
    );

  const connectAccount: LocalConnectorHostShape["connectAccount"] = Effect.fn(
    "LocalConnectorHostService.connectAccount",
  )(function* (input) {
    // Without a token every callback fails closed, so an account that could never receive one is
    // refused here instead of silently rejecting every event later.
    if (
      input.platform === "lark" &&
      readOptionalString(input.config ?? {}, "verificationToken") === undefined
    ) {
      return yield* new LocalConnectorHostError({
        operation: "connectAccount",
        detail: "Lark connectors require a non-empty verificationToken.",
      });
    }
    return yield* runTransaction(
      database,
      "connectAccount",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = yield* currentNow();
        const mergedConfig: Record<string, unknown> =
          input.config === undefined ? {} : { ...input.config };
        if (input.pairingCode !== undefined) mergedConfig.pairingCode = input.pairingCode;
        if (input.ownerExternalId !== undefined)
          mergedConfig.ownerExternalId = input.ownerExternalId;
        if (input.allowedSenderIds !== undefined) {
          mergedConfig.allowedSenderIds = [...input.allowedSenderIds];
        }
        if (input.botUsername !== undefined) mergedConfig.botUsername = input.botUsername;
        if (input.botOpenId !== undefined) mergedConfig.botOpenId = input.botOpenId;
        const provisionalAccount: ConnectorAccountRecord = {
          accountId: input.accountId ?? "",
          botId: input.botId,
          platform: input.platform,
          externalAccountId: input.externalAccountId,
          displayName: input.displayName ?? null,
          status: "configured",
          config: mergedConfig,
          createdAt: "",
          updatedAt: "",
          revokedAt: null,
        };
        // Transport constructors reject malformed credentials synchronously; keep that a typed
        // failure so a bad config never turns into a fiber defect.
        const hasLiveTransport = yield* Effect.try({
          try: () =>
            input.platform === "telegram"
              ? resolveTelegramTransport(provisionalAccount, mergedConfig) !== undefined
              : resolveLarkTransport(provisionalAccount, mergedConfig) !== undefined,
          catch: (cause) =>
            new LocalConnectorHostError({
              operation: "connectAccount",
              detail: `The ${input.platform === "telegram" ? "Telegram" : "Lark"} connector rejected the supplied credentials.`,
              cause,
            }),
        });
        const nextStatus: ConnectorAccountStatus = hasLiveTransport ? "paired" : "configured";

        const byIdRows =
          input.accountId === undefined
            ? []
            : yield* sql<AccountRow>`SELECT * FROM connector_accounts WHERE account_id = ${input.accountId} LIMIT 1`;
        let existing = byIdRows[0];
        if (existing !== undefined && existing.bot_id !== input.botId) {
          return yield* new LocalConnectorHostError({
            operation: "connectAccount",
            detail: `Account id ${existing.account_id} conflicts: it already belongs to bot ${existing.bot_id}.`,
          });
        }
        if (existing === undefined) {
          const byUnique = yield* sql<AccountRow>`
            SELECT * FROM connector_accounts
            WHERE bot_id = ${input.botId}
              AND platform = ${input.platform}
              AND external_account_id = ${input.externalAccountId}
            LIMIT 1
          `;
          existing = byUnique[0];
          if (
            existing !== undefined &&
            input.accountId !== undefined &&
            existing.account_id !== input.accountId
          ) {
            return yield* new LocalConnectorHostError({
              operation: "connectAccount",
              detail: `Account id ${input.accountId} conflicts with existing account ${existing.account_id}.`,
            });
          }
        }
        if (existing !== undefined) {
          const updated = yield* sql<AccountRow>`
            UPDATE connector_accounts
            SET bot_id = ${input.botId},
                platform = ${input.platform},
                external_account_id = ${input.externalAccountId},
                display_name = ${input.displayName ?? null},
                status = ${nextStatus},
                config_json = ${stringifyJson(mergedConfig)},
                updated_at = ${nowIso},
                revoked_at = NULL
            WHERE account_id = ${existing.account_id}
            RETURNING *
          `;
          const row = updated[0];
          if (row === undefined) {
            return yield* new LocalConnectorHostError({
              operation: "connectAccount",
              detail: `Failed to update account ${existing.account_id}.`,
            });
          }
          return rowToAccount(row);
        }
        const accountId = input.accountId ?? newConnectorAccountId(input.platform);
        const inserted = yield* sql<AccountRow>`
          INSERT INTO connector_accounts (
            account_id, bot_id, platform, external_account_id, display_name, status,
            config_json, created_at, updated_at, revoked_at
          ) VALUES (
            ${accountId}, ${input.botId}, ${input.platform}, ${input.externalAccountId},
            ${input.displayName ?? null}, ${nextStatus}, ${stringifyJson(mergedConfig)},
            ${nowIso}, ${nowIso}, NULL
          )
          RETURNING *
        `;
        const row = inserted[0];
        if (row === undefined) {
          return yield* new LocalConnectorHostError({
            operation: "connectAccount",
            detail: `Failed to persist account ${accountId}.`,
          });
        }
        return rowToAccount(row);
      }),
    );
  });

  const deactivateAccount = (
    operation: "disconnectAccount" | "revokeAccount",
    accountId: string,
  ): Effect.Effect<ConnectorAccountRecord, LocalConnectorHostError> =>
    runTransaction(
      database,
      operation,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = yield* currentNow();
        const updated = yield* sql<AccountRow>`
          UPDATE connector_accounts
          SET status = 'revoked',
              revoked_at = COALESCE(revoked_at, ${nowIso}),
              updated_at = ${nowIso}
          WHERE account_id = ${accountId}
          RETURNING *
        `;
        const row = updated[0];
        if (row === undefined) {
          return yield* new LocalConnectorHostError({
            operation,
            detail: `Account ${accountId} was not found.`,
          });
        }
        return rowToAccount(row);
      }),
    );

  const listAccounts: LocalConnectorHostShape["listAccounts"] = (filter = {}) =>
    runTransaction(
      database,
      "listAccounts",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const botId = filter.botId ?? "";
        const platform = filter.platform ?? "";
        const activeOnly = filter.activeOnly === true ? 1 : 0;
        const rows = yield* sql<AccountRow>`
          SELECT * FROM connector_accounts
          WHERE (${botId} = '' OR bot_id = ${botId})
            AND (${platform} = '' OR platform = ${platform})
            AND (${activeOnly} = 0 OR status = 'paired')
          ORDER BY created_at ASC, account_id ASC
        `;
        return rows.map(rowToAccount);
      }),
    );

  const getAccount: LocalConnectorHostShape["getAccount"] = (accountId) =>
    runTransaction(
      database,
      "getAccount",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* loadAccount(sql, accountId);
      }),
    );

  const persistDispatchStatus = (
    result: ConnectorIngestResult,
    status: DispatchStatus,
  ): Effect.Effect<void, LocalConnectorHostError> => {
    if (result.disposition !== "accepted" && result.disposition !== "duplicate") {
      return Effect.void;
    }
    return runTransaction(
      database,
      "dispatchAccepted.status",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          UPDATE bot_connector_inbound_events
          SET dispatch_status = ${status}
          WHERE platform = ${result.route.platform}
            AND account_id = ${result.route.accountId}
            AND event_id = ${result.message.eventId}
            AND (
              dispatch_status IS NULL
              OR dispatch_status NOT IN (
                'replied',
                'completed_quiet',
                'run_failed',
                'reply_failed',
                'reply_unknown'
              )
            )
        `;
      }),
    );
  };

  const dispatchAccepted = Effect.fn("LocalConnectorHostService.dispatchAccepted")(function* (
    account: ConnectorAccountRecord,
    ingest: IngestOutcome,
    holdDeferred: boolean,
  ) {
    const { result, dispatchStatus } = ingest;
    if (!isInboundMessageIngest(result)) {
      return { result, deferred: false } satisfies DispatchAcceptedOutcome;
    }
    const retryingDeferred = result.disposition === "duplicate" && dispatchStatus === "deferred";
    if (result.disposition === "duplicate" && !retryingDeferred) {
      return { result, deferred: false } satisfies DispatchAcceptedOutcome;
    }
    const withoutWork = (): ConnectorIngestResult =>
      result.disposition === "duplicate"
        ? result
        : acceptedResult(result.eventKey, result.message, result.route, false);
    const dispatcher = options.dispatchInboundEvent;
    if (dispatcher === undefined) return { result: withoutWork(), deferred: false };
    const outcome = yield* dispatcher({
      account,
      message: result.message,
      route: result.route,
    }).pipe(
      Effect.asSome,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Connector inbound event dispatch failed", {
              accountId: account.accountId,
              eventKey: result.eventKey,
              cause,
            }).pipe(Effect.as(Option.none<ConnectorDispatchOutcome>())),
      ),
    );
    if (Option.isNone(outcome)) {
      // The dispatcher crashed before it could say whether work started. Consuming the event
      // would confirm the connector cursor past a message that may never have reached the bot, so
      // keep it queued for the next poll when the transport can defer it.
      const deferred = holdDeferred;
      yield* persistDispatchStatus(result, deferred ? "deferred" : "declined");
      return { result: withoutWork(), deferred } satisfies DispatchAcceptedOutcome;
    }
    if (!outcome.value.dispatched) {
      const deferred = holdDeferred && outcome.value.retryable === true;
      yield* persistDispatchStatus(result, deferred ? "deferred" : "declined");
      if (deferred) {
        yield* Effect.logWarning(
          "Connector inbound event stays queued until the bot accepts work",
          {
            accountId: account.accountId,
            eventKey: result.eventKey,
            reason: outcome.value.reason,
          },
        );
      }
      return { result: withoutWork(), deferred } satisfies DispatchAcceptedOutcome;
    }
    yield* persistDispatchStatus(result, "dispatched");
    const replyText = outcome.value.replyText?.trim();
    if (replyText !== undefined && replyText.length > 0) {
      // The reply route is the inbound event's origin, so a duplicate event can never produce
      // a second outbound message: sendReply dedupes on the same event-derived intent id.
      const reply = yield* sendReply({
        inboundEventId: result.message.eventId,
        platform: result.route.platform,
        accountId: result.route.accountId,
        body: replyText,
      }).pipe(
        Effect.asSome,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Connector host could not deliver a bot reply", {
                accountId: account.accountId,
                eventKey: result.eventKey,
                cause,
              }).pipe(Effect.as(Option.none())),
        ),
      );
      if (Option.isSome(reply) && !reply.value.dispatched) {
        yield* Effect.logWarning("Connector bot reply was not sent", {
          accountId: account.accountId,
          eventKey: result.eventKey,
          reason: reply.value.reason,
        });
      }
    }
    return {
      result: acceptedResult(result.eventKey, result.message, result.route, true),
      deferred: false,
    } satisfies DispatchAcceptedOutcome;
  });

  const pollTelegramOnce: LocalConnectorHostShape["pollTelegramOnce"] = Effect.fn(
    "LocalConnectorHostService.pollTelegramOnce",
  )(function* (accountId: string) {
    const entry = yield* loadEntry(accountId);
    if (entry === undefined) {
      return yield* new LocalConnectorHostError({
        operation: "pollTelegramOnce",
        detail: `Account ${accountId} was not found.`,
      });
    }
    const account = entry.account;
    const cursor = yield* runTransaction(
      database,
      "pollTelegramOnce.cursor",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* loadCursorValue(sql, "telegram", accountId);
      }),
    );
    if (account.status !== "paired") {
      return {
        accountId,
        attempted: false,
        rawUpdateCount: 0,
        events: [],
        lastUpdateId: cursor,
        nextOffset: cursor === null ? undefined : cursor + 1,
      } satisfies TelegramPollOnceResult;
    }
    const transport = resolveTelegramTransport(account, entry.rawConfig);
    if (transport === undefined) {
      return yield* new LocalConnectorHostError({
        operation: "pollTelegramOnce",
        detail: `No Telegram transport is available for account ${accountId}.`,
      });
    }
    const nowIso = yield* currentNow();
    const adapter = new TelegramConnectorAdapter(transport, {
      ...telegramNormalizationOptions(account),
      receivedAt: nowIso,
    });
    const offset = cursor === null ? undefined : cursor + 1;
    const pollResult = yield* Effect.tryPromise({
      try: () =>
        adapter.pollOnce({
          ...(offset !== undefined ? { offset } : {}),
          receivedAt: nowIso,
        }),
      catch: (cause) =>
        new LocalConnectorHostError({
          operation: "pollTelegramOnce",
          detail: "Telegram transport pollUpdates failed.",
          cause,
        }),
    });
    const events: Array<ConnectorIngestResult> = [];
    let deferredUpdateId: number | undefined;
    for (const update of pollResult.updates) {
      const event = update.event;
      if (event === undefined) continue;
      const ingest = yield* runTransaction(
        database,
        "pollTelegramOnce.ingest",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const fresh = yield* loadAccountEntry(sql, accountId);
          if (fresh === undefined || fresh.account.status !== "paired") {
            return {
              result: rejectedResult(
                "rejected_unpaired",
                connectorEventKey(event),
                "account_not_paired",
              ),
              dispatchStatus: undefined,
            } satisfies IngestOutcome;
          }
          return yield* ingestEventInTransaction(
            sql,
            fresh.account,
            fresh.rawConfig,
            event,
            update.pairingCodeMatched,
            nowIso,
          );
        }),
      );
      const dispatch = yield* dispatchAccepted(account, ingest, true);
      events.push(dispatch.result);
      if (dispatch.deferred) {
        deferredUpdateId =
          deferredUpdateId === undefined
            ? update.updateId
            : Math.min(deferredUpdateId, update.updateId);
      }
    }
    let lastUpdateId = cursor;
    const maxUpdateId = pollResult.lastUpdateId;
    // A retryable refusal keeps the update in Telegram's queue: stop the cursor one update
    // short of it so the next poll redelivers it instead of confirming it as consumed.
    const confirmedUpdateId =
      maxUpdateId === undefined
        ? undefined
        : deferredUpdateId === undefined
          ? maxUpdateId
          : Math.min(maxUpdateId, deferredUpdateId - 1);
    if (
      confirmedUpdateId !== undefined &&
      (lastUpdateId === null || confirmedUpdateId > lastUpdateId)
    ) {
      lastUpdateId = confirmedUpdateId;
      yield* runTransaction(
        database,
        "pollTelegramOnce.cursorWrite",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* writeCursorValue(sql, "telegram", accountId, confirmedUpdateId, nowIso);
        }),
      );
    }
    return {
      accountId,
      attempted: true,
      rawUpdateCount: pollResult.updates.length,
      events,
      lastUpdateId,
      nextOffset: lastUpdateId === null ? undefined : lastUpdateId + 1,
    } satisfies TelegramPollOnceResult;
  });

  const runConnectorBackgroundTick: LocalConnectorHostShape["runConnectorBackgroundTick"] =
    Effect.fn("LocalConnectorHostService.runConnectorBackgroundTick")(function* () {
      const accounts = yield* listAccounts({ platform: "telegram" });
      if (options.dispatchInboundEvent === undefined) {
        // Polling would advance the cursor and mark events seen with nobody to handle them.
        return {
          accountsPolled: 0,
          accountsSkipped: accounts.length,
          accountsFailed: 0,
          eventsAccepted: 0,
          eventsDispatched: 0,
        };
      }
      let accountsPolled = 0;
      let accountsSkipped = 0;
      let accountsFailed = 0;
      let eventsAccepted = 0;
      let eventsDispatched = 0;
      for (const listed of accounts) {
        const entry = yield* loadEntry(listed.accountId);
        if (
          entry === undefined ||
          (entry.account.status !== "paired" && entry.account.status !== "configured")
        ) {
          accountsSkipped += 1;
          continue;
        }
        const transport = resolveTelegramTransport(entry.account, entry.rawConfig);
        if (transport === undefined) {
          accountsSkipped += 1;
          continue;
        }
        if (entry.account.status === "configured") {
          // Credentials can arrive after the account row was written; polling it is honest
          // only once a transport exists, so the row becomes paired at the same moment.
          yield* runTransaction(
            database,
            "runConnectorBackgroundTick.promote",
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const nowIso = yield* currentNow();
              yield* sql`
                UPDATE connector_accounts
                SET status = 'paired', updated_at = ${nowIso}
                WHERE account_id = ${entry.account.accountId} AND status = 'configured'
              `;
            }),
          );
        }
        accountsPolled += 1;
        const outcome = yield* pollTelegramOnce(entry.account.accountId).pipe(Effect.exit);
        if (Exit.isFailure(outcome)) {
          accountsFailed += 1;
          yield* Effect.logWarning("Connector host could not poll a Telegram account", {
            accountId: entry.account.accountId,
            cause: outcome.cause,
          });
          continue;
        }
        for (const event of outcome.value.events) {
          if (event.disposition !== "accepted") continue;
          eventsAccepted += 1;
          if (event.botWorkCreated) eventsDispatched += 1;
        }
      }
      return { accountsPolled, accountsSkipped, accountsFailed, eventsAccepted, eventsDispatched };
    });

  const handleLarkEvent: LocalConnectorHostShape["handleLarkEvent"] = Effect.fn(
    "LocalConnectorHostService.handleLarkEvent",
  )(function* (accountId: string, rawEnvelope: unknown) {
    return yield* withMaintenanceWrite(
      Effect.gen(function* () {
        const entry = yield* loadEntry(accountId);
        const account = entry?.account;
        if (entry === undefined || account === undefined || account.status !== "paired") {
          const normalized = normalizeLarkEvent(rawEnvelope, { accountId });
          const eventKey = connectorEventKey({
            platform: "lark",
            accountId,
            eventId: normalized?.eventId ?? "unknown",
          });
          return rejectedResult(
            "rejected_unpaired",
            eventKey,
            entry === undefined ? "account_not_paired" : "account_inactive",
          );
        }
        const nowIso = yield* currentNow();
        const normalized = normalizeLarkEvent(rawEnvelope, {
          ...larkNormalizationOptions(account),
          receivedAt: nowIso,
        });
        if (normalized === undefined) {
          return rejectedResult(
            "rejected_unauthorized",
            connectorEventKey({ platform: "lark", accountId, eventId: "invalid" }),
            "invalid_lark_event",
          );
        }
        if (normalized.event === undefined) {
          return rejectedResult(
            "rejected_unauthorized",
            connectorEventKey({ platform: "lark", accountId, eventId: normalized.eventId }),
            normalized.ignoredReason ?? "ignored_lark_event",
          );
        }
        const event = normalized.event;
        const pairingCodeMatched = normalized.pairingCodeMatched;
        const ingested = yield* runTransaction(
          database,
          "handleLarkEvent.ingest",
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const fresh = yield* loadAccountEntry(sql, accountId);
            if (fresh === undefined || fresh.account.status !== "paired") {
              return {
                result: rejectedResult(
                  "rejected_unpaired",
                  connectorEventKey(event),
                  "account_not_paired",
                ),
                dispatchStatus: undefined,
              } satisfies IngestOutcome;
            }
            return yield* ingestEventInTransaction(
              sql,
              fresh.account,
              fresh.rawConfig,
              event,
              pairingCodeMatched,
              nowIso,
            );
          }),
        );
        // Lark delivers events by webhook, so a refusal has no queue to re-read later.
        return (yield* dispatchAccepted(account, ingested, false)).result;
      }),
    );
  });

  const ingestLarkWebhook: LocalConnectorHostShape["ingestLarkWebhook"] = Effect.fn(
    "LocalConnectorHostService.ingestLarkWebhook",
  )(function* (input: IngestLarkWebhookInput) {
    const rejectedWebhook = (reason: string): LarkWebhookIngestResult => ({
      kind: "rejected",
      eventKey: connectorEventKey({
        platform: "lark",
        accountId: input.accountId,
        eventId: "unverified",
      }),
      reason,
      botWorkCreated: false,
    });
    return yield* withMaintenanceWrite(
      Effect.gen(function* () {
        const entry = yield* loadEntry(input.accountId);
        if (entry === undefined) {
          // An unknown account must not be able to probe or echo a URL challenge.
          return yield* new LocalConnectorHostError({
            operation: "ingestLarkWebhook",
            detail: `Account ${input.accountId} was not found.`,
          });
        }
        const configuredToken = readOptionalString(entry.rawConfig, "verificationToken");
        const callerToken =
          typeof input.verificationToken === "string" && input.verificationToken.trim().length > 0
            ? input.verificationToken.trim()
            : undefined;
        // A configured token always wins: a caller can never weaken or skip verification.
        const expectedToken = configuredToken ?? callerToken;
        if (expectedToken === undefined) {
          // Fail closed before echoing a challenge or dispatching anything.
          return rejectedWebhook("verification_token_mismatch");
        }
        const verification = verifyLarkWebhookEnvelope(input.payload, {
          verificationToken: expectedToken,
        });
        if (verification.kind === "rejected") {
          return rejectedWebhook(verification.reason);
        }
        const signingSecret = readOptionalString(entry.rawConfig, "signingSecret");
        // Feishu's one-time URL challenge may arrive unsigned; it is already authenticated by the
        // verification token and only echoes the challenge back. Every event callback must carry
        // a valid signature once a signing secret is configured.
        const signatureHeaders = input.signatureHeaders;
        const hasSignature = (signatureHeaders?.signature ?? "").trim().length > 0;
        if (signingSecret !== undefined && (verification.kind !== "challenge" || hasSignature)) {
          const signature = verifyLarkWebhookSignature({
            rawBody: input.rawBody ?? stringifyJson(input.payload),
            signingSecret,
            timestamp: signatureHeaders?.timestamp,
            nonce: signatureHeaders?.nonce,
            signature: signatureHeaders?.signature,
            nowMs: DateTime.toEpochMillis(yield* DateTime.now),
            seenNonces: larkSeenNonces,
          });
          if (!signature.ok) {
            return rejectedWebhook(LARK_SIGNATURE_REJECTION_REASONS[signature.reason]);
          }
        }
        if (verification.kind === "challenge") {
          return {
            kind: "challenge",
            challenge: verification.challenge,
            botWorkCreated: false,
          } satisfies LarkWebhookIngestResult;
        }
        const ingest = yield* handleLarkEvent(input.accountId, verification.envelope);
        return {
          kind: "event",
          ingest,
          botWorkCreated: ingest.botWorkCreated,
        } satisfies LarkWebhookIngestResult;
      }),
    );
  });

  const sendReplyUnlocked = Effect.fn("LocalConnectorHostService.sendReply")(function* (
    input: SendConnectorReplyInput,
  ) {
    if (input.body.trim().length === 0) {
      return yield* new LocalConnectorHostError({
        operation: "sendReply",
        detail: "Reply body must not be empty.",
      });
    }
    let finalBody = input.body;
    if (input.requiresOwnerApprovalUrl !== undefined) {
      const approvalUrl = input.requiresOwnerApprovalUrl.trim();
      if (!/^https?:\/\/[^\s]+$/i.test(approvalUrl)) {
        return yield* new LocalConnectorHostError({
          operation: "sendReply",
          detail: "Owner approval URL must be an http(s) URL.",
        });
      }
      finalBody = `${input.body}\n\n${buildOwnerApprovalNotice(approvalUrl)}`;
    }
    const intentId = replyIntentIdOf(input);
    const preflight = yield* runTransaction(
      database,
      "sendReply.preflight",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = yield* currentNow();
        const entry = yield* loadAccountEntry(sql, input.accountId);
        if (entry === undefined) {
          return yield* new LocalConnectorHostError({
            operation: "sendReply",
            detail: `Account ${input.accountId} was not found.`,
          });
        }
        const account = entry.account;
        if (account.platform !== input.platform) {
          return yield* new LocalConnectorHostError({
            operation: "sendReply",
            detail: `Account ${input.accountId} belongs to ${account.platform}, not ${input.platform}.`,
          });
        }
        if (account.status !== "paired") {
          return yield* new LocalConnectorHostError({
            operation: "sendReply",
            detail: `Account ${input.accountId} is not paired.`,
          });
        }
        const inboundRows = yield* sql<InboundRow>`
          SELECT message_json, route_json
          FROM bot_connector_inbound_events
          WHERE platform = ${input.platform}
            AND account_id = ${input.accountId}
            AND event_id = ${input.inboundEventId}
          LIMIT 1
        `;
        const inbound = inboundRows[0];
        if (inbound === undefined) {
          return yield* new LocalConnectorHostError({
            operation: "sendReply",
            detail: `No inbound event ${input.inboundEventId} for ${input.platform} account ${input.accountId}.`,
          });
        }
        const route = parseReplyRouteJson(inbound.route_json);
        const existingRows = yield* sql<OutboundRow>`
          SELECT * FROM bot_connector_outbound_intents WHERE intent_id = ${intentId} LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined) {
          const status = asOutboundStatus(existing.status);
          if (status === "pending" && existing.attempt_count === 0) {
            const updated = yield* sql<OutboundRow>`
              UPDATE bot_connector_outbound_intents
              SET attempt_count = 1, last_attempt_at = ${nowIso}, updated_at = ${nowIso}
              WHERE intent_id = ${intentId} AND status = 'pending'
              RETURNING *
            `;
            const row = updated[0];
            if (row === undefined) {
              return yield* new LocalConnectorHostError({
                operation: "sendReply",
                detail: `Outbound intent ${intentId} disappeared.`,
              });
            }
            return {
              kind: "dispatch",
              account,
              rawConfig: entry.rawConfig,
              record: rowToOutboundRecord(row),
              intentId,
              finalBody,
            } satisfies SendPreflight;
          }
          if (status === "pending") {
            const updated = yield* sql<OutboundRow>`
              UPDATE bot_connector_outbound_intents
              SET status = 'frozen_unknown',
                  frozen_at = COALESCE(frozen_at, ${nowIso}),
                  updated_at = ${nowIso}
              WHERE intent_id = ${intentId} AND status = 'pending'
              RETURNING *
            `;
            const row = updated[0] ?? existing;
            return {
              kind: "blocked",
              result: blockedResult(rowToOutboundRecord(row), "frozen_unknown"),
            } satisfies SendPreflight;
          }
          const record = rowToOutboundRecord(existing);
          if (status === "sent") {
            return {
              kind: "blocked",
              result: blockedResult(record, "already_sent"),
            } satisfies SendPreflight;
          }
          if (status === "frozen_unknown") {
            return {
              kind: "blocked",
              result: blockedResult(record, "frozen_unknown"),
            } satisfies SendPreflight;
          }
          return {
            kind: "blocked",
            result: blockedResult(record, "failed_terminal"),
          } satisfies SendPreflight;
        }
        const inserted = yield* sql<OutboundRow>`
          INSERT INTO bot_connector_outbound_intents (
            intent_id, platform, account_id, inbound_event_id, origin_json, body,
            status, attempt_count, last_attempt_at, requires_owner_approval_url,
            created_at, updated_at
          ) VALUES (
            ${intentId}, ${input.platform}, ${input.accountId}, ${input.inboundEventId},
            ${stringifyJson(route.origin)}, ${finalBody}, 'pending', 1, ${nowIso},
            ${input.requiresOwnerApprovalUrl ?? null}, ${nowIso}, ${nowIso}
          )
          RETURNING *
        `;
        const row = inserted[0];
        if (row === undefined) {
          return yield* new LocalConnectorHostError({
            operation: "sendReply",
            detail: `Failed to persist outbound intent ${intentId}.`,
          });
        }
        return {
          kind: "dispatch",
          account,
          rawConfig: entry.rawConfig,
          record: rowToOutboundRecord(row),
          intentId,
          finalBody,
        } satisfies SendPreflight;
      }),
    );
    if (preflight.kind === "blocked") return preflight.result;

    const account = preflight.account;
    const rawConfig = preflight.rawConfig;
    const origin = preflight.record.intent.origin;
    const platform = preflight.record.intent.platform;
    const bodyToSend = preflight.finalBody;
    const dispatch: (() => Promise<unknown>) | undefined =
      platform === "telegram"
        ? (() => {
            const transport = resolveTelegramTransport(account, rawConfig);
            if (transport === undefined) return undefined;
            return () =>
              transport.sendMessage({
                accountId: account.accountId,
                chatId: origin.chatId,
                replyToMessageId: origin.messageId,
                ...(origin.topicId !== undefined ? { topicId: origin.topicId } : {}),
                ...(origin.threadId !== undefined ? { threadId: origin.threadId } : {}),
                text: bodyToSend,
              });
          })()
        : (() => {
            const transport = resolveLarkTransport(account, rawConfig);
            if (transport === undefined) return undefined;
            return () =>
              transport.sendMessage({
                accountId: account.accountId,
                chatId: origin.chatId,
                messageId: origin.messageId,
                replyToMessageId: origin.messageId,
                ...(origin.rootId !== undefined ? { rootId: origin.rootId } : {}),
                ...(origin.threadId !== undefined ? { threadId: origin.threadId } : {}),
                ...(origin.topicId !== undefined ? { topicId: origin.topicId } : {}),
                text: bodyToSend,
                uuid: intentId,
              });
          })();

    if (dispatch === undefined) {
      const failed = yield* runTransaction(
        database,
        "sendReply.transportMissing",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = yield* currentNow();
          const rows = yield* sql<OutboundRow>`
            UPDATE bot_connector_outbound_intents
            SET status = 'failed', updated_at = ${nowIso}
            WHERE intent_id = ${intentId} AND status = 'pending'
            RETURNING *
          `;
          return rows[0];
        }),
      );
      const row =
        failed ??
        (yield* runTransaction(
          database,
          "sendReply.record",
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<OutboundRow>`
              SELECT * FROM bot_connector_outbound_intents WHERE intent_id = ${intentId} LIMIT 1
            `;
            return rows[0];
          }),
        ));
      if (row === undefined) {
        return yield* new LocalConnectorHostError({
          operation: "sendReply",
          detail: `Outbound intent ${intentId} disappeared.`,
        });
      }
      return blockedResult(rowToOutboundRecord(row), "failed_terminal");
    }

    const attempt = Effect.exit(
      Effect.tryPromise({
        try: dispatch,
        catch: (cause) =>
          new LocalConnectorHostError({
            operation: "sendReply",
            detail: "Connector transport sendMessage failed.",
            cause,
          }),
      }),
    );
    let succeeded: boolean;
    let externalMessageId: string | null = null;
    if (options.sendTimeoutMs !== undefined) {
      const timed = yield* Effect.timeoutOption(attempt, Duration.millis(options.sendTimeoutMs));
      succeeded = Option.isSome(timed) && Exit.isSuccess(timed.value);
      if (Option.isSome(timed) && Exit.isSuccess(timed.value)) {
        externalMessageId = readExternalMessageId(timed.value);
      }
    } else {
      const completed = yield* attempt;
      succeeded = Exit.isSuccess(completed);
      if (Exit.isSuccess(completed)) externalMessageId = readExternalMessageId(completed.value);
    }

    const updatedRow = yield* runTransaction(
      database,
      "sendReply.ack",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = yield* currentNow();
        if (succeeded) {
          const storedId = externalMessageId;
          const rows = yield* sql<OutboundRow>`
            UPDATE bot_connector_outbound_intents
            SET
              status = 'sent',
              acked_at = ${nowIso},
              external_message_id = COALESCE(${storedId}, external_message_id),
              updated_at = ${nowIso}
            WHERE intent_id = ${intentId} AND status = 'pending'
            RETURNING *
          `;
          return rows[0];
        }
        const rows = yield* sql<OutboundRow>`
          UPDATE bot_connector_outbound_intents
          SET status = 'frozen_unknown', frozen_at = ${nowIso}, updated_at = ${nowIso}
          WHERE intent_id = ${intentId} AND status = 'pending'
          RETURNING *
        `;
        return rows[0];
      }),
    );
    const recordRow =
      updatedRow ??
      (yield* runTransaction(
        database,
        "sendReply.record",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<OutboundRow>`
            SELECT * FROM bot_connector_outbound_intents WHERE intent_id = ${intentId} LIMIT 1
          `;
          return rows[0];
        }),
      ));
    if (recordRow === undefined) {
      return yield* new LocalConnectorHostError({
        operation: "sendReply",
        detail: `Outbound intent ${intentId} disappeared.`,
      });
    }
    const updatedRecord = rowToOutboundRecord(recordRow);
    if (succeeded) {
      return {
        intent: updatedRecord.intent,
        dispatched: true,
        reason: "dispatched",
      } satisfies ConnectorOutboundAttemptResult;
    }
    const reason: ConnectorOutboundAttemptReason =
      updatedRecord.intent.status === "sent"
        ? "already_sent"
        : updatedRecord.intent.status === "failed"
          ? "failed_terminal"
          : "frozen_unknown";
    return {
      intent: updatedRecord.intent,
      dispatched: false,
      reason,
    } satisfies ConnectorOutboundAttemptResult;
  });

  // One in-flight reply per intent: a concurrent caller waits and sees the settled intent
  // instead of misreading a live pending attempt as frozen.
  const sendReplyLocks = new Map<string, Semaphore.Semaphore>();
  const replyIntentIdOf = (input: {
    readonly intentId?: string | undefined;
    readonly platform: string;
    readonly accountId: string;
    readonly inboundEventId: string;
  }) => input.intentId ?? `reply:${input.platform}:${input.accountId}:${input.inboundEventId}`;
  const withSendReplyLock = Effect.fn("LocalConnectorHostService.withSendReplyLock")(function* <
    A,
    E,
    R,
  >(intentId: string, effect: Effect.Effect<A, E, R>) {
    let lock = sendReplyLocks.get(intentId);
    if (lock === undefined) {
      const fresh = yield* Semaphore.make(1);
      const existing = sendReplyLocks.get(intentId);
      if (existing === undefined) {
        sendReplyLocks.set(intentId, fresh);
        lock = fresh;
      } else {
        lock = existing;
      }
    }
    return yield* lock.withPermits(1)(effect);
  });

  const sendReply: LocalConnectorHostShape["sendReply"] = (input) =>
    withSendReplyLock(replyIntentIdOf(input), withMaintenanceWrite(sendReplyUnlocked(input)));

  const updateInboundDispatchStatus = (
    platform: ConnectorPlatform,
    accountId: string,
    inboundEventId: string,
    status: DispatchStatus,
  ): Effect.Effect<void, LocalConnectorHostError> =>
    runTransaction(
      database,
      "handleBotRunOutcomeReply.status",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          UPDATE bot_connector_inbound_events
          SET dispatch_status = ${status}
          WHERE platform = ${platform}
            AND account_id = ${accountId}
            AND event_id = ${inboundEventId}
        `;
      }),
    );

  const replyStatusFor = (
    result: ConnectorOutboundAttemptResult,
  ): ConnectorRunOutcomeReplyStatus => {
    if (result.dispatched) return "replied";
    if (result.reason === "already_sent") return "replied";
    if (result.reason === "frozen_unknown") return "reply_unknown";
    if (result.reason === "failed_terminal") return "reply_failed";
    if (result.intent.status === "sent") return "replied";
    if (result.intent.status === "pending") return "reply_pending";
    if (result.intent.status === "frozen_unknown") return "reply_unknown";
    return "reply_failed";
  };

  const handleBotRunOutcomeReplyUnlocked = Effect.fn(
    "LocalConnectorHostService.handleBotRunOutcomeReply",
  )(function* (input: ConnectorRunOutcomeReplyInput) {
    if (input.failed === true) {
      yield* updateInboundDispatchStatus(
        input.platform,
        input.accountId,
        input.inboundEventId,
        "run_failed",
      );
      if (input.errorCode !== null && input.errorCode !== undefined) {
        yield* Effect.logWarning("Connector bot run failed before replying", {
          platform: input.platform,
          accountId: input.accountId,
          inboundEventId: input.inboundEventId,
          errorCode: input.errorCode,
        });
      }
      return {
        delivered: false,
        status: "run_failed",
      } satisfies ConnectorRunOutcomeReplyResult;
    }
    const finalText = input.finalText.trim();
    if (input.quiet || finalText.length === 0) {
      yield* updateInboundDispatchStatus(
        input.platform,
        input.accountId,
        input.inboundEventId,
        "completed_quiet",
      );
      return {
        delivered: false,
        status: "completed_quiet",
      } satisfies ConnectorRunOutcomeReplyResult;
    }
    const reply = yield* sendReply({
      platform: input.platform,
      accountId: input.accountId,
      inboundEventId: input.inboundEventId,
      body: finalText,
    });
    const status = replyStatusFor(reply);
    yield* updateInboundDispatchStatus(
      input.platform,
      input.accountId,
      input.inboundEventId,
      status,
    );
    return {
      delivered: status === "replied",
      status,
    } satisfies ConnectorRunOutcomeReplyResult;
  });

  const handleBotRunOutcomeReply: LocalConnectorHostShape["handleBotRunOutcomeReply"] = (input) =>
    withMaintenanceWrite(handleBotRunOutcomeReplyUnlocked(input));

  const getOutboundRecord: LocalConnectorHostShape["getOutboundRecord"] = (intentId) =>
    runTransaction(
      database,
      "getOutboundRecord",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<OutboundRow>`
          SELECT * FROM bot_connector_outbound_intents WHERE intent_id = ${intentId} LIMIT 1
        `;
        const row = rows[0];
        return row === undefined ? undefined : rowToOutboundRecord(row);
      }),
    );

  const listInboundEvents: LocalConnectorHostShape["listInboundEvents"] = (filter = {}) =>
    runTransaction(
      database,
      "listInboundEvents",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const platform = filter.platform ?? "";
        const accountId = filter.accountId ?? "";
        const rows = yield* sql<InboundRow>`
          SELECT message_json, route_json
          FROM bot_connector_inbound_events
          WHERE (${platform} = '' OR platform = ${platform})
            AND (${accountId} = '' OR account_id = ${accountId})
          ORDER BY created_at ASC, event_id ASC
        `;
        return rows.map((row) => ({
          message: parseExternalMessageJson(row.message_json),
          route: parseReplyRouteJson(row.route_json),
        }));
      }),
    );

  const getCursor: LocalConnectorHostShape["getCursor"] = (platform, accountId) =>
    runTransaction(
      database,
      "getCursor",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const value = yield* loadCursorValue(sql, platform, accountId);
        return value === null ? undefined : value;
      }),
    );

  const disconnectAccount: LocalConnectorHostShape["disconnectAccount"] = Effect.fn(
    "LocalConnectorHostService.disconnectAccount",
  )(function* (accountId: string) {
    return yield* deactivateAccount("disconnectAccount", accountId);
  });

  const revokeAccount: LocalConnectorHostShape["revokeAccount"] = Effect.fn(
    "LocalConnectorHostService.revokeAccount",
  )(function* (accountId: string) {
    return yield* deactivateAccount("revokeAccount", accountId);
  });

  return LocalConnectorHostService.of({
    connectAccount,
    disconnectAccount,
    revokeAccount,
    listAccounts,
    getAccount,
    pollTelegramOnce,
    runConnectorBackgroundTick,
    handleLarkEvent,
    ingestLarkWebhook,
    sendReply,
    handleBotRunOutcomeReply,
    getOutboundRecord,
    listInboundEvents,
    getCursor,
  });
};

/**
 * Builds the service without a layer, so a caller that already holds the bot database can add
 * a dispatcher of its own (the runtime's background tick does exactly that).
 */
export const makeLocalConnectorHost = Effect.fn("LocalConnectorHostService.make")(function* (
  database: BotPersistence.BotDatabase["Service"],
  options: LocalConnectorHostOptions = {},
) {
  yield* database.transaction(initLocalConnectorHostSchema).pipe(Effect.orDie);
  const maintenanceGateAtMake = yield* Effect.serviceOption(BotMaintenanceGate);
  return makeService(database, options, maintenanceGateAtMake);
});

export const layerWithOptions = (
  options: LocalConnectorHostOptions = {},
): Layer.Layer<LocalConnectorHostService, never, BotPersistence.BotDatabase> =>
  Layer.effect(
    LocalConnectorHostService,
    Effect.gen(function* () {
      const database = yield* BotPersistence.BotDatabase;
      return yield* makeLocalConnectorHost(database, options);
    }),
  );

export const layer: Layer.Layer<LocalConnectorHostService, never, BotPersistence.BotDatabase> =
  layerWithOptions();
