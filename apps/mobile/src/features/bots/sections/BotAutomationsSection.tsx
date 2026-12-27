import {
  humanizeBotScheduleLocalized,
  localizedBotTimeZoneLabel,
} from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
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
import { BotCard, BotPill, errorMessage, formatMoment } from "./botSectionPrimitives";

const RECURRING_SCHEDULE_PRESET_KINDS = ["daily", "weekdays", "weekly", "hourly"] as const;
const SCHEDULE_PRESET_KINDS = [...RECURRING_SCHEDULE_PRESET_KINDS, "event"] as const;
type SchedulePresetOptionKind = (typeof SCHEDULE_PRESET_KINDS)[number];
type SchedulePickerPresetKind = SchedulePresetOptionKind | "custom";

const WEEKDAY_PILLS = [1, 2, 3, 4, 5, 6, 0] as const;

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

export function AutomationRow(props: {
  readonly automation: BotAutomationView;
  readonly busy: string | null;
  readonly onSetEnabled: MobileBotHomeReturn["setAutomationEnabled"];
  readonly onRunNow: MobileBotHomeReturn["runAutomationNow"];
  readonly onDelete?: ((automation: BotAutomationView) => void) | undefined;
  readonly onEdit: (automation: BotAutomationView) => void;
  readonly onError: (message: string) => void;
  readonly onRunResult: (message: string) => void;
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
          tone="secondary"
          loading={props.busy === automation.automationId}
          disabled={props.busy !== null}
          onPress={() => void setEnabled(!active)}
        />
        <Button
          label={gt`Run now`}
          tone="primary"
          loading={props.busy === `run:${automation.automationId}`}
          disabled={props.busy !== null}
          onPress={() => void runNow()}
        />
        <Button
          label={gt`Edit`}
          tone="secondary"
          disabled={props.busy !== null}
          onPress={() => props.onEdit(automation)}
        />
        {props.onDelete === undefined ? null : (
          <Button
            label={gt`Delete`}
            tone="danger"
            loading={props.busy === `delete:${automation.automationId}`}
            disabled={props.busy !== null}
            onPress={() => props.onDelete?.(automation)}
          />
        )}
      </View>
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

  return (
    <BotCard title={gt`Automations`} subtitle={gt`Scheduled and event-driven bot runs`}>
      {automations.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No automations yet. Create one to schedule recurring work.`}
        </Text>
      ) : (
        <View className="gap-2">
          {automations.map((automation) => (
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
              onDelete={props.onDelete === undefined ? undefined : confirmDeleteAutomation}
              onError={setError}
              onRunResult={setNotice}
              onEdit={edit}
            />
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      {editorOpen ? (
        <View className="gap-2 rounded-xl border border-border-subtle bg-subtle p-3">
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
                {gt`Schedules run in ${{ zone: localizedBotTimeZoneLabel(timeZone, locale) }}.`}
              </Text>
            )}
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={editingId === null ? gt`Create automation` : gt`Save automation`}
              icon={editingId === null ? "plus" : undefined}
              loading={busy === "upsert"}
              disabled={busy !== null || props.botId === null}
              onPress={() => void upsert()}
            />
            <Button
              label={editingId === null ? gt`Cancel` : gt`Cancel edit`}
              tone="secondary"
              disabled={busy !== null}
              onPress={closeEditor}
            />
          </View>
        </View>
      ) : (
        <Button
          label={gt`New automation`}
          icon="plus"
          tone="secondary"
          disabled={busy !== null}
          onPress={openNewEditor}
        />
      )}
      <View className="gap-2 rounded-xl border border-border-subtle p-3">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Run history`}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={historyOpen ? gt`Hide run history` : gt`Show run history`}
            accessibilityState={{ expanded: historyOpen, disabled: busy !== null }}
            disabled={busy !== null}
            onPress={toggleHistory}
            className="min-h-11 items-center justify-center rounded-full bg-subtle px-3 active:opacity-70"
          >
            <Text className="text-xs font-t3-medium text-foreground">
              {historyOpen ? gt`Hide` : gt`Show`}
            </Text>
          </Pressable>
        </View>
        {historyOpen ? (
          <>
            {props.onLoadRuns === undefined ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Refresh automation runs`}
                disabled={busy !== null}
                onPress={() => void loadRuns()}
                className="min-h-11 items-center justify-center self-start rounded-full bg-subtle px-3 active:opacity-70"
              >
                <Text className="text-xs font-t3-medium text-foreground">{gt`Refresh`}</Text>
              </Pressable>
            )}
            {props.runsError ? <Notice tone="danger" message={props.runsError} /> : null}
            {props.runsLoading === true && runs.length === 0 ? (
              <Text className="text-sm text-foreground-muted">{gt`Loading runs…`}</Text>
            ) : runs.length === 0 ? (
              <Text className="text-sm text-foreground-muted">{gt`No automation runs yet.`}</Text>
            ) : (
              <View className="gap-2">
                {runs.map((run) => {
                  const automation =
                    props.automations.find((row) => row.automationId === run.automationId) ?? null;
                  return (
                    <View key={run.runId} className="gap-1.5 rounded-xl bg-subtle px-3 py-2">
                      <View className="flex-row items-center gap-2">
                        <View className="min-w-0 flex-1">
                          <Text
                            numberOfLines={1}
                            className="text-sm font-t3-medium text-foreground"
                          >
                            {automation?.name ?? run.automationId}
                          </Text>
                          <Text selectable className="text-xs text-foreground-muted">
                            {gt`${{ trigger: run.trigger }} · ${{ status: run.status }}`}
                            {run.createdAt.length > 0
                              ? ` · ${formatMoment(run.createdAt, locale) ?? run.createdAt}`
                              : ""}
                          </Text>
                        </View>
                        {props.onCancelRun !== undefined &&
                        botAutomationRunCanCancel(run.status) ? (
                          <Button
                            label={gt`Cancel run`}
                            tone="secondary"
                            loading={busy === `cancel:${run.runId}`}
                            disabled={busy !== null}
                            onPress={() => void cancelRun(run.runId)}
                          />
                        ) : null}
                      </View>
                      {run.errorMessage ? (
                        <Text selectable className="text-xs text-danger-foreground">
                          {run.errorMessage}
                        </Text>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}
          </>
        ) : (
          <Text className="text-xs text-foreground-muted">
            {gt`Open run history to see recent runs and cancel active ones.`}
          </Text>
        )}
      </View>
    </BotCard>
  );
}
