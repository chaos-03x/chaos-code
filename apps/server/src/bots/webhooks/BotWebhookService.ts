// oxlint-disable effecttsgo/node-builtin-import -- webhook tokens, HMAC signatures and digests need node:crypto timing-safe primitives.
import * as NodeCrypto from "node:crypto";

import type { BotWebhookView } from "@t3tools/contracts/bots";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as BotAutomationService from "../automations/BotAutomationService.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as BotRepository from "../store/BotRepository.ts";

export const BOT_WEBHOOK_HOOK_PREFIX = "bwh_";
/** Prompts keep at most this many raw webhook bytes; larger bodies are truncated with a marker. */
export const BOT_WEBHOOK_MAX_BODY_BYTES = 32 * 1024;
const BOT_WEBHOOK_RATE_LIMIT_PER_MINUTE = 60;
const BOT_WEBHOOK_RATE_WINDOW_MS = 60_000;
const PENDING_CLAIM_STALE_MS = 60_000;
const WEBHOOK_QUERY_MAX_CHARS = 2048;

const STRIPPED_HEADERS: ReadonlySet<string> = new Set([
  "cookie",
  "authorization",
  "proxy-authorization",
]);
const HMAC_SIGNATURE_HEADERS = [
  "x-chaos-signature-256",
  "x-hub-signature-256",
  "x-signature-256",
] as const;

export class BotWebhookStorageError extends Schema.TaggedError<BotWebhookStorageError>()(
  "BotWebhookStorageError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Bot webhook storage operation ${this.operation} failed.`;
  }
}

export type BotWebhookServiceError =
  | BotRepository.BotNotFoundError
  | BotRepository.BotConflictError
  | BotRepository.BotValidationError
  | BotRepository.BotRepositoryStorageError
  | BotWebhookStorageError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | SqlError.SqlError;

export interface BotWebhookTargetInput {
  readonly botId: string;
  readonly automationId: string;
}

export interface CreateBotWebhookInput extends BotWebhookTargetInput {
  readonly chatId?: string | null | undefined;
  readonly hmacSecret?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface UpdateBotWebhookSignatureInput extends BotWebhookTargetInput {
  readonly hmacEnabled: boolean;
  readonly hmacSecret?: string | undefined;
  readonly rotateSecret?: boolean | undefined;
}

export interface RebindBotWebhookChatInput extends BotWebhookTargetInput {
  /** Null follows the Bot's current open Home; otherwise a pinned open home/side chat id. */
  readonly chatId: string | null;
}

export interface BotWebhookMutationResult {
  readonly webhook: BotWebhookView;
  /** Present only when this call explicitly set or generated a new HMAC secret. */
  readonly hmacSecret?: string | undefined;
}

export interface BotWebhookDeliveryRequest {
  readonly hookId: string;
  readonly token: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly query?: string | undefined;
  readonly body: Uint8Array;
  readonly relayDeliveryId?: string | undefined;
  readonly receivedAt?: string | undefined;
}

export type BotWebhookDeliveryResult =
  | {
      readonly _tag: "accepted";
      readonly deliveryId: string;
      readonly outcome: "accepted" | "duplicate";
      readonly runId?: string | null | undefined;
    }
  | { readonly _tag: "not_found" }
  | { readonly _tag: "pending"; readonly retryAfterSeconds: number }
  | { readonly _tag: "rejected_signature" }
  | { readonly _tag: "disabled" }
  | { readonly _tag: "rate_limited" }
  | { readonly _tag: "expired" }
  | {
      readonly _tag: "target_chat_closed";
      readonly chatId: string;
      readonly runId: string | null;
    }
  | { readonly _tag: "error" };

interface BotWebhookRow {
  readonly hook_id: string;
  readonly bot_id: string;
  readonly automation_id: string;
  readonly chat_id: string | null;
  readonly token_hash: string;
  readonly token_ref: string;
  readonly hmac_enabled: number;
  readonly hmac_secret_ref: string | null;
  readonly enabled: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly rotated_at: string | null;
  readonly revoked_at: string | null;
}

interface DeliveryWebhookRow extends BotWebhookRow {
  readonly automation_kind: string | null;
  readonly automation_event_source: string | null;
  readonly automation_enabled: number | null;
  readonly automation_status: string | null;
  readonly bot_status: string | null;
}

interface ChatTargetRow {
  readonly chat_id: string;
  readonly kind: string;
  readonly status: string;
}

const newHookId = (): string => `${BOT_WEBHOOK_HOOK_PREFIX}${NodeCrypto.randomUUID()}`;
const newDeliveryRowId = (): string => `bwd_${NodeCrypto.randomUUID()}`;
const newRunId = (): string => `run-${NodeCrypto.randomUUID()}`;
const newTokenSecretRef = (hookId: string): string =>
  `bot-webhook-token-${hookId}-${NodeCrypto.randomUUID()}`;
const newHmacSecretRef = (hookId: string): string =>
  `bot-webhook-hmac-${hookId}-${NodeCrypto.randomUUID()}`;
const newWebhookToken = (): string => NodeCrypto.randomBytes(32).toString("base64url");
const newHmacSecret = (): string => NodeCrypto.randomBytes(32).toString("base64url");

const sha256Hex = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");

/** Compares fixed-width SHA-256 digests so token mismatches do not leak length or prefix. */
const tokenMatches = (token: string, tokenHash: string): boolean => {
  const candidate = Buffer.from(sha256Hex(token), "hex");
  const expected = Buffer.from(tokenHash, "hex");
  return candidate.length === expected.length && NodeCrypto.timingSafeEqual(candidate, expected);
};

const verifyHmacSignature = (
  headers: Readonly<Record<string, string>>,
  body: Uint8Array,
  secret: string,
): boolean => {
  const normalized = new Map<string, string>();
  for (const [name, value] of Object.entries(headers)) {
    normalized.set(name.toLowerCase(), value);
  }
  for (const header of HMAC_SIGNATURE_HEADERS) {
    const received = normalized.get(header);
    if (received === undefined) continue;
    const trimmed = received.trim();
    const candidate = /^sha256=/i.test(trimmed) ? trimmed.slice("sha256=".length) : trimmed;
    if (!/^[0-9a-f]{64}$/i.test(candidate)) continue;
    const expected = NodeCrypto.createHmac("sha256", secret).update(body).digest();
    const provided = Buffer.from(candidate, "hex");
    if (provided.length === expected.length && NodeCrypto.timingSafeEqual(provided, expected)) {
      return true;
    }
  }
  return false;
};

const sanitizeHeaders = (headers: Readonly<Record<string, string>>): Record<string, string> => {
  const sanitized: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (STRIPPED_HEADERS.has(lower)) continue;
    sanitized[lower] = value;
  }
  return sanitized;
};

const serializeJson = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "{}";
  } catch {
    return "{}";
  }
};

const truncateBody = (
  body: Uint8Array,
): { readonly text: string; readonly truncated: boolean; readonly bytes: number } => {
  const bytes = body.byteLength;
  if (bytes <= BOT_WEBHOOK_MAX_BODY_BYTES) {
    return { text: new TextDecoder().decode(body), truncated: false, bytes };
  }
  const text =
    new TextDecoder().decode(body.subarray(0, BOT_WEBHOOK_MAX_BODY_BYTES)) +
    `\n[truncated: body was ${bytes} bytes and exceeded the ${BOT_WEBHOOK_MAX_BODY_BYTES}-byte limit]`;
  return { text, truncated: true, bytes };
};

const deliveryIdFromHeaders = (headers: Readonly<Record<string, string>>): string | null => {
  const normalized = new Map<string, string>();
  for (const [name, value] of Object.entries(headers)) {
    normalized.set(name.toLowerCase(), value);
  }
  for (const header of ["x-delivery-id", "x-github-delivery", "x-webhook-id", "idempotency-key"]) {
    const value = normalized.get(header)?.trim();
    if (value !== undefined && value.length > 0) return value;
  }
  return null;
};

const isTagged = (value: unknown): value is { readonly _tag: string } =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  typeof (value as { readonly _tag?: unknown })._tag === "string";

const mapStorageFailure = (operation: string, cause: unknown): BotWebhookServiceError =>
  isTagged(cause)
    ? (cause as BotWebhookServiceError)
    : new BotWebhookStorageError({ operation, cause });

const localOnlyNote =
  "No relay hook address is configured for this environment, so only callers that can reach this machine locally can use this path. Configure Chaos Connect or expose this server over a tunnel to make it reachable externally.";
const relayNote =
  "External services can deliver to the relay URL; the relay forwards verified deliveries to this environment.";

export class BotWebhookService extends Context.Service<
  BotWebhookService,
  {
    readonly getWebhook: (
      input: BotWebhookTargetInput,
    ) => Effect.Effect<BotWebhookView | null, BotWebhookServiceError>;
    readonly createWebhook: (
      input: CreateBotWebhookInput,
    ) => Effect.Effect<BotWebhookMutationResult, BotWebhookServiceError>;
    readonly rotateWebhook: (
      input: BotWebhookTargetInput,
    ) => Effect.Effect<BotWebhookMutationResult, BotWebhookServiceError>;
    readonly updateWebhookSignature: (
      input: UpdateBotWebhookSignatureInput,
    ) => Effect.Effect<BotWebhookMutationResult, BotWebhookServiceError>;
    readonly rebindWebhookChat: (
      input: RebindBotWebhookChatInput,
    ) => Effect.Effect<BotWebhookMutationResult, BotWebhookServiceError>;
    readonly deleteWebhook: (
      input: BotWebhookTargetInput,
    ) => Effect.Effect<boolean, BotWebhookServiceError>;
    readonly deliverWebhook: (
      request: BotWebhookDeliveryRequest,
    ) => Effect.Effect<BotWebhookDeliveryResult, BotWebhookServiceError>;
  }
>()("t3/bots/webhooks/BotWebhookService") {}

export const layer = Layer.effect(
  BotWebhookService,
  Effect.gen(function* () {
    const database = yield* BotPersistence.BotDatabase;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const readOrigin = yield* ScheduledTaskService.ScheduledTaskWebhookOrigin;

    // Per-hook accepted-delivery window, rebuilt on restart; durable dedupe lives in SQLite.
    const rateWindows = new Map<string, ReadonlyArray<number>>();

    const nowIso = Effect.map(DateTime.now, (now) => DateTime.formatIso(now));

    const withSql = <A, E>(
      operation: string,
      effect: Effect.Effect<A, E, SqlClient.SqlClient>,
    ): Effect.Effect<A, BotWebhookServiceError> =>
      database
        .transaction(effect)
        .pipe(Effect.mapError((cause) => mapStorageFailure(operation, cause)));

    const writeSecret = (name: string, value: string) =>
      secretStore
        .set(name, new TextEncoder().encode(value))
        .pipe(Effect.mapError((cause) => mapStorageFailure("webhook.secretStore.set", cause)));

    const removeSecret = (name: string | null | undefined, hookId?: string) =>
      name === null || name === undefined
        ? Effect.void
        : secretStore.remove(name).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to remove a bot webhook secret file", {
                ...(hookId === undefined ? {} : { hookId }),
                secretRef: name,
                cause,
              }),
            ),
          );

    const readSecret = (name: string) =>
      secretStore.get(name).pipe(
        Effect.mapError((cause) => mapStorageFailure("webhook.secretStore.get", cause)),
        Effect.map((bytes) =>
          Option.map(bytes, (value) => ({
            text: new TextDecoder().decode(value),
            bytes: value,
          })),
        ),
      );

    const toView = Effect.fnUntraced(function* (row: BotWebhookRow, token?: string) {
      let resolvedToken = token;
      if (resolvedToken === undefined) {
        const stored = yield* readSecret(row.token_ref);
        if (Option.isNone(stored)) {
          return yield* new BotWebhookStorageError({
            operation: "webhook.tokenMissing",
            cause: new Error(`Webhook token secret for ${row.hook_id} is missing.`),
          });
        }
        resolvedToken = stored.value.text;
      }
      const origin: { readonly relayHookBaseUrl: string | null } = yield* readOrigin;
      const base = origin.relayHookBaseUrl;
      const localPath = `${ScheduledTaskService.WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(row.hook_id)}/${resolvedToken}`;
      const url =
        base === null ? null : `${base}/${encodeURIComponent(row.hook_id)}/${resolvedToken}`;
      return {
        hookId: row.hook_id,
        botId: row.bot_id,
        automationId: row.automation_id,
        chatId: row.chat_id,
        enabled: row.enabled === 1,
        url,
        localPath,
        reachability: base === null ? "local_only" : "relay",
        reachabilityNote: base === null ? localOnlyNote : relayNote,
        hmacEnabled: row.hmac_enabled === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        rotatedAt: row.rotated_at,
      } satisfies BotWebhookView;
    });

    const selectWebhookRow = (sql: SqlClient.SqlClient, input: BotWebhookTargetInput) =>
      sql<BotWebhookRow>`
        SELECT * FROM bot_webhooks
        WHERE bot_id = ${input.botId} AND automation_id = ${input.automationId}
        LIMIT 1
      `.pipe(Effect.map((rows) => rows[0] ?? null));

    const validateOwnershipSql = Effect.fnUntraced(function* (
      sql: SqlClient.SqlClient,
      input: {
        readonly botId: string;
        readonly automationId: string;
        readonly chatId: string | null;
      },
    ) {
      const botRows = yield* sql<{ readonly bot_id: string }>`
        SELECT bot_id FROM bots WHERE bot_id = ${input.botId} LIMIT 1
      `;
      if (botRows.length === 0) {
        return yield* new BotRepository.BotNotFoundError({
          entity: "bot",
          id: input.botId,
        });
      }
      const automationRows = yield* sql<{
        readonly automation_id: string;
        readonly bot_id: string;
        readonly kind: string;
        readonly event_source: string | null;
      }>`
        SELECT automation_id, bot_id, kind, event_source FROM automations
        WHERE automation_id = ${input.automationId}
        LIMIT 1
      `;
      const automation = automationRows[0];
      if (automation === undefined) {
        return yield* new BotRepository.BotNotFoundError({
          entity: "automation",
          id: input.automationId,
        });
      }
      if (automation.bot_id !== input.botId) {
        return yield* new BotRepository.BotValidationError({
          field: "automationId",
          reason: "automation belongs to another bot",
        });
      }
      const automationEventSource = automation.event_source?.trim().toLowerCase() ?? "";
      if (automation.kind !== "event" || automationEventSource !== "webhook") {
        return yield* new BotRepository.BotValidationError({
          field: "automationId",
          reason: 'webhook requires an event automation with event source "webhook"',
        });
      }
      if (input.chatId !== null) {
        const chatRows = yield* sql<ChatTargetRow>`
          SELECT chat_id, kind, status FROM chats WHERE chat_id = ${input.chatId} LIMIT 1
        `;
        const chat = chatRows[0];
        if (chat === undefined) {
          return yield* new BotRepository.BotValidationError({
            field: "chatId",
            reason: "chat was not found",
          });
        }
        const ownerRows = yield* sql<{ readonly bot_id: string }>`
          SELECT bot_id FROM chats WHERE chat_id = ${input.chatId} LIMIT 1
        `;
        if (ownerRows[0]?.bot_id !== input.botId) {
          return yield* new BotRepository.BotValidationError({
            field: "chatId",
            reason: "chat belongs to another bot",
          });
        }
        if (chat.kind !== "home" && chat.kind !== "side") {
          return yield* new BotRepository.BotValidationError({
            field: "chatId",
            reason: "chat must be an open home or side chat",
          });
        }
        if (chat.status !== "open") {
          return yield* new BotRepository.BotValidationError({
            field: "chatId",
            reason: "chat must be open",
          });
        }
      }
    });

    const getWebhook: BotWebhookService["Service"]["getWebhook"] = Effect.fn(
      "BotWebhookService.getWebhook",
    )(function* (input) {
      const row = yield* withSql(
        "getWebhook",
        Effect.flatMap(SqlClient.SqlClient, (sql) => selectWebhookRow(sql, input)),
      );
      if (row === null) return null;
      return yield* toView(row);
    });

    const createWebhook: BotWebhookService["Service"]["createWebhook"] = Effect.fn(
      "BotWebhookService.createWebhook",
    )(function* (input) {
      const botId = input.botId.trim();
      const automationId = input.automationId.trim();
      const chatId =
        input.chatId === undefined || input.chatId === null || input.chatId.trim().length === 0
          ? null
          : input.chatId.trim();
      if (botId.length === 0) {
        return yield* new BotRepository.BotValidationError({
          field: "botId",
          reason: "must not be empty",
        });
      }
      if (automationId.length === 0) {
        return yield* new BotRepository.BotValidationError({
          field: "automationId",
          reason: "must not be empty",
        });
      }
      const suppliedHmacSecret = input.hmacSecret?.trim();
      if (input.hmacSecret !== undefined && (suppliedHmacSecret?.length ?? 0) === 0) {
        return yield* new BotRepository.BotValidationError({
          field: "hmacSecret",
          reason: "must not be empty",
        });
      }
      const hookId = newHookId();
      const token = newWebhookToken();
      const tokenRef = newTokenSecretRef(hookId);
      const hmacRef = suppliedHmacSecret === undefined ? null : newHmacSecretRef(hookId);
      const enabled = input.enabled ?? true;
      yield* writeSecret(tokenRef, token);
      if (suppliedHmacSecret !== undefined && hmacRef !== null) {
        yield* writeSecret(hmacRef, suppliedHmacSecret).pipe(
          Effect.tapError(() => removeSecret(tokenRef)),
        );
      }
      const createdAt = yield* nowIso;
      const result = yield* withSql(
        "createWebhook",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* validateOwnershipSql(sql, { botId, automationId, chatId });
          const existing = yield* selectWebhookRow(sql, { botId, automationId });
          if (existing !== null) {
            return { kind: "existing" as const, row: existing };
          }
          const rows = yield* sql<BotWebhookRow>`
            INSERT INTO bot_webhooks (
              hook_id,
              bot_id,
              automation_id,
              chat_id,
              token_hash,
              token_ref,
              hmac_enabled,
              hmac_secret_ref,
              enabled,
              created_at,
              updated_at,
              rotated_at,
              revoked_at
            ) VALUES (
              ${hookId},
              ${botId},
              ${automationId},
              ${chatId},
              ${sha256Hex(token)},
              ${tokenRef},
              ${hmacRef === null ? 0 : 1},
              ${hmacRef},
              ${enabled ? 1 : 0},
              ${createdAt},
              ${createdAt},
              NULL,
              NULL
            )
            RETURNING *
          `;
          const inserted = rows[0];
          if (inserted === undefined) {
            return yield* new BotWebhookStorageError({
              operation: "createWebhook",
              cause: new Error("Webhook insert returned no row."),
            });
          }
          return { kind: "inserted" as const, row: inserted };
        }),
      ).pipe(
        Effect.tapError(() =>
          Effect.all([removeSecret(tokenRef), removeSecret(hmacRef)], { discard: true }),
        ),
      );
      if (result.kind === "existing") {
        yield* Effect.all([removeSecret(tokenRef), removeSecret(hmacRef)], { discard: true });
        return { webhook: yield* toView(result.row) };
      }
      return {
        webhook: yield* toView(result.row, token),
        ...(suppliedHmacSecret === undefined ? {} : { hmacSecret: suppliedHmacSecret }),
      };
    });

    const failMissingOrConflict = Effect.fnUntraced(function* (
      sql: SqlClient.SqlClient,
      input: BotWebhookTargetInput,
      hookId: string,
    ) {
      const existing = yield* sql<{ readonly hook_id: string }>`
        SELECT hook_id FROM bot_webhooks WHERE hook_id = ${hookId} LIMIT 1
      `;
      if (existing.length === 0) {
        return yield* new BotRepository.BotNotFoundError({
          entity: "automation",
          id: input.automationId,
        });
      }
      return yield* new BotRepository.BotConflictError({
        entity: "automation",
        id: input.automationId,
        reason: "webhook was modified concurrently; reload and retry",
      });
    });

    const rotateWebhook: BotWebhookService["Service"]["rotateWebhook"] = Effect.fn(
      "BotWebhookService.rotateWebhook",
    )(function* (input) {
      const current = yield* withSql(
        "rotateWebhook.read",
        Effect.flatMap(SqlClient.SqlClient, (sql) => selectWebhookRow(sql, input)),
      );
      if (current === null) {
        return yield* new BotRepository.BotNotFoundError({
          entity: "automation",
          id: input.automationId,
        });
      }
      const token = newWebhookToken();
      const tokenRef = newTokenSecretRef(current.hook_id);
      yield* writeSecret(tokenRef, token);
      const now = yield* nowIso;
      const updated = yield* withSql(
        "rotateWebhook.update",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<BotWebhookRow>`
            UPDATE bot_webhooks
            SET
              token_hash = ${sha256Hex(token)},
              token_ref = ${tokenRef},
              rotated_at = ${now},
              updated_at = ${now},
              revoked_at = NULL
            WHERE hook_id = ${current.hook_id}
              AND bot_id = ${input.botId}
              AND automation_id = ${input.automationId}
              AND token_ref = ${current.token_ref}
            RETURNING *
          `;
          const row = rows[0];
          if (row === undefined) {
            return yield* failMissingOrConflict(sql, input, current.hook_id);
          }
          return row;
        }),
      ).pipe(Effect.tapError(() => removeSecret(tokenRef, current.hook_id)));
      yield* removeSecret(current.token_ref, current.hook_id);
      return { webhook: yield* toView(updated, token) };
    });

    const updateWebhookSignature: BotWebhookService["Service"]["updateWebhookSignature"] =
      Effect.fn("BotWebhookService.updateWebhookSignature")(function* (input) {
        const suppliedHmacSecret = input.hmacSecret?.trim();
        if (input.hmacSecret !== undefined && (suppliedHmacSecret?.length ?? 0) === 0) {
          return yield* new BotRepository.BotValidationError({
            field: "hmacSecret",
            reason: "must not be empty",
          });
        }
        const current = yield* withSql(
          "updateWebhookSignature.read",
          Effect.flatMap(SqlClient.SqlClient, (sql) => selectWebhookRow(sql, input)),
        );
        if (current === null) {
          return yield* new BotRepository.BotNotFoundError({
            entity: "automation",
            id: input.automationId,
          });
        }
        const now = yield* nowIso;
        if (!input.hmacEnabled) {
          const updated = yield* withSql(
            "updateWebhookSignature.disable",
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<BotWebhookRow>`
                UPDATE bot_webhooks
                SET
                  hmac_enabled = 0,
                  hmac_secret_ref = NULL,
                  updated_at = ${now}
                WHERE hook_id = ${current.hook_id}
                  AND hmac_enabled = ${current.hmac_enabled}
                  AND hmac_secret_ref IS ${current.hmac_secret_ref}
                RETURNING *
              `;
              const row = rows[0];
              if (row === undefined) {
                return yield* failMissingOrConflict(sql, input, current.hook_id);
              }
              return row;
            }),
          );
          yield* removeSecret(current.hmac_secret_ref, current.hook_id);
          return { webhook: yield* toView(updated) };
        }
        const explicitSet = input.rotateSecret === true || suppliedHmacSecret !== undefined;
        if (!explicitSet && current.hmac_secret_ref !== null) {
          const existingSecret = yield* readSecret(current.hmac_secret_ref);
          if (Option.isSome(existingSecret) && existingSecret.value.text.length > 0) {
            const updated = yield* withSql(
              "updateWebhookSignature.keep",
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const rows = yield* sql<BotWebhookRow>`
                  UPDATE bot_webhooks
                  SET hmac_enabled = 1, updated_at = ${now}
                  WHERE hook_id = ${current.hook_id}
                    AND hmac_enabled = ${current.hmac_enabled}
                    AND hmac_secret_ref IS ${current.hmac_secret_ref}
                  RETURNING *
                `;
                const row = rows[0];
                if (row === undefined) {
                  return yield* failMissingOrConflict(sql, input, current.hook_id);
                }
                return row;
              }),
            );
            return { webhook: yield* toView(updated) };
          }
        }
        const secret = suppliedHmacSecret ?? newHmacSecret();
        const newRef = newHmacSecretRef(current.hook_id);
        yield* writeSecret(newRef, secret);
        const updated = yield* withSql(
          "updateWebhookSignature.set",
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<BotWebhookRow>`
              UPDATE bot_webhooks
              SET
                hmac_enabled = 1,
                hmac_secret_ref = ${newRef},
                updated_at = ${now}
              WHERE hook_id = ${current.hook_id}
                AND hmac_enabled = ${current.hmac_enabled}
                AND hmac_secret_ref IS ${current.hmac_secret_ref}
              RETURNING *
            `;
            const row = rows[0];
            if (row === undefined) {
              return yield* failMissingOrConflict(sql, input, current.hook_id);
            }
            return row;
          }),
        ).pipe(Effect.tapError(() => removeSecret(newRef, current.hook_id)));
        yield* removeSecret(current.hmac_secret_ref, current.hook_id);
        return { webhook: yield* toView(updated), hmacSecret: secret };
      });

    const rebindWebhookChat: BotWebhookService["Service"]["rebindWebhookChat"] = Effect.fn(
      "BotWebhookService.rebindWebhookChat",
    )(function* (input) {
      const chatId =
        input.chatId === null || input.chatId.trim().length === 0 ? null : input.chatId.trim();
      const updatedAt = yield* nowIso;
      const updated = yield* withSql(
        "rebindWebhookChat",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const current = yield* selectWebhookRow(sql, {
            botId: input.botId,
            automationId: input.automationId,
          });
          if (current === null) {
            return yield* new BotRepository.BotNotFoundError({
              entity: "automation",
              id: input.automationId,
            });
          }
          yield* validateOwnershipSql(sql, {
            botId: input.botId,
            automationId: input.automationId,
            chatId,
          });
          const rows = yield* sql<BotWebhookRow>`
            UPDATE bot_webhooks
            SET chat_id = ${chatId}, updated_at = ${updatedAt}
            WHERE hook_id = ${current.hook_id}
              AND bot_id = ${input.botId}
              AND automation_id = ${input.automationId}
            RETURNING *
          `;
          const row = rows[0];
          if (row === undefined) {
            return yield* failMissingOrConflict(sql, input, current.hook_id);
          }
          return row;
        }),
      );
      return { webhook: yield* toView(updated) };
    });

    const deleteWebhook: BotWebhookService["Service"]["deleteWebhook"] = Effect.fn(
      "BotWebhookService.deleteWebhook",
    )(function* (input) {
      const deleted = yield* withSql(
        "deleteWebhook",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{
            readonly token_ref: string;
            readonly hmac_secret_ref: string | null;
          }>`
            DELETE FROM bot_webhooks
            WHERE bot_id = ${input.botId} AND automation_id = ${input.automationId}
            RETURNING token_ref, hmac_secret_ref
          `;
          return rows[0] ?? null;
        }),
      );
      if (deleted === null) return false;
      yield* removeSecret(deleted.token_ref);
      yield* removeSecret(deleted.hmac_secret_ref);
      return true;
    });

    const resolveTargetChat = Effect.fn("BotWebhookService.resolveTargetChat")(function* (
      sql: SqlClient.SqlClient,
      row: BotWebhookRow,
    ) {
      if (row.chat_id !== null) {
        // A pinned target must stay on that chat: never fall back to Home when it closes.
        const selected = yield* sql<ChatTargetRow>`
          SELECT chat_id, kind, status FROM chats
          WHERE chat_id = ${row.chat_id}
            AND bot_id = ${row.bot_id}
            AND kind IN ('home', 'side')
            AND status = 'open'
          LIMIT 1
        `;
        const chat = selected[0];
        if (chat !== undefined) return { ok: true as const, chat, pinned: true as const };
        return {
          ok: false as const,
          reason: "target_chat_closed" as const,
          chatId: row.chat_id,
        };
      }
      // Default Home follows the Bot's current open Home across Home resets.
      const homes = yield* sql<ChatTargetRow>`
        SELECT chat_id, kind, status FROM chats
        WHERE bot_id = ${row.bot_id}
          AND kind = 'home'
          AND status = 'open'
        ORDER BY created_at DESC, chat_id DESC
        LIMIT 1
      `;
      const chat = homes[0];
      if (chat !== undefined) return { ok: true as const, chat, pinned: false as const };
      return { ok: false as const, reason: "home_chat_missing" as const, chatId: null };
    });

    const deliverWebhook: BotWebhookService["Service"]["deliverWebhook"] = Effect.fn(
      "BotWebhookService.deliverWebhook",
    )(function* (request) {
      const rows = yield* withSql(
        "deliverWebhook.lookup",
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<DeliveryWebhookRow>`
              SELECT
                w.*,
                a.kind AS automation_kind,
                a.event_source AS automation_event_source,
                a.enabled AS automation_enabled,
                a.status AS automation_status,
                b.status AS bot_status
              FROM bot_webhooks AS w
              LEFT JOIN automations AS a ON a.automation_id = w.automation_id
              LEFT JOIN bots AS b ON b.bot_id = w.bot_id
              WHERE w.hook_id = ${request.hookId}
              LIMIT 1
            `,
        ),
      );
      const row = rows[0];
      if (
        row === undefined ||
        row.revoked_at !== null ||
        !tokenMatches(request.token, row.token_hash)
      ) {
        return { _tag: "not_found" } as const;
      }
      if (
        row.enabled !== 1 ||
        row.automation_kind !== "event" ||
        (row.automation_event_source ?? "").trim().toLowerCase() !== "webhook" ||
        row.automation_enabled !== 1 ||
        row.automation_status !== "active" ||
        row.bot_status !== "active"
      ) {
        return { _tag: "disabled" } as const;
      }
      if (row.hmac_enabled === 1) {
        if (row.hmac_secret_ref === null) {
          return { _tag: "rejected_signature" } as const;
        }
        const secret = yield* readSecret(row.hmac_secret_ref);
        if (Option.isNone(secret) || secret.value.text.length === 0) {
          return { _tag: "rejected_signature" } as const;
        }
        if (!verifyHmacSignature(request.headers, request.body, secret.value.text)) {
          return { _tag: "rejected_signature" } as const;
        }
      }

      const now = yield* DateTime.now;
      const nowMillis = DateTime.toEpochMillis(now);
      const recent = (rateWindows.get(row.hook_id) ?? []).filter(
        (at) => nowMillis - at < BOT_WEBHOOK_RATE_WINDOW_MS,
      );
      if (recent.length >= BOT_WEBHOOK_RATE_LIMIT_PER_MINUTE) {
        rateWindows.set(row.hook_id, recent);
        return { _tag: "rate_limited" } as const;
      }
      rateWindows.set(row.hook_id, [...recent, nowMillis]);

      const headerDeliveryId = deliveryIdFromHeaders(request.headers);
      const storedDeliveryId =
        request.relayDeliveryId !== undefined
          ? `relay:${request.relayDeliveryId}`
          : headerDeliveryId !== null
            ? `direct:${headerDeliveryId}`
            : `generated:${NodeCrypto.randomUUID()}`;
      // Direct callers keep seeing the raw sender id they sent; stored ids stay namespaced so a
      // direct `x-delivery-id: relay:<id>` can never collide with or suppress a verified relay id.
      const responseDeliveryId =
        request.relayDeliveryId !== undefined
          ? storedDeliveryId
          : (headerDeliveryId ?? storedDeliveryId);
      const source = request.relayDeliveryId === undefined ? "direct" : "relay";
      const createdAt = DateTime.formatIso(now);
      let receivedAt = createdAt;
      if (request.receivedAt !== undefined) {
        const parsed = DateTime.make(request.receivedAt);
        if (Option.isSome(parsed)) {
          receivedAt = DateTime.formatIso(DateTime.min(parsed.value, now));
        }
      }

      // Persist a pending claim before any Bot work starts and before answering 202, so a retry
      // of the same delivery id cannot start a second run while the first is in flight or after
      // this process dies. The row only becomes `accepted` once the run is recorded; crashes
      // before then either release the row via `onExit` or let a stale claim be reclaimed.
      const claimResult = yield* withSql(
        "deliverWebhook.claim",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const inserted = yield* sql<{ readonly delivery_row_id: string }>`
            INSERT INTO bot_webhook_deliveries (
              delivery_row_id,
              hook_id,
              delivery_id,
              source,
              method,
              outcome,
              run_id,
              received_at,
              created_at
            ) VALUES (
              ${newDeliveryRowId()},
              ${row.hook_id},
              ${storedDeliveryId},
              ${source},
              ${request.method},
              'pending',
              NULL,
              ${receivedAt},
              ${createdAt}
            )
            ON CONFLICT (hook_id, delivery_id) DO NOTHING
            RETURNING delivery_row_id
          `;
          const insertedRow = inserted[0];
          if (insertedRow !== undefined) {
            return { kind: "claimed" as const, deliveryRowId: insertedRow.delivery_row_id };
          }
          const existing = yield* sql<{
            readonly outcome: string;
            readonly run_id: string | null;
            readonly created_at: string;
          }>`
            SELECT outcome, run_id, created_at
            FROM bot_webhook_deliveries
            WHERE hook_id = ${row.hook_id} AND delivery_id = ${storedDeliveryId}
            LIMIT 1
          `;
          const existingRow = existing[0];
          if (existingRow === undefined) {
            return { kind: "pending" as const, retryAfterSeconds: 1 };
          }
          if (existingRow.outcome !== "pending") {
            return { kind: "duplicate" as const, runId: existingRow.run_id };
          }
          const parsedCreatedAt = DateTime.make(existingRow.created_at);
          const createdAtMillis = Option.isSome(parsedCreatedAt)
            ? DateTime.toEpochMillis(parsedCreatedAt.value)
            : null;
          const ageMillis =
            createdAtMillis === null
              ? Number.POSITIVE_INFINITY
              : Math.max(0, nowMillis - createdAtMillis);
          if (ageMillis <= PENDING_CLAIM_STALE_MS) {
            return {
              kind: "pending" as const,
              retryAfterSeconds: Math.max(
                1,
                Math.ceil((PENDING_CLAIM_STALE_MS - ageMillis) / 1000),
              ),
            };
          }
          // The previous claim belonged to a crashed worker; take it over with a fresh row id so
          // the old worker can neither record its run over ours nor release our claim.
          const reclaimed = yield* sql<{ readonly delivery_row_id: string }>`
            UPDATE bot_webhook_deliveries
            SET
              delivery_row_id = ${newDeliveryRowId()},
              source = ${source},
              method = ${request.method},
              received_at = ${receivedAt},
              created_at = ${createdAt}
            WHERE hook_id = ${row.hook_id}
              AND delivery_id = ${storedDeliveryId}
              AND outcome = 'pending'
              AND created_at = ${existingRow.created_at}
            RETURNING delivery_row_id
          `;
          const reclaimedRow = reclaimed[0];
          if (reclaimedRow !== undefined) {
            return { kind: "claimed" as const, deliveryRowId: reclaimedRow.delivery_row_id };
          }
          const latest = yield* sql<{
            readonly outcome: string;
            readonly run_id: string | null;
          }>`
            SELECT outcome, run_id
            FROM bot_webhook_deliveries
            WHERE hook_id = ${row.hook_id} AND delivery_id = ${storedDeliveryId}
            LIMIT 1
          `;
          const latestRow = latest[0];
          if (latestRow !== undefined && latestRow.outcome !== "pending") {
            return { kind: "duplicate" as const, runId: latestRow.run_id };
          }
          return { kind: "pending" as const, retryAfterSeconds: 1 };
        }),
      );
      if (claimResult.kind === "duplicate") {
        return {
          _tag: "accepted",
          deliveryId: responseDeliveryId,
          outcome: "duplicate",
          runId: claimResult.runId,
        } as const;
      }
      if (claimResult.kind === "pending") {
        return {
          _tag: "pending",
          retryAfterSeconds: claimResult.retryAfterSeconds,
        } as const;
      }
      const deliveryRowId = claimResult.deliveryRowId;

      const releasePendingClaim = withSql(
        "deliverWebhook.releaseClaim",
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ readonly delivery_row_id: string }>`
            DELETE FROM bot_webhook_deliveries
            WHERE delivery_row_id = ${deliveryRowId} AND outcome = 'pending'
            RETURNING delivery_row_id
          `,
        ),
      ).pipe(
        Effect.uninterruptible,
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to release a pending bot webhook delivery claim", {
            hookId: row.hook_id,
            deliveryId: storedDeliveryId,
            deliveryRowId,
            cause,
          }),
        ),
        Effect.asVoid,
      );

      let claimSettled = false;
      const dispatch = Effect.gen(function* () {
        const automationServiceOption = yield* Effect.serviceOption(
          BotAutomationService.BotAutomationService,
        );
        if (Option.isNone(automationServiceOption)) {
          return { _tag: "error" } as const;
        }
        const targetChat = yield* withSql(
          "deliverWebhook.targetChat",
          Effect.flatMap(SqlClient.SqlClient, (sql) => resolveTargetChat(sql, row)),
        );
        const headers = sanitizeHeaders(request.headers);
        const body = truncateBody(request.body);
        const query = (request.query ?? "").slice(0, WEBHOOK_QUERY_MAX_CHARS);
        const eventPayload = {
          webhook: {
            deliveryId: responseDeliveryId,
            method: request.method,
            path: `${ScheduledTaskService.WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(row.hook_id)}`,
            query,
            headers,
            body: body.text,
            bodyTruncated: body.truncated,
            bodyBytes: body.bytes,
          },
        };
        if (!targetChat.ok) {
          if (targetChat.reason === "target_chat_closed") {
            // Record a non-waking failure scoped to this delivery attempt instead of routing
            // through recordExternalEvent: that would burn the event dedupe key for a retry after
            // rebinding and could route a reassigned item to another Bot's chat. The pending claim
            // stays unsettled so the sender can retry the same delivery id after a rebind.
            const closedOutcome = yield* withSql(
              "deliverWebhook.recordTargetClosed",
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const activeRows = yield* sql<{ readonly active_epoch: number }>`
                  SELECT b.active_epoch AS active_epoch
                  FROM bot_webhooks AS w
                  JOIN automations AS a ON a.automation_id = w.automation_id
                  JOIN bots AS b ON b.bot_id = w.bot_id
                  WHERE w.hook_id = ${row.hook_id}
                    AND w.enabled = 1
                    AND w.revoked_at IS NULL
                    AND a.bot_id = w.bot_id
                    AND a.kind = 'event'
                    AND trim(lower(COALESCE(a.event_source, ''))) = 'webhook'
                    AND a.enabled = 1
                    AND a.status = 'active'
                    AND b.status = 'active'
                  LIMIT 1
                `;
                const active = activeRows[0];
                if (active === undefined) {
                  return { _tag: "disabled" as const };
                }
                const runId = newRunId();
                const dedupeKey = `webhook_target_closed:${deliveryRowId}`;
                const epoch = Number(active.active_epoch ?? 1);
                const inserted = yield* sql<{ readonly run_id: string }>`
                  INSERT INTO bot_automation_runs (
                    run_id,
                    automation_id,
                    bot_id,
                    trigger,
                    dedupe_key,
                    status,
                    scheduled_for,
                    execution_chat_id,
                    wake_bot,
                    model_woken,
                    delivery_status,
                    context_json,
                    event_source,
                    event_id,
                    error_code,
                    error_message,
                    epoch,
                    created_at,
                    updated_at,
                    finished_at
                  ) VALUES (
                    ${runId},
                    ${row.automation_id},
                    ${row.bot_id},
                    'event',
                    ${dedupeKey},
                    'dispatch_failed',
                    ${createdAt},
                    ${targetChat.chatId},
                    0,
                    0,
                    'failed',
                    ${serializeJson(eventPayload)},
                    'webhook',
                    ${storedDeliveryId},
                    'target_chat_missing',
                    ${"The webhook's target chat is closed; rebind the webhook to an open chat."},
                    ${epoch},
                    ${createdAt},
                    ${createdAt},
                    ${createdAt}
                  )
                  ON CONFLICT (automation_id, dedupe_key) DO NOTHING
                  RETURNING run_id
                `;
                const insertedRun = inserted[0];
                if (insertedRun !== undefined) {
                  return { _tag: "recorded" as const, runId: insertedRun.run_id };
                }
                const existingRows = yield* sql<{ readonly run_id: string }>`
                  SELECT run_id FROM bot_automation_runs
                  WHERE automation_id = ${row.automation_id} AND dedupe_key = ${dedupeKey}
                  LIMIT 1
                `;
                return {
                  _tag: "recorded" as const,
                  runId: existingRows[0]?.run_id ?? runId,
                };
              }),
            );
            if (closedOutcome._tag === "disabled") {
              return { _tag: "disabled" } as const;
            }
            return {
              _tag: "target_chat_closed",
              chatId: targetChat.chatId,
              runId: closedOutcome.runId,
            } as const;
          }
          return { _tag: "error" } as const;
        }
        const pinned = targetChat.pinned;
        const selectedChat = targetChat.chat;
        const outcome = yield* automationServiceOption.value
          .recordExternalEvent(row.automation_id, {
            source: "webhook",
            eventId: storedDeliveryId,
            payload: eventPayload,
            executionChatId: selectedChat.chat_id,
            targetKind: selectedChat.kind === "home" ? "home" : "user-named",
            allowHomeFallback: !pinned,
          })
          .pipe(
            Effect.map((value) => ({ ok: true as const, value })),
            Effect.catch((cause) => {
              const reason =
                cause._tag === "BotAutomationConnectorMissingError"
                  ? "connector_missing"
                  : cause._tag;
              return Effect.logWarning("Bot webhook delivery failed", {
                hookId: row.hook_id,
                deliveryId: storedDeliveryId,
                reason,
              }).pipe(Effect.as({ ok: false as const, reason }));
            }),
          );
        if (!outcome.ok) {
          return { _tag: "error" } as const;
        }
        const result = outcome.value;
        if (result.deduplicated) {
          return {
            _tag: "accepted",
            deliveryId: responseDeliveryId,
            outcome: "duplicate",
          } as const;
        }
        // The pinned chat may have closed between resolving it and recording the event.
        if (
          pinned &&
          result.run !== undefined &&
          result.run !== null &&
          result.run.errorCode === "target_chat_missing"
        ) {
          // Keep the failed run for audit, but move it off the event dedupe key so a retry of the
          // same delivery id after rebinding can still run.
          const failedRun = result.run;
          yield* withSql(
            "deliverWebhook.unburnTargetClosedDedupe",
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql<{ readonly run_id: string }>`
                UPDATE bot_automation_runs
                SET dedupe_key = ${`webhook_target_closed:${deliveryRowId}`}
                WHERE run_id = ${failedRun.runId}
                  AND automation_id = ${row.automation_id}
                  AND error_code = 'target_chat_missing'
                  AND dedupe_key = ${`event:webhook:${storedDeliveryId}`}
                RETURNING run_id
              `,
            ),
          );
          return {
            _tag: "target_chat_closed",
            chatId: selectedChat.chat_id,
            runId: failedRun.runId,
          } as const;
        }
        if (!result.accepted) {
          const reason = result.reason ?? "";
          if (
            reason === "bot_paused" ||
            reason === "bot_archived" ||
            reason === "automation_not_active" ||
            reason === "bot_not_active"
          ) {
            return { _tag: "disabled" } as const;
          }
          return { _tag: "error" } as const;
        }
        const runId = result.run?.runId ?? null;
        const recorded = yield* withSql(
          "deliverWebhook.recordRun",
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ readonly delivery_row_id: string }>`
              UPDATE bot_webhook_deliveries
              SET outcome = 'accepted', run_id = ${runId}
              WHERE delivery_row_id = ${deliveryRowId} AND outcome = 'pending'
              RETURNING delivery_row_id
            `,
          ),
        );
        if (recorded.length === 0) {
          yield* Effect.logWarning("Bot webhook delivery claim was replaced before recording run", {
            hookId: row.hook_id,
            deliveryId: storedDeliveryId,
            deliveryRowId,
          });
          return { _tag: "error" } as const;
        }
        claimSettled = true;
        return {
          _tag: "accepted",
          deliveryId: responseDeliveryId,
          outcome: "accepted",
          runId,
        } as const;
      });

      return yield* dispatch.pipe(
        Effect.onExit(() => (claimSettled ? Effect.void : releasePendingClaim)),
      );
    });

    return BotWebhookService.of({
      getWebhook,
      createWebhook,
      rotateWebhook,
      updateWebhookSignature,
      rebindWebhookChat,
      deleteWebhook,
      deliverWebhook,
    });
  }),
);
