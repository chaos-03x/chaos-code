/**
 * Discord Gateway / REST connector adapter for local bot accounts.
 *
 * Protocol references: Discord API v10 Gateway (Hello/heartbeat, Identify/Resume) and
 * Create Message. Normalized events mirror LocalConnectorContracts so the existing host
 * dedup/outbound ledger can accept them once the platform union includes Discord.
 */
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  sanitizeExternalText,
  type ConnectorAttachment,
  type ConnectorInboundEvent,
  type ConnectorOriginTopic,
  type ConnectorSender,
} from "./LocalConnectorContracts.ts";

const DISCORD_CONNECTOR_PLATFORM = "discord" as const;
export type DiscordConnectorPlatform = typeof DISCORD_CONNECTOR_PLATFORM;

/** Structurally compatible with ConnectorInboundEvent once contracts add "discord". */
export type DiscordConnectorInboundEvent = Omit<ConnectorInboundEvent, "platform"> & {
  readonly platform: DiscordConnectorPlatform;
};

export const DISCORD_GATEWAY_INTENT_BITS = {
  GUILDS: 1 << 0,
  GUILD_MESSAGES: 1 << 9,
  DIRECT_MESSAGES: 1 << 12,
  MESSAGE_CONTENT: 1 << 15,
} as const;

/** GUILDS | GUILD_MESSAGES | DIRECT_MESSAGES | MESSAGE_CONTENT (privileged). */
export const DISCORD_CONNECTOR_INTENTS =
  DISCORD_GATEWAY_INTENT_BITS.GUILDS |
  DISCORD_GATEWAY_INTENT_BITS.GUILD_MESSAGES |
  DISCORD_GATEWAY_INTENT_BITS.DIRECT_MESSAGES |
  DISCORD_GATEWAY_INTENT_BITS.MESSAGE_CONTENT;

const DISCORD_GATEWAY_VERSION = "10";

const DISCORD_PERMISSION_BITS = {
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
} as const;

const DISCORD_REQUIRED_PERMISSIONS =
  DISCORD_PERMISSION_BITS.VIEW_CHANNEL |
  DISCORD_PERMISSION_BITS.SEND_MESSAGES |
  DISCORD_PERMISSION_BITS.READ_MESSAGE_HISTORY |
  DISCORD_PERMISSION_BITS.SEND_MESSAGES_IN_THREADS;

export const discordHasPermissions = (
  permissions: string | number | bigint,
  required: bigint = DISCORD_REQUIRED_PERMISSIONS,
): boolean => {
  try {
    const value = typeof permissions === "bigint" ? permissions : BigInt(permissions);
    return (value & required) === required;
  } catch {
    return false;
  }
};

const DEFAULT_DISCORD_API_BASE_URL = "https://discord.com/api/v10";
const DEFAULT_DISCORD_TIMEOUT_MS = 30_000;
const ERROR_DETAIL_LIMIT = 200;
const DISCORD_MAX_MESSAGE_LENGTH = 2_000;
const DISCORD_MAX_NONCE_LENGTH = 25;

export interface DiscordGatewaySessionStartLimit {
  readonly total: number;
  readonly remaining: number;
  readonly resetAfterMs: number;
  readonly maxConcurrency: number;
}

export interface DiscordGatewayInfo {
  readonly url: string;
  readonly shards?: number | undefined;
  readonly sessionStartLimit?: DiscordGatewaySessionStartLimit | undefined;
}

export interface DiscordOutboundMessage {
  readonly accountId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly replyToMessageId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly rootId?: string | undefined;
  readonly topicId?: string | undefined;
  readonly text: string;
  readonly idempotencyKey?: string | undefined;
}

export interface DiscordSendMessageResult {
  readonly messageId?: string | undefined;
  readonly externalMessageId?: string | undefined;
  readonly sentAt?: string | undefined;
}

export interface DiscordSocketConnection {
  readonly send: (data: string) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly onOpen: (handler: () => void) => void;
  readonly onMessage: (handler: (data: string) => void) => void;
  readonly onClose: (handler: (code: number, reason: string) => void) => void;
  readonly onError: (handler: (error: Error) => void) => void;
}

export interface DiscordConnectorTransport {
  readonly getGateway: () => Promise<DiscordGatewayInfo>;
  readonly connectSocket: (url: string) => DiscordSocketConnection;
  readonly sendMessage: (input: DiscordOutboundMessage) => Promise<DiscordSendMessageResult>;
  readonly identifyData: (intents: number) => Readonly<Record<string, unknown>>;
  readonly resumeData: (sessionId: string, seq: number | null) => Readonly<Record<string, unknown>>;
}

export type DiscordCredentialIssue =
  | "bot_token_missing"
  | "bot_token_invalid_format"
  | "api_base_url_invalid";

export interface DiscordCredentialValidationResult {
  readonly ok: boolean;
  readonly status: "ready" | "missing" | "invalid";
  readonly issues: ReadonlyArray<DiscordCredentialIssue>;
  readonly botTokenConfigured: boolean;
}

export interface DiscordConnectorCredentials {
  readonly botToken: string;
  readonly apiBaseUrl?: string | undefined;
}

export class DiscordTransportError extends Schema.TaggedError<DiscordTransportError>()(
  "DiscordTransportError",
  {
    operation: Schema.Literals(["credentials", "getGateway", "sendMessage"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Discord ${this.operation} failed: ${this.detail}`;
  }
}

const discordTransportError = (
  operation: "credentials" | "getGateway" | "sendMessage",
  detail: string,
): DiscordTransportError => new DiscordTransportError({ operation, detail });

export const isDiscordTransportError = Schema.is(DiscordTransportError);

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const asString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
};

const asNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const asArray = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const isLoopbackHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]" ||
  hostname === "::1";

const isValidDiscordApiBaseUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    if (url.username.length > 0 || url.password.length > 0) return false;
    if (url.search.length > 0 || url.hash.length > 0) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
};

const readConfigString = (
  config: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined => {
  const value = config[key];
  return typeof value === "string" ? value.trim() : undefined;
};

const isValidDiscordBotToken = (value: string): boolean =>
  value.length >= 10 && value.length <= 512 && /^\S+$/u.test(value);

export const validateDiscordConnectorCredentials = (
  config: Readonly<Record<string, unknown>>,
): DiscordCredentialValidationResult => {
  const issues: Array<DiscordCredentialIssue> = [];
  const botToken = readConfigString(config, "botToken") ?? "";
  const botTokenConfigured = botToken.length > 0;
  if (!botTokenConfigured) issues.push("bot_token_missing");
  else if (!isValidDiscordBotToken(botToken)) issues.push("bot_token_invalid_format");
  const rawApiBaseUrl = config.apiBaseUrl;
  if (rawApiBaseUrl !== undefined) {
    if (
      typeof rawApiBaseUrl !== "string" ||
      (rawApiBaseUrl.trim().length > 0 && !isValidDiscordApiBaseUrl(rawApiBaseUrl.trim()))
    ) {
      issues.push("api_base_url_invalid");
    }
  }
  const ok = issues.length === 0;
  const status = ok ? "ready" : !botTokenConfigured ? "missing" : "invalid";
  return { ok, status, issues, botTokenConfigured };
};

export const readDiscordConnectorCredentials = (
  config: Readonly<Record<string, unknown>>,
): DiscordConnectorCredentials | undefined => {
  if (!validateDiscordConnectorCredentials(config).ok) return undefined;
  const botToken = readConfigString(config, "botToken");
  if (botToken === undefined) return undefined;
  const apiBaseUrl = readConfigString(config, "apiBaseUrl");
  return {
    botToken,
    ...(apiBaseUrl !== undefined && apiBaseUrl.length > 0 ? { apiBaseUrl } : {}),
  };
};

export const redactDiscordConnectorSecrets = (
  value: string,
  secrets: ReadonlyArray<string>,
): string =>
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

const describeDiscordFailure = (cause: unknown, secrets: ReadonlyArray<string>): string => {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const detail = sanitizeExternalText(raw).slice(0, ERROR_DETAIL_LIMIT);
  return redactDiscordConnectorSecrets(
    detail.length === 0 ? "network request failed" : detail,
    secrets,
  );
};

const parseJsonRecord = (text: string): Readonly<Record<string, unknown>> | undefined => {
  try {
    return asRecord(JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
};

const discordProviderDetail = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const detail = sanitizeExternalText(value).slice(0, ERROR_DETAIL_LIMIT).trim();
  return detail.length === 0 ? undefined : detail;
};

export const normalizeDiscordGatewayUrl = (
  rawUrl: string,
  version: string = DISCORD_GATEWAY_VERSION,
): string => {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw discordTransportError("getGateway", "Discord returned an invalid gateway URL.");
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw discordTransportError("getGateway", "Discord returned an invalid gateway URL.");
  }
  if (url.protocol !== "wss:" && !(url.protocol === "ws:" && isLoopbackHost(url.hostname))) {
    throw discordTransportError("getGateway", "Discord returned an invalid gateway URL.");
  }
  url.searchParams.set("v", version);
  url.searchParams.set("encoding", "json");
  return url.toString();
};

const createDiscordWebSocketConnection = (url: string): DiscordSocketConnection => {
  const socket = new WebSocket(url);
  return {
    send: (data) => {
      socket.send(data);
    },
    close: (code, reason) => {
      try {
        socket.close(code, reason);
      } catch {
        return;
      }
    },
    onOpen: (handler) => {
      socket.addEventListener("open", () => handler());
    },
    onMessage: (handler) => {
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string") handler(event.data);
      });
    },
    onClose: (handler) => {
      socket.addEventListener("close", (event) => handler(event.code, event.reason));
    },
    onError: (handler) => {
      socket.addEventListener("error", () =>
        handler(new Error("Discord socket connection failed.")),
      );
    },
  };
};

export interface HttpDiscordTransportOptions {
  readonly botToken: string;
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
  readonly socketFactory?: ((url: string) => DiscordSocketConnection) | undefined;
}

/**
 * Real Discord REST/Gateway transport. The bot token lives only in the Authorization header
 * and Identify/Resume data; errors and status snapshots are scrubbed of it.
 */
export const createHttpDiscordTransport = (
  options: HttpDiscordTransportOptions,
): DiscordConnectorTransport => {
  const validation = validateDiscordConnectorCredentials({
    botToken: options.botToken,
    ...(options.apiBaseUrl !== undefined ? { apiBaseUrl: options.apiBaseUrl } : {}),
  });
  if (!validation.ok) {
    throw discordTransportError(
      "credentials",
      "Discord connector credentials are missing or invalid.",
    );
  }
  const botToken = options.botToken.trim();
  const secrets = [botToken];
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiBaseUrl = (options.apiBaseUrl?.trim() || DEFAULT_DISCORD_API_BASE_URL).replace(
    /\/+$/u,
    "",
  );
  const timeoutMs = options.timeoutMs ?? DEFAULT_DISCORD_TIMEOUT_MS;
  const socketFactory = options.socketFactory ?? createDiscordWebSocketConnection;

  const request = async (
    operation: "getGateway" | "sendMessage",
    method: "GET" | "POST",
    path: string,
    body?: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> => {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBaseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bot ${botToken}`,
          ...(body !== undefined ? { "content-type": "application/json; charset=utf-8" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      throw discordTransportError(operation, describeDiscordFailure(cause, secrets));
    }
    let text: string;
    try {
      text = await response.text();
    } catch (cause) {
      throw discordTransportError(operation, describeDiscordFailure(cause, secrets));
    }
    const payload = parseJsonRecord(text);
    if (!response.ok) {
      const code = asNumber(payload?.code);
      const detail = discordProviderDetail(payload?.message);
      throw discordTransportError(
        operation,
        redactDiscordConnectorSecrets(
          `HTTP ${response.status}${code !== undefined ? ` code ${String(code)}` : ""}${detail === undefined ? "" : `: ${detail}`}`,
          secrets,
        ),
      );
    }
    if (payload === undefined) {
      throw discordTransportError(operation, "Discord returned no JSON body");
    }
    return payload;
  };

  return {
    getGateway: async () => {
      const payload = await request("getGateway", "GET", "/gateway/bot");
      const rawUrl = asString(payload.url);
      if (rawUrl === undefined || rawUrl.length === 0) {
        throw discordTransportError("getGateway", "Discord returned no gateway URL");
      }
      const url = normalizeDiscordGatewayUrl(rawUrl);
      const shards = asNumber(payload.shards);
      const rawLimit = asRecord(payload.session_start_limit);
      const total = asNumber(rawLimit?.total);
      const remaining = asNumber(rawLimit?.remaining);
      const resetAfterMs = asNumber(rawLimit?.reset_after);
      const maxConcurrency = asNumber(rawLimit?.max_concurrency);
      const sessionStartLimit =
        total !== undefined &&
        remaining !== undefined &&
        resetAfterMs !== undefined &&
        maxConcurrency !== undefined
          ? { total, remaining, resetAfterMs, maxConcurrency }
          : undefined;
      return {
        url,
        ...(shards !== undefined ? { shards } : {}),
        ...(sessionStartLimit !== undefined ? { sessionStartLimit } : {}),
      };
    },
    connectSocket: (url) => socketFactory(url),
    sendMessage: async (input) => {
      const channelId = input.chatId.trim();
      if (channelId.length === 0) {
        throw discordTransportError("sendMessage", "Discord reply channel must not be empty");
      }
      if (input.text.trim().length === 0) {
        throw discordTransportError("sendMessage", "Discord reply text must not be empty");
      }
      if (input.text.length > DISCORD_MAX_MESSAGE_LENGTH) {
        throw discordTransportError(
          "sendMessage",
          "Discord reply exceeds the 2000-character message limit",
        );
      }
      const replyTarget = firstNonEmpty([input.replyToMessageId, input.messageId]);
      const nonce = resolveDiscordNonce(input);
      const payload = await request(
        "sendMessage",
        "POST",
        `/channels/${encodeURIComponent(channelId)}/messages`,
        {
          content: input.text,
          allowed_mentions: { parse: [], replied_user: false },
          ...(nonce !== undefined ? { nonce, enforce_nonce: true } : {}),
          ...(replyTarget !== undefined
            ? {
                message_reference: {
                  message_id: replyTarget,
                  fail_if_not_exists: false,
                },
              }
            : {}),
        },
      );
      const messageId = asString(payload.id)?.trim();
      if (messageId === undefined || messageId.length === 0) {
        throw discordTransportError("sendMessage", "Discord returned no message id");
      }
      const sentAt = asString(payload.timestamp);
      return {
        messageId,
        externalMessageId: messageId,
        ...(sentAt !== undefined && sentAt.length > 0 ? { sentAt } : {}),
      };
    },
    identifyData: (intents) => ({
      token: botToken,
      intents,
      properties: {
        os: "node",
        browser: "chaos-code",
        device: "chaos-code",
      },
    }),
    resumeData: (sessionId, seq) => ({
      token: botToken,
      session_id: sessionId,
      seq,
    }),
  };
};

const firstNonEmpty = (values: ReadonlyArray<string | undefined>): string | undefined => {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed !== undefined && trimmed.length > 0) return trimmed;
  }
  return undefined;
};

const resolveDiscordNonce = (input: DiscordOutboundMessage): string | undefined => {
  const explicit = input.idempotencyKey?.trim();
  if (
    explicit !== undefined &&
    explicit.length > 0 &&
    explicit.length <= DISCORD_MAX_NONCE_LENGTH
  ) {
    return explicit;
  }
  const fallback = input.messageId.trim();
  if (fallback.length > 0 && fallback.length <= DISCORD_MAX_NONCE_LENGTH) return fallback;
  return undefined;
};

export interface DiscordNormalizationOptions {
  readonly accountId: string;
  readonly botUserId?: string | undefined;
  readonly botApplicationId?: string | undefined;
  readonly ownerSenderId?: string | undefined;
  readonly allowedSenderIds?: ReadonlyArray<string> | undefined;
  readonly pairingCode?: string | undefined;
  readonly receivedAt?: string | undefined;
  readonly allowedGuildIds?: ReadonlyArray<string> | undefined;
  readonly allowedChannelIds?: ReadonlyArray<string> | undefined;
  readonly allowDirectMessages?: boolean | undefined;
}

export type DiscordIgnoreReason =
  | "missing_message"
  | "missing_sender"
  | "missing_channel"
  | "self_message"
  | "bot_message"
  | "webhook_message"
  | "unsupported_message_type"
  | "empty_message"
  | "unsupported_chat"
  | "not_addressed"
  | "guild_not_allowed"
  | "channel_not_allowed"
  | "direct_messages_disabled";

export interface DiscordNormalizedMessage {
  readonly eventId: string;
  readonly event: DiscordConnectorInboundEvent | undefined;
  readonly pairingCodeMatched: boolean;
  readonly ignoredReason?: DiscordIgnoreReason | undefined;
}

const discordAttachmentKind = (contentType: string | undefined): string => {
  const mime = contentType?.toLowerCase() ?? "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "file";
};

const listDiscordAttachments = (
  message: Readonly<Record<string, unknown>>,
): ReadonlyArray<ConnectorAttachment> => {
  const attachments: Array<ConnectorAttachment> = [];
  for (const rawAttachment of asArray(message.attachments)) {
    const attachment = asRecord(rawAttachment);
    if (attachment === undefined) continue;
    const attachmentId = asString(attachment.id);
    if (attachmentId === undefined || attachmentId.length === 0) continue;
    const contentType = asString(attachment.content_type)?.trim();
    const fileName = asString(attachment.filename);
    attachments.push({
      attachmentId,
      kind: discordAttachmentKind(contentType),
      ...(fileName !== undefined && fileName.length > 0 ? { fileName } : {}),
      ...(contentType !== undefined && contentType.length > 0 ? { mimeType: contentType } : {}),
    });
  }
  return attachments;
};

const hasDiscordBotMention = (
  message: Readonly<Record<string, unknown>>,
  text: string,
  botUserId: string | undefined,
): boolean => {
  if (botUserId === undefined || botUserId.length === 0) return false;
  for (const rawMention of asArray(message.mentions)) {
    const mention = asRecord(rawMention);
    if (mention !== undefined && asString(mention.id) === botUserId) return true;
  }
  const escaped = botUserId.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`<@!?${escaped}>`, "u").test(text);
};

export const normalizeDiscordMessageCreate = (
  rawMessage: unknown,
  options: DiscordNormalizationOptions,
): DiscordNormalizedMessage | undefined => {
  const message = asRecord(rawMessage);
  if (message === undefined) return undefined;
  const messageId = asString(message.id)?.trim();
  if (messageId === undefined || messageId.length === 0) return undefined;
  const ignored = (ignoredReason: DiscordIgnoreReason): DiscordNormalizedMessage => ({
    eventId: messageId,
    event: undefined,
    pairingCodeMatched: false,
    ignoredReason,
  });
  const author = asRecord(message.author);
  const senderId = asString(author?.id)?.trim();
  if (author === undefined || senderId === undefined || senderId.length === 0) {
    return ignored("missing_sender");
  }
  const botUserId = options.botUserId?.trim();
  if (botUserId !== undefined && botUserId.length > 0 && senderId === botUserId) {
    return ignored("self_message");
  }
  if (message.webhook_id !== undefined) return ignored("webhook_message");
  if (author.bot === true || author.system === true) return ignored("bot_message");
  const messageType = asNumber(message.type);
  if (messageType !== undefined && messageType !== 0 && messageType !== 19) {
    return ignored("unsupported_message_type");
  }
  const channelId = asString(message.channel_id)?.trim();
  if (channelId === undefined || channelId.length === 0) return ignored("missing_channel");
  const guildId = asString(message.guild_id)?.trim();
  const isDirect = guildId === undefined || guildId.length === 0;
  if (isDirect) {
    if (options.allowDirectMessages === false) return ignored("direct_messages_disabled");
  } else if (
    options.allowedGuildIds !== undefined &&
    options.allowedGuildIds.length > 0 &&
    (guildId === undefined || !options.allowedGuildIds.includes(guildId))
  ) {
    return ignored("guild_not_allowed");
  }
  if (
    options.allowedChannelIds !== undefined &&
    options.allowedChannelIds.length > 0 &&
    !options.allowedChannelIds.includes(channelId)
  ) {
    return ignored("channel_not_allowed");
  }
  const rawText = asString(message.content) ?? "";
  if (!isDirect && !hasDiscordBotMention(message, rawText, botUserId)) {
    return ignored("not_addressed");
  }
  const pairingCode = options.pairingCode?.trim();
  const pairingCodeMatched =
    pairingCode !== undefined &&
    pairingCode.length > 0 &&
    isDirect &&
    rawText.trim() === pairingCode;
  const ownerSenderId = options.ownerSenderId?.trim();
  const allowedSenderIds = new Set(options.allowedSenderIds ?? []);
  const hasRestrictions =
    (ownerSenderId !== undefined && ownerSenderId.length > 0) || allowedSenderIds.size > 0;
  let isAllowedSender: boolean;
  if (pairingCodeMatched) {
    isAllowedSender = true;
  } else if (
    pairingCode !== undefined &&
    pairingCode.length > 0 &&
    (ownerSenderId === undefined || ownerSenderId.length === 0)
  ) {
    isAllowedSender = false;
  } else if (hasRestrictions) {
    isAllowedSender =
      (ownerSenderId !== undefined && ownerSenderId.length > 0 && senderId === ownerSenderId) ||
      allowedSenderIds.has(senderId);
  } else {
    isAllowedSender = true;
  }
  const attachments = listDiscordAttachments(message);
  const text = sanitizeExternalText(rawText);
  if (text.trim().length === 0 && attachments.length === 0) return ignored("empty_message");
  const origin: ConnectorOriginTopic = {
    chatId: channelId,
    messageId,
  };
  const member = asRecord(message.member);
  const username = asString(author.username);
  const displayName = asString(member?.nick) ?? asString(author.global_name) ?? username;
  const sender: ConnectorSender = {
    senderId,
    ...(displayName !== undefined && displayName.length > 0 ? { displayName } : {}),
    ...(username !== undefined && username.length > 0 ? { username } : {}),
    isBot: false,
  };
  const receivedAt =
    options.receivedAt ??
    asString(message.timestamp)?.trim() ??
    DateTime.formatIso(DateTime.makeUnsafe(0));
  const event: DiscordConnectorInboundEvent = {
    eventId: messageId,
    accountId: options.accountId,
    platform: DISCORD_CONNECTOR_PLATFORM,
    sender,
    origin,
    text,
    attachments,
    receivedAt,
    isAllowedSender,
  };
  return { eventId: messageId, event, pairingCodeMatched };
};
