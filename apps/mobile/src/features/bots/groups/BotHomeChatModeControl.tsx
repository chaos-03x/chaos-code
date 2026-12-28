import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";

export type BotHomeChatMode = "threads" | "groups";

export function BotHomeChatModeControl(props: {
  readonly mode: BotHomeChatMode;
  readonly onChange: (mode: BotHomeChatMode) => void;
}) {
  const gt = useGT();
  const options: ReadonlyArray<{ readonly value: BotHomeChatMode; readonly label: string }> = [
    { value: "threads", label: gt`Threads` },
    { value: "groups", label: gt`Group chats` },
  ];
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={gt`Chat view`}
      className="flex-row items-center self-start rounded-full bg-subtle p-0.5"
      testID="bot-home-chat-mode"
    >
      {options.map((option) => {
        const selected = props.mode === option.value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }}
            onPress={() => props.onChange(option.value)}
            className={cn(
              "min-h-8 items-center justify-center rounded-full px-3 active:opacity-75",
              selected ? "bg-primary" : "bg-transparent",
            )}
          >
            <Text
              className={cn(
                "text-xs font-t3-medium",
                selected ? "text-primary-foreground" : "text-foreground-muted",
              )}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
