// oxlint-disable effecttsgo/node-builtin-import -- deterministic offer ids hash the caller's stable request key.
import * as NodeCrypto from "node:crypto";

import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";
import { BotOfferConflictError, BotOfferNotFoundError } from "./BotOfferErrors.ts";

export const BOT_OFFER_LEDGER_NAMESPACE = "bots.offers";
export const BOT_OFFER_LEDGER_OPERATION = "bot.offers";
export const BOT_OFFER_CHANGE_RESOURCE_KIND = "bot_offer";

export const BotOfferRecordSchema = Schema.Struct({
  version: Schema.Literal(1),
  offerId: Schema.String,
  state: Schema.Literals(["open", "created", "dismissed"]),
  proposer: Schema.Struct({
    botId: Schema.String,
    botName: Schema.String,
    chatId: Schema.String,
    threadId: Schema.String,
    runId: Schema.NullOr(Schema.String),
  }),
  proposal: Schema.Struct({
    name: Schema.String,
    purpose: Schema.String,
    templateId: Schema.NullOr(Schema.String),
  }),
  destination: Schema.Struct({
    environmentId: Schema.String,
    label: Schema.String,
  }),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  createdBotId: Schema.NullOr(Schema.String),
  resolvedAt: Schema.NullOr(Schema.String),
  resolvedBy: Schema.NullOr(Schema.String),
});
export type BotOfferRecord = typeof BotOfferRecordSchema.Type;

const encodeOfferRecord = Schema.encodeSync(Schema.fromJsonString(BotOfferRecordSchema));
const decodeOfferRecord = Schema.decodeUnknownOption(Schema.fromJsonString(BotOfferRecordSchema));
const decodeUnknownJsonString = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

export interface BotOfferRequestRow {
  readonly caller_namespace: string;
  readonly operation: string;
  readonly client_request_id: string;
  readonly payload_digest: string;
  readonly status: string;
  readonly result_kind: string | null;
  readonly result_id: string | null;
  readonly result_json: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export const deriveBotOfferId = (input: {
  readonly botId: string;
  readonly chatId: string;
  readonly clientRequestId: string;
}): string => {
  const digest = NodeCrypto.createHash("sha256")
    .update(`bots.offer.v1\0${input.botId}\0${input.chatId}\0${input.clientRequestId}`, "utf8")
    .digest("hex");
  return `bot-offer:${digest.slice(0, 32)}`;
};

export const botOfferPayloadDigest = (input: {
  readonly botId: string;
  readonly chatId: string;
  readonly name: string;
  readonly purpose: string;
  readonly templateId: string | null;
}): string =>
  canonicalJsonDigest({
    version: 1,
    botId: input.botId,
    chatId: input.chatId,
    name: input.name,
    purpose: input.purpose,
    templateId: input.templateId,
  });

export const encodeBotOfferRecord = (record: BotOfferRecord): string => encodeOfferRecord(record);

export const decodeBotOfferRecordJson = (
  raw: string | null,
): Effect.Effect<BotOfferRecord, BotRepository.BotRepositoryStorageError> => {
  if (raw === null) {
    return Effect.fail(
      new BotRepository.BotRepositoryStorageError({
        operation: "decodeBotOffer",
        cause: new Error("Bot offer row has no result_json."),
      }),
    );
  }
  const decoded = decodeOfferRecord(raw);
  if (Option.isNone(decoded)) {
    return Effect.fail(
      new BotRepository.BotRepositoryStorageError({
        operation: "decodeBotOffer",
        cause: new Error("Bot offer row has an invalid result_json."),
      }),
    );
  }
  return Effect.succeed(decoded.value);
};

export const readBotOfferRowWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  offerId: string,
) {
  const rows = yield* sql<BotOfferRequestRow>`
    SELECT
      caller_namespace, operation, client_request_id, payload_digest, status,
      result_kind, result_id, result_json, created_at, updated_at
    FROM bot_requests
    WHERE caller_namespace = ${BOT_OFFER_LEDGER_NAMESPACE}
      AND operation = ${BOT_OFFER_LEDGER_OPERATION}
      AND client_request_id = ${offerId}
    LIMIT 1
  `;
  return rows[0] ?? null;
});

export const requireBotOfferRowWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  offerId: string,
) {
  const row = yield* readBotOfferRowWithSql(sql, offerId);
  if (row === null) return yield* new BotOfferNotFoundError({ offerId });
  const record = yield* decodeBotOfferRecordJson(row.result_json);
  return { row, record };
});

export const insertBotOfferWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly offerId: string;
    readonly payloadDigest: string;
    readonly record: BotOfferRecord;
    readonly nowIso: string;
  },
) {
  const resultJson = encodeBotOfferRecord(input.record);
  const inserted = yield* sql<{ readonly client_request_id: string }>`
    INSERT INTO bot_requests (
      caller_namespace, operation, client_request_id, payload_digest, status,
      result_kind, result_id, result_json, created_at, updated_at
    ) VALUES (
      ${BOT_OFFER_LEDGER_NAMESPACE},
      ${BOT_OFFER_LEDGER_OPERATION},
      ${input.offerId},
      ${input.payloadDigest},
      'in_progress',
      'bot_offer',
      ${input.offerId},
      ${resultJson},
      ${input.nowIso},
      ${input.nowIso}
    )
    ON CONFLICT (caller_namespace, operation, client_request_id) DO NOTHING
    RETURNING client_request_id
  `;
  if (inserted.length > 0) {
    return { kind: "inserted" as const, record: input.record };
  }
  const existing = yield* requireBotOfferRowWithSql(sql, input.offerId);
  return { kind: "existing" as const, row: existing.row, record: existing.record };
});

export const updateOpenBotOfferWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly previousResultJson: string;
    readonly record: BotOfferRecord;
    readonly nextStatus: "completed" | "failed";
    readonly nowIso: string;
  },
) {
  const resultJson = encodeBotOfferRecord(input.record);
  const updated = yield* sql<{ readonly client_request_id: string }>`
    UPDATE bot_requests
    SET
      status = ${input.nextStatus},
      result_kind = 'bot_offer',
      result_id = ${input.record.offerId},
      result_json = ${resultJson},
      updated_at = ${input.nowIso}
    WHERE caller_namespace = ${BOT_OFFER_LEDGER_NAMESPACE}
      AND operation = ${BOT_OFFER_LEDGER_OPERATION}
      AND client_request_id = ${input.record.offerId}
      AND result_json = ${input.previousResultJson}
      AND status = 'in_progress'
    RETURNING client_request_id
  `;
  if (updated.length === 0) {
    return yield* new BotOfferConflictError({
      offerId: input.record.offerId,
      code: "offer_changed_concurrently",
    });
  }
});

const tableExistsWithSql = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

export const appendBotOfferChangeWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly offerId: string;
    readonly botId: string;
    readonly version: number;
    readonly createdAt: string;
  },
) {
  if (!(yield* tableExistsWithSql(sql, "bot_changes"))) return;
  yield* sql`
    INSERT INTO bot_changes (
      resource_kind, resource_id, bot_id, version, deleted, created_at
    ) VALUES (
      ${BOT_OFFER_CHANGE_RESOURCE_KIND},
      ${input.offerId},
      ${input.botId},
      ${input.version},
      0,
      ${input.createdAt}
    )
  `;
});

export const nameTakenWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  name: string,
) {
  const rows = yield* sql<{ readonly bot_id: string }>`
    SELECT bot_id
    FROM bots
    WHERE lower(trim(name)) = lower(trim(${name}))
    LIMIT 1
  `;
  return rows[0]?.bot_id ?? null;
});

export const botExistsWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  botId: string,
) {
  const rows = yield* sql<{ readonly bot_id: string }>`
    SELECT bot_id FROM bots WHERE bot_id = ${botId} LIMIT 1
  `;
  return rows.length > 0;
});

interface CustomTemplateRow {
  readonly template_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly category: string | null;
  readonly mascot: string | null;
  readonly template_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export const readCustomTemplateRecordWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  templateId: string,
): Effect.fn.Return<
  BotRepository.CustomTemplateRecord | null,
  SqlError.SqlError | BotRepository.BotRepositoryStorageError
> {
  const rows = yield* sql<CustomTemplateRow>`
    SELECT
      template_id, name, description, category, mascot, template_json, created_at, updated_at
    FROM custom_templates
    WHERE template_id = ${templateId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) return null;
  const decoded = decodeUnknownJsonString(row.template_json);
  const template = Option.getOrElse(decoded, () => null);
  return {
    templateId: row.template_id,
    name: row.name,
    description: row.description,
    category: row.category,
    mascot: row.mascot,
    template,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  } satisfies BotRepository.CustomTemplateRecord;
});

export type BotOfferStorageError =
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | SqlError.SqlError;
