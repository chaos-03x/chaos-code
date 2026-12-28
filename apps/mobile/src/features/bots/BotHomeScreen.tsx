import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  botMascotAvatarKey,
  buildBotMascotObservedEvents,
  isBotWorkerActiveRunStatus,
  resolveBotMascotState,
  type BotMascotActivity,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import {
  BotMascotCoordinatorContext,
  BotMascotTransferHost,
  botMascotStateFromWorker,
  notifyBotMascotScrollActivity,
  useBotMascotEventCoordinator,
  useBotMascotReducedMotion,
} from "./BotMascot";
import {
  activeBotWorkers,
  botChatThreadState,
  botMascotRecentReportWorkers,
  botMascotWorkerActionCorrelation,
  botMascotWorkerAvatarId,
  botWorkerKey,
  normalizeBotHomeRouteParams,
  resolveBotReconfirmTargetEnvironmentId,
  type BotSectionKey,
} from "./botLogic";
import { ChatsSection, HomeChatCard } from "./sections/BotHomeChatsSection";
import {
  InProgressSection,
  NewItemSheet,
  RecentReportsSection,
  WaitingSection,
} from "./sections/BotHomeItemsSection";
import { NeedsYouSection, TopSummaryCard } from "./sections/BotHomeOverviewSection";
import { OrcaSection } from "./sections/botSectionPrimitives";
import { SuggestionsSection } from "./sections/BotSuggestionsSection";
import { useBotFocusAndForeground } from "./useBotFocusAndForeground";
import {
  useBotHome,
  useBotMascotTurnItemActivity,
  useResolvedBotEnvironmentId,
  type BotGroupView,
} from "./useMobileBots";

export type BotHomeScreenParams = {
  readonly botId: string;
  readonly environmentId?: string;
  readonly threadId?: string;
};

const BOT_GROUP_LOCAL_MACHINE_ID = "local";

function roomIsForCurrentBot(
  group: BotGroupView,
  botId: string,
  currentMachineId: string | null,
  localEnvironmentId: string | null,
): boolean {
  if (Array.isArray(group.members)) {
    return group.members.some((member) => {
      if (!member.active || String(member.botId) !== botId) return false;
      if (currentMachineId === null) return true;
      const memberMachineId =
        member.machineId === BOT_GROUP_LOCAL_MACHINE_ID ? localEnvironmentId : member.machineId;
      return memberMachineId === currentMachineId;
    });
  }
  if (Array.isArray(group.memberBotIds)) {
    return group.memberBotIds.some((memberBotId) => String(memberBotId) === botId);
  }
  return true;
}

function WorkSection(props: { readonly onAddItem: () => void }) {
  const gt = useGT();
  return (
    <OrcaSection title={gt`Work`}>
      <View className="gap-2 rounded-[18px] border border-border bg-card px-4 py-3">
        <Text className="text-sm text-foreground-muted">{gt`No active work.`}</Text>
        <Button label={gt`Add work item`} icon="plus" tone="secondary" onPress={props.onAddItem} />
      </View>
    </OrcaSection>
  );
}

export function BotHomeScreen({ route }: StaticScreenProps<BotHomeScreenParams>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const openThread = useOpenThread();
  const params = normalizeBotHomeRouteParams(route.params);
  const environments = useWorkspaceEnvironments();
  const environmentId = useResolvedBotEnvironmentId(params.environmentId);
  const botId = params.botId;
  const active = useBotFocusAndForeground();
  const home = useBotHome(environmentId, botId, active);
  const [newItemOpen, setNewItemOpen] = useState(false);

  const openSettings = () => {
    if (params.botId === null) return;
    navigation.navigate("BotSettings", {
      botId: String(params.botId),
      ...(params.environmentId === null ? {} : { environmentId: String(params.environmentId) }),
    });
  };

  const openSection = (section: BotSectionKey, groupId?: string) => {
    if (params.botId === null) return;
    navigation.navigate("BotSection", {
      botId: String(params.botId),
      ...(params.environmentId === null ? {} : { environmentId: String(params.environmentId) }),
      section,
      ...(groupId === undefined ? {} : { groupId }),
    });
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

  const localEnvironmentId = environmentId === null ? null : String(environmentId);
  const activeMachineId =
    resolveBotReconfirmTargetEnvironmentId({
      activeMachineId: home.coordinatorStatus?.activeMachineId ?? home.bot?.defaultMachine,
      localEnvironmentId,
    }) ?? "";
  const reducedMotion = useBotMascotReducedMotion();
  const coordinatorWorkers = home.workers ?? [];
  const coordinatorWorkerEntries = coordinatorWorkers.map((worker) => {
    const key = botWorkerKey(String(worker.environmentId), String(worker.threadId));
    const workerId = home.workerIds?.[key] ?? null;
    const avatarId = botMascotWorkerAvatarId(
      String(worker.environmentId),
      String(worker.threadId),
      workerId,
    );
    return { worker, key, workerId, avatarId };
  });
  const coordinatorActions = home.actions ?? [];
  const coordinatorActionCorrelation = botMascotWorkerActionCorrelation(coordinatorActions);
  const coordinatorRecentReports = botMascotRecentReportWorkers(
    coordinatorWorkers,
    home.workerIds ?? {},
    coordinatorActions,
  );
  const coordinatorEnvironmentId = localEnvironmentId;
  const coordinatorBotId = home.bot === null ? null : String(home.bot.botId);
  const mainThreadEnvironmentId =
    home.homeChat?.environmentId == null ? localEnvironmentId : String(home.homeChat.environmentId);
  const mainThreadId =
    home.homeChat?.threadId == null
      ? params.threadId === null
        ? null
        : String(params.threadId)
      : String(home.homeChat.threadId);
  const homeChatSection = {
    homeChat: home.homeChat,
    homeHistory: home.chatHistoryChatId === home.homeChat?.chatId ? (home.chatHistory ?? []) : [],
    historyLoading: home.chatHistoryLoading === true,
    historyError: home.chatHistoryError ?? null,
    onLoadHistory: home.loadChatHistory,
    onOpenHomeChat: home.openHomeChat,
    onResetHomeChat: home.resetHomeChat,
  };
  const mainTurnActivity = useBotMascotTurnItemActivity({
    environmentId: mainThreadEnvironmentId,
    threadId: mainThreadId,
  });
  const runningWorkers = coordinatorWorkers.filter(
    (worker) => worker.controlState === "bot_managed" && worker.status === "running",
  );
  const waitingWorkers = coordinatorWorkers.filter(
    (worker) => worker.controlState === "bot_managed" && worker.status === "waiting",
  );
  const failedWorkers = coordinatorWorkers.filter(
    (worker) => worker.controlState === "bot_managed" && worker.status === "failed",
  );
  const coordinatorMainState: BotMascotState =
    home.bot === null
      ? "idle"
      : resolveBotMascotState({
          paused: home.bot.status !== "active",
          failed: failedWorkers.length > 0,
          needsYou: home.needsYou > 0,
          working: (home.now?.working ?? 0) > 0 || runningWorkers.length > 0,
          waiting: waitingWorkers.length > 0,
        });
  const coordinatorMainActivity: BotMascotActivity =
    coordinatorMainState !== "working"
      ? "focus"
      : mainTurnActivity !== "focus"
        ? mainTurnActivity
        : runningWorkers.length > 0
          ? "dispatching"
          : "focus";
  const coordinatorEvents =
    coordinatorEnvironmentId === null || coordinatorBotId === null
      ? []
      : buildBotMascotObservedEvents({
          environmentId: coordinatorEnvironmentId,
          botId: coordinatorBotId,
          botStatus: home.bot?.status ?? null,
          workers: coordinatorWorkerEntries.map(({ worker, workerId, avatarId }) => {
            const correlation =
              workerId === null ? undefined : coordinatorActionCorrelation.get(workerId);
            return {
              avatarId,
              workerId,
              botId: coordinatorBotId,
              environmentId: String(worker.environmentId),
              threadId: String(worker.threadId),
              itemId: correlation?.itemId ?? null,
              delegationId: correlation?.delegationId ?? null,
              dispatchRefId: correlation?.dispatchRefId ?? null,
              controlState: worker.controlState,
              status: worker.status,
              runStatus: worker.status,
              latestRunId: worker.latestRunId,
            };
          }),
          actions: coordinatorActions,
          items: (home.items ?? []).map((item) => ({
            id: item.itemId,
            status: item.status,
            updatedAt: item.updatedAt,
            closedAt: item.closedAt,
          })),
          waits: (home.waits ?? []).map((wait) => ({
            waitId: wait.waitId,
            status: wait.status,
          })),
          workerIdByThreadKey: home.workerIds ?? {},
        });
  const recentReportKeys = new Set(coordinatorRecentReports.map((entry) => entry.key));
  const coordinatorVisibleAvatars =
    coordinatorEnvironmentId === null || coordinatorBotId === null
      ? []
      : [
          botMascotAvatarKey(coordinatorEnvironmentId, coordinatorBotId),
          ...coordinatorWorkerEntries
            .filter(
              ({ worker, key }) =>
                isBotWorkerActiveRunStatus(worker.status) || recentReportKeys.has(key),
            )
            .map(({ avatarId }) => botMascotAvatarKey(coordinatorEnvironmentId, avatarId)),
        ];
  const coordinatorBots = [
    ...(coordinatorEnvironmentId === null || coordinatorBotId === null
      ? []
      : [
          {
            environmentId: coordinatorEnvironmentId,
            botId: coordinatorBotId,
            state: coordinatorMainState,
            activity: coordinatorMainActivity,
          },
        ]),
    ...coordinatorWorkerEntries.map(({ worker, avatarId }) => ({
      environmentId: coordinatorEnvironmentId ?? "",
      botId: avatarId,
      state: botMascotStateFromWorker(worker),
      activity: "focus" as const,
    })),
  ];
  const coordinatorHydrateKey = `${coordinatorEnvironmentId ?? ""}|${coordinatorBotId ?? ""}|${activeMachineId}|workspace`;
  const coordinatorSnapshot = useBotMascotEventCoordinator({
    enabled: coordinatorEnvironmentId !== null && coordinatorBotId !== null,
    environmentId: coordinatorEnvironmentId,
    hydrateKey: coordinatorHydrateKey,
    bots: coordinatorBots,
    visibleAvatars: coordinatorVisibleAvatars,
    events: coordinatorEvents,
    reducedMotion,
  });
  const coordinatorLookup = useMemo(
    () => ({
      environmentId: coordinatorEnvironmentId,
      snapshot: coordinatorSnapshot,
      hydrateKey: coordinatorHydrateKey,
      reducedMotion,
    }),
    [coordinatorEnvironmentId, coordinatorHydrateKey, coordinatorSnapshot, reducedMotion],
  );
  const activeWorkerCount = activeBotWorkers(home.workers ?? []).length;
  const activeItemCount = (home.items ?? []).filter(
    (item) => item.status !== "done" && item.status !== "canceled",
  ).length;
  const currentBotId = home.bot === null ? null : String(home.bot.botId);
  const currentBotMachineId = activeMachineId.length > 0 ? activeMachineId : localEnvironmentId;
  const homeRoomGroups =
    currentBotId === null
      ? []
      : (home.groups ?? []).filter((group) =>
          roomIsForCurrentBot(group, currentBotId, currentBotMachineId, localEnvironmentId),
        );
  const hasActiveSections =
    (home.now?.needs?.length ?? 0) > 0 ||
    (home.now?.passiveWaits?.length ?? 0) > 0 ||
    activeWorkerCount > 0 ||
    activeItemCount > 0 ||
    coordinatorRecentReports.length > 0 ||
    (home.suggestions?.length ?? 0) > 0;

  const sections = {
    overview: {
      bot: home.bot,
      needsYou: home.needsYou,
      working: home.now?.working ?? 0,
      environments,
      coordinator: home.coordinatorStatus,
      workers: home.workers ?? [],
      localEnvironmentId: environmentId,
      mainThread: {
        environmentId: mainThreadEnvironmentId,
        threadId: mainThreadId,
      },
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
      mascot: home.bot?.mascot ?? null,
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
      sideChats: home.sideChats ?? [],
      onOpenSideChat: home.openSideChat,
      onCloseSideChat: home.closeSideChat,
      onEnsureReady: home.ensureChatReady,
      rooms: {
        groups: homeRoomGroups,
        onOpenRoom: (groupId: string) =>
          navigation.navigate("BotGroupRoom", {
            environmentId:
              localEnvironmentId ??
              (params.environmentId === null ? "" : String(params.environmentId)),
            groupId,
          }),
      },
    },
  };

  return (
    <BotMascotCoordinatorContext.Provider value={coordinatorLookup}>
      <BotMascotTransferHost
        enabled
        snapshot={coordinatorSnapshot}
        reducedMotion={reducedMotion}
        environmentId={coordinatorEnvironmentId}
        resetKey={coordinatorHydrateKey}
        style={{ flex: 1 }}
      >
        <SettingsScreen
          title={gt`Bot`}
          refresh={{
            accessibilityLabel: gt`Refresh bot`,
            onPress: home.refresh,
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
            onScrollBeginDrag={() => notifyBotMascotScrollActivity()}
            onMomentumScrollBegin={() => notifyBotMascotScrollActivity()}
          >
            {botId === null ? (
              <EmptyState
                title={gt`Bot not found`}
                detail={gt`This route is missing a bot ID. Open a bot from the bots list on Home.`}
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
                    <HomeChatCard {...homeChatSection} />
                    {hasActiveSections ? (
                      <>
                        <NeedsYouSection {...sections.needs} />

                        {sections.suggestions.suggestions.length > 0 ? (
                          <SuggestionsSection {...sections.suggestions} />
                        ) : null}

                        <InProgressSection {...sections.items} />
                        {activeWorkerCount === 0 && activeItemCount === 0 ? (
                          <WorkSection onAddItem={() => setNewItemOpen(true)} />
                        ) : null}
                        <RecentReportsSection
                          workers={coordinatorWorkers}
                          workerIds={home.workerIds ?? {}}
                          actions={coordinatorActions}
                          mascot={home.bot.mascot ?? null}
                          environments={environments}
                          activeMachineId={activeMachineId}
                          onOpenWorker={sections.items.onOpenWorker}
                        />
                        <WaitingSection now={home.now} />
                      </>
                    ) : (
                      <WorkSection onAddItem={() => setNewItemOpen(true)} />
                    )}

                    <ChatsSection {...sections.chats} />

                    <View className="gap-2 pt-1">
                      <Text className="px-1 text-xs font-t3-bold uppercase text-foreground-muted">
                        {gt`Manage`}
                      </Text>
                      <View className="overflow-hidden rounded-[18px] border border-border bg-card">
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Connectors`}
                          onPress={() => openSection("connectors")}
                          className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:opacity-70"
                        >
                          <View className="size-7 items-center justify-center rounded-lg bg-subtle">
                            <SymbolView
                              name="link"
                              size={16}
                              tintColorClassName="accent-icon-muted"
                              type="monochrome"
                            />
                          </View>
                          <View className="min-w-0 flex-1 gap-0.5">
                            <Text className="text-sm font-t3-medium text-foreground">
                              {gt`Connectors`}
                            </Text>
                            <Text numberOfLines={2} className="text-xs text-foreground-muted">
                              {(home.connectorAccounts ?? []).length > 0
                                ? gt`${{ count: String((home.connectorAccounts ?? []).length) }} connected`
                                : gt`Connect chat apps and services`}
                            </Text>
                          </View>
                          <SymbolView
                            name="chevron.right"
                            size={13}
                            tintColorClassName="accent-chevron"
                            type="monochrome"
                          />
                        </Pressable>
                        <View className="border-t border-border-subtle" />
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Bot settings`}
                          onPress={openSettings}
                          className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:opacity-70"
                        >
                          <View className="size-7 items-center justify-center rounded-lg bg-subtle">
                            <SymbolView
                              name="gearshape"
                              size={16}
                              tintColorClassName="accent-icon-muted"
                              type="monochrome"
                            />
                          </View>
                          <View className="min-w-0 flex-1 gap-0.5">
                            <Text className="text-sm font-t3-medium text-foreground">
                              {gt`Bot settings`}
                            </Text>
                            <Text numberOfLines={2} className="text-xs text-foreground-muted">
                              {gt`Profile, memory, automations, backup and diagnostics`}
                            </Text>
                          </View>
                          <SymbolView
                            name="chevron.right"
                            size={13}
                            tintColorClassName="accent-chevron"
                            type="monochrome"
                          />
                        </Pressable>
                      </View>
                    </View>
                    <NewItemSheet
                      open={newItemOpen}
                      onClose={() => setNewItemOpen(false)}
                      onCreateItem={home.createItem}
                    />
                  </>
                )}
              </>
            )}
          </ScrollView>
        </SettingsScreen>
      </BotMascotTransferHost>
    </BotMascotCoordinatorContext.Provider>
  );
}
