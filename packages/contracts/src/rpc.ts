import {
  OrchestrationV2SearchThreadError,
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2SearchThreadsInput,
  OrchestrationV2SearchThreadsResult,
} from "./orchestrationV2.ts";
import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";
import {
  AgentMcpServers,
  AgentToolsList,
  AgentToolsListError,
  AgentToolsListInput,
} from "./agentTools.ts";
import {
  McpAppCallToolInput,
  McpAppCallToolResult,
  McpAppReadResourceInput,
  McpAppReadResourceResult,
  McpAppRequestError,
  McpAppToolInfo,
  McpAppToolInfoInput,
  McpAppUpdateModelContextInput,
} from "./mcpApps.ts";
import {
  PeerLink,
  PeerLinkClientPairingInput,
  PeerLinkLinkPairingInput,
  PeerLinkClientPairingResult,
  PeerLinkCreateInput,
  PeerLinkError,
  PeerLinkName,
  PeerLinkRemoveInput,
  PeerLinkRemoveResult,
  PeerLinkRequestAnswerInput,
  PeerLinkRequestError,
  ThreadHandoffError,
  PeerLinkSummary,
  PeerLinkThreadHistoryInput,
  PeerLinkSubscribeThreadInput,
  PeerLinkThreadItemInput,
  PeerLinkThreadReadError,
} from "./peerLink.ts";
import {
  ChatGptReconnectProfileInput,
  ChatGptReconnectProfile,
  ChatGptImportProfileInput,
  ChatGptHandoffInput,
  ChatGptHandoffState,
} from "./providerSetup.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { SecretSourceCheckResult } from "./settingsSecretValue.ts";
import { SecretReference } from "./secretReference.ts";
import {
  ProviderAuthCancelInput,
  ProviderAuthCompleteInput,
  ProviderAuthState,
  ProviderAuthStartInput,
  ProviderAuthRemoveMethodInput,
  ProviderAuthRespondInput,
  ProviderInstallCancelInput,
  ProviderInstallState,
  ProviderSetupError,
  ProviderSetupInput,
} from "./providerSetup.ts";

import {
  AcpRegistryAcceptUrlAuthInput,
  AcpRegistryAcceptUrlAuthResult,
  AcpRegistryDeleteSessionInput,
  AcpRegistryDeleteSessionResult,
  AcpRegistryDisableProviderInput,
  AcpRegistryDisableProviderResult,
  AcpRegistryImportSessionInput,
  AcpRegistryImportSessionResult,
  AcpRegistryListSessionsInput,
  AcpRegistryListSessionsResult,
  AcpRegistryListProvidersInput,
  AcpRegistryListProvidersResult,
  AcpRegistryLogoutInput,
  AcpRegistryLogoutResult,
  AcpRegistryManagedBinaryUninstallInput,
  AcpRegistryManagedBinaryUninstallResult,
  AcpRegistryOperationError,
  AcpRegistryPrepareInput,
  AcpRegistryPrepareResult,
  AcpRegistrySearchInput,
  AcpRegistrySearchResult,
  AcpRegistrySetProviderInput,
  AcpRegistrySetProviderResult,
} from "./acpRegistry.ts";
import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { ClientActivityReportInput } from "./background.ts";
import {
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  WorkspaceFoldersError,
  TaskFolder,
  TaskFolderError,
  WorkspaceAddTaskFolderRepositoryInput,
  WorkspaceApproveLayoutCommandsInput,
  WorkspaceLayoutCommandsInput,
  WorkspaceLayoutCommandsResult,
  WorkspaceListFoldersInput,
  WorkspaceListFoldersResult,
  WorkspaceScanFoldersInput,
  WorkspaceScanFoldersResult,
  WorkspaceTaskFolderInput,
  WorkspaceTaskFolderResult,
} from "./workspaceFolders.ts";
import {
  AgentSessionImportInput,
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionImportResult,
  AgentSessionScanInput,
  AgentSessionScanResult,
  AgentSessionScanError,
} from "./agentSessions.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  AttachmentUploadSigningKeyError,
} from "./assets.ts";
import {
  PersistChatAttachmentsError,
  PersistChatAttachmentsInput,
  PersistChatAttachmentsResult,
} from "./chatAttachment.ts";
import {
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetTurnDiffError,
} from "./checkpointDiff.ts";
import {
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
} from "./worktreeSetup.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsBranchStatus,
  VcsStatusSubscriptionInput,
  VcsRefreshStatusResponse,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewBranchCommitsInput,
  ReviewBranchCommitsResult,
  ReviewDiffFileContentsInput,
  ReviewDiffFileContentsResult,
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
} from "./review.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import { OrchestrationSearchThreadsError } from "./threadSearch.ts";
import {
  ProviderMcpSignInCompleteInput,
  ProviderMcpSignInCompleteResult,
  ProviderMcpSignInError,
  ProviderMcpSignInStartInput,
  ProviderMcpSignInStartResult,
  McpGatewayServerInput,
  McpGatewaySignOutInput,
  McpGatewayServers,
  McpGatewayServersInput,
  McpServerIcons,
  McpGatewaySignInCompleteInput,
  McpGatewaySignInStartResult,
  ProviderUploadFeedbackError,
  ProviderUploadFeedbackInput,
  ProviderUploadFeedbackResult,
} from "./provider.ts";
import { ProviderInstanceId, ProviderInstanceMutation } from "./providerInstance.ts";
import {
  IssueCandidates,
  IssueCandidatesInput,
  IssueCommentInput,
  IssueCommentsPage,
  IssueCommentsPageInput,
  IssueCreateInput,
  IssueCreateResult,
  IssueDetail,
  IssueLinkedThreadsResult,
  IssueDetailInput,
  IssueListInput,
  IssueListResult,
  IssueOperationError,
  IssueReactionInput,
  IssueScopeRef,
  IssueSetStateInput,
  IssueSummariesInput,
  IssueSummary,
  IssueTemplateList,
  IssueTrackerBindProjectInput,
  IssueTrackerConnectInput,
  IssueTrackerConnection,
  IssueTrackerConnectionError,
  IssueTrackerConnectionList,
  IssueUnavailableError,
  IssueUpdateInput,
  ThreadIssueKey,
} from "./issue.ts";
import {
  GuestShareCreateError,
  GuestShareCreateInput,
  GuestShareCreateResult,
} from "./guestShare.ts";
import { PullRequestReviewGuideResult } from "./pullRequestReviewGuide.ts";
import {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestArtifacts,
  PullRequestArtifactsInput,
  PullRequestChangeBreakdown,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDetail,
  PullRequestPreview,
  PullRequestChecks,
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestFilesViewedResult,
  PullRequestInvalidateInput,
  PullRequestRefreshSignal,
  PullRequestReportStateInput,
  PullRequestSubscribeRefreshesInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestListStatsInput,
  PullRequestListStatsResult,
  PullRequestFilterOptions,
  PullRequestFilterOptionsInput,
  PullRequestOperationError,
  PullRequestReactionInput,
  PullRequestRef,
  PullRequestRoutingResult,
  PullRequestRoutingIdentityInput,
  PullRequestRoutingIdentityResult,
  PullRequestStack,
  PullRequestLinkedThreadsResult,
  PullRequestSummary,
  PullRequestReviewerCandidateList,
  PullRequestReviewerCandidatesInput,
  PullRequestReviewerRequestInput,
  PullRequestLabelCandidateList,
  PullRequestLabelChangeInput,
  PullRequestSetFilesViewedInput,
  PullRequestSubmitReviewInput,
  PullRequestThreadCommentsInput,
  PullRequestThreadCommentsResult,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUnavailableError,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  RelayClientInstallFailedError,
  RelayClientInstallProgressEventSchema,
  RelayClientStatusSchema,
} from "./relayClient.ts";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationGetWorkflowScriptError,
  OrchestrationV2GetNativeChildWorkError,
  OrchestrationV2StopWorkflowError,
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2CommandOutputError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadHandoff,
  OrchestrationV2ThreadLaunchError,
} from "./orchestrationV2.ts";
import {
  ProjectCreateNewInput,
  ProjectCreateNewResult,
  ProjectCreateFromThreadInput,
  ProjectCreateFromThreadResult,
  ProjectEnsureScratchResult,
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectListIgnoredFilesInput,
  ProjectListIgnoredFilesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchContentsError,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  TerminalAttachInput,
  TerminalObserveInput,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalError,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  ConfiguredLocalServerUrls,
  HtmlPreviewTheme,
  PreviewCloseInput,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewClearProfileError,
  PreviewClearProfileInput,
  PreviewReportProfilesInput,
  PreviewStopLocalServerError,
  PreviewStopLocalServerInput,
  PreviewOpenInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewAdjustInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  DeviceActionInput,
  DeviceCloseInput,
  DeviceConfigureInput,
  DeviceDetail,
  DeviceDetailInput,
  DeviceError,
  DeviceListInput,
  SshDeviceHostConfig,
  DeviceEasAccount,
  DeviceEasAccountError,
  DeviceEasAccountInput,
  DeviceSimlockIdentity,
  DeviceSimlockIdentityError,
  DeviceSimlockIdentityInput,
  DeviceHostSummary,
  DeviceOpenInput,
  DeviceServiceState,
  DeviceSession,
  DeviceShutdownInput,
} from "./device.ts";
import {
  ServerConfigStreamEvent,
  DesktopUpdateCommitInput,
  OtlpEndpointCheckInput,
  ServerPrepareTriageError,
  ServerPrepareTriageInput,
  ServerPrepareTriageResult,
  OtlpEndpointCheckResult,
  ServerConfig,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ProviderRuntimeModeLimitsInput,
  ProviderRuntimeModeLimitsResult,
  ServerSelfUpdateError,
  ServerNpmRelease,
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  ServerSelfUpdateInput,
  ServerSelfUpdateProgressEvent,
  ServerSelfUpdateResult,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  HostResourcesSnapshot,
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryRetryResult,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import {
  UsageLimitSourceError,
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditResult,
} from "./providerUsageLimits.ts";
import { UsagePricing, UsageReadError, UsageSummary, UsageSummaryInput } from "./usage.ts";
import {
  StorageCleanupReport,
  DatabaseReclaimError,
  DatabaseStorageStatus,
  ServerSettings,
  ServerSettingsError,
  ServerSettingsUpdateResult,
  ClientServerSettingsPatch,
  ListTextGeneratorModelsInput,
  ListTextGeneratorModelsResult,
  TextGeneratorError,
} from "./settings.ts";
import {
  WorkflowAnswerInput,
  WorkflowRequestError,
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionDeleteInput,
  WorkflowDefinitionFiles,
  WorkflowDefinitionGetInput,
  WorkflowDefinitionSaveInput,
  WorkflowRunCancelInput,
  WorkflowRunDetail,
  WorkflowRunGetInput,
  WorkflowRunResumeInput,
  WorkflowRunsAbout,
  WorkflowRunsAboutInput,
  WorkflowCounts,
  WorkflowRunsUpdate,
  WorkflowRunsSubscribeInput,
} from "./workflow.ts";
import {
  ScheduledTaskDeleteInput,
  ScheduledTaskDeleteResult,
  ScheduledTaskError,
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskRunNowInput,
  ScheduledTaskRotateWebhookTokenInput,
  ScheduledTaskListWebhookDeliveriesInput,
  ScheduledTaskListWebhookDeliveriesResult,
  ScheduledTaskGetWebhookDeliveryInput,
  ScheduledTaskGetWebhookDeliveryResult,
  ScheduledTaskRunNowResult,
  ScheduledTaskSetEnabledInput,
  ScheduledTaskUpsertInput,
  ScheduledTaskMutationResult,
} from "./scheduledTask.ts";
import {
  HomeWidgetApplyEditsInput,
  HomeWidgetApplyEditsResult,
  HomeWidgetDeleteInput,
  HomeWidgetDeleteResult,
  HomeWidgetError,
  HomeWidgetListInput,
  HomeWidgetListResult,
} from "./homeWidget.ts";
import {
  SecretRequestAnswerInput,
  SecretRequestError,
  SecretStorePastedInput,
  SecretStorePastedResult,
} from "./secretRequest.ts";
import { AgentFeedbackAnswerInput, AgentFeedbackRequestError } from "./agentFeedback.ts";
import {
  ProjectCloneActionInput,
  ProjectCloneActionResult,
  ProjectCloneListEvent,
  ProjectCloneStartInput,
  ProjectCloneStartResult,
  ProjectCloneSubscribeInput,
} from "./projectClone.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishHostInput,
  SourceControlPublishHostResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
  SourceControlAppAccess,
  SourceControlAppAccessInput,
  SourceControlStarredInput,
  SourceControlSignInError,
  SourceControlSignInInput,
  SourceControlSignInPrompt,
  SourceControlSignInResult,
} from "./sourceControl.ts";
import { VcsError } from "./vcs.ts";
import { Project, ProjectMutation, ProjectMutationError } from "./project.ts";
import {
  BotChatKind,
  BotChatStatus,
  BotConnectorPlatform,
  BotCreateInput,
  BotFolderId,
  BotFolderView,
  BotRpcError,
  BotUpdateInput,
} from "./bots.ts";
import { BotId, BotMemoryPath } from "./botMcp.ts";

export const WS_METHODS = {
  projectsListEntries: "projects.listEntries",
  projectsListIgnoredFiles: "projects.listIgnoredFiles",
  projectsReadFile: "projects.readFile",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  projectsMutate: "projects.mutate",
  projectsEnsureScratch: "projects.ensureScratch",
  projectsCreateNew: "projects.createNew",
  projectsCreateFromThread: "projects.createFromThread",
  threadsMoveWorkspace: "threads.moveWorkspace",

  shellOpenInEditor: "shell.openInEditor",

  filesystemBrowse: "filesystem.browse",
  workspaceListFolders: "workspace.listFolders",
  workspaceScanFolders: "workspace.scanFolders",
  workspaceTaskFolder: "workspace.taskFolder",
  workspaceAddTaskFolderRepository: "workspace.addTaskFolderRepository",
  workspaceLayoutCommands: "workspace.layoutCommands",
  workspaceApproveLayoutCommands: "workspace.approveLayoutCommands",
  filesystemGetMetadata: "filesystem.getMetadata",
  agentSessionsScan: "agentSessions.scan",
  agentSessionsImport: "agentSessions.import",
  assetsCreateUrl: "assets.createUrl",
  assetsPersistChatAttachments: "assets.persistChatAttachments",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  attachmentsDelete: "attachments.delete",

  mcpAppsCallTool: "mcpApps.callTool",
  mcpAppsToolInfo: "mcpApps.toolInfo",
  mcpAppsReadResource: "mcpApps.readResource",
  mcpAppsUpdateModelContext: "mcpApps.updateModelContext",

  providerUploadFeedback: "provider.uploadFeedback",
  providerMcpSignInStart: "provider.mcpSignIn.start",
  mcpGatewayServers: "mcpGateway.servers",
  mcpServerIcons: "mcpGateway.serverIcons",
  mcpGatewaySignInStart: "mcpGateway.signIn.start",
  mcpGatewaySignInComplete: "mcpGateway.signIn.complete",
  mcpGatewaySignOut: "mcpGateway.signOut",
  providerMcpSignInComplete: "provider.mcpSignIn.complete",
  providerAuthStart: "provider.auth.start",
  providerConsumeResetCredit: "provider.consumeResetCredit",
  providerAuthComplete: "provider.auth.complete",
  chatGptReconnectProfile: "provider.chatgpt.reconnect-profile",
  chatGptImportProfile: "provider.chatgpt.import-profile",
  chatGptHandoffSubscribe: "provider.chatgpt.handoff.subscribe",
  providerAuthRespond: "provider.auth.respond",
  providerAuthCancel: "provider.auth.cancel",
  providerAuthRemoveMethod: "provider.auth.removeMethod",
  providerAuthLogout: "provider.auth.logout",
  providerAuthSubscribe: "provider.auth.subscribe",
  providerInstallStart: "provider.install.start",
  providerInstallCancel: "provider.install.cancel",
  providerInstallSubscribe: "provider.install.subscribe",
  providerInstallRemove: "provider.install.remove",

  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  reviewGetBranchCommits: "review.getBranchCommits",
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGetDiffFileContents: "review.getDiffFileContents",

  terminalOpen: "terminal.open",
  terminalAttach: "terminal.attach",
  terminalObserve: "terminal.observe",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalClose: "terminal.close",

  previewOpen: "preview.open",
  previewResize: "preview.resize",
  previewAdjust: "preview.adjust",
  previewClose: "preview.close",
  previewList: "preview.list",
  previewClearProfile: "preview.clearProfile",
  previewReportProfiles: "preview.reportProfiles",
  previewReportStatus: "preview.reportStatus",
  previewStopLocalServer: "preview.stopLocalServer",

  deviceConfigure: "device.configure",
  deviceList: "device.list",
  deviceTestHost: "device.testHost",
  deviceEasAccount: "device.easAccount",
  deviceSimlockIdentity: "device.simlockIdentity",
  deviceOpen: "device.open",
  deviceClose: "device.close",
  deviceShutdown: "device.shutdown",
  deviceDetail: "device.detail",
  deviceAction: "device.action",

  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverGetNpmRelease: "server.getNpmRelease",
  serverRefreshProviders: "server.refreshProviders",
  toolsList: "tools.list",
  toolsAgentMcpServers: "tools.agentMcpServers",
  serverGetProviderRuntimeModeLimits: "server.getProviderRuntimeModeLimits",
  serverUpdateProvider: "server.updateProvider",
  serverUpdateServer: "server.updateServer",
  serverUpdateServerWithProgress: "server.updateServerWithProgress",
  serverCommitDesktopUpdate: "server.commitDesktopUpdate",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverRunStorageCleanup: "server.runStorageCleanup",
  serverGetStorageCleanupReport: "server.getStorageCleanupReport",
  serverGetDatabaseStorage: "server.getDatabaseStorage",
  serverReclaimDatabaseSpace: "server.reclaimDatabaseSpace",
  peerLinksList: "peerLinks.list",
  peerLinksNames: "peerLinks.names",
  threadHandoffOptions: "threadHandoff.options",
  threadHandoffStart: "threadHandoff.start",
  threadHandoffCancel: "threadHandoff.cancel",
  threadHandoffAdopt: "threadHandoff.adopt",
  peerLinksLink: "peerLinks.link",
  peerLinksUnlink: "peerLinks.unlink",
  peerLinksAnswerRequest: "peerLinks.answerRequest",
  peerLinksSubscribeThread: "peerLinks.subscribeThread",
  peerLinksThreadHistoryPage: "peerLinks.threadHistoryPage",
  peerLinksThreadItem: "peerLinks.threadItem",
  peerLinksPairClient: "peerLinks.pairClient",
  peerLinksPairLink: "peerLinks.pairLink",
  serverGetSettings: "server.getSettings",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverCheckSecretSource: "server.checkSecretSource",
  serverSearchAcpRegistry: "server.searchAcpRegistry",
  serverPrepareAcpRegistryAgent: "server.prepareAcpRegistryAgent",
  serverUninstallAcpRegistryManagedBinary: "server.uninstallAcpRegistryManagedBinary",
  serverAcceptAcpRegistryUrlAuth: "server.acceptAcpRegistryUrlAuth",
  serverListAcpRegistrySessions: "server.listAcpRegistrySessions",
  serverImportAcpRegistrySession: "server.importAcpRegistrySession",
  serverDeleteAcpRegistrySession: "server.deleteAcpRegistrySession",
  serverListAcpRegistryProviders: "server.listAcpRegistryProviders",
  serverSetAcpRegistryProvider: "server.setAcpRegistryProvider",
  serverDisableAcpRegistryProvider: "server.disableAcpRegistryProvider",
  serverLogoutAcpRegistry: "server.logoutAcpRegistry",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetHostResources: "server.getHostResources",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverCheckOtlpEndpoint: "server.checkOtlpEndpoint",
  serverListTextGeneratorModels: "server.listTextGeneratorModels",
  serverPrepareTriage: "server.prepareTriage",
  serverSignalProcess: "server.signalProcess",
  serverReportClientActivity: "server.reportClientActivity",
  serverGetUsageSummary: "server.getUsageSummary",
  serverRefreshUsageRates: "server.refreshUsageRates",

  workflowsSubscribe: "workflows.subscribe",
  workflowsCounts: "workflows.counts",
  workflowsGet: "workflows.get",
  workflowsAbout: "workflows.about",
  workflowsAnswer: "workflows.answer",
  workflowsResume: "workflows.resume",
  workflowsCancel: "workflows.cancel",
  workflowsGetDefinition: "workflows.getDefinition",
  workflowsSaveDefinition: "workflows.saveDefinition",
  workflowsDeleteDefinition: "workflows.deleteDefinition",

  scheduledTasksSubscribe: "scheduledTasks.subscribe",
  homeWidgetsSubscribe: "homeWidgets.subscribe",
  homeWidgetsDelete: "homeWidgets.delete",
  homeWidgetsApplyEdits: "homeWidgets.applyEdits",

  // Bots live in their own RPC group: the shared group is already near the instantiation limit.
  botList: "bots.list",
  botGet: "bots.get",
  botCreate: "bots.create",
  botUpdate: "bots.update",
  botDelete: "bots.delete",
  botCopy: "bots.copy",
  botTemplatesList: "bots.templates.list",
  botHomeChatOpen: "bots.homeChat.open",
  botHomeChatReset: "bots.homeChat.reset",
  botSideChatOpen: "bots.sideChat.open",
  botSideChatClose: "bots.sideChat.close",
  botHomeFileRead: "bots.homeFile.read",
  botHomeFileWrite: "bots.homeFile.write",
  botMemoryRevisionsList: "bots.memoryRevisions.list",
  botMemoryRevisionUndo: "bots.memoryRevision.undo",
  botHomeWriteIntentsList: "bots.homeWriteIntents.list",
  botHomeWriteIntentRetry: "bots.homeWriteIntent.retry",
  botHomeWriteIntentAbandon: "bots.homeWriteIntent.abandon",
  botItemList: "bots.items.list",
  botItemCreate: "bots.items.create",
  botItemUpdate: "bots.items.update",
  botItemCommentAdd: "bots.items.comment.add",
  botWaitUpsert: "bots.waits.upsert",
  botWaitResolve: "bots.waits.resolve",
  botWaitsAnswer: "bots.waits.answer",
  botActionsList: "bots.actions.list",
  botActionsRecheck: "bots.actions.recheck",
  botChatsEnsureReady: "bots.chats.ensureReady",
  botNowGet: "bots.now.get",
  botWorkspaceGet: "bots.workspace.get",
  botChangesList: "bots.changes.list",
  botThreadResolve: "bots.thread.resolve",
  botThreadControlGet: "bots.threadControl.get",
  botThreadControlTakeOver: "bots.threadControl.takeOver",
  botThreadControlHandBack: "bots.threadControl.handBack",
  botChatsList: "bots.chats.list",
  botItemCommentsList: "bots.items.comments.list",
  botWaitsList: "bots.waits.list",
  botWorkersList: "bots.workers.list",
  botWorkersStop: "bots.workers.stop",
  botHandoffThread: "bots.handoff.thread",
  botAutomationsList: "bots.automations.list",
  botAutomationsUpsert: "bots.automations.upsert",
  botAutomationsPause: "bots.automations.pause",
  botAutomationsResume: "bots.automations.resume",
  botAutomationsRunNow: "bots.automations.runNow",
  botConnectorsList: "bots.connectors.list",
  botConnectorsConnect: "bots.connectors.connect",
  botConnectorsDisconnect: "bots.connectors.disconnect",
  botFoldersList: "bots.folders.list",
  botFoldersUpsert: "bots.folders.upsert",
  botFoldersDelete: "bots.folders.delete",
  botProactiveGet: "bots.proactive.get",
  botProactiveSave: "bots.proactive.save",
  botProactiveRunNow: "bots.proactive.runNow",
  botSuggestionsList: "bots.suggestions.list",
  botSuggestionsAccept: "bots.suggestions.accept",
  botSuggestionsDismiss: "bots.suggestions.dismiss",
  botTidyUpUndo: "bots.tidyUp.undo",
  botGroupsList: "bots.groups.list",
  botGroupsCreate: "bots.groups.create",
  botGroupsThreadNew: "bots.groups.thread.new",
  botGroupsThreadsList: "bots.groups.threads.list",
  botGroupsMessagesList: "bots.groups.messages.list",
  botGroupsMessageSend: "bots.groups.message.send",
  botGroupsRunStop: "bots.groups.run.stop",
  botSummariesList: "bots.summaries.list",
  botSwitchStatus: "bots.switch.status",
  botSwitchPreflight: "bots.switch.preflight",
  botSwitchInitiate: "bots.switch.initiate",
  botSwitchCommit: "bots.switch.commit",
  botSwitchMove: "bots.switch.move",
  botSwitchCancel: "bots.switch.cancel",
  botSwitchReconfirm: "bots.switch.reconfirm",
  botHomeAuthorityRebind: "bots.homeAuthority.rebind",
  botBackupCreate: "bots.backup.create",
  botBackupVerify: "bots.backup.verify",
  botBackupRestore: "bots.backup.restore",
  botImportPlan: "bots.import.plan",
  botImportApply: "bots.import.apply",
  scheduledTasksUpsert: "scheduledTasks.upsert",
  scheduledTasksSetEnabled: "scheduledTasks.setEnabled",
  scheduledTasksDelete: "scheduledTasks.delete",
  scheduledTasksRunNow: "scheduledTasks.runNow",
  scheduledTasksRotateWebhookToken: "scheduledTasks.rotateWebhookToken",
  secretsAnswerRequest: "secrets.answerRequest",
  secretsStorePasted: "secrets.storePasted",
  agentFeedbackAnswerRequest: "agentFeedback.answerRequest",
  guestShareCreate: "guestShare.create",
  scheduledTasksListWebhookDeliveries: "scheduledTasks.listWebhookDeliveries",
  scheduledTasksGetWebhookDelivery: "scheduledTasks.getWebhookDelivery",

  cloudGetRelayClientStatus: "cloud.getRelayClientStatus",
  cloudInstallRelayClient: "cloud.installRelayClient",

  pullRequestsList: "pullRequests.list",
  pullRequestsListStats: "pullRequests.listStats",
  pullRequestsFilterOptions: "pullRequests.filterOptions",
  pullRequestsSummary: "pullRequests.summary",
  pullRequestsRouting: "pullRequests.routing",
  pullRequestsRoutingIdentity: "pullRequests.routingIdentity",
  pullRequestsStack: "pullRequests.stack",
  pullRequestsLinkedThreads: "pullRequests.linkedThreads",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsPreview: "pullRequests.preview",
  pullRequestsChecks: "pullRequests.checks",
  pullRequestsActivity: "pullRequests.activity",
  pullRequestsArtifacts: "pullRequests.artifacts",
  pullRequestsReviewGuide: "pullRequests.reviewGuide",
  pullRequestsGenerateReviewGuide: "pullRequests.generateReviewGuide",
  pullRequestsThreadComments: "pullRequests.threadComments",
  pullRequestsDiffFileContents: "pullRequests.diffFileContents",
  pullRequestsFilesViewed: "pullRequests.filesViewed",
  pullRequestsChangeBreakdown: "pullRequests.changeBreakdown",
  pullRequestsSetFilesViewed: "pullRequests.setFilesViewed",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsUpdate: "pullRequests.update",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsUpdateComment: "pullRequests.updateComment",
  pullRequestsSubmitReview: "pullRequests.submitReview",
  pullRequestsReplyToThread: "pullRequests.replyToThread",
  pullRequestsSetThreadResolution: "pullRequests.setThreadResolution",
  pullRequestsSetReaction: "pullRequests.setReaction",
  pullRequestsInvalidate: "pullRequests.invalidate",
  pullRequestsReportState: "pullRequests.reportState",
  pullRequestsSubscribeRefreshes: "pullRequests.subscribeRefreshes",
  pullRequestsSubscribeLinkedThreadRefreshes: "pullRequests.subscribeLinkedThreadRefreshes",
  pullRequestsReviewerCandidates: "pullRequests.reviewerCandidates",
  pullRequestsRequestReviewers: "pullRequests.requestReviewers",
  pullRequestsLabelCandidates: "pullRequests.labelCandidates",
  pullRequestsSetLabels: "pullRequests.setLabels",

  // Issue tracking methods
  issuesList: "issues.list",
  issuesDetail: "issues.detail",
  issuesSummaries: "issues.summaries",
  issuesComments: "issues.comments",
  issuesTemplates: "issues.templates",
  issuesCandidates: "issues.candidates",
  issuesCreate: "issues.create",
  issuesComment: "issues.comment",
  issuesUpdate: "issues.update",
  issuesSetState: "issues.setState",
  issuesReact: "issues.react",
  issuesLinkedThreads: "issues.linkedThreads",
  issueTrackersList: "issueTrackers.list",
  issueTrackersConnect: "issueTrackers.connect",
  issueTrackersBindProject: "issueTrackers.bindProject",

  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",
  sourceControlPublishHost: "sourceControl.publishHost",
  sourceControlSignInStart: "sourceControl.signInStart",
  sourceControlSignInWait: "sourceControl.signInWait",
  sourceControlSignInCancel: "sourceControl.signInCancel",
  sourceControlAppAccess: "sourceControl.appAccess",
  sourceControlStarred: "sourceControl.starred",
  sourceControlStar: "sourceControl.star",
  projectCloneStart: "projectClone.start",
  projectCloneCancel: "projectClone.cancel",
  projectCloneRetry: "projectClone.retry",
  subscribeProjectClones: "subscribeProjectClones",

  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeVcsBranch: "subscribeVcsBranch",
  vcsRefreshBranch: "vcs.refreshBranch",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeHtmlPreviewTheme: "subscribeHtmlPreviewTheme",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeDeviceState: "subscribeDeviceState",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",
} as const;

const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    serverTime: Schema.optionalKey(IsoDateTime),
  }),
  error: EnvironmentAuthorizationError,
});

const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    instanceId: Schema.optional(ProviderInstanceId),
    cwd: Schema.optional(TrimmedNonEmptyString),
    fresh: Schema.optional(Schema.Boolean),
    /** Bypass model caches; explicit rediscovery may open sessions, background refreshes must not. */
    refreshModels: Schema.optional(Schema.Boolean),
    /**
     * A model picker opened: refetch a model manifest older than a few minutes and probe providers
     * only when it changed. The other fields are ignored and the config stream carries the result.
     */
    modelCatalogOnly: Schema.optional(Schema.Boolean),
    /**
     * Usage limits view refreshed: refresh usage limit sources and provider usage limits in
     * parallel without full provider health checks, PATH/maintenance lookups, or model discovery.
     * The config stream carries the result. Set `fresh` only for a user's refresh, so providers
     * that read limits at most once per interval, such as Antigravity, read again now.
     */
    limitsOnly: Schema.optional(Schema.Boolean),
    /** Read secret references again; unlocking a vault can prompt on the host, so only explicit user refreshes ask. */
    reloadSecrets: Schema.optional(Schema.Boolean),
    /**
     * Reply without snapshots, or with only the requested instance's cwd snapshot. Snapshots then
     * reach the client only through these replies, so another client's scan shows on its next
     * refresh, at most one TTL later.
     */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: add /usage-limits to the replied snapshot. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: a failed cwd scan replies with the machine catalog as a pending snapshot. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * Reply with no providers; the config stream carries the result. For callers that only wait
     * for the refresh. Ignored with `instanceId` and `cwd`, whose reply is the snapshot.
     */
    omitProviders: Schema.optional(Schema.Boolean),
    /**
     * With `providerCatalogsOnDemand`, a cwd reply also carries the machine slash command names
     * and skills with their `catalogDigest`. Sent by a client whose held lists are not current.
     */
    machineCatalog: Schema.optional(Schema.Boolean),
  }),
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([EnvironmentAuthorizationError, ProviderSetupError]),
});

const WsServerGetProviderRuntimeModeLimitsRpc = Rpc.make(
  WS_METHODS.serverGetProviderRuntimeModeLimits,
  {
    payload: ProviderRuntimeModeLimitsInput,
    success: ProviderRuntimeModeLimitsResult,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

const ProviderSetupRpcError = Schema.Union([ProviderSetupError, EnvironmentAuthorizationError]);

const WsProviderConsumeResetCreditRpc = Rpc.make(WS_METHODS.providerConsumeResetCredit, {
  payload: ProviderConsumeResetCreditInput,
  success: ProviderConsumeResetCreditResult,
  error: Schema.Union([ProviderSetupError, UsageLimitSourceError, EnvironmentAuthorizationError]),
});

const WsProviderAuthStartRpc = Rpc.make(WS_METHODS.providerAuthStart, {
  payload: ProviderAuthStartInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRespondRpc = Rpc.make(WS_METHODS.providerAuthRespond, {
  payload: ProviderAuthRespondInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthCompleteRpc = Rpc.make(WS_METHODS.providerAuthComplete, {
  payload: ProviderAuthCompleteInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsChatGptReconnectProfileRpc = Rpc.make(WS_METHODS.chatGptReconnectProfile, {
  payload: ChatGptReconnectProfileInput,
  success: Schema.NullOr(ChatGptReconnectProfile),
  error: ProviderSetupRpcError,
});
const WsChatGptImportProfileRpc = Rpc.make(WS_METHODS.chatGptImportProfile, {
  payload: ChatGptImportProfileInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});
const WsChatGptHandoffSubscribeRpc = Rpc.make(WS_METHODS.chatGptHandoffSubscribe, {
  payload: ChatGptHandoffInput,
  success: ChatGptHandoffState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderAuthCancelRpc = Rpc.make(WS_METHODS.providerAuthCancel, {
  payload: ProviderAuthCancelInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRemoveMethodRpc = Rpc.make(WS_METHODS.providerAuthRemoveMethod, {
  payload: ProviderAuthRemoveMethodInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthLogoutRpc = Rpc.make(WS_METHODS.providerAuthLogout, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthSubscribeRpc = Rpc.make(WS_METHODS.providerAuthSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallStartRpc = Rpc.make(WS_METHODS.providerInstallStart, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallCancelRpc = Rpc.make(WS_METHODS.providerInstallCancel, {
  payload: ProviderInstallCancelInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallSubscribeRpc = Rpc.make(WS_METHODS.providerInstallSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallRemoveRpc = Rpc.make(WS_METHODS.providerInstallRemove, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsServerGetNpmReleaseRpc = Rpc.make(WS_METHODS.serverGetNpmRelease, {
  payload: ServerNpmReleaseInput,
  success: Schema.NullOr(ServerNpmRelease),
  error: Schema.Union([ServerNpmReleaseError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerRpc = Rpc.make(WS_METHODS.serverUpdateServer, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerWithProgressRpc = Rpc.make(WS_METHODS.serverUpdateServerWithProgress, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateProgressEvent,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerCommitDesktopUpdateRpc = Rpc.make(WS_METHODS.serverCommitDesktopUpdate, {
  payload: DesktopUpdateCommitInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsToolsListRpc = Rpc.make(WS_METHODS.toolsList, {
  payload: AgentToolsListInput,
  success: AgentToolsList,
  error: Schema.Union([AgentToolsListError, ServerSettingsError, EnvironmentAuthorizationError]),
});

/** Servers the environment's agents load from their own configs, ready to add to T3's list. */
const WsToolsAgentMcpServersRpc = Rpc.make(WS_METHODS.toolsAgentMcpServers, {
  payload: Schema.Struct({}),
  success: AgentMcpServers,
  error: EnvironmentAuthorizationError,
});

const WsServerRunStorageCleanupRpc = Rpc.make(WS_METHODS.serverRunStorageCleanup, {
  payload: Schema.Struct({}),
  success: StorageCleanupReport,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});
const WsServerGetStorageCleanupReportRpc = Rpc.make(WS_METHODS.serverGetStorageCleanupReport, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(StorageCleanupReport),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const WsServerGetDatabaseStorageRpc = Rpc.make(WS_METHODS.serverGetDatabaseStorage, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(DatabaseStorageStatus),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const ThreadHandoffProjectChoice = Schema.Struct({
  id: Project.fields.id,
  title: Project.fields.title,
  workspaceRoot: Project.fields.workspaceRoot,
});
export type ThreadHandoffProjectChoice = typeof ThreadHandoffProjectChoice.Type;

const ThreadHandoffOption = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  reason: Schema.NullOr(Schema.String),
  projectSelectionRequired: Schema.optionalKey(Schema.Boolean),
  projectChoices: Schema.optionalKey(Schema.Array(ThreadHandoffProjectChoice)),
});
export type ThreadHandoffOption = typeof ThreadHandoffOption.Type;

const WsThreadHandoffOptionsRpc = Rpc.make(WS_METHODS.threadHandoffOptions, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: Schema.Struct({
    options: Schema.Array(ThreadHandoffOption),
    scratch: Schema.optionalKey(Schema.Boolean),
  }),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffStartRpc = Rpc.make(WS_METHODS.threadHandoffStart, {
  payload: Schema.Struct({
    threadId: ThreadId,
    environmentId: EnvironmentId,
    projectId: Schema.optional(ProjectId),
    /** The agent's request this accepts, when the move answers one. */
    turnItemId: Schema.optional(TurnItemId),
  }),
  success: OrchestrationV2ThreadHandoff,
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffCancelRpc = Rpc.make(WS_METHODS.threadHandoffCancel, {
  /**
   * With `turnItemId` it declines that request; without, it cancels a move waiting on its turn
   * or clears a failed one. `handoffId` limits it to that move, so a stale dismiss can't end a
   * newer one.
   */
  payload: Schema.Struct({
    threadId: ThreadId,
    turnItemId: Schema.optional(TurnItemId),
    handoffId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({}),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

/** Makes a thread that was moved here over a limited link an ordinary thread of this environment. */
const WsThreadHandoffAdoptRpc = Rpc.make(WS_METHODS.threadHandoffAdopt, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: Schema.Struct({}),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsServerReclaimDatabaseSpaceRpc = Rpc.make(WS_METHODS.serverReclaimDatabaseSpace, {
  payload: Schema.Struct({}),
  error: Schema.Union([DatabaseReclaimError, EnvironmentAuthorizationError]),
});

const WsPeerLinksListRpc = Rpc.make(WS_METHODS.peerLinksList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(PeerLinkSummary) }),
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

/** The unexpired links' names, readable with thread read access. */
const WsPeerLinksNamesRpc = Rpc.make(WS_METHODS.peerLinksNames, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(PeerLinkName) }),
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksLinkRpc = Rpc.make(WS_METHODS.peerLinksLink, {
  payload: PeerLinkCreateInput,
  success: PeerLink,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksUnlinkRpc = Rpc.make(WS_METHODS.peerLinksUnlink, {
  payload: PeerLinkRemoveInput,
  success: PeerLinkRemoveResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

/** A linked environment's thread, as its own thread subscription streams it. */
const WsPeerLinksSubscribeThreadRpc = Rpc.make(WS_METHODS.peerLinksSubscribeThread, {
  payload: PeerLinkSubscribeThreadInput,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsPeerLinksThreadHistoryPageRpc = Rpc.make(WS_METHODS.peerLinksThreadHistoryPage, {
  payload: PeerLinkThreadHistoryInput,
  success: OrchestrationV2ThreadHistoryPage,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
});

const WsPeerLinksThreadItemRpc = Rpc.make(WS_METHODS.peerLinksThreadItem, {
  payload: PeerLinkThreadItemInput,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
});

const WsPeerLinksPairClientRpc = Rpc.make(WS_METHODS.peerLinksPairClient, {
  payload: PeerLinkClientPairingInput,
  success: PeerLinkClientPairingResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksPairLinkRpc = Rpc.make(WS_METHODS.peerLinksPairLink, {
  payload: PeerLinkLinkPairingInput,
  success: PeerLinkClientPairingResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksAnswerRequestRpc = Rpc.make(WS_METHODS.peerLinksAnswerRequest, {
  payload: PeerLinkRequestAnswerInput,
  error: Schema.Union([PeerLinkRequestError, EnvironmentAuthorizationError]),
});

// No in-tree caller; installed Swift TestFlight builds still request it.
const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({
    patch: ClientServerSettingsPatch,
    providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
    /** Opt-in: encode the reply as default-stripped sparse settings when `settingsDefaultsDigest` matches. */
    sparseResult: Schema.optionalKey(Schema.Boolean),
    /** Compiled digest of client default `ServerSettings`; mismatches fall back to full settings. */
    settingsDefaultsDigest: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  success: ServerSettingsUpdateResult,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckSecretSourceRpc = Rpc.make(WS_METHODS.serverCheckSecretSource, {
  payload: Schema.Struct({ source: SecretReference }),
  success: SecretSourceCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerSearchAcpRegistryRpc = Rpc.make(WS_METHODS.serverSearchAcpRegistry, {
  payload: AcpRegistrySearchInput,
  success: AcpRegistrySearchResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerPrepareAcpRegistryAgentRpc = Rpc.make(WS_METHODS.serverPrepareAcpRegistryAgent, {
  payload: AcpRegistryPrepareInput,
  success: AcpRegistryPrepareResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerUninstallAcpRegistryManagedBinaryRpc = Rpc.make(
  WS_METHODS.serverUninstallAcpRegistryManagedBinary,
  {
    payload: AcpRegistryManagedBinaryUninstallInput,
    success: AcpRegistryManagedBinaryUninstallResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerAcceptAcpRegistryUrlAuthRpc = Rpc.make(WS_METHODS.serverAcceptAcpRegistryUrlAuth, {
  payload: AcpRegistryAcceptUrlAuthInput,
  success: AcpRegistryAcceptUrlAuthResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListAcpRegistrySessionsRpc = Rpc.make(WS_METHODS.serverListAcpRegistrySessions, {
  payload: AcpRegistryListSessionsInput,
  success: AcpRegistryListSessionsResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerImportAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverImportAcpRegistrySession, {
  payload: AcpRegistryImportSessionInput,
  success: AcpRegistryImportSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDeleteAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverDeleteAcpRegistrySession, {
  payload: AcpRegistryDeleteSessionInput,
  success: AcpRegistryDeleteSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerListAcpRegistryProvidersRpc = Rpc.make(WS_METHODS.serverListAcpRegistryProviders, {
  payload: AcpRegistryListProvidersInput,
  success: AcpRegistryListProvidersResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerSetAcpRegistryProviderRpc = Rpc.make(WS_METHODS.serverSetAcpRegistryProvider, {
  payload: AcpRegistrySetProviderInput,
  success: AcpRegistrySetProviderResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDisableAcpRegistryProviderRpc = Rpc.make(
  WS_METHODS.serverDisableAcpRegistryProvider,
  {
    payload: AcpRegistryDisableProviderInput,
    success: AcpRegistryDisableProviderResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerLogoutAcpRegistryRpc = Rpc.make(WS_METHODS.serverLogoutAcpRegistry, {
  payload: AcpRegistryLogoutInput,
  success: AcpRegistryLogoutResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetHostResourcesRpc = Rpc.make(WS_METHODS.serverGetHostResources, {
  payload: Schema.Struct({}),
  success: HostResourcesSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessResourceHistoryRpc = Rpc.make(WS_METHODS.serverGetProcessResourceHistory, {
  payload: ServerProcessResourceHistoryInput,
  success: ServerProcessResourceHistoryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetryRetryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckOtlpEndpointRpc = Rpc.make(WS_METHODS.serverCheckOtlpEndpoint, {
  payload: OtlpEndpointCheckInput,
  success: OtlpEndpointCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListTextGeneratorModelsRpc = Rpc.make(WS_METHODS.serverListTextGeneratorModels, {
  payload: ListTextGeneratorModelsInput,
  success: ListTextGeneratorModelsResult,
  error: Schema.Union([TextGeneratorError, EnvironmentAuthorizationError]),
});

const WsServerPrepareTriageRpc = Rpc.make(WS_METHODS.serverPrepareTriage, {
  payload: ServerPrepareTriageInput,
  success: ServerPrepareTriageResult,
  error: Schema.Union([ServerPrepareTriageError, EnvironmentAuthorizationError]),
});

const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryInput,
  success: UsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

const WsServerRefreshUsageRatesRpc = Rpc.make(WS_METHODS.serverRefreshUsageRates, {
  payload: Schema.Struct({}),
  success: UsagePricing,
  error: EnvironmentAuthorizationError,
});

const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

const WsCloudGetRelayClientStatusRpc = Rpc.make(WS_METHODS.cloudGetRelayClientStatus, {
  payload: Schema.Struct({}),
  success: RelayClientStatusSchema,
  error: EnvironmentAuthorizationError,
});

const WsCloudInstallRelayClientRpc = Rpc.make(WS_METHODS.cloudInstallRelayClient, {
  payload: Schema.Struct({}),
  success: RelayClientInstallProgressEventSchema,
  error: Schema.Union([RelayClientInstallFailedError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: ClientActivityReportInput,
  error: EnvironmentAuthorizationError,
});

const PullRequestRpcError = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  EnvironmentAuthorizationError,
]);

const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestRpcError,
});

// GitHub line counts cost 40-60% of the listing read; fetch separately so rows arrive first.
const WsPullRequestsListStatsRpc = Rpc.make(WS_METHODS.pullRequestsListStats, {
  payload: PullRequestListStatsInput,
  success: PullRequestListStatsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilterOptionsRpc = Rpc.make(WS_METHODS.pullRequestsFilterOptions, {
  payload: PullRequestFilterOptionsInput,
  success: PullRequestFilterOptions,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingRpc = Rpc.make(WS_METHODS.pullRequestsRouting, {
  payload: PullRequestRef,
  success: PullRequestRoutingResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingIdentityRpc = Rpc.make(WS_METHODS.pullRequestsRoutingIdentity, {
  payload: PullRequestRoutingIdentityInput,
  success: PullRequestRoutingIdentityResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSummaryRpc = Rpc.make(WS_METHODS.pullRequestsSummary, {
  payload: PullRequestRef,
  success: PullRequestSummary,
  error: PullRequestRpcError,
});

const WsPullRequestsStackRpc = Rpc.make(WS_METHODS.pullRequestsStack, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestStack),
  error: PullRequestRpcError,
});

const WsPullRequestsLinkedThreadsRpc = Rpc.make(WS_METHODS.pullRequestsLinkedThreads, {
  payload: PullRequestRef,
  success: PullRequestLinkedThreadsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: PullRequestRpcError,
});

const WsPullRequestsPreviewRpc = Rpc.make(WS_METHODS.pullRequestsPreview, {
  payload: PullRequestRef,
  success: PullRequestPreview,
  error: PullRequestRpcError,
});

const WsPullRequestsChecksRpc = Rpc.make(WS_METHODS.pullRequestsChecks, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestChecks),
  error: PullRequestRpcError,
});

const WsPullRequestsActivityRpc = Rpc.make(WS_METHODS.pullRequestsActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: PullRequestRpcError,
});

const WsPullRequestsArtifactsRpc = Rpc.make(WS_METHODS.pullRequestsArtifacts, {
  payload: PullRequestArtifactsInput,
  success: PullRequestArtifacts,
  error: PullRequestRpcError,
});

const WsPullRequestsReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsGenerateReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsGenerateReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsThreadCommentsRpc = Rpc.make(WS_METHODS.pullRequestsThreadComments, {
  payload: PullRequestThreadCommentsInput,
  success: PullRequestThreadCommentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestsDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsFilesViewed, {
  payload: PullRequestRef,
  success: PullRequestFilesViewedResult,
  error: PullRequestRpcError,
});

const WsPullRequestsChangeBreakdownRpc = Rpc.make(WS_METHODS.pullRequestsChangeBreakdown, {
  payload: PullRequestRef,
  success: PullRequestChangeBreakdown,
  error: PullRequestRpcError,
});

const WsPullRequestsSetFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsSetFilesViewed, {
  payload: PullRequestSetFilesViewedInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  // Undefined unless asked for with replyWithSummary, or when the host's reply lacked it.
  success: Schema.UndefinedOr(PullRequestSummary),
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateRpc = Rpc.make(WS_METHODS.pullRequestsUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestsUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestsSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestsReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetThreadResolutionRpc = Rpc.make(WS_METHODS.pullRequestsSetThreadResolution, {
  payload: PullRequestThreadResolutionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetReactionRpc = Rpc.make(WS_METHODS.pullRequestsSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsInvalidateRpc = Rpc.make(WS_METHODS.pullRequestsInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReportStateRpc = Rpc.make(WS_METHODS.pullRequestsReportState, {
  payload: PullRequestReportStateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubscribeRefreshesRpc = Rpc.make(WS_METHODS.pullRequestsSubscribeRefreshes, {
  payload: PullRequestSubscribeRefreshesInput,
  success: PullRequestRefreshSignal,
  error: EnvironmentAuthorizationError,
  stream: true,
});

// Separate from the refreshes above so linked-thread changes don't refetch forge-backed reads.
const WsPullRequestsSubscribeLinkedThreadRefreshesRpc = Rpc.make(
  WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
  {
    payload: Schema.Struct({}),
    success: NonNegativeInt,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

// Fetch reviewer candidates only when the menu opens to avoid unused host requests.
const WsPullRequestsReviewerCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsReviewerCandidates, {
  payload: PullRequestReviewerCandidatesInput,
  success: PullRequestReviewerCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestsRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsLabelCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsLabelCandidates, {
  payload: PullRequestRef,
  success: PullRequestLabelCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsSetLabelsRpc = Rpc.make(WS_METHODS.pullRequestsSetLabels, {
  payload: PullRequestLabelChangeInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const IssueRpcError = Schema.Union([
  IssueUnavailableError,
  IssueOperationError,
  EnvironmentAuthorizationError,
]);

const WsIssuesListRpc = Rpc.make(WS_METHODS.issuesList, {
  payload: IssueListInput,
  success: IssueListResult,
  error: IssueRpcError,
});

const WsIssuesSummariesRpc = Rpc.make(WS_METHODS.issuesSummaries, {
  payload: IssueSummariesInput,
  success: Schema.Array(IssueSummary),
  error: IssueRpcError,
});

const WsIssuesDetailRpc = Rpc.make(WS_METHODS.issuesDetail, {
  payload: IssueDetailInput,
  success: IssueDetail,
  error: IssueRpcError,
});

/** Older comments, one page at a time, past the cursor the detail handed over. */
const WsIssuesLinkedThreadsRpc = Rpc.make(WS_METHODS.issuesLinkedThreads, {
  payload: ThreadIssueKey,
  success: IssueLinkedThreadsResult,
  error: IssueRpcError,
});

const WsIssuesCommentsRpc = Rpc.make(WS_METHODS.issuesComments, {
  payload: IssueCommentsPageInput,
  success: IssueCommentsPage,
  error: IssueRpcError,
});

const WsIssuesTemplatesRpc = Rpc.make(WS_METHODS.issuesTemplates, {
  payload: IssueScopeRef,
  success: IssueTemplateList,
  error: IssueRpcError,
});

/** Read when a label or assignee picker opens, not with every issue. */
const WsIssuesCandidatesRpc = Rpc.make(WS_METHODS.issuesCandidates, {
  payload: IssueCandidatesInput,
  success: IssueCandidates,
  error: IssueRpcError,
});

const WsIssuesCreateRpc = Rpc.make(WS_METHODS.issuesCreate, {
  payload: IssueCreateInput,
  success: IssueCreateResult,
  error: IssueRpcError,
});

const WsIssuesCommentRpc = Rpc.make(WS_METHODS.issuesComment, {
  payload: IssueCommentInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesUpdateRpc = Rpc.make(WS_METHODS.issuesUpdate, {
  payload: IssueUpdateInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesSetStateRpc = Rpc.make(WS_METHODS.issuesSetState, {
  payload: IssueSetStateInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesReactRpc = Rpc.make(WS_METHODS.issuesReact, {
  payload: IssueReactionInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const IssueTrackerRpcError = Schema.Union([
  IssueTrackerConnectionError,
  EnvironmentAuthorizationError,
]);

/** Every standalone tracker this server ships, each with its connection probed afresh. */
const WsIssueTrackersListRpc = Rpc.make(WS_METHODS.issueTrackersList, {
  payload: Schema.Struct({}),
  success: IssueTrackerConnectionList,
  error: IssueTrackerRpcError,
});

/**
 * Verifies the credential against the tracker before storing it; the result is the new status.
 * A null token disconnects, which also unbinds every project that pointed at the tracker.
 */
const WsIssueTrackersConnectRpc = Rpc.make(WS_METHODS.issueTrackersConnect, {
  payload: IssueTrackerConnectInput,
  success: IssueTrackerConnection,
  error: IssueTrackerRpcError,
});

const WsIssueTrackersBindProjectRpc = Rpc.make(WS_METHODS.issueTrackersBindProject, {
  payload: IssueTrackerBindProjectInput,
  success: Schema.Void,
  error: IssueTrackerRpcError,
});

const WsSourceControlLookupRepositoryRpc = Rpc.make(WS_METHODS.sourceControlLookupRepository, {
  payload: SourceControlRepositoryLookupInput,
  success: SourceControlRepositoryInfo,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

// Starts a device-flow sign-in the server finishes on its own, so a client can leave meanwhile.
const WsSourceControlSignInStartRpc = Rpc.make(WS_METHODS.sourceControlSignInStart, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInPrompt,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Resolves when the sign-in `signInStart` began ends, however long the user takes.
const WsSourceControlSignInWaitRpc = Rpc.make(WS_METHODS.sourceControlSignInWait, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInResult,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Ends the sign-in `signInStart` began, so approving the code afterwards signs nothing in.
const WsSourceControlSignInCancelRpc = Rpc.make(WS_METHODS.sourceControlSignInCancel, {
  payload: SourceControlSignInInput,
  success: Schema.Void,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

const WsSourceControlAppAccessRpc = Rpc.make(WS_METHODS.sourceControlAppAccess, {
  payload: SourceControlAppAccessInput,
  success: SourceControlAppAccess,
  error: EnvironmentAuthorizationError,
});

// False when the server's forge account has not starred the repository or the forge cannot say.
const WsSourceControlStarredRpc = Rpc.make(WS_METHODS.sourceControlStarred, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// Stars the repository as the server's forge account. False when the forge refused or cannot star.
const WsSourceControlStarRpc = Rpc.make(WS_METHODS.sourceControlStar, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// Returns when the project exists and cloning starts; progress uses the subscription.
const WsProjectCloneStartRpc = Rpc.make(WS_METHODS.projectCloneStart, {
  payload: ProjectCloneStartInput,
  success: ProjectCloneStartResult,
  error: Schema.Union([
    SourceControlRepositoryError,
    OrchestrationDispatchCommandError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectCloneCancelRpc = Rpc.make(WS_METHODS.projectCloneCancel, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: EnvironmentAuthorizationError,
});

const WsProjectCloneRetryRpc = Rpc.make(WS_METHODS.projectCloneRetry, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSubscribeProjectClonesRpc = Rpc.make(WS_METHODS.subscribeProjectClones, {
  payload: ProjectCloneSubscribeInput,
  success: ProjectCloneListEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSourceControlPublishRepositoryRpc = Rpc.make(WS_METHODS.sourceControlPublishRepository, {
  payload: SourceControlPublishRepositoryInput,
  success: SourceControlPublishRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlPublishHostRpc = Rpc.make(WS_METHODS.sourceControlPublishHost, {
  payload: SourceControlPublishHostInput,
  success: SourceControlPublishHostResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchContentsRpc = Rpc.make(WS_METHODS.projectsSearchContents, {
  payload: ProjectSearchContentsInput,
  success: ProjectSearchContentsResult,
  error: Schema.Union([ProjectSearchContentsError, EnvironmentAuthorizationError]),
});

const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsListIgnoredFilesRpc = Rpc.make(WS_METHODS.projectsListIgnoredFiles, {
  payload: ProjectListIgnoredFilesInput,
  success: ProjectListIgnoredFilesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

const WsProjectsMutateRpc = Rpc.make(WS_METHODS.projectsMutate, {
  payload: ProjectMutation,
  success: Project,
  error: Schema.Union([ProjectMutationError, EnvironmentAuthorizationError]),
});

const WsProjectsEnsureScratchRpc = Rpc.make(WS_METHODS.projectsEnsureScratch, {
  payload: Schema.Struct({}),
  success: ProjectEnsureScratchResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateNewRpc = Rpc.make(WS_METHODS.projectsCreateNew, {
  payload: ProjectCreateNewInput,
  success: ProjectCreateNewResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateFromThreadRpc = Rpc.make(WS_METHODS.projectsCreateFromThread, {
  payload: ProjectCreateFromThreadInput,
  success: ProjectCreateFromThreadResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

export const ThreadWorkspaceDestination = Schema.Union([
  Schema.Struct({ type: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ type: Schema.Literal("scratch") }),
  Schema.Struct({ type: Schema.Literal("directory"), path: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("project-directory"), path: TrimmedNonEmptyString }),
]);
export type ThreadWorkspaceDestination = typeof ThreadWorkspaceDestination.Type;

const WsThreadsMoveWorkspaceRpc = Rpc.make(WS_METHODS.threadsMoveWorkspace, {
  payload: Schema.Struct({
    threadId: ThreadId,
    target: ThreadWorkspaceDestination,
  }),
  success: Schema.Struct({ projectId: ProjectId, cwd: TrimmedNonEmptyString }),
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

const WsFilesystemGetMetadataRpc = Rpc.make(WS_METHODS.filesystemGetMetadata, {
  payload: FilesystemGetMetadataInput,
  success: FilesystemGetMetadataResult,
  error: EnvironmentAuthorizationError,
});

const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

const WsWorkspaceListFoldersRpc = Rpc.make(WS_METHODS.workspaceListFolders, {
  payload: WorkspaceListFoldersInput,
  success: WorkspaceListFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

const WsWorkspaceScanFoldersRpc = Rpc.make(WS_METHODS.workspaceScanFolders, {
  payload: WorkspaceScanFoldersInput,
  success: WorkspaceScanFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

const WsWorkspaceTaskFolderRpc = Rpc.make(WS_METHODS.workspaceTaskFolder, {
  payload: WorkspaceTaskFolderInput,
  success: WorkspaceTaskFolderResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceAddTaskFolderRepositoryRpc = Rpc.make(
  WS_METHODS.workspaceAddTaskFolderRepository,
  {
    payload: WorkspaceAddTaskFolderRepositoryInput,
    success: TaskFolder,
    error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
  },
);

const WsWorkspaceLayoutCommandsRpc = Rpc.make(WS_METHODS.workspaceLayoutCommands, {
  payload: WorkspaceLayoutCommandsInput,
  success: WorkspaceLayoutCommandsResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceApproveLayoutCommandsRpc = Rpc.make(WS_METHODS.workspaceApproveLayoutCommands, {
  payload: WorkspaceApproveLayoutCommandsInput,
  success: WorkspaceLayoutCommandsResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsScanRpc = Rpc.make(WS_METHODS.agentSessionsScan, {
  payload: AgentSessionScanInput,
  success: AgentSessionScanResult,
  error: Schema.Union([AgentSessionScanError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsImportRpc = Rpc.make(WS_METHODS.agentSessionsImport, {
  payload: AgentSessionImportInput,
  success: AgentSessionImportResult,
  error: Schema.Union([
    AgentSessionImportProjectChangedError,
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    EnvironmentAuthorizationError,
  ]),
});

const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

const WsAssetsPersistChatAttachmentsRpc = Rpc.make(WS_METHODS.assetsPersistChatAttachments, {
  payload: PersistChatAttachmentsInput,
  success: PersistChatAttachmentsResult,
  error: Schema.Union([PersistChatAttachmentsError, EnvironmentAuthorizationError]),
});

const WsAttachmentsCreateUploadUrlRpc = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: Schema.Union([AttachmentUploadSigningKeyError, EnvironmentAuthorizationError]),
});

const WsAttachmentsDeleteRpc = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  error: EnvironmentAuthorizationError,
});

const WsMcpAppsCallToolRpc = Rpc.make(WS_METHODS.mcpAppsCallTool, {
  payload: McpAppCallToolInput,
  success: McpAppCallToolResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsToolInfoRpc = Rpc.make(WS_METHODS.mcpAppsToolInfo, {
  payload: McpAppToolInfoInput,
  success: McpAppToolInfo,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsUpdateModelContextRpc = Rpc.make(WS_METHODS.mcpAppsUpdateModelContext, {
  payload: McpAppUpdateModelContextInput,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsReadResourceRpc = Rpc.make(WS_METHODS.mcpAppsReadResource, {
  payload: McpAppReadResourceInput,
  success: McpAppReadResourceResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsProviderUploadFeedbackRpc = Rpc.make(WS_METHODS.providerUploadFeedback, {
  payload: ProviderUploadFeedbackInput,
  success: ProviderUploadFeedbackResult,
  error: Schema.Union([ProviderUploadFeedbackError, EnvironmentAuthorizationError]),
});

const WsProviderMcpSignInStartRpc = Rpc.make(WS_METHODS.providerMcpSignInStart, {
  payload: ProviderMcpSignInStartInput,
  success: ProviderMcpSignInStartResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsProviderMcpSignInCompleteRpc = Rpc.make(WS_METHODS.providerMcpSignInComplete, {
  payload: ProviderMcpSignInCompleteInput,
  success: ProviderMcpSignInCompleteResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewayServersRpc = Rpc.make(WS_METHODS.mcpGatewayServers, {
  payload: McpGatewayServersInput,
  success: McpGatewayServers,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsMcpServerIconsRpc = Rpc.make(WS_METHODS.mcpServerIcons, {
  payload: Schema.Struct({}),
  success: McpServerIcons,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignInStartRpc = Rpc.make(WS_METHODS.mcpGatewaySignInStart, {
  payload: McpGatewayServerInput,
  success: McpGatewaySignInStartResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignInCompleteRpc = Rpc.make(WS_METHODS.mcpGatewaySignInComplete, {
  payload: McpGatewaySignInCompleteInput,
  success: ProviderMcpSignInCompleteResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignOutRpc = Rpc.make(WS_METHODS.mcpGatewaySignOut, {
  payload: McpGatewaySignOutInput,
  success: Schema.Void,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsBranchRpc = Rpc.make(WS_METHODS.subscribeVcsBranch, {
  payload: VcsStatusInput,
  success: VcsBranchStatus,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsRefreshBranchRpc = Rpc.make(WS_METHODS.vcsRefreshBranch, {
  payload: VcsStatusInput,
  success: Schema.Void,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusSubscriptionInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: Schema.Struct({
    ...VcsStatusInput.fields,
    localOnly: Schema.optional(Schema.Boolean),
    /** Omit the full status body when updates already arrive over `subscribeVcsStatus`. */
    omitResult: Schema.optional(Schema.Boolean),
  }),
  success: VcsRefreshStatusResponse,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorktreeSetupCancelRpc = Rpc.make(WS_METHODS.worktreeSetupCancel, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  // Worktrees use the managed folder; required null path preserves compatibility with older servers.
  payload: Schema.Struct({ ...VcsCreateWorktreeInput.fields, path: Schema.Null }),
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

const WsReviewGetBranchCommitsRpc = Rpc.make(WS_METHODS.reviewGetBranchCommits, {
  payload: ReviewBranchCommitsInput,
  success: ReviewBranchCommitsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffFileContentsRpc = Rpc.make(WS_METHODS.reviewGetDiffFileContents, {
  payload: ReviewDiffFileContentsInput,
  success: ReviewDiffFileContentsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalObserveRpc = Rpc.make(WS_METHODS.terminalObserve, {
  payload: TerminalObserveInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewAdjustRpc = Rpc.make(WS_METHODS.previewAdjust, {
  payload: PreviewAdjustInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

const WsPreviewClearProfileRpc = Rpc.make(WS_METHODS.previewClearProfile, {
  payload: PreviewClearProfileInput,
  error: Schema.Union([PreviewClearProfileError, EnvironmentAuthorizationError]),
});

const WsPreviewReportProfilesRpc = Rpc.make(WS_METHODS.previewReportProfiles, {
  payload: PreviewReportProfilesInput,
  error: EnvironmentAuthorizationError,
});

const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeHtmlPreviewThemeRpc = Rpc.make(WS_METHODS.subscribeHtmlPreviewTheme, {
  payload: Schema.Struct({ threadId: ThreadId, theme: HtmlPreviewTheme }),
  success: Schema.Literal(true),
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsPreviewStopLocalServerRpc = Rpc.make(WS_METHODS.previewStopLocalServer, {
  payload: PreviewStopLocalServerInput,
  error: Schema.Union([PreviewStopLocalServerError, EnvironmentAuthorizationError]),
});

const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(WS_METHODS.subscribeDiscoveredLocalServers, {
  payload: Schema.Struct({
    configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
  }),
  success: DiscoveredLocalServerList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsDeviceTestHostRpc = Rpc.make(WS_METHODS.deviceTestHost, {
  payload: SshDeviceHostConfig,
  success: DeviceHostSummary,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceEasAccountRpc = Rpc.make(WS_METHODS.deviceEasAccount, {
  payload: DeviceEasAccountInput,
  success: DeviceEasAccount,
  error: Schema.Union([DeviceEasAccountError, EnvironmentAuthorizationError]),
});

const WsDeviceSimlockIdentityRpc = Rpc.make(WS_METHODS.deviceSimlockIdentity, {
  payload: DeviceSimlockIdentityInput,
  success: DeviceSimlockIdentity,
  error: Schema.Union([DeviceSimlockIdentityError, EnvironmentAuthorizationError]),
});

const WsDeviceListRpc = Rpc.make(WS_METHODS.deviceList, {
  payload: DeviceListInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceConfigureRpc = Rpc.make(WS_METHODS.deviceConfigure, {
  payload: DeviceConfigureInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceOpenRpc = Rpc.make(WS_METHODS.deviceOpen, {
  payload: DeviceOpenInput,
  success: DeviceSession,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceCloseRpc = Rpc.make(WS_METHODS.deviceClose, {
  payload: DeviceCloseInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceShutdownRpc = Rpc.make(WS_METHODS.deviceShutdown, {
  payload: DeviceShutdownInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceDetailRpc = Rpc.make(WS_METHODS.deviceDetail, {
  payload: DeviceDetailInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceActionRpc = Rpc.make(WS_METHODS.deviceAction, {
  payload: DeviceActionInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsSubscribeDeviceStateRpc = Rpc.make(WS_METHODS.subscribeDeviceState, {
  payload: Schema.Struct({}),
  success: DeviceServiceState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsOrchestrationV2DispatchCommandRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
  success: OrchestrationV2RpcSchemas.dispatchCommand.output,
  error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetTurnDiffRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnDiff, {
  payload: OrchestrationV2RpcSchemas.getTurnDiff.input,
  success: OrchestrationV2RpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationV2RpcSchemas.getFullThreadDiff.input,
    success: OrchestrationV2RpcSchemas.getFullThreadDiff.output,
    error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SearchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThread, {
  payload: OrchestrationV2SearchThreadInput,
  success: OrchestrationV2SearchThreadResult,
  error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SearchThreadStreamRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
  {
    payload: OrchestrationV2SearchThreadInput,
    success: OrchestrationV2SearchThreadResult,
    error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SearchThreadsRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThreads, {
  payload: OrchestrationV2SearchThreadsInput,
  success: OrchestrationV2SearchThreadsResult,
  error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadFamilyRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
  payload: OrchestrationV2RpcSchemas.getThreadFamily.input,
  success: OrchestrationV2RpcSchemas.getThreadFamily.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadTitlesRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, {
  payload: OrchestrationV2RpcSchemas.getThreadTitles.input,
  success: OrchestrationV2RpcSchemas.getThreadTitles.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadLinkMetadataRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
  {
    payload: OrchestrationV2RpcSchemas.getThreadLinkMetadata.input,
    success: OrchestrationV2RpcSchemas.getThreadLinkMetadata.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetWorktreeThreadIdsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
  {
    payload: OrchestrationV2RpcSchemas.getWorktreeThreadIds.input,
    success: OrchestrationV2RpcSchemas.getWorktreeThreadIds.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetOlderSettledThreadsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
  {
    payload: OrchestrationV2RpcSchemas.getOlderSettledThreads.input,
    success: OrchestrationV2RpcSchemas.getOlderSettledThreads.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadProjectionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  {
    payload: OrchestrationV2RpcSchemas.getThreadProjection.input,
    success: OrchestrationV2RpcSchemas.getThreadProjection.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2StopWorkflowRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, {
  payload: OrchestrationV2RpcSchemas.stopWorkflow.input,
  success: OrchestrationV2RpcSchemas.stopWorkflow.output,
  error: Schema.Union([OrchestrationV2StopWorkflowError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2ForceStopThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.forceStopThread, {
  payload: OrchestrationV2RpcSchemas.forceStopThread.input,
  success: OrchestrationV2RpcSchemas.forceStopThread.output,
  error: Schema.Union([OrchestrationV2ForceStopThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationV2RpcSchemas.getWorkflowScript.input,
    success: OrchestrationV2RpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetNativeChildWorkRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getNativeChildWork,
  {
    payload: OrchestrationV2RpcSchemas.getNativeChildWork.input,
    success: OrchestrationV2RpcSchemas.getNativeChildWork.output,
    error: Schema.Union([OrchestrationV2GetNativeChildWorkError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetTurnItemRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
  payload: OrchestrationV2RpcSchemas.getTurnItem.input,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2LaunchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
  payload: OrchestrationV2RpcSchemas.launchThread.input,
  success: OrchestrationV2RpcSchemas.launchThread.output,
  error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationV2SubscribeShellRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeShell,
  {
    payload: OrchestrationV2RpcSchemas.subscribeShell.input,
    success: OrchestrationV2RpcSchemas.subscribeShell.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribeThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
  payload: OrchestrationV2RpcSchemas.subscribeThread.input,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2SubscribeCommandOutputRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  {
    payload: OrchestrationV2RpcSchemas.subscribeCommandOutput.input,
    success: OrchestrationV2RpcSchemas.subscribeCommandOutput.output,
    error: Schema.Union([OrchestrationV2CommandOutputError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribePromptSuggestionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
  {
    payload: OrchestrationV2RpcSchemas.subscribePromptSuggestion.input,
    success: OrchestrationV2RpcSchemas.subscribePromptSuggestion.output,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    /** Skip keybinding rules and updates for clients without a keybinding UI. */
    omitKeybindings: Schema.optional(Schema.Boolean),
    /** Send only keybinding rules that differ from defaults when `keybindingsDefaultsDigest` matches. */
    keybindingsOverridesOnly: Schema.optional(Schema.Boolean),
    /** Compiled digest of client default keybindings; mismatches fall back to full keybindings. */
    keybindingsDefaultsDigest: Schema.optional(TrimmedNonEmptyString),
    /** Strip default `ServerSettings` fields (`compactSnapshot` / `settingsPatched`) when `settingsDefaultsDigest` matches. */
    sparseSettings: Schema.optional(Schema.Boolean),
    /** Compiled digest of client default `ServerSettings`; mismatches fall back to full settings. */
    settingsDefaultsDigest: Schema.optional(TrimmedNonEmptyString),
    /** Opt-in protects older clients that reject unknown theme event types. */
    environmentThemes: Schema.optional(Schema.Boolean),
    usageLimitSources: Schema.optional(Schema.Boolean),
    hostPressure: Schema.optional(Schema.Boolean),
    /** Advertise client handling before the server offers /usage-limits, or older clients send it as a prompt. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** Omit per-cwd provider snapshots; the client fetches its cwd through `server.refreshProviders`. */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** With on-demand snapshots, also omit machine slash commands and skills a cwd snapshot replaces. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * With on-demand catalogs, send a `catalogDigest` in place of the machine slash command names
     * and skills. The client keeps the lists it holds and loads new ones with a cwd snapshot.
     */
    providerCatalogDigests: Schema.optional(Schema.Boolean),
    /** Send provider changes as `providerStatusDeltas`; older clients reject the event type. */
    providerStatusDeltas: Schema.optional(Schema.Boolean),
    /**
     * Send model option descriptors that repeat once, in `modelCapabilityProfiles`, with the models
     * pointing at them by `optionProfileId`. A snapshot that uses it arrives as `compactSnapshot`.
     */
    modelCapabilityProfiles: Schema.optional(Schema.Boolean),
    /** Send late open/endpoint discovery as `discoveryUpdated`; older clients reject the event type. */
    discoveryDeltas: Schema.optional(Schema.Boolean),
    /** Send checkedAt-only provider and usage-limit polls as `checkStampsUpdated`; older clients reject the event type. */
    checkStampDeltas: Schema.optional(Schema.Boolean),
    /**
     * Digest from `serverConfigSnapshotDigest` of the `ServerConfig` this client already holds.
     * When it matches, the server replies with `snapshotUnchanged` instead of resending the
     * snapshot; older servers ignore it and send the full snapshot.
     */
    knownConfigDigest: Schema.optional(TrimmedNonEmptyString),
  }),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsSubscribeRpc = Rpc.make(WS_METHODS.workflowsSubscribe, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowRunsUpdate,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsCountsRpc = Rpc.make(WS_METHODS.workflowsCounts, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowCounts,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsGetRpc = Rpc.make(WS_METHODS.workflowsGet, {
  payload: WorkflowRunGetInput,
  success: WorkflowRunDetail,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAboutRpc = Rpc.make(WS_METHODS.workflowsAbout, {
  payload: WorkflowRunsAboutInput,
  success: WorkflowRunsAbout,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAnswerRpc = Rpc.make(WS_METHODS.workflowsAnswer, {
  payload: WorkflowAnswerInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsResumeRpc = Rpc.make(WS_METHODS.workflowsResume, {
  payload: WorkflowRunResumeInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsCancelRpc = Rpc.make(WS_METHODS.workflowsCancel, {
  payload: WorkflowRunCancelInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsGetDefinitionRpc = Rpc.make(WS_METHODS.workflowsGetDefinition, {
  payload: WorkflowDefinitionGetInput,
  success: WorkflowDefinitionFiles,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsSaveDefinitionRpc = Rpc.make(WS_METHODS.workflowsSaveDefinition, {
  payload: WorkflowDefinitionSaveInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsDeleteDefinitionRpc = Rpc.make(WS_METHODS.workflowsDeleteDefinition, {
  payload: WorkflowDefinitionDeleteInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsScheduledTasksSubscribeRpc = Rpc.make(WS_METHODS.scheduledTasksSubscribe, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScheduledTasksUpsertRpc = Rpc.make(WS_METHODS.scheduledTasksUpsert, {
  payload: ScheduledTaskUpsertInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSetEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetEnabled, {
  payload: ScheduledTaskSetEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksDeleteRpc = Rpc.make(WS_METHODS.scheduledTasksDelete, {
  payload: ScheduledTaskDeleteInput,
  success: ScheduledTaskDeleteResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRunNowRpc = Rpc.make(WS_METHODS.scheduledTasksRunNow, {
  payload: ScheduledTaskRunNowInput,
  success: ScheduledTaskRunNowResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRotateWebhookTokenRpc = Rpc.make(
  WS_METHODS.scheduledTasksRotateWebhookToken,
  {
    payload: ScheduledTaskRotateWebhookTokenInput,
    success: ScheduledTaskMutationResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsHomeWidgetsSubscribeRpc = Rpc.make(WS_METHODS.homeWidgetsSubscribe, {
  payload: HomeWidgetListInput,
  success: HomeWidgetListResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsHomeWidgetsDeleteRpc = Rpc.make(WS_METHODS.homeWidgetsDelete, {
  payload: HomeWidgetDeleteInput,
  success: HomeWidgetDeleteResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
});

const WsHomeWidgetsApplyEditsRpc = Rpc.make(WS_METHODS.homeWidgetsApplyEdits, {
  payload: HomeWidgetApplyEditsInput,
  success: HomeWidgetApplyEditsResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
});

const WsGuestShareCreateRpc = Rpc.make(WS_METHODS.guestShareCreate, {
  payload: GuestShareCreateInput,
  success: GuestShareCreateResult,
  error: Schema.Union([GuestShareCreateError, EnvironmentAuthorizationError]),
});

const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsSecretsStorePastedRpc = Rpc.make(WS_METHODS.secretsStorePasted, {
  payload: SecretStorePastedInput,
  success: SecretStorePastedResult,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsAgentFeedbackAnswerRequestRpc = Rpc.make(WS_METHODS.agentFeedbackAnswerRequest, {
  payload: AgentFeedbackAnswerInput,
  error: Schema.Union([AgentFeedbackRequestError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksListWebhookDeliveriesRpc = Rpc.make(
  WS_METHODS.scheduledTasksListWebhookDeliveries,
  {
    payload: ScheduledTaskListWebhookDeliveriesInput,
    success: ScheduledTaskListWebhookDeliveriesResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsScheduledTasksGetWebhookDeliveryRpc = Rpc.make(
  WS_METHODS.scheduledTasksGetWebhookDelivery,
  {
    payload: ScheduledTaskGetWebhookDeliveryInput,
    success: ScheduledTaskGetWebhookDeliveryResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeResourceTelemetryRpc = Rpc.make(WS_METHODS.subscribeResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/**
 * Bot RPCs are their own group: building them inside `WsRpcGroup` pushes TypeScript past its
 * instantiation limit, and every `WsRpcGroup` member must also appear in the exhaustive
 * authorization-scope and telemetry maps. The server merges this group in and each handler
 * checks its own scope, so a new bot method never has to touch those maps.
 */
export class BotRuntimeError extends Schema.TaggedError<BotRuntimeError>()("BotRuntimeError", {
  message: Schema.String,
}) {}

const BotRpcFailure = Schema.Union([BotRpcError, BotRuntimeError, EnvironmentAuthorizationError]);

const BotRecordView = Schema.Struct({
  botId: BotId,
  name: Schema.String,
  templateId: Schema.NullOr(Schema.String),
  status: Schema.Literals(["active", "paused", "archived"]),
  pausedAt: Schema.NullOr(IsoDateTime),
  activeEpoch: PositiveInt,
  defaultMachine: Schema.NullOr(Schema.String),
  projectBindings: Schema.Array(
    Schema.Struct({
      projectId: Schema.String,
      workspaceRoot: Schema.optionalKey(Schema.NullOr(Schema.String)),
      isPrimary: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  mascot: Schema.NullOr(Schema.String),
  position: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  pinned: Schema.optionalKey(Schema.Boolean),
  folderId: Schema.optionalKey(Schema.NullOr(BotFolderId)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotRecordView = typeof BotRecordView.Type;

const BotChatView = Schema.Struct({
  chatId: TrimmedNonEmptyString,
  botId: BotId,
  kind: Schema.Literals(["home", "side", "automation", "external", "group"]),
  title: Schema.NullOr(Schema.String),
  status: Schema.Literals(["open", "archived", "closed"]),
  parentChatId: Schema.NullOr(Schema.String),
  createdEpoch: PositiveInt,
  /** The environment and native thread this chat is bound to, when one exists. */
  environmentId: Schema.optionalKey(Schema.NullOr(EnvironmentId)),
  threadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  generation: Schema.optionalKey(Schema.Int),
  locationState: Schema.optionalKey(Schema.Literals(["preparing", "ready", "failed", "closed"])),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  closedAt: Schema.NullOr(IsoDateTime),
});

const BotHomeFileReadView = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: NonNegativeInt,
  content: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(IsoDateTime),
});

const BotHomeFileWriteView = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  createdAt: IsoDateTime,
  replayed: Schema.Boolean,
});

/**
 * One Home write this machine still owes: the content it proposed, the version it read, and why
 * Home has not accepted it. `pending` can be retried with the same request identity; `conflict`
 * needs a fresh read and a new write, because resending a stale base would overwrite.
 */
const BotHomeWriteIntentView = Schema.Struct({
  intentId: TrimmedNonEmptyString,
  botId: BotId,
  path: BotMemoryPath,
  baseVersion: NonNegativeInt,
  content: Schema.String,
  clientRequestId: TrimmedNonEmptyString,
  status: Schema.Literals(["pending", "committed", "conflict", "rejected"]),
  source: Schema.Literals(["mcp", "switch", "local"]),
  attemptCount: NonNegativeInt,
  conflictReason: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  committedRevision: Schema.NullOr(PositiveInt),
  executionEnvironmentId: TrimmedNonEmptyString,
  executionEpoch: PositiveInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  committedAt: Schema.NullOr(IsoDateTime),
});
export type BotHomeWriteIntentView = typeof BotHomeWriteIntentView.Type;

const BotHomeWriteIntentsListInput = Schema.Struct({
  botId: BotId,
  /** Bounded read; the server defaults to 50 and caps at 200. */
  limit: Schema.optionalKey(PositiveInt),
  /** Include `committed` and `rejected` rows for the read-only audit view; default false. */
  includeClosed: Schema.optionalKey(Schema.Boolean),
});

const BotHomeWriteIntentRetryInput = Schema.Struct({
  botId: BotId,
  intentId: TrimmedNonEmptyString,
});

const BotHomeWriteIntentAbandonInput = Schema.Struct({
  botId: BotId,
  intentId: TrimmedNonEmptyString,
  /** Why the owner stopped retrying; kept as evidence beside the abandoned intent. */
  note: Schema.optionalKey(Schema.String),
});

const BotMemoryRevisionView = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  kind: Schema.Literals(["write", "undo"]),
  digest: TrimmedNonEmptyString,
  revertedFromRevision: Schema.NullOr(PositiveInt),
  createdAt: IsoDateTime,
});

const BotItemView = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  botId: BotId,
  chatId: Schema.NullOr(Schema.String),
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  doneMeans: Schema.NullOr(Schema.String),
  status: Schema.Literals(["planned", "working", "waiting", "needs_you", "done", "canceled"]),
  version: PositiveInt,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  closeNote: Schema.NullOr(Schema.String),
  lastActivityAt: IsoDateTime,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  closedAt: Schema.NullOr(IsoDateTime),
});

const BotItemCommentView = Schema.Struct({
  commentId: TrimmedNonEmptyString,
  itemId: TrimmedNonEmptyString,
  authorKind: Schema.Literals(["owner", "bot", "worker", "system"]),
  authorId: Schema.NullOr(Schema.String),
  body: Schema.String,
  createdAt: IsoDateTime,
});

const BotWaitView = Schema.Struct({
  waitId: TrimmedNonEmptyString,
  botId: BotId,
  chatId: Schema.NullOr(Schema.String),
  itemId: Schema.NullOr(Schema.String),
  kind: TrimmedNonEmptyString,
  reason: Schema.String,
  status: Schema.Literals(["active", "resolved", "cancelled", "expired"]),
  dueAt: Schema.NullOr(IsoDateTime),
  resolution: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});

const BotNowView = Schema.Struct({
  needsYou: NonNegativeInt,
  working: NonNegativeInt,
  needs: Schema.Array(
    Schema.Struct({
      kind: TrimmedNonEmptyString,
      key: TrimmedNonEmptyString,
      title: Schema.NullOr(Schema.String),
      chatId: Schema.NullOr(Schema.String),
    }),
  ),
  passiveWaits: Schema.Array(
    Schema.Struct({
      key: TrimmedNonEmptyString,
      label: TrimmedNonEmptyString,
      chatId: Schema.NullOr(Schema.String),
    }),
  ),
});

const BotThreadControlView = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  state: Schema.Literals(["user_owned", "bot_managed", "user_taken_over"]),
  botId: Schema.NullOr(Schema.String),
  bindingId: Schema.NullOr(Schema.String),
  controlVersion: NonNegativeInt,
  updatedAt: Schema.NullOr(IsoDateTime),
});

const BotTemplateView = Schema.Struct({
  id: TrimmedNonEmptyString,
  category: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  line: Schema.String,
  mascot: TrimmedNonEmptyString,
  skills: Schema.Array(TrimmedNonEmptyString),
  connectors: Schema.Array(TrimmedNonEmptyString),
  scheduleCount: NonNegativeInt,
});

const BotIdInput = Schema.Struct({ botId: BotId });

const BotGetResult = Schema.Struct({ bot: BotRecordView, homeChat: BotChatView });

const BotCreateResult = Schema.Struct({
  bot: BotRecordView,
  homeChat: BotChatView,
  skills: Schema.Array(Schema.String),
});

const BotCopyInput = Schema.Struct({
  sourceBotId: BotId,
  name: TrimmedNonEmptyString,
  includeMemory: Schema.Boolean,
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotHomeChatResetInput = Schema.Struct({
  botId: BotId,
  chatId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotHomeChatResetResult = Schema.Struct({
  chat: BotChatView,
  archivedChatId: Schema.NullOr(TrimmedNonEmptyString),
});

const BotSideChatOpenInput = Schema.Struct({
  botId: BotId,
  title: TrimmedNonEmptyString,
});

const BotSideChatCloseInput = Schema.Struct({
  botId: BotId,
  chatId: TrimmedNonEmptyString,
  reason: Schema.optionalKey(Schema.Literals(["closed", "deleted", "replaced"])),
});

const BotSideChatCloseResult = Schema.Struct({
  chat: BotChatView,
  handedOver: Schema.Boolean,
});

const BotHomeFileWriteInput = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  content: Schema.String,
  baseVersion: Schema.optionalKey(NonNegativeInt),
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotMemoryRevisionsListInput = Schema.Struct({
  botId: BotId,
  path: Schema.optionalKey(BotMemoryPath),
});

const BotMemoryRevisionUndoInput = Schema.Struct({
  botId: BotId,
  revision: PositiveInt,
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotMemoryRevisionUndoResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  revertedFromRevision: PositiveInt,
  createdAt: IsoDateTime,
  replayed: Schema.Boolean,
});

const BotItemListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optionalKey(
    Schema.Literals(["planned", "working", "waiting", "needs_you", "done", "canceled"]),
  ),
});

const BotItemCreateInput = Schema.Struct({
  botId: BotId,
  chatId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  title: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  doneMeans: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(
    Schema.Literals(["planned", "working", "waiting", "needs_you", "done", "canceled"]),
  ),
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotItemUpdateInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  expectedVersion: Schema.optionalKey(PositiveInt),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(
    Schema.Literals(["planned", "working", "waiting", "needs_you", "done", "canceled"]),
  ),
  closeNote: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BotItemCommentAddInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  authorKind: Schema.Literals(["owner", "bot", "worker", "system"]),
  authorId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  body: Schema.String,
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotWaitUpsertInput = Schema.Struct({
  botId: BotId,
  waitId: Schema.optionalKey(TrimmedNonEmptyString),
  chatId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  itemId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  kind: Schema.optionalKey(TrimmedNonEmptyString),
  reason: Schema.String,
  dueAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});

const BotWaitResolveInput = Schema.Struct({
  waitId: TrimmedNonEmptyString,
  status: Schema.optionalKey(Schema.Literals(["resolved", "cancelled", "expired"])),
  resolution: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BotThreadControlInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});

const BotThreadControlHandBackInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  botId: TrimmedNonEmptyString,
  bindingId: TrimmedNonEmptyString,
  expectedVersion: NonNegativeInt,
});

const WsBotListRpc = Rpc.make(WS_METHODS.botList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ bots: Schema.Array(BotRecordView) }),
  error: BotRpcFailure,
});

const WsBotGetRpc = Rpc.make(WS_METHODS.botGet, {
  payload: BotIdInput,
  success: BotGetResult,
  error: BotRpcFailure,
});

const WsBotCreateRpc = Rpc.make(WS_METHODS.botCreate, {
  payload: BotCreateInput,
  success: BotCreateResult,
  error: BotRpcFailure,
});

const WsBotUpdateRpc = Rpc.make(WS_METHODS.botUpdate, {
  payload: BotUpdateInput,
  success: Schema.Struct({ bot: BotRecordView }),
  error: BotRpcFailure,
});

const WsBotDeleteRpc = Rpc.make(WS_METHODS.botDelete, {
  payload: BotIdInput,
  success: Schema.Struct({ botId: BotId, deleted: Schema.Boolean }),
  error: BotRpcFailure,
});

const WsBotCopyRpc = Rpc.make(WS_METHODS.botCopy, {
  payload: BotCopyInput,
  success: BotCreateResult,
  error: BotRpcFailure,
});

const WsBotTemplatesListRpc = Rpc.make(WS_METHODS.botTemplatesList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ templates: Schema.Array(BotTemplateView) }),
  error: BotRpcFailure,
});

const WsBotHomeChatOpenRpc = Rpc.make(WS_METHODS.botHomeChatOpen, {
  payload: BotIdInput,
  success: Schema.Struct({ chat: BotChatView }),
  error: BotRpcFailure,
});

const WsBotHomeChatResetRpc = Rpc.make(WS_METHODS.botHomeChatReset, {
  payload: BotHomeChatResetInput,
  success: BotHomeChatResetResult,
  error: BotRpcFailure,
});

const WsBotSideChatOpenRpc = Rpc.make(WS_METHODS.botSideChatOpen, {
  payload: BotSideChatOpenInput,
  success: Schema.Struct({ chat: BotChatView }),
  error: BotRpcFailure,
});

const WsBotSideChatCloseRpc = Rpc.make(WS_METHODS.botSideChatClose, {
  payload: BotSideChatCloseInput,
  success: BotSideChatCloseResult,
  error: BotRpcFailure,
});

const WsBotHomeFileReadRpc = Rpc.make(WS_METHODS.botHomeFileRead, {
  payload: Schema.Struct({ botId: BotId, path: BotMemoryPath }),
  success: BotHomeFileReadView,
  error: BotRpcFailure,
});

const WsBotHomeFileWriteRpc = Rpc.make(WS_METHODS.botHomeFileWrite, {
  payload: BotHomeFileWriteInput,
  success: BotHomeFileWriteView,
  error: BotRpcFailure,
});

const WsBotMemoryRevisionsListRpc = Rpc.make(WS_METHODS.botMemoryRevisionsList, {
  payload: BotMemoryRevisionsListInput,
  success: Schema.Struct({ revisions: Schema.Array(BotMemoryRevisionView) }),
  error: BotRpcFailure,
});

const WsBotMemoryRevisionUndoRpc = Rpc.make(WS_METHODS.botMemoryRevisionUndo, {
  payload: BotMemoryRevisionUndoInput,
  success: BotMemoryRevisionUndoResult,
  error: BotRpcFailure,
});

const WsBotHomeWriteIntentsListRpc = Rpc.make(WS_METHODS.botHomeWriteIntentsList, {
  payload: BotHomeWriteIntentsListInput,
  success: Schema.Struct({ intents: Schema.Array(BotHomeWriteIntentView) }),
  error: BotRpcFailure,
});

const WsBotHomeWriteIntentRetryRpc = Rpc.make(WS_METHODS.botHomeWriteIntentRetry, {
  payload: BotHomeWriteIntentRetryInput,
  success: Schema.Struct({ intent: BotHomeWriteIntentView }),
  error: BotRpcFailure,
});

const WsBotHomeWriteIntentAbandonRpc = Rpc.make(WS_METHODS.botHomeWriteIntentAbandon, {
  payload: BotHomeWriteIntentAbandonInput,
  success: Schema.Struct({ intent: BotHomeWriteIntentView }),
  error: BotRpcFailure,
});

const WsBotItemListRpc = Rpc.make(WS_METHODS.botItemList, {
  payload: BotItemListInput,
  success: Schema.Struct({ items: Schema.Array(BotItemView) }),
  error: BotRpcFailure,
});

const WsBotItemCreateRpc = Rpc.make(WS_METHODS.botItemCreate, {
  payload: BotItemCreateInput,
  success: Schema.Struct({ item: BotItemView }),
  error: BotRpcFailure,
});

const WsBotItemUpdateRpc = Rpc.make(WS_METHODS.botItemUpdate, {
  payload: BotItemUpdateInput,
  success: Schema.Struct({ item: BotItemView }),
  error: BotRpcFailure,
});

const WsBotItemCommentAddRpc = Rpc.make(WS_METHODS.botItemCommentAdd, {
  payload: BotItemCommentAddInput,
  success: Schema.Struct({ comment: BotItemCommentView }),
  error: BotRpcFailure,
});

const WsBotWaitUpsertRpc = Rpc.make(WS_METHODS.botWaitUpsert, {
  payload: BotWaitUpsertInput,
  success: Schema.Struct({ wait: BotWaitView }),
  error: BotRpcFailure,
});

const WsBotWaitResolveRpc = Rpc.make(WS_METHODS.botWaitResolve, {
  payload: BotWaitResolveInput,
  success: Schema.Struct({ wait: BotWaitView }),
  error: BotRpcFailure,
});

const WsBotNowGetRpc = Rpc.make(WS_METHODS.botNowGet, {
  payload: BotIdInput,
  success: BotNowView,
  error: BotRpcFailure,
});

const WsBotThreadControlGetRpc = Rpc.make(WS_METHODS.botThreadControlGet, {
  payload: BotThreadControlInput,
  success: BotThreadControlView,
  error: BotRpcFailure,
});

const WsBotThreadControlTakeOverRpc = Rpc.make(WS_METHODS.botThreadControlTakeOver, {
  payload: BotThreadControlInput,
  success: BotThreadControlView,
  error: BotRpcFailure,
});

const WsBotThreadControlHandBackRpc = Rpc.make(WS_METHODS.botThreadControlHandBack, {
  payload: BotThreadControlHandBackInput,
  success: BotThreadControlView,
  error: BotRpcFailure,
});

/** Honest native run state of a worker thread; never derived from the thread's control state. */
const BotWorkerRunStatusView = Schema.Literals([
  "running",
  "waiting",
  "idle",
  "completed",
  "failed",
  "unknown",
]);

/**
 * One retryable side effect: the user's operation, the action, the command its target saw and
 * the run that executed it. `frozen_unknown` rows are the ones a human has to recheck.
 */
const BotActionTraceView = Schema.Struct({
  actionId: TrimmedNonEmptyString,
  operationId: Schema.NullOr(Schema.String),
  stepKey: Schema.NullOr(Schema.String),
  commandType: TrimmedNonEmptyString,
  commandId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  targetEnvironmentId: Schema.String,
  targetThreadId: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "pending",
    "claimed",
    "dispatched_unknown",
    "accepted",
    "frozen_unknown",
    "completed",
    "cancelled",
    "rejected",
  ]),
  attemptNumber: NonNegativeInt,
  lastError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotActionTraceView = typeof BotActionTraceView.Type;

/**
 * One finished result whose delivery never confirmed. `deliveryState` tells whether a retry is
 * still owed, or automatic delivery was given up and only a person can decide what happens next.
 */
const BotUndeliveredResultView = Schema.Struct({
  outcomeId: TrimmedNonEmptyString,
  consumerKind: Schema.String,
  resultState: Schema.Literals(["success", "quiet", "failed", "interrupted"]),
  deliveryState: Schema.Literals(["owed", "waiting_for_review"]),
  finalText: Schema.NullOr(Schema.String),
  errorCode: Schema.NullOr(Schema.String),
  errorMessage: Schema.NullOr(Schema.String),
  settledAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
});
export type BotUndeliveredResultView = typeof BotUndeliveredResultView.Type;

const BotWorkerView = Schema.Struct({
  workerId: TrimmedNonEmptyString,
  idempotencyKey: TrimmedNonEmptyString,
  botId: BotId,
  itemId: TrimmedNonEmptyString,
  chatId: TrimmedNonEmptyString,
  workerEnvironmentId: EnvironmentId,
  workerThreadId: Schema.NullOr(ThreadId),
  commandId: TrimmedNonEmptyString,
  commandType: TrimmedNonEmptyString,
  bindingId: TrimmedNonEmptyString,
  outboxActionId: Schema.NullOr(TrimmedNonEmptyString),
  botEpoch: NonNegativeInt,
  controlVersion: NonNegativeInt,
  payload: Schema.Unknown,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  control: BotThreadControlView,
  /** Optional so pre-Stage-2 clients keep decoding; `unknown` when the run cannot be read here. */
  runStatus: Schema.optionalKey(BotWorkerRunStatusView),
  latestRunId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BotHandoffResultView = Schema.Struct({
  handoffId: TrimmedNonEmptyString,
  botId: BotId,
  chatId: TrimmedNonEmptyString,
  itemId: Schema.NullOr(TrimmedNonEmptyString),
  bindingId: TrimmedNonEmptyString,
  replayed: Schema.Boolean,
  /** `pending_delivery` means the notification sits in the outbox, not that the bot saw it. */
  deliveryStatus: Schema.optionalKey(Schema.Literals(["delivered", "pending_delivery"])),
  sessionId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  observedExistingRun: Schema.optionalKey(Schema.Boolean),
  kickoff: Schema.optionalKey(
    Schema.Literals(["observed_existing_run", "handoff_goal", "handoff_no_goal"]),
  ),
});

const BotAutomationStatusView = Schema.Literals(["active", "paused", "archived"]);

const BotAutomationView = Schema.Struct({
  automationId: TrimmedNonEmptyString,
  botId: BotId,
  chatId: Schema.NullOr(Schema.String),
  kind: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  schedule: Schema.NullOr(Schema.String),
  timeZone: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  status: BotAutomationStatusView,
  eventSource: Schema.NullOr(Schema.String),
  eventName: Schema.NullOr(Schema.String),
  config: Schema.Record(Schema.String, Schema.Unknown),
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunAt: Schema.NullOr(IsoDateTime),
  /** Scheduled instant for a one-shot automation; `schedule` still carries `once:<iso>`. */
  onceAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const BotAutomationRunStatusView = Schema.Literals([
  "pending",
  "dispatching",
  "dispatched",
  "completed",
  "skipped_precheck",
  "skipped_missed",
  "skipped_unavailable",
  "skipped_needs_interactive_auth",
  "skipped_expired",
  "skipped_closed",
  "skipped_declined",
  "skipped_duplicate",
  "skipped_quota",
  "skipped_sleep",
  "coalesced",
  "dispatch_failed",
  "cancelled",
  "frozen_unknown",
]);

const BotAutomationRunView = Schema.Struct({
  runId: TrimmedNonEmptyString,
  automationId: TrimmedNonEmptyString,
  botId: BotId,
  trigger: Schema.Literals(["scheduled", "manual", "event", "wait", "look-around", "tidy-up"]),
  dedupeKey: Schema.String,
  status: BotAutomationRunStatusView,
  scheduledFor: Schema.NullOr(IsoDateTime),
  executionChatId: Schema.NullOr(Schema.String),
  deliveryChatId: Schema.NullOr(Schema.String),
  targetDestination: Schema.NullOr(Schema.Literals(["chat", "home"])),
  wakeBot: Schema.Boolean,
  modelWoken: Schema.Boolean,
  deliveryStatus: Schema.Literals(["not_applicable", "pending", "delivered", "noted", "failed"]),
  itemId: Schema.NullOr(Schema.String),
  context: Schema.Record(Schema.String, Schema.Unknown),
  eventSource: Schema.NullOr(Schema.String),
  eventId: Schema.NullOr(Schema.String),
  prKey: Schema.NullOr(Schema.String),
  headSha: Schema.NullOr(Schema.String),
  eventKind: Schema.NullOr(Schema.String),
  errorCode: Schema.NullOr(Schema.String),
  errorMessage: Schema.NullOr(Schema.String),
  resultNote: Schema.NullOr(Schema.String),
  epoch: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  dispatchedAt: Schema.NullOr(IsoDateTime),
  finishedAt: Schema.NullOr(IsoDateTime),
});

const BotConnectorAccountStatusView = Schema.Literals([
  "configured",
  "paired",
  "disconnected",
  "revoked",
  "error",
]);

const BotConnectorAccountView = Schema.Struct({
  accountId: TrimmedNonEmptyString,
  botId: BotId,
  platform: BotConnectorPlatform,
  externalAccountId: TrimmedNonEmptyString,
  displayName: Schema.NullOr(Schema.String),
  status: BotConnectorAccountStatusView,
  /** Redacted view config; connector credentials are write-only and never echoed. */
  config: Schema.Record(Schema.String, Schema.Unknown),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
});

const BotGroupReplyModeView = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("mentions") }),
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("bot"), botId: TrimmedNonEmptyString }),
]);

const BotGroupView = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  replyMode: BotGroupReplyModeView,
  scope: Schema.Literal("group_room"),
  memberBotIds: Schema.optional(Schema.Array(BotId)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const BotGroupThreadView = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const BotGroupMessageView = Schema.Struct({
  id: TrimmedNonEmptyString,
  groupId: TrimmedNonEmptyString,
  threadId: Schema.NullOr(Schema.String),
  sequence: NonNegativeInt,
  senderKind: Schema.Literals(["user", "bot"]),
  senderBotId: Schema.NullOr(Schema.String),
  text: Schema.String,
  scope: Schema.Literal("group_room"),
  mentions: Schema.Array(Schema.String),
  mentionedAll: Schema.Boolean,
  targets: Schema.Array(Schema.String),
  loopStopped: Schema.Boolean,
  hopDepth: NonNegativeInt,
  nextHopDepth: NonNegativeInt,
  turnGeneration: NonNegativeInt,
  clientRequestId: Schema.String,
  createdAt: IsoDateTime,
});

const BotGroupRouteView = Schema.Struct({
  message: BotGroupMessageView,
  replayed: Schema.Boolean,
  targets: Schema.Array(Schema.String),
  hopDepth: NonNegativeInt,
  nextHopDepth: NonNegativeInt,
  loopStopped: Schema.Boolean,
  turnGeneration: NonNegativeInt,
});

const BotGroupRunStopView = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: Schema.NullOr(Schema.String),
  turnGeneration: NonNegativeInt,
  cancelledTurns: NonNegativeInt,
});

const BotCoordinatorStateView = Schema.Struct({
  botId: BotId,
  activeMachineId: TrimmedNonEmptyString,
  activeEpoch: PositiveInt,
  status: Schema.Literals(["active", "paused_switching", "recovering"]),
  pendingSwitchId: Schema.NullOr(Schema.String),
  recordedHomeMachineId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  updatedAt: IsoDateTime,
});

/**
 * One consistent read of everything a client needs to render a bot, plus the `bot_changes`
 * watermark read in the same database view. Read-only: unlike `bots.now.get` it never opens
 * or creates a chat.
 */
export const BotWorkspaceGetInput = Schema.Struct({
  botId: BotId,
  /** Closed chats stay out of the default payload; open and archived ones stay in. */
  includeClosedChats: Schema.optionalKey(Schema.Boolean),
  /** Done and canceled items stay out of the default payload. */
  includeAllItems: Schema.optionalKey(Schema.Boolean),
  /** Most recent comments kept per item; `0` keeps none. Defaults to 20. */
  itemCommentLimit: Schema.optionalKey(NonNegativeInt),
});
export type BotWorkspaceGetInput = typeof BotWorkspaceGetInput.Type;

export const BotWorkspaceSnapshotView = Schema.Struct({
  bot: BotRecordView,
  homeChat: BotChatView,
  chats: Schema.Array(BotChatView),
  items: Schema.Array(BotItemView),
  /** Comments per item, replacing one `bots.items.comments.list` round trip per item. */
  itemCommentsByItemId: Schema.Record(Schema.String, Schema.Array(BotItemCommentView)),
  waits: Schema.Array(BotWaitView),
  workers: Schema.Array(BotWorkerView),
  now: BotNowView,
  automations: Schema.Array(BotAutomationView),
  connectors: Schema.Array(BotConnectorAccountView),
  groups: Schema.Array(BotGroupView),
  switchStatus: Schema.NullOr(BotCoordinatorStateView),
  /** Recent actions including `frozen_unknown`, so the trace needs no second round trip. */
  actions: Schema.optionalKey(Schema.Array(BotActionTraceView)),
  /**
   * Finished results whose delivery never confirmed, newest first: the reply the user did not
   * receive yet but can still read here instead of looking for it in the original chat.
   */
  undeliveredResults: Schema.optionalKey(Schema.Array(BotUndeliveredResultView)),
  /** `bot_changes` watermark of this view; poll `bots.changes.list` after it. */
  changeSeq: NonNegativeInt,
});
export type BotWorkspaceSnapshotView = typeof BotWorkspaceSnapshotView.Type;

export const BotChangesListInput = Schema.Struct({
  sinceSeq: NonNegativeInt,
  botId: Schema.optionalKey(BotId),
  /** Bounded read; the server defaults to 200 and caps at 500. */
  limit: Schema.optionalKey(PositiveInt),
});
export type BotChangesListInput = typeof BotChangesListInput.Type;

export const BotResourceChangeView = Schema.Struct({
  seq: NonNegativeInt,
  resourceKind: TrimmedNonEmptyString,
  resourceId: TrimmedNonEmptyString,
  botId: Schema.NullOr(BotId),
  version: NonNegativeInt,
  deleted: Schema.Boolean,
  createdAt: IsoDateTime,
});
export type BotResourceChangeView = typeof BotResourceChangeView.Type;

export const BotChangesListView = Schema.Struct({
  /** Current `bot_changes` high-water mark, even when `changes` is empty or truncated. */
  latestSeq: NonNegativeInt,
  changes: Schema.Array(BotResourceChangeView),
  /** The caller's cursor is ahead of this database (a restore or a replaced database). */
  resetRequired: Schema.Boolean,
  /** More rows exist after this page; omitted by older servers. */
  hasMore: Schema.optionalKey(Schema.Boolean),
});
export type BotChangesListView = typeof BotChangesListView.Type;

const BotInflightActionView = Schema.Struct({
  actionId: TrimmedNonEmptyString,
  botId: BotId,
  machineId: TrimmedNonEmptyString,
  epoch: PositiveInt,
  description: Schema.String,
  outcome: Schema.String,
  recordedAt: IsoDateTime,
});

const BotCoordinatorSwitchView = Schema.Struct({
  switchId: TrimmedNonEmptyString,
  botId: BotId,
  fromMachineId: TrimmedNonEmptyString,
  toMachineId: TrimmedNonEmptyString,
  expectedEpoch: PositiveInt,
  newEpoch: Schema.NullOr(PositiveInt),
  sourceOffline: Schema.Boolean,
  status: Schema.Literals(["initiated", "committed", "ready", "failed"]),
  inFlightActions: Schema.Array(BotInflightActionView),
  snapshotDigest: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const BotPreflightReportView = Schema.Struct({
  ok: Schema.Boolean,
  botId: BotId,
  targetMachineId: TrimmedNonEmptyString,
  requiredTools: Schema.Array(Schema.String),
  checkedAt: IsoDateTime,
});

/** What one completed `bots.switch.move` did, including the digest the target machine computed. */
const BotSwitchMoveResultView = Schema.Struct({
  replayed: Schema.Boolean,
  botId: BotId,
  switchId: TrimmedNonEmptyString,
  fromMachineId: TrimmedNonEmptyString,
  toMachineId: TrimmedNonEmptyString,
  expectedEpoch: PositiveInt,
  newEpoch: PositiveInt,
  snapshotDigest: TrimmedNonEmptyString,
  materializedDir: Schema.String,
  verifiedFiles: NonNegativeInt,
  revokedSource: Schema.Boolean,
  state: BotCoordinatorStateView,
});

const BotBackupManifestView = Schema.Struct({
  format: Schema.Literal("t3-bot-backup"),
  manifestVersion: NonNegativeInt,
  createdAt: IsoDateTime,
  db: Schema.Struct({
    path: Schema.String,
    sha256: TrimmedNonEmptyString,
    bytes: NonNegativeInt,
    schemaVersion: NonNegativeInt,
  }),
  blobs: Schema.Array(
    Schema.Struct({
      sha256: TrimmedNonEmptyString,
      bytes: NonNegativeInt,
    }),
  ),
  manifestDigest: TrimmedNonEmptyString,
});

const BotBackupVerificationView = Schema.Struct({
  backupDir: Schema.String,
  manifest: BotBackupManifestView,
  dbPath: Schema.String,
});

const BotBackupRestoreView = Schema.Struct({
  restored: Schema.Boolean,
  backupId: TrimmedNonEmptyString,
  schemaVersion: NonNegativeInt,
  blobCount: NonNegativeInt,
  frozenOutboxCount: NonNegativeInt,
  rollbackBackupDir: Schema.String,
  requiresCoordinatorReconfirm: Schema.Boolean,
});

const BotImportFileItemView = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["soul", "memory", "memory_topic", "skill"]),
  group: Schema.Literal("comes_over"),
  sourcePath: Schema.String,
  targetPath: Schema.String,
  sha256: TrimmedNonEmptyString,
  bytes: NonNegativeInt,
  content: Schema.String,
});

const BotImportScheduleItemView = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literal("schedule"),
  group: Schema.Literal("comes_over"),
  sourcePath: Schema.String,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  schedule: Schema.String,
  timeZone: Schema.String,
  enabled: Schema.Literal(false),
  sha256: TrimmedNonEmptyString,
  bytes: NonNegativeInt,
});

const BotImportExcludedView = Schema.Struct({
  path: Schema.String,
  category: Schema.Literals(["chat_history", "model_config", "secret", "unsupported"]),
  reason: Schema.String,
});

const BotImportPlanView = Schema.Struct({
  sourceDir: Schema.String,
  scannedAt: IsoDateTime,
  items: Schema.Array(Schema.Union([BotImportFileItemView, BotImportScheduleItemView])),
  excluded: Schema.Array(BotImportExcludedView),
  warnings: Schema.Array(Schema.String),
});

const BotImportAppliedView = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["soul", "memory", "memory_topic", "skill", "schedule"]),
  status: Schema.Literals(["imported", "updated"]),
  targetPath: Schema.optionalKey(Schema.String),
  automationId: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});

const BotImportSkippedView = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["soul", "memory", "memory_topic", "skill", "schedule"]),
  reason: Schema.Literals([
    "not_selected",
    "already_imported",
    "already_present",
    "user_edited",
    "invalid_schedule",
  ]),
  detail: Schema.optionalKey(Schema.String),
});

const BotImportApplyResultView = Schema.Struct({
  botId: Schema.String,
  applied: Schema.Array(BotImportAppliedView),
  skipped: Schema.Array(BotImportSkippedView),
  warnings: Schema.Array(Schema.String),
});

const BotChatsListInput = Schema.Struct({
  botId: BotId,
  kind: Schema.optionalKey(BotChatKind),
  status: Schema.optionalKey(BotChatStatus),
});

const BotItemCommentsListInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
});

const BotWaitsListInput = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  itemId: Schema.optionalKey(TrimmedNonEmptyString),
  kind: Schema.optionalKey(TrimmedNonEmptyString),
});

const BotWorkersControlStateView = Schema.Literals([
  "user_owned",
  "bot_managed",
  "user_taken_over",
]);

const BotWorkersListInput = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  /** Native run state of the worker thread, never its control state. */
  status: Schema.optionalKey(BotWorkerRunStatusView),
  /** Who controls the worker thread; independent from its native run state. */
  controlState: Schema.optionalKey(BotWorkersControlStateView),
  targetEnvironmentId: Schema.optionalKey(EnvironmentId),
});

export const BotWorkerStopInput = Schema.Struct({
  botId: BotId,
  workerId: TrimmedNonEmptyString,
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type BotWorkerStopInput = typeof BotWorkerStopInput.Type;

export const BotWorkerStopResult = Schema.Struct({
  stopped: Schema.Boolean,
  workerId: TrimmedNonEmptyString,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  status: Schema.Literals(["interrupted", "already_idle"]),
});
export type BotWorkerStopResult = typeof BotWorkerStopResult.Type;

export const BotSummariesListInput = Schema.Struct({
  botIds: Schema.optionalKey(Schema.Array(BotId)),
});
export type BotSummariesListInput = typeof BotSummariesListInput.Type;

export const BotSummariesListResult = Schema.Struct({
  summaries: Schema.Array(
    Schema.Struct({
      bot: BotRecordView,
      now: BotNowView,
    }),
  ),
});
export type BotSummariesListResult = typeof BotSummariesListResult.Type;

const BotActionsListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optionalKey(
    Schema.Literals([
      "pending",
      "claimed",
      "dispatched_unknown",
      "accepted",
      "frozen_unknown",
      "completed",
      "cancelled",
      "rejected",
    ]),
  ),
  limit: Schema.optionalKey(PositiveInt),
});

const BotActionsRecheckInput = Schema.Struct({
  botId: BotId,
  actionId: TrimmedNonEmptyString,
});

const BotActionsRecheckResult = Schema.Struct({
  action: BotActionTraceView,
  /** False while the target still cannot prove what happened to the command. */
  resolved: Schema.Boolean,
});

const BotChatsEnsureReadyInput = Schema.Struct({
  botId: BotId,
  chatId: TrimmedNonEmptyString,
});

const BotWaitDecisionView = Schema.Struct({
  kind: Schema.Literals(["approve", "reject", "answer"]),
  text: Schema.optionalKey(Schema.String),
});

const BotWaitsAnswerInput = Schema.Struct({
  botId: BotId,
  waitId: TrimmedNonEmptyString,
  clientRequestId: TrimmedNonEmptyString,
  expectedVersion: Schema.optionalKey(NonNegativeInt),
  decision: BotWaitDecisionView,
});

const BotWaitStateView = Schema.Struct({
  waitId: TrimmedNonEmptyString,
  botId: BotId,
  kind: TrimmedNonEmptyString,
  status: Schema.Literals(["active", "resolved", "cancelled", "expired"]),
  version: NonNegativeInt,
  resolution: Schema.NullOr(Schema.String),
  resolvedAt: Schema.NullOr(IsoDateTime),
  decision: Schema.NullOr(BotWaitDecisionView),
});

const BotWaitsAnswerResult = Schema.Struct({
  outcome: Schema.Literals(["applied", "replayed", "already_resolved"]),
  wait: BotWaitStateView,
  deliveryActionId: Schema.NullOr(Schema.String),
  deliveryDeferredReason: Schema.NullOr(Schema.String),
  /** Set when the decision was saved but no longer matches the request it was made for. */
  notice: Schema.optionalKey(Schema.NullOr(Schema.String)),
  staleOriginalRequest: Schema.optionalKey(Schema.Boolean),
});

const BotHandoffThreadInput = Schema.Struct({
  clientRequestId: TrimmedNonEmptyString,
  botId: BotId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  goal: Schema.optionalKey(Schema.String),
  targetChatId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
});

const BotAutomationsListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optionalKey(BotAutomationStatusView),
});

const BotAutomationUpsertInput = Schema.Struct({
  botId: BotId,
  automationId: Schema.optionalKey(TrimmedNonEmptyString),
  title: TrimmedNonEmptyString,
  prompt: Schema.String,
  schedule: Schema.String,
  timeZone: TrimmedNonEmptyString,
  deliveryTarget: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(BotAutomationStatusView),
  /** Event trigger an automation listens on, when it is not a cron/RRULE schedule. */
  eventSource: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** One-shot run instant; mirrors the `once:<iso>` schedule form for typed callers. */
  onceAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});

const BotAutomationIdInput = Schema.Struct({
  automationId: TrimmedNonEmptyString,
});

export const BotProactiveKind = Schema.Literals(["look_around", "tidy_up"]);
export type BotProactiveKind = typeof BotProactiveKind.Type;

export const BotProactiveLookAroundSettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** Five-field cron expression or RRULE for the Look Around pass. */
  schedule: Schema.String,
  focus: Schema.String,
});
export type BotProactiveLookAroundSettings = typeof BotProactiveLookAroundSettings.Type;

export const BotProactiveTidyUpSettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** Five-field cron expression or RRULE for memory upkeep. */
  schedule: Schema.String,
});
export type BotProactiveTidyUpSettings = typeof BotProactiveTidyUpSettings.Type;

export const BotProactiveSettingsView = Schema.Struct({
  botId: BotId,
  lookAround: BotProactiveLookAroundSettings,
  tidyUp: BotProactiveTidyUpSettings,
  /** Memory revision a Tidy Up pass wrote, so a client can offer one-step undo. */
  lastTidyRevisionId: Schema.optionalKey(Schema.NullOr(PositiveInt)),
  updatedAt: Schema.NullOr(IsoDateTime),
});
export type BotProactiveSettingsView = typeof BotProactiveSettingsView.Type;

export const BotProactiveSaveInput = Schema.Struct({
  botId: BotId,
  lookAround: Schema.optionalKey(BotProactiveLookAroundSettings),
  tidyUp: Schema.optionalKey(BotProactiveTidyUpSettings),
});
export type BotProactiveSaveInput = typeof BotProactiveSaveInput.Type;

export const BotProactiveRunNowInput = Schema.Struct({
  botId: BotId,
  kind: BotProactiveKind,
});
export type BotProactiveRunNowInput = typeof BotProactiveRunNowInput.Type;

export const BotProactiveRunNowResult = Schema.Struct({
  run: BotAutomationRunView,
});
export type BotProactiveRunNowResult = typeof BotProactiveRunNowResult.Type;

export const BotSuggestionStatus = Schema.Literals(["open", "accepted", "dismissed"]);
export type BotSuggestionStatus = typeof BotSuggestionStatus.Type;

export const BotSuggestionView = Schema.Struct({
  suggestionId: TrimmedNonEmptyString,
  botId: BotId,
  runId: Schema.NullOr(TrimmedNonEmptyString),
  title: TrimmedNonEmptyString,
  why: Schema.String,
  ask: Schema.String,
  link: Schema.NullOr(Schema.String),
  source: Schema.NullOr(Schema.String),
  status: BotSuggestionStatus,
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type BotSuggestionView = typeof BotSuggestionView.Type;

export const BotSuggestionsListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optionalKey(BotSuggestionStatus),
});
export type BotSuggestionsListInput = typeof BotSuggestionsListInput.Type;

export const BotSuggestionsListResult = Schema.Struct({
  suggestions: Schema.Array(BotSuggestionView),
});
export type BotSuggestionsListResult = typeof BotSuggestionsListResult.Type;

export const BotSuggestionActionInput = Schema.Struct({
  suggestionId: TrimmedNonEmptyString,
});
export type BotSuggestionActionInput = typeof BotSuggestionActionInput.Type;

export const BotSuggestionActionResult = Schema.Struct({
  suggestion: BotSuggestionView,
  /** Thread an accepted suggestion started, when accepting it kicked off work. */
  startedThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  startedRunId: Schema.optionalKey(Schema.NullOr(RunId)),
});
export type BotSuggestionActionResult = typeof BotSuggestionActionResult.Type;

export const BotTidyUpUndoInput = Schema.Struct({
  botId: BotId,
  revisionId: PositiveInt,
});
export type BotTidyUpUndoInput = typeof BotTidyUpUndoInput.Type;

export const BotTidyUpUndoResult = Schema.Struct({
  botId: BotId,
  path: BotMemoryPath,
  revision: PositiveInt,
  content: Schema.String,
  revertedFromRevision: PositiveInt,
  createdAt: IsoDateTime,
  replayed: Schema.Boolean,
  diff: Schema.optionalKey(Schema.String),
  run: Schema.optionalKey(BotAutomationRunView),
});
export type BotTidyUpUndoResult = typeof BotTidyUpUndoResult.Type;

export const BotFoldersListInput = Schema.Struct({});
export type BotFoldersListInput = typeof BotFoldersListInput.Type;

export const BotFoldersListResult = Schema.Struct({
  folders: Schema.Array(BotFolderView),
});
export type BotFoldersListResult = typeof BotFoldersListResult.Type;

export const BotFolderUpsertInput = Schema.Struct({
  folderId: Schema.optionalKey(BotFolderId),
  name: TrimmedNonEmptyString,
  position: Schema.optionalKey(NonNegativeInt),
  collapsed: Schema.optionalKey(Schema.Boolean),
});
export type BotFolderUpsertInput = typeof BotFolderUpsertInput.Type;

export const BotFolderUpsertResult = Schema.Struct({
  folder: BotFolderView,
});
export type BotFolderUpsertResult = typeof BotFolderUpsertResult.Type;

export const BotFolderDeleteInput = Schema.Struct({
  folderId: BotFolderId,
});
export type BotFolderDeleteInput = typeof BotFolderDeleteInput.Type;

export const BotFolderDeleteResult = Schema.Struct({
  folderId: BotFolderId,
  deleted: Schema.Boolean,
});
export type BotFolderDeleteResult = typeof BotFolderDeleteResult.Type;

const BotConnectorsListInput = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  platform: Schema.optionalKey(BotConnectorPlatform),
});

/** Write-only connector secrets; account views never echo these fields. */
export const BotConnectorCredentials = Schema.Struct({
  botToken: Schema.optionalKey(Schema.String),
  appId: Schema.optionalKey(Schema.String),
  appSecret: Schema.optionalKey(Schema.String),
  verificationToken: Schema.optionalKey(Schema.String),
  signingSecret: Schema.optionalKey(Schema.String),
  apiBaseUrl: Schema.optionalKey(Schema.String),
  secretRef: Schema.optionalKey(Schema.String),
});
export type BotConnectorCredentials = typeof BotConnectorCredentials.Type;

export const BotConnectorsConnectInput = Schema.Struct({
  botId: BotId,
  platform: BotConnectorPlatform,
  accountId: TrimmedNonEmptyString,
  displayName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pairingCode: Schema.optionalKey(Schema.String),
  allowedSenderIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  credentials: Schema.optionalKey(BotConnectorCredentials),
});
export type BotConnectorsConnectInput = typeof BotConnectorsConnectInput.Type;

const BotConnectorsDisconnectInput = Schema.Struct({
  platform: BotConnectorPlatform,
  accountId: TrimmedNonEmptyString,
});

const BotGroupsCreateInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  memberBotIds: Schema.Array(TrimmedNonEmptyString),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  maxBotHopDepth: Schema.optionalKey(NonNegativeInt),
});

const BotGroupsThreadNewInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  title: Schema.optionalKey(TrimmedNonEmptyString),
});

export const BotGroupsThreadsListInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  cursor: Schema.optionalKey(TrimmedNonEmptyString),
  limit: Schema.optionalKey(PositiveInt),
});
export type BotGroupsThreadsListInput = typeof BotGroupsThreadsListInput.Type;

export const BotGroupsThreadsListResult = Schema.Struct({
  threads: Schema.Array(BotGroupThreadView),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
});
export type BotGroupsThreadsListResult = typeof BotGroupsThreadsListResult.Type;

export const BotGroupsMessagesListInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
  beforeSequence: Schema.optionalKey(NonNegativeInt),
  afterSequence: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(PositiveInt),
});
export type BotGroupsMessagesListInput = typeof BotGroupsMessagesListInput.Type;

export const BotGroupsMessagesListResult = Schema.Struct({
  messages: Schema.Array(BotGroupMessageView),
  hasMore: Schema.Boolean,
  hasMoreOlder: Schema.Boolean,
  hasMoreNewer: Schema.Boolean,
  nextAfterSequence: NonNegativeInt,
  latestSequence: NonNegativeInt,
});
export type BotGroupsMessagesListResult = typeof BotGroupsMessagesListResult.Type;

const BotGroupsMessageSendInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
  senderKind: Schema.Literals(["user", "bot"]),
  senderId: TrimmedNonEmptyString,
  text: Schema.String,
  /** Stable per-intent replay key; omitted, the server mints one per call. */
  clientRequestId: Schema.optionalKey(Schema.String),
});

const BotGroupsRunStopInput = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
});

const BotSwitchPreflightInput = Schema.Struct({
  botId: BotId,
  targetEnvironmentId: EnvironmentId,
});

const BotSwitchInitiateInput = Schema.Struct({
  botId: BotId,
  targetEnvironmentId: EnvironmentId,
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BotSwitchCommitInput = Schema.Struct({
  switchId: TrimmedNonEmptyString,
});

const BotSwitchMoveInput = Schema.Struct({
  botId: BotId,
  targetEnvironmentId: EnvironmentId,
  /** Same key + same request replays the stored result instead of moving again. */
  clientRequestId: Schema.optionalKey(TrimmedNonEmptyString),
  expectedEpoch: Schema.optionalKey(PositiveInt),
  sourceOffline: Schema.optionalKey(Schema.Boolean),
  requiredTools: Schema.optionalKey(Schema.Array(Schema.String)),
  requiredRepoPaths: Schema.optionalKey(Schema.Array(Schema.String)),
});

const BotSwitchCancelInput = Schema.Struct({
  botId: BotId,
  switchId: TrimmedNonEmptyString,
});

const BotSwitchReconfirmInput = Schema.Struct({
  botId: BotId,
  targetEnvironmentId: EnvironmentId,
  expectedEpoch: Schema.optionalKey(PositiveInt),
});

/**
 * The user re-binds one machine's recorded Home authority for a bot after its environment id
 * changed. Both ids are required: the caller must name the stale recorded value it replaces, so a
 * re-bind can never be inherited silently.
 */
const BotHomeAuthorityRebindInput = Schema.Struct({
  botId: BotId,
  expectedHomeMachineId: TrimmedNonEmptyString,
  homeMachineId: TrimmedNonEmptyString,
});

const BotHomeAuthorityRebindView = Schema.Struct({
  botId: BotId,
  previousHomeMachineId: Schema.NullOr(TrimmedNonEmptyString),
  homeMachineId: TrimmedNonEmptyString,
  reboundPreparations: NonNegativeInt,
});

const BotBackupCreateInput = Schema.Struct({
  outputDir: TrimmedNonEmptyString,
});

const BotBackupVerifyInput = Schema.Struct({
  backupDir: TrimmedNonEmptyString,
});

const BotBackupRestoreInput = Schema.Struct({
  backupDir: TrimmedNonEmptyString,
  confirmMaintenanceRestore: Schema.Boolean,
});

const BotImportPlanInput = Schema.Struct({
  sourceDir: TrimmedNonEmptyString,
});

const BotImportApplyInput = Schema.Struct({
  sourceDir: TrimmedNonEmptyString,
  botId: Schema.optionalKey(BotId),
  dryRun: Schema.optionalKey(Schema.Boolean),
});

const WsBotChatsListRpc = Rpc.make(WS_METHODS.botChatsList, {
  payload: BotChatsListInput,
  success: Schema.Struct({ chats: Schema.Array(BotChatView) }),
  error: BotRpcFailure,
});

const WsBotItemCommentsListRpc = Rpc.make(WS_METHODS.botItemCommentsList, {
  payload: BotItemCommentsListInput,
  success: Schema.Struct({ comments: Schema.Array(BotItemCommentView) }),
  error: BotRpcFailure,
});

const WsBotWaitsListRpc = Rpc.make(WS_METHODS.botWaitsList, {
  payload: BotWaitsListInput,
  success: Schema.Struct({ waits: Schema.Array(BotWaitView) }),
  error: BotRpcFailure,
});

const WsBotWorkersListRpc = Rpc.make(WS_METHODS.botWorkersList, {
  payload: BotWorkersListInput,
  success: Schema.Struct({ workers: Schema.Array(BotWorkerView) }),
  error: BotRpcFailure,
});

const WsBotWorkersStopRpc = Rpc.make(WS_METHODS.botWorkersStop, {
  payload: BotWorkerStopInput,
  success: BotWorkerStopResult,
  error: BotRpcFailure,
});

export const BotThreadResolveInput = Schema.Struct({
  threadId: ThreadId,
});
export type BotThreadResolveInput = typeof BotThreadResolveInput.Type;

export const BotThreadResolveResult = Schema.Struct({
  match: Schema.NullOr(
    Schema.Struct({
      botId: BotId,
      chatId: Schema.String,
      kind: Schema.String,
    }),
  ),
});
export type BotThreadResolveResult = typeof BotThreadResolveResult.Type;

const WsBotThreadResolveRpc = Rpc.make(WS_METHODS.botThreadResolve, {
  payload: BotThreadResolveInput,
  success: BotThreadResolveResult,
  error: BotRpcFailure,
});

const WsBotSummariesListRpc = Rpc.make(WS_METHODS.botSummariesList, {
  payload: BotSummariesListInput,
  success: BotSummariesListResult,
  error: BotRpcFailure,
});

const WsBotWorkspaceGetRpc = Rpc.make(WS_METHODS.botWorkspaceGet, {
  payload: BotWorkspaceGetInput,
  success: BotWorkspaceSnapshotView,
  error: BotRpcFailure,
});

const WsBotChangesListRpc = Rpc.make(WS_METHODS.botChangesList, {
  payload: BotChangesListInput,
  success: BotChangesListView,
  error: BotRpcFailure,
});

const WsBotHandoffThreadRpc = Rpc.make(WS_METHODS.botHandoffThread, {
  payload: BotHandoffThreadInput,
  success: BotHandoffResultView,
  error: BotRpcFailure,
});

const WsBotWaitsAnswerRpc = Rpc.make(WS_METHODS.botWaitsAnswer, {
  payload: BotWaitsAnswerInput,
  success: BotWaitsAnswerResult,
  error: BotRpcFailure,
});

const WsBotActionsListRpc = Rpc.make(WS_METHODS.botActionsList, {
  payload: BotActionsListInput,
  success: Schema.Struct({ actions: Schema.Array(BotActionTraceView) }),
  error: BotRpcFailure,
});

const WsBotActionsRecheckRpc = Rpc.make(WS_METHODS.botActionsRecheck, {
  payload: BotActionsRecheckInput,
  success: BotActionsRecheckResult,
  error: BotRpcFailure,
});

const WsBotChatsEnsureReadyRpc = Rpc.make(WS_METHODS.botChatsEnsureReady, {
  payload: BotChatsEnsureReadyInput,
  success: Schema.Struct({ chat: BotChatView }),
  error: BotRpcFailure,
});

const WsBotAutomationsListRpc = Rpc.make(WS_METHODS.botAutomationsList, {
  payload: BotAutomationsListInput,
  success: Schema.Struct({ automations: Schema.Array(BotAutomationView) }),
  error: BotRpcFailure,
});

const WsBotAutomationsUpsertRpc = Rpc.make(WS_METHODS.botAutomationsUpsert, {
  payload: BotAutomationUpsertInput,
  success: Schema.Struct({ automation: BotAutomationView }),
  error: BotRpcFailure,
});

const WsBotAutomationsPauseRpc = Rpc.make(WS_METHODS.botAutomationsPause, {
  payload: BotAutomationIdInput,
  success: Schema.Struct({ automation: BotAutomationView }),
  error: BotRpcFailure,
});

const WsBotAutomationsResumeRpc = Rpc.make(WS_METHODS.botAutomationsResume, {
  payload: BotAutomationIdInput,
  success: Schema.Struct({ automation: BotAutomationView }),
  error: BotRpcFailure,
});

const WsBotAutomationsRunNowRpc = Rpc.make(WS_METHODS.botAutomationsRunNow, {
  payload: BotAutomationIdInput,
  success: Schema.Struct({ run: BotAutomationRunView }),
  error: BotRpcFailure,
});

const WsBotConnectorsListRpc = Rpc.make(WS_METHODS.botConnectorsList, {
  payload: BotConnectorsListInput,
  success: Schema.Struct({ accounts: Schema.Array(BotConnectorAccountView) }),
  error: BotRpcFailure,
});

const WsBotConnectorsConnectRpc = Rpc.make(WS_METHODS.botConnectorsConnect, {
  payload: BotConnectorsConnectInput,
  success: Schema.Struct({ account: BotConnectorAccountView }),
  error: BotRpcFailure,
});

const WsBotConnectorsDisconnectRpc = Rpc.make(WS_METHODS.botConnectorsDisconnect, {
  payload: BotConnectorsDisconnectInput,
  success: Schema.Struct({ account: BotConnectorAccountView }),
  error: BotRpcFailure,
});

const WsBotFoldersListRpc = Rpc.make(WS_METHODS.botFoldersList, {
  payload: BotFoldersListInput,
  success: BotFoldersListResult,
  error: BotRpcFailure,
});

const WsBotFoldersUpsertRpc = Rpc.make(WS_METHODS.botFoldersUpsert, {
  payload: BotFolderUpsertInput,
  success: BotFolderUpsertResult,
  error: BotRpcFailure,
});

const WsBotFoldersDeleteRpc = Rpc.make(WS_METHODS.botFoldersDelete, {
  payload: BotFolderDeleteInput,
  success: BotFolderDeleteResult,
  error: BotRpcFailure,
});

const WsBotProactiveGetRpc = Rpc.make(WS_METHODS.botProactiveGet, {
  payload: BotIdInput,
  success: BotProactiveSettingsView,
  error: BotRpcFailure,
});

const WsBotProactiveSaveRpc = Rpc.make(WS_METHODS.botProactiveSave, {
  payload: BotProactiveSaveInput,
  success: BotProactiveSettingsView,
  error: BotRpcFailure,
});

const WsBotProactiveRunNowRpc = Rpc.make(WS_METHODS.botProactiveRunNow, {
  payload: BotProactiveRunNowInput,
  success: BotProactiveRunNowResult,
  error: BotRpcFailure,
});

const WsBotSuggestionsListRpc = Rpc.make(WS_METHODS.botSuggestionsList, {
  payload: BotSuggestionsListInput,
  success: BotSuggestionsListResult,
  error: BotRpcFailure,
});

const WsBotSuggestionsAcceptRpc = Rpc.make(WS_METHODS.botSuggestionsAccept, {
  payload: BotSuggestionActionInput,
  success: BotSuggestionActionResult,
  error: BotRpcFailure,
});

const WsBotSuggestionsDismissRpc = Rpc.make(WS_METHODS.botSuggestionsDismiss, {
  payload: BotSuggestionActionInput,
  success: BotSuggestionActionResult,
  error: BotRpcFailure,
});

const WsBotTidyUpUndoRpc = Rpc.make(WS_METHODS.botTidyUpUndo, {
  payload: BotTidyUpUndoInput,
  success: BotTidyUpUndoResult,
  error: BotRpcFailure,
});

const WsBotGroupsListRpc = Rpc.make(WS_METHODS.botGroupsList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ groups: Schema.Array(BotGroupView) }),
  error: BotRpcFailure,
});

const WsBotGroupsCreateRpc = Rpc.make(WS_METHODS.botGroupsCreate, {
  payload: BotGroupsCreateInput,
  success: Schema.Struct({ group: BotGroupView }),
  error: BotRpcFailure,
});

const WsBotGroupsThreadNewRpc = Rpc.make(WS_METHODS.botGroupsThreadNew, {
  payload: BotGroupsThreadNewInput,
  success: Schema.Struct({ thread: BotGroupThreadView }),
  error: BotRpcFailure,
});

const WsBotGroupsThreadsListRpc = Rpc.make(WS_METHODS.botGroupsThreadsList, {
  payload: BotGroupsThreadsListInput,
  success: BotGroupsThreadsListResult,
  error: BotRpcFailure,
});

const WsBotGroupsMessagesListRpc = Rpc.make(WS_METHODS.botGroupsMessagesList, {
  payload: BotGroupsMessagesListInput,
  success: BotGroupsMessagesListResult,
  error: BotRpcFailure,
});

const WsBotGroupsMessageSendRpc = Rpc.make(WS_METHODS.botGroupsMessageSend, {
  payload: BotGroupsMessageSendInput,
  success: BotGroupRouteView,
  error: BotRpcFailure,
});

const WsBotGroupsRunStopRpc = Rpc.make(WS_METHODS.botGroupsRunStop, {
  payload: BotGroupsRunStopInput,
  success: BotGroupRunStopView,
  error: BotRpcFailure,
});

const WsBotSwitchStatusRpc = Rpc.make(WS_METHODS.botSwitchStatus, {
  payload: BotIdInput,
  success: Schema.NullOr(BotCoordinatorStateView),
  error: BotRpcFailure,
});

const WsBotSwitchPreflightRpc = Rpc.make(WS_METHODS.botSwitchPreflight, {
  payload: BotSwitchPreflightInput,
  success: BotPreflightReportView,
  error: BotRpcFailure,
});

const WsBotSwitchInitiateRpc = Rpc.make(WS_METHODS.botSwitchInitiate, {
  payload: BotSwitchInitiateInput,
  success: BotCoordinatorSwitchView,
  error: BotRpcFailure,
});

const WsBotSwitchCommitRpc = Rpc.make(WS_METHODS.botSwitchCommit, {
  payload: BotSwitchCommitInput,
  success: BotCoordinatorSwitchView,
  error: BotRpcFailure,
});

const WsBotSwitchMoveRpc = Rpc.make(WS_METHODS.botSwitchMove, {
  payload: BotSwitchMoveInput,
  success: BotSwitchMoveResultView,
  error: BotRpcFailure,
});

const WsBotSwitchCancelRpc = Rpc.make(WS_METHODS.botSwitchCancel, {
  payload: BotSwitchCancelInput,
  success: BotCoordinatorSwitchView,
  error: BotRpcFailure,
});

const WsBotSwitchReconfirmRpc = Rpc.make(WS_METHODS.botSwitchReconfirm, {
  payload: BotSwitchReconfirmInput,
  success: BotCoordinatorStateView,
  error: BotRpcFailure,
});

const WsBotHomeAuthorityRebindRpc = Rpc.make(WS_METHODS.botHomeAuthorityRebind, {
  payload: BotHomeAuthorityRebindInput,
  success: BotHomeAuthorityRebindView,
  error: BotRpcFailure,
});

const WsBotBackupCreateRpc = Rpc.make(WS_METHODS.botBackupCreate, {
  payload: BotBackupCreateInput,
  success: BotBackupManifestView,
  error: BotRpcFailure,
});

const WsBotBackupVerifyRpc = Rpc.make(WS_METHODS.botBackupVerify, {
  payload: BotBackupVerifyInput,
  success: BotBackupVerificationView,
  error: BotRpcFailure,
});

const WsBotBackupRestoreRpc = Rpc.make(WS_METHODS.botBackupRestore, {
  payload: BotBackupRestoreInput,
  success: BotBackupRestoreView,
  error: BotRpcFailure,
});

const WsBotImportPlanRpc = Rpc.make(WS_METHODS.botImportPlan, {
  payload: BotImportPlanInput,
  success: BotImportPlanView,
  error: BotRpcFailure,
});

const WsBotImportApplyRpc = Rpc.make(WS_METHODS.botImportApply, {
  payload: BotImportApplyInput,
  success: BotImportApplyResultView,
  error: BotRpcFailure,
});

export class RpcScopeAuthorization extends RpcMiddleware.Service<RpcScopeAuthorization>()(
  "t3/contracts/RpcScopeAuthorization",
  { error: EnvironmentAuthorizationError },
) {}

export const BotWsRpcGroup = RpcGroup.make(
  WsBotListRpc,
  WsBotGetRpc,
  WsBotCreateRpc,
  WsBotUpdateRpc,
  WsBotDeleteRpc,
  WsBotCopyRpc,
  WsBotTemplatesListRpc,
  WsBotHomeChatOpenRpc,
  WsBotHomeChatResetRpc,
  WsBotSideChatOpenRpc,
  WsBotSideChatCloseRpc,
  WsBotHomeFileReadRpc,
  WsBotHomeFileWriteRpc,
  WsBotMemoryRevisionsListRpc,
  WsBotMemoryRevisionUndoRpc,
  WsBotHomeWriteIntentsListRpc,
  WsBotHomeWriteIntentRetryRpc,
  WsBotHomeWriteIntentAbandonRpc,
  WsBotItemListRpc,
  WsBotItemCreateRpc,
  WsBotItemUpdateRpc,
  WsBotItemCommentAddRpc,
  WsBotWaitUpsertRpc,
  WsBotWaitResolveRpc,
  WsBotNowGetRpc,
  WsBotThreadControlGetRpc,
  WsBotThreadControlTakeOverRpc,
  WsBotThreadControlHandBackRpc,
  WsBotChatsListRpc,
  WsBotItemCommentsListRpc,
  WsBotWaitsListRpc,
  WsBotWorkersListRpc,
  WsBotWorkersStopRpc,
  WsBotThreadResolveRpc,
  WsBotSummariesListRpc,
  WsBotWorkspaceGetRpc,
  WsBotChangesListRpc,
  WsBotHandoffThreadRpc,
  WsBotWaitsAnswerRpc,
  WsBotActionsListRpc,
  WsBotActionsRecheckRpc,
  WsBotChatsEnsureReadyRpc,
  WsBotAutomationsListRpc,
  WsBotAutomationsUpsertRpc,
  WsBotAutomationsPauseRpc,
  WsBotAutomationsResumeRpc,
  WsBotAutomationsRunNowRpc,
  WsBotConnectorsListRpc,
  WsBotConnectorsConnectRpc,
  WsBotConnectorsDisconnectRpc,
  WsBotFoldersListRpc,
  WsBotFoldersUpsertRpc,
  WsBotFoldersDeleteRpc,
  WsBotProactiveGetRpc,
  WsBotProactiveSaveRpc,
  WsBotProactiveRunNowRpc,
  WsBotSuggestionsListRpc,
  WsBotSuggestionsAcceptRpc,
  WsBotSuggestionsDismissRpc,
  WsBotTidyUpUndoRpc,
  WsBotGroupsListRpc,
  WsBotGroupsCreateRpc,
  WsBotGroupsThreadNewRpc,
  WsBotGroupsThreadsListRpc,
  WsBotGroupsMessagesListRpc,
  WsBotGroupsMessageSendRpc,
  WsBotGroupsRunStopRpc,
  WsBotSwitchStatusRpc,
  WsBotSwitchPreflightRpc,
  WsBotSwitchInitiateRpc,
  WsBotSwitchCommitRpc,
  WsBotSwitchMoveRpc,
  WsBotSwitchCancelRpc,
  WsBotSwitchReconfirmRpc,
  WsBotHomeAuthorityRebindRpc,
  WsBotBackupCreateRpc,
  WsBotBackupVerifyRpc,
  WsBotBackupRestoreRpc,
  WsBotImportPlanRpc,
  WsBotImportApplyRpc,
);

export const WsRpcGroup = RpcGroup.make(
  WsIssuesListRpc,
  WsIssuesSummariesRpc,
  WsIssuesDetailRpc,
  WsIssuesCommentsRpc,
  WsIssuesTemplatesRpc,
  WsIssuesCandidatesRpc,
  WsIssuesLinkedThreadsRpc,
  WsIssuesCreateRpc,
  WsIssuesCommentRpc,
  WsIssuesUpdateRpc,
  WsIssuesSetStateRpc,
  WsIssuesReactRpc,
  WsIssueTrackersListRpc,
  WsIssueTrackersConnectRpc,
  WsIssueTrackersBindProjectRpc,
  WsGuestShareCreateRpc,
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerRefreshProvidersRpc,
  WsToolsListRpc,
  WsToolsAgentMcpServersRpc,
  WsServerUpdateProviderRpc,
  WsProviderConsumeResetCreditRpc,
  WsProviderAuthStartRpc,
  WsProviderAuthCompleteRpc,
  WsChatGptReconnectProfileRpc,
  WsChatGptImportProfileRpc,
  WsChatGptHandoffSubscribeRpc,
  WsProviderAuthRespondRpc,
  WsProviderAuthCancelRpc,
  WsProviderAuthRemoveMethodRpc,
  WsProviderAuthLogoutRpc,
  WsProviderAuthSubscribeRpc,
  WsProviderInstallStartRpc,
  WsProviderInstallCancelRpc,
  WsProviderInstallSubscribeRpc,
  WsProviderInstallRemoveRpc,
  WsServerUpdateServerRpc,
  WsServerGetNpmReleaseRpc,
  WsServerUpdateServerWithProgressRpc,
  WsServerCommitDesktopUpdateRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerRunStorageCleanupRpc,
  WsServerGetStorageCleanupReportRpc,
  WsServerGetDatabaseStorageRpc,
  WsServerGetSettingsRpc,
  WsServerReclaimDatabaseSpaceRpc,
  WsServerUpdateSettingsRpc,
  WsPeerLinksListRpc,
  WsPeerLinksNamesRpc,
  WsThreadHandoffOptionsRpc,
  WsThreadHandoffStartRpc,
  WsThreadHandoffCancelRpc,
  WsThreadHandoffAdoptRpc,
  WsPeerLinksLinkRpc,
  WsPeerLinksUnlinkRpc,
  WsPeerLinksAnswerRequestRpc,
  WsPeerLinksSubscribeThreadRpc,
  WsPeerLinksThreadHistoryPageRpc,
  WsPeerLinksThreadItemRpc,
  WsPeerLinksPairClientRpc,
  WsPeerLinksPairLinkRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerCheckSecretSourceRpc,
  WsServerSearchAcpRegistryRpc,
  WsServerPrepareAcpRegistryAgentRpc,
  WsServerUninstallAcpRegistryManagedBinaryRpc,
  WsServerAcceptAcpRegistryUrlAuthRpc,
  WsServerListAcpRegistrySessionsRpc,
  WsServerImportAcpRegistrySessionRpc,
  WsServerDeleteAcpRegistrySessionRpc,
  WsServerListAcpRegistryProvidersRpc,
  WsServerGetProviderRuntimeModeLimitsRpc,
  WsServerSetAcpRegistryProviderRpc,
  WsServerDisableAcpRegistryProviderRpc,
  WsServerLogoutAcpRegistryRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerGetHostResourcesRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerCheckOtlpEndpointRpc,
  WsServerListTextGeneratorModelsRpc,
  WsServerPrepareTriageRpc,
  WsServerGetUsageSummaryRpc,
  WsServerRefreshUsageRatesRpc,
  WsServerSignalProcessRpc,
  WsWorkflowsSubscribeRpc,
  WsWorkflowsCountsRpc,
  WsWorkflowsGetRpc,
  WsWorkflowsAboutRpc,
  WsWorkflowsAnswerRpc,
  WsWorkflowsResumeRpc,
  WsWorkflowsCancelRpc,
  WsWorkflowsGetDefinitionRpc,
  WsWorkflowsSaveDefinitionRpc,
  WsWorkflowsDeleteDefinitionRpc,
  WsScheduledTasksSubscribeRpc,
  WsHomeWidgetsSubscribeRpc,
  WsHomeWidgetsDeleteRpc,
  WsHomeWidgetsApplyEditsRpc,
  WsScheduledTasksUpsertRpc,
  WsScheduledTasksSetEnabledRpc,
  WsScheduledTasksDeleteRpc,
  WsScheduledTasksRunNowRpc,
  WsScheduledTasksRotateWebhookTokenRpc,
  WsSecretsAnswerRequestRpc,
  WsSecretsStorePastedRpc,
  WsAgentFeedbackAnswerRequestRpc,
  WsScheduledTasksListWebhookDeliveriesRpc,
  WsScheduledTasksGetWebhookDeliveryRpc,
  WsServerReportClientActivityRpc,
  WsCloudGetRelayClientStatusRpc,
  WsCloudInstallRelayClientRpc,
  WsPullRequestsListRpc,
  WsPullRequestsListStatsRpc,
  WsPullRequestsFilterOptionsRpc,
  WsPullRequestsSummaryRpc,
  WsPullRequestsRoutingRpc,
  WsPullRequestsRoutingIdentityRpc,
  WsPullRequestsStackRpc,
  WsPullRequestsLinkedThreadsRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsPreviewRpc,
  WsPullRequestsChecksRpc,
  WsPullRequestsActivityRpc,
  WsPullRequestsArtifactsRpc,
  WsPullRequestsReviewGuideRpc,
  WsPullRequestsGenerateReviewGuideRpc,
  WsPullRequestsThreadCommentsRpc,
  WsPullRequestsDiffFileContentsRpc,
  WsPullRequestsFilesViewedRpc,
  WsPullRequestsChangeBreakdownRpc,
  WsPullRequestsSetFilesViewedRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsUpdateRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsUpdateCommentRpc,
  WsPullRequestsSubmitReviewRpc,
  WsPullRequestsReplyToThreadRpc,
  WsPullRequestsSetThreadResolutionRpc,
  WsPullRequestsSetReactionRpc,
  WsPullRequestsInvalidateRpc,
  WsPullRequestsReportStateRpc,
  WsPullRequestsSubscribeRefreshesRpc,
  WsPullRequestsSubscribeLinkedThreadRefreshesRpc,
  WsPullRequestsReviewerCandidatesRpc,
  WsPullRequestsRequestReviewersRpc,
  WsPullRequestsLabelCandidatesRpc,
  WsPullRequestsSetLabelsRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsSourceControlPublishHostRpc,
  WsSourceControlSignInStartRpc,
  WsSourceControlSignInWaitRpc,
  WsSourceControlSignInCancelRpc,
  WsSourceControlAppAccessRpc,
  WsSourceControlStarredRpc,
  WsSourceControlStarRpc,
  WsProjectCloneStartRpc,
  WsProjectCloneCancelRpc,
  WsProjectCloneRetryRpc,
  WsSubscribeProjectClonesRpc,
  WsProjectsListEntriesRpc,
  WsProjectsListIgnoredFilesRpc,
  WsProjectsReadFileRpc,
  WsProjectsSearchContentsRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsEnsureScratchRpc,
  WsProjectsCreateNewRpc,
  WsProjectsCreateFromThreadRpc,
  WsThreadsMoveWorkspaceRpc,
  WsProjectsWriteFileRpc,
  WsProjectsMutateRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsWorkspaceListFoldersRpc,
  WsWorkspaceScanFoldersRpc,
  WsWorkspaceTaskFolderRpc,
  WsWorkspaceAddTaskFolderRepositoryRpc,
  WsWorkspaceLayoutCommandsRpc,
  WsWorkspaceApproveLayoutCommandsRpc,
  WsFilesystemGetMetadataRpc,
  WsAgentSessionsScanRpc,
  WsAgentSessionsImportRpc,
  WsAssetsCreateUrlRpc,
  WsAssetsPersistChatAttachmentsRpc,
  WsAttachmentsCreateUploadUrlRpc,
  WsAttachmentsDeleteRpc,
  WsMcpAppsCallToolRpc,
  WsMcpAppsToolInfoRpc,
  WsMcpAppsReadResourceRpc,
  WsMcpAppsUpdateModelContextRpc,
  WsProviderUploadFeedbackRpc,
  WsProviderMcpSignInStartRpc,
  WsProviderMcpSignInCompleteRpc,
  WsMcpGatewayServersRpc,
  WsMcpServerIconsRpc,
  WsMcpGatewaySignInStartRpc,
  WsMcpGatewaySignInCompleteRpc,
  WsMcpGatewaySignOutRpc,
  WsSubscribeVcsStatusRpc,
  WsSubscribeVcsBranchRpc,
  WsVcsRefreshBranchRpc,
  WsSubscribeWorktreeSetupRpc,
  WsWorktreeSetupCancelRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetBranchCommitsRpc,
  WsReviewGetDiffPreviewRpc,
  WsReviewGetDiffFileContentsRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalObserveRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalCloseRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewOpenRpc,
  WsPreviewResizeRpc,
  WsPreviewAdjustRpc,
  WsPreviewCloseRpc,
  WsPreviewListRpc,
  WsPreviewClearProfileRpc,
  WsPreviewReportProfilesRpc,
  WsPreviewReportStatusRpc,
  WsSubscribePreviewEventsRpc,
  WsSubscribeHtmlPreviewThemeRpc,
  WsPreviewStopLocalServerRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsDeviceConfigureRpc,
  WsDeviceListRpc,
  WsDeviceTestHostRpc,
  WsDeviceEasAccountRpc,
  WsDeviceSimlockIdentityRpc,
  WsDeviceOpenRpc,
  WsDeviceCloseRpc,
  WsDeviceShutdownRpc,
  WsDeviceDetailRpc,
  WsDeviceActionRpc,
  WsSubscribeDeviceStateRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsSubscribeResourceTelemetryRpc,
  WsOrchestrationV2DispatchCommandRpc,
  WsOrchestrationV2GetWorkflowScriptRpc,
  WsOrchestrationV2GetNativeChildWorkRpc,
  WsOrchestrationV2StopWorkflowRpc,
  WsOrchestrationV2ForceStopThreadRpc,
  WsOrchestrationV2GetTurnItemRpc,
  WsOrchestrationV2GetTurnDiffRpc,
  WsOrchestrationV2GetFullThreadDiffRpc,
  WsOrchestrationV2SearchThreadsRpc,
  WsOrchestrationV2SearchThreadRpc,
  WsOrchestrationV2SearchThreadStreamRpc,
  WsOrchestrationV2GetArchivedShellSnapshotRpc,
  WsOrchestrationV2GetThreadFamilyRpc,
  WsOrchestrationV2GetThreadTitlesRpc,
  WsOrchestrationV2GetThreadLinkMetadataRpc,
  WsOrchestrationV2GetWorktreeThreadIdsRpc,
  WsOrchestrationV2GetOlderSettledThreadsRpc,
  WsOrchestrationV2GetThreadProjectionRpc,
  WsOrchestrationV2LaunchThreadRpc,
  WsOrchestrationV2SubscribeShellRpc,
  WsOrchestrationV2SubscribeThreadRpc,
  WsOrchestrationV2SubscribeCommandOutputRpc,
  WsOrchestrationV2SubscribePromptSuggestionRpc,
).middleware(RpcScopeAuthorization);
