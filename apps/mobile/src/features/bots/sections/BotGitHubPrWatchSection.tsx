import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { BOT_PR_WATCH_EVENT_IDS, buildBotPrWatchDraft, isBotPrWatchAutomation } from "../botLogic";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type { BotAutomationView, MobileBotHomeReturn } from "../useMobileBots";
import { BotCard, BotPill, errorMessage } from "./botSectionPrimitives";

function PrWatchPanel(props: {
  readonly botId: string | null;
  readonly automations: ReadonlyArray<BotAutomationView>;
  readonly expectedEpoch?: number | null | undefined;
  readonly onUpsert?: MobileBotHomeReturn["upsertAutomation"] | undefined;
  readonly onDelete?: MobileBotHomeReturn["deleteAutomation"] | undefined;
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [event, setEvent] = useState("pr.changed");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const watches = props.automations.filter(isBotPrWatchAutomation);
  const dirty = repo.trim().length > 0 || branch.trim().length > 0;
  const eventLabels: Readonly<Record<string, string>> = {
    "pr.changed": gt`PR changes`,
    "pr.approved": gt`PR approved`,
    "ci.failed": gt`CI fails`,
  };

  useReportBotDraftDirty(dirty, props.onDraftDirtyChange);

  const addWatch = async () => {
    if (props.botId === null || props.onUpsert === undefined) {
      setError(gt`Open a saved bot before adding a PR watch.`);
      return;
    }
    const draft = buildBotPrWatchDraft({ repo, branch, event });
    if (!draft.ok) {
      setError(draft.message);
      return;
    }
    setBusy("add");
    setError(null);
    setNotice(null);
    const result = await props.onUpsert({
      botId: props.botId,
      title: draft.value.title,
      prompt: draft.value.prompt,
      schedule: draft.value.schedule,
      timeZone: draft.value.timeZone,
      status: draft.value.status,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setRepo("");
    setBranch("");
    setNotice(gt`Added PR watch for ${{ repo: repo.trim() }}.`);
  };

  const removeWatch = async (automation: BotAutomationView) => {
    if (props.onDelete === undefined) return;
    setBusy(`remove:${automation.automationId}`);
    setError(null);
    setNotice(null);
    const result = await props.onDelete(automation.automationId, props.expectedEpoch ?? null);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Removed ${{ name: automation.name }}.`);
  };

  const confirmRemove = (automation: BotAutomationView) => {
    if (props.onDelete === undefined) return;
    Dialog.confirm({
      title: gt`Remove ${{ name: automation.name }}?`,
      message: gt`This stops this PR watch automation. Existing runs stay in history.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        void removeWatch(automation);
      },
    });
  };

  return (
    <View className="gap-3">
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      {watches.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`No watched repositories yet.`}</Text>
      ) : (
        <View className="gap-2">
          {watches.map((watch) => (
            <View
              key={watch.automationId}
              className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border-subtle p-3"
            >
              <Text
                numberOfLines={1}
                className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
              >
                {watch.name}
              </Text>
              {props.onDelete === undefined ? null : (
                <Button
                  label={gt`Remove`}
                  tone="danger"
                  loading={busy === `remove:${watch.automationId}`}
                  disabled={busy !== null}
                  onPress={() => confirmRemove(watch)}
                />
              )}
            </View>
          ))}
        </View>
      )}
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <AppTextInput
          accessibilityLabel={gt`Repository`}
          placeholder={gt`owner/repository`}
          autoCapitalize="none"
          autoCorrect={false}
          value={repo}
          onChangeText={setRepo}
        />
        <AppTextInput
          accessibilityLabel={gt`Branch or baseline (optional)`}
          placeholder={gt`Branch or baseline (optional)`}
          autoCapitalize="none"
          autoCorrect={false}
          value={branch}
          onChangeText={setBranch}
        />
        <View className="flex-row flex-wrap gap-2">
          {BOT_PR_WATCH_EVENT_IDS.map((eventId) => (
            <BotPill
              key={eventId}
              label={eventLabels[eventId] ?? eventId}
              selected={event === eventId}
              disabled={busy !== null}
              onPress={() => setEvent(eventId)}
            />
          ))}
        </View>
        <Button
          label={gt`Add PR watch`}
          icon="plus"
          tone="primary"
          loading={busy === "add"}
          disabled={
            busy !== null ||
            props.botId === null ||
            props.onUpsert === undefined ||
            repo.trim().length === 0
          }
          onPress={() => void addWatch()}
        />
      </View>
    </View>
  );
}

export function GitHubPrWatchSection(props: {
  readonly botId: string | null;
  readonly automations: ReadonlyArray<BotAutomationView>;
  readonly expectedEpoch?: number | null | undefined;
  readonly onUpsert?: MobileBotHomeReturn["upsertAutomation"] | undefined;
  readonly onDelete?: MobileBotHomeReturn["deleteAutomation"] | undefined;
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);

  return (
    <BotCard
      title={gt`GitHub PR Watch`}
      subtitle={gt`Watch a repository for pull request changes, approvals or failed checks.`}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={open ? gt`Hide GitHub PR watch` : gt`Show GitHub PR watch`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        className="min-h-11 items-center justify-center self-start rounded-full bg-subtle px-3 active:opacity-70"
      >
        <Text className="text-xs font-t3-medium text-foreground">{open ? gt`Hide` : gt`Show`}</Text>
      </Pressable>
      {open ? (
        <PrWatchPanel
          botId={props.botId}
          automations={props.automations}
          expectedEpoch={props.expectedEpoch}
          onUpsert={props.onUpsert}
          onDelete={props.onDelete}
          onDraftDirtyChange={props.onDraftDirtyChange}
        />
      ) : null}
    </BotCard>
  );
}
