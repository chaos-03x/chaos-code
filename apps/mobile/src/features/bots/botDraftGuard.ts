import { useNavigation, usePreventRemove } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect } from "react";

import * as Dialog from "../../components/ui/Dialog";

/** Reports a child form's draft state to the screen that owns the back guard. */
export function useReportBotDraftDirty(
  dirty: boolean,
  onChange: ((dirty: boolean) => void) | undefined,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports a form's unsaved draft to the parent screen's back guard
  useEffect(() => {
    onChange?.(dirty);
    return () => onChange?.(false);
  }, [dirty, onChange]);
}

/**
 * Protects an unsaved form from Back, swipe-back and Android hardware back. The screen using
 * this must pass the returned flag as `guardBack` on its AppBar/SettingsScreen so native back
 * goes through the guard instead of popping first.
 */
export function useBotDraftGuard(input: {
  readonly dirty: boolean;
  readonly busy?: boolean | undefined;
  readonly busyTitle?: string | undefined;
  readonly busyMessage?: string | undefined;
  readonly title?: string | undefined;
  readonly message?: string | undefined;
}): boolean {
  const gt = useGT();
  const navigation = useNavigation();
  const guarded = input.dirty || input.busy === true;
  usePreventRemove(guarded, ({ data }) => {
    if (input.busy === true) {
      Dialog.alert(
        input.busyTitle ?? gt`Still saving`,
        input.busyMessage ?? gt`Wait for this change to finish before leaving.`,
      );
      return;
    }
    Dialog.alert(
      input.title ?? gt`Discard changes?`,
      input.message ?? gt`Your unsaved changes will be lost.`,
      [
        { text: gt`Keep editing`, style: "cancel" },
        {
          text: gt`Discard changes`,
          style: "destructive",
          onPress: () => navigation.dispatch(data.action),
        },
      ],
      { cancelable: true },
    );
  });
  return guarded;
}
