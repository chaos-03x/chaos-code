/**
 * Local connector contracts for Telegram, Feishu / Lark, Slack and Discord.
 *
 * Reference model: Orca local connector bot contracts at commit fd496e64a (MIT);
 * adapted here to Effect Schema and a pure, snapshot-friendly ledger.
 */
import * as Schema from "effect/Schema";

export const ConnectorPlatform = Schema.Literals(["telegram", "lark", "slack", "discord"]);
export type ConnectorPlatform = typeof ConnectorPlatform.Type;

export const ConnectorSender = Schema.Struct({
  senderId: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
  username: Schema.optionalKey(Schema.String),
  isBot: Schema.optionalKey(Schema.Boolean),
});
export type ConnectorSender = typeof ConnectorSender.Type;

export const ConnectorAttachment = Schema.Struct({
  attachmentId: Schema.String,
  kind: Schema.String,
  fileName: Schema.optionalKey(Schema.String),
  mimeType: Schema.optionalKey(Schema.String),
});
export type ConnectorAttachment = typeof ConnectorAttachment.Type;

export const ConnectorOriginTopic = Schema.Struct({
  /** Chat, group, or channel that received the message. */
  chatId: Schema.String,
  /** Telegram message_thread_id or Lark thread_id. */
  topicId: Schema.optionalKey(Schema.String),
  /** Explicit thread identifier when a platform supplies it separately. */
  threadId: Schema.optionalKey(Schema.String),
  /** Lark root_id: the root message of a threaded conversation. */
  rootId: Schema.optionalKey(Schema.String),
  /** Message that any reply must stay attached to in the origin topic. */
  messageId: Schema.String,
});
export type ConnectorOriginTopic = typeof ConnectorOriginTopic.Type;

export const ConnectorInboundEvent = Schema.Struct({
  eventId: Schema.String,
  accountId: Schema.String,
  platform: ConnectorPlatform,
  sender: ConnectorSender,
  origin: ConnectorOriginTopic,
  text: Schema.String,
  attachments: Schema.Array(ConnectorAttachment),
  receivedAt: Schema.String,
  isAllowedSender: Schema.Boolean,
});
export type ConnectorInboundEvent = typeof ConnectorInboundEvent.Type;

export const ConnectorExternalMessage = Schema.Struct({
  kind: Schema.Literal("external_message"),
  trust: Schema.Literal("untrusted_external_data"),
  canMutateBotConfig: Schema.Literal(false),
  eventId: Schema.String,
  platform: ConnectorPlatform,
  accountId: Schema.String,
  sender: ConnectorSender,
  origin: ConnectorOriginTopic,
  text: Schema.String,
  attachments: Schema.Array(ConnectorAttachment),
  receivedAt: Schema.String,
});
export type ConnectorExternalMessage = typeof ConnectorExternalMessage.Type;

export const ConnectorReplyRoute = Schema.Struct({
  inboundEventId: Schema.String,
  platform: ConnectorPlatform,
  accountId: Schema.String,
  origin: ConnectorOriginTopic,
});
export type ConnectorReplyRoute = typeof ConnectorReplyRoute.Type;

export const ConnectorOutboundStatus = Schema.Literals([
  "pending",
  "sent",
  "frozen_unknown",
  "failed",
]);
export type ConnectorOutboundStatus = typeof ConnectorOutboundStatus.Type;

export const ConnectorOutboundIntent = Schema.Struct({
  intentId: Schema.String,
  platform: ConnectorPlatform,
  accountId: Schema.String,
  origin: ConnectorOriginTopic,
  body: Schema.String,
  status: ConnectorOutboundStatus,
});
export type ConnectorOutboundIntent = typeof ConnectorOutboundIntent.Type;

export const ConnectorOutboundAttemptReason = Schema.Literals([
  "dispatched",
  "already_attempted",
  "already_sent",
  "frozen_unknown",
  "failed_terminal",
]);
export type ConnectorOutboundAttemptReason = typeof ConnectorOutboundAttemptReason.Type;

export const ConnectorOutboundAttemptResult = Schema.Struct({
  intent: ConnectorOutboundIntent,
  dispatched: Schema.Boolean,
  reason: ConnectorOutboundAttemptReason,
});
export type ConnectorOutboundAttemptResult = typeof ConnectorOutboundAttemptResult.Type;

export const ConnectorOutboundRecord = Schema.Struct({
  intent: ConnectorOutboundIntent,
  attemptCount: Schema.Int,
  lastAttemptAt: Schema.optionalKey(Schema.String),
  ackedAt: Schema.optionalKey(Schema.String),
  frozenAt: Schema.optionalKey(Schema.String),
  /** The platform's own id for a reply that reached it: the receipt a restart reads. */
  externalMessageId: Schema.optionalKey(Schema.String),
});
export type ConnectorOutboundRecord = typeof ConnectorOutboundRecord.Type;

export const ConnectorInboundDisposition = Schema.Literals([
  "accepted",
  "duplicate",
  "rejected_unauthorized",
  "rejected_unpaired",
]);
export type ConnectorInboundDisposition = typeof ConnectorInboundDisposition.Type;

export const ConnectorAcceptedInbound = Schema.Struct({
  message: ConnectorExternalMessage,
  route: ConnectorReplyRoute,
});
export type ConnectorAcceptedInbound = typeof ConnectorAcceptedInbound.Type;

/** Native run identity an async dispatcher starts; its settled reply arrives out of band. */
export const ConnectorNativeRun = Schema.Struct({
  botId: Schema.String,
  environmentId: Schema.String,
  threadId: Schema.String,
  commandId: Schema.String,
  userMessageId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  runId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ConnectorNativeRun = typeof ConnectorNativeRun.Type;

export const ConnectorRunOutcomeReplyStatus = Schema.Literals([
  "replied",
  "completed_quiet",
  "run_failed",
  "reply_pending",
  "reply_unknown",
  "reply_failed",
]);
export type ConnectorRunOutcomeReplyStatus = typeof ConnectorRunOutcomeReplyStatus.Type;

export interface ConnectorRunOutcomeReplyInput {
  readonly platform: ConnectorPlatform;
  readonly accountId: string;
  readonly inboundEventId: string;
  readonly finalText: string;
  readonly quiet: boolean;
  readonly failed?: boolean | undefined;
  readonly errorCode?: string | null | undefined;
}

export interface ConnectorRunOutcomeReplyResult {
  readonly delivered: boolean;
  readonly status: ConnectorRunOutcomeReplyStatus;
}

export const ConnectorIngestResult = Schema.Union([
  Schema.Struct({
    disposition: Schema.Literal("accepted"),
    eventKey: Schema.String,
    message: ConnectorExternalMessage,
    route: ConnectorReplyRoute,
    /** True only when a dispatcher actually created bot work for this event. */
    botWorkCreated: Schema.Boolean,
  }),
  Schema.Struct({
    disposition: Schema.Literal("duplicate"),
    eventKey: Schema.String,
    message: ConnectorExternalMessage,
    route: ConnectorReplyRoute,
    botWorkCreated: Schema.Literal(false),
  }),
  Schema.Struct({
    disposition: Schema.Literals(["rejected_unauthorized", "rejected_unpaired"]),
    eventKey: Schema.String,
    reason: Schema.String,
    botWorkCreated: Schema.Literal(false),
  }),
]);
export type ConnectorIngestResult = typeof ConnectorIngestResult.Type;

export const ConnectorBotConfig = Schema.Struct({
  responsibilities: Schema.Array(Schema.String),
  allowInboundConfigMutation: Schema.Literal(false),
});
export type ConnectorBotConfig = typeof ConnectorBotConfig.Type;

export const DEFAULT_CONNECTOR_BOT_CONFIG: ConnectorBotConfig = {
  responsibilities: ["answer_allowed_messages", "stay_within_origin_topic"],
  allowInboundConfigMutation: false,
};

export const ConnectorAccountRef = Schema.Struct({
  platform: ConnectorPlatform,
  accountId: Schema.String,
});
export type ConnectorAccountRef = typeof ConnectorAccountRef.Type;

export const LocalConnectorLedgerSnapshot = Schema.Struct({
  acceptedMessages: Schema.Array(ConnectorAcceptedInbound),
  outboundIntents: Schema.Array(ConnectorOutboundRecord),
});
export type LocalConnectorLedgerSnapshot = typeof LocalConnectorLedgerSnapshot.Type;

/** Removes invisible control and bidi framing characters; text stays untrusted data. */
const UNSAFE_EXTERNAL_TEXT =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
export const sanitizeExternalText = (text: string): string =>
  text.replace(UNSAFE_EXTERNAL_TEXT, "");

export const connectorEventKey = (
  event: Pick<ConnectorInboundEvent, "platform" | "accountId" | "eventId">,
): string => JSON.stringify([event.platform, event.accountId, event.eventId]);

export const decodeConnectorInboundEventSync = Schema.decodeUnknownSync(ConnectorInboundEvent);
export const decodeConnectorOutboundIntentSync = Schema.decodeUnknownSync(ConnectorOutboundIntent);

export interface LocalConnectorLedgerOptions {
  readonly pairedAccounts?: ReadonlyArray<ConnectorAccountRef> | undefined;
  readonly botConfig?: ConnectorBotConfig | undefined;
  readonly initialSnapshot?: LocalConnectorLedgerSnapshot | undefined;
}

interface MutableOutboundRecord {
  intent: ConnectorOutboundIntent;
  attemptCount: number;
  lastAttemptAt?: string;
  ackedAt?: string;
  frozenAt?: string;
}

const decodeConfig = Schema.decodeUnknownSync(ConnectorBotConfig);
const decodeSnapshot = Schema.decodeUnknownSync(LocalConnectorLedgerSnapshot);

const cloneOrigin = (origin: ConnectorOriginTopic): ConnectorOriginTopic => ({ ...origin });
const cloneSender = (sender: ConnectorSender): ConnectorSender => ({ ...sender });
const cloneAttachment = (attachment: ConnectorAttachment): ConnectorAttachment => ({
  ...attachment,
});
const cloneMessage = (message: ConnectorExternalMessage): ConnectorExternalMessage => ({
  ...message,
  sender: cloneSender(message.sender),
  origin: cloneOrigin(message.origin),
  attachments: message.attachments.map(cloneAttachment),
});
const cloneRoute = (route: ConnectorReplyRoute): ConnectorReplyRoute => ({
  ...route,
  origin: cloneOrigin(route.origin),
});
const cloneIntent = (intent: ConnectorOutboundIntent): ConnectorOutboundIntent => ({
  ...intent,
  origin: cloneOrigin(intent.origin),
});
const cloneRecord = (record: ConnectorOutboundRecord): ConnectorOutboundRecord => ({
  ...record,
  intent: cloneIntent(record.intent),
});
const cloneConfig = (config: ConnectorBotConfig): ConnectorBotConfig => ({
  responsibilities: [...config.responsibilities],
  allowInboundConfigMutation: false,
});

export class LocalConnectorLedger {
  private readonly pairedAccounts: ReadonlyArray<ConnectorAccountRef> | undefined;
  private readonly botConfig: ConnectorBotConfig;
  private readonly inboundByKey = new Map<string, ConnectorAcceptedInbound>();
  private readonly inboundByEventId = new Map<string, Array<ConnectorAcceptedInbound>>();
  private readonly outbound = new Map<string, MutableOutboundRecord>();

  constructor(options: LocalConnectorLedgerOptions = {}) {
    this.pairedAccounts = options.pairedAccounts?.map((account) => ({ ...account }));
    const config = options.botConfig ?? DEFAULT_CONNECTOR_BOT_CONFIG;
    this.botConfig = cloneConfig(decodeConfig(config));
    if (options.initialSnapshot !== undefined) {
      this.restore(decodeSnapshot(options.initialSnapshot));
    }
  }

  private restore(snapshot: LocalConnectorLedgerSnapshot): void {
    for (const entry of snapshot.acceptedMessages) {
      const messageKey = connectorEventKey({
        platform: entry.message.platform,
        accountId: entry.message.accountId,
        eventId: entry.message.eventId,
      });
      const routeKey = connectorEventKey({
        platform: entry.route.platform,
        accountId: entry.route.accountId,
        eventId: entry.route.inboundEventId,
      });
      if (messageKey !== routeKey) {
        throw new Error("Connector ledger snapshot route does not match message identity");
      }
      if (this.inboundByKey.has(messageKey)) {
        throw new Error(`Connector ledger snapshot contains duplicate event ${messageKey}`);
      }
      this.storeInbound(messageKey, {
        message: cloneMessage(entry.message),
        route: cloneRoute(entry.route),
      });
    }
    for (const record of snapshot.outboundIntents) {
      if (this.outbound.has(record.intent.intentId)) {
        throw new Error(
          `Connector ledger snapshot contains duplicate intent ${record.intent.intentId}`,
        );
      }
      this.outbound.set(record.intent.intentId, cloneRecord(record));
    }
  }

  private storeInbound(key: string, entry: ConnectorAcceptedInbound): void {
    this.inboundByKey.set(key, entry);
    const bucket = this.inboundByEventId.get(entry.message.eventId);
    if (bucket === undefined) this.inboundByEventId.set(entry.message.eventId, [entry]);
    else bucket.push(entry);
  }

  ingestInbound(event: ConnectorInboundEvent): ConnectorIngestResult {
    const eventKey = connectorEventKey(event);
    const paired =
      this.pairedAccounts === undefined ||
      this.pairedAccounts.some(
        (account) => account.platform === event.platform && account.accountId === event.accountId,
      );
    if (!paired) {
      return {
        disposition: "rejected_unpaired",
        eventKey,
        reason: "account_not_paired",
        botWorkCreated: false,
      };
    }
    if (!event.isAllowedSender) {
      return {
        disposition: "rejected_unauthorized",
        eventKey,
        reason: "sender_not_authorized",
        botWorkCreated: false,
      };
    }
    const existing = this.inboundByKey.get(eventKey);
    if (existing !== undefined) {
      return {
        disposition: "duplicate",
        eventKey,
        message: cloneMessage(existing.message),
        route: cloneRoute(existing.route),
        botWorkCreated: false,
      };
    }
    const origin = cloneOrigin(event.origin);
    const message: ConnectorExternalMessage = {
      kind: "external_message",
      trust: "untrusted_external_data",
      canMutateBotConfig: false,
      eventId: event.eventId,
      platform: event.platform,
      accountId: event.accountId,
      sender: cloneSender(event.sender),
      origin: cloneOrigin(origin),
      text: sanitizeExternalText(event.text),
      attachments: event.attachments.map(cloneAttachment),
      receivedAt: event.receivedAt,
    };
    const route: ConnectorReplyRoute = {
      inboundEventId: event.eventId,
      platform: event.platform,
      accountId: event.accountId,
      origin: cloneOrigin(origin),
    };
    this.storeInbound(eventKey, { message, route });
    return {
      disposition: "accepted",
      eventKey,
      message: cloneMessage(message),
      route: cloneRoute(route),
      botWorkCreated: true,
    };
  }

  replayInbound(
    events: ReadonlyArray<ConnectorInboundEvent>,
  ): ReadonlyArray<ConnectorIngestResult> {
    return events.map((event) => this.ingestInbound(event));
  }

  resolveReplyRoute(
    inboundEventId: string,
    scope?: ConnectorAccountRef,
  ): ConnectorReplyRoute | undefined {
    const matches = this.inboundByEventId.get(inboundEventId);
    if (matches === undefined || matches.length === 0) return undefined;
    if (scope !== undefined) {
      const match = matches.find(
        (entry) =>
          entry.route.platform === scope.platform && entry.route.accountId === scope.accountId,
      );
      return match === undefined ? undefined : cloneRoute(match.route);
    }
    return matches.length === 1 ? cloneRoute(matches[0]!.route) : undefined;
  }

  listBotWork(): ReadonlyArray<ConnectorExternalMessage> {
    return Array.from(this.inboundByKey.values(), (entry) => cloneMessage(entry.message));
  }

  getBotConfig(): ConnectorBotConfig {
    return cloneConfig(this.botConfig);
  }

  createOutboundIntent(input: ConnectorOutboundIntent): ConnectorOutboundIntent {
    const existing = this.outbound.get(input.intentId);
    if (existing !== undefined) return cloneIntent(existing.intent);
    if (input.status !== "pending") {
      throw new Error(`Outbound intent ${input.intentId} must be registered as pending`);
    }
    const intent = cloneIntent(input);
    this.outbound.set(intent.intentId, { intent, attemptCount: 0 });
    return cloneIntent(intent);
  }

  planOutboundReply(
    inboundEventId: string,
    intentId: string,
    body: string,
    scope?: ConnectorAccountRef,
  ): ConnectorOutboundIntent {
    const route = this.resolveReplyRoute(inboundEventId, scope);
    if (route === undefined) {
      throw new Error(`No unique reply route for inbound event ${inboundEventId}`);
    }
    return this.createOutboundIntent({
      intentId,
      platform: route.platform,
      accountId: route.accountId,
      origin: route.origin,
      body,
      status: "pending",
    });
  }

  getOutboundRecord(intentId: string): ConnectorOutboundRecord | undefined {
    const record = this.outbound.get(intentId);
    return record === undefined ? undefined : cloneRecord(record);
  }

  recordOutboundAttempt(
    target: ConnectorOutboundIntent | string,
    at?: string,
  ): ConnectorOutboundAttemptResult {
    let record: MutableOutboundRecord | undefined;
    if (typeof target === "string") {
      record = this.outbound.get(target);
    } else {
      if (!this.outbound.has(target.intentId)) this.createOutboundIntent(target);
      record = this.outbound.get(target.intentId);
    }
    if (record === undefined) {
      const intentId = typeof target === "string" ? target : target.intentId;
      throw new Error(`Unknown outbound intent ${intentId}`);
    }
    const intent = record.intent;
    if (intent.status === "pending") {
      if (record.attemptCount > 0) {
        return { intent: cloneIntent(intent), dispatched: false, reason: "already_attempted" };
      }
      record.attemptCount = 1;
      if (at !== undefined) record.lastAttemptAt = at;
      return { intent: cloneIntent(intent), dispatched: true, reason: "dispatched" };
    }
    if (intent.status === "sent") {
      return { intent: cloneIntent(intent), dispatched: false, reason: "already_sent" };
    }
    if (intent.status === "frozen_unknown") {
      return { intent: cloneIntent(intent), dispatched: false, reason: "frozen_unknown" };
    }
    return { intent: cloneIntent(intent), dispatched: false, reason: "failed_terminal" };
  }

  recordOutboundAck(intentId: string, at?: string): ConnectorOutboundIntent {
    const record = this.requireOutbound(intentId);
    if (record.intent.status === "pending" && record.attemptCount > 0) {
      record.intent = { ...record.intent, status: "sent" };
      if (at !== undefined) record.ackedAt = at;
    }
    return cloneIntent(record.intent);
  }

  markOutboundUnknown(intentId: string, at?: string): ConnectorOutboundIntent {
    const record = this.requireOutbound(intentId);
    if (record.intent.status === "pending") {
      record.intent = { ...record.intent, status: "frozen_unknown" };
      if (at !== undefined) record.frozenAt = at;
    }
    return cloneIntent(record.intent);
  }

  private requireOutbound(intentId: string): MutableOutboundRecord {
    const record = this.outbound.get(intentId);
    if (record === undefined) throw new Error(`Unknown outbound intent ${intentId}`);
    return record;
  }

  snapshot(): LocalConnectorLedgerSnapshot {
    return {
      acceptedMessages: Array.from(this.inboundByKey.values(), (entry) => ({
        message: cloneMessage(entry.message),
        route: cloneRoute(entry.route),
      })),
      outboundIntents: Array.from(this.outbound.values(), (record) => cloneRecord(record)),
    };
  }
}
