import type { MenuAction } from "@react-native-menu/menu";
import {
  humanizeBotScheduleLocalized,
  localizedBotTimeZoneLabel,
} from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { Menu } from "../../../components/ui/Menu";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { cn } from "../../../lib/cn";
import {
  botAutomationPromptFromView,
  botAutomationRunCanCancel,
  botScheduleDraftDirty,
  botScheduleDraftFromAutomation,
  botScheduleDraftPreview,
  botScheduleDraftToExpression,
  botTimeZoneOptions,
  defaultAutomationTimeZone,
  defaultBotScheduleDraft,
  formatBotScheduleTimeField,
  isBotPrWatchAutomation,
  isValidIanaTimeZone,
  type BotScheduleDraft,
} from "../botLogic";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type {
  BotAutomationRunView,
  BotAutomationView,
  MobileBotHomeReturn,
} from "../useMobileBots";
import { BotNotice, errorMessage, formatMoment } from "./botSectionPrimitives";

const RECURRING_SCHEDULE_PRESET_KINDS = ["daily", "weekdays", "weekly", "hourly"] as const;
const SCHEDULE_PRESET_KINDS = [...RECURRING_SCHEDULE_PRESET_KINDS, "event"] as const;
type SchedulePresetOptionKind = (typeof SCHEDULE_PRESET_KINDS)[number];
type SchedulePickerPresetKind = SchedulePresetOptionKind | "custom";

const WEEKDAY_PILLS = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_LABEL_KEYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function SchedulePresetPicker(props: {
  readonly draft: BotScheduleDraft;
  readonly onChange: (draft: BotScheduleDraft) => void;
  readonly disabled?: boolean;
  readonly previewTimeZone?: string;
  readonly allowEvent?: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const presetKinds =
    props.allowEvent === false ? RECURRING_SCHEDULE_PRESET_KINDS : SCHEDULE_PRESET_KINDS;
  const weekdayLabels: Readonly<Record<number, string>> = {
    0: gt`Sun`,
    1: gt`Mon`,
    2: gt`Tue`,
    3: gt`Wed`,
    4: gt`Thu`,
    5: gt`Fri`,
    6: gt`Sat`,
  };
  const presetLabels: Readonly<Record<SchedulePickerPresetKind, string>> = {
    daily: gt`Daily`,
    weekdays: gt`Weekdays`,
    weekly: gt`Weekly`,
    hourly: gt`Every N hours`,
    event: gt`Event`,
    custom: gt`Custom`,
  };
  const eventOptions: ReadonlyArray<{ readonly source: string; readonly label: string }> = [
    { source: "pr.changed", label: gt`PR changes` },
    { source: "pr.approved", label: gt`PR approved` },
    { source: "ci.failed", label: gt`CI fails` },
    { source: "github", label: gt`GitHub PR watch` },
    { source: "ci", label: gt`CI` },
    { source: "telegram", label: gt`Telegram` },
    { source: "lark", label: gt`Lark` },
    { source: "webhook", label: gt`Webhook` },
  ];
  const preview = botScheduleDraftPreview(props.draft, props.previewTimeZone, {
    resolve,
    locale,
  });
  const presetChoices: ReadonlyArray<SchedulePickerPresetKind> =
    props.draft.kind === "custom" || props.draft.kind === "once"
      ? [...presetKinds, "custom"]
      : presetKinds;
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
    <>
      <ListSection title={gt`Frequency`} separated>
        {presetChoices.map((kind) => (
          <ListChoiceRow
            key={kind}
            label={presetLabels[kind]}
            selected={props.draft.kind === kind}
            disabled={props.disabled}
            onPress={() => selectKind(kind)}
          />
        ))}
        {props.draft.kind === "once" ? (
          <Text className="px-4 py-3 text-xs text-foreground-muted">{gt`Runs once`}</Text>
        ) : null}
      </ListSection>
      {props.draft.kind === "daily" ||
      props.draft.kind === "weekdays" ||
      props.draft.kind === "weekly" ? (
        <ListSection title={gt`Time`} separated footer={gt`24-hour time`}>
          <ListInputRow
            label={gt`Hour`}
            accessibilityLabel={gt`Hour`}
            placeholder={gt`09`}
            keyboard="verbatim"
            value={props.draft.hour}
            disabled={props.disabled}
            onChangeText={(hour) =>
              props.onChange({ ...props.draft, hour: hour.replace(/\D/g, "").slice(0, 2) })
            }
            onEndEditing={(hour) =>
              props.onChange({
                ...props.draft,
                hour: formatBotScheduleTimeField(hour),
              })
            }
          />
          <ListInputRow
            label={gt`Minute`}
            accessibilityLabel={gt`Minute`}
            placeholder={gt`00`}
            keyboard="verbatim"
            value={props.draft.minute}
            disabled={props.disabled}
            onChangeText={(minute) =>
              props.onChange({ ...props.draft, minute: minute.replace(/\D/g, "").slice(0, 2) })
            }
            onEndEditing={(minute) =>
              props.onChange({
                ...props.draft,
                minute: formatBotScheduleTimeField(minute),
              })
            }
          />
        </ListSection>
      ) : null}
      {props.draft.kind === "weekly" ? (
        <ListSection title={gt`Days`} separated>
          {WEEKDAY_PILLS.map((day) => {
            const selected = props.draft.days.includes(day);
            return (
              <ListChoiceRow
                key={day}
                label={weekdayLabels[day] ?? WEEKDAY_LABEL_KEYS[day] ?? ""}
                multiple
                selected={selected}
                disabled={props.disabled || (selected && props.draft.days.length <= 1)}
                onPress={() => toggleDay(day)}
              />
            );
          })}
        </ListSection>
      ) : null}
      {props.draft.kind === "hourly" ? (
        <ListSection title={gt`Interval`} separated footer={gt`Hours between runs`}>
          <ListInputRow
            label={gt`Every`}
            accessibilityLabel={gt`Hours between runs`}
            placeholder={gt`6`}
            keyboard="verbatim"
            value={props.draft.everyHours}
            disabled={props.disabled}
            onChangeText={(everyHours) => props.onChange({ ...props.draft, everyHours })}
          />
        </ListSection>
      ) : null}
      {props.draft.kind === "event" && props.allowEvent !== false ? (
        <ListSection title={gt`Event source`} separated>
          {eventOptions.map((option) => (
            <ListChoiceRow
              key={option.source}
              label={option.label}
              selected={props.draft.eventSource === option.source}
              disabled={props.disabled}
              onPress={() => props.onChange({ ...props.draft, eventSource: option.source })}
            />
          ))}
          <ListInputRow
            label={gt`Custom`}
            accessibilityLabel={gt`Event trigger`}
            placeholder={gt`What triggers it?`}
            keyboard="verbatim"
            value={props.draft.eventSource}
            disabled={props.disabled}
            onChangeText={(eventSource) => props.onChange({ ...props.draft, eventSource })}
          />
        </ListSection>
      ) : null}
      {props.draft.kind === "custom" ? (
        <ListSection title={gt`Custom schedule`} separated>
          <ListInputRow
            label={gt`Cron`}
            accessibilityLabel={gt`Custom schedule`}
            placeholder={gt`0 9 * * 1-5`}
            keyboard="verbatim"
            value={props.draft.custom}
            disabled={props.disabled}
            onChangeText={(custom) => props.onChange({ ...props.draft, custom })}
          />
        </ListSection>
      ) : null}
      {preview === null ? null : (
        <Text className="px-1 text-xs text-foreground-muted">{preview}</Text>
      )}
    </>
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

function AutomationListRow(props: {
  readonly automation: BotAutomationView;
  readonly busy: string | null;
  readonly onToggle: (automation: BotAutomationView, active: boolean) => void;
  readonly onRun: (automation: BotAutomationView) => void;
  readonly onEdit: (automation: BotAutomationView) => void;
  readonly onDelete: ((automation: BotAutomationView) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const { automation } = props;
  const active = automation.status === "active" && automation.enabled;
  const nextRun = formatMoment(automation.nextRunAt, locale);
  const lastRun = formatMoment(automation.lastRunAt, locale);
  const scheduleExpression =
    automation.schedule ??
    (automation.eventSource
      ? `event:${automation.eventSource}`
      : automation.onceAt
        ? `once:${automation.onceAt}`
        : "");
  const scheduleLabel = humanizeBotScheduleLocalized(scheduleExpression, automation.timeZone, {
    includeTimeZone: false,
    resolve,
    locale,
  });
  const timeZoneLabel = localizedBotTimeZoneLabel(automation.timeZone, locale);
  const parts = [
    automationStatusLabel(automation.status, gt),
    timeZoneLabel.length === 0
      ? scheduleLabel
      : gt`${{ schedule: scheduleLabel }} · ${{ timeZone: timeZoneLabel }}`,
    nextRun === null ? null : gt`Next run ${{ next: nextRun }}`,
    lastRun === null ? null : gt`Last run ${{ last: lastRun }}`,
  ].filter((part): part is string => part !== null && part.length > 0);
  const busy = props.busy !== null;
  const actions: MenuAction[] = [
    {
      id: "run",
      title: gt`Run now`,
      attributes: { disabled: busy },
    },
    {
      id: "toggle",
      title: active ? gt`Pause` : gt`Resume`,
      attributes: { disabled: busy || automation.status === "archived" },
    },
    {
      id: "edit",
      title: gt`Edit`,
      attributes: { disabled: busy },
    },
    ...(props.onDelete === undefined
      ? []
      : [
          {
            id: "delete",
            title: gt`Delete`,
            attributes: { destructive: true, disabled: busy },
          } satisfies MenuAction,
        ]),
  ];
  return (
    <View className="flex-row items-center bg-grouped-card pr-1">
      <View className="min-w-0 flex-1">
        <ListRowLayout
          icon="clock"
          label={automation.name}
          mark={
            <View
              className={cn("size-2 rounded-full", active ? "bg-primary" : "bg-foreground-muted")}
            />
          }
          description={parts.join(" · ")}
        />
      </View>
      <Menu
        actions={actions}
        onPressAction={({ nativeEvent }) => {
          switch (nativeEvent.event) {
            case "run":
              props.onRun(automation);
              break;
            case "toggle":
              props.onToggle(automation, !active);
              break;
            case "edit":
              props.onEdit(automation);
              break;
            case "delete":
              props.onDelete?.(automation);
              break;
          }
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Actions for ${{ name: automation.name }}`}
          className="min-h-11 min-w-11 items-center justify-center active:opacity-70"
        >
          <SymbolView
            name="ellipsis"
            size={18}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      </Menu>
    </View>
  );
}

function AutomationRunRow(props: {
  readonly run: BotAutomationRunView;
  readonly name: string;
  readonly cancelling: boolean;
  readonly busy: boolean;
  readonly onCancel: ((runId: string) => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const canCancel =
    props.onCancel !== undefined && !props.busy && botAutomationRunCanCancel(props.run.status);
  const timeLabel =
    props.run.createdAt.length > 0
      ? (formatMoment(props.run.createdAt, locale) ?? props.run.createdAt)
      : null;
  const description =
    timeLabel === null
      ? gt`${{ trigger: props.run.trigger }} · ${{ status: props.run.status }}`
      : gt`${{ trigger: props.run.trigger }} · ${{ status: props.run.status }} · ${{ time: timeLabel }}`;
  return (
    <View className="flex-row items-center bg-grouped-card pr-1">
      <View className="min-w-0 flex-1">
        <ListRowLayout
          icon={botAutomationRunCanCancel(props.run.status) ? "play" : "clock"}
          label={props.name}
          description={description}
          problem={props.run.errorMessage ?? undefined}
        />
      </View>
      {canCancel ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Cancel run`}
          disabled={props.cancelling}
          onPress={() => props.onCancel?.(props.run.runId)}
          className="min-h-11 items-center justify-center px-3 active:opacity-70"
        >
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {props.cancelling ? gt`Canceling…` : gt`Cancel run`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

interface AutomationEditorBaseline {
  readonly title: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly timeZone: string;
}

export function AutomationsCard(props: {
  readonly botId: string | null;
  readonly expectedEpoch?: number | null | undefined;
  readonly automations: ReadonlyArray<BotAutomationView>;
  readonly runs?: ReadonlyArray<BotAutomationRunView> | undefined;
  readonly runsLoading?: boolean | undefined;
  readonly runsError?: string | null | undefined;
  readonly onUpsert: MobileBotHomeReturn["upsertAutomation"];
  readonly onSetEnabled: MobileBotHomeReturn["setAutomationEnabled"];
  readonly onRunNow: MobileBotHomeReturn["runAutomationNow"];
  readonly onDelete?: MobileBotHomeReturn["deleteAutomation"] | undefined;
  readonly onCancelRun?: MobileBotHomeReturn["cancelAutomationRun"] | undefined;
  readonly onLoadRuns?: MobileBotHomeReturn["loadAutomationRuns"] | undefined;
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [editorOpen, setEditorOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingStatus, setEditingStatus] = useState<BotAutomationView["status"]>("active");
  const [editorBaseline, setEditorBaseline] = useState<AutomationEditorBaseline | null>(null);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [scheduleDraft, setScheduleDraft] = useState<BotScheduleDraft>(() =>
    defaultBotScheduleDraft(),
  );
  const [timeZone, setTimeZone] = useState(() => defaultAutomationTimeZone());
  const timeZoneOptions = botTimeZoneOptions(defaultAutomationTimeZone(), locale);
  const [customTimeZoneOpen, setCustomTimeZoneOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const editorDirty =
    editorOpen &&
    editorBaseline !== null &&
    (title !== editorBaseline.title ||
      prompt !== editorBaseline.prompt ||
      timeZone !== editorBaseline.timeZone ||
      botScheduleDraftDirty(scheduleDraft, editorBaseline.schedule));

  useReportBotDraftDirty(editorDirty, props.onDraftDirtyChange);

  const resetForm = () => {
    setEditingId(null);
    setEditingStatus("active");
    setEditorBaseline(null);
    setTitle("");
    setPrompt("");
    setScheduleDraft(defaultBotScheduleDraft());
    setTimeZone(defaultAutomationTimeZone());
    setCustomTimeZoneOpen(false);
  };

  const openNewEditor = () => {
    resetForm();
    const defaultDraft = defaultBotScheduleDraft();
    const defaultExpression = botScheduleDraftToExpression(defaultDraft);
    setEditorBaseline({
      title: "",
      prompt: "",
      schedule: defaultExpression.ok ? defaultExpression.value : "",
      timeZone: defaultAutomationTimeZone(),
    });
    setError(null);
    setNotice(null);
    setEditorOpen(true);
  };

  const edit = (automation: BotAutomationView) => {
    const automationTimeZone = automation.timeZone.trim();
    const automationPrompt = botAutomationPromptFromView(automation);
    const automationSchedule = botScheduleDraftFromAutomation(automation);
    const baselineSchedule =
      automation.schedule?.trim() ??
      (automation.eventSource
        ? `event:${automation.eventSource}`
        : automation.onceAt
          ? `once:${automation.onceAt}`
          : "");
    setEditingId(automation.automationId);
    setEditingStatus(automation.status);
    setEditorBaseline({
      title: automation.name,
      prompt: automationPrompt,
      schedule: baselineSchedule,
      timeZone: automationTimeZone,
    });
    setTitle(automation.name);
    setPrompt(automationPrompt);
    setScheduleDraft(automationSchedule);
    setTimeZone(automationTimeZone);
    setCustomTimeZoneOpen(!timeZoneOptions.some((option) => option.value === automationTimeZone));
    setError(null);
    setNotice(null);
    setEditorOpen(true);
  };

  const closeEditor = () => {
    resetForm();
    setEditorOpen(false);
  };

  const requestCloseEditor = () => {
    if (!editorDirty) {
      closeEditor();
      return;
    }
    Dialog.confirm({
      title: gt`Discard automation draft?`,
      message: gt`Your unsaved automation changes will be lost.`,
      confirmText: gt`Discard`,
      destructive: true,
      onConfirm: closeEditor,
    });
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
        setEditorOpen(false);
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  const deleteAutomation = async (automationId: string) => {
    if (props.onDelete === undefined) return;
    setBusy(`delete:${automationId}`);
    setError(null);
    setNotice(null);
    const result = await props.onDelete(automationId, props.expectedEpoch ?? null);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    if (editingId === automationId) {
      resetForm();
      setEditorOpen(false);
    }
    setNotice(gt`Deleted the automation.`);
  };

  const confirmDeleteAutomation = (automation: BotAutomationView) => {
    if (props.onDelete === undefined) return;
    Dialog.confirm({
      title: gt`Delete automation ${{ name: automation.name }}?`,
      message: gt`This removes its schedule and cancels pending runs.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void deleteAutomation(automation.automationId);
      },
    });
  };

  const setEnabled = async (automationId: string, enabled: boolean) => {
    setBusy(automationId);
    setError(null);
    setNotice(null);
    const result = await props.onSetEnabled(automationId, enabled);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) setError(errorMessage(result));
  };

  const runNow = async (automation: BotAutomationView) => {
    setBusy(`run:${automation.automationId}`);
    setError(null);
    setNotice(null);
    const result = await props.onRunNow(automation.automationId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Queued ${{ name: automation.name }}.`);
  };

  const cancelRun = async (runId: string) => {
    if (props.onCancelRun === undefined) return;
    setBusy(`cancel:${runId}`);
    setError(null);
    setNotice(null);
    const result = await props.onCancelRun(runId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Cancelled the run.`);
  };

  const loadRuns = async () => {
    if (props.onLoadRuns === undefined) return;
    setBusy("load-runs");
    setError(null);
    const result = await props.onLoadRuns({});
    setBusy(null);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  const toggleHistory = () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next) void loadRuns();
  };

  const runs = props.runs ?? [];
  const automations = props.automations.filter((automation) => !isBotPrWatchAutomation(automation));
  const previewTimeZone = isValidIanaTimeZone(timeZone) ? timeZone : undefined;

  return (
    <>
      {error !== null ? <BotNotice tone="danger" message={error} /> : null}
      {notice !== null ? <BotNotice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <ListSection
        title={gt`Automations`}
        trailing={
          automations.length > 0 ? (
            <Text className="px-1 text-xs text-foreground-muted">{String(automations.length)}</Text>
          ) : undefined
        }
        separated
        footer={gt`Scheduled and event-driven runs on the host.`}
      >
        {automations.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">{gt`No automations yet.`}</Text>
        ) : (
          automations.map((automation) => (
            <AutomationListRow
              key={automation.automationId}
              automation={automation}
              busy={busy}
              onToggle={(target, active) => {
                void setEnabled(target.automationId, active);
              }}
              onRun={(target) => {
                void runNow(target);
              }}
              onEdit={edit}
              onDelete={props.onDelete === undefined ? undefined : confirmDeleteAutomation}
            />
          ))
        )}
        <ListActionRow
          icon="plus"
          label={gt`New automation`}
          disabled={busy !== null}
          onPress={openNewEditor}
        />
      </ListSection>

      <ListSection separated>
        <ListRow
          icon="clock"
          label={gt`Run history`}
          description={
            runs.length > 0
              ? gt`${{ count: String(runs.length) }} recent runs`
              : gt`View and cancel runs`
          }
          detail={historyOpen ? gt`Hide` : gt`Show`}
          disabled={busy !== null}
          onPress={toggleHistory}
        />
        {historyOpen ? (
          <>
            {props.onLoadRuns === undefined ? null : (
              <ListActionRow
                icon="arrow.clockwise"
                label={gt`Refresh runs`}
                loading={busy === "load-runs"}
                disabled={busy !== null}
                onPress={() => void loadRuns()}
              />
            )}
            {props.runsError ? <BotNotice tone="danger" message={props.runsError} /> : null}
            {props.runsLoading === true && runs.length === 0 ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">{gt`Loading runs…`}</Text>
            ) : runs.length === 0 ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">
                {gt`No automation runs yet.`}
              </Text>
            ) : (
              runs.map((run) => {
                const automation =
                  props.automations.find((row) => row.automationId === run.automationId) ?? null;
                return (
                  <AutomationRunRow
                    key={run.runId}
                    run={run}
                    name={automation?.name ?? run.automationId}
                    cancelling={busy === `cancel:${run.runId}`}
                    busy={busy !== null}
                    onCancel={
                      props.onCancelRun === undefined ? undefined : (runId) => void cancelRun(runId)
                    }
                  />
                );
              })
            )}
          </>
        ) : null}
      </ListSection>

      {editorOpen ? (
        <Sheet
          title={editingId === null ? gt`New automation` : gt`Edit automation`}
          open={editorOpen}
          onClose={closeEditor}
          onCloseRequest={requestCloseEditor}
        >
          <SheetScrollView
            accessibilityViewIsModal
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
          >
            <ListSection title={gt`Basics`} separated>
              <ListInputRow
                label={gt`Title`}
                accessibilityLabel={gt`Automation title`}
                placeholder={gt`Automation title`}
                value={title}
                disabled={busy !== null}
                onChangeText={setTitle}
              />
              <ListInputRow
                label={gt`Prompt`}
                accessibilityLabel={gt`Automation prompt`}
                placeholder={gt`What should the bot do each run?`}
                multiline
                value={prompt}
                disabled={busy !== null}
                onChangeText={setPrompt}
              />
            </ListSection>
            <SchedulePresetPicker
              draft={scheduleDraft}
              onChange={setScheduleDraft}
              disabled={busy !== null}
              previewTimeZone={previewTimeZone}
            />
            <ListSection
              title={gt`Time zone`}
              separated
              footer={
                timeZone.trim().length === 0
                  ? undefined
                  : gt`Schedules run in ${{ zone: localizedBotTimeZoneLabel(timeZone, locale) }}.`
              }
            >
              {timeZoneOptions.map((option) => (
                <ListChoiceRow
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
              <ListChoiceRow
                label={gt`Custom`}
                selected={customTimeZoneOpen}
                disabled={busy !== null}
                onPress={() => setCustomTimeZoneOpen(true)}
              />
              {customTimeZoneOpen ? (
                <ListInputRow
                  label={gt`Time zone`}
                  accessibilityLabel={gt`Automation custom time zone`}
                  placeholder={gt`Europe/Berlin`}
                  keyboard="verbatim"
                  value={timeZone}
                  disabled={busy !== null}
                  onChangeText={setTimeZone}
                />
              ) : null}
              {timeZone.trim().length === 0 || isValidIanaTimeZone(timeZone) ? null : (
                <Text className="px-4 py-3 text-xs text-danger-foreground">
                  {gt`Enter a valid IANA time zone, such as UTC.`}
                </Text>
              )}
            </ListSection>
            {error !== null ? <BotNotice tone="danger" message={error} /> : null}
            <View className="flex-row items-center gap-3">
              <Button
                label={editingId === null ? gt`Cancel` : gt`Cancel edit`}
                tone="secondary"
                disabled={busy !== null}
                onPress={closeEditor}
              />
              <Button
                label={editingId === null ? gt`Create automation` : gt`Save automation`}
                tone="primary"
                loading={busy === "upsert"}
                disabled={busy !== null || props.botId === null}
                onPress={() => void upsert()}
              />
            </View>
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
