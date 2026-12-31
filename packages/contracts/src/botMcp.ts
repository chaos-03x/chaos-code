import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  GitRefName,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import {
  OrchestratorMcpClientRequestId,
  OrchestratorMcpModelSelection,
} from "./orchestratorMcp.ts";
import { PROJECT_TRACKED_FOLDERS_MAX } from "./project.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const BotId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotId = typeof BotId.Type;

export const BotMemoryPath = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));
export type BotMemoryPath = typeof BotMemoryPath.Type;

export const BotOfferId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotOfferId = typeof BotOfferId.Type;

export const BotOfferName = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type BotOfferName = typeof BotOfferName.Type;

export const BOT_OFFER_PURPOSE_MAX_LENGTH = 1000;
export const BotOfferPurpose = TrimmedNonEmptyString.check(
  Schema.isMaxLength(BOT_OFFER_PURPOSE_MAX_LENGTH),
);
export type BotOfferPurpose = typeof BotOfferPurpose.Type;

export const BotOfferTemplateId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotOfferTemplateId = typeof BotOfferTemplateId.Type;

export const BOT_OFFER_TEMPLATE_LIST_MAX = 50;
export const BOT_OFFER_TEMPLATE_NAME_MAX_LENGTH = 120;
export const BOT_OFFER_TEMPLATE_SUMMARY_MAX_LENGTH = 240;

export const BotOfferState = Schema.Literals(["open", "created", "dismissed"]);
export type BotOfferState = typeof BotOfferState.Type;

/** A thread-bound bot session resolved by the server from the MCP invocation scope. */
export const BotSessionBinding = Schema.Struct({
  botId: BotId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
  epoch: PositiveInt,
});
export type BotSessionBinding = typeof BotSessionBinding.Type;

export const BotMemoryReadInput = Schema.Struct({
  path: BotMemoryPath.annotate({ description: "Home file path to read, such as `memory.md`." }),
  botId: Schema.optionalKey(
    BotId.annotate({
      description:
        "Optional assertion only. The server resolves the bot from this session's binding and rejects a mismatch.",
    }),
  ),
  expectedEpoch: Schema.optionalKey(
    PositiveInt.annotate({
      description: "Optional assertion for the bound bot's current active epoch.",
    }),
  ),
});
export type BotMemoryReadInput = typeof BotMemoryReadInput.Type;

export const BotMemoryReadResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: NonNegativeInt,
  content: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(IsoDateTime),
  epoch: PositiveInt,
});
export type BotMemoryReadResult = typeof BotMemoryReadResult.Type;

export const BotMemoryWriteInput = Schema.Struct({
  clientRequestId: OrchestratorMcpClientRequestId,
  path: BotMemoryPath.annotate({ description: "Home file path to write." }),
  content: Schema.String.annotate({ description: "Full replacement content for the file." }),
  // Required on every path: a write without a basis cannot be checked against a newer revision,
  // so a stale client would silently overwrite content nobody read (spec M10.3).
  baseVersion: NonNegativeInt.annotate({
    description:
      "The revision you last read for this path. Required: a stale value is rejected with a version conflict instead of overwriting a newer revision.",
  }),
  expectedEpoch: Schema.optionalKey(
    PositiveInt.annotate({
      description: "Optional assertion for the bound bot's current active epoch.",
    }),
  ),
  botId: Schema.optionalKey(
    BotId.annotate({
      description:
        "Optional assertion only. The server resolves the bot from this session's binding and rejects a mismatch.",
    }),
  ),
});
export type BotMemoryWriteInput = typeof BotMemoryWriteInput.Type;

export const BotMemoryWriteResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  createdAt: IsoDateTime,
  epoch: PositiveInt,
  replayed: Schema.Boolean,
});
export type BotMemoryWriteResult = typeof BotMemoryWriteResult.Type;

const botClaimFields = {
  botId: Schema.optionalKey(
    BotId.annotate({
      description:
        "Optional assertion only. The server resolves the bot from this session's binding and rejects a mismatch.",
    }),
  ),
  expectedEpoch: Schema.optionalKey(
    PositiveInt.annotate({
      description: "Optional assertion for the bound bot's current active epoch.",
    }),
  ),
} as const;

const BOT_MEMORY_SEARCH_MAX_LIMIT = 50;
const BOT_MEMORY_SEARCH_MAX_QUERY_CHARS = 256;

export const BotMemorySearchInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(
    Schema.isMaxLength(BOT_MEMORY_SEARCH_MAX_QUERY_CHARS),
  ).annotate({
    description:
      "Words to find in this bot's own `MEMORY.md` and direct `memory/<topic>.md` notes; every word must appear on the matching line.",
  }),
  limit: Schema.optionalKey(
    PositiveInt.check(Schema.isLessThanOrEqualTo(BOT_MEMORY_SEARCH_MAX_LIMIT)).annotate({
      description: `Maximum matches to return (default 10, max ${BOT_MEMORY_SEARCH_MAX_LIMIT}).`,
    }),
  ),
  ...botClaimFields,
});
export type BotMemorySearchInput = typeof BotMemorySearchInput.Type;

export const BotMemorySearchMatch = Schema.Struct({
  path: BotMemoryPath,
  line: PositiveInt,
  text: Schema.String,
});
export type BotMemorySearchMatch = typeof BotMemorySearchMatch.Type;

export const BotMemorySearchResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  query: Schema.String,
  results: Schema.Array(BotMemorySearchMatch),
  truncated: Schema.Boolean,
  scannedFiles: NonNegativeInt,
  scannedBytes: NonNegativeInt,
});
export type BotMemorySearchResult = typeof BotMemorySearchResult.Type;

export const BotMemoryForgetInput = Schema.Struct({
  clientRequestId: Schema.optionalKey(
    OrchestratorMcpClientRequestId.annotate({
      description:
        "Optional idempotency key; retry with the same key and fact to replay the same forget without another revision.",
    }),
  ),
  fact: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)).annotate({
    description:
      "The fact's words to remove from this bot's `MEMORY.md` and `memory/*.md` notes. Chaos records only a fingerprint tombstone, never the forgotten text.",
  }),
  ...botClaimFields,
});
export type BotMemoryForgetInput = typeof BotMemoryForgetInput.Type;

export const BotMemoryForgetFile = Schema.Struct({
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
});
export type BotMemoryForgetFile = typeof BotMemoryForgetFile.Type;

export const BotMemoryForgetResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  forgotten: Schema.Boolean,
  alreadyForgotten: Schema.Boolean,
  removed: NonNegativeInt,
  replayed: Schema.Boolean,
  path: BotMemoryPath,
  revision: NonNegativeInt,
  content: Schema.NullOr(Schema.String),
  files: Schema.Array(BotMemoryForgetFile),
});
export type BotMemoryForgetResult = typeof BotMemoryForgetResult.Type;

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);

export const BotChatId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotChatId = typeof BotChatId.Type;

export const BotItemId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotItemId = typeof BotItemId.Type;

export const BotWaitId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotWaitId = typeof BotWaitId.Type;

export const BotAutomationId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotAutomationId = typeof BotAutomationId.Type;

export const BotMcpChatKind = Schema.Literals(["home", "side", "automation", "external", "group"]);
export type BotMcpChatKind = typeof BotMcpChatKind.Type;

const BOT_ROOM_READ_MAX_LIMIT = 50;
const BOT_ROOM_POST_MAX_TEXT_CHARS = 100_000;

export const BotRoomId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotRoomId = typeof BotRoomId.Type;

export const BotRoomTopicId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type BotRoomTopicId = typeof BotRoomTopicId.Type;

export const BotRoomReplyMode = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("mentions") }),
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("bot"), botId: TrimmedNonEmptyString }),
]);
export type BotRoomReplyMode = typeof BotRoomReplyMode.Type;

export const BotRoomMemberView = Schema.Struct({
  botId: BotId,
  handle: TrimmedNonEmptyString,
  machineId: TrimmedNonEmptyString,
  mentionKey: TrimmedNonEmptyString,
  available: Schema.Boolean.annotate({
    description:
      "True when this member's machine is the bound machine or the room's host. Remote member hosts this Home cannot resolve are reported unavailable instead of assumed.",
  }),
});
export type BotRoomMemberView = typeof BotRoomMemberView.Type;

export const BotRoomTopicView = Schema.Struct({
  threadId: BotRoomTopicId,
  title: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotRoomTopicView = typeof BotRoomTopicView.Type;

export const BotRoomView = Schema.Struct({
  groupId: BotRoomId,
  name: TrimmedNonEmptyString,
  scope: Schema.Literal("group_room"),
  replyMode: BotRoomReplyMode,
  hostMachineId: TrimmedNonEmptyString,
  self: BotRoomMemberView,
  members: Schema.Array(BotRoomMemberView),
  membersTruncated: Schema.Boolean,
  topics: Schema.Array(BotRoomTopicView),
  topicsTruncated: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotRoomView = typeof BotRoomView.Type;

export const BotRoomListInput = Schema.Struct({
  ...botClaimFields,
});
export type BotRoomListInput = typeof BotRoomListInput.Type;

export const BotRoomListResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  hostMachineId: TrimmedNonEmptyString,
  rooms: Schema.Array(BotRoomView),
  roomsTruncated: Schema.Boolean,
});
export type BotRoomListResult = typeof BotRoomListResult.Type;

export const BotRoomMessageView = Schema.Struct({
  messageId: TrimmedNonEmptyString,
  groupId: BotRoomId,
  threadId: BotRoomTopicId,
  sequence: PositiveInt,
  senderKind: Schema.Literals(["user", "bot"]),
  senderBotId: Schema.NullOr(BotId),
  senderHandle: Schema.NullOr(TrimmedNonEmptyString),
  text: Schema.String,
  textTruncated: Schema.Boolean,
  scope: Schema.Literal("group_room"),
  mentions: Schema.Array(TrimmedNonEmptyString),
  mentionedAll: Schema.Boolean,
  targets: Schema.Array(TrimmedNonEmptyString),
  loopStopped: Schema.Boolean,
  hopDepth: NonNegativeInt,
  nextHopDepth: NonNegativeInt,
  createdAt: IsoDateTime,
});
export type BotRoomMessageView = typeof BotRoomMessageView.Type;

export const BotRoomReadInput = Schema.Struct({
  groupId: BotRoomId.annotate({
    description:
      "Explicit room id from bot_room_list; membership is checked for this bot and machine.",
  }),
  threadId: BotRoomTopicId.annotate({
    description:
      "Explicit topic id from bot_room_list. Reading requires an existing topic and never creates one.",
  }),
  limit: Schema.optionalKey(
    PositiveInt.check(Schema.isLessThanOrEqualTo(BOT_ROOM_READ_MAX_LIMIT)).annotate({
      description: `Maximum recent messages to return (default 20, max ${BOT_ROOM_READ_MAX_LIMIT}).`,
    }),
  ),
  beforeSequence: Schema.optionalKey(
    NonNegativeInt.annotate({
      description: "Return messages older than this sequence for bounded backward paging.",
    }),
  ),
  ...botClaimFields,
});
export type BotRoomReadInput = typeof BotRoomReadInput.Type;

export const BotRoomReadResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  room: BotRoomView,
  topic: BotRoomTopicView,
  messages: Schema.Array(BotRoomMessageView),
  hasMoreOlder: Schema.Boolean,
  hasMoreNewer: Schema.Boolean,
  latestSequence: NonNegativeInt,
  nextBeforeSequence: Schema.NullOr(PositiveInt),
});
export type BotRoomReadResult = typeof BotRoomReadResult.Type;

export const BotRoomPostInput = Schema.Struct({
  clientRequestId: OrchestratorMcpClientRequestId.annotate({
    description:
      "Stable idempotency key; retry with the same key and identical room, topic and text to replay the same bot message without posting twice.",
  }),
  groupId: BotRoomId.annotate({
    description:
      "Explicit room id from bot_room_list. bot_room_post only runs from an owner-directed private Home turn and never infers a room from the current chat or UI lists.",
  }),
  threadId: BotRoomTopicId.annotate({
    description:
      "Explicit existing topic id from bot_room_list. Posting never creates a topic or falls back to another room.",
  }),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_ROOM_POST_MAX_TEXT_CHARS)).annotate({
    description:
      "Message body posted as this bound bot. Address selected members only with explicit @Handle mentions; @everyone never broadcasts.",
  }),
  ...botClaimFields,
});
export type BotRoomPostInput = typeof BotRoomPostInput.Type;

export const BotRoomPostResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  groupId: BotRoomId,
  threadId: BotRoomTopicId,
  message: BotRoomMessageView,
  replayed: Schema.Boolean,
  targets: Schema.Array(TrimmedNonEmptyString),
  hopDepth: NonNegativeInt,
  nextHopDepth: NonNegativeInt,
  loopStopped: Schema.Boolean,
  turnGeneration: NonNegativeInt,
});
export type BotRoomPostResult = typeof BotRoomPostResult.Type;

export const BotMcpChatStatus = Schema.Literals(["open", "archived", "closed"]);
export type BotMcpChatStatus = typeof BotMcpChatStatus.Type;

export const BotMcpItemStatus = Schema.Literals([
  "planned",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
]);
export type BotMcpItemStatus = typeof BotMcpItemStatus.Type;

export const BotMcpItemAuthorKind = Schema.Literals(["owner", "bot", "worker", "system"]);
export type BotMcpItemAuthorKind = typeof BotMcpItemAuthorKind.Type;

export const BotMcpWaitStatus = Schema.Literals(["active", "resolved", "cancelled", "expired"]);
export type BotMcpWaitStatus = typeof BotMcpWaitStatus.Type;

export const BotMcpAutomationStatus = Schema.Literals(["active", "paused", "archived"]);
export type BotMcpAutomationStatus = typeof BotMcpAutomationStatus.Type;

export const BotMcpAskKind = Schema.Literals(["decision", "approval", "owner-action"]);
export type BotMcpAskKind = typeof BotMcpAskKind.Type;

export const BotMcpChatView = Schema.Struct({
  chatId: BotChatId,
  botId: BotId,
  kind: BotMcpChatKind,
  title: Schema.NullOr(Schema.String),
  status: BotMcpChatStatus,
  parentChatId: Schema.NullOr(BotChatId),
  metadata: JsonObject,
  environmentId: Schema.optionalKey(Schema.NullOr(EnvironmentId)),
  threadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  generation: Schema.optionalKey(Schema.Int),
  locationState: Schema.optionalKey(Schema.Literals(["preparing", "ready", "failed", "closed"])),
  createdEpoch: PositiveInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  closedAt: Schema.NullOr(IsoDateTime),
});
export type BotMcpChatView = typeof BotMcpChatView.Type;

export const BotItemAssigneeKind = Schema.Literals(["bot", "owner"]);
export type BotItemAssigneeKind = typeof BotItemAssigneeKind.Type;

export const BotItemHandoffStatus = Schema.Literals([
  "none",
  "waiting_to_notify",
  "notified",
  "pending_delivery",
]);
export type BotItemHandoffStatus = typeof BotItemHandoffStatus.Type;

export const BotItemLegacyAlias = Schema.Struct({
  botId: BotId,
  botName: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  number: PositiveInt,
});
export type BotItemLegacyAlias = typeof BotItemLegacyAlias.Type;

export const BotItemAssignmentEvent = Schema.Struct({
  eventId: TrimmedNonEmptyString,
  itemId: BotItemId,
  versionAfter: PositiveInt,
  fromBotId: BotId,
  fromBotName: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  fromAssigneeKind: BotItemAssigneeKind,
  fromChatId: Schema.NullOr(BotChatId),
  fromNumber: PositiveInt,
  toBotId: BotId,
  toBotName: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  toAssigneeKind: BotItemAssigneeKind,
  toChatId: Schema.NullOr(BotChatId),
  toNumber: PositiveInt,
  actorKind: Schema.Literals(["owner", "bot", "system"]),
  actorId: Schema.NullOr(TrimmedNonEmptyString),
  note: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
});
export type BotItemAssignmentEvent = typeof BotItemAssignmentEvent.Type;

export const BotItemReassignTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("owner") }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    botId: BotId,
    chatId: Schema.optionalKey(Schema.NullOr(BotChatId)),
  }),
]);
export type BotItemReassignTarget = typeof BotItemReassignTarget.Type;

export const BotMcpItemView = Schema.Struct({
  itemId: BotItemId,
  botId: BotId,
  chatId: Schema.NullOr(BotChatId),
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  doneMeans: Schema.NullOr(Schema.String),
  status: BotMcpItemStatus,
  version: PositiveInt,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  closeNote: Schema.NullOr(Schema.String),
  lastActivityAt: IsoDateTime,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  closedAt: Schema.NullOr(IsoDateTime),
  assigneeKind: Schema.optionalKey(BotItemAssigneeKind),
  assignmentVersion: Schema.optionalKey(NonNegativeInt),
  handoffStatus: Schema.optionalKey(BotItemHandoffStatus),
  handoffError: Schema.optionalKey(Schema.NullOr(Schema.String)),
  legacyAliases: Schema.optionalKey(Schema.Array(BotItemLegacyAlias)),
});
export type BotMcpItemView = typeof BotMcpItemView.Type;

export const BotMcpItemCommentView = Schema.Struct({
  commentId: TrimmedNonEmptyString,
  itemId: BotItemId,
  authorKind: BotMcpItemAuthorKind,
  authorId: Schema.NullOr(Schema.String),
  body: Schema.String,
  createdAt: IsoDateTime,
});
export type BotMcpItemCommentView = typeof BotMcpItemCommentView.Type;

export const BotMcpWaitView = Schema.Struct({
  waitId: BotWaitId,
  botId: BotId,
  chatId: Schema.NullOr(BotChatId),
  itemId: Schema.NullOr(BotItemId),
  kind: TrimmedNonEmptyString,
  reason: Schema.String,
  status: BotMcpWaitStatus,
  dueAt: Schema.NullOr(IsoDateTime),
  resolution: Schema.NullOr(Schema.String),
  metadata: JsonObject,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type BotMcpWaitView = typeof BotMcpWaitView.Type;

export const BotMcpAutomationView = Schema.Struct({
  automationId: BotAutomationId,
  botId: BotId,
  chatId: Schema.NullOr(BotChatId),
  kind: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  schedule: Schema.NullOr(Schema.String),
  timeZone: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  status: BotMcpAutomationStatus,
  eventSource: Schema.NullOr(Schema.String),
  eventName: Schema.NullOr(Schema.String),
  config: JsonObject,
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotMcpAutomationView = typeof BotMcpAutomationView.Type;

export const BotWebhookReachability = Schema.Literals(["relay", "local_only"]);
export type BotWebhookReachability = typeof BotWebhookReachability.Type;

/**
 * A generic Bot webhook attached to one automation. `localPath` always carries the secret token
 * segment; `url` is populated only when this environment has a relay hook base URL.
 */
export const BotWebhookView = Schema.Struct({
  hookId: TrimmedNonEmptyString,
  botId: BotId,
  automationId: BotAutomationId,
  chatId: Schema.NullOr(BotChatId),
  enabled: Schema.Boolean,
  url: Schema.NullOr(Schema.String),
  localPath: TrimmedNonEmptyString,
  reachability: BotWebhookReachability,
  reachabilityNote: Schema.String,
  hmacEnabled: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  rotatedAt: Schema.NullOr(IsoDateTime),
});
export type BotWebhookView = typeof BotWebhookView.Type;

export const BotWebhookManageAction = Schema.Literals([
  "get",
  "create",
  "rotate",
  "set_hmac",
  "disable_hmac",
  "delete",
]);
export type BotWebhookManageAction = typeof BotWebhookManageAction.Type;

export const BotWebhookManageInput = Schema.Struct({
  action: BotWebhookManageAction.annotate({
    description:
      "`get` reads the webhook URL and reachability; `create` attaches one to an automation; `rotate` replaces its token; `set_hmac` enables or updates body signing (returning the secret once); `disable_hmac` stops signing; `delete` removes the webhook and its URL.",
  }),
  automationId: BotAutomationId.annotate({
    description: "Automation id owned by this bot that the webhook triggers.",
  }),
  chatId: Schema.optionalKey(
    Schema.NullOr(BotChatId).annotate({
      description:
        "Optional open home or side chat that receives deliveries; omitted uses the bot's open Home chat.",
    }),
  ),
  hmacSecret: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({
      description:
        "Optional caller-supplied HMAC secret for create or set_hmac. Omit set_hmac's to generate a random secret; the secret is returned once.",
    }),
  ),
  rotateSecret: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "With set_hmac, replace an existing HMAC secret and return the new one once.",
    }),
  ),
  ...botClaimFields,
});
export type BotWebhookManageInput = typeof BotWebhookManageInput.Type;

export const BotWebhookManageResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  webhook: Schema.NullOr(BotWebhookView),
  hmacSecret: Schema.optionalKey(Schema.String),
  deleted: Schema.optionalKey(Schema.Boolean),
});
export type BotWebhookManageResult = typeof BotWebhookManageResult.Type;

export const BotMemoryUndoInput = Schema.Struct({
  clientRequestId: Schema.optionalKey(
    OrchestratorMcpClientRequestId.annotate({
      description:
        "Optional idempotency key; retry with the same key and revision to replay the undo.",
    }),
  ),
  revision: PositiveInt.annotate({
    description:
      "Memory revision number to restore for its file, as returned by bot_memory_read or bot_memory_write.",
  }),
  ...botClaimFields,
});
export type BotMemoryUndoInput = typeof BotMemoryUndoInput.Type;

export const BotMemoryUndoResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  revertedFromRevision: PositiveInt,
  createdAt: IsoDateTime,
  epoch: PositiveInt,
  replayed: Schema.Boolean,
});
export type BotMemoryUndoResult = typeof BotMemoryUndoResult.Type;

export const BotChatListInput = Schema.Struct({
  kind: Schema.optionalKey(
    BotMcpChatKind.annotate({ description: "Only list chats of this kind." }),
  ),
  status: Schema.optionalKey(
    BotMcpChatStatus.annotate({ description: "Only list chats with this status." }),
  ),
  ...botClaimFields,
});
export type BotChatListInput = typeof BotChatListInput.Type;

export const BotChatListResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  chats: Schema.Array(BotMcpChatView),
});
export type BotChatListResult = typeof BotChatListResult.Type;

export const BotChatOpenInput = Schema.Struct({
  kind: Schema.optionalKey(
    Schema.Literals(["home", "side"]).annotate({
      description:
        "Chat to open: `home` reuses or creates the home chat; `side` (default) opens a side chat.",
    }),
  ),
  title: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({ description: "Title for an opened chat." }),
  ),
  chatId: Schema.optionalKey(
    BotChatId.annotate({ description: "Optional explicit chat id so a retried open is stable." }),
  ),
  metadata: Schema.optionalKey(
    JsonObject.annotate({ description: "Optional chat metadata object." }),
  ),
  ...botClaimFields,
});
export type BotChatOpenInput = typeof BotChatOpenInput.Type;

export const BotChatOpenResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  chat: BotMcpChatView,
  created: Schema.Boolean,
});
export type BotChatOpenResult = typeof BotChatOpenResult.Type;

export const BotChatResetInput = Schema.Struct({
  chatId: Schema.optionalKey(
    BotChatId.annotate({ description: "Optional id for the new home chat." }),
  ),
  title: Schema.optionalKey(
    Schema.NullOr(TrimmedNonEmptyString).annotate({ description: "Title for the new home chat." }),
  ),
  metadata: Schema.optionalKey(
    JsonObject.annotate({ description: "Metadata for the new home chat." }),
  ),
  ...botClaimFields,
});
export type BotChatResetInput = typeof BotChatResetInput.Type;

export const BotChatResetResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  archivedChat: Schema.NullOr(BotMcpChatView),
  homeChat: BotMcpChatView,
  previousChatId: Schema.optionalKey(Schema.NullOr(BotChatId)),
  chat: Schema.optionalKey(BotMcpChatView),
});
export type BotChatResetResult = typeof BotChatResetResult.Type;

export const BotItemCreateInput = Schema.Struct({
  clientRequestId: OrchestratorMcpClientRequestId.annotate({
    description:
      "Idempotency key; retry with the same key and identical fields to replay the same item.",
  }),
  itemId: Schema.optionalKey(BotItemId.annotate({ description: "Optional explicit item id." })),
  title: TrimmedNonEmptyString.annotate({ description: "Item title shown in the owner's inbox." }),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  doneMeans: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(BotMcpItemStatus),
  chatId: Schema.optionalKey(Schema.NullOr(BotChatId)),
  snoozedUntil: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  ...botClaimFields,
});
export type BotItemCreateInput = typeof BotItemCreateInput.Type;

export const BotItemCreateResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  item: BotMcpItemView,
  replayed: Schema.Boolean,
});
export type BotItemCreateResult = typeof BotItemCreateResult.Type;

export const BotItemListInput = Schema.Struct({
  status: Schema.optionalKey(
    BotMcpItemStatus.annotate({ description: "Only list items with this status." }),
  ),
  ...botClaimFields,
});
export type BotItemListInput = typeof BotItemListInput.Type;

export const BotItemListResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  items: Schema.Array(BotMcpItemView),
});
export type BotItemListResult = typeof BotItemListResult.Type;

export const BotItemUpdateInput = Schema.Struct({
  itemId: BotItemId,
  expectedVersion: Schema.optionalKey(
    PositiveInt.annotate({
      description:
        "Latest version the caller has seen; stale values are rejected with a version conflict.",
    }),
  ),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  doneMeans: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(BotMcpItemStatus),
  snoozedUntil: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  closeNote: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ...botClaimFields,
});
export type BotItemUpdateInput = typeof BotItemUpdateInput.Type;

export const BotItemUpdateResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  item: BotMcpItemView,
});
export type BotItemUpdateResult = typeof BotItemUpdateResult.Type;

export const BotItemCommentInput = Schema.Struct({
  itemId: BotItemId,
  clientRequestId: OrchestratorMcpClientRequestId.annotate({
    description: "Idempotency key; retry with the same key and identical comment to replay it.",
  }),
  body: Schema.String.annotate({ description: "Comment text." }),
  authorKind: Schema.optionalKey(
    Schema.Literals(["bot", "worker", "system"]).annotate({
      description:
        "Comment author kind; defaults to `bot`. Owner comments are never forged by a bot tool.",
    }),
  ),
  authorId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  ...botClaimFields,
});
export type BotItemCommentInput = typeof BotItemCommentInput.Type;

export const BotItemCommentResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  comment: BotMcpItemCommentView,
  replayed: Schema.Boolean,
});
export type BotItemCommentResult = typeof BotItemCommentResult.Type;

export const BotItemReassignInput = Schema.Struct({
  itemId: BotItemId.annotate({ description: "Work item to reassign." }),
  expectedVersion: PositiveInt.annotate({
    description: "Latest item version seen; stale values are rejected with a version conflict.",
  }),
  target: BotItemReassignTarget.annotate({
    description:
      "New owner: `{ kind: 'owner' }` for the human owner, or `{ kind: 'bot', botId, chatId? }` for a Bot. A Bot target defaults to its open Home chat; an explicit chatId must be its own open home or side chat.",
  }),
  note: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description: "Optional handoff note for the recipient.",
    }),
  ),
  clientRequestId: Schema.optionalKey(
    OrchestratorMcpClientRequestId.annotate({
      description:
        "Optional idempotency key; retry with the same key and identical fields to replay the result without sending another notification.",
    }),
  ),
  ...botClaimFields,
});
export type BotItemReassignInput = typeof BotItemReassignInput.Type;

export const BotItemReassignResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  item: BotMcpItemView,
  event: Schema.NullOr(BotItemAssignmentEvent),
  unchanged: Schema.Boolean,
  replayed: Schema.Boolean,
  handoffStatus: BotItemHandoffStatus,
  handoffError: Schema.NullOr(Schema.String),
});
export type BotItemReassignResult = typeof BotItemReassignResult.Type;

export const BotWaitUpsertInput = Schema.Struct({
  waitId: Schema.optionalKey(
    BotWaitId.annotate({ description: "Optional explicit wait id to update." }),
  ),
  chatId: Schema.optionalKey(Schema.NullOr(BotChatId)),
  itemId: Schema.optionalKey(Schema.NullOr(BotItemId)),
  kind: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({ description: "Wait kind, such as `decision`." }),
  ),
  reason: Schema.String.annotate({ description: "What is being waited on." }),
  status: Schema.optionalKey(BotMcpWaitStatus),
  dueAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  resolution: Schema.optionalKey(Schema.NullOr(Schema.String)),
  metadata: Schema.optionalKey(JsonObject),
  prKey: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({
      description:
        "Pull request to watch, as `owner/repo#123` or `<host>/owner/repo#123` (for example `github.com/owner/repo#123`). The key is normalized to canonical `<host>/<owner>/<repo>#<N>`; legacy `owner/repo#N` means `github.com/owner/repo#N`. Requires `itemId` and `headSha` and arms a durable watch on this bot's Chaos thread that wakes this bot on CI and review changes.",
    }),
  ),
  headSha: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({
      description:
        "Commit the watch is pinned to. Read it fresh with gh; changes on other commits never wake this bot.",
    }),
  ),
  ...botClaimFields,
});
export type BotWaitUpsertInput = typeof BotWaitUpsertInput.Type;

export const BotWaitUpsertResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  wait: BotMcpWaitView,
});
export type BotWaitUpsertResult = typeof BotWaitUpsertResult.Type;

export const BotWaitResolveInput = Schema.Struct({
  waitId: BotWaitId,
  status: Schema.optionalKey(Schema.Literals(["resolved", "cancelled", "expired"])),
  resolution: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ...botClaimFields,
});
export type BotWaitResolveInput = typeof BotWaitResolveInput.Type;

export const BotWaitResolveResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  wait: BotMcpWaitView,
});
export type BotWaitResolveResult = typeof BotWaitResolveResult.Type;

export const BotAutomationListInput = Schema.Struct({
  ...botClaimFields,
});
export type BotAutomationListInput = typeof BotAutomationListInput.Type;

export const BotAutomationListResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  automations: Schema.Array(BotMcpAutomationView),
});
export type BotAutomationListResult = typeof BotAutomationListResult.Type;

export const BotAutomationUpsertInput = Schema.Struct({
  automationId: Schema.optionalKey(
    BotAutomationId.annotate({ description: "Optional explicit automation id to update." }),
  ),
  chatId: Schema.optionalKey(Schema.NullOr(BotChatId)),
  kind: Schema.optionalKey(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  schedule: Schema.optionalKey(Schema.NullOr(Schema.String)),
  timeZone: TrimmedNonEmptyString.annotate({
    description: "Explicit IANA time zone, such as `America/New_York`; unknown zones are rejected.",
  }),
  enabled: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(BotMcpAutomationStatus),
  eventSource: Schema.optionalKey(Schema.NullOr(Schema.String)),
  eventName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  config: Schema.optionalKey(JsonObject),
  nextRunAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  lastRunAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  ...botClaimFields,
});
export type BotAutomationUpsertInput = typeof BotAutomationUpsertInput.Type;

export const BotAutomationUpsertResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  automation: BotMcpAutomationView,
});
export type BotAutomationUpsertResult = typeof BotAutomationUpsertResult.Type;

export const BotAutomationPauseInput = Schema.Struct({
  automationId: BotAutomationId.annotate({
    description: "Automation id owned by this bot to pause.",
  }),
  ...botClaimFields,
});
export type BotAutomationPauseInput = typeof BotAutomationPauseInput.Type;

export const BotAutomationPauseResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  automation: BotMcpAutomationView,
});
export type BotAutomationPauseResult = typeof BotAutomationPauseResult.Type;

export const BotAskOwnerInput = Schema.Struct({
  clientRequestId: Schema.optionalKey(
    OrchestratorMcpClientRequestId.annotate({
      description: "Optional idempotency key when creating a new needs-you ask.",
    }),
  ),
  title: TrimmedNonEmptyString.annotate({
    description: "Item title shown in the Needs-you inbox.",
  }),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  doneMeans: Schema.optionalKey(Schema.NullOr(Schema.String)),
  question: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description: "Question the owner answers; defaults to the item title.",
    }),
  ),
  ask: Schema.optionalKey(
    Schema.NullOr(BotMcpAskKind).annotate({
      description:
        "How the owner answers: `decision` (default), `approval`, or `owner-action`. Pass null to mark the item needs_you without a wait.",
    }),
  ),
  chatId: Schema.optionalKey(Schema.NullOr(BotChatId)),
  itemId: Schema.optionalKey(
    BotItemId.annotate({
      description: "Update this existing item to needs_you instead of creating one.",
    }),
  ),
  expectedVersion: Schema.optionalKey(
    PositiveInt.annotate({ description: "Latest item version seen when updating `itemId`." }),
  ),
  snoozedUntil: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  metadata: Schema.optionalKey(JsonObject),
  ...botClaimFields,
});
export type BotAskOwnerInput = typeof BotAskOwnerInput.Type;

export const BotAskOwnerResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  item: BotMcpItemView,
  wait: Schema.NullOr(BotMcpWaitView),
  replayed: Schema.Boolean,
});
export type BotAskOwnerResult = typeof BotAskOwnerResult.Type;

export const BotWorkerAttachment = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)).annotate({
    description: "Original attachment path; preserved verbatim when a target cannot carry it.",
  }),
  name: Schema.optionalKey(TrimmedNonEmptyString),
  mediaType: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotWorkerAttachment = typeof BotWorkerAttachment.Type;

export const BotWorkerDispatchStatus = Schema.Literals([
  "planned",
  "launched",
  "blocked",
  "failed",
  "unknown_outcome",
]);
export type BotWorkerDispatchStatus = typeof BotWorkerDispatchStatus.Type;

export const BotWorkerWorkspaceStrategy = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("root"),
    branch: Schema.optional(GitRefName),
  }),
  Schema.Struct({
    type: Schema.Literal("existing_worktree"),
    worktreePath: TrimmedNonEmptyString,
    branch: Schema.optional(GitRefName),
  }),
  Schema.Struct({
    type: Schema.Literal("worktree"),
    baseRef: Schema.optional(GitRefName),
    branch: Schema.optional(GitRefName),
    startFromOrigin: Schema.optional(Schema.Boolean),
    repositories: Schema.optional(
      Schema.Array(Schema.Struct({ path: TrimmedNonEmptyString }))
        .check(Schema.isMaxLength(PROJECT_TRACKED_FOLDERS_MAX))
        .annotate({
          description: "Tracked Git folders to give a worktree. Default: all, or none above 8.",
        }),
    ),
  }),
]);
export type BotWorkerWorkspaceStrategy = typeof BotWorkerWorkspaceStrategy.Type;

export const BotWorkerDispatchInput = Schema.Struct({
  clientRequestId: OrchestratorMcpClientRequestId.annotate({
    description:
      "Idempotency key; retry with the same key and identical fields to replay the same worker dispatch without launching a second worker thread.",
  }),
  dispatchId: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({
      description: "Stable dispatch id; defaults to clientRequestId.",
    }),
  ),
  itemId: BotItemId.annotate({ description: "Work item the worker is dispatched for." }),
  chatId: BotChatId.annotate({
    description:
      "Business chat that receives the worker's reports and completion, failure or needs_input wake-ups; a closed side chat hands them to the open Home chat.",
  }),
  targetEnvironmentId: Schema.optionalKey(
    EnvironmentId.annotate({
      description: "Environment where the worker runs; defaults to the calling environment.",
    }),
  ),
  workerThreadId: Schema.optionalKey(
    ThreadId.annotate({
      description:
        "Existing or reserved worker thread id; omit when the target environment creates the worker thread.",
    }),
  ),
  commandId: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({
      description:
        "Stable native command id; defaults to command:bot:worker-dispatch:<dispatchId>.",
    }),
  ),
  projectId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  workspaceRoot: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  modelSelection: Schema.optionalKey(
    OrchestratorMcpModelSelection.annotate({
      description:
        "Provider instance and model for the worker. Must name an enabled, available provider and an advertised model; unknown, disabled, errored, or unauthenticated choices fail closed with invalid_request on the execution target. Omit for a new worker to inherit the Bot's saved Worker default or the unique active caller run's model; a fresh launch with neither fails with an actionable error. An existing worker keeps its model unless this overrides it.",
    }),
  ),
  workspaceStrategy: Schema.optionalKey(
    BotWorkerWorkspaceStrategy.annotate({
      description:
        "Where the worker thread runs: `worktree` (separate checkout; requires a bound or specified git project; use for parallel or code-editing workers), `existing_worktree` (bind worktreePath), or `root` (default).",
    }),
  ),
  payload: JsonObject.annotate({ description: "Dispatch payload recorded with the worker." }),
  attachments: Schema.optionalKey(Schema.Array(BotWorkerAttachment)),
  ...botClaimFields,
});
export type BotWorkerDispatchInput = typeof BotWorkerDispatchInput.Type;

export const BotWorkerDispatchResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  workerId: TrimmedNonEmptyString,
  itemId: BotItemId,
  chatId: BotChatId,
  dispatchId: TrimmedNonEmptyString,
  commandId: TrimmedNonEmptyString,
  targetEnvironmentId: EnvironmentId,
  workerThreadId: Schema.NullOr(ThreadId),
  bindingId: TrimmedNonEmptyString,
  outboxActionId: TrimmedNonEmptyString,
  controlVersion: NonNegativeInt,
  dispatchStatus: BotWorkerDispatchStatus,
  remoteThreadKey: Schema.NullOr(TrimmedNonEmptyString),
  remoteCommandKey: Schema.NullOr(TrimmedNonEmptyString),
  replayed: Schema.Boolean,
});
export type BotWorkerDispatchResult = typeof BotWorkerDispatchResult.Type;

export const BotWorkerControlState = Schema.Literals([
  "user_owned",
  "bot_managed",
  "user_taken_over",
]);
export type BotWorkerControlState = typeof BotWorkerControlState.Type;

export const BotWorkerListInput = Schema.Struct({
  itemId: Schema.optionalKey(
    BotItemId.annotate({ description: "Only list workers of this item." }),
  ),
  ...botClaimFields,
});
export type BotWorkerListInput = typeof BotWorkerListInput.Type;

export const BotMcpWorkerView = Schema.Struct({
  workerId: TrimmedNonEmptyString,
  botId: BotId,
  itemId: BotItemId,
  chatId: BotChatId,
  originChatId: Schema.NullOr(BotChatId),
  targetEnvironmentId: EnvironmentId,
  workerThreadId: Schema.NullOr(ThreadId),
  dispatchId: TrimmedNonEmptyString,
  commandId: TrimmedNonEmptyString,
  commandType: TrimmedNonEmptyString,
  bindingId: TrimmedNonEmptyString,
  controlVersion: NonNegativeInt,
  dispatchStatus: BotWorkerDispatchStatus,
  remoteThreadKey: Schema.NullOr(TrimmedNonEmptyString),
  remoteCommandKey: Schema.NullOr(TrimmedNonEmptyString),
  controlState: BotWorkerControlState,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotMcpWorkerView = typeof BotMcpWorkerView.Type;

export const BotWorkerListResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  workers: Schema.Array(BotMcpWorkerView),
});
export type BotWorkerListResult = typeof BotWorkerListResult.Type;

export const BotWorkerReportKind = Schema.Literals([
  "progress",
  "completed",
  "failed",
  "needs_input",
]);
export type BotWorkerReportKind = typeof BotWorkerReportKind.Type;

export const BotWorkerReportInput = Schema.Struct({
  workerId: TrimmedNonEmptyString.annotate({ description: "Worker that produced the report." }),
  kind: Schema.optionalKey(
    BotWorkerReportKind.annotate({
      description:
        "Report kind; defaults to `completed`. `progress` is recorded on the item only. `completed`, `failed` and `needs_input` wake a live bot on the delivery chat; `needs_input` still needs `bot_ask_owner` to put a question in Needs you.",
    }),
  ),
  body: Schema.String.annotate({ description: "Worker report text recorded on the item." }),
  clientRequestId: Schema.optionalKey(
    OrchestratorMcpClientRequestId.annotate({
      description: "Optional idempotency key; retry with the same key and body to replay.",
    }),
  ),
  deliveryChatId: Schema.optionalKey(
    BotChatId.annotate({
      description:
        "Explicit delivery chat. A closed, missing or different-bot chat fails instead of being silently rerouted.",
    }),
  ),
  ...botClaimFields,
});
export type BotWorkerReportInput = typeof BotWorkerReportInput.Type;

export const BotWorkerReportResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  workerId: TrimmedNonEmptyString,
  itemId: BotItemId,
  commentId: TrimmedNonEmptyString,
  chatId: BotChatId,
  destination: Schema.Literals(["chat", "home"]),
  handedOver: Schema.Boolean,
  delivered: Schema.Boolean.annotate({
    description:
      "True only when a wake was owned by this report and its durable outbox action has a real target receipt (accepted or completed). A just-queued wake, progress, retained history, or a paused/archived bot reports false.",
  }),
  retainedOnly: Schema.Boolean.annotate({
    description:
      "True when the worker no longer owns its thread or its item is closed: the report was kept as history and did not count as new activity.",
  }),
});
export type BotWorkerReportResult = typeof BotWorkerReportResult.Type;

export const BotOfferCreateReason = Schema.Literals(["name_taken"]);
export type BotOfferCreateReason = typeof BotOfferCreateReason.Type;

export const BotOfferCreateInput = Schema.Struct({
  clientRequestId: OrchestratorMcpClientRequestId.annotate({
    description:
      "Stable idempotency key; retry with the same key and identical name, purpose and templateId to replay the same offer and card without creating another.",
  }),
  name: BotOfferName.annotate({
    description:
      "Proposed name for the separate new Bot. Must differ from every existing Bot name; ask your owner if the name is genuinely missing.",
  }),
  purpose: BotOfferPurpose.annotate({
    description:
      "One-sentence purpose for the separate new Bot, bounded to 1000 characters. Ask one short question only if the purpose is genuinely missing.",
  }),
  templateId: Schema.optionalKey(Schema.NullOr(BotOfferTemplateId)).annotate({
    description:
      "Optional existing built-in or personal template id listed by `bot_offer_template_list`; omit or null to propose a blank Bot. Never guess an id.",
  }),
  ...botClaimFields,
});
export type BotOfferCreateInput = typeof BotOfferCreateInput.Type;

export const BotOfferCreateResult = Schema.Struct({
  offered: Schema.Boolean,
  offerId: Schema.optionalKey(BotOfferId),
  state: Schema.optionalKey(BotOfferState),
  reason: Schema.optionalKey(BotOfferCreateReason),
  message: Schema.String,
});
export type BotOfferCreateResult = typeof BotOfferCreateResult.Type;

export const BotOfferTemplateListInput = Schema.Struct({
  ...botClaimFields,
});
export type BotOfferTemplateListInput = typeof BotOfferTemplateListInput.Type;

export const BotOfferTemplateSummary = Schema.Struct({
  templateId: BotOfferTemplateId.annotate({
    description: "Exact template id from this list; pass it verbatim to `bot_offer_create`.",
  }),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_OFFER_TEMPLATE_NAME_MAX_LENGTH)),
  line: Schema.String.check(Schema.isMaxLength(BOT_OFFER_TEMPLATE_SUMMARY_MAX_LENGTH)).annotate({
    description:
      "One-line summary of what a Bot made from this template does. Never contains the full definition, private memory, credentials or activation state.",
  }),
});
export type BotOfferTemplateSummary = typeof BotOfferTemplateSummary.Type;

export const BotOfferTemplateListResult = Schema.Struct({
  botId: BotId,
  epoch: PositiveInt,
  templates: Schema.Array(BotOfferTemplateSummary).annotate({
    description: `Bounded list of built-in templates and eligible personal templates on this Bot's Home (at most ${BOT_OFFER_TEMPLATE_LIST_MAX}).`,
  }),
  templatesTruncated: Schema.Boolean.annotate({
    description: "True when more eligible templates exist than the bounded list returned.",
  }),
});
export type BotOfferTemplateListResult = typeof BotOfferTemplateListResult.Type;
