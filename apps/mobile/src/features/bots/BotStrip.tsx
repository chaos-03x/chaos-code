import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import type { EnvironmentId } from "@t3tools/contracts";
import type { BotSummary } from "@t3tools/contracts";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { resolveBotEnvironmentId } from "./botLogic";
import { useMobileBots } from "./useMobileBots";
import { useWorkspaceEnvironments } from "../../state/workspace";

function NeedsYouBadge(props: { readonly count: number }) {
  const gt = useGT();
  if (props.count <= 0) return null;
  return (
    <View
      accessibilityLabel={gt`${{ count: String(props.count) }} need you`}
      className="min-w-5 items-center justify-center rounded-full bg-danger px-1.5 py-0.5"
    >
      <Text className="text-[11px] font-t3-bold text-danger-foreground">{props.count}</Text>
    </View>
  );
}

function BotChip(props: { readonly bot: BotSummary; readonly onPress: () => void }) {
  const gt = useGT();
  const label = gt`${{ name: props.bot.name }}, ${{ count: String(props.bot.needsYou) }} need you`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={props.onPress}
      className="min-h-11 max-w-[220px] flex-row items-center gap-2 rounded-2xl border border-border bg-card px-3 py-2 active:opacity-70"
    >
      <View className="size-8 items-center justify-center rounded-full bg-subtle">
        <SymbolView name="robot" size={18} tintColorClassName="accent-icon" />
      </View>
      <View className="min-w-0 flex-1">
        <Text numberOfLines={1} className="font-t3-medium text-foreground">
          {props.bot.name}
        </Text>
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {props.bot.status === "paused"
            ? gt`Paused`
            : props.bot.working > 0
              ? gt`Working`
              : props.bot.pinned === true
                ? gt`Pinned`
                : gt`Bot`}
        </Text>
      </View>
      <NeedsYouBadge count={props.bot.needsYou} />
    </Pressable>
  );
}

export function BotStrip(props: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const navigation = useNavigation();
  const environments = useWorkspaceEnvironments();
  const environmentId = resolveBotEnvironmentId({
    selectedEnvironmentId: props.environmentId,
    environments,
  });
  const { bots, loading, error, disabled, refresh } = useMobileBots(environmentId);

  const openCreate = () => {
    navigation.navigate(
      "BotCreate",
      environmentId === null ? undefined : { environmentId: String(environmentId) },
    );
  };

  const openBot = (bot: BotSummary) => {
    navigation.navigate("BotHome", {
      botId: String(bot.id),
      ...(environmentId === null ? {} : { environmentId: String(environmentId) }),
    });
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
          className="min-h-8 min-w-8 flex-row items-center justify-center rounded-full bg-subtle px-2 active:opacity-70"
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
          className="flex-row items-center gap-2 self-start rounded-full bg-subtle px-2.5 py-1 active:opacity-70"
        >
          <Text numberOfLines={1} className="max-w-[260px] text-xs text-foreground-muted">
            {gt`Bots unavailable`}
          </Text>
          <SymbolView name="arrow.clockwise" size={12} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : loading && bots.length === 0 ? (
        <View className="h-11 justify-center self-start px-1">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : bots.length === 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Create your first bot`}
          onPress={openCreate}
          className="min-h-10 flex-row items-center gap-2 self-start rounded-full border border-dashed border-border px-3 py-1.5 active:opacity-70"
        >
          <SymbolView name="plus" size={13} tintColorClassName="accent-icon-muted" />
          <Text className="text-sm text-foreground-muted">{gt`Create a bot`}</Text>
        </Pressable>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8 }}
        >
          {bots.map((bot) => (
            <BotChip key={String(bot.id)} bot={bot} onPress={() => openBot(bot)} />
          ))}
        </ScrollView>
      )}
    </View>
  );
}
