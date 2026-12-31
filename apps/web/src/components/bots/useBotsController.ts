import {
  BOT_GROUP_MESSAGE_SEND_OPERATION,
  BOT_WS_METHODS,
  aggregateBotsAcrossEnvironments,
  applyBotSnapshotUpdate,
  botChangesSyncRpcError,
  botGroupMessageIntentKey,
  botOfferRpcCalls,
  botSoulSeed,
  configureKnownBotThreadStorage,
  forgetKnownBotThreads,
  observeKnownBotChats,
  observeKnownBotGroupChats,
  reconcileKnownBotIds,
  rememberKnownBotChat,
  resetKnownBotThreadsForTest,
  botGroupMessageSendPayload,
  botHomeAuthorityRebindFailureMessage,
  botHomeWriteIntentAbandon,
  botHomeWriteIntentRetry,
  botHomeWriteIntentsList,
  closedBotHomeWriteIntents,
  botQueryKeys,
  buildBotCreateDraft,
  filterBotCapableEnvironments,
  buildBotHomeAuthorityRebindDraft,
  computeGlobalNeedsYouBadge,
  createBotChangesSync,
  createBotEnvironmentController,
  createBotIdempotencyRegistry,
  createBotRpcClientPool,
  isBotRpcTransportFailure,
  loadBotWorkspaceSnapshot,
  openBotHomeWriteIntents,
  type AggregatedBotEntry,
  type BotBeginRequestInput,
  type BotChangesSync,
  type BotChangesSyncPollResult,
  type BotRequestToken,
  type BotRpcConnectionResolution,
  type BotRpcPooledClient,
  type BotShellState,
  type BotWorkspaceRpcInvoke,
} from "@t3tools/client-runtime/bots";

import {
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import {
  type BotAutomationDeleteResult,
  type BotChangesListInput,
  type BotConnectorCredentials,
  type BotConnectorsLarkCancelQrInput,
  type BotConnectorsLarkCancelQrResult,
  type BotConnectorsLarkPollQrInput,
  type BotConnectorsLarkPollQrResult,
  type BotConnectorsLarkStartQrInput,
  type BotConnectorsLarkStartQrResult,
  type BotConnectorsTelegramSetupInput,
  type BotHomeWriteIntentView,
  type BotOffersConfirmInput,
  type BotOffersConfirmResult,
  type BotOffersDismissInput,
  type BotOffersDismissResult,
  type BotOffersGetInput,
  type BotOffersGetResult,
  type BotOffersPreviewInput,
  type BotOffersPreviewResult,
  type BotProactiveKind,
  type BotProactiveLookAroundSettings,
  type BotProactiveSaveInput,
  type BotProactiveSettingsView,
  type BotProactiveTidyUpSettings,
  type BotResourceChangeView,
  type BotSuggestionStatus,
  type BotSuggestionView,
  type BotSuggestionsListResult,
  type BotTidyUpUndoResult,
  type BotUndeliveredResultView,
  type BotWorkerStopInput,
  type BotWorkerStopResult,
  type BotWorkspaceSnapshotView,
  type BotWorkspaceGetInput,
  type BotWebhookCreateInput,
  type BotWebhookMutationResult,
  type BotWebhookSignatureUpdateInput,
  type BotWebhookTargetInput,
  BotWsRpcGroup,
} from "@t3tools/contracts/rpc";
import type {
  BotChatKind,
  BotChatStatus,
  BotConnectorPlatform,
  BotFolderId,
  BotFolderView,
  BotItemAssigneeKind,
  BotItemAssignmentEvent,
  BotItemHandoffStatus,
  BotItemLegacyAlias,
  BotItemReassignTarget,
  LarkConnectionMode,
  LarkRegion,
  BotNeedKind,
  BotNeedSummary,
  BotShellEvent,
  BotSummary,
  BotTemplateCategory,
  BotTemplateSummary,
  BotWebhookView,
  BotWorkerStatus,
  BotWorkerSummary,
} from "@t3tools/contracts/bots";
import type { BotId, BotMemoryPath, BotWorkerControlState } from "@t3tools/contracts/botMcp";
import type { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { mSource, msg } from "gt-react";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { create } from "zustand";

import { provideAtomRuntime } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../../connection/runtime";
import { resolveStorage } from "../../lib/storage";
import {
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useVisibleThreadShells } from "../../state/entities";
import { appAtomRegistry } from "../../rpc/atomRegistry";

/** The pooled client helpers moved to the shared runtime; re-exported for existing importers. */
export {
  botSoulSeed,
  createBotRpcClientPool,
  isBotRpcTransportFailure,
  normalizeBotRpcSocketUrl,
} from "@t3tools/client-runtime/bots";

export type BotTemplatePath = Extract<BotMemoryPath, string>;
export type BotRpcStatus = "idle" | "loading" | "ready" | "unavailable" | "error";

export interface BotMachineOption {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly connecting?: boolean | undefined;
  readonly machine: EnvironmentMachineKind;
}

export interface BotRecord {
  readonly botId: BotId;
  readonly name: string;
  readonly templateId: string | null;
  readonly status: "active" | "paused" | "archived";
  readonly pausedAt: string | null;
  readonly activeEpoch: number;
  readonly defaultMachine: string | null;
  readonly projectBindings: ReadonlyArray<{
    readonly projectId: string;
    readonly workspaceRoot?: string | null;
    readonly isPrimary?: boolean;
  }>;
  readonly mascot: string | null;
  /** Explicit manual sidebar position; bots without one follow positioned bots in stream order. */
  readonly position?: number | null;
  readonly pinned?: boolean;
  readonly folderId?: BotFolderId | null;
  readonly timeZone?: string | null;
  /** Saved Bot default; explicit null selects the environment default. */
  readonly botDefaultModelSelection?: ModelSelection | null;
  /** Saved Worker default; explicit null inherits the caller selection. */
  readonly workerDefaultModelSelection?: ModelSelection | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotChatView {
  readonly chatId: string;
  readonly botId: BotId;
  readonly kind: "home" | "side" | "automation" | "external" | "group";
  readonly title: string | null;
  readonly status: "open" | "archived" | "closed";
  readonly parentChatId: string | null;
  /** The native T3 thread this chat is bound to, once one exists. */
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly generation?: number | null | undefined;
  readonly locationState?: "preparing" | "ready" | "failed" | "closed" | undefined;
  readonly createdEpoch: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly closedAt: string | null;
}

/**
 * The native thread a chat renders in, or `null` while the server is still preparing it.
 * A `preparing`/`failed` chat has no thread of its own, so the UI must not fake one.
 */
export function botChatThreadRef(chat: BotChatView | null): ScopedThreadRef | null {
  if (chat === null || chat.locationState !== "ready") return null;
  const environmentId = chat.environmentId ?? null;
  const threadId = chat.threadId ?? null;
  if (environmentId === null || threadId === null) return null;
  return { environmentId, threadId };
}

export interface BotThreadBinding {
  /** Native thread environment; a moved Bot's Home chat points at its coordinator machine. */
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly botId: BotId;
  readonly chatId: string;
  readonly chatKind: BotChatView["kind"];
  readonly title: string | null;
  /** Home server whose workspace owns this Bot; absent on legacy persisted entries. */
  readonly homeEnvironmentId?: EnvironmentId;
}

export function botThreadBindingHomeEnvironmentId(binding: BotThreadBinding): EnvironmentId {
  return binding.homeEnvironmentId ?? binding.environmentId;
}

export function botThreadBindingBelongsToHome(
  binding: BotThreadBinding,
  homeEnvironmentId: EnvironmentId | null,
): boolean {
  return (
    homeEnvironmentId !== null &&
    String(botThreadBindingHomeEnvironmentId(binding)) === String(homeEnvironmentId)
  );
}

export function botThreadBindingKey(ref: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): string {
  return `${ref.environmentId}:${ref.threadId}`;
}

export function botThreadBindingsFromChats(
  chats: ReadonlyArray<BotChatView>,
  homeEnvironmentId?: EnvironmentId | null,
): Record<string, BotThreadBinding> {
  const bindings: Record<string, BotThreadBinding> = {};
  for (const chat of chats) {
    const ref = botChatThreadRef(chat);
    if (ref === null) continue;
    bindings[botThreadBindingKey(ref)] = {
      environmentId: ref.environmentId,
      threadId: ref.threadId,
      botId: chat.botId,
      chatId: chat.chatId,
      chatKind: chat.kind,
      title: chat.title,
      ...(homeEnvironmentId === undefined || homeEnvironmentId === null
        ? {}
        : { homeEnvironmentId }),
    };
  }
  return bindings;
}

export function findBotThreadBinding(
  bindings: Readonly<Record<string, BotThreadBinding>>,
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
): BotThreadBinding | null {
  if (ref === null) return null;
  return bindings[botThreadBindingKey(ref)] ?? null;
}

const observeKnownChatsForBot = (
  environmentId: EnvironmentId,
  botId: BotId,
  chats: ReadonlyArray<BotChatView>,
): void => {
  observeKnownBotChats({
    homeEnvironmentId: String(environmentId),
    botId: String(botId),
    chats: chats.map((chat) => ({
      chatId: chat.chatId,
      kind: chat.kind,
      environmentId: chat.environmentId === undefined ? null : chat.environmentId,
      threadId: chat.threadId === undefined ? null : chat.threadId,
    })),
  });
};

const rememberKnownChatForBot = (
  environmentId: EnvironmentId,
  botId: BotId | string,
  chat: {
    readonly chatId: string;
    readonly kind: string;
    readonly environmentId?: EnvironmentId | null | undefined;
    readonly threadId?: ThreadId | null | undefined;
  },
): void => {
  rememberKnownBotChat({
    homeEnvironmentId: String(environmentId),
    botId: String(botId),
    chat: {
      chatId: chat.chatId,
      kind: chat.kind,
      environmentId: chat.environmentId === undefined ? null : chat.environmentId,
      threadId: chat.threadId === undefined ? null : chat.threadId,
    },
  });
};

export interface BotMemoryFileView {
  readonly botId: BotId;
  readonly path: BotMemoryPath;
  readonly revision: number;
  readonly content: string | null;
  readonly updatedAt: string | null;
}

export interface BotMemoryWriteView {
  readonly botId: BotId;
  readonly path: BotMemoryPath;
  readonly revision: number;
  readonly content: string;
  readonly createdAt: string;
  readonly replayed: boolean;
}

export interface BotMemoryUndoView {
  readonly botId: BotId;
  readonly path: BotMemoryPath;
  readonly revision: number;
  readonly content: string;
  readonly revertedFromRevision: number;
  readonly createdAt: string;
  readonly replayed: boolean;
}

export interface BotMemoryRevisionView {
  readonly botId: BotId;
  readonly path: BotMemoryPath;
  readonly revision: number;
  readonly kind: "write" | "undo";
  readonly digest: string;
  readonly revertedFromRevision: number | null;
  readonly createdAt: string;
}

export interface BotItemView {
  readonly itemId: string;
  readonly botId: BotId;
  readonly chatId: string | null;
  readonly number: number;
  readonly title: string;
  readonly description: string | null;
  readonly doneMeans: string | null;
  readonly status: "planned" | "working" | "waiting" | "needs_you" | "done" | "canceled";
  readonly version: number;
  readonly snoozedUntil: string | null;
  readonly closeNote: string | null;
  readonly lastActivityAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
  readonly assigneeKind?: BotItemAssigneeKind;
  readonly assignmentVersion?: number;
  readonly handoffStatus?: BotItemHandoffStatus;
  readonly handoffError?: string | null;
  readonly legacyAliases?: ReadonlyArray<BotItemLegacyAlias>;
  readonly assignmentEvents?: ReadonlyArray<BotItemAssignmentEvent>;
}

export interface BotCommentView {
  readonly commentId: string;
  readonly itemId: string;
  readonly authorKind: "owner" | "bot" | "worker" | "system";
  readonly authorId: string | null;
  readonly body: string;
  readonly createdAt: string;
}

export interface BotWaitView {
  readonly waitId: string;
  readonly botId: BotId;
  readonly chatId: string | null;
  readonly itemId: string | null;
  readonly kind: string;
  readonly reason: string;
  readonly status: "active" | "resolved" | "cancelled" | "expired";
  readonly dueAt: string | null;
  readonly resolution: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly resolvedAt: string | null;
}

export interface BotNowView {
  readonly needsYou: number;
  readonly working: number;
  readonly needs: ReadonlyArray<{
    readonly kind: string;
    readonly key: string;
    readonly title: string | null;
    readonly chatId: string | null;
  }>;
  readonly passiveWaits: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly chatId: string | null;
  }>;
}

export interface BotThreadControlView {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly state: BotWorkerControlState;
  readonly botId: string | null;
  readonly bindingId: string | null;
  readonly controlVersion: number;
  readonly updatedAt: string | null;
}

/** Guards nullable wire thread ids before navigating or keying per-thread state. */
export function hasBotThreadId(threadId: ThreadId | null | undefined): threadId is ThreadId {
  return typeof threadId === "string" && threadId.length > 0;
}

export interface BotCreateResultView {
  readonly bot: BotRecord;
  readonly homeChat: BotChatView;
  readonly skills: ReadonlyArray<string>;
}

export interface BotFailureInfo {
  readonly kind:
    | "disabled"
    | "conflict"
    | "not_found"
    | "validation"
    | "unauthorized"
    | "unavailable"
    | "unknown";
  readonly message: string;
  readonly code?: string;
  readonly expectedVersion?: number;
  readonly actualVersion?: number;
  readonly cause?: unknown;
}

type BotWsRpcClient = RpcClient.FromGroup<typeof BotWsRpcGroup, RpcClientError.RpcClientError>;
type BotRpcSuccess<M extends keyof BotWsRpcClient> = Effect.Success<ReturnType<BotWsRpcClient[M]>>;

export type BotWorkerView = BotRpcSuccess<typeof BOT_WS_METHODS.workersList>["workers"][number];
export type BotItemGetResultView = BotRpcSuccess<typeof BOT_WS_METHODS.itemGet>;
export type BotItemReassignResultView = BotRpcSuccess<typeof BOT_WS_METHODS.itemReassign>;
export type BotActionTraceView = BotRpcSuccess<
  typeof BOT_WS_METHODS.actionsList
>["actions"][number];
export type BotWaitAnswerView = BotRpcSuccess<typeof BOT_WS_METHODS.waitsAnswer>;
export type BotHandoffResultView = BotRpcSuccess<typeof BOT_WS_METHODS.handoffThread>;
export type BotAutomationView = BotRpcSuccess<
  typeof BOT_WS_METHODS.automationsList
>["automations"][number];
export type BotAutomationRunView = BotRpcSuccess<typeof BOT_WS_METHODS.automationsRunNow>["run"];
export type BotConnectorAccountView = BotRpcSuccess<
  typeof BOT_WS_METHODS.connectorsList
>["accounts"][number];
const BOT_CONNECTORS_TELEGRAM_SETUP_METHOD = "bots.connectors.telegram.setup" as const;
type BotConnectorsTelegramSetupSuccess = BotRpcSuccess<typeof BOT_CONNECTORS_TELEGRAM_SETUP_METHOD>;
export type BotProactiveRunNowResultView = BotRpcSuccess<typeof BOT_WS_METHODS.proactiveRunNow>;
export type BotSuggestionActionResultView = BotRpcSuccess<typeof BOT_WS_METHODS.suggestionsAccept>;

export type BotSuggestionAcceptResult =
  | {
      readonly ok: true;
      readonly startedThreadId: ThreadId | null;
      readonly startedRunId: RunId | null;
    }
  | { readonly ok: false; readonly error: BotFailureInfo };
export type BotGroupView = BotRpcSuccess<typeof BOT_WS_METHODS.groupsList>["groups"][number];
export type BotGroupThreadView = BotRpcSuccess<typeof BOT_WS_METHODS.groupsThreadNew>["thread"];
export interface BotGroupCreateResultView {
  readonly group: BotGroupView;
  readonly initialThread?: BotGroupThreadView | undefined;
}
export type BotGroupThreadsListResultView = BotRpcSuccess<typeof BOT_WS_METHODS.groupsThreadsList>;
export type BotGroupMessagesListResultView = BotRpcSuccess<
  typeof BOT_WS_METHODS.groupsMessagesList
>;
export type BotGroupMessageView = BotGroupMessagesListResultView["messages"][number];
export type BotThreadResolveView = BotRpcSuccess<typeof BOT_WS_METHODS.threadResolve>;
export type BotGroupRouteView = BotRpcSuccess<typeof BOT_WS_METHODS.groupsMessageSend>;
export type BotGroupRunStopView = BotRpcSuccess<typeof BOT_WS_METHODS.groupsRunStop>;
export type BotGroupThreadDeleteView = BotRpcSuccess<typeof BOT_WS_METHODS.groupsThreadDelete>;
export type BotSummariesListResultView = BotRpcSuccess<typeof BOT_WS_METHODS.summariesList>;
export type BotCoordinatorStateView = NonNullable<
  BotRpcSuccess<typeof BOT_WS_METHODS.switchStatus>
>;
export type BotPreflightReportView = BotRpcSuccess<typeof BOT_WS_METHODS.switchPreflight>;
export type BotCoordinatorSwitchView = BotRpcSuccess<typeof BOT_WS_METHODS.switchCancel>;
export type BotSwitchMoveResultView = BotRpcSuccess<typeof BOT_WS_METHODS.switchMove>;
export type BotBackupManifestView = BotRpcSuccess<typeof BOT_WS_METHODS.backupCreate>;
export type BotBackupVerificationView = BotRpcSuccess<typeof BOT_WS_METHODS.backupVerify>;
export type BotHomeAuthorityRebindView = BotRpcSuccess<typeof BOT_WS_METHODS.homeAuthorityRebind>;
export type BotBackupRestoreView = BotRpcSuccess<typeof BOT_WS_METHODS.backupRestore>;
export type BotImportPlanView = BotRpcSuccess<typeof BOT_WS_METHODS.importPlan>;
export type BotImportApplyResultView = BotRpcSuccess<typeof BOT_WS_METHODS.importApply>;
export type BotCustomTemplateView = BotRpcSuccess<
  typeof BOT_WS_METHODS.templatesListCustom
>["templates"][number];
export type BotGroupMemberView = BotRpcSuccess<
  typeof BOT_WS_METHODS.groupsMembersList
>["members"][number];
export type BotChatHistorySegmentView = BotRpcSuccess<
  typeof BOT_WS_METHODS.chatsHistory
>["segments"][number];

export interface BotCustomTemplateSaveInput {
  readonly templateId?: string;
  readonly name: string;
  readonly description?: string | null;
  readonly category?: string | null;
  readonly mascot?: string | null;
  readonly template: unknown;
}

export type BotAutomationRunsInput = {
  readonly botId?: BotId;
  readonly automationId?: string;
  readonly limit?: number;
};

export interface BotGroupMemberRemoveInput {
  readonly groupId: string;
  readonly botId: string;
  readonly machineId?: string;
}

export interface BotChatHistoryInput {
  readonly botId: BotId;
  readonly chatId: string;
  readonly generation?: number;
  readonly limit?: number;
}

export interface BotImportApplyRpcInput {
  readonly sourceDir: string;
  readonly botId?: BotId;
  readonly dryRun?: boolean;
  readonly selectedIds?: ReadonlyArray<string>;
}

export type BotAutomationStatus = BotAutomationView["status"];

/** Honest native run state of a worker's thread; `unknown` when this client cannot read it. */
export type BotWorkerRunStatus =
  | "running"
  | "waiting"
  | "idle"
  | "completed"
  | "failed"
  | "unknown";

/** Execution state, carried beside `controlState` so the two are never rendered as one. */
export interface BotWorkerRunView {
  readonly runStatus: BotWorkerRunStatus;
  readonly latestRunId: string | null;
}

export interface BotWaitDecision {
  readonly kind: "approve" | "reject" | "answer";
  readonly text?: string;
}

export interface BotHandoffRpcInput {
  readonly clientRequestId: string;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly goal?: string;
  readonly targetChatId?: string | null;
}

export type BotItemReassignActionInput = {
  readonly itemId: string;
  readonly expectedVersion: number;
  readonly target: BotItemReassignTarget;
  readonly note?: string | null | undefined;
  readonly clientRequestId?: string | undefined;
  /** Source hosting Bot the item belonged to before the move, used to refresh both sides. */
  readonly sourceBotId?: BotId | null | undefined;
};

export type BotItemGetRpcInput =
  | { readonly itemId: string }
  | { readonly botId: BotId; readonly number: number };

export type BotItemReassignRpcInput = {
  readonly itemId: string;
  readonly expectedVersion: number;
  readonly target: BotItemReassignTarget;
  readonly note?: string | null | undefined;
  readonly clientRequestId?: string | undefined;
};

export interface BotAutomationUpsertRpcInput {
  readonly botId: BotId;
  readonly automationId?: string;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly timeZone: string;
  readonly deliveryTarget?: string | null;
  readonly status?: BotAutomationStatus;
}

export interface BotConnectorConnectRpcInput {
  readonly botId: BotId;
  readonly platform: BotConnectorPlatform;
  readonly accountId: string;
  readonly displayName?: string | null;
  readonly pairingCode?: string;
  readonly allowedSenderIds?: ReadonlyArray<string>;
  /** Lark region; defaults to feishu on the server when omitted. */
  readonly region?: LarkRegion;
  /** Lark delivery mode; defaults to webhook on the server when omitted. */
  readonly connectionMode?: LarkConnectionMode;
  /** Write-only secrets; the account view never echoes them back. */
  readonly credentials?: BotConnectorCredentials;
}

export interface BotGroupMemberInput {
  readonly botId: string;
  readonly machineId?: string;
  readonly handle?: string;
  readonly sessionId?: string;
}

export interface BotGroupsCreateRpcInput {
  readonly id?: string;
  readonly name: string;
  readonly memberBotIds?: ReadonlyArray<string>;
  readonly members?: ReadonlyArray<BotGroupMemberInput>;
  readonly description?: string | null;
  readonly maxBotHopDepth?: number;
  readonly initialTopicTitle?: string;
}

export interface BotGroupMemberAddInput extends BotGroupMemberInput {
  readonly groupId: string;
}

export interface BotGroupsMessageSendRpcInput {
  readonly groupId: string;
  readonly threadId: string;
  readonly text: string;
  /** Stable per-intent replay key, minted by the store so a double click sends one message. */
  readonly clientRequestId?: string;
}

export type BotRpcResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: BotFailureInfo };

export interface BotRpcInvoker {
  readonly list: () => Promise<BotRpcResult<{ readonly bots: ReadonlyArray<BotRecord> }>>;
  readonly get: (
    botId: BotId,
  ) => Promise<BotRpcResult<{ readonly bot: BotRecord; readonly homeChat: BotChatView }>>;
  readonly create: (input: {
    readonly name?: string;
    readonly templateId?: string;
    readonly projectIds?: ReadonlyArray<ProjectId>;
    readonly defaultMachine?: string | null;
    readonly mascot?: string;
    /** Device IANA zone; the server stores it once with the Bot instead of a follow-up write. */
    readonly timeZone?: string;
    readonly goal?: string;
    readonly soulContent?: string;
    readonly modelSelection?: ModelSelection | null;
    readonly clientRequestId?: string;
  }) => Promise<BotRpcResult<BotCreateResultView>>;
  readonly update: (input: {
    readonly botId: BotId;
    readonly name?: string;
    readonly status?: "active" | "paused" | "archived";
    readonly mascot?: string | null;
    readonly projectIds?: ReadonlyArray<ProjectId>;
    readonly defaultMachine?: string | null;
    readonly position?: number | null;
    readonly pinned?: boolean | null;
    readonly folderId?: BotFolderId | null;
    readonly botDefaultModelSelection?: ModelSelection | null;
    readonly workerDefaultModelSelection?: ModelSelection | null;
    readonly clientRequestId?: string;
  }) => Promise<BotRpcResult<{ readonly bot: BotRecord }>>;
  readonly remove: (
    botId: BotId,
  ) => Promise<BotRpcResult<{ readonly botId: BotId; readonly deleted: boolean }>>;
  readonly copy: (input: {
    readonly sourceBotId: BotId;
    readonly name: string;
    readonly includeMemory: boolean;
    readonly clientRequestId?: string;
  }) => Promise<BotRpcResult<BotCreateResultView>>;
  readonly templatesList: () => Promise<
    BotRpcResult<{ readonly templates: ReadonlyArray<BotTemplateSummary> }>
  >;
  readonly templatesListCustom: () => Promise<
    BotRpcResult<{ readonly templates: ReadonlyArray<BotCustomTemplateView> }>
  >;
  readonly templatesSave: (
    input: BotCustomTemplateSaveInput,
  ) => Promise<BotRpcResult<{ readonly template: BotCustomTemplateView }>>;
  readonly templatesDelete: (input: {
    readonly templateId: string;
  }) => Promise<BotRpcResult<{ readonly templateId: string; readonly deleted: boolean }>>;
  readonly homeChatOpen: (botId: BotId) => Promise<BotRpcResult<{ readonly chat: BotChatView }>>;
  readonly homeChatReset: (
    botId: BotId,
    chatId?: string,
  ) => Promise<
    BotRpcResult<{ readonly chat: BotChatView; readonly archivedChatId: string | null }>
  >;
  readonly sideChatOpen: (
    botId: BotId,
    title: string,
  ) => Promise<BotRpcResult<{ readonly chat: BotChatView }>>;
  readonly sideChatClose: (
    botId: BotId,
    chatId: string,
    reason?: "closed" | "deleted" | "replaced",
  ) => Promise<BotRpcResult<{ readonly chat: BotChatView; readonly handedOver: boolean }>>;
  readonly homeFileRead: (
    botId: BotId,
    path: BotMemoryPath,
  ) => Promise<BotRpcResult<BotMemoryFileView>>;
  readonly homeFileWrite: (
    botId: BotId,
    input: {
      readonly path: BotMemoryPath;
      readonly content: string;
      readonly baseVersion?: number;
      readonly clientRequestId?: string;
    },
  ) => Promise<BotRpcResult<BotMemoryWriteView>>;
  readonly memoryRevisionsList: (
    botId: BotId,
    path?: BotMemoryPath,
  ) => Promise<BotRpcResult<{ readonly revisions: ReadonlyArray<BotMemoryRevisionView> }>>;
  readonly memoryRevisionUndo: (
    botId: BotId,
    input: { readonly revision: number; readonly clientRequestId?: string },
  ) => Promise<BotRpcResult<BotMemoryUndoView>>;
  readonly homeWriteIntentsList: (
    botId: BotId,
    limit?: number,
    options?: { readonly includeClosed?: boolean },
  ) => Promise<BotRpcResult<{ readonly intents: ReadonlyArray<BotHomeWriteIntentView> }>>;
  readonly homeWriteIntentRetry: (input: {
    readonly botId: BotId;
    readonly intentId: string;
  }) => Promise<BotRpcResult<{ readonly intent: BotHomeWriteIntentView }>>;
  readonly homeWriteIntentAbandon: (input: {
    readonly botId: BotId;
    readonly intentId: string;
    readonly note?: string;
  }) => Promise<BotRpcResult<{ readonly intent: BotHomeWriteIntentView }>>;
  readonly itemsList: (
    botId: BotId,
    status?: BotItemView["status"],
  ) => Promise<BotRpcResult<{ readonly items: ReadonlyArray<BotItemView> }>>;
  readonly itemCreate: (
    botId: BotId,
    input: {
      readonly chatId?: string | null;
      readonly title: string;
      readonly description?: string | null;
      readonly doneMeans?: string | null;
      readonly status?: BotItemView["status"];
      readonly clientRequestId?: string;
    },
  ) => Promise<BotRpcResult<{ readonly item: BotItemView }>>;
  readonly itemUpdate: (
    itemId: string,
    input: {
      readonly expectedVersion?: number;
      readonly title?: string;
      readonly description?: string | null;
      readonly status?: BotItemView["status"];
      readonly closeNote?: string | null;
    },
  ) => Promise<BotRpcResult<{ readonly item: BotItemView }>>;
  readonly itemGet: (input: BotItemGetRpcInput) => Promise<BotRpcResult<BotItemGetResultView>>;
  readonly itemReassign: (
    input: BotItemReassignRpcInput,
  ) => Promise<BotRpcResult<BotItemReassignResultView>>;
  readonly itemCommentAdd: (
    itemId: string,
    input: {
      readonly authorKind: "owner" | "bot" | "worker" | "system";
      readonly authorId?: string | null;
      readonly body: string;
      readonly clientRequestId?: string;
    },
  ) => Promise<BotRpcResult<{ readonly comment: BotCommentView }>>;
  readonly waitUpsert: (
    botId: BotId,
    input: {
      readonly waitId?: string;
      readonly chatId?: string | null;
      readonly itemId?: string | null;
      readonly kind?: string;
      readonly reason: string;
      readonly dueAt?: string | null;
    },
  ) => Promise<BotRpcResult<{ readonly wait: BotWaitView }>>;
  readonly waitResolve: (
    waitId: string,
    input: {
      readonly status?: "resolved" | "cancelled" | "expired";
      readonly resolution?: string | null;
    },
  ) => Promise<BotRpcResult<{ readonly wait: BotWaitView }>>;
  /** One answer per wait: the same `clientRequestId` replays, a second answer reads `already_resolved`. */
  readonly waitsAnswer: (input: {
    readonly botId: BotId;
    readonly waitId: string;
    readonly clientRequestId: string;
    readonly expectedVersion?: number;
    readonly decision: BotWaitDecision;
  }) => Promise<BotRpcResult<BotWaitAnswerView>>;
  /**
   * Asks the target environment to prove what happened to one action. `resolved: false` means the
   * target still cannot say, so the row stays `frozen_unknown` for a human to look at again.
   */
  readonly actionsRecheck: (input: {
    readonly botId: BotId;
    readonly actionId: string;
  }) => Promise<BotRpcResult<{ readonly action: BotActionTraceView; readonly resolved: boolean }>>;
  /** Relaunches a failed or closed chat's native thread; the answer carries the new binding. */
  readonly chatsEnsureReady: (input: {
    readonly botId: BotId;
    readonly chatId: string;
  }) => Promise<BotRpcResult<{ readonly chat: BotChatView }>>;
  readonly nowGet: (botId: BotId) => Promise<BotRpcResult<BotNowView>>;
  /** One batched read of a Bot's chats, items, per-item comments, waits and settings. */
  readonly workspaceGet: (input: {
    readonly botId: BotId;
  }) => Promise<BotRpcResult<BotWorkspaceSnapshotView>>;
  /** Batched homepage summaries for every Bot; replaces `list` + per-bot `nowGet`. */
  readonly summariesList?: (input?: {
    readonly botIds?: ReadonlyArray<BotId>;
  }) => Promise<BotRpcResult<BotSummariesListResultView>>;
  /** Incremental `bot_changes` cursor read. */
  readonly changesList: (
    input: BotChangesListInput,
  ) => Promise<BotRpcResult<BotRpcSuccess<typeof BOT_WS_METHODS.changesList>>>;
  /** One narrow lookup for the ready chat binding behind a native thread. */
  readonly botThreadResolve?: (input: {
    readonly threadId: ThreadId;
  }) => Promise<BotRpcResult<BotThreadResolveView>>;
  readonly threadControlGet: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Promise<BotRpcResult<BotThreadControlView>>;
  readonly threadControlTakeOver: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Promise<BotRpcResult<BotThreadControlView>>;
  readonly threadControlHandBack: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    input: { readonly botId: string; readonly bindingId: string; readonly expectedVersion: number },
  ) => Promise<BotRpcResult<BotThreadControlView>>;
  readonly chatsList: (input: {
    readonly botId: BotId;
    readonly kind?: BotChatKind;
    readonly status?: BotChatStatus;
  }) => Promise<BotRpcResult<{ readonly chats: ReadonlyArray<BotChatView> }>>;
  readonly chatsHistory: (input: BotChatHistoryInput) => Promise<
    BotRpcResult<{
      readonly chatId: string;
      readonly segments: ReadonlyArray<BotChatHistorySegmentView>;
    }>
  >;
  readonly itemCommentsList: (
    itemId: string,
  ) => Promise<BotRpcResult<{ readonly comments: ReadonlyArray<BotCommentView> }>>;
  readonly waitsList: (input?: {
    readonly botId?: BotId;
    readonly itemId?: string;
    readonly kind?: string;
  }) => Promise<BotRpcResult<{ readonly waits: ReadonlyArray<BotWaitView> }>>;
  readonly workersList: (input?: {
    readonly botId?: BotId;
    readonly status?: BotWorkerRunStatus;
    readonly controlState?: BotWorkerControlState;
    readonly targetEnvironmentId?: EnvironmentId;
  }) => Promise<BotRpcResult<{ readonly workers: ReadonlyArray<BotWorkerView> }>>;
  readonly workersStop: (input: BotWorkerStopInput) => Promise<BotRpcResult<BotWorkerStopResult>>;
  readonly handoffThread: (
    input: BotHandoffRpcInput,
  ) => Promise<BotRpcResult<BotHandoffResultView>>;
  readonly automationsList: (input: {
    readonly botId: BotId;
    readonly status?: BotAutomationStatus;
  }) => Promise<BotRpcResult<{ readonly automations: ReadonlyArray<BotAutomationView> }>>;
  readonly automationsUpsert: (
    input: BotAutomationUpsertRpcInput,
  ) => Promise<BotRpcResult<{ readonly automation: BotAutomationView }>>;
  readonly automationsPause: (
    automationId: string,
  ) => Promise<BotRpcResult<{ readonly automation: BotAutomationView }>>;
  readonly automationsResume: (
    automationId: string,
  ) => Promise<BotRpcResult<{ readonly automation: BotAutomationView }>>;
  readonly automationsRunNow: (
    automationId: string,
  ) => Promise<BotRpcResult<{ readonly run: BotAutomationRunView }>>;
  readonly automationsDelete: (input: {
    readonly automationId: string;
    readonly expectedEpoch?: number;
  }) => Promise<BotRpcResult<{ readonly automationId: string; readonly deleted: boolean }>>;
  readonly automationsCancelRun: (input: {
    readonly runId: string;
    readonly expectedEpoch?: number;
  }) => Promise<BotRpcResult<{ readonly run: BotAutomationRunView }>>;
  readonly automationsListRuns: (
    input?: BotAutomationRunsInput,
  ) => Promise<BotRpcResult<{ readonly runs: ReadonlyArray<BotAutomationRunView> }>>;
  readonly getWebhook: (
    input: BotWebhookTargetInput,
  ) => Promise<BotRpcResult<{ readonly webhook: BotWebhookView | null }>>;
  readonly createWebhook: (
    input: BotWebhookCreateInput,
  ) => Promise<BotRpcResult<BotWebhookMutationResult>>;
  readonly rotateWebhook: (
    input: BotWebhookTargetInput,
  ) => Promise<BotRpcResult<BotWebhookMutationResult>>;
  readonly updateWebhookSignature: (
    input: BotWebhookSignatureUpdateInput,
  ) => Promise<BotRpcResult<BotWebhookMutationResult>>;
  readonly deleteWebhook: (
    input: BotWebhookTargetInput,
  ) => Promise<BotRpcResult<BotAutomationDeleteResult>>;
  readonly connectorsList: (input?: {
    readonly botId?: BotId;
    readonly platform?: BotConnectorPlatform;
  }) => Promise<BotRpcResult<{ readonly accounts: ReadonlyArray<BotConnectorAccountView> }>>;
  readonly connectorsConnect: (
    input: BotConnectorConnectRpcInput,
  ) => Promise<BotRpcResult<{ readonly account: BotConnectorAccountView }>>;
  readonly connectorsDisconnect: (input: {
    readonly platform: BotConnectorPlatform;
    readonly accountId: string;
  }) => Promise<BotRpcResult<{ readonly account: BotConnectorAccountView }>>;
  readonly connectorsLarkStartQr: (
    input: BotConnectorsLarkStartQrInput,
  ) => Promise<BotRpcResult<BotConnectorsLarkStartQrResult>>;
  readonly connectorsLarkPollQr: (
    input: BotConnectorsLarkPollQrInput,
  ) => Promise<BotRpcResult<BotConnectorsLarkPollQrResult>>;
  readonly connectorsLarkCancelQr: (
    input: BotConnectorsLarkCancelQrInput,
  ) => Promise<BotRpcResult<BotConnectorsLarkCancelQrResult>>;
  readonly connectorsTelegramSetup: (
    input: BotConnectorsTelegramSetupInput,
  ) => Promise<BotRpcResult<BotConnectorsTelegramSetupSuccess>>;
  readonly foldersList: () => Promise<
    BotRpcResult<{ readonly folders: ReadonlyArray<BotFolderView> }>
  >;
  readonly foldersUpsert: (input: {
    readonly folderId?: BotFolderId;
    readonly name: string;
    readonly position?: number;
    readonly collapsed?: boolean;
  }) => Promise<BotRpcResult<{ readonly folder: BotFolderView }>>;
  readonly foldersDelete: (input: {
    readonly folderId: BotFolderId;
  }) => Promise<BotRpcResult<{ readonly folderId: BotFolderId; readonly deleted: boolean }>>;
  readonly proactiveGet: (botId: BotId) => Promise<BotRpcResult<BotProactiveSettingsView>>;
  readonly proactiveSave: (
    input: BotProactiveSaveInput,
  ) => Promise<BotRpcResult<BotProactiveSettingsView>>;
  readonly proactiveRunNow: (input: {
    readonly botId: BotId;
    readonly kind: BotProactiveKind;
  }) => Promise<BotRpcResult<{ readonly run: BotAutomationRunView }>>;
  readonly suggestionsList: (input: {
    readonly botId: BotId;
    readonly status?: BotSuggestionStatus;
  }) => Promise<BotRpcResult<BotSuggestionsListResult>>;
  readonly suggestionsAccept: (input: {
    readonly suggestionId: string;
  }) => Promise<BotRpcResult<BotSuggestionActionResultView>>;
  readonly suggestionsDismiss: (input: {
    readonly suggestionId: string;
  }) => Promise<BotRpcResult<{ readonly suggestion: BotSuggestionView }>>;
  readonly tidyUpUndo: (input: {
    readonly botId: BotId;
    readonly revisionId: number;
  }) => Promise<BotRpcResult<BotTidyUpUndoResult>>;
  readonly botOffersGet: (input: BotOffersGetInput) => Promise<BotRpcResult<BotOffersGetResult>>;
  readonly botOffersPreview: (
    input: BotOffersPreviewInput,
  ) => Promise<BotRpcResult<BotOffersPreviewResult>>;
  readonly botOffersConfirm: (
    input: BotOffersConfirmInput,
  ) => Promise<BotRpcResult<BotOffersConfirmResult>>;
  readonly botOffersDismiss: (
    input: BotOffersDismissInput,
  ) => Promise<BotRpcResult<BotOffersDismissResult>>;
  readonly groupsList: () => Promise<
    BotRpcResult<{ readonly groups: ReadonlyArray<BotGroupView> }>
  >;
  readonly groupsCreate: (
    input: BotGroupsCreateRpcInput,
  ) => Promise<BotRpcResult<BotGroupCreateResultView>>;
  readonly groupsThreadNew: (input: {
    readonly groupId: string;
    readonly title?: string;
  }) => Promise<BotRpcResult<{ readonly thread: BotGroupThreadView }>>;
  readonly groupsThreadDelete: (input: {
    readonly groupId: string;
    readonly threadId: string;
  }) => Promise<BotRpcResult<BotGroupThreadDeleteView>>;
  readonly groupsThreadsList: (input: {
    readonly groupId: string;
    readonly cursor?: string;
    readonly limit?: number;
  }) => Promise<BotRpcResult<BotGroupThreadsListResultView>>;
  readonly groupsMessagesList: (input: {
    readonly groupId: string;
    readonly threadId: string;
    readonly beforeSequence?: number;
    readonly afterSequence?: number;
    readonly limit?: number;
  }) => Promise<BotRpcResult<BotGroupMessagesListResultView>>;
  readonly groupsMessageSend: (
    input: BotGroupsMessageSendRpcInput,
  ) => Promise<BotRpcResult<BotGroupRouteView>>;
  readonly groupsRunStop: (input: {
    readonly groupId: string;
    readonly threadId: string;
  }) => Promise<BotRpcResult<BotGroupRunStopView>>;
  readonly groupsMembersList: (input: {
    readonly groupId: string;
  }) => Promise<BotRpcResult<{ readonly members: ReadonlyArray<BotGroupMemberView> }>>;
  readonly groupsMembersAdd: (
    input: BotGroupMemberAddInput,
  ) => Promise<BotRpcResult<{ readonly member: BotGroupMemberView }>>;
  readonly groupsMembersRemove: (input: BotGroupMemberRemoveInput) => Promise<
    BotRpcResult<{
      readonly groupId: string;
      readonly botId: string;
      readonly removed: boolean;
      readonly member: BotGroupMemberView | null;
    }>
  >;
  readonly switchStatus: (botId: BotId) => Promise<BotRpcResult<BotCoordinatorStateView | null>>;
  readonly switchPreflight: (input: {
    readonly botId: BotId;
    readonly targetEnvironmentId: EnvironmentId;
  }) => Promise<BotRpcResult<BotPreflightReportView>>;
  readonly switchMove: (input: {
    readonly botId: BotId;
    readonly targetEnvironmentId: EnvironmentId;
    readonly switchId?: string;
    readonly clientRequestId?: string;
    readonly expectedEpoch?: number;
    readonly sourceOffline?: boolean;
  }) => Promise<BotRpcResult<BotSwitchMoveResultView>>;
  readonly switchCancel: (input: {
    readonly botId: BotId;
    readonly switchId: string;
  }) => Promise<BotRpcResult<BotCoordinatorSwitchView>>;
  readonly switchReconfirm: (input: {
    readonly botId: BotId;
    readonly targetEnvironmentId: EnvironmentId;
    readonly expectedEpoch?: number;
  }) => Promise<BotRpcResult<BotCoordinatorStateView>>;
  /** Rewrites the bot's recorded Home to a machine this server can see, naming the stale value. */
  readonly homeAuthorityRebind: (input: {
    readonly botId: BotId;
    readonly expectedHomeMachineId: string;
    readonly homeMachineId: string;
  }) => Promise<BotRpcResult<BotHomeAuthorityRebindView>>;
  readonly backupCreate: (input: {
    readonly outputDir: string;
  }) => Promise<BotRpcResult<BotBackupManifestView>>;
  readonly backupVerify: (input: {
    readonly backupDir: string;
  }) => Promise<BotRpcResult<BotBackupVerificationView>>;
  readonly backupRestore: (input: {
    readonly backupDir: string;
    readonly confirmMaintenanceRestore: boolean;
  }) => Promise<BotRpcResult<BotBackupRestoreView>>;
  readonly importPlan: (input: {
    readonly sourceDir: string;
  }) => Promise<BotRpcResult<BotImportPlanView>>;
  readonly importApply: (
    input: BotImportApplyRpcInput,
  ) => Promise<BotRpcResult<BotImportApplyResultView>>;
}

/** A preflight only unlocks the Bot and target machine it actually verified. */
export function switchPreflightSatisfied(
  preflight: BotPreflightReportView | null,
  targetEnvironmentId: string,
  botId: BotId,
): boolean {
  const target = targetEnvironmentId.trim();
  if (target.length === 0 || preflight === null || !preflight.ok) return false;
  return preflight.targetMachineId.trim() === target && String(preflight.botId) === String(botId);
}

type AnyRecord = Readonly<Record<string, unknown>>;

const asRecord = (value: unknown): AnyRecord | null =>
  typeof value === "object" && value !== null ? (value as AnyRecord) : null;

const numberField = (record: AnyRecord, key: string): number | undefined => {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
};

const stringField = (record: AnyRecord, key: string): string | undefined => {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

/** Walks nested causes: Effect RPC surfaces a server failure either directly or wrapped by a client reason. */
function taggedFailure(value: unknown, depth = 0): AnyRecord | null {
  if (depth > 4) return null;
  const record = asRecord(value);
  if (record === null) return null;
  const tag = stringField(record, "_tag");
  if (
    tag === "BotConflictError" ||
    tag === "BotNotFoundError" ||
    tag === "BotValidationError" ||
    tag === "BotRuntimeError" ||
    tag === "EnvironmentAuthorizationError" ||
    tag === "EnvironmentRpcUnavailableError" ||
    tag === "EnvironmentNotRegisteredError" ||
    tag === "ConnectionBlockedError" ||
    tag === "ConnectionTransientError" ||
    tag === "RpcClientError"
  ) {
    return record;
  }
  const fromReason = taggedFailure(record.reason, depth + 1);
  if (fromReason !== null) return fromReason;
  return taggedFailure(record.cause, depth + 1);
}

function failureMessage(value: unknown): string {
  const record = asRecord(value);
  if (record !== null) {
    const message = stringField(record, "message");
    if (message !== undefined) return message;
  }
  return value instanceof Error ? value.message : String(value);
}

export function classifyBotRpcFailure(error: unknown): BotFailureInfo {
  const record = taggedFailure(error);
  const message = failureMessage(record ?? error);
  const tag = record === null ? undefined : stringField(record, "_tag");
  switch (tag) {
    case "BotConflictError": {
      const code = stringField(record!, "code");
      const expectedVersion = numberField(record!, "expectedVersion");
      const actualVersion = numberField(record!, "actualVersion");
      return {
        kind: "conflict",
        message,
        cause: error,
        ...(code === undefined ? {} : { code }),
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
        ...(actualVersion === undefined ? {} : { actualVersion }),
      };
    }
    case "BotNotFoundError":
      return { kind: "not_found", message, cause: error };
    case "BotValidationError":
      return { kind: "validation", message, cause: error };
    case "BotRuntimeError":
      return { kind: "disabled", message, cause: error };
    case "EnvironmentAuthorizationError":
      return { kind: "unauthorized", message, cause: error };
    case "EnvironmentRpcUnavailableError":
    case "EnvironmentNotRegisteredError":
    case "ConnectionBlockedError":
    case "ConnectionTransientError":
    case "RpcClientError":
      return { kind: "unavailable", message, cause: error };
    default:
      if (/disabled|not connected|unavailable/i.test(message)) {
        return { kind: "disabled", message, cause: error };
      }
      return { kind: "unknown", message, cause: error };
  }
}

export function disabledBotsMessage(failure: BotFailureInfo): string {
  const detail = failure.message.trim();
  return mSource(
    detail.length > 0 && /disabled|unavailable|not connected/i.test(detail)
      ? msg`Bots are unavailable on this environment: ${{ detail }}`
      : msg`Bots are unavailable on this environment. The server's bot runtime is disabled or could not start (CHAOS_BOTS_DISABLED=1 turns bots off).`,
  );
}

const botTemplateCategories = new Set<BotTemplateCategory>([
  "coding",
  "releases",
  "support",
  "planning",
  "ops",
  "personal",
]);

export function normalizeTemplateCategory(value: string): BotTemplateCategory | null {
  return botTemplateCategories.has(value as BotTemplateCategory)
    ? (value as BotTemplateCategory)
    : null;
}

const botNeedKinds = new Set<BotNeedKind>([
  "decision",
  "approval",
  "owner_action",
  "waiting_chat",
  "connector_sign_in",
]);

const asBotNeedKind = (kind: string): BotNeedKind =>
  botNeedKinds.has(kind as BotNeedKind) ? (kind as BotNeedKind) : "decision";

export function botSummaryFromRecord(
  record: BotRecord,
  now?: Pick<BotNowView, "needsYou" | "working">,
): BotSummary {
  return {
    id: record.botId,
    name: record.name,
    status: record.status,
    ...(record.mascot === null ? {} : { mascot: record.mascot }),
    ...(record.templateId === null ? {} : { templateId: record.templateId }),
    ...(record.position === undefined || record.position === null
      ? {}
      : { position: record.position }),
    ...(record.pinned === undefined || record.pinned === null ? {} : { pinned: record.pinned }),
    ...(record.folderId === undefined ? {} : { folderId: record.folderId }),
    needsYou: now?.needsYou ?? 0,
    working: now?.working ?? 0,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function needsFromBotNow(
  botId: BotId,
  now: BotNowView,
  createdAt = new Date().toISOString(),
): BotNeedSummary[] {
  const active = now.needs.map((need) => ({
    id: `${botId}:${need.key}`,
    botId,
    kind: asBotNeedKind(need.kind),
    title: need.title ?? need.kind,
    ...(need.chatId === null ? {} : { chatId: need.chatId }),
    ...(need.kind === "connector_sign_in" ? { rootLoginKey: need.key } : {}),
    createdAt,
  }));
  const passive = now.passiveWaits.map((wait) => ({
    id: `${botId}:${wait.key}`,
    botId,
    kind: "waiting_chat" as const,
    title: wait.label,
    ...(wait.chatId === null ? {} : { chatId: wait.chatId }),
    passive: true,
    createdAt,
  }));
  return [...active, ...passive];
}

const serverItemStatusToSummary = (status: BotItemView["status"]): BotItemSummaryStatus => {
  switch (status) {
    case "planned":
    case "working":
      return "open";
    case "waiting":
      return "waiting";
    case "needs_you":
      return "needs_you";
    case "done":
      return "done";
    case "canceled":
      return "cancelled";
  }
};

type BotItemSummaryStatus = "open" | "waiting" | "needs_you" | "done" | "cancelled";

export function botItemSummaryStatusToServer(status: string): BotItemView["status"] {
  switch (status) {
    case "waiting":
      return "waiting";
    case "needs_you":
      return "needs_you";
    case "done":
      return "done";
    case "cancelled":
    case "canceled":
      return "canceled";
    default:
      return "planned";
  }
}

export function botItemSummaryFromView(view: BotItemView): BotShellState["items"][number] {
  return {
    id: view.itemId,
    botId: view.botId,
    number: view.number,
    chatId: view.chatId,
    title: view.title,
    ...(view.description === null ? {} : { description: view.description }),
    ...(view.doneMeans === null ? {} : { doneMeans: view.doneMeans }),
    status: serverItemStatusToSummary(view.status),
    version: view.version,
    ...(view.snoozedUntil === null ? {} : { snoozedUntil: view.snoozedUntil }),
    ...(view.closeNote === null ? {} : { closeNote: view.closeNote }),
    lastActivityAt: view.lastActivityAt,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
    closedAt: view.closedAt,
    ...(view.assigneeKind === undefined ? {} : { assigneeKind: view.assigneeKind }),
    ...(view.assignmentVersion === undefined ? {} : { assignmentVersion: view.assignmentVersion }),
    ...(view.handoffStatus === undefined ? {} : { handoffStatus: view.handoffStatus }),
    ...(view.handoffError === undefined ? {} : { handoffError: view.handoffError }),
    ...(view.legacyAliases === undefined ? {} : { legacyAliases: view.legacyAliases }),
    ...(view.assignmentEvents === undefined ? {} : { assignmentEvents: view.assignmentEvents }),
  };
}

function mergeBotItemDetailResult(result: BotItemGetResultView): BotItemView {
  const item = result.item;
  const movedFrom = result.movedFrom;
  const legacyAliases =
    movedFrom === null
      ? item.legacyAliases
      : [
          ...(item.legacyAliases ?? []).filter(
            (alias) =>
              String(alias.botId) !== String(movedFrom.botId) || alias.number !== movedFrom.number,
          ),
          movedFrom,
        ];
  return {
    ...item,
    assigneeKind: item.assigneeKind ?? "bot",
    assignmentEvents: item.assignmentEvents ?? result.assignmentEvents,
    ...(legacyAliases === undefined ? {} : { legacyAliases }),
  };
}

export interface BotThreadContext {
  readonly title: string;
  readonly runtime: { readonly status?: string | null } | null;
  readonly updatedAt: string;
  readonly settledOverride: "settled" | "active" | null;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly blockedOnThreadWait?: boolean;
}

export interface BotThreadScanThread extends BotThreadContext {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
}

export function threadControlToWorker(
  control: BotThreadControlView,
  thread: BotThreadContext | null,
): BotWorkerSummary | null {
  if (
    !hasBotThreadId(control.threadId) ||
    control.botId === null ||
    control.state === "user_owned"
  ) {
    return null;
  }
  const runtimeStatus = thread?.runtime?.status ?? null;
  const needsYou =
    control.state !== "user_taken_over" &&
    thread !== null &&
    (thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.blockedOnThreadWait === true);
  const status: BotWorkerStatus = needsYou
    ? "needs_you"
    : runtimeStatus === "failed"
      ? "failed"
      : runtimeStatus === "cancelled"
        ? "cancelled"
        : thread?.settledOverride === "settled"
          ? "completed"
          : runtimeStatus === "waiting"
            ? "waiting"
            : "running";
  const title = thread?.title.trim();
  return {
    botId: control.botId ?? control.environmentId,
    environmentId: control.environmentId,
    threadId: control.threadId,
    ...(title ? { title } : {}),
    controlState: control.state,
    controlVersion: control.controlVersion,
    status,
    ...(control.updatedAt === null ? {} : { updatedAt: control.updatedAt }),
  };
}

const workerThreadKey = (ref: {
  readonly environmentId: string;
  readonly threadId: string | null;
}) => `${ref.environmentId}:${ref.threadId}`;

/** The worker's real run state, kept out of `workerFromView`'s control-derived summary. */
export function workerRunFromView(view: BotWorkerView): BotWorkerRunView {
  return {
    runStatus: view.runStatus ?? "unknown",
    latestRunId: view.latestRunId ?? null,
  };
}

export type BotWorkerSummaryWithMeta = BotWorkerSummary & {
  readonly model?: string;
  readonly branch?: string;
};

/** Best-effort read of dispatch metadata the worker record stores; never required for a row. */
function workerMetaFromPayload(payload: unknown): {
  readonly model?: string;
  readonly branch?: string;
} {
  const record = asRecord(payload);
  if (record === null) return {};
  const modelSelection = asRecord(record.modelSelection);
  const workspaceStrategy = asRecord(record.workspaceStrategy);
  const model =
    stringField(record, "model") ??
    (modelSelection === null
      ? undefined
      : (stringField(modelSelection, "model") ?? stringField(modelSelection, "instanceId")));
  const rawBranch =
    stringField(record, "branch") ??
    (workspaceStrategy === null
      ? undefined
      : (stringField(workspaceStrategy, "branch") ??
        stringField(workspaceStrategy, "worktreePath")));
  const branch =
    rawBranch === undefined
      ? undefined
      : (rawBranch
          .split("/")
          .filter((part) => part.length > 0)
          .at(-1) ?? rawBranch);
  return {
    ...(model === undefined ? {} : { model }),
    ...(branch === undefined ? {} : { branch }),
  };
}

export function workerFromView(
  view: BotWorkerView,
  thread: BotThreadContext | null = null,
): BotWorkerSummaryWithMeta | null {
  if (!hasBotThreadId(view.workerThreadId)) return null;
  const threadId = view.workerThreadId;
  const meta = workerMetaFromPayload(view.payload);
  const control: BotThreadControlView = {
    environmentId: view.workerEnvironmentId,
    threadId,
    state: view.control.state,
    botId: view.control.botId ?? view.botId,
    bindingId: view.control.bindingId ?? view.bindingId,
    controlVersion: view.controlVersion,
    updatedAt: view.control.updatedAt ?? view.updatedAt,
  };
  const title = thread?.title.trim();
  const fromThread = threadControlToWorker(control, thread);
  if (fromThread !== null) {
    return {
      ...fromThread,
      ...meta,
      botId: view.botId,
      ...(title ? { title } : {}),
    };
  }
  return {
    botId: view.botId,
    environmentId: view.workerEnvironmentId,
    threadId,
    ...(title ? { title } : {}),
    ...meta,
    controlState: control.state,
    controlVersion: control.controlVersion,
    status: "running",
    updatedAt: view.updatedAt,
  };
}

export function mergeWorkersWithThreadScan(
  workerViews: ReadonlyArray<BotWorkerView>,
  scannedControls: ReadonlyArray<BotThreadControlView>,
  scanThreads: ReadonlyArray<BotThreadScanThread>,
): {
  readonly workers: BotWorkerSummaryWithMeta[];
  readonly controls: BotThreadControlView[];
  readonly runs: Readonly<Record<string, BotWorkerRunView>>;
} {
  const threadByKey = new Map<string, BotThreadScanThread>(
    scanThreads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread] as const),
  );
  const controlsByKey = new Map<string, BotThreadControlView>();
  const workersByKey = new Map<string, BotWorkerSummaryWithMeta>();
  const runsByKey: Record<string, BotWorkerRunView> = {};
  for (const view of workerViews) {
    if (!hasBotThreadId(view.workerThreadId)) continue;
    const key = `${view.workerEnvironmentId}:${view.workerThreadId}`;
    const control: BotThreadControlView = {
      environmentId: view.workerEnvironmentId,
      threadId: view.workerThreadId,
      state: view.control.state,
      botId: view.control.botId ?? view.botId,
      bindingId: view.control.bindingId ?? view.bindingId,
      controlVersion: view.controlVersion,
      updatedAt: view.control.updatedAt ?? view.updatedAt,
    };
    controlsByKey.set(key, control);
    runsByKey[key] = workerRunFromView(view);
    const worker = workerFromView({ ...view, control }, threadByKey.get(key) ?? null);
    if (worker !== null) workersByKey.set(key, worker);
  }
  for (const control of scannedControls) {
    if (!hasBotThreadId(control.threadId)) continue;
    const key = workerThreadKey(control);
    if (!controlsByKey.has(key)) controlsByKey.set(key, control);
    if (workersByKey.has(key)) continue;
    const worker = threadControlToWorker(control, threadByKey.get(key) ?? null);
    if (worker !== null) workersByKey.set(key, worker);
  }
  return {
    workers: [...workersByKey.values()],
    controls: [...controlsByKey.values()],
    runs: runsByKey,
  };
}

export function defaultAutomationTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Key for one automation's loaded webhook in controller state. */
export function botWebhookStateKey(botId: BotId | string, automationId: string): string {
  return `${String(botId)}:${automationId}`;
}

function botWebhookResourceKey(botId: BotId | string, automationId: string): string {
  return `bots.webhook:${String(botId)}:${automationId}`;
}

function withoutRecordKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/** The Bot's own IANA zone when known, otherwise this device's local zone. */
export function effectiveBotTimeZone(bot: Pick<BotRecord, "timeZone"> | null | undefined): string {
  const zone = bot?.timeZone?.trim();
  return zone !== undefined && zone.length > 0 ? zone : defaultAutomationTimeZone();
}

/** The memory revision a tidy-up run wrote, when the run carries one. */
export function tidyRevisionFromRun(run: BotAutomationRunView): number | null {
  if (run.trigger !== "tidy-up") return null;
  const revision = run.context.revision;
  return typeof revision === "number" && Number.isInteger(revision) && revision > 0
    ? revision
    : null;
}

export interface BotsControllerState {
  readonly environmentId: EnvironmentId | null;
  readonly botRecords: ReadonlyArray<BotRecord>;
  readonly templates: ReadonlyArray<BotTemplateSummary>;
  /** Personal templates saved through `bots.templates.*`, listed by `bots.templates.listCustom`. */
  readonly customTemplates: ReadonlyArray<BotCustomTemplateView>;
  readonly shell: BotShellState;
  readonly selectedBotId: BotId | null;
  readonly selectedBot: BotRecord | null;
  readonly selectedHomeChat: BotChatView | null;
  readonly sideChats: ReadonlyArray<BotChatView>;
  readonly waits: ReadonlyArray<BotWaitView>;
  readonly comments: ReadonlyArray<BotCommentView>;
  readonly serverItemStatusById: Readonly<Record<string, BotItemView["status"]>>;
  /** Wait decision version learned from an answer's result; the workspace list omits it. */
  readonly waitVersions: Readonly<Record<string, number>>;
  /** Recent action traces, `frozen_unknown` included, from the same workspace read. */
  readonly actions: ReadonlyArray<BotActionTraceView>;
  /** Results that finished but never reached their chat, newest first. */
  readonly undeliveredResults: ReadonlyArray<BotUndeliveredResultView>;
  /** Home writes this machine still owes; only `pending` and `conflict` rows. */
  readonly homeWriteIntents: ReadonlyArray<BotHomeWriteIntentView>;
  /** Closed Home writes (`committed` or `rejected`), loaded on demand for read-only audit. */
  readonly closedHomeWriteIntents: ReadonlyArray<BotHomeWriteIntentView>;
  /** Real native run state per `environmentId:threadId`, kept apart from thread control. */
  readonly workerRuns: Readonly<Record<string, BotWorkerRunView>>;
  /** Wire worker ids per `environmentId:threadId`, needed by `bots.workers.stop`. */
  readonly workerIds: Readonly<Record<string, string>>;
  readonly automations: ReadonlyArray<BotAutomationView>;
  readonly automationRuns: ReadonlyArray<BotAutomationRunView>;
  /** Loaded webhook views keyed by `botWebhookStateKey(botId, automationId)`; `null` means none. */
  readonly webhooks: Readonly<Record<string, BotWebhookView | null>>;
  /** One-time webhook signing secrets kept in memory only until dismissed or superseded. */
  readonly revealedHmacSecrets: Readonly<Record<string, string>>;
  readonly connectors: ReadonlyArray<BotConnectorAccountView>;
  /** Persisted Bot folders, ordered by the server. */
  readonly folders: ReadonlyArray<BotFolderView>;
  /** Proactive Look Around / Memory Upkeep settings for the selected Bot. */
  readonly proactive: BotProactiveSettingsView | null;
  /** Open and recently resolved suggestions for the selected Bot. */
  readonly suggestions: ReadonlyArray<BotSuggestionView>;
  /** The memory revision the last tidy-up wrote, so `Undo last tidy` can target it. */
  readonly lastTidyRevisionId: number | null;
  readonly groups: ReadonlyArray<BotGroupView>;
  readonly groupMembers: ReadonlyArray<BotGroupMemberView>;
  readonly groupMembersGroupId: string | null;
  readonly groupThreads: ReadonlyArray<BotGroupThreadView>;
  readonly groupThreadsGroupId: string | null;
  readonly groupThreadsNextCursor: string | null;
  readonly groupRoutes: ReadonlyArray<BotGroupRouteView>;
  readonly groupMessages: ReadonlyArray<BotGroupMessageView>;
  readonly groupMessagesScope: { readonly groupId: string; readonly threadId: string } | null;
  readonly groupMessagesHasMoreOlder: boolean;
  readonly groupMessagesHasMoreNewer: boolean;
  readonly groupMessagesNextAfterSequence: number;
  readonly groupMessagesLatestSequence: number;
  readonly selectedGroupId: string | null;
  readonly selectedGroupThreadId: string | null;
  readonly threadBindings: Readonly<Record<string, BotThreadBinding>>;
  readonly groupRunStop: BotGroupRunStopView | null;
  readonly coordinatorState: BotCoordinatorStateView | null;
  /** The last successful explicit Home re-bind, so the panel shows what changed. */
  readonly homeAuthorityRebind: BotHomeAuthorityRebindView | null;
  readonly switchPreflight: BotPreflightReportView | null;
  readonly backupManifest: BotBackupManifestView | null;
  readonly backupVerification: BotBackupVerificationView | null;
  readonly backupRestoreResult: BotBackupRestoreView | null;
  readonly importPlan: BotImportPlanView | null;
  readonly importApplyResult: BotImportApplyResultView | null;
  /** History segments read through `bots.chats.history` for the selected Bot's chat. */
  readonly chatHistory: ReadonlyArray<BotChatHistorySegmentView>;
  readonly chatHistoryChatId: string | null;
  readonly threadControls: ReadonlyArray<BotThreadControlView>;
  readonly globalNeedsYou: number;
  readonly status: BotRpcStatus;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  readonly busy: boolean;
  readonly workerScanning: boolean;
  readonly workerScanKey: string | null;
  readonly workerError: string | null;
}

export function createInitialBotsControllerState(): BotsControllerState {
  return {
    environmentId: null,
    botRecords: [],
    templates: [],
    customTemplates: [],
    shell: {
      bots: [],
      chats: [],
      items: [],
      workers: [],
      needs: [],
      automations: [],
    },
    selectedBotId: null,
    selectedBot: null,
    selectedHomeChat: null,
    sideChats: [],
    waits: [],
    comments: [],
    serverItemStatusById: {},
    waitVersions: {},
    actions: [],
    undeliveredResults: [],
    homeWriteIntents: [],
    closedHomeWriteIntents: [],
    workerRuns: {},
    workerIds: {},
    automations: [],
    automationRuns: [],
    webhooks: {},
    revealedHmacSecrets: {},
    connectors: [],
    folders: [],
    proactive: null,
    suggestions: [],
    lastTidyRevisionId: null,
    groups: [],
    groupMembers: [],
    groupMembersGroupId: null,
    groupThreads: [],
    groupThreadsGroupId: null,
    groupThreadsNextCursor: null,
    groupRoutes: [],
    groupMessages: [],
    groupMessagesScope: null,
    groupMessagesHasMoreOlder: false,
    groupMessagesHasMoreNewer: false,
    groupMessagesNextAfterSequence: 0,
    groupMessagesLatestSequence: 0,
    selectedGroupId: null,
    selectedGroupThreadId: null,
    threadBindings: {},
    groupRunStop: null,
    coordinatorState: null,
    homeAuthorityRebind: null,
    switchPreflight: null,
    backupManifest: null,
    backupVerification: null,
    backupRestoreResult: null,
    importPlan: null,
    importApplyResult: null,
    chatHistory: [],
    chatHistoryChatId: null,
    threadControls: [],
    globalNeedsYou: 0,
    status: "idle",
    disabled: false,
    error: null,
    notice: null,
    busy: false,
    workerScanning: false,
    workerScanKey: null,
    workerError: null,
  };
}

export type BotsControllerAction =
  | { readonly type: "environment-selected"; readonly environmentId: EnvironmentId | null }
  | { readonly type: "load-started"; readonly environmentId: EnvironmentId }
  | {
      readonly type: "load-succeeded";
      readonly environmentId: EnvironmentId;
      readonly botRecords: ReadonlyArray<BotRecord>;
      readonly templates: ReadonlyArray<BotTemplateSummary>;
      readonly nowByBotId: Readonly<Record<string, BotNowView>>;
    }
  | {
      /** Refreshes summaries without clearing the selected Bot's workspace state. */
      readonly type: "summaries-loaded";
      readonly environmentId: EnvironmentId;
      readonly summaries: ReadonlyArray<{ readonly bot: BotRecord; readonly now: BotNowView }>;
    }
  | {
      readonly type: "thread-bindings-merged";
      readonly bindings: Readonly<Record<string, BotThreadBinding>>;
    }
  | {
      readonly type: "load-failed";
      readonly environmentId: EnvironmentId;
      readonly failure: BotFailureInfo;
    }
  | { readonly type: "busy"; readonly busy: boolean }
  | { readonly type: "notice"; readonly notice: string | null }
  | {
      readonly type: "bot-detail-loaded";
      readonly bot: BotRecord;
      readonly homeChat: BotChatView;
    }
  | {
      readonly type: "bot-created";
      readonly bot: BotRecord;
      readonly homeChat: BotChatView;
    }
  | { readonly type: "bot-updated"; readonly bot: BotRecord }
  | { readonly type: "bot-deleted"; readonly botId: BotId }
  | { readonly type: "select-bot"; readonly botId: BotId | null }
  | { readonly type: "shell-event"; readonly event: BotShellEvent }
  | {
      readonly type: "items-loaded";
      readonly botId: BotId;
      readonly items: ReadonlyArray<BotItemView>;
    }
  | { readonly type: "item-upserted"; readonly item: BotItemView }
  | { readonly type: "item-detail-loaded"; readonly item: BotItemView }
  | { readonly type: "item-reassigned"; readonly item: BotItemView }
  | { readonly type: "comment-added"; readonly comment: BotCommentView }
  | {
      readonly type: "waits-loaded";
      readonly waits: ReadonlyArray<BotWaitView>;
      readonly botId?: BotId;
    }
  | {
      readonly type: "chats-loaded";
      readonly botId: BotId;
      readonly chats: ReadonlyArray<BotChatView>;
    }
  | {
      /** One `bots.workspace.get` answer: chats, items, comments, waits and settings together. */
      readonly type: "workspace-loaded";
      readonly snapshot: BotWorkspaceSnapshotView;
    }
  | {
      readonly type: "comments-loaded";
      readonly itemId: string;
      readonly comments: ReadonlyArray<BotCommentView>;
    }
  | { readonly type: "wait-upserted"; readonly wait: BotWaitView }
  | { readonly type: "wait-answered"; readonly wait: BotWaitAnswerView["wait"] }
  | {
      readonly type: "home-write-intents-loaded";
      readonly botId: BotId;
      readonly intents: ReadonlyArray<BotHomeWriteIntentView>;
    }
  | {
      readonly type: "home-write-intents-closed-loaded";
      readonly botId: BotId;
      readonly intents: ReadonlyArray<BotHomeWriteIntentView>;
    }
  | {
      readonly type: "home-write-intent-updated";
      readonly botId: BotId;
      readonly intent: BotHomeWriteIntentView;
    }
  | { readonly type: "action-rechecked"; readonly action: BotActionTraceView }
  | { readonly type: "needs-replaced"; readonly needs: ReadonlyArray<BotNeedSummary> }
  | { readonly type: "side-chat-upserted"; readonly chat: BotChatView }
  | { readonly type: "home-chat-updated"; readonly chat: BotChatView }
  | {
      readonly type: "worker-scan-started";
      readonly scanKey: string;
    }
  | {
      readonly type: "workers-loaded";
      readonly workers: ReadonlyArray<BotWorkerSummary>;
      readonly controls: ReadonlyArray<BotThreadControlView>;
      readonly runs: Readonly<Record<string, BotWorkerRunView>>;
      readonly workerIds?: Readonly<Record<string, string>>;
      readonly scanKey: string;
      readonly workerError?: string | null;
    }
  | {
      readonly type: "worker-scan-failed";
      readonly scanKey: string;
      readonly failure: BotFailureInfo;
    }
  | {
      readonly type: "thread-control-updated";
      readonly control: BotThreadControlView;
    }
  | {
      readonly type: "automations-loaded";
      readonly botId: BotId;
      readonly automations: ReadonlyArray<BotAutomationView>;
    }
  | {
      readonly type: "automation-upserted";
      readonly botId: BotId;
      readonly automation: BotAutomationView;
    }
  | {
      readonly type: "automation-run-recorded";
      readonly botId: BotId;
      readonly run: BotAutomationRunView;
    }
  | {
      readonly type: "connectors-loaded";
      readonly botId: BotId;
      readonly accounts: ReadonlyArray<BotConnectorAccountView>;
    }
  | {
      readonly type: "connector-upserted";
      readonly botId: BotId;
      readonly account: BotConnectorAccountView;
    }
  | { readonly type: "folders-loaded"; readonly folders: ReadonlyArray<BotFolderView> }
  | { readonly type: "folder-upserted"; readonly folder: BotFolderView }
  | { readonly type: "folder-deleted"; readonly folderId: BotFolderId }
  | { readonly type: "proactive-loaded"; readonly settings: BotProactiveSettingsView }
  | {
      readonly type: "suggestions-loaded";
      readonly botId: BotId;
      readonly suggestions: ReadonlyArray<BotSuggestionView>;
    }
  | { readonly type: "suggestion-upserted"; readonly suggestion: BotSuggestionView }
  | {
      readonly type: "tidy-revision-recorded";
      readonly botId: BotId;
      readonly revisionId: number | null;
    }
  | { readonly type: "groups-loaded"; readonly groups: ReadonlyArray<BotGroupView> }
  | { readonly type: "group-upserted"; readonly group: BotGroupView }
  | { readonly type: "group-selected"; readonly groupId: string | null }
  | {
      readonly type: "group-threads-loaded";
      readonly groupId: string;
      readonly threads: ReadonlyArray<BotGroupThreadView>;
      readonly nextCursor: string | null;
      readonly append: boolean;
    }
  | {
      readonly type: "group-thread-selected";
      readonly groupId: string;
      readonly threadId: string | null;
    }
  | {
      readonly type: "group-messages-loaded";
      readonly groupId: string;
      readonly threadId: string;
      readonly messages: ReadonlyArray<BotGroupMessageView>;
      readonly hasMoreOlder: boolean;
      readonly hasMoreNewer: boolean;
      readonly nextAfterSequence: number;
      readonly latestSequence: number;
      readonly mode: "replace" | "older" | "newer";
    }
  | {
      readonly type: "group-message-appended";
      readonly groupId: string;
      readonly threadId: string;
      readonly message: BotGroupMessageView;
    }
  | { readonly type: "group-thread-upserted"; readonly thread: BotGroupThreadView }
  | { readonly type: "group-route-recorded"; readonly route: BotGroupRouteView }
  | { readonly type: "group-run-stop-recorded"; readonly stop: BotGroupRunStopView }
  | {
      readonly type: "coordinator-state-loaded";
      readonly botId: BotId;
      readonly state: BotCoordinatorStateView | null;
    }
  | {
      readonly type: "home-authority-rebound";
      readonly botId: BotId;
      readonly result: BotHomeAuthorityRebindView;
    }
  | {
      readonly type: "switch-preflight-loaded";
      readonly botId: BotId;
      readonly report: BotPreflightReportView;
    }
  | { readonly type: "switch-preflight-cleared"; readonly botId: BotId }
  | { readonly type: "backup-created"; readonly manifest: BotBackupManifestView }
  | { readonly type: "backup-verified"; readonly verification: BotBackupVerificationView }
  | { readonly type: "backup-restored"; readonly result: BotBackupRestoreView }
  | { readonly type: "import-plan-loaded"; readonly plan: BotImportPlanView }
  | { readonly type: "import-applied"; readonly result: BotImportApplyResultView }
  | {
      readonly type: "custom-templates-loaded";
      readonly templates: ReadonlyArray<BotCustomTemplateView>;
    }
  | { readonly type: "custom-template-saved"; readonly template: BotCustomTemplateView }
  | { readonly type: "custom-template-deleted"; readonly templateId: string }
  | { readonly type: "automation-deleted"; readonly automationId: string; readonly botId?: BotId }
  | {
      readonly type: "webhook-loaded";
      readonly botId: BotId;
      readonly automationId: string;
      readonly webhook: BotWebhookView | null;
    }
  | {
      readonly type: "webhook-upserted";
      readonly botId: BotId;
      readonly automationId: string;
      readonly webhook: BotWebhookView;
      readonly hmacSecret?: string;
      readonly clearHmacSecret?: boolean;
    }
  | { readonly type: "webhook-deleted"; readonly botId: BotId; readonly automationId: string }
  | {
      readonly type: "webhook-secret-dismissed";
      readonly botId: BotId;
      readonly automationId: string;
    }
  | {
      readonly type: "automation-runs-loaded";
      readonly botId?: BotId;
      readonly runs: ReadonlyArray<BotAutomationRunView>;
    }
  | { readonly type: "automation-run-upserted"; readonly run: BotAutomationRunView }
  | {
      readonly type: "group-members-loaded";
      readonly groupId: string;
      readonly members: ReadonlyArray<BotGroupMemberView>;
    }
  | {
      readonly type: "group-member-upserted";
      readonly groupId: string;
      readonly member: BotGroupMemberView;
    }
  | {
      readonly type: "group-member-removed";
      readonly groupId: string;
      readonly botId: string;
      readonly machineId?: string;
    }
  | {
      readonly type: "chat-history-loaded";
      readonly botId: BotId;
      readonly chatId: string;
      readonly segments: ReadonlyArray<BotChatHistorySegmentView>;
    };

function recomputeGlobalNeeds(state: BotsControllerState, shell = state.shell): number {
  return computeGlobalNeedsYouBadge(shell.needs);
}

function upsertRecord<T extends { readonly botId: BotId }>(
  records: ReadonlyArray<T>,
  next: T,
): T[] {
  const index = records.findIndex((record) => record.botId === next.botId);
  if (index === -1) return [...records, next];
  return records.map((record, recordIndex) => (recordIndex === index ? next : record));
}

function upsertByKey<T>(rows: ReadonlyArray<T>, keyOf: (row: T) => string, next: T): T[] {
  const key = keyOf(next);
  const index = rows.findIndex((row) => keyOf(row) === key);
  if (index === -1) return [...rows, next];
  return rows.map((row, rowIndex) => (rowIndex === index ? next : row));
}

export function reduceBotsControllerState(
  state: BotsControllerState,
  action: BotsControllerAction,
): BotsControllerState {
  switch (action.type) {
    case "environment-selected": {
      if (state.environmentId === action.environmentId) return state;
      return {
        ...createInitialBotsControllerState(),
        // Persisted bindings are Home-environment-keyed; keep them so startup does not wipe recognition.
        threadBindings: action.environmentId === null ? {} : state.threadBindings,
        environmentId: action.environmentId,
        status: action.environmentId === null ? "idle" : "loading",
      };
    }
    case "load-started":
      return {
        ...state,
        environmentId: action.environmentId,
        status: state.status === "ready" ? "ready" : "loading",
        busy: state.status === "ready",
        disabled: false,
        error: null,
        notice: null,
        workerError: null,
        workerScanKey: null,
      };
    case "load-succeeded": {
      if (state.environmentId !== action.environmentId) return state;
      const nowByBotId = action.nowByBotId;
      const bots = action.botRecords.map((record) =>
        botSummaryFromRecord(record, nowByBotId[record.botId]),
      );
      const needs = action.botRecords.flatMap((record) => {
        const now = nowByBotId[record.botId];
        return now === undefined ? [] : needsFromBotNow(record.botId, now);
      });
      const shell: BotShellState = {
        ...state.shell,
        bots,
        needs,
        chats: [],
        items: state.selectedBotId === null ? state.shell.items : state.shell.items,
        workers: state.shell.workers,
        automations: [],
      };
      const selectedBotId =
        state.selectedBotId !== null &&
        action.botRecords.some((record) => record.botId === state.selectedBotId)
          ? state.selectedBotId
          : null;
      const knownBotIds = new Set(action.botRecords.map((record) => record.botId));
      const threadBindings = Object.fromEntries(
        Object.entries(state.threadBindings).filter(
          ([, binding]) =>
            !botThreadBindingBelongsToHome(binding, action.environmentId) ||
            knownBotIds.has(binding.botId),
        ),
      );
      return {
        ...state,
        botRecords: action.botRecords,
        templates: action.templates,
        shell,
        threadBindings,
        selectedBotId,
        selectedBot:
          selectedBotId === null
            ? null
            : state.selectedBot?.botId === selectedBotId
              ? state.selectedBot
              : (action.botRecords.find((record) => record.botId === selectedBotId) ?? null),
        selectedHomeChat: selectedBotId === state.selectedBotId ? state.selectedHomeChat : null,
        ...(selectedBotId === state.selectedBotId
          ? {}
          : {
              automations: [],
              automationRuns: [],
              webhooks: {},
              revealedHmacSecrets: {},
              connectors: [],
              proactive: null,
              suggestions: [],
              lastTidyRevisionId: null,
              coordinatorState: null,
              homeAuthorityRebind: null,
              homeWriteIntents: [],
              closedHomeWriteIntents: [],
              switchPreflight: null,
              importApplyResult: null,
            }),
        status: "ready",
        disabled: false,
        error: null,
        busy: false,
        globalNeedsYou: recomputeGlobalNeeds(state, shell),
      };
    }
    case "load-failed": {
      if (state.environmentId !== action.environmentId) return state;
      const disabled = action.failure.kind === "disabled";
      return {
        ...state,
        status: disabled ? "unavailable" : "error",
        disabled,
        error: disabled ? disabledBotsMessage(action.failure) : action.failure.message,
        busy: false,
      };
    }
    case "busy":
      return { ...state, busy: action.busy };
    case "notice":
      return { ...state, notice: action.notice };
    case "bot-detail-loaded": {
      if (state.selectedBotId !== action.bot.botId) return state;
      return {
        ...state,
        selectedBot: action.bot,
        selectedHomeChat: action.homeChat,
        botRecords: upsertRecord(state.botRecords, action.bot),
        shell: applyBotSnapshotUpdate(state.shell, {
          type: "bot.upsert",
          bot: botSummaryFromRecord(action.bot, {
            needsYou: state.shell.bots.find((bot) => bot.id === action.bot.botId)?.needsYou ?? 0,
            working: state.shell.bots.find((bot) => bot.id === action.bot.botId)?.working ?? 0,
          }),
        }),
      };
    }
    case "bot-created": {
      const summary = botSummaryFromRecord(action.bot);
      const shell = applyBotSnapshotUpdate(state.shell, {
        type: "bot.upsert",
        bot: summary,
      });
      const threadBindings = {
        ...state.threadBindings,
        ...botThreadBindingsFromChats([action.homeChat], state.environmentId),
      };
      return {
        ...state,
        botRecords: upsertRecord(state.botRecords, action.bot),
        shell,
        selectedBotId: action.bot.botId,
        selectedBot: action.bot,
        selectedHomeChat: action.homeChat,
        threadBindings,
        sideChats: [],
        waits: [],
        comments: [],
        serverItemStatusById: {},
        waitVersions: {},
        actions: [],
        undeliveredResults: [],
        homeWriteIntents: [],
        closedHomeWriteIntents: [],
        automations: [],
        automationRuns: [],
        webhooks: {},
        revealedHmacSecrets: {},
        connectors: [],
        proactive: null,
        suggestions: [],
        lastTidyRevisionId: null,
        coordinatorState: null,
        switchPreflight: null,
        importApplyResult: null,
        globalNeedsYou: recomputeGlobalNeeds(state, shell),
      };
    }
    case "bot-updated": {
      const existing = state.shell.bots.find((bot) => bot.id === action.bot.botId);
      const shell = applyBotSnapshotUpdate(state.shell, {
        type: "bot.upsert",
        bot: botSummaryFromRecord(action.bot, existing),
      });
      return {
        ...state,
        botRecords: upsertRecord(state.botRecords, action.bot),
        shell,
        selectedBot: state.selectedBot?.botId === action.bot.botId ? action.bot : state.selectedBot,
        globalNeedsYou: recomputeGlobalNeeds(state, shell),
      };
    }
    case "bot-deleted": {
      const shell = applyBotSnapshotUpdate(state.shell, {
        type: "bot.remove",
        botId: action.botId,
      });
      const selected = state.selectedBotId === action.botId;
      const threadBindings = Object.fromEntries(
        Object.entries(state.threadBindings).filter(
          ([, binding]) =>
            binding.botId !== action.botId ||
            !botThreadBindingBelongsToHome(binding, state.environmentId),
        ),
      );
      return {
        ...state,
        botRecords: state.botRecords.filter((record) => record.botId !== action.botId),
        shell,
        threadBindings,
        selectedBotId: selected ? null : state.selectedBotId,
        selectedBot: selected ? null : state.selectedBot,
        selectedHomeChat: selected ? null : state.selectedHomeChat,
        sideChats: selected ? [] : state.sideChats,
        waits: selected ? [] : state.waits,
        comments: selected ? [] : state.comments,
        waitVersions: selected ? {} : state.waitVersions,
        actions: selected ? [] : state.actions,
        undeliveredResults: selected ? [] : state.undeliveredResults,
        homeWriteIntents: selected ? [] : state.homeWriteIntents,
        closedHomeWriteIntents: selected ? [] : state.closedHomeWriteIntents,
        ...(selected
          ? {
              automations: [],
              automationRuns: [],
              webhooks: {},
              revealedHmacSecrets: {},
              connectors: [],
              proactive: null,
              suggestions: [],
              lastTidyRevisionId: null,
              coordinatorState: null,
              homeAuthorityRebind: null,
              switchPreflight: null,
              importApplyResult: null,
            }
          : {}),
        threadControls: selected
          ? state.threadControls.filter((control) => control.botId !== action.botId)
          : state.threadControls,
        globalNeedsYou: recomputeGlobalNeeds(state, shell),
      };
    }
    case "select-bot": {
      if (state.selectedBotId === action.botId) return state;
      const bot =
        action.botId === null
          ? null
          : (state.botRecords.find((record) => record.botId === action.botId) ?? null);
      return {
        ...state,
        selectedBotId: action.botId,
        selectedBot: bot,
        selectedHomeChat: null,
        sideChats: [],
        waits: [],
        comments: [],
        serverItemStatusById: {},
        waitVersions: {},
        actions: [],
        undeliveredResults: [],
        homeWriteIntents: [],
        closedHomeWriteIntents: [],
        automations: [],
        automationRuns: [],
        webhooks: {},
        revealedHmacSecrets: {},
        connectors: [],
        proactive: null,
        suggestions: [],
        lastTidyRevisionId: null,
        coordinatorState: null,
        homeAuthorityRebind: null,
        switchPreflight: null,
        importApplyResult: null,
        chatHistory: [],
        chatHistoryChatId: null,
        notice: null,
      };
    }
    case "shell-event": {
      const shell = applyBotSnapshotUpdate(state.shell, action.event);
      return {
        ...state,
        shell,
        globalNeedsYou: computeGlobalNeedsYouBadge(shell.needs),
      };
    }
    case "items-loaded": {
      if (state.selectedBotId !== action.botId) return state;
      const shell = {
        ...state.shell,
        items: action.items.map(botItemSummaryFromView),
      };
      const serverItemStatusById = Object.fromEntries(
        action.items.map((item) => [item.itemId, item.status] as const),
      );
      return { ...state, shell, serverItemStatusById };
    }
    case "item-upserted": {
      const shell = applyBotSnapshotUpdate(state.shell, {
        type: "item.update",
        item: botItemSummaryFromView(action.item),
      });
      return {
        ...state,
        shell,
        serverItemStatusById: {
          ...state.serverItemStatusById,
          [action.item.itemId]: action.item.status,
        },
        globalNeedsYou: recomputeGlobalNeeds(state, shell),
      };
    }
    case "item-detail-loaded": {
      const summary = botItemSummaryFromView(action.item);
      const belongsToSelected =
        state.selectedBotId !== null && String(state.selectedBotId) === String(summary.botId);
      const exists = state.shell.items.some((row) => row.id === summary.id);
      const applies = exists || belongsToSelected;
      const shell = applies
        ? applyBotSnapshotUpdate(state.shell, { type: "item.update", item: summary })
        : state.shell;
      return {
        ...state,
        shell,
        serverItemStatusById: applies
          ? { ...state.serverItemStatusById, [action.item.itemId]: action.item.status }
          : state.serverItemStatusById,
        globalNeedsYou: applies ? recomputeGlobalNeeds(state, shell) : state.globalNeedsYou,
      };
    }
    case "item-reassigned": {
      const summary = botItemSummaryFromView(action.item);
      const belongsToSelected =
        state.selectedBotId !== null && String(state.selectedBotId) === String(summary.botId);
      const exists = state.shell.items.some((row) => row.id === summary.id);
      const items = belongsToSelected
        ? exists
          ? state.shell.items.map((row) => (row.id === summary.id ? summary : row))
          : [...state.shell.items, summary]
        : state.shell.items.filter((row) => row.id !== summary.id);
      const shell = { ...state.shell, items };
      const serverItemStatusById = { ...state.serverItemStatusById };
      if (belongsToSelected) serverItemStatusById[action.item.itemId] = action.item.status;
      else delete serverItemStatusById[action.item.itemId];
      return {
        ...state,
        shell,
        serverItemStatusById,
        globalNeedsYou: recomputeGlobalNeeds(state, shell),
      };
    }
    case "comment-added":
      return {
        ...state,
        comments: upsertByKey(state.comments, (comment) => comment.commentId, action.comment),
      };
    case "comments-loaded":
      return {
        ...state,
        comments: [
          ...state.comments.filter((comment) => comment.itemId !== action.itemId),
          ...action.comments,
        ],
      };
    case "waits-loaded":
      if (action.botId !== undefined && state.selectedBotId !== action.botId) return state;
      return { ...state, waits: action.waits };
    case "home-write-intents-loaded": {
      if (state.selectedBotId !== action.botId) return state;
      return { ...state, homeWriteIntents: openBotHomeWriteIntents(action.intents) };
    }
    case "home-write-intents-closed-loaded": {
      if (state.selectedBotId !== action.botId) return state;
      return { ...state, closedHomeWriteIntents: closedBotHomeWriteIntents(action.intents) };
    }
    case "home-write-intent-updated": {
      if (state.selectedBotId !== action.botId) return state;
      const rest = state.homeWriteIntents.filter(
        (intent) => intent.intentId !== action.intent.intentId,
      );
      if (action.intent.status !== "pending" && action.intent.status !== "conflict") {
        return { ...state, homeWriteIntents: rest };
      }
      return {
        ...state,
        homeWriteIntents: openBotHomeWriteIntents([action.intent, ...rest]),
      };
    }
    case "wait-upserted":
      return {
        ...state,
        waits: upsertByKey(state.waits, (wait) => wait.waitId, action.wait),
      };
    case "wait-answered": {
      const answered = action.wait;
      return {
        ...state,
        waits: state.waits.map((wait) =>
          wait.waitId === answered.waitId
            ? {
                ...wait,
                status: answered.status,
                resolution: answered.resolution,
                resolvedAt: answered.resolvedAt,
              }
            : wait,
        ),
        waitVersions: { ...state.waitVersions, [answered.waitId]: answered.version },
      };
    }
    case "action-rechecked":
      return {
        ...state,
        actions: upsertByKey(state.actions, (trace) => trace.actionId, action.action),
      };
    case "chats-loaded": {
      if (state.selectedBotId !== action.botId) return state;
      const homeChat =
        action.chats.find((chat) => chat.kind === "home" && chat.status === "open") ??
        action.chats.find((chat) => chat.kind === "home") ??
        state.selectedHomeChat;
      return {
        ...state,
        selectedHomeChat: homeChat,
        sideChats: action.chats.filter((chat) => chat.kind === "side"),
      };
    }
    case "workspace-loaded": {
      const { snapshot } = action;
      const botId = snapshot.bot.botId;
      if (state.selectedBotId !== botId) return state;
      const bindingEntries = Object.entries(state.threadBindings).filter(
        ([, binding]) =>
          binding.botId !== botId || !botThreadBindingBelongsToHome(binding, state.environmentId),
      );
      const threadBindings = {
        ...Object.fromEntries(bindingEntries),
        ...botThreadBindingsFromChats([snapshot.homeChat, ...snapshot.chats], state.environmentId),
      };
      const serverItemStatusById = Object.fromEntries(
        snapshot.items.map((item) => [item.itemId, item.status] as const),
      );
      const needs = [
        ...state.shell.needs.filter((need) => need.botId !== botId),
        ...needsFromBotNow(botId, snapshot.now),
      ];
      const shell = applyBotSnapshotUpdate(
        { ...state.shell, items: snapshot.items.map(botItemSummaryFromView), needs },
        {
          type: "bot.upsert",
          bot: botSummaryFromRecord(snapshot.bot, {
            needsYou: computeGlobalNeedsYouBadge(needs.filter((need) => need.botId === botId)),
            working: snapshot.now.working,
          }),
        },
      );
      const homeChat =
        snapshot.chats.find((chat) => chat.chatId === snapshot.homeChat.chatId) ??
        snapshot.homeChat;
      const snapshotWorkers = snapshot.workers;
      const snapshotRuns: Record<string, BotWorkerRunView> = {};
      const snapshotWorkerIds: Record<string, string> = {};
      const snapshotControls: BotThreadControlView[] = [];
      for (const view of snapshotWorkers) {
        if (!hasBotThreadId(view.workerThreadId)) continue;
        const key = `${view.workerEnvironmentId}:${view.workerThreadId}`;
        snapshotRuns[key] = workerRunFromView(view);
        snapshotWorkerIds[key] = view.workerId;
        snapshotControls.push({
          environmentId: view.workerEnvironmentId,
          threadId: view.workerThreadId,
          state: view.control.state,
          botId: view.control.botId ?? view.botId,
          bindingId: view.control.bindingId ?? view.bindingId,
          controlVersion: view.controlVersion,
          updatedAt: view.control.updatedAt ?? view.updatedAt,
        });
      }
      const existingWorkerByKey = new Map<string, BotWorkerSummary>(
        state.shell.workers.map(
          (worker) => [`${worker.environmentId}:${worker.threadId}`, worker] as const,
        ),
      );
      const shellWorkers = [...state.shell.workers];
      for (const view of snapshotWorkers) {
        if (!hasBotThreadId(view.workerThreadId)) continue;
        const key = `${view.workerEnvironmentId}:${view.workerThreadId}`;
        const existing = existingWorkerByKey.get(key);
        const next = workerFromView(view, null);
        if (next === null) continue;
        const merged =
          existing?.title !== undefined && next.title === undefined
            ? { ...next, title: existing.title }
            : next;
        const index = shellWorkers.findIndex(
          (worker) => `${worker.environmentId}:${worker.threadId}` === key,
        );
        if (index === -1) shellWorkers.push(merged);
        else shellWorkers[index] = merged;
      }
      const threadControls = snapshotControls.reduce(
        (rows, control) =>
          upsertByKey(rows, (row) => `${row.environmentId}:${row.threadId}`, control),
        state.threadControls,
      );
      return {
        ...state,
        botRecords: upsertRecord(state.botRecords, snapshot.bot),
        selectedBot: snapshot.bot,
        selectedHomeChat: homeChat,
        sideChats: snapshot.chats.filter((chat) => chat.kind === "side"),
        comments: Object.values(snapshot.itemCommentsByItemId).flat(),
        serverItemStatusById,
        waits: [...snapshot.waits],
        actions: snapshot.actions === undefined ? state.actions : [...snapshot.actions],
        undeliveredResults:
          snapshot.undeliveredResults === undefined
            ? state.undeliveredResults
            : [...snapshot.undeliveredResults],
        workerRuns:
          snapshotWorkers.length === 0
            ? state.workerRuns
            : { ...state.workerRuns, ...snapshotRuns },
        workerIds:
          snapshotWorkers.length === 0
            ? state.workerIds
            : { ...state.workerIds, ...snapshotWorkerIds },
        automations: [...snapshot.automations],
        connectors: [...snapshot.connectors],
        coordinatorState: snapshot.switchStatus,
        groups: [...snapshot.groups],
        shell: { ...shell, workers: shellWorkers },
        threadControls,
        threadBindings,
        globalNeedsYou: computeGlobalNeedsYouBadge(shell.needs),
      };
    }
    case "summaries-loaded": {
      if (state.environmentId !== action.environmentId) return state;
      const summaries = action.summaries;
      const summaryBotIds = new Set(summaries.map((entry) => entry.bot.botId));
      const bots = summaries.map((entry) => botSummaryFromRecord(entry.bot, entry.now));
      const needs = [
        ...state.shell.needs.filter((need) => !summaryBotIds.has(need.botId)),
        ...summaries.flatMap((entry) => needsFromBotNow(entry.bot.botId, entry.now)),
      ];
      const botRecords = summaries.map((entry) => entry.bot);
      const selectedStill =
        state.selectedBotId !== null &&
        botRecords.some((record) => record.botId === state.selectedBotId);
      const knownBotIds = new Set(summaryBotIds);
      const threadBindings = Object.fromEntries(
        Object.entries(state.threadBindings).filter(
          ([, binding]) =>
            !botThreadBindingBelongsToHome(binding, action.environmentId) ||
            knownBotIds.has(binding.botId),
        ),
      );
      const shell = { ...state.shell, bots, needs };
      return {
        ...state,
        botRecords,
        shell,
        threadBindings,
        selectedBotId: selectedStill ? state.selectedBotId : null,
        selectedBot: selectedStill ? state.selectedBot : null,
        selectedHomeChat: selectedStill ? state.selectedHomeChat : null,
        sideChats: selectedStill ? state.sideChats : [],
        globalNeedsYou: computeGlobalNeedsYouBadge(needs),
      };
    }
    case "thread-bindings-merged": {
      let changed = false;
      const entries = Object.entries(action.bindings);
      for (const [key, binding] of entries) {
        const existing = state.threadBindings[key];
        if (
          existing === undefined ||
          existing.botId !== binding.botId ||
          existing.chatId !== binding.chatId ||
          existing.title !== binding.title ||
          existing.homeEnvironmentId !== binding.homeEnvironmentId
        ) {
          changed = true;
          break;
        }
      }
      if (!changed && entries.every(([key]) => key in state.threadBindings)) return state;
      return {
        ...state,
        threadBindings: { ...state.threadBindings, ...action.bindings },
      };
    }
    case "needs-replaced": {
      const shell = { ...state.shell, needs: [...action.needs] };
      const bots = shell.bots.map((bot) => {
        const needsYou = computeGlobalNeedsYouBadge(
          action.needs.filter((need) => need.botId === bot.id),
        );
        return needsYou === bot.needsYou ? bot : { ...bot, needsYou };
      });
      const nextShell = { ...shell, bots };
      return {
        ...state,
        shell: nextShell,
        globalNeedsYou: computeGlobalNeedsYouBadge(nextShell.needs),
      };
    }
    case "side-chat-upserted":
      if (state.selectedBotId !== action.chat.botId) return state;
      return {
        ...state,
        sideChats: upsertByKey(state.sideChats, (chat) => chat.chatId, action.chat),
        threadBindings: {
          ...state.threadBindings,
          ...botThreadBindingsFromChats([action.chat], state.environmentId),
        },
        shell: applyBotSnapshotUpdate(state.shell, {
          type: "chat.unread",
          chatId: action.chat.chatId,
          unreadCount: 0,
        }),
      };
    case "home-chat-updated":
      if (state.selectedBotId !== action.chat.botId) return state;
      return {
        ...state,
        selectedHomeChat: action.chat,
        threadBindings: {
          ...state.threadBindings,
          ...botThreadBindingsFromChats([action.chat], state.environmentId),
        },
      };
    case "worker-scan-started":
      return {
        ...state,
        workerScanning: true,
        workerScanKey: action.scanKey,
        workerError: null,
      };
    case "workers-loaded": {
      if (state.workerScanKey !== null && state.workerScanKey !== action.scanKey) return state;
      const shell = { ...state.shell, workers: [...action.workers] };
      return {
        ...state,
        shell,
        threadControls: action.controls.filter((control) => hasBotThreadId(control.threadId)),
        workerRuns: { ...action.runs },
        ...(action.workerIds === undefined ? {} : { workerIds: { ...action.workerIds } }),
        workerScanning: false,
        workerError: action.workerError ?? null,
      };
    }
    case "worker-scan-failed":
      if (state.workerScanKey !== null && state.workerScanKey !== action.scanKey) return state;
      return {
        ...state,
        workerScanning: false,
        workerError:
          action.failure.kind === "disabled"
            ? disabledBotsMessage(action.failure)
            : action.failure.message,
      };
    case "thread-control-updated": {
      if (!hasBotThreadId(action.control.threadId)) return state;
      const controlThreadId = action.control.threadId;
      const existing = state.threadControls.find(
        (control) =>
          control.environmentId === action.control.environmentId &&
          control.threadId === controlThreadId,
      );
      const threadControls = upsertByKey(
        state.threadControls,
        (control) => `${control.environmentId}:${control.threadId}`,
        action.control,
      );
      const worker = state.shell.workers.find(
        (candidate) =>
          candidate.environmentId === action.control.environmentId &&
          candidate.threadId === controlThreadId,
      );
      let shell = state.shell;
      if (worker !== undefined && action.control.botId !== null) {
        shell = applyBotSnapshotUpdate(state.shell, {
          type: "worker.control",
          botId: worker.botId,
          environmentId: action.control.environmentId,
          threadId: controlThreadId,
          controlState: action.control.state,
          controlVersion: action.control.controlVersion,
          ...(action.control.state === "user_taken_over" ? { status: "running" as const } : {}),
        });
      }
      const controlsChanged =
        existing === undefined ||
        existing.controlVersion !== action.control.controlVersion ||
        existing.state !== action.control.state;
      return {
        ...state,
        shell: controlsChanged ? shell : state.shell,
        threadControls,
      };
    }
    case "automations-loaded":
      if (state.selectedBotId !== action.botId) return state;
      return { ...state, automations: [...action.automations] };
    case "automation-upserted":
      if (state.selectedBotId !== action.botId) return state;
      return {
        ...state,
        automations: upsertByKey(
          state.automations,
          (automation) => automation.automationId,
          action.automation,
        ),
      };
    case "automation-run-recorded":
      if (state.selectedBotId !== action.botId) return state;
      return {
        ...state,
        automationRuns: [action.run, ...state.automationRuns].slice(0, 20),
      };
    case "connectors-loaded":
      if (state.selectedBotId !== action.botId) return state;
      return { ...state, connectors: [...action.accounts] };
    case "connector-upserted":
      if (state.selectedBotId !== action.botId) return state;
      return {
        ...state,
        connectors: upsertByKey(state.connectors, (account) => account.accountId, action.account),
      };
    case "folders-loaded":
      return { ...state, folders: [...action.folders] };
    case "folder-upserted":
      return {
        ...state,
        folders: upsertByKey(state.folders, (folder) => folder.folderId, action.folder),
      };
    case "folder-deleted": {
      const botRecords = state.botRecords.map((record) =>
        record.folderId === action.folderId ? { ...record, folderId: null } : record,
      );
      const bots = state.shell.bots.map((bot) =>
        bot.folderId === action.folderId ? { ...bot, folderId: null } : bot,
      );
      return {
        ...state,
        folders: state.folders.filter((folder) => folder.folderId !== action.folderId),
        botRecords,
        shell: { ...state.shell, bots },
        selectedBot:
          state.selectedBot?.folderId === action.folderId
            ? { ...state.selectedBot, folderId: null }
            : state.selectedBot,
      };
    }
    case "proactive-loaded": {
      if (state.selectedBotId !== action.settings.botId) return state;
      return {
        ...state,
        proactive: action.settings,
        ...(action.settings.lastTidyRevisionId === undefined
          ? {}
          : { lastTidyRevisionId: action.settings.lastTidyRevisionId ?? null }),
      };
    }
    case "suggestions-loaded":
      if (state.selectedBotId !== action.botId) return state;
      return { ...state, suggestions: [...action.suggestions] };
    case "suggestion-upserted":
      if (state.selectedBotId !== action.suggestion.botId) return state;
      return {
        ...state,
        suggestions: upsertByKey(
          state.suggestions,
          (suggestion) => suggestion.suggestionId,
          action.suggestion,
        ),
      };
    case "tidy-revision-recorded":
      if (state.selectedBotId !== action.botId) return state;
      return { ...state, lastTidyRevisionId: action.revisionId };
    case "groups-loaded":
      return { ...state, groups: [...action.groups] };
    case "group-upserted":
      return {
        ...state,
        groups: upsertByKey(state.groups, (group) => group.id, action.group),
      };
    case "group-thread-upserted":
      return {
        ...state,
        groupThreads:
          state.selectedGroupId === null ||
          state.groupThreadsGroupId === null ||
          action.thread.groupId === state.selectedGroupId
            ? upsertByKey(state.groupThreads, (thread) => thread.id, action.thread)
            : state.groupThreads,
      };
    case "group-selected":
      return {
        ...state,
        selectedGroupId: action.groupId,
        selectedGroupThreadId: null,
        groupThreads: [],
        groupThreadsGroupId: action.groupId,
        groupThreadsNextCursor: null,
        groupMembers: [],
        groupMembersGroupId: action.groupId,
        groupMessages: [],
        groupMessagesScope: null,
        groupMessagesHasMoreOlder: false,
        groupMessagesHasMoreNewer: false,
        groupMessagesNextAfterSequence: 0,
        groupMessagesLatestSequence: 0,
        groupRunStop: null,
      };
    case "group-threads-loaded": {
      if (state.selectedGroupId !== null && state.selectedGroupId !== action.groupId) return state;
      const threads = action.append
        ? [
            ...state.groupThreads,
            ...action.threads.filter(
              (thread) => !state.groupThreads.some((existing) => existing.id === thread.id),
            ),
          ]
        : [...action.threads];
      return {
        ...state,
        groupThreads: threads,
        groupThreadsGroupId: action.groupId,
        groupThreadsNextCursor: action.nextCursor,
      };
    }
    case "group-thread-selected": {
      if (state.selectedGroupId !== action.groupId) return state;
      if (state.selectedGroupThreadId === action.threadId && action.threadId !== null) {
        return state;
      }
      return {
        ...state,
        selectedGroupThreadId: action.threadId,
        groupMessages: [],
        groupMessagesScope:
          action.threadId === null ? null : { groupId: action.groupId, threadId: action.threadId },
        groupMessagesHasMoreOlder: false,
        groupMessagesHasMoreNewer: false,
        groupMessagesNextAfterSequence: 0,
        groupMessagesLatestSequence: 0,
      };
    }
    case "group-messages-loaded": {
      if (
        state.selectedGroupId !== action.groupId ||
        state.selectedGroupThreadId !== action.threadId
      ) {
        return state;
      }
      const existingById =
        action.mode === "replace"
          ? new Map<string, BotGroupMessageView>()
          : new Map(state.groupMessages.map((message) => [message.id, message]));
      for (const message of action.messages) existingById.set(message.id, message);
      const merged = [...existingById.values()].sort(
        (left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id),
      );
      const latestSequence = Math.max(
        action.latestSequence,
        state.groupMessagesLatestSequence,
        ...merged.map((message) => message.sequence),
        ...action.messages.map((message) => message.sequence),
      );
      const nextAfter = Math.max(0, action.nextAfterSequence);
      return {
        ...state,
        groupMessages: merged,
        groupMessagesScope: { groupId: action.groupId, threadId: action.threadId },
        groupMessagesHasMoreOlder:
          action.mode === "replace" || action.mode === "older"
            ? action.hasMoreOlder
            : state.groupMessagesHasMoreOlder,
        groupMessagesHasMoreNewer:
          action.mode === "replace" || action.mode === "newer"
            ? action.hasMoreNewer
            : state.groupMessagesHasMoreNewer,
        groupMessagesNextAfterSequence:
          action.mode === "replace"
            ? nextAfter
            : action.mode === "newer"
              ? Math.max(state.groupMessagesNextAfterSequence, nextAfter)
              : state.groupMessagesNextAfterSequence,
        groupMessagesLatestSequence: latestSequence,
      };
    }
    case "group-message-appended": {
      if (
        state.selectedGroupId !== action.groupId ||
        state.selectedGroupThreadId !== action.threadId
      ) {
        return state;
      }
      if (state.groupMessages.some((message) => message.id === action.message.id)) return state;
      const groupMessages = [...state.groupMessages, action.message].sort(
        (left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id),
      );
      return {
        ...state,
        groupMessages,
        groupMessagesLatestSequence: Math.max(
          state.groupMessagesLatestSequence,
          action.message.sequence,
        ),
      };
    }
    case "group-route-recorded":
      return {
        ...state,
        groupRoutes: [action.route, ...state.groupRoutes].slice(0, 20),
      };
    case "group-run-stop-recorded":
      return { ...state, groupRunStop: action.stop };
    case "coordinator-state-loaded": {
      if (state.selectedBotId !== action.botId) return state;
      if (action.state === null) return { ...state, coordinatorState: null };
      const activeEpoch = action.state.activeEpoch;
      const botRecords = state.botRecords.map((record) =>
        record.botId === action.botId && record.activeEpoch !== activeEpoch
          ? { ...record, activeEpoch }
          : record,
      );
      const selectedBot =
        state.selectedBot?.botId === action.botId && state.selectedBot.activeEpoch !== activeEpoch
          ? { ...state.selectedBot, activeEpoch }
          : state.selectedBot;
      return { ...state, coordinatorState: action.state, botRecords, selectedBot };
    }
    case "home-authority-rebound": {
      if (state.selectedBotId !== action.botId) return state;
      // A successful re-bind answers the mismatch that produced the notice.
      return { ...state, homeAuthorityRebind: action.result, notice: null };
    }
    case "switch-preflight-loaded":
      if (state.selectedBotId !== action.botId) return state;
      return { ...state, switchPreflight: action.report };
    case "switch-preflight-cleared":
      if (state.selectedBotId !== action.botId) return state;
      return { ...state, switchPreflight: null };
    case "backup-created":
      return {
        ...state,
        backupManifest: action.manifest,
        backupVerification: null,
      };
    case "backup-verified":
      return { ...state, backupVerification: action.verification };
    case "backup-restored":
      return {
        ...state,
        backupRestoreResult: action.result,
      };
    case "import-plan-loaded":
      return { ...state, importPlan: action.plan, importApplyResult: null };
    case "import-applied":
      return { ...state, importApplyResult: action.result };
    case "custom-templates-loaded":
      return { ...state, customTemplates: [...action.templates] };
    case "custom-template-saved":
      return {
        ...state,
        customTemplates: upsertByKey(
          state.customTemplates,
          (template) => template.templateId,
          action.template,
        ),
      };
    case "custom-template-deleted":
      return {
        ...state,
        customTemplates: state.customTemplates.filter(
          (template) => template.templateId !== action.templateId,
        ),
      };
    case "automation-deleted": {
      if (action.botId !== undefined && state.selectedBotId !== action.botId) return state;
      const targetBotId = action.botId ?? state.selectedBotId;
      const matchesWebhookKey = (key: string): boolean =>
        targetBotId !== null
          ? key === botWebhookStateKey(targetBotId, action.automationId)
          : key.endsWith(`:${action.automationId}`);
      return {
        ...state,
        automations: state.automations.filter(
          (automation) => automation.automationId !== action.automationId,
        ),
        webhooks: Object.fromEntries(
          Object.entries(state.webhooks).filter(([key]) => !matchesWebhookKey(key)),
        ),
        revealedHmacSecrets: Object.fromEntries(
          Object.entries(state.revealedHmacSecrets).filter(([key]) => !matchesWebhookKey(key)),
        ),
      };
    }
    case "webhook-loaded": {
      if (state.selectedBotId !== action.botId) return state;
      return {
        ...state,
        webhooks: {
          ...state.webhooks,
          [botWebhookStateKey(action.botId, action.automationId)]: action.webhook,
        },
      };
    }
    case "webhook-upserted": {
      if (state.selectedBotId !== action.botId) return state;
      const key = botWebhookStateKey(action.botId, action.automationId);
      const revealedHmacSecrets =
        action.hmacSecret !== undefined
          ? { ...state.revealedHmacSecrets, [key]: action.hmacSecret }
          : action.clearHmacSecret === true
            ? withoutRecordKey(state.revealedHmacSecrets, key)
            : state.revealedHmacSecrets;
      return {
        ...state,
        webhooks: {
          ...state.webhooks,
          [key]: action.webhook,
        },
        revealedHmacSecrets,
      };
    }
    case "webhook-deleted": {
      if (state.selectedBotId !== action.botId) return state;
      const key = botWebhookStateKey(action.botId, action.automationId);
      return {
        ...state,
        webhooks: {
          ...state.webhooks,
          [key]: null,
        },
        revealedHmacSecrets: withoutRecordKey(state.revealedHmacSecrets, key),
      };
    }
    case "webhook-secret-dismissed": {
      const key = botWebhookStateKey(action.botId, action.automationId);
      if (!Object.prototype.hasOwnProperty.call(state.revealedHmacSecrets, key)) return state;
      return {
        ...state,
        revealedHmacSecrets: withoutRecordKey(state.revealedHmacSecrets, key),
      };
    }
    case "automation-runs-loaded":
      if (action.botId !== undefined && state.selectedBotId !== action.botId) return state;
      return { ...state, automationRuns: [...action.runs] };
    case "automation-run-upserted":
      if (
        state.selectedBotId !== null &&
        String(action.run.botId) !== String(state.selectedBotId)
      ) {
        return state;
      }
      return {
        ...state,
        automationRuns: upsertByKey(state.automationRuns, (run) => run.runId, action.run),
      };
    case "group-members-loaded":
      if (state.selectedGroupId !== action.groupId) return state;
      return {
        ...state,
        groupMembers: [...action.members],
        groupMembersGroupId: action.groupId,
      };
    case "group-member-upserted": {
      if (state.selectedGroupId !== action.groupId) return state;
      const sameGroup = state.groupMembersGroupId === action.groupId;
      const base = sameGroup ? state.groupMembers : [];
      return {
        ...state,
        groupMembersGroupId: action.groupId,
        groupMembers: upsertByKey(
          base,
          (member) => `${member.botId}:${member.machineId}`,
          action.member,
        ),
      };
    }
    case "group-member-removed":
      if (
        state.selectedGroupId !== action.groupId ||
        state.groupMembersGroupId !== action.groupId
      ) {
        return state;
      }
      return {
        ...state,
        groupMembers: state.groupMembers.filter(
          (member) =>
            !(
              String(member.botId) === String(action.botId) &&
              (action.machineId === undefined || member.machineId === action.machineId)
            ),
        ),
      };
    case "chat-history-loaded":
      if (
        state.selectedBotId !== action.botId ||
        state.selectedHomeChat?.chatId !== action.chatId
      ) {
        return state;
      }
      return {
        ...state,
        chatHistory: [...action.segments],
        chatHistoryChatId: action.chatId,
      };
  }
}

export interface MemoryEditorState {
  readonly path: BotMemoryPath;
  readonly content: string;
  readonly loadedContent: string;
  readonly baseRevision: number | null;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly dirty: boolean;
  readonly conflict: BotFailureInfo | null;
  readonly error: string | null;
  readonly revisions: ReadonlyArray<BotMemoryRevisionView>;
  readonly pendingClientRequestId: string | null;
}

export function createMemoryEditorState(path: BotMemoryPath = "MEMORY.md"): MemoryEditorState {
  return {
    path,
    content: "",
    loadedContent: "",
    baseRevision: null,
    loading: false,
    saving: false,
    dirty: false,
    conflict: null,
    error: null,
    revisions: [],
    pendingClientRequestId: null,
  };
}

export type MemoryEditorAction =
  | { readonly type: "path-selected"; readonly path: BotMemoryPath }
  | { readonly type: "load-started" }
  | {
      readonly type: "load-succeeded";
      readonly content: string | null;
      readonly revision: number;
      readonly revisions?: ReadonlyArray<BotMemoryRevisionView>;
    }
  | { readonly type: "load-failed"; readonly failure: BotFailureInfo }
  | { readonly type: "edited"; readonly content: string }
  | { readonly type: "discard-edits" }
  | { readonly type: "save-started"; readonly clientRequestId: string }
  | {
      readonly type: "save-succeeded";
      readonly revision: number;
      readonly content: string;
    }
  | { readonly type: "save-failed"; readonly failure: BotFailureInfo }
  | { readonly type: "revisions-loaded"; readonly revisions: ReadonlyArray<BotMemoryRevisionView> }
  | {
      readonly type: "undo-started";
    }
  | {
      readonly type: "undo-succeeded";
      readonly revision: number;
      readonly content: string;
    };

export function reduceMemoryEditorState(
  state: MemoryEditorState,
  action: MemoryEditorAction,
): MemoryEditorState {
  switch (action.type) {
    case "path-selected":
      if (state.path === action.path) return state;
      return {
        ...createMemoryEditorState(action.path),
        loading: true,
      };
    case "load-started":
      return { ...state, loading: true, error: null, conflict: null };
    case "load-succeeded": {
      const content = action.content ?? "";
      return {
        ...state,
        content,
        loadedContent: content,
        baseRevision: action.revision,
        loading: false,
        saving: false,
        dirty: false,
        conflict: null,
        error: null,
        pendingClientRequestId: null,
        ...(action.revisions === undefined ? {} : { revisions: action.revisions }),
      };
    }
    case "load-failed":
      return {
        ...state,
        loading: false,
        error:
          action.failure.kind === "disabled"
            ? disabledBotsMessage(action.failure)
            : action.failure.message,
      };
    case "edited":
      return {
        ...state,
        content: action.content,
        dirty: action.content !== state.loadedContent,
        pendingClientRequestId: null,
      };
    case "discard-edits":
      return {
        ...state,
        content: state.loadedContent,
        dirty: false,
        conflict: null,
        error: null,
        pendingClientRequestId: null,
      };
    case "save-started":
      return {
        ...state,
        saving: true,
        error: null,
        conflict: null,
        pendingClientRequestId: action.clientRequestId,
      };
    case "save-succeeded":
      return {
        ...state,
        content: action.content,
        loadedContent: action.content,
        baseRevision: action.revision,
        saving: false,
        dirty: false,
        conflict: null,
        error: null,
        pendingClientRequestId: null,
      };
    case "save-failed":
      return {
        ...state,
        saving: false,
        conflict: action.failure.kind === "conflict" ? action.failure : null,
        error:
          action.failure.kind === "conflict"
            ? null
            : action.failure.kind === "disabled"
              ? disabledBotsMessage(action.failure)
              : action.failure.message,
      };
    case "revisions-loaded":
      return { ...state, revisions: [...action.revisions] };
    case "undo-started":
      return { ...state, saving: true, error: null, conflict: null };
    case "undo-succeeded":
      return {
        ...state,
        content: action.content,
        loadedContent: action.content,
        baseRevision: action.revision,
        saving: false,
        dirty: false,
        conflict: null,
        error: null,
        pendingClientRequestId: null,
      };
  }
}

function parseTemplate(template: {
  readonly id: string;
  readonly category: string;
  readonly name: string;
  readonly line: string;
  readonly mascot: string;
  readonly skills: ReadonlyArray<string>;
  readonly connectors: ReadonlyArray<string>;
  readonly scheduleCount: number;
  readonly firstChat?: string | undefined;
  readonly schedules?: ReadonlyArray<{ readonly when: string; readonly what: string }> | undefined;
  readonly needsSetup?: string | undefined;
}): BotTemplateSummary | null {
  const category = normalizeTemplateCategory(template.category);
  if (category === null) return null;
  return {
    id: template.id,
    category,
    name: template.name,
    line: template.line,
    mascot: template.mascot,
    skills: [...template.skills],
    connectors: [...template.connectors],
    scheduleCount: template.scheduleCount,
    ...(template.firstChat === undefined ? {} : { firstChat: template.firstChat }),
    ...(template.schedules === undefined
      ? {}
      : {
          schedules: template.schedules.map((schedule) => ({
            when: schedule.when,
            what: schedule.what,
          })),
        }),
    ...(template.needsSetup === undefined ? {} : { needsSetup: template.needsSetup }),
  };
}

const botProtocolLayer = (prepared: PreparedConnection) =>
  Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({
      pingInterval: "5 seconds",
      pingTimeout: "15 seconds",
      retryTransientErrors: false,
      retryPolicy: Schedule.recurs(0),
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.unwrap(
          Effect.map(Socket.WebSocketConstructor, (webSocketConstructor) =>
            Socket.layerWebSocket(prepared.socketUrl, {
              openTimeout: "15 seconds",
              ...(prepared.socketHeaders === undefined ? {} : { headers: prepared.socketHeaders }),
            }).pipe(
              Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)),
            ),
          ),
        ),
        RpcSerialization.layerJson,
      ),
    ),
  );

function socketHeadersKey(headers: Readonly<Record<string, string>> | undefined): string {
  if (headers === undefined) return "";
  return Object.keys(headers)
    .sort()
    .map((key) => `${key}:${headers[key] ?? ""}`)
    .join("\n");
}

/** Resolves the prepared connection for a pooled bot RPC session. */
async function resolveBotRpcConnection(
  environmentId: EnvironmentId,
): Promise<BotRpcConnectionResolution<PreparedConnection, BotFailureInfo>> {
  const program = Effect.gen(function* () {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const prepared = yield* registry.run(
      environmentId,
      Effect.gen(function* () {
        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        return Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
      }),
    );
    if (prepared === null) {
      return {
        ok: false as const,
        error: {
          kind: "unavailable" as const,
          message: mSource(msg("The selected environment is not connected.")),
        },
      };
    }
    return {
      ok: true as const,
      connection: prepared,
      wsUrl: prepared.socketUrl,
      authKey: socketHeadersKey(prepared.socketHeaders),
    };
  });
  const exit = await Effect.runPromiseExit(
    provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(program),
  );
  return Exit.isSuccess(exit)
    ? exit.value
    : { ok: false, error: classifyBotRpcFailure(Cause.squash(exit.cause)) };
}

async function openBotRpcClient(
  _environmentId: EnvironmentId,
  prepared: PreparedConnection,
): Promise<BotRpcPooledClient<BotWsRpcClient, Scope.Closeable>> {
  const program = Effect.gen(function* () {
    const scope = yield* Scope.make("sequential");
    return yield* Effect.gen(function* () {
      const protocolContext = yield* Layer.buildWithScope(botProtocolLayer(prepared), scope);
      const client = yield* RpcClient.make(BotWsRpcGroup).pipe(
        Effect.provide(protocolContext),
        Scope.provide(scope),
      );
      return { rpcClient: client, scope };
    }).pipe(
      Effect.catchCause((cause) =>
        Scope.close(scope, Exit.void).pipe(Effect.ignore, Effect.andThen(Effect.failCause(cause))),
      ),
    );
  });
  const exit = await Effect.runPromiseExit(
    provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(program),
  );
  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
  const { rpcClient, scope } = exit.value;
  return {
    rpcClient,
    scope,
    close: async () => {
      await Effect.runPromiseExit(
        provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(Scope.close(scope, Exit.void)),
      );
    },
  };
}

const defaultBotRpcPool = createBotRpcClientPool<
  PreparedConnection,
  BotWsRpcClient,
  BotFailureInfo,
  Scope.Closeable
>({
  resolveConnection: resolveBotRpcConnection,
  openClient: openBotRpcClient,
  classifyFailure: classifyBotRpcFailure,
  isTransportFailure: isBotRpcTransportFailure,
});

async function runBotRpc<A, E>(
  environmentId: EnvironmentId,
  use: (client: BotWsRpcClient) => Effect.Effect<A, E>,
): Promise<BotRpcResult<A>> {
  return defaultBotRpcPool.run(environmentId, async (client) => {
    const exit = await Effect.runPromiseExit(
      provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(use(client)),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    throw Cause.squash(exit.cause);
  });
}

function wrapBotRpc<A, E>(
  environmentId: EnvironmentId,
  use: (client: BotWsRpcClient) => Effect.Effect<A, E>,
): Promise<BotRpcResult<A>> {
  return runBotRpc(environmentId, use);
}

/**
 * Runs the shared `bots.workspace.get` loader over this environment's pooled client, keeping the
 * classified failure so a disabled runtime still reads as `disabled`, not as an unknown error.
 */
async function loadBotWorkspace(
  environmentId: EnvironmentId,
  botId: BotId,
): Promise<BotRpcResult<BotWorkspaceSnapshotView>> {
  let failure: BotFailureInfo | null = null;
  const invoke: BotWorkspaceRpcInvoke = async (method, payload) => {
    if (method !== BOT_WS_METHODS.workspaceGet) {
      throw new Error(`Unsupported bot workspace method: ${method}`);
    }
    const result = await wrapBotRpc(environmentId, (client) =>
      client[BOT_WS_METHODS.workspaceGet](payload as BotWorkspaceGetInput),
    );
    if (!result.ok) {
      failure = result.error;
      throw new Error(result.error.message);
    }
    return result.value;
  };
  try {
    return { ok: true, value: await loadBotWorkspaceSnapshot(invoke, { botId }) };
  } catch (error) {
    return { ok: false, error: failure ?? classifyBotRpcFailure(error) };
  }
}

export function makeDefaultBotRpcInvoker(environmentId: EnvironmentId): BotRpcInvoker {
  return {
    list: () => wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.list]({})),
    get: (botId) => wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.get]({ botId })),
    create: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.create]({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.templateId === undefined ? {} : { templateId: input.templateId }),
          ...(input.projectIds === undefined ? {} : { projectIds: [...input.projectIds] }),
          ...(input.defaultMachine === undefined ? {} : { defaultMachine: input.defaultMachine }),
          ...(input.mascot === undefined ? {} : { mascot: input.mascot }),
          ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
          ...(input.goal === undefined ? {} : { goal: input.goal }),
          ...(input.soulContent === undefined ? {} : { soulContent: input.soulContent }),
          ...(input.modelSelection === undefined || input.modelSelection === null
            ? {}
            : { modelSelection: input.modelSelection }),
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        }),
      ),
    update: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.update]({
          botId: input.botId,
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.mascot === undefined ? {} : { mascot: input.mascot }),
          ...(input.projectIds === undefined ? {} : { projectIds: [...input.projectIds] }),
          ...(input.defaultMachine === undefined ? {} : { defaultMachine: input.defaultMachine }),
          ...(input.position === undefined ? {} : { position: input.position }),
          ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
          ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
          ...(input.botDefaultModelSelection === undefined
            ? {}
            : { botDefaultModelSelection: input.botDefaultModelSelection }),
          ...(input.workerDefaultModelSelection === undefined
            ? {}
            : { workerDefaultModelSelection: input.workerDefaultModelSelection }),
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        }),
      ),
    remove: (botId) =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.delete]({ botId })),
    copy: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.copy]({
          sourceBotId: input.sourceBotId,
          name: input.name,
          includeMemory: input.includeMemory,
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        }),
      ),
    templatesList: () =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.templatesList]({})).then(
        (result) =>
          result.ok
            ? {
                ok: true,
                value: {
                  templates: result.value.templates.flatMap((template) => {
                    const parsed = parseTemplate(template);
                    return parsed === null ? [] : [parsed];
                  }),
                },
              }
            : result,
      ),
    templatesListCustom: () =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.templatesListCustom]({})),
    templatesSave: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.templatesSave]({
          ...(input.templateId === undefined ? {} : { templateId: input.templateId }),
          name: input.name,
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.category === undefined ? {} : { category: input.category }),
          ...(input.mascot === undefined ? {} : { mascot: input.mascot }),
          template: input.template,
        }),
      ),
    templatesDelete: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.templatesDelete]({ templateId: input.templateId }),
      ),
    homeChatOpen: (botId) =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.homeChatOpen]({ botId })),
    homeChatReset: (botId, chatId) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.homeChatReset]({
          botId,
          ...(chatId === undefined ? {} : { chatId }),
        }),
      ),
    sideChatOpen: (botId, title) =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.sideChatOpen]({ botId, title })),
    sideChatClose: (botId, chatId, reason) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.sideChatClose]({
          botId,
          chatId,
          ...(reason === undefined ? {} : { reason }),
        }),
      ),
    homeFileRead: (botId, path) =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.homeFileRead]({ botId, path })),
    homeFileWrite: (botId, input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.homeFileWrite]({
          botId,
          path: input.path,
          content: input.content,
          ...(input.baseVersion === undefined ? {} : { baseVersion: input.baseVersion }),
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        }),
      ),
    memoryRevisionsList: (botId, path) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.memoryRevisionsList]({
          botId,
          ...(path === undefined ? {} : { path }),
        }),
      ),
    memoryRevisionUndo: (botId, input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.memoryRevisionUndo]({
          botId,
          revision: input.revision,
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        }),
      ),
    homeWriteIntentsList: (botId, limit, options) =>
      wrapBotRpc(environmentId, (client) =>
        botHomeWriteIntentsList(client, {
          botId,
          ...(limit === undefined ? {} : { limit }),
          ...(options?.includeClosed === undefined ? {} : { includeClosed: options.includeClosed }),
        }),
      ),
    homeWriteIntentRetry: (input) =>
      wrapBotRpc(environmentId, (client) => botHomeWriteIntentRetry(client, input)),
    homeWriteIntentAbandon: (input) =>
      wrapBotRpc(environmentId, (client) => botHomeWriteIntentAbandon(client, input)),
    itemsList: (botId, status) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.itemList]({
          botId,
          ...(status === undefined ? {} : { status }),
        }),
      ),
    itemCreate: (botId, input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.itemCreate]({
          botId,
          title: input.title,
          ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.doneMeans === undefined ? {} : { doneMeans: input.doneMeans }),
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        }),
      ),
    itemUpdate: (itemId, input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.itemUpdate]({
          itemId,
          ...(input.expectedVersion === undefined
            ? {}
            : { expectedVersion: input.expectedVersion }),
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.closeNote === undefined ? {} : { closeNote: input.closeNote }),
        }),
      ),
    itemGet: (input) =>
      wrapBotRpc(environmentId, (client) =>
        "itemId" in input
          ? client[BOT_WS_METHODS.itemGet]({ itemId: input.itemId })
          : client[BOT_WS_METHODS.itemGet]({ botId: input.botId, number: input.number }),
      ),
    itemReassign: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.itemReassign]({
          itemId: input.itemId,
          expectedVersion: input.expectedVersion,
          target: input.target,
          ...(input.note === undefined ? {} : { note: input.note }),
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        }),
      ),
    itemCommentAdd: (itemId, input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.itemCommentAdd]({
          itemId,
          authorKind: input.authorKind,
          body: input.body,
          ...(input.authorId === undefined ? {} : { authorId: input.authorId }),
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
        }),
      ),
    waitUpsert: (botId, input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.waitUpsert]({
          botId,
          reason: input.reason,
          ...(input.waitId === undefined ? {} : { waitId: input.waitId }),
          ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
          ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
          ...(input.kind === undefined ? {} : { kind: input.kind }),
          ...(input.dueAt === undefined ? {} : { dueAt: input.dueAt }),
        }),
      ),
    waitResolve: (waitId, input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.waitResolve]({
          waitId,
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.resolution === undefined ? {} : { resolution: input.resolution }),
        }),
      ),
    waitsAnswer: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.waitsAnswer]({
          botId: input.botId,
          waitId: input.waitId,
          clientRequestId: input.clientRequestId,
          ...(input.expectedVersion === undefined
            ? {}
            : { expectedVersion: input.expectedVersion }),
          decision: {
            kind: input.decision.kind,
            ...(input.decision.text === undefined ? {} : { text: input.decision.text }),
          },
        }),
      ),
    actionsRecheck: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.actionsRecheck]({ botId: input.botId, actionId: input.actionId }),
      ),
    chatsEnsureReady: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.chatsEnsureReady]({ botId: input.botId, chatId: input.chatId }),
      ),
    nowGet: (botId) =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.nowGet]({ botId })),
    workspaceGet: (input) => loadBotWorkspace(environmentId, input.botId),
    threadControlGet: (environmentIdValue, threadId) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.threadControlGet]({
          environmentId: environmentIdValue,
          threadId,
        }),
      ),
    threadControlTakeOver: (environmentIdValue, threadId) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.threadControlTakeOver]({
          environmentId: environmentIdValue,
          threadId,
        }),
      ),
    threadControlHandBack: (environmentIdValue, threadId, input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.threadControlHandBack]({
          environmentId: environmentIdValue,
          threadId,
          botId: input.botId,
          bindingId: input.bindingId,
          expectedVersion: input.expectedVersion,
        }),
      ),
    chatsList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.chatsList]({
          botId: input.botId,
          ...(input.kind === undefined ? {} : { kind: input.kind }),
          ...(input.status === undefined ? {} : { status: input.status }),
        }),
      ),
    chatsHistory: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.chatsHistory]({
          botId: input.botId,
          chatId: input.chatId,
          ...(input.generation === undefined ? {} : { generation: input.generation }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      ),
    itemCommentsList: (itemId) =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.itemCommentsList]({ itemId })),
    waitsList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.waitsList]({
          ...(input?.botId === undefined ? {} : { botId: input.botId }),
          ...(input?.itemId === undefined ? {} : { itemId: input.itemId }),
          ...(input?.kind === undefined ? {} : { kind: input.kind }),
        }),
      ),
    workersList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.workersList]({
          ...(input?.botId === undefined ? {} : { botId: input.botId }),
          ...(input?.status === undefined ? {} : { status: input.status }),
          ...(input?.controlState === undefined ? {} : { controlState: input.controlState }),
          ...(input?.targetEnvironmentId === undefined
            ? {}
            : { targetEnvironmentId: input.targetEnvironmentId }),
        }),
      ),
    workersStop: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.workersStop]({
          botId: input.botId,
          workerId: input.workerId,
          environmentId: input.environmentId,
          threadId: input.threadId,
        }),
      ),
    summariesList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.summariesList](
          input?.botIds === undefined ? {} : { botIds: [...input.botIds] },
        ),
      ),
    changesList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.changesList]({
          sinceSeq: input.sinceSeq,
          ...(input.botId === undefined ? {} : { botId: input.botId }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      ),
    botThreadResolve: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.threadResolve]({ threadId: input.threadId }),
      ),
    handoffThread: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.handoffThread]({
          clientRequestId: input.clientRequestId,
          botId: input.botId,
          environmentId: input.environmentId,
          threadId: input.threadId,
          ...(input.goal === undefined ? {} : { goal: input.goal }),
          ...(input.targetChatId === undefined ? {} : { targetChatId: input.targetChatId }),
        }),
      ),
    automationsList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsList]({
          botId: input.botId,
          ...(input.status === undefined ? {} : { status: input.status }),
        }),
      ),
    automationsUpsert: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsUpsert]({
          botId: input.botId,
          ...(input.automationId === undefined ? {} : { automationId: input.automationId }),
          title: input.title,
          prompt: input.prompt,
          schedule: input.schedule,
          timeZone: input.timeZone,
          ...(input.deliveryTarget === undefined ? {} : { deliveryTarget: input.deliveryTarget }),
          ...(input.status === undefined ? {} : { status: input.status }),
        }),
      ),
    automationsPause: (automationId) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsPause]({ automationId }),
      ),
    automationsResume: (automationId) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsResume]({ automationId }),
      ),
    automationsRunNow: (automationId) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsRunNow]({ automationId }),
      ),
    automationsDelete: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsDelete]({
          automationId: input.automationId,
          ...(input.expectedEpoch === undefined ? {} : { expectedEpoch: input.expectedEpoch }),
        }),
      ),
    automationsCancelRun: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsCancelRun]({
          runId: input.runId,
          ...(input.expectedEpoch === undefined ? {} : { expectedEpoch: input.expectedEpoch }),
        }),
      ),
    automationsListRuns: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsListRuns]({
          ...(input?.botId === undefined ? {} : { botId: input.botId }),
          ...(input?.automationId === undefined ? {} : { automationId: input.automationId }),
          ...(input?.limit === undefined ? {} : { limit: input.limit }),
        }),
      ),
    getWebhook: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.webhooksGet]({
          botId: input.botId,
          automationId: input.automationId,
        }),
      ),
    createWebhook: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.webhooksCreate]({
          botId: input.botId,
          automationId: input.automationId,
          ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
          ...(input.hmacSecret === undefined ? {} : { hmacSecret: input.hmacSecret }),
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        }),
      ),
    rotateWebhook: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.webhooksRotate]({
          botId: input.botId,
          automationId: input.automationId,
        }),
      ),
    updateWebhookSignature: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.webhooksSignatureUpdate]({
          botId: input.botId,
          automationId: input.automationId,
          hmacEnabled: input.hmacEnabled,
          ...(input.hmacSecret === undefined ? {} : { hmacSecret: input.hmacSecret }),
          ...(input.rotateSecret === undefined ? {} : { rotateSecret: input.rotateSecret }),
        }),
      ),
    deleteWebhook: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.webhooksDelete]({
          botId: input.botId,
          automationId: input.automationId,
        }),
      ),
    connectorsList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.connectorsList]({
          ...(input?.botId === undefined ? {} : { botId: input.botId }),
          ...(input?.platform === undefined ? {} : { platform: input.platform }),
        }),
      ),
    connectorsConnect: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.connectorsConnect]({
          botId: input.botId,
          platform: input.platform,
          accountId: input.accountId,
          ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
          ...(input.pairingCode === undefined ? {} : { pairingCode: input.pairingCode }),
          ...(input.allowedSenderIds === undefined
            ? {}
            : { allowedSenderIds: [...input.allowedSenderIds] }),
          ...(input.region === undefined ? {} : { region: input.region }),
          ...(input.connectionMode === undefined ? {} : { connectionMode: input.connectionMode }),
          ...(input.credentials === undefined ? {} : { credentials: input.credentials }),
        }),
      ),
    connectorsDisconnect: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.connectorsDisconnect]({
          platform: input.platform,
          accountId: input.accountId,
        }),
      ),
    connectorsLarkStartQr: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.connectorsLarkStartQr]({
          botId: input.botId,
          region: input.region,
          ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
          ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
          ...(input.botName === undefined ? {} : { botName: input.botName }),
          ...(input.botDesc === undefined ? {} : { botDesc: input.botDesc }),
        }),
      ),
    connectorsLarkPollQr: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.connectorsLarkPollQr]({ sessionId: input.sessionId }),
      ),
    connectorsLarkCancelQr: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.connectorsLarkCancelQr]({ sessionId: input.sessionId }),
      ),
    connectorsTelegramSetup: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_CONNECTORS_TELEGRAM_SETUP_METHOD]({
          botToken: input.botToken,
          ...(input.deleteExistingWebhook === undefined
            ? {}
            : { deleteExistingWebhook: input.deleteExistingWebhook }),
          ...(input.clearExistingWebhook === undefined
            ? {}
            : { clearExistingWebhook: input.clearExistingWebhook }),
        }),
      ),
    foldersList: () =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.foldersList]({})),
    foldersUpsert: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.foldersUpsert]({
          ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
          name: input.name,
          ...(input.position === undefined ? {} : { position: input.position }),
          ...(input.collapsed === undefined ? {} : { collapsed: input.collapsed }),
        }),
      ),
    foldersDelete: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.foldersDelete]({ folderId: input.folderId }),
      ),
    proactiveGet: (botId) =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.proactiveGet]({ botId })),
    proactiveSave: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.proactiveSave]({
          botId: input.botId,
          ...(input.lookAround === undefined ? {} : { lookAround: input.lookAround }),
          ...(input.tidyUp === undefined ? {} : { tidyUp: input.tidyUp }),
        }),
      ),
    proactiveRunNow: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.proactiveRunNow]({ botId: input.botId, kind: input.kind }),
      ),
    suggestionsList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.suggestionsList]({
          botId: input.botId,
          ...(input.status === undefined ? {} : { status: input.status }),
        }),
      ),
    suggestionsAccept: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.suggestionsAccept]({ suggestionId: input.suggestionId }),
      ),
    suggestionsDismiss: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.suggestionsDismiss]({ suggestionId: input.suggestionId }),
      ),
    tidyUpUndo: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.tidyUpUndo]({
          botId: input.botId,
          revisionId: input.revisionId,
        }),
      ),
    botOffersGet: (input) =>
      wrapBotRpc(environmentId, (client) => botOfferRpcCalls.get(client, input)),
    botOffersPreview: (input) =>
      wrapBotRpc(environmentId, (client) => botOfferRpcCalls.preview(client, input)),
    botOffersConfirm: (input) =>
      wrapBotRpc(environmentId, (client) => botOfferRpcCalls.confirm(client, input)),
    botOffersDismiss: (input) =>
      wrapBotRpc(environmentId, (client) => botOfferRpcCalls.dismiss(client, input)),
    groupsList: () => wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.groupsList]({})),
    groupsCreate: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsCreate]({
          ...(input.id === undefined ? {} : { id: input.id }),
          name: input.name,
          ...(input.memberBotIds === undefined ? {} : { memberBotIds: [...input.memberBotIds] }),
          ...(input.members === undefined
            ? {}
            : {
                members: input.members.map((member) => ({
                  botId: member.botId,
                  ...(member.machineId === undefined ? {} : { machineId: member.machineId }),
                  ...(member.handle === undefined ? {} : { handle: member.handle }),
                  ...(member.sessionId === undefined ? {} : { sessionId: member.sessionId }),
                })),
              }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.maxBotHopDepth === undefined ? {} : { maxBotHopDepth: input.maxBotHopDepth }),
          ...(input.initialTopicTitle === undefined
            ? {}
            : { initialTopicTitle: input.initialTopicTitle }),
        }),
      ),
    groupsThreadNew: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsThreadNew]({
          groupId: input.groupId,
          ...(input.title === undefined ? {} : { title: input.title }),
        }),
      ),
    groupsThreadDelete: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsThreadDelete]({
          groupId: input.groupId,
          threadId: input.threadId,
        }),
      ),
    groupsThreadsList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsThreadsList]({
          groupId: input.groupId,
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      ),
    groupsMessagesList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsMessagesList]({
          groupId: input.groupId,
          threadId: input.threadId,
          ...(input.beforeSequence === undefined ? {} : { beforeSequence: input.beforeSequence }),
          ...(input.afterSequence === undefined ? {} : { afterSequence: input.afterSequence }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      ),
    groupsMessageSend: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsMessageSend](botGroupMessageSendPayload(input)),
      ),
    groupsRunStop: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsRunStop]({
          groupId: input.groupId,
          threadId: input.threadId,
        }),
      ),
    groupsMembersList: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsMembersList]({ groupId: input.groupId }),
      ),
    groupsMembersAdd: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsMembersAdd]({
          groupId: input.groupId,
          botId: input.botId,
          ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
          ...(input.handle === undefined ? {} : { handle: input.handle }),
          ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        }),
      ),
    groupsMembersRemove: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsMembersRemove]({
          groupId: input.groupId,
          botId: input.botId,
          ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
        }),
      ),
    switchStatus: (botId) =>
      wrapBotRpc(environmentId, (client) => client[BOT_WS_METHODS.switchStatus]({ botId })),
    switchPreflight: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.switchPreflight]({
          botId: input.botId,
          targetEnvironmentId: input.targetEnvironmentId,
        }),
      ),
    switchMove: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.switchMove]({
          botId: input.botId,
          targetEnvironmentId: input.targetEnvironmentId,
          ...(input.switchId === undefined ? {} : { switchId: input.switchId }),
          ...(input.clientRequestId === undefined
            ? {}
            : { clientRequestId: input.clientRequestId }),
          ...(input.expectedEpoch === undefined ? {} : { expectedEpoch: input.expectedEpoch }),
          ...(input.sourceOffline === undefined ? {} : { sourceOffline: input.sourceOffline }),
        }),
      ),
    switchCancel: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.switchCancel]({
          botId: input.botId,
          switchId: input.switchId,
        }),
      ),
    switchReconfirm: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.switchReconfirm]({
          botId: input.botId,
          targetEnvironmentId: input.targetEnvironmentId,
          ...(input.expectedEpoch === undefined ? {} : { expectedEpoch: input.expectedEpoch }),
        }),
      ),
    homeAuthorityRebind: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.homeAuthorityRebind]({
          botId: input.botId,
          expectedHomeMachineId: input.expectedHomeMachineId,
          homeMachineId: input.homeMachineId,
        }),
      ),
    backupCreate: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.backupCreate]({ outputDir: input.outputDir }),
      ),
    backupVerify: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.backupVerify]({ backupDir: input.backupDir }),
      ),
    backupRestore: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.backupRestore]({
          backupDir: input.backupDir,
          confirmMaintenanceRestore: input.confirmMaintenanceRestore,
        }),
      ),
    importPlan: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.importPlan]({ sourceDir: input.sourceDir }),
      ),
    importApply: (input) =>
      wrapBotRpc(environmentId, (client) =>
        client[BOT_WS_METHODS.importApply]({
          sourceDir: input.sourceDir,
          ...(input.botId === undefined ? {} : { botId: input.botId }),
          ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
          ...(input.selectedIds === undefined ? {} : { selectedIds: [...input.selectedIds] }),
        }),
      ),
  };
}

const readRequests = new Map<string, Promise<unknown>>();
const readRequestEnvironmentIds = new Map<string, EnvironmentId>();
const environmentConnectionGenerations = new Map<EnvironmentId, number>();
const observedEnvironmentConnected = new Map<string, boolean>();
const observedSyncConnectedByEnvironment = new Map<string, boolean>();
const botMutationQueues = new Map<string, Promise<void>>();
const botMutationGenerations = new Map<string, number>();
interface DeletedBotTombstone {
  readonly generation: number;
  readonly confirmed: boolean;
}
const deletedBotMutationKeys = new Map<string, DeletedBotTombstone>();
let connectionGeneration = 0;

function botMutationKey(environmentId: EnvironmentId, botId: BotId | string): string {
  return `${String(environmentId)}:${String(botId)}`;
}

function getBotMutationGeneration(queueKey: string): number {
  return botMutationGenerations.get(queueKey) ?? 0;
}

function bumpBotMutationGeneration(queueKey: string): void {
  botMutationGenerations.set(queueKey, getBotMutationGeneration(queueKey) + 1);
}

function getEnvironmentConnectionGeneration(environmentId: EnvironmentId): number {
  return environmentConnectionGenerations.get(environmentId) ?? 0;
}

function clearReadRequestsForEnvironment(environmentId: EnvironmentId): void {
  const environmentKey = String(environmentId);
  for (const [key, requestEnvironmentId] of readRequestEnvironmentIds) {
    if (String(requestEnvironmentId) !== environmentKey) continue;
    readRequestEnvironmentIds.delete(key);
    readRequests.delete(key);
  }
}

function bumpEnvironmentConnectionGeneration(environmentId: EnvironmentId): void {
  environmentConnectionGenerations.set(
    environmentId,
    getEnvironmentConnectionGeneration(environmentId) + 1,
  );
  clearReadRequestsForEnvironment(environmentId);
}

function advanceConnectionGeneration(): void {
  connectionGeneration += 1;
  readRequests.clear();
  readRequestEnvironmentIds.clear();
}

function dedupeRead<T>(
  environmentId: EnvironmentId,
  queryKey: readonly unknown[],
  run: () => Promise<BotRpcResult<T>>,
): Promise<BotRpcResult<T>> {
  const key = JSON.stringify([
    environmentId,
    connectionGeneration,
    getEnvironmentConnectionGeneration(environmentId),
    ...queryKey,
  ]);
  const existing = readRequests.get(key) as Promise<BotRpcResult<T>> | undefined;
  if (existing !== undefined) return existing;
  const request = run().finally(() => {
    if (readRequests.get(key) === request) {
      readRequests.delete(key);
      readRequestEnvironmentIds.delete(key);
    }
  });
  readRequests.set(key, request);
  readRequestEnvironmentIds.set(key, environmentId);
  return request;
}

function enqueueBotMutation<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = botMutationQueues.get(key);
  const operation = previous === undefined ? run() : previous.then(() => run());
  const tail = operation.then(
    () => undefined,
    () => undefined,
  );
  botMutationQueues.set(key, tail);
  return operation.finally(() => {
    if (botMutationQueues.get(key) === tail) botMutationQueues.delete(key);
  });
}

export function botReadQueryKey(
  path: string,
  ...parts: ReadonlyArray<unknown>
): readonly unknown[] {
  return [path, ...parts];
}

export interface BotCreateFormInput {
  readonly name?: string | null;
  readonly templateId?: string | null;
  /** Orca purpose text, seeded as SOUL.md content for a blank Bot. */
  readonly purpose?: string | null;
  readonly goal?: string | null;
  readonly mascot?: string | null;
  readonly timeZone?: string | null;
  readonly defaultMachine?: string | null;
  readonly modelSelection?: ModelSelection | null;
  readonly projectIds?: ReadonlyArray<ProjectId>;
  readonly clientRequestId?: string | null;
}

export type BotWorkspaceSection =
  | "general"
  | "organization"
  | "machine"
  | "memory"
  | "automations"
  | "connectors"
  | "groups"
  | "backup";

export type BotOpenHomeResult =
  | { readonly kind: "ready"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "preparing"; readonly botId: BotId; readonly chatId: string | null }
  | { readonly kind: "superseded" }
  | { readonly kind: "error"; readonly message: string };

export interface HandoffFormInput {
  readonly botId: BotId;
  readonly goal: string;
  readonly sourceThread: ScopedThreadRef | null;
  readonly sourceThreadTitle: string | null;
  readonly clientRequestId: string;
  readonly targetChatId?: string | null;
}

export type BotSettingsDrawerTab = BotWorkspaceSection;

export type BotsSidebarView = "projects" | "workers" | "groups";

export interface BotsUiState {
  readonly view: BotsSidebarView;
  readonly workerQuery: string;
  readonly createDialogOpen: boolean;
  readonly handToBotOpen: boolean;
  readonly handToBotThread: ScopedThreadRef | null;
  readonly handToBotThreadTitle: string | null;
  readonly workspaceOpen: boolean;
  readonly workspaceSection: BotWorkspaceSection;
  readonly preparingBotId: BotId | null;
  readonly settingsDrawerOpen: boolean;
  readonly settingsDrawerTab: BotSettingsDrawerTab;
}

const DEFAULT_BOTS_UI: BotsUiState = {
  view: "projects",
  workerQuery: "",
  createDialogOpen: false,
  handToBotOpen: false,
  handToBotThread: null,
  handToBotThreadTitle: null,
  workspaceOpen: false,
  workspaceSection: "general",
  preparingBotId: null,
  settingsDrawerOpen: false,
  settingsDrawerTab: "general",
};

export const createInitialBotsUiState = (): BotsUiState => ({ ...DEFAULT_BOTS_UI });

export interface BotsStore {
  readonly controller: BotsControllerState;
  readonly ui: BotsUiState;
  readonly environmentId: EnvironmentId | null;
  /** `null` means capabilities are not known yet; an array gates every Bot query. */
  readonly botCapableEnvironmentIds: ReadonlyArray<EnvironmentId> | null;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly aggregatedBots: ReadonlyArray<AggregatedBotEntry>;
  readonly aggregatedLoading: boolean;
  readonly setMachines: (machines: ReadonlyArray<BotMachineOption>) => void;
  /** Mirrors `capabilities.bots === true` environments from the connection layer. */
  readonly setBotCapableEnvironments: (environmentIds: ReadonlyArray<EnvironmentId>) => void;
  readonly setEnvironment: (environmentId: EnvironmentId) => void;
  readonly captureBotRequestToken: (input: BotBeginRequestInput) => BotRequestToken;
  readonly isBotRequestTokenCurrent: (token: BotRequestToken) => boolean;
  readonly loadAggregatedBots: () => Promise<void>;
  readonly reload: () => Promise<void>;
  readonly selectBot: (botId: BotId | null) => Promise<void>;
  /** Opens a Bot on another Bot-capable machine, switching the active environment if needed. */
  readonly selectBotInEnvironment: (
    environmentId: EnvironmentId,
    botId: BotId,
  ) => Promise<BotOpenHomeResult>;
  /** Opens a Bot's bound Home thread directly, retrying a not-ready chat once. */
  readonly openBotHomeThread: (botId: BotId) => Promise<BotOpenHomeResult>;
  /** Finds and caches the Bot chat bound to a native thread (persists across reload). */
  readonly resolveBotThread: (ref: ScopedThreadRef) => Promise<boolean>;
  readonly clearPreparingBot: (botId?: BotId) => void;
  readonly openWorkspace: (section?: BotWorkspaceSection) => void;
  readonly closeWorkspace: () => void;
  readonly setWorkspaceSection: (section: BotWorkspaceSection) => void;
  readonly pollBotChanges: () => Promise<BotChangesSyncPollResult>;
  readonly startBotChangesSync: () => () => void;
  readonly refreshSelectedBot: () => Promise<void>;
  readonly refreshItems: (botId?: BotId) => Promise<void>;
  readonly createBot: (input: BotCreateFormInput) => Promise<BotRpcResult<BotCreateResultView>>;
  readonly updateBot: (input: {
    readonly botId: BotId;
    readonly status?: "active" | "paused" | "archived";
    readonly name?: string;
    readonly mascot?: string | null;
    readonly defaultMachine?: string | null;
    readonly position?: number | null;
    readonly pinned?: boolean | null;
    readonly folderId?: BotFolderId | null;
    readonly botDefaultModelSelection?: ModelSelection | null;
    readonly workerDefaultModelSelection?: ModelSelection | null;
  }) => Promise<BotRpcResult<BotRecord>>;
  readonly copyBot: (input: {
    readonly sourceBotId: BotId;
    readonly name: string;
    readonly includeMemory: boolean;
  }) => Promise<BotRpcResult<BotCreateResultView>>;
  readonly deleteBot: (botId: BotId) => Promise<BotRpcResult<boolean>>;
  /** Ensures the home chat's native thread; resolves with the chat so the caller can open it. */
  readonly openHomeChat: (botId: BotId) => Promise<BotChatView | null>;
  readonly resetHomeChat: (botId: BotId, chatId?: string) => Promise<BotChatView | null>;
  readonly openSideChat: (botId: BotId, title: string) => Promise<BotChatView | null>;
  readonly closeSideChat: (botId: BotId, chatId: string) => Promise<void>;
  readonly createItem: (
    botId: BotId,
    input: {
      readonly title: string;
      readonly description?: string | null;
      readonly doneMeans?: string | null;
      readonly status?: BotItemView["status"];
      readonly chatId?: string | null;
    },
  ) => Promise<void>;
  readonly updateItem: (
    itemId: string,
    input: {
      readonly status?: BotItemView["status"];
      readonly closeNote?: string | null;
      readonly expectedVersion?: number;
    },
  ) => Promise<void>;
  readonly getItem: (input: BotItemGetRpcInput) => Promise<BotRpcResult<BotItemGetResultView>>;
  readonly reassignItem: (
    input: BotItemReassignActionInput,
  ) => Promise<BotRpcResult<BotItemReassignResultView>>;
  readonly addComment: (itemId: string, body: string) => Promise<void>;
  readonly upsertWait: (
    botId: BotId,
    input: {
      readonly reason: string;
      readonly kind?: string;
      readonly itemId?: string | null;
      readonly chatId?: string | null;
      readonly waitId?: string;
    },
  ) => Promise<void>;
  readonly resolveWait: (
    waitId: string,
    resolution?: string,
    status?: "resolved" | "cancelled" | "expired",
  ) => Promise<void>;
  /** One effective answer per wait: retries reuse the request key; `already_resolved` is reported. */
  readonly answerWait: (
    botId: BotId,
    waitId: string,
    decision: BotWaitDecision,
    expectedVersion?: number,
  ) => Promise<BotRpcResult<BotWaitAnswerView>>;
  /** Asks the target to prove what happened to a `frozen_unknown` action, then reloads the trace. */
  readonly recheckAction: (
    botId: BotId,
    actionId: string,
  ) => Promise<BotRpcResult<{ readonly action: BotActionTraceView; readonly resolved: boolean }>>;
  /** Relaunches a failed or closed chat's native thread and answers the chat the server bound. */
  readonly ensureChatReady: (botId: BotId, chatId: string) => Promise<BotChatView | null>;
  readonly scanWorkers: (scanKey: string) => Promise<void>;
  readonly takeOverThread: (worker: BotWorkerSummary) => Promise<void>;
  readonly handBackThread: (
    worker: BotWorkerSummary,
    control: BotThreadControlView,
  ) => Promise<void>;
  readonly stopWorker: (input: BotWorkerStopInput) => Promise<BotRpcResult<BotWorkerStopResult>>;
  readonly submitHandoff: (input: HandoffFormInput) => Promise<BotRpcResult<BotHandoffResultView>>;
  readonly loadCustomTemplates: () => Promise<void>;
  readonly saveCustomTemplate: (
    input: BotCustomTemplateSaveInput,
  ) => Promise<BotRpcResult<BotCustomTemplateView>>;
  readonly deleteCustomTemplate: (templateId: string) => Promise<BotRpcResult<boolean>>;
  readonly loadAutomations: (botId?: BotId) => Promise<void>;
  readonly upsertAutomation: (
    botId: BotId,
    input: Omit<BotAutomationUpsertRpcInput, "botId">,
  ) => Promise<BotRpcResult<BotAutomationView>>;
  readonly pauseAutomation: (automationId: string) => Promise<BotRpcResult<BotAutomationView>>;
  readonly resumeAutomation: (automationId: string) => Promise<BotRpcResult<BotAutomationView>>;
  readonly runAutomationNow: (automationId: string) => Promise<BotRpcResult<BotAutomationRunView>>;
  readonly deleteAutomation: (
    automationId: string,
    expectedEpoch?: number,
  ) => Promise<BotRpcResult<boolean>>;
  readonly cancelAutomationRun: (
    runId: string,
    expectedEpoch?: number,
  ) => Promise<BotRpcResult<BotAutomationRunView>>;
  readonly loadAutomationRuns: (input?: BotAutomationRunsInput) => Promise<void>;
  readonly getWebhook: (
    input: BotWebhookTargetInput,
  ) => Promise<BotRpcResult<{ readonly webhook: BotWebhookView | null }>>;
  readonly createWebhook: (
    input: BotWebhookCreateInput,
  ) => Promise<BotRpcResult<BotWebhookMutationResult>>;
  readonly rotateWebhook: (
    input: BotWebhookTargetInput,
  ) => Promise<BotRpcResult<BotWebhookMutationResult>>;
  readonly updateWebhookSignature: (
    input: BotWebhookSignatureUpdateInput,
  ) => Promise<BotRpcResult<BotWebhookMutationResult>>;
  readonly deleteWebhook: (
    input: BotWebhookTargetInput,
  ) => Promise<BotRpcResult<BotAutomationDeleteResult>>;
  readonly dismissWebhookSecret: (input: BotWebhookTargetInput) => void;
  readonly loadConnectors: (botId?: BotId) => Promise<void>;
  readonly connectConnector: (
    botId: BotId,
    input: Omit<BotConnectorConnectRpcInput, "botId">,
  ) => Promise<BotRpcResult<BotConnectorAccountView>>;
  readonly disconnectConnector: (
    platform: BotConnectorPlatform,
    accountId: string,
  ) => Promise<BotRpcResult<BotConnectorAccountView>>;
  /** Starts a Lark/Feishu QR registration on the selected environment. */
  readonly startLarkQr: (
    input: BotConnectorsLarkStartQrInput,
  ) => Promise<BotRpcResult<BotConnectorsLarkStartQrResult>>;
  readonly pollLarkQr: (
    input: BotConnectorsLarkPollQrInput,
  ) => Promise<BotRpcResult<BotConnectorsLarkPollQrResult>>;
  readonly cancelLarkQr: (
    input: BotConnectorsLarkCancelQrInput,
  ) => Promise<BotRpcResult<BotConnectorsLarkCancelQrResult>>;
  readonly setupTelegramBot: (
    input: BotConnectorsTelegramSetupInput,
  ) => Promise<BotRpcResult<BotConnectorsTelegramSetupSuccess>>;
  readonly loadFolders: () => Promise<void>;
  readonly loadHomeWriteIntents: (
    botId?: BotId,
  ) => Promise<BotRpcResult<{ readonly intents: ReadonlyArray<BotHomeWriteIntentView> }> | null>;
  readonly loadClosedHomeWriteIntents: (
    botId?: BotId,
  ) => Promise<BotRpcResult<{ readonly intents: ReadonlyArray<BotHomeWriteIntentView> }> | null>;
  readonly retryHomeWriteIntent: (input: {
    readonly botId: BotId;
    readonly intentId: string;
  }) => Promise<BotRpcResult<{ readonly intent: BotHomeWriteIntentView }>>;
  readonly abandonHomeWriteIntent: (input: {
    readonly botId: BotId;
    readonly intentId: string;
  }) => Promise<BotRpcResult<{ readonly intent: BotHomeWriteIntentView }>>;
  readonly upsertFolder: (input: {
    readonly folderId?: BotFolderId;
    readonly name: string;
    readonly position?: number;
    readonly collapsed?: boolean;
  }) => Promise<BotRpcResult<BotFolderView>>;
  readonly deleteFolder: (folderId: BotFolderId) => Promise<BotRpcResult<boolean>>;
  readonly loadProactiveSettings: (botId?: BotId) => Promise<void>;
  readonly saveProactiveSettings: (
    botId: BotId,
    input: {
      readonly lookAround?: BotProactiveLookAroundSettings;
      readonly tidyUp?: BotProactiveTidyUpSettings;
    },
  ) => Promise<BotRpcResult<BotProactiveSettingsView>>;
  readonly runProactiveNow: (
    botId: BotId,
    kind: BotProactiveKind,
  ) => Promise<BotRpcResult<BotAutomationRunView>>;
  readonly loadSuggestions: (botId?: BotId) => Promise<void>;
  readonly acceptSuggestion: (suggestionId: string) => Promise<BotSuggestionAcceptResult>;
  readonly dismissSuggestion: (suggestionId: string) => Promise<BotRpcResult<BotSuggestionView>>;
  readonly undoTidyUp: (
    botId: BotId,
    revisionId: number,
  ) => Promise<BotRpcResult<BotTidyUpUndoResult>>;
  readonly loadGroups: () => Promise<void>;
  readonly createGroup: (
    input: BotGroupsCreateRpcInput,
  ) => Promise<BotRpcResult<BotGroupCreateResultView>>;
  readonly loadGroupMembers: (groupId: string) => Promise<void>;
  readonly addGroupMember: (
    input: BotGroupMemberAddInput,
  ) => Promise<BotRpcResult<BotGroupMemberView>>;
  readonly removeGroupMember: (input: BotGroupMemberRemoveInput) => Promise<BotRpcResult<boolean>>;
  readonly loadChatHistory: (input: BotChatHistoryInput) => Promise<void>;
  readonly createGroupThread: (input: {
    readonly groupId: string;
    readonly title?: string;
  }) => Promise<BotRpcResult<BotGroupThreadView>>;
  readonly selectGroup: (groupId: string | null) => Promise<void>;
  readonly selectGroupThread: (groupId: string, threadId: string | null) => Promise<void>;
  readonly loadGroupThreads: (
    groupId: string,
    options?: { readonly cursor?: string; readonly append?: boolean },
  ) => Promise<void>;
  readonly loadGroupMessages: (
    groupId: string,
    threadId: string,
    options?: {
      readonly beforeSequence?: number;
      readonly afterSequence?: number;
      readonly limit?: number;
    },
  ) => Promise<void>;
  readonly loadOlderGroupMessages: () => Promise<void>;
  readonly pollGroupMessages: () => Promise<void>;
  readonly sendGroupMessage: (
    input: BotGroupsMessageSendRpcInput,
  ) => Promise<BotRpcResult<BotGroupRouteView>>;
  readonly stopGroupRun: (input: {
    readonly groupId: string;
    readonly threadId: string;
  }) => Promise<BotRpcResult<BotGroupRunStopView>>;
  readonly loadSwitchStatus: (botId?: BotId) => Promise<void>;
  readonly runSwitchPreflight: (input: {
    readonly botId: BotId;
    readonly targetEnvironmentId: EnvironmentId;
  }) => Promise<BotRpcResult<BotPreflightReportView>>;
  readonly moveBot: (
    botId: BotId,
    input: {
      readonly targetEnvironmentId: EnvironmentId;
      readonly expectedEpoch?: number | null | undefined;
      readonly sourceOffline?: boolean | undefined;
      readonly switchId?: string | undefined;
    },
  ) => Promise<BotRpcResult<BotSwitchMoveResultView>>;
  readonly cancelSwitch: (
    botId: BotId,
    switchId: string,
  ) => Promise<BotRpcResult<BotCoordinatorSwitchView>>;
  readonly reconfirmCoordinator: (
    botId: BotId,
    input: {
      readonly targetEnvironmentId: EnvironmentId;
      readonly expectedEpoch?: number | null | undefined;
    },
  ) => Promise<BotRpcResult<BotCoordinatorStateView>>;
  /** Replaces the bot's recorded Home with a machine this server can reach. */
  readonly rebindHomeAuthority: (input: {
    readonly botId: string;
    readonly expectedHomeMachineId: string;
    readonly homeMachineId: string;
  }) => Promise<BotRpcResult<BotHomeAuthorityRebindView>>;
  readonly createBackup: (outputDir: string) => Promise<BotRpcResult<BotBackupManifestView>>;
  readonly verifyBackup: (backupDir: string) => Promise<BotRpcResult<BotBackupVerificationView>>;
  readonly restoreBackup: (
    backupDir: string,
    confirmMaintenanceRestore: boolean,
  ) => Promise<BotRpcResult<BotBackupRestoreView>>;
  readonly planImport: (sourceDir: string) => Promise<BotRpcResult<BotImportPlanView>>;
  readonly applyImport: (
    input: BotImportApplyRpcInput,
  ) => Promise<BotRpcResult<BotImportApplyResultView>>;
  readonly setView: (view: BotsSidebarView) => void;
  readonly refreshKnownGroupChats: () => Promise<void>;
  readonly setWorkerQuery: (query: string) => void;
  readonly openCreateDialog: () => void;
  readonly closeCreateDialog: () => void;
  readonly openHandToBot: (thread: ScopedThreadRef, title: string | null) => void;
  readonly closeHandToBot: () => void;
  readonly openSettingsDrawer: (tab?: BotSettingsDrawerTab) => void;
  readonly closeSettingsDrawer: () => void;
  readonly setNotice: (notice: string | null) => void;
  readonly reportFailure: (failure: BotFailureInfo) => void;
}

export function switchSidebarView<T extends BotsUiState>(state: T, view: BotsUiState["view"]): T {
  if (state.view === view) return state;
  return { ...state, view };
}

let botRpcInvokerFactoryForTest: ((environmentId: EnvironmentId) => BotRpcInvoker) | null = null;

export function setBotRpcInvokerFactoryForTest(
  factory: ((environmentId: EnvironmentId) => BotRpcInvoker) | null,
): void {
  botRpcInvokerFactoryForTest = factory;
}

/** Resolves the invoker panels use, honoring the test factory without affecting direct default construction. */
export const resolveBotRpcInvoker = (environmentId: EnvironmentId): BotRpcInvoker =>
  botRpcInvokerFactoryForTest?.(environmentId) ?? makeDefaultBotRpcInvoker(environmentId);

const defaultInvokerFor = resolveBotRpcInvoker;

type BotOfferChangeListener = (
  environmentId: EnvironmentId,
  changes: ReadonlyArray<BotResourceChangeView>,
) => void;
const botOfferChangeListeners = new Set<BotOfferChangeListener>();

/** Platform offer adapters subscribe here to receive applied `bot_offer` change rows. */
export function subscribeBotOfferChanges(listener: BotOfferChangeListener): () => void {
  botOfferChangeListeners.add(listener);
  return () => {
    botOfferChangeListeners.delete(listener);
  };
}

const noEnvironmentFailure = (): { readonly ok: false; readonly error: BotFailureInfo } => ({
  ok: false,
  error: { kind: "unavailable", message: mSource(msg("No environment is selected.")) },
});

const BOT_THREAD_BINDINGS_STORAGE_KEY = "t3code:bot-thread-bindings:v1";
const botThreadBindingsStorage = resolveStorage(
  typeof window !== "undefined" ? window.localStorage : undefined,
);
configureKnownBotThreadStorage({
  getItem: (key) => {
    const value = botThreadBindingsStorage.getItem(key);
    return typeof value === "string" ? value : null;
  },
  setItem: (key, value) => {
    void botThreadBindingsStorage.setItem(key, value);
  },
  removeItem: (key) => {
    void botThreadBindingsStorage.removeItem(key);
  },
});

function parseBotThreadBindings(raw: unknown): Record<string, BotThreadBinding> {
  if (raw === null || typeof raw !== "object") return {};
  const result: Record<string, BotThreadBinding> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null || typeof value !== "object") continue;
    const entry = value as Partial<Record<keyof BotThreadBinding, unknown>>;
    if (
      typeof entry.environmentId !== "string" ||
      typeof entry.threadId !== "string" ||
      typeof entry.botId !== "string" ||
      typeof entry.chatId !== "string" ||
      typeof entry.chatKind !== "string"
    ) {
      continue;
    }
    result[key] = {
      environmentId: entry.environmentId as EnvironmentId,
      threadId: entry.threadId as ThreadId,
      botId: entry.botId as BotId,
      chatId: entry.chatId,
      chatKind: entry.chatKind as BotChatView["kind"],
      title: typeof entry.title === "string" ? entry.title : null,
      ...(typeof entry.homeEnvironmentId === "string"
        ? { homeEnvironmentId: entry.homeEnvironmentId as EnvironmentId }
        : {}),
    };
  }
  return result;
}

function loadPersistedBotThreadBindings(): Record<string, BotThreadBinding> {
  try {
    const raw = botThreadBindingsStorage.getItem(BOT_THREAD_BINDINGS_STORAGE_KEY);
    if (typeof raw !== "string") return {};
    return parseBotThreadBindings(JSON.parse(raw));
  } catch {
    return {};
  }
}

function persistBotThreadBindings(bindings: Readonly<Record<string, BotThreadBinding>>): void {
  try {
    botThreadBindingsStorage.setItem(BOT_THREAD_BINDINGS_STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    // Persisting a recognition cache must never break navigation.
  }
}

for (const binding of Object.values(loadPersistedBotThreadBindings())) {
  if (binding.chatKind !== "home" && binding.chatKind !== "side") continue;
  rememberKnownBotChat({
    homeEnvironmentId: String(binding.homeEnvironmentId ?? binding.environmentId),
    botId: String(binding.botId),
    chat: {
      chatId: binding.chatId,
      kind: binding.chatKind,
      environmentId: String(binding.environmentId),
      threadId: String(binding.threadId),
    },
  });
}

let changesSyncRef: BotChangesSync | null = null;
let botChangesSyncRetainers = 0;
let stopBotChangesSyncRetaining: (() => void) | null = null;
let aggregatedRequestSeq = 0;
const resolvedBotThreadKeys = new Set<string>();
const pendingBotThreadResolutions = new Map<string, Promise<boolean>>();

export const useBotsStore = create<BotsStore>()((set, get, store) => {
  const environmentGuard = createBotEnvironmentController();
  const webhookMutationVersions = new Map<string, number>();
  store.subscribe((next, prev) => {
    const envChanged = next.controller.environmentId !== prev.controller.environmentId;
    if (envChanged && environmentGuard.state().environmentId !== next.controller.environmentId) {
      environmentGuard.selectEnvironment(next.controller.environmentId);
    }
    if (
      (envChanged || next.controller.selectedBotId !== prev.controller.selectedBotId) &&
      environmentGuard.state().selectedBotId !== next.controller.selectedBotId
    ) {
      environmentGuard.selectBot(next.controller.selectedBotId);
    }
  });
  const idempotency = createBotIdempotencyRegistry();
  let changesSync: BotChangesSync | null = null;
  /** Group sends already in flight, so a retried click joins the first one instead of duplicating. */
  interface InFlightGroupSend {
    promise: Promise<BotRpcResult<BotGroupRouteView>>;
    token: BotRequestToken;
    selectedBotId: BotId | null;
    selectionSeq: number;
  }
  const groupSends = new Map<string, InFlightGroupSend>();
  interface LarkQrSessionScope {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
    cancelled: boolean;
  }
  const larkQrSessionScopes = new Map<string, LarkQrSessionScope>();

  const supportsBotsEnvironment = (environmentId: EnvironmentId): boolean => {
    const capable = get().botCapableEnvironmentIds;
    return capable !== null && capable.some((id) => String(id) === String(environmentId));
  };

  const refreshKnownGroupChatsForEnvironment = async (
    environmentId: EnvironmentId,
    botIds: ReadonlyArray<BotId | string>,
  ): Promise<void> => {
    const uniqueBotIds = [...new Set(botIds.map(String).filter((id) => id.length > 0))];
    if (uniqueBotIds.length === 0 || !supportsBotsEnvironment(environmentId)) return;
    const invoker = defaultInvokerFor(environmentId);
    await Promise.allSettled(
      uniqueBotIds.map(async (botId) => {
        const result = await invoker.chatsList({ botId: botId as BotId, kind: "group" });
        if (!result.ok) return;
        observeKnownBotGroupChats({
          homeEnvironmentId: String(environmentId),
          botId,
          chats: result.value.chats.map((chat) => ({
            chatId: chat.chatId,
            kind: chat.kind,
            environmentId: chat.environmentId ?? null,
            threadId: chat.threadId ?? null,
          })),
        });
      }),
    );
  };

  const refreshKnownGroupChats = async (): Promise<void> => {
    const machines = get().machines.filter(
      (machine) => machine.connected && supportsBotsEnvironment(machine.environmentId),
    );
    await Promise.allSettled(
      machines.map(async (machine) => {
        const environmentKey = String(machine.environmentId);
        const aggregationBotIds = get()
          .aggregatedBots.filter((entry) => String(entry.environmentId) === environmentKey)
          .map((entry) => entry.bot.id);
        const activeBotIds =
          get().controller.environmentId === machine.environmentId
            ? get().controller.shell.bots.map((bot) => bot.id)
            : [];
        const botIds = aggregationBotIds.length > 0 ? aggregationBotIds : activeBotIds;
        await refreshKnownGroupChatsForEnvironment(machine.environmentId, botIds);
      }),
    );
  };

  const unsupportedBotsFailure = (): { readonly ok: false; readonly error: BotFailureInfo } => ({
    ok: false,
    error: {
      kind: "disabled",
      message: mSource(msg("Bots are unavailable on this environment.")),
    },
  });

  const cancelLarkQrRemote = (environmentId: EnvironmentId, sessionId: string): void => {
    void defaultInvokerFor(environmentId)
      .connectorsLarkCancelQr({ sessionId })
      .catch(() => undefined);
  };

  const cancelLarkQrSessionsWhere = (
    shouldCancel: (scope: LarkQrSessionScope) => boolean,
  ): void => {
    for (const [sessionId, scope] of larkQrSessionScopes) {
      if (scope.cancelled || !shouldCancel(scope)) continue;
      scope.cancelled = true;
      cancelLarkQrRemote(scope.environmentId, sessionId);
    }
  };

  /** Switches the active environment without touching the cross-machine Bot cache. */
  const switchActiveEnvironment = (environmentId: EnvironmentId): void => {
    cancelLarkQrSessionsWhere(() => true);
    environmentGuard.selectEnvironment(environmentId);
    readRequests.clear();
    resolvedBotThreadKeys.clear();
    pendingBotThreadResolutions.clear();
    changesSync?.resetCursor();
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "environment-selected",
        environmentId,
      }),
      environmentId,
    }));
  };

  const syncActiveEnvIntoAggregated = (
    environmentId: EnvironmentId,
    bots: ReadonlyArray<BotSummary>,
  ): void => {
    set((state) => {
      const machine = state.machines.find(
        (candidate) => String(candidate.environmentId) === String(environmentId),
      );
      const existing = state.aggregatedBots.find(
        (entry) => String(entry.environmentId) === String(environmentId),
      );
      const machineLabel = machine?.label ?? existing?.machineLabel ?? "";
      const connected = machine?.connected ?? existing?.connected ?? true;
      const freshEntries: AggregatedBotEntry[] = bots.map((bot) => ({
        environmentId,
        machineLabel,
        connected,
        bot,
      }));
      const others = state.aggregatedBots.filter(
        (entry) => String(entry.environmentId) !== String(environmentId),
      );
      return {
        aggregatedBots: aggregateBotsAcrossEnvironments([...others, ...freshEntries]),
      };
    });
  };

  const updateAggregatedBot = (environmentId: EnvironmentId, bot: BotRecord): void => {
    set((state) => {
      const environmentKey = String(environmentId);
      const existing = state.aggregatedBots.find(
        (entry) =>
          String(entry.environmentId) === environmentKey &&
          String(entry.bot.id) === String(bot.botId),
      );
      if (existing === undefined) return state;
      const summary = botSummaryFromRecord(bot, {
        needsYou: existing.bot.needsYou,
        working: existing.bot.working,
      });
      const updated = state.aggregatedBots.map((entry) =>
        String(entry.environmentId) === environmentKey && String(entry.bot.id) === String(bot.botId)
          ? { ...entry, bot: summary }
          : entry,
      );
      return { aggregatedBots: aggregateBotsAcrossEnvironments(updated) };
    });
  };

  const removeAggregatedBot = (environmentId: EnvironmentId, botId: BotId): void => {
    set((state) => {
      const environmentKey = String(environmentId);
      const filtered = state.aggregatedBots.filter(
        (entry) =>
          !(
            String(entry.environmentId) === environmentKey && String(entry.bot.id) === String(botId)
          ),
      );
      if (filtered.length === state.aggregatedBots.length) return state;
      return { aggregatedBots: aggregateBotsAcrossEnvironments(filtered) };
    });
  };

  const beginRequest = (
    environmentId: EnvironmentId,
    resourceKey?: string,
    botId?: BotId,
  ): BotRequestToken => {
    // The guard follows whatever environment and Bot the view is on, however they were chosen;
    // each entry bumps the epoch so a token minted before a switch can never land afterwards.
    if (environmentGuard.state().environmentId !== environmentId) {
      environmentGuard.selectEnvironment(environmentId);
    }
    if (botId !== undefined && environmentGuard.state().selectedBotId !== botId) {
      environmentGuard.selectBot(botId);
    }
    return environmentGuard.beginRequest({
      environmentId,
      ...(resourceKey === undefined ? {} : { resourceKey }),
      ...(botId === undefined ? {} : { botId }),
    });
  };

  /** Whether this answer still describes what the user is looking at. */
  const canApply = (token: BotRequestToken): boolean => environmentGuard.canApplyResult(token);

  const webhookRequestCurrent = (
    environmentId: EnvironmentId,
    selectedBotId: BotId | null,
    generation: number,
    environmentGeneration: number,
    token: BotRequestToken,
  ): boolean =>
    generation === connectionGeneration &&
    environmentGeneration === getEnvironmentConnectionGeneration(environmentId) &&
    canApply(token) &&
    get().controller.environmentId === environmentId &&
    get().controller.selectedBotId === selectedBotId;

  const webhookMutationCurrent = (
    environmentId: EnvironmentId,
    selectedBotId: BotId | null,
    generation: number,
    environmentGeneration: number,
    scopeToken: BotRequestToken,
    mutation: { readonly key: string; readonly version: number },
  ): boolean =>
    generation === connectionGeneration &&
    environmentGeneration === getEnvironmentConnectionGeneration(environmentId) &&
    canApply(scopeToken) &&
    webhookMutationVersions.get(mutation.key) === mutation.version &&
    get().controller.environmentId === environmentId &&
    get().controller.selectedBotId === selectedBotId;

  const bumpWebhookMutationVersion = (
    environmentId: EnvironmentId,
    botId: BotId | string,
    automationId: string,
  ): { readonly key: string; readonly version: number } => {
    const key = JSON.stringify([String(environmentId), String(botId), automationId]);
    const version = (webhookMutationVersions.get(key) ?? 0) + 1;
    webhookMutationVersions.set(key, version);
    return { key, version };
  };

  const beginWebhookMutation = (
    environmentId: EnvironmentId,
    selectedBotId: BotId | null,
    botId: BotId,
    automationId: string,
  ): { readonly current: () => boolean } => {
    const generation = connectionGeneration;
    const environmentGeneration = getEnvironmentConnectionGeneration(environmentId);
    const scopeToken = beginRequest(environmentId, undefined, selectedBotId ?? undefined);
    beginRequest(
      environmentId,
      botWebhookResourceKey(botId, automationId),
      selectedBotId ?? undefined,
    );
    const mutation = bumpWebhookMutationVersion(environmentId, botId, automationId);
    return {
      current: () =>
        webhookMutationCurrent(
          environmentId,
          selectedBotId,
          generation,
          environmentGeneration,
          scopeToken,
          mutation,
        ),
    };
  };

  const markFailure = (failure: BotFailureInfo, environmentId?: EnvironmentId): void => {
    const target = environmentId ?? get().controller.environmentId;
    if (target === null) return;
    if (get().controller.environmentId !== target) return;
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "load-failed",
        environmentId: target,
        failure,
      }),
    }));
  };

  const reportActionFailure = (failure: BotFailureInfo): void => {
    if (failure.kind === "disabled") markFailure(failure);
    else set((state) => ({ controller: { ...state.controller, notice: failure.message } }));
  };

  const legacySummaries = async (
    environmentId: EnvironmentId,
    invoker: BotRpcInvoker,
  ): Promise<BotRpcResult<BotSummariesListResultView>> => {
    const listResult = await invoker.list();
    if (!listResult.ok) return listResult;
    const entries = await Promise.all(
      listResult.value.bots.map(async (bot) => ({
        bot,
        result: await dedupeRead(environmentId, botQueryKeys.now(bot.botId), () =>
          invoker.nowGet(bot.botId),
        ),
      })),
    );
    const summaries: Array<{ readonly bot: BotRecord; readonly now: BotNowView }> = [];
    for (const entry of entries) {
      if (!entry.result.ok) return entry.result;
      summaries.push({ bot: entry.bot, now: entry.result.value });
    }
    return { ok: true, value: { summaries } };
  };

  const fetchSummaries = (
    environmentId: EnvironmentId,
    invoker: BotRpcInvoker,
  ): Promise<BotRpcResult<BotSummariesListResultView>> =>
    dedupeRead(environmentId, botQueryKeys.list(), () => {
      const summariesList = invoker.summariesList;
      return summariesList === undefined
        ? legacySummaries(environmentId, invoker)
        : summariesList({});
    });

  const loadAggregatedBotsImpl = async (): Promise<void> => {
    const targetMachines = get().machines.filter(
      (machine) => machine.connected && supportsBotsEnvironment(machine.environmentId),
    );
    const requestSeq = ++aggregatedRequestSeq;
    if (targetMachines.length === 0) {
      const capable = get().botCapableEnvironmentIds;
      const machineById = new Map(
        get().machines.map((machine) => [String(machine.environmentId), machine] as const),
      );
      const preserved = get().aggregatedBots.flatMap((entry) => {
        const key = String(entry.environmentId);
        if (capable !== null && !capable.some((id) => String(id) === key)) return [];
        const machine = machineById.get(key);
        if (machine === undefined) return [entry];
        return [{ ...entry, machineLabel: machine.label, connected: machine.connected }];
      });
      set({
        aggregatedBots: aggregateBotsAcrossEnvironments(preserved),
        aggregatedLoading: false,
      });
      return;
    }
    set({ aggregatedLoading: true });
    const settled = await Promise.allSettled(
      targetMachines.map(async (machine) => ({
        machine,
        result: await fetchSummaries(
          machine.environmentId,
          defaultInvokerFor(machine.environmentId),
        ),
      })),
    );
    if (requestSeq !== aggregatedRequestSeq) return;
    const capable = get().botCapableEnvironmentIds;
    const isCapable = (environmentId: string): boolean =>
      capable === null || capable.some((id) => String(id) === environmentId);
    const machineById = new Map(
      get().machines.map((machine) => [String(machine.environmentId), machine] as const),
    );
    const successfulEnvironmentIds = new Set<string>();
    const successfulBotIdsByEnvironment = new Map<string, Array<BotId>>();
    const nextEntries: AggregatedBotEntry[] = [];
    for (const outcome of settled) {
      if (outcome.status !== "fulfilled") continue;
      const { machine, result } = outcome.value;
      if (!result.ok) continue;
      if (!isCapable(String(machine.environmentId))) continue;
      successfulEnvironmentIds.add(String(machine.environmentId));
      const botIds = result.value.summaries.map((summary) => summary.bot.botId);
      successfulBotIdsByEnvironment.set(String(machine.environmentId), botIds);
      reconcileKnownBotIds(
        String(machine.environmentId),
        botIds.map((id) => String(id)),
      );
      for (const summary of result.value.summaries) {
        nextEntries.push({
          environmentId: machine.environmentId,
          machineLabel: machine.label,
          connected: machine.connected,
          bot: botSummaryFromRecord(summary.bot, summary.now),
        });
      }
    }
    for (const [environmentKey, botIds] of successfulBotIdsByEnvironment) {
      const machine = targetMachines.find(
        (candidate) => String(candidate.environmentId) === environmentKey,
      );
      if (machine !== undefined) {
        void refreshKnownGroupChatsForEnvironment(machine.environmentId, botIds);
      }
    }
    const preserved = get().aggregatedBots.flatMap((entry) => {
      const key = String(entry.environmentId);
      if (successfulEnvironmentIds.has(key)) return [];
      if (!isCapable(key)) return [];
      const machine = machineById.get(key);
      if (machine === undefined) return [entry];
      return [{ ...entry, machineLabel: machine.label, connected: machine.connected }];
    });
    set({
      aggregatedBots: aggregateBotsAcrossEnvironments([...preserved, ...nextEntries]),
      aggregatedLoading: false,
    });
  };

  const loadCurrent = async (): Promise<void> => {
    const environmentId = get().controller.environmentId;
    if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
    const generation = connectionGeneration;
    const environmentGeneration = getEnvironmentConnectionGeneration(environmentId);
    const invoker = defaultInvokerFor(environmentId);
    const token = beginRequest(environmentId, "bots.list");
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "load-started",
        environmentId,
      }),
    }));
    const results = await Promise.all([
      fetchSummaries(environmentId, invoker),
      dedupeRead(environmentId, botQueryKeys.templates(), () => invoker.templatesList()),
    ]).catch((error: unknown) => {
      if (
        generation !== connectionGeneration ||
        environmentGeneration !== getEnvironmentConnectionGeneration(environmentId) ||
        !canApply(token)
      ) {
        return null;
      }
      markFailure(
        {
          kind: "unavailable",
          message: error instanceof Error ? error.message : String(error),
        },
        environmentId,
      );
      return null;
    });
    if (
      results === null ||
      generation !== connectionGeneration ||
      environmentGeneration !== getEnvironmentConnectionGeneration(environmentId)
    ) {
      return;
    }
    const [summariesResult, templatesResult] = results;
    if (!canApply(token)) return;
    if (!summariesResult.ok) {
      markFailure(summariesResult.error, environmentId);
      return;
    }
    reconcileKnownBotIds(
      String(environmentId),
      summariesResult.value.summaries.map((entry) => String(entry.bot.botId)),
    );
    void refreshKnownGroupChatsForEnvironment(
      environmentId,
      summariesResult.value.summaries.map((entry) => entry.bot.botId),
    );
    if (!templatesResult.ok) {
      markFailure(templatesResult.error, environmentId);
      return;
    }
    const botRecords = summariesResult.value.summaries.map((entry) => entry.bot);
    const nowByBotId: Record<string, BotNowView> = {};
    for (const entry of summariesResult.value.summaries) {
      nowByBotId[entry.bot.botId] = entry.now;
    }
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "load-succeeded",
        environmentId,
        botRecords,
        templates: templatesResult.value.templates,
        nowByBotId,
      }),
    }));
    syncActiveEnvIntoAggregated(environmentId, get().controller.shell.bots);
  };

  const refreshSummariesQuiet = async (environmentId: EnvironmentId): Promise<void> => {
    if (get().controller.environmentId !== environmentId) return;
    const expectedConnGen = getEnvironmentConnectionGeneration(environmentId);
    const token = beginRequest(environmentId, "bots.summaries");
    const result = await fetchSummaries(environmentId, defaultInvokerFor(environmentId));
    const isResponseCurrent = (): boolean =>
      getEnvironmentConnectionGeneration(environmentId) === expectedConnGen &&
      get().isBotRequestTokenCurrent(token);
    if (!result.ok) {
      if (!isResponseCurrent()) return;
      if (result.error.kind === "disabled") markFailure(result.error, environmentId);
      return;
    }
    if (!isResponseCurrent()) return;
    if (get().controller.environmentId !== environmentId) return;
    reconcileKnownBotIds(
      String(environmentId),
      result.value.summaries.map((entry) => String(entry.bot.botId)),
    );
    void refreshKnownGroupChatsForEnvironment(
      environmentId,
      result.value.summaries.map((entry) => entry.bot.botId),
    );
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "summaries-loaded",
        environmentId,
        summaries: result.value.summaries,
      }),
    }));
    syncActiveEnvIntoAggregated(environmentId, get().controller.shell.bots);
  };

  const mergeThreadBindings = (bindings: Readonly<Record<string, BotThreadBinding>>): void => {
    if (Object.keys(bindings).length === 0) return;
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "thread-bindings-merged",
        bindings,
      }),
    }));
  };

  /**
   * One `bots.workspace.get` per selection: the Bot, its home and side chats, items with their
   * comments, waits, automations, connectors and switch state arrive in a single round trip.
   */
  const loadWorkspaceFor = async (
    botId: BotId,
    options: { readonly fresh?: boolean; readonly retried?: boolean } = {},
  ): Promise<boolean> => {
    const environmentId = get().controller.environmentId;
    if (environmentId === null || !supportsBotsEnvironment(environmentId)) return false;
    const invoker = defaultInvokerFor(environmentId);
    const token = beginRequest(environmentId, `bots.workspace:${botId}`, botId);
    const run = () => invoker.workspaceGet({ botId });
    // Post-change reloads bypass dedupe so an older in-flight snapshot page cannot satisfy them.
    const result =
      options.fresh === true
        ? await run()
        : await dedupeRead(environmentId, botQueryKeys.detail(botId), run);
    if (!canApply(token)) return false;
    if (!result.ok) {
      reportActionFailure(result.error);
      return false;
    }
    const watermark = Math.max(environmentGuard.latestSeq(), changesSync?.getCursor() ?? 0);
    if (result.value.changeSeq < watermark && options.retried !== true) {
      // The snapshot predates a change already applied/polled: discard it and fetch a fresh one.
      return loadWorkspaceFor(botId, { fresh: true, retried: true });
    }
    environmentGuard.observeSnapshotSeq(result.value.changeSeq);
    changesSync?.observeSnapshotSeq(result.value.changeSeq);
    environmentGuard.markApplied(token);
    observeKnownChatsForBot(environmentId, botId, [result.value.homeChat, ...result.value.chats]);
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "workspace-loaded",
        snapshot: result.value,
      }),
    }));
    syncActiveEnvIntoAggregated(environmentId, get().controller.shell.bots);
    return true;
  };

  const loadGroupsData = async (): Promise<void> => {
    const environmentId = get().controller.environmentId;
    if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
    const token = beginRequest(environmentId, "bots.groups");
    const result = await dedupeRead(environmentId, botQueryKeys.groups(), () =>
      defaultInvokerFor(environmentId).groupsList(),
    );
    if (!canApply(token)) return;
    if (!result.ok) {
      reportActionFailure(result.error);
      return;
    }
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "groups-loaded",
        groups: result.value.groups,
      }),
    }));
  };

  const loadFoldersData = async (): Promise<void> => {
    const environmentId = get().controller.environmentId;
    if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
    const token = beginRequest(environmentId, "bots.folders");
    const result = await dedupeRead(environmentId, ["folders"], () =>
      defaultInvokerFor(environmentId).foldersList(),
    );
    if (!canApply(token)) return;
    if (!result.ok) {
      reportActionFailure(result.error);
      return;
    }
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "folders-loaded",
        folders: result.value.folders,
      }),
    }));
  };

  const createBotWithTransport = async (
    current: BotsStore,
    input: BotCreateFormInput,
  ): Promise<BotRpcResult<BotCreateResultView>> => {
    const requestedMachine = input.defaultMachine?.trim() ?? "";
    const targetMachine =
      requestedMachine.length === 0
        ? undefined
        : current.machines.find(
            (machine) =>
              machine.connected &&
              String(machine.environmentId) === requestedMachine &&
              supportsBotsEnvironment(machine.environmentId),
          );
    const currentEnvironmentId = current.controller.environmentId;
    const routedEnvironmentId =
      targetMachine !== undefined &&
      (currentEnvironmentId === null ||
        String(targetMachine.environmentId) !== String(currentEnvironmentId))
        ? targetMachine.environmentId
        : null;
    const environmentId = routedEnvironmentId ?? currentEnvironmentId;
    if (environmentId === null) {
      return {
        ok: false,
        error: { kind: "unavailable", message: mSource(msg("No environment is selected.")) },
      };
    }
    const switchedEnvironment = routedEnvironmentId !== null;
    if (switchedEnvironment) switchActiveEnvironment(environmentId);
    const token = beginRequest(environmentId);
    const invoker = defaultInvokerFor(environmentId);
    const timeZone = input.timeZone?.trim() || defaultAutomationTimeZone();
    const purpose = (input.purpose ?? input.goal ?? "").trim();
    const mascot = input.mascot?.trim();
    // One key per create intent: a retried submit replays the same Bot instead of minting a second.
    const intentKey =
      input.clientRequestId?.trim() || `${input.name ?? ""}|${input.templateId ?? ""}`;
    const clientRequestId = idempotency.clientRequestIdFor("bots.create", intentKey);
    const draft = buildBotCreateDraft({
      name: input.name,
      templateId: input.templateId,
      defaultMachine: input.defaultMachine,
      ...(mascot === undefined || mascot.length === 0 ? {} : { mascot }),
      ...(input.projectIds === undefined ? {} : { projectIds: input.projectIds }),
      clientRequestId,
    });
    // A blank Bot seeds its SOUL.md from the purpose; a template keeps its own soul.
    const soulContent =
      draft.templateId === null ? botSoulSeed({ existing: null, goal: purpose }) : null;
    const modelSelection = input.modelSelection ?? null;
    const result = await invoker.create({
      ...(draft.name === null ? {} : { name: draft.name }),
      ...(draft.templateId === null ? {} : { templateId: draft.templateId }),
      ...(draft.defaultMachine === null ? {} : { defaultMachine: draft.defaultMachine }),
      ...(draft.mascot === null ? {} : { mascot: draft.mascot }),
      timeZone,
      ...(purpose.length === 0 ? {} : { goal: purpose }),
      ...(soulContent === null ? {} : { soulContent }),
      ...(modelSelection === null ? {} : { modelSelection }),
      clientRequestId: draft.clientRequestId,
      ...(draft.projectIds.length === 0 ? {} : { projectIds: draft.projectIds }),
    });
    if (!result.ok) {
      if (result.error.kind === "disabled") markFailure(result.error, environmentId);
      if (switchedEnvironment && result.error.kind !== "disabled") void loadCurrent();
      return result;
    }
    idempotency.acknowledge("bots.create", intentKey);
    rememberKnownChatForBot(environmentId, result.value.bot.botId, result.value.homeChat);
    if (canApply(token)) {
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "bot-created",
          bot: result.value.bot,
          homeChat: result.value.homeChat,
        }),
      }));
      syncActiveEnvIntoAggregated(environmentId, get().controller.shell.bots);
      if (switchedEnvironment) void loadCurrent();
    }
    return result;
  };

  const submitHandoffWithTransport = async (
    current: BotsStore,
    input: HandoffFormInput,
  ): Promise<BotRpcResult<BotHandoffResultView>> => {
    const environmentId = current.controller.environmentId;
    if (environmentId === null) return noEnvironmentFailure();
    const sourceThread = input.sourceThread;
    if (sourceThread === null) {
      return {
        ok: false,
        error: {
          kind: "validation",
          message: mSource(msg("Select an active thread to hand off.")),
        },
      };
    }
    const invoker = defaultInvokerFor(environmentId);
    const goal = input.goal.trim();
    const targetChatId = input.targetChatId?.trim();
    const result = await invoker.handoffThread({
      clientRequestId: input.clientRequestId,
      botId: input.botId,
      environmentId: sourceThread.environmentId,
      threadId: sourceThread.threadId,
      ...(goal.length > 0 ? { goal } : {}),
      ...(targetChatId === undefined || targetChatId.length === 0 ? {} : { targetChatId }),
    });
    if (!result.ok) {
      reportActionFailure(result.error);
      return result;
    }
    const [controlResult] = await Promise.all([
      invoker.threadControlGet(sourceThread.environmentId, sourceThread.threadId),
      get().controller.selectedBotId === result.value.botId
        ? loadWorkspaceFor(result.value.botId, { fresh: true })
        : Promise.resolve(),
    ]);
    if (controlResult.ok) {
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "thread-control-updated",
          control: controlResult.value,
        }),
      }));
    }
    set((state) => ({
      controller: {
        ...state.controller,
        notice: result.value.replayed
          ? mSource(msg`Handoff completed (idempotent replay).`)
          : mSource(msg`Thread handed off to the Bot.`),
      },
    }));
    return result;
  };

  const scanWorkersWithTransport = async (scanKey: string): Promise<void> => {
    const current = get();
    const environmentId = current.controller.environmentId;
    if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
    const token = beginRequest(environmentId, "bots.workers");
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "worker-scan-started",
        scanKey,
      }),
    }));
    const invoker = defaultInvokerFor(environmentId);
    const scanThreads = getWorkerScanThreads();
    const directWorkersPromise = invoker.workersList({});
    const controls: BotThreadControlView[] = [];
    const failures: BotFailureInfo[] = [];
    for (let index = 0; index < scanThreads.length; index += 4) {
      const batch = scanThreads.slice(index, index + 4);
      const results = await Promise.all(
        batch.map(async (thread) => ({
          thread,
          result: await invoker.threadControlGet(thread.environmentId, thread.id),
        })),
      );
      for (const { result } of results) {
        if (result.ok) controls.push(result.value);
        else if (result.error.kind === "disabled") failures.push(result.error);
      }
      if (failures.length > 0) break;
    }
    const directWorkersResult = await directWorkersPromise;
    if (!directWorkersResult.ok && directWorkersResult.error.kind === "disabled") {
      failures.push(directWorkersResult.error);
    }
    const directWorkers = directWorkersResult.ok ? directWorkersResult.value.workers : [];
    const workerError =
      !directWorkersResult.ok && directWorkersResult.error.kind !== "disabled"
        ? directWorkersResult.error.message
        : null;
    if (!canApply(token)) return;
    set((state) => {
      if (state.controller.workerScanKey !== scanKey) return state;
      if (failures.length > 0) {
        return {
          controller: reduceBotsControllerState(state.controller, {
            type: "worker-scan-failed",
            scanKey,
            failure: failures[0]!,
          }),
        };
      }
      const merged = mergeWorkersWithThreadScan(directWorkers, controls, scanThreads);
      const workerIds: Record<string, string> = {};
      for (const view of directWorkers) {
        if (!hasBotThreadId(view.workerThreadId)) continue;
        workerIds[`${view.workerEnvironmentId}:${view.workerThreadId}`] = view.workerId;
      }
      return {
        controller: reduceBotsControllerState(state.controller, {
          type: "workers-loaded",
          workers: merged.workers,
          controls: merged.controls,
          runs: merged.runs,
          workerIds,
          scanKey,
          ...(workerError === null ? {} : { workerError }),
        }),
      };
    });
  };

  const openBotHomeThreadImpl = async (botId: BotId): Promise<BotOpenHomeResult> => {
    const environmentId = get().controller.environmentId;
    if (environmentId === null) {
      return {
        kind: "error",
        message: mSource(msg("No environment is selected.")),
      };
    }
    const isCurrent = (): boolean => {
      const controller = get().controller;
      return controller.environmentId === environmentId && controller.selectedBotId === botId;
    };
    const current = get().controller;
    if (
      current.selectedBotId !== botId ||
      current.selectedBot === null ||
      (current.selectedHomeChat === null &&
        Object.values(current.threadBindings).every(
          (binding) =>
            binding.botId !== botId ||
            binding.chatKind !== "home" ||
            !botThreadBindingBelongsToHome(binding, environmentId),
        ))
    ) {
      await get().selectBot(botId);
      if (!isCurrent()) return { kind: "superseded" };
    }
    const loaded = get().controller;
    if (loaded.environmentId !== environmentId || loaded.selectedBotId !== botId) {
      return { kind: "superseded" };
    }
    let homeChat = loaded.selectedHomeChat;
    if (homeChat === null) {
      const binding = Object.values(loaded.threadBindings).find(
        (entry) =>
          entry.botId === botId &&
          entry.chatKind === "home" &&
          botThreadBindingBelongsToHome(entry, environmentId),
      );
      if (binding !== undefined) {
        set((state) => ({ ui: { ...state.ui, preparingBotId: null, workspaceOpen: false } }));
        return {
          kind: "ready",
          threadRef: { environmentId: binding.environmentId, threadId: binding.threadId },
        };
      }
      homeChat = await get().openHomeChat(botId);
      if (!isCurrent()) return { kind: "superseded" };
      if (homeChat === null) {
        const latest = get().controller;
        return {
          kind: "error",
          message:
            latest.error ?? latest.notice ?? mSource(msg("Could not open this Bot's home chat.")),
        };
      }
    }
    let readyRef = botChatThreadRef(homeChat);
    let ensureFailed = false;
    if (readyRef === null && homeChat.status === "open") {
      const ensured = await get().ensureChatReady(botId, homeChat.chatId);
      if (!isCurrent()) return { kind: "superseded" };
      if (ensured !== null) {
        homeChat = ensured;
        readyRef = botChatThreadRef(ensured);
      } else {
        ensureFailed = true;
      }
    }
    if (!isCurrent()) return { kind: "superseded" };
    if (readyRef !== null) {
      set((state) => ({ ui: { ...state.ui, preparingBotId: null, workspaceOpen: false } }));
      return { kind: "ready", threadRef: readyRef };
    }
    if (ensureFailed) {
      const latest = get().controller;
      return {
        kind: "error",
        message:
          latest.error ?? latest.notice ?? mSource(msg("Could not prepare this Bot's chat.")),
      };
    }
    const chatId = homeChat?.chatId ?? null;
    set((state) => ({ ui: { ...state.ui, preparingBotId: botId, workspaceOpen: false } }));
    return { kind: "preparing", botId, chatId };
  };

  const resolveBotThreadImpl = async (ref: ScopedThreadRef): Promise<boolean> => {
    const key = botThreadBindingKey(ref);
    if (get().controller.threadBindings[key] !== undefined) return true;
    if (resolvedBotThreadKeys.has(key)) return false;
    const pending = pendingBotThreadResolutions.get(key);
    if (pending !== undefined) return pending;
    const environmentId = get().controller.environmentId;
    if (environmentId === null) {
      return false;
    }
    const promise = (async () => {
      const invoker = defaultInvokerFor(environmentId);
      if (invoker.botThreadResolve !== undefined) {
        const resolved = await invoker.botThreadResolve({ threadId: ref.threadId });
        if (get().controller.environmentId !== environmentId) return false;
        if (!resolved.ok) return false;
        const match = resolved.value.match;
        if (match === null) {
          resolvedBotThreadKeys.add(key);
          return false;
        }
        rememberKnownChatForBot(environmentId, match.botId, {
          chatId: match.chatId,
          kind: match.kind,
          environmentId: ref.environmentId,
          threadId: ref.threadId,
        });
        mergeThreadBindings({
          [key]: {
            environmentId: ref.environmentId,
            threadId: ref.threadId,
            botId: match.botId,
            chatId: match.chatId,
            chatKind: match.kind as BotChatView["kind"],
            title: null,
            homeEnvironmentId: environmentId,
          },
        });
        return true;
      }
      const botIds = get().controller.botRecords.map((record) => record.botId);
      if (botIds.length === 0) return false;
      let completedAnyRead = false;
      let sawFailure = false;
      for (const botId of botIds) {
        if (get().controller.environmentId !== environmentId) return false;
        const result = await invoker.workspaceGet({ botId });
        if (!result.ok) {
          sawFailure = true;
          continue;
        }
        completedAnyRead = true;
        observeKnownChatsForBot(environmentId, botId, [
          result.value.homeChat,
          ...result.value.chats,
        ]);
        const bindings = botThreadBindingsFromChats(
          [result.value.homeChat, ...result.value.chats],
          environmentId,
        );
        mergeThreadBindings(bindings);
        if (get().controller.threadBindings[key] !== undefined) return true;
      }
      if (completedAnyRead && !sawFailure) resolvedBotThreadKeys.add(key);
      return false;
    })().finally(() => {
      pendingBotThreadResolutions.delete(key);
    });
    pendingBotThreadResolutions.set(key, promise);
    return promise;
  };

  const loadGroupThreadsImpl = async (
    groupId: string,
    options: { readonly cursor?: string; readonly append?: boolean } = {},
  ): Promise<void> => {
    const environmentId = get().controller.environmentId;
    if (environmentId === null) return;
    if (get().controller.selectedGroupId !== groupId) {
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "group-selected",
          groupId,
        }),
      }));
    }
    const invoker = defaultInvokerFor(environmentId);
    const token = beginRequest(environmentId, `bots.groups.threads:${groupId}`);
    const result = await invoker.groupsThreadsList({
      groupId,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      limit: 30,
    });
    if (!canApply(token)) return;
    if (!result.ok) {
      reportActionFailure(result.error);
      return;
    }
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "group-threads-loaded",
        groupId,
        threads: result.value.threads,
        nextCursor: result.value.nextCursor,
        append: options.append === true,
      }),
    }));
  };

  const loadGroupMessagesImpl = async (
    groupId: string,
    threadId: string,
    options: {
      readonly beforeSequence?: number;
      readonly afterSequence?: number;
      readonly limit?: number;
    } = {},
  ): Promise<boolean> => {
    const environmentId = get().controller.environmentId;
    if (environmentId === null) return false;
    if (get().controller.selectedGroupId !== groupId) {
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "group-selected",
          groupId,
        }),
      }));
    }
    if (get().controller.selectedGroupThreadId !== threadId) {
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "group-thread-selected",
          groupId,
          threadId,
        }),
      }));
    }
    const invoker = defaultInvokerFor(environmentId);
    const token = beginRequest(environmentId, `bots.groups.messages:${groupId}:${threadId}`);
    const result = await invoker.groupsMessagesList({
      groupId,
      threadId,
      ...(options.beforeSequence === undefined ? {} : { beforeSequence: options.beforeSequence }),
      ...(options.afterSequence === undefined ? {} : { afterSequence: options.afterSequence }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    });
    if (!canApply(token)) return false;
    if (!result.ok) {
      reportActionFailure(result.error);
      return false;
    }
    const mode =
      options.afterSequence !== undefined
        ? "newer"
        : options.beforeSequence !== undefined
          ? "older"
          : "replace";
    if (options.afterSequence !== undefined && result.value.messages.length > 0) {
      void get().refreshKnownGroupChats();
    }
    set((state) => ({
      controller: reduceBotsControllerState(state.controller, {
        type: "group-messages-loaded",
        groupId,
        threadId,
        messages: result.value.messages,
        hasMoreOlder: result.value.hasMoreOlder,
        hasMoreNewer: result.value.hasMoreNewer,
        nextAfterSequence: result.value.nextAfterSequence,
        latestSequence: result.value.latestSequence,
        mode,
      }),
    }));
    return true;
  };

  changesSync = createBotChangesSync({
    invoke: async (method, payload) => {
      if (method !== BOT_WS_METHODS.changesList) {
        throw new Error(`Unsupported bot changes method: ${method}`);
      }
      const environmentId = get().controller.environmentId;
      if (environmentId === null || !supportsBotsEnvironment(environmentId)) {
        throw new Error(mSource(msg("No environment is selected.")));
      }
      const result = await defaultInvokerFor(environmentId).changesList(
        payload as BotChangesListInput,
      );
      if (!result.ok) throw botChangesSyncRpcError(result.error);
      return result.value;
    },
    guard: {
      ...environmentGuard,
      applyBotChanges: (changes) => {
        const result = environmentGuard.applyBotChanges(changes);
        const environmentId = get().controller.environmentId;
        if (environmentId !== null && result.applied.length > 0) {
          for (const listener of Array.from(botOfferChangeListeners)) {
            listener(environmentId, result.applied);
          }
        }
        return result;
      },
    },
    getScope: () => ({
      environmentId: get().controller.environmentId,
      selectedBotId: get().controller.selectedBotId,
    }),
    onRelevantChanges: async (changes) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      const needsSummaryUpdate = changes.some(
        (change) =>
          change.resourceKind === "bot" ||
          change.resourceKind === "item" ||
          change.resourceKind === "wait",
      );
      if (needsSummaryUpdate) await refreshSummariesQuiet(environmentId);
      const selectedBotId = get().controller.selectedBotId;
      if (selectedBotId !== null) {
        const selected = String(selectedBotId);
        const affectsSelected = changes.some(
          (change) =>
            change.resourceKind === "bot" ||
            ((change.resourceKind === "chat" ||
              change.resourceKind === "home_file" ||
              change.resourceKind === "item" ||
              change.resourceKind === "wait") &&
              (change.botId === null || String(change.botId) === selected)),
        );
        if (affectsSelected) await loadWorkspaceFor(selectedBotId, { fresh: true });
      }
    },
    onResetRequired: async () => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      await loadCurrent();
      const selectedBotId = get().controller.selectedBotId;
      if (selectedBotId !== null) await loadWorkspaceFor(selectedBotId, { fresh: true });
    },
    onError: () => undefined,
  });
  changesSyncRef = changesSync;

  return {
    controller: {
      ...createInitialBotsControllerState(),
      threadBindings: loadPersistedBotThreadBindings(),
    },
    ui: createInitialBotsUiState(),
    environmentId: null,
    botCapableEnvironmentIds: null,
    machines: [],
    aggregatedBots: [],
    aggregatedLoading: false,
    setMachines: (machines) => set({ machines }),
    setBotCapableEnvironments: (environmentIds) => {
      const nextIds = [...environmentIds];
      cancelLarkQrSessionsWhere(
        (scope) => !nextIds.some((id) => String(id) === String(scope.environmentId)),
      );
      const currentId = get().controller.environmentId;
      const stillCapable =
        currentId === null || nextIds.some((id) => String(id) === String(currentId));
      if (!stillCapable) {
        environmentGuard.selectEnvironment(null);
        readRequests.clear();
        resolvedBotThreadKeys.clear();
        pendingBotThreadResolutions.clear();
        changesSync?.resetCursor();
      }
      set((state) => {
        const stateStillCapable =
          state.controller.environmentId === null ||
          nextIds.some((id) => String(id) === String(state.controller.environmentId));
        const unchanged =
          state.botCapableEnvironmentIds !== null &&
          state.botCapableEnvironmentIds.length === nextIds.length &&
          state.botCapableEnvironmentIds.every(
            (id, index) => String(id) === String(nextIds[index]),
          );
        if (stateStillCapable) {
          return unchanged ? state : { botCapableEnvironmentIds: nextIds };
        }
        return {
          botCapableEnvironmentIds: nextIds,
          environmentId: null,
          ui: {
            ...state.ui,
            view: "projects",
            createDialogOpen: false,
            handToBotOpen: false,
            handToBotThread: null,
            handToBotThreadTitle: null,
            workspaceOpen: false,
            preparingBotId: null,
            workspaceSection: "general",
            settingsDrawerOpen: false,
          },
          controller: reduceBotsControllerState(state.controller, {
            type: "environment-selected",
            environmentId: null,
          }),
        };
      });
    },
    setEnvironment: (environmentId) => {
      if (!supportsBotsEnvironment(environmentId)) return;
      const current = get();
      if (current.controller.environmentId === environmentId) {
        environmentGuard.selectEnvironment(environmentId);
        void loadCurrent();
        return;
      }
      cancelLarkQrSessionsWhere(() => true);
      readRequests.clear();
      resolvedBotThreadKeys.clear();
      pendingBotThreadResolutions.clear();
      changesSync?.resetCursor();
      environmentGuard.selectEnvironment(environmentId);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "environment-selected",
          environmentId,
        }),
        environmentId,
      }));
      void loadCurrent();
    },
    captureBotRequestToken: (input) => environmentGuard.beginRequest(input),
    isBotRequestTokenCurrent: (token) => environmentGuard.canApplyResult(token),
    loadAggregatedBots: loadAggregatedBotsImpl,
    refreshKnownGroupChats,
    reload: async () => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
      await loadCurrent();
    },
    selectBot: async (botId) => {
      const selectedEnvironmentId = get().controller.environmentId;
      cancelLarkQrSessionsWhere(
        (scope) =>
          selectedEnvironmentId === null ||
          String(scope.environmentId) !== String(selectedEnvironmentId) ||
          botId === null ||
          scope.botId !== botId,
      );
      environmentGuard.selectBot(botId);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "select-bot",
          botId,
        }),
      }));
      if (botId === null) return;
      await loadWorkspaceFor(botId);
    },
    selectBotInEnvironment: async (environmentId, botId) => {
      if (!supportsBotsEnvironment(environmentId)) {
        return {
          kind: "error",
          message: mSource(msg("Bots are unavailable on this environment.")),
        };
      }
      if (get().controller.environmentId !== environmentId) {
        switchActiveEnvironment(environmentId);
        void loadCurrent();
      }
      return openBotHomeThreadImpl(botId);
    },
    openBotHomeThread: async (botId) => openBotHomeThreadImpl(botId),
    resolveBotThread: async (ref) => resolveBotThreadImpl(ref),
    clearPreparingBot: (botId) =>
      set((state) => {
        if (state.ui.preparingBotId === null) return state;
        if (botId !== undefined && state.ui.preparingBotId !== botId) return state;
        return { ui: { ...state.ui, preparingBotId: null } };
      }),
    openWorkspace: (section) =>
      set((state) => ({
        ui: {
          ...state.ui,
          workspaceOpen: true,
          preparingBotId: null,
          ...(section === undefined ? {} : { workspaceSection: section }),
        },
      })),
    closeWorkspace: () =>
      set((state) =>
        state.ui.workspaceOpen ? { ui: { ...state.ui, workspaceOpen: false } } : state,
      ),
    setWorkspaceSection: (section) =>
      set((state) => ({ ui: { ...state.ui, workspaceSection: section } })),
    pollBotChanges: async () => {
      if (changesSync === null) {
        return {
          applied: [],
          skipped: [],
          relevant: [],
          cursor: 0,
          latestSeq: 0,
          pages: 0,
          resetRequired: false,
          stale: false,
        };
      }
      return changesSync.pollNow();
    },
    startBotChangesSync: () => {
      if (changesSync === null) return () => undefined;
      botChangesSyncRetainers += 1;
      if (botChangesSyncRetainers === 1) {
        stopBotChangesSyncRetaining = changesSync.start();
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        botChangesSyncRetainers = Math.max(0, botChangesSyncRetainers - 1);
        if (botChangesSyncRetainers === 0) {
          stopBotChangesSyncRetaining?.();
          stopBotChangesSyncRetaining = null;
        }
      };
    },
    refreshSelectedBot: async () => {
      const botId = get().controller.selectedBotId;
      if (botId === null) return;
      await loadWorkspaceFor(botId, { fresh: true });
    },
    refreshItems: async (botId) => {
      const target = botId ?? get().controller.selectedBotId;
      if (target !== null) await loadWorkspaceFor(target);
    },
    createBot: async (input) => createBotWithTransport(get(), input),
    updateBot: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) {
        return {
          ok: false,
          error: { kind: "unavailable", message: mSource(msg("No environment is selected.")) },
        };
      }
      const token = beginRequest(environmentId);
      const queueKey = botMutationKey(environmentId, input.botId);
      const expectedBotMutationGen = getBotMutationGeneration(queueKey);
      const staleMutationResult = (): { readonly ok: false; readonly error: BotFailureInfo } => ({
        ok: false,
        error: {
          kind: "unavailable",
          message: mSource(msg("Bots are unavailable on this environment.")),
        },
      });
      return enqueueBotMutation(queueKey, async () => {
        const isMutationCurrent = (): boolean =>
          get().isBotRequestTokenCurrent(token) &&
          !deletedBotMutationKeys.has(queueKey) &&
          getBotMutationGeneration(queueKey) === expectedBotMutationGen;
        if (!isMutationCurrent()) return staleMutationResult();
        const intentKey = `${input.botId}|${input.status ?? ""}|${input.name ?? ""}|${input.mascot ?? ""}|${input.defaultMachine ?? ""}|${input.folderId ?? ""}|${input.pinned ?? ""}|${input.position ?? ""}|${input.botDefaultModelSelection === undefined ? "" : JSON.stringify(input.botDefaultModelSelection)}|${input.workerDefaultModelSelection === undefined ? "" : JSON.stringify(input.workerDefaultModelSelection)}`;
        const clientRequestId = idempotency.clientRequestIdFor("bots.update", intentKey);
        const result = await defaultInvokerFor(environmentId).update({ ...input, clientRequestId });
        if (!result.ok) {
          if (isMutationCurrent()) {
            if (result.error.kind === "disabled") markFailure(result.error, environmentId);
            else
              set((state) => ({
                controller: { ...state.controller, notice: result.error.message },
              }));
          }
          return result;
        }
        idempotency.acknowledge("bots.update", intentKey);
        if (!isMutationCurrent()) return staleMutationResult();
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "bot-updated",
            bot: result.value.bot,
          }),
        }));
        updateAggregatedBot(environmentId, result.value.bot);
        return { ok: true, value: result.value.bot } as const;
      });
    },
    copyBot: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) {
        return {
          ok: false,
          error: { kind: "unavailable", message: mSource(msg("No environment is selected.")) },
        };
      }
      const token = beginRequest(environmentId);
      const intentKey = `${input.sourceBotId}|${input.name}|${input.includeMemory}`;
      const clientRequestId = idempotency.clientRequestIdFor("bots.copy", intentKey);
      const result = await defaultInvokerFor(environmentId).copy({ ...input, clientRequestId });
      if (!result.ok) {
        if (canApply(token)) {
          if (result.error.kind === "disabled") markFailure(result.error, environmentId);
          else
            set((state) => ({
              controller: { ...state.controller, notice: result.error.message },
            }));
        }
        return result;
      }
      idempotency.acknowledge("bots.copy", intentKey);
      rememberKnownChatForBot(environmentId, result.value.bot.botId, result.value.homeChat);
      if (canApply(token)) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "bot-created",
            bot: result.value.bot,
            homeChat: result.value.homeChat,
          }),
        }));
        syncActiveEnvIntoAggregated(environmentId, get().controller.shell.bots);
      }
      return result;
    },
    deleteBot: async (botId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) {
        return {
          ok: false,
          error: { kind: "unavailable", message: mSource(msg("No environment is selected.")) },
        };
      }
      const queueKey = botMutationKey(environmentId, botId);
      bumpBotMutationGeneration(queueKey);
      const deleteGeneration = getBotMutationGeneration(queueKey);
      deletedBotMutationKeys.set(queueKey, {
        generation: deleteGeneration,
        confirmed: deletedBotMutationKeys.get(queueKey)?.confirmed === true,
      });
      const token = beginRequest(environmentId);
      const staleDeleteResult = (): BotRpcResult<boolean> => ({
        ok: false,
        error: {
          kind: "unavailable",
          message: mSource(msg("Bots are unavailable on this environment.")),
        },
      });
      const releaseTombstone = () => {
        const tombstone = deletedBotMutationKeys.get(queueKey);
        if (tombstone?.generation === deleteGeneration && !tombstone.confirmed) {
          deletedBotMutationKeys.delete(queueKey);
        }
      };
      return enqueueBotMutation(queueKey, async () => {
        if (!get().isBotRequestTokenCurrent(token)) {
          releaseTombstone();
          return staleDeleteResult();
        }
        let result: BotRpcResult<{ readonly deleted: boolean }>;
        try {
          result = await defaultInvokerFor(environmentId).remove(botId);
        } catch (error) {
          releaseTombstone();
          throw error;
        }
        if (!result.ok) {
          releaseTombstone();
          if (canApply(token)) {
            if (result.error.kind === "disabled") markFailure(result.error, environmentId);
            else
              set((state) => ({
                controller: { ...state.controller, notice: result.error.message },
              }));
          }
          return result;
        }
        deletedBotMutationKeys.set(queueKey, {
          generation: deleteGeneration,
          confirmed: true,
        });
        forgetKnownBotThreads(String(environmentId), String(botId));
        if (canApply(token)) {
          set((state) => ({
            controller: reduceBotsControllerState(state.controller, {
              type: "bot-deleted",
              botId,
            }),
          }));
        }
        removeAggregatedBot(environmentId, botId);
        return { ok: true, value: result.value.deleted } as const;
      });
    },
    openHomeChat: async (botId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return null;
      const result = await defaultInvokerFor(environmentId).homeChatOpen(botId);
      if (!result.ok) {
        set((state) =>
          state.controller.selectedBotId === botId &&
          state.controller.environmentId === environmentId
            ? { controller: { ...state.controller, notice: result.error.message } }
            : state,
        );
        return null;
      }
      // The answer carries the freshly prepared native binding, so no second chat read is needed.
      rememberKnownChatForBot(environmentId, botId, result.value.chat);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "home-chat-updated",
          chat: result.value.chat,
        }),
      }));
      return result.value.chat;
    },
    resetHomeChat: async (botId, chatId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return null;
      const result = await defaultInvokerFor(environmentId).homeChatReset(botId, chatId);
      if (!result.ok) {
        set((state) =>
          state.controller.selectedBotId === botId &&
          state.controller.environmentId === environmentId
            ? { controller: { ...state.controller, notice: result.error.message } }
            : state,
        );
        return null;
      }
      rememberKnownChatForBot(environmentId, botId, result.value.chat);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "home-chat-updated",
          chat: result.value.chat,
        }),
      }));
      return result.value.chat;
    },
    openSideChat: async (botId, title) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return null;
      const result = await defaultInvokerFor(environmentId).sideChatOpen(botId, title);
      if (!result.ok) {
        set((state) =>
          state.controller.selectedBotId === botId &&
          state.controller.environmentId === environmentId
            ? { controller: { ...state.controller, notice: result.error.message } }
            : state,
        );
        return null;
      }
      rememberKnownChatForBot(environmentId, botId, result.value.chat);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "side-chat-upserted",
          chat: result.value.chat,
        }),
      }));
      return result.value.chat;
    },
    closeSideChat: async (botId, chatId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      const result = await defaultInvokerFor(environmentId).sideChatClose(botId, chatId);
      if (!result.ok) {
        set((state) => ({ controller: { ...state.controller, notice: result.error.message } }));
        return;
      }
      rememberKnownChatForBot(environmentId, botId, result.value.chat);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "side-chat-upserted",
          chat: result.value.chat,
        }),
      }));
    },
    createItem: async (botId, input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      const intentKey = `${botId}|${input.title}|${input.description ?? ""}`;
      const clientRequestId = idempotency.clientRequestIdFor("bots.items.create", intentKey);
      const result = await defaultInvokerFor(environmentId).itemCreate(botId, {
        ...input,
        clientRequestId,
      });
      if (!result.ok) {
        set((state) => ({ controller: { ...state.controller, notice: result.error.message } }));
        return;
      }
      idempotency.acknowledge("bots.items.create", intentKey);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "item-upserted",
          item: result.value.item,
        }),
      }));
    },
    updateItem: async (itemId, input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      const result = await defaultInvokerFor(environmentId).itemUpdate(itemId, input);
      if (!result.ok) {
        set((state) => ({ controller: { ...state.controller, notice: result.error.message } }));
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "item-upserted",
          item: result.value.item,
        }),
      }));
      await loadCurrent();
    },
    getItem: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const resourceKey =
        "itemId" in input
          ? `bots.item:${input.itemId}`
          : `bots.item:${String(input.botId)}#${input.number}`;
      const token = beginRequest(
        environmentId,
        resourceKey,
        get().controller.selectedBotId ?? undefined,
      );
      const generation = connectionGeneration;
      const environmentGeneration = getEnvironmentConnectionGeneration(environmentId);
      const result = await defaultInvokerFor(environmentId).itemGet(input);
      const stillCurrent = (): boolean =>
        generation === connectionGeneration &&
        environmentGeneration === getEnvironmentConnectionGeneration(environmentId) &&
        canApply(token);
      if (!result.ok) {
        if (stillCurrent()) reportActionFailure(result.error);
        return result;
      }
      if (!stillCurrent()) return result;
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "item-detail-loaded",
          item: mergeBotItemDetailResult(result.value),
        }),
      }));
      return result;
    },
    reassignItem: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const existingItem = get().controller.shell.items.find((item) => item.id === input.itemId);
      const sourceBotId = input.sourceBotId ?? existingItem?.botId ?? null;
      const selectedBotId = get().controller.selectedBotId;
      const token = beginRequest(
        environmentId,
        `bots.item-reassign:${input.itemId}`,
        selectedBotId ?? undefined,
      );
      const generation = connectionGeneration;
      const environmentGeneration = getEnvironmentConnectionGeneration(environmentId);
      const stillCurrent = (): boolean =>
        generation === connectionGeneration &&
        environmentGeneration === getEnvironmentConnectionGeneration(environmentId) &&
        canApply(token);
      const note = input.note?.trim() ?? "";
      const targetKey =
        input.target.kind === "owner"
          ? "owner"
          : `bot:${String(input.target.botId)}:${input.target.chatId ?? ""}`;
      const intentKey = `${input.itemId}|${input.expectedVersion}|${targetKey}|${note}`;
      const clientRequestId =
        input.clientRequestId ?? idempotency.clientRequestIdFor("bots.items.reassign", intentKey);
      const result = await defaultInvokerFor(environmentId).itemReassign({
        itemId: input.itemId,
        expectedVersion: input.expectedVersion,
        target: input.target,
        ...(note.length === 0 ? {} : { note }),
        clientRequestId,
      });
      if (!result.ok) {
        if (stillCurrent()) reportActionFailure(result.error);
        return result;
      }
      idempotency.acknowledge("bots.items.reassign", intentKey);
      if (!stillCurrent()) return result;
      const updatedItem: BotItemView = {
        ...result.value.item,
        assigneeKind:
          result.value.item.assigneeKind ?? (input.target.kind === "owner" ? "owner" : "bot"),
        handoffStatus: result.value.handoffStatus,
        handoffError: result.value.handoffError,
        ...(result.value.item.assignmentEvents === undefined && result.value.event !== null
          ? { assignmentEvents: [result.value.event] }
          : {}),
      };
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "item-reassigned",
          item: updatedItem,
        }),
      }));
      const affectedBotIds = new Set<string>();
      if (sourceBotId !== null) affectedBotIds.add(String(sourceBotId));
      if (input.target.kind === "bot") affectedBotIds.add(String(input.target.botId));
      affectedBotIds.add(String(result.value.item.botId));
      await refreshSummariesQuiet(environmentId);
      // Only the selected Bot's workspace lives in controller state; summaries cover both sides
      // and the target workspace loads fresh when the user switches to it.
      const selectedAfter = get().controller.selectedBotId;
      if (selectedAfter !== null && affectedBotIds.has(String(selectedAfter))) {
        await loadWorkspaceFor(selectedAfter, { fresh: true });
      }
      return result;
    },
    addComment: async (itemId, body) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      const intentKey = `${itemId}|${body}`;
      const clientRequestId = idempotency.clientRequestIdFor("bots.items.comment.add", intentKey);
      const result = await defaultInvokerFor(environmentId).itemCommentAdd(itemId, {
        authorKind: "owner",
        body,
        clientRequestId,
      });
      if (!result.ok) {
        set((state) => ({ controller: { ...state.controller, notice: result.error.message } }));
        return;
      }
      idempotency.acknowledge("bots.items.comment.add", intentKey);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "comment-added",
          comment: result.value.comment,
        }),
      }));
    },
    upsertWait: async (botId, input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      const result = await defaultInvokerFor(environmentId).waitUpsert(botId, input);
      if (!result.ok) {
        set((state) => ({ controller: { ...state.controller, notice: result.error.message } }));
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "wait-upserted",
          wait: result.value.wait,
        }),
      }));
    },
    resolveWait: async (waitId, resolution, status = "resolved") => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      const result = await defaultInvokerFor(environmentId).waitResolve(waitId, {
        status,
        resolution: resolution ?? null,
      });
      if (!result.ok) {
        set((state) => ({ controller: { ...state.controller, notice: result.error.message } }));
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "wait-upserted",
          wait: result.value.wait,
        }),
      }));
    },
    answerWait: async (botId, waitId, decision, expectedVersion) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const intentKey = `${botId}|${waitId}|${decision.kind}|${decision.text ?? ""}`;
      const clientRequestId = idempotency.clientRequestIdFor("bots.waits.answer", intentKey);
      const version = expectedVersion ?? get().controller.waitVersions[waitId];
      const result = await defaultInvokerFor(environmentId).waitsAnswer({
        botId,
        waitId,
        clientRequestId,
        ...(version === undefined ? {} : { expectedVersion: version }),
        decision,
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      idempotency.acknowledge("bots.waits.answer", intentKey);
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "wait-answered",
          wait: result.value.wait,
        }),
      }));
      if (result.value.outcome === "already_resolved") {
        set((state) => ({
          controller: {
            ...state.controller,
            notice: mSource(msg`Already answered. This wait no longer accepts a decision.`),
          },
        }));
      } else if (result.value.notice !== undefined && result.value.notice !== null) {
        set((state) => ({
          controller: {
            ...state.controller,
            notice: result.value.notice ?? null,
          },
        }));
      }
      if (get().controller.selectedBotId === botId) await loadWorkspaceFor(botId, { fresh: true });
      return result;
    },
    recheckAction: async (botId, actionId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).actionsRecheck({
        botId,
        actionId,
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "action-rechecked",
          action: result.value.action,
        }),
      }));
      if (get().controller.selectedBotId === botId) await loadWorkspaceFor(botId, { fresh: true });
      return result;
    },
    ensureChatReady: async (botId, chatId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return null;
      const result = await defaultInvokerFor(environmentId).chatsEnsureReady({ botId, chatId });
      if (!result.ok) {
        if (result.error.kind === "disabled") markFailure(result.error);
        else
          set((state) =>
            state.controller.selectedBotId === botId &&
            state.controller.environmentId === environmentId
              ? { controller: { ...state.controller, notice: result.error.message } }
              : state,
          );
        return null;
      }
      const chat = result.value.chat;
      rememberKnownChatForBot(environmentId, botId, chat);
      set((state) => ({
        controller: reduceBotsControllerState(
          state.controller,
          chat.kind === "home"
            ? { type: "home-chat-updated", chat }
            : { type: "side-chat-upserted", chat },
        ),
      }));
      return chat;
    },
    scanWorkers: async (scanKey) => scanWorkersWithTransport(scanKey),
    takeOverThread: async (worker) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      const result = await defaultInvokerFor(environmentId).threadControlTakeOver(
        worker.environmentId,
        worker.threadId,
      );
      if (!result.ok) {
        if (result.error.kind === "disabled") markFailure(result.error);
        else
          set((state) => ({ controller: { ...state.controller, notice: result.error.message } }));
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "thread-control-updated",
          control: result.value,
        }),
      }));
    },
    handBackThread: async (worker, control) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return;
      if (control.botId === null || control.bindingId === null) {
        set((state) => ({
          controller: {
            ...state.controller,
            notice: mSource(msg("This thread has no bot binding to hand back.")),
          },
        }));
        return;
      }
      const result = await defaultInvokerFor(environmentId).threadControlHandBack(
        worker.environmentId,
        worker.threadId,
        {
          botId: control.botId,
          bindingId: control.bindingId,
          expectedVersion: control.controlVersion,
        },
      );
      if (!result.ok) {
        if (result.error.kind === "disabled") markFailure(result.error);
        else
          set((state) => ({ controller: { ...state.controller, notice: result.error.message } }));
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "thread-control-updated",
          control: result.value,
        }),
      }));
    },
    stopWorker: async (input) => {
      const current = get();
      const environmentId = current.controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const selectedBotId = current.controller.selectedBotId;
      const token = beginRequest(environmentId, "bots.workers.stop");
      const result = await defaultInvokerFor(environmentId).workersStop(input);
      const stillCurrent =
        canApply(token) &&
        get().controller.environmentId === environmentId &&
        get().controller.selectedBotId === selectedBotId;
      if (!stillCurrent) return result;
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      const notice =
        result.value.status === "already_idle"
          ? mSource(msg`This worker is already idle.`)
          : mSource(msg`Stopped the worker run.`);
      set((state) => ({ controller: { ...state.controller, notice } }));
      await scanWorkersWithTransport(
        `stop:${String(input.environmentId)}:${String(input.threadId)}`,
      );
      if (
        selectedBotId !== null &&
        get().controller.environmentId === environmentId &&
        get().controller.selectedBotId === selectedBotId
      ) {
        await loadWorkspaceFor(selectedBotId, { fresh: true });
      }
      return result;
    },
    submitHandoff: async (input) => submitHandoffWithTransport(get(), input),
    loadCustomTemplates: async () => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
      const token = beginRequest(environmentId, "bots.templatesCustom");
      const result = await dedupeRead(environmentId, ["templatesCustom"], () =>
        defaultInvokerFor(environmentId).templatesListCustom(),
      );
      if (!canApply(token) || get().controller.environmentId !== environmentId) return;
      if (!result.ok) {
        reportActionFailure(result.error);
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "custom-templates-loaded",
          templates: result.value.templates,
        }),
      }));
    },
    saveCustomTemplate: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const token = beginRequest(environmentId, "bots.templatesCustom");
      const result = await defaultInvokerFor(environmentId).templatesSave(input);
      const current = canApply(token) && get().controller.environmentId === environmentId;
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (current) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "custom-template-saved",
            template: result.value.template,
          }),
        }));
      }
      return { ok: true, value: result.value.template } as const;
    },
    deleteCustomTemplate: async (templateId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const token = beginRequest(environmentId, "bots.templatesCustom");
      const result = await defaultInvokerFor(environmentId).templatesDelete({ templateId });
      const current = canApply(token) && get().controller.environmentId === environmentId;
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (current && result.value.deleted) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "custom-template-deleted",
            templateId: result.value.templateId,
          }),
        }));
      }
      return { ok: true, value: result.value.deleted } as const;
    },
    loadAutomations: async (botId) => {
      const target = botId ?? get().controller.selectedBotId;
      if (target !== null) await loadWorkspaceFor(target);
    },
    upsertAutomation: async (botId, input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const payload: BotAutomationUpsertRpcInput = {
        botId,
        title: input.title,
        prompt: input.prompt,
        schedule: input.schedule,
        timeZone: input.timeZone,
        ...(input.automationId === undefined ? {} : { automationId: input.automationId }),
        ...(input.deliveryTarget === undefined ? {} : { deliveryTarget: input.deliveryTarget }),
        ...(input.status === undefined ? {} : { status: input.status }),
      };
      const result = await defaultInvokerFor(environmentId).automationsUpsert(payload);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "automation-upserted",
          botId,
          automation: result.value.automation,
        }),
      }));
      return { ok: true, value: result.value.automation } as const;
    },
    pauseAutomation: async (automationId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).automationsPause(automationId);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "automation-upserted",
          botId: result.value.automation.botId,
          automation: result.value.automation,
        }),
      }));
      return { ok: true, value: result.value.automation } as const;
    },
    resumeAutomation: async (automationId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).automationsResume(automationId);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "automation-upserted",
          botId: result.value.automation.botId,
          automation: result.value.automation,
        }),
      }));
      return { ok: true, value: result.value.automation } as const;
    },
    runAutomationNow: async (automationId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).automationsRunNow(automationId);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "automation-run-recorded",
          botId: result.value.run.botId,
          run: result.value.run,
        }),
      }));
      return { ok: true, value: result.value.run } as const;
    },
    deleteAutomation: async (automationId, expectedEpoch) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const selectedBotId = get().controller.selectedBotId;
      const token = beginRequest(environmentId, "bots.automations", selectedBotId ?? undefined);
      const result = await defaultInvokerFor(environmentId).automationsDelete({
        automationId,
        ...(expectedEpoch === undefined ? {} : { expectedEpoch }),
      });
      const current =
        canApply(token) &&
        get().controller.environmentId === environmentId &&
        get().controller.selectedBotId === selectedBotId;
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (current && result.value.deleted) {
        if (selectedBotId !== null) {
          bumpWebhookMutationVersion(environmentId, selectedBotId, result.value.automationId);
          beginRequest(
            environmentId,
            botWebhookResourceKey(selectedBotId, result.value.automationId),
            selectedBotId,
          );
        }
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "automation-deleted",
            automationId: result.value.automationId,
            ...(selectedBotId === null ? {} : { botId: selectedBotId }),
          }),
        }));
      }
      return { ok: true, value: result.value.deleted } as const;
    },
    cancelAutomationRun: async (runId, expectedEpoch) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const selectedBotId = get().controller.selectedBotId;
      const token = beginRequest(environmentId, "bots.automations", selectedBotId ?? undefined);
      const result = await defaultInvokerFor(environmentId).automationsCancelRun({
        runId,
        ...(expectedEpoch === undefined ? {} : { expectedEpoch }),
      });
      const current =
        canApply(token) &&
        get().controller.environmentId === environmentId &&
        get().controller.selectedBotId === selectedBotId;
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (current) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "automation-run-upserted",
            run: result.value.run,
          }),
        }));
      }
      return { ok: true, value: result.value.run } as const;
    },
    loadAutomationRuns: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
      const selectedBotId = get().controller.selectedBotId;
      const targetBotId = input?.botId ?? selectedBotId ?? undefined;
      const guardBotId = targetBotId ?? selectedBotId;
      const token = beginRequest(
        environmentId,
        `bots.automationRuns:${String(targetBotId ?? "")}`,
        guardBotId ?? undefined,
      );
      const result = await dedupeRead(
        environmentId,
        ["automationRuns", targetBotId ?? null, input?.automationId ?? null, input?.limit ?? null],
        () =>
          defaultInvokerFor(environmentId).automationsListRuns({
            ...(targetBotId === undefined ? {} : { botId: targetBotId }),
            ...(input?.automationId === undefined ? {} : { automationId: input.automationId }),
            ...(input?.limit === undefined ? {} : { limit: input.limit }),
          }),
      );
      if (
        !canApply(token) ||
        get().controller.environmentId !== environmentId ||
        get().controller.selectedBotId !== guardBotId
      ) {
        return;
      }
      if (!result.ok) {
        reportActionFailure(result.error);
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "automation-runs-loaded",
          ...(targetBotId === undefined ? {} : { botId: targetBotId }),
          runs: result.value.runs,
        }),
      }));
    },
    getWebhook: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const selectedBotId = get().controller.selectedBotId;
      const generation = connectionGeneration;
      const environmentGeneration = getEnvironmentConnectionGeneration(environmentId);
      const token = beginRequest(
        environmentId,
        botWebhookResourceKey(input.botId, input.automationId),
        selectedBotId ?? undefined,
      );
      const result = await defaultInvokerFor(environmentId).getWebhook(input);
      const current = webhookRequestCurrent(
        environmentId,
        selectedBotId,
        generation,
        environmentGeneration,
        token,
      );
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (!current) return result;
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "webhook-loaded",
          botId: input.botId,
          automationId: input.automationId,
          webhook: result.value.webhook,
        }),
      }));
      return result;
    },
    createWebhook: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const selectedBotId = get().controller.selectedBotId;
      const mutation = beginWebhookMutation(
        environmentId,
        selectedBotId,
        input.botId,
        input.automationId,
      );
      const result = await defaultInvokerFor(environmentId).createWebhook(input);
      const current = mutation.current();
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (!current) return result;
      beginRequest(
        environmentId,
        botWebhookResourceKey(input.botId, input.automationId),
        selectedBotId ?? undefined,
      );
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "webhook-upserted",
          botId: input.botId,
          automationId: input.automationId,
          webhook: result.value.webhook,
          ...(result.value.hmacSecret === undefined
            ? { clearHmacSecret: true }
            : { hmacSecret: result.value.hmacSecret }),
        }),
      }));
      return result;
    },
    rotateWebhook: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const selectedBotId = get().controller.selectedBotId;
      const mutation = beginWebhookMutation(
        environmentId,
        selectedBotId,
        input.botId,
        input.automationId,
      );
      const result = await defaultInvokerFor(environmentId).rotateWebhook(input);
      const current = mutation.current();
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (!current) return result;
      beginRequest(
        environmentId,
        botWebhookResourceKey(input.botId, input.automationId),
        selectedBotId ?? undefined,
      );
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "webhook-upserted",
          botId: input.botId,
          automationId: input.automationId,
          webhook: result.value.webhook,
          clearHmacSecret: true,
        }),
      }));
      return result;
    },
    updateWebhookSignature: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const selectedBotId = get().controller.selectedBotId;
      const mutation = beginWebhookMutation(
        environmentId,
        selectedBotId,
        input.botId,
        input.automationId,
      );
      const result = await defaultInvokerFor(environmentId).updateWebhookSignature(input);
      const current = mutation.current();
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (!current) return result;
      beginRequest(
        environmentId,
        botWebhookResourceKey(input.botId, input.automationId),
        selectedBotId ?? undefined,
      );
      const hmacSecret = result.value.hmacSecret;
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "webhook-upserted",
          botId: input.botId,
          automationId: input.automationId,
          webhook: result.value.webhook,
          ...(hmacSecret !== undefined
            ? { hmacSecret }
            : !result.value.webhook.hmacEnabled
              ? { clearHmacSecret: true }
              : {}),
        }),
      }));
      return result;
    },
    deleteWebhook: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const selectedBotId = get().controller.selectedBotId;
      const mutation = beginWebhookMutation(
        environmentId,
        selectedBotId,
        input.botId,
        input.automationId,
      );
      const result = await defaultInvokerFor(environmentId).deleteWebhook(input);
      const current = mutation.current();
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (!current) return result;
      beginRequest(
        environmentId,
        botWebhookResourceKey(input.botId, input.automationId),
        selectedBotId ?? undefined,
      );
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "webhook-deleted",
          botId: input.botId,
          automationId: input.automationId,
        }),
      }));
      return result;
    },
    dismissWebhookSecret: (input) => {
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "webhook-secret-dismissed",
          botId: input.botId,
          automationId: input.automationId,
        }),
      }));
    },
    loadConnectors: async (botId) => {
      const target = botId ?? get().controller.selectedBotId;
      if (target !== null) await loadWorkspaceFor(target);
    },
    connectConnector: async (botId, input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const result = await defaultInvokerFor(environmentId).connectorsConnect({
        botId,
        platform: input.platform,
        accountId: input.accountId,
        ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
        ...(input.pairingCode === undefined ? {} : { pairingCode: input.pairingCode }),
        ...(input.allowedSenderIds === undefined
          ? {}
          : { allowedSenderIds: [...input.allowedSenderIds] }),
        ...(input.region === undefined ? {} : { region: input.region }),
        ...(input.connectionMode === undefined ? {} : { connectionMode: input.connectionMode }),
        ...(input.credentials === undefined ? {} : { credentials: input.credentials }),
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "connector-upserted",
          botId,
          account: result.value.account,
        }),
      }));
      return { ok: true, value: result.value.account } as const;
    },
    disconnectConnector: async (platform, accountId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const result = await defaultInvokerFor(environmentId).connectorsDisconnect({
        platform,
        accountId,
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "connector-upserted",
          botId: result.value.account.botId,
          account: result.value.account,
        }),
      }));
      return { ok: true, value: result.value.account } as const;
    },
    startLarkQr: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      cancelLarkQrSessionsWhere(
        (scope) =>
          String(scope.environmentId) !== String(environmentId) || scope.botId !== input.botId,
      );
      const result = await defaultInvokerFor(environmentId).connectorsLarkStartQr(input);
      if (result.ok) {
        larkQrSessionScopes.set(result.value.sessionId, {
          environmentId,
          botId: input.botId,
          cancelled: false,
        });
      }
      return result;
    },
    pollLarkQr: async (input) => {
      const scope = larkQrSessionScopes.get(input.sessionId);
      if (scope?.cancelled === true) {
        larkQrSessionScopes.delete(input.sessionId);
        return {
          ok: false,
          error: {
            kind: "unavailable",
            message: mSource(msg("This QR sign-in was canceled.")),
          },
        };
      }
      const selectedEnvironmentId = get().controller.environmentId;
      const selectedBotId = get().controller.selectedBotId;
      if (
        scope !== undefined &&
        (selectedEnvironmentId === null ||
          String(selectedEnvironmentId) !== String(scope.environmentId) ||
          (selectedBotId !== null && selectedBotId !== scope.botId))
      ) {
        scope.cancelled = true;
        cancelLarkQrRemote(scope.environmentId, input.sessionId);
        larkQrSessionScopes.delete(input.sessionId);
        return {
          ok: false,
          error: {
            kind: "unavailable",
            message: mSource(msg("This QR sign-in was canceled.")),
          },
        };
      }
      const environmentId = scope?.environmentId ?? selectedEnvironmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const result = await defaultInvokerFor(environmentId).connectorsLarkPollQr({
        sessionId: input.sessionId,
      });
      if (!result.ok) return result;
      const polled = result.value;
      if (
        polled.status === "connected" ||
        polled.status === "pending_enable" ||
        polled.status === "pending_admin"
      ) {
        larkQrSessionScopes.delete(input.sessionId);
        const account = polled.account;
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "connector-upserted",
            botId: account.botId,
            account,
          }),
        }));
      } else if (
        polled.status === "expired" ||
        polled.status === "denied" ||
        polled.status === "error"
      ) {
        larkQrSessionScopes.delete(input.sessionId);
      }
      return result;
    },
    cancelLarkQr: async (input) => {
      const scope = larkQrSessionScopes.get(input.sessionId);
      if (scope?.cancelled === true) {
        larkQrSessionScopes.delete(input.sessionId);
        return { ok: true, value: { cancelled: false } };
      }
      const environmentId = scope?.environmentId ?? get().controller.environmentId;
      larkQrSessionScopes.delete(input.sessionId);
      if (environmentId === null) return noEnvironmentFailure();
      if (scope === undefined && !supportsBotsEnvironment(environmentId)) {
        return unsupportedBotsFailure();
      }
      return defaultInvokerFor(environmentId).connectorsLarkCancelQr({
        sessionId: input.sessionId,
      });
    },
    setupTelegramBot: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      return defaultInvokerFor(environmentId).connectorsTelegramSetup(input);
    },
    loadFolders: async () => {
      await loadFoldersData();
    },
    upsertFolder: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).foldersUpsert({
        ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
        name: input.name,
        ...(input.position === undefined ? {} : { position: input.position }),
        ...(input.collapsed === undefined ? {} : { collapsed: input.collapsed }),
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "folder-upserted",
          folder: result.value.folder,
        }),
      }));
      return { ok: true, value: result.value.folder } as const;
    },
    deleteFolder: async (folderId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).foldersDelete({ folderId });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "folder-deleted",
          folderId,
        }),
      }));
      return { ok: true, value: result.value.deleted } as const;
    },
    loadProactiveSettings: async (botId) => {
      const target = botId ?? get().controller.selectedBotId;
      if (target === null) return;
      const environmentId = get().controller.environmentId;
      if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
      const token = beginRequest(environmentId, `bots.proactive:${target}`, target);
      const result = await dedupeRead(environmentId, ["proactive", target], () =>
        defaultInvokerFor(environmentId).proactiveGet(target),
      );
      if (!canApply(token)) return;
      if (!result.ok) {
        reportActionFailure(result.error);
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "proactive-loaded",
          settings: result.value,
        }),
      }));
    },
    saveProactiveSettings: async (botId, input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const payload: BotProactiveSaveInput = {
        botId,
        ...(input.lookAround === undefined ? {} : { lookAround: input.lookAround }),
        ...(input.tidyUp === undefined ? {} : { tidyUp: input.tidyUp }),
      };
      const result = await defaultInvokerFor(environmentId).proactiveSave(payload);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "proactive-loaded",
          settings: result.value,
        }),
      }));
      return { ok: true, value: result.value } as const;
    },
    runProactiveNow: async (botId, kind) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).proactiveRunNow({ botId, kind });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      const run = result.value.run;
      set((state) => {
        let controller = reduceBotsControllerState(state.controller, {
          type: "automation-run-recorded",
          botId: run.botId,
          run,
        });
        if (kind === "tidy_up") {
          controller = reduceBotsControllerState(controller, {
            type: "tidy-revision-recorded",
            botId: run.botId,
            revisionId: tidyRevisionFromRun(run),
          });
        }
        return { controller };
      });
      return { ok: true, value: run } as const;
    },
    loadSuggestions: async (botId) => {
      const target = botId ?? get().controller.selectedBotId;
      if (target === null) return;
      const environmentId = get().controller.environmentId;
      if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
      const token = beginRequest(environmentId, `bots.suggestions:${target}`, target);
      const result = await dedupeRead(environmentId, ["suggestions", target], () =>
        defaultInvokerFor(environmentId).suggestionsList({ botId: target }),
      );
      if (!canApply(token)) return;
      if (!result.ok) {
        reportActionFailure(result.error);
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "suggestions-loaded",
          botId: target,
          suggestions: result.value.suggestions,
        }),
      }));
    },
    acceptSuggestion: async (suggestionId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).suggestionsAccept({ suggestionId });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      const suggestion = result.value.suggestion;
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "suggestion-upserted",
          suggestion,
        }),
      }));
      return {
        ok: true,
        startedThreadId: result.value.startedThreadId ?? null,
        startedRunId: result.value.startedRunId ?? null,
      } as const;
    },
    dismissSuggestion: async (suggestionId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).suggestionsDismiss({ suggestionId });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      const suggestion = result.value.suggestion;
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "suggestion-upserted",
          suggestion,
        }),
      }));
      return { ok: true, value: suggestion } as const;
    },
    undoTidyUp: async (botId, revisionId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).tidyUpUndo({ botId, revisionId });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => {
        let controller = reduceBotsControllerState(state.controller, {
          type: "tidy-revision-recorded",
          botId,
          revisionId: null,
        });
        if (result.value.run !== undefined) {
          controller = reduceBotsControllerState(controller, {
            type: "automation-run-recorded",
            botId,
            run: result.value.run,
          });
        }
        return { controller };
      });
      return result;
    },
    loadGroups: async () => {
      await loadGroupsData();
    },
    createGroup: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).groupsCreate(input);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "group-upserted",
          group: result.value.group,
        }),
      }));
      return result;
    },
    loadGroupMembers: async (groupId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
      const token = beginRequest(environmentId, `bots.groupMembers:${groupId}`);
      const result = await dedupeRead(environmentId, ["groupMembers", groupId], () =>
        defaultInvokerFor(environmentId).groupsMembersList({ groupId }),
      );
      if (
        !canApply(token) ||
        get().controller.environmentId !== environmentId ||
        get().controller.selectedGroupId !== groupId
      ) {
        return;
      }
      if (!result.ok) {
        reportActionFailure(result.error);
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "group-members-loaded",
          groupId,
          members: result.value.members,
        }),
      }));
    },
    addGroupMember: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const token = beginRequest(environmentId, `bots.groupMembers:${input.groupId}`);
      const result = await defaultInvokerFor(environmentId).groupsMembersAdd(input);
      const current =
        canApply(token) &&
        get().controller.environmentId === environmentId &&
        get().controller.selectedGroupId === input.groupId;
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (current) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "group-member-upserted",
            groupId: input.groupId,
            member: result.value.member,
          }),
        }));
      }
      return { ok: true, value: result.value.member } as const;
    },
    removeGroupMember: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const token = beginRequest(environmentId, `bots.groupMembers:${input.groupId}`);
      const result = await defaultInvokerFor(environmentId).groupsMembersRemove(input);
      const current =
        canApply(token) &&
        get().controller.environmentId === environmentId &&
        get().controller.selectedGroupId === input.groupId;
      if (!result.ok) {
        if (current) reportActionFailure(result.error);
        return result;
      }
      if (current && result.value.removed) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "group-member-removed",
            groupId: result.value.groupId,
            botId: result.value.botId,
            ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
          }),
        }));
      }
      return { ok: true, value: result.value.removed } as const;
    },
    loadChatHistory: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null || !supportsBotsEnvironment(environmentId)) return;
      const token = beginRequest(
        environmentId,
        `bots.chatHistory:${String(input.botId)}:${input.chatId}`,
        input.botId,
      );
      const result = await dedupeRead(
        environmentId,
        ["chatHistory", String(input.botId), input.chatId, input.generation ?? null],
        () => defaultInvokerFor(environmentId).chatsHistory(input),
      );
      if (
        !canApply(token) ||
        get().controller.environmentId !== environmentId ||
        get().controller.selectedBotId !== input.botId ||
        get().controller.selectedHomeChat?.chatId !== input.chatId
      ) {
        return;
      }
      if (!result.ok) {
        reportActionFailure(result.error);
        return;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "chat-history-loaded",
          botId: input.botId,
          chatId: result.value.chatId,
          segments: result.value.segments,
        }),
      }));
    },
    createGroupThread: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).groupsThreadNew(input);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "group-thread-upserted",
          thread: result.value.thread,
        }),
      }));
      return { ok: true, value: result.value.thread } as const;
    },
    selectGroup: async (groupId) => {
      if (groupId === null) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "group-selected",
            groupId: null,
          }),
        }));
        return;
      }
      if (get().controller.selectedGroupId !== groupId) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "group-selected",
            groupId,
          }),
        }));
      }
      await loadGroupThreadsImpl(groupId);
    },
    selectGroupThread: async (groupId, threadId) => {
      const current = get().controller;
      if (current.selectedGroupId !== groupId) {
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "group-selected",
            groupId,
          }),
        }));
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "group-thread-selected",
          groupId,
          threadId,
        }),
      }));
      if (threadId === null) return;
      await loadGroupMessagesImpl(groupId, threadId);
    },
    loadGroupThreads: async (groupId, options = {}) => {
      await loadGroupThreadsImpl(groupId, options);
    },
    loadGroupMessages: async (groupId, threadId, options = {}) => {
      await loadGroupMessagesImpl(groupId, threadId, options);
    },
    loadOlderGroupMessages: async () => {
      const controller = get().controller;
      const scope = controller.groupMessagesScope;
      if (scope === null || controller.groupMessages.length === 0) return;
      const earliest = Math.min(...controller.groupMessages.map((message) => message.sequence));
      await loadGroupMessagesImpl(scope.groupId, scope.threadId, { beforeSequence: earliest });
    },
    pollGroupMessages: async () => {
      const initial = get().controller;
      const scope = initial.groupMessagesScope;
      if (scope === null) return;
      // Advance strictly by the server's nextAfterSequence and drain truncated newer pages.
      let cursor = initial.groupMessagesNextAfterSequence;
      for (let page = 0; page < 50; page += 1) {
        const loaded = await loadGroupMessagesImpl(scope.groupId, scope.threadId, {
          afterSequence: cursor,
        });
        if (!loaded) return;
        const current = get().controller;
        if (
          current.groupMessagesScope?.groupId !== scope.groupId ||
          current.groupMessagesScope.threadId !== scope.threadId
        ) {
          return;
        }
        if (!current.groupMessagesHasMoreNewer) return;
        const next = current.groupMessagesNextAfterSequence;
        if (!(next > cursor)) return;
        cursor = next;
      }
    },
    sendGroupMessage: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const selectedBotId = get().controller.selectedBotId;
      if (environmentGuard.state().environmentId !== environmentId) {
        environmentGuard.selectEnvironment(environmentId);
      }
      if (environmentGuard.state().selectedBotId !== selectedBotId) {
        environmentGuard.selectBot(selectedBotId);
      }
      const guardToken = environmentGuard.beginRequest({
        environmentId,
        ...(selectedBotId === null ? {} : { botId: selectedBotId }),
      });
      const selectionSeq = guardToken.selectionSeq;
      // Group messages are always sent as the owner; the server resolves who the owner is.
      const intentKey = botGroupMessageIntentKey({
        ...input,
        environmentId: String(environmentId),
      });
      const clientRequestId = idempotency.clientRequestIdFor(
        BOT_GROUP_MESSAGE_SEND_OPERATION,
        intentKey,
      );
      const inFlightKey = `${String(environmentId)}:${clientRequestId}`;
      const existing = groupSends.get(inFlightKey);
      if (existing !== undefined) {
        existing.token = guardToken;
        existing.selectedBotId = selectedBotId;
        existing.selectionSeq = selectionSeq;
        return existing.promise;
      }
      const entry: InFlightGroupSend = {
        promise: null as unknown as Promise<BotRpcResult<BotGroupRouteView>>,
        token: guardToken,
        selectedBotId,
        selectionSeq,
      };
      entry.promise = (async (): Promise<BotRpcResult<BotGroupRouteView>> => {
        // The same replay key travels to the server, so a retry that outlived this store
        // returns the first message instead of queueing a second one.
        const result = await defaultInvokerFor(environmentId).groupsMessageSend({
          groupId: input.groupId,
          threadId: input.threadId,
          text: input.text,
          clientRequestId,
        });
        const isScopeCurrent = (): boolean =>
          environmentGuard.canApplyResult(entry.token) &&
          environmentGuard.state().botSelectionSeq === entry.selectionSeq &&
          get().controller.environmentId === environmentId &&
          get().controller.selectedBotId === entry.selectedBotId;
        if (!result.ok) {
          if (isScopeCurrent()) reportActionFailure(result.error);
          return result;
        }
        idempotency.acknowledge(BOT_GROUP_MESSAGE_SEND_OPERATION, intentKey);
        if (!isScopeCurrent()) return result;
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "group-route-recorded",
            route: result.value,
          }),
        }));
        void get().refreshKnownGroupChats();
        set((state) => ({
          controller: reduceBotsControllerState(state.controller, {
            type: "group-message-appended",
            groupId: input.groupId,
            threadId: input.threadId,
            message: result.value.message,
          }),
        }));
        return result;
      })();
      groupSends.set(inFlightKey, entry);
      try {
        return await entry.promise;
      } finally {
        if (groupSends.get(inFlightKey) === entry) groupSends.delete(inFlightKey);
      }
    },
    stopGroupRun: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).groupsRunStop(input);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "group-run-stop-recorded",
          stop: result.value,
        }),
      }));
      return result;
    },
    loadSwitchStatus: async (botId) => {
      const target = botId ?? get().controller.selectedBotId;
      if (target !== null) await loadWorkspaceFor(target);
    },
    runSwitchPreflight: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).switchPreflight(input);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "switch-preflight-loaded",
          botId: input.botId,
          report: result.value,
        }),
      }));
      return result;
    },
    moveBot: async (botId, input) => {
      const validationFailure = (message: string): BotRpcResult<never> => ({
        ok: false,
        error: { kind: "validation", message },
      });
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const target = String(input.targetEnvironmentId).trim();
      if (target.length === 0) {
        return validationFailure(mSource(msg("Select a target machine before moving the Bot.")));
      }
      const expectedEpoch =
        typeof input.expectedEpoch === "number" &&
        Number.isInteger(input.expectedEpoch) &&
        input.expectedEpoch > 0
          ? input.expectedEpoch
          : null;
      const sourceOffline = input.sourceOffline === true;
      const switchId = input.switchId?.trim();
      const originEnvironmentId = environmentId;
      const originSelectedBotId = get().controller.selectedBotId;
      const originToken = beginRequest(
        environmentId,
        `bots.switch.move:${String(botId)}`,
        originSelectedBotId ?? undefined,
      );
      const isOriginCurrent = (): boolean =>
        get().controller.environmentId === originEnvironmentId &&
        get().controller.selectedBotId === originSelectedBotId &&
        canApply(originToken);
      const intentKey = [
        String(botId),
        target,
        expectedEpoch === null ? "" : String(expectedEpoch),
        String(sourceOffline),
      ].join(":");
      const clientRequestId = idempotency.clientRequestIdFor(BOT_WS_METHODS.switchMove, intentKey);
      const result = await defaultInvokerFor(environmentId).switchMove({
        botId,
        targetEnvironmentId: input.targetEnvironmentId,
        clientRequestId,
        ...(switchId === undefined || switchId.length === 0 ? {} : { switchId }),
        ...(expectedEpoch === null ? {} : { expectedEpoch }),
        ...(sourceOffline ? { sourceOffline: true } : {}),
      });
      if (!result.ok) {
        if (isOriginCurrent()) reportActionFailure(result.error);
        return result;
      }
      // Settled move: a later identical move is a new intent, not a replay.
      idempotency.acknowledge(BOT_WS_METHODS.switchMove, intentKey);
      if (!isOriginCurrent()) return result;
      const movedState = result.value.state;
      const moveNotice =
        result.value.revokedSource === false
          ? mSource(
              msg`Moved to the new machine, but the old machine did not confirm it stopped this Bot.`,
            )
          : null;
      set((state) => {
        const homeEnvironmentId = state.controller.environmentId;
        const threadBindings = Object.fromEntries(
          Object.entries(state.controller.threadBindings).filter(
            ([, binding]) =>
              binding.botId !== botId || !botThreadBindingBelongsToHome(binding, homeEnvironmentId),
          ),
        );
        const cleared: BotsControllerState = {
          ...state.controller,
          threadBindings,
          ...(state.controller.selectedBotId === botId
            ? { selectedHomeChat: null, sideChats: [] }
            : {}),
        };
        const controller = reduceBotsControllerState(cleared, {
          type: "coordinator-state-loaded",
          botId: movedState.botId,
          state: movedState,
        });
        return {
          controller: {
            ...controller,
            notice: moveNotice,
          },
        };
      });
      if (get().controller.selectedBotId === botId) {
        const workspaceLoaded = await loadWorkspaceFor(botId, { fresh: true });
        if (!isOriginCurrent()) return result;
        set((state) => {
          const current = state.controller.coordinatorState;
          const keepCurrent =
            current !== null &&
            current.botId === movedState.botId &&
            (current.activeEpoch > movedState.activeEpoch ||
              (current.activeEpoch === movedState.activeEpoch &&
                current.updatedAt > movedState.updatedAt));
          return {
            controller: {
              ...state.controller,
              ...(keepCurrent ? {} : { coordinatorState: movedState }),
              ...(workspaceLoaded ? { notice: moveNotice } : {}),
            },
          };
        });
      }
      return result;
    },
    cancelSwitch: async (botId, switchId) => {
      const trimmedSwitchId = switchId.trim();
      if (trimmedSwitchId.length === 0) {
        return {
          ok: false,
          error: {
            kind: "validation",
            message: mSource(msg("Choose a pending switch to cancel.")),
          },
        };
      }
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).switchCancel({
        botId,
        switchId: trimmedSwitchId,
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      const cancelled = result.value;
      set((state) => {
        if (state.controller.selectedBotId !== botId) return state;
        const current = state.controller.coordinatorState;
        const nextState: BotCoordinatorStateView = {
          botId,
          activeMachineId: cancelled.fromMachineId,
          activeEpoch: current?.botId === botId ? current.activeEpoch : cancelled.expectedEpoch,
          status: "active",
          pendingSwitchId: null,
          updatedAt: cancelled.updatedAt,
        };
        return {
          controller: reduceBotsControllerState(state.controller, {
            type: "coordinator-state-loaded",
            botId,
            state: nextState,
          }),
        };
      });
      return result;
    },
    reconfirmCoordinator: async (botId, input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const target = String(input.targetEnvironmentId).trim();
      if (target.length === 0) {
        return {
          ok: false,
          error: {
            kind: "validation",
            message: mSource(msg("Select the machine to reconfirm for this Bot.")),
          },
        };
      }
      const expectedEpoch =
        typeof input.expectedEpoch === "number" &&
        Number.isInteger(input.expectedEpoch) &&
        input.expectedEpoch > 0
          ? input.expectedEpoch
          : undefined;
      const result = await defaultInvokerFor(environmentId).switchReconfirm({
        botId,
        targetEnvironmentId: input.targetEnvironmentId,
        ...(expectedEpoch === undefined ? {} : { expectedEpoch }),
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "coordinator-state-loaded",
          botId: result.value.botId,
          state: result.value,
        }),
      }));
      return result;
    },
    rebindHomeAuthority: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const draft = buildBotHomeAuthorityRebindDraft(input);
      if (!draft.ok) {
        return {
          ok: false,
          error: {
            kind: "validation",
            message: botHomeAuthorityRebindFailureMessage(draft.reason),
          },
        };
      }
      const result = await defaultInvokerFor(environmentId).homeAuthorityRebind(draft.value);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "home-authority-rebound",
          botId: result.value.botId,
          result: result.value,
        }),
      }));
      // The coordinator row changed, so the workspace snapshot is stale from here on.
      await loadWorkspaceFor(result.value.botId, { fresh: true });
      return result;
    },
    loadHomeWriteIntents: async (botId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const target = botId ?? get().controller.selectedBotId;
      if (target === null) return null;
      const result = await defaultInvokerFor(environmentId).homeWriteIntentsList(target);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "home-write-intents-loaded",
          botId: target,
          intents: result.value.intents,
        }),
      }));
      return result;
    },
    loadClosedHomeWriteIntents: async (botId) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const target = botId ?? get().controller.selectedBotId;
      if (target === null) return null;
      const result = await defaultInvokerFor(environmentId).homeWriteIntentsList(
        target,
        undefined,
        { includeClosed: true },
      );
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "home-write-intents-closed-loaded",
          botId: target,
          intents: result.value.intents,
        }),
      }));
      return result;
    },
    retryHomeWriteIntent: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).homeWriteIntentRetry(input);
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "home-write-intent-updated",
          botId: result.value.intent.botId,
          intent: result.value.intent,
        }),
      }));
      return result;
    },
    abandonHomeWriteIntent: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).homeWriteIntentAbandon({
        botId: input.botId,
        intentId: input.intentId,
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "home-write-intent-updated",
          botId: result.value.intent.botId,
          intent: result.value.intent,
        }),
      }));
      return result;
    },
    createBackup: async (outputDir) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).backupCreate({ outputDir });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "backup-created",
          manifest: result.value,
        }),
      }));
      return result;
    },
    verifyBackup: async (backupDir) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).backupVerify({ backupDir });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "backup-verified",
          verification: result.value,
        }),
      }));
      return result;
    },
    restoreBackup: async (backupDir, confirmMaintenanceRestore) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      // A maintenance restore replaces live bot data, so it only runs on explicit confirmation.
      if (!confirmMaintenanceRestore) {
        return {
          ok: false,
          error: {
            kind: "validation",
            message: mSource(
              msg("Confirm the maintenance restore impact before restoring a backup."),
            ),
          },
        };
      }
      const result = await defaultInvokerFor(environmentId).backupRestore({
        backupDir,
        confirmMaintenanceRestore: true,
      });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "backup-restored",
          result: result.value,
        }),
      }));
      // Restored rows replace everything the stale list and workspace showed.
      await get().reload();
      const selectedBotId = get().controller.selectedBotId;
      if (selectedBotId !== null) await get().refreshSelectedBot();
      return result;
    },
    planImport: async (sourceDir) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      const result = await defaultInvokerFor(environmentId).importPlan({ sourceDir });
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "import-plan-loaded",
          plan: result.value,
        }),
      }));
      return result;
    },
    applyImport: async (input) => {
      const environmentId = get().controller.environmentId;
      if (environmentId === null) return noEnvironmentFailure();
      if (!supportsBotsEnvironment(environmentId)) return unsupportedBotsFailure();
      const selectedBotId = get().controller.selectedBotId;
      const token = beginRequest(environmentId, "bots.import");
      const result = await defaultInvokerFor(environmentId).importApply(input);
      if (
        !canApply(token) ||
        get().controller.environmentId !== environmentId ||
        get().controller.selectedBotId !== selectedBotId
      ) {
        return result;
      }
      if (!result.ok) {
        reportActionFailure(result.error);
        return result;
      }
      set((state) => ({
        controller: reduceBotsControllerState(state.controller, {
          type: "import-applied",
          result: result.value,
        }),
      }));
      return result;
    },
    setView: (view) => set((state) => ({ ui: switchSidebarView(state.ui, view) })),
    setWorkerQuery: (workerQuery) => set((state) => ({ ui: { ...state.ui, workerQuery } })),
    openCreateDialog: () => set((state) => ({ ui: { ...state.ui, createDialogOpen: true } })),
    closeCreateDialog: () => set((state) => ({ ui: { ...state.ui, createDialogOpen: false } })),
    openHandToBot: (thread, title) =>
      set((state) => ({
        ui: {
          ...state.ui,
          handToBotOpen: true,
          handToBotThread: thread,
          handToBotThreadTitle: title,
        },
      })),
    closeHandToBot: () =>
      set((state) => ({
        ui: {
          ...state.ui,
          handToBotOpen: false,
          handToBotThread: null,
          handToBotThreadTitle: null,
        },
      })),
    openSettingsDrawer: (tab) =>
      set((state) => ({
        ui: {
          ...state.ui,
          settingsDrawerOpen: true,
          settingsDrawerTab: tab ?? "general",
        },
      })),
    closeSettingsDrawer: () =>
      set((state) =>
        state.ui.settingsDrawerOpen ? { ui: { ...state.ui, settingsDrawerOpen: false } } : state,
      ),
    setNotice: (notice) => set((state) => ({ controller: { ...state.controller, notice } })),
    reportFailure: (failure) => markFailure(failure),
  };
});

useBotsStore.subscribe((state, previous) => {
  if (state.controller.threadBindings !== previous.controller.threadBindings) {
    persistBotThreadBindings(state.controller.threadBindings);
  }
});

let workerScanThreads: ReadonlyArray<BotThreadScanThread> = [];

export function setWorkerScanThreadsForTest(threads: ReadonlyArray<BotThreadScanThread>): void {
  workerScanThreads = threads;
}

function getWorkerScanThreads(): ReadonlyArray<BotThreadScanThread> {
  return workerScanThreads;
}

export function resetBotsStoreForTest(): void {
  readRequests.clear();
  readRequestEnvironmentIds.clear();
  environmentConnectionGenerations.clear();
  observedEnvironmentConnected.clear();
  observedSyncConnectedByEnvironment.clear();
  botMutationQueues.clear();
  botMutationGenerations.clear();
  deletedBotMutationKeys.clear();
  connectionGeneration = 0;
  workerScanThreads = [];
  aggregatedRequestSeq += 1;
  changesSyncRef?.stop();
  changesSyncRef?.resetCursor();
  botChangesSyncRetainers = 0;
  stopBotChangesSyncRetaining = null;
  resolvedBotThreadKeys.clear();
  pendingBotThreadResolutions.clear();
  try {
    botThreadBindingsStorage.removeItem(BOT_THREAD_BINDINGS_STORAGE_KEY);
  } catch {
    // ignore storage failures in tests
  }
  resetKnownBotThreadsForTest();
  useBotsStore.setState({
    controller: createInitialBotsControllerState(),
    ui: createInitialBotsUiState(),
    environmentId: null,
    botCapableEnvironmentIds: null,
    machines: [],
    aggregatedBots: [],
    aggregatedLoading: false,
  });
}

/** Narrow store subscription that also reads the live store during static renders. */
export function useBotsSelector<T>(selector: (state: BotsStore) => T): T {
  return useSyncExternalStore(
    useBotsStore.subscribe,
    () => selector(useBotsStore.getState()),
    () => selector(useBotsStore.getState()),
  );
}

/** Mirrors `capabilities.bots` from the app shell so Bot surfaces never fire RPCs before it is known. */
export function useBotCapabilityMirror(): void {
  const { environments } = useEnvironments();
  const botEnvironments = filterBotCapableEnvironments(
    environments.map((environment) => ({
      environment,
      capabilities: environment.serverConfig?.environment.capabilities,
    })),
  ).map((entry) => entry.environment);
  const botCapableIds = botEnvironments.map((environment) => environment.environmentId);
  const setCapableEnvironmentIdsEvent = useEffectEvent(
    (nextCapableIds: ReadonlyArray<EnvironmentId>) => {
      useBotsStore.getState().setBotCapableEnvironments(nextCapableIds);
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors `capabilities.bots` into the external bots store from the app shell
  useEffect(() => {
    const current = useBotsStore.getState().botCapableEnvironmentIds;
    const unchanged =
      current !== null &&
      current.length === botCapableIds.length &&
      current.every((id, index) => String(id) === String(botCapableIds[index]));
    if (!unchanged) {
      setCapableEnvironmentIdsEvent(botEnvironments.map((env) => env.environmentId));
    }
  }, [botCapableIds, botEnvironments]);
}

interface BotsControllerEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection?: { readonly phase: string } | null | undefined;
  readonly serverConfig?: {
    readonly environment: {
      readonly capabilities?: { readonly bots?: boolean } | null;
    };
  } | null;
}

interface BotsControllerInput {
  readonly environments: ReadonlyArray<BotsControllerEnvironmentInput>;
  readonly isReady: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly machineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly visibleThreads: ReturnType<typeof useVisibleThreadShells>;
}

export function useBotsController() {
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const machineById = useEnvironmentMachines();
  const visibleThreads = useVisibleThreadShells();
  return useBotsControllerWithInput({
    environments,
    isReady,
    primaryEnvironmentId,
    connectedEnvironmentIds,
    machineById,
    visibleThreads,
  });
}

function useBotsControllerWithInput(input: BotsControllerInput) {
  const {
    environments,
    isReady,
    primaryEnvironmentId,
    connectedEnvironmentIds,
    machineById,
    visibleThreads,
  } = input;
  const controller = useBotsStore((state) => state.controller);
  const ui = useBotsStore((state) => state.ui);
  const aggregatedBots = useBotsStore((state) => state.aggregatedBots);
  const aggregatedLoading = useBotsStore((state) => state.aggregatedLoading);
  const view = ui.view;
  const selectedBotId = controller.selectedBotId;
  const environmentId = controller.environmentId;
  const status = controller.status;
  const disabled = controller.disabled;

  const connected = new Set(connectedEnvironmentIds);
  const botEnvironments = filterBotCapableEnvironments(
    environments.map((environment) => ({
      environment,
      capabilities: environment.serverConfig?.environment.capabilities,
    })),
  ).map((entry) => entry.environment);
  const botCapableIds = botEnvironments.map((environment) => environment.environmentId);
  const botsSupported = botEnvironments.length > 0;
  const machines: BotMachineOption[] = botEnvironments.map((environment) => {
    const phase = environment.connection?.phase;
    return {
      environmentId: environment.environmentId,
      label: environment.label,
      connected: connected.has(environment.environmentId),
      connecting: phase === "connecting" || phase === "reconnecting",
      machine: machineById.get(environment.environmentId) ?? "server",
    };
  });
  const primaryBotCapable =
    primaryEnvironmentId !== null &&
    botCapableIds.some((id) => String(id) === String(primaryEnvironmentId));
  const fallbackEnvironmentId =
    (primaryBotCapable && primaryEnvironmentId !== null && connected.has(primaryEnvironmentId)
      ? primaryEnvironmentId
      : null) ??
    machines.find((machine) => machine.connected)?.environmentId ??
    null;

  const setEnvironmentEvent = useEffectEvent((nextEnvironmentId: EnvironmentId) => {
    useBotsStore.getState().setEnvironment(nextEnvironmentId);
  });
  const setCapableEnvironmentIdsEvent = useEffectEvent(
    (nextCapableIds: ReadonlyArray<EnvironmentId>) => {
      useBotsStore.getState().setBotCapableEnvironments(nextCapableIds);
    },
  );

  // Capability gating: official T3 servers omit `capabilities.bots`, so every Bot query and
  // surface stays off instead of firing failing Bot RPCs.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors `capabilities.bots` into the external bots store
  useEffect(() => {
    const current = useBotsStore.getState().botCapableEnvironmentIds;
    const unchanged =
      current !== null &&
      current.length === botCapableIds.length &&
      current.every((id, index) => String(id) === String(botCapableIds[index]));
    if (!unchanged) setCapableEnvironmentIdsEvent(botEnvironments.map((env) => env.environmentId));
  }, [botCapableIds, botEnvironments]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances each machine's read generation on reconnect so stale pre-disconnect reads are never reused
  useEffect(() => {
    const connectedKeys = new Set(connectedEnvironmentIds.map((id) => String(id)));
    const knownIds = new Map<string, EnvironmentId>();
    for (const machine of machines) {
      knownIds.set(String(machine.environmentId), machine.environmentId);
    }
    for (const id of connectedEnvironmentIds) {
      knownIds.set(String(id), id);
    }
    for (const key of observedEnvironmentConnected.keys()) {
      if (!connectedKeys.has(key)) observedEnvironmentConnected.set(key, false);
    }
    for (const [key, targetEnvironmentId] of knownIds) {
      const isConnected = connectedKeys.has(key);
      const previous = observedEnvironmentConnected.get(key);
      observedEnvironmentConnected.set(key, isConnected);
      if (isConnected && previous === false) {
        bumpEnvironmentConnectionGeneration(targetEnvironmentId);
      }
    }
  }, [connectedEnvironmentIds, machines]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- selects a connected default Bot-capable environment once the catalog is ready
  useEffect(() => {
    if (!isReady) return;
    if (
      environmentId !== null &&
      botCapableIds.some((id) => String(id) === String(environmentId))
    ) {
      return;
    }
    if (fallbackEnvironmentId === null) return;
    setEnvironmentEvent(fallbackEnvironmentId);
  }, [botCapableIds, environmentId, fallbackEnvironmentId, isReady]);

  // Keeps the machine switcher options available to the shared right-panel Bot home.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors connected environment machine options into the external bots store
  useEffect(() => {
    const current = useBotsStore.getState().machines;
    const unchanged =
      current.length === machines.length &&
      current.every(
        (machine, index) =>
          machine.environmentId === machines[index]?.environmentId &&
          machine.label === machines[index]?.label &&
          machine.connected === machines[index]?.connected &&
          machine.connecting === machines[index]?.connecting &&
          machine.machine === machines[index]?.machine,
      );
    if (!unchanged) useBotsStore.getState().setMachines(machines);
  }, [machines]);

  const syncConnected =
    botsSupported &&
    environmentId !== null &&
    botCapableIds.some((id) => String(id) === String(environmentId)) &&
    connectedEnvironmentIds.includes(environmentId);
  const autoReloadedEnvironmentId = useRef<EnvironmentId | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reloads the external bots store after reconnect or an idle/error startup state
  useEffect(() => {
    if (environmentId === null) {
      autoReloadedEnvironmentId.current = null;
      return;
    }
    const envKey = String(environmentId);
    const previousConnected = observedSyncConnectedByEnvironment.get(envKey);
    observedSyncConnectedByEnvironment.set(envKey, syncConnected);
    if (!syncConnected) {
      autoReloadedEnvironmentId.current = null;
      return;
    }
    if (previousConnected === false) {
      advanceConnectionGeneration();
      autoReloadedEnvironmentId.current = environmentId;
      void useBotsStore.getState().reload();
      return;
    }
    const current = useBotsStore.getState().controller;
    if (current.environmentId !== environmentId || current.status === "loading") return;
    if (current.status === "ready") {
      autoReloadedEnvironmentId.current = null;
    }
    if (
      (previousConnected === undefined || status === "idle" || status === "error") &&
      autoReloadedEnvironmentId.current !== environmentId
    ) {
      autoReloadedEnvironmentId.current = environmentId;
      void useBotsStore.getState().reload();
    }
  }, [environmentId, status, syncConnected]);
  const connectedBotMachineKey = machines
    .filter((machine) => machine.connected)
    .map((machine) => `${String(machine.environmentId)}:${machine.label}`)
    .join("|");
  const aggregatedRefreshKey = `${botsSupported ? "1" : "0"}|${connectedBotMachineKey}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aggregates Bots across connected Bot-capable machines whenever that machine list changes
  useEffect(() => {
    if (aggregatedRefreshKey !== "") {
      void useBotsStore.getState().loadAggregatedBots();
    }
  }, [aggregatedRefreshKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes aggregated Bots across connected machines when the window regains focus or reconnects
  useEffect(() => {
    if (!botsSupported) return;
    const refreshAggregated = () => {
      void useBotsStore.getState().loadAggregatedBots();
    };
    window.addEventListener("focus", refreshAggregated);
    window.addEventListener("online", refreshAggregated);
    return () => {
      window.removeEventListener("focus", refreshAggregated);
      window.removeEventListener("online", refreshAggregated);
    };
  }, [botsSupported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs incremental bot changes polling while the selected environment is connected
  useEffect(() => {
    if (!syncConnected) return;
    const stop = useBotsStore.getState().startBotChangesSync();
    const pollNow = () => {
      void useBotsStore.getState().pollBotChanges();
    };
    window.addEventListener("focus", pollNow);
    window.addEventListener("online", pollNow);
    return () => {
      stop();
      window.removeEventListener("focus", pollNow);
      window.removeEventListener("online", pollNow);
    };
  }, [syncConnected]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted Bot folders while the selected environment is connected
  useEffect(() => {
    if (!syncConnected || environmentId === null) return;
    void useBotsStore.getState().loadFolders();
  }, [environmentId, syncConnected]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes group-backed member chat threads so plain thread lists hide newly created group executions
  useEffect(() => {
    if (!botsSupported) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void useBotsStore.getState().refreshKnownGroupChats();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [botsSupported]);

  const scanCandidates = visibleThreads
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.archivedAt === null &&
        thread.deletedAt === null,
    )
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, 24);
  const botsKey = controller.shell.bots
    .map((bot) => `${bot.id}:${bot.status}:${bot.updatedAt}`)
    .join(",");
  const workerScanKey =
    !botsSupported ||
    view !== "workers" ||
    environmentId === null ||
    status !== "ready" ||
    disabled ||
    scanCandidates.length === 0
      ? null
      : JSON.stringify([
          environmentId,
          botsKey,
          scanCandidates.map((thread) => [
            thread.id,
            thread.updatedAt,
            thread.runtime?.status ?? null,
            thread.settledOverride,
            thread.hasPendingApprovals,
            thread.hasPendingUserInput,
            thread.blockedOnThreadWait === true,
            thread.title,
          ]),
        ]);

  const startWorkerScan = useEffectEvent(() => {
    const current = useBotsStore.getState();
    workerScanThreads = scanCandidates;
    if (workerScanKey === null || current.controller.workerScanKey === workerScanKey) return;
    void current.scanWorkers(workerScanKey);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes worker control state from the environment RPC when the worker view input changes
  useEffect(() => {
    if (workerScanKey === null) return;
    startWorkerScan();
  }, [workerScanKey]);

  const rescanWorkers = () => {
    if (workerScanKey === null) return;
    workerScanThreads = scanCandidates;
    void useBotsStore.getState().scanWorkers(`${workerScanKey}:manual`);
  };

  return {
    controller,
    ui,
    machines,
    aggregatedBots,
    aggregatedLoading,
    view,
    botsSupported,
    selectedBotId,
    environmentId,
    settingsDrawerOpen: ui.settingsDrawerOpen,
    settingsDrawerTab: ui.settingsDrawerTab,
    setEnvironment: (nextEnvironmentId: EnvironmentId) => {
      if (!botCapableIds.some((id) => String(id) === String(nextEnvironmentId))) return;
      useBotsStore.getState().setEnvironment(nextEnvironmentId);
    },
    reload: () => {
      if (!botsSupported) return Promise.resolve();
      return useBotsStore.getState().reload();
    },
    rescanWorkers,
    selectBot: (botId: BotId | null) => useBotsStore.getState().selectBot(botId),
    selectBotInEnvironment: (targetEnvironmentId: EnvironmentId, botId: BotId) =>
      useBotsStore.getState().selectBotInEnvironment(targetEnvironmentId, botId),
    openCreateDialog: () => useBotsStore.getState().openCreateDialog(),
    closeCreateDialog: () => useBotsStore.getState().closeCreateDialog(),
    openHandToBot: (thread: ScopedThreadRef, title: string | null) =>
      useBotsStore.getState().openHandToBot(thread, title),
    closeHandToBot: () => useBotsStore.getState().closeHandToBot(),
    openSettingsDrawer: (tab?: BotSettingsDrawerTab) =>
      useBotsStore.getState().openSettingsDrawer(tab),
    closeSettingsDrawer: () => useBotsStore.getState().closeSettingsDrawer(),
    setView: (nextView: BotsSidebarView) => useBotsStore.getState().setView(nextView),
    setWorkerQuery: (query: string) => useBotsStore.getState().setWorkerQuery(query),
    setNotice: (notice: string | null) => useBotsStore.getState().setNotice(notice),
    clearSelectedBot: () => useBotsStore.getState().selectBot(null),
  };
}

export const __testing = {
  useBotsControllerWithInput,
  createInitialBotsControllerState,
  hasBotThreadId,
  reduceBotsControllerState,
  createMemoryEditorState,
  reduceMemoryEditorState,
  switchSidebarView,
  botSummaryFromRecord,
  needsFromBotNow,
  botItemSummaryFromView,
  threadControlToWorker,
  classifyBotRpcFailure,
  disabledBotsMessage,
};
