/**
 * Feishu / Lark connector adapter for local bot accounts.
 *
 * Reference model: Orca Lark router/bridge/attachments at commit fd496e64a (MIT);
 * adapted to transport-injectable local connector contracts.
 */
import * as DateTime from "effect/DateTime";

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
  readonly rootId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly topicId?: string | undefined;
  readonly text: string;
  readonly uuid?: string | undefined;
}

export interface LarkSendMessageResult {
  readonly messageId?: string | undefined;
}

export interface LarkConnectorTransport {
  readonly sendMessage: (input: LarkOutboundMessage) => Promise<LarkSendMessageResult>;
  /** Registers the inbound event callback and returns an unsubscribe function. */
  readonly onEvent: (handler: (rawEnvelope: unknown) => void | Promise<void>) => () => void;
}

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
