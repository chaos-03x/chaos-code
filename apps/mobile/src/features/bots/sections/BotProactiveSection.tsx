import { humanizeBotScheduleLocalized } from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import {
  botRecurringScheduleDraftFromSchedule,
  botScheduleDraftDirty,
  botScheduleDraftPreview,
  botScheduleDraftToExpression,
  BOT_PROACTIVE_TIME_ZONE,
  type BotProactiveLookAroundDraft,
  type BotProactiveTidyUpDraft,
  type BotScheduleDraft,
} from "../botLogic";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type { BotProactiveSettingsView, MobileBotHomeReturn } from "../useMobileBots";
import { SchedulePresetPicker } from "./BotAutomationsSection";
import { BotCard, errorMessage } from "./botSectionPrimitives";

function ProactiveSummaryCard(props: {
  readonly title: string;
  readonly enabled: boolean;
  readonly disabled: boolean;
  readonly expanded: boolean;
  readonly summary: string;
  readonly accessibilityLabel: string;
  readonly editLabel: string;
  readonly hideLabel: string;
  readonly onToggle: (value: boolean) => void;
  readonly onToggleExpanded: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="flex-row items-start gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.accessibilityLabel}
          accessibilityHint={props.summary}
          accessibilityState={{ expanded: props.expanded, disabled: props.disabled }}
          disabled={props.disabled}
          onPress={props.onToggleExpanded}
          className="min-h-11 min-w-0 flex-1 justify-center gap-1 active:opacity-70"
        >
          <View className="flex-row flex-wrap items-center gap-2">
            <Text className="text-sm font-t3-medium text-foreground">{props.title}</Text>
            <View className="rounded-full bg-subtle px-2 py-0.5">
              <Text className="text-[11px] font-t3-bold text-foreground-muted">
                {props.enabled ? gt`On` : gt`Off`}
              </Text>
            </View>
          </View>
          <Text className="text-xs text-foreground-muted">{props.summary}</Text>
          <Text className="text-xs font-t3-medium text-primary-text">
            {props.expanded ? props.hideLabel : props.editLabel}
          </Text>
        </Pressable>
        <View className="min-h-11 justify-center">
          <ThemedSwitch
            accessibilityLabel={props.title}
            disabled={props.disabled}
            value={props.enabled}
            onValueChange={props.onToggle}
          />
        </View>
      </View>
      {props.children}
    </View>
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
  const [lookAroundOpen, setLookAroundOpen] = useState(false);
  const [tidyUpOpen, setTidyUpOpen] = useState(false);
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
  const lookAroundTitle = gt`Look Around`;
  const tidyUpTitle = gt`Memory Upkeep`;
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
  const lookAroundSummary =
    botScheduleDraftPreview(lookAroundSchedule, BOT_PROACTIVE_TIME_ZONE, { resolve, locale }) ??
    savedLookAroundSummary;
  const tidyUpSummary =
    botScheduleDraftPreview(tidyUpSchedule, BOT_PROACTIVE_TIME_ZONE, { resolve, locale }) ??
    savedTidyUpSummary;
  const editScheduleLabel = gt`Edit schedule`;
  const hideScheduleLabel = gt`Hide schedule`;

  useReportBotDraftDirty(lookAroundDirty || tidyUpDirty, props.onDraftDirtyChange);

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
      <ProactiveSummaryCard
        title={lookAroundTitle}
        enabled={lookAroundEnabled}
        disabled={disabled}
        expanded={lookAroundOpen}
        summary={lookAroundSummary}
        accessibilityLabel={
          lookAroundOpen
            ? gt`Hide ${{ name: lookAroundTitle }} schedule`
            : gt`Edit ${{ name: lookAroundTitle }} schedule`
        }
        editLabel={editScheduleLabel}
        hideLabel={hideScheduleLabel}
        onToggle={setLookAroundEnabled}
        onToggleExpanded={() => setLookAroundOpen((open) => !open)}
      >
        {lookAroundOpen ? (
          <View className="gap-2 rounded-xl bg-subtle p-3">
            <Text className="text-xs text-foreground-muted">
              {gt`Occasionally spots next steps worth suggesting`}
            </Text>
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
            </View>
          </View>
        ) : null}
        {lookAroundError === null ? null : <Notice tone="danger" message={lookAroundError} />}
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt`Look now`}
            tone="primary"
            loading={busy === "run-look"}
            disabled={disabled}
            onPress={() => void lookNow()}
          />
        </View>
      </ProactiveSummaryCard>
      <ProactiveSummaryCard
        title={tidyUpTitle}
        enabled={tidyUpEnabled}
        disabled={disabled}
        expanded={tidyUpOpen}
        summary={tidyUpSummary}
        accessibilityLabel={
          tidyUpOpen
            ? gt`Hide ${{ name: tidyUpTitle }} schedule`
            : gt`Edit ${{ name: tidyUpTitle }} schedule`
        }
        editLabel={editScheduleLabel}
        hideLabel={hideScheduleLabel}
        onToggle={setTidyUpEnabled}
        onToggleExpanded={() => setTidyUpOpen((open) => !open)}
      >
        {tidyUpOpen ? (
          <View className="gap-2 rounded-xl bg-subtle p-3">
            <Text className="text-xs text-foreground-muted">{gt`Keeps the bot's memory tidy`}</Text>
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
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Save`}
                accessibilityLabel={gt`Save Memory Upkeep`}
                tone="secondary"
                loading={busy === "save-tidy"}
                disabled={disabled || !tidyUpDirty}
                onPress={() => void saveTidyUp()}
              />
            </View>
          </View>
        ) : null}
        {tidyUpError === null ? null : <Notice tone="danger" message={tidyUpError} />}
        <View className="flex-row flex-wrap gap-2">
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
      </ProactiveSummaryCard>
      {notice === null ? null : <Notice message={notice} onDismiss={() => setNotice(null)} />}
    </BotCard>
  );
}
