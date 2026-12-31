// oxlint-disable effecttsgo/node-builtin-import -- randomUUID mints local entity ids; ids are not replay seeds or credentials.
import * as NodeCrypto from "node:crypto";

import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { isKnownTimeZone } from "../automations/scheduleParsing.ts";
import { releaseAllForBotWithSql } from "../control/ThreadControlStore.ts";
import { computeCanonicalPayloadDigest } from "../core/BotCoreTypes.ts";
import * as BotPersistence from "../persistence/BotDatabase.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { assertLocalHomeWriter, BotHomeWriteNotHomeError } from "./BotHomeWriterGuard.ts";
import {
  BotConflictError,
  BotDeleteBlockedError,
  type BotDeleteBlocker,
  BotIdempotencyConflictError,
  BotItemReassignmentRejectedError,
  BotItemVersionConflictError,
  BotNotFoundError,
  BotValidationError,
  allocateNextItemNumberWithSql,
  botItemRecordFromRow,
  enrichBotItemRowWithSql,
  enrichBotItemRowsWithSql,
  reassignItemWithSql,
  resolveItemByReferenceWithSql,
  listItemAssignmentEventsWithSql,
  type BotItemReassignOutcome,
  type BotItemRecord,
  type BotItemSqlRow,
  type ReassignItemWithSqlInput,
} from "../items/BotItemReassignment.ts";
import {
  BotModelPreferences,
  decodeBotModelPreferencesJson,
  decodeBotModelPreferencesJsonEffect,
  encodeBotModelPreferencesJson,
  encodeBotModelPreferencesJsonSync,
  hasBotModelPreferences,
  mergeBotModelPreferences,
} from "./BotModelPreferences.ts";

export const BOT_STATUSES = ["active", "paused", "archived"] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

export const CHAT_KINDS = ["home", "side", "automation", "external", "group"] as const;
export type ChatKind = (typeof CHAT_KINDS)[number];

export const CHAT_STATUSES = ["open", "archived", "closed"] as const;
export type ChatStatus = (typeof CHAT_STATUSES)[number];

export const ITEM_STATUSES = [
  "planned",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const ITEM_AUTHOR_KINDS = ["owner", "bot", "worker", "system"] as const;
export type ItemAuthorKind = (typeof ITEM_AUTHOR_KINDS)[number];

export const WAIT_STATUSES = ["active", "resolved", "cancelled", "expired"] as const;
export type WaitStatus = (typeof WAIT_STATUSES)[number];

export const AUTOMATION_STATUSES = ["active", "paused", "archived"] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number];

export type MemoryRevisionKind = "write" | "undo";

export class BotRepositoryStorageError extends Schema.TaggedError<BotRepositoryStorageError>()(
  "BotRepositoryStorageError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Bot repository storage operation ${this.operation} failed.`;
  }
}

export {
  BotConflictError,
  BotDeleteBlockedError,
  BotIdempotencyConflictError,
  BotItemReassignmentRejectedError,
  BotItemVersionConflictError,
  BotNotFoundError,
  BotValidationError,
} from "../items/BotItemReassignment.ts";
export type {
  BotDeleteBlocker,
  BotItemReassignOutcome,
  BotItemRecord,
} from "../items/BotItemReassignment.ts";

export class BotMemoryVersionConflictError extends Schema.TaggedError<BotMemoryVersionConflictError>()(
  "BotMemoryVersionConflictError",
  {
    botId: Schema.String,
    path: Schema.String,
    expectedVersion: Schema.Int,
    currentVersion: Schema.Int,
  },
) {
  override get message(): string {
    return `Bot ${this.botId} file ${this.path} expected base version ${this.expectedVersion}, but is at version ${this.currentVersion}.`;
  }
}

export class BotMemoryRevisionNotFoundError extends Schema.TaggedError<BotMemoryRevisionNotFoundError>()(
  "BotMemoryRevisionNotFoundError",
  {
    botId: Schema.String,
    revision: Schema.Int,
  },
) {
  override get message(): string {
    return `Bot ${this.botId} memory revision ${this.revision} was not found.`;
  }
}

export class BotInvalidTimeZoneError extends Schema.TaggedError<BotInvalidTimeZoneError>()(
  "BotInvalidTimeZoneError",
  {
    timeZone: Schema.String,
  },
) {
  override get message(): string {
    return `Unknown time zone ${JSON.stringify(this.timeZone)}; use an IANA name like America/New_York.`;
  }
}

export const BotRepositoryDomainError = Schema.Union([
  BotNotFoundError,
  BotConflictError,
  BotIdempotencyConflictError,
  BotValidationError,
  BotMemoryVersionConflictError,
  BotMemoryRevisionNotFoundError,
  BotItemVersionConflictError,
  BotItemReassignmentRejectedError,
  BotDeleteBlockedError,
  BotInvalidTimeZoneError,
  BotHomeWriteNotHomeError,
]);
export type BotRepositoryDomainError = typeof BotRepositoryDomainError.Type;

export const isBotRepositoryDomainError = Schema.is(BotRepositoryDomainError);

export type BotRepositoryError = BotRepositoryDomainError | BotRepositoryStorageError;

export interface BotProjectBinding {
  readonly projectId: string;
  readonly workspaceRoot?: string | null;
  readonly isPrimary?: boolean;
}

export interface BotRecord {
  readonly botId: string;
  readonly name: string;
  readonly templateId: string | null;
  readonly status: BotStatus;
  readonly pausedAt: string | null;
  readonly activeEpoch: number;
  readonly defaultMachine: string | null;
  readonly projectBindings: ReadonlyArray<BotProjectBinding>;
  readonly modelPreferences: BotModelPreferences;
  readonly mascot: string | null;
  readonly folderId: string | null;
  readonly position: number | null;
  readonly pinned: boolean;
  readonly clientRequestId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotFolderRecord {
  readonly folderId: string;
  readonly name: string;
  readonly position: number;
  readonly collapsed: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertBotFolderInput {
  readonly folderId?: string | undefined;
  readonly name: string;
  readonly position?: number | undefined;
  readonly collapsed?: boolean | undefined;
}

export interface CreateBotInput {
  readonly clientRequestId?: string | undefined;
  readonly callerNamespace?: string | undefined;
  readonly operation?: string | undefined;
  readonly payloadDigest?: string | undefined;
  /** BotService completes `bot_requests` after initial files and schedules commit in the same transaction. */
  readonly deferRequestCompletion?: boolean | undefined;
  readonly botId?: string | undefined;
  readonly name: string;
  readonly templateId?: string | null | undefined;
  readonly projectBindings?: ReadonlyArray<BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly activeEpoch?: number | undefined;
  readonly mascot?: string | null | undefined;
  readonly modelPreferences?: BotModelPreferences | undefined;
}

export interface BotRequestRecord {
  readonly callerNamespace: string;
  readonly operation: string;
  readonly clientRequestId: string;
  readonly payloadDigest: string;
  readonly status: "in_progress" | "completed" | "failed";
  readonly resultKind: string | null;
  readonly resultId: string | null;
  readonly resultJson: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GetBotRequestInput {
  readonly callerNamespace: string;
  readonly operation: string;
  readonly clientRequestId: string;
}

export interface CompleteBotRequestInput extends GetBotRequestInput {
  readonly payloadDigest: string;
  readonly botId: string;
  readonly homeChatId: string;
}

export interface UpdateBotPatch {
  readonly name?: string | undefined;
  readonly templateId?: string | null | undefined;
  readonly projectBindings?: ReadonlyArray<BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly modelPreferences?: BotModelPreferences | undefined;
  readonly activeEpoch?: number | undefined;
  readonly status?: BotStatus | undefined;
  readonly folderId?: string | null | undefined;
  readonly position?: number | null | undefined;
  readonly pinned?: boolean | undefined;
}

export interface UpdateBotInput extends UpdateBotPatch {
  readonly botId: string;
}

export interface ChatRecord {
  readonly chatId: string;
  readonly botId: string;
  readonly kind: ChatKind;
  readonly title: string | null;
  readonly status: ChatStatus;
  readonly parentChatId: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdEpoch: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly closedAt: string | null;
}

export interface CreateChatInput {
  readonly botId: string;
  readonly kind: ChatKind;
  readonly chatId?: string | undefined;
  readonly title?: string | null | undefined;
  readonly parentChatId?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly createdEpoch?: number | undefined;
}

export interface ResetHomeChatInput {
  readonly botId: string;
  readonly chatId?: string | undefined;
  readonly title?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface ResetHomeChatResult {
  readonly archivedChat: ChatRecord | null;
  readonly homeChat: ChatRecord;
}

export interface ListChatsOptions {
  readonly kind?: ChatKind | undefined;
  readonly status?: ChatStatus | undefined;
}

export interface HomeFileReadResult {
  readonly botId: string;
  readonly path: string;
  readonly revision: number;
  readonly content: string | null;
  readonly updatedAt: string | null;
}

export interface WriteHomeFileInput {
  readonly botId: string;
  readonly path: string;
  readonly content: string;
  readonly baseVersion?: number | undefined;
  readonly clientRequestId?: string | undefined;
}

export interface WriteHomeFileResult {
  readonly botId: string;
  readonly path: string;
  readonly revision: number;
  readonly content: string;
  readonly createdAt: string;
  readonly replayed: boolean;
}

export interface WriteHomeFilesAtomicInput {
  readonly botId: string;
  readonly writes: ReadonlyArray<{
    readonly path: string;
    readonly content: string;
    readonly baseVersion: number;
    readonly clientRequestId?: string | undefined;
  }>;
}

export interface MemoryRevisionRecord {
  readonly botId: string;
  readonly revision: number;
  readonly path: string;
  readonly content: string;
  readonly digest: string;
  readonly clientRequestId: string | null;
  readonly kind: MemoryRevisionKind;
  readonly revertedFromRevision: number | null;
  readonly createdAt: string;
}

export interface ListMemoryRevisionsOptions {
  readonly path?: string | undefined;
}

export interface UndoMemoryRevisionInput {
  readonly botId: string;
  readonly revision: number;
  readonly clientRequestId?: string | undefined;
}

export interface UndoMemoryRevisionResult {
  readonly botId: string;
  readonly path: string;
  readonly revision: number;
  readonly content: string;
  readonly revertedFromRevision: number;
  readonly createdAt: string;
  readonly replayed: boolean;
}

export type ItemRecord = BotItemRecord;

export interface CreateItemInput {
  readonly botId: string;
  readonly chatId?: string | null | undefined;
  readonly itemId?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly doneMeans?: string | null | undefined;
  readonly status?: ItemStatus | undefined;
  readonly snoozedUntil?: string | null | undefined;
}

export interface ListItemsOptions {
  readonly status?: ItemStatus | undefined;
}

export type BotItemReferenceInput =
  | { readonly itemId: string }
  | { readonly botId: string; readonly number: number };

export interface UpdateItemInput {
  readonly itemId: string;
  readonly expectedVersion?: number | undefined;
  readonly title?: string | undefined;
  readonly description?: string | null | undefined;
  readonly doneMeans?: string | null | undefined;
  readonly status?: ItemStatus | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly closeNote?: string | null | undefined;
}

export interface ItemCommentRecord {
  readonly commentId: string;
  readonly itemId: string;
  readonly clientRequestId: string | null;
  readonly authorKind: ItemAuthorKind;
  readonly authorId: string | null;
  readonly body: string;
  readonly createdAt: string;
}

export interface AddItemCommentInput {
  readonly itemId: string;
  readonly commentId?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly authorKind: ItemAuthorKind;
  readonly authorId?: string | null | undefined;
  readonly body: string;
  /**
   * Whether the comment counts as new activity on the item. A late report kept only as history on
   * an archived item or a thread someone else now owns must not make it look freshly worked on.
   */
  readonly touchActivity?: boolean | undefined;
}

export interface ItemLinkRecord {
  readonly itemId: string;
  readonly kind: string;
  readonly ref: string;
  readonly label: string | null;
  readonly createdAt: string;
}

export interface LinkItemResourceInput {
  readonly itemId: string;
  readonly kind: string;
  readonly ref: string;
  readonly label?: string | null | undefined;
}

export interface WaitRecord {
  readonly waitId: string;
  readonly botId: string;
  readonly chatId: string | null;
  readonly itemId: string | null;
  readonly kind: string;
  readonly reason: string;
  readonly status: WaitStatus;
  readonly dueAt: string | null;
  readonly resolution: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly resolvedAt: string | null;
}

export interface UpsertWaitInput {
  readonly waitId?: string | undefined;
  readonly botId: string;
  readonly chatId?: string | null | undefined;
  readonly itemId?: string | null | undefined;
  readonly kind?: string | undefined;
  readonly reason: string;
  readonly status?: WaitStatus | undefined;
  readonly dueAt?: string | null | undefined;
  readonly resolution?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface ListActiveWaitsFilter {
  readonly botId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly chatId?: string | undefined;
}

export interface ResolveWaitInput {
  readonly waitId: string;
  readonly status?: Exclude<WaitStatus, "active"> | undefined;
  readonly resolution?: string | null | undefined;
}

export interface AutomationRecord {
  readonly automationId: string;
  readonly botId: string;
  readonly chatId: string | null;
  readonly kind: string;
  readonly name: string;
  readonly description: string | null;
  readonly schedule: string | null;
  readonly timeZone: string;
  readonly enabled: boolean;
  readonly status: AutomationStatus;
  readonly eventSource: string | null;
  readonly eventName: string | null;
  readonly config: Readonly<Record<string, unknown>>;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertAutomationInput {
  readonly automationId?: string | undefined;
  readonly botId: string;
  readonly chatId?: string | null | undefined;
  readonly kind?: string | undefined;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly schedule?: string | null | undefined;
  readonly timeZone: string;
  readonly enabled?: boolean | undefined;
  readonly status?: AutomationStatus | undefined;
  readonly eventSource?: string | null | undefined;
  readonly eventName?: string | null | undefined;
  readonly config?: Readonly<Record<string, unknown>> | undefined;
  readonly nextRunAt?: string | null | undefined;
  readonly lastRunAt?: string | null | undefined;
}

export interface CustomTemplateRecord {
  readonly templateId: string;
  readonly name: string;
  readonly description: string | null;
  readonly category: string | null;
  readonly mascot: string | null;
  readonly template: unknown;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaveCustomTemplateInput {
  readonly templateId?: string | undefined;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly template: unknown;
}

export interface CoordinatorStateSnapshot {
  readonly raw: Readonly<Record<string, unknown>>;
  readonly botId: string;
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly status: string;
  readonly pendingSwitchId: string | null;
  readonly homeSnapshotVersion: number | null;
  readonly activeSwitchId: string | null;
  readonly homeMachineId: string | null;
  readonly updatedAt: string | null;
}

export interface UpsertCoordinatorStateSnapshotInput {
  readonly botId: string;
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly switchId: string;
  readonly homeSnapshotVersion: number;
  readonly homeMachineId: string | null;
  readonly updatedAt: string;
}

export interface MarkCoordinatorStateActiveInput {
  readonly botId: string;
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly switchId: string;
  readonly homeSnapshotVersion: number;
  readonly homeMachineId: string | null;
  readonly updatedAt: string;
}

export interface MarkCoordinatorStateRevokedInput {
  readonly botId: string;
  readonly machineId: string;
  readonly supersededByEpoch: number;
  readonly updatedAt: string;
}

export interface UpdateCoordinatorHomeMachineInput {
  readonly botId: string;
  readonly homeMachineId: string;
  readonly updatedAt: string;
}

export interface InsertCoordinatorStateSnapshotInput {
  readonly botId: string;
  readonly activeMachineId: string;
  readonly activeEpoch: number;
  readonly status: string;
  readonly activeSwitchId: string;
  readonly pendingSwitchId: string | null;
  readonly homeMachineId: string | null;
  readonly updatedAt: string;
}

export interface BotSnapshotStatus {
  readonly botId: string;
  readonly status: string | null;
  readonly pausedAt: string | null;
}

export interface UpsertBotSnapshotInput {
  readonly botId: string;
  readonly name: string;
  readonly nowIso: string;
  readonly templateId: string | null;
  readonly mascot: string | null;
  readonly defaultMachine: string;
  readonly projectBindingsJson: string;
  readonly modelPreferences?: BotModelPreferences | undefined;
  readonly activeEpoch: number;
  readonly status?: string | undefined;
  readonly pausedAt?: string | null | undefined;
  readonly homeVersion: number;
  readonly kickoffStatus?: string | null | undefined;
}

export interface InsertBotPlaceholderInput {
  readonly botId: string;
  readonly activeEpoch: number;
  readonly nowIso: string;
}

export interface UpdateBotStateEpochInput {
  readonly botId: string;
  readonly activeEpoch: number;
  readonly updatedAt: string;
}

export interface ChatSnapshotRecord {
  readonly chatId: string;
  readonly botId: string;
  readonly kind: string;
  readonly title: string | null;
  readonly status: string;
  readonly metadataJson: string;
}

export interface UpsertChatSnapshotInput {
  readonly chatId: string;
  readonly botId: string;
  readonly kind: string;
  readonly title: string | null;
  readonly status: string;
  readonly parentChatId: string | null;
  readonly metadataJson: string;
  readonly createdEpoch: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly closedAt: string | null;
}

export interface ArchiveChatSnapshotInput {
  readonly chatId: string;
  readonly updatedAt: string;
  readonly includeArchivedAt?: boolean | undefined;
}

export interface CloseChatSnapshotInput {
  readonly chatId: string;
  readonly closedAt: string;
  readonly updatedAt: string;
}

export interface EnsureHomeChatSnapshotInput {
  readonly botId: string;
  readonly homeChatId?: string | undefined;
  readonly expectedNewEpoch: number;
  readonly nowIso: string;
}

export interface InsertChatSnapshotInput {
  readonly chatId: string;
  readonly botId: string;
  readonly kind: string;
  readonly title: string | null;
  readonly metadataJson: string;
  readonly createdEpoch: number;
  readonly nowIso: string;
}

export interface UpdateChatSnapshotDetailsInput {
  readonly chatId: string;
  readonly botId: string;
  readonly title: string | null;
  readonly metadataJson: string;
  readonly updatedAt: string;
}

export interface ReadyChatBindingSnapshot {
  readonly generation: number;
  readonly threadId: string;
}

export interface LatestChatBindingSnapshot {
  readonly generation: number;
  readonly environmentId: string;
  readonly threadId: string;
  readonly status: string;
  readonly isCurrent: boolean;
}

export interface UpsertChatBindingSnapshotInput {
  readonly chatId: string;
  readonly generation: number;
  readonly botId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly status: string;
  readonly operationId?: string | null | undefined;
  readonly isCurrent: boolean;
  readonly failureJson?: string | null | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ThreadSessionBindingSnapshot {
  readonly sessionId: string;
  readonly bindingId: string;
  readonly providerInstanceId: string;
  readonly providerSessionId: string;
  readonly roleKind: string;
  readonly status: string;
}

export interface ReadinessSessionBindingSnapshotInput {
  readonly botId: string;
  readonly sessionId: string;
  readonly nowIso: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly providerInstanceId: string;
  readonly expectedNewEpoch: number;
  readonly bindingId: string;
}

export interface UpsertSessionBindingSnapshotInput {
  readonly botId: string;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly providerInstanceId: string;
  readonly providerSessionId: string;
  readonly epoch: number;
  readonly bindingId: string;
  readonly botEpoch: number;
  readonly roleKind: string;
  readonly controlVersion: number;
  readonly status: string;
  readonly revokedAt: string | null;
  readonly updatedAt: string;
}

export interface HomeFileSnapshotRecord {
  readonly content: string;
  readonly revision: number;
}

export interface UpsertHomeFileSnapshotInput {
  readonly botId: string;
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly minimumRevision: number;
  readonly nowIso: string;
}

export interface UpsertHomeSnapshotFileInput {
  readonly botId: string;
  readonly path: string;
  readonly revision: number;
  readonly sha256: string;
  readonly bytes: number;
  readonly updatedAt: string;
}

export interface DeleteHomeFileSnapshotInput {
  readonly botId: string;
  readonly path: string;
}

export class BotRepository extends Context.Service<
  BotRepository,
  {
    readonly createBot: (input: CreateBotInput) => Effect.Effect<BotRecord, BotRepositoryError>;
    readonly transaction: <A, E, R>(
      operation: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | BotRepositoryError, R>;
    readonly getBotRequest: (
      input: GetBotRequestInput,
    ) => Effect.Effect<BotRequestRecord | null, BotRepositoryError>;
    readonly completeBotRequest: (
      input: CompleteBotRequestInput,
    ) => Effect.Effect<void, BotRepositoryError>;
    readonly getBot: (botId: string) => Effect.Effect<BotRecord, BotRepositoryError>;
    readonly listBots: () => Effect.Effect<ReadonlyArray<BotRecord>, BotRepositoryError>;
    readonly updateBot: (input: UpdateBotInput) => Effect.Effect<BotRecord, BotRepositoryError>;
    readonly pauseBot: (botId: string) => Effect.Effect<BotRecord, BotRepositoryError>;
    readonly deleteBot: (botId: string) => Effect.Effect<boolean, BotRepositoryError>;
    readonly listFolders: () => Effect.Effect<ReadonlyArray<BotFolderRecord>, BotRepositoryError>;
    readonly upsertFolder: (
      input: UpsertBotFolderInput,
    ) => Effect.Effect<BotFolderRecord, BotRepositoryError>;
    readonly deleteFolder: (folderId: string) => Effect.Effect<boolean, BotRepositoryError>;

    readonly createChat: (input: CreateChatInput) => Effect.Effect<ChatRecord, BotRepositoryError>;
    readonly getHomeChat: (botId: string) => Effect.Effect<ChatRecord, BotRepositoryError>;
    readonly resetHomeChat: (
      input: string | ResetHomeChatInput,
    ) => Effect.Effect<ResetHomeChatResult, BotRepositoryError>;
    readonly listChats: (
      botId: string,
      options?: ListChatsOptions,
    ) => Effect.Effect<ReadonlyArray<ChatRecord>, BotRepositoryError>;
    readonly closeChat: (chatId: string) => Effect.Effect<ChatRecord, BotRepositoryError>;

    readonly writeHomeFile: (
      input: WriteHomeFileInput,
    ) => Effect.Effect<WriteHomeFileResult, BotRepositoryError>;
    /**
     * Writes several Home files in one transaction: a version conflict on any file leaves every
     * file untouched, so a multi-file memory edit is all-or-nothing.
     */
    readonly writeHomeFilesAtomic: (
      input: WriteHomeFilesAtomicInput,
    ) => Effect.Effect<ReadonlyArray<WriteHomeFileResult>, BotRepositoryError>;
    readonly readHomeFile: (
      botId: string,
      path: string,
    ) => Effect.Effect<HomeFileReadResult, BotRepositoryError>;
    readonly listMemoryRevisions: (
      botId: string,
      options?: ListMemoryRevisionsOptions,
    ) => Effect.Effect<ReadonlyArray<MemoryRevisionRecord>, BotRepositoryError>;
    readonly undoMemoryRevision: (
      input: UndoMemoryRevisionInput,
    ) => Effect.Effect<UndoMemoryRevisionResult, BotRepositoryError>;

    readonly createItem: (input: CreateItemInput) => Effect.Effect<ItemRecord, BotRepositoryError>;
    readonly getItem: (itemId: string) => Effect.Effect<ItemRecord, BotRepositoryError>;
    readonly getItemByReference: (input: BotItemReferenceInput) => Effect.Effect<
      {
        readonly item: ItemRecord;
        readonly movedFrom: {
          readonly botId: string;
          readonly botName?: string | null;
          readonly number: number;
        } | null;
        readonly assignmentEvents: ReadonlyArray<
          import("@t3tools/contracts/bots").BotItemAssignmentEvent
        >;
      },
      BotRepositoryError
    >;
    readonly reassignItem: (
      input: ReassignItemWithSqlInput,
    ) => Effect.Effect<BotItemReassignOutcome, BotRepositoryError>;
    readonly listItems: (
      botId: string,
      options?: ListItemsOptions,
    ) => Effect.Effect<ReadonlyArray<ItemRecord>, BotRepositoryError>;
    readonly updateItem: (input: UpdateItemInput) => Effect.Effect<ItemRecord, BotRepositoryError>;
    readonly addItemComment: (
      input: AddItemCommentInput,
    ) => Effect.Effect<ItemCommentRecord, BotRepositoryError>;
    readonly listItemComments: (
      itemId: string,
    ) => Effect.Effect<ReadonlyArray<ItemCommentRecord>, BotRepositoryError>;
    readonly linkItemResource: (
      input: LinkItemResourceInput,
    ) => Effect.Effect<ItemLinkRecord, BotRepositoryError>;
    readonly listItemLinks: (
      itemId: string,
    ) => Effect.Effect<ReadonlyArray<ItemLinkRecord>, BotRepositoryError>;

    readonly upsertWait: (input: UpsertWaitInput) => Effect.Effect<WaitRecord, BotRepositoryError>;
    readonly getWait: (waitId: string) => Effect.Effect<WaitRecord, BotRepositoryError>;
    readonly listActiveWaits: (
      filter?: ListActiveWaitsFilter,
    ) => Effect.Effect<ReadonlyArray<WaitRecord>, BotRepositoryError>;
    readonly resolveWait: (
      input: string | ResolveWaitInput,
    ) => Effect.Effect<WaitRecord, BotRepositoryError>;

    readonly upsertAutomation: (
      input: UpsertAutomationInput,
    ) => Effect.Effect<AutomationRecord, BotRepositoryError>;
    readonly listAutomations: (
      botId: string,
    ) => Effect.Effect<ReadonlyArray<AutomationRecord>, BotRepositoryError>;

    readonly saveCustomTemplate: (
      input: SaveCustomTemplateInput,
    ) => Effect.Effect<CustomTemplateRecord, BotRepositoryError>;
    readonly listCustomTemplates: () => Effect.Effect<
      ReadonlyArray<CustomTemplateRecord>,
      BotRepositoryError
    >;
    readonly deleteCustomTemplate: (
      templateId: string,
    ) => Effect.Effect<boolean, BotRepositoryError>;

    readonly readCoordinatorStateSnapshot: (
      botId: string,
    ) => Effect.Effect<CoordinatorStateSnapshot | null, BotRepositoryError>;
    readonly upsertCoordinatorStateSnapshot: (
      input: UpsertCoordinatorStateSnapshotInput,
    ) => Effect.Effect<void, BotRepositoryError>;
    readonly deleteCoordinatorStateSnapshot: (
      botId: string,
    ) => Effect.Effect<void, BotRepositoryError>;

    readonly readBotSnapshotStatus: (
      botId: string,
    ) => Effect.Effect<BotSnapshotStatus | null, BotRepositoryError>;
    readonly upsertBotSnapshot: (
      input: UpsertBotSnapshotInput,
    ) => Effect.Effect<void, BotRepositoryError>;

    readonly readChatSnapshot: (
      chatId: string,
    ) => Effect.Effect<ChatSnapshotRecord | null, BotRepositoryError>;
    readonly upsertChatSnapshot: (
      input: UpsertChatSnapshotInput,
    ) => Effect.Effect<void, BotRepositoryError>;
    readonly archiveChatSnapshot: (
      input: ArchiveChatSnapshotInput,
    ) => Effect.Effect<void, BotRepositoryError>;
    readonly closeChatSnapshot: (
      input: CloseChatSnapshotInput,
    ) => Effect.Effect<void, BotRepositoryError>;

    readonly upsertChatBindingSnapshot: (
      input: UpsertChatBindingSnapshotInput,
    ) => Effect.Effect<void, BotRepositoryError>;
    readonly upsertSessionBindingSnapshot: (
      input: UpsertSessionBindingSnapshotInput,
    ) => Effect.Effect<void, BotRepositoryError>;

    readonly deleteHomeFileSnapshot: (
      input: DeleteHomeFileSnapshotInput,
    ) => Effect.Effect<void, BotRepositoryError>;
    readonly upsertHomeFileSnapshot: (
      input: UpsertHomeFileSnapshotInput,
    ) => Effect.Effect<number, BotRepositoryError>;
    readonly upsertHomeSnapshotFile: (
      input: UpsertHomeSnapshotFileInput,
    ) => Effect.Effect<void, BotRepositoryError>;
  }
>()("t3/bots/store/BotRepository") {}

const optionalTrimmed = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const serializeJson = (value: unknown): string | null => {
  try {
    return JSON.stringify(value) ?? null;
  } catch {
    return null;
  }
};

const parseJsonObject = (value: string): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const parseTemplateJson = (value: string): unknown => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

const parseProjectBindings = (value: string): ReadonlyArray<BotProjectBinding> => {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as ReadonlyArray<BotProjectBinding>) : [];
  } catch {
    return [];
  }
};

const newId = (prefix: string): string => `${prefix}-${NodeCrypto.randomUUID()}`;

const toBotStatus = (value: string): BotStatus =>
  (BOT_STATUSES as ReadonlyArray<string>).includes(value) ? (value as BotStatus) : "active";
const toChatKind = (value: string): ChatKind =>
  (CHAT_KINDS as ReadonlyArray<string>).includes(value) ? (value as ChatKind) : "side";
const toChatStatus = (value: string): ChatStatus =>
  (CHAT_STATUSES as ReadonlyArray<string>).includes(value) ? (value as ChatStatus) : "open";
const toItemStatus = (value: string): ItemStatus =>
  (ITEM_STATUSES as ReadonlyArray<string>).includes(value) ? (value as ItemStatus) : "planned";
const toAuthorKind = (value: string): ItemAuthorKind =>
  (ITEM_AUTHOR_KINDS as ReadonlyArray<string>).includes(value)
    ? (value as ItemAuthorKind)
    : "system";
const toWaitStatus = (value: string): WaitStatus =>
  (WAIT_STATUSES as ReadonlyArray<string>).includes(value) ? (value as WaitStatus) : "active";
const toRevisionKind = (value: string): MemoryRevisionKind => (value === "undo" ? "undo" : "write");
const toAutomationStatus = (value: string): AutomationStatus =>
  (AUTOMATION_STATUSES as ReadonlyArray<string>).includes(value)
    ? (value as AutomationStatus)
    : "active";

const isItemTerminal = (status: ItemStatus): boolean => status === "done" || status === "canceled";
const isWaitTerminal = (status: WaitStatus): boolean => status !== "active";

interface BotRequestRow {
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

interface BotRow {
  readonly bot_id: string;
  readonly name: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly active_epoch: number;
  readonly client_request_id: string | null;
  readonly create_request_json: string | null;
  readonly template_id: string | null;
  readonly status: string;
  readonly paused_at: string | null;
  readonly default_machine: string | null;
  readonly project_bindings_json: string;
  readonly model_preferences_json?: string | null;
  readonly mascot: string | null;
  readonly folder_id?: string | null;
  readonly position?: number | null;
  readonly pinned?: number;
  readonly lifecycle_version?: number | null;
}

interface BotFolderRow {
  readonly folder_id: string;
  readonly name: string;
  readonly position: number;
  readonly collapsed: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ChatRow {
  readonly chat_id: string;
  readonly bot_id: string;
  readonly kind: string;
  readonly title: string | null;
  readonly status: string;
  readonly parent_chat_id: string | null;
  readonly metadata_json: string;
  readonly created_epoch: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
  readonly closed_at: string | null;
}

interface HomeFileRow {
  readonly content: string;
  readonly revision: number;
  readonly updated_at: string;
}

interface MemoryRevisionRow {
  readonly bot_id: string;
  readonly revision: number;
  readonly content: string;
  readonly created_at: string;
  readonly path: string;
  readonly digest: string;
  readonly client_request_id: string | null;
  readonly kind: string;
  readonly reverted_from_revision: number | null;
}

type ItemRow = BotItemSqlRow;

interface ItemCommentRow {
  readonly comment_id: string;
  readonly item_id: string;
  readonly client_request_id: string | null;
  readonly author_kind: string;
  readonly author_id: string | null;
  readonly body: string;
  readonly created_at: string;
}

interface ItemLinkRow {
  readonly item_id: string;
  readonly kind: string;
  readonly ref: string;
  readonly label: string | null;
  readonly created_at: string;
}

interface WaitRow {
  readonly wait_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly item_id: string | null;
  readonly kind: string;
  readonly reason: string;
  readonly status: string;
  readonly due_at: string | null;
  readonly resolution: string | null;
  readonly metadata_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly resolved_at: string | null;
}

interface AutomationRow {
  readonly automation_id: string;
  readonly bot_id: string;
  readonly chat_id: string | null;
  readonly kind: string;
  readonly name: string;
  readonly description: string | null;
  readonly schedule: string | null;
  readonly time_zone: string;
  readonly enabled: number;
  readonly status: string;
  readonly event_source: string | null;
  readonly event_name: string | null;
  readonly config_json: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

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

const parseStoredBotModelPreferences = (
  raw: string | null | undefined,
): Effect.Effect<BotModelPreferences, BotRepositoryStorageError> => {
  if (raw === null || raw === undefined || raw.length === 0) return Effect.succeed({});
  return decodeBotModelPreferencesJsonEffect(raw).pipe(
    Effect.mapError(
      (cause) =>
        new BotRepositoryStorageError({
          operation: "decodeBotModelPreferences",
          cause,
        }),
    ),
  );
};

const decodeBotModelPreferences = Schema.decodeUnknownEffect(BotModelPreferences);

const decodeBotModelPreferencesInput = (
  value: unknown,
): Effect.Effect<BotModelPreferences, BotValidationError> =>
  decodeBotModelPreferences(value).pipe(
    Effect.mapError(
      (cause) =>
        new BotValidationError({
          field: "modelPreferences",
          reason: "must contain valid model selections",
          cause,
        }),
    ),
  );

const encodeBotModelPreferencesInput = (
  value: BotModelPreferences,
): Effect.Effect<string, BotValidationError> =>
  encodeBotModelPreferencesJson(value).pipe(
    Effect.mapError(
      (cause) =>
        new BotValidationError({
          field: "modelPreferences",
          reason: "must contain valid model selections",
          cause,
        }),
    ),
  );

const toBotRecord = (row: BotRow): Effect.Effect<BotRecord, BotRepositoryStorageError> =>
  parseStoredBotModelPreferences(row.model_preferences_json).pipe(
    Effect.map((modelPreferences): BotRecord => ({
      botId: row.bot_id,
      name: row.name,
      templateId: row.template_id,
      status: toBotStatus(row.status),
      pausedAt: row.paused_at,
      activeEpoch: Number(row.active_epoch),
      defaultMachine: row.default_machine,
      projectBindings: parseProjectBindings(row.project_bindings_json),
      modelPreferences,
      mascot: row.mascot,
      folderId: row.folder_id ?? null,
      position: row.position === undefined || row.position === null ? null : Number(row.position),
      pinned: Number(row.pinned ?? 0) === 1,
      clientRequestId: row.client_request_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  );

const toBotFolderRecord = (row: BotFolderRow): BotFolderRecord => ({
  folderId: row.folder_id,
  name: row.name,
  position: Number(row.position),
  collapsed: Number(row.collapsed) === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toChatRecord = (row: ChatRow): ChatRecord => ({
  chatId: row.chat_id,
  botId: row.bot_id,
  kind: toChatKind(row.kind),
  title: row.title,
  status: toChatStatus(row.status),
  parentChatId: row.parent_chat_id,
  metadata: parseJsonObject(row.metadata_json),
  createdEpoch: Number(row.created_epoch),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  archivedAt: row.archived_at,
  closedAt: row.closed_at,
});

const toMemoryRevisionRecord = (row: MemoryRevisionRow): MemoryRevisionRecord => ({
  botId: row.bot_id,
  revision: Number(row.revision),
  path: row.path,
  content: row.content,
  digest: row.digest,
  clientRequestId: row.client_request_id,
  kind: toRevisionKind(row.kind),
  revertedFromRevision:
    row.reverted_from_revision === null ? null : Number(row.reverted_from_revision),
  createdAt: row.created_at,
});

const toItemRecord = (row: ItemRow): ItemRecord => botItemRecordFromRow(row);

const toItemCommentRecord = (row: ItemCommentRow): ItemCommentRecord => ({
  commentId: row.comment_id,
  itemId: row.item_id,
  clientRequestId: row.client_request_id,
  authorKind: toAuthorKind(row.author_kind),
  authorId: row.author_id,
  body: row.body,
  createdAt: row.created_at,
});

const toItemLinkRecord = (row: ItemLinkRow): ItemLinkRecord => ({
  itemId: row.item_id,
  kind: row.kind,
  ref: row.ref,
  label: row.label,
  createdAt: row.created_at,
});

const toWaitRecord = (row: WaitRow): WaitRecord => ({
  waitId: row.wait_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  itemId: row.item_id,
  kind: row.kind,
  reason: row.reason,
  status: toWaitStatus(row.status),
  dueAt: row.due_at,
  resolution: row.resolution,
  metadata: parseJsonObject(row.metadata_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  resolvedAt: row.resolved_at,
});

const toAutomationRecord = (row: AutomationRow): AutomationRecord => ({
  automationId: row.automation_id,
  botId: row.bot_id,
  chatId: row.chat_id,
  kind: row.kind,
  name: row.name,
  description: row.description,
  schedule: row.schedule,
  timeZone: row.time_zone,
  enabled: Number(row.enabled) === 1,
  status: toAutomationStatus(row.status),
  eventSource: row.event_source,
  eventName: row.event_name,
  config: parseJsonObject(row.config_json),
  nextRunAt: row.next_run_at,
  lastRunAt: row.last_run_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toCustomTemplateRecord = (row: CustomTemplateRow): CustomTemplateRecord => ({
  templateId: row.template_id,
  name: row.name,
  description: row.description,
  category: row.category,
  mascot: row.mascot,
  template: parseTemplateJson(row.template_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toBotRequestRecord = (row: BotRequestRow): BotRequestRecord => ({
  callerNamespace: row.caller_namespace,
  operation: row.operation,
  clientRequestId: row.client_request_id,
  payloadDigest: row.payload_digest,
  status: row.status === "completed" || row.status === "failed" ? row.status : "in_progress",
  resultKind: row.result_kind,
  resultId: row.result_id,
  resultJson: row.result_json,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const parseBotRequestResult = (row: BotRequestRow): Record<string, unknown> | null => {
  if (row.result_json === null) return null;
  try {
    const parsed: unknown = JSON.parse(row.result_json);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const botRequestResultBotId = (row: BotRequestRow): string | null => {
  if (row.result_id !== null && row.result_id.length > 0) return row.result_id;
  const parsed = parseBotRequestResult(row);
  return typeof parsed?.botId === "string" && parsed.botId.length > 0 ? parsed.botId : null;
};

// Row loaders run inside the calling method's transaction span.
const requireBotRow = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, botId: string) {
  const rows = yield* sql<BotRow>`
    SELECT *
    FROM bots
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) return yield* new BotNotFoundError({ entity: "bot", id: botId });
  return row;
});

const requireChatRow = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, chatId: string) {
  const rows = yield* sql<ChatRow>`
    SELECT *
    FROM chats
    WHERE chat_id = ${chatId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) return yield* new BotNotFoundError({ entity: "chat", id: chatId });
  return row;
});

const requireItemRow = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, itemId: string) {
  const rows = yield* sql<ItemRow>`
    SELECT *
    FROM items
    WHERE item_id = ${itemId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) return yield* new BotNotFoundError({ entity: "item", id: itemId });
  return row;
});

const requireWaitRow = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, waitId: string) {
  const rows = yield* sql<WaitRow>`
    SELECT *
    FROM waits
    WHERE wait_id = ${waitId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) return yield* new BotNotFoundError({ entity: "wait", id: waitId });
  return row;
});

const normalizeProjectBindings = Effect.fn("BotRepository.normalizeProjectBindings")(function* (
  bindings: ReadonlyArray<BotProjectBinding> | undefined,
) {
  const normalized: Array<BotProjectBinding> = [];
  for (const binding of bindings ?? []) {
    const projectId = binding.projectId.trim();
    if (projectId.length === 0) {
      return yield* new BotValidationError({
        field: "projectBindings",
        reason: "projectId must not be empty",
      });
    }
    normalized.push({
      projectId,
      workspaceRoot: optionalTrimmed(binding.workspaceRoot),
      isPrimary: binding.isPrimary ?? false,
    });
  }
  return normalized;
});

const isBotRepositoryStorageError = Schema.is(BotRepositoryStorageError);
const isBotRepositoryError = (cause: unknown): cause is BotRepositoryError =>
  isBotRepositoryDomainError(cause) || isBotRepositoryStorageError(cause);

export const removeBotWebhookSecrets = Effect.fn("BotRepository.removeBotWebhookSecrets")(
  function* (secretRefs: ReadonlyArray<string>, context: Readonly<Record<string, unknown>>) {
    if (secretRefs.length === 0) return;
    const secretStore = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
    if (Option.isNone(secretStore)) {
      yield* Effect.logWarning(
        "Bot webhook secret files were not removed because no server secret store is available",
        { ...context, secretRefs },
      );
      return;
    }
    for (const secretRef of secretRefs) {
      yield* secretStore.value.remove(secretRef).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to remove an orphaned bot webhook secret file", {
            ...context,
            secretRef,
            cause,
          }),
        ),
      );
    }
  },
);

const runTransaction = Effect.fn("BotRepository.transaction")(function* <A, E>(
  database: BotPersistence.BotDatabase["Service"],
  operation: string,
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
): Effect.fn.Return<A, BotRepositoryError> {
  return yield* database
    .transaction(effect)
    .pipe(
      Effect.mapError((cause) =>
        isBotRepositoryError(cause) ? cause : new BotRepositoryStorageError({ operation, cause }),
      ),
    );
});

const tableExistsWithSql = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ${table} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

const tableHasColumnWithSql = (sql: SqlClient.SqlClient, table: string, column: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table}) WHERE name = ${column} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

const tableColumnsWithSql = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${table})
  `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.name))));

const appendBotChangeWithSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  change: {
    readonly resourceKind: string;
    readonly resourceId: string;
    readonly botId: string | null;
    readonly version: number;
    readonly deleted: boolean;
  },
) {
  if (!(yield* tableExistsWithSql(sql, "bot_changes"))) return;
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO bot_changes (
      resource_kind, resource_id, bot_id, version, deleted, created_at
    ) VALUES (
      ${change.resourceKind},
      ${change.resourceId},
      ${change.botId},
      ${change.version},
      ${change.deleted ? 1 : 0},
      ${createdAt}
    )
  `;
});

export interface BotSnapshotPlane {
  readonly readCoordinatorState: (
    botId: string,
  ) => Effect.Effect<CoordinatorStateSnapshot | null, SqlError.SqlError>;
  readonly upsertCoordinatorStateRecovering: (
    input: UpsertCoordinatorStateSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly markCoordinatorStateActive: (
    input: MarkCoordinatorStateActiveInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly markCoordinatorStateRevoked: (
    input: MarkCoordinatorStateRevokedInput,
  ) => Effect.Effect<boolean, SqlError.SqlError>;
  readonly deleteCoordinatorState: (botId: string) => Effect.Effect<void, SqlError.SqlError>;
  readonly replaceCoordinatorStateRow: (
    botId: string,
    rawRow: Readonly<Record<string, unknown>> | null,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly updateCoordinatorHomeMachineId: (
    input: UpdateCoordinatorHomeMachineInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly insertCoordinatorStateIfAbsent: (
    columns: ReadonlySet<string>,
    input: InsertCoordinatorStateSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;

  readonly readBotState: (
    botId: string,
  ) => Effect.Effect<BotSnapshotStatus | null, SqlError.SqlError>;
  readonly upsertActivatedBotState: (
    columns: ReadonlySet<string>,
    input: UpsertBotSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly insertBotPlaceholderIfAbsent: (
    columns: ReadonlySet<string>,
    input: InsertBotPlaceholderInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly updateBotStateEpoch: (
    input: UpdateBotStateEpochInput,
  ) => Effect.Effect<void, SqlError.SqlError>;

  readonly readChatId: (chatId: string) => Effect.Effect<string | null, SqlError.SqlError>;
  readonly readChatOwnerBotId: (chatId: string) => Effect.Effect<string | null, SqlError.SqlError>;
  readonly findOpenHomeChatId: (botId: string) => Effect.Effect<string | null, SqlError.SqlError>;
  readonly readChatMetadataJson: (
    chatId: string,
  ) => Effect.Effect<string | null, SqlError.SqlError>;
  readonly readChatSnapshot: (
    chatId: string,
  ) => Effect.Effect<ChatSnapshotRecord | null, SqlError.SqlError>;
  readonly upsertChatSnapshot: (
    input: UpsertChatSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly insertChatSnapshot: (
    input: InsertChatSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly updateChatSnapshotDetails: (
    input: UpdateChatSnapshotDetailsInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly archiveChatSnapshot: (
    input: ArchiveChatSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly closeChatSnapshot: (
    input: CloseChatSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly ensureHomeChatSnapshot: (
    columns: ReadonlySet<string>,
    input: EnsureHomeChatSnapshotInput,
  ) => Effect.Effect<string, SqlError.SqlError>;

  readonly readReadyChatBinding: (input: {
    readonly chatId: string;
    readonly botId: string;
    readonly environmentId: string;
  }) => Effect.Effect<ReadyChatBindingSnapshot | null, SqlError.SqlError>;
  readonly closeReadyChatBindings: (input: {
    readonly botId: string;
    readonly environmentId?: string | undefined;
    readonly updatedAt: string;
  }) => Effect.Effect<void, SqlError.SqlError>;
  readonly readLatestChatBinding: (input: {
    readonly chatId: string;
    readonly botId: string;
  }) => Effect.Effect<LatestChatBindingSnapshot | null, SqlError.SqlError>;
  readonly supersedeChatBinding: (input: {
    readonly chatId: string;
    readonly botId: string;
    readonly generation: number;
    readonly updatedAt: string;
  }) => Effect.Effect<void, SqlError.SqlError>;
  readonly hasReadyChatBinding: (input: {
    readonly botId: string;
    readonly threadId: string;
    readonly environmentId: string;
  }) => Effect.Effect<boolean, SqlError.SqlError>;
  readonly upsertChatBindingSnapshot: (
    input: UpsertChatBindingSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;

  readonly revokeConversationSessionBindings: (input: {
    readonly botId: string;
    readonly environmentId?: string | undefined;
    readonly belowEpoch: number;
    readonly updatedAt: string;
  }) => Effect.Effect<void, SqlError.SqlError>;
  readonly revokeEpochSessionBindings: (input: {
    readonly botId: string;
    readonly environmentId: string;
    readonly expectedEpoch: number;
    readonly updatedAt: string;
  }) => Effect.Effect<void, SqlError.SqlError>;
  readonly revokeThreadSessionBindings: (input: {
    readonly botId: string;
    readonly environmentId: string;
    readonly threadId: string;
    readonly updatedAt: string;
    readonly excludeSessionId?: string | undefined;
  }) => Effect.Effect<void, SqlError.SqlError>;
  readonly countActiveSessionBindings: (input: {
    readonly botId: string;
    readonly environmentId: string;
    readonly botEpoch: number;
    readonly requireRevokedAtNull: boolean;
  }) => Effect.Effect<number, SqlError.SqlError>;
  readonly listThreadSessionBindings: (input: {
    readonly botId: string;
    readonly environmentId: string;
    readonly threadId: string;
  }) => Effect.Effect<ReadonlyArray<ThreadSessionBindingSnapshot>, SqlError.SqlError>;
  readonly reactivateWorkSessionBinding: (input: {
    readonly botId: string;
    readonly sessionId: string;
    readonly bindingId: string;
    readonly controlVersion: number;
    readonly epoch: number;
    readonly updatedAt: string;
  }) => Effect.Effect<void, SqlError.SqlError>;
  readonly replaceReadinessSessionBinding: (
    columns: ReadonlySet<string>,
    input: ReadinessSessionBindingSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly upsertSessionBindingSnapshot: (
    columns: ReadonlySet<string>,
    input: UpsertSessionBindingSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly upsertWorkSessionBinding: (
    columns: ReadonlySet<string>,
    input: {
      readonly botId: string;
      readonly sessionId: string;
      readonly environmentId: string;
      readonly threadId: string;
      readonly epoch: number;
      readonly bindingId: string;
      readonly controlVersion: number;
      readonly nowIso: string;
    },
  ) => Effect.Effect<void, SqlError.SqlError>;

  readonly readHomeFileSnapshot: (input: {
    readonly botId: string;
    readonly path: string;
    readonly hasRevision: boolean;
  }) => Effect.Effect<HomeFileSnapshotRecord | null, SqlError.SqlError>;
  readonly upsertHomeFileSnapshot: (
    columns: ReadonlySet<string>,
    input: UpsertHomeFileSnapshotInput,
  ) => Effect.Effect<number, SqlError.SqlError>;
  readonly listHomeFilePaths: (
    botId: string,
  ) => Effect.Effect<ReadonlyArray<string>, SqlError.SqlError>;
  readonly deleteHomeFileSnapshot: (
    input: DeleteHomeFileSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly upsertHomeSnapshotState: (input: {
    readonly botId: string;
    readonly version: number;
    readonly updatedAt: string;
  }) => Effect.Effect<void, SqlError.SqlError>;
  readonly upsertHomeSnapshotFile: (
    input: UpsertHomeSnapshotFileInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
  readonly listHomeSnapshotFilePaths: (
    botId: string,
  ) => Effect.Effect<ReadonlyArray<string>, SqlError.SqlError>;
  readonly deleteHomeSnapshotFile: (
    input: DeleteHomeFileSnapshotInput,
  ) => Effect.Effect<void, SqlError.SqlError>;
}

const snapshotText = (value: unknown): string =>
  typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);

const snapshotNumber = (value: unknown): number => Number(value ?? 0);

const snapshotNullableText = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/**
 * Binds the snapshot-plane SQL used by cross-machine transfer to one SqlClient. Keeping these
 * operations here lets BotSwitchPeerHttp run them inside its own transaction (and keeps raw-SqlClient
 * unit harnesses working without a BotRepository layer).
 */
export const makeBotSnapshotPlane = (sql: SqlClient.SqlClient): BotSnapshotPlane => {
  const readCoordinatorState = Effect.fn("BotSnapshotPlane.readCoordinatorState")(function* (
    botId: string,
  ) {
    const rows = yield* sql<Record<string, unknown>>`
      SELECT * FROM bot_coordinator_state WHERE bot_id = ${botId} LIMIT 1
    `;
    const raw = rows[0];
    if (raw === undefined) return null;
    const homeSnapshotVersion = raw["home_snapshot_version"];
    return {
      raw,
      botId: snapshotText(raw["bot_id"]),
      activeMachineId: snapshotText(raw["active_machine_id"]),
      activeEpoch: snapshotNumber(raw["active_epoch"]),
      status: snapshotText(raw["status"]),
      pendingSwitchId: snapshotNullableText(raw["pending_switch_id"]),
      homeSnapshotVersion:
        homeSnapshotVersion === null || homeSnapshotVersion === undefined
          ? null
          : Number(homeSnapshotVersion),
      activeSwitchId: snapshotNullableText(raw["active_switch_id"]),
      homeMachineId: snapshotNullableText(raw["home_machine_id"]),
      updatedAt: snapshotNullableText(raw["updated_at"]),
    } satisfies CoordinatorStateSnapshot;
  });

  const upsertCoordinatorStateRecovering = Effect.fn(
    "BotSnapshotPlane.upsertCoordinatorStateRecovering",
  )(function* (input: UpsertCoordinatorStateSnapshotInput) {
    yield* sql`
      INSERT INTO bot_coordinator_state (
        bot_id, active_machine_id, active_epoch, status, pending_switch_id,
        home_snapshot_version, active_switch_id, home_machine_id, updated_at
      ) VALUES (
        ${input.botId}, ${input.activeMachineId}, ${input.activeEpoch}, 'recovering',
        ${input.switchId}, ${input.homeSnapshotVersion}, ${input.switchId},
        ${input.homeMachineId}, ${input.updatedAt}
      )
      ON CONFLICT(bot_id) DO UPDATE SET
        active_machine_id = excluded.active_machine_id,
        active_epoch = excluded.active_epoch,
        status = 'recovering',
        pending_switch_id = excluded.pending_switch_id,
        home_snapshot_version = excluded.home_snapshot_version,
        active_switch_id = excluded.active_switch_id,
        home_machine_id = COALESCE(bot_coordinator_state.home_machine_id, excluded.home_machine_id),
        updated_at = excluded.updated_at
    `;
  });

  const markCoordinatorStateActive = Effect.fn("BotSnapshotPlane.markCoordinatorStateActive")(
    function* (input: MarkCoordinatorStateActiveInput) {
      yield* sql`
        UPDATE bot_coordinator_state
        SET status = 'active',
          pending_switch_id = NULL,
          active_switch_id = ${input.switchId},
          home_snapshot_version = ${input.homeSnapshotVersion},
          home_machine_id = ${input.homeMachineId},
          updated_at = ${input.updatedAt}
        WHERE bot_id = ${input.botId}
          AND active_machine_id = ${input.activeMachineId}
          AND active_epoch = ${input.activeEpoch}
          AND status = 'recovering'
      `;
    },
  );

  const markCoordinatorStateRevoked = Effect.fn("BotSnapshotPlane.markCoordinatorStateRevoked")(
    function* (input: MarkCoordinatorStateRevokedInput) {
      const rows = yield* sql<{ readonly bot_id: string }>`
        UPDATE bot_coordinator_state
        SET active_machine_id = 'revoked-superseded',
          status = 'recovering',
          active_epoch = ${input.supersededByEpoch},
          pending_switch_id = NULL,
          updated_at = ${input.updatedAt}
        WHERE bot_id = ${input.botId}
          AND active_machine_id = ${input.machineId}
          AND active_epoch < ${input.supersededByEpoch}
        RETURNING bot_id
      `;
      return rows.length > 0;
    },
  );

  const deleteCoordinatorState = Effect.fn("BotSnapshotPlane.deleteCoordinatorState")(function* (
    botId: string,
  ) {
    yield* sql`DELETE FROM bot_coordinator_state WHERE bot_id = ${botId}`;
  });

  const replaceCoordinatorStateRow = Effect.fn("BotSnapshotPlane.replaceCoordinatorStateRow")(
    function* (botId: string, rawRow: Readonly<Record<string, unknown>> | null) {
      yield* sql`DELETE FROM bot_coordinator_state WHERE bot_id = ${botId}`;
      if (rawRow === null) return;
      const columns = Object.keys(rawRow).filter((column) => /^[a-z_][a-z0-9_]*$/.test(column));
      if (columns.length === 0) return;
      const placeholders = columns.map(() => "?").join(", ");
      const values = columns.map((column) => rawRow[column]);
      yield* sql.unsafe(
        `INSERT INTO bot_coordinator_state (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${placeholders})`,
        values,
      );
    },
  );

  const updateCoordinatorHomeMachineId = Effect.fn(
    "BotSnapshotPlane.updateCoordinatorHomeMachineId",
  )(function* (input: UpdateCoordinatorHomeMachineInput) {
    yield* sql`
      UPDATE bot_coordinator_state
      SET home_machine_id = ${input.homeMachineId}, updated_at = ${input.updatedAt}
      WHERE bot_id = ${input.botId}
    `;
  });

  const insertCoordinatorStateIfAbsent = Effect.fn(
    "BotSnapshotPlane.insertCoordinatorStateIfAbsent",
  )(function* (columns: ReadonlySet<string>, input: InsertCoordinatorStateSnapshotInput) {
    const writable = [
      "bot_id",
      "active_machine_id",
      "active_epoch",
      "status",
      "pending_switch_id",
      "updated_at",
      "active_switch_id",
      "home_machine_id",
    ].filter((column) => columns.has(column));
    const values = writable.map((column) => {
      switch (column) {
        case "bot_id":
          return input.botId;
        case "active_machine_id":
          return input.activeMachineId;
        case "active_epoch":
          return input.activeEpoch;
        case "home_machine_id":
          return input.homeMachineId;
        case "status":
          return input.status;
        case "active_switch_id":
          return input.activeSwitchId;
        case "pending_switch_id":
          return input.pendingSwitchId;
        default:
          return input.updatedAt;
      }
    });
    yield* sql.unsafe(
      `INSERT INTO bot_coordinator_state (${writable.join(", ")}) ` +
        `VALUES (${writable.map(() => "?").join(", ")}) ` +
        `ON CONFLICT(bot_id) DO NOTHING`,
      values,
    );
  });

  const readBotState = Effect.fn("BotSnapshotPlane.readBotState")(function* (botId: string) {
    const rows = yield* sql<Record<string, unknown>>`
      SELECT * FROM bots WHERE bot_id = ${botId} LIMIT 1
    `;
    const raw = rows[0];
    if (raw === undefined) return null;
    return {
      botId: snapshotText(raw["bot_id"]),
      status: snapshotNullableText(raw["status"]),
      pausedAt: snapshotNullableText(raw["paused_at"]),
    } satisfies BotSnapshotStatus;
  });

  const upsertActivatedBotState = Effect.fn("BotSnapshotPlane.upsertActivatedBotState")(function* (
    columns: ReadonlySet<string>,
    input: UpsertBotSnapshotInput,
  ) {
    const existing = yield* readBotState(input.botId);
    const values: Record<string, unknown> = {
      bot_id: input.botId,
      name: input.name,
    };
    if (columns.has("created_at")) values["created_at"] = input.nowIso;
    values["updated_at"] = input.nowIso;
    if (columns.has("template_id")) values["template_id"] = input.templateId;
    if (columns.has("mascot")) values["mascot"] = input.mascot;
    if (columns.has("default_machine")) values["default_machine"] = input.defaultMachine;
    if (columns.has("project_bindings_json")) {
      values["project_bindings_json"] = input.projectBindingsJson;
    }
    if (
      columns.has("model_preferences_json") &&
      input.modelPreferences !== undefined &&
      hasBotModelPreferences(input.modelPreferences)
    ) {
      const existingRows = yield* sql<{ readonly model_preferences_json: string | null }>`
        SELECT model_preferences_json FROM bots WHERE bot_id = ${input.botId} LIMIT 1
      `;
      const raw = existingRows[0]?.model_preferences_json ?? null;
      const current =
        raw === null || raw.length === 0
          ? {}
          : Option.getOrElse(decodeBotModelPreferencesJson(raw), () => ({}));
      values["model_preferences_json"] = encodeBotModelPreferencesJsonSync(
        mergeBotModelPreferences(current, input.modelPreferences),
      );
    }
    if (columns.has("active_epoch")) values["active_epoch"] = input.activeEpoch;
    // A transferred pause/archive state wins; otherwise the target's existing state is
    // kept, so an activation never resurrects a paused or archived bot.
    if (columns.has("status")) {
      const preservedStatus =
        input.status !== undefined && input.status.trim().length > 0
          ? input.status
          : (existing?.status ?? "active");
      values["status"] = preservedStatus;
    }
    if (columns.has("paused_at")) {
      values["paused_at"] =
        input.pausedAt !== undefined ? input.pausedAt : (existing?.pausedAt ?? null);
    }
    if (columns.has("home_version")) values["home_version"] = input.homeVersion;
    if (columns.has("kickoff_status")) {
      // Preserve a still-pending first run from the source profile; only a source that
      // already consumed its kickoff marks the target delivered.
      values["kickoff_status"] = input.kickoffStatus === "pending" ? "pending" : "delivered";
    }
    const writable = Object.keys(values);
    const updates = writable
      .filter((column) => column !== "bot_id" && column !== "created_at")
      .map((column) => `${column} = excluded.${column}`);
    yield* sql.unsafe(
      `INSERT INTO bots (${writable.join(", ")}) ` +
        `VALUES (${writable.map(() => "?").join(", ")}) ` +
        `ON CONFLICT(bot_id) DO UPDATE SET ${updates.join(", ")}`,
      writable.map((column) => values[column]),
    );
  });

  const insertBotPlaceholderIfAbsent = Effect.fn("BotSnapshotPlane.insertBotPlaceholderIfAbsent")(
    function* (columns: ReadonlySet<string>, input: InsertBotPlaceholderInput) {
      const writable = [
        "bot_id",
        "name",
        "created_at",
        "updated_at",
        "active_epoch",
        "status",
        "project_bindings_json",
      ].filter((column) => columns.has(column));
      const values = writable.map((column) => {
        switch (column) {
          case "bot_id":
          case "name":
            return input.botId;
          case "active_epoch":
            return input.activeEpoch;
          case "status":
            return "active";
          case "project_bindings_json":
            return "[]";
          default:
            return input.nowIso;
        }
      });
      yield* sql.unsafe(
        `INSERT INTO bots (${writable.join(", ")}) ` +
          `VALUES (${writable.map(() => "?").join(", ")}) ` +
          `ON CONFLICT(bot_id) DO NOTHING`,
        values,
      );
    },
  );

  const updateBotStateEpoch = Effect.fn("BotSnapshotPlane.updateBotStateEpoch")(function* (
    input: UpdateBotStateEpochInput,
  ) {
    yield* sql`
      UPDATE bots
      SET active_epoch = ${input.activeEpoch}, updated_at = ${input.updatedAt}
      WHERE bot_id = ${input.botId}
    `;
  });

  const readChatId = Effect.fn("BotSnapshotPlane.readChatId")(function* (chatId: string) {
    const rows = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id FROM chats WHERE chat_id = ${chatId} LIMIT 1
    `;
    return rows[0]?.chat_id ?? null;
  });

  const readChatOwnerBotId = Effect.fn("BotSnapshotPlane.readChatOwnerBotId")(function* (
    chatId: string,
  ) {
    const rows = yield* sql<{ readonly bot_id: string }>`
      SELECT bot_id FROM chats WHERE chat_id = ${chatId} LIMIT 1
    `;
    return rows[0]?.bot_id ?? null;
  });

  const findOpenHomeChatId = Effect.fn("BotSnapshotPlane.findOpenHomeChatId")(function* (
    botId: string,
  ) {
    const rows = yield* sql<{ readonly chat_id: string }>`
      SELECT chat_id FROM chats
      WHERE bot_id = ${botId} AND kind = 'home' AND status = 'open'
      ORDER BY updated_at DESC, chat_id ASC
      LIMIT 1
    `;
    return rows[0]?.chat_id ?? null;
  });

  const readChatMetadataJson = Effect.fn("BotSnapshotPlane.readChatMetadataJson")(function* (
    chatId: string,
  ) {
    const rows = yield* sql<{ readonly metadata_json: string }>`
      SELECT metadata_json FROM chats WHERE chat_id = ${chatId} LIMIT 1
    `;
    return rows[0]?.metadata_json ?? null;
  });

  const readChatSnapshot = Effect.fn("BotSnapshotPlane.readChatSnapshot")(function* (
    chatId: string,
  ) {
    const rows = yield* sql<{
      readonly chat_id: string;
      readonly bot_id: string;
      readonly kind: string;
      readonly status: string;
      readonly title: string | null;
      readonly metadata_json: string;
    }>`
      SELECT chat_id, bot_id, kind, status, title, metadata_json
      FROM chats
      WHERE chat_id = ${chatId}
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) return null;
    return {
      chatId: row.chat_id,
      botId: row.bot_id,
      kind: row.kind,
      title: row.title,
      status: row.status,
      metadataJson: row.metadata_json,
    } satisfies ChatSnapshotRecord;
  });

  const upsertChatSnapshot = Effect.fn("BotSnapshotPlane.upsertChatSnapshot")(function* (
    input: UpsertChatSnapshotInput,
  ) {
    yield* sql`
      INSERT INTO chats (
        chat_id, bot_id, kind, title, status, parent_chat_id, metadata_json,
        created_epoch, created_at, updated_at, archived_at, closed_at
      ) VALUES (
        ${input.chatId}, ${input.botId}, ${input.kind}, ${input.title}, ${input.status},
        ${input.parentChatId}, ${input.metadataJson}, ${input.createdEpoch}, ${input.createdAt},
        ${input.updatedAt}, ${input.archivedAt}, ${input.closedAt}
      )
      ON CONFLICT(chat_id) DO UPDATE SET
        bot_id = excluded.bot_id,
        kind = excluded.kind,
        title = excluded.title,
        status = excluded.status,
        parent_chat_id = excluded.parent_chat_id,
        metadata_json = excluded.metadata_json,
        created_epoch = excluded.created_epoch,
        updated_at = excluded.updated_at,
        archived_at = excluded.archived_at,
        closed_at = excluded.closed_at
    `;
  });

  const insertChatSnapshot = Effect.fn("BotSnapshotPlane.insertChatSnapshot")(function* (
    input: InsertChatSnapshotInput,
  ) {
    yield* sql`
      INSERT INTO chats (
        chat_id, bot_id, kind, title, status, parent_chat_id, metadata_json,
        created_epoch, created_at, updated_at, archived_at, closed_at
      ) VALUES (
        ${input.chatId}, ${input.botId}, ${input.kind}, ${input.title}, 'open', NULL,
        ${input.metadataJson}, ${input.createdEpoch}, ${input.nowIso}, ${input.nowIso}, NULL, NULL
      )
    `;
  });

  const updateChatSnapshotDetails = Effect.fn("BotSnapshotPlane.updateChatSnapshotDetails")(
    function* (input: UpdateChatSnapshotDetailsInput) {
      yield* sql`
        UPDATE chats
        SET title = ${input.title}, metadata_json = ${input.metadataJson}, updated_at = ${input.updatedAt}
        WHERE chat_id = ${input.chatId} AND bot_id = ${input.botId}
      `;
    },
  );

  const archiveChatSnapshot = Effect.fn("BotSnapshotPlane.archiveChatSnapshot")(function* (
    input: ArchiveChatSnapshotInput,
  ) {
    yield* sql`
      UPDATE chats
      SET status = 'archived', updated_at = ${input.updatedAt}
      WHERE chat_id = ${input.chatId}
    `;
    if (input.includeArchivedAt === true) {
      yield* sql`
        UPDATE chats
        SET archived_at = COALESCE(archived_at, ${input.updatedAt})
        WHERE chat_id = ${input.chatId}
      `;
    }
  });

  const closeChatSnapshot = Effect.fn("BotSnapshotPlane.closeChatSnapshot")(function* (
    input: CloseChatSnapshotInput,
  ) {
    yield* sql`
      UPDATE chats
      SET status = 'closed', closed_at = ${input.closedAt}, updated_at = ${input.updatedAt}
      WHERE chat_id = ${input.chatId}
    `;
  });

  const ensureHomeChatSnapshot = Effect.fn("BotSnapshotPlane.ensureHomeChatSnapshot")(function* (
    columns: ReadonlySet<string>,
    input: EnsureHomeChatSnapshotInput,
  ) {
    let resolvedHomeChatId = input.homeChatId ?? `home:${input.botId}`;
    const openHomeChatId = yield* findOpenHomeChatId(input.botId);
    if (input.homeChatId !== undefined) {
      const owner = yield* readChatOwnerBotId(input.homeChatId);
      // Never hijack another bot's chat: fall back to this bot's own open Home.
      if (owner !== null && owner !== input.botId) {
        resolvedHomeChatId = openHomeChatId ?? `home:${input.botId}`;
      }
    } else if (openHomeChatId !== null) {
      resolvedHomeChatId = openHomeChatId;
    }
    if (openHomeChatId !== null && openHomeChatId !== resolvedHomeChatId) {
      yield* archiveChatSnapshot({
        chatId: openHomeChatId,
        updatedAt: input.nowIso,
        includeArchivedAt: columns.has("archived_at"),
      });
    }
    const existingChatId = yield* readChatId(resolvedHomeChatId);
    if (existingChatId === null) {
      const insertColumns = [
        "chat_id",
        "bot_id",
        "kind",
        "status",
        "created_at",
        "updated_at",
        "title",
        "metadata_json",
        "created_epoch",
      ].filter((column) => columns.has(column));
      const insertValues = insertColumns.map((column) => {
        switch (column) {
          case "chat_id":
            return resolvedHomeChatId;
          case "bot_id":
            return input.botId;
          case "kind":
            return "home";
          case "status":
            return "open";
          case "created_at":
          case "updated_at":
            return input.nowIso;
          case "title":
            return "Home";
          case "metadata_json":
            return "{}";
          default:
            return input.expectedNewEpoch;
        }
      });
      yield* sql.unsafe(
        `INSERT INTO chats (${insertColumns.join(", ")}) ` +
          `VALUES (${insertColumns.map(() => "?").join(", ")})`,
        insertValues,
      );
    } else {
      yield* sql`
        UPDATE chats
        SET status = 'open', updated_at = ${input.nowIso}
        WHERE chat_id = ${resolvedHomeChatId}
      `;
      if (columns.has("archived_at")) {
        yield* sql`
          UPDATE chats SET archived_at = NULL WHERE chat_id = ${resolvedHomeChatId}
        `;
      }
      if (columns.has("closed_at")) {
        yield* sql`
          UPDATE chats SET closed_at = NULL WHERE chat_id = ${resolvedHomeChatId}
        `;
      }
    }
    return resolvedHomeChatId;
  });

  const readReadyChatBinding = Effect.fn("BotSnapshotPlane.readReadyChatBinding")(
    function* (input: {
      readonly chatId: string;
      readonly botId: string;
      readonly environmentId: string;
    }) {
      const rows = yield* sql<{ readonly generation: number; readonly thread_id: string }>`
      SELECT generation, thread_id
      FROM chat_bindings
      WHERE chat_id = ${input.chatId}
        AND bot_id = ${input.botId}
        AND environment_id = ${input.environmentId}
        AND status = 'ready'
        AND is_current = 1
        AND trim(thread_id) <> ''
      LIMIT 1
    `;
      const row = rows[0];
      return row === undefined
        ? null
        : ({
            generation: Number(row.generation),
            threadId: row.thread_id,
          } satisfies ReadyChatBindingSnapshot);
    },
  );

  const closeReadyChatBindings = Effect.fn("BotSnapshotPlane.closeReadyChatBindings")(
    function* (input: {
      readonly botId: string;
      readonly environmentId?: string | undefined;
      readonly updatedAt: string;
    }) {
      if (input.environmentId === undefined) {
        yield* sql`
        UPDATE chat_bindings
        SET status = 'closed', is_current = 0, updated_at = ${input.updatedAt}
        WHERE bot_id = ${input.botId}
          AND status = 'ready'
          AND is_current = 1
      `;
        return;
      }
      yield* sql`
      UPDATE chat_bindings
      SET status = 'closed', is_current = 0, updated_at = ${input.updatedAt}
      WHERE bot_id = ${input.botId}
        AND environment_id = ${input.environmentId}
        AND status = 'ready'
        AND is_current = 1
    `;
    },
  );

  const readLatestChatBinding = Effect.fn("BotSnapshotPlane.readLatestChatBinding")(
    function* (input: { readonly chatId: string; readonly botId: string }) {
      const rows = yield* sql<{
        readonly generation: number;
        readonly environment_id: string;
        readonly thread_id: string;
        readonly status: string;
        readonly is_current: number;
      }>`
      SELECT generation, environment_id, thread_id, status, is_current
      FROM chat_bindings
      WHERE chat_id = ${input.chatId} AND bot_id = ${input.botId}
      ORDER BY generation DESC
      LIMIT 1
    `;
      const row = rows[0];
      if (row === undefined) return null;
      return {
        generation: Number(row.generation),
        environmentId: row.environment_id,
        threadId: row.thread_id,
        status: row.status,
        isCurrent: Number(row.is_current) === 1,
      } satisfies LatestChatBindingSnapshot;
    },
  );

  const supersedeChatBinding = Effect.fn("BotSnapshotPlane.supersedeChatBinding")(
    function* (input: {
      readonly chatId: string;
      readonly botId: string;
      readonly generation: number;
      readonly updatedAt: string;
    }) {
      yield* sql`
      UPDATE chat_bindings
      SET status = 'superseded', is_current = 0, updated_at = ${input.updatedAt}
      WHERE chat_id = ${input.chatId}
        AND bot_id = ${input.botId}
        AND generation = ${input.generation}
    `;
    },
  );

  const hasReadyChatBinding = Effect.fn("BotSnapshotPlane.hasReadyChatBinding")(function* (input: {
    readonly botId: string;
    readonly threadId: string;
    readonly environmentId: string;
  }) {
    const rows = yield* sql<{ readonly one: number }>`
      SELECT 1 AS one
      FROM chat_bindings
      WHERE bot_id = ${input.botId}
        AND thread_id = ${input.threadId}
        AND environment_id = ${input.environmentId}
        AND is_current = 1
        AND status = 'ready'
      LIMIT 1
    `;
    return rows.length > 0;
  });

  const upsertChatBindingSnapshot = Effect.fn("BotSnapshotPlane.upsertChatBindingSnapshot")(
    function* (input: UpsertChatBindingSnapshotInput) {
      yield* sql`
        INSERT INTO chat_bindings (
          chat_id, generation, bot_id, environment_id, thread_id, status,
          operation_id, is_current, failure_json, created_at, updated_at
        ) VALUES (
          ${input.chatId}, ${input.generation}, ${input.botId}, ${input.environmentId},
          ${input.threadId}, ${input.status}, ${input.operationId ?? null},
          ${input.isCurrent ? 1 : 0}, ${input.failureJson ?? null}, ${input.createdAt},
          ${input.updatedAt}
        )
        ON CONFLICT(chat_id, generation) DO UPDATE SET
          bot_id = excluded.bot_id,
          environment_id = excluded.environment_id,
          thread_id = excluded.thread_id,
          status = excluded.status,
          operation_id = excluded.operation_id,
          is_current = excluded.is_current,
          failure_json = excluded.failure_json,
          updated_at = excluded.updated_at
      `;
    },
  );

  const revokeConversationSessionBindings = Effect.fn(
    "BotSnapshotPlane.revokeConversationSessionBindings",
  )(function* (input: {
    readonly botId: string;
    readonly environmentId?: string | undefined;
    readonly belowEpoch: number;
    readonly updatedAt: string;
  }) {
    if (input.environmentId === undefined) {
      yield* sql`
        UPDATE bot_session_bindings
        SET status = 'revoked',
          revoked_at = COALESCE(revoked_at, ${input.updatedAt}),
          updated_at = ${input.updatedAt}
        WHERE bot_id = ${input.botId}
          AND role_kind = 'conversation'
          AND status = 'active'
          AND bot_epoch < ${input.belowEpoch}
      `;
      return;
    }
    yield* sql`
      UPDATE bot_session_bindings
      SET status = 'revoked',
        revoked_at = COALESCE(revoked_at, ${input.updatedAt}),
        updated_at = ${input.updatedAt}
      WHERE bot_id = ${input.botId}
        AND environment_id = ${input.environmentId}
        AND status = 'active'
        AND role_kind = 'conversation'
        AND bot_epoch < ${input.belowEpoch}
    `;
  });

  const revokeEpochSessionBindings = Effect.fn("BotSnapshotPlane.revokeEpochSessionBindings")(
    function* (input: {
      readonly botId: string;
      readonly environmentId: string;
      readonly expectedEpoch: number;
      readonly updatedAt: string;
    }) {
      yield* sql`
        UPDATE bot_session_bindings
        SET status = 'revoked', updated_at = ${input.updatedAt}
        WHERE bot_id = ${input.botId}
          AND environment_id = ${input.environmentId}
          AND bot_epoch = ${input.expectedEpoch}
          AND status = 'active'
      `;
    },
  );

  const revokeThreadSessionBindings = Effect.fn("BotSnapshotPlane.revokeThreadSessionBindings")(
    function* (input: {
      readonly botId: string;
      readonly environmentId: string;
      readonly threadId: string;
      readonly updatedAt: string;
      readonly excludeSessionId?: string | undefined;
    }) {
      if (input.excludeSessionId === undefined) {
        yield* sql`
          UPDATE bot_session_bindings
          SET status = 'revoked',
            revoked_at = COALESCE(revoked_at, ${input.updatedAt}),
            updated_at = ${input.updatedAt}
          WHERE bot_id = ${input.botId}
            AND environment_id = ${input.environmentId}
            AND thread_id = ${input.threadId}
            AND status = 'active'
        `;
        return;
      }
      yield* sql`
        UPDATE bot_session_bindings
        SET status = 'revoked',
          revoked_at = COALESCE(revoked_at, ${input.updatedAt}),
          updated_at = ${input.updatedAt}
        WHERE bot_id = ${input.botId}
          AND environment_id = ${input.environmentId}
          AND thread_id = ${input.threadId}
          AND session_id <> ${input.excludeSessionId}
          AND status = 'active'
      `;
    },
  );

  const countActiveSessionBindings = Effect.fn("BotSnapshotPlane.countActiveSessionBindings")(
    function* (input: {
      readonly botId: string;
      readonly environmentId: string;
      readonly botEpoch: number;
      readonly requireRevokedAtNull: boolean;
    }) {
      const rows = input.requireRevokedAtNull
        ? yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM bot_session_bindings
            WHERE bot_id = ${input.botId} AND environment_id = ${input.environmentId}
              AND status = 'active' AND bot_epoch = ${input.botEpoch}
              AND revoked_at IS NULL
          `
        : yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM bot_session_bindings
            WHERE bot_id = ${input.botId} AND environment_id = ${input.environmentId}
              AND status = 'active' AND bot_epoch = ${input.botEpoch}
          `;
      return Number(rows[0]?.count ?? 0);
    },
  );

  const listThreadSessionBindings = Effect.fn("BotSnapshotPlane.listThreadSessionBindings")(
    function* (input: {
      readonly botId: string;
      readonly environmentId: string;
      readonly threadId: string;
    }) {
      const rows = yield* sql<{
        readonly session_id: string;
        readonly binding_id: string;
        readonly provider_instance_id: string;
        readonly provider_session_id: string;
        readonly role_kind: string;
        readonly status: string;
      }>`
        SELECT session_id, binding_id, provider_instance_id, provider_session_id, role_kind, status
        FROM bot_session_bindings
        WHERE bot_id = ${input.botId}
          AND environment_id = ${input.environmentId}
          AND thread_id = ${input.threadId}
        ORDER BY created_at ASC
      `;
      return rows.map(
        (row) =>
          ({
            sessionId: row.session_id,
            bindingId: row.binding_id,
            providerInstanceId: row.provider_instance_id,
            providerSessionId: row.provider_session_id,
            roleKind: row.role_kind,
            status: row.status,
          }) satisfies ThreadSessionBindingSnapshot,
      );
    },
  );

  const reactivateWorkSessionBinding = Effect.fn("BotSnapshotPlane.reactivateWorkSessionBinding")(
    function* (input: {
      readonly botId: string;
      readonly sessionId: string;
      readonly bindingId: string;
      readonly controlVersion: number;
      readonly epoch: number;
      readonly updatedAt: string;
    }) {
      yield* sql`
        UPDATE bot_session_bindings
        SET role_kind = 'work',
          binding_id = ${input.bindingId},
          control_version = ${input.controlVersion},
          bot_epoch = ${input.epoch},
          epoch = ${input.epoch},
          status = 'active',
          revoked_at = NULL,
          updated_at = ${input.updatedAt}
        WHERE bot_id = ${input.botId} AND session_id = ${input.sessionId}
      `;
    },
  );

  const replaceReadinessSessionBinding = Effect.fn(
    "BotSnapshotPlane.replaceReadinessSessionBinding",
  )(function* (columns: ReadonlySet<string>, input: ReadinessSessionBindingSnapshotInput) {
    const writable = [
      "bot_id",
      "session_id",
      "created_at",
      "environment_id",
      "thread_id",
      "provider_instance_id",
      "provider_session_id",
      "epoch",
      "binding_id",
      "bot_epoch",
      "role_kind",
      "control_version",
      "status",
      "revoked_at",
      "updated_at",
    ].filter((column) => columns.has(column));
    const values = writable.map((column) => {
      switch (column) {
        case "bot_id":
          return input.botId;
        case "session_id":
        case "provider_session_id":
          return input.sessionId;
        case "created_at":
        case "updated_at":
          return input.nowIso;
        case "environment_id":
          return input.environmentId;
        case "thread_id":
          return input.threadId;
        case "provider_instance_id":
          return input.providerInstanceId;
        case "epoch":
        case "bot_epoch":
          return input.expectedNewEpoch;
        case "binding_id":
          return input.bindingId;
        case "role_kind":
          return "conversation";
        case "control_version":
          return 0;
        case "status":
          return "active";
        default:
          return null;
      }
    });
    yield* sql.unsafe(
      `INSERT OR REPLACE INTO bot_session_bindings (${writable.join(", ")}) ` +
        `VALUES (${writable.map(() => "?").join(", ")})`,
      values,
    );
  });

  const upsertSessionBindingSnapshot = Effect.fn("BotSnapshotPlane.upsertSessionBindingSnapshot")(
    function* (columns: ReadonlySet<string>, input: UpsertSessionBindingSnapshotInput) {
      const writable = [
        "bot_id",
        "session_id",
        "created_at",
        "environment_id",
        "thread_id",
        "provider_instance_id",
        "provider_session_id",
        "epoch",
        "binding_id",
        "bot_epoch",
        "role_kind",
        "control_version",
        "status",
        "revoked_at",
        "updated_at",
      ].filter((column) => columns.has(column));
      const values: Array<unknown> = writable.map((column) => {
        switch (column) {
          case "bot_id":
            return input.botId;
          case "session_id":
            return input.sessionId;
          case "created_at":
            return input.createdAt;
          case "environment_id":
            return input.environmentId;
          case "thread_id":
            return input.threadId;
          case "provider_instance_id":
            return input.providerInstanceId;
          case "provider_session_id":
            return input.providerSessionId;
          case "epoch":
            return input.epoch;
          case "binding_id":
            return input.bindingId;
          case "bot_epoch":
            return input.botEpoch;
          case "role_kind":
            return input.roleKind;
          case "control_version":
            return input.controlVersion;
          case "status":
            return input.status;
          case "revoked_at":
            return input.revokedAt;
          default:
            return input.updatedAt;
        }
      });
      const updates = writable
        .filter((column) => column !== "bot_id" && column !== "session_id")
        .map((column) => `${column} = excluded.${column}`);
      yield* sql.unsafe(
        `INSERT INTO bot_session_bindings (${writable.join(", ")}) ` +
          `VALUES (${writable.map(() => "?").join(", ")}) ` +
          `ON CONFLICT(bot_id, session_id) DO UPDATE SET ${updates.join(", ")}`,
        values,
      );
    },
  );

  const upsertWorkSessionBinding = Effect.fn("BotSnapshotPlane.upsertWorkSessionBinding")(
    function* (
      columns: ReadonlySet<string>,
      input: {
        readonly botId: string;
        readonly sessionId: string;
        readonly environmentId: string;
        readonly threadId: string;
        readonly epoch: number;
        readonly bindingId: string;
        readonly controlVersion: number;
        readonly nowIso: string;
      },
    ) {
      yield* upsertSessionBindingSnapshot(columns, {
        botId: input.botId,
        sessionId: input.sessionId,
        createdAt: input.nowIso,
        environmentId: input.environmentId,
        threadId: input.threadId,
        providerInstanceId: "",
        providerSessionId: "",
        epoch: input.epoch,
        bindingId: input.bindingId,
        botEpoch: input.epoch,
        roleKind: "work",
        controlVersion: input.controlVersion,
        status: "active",
        revokedAt: null,
        updatedAt: input.nowIso,
      });
    },
  );

  const readHomeFileSnapshot = Effect.fn("BotSnapshotPlane.readHomeFileSnapshot")(
    function* (input: {
      readonly botId: string;
      readonly path: string;
      readonly hasRevision: boolean;
    }) {
      let rows: ReadonlyArray<{ readonly content: string; readonly revision: number }>;
      if (input.hasRevision) {
        rows = yield* sql<{ readonly content: string; readonly revision: number }>`
        SELECT content, revision FROM bot_home_files
        WHERE bot_id = ${input.botId} AND path = ${input.path}
        LIMIT 1
      `;
      } else {
        rows = yield* sql<{ readonly content: string; readonly revision: number }>`
        SELECT content, 0 AS revision FROM bot_home_files
        WHERE bot_id = ${input.botId} AND path = ${input.path}
        LIMIT 1
      `;
      }
      const row = rows[0];
      if (row === undefined) return null;
      return {
        content: row.content,
        revision: Number(row.revision),
      } satisfies HomeFileSnapshotRecord;
    },
  );

  const upsertHomeFileSnapshot = Effect.fn("BotSnapshotPlane.upsertHomeFileSnapshot")(function* (
    columns: ReadonlySet<string>,
    input: UpsertHomeFileSnapshotInput,
  ) {
    const existing = yield* readHomeFileSnapshot({
      botId: input.botId,
      path: input.path,
      hasRevision: columns.has("revision"),
    });
    let revision: number;
    if (existing !== null && existing.content === input.content) {
      revision = Math.max(existing.revision, input.minimumRevision);
    } else {
      revision = Math.max((existing?.revision ?? 0) + 1, input.minimumRevision, 1);
    }
    const writable = [
      "bot_id",
      "path",
      "content",
      "updated_at",
      "revision",
      "sha256",
      "bytes",
    ].filter((column) => columns.has(column));
    const values = writable.map((column) => {
      switch (column) {
        case "bot_id":
          return input.botId;
        case "path":
          return input.path;
        case "content":
          return input.content;
        case "updated_at":
          return input.nowIso;
        case "revision":
          return revision;
        case "sha256":
          return input.sha256;
        default:
          return input.bytes;
      }
    });
    const updates = writable
      .filter((column) => column !== "bot_id" && column !== "path")
      .map((column) => `${column} = excluded.${column}`);
    yield* sql.unsafe(
      `INSERT INTO bot_home_files (${writable.join(", ")}) ` +
        `VALUES (${writable.map(() => "?").join(", ")}) ` +
        `ON CONFLICT(bot_id, path) DO UPDATE SET ${updates.join(", ")}`,
      values,
    );
    if (yield* tableExistsWithSql(sql, "bot_changes")) {
      yield* sql`
        INSERT INTO bot_changes (resource_kind, resource_id, bot_id, version, deleted, created_at)
        VALUES (
          'home_file',
          ${`${input.botId}:${input.path}`},
          ${input.botId},
          ${revision},
          0,
          ${input.nowIso}
        )
      `;
    }
    return revision;
  });

  const listHomeFilePaths = Effect.fn("BotSnapshotPlane.listHomeFilePaths")(function* (
    botId: string,
  ) {
    const rows = yield* sql<{ readonly path: string }>`
      SELECT path FROM bot_home_files WHERE bot_id = ${botId}
    `;
    return rows.map((row) => row.path);
  });

  const deleteHomeFileSnapshot = Effect.fn("BotSnapshotPlane.deleteHomeFileSnapshot")(function* (
    input: DeleteHomeFileSnapshotInput,
  ) {
    yield* sql`
      DELETE FROM bot_home_files
      WHERE bot_id = ${input.botId} AND path = ${input.path}
    `;
  });

  const upsertHomeSnapshotState = Effect.fn("BotSnapshotPlane.upsertHomeSnapshotState")(
    function* (input: {
      readonly botId: string;
      readonly version: number;
      readonly updatedAt: string;
    }) {
      yield* sql`
      INSERT INTO bot_home_snapshot_state (bot_id, version, updated_at)
      VALUES (${input.botId}, ${input.version}, ${input.updatedAt})
      ON CONFLICT(bot_id) DO UPDATE SET
        version = MAX(bot_home_snapshot_state.version, excluded.version),
        updated_at = excluded.updated_at
    `;
    },
  );

  const upsertHomeSnapshotFile = Effect.fn("BotSnapshotPlane.upsertHomeSnapshotFile")(function* (
    input: UpsertHomeSnapshotFileInput,
  ) {
    yield* sql`
      INSERT INTO bot_home_snapshot_files (
        bot_id, path, revision, sha256, bytes, updated_at
      ) VALUES (
        ${input.botId}, ${input.path}, ${input.revision}, ${input.sha256},
        ${input.bytes}, ${input.updatedAt}
      )
      ON CONFLICT(bot_id, path) DO UPDATE SET
        revision = MAX(bot_home_snapshot_files.revision, excluded.revision),
        sha256 = CASE
          WHEN excluded.revision >= bot_home_snapshot_files.revision THEN excluded.sha256
          ELSE bot_home_snapshot_files.sha256
        END,
        bytes = CASE
          WHEN excluded.revision >= bot_home_snapshot_files.revision THEN excluded.bytes
          ELSE bot_home_snapshot_files.bytes
        END,
        updated_at = CASE
          WHEN excluded.revision >= bot_home_snapshot_files.revision THEN excluded.updated_at
          ELSE bot_home_snapshot_files.updated_at
        END
    `;
  });

  const listHomeSnapshotFilePaths = Effect.fn("BotSnapshotPlane.listHomeSnapshotFilePaths")(
    function* (botId: string) {
      const rows = yield* sql<{ readonly path: string }>`
        SELECT path FROM bot_home_snapshot_files WHERE bot_id = ${botId}
      `;
      return rows.map((row) => row.path);
    },
  );

  const deleteHomeSnapshotFile = Effect.fn("BotSnapshotPlane.deleteHomeSnapshotFile")(function* (
    input: DeleteHomeFileSnapshotInput,
  ) {
    yield* sql`
      DELETE FROM bot_home_snapshot_files
      WHERE bot_id = ${input.botId} AND path = ${input.path}
    `;
  });

  return {
    readCoordinatorState,
    upsertCoordinatorStateRecovering,
    markCoordinatorStateActive,
    markCoordinatorStateRevoked,
    deleteCoordinatorState,
    replaceCoordinatorStateRow,
    updateCoordinatorHomeMachineId,
    insertCoordinatorStateIfAbsent,
    readBotState,
    upsertActivatedBotState,
    insertBotPlaceholderIfAbsent,
    updateBotStateEpoch,
    readChatId,
    readChatOwnerBotId,
    findOpenHomeChatId,
    readChatMetadataJson,
    readChatSnapshot,
    upsertChatSnapshot,
    insertChatSnapshot,
    updateChatSnapshotDetails,
    archiveChatSnapshot,
    closeChatSnapshot,
    ensureHomeChatSnapshot,
    readReadyChatBinding,
    closeReadyChatBindings,
    readLatestChatBinding,
    supersedeChatBinding,
    hasReadyChatBinding,
    upsertChatBindingSnapshot,
    revokeConversationSessionBindings,
    revokeEpochSessionBindings,
    revokeThreadSessionBindings,
    countActiveSessionBindings,
    listThreadSessionBindings,
    reactivateWorkSessionBinding,
    replaceReadinessSessionBinding,
    upsertSessionBindingSnapshot,
    upsertWorkSessionBinding,
    readHomeFileSnapshot,
    upsertHomeFileSnapshot,
    listHomeFilePaths,
    deleteHomeFileSnapshot,
    upsertHomeSnapshotState,
    upsertHomeSnapshotFile,
    listHomeSnapshotFilePaths,
    deleteHomeSnapshotFile,
  };
};

const make = Effect.gen(function* () {
  const database = yield* BotPersistence.BotDatabase;
  // The environment id is optional here so isolated harnesses (module tests, migration proofs)
  // can build the repository without a server graph. When present it is what the Home-authority
  // guard compares a recorded Home machine against.
  const environmentAtMake = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const localMachineIdAtMake = Option.isSome(environmentAtMake)
    ? yield* environmentAtMake.value.getEnvironmentId.pipe(
        Effect.map((id) => String(id)),
        Effect.orElseSucceed(() => null),
      )
    : null;
  const resolveLocalMachineId = Effect.fnUntraced(function* () {
    if (localMachineIdAtMake !== null) return localMachineIdAtMake;
    const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
    if (Option.isNone(environment)) return null;
    return yield* environment.value.getEnvironmentId.pipe(
      Effect.map((id) => String(id)),
      Effect.orElseSucceed(() => null),
    );
  });

  /**
   * One Home, one writer. Every local Home file write and memory undo runs this first, so a
   * machine that only executes for a moved bot can never mint a forked revision there.
   */
  const assertLocalHomeWriteWithSql = Effect.fn("BotRepository.assertLocalHomeWrite")(function* (
    sql: SqlClient.SqlClient,
    botId: string,
    operation: string,
  ) {
    const localMachineId = yield* resolveLocalMachineId();
    yield* assertLocalHomeWriter(sql, { botId, localMachineId, operation });
  });

  const transaction: BotRepository["Service"]["transaction"] = (operation, effect) =>
    database
      .transaction(effect)
      .pipe(
        Effect.mapError((cause) =>
          isBotRepositoryError(cause) ? cause : new BotRepositoryStorageError({ operation, cause }),
        ),
      );

  const getBotRequest: BotRepository["Service"]["getBotRequest"] = (input) =>
    runTransaction(
      database,
      "getBotRequest",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<BotRequestRow>`
          SELECT
            caller_namespace, operation, client_request_id, payload_digest, status,
            result_kind, result_id, result_json, created_at, updated_at
          FROM bot_requests
          WHERE caller_namespace = ${input.callerNamespace}
            AND operation = ${input.operation}
            AND client_request_id = ${input.clientRequestId}
          LIMIT 1
        `;
        const row = rows[0];
        return row === undefined ? null : toBotRequestRecord(row);
      }),
    );

  const completeBotRequest: BotRepository["Service"]["completeBotRequest"] = (input) =>
    runTransaction(
      database,
      "completeBotRequest",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const resultJson = serializeJson({ botId: input.botId, homeChatId: input.homeChatId });
        if (resultJson === null) {
          return yield* new BotValidationError({
            field: "completeBotRequest",
            reason: "result must be JSON-serializable",
          });
        }
        const updated = yield* sql<{ readonly client_request_id: string }>`
          UPDATE bot_requests
          SET
            status = 'completed',
            result_kind = 'bot',
            result_id = ${input.botId},
            result_json = ${resultJson},
            updated_at = ${nowIso}
          WHERE caller_namespace = ${input.callerNamespace}
            AND operation = ${input.operation}
            AND client_request_id = ${input.clientRequestId}
            AND payload_digest = ${input.payloadDigest}
            AND status = 'in_progress'
          RETURNING client_request_id
        `;
        if (updated.length === 0) {
          return yield* new BotRepositoryStorageError({
            operation: "completeBotRequest",
            cause: new Error(
              `No in-progress bot request ${input.clientRequestId} was reserved for this payload.`,
            ),
          });
        }
        yield* appendBotChangeWithSql(sql, {
          resourceKind: "bot",
          resourceId: input.botId,
          botId: input.botId,
          version: 1,
          deleted: false,
        });
      }),
    );

  const createBot: BotRepository["Service"]["createBot"] = (input) =>
    runTransaction(
      database,
      "createBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const name = input.name.trim();
        if (name.length === 0) {
          return yield* new BotValidationError({ field: "name", reason: "must not be empty" });
        }
        const explicitBotId = optionalTrimmed(input.botId);
        if (input.botId !== undefined && explicitBotId === null) {
          return yield* new BotValidationError({ field: "botId", reason: "must not be empty" });
        }
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        const templateId = optionalTrimmed(input.templateId);
        const defaultMachine = optionalTrimmed(input.defaultMachine);
        const mascot = optionalTrimmed(input.mascot);
        const activeEpoch = input.activeEpoch ?? 1;
        if (!Number.isInteger(activeEpoch) || activeEpoch < 1) {
          return yield* new BotValidationError({
            field: "activeEpoch",
            reason: "must be a positive integer",
          });
        }
        const projectBindings = yield* normalizeProjectBindings(input.projectBindings);
        let modelPreferences: BotModelPreferences | undefined;
        let modelPreferencesJson: string | null = null;
        if (input.modelPreferences !== undefined) {
          const decoded = yield* decodeBotModelPreferencesInput(input.modelPreferences);
          if (hasBotModelPreferences(decoded)) {
            modelPreferences = decoded;
            modelPreferencesJson = yield* encodeBotModelPreferencesInput(decoded);
          }
        }
        const requestJson = serializeJson({
          botId: explicitBotId,
          name,
          templateId,
          projectBindings,
          defaultMachine,
          activeEpoch,
          mascot,
          ...(modelPreferences === undefined ? {} : { modelPreferences }),
        });
        if (requestJson === null) {
          return yield* new BotValidationError({
            field: "createBot",
            reason: "request must be JSON-serializable",
          });
        }
        const callerNamespace = optionalTrimmed(input.callerNamespace) ?? "repository";
        const operation = optionalTrimmed(input.operation) ?? "bots.create";
        const payloadDigest =
          optionalTrimmed(input.payloadDigest) ??
          computeCanonicalPayloadDigest({
            operation,
            name,
            templateId,
            mascot,
            defaultMachine,
            activeEpoch,
            projectBindings,
            botId: explicitBotId,
            ...(modelPreferences === undefined ? {} : { modelPreferences }),
          });
        const nowIso = DateTime.formatIso(yield* DateTime.now);

        if (clientRequestId !== null) {
          const existingRows = yield* sql<BotRequestRow>`
            SELECT
              caller_namespace, operation, client_request_id, payload_digest, status,
              result_kind, result_id, result_json, created_at, updated_at
            FROM bot_requests
            WHERE caller_namespace = ${callerNamespace}
              AND operation = ${operation}
              AND client_request_id = ${clientRequestId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (existing.payload_digest !== payloadDigest) {
              return yield* new BotIdempotencyConflictError({
                entity: "bot",
                clientRequestId,
                existingId: botRequestResultBotId(existing) ?? existing.result_json ?? "",
              });
            }
            if (existing.status === "completed") {
              const existingBotId = botRequestResultBotId(existing);
              if (existingBotId === null) {
                return yield* new BotRepositoryStorageError({
                  operation: "createBot",
                  cause: new Error(`Completed bot request ${clientRequestId} has no botId.`),
                });
              }
              return yield* toBotRecord(yield* requireBotRow(sql, existingBotId));
            }
            return yield* new BotConflictError({
              entity: "bot",
              id: existing.client_request_id,
              reason: "create request is already in progress",
            });
          }
          const reserved = yield* sql<{ readonly client_request_id: string }>`
            INSERT INTO bot_requests (
              caller_namespace, operation, client_request_id, payload_digest, status,
              created_at, updated_at
            ) VALUES (
              ${callerNamespace}, ${operation}, ${clientRequestId}, ${payloadDigest},
              'in_progress', ${nowIso}, ${nowIso}
            )
            ON CONFLICT (caller_namespace, operation, client_request_id) DO NOTHING
            RETURNING client_request_id
          `;
          if (reserved.length === 0) {
            const racedRows = yield* sql<BotRequestRow>`
              SELECT
                caller_namespace, operation, client_request_id, payload_digest, status,
                result_kind, result_id, result_json, created_at, updated_at
              FROM bot_requests
              WHERE caller_namespace = ${callerNamespace}
                AND operation = ${operation}
                AND client_request_id = ${clientRequestId}
              LIMIT 1
            `;
            const raced = racedRows[0];
            if (raced !== undefined && raced.payload_digest !== payloadDigest) {
              return yield* new BotIdempotencyConflictError({
                entity: "bot",
                clientRequestId,
                existingId: botRequestResultBotId(raced) ?? raced.result_json ?? "",
              });
            }
            return yield* new BotConflictError({
              entity: "bot",
              id: clientRequestId,
              reason: "create request was reserved concurrently",
            });
          }
        }

        const botId = explicitBotId ?? newId("bot");
        if (explicitBotId !== null) {
          const duplicateRows = yield* sql<{ readonly bot_id: string }>`
            SELECT bot_id FROM bots WHERE bot_id = ${botId} LIMIT 1
          `;
          if (duplicateRows[0] !== undefined) {
            return yield* new BotConflictError({
              entity: "bot",
              id: botId,
              reason: "bot already exists",
            });
          }
        }

        const projectBindingsJson = serializeJson(projectBindings) ?? "[]";
        // The legacy unique index on `bots.client_request_id` is not namespace scoped, so only
        // the repository's legacy default namespace keeps populating it; `bot_requests` is the
        // authoritative dedupe ledger for every caller namespace.
        const storedClientRequestId = callerNamespace === "repository" ? clientRequestId : null;
        yield* sql`
          INSERT INTO bots (
            bot_id,
            name,
            created_at,
            updated_at,
            active_epoch,
            client_request_id,
            create_request_json,
            template_id,
            status,
            paused_at,
            default_machine,
            project_bindings_json,
            model_preferences_json,
            mascot
          ) VALUES (
            ${botId},
            ${name},
            ${nowIso},
            ${nowIso},
            ${activeEpoch},
            ${storedClientRequestId},
            ${storedClientRequestId === null ? null : requestJson},
            ${templateId},
            'active',
            NULL,
            ${defaultMachine},
            ${projectBindingsJson},
            ${modelPreferencesJson},
            ${mascot}
          )
        `;
        const row = yield* requireBotRow(sql, botId);

        const homeChatId = newId("chat");
        yield* sql`
          INSERT INTO chats (
            chat_id,
            bot_id,
            kind,
            title,
            status,
            parent_chat_id,
            metadata_json,
            created_epoch,
            created_at,
            updated_at,
            archived_at,
            closed_at
          ) VALUES (
            ${homeChatId},
            ${botId},
            'home',
            'Home',
            'open',
            NULL,
            '{}',
            ${activeEpoch},
            ${nowIso},
            ${nowIso},
            NULL,
            NULL
          )
        `;
        if (clientRequestId !== null && input.deferRequestCompletion !== true) {
          const resultJson = serializeJson({ botId, homeChatId });
          if (resultJson === null) {
            return yield* new BotRepositoryStorageError({
              operation: "createBot",
              cause: new Error("bot request result must be JSON-serializable"),
            });
          }
          yield* sql`
            UPDATE bot_requests
            SET
              status = 'completed',
              result_kind = 'bot',
              result_id = ${botId},
              result_json = ${resultJson},
              updated_at = ${nowIso}
            WHERE caller_namespace = ${callerNamespace}
              AND operation = ${operation}
              AND client_request_id = ${clientRequestId}
              AND payload_digest = ${payloadDigest}
              AND status = 'in_progress'
          `;
        }
        if (input.deferRequestCompletion !== true) {
          yield* appendBotChangeWithSql(sql, {
            resourceKind: "bot",
            resourceId: botId,
            botId,
            version: Number(row.lifecycle_version ?? 1),
            deleted: false,
          });
        }
        return yield* toBotRecord(row);
      }),
    );

  const getBot: BotRepository["Service"]["getBot"] = (botId) =>
    runTransaction(
      database,
      "getBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* toBotRecord(yield* requireBotRow(sql, botId));
      }),
    );

  const listBots: BotRepository["Service"]["listBots"] = () =>
    runTransaction(
      database,
      "listBots",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<BotRow>`
          SELECT * FROM bots ORDER BY created_at ASC, bot_id ASC
        `;
        return yield* Effect.forEach(rows, toBotRecord);
      }),
    );

  const updateBot: BotRepository["Service"]["updateBot"] = (input) =>
    runTransaction(
      database,
      "updateBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* requireBotRow(sql, input.botId);
        const name = input.name === undefined ? current.name : input.name.trim();
        if (name.length === 0) {
          return yield* new BotValidationError({ field: "name", reason: "must not be empty" });
        }
        const templateId =
          input.templateId === undefined ? current.template_id : optionalTrimmed(input.templateId);
        const defaultMachine =
          input.defaultMachine === undefined
            ? current.default_machine
            : optionalTrimmed(input.defaultMachine);
        const mascot = input.mascot === undefined ? current.mascot : optionalTrimmed(input.mascot);
        const projectBindings =
          input.projectBindings === undefined
            ? parseProjectBindings(current.project_bindings_json)
            : yield* normalizeProjectBindings(input.projectBindings);
        const activeEpoch = input.activeEpoch ?? Number(current.active_epoch);
        if (!Number.isInteger(activeEpoch) || activeEpoch < 1) {
          return yield* new BotValidationError({
            field: "activeEpoch",
            reason: "must be a positive integer",
          });
        }
        const status = input.status === undefined ? toBotStatus(current.status) : input.status;
        if (!(BOT_STATUSES as ReadonlyArray<string>).includes(status)) {
          return yield* new BotValidationError({ field: "status", reason: "is not a bot status" });
        }
        const folderId =
          input.folderId === undefined
            ? (current.folder_id ?? null)
            : optionalTrimmed(input.folderId);
        if (folderId !== null) {
          const folderRows = yield* sql<{ readonly folder_id: string }>`
            SELECT folder_id FROM bot_folders WHERE folder_id = ${folderId} LIMIT 1
          `;
          if (folderRows.length === 0) {
            return yield* new BotValidationError({
              field: "folderId",
              reason: "folder does not exist",
            });
          }
        }
        const position =
          input.position === undefined
            ? current.position === undefined || current.position === null
              ? null
              : Number(current.position)
            : input.position;
        if (position !== null && !Number.isInteger(position)) {
          return yield* new BotValidationError({
            field: "position",
            reason: "must be an integer or null",
          });
        }
        const pinned =
          input.pinned === undefined ? Number(current.pinned ?? 0) === 1 : input.pinned;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const pausedAt =
          status === "paused"
            ? toBotStatus(current.status) === "paused"
              ? current.paused_at
              : nowIso
            : null;
        const projectBindingsJson = serializeJson(projectBindings) ?? "[]";
        let modelPreferencesJson = current.model_preferences_json ?? null;
        if (input.modelPreferences !== undefined) {
          const patch = yield* decodeBotModelPreferencesInput(input.modelPreferences);
          if (hasBotModelPreferences(patch)) {
            const currentPreferences = yield* parseStoredBotModelPreferences(
              current.model_preferences_json,
            );
            modelPreferencesJson = yield* encodeBotModelPreferencesInput(
              mergeBotModelPreferences(currentPreferences, patch),
            );
          }
        }
        const updated = yield* sql<BotRow>`
          UPDATE bots
          SET
            name = ${name},
            template_id = ${templateId},
            default_machine = ${defaultMachine},
            mascot = ${mascot},
            project_bindings_json = ${projectBindingsJson},
            model_preferences_json = ${modelPreferencesJson},
            active_epoch = ${activeEpoch},
            status = ${status},
            paused_at = ${pausedAt},
            folder_id = ${folderId},
            position = ${position},
            pinned = ${pinned ? 1 : 0},
            updated_at = ${nowIso}
          WHERE bot_id = ${input.botId}
          RETURNING *
        `;
        const row = updated[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "bot", id: input.botId });
        }
        yield* appendBotChangeWithSql(sql, {
          resourceKind: "bot",
          resourceId: input.botId,
          botId: input.botId,
          version: Number(row.lifecycle_version ?? current.lifecycle_version ?? 1),
          deleted: false,
        });
        return yield* toBotRecord(row);
      }),
    );

  const pauseBot: BotRepository["Service"]["pauseBot"] = (botId) =>
    runTransaction(
      database,
      "pauseBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* requireBotRow(sql, botId);
        if (toBotStatus(current.status) === "paused") return yield* toBotRecord(current);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const updated = yield* sql<BotRow>`
          UPDATE bots
          SET status = 'paused', paused_at = ${nowIso}, updated_at = ${nowIso}
          WHERE bot_id = ${botId}
          RETURNING *
        `;
        const row = updated[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "bot", id: botId });
        }
        yield* appendBotChangeWithSql(sql, {
          resourceKind: "bot",
          resourceId: botId,
          botId,
          version: Number(row.lifecycle_version ?? current.lifecycle_version ?? 1),
          deleted: false,
        });
        return yield* toBotRecord(row);
      }),
    );

  const deleteBot: BotRepository["Service"]["deleteBot"] = (botId) => {
    const secretRefs: Array<string> = [];
    return runTransaction(
      database,
      "deleteBot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const existingRows = yield* sql<BotRow>`
          SELECT * FROM bots WHERE bot_id = ${botId} LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing === undefined) return false;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const blockers: Array<BotDeleteBlocker> = [];
        const hasItems = yield* tableExistsWithSql(sql, "items");
        const ownerItemRows = yield* sql<{
          readonly item_id: string;
          readonly number: number;
          readonly title: string;
          readonly status: string;
        }>`
          SELECT item_id, number, title, status
          FROM items
          WHERE bot_id = ${botId}
            AND assignee_kind = 'owner'
            AND status NOT IN ('done', 'canceled')
          ORDER BY number ASC, item_id ASC
        `;
        for (const row of ownerItemRows) {
          blockers.push({
            kind: "owner_item",
            itemId: row.item_id,
            number: Number(row.number),
            title: row.title,
            status: row.status,
          });
        }
        if (yield* tableExistsWithSql(sql, "bot_workers")) {
          const hasDispatchStatus = yield* tableHasColumnWithSql(
            sql,
            "bot_workers",
            "dispatch_status",
          );
          const hasTargetEnvironment = yield* tableHasColumnWithSql(
            sql,
            "bot_workers",
            "target_environment_id",
          );
          const hasThreadControl = yield* tableExistsWithSql(sql, "bot_thread_control");
          const workerEnvironment = hasTargetEnvironment
            ? sql`COALESCE(NULLIF(w.target_environment_id, ''), w.worker_environment_id)`
            : sql`w.worker_environment_id`;
          const workerRows = yield* sql<{
            readonly worker_id: string;
            readonly item_id: string;
            readonly worker_thread_id: string;
            readonly dispatch_status: string | null;
            readonly item_status: string | null;
            readonly item_bot_id: string | null;
          }>`
            SELECT
              w.worker_id,
              w.item_id,
              w.worker_thread_id,
              ${hasDispatchStatus ? sql`w.dispatch_status` : sql`'planned'`} AS dispatch_status,
              i.status AS item_status,
              i.bot_id AS item_bot_id
            FROM bot_workers AS w
            LEFT JOIN items AS i ON i.item_id = w.item_id
            WHERE w.bot_id = ${botId}
              ${
                hasDispatchStatus
                  ? sql`AND COALESCE(w.dispatch_status, 'planned') NOT IN ('failed', 'blocked')`
                  : sql``
              }
              AND i.item_id IS NOT NULL
              ${
                hasThreadControl
                  ? sql`
                    AND NOT EXISTS (
                      SELECT 1 FROM bot_thread_control AS tc
                      WHERE tc.environment_id = ${workerEnvironment}
                        AND tc.thread_id = w.worker_thread_id
                        AND tc.state <> 'bot_managed'
                    )
                  `
                  : sql``
              }
            ORDER BY w.created_at ASC, w.worker_id ASC
          `;
          for (const row of workerRows) {
            blockers.push({
              kind: "active_worker",
              workerId: row.worker_id,
              itemId: row.item_id,
              workerThreadId: row.worker_thread_id,
              status: row.dispatch_status ?? "planned",
            });
          }
        }
        if (
          (yield* tableExistsWithSql(sql, "connector_accounts")) &&
          (yield* tableExistsWithSql(sql, "waits"))
        ) {
          const hasChats = yield* tableExistsWithSql(sql, "chats");
          const connectorRows = yield* sql<{
            readonly account_id: string;
            readonly platform: string;
            readonly external_account_id: string;
            readonly status: string;
          }>`
            SELECT ca.account_id, ca.platform, ca.external_account_id, ca.status
            FROM connector_accounts AS ca
            WHERE ca.bot_id = ${botId}
              AND ca.status = 'paired'
              AND (
                EXISTS (
                  SELECT 1
                  FROM waits AS w
                  WHERE w.status = 'active'
                    AND w.item_id IS NOT NULL
                    AND json_valid(w.metadata_json) = 1
                    AND (
                      json_extract(w.metadata_json, '$.accountId') = ca.account_id
                      OR json_extract(w.metadata_json, '$.connectorAccountId') = ca.account_id
                      OR json_extract(w.metadata_json, '$.externalAccountId') = ca.external_account_id
                      OR (
                        (
                          json_extract(w.metadata_json, '$.platform') = ca.platform
                          OR json_extract(w.metadata_json, '$.connectorPlatform') = ca.platform
                          OR json_extract(w.metadata_json, '$.channel') = ca.platform
                        )
                        AND COALESCE(json_extract(w.metadata_json, '$.accountId'), '') IN ('', ca.account_id)
                        AND COALESCE(json_extract(w.metadata_json, '$.connectorAccountId'), '') IN ('', ca.account_id)
                        AND COALESCE(json_extract(w.metadata_json, '$.externalAccountId'), '') IN ('', ca.external_account_id)
                      )
                    )
                )
                ${
                  hasChats
                    ? sql`
                      OR EXISTS (
                        SELECT 1
                        FROM chats AS c
                        JOIN items AS i ON i.chat_id = c.chat_id
                        WHERE c.bot_id = ${botId}
                          AND c.kind = 'external'
                          AND c.status = 'open'
                          AND i.bot_id = ${botId}
                          AND i.status NOT IN ('done', 'canceled')
                          AND json_valid(c.metadata_json) = 1
                          AND (
                            json_extract(c.metadata_json, '$.accountId') = ca.account_id
                            OR json_extract(c.metadata_json, '$.connectorAccountId') = ca.account_id
                            OR json_extract(c.metadata_json, '$.externalAccountId') = ca.external_account_id
                            OR (
                              (
                                json_extract(c.metadata_json, '$.platform') = ca.platform
                                OR json_extract(c.metadata_json, '$.connectorPlatform') = ca.platform
                                OR json_extract(c.metadata_json, '$.channel') = ca.platform
                              )
                              AND COALESCE(json_extract(c.metadata_json, '$.accountId'), '') IN ('', ca.account_id)
                              AND COALESCE(json_extract(c.metadata_json, '$.connectorAccountId'), '') IN ('', ca.account_id)
                              AND COALESCE(json_extract(c.metadata_json, '$.externalAccountId'), '') IN ('', ca.external_account_id)
                            )
                          )
                      )
                    `
                    : sql``
                }
              )
            ORDER BY ca.platform ASC, ca.account_id ASC
          `;
          for (const row of connectorRows) {
            blockers.push({
              kind: "connector_account",
              platform: row.platform,
              accountId: row.account_id,
              externalAccountId: row.external_account_id,
              status: row.status,
            });
          }
        }
        const waitsToRebind: Array<{
          readonly waitId: string;
          readonly targetBotId: string;
          readonly targetChatId: string | null;
          readonly version: number;
        }> = [];
        if (hasItems && (yield* tableExistsWithSql(sql, "waits"))) {
          const hasPrWatches = yield* tableExistsWithSql(sql, "bot_pr_watches");
          const activeWatchWaitIds = new Set<string>();
          if (hasPrWatches) {
            const watchRows = yield* sql<{ readonly wait_id: string }>`
              SELECT DISTINCT wait_id FROM bot_pr_watches WHERE status = 'active'
            `;
            for (const row of watchRows) activeWatchWaitIds.add(row.wait_id);
          }
          const hasChatRuns = yield* tableExistsWithSql(sql, "chat_runs");
          const hasRunOutcomes = yield* tableExistsWithSql(sql, "bot_run_outcomes");
          const runOutcomesHasResultState =
            hasRunOutcomes &&
            (yield* tableHasColumnWithSql(sql, "bot_run_outcomes", "result_state"));
          const runOutcomesHasChatId =
            hasRunOutcomes && (yield* tableHasColumnWithSql(sql, "bot_run_outcomes", "chat_id"));
          const hasChatBindings = yield* tableExistsWithSql(sql, "chat_bindings");
          const chatHasActiveRun = Effect.fn("BotRepository.deleteBot.chatHasActiveRun")(function* (
            chatId: string,
          ) {
            if (hasChatRuns) {
              const activeChatRuns = yield* sql<{ readonly chat_id: string }>`
                  SELECT chat_id
                  FROM chat_runs
                  WHERE chat_id = ${chatId}
                    AND status IN ('queued', 'running', 'waiting')
                  LIMIT 1
                `;
              if (activeChatRuns.length > 0) return true;
            }
            if (hasRunOutcomes && runOutcomesHasResultState) {
              if (runOutcomesHasChatId) {
                const activeOutcomes = yield* sql<{ readonly outcome_id: string }>`
                    SELECT outcome_id
                    FROM bot_run_outcomes
                    WHERE chat_id = ${chatId}
                      AND result_state IN ('pending', 'unknown')
                    LIMIT 1
                  `;
                if (activeOutcomes.length > 0) return true;
              } else if (hasChatBindings) {
                const activeOutcomes = yield* sql<{ readonly outcome_id: string }>`
                    SELECT o.outcome_id
                    FROM bot_run_outcomes AS o
                    JOIN chat_bindings AS cb
                      ON cb.environment_id = o.environment_id
                     AND cb.thread_id = o.thread_id
                    WHERE cb.chat_id = ${chatId}
                      AND o.result_state IN ('pending', 'unknown')
                    LIMIT 1
                  `;
                if (activeOutcomes.length > 0) return true;
              }
            }
            return false;
          });
          const waitRows = yield* sql<{
            readonly wait_id: string;
            readonly bot_id: string;
            readonly chat_id: string | null;
            readonly item_id: string;
            readonly kind: string;
            readonly reason: string;
            readonly metadata_json: string;
            readonly item_bot_id: string;
            readonly item_chat_id: string | null;
            readonly item_assignee_kind: string;
          }>`
            SELECT
              w.wait_id,
              w.bot_id,
              w.chat_id,
              w.item_id,
              w.kind,
              w.reason,
              w.metadata_json,
              i.bot_id AS item_bot_id,
              i.chat_id AS item_chat_id,
              i.assignee_kind AS item_assignee_kind
            FROM waits AS w
            JOIN items AS i ON i.item_id = w.item_id
            WHERE w.bot_id = ${botId}
              AND w.status = 'active'
              AND i.bot_id <> ${botId}
            ORDER BY w.created_at ASC, w.wait_id ASC
          `;
          const connectorMetadataKeys = [
            "accountId",
            "connectorAccountId",
            "externalAccountId",
            "platform",
            "connectorPlatform",
            "channel",
          ] as const;
          for (const row of waitRows) {
            const metadata = parseJsonObject(row.metadata_json);
            const hasOrigin = metadata.origin !== undefined && metadata.origin !== null;
            const hasConnectorMetadata = connectorMetadataKeys.some((key) => {
              const value = metadata[key];
              return typeof value === "string" && value.trim().length > 0;
            });
            const explicitAsk = typeof metadata.ask === "string" ? metadata.ask : null;
            const effectiveKind = explicitAsk ?? row.kind;
            const isIndependentOwnerQuestion =
              effectiveKind === "decision" ||
              effectiveKind === "question" ||
              effectiveKind === "input" ||
              effectiveKind === "clarification" ||
              effectiveKind === "owner-action" ||
              effectiveKind === "owner" ||
              effectiveKind === "needs_you" ||
              (effectiveKind === "approval" &&
                explicitAsk !== null &&
                explicitAsk.trim().length > 0);
            let hasActiveRun = false;
            if (row.chat_id !== null) {
              hasActiveRun = yield* chatHasActiveRun(row.chat_id);
            }
            const safeToRebind =
              !hasOrigin &&
              !activeWatchWaitIds.has(row.wait_id) &&
              !hasConnectorMetadata &&
              isIndependentOwnerQuestion &&
              !hasActiveRun;
            if (safeToRebind) {
              let targetChatId: string | null = null;
              if (row.item_assignee_kind === "bot" && row.item_chat_id !== null) {
                const chatRows = yield* sql<{ readonly chat_id: string }>`
                  SELECT chat_id
                  FROM chats
                  WHERE chat_id = ${row.item_chat_id}
                    AND bot_id = ${row.item_bot_id}
                    AND kind IN ('home', 'side')
                    AND status = 'open'
                  LIMIT 1
                `;
                targetChatId = chatRows[0]?.chat_id ?? null;
              }
              const metadataVersion =
                typeof metadata.version === "number" &&
                Number.isInteger(metadata.version) &&
                metadata.version >= 0
                  ? metadata.version
                  : 1;
              waitsToRebind.push({
                waitId: row.wait_id,
                targetBotId: row.item_bot_id,
                targetChatId,
                version: metadataVersion,
              });
            } else {
              blockers.push({
                kind: "active_wait",
                waitId: row.wait_id,
                itemId: row.item_id,
                itemBotId: row.item_bot_id,
                waitKind: row.kind,
                reason: row.reason,
                resolution: "Resolve or cancel this wait before deleting the original bot.",
              });
            }
          }
        }
        if (hasItems && (yield* tableExistsWithSql(sql, "bot_pr_watches"))) {
          const prWatchRows = yield* sql<{
            readonly watch_id: string;
            readonly item_id: string;
            readonly pr_key: string;
            readonly item_bot_id: string;
          }>`
            SELECT
              pw.watch_id,
              pw.item_id,
              pw.pr_key,
              i.bot_id AS item_bot_id
            FROM bot_pr_watches AS pw
            JOIN items AS i ON i.item_id = pw.item_id
            WHERE pw.bot_id = ${botId}
              AND pw.status = 'active'
              AND i.bot_id <> ${botId}
            ORDER BY pw.created_at ASC, pw.watch_id ASC
          `;
          for (const row of prWatchRows) {
            blockers.push({
              kind: "active_pr_watch",
              watchId: row.watch_id,
              itemId: row.item_id,
              itemBotId: row.item_bot_id,
              prKey: row.pr_key,
              resolution: "End or cancel this PR watch before deleting the original bot.",
            });
          }
        }
        if (hasItems && (yield* tableExistsWithSql(sql, "automations"))) {
          const automationRows = yield* sql<{
            readonly automation_id: string;
            readonly kind: string;
            readonly name: string;
            readonly item_id: string;
            readonly item_bot_id: string;
          }>`
            SELECT
              a.automation_id,
              a.kind,
              a.name,
              i.item_id,
              i.bot_id AS item_bot_id
            FROM automations AS a
            JOIN items AS i ON i.item_id = CASE
              WHEN json_valid(a.config_json) = 1 THEN COALESCE(
                NULLIF(json_extract(a.config_json, '$.itemId'), ''),
                NULLIF(json_extract(a.config_json, '$.once.itemId'), '')
              )
              ELSE NULL
            END
            WHERE a.bot_id = ${botId}
              AND a.enabled = 1
              AND a.status = 'active'
              AND json_valid(a.config_json) = 1
              AND i.bot_id <> ${botId}
            ORDER BY a.created_at ASC, a.automation_id ASC
          `;
          for (const row of automationRows) {
            blockers.push({
              kind: "active_item_automation",
              automationId: row.automation_id,
              itemId: row.item_id,
              itemBotId: row.item_bot_id,
              automationKind: row.kind,
              name: row.name,
              resolution:
                "Pause, archive, or delete this automation before deleting the original bot.",
            });
          }
        }
        if (blockers.length > 0) {
          return yield* new BotDeleteBlockedError({ botId, blockers });
        }
        for (const entry of waitsToRebind) {
          yield* sql`
            UPDATE waits
            SET bot_id = ${entry.targetBotId}, chat_id = ${entry.targetChatId}, updated_at = ${nowIso}
            WHERE wait_id = ${entry.waitId}
              AND bot_id = ${botId}
              AND status = 'active'
          `;
          yield* appendBotChangeWithSql(sql, {
            resourceKind: "wait",
            resourceId: entry.waitId,
            botId: entry.targetBotId,
            version: entry.version,
            deleted: false,
          });
        }
        // Deleting a Bot retires work that could still run, but never its audit history: only
        // rows in a non-terminal state are moved to a terminal one, so completed runs, sent
        // connector intents and finished handoffs keep their original evidence.
        if (yield* tableExistsWithSql(sql, "bot_group_members")) {
          yield* sql`
            UPDATE bot_group_members
            SET active = 0, left_at = COALESCE(left_at, ${nowIso})
            WHERE bot_id = ${botId} AND active = 1
          `;
        }
        // Retired before the release below so a retired action also drops its claim lease and
        // records why it will never be dispatched.
        if (yield* tableExistsWithSql(sql, "bot_outbox_actions")) {
          yield* sql`
            UPDATE bot_outbox_actions
            SET
              status = 'cancelled',
              lease_id = NULL,
              lease_expires_at = NULL,
              last_error = COALESCE(last_error, 'bot_deleted'),
              updated_at = ${nowIso}
            WHERE bot_id = ${botId} AND status IN ('pending', 'claimed')
          `;
        }
        if (yield* tableExistsWithSql(sql, "bot_handoffs")) {
          if (yield* tableHasColumnWithSql(sql, "bot_handoffs", "error_message")) {
            yield* sql`
              UPDATE bot_handoffs
              SET
                status = 'failed',
                error_message = COALESCE(error_message, 'bot_deleted'),
                updated_at = ${nowIso}
              WHERE bot_id = ${botId} AND status IN ('pending', 'pending_delivery')
            `;
          } else {
            yield* sql`
              UPDATE bot_handoffs
              SET
                status = 'failed',
                failure_reason = COALESCE(failure_reason, 'bot_deleted'),
                updated_at = ${nowIso}
              WHERE bot_id = ${botId} AND status IN ('pending', 'pending_delivery')
            `;
          }
        }
        if (yield* tableExistsWithSql(sql, "bot_automation_runs")) {
          yield* sql`
            UPDATE bot_automation_runs
            SET
              status = 'cancelled',
              error_code = COALESCE(error_code, 'bot_deleted'),
              error_message = COALESCE(error_message, 'Bot deleted'),
              finished_at = COALESCE(finished_at, ${nowIso}),
              updated_at = ${nowIso}
            WHERE bot_id = ${botId} AND status IN ('pending', 'dispatching', 'dispatched')
          `;
        }
        if (yield* tableExistsWithSql(sql, "bot_run_outcomes")) {
          // Deleting a bot retires only the results that could still change; a terminal result is
          // audit history and keeps its verdict (V9 result model, spec §19.2).
          yield* sql`
            UPDATE bot_run_outcomes
            SET
              result_state = 'interrupted',
              result_revision = result_revision + 1,
              error_code = COALESCE(error_code, 'bot_deleted'),
              settled_at = COALESCE(settled_at, ${nowIso}),
              next_check_at = NULL,
              updated_at = ${nowIso}
            WHERE bot_id = ${botId} AND result_state IN ('pending', 'unknown')
          `;
        }
        // Connector accounts cascade with the bot, so their unsent intents are failed while the
        // accounts still exist to name them.
        if (
          (yield* tableExistsWithSql(sql, "bot_connector_outbound_intents")) &&
          (yield* tableExistsWithSql(sql, "connector_accounts"))
        ) {
          if (yield* tableHasColumnWithSql(sql, "bot_connector_outbound_intents", "last_error")) {
            yield* sql`
              UPDATE bot_connector_outbound_intents
              SET
                status = 'failed',
                last_error = COALESCE(last_error, 'bot_deleted'),
                updated_at = ${nowIso}
              WHERE status = 'pending'
                AND account_id IN (SELECT account_id FROM connector_accounts WHERE bot_id = ${botId})
            `;
          } else {
            yield* sql`
              UPDATE bot_connector_outbound_intents
              SET status = 'failed', updated_at = ${nowIso}
              WHERE status = 'pending'
                AND account_id IN (SELECT account_id FROM connector_accounts WHERE bot_id = ${botId})
            `;
          }
        }
        yield* releaseAllForBotWithSql(sql, botId);
        if (yield* tableExistsWithSql(sql, "bot_coordinator_state")) {
          yield* sql`DELETE FROM bot_coordinator_state WHERE bot_id = ${botId}`;
        }
        if (yield* tableExistsWithSql(sql, "bot_switch_log")) {
          yield* sql`DELETE FROM bot_switch_log WHERE bot_id = ${botId}`;
        }
        if (yield* tableExistsWithSql(sql, "bot_switch_preflights")) {
          yield* sql`DELETE FROM bot_switch_preflights WHERE bot_id = ${botId}`;
        }
        if (yield* tableExistsWithSql(sql, "bot_inflight_actions")) {
          yield* sql`DELETE FROM bot_inflight_actions WHERE bot_id = ${botId}`;
        }
        if (yield* tableExistsWithSql(sql, "bot_dispatches")) {
          yield* sql`DELETE FROM bot_dispatches WHERE bot_id = ${botId}`;
        }
        if (yield* tableExistsWithSql(sql, "bot_home_snapshot_state")) {
          yield* sql`DELETE FROM bot_home_snapshot_state WHERE bot_id = ${botId}`;
        }
        if (yield* tableExistsWithSql(sql, "bot_home_snapshot_files")) {
          yield* sql`DELETE FROM bot_home_snapshot_files WHERE bot_id = ${botId}`;
        }
        if (yield* tableExistsWithSql(sql, "bot_home_conflicts")) {
          yield* sql`DELETE FROM bot_home_conflicts WHERE bot_id = ${botId}`;
        }
        if (yield* tableExistsWithSql(sql, "bot_webhooks")) {
          const webhookRows = yield* sql<{
            readonly token_ref: string;
            readonly hmac_secret_ref: string | null;
          }>`
            SELECT token_ref, hmac_secret_ref FROM bot_webhooks WHERE bot_id = ${botId}
          `;
          for (const webhookRow of webhookRows) {
            secretRefs.push(webhookRow.token_ref);
            if (webhookRow.hmac_secret_ref !== null) secretRefs.push(webhookRow.hmac_secret_ref);
          }
        }
        const deleted = yield* sql<{ readonly bot_id: string }>`
          DELETE FROM bots WHERE bot_id = ${botId} RETURNING bot_id
        `;
        if (deleted.length === 0) return false;
        yield* appendBotChangeWithSql(sql, {
          resourceKind: "bot",
          resourceId: botId,
          botId,
          version: Number(existing.lifecycle_version ?? 1),
          deleted: true,
        });
        return true;
      }),
    ).pipe(
      Effect.flatMap((deleted) =>
        deleted
          ? removeBotWebhookSecrets(secretRefs, { operation: "deleteBot", botId }).pipe(
              Effect.as(true),
            )
          : Effect.succeed(false),
      ),
    );
  };

  const listFolders: BotRepository["Service"]["listFolders"] = () =>
    runTransaction(
      database,
      "listFolders",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<BotFolderRow>`
          SELECT *
          FROM bot_folders
          ORDER BY position ASC, created_at ASC, folder_id ASC
        `;
        return rows.map(toBotFolderRecord);
      }),
    );

  const upsertFolder: BotRepository["Service"]["upsertFolder"] = (input) =>
    runTransaction(
      database,
      "upsertFolder",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const name = input.name.trim();
        if (name.length === 0) {
          return yield* new BotValidationError({ field: "name", reason: "must not be empty" });
        }
        const explicitFolderId = optionalTrimmed(input.folderId);
        if (input.folderId !== undefined && explicitFolderId === null) {
          return yield* new BotValidationError({
            field: "folderId",
            reason: "must not be empty",
          });
        }
        if (input.position !== undefined && !Number.isInteger(input.position)) {
          return yield* new BotValidationError({
            field: "position",
            reason: "must be an integer",
          });
        }
        const folderId = explicitFolderId ?? newId("folder");
        const existingRows = yield* sql<BotFolderRow>`
          SELECT * FROM bot_folders WHERE folder_id = ${folderId} LIMIT 1
        `;
        const existing = existingRows[0];
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        if (existing === undefined) {
          yield* sql`
            INSERT INTO bot_folders (
              folder_id, name, position, collapsed, created_at, updated_at
            ) VALUES (
              ${folderId},
              ${name},
              ${input.position ?? 0},
              ${input.collapsed === true ? 1 : 0},
              ${nowIso},
              ${nowIso}
            )
          `;
        } else {
          const position = input.position ?? Number(existing.position);
          const collapsed =
            input.collapsed === undefined
              ? Number(existing.collapsed) === 1
                ? 1
                : 0
              : input.collapsed === true
                ? 1
                : 0;
          yield* sql`
            UPDATE bot_folders
            SET
              name = ${name},
              position = ${position},
              collapsed = ${collapsed},
              updated_at = ${nowIso}
            WHERE folder_id = ${folderId}
          `;
        }
        const rows = yield* sql<BotFolderRow>`
          SELECT * FROM bot_folders WHERE folder_id = ${folderId} LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* new BotRepositoryStorageError({
            operation: "upsertFolder",
            cause: new Error(`Folder ${folderId} disappeared after upsert.`),
          });
        }
        return toBotFolderRecord(row);
      }),
    );

  const deleteFolder: BotRepository["Service"]["deleteFolder"] = (folderId) =>
    runTransaction(
      database,
      "deleteFolder",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const normalized = folderId.trim();
        if (normalized.length === 0) {
          return yield* new BotValidationError({
            field: "folderId",
            reason: "must not be empty",
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const affectedBots = yield* sql<{
          readonly bot_id: string;
          readonly lifecycle_version: number | null;
        }>`
          SELECT bot_id, lifecycle_version FROM bots WHERE folder_id = ${normalized}
        `;
        yield* sql`
          UPDATE bots
          SET folder_id = NULL, updated_at = ${nowIso}
          WHERE folder_id = ${normalized}
        `;
        for (const row of affectedBots) {
          yield* appendBotChangeWithSql(sql, {
            resourceKind: "bot",
            resourceId: row.bot_id,
            botId: row.bot_id,
            version: Number(row.lifecycle_version ?? 1),
            deleted: false,
          });
        }
        const deleted = yield* sql<{ readonly folder_id: string }>`
          DELETE FROM bot_folders WHERE folder_id = ${normalized} RETURNING folder_id
        `;
        if (deleted.length === 0) return false;
        // Folders have no row of their own in the change feed; a bot-kind change is what makes
        // every connected client reload its bot list (placements included) right away.
        yield* appendBotChangeWithSql(sql, {
          resourceKind: "bot",
          resourceId: normalized,
          botId: null,
          version: 1,
          deleted: true,
        });
        return true;
      }),
    );

  const createChat: BotRepository["Service"]["createChat"] = (input) =>
    runTransaction(
      database,
      "createChat",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (!(CHAT_KINDS as ReadonlyArray<string>).includes(input.kind)) {
          return yield* new BotValidationError({
            field: "kind",
            reason: "must be a chat kind",
          });
        }
        const bot = yield* requireBotRow(sql, input.botId);
        const parentChatId = optionalTrimmed(input.parentChatId);
        if (parentChatId !== null) {
          const parent = yield* requireChatRow(sql, parentChatId);
          if (parent.bot_id !== input.botId) {
            return yield* new BotValidationError({
              field: "parentChatId",
              reason: "parent chat belongs to another bot",
            });
          }
        }
        if (input.kind === "home") {
          const openHomeRows = yield* sql<ChatRow>`
            SELECT *
            FROM chats
            WHERE bot_id = ${input.botId} AND kind = 'home' AND status = 'open'
            LIMIT 1
          `;
          const openHome = openHomeRows[0];
          if (openHome !== undefined) {
            return yield* new BotConflictError({
              entity: "chat",
              id: openHome.chat_id,
              reason: "bot already has an open home chat",
            });
          }
        }
        const explicitChatId = optionalTrimmed(input.chatId);
        if (input.chatId !== undefined && explicitChatId === null) {
          return yield* new BotValidationError({ field: "chatId", reason: "must not be empty" });
        }
        if (explicitChatId !== null) {
          const duplicateRows = yield* sql<{ readonly chat_id: string }>`
            SELECT chat_id FROM chats WHERE chat_id = ${explicitChatId} LIMIT 1
          `;
          if (duplicateRows[0] !== undefined) {
            return yield* new BotConflictError({
              entity: "chat",
              id: explicitChatId,
              reason: "chat already exists",
            });
          }
        }
        const createdEpoch = input.createdEpoch ?? Number(bot.active_epoch);
        if (!Number.isInteger(createdEpoch) || createdEpoch < 1) {
          return yield* new BotValidationError({
            field: "createdEpoch",
            reason: "must be a positive integer",
          });
        }
        const metadataJson = serializeJson(input.metadata ?? {});
        if (metadataJson === null) {
          return yield* new BotValidationError({
            field: "metadata",
            reason: "must be JSON-serializable",
          });
        }
        const chatId = explicitChatId ?? newId("chat");
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO chats (
            chat_id,
            bot_id,
            kind,
            title,
            status,
            parent_chat_id,
            metadata_json,
            created_epoch,
            created_at,
            updated_at,
            archived_at,
            closed_at
          ) VALUES (
            ${chatId},
            ${input.botId},
            ${input.kind},
            ${optionalTrimmed(input.title)},
            'open',
            ${parentChatId},
            ${metadataJson},
            ${createdEpoch},
            ${nowIso},
            ${nowIso},
            NULL,
            NULL
          )
        `;
        return toChatRecord(yield* requireChatRow(sql, chatId));
      }),
    );

  const getHomeChat: BotRepository["Service"]["getHomeChat"] = (botId) =>
    runTransaction(
      database,
      "getHomeChat",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* requireBotRow(sql, botId);
        const rows = yield* sql<ChatRow>`
          SELECT *
          FROM chats
          WHERE bot_id = ${botId} AND kind = 'home' AND status = 'open'
          ORDER BY created_at DESC, chat_id DESC
          LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "chat", id: `${botId}:home` });
        }
        return toChatRecord(row);
      }),
    );

  const resetHomeChat: BotRepository["Service"]["resetHomeChat"] = (input) => {
    const normalized: ResetHomeChatInput = typeof input === "string" ? { botId: input } : input;
    return runTransaction(
      database,
      "resetHomeChat",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const bot = yield* requireBotRow(sql, normalized.botId);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const currentRows = yield* sql<ChatRow>`
          SELECT *
          FROM chats
          WHERE bot_id = ${normalized.botId} AND kind = 'home' AND status = 'open'
          ORDER BY created_at DESC, chat_id DESC
          LIMIT 1
        `;
        let archivedChat: ChatRecord | null = null;
        const current = currentRows[0];
        if (current !== undefined) {
          const archived = yield* sql<ChatRow>`
            UPDATE chats
            SET status = 'archived', archived_at = ${nowIso}, updated_at = ${nowIso}
            WHERE chat_id = ${current.chat_id}
            RETURNING *
          `;
          const archivedRow = archived[0];
          archivedChat =
            archivedRow === undefined
              ? toChatRecord({
                  ...current,
                  status: "archived",
                  archived_at: nowIso,
                  updated_at: nowIso,
                })
              : toChatRecord(archivedRow);
        }
        const explicitChatId = optionalTrimmed(normalized.chatId);
        if (normalized.chatId !== undefined && explicitChatId === null) {
          return yield* new BotValidationError({ field: "chatId", reason: "must not be empty" });
        }
        if (explicitChatId !== null) {
          const duplicateRows = yield* sql<{ readonly chat_id: string }>`
            SELECT chat_id FROM chats WHERE chat_id = ${explicitChatId} LIMIT 1
          `;
          if (duplicateRows[0] !== undefined) {
            return yield* new BotConflictError({
              entity: "chat",
              id: explicitChatId,
              reason: "chat already exists",
            });
          }
        }
        const metadataJson = serializeJson(normalized.metadata ?? {});
        if (metadataJson === null) {
          return yield* new BotValidationError({
            field: "metadata",
            reason: "must be JSON-serializable",
          });
        }
        const chatId = explicitChatId ?? newId("chat");
        const title = normalized.title === undefined ? "Home" : optionalTrimmed(normalized.title);
        yield* sql`
          INSERT INTO chats (
            chat_id,
            bot_id,
            kind,
            title,
            status,
            parent_chat_id,
            metadata_json,
            created_epoch,
            created_at,
            updated_at,
            archived_at,
            closed_at
          ) VALUES (
            ${chatId},
            ${normalized.botId},
            'home',
            ${title},
            'open',
            NULL,
            ${metadataJson},
            ${Number(bot.active_epoch)},
            ${nowIso},
            ${nowIso},
            NULL,
            NULL
          )
        `;
        return { archivedChat, homeChat: toChatRecord(yield* requireChatRow(sql, chatId)) };
      }),
    );
  };

  const listChats: BotRepository["Service"]["listChats"] = (botId, options) =>
    runTransaction(
      database,
      "listChats",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* requireBotRow(sql, botId);
        const kind = options?.kind ?? null;
        const status = options?.status ?? null;
        const rows = yield* sql<ChatRow>`
          SELECT *
          FROM chats
          WHERE bot_id = ${botId}
            AND (${kind} IS NULL OR kind = ${kind})
            AND (${status} IS NULL OR status = ${status})
          ORDER BY created_at ASC, chat_id ASC
        `;
        return rows.map(toChatRecord);
      }),
    );

  const closeChat: BotRepository["Service"]["closeChat"] = (chatId) =>
    runTransaction(
      database,
      "closeChat",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* requireChatRow(sql, chatId);
        if (toChatStatus(current.status) === "closed") return toChatRecord(current);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const updated = yield* sql<ChatRow>`
          UPDATE chats
          SET status = 'closed', closed_at = ${nowIso}, updated_at = ${nowIso}
          WHERE chat_id = ${chatId}
          RETURNING *
        `;
        const row = updated[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "chat", id: chatId });
        }
        return toChatRecord(row);
      }),
    );

  const readHomeFile: BotRepository["Service"]["readHomeFile"] = (botId, path) =>
    runTransaction(
      database,
      "readHomeFile",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (path.trim().length === 0) {
          return yield* new BotValidationError({ field: "path", reason: "must not be empty" });
        }
        yield* requireBotRow(sql, botId);
        const rows = yield* sql<HomeFileRow>`
          SELECT content, revision, updated_at
          FROM bot_home_files
          WHERE bot_id = ${botId} AND path = ${path}
          LIMIT 1
        `;
        const file = rows[0];
        return {
          botId,
          path,
          revision: file === undefined ? 0 : Number(file.revision),
          content: file?.content ?? null,
          updatedAt: file?.updated_at ?? null,
        } satisfies HomeFileReadResult;
      }),
    );

  const writeHomeFile: BotRepository["Service"]["writeHomeFile"] = (input) =>
    runTransaction(
      database,
      "writeHomeFile",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* assertLocalHomeWriteWithSql(sql, input.botId, "writeHomeFile");
        if (input.path.trim().length === 0) {
          return yield* new BotValidationError({ field: "path", reason: "must not be empty" });
        }
        if (
          input.baseVersion !== undefined &&
          (!Number.isInteger(input.baseVersion) || input.baseVersion < 0)
        ) {
          return yield* new BotValidationError({
            field: "baseVersion",
            reason: "must be a non-negative integer",
          });
        }
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        if (input.clientRequestId !== undefined && clientRequestId === null) {
          return yield* new BotValidationError({
            field: "clientRequestId",
            reason: "must not be empty",
          });
        }
        yield* requireBotRow(sql, input.botId);
        const digest = canonicalJsonDigest({ path: input.path, content: input.content });

        if (clientRequestId !== null) {
          const existingRows = yield* sql<MemoryRevisionRow>`
            SELECT
              bot_id,
              revision,
              content,
              created_at,
              path,
              digest,
              client_request_id,
              kind,
              reverted_from_revision
            FROM bot_memory_revisions
            WHERE bot_id = ${input.botId} AND client_request_id = ${clientRequestId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (
              existing.path === input.path &&
              existing.content === input.content &&
              existing.digest === digest
            ) {
              return {
                botId: input.botId,
                path: existing.path,
                revision: Number(existing.revision),
                content: existing.content,
                createdAt: existing.created_at,
                replayed: true,
              } satisfies WriteHomeFileResult;
            }
            return yield* new BotIdempotencyConflictError({
              entity: "memory",
              clientRequestId,
              existingId: `${input.botId}:${existing.revision}`,
            });
          }
        }

        const fileRows = yield* sql<{ readonly revision: number }>`
          SELECT revision
          FROM bot_home_files
          WHERE bot_id = ${input.botId} AND path = ${input.path}
          LIMIT 1
        `;
        const currentVersion = Number(fileRows[0]?.revision ?? 0);
        if (input.baseVersion !== undefined && input.baseVersion !== currentVersion) {
          return yield* new BotMemoryVersionConflictError({
            botId: input.botId,
            path: input.path,
            expectedVersion: input.baseVersion,
            currentVersion,
          });
        }
        const nextRows = yield* sql<{ readonly revision: number }>`
          SELECT COALESCE(MAX(revision), 0) + 1 AS revision
          FROM bot_memory_revisions
          WHERE bot_id = ${input.botId}
        `;
        const revision = Number(nextRows[0]?.revision ?? 1);
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO bot_memory_revisions (
            bot_id,
            revision,
            content,
            created_at,
            path,
            digest,
            client_request_id,
            kind,
            reverted_from_revision
          ) VALUES (
            ${input.botId},
            ${revision},
            ${input.content},
            ${createdAt},
            ${input.path},
            ${digest},
            ${clientRequestId},
            'write',
            NULL
          )
        `;
        yield* sql`
          INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
          VALUES (${input.botId}, ${input.path}, ${input.content}, ${createdAt}, ${revision})
          ON CONFLICT(bot_id, path) DO UPDATE SET
            content = excluded.content,
            updated_at = excluded.updated_at,
            revision = excluded.revision
        `;
        yield* appendBotChangeWithSql(sql, {
          resourceKind: "home_file",
          resourceId: `${input.botId}:${input.path}`,
          botId: input.botId,
          version: revision,
          deleted: false,
        });
        return {
          botId: input.botId,
          path: input.path,
          revision,
          content: input.content,
          createdAt,
          replayed: false,
        } satisfies WriteHomeFileResult;
      }),
    );

  const writeHomeFilesAtomic: BotRepository["Service"]["writeHomeFilesAtomic"] = (input) =>
    runTransaction(
      database,
      "writeHomeFilesAtomic",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* assertLocalHomeWriteWithSql(sql, input.botId, "writeHomeFilesAtomic");
        yield* requireBotRow(sql, input.botId);
        if (input.writes.length === 0) return [];

        const prepared: Array<{
          readonly path: string;
          readonly content: string;
          readonly baseVersion: number;
          readonly clientRequestId: string | null;
          readonly digest: string;
        }> = [];
        for (const write of input.writes) {
          const path = write.path.trim();
          if (path.length === 0) {
            return yield* new BotValidationError({ field: "path", reason: "must not be empty" });
          }
          if (!Number.isInteger(write.baseVersion) || write.baseVersion < 0) {
            return yield* new BotValidationError({
              field: "baseVersion",
              reason: "must be a non-negative integer",
            });
          }
          const clientRequestId = optionalTrimmed(write.clientRequestId);
          if (write.clientRequestId !== undefined && clientRequestId === null) {
            return yield* new BotValidationError({
              field: "clientRequestId",
              reason: "must not be empty",
            });
          }
          prepared.push({
            path,
            content: write.content,
            baseVersion: write.baseVersion,
            clientRequestId,
            digest: canonicalJsonDigest({ path, content: write.content }),
          });
        }

        const currentVersions = new Map<string, number>();
        for (const write of prepared) {
          if (currentVersions.has(write.path)) continue;
          const rows = yield* sql<{ readonly revision: number }>`
            SELECT revision
            FROM bot_home_files
            WHERE bot_id = ${input.botId} AND path = ${write.path}
            LIMIT 1
          `;
          currentVersions.set(write.path, Number(rows[0]?.revision ?? 0));
        }

        const results: WriteHomeFileResult[] = new Array(prepared.length);
        const pending = new Set<number>();
        for (const [index, write] of prepared.entries()) {
          const clientRequestId = write.clientRequestId;
          if (clientRequestId === null) {
            pending.add(index);
            continue;
          }
          const existingRows = yield* sql<MemoryRevisionRow>`
            SELECT
              bot_id,
              revision,
              content,
              created_at,
              path,
              digest,
              client_request_id,
              kind,
              reverted_from_revision
            FROM bot_memory_revisions
            WHERE bot_id = ${input.botId} AND client_request_id = ${clientRequestId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing === undefined) {
            pending.add(index);
            continue;
          }
          if (
            existing.path !== write.path ||
            existing.content !== write.content ||
            existing.digest !== write.digest
          ) {
            return yield* new BotIdempotencyConflictError({
              entity: "memory",
              clientRequestId,
              existingId: `${input.botId}:${existing.revision}`,
            });
          }
          results[index] = {
            botId: input.botId,
            path: existing.path,
            revision: Number(existing.revision),
            content: existing.content,
            createdAt: existing.created_at,
            replayed: true,
          };
        }

        // Every version check runs before the first write, so a drifted file rolls back nothing
        // because nothing has been written yet.
        for (const [index, write] of prepared.entries()) {
          if (!pending.has(index)) continue;
          const currentVersion = currentVersions.get(write.path) ?? 0;
          if (write.baseVersion !== currentVersion) {
            return yield* new BotMemoryVersionConflictError({
              botId: input.botId,
              path: write.path,
              expectedVersion: write.baseVersion,
              currentVersion,
            });
          }
        }

        const nextRows = yield* sql<{ readonly revision: number }>`
          SELECT COALESCE(MAX(revision), 0) + 1 AS revision
          FROM bot_memory_revisions
          WHERE bot_id = ${input.botId}
        `;
        let revision = Number(nextRows[0]?.revision ?? 1);
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        for (const [index, write] of prepared.entries()) {
          if (!pending.has(index)) continue;
          yield* sql`
            INSERT INTO bot_memory_revisions (
              bot_id,
              revision,
              content,
              created_at,
              path,
              digest,
              client_request_id,
              kind,
              reverted_from_revision
            ) VALUES (
              ${input.botId},
              ${revision},
              ${write.content},
              ${createdAt},
              ${write.path},
              ${write.digest},
              ${write.clientRequestId},
              'write',
              NULL
            )
          `;
          yield* sql`
            INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
            VALUES (${input.botId}, ${write.path}, ${write.content}, ${createdAt}, ${revision})
            ON CONFLICT(bot_id, path) DO UPDATE SET
              content = excluded.content,
              updated_at = excluded.updated_at,
              revision = excluded.revision
          `;
          yield* appendBotChangeWithSql(sql, {
            resourceKind: "home_file",
            resourceId: `${input.botId}:${write.path}`,
            botId: input.botId,
            version: revision,
            deleted: false,
          });
          results[index] = {
            botId: input.botId,
            path: write.path,
            revision,
            content: write.content,
            createdAt,
            replayed: false,
          };
          revision += 1;
        }
        return results;
      }),
    );

  const listMemoryRevisions: BotRepository["Service"]["listMemoryRevisions"] = (botId, options) =>
    runTransaction(
      database,
      "listMemoryRevisions",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* requireBotRow(sql, botId);
        const pathFilter = options?.path ?? null;
        if (options?.path !== undefined && pathFilter?.trim().length === 0) {
          return yield* new BotValidationError({ field: "path", reason: "must not be empty" });
        }
        const rows = yield* sql<MemoryRevisionRow>`
          SELECT
            bot_id,
            revision,
            content,
            created_at,
            path,
            digest,
            client_request_id,
            kind,
            reverted_from_revision
          FROM bot_memory_revisions
          WHERE bot_id = ${botId}
            AND (${pathFilter} IS NULL OR path = ${pathFilter})
          ORDER BY revision ASC
        `;
        return rows.map(toMemoryRevisionRecord);
      }),
    );

  const undoMemoryRevision: BotRepository["Service"]["undoMemoryRevision"] = (input) =>
    runTransaction(
      database,
      "undoMemoryRevision",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* assertLocalHomeWriteWithSql(sql, input.botId, "undoMemoryRevision");
        if (!Number.isInteger(input.revision) || input.revision < 1) {
          return yield* new BotValidationError({
            field: "revision",
            reason: "must be a positive integer",
          });
        }
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        if (input.clientRequestId !== undefined && clientRequestId === null) {
          return yield* new BotValidationError({
            field: "clientRequestId",
            reason: "must not be empty",
          });
        }
        yield* requireBotRow(sql, input.botId);
        const targetRows = yield* sql<MemoryRevisionRow>`
          SELECT
            bot_id,
            revision,
            content,
            created_at,
            path,
            digest,
            client_request_id,
            kind,
            reverted_from_revision
          FROM bot_memory_revisions
          WHERE bot_id = ${input.botId} AND revision = ${input.revision}
          LIMIT 1
        `;
        const target = targetRows[0];
        if (target === undefined) {
          return yield* new BotMemoryRevisionNotFoundError({
            botId: input.botId,
            revision: input.revision,
          });
        }
        if (target.path.trim().length === 0) {
          return yield* new BotValidationError({
            field: "revision",
            reason: "target revision has no file path",
          });
        }

        if (clientRequestId !== null) {
          const existingRows = yield* sql<MemoryRevisionRow>`
            SELECT
              bot_id,
              revision,
              content,
              created_at,
              path,
              digest,
              client_request_id,
              kind,
              reverted_from_revision
            FROM bot_memory_revisions
            WHERE bot_id = ${input.botId} AND client_request_id = ${clientRequestId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (
              existing.kind === "undo" &&
              Number(existing.reverted_from_revision) === Number(target.revision) &&
              existing.path === target.path &&
              existing.content === target.content
            ) {
              return {
                botId: input.botId,
                path: existing.path,
                revision: Number(existing.revision),
                content: existing.content,
                revertedFromRevision: Number(existing.reverted_from_revision),
                createdAt: existing.created_at,
                replayed: true,
              } satisfies UndoMemoryRevisionResult;
            }
            return yield* new BotIdempotencyConflictError({
              entity: "memory",
              clientRequestId,
              existingId: `${input.botId}:${existing.revision}`,
            });
          }
        }

        const digest = canonicalJsonDigest({ path: target.path, content: target.content });
        const nextRows = yield* sql<{ readonly revision: number }>`
          SELECT COALESCE(MAX(revision), 0) + 1 AS revision
          FROM bot_memory_revisions
          WHERE bot_id = ${input.botId}
        `;
        const revision = Number(nextRows[0]?.revision ?? 1);
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO bot_memory_revisions (
            bot_id,
            revision,
            content,
            created_at,
            path,
            digest,
            client_request_id,
            kind,
            reverted_from_revision
          ) VALUES (
            ${input.botId},
            ${revision},
            ${target.content},
            ${createdAt},
            ${target.path},
            ${digest},
            ${clientRequestId},
            'undo',
            ${Number(target.revision)}
          )
        `;
        yield* sql`
          INSERT INTO bot_home_files (bot_id, path, content, updated_at, revision)
          VALUES (${input.botId}, ${target.path}, ${target.content}, ${createdAt}, ${revision})
          ON CONFLICT(bot_id, path) DO UPDATE SET
            content = excluded.content,
            updated_at = excluded.updated_at,
            revision = excluded.revision
        `;
        yield* appendBotChangeWithSql(sql, {
          resourceKind: "home_file",
          resourceId: `${input.botId}:${target.path}`,
          botId: input.botId,
          version: revision,
          deleted: false,
        });
        return {
          botId: input.botId,
          path: target.path,
          revision,
          content: target.content,
          revertedFromRevision: Number(target.revision),
          createdAt,
          replayed: false,
        } satisfies UndoMemoryRevisionResult;
      }),
    );

  const createItem: BotRepository["Service"]["createItem"] = (input) =>
    runTransaction(
      database,
      "createItem",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const title = input.title.trim();
        if (title.length === 0) {
          return yield* new BotValidationError({ field: "title", reason: "must not be empty" });
        }
        const status = input.status ?? "planned";
        if (!(ITEM_STATUSES as ReadonlyArray<string>).includes(status)) {
          return yield* new BotValidationError({
            field: "status",
            reason: "must be an item status",
          });
        }
        const explicitItemId = optionalTrimmed(input.itemId);
        if (input.itemId !== undefined && explicitItemId === null) {
          return yield* new BotValidationError({ field: "itemId", reason: "must not be empty" });
        }
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        if (input.clientRequestId !== undefined && clientRequestId === null) {
          return yield* new BotValidationError({
            field: "clientRequestId",
            reason: "must not be empty",
          });
        }
        yield* requireBotRow(sql, input.botId);
        const chatId = optionalTrimmed(input.chatId);
        if (chatId !== null) {
          const chat = yield* requireChatRow(sql, chatId);
          if (chat.bot_id !== input.botId) {
            return yield* new BotValidationError({
              field: "chatId",
              reason: "chat belongs to another bot",
            });
          }
        }
        const description = input.description ?? null;
        const doneMeans = input.doneMeans ?? null;
        const snoozedUntil = input.snoozedUntil ?? null;
        const requestJson = serializeJson({
          itemId: explicitItemId,
          chatId,
          title,
          description,
          doneMeans,
          status,
          snoozedUntil,
        });
        if (requestJson === null) {
          return yield* new BotValidationError({
            field: "createItem",
            reason: "request must be JSON-serializable",
          });
        }
        if (clientRequestId !== null) {
          const existingRows = yield* sql<ItemRow>`
            SELECT *
            FROM items
            WHERE created_by_bot_id = ${input.botId}
              AND client_request_id = ${clientRequestId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (existing.create_request_json === requestJson) return toItemRecord(existing);
            return yield* new BotIdempotencyConflictError({
              entity: "item",
              clientRequestId,
              existingId: existing.item_id,
            });
          }
        }
        const itemId = explicitItemId ?? newId("item");
        if (explicitItemId !== null) {
          const duplicateRows = yield* sql<{ readonly item_id: string }>`
            SELECT item_id FROM items WHERE item_id = ${itemId} LIMIT 1
          `;
          if (duplicateRows[0] !== undefined) {
            return yield* new BotConflictError({
              entity: "item",
              id: itemId,
              reason: "item already exists",
            });
          }
        }
        const number = yield* allocateNextItemNumberWithSql(sql, input.botId);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const closedAt = isItemTerminal(status) ? nowIso : null;
        yield* sql`
          INSERT INTO items (
            item_id,
            bot_id,
            chat_id,
            number,
            client_request_id,
            create_request_json,
            title,
            description,
            done_means,
            status,
            version,
            snoozed_until,
            close_note,
            last_activity_at,
            created_at,
            updated_at,
            closed_at,
            assignee_kind,
            created_by_bot_id
          ) VALUES (
            ${itemId},
            ${input.botId},
            ${chatId},
            ${number},
            ${clientRequestId},
            ${clientRequestId === null ? null : requestJson},
            ${title},
            ${description},
            ${doneMeans},
            ${status},
            1,
            ${snoozedUntil},
            NULL,
            ${nowIso},
            ${nowIso},
            ${nowIso},
            ${closedAt},
            'bot',
            ${input.botId}
          )
        `;
        return toItemRecord(yield* requireItemRow(sql, itemId));
      }),
    );

  const getItem: BotRepository["Service"]["getItem"] = (itemId) =>
    runTransaction(
      database,
      "getItem",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const row = yield* requireItemRow(sql, itemId);
        return yield* enrichBotItemRowWithSql(sql, row);
      }),
    );

  const getItemByReference: BotRepository["Service"]["getItemByReference"] = (input) =>
    runTransaction(
      database,
      "getItemByReference",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const resolved = yield* resolveItemByReferenceWithSql(sql, input);
        const item = yield* enrichBotItemRowWithSql(sql, resolved.item, {
          includeEvents: true,
        });
        const assignmentEvents = yield* listItemAssignmentEventsWithSql(sql, resolved.item.item_id);
        return {
          item,
          movedFrom: resolved.movedFrom,
          assignmentEvents,
        };
      }),
    );

  const reassignItem: BotRepository["Service"]["reassignItem"] = (input) =>
    runTransaction(
      database,
      "reassignItem",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const localMachineId = input.localMachineId ?? (yield* resolveLocalMachineId());
        return yield* reassignItemWithSql(sql, { ...input, localMachineId });
      }),
    );

  const listItems: BotRepository["Service"]["listItems"] = (botId, options) =>
    runTransaction(
      database,
      "listItems",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* requireBotRow(sql, botId);
        const status = options?.status ?? null;
        const rows = yield* sql<ItemRow>`
          SELECT *
          FROM items
          WHERE bot_id = ${botId}
            AND (${status} IS NULL OR status = ${status})
          ORDER BY number ASC, item_id ASC
        `;
        return yield* enrichBotItemRowsWithSql(sql, rows);
      }),
    );

  const updateItem: BotRepository["Service"]["updateItem"] = (input) =>
    runTransaction(
      database,
      "updateItem",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const current = yield* requireItemRow(sql, input.itemId);
        const currentVersion = Number(current.version);
        if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
          return yield* new BotItemVersionConflictError({
            itemId: input.itemId,
            expectedVersion: input.expectedVersion,
            currentVersion,
          });
        }
        const title = input.title === undefined ? current.title : input.title.trim();
        if (title.length === 0) {
          return yield* new BotValidationError({ field: "title", reason: "must not be empty" });
        }
        const status = input.status ?? toItemStatus(current.status);
        if (!(ITEM_STATUSES as ReadonlyArray<string>).includes(status)) {
          return yield* new BotValidationError({
            field: "status",
            reason: "must be an item status",
          });
        }
        const description =
          input.description === undefined ? current.description : input.description;
        const doneMeans = input.doneMeans === undefined ? current.done_means : input.doneMeans;
        const snoozedUntil =
          input.snoozedUntil === undefined ? current.snoozed_until : input.snoozedUntil;
        const wasTerminal = isItemTerminal(toItemStatus(current.status));
        const nextTerminal = isItemTerminal(status);
        let closeNote = input.closeNote === undefined ? current.close_note : input.closeNote;
        if (wasTerminal && !nextTerminal) closeNote = null;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const closedAt = nextTerminal ? (current.closed_at ?? nowIso) : null;
        const updated = yield* sql<ItemRow>`
          UPDATE items
          SET
            title = ${title},
            description = ${description},
            done_means = ${doneMeans},
            status = ${status},
            version = ${currentVersion + 1},
            snoozed_until = ${snoozedUntil},
            close_note = ${closeNote},
            last_activity_at = ${nowIso},
            updated_at = ${nowIso},
            closed_at = ${closedAt}
          WHERE item_id = ${input.itemId}
          RETURNING *
        `;
        const row = updated[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "item", id: input.itemId });
        }
        return toItemRecord(row);
      }),
    );

  const addItemComment: BotRepository["Service"]["addItemComment"] = (input) =>
    runTransaction(
      database,
      "addItemComment",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (input.body.trim().length === 0) {
          return yield* new BotValidationError({ field: "body", reason: "must not be empty" });
        }
        if (!(ITEM_AUTHOR_KINDS as ReadonlyArray<string>).includes(input.authorKind)) {
          return yield* new BotValidationError({
            field: "authorKind",
            reason: "must be an item author kind",
          });
        }
        const explicitCommentId = optionalTrimmed(input.commentId);
        if (input.commentId !== undefined && explicitCommentId === null) {
          return yield* new BotValidationError({
            field: "commentId",
            reason: "must not be empty",
          });
        }
        const clientRequestId = optionalTrimmed(input.clientRequestId);
        if (input.clientRequestId !== undefined && clientRequestId === null) {
          return yield* new BotValidationError({
            field: "clientRequestId",
            reason: "must not be empty",
          });
        }
        yield* requireItemRow(sql, input.itemId);
        const authorId = optionalTrimmed(input.authorId);
        if (clientRequestId !== null) {
          const existingRows = yield* sql<ItemCommentRow>`
            SELECT *
            FROM item_comments
            WHERE item_id = ${input.itemId} AND client_request_id = ${clientRequestId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (
              existing.author_kind === input.authorKind &&
              existing.author_id === authorId &&
              existing.body === input.body
            ) {
              return toItemCommentRecord(existing);
            }
            return yield* new BotIdempotencyConflictError({
              entity: "comment",
              clientRequestId,
              existingId: existing.comment_id,
            });
          }
        }
        const commentId = explicitCommentId ?? newId("comment");
        if (explicitCommentId !== null) {
          const duplicateRows = yield* sql<{ readonly comment_id: string }>`
            SELECT comment_id FROM item_comments WHERE comment_id = ${commentId} LIMIT 1
          `;
          if (duplicateRows[0] !== undefined) {
            return yield* new BotConflictError({
              entity: "item",
              id: commentId,
              reason: "comment already exists",
            });
          }
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO item_comments (
            comment_id,
            item_id,
            client_request_id,
            author_kind,
            author_id,
            body,
            created_at
          ) VALUES (
            ${commentId},
            ${input.itemId},
            ${clientRequestId},
            ${input.authorKind},
            ${authorId},
            ${input.body},
            ${nowIso}
          )
        `;
        yield* sql`
          UPDATE items
          SET
            last_activity_at = CASE WHEN ${input.touchActivity === false ? 1 : 0} THEN last_activity_at ELSE ${nowIso} END,
            updated_at = ${nowIso}
          WHERE item_id = ${input.itemId}
        `;
        const rows = yield* sql<ItemCommentRow>`
          SELECT * FROM item_comments WHERE comment_id = ${commentId} LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "item", id: input.itemId });
        }
        return toItemCommentRecord(row);
      }),
    );

  const listItemComments: BotRepository["Service"]["listItemComments"] = (itemId) =>
    runTransaction(
      database,
      "listItemComments",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* requireItemRow(sql, itemId);
        const rows = yield* sql<ItemCommentRow>`
          SELECT *
          FROM item_comments
          WHERE item_id = ${itemId}
          ORDER BY created_at ASC, comment_id ASC
        `;
        return rows.map(toItemCommentRecord);
      }),
    );

  const linkItemResource: BotRepository["Service"]["linkItemResource"] = (input) =>
    runTransaction(
      database,
      "linkItemResource",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const kind = input.kind.trim();
        if (kind.length === 0) {
          return yield* new BotValidationError({ field: "kind", reason: "must not be empty" });
        }
        const ref = input.ref.trim();
        if (ref.length === 0) {
          return yield* new BotValidationError({ field: "ref", reason: "must not be empty" });
        }
        const label = optionalTrimmed(input.label);
        yield* requireItemRow(sql, input.itemId);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO item_links (item_id, kind, ref, label, created_at)
          VALUES (${input.itemId}, ${kind}, ${ref}, ${label}, ${nowIso})
          ON CONFLICT(item_id, kind, ref) DO UPDATE SET
            label = excluded.label
        `;
        yield* sql`
          UPDATE items
          SET last_activity_at = ${nowIso}, updated_at = ${nowIso}
          WHERE item_id = ${input.itemId}
        `;
        const rows = yield* sql<ItemLinkRow>`
          SELECT item_id, kind, ref, label, created_at
          FROM item_links
          WHERE item_id = ${input.itemId} AND kind = ${kind} AND ref = ${ref}
          LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "item", id: input.itemId });
        }
        return toItemLinkRecord(row);
      }),
    );

  const listItemLinks: BotRepository["Service"]["listItemLinks"] = (itemId) =>
    runTransaction(
      database,
      "listItemLinks",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* requireItemRow(sql, itemId);
        const rows = yield* sql<ItemLinkRow>`
          SELECT item_id, kind, ref, label, created_at
          FROM item_links
          WHERE item_id = ${itemId}
          ORDER BY kind ASC, ref ASC
        `;
        return rows.map(toItemLinkRecord);
      }),
    );

  const upsertWait: BotRepository["Service"]["upsertWait"] = (input) =>
    runTransaction(
      database,
      "upsertWait",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const reason = input.reason.trim();
        if (reason.length === 0) {
          return yield* new BotValidationError({ field: "reason", reason: "must not be empty" });
        }
        const status = input.status ?? "active";
        if (!(WAIT_STATUSES as ReadonlyArray<string>).includes(status)) {
          return yield* new BotValidationError({
            field: "status",
            reason: "must be a wait status",
          });
        }
        const explicitWaitId = optionalTrimmed(input.waitId);
        if (input.waitId !== undefined && explicitWaitId === null) {
          return yield* new BotValidationError({ field: "waitId", reason: "must not be empty" });
        }
        yield* requireBotRow(sql, input.botId);
        const chatId = optionalTrimmed(input.chatId);
        if (chatId !== null) {
          const chat = yield* requireChatRow(sql, chatId);
          if (chat.bot_id !== input.botId) {
            return yield* new BotValidationError({
              field: "chatId",
              reason: "chat belongs to another bot",
            });
          }
        }
        const itemId = optionalTrimmed(input.itemId);
        if (itemId !== null) {
          const item = yield* requireItemRow(sql, itemId);
          if (item.bot_id !== input.botId) {
            return yield* new BotValidationError({
              field: "itemId",
              reason: "item belongs to another bot",
            });
          }
        }
        const kind = optionalTrimmed(input.kind) ?? "event";
        const metadataJson = serializeJson(input.metadata ?? {});
        if (metadataJson === null) {
          return yield* new BotValidationError({
            field: "metadata",
            reason: "must be JSON-serializable",
          });
        }
        const waitId = explicitWaitId ?? newId("wait");
        const existingRows = yield* sql<WaitRow>`
          SELECT * FROM waits WHERE wait_id = ${waitId} LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined && existing.bot_id !== input.botId) {
          return yield* new BotConflictError({
            entity: "wait",
            id: waitId,
            reason: "wait belongs to another bot",
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const resolvedAt = isWaitTerminal(status) ? (existing?.resolved_at ?? nowIso) : null;
        if (existing === undefined) {
          yield* sql`
            INSERT INTO waits (
              wait_id,
              bot_id,
              chat_id,
              item_id,
              kind,
              reason,
              status,
              due_at,
              resolution,
              metadata_json,
              created_at,
              updated_at,
              resolved_at
            ) VALUES (
              ${waitId},
              ${input.botId},
              ${chatId},
              ${itemId},
              ${kind},
              ${reason},
              ${status},
              ${input.dueAt ?? null},
              ${input.resolution ?? null},
              ${metadataJson},
              ${nowIso},
              ${nowIso},
              ${resolvedAt}
            )
          `;
        } else {
          yield* sql`
            UPDATE waits
            SET
              chat_id = ${chatId},
              item_id = ${itemId},
              kind = ${kind},
              reason = ${reason},
              status = ${status},
              due_at = ${input.dueAt ?? null},
              resolution = ${input.resolution ?? null},
              metadata_json = ${metadataJson},
              updated_at = ${nowIso},
              resolved_at = ${resolvedAt}
            WHERE wait_id = ${waitId}
          `;
        }
        if (itemId !== null) {
          yield* sql`
            UPDATE items
            SET last_activity_at = ${nowIso}, updated_at = ${nowIso}
            WHERE item_id = ${itemId}
          `;
        }
        return toWaitRecord(yield* requireWaitRow(sql, waitId));
      }),
    );

  const getWait: BotRepository["Service"]["getWait"] = (waitId) =>
    runTransaction(
      database,
      "getWait",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return toWaitRecord(yield* requireWaitRow(sql, waitId));
      }),
    );

  const listActiveWaits: BotRepository["Service"]["listActiveWaits"] = (filter) =>
    runTransaction(
      database,
      "listActiveWaits",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const botId = filter?.botId ?? null;
        const itemId = filter?.itemId ?? null;
        const chatId = filter?.chatId ?? null;
        const rows = yield* sql<WaitRow>`
          SELECT w.*
          FROM waits AS w
          LEFT JOIN items AS i ON i.item_id = w.item_id
          WHERE w.status = 'active'
            AND (
              ${botId} IS NULL
              OR (
                (w.item_id IS NULL AND w.bot_id = ${botId})
                OR (w.item_id IS NOT NULL AND i.bot_id = ${botId})
              )
            )
            AND (${itemId} IS NULL OR w.item_id = ${itemId})
            AND (${chatId} IS NULL OR w.chat_id = ${chatId})
          ORDER BY w.created_at ASC, w.wait_id ASC
        `;
        return rows.map(toWaitRecord);
      }),
    );

  const resolveWait: BotRepository["Service"]["resolveWait"] = (input) => {
    const normalized: ResolveWaitInput = typeof input === "string" ? { waitId: input } : input;
    return runTransaction(
      database,
      "resolveWait",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const status = normalized.status ?? "resolved";
        if (status !== "resolved" && status !== "cancelled" && status !== "expired") {
          return yield* new BotValidationError({
            field: "status",
            reason: "must be a terminal wait status",
          });
        }
        const current = yield* requireWaitRow(sql, normalized.waitId);
        if (toWaitStatus(current.status) !== "active") return toWaitRecord(current);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const resolution =
          normalized.resolution === undefined ? current.resolution : normalized.resolution;
        const updated = yield* sql<WaitRow>`
          UPDATE waits
          SET
            status = ${status},
            resolution = ${resolution},
            resolved_at = ${nowIso},
            updated_at = ${nowIso}
          WHERE wait_id = ${normalized.waitId}
          RETURNING *
        `;
        const row = updated[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "wait", id: normalized.waitId });
        }
        return toWaitRecord(row);
      }),
    );
  };

  const upsertAutomation: BotRepository["Service"]["upsertAutomation"] = (input) => {
    let revokedWebhookSecretRefs: ReadonlyArray<string> = [];
    return runTransaction(
      database,
      "upsertAutomation",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const timeZone = input.timeZone.trim();
        if (timeZone.length === 0 || !isKnownTimeZone(timeZone)) {
          return yield* new BotInvalidTimeZoneError({ timeZone: input.timeZone });
        }
        const name = input.name.trim();
        if (name.length === 0) {
          return yield* new BotValidationError({ field: "name", reason: "must not be empty" });
        }
        const explicitAutomationId = optionalTrimmed(input.automationId);
        if (input.automationId !== undefined && explicitAutomationId === null) {
          return yield* new BotValidationError({
            field: "automationId",
            reason: "must not be empty",
          });
        }
        yield* requireBotRow(sql, input.botId);
        const chatId = optionalTrimmed(input.chatId);
        if (chatId !== null) {
          const chat = yield* requireChatRow(sql, chatId);
          if (chat.bot_id !== input.botId) {
            return yield* new BotValidationError({
              field: "chatId",
              reason: "chat belongs to another bot",
            });
          }
        }
        const status = input.status ?? "active";
        if (!(AUTOMATION_STATUSES as ReadonlyArray<string>).includes(status)) {
          return yield* new BotValidationError({
            field: "status",
            reason: "must be an automation status",
          });
        }
        const enabled = input.enabled ?? status === "active";
        const kind = optionalTrimmed(input.kind) ?? "schedule";
        const eventSource = optionalTrimmed(input.eventSource);
        const normalizedEventSource = eventSource === null ? null : eventSource.toLowerCase();
        const configJson = serializeJson(input.config ?? {});
        if (configJson === null) {
          return yield* new BotValidationError({
            field: "config",
            reason: "must be JSON-serializable",
          });
        }
        const automationId = explicitAutomationId ?? newId("automation");
        const existingRows = yield* sql<AutomationRow>`
          SELECT * FROM automations WHERE automation_id = ${automationId} LIMIT 1
        `;
        const existing = existingRows[0];
        if (existing !== undefined && existing.bot_id !== input.botId) {
          return yield* new BotConflictError({
            entity: "automation",
            id: automationId,
            reason: "automation belongs to another bot",
          });
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        if (existing === undefined) {
          yield* sql`
            INSERT INTO automations (
              automation_id,
              bot_id,
              chat_id,
              kind,
              name,
              description,
              schedule,
              time_zone,
              enabled,
              status,
              event_source,
              event_name,
              config_json,
              next_run_at,
              last_run_at,
              created_at,
              updated_at
            ) VALUES (
              ${automationId},
              ${input.botId},
              ${chatId},
              ${kind},
              ${name},
              ${optionalTrimmed(input.description)},
              ${optionalTrimmed(input.schedule)},
              ${timeZone},
              ${enabled ? 1 : 0},
              ${status},
              ${normalizedEventSource},
              ${optionalTrimmed(input.eventName)},
              ${configJson},
              ${optionalTrimmed(input.nextRunAt)},
              ${optionalTrimmed(input.lastRunAt)},
              ${nowIso},
              ${nowIso}
            )
          `;
        } else {
          yield* sql`
            UPDATE automations
            SET
              chat_id = ${chatId},
              kind = ${kind},
              name = ${name},
              description = ${optionalTrimmed(input.description)},
              schedule = ${optionalTrimmed(input.schedule)},
              time_zone = ${timeZone},
              enabled = ${enabled ? 1 : 0},
              status = ${status},
              event_source = ${normalizedEventSource},
              event_name = ${optionalTrimmed(input.eventName)},
              config_json = ${configJson},
              next_run_at = ${optionalTrimmed(input.nextRunAt)},
              last_run_at = ${optionalTrimmed(input.lastRunAt)},
              updated_at = ${nowIso}
            WHERE automation_id = ${automationId}
          `;
          if (
            (kind !== "event" || normalizedEventSource !== "webhook") &&
            (yield* tableExistsWithSql(sql, "bot_webhooks"))
          ) {
            const webhookRows = yield* sql<{
              readonly token_ref: string;
              readonly hmac_secret_ref: string | null;
            }>`
              SELECT token_ref, hmac_secret_ref
              FROM bot_webhooks
              WHERE automation_id = ${automationId}
            `;
            revokedWebhookSecretRefs = webhookRows.flatMap((row) =>
              row.hmac_secret_ref === null ? [row.token_ref] : [row.token_ref, row.hmac_secret_ref],
            );
            if (webhookRows.length > 0) {
              yield* sql`
                DELETE FROM bot_webhooks
                WHERE automation_id = ${automationId}
              `;
            }
          }
        }
        const rows = yield* sql<AutomationRow>`
          SELECT * FROM automations WHERE automation_id = ${automationId} LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "automation", id: automationId });
        }
        return toAutomationRecord(row);
      }),
    ).pipe(
      Effect.tap((saved) =>
        removeBotWebhookSecrets(revokedWebhookSecretRefs, {
          operation: "upsertAutomation",
          botId: input.botId,
          automationId: saved.automationId,
        }),
      ),
    );
  };

  const listAutomations: BotRepository["Service"]["listAutomations"] = (botId) =>
    runTransaction(
      database,
      "listAutomations",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* requireBotRow(sql, botId);
        const rows = yield* sql<AutomationRow>`
          SELECT *
          FROM automations
          WHERE bot_id = ${botId}
          ORDER BY created_at ASC, automation_id ASC
        `;
        return rows.map(toAutomationRecord);
      }),
    );

  const saveCustomTemplate: BotRepository["Service"]["saveCustomTemplate"] = (input) =>
    runTransaction(
      database,
      "saveCustomTemplate",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const name = input.name.trim();
        if (name.length === 0) {
          return yield* new BotValidationError({ field: "name", reason: "must not be empty" });
        }
        const explicitTemplateId = optionalTrimmed(input.templateId);
        if (input.templateId !== undefined && explicitTemplateId === null) {
          return yield* new BotValidationError({
            field: "templateId",
            reason: "must not be empty",
          });
        }
        const templateJson = serializeJson(input.template);
        if (templateJson === null) {
          return yield* new BotValidationError({
            field: "template",
            reason: "must be JSON-serializable",
          });
        }
        const templateId = explicitTemplateId ?? newId("template");
        const existingRows = yield* sql<CustomTemplateRow>`
          SELECT * FROM custom_templates WHERE template_id = ${templateId} LIMIT 1
        `;
        const existing = existingRows[0];
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        if (existing === undefined) {
          yield* sql`
            INSERT INTO custom_templates (
              template_id,
              name,
              description,
              category,
              mascot,
              template_json,
              created_at,
              updated_at
            ) VALUES (
              ${templateId},
              ${name},
              ${optionalTrimmed(input.description)},
              ${optionalTrimmed(input.category)},
              ${optionalTrimmed(input.mascot)},
              ${templateJson},
              ${nowIso},
              ${nowIso}
            )
          `;
        } else {
          yield* sql`
            UPDATE custom_templates
            SET
              name = ${name},
              description = ${optionalTrimmed(input.description)},
              category = ${optionalTrimmed(input.category)},
              mascot = ${optionalTrimmed(input.mascot)},
              template_json = ${templateJson},
              updated_at = ${nowIso}
            WHERE template_id = ${templateId}
          `;
        }
        const rows = yield* sql<CustomTemplateRow>`
          SELECT * FROM custom_templates WHERE template_id = ${templateId} LIMIT 1
        `;
        const row = rows[0];
        if (row === undefined) {
          return yield* new BotNotFoundError({ entity: "template", id: templateId });
        }
        return toCustomTemplateRecord(row);
      }),
    );

  const listCustomTemplates: BotRepository["Service"]["listCustomTemplates"] = () =>
    runTransaction(
      database,
      "listCustomTemplates",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<CustomTemplateRow>`
          SELECT *
          FROM custom_templates
          ORDER BY created_at ASC, template_id ASC
        `;
        return rows.map(toCustomTemplateRecord);
      }),
    );

  const deleteCustomTemplate: BotRepository["Service"]["deleteCustomTemplate"] = (templateId) =>
    runTransaction(
      database,
      "deleteCustomTemplate",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const deleted = yield* sql<{ readonly template_id: string }>`
          DELETE FROM custom_templates WHERE template_id = ${templateId} RETURNING template_id
        `;
        return deleted.length > 0;
      }),
    );

  const readCoordinatorStateSnapshot: BotRepository["Service"]["readCoordinatorStateSnapshot"] = (
    botId,
  ) =>
    runTransaction(
      database,
      "readCoordinatorStateSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* makeBotSnapshotPlane(sql).readCoordinatorState(botId);
      }),
    );

  const upsertCoordinatorStateSnapshot: BotRepository["Service"]["upsertCoordinatorStateSnapshot"] =
    (input) =>
      runTransaction(
        database,
        "upsertCoordinatorStateSnapshot",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* makeBotSnapshotPlane(sql).upsertCoordinatorStateRecovering(input);
        }),
      );

  const deleteCoordinatorStateSnapshot: BotRepository["Service"]["deleteCoordinatorStateSnapshot"] =
    (botId) =>
      runTransaction(
        database,
        "deleteCoordinatorStateSnapshot",
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* makeBotSnapshotPlane(sql).deleteCoordinatorState(botId);
        }),
      );

  const readBotSnapshotStatus: BotRepository["Service"]["readBotSnapshotStatus"] = (botId) =>
    runTransaction(
      database,
      "readBotSnapshotStatus",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* makeBotSnapshotPlane(sql).readBotState(botId);
      }),
    );

  const upsertBotSnapshot: BotRepository["Service"]["upsertBotSnapshot"] = (input) =>
    runTransaction(
      database,
      "upsertBotSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const columns = yield* tableColumnsWithSql(sql, "bots");
        yield* makeBotSnapshotPlane(sql).upsertActivatedBotState(columns, input);
      }),
    );

  const readChatSnapshot: BotRepository["Service"]["readChatSnapshot"] = (chatId) =>
    runTransaction(
      database,
      "readChatSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* makeBotSnapshotPlane(sql).readChatSnapshot(chatId);
      }),
    );

  const upsertChatSnapshot: BotRepository["Service"]["upsertChatSnapshot"] = (input) =>
    runTransaction(
      database,
      "upsertChatSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* makeBotSnapshotPlane(sql).upsertChatSnapshot(input);
      }),
    );

  const archiveChatSnapshot: BotRepository["Service"]["archiveChatSnapshot"] = (input) =>
    runTransaction(
      database,
      "archiveChatSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* makeBotSnapshotPlane(sql).archiveChatSnapshot(input);
      }),
    );

  const closeChatSnapshot: BotRepository["Service"]["closeChatSnapshot"] = (input) =>
    runTransaction(
      database,
      "closeChatSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* makeBotSnapshotPlane(sql).closeChatSnapshot(input);
      }),
    );

  const upsertChatBindingSnapshot: BotRepository["Service"]["upsertChatBindingSnapshot"] = (
    input,
  ) =>
    runTransaction(
      database,
      "upsertChatBindingSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* makeBotSnapshotPlane(sql).upsertChatBindingSnapshot(input);
      }),
    );

  const upsertSessionBindingSnapshot: BotRepository["Service"]["upsertSessionBindingSnapshot"] = (
    input,
  ) =>
    runTransaction(
      database,
      "upsertSessionBindingSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const columns = yield* tableColumnsWithSql(sql, "bot_session_bindings");
        yield* makeBotSnapshotPlane(sql).upsertSessionBindingSnapshot(columns, input);
      }),
    );

  const deleteHomeFileSnapshot: BotRepository["Service"]["deleteHomeFileSnapshot"] = (input) =>
    runTransaction(
      database,
      "deleteHomeFileSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* makeBotSnapshotPlane(sql).deleteHomeFileSnapshot(input);
      }),
    );

  const upsertHomeFileSnapshot: BotRepository["Service"]["upsertHomeFileSnapshot"] = (input) =>
    runTransaction(
      database,
      "upsertHomeFileSnapshot",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const columns = yield* tableColumnsWithSql(sql, "bot_home_files");
        return yield* makeBotSnapshotPlane(sql).upsertHomeFileSnapshot(columns, input);
      }),
    );

  const upsertHomeSnapshotFile: BotRepository["Service"]["upsertHomeSnapshotFile"] = (input) =>
    runTransaction(
      database,
      "upsertHomeSnapshotFile",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* makeBotSnapshotPlane(sql).upsertHomeSnapshotFile(input);
      }),
    );

  return BotRepository.of({
    createBot,
    transaction,
    getBotRequest,
    completeBotRequest,
    getBot,
    listBots,
    updateBot,
    pauseBot,
    deleteBot,
    listFolders,
    upsertFolder,
    deleteFolder,
    createChat,
    getHomeChat,
    resetHomeChat,
    listChats,
    closeChat,
    writeHomeFile,
    writeHomeFilesAtomic,
    readHomeFile,
    listMemoryRevisions,
    undoMemoryRevision,
    createItem,
    getItem,
    getItemByReference,
    reassignItem,
    listItems,
    updateItem,
    addItemComment,
    listItemComments,
    linkItemResource,
    listItemLinks,
    upsertWait,
    getWait,
    listActiveWaits,
    resolveWait,
    upsertAutomation,
    listAutomations,
    saveCustomTemplate,
    listCustomTemplates,
    deleteCustomTemplate,
    readCoordinatorStateSnapshot,
    upsertCoordinatorStateSnapshot,
    deleteCoordinatorStateSnapshot,
    readBotSnapshotStatus,
    upsertBotSnapshot,
    readChatSnapshot,
    upsertChatSnapshot,
    archiveChatSnapshot,
    closeChatSnapshot,
    upsertChatBindingSnapshot,
    upsertSessionBindingSnapshot,
    deleteHomeFileSnapshot,
    upsertHomeFileSnapshot,
    upsertHomeSnapshotFile,
  });
});

export const layer: Layer.Layer<BotRepository, never, BotPersistence.BotDatabase> = Layer.effect(
  BotRepository,
  make,
);
