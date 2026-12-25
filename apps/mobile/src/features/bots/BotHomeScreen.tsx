import * as Clipboard from "expo-clipboard";
import type { MenuAction } from "@react-native-menu/menu";
import { useIsFocused, type StaticScreenProps } from "@react-navigation/native";
import type {
  BotActionTraceView,
  BotConnectorPlatform,
  BotHomeWriteIntentView,
  BotSummary,
  BotUndeliveredResultView,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { AuthOrchestrationOperateScope, ThreadId as ThreadIdSchema } from "@t3tools/contracts";
import {
  botActionStatusLabel,
  botConnectorStatusLabel,
  botGroupDrafts,
  botHomeWriteIntentAbandonCopy,
  botHomeWriteIntentAbandonLabel,
  botHomeWriteIntentAbandonNotice,
  botHomeWriteIntentAbandonReasonNotice,
  botHomeWriteIntentCommittedRevisionLabel,
  botHomeWriteIntentConflictReasonBody,
  botHomeWriteIntentLastErrorBody,
  botHomeWriteIntentRetryLabel,
  botHomeWriteIntentRetryNotice,
  botHomeWriteIntentSourceLabel,
  botHomeWriteIntentStatusLabel,
  botHomeWriteIntentUnverifiedCommitNotice,
  botIsApprovalWaitKind,
  botItemStatusLabel,
  botUndeliveredDeliveryLabel,
  botUndeliveredResultBody,
  botUndeliveredResultStateLabel,
  botWaitKindLabel,
  botWorkerRunStatusLabel,
  friendlyTimeZoneLabel,
  humanizeBotSchedule,
  isBotHomeAuthorityMismatchText,
  isBotWorkerActiveRunStatus,
  safeSuggestionLink,
  suggestionLinkLabel,
} from "@t3tools/client-runtime/bots";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Linking, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import {
  BOT_MEMORY_FILES,
  BOT_PROACTIVE_TIME_ZONE,
  activeBotWorkers,
  botActionTraceChain,
  botAutomationPromptFromView,
  botBackupSummary,
  botBackupVerificationSummary,
  botChatThreadState,
  botConnectorAccountCanDisconnect,
  botImportApplyReady,
  botImportApplySummary,
  botLarkWebhookUrl,
  botMachineLabel,
  botNeedFallbackTitle,
  botNeedWaitId,
  botRecurringScheduleDraftFromSchedule,
  botScheduleDraftDirty,
  botScheduleDraftFromAutomation,
  botScheduleDraftPreview,
  botScheduleDraftToExpression,
  botSwitchMovesAllowed,
  botTimeZoneOptions,
  botWaitAnswerNotice,
  botWaitVersion,
  botWorkerKey,
  defaultAutomationTimeZone,
  defaultBotScheduleDraft,
  formatBotScheduleTimeField,
  isValidIanaTimeZone,
  normalizeBotHomeRouteParams,
  resolveBotEnvironmentId,
  resolveBotReconfirmTargetEnvironmentId,
  sortBotNeedsApprovalFirst,
  sortBotWorkersForProgress,
  type BotConnectorAccountSummary,
  type BotMemoryFileName,
  type BotProactiveLookAroundDraft,
  type BotProactiveTidyUpDraft,
  type BotScheduleDraft,
  type BotWaitDecisionKind,
  type MobileBotWorkerSummary,
} from "./botLogic";
import {
  preferredRecordedHomeMachineId,
  useBotHome,
  useBotMemory,
  useMobileBots,
  type BotAutomationView,
  type BotCallResult,
  type BotChatView,
  type BotCommentView,
  type BotCoordinatorStateView,
  type BotGroupMessageView,
  type BotGroupRunStopView,
  type BotGroupThreadView,
  type BotGroupView,
  type BotFolderView,
  type BotItemView,
  type BotNowView,
  type BotProactiveSettingsView,
  type BotRecordView,
  type BotSuggestionView,
  type BotThreadControlView,
  type MobileBotHomeReturn,
  type MobileBotMemoryReturn,
  type MobileBotsReturn,
  type MobileBotWaitRow,
} from "./useMobileBots";

type WorkspaceEnvironment = ReturnType<typeof useWorkspaceEnvironments>[number];

function useFocusAndForeground(): boolean {
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(() => AppState.currentState === "active");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses bot polling while the app is backgrounded
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
    });
    return () => subscription.remove();
  }, []);
  return focused && foreground;
}

function BotCard(props: {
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

function OrcaSection(props: {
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

function errorMessage(result: BotCallResult<unknown>): string {
  if (result.ok) return "";
  return result.error.message;
}

function BotPill(props: {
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

function ToggleRow(props: {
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

const RECURRING_SCHEDULE_PRESET_KINDS = ["daily", "weekdays", "weekly", "hourly"] as const;
const SCHEDULE_PRESET_KINDS = [...RECURRING_SCHEDULE_PRESET_KINDS, "event"] as const;
type SchedulePresetOptionKind = (typeof SCHEDULE_PRESET_KINDS)[number];
type SchedulePickerPresetKind = SchedulePresetOptionKind | "custom";

const WEEKDAY_PILLS = [1, 2, 3, 4, 5, 6, 0] as const;

function SchedulePresetPicker(props: {
  readonly draft: BotScheduleDraft;
  readonly onChange: (draft: BotScheduleDraft) => void;
  readonly disabled?: boolean;
  readonly previewTimeZone?: string;
  readonly allowEvent?: boolean;
}) {
  const gt = useGT();
  const [advancedOpen, setAdvancedOpen] = useState(props.draft.kind === "custom");
  const advancedVisible = advancedOpen || props.draft.kind === "custom";
  const presetKinds =
    props.allowEvent === false ? RECURRING_SCHEDULE_PRESET_KINDS : SCHEDULE_PRESET_KINDS;
  const weekdayLabels = [gt`Sun`, gt`Mon`, gt`Tue`, gt`Wed`, gt`Thu`, gt`Fri`, gt`Sat`];
  const presetLabels: Readonly<Record<SchedulePresetOptionKind, string>> = {
    daily: gt`Daily`,
    weekdays: gt`Weekdays`,
    weekly: gt`Weekly`,
    hourly: gt`Every N hours`,
    event: gt`Event`,
  };
  const eventOptions: ReadonlyArray<{ readonly source: string; readonly label: string }> = [
    { source: "pr.changed", label: gt`PR changes` },
    { source: "ci", label: gt`CI` },
    { source: "telegram", label: gt`Telegram` },
    { source: "lark", label: gt`Lark` },
    { source: "webhook", label: gt`Webhook` },
  ];
  const preview = botScheduleDraftPreview(props.draft, props.previewTimeZone);

  const selectKind = (kind: SchedulePickerPresetKind) => {
    props.onChange({ ...props.draft, kind });
  };

  const toggleDay = (day: number) => {
    if (props.draft.days.includes(day) && props.draft.days.length <= 1) return;
    const days = props.draft.days.includes(day)
      ? props.draft.days.filter((candidate) => candidate !== day)
      : [...props.draft.days, day].sort((left, right) => left - right);
    props.onChange({ ...props.draft, kind: "weekly", days });
  };

  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap gap-2">
        {presetKinds.map((kind) => (
          <BotPill
            key={kind}
            label={presetLabels[kind]}
            selected={props.draft.kind === kind}
            disabled={props.disabled}
            onPress={() => selectKind(kind)}
          />
        ))}
      </View>
      {props.draft.kind === "once" ? (
        <Text className="text-sm text-foreground">{gt`Runs once`}</Text>
      ) : null}
      {props.draft.kind === "daily" ||
      props.draft.kind === "weekdays" ||
      props.draft.kind === "weekly" ? (
        <View className="gap-2">
          {props.draft.kind === "weekly" ? (
            <View className="flex-row flex-wrap gap-2">
              {WEEKDAY_PILLS.map((day) => {
                const selected = props.draft.days.includes(day);
                return (
                  <BotPill
                    key={day}
                    label={weekdayLabels[day] ?? ""}
                    selected={selected}
                    disabled={props.disabled || (selected && props.draft.days.length <= 1)}
                    onPress={() => toggleDay(day)}
                  />
                );
              })}
            </View>
          ) : null}
          <View className="flex-row items-center gap-2">
            <AppTextInput
              accessibilityLabel={gt`Hour`}
              placeholder={gt`Hour`}
              keyboardType="number-pad"
              maxLength={2}
              value={props.draft.hour}
              editable={!props.disabled}
              onChangeText={(hour) =>
                props.onChange({ ...props.draft, hour: hour.replace(/\D/g, "").slice(0, 2) })
              }
              onBlur={() =>
                props.onChange({
                  ...props.draft,
                  hour: formatBotScheduleTimeField(props.draft.hour),
                })
              }
              className="w-20"
            />
            <Text className="text-base font-t3-bold text-foreground">:</Text>
            <AppTextInput
              accessibilityLabel={gt`Minute`}
              placeholder={gt`Minute`}
              keyboardType="number-pad"
              maxLength={2}
              value={props.draft.minute}
              editable={!props.disabled}
              onChangeText={(minute) =>
                props.onChange({ ...props.draft, minute: minute.replace(/\D/g, "").slice(0, 2) })
              }
              onBlur={() =>
                props.onChange({
                  ...props.draft,
                  minute: formatBotScheduleTimeField(props.draft.minute),
                })
              }
              className="w-20"
            />
            <Text className="text-xs text-foreground-muted">{gt`24-hour time`}</Text>
          </View>
        </View>
      ) : null}
      {props.draft.kind === "hourly" ? (
        <View className="flex-row items-center gap-2">
          <Text className="text-sm text-foreground-muted">{gt`Every`}</Text>
          <AppTextInput
            accessibilityLabel={gt`Hours between runs`}
            placeholder={gt`6`}
            keyboardType="number-pad"
            maxLength={2}
            value={props.draft.everyHours}
            editable={!props.disabled}
            onChangeText={(everyHours) => props.onChange({ ...props.draft, everyHours })}
            className="w-20"
          />
          <Text className="text-sm text-foreground-muted">{gt`hours`}</Text>
        </View>
      ) : null}
      {props.draft.kind === "event" && props.allowEvent !== false ? (
        <View className="gap-2">
          <View className="flex-row flex-wrap gap-2">
            {eventOptions.map((option) => (
              <BotPill
                key={option.source}
                label={option.label}
                selected={props.draft.eventSource === option.source}
                disabled={props.disabled}
                onPress={() => props.onChange({ ...props.draft, eventSource: option.source })}
              />
            ))}
          </View>
          <AppTextInput
            accessibilityLabel={gt`Event trigger`}
            placeholder={gt`What triggers it?`}
            autoCapitalize="none"
            autoCorrect={false}
            value={props.draft.eventSource}
            editable={!props.disabled}
            onChangeText={(eventSource) => props.onChange({ ...props.draft, eventSource })}
          />
        </View>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Advanced schedule`}
        accessibilityState={{ expanded: advancedVisible }}
        disabled={props.disabled}
        onPress={() => setAdvancedOpen((open) => !open)}
        className="min-h-11 flex-row items-center justify-between gap-2 active:opacity-70"
      >
        <Text className="text-sm text-foreground-muted">{gt`Advanced`}</Text>
        <SymbolView
          name={advancedVisible ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
      {advancedVisible ? (
        <View className="gap-2">
          <BotPill
            label={gt`Custom`}
            selected={props.draft.kind === "custom"}
            disabled={props.disabled}
            onPress={() => selectKind("custom")}
          />
          {props.draft.kind === "custom" ? (
            <AppTextInput
              accessibilityLabel={gt`Custom schedule`}
              placeholder={gt`Custom schedule`}
              autoCapitalize="none"
              autoCorrect={false}
              value={props.draft.custom}
              editable={!props.disabled}
              onChangeText={(custom) => props.onChange({ ...props.draft, custom })}
            />
          ) : null}
        </View>
      ) : null}
      {preview === null ? null : <Text className="text-xs text-foreground-muted">{preview}</Text>}
    </View>
  );
}

function connectorPlatformLabel(
  platform: BotConnectorPlatform,
  gt: ReturnType<typeof useGT>,
): string {
  return platform === "telegram" ? gt`Telegram` : gt`Lark`;
}

function memoryRevisionKindLabel(kind: "write" | "undo", gt: ReturnType<typeof useGT>): string {
  return kind === "undo" ? gt`Undo` : gt`Saved`;
}

function formatMoment(iso: string | null): string | null {
  if (iso === null) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function formatRevisionTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function TopSummaryCard(props: {
  readonly bot: BotRecordView;
  readonly needsYou: number;
  readonly working: number;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly coordinator: BotCoordinatorStateView | null;
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly onMove: MobileBotHomeReturn["moveBot"];
  readonly onReconfirm: MobileBotHomeReturn["reconfirmCoordinator"];
  readonly onCancelSwitch: MobileBotHomeReturn["cancelSwitch"];
  readonly onSetStatus: MobileBotHomeReturn["setBotStatus"];
}) {
  const gt = useGT();
  const [moving, setMoving] = useState(false);
  const [reconfirming, setReconfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeWorkers = activeBotWorkers(props.workers);
  const rawActiveMachineId = props.coordinator?.activeMachineId ?? props.bot.defaultMachine;
  const localEnvironmentId =
    props.localEnvironmentId === null ? null : String(props.localEnvironmentId);
  const activeMachineId =
    resolveBotReconfirmTargetEnvironmentId({
      activeMachineId: rawActiveMachineId,
      localEnvironmentId,
    }) ?? "";
  const machineLabel = botMachineLabel(props.environments, activeMachineId, gt`Unknown machine`);
  const movesAllowed = botSwitchMovesAllowed(props.coordinator);
  const mutating = moving || reconfirming || cancelling || togglingStatus;
  const reconfirmTargetEnvironmentId =
    props.coordinator?.status === "recovering"
      ? resolveBotReconfirmTargetEnvironmentId({
          activeMachineId: props.coordinator.activeMachineId,
          localEnvironmentId,
        })
      : null;
  const pendingSwitchId =
    props.coordinator?.status === "paused_switching" ? props.coordinator.pendingSwitchId : null;
  const glyph =
    props.bot.mascot?.trim().slice(0, 2) ?? props.bot.name.trim().slice(0, 1).toUpperCase();
  const statusLabel =
    props.bot.status === "active"
      ? gt`Active`
      : props.bot.status === "paused"
        ? gt`Paused`
        : gt`Archived`;
  const machineActions: MenuAction[] = props.environments
    .filter((environment) => environment.isEnabled !== false)
    .map((environment) => ({
      id: String(environment.environmentId),
      title: environment.environmentLabel,
      state: String(environment.environmentId) === activeMachineId ? "on" : undefined,
      attributes: {
        disabled: moving || !movesAllowed || String(environment.environmentId) === activeMachineId,
      },
    }));

  const moveTo = async (targetEnvironmentId: string) => {
    if (!movesAllowed) return;
    setMoving(true);
    setError(null);
    const result = await props.onMove({
      targetEnvironmentId,
      expectedEpoch: props.coordinator?.activeEpoch ?? null,
    });
    setMoving(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  const pickMachine = (targetEnvironmentId: string) => {
    if (moving || !movesAllowed || targetEnvironmentId === activeMachineId) return;
    if (activeWorkers.length > 0) {
      Dialog.confirm({
        title: gt`Move this bot?`,
        message: gt`${{ count: String(activeWorkers.length) }} active workers may be interrupted when this bot moves to another machine.`,
        confirmText: gt`Move anyway`,
        onConfirm: () => {
          void moveTo(targetEnvironmentId);
        },
      });
      return;
    }
    void moveTo(targetEnvironmentId);
  };

  const reconfirm = async () => {
    if (reconfirmTargetEnvironmentId === null) return;
    setReconfirming(true);
    setError(null);
    const result = await props.onReconfirm(reconfirmTargetEnvironmentId);
    setReconfirming(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  const cancelSwitch = async () => {
    if (pendingSwitchId === null) return;
    setCancelling(true);
    setError(null);
    const result = await props.onCancelSwitch(pendingSwitchId);
    setCancelling(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  const toggleStatus = async () => {
    setTogglingStatus(true);
    setError(null);
    const nextStatus = props.bot.status === "active" ? "paused" : "active";
    const result = await props.onSetStatus(nextStatus);
    setTogglingStatus(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  return (
    <View className="gap-4 rounded-[18px] border border-border bg-card p-4">
      <View className="flex-row items-center gap-3">
        <View className="size-11 items-center justify-center rounded-full bg-subtle">
          {glyph.length > 0 ? (
            <Text className="text-lg font-t3-bold text-foreground">{glyph}</Text>
          ) : (
            <SymbolView name="robot" size={20} tintColorClassName="accent-icon" />
          )}
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="text-lg font-t3-bold text-foreground">
            {props.bot.name}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {statusLabel}
            {props.needsYou > 0 ? gt` · ${{ count: String(props.needsYou) }} need you` : ""}
            {props.working > 0 ? gt` · ${{ count: String(props.working) }} working` : ""}
          </Text>
        </View>
        {props.bot.status === "archived" ? null : (
          <Button
            label={props.bot.status === "active" ? gt`Pause Bot` : gt`Resume Bot`}
            size="compact"
            tone="secondary"
            loading={togglingStatus}
            disabled={mutating}
            onPress={() => void toggleStatus()}
          />
        )}
      </View>

      {machineActions.length > 0 ? (
        <Menu
          actions={machineActions}
          onPressAction={({ nativeEvent }) => pickMachine(nativeEvent.event)}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Run on: ${{ machine: machineLabel }}`}
            accessibilityState={{ busy: moving, disabled: !movesAllowed }}
            disabled={moving || !movesAllowed}
            className="min-h-12 flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2 active:opacity-70"
          >
            <Text className="text-sm text-foreground-muted">{gt`Run on:`}</Text>
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 text-right font-t3-medium text-foreground"
            >
              {machineLabel}
            </Text>
            {moving ? (
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            ) : movesAllowed ? (
              <SymbolView
                name="chevron.down"
                size={14}
                tintColorClassName="accent-chevron"
                type="monochrome"
              />
            ) : null}
          </Pressable>
        </Menu>
      ) : (
        <View className="min-h-12 flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2">
          <Text className="text-sm text-foreground-muted">{gt`Run on:`}</Text>
          <Text className="min-w-0 flex-1 text-right font-t3-medium text-foreground">
            {machineLabel}
          </Text>
        </View>
      )}

      {activeWorkers.length > 0 && movesAllowed ? (
        <Notice
          message={gt`${{ count: String(activeWorkers.length) }} active workers may be interrupted when you move this bot.`}
        />
      ) : null}

      {props.coordinator?.status === "recovering" ? (
        <View className="gap-2 rounded-xl border border-border-subtle p-3">
          <Text className="text-sm text-foreground">
            {gt`Confirm this bot on ${{ machine: machineLabel }} before replies resume.`}
          </Text>
          {reconfirmTargetEnvironmentId === null ? (
            <Text className="text-xs text-foreground-muted">
              {gt`Choose a real machine first.`}
            </Text>
          ) : (
            <Button
              label={reconfirming ? gt`Confirming…` : gt`Confirm on ${{ machine: machineLabel }}`}
              size="compact"
              loading={reconfirming}
              disabled={mutating}
              onPress={() => void reconfirm()}
            />
          )}
        </View>
      ) : null}

      {pendingSwitchId !== null ? (
        <View className="gap-2 rounded-xl border border-border-subtle p-3">
          <Text className="text-sm text-foreground">
            {gt`A machine move is paused. Cancel it to keep using this bot.`}
          </Text>
          <Button
            label={cancelling ? gt`Canceling…` : gt`Cancel switch`}
            size="compact"
            tone="secondary"
            loading={cancelling}
            disabled={mutating}
            onPress={() => void cancelSwitch()}
          />
        </View>
      ) : null}

      {error !== null ? <Notice tone="danger" message={error} /> : null}
    </View>
  );
}

function WaitAnswerRow(props: {
  readonly title: string;
  readonly kind: string;
  readonly wait: MobileBotWaitRow;
  readonly onAnswer: MobileBotHomeReturn["answerWait"];
}) {
  const gt = useGT();
  const [answer, setAnswer] = useState("");
  const [showAnswerInput, setShowAnswerInput] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { waitId, status, reason } = props.wait;
  const title = props.title.trim().length > 0 ? props.title : reason;
  const active = status === "active";
  const isApproval = botIsApprovalWaitKind(props.kind);

  const answerWith = async (decision: BotWaitDecisionKind, text?: string) => {
    setPending(decision);
    setError(null);
    setNotice(null);
    const result = await props.onAnswer({
      waitId,
      decision: { kind: decision, ...(text === undefined ? {} : { text }) },
      expectedVersion: botWaitVersion(props.wait),
    });
    setPending(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    const settled = botWaitAnswerNotice(result.value.outcome);
    if (settled !== null) {
      setNotice(settled);
      return;
    }
    setAnswer("");
    setShowAnswerInput(false);
  };

  const submitAnswer = async () => {
    const trimmed = answer.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter an answer first.`);
      return;
    }
    await answerWith("answer", trimmed);
  };

  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="flex-row items-start gap-2">
        <Text className="min-w-0 flex-1 font-t3-medium text-foreground">{title}</Text>
        <Text className="text-xs text-foreground-muted">{botWaitKindLabel(props.kind)}</Text>
      </View>
      {active ? (
        <View className="gap-2">
          {isApproval ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Approve`}
                size="compact"
                loading={pending === "approve"}
                disabled={pending !== null}
                onPress={() => void answerWith("approve")}
              />
              <Button
                label={gt`Reject`}
                size="compact"
                tone="secondary"
                loading={pending === "reject"}
                disabled={pending !== null}
                onPress={() => void answerWith("reject")}
              />
            </View>
          ) : (
            <View className="gap-2">
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label={showAnswerInput ? gt`Cancel` : gt`Answer`}
                  size="compact"
                  tone={showAnswerInput ? "secondary" : "primary"}
                  disabled={pending !== null}
                  onPress={() => setShowAnswerInput((open) => !open)}
                />
              </View>
              {showAnswerInput ? (
                <View className="gap-2">
                  <AppTextInput
                    accessibilityLabel={gt`Answer ${{ title }}`}
                    placeholder={gt`Answer in your own words`}
                    value={answer}
                    onChangeText={setAnswer}
                    className="min-h-11 py-2"
                  />
                  <Button
                    label={gt`Send answer`}
                    size="compact"
                    loading={pending === "answer"}
                    disabled={pending !== null}
                    onPress={() => void submitAnswer()}
                  />
                </View>
              ) : null}
            </View>
          )}
        </View>
      ) : null}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </View>
  );
}

function NeedsYouSection(props: {
  readonly now: BotNowView | null;
  readonly waits: ReadonlyArray<MobileBotWaitRow>;
  readonly onAnswer: MobileBotHomeReturn["answerWait"];
}) {
  const gt = useGT();
  const needs = sortBotNeedsApprovalFirst(props.now?.needs ?? []);
  const subtitle =
    props.now === null
      ? undefined
      : needs.length === 0
        ? gt`Nothing needs you right now.`
        : gt`${{ count: String(props.now.needsYou) }} waiting on your answer`;
  return (
    <OrcaSection title={gt`Needs you`} subtitle={subtitle}>
      {props.now === null ? (
        <Text className="text-sm text-foreground-muted">{gt`Loading…`}</Text>
      ) : needs.length === 0 ? null : (
        <View className="gap-2">
          {needs.map((need) => {
            const { key, kind, title } = need;
            const waitId = botNeedWaitId(key);
            const wait =
              waitId === null
                ? null
                : (props.waits.find(
                    (candidate) => candidate.waitId === waitId && candidate.status === "active",
                  ) ?? null);
            const label = title?.trim() || botNeedFallbackTitle(kind);
            return wait === null ? (
              <View key={key} className="flex-row items-start gap-2 rounded-xl bg-subtle p-3">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="font-t3-medium text-foreground">{label}</Text>
                  <Text className="text-xs text-foreground-muted">{botWaitKindLabel(kind)}</Text>
                </View>
                {botIsApprovalWaitKind(kind) ? (
                  <Chip size="small" label={gt`Approval`} selected />
                ) : null}
              </View>
            ) : (
              <WaitAnswerRow
                key={key}
                title={label}
                kind={wait.kind || kind}
                wait={wait}
                onAnswer={props.onAnswer}
              />
            );
          })}
        </View>
      )}
    </OrcaSection>
  );
}

function commentAuthorLabel(
  authorKind: BotCommentView["authorKind"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (authorKind) {
    case "owner":
      return gt`You`;
    case "bot":
      return gt`Bot`;
    case "worker":
      return gt`Worker`;
    case "system":
      return gt`System`;
  }
}

const ITEM_STATUS_OPTIONS: ReadonlyArray<BotItemView["status"]> = [
  "planned",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
];

function WorkerRow(props: {
  readonly worker: MobileBotWorkerSummary;
  readonly bindingId: string | null;
  readonly busy: boolean;
  readonly onOpen: () => void;
  readonly onTakeOver: MobileBotHomeReturn["takeOverThread"];
  readonly onHandBack: MobileBotHomeReturn["handBackThread"];
  readonly onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const [pending, setPending] = useState<"takeover" | "handback" | null>(null);
  const statusLabel = botWorkerRunStatusLabel(props.worker.status);
  const title =
    props.worker.title?.trim() || gt`Thread ${{ id: String(props.worker.threadId).slice(0, 8) }}`;
  const botManaged = props.worker.controlState === "bot_managed";
  const takenOver = props.worker.controlState === "user_taken_over";

  const takeOver = async () => {
    props.onError(null);
    setPending("takeover");
    const result = await props.onTakeOver(props.worker.threadId, props.worker.environmentId);
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(null);
  };

  const handBack = async () => {
    if (props.bindingId === null) return;
    props.onError(null);
    setPending("handback");
    const result = await props.onHandBack({
      threadId: props.worker.threadId,
      botId: String(props.worker.botId),
      bindingId: props.bindingId,
      expectedVersion: props.worker.controlVersion,
      environmentId: props.worker.environmentId,
    });
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(null);
  };

  return (
    <View className="flex-row items-center gap-3 rounded-xl border border-border-subtle p-3">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open ${{ title }}, ${{ status: statusLabel }}`}
        onPress={props.onOpen}
        className="min-w-0 flex-1 gap-0.5 active:opacity-70"
      >
        <Text numberOfLines={1} className="font-t3-medium text-foreground">
          {title}
        </Text>
        <Text className="text-xs text-foreground-muted">{statusLabel}</Text>
      </Pressable>
      {botManaged ? (
        <Button
          label={gt`Take over`}
          size="compact"
          loading={pending === "takeover"}
          disabled={props.busy || pending !== null}
          onPress={() => void takeOver()}
        />
      ) : takenOver ? (
        <Button
          label={gt`Hand back`}
          size="compact"
          loading={pending === "handback"}
          disabled={props.busy || pending !== null || props.bindingId === null}
          onPress={() => void handBack()}
        />
      ) : (
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
      )}
    </View>
  );
}

function ItemRow(props: {
  readonly item: BotItemView;
  readonly comments: ReadonlyArray<BotCommentView>;
  readonly onUpdate: MobileBotHomeReturn["updateItem"];
  readonly onComment: MobileBotHomeReturn["addItemComment"];
}) {
  const gt = useGT();
  const [comment, setComment] = useState("");
  const [showComment, setShowComment] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const statusLabel = botItemStatusLabel(props.item.status);
  const statusActions: MenuAction[] = ITEM_STATUS_OPTIONS.map((status) => ({
    id: status,
    title: botItemStatusLabel(status),
    state: props.item.status === status ? "on" : undefined,
  }));

  const updateStatus = async (status: BotItemView["status"]) => {
    if (status === props.item.status) return;
    setBusy(status);
    setError(null);
    const result = await props.onUpdate({
      itemId: props.item.itemId,
      expectedVersion: props.item.version,
      status,
    });
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  const addComment = async () => {
    const body = comment.trim();
    if (body.length === 0) return;
    setBusy("comment");
    setError(null);
    const result = await props.onComment({ itemId: props.item.itemId, body });
    if (result !== null) {
      if (result.ok) setComment("");
      else setError(errorMessage(result));
    }
    setBusy(null);
  };

  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="flex-row items-start gap-2">
        <Text className="pt-0.5 text-xs font-t3-bold text-foreground-muted">
          #{props.item.number}
        </Text>
        <View className="min-w-0 flex-1 gap-1">
          <Text className="font-t3-medium text-foreground">{props.item.title}</Text>
          {props.item.doneMeans ? (
            <Text className="text-xs text-foreground-muted">
              {gt`Done when: ${{ doneMeans: props.item.doneMeans }}`}
            </Text>
          ) : null}
        </View>
        <Menu
          actions={statusActions}
          onPressAction={({ nativeEvent }) =>
            void updateStatus(nativeEvent.event as BotItemView["status"])
          }
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Change status, ${{ status: statusLabel }}`}
            disabled={busy !== null}
            className="min-h-11 flex-row items-center gap-1 rounded-full bg-subtle px-3 py-1 active:opacity-70"
          >
            <Text className="text-xs font-t3-medium text-foreground">{statusLabel}</Text>
            <SymbolView
              name="chevron.down"
              size={10}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        </Menu>
      </View>
      {props.comments.length > 0 ? (
        <View className="gap-1">
          {props.comments.map((entry) => (
            <View key={entry.commentId} className="rounded-lg bg-subtle px-2 py-1.5">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                {commentAuthorLabel(entry.authorKind, gt)}
              </Text>
              <Text selectable className="text-sm text-foreground">
                {entry.body}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {showComment ? (
        <View className="gap-2">
          <View className="flex-row gap-2">
            <AppTextInput
              accessibilityLabel={gt`Comment on ${{ title: props.item.title }}`}
              placeholder={gt`Add a comment`}
              value={comment}
              onChangeText={setComment}
              className="min-h-11 flex-1 py-2"
            />
            <Button
              label={gt`Comment`}
              size="compact"
              loading={busy === "comment"}
              disabled={busy !== null || comment.trim().length === 0}
              onPress={() => void addComment()}
            />
          </View>
          <Button
            label={gt`Close`}
            size="compact"
            tone="text"
            onPress={() => setShowComment(false)}
          />
        </View>
      ) : (
        <Button
          label={gt`Comment`}
          size="compact"
          tone="text"
          onPress={() => setShowComment(true)}
        />
      )}
    </View>
  );
}

function InProgressSection(props: {
  readonly items: ReadonlyArray<BotItemView>;
  readonly comments: Readonly<Record<string, ReadonlyArray<BotCommentView>>>;
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly workerBindingId: MobileBotHomeReturn["workerBindingId"];
  readonly onOpenWorker: (worker: MobileBotWorkerSummary) => void;
  readonly onTakeOver: MobileBotHomeReturn["takeOverThread"];
  readonly onHandBack: MobileBotHomeReturn["handBackThread"];
  readonly onCreateItem: MobileBotHomeReturn["createItem"];
  readonly onUpdateItem: MobileBotHomeReturn["updateItem"];
  readonly onComment: MobileBotHomeReturn["addItemComment"];
}) {
  const gt = useGT();
  const sortedWorkers = sortBotWorkersForProgress(activeBotWorkers(props.workers));
  const [showNewItem, setShowNewItem] = useState(false);
  const [title, setTitle] = useState("");
  const [doneMeans, setDoneMeans] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    const trimmed = title.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter an item title.`);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await props.onCreateItem({
      title: trimmed,
      ...(doneMeans.trim().length === 0 ? {} : { doneMeans: doneMeans.trim() }),
    });
    if (result !== null) {
      if (result.ok) {
        setTitle("");
        setDoneMeans("");
        setShowNewItem(false);
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(false);
  };

  return (
    <OrcaSection title={gt`In progress`}>
      {sortedWorkers.length === 0 && props.items.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`Nothing in progress right now.`}</Text>
      ) : (
        <View className="gap-3">
          {sortedWorkers.length > 0 ? (
            <View className="gap-2">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                {gt`Workers`}
              </Text>
              {sortedWorkers.map((worker) => (
                <WorkerRow
                  key={`${String(worker.environmentId)}:${String(worker.threadId)}`}
                  worker={worker}
                  bindingId={props.workerBindingId(
                    String(worker.environmentId),
                    String(worker.threadId),
                  )}
                  busy={busy}
                  onOpen={() => props.onOpenWorker(worker)}
                  onTakeOver={props.onTakeOver}
                  onHandBack={props.onHandBack}
                  onError={setError}
                />
              ))}
            </View>
          ) : null}
          {props.items.length > 0 ? (
            <View className="gap-2">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                {gt`Items`}
              </Text>
              {props.items.map((item) => (
                <ItemRow
                  key={item.itemId}
                  item={item}
                  comments={props.comments[item.itemId] ?? []}
                  onUpdate={props.onUpdateItem}
                  onComment={props.onComment}
                />
              ))}
            </View>
          ) : null}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {showNewItem ? (
        <View className="gap-2 rounded-xl bg-subtle p-3">
          <AppTextInput
            accessibilityLabel={gt`Item title`}
            placeholder={gt`What should be tracked?`}
            value={title}
            onChangeText={setTitle}
          />
          <AppTextInput
            accessibilityLabel={gt`Done means`}
            placeholder={gt`What counts as done? (optional)`}
            value={doneMeans}
            onChangeText={setDoneMeans}
          />
          <View className="flex-row gap-2">
            <Button
              label={gt`Add item`}
              icon="plus"
              size="compact"
              loading={busy}
              disabled={busy}
              onPress={() => void create()}
            />
            <Button
              label={gt`Cancel`}
              size="compact"
              tone="secondary"
              disabled={busy}
              onPress={() => setShowNewItem(false)}
            />
          </View>
        </View>
      ) : (
        <Button
          label={gt`Add item`}
          icon="plus"
          size="compact"
          tone="secondary"
          onPress={() => setShowNewItem(true)}
        />
      )}
    </OrcaSection>
  );
}

function WaitingSection(props: { readonly now: BotNowView | null }) {
  const gt = useGT();
  const waits = props.now?.passiveWaits ?? [];
  return (
    <OrcaSection
      title={gt`Waiting`}
      subtitle={waits.length === 0 ? gt`Nothing waiting in the background.` : undefined}
    >
      {waits.length > 0 ? (
        <View className="gap-2">
          {waits.map((wait) => (
            <View
              key={wait.key}
              className="flex-row items-center gap-2 rounded-xl bg-subtle px-3 py-2"
            >
              <SymbolView name="clock" size={14} tintColorClassName="accent-icon-muted" />
              <Text className="min-w-0 flex-1 text-sm text-foreground">{wait.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </OrcaSection>
  );
}

function HomeChatCard(props: {
  readonly chat: BotChatView | null;
  readonly onOpen: MobileBotHomeReturn["openHomeChat"];
  readonly onReset: MobileBotHomeReturn["resetHomeChat"];
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const [busy, setBusy] = useState<"open" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const thread = botChatThreadState(props.chat);
  const target = thread.target;
  const stuck = thread.locationState === "preparing" || thread.locationState === "failed";
  const stateLabel =
    props.chat === null
      ? gt`Not ready`
      : thread.locationState === "preparing"
        ? gt`Starting…`
        : thread.locationState === "failed"
          ? gt`Could not start`
          : thread.target === null
            ? gt`Not ready`
            : gt`Ready`;

  const open = async () => {
    setBusy("open");
    setError(null);
    const result = await props.onOpen();
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  const reset = () => {
    Dialog.confirm({
      title: gt`Reset home chat?`,
      message: gt`The current home chat is archived and a fresh home chat opens.`,
      confirmText: gt`Reset`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setBusy("reset");
          setError(null);
          const result = await props.onReset();
          if (result !== null && !result.ok) setError(errorMessage(result));
          setBusy(null);
        })();
      },
    });
  };

  return (
    <BotCard title={gt`Home chat`} subtitle={gt`Your bot's main conversation`}>
      <View className="gap-1 rounded-xl bg-subtle p-3">
        <Text className="font-t3-medium text-foreground">{props.chat?.title ?? gt`Home chat`}</Text>
        <Text className="text-xs text-foreground-muted">{stateLabel}</Text>
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <View className="flex-row flex-wrap gap-2">
        {target === null ? (
          <Button
            label={gt`Open home chat`}
            icon="bubble.left"
            size="compact"
            loading={busy === "open"}
            disabled={busy !== null}
            onPress={() => void open()}
          />
        ) : (
          <Button
            label={gt`Open thread`}
            icon="bubble.left"
            size="compact"
            disabled={busy !== null}
            onPress={() =>
              openThread({
                environmentId: String(target.environmentId),
                threadId: String(target.threadId),
              })
            }
          />
        )}
        {stuck ? (
          <Button
            label={gt`Retry`}
            icon="arrow.clockwise"
            size="compact"
            tone="secondary"
            loading={busy === "open"}
            disabled={busy !== null}
            onPress={() => void open()}
          />
        ) : null}
        <Button
          label={gt`Reset home chat`}
          icon="arrow.clockwise"
          size="compact"
          tone="secondary"
          loading={busy === "reset"}
          disabled={busy !== null}
          onPress={reset}
        />
      </View>
    </BotCard>
  );
}

function SideChatRow(props: {
  readonly chat: BotChatView;
  readonly busy: string | null;
  readonly onClose: (chatId: string) => void;
  readonly onRetry: (chatId: string) => void;
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const thread = botChatThreadState(props.chat);
  const target = thread.target;
  const stateLabel =
    thread.locationState === "preparing"
      ? gt`Starting…`
      : thread.locationState === "failed"
        ? gt`Could not start`
        : thread.locationState === "closed"
          ? gt`Closed`
          : thread.target === null
            ? gt`Not ready`
            : gt`Ready`;
  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="min-w-0 gap-0.5">
        <Text numberOfLines={1} className="font-t3-medium text-foreground">
          {props.chat.title ?? gt`Side chat`}
        </Text>
        <Text className="text-xs text-foreground-muted">{stateLabel}</Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        {target === null ? null : (
          <Button
            label={gt`Open thread`}
            size="compact"
            disabled={props.busy !== null}
            onPress={() =>
              openThread({
                environmentId: String(target.environmentId),
                threadId: String(target.threadId),
              })
            }
          />
        )}
        {thread.locationState === "failed" ? (
          <Button
            label={gt`Retry`}
            icon="arrow.clockwise"
            size="compact"
            tone="secondary"
            loading={props.busy === `ensure:${props.chat.chatId}`}
            disabled={props.busy !== null}
            onPress={() => props.onRetry(props.chat.chatId)}
          />
        ) : null}
        {props.chat.status === "open" ? (
          <Button
            label={gt`Close`}
            size="compact"
            tone="secondary"
            loading={props.busy === props.chat.chatId}
            disabled={props.busy !== null}
            onPress={() => props.onClose(props.chat.chatId)}
          />
        ) : null}
      </View>
    </View>
  );
}

function SideChatsCard(props: {
  readonly chats: ReadonlyArray<BotChatView>;
  readonly onOpen: MobileBotHomeReturn["openSideChat"];
  readonly onClose: MobileBotHomeReturn["closeSideChat"];
  readonly onEnsureReady: MobileBotHomeReturn["ensureChatReady"];
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = async () => {
    const trimmed = title.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter a title for the side chat.`);
      return;
    }
    setBusy("open");
    setError(null);
    const result = await props.onOpen(trimmed);
    if (result !== null) {
      if (result.ok) setTitle("");
      else setError(errorMessage(result));
    }
    setBusy(null);
  };

  const close = async (chatId: string) => {
    setBusy(chatId);
    setError(null);
    const result = await props.onClose(chatId);
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  const retry = async (chatId: string) => {
    setBusy(`ensure:${chatId}`);
    setError(null);
    const result = await props.onEnsureReady(chatId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    const target = botChatThreadState(result.value.chat).target;
    if (target !== null) {
      openThread({
        environmentId: String(target.environmentId),
        threadId: String(target.threadId),
      });
    }
  };

  return (
    <BotCard title={gt`Side chats`} subtitle={gt`Focused conversations with this bot`}>
      <View className="flex-row gap-2">
        <AppTextInput
          accessibilityLabel={gt`Side chat title`}
          placeholder={gt`What should this chat cover?`}
          value={title}
          onChangeText={setTitle}
          className="min-h-11 flex-1 py-2"
        />
        <Button
          label={gt`Start`}
          size="compact"
          loading={busy === "open"}
          disabled={busy !== null}
          onPress={() => void open()}
        />
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {props.chats.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No side chats yet. Start one to focus on something specific.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.chats.map((chat) => (
            <SideChatRow
              key={chat.chatId}
              chat={chat}
              busy={busy}
              onClose={(chatId) => void close(chatId)}
              onRetry={(chatId) => void retry(chatId)}
            />
          ))}
        </View>
      )}
    </BotCard>
  );
}

function GroupsCard(props: {
  readonly environmentId: EnvironmentId | null;
  readonly bots: ReadonlyArray<BotSummary>;
  readonly groups: ReadonlyArray<BotGroupView>;
  readonly selectedGroupId: string | null;
  readonly threads: ReadonlyArray<BotGroupThreadView>;
  readonly threadsCursor: string | null;
  readonly threadsLoading: boolean;
  readonly threadsError: string | null;
  readonly messages: ReadonlyArray<BotGroupMessageView>;
  readonly messagesHasMoreOlder: boolean;
  readonly messagesLoading: boolean;
  readonly messagesError: string | null;
  readonly selectedThreadId: string | null;
  readonly runStop: BotGroupRunStopView | null;
  readonly onSelectGroup: MobileBotHomeReturn["selectGroup"];
  readonly onSelectThread: MobileBotHomeReturn["selectGroupThread"];
  readonly onCreate: MobileBotHomeReturn["createGroup"];
  readonly onNewThread: MobileBotHomeReturn["createGroupThread"];
  readonly onSend: MobileBotHomeReturn["sendGroupMessage"];
  readonly onStop: MobileBotHomeReturn["stopGroupRun"];
  readonly onLoadMoreThreads: MobileBotHomeReturn["loadMoreGroupThreads"];
  readonly onLoadEarlier: MobileBotHomeReturn["loadEarlierGroupMessages"];
}) {
  const gt = useGT();
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [name, setName] = useState("");
  const [memberIds, setMemberIds] = useState<ReadonlyArray<string>>([]);
  const [threadTitle, setThreadTitle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedGroup = props.groups.find((group) => group.id === props.selectedGroupId) ?? null;
  const draftScope =
    props.environmentId === null || selectedGroup === null || props.selectedThreadId === null
      ? null
      : {
          environmentId: props.environmentId,
          groupId: selectedGroup.id,
          threadId: props.selectedThreadId,
        };
  const message = useSyncExternalStore(
    botGroupDrafts.subscribe,
    () => botGroupDrafts.get(draftScope),
    () => "",
  );

  const toggleMember = (botId: string) => {
    setMemberIds((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  };

  const createGroup = async () => {
    setBusy("group");
    setError(null);
    setNotice(null);
    const result = await props.onCreate({ name, memberBotIds: memberIds });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setName("");
    setMemberIds([]);
    setShowNewGroup(false);
    setNotice(gt`Created group ${{ name: result.value.group.name }}.`);
  };

  const createThread = async () => {
    if (selectedGroup === null) return;
    setBusy("thread");
    setError(null);
    setNotice(null);
    const result = await props.onNewThread({ groupId: selectedGroup.id, title: threadTitle });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setThreadTitle("");
    setNotice(gt`Started thread ${{ title: result.value.thread.title }}.`);
  };

  const send = async () => {
    if (selectedGroup === null || props.selectedThreadId === null || draftScope === null) return;
    setBusy("send");
    setError(null);
    setNotice(null);
    const result = await props.onSend({
      groupId: selectedGroup.id,
      threadId: props.selectedThreadId,
      text: message,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    // The room that was sent from, even if another room opened while the send was in flight.
    botGroupDrafts.clear(draftScope);
    setNotice(gt`Message sent.`);
  };

  const stop = async () => {
    if (selectedGroup === null || props.selectedThreadId === null) return;
    setBusy("stop");
    setError(null);
    setNotice(null);
    const result = await props.onStop({
      groupId: selectedGroup.id,
      threadId: props.selectedThreadId,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Stopped the current replies.`);
  };

  return (
    <BotCard title={gt`Group chats`} subtitle={gt`Talk with several bots in one shared thread`}>
      {props.groups.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`No group chats yet.`}</Text>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8 }}
        >
          {props.groups.map((group) => (
            <Chip
              key={group.id}
              size="small"
              label={group.name}
              selected={group.id === selectedGroup?.id}
              disabled={busy !== null}
              onPress={() => {
                props.onSelectGroup(group.id);
                setError(null);
                setNotice(null);
              }}
            />
          ))}
        </ScrollView>
      )}

      {selectedGroup === null ? null : (
        <View className="gap-3 rounded-xl border border-border-subtle p-3">
          <Text numberOfLines={1} className="font-t3-medium text-foreground">
            {selectedGroup.name}
          </Text>
          {props.threads.length > 0 ? (
            <View className="flex-row flex-wrap items-center gap-2">
              {props.threads.map((thread) => (
                <Chip
                  key={thread.id}
                  size="small"
                  label={thread.title}
                  selected={thread.id === props.selectedThreadId}
                  disabled={busy !== null}
                  onPress={() => {
                    props.onSelectThread(thread.id);
                    setError(null);
                    setNotice(null);
                  }}
                />
              ))}
              {props.threadsCursor === null ? null : (
                <Button
                  label={props.threadsLoading ? gt`Loading…` : gt`More threads`}
                  size="compact"
                  tone="secondary"
                  loading={props.threadsLoading}
                  disabled={props.threadsLoading || busy !== null}
                  onPress={() => void props.onLoadMoreThreads()}
                />
              )}
            </View>
          ) : props.threadsLoading ? (
            <View className="items-center py-2">
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            </View>
          ) : (
            <Text className="text-xs text-foreground-muted">
              {gt`No threads yet. Start one below.`}
            </Text>
          )}
          {props.threadsError !== null ? (
            <Notice tone="danger" message={props.threadsError} />
          ) : null}

          {props.selectedThreadId === null ? null : (
            <View className="gap-2">
              {props.messages.length > 0 ? (
                <View className="gap-2">
                  {props.messagesHasMoreOlder ? (
                    <Button
                      label={props.messagesLoading ? gt`Loading…` : gt`Load earlier`}
                      size="compact"
                      tone="secondary"
                      loading={props.messagesLoading}
                      disabled={props.messagesLoading}
                      onPress={() => void props.onLoadEarlier()}
                    />
                  ) : null}
                  {props.messages.map((entry) => (
                    <View key={entry.id} className="gap-0.5 rounded-xl bg-subtle px-3 py-2">
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        {entry.senderKind === "user" ? gt`You` : gt`Bot`}
                      </Text>
                      <Text selectable className="text-sm text-foreground">
                        {entry.text}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : props.messagesLoading ? (
                <View className="items-center py-2">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                </View>
              ) : (
                <Text className="text-xs text-foreground-muted">{gt`No messages yet.`}</Text>
              )}
              {props.messagesError !== null ? (
                <Notice tone="danger" message={props.messagesError} />
              ) : null}
              <AppTextInput
                accessibilityLabel={gt`Group message`}
                placeholder={gt`Message the group`}
                multiline
                value={message}
                onChangeText={(text) => {
                  if (draftScope !== null) botGroupDrafts.set(draftScope, text);
                }}
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label={gt`Send`}
                  size="compact"
                  loading={busy === "send"}
                  disabled={busy !== null || message.trim().length === 0}
                  onPress={() => void send()}
                />
                <Button
                  label={gt`Stop replies`}
                  size="compact"
                  tone="secondary"
                  loading={busy === "stop"}
                  disabled={busy !== null}
                  onPress={() => void stop()}
                />
              </View>
              <Text className="text-xs text-foreground-muted">
                {gt`Group messages always come from you. Mention a bot with @ to ask only that bot.`}
              </Text>
            </View>
          )}

          <View className="flex-row gap-2">
            <AppTextInput
              accessibilityLabel={gt`New group thread title`}
              placeholder={gt`New thread title`}
              value={threadTitle}
              onChangeText={setThreadTitle}
              className="min-h-11 flex-1 py-2"
            />
            <Button
              label={gt`New thread`}
              icon="plus"
              size="compact"
              tone="secondary"
              loading={busy === "thread"}
              disabled={busy !== null}
              onPress={() => void createThread()}
            />
          </View>
        </View>
      )}

      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      {props.runStop === null ? null : (
        <Text className="text-xs text-foreground-muted">{gt`Stopped the current replies.`}</Text>
      )}

      {showNewGroup ? (
        <View className="gap-2 rounded-xl bg-subtle p-3">
          <AppTextInput
            accessibilityLabel={gt`Group room name`}
            placeholder={gt`Room name`}
            value={name}
            onChangeText={setName}
          />
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {gt`Choose bots to include`}
          </Text>
          {props.bots.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {gt`No bots are available to add yet.`}
            </Text>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {props.bots.map((bot) => {
                const botId = String(bot.id);
                return (
                  <Chip
                    key={botId}
                    size="small"
                    label={bot.name}
                    selected={memberIds.includes(botId)}
                    disabled={busy !== null}
                    onPress={() => toggleMember(botId)}
                  />
                );
              })}
            </View>
          )}
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Create group`}
              icon="plus"
              size="compact"
              loading={busy === "group"}
              disabled={busy !== null}
              onPress={() => void createGroup()}
            />
            <Button
              label={gt`Cancel`}
              size="compact"
              tone="secondary"
              disabled={busy !== null}
              onPress={() => setShowNewGroup(false)}
            />
          </View>
        </View>
      ) : (
        <Button
          label={gt`New group`}
          icon="plus"
          size="compact"
          tone="secondary"
          onPress={() => setShowNewGroup(true)}
        />
      )}
    </BotCard>
  );
}

function MemoryCard(props: {
  readonly path: BotMemoryFileName;
  readonly onPathChange: (path: BotMemoryFileName) => void;
  readonly memory: MobileBotMemoryReturn;
}) {
  const gt = useGT();
  const { memory } = props;
  const conflict = memory.conflict;
  return (
    <BotCard
      title={gt`Memory & SOUL`}
      subtitle={gt`What this bot remembers and how it should behave`}
    >
      <View className="flex-row gap-2">
        {BOT_MEMORY_FILES.map((file) => (
          <Chip
            key={file}
            size="small"
            label={file}
            selected={props.path === file}
            onPress={() => props.onPathChange(file)}
          />
        ))}
      </View>
      {memory.error !== null ? <Notice tone="danger" message={memory.error} /> : null}
      {conflict !== null ? (
        <View className="gap-2 rounded-xl border border-danger-border bg-danger p-3">
          <Text className="text-sm font-t3-medium text-danger-foreground">
            {gt`Version conflict`}
          </Text>
          <Text className="text-xs text-danger-foreground">
            {gt`This file changed on another device. Your draft is kept; reload to see the latest file.`}
          </Text>
          <Button
            label={gt`Reload file`}
            size="compact"
            tone="secondary"
            onPress={memory.refresh}
          />
        </View>
      ) : null}
      {memory.loading && memory.file === null ? (
        <View className="items-center py-4">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : (
        <>
          <AppTextInput
            accessibilityLabel={gt`${{ path: props.path }} content`}
            multiline
            textAlignVertical="top"
            value={memory.draft}
            onChangeText={memory.setDraft}
            className="min-h-40 font-mono text-sm"
          />
          <View className="flex-row flex-wrap items-center gap-2">
            <Button
              label={memory.saving ? gt`Saving…` : gt`Save ${{ path: props.path }}`}
              tone="primary"
              size="compact"
              loading={memory.saving}
              disabled={memory.saving || memory.loading}
              onPress={() => void memory.save(memory.draft)}
            />
            <Button
              label={gt`Reload`}
              size="compact"
              tone="secondary"
              disabled={memory.saving}
              onPress={memory.refresh}
            />
            <Text className="text-xs text-foreground-muted">
              {memory.file === null || memory.file.revision === 0
                ? gt`Not written yet`
                : gt`Revision ${{ revision: String(memory.file.revision) }}`}
            </Text>
          </View>
        </>
      )}
      <View className="gap-2">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Revision history`}
        </Text>
        {memory.revisions.length === 0 ? (
          <Text className="text-sm text-foreground-muted">
            {gt`No saved revisions for this file yet.`}
          </Text>
        ) : (
          memory.revisions.map((revision) => (
            <View
              key={revision.revision}
              className="flex-row items-center gap-3 rounded-xl border border-border-subtle p-3"
            >
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-medium text-foreground">
                  {gt`v${{ revision: String(revision.revision) }} · ${{ kind: memoryRevisionKindLabel(revision.kind, gt) }}`}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {formatRevisionTime(revision.createdAt)}
                </Text>
                {revision.revertedFromRevision !== null ? (
                  <Text className="text-xs text-foreground-muted">
                    {gt`Reverted v${{ revision: String(revision.revertedFromRevision) }}`}
                  </Text>
                ) : null}
              </View>
              <Button
                label={gt`Undo`}
                size="compact"
                tone="secondary"
                loading={memory.undoingRevision === revision.revision}
                disabled={memory.undoingRevision !== null}
                onPress={() => void memory.undo(revision.revision)}
              />
            </View>
          ))
        )}
      </View>
    </BotCard>
  );
}

function HomeWriteIntentsCard(props: {
  readonly intents: ReadonlyArray<BotHomeWriteIntentView>;
  readonly closedIntents: ReadonlyArray<BotHomeWriteIntentView>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly onRetry: MobileBotHomeReturn["retryHomeWriteIntent"];
  readonly onAbandon: MobileBotHomeReturn["abandonHomeWriteIntent"];
  readonly onLoadClosed: MobileBotHomeReturn["loadClosedHomeWriteIntents"];
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const canOperate = useEnvironmentScope(props.localEnvironmentId, AuthOrchestrationOperateScope);
  const [busyIntentId, setBusyIntentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const [closedLoading, setClosedLoading] = useState(false);
  const [closedError, setClosedError] = useState<string | null>(null);

  const loadClosed = async () => {
    setClosedLoading(true);
    setClosedError(null);
    const result = await props.onLoadClosed();
    setClosedLoading(false);
    if (result === null) return;
    if (!result.ok) setClosedError(result.error.message);
  };

  const toggleClosed = () => {
    const next = !closedOpen;
    setClosedOpen(next);
    if (next) void loadClosed();
  };

  const retry = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await props.onRetry(intent.intentId);
    setBusyIntentId(null);
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentRetryNotice(result.value.intent, resolve));
  };

  const runAbandon = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await props.onAbandon(intent.intentId);
    setBusyIntentId(null);
    if (result === null) return;
    if (!result.ok) {
      // A server refusal (for example, already committed) is shown verbatim.
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentAbandonNotice(result.value.intent, resolve));
  };

  const confirmAbandon = (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    Dialog.confirm({
      title: botHomeWriteIntentAbandonLabel(resolve),
      message: botHomeWriteIntentAbandonCopy(resolve),
      confirmText: botHomeWriteIntentAbandonLabel(resolve),
      destructive: true,
      onConfirm: () => {
        void runAbandon(intent);
      },
    });
  };

  return (
    <BotCard
      title={gt`Pending Home writes`}
      subtitle={gt`Writes proposed from another machine or a tool that Home has not accepted yet`}
    >
      <Text className="text-xs text-foreground-muted">
        {gt`Retrying reuses the same request id, so Home applies the change at most once.`}
      </Text>
      <Button
        label={gt`Refresh`}
        icon="arrow.clockwise"
        tone="secondary"
        disabled={busyIntentId !== null}
        onPress={props.onRefresh}
      />
      {actionError !== null ? <Notice tone="danger" message={actionError} /> : null}
      {actionNotice !== null ? (
        <Notice message={actionNotice} onDismiss={() => setActionNotice(null)} />
      ) : null}
      {props.intents.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`No pending Home writes.`}</Text>
      ) : (
        props.intents.map((intent) => {
          const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
          const unverified = botHomeWriteIntentUnverifiedCommitNotice(intent.lastError, resolve);
          const busy = busyIntentId === intent.intentId;
          return (
            <View
              key={intent.intentId}
              className="gap-2 rounded-xl border border-border-subtle p-3"
            >
              <View className="flex-row flex-wrap items-center gap-2">
                <Chip size="small" label={intent.path} />
                <Chip size="small" label={botHomeWriteIntentStatusLabel(intent.status, resolve)} />
                <Chip size="small" label={botHomeWriteIntentSourceLabel(intent.source, resolve)} />
              </View>
              <Text
                selectable
                className="rounded-xl bg-subtle p-3 font-mono text-xs text-foreground"
              >
                {intent.content}
              </Text>
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Base version ${{ version: String(intent.baseVersion) }} · Attempts ${{ count: String(intent.attemptCount) }}`}
              </Text>
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Request id: ${{ id: intent.clientRequestId }}`}
              </Text>
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Execution environment: ${{ id: intent.executionEnvironmentId }}`}
              </Text>
              {intent.status === "conflict" ? (
                <View className="gap-1 rounded-xl border border-danger-border bg-danger p-3">
                  <Text className="text-sm font-t3-medium text-danger-foreground">
                    {gt`Home was not overwritten`}
                  </Text>
                  <Text className="text-xs text-danger-foreground">
                    {botHomeWriteIntentConflictReasonBody(intent.conflictReason, resolve)}
                  </Text>
                </View>
              ) : null}
              {lastError !== null ? (
                <Text selectable className="text-xs text-danger-foreground">
                  {lastError}
                </Text>
              ) : null}
              {unverified !== null ? <Notice tone="danger" message={unverified} /> : null}
              {canOperate ? (
                <View className="gap-2">
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      label={botHomeWriteIntentRetryLabel(resolve)}
                      icon="arrow.clockwise"
                      tone="secondary"
                      loading={busy}
                      disabled={busyIntentId !== null || intent.status !== "pending"}
                      onPress={() => void retry(intent)}
                    />
                    <Button
                      label={botHomeWriteIntentAbandonLabel(resolve)}
                      tone="danger"
                      loading={busy}
                      disabled={busyIntentId !== null}
                      onPress={() => confirmAbandon(intent)}
                    />
                  </View>
                  <Text className="text-xs text-foreground-muted">
                    {botHomeWriteIntentAbandonCopy(resolve)}
                  </Text>
                </View>
              ) : (
                <Text className="text-xs text-foreground-muted">
                  {gt`Retrying or abandoning a write needs permission to operate this environment.`}
                </Text>
              )}
            </View>
          );
        })
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Recently closed`}
        accessibilityState={{ expanded: closedOpen }}
        onPress={toggleClosed}
        className="min-h-10 flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle px-3 py-2 active:opacity-70"
      >
        <Text className="font-t3-medium text-foreground">{gt`Recently closed`}</Text>
        {closedLoading ? (
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        ) : (
          <SymbolView
            name={closedOpen ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        )}
      </Pressable>
      {closedOpen ? (
        <View className="gap-2">
          <Text className="text-xs text-foreground-muted">
            {gt`Read-only history of Home writes that were committed or stopped. Nothing here can be retried or abandoned.`}
          </Text>
          {closedError !== null ? <Notice tone="danger" message={closedError} /> : null}
          {closedLoading && props.closedIntents.length === 0 ? (
            <Text className="text-sm text-foreground-muted">{gt`Loading closed Home writes…`}</Text>
          ) : props.closedIntents.length === 0 ? (
            <Text className="text-sm text-foreground-muted">{gt`No closed Home writes.`}</Text>
          ) : (
            props.closedIntents.map((intent) => {
              const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
              const abandoned = botHomeWriteIntentAbandonReasonNotice(intent.lastError, resolve);
              const unverified = botHomeWriteIntentUnverifiedCommitNotice(
                intent.lastError,
                resolve,
              );
              const committedRevision = botHomeWriteIntentCommittedRevisionLabel(
                intent.committedRevision,
                resolve,
              );
              return (
                <View
                  key={intent.intentId}
                  className="gap-2 rounded-xl border border-border-subtle p-3"
                >
                  <View className="flex-row flex-wrap items-center gap-2">
                    <Chip size="small" label={intent.path} />
                    <Chip
                      size="small"
                      label={botHomeWriteIntentStatusLabel(intent.status, resolve)}
                    />
                    <Chip
                      size="small"
                      label={botHomeWriteIntentSourceLabel(intent.source, resolve)}
                    />
                  </View>
                  {committedRevision !== null ? (
                    <Text selectable className="text-xs text-foreground">
                      {committedRevision}
                    </Text>
                  ) : null}
                  <Text
                    selectable
                    className="rounded-xl bg-subtle p-3 font-mono text-xs text-foreground"
                  >
                    {intent.content}
                  </Text>
                  {abandoned !== null ? (
                    <Text selectable className="text-xs text-foreground-muted">
                      {abandoned}
                    </Text>
                  ) : null}
                  {lastError !== null ? (
                    <Text selectable className="text-xs text-danger-foreground">
                      {lastError}
                    </Text>
                  ) : null}
                  {unverified !== null ? <Notice tone="danger" message={unverified} /> : null}
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Updated: ${{ time: new Date(intent.updatedAt).toLocaleString() }}`}
                  </Text>
                </View>
              );
            })
          )}
        </View>
      ) : null}
    </BotCard>
  );
}

/**
 * Results that finished but never reached their chat. Read-only: `deliveryState` says whether a
 * retry is still owed, or automatic delivery gave up and only a person can decide.
 */
function UndeliveredResultsCard(props: {
  readonly results: ReadonlyArray<BotUndeliveredResultView>;
}) {
  const gt = useGT();
  return (
    <BotCard
      title={gt`Results that never arrived`}
      subtitle={gt`Finished work whose reply did not reach its chat`}
    >
      {props.results.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`Every finished result reached its chat.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.results.map((result) => {
            const body = botUndeliveredResultBody(result);
            return (
              <View
                key={result.outcomeId}
                className="gap-1.5 rounded-xl border border-border-subtle p-3"
              >
                <View className="flex-row flex-wrap items-center gap-2">
                  <Chip
                    size="small"
                    label={botUndeliveredDeliveryLabel(result.deliveryState)}
                    selected={result.deliveryState === "waiting_for_review"}
                  />
                  <Chip size="small" label={botUndeliveredResultStateLabel(result.resultState)} />
                </View>
                <Text selectable className="text-xs text-foreground-muted">
                  {formatMoment(result.updatedAt) ?? result.updatedAt}
                </Text>
                {body === null ? (
                  <Text className="text-sm text-foreground-muted">
                    {gt`No result text was kept.`}
                  </Text>
                ) : (
                  <Text selectable className="text-sm text-foreground">
                    {body}
                  </Text>
                )}
                {result.errorCode === null ? null : (
                  <Text selectable className="text-xs text-foreground-muted">
                    {result.errorCode}
                  </Text>
                )}
              </View>
            );
          })}
        </View>
      )}
    </BotCard>
  );
}

function ActionsCard(props: {
  readonly actions: ReadonlyArray<BotActionTraceView>;
  readonly onRecheck: MobileBotHomeReturn["recheckAction"];
}) {
  const gt = useGT();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const recheck = async (actionId: string) => {
    setBusy(actionId);
    setError(null);
    setNotice(null);
    const result = await props.onRecheck(actionId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      result.value.resolved
        ? gt`The action is settled.`
        : gt`The action is still unconfirmed; its target cannot prove what happened.`,
    );
  };

  return (
    <BotCard title={gt`Actions & recovery`} subtitle={gt`Recent activity and recovery checks`}>
      {props.actions.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No bot actions are recorded yet.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.actions.map((action) => (
            <View
              key={action.actionId}
              className="gap-2 rounded-xl border border-border-subtle p-3"
            >
              <View className="flex-row items-start gap-2">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text numberOfLines={1} className="font-t3-medium text-foreground">
                    {action.commandType}
                  </Text>
                  <Text selectable className="text-xs text-foreground-muted">
                    {botActionTraceChain(action)}
                  </Text>
                </View>
                <Chip
                  size="small"
                  label={botActionStatusLabel(action.status)}
                  selected={action.status === "frozen_unknown"}
                />
              </View>
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Attempt ${{ attempt: String(action.attemptNumber) }}`}
                {` · ${formatMoment(action.updatedAt) ?? action.updatedAt}`}
              </Text>
              {action.lastError === null ? null : (
                <Notice tone="danger" message={action.lastError} />
              )}
              {action.status === "frozen_unknown" ? (
                <Button
                  label={gt`Recheck`}
                  icon="arrow.clockwise"
                  size="compact"
                  loading={busy === action.actionId}
                  disabled={busy !== null}
                  onPress={() => void recheck(action.actionId)}
                />
              ) : null}
            </View>
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </BotCard>
  );
}

const BOT_CONNECTOR_PLATFORMS: ReadonlyArray<BotConnectorPlatform> = ["telegram", "lark"];

function ConnectorsCard(props: {
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly serverBaseUrl: string | null;
  readonly accounts: ReadonlyArray<BotConnectorAccountSummary>;
  readonly onConnect: MobileBotHomeReturn["connectConnector"];
  readonly onDisconnect: MobileBotHomeReturn["disconnectConnector"];
}) {
  const gt = useGT();
  const [platform, setPlatform] = useState<BotConnectorPlatform>("telegram");
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [botToken, setBotToken] = useState("");
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [verificationToken, setVerificationToken] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const [appIdError, setAppIdError] = useState<string | null>(null);
  const [appSecretError, setAppSecretError] = useState<string | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [allowedSenderIds, setAllowedSenderIds] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- write-only secrets must not survive a bot, environment or platform change, or a closed screen
  useEffect(() => {
    const secretScope = `${props.botId ?? ""}:${String(props.environmentId ?? "")}:${platform}`;
    return () => {
      if (secretScope.length === 0) return;
      setBotToken("");
      setAppSecret("");
      setVerificationToken("");
      setSigningSecret("");
      setAppIdError(null);
      setAppSecretError(null);
      setVerificationError(null);
      setCopiedWebhook(false);
    };
  }, [props.botId, props.environmentId, platform]);

  const larkWebhookUrl =
    platform === "lark" ? botLarkWebhookUrl(accountId, props.serverBaseUrl) : null;

  const copyWebhookUrl = async () => {
    if (larkWebhookUrl === null) return;
    await Clipboard.setStringAsync(larkWebhookUrl).catch(() => undefined);
    setCopiedWebhook(true);
  };

  const connect = async () => {
    if (props.botId === null) {
      setError(gt`Open a saved bot before connecting an account.`);
      return;
    }
    if (platform === "lark") {
      const missingAppId = appId.trim().length === 0;
      const missingAppSecret = appSecret.trim().length === 0;
      const missingVerification = verificationToken.trim().length === 0;
      if (missingAppId || missingAppSecret || missingVerification) {
        setError(null);
        setAppIdError(missingAppId ? gt`Enter the Lark app ID.` : null);
        setAppSecretError(missingAppSecret ? gt`Enter the Lark app secret.` : null);
        setVerificationError(missingVerification ? gt`Enter the Lark verification token.` : null);
        return;
      }
    }
    setAppIdError(null);
    setAppSecretError(null);
    setVerificationError(null);
    setBusy("connect");
    setError(null);
    const senderIds = allowedSenderIds
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const pending = props.onConnect({
      botId: props.botId,
      platform,
      accountId,
      displayName,
      pairingCode,
      allowedSenderIds: senderIds,
      credentials:
        platform === "telegram"
          ? { botToken }
          : { appId, appSecret, verificationToken, signingSecret },
    });
    const result = await pending;
    if (result !== null) {
      if (result.ok) {
        // Secrets are write-only: only clear after the server accepted them.
        setBotToken("");
        setAppSecret("");
        setVerificationToken("");
        setSigningSecret("");
        setAccountId("");
        setDisplayName("");
        setAppId("");
        setPairingCode("");
        setAllowedSenderIds("");
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  const disconnect = (account: BotConnectorAccountSummary) => {
    Dialog.confirm({
      title: gt`Disconnect ${{ name: account.displayName }}?`,
      message: gt`This bot stops sending and receiving messages through this account.`,
      confirmText: gt`Disconnect`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setBusy(account.accountId);
          setError(null);
          const result = await props.onDisconnect({
            platform: account.platform,
            accountId: account.accountId,
          });
          if (result !== null && !result.ok) setError(errorMessage(result));
          setBusy(null);
        })();
      },
    });
  };

  return (
    <BotCard title={gt`Connectors`} subtitle={gt`Telegram and Lark accounts linked to this bot`}>
      {props.accounts.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No connector accounts are linked to this bot yet.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.accounts.map((account) => (
            <View
              key={`${account.platform}:${account.accountId}`}
              className="flex-row items-center gap-3 rounded-xl border border-border-subtle p-3"
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="font-t3-medium text-foreground">
                  {account.displayName.trim().length > 0
                    ? account.displayName
                    : account.externalAccountId}
                </Text>
                <Text selectable className="text-xs text-foreground-muted">
                  {gt`${{ platform: connectorPlatformLabel(account.platform, gt) }} · ${{ status: botConnectorStatusLabel(account.status) }}`}
                </Text>
              </View>
              {botConnectorAccountCanDisconnect(account.status) ? (
                <Button
                  label={gt`Disconnect`}
                  tone="secondary"
                  loading={busy === account.accountId}
                  disabled={busy !== null}
                  onPress={() => disconnect(account)}
                />
              ) : null}
            </View>
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Connect account`}
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {BOT_CONNECTOR_PLATFORMS.map((option) => (
            <BotPill
              key={option}
              label={option === "telegram" ? gt`Telegram` : gt`Lark`}
              selected={platform === option}
              disabled={busy !== null}
              onPress={() => {
                setPlatform(option);
                setVerificationError(null);
              }}
            />
          ))}
        </View>
        <View className="gap-1">
          <AppTextInput
            accessibilityLabel={gt`Connector account ID`}
            placeholder={gt`Account ID`}
            autoCapitalize="none"
            autoCorrect={false}
            value={accountId}
            onChangeText={(value) => {
              setAccountId(value);
              setCopiedWebhook(false);
            }}
          />
          <Text className="text-xs text-foreground-muted">
            {gt`Short label used in the webhook URL path.`}
          </Text>
        </View>
        {platform === "telegram" ? (
          <View className="gap-1">
            <AppTextInput
              accessibilityLabel={gt`Telegram bot token`}
              placeholder={gt`Bot token`}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={botToken}
              onChangeText={setBotToken}
            />
            <Text className="text-xs text-foreground-muted">
              {gt`Paste the token from @BotFather in Telegram.`}
            </Text>
          </View>
        ) : (
          <View className="gap-2">
            <View className="gap-1">
              <AppTextInput
                accessibilityLabel={gt`Lark App ID`}
                placeholder={gt`App ID (required)`}
                autoCapitalize="none"
                autoCorrect={false}
                value={appId}
                onChangeText={(value) => {
                  setAppId(value);
                  setAppIdError(null);
                }}
              />
              {appIdError === null ? null : (
                <Text className="text-xs text-danger-foreground">{appIdError}</Text>
              )}
            </View>
            <View className="gap-1">
              <AppTextInput
                accessibilityLabel={gt`Lark App secret`}
                placeholder={gt`App secret (required)`}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={appSecret}
                onChangeText={(value) => {
                  setAppSecret(value);
                  setAppSecretError(null);
                }}
              />
              {appSecretError === null ? null : (
                <Text className="text-xs text-danger-foreground">{appSecretError}</Text>
              )}
            </View>
            <View className="gap-1">
              <AppTextInput
                accessibilityLabel={gt`Lark verification token`}
                placeholder={gt`Verification token (required)`}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={verificationToken}
                onChangeText={(value) => {
                  setVerificationToken(value);
                  setVerificationError(null);
                }}
              />
              {verificationError === null ? null : (
                <Text className="text-xs text-danger-foreground">{verificationError}</Text>
              )}
            </View>
            {larkWebhookUrl === null ? null : (
              <View className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3">
                <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                  {gt`Lark webhook URL`}
                </Text>
                <Text selectable className="text-xs text-foreground">
                  {larkWebhookUrl}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={copiedWebhook ? gt`Webhook URL copied` : gt`Copy webhook URL`}
                  onPress={() => void copyWebhookUrl()}
                  className="min-h-11 flex-row items-center gap-2 self-start rounded-full bg-subtle px-3.5 active:opacity-70"
                >
                  <SymbolView
                    name={copiedWebhook ? "checkmark" : "doc.on.doc"}
                    size={14}
                    tintColorClassName="accent-icon"
                  />
                  <Text className="text-sm font-t3-medium text-foreground">
                    {copiedWebhook ? gt`Copied` : gt`Copy`}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Advanced connector options`}
          accessibilityState={{ expanded: advancedOpen }}
          disabled={busy !== null}
          onPress={() => setAdvancedOpen((open) => !open)}
          className="min-h-11 flex-row items-center justify-between gap-2 active:opacity-70"
        >
          <Text className="text-sm text-foreground-muted">{gt`Advanced`}</Text>
          <SymbolView
            name={advancedOpen ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        </Pressable>
        {advancedOpen ? (
          <View className="gap-2">
            <AppTextInput
              accessibilityLabel={gt`Connector display name`}
              placeholder={gt`Display name (optional)`}
              value={displayName}
              onChangeText={setDisplayName}
            />
            <AppTextInput
              accessibilityLabel={gt`Pairing code`}
              placeholder={gt`Pairing code (optional)`}
              autoCapitalize="none"
              autoCorrect={false}
              value={pairingCode}
              onChangeText={setPairingCode}
            />
            <AppTextInput
              accessibilityLabel={gt`Allowed sender IDs`}
              placeholder={gt`Allowed sender IDs (comma separated)`}
              autoCapitalize="none"
              autoCorrect={false}
              value={allowedSenderIds}
              onChangeText={setAllowedSenderIds}
            />
            {platform === "lark" ? (
              <AppTextInput
                accessibilityLabel={gt`Lark signing secret`}
                placeholder={gt`Signing secret (optional)`}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                value={signingSecret}
                onChangeText={setSigningSecret}
              />
            ) : null}
          </View>
        ) : null}
        <Button
          label={gt`Connect`}
          loading={busy === "connect"}
          disabled={busy !== null || props.botId === null || accountId.trim().length === 0}
          onPress={() => void connect()}
        />
      </View>
    </BotCard>
  );
}

type BotProfileUpdateInput = {
  readonly name?: string | undefined;
  readonly position?: number | null | undefined;
  readonly pinned?: boolean | null | undefined;
  readonly folderId?: string | null | undefined;
};

function SuggestionsSection(props: {
  readonly suggestions: ReadonlyArray<BotSuggestionView>;
  readonly environmentId: EnvironmentId | null;
  readonly homeChat: BotChatView | null;
  readonly onOpenHomeChat: MobileBotHomeReturn["openHomeChat"];
  readonly onAccept: MobileBotHomeReturn["acceptSuggestion"];
  readonly onDismiss: MobileBotHomeReturn["dismissSuggestion"];
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<{
    readonly title: string;
    readonly startedThreadId: ThreadId | null;
  } | null>(null);
  if (props.suggestions.length === 0) return null;

  const openStarted = async (startedThreadId: ThreadId | null) => {
    if (startedThreadId !== null && props.environmentId !== null) {
      openThread({
        environmentId: String(props.environmentId),
        threadId: String(startedThreadId),
      });
      return;
    }
    const currentTarget = botChatThreadState(props.homeChat).target;
    if (currentTarget !== null) {
      openThread({
        environmentId: String(currentTarget.environmentId),
        threadId: String(currentTarget.threadId),
      });
      return;
    }
    const result = await props.onOpenHomeChat();
    if (result === null || !result.ok) return;
    const target = botChatThreadState(result.value.chat).target;
    if (target === null) return;
    openThread({
      environmentId: String(target.environmentId),
      threadId: String(target.threadId),
    });
  };

  const start = async (suggestion: BotSuggestionView) => {
    setBusy(`start:${suggestion.suggestionId}`);
    setError(null);
    const result = await props.onAccept(suggestion.suggestionId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setStarted({
      title: suggestion.title,
      startedThreadId: result.startedThreadId,
    });
  };

  const dismiss = async (suggestionId: string) => {
    setBusy(`dismiss:${suggestionId}`);
    setError(null);
    const result = await props.onDismiss(suggestionId);
    setBusy(null);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  return (
    <BotCard title={gt`Suggestions`} subtitle={gt`Next steps your bot found for you`}>
      {started === null ? null : (
        <View className="gap-2 rounded-xl border border-border bg-card p-3">
          <Text className="text-sm font-t3-medium text-foreground">
            {gt`Started "${{ title: started.title }}"`}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open chat`}
            onPress={() => void openStarted(started.startedThreadId)}
            className="min-h-11 flex-row items-center gap-2 self-start rounded-full bg-secondary px-4 active:opacity-70"
          >
            <SymbolView
              name="bubble.left"
              size={16}
              tintColorClassName="accent-secondary-foreground"
            />
            <Text className="text-sm font-t3-medium text-secondary-foreground">
              {gt`Open chat`}
            </Text>
          </Pressable>
        </View>
      )}
      {props.suggestions.map((suggestion) => {
        const link = safeSuggestionLink(suggestion.link);
        return (
          <View
            key={suggestion.suggestionId}
            className="gap-2 rounded-xl border border-border-subtle p-3"
          >
            <Text className="font-t3-medium text-foreground">{suggestion.title}</Text>
            {suggestion.why.trim().length === 0 ? null : (
              <Text className="text-xs text-foreground-muted">{suggestion.why}</Text>
            )}
            {suggestion.ask.trim().length === 0 ? null : (
              <Text className="text-sm text-foreground">{suggestion.ask}</Text>
            )}
            {link === null ? null : (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={suggestionLinkLabel(link)}
                onPress={() => {
                  void Linking.openURL(link).catch(() => undefined);
                }}
                className="min-h-11 flex-row items-center gap-2 self-start rounded-full bg-subtle px-3.5 active:opacity-70"
              >
                <SymbolView
                  name="arrow.up.right"
                  size={14}
                  tintColorClassName="accent-icon-muted"
                />
                <Text numberOfLines={1} className="text-sm font-t3-medium text-primary-text">
                  {suggestionLinkLabel(link)}
                </Text>
              </Pressable>
            )}
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Start`}
                tone="primary"
                loading={busy === `start:${suggestion.suggestionId}`}
                disabled={busy !== null}
                onPress={() => void start(suggestion)}
              />
              <Button
                label={gt`Dismiss`}
                tone="secondary"
                loading={busy === `dismiss:${suggestion.suggestionId}`}
                disabled={busy !== null}
                onPress={() => void dismiss(suggestion.suggestionId)}
              />
            </View>
          </View>
        );
      })}
      {error === null ? null : <Notice tone="danger" message={error} />}
    </BotCard>
  );
}

function ProactiveSettingsCard(props: {
  readonly botId: string | null;
  readonly proactive: BotProactiveSettingsView | null;
  readonly loading: boolean;
  readonly lastTidyRevisionId: number | null;
  readonly onSave: MobileBotHomeReturn["saveProactive"];
  readonly onRunNow: MobileBotHomeReturn["runProactiveNow"];
  readonly onUndoTidy: MobileBotHomeReturn["undoLastTidy"];
}) {
  const gt = useGT();
  if (props.botId === null) return null;
  if (props.proactive === null) {
    return (
      <BotCard
        title={gt`Look Around & Memory Upkeep`}
        subtitle={gt`Quiet check-ins between conversations`}
      >
        {props.loading ? (
          <View className="items-center py-4">
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          </View>
        ) : (
          <Text className="text-sm text-foreground-muted">
            {gt`Could not load these settings yet. Refresh to try again.`}
          </Text>
        )}
      </BotCard>
    );
  }
  return (
    <ProactiveSettingsContent
      key={props.botId}
      botId={props.botId}
      proactive={props.proactive}
      lastTidyRevisionId={props.lastTidyRevisionId}
      onSave={props.onSave}
      onRunNow={props.onRunNow}
      onUndoTidy={props.onUndoTidy}
    />
  );
}

function ProactiveSettingsContent(props: {
  readonly botId: string;
  readonly proactive: BotProactiveSettingsView;
  readonly lastTidyRevisionId: number | null;
  readonly onSave: MobileBotHomeReturn["saveProactive"];
  readonly onRunNow: MobileBotHomeReturn["runProactiveNow"];
  readonly onUndoTidy: MobileBotHomeReturn["undoLastTidy"];
}) {
  const gt = useGT();
  const [lookAroundEnabled, setLookAroundEnabled] = useState(props.proactive.lookAround.enabled);
  const [lookAroundSchedule, setLookAroundSchedule] = useState<BotScheduleDraft>(() =>
    botRecurringScheduleDraftFromSchedule(props.proactive.lookAround.schedule),
  );
  const [lookAroundFocus, setLookAroundFocus] = useState(props.proactive.lookAround.focus);
  const [tidyUpEnabled, setTidyUpEnabled] = useState(props.proactive.tidyUp.enabled);
  const [tidyUpSchedule, setTidyUpSchedule] = useState<BotScheduleDraft>(() =>
    botRecurringScheduleDraftFromSchedule(props.proactive.tidyUp.schedule),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [lookAroundError, setLookAroundError] = useState<string | null>(null);
  const [tidyUpError, setTidyUpError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const disabled = busy !== null;
  const lookAroundDirty =
    lookAroundEnabled !== props.proactive.lookAround.enabled ||
    lookAroundFocus.trim() !== props.proactive.lookAround.focus.trim() ||
    botScheduleDraftDirty(lookAroundSchedule, props.proactive.lookAround.schedule);
  const tidyUpDirty =
    tidyUpEnabled !== props.proactive.tidyUp.enabled ||
    botScheduleDraftDirty(tidyUpSchedule, props.proactive.tidyUp.schedule);

  const persistLookAround = async (): Promise<boolean> => {
    const expression = botScheduleDraftToExpression(lookAroundSchedule);
    if (!expression.ok) {
      setLookAroundError(expression.message);
      return false;
    }
    setLookAroundError(null);
    const draft: BotProactiveLookAroundDraft = {
      enabled: lookAroundEnabled,
      schedule: expression.value,
      focus: lookAroundFocus.trim(),
    };
    const result = await props.onSave({ lookAround: draft });
    if (result === null) return false;
    if (!result.ok) {
      setLookAroundError(errorMessage(result));
      return false;
    }
    return true;
  };

  const saveLookAround = async () => {
    setBusy("save-look");
    setLookAroundError(null);
    setNotice(null);
    const saved = await persistLookAround();
    if (saved) setNotice(gt`Look Around saved.`);
    setBusy(null);
  };

  const lookNow = async () => {
    setBusy("run-look");
    setLookAroundError(null);
    setNotice(null);
    const dirty = lookAroundDirty;
    if (dirty) {
      const saved = await persistLookAround();
      if (!saved) {
        setBusy(null);
        return;
      }
    }
    const result = await props.onRunNow("look_around");
    if (result === null || !result.ok) {
      if (result !== null) setLookAroundError(errorMessage(result));
    } else {
      setNotice(dirty ? gt`Saved and looking around...` : gt`Looking around...`);
    }
    setBusy(null);
  };

  const persistTidyUp = async (): Promise<boolean> => {
    const expression = botScheduleDraftToExpression(tidyUpSchedule);
    if (!expression.ok) {
      setTidyUpError(expression.message);
      return false;
    }
    setTidyUpError(null);
    const draft: BotProactiveTidyUpDraft = {
      enabled: tidyUpEnabled,
      schedule: expression.value,
    };
    const result = await props.onSave({ tidyUp: draft });
    if (result === null) return false;
    if (!result.ok) {
      setTidyUpError(errorMessage(result));
      return false;
    }
    return true;
  };

  const saveTidyUp = async () => {
    setBusy("save-tidy");
    setTidyUpError(null);
    setNotice(null);
    const saved = await persistTidyUp();
    if (saved) setNotice(gt`Memory Upkeep saved.`);
    setBusy(null);
  };

  const tidyNow = async () => {
    setBusy("run-tidy");
    setTidyUpError(null);
    setNotice(null);
    const dirty = tidyUpDirty;
    if (dirty) {
      const saved = await persistTidyUp();
      if (!saved) {
        setBusy(null);
        return;
      }
    }
    const result = await props.onRunNow("tidy_up");
    if (result === null || !result.ok) {
      if (result !== null) setTidyUpError(errorMessage(result));
    } else {
      setNotice(dirty ? gt`Saved and tidying memory...` : gt`Tidying memory...`);
    }
    setBusy(null);
  };

  const undoLastTidy = async () => {
    setBusy("undo-tidy");
    setTidyUpError(null);
    setNotice(null);
    const result = await props.onUndoTidy();
    if (result === null || !result.ok) {
      if (result !== null) setTidyUpError(errorMessage(result));
    } else {
      setNotice(gt`Restored the memory from before the tidy.`);
    }
    setBusy(null);
  };

  const confirmUndoLastTidy = () => {
    if (props.lastTidyRevisionId === null) return;
    Dialog.confirm({
      title: gt`Undo last tidy?`,
      message: gt`Restores memory from before the last tidy-up.`,
      confirmText: gt`Undo last tidy`,
      destructive: true,
      onConfirm: () => {
        void undoLastTidy();
      },
    });
  };

  return (
    <BotCard
      title={gt`Look Around & Memory Upkeep`}
      subtitle={gt`Quiet check-ins between conversations`}
    >
      <View className="gap-2 rounded-xl border border-border-subtle p-3">
        <ToggleRow
          label={gt`Look Around`}
          subtitle={gt`Occasionally spots next steps worth suggesting`}
          value={lookAroundEnabled}
          disabled={disabled}
          onValueChange={setLookAroundEnabled}
        />
        <SchedulePresetPicker
          draft={lookAroundSchedule}
          onChange={(draft) => {
            setLookAroundSchedule(draft);
            setLookAroundError(null);
          }}
          disabled={disabled}
          allowEvent={false}
          previewTimeZone={BOT_PROACTIVE_TIME_ZONE}
        />
        {lookAroundError === null ? null : <Notice tone="danger" message={lookAroundError} />}
        <AppTextInput
          accessibilityLabel={gt`Look Around focus`}
          placeholder={gt`What should it keep an eye on? (optional)`}
          value={lookAroundFocus}
          editable={!disabled}
          onChangeText={setLookAroundFocus}
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt`Save`}
            accessibilityLabel={gt`Save Look Around`}
            tone="secondary"
            loading={busy === "save-look"}
            disabled={disabled || !lookAroundDirty}
            onPress={() => void saveLookAround()}
          />
          <Button
            label={gt`Look now`}
            tone="primary"
            loading={busy === "run-look"}
            disabled={disabled}
            onPress={() => void lookNow()}
          />
        </View>
      </View>
      <View className="gap-2 rounded-xl border border-border-subtle p-3">
        <ToggleRow
          label={gt`Memory Upkeep`}
          subtitle={gt`Keeps the bot's memory tidy`}
          value={tidyUpEnabled}
          disabled={disabled}
          onValueChange={setTidyUpEnabled}
        />
        <SchedulePresetPicker
          draft={tidyUpSchedule}
          onChange={(draft) => {
            setTidyUpSchedule(draft);
            setTidyUpError(null);
          }}
          disabled={disabled}
          allowEvent={false}
          previewTimeZone={BOT_PROACTIVE_TIME_ZONE}
        />
        {tidyUpError === null ? null : <Notice tone="danger" message={tidyUpError} />}
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt`Save`}
            accessibilityLabel={gt`Save Memory Upkeep`}
            tone="secondary"
            loading={busy === "save-tidy"}
            disabled={disabled || !tidyUpDirty}
            onPress={() => void saveTidyUp()}
          />
          <Button
            label={gt`Tidy now`}
            tone="primary"
            loading={busy === "run-tidy"}
            disabled={disabled}
            onPress={() => void tidyNow()}
          />
          {props.lastTidyRevisionId === null ? null : (
            <Button
              label={gt`Undo last tidy`}
              tone="secondary"
              loading={busy === "undo-tidy"}
              disabled={disabled}
              onPress={confirmUndoLastTidy}
            />
          )}
        </View>
      </View>
      {notice === null ? null : <Notice message={notice} onDismiss={() => setNotice(null)} />}
    </BotCard>
  );
}

function FoldersCard(props: {
  readonly bot: BotRecordView;
  readonly folders: ReadonlyArray<BotFolderView>;
  readonly onUpdateProfile: (
    input: BotProfileUpdateInput,
  ) => Promise<BotCallResult<unknown> | null>;
  readonly onUpsertFolder: MobileBotsReturn["upsertFolder"];
  readonly onDeleteFolder: MobileBotsReturn["deleteFolder"];
}) {
  const gt = useGT();
  const [newFolderName, setNewFolderName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pinned = props.bot.pinned === true;
  const botFolderId = props.bot.folderId ?? null;
  const disabled = busy !== null;

  const updateProfile = async (
    key: string,
    input: BotProfileUpdateInput,
    successNotice: string,
  ) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await props.onUpdateProfile(input);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(successNotice);
  };

  const assignFolder = async (folderId: string | null, folderName: string) => {
    await updateProfile(
      `folder:${folderId ?? "none"}`,
      { folderId },
      folderId === null ? gt`Removed from its folder.` : gt`Moved to ${{ name: folderName }}.`,
    );
  };

  const createFolder = async () => {
    const name = newFolderName.trim();
    if (name.length === 0) return;
    setBusy("create-folder");
    setError(null);
    setNotice(null);
    const result = await props.onUpsertFolder({ name });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNewFolderName("");
    setNotice(gt`Folder created.`);
  };

  const renameFolder = (folder: BotFolderView) => {
    Dialog.prompt({
      title: gt`Rename folder`,
      initialValue: folder.name,
      confirmText: gt`Save`,
      onConfirm: (value) => {
        const name = value.trim();
        if (name.length === 0 || name === folder.name) return;
        void (async () => {
          setBusy(`rename:${folder.folderId}`);
          setError(null);
          setNotice(null);
          const result = await props.onUpsertFolder({ folderId: folder.folderId, name });
          setBusy(null);
          if (result === null) return;
          if (!result.ok) {
            setError(errorMessage(result));
            return;
          }
          setNotice(gt`Folder renamed.`);
        })();
      },
    });
  };

  const removeFolder = (folder: BotFolderView) => {
    Dialog.confirm({
      title: gt`Delete ${{ name: folder.name }}?`,
      message: gt`Bots in this folder move back to all bots.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setBusy(`delete:${folder.folderId}`);
          setError(null);
          setNotice(null);
          const result = await props.onDeleteFolder(folder.folderId);
          setBusy(null);
          if (result !== null && !result.ok) setError(errorMessage(result));
        })();
      },
    });
  };

  return (
    <BotCard title={gt`Folders & pinning`} subtitle={gt`Group and pin bots on the bots strip`}>
      <ToggleRow
        label={gt`Pin this bot`}
        subtitle={gt`Show it first on the bots strip`}
        value={pinned}
        disabled={disabled}
        onValueChange={(value) => {
          void updateProfile(
            "pin",
            { pinned: value },
            value ? gt`Pinned to the top.` : gt`Unpinned.`,
          );
        }}
      />
      <View className="gap-1.5">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">{gt`Folder`}</Text>
        <View className="flex-row flex-wrap gap-2">
          <BotPill
            label={gt`No folder`}
            selected={botFolderId === null}
            disabled={disabled}
            onPress={() => void assignFolder(null, "")}
          />
          {props.folders.map((folder) => (
            <BotPill
              key={folder.folderId}
              label={folder.name}
              selected={botFolderId === folder.folderId}
              disabled={disabled}
              onPress={() => void assignFolder(folder.folderId, folder.name)}
            />
          ))}
        </View>
      </View>
      <View className="gap-2">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Manage folders`}
        </Text>
        <View className="flex-row items-center gap-2">
          <AppTextInput
            accessibilityLabel={gt`New folder name`}
            placeholder={gt`New folder name`}
            value={newFolderName}
            onChangeText={setNewFolderName}
            className="min-w-0 flex-1"
          />
          <Button
            label={gt`Add`}
            loading={busy === "create-folder"}
            disabled={disabled || newFolderName.trim().length === 0}
            onPress={() => void createFolder()}
          />
        </View>
        {props.folders.length === 0 ? (
          <Text className="text-xs text-foreground-muted">{gt`No folders yet.`}</Text>
        ) : (
          props.folders.map((folder) => (
            <View
              key={folder.folderId}
              className="flex-row items-center gap-2 rounded-xl border border-border-subtle p-3"
            >
              <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-foreground">
                {folder.name}
              </Text>
              <Button
                label={gt`Rename`}
                tone="secondary"
                disabled={disabled}
                onPress={() => renameFolder(folder)}
              />
              <Button
                label={gt`Delete`}
                tone="secondary"
                disabled={disabled}
                onPress={() => removeFolder(folder)}
              />
            </View>
          ))
        )}
      </View>
      {error === null ? null : <Notice tone="danger" message={error} />}
      {notice === null ? null : <Notice message={notice} onDismiss={() => setNotice(null)} />}
    </BotCard>
  );
}

function automationStatusLabel(
  status: BotAutomationView["status"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "active":
      return gt`Active`;
    case "paused":
      return gt`Paused`;
    case "archived":
      return gt`Archived`;
  }
}

function AutomationRow(props: {
  readonly automation: BotAutomationView;
  readonly busy: string | null;
  readonly onSetEnabled: MobileBotHomeReturn["setAutomationEnabled"];
  readonly onRunNow: MobileBotHomeReturn["runAutomationNow"];
  readonly onEdit: (automation: BotAutomationView) => void;
  readonly onError: (message: string) => void;
  readonly onRunResult: (message: string) => void;
}) {
  const gt = useGT();
  const { automation } = props;
  const active = automation.status === "active" && automation.enabled;
  const nextRun = formatMoment(automation.nextRunAt);
  const lastRun = formatMoment(automation.lastRunAt);
  const scheduleExpression =
    automation.schedule ??
    (automation.eventSource
      ? `event:${automation.eventSource}`
      : automation.onceAt
        ? `once:${automation.onceAt}`
        : "");
  const scheduleLabel = humanizeBotSchedule(scheduleExpression, automation.timeZone, {
    includeTimeZone: false,
  });
  const timeZoneLabel = friendlyTimeZoneLabel(automation.timeZone);

  const setEnabled = async (enabled: boolean) => {
    const result = await props.onSetEnabled(automation.automationId, enabled);
    if (result !== null && !result.ok) props.onError(errorMessage(result));
  };

  const runNow = async () => {
    const result = await props.onRunNow(automation.automationId);
    if (result === null) return;
    if (!result.ok) {
      props.onError(errorMessage(result));
      return;
    }
    props.onRunResult(gt`Queued ${{ name: automation.name }}.`);
  };

  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-foreground">
          {automation.name}
        </Text>
        <Chip size="small" label={automationStatusLabel(automation.status, gt)} selected={active} />
      </View>
      <Text selectable className="text-xs text-foreground-muted">
        {timeZoneLabel.length === 0
          ? scheduleLabel
          : gt`${{ schedule: scheduleLabel }} · ${{ timeZone: timeZoneLabel }}`}
      </Text>
      {nextRun === null && lastRun === null ? null : (
        <Text selectable className="text-xs text-foreground-muted">
          {nextRun === null ? gt`No next run scheduled` : gt`Next run ${{ next: nextRun }}`}
          {lastRun === null ? "" : gt` · Last run ${{ last: lastRun }}`}
        </Text>
      )}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={active ? gt`Pause` : gt`Resume`}
          size="compact"
          tone="secondary"
          loading={props.busy === automation.automationId}
          disabled={props.busy !== null}
          onPress={() => void setEnabled(!active)}
        />
        <Button
          label={gt`Run now`}
          size="compact"
          tone="primary"
          loading={props.busy === `run:${automation.automationId}`}
          disabled={props.busy !== null}
          onPress={() => void runNow()}
        />
        <Button
          label={gt`Edit`}
          size="compact"
          tone="secondary"
          disabled={props.busy !== null}
          onPress={() => props.onEdit(automation)}
        />
      </View>
    </View>
  );
}

function AutomationsCard(props: {
  readonly botId: string | null;
  readonly automations: ReadonlyArray<BotAutomationView>;
  readonly onUpsert: MobileBotHomeReturn["upsertAutomation"];
  readonly onSetEnabled: MobileBotHomeReturn["setAutomationEnabled"];
  readonly onRunNow: MobileBotHomeReturn["runAutomationNow"];
}) {
  const gt = useGT();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingStatus, setEditingStatus] = useState<BotAutomationView["status"]>("active");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [scheduleDraft, setScheduleDraft] = useState<BotScheduleDraft>(() =>
    defaultBotScheduleDraft(),
  );
  const [timeZone, setTimeZone] = useState(() => defaultAutomationTimeZone());
  const [timeZoneOptions] = useState(() => botTimeZoneOptions());
  const [customTimeZoneOpen, setCustomTimeZoneOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setEditingStatus("active");
    setTitle("");
    setPrompt("");
    setScheduleDraft(defaultBotScheduleDraft());
    setTimeZone(defaultAutomationTimeZone());
    setCustomTimeZoneOpen(false);
  };

  const edit = (automation: BotAutomationView) => {
    const automationTimeZone = automation.timeZone.trim();
    setEditingId(automation.automationId);
    setEditingStatus(automation.status);
    setTitle(automation.name);
    setPrompt(botAutomationPromptFromView(automation));
    setScheduleDraft(botScheduleDraftFromAutomation(automation));
    setTimeZone(automationTimeZone);
    setCustomTimeZoneOpen(!timeZoneOptions.some((option) => option.value === automationTimeZone));
    setError(null);
    setNotice(null);
  };

  const upsert = async () => {
    if (props.botId === null) {
      setError(gt`Open a saved bot before creating an automation.`);
      return;
    }
    const expression = botScheduleDraftToExpression(scheduleDraft);
    if (!expression.ok) {
      setError(expression.message);
      return;
    }
    const trimmedTimeZone = timeZone.trim();
    if (!isValidIanaTimeZone(trimmedTimeZone)) {
      setError(gt`Enter a valid IANA time zone, such as UTC.`);
      return;
    }
    setBusy("upsert");
    setError(null);
    setNotice(null);
    const result = await props.onUpsert({
      botId: props.botId,
      automationId: editingId,
      title,
      prompt,
      schedule: expression.value,
      timeZone: trimmedTimeZone,
      status: editingStatus,
    });
    if (result !== null) {
      if (result.ok) {
        setNotice(
          editingId === null
            ? gt`Created ${{ name: result.value.automation.name }}.`
            : gt`Saved ${{ name: result.value.automation.name }}.`,
        );
        resetForm();
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  return (
    <BotCard title={gt`Automations`} subtitle={gt`Scheduled and event-driven bot runs`}>
      {props.automations.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No automations yet. Create one to schedule recurring work.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.automations.map((automation) => (
            <AutomationRow
              key={automation.automationId}
              automation={automation}
              busy={busy}
              onSetEnabled={async (automationId, enabled) => {
                setBusy(automationId);
                const result = await props.onSetEnabled(automationId, enabled);
                setBusy(null);
                return result;
              }}
              onRunNow={async (automationId) => {
                setBusy(`run:${automationId}`);
                const result = await props.onRunNow(automationId);
                setBusy(null);
                return result;
              }}
              onError={setError}
              onRunResult={setNotice}
              onEdit={edit}
            />
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {editingId === null ? gt`New automation` : gt`Edit automation`}
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Automation title`}
          placeholder={gt`Automation title`}
          value={title}
          onChangeText={setTitle}
        />
        <AppTextInput
          accessibilityLabel={gt`Automation prompt`}
          placeholder={gt`What should the bot do each run?`}
          value={prompt}
          onChangeText={setPrompt}
          multiline
          textAlignVertical="top"
          className="min-h-20"
        />
        <View className="gap-1.5">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Schedule`}
          </Text>
          <SchedulePresetPicker
            draft={scheduleDraft}
            onChange={setScheduleDraft}
            disabled={busy !== null}
            previewTimeZone={isValidIanaTimeZone(timeZone) ? timeZone : undefined}
          />
        </View>
        <View className="gap-1.5">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Time zone`}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {timeZoneOptions.map((option) => (
              <BotPill
                key={option.value}
                label={option.label}
                selected={!customTimeZoneOpen && timeZone === option.value}
                disabled={busy !== null}
                onPress={() => {
                  setTimeZone(option.value);
                  setCustomTimeZoneOpen(false);
                }}
              />
            ))}
            <BotPill
              label={gt`Custom`}
              selected={customTimeZoneOpen}
              disabled={busy !== null}
              onPress={() => setCustomTimeZoneOpen(true)}
            />
          </View>
          {customTimeZoneOpen ? (
            <View className="gap-1">
              <AppTextInput
                accessibilityLabel={gt`Automation custom time zone`}
                placeholder={gt`Europe/Berlin`}
                autoCapitalize="none"
                autoCorrect={false}
                value={timeZone}
                onChangeText={setTimeZone}
              />
              {timeZone.trim().length === 0 || isValidIanaTimeZone(timeZone) ? null : (
                <Text className="text-xs text-danger-foreground">
                  {gt`Enter a valid IANA time zone, such as UTC.`}
                </Text>
              )}
            </View>
          ) : null}
          {timeZone.trim().length === 0 ? null : (
            <Text className="text-xs text-foreground-muted">
              {gt`Schedules run in ${{ zone: friendlyTimeZoneLabel(timeZone) }}.`}
            </Text>
          )}
        </View>
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={editingId === null ? gt`Create automation` : gt`Save automation`}
            icon={editingId === null ? "plus" : undefined}
            size="compact"
            loading={busy === "upsert"}
            disabled={busy !== null || props.botId === null}
            onPress={() => void upsert()}
          />
          {editingId === null ? null : (
            <Button
              label={gt`Cancel edit`}
              size="compact"
              tone="secondary"
              disabled={busy !== null}
              onPress={resetForm}
            />
          )}
        </View>
      </View>
    </BotCard>
  );
}

function BackupAndImportCard(props: {
  readonly manifest: MobileBotHomeReturn["backupManifest"];
  readonly verification: MobileBotHomeReturn["backupVerification"];
  readonly plan: MobileBotHomeReturn["importPlan"];
  readonly applyResult: MobileBotHomeReturn["importApplyResult"];
  readonly onCreate: MobileBotHomeReturn["createBackup"];
  readonly onVerify: MobileBotHomeReturn["verifyBackup"];
  readonly onPlan: MobileBotHomeReturn["planImport"];
  readonly onApply: MobileBotHomeReturn["applyImport"];
}) {
  const gt = useGT();
  const [outputDir, setOutputDir] = useState("");
  const [verifyDir, setVerifyDir] = useState("");
  const [sourceDir, setSourceDir] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const create = async () => {
    setBusy("create");
    setError(null);
    setNotice(null);
    const result = await props.onCreate(outputDir);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    const summary = botBackupSummary(result.value);
    setNotice(
      gt`Wrote backup ${{ digest: summary.manifestDigest.slice(0, 12) }} · ${{ blobs: summary.blobCount }} blobs · ${{ bytes: summary.totalBytes }} bytes.`,
    );
  };

  const verify = async () => {
    setBusy("verify");
    setError(null);
    setNotice(null);
    const result = await props.onVerify(verifyDir);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    const summary = botBackupVerificationSummary(result.value);
    setNotice(
      gt`Verified ${{ digest: summary.manifestDigest.slice(0, 12) }} · ${{ blobs: summary.blobCount }} blobs · schema v${{ schema: summary.schemaVersion }}.`,
    );
  };

  const planImport = async () => {
    setBusy("plan");
    setError(null);
    setNotice(null);
    const result = await props.onPlan({ sourceDir });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Read the import plan; nothing was written.`);
  };

  const applyImport = () => {
    if (!botImportApplyReady(props.plan, sourceDir)) return;
    const planSourceDir = props.plan?.sourceDir ?? "";
    Dialog.confirm({
      title: gt`Apply this import?`,
      message: gt`This writes the previewed items from ${{ source: planSourceDir }} into this bot.`,
      confirmText: gt`Import`,
      onConfirm: () => {
        void (async () => {
          setBusy("apply");
          setError(null);
          setNotice(null);
          const result = await props.onApply({ sourceDir: sourceDir.trim() });
          setBusy(null);
          if (result === null) return;
          if (!result.ok) {
            setError(errorMessage(result));
            return;
          }
          const summary = botImportApplySummary(result.value);
          setNotice(
            gt`Imported ${{ imported: summary.appliedCount }} · updated ${{ updated: summary.updatedCount }} · skipped ${{ skipped: summary.skippedCount }}.`,
          );
        })();
      },
    });
  };

  return (
    <BotCard
      title={gt`Backup & import`}
      subtitle={gt`Write and verify a backup, then preview an import before applying it`}
    >
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Create backup`}
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Backup output directory`}
          placeholder={gt`Output directory`}
          autoCapitalize="none"
          autoCorrect={false}
          value={outputDir}
          onChangeText={setOutputDir}
        />
        <Button
          label={gt`Create backup`}
          size="compact"
          loading={busy === "create"}
          disabled={busy !== null || outputDir.trim().length === 0}
          onPress={() => void create()}
        />
        {props.manifest === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Manifest ${{ digest: props.manifest.manifestDigest.slice(0, 12) }} · ${{ blobs: props.manifest.blobs.length }} blobs · ${{ bytes: props.manifest.db.bytes }} db bytes`}
          </Text>
        )}
      </View>
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Verify backup`}
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Backup directory to verify`}
          placeholder={gt`Backup directory`}
          autoCapitalize="none"
          autoCorrect={false}
          value={verifyDir}
          onChangeText={setVerifyDir}
        />
        <Button
          label={gt`Verify backup`}
          size="compact"
          tone="secondary"
          loading={busy === "verify"}
          disabled={busy !== null || verifyDir.trim().length === 0}
          onPress={() => void verify()}
        />
        {props.verification === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Verified · ${{ digest: props.verification.manifest.manifestDigest.slice(0, 12) }} · ${{ files: props.verification.manifest.blobs.length + 1 }} files · schema v${{ schema: props.verification.manifest.db.schemaVersion }}`}
          </Text>
        )}
      </View>
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Import plan`}
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Bot directory to import`}
          placeholder={gt`Source bot directory`}
          autoCapitalize="none"
          autoCorrect={false}
          value={sourceDir}
          onChangeText={setSourceDir}
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt`Preview import plan`}
            size="compact"
            tone="secondary"
            loading={busy === "plan"}
            disabled={busy !== null || sourceDir.trim().length === 0}
            onPress={() => void planImport()}
          />
          {props.plan === null ? null : (
            <Button
              label={gt`Apply import`}
              size="compact"
              loading={busy === "apply"}
              disabled={busy !== null || !botImportApplyReady(props.plan, sourceDir)}
              onPress={() => applyImport()}
            />
          )}
        </View>
        {props.plan === null ? null : (
          <View className="gap-1">
            <Text selectable className="text-xs text-foreground-muted">
              {gt`${{ items: props.plan.items.length }} items · ${{ schedules: props.plan.items.filter((item) => item.kind === "schedule").length }} schedules · ${{ excluded: props.plan.excluded.length }} skipped · ${{ warnings: props.plan.warnings.length }} warnings`}
            </Text>
            {props.plan.items.slice(0, 5).map((item) => (
              <Text key={item.id} selectable className="text-xs text-foreground-muted">
                {gt`${{ kind: item.kind }} · ${{ id: item.id }}`}
              </Text>
            ))}
            {props.plan.warnings.map((warning) => (
              <Text key={warning} selectable className="text-xs text-foreground-muted">
                {warning}
              </Text>
            ))}
          </View>
        )}
        {props.applyResult === null ? null : (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Applied ${{ applied: props.applyResult.applied.length }} · skipped ${{ skipped: props.applyResult.skipped.length }} · ${{ warnings: props.applyResult.warnings.length }} warnings`}
          </Text>
        )}
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </BotCard>
  );
}

function MaintenanceRestoreCard(props: {
  readonly onRestore: MobileBotHomeReturn["restoreBackup"];
}) {
  const gt = useGT();
  const [backupDir, setBackupDir] = useState("");
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const restore = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await props.onRestore(backupDir.trim(), true);
    setBusy(false);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setArmed(false);
    setNotice(
      gt`Restored ${{ backup: result.value.backupId }} · ${{ frozen: result.value.frozenOutboxCount }} frozen outbound actions · rollback at ${{ rollback: result.value.rollbackBackupDir }}`,
    );
  };

  return (
    <BotCard
      title={gt`Restore backup (maintenance mode)`}
      subtitle={gt`Replaces this server's live bot data from a verified backup`}
    >
      <Notice
        message={gt`Pauses background ticks, saves a rollback copy, and freezes restored pending outbound actions for review before anything sends again.`}
      />
      <AppTextInput
        accessibilityLabel={gt`Backup directory to restore`}
        placeholder={gt`Backup directory`}
        value={backupDir}
        onChangeText={(value) => {
          setBackupDir(value);
          setArmed(false);
        }}
      />
      {armed ? (
        <Text className="text-xs text-foreground-muted">
          {gt`Confirming replaces live bot data and requires coordinator reconfirmation before delivery resumes.`}
        </Text>
      ) : null}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <Button
        label={armed ? gt`Confirm maintenance restore` : gt`Restore backup`}
        size="compact"
        tone={armed ? "danger" : "secondary"}
        loading={busy}
        disabled={busy || backupDir.trim().length === 0}
        onPress={() => {
          if (!armed) {
            setArmed(true);
            setError(null);
            return;
          }
          void restore();
        }}
      />
    </BotCard>
  );
}

type ControlWorkerControlBucket = MobileBotWorkerSummary["controlState"];

const WORKER_CONTROL_BUCKETS: ReadonlyArray<ControlWorkerControlBucket> = [
  "bot_managed",
  "user_taken_over",
  "user_owned",
];

function controlWorkerBucketLabel(
  bucket: ControlWorkerControlBucket,
  gt: ReturnType<typeof useGT>,
): string {
  switch (bucket) {
    case "bot_managed":
      return gt`Bot-managed`;
    case "user_taken_over":
      return gt`Taken over`;
    case "user_owned":
      return gt`User-owned`;
  }
}

function ControlWorkerRow(props: {
  readonly worker: MobileBotWorkerSummary;
  readonly workerId: string | null;
  readonly bindingId: string | null;
  readonly busy: boolean;
  readonly onTakeOver: MobileBotHomeReturn["takeOverThread"];
  readonly onHandBack: MobileBotHomeReturn["handBackThread"];
  readonly onStop: MobileBotHomeReturn["stopWorker"];
  readonly onError: (message: string) => void;
}) {
  const gt = useGT();
  const [pending, setPending] = useState<"takeover" | "handback" | "stop" | null>(null);
  const botManaged = props.worker.controlState === "bot_managed";
  const takenOver = props.worker.controlState === "user_taken_over";
  const activeRun = isBotWorkerActiveRunStatus(props.worker.status);
  const title =
    props.worker.title?.trim() || gt`Thread ${{ id: String(props.worker.threadId).slice(0, 8) }}`;

  const takeOver = async () => {
    setPending("takeover");
    const result = await props.onTakeOver(props.worker.threadId, props.worker.environmentId);
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(null);
  };

  const handBack = async () => {
    if (props.bindingId === null) return;
    setPending("handback");
    const result = await props.onHandBack({
      threadId: props.worker.threadId,
      botId: String(props.worker.botId),
      bindingId: props.bindingId,
      expectedVersion: props.worker.controlVersion,
      environmentId: props.worker.environmentId,
    });
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(null);
  };

  const stop = async () => {
    if (props.workerId === null) return;
    setPending("stop");
    const result = await props.onStop({
      botId: props.worker.botId,
      workerId: props.workerId,
      environmentId: props.worker.environmentId,
      threadId: props.worker.threadId,
    });
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(null);
  };

  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="min-w-0">
        <Text numberOfLines={1} className="font-t3-medium text-foreground">
          {title}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`${{ botId: String(props.worker.botId) }} · ${{ control: props.worker.controlState }} · v${{ version: String(props.worker.controlVersion) }}`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Run status: ${{ status: botWorkerRunStatusLabel(props.worker.status) }}`}
          {props.worker.latestRunId === null
            ? ""
            : gt` · run ${{ runId: props.worker.latestRunId }}`}
        </Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        {botManaged ? (
          <Button
            label={gt`Take over`}
            size="compact"
            loading={pending === "takeover"}
            disabled={props.busy || pending !== null}
            onPress={() => void takeOver()}
          />
        ) : takenOver ? (
          <Button
            label={gt`Hand back`}
            size="compact"
            loading={pending === "handback"}
            disabled={props.busy || pending !== null || props.bindingId === null}
            onPress={() => void handBack()}
          />
        ) : (
          <Text className="text-xs text-foreground-muted">
            {gt`User-owned thread; no takeover needed.`}
          </Text>
        )}
        {activeRun ? (
          <Button
            label={gt`Stop`}
            tone="danger"
            loading={pending === "stop"}
            disabled={props.busy || pending !== null || props.workerId === null}
            onPress={() => void stop()}
          />
        ) : null}
      </View>
    </View>
  );
}

function ThreadControlCard(props: {
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly workerIds: Readonly<Record<string, string>>;
  readonly control: BotThreadControlView | null;
  readonly initialThreadId: ThreadId | null;
  readonly botId: string | null;
  readonly onInspect: MobileBotHomeReturn["inspectThreadControl"];
  readonly onTakeOver: MobileBotHomeReturn["takeOverThread"];
  readonly onHandBack: MobileBotHomeReturn["handBackThread"];
  readonly onStop: MobileBotHomeReturn["stopWorker"];
  readonly onHandOff: MobileBotHomeReturn["handOffThread"];
  readonly workerBindingId: MobileBotHomeReturn["workerBindingId"];
}) {
  const gt = useGT();
  const [threadIdInput, setThreadIdInput] = useState(() =>
    props.initialThreadId === null ? "" : String(props.initialThreadId),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const buckets = {
    bot_managed: props.workers.filter((worker) => worker.controlState === "bot_managed"),
    user_taken_over: props.workers.filter((worker) => worker.controlState === "user_taken_over"),
    user_owned: props.workers.filter((worker) => worker.controlState === "user_owned"),
  } as const;

  const inspect = async () => {
    const trimmed = threadIdInput.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter a thread reference to inspect.`);
      return;
    }
    setBusy("inspect");
    setError(null);
    const result = await props.onInspect(ThreadIdSchema.make(trimmed));
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  const handOff = async () => {
    const trimmed = threadIdInput.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter a thread reference to hand off.`);
      return;
    }
    if (props.botId === null) {
      setError(gt`Open a saved bot before handing off a thread.`);
      return;
    }
    setBusy("handoff");
    setError(null);
    const result = await props.onHandOff({
      threadId: ThreadIdSchema.make(trimmed),
      botId: props.botId,
    });
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  return (
    <BotCard
      title={gt`Workers & thread control`}
      subtitle={gt`Inspect a thread or hand control between you and the bot`}
    >
      {props.workers.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No bot workers are dispatched for this bot yet.`}
        </Text>
      ) : (
        <View className="gap-2">
          {WORKER_CONTROL_BUCKETS.map((bucket) =>
            buckets[bucket].length === 0 ? null : (
              <View key={bucket} className="gap-1">
                <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                  {controlWorkerBucketLabel(bucket, gt)} · {buckets[bucket].length}
                </Text>
                {buckets[bucket].map((worker) => (
                  <ControlWorkerRow
                    key={`${String(worker.botId)}:${String(worker.environmentId)}:${String(worker.threadId)}`}
                    worker={worker}
                    workerId={
                      props.workerIds[
                        botWorkerKey(String(worker.environmentId), String(worker.threadId))
                      ] ?? null
                    }
                    bindingId={props.workerBindingId(
                      String(worker.environmentId),
                      String(worker.threadId),
                    )}
                    busy={busy !== null}
                    onTakeOver={props.onTakeOver}
                    onHandBack={props.onHandBack}
                    onStop={props.onStop}
                    onError={setError}
                  />
                ))}
              </View>
            ),
          )}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <View className="flex-row gap-2">
        <AppTextInput
          accessibilityLabel={gt`Thread reference for control and handoff`}
          placeholder={gt`Thread reference`}
          autoCapitalize="none"
          autoCorrect={false}
          value={threadIdInput}
          onChangeText={setThreadIdInput}
          className="min-h-11 flex-1 py-2"
        />
        <Button
          label={gt`Inspect`}
          size="compact"
          loading={busy === "inspect"}
          disabled={busy !== null}
          onPress={() => void inspect()}
        />
        <Button
          label={gt`Hand off`}
          size="compact"
          tone="primary"
          loading={busy === "handoff"}
          disabled={busy !== null}
          onPress={() => void handOff()}
        />
      </View>
      {props.control !== null ? (
        <View className="gap-2 rounded-xl bg-subtle p-3">
          <Text className="text-sm font-t3-medium text-foreground">
            {props.control.threadId === null
              ? gt`No thread bound`
              : gt`Thread ${{ id: String(props.control.threadId) }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`${{ state: props.control.state }} · v${{ version: String(props.control.controlVersion) }} · bot ${{ botId: props.control.botId ?? "none" }}`}
          </Text>
        </View>
      ) : null}
    </BotCard>
  );
}

/**
 * The one place the owner repairs a bot whose recorded Home changed. The refusal that brought the
 * user here is shown first; both machine ids are required so a re-bind never guesses.
 */
function HomeAuthorityCard(props: {
  readonly mismatchText: string | null;
  readonly recordedHomeMachineId: string | null | undefined;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly lastRebind: MobileBotHomeReturn["homeAuthorityRebind"];
  readonly onRebind: MobileBotHomeReturn["rebindHomeAuthority"];
}) {
  const gt = useGT();
  const canRebind = useEnvironmentScope(props.localEnvironmentId, AuthOrchestrationOperateScope);
  const suggested = preferredRecordedHomeMachineId(props.recordedHomeMachineId, props.mismatchText);
  const [draftExpected, setDraftExpected] = useState("");
  const [targetId, setTargetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // A refusal that names the stale Home prefills the field, yet stays editable.
  const expected = draftExpected.length === 0 ? suggested : draftExpected;
  const targetLabel = botMachineLabel(props.environments, targetId, gt`Choose a machine`);
  const machineActions: MenuAction[] = props.environments
    .filter((environment) => environment.isEnabled !== false)
    .map((environment) => ({
      id: String(environment.environmentId),
      title: environment.environmentLabel,
      state: String(environment.environmentId) === targetId ? "on" : undefined,
      attributes: {
        disabled: busy || String(environment.environmentId) === expected.trim(),
      },
    }));

  const rebind = async () => {
    if (busy || targetId === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await props.onRebind({
      expectedHomeMachineId: expected,
      homeMachineId: targetId,
    });
    setBusy(false);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setTargetId(null);
    setNotice(
      gt`Home moved from ${{ from: result.value.previousHomeMachineId ?? "-" }} to ${{ to: result.value.homeMachineId }}.`,
    );
  };

  return (
    <BotCard title={gt`Home authority`} subtitle={gt`Where this bot's Home files may be written`}>
      <Text className="text-xs text-foreground-muted">
        {gt`Only the machine recorded as this bot's Home may write its Home files. After a reinstall, a re-pairing or a restored profile, that record can name a machine that no longer exists.`}
      </Text>
      {props.mismatchText === null ? null : <Notice tone="danger" message={props.mismatchText} />}
      {canRebind ? (
        <View className="gap-2">
          <View className="gap-1">
            <Text className="text-xs font-t3-medium text-foreground-muted">
              {gt`Recorded Home today`}
            </Text>
            <AppTextInput
              accessibilityLabel={gt`Recorded Home machine id`}
              autoCapitalize="none"
              autoCorrect={false}
              value={expected}
              onChangeText={setDraftExpected}
              placeholder={gt`Environment id recorded today`}
              className="min-h-11 py-2"
            />
          </View>
          <Menu
            actions={machineActions}
            onPressAction={({ nativeEvent }) => setTargetId(nativeEvent.event)}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`New Home: ${{ machine: targetLabel }}`}
              accessibilityState={{ busy, disabled: busy || machineActions.length === 0 }}
              disabled={busy || machineActions.length === 0}
              className="min-h-12 flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2 active:opacity-70"
            >
              <Text className="text-sm text-foreground-muted">{gt`New Home:`}</Text>
              <Text
                numberOfLines={1}
                className="min-w-0 flex-1 text-right font-t3-medium text-foreground"
              >
                {targetLabel}
              </Text>
              <SymbolView
                name="chevron.down"
                size={14}
                tintColorClassName="accent-chevron"
                type="monochrome"
              />
            </Pressable>
          </Menu>
          <Button
            label={gt`Re-bind Home`}
            size="compact"
            tone="primary"
            loading={busy}
            disabled={busy || targetId === null || expected.trim().length === 0}
            onPress={() => void rebind()}
          />
        </View>
      ) : (
        <Text className="text-xs text-foreground-muted">
          {gt`Re-binding a Home needs permission to operate this environment.`}
        </Text>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      {props.lastRebind === null ? null : (
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Last re-bind: ${{ from: props.lastRebind.previousHomeMachineId ?? "-" }} → ${{ to: props.lastRebind.homeMachineId }}. ${{ count: String(props.lastRebind.reboundPreparations) }} prepared switches updated.`}
        </Text>
      )}
    </BotCard>
  );
}

function CoordinatorDiagnosticsCard(props: {
  readonly bot: BotRecordView | null;
  readonly status: BotCoordinatorStateView | null;
}) {
  const gt = useGT();
  return (
    <BotCard
      title={gt`Coordinator diagnostics`}
      subtitle={gt`Raw machine and switch details for debugging`}
    >
      {props.status === null ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No coordinator state is recorded for this bot.`}
        </Text>
      ) : (
        <View className="gap-1 rounded-xl bg-subtle p-3">
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Status: ${{ status: props.status.status }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Epoch ${{ epoch: String(props.status.activeEpoch) }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Active machine: ${{ machine: props.status.activeMachineId }}`}
          </Text>
          {props.status.pendingSwitchId === null ? null : (
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Switch ${{ id: props.status.pendingSwitchId }}`}
            </Text>
          )}
          {props.bot === null ? null : (
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Bot status: ${{ status: props.bot.status }}`}
            </Text>
          )}
        </View>
      )}
    </BotCard>
  );
}

export type BotHomeScreenParams = {
  readonly botId: string;
  readonly environmentId?: string;
  readonly threadId?: string;
};

export function BotHomeScreen({ route }: StaticScreenProps<BotHomeScreenParams>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const openThread = useOpenThread();
  const params = normalizeBotHomeRouteParams(route.params);
  const environments = useWorkspaceEnvironments();
  const environmentId = resolveBotEnvironmentId({
    selectedEnvironmentId: params.environmentId,
    environments,
  });
  const botId = params.botId;
  const active = useFocusAndForeground();
  const preparedConnection = usePreparedConnection(environmentId);
  const serverBaseUrl =
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null;
  const home = useBotHome(environmentId, botId, active);
  const botList = useMobileBots(environmentId, active);
  const [memoryPath, setMemoryPath] = useState<BotMemoryFileName>("SOUL.md");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const memory = useBotMemory(environmentId, botId, memoryPath);

  const refreshAll = () => {
    home.refresh();
    memory.refresh();
  };

  const updateBotProfile = async (input: BotProfileUpdateInput) => {
    const result = await home.updateBotProfile(input);
    if (result !== null && result.ok) botList.refresh();
    return result;
  };

  return (
    <SettingsScreen
      title={home.bot?.name ?? gt`Bot`}
      refresh={{
        accessibilityLabel: gt`Refresh bot`,
        onPress: refreshAll,
        disabled: home.loading,
      }}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {botId === null ? (
          <EmptyState
            title={gt`Bot not found`}
            detail={gt`This route is missing a bot ID. Open a bot from the bots strip on Home.`}
          />
        ) : home.disabled ? (
          <Notice message={gt`Bots are disabled on this server.`} />
        ) : (
          <>
            {home.error !== null ? <Notice tone="danger" message={home.error} /> : null}
            {home.loading && home.bot === null ? (
              <View className="items-center py-8">
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              </View>
            ) : home.bot === null ? (
              <EmptyState
                title={gt`Could not load this bot`}
                detail={gt`Refresh to try again.`}
                actionLabel={gt`Retry`}
                onAction={home.refresh}
              />
            ) : (
              <>
                <TopSummaryCard
                  bot={home.bot}
                  needsYou={home.needsYou}
                  working={home.now?.working ?? 0}
                  environments={environments}
                  coordinator={home.coordinatorStatus}
                  workers={home.workers}
                  localEnvironmentId={environmentId}
                  onMove={home.moveBot}
                  onReconfirm={home.reconfirmCoordinator}
                  onCancelSwitch={home.cancelSwitch}
                  onSetStatus={home.setBotStatus}
                />

                <NeedsYouSection now={home.now} waits={home.waits} onAnswer={home.answerWait} />

                {home.suggestions.length > 0 ? (
                  <SuggestionsSection
                    suggestions={home.suggestions}
                    environmentId={environmentId}
                    homeChat={home.homeChat}
                    onOpenHomeChat={home.openHomeChat}
                    onAccept={home.acceptSuggestion}
                    onDismiss={home.dismissSuggestion}
                  />
                ) : null}

                <InProgressSection
                  items={home.items}
                  comments={home.comments}
                  workers={home.workers}
                  workerBindingId={home.workerBindingId}
                  onOpenWorker={(worker) =>
                    openThread({
                      environmentId: String(worker.environmentId),
                      threadId: String(worker.threadId),
                    })
                  }
                  onTakeOver={home.takeOverThread}
                  onHandBack={home.handBackThread}
                  onCreateItem={home.createItem}
                  onUpdateItem={home.updateItem}
                  onComment={home.addItemComment}
                />

                <WaitingSection now={home.now} />

                <View className="gap-3">
                  <View className="gap-0.5 px-1">
                    <Text className="text-base font-t3-bold text-foreground">
                      {gt`Chats & Groups`}
                    </Text>
                  </View>
                  <HomeChatCard
                    chat={home.homeChat}
                    onOpen={home.openHomeChat}
                    onReset={home.resetHomeChat}
                  />
                  <SideChatsCard
                    chats={home.sideChats}
                    onOpen={home.openSideChat}
                    onClose={home.closeSideChat}
                    onEnsureReady={home.ensureChatReady}
                  />
                  <GroupsCard
                    environmentId={environmentId}
                    bots={botList.bots}
                    groups={home.groups}
                    selectedGroupId={home.selectedGroupId}
                    threads={home.groupThreads}
                    threadsCursor={home.groupThreadsCursor}
                    threadsLoading={home.groupThreadsLoading}
                    threadsError={home.groupThreadsError}
                    messages={home.groupMessages}
                    messagesHasMoreOlder={home.groupMessagesHasMoreOlder}
                    messagesLoading={home.groupMessagesLoading}
                    messagesError={home.groupMessagesError}
                    selectedThreadId={home.selectedGroupThreadId}
                    runStop={home.groupRunStop}
                    onSelectGroup={home.selectGroup}
                    onSelectThread={home.selectGroupThread}
                    onCreate={home.createGroup}
                    onNewThread={home.createGroupThread}
                    onSend={home.sendGroupMessage}
                    onStop={home.stopGroupRun}
                    onLoadMoreThreads={home.loadMoreGroupThreads}
                    onLoadEarlier={home.loadEarlierGroupMessages}
                  />
                </View>

                <View className="overflow-hidden rounded-[18px] border border-border bg-card">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Settings & Diagnostics`}
                    accessibilityState={{ expanded: settingsOpen }}
                    onPress={() => setSettingsOpen((open) => !open)}
                    className="min-h-12 flex-row items-center justify-between gap-3 px-4 py-3 active:opacity-70"
                  >
                    <Text className="font-t3-medium text-foreground">
                      {gt`Settings & Diagnostics`}
                    </Text>
                    <SymbolView
                      name={settingsOpen ? "chevron.up" : "chevron.down"}
                      size={14}
                      tintColorClassName="accent-chevron"
                      type="monochrome"
                    />
                  </Pressable>
                  {settingsOpen ? (
                    <View className="gap-5 border-t border-border-subtle p-4">
                      <MemoryCard path={memoryPath} onPathChange={setMemoryPath} memory={memory} />
                      <HomeWriteIntentsCard
                        intents={home.homeWriteIntents}
                        closedIntents={home.closedHomeWriteIntents}
                        localEnvironmentId={environmentId}
                        onRetry={home.retryHomeWriteIntent}
                        onAbandon={home.abandonHomeWriteIntent}
                        onLoadClosed={home.loadClosedHomeWriteIntents}
                        onRefresh={home.refresh}
                      />
                      <ProactiveSettingsCard
                        botId={botId === null ? null : String(botId)}
                        proactive={home.proactive}
                        loading={home.loading}
                        lastTidyRevisionId={home.lastTidyRevisionId}
                        onSave={home.saveProactive}
                        onRunNow={home.runProactiveNow}
                        onUndoTidy={home.undoLastTidy}
                      />
                      <AutomationsCard
                        botId={botId === null ? null : String(botId)}
                        automations={home.automations}
                        onUpsert={home.upsertAutomation}
                        onSetEnabled={home.setAutomationEnabled}
                        onRunNow={home.runAutomationNow}
                      />
                      <ConnectorsCard
                        botId={botId === null ? null : String(botId)}
                        environmentId={environmentId}
                        serverBaseUrl={serverBaseUrl}
                        accounts={home.connectorAccounts}
                        onConnect={home.connectConnector}
                        onDisconnect={home.disconnectConnector}
                      />
                      <FoldersCard
                        bot={home.bot}
                        folders={botList.folders}
                        onUpdateProfile={updateBotProfile}
                        onUpsertFolder={async (input) => {
                          const result = await botList.upsertFolder(input);
                          if (result !== null && result.ok) home.refresh();
                          return result;
                        }}
                        onDeleteFolder={async (folderId) => {
                          const result = await botList.deleteFolder(folderId);
                          if (result !== null && result.ok) home.refresh();
                          return result;
                        }}
                      />
                      <BackupAndImportCard
                        manifest={home.backupManifest}
                        verification={home.backupVerification}
                        plan={home.importPlan}
                        applyResult={home.importApplyResult}
                        onCreate={home.createBackup}
                        onVerify={home.verifyBackup}
                        onPlan={home.planImport}
                        onApply={home.applyImport}
                      />
                      <MaintenanceRestoreCard onRestore={home.restoreBackup} />
                      <UndeliveredResultsCard results={home.undeliveredResults} />
                      <ActionsCard actions={home.actions} onRecheck={home.recheckAction} />
                      <ThreadControlCard
                        workers={home.workers}
                        workerIds={home.workerIds}
                        control={home.threadControl}
                        initialThreadId={params.threadId}
                        botId={botId === null ? null : String(botId)}
                        onInspect={home.inspectThreadControl}
                        onTakeOver={home.takeOverThread}
                        onHandBack={home.handBackThread}
                        onStop={home.stopWorker}
                        onHandOff={home.handOffThread}
                        workerBindingId={home.workerBindingId}
                      />
                      <HomeAuthorityCard
                        mismatchText={
                          home.error !== null && isBotHomeAuthorityMismatchText(home.error)
                            ? home.error
                            : null
                        }
                        recordedHomeMachineId={
                          home.coordinatorStatus?.recordedHomeMachineId ?? null
                        }
                        environments={environments}
                        localEnvironmentId={environmentId}
                        lastRebind={home.homeAuthorityRebind}
                        onRebind={home.rebindHomeAuthority}
                      />
                      <CoordinatorDiagnosticsCard bot={home.bot} status={home.coordinatorStatus} />
                    </View>
                  ) : null}
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
