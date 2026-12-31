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
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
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
import { SuggestionsSection } from "./sections/BotSuggestionsSection";
import { useBotFocusAndForeground } from "./useBotFocusAndForeground";
import {
  openBotReassignTargetChats,
  useBotHome,
  useBotMascotTurnItemActivity,
  useMobileBots,
  useResolvedBotEnvironmentId,
  type BotChatView,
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
    <ListSection title={gt`Work`} separated>
      <ListRowLayout label={gt`No active work.`} />
      <ListActionRow icon="plus" label={gt`Add work item`} onPress={props.onAddItem} />
    </ListSection>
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
  const botList = useMobileBots(environmentId, active);
  const [newItemOpen, setNewItemOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [reassignTargetChats, setReassignTargetChats] = useState<
    Readonly<Record<string, ReadonlyArray<BotChatView>>>
  >({});

  const sameHomeActiveBots = (botList?.bots ?? []).filter((bot) => bot.status === "active");
  const loadReassignTargetChats = async (targetBotId: string) => {
    if (home.loadReassignTargetChats === undefined) return null;
    const result = await home.loadReassignTargetChats(targetBotId);
    if (result !== null && result.ok) {
      setReassignTargetChats((current) => ({
        ...current,
        [targetBotId]: openBotReassignTargetChats(result.value.chats),
      }));
    }
    return result;
  };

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

  const toggleStatus = async () => {
    if (home.bot === null || actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    const result = await home.setBotStatus(home.bot.status === "active" ? "paused" : "active");
    setActionBusy(false);
    if (result !== null && !result.ok) setActionError(result.error.message);
  };

  const resetHomeChat = () => {
    if (home.bot === null || actionBusy) return;
    Dialog.confirm({
      title: gt`Reset home chat?`,
      message: gt`The current home chat is archived and a fresh home chat opens.`,
      confirmText: gt`Reset`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setActionBusy(true);
          setActionError(null);
          const result = await home.resetHomeChat();
          setActionBusy(false);
          if (result !== null && !result.ok) setActionError(result.error.message);
        })();
      },
    });
  };

  const duplicateBot = () => {
    const bot = home.bot;
    if (bot === null || actionBusy) return;
    Dialog.confirm({
      title: gt`Duplicate bot?`,
      message: gt`Create a copy of ${{ name: bot.name }} without its memory.`,
      confirmText: gt`Duplicate`,
      onConfirm: () => {
        void (async () => {
          setActionBusy(true);
          setActionError(null);
          const result = await home.copyBot({ name: `${bot.name} copy`, includeMemory: false });
          setActionBusy(false);
          if (result === null) return;
          if (!result.ok) {
            setActionError(result.error.message);
            return;
          }
          navigation.navigate("BotHome", {
            botId: String(result.value.bot.botId),
            ...(params.environmentId === null
              ? {}
              : { environmentId: String(params.environmentId) }),
          });
        })();
      },
    });
  };

  const deleteBot = () => {
    const bot = home.bot;
    if (bot === null || actionBusy) return;
    Dialog.confirm({
      title: gt`Delete bot?`,
      message: gt`Delete ${{ name: bot.name }}? This removes its home chat, items, memory and worker bindings.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setActionBusy(true);
          setActionError(null);
          const result = await home.deleteBot();
          setActionBusy(false);
          if (result === null) return;
          if (!result.ok) {
            setActionError(result.error.message);
            return;
          }
          navigation.goBack();
        })();
      },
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
    onOpenHomeChat: home.openHomeChat,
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
      bots: sameHomeActiveBots,
      currentBotId,
      currentBotName: home.bot?.name ?? null,
      targetChats: reassignTargetChats,
      onLoadTargetChats: loadReassignTargetChats,
      onOpenWorker: (worker: (typeof home.workers)[number]) =>
        openThread({
          environmentId: String(worker.environmentId),
          threadId: String(worker.threadId),
        }),
      onStopWorker: home.stopWorker,
      onAddItem: () => setNewItemOpen(true),
      onUpdateItem: home.updateItem,
      onComment: home.addItemComment,
      onGetItem: home.getItem,
      onReassignItem: home.reassignItem,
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
  const bot = home.bot;
  const botMenuItems = [
    {
      id: "refresh",
      title: gt`Refresh`,
      icon: "arrow.clockwise",
      disabled: home.loading,
      onPress: home.refresh,
    },
    {
      id: "status",
      title: bot?.status === "active" ? gt`Pause` : gt`Resume`,
      icon: bot?.status === "active" ? "pause.fill" : "play.fill",
      disabled: actionBusy || bot === null || bot.status === "archived",
      onPress: () => void toggleStatus(),
    },
    {
      id: "reset-home",
      title: gt`Reset home chat`,
      icon: "arrow.clockwise",
      disabled: actionBusy || bot === null,
      onPress: resetHomeChat,
    },
    {
      id: "duplicate",
      title: gt`Duplicate`,
      icon: "square.on.square",
      disabled: actionBusy || bot === null,
      onPress: duplicateBot,
    },
    {
      id: "delete",
      title: gt`Delete`,
      icon: "trash",
      destructive: true,
      disabled: actionBusy || bot === null,
      onPress: deleteBot,
    },
  ];
  const shownError = actionError ?? home.error;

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
          title={bot?.name ?? gt`Bot`}
          actions={[
            {
              accessibilityLabel: gt`Bot settings`,
              icon: "gearshape",
              disabled: params.botId === null,
              onPress: openSettings,
            },
          ]}
          menus={[
            {
              title: gt`More actions`,
              icon: "ellipsis",
              items: botMenuItems,
            },
          ]}
        >
          <ScreenScrollView
            contentInsetAdjustmentBehavior="automatic"
            showsVerticalScrollIndicator={false}
            className="flex-1"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-4 px-4 pt-3"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 40 }}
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
                {shownError !== null ? <Notice tone="danger" message={shownError} /> : null}
                {home.loading && bot === null ? (
                  <View className="items-center py-8">
                    <AppActivityIndicator colorClassName="accent-icon-muted" />
                  </View>
                ) : bot === null ? (
                  <EmptyState
                    title={gt`Could not load this bot`}
                    detail={gt`Refresh to try again.`}
                    actionLabel={gt`Retry`}
                    onAction={home.refresh}
                  />
                ) : (
                  <>
                    <TopSummaryCard {...sections.overview} bot={bot} />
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
                          mascot={bot.mascot ?? null}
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

                    <ListSection title={gt`Manage`} separated>
                      <ListRow
                        icon="link"
                        label={gt`Connectors`}
                        description={
                          (home.connectorAccounts ?? []).length > 0
                            ? gt`${{ count: String((home.connectorAccounts ?? []).length) }} connected`
                            : gt`Connect chat apps and services`
                        }
                        onPress={() => openSection("connectors")}
                      />
                    </ListSection>
                    <NewItemSheet
                      open={newItemOpen}
                      onClose={() => setNewItemOpen(false)}
                      onCreateItem={home.createItem}
                    />
                  </>
                )}
              </>
            )}
          </ScreenScrollView>
        </SettingsScreen>
      </BotMascotTransferHost>
    </BotMascotCoordinatorContext.Provider>
  );
}
