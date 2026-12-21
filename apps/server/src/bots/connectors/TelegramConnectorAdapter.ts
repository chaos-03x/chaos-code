/**
 * Telegram connector adapter for local bot accounts.
 *
 * Reference model: Orca Telegram router/bridge/attachments at commit fd496e64a (MIT);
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

export interface TelegramPollUpdatesInput {
  readonly accountId: string;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

export interface TelegramOutboundMessage {
  readonly accountId: string;
  readonly chatId: string;
  readonly topicId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly replyToMessageId: string;
  readonly text: string;
}

export interface TelegramSendMessageResult {
  readonly messageId?: string | undefined;
}

export interface TelegramConnectorTransport {
  readonly pollUpdates: (input: TelegramPollUpdatesInput) => Promise<ReadonlyArray<unknown>>;
  readonly sendMessage: (input: TelegramOutboundMessage) => Promise<TelegramSendMessageResult>;
}

export interface TelegramNormalizationOptions {
  readonly accountId: string;
  readonly botUsername?: string | undefined;
  readonly botUserId?: string | undefined;
  readonly ownerSenderId?: string | undefined;
  readonly allowedSenderIds?: ReadonlyArray<string> | undefined;
  readonly pairingCode?: string | undefined;
  readonly receivedAt?: string | undefined;
}

export type TelegramIgnoreReason =
  | "unsupported_update"
  | "missing_chat"
  | "missing_sender"
  | "missing_message"
  | "unsupported_chat"
  | "not_addressed";

export interface TelegramNormalizedUpdate {
  readonly updateId: number;
  readonly event: ConnectorInboundEvent | undefined;
  readonly pairingCodeMatched: boolean;
  readonly ignoredReason?: TelegramIgnoreReason | undefined;
}

export interface TelegramAdapterPollResult {
  readonly updates: ReadonlyArray<TelegramNormalizedUpdate>;
  readonly lastUpdateId: number | undefined;
  readonly nextOffset: number | undefined;
}

type RawRecord = Readonly<Record<string, unknown>>;

const asRecord = (value: unknown): RawRecord | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RawRecord)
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

const isoFromEpochSeconds = (seconds: number | undefined): string =>
  DateTime.formatIso(DateTime.makeUnsafe(seconds !== undefined ? seconds * 1000 : 0));

const readTelegramUpdate = (
  rawUpdate: unknown,
): { readonly updateId: number; readonly message: RawRecord | undefined } | undefined => {
  const root = asRecord(rawUpdate);
  if (root === undefined) return undefined;
  const updateId = asNumber(root.update_id);
  if (updateId === undefined) return undefined;
  return { updateId, message: asRecord(root.message) };
};

const attachmentFromFile = (
  raw: unknown,
  kind: string,
  fallbackName: string,
  fallbackMime: string,
  messageId: string,
): ConnectorAttachment | undefined => {
  const file = asRecord(raw);
  if (file === undefined) return undefined;
  const attachmentId =
    asString(file.file_unique_id) ?? asString(file.file_id) ?? `${kind}-${messageId}`;
  const fileName = asString(file.file_name) ?? fallbackName;
  const rawMime = asString(file.mime_type);
  // A sender-set MIME type must not turn video into media the model treats as an image.
  const mimeType =
    kind === "video" && rawMime !== undefined && !rawMime.startsWith("video/")
      ? "video/mp4"
      : (rawMime ?? fallbackMime);
  return { attachmentId, kind, fileName, mimeType };
};

const listTelegramAttachments = (
  message: RawRecord,
  messageId: string,
): ReadonlyArray<ConnectorAttachment> => {
  const attachments: Array<ConnectorAttachment> = [];
  const photos = asArray(message.photo)
    .map((entry) => asRecord(entry))
    .filter((entry): entry is RawRecord => entry !== undefined);
  if (photos.length > 0) {
    const largest = photos.reduce((best, current) => {
      const bestSize = asNumber(best.file_size) ?? 0;
      const currentSize = asNumber(current.file_size) ?? 0;
      const bestArea = (asNumber(best.width) ?? 0) * (asNumber(best.height) ?? 0);
      const currentArea = (asNumber(current.width) ?? 0) * (asNumber(current.height) ?? 0);
      return currentSize > bestSize || (currentSize === bestSize && currentArea >= bestArea)
        ? current
        : best;
    });
    const attachmentId =
      asString(largest.file_unique_id) ?? asString(largest.file_id) ?? `photo-${messageId}`;
    attachments.push({
      attachmentId,
      kind: "image",
      fileName: `photo-${messageId}.jpg`,
      mimeType: asString(largest.mime_type) ?? "image/jpeg",
    });
  }
  const document = attachmentFromFile(
    message.document,
    "file",
    `file-${messageId}`,
    "application/octet-stream",
    messageId,
  );
  if (document !== undefined) attachments.push(document);
  const voice = attachmentFromFile(
    message.voice,
    "audio",
    `voice-${messageId}.ogg`,
    "audio/ogg",
    messageId,
  );
  if (voice !== undefined) attachments.push(voice);
  const audio = attachmentFromFile(
    message.audio,
    "audio",
    `audio-${messageId}.mp3`,
    "audio/mpeg",
    messageId,
  );
  if (audio !== undefined) attachments.push(audio);
  const video = attachmentFromFile(
    message.video,
    "video",
    `video-${messageId}.mp4`,
    "video/mp4",
    messageId,
  );
  if (video !== undefined) attachments.push(video);
  const videoNote = attachmentFromFile(
    message.video_note,
    "video",
    `video-note-${messageId}.mp4`,
    "video/mp4",
    messageId,
  );
  if (videoNote !== undefined) attachments.push(videoNote);
  return attachments;
};

const hasTelegramBotMention = (
  message: RawRecord,
  text: string,
  botUsername: string | undefined,
  botUserId: string | undefined,
): boolean => {
  const entities = [...asArray(message.entities), ...asArray(message.caption_entities)];
  for (const raw of entities) {
    const entity = asRecord(raw);
    if (entity === undefined) continue;
    const type = asString(entity.type);
    if (type === "mention") {
      const offset = asNumber(entity.offset);
      const length = asNumber(entity.length);
      if (offset === undefined || length === undefined) continue;
      const mentioned = text
        .slice(offset, offset + length)
        .trim()
        .replace(/^@/, "")
        .toLowerCase();
      if (botUsername !== undefined && mentioned === botUsername) return true;
    } else if (type === "text_mention") {
      const user = asRecord(entity.user);
      if (user === undefined) continue;
      const username = asString(user.username)?.toLowerCase();
      const id = asString(user.id);
      if (botUsername !== undefined && username === botUsername) return true;
      if (botUserId !== undefined && id === botUserId) return true;
    }
  }
  return false;
};

export const telegramPairingCodeMatches = (rawUpdate: unknown, pairingCode: string): boolean => {
  const code = pairingCode.trim();
  if (code.length === 0) return false;
  const update = readTelegramUpdate(rawUpdate);
  const message = update?.message;
  if (message === undefined) return false;
  const chat = asRecord(message.chat);
  const from = asRecord(message.from);
  if (chat === undefined || from === undefined) return false;
  if (asString(chat.type) !== "private") return false;
  if (from.is_bot === true) return false;
  return (asString(message.text) ?? "").trim() === code;
};

export const normalizeTelegramUpdate = (
  rawUpdate: unknown,
  options: TelegramNormalizationOptions,
): TelegramNormalizedUpdate | undefined => {
  const update = readTelegramUpdate(rawUpdate);
  if (update === undefined) return undefined;
  const { updateId, message } = update;
  if (message === undefined) {
    return {
      updateId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "unsupported_update",
    };
  }
  const chat = asRecord(message.chat);
  const chatId = chat === undefined ? undefined : asString(chat.id);
  if (chat === undefined || chatId === undefined) {
    return {
      updateId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "missing_chat",
    };
  }
  const from = asRecord(message.from);
  const senderId = from === undefined ? undefined : asString(from.id);
  if (from === undefined || senderId === undefined) {
    return {
      updateId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "missing_sender",
    };
  }
  const messageIdNumber = asNumber(message.message_id);
  if (messageIdNumber === undefined) {
    return {
      updateId,
      event: undefined,
      pairingCodeMatched: false,
      ignoredReason: "missing_message",
    };
  }
  const messageId = String(messageIdNumber);
  const chatType = asString(chat.type) ?? "private";
  const rawText = asString(message.text) ?? asString(message.caption) ?? "";
  const botUsername = options.botUsername?.trim().replace(/^@/, "").toLowerCase();
  const botUserId = options.botUserId;
  const fromBot = from.is_bot === true;
  const pairingCode = options.pairingCode?.trim();
  const pairingCodeMatched =
    pairingCode !== undefined &&
    pairingCode.length > 0 &&
    chatType === "private" &&
    !fromBot &&
    rawText.trim() === pairingCode;
  if (chatType === "private") {
    // Direct messages are addressed to the bot by definition.
  } else if (chatType === "group" || chatType === "supergroup") {
    if (!hasTelegramBotMention(message, rawText, botUsername, botUserId)) {
      return {
        updateId,
        event: undefined,
        pairingCodeMatched: false,
        ignoredReason: "not_addressed",
      };
    }
  } else {
    return {
      updateId,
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
      (ownerSenderId !== undefined && senderId === ownerSenderId) || allowedSenderIds.has(senderId);
  } else {
    isAllowedSender = true;
  }

  const threadIdNumber = asNumber(message.message_thread_id);
  const topicId =
    threadIdNumber !== undefined && threadIdNumber !== 1 ? String(threadIdNumber) : undefined;
  const origin: ConnectorOriginTopic = {
    chatId,
    messageId,
    ...(topicId !== undefined ? { topicId } : {}),
  };
  const firstName = asString(from.first_name);
  const lastName = asString(from.last_name);
  const displayName =
    [firstName, lastName].filter((part): part is string => part !== undefined).join(" ") ||
    asString(from.username);
  const username = asString(from.username);
  const sender: ConnectorSender = {
    senderId,
    ...(displayName !== undefined && displayName.length > 0 ? { displayName } : {}),
    ...(username !== undefined ? { username } : {}),
    isBot: fromBot,
  };
  const receivedAt = options.receivedAt ?? isoFromEpochSeconds(asNumber(message.date));
  const event: ConnectorInboundEvent = {
    eventId: String(updateId),
    accountId: options.accountId,
    platform: "telegram",
    sender,
    origin,
    text: sanitizeExternalText(rawText),
    attachments: listTelegramAttachments(message, messageId),
    receivedAt,
    isAllowedSender,
  };
  return { updateId, event, pairingCodeMatched };
};

export const nextTelegramOffset = (lastUpdateId: number | null | undefined): number | undefined =>
  lastUpdateId === null || lastUpdateId === undefined ? undefined : lastUpdateId + 1;

export class TelegramConnectorAdapter {
  private readonly transport: TelegramConnectorTransport;
  private readonly options: TelegramNormalizationOptions;

  constructor(transport: TelegramConnectorTransport, options: TelegramNormalizationOptions) {
    this.transport = transport;
    this.options = options;
  }

  normalizeUpdate(rawUpdate: unknown, receivedAt?: string): TelegramNormalizedUpdate | undefined {
    return normalizeTelegramUpdate(rawUpdate, {
      ...this.options,
      ...(receivedAt !== undefined ? { receivedAt } : {}),
    });
  }

  pairingCodeMatches(rawUpdate: unknown): boolean {
    return (
      this.options.pairingCode !== undefined &&
      telegramPairingCodeMatches(rawUpdate, this.options.pairingCode)
    );
  }

  async pollOnce(
    input: {
      readonly offset?: number | undefined;
      readonly limit?: number | undefined;
      readonly receivedAt?: string | undefined;
    } = {},
  ): Promise<TelegramAdapterPollResult> {
    const rawUpdates = await this.transport.pollUpdates({
      accountId: this.options.accountId,
      ...(input.offset !== undefined ? { offset: input.offset } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    });
    const updates = rawUpdates
      .map((rawUpdate) => this.normalizeUpdate(rawUpdate, input.receivedAt))
      .filter((update): update is TelegramNormalizedUpdate => update !== undefined)
      .sort((left, right) => left.updateId - right.updateId);
    const lastUpdateId = updates.length === 0 ? undefined : updates[updates.length - 1]!.updateId;
    return {
      updates,
      lastUpdateId,
      nextOffset: lastUpdateId !== undefined ? lastUpdateId + 1 : input.offset,
    };
  }

  sendMessage(
    input: Omit<TelegramOutboundMessage, "accountId">,
  ): Promise<TelegramSendMessageResult> {
    return this.transport.sendMessage({ accountId: this.options.accountId, ...input });
  }
}
