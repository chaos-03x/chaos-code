import type { ComponentProps } from "react";
import { Platform, ScrollView } from "react-native";

/** iOS lets a drag dismiss the keyboard interactively; Android keeps the feed still while dragged. */
export function KeyboardDismissScrollView(
  props: Omit<ComponentProps<typeof ScrollView>, "keyboardDismissMode">,
) {
  return (
    <ScrollView {...props} keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"} />
  );
}
