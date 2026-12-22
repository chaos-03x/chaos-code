/**
 * Local connector host service for Telegram and Feishu / Lark accounts.
 *
 * Persists account state, event dedup, polling cursors, and outbound intent ledgers in bots.sqlite.
 * Reference model: Orca local connectors at commit fd496e64a (MIT).
 */
// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local connector account ids; ids are not replay seeds or credentials.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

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
} from "./LocalConnectorContracts.ts";
import {
  normalizeLarkEvent,
  type LarkConnectorTransport,
  type LarkNormalizationOptions,
} from "./LarkConnectorAdapter.ts";
import {
  TelegramConnectorAdapter,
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

const rowToAccount = (row: AccountRow): ConnectorAccountRecord => ({
  accountId: row.account_id,
  botId: row.bot_id,
  platform: asPlatform(row.platform),
  externalAccountId: row.external_account_id,
  displayName: row.display_name,
  status: asAccountStatus(row.status),
  config: parseJsonRecord(row.config_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  revokedAt: row.revoked_at,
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
});

const readOptionalString = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined => {
  const value = config[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

const readOptionalStringArray = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): ReadonlyArray<string> | undefined => {
  const value = config[key];
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === "string");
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
): ConnectorIngestResult =>
  ({
    disposition: "accepted",
    eventKey,
    message,
    route,
    botWorkCreated,
  }) as unknown as ConnectorIngestResult;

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

const loadAccount = (sql: SqlClient.SqlClient, accountId: string) =>
  sql<AccountRow>`
    SELECT account_id, bot_id, platform, external_account_id, display_name, status,
           config_json, created_at, updated_at, revoked_at
    FROM connector_accounts
    WHERE account_id = ${accountId}
    LIMIT 1
  `.pipe(Effect.map((rows) => (rows[0] === undefined ? undefined : rowToAccount(rows[0]))));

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

const ingestEventInTransaction = Effect.fn("LocalConnectorHostService.ingestEventInTransaction")(
  function* (
    sql: SqlClient.SqlClient,
    account: ConnectorAccountRecord,
    event: ConnectorInboundEvent,
    pairingCodeMatched: boolean,
    nowIso: string,
  ) {
    const eventKey = connectorEventKey(event);
    const existingRows = yield* sql<InboundRow>`
    SELECT message_json, route_json
    FROM bot_connector_inbound_events
    WHERE platform = ${event.platform}
      AND account_id = ${event.accountId}
      AND event_id = ${event.eventId}
    LIMIT 1
  `;
    const existing = existingRows[0];
    if (existing !== undefined) {
      return {
        disposition: "duplicate",
        eventKey,
        message: parseExternalMessageJson(existing.message_json),
        route: parseReplyRouteJson(existing.route_json),
        botWorkCreated: false,
      } satisfies ConnectorIngestResult;
    }

    const pairingCode = readOptionalString(account.config, "pairingCode");
    const ownerExternalId = readOptionalString(account.config, "ownerExternalId");
    if (pairingCode !== undefined && ownerExternalId === undefined) {
      if (!pairingCodeMatched) {
        return rejectedResult("rejected_unpaired", eventKey, "sender_not_paired");
      }
      const nextConfig: Record<string, unknown> = {
        ...account.config,
        ownerExternalId: event.sender.senderId,
      };
      delete nextConfig.pairingCode;
      yield* sql`
      UPDATE connector_accounts
      SET config_json = ${stringifyJson(nextConfig)}, updated_at = ${nowIso}
      WHERE account_id = ${account.accountId}
    `;
    } else if (!event.isAllowedSender) {
      return rejectedResult("rejected_unauthorized", eventKey, "sender_not_authorized");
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
    return acceptedResult(eventKey, message, route, false);
  },
);

const pickTelegramTransport = (
  options: LocalConnectorHostOptions,
  account: ConnectorAccountRecord,
): TelegramConnectorTransport | undefined =>
  typeof options.telegramTransport === "function"
    ? options.telegramTransport(account)
    : options.telegramTransport;

const pickLarkTransport = (
  options: LocalConnectorHostOptions,
  account: ConnectorAccountRecord,
): LarkConnectorTransport | undefined =>
  typeof options.larkTransport === "function"
    ? options.larkTransport(account)
    : options.larkTransport;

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
  readonly handleLarkEvent: (
    accountId: string,
    rawEnvelope: unknown,
  ) => Effect.Effect<ConnectorIngestResult, LocalConnectorHostError>;
  readonly sendReply: (
    input: SendConnectorReplyInput,
  ) => Effect.Effect<ConnectorOutboundAttemptResult, LocalConnectorHostError>;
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
      }) => Effect.Effect<boolean, LocalConnectorHostError>)
    | undefined;
  readonly sendTimeoutMs?: number | undefined;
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
): LocalConnectorHostShape => {
  const connectAccount: LocalConnectorHostShape["connectAccount"] = Effect.fn(
    "LocalConnectorHostService.connectAccount",
  )(function* (input) {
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
        const hasLiveTransport =
          input.platform === "telegram"
            ? pickTelegramTransport(options, provisionalAccount) !== undefined
            : pickLarkTransport(options, provisionalAccount) !== undefined;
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

  const dispatchAccepted = Effect.fn("LocalConnectorHostService.dispatchAccepted")(function* (
    account: ConnectorAccountRecord,
    result: ConnectorIngestResult,
  ) {
    if (result.disposition !== "accepted") return result;
    const dispatcher = options.dispatchInboundEvent;
    if (dispatcher === undefined) return result;
    const outcome = yield* Effect.exit(
      dispatcher({
        account,
        message: result.message,
        route: result.route,
      }),
    );
    if (Exit.isFailure(outcome)) {
      yield* Effect.logWarning("Connector inbound event dispatch failed", {
        accountId: account.accountId,
        eventKey: result.eventKey,
        cause: outcome.cause,
      });
      return result;
    }
    if (outcome.value !== true) return result;
    return acceptedResult(result.eventKey, result.message, result.route, true);
  });

  const pollTelegramOnce: LocalConnectorHostShape["pollTelegramOnce"] = Effect.fn(
    "LocalConnectorHostService.pollTelegramOnce",
  )(function* (accountId: string) {
    const account = yield* getAccount(accountId);
    if (account === undefined) {
      return yield* new LocalConnectorHostError({
        operation: "pollTelegramOnce",
        detail: `Account ${accountId} was not found.`,
      });
    }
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
    const transport = pickTelegramTransport(options, account);
    if (transport === undefined) {
      return yield* new LocalConnectorHostError({
        operation: "pollTelegramOnce",
        detail: `No Telegram transport injected for account ${accountId}.`,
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
    for (const update of pollResult.updates) {
      const event = update.event;
      if (event === undefined) continue;
      const result = yield* runTransaction(
        database,
        "pollTelegramOnce.ingest",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const freshAccount = yield* loadAccount(sql, accountId);
          if (freshAccount === undefined || freshAccount.status !== "paired") {
            return rejectedResult(
              "rejected_unpaired",
              connectorEventKey(event),
              "account_not_paired",
            );
          }
          return yield* ingestEventInTransaction(
            sql,
            freshAccount,
            event,
            update.pairingCodeMatched,
            nowIso,
          );
        }),
      );
      events.push(yield* dispatchAccepted(account, result));
    }
    let lastUpdateId = cursor;
    const maxUpdateId = pollResult.lastUpdateId;
    if (maxUpdateId !== undefined && (lastUpdateId === null || maxUpdateId > lastUpdateId)) {
      lastUpdateId = maxUpdateId;
      yield* runTransaction(
        database,
        "pollTelegramOnce.cursorWrite",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* writeCursorValue(sql, "telegram", accountId, maxUpdateId, nowIso);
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

  const handleLarkEvent: LocalConnectorHostShape["handleLarkEvent"] = Effect.fn(
    "LocalConnectorHostService.handleLarkEvent",
  )(function* (accountId: string, rawEnvelope: unknown) {
    const account = yield* getAccount(accountId);
    if (account === undefined || account.status !== "paired") {
      const normalized = normalizeLarkEvent(rawEnvelope, { accountId });
      const eventKey = connectorEventKey({
        platform: "lark",
        accountId,
        eventId: normalized?.eventId ?? "unknown",
      });
      return rejectedResult(
        "rejected_unpaired",
        eventKey,
        account === undefined ? "account_not_paired" : "account_inactive",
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
        const freshAccount = yield* loadAccount(sql, accountId);
        if (freshAccount === undefined || freshAccount.status !== "paired") {
          return rejectedResult(
            "rejected_unpaired",
            connectorEventKey(event),
            "account_not_paired",
          );
        }
        return yield* ingestEventInTransaction(
          sql,
          freshAccount,
          event,
          pairingCodeMatched,
          nowIso,
        );
      }),
    );
    return yield* dispatchAccepted(account, ingested);
  });

  const sendReply: LocalConnectorHostShape["sendReply"] = Effect.fn(
    "LocalConnectorHostService.sendReply",
  )(function* (input: SendConnectorReplyInput) {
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
    const intentId =
      input.intentId ?? `reply:${input.platform}:${input.accountId}:${input.inboundEventId}`;
    const preflight = yield* runTransaction(
      database,
      "sendReply.preflight",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = yield* currentNow();
        const account = yield* loadAccount(sql, input.accountId);
        if (account === undefined) {
          return yield* new LocalConnectorHostError({
            operation: "sendReply",
            detail: `Account ${input.accountId} was not found.`,
          });
        }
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
          record: rowToOutboundRecord(row),
          intentId,
          finalBody,
        } satisfies SendPreflight;
      }),
    );
    if (preflight.kind === "blocked") return preflight.result;

    const account = preflight.account;
    const origin = preflight.record.intent.origin;
    const platform = preflight.record.intent.platform;
    const bodyToSend = preflight.finalBody;
    const dispatch: (() => Promise<unknown>) | undefined =
      platform === "telegram"
        ? (() => {
            const transport = pickTelegramTransport(options, account);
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
            const transport = pickLarkTransport(options, account);
            if (transport === undefined) return undefined;
            return () =>
              transport.sendMessage({
                accountId: account.accountId,
                chatId: origin.chatId,
                messageId: origin.messageId,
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
    if (options.sendTimeoutMs !== undefined) {
      const timed = yield* Effect.timeoutOption(attempt, Duration.millis(options.sendTimeoutMs));
      succeeded = Option.isSome(timed) && Exit.isSuccess(timed.value);
    } else {
      succeeded = Exit.isSuccess(yield* attempt);
    }

    const updatedRow = yield* runTransaction(
      database,
      "sendReply.ack",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = yield* currentNow();
        if (succeeded) {
          const rows = yield* sql<OutboundRow>`
            UPDATE bot_connector_outbound_intents
            SET status = 'sent', acked_at = ${nowIso}, updated_at = ${nowIso}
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
    handleLarkEvent,
    sendReply,
    getOutboundRecord,
    listInboundEvents,
    getCursor,
  });
};

export const layerWithOptions = (
  options: LocalConnectorHostOptions = {},
): Layer.Layer<LocalConnectorHostService, never, BotPersistence.BotDatabase> =>
  Layer.effect(
    LocalConnectorHostService,
    Effect.gen(function* () {
      const database = yield* BotPersistence.BotDatabase;
      yield* database.transaction(initLocalConnectorHostSchema).pipe(Effect.orDie);
      return makeService(database, options);
    }),
  );

export const layer: Layer.Layer<LocalConnectorHostService, never, BotPersistence.BotDatabase> =
  layerWithOptions();
