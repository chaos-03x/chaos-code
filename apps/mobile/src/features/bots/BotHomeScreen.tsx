import { useIsFocused, type StaticScreenProps } from "@react-navigation/native";
import { isBotHomeAuthorityMismatchText } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { usePreparedConnection } from "../../state/session";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import {
  normalizeBotHomeRouteParams,
  resolveBotEnvironmentId,
  type BotMemoryFileName,
} from "./botLogic";
import { HomeChatCard, SideChatsCard } from "./sections/BotHomeChatsSection";
import { GroupsCard } from "./sections/BotGroupsSection";
import { InProgressSection, WaitingSection } from "./sections/BotHomeItemsSection";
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

  const soulText = soulMemory.draft;
  const memoryText = memoryMemory.draft;
  const templateMemoryLoading = soulMemory.loading || memoryMemory.loading;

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
      workerBindingId: home.workerBindingId,
      onOpenWorker: (worker: (typeof home.workers)[number]) =>
        openThread({
          environmentId: String(worker.environmentId),
          threadId: String(worker.threadId),
        }),
      onTakeOver: home.takeOverThread,
      onHandBack: home.handBackThread,
      onCreateItem: home.createItem,
      onUpdateItem: home.updateItem,
      onComment: home.addItemComment,
    },
    chats: {
      homeChat: home.homeChat,
      homeHistory: home.chatHistoryChatId === home.homeChat?.chatId ? (home.chatHistory ?? []) : [],
      historyLoading: home.chatHistoryLoading,
      historyError: home.chatHistoryError,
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
        contentContainerClassName="gap-5 px-5 pt-4"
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
                <TopSummaryCard {...sections.overview} bot={home.bot} />
                <NeedsYouSection {...sections.needs} />

                {sections.suggestions.suggestions.length > 0 ? (
                  <SuggestionsSection {...sections.suggestions} />
                ) : null}

                <InProgressSection {...sections.items} />
                <WaitingSection now={home.now} />

                <View className="gap-3">
                  <View className="gap-0.5 px-1">
                    <Text className="text-base font-t3-bold text-foreground">
                      {gt`Chats & Groups`}
                    </Text>
                  </View>
                  <HomeChatCard
                    chat={sections.chats.homeChat}
                    onOpen={sections.chats.onOpenHomeChat}
                    onReset={sections.chats.onResetHomeChat}
                    history={sections.chats.homeHistory}
                    historyLoading={sections.chats.historyLoading}
                    historyError={sections.chats.historyError}
                    onLoadHistory={sections.chats.onLoadHistory}
                  />
                  <SideChatsCard
                    chats={sections.chats.sideChats}
                    onOpen={sections.chats.onOpenSideChat}
                    onClose={sections.chats.onCloseSideChat}
                    onEnsureReady={sections.chats.onEnsureReady}
                  />
                  <GroupsCard {...sections.groups} />
                </View>

                <View className="overflow-hidden rounded-[18px] border border-border bg-card">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Settings & Diagnostics`}
                    accessibilityState={{ expanded: settingsOpen }}
                    onPress={() => setSettingsOpen((open) => !open)}
                    className="min-h-12 flex-row items-center justify-between gap-3 px-4 py-3 active:opacity-70"
                  >
                    <Text className="font-t3-medium text-foreground">
                      {gt`Settings & Diagnostics`}
                    </Text>
                    <SymbolView
                      name={settingsOpen ? "chevron.up" : "chevron.down"}
                      size={14}
                      tintColorClassName="accent-chevron"
                      type="monochrome"
                    />
                  </Pressable>
                  {settingsOpen ? (
                    <View className="gap-5 border-t border-border-subtle p-4">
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
                    </View>
                  ) : null}
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
