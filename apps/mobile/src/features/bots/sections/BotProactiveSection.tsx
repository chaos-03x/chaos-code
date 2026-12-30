import { humanizeBotScheduleLocalized } from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import {
  botRecurringScheduleDraftFromSchedule,
  botScheduleDraftDirty,
  botScheduleDraftPreview,
  botScheduleDraftToExpression,
  BOT_PROACTIVE_TIME_ZONE,
  formatBotScheduleTimeField,
  type BotProactiveLookAroundDraft,
  type BotProactiveTidyUpDraft,
  type BotScheduleDraft,
} from "../botLogic";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type { BotProactiveSettingsView, MobileBotHomeReturn } from "../useMobileBots";
import { BotNotice, errorMessage } from "./botSectionPrimitives";

type ProactiveTarget = "look" | "tidy";
type PickerKind = "frequency" | "time";

const SCHEDULE_KINDS = ["daily", "weekdays", "weekly", "hourly", "custom"] as const;
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

function SchedulePickerSheet(props: {
  readonly target: ProactiveTarget;
  readonly kind: PickerKind;
  readonly draft: BotScheduleDraft;
  readonly onChange: (draft: BotScheduleDraft) => void;
  readonly disabled: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const presetLabels: Readonly<Record<(typeof SCHEDULE_KINDS)[number], string>> = {
    daily: gt`Daily`,
    weekdays: gt`Weekdays`,
    weekly: gt`Weekly`,
    hourly: gt`Every N hours`,
    custom: gt`Cron`,
  };
  const weekdayLabels: Readonly<Record<number, string>> = {
    0: gt`Sun`,
    1: gt`Mon`,
    2: gt`Tue`,
    3: gt`Wed`,
    4: gt`Thu`,
    5: gt`Fri`,
    6: gt`Sat`,
  };
  const preview =
    botScheduleDraftPreview(props.draft, BOT_PROACTIVE_TIME_ZONE, { resolve, locale }) ??
    props.draft.custom;
  const frequencyTitle =
    props.target === "tidy" ? gt`Memory Upkeep frequency` : gt`Look Around frequency`;
  const toggleDay = (day: number) => {
    if (props.draft.days.includes(day) && props.draft.days.length <= 1) return;
    const days = props.draft.days.includes(day)
      ? props.draft.days.filter((candidate) => candidate !== day)
      : [...props.draft.days, day].sort((left, right) => left - right);
    props.onChange({ ...props.draft, kind: "weekly", days });
  };
  const activeKind =
    props.draft.kind === "once" || props.draft.kind === "event" ? "daily" : props.draft.kind;

  return (
    <Sheet
      title={props.kind === "frequency" ? gt`Choose frequency` : gt`Choose time`}
      onClose={props.onClose}
    >
      <SheetScrollView
        accessibilityViewIsModal
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
      >
        {props.kind === "frequency" ? (
          <ListSection
            title={frequencyTitle}
            separated
            footer={preview.length > 0 ? gt`Current schedule: ${{ preview }}` : undefined}
          >
            {SCHEDULE_KINDS.map((kind) => (
              <ListChoiceRow
                key={kind}
                label={presetLabels[kind]}
                selected={activeKind === kind}
                disabled={props.disabled}
                onPress={() => {
                  props.onChange({ ...props.draft, kind });
                  props.onClose();
                }}
              />
            ))}
          </ListSection>
        ) : (
          <>
            {activeKind === "daily" || activeKind === "weekdays" || activeKind === "weekly" ? (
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
                    props.onChange({ ...props.draft, hour: formatBotScheduleTimeField(hour) })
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
                    props.onChange({
                      ...props.draft,
                      minute: minute.replace(/\D/g, "").slice(0, 2),
                    })
                  }
                  onEndEditing={(minute) =>
                    props.onChange({ ...props.draft, minute: formatBotScheduleTimeField(minute) })
                  }
                />
              </ListSection>
            ) : null}
            {activeKind === "weekly" ? (
              <ListSection title={gt`Days`} separated>
                {WEEKDAY_ORDER.map((day) => {
                  const selected = props.draft.days.includes(day);
                  return (
                    <ListChoiceRow
                      key={day}
                      label={weekdayLabels[day] ?? ""}
                      multiple
                      selected={selected}
                      disabled={props.disabled || (selected && props.draft.days.length <= 1)}
                      onPress={() => toggleDay(day)}
                    />
                  );
                })}
              </ListSection>
            ) : null}
            {activeKind === "hourly" ? (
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
            {activeKind === "custom" ? (
              <ListSection
                title={gt`Cron expression`}
                separated
                footer={gt`5-part cron (minute hour day month weekday), time zone ${{ zone: BOT_PROACTIVE_TIME_ZONE }}.`}
              >
                <ListInputRow
                  label={gt`Cron`}
                  accessibilityLabel={gt`Cron expression`}
                  placeholder={gt`0 9 * * 1-5`}
                  keyboard="verbatim"
                  value={props.draft.custom}
                  disabled={props.disabled}
                  onChangeText={(custom) => props.onChange({ ...props.draft, custom })}
                />
              </ListSection>
            ) : null}
            <ListSection>
              <ListRow
                label={gt`Current schedule`}
                detail={preview.length > 0 ? preview : gt`Not set`}
                onPress={props.onClose}
              />
            </ListSection>
            <Button label={gt`Done`} fullWidth onPress={props.onClose} />
          </>
        )}
      </SheetScrollView>
    </Sheet>
  );
}

export function ProactiveSettingsCard(props: {
  readonly botId: string | null;
  readonly proactive: BotProactiveSettingsView | null;
  readonly loading: boolean;
  readonly lastTidyRevisionId: number | null;
  readonly onSave: MobileBotHomeReturn["saveProactive"];
  readonly onRunNow: MobileBotHomeReturn["runProactiveNow"];
  readonly onUndoTidy: MobileBotHomeReturn["undoLastTidy"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  if (props.botId === null) return null;
  if (props.proactive === null) {
    return (
      <ListSection title={gt`Look Around & Memory Upkeep`}>
        {props.loading ? (
          <View className="items-center py-4">
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          </View>
        ) : (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {gt`Could not load these settings yet. Refresh to try again.`}
          </Text>
        )}
      </ListSection>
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
      onDraftDirtyChange={props.onDraftDirtyChange}
    />
  );
}

export function ProactiveSettingsContent(props: {
  readonly botId: string;
  readonly proactive: BotProactiveSettingsView;
  readonly lastTidyRevisionId: number | null;
  readonly onSave: MobileBotHomeReturn["saveProactive"];
  readonly onRunNow: MobileBotHomeReturn["runProactiveNow"];
  readonly onUndoTidy: MobileBotHomeReturn["undoLastTidy"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const [lookAroundEnabled, setLookAroundEnabled] = useState(props.proactive.lookAround.enabled);
  const [lookAroundSchedule, setLookAroundSchedule] = useState<BotScheduleDraft>(() =>
    botRecurringScheduleDraftFromSchedule(props.proactive.lookAround.schedule),
  );
  const [lookAroundFocus, setLookAroundFocus] = useState(props.proactive.lookAround.focus);
  const [tidyUpEnabled, setTidyUpEnabled] = useState(props.proactive.tidyUp.enabled);
  const [tidyUpSchedule, setTidyUpSchedule] = useState<BotScheduleDraft>(() =>
    botRecurringScheduleDraftFromSchedule(props.proactive.tidyUp.schedule),
  );
  const [picker, setPicker] = useState<{
    readonly target: ProactiveTarget;
    readonly kind: PickerKind;
  } | null>(null);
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
  const dirty = lookAroundDirty || tidyUpDirty;
  const savedLookAroundSummary = humanizeBotScheduleLocalized(
    props.proactive.lookAround.schedule,
    BOT_PROACTIVE_TIME_ZONE,
    { resolve, locale },
  );
  const savedTidyUpSummary = humanizeBotScheduleLocalized(
    props.proactive.tidyUp.schedule,
    BOT_PROACTIVE_TIME_ZONE,
    { resolve, locale },
  );
  const lookAroundPreview = botScheduleDraftPreview(lookAroundSchedule, BOT_PROACTIVE_TIME_ZONE, {
    resolve,
    locale,
  });
  const tidyUpPreview = botScheduleDraftPreview(tidyUpSchedule, BOT_PROACTIVE_TIME_ZONE, {
    resolve,
    locale,
  });
  const presetName = (draft: BotScheduleDraft): string => {
    switch (draft.kind) {
      case "daily":
        return gt`Daily`;
      case "weekdays":
        return gt`Weekdays`;
      case "weekly":
        return gt`Weekly`;
      case "hourly":
        return gt`Every N hours`;
      case "custom":
        return gt`Cron`;
      case "event":
        return gt`Event`;
      case "once":
        return gt`Once`;
    }
  };
  const weekdayLabels: Readonly<Record<number, string>> = {
    0: gt`Sun`,
    1: gt`Mon`,
    2: gt`Tue`,
    3: gt`Wed`,
    4: gt`Thu`,
    5: gt`Fri`,
    6: gt`Sat`,
  };
  const timeDetail = (draft: BotScheduleDraft): string => {
    if (draft.kind === "hourly") {
      return gt`Every ${{ count: draft.everyHours || "6" }} hours`;
    }
    if (draft.kind === "custom") {
      return draft.custom.trim().length > 0 ? draft.custom : gt`Not set`;
    }
    const time = `${draft.hour.padStart(2, "0")}:${draft.minute.padStart(2, "0")}`;
    if (draft.kind === "weekly") {
      const days = [...draft.days]
        .sort((left, right) => left - right)
        .map((day) => weekdayLabels[day] ?? String(day))
        .join(", ");
      return days.length > 0 ? `${days} ${time}` : time;
    }
    return time;
  };

  useReportBotDraftDirty(dirty, props.onDraftDirtyChange);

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

  const saveSettings = async () => {
    if (!lookAroundDirty && !tidyUpDirty) return;
    setBusy("save");
    setLookAroundError(null);
    setTidyUpError(null);
    setNotice(null);
    if (lookAroundDirty && !(await persistLookAround())) {
      setBusy(null);
      return;
    }
    if (tidyUpDirty && !(await persistTidyUp())) {
      setBusy(null);
      return;
    }
    if (lookAroundDirty && tidyUpDirty) {
      setNotice(gt`Saved`);
    } else {
      setNotice(lookAroundDirty ? gt`Look Around saved.` : gt`Memory Upkeep saved.`);
    }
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

  const activeDraft =
    picker === null ? null : picker.target === "look" ? lookAroundSchedule : tidyUpSchedule;

  return (
    <>
      {notice === null ? null : <BotNotice message={notice} onDismiss={() => setNotice(null)} />}
      <ListSection
        title={gt`Look Around & Memory Upkeep`}
        separated
        footer={gt`Both run on the host on schedule; changes apply after you save.`}
      >
        <ListToggleRow
          icon="waveform"
          label={gt`Look Around`}
          description={
            lookAroundEnabled
              ? (lookAroundPreview ?? savedLookAroundSummary)
              : gt`Off · Turn on to set frequency, time and focus`
          }
          value={lookAroundEnabled}
          disabled={disabled}
          onValueChange={setLookAroundEnabled}
        />
        {lookAroundEnabled ? (
          <>
            <ListRow
              label={gt`Frequency`}
              detail={presetName(lookAroundSchedule)}
              disabled={disabled}
              onPress={() => setPicker({ target: "look", kind: "frequency" })}
            />
            <ListRow
              label={gt`Time`}
              detail={timeDetail(lookAroundSchedule)}
              disabled={disabled}
              onPress={() => setPicker({ target: "look", kind: "time" })}
            />
            <ListInputRow
              label={gt`Focus`}
              accessibilityLabel={gt`Look Around focus`}
              placeholder={gt`What should it keep an eye on? (optional)`}
              value={lookAroundFocus}
              disabled={disabled}
              onChangeText={setLookAroundFocus}
            />
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Look now`}
              loading={busy === "run-look"}
              disabled={disabled}
              onPress={() => void lookNow()}
            />
          </>
        ) : null}
        <ListToggleRow
          icon="archivebox"
          label={gt`Memory Upkeep`}
          description={
            tidyUpEnabled
              ? (tidyUpPreview ?? savedTidyUpSummary)
              : gt`Off · Turn on to set frequency (keeps memory tidy)`
          }
          value={tidyUpEnabled}
          disabled={disabled}
          onValueChange={setTidyUpEnabled}
        />
        {tidyUpEnabled ? (
          <>
            <ListRow
              label={gt`Frequency`}
              detail={presetName(tidyUpSchedule)}
              disabled={disabled}
              onPress={() => setPicker({ target: "tidy", kind: "frequency" })}
            />
            <ListRow
              label={gt`Time`}
              detail={timeDetail(tidyUpSchedule)}
              disabled={disabled}
              onPress={() => setPicker({ target: "tidy", kind: "time" })}
            />
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Tidy now`}
              loading={busy === "run-tidy"}
              disabled={disabled}
              onPress={() => void tidyNow()}
            />
          </>
        ) : null}
        {props.lastTidyRevisionId === null ? null : (
          <ListActionRow
            icon="arrow.uturn.backward"
            label={gt`Undo last tidy`}
            tone="danger"
            loading={busy === "undo-tidy"}
            disabled={disabled}
            onPress={confirmUndoLastTidy}
          />
        )}
        <ListActionRow
          icon="checkmark"
          label={gt`Save settings`}
          loading={busy === "save"}
          disabled={disabled || !dirty}
          onPress={() => void saveSettings()}
        />
      </ListSection>
      {lookAroundError === null ? null : <BotNotice tone="danger" message={lookAroundError} />}
      {tidyUpError === null ? null : <BotNotice tone="danger" message={tidyUpError} />}
      {picker !== null && activeDraft !== null ? (
        <SchedulePickerSheet
          target={picker.target}
          kind={picker.kind}
          draft={activeDraft}
          disabled={disabled}
          onChange={picker.target === "look" ? setLookAroundSchedule : setTidyUpSchedule}
          onClose={() => setPicker(null)}
        />
      ) : null}
    </>
  );
}
