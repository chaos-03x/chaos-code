import {
  BotRuntimeError,
  BotWsRpcGroup,
  type BotActionTraceView,
  type BotConnectorsLarkCancelQrInput,
  type BotConnectorsLarkCancelQrResult,
  type BotConnectorsLarkPollQrInput,
  type BotConnectorsLarkPollQrResult,
  type BotConnectorsLarkStartQrInput,
  type BotConnectorsLarkStartQrResult,
  type BotConnectorsTelegramSetupInput,
  type BotConnectorsTelegramSetupResult,
  type BotHomeWriteIntentView,
  type BotResourceChangeView,
  type BotUndeliveredResultView,
  type BotWorkspaceSnapshotView,
  type BotWorkerStopInput,
} from "@t3tools/contracts/rpc";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
} from "@t3tools/contracts/environment";
import type {
  BotCreateInput,
  BotItemAssignmentEvent,
  BotItemLegacyAlias,
  BotItemReassignTarget,
  BotNeedSummary,
  BotSummary,
  BotTemplateCategory,
  BotTemplateSummary,
  BotWebhookView,
} from "@t3tools/contracts/bots";
import { BotId } from "@t3tools/contracts/botMcp";
import { EnvironmentId, ThreadId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  appendClientAnalyticsParams,
  RemoteEnvironmentAuthorization,
} from "@t3tools/client-runtime/authorization";
import {
  connectionRouteId,
  connectionRoutes,
  CredentialStore,
  credentialConnectionId,
  EnvironmentNotRegisteredError,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
  type ConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import {
  BOT_WS_METHODS,
  BOT_WORKSPACE_WS_METHODS,
  aggregateBotsAcrossEnvironments,
  botChangesSyncRpcError,
  botGroupMessageIntentKey,
  botGroupMergeMessages,
  botGroupNamedBotKey,
  botHomeAuthorityRebindFailureMessage,
  botHomeWriteIntentAbandon,
  botHomeWriteIntentRetry,
  botHomeWriteIntentsList,
  closedBotHomeWriteIntents,
  buildBotCreateDraft,
  buildBotHomeAuthorityRebindDraft,
  computeGlobalNeedsYouBadge,
  configureKnownBotThreadStorage,
  createBotChangesSync,
  createBotEnvironmentController,
  createBotIdempotencyRegistry,
  createBotRpcClientPool,
  environmentSupportsBots,
  filterTemplatesByCategoryAndQuery,
  isBotGroupTopicNotFoundFailure,
  isBotRpcTransportFailure,
  loadBotWorkspaceSnapshot,
  normalizeBotRpcSocketUrl,
  observeKnownBotChats,
  observeKnownBotGroupChats,
  openBotHomeWriteIntents,
  planBotGroupThreadDelete,
  reconcileKnownBotIds,
  recordedHomeMachineIdFromText,
  rememberKnownBotChat,
  resolveBotGroupActiveThread,
  resolveBotMascotActivityFromTurnItem,
  sameBotGroupScope,
  botGroupEarliestSequence as sharedBotGroupEarliestSequence,
  botGroupNextAfterSequence as sharedBotGroupNextAfterSequence,
  botGroupThreadHasActiveReplies,
  type AggregatedBotEntry,
  type BotChangesSync,
  type BotCreateDraftInput,
  type BotEnvironmentController,
  type BotMascotActivity,
  type BotMascotTurnItemSignal,
  type BotRequestToken,
  type BotRpcConnectionResolution,
  type BotRpcPooledClient,
  type BotWorkspaceRpcInvoke,
} from "@t3tools/client-runtime/bots";
import { msg, mSource } from "gt-react-native";
import { provideAtomRuntime } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { useEffect, useRef, useState } from "react";

import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig, useServerConfigs } from "../../state/entities";
import { useQuietVisibleTurnItems } from "../../state/use-thread-detail";
import { useWorkspaceEnvironments } from "../../state/workspace";
import {
  botChangeTouchesBot,
  botChatThreadState,
  botConnectorAccountSummaryFromView,
  botCreateFailureKind,
  botErrorMessage,
  botGroupEarliestSequence,
  botGroupScopeMatches,
  botSideChatsFromViews,
  botSummaryFromRecord,
  botSuggestionAcceptOutcome,
  botThreadHomeRouteTarget,
  botWaitAnswerIntentKey,
  botWorkerBindingsFromViews,
  botWorkerBindingId,
  botWorkerKey,
  botWorkerSummariesFromViews,
  botCreateInputFromDraft,
  mergeBotGroupMessages,
  nextBotGroupAfterSequence,
  resolveBotEnvironmentId,
  resolveBotReconfirmTargetEnvironmentId,
  BOT_GROUP_MESSAGE_OPERATION,
  BOT_WAIT_ANSWER_OPERATION,
  botCoordinatorStateFromSwitch,
  botSwitchGateAfterPreflight,
  botSwitchGateAfterSwitch,
  botSwitchInitiateBlockedReason,
  buildBotActionRecheckRequest,
  buildBotAutomationCancelRunPayload,
  buildBotAutomationDeletePayload,
  buildBotAutomationListRunsPayload,
  buildBotAutomationUpsertPayload,
  buildBotBackupCreatePayload,
  buildBotBackupVerifyPayload,
  buildBotChatEnsureReadyRequest,
  buildBotChatHistoryPayload,
  buildBotConnectorConnectPayload,
  buildBotConnectorDisconnectPayload,
  BOT_CONNECTORS_TELEGRAM_SETUP_METHOD,
  buildBotCreateRequest,
  buildBotCustomTemplateSavePayload,
  buildBotFolderDeletePayload,
  buildBotFolderUpsertPayload,
  buildBotGroupCreatePayload,
  buildBotGroupMemberAddPayload,
  buildBotGroupMemberRemovePayload,
  buildBotGroupMembersListPayload,
  buildBotGroupMessagePayload,
  buildBotGroupRunStopPayload,
  buildBotGroupThreadPayload,
  buildBotHandoffThreadPayload,
  buildBotImportApplyPayload,
  buildBotImportPlanPayload,
  buildBotProfileUpdatePayload,
  buildBotProactiveSavePayload,
  buildBotSwitchCancelPayload,
  buildBotSwitchCommitPayload,
  buildBotSwitchInitiatePayload,
  buildBotSwitchMovePayload,
  buildBotSwitchPreflightPayload,
  buildBotSwitchReconfirmPayload,
  buildBotTidyUpUndoPayload,
  buildBotWaitAnswerPayload,
  deviceTimeZone,
  isBotsDisabledError,
  openBotSuggestions,
  removeBotSuggestion,
  sortBotFolders,
  sortMobileBots,
  tidyRevisionIdFromRun,
  toBotRpcFailure,
  upsertBotActionTrace,
  upsertBotAutomationView,
  upsertBotConnectorAccount,
  upsertBotFolder,
  upsertBotGroupThreadView,
  upsertBotGroupView,
  type BotAutomationDraftInput,
  type BotChatThreadTarget,
  type BotConnectorAccountSummary,
  type BotConnectorConnectDraftInput,
  type BotCustomTemplateSaveDraftInput,
  type BotFolderUpsertDraftInput,
  type BotGroupActiveScope,
  type BotGroupCreateDraftInput,
  type BotGroupScopeToken,
  type BotHomeRouteTarget,
  type BotProfileUpdateDraftInput,
  type BotThreadBindingLike,
  type BotProactiveLookAroundDraft,
  type BotProactiveTidyUpDraft,
  type BotRpcFailure,
  type BotSwitchGateState,
  type BotVersionConflict,
  type BotWaitDecisionInput,
  type MobileBotWorkerSummary,
} from "./botLogic";
import { mobileKnownBotThreadStorage } from "./knownBotThreadsStorage";

configureKnownBotThreadStorage(mobileKnownBotThreadStorage);

type ConnectionRuntimeModule = typeof import("../../connection/runtime");
let connectionRuntimeModule: Promise<ConnectionRuntimeModule> | null = null;
const loadConnectionRuntime = (): Promise<ConnectionRuntimeModule> =>
  (connectionRuntimeModule ??= import("../../connection/runtime"));

const SOCKET_OPEN_TIMEOUT = "15 seconds";
const SOCKET_PING_TIMEOUT = "15 seconds";

interface MobileBotSocketAuthorization {
  readonly socketUrl: string;
  readonly socketHeaders?: Readonly<Record<string, string>>;
}

const botProtocolLayer = (authorized: MobileBotSocketAuthorization) =>
  Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({
      pingTimeout: SOCKET_PING_TIMEOUT,
      retryTransientErrors: false,
      retryPolicy: Schedule.recurs(0),
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.unwrap(
          Effect.map(Socket.WebSocketConstructor, (webSocketConstructor) =>
            Socket.layerWebSocket(authorized.socketUrl, {
              openTimeout: SOCKET_OPEN_TIMEOUT,
              ...(authorized.socketHeaders === undefined
                ? {}
                : { headers: authorized.socketHeaders }),
            }).pipe(
              Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)),
            ),
          ),
        ),
        RpcSerialization.layerJson,
      ),
    ),
  );

const openBotRpcClient = Effect.fn("openBotRpcClient")(function* (
  authorized: MobileBotSocketAuthorization,
) {
  const scope = yield* Scope.make("sequential");
  return yield* Effect.gen(function* () {
    const protocolContext = yield* Layer.buildWithScope(botProtocolLayer(authorized), scope);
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

export type BotRpcClient = Effect.Success<ReturnType<typeof openBotRpcClient>>["rpcClient"];
type BotGetResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.get]>>;
type BotUpdateResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.update]>>;
type BotCreateResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.create]>>;
type BotDeleteResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.delete]>>;
type BotCopyResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.copy]>>;
type BotTemplatesResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.templatesList]>
>;
type BotHomeChatResetResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.homeChatReset]>
>;
type BotSideChatOpenResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.sideChatOpen]>
>;
type BotSideChatCloseResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.sideChatClose]>
>;
type BotItemsResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemList]>>;
type BotItemGetResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemGet]>>;
type BotItemReassignResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemReassign]>
>;
type BotChatsListResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.chatsList]>>;
type BotItemCreateResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemCreate]>
>;
type BotItemUpdateResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemUpdate]>
>;
type BotItemCommentResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.itemCommentAdd]>
>;
type BotWaitUpsertResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.waitUpsert]>
>;
type BotWaitResolveResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.waitResolve]>
>;
type BotNowResult = Effect.Success<ReturnType<BotRpcClient[typeof BOT_WS_METHODS.nowGet]>>;
type BotHomeFileReadResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.homeFileRead]>
>;
type BotHomeFileWriteResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.homeFileWrite]>
>;
type BotMemoryRevisionsResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.memoryRevisionsList]>
>;
type BotMemoryUndoResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.memoryRevisionUndo]>
>;
type BotThreadControlResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.threadControlGet]>
>;
type BotHandoffThreadResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.handoffThread]>
>;
type BotWorkerStopResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.workersStop]>
>;
type BotAutomationsListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsList]>
>;
type BotAutomationUpsertResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsUpsert]>
>;
type BotAutomationPauseResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsPause]>
>;
type BotAutomationResumeResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsResume]>
>;
type BotAutomationRunNowResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsRunNow]>
>;
type BotConnectorsListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.connectorsList]>
>;
type BotConnectorsConnectResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.connectorsConnect]>
>;
type BotConnectorsDisconnectResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.connectorsDisconnect]>
>;
type BotFoldersListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.foldersList]>
>;
type BotFoldersUpsertResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.foldersUpsert]>
>;
type BotFoldersDeleteResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.foldersDelete]>
>;
type BotProactiveGetResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.proactiveGet]>
>;
type BotProactiveSaveResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.proactiveSave]>
>;
type BotProactiveRunNowResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.proactiveRunNow]>
>;
type BotSuggestionsListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.suggestionsList]>
>;
type BotSuggestionsDismissResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.suggestionsDismiss]>
>;
type BotTidyUpUndoResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.tidyUpUndo]>
>;
type BotGroupsListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsList]>
>;
type BotSwitchStatusResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.switchStatus]>
>;
type BotGroupThreadsListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsThreadsList]>
>;
type BotGroupMessagesListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsMessagesList]>
>;
type BotWaitAnswerResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.waitsAnswer]>
>;
type BotActionRecheckResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.actionsRecheck]>
>;
type BotChatEnsureReadyResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.chatsEnsureReady]>
>;
type BotBackupRestoreResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.backupRestore]>
>;
type BotGroupsCreateResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsCreate]>
>;
type BotGroupsThreadNewResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsThreadNew]>
>;
type BotGroupsThreadDeleteResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsThreadDelete]>
>;
type BotGroupsMessageSendResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsMessageSend]>
>;
type BotGroupsRunStopResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsRunStop]>
>;
type BotSwitchPreflightResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.switchPreflight]>
>;
type BotSwitchInitiateResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.switchInitiate]>
>;
type BotSwitchCommitResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.switchCommit]>
>;
type BotSwitchMoveResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.switchMove]>
>;
type BotSwitchCancelResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.switchCancel]>
>;
type BotSwitchReconfirmResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.switchReconfirm]>
>;
type BotHomeAuthorityRebindResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.homeAuthorityRebind]>
>;
type BotBackupCreateResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.backupCreate]>
>;
type BotBackupVerifyResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.backupVerify]>
>;
type BotImportPlanResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.importPlan]>
>;
type BotImportApplyResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.importApply]>
>;
type BotCustomTemplatesResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.templatesListCustom]>
>;
type BotTemplateSaveResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.templatesSave]>
>;
type BotTemplateDeleteResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.templatesDelete]>
>;
type BotAutomationDeleteResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsDelete]>
>;
type BotAutomationCancelRunResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsCancelRun]>
>;
type BotAutomationListRunsResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.automationsListRuns]>
>;
type BotWebhookGetResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.webhooksGet]>
>;
type BotWebhookMutationResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.webhooksCreate]>
>;
type BotWebhookDeleteResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.webhooksDelete]>
>;
type BotGroupMembersListResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsMembersList]>
>;
type BotGroupMembersAddResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsMembersAdd]>
>;
type BotGroupMembersRemoveResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.groupsMembersRemove]>
>;
type BotChatHistoryResult = Effect.Success<
  ReturnType<BotRpcClient[typeof BOT_WS_METHODS.chatsHistory]>
>;

export type BotRecordView = BotGetResult["bot"];
export type BotChatView = BotGetResult["homeChat"];
export type BotItemView = BotItemsResult["items"][number];
export type BotNowView = BotNowResult;
export type BotWaitView = BotWaitResolveResult["wait"];
/** A wait row plus the version an answer's result reports, which the list view omits. */
export type MobileBotWaitRow = BotWaitView & { readonly version?: number };
export type BotCommentView = BotItemCommentResult["comment"];
export type BotHomeFileView = BotHomeFileReadResult;
export type BotMemoryRevisionView = BotMemoryRevisionsResult["revisions"][number];
export type BotThreadControlView = BotThreadControlResult;
export type BotHandoffResultView = BotHandoffThreadResult;
export type BotWorkerStopResultView = BotWorkerStopResult;
export type BotAutomationView = BotAutomationsListResult["automations"][number];
export type BotAutomationRunView = BotAutomationListRunsResult["runs"][number];
export type BotAutomationRunsPageResult = BotAutomationListRunsResult;
export type BotCustomTemplateView = BotCustomTemplatesResult["templates"][number];
export type BotCustomTemplatesPageResult = BotCustomTemplatesResult;
export type BotTemplateSaveResultView = BotTemplateSaveResult;
export type BotTemplateDeleteResultView = BotTemplateDeleteResult;
export type BotAutomationDeleteResultView = BotAutomationDeleteResult;
export type BotAutomationCancelRunResultView = BotAutomationCancelRunResult;
export type BotWebhookMutationResultView = BotWebhookMutationResult;
export type BotWebhookDeleteResultView = BotWebhookDeleteResult;
export type BotGroupMemberView = BotGroupMembersListResult["members"][number];
export type BotGroupMembersPageResult = BotGroupMembersListResult;
export type BotGroupMemberAddResultView = BotGroupMembersAddResult;
export type BotGroupMemberRemoveResultView = BotGroupMembersRemoveResult;
export type BotChatHistorySegmentView = BotChatHistoryResult["segments"][number];
export type BotChatHistoryPageResult = BotChatHistoryResult;
export type BotConnectorAccountView = BotConnectorsListResult["accounts"][number];
export type BotFolderView = BotFoldersListResult["folders"][number];
export type BotProactiveSettingsView = BotProactiveGetResult;
export type BotProactiveRunResultView = BotProactiveRunNowResult;
export type BotSuggestionView = BotSuggestionsListResult["suggestions"][number];
export type BotTidyUpUndoResultView = BotTidyUpUndoResult;
export type BotGroupView = BotGroupsListResult["groups"][number];
export type BotGroupThreadView = BotGroupsThreadNewResult["thread"];
export type BotGroupThreadDeleteView = BotGroupsThreadDeleteResult;
export type BotGroupRouteView = BotGroupsMessageSendResult;
export type BotGroupMessageView = BotGroupMessagesListResult["messages"][number];
export type BotGroupThreadsPageResult = BotGroupThreadsListResult;
export type BotGroupMessagesPageResult = BotGroupMessagesListResult;
export type BotGroupRunStopView = BotGroupsRunStopResult;
export type BotPreflightReportView = BotSwitchPreflightResult;
export type BotCoordinatorSwitchView = BotSwitchInitiateResult;
export type BotCoordinatorStateView = NonNullable<BotSwitchStatusResult>;
export type BotBackupManifestView = BotBackupCreateResult;
export type BotBackupVerificationView = BotBackupVerifyResult;
export type BotImportPlanView = BotImportPlanResult;
export type BotImportApplyResultView = BotImportApplyResult;

export type BotCallResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: BotRpcFailure };

export type MobileBotWebhookTarget = string | { readonly automationId: string };

export interface MobileBotWebhookCreateInput {
  readonly automationId: string;
  readonly chatId?: string | null | undefined;
  readonly hmacSecret?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface MobileBotWebhookSignatureUpdateInput {
  readonly automationId: string;
  readonly hmacEnabled: boolean;
  readonly hmacSecret?: string | undefined;
  readonly rotateSecret?: boolean | undefined;
}

function botWebhookAutomationId(target: MobileBotWebhookTarget): string {
  return (typeof target === "string" ? target : target.automationId).trim();
}

function botWebhookRequestKey(botId: BotId, automationId: string): string {
  return `bot-home:webhook:${String(botId)}:${automationId}`;
}

function withBotProtocolParams(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.searchParams.set(
    CLIENT_CAPABILITIES_QUERY_PARAM,
    [SETTINGS_SECRET_REFERENCES_CAPABILITY, HTTP_USAGE_LIMIT_SOURCES_CAPABILITY].join(","),
  );
  return url.toString();
}

export function orderBotConnectionRoutes(
  entry: ConnectionCatalogEntry,
  preparedTarget: ConnectionTarget | undefined,
): ReadonlyArray<ConnectionRoute> {
  const routes = connectionRoutes(entry);
  if (preparedTarget === undefined) return routes;
  const activeRouteId = connectionRouteId(preparedTarget);
  const activeIndex = routes.findIndex(
    (route) => connectionRouteId(route.target) === activeRouteId,
  );
  if (activeIndex <= 0) return routes;
  const active = routes[activeIndex];
  if (active === undefined) return routes;
  return [active, ...routes.slice(0, activeIndex), ...routes.slice(activeIndex + 1)];
}

const SSH_BOT_ROUTE_UNSUPPORTED_MESSAGE =
  "SSH environments cannot send bot requests from this device.";
const isBotRuntimeError = Schema.is(BotRuntimeError);

const authorizeBotSocketRoute = Effect.fn("authorizeBotSocketRoute")(function* (
  environmentId: EnvironmentId,
  route: ConnectionRoute,
  remote: RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"],
) {
  const target = route.target;
  switch (target._tag) {
    case "PrimaryConnectionTarget": {
      const auth = yield* ClientCapabilities.PrimaryEnvironmentAuth;
      const bearerToken = yield* auth.bearerToken;
      if (Option.isNone(bearerToken)) {
        const presentation = yield* ClientCapabilities.ClientPresentation;
        const url = new URL(target.wsBaseUrl);
        if (url.pathname === "" || url.pathname === "/") url.pathname = "/ws";
        yield* appendClientAnalyticsParams(url, presentation.metadata, "direct");
        return {
          socketUrl: withBotProtocolParams(url.toString()),
          socketHeaders: undefined as Readonly<Record<string, string>> | undefined,
        };
      }
      const authorized = yield* remote.authorizeBearer({
        expectedEnvironmentId: environmentId,
        httpBaseUrl: target.httpBaseUrl,
        wsBaseUrl: target.wsBaseUrl,
        bearerToken: bearerToken.value,
        connectionMethod: "direct",
      });
      return {
        socketUrl: withBotProtocolParams(authorized.socketUrl),
        socketHeaders: authorized.socketHeaders,
      };
    }
    case "BearerConnectionTarget": {
      const profile = Option.getOrUndefined(route.profile);
      if (profile === undefined || profile._tag !== "BearerConnectionProfile") {
        return yield* new BotRuntimeError({
          message: "The saved connection profile is missing or invalid.",
        });
      }
      if (profile.environmentId !== environmentId) {
        return yield* new BotRuntimeError({
          message: "The saved connection profile belongs to another environment.",
        });
      }
      if (profile.authorization === "t3-connect") {
        const authorizedSocket = yield* remote.authorizeDpop({
          expectedEnvironmentId: environmentId,
          directEndpoint: {
            httpBaseUrl: profile.httpBaseUrl,
            wsBaseUrl: profile.wsBaseUrl,
          },
        });
        const authorized =
          "withTicket" in authorizedSocket ? yield* authorizedSocket.withTicket : authorizedSocket;
        return {
          socketUrl: withBotProtocolParams(authorized.socketUrl),
          socketHeaders: authorized.socketHeaders,
        };
      }
      const credentials = yield* CredentialStore.ConnectionCredentialStore;
      const credential = yield* credentials.get(credentialConnectionId(target.connectionId));
      if (Option.isNone(credential)) {
        return yield* new BotRuntimeError({
          message: "The saved credential for this environment is missing.",
        });
      }
      const authorizedSocket =
        credential.value._tag === "DpopConnectionCredential"
          ? yield* remote.authorizeDirectDpop({
              expectedEnvironmentId: environmentId,
              connectionId: credentialConnectionId(target.connectionId),
              httpBaseUrl: profile.httpBaseUrl,
              wsBaseUrl: profile.wsBaseUrl,
            })
          : yield* remote.authorizeBearer({
              expectedEnvironmentId: environmentId,
              httpBaseUrl: profile.httpBaseUrl,
              wsBaseUrl: profile.wsBaseUrl,
              bearerToken: credential.value.token,
              connectionMethod: "direct",
            });
      const authorized =
        "withTicket" in authorizedSocket ? yield* authorizedSocket.withTicket : authorizedSocket;
      return {
        socketUrl: withBotProtocolParams(authorized.socketUrl),
        socketHeaders: authorized.socketHeaders,
      };
    }
    case "RelayConnectionTarget": {
      const authorizedSocket = yield* remote.authorizeDpop({
        expectedEnvironmentId: environmentId,
      });
      const authorized =
        "withTicket" in authorizedSocket ? yield* authorizedSocket.withTicket : authorizedSocket;
      return {
        socketUrl: withBotProtocolParams(authorized.socketUrl),
        socketHeaders: authorized.socketHeaders,
      };
    }
    case "SshConnectionTarget": {
      return yield* new BotRuntimeError({
        message: SSH_BOT_ROUTE_UNSUPPORTED_MESSAGE,
      });
    }
  }
});

type BotSocketAuthorizationError = Effect.Error<ReturnType<typeof authorizeBotSocketRoute>>;

function isSshBotRouteUnsupportedError(error: BotSocketAuthorizationError): boolean {
  return isBotRuntimeError(error) && error.message === SSH_BOT_ROUTE_UNSUPPORTED_MESSAGE;
}

export const freshBotSocketAuthorization = Effect.fn("freshBotSocketAuthorization")(function* (
  environmentId: EnvironmentId,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
  if (entry === undefined) {
    return yield* new EnvironmentNotRegisteredError({ environmentId });
  }
  const prepared = yield* registry
    .run(
      environmentId,
      Effect.flatMap(EnvironmentSupervisor.EnvironmentSupervisor, (supervisor) =>
        SubscriptionRef.get(supervisor.prepared),
      ),
    )
    .pipe(Effect.orElseSucceed(() => Option.none<PreparedConnection>()));
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
  const routes = orderBotConnectionRoutes(entry, Option.getOrUndefined(prepared)?.target);
  const failures: Array<BotSocketAuthorizationError> = [];
  for (const route of routes) {
    const outcome = yield* authorizeBotSocketRoute(environmentId, route, remote).pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (authorized) => ({ ok: true as const, authorized }),
      }),
    );
    if (outcome.ok) return outcome.authorized;
    failures.push(outcome.error);
  }
  const failure = failures.find((error) => !isSshBotRouteUnsupportedError(error)) ?? failures[0];
  if (failure === undefined) {
    return yield* new BotRuntimeError({
      message: "No connection route is available for this environment.",
    });
  }
  return yield* failure;
});

export { createBotRpcClientPool, isBotRpcTransportFailure, normalizeBotRpcSocketUrl };

function socketHeadersKey(headers: Readonly<Record<string, string>> | undefined): string {
  if (headers === undefined) return "";
  return Object.keys(headers)
    .sort()
    .map((key) => `${key}:${headers[key] ?? ""}`)
    .join("\n");
}

async function resolveMobileBotRpcConnection(
  environmentId: EnvironmentId,
): Promise<BotRpcConnectionResolution<MobileBotSocketAuthorization, BotRpcFailure>> {
  const program = Effect.gen(function* () {
    const authorized = yield* freshBotSocketAuthorization(environmentId);
    const socketHeaders = authorized.socketHeaders;
    return {
      ok: true as const,
      connection: {
        socketUrl: authorized.socketUrl,
        ...(socketHeaders === undefined ? {} : { socketHeaders }),
      },
      wsUrl: normalizeBotRpcSocketUrl(authorized.socketUrl),
      authKey: socketHeadersKey(socketHeaders),
    };
  });
  const { connectionAtomRuntime } = await loadConnectionRuntime();
  const exit = await Effect.runPromiseExit(
    provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(program),
  );
  return Exit.isSuccess(exit)
    ? exit.value
    : { ok: false, error: toBotRpcFailure(Cause.squash(exit.cause)) };
}

async function openMobileBotRpcClient(
  _environmentId: EnvironmentId,
  authorized: MobileBotSocketAuthorization,
): Promise<BotRpcPooledClient<BotRpcClient, Scope.Closeable>> {
  const { connectionAtomRuntime } = await loadConnectionRuntime();
  const exit = await Effect.runPromiseExit(
    provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(openBotRpcClient(authorized)),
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

const mobileBotRpcPool = createBotRpcClientPool<
  MobileBotSocketAuthorization,
  BotRpcClient,
  BotRpcFailure,
  Scope.Closeable
>({
  resolveConnection: resolveMobileBotRpcConnection,
  openClient: openMobileBotRpcClient,
  classifyFailure: toBotRpcFailure,
  isTransportFailure: isBotRpcTransportFailure,
});

// The guards and the create registry live at module scope so hooks stay compiler-friendly: a
// delayed answer from another environment or bot can never overwrite the one now selected.
const botListGuard = createBotEnvironmentController();
const botHomeGuard = createBotEnvironmentController();
const botTemplateGuard = createBotEnvironmentController();
const botCreateRequests = createBotIdempotencyRegistry();
// One answer per wait intent: a retried tap replays the first decision instead of answering twice.
const botWaitAnswers = createBotIdempotencyRegistry();
// One request id per group message intent: the wire carries it, so a retried send replays
// server-side instead of posting the same text twice.
const botGroupMessages = createBotIdempotencyRegistry();
// One request id per move intent: a retried move asks the server for its stored result.
const botSwitchMoves = createBotIdempotencyRegistry();
// One request id per status toggle intent: a retried pause/resume replays instead of repeating.
const botStatusUpdates = createBotIdempotencyRegistry();
// One request id per reassignment submission: a retried tap replays server-side instead of duplicating.
const botItemReassignments = createBotIdempotencyRegistry();
// A second tap on Send joins the first in-flight RPC instead of posting the same text twice.
interface InFlightBotGroupSend {
  promise: Promise<BotCallResult<BotGroupsMessageSendResult> | null>;
  apply: (result: BotCallResult<BotGroupsMessageSendResult>) => void;
}
const botGroupMessageSends = new Map<string, InFlightBotGroupSend>();

type BotChangesListener = (changes: ReadonlyArray<BotResourceChangeView>) => void;
type BotChangesResetListener = () => void;
type BotChangesErrorListener = (message: string) => void;
const botChangesListeners = new Set<BotChangesListener>();
const botChangesResetListeners = new Set<BotChangesResetListener>();
const botChangesErrorListeners = new Set<BotChangesErrorListener>();
const botSummaryRefreshListeners = new Set<() => void>();

function notifyBotSummaryRefresh(): void {
  for (const listener of Array.from(botSummaryRefreshListeners)) listener();
}

function subscribeBotSummaryRefresh(listener: () => void): () => void {
  botSummaryRefreshListeners.add(listener);
  return () => {
    botSummaryRefreshListeners.delete(listener);
  };
}
let activeBotChangesConsumers = 0;
let sharedBotChangesSync: BotChangesSync | null = null;

const botChangesCall = (client: BotRpcClient) =>
  client[BOT_WS_METHODS.changesList] as unknown as (input: {
    readonly sinceSeq: number;
    readonly limit?: number | undefined;
  }) => Effect.Effect<unknown, { readonly message: string }, never>;

async function invokeBotChanges(method: string, payload: unknown): Promise<unknown> {
  if (method !== BOT_WS_METHODS.changesList) {
    throw new Error(`Unsupported bot read: ${method}`);
  }
  const environmentId = botHomeGuard.state().environmentId;
  if (environmentId === null) {
    throw new Error("No environment is connected.");
  }
  const input = payload as { readonly sinceSeq: number; readonly limit?: number | undefined };
  const result = await withBotClient(environmentId, (client) =>
    runBotEffect(client, () => botChangesCall(client)(input)),
  );
  if (!result.ok) throw botChangesSyncRpcError(result.error);
  return result.value;
}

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

const botChangesGuard: BotEnvironmentController = {
  ...botHomeGuard,
  applyBotChanges: (changes) => {
    const result = botHomeGuard.applyBotChanges(changes);
    const environmentId = botHomeGuard.state().environmentId;
    if (environmentId !== null && result.applied.length > 0) {
      for (const listener of Array.from(botOfferChangeListeners)) {
        listener(environmentId, result.applied);
      }
    }
    return result;
  },
};

function getSharedBotChangesSync(): BotChangesSync {
  if (sharedBotChangesSync !== null) return sharedBotChangesSync;
  sharedBotChangesSync = createBotChangesSync({
    invoke: invokeBotChanges,
    guard: botChangesGuard,
    getScope: () => {
      const state = botHomeGuard.state();
      return { environmentId: state.environmentId, selectedBotId: state.selectedBotId };
    },
    onRelevantChanges: (changes) => {
      for (const listener of Array.from(botChangesListeners)) listener(changes);
    },
    onResetRequired: () => {
      for (const listener of Array.from(botChangesResetListeners)) listener();
    },
    onError: (error) => {
      const message = botErrorMessage(error);
      for (const listener of Array.from(botChangesErrorListeners)) listener(message);
    },
  });
  return sharedBotChangesSync;
}

/** Seeds the shared change cursor from a workspace snapshot before the next poll. */
export function observeBotSnapshotSeq(seq: number): void {
  getSharedBotChangesSync().observeSnapshotSeq(seq);
}

function retainBotChangesSync(): () => void {
  const sync = getSharedBotChangesSync();
  activeBotChangesConsumers += 1;
  if (activeBotChangesConsumers === 1) sync.start();
  void sync.pollNow();
  return () => {
    activeBotChangesConsumers = Math.max(0, activeBotChangesConsumers - 1);
    if (activeBotChangesConsumers === 0) sync.stop();
  };
}

/** Retains the shared incremental Bot change poller for a focused timeline environment. */
export function useBotChangesSync(environmentId: EnvironmentId | null, active: boolean): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains the shared poller while an offer timeline is focused instead of adding a second loop
  useEffect(() => {
    if (environmentId === null || !active) return;
    if (botHomeGuard.state().environmentId !== environmentId) {
      botHomeGuard.selectEnvironment(environmentId);
      getSharedBotChangesSync().resetCursor();
    }
    return retainBotChangesSync();
  }, [environmentId, active]);
}

/** Starts a bot-list read and returns the token its result must present before applying. */
export function beginBotListRequest(environmentId: EnvironmentId): BotRequestToken {
  if (botListGuard.state().environmentId !== environmentId) {
    botListGuard.selectEnvironment(environmentId);
  }
  return botListGuard.beginRequest({ environmentId, resourceKey: "bots.list" });
}

export function acceptBotListResult(token: BotRequestToken): boolean {
  return botListGuard.markApplied(token);
}

/** Starts a bot-home read, dropping answers for a bot or environment that is no longer selected. */
export function beginBotHomeRequest(
  environmentId: EnvironmentId,
  botId: BotId,
  resourceKey: string | null = `bot-home:${botId}`,
): BotRequestToken {
  if (botHomeGuard.state().environmentId !== environmentId) {
    botHomeGuard.selectEnvironment(environmentId);
    sharedBotChangesSync?.resetCursor();
  }
  if (botHomeGuard.state().selectedBotId !== botId) {
    botHomeGuard.selectBot(botId);
  }
  return botHomeGuard.beginRequest({
    environmentId,
    botId,
    ...(resourceKey === null ? {} : { resourceKey }),
  });
}

function beginBotTemplateRequest(
  environmentId: EnvironmentId,
  resourceKey?: string,
): BotRequestToken {
  if (botTemplateGuard.state().environmentId !== environmentId) {
    botTemplateGuard.selectEnvironment(environmentId);
  }
  return botTemplateGuard.beginRequest({
    environmentId,
    ...(resourceKey === undefined ? {} : { resourceKey }),
  });
}

function acceptBotTemplateResult(token: BotRequestToken): boolean {
  return botTemplateGuard.markApplied(token);
}

export function acceptBotHomeResult(token: BotRequestToken): boolean {
  return botHomeGuard.markApplied(token);
}

/** A delayed group send may apply only while both its scope and scope generation are current. */
export function botGroupSendScopeIsCurrent(
  active: BotGroupActiveScope,
  scope: BotGroupScopeToken,
  generation: number,
  expectedGeneration: number,
): boolean {
  return generation === expectedGeneration && botGroupScopeMatches(active, scope);
}

/** Starts a move completion guard for the bot and environment that initiated the move. */
export function beginBotMoveRequest(environmentId: EnvironmentId, botId: BotId): BotRequestToken {
  return botHomeGuard.beginRequest({
    environmentId,
    botId,
    resourceKey: `bot-move:${String(botId)}`,
  });
}

/** Applies a settled move only while its originating selection is still current. */
export function completeBotMoveIfCurrent(
  token: BotRequestToken | null,
  complete: () => void,
): boolean {
  if (token === null || !acceptBotHomeResult(token)) return false;
  complete();
  return true;
}

function noEnvironmentFailure(): BotRpcFailure {
  return { message: mSource(msg("No environment is connected.")), disabled: false, conflict: null };
}

function validationFailure(message: string): { readonly ok: false; readonly error: BotRpcFailure } {
  return { ok: false, error: { message, disabled: false, conflict: null } };
}

async function runBotEffect<A, E>(
  client: BotRpcClient,
  use: (client: BotRpcClient) => Effect.Effect<A, E, never>,
): Promise<A> {
  const { connectionAtomRuntime } = await loadConnectionRuntime();
  const exit = await Effect.runPromiseExit(
    provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)(use(client)),
  );
  if (Exit.isSuccess(exit)) return exit.value;
  throw Cause.squash(exit.cause);
}

function withBotClient<A>(
  environmentId: EnvironmentId | null,
  use: (client: BotRpcClient) => Promise<A>,
): Promise<BotCallResult<A>> {
  if (environmentId === null) {
    return Promise.resolve({ ok: false, error: noEnvironmentFailure() });
  }
  return mobileBotRpcPool.run(environmentId, use);
}

export function runBotAction<A, E>(
  environmentId: EnvironmentId | null,
  use: (client: BotRpcClient) => Effect.Effect<A, E, never>,
): Promise<BotCallResult<A>> {
  return withBotClient(environmentId, (client) => runBotEffect(client, use));
}

type BotRpcMethodCall = (
  input: unknown,
) => Effect.Effect<unknown, { readonly message: string }, never>;

/** `bots.workspace.get` through the shared loader, on the pooled client's own runtime. */
function botWorkspaceInvoke(client: BotRpcClient): BotWorkspaceRpcInvoke {
  const call = client[BOT_WORKSPACE_WS_METHODS.workspaceGet] as unknown as BotRpcMethodCall;
  return async (method, payload) => {
    if (method !== BOT_WORKSPACE_WS_METHODS.workspaceGet) {
      throw new Error(`Unsupported bot read: ${method}`);
    }
    return runBotEffect(client, () => call(payload));
  };
}

/** Structured Home id wins over parsing a mismatch sentence, which may name a different machine. */
export function preferredRecordedHomeMachineId(
  recordedHomeMachineId: string | null | undefined,
  mismatchText: string | null | undefined,
): string {
  const recorded = recordedHomeMachineId?.trim();
  if (recorded !== undefined && recorded.length > 0) return recorded;
  return recordedHomeMachineIdFromText(mismatchText ?? null) ?? "";
}

function botWorkerIdsFromViews(
  views: BotWorkspaceSnapshotView["workers"],
): Readonly<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const view of views) {
    const threadId = typeof view.workerThreadId === "string" ? view.workerThreadId.trim() : "";
    if (threadId.length === 0) continue;
    ids[botWorkerKey(view.workerEnvironmentId, threadId)] = view.workerId;
  }
  return ids;
}

export interface BotHomeSnapshotState {
  readonly bot: BotRecordView;
  readonly homeChat: BotChatView;
  readonly sideChats: ReadonlyArray<BotChatView>;
  readonly items: ReadonlyArray<BotItemView>;
  readonly comments: Readonly<Record<string, ReadonlyArray<BotCommentView>>>;
  readonly waits: ReadonlyArray<MobileBotWaitRow>;
  readonly now: BotNowView;
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly workerBindings: Readonly<Record<string, string>>;
  readonly workerIds: Readonly<Record<string, string>>;
  readonly actions: ReadonlyArray<BotActionTraceView>;
  /** Results that finished but never reached their chat, newest first. */
  readonly undeliveredResults: ReadonlyArray<BotUndeliveredResultView>;
  readonly automations: ReadonlyArray<BotAutomationView>;
  readonly connectorAccounts: ReadonlyArray<BotConnectorAccountSummary>;
  readonly groups: ReadonlyArray<BotGroupView>;
  readonly coordinator: BotCoordinatorStateView | null;
  readonly changeSeq: number;
}

export function openBotReassignTargetChats<
  T extends { readonly kind: string; readonly status: string },
>(chats: ReadonlyArray<T>): T[] {
  return chats
    .map((chat, index) => ({ chat, index }))
    .filter(({ chat }) => chat.status === "open" && (chat.kind === "home" || chat.kind === "side"))
    .sort(
      (left, right) =>
        Number(right.chat.kind === "home") - Number(left.chat.kind === "home") ||
        left.index - right.index,
    )
    .map(({ chat }) => chat);
}

export type MobileBotItemReferenceInput =
  | { readonly itemId: string }
  | { readonly botId: BotId | string; readonly number: number };

export interface MobileBotItemReassignInput {
  readonly itemId: string;
  readonly expectedVersion: number;
  readonly target:
    | { readonly kind: "owner" }
    | {
        readonly kind: "bot";
        readonly botId: BotId | string;
        readonly chatId?: string | null | undefined;
      };
  readonly note?: string | null | undefined;
}

function botItemViewWithAssignment(
  item: BotItemView,
  extras: {
    readonly assigneeKind?: BotItemView["assigneeKind"] | undefined;
    readonly assignmentVersion?: number | undefined;
    readonly handoffStatus?: BotItemView["handoffStatus"] | undefined;
    readonly handoffError?: string | null | undefined;
    readonly legacyAliases?: ReadonlyArray<BotItemLegacyAlias> | undefined;
    readonly movedFrom?: BotItemLegacyAlias | null | undefined;
    readonly assignmentEvents?: ReadonlyArray<BotItemAssignmentEvent> | undefined;
  } = {},
): BotItemView {
  const baseAliases = extras.legacyAliases ?? item.legacyAliases;
  const legacyAliases =
    extras.movedFrom === null || extras.movedFrom === undefined
      ? baseAliases
      : baseAliases?.some(
            (alias) =>
              String(alias.botId) === String(extras.movedFrom?.botId) &&
              alias.number === extras.movedFrom?.number,
          )
        ? baseAliases
        : [extras.movedFrom, ...(baseAliases ?? [])];
  const assignmentEvents = extras.assignmentEvents ?? item.assignmentEvents;
  return {
    ...item,
    ...(extras.assigneeKind === undefined ? {} : { assigneeKind: extras.assigneeKind }),
    ...(extras.assignmentVersion === undefined
      ? {}
      : { assignmentVersion: extras.assignmentVersion }),
    ...(extras.handoffStatus === undefined ? {} : { handoffStatus: extras.handoffStatus }),
    ...(extras.handoffError === undefined ? {} : { handoffError: extras.handoffError }),
    ...(legacyAliases === undefined ? {} : { legacyAliases }),
    ...(assignmentEvents === undefined ? {} : { assignmentEvents }),
  };
}

export function botHomeSnapshotFromView(view: BotWorkspaceSnapshotView): BotHomeSnapshotState {
  return {
    bot: view.bot,
    homeChat: view.homeChat,
    sideChats: botSideChatsFromViews(view.chats),
    items: view.items,
    comments: view.itemCommentsByItemId,
    waits: view.waits,
    now: view.now,
    workers: botWorkerSummariesFromViews(view.workers),
    workerBindings: botWorkerBindingsFromViews(view.workers),
    workerIds: botWorkerIdsFromViews(view.workers),
    // The trace ships inside the same snapshot, so `frozen_unknown` needs no second round trip.
    actions: view.actions ?? [],
    undeliveredResults: view.undeliveredResults ?? [],
    automations: view.automations,
    connectorAccounts: view.connectors.map(botConnectorAccountSummaryFromView),
    groups: view.groups,
    coordinator: view.switchStatus,
    changeSeq: view.changeSeq,
  };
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
      environmentId: chat.environmentId ?? null,
      threadId: chat.threadId ?? null,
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
      environmentId: chat.environmentId ?? null,
      threadId: chat.threadId ?? null,
    },
  });
};

/** One `bots.workspace.get` round trip for the whole bot view: no per-resource fan-out. */
export async function loadBotHomeSnapshot(
  invoke: BotWorkspaceRpcInvoke,
  botId: BotId,
): Promise<BotHomeSnapshotState> {
  return botHomeSnapshotFromView(
    await loadBotWorkspaceSnapshot(invoke, { botId, includeAllItems: true }),
  );
}

/**
 * Resolves the bot's bound Home thread for chat-first navigation. Returns `null` when a newer
 * selection superseded this read, so a delayed answer never navigates away from another bot tap.
 */
export async function resolveBotHomeThreadTarget(
  environmentId: EnvironmentId,
  botId: BotId,
  options: {
    readonly invoke?: (input: {
      readonly botId: BotId;
    }) => Promise<BotCallResult<Pick<BotGetResult, "homeChat">>>;
  } = {},
): Promise<BotCallResult<BotChatThreadTarget | null> | null> {
  const requestToken = beginBotHomeRequest(environmentId, botId);
  const result = options.invoke
    ? await options.invoke({ botId })
    : await runBotAction(environmentId, (client) => client[BOT_WS_METHODS.get]({ botId }));
  if (!acceptBotHomeResult(requestToken)) return null;
  if (!result.ok) return result;
  rememberKnownChatForBot(environmentId, botId, result.value.homeChat);
  const home = botChatThreadState(result.value.homeChat);
  return { ok: true, value: home.locationState === "ready" ? home.target : null };
}

export type BotThreadResolveInvoke = (input: {
  readonly threadId: ThreadId;
}) => Promise<BotCallResult<{ readonly match: BotThreadBindingLike | null }>>;

/**
 * Resolves which bot owns a native thread through the existing read-only `bots.thread.resolve`
 * lookup (the current ready chat binding). Ordinary threads, failed reads, missing permission,
 * and environment mismatches all yield `null` so the chat never offers a wrong bot workspace.
 */
export async function resolveBotThreadHomeTarget(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
  options: {
    readonly canOperate?: boolean;
    readonly resolvedEnvironmentId?: EnvironmentId | null;
    readonly invoke?: BotThreadResolveInvoke;
  } = {},
): Promise<BotHomeRouteTarget | null> {
  const canOperate = options.canOperate ?? true;
  if (environmentId === null || threadId === null || !canOperate) return null;
  const targetEnvironmentId = environmentId;
  const invoke =
    options.invoke ??
    ((input) =>
      runBotAction(targetEnvironmentId, (client) =>
        client[BOT_WS_METHODS.threadResolve]({ threadId: input.threadId }),
      ));
  const result = await invoke({ threadId });
  if (!result.ok) return null;
  const match = result.value.match;
  if (match !== null && match.chatId != null && match.kind != null) {
    rememberKnownChatForBot(targetEnvironmentId, match.botId, {
      chatId: match.chatId,
      kind: match.kind,
      environmentId: targetEnvironmentId,
      threadId,
    });
  }
  return botThreadHomeRouteTarget({
    threadEnvironmentId: targetEnvironmentId,
    resolvedEnvironmentId: options.resolvedEnvironmentId ?? targetEnvironmentId,
    match,
    canOperate,
  });
}

/** True only when the environment advertises `capabilities.bots: true`; official T3 servers lack it. */
export function useEnvironmentSupportsBots(environmentId: EnvironmentId | null): boolean {
  const config = useEnvironmentServerConfig(environmentId);
  return environmentSupportsBots(config?.environment.capabilities);
}

export function useResolvedBotEnvironmentId(
  selectedEnvironmentId: EnvironmentId | null | undefined,
): EnvironmentId | null {
  const environments = useWorkspaceEnvironments();
  const serverConfigs = useServerConfigs();
  return resolveBotEnvironmentId({
    selectedEnvironmentId,
    environments: environments.map((environment) => ({
      ...environment,
      supportsBots: environmentSupportsBots(
        serverConfigs.get(environment.environmentId)?.environment.capabilities,
      ),
    })),
  });
}

/**
 * Resolves the active thread's owning bot for the chat header entry. State is keyed by the
 * request, so a delayed answer for an earlier thread never shows another thread's bot entry.
 */
export function useThreadBotHomeTarget(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
  canOperate: boolean,
  active = true,
): BotHomeRouteTarget | null {
  const supported = useEnvironmentSupportsBots(environmentId);
  const requestKey =
    environmentId === null || threadId === null || !canOperate || !active || !supported
      ? null
      : `${String(environmentId)}:${String(threadId)}`;
  const [resolved, setResolved] = useState<{
    readonly key: string;
    readonly target: BotHomeRouteTarget | null;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the mounted thread's bot binding from the bot RPC and drops stale answers on thread or permission change
  useEffect(() => {
    if (requestKey === null || environmentId === null || threadId === null) return;
    let cancelled = false;
    void resolveBotThreadHomeTarget(environmentId, threadId, { canOperate }).then((target) => {
      if (cancelled) return;
      setResolved({ key: requestKey, target });
    });
    return () => {
      cancelled = true;
    };
  }, [requestKey, environmentId, threadId, canOperate]);

  return requestKey !== null && resolved?.key === requestKey ? resolved.target : null;
}

export interface MobileBotHandoffInput {
  readonly threadId: ThreadId;
  readonly botId: BotId | string;
  readonly goal?: string | null;
  readonly targetChatId?: string | null;
}

async function handOffThreadForEnvironment(
  environmentId: EnvironmentId | null,
  input: MobileBotHandoffInput,
): Promise<BotCallResult<BotHandoffResultView> | null> {
  if (environmentId === null) return null;
  const payload = buildBotHandoffThreadPayload({
    botId: String(input.botId),
    environmentId: String(environmentId),
    threadId: String(input.threadId),
    goal: input.goal ?? null,
    targetChatId: input.targetChatId ?? null,
  });
  return runBotAction(environmentId, (client) =>
    client[BOT_WS_METHODS.handoffThread]({
      clientRequestId: payload.clientRequestId,
      botId: payload.botId,
      environmentId: payload.environmentId,
      threadId: payload.threadId,
      ...(payload.goal === undefined ? {} : { goal: payload.goal }),
      ...(payload.targetChatId === undefined ? {} : { targetChatId: payload.targetChatId }),
    }),
  );
}

const EMPTY_BOT_SUMMARIES: ReadonlyArray<BotSummary> = [];

export interface ThreadBotProbeCache {
  readonly probe: (environmentId: EnvironmentId) => Promise<ReadonlyArray<BotSummary>>;
  readonly cacheActiveBots: (environmentId: EnvironmentId, bots: ReadonlyArray<BotSummary>) => void;
}

/**
 * Active-bot probe for the thread header's Hand to Bot entry. Only a successful, non-empty answer
 * is cached per environment; failures and empty answers are never cached so a later probe retries.
 * Listing bots (or creating/updating one, which reloads the list) bumps the generation and replaces
 * the cache so a stale empty probe cannot outlive a new bot.
 */
export function createThreadBotProbeCache(
  loadActiveBots: (environmentId: EnvironmentId) => Promise<ReadonlyArray<BotSummary>>,
): ThreadBotProbeCache {
  const cache = new Map<string, ReadonlyArray<BotSummary>>();
  const requests = new Map<string, Promise<ReadonlyArray<BotSummary>>>();
  let generation = 0;
  const cacheActiveBots = (environmentId: EnvironmentId, bots: ReadonlyArray<BotSummary>): void => {
    generation += 1;
    const key = String(environmentId);
    const active = bots.filter((bot) => bot.status === "active");
    if (active.length > 0) cache.set(key, active);
    else cache.delete(key);
  };
  const probe = (environmentId: EnvironmentId): Promise<ReadonlyArray<BotSummary>> => {
    const key = String(environmentId);
    const cached = cache.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = requests.get(key);
    if (pending !== undefined) return pending;
    const requestGeneration = generation;
    const request = loadActiveBots(environmentId)
      .then((bots) => {
        if (bots.length > 0 && requestGeneration === generation) cache.set(key, bots);
        return bots;
      })
      .catch(() => EMPTY_BOT_SUMMARIES)
      .finally(() => {
        requests.delete(key);
      });
    requests.set(key, request);
    return request;
  };
  return { probe, cacheActiveBots };
}

const threadBotProbe = createThreadBotProbeCache((environmentId) =>
  runBotAction(environmentId, (client) => client[BOT_WS_METHODS.summariesList]({})).then(
    (result) => {
      if (!result.ok) return EMPTY_BOT_SUMMARIES;
      reconcileKnownBotIds(
        String(environmentId),
        result.value.summaries.map((summary) => String(summary.bot.botId)),
      );
      void refreshKnownGroupChatsForEnvironment(
        environmentId,
        result.value.summaries.map((summary) => summary.bot.botId),
      );
      return result.value.summaries
        .filter((summary) => summary.bot.status === "active")
        .map((summary) => botSummaryFromRecord(summary.bot, summary.now));
    },
  ),
);

function cacheActiveBots(environmentId: EnvironmentId, bots: ReadonlyArray<BotSummary>): void {
  threadBotProbe.cacheActiveBots(environmentId, bots);
}

async function refreshKnownGroupChatsForEnvironment(
  environmentId: EnvironmentId,
  botIds: ReadonlyArray<BotId | string>,
): Promise<void> {
  const uniqueBotIds = [...new Set(botIds.map(String).filter((id) => id.length > 0))];
  if (uniqueBotIds.length === 0) return;
  await Promise.allSettled(
    uniqueBotIds.map(async (botId) => {
      const result = await runBotAction(environmentId, (client) =>
        client[BOT_WS_METHODS.chatsList]({ botId: botId as BotId, kind: "group" }),
      );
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
}

async function refreshKnownGroupChatsForRoomMembers(
  hostEnvironmentId: EnvironmentId,
  members: ReadonlyArray<{
    readonly botId: string;
    readonly machineId: string;
    readonly active?: boolean | undefined;
  }>,
): Promise<void> {
  const host = String(hostEnvironmentId);
  const byEnvironment = new Map<string, Array<string>>();
  for (const member of members) {
    if (member.active === false) continue;
    const environmentId = member.machineId === "local" ? host : member.machineId;
    if (environmentId.length === 0) continue;
    const rows = byEnvironment.get(environmentId) ?? [];
    rows.push(member.botId);
    byEnvironment.set(environmentId, rows);
  }
  await Promise.allSettled(
    [...byEnvironment].map(([environmentId, botIds]) =>
      refreshKnownGroupChatsForEnvironment(EnvironmentId.make(environmentId), botIds),
    ),
  );
}

/**
 * Active Bots for the thread header's Hand to Bot entry. One cached probe per environment;
 * disabled or older servers quietly yield an empty list and never show the entry.
 */
export function useThreadBotHandoff(environmentId: EnvironmentId | null, active: boolean) {
  const supported = useEnvironmentSupportsBots(environmentId);
  const key = environmentId === null || !active || !supported ? null : String(environmentId);
  const [resolved, setResolved] = useState<{
    readonly key: string;
    readonly bots: ReadonlyArray<BotSummary>;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the environment's active bots once for the header entry
  useEffect(() => {
    if (key === null || environmentId === null) return;
    let cancelled = false;
    void threadBotProbe.probe(environmentId).then((bots) => {
      if (cancelled) return;
      setResolved({ key, bots });
    });
    return () => {
      cancelled = true;
    };
  }, [key, environmentId]);

  const bots = key !== null && resolved?.key === key ? resolved.bots : EMPTY_BOT_SUMMARIES;
  return {
    bots,
    handOffThread: (input: MobileBotHandoffInput) =>
      handOffThreadForEnvironment(environmentId, input),
  };
}

/** The single `bots.create` payload: purpose, model, machine, device time zone and SOUL seed ride along. */
export interface MobileBotCreateInput extends BotCreateDraftInput {
  readonly goal?: string | null | undefined;
  readonly purpose?: string | null | undefined;
  readonly timeZone?: string | null | undefined;
  readonly modelSelection?: ModelSelection | null | undefined;
}

export function botCreateWireInput(input: MobileBotCreateInput): BotCreateInput {
  const draft = buildBotCreateDraft(input);
  const wire = botCreateInputFromDraft(draft, {
    goal: input.goal,
    purpose: input.purpose,
    timeZone: input.timeZone ?? deviceTimeZone(),
    modelSelection: input.modelSelection,
  });
  // One request id per intent, reused by a retried create instead of minting a second bot.
  return {
    ...wire,
    clientRequestId: botCreateRequests.clientRequestIdFor("bots.create", draft.clientRequestId),
  };
}

export function useMobileBots(environmentId: EnvironmentId | null, active = true) {
  const supported = useEnvironmentSupportsBots(environmentId);
  const [bots, setBots] = useState<ReadonlyArray<BotSummary>>([]);
  const [folders, setFolders] = useState<ReadonlyArray<BotFolderView>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reloads summaries when another device changes a bot, item or wait
  useEffect(() => {
    if (environmentId === null || !supported || !active) return;
    if (botHomeGuard.state().environmentId !== environmentId) {
      botHomeGuard.selectEnvironment(environmentId);
      getSharedBotChangesSync().resetCursor();
    }
    const listener: BotChangesListener = (changes) => {
      if (changes.length > 0) setRefreshKey((key) => key + 1);
    };
    const resetListener: BotChangesResetListener = () => setRefreshKey((key) => key + 1);
    const errorListener: BotChangesErrorListener = (message) => setError(message);
    botChangesListeners.add(listener);
    botChangesResetListeners.add(resetListener);
    botChangesErrorListeners.add(errorListener);
    const release = retainBotChangesSync();
    const releaseSummaryRefresh = subscribeBotSummaryRefresh(resetListener);
    return () => {
      botChangesListeners.delete(listener);
      botChangesResetListeners.delete(resetListener);
      botChangesErrorListeners.delete(errorListener);
      releaseSummaryRefresh();
      release();
    };
  }, [environmentId, active, supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected environment's bots and folders from its bot RPC
  useEffect(() => {
    if (environmentId === null || !supported) return;
    let cancelled = false;
    const token = beginBotListRequest(environmentId);
    // oxlint-disable-next-line react/set-state-in-effect -- a new environment starts its bot query immediately
    setLoading(true);
    void Promise.all([
      runBotAction(environmentId, (client) => client[BOT_WS_METHODS.summariesList]({})),
      runBotAction(environmentId, (client) => client[BOT_WS_METHODS.foldersList]({})),
    ]).then(([summariesResult, foldersResult]) => {
      if (cancelled) return;
      if (!acceptBotListResult(token)) return;
      setLoading(false);
      if (!summariesResult.ok) {
        cacheActiveBots(environmentId, EMPTY_BOT_SUMMARIES);
        setDisabled(summariesResult.error.disabled);
        setError(summariesResult.error.message);
        if (summariesResult.error.disabled) {
          setBots([]);
          setFolders([]);
        }
        return;
      }
      setDisabled(false);
      setError(null);
      const sortedBots = sortMobileBots(
        summariesResult.value.summaries.map((summary) =>
          botSummaryFromRecord(summary.bot, summary.now),
        ),
      );
      cacheActiveBots(environmentId, sortedBots);
      reconcileKnownBotIds(
        String(environmentId),
        sortedBots.map((bot) => String(bot.id)),
      );
      void refreshKnownGroupChatsForEnvironment(
        environmentId,
        sortedBots.map((bot) => bot.id),
      );
      setBots(sortedBots);
      // An older server may not know folders; the strip still works without them.
      setFolders(foldersResult.ok ? sortBotFolders(foldersResult.value.folders) : []);
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, refreshKey, supported]);

  const refresh = () => setRefreshKey((key) => key + 1);

  const createBot = async (
    input: MobileBotCreateInput,
  ): Promise<BotCallResult<BotCreateResult>> => {
    const draft = buildBotCreateDraft(input);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.create](botCreateWireInput(input)),
    );
    if (result.ok) {
      botCreateRequests.acknowledge("bots.create", draft.clientRequestId);
      if (environmentId !== null) {
        rememberKnownChatForBot(environmentId, result.value.bot.botId, result.value.homeChat);
      }
      refresh();
    } else if (botCreateFailureKind(result.error) === "unknown") {
      // The server may have committed before the connection failed; reload the authoritative list
      // while the pending request id keeps a later retry on the same Bot.
      refresh();
    }
    return result;
  };

  const upsertFolder = async (
    input: BotFolderUpsertDraftInput,
  ): Promise<BotCallResult<BotFoldersUpsertResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotFolderUpsertPayload(input);
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.foldersUpsert](payload.value),
    );
    if (result.ok) {
      setFolders((current) => sortBotFolders(upsertBotFolder(current, result.value.folder)));
    }
    return result;
  };

  const deleteFolder = async (
    folderId: string,
  ): Promise<BotCallResult<BotFoldersDeleteResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotFolderDeletePayload({ folderId });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.foldersDelete](payload.value),
    );
    if (result.ok) {
      setFolders((current) =>
        current.filter((folder) => folder.folderId !== result.value.folderId),
      );
      refresh();
    }
    return result;
  };

  const handOffThread = async (
    input: MobileBotHandoffInput,
  ): Promise<BotCallResult<BotHandoffResultView> | null> => {
    const result = await handOffThreadForEnvironment(environmentId, input);
    if (result !== null && result.ok) refresh();
    return result;
  };

  return {
    supported,
    bots: environmentId === null || !supported ? [] : bots,
    folders: environmentId === null || !supported ? [] : folders,
    loading: environmentId === null || !supported ? false : loading,
    error: environmentId === null || !supported ? null : error,
    disabled: environmentId === null ? false : !supported ? true : disabled,
    refresh,
    createBot,
    upsertFolder,
    deleteFolder,
    handOffThread,
  };
}

export type MobileBotsReturn = ReturnType<typeof useMobileBots>;

export interface BotCapableEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly connectionState: string;
  readonly isEnabled?: boolean | undefined;
}

/** Resolves the enabled Bot-capable environments a Bot surface should query. */
export function resolveBotCapableEnvironments(input: {
  readonly selectedEnvironmentId: EnvironmentId | null | undefined;
  readonly environments: ReadonlyArray<BotCapableEnvironmentCandidate>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, ServerConfig>;
}): ReadonlyArray<BotCapableEnvironmentCandidate> {
  const enabled = input.environments.filter((environment) => environment.isEnabled !== false);
  if (input.selectedEnvironmentId != null) {
    const selected = enabled.find(
      (environment) => environment.environmentId === input.selectedEnvironmentId,
    );
    if (selected === undefined) return [];
    return environmentSupportsBots(
      input.serverConfigs.get(selected.environmentId)?.environment.capabilities,
    )
      ? [selected]
      : [];
  }
  return enabled.filter((environment) =>
    environmentSupportsBots(
      input.serverConfigs.get(environment.environmentId)?.environment.capabilities,
    ),
  );
}

const EMPTY_AGGREGATED_BOTS: ReadonlyArray<AggregatedBotEntry> = [];
const EMPTY_AGGREGATED_FOLDERS: ReadonlyArray<BotFolderView> = [];

export function useMobileAggregatedBots(
  selectedEnvironmentId: EnvironmentId | null,
  active = true,
) {
  const environments = useWorkspaceEnvironments();
  const serverConfigs = useServerConfigs();
  const targetEnvironments = resolveBotCapableEnvironments({
    selectedEnvironmentId,
    environments,
    serverConfigs,
  });
  const targetEnvironmentIds = targetEnvironments.map((environment) => environment.environmentId);
  const targetKey = targetEnvironmentIds.map(String).join("\n");
  const supported = targetEnvironments.length > 0;
  const singleTargetEnvironment =
    targetEnvironments.length === 1 ? targetEnvironments[0] : undefined;
  const singleTargetId = singleTargetEnvironment?.environmentId ?? null;
  const defaultCreateEnvironmentId =
    targetEnvironments.find((environment) => environment.connectionState === "connected")
      ?.environmentId ??
    targetEnvironmentIds[0] ??
    null;

  const [storedEntries, setStoredEntries] = useState<ReadonlyArray<AggregatedBotEntry>>([]);
  const [storedFolders, setStoredFolders] = useState<ReadonlyArray<BotFolderView>>([]);
  const [foldersEnvironmentId, setFoldersEnvironmentId] = useState<EnvironmentId | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reloads aggregated summaries when another device changes a bot, item or wait on the single Bot-capable environment
  useEffect(() => {
    if (singleTargetId === null || !active) return;
    if (botHomeGuard.state().environmentId !== singleTargetId) {
      botHomeGuard.selectEnvironment(singleTargetId);
      getSharedBotChangesSync().resetCursor();
    }
    const listener: BotChangesListener = (changes) => {
      if (changes.length > 0) setRefreshKey((key) => key + 1);
    };
    const resetListener: BotChangesResetListener = () => setRefreshKey((key) => key + 1);
    const errorListener: BotChangesErrorListener = (message) => setError(message);
    botChangesListeners.add(listener);
    botChangesResetListeners.add(resetListener);
    botChangesErrorListeners.add(errorListener);
    const release = retainBotChangesSync();
    const releaseSummaryRefresh = subscribeBotSummaryRefresh(resetListener);
    return () => {
      botChangesListeners.delete(listener);
      botChangesResetListeners.delete(resetListener);
      botChangesErrorListeners.delete(errorListener);
      releaseSummaryRefresh();
      release();
    };
  }, [singleTargetId, active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Bot summaries from every Bot-capable target environment from their bot RPCs
  useEffect(() => {
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- targetKey captures the resolved target environment set
    const targets = targetEnvironments;
    if (targets.length === 0) {
      // oxlint-disable-next-line react/set-state-in-effect -- losing every Bot-capable target drops stale aggregated rows
      setStoredEntries(EMPTY_AGGREGATED_BOTS);
      setStoredFolders(EMPTY_AGGREGATED_FOLDERS);
      setFoldersEnvironmentId(null);
      setLoading(false);
      setError(null);
      setDisabled(false);
      return;
    }
    let cancelled = false;
    const singleTarget = targets.length === 1 ? targets[0] : undefined;
    setLoading(true);
    const summariesPromise = Promise.allSettled(
      targets.map((environment) =>
        runBotAction(environment.environmentId, (client) =>
          client[BOT_WS_METHODS.summariesList]({}),
        ),
      ),
    );
    const foldersPromise = singleTarget
      ? Promise.allSettled([
          runBotAction(singleTarget.environmentId, (client) =>
            client[BOT_WS_METHODS.foldersList]({}),
          ),
        ])
      : Promise.resolve(null);
    void Promise.all([summariesPromise, foldersPromise]).then(
      ([summaryOutcomes, foldersOutcome]) => {
        if (cancelled) return;
        const targetIdSet = new Set(
          targets.map((environment) => String(environment.environmentId)),
        );
        const succeededIds = new Set<string>();
        const freshEntries: AggregatedBotEntry[] = [];
        const failures: BotRpcFailure[] = [];
        for (const [index, environment] of targets.entries()) {
          const outcome = summaryOutcomes[index];
          if (outcome === undefined) continue;
          if (outcome.status === "rejected") {
            failures.push(toBotRpcFailure(outcome.reason));
            continue;
          }
          const result = outcome.value;
          if (!result.ok) {
            failures.push(result.error);
            continue;
          }
          succeededIds.add(String(environment.environmentId));
          const sortedBots = sortMobileBots(
            result.value.summaries.map((summary) => botSummaryFromRecord(summary.bot, summary.now)),
          );
          cacheActiveBots(environment.environmentId, sortedBots);
          reconcileKnownBotIds(
            String(environment.environmentId),
            sortedBots.map((bot) => String(bot.id)),
          );
          void refreshKnownGroupChatsForEnvironment(
            environment.environmentId,
            sortedBots.map((bot) => bot.id),
          );
          for (const bot of sortedBots) {
            freshEntries.push({
              environmentId: environment.environmentId,
              machineLabel: environment.environmentLabel,
              connected: environment.connectionState === "connected",
              bot,
            });
          }
        }
        const succeededCount = succeededIds.size;
        const allDisabled =
          succeededCount === 0 &&
          failures.length === targets.length &&
          failures.every((failure) => failure.disabled);
        setLoading(false);
        setDisabled(allDisabled);
        setError(succeededCount === 0 ? (failures[0]?.message ?? null) : null);
        setStoredEntries((previous) => {
          const preserved = previous.filter((entry) => {
            const id = String(entry.environmentId);
            return !succeededIds.has(id) && targetIdSet.has(id);
          });
          return preserved.length === 0 ? freshEntries : [...freshEntries, ...preserved];
        });
        if (singleTarget !== undefined) {
          const folderOutcome = foldersOutcome?.[0];
          if (folderOutcome?.status === "fulfilled" && folderOutcome.value.ok) {
            setStoredFolders(sortBotFolders(folderOutcome.value.value.folders));
          } else {
            setStoredFolders(EMPTY_AGGREGATED_FOLDERS);
          }
          setFoldersEnvironmentId(singleTarget.environmentId);
        } else {
          setStoredFolders(EMPTY_AGGREGATED_FOLDERS);
          setFoldersEnvironmentId(null);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [targetKey, refreshKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes group-backed member chat threads while the app is active so plain thread lists hide newly created group executions
  useEffect(() => {
    if (!active || storedEntries.length === 0) return;
    const timer = setInterval(() => {
      const byEnvironment = new Map<string, Array<string>>();
      for (const entry of storedEntries) {
        const environmentId = String(entry.environmentId);
        const botIds = byEnvironment.get(environmentId) ?? [];
        botIds.push(String(entry.bot.id));
        byEnvironment.set(environmentId, botIds);
      }
      for (const [environmentId, botIds] of byEnvironment) {
        void refreshKnownGroupChatsForEnvironment(EnvironmentId.make(environmentId), botIds);
      }
    }, 10_000);
    return () => clearInterval(timer);
  }, [active, storedEntries]);

  const refresh = () => setRefreshKey((key) => key + 1);
  const targetById = new Map(
    targetEnvironments.map(
      (environment) => [String(environment.environmentId), environment] as const,
    ),
  );
  const entries = aggregateBotsAcrossEnvironments(
    storedEntries.flatMap((entry) => {
      const environment = targetById.get(String(entry.environmentId));
      if (environment === undefined) return [];
      return [
        {
          ...entry,
          machineLabel: environment.environmentLabel,
          connected: environment.connectionState === "connected",
        },
      ];
    }),
  );
  const bots = entries.map((entry) => entry.bot);
  const folders =
    singleTargetId !== null && foldersEnvironmentId === singleTargetId
      ? storedFolders
      : EMPTY_AGGREGATED_FOLDERS;

  return {
    supported,
    entries,
    bots,
    folders,
    loading: supported ? loading : false,
    error: supported ? error : null,
    disabled: supported ? disabled : false,
    targetEnvironmentIds,
    defaultCreateEnvironmentId,
    refresh,
  };
}

export function useBotTemplates(environmentId: EnvironmentId | null) {
  const supported = useEnvironmentSupportsBots(environmentId);
  const [templates, setTemplates] = useState<ReadonlyArray<BotTemplateSummary>>([]);
  const [customTemplates, setCustomTemplates] = useState<ReadonlyArray<BotCustomTemplateView>>([]);
  const [loadedEnvironmentId, setLoadedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const gated = environmentId !== null && supported && loadedEnvironmentId === environmentId;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the environment's bot templates from its bot RPC
  useEffect(() => {
    if (environmentId === null || !supported) {
      // oxlint-disable-next-line react/set-state-in-effect -- leaving an environment or losing the bots capability drops its cached templates
      setTemplates([]);
      setCustomTemplates([]);
      setLoadedEnvironmentId(environmentId);
      setLoading(false);
      setError(null);
      setDisabled(false);
      return;
    }
    let cancelled = false;
    const token = beginBotTemplateRequest(environmentId, "bots.templates");
    setTemplates([]);
    setCustomTemplates([]);
    setLoadedEnvironmentId(environmentId);
    setLoading(true);
    setError(null);
    void Promise.all([
      runBotAction(environmentId, (client) => client[BOT_WS_METHODS.templatesList]({})),
      runBotAction(environmentId, (client) => client[BOT_WS_METHODS.templatesListCustom]({})),
    ]).then(([result, customResult]) => {
      if (cancelled || !acceptBotTemplateResult(token)) return;
      setLoading(false);
      const templatesOutcome = result as BotCallResult<BotTemplatesResult>;
      const customOutcome = customResult as BotCallResult<BotCustomTemplatesResult>;
      if (!templatesOutcome.ok) {
        setDisabled(templatesOutcome.error.disabled);
        setError(templatesOutcome.error.message);
        setTemplates([]);
        setCustomTemplates([]);
        return;
      }
      if (!customOutcome.ok) {
        setDisabled(customOutcome.error.disabled);
        setError(customOutcome.error.message);
        setTemplates([]);
        setCustomTemplates([]);
        return;
      }
      setDisabled(false);
      setError(null);
      setTemplates(templatesOutcome.value.templates as ReadonlyArray<BotTemplateSummary>);
      setCustomTemplates(customOutcome.value.templates);
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, refreshKey, supported]);

  const refresh = () => setRefreshKey((key) => key + 1);

  const saveTemplate = async (
    input: BotCustomTemplateSaveDraftInput,
  ): Promise<BotCallResult<BotTemplateSaveResultView> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotCustomTemplateSavePayload(input);
    if (!payload.ok) return validationFailure(payload.message);
    const token = beginBotTemplateRequest(environmentId);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.templatesSave](payload.value),
    );
    if (result.ok && acceptBotTemplateResult(token)) {
      const saved = result.value.template;
      setCustomTemplates((current) => {
        const index = current.findIndex((row) => row.templateId === saved.templateId);
        if (index === -1) return [...current, saved];
        return current.map((row, rowIndex) => (rowIndex === index ? saved : row));
      });
    }
    return result;
  };

  const deleteTemplate = async (
    templateId: string,
  ): Promise<BotCallResult<BotTemplateDeleteResultView> | null> => {
    if (environmentId === null) return null;
    const trimmed = templateId.trim();
    if (trimmed.length === 0) return validationFailure(mSource(msg("Choose a template.")));
    const token = beginBotTemplateRequest(environmentId);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.templatesDelete]({ templateId: trimmed }),
    );
    if (result.ok && acceptBotTemplateResult(token)) {
      setCustomTemplates((current) =>
        current.filter((row) => row.templateId !== result.value.templateId),
      );
    }
    return result;
  };

  return {
    supported,
    templates: gated ? (templates as ReadonlyArray<BotTemplateSummary>) : [],
    customTemplates: gated ? customTemplates : [],
    visibleTemplates: (category: BotTemplateCategory | "all", query: string) =>
      gated ? filterTemplatesByCategoryAndQuery(templates, category, query) : [],
    loading: environmentId === null || !supported ? false : loading,
    error: environmentId === null || !supported ? null : error,
    disabled: environmentId === null ? false : !supported ? true : disabled,
    refresh,
    saveTemplate,
    deleteTemplate,
    saveCustomTemplate: saveTemplate,
    deleteCustomTemplate: deleteTemplate,
  };
}

function loadBotHomeWorkspace(
  environmentId: EnvironmentId,
  botId: BotId,
): Promise<BotCallResult<BotHomeSnapshotState>> {
  return withBotClient(environmentId, async (client) => {
    const snapshot = await loadBotWorkspaceSnapshot(botWorkspaceInvoke(client), {
      botId,
      includeAllItems: true,
    });
    observeKnownChatsForBot(environmentId, botId, [snapshot.homeChat, ...snapshot.chats]);
    return botHomeSnapshotFromView(snapshot);
  });
}

export type BotProfileUpdateInput = Omit<BotProfileUpdateDraftInput, "botId">;

export type BotMascotTurnItemLike = BotMascotTurnItemSignal & {
  readonly status?: unknown;
  readonly runId?: unknown;
  readonly item?: BotMascotTurnItemLike | null | undefined;
};

function isActiveBotMascotTurnItemStatus(status: unknown): boolean {
  if (status === undefined || status === null || status === "") return true;
  if (typeof status !== "string") return false;
  const token = status.trim().toLowerCase();
  return token === "pending" || token === "running" || token === "waiting";
}

/** Maps only active structured turn items from already-subscribed threads; prose never counts. */
export function resolveBotMascotActivityFromTurnItems(
  items: ReadonlyArray<BotMascotTurnItemLike> | null | undefined,
  options?: { readonly runId?: string | null | undefined } | null,
): BotMascotActivity {
  if (!Array.isArray(items) || items.length === 0) return "focus";
  const runId = options?.runId?.trim() ?? "";
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const row = items[index];
    if (row === null || row === undefined) continue;
    const item = row.item ?? row;
    if (item === null || typeof item !== "object") continue;
    if (!isActiveBotMascotTurnItemStatus(item.status)) continue;
    if (
      runId.length > 0 &&
      typeof item.runId === "string" &&
      item.runId.length > 0 &&
      item.runId !== runId
    ) {
      continue;
    }
    const activity = resolveBotMascotActivityFromTurnItem(item);
    if (activity !== "focus") return activity;
  }
  return "focus";
}

/**
 * Reads only turn items already subscribed for the exact environment/thread; an unsubscribed
 * thread yields no items, so the avatar keeps its calm fallback.
 */
export function useBotMascotTurnItemActivity(input: {
  readonly environmentId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly enabled?: boolean | undefined;
}): BotMascotActivity {
  const environmentId = input.environmentId?.trim() ?? "";
  const threadId = input.threadId?.trim() ?? "";
  const ref: ScopedThreadRef | null =
    input.enabled !== false && environmentId.length > 0 && threadId.length > 0
      ? { environmentId: EnvironmentId.make(environmentId), threadId: ThreadId.make(threadId) }
      : null;
  const items = useQuietVisibleTurnItems(ref);
  return resolveBotMascotActivityFromTurnItems(Array.isArray(items) ? items : null, {
    runId: input.runId,
  });
}

export function useBotHome(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  active = true,
) {
  const supported = useEnvironmentSupportsBots(environmentId);
  const [bot, setBot] = useState<BotRecordView | null>(null);
  const [homeChat, setHomeChat] = useState<BotChatView | null>(null);
  const [items, setItems] = useState<ReadonlyArray<BotItemView>>([]);
  const [now, setNow] = useState<BotNowView | null>(null);
  const [sideChats, setSideChats] = useState<ReadonlyArray<BotChatView>>([]);
  const [comments, setComments] = useState<Readonly<Record<string, ReadonlyArray<BotCommentView>>>>(
    {},
  );
  const [waits, setWaits] = useState<ReadonlyArray<MobileBotWaitRow>>([]);
  const [threadControl, setThreadControl] = useState<BotThreadControlView | null>(null);
  const [workers, setWorkers] = useState<ReadonlyArray<MobileBotWorkerSummary>>([]);
  const [workerBindings, setWorkerBindings] = useState<Readonly<Record<string, string>>>({});
  const [workerIds, setWorkerIds] = useState<Readonly<Record<string, string>>>({});
  const [actions, setActions] = useState<ReadonlyArray<BotActionTraceView>>([]);
  const [undeliveredResults, setUndeliveredResults] = useState<
    ReadonlyArray<BotUndeliveredResultView>
  >([]);
  const [homeWriteIntents, setHomeWriteIntents] = useState<ReadonlyArray<BotHomeWriteIntentView>>(
    [],
  );
  const [closedHomeWriteIntents, setClosedHomeWriteIntents] = useState<
    ReadonlyArray<BotHomeWriteIntentView>
  >([]);
  const [automations, setAutomations] = useState<ReadonlyArray<BotAutomationView>>([]);
  const [webhooks, setWebhooks] = useState<Readonly<Record<string, BotWebhookView | null>>>({});
  const [automationRuns, setAutomationRuns] = useState<ReadonlyArray<BotAutomationRunView>>([]);
  const [automationRunsLoading, setAutomationRunsLoading] = useState(false);
  const [automationRunsError, setAutomationRunsError] = useState<string | null>(null);
  const [connectorAccounts, setConnectorAccounts] = useState<
    ReadonlyArray<BotConnectorAccountSummary>
  >([]);
  const larkQrSessionRef = useRef<{ readonly sessionId: string } | null>(null);
  const scopedCancelledLarkQrSessionsRef = useRef<Set<string>>(new Set());
  const [suggestions, setSuggestions] = useState<ReadonlyArray<BotSuggestionView>>([]);
  const [proactive, setProactive] = useState<BotProactiveSettingsView | null>(null);
  const [lastTidyRevisionId, setLastTidyRevisionId] = useState<number | null>(null);
  const [groups, setGroups] = useState<ReadonlyArray<BotGroupView>>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedGroupThreadId, setSelectedGroupThreadId] = useState<string | null>(null);
  const [groupThreads, setGroupThreads] = useState<ReadonlyArray<BotGroupThreadView>>([]);
  const [groupThreadsCursor, setGroupThreadsCursor] = useState<string | null>(null);
  const [groupThreadsLoading, setGroupThreadsLoading] = useState(false);
  const [groupThreadsError, setGroupThreadsError] = useState<string | null>(null);
  const [groupMembers, setGroupMembers] = useState<ReadonlyArray<BotGroupMemberView>>([]);
  const [groupMembersLoading, setGroupMembersLoading] = useState(false);
  const [groupMembersError, setGroupMembersError] = useState<string | null>(null);
  const [groupMessages, setGroupMessages] = useState<ReadonlyArray<BotGroupMessageView>>([]);
  const [groupMessagesHasMoreOlder, setGroupMessagesHasMoreOlder] = useState(false);
  const [groupMessagesLoading, setGroupMessagesLoading] = useState(false);
  const [groupMessagesLoaded, setGroupMessagesLoaded] = useState(false);
  const [groupMessagesError, setGroupMessagesError] = useState<string | null>(null);
  const [groupMessagesAfterSequence, setGroupMessagesAfterSequence] = useState(0);
  const [groupRunStop, setGroupRunStop] = useState<BotGroupRunStopView | null>(null);
  const [chatHistory, setChatHistory] = useState<ReadonlyArray<BotChatHistorySegmentView>>([]);
  const [chatHistories, setChatHistories] = useState<
    Readonly<Record<string, ReadonlyArray<BotChatHistorySegmentView>>>
  >({});
  const [chatHistoryChatId, setChatHistoryChatId] = useState<string | null>(null);
  const [chatHistoryLoading, setChatHistoryLoading] = useState(false);
  const [chatHistoryError, setChatHistoryError] = useState<string | null>(null);
  const [switchGate, setSwitchGate] = useState<BotSwitchGateState>({
    preflight: null,
    switch: null,
  });
  const [backupManifest, setBackupManifest] = useState<BotBackupManifestView | null>(null);
  const [backupVerification, setBackupVerification] = useState<BotBackupVerificationView | null>(
    null,
  );
  const [importPlan, setImportPlan] = useState<BotImportPlanView | null>(null);
  const [importApplyResult, setImportApplyResult] = useState<BotImportApplyResultView | null>(null);
  const [coordinatorStatus, setCoordinatorStatus] = useState<BotCoordinatorStateView | null>(null);
  const [homeAuthorityRebind, setHomeAuthorityRebind] =
    useState<BotHomeAuthorityRebindResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const groupMessagesAfterSequenceRef = useRef(0);
  const activeGroupScopeRef = useRef<BotGroupActiveScope>({
    environmentId: null,
    groupId: null,
    threadId: null,
  });
  const groupSendScopeGenerationRef = useRef(0);

  const setGroupAfterSequence = (next: number) => {
    groupMessagesAfterSequenceRef.current = next;
    setGroupMessagesAfterSequence(next);
  };

  const groupScopeIsCurrent = (groupId: string): boolean =>
    activeGroupScopeRef.current.environmentId === String(environmentId) &&
    activeGroupScopeRef.current.groupId === groupId;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the async scope token aligned with the selected bot, group and thread
  useEffect(() => {
    groupSendScopeGenerationRef.current += 1;
    activeGroupScopeRef.current = {
      environmentId: environmentId === null ? null : String(environmentId),
      groupId: selectedGroupId,
      threadId: selectedGroupThreadId,
    };
  }, [environmentId, selectedGroupId, selectedGroupThreadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a newly selected bot must not inherit the previous one's scratch state
  useEffect(() => {
    groupSendScopeGenerationRef.current += 1;
    activeGroupScopeRef.current = {
      environmentId: environmentId === null ? null : String(environmentId),
      groupId: null,
      threadId: null,
    };
    groupMessagesAfterSequenceRef.current = 0;
    // oxlint-disable-next-line react/set-state-in-effect -- a different bot or environment starts with no preflight, group history, backup or import result
    setSwitchGate({ preflight: null, switch: null });
    setBot(null);
    setHomeChat(null);
    setItems([]);
    setNow(null);
    setSideChats([]);
    setComments({});
    setWaits([]);
    setThreadControl(null);
    setWorkers([]);
    setWorkerBindings({});
    setWorkerIds({});
    setActions([]);
    setUndeliveredResults([]);
    setHomeWriteIntents([]);
    setClosedHomeWriteIntents([]);
    setAutomations([]);
    setWebhooks({});
    setAutomationRuns([]);
    setAutomationRunsLoading(false);
    setAutomationRunsError(null);
    setConnectorAccounts([]);
    setSuggestions([]);
    setProactive(null);
    setLastTidyRevisionId(null);
    setGroups([]);
    setGroupMembers([]);
    setGroupMembersLoading(false);
    setGroupMembersError(null);
    setChatHistory([]);
    setChatHistories({});
    setChatHistoryChatId(null);
    setChatHistoryLoading(false);
    setChatHistoryError(null);
    setCoordinatorStatus(null);
    setError(null);
    setDisabled(false);
    setLoading(false);
    setSelectedGroupId(null);
    setSelectedGroupThreadId(null);
    setGroupThreads([]);
    setGroupThreadsCursor(null);
    setGroupThreadsLoading(false);
    setGroupThreadsError(null);
    setGroupMessages([]);
    setGroupMessagesHasMoreOlder(false);
    setGroupMessagesLoading(false);
    setGroupMessagesLoaded(false);
    setGroupMessagesError(null);
    setGroupMessagesAfterSequence(0);
    setGroupRunStop(null);
    setBackupManifest(null);
    setBackupVerification(null);
    setImportPlan(null);
    setImportApplyResult(null);
    setHomeAuthorityRebind(null);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the reset only reruns for a different bot or environment
  }, [environmentId, botId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels an active QR registration on its owning host when the Bot, environment or screen changes
  useEffect(() => {
    return () => {
      const active = larkQrSessionRef.current;
      larkQrSessionRef.current = null;
      if (active === null || environmentId === null) return;
      scopedCancelledLarkQrSessionsRef.current.add(active.sessionId);
      void runBotAction(environmentId, (client) =>
        client[BOT_WS_METHODS.connectorsLarkCancelQr]({ sessionId: active.sessionId }),
      ).catch(() => undefined);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the cleanup must run when the Bot or environment changes
  }, [environmentId, botId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the bot's workspace snapshot from its bot RPC
  useEffect(() => {
    if (environmentId === null || botId === null || !supported) return;
    let cancelled = false;
    const token = beginBotHomeRequest(environmentId, botId);
    // oxlint-disable-next-line react/set-state-in-effect -- a new bot starts its workspace read immediately
    setLoading(true);
    void Promise.all([
      loadBotHomeWorkspace(environmentId, botId),
      runBotAction(environmentId, (client) =>
        client[BOT_WS_METHODS.suggestionsList]({ botId, status: "open" }),
      ),
      runBotAction(environmentId, (client) => client[BOT_WS_METHODS.proactiveGet]({ botId })),
      runBotAction(environmentId, (client) => botHomeWriteIntentsList(client, { botId })),
      runBotAction(environmentId, (client) =>
        client[BOT_WS_METHODS.automationsListRuns]({ botId }),
      ),
    ]).then(([result, suggestionsResult, proactiveResult, intentsResult, automationRunsResult]) => {
      if (cancelled) return;
      if (!acceptBotHomeResult(token)) return;
      setLoading(false);
      if (!result.ok) {
        setDisabled(result.error.disabled);
        setError(result.error.message);
        return;
      }
      const snapshot = result.value;
      setDisabled(false);
      setError(null);
      setBot(snapshot.bot);
      setHomeChat(snapshot.homeChat);
      setItems((current) => {
        const eventsByItemId = new Map(
          current.flatMap((item) =>
            item.assignmentEvents === undefined
              ? []
              : [[item.itemId, item.assignmentEvents] as const],
          ),
        );
        return snapshot.items.map((item) => {
          const assignmentEvents = item.assignmentEvents ?? eventsByItemId.get(item.itemId);
          return assignmentEvents === undefined ? item : { ...item, assignmentEvents };
        });
      });
      setNow(snapshot.now);
      setSideChats(snapshot.sideChats);
      setWaits(snapshot.waits);
      setComments(snapshot.comments);
      setWorkers(snapshot.workers);
      setWorkerBindings(snapshot.workerBindings);
      setWorkerIds(snapshot.workerIds);
      setActions(snapshot.actions);
      setUndeliveredResults(snapshot.undeliveredResults);
      setAutomations(snapshot.automations);
      setConnectorAccounts(snapshot.connectorAccounts);
      setSuggestions(
        suggestionsResult.ok ? openBotSuggestions(suggestionsResult.value.suggestions) : [],
      );
      if (proactiveResult.ok) {
        setProactive(proactiveResult.value);
        setLastTidyRevisionId(proactiveResult.value.lastTidyRevisionId ?? null);
      }
      setHomeWriteIntents(
        intentsResult.ok ? openBotHomeWriteIntents(intentsResult.value.intents) : [],
      );
      if (automationRunsResult.ok) {
        setAutomationRuns(automationRunsResult.value.runs);
        setAutomationRunsError(null);
      } else {
        setAutomationRunsError(automationRunsResult.error.message);
      }
      setGroups(snapshot.groups);
      setCoordinatorStatus(snapshot.coordinator);
      setSelectedGroupId((current) =>
        current !== null && snapshot.groups.some((group) => group.id === current)
          ? current
          : (snapshot.groups[0]?.id ?? null),
      );
      observeBotSnapshotSeq(snapshot.changeSeq);
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, botId, refreshKey, supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls bot changes while this screen is focused so other devices clear waits and summaries
  useEffect(() => {
    if (environmentId === null || botId === null || !active || !supported) return;
    if (botHomeGuard.state().environmentId !== environmentId) {
      botHomeGuard.selectEnvironment(environmentId);
      getSharedBotChangesSync().resetCursor();
    }
    const wireBotId = String(botId);
    const listener: BotChangesListener = (changes) => {
      if (changes.some((change) => botChangeTouchesBot(change, wireBotId))) {
        setRefreshKey((key) => key + 1);
      }
    };
    const resetListener: BotChangesResetListener = () => setRefreshKey((key) => key + 1);
    const errorListener: BotChangesErrorListener = (message) => setError(message);
    botChangesListeners.add(listener);
    botChangesResetListeners.add(resetListener);
    botChangesErrorListeners.add(errorListener);
    const release = retainBotChangesSync();
    return () => {
      botChangesListeners.delete(listener);
      botChangesResetListeners.delete(resetListener);
      botChangesErrorListeners.delete(errorListener);
      release();
    };
  }, [environmentId, botId, active, supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected group's persisted thread page
  useEffect(() => {
    if (environmentId === null || selectedGroupId === null || !supported) {
      // oxlint-disable-next-line react/set-state-in-effect -- clearing the thread page when no group is selected
      setGroupThreads([]);
      setGroupThreadsCursor(null);
      setGroupThreadsLoading(false);
      setGroupThreadsError(null);
      setSelectedGroupThreadId(null);
      activeGroupScopeRef.current = {
        environmentId: environmentId === null ? null : String(environmentId),
        groupId: null,
        threadId: null,
      };
      return;
    }
    let cancelled = false;
    setGroupThreads([]);
    setGroupThreadsCursor(null);
    setGroupThreadsError(null);
    setGroupThreadsLoading(true);
    setSelectedGroupThreadId(null);
    activeGroupScopeRef.current = {
      environmentId: String(environmentId),
      groupId: selectedGroupId,
      threadId: null,
    };
    void runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsThreadsList]({ groupId: selectedGroupId }),
    ).then((result: BotCallResult<BotGroupThreadsListResult>) => {
      if (cancelled) return;
      setGroupThreadsLoading(false);
      if (!result.ok) {
        setGroupThreadsError(result.error.message);
        return;
      }
      setGroupThreads(result.value.threads);
      setGroupThreadsCursor(result.value.nextCursor);
      setSelectedGroupThreadId(result.value.threads[0]?.id ?? null);
      activeGroupScopeRef.current = {
        environmentId: String(environmentId),
        groupId: selectedGroupId,
        threadId: result.value.threads[0]?.id ?? null,
      };
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, selectedGroupId, supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected group's cross-machine membership page
  useEffect(() => {
    if (environmentId === null || botId === null || selectedGroupId === null || !supported) {
      // oxlint-disable-next-line react/set-state-in-effect -- clearing the member list when no group is selected
      setGroupMembers([]);
      setGroupMembersLoading(false);
      setGroupMembersError(null);
      return;
    }
    let cancelled = false;
    const groupId = selectedGroupId;
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      `bot-home:group-members:${String(botId)}`,
    );
    setGroupMembers([]);
    setGroupMembersLoading(true);
    setGroupMembersError(null);
    void runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsMembersList]({ groupId }),
    ).then((result: BotCallResult<BotGroupMembersListResult>) => {
      if (cancelled || !acceptBotHomeResult(token)) return;
      if (
        activeGroupScopeRef.current.environmentId !== String(environmentId) ||
        activeGroupScopeRef.current.groupId !== groupId
      ) {
        return;
      }
      setGroupMembersLoading(false);
      if (!result.ok) {
        setGroupMembersError(result.error.message);
        return;
      }
      setGroupMembers(result.value.members);
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, botId, selectedGroupId, supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected group thread's persisted messages
  useEffect(() => {
    if (
      environmentId === null ||
      selectedGroupId === null ||
      selectedGroupThreadId === null ||
      !supported
    ) {
      // oxlint-disable-next-line react/set-state-in-effect -- clearing messages when no thread is selected
      setGroupMessages([]);
      setGroupMessagesHasMoreOlder(false);
      setGroupMessagesLoading(false);
      setGroupMessagesLoaded(false);
      setGroupMessagesError(null);
      groupMessagesAfterSequenceRef.current = 0;
      setGroupMessagesAfterSequence(0);
      return;
    }
    let cancelled = false;
    setGroupMessages([]);
    setGroupMessagesHasMoreOlder(false);
    setGroupMessagesError(null);
    setGroupMessagesLoading(true);
    setGroupMessagesLoaded(false);
    groupMessagesAfterSequenceRef.current = 0;
    setGroupMessagesAfterSequence(0);
    void runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsMessagesList]({
        groupId: selectedGroupId,
        threadId: selectedGroupThreadId,
      }),
    ).then((result: BotCallResult<BotGroupMessagesListResult>) => {
      if (cancelled) return;
      setGroupMessagesLoading(false);
      setGroupMessagesLoaded(true);
      if (!result.ok) {
        setGroupMessagesError(result.error.message);
        return;
      }
      setGroupMessages(result.value.messages);
      setGroupMessagesHasMoreOlder(result.value.hasMoreOlder);
      const nextAfterSequence = nextBotGroupAfterSequence(result.value);
      groupMessagesAfterSequenceRef.current = nextAfterSequence;
      setGroupMessagesAfterSequence(nextAfterSequence);
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, selectedGroupId, selectedGroupThreadId, supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls new group messages after the last seen sequence while a thread is active
  useEffect(() => {
    if (
      environmentId === null ||
      selectedGroupId === null ||
      selectedGroupThreadId === null ||
      !groupMessagesLoaded ||
      !active ||
      !supported
    ) {
      return;
    }
    const threadId = selectedGroupThreadId;
    const scope: BotGroupScopeToken = {
      environmentId: String(environmentId),
      groupId: selectedGroupId,
      threadId,
    };
    let cancelled = false;
    let polling = false;
    const poll = async () => {
      if (polling || cancelled) return;
      polling = true;
      const drain = async () => {
        let cursor = groupMessagesAfterSequenceRef.current;
        let draining = true;
        while (draining) {
          const result = await runBotAction(environmentId, (client) =>
            client[BOT_WS_METHODS.groupsMessagesList]({
              groupId: scope.groupId,
              threadId,
              afterSequence: cursor,
            }),
          );
          if (cancelled || !botGroupScopeMatches(activeGroupScopeRef.current, scope)) return;
          if (!result.ok) return;
          const page = result.value;
          if (page.messages.length > 0) {
            setGroupMessages((current) => mergeBotGroupMessages(current, page.messages));
          }
          const nextCursor = nextBotGroupAfterSequence(page);
          const advanced = nextCursor > cursor;
          cursor = nextCursor;
          groupMessagesAfterSequenceRef.current = nextCursor;
          setGroupMessagesAfterSequence(nextCursor);
          if (!page.hasMoreNewer || !advanced) draining = false;
        }
      };
      await drain();
      polling = false;
    };
    const timer = setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    environmentId,
    selectedGroupId,
    selectedGroupThreadId,
    groupMessagesLoaded,
    active,
    supported,
  ]);

  const refresh = () => setRefreshKey((key) => key + 1);

  const refreshNow = async () => {
    if (botId === null) return;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.nowGet]({ botId }),
    );
    if (result.ok) setNow(result.value);
  };

  const openHomeChat = async () => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.homeChatOpen]({ botId }),
    );
    if (result.ok) {
      if (environmentId !== null) rememberKnownChatForBot(environmentId, botId, result.value.chat);
      setHomeChat(result.value.chat);
    }
    return result;
  };

  const resetHomeChat = async (): Promise<BotCallResult<BotHomeChatResetResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.homeChatReset]({ botId }),
    );
    if (result.ok) {
      if (environmentId !== null) rememberKnownChatForBot(environmentId, botId, result.value.chat);
      setHomeChat(result.value.chat);
    }
    return result;
  };

  const openSideChat = async (
    title: string,
  ): Promise<BotCallResult<BotSideChatOpenResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.sideChatOpen]({ botId, title }),
    );
    if (result.ok) {
      const chat = result.value.chat;
      if (environmentId !== null) rememberKnownChatForBot(environmentId, botId, chat);
      setSideChats((current) =>
        botSideChatsFromViews([
          ...current.filter((candidate) => candidate.chatId !== chat.chatId),
          chat,
        ]),
      );
    }
    return result;
  };

  const closeSideChat = async (
    chatId: string,
  ): Promise<BotCallResult<BotSideChatCloseResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.sideChatClose]({ botId, chatId }),
    );
    if (result.ok) {
      const chat = result.value.chat;
      if (environmentId !== null) rememberKnownChatForBot(environmentId, botId, chat);
      setSideChats((current) =>
        botSideChatsFromViews(
          current.map((candidate) => (candidate.chatId === chat.chatId ? chat : candidate)),
        ),
      );
    }
    return result;
  };

  const ensureChatReady = async (
    chatId: string,
  ): Promise<BotCallResult<BotChatEnsureReadyResult> | null> => {
    if (botId === null) return null;
    const request = buildBotChatEnsureReadyRequest({ botId: String(botId), chatId });
    if (!request.ok) {
      return { ok: false, error: { message: request.message, disabled: false, conflict: null } };
    }
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.chatsEnsureReady](request.value),
    );
    if (result.ok) {
      const chat = result.value.chat;
      if (environmentId !== null) rememberKnownChatForBot(environmentId, botId, chat);
      setSideChats((current) =>
        botSideChatsFromViews(
          current.some((candidate) => candidate.chatId === chat.chatId)
            ? current.map((candidate) => (candidate.chatId === chat.chatId ? chat : candidate))
            : [...current, chat],
        ),
      );
      setHomeChat((current) =>
        current !== null && current.chatId === chat.chatId ? chat : current,
      );
    }
    return result;
  };

  const loadChatHistory = async (input: {
    readonly chatId: string;
    readonly generation?: number | null | undefined;
    readonly limit?: number | null | undefined;
  }): Promise<BotCallResult<BotChatHistoryPageResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const payload = buildBotChatHistoryPayload({
      botId: String(botId),
      chatId: input.chatId,
      generation: input.generation,
      limit: input.limit,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      `bot-home:chats-history:${String(botId)}`,
    );
    setChatHistoryLoading(true);
    setChatHistoryError(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.chatsHistory](payload.value),
    );
    if (!acceptBotHomeResult(token)) return result;
    setChatHistoryLoading(false);
    if (!result.ok) {
      setChatHistoryError(result.error.message);
      return result;
    }
    const chatId = result.value.chatId;
    const segments = result.value.segments;
    setChatHistory(segments);
    setChatHistoryChatId(chatId);
    setChatHistories((current) => ({ ...current, [chatId]: segments }));
    return result;
  };

  const createItem = async (input: {
    readonly title: string;
    readonly description?: string | null;
    readonly doneMeans?: string | null;
    readonly status?: BotItemView["status"];
  }): Promise<BotCallResult<BotItemCreateResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.itemCreate]({
        botId,
        title: input.title,
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.doneMeans === undefined ? {} : { doneMeans: input.doneMeans }),
        ...(input.status === undefined ? {} : { status: input.status }),
      }),
    );
    if (result.ok) {
      const item = result.value.item;
      setItems((current) => {
        const index = current.findIndex((candidate) => candidate.itemId === item.itemId);
        if (index === -1) return [...current, item];
        return current.map((candidate, candidateIndex) =>
          candidateIndex === index ? item : candidate,
        );
      });
      void refreshNow();
    }
    return result;
  };

  const updateItem = async (input: {
    readonly itemId: string;
    readonly expectedVersion?: number;
    readonly title?: string;
    readonly description?: string | null;
    readonly status?: BotItemView["status"];
    readonly closeNote?: string | null;
  }): Promise<BotCallResult<BotItemUpdateResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.itemUpdate]({
        itemId: input.itemId,
        ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.closeNote === undefined ? {} : { closeNote: input.closeNote }),
      }),
    );
    if (result.ok) {
      const item = result.value.item;
      setItems((current) =>
        current.map((candidate) => (candidate.itemId === item.itemId ? item : candidate)),
      );
      void refreshNow();
    }
    return result;
  };

  const addItemComment = async (input: {
    readonly itemId: string;
    readonly body: string;
  }): Promise<BotCallResult<BotItemCommentResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.itemCommentAdd]({
        itemId: input.itemId,
        authorKind: "owner",
        body: input.body,
      }),
    );
    if (result.ok) {
      const comment = result.value.comment;
      setComments((current) => ({
        ...current,
        [comment.itemId]: [...(current[comment.itemId] ?? []), comment],
      }));
    }
    return result;
  };

  const removeItemFromCurrentBot = (itemId: string) => {
    setItems((current) =>
      current.some((candidate) => candidate.itemId === itemId)
        ? current.filter((candidate) => candidate.itemId !== itemId)
        : current,
    );
    setComments((current) => {
      if (!(itemId in current)) return current;
      const next = { ...current };
      delete next[itemId];
      return next;
    });
  };

  const getItem = async (
    input: MobileBotItemReferenceInput,
  ): Promise<BotCallResult<BotItemGetResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const payload =
      "itemId" in input
        ? { itemId: input.itemId }
        : { botId: BotId.make(String(input.botId)), number: input.number };
    const token = beginBotHomeRequest(environmentId, botId, null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.itemGet](payload),
    );
    if (!result.ok || !acceptBotHomeResult(token)) return result;
    const detail = result.value;
    const nextItem = botItemViewWithAssignment(detail.item, {
      assigneeKind: detail.item.assigneeKind ?? "bot",
      assignmentEvents: detail.assignmentEvents,
      movedFrom: detail.movedFrom,
    });
    if (String(nextItem.botId) === String(botId)) {
      setItems((current) =>
        current.map((candidate) =>
          candidate.itemId === nextItem.itemId ? { ...candidate, ...nextItem } : candidate,
        ),
      );
    } else {
      removeItemFromCurrentBot(nextItem.itemId);
    }
    return result;
  };

  const reassignItem = async (
    input: MobileBotItemReassignInput,
  ): Promise<BotCallResult<BotItemReassignResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const note = input.note?.trim() ?? "";
    const target: BotItemReassignTarget =
      input.target.kind === "owner"
        ? { kind: "owner" }
        : {
            kind: "bot",
            botId: BotId.make(String(input.target.botId)),
            ...(input.target.chatId === undefined ||
            input.target.chatId === null ||
            input.target.chatId.trim().length === 0
              ? {}
              : { chatId: input.target.chatId.trim() }),
          };
    const targetKey =
      target.kind === "owner" ? "owner" : `bot:${String(target.botId)}:${target.chatId ?? ""}`;
    const intentKey = `${String(environmentId)}|${String(botId)}|${input.itemId}|${String(
      input.expectedVersion,
    )}|${targetKey}|${note}`;
    const clientRequestId = botItemReassignments.clientRequestIdFor(
      BOT_WS_METHODS.itemReassign,
      intentKey,
    );
    const token = beginBotHomeRequest(environmentId, botId, null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.itemReassign]({
        itemId: input.itemId,
        expectedVersion: input.expectedVersion,
        target,
        ...(note.length === 0 ? {} : { note }),
        clientRequestId,
      }),
    );
    if (result.ok) {
      botItemReassignments.acknowledge(BOT_WS_METHODS.itemReassign, intentKey);
      if (!acceptBotHomeResult(token)) return result;
      const outcome = result.value;
      if (String(outcome.item.botId) !== String(botId)) {
        removeItemFromCurrentBot(outcome.item.itemId);
      } else {
        setItems((current) =>
          current.map((candidate) => {
            if (candidate.itemId !== outcome.item.itemId) return candidate;
            const assignmentEvents =
              outcome.item.assignmentEvents ??
              (outcome.event === null
                ? candidate.assignmentEvents
                : [...(candidate.assignmentEvents ?? []), outcome.event]);
            return {
              ...candidate,
              ...botItemViewWithAssignment(outcome.item, {
                assigneeKind:
                  outcome.item.assigneeKind ?? (target.kind === "owner" ? "owner" : "bot"),
                assignmentVersion: outcome.item.assignmentVersion ?? outcome.event?.versionAfter,
                handoffStatus: outcome.handoffStatus,
                handoffError: outcome.handoffError,
                assignmentEvents,
              }),
            };
          }),
        );
      }
      refresh();
      notifyBotSummaryRefresh();
    }
    return result;
  };

  const loadReassignTargetChats = async (
    targetBotId: string,
  ): Promise<BotCallResult<BotChatsListResult> | null> => {
    const trimmed = targetBotId.trim();
    if (trimmed.length === 0) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.chatsList]({ botId: BotId.make(trimmed), status: "open" }),
    );
    if (!result.ok) return result;
    return {
      ok: true,
      value: { chats: openBotReassignTargetChats(result.value.chats) },
    };
  };

  const upsertWait = async (input: {
    readonly reason: string;
    readonly kind?: string;
    readonly itemId?: string | null;
    readonly chatId?: string | null;
    readonly dueAt?: string | null;
  }): Promise<BotCallResult<BotWaitUpsertResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.waitUpsert]({
        botId,
        reason: input.reason,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
        ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
        ...(input.dueAt === undefined ? {} : { dueAt: input.dueAt }),
      }),
    );
    if (result.ok) {
      const wait = result.value.wait;
      setWaits((current) => {
        const index = current.findIndex((candidate) => candidate.waitId === wait.waitId);
        if (index === -1) return [...current, wait];
        return current.map((candidate, candidateIndex) =>
          candidateIndex === index ? wait : candidate,
        );
      });
      void refreshNow();
    }
    return result;
  };

  const resolveWait = async (input: {
    readonly waitId: string;
    readonly status?: "resolved" | "cancelled" | "expired";
    readonly resolution?: string | null;
  }): Promise<BotCallResult<BotWaitResolveResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.waitResolve]({
        waitId: input.waitId,
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.resolution === undefined ? {} : { resolution: input.resolution }),
      }),
    );
    if (result.ok) {
      const wait = result.value.wait;
      setWaits((current) =>
        current.map((candidate) => (candidate.waitId === wait.waitId ? wait : candidate)),
      );
      void refreshNow();
    }
    return result;
  };

  const answerWait = async (input: {
    readonly waitId: string;
    readonly decision: BotWaitDecisionInput;
    readonly expectedVersion?: number | null | undefined;
  }): Promise<BotCallResult<BotWaitAnswerResult> | null> => {
    if (botId === null) return null;
    const wireBotId = String(botId);
    const intentKey = botWaitAnswerIntentKey({
      botId: wireBotId,
      waitId: input.waitId,
      decision: input.decision,
    });
    const clientRequestId = botWaitAnswers.clientRequestIdFor(BOT_WAIT_ANSWER_OPERATION, intentKey);
    const payload = buildBotWaitAnswerPayload({
      botId: wireBotId,
      waitId: input.waitId,
      decision: input.decision,
      clientRequestId,
      expectedVersion: input.expectedVersion ?? null,
    });
    if (!payload.ok) {
      return { ok: false, error: { message: payload.message, disabled: false, conflict: null } };
    }
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.waitsAnswer](payload.value),
    );
    if (result.ok) {
      // The server settled this decision; a later tap on the same wait is a new intent.
      botWaitAnswers.acknowledge(BOT_WAIT_ANSWER_OPERATION, intentKey);
      const answered = result.value.wait;
      setWaits((current) =>
        current.map((candidate) =>
          candidate.waitId === answered.waitId
            ? {
                ...candidate,
                status: answered.status,
                resolution: answered.resolution,
                resolvedAt: answered.resolvedAt,
                version: answered.version,
              }
            : candidate,
        ),
      );
      void refreshNow();
    }
    return result;
  };

  const recheckAction = async (
    actionId: string,
  ): Promise<BotCallResult<BotActionRecheckResult> | null> => {
    if (botId === null) return null;
    const request = buildBotActionRecheckRequest({ botId: String(botId), actionId });
    if (!request.ok) {
      return { ok: false, error: { message: request.message, disabled: false, conflict: null } };
    }
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.actionsRecheck](request.value),
    );
    if (result.ok) {
      setActions((current) => upsertBotActionTrace(current, result.value.action));
      refresh();
    }
    return result;
  };

  const observedNeeds: ReadonlyArray<BotNeedSummary> =
    now === null || botId === null
      ? []
      : now.needs.map((need) => ({
          id: need.key,
          botId,
          kind: need.kind as BotNeedSummary["kind"],
          title: need.title ?? "",
          createdAt: "",
          ...(need.chatId === null ? {} : { chatId: need.chatId }),
        }));
  const needsYouCount = now === null ? 0 : computeGlobalNeedsYouBadge(observedNeeds);

  const applyThreadControl = (control: BotThreadControlView) => {
    setThreadControl(control);
    const controlThreadId = control.threadId;
    if (controlThreadId === null) return;
    const bindingId = control.bindingId;
    if (bindingId !== null) {
      const key = botWorkerKey(String(control.environmentId), String(controlThreadId));
      setWorkerBindings((current) => ({ ...current, [key]: bindingId }));
    }
    if (control.botId === null) return;
    const botIdForControl = control.botId as BotId;
    // Control state is all this call knows; a run status it does not report stays unknown.
    setWorkers((current) => {
      const index = current.findIndex(
        (candidate) =>
          candidate.environmentId === control.environmentId &&
          candidate.threadId === controlThreadId,
      );
      if (index === -1) {
        return [
          ...current,
          {
            botId: botIdForControl,
            environmentId: control.environmentId,
            threadId: controlThreadId,
            controlState: control.state,
            controlVersion: control.controlVersion,
            status: "unknown",
            latestRunId: null,
          },
        ];
      }
      const existing = current[index]!;
      if (control.controlVersion < existing.controlVersion) return current;
      if (
        existing.controlState === control.state &&
        existing.controlVersion === control.controlVersion
      ) {
        return current;
      }
      return current.map((candidate, candidateIndex) =>
        candidateIndex === index
          ? {
              ...existing,
              controlState: control.state,
              controlVersion: control.controlVersion,
            }
          : candidate,
      );
    });
  };

  const inspectThreadControl = async (
    threadId: ThreadId,
    environmentIdOverride?: EnvironmentId,
  ): Promise<BotCallResult<BotThreadControlView> | null> => {
    const target = environmentIdOverride ?? environmentId;
    if (target === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.threadControlGet]({ environmentId: target, threadId }),
    );
    if (result.ok) applyThreadControl(result.value);
    return result;
  };

  const takeOverThread = async (
    threadId: ThreadId,
    environmentIdOverride?: EnvironmentId,
  ): Promise<BotCallResult<BotThreadControlView> | null> => {
    const target = environmentIdOverride ?? environmentId;
    if (target === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.threadControlTakeOver]({ environmentId: target, threadId }),
    );
    if (result.ok) applyThreadControl(result.value);
    return result;
  };

  const handBackThread = async (input: {
    readonly threadId: ThreadId;
    readonly botId: string;
    readonly bindingId: string;
    readonly expectedVersion: number;
    readonly environmentId?: EnvironmentId;
  }): Promise<BotCallResult<BotThreadControlView> | null> => {
    const target = input.environmentId ?? environmentId;
    if (target === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.threadControlHandBack]({
        environmentId: target,
        threadId: input.threadId,
        botId: input.botId,
        bindingId: input.bindingId,
        expectedVersion: input.expectedVersion,
      }),
    );
    if (result.ok) applyThreadControl(result.value);
    return result;
  };

  const stopWorker = async (
    input: BotWorkerStopInput,
  ): Promise<BotCallResult<BotWorkerStopResult> | null> => {
    if (environmentId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.workersStop]({
        botId: input.botId,
        workerId: input.workerId,
        environmentId: input.environmentId,
        threadId: input.threadId,
      }),
    );
    if (result.ok) refresh();
    return result;
  };

  const handOffThread = async (input: {
    readonly threadId: ThreadId;
    readonly botId: string;
    readonly goal?: string | null;
    readonly targetChatId?: string | null;
  }): Promise<BotCallResult<BotHandoffResultView> | null> => {
    const result = await handOffThreadForEnvironment(environmentId, input);
    if (result !== null && result.ok) refresh();
    return result;
  };

  const upsertAutomation = async (
    input: BotAutomationDraftInput,
  ): Promise<BotCallResult<BotAutomationUpsertResult> | null> => {
    const payload = buildBotAutomationUpsertPayload(input);
    if (!payload.ok) {
      return {
        ok: false,
        error: { message: payload.message, disabled: false, conflict: null },
      };
    }
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.automationsUpsert](payload.value),
    );
    if (result.ok) {
      setAutomations((current) => upsertBotAutomationView(current, result.value.automation));
    }
    return result;
  };

  const setAutomationEnabled = async (
    automationId: string,
    enabled: boolean,
  ): Promise<BotCallResult<BotAutomationPauseResult | BotAutomationResumeResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      enabled
        ? client[BOT_WS_METHODS.automationsResume]({ automationId })
        : client[BOT_WS_METHODS.automationsPause]({ automationId }),
    );
    if (result.ok) {
      setAutomations((current) => upsertBotAutomationView(current, result.value.automation));
    }
    return result;
  };

  const runAutomationNow = async (
    automationId: string,
  ): Promise<BotCallResult<BotAutomationRunNowResult> | null> => {
    if (botId === null) return null;
    return runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.automationsRunNow]({ automationId }),
    );
  };

  const deleteAutomation = async (
    automationId: string,
    expectedEpoch?: number | null,
  ): Promise<BotCallResult<BotAutomationDeleteResultView> | null> => {
    if (environmentId === null || botId === null) return null;
    const payload = buildBotAutomationDeletePayload({ automationId, expectedEpoch });
    if (!payload.ok) return validationFailure(payload.message);
    const token = beginBotHomeRequest(environmentId, botId, null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.automationsDelete](payload.value),
    );
    if (result.ok && acceptBotHomeResult(token)) {
      const deletedAutomationId = result.value.automationId;
      // Bump the webhook resource key so a late read or mutation from before deletion cannot
      // restore a webhook for the removed automation.
      beginBotHomeRequest(environmentId, botId, botWebhookRequestKey(botId, deletedAutomationId));
      setAutomations((current) =>
        current.filter((automation) => automation.automationId !== deletedAutomationId),
      );
      setAutomationRuns((current) =>
        current.filter((run) => run.automationId !== deletedAutomationId),
      );
      setWebhooks((current) => {
        if (!(deletedAutomationId in current)) return current;
        return Object.fromEntries(
          Object.entries(current).filter(
            ([automationKey]) => automationKey !== deletedAutomationId,
          ),
        );
      });
    }
    return result;
  };

  const cancelAutomationRun = async (
    runId: string,
    expectedEpoch?: number | null,
  ): Promise<BotCallResult<BotAutomationCancelRunResultView> | null> => {
    if (environmentId === null || botId === null) return null;
    const payload = buildBotAutomationCancelRunPayload({ runId, expectedEpoch });
    if (!payload.ok) return validationFailure(payload.message);
    const token = beginBotHomeRequest(environmentId, botId, null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.automationsCancelRun](payload.value),
    );
    if (result.ok && acceptBotHomeResult(token)) {
      const updated = result.value.run;
      setAutomationRuns((current) => {
        const index = current.findIndex((run) => run.runId === updated.runId);
        if (index === -1) return [updated, ...current];
        return current.map((run, rowIndex) => (rowIndex === index ? updated : run));
      });
    }
    return result;
  };

  const loadAutomationRuns = async (
    input: {
      readonly automationId?: string | null | undefined;
      readonly limit?: number | null | undefined;
    } = {},
  ): Promise<BotCallResult<BotAutomationRunsPageResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const payload = buildBotAutomationListRunsPayload({
      botId: String(botId),
      automationId: input.automationId,
      limit: input.limit,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      `bot-home:automation-runs:${String(botId)}`,
    );
    setAutomationRunsLoading(true);
    setAutomationRunsError(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.automationsListRuns](payload.value),
    );
    if (!acceptBotHomeResult(token)) return result;
    setAutomationRunsLoading(false);
    if (!result.ok) {
      setAutomationRunsError(result.error.message);
      return result;
    }
    setAutomationRuns(result.value.runs);
    return result;
  };

  const getWebhook = async (
    target: MobileBotWebhookTarget,
  ): Promise<BotCallResult<BotWebhookGetResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const automationId = botWebhookAutomationId(target);
    if (automationId.length === 0) {
      return validationFailure(mSource(msg("Choose an automation.")));
    }
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      botWebhookRequestKey(botId, automationId),
    );
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.webhooksGet]({ botId, automationId }),
    );
    if (acceptBotHomeResult(token) && result.ok) {
      setWebhooks((current) => ({ ...current, [automationId]: result.value.webhook }));
    }
    return result;
  };

  const createWebhook = async (
    input: MobileBotWebhookCreateInput | string,
    options?: Omit<MobileBotWebhookCreateInput, "automationId">,
  ): Promise<BotCallResult<BotWebhookMutationResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const resolved: MobileBotWebhookCreateInput =
      typeof input === "string" ? { ...options, automationId: input } : input;
    const automationId = resolved.automationId.trim();
    if (automationId.length === 0) {
      return validationFailure(mSource(msg("Choose an automation.")));
    }
    const hmacSecret = resolved.hmacSecret?.trim();
    if (resolved.hmacSecret !== undefined && (hmacSecret?.length ?? 0) === 0) {
      return validationFailure(mSource(msg("HMAC secret must not be empty.")));
    }
    const chatId =
      resolved.chatId === undefined
        ? undefined
        : typeof resolved.chatId === "string"
          ? resolved.chatId.trim() || null
          : resolved.chatId;
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      botWebhookRequestKey(botId, automationId),
    );
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.webhooksCreate]({
        botId,
        automationId,
        ...(chatId === undefined ? {} : { chatId }),
        ...(hmacSecret === undefined ? {} : { hmacSecret }),
        ...(resolved.enabled === undefined ? {} : { enabled: resolved.enabled }),
      }),
    );
    if (acceptBotHomeResult(token) && result.ok) {
      setWebhooks((current) => ({ ...current, [automationId]: result.value.webhook }));
    }
    return result;
  };

  const rotateWebhook = async (
    target: MobileBotWebhookTarget,
  ): Promise<BotCallResult<BotWebhookMutationResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const automationId = botWebhookAutomationId(target);
    if (automationId.length === 0) {
      return validationFailure(mSource(msg("Choose an automation.")));
    }
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      botWebhookRequestKey(botId, automationId),
    );
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.webhooksRotate]({ botId, automationId }),
    );
    if (acceptBotHomeResult(token) && result.ok) {
      setWebhooks((current) => ({ ...current, [automationId]: result.value.webhook }));
    }
    return result;
  };

  const updateWebhookSignature = async (
    input: MobileBotWebhookSignatureUpdateInput | string,
    hmacEnabledArg?: boolean,
    options?: {
      readonly hmacSecret?: string | undefined;
      readonly rotateSecret?: boolean | undefined;
    },
  ): Promise<BotCallResult<BotWebhookMutationResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const resolved: MobileBotWebhookSignatureUpdateInput =
      typeof input === "string"
        ? {
            automationId: input,
            hmacEnabled: hmacEnabledArg === true,
            ...(options?.hmacSecret === undefined ? {} : { hmacSecret: options.hmacSecret }),
            ...(options?.rotateSecret === undefined ? {} : { rotateSecret: options.rotateSecret }),
          }
        : input;
    const automationId = resolved.automationId.trim();
    if (automationId.length === 0) {
      return validationFailure(mSource(msg("Choose an automation.")));
    }
    const hmacSecret = resolved.hmacSecret?.trim();
    if (resolved.hmacSecret !== undefined && (hmacSecret?.length ?? 0) === 0) {
      return validationFailure(mSource(msg("HMAC secret must not be empty.")));
    }
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      botWebhookRequestKey(botId, automationId),
    );
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.webhooksSignatureUpdate]({
        botId,
        automationId,
        hmacEnabled: resolved.hmacEnabled,
        ...(hmacSecret === undefined ? {} : { hmacSecret }),
        ...(resolved.rotateSecret === undefined ? {} : { rotateSecret: resolved.rotateSecret }),
      }),
    );
    if (acceptBotHomeResult(token) && result.ok) {
      setWebhooks((current) => ({ ...current, [automationId]: result.value.webhook }));
    }
    return result;
  };

  const deleteWebhook = async (
    target: MobileBotWebhookTarget,
  ): Promise<BotCallResult<BotWebhookDeleteResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const automationId = botWebhookAutomationId(target);
    if (automationId.length === 0) {
      return validationFailure(mSource(msg("Choose an automation.")));
    }
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      botWebhookRequestKey(botId, automationId),
    );
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.webhooksDelete]({ botId, automationId }),
    );
    if (acceptBotHomeResult(token) && result.ok) {
      setWebhooks((current) => ({ ...current, [automationId]: null }));
    }
    return result;
  };

  const restoreBackup = async (
    backupDir: string,
    confirmMaintenanceRestore: boolean,
  ): Promise<BotCallResult<BotBackupRestoreResult> | null> => {
    if (environmentId === null) return null;
    if (!confirmMaintenanceRestore) {
      return {
        ok: false,
        error: {
          message: mSource(
            msg("Confirm the maintenance restore impact before restoring a backup."),
          ),
          disabled: false,
          conflict: null,
        },
      };
    }
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.backupRestore]({
        backupDir,
        confirmMaintenanceRestore: true,
      }),
    );
    if (result.ok) refresh();
    return result;
  };

  const selectGroup = (groupId: string | null) => {
    if (groupId === selectedGroupId) return;
    activeGroupScopeRef.current = {
      environmentId: environmentId === null ? null : String(environmentId),
      groupId,
      threadId: null,
    };
    setSelectedGroupId(groupId);
    setSelectedGroupThreadId(null);
    setGroupThreads([]);
    setGroupThreadsCursor(null);
    setGroupThreadsError(null);
    setGroupMembers([]);
    setGroupMembersLoading(false);
    setGroupMembersError(null);
    setGroupMessages([]);
    setGroupMessagesHasMoreOlder(false);
    setGroupMessagesLoaded(false);
    setGroupMessagesError(null);
    setGroupAfterSequence(0);
  };

  const selectGroupThread = (threadId: string | null) => {
    if (threadId === selectedGroupThreadId) return;
    activeGroupScopeRef.current = {
      environmentId: environmentId === null ? null : String(environmentId),
      groupId: selectedGroupId,
      threadId,
    };
    setSelectedGroupThreadId(threadId);
    setGroupMessages([]);
    setGroupMessagesHasMoreOlder(false);
    setGroupMessagesLoaded(false);
    setGroupMessagesError(null);
    setGroupAfterSequence(0);
  };

  const loadMoreGroupThreads = async (): Promise<void> => {
    if (environmentId === null || selectedGroupId === null || groupThreadsCursor === null) return;
    const scope: BotGroupScopeToken = {
      environmentId: String(environmentId),
      groupId: selectedGroupId,
      threadId: selectedGroupThreadId,
    };
    const cursor = groupThreadsCursor;
    setGroupThreadsLoading(true);
    setGroupThreadsError(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsThreadsList]({
        groupId: scope.groupId,
        cursor,
      }),
    );
    if (!botGroupScopeMatches(activeGroupScopeRef.current, scope)) return;
    setGroupThreadsLoading(false);
    if (!result.ok) {
      setGroupThreadsError(result.error.message);
      return;
    }
    setGroupThreads((current) =>
      result.value.threads.reduce(
        (rows, thread) => upsertBotGroupThreadView(rows, thread),
        current,
      ),
    );
    setGroupThreadsCursor(result.value.nextCursor);
  };

  const loadEarlierGroupMessages = async (): Promise<void> => {
    if (
      environmentId === null ||
      selectedGroupId === null ||
      selectedGroupThreadId === null ||
      !groupMessagesHasMoreOlder
    ) {
      return;
    }
    const beforeSequence = botGroupEarliestSequence(groupMessages);
    if (beforeSequence === null) return;
    const threadId = selectedGroupThreadId;
    const scope: BotGroupScopeToken = {
      environmentId: String(environmentId),
      groupId: selectedGroupId,
      threadId,
    };
    setGroupMessagesLoading(true);
    setGroupMessagesError(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsMessagesList]({
        groupId: scope.groupId,
        threadId,
        beforeSequence,
      }),
    );
    if (!botGroupScopeMatches(activeGroupScopeRef.current, scope)) return;
    setGroupMessagesLoading(false);
    if (!result.ok) {
      setGroupMessagesError(result.error.message);
      return;
    }
    setGroupMessages((current) => mergeBotGroupMessages(current, result.value.messages));
    setGroupMessagesHasMoreOlder(result.value.hasMoreOlder);
  };

  const loadGroupMembers = async (
    groupIdInput?: string | null,
  ): Promise<BotCallResult<BotGroupMembersPageResult> | null> => {
    const groupId = groupIdInput ?? selectedGroupId;
    if (environmentId === null || botId === null || groupId === null) return null;
    const payload = buildBotGroupMembersListPayload({ groupId });
    if (!payload.ok) return validationFailure(payload.message);
    const token = beginBotHomeRequest(
      environmentId,
      botId,
      `bot-home:group-members:${String(botId)}`,
    );
    setGroupMembersLoading(true);
    setGroupMembersError(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsMembersList](payload.value),
    );
    if (!acceptBotHomeResult(token) || !groupScopeIsCurrent(groupId)) return result;
    setGroupMembersLoading(false);
    if (!result.ok) {
      setGroupMembersError(result.error.message);
      return result;
    }
    setGroupMembers(result.value.members);
    return result;
  };

  const addGroupMember = async (input: {
    readonly groupId?: string | null | undefined;
    readonly botId: string;
    readonly machineId?: string | null | undefined;
    readonly handle?: string | null | undefined;
    readonly sessionId?: string | null | undefined;
  }): Promise<BotCallResult<BotGroupMemberAddResultView> | null> => {
    if (environmentId === null || botId === null) return null;
    const groupId = input.groupId ?? selectedGroupId;
    if (groupId === null) return validationFailure(mSource(msg("Choose a group room.")));
    const payload = buildBotGroupMemberAddPayload({
      groupId,
      botId: input.botId,
      machineId: input.machineId,
      handle: input.handle,
      sessionId: input.sessionId,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const token = beginBotHomeRequest(environmentId, botId, null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsMembersAdd](payload.value),
    );
    if (result.ok && acceptBotHomeResult(token)) {
      const member = result.value.member;
      if (groupScopeIsCurrent(groupId)) {
        setGroupMembers((current) => {
          const index = current.findIndex(
            (candidate) =>
              candidate.botId === member.botId &&
              candidate.machineId === member.machineId &&
              candidate.groupId === member.groupId,
          );
          if (index === -1) return [...current, member];
          return current.map((candidate, rowIndex) => (rowIndex === index ? member : candidate));
        });
      }
      setGroups((current) =>
        current.map((group) => {
          if (group.id !== groupId) return group;
          const members = [
            ...(group.members ?? []).filter(
              (candidate) =>
                !(candidate.botId === member.botId && candidate.machineId === member.machineId),
            ),
            member,
          ];
          return {
            ...group,
            members,
            memberBotIds: Array.from(
              new Set(members.filter((row) => row.active).map((row) => row.botId)),
            ),
          };
        }),
      );
    }
    return result;
  };

  const removeGroupMember = async (input: {
    readonly groupId?: string | null | undefined;
    readonly botId: string;
    readonly machineId?: string | null | undefined;
  }): Promise<BotCallResult<BotGroupMemberRemoveResultView> | null> => {
    if (environmentId === null || botId === null) return null;
    const groupId = input.groupId ?? selectedGroupId;
    if (groupId === null) return validationFailure(mSource(msg("Choose a group room.")));
    const payload = buildBotGroupMemberRemovePayload({
      groupId,
      botId: input.botId,
      machineId: input.machineId,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const token = beginBotHomeRequest(environmentId, botId, null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsMembersRemove](payload.value),
    );
    if (result.ok && acceptBotHomeResult(token)) {
      const removedMember = result.value.member;
      const removedBotId = result.value.botId || payload.value.botId;
      const removedMachineId = removedMember?.machineId ?? payload.value.machineId;
      const matchesRemovedMember = (member: {
        readonly botId: string;
        readonly machineId: string;
      }) =>
        member.botId === removedBotId &&
        (removedMachineId === undefined || member.machineId === removedMachineId);
      if (groupScopeIsCurrent(groupId)) {
        setGroupMembers((current) => {
          let replaced = false;
          const next = current.map((member) => {
            if (!matchesRemovedMember(member)) return member;
            replaced = true;
            return removedMember === null
              ? { ...member, active: false }
              : { ...removedMember, active: false };
          });
          return !replaced && removedMember !== null
            ? [...next, { ...removedMember, active: false }]
            : next;
        });
      }
      setGroups((current) =>
        current.map((group) => {
          if (group.id !== groupId) return group;
          const members = (group.members ?? []).map((member) => {
            if (!matchesRemovedMember(member)) return member;
            return removedMember === null
              ? { ...member, active: false }
              : { ...removedMember, active: false };
          });
          return {
            ...group,
            members,
            memberBotIds: Array.from(
              new Set(members.filter((row) => row.active).map((row) => row.botId)),
            ),
          };
        }),
      );
    }
    return result;
  };

  const createGroup = async (
    input: BotGroupCreateDraftInput,
  ): Promise<BotCallResult<BotGroupsCreateResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotGroupCreatePayload(input);
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsCreate](payload.value),
    );
    if (result.ok) {
      setGroups((current) => upsertBotGroupView(current, result.value.group));
      selectGroup(result.value.group.id);
      refresh();
    }
    return result;
  };

  const createGroupThread = async (input: {
    readonly groupId: string;
    readonly title?: string | null | undefined;
  }): Promise<BotCallResult<BotGroupsThreadNewResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotGroupThreadPayload(input);
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsThreadNew](payload.value),
    );
    if (result.ok) {
      setGroupThreads((current) => upsertBotGroupThreadView(current, result.value.thread));
      selectGroupThread(result.value.thread.id);
      setGroupRunStop(null);
    }
    return result;
  };

  /** A double tap joins the first send's RPC, so one message never posts two routes. */
  const sendGroupMessage = async (input: {
    readonly groupId: string;
    readonly threadId: string;
    readonly text: string;
  }): Promise<BotCallResult<BotGroupsMessageSendResult> | null> => {
    if (environmentId === null) return null;
    const targetEnvironmentId = environmentId;
    const scopeGeneration = groupSendScopeGenerationRef.current;
    const scope: BotGroupScopeToken = {
      environmentId: String(targetEnvironmentId),
      groupId: selectedGroupId ?? input.groupId,
      threadId: selectedGroupThreadId ?? input.threadId,
    };
    // The shared key is exact text, so trim first: the payload trims, and the key must match it.
    const intentKey = botGroupMessageIntentKey({
      environmentId: String(targetEnvironmentId),
      groupId: input.groupId.trim(),
      threadId: input.threadId.trim(),
      text: input.text.trim(),
    });
    const clientRequestId = botGroupMessages.clientRequestIdFor(
      BOT_GROUP_MESSAGE_OPERATION,
      intentKey,
    );
    const payload = buildBotGroupMessagePayload({ ...input, clientRequestId });
    if (!payload.ok) return validationFailure(payload.message);
    const applyResult = (result: BotCallResult<BotGroupsMessageSendResult>): void => {
      if (!result.ok) return;
      if (
        !botGroupSendScopeIsCurrent(
          activeGroupScopeRef.current,
          scope,
          groupSendScopeGenerationRef.current,
          scopeGeneration,
        )
      ) {
        return;
      }
      const sent = result.value.message;
      if (sent.groupId === scope.groupId && sent.threadId === scope.threadId) {
        setGroupMessages((current) => mergeBotGroupMessages(current, [sent]));
      }
      setGroupRunStop(null);
      refresh();
    };
    const inFlightKey = `${String(targetEnvironmentId)}:${clientRequestId}`;
    const existing = botGroupMessageSends.get(inFlightKey);
    if (existing !== undefined) {
      existing.apply = applyResult;
      return existing.promise;
    }
    const entry: InFlightBotGroupSend = {
      promise: null as unknown as Promise<BotCallResult<BotGroupsMessageSendResult> | null>,
      apply: applyResult,
    };
    entry.promise = runBotAction(targetEnvironmentId, (client) =>
      client[BOT_WS_METHODS.groupsMessageSend]({
        groupId: payload.value.groupId,
        threadId: payload.value.threadId,
        senderKind: "user",
        senderId: payload.value.senderId,
        text: payload.value.text,
        // The server replays this id instead of posting the retried text twice.
        clientRequestId: payload.value.clientRequestId,
      }),
    ).then((result) => {
      if (result.ok) {
        // The server accepted this text; the next send of it is a new intent, not a replay.
        botGroupMessages.acknowledge(BOT_GROUP_MESSAGE_OPERATION, intentKey);
      }
      entry.apply(result);
      return result;
    });
    botGroupMessageSends.set(inFlightKey, entry);
    void entry.promise.then(
      () => {
        if (botGroupMessageSends.get(inFlightKey) === entry) {
          botGroupMessageSends.delete(inFlightKey);
        }
      },
      () => {
        if (botGroupMessageSends.get(inFlightKey) === entry) {
          botGroupMessageSends.delete(inFlightKey);
        }
      },
    );
    return entry.promise;
  };

  const stopGroupRun = async (input: {
    readonly groupId: string;
    readonly threadId: string;
  }): Promise<BotCallResult<BotGroupsRunStopResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotGroupRunStopPayload(input);
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsRunStop](payload.value),
    );
    if (result.ok) {
      setGroupRunStop(result.value);
      refresh();
    }
    return result;
  };

  const runSwitchPreflight = async (
    targetEnvironmentId: string,
  ): Promise<BotCallResult<BotSwitchPreflightResult> | null> => {
    if (botId === null) return null;
    const payload = buildBotSwitchPreflightPayload({ botId: String(botId), targetEnvironmentId });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.switchPreflight](payload.value),
    );
    if (result.ok) {
      setSwitchGate((current) =>
        botSwitchGateAfterPreflight(current, targetEnvironmentId, result.value),
      );
    }
    return result;
  };

  const initiateSwitch = async (input: {
    readonly targetEnvironmentId: string;
    readonly expectedEpoch?: number | null | undefined;
  }): Promise<BotCallResult<BotSwitchInitiateResult> | null> => {
    if (botId === null) return null;
    const blocked = botSwitchInitiateBlockedReason(
      switchGate,
      input,
      coordinatorStatus?.activeEpoch ?? null,
      String(botId),
    );
    if (blocked !== null) return validationFailure(blocked);
    const payload = buildBotSwitchInitiatePayload({
      botId: String(botId),
      targetEnvironmentId: input.targetEnvironmentId,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.switchInitiate](payload.value),
    );
    if (result.ok) {
      setSwitchGate((current) => botSwitchGateAfterSwitch(current, result.value));
      setCoordinatorStatus((current) => {
        if (current === null) return current;
        const next = botCoordinatorStateFromSwitch(current, result.value);
        return next === null ? current : { ...current, ...next };
      });
    }
    return result;
  };

  const commitSwitch = async (
    switchId: string,
  ): Promise<BotCallResult<BotSwitchCommitResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotSwitchCommitPayload({ switchId });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.switchCommit](payload.value),
    );
    if (result.ok) {
      setSwitchGate((current) => botSwitchGateAfterSwitch(current, result.value));
      setCoordinatorStatus((current) => {
        if (current === null) return current;
        const next = botCoordinatorStateFromSwitch(current, result.value);
        return next === null ? current : { ...current, ...next };
      });
      refresh();
    }
    return result;
  };

  /** One round trip for the whole move; the result carries the coordinator it left behind. */
  const moveBot = async (input: {
    readonly targetEnvironmentId: string;
    readonly expectedEpoch?: number | null | undefined;
    readonly sourceOffline?: boolean | undefined;
    readonly switchId?: string | null | undefined;
  }): Promise<BotCallResult<BotSwitchMoveResult> | null> => {
    if (botId === null) return null;
    const wireBotId = String(botId);
    const expectedEpoch = input.expectedEpoch ?? coordinatorStatus?.activeEpoch ?? null;
    const sourceOffline = input.sourceOffline === true;
    const switchId = input.switchId?.trim() ?? "";
    const intentKey = [
      wireBotId,
      input.targetEnvironmentId.trim(),
      expectedEpoch === null ? "" : String(expectedEpoch),
      String(sourceOffline),
    ].join(":");
    const clientRequestId = botSwitchMoves.clientRequestIdFor(BOT_WS_METHODS.switchMove, intentKey);
    const payload = buildBotSwitchMovePayload({
      botId: wireBotId,
      targetEnvironmentId: input.targetEnvironmentId,
      clientRequestId,
      expectedEpoch,
      sourceOffline,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const moveToken = environmentId === null ? null : beginBotMoveRequest(environmentId, botId);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.switchMove]({
        ...payload.value,
        ...(switchId.length === 0 ? {} : { switchId }),
      }),
    );
    if (result.ok) {
      // The target took the bot; a later identical move is a new intent, not a replay.
      botSwitchMoves.acknowledge(BOT_WS_METHODS.switchMove, intentKey);
      completeBotMoveIfCurrent(moveToken, () => {
        setCoordinatorStatus(result.value.state);
        setSwitchGate((current) => ({ preflight: current.preflight, switch: null }));
        // A move rebinds the Home and side chats to the new coordinator; drop stale thread refs before reloading.
        setHomeChat(null);
        setSideChats([]);
        refresh();
      });
    }
    return result;
  };

  const cancelSwitch = async (
    switchId: string,
  ): Promise<BotCallResult<BotSwitchCancelResult> | null> => {
    if (botId === null) return null;
    const payload = buildBotSwitchCancelPayload({ botId: String(botId), switchId });
    if (!payload.ok) return validationFailure(payload.message);
    // A cancel answers for the Bot that asked: a slow reply must not land on another Bot's panel.
    const cancelToken = environmentId === null ? null : beginBotMoveRequest(environmentId, botId);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.switchCancel](payload.value),
    );
    if (result.ok) {
      completeBotMoveIfCurrent(cancelToken, () => {
        setSwitchGate((current) => botSwitchGateAfterSwitch(current, result.value));
        setCoordinatorStatus((current) => {
          if (current === null) return current;
          const next = botCoordinatorStateFromSwitch(current, result.value);
          return next === null ? current : { ...current, ...next };
        });
        refresh();
      });
    }
    return result;
  };

  /** After a restore or an interrupted commit, delivery waits for the target to reconfirm. */
  const reconfirmCoordinator = async (
    targetEnvironmentId?: string | null,
  ): Promise<BotCallResult<BotSwitchReconfirmResult> | null> => {
    if (botId === null) return null;
    const rawTarget = (targetEnvironmentId ?? coordinatorStatus?.activeMachineId ?? "").trim();
    const target = resolveBotReconfirmTargetEnvironmentId({
      activeMachineId: rawTarget,
      localEnvironmentId: environmentId === null ? null : String(environmentId),
    });
    const payload = buildBotSwitchReconfirmPayload({
      botId: String(botId),
      targetEnvironmentId: target ?? "",
      expectedEpoch: coordinatorStatus?.activeEpoch ?? null,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.switchReconfirm](payload.value),
    );
    if (result.ok) {
      setCoordinatorStatus(result.value);
      setSwitchGate((current) => ({ preflight: current.preflight, switch: null }));
      refresh();
    }
    return result;
  };

  /** Replaces the bot's recorded Home after a reinstall, a re-pairing or a restored profile. */
  const rebindHomeAuthority = async (input: {
    readonly expectedHomeMachineId: string;
    readonly homeMachineId: string;
  }): Promise<BotCallResult<BotHomeAuthorityRebindResult> | null> => {
    if (botId === null) return null;
    const draft = buildBotHomeAuthorityRebindDraft({
      botId: String(botId),
      expectedHomeMachineId: input.expectedHomeMachineId,
      homeMachineId: input.homeMachineId,
    });
    if (!draft.ok) return validationFailure(botHomeAuthorityRebindFailureMessage(draft.reason));
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.homeAuthorityRebind](draft.value),
    );
    if (result.ok) {
      setHomeAuthorityRebind(result.value);
      refresh();
    }
    return result;
  };

  const retryHomeWriteIntent = async (
    intentId: string,
  ): Promise<BotCallResult<{ readonly intent: BotHomeWriteIntentView }> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      botHomeWriteIntentRetry(client, { botId, intentId }),
    );
    if (result.ok) {
      const next = result.value.intent;
      setHomeWriteIntents((current) => {
        const rest = current.filter((intent) => intent.intentId !== next.intentId);
        return next.status === "pending" || next.status === "conflict"
          ? openBotHomeWriteIntents([next, ...rest])
          : rest;
      });
    }
    return result;
  };

  const abandonHomeWriteIntent = async (
    intentId: string,
  ): Promise<BotCallResult<{ readonly intent: BotHomeWriteIntentView }> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      botHomeWriteIntentAbandon(client, { botId, intentId }),
    );
    if (result.ok) {
      const next = result.value.intent;
      setHomeWriteIntents((current) =>
        current.filter((intent) => intent.intentId !== next.intentId),
      );
    }
    return result;
  };

  const loadClosedHomeWriteIntents = async (): Promise<BotCallResult<{
    readonly intents: ReadonlyArray<BotHomeWriteIntentView>;
  }> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      botHomeWriteIntentsList(client, { botId, includeClosed: true }),
    );
    if (result.ok) {
      setClosedHomeWriteIntents(closedBotHomeWriteIntents(result.value.intents));
    }
    return result;
  };

  const setBotStatus = async (
    status: "active" | "paused",
  ): Promise<BotCallResult<BotUpdateResult> | null> => {
    if (botId === null) return null;
    const wireBotId = String(botId);
    const intentKey = `${wireBotId}|${status}`;
    const clientRequestId = botStatusUpdates.clientRequestIdFor(BOT_WS_METHODS.update, intentKey);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.update]({
        botId,
        status,
        clientRequestId,
      }),
    );
    if (result.ok) {
      botStatusUpdates.acknowledge(BOT_WS_METHODS.update, intentKey);
      setBot(result.value.bot);
      refresh();
    }
    return result;
  };

  const deleteBot = async (): Promise<BotCallResult<BotDeleteResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.delete]({ botId }),
    );
    if (result.ok) refresh();
    return result;
  };

  const copyBot = async (input: {
    readonly name: string;
    readonly includeMemory?: boolean | undefined;
  }): Promise<BotCallResult<BotCopyResult> | null> => {
    if (environmentId === null || botId === null) return null;
    const trimmedName = input.name.trim();
    if (trimmedName.length === 0) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.copy]({
        sourceBotId: botId,
        name: trimmedName,
        includeMemory: input.includeMemory ?? false,
      }),
    );
    if (result.ok) {
      rememberKnownChatForBot(environmentId, result.value.bot.botId, result.value.homeChat);
      refresh();
    }
    return result;
  };

  /** Pins, folder moves and manual ordering all ride the single `bots.update` mutation. */
  const updateBotProfile = async (
    input: BotProfileUpdateInput,
  ): Promise<BotCallResult<BotUpdateResult> | null> => {
    if (botId === null) return null;
    const payload = buildBotProfileUpdatePayload({
      botId: String(botId),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.mascot === undefined ? {} : { mascot: input.mascot }),
      ...(input.position === undefined ? {} : { position: input.position }),
      ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
      ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
    });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.update](payload.value),
    );
    if (result.ok) {
      setBot(result.value.bot);
      refresh();
    }
    return result;
  };

  const acceptSuggestion = async (
    suggestionId: string,
  ): Promise<
    | {
        readonly ok: true;
        readonly startedThreadId: ThreadId | null;
        readonly startedRunId: RunId | null;
      }
    | { readonly ok: false; readonly error: BotRpcFailure }
    | null
  > => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.suggestionsAccept]({ suggestionId }),
    );
    if (!result.ok) return { ok: false, error: result.error };
    const settled = result.value.suggestion;
    setSuggestions((current) => removeBotSuggestion(current, settled.suggestionId));
    refresh();
    return { ok: true, ...botSuggestionAcceptOutcome(result.value) };
  };

  const dismissSuggestion = async (
    suggestionId: string,
  ): Promise<BotCallResult<BotSuggestionsDismissResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.suggestionsDismiss]({ suggestionId }),
    );
    if (result.ok) {
      const settled = result.value.suggestion;
      setSuggestions((current) => removeBotSuggestion(current, settled.suggestionId));
    }
    return result;
  };

  const saveProactive = async (input: {
    readonly lookAround?: BotProactiveLookAroundDraft | undefined;
    readonly tidyUp?: BotProactiveTidyUpDraft | undefined;
  }): Promise<BotCallResult<BotProactiveSaveResult> | null> => {
    if (botId === null) return null;
    const payload = buildBotProactiveSavePayload({
      botId: String(botId),
      ...(input.lookAround === undefined ? {} : { lookAround: input.lookAround }),
      ...(input.tidyUp === undefined ? {} : { tidyUp: input.tidyUp }),
    });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.proactiveSave](payload.value),
    );
    if (result.ok) {
      setProactive(result.value);
      setLastTidyRevisionId(result.value.lastTidyRevisionId ?? null);
    }
    return result;
  };

  const runProactiveNow = async (
    kind: "look_around" | "tidy_up",
  ): Promise<BotCallResult<BotProactiveRunNowResult> | null> => {
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.proactiveRunNow]({ botId, kind }),
    );
    if (result.ok) {
      if (kind === "tidy_up") {
        const revisionId = tidyRevisionIdFromRun(result.value.run);
        setLastTidyRevisionId(revisionId);
      }
      refresh();
    }
    return result;
  };

  const undoLastTidy = async (
    revisionIdOverride?: number | null,
  ): Promise<BotCallResult<BotTidyUpUndoResult> | null> => {
    if (botId === null) return null;
    const payload = buildBotTidyUpUndoPayload({
      botId: String(botId),
      revisionId: revisionIdOverride ?? lastTidyRevisionId,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.tidyUpUndo](payload.value),
    );
    if (result.ok) {
      setLastTidyRevisionId(null);
      refresh();
    }
    return result;
  };

  const createBackup = async (
    outputDir: string,
  ): Promise<BotCallResult<BotBackupCreateResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotBackupCreatePayload({ outputDir });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.backupCreate](payload.value),
    );
    if (result.ok) {
      setBackupManifest(result.value);
      setBackupVerification(null);
    }
    return result;
  };

  const verifyBackup = async (
    backupDir: string,
  ): Promise<BotCallResult<BotBackupVerifyResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotBackupVerifyPayload({ backupDir });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.backupVerify](payload.value),
    );
    if (result.ok) setBackupVerification(result.value);
    return result;
  };

  /** The plan reads the source directory only; the import target is chosen by `applyImport`. */
  const planImport = async (input: {
    readonly sourceDir: string;
    readonly botId?: string | null | undefined;
  }): Promise<BotCallResult<BotImportPlanResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotImportPlanPayload({ sourceDir: input.sourceDir });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.importPlan](payload.value),
    );
    if (result.ok) {
      setImportPlan(result.value);
      setImportApplyResult(null);
    }
    return result;
  };

  const applyImport = async (input: {
    readonly sourceDir: string;
    readonly botId?: string | null | undefined;
    readonly selectedIds?: ReadonlyArray<string> | null | undefined;
  }): Promise<BotCallResult<BotImportApplyResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotImportApplyPayload({
      sourceDir: input.sourceDir,
      botId: input.botId ?? (botId === null ? null : String(botId)),
      selectedIds: input.selectedIds,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.importApply](payload.value),
    );
    if (result.ok) {
      setImportApplyResult(result.value);
      refresh();
    }
    return result;
  };

  const unsupportedBotsResult = <A>(): BotCallResult<A> => ({
    ok: false,
    error: {
      message: mSource(msg("Bots are unavailable on this environment.")),
      disabled: false,
      conflict: null,
    },
  });

  const startLarkQr = async (
    input: BotConnectorsLarkStartQrInput,
  ): Promise<BotCallResult<BotConnectorsLarkStartQrResult>> => {
    if (environmentId === null) return { ok: false, error: noEnvironmentFailure() };
    if (!supported || botId === null) return unsupportedBotsResult();
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.connectorsLarkStartQr]({
        botId: input.botId,
        region: input.region,
        ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
        ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
        ...(input.botName === undefined ? {} : { botName: input.botName }),
        ...(input.botDesc === undefined ? {} : { botDesc: input.botDesc }),
      }),
    );
    if (result.ok) {
      larkQrSessionRef.current = { sessionId: result.value.sessionId };
      scopedCancelledLarkQrSessionsRef.current.delete(result.value.sessionId);
    }
    return result;
  };

  const pollLarkQr = async (
    input: BotConnectorsLarkPollQrInput,
  ): Promise<BotCallResult<BotConnectorsLarkPollQrResult>> => {
    if (environmentId === null) return { ok: false, error: noEnvironmentFailure() };
    if (!supported) return unsupportedBotsResult();
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.connectorsLarkPollQr]({ sessionId: input.sessionId }),
    );
    if (!result.ok) return result;
    const polled = result.value;
    if (
      polled.status === "connected" ||
      polled.status === "pending_enable" ||
      polled.status === "pending_admin"
    ) {
      if (larkQrSessionRef.current?.sessionId === input.sessionId) {
        larkQrSessionRef.current = null;
      }
      const currentScope =
        botHomeGuard.state().environmentId === environmentId &&
        botHomeGuard.state().selectedBotId === botId;
      if (currentScope) {
        setConnectorAccounts((current) =>
          upsertBotConnectorAccount(current, botConnectorAccountSummaryFromView(polled.account)),
        );
      }
    } else if (
      polled.status === "expired" ||
      polled.status === "denied" ||
      polled.status === "error"
    ) {
      if (larkQrSessionRef.current?.sessionId === input.sessionId) {
        larkQrSessionRef.current = null;
      }
    }
    return result;
  };

  const cancelLarkQr = async (
    input: BotConnectorsLarkCancelQrInput,
  ): Promise<BotCallResult<BotConnectorsLarkCancelQrResult>> => {
    const sessionId = input.sessionId;
    if (scopedCancelledLarkQrSessionsRef.current.delete(sessionId)) {
      return { ok: true, value: { cancelled: false } };
    }
    if (larkQrSessionRef.current?.sessionId === sessionId) {
      larkQrSessionRef.current = null;
    }
    if (environmentId === null) return { ok: false, error: noEnvironmentFailure() };
    return runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.connectorsLarkCancelQr]({ sessionId }),
    );
  };

  const setupTelegramBot = async (
    input: BotConnectorsTelegramSetupInput,
  ): Promise<BotCallResult<BotConnectorsTelegramSetupResult>> => {
    if (environmentId === null) return { ok: false, error: noEnvironmentFailure() };
    if (!supported) return unsupportedBotsResult();
    return runBotAction(environmentId, (client) =>
      client[BOT_CONNECTORS_TELEGRAM_SETUP_METHOD]({
        botToken: input.botToken,
        ...(input.deleteExistingWebhook === undefined
          ? {}
          : { deleteExistingWebhook: input.deleteExistingWebhook }),
        ...(input.clearExistingWebhook === undefined
          ? {}
          : { clearExistingWebhook: input.clearExistingWebhook }),
      }),
    );
  };

  const connectConnector = async (
    input: BotConnectorConnectDraftInput,
  ): Promise<BotCallResult<BotConnectorsConnectResult> | null> => {
    const payload = buildBotConnectorConnectPayload(input);
    if (!payload.ok) {
      return {
        ok: false,
        error: { message: payload.message, disabled: false, conflict: null },
      };
    }
    if (botId === null) return null;
    if (!supported) return unsupportedBotsResult();
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.connectorsConnect](payload.value),
    );
    if (result.ok) {
      setConnectorAccounts((current) =>
        upsertBotConnectorAccount(
          current,
          botConnectorAccountSummaryFromView(result.value.account),
        ),
      );
    }
    return result;
  };

  const disconnectConnector = async (input: {
    readonly platform: string;
    readonly accountId: string;
  }): Promise<BotCallResult<BotConnectorsDisconnectResult> | null> => {
    const payload = buildBotConnectorDisconnectPayload(input);
    if (!payload.ok) {
      return {
        ok: false,
        error: { message: payload.message, disabled: false, conflict: null },
      };
    }
    if (botId === null) return null;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.connectorsDisconnect](payload.value),
    );
    if (result.ok) {
      setConnectorAccounts((current) =>
        upsertBotConnectorAccount(
          current,
          botConnectorAccountSummaryFromView(result.value.account),
        ),
      );
    }
    return result;
  };

  return {
    supported,
    bot,
    homeChat,
    items,
    now,
    needsYou: needsYouCount,
    sideChats,
    comments,
    waits,
    threadControl,
    workers,
    workerIds,
    actions,
    undeliveredResults,
    homeWriteIntents,
    closedHomeWriteIntents,
    automations,
    webhooks,
    automationRuns,
    automationRunsLoading,
    automationRunsError,
    connectorAccounts,
    suggestions,
    proactive,
    lastTidyRevisionId,
    groups,
    selectedGroupId,
    selectedGroupThreadId,
    groupThreads,
    groupThreadsCursor,
    groupThreadsLoading,
    groupThreadsError,
    groupMembers,
    groupMembersLoading,
    groupMembersError,
    groupMessages,
    groupMessagesHasMoreOlder,
    groupMessagesLoading,
    groupMessagesError,
    groupMessagesAfterSequence,
    groupRunStop,
    chatHistory,
    chatHistories,
    chatHistoryChatId,
    chatHistoryLoading,
    chatHistoryError,
    switchGate,
    backupManifest,
    backupVerification,
    importPlan,
    importApplyResult,
    coordinatorStatus,
    homeAuthorityRebind,
    loading: environmentId === null || botId === null || !supported ? false : loading,
    error: environmentId === null || botId === null || !supported ? null : error,
    disabled: environmentId === null || botId === null ? false : !supported ? true : disabled,
    refresh,
    selectGroup,
    selectGroupThread,
    loadMoreGroupThreads,
    loadEarlierGroupMessages,
    loadGroupMembers,
    addGroupMember,
    removeGroupMember,
    listGroupMembers: loadGroupMembers,
    openHomeChat,
    resetHomeChat,
    openSideChat,
    closeSideChat,
    ensureChatReady,
    loadChatHistory,
    loadChatsHistory: loadChatHistory,
    createItem,
    updateItem,
    addItemComment,
    getItem,
    reassignItem,
    loadReassignTargetChats,
    upsertWait,
    resolveWait,
    answerWait,
    recheckAction,
    inspectThreadControl,
    takeOverThread,
    handBackThread,
    stopWorker,
    handOffThread,
    upsertAutomation,
    setAutomationEnabled,
    runAutomationNow,
    deleteAutomation,
    cancelAutomationRun,
    cancelRun: cancelAutomationRun,
    loadAutomationRuns,
    listAutomationRuns: loadAutomationRuns,
    getWebhook,
    createWebhook,
    rotateWebhook,
    updateWebhookSignature,
    deleteWebhook,
    createGroup,
    createGroupThread,
    sendGroupMessage,
    stopGroupRun,
    runSwitchPreflight,
    initiateSwitch,
    commitSwitch,
    moveBot,
    cancelSwitch,
    reconfirmCoordinator,
    rebindHomeAuthority,
    retryHomeWriteIntent,
    abandonHomeWriteIntent,
    loadClosedHomeWriteIntents,
    setBotStatus,
    deleteBot,
    copyBot,
    updateBotProfile,
    acceptSuggestion,
    dismissSuggestion,
    saveProactive,
    runProactiveNow,
    undoLastTidy,
    createBackup,
    verifyBackup,
    planImport,
    applyImport,
    restoreBackup,
    startLarkQr,
    pollLarkQr,
    cancelLarkQr,
    setupTelegramBot,
    connectConnector,
    disconnectConnector,
    workerBindingId: (environmentIdInput: string, threadIdInput: string) =>
      botWorkerBindingId(workerBindings, environmentIdInput, threadIdInput),
  };
}

interface MobileGroupRoomSnapshot {
  readonly key: string;
  readonly room: BotGroupView | null;
  readonly loaded: boolean;
  readonly error: string | null;
}

interface MobileGroupThreadsSnapshot {
  readonly key: string;
  readonly threads: ReadonlyArray<BotGroupThreadView>;
  readonly nextCursor: string | null;
  readonly loaded: boolean;
  readonly error: string | null;
}

interface MobileGroupMembersSnapshot {
  readonly key: string;
  readonly members: ReadonlyArray<BotGroupMemberView>;
  readonly loaded: boolean;
  readonly error: string | null;
}

interface MobileGroupMessagesSnapshot {
  readonly key: string;
  readonly messages: ReadonlyArray<BotGroupMessageView>;
  readonly hasMoreOlder: boolean;
  readonly loaded: boolean;
  readonly error: string | null;
}

type MobileSnapshotUpdater<T> = (updater: (current: T | null) => T | null) => void;

const beginThreadsReload = (
  setThreadsSnapshot: MobileSnapshotUpdater<MobileGroupThreadsSnapshot>,
  targetKey: string,
) => {
  setThreadsSnapshot((current) =>
    current?.key === targetKey
      ? { key: targetKey, threads: [], nextCursor: null, loaded: false, error: null }
      : current,
  );
};

const reloadThreadsFirstPage = (
  targetEnvironmentId: EnvironmentId,
  targetGroupId: string,
  targetKey: string,
  setThreadsSnapshot: MobileSnapshotUpdater<MobileGroupThreadsSnapshot>,
  activeScopeRef: { readonly current: BotGroupActiveScope },
): Promise<BotCallResult<BotGroupThreadsListResult>> =>
  runBotAction(targetEnvironmentId, (client) =>
    client[BOT_WS_METHODS.groupsThreadsList]({ groupId: targetGroupId, limit: 30 }),
  ).then((page) => {
    if (
      sameBotGroupScope(
        activeScopeRef.current,
        { environmentId: String(targetEnvironmentId), groupId: targetGroupId },
        { includeThread: false },
      )
    ) {
      setThreadsSnapshot((current) => {
        if (current?.key !== targetKey) return current;
        if (!page.ok) {
          return {
            key: targetKey,
            threads: [],
            nextCursor: null,
            loaded: true,
            error: page.error.message,
          };
        }
        return {
          key: targetKey,
          threads: page.value.threads,
          nextCursor: page.value.nextCursor,
          loaded: true,
          error: null,
        };
      });
    }
    return page;
  });

const handleTopicNotFound = (input: {
  readonly targetEnvironmentId: EnvironmentId;
  readonly targetGroupId: string;
  readonly targetKey: string;
  readonly messagesKey: string;
  readonly setMessagesSnapshot: MobileSnapshotUpdater<MobileGroupMessagesSnapshot>;
  readonly setThreadsSnapshot: MobileSnapshotUpdater<MobileGroupThreadsSnapshot>;
  readonly afterSequenceRef: { current: { readonly key: string; readonly value: number } };
  readonly activeScopeRef: { readonly current: BotGroupActiveScope };
}) => {
  // Clear the stale topic page and reload the room's topics; its draft stays in the topic store
  // and is never auto-sent to a fallback topic.
  input.setMessagesSnapshot((current) =>
    current?.key === input.messagesKey
      ? { key: input.messagesKey, messages: [], hasMoreOlder: false, loaded: true, error: null }
      : current,
  );
  input.afterSequenceRef.current = { key: input.messagesKey, value: 0 };
  beginThreadsReload(input.setThreadsSnapshot, input.targetKey);
  void reloadThreadsFirstPage(
    input.targetEnvironmentId,
    input.targetGroupId,
    input.targetKey,
    input.setThreadsSnapshot,
    input.activeScopeRef,
  );
};

export const deleteBotGroupTopic = async (
  environmentId: EnvironmentId | null,
  input: { readonly groupId: string; readonly threadId: string },
): Promise<BotCallResult<BotGroupThreadDeleteView> | null> => {
  if (environmentId === null) return null;
  const groupId = input.groupId.trim();
  const threadId = input.threadId.trim();
  if (groupId.length === 0 || threadId.length === 0) return null;
  return runBotAction(environmentId, (client) =>
    client[BOT_WS_METHODS.groupsThreadDelete]({ groupId, threadId }),
  );
};

/**
 * A group room/topic workspace addressed by explicit environment, room and topic ids. It never
 * requires a selected Bot, and mutations are bound to the scope they were started for.
 */
export function useBotGroupWorkspace(input: {
  readonly environmentId: EnvironmentId | null;
  readonly groupId: string | null;
  readonly threadId?: string | null | undefined;
  readonly active?: boolean | undefined;
  readonly onActiveTopicDeleted?: ((threadId: string | null) => void) | undefined;
}) {
  const environmentId = input.environmentId;
  const groupId = input.groupId?.trim() || null;
  const requestedThreadId = input.threadId?.trim() || null;
  const active = input.active ?? true;
  const supported = useEnvironmentSupportsBots(environmentId);
  const enabled = environmentId !== null && groupId !== null && supported;
  const environmentKey = environmentId === null ? "" : String(environmentId);
  const roomKey = `${environmentKey}\u0000${groupId ?? ""}`;
  const [refreshKey, setRefreshKey] = useState(0);
  const [roomSnapshot, setRoomSnapshot] = useState<MobileGroupRoomSnapshot | null>(null);
  const [threadsSnapshot, setThreadsSnapshot] = useState<MobileGroupThreadsSnapshot | null>(null);
  const [membersSnapshot, setMembersSnapshot] = useState<MobileGroupMembersSnapshot | null>(null);
  const [messagesSnapshot, setMessagesSnapshot] = useState<MobileGroupMessagesSnapshot | null>(
    null,
  );
  const [runStop, setRunStop] = useState<BotGroupRunStopView | null>(null);
  const [deletedRequestedThread, setDeletedRequestedThread] = useState<{
    readonly key: string;
    readonly threadId: string;
  } | null>(null);
  const activeScopeRef = useRef<BotGroupActiveScope>({
    environmentId: null,
    groupId: null,
    threadId: null,
  });
  const scopeGenerationRef = useRef(0);
  const afterSequenceRef = useRef<{ readonly key: string; readonly value: number }>({
    key: "",
    value: 0,
  });
  const refreshMembersRef = useRef<
    ReadonlyArray<{ readonly botId: string; readonly machineId: string; readonly active?: boolean }>
  >([]);

  const currentRoom = roomSnapshot?.key === roomKey ? roomSnapshot : null;
  const room = currentRoom?.room ?? null;
  const roomLoaded = currentRoom?.loaded === true;
  const roomError = currentRoom?.error ?? null;
  const currentThreads = threadsSnapshot?.key === roomKey ? threadsSnapshot : null;
  const threads = currentThreads?.threads ?? [];
  const threadsLoaded = currentThreads?.loaded === true;
  const threadsError = currentThreads?.error ?? null;
  const threadsNextCursor = currentThreads?.nextCursor ?? null;
  const currentMembers = membersSnapshot?.key === roomKey ? membersSnapshot : null;
  const members = currentMembers?.members ?? [];
  const membersLoaded = currentMembers?.loaded === true;
  const membersError = currentMembers?.error ?? null;
  const effectiveRequestedThreadId =
    deletedRequestedThread?.key === roomKey && deletedRequestedThread.threadId === requestedThreadId
      ? null
      : requestedThreadId;
  const resolution = resolveBotGroupActiveThread(threads, effectiveRequestedThreadId);
  const activeThread = threadsLoaded ? resolution.thread : null;
  const activeThreadId = activeThread?.id ?? null;
  const topicMissing = threadsLoaded && resolution.missingRequested;
  const messagesKey = activeThreadId === null ? null : `${roomKey}\u0000${activeThreadId}`;
  const currentMessages =
    messagesKey !== null && messagesSnapshot?.key === messagesKey ? messagesSnapshot : null;
  const messages = currentMessages?.messages ?? [];
  const messagesLoaded = currentMessages?.loaded === true;
  const messagesError = currentMessages?.error ?? null;
  const messagesHasMoreOlderValue = currentMessages?.hasMoreOlder === true;
  const scopedRunStop =
    runStop !== null &&
    groupId !== null &&
    activeThreadId !== null &&
    runStop.groupId === groupId &&
    runStop.threadId === activeThreadId
      ? runStop
      : null;
  const repliesActive = botGroupThreadHasActiveReplies({
    messages,
    members,
    runStop: scopedRunStop,
    groupId,
    threadId: activeThreadId,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps async scope checks and member-cache refresh aligned with the routed room
  useEffect(() => {
    const nextEnvironmentId = enabled ? environmentKey : null;
    const nextGroupId = enabled ? groupId : null;
    const nextThreadId = enabled ? activeThreadId : null;
    const previousScope = activeScopeRef.current;
    if (
      previousScope.environmentId !== nextEnvironmentId ||
      previousScope.groupId !== nextGroupId ||
      previousScope.threadId !== nextThreadId
    ) {
      scopeGenerationRef.current += 1;
    }
    activeScopeRef.current = {
      environmentId: nextEnvironmentId,
      groupId: nextGroupId,
      threadId: nextThreadId,
    };
    refreshMembersRef.current = members.length > 0 ? members : (room?.members ?? []);
  }, [enabled, environmentKey, groupId, activeThreadId, members, room]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the routed room's metadata, topics and members from its environment RPCs
  useEffect(() => {
    if (environmentId === null || groupId === null || !supported) {
      // oxlint-disable-next-line react/set-state-in-effect -- leaving a room clears its loaded snapshot
      setRoomSnapshot(null);
      setThreadsSnapshot(null);
      setMembersSnapshot(null);
      setMessagesSnapshot(null);
      return;
    }
    let cancelled = false;
    const targetEnvironmentId = environmentId;
    const targetGroupId = groupId;
    const key = `${String(targetEnvironmentId)}\u0000${targetGroupId}`;
    setDeletedRequestedThread(null);
    setRoomSnapshot({ key, room: null, loaded: false, error: null });
    setThreadsSnapshot({ key, threads: [], nextCursor: null, loaded: false, error: null });
    setMembersSnapshot({ key, members: [], loaded: false, error: null });
    void Promise.all([
      runBotAction(targetEnvironmentId, (client) => client[BOT_WS_METHODS.groupsList]({})),
      runBotAction(targetEnvironmentId, (client) =>
        client[BOT_WS_METHODS.groupsThreadsList]({ groupId: targetGroupId, limit: 30 }),
      ),
      runBotAction(targetEnvironmentId, (client) =>
        client[BOT_WS_METHODS.groupsMembersList]({ groupId: targetGroupId }),
      ),
    ]).then(([groupsResult, threadsResult, membersResult]) => {
      if (cancelled) return;
      setRoomSnapshot((current) => {
        if (current?.key !== key) return current;
        if (!groupsResult.ok) {
          return { key, room: null, loaded: true, error: groupsResult.error.message };
        }
        const nextRoom =
          groupsResult.value.groups.find((entry) => entry.id === targetGroupId) ?? null;
        return { key, room: nextRoom, loaded: true, error: null };
      });
      setThreadsSnapshot((current) => {
        if (current?.key !== key) return current;
        if (!threadsResult.ok) {
          return {
            key,
            threads: [],
            nextCursor: null,
            loaded: true,
            error: threadsResult.error.message,
          };
        }
        return {
          key,
          threads: threadsResult.value.threads,
          nextCursor: threadsResult.value.nextCursor,
          loaded: true,
          error: null,
        };
      });
      setMembersSnapshot((current) => {
        if (current?.key !== key) return current;
        if (!membersResult.ok) {
          return { key, members: [], loaded: true, error: membersResult.error.message };
        }
        return { key, members: membersResult.value.members, loaded: true, error: null };
      });
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, groupId, refreshKey, supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the active topic's messages from the room's environment RPC
  useEffect(() => {
    if (environmentId === null || groupId === null || activeThreadId === null || !supported) {
      // oxlint-disable-next-line react/set-state-in-effect -- no active topic has no message page
      setMessagesSnapshot(null);
      return;
    }
    let cancelled = false;
    const targetEnvironmentId = environmentId;
    const targetGroupId = groupId;
    const targetThreadId = activeThreadId;
    const key = `${String(targetEnvironmentId)}\u0000${targetGroupId}\u0000${targetThreadId}`;
    setMessagesSnapshot({ key, messages: [], hasMoreOlder: false, loaded: false, error: null });
    afterSequenceRef.current = { key, value: 0 };
    void runBotAction(targetEnvironmentId, (client) =>
      client[BOT_WS_METHODS.groupsMessagesList]({
        groupId: targetGroupId,
        threadId: targetThreadId,
      }),
    ).then((result) => {
      if (cancelled) return;
      if (!result.ok && isBotGroupTopicNotFoundFailure(result.error)) {
        handleTopicNotFound({
          targetEnvironmentId,
          targetGroupId,
          targetKey: `${String(targetEnvironmentId)}\u0000${targetGroupId}`,
          messagesKey: key,
          setMessagesSnapshot,
          setThreadsSnapshot,
          afterSequenceRef,
          activeScopeRef,
        });
        return;
      }
      setMessagesSnapshot((current) => {
        if (current?.key !== key) return current;
        if (!result.ok) {
          return {
            key,
            messages: [],
            hasMoreOlder: false,
            loaded: true,
            error: result.error.message,
          };
        }
        afterSequenceRef.current = {
          key,
          value: sharedBotGroupNextAfterSequence(result.value),
        };
        return {
          key,
          messages: result.value.messages,
          hasMoreOlder: result.value.hasMoreOlder,
          loaded: true,
          error: null,
        };
      });
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, groupId, activeThreadId, refreshKey, supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls new messages for the active topic while the room screen is active
  useEffect(() => {
    if (
      environmentId === null ||
      groupId === null ||
      activeThreadId === null ||
      !messagesLoaded ||
      !active ||
      !supported
    ) {
      return;
    }
    let cancelled = false;
    let polling = false;
    const targetEnvironmentId = environmentId;
    const key = `${String(targetEnvironmentId)}\u0000${groupId}\u0000${activeThreadId}`;
    const scope: BotGroupScopeToken = {
      environmentId: String(targetEnvironmentId),
      groupId,
      threadId: activeThreadId,
    };
    const poll = async () => {
      if (polling || cancelled) return;
      polling = true;
      let received = false;
      let cursor = afterSequenceRef.current.key === key ? afterSequenceRef.current.value : 0;
      for (let page = 0; page < 50; page += 1) {
        const result = await runBotAction(targetEnvironmentId, (client) =>
          client[BOT_WS_METHODS.groupsMessagesList]({
            groupId: scope.groupId,
            threadId: scope.threadId ?? "",
            afterSequence: cursor,
          }),
        );
        if (cancelled || !botGroupScopeMatches(activeScopeRef.current, scope)) {
          polling = false;
          return;
        }
        if (!result.ok) {
          if (isBotGroupTopicNotFoundFailure(result.error)) {
            handleTopicNotFound({
              targetEnvironmentId,
              targetGroupId: scope.groupId,
              targetKey: `${String(targetEnvironmentId)}\u0000${scope.groupId}`,
              messagesKey: key,
              setMessagesSnapshot,
              setThreadsSnapshot,
              afterSequenceRef,
              activeScopeRef,
            });
          }
          break;
        }
        const pageValue = result.value;
        if (pageValue.messages.length > 0) {
          received = true;
          setMessagesSnapshot((current) =>
            current?.key === key
              ? {
                  ...current,
                  messages: botGroupMergeMessages(current.messages, pageValue.messages),
                }
              : current,
          );
        }
        const next = sharedBotGroupNextAfterSequence(pageValue);
        const advanced = next > cursor;
        cursor = next;
        afterSequenceRef.current = { key, value: next };
        if (!pageValue.hasMoreNewer || !advanced) break;
      }
      polling = false;
      if (received && !cancelled) {
        void refreshKnownGroupChatsForRoomMembers(targetEnvironmentId, refreshMembersRef.current);
      }
    };
    const timer = setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [environmentId, groupId, activeThreadId, messagesLoaded, active, supported]);

  const refresh = () => setRefreshKey((current) => current + 1);

  const loadMoreThreads = async (): Promise<BotCallResult<BotGroupThreadsListResult> | null> => {
    if (environmentId === null || groupId === null || threadsNextCursor === null) return null;
    const targetKey = roomKey;
    const cursor = threadsNextCursor;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsThreadsList]({ groupId, cursor }),
    );
    if (result.ok) {
      setThreadsSnapshot((current) =>
        current?.key === targetKey
          ? {
              ...current,
              threads: result.value.threads.reduce(
                (rows, thread) => upsertBotGroupThreadView(rows, thread),
                current.threads,
              ),
              nextCursor: result.value.nextCursor,
            }
          : current,
      );
    }
    return result;
  };

  const createGroupThread = async (
    titleInput?: string | null,
  ): Promise<BotCallResult<BotGroupsThreadNewResult> | null> => {
    if (environmentId === null || groupId === null) return null;
    const payload = buildBotGroupThreadPayload({ groupId, title: titleInput });
    if (!payload.ok) return validationFailure(payload.message);
    const targetEnvironmentId = environmentId;
    const targetGroupId = groupId;
    const targetKey = roomKey;
    const result = await runBotAction(targetEnvironmentId, (client) =>
      client[BOT_WS_METHODS.groupsThreadNew](payload.value),
    );
    if (
      result.ok &&
      sameBotGroupScope(
        activeScopeRef.current,
        {
          environmentId: environmentKey,
          groupId: targetGroupId,
        },
        { includeThread: false },
      )
    ) {
      setThreadsSnapshot((current) =>
        current?.key === targetKey
          ? {
              ...current,
              threads: upsertBotGroupThreadView(current.threads, result.value.thread),
            }
          : current,
      );
    }
    return result;
  };

  const deleteBotGroupTopicAction = async (
    threadIdInput: string,
  ): Promise<BotCallResult<BotGroupThreadDeleteView> | null> => {
    if (environmentId === null || groupId === null) return null;
    const targetThreadId = threadIdInput.trim();
    if (targetThreadId.length === 0) return null;
    const targetEnvironmentId = environmentId;
    const targetGroupId = groupId;
    const targetKey = roomKey;
    const result = await deleteBotGroupTopic(targetEnvironmentId, {
      groupId: targetGroupId,
      threadId: targetThreadId,
    });
    if (result === null || !result.ok) return result;
    // Guard only the room list by environment+room: switching topics inside the same room while
    // the delete is in flight still removes the topic; another room/environment drops the answer.
    if (
      !sameBotGroupScope(
        activeScopeRef.current,
        { environmentId: environmentKey, groupId: targetGroupId },
        { includeThread: false },
      )
    ) {
      return result;
    }
    const currentlyActive = sameBotGroupScope(activeScopeRef.current, {
      environmentId: environmentKey,
      groupId: targetGroupId,
      threadId: targetThreadId,
    });
    const plan = planBotGroupThreadDelete({
      threads,
      nextCursor: threadsNextCursor,
      deletedThreadId: targetThreadId,
    });
    if (plan.kind === "refetch") {
      beginThreadsReload(setThreadsSnapshot, targetKey);
      if (currentlyActive) {
        setDeletedRequestedThread({ key: targetKey, threadId: targetThreadId });
      }
      const page = await reloadThreadsFirstPage(
        targetEnvironmentId,
        targetGroupId,
        targetKey,
        setThreadsSnapshot,
        activeScopeRef,
      );
      if (
        page.ok &&
        currentlyActive &&
        sameBotGroupScope(
          activeScopeRef.current,
          { environmentId: environmentKey, groupId: targetGroupId },
          { includeThread: false },
        )
      ) {
        input.onActiveTopicDeleted?.(page.value.threads[0]?.id ?? null);
      }
      return result;
    }
    setThreadsSnapshot((current) =>
      current?.key === targetKey
        ? {
            ...current,
            threads: current.threads.filter((thread) => thread.id !== targetThreadId),
          }
        : current,
    );
    // Navigation only follows a topic the user is still viewing; a same-room topic switch keeps
    // the new active topic while the deleted one disappears from the list.
    if (currentlyActive) {
      setDeletedRequestedThread({ key: targetKey, threadId: targetThreadId });
      input.onActiveTopicDeleted?.(plan.fallbackThreadId ?? null);
    }
    return result;
  };

  const addGroupMember = async (input: {
    readonly botId: string;
    readonly machineId?: string | null | undefined;
    readonly handle?: string | null | undefined;
  }): Promise<BotCallResult<BotGroupMemberAddResultView> | null> => {
    if (environmentId === null || groupId === null) return null;
    const payload = buildBotGroupMemberAddPayload({
      groupId,
      botId: input.botId,
      machineId: input.machineId,
      handle: input.handle,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const targetKey = roomKey;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsMembersAdd](payload.value),
    );
    if (
      result.ok &&
      sameBotGroupScope(
        activeScopeRef.current,
        { environmentId: environmentKey, groupId },
        { includeThread: false },
      )
    ) {
      const member = result.value.member;
      const sameMember = (candidate: { readonly botId: string; readonly machineId: string }) =>
        candidate.botId === member.botId && candidate.machineId === member.machineId;
      setMembersSnapshot((current) => {
        if (current?.key !== targetKey) return current;
        const existing = current.members.find(sameMember);
        return {
          ...current,
          members:
            existing === undefined
              ? [...current.members, member]
              : current.members.map((candidate) => (sameMember(candidate) ? member : candidate)),
        };
      });
      setRoomSnapshot((current) => {
        if (current?.key !== targetKey || current.room === null) return current;
        const existing = (current.room.members ?? []).find(sameMember);
        const nextMembers =
          existing === undefined
            ? [...(current.room.members ?? []), member]
            : (current.room.members ?? []).map((candidate) =>
                sameMember(candidate) ? member : candidate,
              );
        return {
          ...current,
          room: {
            ...current.room,
            members: nextMembers,
            memberBotIds: Array.from(
              new Set(nextMembers.filter((row) => row.active).map((row) => row.botId)),
            ),
          },
        };
      });
    }
    return result;
  };

  const removeGroupMember = async (input: {
    readonly botId: string;
    readonly machineId?: string | null | undefined;
  }): Promise<BotCallResult<BotGroupMemberRemoveResultView> | null> => {
    if (environmentId === null || groupId === null) return null;
    const payload = buildBotGroupMemberRemovePayload({
      groupId,
      botId: input.botId,
      machineId: input.machineId,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const targetKey = roomKey;
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsMembersRemove](payload.value),
    );
    if (
      result.ok &&
      sameBotGroupScope(
        activeScopeRef.current,
        { environmentId: environmentKey, groupId },
        { includeThread: false },
      )
    ) {
      const removedBotId = result.value.botId;
      const removedMachineId = result.value.member?.machineId ?? payload.value.machineId;
      const matchesRemoved = (member: { readonly botId: string; readonly machineId: string }) =>
        member.botId === removedBotId &&
        (removedMachineId === undefined || member.machineId === removedMachineId);
      setMembersSnapshot((current) => {
        if (current?.key !== targetKey) return current;
        const returned = result.value.member;
        return {
          ...current,
          members: current.members.map((member) => {
            if (!matchesRemoved(member)) return member;
            return returned === null
              ? { ...member, active: false }
              : { ...returned, active: false };
          }),
        };
      });
      setRoomSnapshot((current) => {
        if (current?.key !== targetKey || current.room === null) return current;
        const members = (current.room.members ?? []).filter((member) => !matchesRemoved(member));
        return {
          ...current,
          room: {
            ...current.room,
            members,
            memberBotIds: Array.from(
              new Set(members.filter((row) => row.active).map((row) => row.botId)),
            ),
          },
        };
      });
    }
    return result;
  };

  const sendGroupMessage = async (input: {
    readonly groupId: string;
    readonly threadId: string;
    readonly text: string;
  }): Promise<BotCallResult<BotGroupsMessageSendResult> | null> => {
    if (environmentId === null) return null;
    const targetEnvironmentId = environmentId;
    const targetKey = roomKey;
    const targetScope = {
      environmentId: environmentKey,
      groupId: input.groupId.trim(),
      threadId: input.threadId.trim(),
    };
    const messagesKeyForScope = `${roomKey}\u0000${targetScope.threadId}`;
    const trimmedText = input.text.trim();
    const scopeGeneration = scopeGenerationRef.current;
    const intentKey = botGroupMessageIntentKey({
      environmentId: targetScope.environmentId,
      groupId: targetScope.groupId,
      threadId: targetScope.threadId,
      text: trimmedText,
    });
    const clientRequestId = botGroupMessages.clientRequestIdFor(
      BOT_GROUP_MESSAGE_OPERATION,
      intentKey,
    );
    const payload = buildBotGroupMessagePayload({
      groupId: input.groupId,
      threadId: input.threadId,
      text: input.text,
      clientRequestId,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const inFlightKey = `${String(targetEnvironmentId)}:${clientRequestId}`;
    const applyResult = (result: BotCallResult<BotGroupsMessageSendResult>): void => {
      if (!result.ok) return;
      if (
        botGroupSendScopeIsCurrent(
          activeScopeRef.current,
          targetScope,
          scopeGenerationRef.current,
          scopeGeneration,
        )
      ) {
        setMessagesSnapshot((current) =>
          current?.key === messagesKeyForScope
            ? {
                ...current,
                messages: botGroupMergeMessages(current.messages, [result.value.message]),
              }
            : current,
        );
        setRunStop(null);
        void refreshKnownGroupChatsForRoomMembers(
          targetEnvironmentId,
          targetKey === roomKey ? refreshMembersRef.current : [],
        );
      }
    };
    const existing = botGroupMessageSends.get(inFlightKey);
    if (existing !== undefined) {
      existing.apply = applyResult;
      return existing.promise;
    }
    const entry: InFlightBotGroupSend = {
      promise: null as unknown as Promise<BotCallResult<BotGroupsMessageSendResult> | null>,
      apply: applyResult,
    };
    entry.promise = runBotAction(targetEnvironmentId, (client) =>
      client[BOT_WS_METHODS.groupsMessageSend](payload.value),
    ).then((result) => {
      if (result.ok) {
        botGroupMessages.acknowledge(BOT_GROUP_MESSAGE_OPERATION, intentKey);
      }
      entry.apply(result);
      return result;
    });
    botGroupMessageSends.set(inFlightKey, entry);
    void entry.promise.then(
      () => {
        if (botGroupMessageSends.get(inFlightKey) === entry) {
          botGroupMessageSends.delete(inFlightKey);
        }
      },
      () => {
        if (botGroupMessageSends.get(inFlightKey) === entry) {
          botGroupMessageSends.delete(inFlightKey);
        }
      },
    );
    return entry.promise;
  };

  const stopGroupRun = async (input: {
    readonly groupId: string;
    readonly threadId: string;
  }): Promise<BotCallResult<BotGroupsRunStopResult> | null> => {
    if (environmentId === null) return null;
    const payload = buildBotGroupRunStopPayload(input);
    if (!payload.ok) return validationFailure(payload.message);
    const target = {
      environmentId: environmentKey,
      groupId: input.groupId.trim(),
      threadId: input.threadId.trim(),
    };
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsRunStop](payload.value),
    );
    if (result.ok && sameBotGroupScope(activeScopeRef.current, target)) {
      setRunStop(result.value);
    }
    return result;
  };

  const loadEarlierGroupMessages =
    async (): Promise<BotCallResult<BotGroupMessagesListResult> | null> => {
      if (
        environmentId === null ||
        groupId === null ||
        activeThreadId === null ||
        !messagesLoaded ||
        !messagesHasMoreOlderValue
      ) {
        return null;
      }
      const beforeSequence = sharedBotGroupEarliestSequence(messages);
      if (beforeSequence === null) return null;
      const targetScope = {
        environmentId: environmentKey,
        groupId,
        threadId: activeThreadId,
      };
      const targetKey = messagesKey;
      const result = await runBotAction(environmentId, (client) =>
        client[BOT_WS_METHODS.groupsMessagesList]({
          groupId: targetScope.groupId,
          threadId: activeThreadId,
          beforeSequence,
        }),
      );
      if (
        result.ok &&
        targetKey !== null &&
        sameBotGroupScope(activeScopeRef.current, targetScope)
      ) {
        setMessagesSnapshot((current) =>
          current?.key === targetKey
            ? {
                ...current,
                messages: botGroupMergeMessages(current.messages, result.value.messages),
                hasMoreOlder: result.value.hasMoreOlder,
              }
            : current,
        );
      }
      return result;
    };

  return {
    enabled,
    supported,
    environmentKey,
    groupId,
    requestedThreadId,
    room,
    roomLoaded,
    roomLoading: enabled && !roomLoaded,
    roomError,
    threads,
    threadsLoaded,
    threadsLoading: enabled && !threadsLoaded,
    threadsError,
    threadsNextCursor,
    members,
    membersLoaded,
    membersLoading: enabled && !membersLoaded,
    membersError,
    activeThread,
    activeThreadId,
    topicMissing,
    messages,
    messagesLoaded,
    messagesLoading: activeThreadId !== null && enabled && !messagesLoaded,
    messagesError,
    messagesHasMoreOlder: messagesHasMoreOlderValue,
    runStop: scopedRunStop,
    repliesActive,
    refresh,
    loadMoreThreads,
    createGroupThread,
    deleteBotGroupTopic: deleteBotGroupTopicAction,
    addGroupMember,
    removeGroupMember,
    sendGroupMessage,
    stopGroupRun,
    loadEarlierGroupMessages,
  };
}

export function useBotGroupRoomCount(
  selectedEnvironmentId: EnvironmentId | null,
  active = true,
): number {
  const environments = useWorkspaceEnvironments();
  const serverConfigs = useServerConfigs();
  const targets = resolveBotCapableEnvironments({
    selectedEnvironmentId,
    environments,
    serverConfigs,
  });
  const targetKey = targets.map((environment) => String(environment.environmentId)).join("\n");
  const [count, setCount] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- counts group rooms for the Home navigation row across Bot-capable environments
  useEffect(() => {
    if (!active || targetKey.length === 0) {
      // oxlint-disable-next-line react/set-state-in-effect -- losing every Bot-capable target clears the room count
      setCount(0);
      return;
    }
    let cancelled = false;
    void Promise.all(
      targetKey
        .split("\n")
        .map((environmentId) =>
          runBotAction(EnvironmentId.make(environmentId), (client) =>
            client[BOT_WS_METHODS.groupsList]({}),
          ),
        ),
    ).then((results) => {
      if (cancelled) return;
      let total = 0;
      let anySucceeded = false;
      for (const result of results) {
        if (!result.ok) continue;
        anySucceeded = true;
        total += result.value.groups.length;
      }
      setCount(anySucceeded ? total : 0);
    });
    return () => {
      cancelled = true;
    };
  }, [targetKey, active]);

  return count;
}

export function useBotGroupAccessibleBots(active = true) {
  const environments = useWorkspaceEnvironments();
  const aggregated = useMobileAggregatedBots(null, active);
  const targetIds = [...aggregated.targetEnvironmentIds];
  const environmentById = new Map(
    environments.map((environment) => [String(environment.environmentId), environment] as const),
  );
  const machines = targetIds.map((environmentId) => {
    const environment = environmentById.get(String(environmentId));
    return {
      environmentId,
      label: environment?.environmentLabel ?? String(environmentId),
      connected: environment?.connectionState === "connected",
    };
  });
  const accessibleBots = aggregated.entries
    .map((entry) => ({
      key: botGroupNamedBotKey({
        environmentId: String(entry.environmentId),
        botId: String(entry.bot.id),
      }),
      environmentId: String(entry.environmentId),
      machineLabel: entry.machineLabel,
      connected: entry.connected,
      botId: String(entry.bot.id),
      name: entry.bot.name,
      status: entry.bot.status,
      mascot: entry.bot.mascot ?? null,
    }))
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name) ||
        left.machineLabel.localeCompare(right.machineLabel) ||
        left.environmentId.localeCompare(right.environmentId) ||
        left.botId.localeCompare(right.botId),
    );
  return {
    supported: aggregated.supported,
    loading: aggregated.loading,
    error: aggregated.error,
    disabled: aggregated.disabled,
    targetEnvironmentIds: targetIds,
    machines,
    accessibleBots,
    refresh: aggregated.refresh,
  };
}

export function useBotGroupDirectory(input?: { readonly active?: boolean | undefined }) {
  const active = input?.active ?? true;
  const accessible = useBotGroupAccessibleBots(active);
  const targetKey = accessible.targetEnvironmentIds.map(String).join("\n");
  const [refreshKey, setRefreshKey] = useState(0);
  const [groupsByEnvironment, setGroupsByEnvironment] = useState<
    Readonly<Record<string, ReadonlyArray<BotGroupView>>>
  >({});
  const [loadingByEnvironment, setLoadingByEnvironment] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [errorsByEnvironment, setErrorsByEnvironment] = useState<
    Readonly<Record<string, string | null>>
  >({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads group rooms from every accessible Bot-capable environment
  useEffect(() => {
    const targets =
      targetKey.length === 0
        ? []
        : targetKey.split("\n").map((environmentId) => EnvironmentId.make(environmentId));
    if (!active || targets.length === 0) {
      // oxlint-disable-next-line react/set-state-in-effect -- losing every target drops stale rooms
      setGroupsByEnvironment({});
      setLoadingByEnvironment({});
      setErrorsByEnvironment({});
      return;
    }
    let cancelled = false;
    const loading: Record<string, boolean> = {};
    for (const environmentId of targets) loading[String(environmentId)] = true;
    setLoadingByEnvironment(loading);
    for (const environmentId of targets) {
      const key = String(environmentId);
      void runBotAction(environmentId, (client) => client[BOT_WS_METHODS.groupsList]({})).then(
        (result) => {
          if (cancelled) return;
          setLoadingByEnvironment((current) => ({ ...current, [key]: false }));
          if (!result.ok) {
            setErrorsByEnvironment((current) => ({ ...current, [key]: result.error.message }));
            return;
          }
          setErrorsByEnvironment((current) => ({ ...current, [key]: null }));
          setGroupsByEnvironment((current) => ({
            ...current,
            [key]: result.value.groups,
          }));
        },
      );
    }
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [targetKey, refreshKey, active]);

  const refresh = () => {
    setRefreshKey((current) => current + 1);
    accessible.refresh();
  };

  const createGroup = async (
    environmentId: EnvironmentId,
    input: {
      readonly id?: string | undefined;
      readonly name: string;
      readonly members?: ReadonlyArray<{
        readonly botId: string;
        readonly machineId?: string | undefined;
        readonly handle?: string | undefined;
      }>;
      readonly initialTopicTitle?: string | undefined;
    },
  ): Promise<BotCallResult<BotGroupsCreateResult> | null> => {
    const payload = buildBotGroupCreatePayload({
      name: input.name,
      members: input.members,
    });
    if (!payload.ok) return validationFailure(payload.message);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsCreate]({
        ...payload.value,
        ...(input.id === undefined ? {} : { id: input.id }),
        ...(input.initialTopicTitle === undefined
          ? {}
          : { initialTopicTitle: input.initialTopicTitle }),
      }),
    );
    if (result.ok) {
      const key = String(environmentId);
      setGroupsByEnvironment((current) => ({
        ...current,
        [key]: upsertBotGroupView(current[key] ?? [], result.value.group),
      }));
    }
    return result;
  };

  const createGroupThread = async (
    environmentId: EnvironmentId,
    groupId: string,
    title?: string | null,
  ): Promise<BotCallResult<BotGroupsThreadNewResult> | null> => {
    const payload = buildBotGroupThreadPayload({ groupId, title });
    if (!payload.ok) return validationFailure(payload.message);
    return runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.groupsThreadNew](payload.value),
    );
  };

  const rooms = accessible.machines.flatMap((machine) => {
    const key = String(machine.environmentId);
    const groups = groupsByEnvironment[key] ?? [];
    return groups.map((group) => ({
      environmentId: machine.environmentId,
      machineLabel: machine.label,
      connected: machine.connected,
      group,
    }));
  });

  return {
    supported: accessible.supported,
    loading:
      accessible.loading || Object.values(loadingByEnvironment).some((value) => value === true),
    error: accessible.error,
    disabled: accessible.disabled,
    machines: accessible.machines,
    accessibleBots: accessible.accessibleBots,
    groupsByEnvironment,
    loadingByEnvironment,
    errorsByEnvironment,
    rooms,
    refresh,
    createGroup,
    createGroupThread,
  };
}

export function useBotMemory(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  path: string,
) {
  const supported = useEnvironmentSupportsBots(environmentId);
  const [file, setFile] = useState<BotHomeFileView | null>(null);
  const [draft, setDraft] = useState("");
  const [revisions, setRevisions] = useState<ReadonlyArray<BotMemoryRevisionView>>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [undoingRevision, setUndoingRevision] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<BotVersionConflict | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected bot memory file and its revisions
  useEffect(() => {
    if (environmentId === null || botId === null || !supported) return;
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- a new file starts its read and clears the prior conflict
    setLoading(true);
    setConflict(null);
    void runBotAction(environmentId, (client) =>
      Effect.all(
        {
          file: client[BOT_WS_METHODS.homeFileRead]({ botId, path }),
          revisions: client[BOT_WS_METHODS.memoryRevisionsList]({ botId, path }),
        },
        { concurrency: "unbounded" },
      ),
    ).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setError(null);
      setFile(result.value.file);
      setDraft(result.value.file.content ?? "");
      setRevisions(result.value.revisions.revisions);
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refreshKey forces a fresh read
  }, [environmentId, botId, path, refreshKey, supported]);

  const refresh = () => setRefreshKey((key) => key + 1);

  const save = async (content: string): Promise<BotCallResult<BotHomeFileWriteResult> | null> => {
    if (environmentId === null || botId === null) return null;
    setSaving(true);
    setConflict(null);
    setError(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.homeFileWrite]({
        botId,
        path,
        content,
        ...(file === null ? {} : { baseVersion: file.revision }),
      }),
    );
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      if (result.error.conflict !== null) setConflict(result.error.conflict);
      return result;
    }
    const written = result.value;
    setFile({
      botId: written.botId,
      path: written.path,
      revision: written.revision,
      content: written.content,
      updatedAt: written.createdAt,
    });
    setDraft(written.content);
    setRefreshKey((key) => key + 1);
    return result;
  };

  const undo = async (revision: number): Promise<BotCallResult<BotMemoryUndoResult> | null> => {
    if (environmentId === null || botId === null) return null;
    setUndoingRevision(revision);
    setError(null);
    setConflict(null);
    const result = await runBotAction(environmentId, (client) =>
      client[BOT_WS_METHODS.memoryRevisionUndo]({ botId, revision }),
    );
    setUndoingRevision(null);
    if (!result.ok) {
      setError(result.error.message);
      if (result.error.conflict !== null) setConflict(result.error.conflict);
      return result;
    }
    if (result.value.path === path) {
      setDraft(result.value.content);
      setFile({
        botId: result.value.botId,
        path: result.value.path,
        revision: result.value.revision,
        content: result.value.content,
        updatedAt: result.value.createdAt,
      });
    }
    setRefreshKey((key) => key + 1);
    return result;
  };

  return {
    file,
    draft,
    setDraft,
    revisions,
    loading,
    saving,
    undoingRevision,
    error,
    conflict,
    refresh,
    save,
    undo,
  };
}

export type MobileBotHomeReturn = ReturnType<typeof useBotHome>;
export type MobileBotMemoryReturn = ReturnType<typeof useBotMemory>;
export { isBotsDisabledError, buildBotCreateRequest };
