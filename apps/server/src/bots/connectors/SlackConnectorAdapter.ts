/**
 * Slack Socket Mode / Web API connector adapter for local bot accounts.
 *
 * Protocol references: Slack Socket Mode (`apps.connections.open`, envelope ACKs) and
 * `chat.postMessage`. Normalized events mirror LocalConnectorContracts so the existing
 * host dedup/outbound ledger can accept them once the platform union includes Slack.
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

const SLACK_CONNECTOR_PLATFORM = "slack" as const;
export type SlackConnectorPlatform = typeof SLACK_CONNECTOR_PLATFORM;

/** Structurally compatible with ConnectorInboundEvent once contracts add "slack". */
export type SlackConnectorInboundEvent = Omit<ConnectorInboundEvent, "platform"> & {
  readonly platform: SlackConnectorPlatform;
};

const DEFAULT_SLACK_API_BASE_URL = "https://slack.com";
const DEFAULT_SLACK_TIMEOUT_MS = 30_000;
const ERROR_DETAIL_LIMIT = 200;
const SLACK_APP_TOKEN_PATTERN = /^xapp-[A-Za-z0-9_-]{8,}$/u;
const SLACK_BOT_TOKEN_PATTERN = /^xoxb-[A-Za-z0-9_-]{8,}$/u;

export interface SlackOutboundMessage {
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

export interface SlackSendMessageResult {
  readonly messageId?: string | undefined;
  readonly externalMessageId?: string | undefined;
  readonly sentAt?: string | undefined;
}

export interface SlackSocketConnection {
  readonly send: (data: string) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly onOpen: (handler: () => void) => void;
  readonly onMessage: (handler: (data: string) => void) => void;
  readonly onClose: (handler: (code: number, reason: string) => void) => void;
  readonly onError: (handler: (error: Error) => void) => void;
}

export interface SlackConnectorTransport {
  readonly openSocketUrl: () => Promise<string>;
  readonly connectSocket: (url: string) => SlackSocketConnection;
  readonly sendMessage: (input: SlackOutboundMessage) => Promise<SlackSendMessageResult>;
}

export type SlackCredentialIssue =
  | "app_token_missing"
  | "app_token_invalid_format"
  | "bot_token_missing"
  | "bot_token_invalid_format"
  | "api_base_url_invalid";

export interface SlackCredentialValidationResult {
  readonly ok: boolean;
  readonly status: "ready" | "missing" | "invalid";
  readonly issues: ReadonlyArray<SlackCredentialIssue>;
  readonly appTokenConfigured: boolean;
  readonly botTokenConfigured: boolean;
}

export interface SlackConnectorCredentials {
  readonly appToken: string;
  readonly botToken: string;
  readonly apiBaseUrl?: string | undefined;
}

export class SlackTransportError extends Schema.TaggedError<SlackTransportError>()(
  "SlackTransportError",
  {
    operation: Schema.Literals(["credentials", "openSocketUrl", "sendMessage"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Slack ${this.operation} failed: ${this.detail}`;
  }
}

const slackTransportError = (
  operation: "credentials" | "openSocketUrl" | "sendMessage",
  detail: string,
): SlackTransportError => new SlackTransportError({ operation, detail });

export const isSlackTransportError = Schema.is(SlackTransportError);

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

const isValidSlackApiBaseUrl = (value: string): boolean => {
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

export const validateSlackConnectorCredentials = (
  config: Readonly<Record<string, unknown>>,
): SlackCredentialValidationResult => {
  const issues: Array<SlackCredentialIssue> = [];
  const appToken = readConfigString(config, "appToken") ?? "";
  const botToken = readConfigString(config, "botToken") ?? "";
  const appTokenConfigured = appToken.length > 0;
  const botTokenConfigured = botToken.length > 0;
  if (!appTokenConfigured) issues.push("app_token_missing");
  else if (!SLACK_APP_TOKEN_PATTERN.test(appToken)) issues.push("app_token_invalid_format");
  if (!botTokenConfigured) issues.push("bot_token_missing");
  else if (!SLACK_BOT_TOKEN_PATTERN.test(botToken)) issues.push("bot_token_invalid_format");
  const rawApiBaseUrl = config.apiBaseUrl;
  if (rawApiBaseUrl !== undefined) {
    if (
      typeof rawApiBaseUrl !== "string" ||
      (rawApiBaseUrl.trim().length > 0 && !isValidSlackApiBaseUrl(rawApiBaseUrl.trim()))
    ) {
      issues.push("api_base_url_invalid");
    }
  }
  const ok = issues.length === 0;
  const status = ok ? "ready" : !appTokenConfigured || !botTokenConfigured ? "missing" : "invalid";
  return { ok, status, issues, appTokenConfigured, botTokenConfigured };
};

export const readSlackConnectorCredentials = (
  config: Readonly<Record<string, unknown>>,
): SlackConnectorCredentials | undefined => {
  if (!validateSlackConnectorCredentials(config).ok) return undefined;
  const appToken = readConfigString(config, "appToken");
  const botToken = readConfigString(config, "botToken");
  if (appToken === undefined || botToken === undefined) return undefined;
  const apiBaseUrl = readConfigString(config, "apiBaseUrl");
  return {
    appToken,
    botToken,
    ...(apiBaseUrl !== undefined && apiBaseUrl.length > 0 ? { apiBaseUrl } : {}),
  };
};

export const redactSlackConnectorSecrets = (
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

const describeSlackFailure = (cause: unknown, secrets: ReadonlyArray<string>): string => {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const detail = sanitizeExternalText(raw).slice(0, ERROR_DETAIL_LIMIT);
  return redactSlackConnectorSecrets(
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

const slackProviderDetail = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const detail = sanitizeExternalText(value).slice(0, ERROR_DETAIL_LIMIT).trim();
  return detail.length === 0 ? undefined : detail;
};

const createSlackWebSocketConnection = (url: string): SlackSocketConnection => {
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
      socket.addEventListener("error", () => handler(new Error("Slack socket connection failed.")));
    },
  };
};

export interface HttpSlackTransportOptions {
  readonly appToken: string;
  readonly botToken: string;
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
  readonly socketFactory?: ((url: string) => SlackSocketConnection) | undefined;
}

/**
 * Real Slack Web API / Socket Mode transport. Tokens live only in request headers and are
 * scrubbed from every error; the temporary Socket Mode URL ticket never enters status/errors.
 */
export const createHttpSlackTransport = (
  options: HttpSlackTransportOptions,
): SlackConnectorTransport => {
  const validation = validateSlackConnectorCredentials({
    appToken: options.appToken,
    botToken: options.botToken,
    ...(options.apiBaseUrl !== undefined ? { apiBaseUrl: options.apiBaseUrl } : {}),
  });
  if (!validation.ok) {
    throw slackTransportError("credentials", "Slack connector credentials are missing or invalid.");
  }
  const appToken = options.appToken.trim();
  const botToken = options.botToken.trim();
  const secrets = [appToken, botToken];
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiBaseUrl = (options.apiBaseUrl?.trim() || DEFAULT_SLACK_API_BASE_URL).replace(
    /\/+$/u,
    "",
  );
  const timeoutMs = options.timeoutMs ?? DEFAULT_SLACK_TIMEOUT_MS;
  const socketFactory = options.socketFactory ?? createSlackWebSocketConnection;

  const call = async (
    operation: "openSocketUrl" | "sendMessage",
    path: string,
    token: string,
    contentType: string,
    body?: string,
  ): Promise<Readonly<Record<string, unknown>>> => {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBaseUrl}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": contentType,
        },
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      throw slackTransportError(operation, describeSlackFailure(cause, secrets));
    }
    let text: string;
    try {
      text = await response.text();
    } catch (cause) {
      throw slackTransportError(operation, describeSlackFailure(cause, secrets));
    }
    const payload = parseJsonRecord(text);
    if (payload === undefined) {
      throw slackTransportError(
        operation,
        response.ok ? "Slack returned no JSON body" : `HTTP ${response.status}`,
      );
    }
    if (!response.ok || payload.ok !== true) {
      const detail = slackProviderDetail(payload.error);
      throw slackTransportError(
        operation,
        redactSlackConnectorSecrets(
          `HTTP ${response.status}${detail === undefined ? "" : `: ${detail}`}`,
          secrets,
        ),
      );
    }
    return payload;
  };

  return {
    openSocketUrl: async () => {
      const payload = await call(
        "openSocketUrl",
        "/api/apps.connections.open",
        appToken,
        "application/x-www-form-urlencoded",
      );
      const url = payload.url;
      if (typeof url !== "string" || url.length === 0) {
        throw slackTransportError("openSocketUrl", "Slack returned no Socket Mode URL");
      }
      try {
        if (new URL(url).protocol !== "wss:") {
          throw slackTransportError("openSocketUrl", "Slack returned an invalid Socket Mode URL");
        }
      } catch (cause) {
        if (isSlackTransportError(cause)) throw cause;
        throw slackTransportError("openSocketUrl", "Slack returned an invalid Socket Mode URL");
      }
      return url;
    },
    connectSocket: (url) => socketFactory(url),
    sendMessage: async (input) => {
      const channel = input.chatId.trim();
      if (channel.length === 0) {
        throw slackTransportError("sendMessage", "Slack reply channel must not be empty");
      }
      if (input.text.trim().length === 0) {
        throw slackTransportError("sendMessage", "Slack reply text must not be empty");
      }
      const threadTs = firstNonEmpty([
        input.threadId,
        input.rootId,
        input.replyToMessageId,
        input.messageId,
      ]);
      const payload = await call(
        "sendMessage",
        "/api/chat.postMessage",
        botToken,
        "application/json; charset=utf-8",
        JSON.stringify({
          channel,
          text: input.text,
          ...(threadTs !== undefined ? { thread_ts: threadTs } : {}),
        }),
      );
      const ts = asString(payload.ts)?.trim();
      if (ts === undefined || ts.length === 0) {
        throw slackTransportError("sendMessage", "Slack returned no message timestamp");
      }
      const sentAt = isoFromSlackTimestamp(ts);
      return {
        messageId: ts,
        externalMessageId: ts,
        ...(sentAt !== undefined ? { sentAt } : {}),
      };
    },
  };
};

const firstNonEmpty = (values: ReadonlyArray<string | undefined>): string | undefined => {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed !== undefined && trimmed.length > 0) return trimmed;
  }
  return undefined;
};

const isoFromSlackTimestamp = (raw: string | undefined): string | undefined => {
  if (raw === undefined || raw.trim().length === 0) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return DateTime.formatIso(DateTime.makeUnsafe(Math.round(seconds * 1000)));
};

const isoFromSlackEventTime = (raw: unknown): string | undefined => {
  const value = asNumber(raw);
  if (value === undefined || value < 0) return undefined;
  const ms =
    value > 1_000_000_000_000_000
      ? value / 1_000
      : value > 1_000_000_000_000
        ? value
        : value * 1_000;
  return DateTime.formatIso(DateTime.makeUnsafe(ms));
};

export interface SlackNormalizationOptions {
  readonly accountId: string;
  readonly botUserId?: string | undefined;
  readonly botUsername?: string | undefined;
  readonly ownerSenderId?: string | undefined;
  readonly allowedSenderIds?: ReadonlyArray<string> | undefined;
  readonly pairingCode?: string | undefined;
  readonly receivedAt?: string | undefined;
}

export type SlackIgnoreReason =
  | "unsupported_event"
  | "missing_event_id"
  | "missing_sender"
  | "missing_message"
  | "missing_chat"
  | "unsupported_chat"
  | "not_addressed"
  | "duplicate_mention_event"
  | "self_message"
  | "bot_message"
  | "ignored_subtype"
  | "empty_message";

export interface SlackNormalizedEnvelope {
  readonly envelopeId?: string | undefined;
  readonly eventId: string;
  readonly event: SlackConnectorInboundEvent | undefined;
  readonly pairingCodeMatched: boolean;
  readonly ignoredReason?: SlackIgnoreReason | undefined;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const hasSlackBotMention = (
  text: string,
  botUserId: string | undefined,
  botUsername: string | undefined,
): boolean => {
  const mentionPattern = /<@([^>|]+)(?:\|([^>]+))?>/gu;
  for (const match of text.matchAll(mentionPattern)) {
    const id = match[1]?.trim();
    const label = match[2]?.trim().replace(/^@/u, "").toLowerCase();
    if (botUserId !== undefined && id === botUserId) return true;
    if (botUsername !== undefined && label === botUsername) return true;
  }
  if (botUsername !== undefined) {
    const plainMention = new RegExp(`(?:^|\\s)@${escapeRegExp(botUsername)}(?:\\b|$)`, "iu");
    if (plainMention.test(text)) return true;
  }
  return false;
};

const slackAttachmentKind = (
  mimeType: string | undefined,
  fileType: string | undefined,
): string => {
  const mime = mimeType?.toLowerCase() ?? "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (fileType === "png" || fileType === "jpg" || fileType === "jpeg" || fileType === "gif") {
    return "image";
  }
  return "file";
};

const listSlackAttachments = (
  event: Readonly<Record<string, unknown>>,
): ReadonlyArray<ConnectorAttachment> => {
  const attachments: Array<ConnectorAttachment> = [];
  for (const rawFile of asArray(event.files)) {
    const file = asRecord(rawFile);
    if (file === undefined) continue;
    const attachmentId = asString(file.id) ?? asString(file.file_id);
    if (attachmentId === undefined || attachmentId.length === 0) continue;
    const mimeType = asString(file.mimetype)?.trim();
    const fileName = asString(file.name) ?? asString(file.title);
    attachments.push({
      attachmentId,
      kind: slackAttachmentKind(mimeType, asString(file.filetype)),
      ...(fileName !== undefined && fileName.length > 0 ? { fileName } : {}),
      ...(mimeType !== undefined && mimeType.length > 0 ? { mimeType } : {}),
    });
  }
  return attachments;
};

const ALLOWED_MESSAGE_SUBTYPES: ReadonlySet<string> = new Set([
  "file_share",
  "thread_broadcast",
  "me_message",
]);

export const normalizeSlackEnvelope = (
  rawEnvelope: unknown,
  options: SlackNormalizationOptions,
): SlackNormalizedEnvelope | undefined => {
  const root = asRecord(rawEnvelope);
  if (root === undefined) return undefined;
  const rootType = asString(root.type);
  if (rootType !== undefined && rootType !== "events_api") return undefined;
  const payload = asRecord(root.payload) ?? (asRecord(root.event) !== undefined ? root : undefined);
  if (payload === undefined) return undefined;
  const envelopeId = asString(root.envelope_id) ?? asString(payload.envelope_id);
  const rawEvent = asRecord(payload.event);
  if (rawEvent === undefined) {
    const eventId = asString(payload.event_id) ?? asString(root.event_id);
    if (eventId === undefined) return undefined;
    return {
      ...(envelopeId !== undefined ? { envelopeId } : {}),
      eventId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "unsupported_event",
    };
  }
  const eventType = asString(rawEvent.type);
  const channel = asString(rawEvent.channel) ?? asString(rawEvent.channel_id);
  const ts = asString(rawEvent.ts) ?? asString(rawEvent.event_ts);
  const fallbackEventId =
    channel !== undefined && ts !== undefined ? `slack:${channel}:${ts}` : undefined;
  const eventId =
    asString(payload.event_id) ??
    asString(root.event_id) ??
    asString(rawEvent.client_msg_id) ??
    fallbackEventId;
  if (eventId === undefined) {
    return {
      ...(envelopeId !== undefined ? { envelopeId } : {}),
      eventId: "unknown",
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "missing_event_id",
    };
  }
  const ignored = (ignoredReason: SlackIgnoreReason): SlackNormalizedEnvelope => ({
    ...(envelopeId !== undefined ? { envelopeId } : {}),
    eventId,
    event: undefined,
    pairingCodeMatched: false,
    ignoredReason,
  });
  if (eventType !== "message" && eventType !== "app_mention") {
    return ignored("unsupported_event");
  }
  const subtype = asString(rawEvent.subtype);
  const botUserId = options.botUserId?.trim();
  const botUsername = options.botUsername?.trim().replace(/^@/u, "").toLowerCase();
  const senderId = asString(rawEvent.user) ?? asString(rawEvent.bot_id);
  const isSelf =
    botUserId !== undefined &&
    botUserId.length > 0 &&
    senderId !== undefined &&
    senderId === botUserId;
  if (isSelf) return ignored("self_message");
  if (
    rawEvent.bot_id !== undefined ||
    subtype === "bot_message" ||
    senderId === "USLACKBOT" ||
    (asString(rawEvent.app_id) !== undefined && senderId === undefined)
  ) {
    return ignored("bot_message");
  }
  if (eventType === "message" && subtype !== undefined && !ALLOWED_MESSAGE_SUBTYPES.has(subtype)) {
    return ignored("ignored_subtype");
  }
  if (senderId === undefined || senderId.length === 0) return ignored("missing_sender");
  if (channel === undefined || channel.length === 0) return ignored("missing_chat");
  if (ts === undefined || ts.length === 0) return ignored("missing_message");
  const channelType = asString(rawEvent.channel_type);
  const isDirect = channelType === "im" || (channelType === undefined && channel.startsWith("D"));
  if (
    channelType !== undefined &&
    channelType !== "im" &&
    channelType !== "channel" &&
    channelType !== "group" &&
    channelType !== "mpim"
  ) {
    return ignored("unsupported_chat");
  }
  const rawText = asString(rawEvent.text) ?? "";
  if (eventType === "app_mention") {
    // app_mention is already addressed to the bot and owns directed channel mentions.
  } else if (!isDirect) {
    // Slack sends both app_mention and message.* for one channel mention; message.* steps aside.
    if (hasSlackBotMention(rawText, botUserId, botUsername)) {
      return ignored("duplicate_mention_event");
    }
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
  const attachments = listSlackAttachments(rawEvent);
  const text = sanitizeExternalText(rawText);
  if (text.trim().length === 0 && attachments.length === 0) {
    return ignored("empty_message");
  }
  const threadTs = asString(rawEvent.thread_ts)?.trim();
  const origin: ConnectorOriginTopic = {
    chatId: channel,
    messageId: ts,
    ...(threadTs !== undefined && threadTs.length > 0 ? { threadId: threadTs } : {}),
  };
  const username = asString(rawEvent.username) ?? asString(rawEvent.user_name);
  const displayName = asString(rawEvent.display_name) ?? asString(rawEvent.real_name);
  const sender: ConnectorSender = {
    senderId,
    ...(displayName !== undefined && displayName.length > 0 ? { displayName } : {}),
    ...(username !== undefined && username.length > 0 ? { username } : {}),
    isBot: false,
  };
  const receivedAt =
    options.receivedAt ??
    isoFromSlackEventTime(payload.event_time ?? root.event_time) ??
    isoFromSlackTimestamp(ts) ??
    DateTime.formatIso(DateTime.makeUnsafe(0));
  const event: SlackConnectorInboundEvent = {
    eventId,
    accountId: options.accountId,
    platform: SLACK_CONNECTOR_PLATFORM,
    sender,
    origin,
    text,
    attachments,
    receivedAt,
    isAllowedSender,
  };
  return {
    ...(envelopeId !== undefined ? { envelopeId } : {}),
    eventId,
    event,
    pairingCodeMatched,
  };
};

const slackPairingCodeMatches = (rawEnvelope: unknown, pairingCode: string): boolean => {
  const code = pairingCode.trim();
  if (code.length === 0) return false;
  const normalized = normalizeSlackEnvelope(rawEnvelope, {
    accountId: "pairing-check",
    pairingCode: code,
  });
  return normalized?.pairingCodeMatched === true;
};

export class SlackConnectorAdapter {
  private readonly transport: SlackConnectorTransport;
  private readonly options: SlackNormalizationOptions;

  constructor(transport: SlackConnectorTransport, options: SlackNormalizationOptions) {
    this.transport = transport;
    this.options = options;
  }

  normalizeEnvelope(
    rawEnvelope: unknown,
    receivedAt?: string,
  ): SlackNormalizedEnvelope | undefined {
    return normalizeSlackEnvelope(rawEnvelope, {
      ...this.options,
      ...(receivedAt !== undefined ? { receivedAt } : {}),
    });
  }

  pairingCodeMatches(rawEnvelope: unknown): boolean {
    return (
      this.options.pairingCode !== undefined &&
      slackPairingCodeMatches(rawEnvelope, this.options.pairingCode)
    );
  }

  sendMessage(input: Omit<SlackOutboundMessage, "accountId">): Promise<SlackSendMessageResult> {
    return this.transport.sendMessage({ accountId: this.options.accountId, ...input });
  }
}
