import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ScreenScrollView } from "../../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../../settings/components/SettingsScreen";
import type { MobileBotHomeReturn } from "../useMobileBots";
import { BotNotice } from "./botSectionPrimitives";

export function BotSectionFrame(props: {
  readonly title: string;
  readonly guardBack?: boolean | undefined;
  readonly refresh?:
    | {
        readonly accessibilityLabel: string;
        readonly onPress: () => void;
        readonly disabled?: boolean | undefined;
      }
    | undefined;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={props.title} guardBack={props.guardBack} refresh={props.refresh}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 40 }}
      >
        {props.children}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

/** Common not-found, disabled, loading, error and empty states for a Bot section page. */
export function BotSectionState(props: {
  readonly botId: BotId | null;
  readonly home: MobileBotHomeReturn;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  if (props.botId === null) {
    return (
      <EmptyState
        title={gt`Bot not found`}
        detail={gt`This route is missing a bot ID. Open a bot from the bots list on Home.`}
      />
    );
  }
  if (props.home.disabled) {
    return <BotNotice message={gt`Bots are disabled on this server.`} />;
  }
  return (
    <>
      {props.home.error !== null ? <BotNotice tone="danger" message={props.home.error} /> : null}
      {props.home.loading && props.home.bot === null ? (
        <View className="items-center py-8">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : props.home.bot === null ? (
        <EmptyState
          title={gt`Could not load this bot`}
          detail={gt`Refresh to try again.`}
          actionLabel={gt`Retry`}
          onAction={props.home.refresh}
        />
      ) : (
        props.children
      )}
    </>
  );
}
