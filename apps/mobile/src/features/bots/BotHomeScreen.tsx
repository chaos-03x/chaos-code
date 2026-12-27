import { useIsFocused, type StaticScreenProps } from "@react-navigation/native";
import {
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_MATERIALS,
  BOT_MASCOT_SHAPES,
  botMascotAvatarKey,
  brandStarCMascotAppearance,
  buildBotMascotObservedEvents,
  isBotHomeAuthorityMismatchText,
  isBotWorkerActiveRunStatus,
  isBrandStarCMascot,
  parseBotMascot,
  resolveBotMascotState,
  serializeBotMascot,
  type BotMascotActivity,
  type BotMascotAppearance,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useEffect, useMemo, useState } from "react";
import { AppState, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import { usePreparedConnection } from "../../state/session";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { ChaosBrandMascot } from "./ChaosBrandMascot";
import {
  BotMascot,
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
  type BotMemoryFileName,
} from "./botLogic";
import { ChatsSection } from "./sections/BotHomeChatsSection";
import { GroupsCard } from "./sections/BotGroupsSection";
import {
  InProgressSection,
  NewItemSheet,
  RecentReportsSection,
  WaitingSection,
} from "./sections/BotHomeItemsSection";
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
import { BotCard, type BotProfileUpdateInput } from "./sections/botSectionPrimitives";
import {
  useBotHome,
  useBotMascotTurnItemActivity,
  useBotMemory,
  useBotTemplates,
  useMobileBots,
  useResolvedBotEnvironmentId,
  type BotCallResult,
  type BotRecordView,
} from "./useMobileBots";

type BotProfileSettingsUpdateInput = BotProfileUpdateInput & {
  readonly mascot?: string | null | undefined;
};

function profileMascotShapeLabel(shape: BotMascotShapeId, gt: ReturnType<typeof useGT>): string {
  switch (shape) {
    case "cube":
      return gt`Mochi Cube`;
    case "dumpling":
      return gt`Dumpling Dome`;
    case "cloud":
      return gt`Cloud Pebble`;
    case "drop":
      return gt`Pudgy Drop`;
    case "onigiri":
      return gt`Chubby Onigiri`;
    case "bear":
      return gt`Bear-Ear Pebble`;
    case "poop":
      return gt`Swirl Poop`;
  }
}

function profileMascotGlazeLabel(glaze: BotMascotGlazeId, gt: ReturnType<typeof useGT>): string {
  switch (glaze) {
    case "ivory":
      return gt`Warm Ivory`;
    case "celadon":
      return gt`Mint Celadon`;
    case "apricot":
      return gt`Butter Apricot`;
    case "sky":
      return gt`Sky Celadon`;
    case "lavender":
      return gt`Soft Lavender`;
    case "peach":
      return gt`Peach Blush`;
    case "tangerine":
      return gt`Tangerine Glaze`;
    case "obsidian":
      return gt`Matte Obsidian`;
  }
}

function profileMascotMaterialLabel(
  material: BotMascotMaterial,
  gt: ReturnType<typeof useGT>,
): string {
  switch (material) {
    case "ceramic":
      return gt`Ceramic`;
    case "plush":
      return gt`Plush`;
  }
}

function ProfileAppearanceCard(props: {
  readonly bot: BotRecordView;
  readonly onUpdateProfile: (
    input: BotProfileSettingsUpdateInput,
  ) => Promise<BotCallResult<unknown> | null>;
}) {
  const gt = useGT();
  const [name, setName] = useState(props.bot.name);
  const [appearance, setAppearance] = useState<BotMascotAppearance>(() =>
    parseBotMascot(props.bot.mascot, String(props.bot.botId)),
  );
  const [mascotValue, setMascotValue] = useState<string | null>(() => props.bot.mascot);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isBrandStarC = isBrandStarCMascot(appearance);
  const shapePickerKind = appearance.kind === "brand" ? "ceramic" : appearance.kind;

  const selectAppearance = (next: BotMascotAppearance) => {
    setAppearance(next);
    setMascotValue(serializeBotMascot(next));
  };

  const chooseStarC = () => {
    selectAppearance(brandStarCMascotAppearance());
  };

  const chooseMaterial = (material: BotMascotMaterial) => {
    selectAppearance({ kind: material, shape: appearance.shape, glaze: appearance.glaze });
  };

  const chooseShape = (shape: BotMascotShapeId) => {
    selectAppearance({ kind: shapePickerKind, shape, glaze: appearance.glaze });
  };

  const chooseGlaze = (glaze: BotMascotGlazeId) => {
    selectAppearance({ kind: shapePickerKind, shape: appearance.shape, glaze });
  };

  const save = async () => {
    const trimmedName = name.trim();
    if (trimmedName.length === 0 || saving) return;
    setSaving(true);
    setError(null);
    const result = await props.onUpdateProfile({ name: trimmedName, mascot: mascotValue });
    setSaving(false);
    if (result === null) return;
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setName(trimmedName);
  };

  return (
    <BotCard title={gt`Profile & Appearance`}>
      <View className="flex-row items-center gap-3">
        <View className="size-14 items-center justify-center rounded-2xl border border-border-subtle bg-grouped-card">
          <BotMascot
            mascot={mascotValue}
            botId={String(props.bot.botId)}
            size={44}
            state="idle"
            badge={false}
            testID="bot-settings-mascot-preview"
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text className="text-xs text-foreground-muted">{gt`Name`}</Text>
          <AppTextInput
            accessibilityLabel={gt`Name`}
            value={name}
            onChangeText={setName}
            maxLength={64}
          />
        </View>
      </View>
      <View className="gap-2">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">{gt`Mascot`}</Text>
        <Pressable
          testID="bot-settings-mascot-star-c"
          accessibilityRole="radio"
          accessibilityLabel={gt`Chaos · Star-C`}
          accessibilityState={{ selected: isBrandStarC }}
          onPress={chooseStarC}
          className={cn(
            "min-h-11 min-w-11 flex-row items-center gap-2.5 rounded-xl border px-3 py-2 active:opacity-75",
            isBrandStarC ? "border-primary bg-subtle" : "border-border-subtle bg-card",
          )}
        >
          <ChaosBrandMascot size={28} />
          <Text
            className={cn(
              "min-w-0 flex-1 text-sm font-t3-medium",
              isBrandStarC ? "text-foreground" : "text-foreground-muted",
            )}
          >
            {gt`Chaos · Star-C`}
          </Text>
          <SymbolView
            name={isBrandStarC ? "checkmark.circle.fill" : "circle"}
            size={16}
            tintColorClassName={isBrandStarC ? "accent-primary" : "accent-icon-muted"}
          />
        </Pressable>
        <View className="flex-row gap-2">
          {BOT_MASCOT_MATERIALS.map((material) => {
            const selected = !isBrandStarC && appearance.kind === material;
            const label = profileMascotMaterialLabel(material, gt);
            return (
              <Pressable
                key={material}
                testID={`bot-settings-mascot-material-${material}`}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityState={{ selected }}
                onPress={() => chooseMaterial(material)}
                className={cn(
                  "min-h-11 min-w-11 flex-1 items-center justify-center rounded-xl border px-3 py-2 active:opacity-75",
                  selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                )}
              >
                <Text
                  className={cn(
                    "text-sm font-t3-medium",
                    selected ? "text-foreground" : "text-foreground-muted",
                  )}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View className="flex-row flex-wrap gap-2">
          {BOT_MASCOT_SHAPES.map((shape) => {
            const selected = !isBrandStarC && appearance.shape === shape.id;
            const label = profileMascotShapeLabel(shape.id, gt);
            return (
              <Pressable
                key={shape.id}
                testID={`bot-settings-mascot-shape-${shape.id}`}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityState={{ selected }}
                onPress={() => chooseShape(shape.id)}
                className={cn(
                  "min-h-11 min-w-11 flex-1 basis-[30%] flex-row items-center justify-center gap-1.5 rounded-xl border px-1.5 py-1 active:opacity-75",
                  selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                )}
              >
                <BotMascot
                  appearance={{
                    kind: shapePickerKind,
                    shape: shape.id,
                    glaze: appearance.glaze,
                  }}
                  size={24}
                  state="idle"
                  badge={false}
                />
                <Text
                  numberOfLines={1}
                  className={cn(
                    "min-w-0 text-[10px] font-t3-medium",
                    selected ? "text-foreground" : "text-foreground-muted",
                  )}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View className="flex-row flex-wrap gap-2">
          {BOT_MASCOT_GLAZES.map((glaze) => {
            const selected = !isBrandStarC && appearance.glaze === glaze.id;
            const label = profileMascotGlazeLabel(glaze.id, gt);
            return (
              <Pressable
                key={glaze.id}
                testID={`bot-settings-mascot-glaze-${glaze.id}`}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityState={{ selected }}
                onPress={() => chooseGlaze(glaze.id)}
                className={cn(
                  "min-h-11 min-w-11 flex-1 basis-[22%] flex-row items-center justify-center gap-1.5 rounded-xl border px-1.5 py-1.5 active:opacity-75",
                  selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                )}
              >
                <View
                  className="size-3.5 rounded-full border border-border-subtle"
                  style={{ backgroundColor: glaze.hex }}
                />
                <Text
                  numberOfLines={1}
                  className={cn(
                    "min-w-0 flex-1 text-[10px] font-t3-medium",
                    selected ? "text-foreground" : "text-foreground-muted",
                  )}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <Button
        label={saving ? gt`Saving…` : gt`Save`}
        tone="primary"
        loading={saving}
        disabled={saving || name.trim().length === 0}
        onPress={() => {
          void save();
        }}
      />
    </BotCard>
  );
}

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
  const environmentId = useResolvedBotEnvironmentId(params.environmentId);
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

  const updateBotProfile = async (input: BotProfileSettingsUpdateInput) => {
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
  const hasActiveSections =
    (home.now?.needs?.length ?? 0) > 0 ||
    (home.now?.passiveWaits?.length ?? 0) > 0 ||
    activeWorkerCount > 0 ||
    activeItemCount > 0 ||
    coordinatorRecentReports.length > 0 ||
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
    <BotMascotCoordinatorContext.Provider value={coordinatorLookup}>
      <BotMascotTransferHost
        enabled={!settingsOpen}
        snapshot={coordinatorSnapshot}
        reducedMotion={reducedMotion}
        environmentId={coordinatorEnvironmentId}
        resetKey={coordinatorHydrateKey}
        style={{ flex: 1 }}
      >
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
            onScrollBeginDrag={() => notifyBotMascotScrollActivity()}
            onMomentumScrollBegin={() => notifyBotMascotScrollActivity()}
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
                      <Sheet
                        title={gt`Settings & Diagnostics`}
                        onClose={() => setSettingsOpen(false)}
                      >
                        <SheetScrollView
                          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 20 }}
                          onScrollBeginDrag={() => notifyBotMascotScrollActivity()}
                          onMomentumScrollBegin={() => notifyBotMascotScrollActivity()}
                        >
                          <ProfileAppearanceCard
                            key={String(home.bot.botId)}
                            bot={home.bot}
                            onUpdateProfile={updateBotProfile}
                          />
                          <MemoryCard
                            path={memoryPath}
                            onPathChange={setMemoryPath}
                            memory={memory}
                          />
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
                          <ActionsCard
                            actions={home.actions ?? []}
                            onRecheck={home.recheckAction}
                          />
                          <ThreadControlCard
                            workers={home.workers ?? []}
                            workerIds={home.workerIds ?? {}}
                            control={home.threadControl}
                            initialThreadId={params.threadId}
                            botId={botId === null ? null : String(botId)}
                            mascot={home.bot.mascot ?? null}
                            mainBotState={coordinatorMainState}
                            mainBotActivity={coordinatorMainActivity}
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
                          <CoordinatorDiagnosticsCard
                            bot={home.bot}
                            status={home.coordinatorStatus}
                          />
                        </SheetScrollView>
                      </Sheet>
                    ) : null}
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
