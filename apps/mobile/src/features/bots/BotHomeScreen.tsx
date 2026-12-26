import { useIsFocused, type StaticScreenProps } from "@react-navigation/native";
import { isBotHomeAuthorityMismatchText } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { usePreparedConnection } from "../../state/session";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import {
  activeBotWorkers,
  botChatThreadState,
  normalizeBotHomeRouteParams,
  resolveBotEnvironmentId,
  resolveBotReconfirmTargetEnvironmentId,
  type BotMemoryFileName,
} from "./botLogic";
import { ChatsSection } from "./sections/BotHomeChatsSection";
import { GroupsCard } from "./sections/BotGroupsSection";
import { InProgressSection, NewItemSheet, WaitingSection } from "./sections/BotHomeItemsSection";
import { NeedsYouSection, TopSummaryCard } from "./sections/BotHomeOverviewSection";
import { CoordinatorDiagnosticsCard, HomeAuthorityCard } from "./sections/BotAuthoritySection";
import {
  BackupAndImportCard,
  MaintenanceRestoreCard,
  PersonalTemplatesCard,
} from "./sections/BotAuthorityBackupSection";
import { AutomationsCard } from "./sections/BotAutomationsSection";
import { ConnectorsCard } from "./sections/BotConnectorsSection";
import { FoldersCard } from "./sections/BotFoldersSection";
import {
  ActionsCard,
  HomeWriteIntentsCard,
  MemoryCard,
  UndeliveredResultsCard,
} from "./sections/BotMemorySection";
import { ProactiveSettingsCard } from "./sections/BotProactiveSection";
import { SuggestionsSection } from "./sections/BotSuggestionsSection";
import { ThreadControlCard } from "./sections/BotWorkersSection";
import type { BotProfileUpdateInput } from "./sections/botSectionPrimitives";
import { useBotHome, useBotMemory, useBotTemplates, useMobileBots } from "./useMobileBots";

function useFocusAndForeground(): boolean {
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(() => AppState.currentState === "active");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses bot polling while the app is backgrounded
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
    });
    return () => subscription.remove();
  }, []);
  return focused && foreground;
}

export type BotHomeScreenParams = {
  readonly botId: string;
  readonly environmentId?: string;
  readonly threadId?: string;
};

export function BotHomeScreen({ route }: StaticScreenProps<BotHomeScreenParams>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const openThread = useOpenThread();
  const params = normalizeBotHomeRouteParams(route.params);
  const environments = useWorkspaceEnvironments();
  const environmentId = resolveBotEnvironmentId({
    selectedEnvironmentId: params.environmentId,
    environments,
  });
  const botId = params.botId;
  const active = useFocusAndForeground();
  const preparedConnection = usePreparedConnection(environmentId);
  const serverBaseUrl =
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null;
  const home = useBotHome(environmentId, botId, active);
  const botList = useMobileBots(environmentId, active);
  const {
    customTemplates,
    loading: templatesLoading,
    error: templatesError,
    refresh: refreshTemplates,
    saveTemplate,
    deleteTemplate,
  } = useBotTemplates(environmentId);
  const [memoryPath, setMemoryPath] = useState<BotMemoryFileName>("SOUL.md");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newItemOpen, setNewItemOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const soulMemory = useBotMemory(environmentId, botId, "SOUL.md");
  const memoryMemory = useBotMemory(environmentId, botId, "MEMORY.md");
  const memory = memoryPath === "SOUL.md" ? soulMemory : memoryMemory;

  const refreshAll = () => {
    home.refresh();
    soulMemory.refresh();
    memoryMemory.refresh();
  };

  const updateBotProfile = async (input: BotProfileUpdateInput) => {
    const result = await home.updateBotProfile(input);
    if (result !== null && result.ok) botList.refresh();
    return result;
  };

  const openNeedChat = () => {
    const currentTarget = botChatThreadState(home.homeChat).target;
    if (currentTarget !== null) {
      openThread({
        environmentId: String(currentTarget.environmentId),
        threadId: String(currentTarget.threadId),
      });
      return;
    }
    void home.openHomeChat().then((result) => {
      if (result === null || !result.ok) return;
      const target = botChatThreadState(result.value.chat).target;
      if (target === null) return;
      openThread({
        environmentId: String(target.environmentId),
        threadId: String(target.threadId),
      });
    });
  };

  const soulText = soulMemory.draft;
  const memoryText = memoryMemory.draft;
  const templateMemoryLoading = soulMemory.loading || memoryMemory.loading;
  const localEnvironmentId = environmentId === null ? null : String(environmentId);
  const activeMachineId =
    resolveBotReconfirmTargetEnvironmentId({
      activeMachineId: home.coordinatorStatus?.activeMachineId ?? home.bot?.defaultMachine,
      localEnvironmentId,
    }) ?? "";
  const activeWorkerCount = activeBotWorkers(home.workers ?? []).length;
  const activeItemCount = (home.items ?? []).filter(
    (item) => item.status !== "done" && item.status !== "canceled",
  ).length;
  const hasActiveSections =
    (home.now?.needs?.length ?? 0) > 0 ||
    (home.now?.passiveWaits?.length ?? 0) > 0 ||
    activeWorkerCount > 0 ||
    activeItemCount > 0 ||
    (home.suggestions?.length ?? 0) > 0;

  // Section wiring is kept in one place so the screen stays a calm Orca-style composition.
  const sections = {
    overview: {
      bot: home.bot,
      needsYou: home.needsYou,
      working: home.now?.working ?? 0,
      environments,
      coordinator: home.coordinatorStatus,
      workers: home.workers ?? [],
      localEnvironmentId: environmentId,
      onMove: home.moveBot,
      onReconfirm: home.reconfirmCoordinator,
      onCancelSwitch: home.cancelSwitch,
      onSetStatus: home.setBotStatus,
    },
    needs: {
      now: home.now,
      waits: home.waits ?? [],
      onAnswer: home.answerWait,
      onOpenNeed: openNeedChat,
    },
    suggestions: {
      suggestions: home.suggestions ?? [],
      environmentId,
      homeChat: home.homeChat,
      onOpenHomeChat: home.openHomeChat,
      onAccept: home.acceptSuggestion,
      onDismiss: home.dismissSuggestion,
    },
    items: {
      items: home.items ?? [],
      comments: home.comments ?? {},
      workers: home.workers ?? [],
      workerIds: home.workerIds ?? {},
      environments,
      activeMachineId,
      onOpenWorker: (worker: (typeof home.workers)[number]) =>
        openThread({
          environmentId: String(worker.environmentId),
          threadId: String(worker.threadId),
        }),
      onStopWorker: home.stopWorker,
      onAddItem: () => setNewItemOpen(true),
      onUpdateItem: home.updateItem,
      onComment: home.addItemComment,
    },
    chats: {
      homeChat: home.homeChat,
      homeHistory: home.chatHistoryChatId === home.homeChat?.chatId ? (home.chatHistory ?? []) : [],
      historyLoading: home.chatHistoryLoading === true,
      historyError: home.chatHistoryError ?? null,
      onLoadHistory: home.loadChatHistory,
      onOpenHomeChat: home.openHomeChat,
      onResetHomeChat: home.resetHomeChat,
      sideChats: home.sideChats ?? [],
      onOpenSideChat: home.openSideChat,
      onCloseSideChat: home.closeSideChat,
      onEnsureReady: home.ensureChatReady,
    },
    groups: {
      environmentId,
      bots: botList.bots ?? [],
      groups: home.groups ?? [],
      selectedGroupId: home.selectedGroupId,
      threads: home.groupThreads ?? [],
      threadsCursor: home.groupThreadsCursor,
      threadsLoading: home.groupThreadsLoading,
      threadsError: home.groupThreadsError,
      members: home.groupMembers ?? [],
      membersLoading: home.groupMembersLoading,
      membersError: home.groupMembersError,
      onLoadMembers: home.loadGroupMembers,
      onAddMember: home.addGroupMember,
      onRemoveMember: home.removeGroupMember,
      messages: home.groupMessages ?? [],
      messagesHasMoreOlder: home.groupMessagesHasMoreOlder,
      messagesLoading: home.groupMessagesLoading,
      messagesError: home.groupMessagesError,
      selectedThreadId: home.selectedGroupThreadId,
      runStop: home.groupRunStop,
      onSelectGroup: home.selectGroup,
      onSelectThread: home.selectGroupThread,
      onCreate: home.createGroup,
      onNewThread: home.createGroupThread,
      onSend: home.sendGroupMessage,
      onStop: home.stopGroupRun,
      onLoadMoreThreads: home.loadMoreGroupThreads,
      onLoadEarlier: home.loadEarlierGroupMessages,
    },
  };

  return (
    <SettingsScreen
      title={home.bot?.name ?? gt`Bot`}
      refresh={{
        accessibilityLabel: gt`Refresh bot`,
        onPress: refreshAll,
        disabled: home.loading,
      }}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-3 px-4 pt-2"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {botId === null ? (
          <EmptyState
            title={gt`Bot not found`}
            detail={gt`This route is missing a bot ID. Open a bot from the bots strip on Home.`}
          />
        ) : home.disabled ? (
          <Notice message={gt`Bots are disabled on this server.`} />
        ) : (
          <>
            {home.error !== null ? <Notice tone="danger" message={home.error} /> : null}
            {home.loading && home.bot === null ? (
              <View className="items-center py-8">
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              </View>
            ) : home.bot === null ? (
              <EmptyState
                title={gt`Could not load this bot`}
                detail={gt`Refresh to try again.`}
                actionLabel={gt`Retry`}
                onAction={home.refresh}
              />
            ) : (
              <>
                <TopSummaryCard
                  {...sections.overview}
                  bot={home.bot}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onAddItem={() => setNewItemOpen(true)}
                />
                {hasActiveSections ? (
                  <>
                    <NeedsYouSection {...sections.needs} />

                    {sections.suggestions.suggestions.length > 0 ? (
                      <SuggestionsSection {...sections.suggestions} />
                    ) : null}

                    <InProgressSection {...sections.items} />
                    <WaitingSection now={home.now} />
                  </>
                ) : (
                  <View className="items-center gap-2 px-4 py-6">
                    <Text className="text-sm font-t3-medium text-foreground">
                      {gt`All quiet right now.`}
                    </Text>
                    <Text className="text-center text-xs text-foreground-muted">
                      {gt`Nothing needs you, and nothing is running.`}
                    </Text>
                    <Button
                      label={gt`Add item`}
                      icon="plus"
                      tone="secondary"
                      onPress={() => setNewItemOpen(true)}
                    />
                  </View>
                )}

                <ChatsSection
                  {...sections.chats}
                  groups={{
                    count: sections.groups.groups.length,
                    open: groupsOpen,
                    onToggle: () => setGroupsOpen((open) => !open),
                    children: <GroupsCard {...sections.groups} />,
                  }}
                />
                <NewItemSheet
                  open={newItemOpen}
                  onClose={() => setNewItemOpen(false)}
                  onCreateItem={home.createItem}
                />
                {settingsOpen ? (
                  <Sheet title={gt`Settings & Diagnostics`} onClose={() => setSettingsOpen(false)}>
                    <SheetScrollView
                      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 20 }}
                    >
                      <MemoryCard path={memoryPath} onPathChange={setMemoryPath} memory={memory} />
                      <HomeWriteIntentsCard
                        intents={home.homeWriteIntents ?? []}
                        closedIntents={home.closedHomeWriteIntents ?? []}
                        localEnvironmentId={environmentId}
                        onRetry={home.retryHomeWriteIntent}
                        onAbandon={home.abandonHomeWriteIntent}
                        onLoadClosed={home.loadClosedHomeWriteIntents}
                        onRefresh={home.refresh}
                      />
                      <ProactiveSettingsCard
                        botId={botId === null ? null : String(botId)}
                        proactive={home.proactive}
                        loading={home.loading}
                        lastTidyRevisionId={home.lastTidyRevisionId}
                        onSave={home.saveProactive}
                        onRunNow={home.runProactiveNow}
                        onUndoTidy={home.undoLastTidy}
                      />
                      <AutomationsCard
                        botId={botId === null ? null : String(botId)}
                        expectedEpoch={
                          home.coordinatorStatus?.activeEpoch ?? home.bot?.activeEpoch ?? null
                        }
                        automations={home.automations ?? []}
                        runs={home.automationRuns ?? []}
                        runsLoading={home.automationRunsLoading}
                        runsError={home.automationRunsError}
                        onUpsert={home.upsertAutomation}
                        onSetEnabled={home.setAutomationEnabled}
                        onRunNow={home.runAutomationNow}
                        onDelete={home.deleteAutomation}
                        onCancelRun={home.cancelAutomationRun}
                        onLoadRuns={home.loadAutomationRuns}
                      />
                      <ConnectorsCard
                        botId={botId === null ? null : String(botId)}
                        environmentId={environmentId}
                        serverBaseUrl={serverBaseUrl}
                        accounts={home.connectorAccounts ?? []}
                        onConnect={home.connectConnector}
                        onDisconnect={home.disconnectConnector}
                      />
                      <FoldersCard
                        bot={home.bot}
                        folders={botList.folders ?? []}
                        onUpdateProfile={updateBotProfile}
                        onUpsertFolder={async (input) => {
                          const result = await botList.upsertFolder(input);
                          if (result !== null && result.ok) home.refresh();
                          return result;
                        }}
                        onDeleteFolder={async (folderId) => {
                          const result = await botList.deleteFolder(folderId);
                          if (result !== null && result.ok) home.refresh();
                          return result;
                        }}
                      />
                      <BackupAndImportCard
                        manifest={home.backupManifest}
                        verification={home.backupVerification}
                        plan={home.importPlan}
                        applyResult={home.importApplyResult}
                        onCreate={home.createBackup}
                        onVerify={home.verifyBackup}
                        onPlan={home.planImport}
                        onApply={home.applyImport}
                      />
                      <MaintenanceRestoreCard onRestore={home.restoreBackup} />
                      <PersonalTemplatesCard
                        bot={home.bot}
                        templates={customTemplates ?? []}
                        loading={templatesLoading}
                        error={templatesError}
                        soul={soulText}
                        memory={memoryText}
                        memoryLoading={templateMemoryLoading}
                        onSave={saveTemplate}
                        onDelete={deleteTemplate}
                        onRefresh={refreshTemplates}
                      />
                      <UndeliveredResultsCard results={home.undeliveredResults ?? []} />
                      <ActionsCard actions={home.actions ?? []} onRecheck={home.recheckAction} />
                      <ThreadControlCard
                        workers={home.workers ?? []}
                        workerIds={home.workerIds ?? {}}
                        control={home.threadControl}
                        initialThreadId={params.threadId}
                        botId={botId === null ? null : String(botId)}
                        onInspect={home.inspectThreadControl}
                        onTakeOver={home.takeOverThread}
                        onHandBack={home.handBackThread}
                        onStop={home.stopWorker}
                        onHandOff={home.handOffThread}
                        workerBindingId={home.workerBindingId}
                      />
                      <HomeAuthorityCard
                        mismatchText={
                          home.error !== null && isBotHomeAuthorityMismatchText(home.error)
                            ? home.error
                            : null
                        }
                        recordedHomeMachineId={
                          home.coordinatorStatus?.recordedHomeMachineId ?? null
                        }
                        environments={environments}
                        localEnvironmentId={environmentId}
                        lastRebind={home.homeAuthorityRebind}
                        onRebind={home.rebindHomeAuthority}
                      />
                      <CoordinatorDiagnosticsCard bot={home.bot} status={home.coordinatorStatus} />
                    </SheetScrollView>
                  </Sheet>
                ) : null}
              </>
            )}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
