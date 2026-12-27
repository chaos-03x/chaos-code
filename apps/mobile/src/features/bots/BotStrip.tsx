import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Pressable, ScrollView, View } from "react-native";
import { resolveBotMascotState, type AggregatedBotEntry } from "@t3tools/client-runtime/bots";
import type { BotSummary } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { botHomeRouteTarget } from "./botLogic";
import { BotMascot, useBotMascotLive } from "./BotMascot";
import { ChaosBrandMascot } from "./ChaosBrandMascot";
import {
  resolveBotHomeThreadTarget,
  useBotMascotTurnItemActivity,
  useMobileAggregatedBots,
} from "./useMobileBots";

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

function NeedsYouBadge(props: { readonly count: number }) {
  const gt = useGT();
  if (props.count <= 0) return null;
  return (
    <View
      accessibilityLabel={gt`${{ count: String(props.count) }} need you`}
      className="min-w-5 items-center justify-center rounded-full border border-warning-border bg-warning px-1.5 py-0.5"
    >
      <Text className="text-[11px] font-t3-bold text-warning-foreground">{props.count}</Text>
    </View>
  );
}

function FolderPill(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className={cn(
        "min-h-11 items-center justify-center rounded-full px-3.5 active:opacity-75",
        props.selected ? "bg-primary" : "bg-subtle",
      )}
    >
      <Text
        className={cn(
          "text-sm font-t3-medium",
          props.selected ? "text-primary-foreground" : "text-foreground-muted",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function BotChip(props: {
  readonly bot: BotSummary;
  readonly environmentId: string;
  readonly machineLabel: string | null;
  readonly opening: boolean;
  readonly onPress: () => void;
  readonly onOpenInfo: () => void;
}) {
  const gt = useGT();
  const [pressed, setPressed] = useState(false);
  const mutedState = props.bot.status !== "active";
  const state = resolveBotMascotState({
    paused: mutedState,
    needsYou: props.bot.needsYou > 0,
    working: props.bot.working > 0,
  });
  const preciseActivity = useBotMascotTurnItemActivity({
    environmentId: props.environmentId,
    threadId: null,
  });
  const activity =
    state !== "working"
      ? "focus"
      : preciseActivity !== "focus"
        ? preciseActivity
        : props.bot.working > 0
          ? "dispatching"
          : "focus";
  const live = useBotMascotLive({
    environmentId: props.environmentId,
    coordinatorId: `strip:${String(props.bot.id)}`,
    botId: String(props.bot.id),
    state,
    activity,
  });
  const label =
    props.bot.needsYou > 0
      ? gt`${{ name: props.bot.name }}, ${{ count: String(props.bot.needsYou) }} need you`
      : props.bot.name;
  const statusLabel =
    props.bot.status === "paused"
      ? gt`Paused`
      : props.bot.working > 0
        ? gt`Working`
        : props.bot.pinned === true
          ? gt`Pinned`
          : gt`Bot`;
  return (
    <View className="flex-row items-center rounded-2xl border border-border bg-card pr-1 active:opacity-80">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ busy: props.opening }}
        disabled={props.opening}
        onPress={props.onPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        className="min-h-11 max-w-[200px] flex-row items-center gap-2 py-1 pl-2 pr-2 active:opacity-70"
      >
        <View className="size-11 items-center justify-center">
          {props.opening ? (
            <AppActivityIndicator colorClassName="accent-icon" />
          ) : (
            <BotMascot
              botId={String(props.bot.id)}
              mascot={props.bot.mascot ?? null}
              state={live.state}
              activity={live.activity}
              allowBlush={live.celebration !== null}
              pressed={pressed}
              size={36}
              badge
              testID={`bot-strip-mascot-${String(props.bot.id)}`}
            />
          )}
        </View>
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="font-t3-medium text-foreground">
            {props.bot.name}
          </Text>
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {statusLabel}
          </Text>
          {props.machineLabel !== null && props.machineLabel.length > 0 ? (
            <Text numberOfLines={1} className="text-[10px] text-foreground-muted">
              {props.machineLabel}
            </Text>
          ) : null}
        </View>
        <NeedsYouBadge count={props.bot.needsYou} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Bot info and settings for ${{ name: props.bot.name }}`}
        hitSlop={8}
        onPress={props.onOpenInfo}
        className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
      >
        <SymbolView name="info.circle" size={16} tintColorClassName="accent-icon-muted" />
      </Pressable>
    </View>
  );
}

export function BotStrip(props: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const navigation = useNavigation();
  const openThread = useOpenThread();
  const active = useFocusAndForeground();
  const {
    supported,
    entries,
    folders,
    loading,
    error,
    disabled,
    defaultCreateEnvironmentId,
    refresh,
  } = useMobileAggregatedBots(props.environmentId, active);
  const [openingBotKey, setOpeningBotKey] = useState<string | null>(null);
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  if (!supported) return null;
  const activeFolderFilter =
    folderFilter !== null && folders.some((folder) => folder.folderId === folderFilter)
      ? folderFilter
      : null;
  const visibleEntries =
    activeFolderFilter === null
      ? entries
      : entries.filter((entry) => (entry.bot.folderId ?? null) === activeFolderFilter);
  const distinctMachineCount = new Set(entries.map((entry) => String(entry.environmentId))).size;
  const showMachineLabel = distinctMachineCount > 1;

  const openCreate = () => {
    if (defaultCreateEnvironmentId === null) return;
    navigation.navigate("BotCreate", { environmentId: String(defaultCreateEnvironmentId) });
  };

  const openBotHome = (entry: AggregatedBotEntry) => {
    const target = botHomeRouteTarget(entry.bot.id, entry.environmentId);
    if (target !== null) navigation.navigate("BotHome", target);
  };

  const openBot = async (entry: AggregatedBotEntry) => {
    const botKey = `${String(entry.environmentId)}:${String(entry.bot.id)}`;
    setOpeningBotKey(botKey);
    const result = await resolveBotHomeThreadTarget(entry.environmentId, entry.bot.id);
    setOpeningBotKey((current) => (current === botKey ? null : current));
    // A null result means a newer tap superseded this read; that tap owns navigation.
    if (result === null) return;
    if (result.ok && result.value !== null) {
      openThread({
        environmentId: String(result.value.environmentId),
        threadId: String(result.value.threadId),
      });
      return;
    }
    // The Home chat is not bound yet, so the BotHome screen finishes preparing it.
    openBotHome(entry);
  };

  return (
    <View className="gap-2 px-5 pb-2 pt-1">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-sm font-t3-bold uppercase text-foreground-muted">{gt`Bots`}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`New bot`}
          hitSlop={8}
          onPress={openCreate}
          className="min-h-11 min-w-11 flex-row items-center justify-center rounded-full bg-subtle px-2 active:opacity-70"
        >
          <SymbolView name="plus" size={15} tintColorClassName="accent-icon" />
        </Pressable>
      </View>

      {disabled ? (
        <View className="flex-row items-center gap-1.5 self-start rounded-full bg-subtle px-2.5 py-1">
          <SymbolView name="info.circle" size={12} tintColorClassName="accent-icon-muted" />
          <Text className="text-xs text-foreground-muted">{gt`Bots disabled on this server`}</Text>
        </View>
      ) : error !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Retry loading bots`}
          onPress={refresh}
          className="min-h-11 flex-row items-center gap-2 self-start rounded-full bg-subtle px-2.5 py-1 active:opacity-70"
        >
          <Text numberOfLines={1} className="max-w-[260px] text-xs text-foreground-muted">
            {gt`Bots unavailable`}
          </Text>
          <SymbolView name="arrow.clockwise" size={12} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : loading && entries.length === 0 ? (
        <View className="h-11 justify-center self-start px-1">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : entries.length === 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Create your first bot`}
          onPress={openCreate}
          className="min-h-11 flex-row items-center gap-2 self-start rounded-full border border-dashed border-border px-3 py-1.5 active:opacity-70"
        >
          <ChaosBrandMascot size={28} testID="chaos-brand-mascot-empty" />
          <Text className="text-sm text-foreground-muted">{gt`Create a bot`}</Text>
        </Pressable>
      ) : (
        <View className="gap-2">
          {folders.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8 }}
            >
              <FolderPill
                label={gt`All`}
                selected={activeFolderFilter === null}
                onPress={() => setFolderFilter(null)}
              />
              {folders.map((folder) => (
                <FolderPill
                  key={folder.folderId}
                  label={folder.name}
                  selected={activeFolderFilter === folder.folderId}
                  onPress={() => setFolderFilter(folder.folderId)}
                />
              ))}
            </ScrollView>
          ) : null}
          {visibleEntries.length === 0 ? (
            <Text className="px-1 text-sm text-foreground-muted">
              {gt`No bots in this folder yet.`}
            </Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8 }}
            >
              {visibleEntries.map((entry) => {
                const botKey = `${String(entry.environmentId)}:${String(entry.bot.id)}`;
                return (
                  <BotChip
                    key={botKey}
                    bot={entry.bot}
                    environmentId={String(entry.environmentId)}
                    machineLabel={showMachineLabel ? entry.machineLabel : null}
                    opening={openingBotKey === botKey}
                    onPress={() => void openBot(entry)}
                    onOpenInfo={() => openBotHome(entry)}
                  />
                );
              })}
            </ScrollView>
          )}
        </View>
      )}
    </View>
  );
}
