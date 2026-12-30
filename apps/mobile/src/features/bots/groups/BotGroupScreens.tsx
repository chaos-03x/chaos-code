import type { StaticScreenProps } from "@react-navigation/native";
import { useNavigation } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EmptyState } from "../../../components/ui/EmptyState";
import { ScreenScrollView } from "../../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../../settings/components/SettingsScreen";
import { useBotFocusAndForeground } from "../useBotFocusAndForeground";
import { useResolvedBotEnvironmentId } from "../useMobileBots";
import { BotGroupDirectoryContent } from "./BotGroupDirectoryContent";
import { BotGroupRoomView } from "./BotGroupRoomView";

export type BotGroupsScreenParams = {
  readonly environmentId?: string;
};

export function BotGroupsScreen({ route }: StaticScreenProps<BotGroupsScreenParams | undefined>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const active = useBotFocusAndForeground();
  const [newRoomOpen, setNewRoomOpen] = useState(false);
  const rawEnvironmentId =
    typeof route.params?.environmentId === "string" ? route.params.environmentId.trim() : "";
  const environmentId = useResolvedBotEnvironmentId(
    rawEnvironmentId.length === 0 ? null : EnvironmentId.make(rawEnvironmentId),
  );
  return (
    <SettingsScreen
      title={gt`Group chats`}
      actions={[
        {
          accessibilityLabel: gt`New group chat`,
          icon: "plus",
          onPress: () => setNewRoomOpen(true),
        },
      ]}
    >
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: Math.max(insets.bottom, 24) + 40,
        }}
      >
        <BotGroupDirectoryContent
          environmentId={environmentId}
          active={active}
          newRoomOpen={newRoomOpen}
          onNewRoomOpenChange={setNewRoomOpen}
          onOpenRoom={(target) =>
            navigation.navigate("BotGroupRoom", {
              environmentId: target.environmentId,
              groupId: target.groupId,
              ...(target.topicId === undefined ? {} : { threadId: target.topicId }),
            })
          }
        />
      </ScreenScrollView>
    </SettingsScreen>
  );
}

export type BotGroupRoomScreenParams = {
  readonly environmentId?: string;
  readonly groupId?: string;
  readonly threadId?: string;
};

export function BotGroupRoomScreen({
  route,
}: StaticScreenProps<BotGroupRoomScreenParams | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const active = useBotFocusAndForeground();
  const rawEnvironmentId =
    typeof route.params?.environmentId === "string" ? route.params.environmentId.trim() : "";
  const rawGroupId = typeof route.params?.groupId === "string" ? route.params.groupId.trim() : "";
  const rawThreadId =
    typeof route.params?.threadId === "string" ? route.params.threadId.trim() : "";
  if (rawEnvironmentId.length === 0 || rawGroupId.length === 0) {
    return (
      <SettingsScreen title={gt`Group chat`}>
        <View className="flex-1 px-4 py-8">
          <EmptyState
            title={gt`Group chat not found`}
            detail={gt`Open a group chat from Group chats on Home or Bot settings.`}
            actionLabel={gt`Back`}
            onAction={() => navigation.goBack()}
          />
        </View>
      </SettingsScreen>
    );
  }
  return (
    <BotGroupRoomView
      environmentId={EnvironmentId.make(rawEnvironmentId)}
      groupId={rawGroupId}
      requestedThreadId={rawThreadId.length === 0 ? null : rawThreadId}
      active={active}
      onBack={() => navigation.goBack()}
      onSelectTopic={(threadId) => {
        const setParams = (navigation as { setParams?: (params: object) => void }).setParams;
        if (typeof setParams === "function") {
          setParams.call(navigation, { threadId: threadId ?? undefined });
        }
      }}
    />
  );
}
