// oxlint-disable effecttsgo/node-builtin-import -- Feishu request signatures need synchronous SHA-256 and constant-time comparison.
/**
 * Feishu / Lark connector adapter for local bot accounts.
 *
 * Reference model: Orca Lark router/bridge/attachments at commit fd496e64a (MIT);
 * adapted to transport-injectable local connector contracts.
 */
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  sanitizeExternalText,
  type ConnectorAttachment,
  type ConnectorInboundEvent,
  type ConnectorOriginTopic,
  type ConnectorSender,
} from "./LocalConnectorContracts.ts";

export interface LarkOutboundMessage {
  readonly accountId: string;
  readonly chatId: string;
  readonly messageId: string;
  /** Message that a reply must stay attached to; falls back to `messageId`. */
  readonly replyToMessageId?: string | undefined;
  readonly rootId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly topicId?: string | undefined;
  readonly text: string;
  readonly uuid?: string | undefined;
}

export interface LarkSendMessageResult {
  readonly messageId?: string | undefined;
  /** Provider-side message id, when the transport reports one. */
  readonly externalMessageId?: string | undefined;
  /** Provider-side send time, when the transport reports one. */
  readonly sentAt?: string | undefined;
}

export interface LarkConnectorTransport {
  readonly sendMessage: (input: LarkOutboundMessage) => Promise<LarkSendMessageResult>;
  /** Registers the inbound event callback and returns an unsubscribe function. */
  readonly onEvent: (handler: (rawEnvelope: unknown) => void | Promise<void>) => () => void;
}

export const DEFAULT_LARK_API_BASE_URL = "https://open.feishu.cn";

const DEFAULT_LARK_TIMEOUT_MS = 30_000;
const LARK_ERROR_DETAIL_LIMIT = 200;
const LARK_TOKEN_REFRESH_MARGIN_MS = 60_000;
const DEFAULT_LARK_TOKEN_TTL_SECONDS = 7_200;

export class LarkTransportError extends Schema.TaggedError<LarkTransportError>()(
  "LarkTransportError",
  {
    operation: Schema.Literals(["tenantAccessToken", "sendMessage"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Lark ${this.operation} failed: ${this.detail}`;
  }
}

const larkTransportError = (
  operation: "tenantAccessToken" | "sendMessage",
  detail: string,
): LarkTransportError => new LarkTransportError({ operation, detail });

export interface HttpLarkTransportOptions {
  readonly appId: string;
  readonly appSecret: string;
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

export type LarkWebhookVerification =
  | { readonly kind: "challenge"; readonly challenge: string }
  | { readonly kind: "event"; readonly envelope: unknown }
  | {
      readonly kind: "rejected";
      readonly reason: "verification_token_mismatch" | "unsupported_payload";
    };

/**
 * Verifies a Lark callback before anything else reads it. A challenge must answer with the
 * challenge string; a v2 event envelope carries its verification token in `header.token`.
 * A missing or blank expected token fails closed: an unverified callback is never accepted.
 */
export const verifyLarkWebhookEnvelope = (
  payload: unknown,
  options: { readonly verificationToken?: string | undefined } = {},
): LarkWebhookVerification => {
  const root = asRecord(payload);
  if (root === undefined) return { kind: "rejected", reason: "unsupported_payload" };
  const header = asRecord(root.header);
  const expectedToken = options.verificationToken?.trim();
  if (expectedToken === undefined || expectedToken.length === 0) {
    return { kind: "rejected", reason: "verification_token_mismatch" };
  }
  const actualToken = (asString(root.token) ?? asString(header?.token))?.trim();
  if (actualToken !== expectedToken) {
    return { kind: "rejected", reason: "verification_token_mismatch" };
  }
  const event = asRecord(root.event);
  const challenge = asString(root.challenge);
  const isUrlVerification = asString(root.type) === "url_verification";
  if (
    challenge !== undefined &&
    (isUrlVerification || (event === undefined && header === undefined))
  ) {
    return { kind: "challenge", challenge };
  }
  if (asString(header?.event_id) !== undefined || asString(event?.event_id) !== undefined) {
    return { kind: "event", envelope: payload };
  }
  return { kind: "rejected", reason: "unsupported_payload" };
};

export type LarkWebhookSignatureReason =
  | "missing_signature"
  | "invalid_signature"
  | "stale_timestamp"
  | "replayed_nonce";

export type LarkWebhookSignatureResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: LarkWebhookSignatureReason };

/** Lark callbacks may arrive within this clock skew; anything older counts as stale. */
const LARK_SIGNATURE_TOLERANCE_MS = 300_000;
const LARK_NONCE_TTL_MS = 600_000;
const LARK_NONCE_LIMIT = 2_048;

export interface LarkWebhookSignatureInput {
  readonly rawBody: string;
  readonly signingSecret: string;
  readonly timestamp: string | undefined;
  readonly nonce: string | undefined;
  readonly signature: string | undefined;
  readonly nowMs?: number | undefined;
  /**
   * Bounded replay cache owned by the caller; verified nonces are remembered for ten minutes
   * and the oldest entries are evicted once the map is full.
   */
  readonly seenNonces?: Map<string, number> | undefined;
}

/**
 * Feishu / Lark v2 request signature: `sha256(timestamp + nonce + signingSecret + rawBody)`,
 * lowercase hex, compared in constant time against the `x-lark-signature` header.
 */
export const verifyLarkWebhookSignature = (
  input: LarkWebhookSignatureInput,
): LarkWebhookSignatureResult => {
  const secret = input.signingSecret.trim();
  const timestamp = input.timestamp?.trim();
  const nonce = input.nonce?.trim();
  const signature = input.signature?.trim().toLowerCase();
  if (
    secret.length === 0 ||
    timestamp === undefined ||
    timestamp.length === 0 ||
    nonce === undefined ||
    nonce.length === 0 ||
    signature === undefined ||
    signature.length === 0
  ) {
    return { ok: false, reason: "missing_signature" };
  }
  // Lark sends Unix seconds, but some proxies forward milliseconds; both stay inside the window.
  if (!/^\d{1,16}$/.test(timestamp)) return { ok: false, reason: "stale_timestamp" };
  const rawTimestamp = Number(timestamp);
  const timestampMs = rawTimestamp > 1_000_000_000_000 ? rawTimestamp : rawTimestamp * 1_000;
  // oxlint-disable-next-line effecttsgo/global-date -- callers may inject `nowMs`; the fallback keeps the pure verifier usable from transport handlers.
  const nowMs = input.nowMs ?? Date.now();
  if (
    !Number.isFinite(timestampMs) ||
    Math.abs(nowMs - timestampMs) > LARK_SIGNATURE_TOLERANCE_MS
  ) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const expected = NodeCrypto.createHash("sha256")
    .update(`${timestamp}${nonce}${secret}${input.rawBody}`, "utf8")
    .digest("hex");
  const encoder = new TextEncoder();
  const expectedBytes = encoder.encode(expected);
  const providedBytes = encoder.encode(signature);
  if (
    expectedBytes.length !== providedBytes.length ||
    !NodeCrypto.timingSafeEqual(expectedBytes, providedBytes)
  ) {
    return { ok: false, reason: "invalid_signature" };
  }

  const seenNonces = input.seenNonces;
  if (seenNonces !== undefined) {
    for (const [key, seenAtMs] of seenNonces) {
      if (nowMs - seenAtMs > LARK_NONCE_TTL_MS) seenNonces.delete(key);
    }
    if (seenNonces.has(nonce)) return { ok: false, reason: "replayed_nonce" };
    while (seenNonces.size >= LARK_NONCE_LIMIT) {
      let oldestKey: string | undefined;
      let oldestMs = Number.POSITIVE_INFINITY;
      for (const [key, seenAtMs] of seenNonces) {
        if (seenAtMs < oldestMs) {
          oldestMs = seenAtMs;
          oldestKey = key;
        }
      }
      if (oldestKey === undefined) break;
      seenNonces.delete(oldestKey);
    }
    seenNonces.set(nonce, nowMs);
  }
  return { ok: true };
};

const redactLarkSecrets = (value: string, secrets: ReadonlyArray<string>): string =>
  secrets.reduce(
    (text, secret) =>
      secret.length === 0
        ? text
        : text
            .split(secret)
            .join("[redacted]")
            .split(encodeURIComponent(secret))
            .join("[redacted]"),
    value,
  );

const describeLarkFailure = (cause: unknown, secrets: ReadonlyArray<string>): string => {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const detail = sanitizeExternalText(raw).slice(0, LARK_ERROR_DETAIL_LIMIT);
  return redactLarkSecrets(detail.length === 0 ? "network request failed" : detail, secrets);
};

const larkProviderDetail = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const detail = sanitizeExternalText(value).slice(0, LARK_ERROR_DETAIL_LIMIT).trim();
  return detail.length === 0 ? undefined : detail;
};

/**
 * Real Feishu / Lark Open API transport. The tenant access token is cached until shortly
 * before it expires; neither the app secret nor the token is ever put into an error message.
 */
export const createHttpLarkTransport = (
  options: HttpLarkTransportOptions,
): LarkConnectorTransport => {
  const appId = options.appId.trim();
  const appSecret = options.appSecret.trim();
  if (appId.length === 0 || appSecret.length === 0) {
    throw larkTransportError("tenantAccessToken", "an app id and app secret are required");
  }
  const secrets = [appSecret];
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_LARK_API_BASE_URL).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? DEFAULT_LARK_TIMEOUT_MS;
  let cachedToken:
    | { readonly token: string; readonly issuedAtMs: number; readonly ttlMs: number }
    | undefined;

  const call = async (
    operation: "tenantAccessToken" | "sendMessage",
    path: string,
    body: Readonly<Record<string, unknown>>,
    token?: string,
  ): Promise<RawRecord> => {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBaseUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      throw larkTransportError(operation, describeLarkFailure(cause, secrets));
    }
    let text: string;
    try {
      text = await response.text();
    } catch (cause) {
      throw larkTransportError(operation, describeLarkFailure(cause, secrets));
    }
    const payload = parseJsonRecord(text);
    if (payload === undefined) {
      throw larkTransportError(
        operation,
        response.ok ? "the Open API returned no JSON body" : `HTTP ${response.status}`,
      );
    }
    const code = typeof payload.code === "number" ? payload.code : asString(payload.code);
    if (!response.ok || (code !== undefined && String(code) !== "0")) {
      const detail = larkProviderDetail(payload.msg);
      throw larkTransportError(
        operation,
        redactLarkSecrets(
          `HTTP ${response.status}${code === undefined ? "" : ` code ${String(code)}`}${detail === undefined ? "" : `: ${detail}`}`,
          secrets,
        ),
      );
    }
    return payload;
  };

  const tenantAccessToken = async (): Promise<string> => {
    // Token expiry tracks elapsed time, so a monotonic clock is enough and immune to clock changes.
    const nowMs = performance.now();
    if (
      cachedToken !== undefined &&
      nowMs - cachedToken.issuedAtMs < cachedToken.ttlMs - LARK_TOKEN_REFRESH_MARGIN_MS
    ) {
      return cachedToken.token;
    }
    const payload = await call(
      "tenantAccessToken",
      "/open-apis/auth/v3/tenant_access_token/internal",
      {
        app_id: appId,
        app_secret: appSecret,
      },
    );
    const token = asString(payload.tenant_access_token);
    if (token === undefined || token.length === 0) {
      throw larkTransportError("tenantAccessToken", "the Open API returned no tenant access token");
    }
    const ttlSeconds =
      typeof payload.expire === "number" && payload.expire > 0
        ? payload.expire
        : DEFAULT_LARK_TOKEN_TTL_SECONDS;
    cachedToken = { token, issuedAtMs: nowMs, ttlMs: ttlSeconds * 1000 };
    if (!secrets.includes(token)) secrets.push(token);
    return token;
  };

  const readSentMessageId = (payload: RawRecord): string => {
    const messageId = asString(asRecord(payload.data)?.message_id);
    if (messageId === undefined || messageId.length === 0) {
      throw larkTransportError("sendMessage", "the Open API returned no message id");
    }
    return messageId;
  };

  return {
    // HTTP webhook mode receives events through the host service, not a subscription.
    onEvent: () => () => {},
    sendMessage: async (input) => {
      const token = await tenantAccessToken();
      const content = JSON.stringify({ text: input.text });
      // A blank reply target would otherwise drop the reply to a top-level send in the chat.
      const replyTarget = input.replyToMessageId?.trim() || input.messageId.trim();
      const replyInThread =
        input.threadId !== undefined || input.topicId !== undefined || input.rootId !== undefined;
      if (replyTarget.length > 0) {
        const payload = await call(
          "sendMessage",
          `/open-apis/im/v1/messages/${encodeURIComponent(replyTarget)}/reply`,
          {
            msg_type: "text",
            content,
            ...(replyInThread ? { reply_in_thread: true } : {}),
            ...(input.uuid !== undefined ? { uuid: input.uuid } : {}),
          },
          token,
        );
        const messageId = readSentMessageId(payload);
        return { messageId, externalMessageId: messageId };
      }
      const payload = await call(
        "sendMessage",
        "/open-apis/im/v1/messages?receive_id_type=chat_id",
        {
          receive_id: input.chatId,
          msg_type: "text",
          content,
          ...(input.uuid !== undefined ? { uuid: input.uuid } : {}),
        },
        token,
      );
      const messageId = readSentMessageId(payload);
      return { messageId, externalMessageId: messageId };
    },
  };
};

export interface LarkNormalizationOptions {
  readonly accountId: string;
  readonly botOpenId?: string | undefined;
  readonly ownerSenderId?: string | undefined;
  readonly allowedSenderIds?: ReadonlyArray<string> | undefined;
  readonly pairingCode?: string | undefined;
  readonly receivedAt?: string | undefined;
}

export type LarkIgnoreReason =
  | "unsupported_event"
  | "missing_sender"
  | "missing_message"
  | "unsupported_chat"
  | "not_addressed";

export interface LarkNormalizedEvent {
  readonly eventId: string;
  readonly event: ConnectorInboundEvent | undefined;
  readonly pairingCodeMatched: boolean;
  readonly ignoredReason?: LarkIgnoreReason | undefined;
}

type RawRecord = Readonly<Record<string, unknown>>;

interface LarkDecodedMention {
  readonly key: string;
  readonly openId?: string | undefined;
  readonly name?: string | undefined;
}

interface LarkDecodedEnvelope {
  readonly eventId: string;
  readonly eventType?: string | undefined;
  readonly senderId?: string | undefined;
  readonly senderType: string;
  readonly senderName?: string | undefined;
  readonly messageId?: string | undefined;
  readonly chatId?: string | undefined;
  readonly chatType: string;
  readonly messageType: string;
  readonly content: string;
  readonly rootId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly mentions: ReadonlyArray<LarkDecodedMention>;
  readonly createTime?: string | undefined;
}

const asRecord = (value: unknown): RawRecord | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RawRecord)
    : undefined;

const asString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
};

const asArray = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const parseJsonRecord = (content: string): RawRecord | undefined => {
  try {
    return asRecord(JSON.parse(content));
  } catch {
    return undefined;
  }
};

const decodeMentions = (raw: unknown): ReadonlyArray<LarkDecodedMention> => {
  const mentions: Array<LarkDecodedMention> = [];
  for (const entry of asArray(raw)) {
    const record = asRecord(entry);
    if (record === undefined) continue;
    const key = asString(record.key);
    if (key === undefined || key.length === 0) continue;
    const idRecord = asRecord(record.id);
    const openId = asString(record.id) ?? asString(idRecord?.open_id) ?? asString(record.open_id);
    const name = asString(record.name);
    mentions.push({
      key,
      ...(openId !== undefined ? { openId } : {}),
      ...(name !== undefined ? { name } : {}),
    });
  }
  return mentions;
};

const decodeLarkEnvelope = (rawEnvelope: unknown): LarkDecodedEnvelope | undefined => {
  const root = asRecord(rawEnvelope);
  if (root === undefined) return undefined;
  const header = asRecord(root.header);
  const event = asRecord(root.event) ?? (header === undefined ? root : undefined);
  if (event === undefined) return undefined;
  const eventId = asString(header?.event_id) ?? asString(event.event_id);
  if (eventId === undefined || eventId.length === 0) return undefined;
  const eventType = asString(header?.event_type) ?? asString(event.event_type);
  const sender = asRecord(event.sender);
  const senderIdRecord = asRecord(sender?.sender_id);
  const senderId =
    asString(senderIdRecord?.open_id) ??
    asString(senderIdRecord?.union_id) ??
    asString(senderIdRecord?.user_id) ??
    asString(sender?.sender_id);
  const senderType = asString(sender?.sender_type) ?? "user";
  const senderName = asString(sender?.sender_name) ?? asString(sender?.name);
  const message = asRecord(event.message);
  return {
    eventId,
    ...(eventType !== undefined ? { eventType } : {}),
    ...(senderId !== undefined ? { senderId } : {}),
    senderType,
    ...(senderName !== undefined ? { senderName } : {}),
    ...(message !== undefined && asString(message.message_id) !== undefined
      ? { messageId: asString(message.message_id) }
      : {}),
    ...(message !== undefined && asString(message.chat_id) !== undefined
      ? { chatId: asString(message.chat_id) }
      : {}),
    chatType: asString(message?.chat_type) ?? "p2p",
    messageType: asString(message?.message_type) ?? "text",
    content: asString(message?.content) ?? "",
    ...(asString(message?.root_id) !== undefined ? { rootId: asString(message?.root_id) } : {}),
    ...(asString(message?.thread_id) !== undefined
      ? { threadId: asString(message?.thread_id) }
      : {}),
    mentions: decodeMentions(message?.mentions),
    ...(asString(message?.create_time) !== undefined
      ? { createTime: asString(message?.create_time) }
      : asString(header?.create_time) !== undefined
        ? { createTime: asString(header?.create_time) }
        : {}),
  };
};

const replaceLarkMentions = (
  text: string,
  mentions: ReadonlyArray<LarkDecodedMention>,
  botOpenId: string | undefined,
): string => {
  let output = text;
  const ordered = [...mentions].sort((left, right) => right.key.length - left.key.length);
  for (const mention of ordered) {
    const replacement =
      botOpenId !== undefined && mention.openId === botOpenId
        ? ""
        : mention.name !== undefined
          ? `@${mention.name}`
          : mention.key;
    output = output.replaceAll(mention.key, replacement);
  }
  return output.trim();
};

const listLarkAttachments = (
  messageType: string,
  parsed: RawRecord | undefined,
): ReadonlyArray<ConnectorAttachment> => {
  if (parsed === undefined) return [];
  if (messageType === "image") {
    const key = asString(parsed.image_key);
    return key === undefined
      ? []
      : [{ attachmentId: key, kind: "image", fileName: "image", mimeType: "image/png" }];
  }
  if (messageType === "file") {
    const key = asString(parsed.file_key);
    return key === undefined
      ? []
      : [
          {
            attachmentId: key,
            kind: "file",
            fileName: asString(parsed.file_name) ?? "file",
            mimeType: "application/octet-stream",
          },
        ];
  }
  if (messageType === "audio") {
    const key = asString(parsed.file_key);
    return key === undefined
      ? []
      : [{ attachmentId: key, kind: "audio", fileName: "audio.opus", mimeType: "audio/ogg" }];
  }
  if (messageType === "media") {
    const key = asString(parsed.file_key);
    return key === undefined
      ? []
      : [
          {
            attachmentId: key,
            kind: "video",
            fileName: asString(parsed.file_name) ?? "video.mp4",
            mimeType: "video/mp4",
          },
        ];
  }
  if (messageType === "sticker") {
    const key = asString(parsed.file_key) ?? asString(parsed.image_key);
    return key === undefined ? [] : [{ attachmentId: key, kind: "sticker", fileName: "sticker" }];
  }
  return [];
};

const extractLarkContent = (
  messageType: string,
  content: string,
  mentions: ReadonlyArray<LarkDecodedMention>,
  botOpenId: string | undefined,
): { readonly text: string; readonly attachments: ReadonlyArray<ConnectorAttachment> } => {
  const parsed = parseJsonRecord(content);
  if (messageType === "text") {
    const text = parsed === undefined ? "" : (asString(parsed.text) ?? "");
    return { text: replaceLarkMentions(text, mentions, botOpenId), attachments: [] };
  }
  if (messageType === "post") {
    const attachments: Array<ConnectorAttachment> = [];
    const lines: Array<string> = [];
    const title = parsed === undefined ? undefined : asString(parsed.title);
    if (title !== undefined && title.length > 0) lines.push(title);
    const rows = parsed !== undefined && Array.isArray(parsed.content) ? parsed.content : [];
    for (const rawRow of rows) {
      const row = Array.isArray(rawRow) ? rawRow : [rawRow];
      let line = "";
      for (const rawNode of row) {
        const node = asRecord(rawNode);
        if (node === undefined) continue;
        const tag = asString(node.tag);
        if (tag === "text") {
          line += asString(node.text) ?? "";
        } else if (tag === "a") {
          const label = asString(node.text) ?? "";
          const href = asString(node.href);
          line +=
            href !== undefined && label !== href
              ? label.length > 0
                ? `${label} (${href})`
                : href
              : label.length > 0
                ? label
                : (href ?? "");
        } else if (tag === "at") {
          const userId = asString(node.user_id);
          if (userId !== undefined && userId === botOpenId) continue;
          const mention = mentions.find((entry) => entry.key === userId || entry.openId === userId);
          line +=
            mention?.name !== undefined
              ? `@${mention.name}`
              : userId !== undefined
                ? `@${userId}`
                : "";
        } else if (tag === "img" || tag === "image") {
          const key = asString(node.image_key) ?? asString(node.file_key);
          if (key !== undefined) {
            attachments.push({
              attachmentId: key,
              kind: "image",
              fileName: "image",
              mimeType: "image/png",
            });
          }
        } else if (tag === "media" || tag === "file") {
          const key = asString(node.file_key);
          if (key !== undefined) {
            attachments.push({
              attachmentId: key,
              kind: tag === "media" ? "video" : "file",
              fileName: asString(node.file_name) ?? (tag === "media" ? "video.mp4" : "file"),
              ...(tag === "media" ? { mimeType: "video/mp4" } : {}),
            });
          }
        }
      }
      if (line.length > 0) lines.push(line);
    }
    return {
      text: replaceLarkMentions(lines.join("\n"), mentions, botOpenId),
      attachments,
    };
  }
  return { text: "", attachments: listLarkAttachments(messageType, parsed) };
};

const isoFromLarkTime = (raw: string | undefined): string => {
  if (raw === undefined || raw.length === 0) {
    return DateTime.formatIso(DateTime.makeUnsafe(0));
  }
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) {
    const ms = numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
    return DateTime.formatIso(DateTime.makeUnsafe(ms));
  }
  return raw.includes("T") ? raw : DateTime.formatIso(DateTime.makeUnsafe(0));
};

export const larkPairingCodeMatches = (rawEnvelope: unknown, pairingCode: string): boolean => {
  const code = pairingCode.trim();
  if (code.length === 0) return false;
  const decoded = decodeLarkEnvelope(rawEnvelope);
  if (decoded === undefined) return false;
  if (decoded.chatType !== "p2p" || decoded.senderType !== "user") return false;
  const { text } = extractLarkContent(
    decoded.messageType,
    decoded.content,
    decoded.mentions,
    undefined,
  );
  return text.trim() === code;
};

export const normalizeLarkEvent = (
  rawEnvelope: unknown,
  options: LarkNormalizationOptions,
): LarkNormalizedEvent | undefined => {
  const decoded = decodeLarkEnvelope(rawEnvelope);
  if (decoded === undefined) return undefined;
  const { eventId } = decoded;
  if (decoded.eventType !== undefined && decoded.eventType !== "im.message.receive_v1") {
    return {
      eventId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "unsupported_event",
    };
  }
  if (decoded.senderId === undefined || decoded.senderId.length === 0) {
    return {
      eventId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "missing_sender",
    };
  }
  if (
    decoded.messageId === undefined ||
    decoded.messageId.length === 0 ||
    decoded.chatId === undefined ||
    decoded.chatId.length === 0
  ) {
    return {
      eventId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "missing_message",
    };
  }
  const { text, attachments } = extractLarkContent(
    decoded.messageType,
    decoded.content,
    decoded.mentions,
    options.botOpenId,
  );
  const fromBot = decoded.senderType !== "user";
  const pairingCode = options.pairingCode?.trim();
  const pairingCodeMatched =
    pairingCode !== undefined &&
    pairingCode.length > 0 &&
    decoded.chatType === "p2p" &&
    !fromBot &&
    text.trim() === pairingCode;
  if (decoded.chatType === "p2p") {
    // Direct messages are addressed to the bot by definition.
  } else if (decoded.chatType === "group") {
    const mentioned =
      options.botOpenId !== undefined &&
      decoded.mentions.some((mention) => mention.openId === options.botOpenId);
    if (!mentioned) {
      return {
        eventId,
        event: undefined,
        pairingCodeMatched: false,
        ignoredReason: "not_addressed",
      };
    }
  } else {
    return {
      eventId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "unsupported_chat",
    };
  }

  const ownerSenderId = options.ownerSenderId;
  const allowedSenderIds = new Set(options.allowedSenderIds ?? []);
  const hasRestrictions = ownerSenderId !== undefined || allowedSenderIds.size > 0;
  let isAllowedSender: boolean;
  if (fromBot) {
    isAllowedSender = false;
  } else if (pairingCodeMatched) {
    isAllowedSender = true;
  } else if (pairingCode !== undefined && pairingCode.length > 0 && ownerSenderId === undefined) {
    isAllowedSender = false;
  } else if (hasRestrictions) {
    isAllowedSender =
      (ownerSenderId !== undefined && decoded.senderId === ownerSenderId) ||
      allowedSenderIds.has(decoded.senderId);
  } else {
    isAllowedSender = true;
  }

  const origin: ConnectorOriginTopic = {
    chatId: decoded.chatId,
    messageId: decoded.messageId,
    ...(decoded.rootId !== undefined ? { rootId: decoded.rootId } : {}),
    ...(decoded.threadId !== undefined ? { threadId: decoded.threadId } : {}),
  };
  const sender: ConnectorSender = {
    senderId: decoded.senderId,
    ...(decoded.senderName !== undefined && decoded.senderName.length > 0
      ? { displayName: decoded.senderName }
      : {}),
    isBot: fromBot,
  };
  const receivedAt = options.receivedAt ?? isoFromLarkTime(decoded.createTime);
  const event: ConnectorInboundEvent = {
    eventId,
    accountId: options.accountId,
    platform: "lark",
    sender,
    origin,
    text: sanitizeExternalText(text),
    attachments,
    receivedAt,
    isAllowedSender,
  };
  return { eventId, event, pairingCodeMatched };
};

export class LarkConnectorAdapter {
  private readonly transport: LarkConnectorTransport;
  private readonly options: LarkNormalizationOptions;

  constructor(transport: LarkConnectorTransport, options: LarkNormalizationOptions) {
    this.transport = transport;
    this.options = options;
  }

  normalizeEvent(rawEnvelope: unknown, receivedAt?: string): LarkNormalizedEvent | undefined {
    return normalizeLarkEvent(rawEnvelope, {
      ...this.options,
      ...(receivedAt !== undefined ? { receivedAt } : {}),
    });
  }

  pairingCodeMatches(rawEnvelope: unknown): boolean {
    return (
      this.options.pairingCode !== undefined &&
      larkPairingCodeMatches(rawEnvelope, this.options.pairingCode)
    );
  }

  subscribe(handler: (rawEnvelope: unknown) => void | Promise<void>): () => void {
    return this.transport.onEvent(handler);
  }

  sendMessage(input: Omit<LarkOutboundMessage, "accountId">): Promise<LarkSendMessageResult> {
    return this.transport.sendMessage({ accountId: this.options.accountId, ...input });
  }
}
