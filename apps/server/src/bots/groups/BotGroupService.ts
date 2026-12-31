// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local room, thread, message and turn ids; ids are not replay seeds or credentials.
/**
 * Source: stablyai/orca @ fd496e64a (MIT)
 * Personal multi-bot group runtime: mention routing with hop cap, cross-machine refs, recovery integrity.
 */
import * as NodeCrypto from "node:crypto";

import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import {
  BOT_GROUP_MENTION_END,
  BOT_GROUP_MENTION_GLUED_END,
  BOT_GROUP_MENTION_SKIPPED_PREFIX,
  BOT_GROUP_MENTION_START,
  BOT_GROUP_REPLY_MENTION_END,
  botGroupMemberIdentity,
  resolveBotGroupMemberLabels,
} from "@t3tools/shared/botGroupMentions";

import {
  routeAutomationTarget,
  type BotChatTarget,
  type MailRouteFailureCode,
} from "../domain/mailRouting.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";

export const DEFAULT_MAX_BOT_HOP_DEPTH = 4;
export const BOT_GROUP_MESSAGE_SCOPE = "group_room" as const;
/**
 * The sentinel a member row stores for the machine serving the room. A real machine id stays
 * verbatim, so `local` means "whichever process reads this row", never a specific host.
 */
export const BOT_GROUP_LOCAL_MACHINE_ID = "local" as const;
export const DEFAULT_GROUP_TURN_LIMIT = 16;
const BOT_ROOM_LIST_MAX_ROOMS = 50;
const BOT_ROOM_LIST_MAX_TOPICS = 10;
const BOT_ROOM_LIST_MAX_MEMBERS = 20;
const BOT_ROOM_READ_DEFAULT_LIMIT = 20;
const BOT_ROOM_READ_MAX_LIMIT = 50;
export type BotGroupMessageScope = typeof BOT_GROUP_MESSAGE_SCOPE;
const LOCAL_MACHINE_ID = BOT_GROUP_LOCAL_MACHINE_ID;
const THREAD_TITLE_MAX_LENGTH = 80;
const EVERYONE = "@everyone";
const RECENT_GROUP_TURN_MESSAGES = 20;

// Compact port of orca's mention parser (src/shared/bots/bot-group-mentions.ts).
export type BotGroupMentionMatch = "member" | "everyone" | "ambiguous" | "none";

export interface BotGroupMention {
  readonly start: number;
  readonly end: number;
  readonly leading: boolean;
  readonly match: BotGroupMentionMatch;
  readonly ids: readonly string[];
}

export interface BotGroupNamedMember {
  readonly id: string;
  readonly name: string;
}

const LEADING_GAP = /^[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]*$/u;
const QUOTED_ROOM_HISTORY = /<quoted_room_history>[\s\S]*?(?:<\/quoted_room_history>|(?![\s\S]))/gu;
const QUOTED_STRINGS = /\u201c[^\u201d]*\u201d|"[^"\n]*"/gu;
// Code, block quotes and quoted prose are data, never addresses; blanked to keep offsets.
const UNADDRESSED_PROSE =
  /```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))|`[^`\n]*`|^[ \t]*>.*$|\u201c[^\u201d]*\u201d|"[^"\n]*"/gmu;
const QUOTED_FILE_REFERENCES = /@(?:"[^"\n]*"|'[^'\n]*'|(?:[\\/~]|[a-zA-Z]:[\\/])\S*)/gu;
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(
    `@(?:"[^"\\n]*"|'[^'\\n]*'|(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*)|${unaddressed.source}`,
    "gmu",
  );
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE);
const UNADDRESSED_REPLY = withFileReferences(QUOTED_STRINGS);

const blank = (span: string): string => " ".repeat(span.length);

function putCandidate(list: string[] | undefined, id: string, reset: boolean): string[] {
  const candidates = list ?? [];
  candidates.length = reset ? 0 : candidates.length;
  candidates.push(id);
  return candidates;
}

/** Every `@` in `text` that could address someone: the longest member name it spells, `@everyone`,
 *  or `none` with the unmatched `@word`. */
export function botGroupMentions(
  text: string,
  members: readonly BotGroupNamedMember[],
  everyone: readonly string[],
  nameEnd = BOT_GROUP_MENTION_END,
): BotGroupMention[] {
  const mentions: BotGroupMention[] = [];
  let leadingEnd: number | null = 0;
  for (const found of text.matchAll(BOT_GROUP_MENTION_START)) {
    const prefix = found[1] ?? "";
    const start = found.index + prefix.length;
    const previousEnd = mentions.at(-1)?.end ?? -1;
    if (
      start < previousEnd ||
      (BOT_GROUP_MENTION_SKIPPED_PREFIX.test(prefix) && found.index > previousEnd)
    ) {
      continue;
    }
    const rest = text.slice(start);
    const leading: boolean = leadingEnd !== null && LEADING_GAP.test(text.slice(leadingEnd, start));
    let longestSpelled = 0;
    let strongLength = -1;
    let gluedLength = -1;
    let strong: string[] | undefined;
    let glued: string[] | undefined;
    for (const bot of members) {
      const length = bot.name.length;
      if (length === 0 || rest.slice(1, 1 + length).toLowerCase() !== bot.name.toLowerCase()) {
        continue;
      }
      longestSpelled = Math.max(longestSpelled, length);
      const after = rest.slice(1 + length);
      if (nameEnd.test(after) && length >= strongLength) {
        strong = putCandidate(strong, bot.id, length > strongLength);
        strongLength = length;
      } else if (length >= longestSpelled && BOT_GROUP_MENTION_GLUED_END.test(after)) {
        glued = putCandidate(glued, bot.id, length > gluedLength);
        gluedLength = length;
      }
    }
    const best = gluedLength === longestSpelled ? glued : strong;
    const longest = gluedLength === longestSpelled ? gluedLength : strongLength;
    const broadcast =
      /^@everyone/iu.test(rest) &&
      (nameEnd.test(rest.slice(EVERYONE.length)) ||
        (EVERYONE.length - 1 >= longestSpelled &&
          BOT_GROUP_MENTION_GLUED_END.test(rest.slice(EVERYONE.length))));
    const clash = broadcast && longest === EVERYONE.length - 1;
    const mention: BotGroupMention =
      broadcast && best === undefined
        ? { start, end: start + EVERYONE.length, leading, match: "everyone", ids: everyone }
        : best !== undefined
          ? {
              start,
              end: start + 1 + longest,
              leading,
              match: best.length > 1 || clash ? "ambiguous" : "member",
              ids: best,
            }
          : {
              start,
              end: start + (/^@[^\s@]*/u.exec(rest)?.[0].length ?? 1),
              leading,
              match: "none",
              ids: [],
            };
    mentions.push(mention);
    leadingEnd = leading ? mention.end : null;
  }
  return mentions;
}

/** Other members a reply hands off to, in order, outside quoted room history and quoted prose. */
export function botGroupReplyMentions(
  prose: string,
  members: readonly BotGroupNamedMember[],
  speakerId: string,
): { readonly id: string; readonly start: number }[] {
  const unquoted = prose.replace(QUOTED_ROOM_HISTORY, blank);
  const masked = unquoted.replace(QUOTED_FILE_REFERENCES, blank).replace(UNADDRESSED_REPLY, blank);
  const named = new Map<string, number>();
  for (const mention of botGroupMentions(masked, members, [], BOT_GROUP_REPLY_MENTION_END)) {
    const [id] = mention.ids;
    if (mention.match === "member" && id !== undefined && id !== speakerId && !named.has(id)) {
      named.set(id, mention.start);
    }
  }
  return [...named].map(([id, start]) => ({ id, start }));
}

export function remoteMemberKey(member: {
  readonly machineId: string;
  readonly botId: string;
}): string {
  return `remote:${member.machineId}:${member.botId}`;
}

export function memberMentionKey(member: {
  readonly machineId: string;
  readonly botId: string;
}): string {
  return member.machineId === LOCAL_MACHINE_ID ? member.botId : remoteMemberKey(member);
}

const sliceAtCodeUnitLimit = (text: string, limit: number): string => {
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
};

export function cutBotGroupThreadTitle(title: string): string {
  const collapsed = sliceAtCodeUnitLimit(title, 4 * THREAD_TITLE_MAX_LENGTH)
    .replace(/\s+/g, " ")
    .trim();
  return sliceAtCodeUnitLimit(collapsed, THREAD_TITLE_MAX_LENGTH).trimEnd();
}

export type BotGroupReplyMode =
  | { readonly kind: "mentions" }
  | { readonly kind: "all" }
  | { readonly kind: "bot"; readonly botId: string };

export interface BotGroupRecord {
  readonly id: string;
  readonly name: string;
  readonly replyMode: BotGroupReplyMode;
  readonly scope: BotGroupMessageScope;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotGroupMemberRecord {
  readonly groupId: string;
  readonly botId: string;
  readonly machineId: string;
  /** Effective readable label from the shared group identity policy (never persisted). */
  readonly handle: string;
  readonly sessionId: string | null;
  /** Stable legacy audience key: botId locally, remote:machine:botId remotely. */
  readonly mentionKey: string;
  readonly active: boolean;
  readonly joinedAt: string;
  readonly leftAt: string | null;
  /** Canonical label plus accepted legacy/custom aliases, without the leading @. */
  readonly aliases?: ReadonlyArray<string> | undefined;
  /** Authoritative Bot catalog label when one was verified for this member. */
  readonly botName?: string | null | undefined;
}

export interface BotGroupThreadRecord {
  readonly groupId: string;
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateBotGroupResult extends BotGroupRecord {
  readonly initialThread?: BotGroupThreadRecord | undefined;
}

export interface BotGroupMessageRecord {
  readonly id: string;
  readonly groupId: string;
  readonly threadId: string | null;
  readonly sequence: number;
  readonly senderKind: "user" | "bot";
  readonly senderBotId: string | null;
  /** Derived for persisted bot replies when their composite turn identifies one machine. */
  readonly senderMachineId?: string | null | undefined;
  readonly text: string;
  readonly scope: BotGroupMessageScope;
  readonly mentions: ReadonlyArray<string>;
  readonly mentionedAll: boolean;
  readonly targets: ReadonlyArray<string>;
  readonly loopStopped: boolean;
  readonly hopDepth: number;
  readonly nextHopDepth: number;
  readonly turnGeneration: number;
  readonly clientRequestId: string;
  readonly createdAt: string;
}

export type BotGroupTurnStatus = "active" | "dispatched" | "cancelled" | "completed" | "failed";

/** A turn still owns its reply slot: a driver must not run it again, a reply may still land. */
const IN_FLIGHT_TURN_STATUSES: ReadonlySet<BotGroupTurnStatus> = new Set(["active", "dispatched"]);

/** Turns a driver may pick up: `dispatched` already has a live run posting its reply. */
const RUNNABLE_TURN_STATUSES: ReadonlySet<BotGroupTurnStatus> = new Set(["active"]);

/** A dispatched turn may only be settled by its reconciler while it still waits on its run. */
const DISPATCHED_TURN_STATUSES: ReadonlySet<BotGroupTurnStatus> = new Set(["dispatched"]);

const TURN_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "dispatched",
  "cancelled",
  "completed",
  "failed",
]);

export interface BotGroupTurnRecord {
  readonly turnId: string;
  readonly botId: string;
  readonly machineId: string;
  readonly memberKey: string;
  readonly handle: string;
  readonly generation: number;
  readonly hopDepth: number;
  readonly status: BotGroupTurnStatus;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  /** The exact message that triggered this turn; absent on pre-upgrade queued turns. */
  readonly triggerMessageId?: string | null | undefined;
  readonly triggerSequence?: number | null | undefined;
  readonly triggerSenderMachineId?: string | null | undefined;
  readonly triggerSenderHandle?: string | null | undefined;
  /** Persistent rotation state for reconciling `dispatched` turns across ticks and restarts. */
  readonly dispatchedAt?: string | null | undefined;
  readonly checkAttempt?: number | undefined;
  readonly lastCheckedAt?: string | null | undefined;
  /** The live run a `dispatched` turn waits on, so a later tick can reconcile its reply. */
  readonly dispatchedThreadId?: string | null | undefined;
  readonly dispatchedRunId?: string | null | undefined;
  readonly dispatchedEnvironmentId?: string | null | undefined;
}

/** The dispatch metadata a turn records when its reply is produced by a real thread run. */
export interface BotGroupTurnDispatch {
  readonly threadId?: string | undefined;
  readonly runId?: string | undefined;
  readonly environmentId?: string | undefined;
}

export interface BotGroupTurnStateRecord {
  readonly groupId: string;
  readonly threadId: string | null;
  readonly turnGeneration: number;
  readonly turns: ReadonlyArray<BotGroupTurnRecord>;
  readonly activeTurns: ReadonlyArray<BotGroupTurnRecord>;
  readonly updatedAt: string | null;
}

export interface BotGroupMemberInput {
  readonly botId: string;
  readonly machineId?: string | undefined;
  readonly handle?: string | undefined;
  readonly sessionId?: string | undefined;
}

export interface CreateBotGroupInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly replyMode?: BotGroupReplyMode | undefined;
  readonly members?: ReadonlyArray<BotGroupMemberInput> | undefined;
  /** When present, the initial topic is validated and inserted atomically with the room. */
  readonly initialTopicTitle?: string | undefined;
}

export interface UpdateBotGroupPatch {
  readonly name?: string | undefined;
  readonly replyMode?: BotGroupReplyMode | undefined;
}

export interface AddBotGroupMemberInput extends BotGroupMemberInput {
  readonly groupId: string;
}

export interface RemoveBotGroupMemberInput {
  readonly groupId: string;
  readonly botId: string;
  readonly machineId?: string | undefined;
}

export interface NewBotGroupThreadInput {
  readonly groupId: string;
  readonly title: string;
  readonly id?: string | undefined;
}

export interface BotGroupThreadsPageInput {
  readonly groupId: string;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface BotGroupThreadsPage {
  readonly threads: ReadonlyArray<BotGroupThreadRecord>;
  readonly nextCursor: string | null;
}

export interface BotGroupMessagesPageInput {
  readonly groupId: string;
  readonly threadId: string;
  readonly beforeSequence?: number | undefined;
  readonly afterSequence?: number | undefined;
  readonly limit?: number | undefined;
}

export interface BotGroupMessagesPage {
  readonly messages: ReadonlyArray<BotGroupMessageRecord>;
  readonly hasMore: boolean;
  readonly hasMoreOlder: boolean;
  readonly hasMoreNewer: boolean;
  readonly nextAfterSequence: number;
  readonly latestSequence: number;
}

export interface RenameBotGroupThreadInput {
  readonly groupId: string;
  readonly threadId: string;
  readonly title: string;
}

export interface SendBotGroupMessageInput {
  readonly groupId: string;
  readonly threadId?: string | null | undefined;
  readonly senderKind: "user" | "bot";
  readonly senderBotId?: string | undefined;
  /** The machine a bot sender posts from, when the same bot is a member of two machines. */
  readonly senderMachineId?: string | undefined;
  readonly text: string;
  readonly clientRequestId: string;
  readonly hopDepth?: number | undefined;
}

export interface BotGroupRouteResult {
  readonly message: BotGroupMessageRecord;
  readonly replayed: boolean;
  readonly targets: ReadonlyArray<string>;
  readonly hopDepth: number;
  readonly nextHopDepth: number;
  readonly loopStopped: boolean;
  readonly turnGeneration: number;
}

export type RecordBotReplyResult =
  | ({ readonly ok: true } & BotGroupRouteResult)
  | {
      readonly ok: false;
      readonly error:
        | "member_left_group"
        | "stale_turn_generation"
        | "ambiguous_member_machine"
        | "client_request_conflict";
    };

export interface StopBotGroupRunResult {
  readonly groupId: string;
  readonly threadId: string | null;
  readonly turnGeneration: number;
  readonly cancelledTurns: number;
}

export interface RecordBotReplyInput {
  readonly groupId: string;
  readonly threadId?: string | null | undefined;
  readonly botId: string;
  /**
   * The machine whose member turn this replies for. Omitted, a `bot_id` with more than one
   * active member is refused instead of guessing which machine answered.
   */
  readonly machineId?: string | undefined;
  readonly turnGeneration: number;
  /** Anchors the reply to one exact in-flight turn; omitted keeps the first matching turn. */
  readonly turnId?: string | undefined;
  readonly text: string;
  readonly clientRequestId: string;
}

/** One runnable group turn plus the room context a `BotGroupTurnExecutor` needs to answer it. */
export interface BotGroupDispatchTurn {
  readonly group: BotGroupRecord;
  readonly threadId: string | null;
  readonly topicTitle: string | null;
  readonly turn: BotGroupTurnRecord;
  readonly messages: ReadonlyArray<BotGroupMessageRecord>;
  readonly triggerMessage?: BotGroupMessageRecord | null;
  readonly members: ReadonlyArray<BotGroupMemberRecord>;
  readonly maxBotHopDepth: number;
}

export type BotGroupTurnExecutionResult =
  | { readonly status: "replied"; readonly text: string }
  /** The bot answered with a quiet marker (NO_REPLY): complete the turn without posting. */
  | { readonly status: "quiet" }
  /** A real async run was started and will post its reply through `recordBotReply` later. */
  | {
      readonly status: "dispatched_async";
      readonly threadId?: string | undefined;
      readonly runId?: string | undefined;
      readonly environmentId?: string | undefined;
    }
  /** The room, topic or turn ceased to be eligible before anything was sent. */
  | { readonly status: "stopped" }
  | { readonly status: "failed"; readonly error: string };

export class BotGroupTurnExecutorError extends Schema.TaggedError<BotGroupTurnExecutorError>()(
  "BotGroupTurnExecutorError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Bot group turn executor failed: ${this.reason}`;
  }
}

export type BotGroupTurnExecutor = (
  turn: BotGroupDispatchTurn,
) => Effect.Effect<BotGroupTurnExecutionResult, BotGroupTurnExecutorError>;

export type BotGroupDispatchedTurnCheckResult =
  | { readonly status: "pending" }
  | { readonly status: "completed"; readonly text: string }
  | { readonly status: "quiet" }
  | { readonly status: "failed"; readonly error?: string };

/**
 * How a later driver tick learns whether a `dispatched` turn's live run produced a reply. A
 * checker that fails settles the turn instead of leaving it in flight forever.
 */
export type BotGroupDispatchedTurnChecker = (
  turn: BotGroupDispatchTurn,
) => Effect.Effect<BotGroupDispatchedTurnCheckResult, BotGroupTurnExecutorError>;

export interface DriveGroupTurnsOptions {
  readonly limit?: number | undefined;
  readonly executor?: BotGroupTurnExecutor | undefined;
  readonly localMachineId?: string | undefined;
  /** Every machine id this process answers for; `["local"]` is the legacy single-id shorthand. */
  readonly localMachineIds?: ReadonlyArray<string> | undefined;
  /** Reconciles `dispatched` turns, so their reply lands and wakes whoever they mention. */
  readonly checkDispatchedTurn?: BotGroupDispatchedTurnChecker | undefined;
}

export interface DriveGroupTurnsResult {
  /** Active turns examined by this call, including ones it only skipped. */
  readonly scanned: number;
  readonly replied: number;
  readonly dispatched: number;
  readonly failed: number;
  /** Turns for another machine, or already settled by a concurrent writer. */
  readonly skipped: number;
  /** Replies refused because the run stopped or the member left while the turn was in flight. */
  readonly stopped: number;
  /** Quiet turns (NO_REPLY) completed without posting a message. */
  readonly quiet: number;
  /** At least one reply hit the hop cap, so no further bot was woken. */
  readonly loopStopped: boolean;
}

export const emptyDriveGroupTurnsResult: DriveGroupTurnsResult = {
  scanned: 0,
  replied: 0,
  dispatched: 0,
  failed: 0,
  skipped: 0,
  stopped: 0,
  quiet: 0,
  loopStopped: false,
};

export interface SettleQuietBotTurnInput {
  readonly groupId: string;
  readonly threadId?: string | null | undefined;
  readonly turnId: string;
  readonly botId: string;
  readonly machineId?: string | undefined;
  readonly generation: number;
}

export interface CheckGroupAutomationInput {
  readonly groupId: string;
  readonly botId: string;
  readonly automationId: string;
  readonly machineId?: string | undefined;
  readonly threadId?: string | null | undefined;
  readonly sessionId?: string | undefined;
  readonly chatId?: string | undefined;
}

export type BotGroupAutomationCheckResult =
  | {
      readonly ok: true;
      readonly automationId: string;
      readonly chatId: string;
      readonly sessionId: string;
      readonly destination: "chat" | "home";
    }
  | {
      readonly ok: false;
      readonly automationId: string;
      readonly error: MailRouteFailureCode;
      readonly chatId?: string | undefined;
    };

export class BotGroupNotFoundError extends Schema.TaggedError<BotGroupNotFoundError>()(
  "BotGroupNotFoundError",
  {
    groupId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot group ${this.groupId} was not found.`;
  }
}

export class BotGroupThreadNotFoundError extends Schema.TaggedError<BotGroupThreadNotFoundError>()(
  "BotGroupThreadNotFoundError",
  {
    groupId: Schema.String,
    threadId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot group thread ${this.threadId} was not found in group ${this.groupId}.`;
  }
}

export class BotGroupMemberLeftError extends Schema.TaggedError<BotGroupMemberLeftError>()(
  "BotGroupMemberLeftError",
  {
    groupId: Schema.String,
    botId: Schema.String,
    automationId: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return `Bot ${this.botId} is no longer a member of group ${this.groupId}.`;
  }
}

export class BotGroupValidationError extends Schema.TaggedError<BotGroupValidationError>()(
  "BotGroupValidationError",
  {
    field: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid bot group ${this.field}: ${this.detail}`;
  }
}

export class BotGroupInvalidInputError extends Schema.TaggedError<BotGroupInvalidInputError>()(
  "BotGroupInvalidInputError",
  {
    field: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid bot group ${this.field}: ${this.detail}`;
  }
}

/**
 * A `clientRequestId` names one request. Replaying it with different content is a caller bug, not
 * an idempotent retry, so it is refused instead of returning the message the first request stored.
 */
export class BotGroupClientRequestConflictError extends Schema.TaggedError<BotGroupClientRequestConflictError>()(
  "BotGroupClientRequestConflictError",
  {
    groupId: Schema.String,
    clientRequestId: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Group ${this.groupId} already used clientRequestId ${this.clientRequestId} for a different message: ${this.detail}`;
  }
}

export class BotGroupAmbiguousMemberError extends Schema.TaggedError<BotGroupAmbiguousMemberError>()(
  "BotGroupAmbiguousMemberError",
  {
    groupId: Schema.String,
    botId: Schema.String,
  },
) {
  override get message(): string {
    return `Bot ${this.botId} is an active member of group ${this.groupId} on more than one machine; pass the machine it speaks for.`;
  }
}

export type BotGroupServiceError =
  | BotGroupNotFoundError
  | BotGroupThreadNotFoundError
  | BotGroupMemberLeftError
  | BotGroupInvalidInputError
  | BotGroupValidationError
  | BotGroupClientRequestConflictError
  | BotGroupAmbiguousMemberError
  | BotPersistence.BotDatabaseError
  | BotPersistence.BotDatabaseDisabledError
  | SqlError.SqlError;

const BOT_GROUP_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS bot_groups (
    group_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    reply_mode_json TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'group_room' CHECK (scope = 'group_room'),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_group_members (
    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    machine_id TEXT NOT NULL DEFAULT 'local',
    bot_id TEXT NOT NULL,
    handle TEXT NOT NULL,
    session_id TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    joined_at TEXT NOT NULL,
    left_at TEXT,
    PRIMARY KEY (group_id, machine_id, bot_id)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_group_members_active_idx
    ON bot_group_members (group_id, active, joined_at)`,
  `CREATE TABLE IF NOT EXISTS bot_group_threads (
    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (group_id, thread_id)
  )`,
  `CREATE TABLE IF NOT EXISTS bot_group_messages (
    message_id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL DEFAULT '',
    sequence INTEGER NOT NULL,
    sender_kind TEXT NOT NULL CHECK (sender_kind IN ('user', 'bot')),
    sender_bot_id TEXT,
    text TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'group_room' CHECK (scope = 'group_room'),
    mentions_json TEXT NOT NULL DEFAULT '[]',
    mentioned_all INTEGER NOT NULL DEFAULT 0,
    targets_json TEXT NOT NULL DEFAULT '[]',
    loop_stopped INTEGER NOT NULL DEFAULT 0,
    hop_depth INTEGER NOT NULL DEFAULT 0,
    next_hop_depth INTEGER NOT NULL DEFAULT 0,
    turn_generation INTEGER NOT NULL DEFAULT 0,
    client_request_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (group_id, client_request_id)
  )`,
  `CREATE INDEX IF NOT EXISTS bot_group_messages_thread_sequence_idx
    ON bot_group_messages (group_id, thread_id, sequence)`,
  `CREATE TABLE IF NOT EXISTS bot_group_turn_state (
    group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL DEFAULT '',
    turn_generation INTEGER NOT NULL DEFAULT 0,
    active_turns_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (group_id, thread_id)
  )`,
] as const;

export const initBotGroupSchema = Effect.fn("BotGroupService.initBotGroupSchema")(function* (
  sql: SqlClient.SqlClient,
) {
  for (const statement of BOT_GROUP_SCHEMA) {
    yield* sql.unsafe(statement);
  }
});

interface GroupRow {
  readonly group_id: string;
  readonly name: string;
  readonly reply_mode_json: string;
  readonly scope: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface MemberRow {
  readonly group_id: string;
  readonly machine_id: string;
  readonly bot_id: string;
  readonly handle: string;
  readonly session_id: string | null;
  readonly active: number | boolean;
  readonly joined_at: string;
  readonly left_at: string | null;
}

interface ThreadRow {
  readonly group_id: string;
  readonly thread_id: string;
  readonly title: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface MessageRow {
  readonly message_id: string;
  readonly group_id: string;
  readonly thread_id: string;
  readonly sequence: number;
  readonly sender_kind: string;
  readonly sender_bot_id: string | null;
  readonly text: string;
  readonly scope: string;
  readonly mentions_json: string;
  readonly mentioned_all: number | boolean;
  readonly targets_json: string;
  readonly loop_stopped: number | boolean;
  readonly hop_depth: number;
  readonly next_hop_depth: number;
  readonly turn_generation: number;
  readonly client_request_id: string;
  readonly created_at: string;
}

interface TurnStateRow {
  readonly group_id: string;
  readonly thread_id: string;
  readonly turn_generation: number;
  readonly active_turns_json: string;
  readonly updated_at: string;
}

interface ParsedTurnState {
  readonly turnGeneration: number;
  readonly turns: ReadonlyArray<BotGroupTurnRecord>;
  readonly updatedAt: string | null;
}

const serializeJson = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "[]";
  } catch {
    return "[]";
  }
};

const parseStringArray = (value: string): ReadonlyArray<string> => {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
};

const parseJsonObjectRecord = (value: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const parseReplyMode = (value: string): BotGroupReplyMode => {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      if (record.kind === "all") return { kind: "all" };
      if (record.kind === "mentions") return { kind: "mentions" };
      if (record.kind === "bot" && typeof record.botId === "string") {
        return { kind: "bot", botId: record.botId };
      }
    }
  } catch {
    // Unreadable reply modes fall back to mentions-only.
  }
  return { kind: "mentions" };
};

const parseTurns = (value: string): ReadonlyArray<BotGroupTurnRecord> => {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    const turns: BotGroupTurnRecord[] = [];
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (
        typeof record.turnId !== "string" ||
        typeof record.botId !== "string" ||
        typeof record.machineId !== "string" ||
        typeof record.memberKey !== "string" ||
        typeof record.handle !== "string" ||
        typeof record.generation !== "number" ||
        typeof record.hopDepth !== "number" ||
        !TURN_STATUSES.has(String(record.status)) ||
        typeof record.startedAt !== "string"
      ) {
        continue;
      }
      turns.push({
        turnId: record.turnId,
        botId: record.botId,
        machineId: record.machineId,
        memberKey: record.memberKey,
        handle: record.handle,
        generation: record.generation,
        hopDepth: record.hopDepth,
        status: record.status as BotGroupTurnStatus,
        startedAt: record.startedAt,
        finishedAt: typeof record.finishedAt === "string" ? record.finishedAt : null,
        ...(typeof record.triggerMessageId === "string" && record.triggerMessageId.length > 0
          ? { triggerMessageId: record.triggerMessageId }
          : {}),
        ...(typeof record.triggerSequence === "number" && Number.isFinite(record.triggerSequence)
          ? { triggerSequence: record.triggerSequence }
          : {}),
        ...(typeof record.triggerSenderMachineId === "string" &&
        record.triggerSenderMachineId.length > 0
          ? { triggerSenderMachineId: record.triggerSenderMachineId }
          : {}),
        ...(typeof record.triggerSenderHandle === "string" && record.triggerSenderHandle.length > 0
          ? { triggerSenderHandle: record.triggerSenderHandle }
          : {}),
        ...(typeof record.dispatchedAt === "string" && record.dispatchedAt.length > 0
          ? { dispatchedAt: record.dispatchedAt }
          : {}),
        ...(typeof record.checkAttempt === "number" && Number.isFinite(record.checkAttempt)
          ? { checkAttempt: Math.max(0, Math.trunc(record.checkAttempt)) }
          : {}),
        ...(typeof record.lastCheckedAt === "string"
          ? { lastCheckedAt: record.lastCheckedAt }
          : {}),
        ...(typeof record.dispatchedThreadId === "string"
          ? { dispatchedThreadId: record.dispatchedThreadId }
          : {}),
        ...(typeof record.dispatchedRunId === "string"
          ? { dispatchedRunId: record.dispatchedRunId }
          : {}),
        ...(typeof record.dispatchedEnvironmentId === "string"
          ? { dispatchedEnvironmentId: record.dispatchedEnvironmentId }
          : {}),
      });
    }
    return turns;
  } catch {
    return [];
  }
};

const rowToGroup = (row: GroupRow): BotGroupRecord => ({
  id: row.group_id,
  name: row.name,
  replyMode: parseReplyMode(row.reply_mode_json),
  scope: BOT_GROUP_MESSAGE_SCOPE,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const rowToMember = (row: MemberRow): BotGroupMemberRecord => ({
  groupId: row.group_id,
  botId: row.bot_id,
  machineId: row.machine_id,
  handle: row.handle,
  sessionId: row.session_id,
  mentionKey: memberMentionKey({ machineId: row.machine_id, botId: row.bot_id }),
  active: Number(row.active) === 1,
  joinedAt: row.joined_at,
  leftAt: row.left_at,
});

const rowToThread = (row: ThreadRow): BotGroupThreadRecord => ({
  groupId: row.group_id,
  id: row.thread_id,
  title: row.title,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const loadBotLabelMap = (
  sql: SqlClient.SqlClient,
): Effect.Effect<ReadonlyMap<string, string>, SqlError.SqlError> =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bots' LIMIT 1
  `.pipe(
    Effect.flatMap((exists) => {
      if (exists.length === 0) return Effect.succeed(new Map<string, string>());
      return sql<{ readonly bot_id: string; readonly name: string }>`
        SELECT bot_id, name FROM bots
      `.pipe(
        Effect.map((rows) => {
          const names = new Map<string, string>();
          for (const row of rows) {
            const botId = row.bot_id.trim();
            const name = row.name.trim();
            if (botId.length > 0 && name.length > 0) names.set(botId, name);
          }
          return names;
        }),
      );
    }),
  );

const decorateMemberRows = <TMember extends BotGroupMemberRecord>(
  members: ReadonlyArray<TMember>,
  botNames: ReadonlyMap<string, string>,
): ReadonlyArray<TMember> => {
  if (members.length === 0) return members;
  const labels = resolveBotGroupMemberLabels({
    members: members.map((member) => ({
      ...member,
      // Policy input is the stored handle, never a previously resolved label.
      handle: member.handle,
    })),
    bots: [...botNames].map(([botId, name]) => ({ botId, name })),
  });
  const byIdentity = new Map(labels.map((label) => [label.identity, label] as const));
  return members.map((member) => {
    const label = byIdentity.get(botGroupMemberIdentity(member));
    if (label === undefined) return member;
    return {
      ...member,
      handle: label.canonicalHandle,
      aliases: label.aliases,
      botName: label.botName,
    };
  });
};

const loadDecoratedMemberRows = Effect.fn("BotGroupService.loadDecoratedMemberRows")(function* (
  sql: SqlClient.SqlClient,
  groupId: string,
  activeOnly: boolean,
) {
  const members = yield* loadMemberRows(sql, groupId, activeOnly);
  const botNames = yield* loadBotLabelMap(sql);
  return decorateMemberRows(members, botNames);
});

const enrichMessagesWithTurnSenders = (
  messages: ReadonlyArray<BotGroupMessageRecord>,
  turns: ReadonlyArray<BotGroupTurnRecord>,
): ReadonlyArray<BotGroupMessageRecord> =>
  messages.map((message) => {
    if (message.senderKind !== "bot" || message.senderBotId === null) return message;
    const senderBotId = message.senderBotId.trim();
    const machines = new Set(
      turns
        .filter(
          (turn) =>
            turn.botId === senderBotId &&
            turn.finishedAt !== null &&
            turn.finishedAt === message.createdAt,
        )
        .map((turn) => turn.machineId),
    );
    if (machines.size !== 1) return message;
    return { ...message, senderMachineId: [...machines][0] ?? null };
  });

const enrichMessageSendersWithSql = (
  sql: SqlClient.SqlClient,
  groupId: string,
  threadKey: string,
  messages: ReadonlyArray<BotGroupMessageRecord>,
): Effect.Effect<ReadonlyArray<BotGroupMessageRecord>, SqlError.SqlError> =>
  messages.some((message) => message.senderKind === "bot" && message.senderBotId !== null)
    ? readTurnState(sql, groupId, threadKey).pipe(
        Effect.map((state) => enrichMessagesWithTurnSenders(messages, state.turns)),
      )
    : Effect.succeed(messages);

const rowToMessage = (row: MessageRow): BotGroupMessageRecord => ({
  id: row.message_id,
  groupId: row.group_id,
  threadId: row.thread_id === "" ? null : row.thread_id,
  sequence: Number(row.sequence),
  senderKind: row.sender_kind === "bot" ? "bot" : "user",
  senderBotId: row.sender_bot_id,
  text: row.text,
  scope: BOT_GROUP_MESSAGE_SCOPE,
  mentions: parseStringArray(row.mentions_json),
  mentionedAll: Number(row.mentioned_all) === 1,
  targets: parseStringArray(row.targets_json),
  loopStopped: Number(row.loop_stopped) === 1,
  hopDepth: Number(row.hop_depth),
  nextHopDepth: Number(row.next_hop_depth),
  turnGeneration: Number(row.turn_generation),
  clientRequestId: row.client_request_id,
  createdAt: row.created_at,
});

const normalizeThreadKey = (threadId: string | null | undefined): string => threadId ?? "";

const normalizeDepth = (value: number | undefined): number =>
  value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.floor(value));

const currentIso = Effect.map(DateTime.now, (now) => DateTime.formatIso(now));

const requireGroup = (
  sql: SqlClient.SqlClient,
  groupId: string,
): Effect.Effect<BotGroupRecord, BotGroupNotFoundError | SqlError.SqlError> =>
  sql<GroupRow>`
    SELECT * FROM bot_groups WHERE group_id = ${groupId} LIMIT 1
  `.pipe(
    Effect.map((rows) => rows[0]),
    Effect.filterOrFail(
      (row): row is GroupRow => row !== undefined,
      () => new BotGroupNotFoundError({ groupId }),
    ),
    Effect.map(rowToGroup),
  );

const findThread = (
  sql: SqlClient.SqlClient,
  groupId: string,
  threadId: string,
): Effect.Effect<BotGroupThreadRecord | undefined, SqlError.SqlError> =>
  sql<ThreadRow>`
    SELECT * FROM bot_group_threads
    WHERE group_id = ${groupId} AND thread_id = ${threadId}
    LIMIT 1
  `.pipe(Effect.map((rows) => (rows[0] === undefined ? undefined : rowToThread(rows[0]))));

const findThreadByTitle = (
  sql: SqlClient.SqlClient,
  groupId: string,
  title: string,
): Effect.Effect<BotGroupThreadRecord | undefined, SqlError.SqlError> =>
  sql<ThreadRow>`
    SELECT * FROM bot_group_threads
    WHERE group_id = ${groupId} AND title = ${title}
    ORDER BY created_at ASC, thread_id ASC
    LIMIT 1
  `.pipe(Effect.map((rows) => (rows[0] === undefined ? undefined : rowToThread(rows[0]))));

const requireThread = (
  sql: SqlClient.SqlClient,
  groupId: string,
  threadId: string,
): Effect.Effect<BotGroupThreadRecord, BotGroupThreadNotFoundError | SqlError.SqlError> =>
  findThread(sql, groupId, threadId).pipe(
    Effect.filterOrFail(
      (thread): thread is BotGroupThreadRecord => thread !== undefined,
      () => new BotGroupThreadNotFoundError({ groupId, threadId }),
    ),
  );

const loadMemberRows = (
  sql: SqlClient.SqlClient,
  groupId: string,
  activeOnly: boolean,
): Effect.Effect<ReadonlyArray<BotGroupMemberRecord>, SqlError.SqlError> =>
  activeOnly
    ? sql<MemberRow>`
        SELECT * FROM bot_group_members
        WHERE group_id = ${groupId} AND active = 1
        ORDER BY joined_at ASC, machine_id ASC, bot_id ASC
      `.pipe(Effect.map((rows) => rows.map(rowToMember)))
    : sql<MemberRow>`
        SELECT * FROM bot_group_members
        WHERE group_id = ${groupId}
        ORDER BY joined_at ASC, machine_id ASC, bot_id ASC
      `.pipe(Effect.map((rows) => rows.map(rowToMember)));

const findMessageByClientRequest = (
  sql: SqlClient.SqlClient,
  groupId: string,
  clientRequestId: string,
): Effect.Effect<MessageRow | undefined, SqlError.SqlError> =>
  sql<MessageRow>`
    SELECT * FROM bot_group_messages
    WHERE group_id = ${groupId} AND client_request_id = ${clientRequestId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

const findMessageById = (
  sql: SqlClient.SqlClient,
  groupId: string,
  threadKey: string,
  messageId: string,
): Effect.Effect<MessageRow | undefined, SqlError.SqlError> =>
  sql<MessageRow>`
    SELECT * FROM bot_group_messages
    WHERE group_id = ${groupId} AND thread_id = ${threadKey} AND message_id = ${messageId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

/**
 * The member rows a reply may belong to. Scoped by machine id when one is given, so a bot id
 * shared by two machines never resolves to the other machine's member.
 */
const loadReplyMemberRows = (
  sql: SqlClient.SqlClient,
  groupId: string,
  botId: string,
  machineId: string | undefined,
): Effect.Effect<ReadonlyArray<MemberRow>, SqlError.SqlError> =>
  machineId === undefined
    ? sql<MemberRow>`
        SELECT * FROM bot_group_members
        WHERE group_id = ${groupId} AND bot_id = ${botId}
        ORDER BY machine_id ASC
      `
    : sql<MemberRow>`
        SELECT * FROM bot_group_members
        WHERE group_id = ${groupId} AND machine_id = ${machineId} AND bot_id = ${botId}
        ORDER BY machine_id ASC
      `;

/**
 * Resolve the exact active member row for an authenticated bot+machine binding. A real machine
 * match wins; otherwise the room host's legacy `local` sentinel (or its real environment id) is
 * the same bot's seat on the machine that hosts the room. A member row on any other machine is
 * never borrowed.
 */
const pickActiveMemberRow = (
  rows: ReadonlyArray<BotGroupMemberRecord>,
  input: BotGroupMemberMatchInput,
): BotGroupMemberRecord | undefined => {
  const active = rows.filter((row) => row.active && row.botId === input.botId);
  if (active.length === 0) return undefined;
  const exact = active.find((row) => row.machineId === input.environmentId);
  if (exact !== undefined) return exact;
  const local = active.find((row) => row.machineId === LOCAL_MACHINE_ID);
  if (local !== undefined) return local;
  if (input.hostMachineId.length > 0) {
    return active.find((row) => row.machineId === input.hostMachineId);
  }
  return undefined;
};

const memberIsAvailable = (
  member: Pick<BotGroupMemberRecord, "machineId">,
  input: BotGroupMemberMatchInput,
): boolean =>
  member.machineId === LOCAL_MACHINE_ID ||
  member.machineId === input.hostMachineId ||
  member.machineId === input.environmentId;

const toRoomMemberSummary = (
  member: BotGroupMemberRecord,
  input: BotGroupMemberMatchInput,
): BotRoomMemberSummary => ({
  groupId: member.groupId,
  botId: member.botId,
  machineId: member.machineId,
  handle: member.handle,
  mentionKey: member.mentionKey,
  available: memberIsAvailable(member, input),
});

/** The newest `limit` messages of a room thread, oldest first. */
const readRecentGroupMessages = (
  sql: SqlClient.SqlClient,
  groupId: string,
  threadKey: string,
  limit: number,
): Effect.Effect<ReadonlyArray<BotGroupMessageRecord>, SqlError.SqlError> =>
  sql<MessageRow>`
    SELECT * FROM bot_group_messages
    WHERE group_id = ${groupId} AND thread_id = ${threadKey}
    ORDER BY sequence DESC, message_id DESC
    LIMIT ${limit}
  `.pipe(Effect.map((rows) => rows.map(rowToMessage).reverse()));

const turnKeyOf = (groupId: string, threadKey: string, turnId: string): string =>
  `${groupId}\u0000${threadKey}\u0000${turnId}`;

const roomKeyOf = (groupId: string, threadKey: string): string => `${groupId}\u0000${threadKey}`;

/** A turn driver's failure has to become a stored reason, not an Effect cause. */
const causeMessage = (cause: Cause.Cause<unknown>): string => {
  const squashed = Cause.squash(cause);
  if (squashed instanceof Error) return squashed.message;
  if (typeof squashed === "string") return squashed;
  try {
    return JSON.stringify(squashed) ?? "bot group turn executor failed";
  } catch {
    return "bot group turn executor failed";
  }
};

const readTurnState = (
  sql: SqlClient.SqlClient,
  groupId: string,
  threadKey: string,
): Effect.Effect<ParsedTurnState, SqlError.SqlError> =>
  sql<TurnStateRow>`
    SELECT * FROM bot_group_turn_state
    WHERE group_id = ${groupId} AND thread_id = ${threadKey}
    LIMIT 1
  `.pipe(
    Effect.map((rows) => {
      const row = rows[0];
      if (row === undefined) {
        return { turnGeneration: 0, turns: [], updatedAt: null };
      }
      return {
        turnGeneration: Number(row.turn_generation),
        turns: parseTurns(row.active_turns_json),
        updatedAt: row.updated_at,
      };
    }),
  );

const writeTurnState = (
  sql: SqlClient.SqlClient,
  groupId: string,
  threadKey: string,
  turnGeneration: number,
  turns: ReadonlyArray<BotGroupTurnRecord>,
  nowIso: string,
): Effect.Effect<void, SqlError.SqlError> =>
  sql`
    INSERT INTO bot_group_turn_state (
      group_id, thread_id, turn_generation, active_turns_json, updated_at
    ) VALUES (
      ${groupId}, ${threadKey}, ${turnGeneration}, ${serializeJson(turns)}, ${nowIso}
    )
    ON CONFLICT(group_id, thread_id) DO UPDATE SET
      turn_generation = excluded.turn_generation,
      active_turns_json = excluded.active_turns_json,
      updated_at = excluded.updated_at
  `.pipe(Effect.asVoid);

const nextSequence = (
  sql: SqlClient.SqlClient,
  groupId: string,
): Effect.Effect<number, SqlError.SqlError> =>
  sql<{ readonly next_sequence: number }>`
    SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence
    FROM bot_group_messages WHERE group_id = ${groupId}
  `.pipe(Effect.map((rows) => Number(rows[0]?.next_sequence ?? 1)));

const upsertMemberRow = Effect.fn("BotGroupService.upsertMemberRow")(function* (
  sql: SqlClient.SqlClient,
  groupId: string,
  input: BotGroupMemberInput,
  nowIso: string,
) {
  const botId = input.botId.trim();
  if (botId.length === 0) {
    return yield* new BotGroupInvalidInputError({
      field: "botId",
      detail: "Member botId must not be empty.",
    });
  }
  const machineId = (input.machineId ?? LOCAL_MACHINE_ID).trim();
  if (machineId.length === 0) {
    return yield* new BotGroupInvalidInputError({
      field: "machineId",
      detail: "Member machineId must not be empty.",
    });
  }
  const handle = (input.handle ?? botId).trim();
  if (handle.length === 0) {
    return yield* new BotGroupInvalidInputError({
      field: "handle",
      detail: "Member handle must not be empty.",
    });
  }
  const rows = yield* sql<MemberRow>`
    INSERT INTO bot_group_members (
      group_id, machine_id, bot_id, handle, session_id, active, joined_at, left_at
    ) VALUES (
      ${groupId}, ${machineId}, ${botId}, ${handle}, ${input.sessionId ?? null}, 1, ${nowIso}, NULL
    )
    ON CONFLICT(group_id, machine_id, bot_id) DO UPDATE SET
      handle = excluded.handle,
      session_id = COALESCE(excluded.session_id, bot_group_members.session_id),
      active = 1,
      left_at = NULL
    RETURNING *
  `;
  const row = rows[0];
  if (row === undefined) {
    return yield* Effect.die(new Error("Bot group member upsert returned no row."));
  }
  return rowToMember(row);
});

interface InsertMessageInput {
  readonly groupId: string;
  readonly threadKey: string;
  readonly sequence: number;
  readonly senderKind: "user" | "bot";
  readonly senderBotId: string | null;
  readonly text: string;
  readonly mentions: ReadonlyArray<string>;
  readonly mentionedAll: boolean;
  readonly targets: ReadonlyArray<string>;
  readonly loopStopped: boolean;
  readonly hopDepth: number;
  readonly nextHopDepth: number;
  readonly turnGeneration: number;
  readonly clientRequestId: string;
  readonly createdAt: string;
}

const insertMessage = (
  sql: SqlClient.SqlClient,
  input: InsertMessageInput,
): Effect.Effect<BotGroupMessageRecord, SqlError.SqlError> =>
  sql<MessageRow>`
    INSERT INTO bot_group_messages (
      message_id, group_id, thread_id, sequence, sender_kind, sender_bot_id, text, scope,
      mentions_json, mentioned_all, targets_json, loop_stopped, hop_depth, next_hop_depth,
      turn_generation, client_request_id, created_at
    ) VALUES (
      ${NodeCrypto.randomUUID()}, ${input.groupId}, ${input.threadKey}, ${input.sequence},
      ${input.senderKind}, ${input.senderBotId}, ${input.text}, ${BOT_GROUP_MESSAGE_SCOPE},
      ${serializeJson(input.mentions)}, ${input.mentionedAll ? 1 : 0},
      ${serializeJson(input.targets)}, ${input.loopStopped ? 1 : 0},
      ${input.hopDepth}, ${input.nextHopDepth}, ${input.turnGeneration},
      ${input.clientRequestId}, ${input.createdAt}
    )
    RETURNING *
  `.pipe(
    Effect.flatMap((rows) => {
      const row = rows[0];
      return row === undefined
        ? Effect.die(new Error("Bot group message insert returned no row."))
        : Effect.succeed(rowToMessage(row));
    }),
  );

const routeResultFromMessage = (
  message: BotGroupMessageRecord,
  replayed: boolean,
): BotGroupRouteResult => ({
  message,
  replayed,
  targets: message.targets,
  hopDepth: message.hopDepth,
  nextHopDepth: message.nextHopDepth,
  loopStopped: message.loopStopped,
  turnGeneration: message.turnGeneration,
});

/**
 * Whether the stored message a `clientRequestId` already names is the same request. A retry
 * repeats whose thread, text and author; anything else is a different request wearing that key.
 */
const messageMatchesRequest = (
  message: BotGroupMessageRecord,
  expected: {
    readonly threadId: string | null;
    readonly text: string;
    readonly senderKind: "user" | "bot";
    readonly senderBotId: string | null;
  },
): boolean =>
  message.threadId === expected.threadId &&
  message.text === expected.text &&
  message.senderKind === expected.senderKind &&
  message.senderBotId === expected.senderBotId;

const conflictDetail = (message: BotGroupMessageRecord): string =>
  [
    `stored thread ${message.threadId ?? "<none>"}`,
    `stored sender ${message.senderBotId ?? "owner"}`,
    `stored text ${JSON.stringify(message.text.slice(0, 80))}`,
  ].join(", ");

const botGroupNamedMembers = (
  members: ReadonlyArray<BotGroupMemberRecord>,
): ReadonlyArray<BotGroupNamedMember> => {
  const named: BotGroupNamedMember[] = [];
  for (const member of members) {
    const names = member.aliases?.length
      ? member.aliases
      : [member.handle, member.botId, member.mentionKey];
    const seen = new Set<string>();
    for (const raw of names) {
      const name = raw.trim();
      if (name.length === 0) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      named.push({ id: member.mentionKey, name });
    }
  }
  return named;
};

const resolveUserMentions = (
  text: string,
  members: ReadonlyArray<BotGroupMemberRecord>,
  replyMode: BotGroupReplyMode,
): { readonly mentions: ReadonlyArray<string>; readonly mentionedAll: boolean } => {
  const named = botGroupNamedMembers(members);
  const everyone = members.map((member) => member.mentionKey);
  const masked = text.replace(QUOTED_FILE_REFERENCES, blank).replace(UNADDRESSED_TEXT, blank);
  const mentions = botGroupMentions(masked, named, everyone);
  const keys: string[] = [];
  let mentionedAll = false;
  for (const mention of mentions) {
    if (mention.match === "everyone") {
      mentionedAll = true;
    } else if (mention.match === "member") {
      for (const id of mention.ids) {
        if (!keys.includes(id)) keys.push(id);
      }
    }
  }
  if (mentionedAll) {
    for (const id of everyone) {
      if (!keys.includes(id)) keys.push(id);
    }
  }
  if (keys.length === 0 && !mentionedAll) {
    if (replyMode.kind === "all") {
      for (const id of everyone) keys.push(id);
    } else if (replyMode.kind === "bot") {
      const target = members.find(
        (member) => member.botId === replyMode.botId || member.mentionKey === replyMode.botId,
      );
      if (target !== undefined) keys.push(target.mentionKey);
    }
  }
  return { mentions: keys, mentionedAll };
};

const resolveBotMentions = (
  text: string,
  members: ReadonlyArray<BotGroupMemberRecord>,
  sender: BotGroupMemberRecord,
): ReadonlyArray<string> => {
  const named = botGroupNamedMembers(members);
  const keys: string[] = [];
  for (const mention of botGroupReplyMentions(text, named, sender.mentionKey)) {
    const target = members.find((member) => member.mentionKey === mention.id);
    if (
      target !== undefined &&
      target.mentionKey !== sender.mentionKey &&
      !keys.includes(mention.id)
    ) {
      keys.push(mention.id);
    }
  }
  return keys;
};

export interface BotGroupMemberMatchInput {
  readonly botId: string;
  /** The authenticated session's machine/environment id. */
  readonly environmentId: string;
  /** The machine hosting this room store, so the legacy `local` sentinel resolves to it. */
  readonly hostMachineId: string;
}

export interface BotRoomMemberSummary {
  readonly groupId: string;
  readonly botId: string;
  readonly machineId: string;
  readonly handle: string;
  readonly mentionKey: string;
  readonly available: boolean;
}

export interface BotRoomSummaryRecord {
  readonly group: BotGroupRecord;
  readonly hostMachineId: string;
  readonly self: BotRoomMemberSummary;
  readonly members: ReadonlyArray<BotRoomMemberSummary>;
  readonly membersTruncated: boolean;
  readonly topics: ReadonlyArray<BotGroupThreadRecord>;
  readonly topicsTruncated: boolean;
}

export interface ListMemberRoomsInput extends BotGroupMemberMatchInput {
  readonly maxRooms?: number | undefined;
  readonly maxTopics?: number | undefined;
  readonly maxMembers?: number | undefined;
}

export interface ListMemberRoomsResult {
  readonly hostMachineId: string;
  readonly rooms: ReadonlyArray<BotRoomSummaryRecord>;
  readonly roomsTruncated: boolean;
}

export interface ReadMemberRoomInput extends BotGroupMemberMatchInput {
  readonly groupId: string;
  readonly threadId: string;
  readonly limit?: number | undefined;
  readonly beforeSequence?: number | undefined;
  readonly maxMembers?: number | undefined;
  readonly maxTopics?: number | undefined;
}

export interface ReadMemberRoomResult {
  readonly room: BotRoomSummaryRecord;
  readonly topic: BotGroupThreadRecord;
  readonly messages: ReadonlyArray<BotGroupMessageRecord>;
  readonly hasMore: boolean;
  readonly hasMoreOlder: boolean;
  readonly hasMoreNewer: boolean;
  readonly nextAfterSequence: number;
  readonly latestSequence: number;
}

export interface PostMemberRoomInput extends BotGroupMemberMatchInput {
  readonly groupId: string;
  readonly threadId: string;
  readonly clientRequestId: string;
  readonly text: string;
  readonly hopDepth?: number | undefined;
}

export interface PostMemberRoomResult {
  readonly route: BotGroupRouteResult;
  readonly sender: BotGroupMemberRecord;
}

export interface BotGroupServiceShape {
  readonly createGroup: (
    input: CreateBotGroupInput,
  ) => Effect.Effect<CreateBotGroupResult, BotGroupServiceError>;
  readonly updateGroup: (
    groupId: string,
    patch: UpdateBotGroupPatch,
  ) => Effect.Effect<BotGroupRecord | null, BotGroupServiceError>;
  readonly deleteGroup: (groupId: string) => Effect.Effect<boolean, BotGroupServiceError>;
  readonly listGroups: () => Effect.Effect<ReadonlyArray<BotGroupRecord>, BotGroupServiceError>;
  readonly getGroup: (
    groupId: string,
  ) => Effect.Effect<BotGroupRecord | null, BotGroupServiceError>;
  readonly addMember: (
    input: AddBotGroupMemberInput,
  ) => Effect.Effect<BotGroupMemberRecord, BotGroupServiceError>;
  readonly removeMember: (
    input: RemoveBotGroupMemberInput,
  ) => Effect.Effect<BotGroupMemberRecord | null, BotGroupServiceError>;
  /** Atomically deactivates an active member and reports whether this call was the one that did. */
  readonly removeMemberWithStatus: (
    input: RemoveBotGroupMemberInput,
  ) => Effect.Effect<
    { readonly member: BotGroupMemberRecord | null; readonly wasActive: boolean },
    BotGroupServiceError
  >;
  readonly listMembers: (
    groupId: string,
  ) => Effect.Effect<ReadonlyArray<BotGroupMemberRecord>, BotGroupServiceError>;
  readonly newThread: (
    input: NewBotGroupThreadInput,
  ) => Effect.Effect<BotGroupThreadRecord, BotGroupServiceError>;
  readonly renameThread: (
    input: RenameBotGroupThreadInput,
  ) => Effect.Effect<BotGroupThreadRecord | null, BotGroupServiceError>;
  readonly deleteThread: (input: {
    readonly groupId: string;
    readonly threadId: string;
  }) => Effect.Effect<boolean, BotGroupServiceError>;
  readonly listThreads: (
    groupId: string,
  ) => Effect.Effect<ReadonlyArray<BotGroupThreadRecord>, BotGroupServiceError>;
  readonly listThreadsPage: (
    input: BotGroupThreadsPageInput,
  ) => Effect.Effect<BotGroupThreadsPage, BotGroupServiceError>;
  readonly listMessages: (
    groupId: string,
    threadId?: string | null,
  ) => Effect.Effect<ReadonlyArray<BotGroupMessageRecord>, BotGroupServiceError>;
  readonly listMessagesPage: (
    input: BotGroupMessagesPageInput,
  ) => Effect.Effect<BotGroupMessagesPage, BotGroupServiceError>;
  readonly getTurnState: (
    groupId: string,
    threadId?: string | null,
  ) => Effect.Effect<BotGroupTurnStateRecord, BotGroupServiceError>;
  readonly sendMessage: (
    input: SendBotGroupMessageInput,
  ) => Effect.Effect<BotGroupRouteResult, BotGroupServiceError>;
  readonly stopGroupRun: (
    groupId: string,
    threadId?: string | null,
  ) => Effect.Effect<StopBotGroupRunResult, BotGroupServiceError>;
  readonly recordBotReply: (
    input: RecordBotReplyInput,
  ) => Effect.Effect<RecordBotReplyResult, BotGroupServiceError>;
  /** Completes an in-flight turn for a quiet (NO_REPLY) answer without posting a message. */
  readonly settleQuietBotTurn: (
    input: SettleQuietBotTurnInput,
  ) => Effect.Effect<boolean, BotGroupServiceError>;
  readonly drivePendingGroupTurns: (
    options?: DriveGroupTurnsOptions,
  ) => Effect.Effect<DriveGroupTurnsResult, BotGroupServiceError>;
  readonly checkGroupAutomationAllowed: (
    input: CheckGroupAutomationInput,
  ) => Effect.Effect<BotGroupAutomationCheckResult, BotGroupServiceError>;
  /** Rooms where the exact bound bot and machine have an active membership, including empty rooms. */
  readonly listMemberRooms: (
    input: ListMemberRoomsInput,
  ) => Effect.Effect<ListMemberRoomsResult, BotGroupServiceError>;
  /** Recent history of one explicit existing topic, only for an active member of that room. */
  readonly readMemberRoom: (
    input: ReadMemberRoomInput,
  ) => Effect.Effect<ReadMemberRoomResult, BotGroupServiceError>;
  /** Genuine bot-authored message through the existing bot sender, hop and target semantics. */
  readonly postMemberRoom: (
    input: PostMemberRoomInput,
  ) => Effect.Effect<PostMemberRoomResult, BotGroupServiceError>;
}

export class BotGroupService extends Context.Service<BotGroupService, BotGroupServiceShape>()(
  "t3/bots/groups/BotGroupService",
) {}

export interface BotGroupServiceOptions {
  readonly maxBotHopDepth?: number | undefined;
  /** The machine this process answers group turns for; `local` means "this process". */
  readonly localMachineId?: string | undefined;
  /** Every machine id this process answers for; added to `localMachineId` when both are set. */
  readonly localMachineIds?: ReadonlyArray<string> | undefined;
  /** The production turn driver. Without one, `drivePendingGroupTurns` does no work. */
  readonly executor?: BotGroupTurnExecutor | undefined;
  /** Reconciles these machines' `dispatched` turns into their real replies. */
  readonly checkDispatchedTurn?: BotGroupDispatchedTurnChecker | undefined;
}

const normalizeMachineIds = (
  ids: ReadonlyArray<string> | undefined,
  single: string | undefined,
): ReadonlyArray<string> => {
  const cleaned = [...(ids ?? []), ...(single === undefined ? [] : [single])]
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return [...new Set(cleaned)];
};

export const layerWithOptions = (
  options: BotGroupServiceOptions = {},
): Layer.Layer<BotGroupService, never, BotPersistence.BotDatabase> => {
  const maxBotHopDepth =
    options.maxBotHopDepth === undefined || !Number.isFinite(options.maxBotHopDepth)
      ? DEFAULT_MAX_BOT_HOP_DEPTH
      : Math.max(0, Math.floor(options.maxBotHopDepth));
  const configuredLocalMachineIds = (() => {
    const ids = normalizeMachineIds(options.localMachineIds, options.localMachineId);
    return ids.length === 0 ? [LOCAL_MACHINE_ID] : ids;
  })();
  const configuredExecutor = options.executor;
  const configuredChecker = options.checkDispatchedTurn;

  return Layer.effect(
    BotGroupService,
    Effect.gen(function* () {
      const database = yield* BotPersistence.BotDatabase;
      yield* database
        .transaction(Effect.flatMap(SqlClient.SqlClient, (sql) => initBotGroupSchema(sql)))
        .pipe(Effect.orDie);

      const tx = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
        database.transaction(effect);

      // One group-turn driver at a time inside this process.
      const driveLock = yield* Semaphore.make(1);
      let activeRoomCursor: string | null = null;

      const resolveBotGroupThreadTitle = (
        rawTitle: string,
      ): Effect.Effect<string, BotGroupInvalidInputError> => {
        const title = cutBotGroupThreadTitle(rawTitle);
        return title.length === 0
          ? Effect.fail(
              new BotGroupInvalidInputError({
                field: "title",
                detail: "Thread title must not be empty.",
              }),
            )
          : Effect.succeed(title);
      };

      const resolveBotGroupThreadId = (
        rawId: string | undefined,
      ): Effect.Effect<string, BotGroupInvalidInputError> => {
        const threadId = (rawId ?? NodeCrypto.randomUUID()).trim();
        return threadId.length === 0
          ? Effect.fail(
              new BotGroupInvalidInputError({
                field: "threadId",
                detail: "Thread id must not be empty.",
              }),
            )
          : Effect.succeed(threadId);
      };

      const insertThreadWithSql = Effect.fn("BotGroupService.insertThreadWithSql")(function* (
        sql: SqlClient.SqlClient,
        input: NewBotGroupThreadInput,
      ) {
        const title = yield* resolveBotGroupThreadTitle(input.title);
        const threadId = yield* resolveBotGroupThreadId(input.id);
        yield* requireGroup(sql, input.groupId);
        const existing = yield* findThread(sql, input.groupId, threadId);
        if (existing !== undefined) return existing;
        const nowIso = yield* currentIso;
        const rows = yield* sql<ThreadRow>`
          INSERT INTO bot_group_threads (
            group_id, thread_id, title, created_at, updated_at
          ) VALUES (
            ${input.groupId}, ${threadId}, ${title}, ${nowIso}, ${nowIso}
          )
          RETURNING *
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* Effect.die(new Error("Bot group thread insert returned no row."));
        }
        return rowToThread(row);
      });

      const createGroup = Effect.fn("BotGroupService.createGroup")(function* (
        input: CreateBotGroupInput,
      ) {
        const groupId = (input.id ?? NodeCrypto.randomUUID()).trim();
        if (groupId.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "id",
            detail: "Group id must not be empty.",
          });
        }
        const name = input.name.trim();
        if (name.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "name",
            detail: "Group name must not be empty.",
          });
        }
        const replyMode = input.replyMode ?? { kind: "mentions" };
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const nowIso = yield* currentIso;
            const existingRows = yield* sql<GroupRow>`
              SELECT * FROM bot_groups WHERE group_id = ${groupId} LIMIT 1
            `;
            const existing = existingRows[0];
            if (existing !== undefined) {
              if (input.initialTopicTitle === undefined) {
                for (const member of input.members ?? []) {
                  const upserted = yield* upsertMemberRow(sql, groupId, member, nowIso);
                  yield* setGroupMemberChatsActiveWithSql(sql, {
                    groupId,
                    machineId: upserted.machineId,
                    botId: upserted.botId,
                    active: true,
                  });
                }
                return rowToGroup(existing);
              }
              // A retry replays the initial topic it already created; never backfill or mutate
              // an existing legacy or empty room that has no matching topic.
              const title = yield* resolveBotGroupThreadTitle(input.initialTopicTitle);
              const existingThread = yield* findThreadByTitle(sql, groupId, title);
              return {
                ...rowToGroup(existing),
                ...(existingThread === undefined ? {} : { initialThread: existingThread }),
              };
            }
            const inserted = yield* sql<GroupRow>`
              INSERT INTO bot_groups (
                group_id, name, reply_mode_json, scope, created_at, updated_at
              ) VALUES (
                ${groupId}, ${name}, ${serializeJson(replyMode)},
                ${BOT_GROUP_MESSAGE_SCOPE}, ${nowIso}, ${nowIso}
              )
              RETURNING *
            `;
            const row = inserted[0];
            if (row === undefined) {
              return yield* Effect.die(new Error("Bot group insert returned no row."));
            }
            for (const member of input.members ?? []) {
              const upserted = yield* upsertMemberRow(sql, groupId, member, nowIso);
              yield* setGroupMemberChatsActiveWithSql(sql, {
                groupId,
                machineId: upserted.machineId,
                botId: upserted.botId,
                active: true,
              });
            }
            if (input.initialTopicTitle !== undefined) {
              const initialThread = yield* insertThreadWithSql(sql, {
                groupId,
                title: input.initialTopicTitle,
              });
              return { ...rowToGroup(row), initialThread };
            }
            return rowToGroup(row);
          }),
        );
      });

      const updateGroup = Effect.fn("BotGroupService.updateGroup")(function* (
        groupId: string,
        patch: UpdateBotGroupPatch,
      ) {
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<GroupRow>`
              SELECT * FROM bot_groups WHERE group_id = ${groupId} LIMIT 1
            `;
            const existing = rows[0];
            if (existing === undefined) return null;
            let name = existing.name;
            if (patch.name !== undefined) {
              const trimmed = patch.name.trim();
              if (trimmed.length === 0) {
                return yield* new BotGroupInvalidInputError({
                  field: "name",
                  detail: "Group name must not be empty.",
                });
              }
              name = trimmed;
            }
            const replyMode = patch.replyMode ?? parseReplyMode(existing.reply_mode_json);
            const nowIso = yield* currentIso;
            const updated = yield* sql<GroupRow>`
              UPDATE bot_groups
              SET name = ${name},
                  reply_mode_json = ${serializeJson(replyMode)},
                  updated_at = ${nowIso}
              WHERE group_id = ${groupId}
              RETURNING *
            `;
            const row = updated[0];
            return row === undefined ? null : rowToGroup(row);
          }),
        );
      });

      const tableExistsOnSql = (sql: SqlClient.SqlClient, table: string) =>
        sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table} LIMIT 1
        `.pipe(Effect.map((rows) => rows.length > 0));

      /**
       * Keep a member's lazily created group chat metadata in step with membership. Removal marks
       * `memberActive: false` inside the same transaction that deactivates the member row; re-adding
       * the seat marks it active again. No native thread is created or reopened here.
       */
      const setGroupMemberChatsActiveWithSql = Effect.fnUntraced(function* (
        sql: SqlClient.SqlClient,
        input: {
          readonly groupId: string;
          readonly machineId: string;
          readonly botId: string;
          readonly active: boolean;
        },
      ) {
        if (
          !(yield* tableExistsOnSql(sql, "bot_group_member_chats")) ||
          !(yield* tableExistsOnSql(sql, "chats"))
        ) {
          return;
        }
        const rows = yield* sql<{ readonly chat_id: string; readonly metadata_json: string }>`
          SELECT c.chat_id, c.metadata_json
          FROM bot_group_member_chats m
          JOIN chats c ON c.chat_id = m.chat_id
          WHERE m.group_id = ${input.groupId}
            AND m.machine_id = ${input.machineId}
            AND m.bot_id = ${input.botId}
        `;
        if (rows.length === 0) return;
        const nowIso = yield* currentIso;
        for (const row of rows) {
          const metadata = parseJsonObjectRecord(row.metadata_json);
          if (metadata["memberActive"] === input.active) continue;
          yield* sql`
            UPDATE chats
            SET metadata_json = ${serializeJson({ ...metadata, memberActive: input.active })},
                updated_at = ${nowIso}
            WHERE chat_id = ${row.chat_id}
          `;
        }
      });

      const deleteGroup = Effect.fn("BotGroupService.deleteGroup")(function* (groupId: string) {
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const nowIso = yield* currentIso;
            if (yield* tableExistsOnSql(sql, "bot_group_member_chats")) {
              const chats = yield* sql<{ readonly chat_id: string }>`
                SELECT DISTINCT chat_id FROM bot_group_member_chats WHERE group_id = ${groupId}
              `;
              const hasChats = yield* tableExistsOnSql(sql, "chats");
              const hasBindings = yield* tableExistsOnSql(sql, "chat_bindings");
              for (const memberChat of chats) {
                if (hasChats) {
                  yield* sql`
                    UPDATE chats
                    SET
                      status = 'closed',
                      closed_at = COALESCE(closed_at, ${nowIso}),
                      updated_at = ${nowIso}
                    WHERE chat_id = ${memberChat.chat_id}
                  `;
                }
                if (hasBindings) {
                  yield* sql`
                    UPDATE chat_bindings
                    SET status = 'closed', is_current = 0, updated_at = ${nowIso}
                    WHERE chat_id = ${memberChat.chat_id}
                  `;
                }
              }
            }
            if (yield* tableExistsOnSql(sql, "bot_run_outcomes")) {
              // Deleting the room retires only results that could still change; a finished reply
              // keeps its verdict and its delivery evidence (spec M2 / §19.2).
              yield* sql`
                UPDATE bot_run_outcomes
                SET
                  result_state = 'interrupted',
                  result_revision = result_revision + 1,
                  error_code = 'group_deleted',
                  error_message = 'The group was deleted',
                  settled_at = COALESCE(settled_at, ${nowIso}),
                  next_check_at = NULL,
                  updated_at = ${nowIso}
                WHERE consumer_kind = 'group'
                  AND result_state IN ('pending', 'unknown')
                  AND json_extract(consumer_ref_json, '$.groupId') = ${groupId}
              `;
            }
            const rows = yield* sql<{ readonly group_id: string }>`
              DELETE FROM bot_groups WHERE group_id = ${groupId} RETURNING group_id
            `;
            return rows.length > 0;
          }),
        );
      });

      const listGroups = Effect.fn("BotGroupService.listGroups")(function* () {
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<GroupRow>`
              SELECT * FROM bot_groups ORDER BY created_at ASC, group_id ASC
            `;
            return rows.map(rowToGroup);
          }),
        );
      });

      const getGroup = Effect.fn("BotGroupService.getGroup")(function* (groupId: string) {
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<GroupRow>`
              SELECT * FROM bot_groups WHERE group_id = ${groupId} LIMIT 1
            `;
            const row = rows[0];
            return row === undefined ? null : rowToGroup(row);
          }),
        );
      });

      const addMember = Effect.fn("BotGroupService.addMember")(function* (
        input: AddBotGroupMemberInput,
      ) {
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, input.groupId);
            const nowIso = yield* currentIso;
            const member = yield* upsertMemberRow(sql, input.groupId, input, nowIso);
            yield* setGroupMemberChatsActiveWithSql(sql, {
              groupId: input.groupId,
              machineId: member.machineId,
              botId: member.botId,
              active: true,
            });
            const decorated = yield* loadDecoratedMemberRows(sql, input.groupId, false);
            return (
              decorated.find(
                (candidate) => botGroupMemberIdentity(candidate) === botGroupMemberIdentity(member),
              ) ?? member
            );
          }),
        );
      });

      const removeMemberWithStatus = Effect.fn("BotGroupService.removeMemberWithStatus")(function* (
        input: RemoveBotGroupMemberInput,
      ) {
        const machineId = input.machineId ?? LOCAL_MACHINE_ID;
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, input.groupId);
            const nowIso = yield* currentIso;
            const updated = yield* sql<MemberRow>`
              UPDATE bot_group_members
              SET active = 0, left_at = ${nowIso}
              WHERE group_id = ${input.groupId}
                AND machine_id = ${machineId}
                AND bot_id = ${input.botId}
                AND active = 1
              RETURNING *
            `;
            let row = updated[0];
            const wasActive = row !== undefined;
            if (row === undefined) {
              const existing = yield* sql<MemberRow>`
                SELECT * FROM bot_group_members
                WHERE group_id = ${input.groupId}
                  AND machine_id = ${machineId}
                  AND bot_id = ${input.botId}
                LIMIT 1
              `;
              row = existing[0];
              if (row === undefined) return { member: null, wasActive: false };
            }
            const removedKey = memberMentionKey({ machineId, botId: input.botId });
            const stateRows = yield* sql<TurnStateRow>`
              SELECT * FROM bot_group_turn_state WHERE group_id = ${input.groupId}
            `;
            for (const stateRow of stateRows) {
              let changed = false;
              const nextTurns = parseTurns(stateRow.active_turns_json).map((turn) => {
                if (IN_FLIGHT_TURN_STATUSES.has(turn.status) && turn.memberKey === removedKey) {
                  changed = true;
                  return { ...turn, status: "cancelled" as const, finishedAt: nowIso };
                }
                return turn;
              });
              if (changed) {
                yield* sql`
                  UPDATE bot_group_turn_state
                  SET active_turns_json = ${serializeJson(nextTurns)}, updated_at = ${nowIso}
                  WHERE group_id = ${input.groupId} AND thread_id = ${stateRow.thread_id}
                `;
              }
            }
            yield* setGroupMemberChatsActiveWithSql(sql, {
              groupId: input.groupId,
              machineId,
              botId: input.botId,
              active: false,
            });
            const rawMember = rowToMember(row);
            const decorated = yield* loadDecoratedMemberRows(sql, input.groupId, false);
            return {
              member:
                decorated.find(
                  (candidate) =>
                    botGroupMemberIdentity(candidate) === botGroupMemberIdentity(rawMember),
                ) ?? rawMember,
              wasActive,
            };
          }),
        );
      });

      const removeMember = Effect.fn("BotGroupService.removeMember")(function* (
        input: RemoveBotGroupMemberInput,
      ) {
        const result = yield* removeMemberWithStatus(input);
        return result.member;
      });

      const listMembers = Effect.fn("BotGroupService.listMembers")(function* (groupId: string) {
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* loadDecoratedMemberRows(sql, groupId, false);
          }),
        );
      });

      const newThread = Effect.fn("BotGroupService.newThread")(function* (
        input: NewBotGroupThreadInput,
      ) {
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* insertThreadWithSql(sql, input);
          }),
        );
      });

      const renameThread = Effect.fn("BotGroupService.renameThread")(function* (
        input: RenameBotGroupThreadInput,
      ) {
        const title = cutBotGroupThreadTitle(input.title);
        if (title.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "title",
            detail: "Thread title must not be empty.",
          });
        }
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, input.groupId);
            const nowIso = yield* currentIso;
            const rows = yield* sql<ThreadRow>`
              UPDATE bot_group_threads
              SET title = ${title}, updated_at = ${nowIso}
              WHERE group_id = ${input.groupId} AND thread_id = ${input.threadId}
              RETURNING *
            `;
            const row = rows[0];
            return row === undefined ? null : rowToThread(row);
          }),
        );
      });

      const deleteThread = Effect.fn("BotGroupService.deleteThread")(function* (input: {
        readonly groupId: string;
        readonly threadId: string;
      }) {
        const groupId = input.groupId.trim();
        const threadId = input.threadId.trim();
        if (groupId.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "groupId",
            detail: "Group id must not be empty.",
          });
        }
        if (threadId.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "threadId",
            detail: "Thread id must not be empty.",
          });
        }
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, groupId);
            const existing = yield* findThread(sql, groupId, threadId);
            if (existing === undefined) return false;
            const nowIso = yield* currentIso;
            const state = yield* readTurnState(sql, groupId, threadId);
            const cancelledTurns = state.turns.map((turn) =>
              IN_FLIGHT_TURN_STATUSES.has(turn.status)
                ? { ...turn, status: "cancelled" as const, finishedAt: nowIso }
                : turn,
            );
            yield* writeTurnState(
              sql,
              groupId,
              threadId,
              state.turnGeneration + 1,
              cancelledTurns,
              nowIso,
            );
            if (yield* tableExistsOnSql(sql, "bot_group_member_chats")) {
              const chats = yield* sql<{ readonly chat_id: string }>`
                SELECT DISTINCT chat_id FROM bot_group_member_chats
                WHERE group_id = ${groupId} AND group_thread_id = ${threadId}
              `;
              const hasChats = yield* tableExistsOnSql(sql, "chats");
              const hasBindings = yield* tableExistsOnSql(sql, "chat_bindings");
              for (const memberChat of chats) {
                if (hasChats) {
                  yield* sql`
                    UPDATE chats
                    SET
                      status = 'closed',
                      closed_at = COALESCE(closed_at, ${nowIso}),
                      updated_at = ${nowIso}
                    WHERE chat_id = ${memberChat.chat_id}
                  `;
                }
                if (hasBindings) {
                  yield* sql`
                    UPDATE chat_bindings
                    SET status = 'closed', is_current = 0, updated_at = ${nowIso}
                    WHERE chat_id = ${memberChat.chat_id}
                  `;
                }
              }
              yield* sql`
                DELETE FROM bot_group_member_chats
                WHERE group_id = ${groupId} AND group_thread_id = ${threadId}
              `;
            }
            if (yield* tableExistsOnSql(sql, "bot_run_outcomes")) {
              yield* sql`
                UPDATE bot_run_outcomes
                SET
                  result_state = 'interrupted',
                  result_revision = result_revision + 1,
                  error_code = 'topic_deleted',
                  error_message = 'The topic was deleted',
                  settled_at = COALESCE(settled_at, ${nowIso}),
                  next_check_at = NULL,
                  updated_at = ${nowIso}
                WHERE consumer_kind = 'group'
                  AND result_state IN ('pending', 'unknown')
                  AND json_extract(consumer_ref_json, '$.groupId') = ${groupId}
                  AND json_extract(consumer_ref_json, '$.threadId') = ${threadId}
              `;
            }
            yield* sql`
              DELETE FROM bot_group_turn_state
              WHERE group_id = ${groupId} AND thread_id = ${threadId}
            `;
            yield* sql`
              DELETE FROM bot_group_messages
              WHERE group_id = ${groupId} AND thread_id = ${threadId}
            `;
            const rows = yield* sql<{ readonly thread_id: string }>`
              DELETE FROM bot_group_threads
              WHERE group_id = ${groupId} AND thread_id = ${threadId}
              RETURNING thread_id
            `;
            return rows.length > 0;
          }),
        );
      });

      const DEFAULT_THREADS_PAGE_LIMIT = 50;
      const MAX_THREADS_PAGE_LIMIT = 100;
      const DEFAULT_MESSAGES_PAGE_LIMIT = 50;
      const MAX_MESSAGES_PAGE_LIMIT = 200;
      const clampPageLimit = (value: number | undefined, defaultValue: number, max: number) =>
        value === undefined || !Number.isFinite(value)
          ? defaultValue
          : Math.min(Math.max(Math.trunc(value), 1), max);

      interface ThreadCursorPayload {
        readonly createdAt: string;
        readonly threadId: string;
      }

      const encodeThreadCursor = (thread: BotGroupThreadRecord): string =>
        Buffer.from(
          JSON.stringify({ createdAt: thread.createdAt, threadId: thread.id }),
          "utf8",
        ).toString("base64url");

      const decodeThreadCursor = (
        cursor: string,
      ): Effect.Effect<ThreadCursorPayload, BotGroupValidationError> => {
        const trimmed = cursor.trim();
        if (trimmed.length === 0 || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
          return Effect.fail(
            new BotGroupValidationError({
              field: "cursor",
              detail: "Thread cursor is malformed.",
            }),
          );
        }
        try {
          const parsed: unknown = JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8"));
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            const record = parsed as Record<string, unknown>;
            if (
              typeof record.createdAt === "string" &&
              record.createdAt.length > 0 &&
              typeof record.threadId === "string" &&
              record.threadId.length > 0
            ) {
              return Effect.succeed({
                createdAt: record.createdAt,
                threadId: record.threadId,
              });
            }
          }
        } catch {
          // Fall through to the validation error.
        }
        return Effect.fail(
          new BotGroupValidationError({
            field: "cursor",
            detail: "Thread cursor is malformed.",
          }),
        );
      };

      const listThreadsPage = Effect.fn("BotGroupService.listThreadsPage")(function* (
        input: BotGroupThreadsPageInput,
      ) {
        const limit = clampPageLimit(
          input.limit,
          DEFAULT_THREADS_PAGE_LIMIT,
          MAX_THREADS_PAGE_LIMIT,
        );
        const cursor =
          input.cursor === undefined ? undefined : yield* decodeThreadCursor(input.cursor);
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows =
              cursor === undefined
                ? yield* sql<ThreadRow>`
                    SELECT * FROM bot_group_threads
                    WHERE group_id = ${input.groupId}
                    ORDER BY created_at ASC, thread_id ASC
                    LIMIT ${limit + 1}
                  `
                : yield* sql<ThreadRow>`
                    SELECT * FROM bot_group_threads
                    WHERE group_id = ${input.groupId}
                      AND (
                        created_at > ${cursor.createdAt}
                        OR (created_at = ${cursor.createdAt} AND thread_id > ${cursor.threadId})
                      )
                    ORDER BY created_at ASC, thread_id ASC
                    LIMIT ${limit + 1}
                  `;
            const hasMore = rows.length > limit;
            const pageRows = hasMore ? rows.slice(0, limit) : rows;
            const threads = pageRows.map(rowToThread);
            const last = threads[threads.length - 1];
            return {
              threads,
              nextCursor: hasMore && last !== undefined ? encodeThreadCursor(last) : null,
            };
          }),
        );
      });

      const listThreads = Effect.fn("BotGroupService.listThreads")(function* (groupId: string) {
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<ThreadRow>`
              SELECT * FROM bot_group_threads
              WHERE group_id = ${groupId}
              ORDER BY created_at ASC, thread_id ASC
            `;
            return rows.map(rowToThread);
          }),
        );
      });

      const listMessagesPageWithSql = Effect.fnUntraced(function* (
        sql: SqlClient.SqlClient,
        input: BotGroupMessagesPageInput,
      ) {
        const limit = clampPageLimit(
          input.limit,
          DEFAULT_MESSAGES_PAGE_LIMIT,
          MAX_MESSAGES_PAGE_LIMIT,
        );
        const threadKey = normalizeThreadKey(input.threadId);
        const latestRows = yield* sql<{
          readonly latest_sequence: number | null;
          readonly earliest_sequence: number | null;
        }>`
          SELECT
            COALESCE(MAX(sequence), 0) AS latest_sequence,
            COALESCE(MIN(sequence), 0) AS earliest_sequence
          FROM bot_group_messages
          WHERE group_id = ${input.groupId} AND thread_id = ${threadKey}
        `;
        const latestSequence = Number(latestRows[0]?.latest_sequence ?? 0);
        const earliestSequence = Number(latestRows[0]?.earliest_sequence ?? 0);
        const pageResult = (messages: ReadonlyArray<BotGroupMessageRecord>, hasMore: boolean) => {
          const first = messages[0];
          const last = messages[messages.length - 1];
          const hasMoreOlder =
            first !== undefined
              ? earliestSequence > 0 && earliestSequence < first.sequence
              : input.afterSequence !== undefined
                ? earliestSequence > 0 && earliestSequence <= input.afterSequence
                : false;
          const hasMoreNewer =
            last !== undefined
              ? latestSequence > last.sequence
              : input.afterSequence !== undefined
                ? latestSequence > input.afterSequence
                : input.beforeSequence !== undefined
                  ? latestSequence >= input.beforeSequence
                  : false;
          return {
            messages,
            hasMore,
            hasMoreOlder,
            hasMoreNewer,
            nextAfterSequence:
              last !== undefined ? last.sequence : (input.afterSequence ?? latestSequence),
            latestSequence,
          };
        };
        if (input.afterSequence !== undefined) {
          const rows = yield* sql<MessageRow>`
            SELECT * FROM bot_group_messages
            WHERE group_id = ${input.groupId}
              AND thread_id = ${threadKey}
              AND sequence > ${input.afterSequence}
            ORDER BY sequence ASC, message_id ASC
            LIMIT ${limit + 1}
          `;
          const hasMore = rows.length > limit;
          const mapped = (hasMore ? rows.slice(0, limit) : rows).map(rowToMessage);
          const enriched = yield* enrichMessageSendersWithSql(
            sql,
            input.groupId,
            threadKey,
            mapped,
          );
          return pageResult(enriched, hasMore);
        }
        const rows =
          input.beforeSequence === undefined
            ? yield* sql<MessageRow>`
                SELECT * FROM bot_group_messages
                WHERE group_id = ${input.groupId} AND thread_id = ${threadKey}
                ORDER BY sequence DESC, message_id DESC
                LIMIT ${limit + 1}
              `
            : yield* sql<MessageRow>`
                SELECT * FROM bot_group_messages
                WHERE group_id = ${input.groupId}
                  AND thread_id = ${threadKey}
                  AND sequence < ${input.beforeSequence}
                ORDER BY sequence DESC, message_id DESC
                LIMIT ${limit + 1}
              `;
        const hasMore = rows.length > limit;
        const newest = hasMore ? rows.slice(0, limit) : rows;
        const mapped = newest.map(rowToMessage);
        const enriched = yield* enrichMessageSendersWithSql(sql, input.groupId, threadKey, mapped);
        return pageResult([...enriched].reverse(), hasMore);
      });

      const listMessagesPage = Effect.fn("BotGroupService.listMessagesPage")(function* (
        input: BotGroupMessagesPageInput,
      ) {
        if (input.beforeSequence !== undefined && input.afterSequence !== undefined) {
          return yield* new BotGroupValidationError({
            field: "beforeSequence",
            detail: "beforeSequence and afterSequence cannot be combined.",
          });
        }
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const threadKey = normalizeThreadKey(input.threadId);
            // A named topic that was deleted is not an empty message page; clients use this
            // not_found to refresh the topic list and drop stale messages.
            if (threadKey !== "") {
              yield* requireThread(sql, input.groupId, threadKey);
            }
            return yield* listMessagesPageWithSql(sql, input);
          }),
        );
      });

      const listMessages = Effect.fn("BotGroupService.listMessages")(function* (
        groupId: string,
        threadId?: string | null,
      ) {
        const threadKey = normalizeThreadKey(threadId);
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<MessageRow>`
              SELECT * FROM bot_group_messages
              WHERE group_id = ${groupId} AND thread_id = ${threadKey}
              ORDER BY sequence ASC, message_id ASC
            `;
            const messages = rows.map(rowToMessage);
            return yield* enrichMessageSendersWithSql(sql, groupId, threadKey, messages);
          }),
        );
      });

      const getTurnState = Effect.fn("BotGroupService.getTurnState")(function* (
        groupId: string,
        threadId?: string | null,
      ) {
        const threadKey = normalizeThreadKey(threadId);
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, groupId);
            const state = yield* readTurnState(sql, groupId, threadKey);
            return {
              groupId,
              threadId: threadKey === "" ? null : threadKey,
              turnGeneration: state.turnGeneration,
              turns: state.turns,
              // A dispatched turn still owns its reply: list it as in flight, not as work.
              activeTurns: state.turns.filter((turn) => IN_FLIGHT_TURN_STATUSES.has(turn.status)),
              updatedAt: state.updatedAt,
            } satisfies BotGroupTurnStateRecord;
          }),
        );
      });

      const sendMessageWithSql = Effect.fnUntraced(function* (
        sql: SqlClient.SqlClient,
        input: SendBotGroupMessageInput,
        threadKey: string,
      ) {
        const group = yield* requireGroup(sql, input.groupId);
        if (threadKey !== "") {
          yield* requireThread(sql, input.groupId, threadKey);
        }
        const existing = yield* findMessageByClientRequest(
          sql,
          input.groupId,
          input.clientRequestId,
        );
        if (existing !== undefined) {
          const stored = rowToMessage(existing);
          if (
            !messageMatchesRequest(stored, {
              threadId: threadKey === "" ? null : threadKey,
              text: input.text,
              senderKind: input.senderKind,
              senderBotId: input.senderKind === "bot" ? (input.senderBotId ?? null) : null,
            })
          ) {
            return yield* new BotGroupClientRequestConflictError({
              groupId: input.groupId,
              clientRequestId: input.clientRequestId,
              detail: conflictDetail(stored),
            });
          }
          return routeResultFromMessage(stored, true);
        }
        const members = yield* loadDecoratedMemberRows(sql, input.groupId, true);
        let senderMember: BotGroupMemberRecord | undefined;
        if (input.senderKind === "bot") {
          const senderBotId = (input.senderBotId ?? "").trim();
          const senderMachineId = input.senderMachineId?.trim() ?? "";
          const candidates = members.filter(
            (member) =>
              member.botId === senderBotId &&
              (senderMachineId.length === 0 || member.machineId === senderMachineId),
          );
          const only = candidates[0];
          if (senderBotId.length === 0 || only === undefined) {
            return yield* new BotGroupMemberLeftError({
              groupId: input.groupId,
              botId: senderBotId,
            });
          }
          // Without a machine id two active rows for one bot id leave no honest author.
          if (candidates.length > 1) {
            return yield* new BotGroupAmbiguousMemberError({
              groupId: input.groupId,
              botId: senderBotId,
            });
          }
          senderMember = only;
        }
        const messageDepth = input.senderKind === "bot" ? normalizeDepth(input.hopDepth) : 0;
        const resolved =
          input.senderKind === "user" || senderMember === undefined
            ? resolveUserMentions(input.text, members, group.replyMode)
            : {
                mentions: resolveBotMentions(input.text, members, senderMember),
                mentionedAll: false,
              };
        let targets: ReadonlyArray<string> = [];
        let loopStopped = false;
        if (input.senderKind === "bot" && messageDepth >= maxBotHopDepth) {
          loopStopped = resolved.mentions.length > 0;
        } else {
          targets = resolved.mentions;
        }
        const nextHopDepth =
          targets.length > 0 ? (input.senderKind === "user" ? 1 : messageDepth + 1) : messageDepth;
        const nowIso = yield* currentIso;
        const state = yield* readTurnState(sql, input.groupId, threadKey);
        const generation = state.turnGeneration;
        const sequence = yield* nextSequence(sql, input.groupId);
        const message = yield* insertMessage(sql, {
          groupId: input.groupId,
          threadKey,
          sequence,
          senderKind: input.senderKind,
          senderBotId: input.senderKind === "bot" ? (input.senderBotId ?? null) : null,
          text: input.text,
          mentions: resolved.mentions,
          mentionedAll: resolved.mentionedAll,
          targets,
          loopStopped,
          hopDepth: messageDepth,
          nextHopDepth,
          turnGeneration: generation,
          clientRequestId: input.clientRequestId,
          createdAt: nowIso,
        });
        const newTurns: BotGroupTurnRecord[] = [];
        for (const targetKey of targets) {
          const target = members.find((member) => member.mentionKey === targetKey);
          if (target === undefined) continue;
          newTurns.push({
            turnId: NodeCrypto.randomUUID(),
            botId: target.botId,
            machineId: target.machineId,
            memberKey: target.mentionKey,
            handle: target.handle,
            generation,
            hopDepth: nextHopDepth,
            status: "active",
            startedAt: nowIso,
            finishedAt: null,
            triggerMessageId: message.id,
            triggerSequence: message.sequence,
            ...(senderMember === undefined
              ? {}
              : {
                  triggerSenderMachineId: senderMember.machineId,
                  triggerSenderHandle: senderMember.handle,
                }),
          });
        }
        if (newTurns.length > 0) {
          yield* writeTurnState(
            sql,
            input.groupId,
            threadKey,
            generation,
            [...state.turns, ...newTurns],
            nowIso,
          );
        }
        return routeResultFromMessage(message, false);
      });

      const sendMessage = Effect.fn("BotGroupService.sendMessage")(function* (
        input: SendBotGroupMessageInput,
      ) {
        const threadKey = normalizeThreadKey(input.threadId);
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* sendMessageWithSql(sql, input, threadKey);
          }),
        );
      });

      const summarizeMemberRoom = Effect.fnUntraced(function* (
        sql: SqlClient.SqlClient,
        group: BotGroupRecord,
        self: BotGroupMemberRecord,
        input: BotGroupMemberMatchInput,
        limits: {
          readonly maxMembers: number;
          readonly maxTopics: number;
        },
      ) {
        const activeMembers = yield* loadDecoratedMemberRows(sql, group.id, true);
        const resolvedSelf =
          activeMembers.find((member) => member.mentionKey === self.mentionKey) ?? self;
        const memberRows = activeMembers.slice(0, limits.maxMembers + 1);
        const membersTruncated = memberRows.length > limits.maxMembers;
        const members = memberRows
          .slice(0, limits.maxMembers)
          .map((member) => toRoomMemberSummary(member, input));
        const threadRows = yield* sql<ThreadRow>`
          SELECT * FROM bot_group_threads
          WHERE group_id = ${group.id}
          ORDER BY created_at ASC, thread_id ASC
          LIMIT ${limits.maxTopics + 1}
        `;
        const topicsTruncated = threadRows.length > limits.maxTopics;
        const topics = threadRows.slice(0, limits.maxTopics).map(rowToThread);
        return {
          group,
          hostMachineId: input.hostMachineId,
          self: toRoomMemberSummary(resolvedSelf, input),
          members,
          membersTruncated,
          topics,
          topicsTruncated,
        } satisfies BotRoomSummaryRecord;
      });

      const resolveActiveMemberForRoomWithSql = Effect.fnUntraced(function* (
        sql: SqlClient.SqlClient,
        groupId: string,
        input: BotGroupMemberMatchInput,
      ) {
        const rows = yield* loadDecoratedMemberRows(sql, groupId, true);
        const member = pickActiveMemberRow(
          rows.filter((candidate) => candidate.botId === input.botId),
          input,
        );
        if (member === undefined) {
          return yield* new BotGroupMemberLeftError({ groupId, botId: input.botId });
        }
        return member;
      });

      const validateMemberRoomIdentity = (
        input: BotGroupMemberMatchInput,
      ): Effect.Effect<void, BotGroupInvalidInputError> =>
        input.botId.trim().length === 0 ||
        input.environmentId.trim().length === 0 ||
        input.hostMachineId.trim().length === 0
          ? Effect.fail(
              new BotGroupInvalidInputError({
                field: "botId",
                detail: "Room access requires a non-empty botId, environmentId and hostMachineId.",
              }),
            )
          : Effect.void;

      const listMemberRooms = Effect.fn("BotGroupService.listMemberRooms")(function* (
        input: ListMemberRoomsInput,
      ) {
        yield* validateMemberRoomIdentity(input);
        const maxRooms = clampPageLimit(
          input.maxRooms,
          BOT_ROOM_LIST_MAX_ROOMS,
          BOT_ROOM_LIST_MAX_ROOMS,
        );
        const maxTopics = clampPageLimit(
          input.maxTopics,
          BOT_ROOM_LIST_MAX_TOPICS,
          BOT_ROOM_LIST_MAX_TOPICS,
        );
        const maxMembers = clampPageLimit(
          input.maxMembers,
          BOT_ROOM_LIST_MAX_MEMBERS,
          BOT_ROOM_LIST_MAX_MEMBERS,
        );
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const botNames = yield* loadBotLabelMap(sql);
            const memberRows = yield* sql<MemberRow>`
              SELECT * FROM bot_group_members
              WHERE bot_id = ${input.botId} AND active = 1
              ORDER BY group_id ASC, joined_at ASC, machine_id ASC, bot_id ASC
            `;
            const rowsByGroup = new Map<string, Array<BotGroupMemberRecord>>();
            for (const row of memberRows) {
              const member = rowToMember(row);
              const list = rowsByGroup.get(member.groupId) ?? [];
              list.push(member);
              rowsByGroup.set(member.groupId, list);
            }
            for (const [groupId, rows] of rowsByGroup) {
              rowsByGroup.set(groupId, [...decorateMemberRows(rows, botNames)]);
            }
            const matched: Array<{
              readonly groupId: string;
              readonly self: BotGroupMemberRecord;
            }> = [];
            for (const [groupId, rows] of rowsByGroup) {
              const self = pickActiveMemberRow(rows, input);
              if (self !== undefined) matched.push({ groupId, self });
            }
            const rooms: Array<BotRoomSummaryRecord> = [];
            let roomsTruncated = false;
            for (const entry of matched) {
              const groupRows = yield* sql<GroupRow>`
                SELECT * FROM bot_groups WHERE group_id = ${entry.groupId} LIMIT 1
              `;
              const groupRow = groupRows[0];
              if (groupRow === undefined) continue;
              if (rooms.length >= maxRooms) {
                roomsTruncated = true;
                break;
              }
              const summary = yield* summarizeMemberRoom(
                sql,
                rowToGroup(groupRow),
                entry.self,
                input,
                {
                  maxMembers,
                  maxTopics,
                },
              );
              rooms.push(summary);
            }
            rooms.sort(
              (a, b) =>
                a.group.createdAt.localeCompare(b.group.createdAt) ||
                a.group.id.localeCompare(b.group.id),
            );
            return {
              hostMachineId: input.hostMachineId,
              rooms,
              roomsTruncated,
            } satisfies ListMemberRoomsResult;
          }),
        );
      });

      const readMemberRoom = Effect.fn("BotGroupService.readMemberRoom")(function* (
        input: ReadMemberRoomInput,
      ) {
        yield* validateMemberRoomIdentity(input);
        const groupId = input.groupId.trim();
        const threadId = input.threadId.trim();
        if (groupId.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "groupId",
            detail: "Room id must not be empty.",
          });
        }
        if (threadId.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "threadId",
            detail: "Topic id must not be empty.",
          });
        }
        if (input.beforeSequence !== undefined && input.beforeSequence < 0) {
          return yield* new BotGroupValidationError({
            field: "beforeSequence",
            detail: "beforeSequence must not be negative.",
          });
        }
        const maxTopics = clampPageLimit(
          input.maxTopics,
          BOT_ROOM_LIST_MAX_TOPICS,
          BOT_ROOM_LIST_MAX_TOPICS,
        );
        const maxMembers = clampPageLimit(
          input.maxMembers,
          BOT_ROOM_LIST_MAX_MEMBERS,
          BOT_ROOM_LIST_MAX_MEMBERS,
        );
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const group = yield* requireGroup(sql, groupId);
            const self = yield* resolveActiveMemberForRoomWithSql(sql, groupId, input);
            const topic = yield* requireThread(sql, groupId, threadId);
            const page = yield* listMessagesPageWithSql(sql, {
              groupId,
              threadId,
              ...(input.limit === undefined
                ? { limit: BOT_ROOM_READ_DEFAULT_LIMIT }
                : { limit: Math.min(input.limit, BOT_ROOM_READ_MAX_LIMIT) }),
              ...(input.beforeSequence === undefined
                ? {}
                : { beforeSequence: input.beforeSequence }),
            });
            const room = yield* summarizeMemberRoom(sql, group, self, input, {
              maxMembers,
              maxTopics,
            });
            return {
              room,
              topic,
              ...page,
            } satisfies ReadMemberRoomResult;
          }),
        );
      });

      const postMemberRoom = Effect.fn("BotGroupService.postMemberRoom")(function* (
        input: PostMemberRoomInput,
      ) {
        yield* validateMemberRoomIdentity(input);
        const groupId = input.groupId.trim();
        const threadId = input.threadId.trim();
        const clientRequestId = input.clientRequestId.trim();
        if (groupId.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "groupId",
            detail: "Room id must not be empty.",
          });
        }
        if (threadId.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "threadId",
            detail: "Topic id must not be empty.",
          });
        }
        if (clientRequestId.length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "clientRequestId",
            detail: "clientRequestId must not be empty.",
          });
        }
        if (input.text.trim().length === 0) {
          return yield* new BotGroupInvalidInputError({
            field: "text",
            detail: "Message text must not be empty.",
          });
        }
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, groupId);
            const sender = yield* resolveActiveMemberForRoomWithSql(sql, groupId, input);
            // Topics are explicit and existing: never create one implicitly.
            yield* requireThread(sql, groupId, threadId);
            const route = yield* sendMessageWithSql(
              sql,
              {
                groupId,
                threadId,
                senderKind: "bot",
                senderBotId: sender.botId,
                senderMachineId: sender.machineId,
                text: input.text,
                clientRequestId,
                ...(input.hopDepth === undefined ? {} : { hopDepth: input.hopDepth }),
              },
              threadId,
            );
            return { route, sender } satisfies PostMemberRoomResult;
          }),
        );
      });

      const stopGroupRun = Effect.fn("BotGroupService.stopGroupRun")(function* (
        groupId: string,
        threadId?: string | null,
      ) {
        const threadKey = normalizeThreadKey(threadId);
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, groupId);
            if (threadKey !== "") {
              yield* requireThread(sql, groupId, threadKey);
            }
            const nowIso = yield* currentIso;
            const state = yield* readTurnState(sql, groupId, threadKey);
            let cancelledTurns = 0;
            const turns = state.turns.map((turn) => {
              if (!IN_FLIGHT_TURN_STATUSES.has(turn.status)) return turn;
              cancelledTurns += 1;
              return { ...turn, status: "cancelled" as const, finishedAt: nowIso };
            });
            const nextGeneration = state.turnGeneration + 1;
            yield* writeTurnState(sql, groupId, threadKey, nextGeneration, turns, nowIso);
            return {
              groupId,
              threadId: threadKey === "" ? null : threadKey,
              turnGeneration: nextGeneration,
              cancelledTurns,
            } satisfies StopBotGroupRunResult;
          }),
        );
      });

      const recordBotReply = Effect.fn("BotGroupService.recordBotReply")(function* (
        input: RecordBotReplyInput,
      ) {
        const threadKey = normalizeThreadKey(input.threadId);
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, input.groupId);
            if (threadKey !== "") {
              yield* requireThread(sql, input.groupId, threadKey);
            }
            const existing = yield* findMessageByClientRequest(
              sql,
              input.groupId,
              input.clientRequestId,
            );
            if (existing !== undefined) {
              const stored = rowToMessage(existing);
              if (
                !messageMatchesRequest(stored, {
                  threadId: threadKey === "" ? null : threadKey,
                  text: input.text,
                  senderKind: "bot",
                  senderBotId: input.botId,
                })
              ) {
                return { ok: false as const, error: "client_request_conflict" as const };
              }
              return {
                ok: true as const,
                ...routeResultFromMessage(stored, true),
              };
            }
            const memberRows = yield* loadReplyMemberRows(
              sql,
              input.groupId,
              input.botId,
              input.machineId,
            );
            const activeRows = memberRows.filter((row) => Number(row.active) === 1);
            if (activeRows.length === 0) {
              return { ok: false as const, error: "member_left_group" as const };
            }
            // The same bot id can be a member twice, once per machine. Without a machine id
            // there is no honest way to tell which machine answered, so refuse instead of
            // attributing the reply to the first row.
            if (activeRows.length > 1) {
              return { ok: false as const, error: "ambiguous_member_machine" as const };
            }
            const memberRow = activeRows[0];
            if (memberRow === undefined) {
              return { ok: false as const, error: "member_left_group" as const };
            }
            const sender = rowToMember(memberRow);
            const state = yield* readTurnState(sql, input.groupId, threadKey);
            if (input.turnGeneration !== state.turnGeneration) {
              return { ok: false as const, error: "stale_turn_generation" as const };
            }
            const turnIndex = state.turns.findIndex(
              (turn) =>
                IN_FLIGHT_TURN_STATUSES.has(turn.status) &&
                (input.turnId === undefined || turn.turnId === input.turnId) &&
                turn.generation === input.turnGeneration &&
                turn.botId === input.botId &&
                turn.machineId === sender.machineId &&
                turn.memberKey === sender.mentionKey,
            );
            const activeTurn = state.turns[turnIndex];
            if (activeTurn === undefined) {
              return { ok: false as const, error: "stale_turn_generation" as const };
            }
            const nowIso = yield* currentIso;
            const members = yield* loadDecoratedMemberRows(sql, input.groupId, true);
            const senderMember =
              members.find((member) => member.mentionKey === sender.mentionKey) ?? sender;
            const messageDepth = activeTurn.hopDepth;
            const mentions = resolveBotMentions(input.text, members, senderMember);
            let targets: ReadonlyArray<string> = [];
            let loopStopped = false;
            if (messageDepth >= maxBotHopDepth) {
              loopStopped = mentions.length > 0;
            } else {
              targets = mentions;
            }
            const nextHopDepth = targets.length > 0 ? messageDepth + 1 : messageDepth;
            const generation = state.turnGeneration;
            const sequence = yield* nextSequence(sql, input.groupId);
            const message = yield* insertMessage(sql, {
              groupId: input.groupId,
              threadKey,
              sequence,
              senderKind: "bot",
              senderBotId: input.botId,
              text: input.text,
              mentions,
              mentionedAll: false,
              targets,
              loopStopped,
              hopDepth: messageDepth,
              nextHopDepth,
              turnGeneration: input.turnGeneration,
              clientRequestId: input.clientRequestId,
              createdAt: nowIso,
            });
            const completedTurn = state.turns[turnIndex];
            const updatedTurns = state.turns.map((turn, index) =>
              index === turnIndex
                ? { ...turn, status: "completed" as const, finishedAt: nowIso }
                : turn,
            );
            const newTurns: BotGroupTurnRecord[] = [];
            for (const targetKey of targets) {
              const target = members.find((member) => member.mentionKey === targetKey);
              if (target === undefined) continue;
              newTurns.push({
                turnId: NodeCrypto.randomUUID(),
                botId: target.botId,
                machineId: target.machineId,
                memberKey: target.mentionKey,
                handle: target.handle,
                generation,
                hopDepth: nextHopDepth,
                status: "active",
                startedAt: nowIso,
                finishedAt: null,
                triggerMessageId: message.id,
                triggerSequence: message.sequence,
                ...(completedTurn === undefined
                  ? {}
                  : {
                      triggerSenderMachineId: completedTurn.machineId,
                      triggerSenderHandle: completedTurn.handle,
                    }),
              });
            }
            yield* writeTurnState(
              sql,
              input.groupId,
              threadKey,
              generation,
              [...updatedTurns, ...newTurns],
              nowIso,
            );
            return {
              ok: true as const,
              ...routeResultFromMessage(message, false),
            };
          }),
        );
      });

      /**
       * A compare-and-set on the turn's generation and current status. A stop or a departed
       * member settles the turn first; a driver that already dispatched it must not reopen it.
       */
      const setGroupTurnStatus = (
        groupId: string,
        threadKey: string,
        turnId: string,
        expectedGeneration: number,
        allowedCurrentStatuses: ReadonlySet<BotGroupTurnStatus>,
        status: BotGroupTurnStatus,
        finished: boolean,
        dispatch?: BotGroupTurnDispatch,
      ) =>
        tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const state = yield* readTurnState(sql, groupId, threadKey);
            if (state.turnGeneration !== expectedGeneration) return false;
            const current = state.turns.find((turn) => turn.turnId === turnId);
            if (current === undefined || !allowedCurrentStatuses.has(current.status)) return false;
            const nowIso = yield* currentIso;
            const turns = state.turns.map((turn) =>
              turn.turnId === turnId
                ? {
                    ...turn,
                    status,
                    finishedAt: finished ? nowIso : turn.finishedAt,
                    ...(status === "dispatched" ? { dispatchedAt: nowIso } : {}),
                    ...(dispatch === undefined
                      ? {}
                      : {
                          dispatchedThreadId: dispatch.threadId ?? turn.dispatchedThreadId ?? null,
                          dispatchedRunId: dispatch.runId ?? turn.dispatchedRunId ?? null,
                          dispatchedEnvironmentId:
                            dispatch.environmentId ?? turn.dispatchedEnvironmentId ?? null,
                        }),
                  }
                : turn,
            );
            yield* writeTurnState(sql, groupId, threadKey, state.turnGeneration, turns, nowIso);
            return true;
          }),
        );

      const settleQuietBotTurn = Effect.fn("BotGroupService.settleQuietBotTurn")(function* (
        input: SettleQuietBotTurnInput,
      ) {
        const threadKey = normalizeThreadKey(input.threadId);
        return yield* tx(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* requireGroup(sql, input.groupId);
            if (threadKey !== "") {
              yield* requireThread(sql, input.groupId, threadKey);
            }
            const state = yield* readTurnState(sql, input.groupId, threadKey);
            if (input.generation !== state.turnGeneration) return false;
            const turn = state.turns.find((entry) => entry.turnId === input.turnId);
            if (turn === undefined) return false;
            if (turn.botId !== input.botId) return false;
            if (input.machineId !== undefined && turn.machineId !== input.machineId) return false;
            if (turn.status === "completed") return true;
            if (!IN_FLIGHT_TURN_STATUSES.has(turn.status)) return false;
            const nowIso = yield* currentIso;
            const turns = state.turns.map((entry) =>
              entry.turnId === input.turnId
                ? { ...entry, status: "completed" as const, finishedAt: nowIso }
                : entry,
            );
            yield* writeTurnState(
              sql,
              input.groupId,
              threadKey,
              state.turnGeneration,
              turns,
              nowIso,
            );
            return true;
          }),
        );
      });

      /** A deleted topic or room settles as stopped in the driver instead of failing the batch. */
      const settleQuietTurnOrStopped = (input: SettleQuietBotTurnInput) =>
        settleQuietBotTurn(input).pipe(
          Effect.catchTags({
            BotGroupThreadNotFoundError: () => Effect.succeed(false),
            BotGroupNotFoundError: () => Effect.succeed(false),
          }),
        );

      const recordBotReplyOrStopped = (input: RecordBotReplyInput) =>
        recordBotReply(input).pipe(
          Effect.catchTags({
            BotGroupThreadNotFoundError: () => Effect.succeed(null),
            BotGroupNotFoundError: () => Effect.succeed(null),
          }),
        );

      /**
       * Drives the room's turns: first it reconciles this machine's `dispatched` turns so their
       * finished runs' replies land, then it runs the active turns. Every turn is re-read before
       * it runs, so a stop or a departed member is refused instead of reopening the run.
       */
      const drivePendingGroupTurnsUnlocked = Effect.fnUntraced(function* (
        options?: DriveGroupTurnsOptions,
      ) {
        const executor = options?.executor ?? configuredExecutor;
        const checker = options?.checkDispatchedTurn ?? configuredChecker;
        const limit =
          options?.limit === undefined || !Number.isFinite(options.limit)
            ? DEFAULT_GROUP_TURN_LIMIT
            : Math.max(1, Math.floor(options.limit));
        const requestedMachineIds =
          options?.localMachineIds === undefined && options?.localMachineId === undefined
            ? configuredLocalMachineIds
            : normalizeMachineIds(options?.localMachineIds, options?.localMachineId);
        const localMachineIds =
          requestedMachineIds.length === 0 ? configuredLocalMachineIds : requestedMachineIds;
        if (executor === undefined && checker === undefined) return emptyDriveGroupTurnsResult;

        const counts = {
          scanned: 0,
          replied: 0,
          dispatched: 0,
          failed: 0,
          skipped: 0,
          stopped: 0,
          quiet: 0,
        };
        let loopStopped = false;
        const handled = new Set<string>();

        /** A turn for another machine belongs to that machine's driver, never to this one. */
        const isLocalMachine = (machineId: string): boolean => localMachineIds.includes(machineId);

        interface TurnCandidate {
          readonly groupId: string;
          readonly threadKey: string;
          readonly turn: BotGroupTurnRecord;
        }

        const compareDispatchedCandidates = (left: TurnCandidate, right: TurnCandidate): number => {
          const leftTime = left.turn.lastCheckedAt ?? left.turn.dispatchedAt ?? left.turn.startedAt;
          const rightTime =
            right.turn.lastCheckedAt ?? right.turn.dispatchedAt ?? right.turn.startedAt;
          if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1;
          const leftAttempt = left.turn.checkAttempt ?? 0;
          const rightAttempt = right.turn.checkAttempt ?? 0;
          if (leftAttempt !== rightAttempt) return leftAttempt - rightAttempt;
          if (left.groupId !== right.groupId) return left.groupId < right.groupId ? -1 : 1;
          if (left.threadKey !== right.threadKey) {
            return left.threadKey < right.threadKey ? -1 : 1;
          }
          if (left.turn.turnId !== right.turn.turnId) {
            return left.turn.turnId < right.turn.turnId ? -1 : 1;
          }
          return 0;
        };

        const listTurnsByStatus = (status: BotGroupTurnStatus, localOnly: boolean) =>
          tx(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<TurnStateRow>`
                  SELECT * FROM bot_group_turn_state
                  ORDER BY group_id ASC, thread_id ASC
                `;
              const found: TurnCandidate[] = [];
              for (const row of rows) {
                for (const turn of parseTurns(row.active_turns_json)) {
                  if (turn.status !== status) continue;
                  if (localOnly && !isLocalMachine(turn.machineId)) continue;
                  if (handled.has(turnKeyOf(row.group_id, row.thread_id, turn.turnId))) continue;
                  found.push({ groupId: row.group_id, threadKey: row.thread_id, turn });
                }
              }
              if (status === "dispatched") found.sort(compareDispatchedCandidates);
              return found;
            }),
          );

        const orderCandidatesRoundRobin = (
          candidates: ReadonlyArray<TurnCandidate>,
        ): ReadonlyArray<TurnCandidate> => {
          if (candidates.length <= 1) return candidates;
          const byRoom = new Map<string, TurnCandidate[]>();
          for (const candidate of candidates) {
            const roomKey = roomKeyOf(candidate.groupId, candidate.threadKey);
            const room = byRoom.get(roomKey);
            if (room === undefined) byRoom.set(roomKey, [candidate]);
            else room.push(candidate);
          }
          const roomKeys = [...byRoom.keys()].sort((left, right) =>
            left < right ? -1 : left > right ? 1 : 0,
          );
          const cursor = activeRoomCursor;
          const startIndex =
            cursor === null
              ? 0
              : (() => {
                  const next = roomKeys.findIndex((key) => key > cursor);
                  return next === -1 ? 0 : next;
                })();
          const orderedRoomKeys = [...roomKeys.slice(startIndex), ...roomKeys.slice(0, startIndex)];
          const queues = orderedRoomKeys.map((roomKey) => byRoom.get(roomKey) ?? []);
          let longest = 0;
          for (const queue of queues) longest = Math.max(longest, queue.length);
          const ordered: TurnCandidate[] = [];
          for (let index = 0; index < longest; index += 1) {
            for (const queue of queues) {
              const candidate = queue[index];
              if (candidate !== undefined) ordered.push(candidate);
            }
          }
          return ordered;
        };

        const prepareCandidate = (candidate: TurnCandidate) =>
          tx(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const group = yield* requireGroup(sql, candidate.groupId);
              const state = yield* readTurnState(sql, candidate.groupId, candidate.threadKey);
              const currentTurn =
                state.turns.find((entry) => entry.turnId === candidate.turn.turnId) ??
                candidate.turn;
              const members = yield* loadDecoratedMemberRows(sql, candidate.groupId, true);
              const recentMessages = yield* readRecentGroupMessages(
                sql,
                candidate.groupId,
                candidate.threadKey,
                RECENT_GROUP_TURN_MESSAGES,
              );
              const triggerMessageId = currentTurn.triggerMessageId;
              let triggerMessageRow: MessageRow | undefined;
              if (typeof triggerMessageId === "string" && triggerMessageId.length > 0) {
                triggerMessageRow = yield* findMessageById(
                  sql,
                  candidate.groupId,
                  candidate.threadKey,
                  triggerMessageId,
                );
              }
              const triggerRecord =
                triggerMessageRow === undefined ? undefined : rowToMessage(triggerMessageRow);
              const messagesById = new Map<string, BotGroupMessageRecord>();
              for (const message of recentMessages) messagesById.set(message.id, message);
              if (triggerRecord !== undefined) messagesById.set(triggerRecord.id, triggerRecord);
              const enrichedMessages = enrichMessagesWithTurnSenders(
                [...messagesById.values()].sort((left, right) =>
                  left.sequence !== right.sequence
                    ? left.sequence - right.sequence
                    : left.id < right.id
                      ? -1
                      : left.id > right.id
                        ? 1
                        : 0,
                ),
                state.turns,
              );
              const triggerSenderMachineId =
                typeof currentTurn.triggerSenderMachineId === "string" &&
                currentTurn.triggerSenderMachineId.length > 0
                  ? currentTurn.triggerSenderMachineId
                  : null;
              const messages =
                triggerSenderMachineId !== null &&
                typeof triggerMessageId === "string" &&
                triggerMessageId.length > 0
                  ? enrichedMessages.map((message) =>
                      message.id === triggerMessageId && message.senderKind === "bot"
                        ? { ...message, senderMachineId: triggerSenderMachineId }
                        : message,
                    )
                  : enrichedMessages;
              const triggerMessage =
                triggerRecord === undefined
                  ? null
                  : (messages.find((message) => message.id === triggerRecord.id) ?? null);
              const thread =
                candidate.threadKey === ""
                  ? undefined
                  : yield* findThread(sql, candidate.groupId, candidate.threadKey);
              return {
                group,
                state,
                members,
                messages,
                triggerMessage,
                topicTitle: thread?.title ?? null,
              };
            }),
          );

        const dispatchContext = (
          prepared: {
            readonly group: BotGroupRecord;
            readonly members: ReadonlyArray<BotGroupMemberRecord>;
            readonly messages: ReadonlyArray<BotGroupMessageRecord>;
            readonly topicTitle: string | null;
            readonly triggerMessage?: BotGroupMessageRecord | null;
          },
          turn: BotGroupTurnRecord,
          threadKey: string,
        ): BotGroupDispatchTurn => ({
          group: prepared.group,
          threadId: threadKey === "" ? null : threadKey,
          topicTitle: prepared.topicTitle,
          turn,
          messages: prepared.messages,
          triggerMessage: prepared.triggerMessage ?? null,
          members: prepared.members,
          maxBotHopDepth,
        });

        const recordDispatchedCheckAttempt = (
          candidate: TurnCandidate,
          checkedTurn: BotGroupTurnRecord,
        ) =>
          tx(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const state = yield* readTurnState(sql, candidate.groupId, candidate.threadKey);
              if (state.turnGeneration !== checkedTurn.generation) return;
              const current = state.turns.find((entry) => entry.turnId === checkedTurn.turnId);
              if (
                current === undefined ||
                current.status !== "dispatched" ||
                current.generation !== checkedTurn.generation
              ) {
                return;
              }
              const nowIso = yield* currentIso;
              const turns = state.turns.map((entry) =>
                entry.turnId === checkedTurn.turnId
                  ? {
                      ...entry,
                      checkAttempt: (entry.checkAttempt ?? 0) + 1,
                      lastCheckedAt: nowIso,
                    }
                  : entry,
              );
              yield* writeTurnState(
                sql,
                candidate.groupId,
                candidate.threadKey,
                state.turnGeneration,
                turns,
                nowIso,
              );
            }),
          );

        /**
         * A dispatched turn's reply is written by its live run. This settles it once the run has
         * a final answer, so the room never waits on a turn whose run already finished or died.
         */
        const reconcileTurn = Effect.fnUntraced(function* (
          candidate: TurnCandidate,
          reconciledBy: BotGroupDispatchedTurnChecker,
        ) {
          handled.add(turnKeyOf(candidate.groupId, candidate.threadKey, candidate.turn.turnId));
          const prepared = yield* prepareCandidate(candidate).pipe(
            Effect.catchTags({
              BotGroupNotFoundError: () => Effect.succeed(null),
            }),
          );
          if (prepared === null) return "stopped" as const;
          const turn = prepared.state.turns.find((entry) => entry.turnId === candidate.turn.turnId);
          if (turn === undefined || turn.status !== "dispatched") return "skipped" as const;
          if (!isLocalMachine(turn.machineId)) return "skipped" as const;
          // A stop already cancelled the turn and moved the generation; nothing to settle.
          if (turn.generation !== prepared.state.turnGeneration) return "stopped" as const;
          const member = prepared.members.find((entry) => entry.mentionKey === turn.memberKey);
          if (member === undefined) {
            // An inactive or deleted member will never answer this dispatched turn, so fail it
            // instead of leaving it in flight forever.
            const settled = yield* setGroupTurnStatus(
              candidate.groupId,
              candidate.threadKey,
              turn.turnId,
              turn.generation,
              DISPATCHED_TURN_STATUSES,
              "failed",
              true,
            );
            return settled ? ("failed" as const) : ("stopped" as const);
          }
          // F9: a checker that could not read the thread or threw is not proof the run failed.
          // Only the checker's own terminal verdicts (provider failure, an expired grace window)
          // may fail the turn; anything else keeps it dispatched for the next tick.
          const checked = yield* reconciledBy(
            dispatchContext(prepared, turn, candidate.threadKey),
          ).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning("Bot group turn checker could not decide the turn", {
                    groupId: candidate.groupId,
                    turnId: turn.turnId,
                    cause: causeMessage(cause),
                  }).pipe(Effect.as({ status: "pending" as const })),
            ),
          );
          if (checked.status === "pending") {
            yield* recordDispatchedCheckAttempt(candidate, turn);
            return "skipped" as const;
          }
          if (checked.status === "quiet") {
            const settled = yield* settleQuietTurnOrStopped({
              groupId: candidate.groupId,
              threadId: candidate.threadKey === "" ? null : candidate.threadKey,
              turnId: turn.turnId,
              botId: turn.botId,
              machineId: turn.machineId,
              generation: turn.generation,
            });
            return settled ? ("quiet" as const) : ("stopped" as const);
          }
          const text = checked.status === "completed" ? checked.text.trim() : "";
          if (text.length === 0) {
            const settled = yield* setGroupTurnStatus(
              candidate.groupId,
              candidate.threadKey,
              turn.turnId,
              turn.generation,
              DISPATCHED_TURN_STATUSES,
              "failed",
              true,
            );
            return settled ? ("failed" as const) : ("stopped" as const);
          }
          // Recording the reply completes the turn and wakes every member it mentions, so the
          // next drive pass dispatches them in this same call.
          const recorded = yield* recordBotReplyOrStopped({
            groupId: candidate.groupId,
            threadId: candidate.threadKey === "" ? null : candidate.threadKey,
            botId: turn.botId,
            machineId: turn.machineId,
            turnId: turn.turnId,
            turnGeneration: turn.generation,
            clientRequestId: `group-turn:${turn.turnId}`,
            text,
          });
          if (recorded === null) return "stopped" as const;
          if (!recorded.ok) {
            // A superseded or cancelled turn needs no settling. Every other refusal (an ambiguous
            // member machine, a conflicting client request) must fail the turn right here: the
            // reply will never come, so leaving it `dispatched` would stick forever.
            if (
              recorded.error === "stale_turn_generation" ||
              recorded.error === "member_left_group"
            ) {
              return "stopped" as const;
            }
            const settled = yield* setGroupTurnStatus(
              candidate.groupId,
              candidate.threadKey,
              turn.turnId,
              turn.generation,
              DISPATCHED_TURN_STATUSES,
              "failed",
              true,
            );
            return settled ? ("failed" as const) : ("stopped" as const);
          }
          if (recorded.loopStopped) loopStopped = true;
          return "replied" as const;
        });

        const tally = (
          outcome: "replied" | "dispatched" | "failed" | "skipped" | "stopped" | "quiet",
        ) => {
          if (outcome === "replied") counts.replied += 1;
          else if (outcome === "dispatched") counts.dispatched += 1;
          else if (outcome === "failed") counts.failed += 1;
          else if (outcome === "stopped") counts.stopped += 1;
          else if (outcome === "quiet") counts.quiet += 1;
          else counts.skipped += 1;
        };

        if (checker !== undefined) {
          const dispatchedTurns = yield* listTurnsByStatus("dispatched", true);
          let reconcileBudget = limit;
          for (const candidate of dispatchedTurns) {
            if (reconcileBudget <= 0) break;
            reconcileBudget -= 1;
            counts.scanned += 1;
            tally(yield* reconcileTurn(candidate, checker));
          }
        }

        const runTurn = Effect.fnUntraced(function* (
          candidate: TurnCandidate,
          turnExecutor: BotGroupTurnExecutor,
        ) {
          handled.add(turnKeyOf(candidate.groupId, candidate.threadKey, candidate.turn.turnId));
          const prepared = yield* prepareCandidate(candidate).pipe(
            Effect.catchTags({
              BotGroupNotFoundError: () => Effect.succeed(null),
            }),
          );
          if (prepared === null) return "stopped" as const;
          const turn = prepared.state.turns.find((entry) => entry.turnId === candidate.turn.turnId);
          if (turn === undefined || !RUNNABLE_TURN_STATUSES.has(turn.status)) {
            return "skipped" as const;
          }
          if (turn.generation !== prepared.state.turnGeneration) return "stopped" as const;
          // A turn for another machine belongs to that machine's driver; leaving it active
          // lets the owner answer it instead of this process inventing a local reply.
          if (!isLocalMachine(turn.machineId)) return "skipped" as const;
          const member = prepared.members.find((entry) => entry.mentionKey === turn.memberKey);
          if (member === undefined) {
            // deleteBot deactivates members without cancelling turns; never dispatch to a
            // deleted or departed bot, fail the orphaned turn instead.
            const settled = yield* setGroupTurnStatus(
              candidate.groupId,
              candidate.threadKey,
              turn.turnId,
              turn.generation,
              RUNNABLE_TURN_STATUSES,
              "failed",
              true,
            );
            return settled ? ("failed" as const) : ("stopped" as const);
          }
          const execution = yield* turnExecutor(
            dispatchContext(prepared, turn, candidate.threadKey),
          ).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.succeed({
                    status: "failed" as const,
                    error: causeMessage(cause),
                  }),
            ),
          );
          if (execution.status === "stopped") return "stopped" as const;
          if (execution.status === "quiet") {
            const settled = yield* settleQuietTurnOrStopped({
              groupId: candidate.groupId,
              threadId: candidate.threadKey === "" ? null : candidate.threadKey,
              turnId: turn.turnId,
              botId: turn.botId,
              machineId: turn.machineId,
              generation: turn.generation,
            });
            return settled ? ("quiet" as const) : ("stopped" as const);
          }
          if (execution.status === "replied") {
            const recorded = yield* recordBotReplyOrStopped({
              groupId: candidate.groupId,
              threadId: candidate.threadKey === "" ? null : candidate.threadKey,
              botId: turn.botId,
              machineId: turn.machineId,
              turnId: turn.turnId,
              turnGeneration: turn.generation,
              clientRequestId: `group-turn:${turn.turnId}`,
              text: execution.text,
            });
            if (recorded === null || !recorded.ok) return "stopped" as const;
            if (recorded.loopStopped) loopStopped = true;
            return "replied" as const;
          }
          if (execution.status === "dispatched_async") {
            const settled = yield* setGroupTurnStatus(
              candidate.groupId,
              candidate.threadKey,
              turn.turnId,
              turn.generation,
              RUNNABLE_TURN_STATUSES,
              "dispatched",
              false,
              {
                ...(execution.threadId === undefined ? {} : { threadId: execution.threadId }),
                ...(execution.runId === undefined ? {} : { runId: execution.runId }),
                ...(execution.environmentId === undefined
                  ? {}
                  : { environmentId: execution.environmentId }),
              },
            );
            return settled ? ("dispatched" as const) : ("stopped" as const);
          }
          yield* Effect.logWarning("Bot group turn failed", {
            groupId: candidate.groupId,
            botId: turn.botId,
            error: execution.error,
          });
          const settled = yield* setGroupTurnStatus(
            candidate.groupId,
            candidate.threadKey,
            turn.turnId,
            turn.generation,
            RUNNABLE_TURN_STATUSES,
            "failed",
            true,
          );
          return settled ? ("failed" as const) : ("stopped" as const);
        });

        if (executor !== undefined) {
          let processed = 0;
          while (processed < limit) {
            const listed = yield* listTurnsByStatus("active", true);
            const runnable = orderCandidatesRoundRobin(listed);
            if (runnable.length === 0) break;
            let progressed = 0;
            for (const candidate of runnable) {
              if (processed >= limit) break;
              processed += 1;
              counts.scanned += 1;
              activeRoomCursor = roomKeyOf(candidate.groupId, candidate.threadKey);
              const outcome = yield* runTurn(candidate, executor);
              tally(outcome);
              if (outcome === "replied" || outcome === "dispatched") progressed += 1;
            }
            // Nothing settled this round: the remaining candidates were already settled or stopped.
            if (progressed === 0) break;
          }
        }
        return { ...counts, loopStopped };
      });

      // Two overlapping ticks would read the same active turn and dispatch it twice.
      const drivePendingGroupTurns = Effect.fn("BotGroupService.drivePendingGroupTurns")(function* (
        options?: DriveGroupTurnsOptions,
      ) {
        return yield* driveLock.withPermits(1)(drivePendingGroupTurnsUnlocked(options));
      });

      const checkGroupAutomationAllowed = Effect.fn("BotGroupService.checkGroupAutomationAllowed")(
        function* (input: CheckGroupAutomationInput) {
          const threadKey = normalizeThreadKey(input.threadId);
          const machineId = input.machineId ?? LOCAL_MACHINE_ID;
          return yield* tx(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const groupRows = yield* sql<GroupRow>`
              SELECT * FROM bot_groups WHERE group_id = ${input.groupId} LIMIT 1
            `;
              const groupRow = groupRows[0];
              if (groupRow === undefined) {
                return {
                  ok: false as const,
                  automationId: input.automationId,
                  error: "target_chat_missing" as const,
                  ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
                } satisfies BotGroupAutomationCheckResult;
              }
              const group = rowToGroup(groupRow);
              const memberRows = yield* sql<MemberRow>`
              SELECT * FROM bot_group_members
              WHERE group_id = ${input.groupId}
                AND machine_id = ${machineId}
                AND bot_id = ${input.botId}
              LIMIT 1
            `;
              const memberRow = memberRows[0];
              const chatId = input.chatId ?? `${group.id}:${machineId}:${threadKey}:${input.botId}`;
              const home: BotChatTarget = {
                id: `group:${group.id}`,
                kind: "home",
                open: true,
                sessionId: chatId,
              };
              const member = memberRow === undefined ? undefined : rowToMember(memberRow);
              if (member === undefined) {
                const missing = routeAutomationTarget({
                  kind: "group-member",
                  chatId,
                  chats: [],
                  home,
                });
                return {
                  ok: false as const,
                  automationId: input.automationId,
                  error: missing.ok ? ("target_chat_missing" as const) : missing.error,
                  chatId,
                } satisfies BotGroupAutomationCheckResult;
              }
              const sessionId =
                input.sessionId ??
                (member.sessionId !== null && member.sessionId.length > 0
                  ? member.sessionId
                  : chatId);
              const target: BotChatTarget = {
                id: chatId,
                kind: "group-member",
                open: member.active,
                sessionId: member.active ? sessionId : null,
                title: group.name,
                memberActive: member.active,
              };
              const result = routeAutomationTarget({
                kind: "group-member",
                chatId,
                chats: [target],
                home,
              });
              if (result.ok) {
                return {
                  ok: true as const,
                  automationId: input.automationId,
                  chatId: result.chatId,
                  sessionId: result.sessionId,
                  destination: result.destination,
                } satisfies BotGroupAutomationCheckResult;
              }
              return {
                ok: false as const,
                automationId: input.automationId,
                error: result.error,
                ...(result.chatId === undefined ? {} : { chatId: result.chatId }),
              } satisfies BotGroupAutomationCheckResult;
            }),
          );
        },
      );

      return BotGroupService.of({
        createGroup,
        updateGroup,
        deleteGroup,
        listGroups,
        getGroup,
        addMember,
        removeMember,
        removeMemberWithStatus,
        listMembers,
        newThread,
        renameThread,
        deleteThread,
        listThreads,
        listThreadsPage,
        listMessages,
        listMessagesPage,
        getTurnState,
        sendMessage,
        stopGroupRun,
        recordBotReply,
        settleQuietBotTurn,
        drivePendingGroupTurns,
        checkGroupAutomationAllowed,
        listMemberRooms,
        readMemberRoom,
        postMemberRoom,
      });
    }),
  );
};

export const layer: Layer.Layer<BotGroupService, never, BotPersistence.BotDatabase> =
  layerWithOptions();
