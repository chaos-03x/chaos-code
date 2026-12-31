import {
  createSerializedFieldSaveQueue,
  createSerializedFieldSaveStore,
  type SerializedFieldSaveQueue,
  type UseSerializedFieldSaveConfig,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Notice } from "../../../components/ui/Notice";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { cn } from "../../../lib/cn";
import type { BotCallResult } from "../useMobileBots";

export type {
  SerializedFieldSaveContext,
  SerializedFieldSaveFailure,
  SerializedFieldSaveOutcome,
  SerializedFieldSaveQueue,
  UseSerializedFieldSaveConfig,
} from "@t3tools/client-runtime/bots";

export type BotProfileUpdateInput = {
  readonly name?: string | undefined;
  readonly position?: number | null | undefined;
  readonly pinned?: boolean | null | undefined;
  readonly folderId?: string | null | undefined;
};

export type WorkspaceEnvironment = {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly isEnabled?: boolean | undefined;
  readonly connectionState?: string | undefined;
};

/** Flat, borderless section label wrapper; rows live in ListSection. */
export function BotCard(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-2">
      <View className="gap-0.5 px-1">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      {props.children}
    </View>
  );
}

export function OrcaSection(props: {
  readonly title: string;
  readonly count?: number;
  readonly subtitle?: string;
  readonly trailing?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-1 py-1">
      <View className="min-h-8 flex-row items-center gap-1.5 px-1">
        <Text className="text-xs font-t3-bold text-foreground-muted">{props.title}</Text>
        {props.count !== undefined && props.count > 0 ? (
          <View className="min-w-5 items-center justify-center rounded-full bg-subtle px-1.5 py-0.5">
            <Text className="text-[11px] font-t3-bold text-foreground-muted">
              {String(props.count)}
            </Text>
          </View>
        ) : null}
        {props.trailing}
      </View>
      {props.subtitle === undefined ? null : (
        <Text className="px-1 text-xs text-foreground-muted">{props.subtitle}</Text>
      )}
      {props.children}
    </View>
  );
}

export function errorMessage(result: BotCallResult<unknown>): string {
  if (result.ok) return "";
  return result.error.message;
}

export function BotNotice(props: {
  readonly tone?: "default" | "warning" | "danger";
  readonly title?: string;
  readonly message: string;
  readonly onDismiss?: () => void;
}) {
  return (
    <Notice
      tone={props.tone}
      {...(props.title === undefined ? {} : { title: props.title })}
      message={props.message}
      {...(props.onDismiss === undefined ? {} : { onDismiss: props.onDismiss })}
    />
  );
}

export type SaveStatus = "idle" | "saving" | "saved" | "failed";

export function useSaveFeedback() {
  const latest = useRef(0);
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const [status, setStatus] = useState<SaveStatus>("idle");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears saved feedback timers when the field unmounts
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);
  const track = (result: void | boolean | Promise<boolean>) => {
    const attempt = ++latest.current;
    const settle = (next: SaveStatus) => {
      if (latest.current === attempt) setStatus(next);
    };
    if (!(result instanceof Promise)) {
      settle(result === false ? "failed" : "idle");
      return;
    }
    settle("saving");
    void result
      .catch(() => false)
      .then((saved) => {
        settle(saved ? "saved" : "failed");
        if (saved) {
          const timer = setTimeout(() => {
            timers.current.delete(timer);
            settle("idle");
          }, 2_000);
          timers.current.add(timer);
        }
      });
  };
  return { status, track };
}

/** Inline per-field save mark: Saving… / ✓ Saved / Not saved · Try again. */
export function InlineSaveMark(props: {
  readonly status: SaveStatus;
  readonly onRetry?: (() => void) | undefined;
  readonly testID?: string | undefined;
}) {
  const gt = useGT();
  if (props.status === "idle") return null;
  if (props.status === "failed") {
    const label = props.onRetry === undefined ? gt`Not saved` : gt`Not saved · Try again`;
    const content = (
      <Text
        accessibilityRole="button"
        accessibilityLabel={label}
        className="text-xs font-t3-medium text-danger-foreground"
      >
        {label}
      </Text>
    );
    return props.onRetry === undefined ? (
      <View testID={props.testID}>{content}</View>
    ) : (
      <Pressable
        testID={props.testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={8}
        onPress={props.onRetry}
        className="active:opacity-70"
      >
        {content}
      </Pressable>
    );
  }
  return (
    <View testID={props.testID} className="flex-row items-center gap-1">
      {props.status === "saved" ? (
        <SymbolView
          name="checkmark"
          size={11}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
          weight="semibold"
        />
      ) : null}
      <Text className="text-xs text-foreground-muted">
        {props.status === "saved" ? gt`Saved` : gt`Saving…`}
      </Text>
    </View>
  );
}

/**
 * Serializes saves for one auto-saved field. Pending intents are replayed in order, so
 * `A -> B -> A` while `B` is in flight always sends `A` after `B` settles.
 */
export function useSerializedFieldSave<T>(
  config: UseSerializedFieldSaveConfig<T>,
): SerializedFieldSaveQueue<T> {
  const [store] = useState(() => createSerializedFieldSaveStore(config));
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the imperative save queue aligned with the latest callbacks, field scope, and external initial values
  useEffect(() => {
    store.updateConfig(config);
  });
  return createSerializedFieldSaveQueue(store, config, snapshot);
}

export function BotPill(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected, disabled: Boolean(props.disabled) }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-8 items-center justify-center rounded-full px-3 active:opacity-75",
        props.selected ? "bg-border" : "bg-grouped-card",
        props.disabled ? "opacity-50" : undefined,
      )}
    >
      <Text
        className={cn(
          "text-sm font-t3-medium",
          props.selected ? "text-foreground" : "text-foreground-muted",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

export function ToggleRow(props: {
  readonly label: string;
  readonly subtitle?: string;
  readonly value: boolean;
  readonly disabled?: boolean;
  readonly onValueChange: (value: boolean) => void;
}) {
  return (
    <View className="min-h-11 flex-row items-center justify-between gap-3">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-t3-medium text-foreground">{props.label}</Text>
        {props.subtitle === undefined ? null : (
          <Text className="text-xs text-foreground-muted">{props.subtitle}</Text>
        )}
      </View>
      <ThemedSwitch
        accessibilityLabel={props.label}
        disabled={props.disabled}
        value={props.value}
        onValueChange={props.onValueChange}
      />
    </View>
  );
}

export function formatMoment(iso: string | null, locale?: string): string | null {
  if (iso === null) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
      date,
    );
  } catch {
    return date.toLocaleString();
  }
}
