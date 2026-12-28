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
  /** The screen's own pending navigation (for example its post-success replace) is intentional. */
  readonly allowRemove?: (() => boolean) | undefined;
  /**
   * Opts a busy screen into leaving while its in-flight work is safely detached. Return false to
   * ignore a stale dialog whose pending operation already settled or replaced this screen.
   */
  readonly onLeaveWhileBusy?: (() => boolean | void) | undefined;
}): boolean {
  const gt = useGT();
  const navigation = useNavigation();
  const guarded = input.dirty || input.busy === true;
  usePreventRemove(guarded, ({ data }) => {
    if (input.allowRemove?.() === true) {
      navigation.dispatch(data.action);
      return;
    }
    if (input.busy === true) {
      const busyTitle = input.busyTitle ?? gt`Still saving`;
      const busyMessage = input.busyMessage ?? gt`Wait for this change to finish before leaving.`;
      const onLeaveWhileBusy = input.onLeaveWhileBusy;
      if (onLeaveWhileBusy === undefined) {
        Dialog.alert(busyTitle, busyMessage);
        return;
      }
      Dialog.alert(
        busyTitle,
        busyMessage,
        [
          { text: gt`Stay`, style: "cancel" },
          {
            text: gt`Leave anyway`,
            style: "destructive",
            onPress: () => {
              if (onLeaveWhileBusy() === false) return;
              navigation.dispatch(data.action);
            },
          },
        ],
        { cancelable: true },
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
