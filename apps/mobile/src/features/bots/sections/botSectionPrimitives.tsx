import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { cn } from "../../../lib/cn";
import type { BotCallResult } from "../useMobileBots";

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

export function BotCard(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-3 rounded-[18px] border border-border bg-card p-4">
      <View className="gap-0.5">
        <Text className="text-base font-t3-bold text-foreground">{props.title}</Text>
        {props.subtitle ? (
          <Text className="text-xs text-foreground-muted">{props.subtitle}</Text>
        ) : null}
      </View>
      {props.children}
    </View>
  );
}

export function OrcaSection(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-2">
      <View className="gap-0.5 px-1">
        <Text className="text-base font-t3-bold text-foreground">{props.title}</Text>
        {props.subtitle ? (
          <Text className="text-xs text-foreground-muted">{props.subtitle}</Text>
        ) : null}
      </View>
      <View className="gap-3 rounded-[18px] border border-border bg-card p-4">
        {props.children}
      </View>
    </View>
  );
}

export function errorMessage(result: BotCallResult<unknown>): string {
  if (result.ok) return "";
  return result.error.message;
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
        "min-h-11 items-center justify-center rounded-full px-3.5 active:opacity-75",
        props.selected ? "bg-primary" : "bg-subtle",
        props.disabled ? "opacity-50" : undefined,
      )}
    >
      <Text
        className={cn(
          "text-sm font-t3-medium",
          props.selected ? "text-primary-foreground" : "text-foreground-muted",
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

export function formatMoment(iso: string | null): string | null {
  if (iso === null) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}
