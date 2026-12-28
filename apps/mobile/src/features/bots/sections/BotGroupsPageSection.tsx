import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EmptyState } from "../../../components/ui/EmptyState";
import { SettingsScreen } from "../../settings/components/SettingsScreen";
import { BotGroupDirectoryContent } from "../groups/BotGroupDirectoryContent";
import { BotGroupRoomView } from "../groups/BotGroupRoomView";

export function BotGroupsPageSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
  readonly initialGroupId?: string | null | undefined;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  if (props.initialGroupId !== null && props.initialGroupId !== undefined) {
    if (props.environmentId === null) {
      return (
        <SettingsScreen title={gt`Group chat`}>
          <View className="flex-1 px-4 py-8">
            <EmptyState
              title={gt`Group chat not found`}
              detail={gt`Open a group chat from Group chats on Home or Bot settings.`}
            />
          </View>
        </SettingsScreen>
      );
    }
    return (
      <BotGroupRoomView
        environmentId={props.environmentId}
        groupId={props.initialGroupId}
        requestedThreadId={selectedThreadId}
        active={props.active}
        onBack={() => navigation.goBack()}
        onSelectTopic={setSelectedThreadId}
      />
    );
  }
  return (
    <SettingsScreen title={gt`Group chats`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        <BotGroupDirectoryContent
          environmentId={props.environmentId}
          active={props.active}
          onOpenRoom={(target) =>
            navigation.navigate("BotGroupRoom", {
              environmentId: target.environmentId,
              groupId: target.groupId,
              ...(target.topicId === undefined ? {} : { threadId: target.topicId }),
            })
          }
        />
      </ScrollView>
    </SettingsScreen>
  );
}
