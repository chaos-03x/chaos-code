import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Fragment, useEffect, useState } from "react";
import { AppState, Pressable, ScrollView, StyleSheet, View } from "react-native";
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
  useBotGroupRoomCount,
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
      <Text textRole="caption" className="font-t3-bold text-warning-foreground">
        {props.count}
      </Text>
    </View>
  );
}

function FolderChip(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      hitSlop={6}
      onPress={props.onPress}
      className={cn(
        "min-h-8 items-center justify-center rounded-full px-3 active:opacity-70",
        props.selected ? "bg-subtle-strong" : "bg-subtle",
      )}
    >
      <Text
        textRole="footnote"
        className={cn(
          props.selected ? "font-t3-bold text-foreground" : "font-t3-medium text-foreground-muted",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function BotRow(props: {
  readonly bot: BotSummary;
  readonly environmentId: string;
  readonly opening: boolean;
  readonly onPress: () => void;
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
  const showPaused = props.bot.needsYou <= 0 && props.bot.status !== "active";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: props.opening }}
      disabled={props.opening}
      onPress={props.onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      className="min-h-11 flex-row items-center gap-2.5 rounded-xl px-3 py-1 active:opacity-70"
    >
      <View className="size-7 items-center justify-center">
        {props.opening ? (
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        ) : (
          <BotMascot
            botId={String(props.bot.id)}
            mascot={props.bot.mascot ?? null}
            state={live.state}
            activity={live.activity}
            allowBlush={live.celebration !== null}
            pressed={pressed}
            size={28}
            badge
            testID={`bot-strip-mascot-${String(props.bot.id)}`}
          />
        )}
      </View>
      <Text textRole="body" numberOfLines={1} className="min-w-0 flex-1 text-foreground">
        {props.bot.name}
      </Text>
      {props.bot.needsYou > 0 ? (
        <NeedsYouBadge count={props.bot.needsYou} />
      ) : showPaused ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`Paused`}
        </Text>
      ) : null}
    </Pressable>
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
  const groupRoomCount = useBotGroupRoomCount(props.environmentId, active);
  const [botsOpen, setBotsOpen] = useState(true);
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

  const openGroups = () => {
    navigation.navigate(
      "BotGroups",
      props.environmentId === null ? {} : { environmentId: String(props.environmentId) },
    );
  };

  return (
    <View className="pb-1">
      <View className="flex-row items-center justify-between gap-2 px-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Bots`}
          accessibilityState={{ expanded: botsOpen }}
          hitSlop={8}
          onPress={() => setBotsOpen((open) => !open)}
          className="min-h-11 flex-row items-center gap-1.5 px-2 active:opacity-70"
        >
          <SymbolView
            name={botsOpen ? "chevron.down" : "chevron.right"}
            size={13}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
          <Text textRole="footnote" className="font-t3-bold text-foreground-muted">
            {gt`Bots`}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {String(entries.length)}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`New bot`}
          hitSlop={8}
          onPress={openCreate}
          className="min-h-11 min-w-11 items-center justify-center active:opacity-70"
        >
          <SymbolView name="plus" size={18} tintColorClassName="accent-icon" type="monochrome" />
        </Pressable>
      </View>

      {botsOpen ? (
        <>
          {folders.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 6, paddingHorizontal: 16, paddingVertical: 2 }}
            >
              <FolderChip
                label={gt`All`}
                selected={activeFolderFilter === null}
                onPress={() => setFolderFilter(null)}
              />
              {folders.map((folder) => (
                <FolderChip
                  key={folder.folderId}
                  label={folder.name}
                  selected={activeFolderFilter === folder.folderId}
                  onPress={() => setFolderFilter(folder.folderId)}
                />
              ))}
            </ScrollView>
          ) : null}

          {disabled ? (
            <View className="px-4 py-1.5">
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`Bots disabled on this server`}
              </Text>
            </View>
          ) : error !== null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Retry loading bots`}
              onPress={refresh}
              className="min-h-11 flex-row items-center gap-2 px-4 active:opacity-70"
            >
              <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
                {gt`Bots unavailable · Retry`}
              </Text>
              <SymbolView
                name="arrow.clockwise"
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
          ) : loading && entries.length === 0 ? (
            <View className="h-10 justify-center px-4">
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            </View>
          ) : entries.length === 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Create your first bot`}
              onPress={openCreate}
              className="min-h-11 flex-row items-center gap-2.5 px-4 py-1 active:opacity-70"
            >
              <ChaosBrandMascot size={26} testID="chaos-brand-mascot-empty" />
              <Text textRole="body" className="text-foreground-muted">
                {gt`Create a bot`}
              </Text>
            </Pressable>
          ) : visibleEntries.length === 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`No bots in this folder yet`}
              onPress={openCreate}
              className="min-h-11 flex-row items-center gap-2.5 px-4 py-1 active:opacity-70"
            >
              <ChaosBrandMascot size={26} />
              <Text textRole="body" className="text-foreground-muted">
                {gt`No bots in this folder yet`}
              </Text>
            </Pressable>
          ) : (
            <View className="px-1">
              {visibleEntries.map((entry, index) => {
                const botKey = `${String(entry.environmentId)}:${String(entry.bot.id)}`;
                return (
                  <Fragment key={botKey}>
                    {index > 0 ? (
                      <View
                        className="mx-3 bg-border-subtle"
                        style={{ height: StyleSheet.hairlineWidth }}
                      />
                    ) : null}
                    <BotRow
                      bot={entry.bot}
                      environmentId={String(entry.environmentId)}
                      opening={openingBotKey === botKey}
                      onPress={() => void openBot(entry)}
                    />
                  </Fragment>
                );
              })}
            </View>
          )}
        </>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Group chats`}
        onPress={openGroups}
        className="min-h-12 flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
      >
        <View className="size-6 items-center justify-center">
          <SymbolView
            name="person.2"
            size={20}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <Text textRole="body" className="min-w-0 flex-1 text-foreground">
          {gt`Group chats`}
        </Text>
        {groupRoomCount > 0 ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {String(groupRoomCount)}
          </Text>
        ) : null}
        <SymbolView
          name="chevron.right"
          size={16}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      </Pressable>
      <View className="mx-4 bg-border-subtle" style={{ height: StyleSheet.hairlineWidth }} />
    </View>
  );
}
