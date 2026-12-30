import type { MenuAction } from "@react-native-menu/menu";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { Menu } from "../../../components/ui/Menu";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import * as Dialog from "../../../components/ui/Dialog";
import {
  BOT_PR_WATCH_EVENT_IDS,
  botAutomationPromptFromView,
  buildBotPrWatchDraft,
  isBotPrWatchAutomation,
} from "../botLogic";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type { BotAutomationView, MobileBotHomeReturn } from "../useMobileBots";
import { BotNotice, errorMessage } from "./botSectionPrimitives";

function watchRepoLabel(watch: BotAutomationView): string {
  const match = /^PR watch:\s*(.+)$/i.exec(watch.name.trim());
  return match?.[1]?.trim() || watch.name;
}

function watchEventLabel(prompt: string, gt: ReturnType<typeof useGT>): string {
  if (prompt.includes("pr.approved")) return gt`PR approved`;
  if (prompt.includes("ci.failed")) return gt`CI fails`;
  return gt`PR changes`;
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
  const [formOpen, setFormOpen] = useState(false);
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [event, setEvent] = useState("pr.changed");
  const [eventSheetOpen, setEventSheetOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingStatus, setEditingStatus] = useState<BotAutomationView["status"]>("active");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const watches = props.automations.filter(isBotPrWatchAutomation);
  const dirty = (formOpen && repo.trim().length > 0) || branch.trim().length > 0;
  const eventLabels: Readonly<Record<string, string>> = {
    "pr.changed": gt`PR changes`,
    "pr.approved": gt`PR approved`,
    "ci.failed": gt`CI fails`,
  };

  useReportBotDraftDirty(dirty, props.onDraftDirtyChange);

  const resetForm = () => {
    setRepo("");
    setBranch("");
    setEvent("pr.changed");
    setEditingId(null);
    setEditingStatus("active");
    setFormOpen(false);
  };

  const openAddForm = () => {
    resetForm();
    setError(null);
    setNotice(null);
    setFormOpen(true);
  };

  const editWatch = (watch: BotAutomationView) => {
    setEditingId(watch.automationId);
    setEditingStatus(watch.status);
    setRepo(watchRepoLabel(watch));
    const prompt = botAutomationPromptFromView(watch);
    const branchMatch = / on ([^\s]+) for /.exec(prompt);
    setBranch(branchMatch?.[1] ?? "");
    setEvent(
      prompt.includes("pr.approved")
        ? "pr.approved"
        : prompt.includes("ci.failed")
          ? "ci.failed"
          : "pr.changed",
    );
    setError(null);
    setNotice(null);
    setFormOpen(true);
  };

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
      automationId: editingId,
      title: draft.value.title,
      prompt: draft.value.prompt,
      schedule: draft.value.schedule,
      timeZone: draft.value.timeZone,
      status: editingId === null ? draft.value.status : editingStatus,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      editingId === null
        ? gt`Added PR watch for ${{ repo: repo.trim() }}.`
        : gt`Saved PR watch for ${{ repo: repo.trim() }}.`,
    );
    resetForm();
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
    <>
      {error !== null ? <BotNotice tone="danger" message={error} /> : null}
      {notice !== null ? <BotNotice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <ListSection
        title={gt`GitHub PR Watch`}
        trailing={
          watches.length > 0 ? (
            <Text className="px-1 text-xs text-foreground-muted">{String(watches.length)}</Text>
          ) : undefined
        }
        separated
        footer={gt`Watch a repository for pull request changes, approvals or failed checks.`}
      >
        {watches.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {gt`No watched repositories yet.`}
          </Text>
        ) : (
          watches.map((watch) => {
            const menuActions: MenuAction[] = [
              {
                id: "edit",
                title: gt`Edit`,
                attributes: { disabled: busy !== null },
              },
              ...(props.onDelete === undefined
                ? []
                : [
                    {
                      id: "remove",
                      title: gt`Remove`,
                      attributes: { destructive: true, disabled: busy !== null },
                    } satisfies MenuAction,
                  ]),
            ];
            return (
              <View key={watch.automationId} className="flex-row items-center bg-grouped-card pr-1">
                <View className="min-w-0 flex-1">
                  <ListRowLayout
                    icon="globe"
                    label={watchRepoLabel(watch)}
                    description={watchEventLabel(botAutomationPromptFromView(watch), gt)}
                  />
                </View>
                <Menu
                  actions={menuActions}
                  onPressAction={({ nativeEvent }) => {
                    if (nativeEvent.event === "edit") editWatch(watch);
                    if (nativeEvent.event === "remove") confirmRemove(watch);
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Actions for ${{ name: watchRepoLabel(watch) }}`}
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
          })
        )}
        {!formOpen ? (
          <ListActionRow
            icon="plus"
            label={gt`Add repo`}
            disabled={busy !== null}
            onPress={openAddForm}
          />
        ) : (
          <>
            <ListInputRow
              label={gt`Repo`}
              accessibilityLabel={gt`Repository`}
              placeholder={gt`owner/repository`}
              keyboard="verbatim"
              value={repo}
              disabled={busy !== null}
              onChangeText={setRepo}
            />
            <ListInputRow
              label={gt`Branch`}
              accessibilityLabel={gt`Branch or baseline (optional)`}
              placeholder={gt`main (optional)`}
              keyboard="verbatim"
              value={branch}
              disabled={busy !== null}
              onChangeText={setBranch}
            />
            <ListRow
              label={gt`Event`}
              detail={eventLabels[event] ?? event}
              disabled={busy !== null}
              onPress={() => setEventSheetOpen(true)}
            />
            <ListActionRow
              icon="checkmark"
              label={editingId === null ? gt`Add watch` : gt`Save watch`}
              loading={busy === "add"}
              disabled={busy !== null || props.botId === null || repo.trim().length === 0}
              onPress={() => void addWatch()}
            />
            <ListActionRow
              icon="xmark"
              label={gt`Cancel`}
              disabled={busy !== null}
              onPress={resetForm}
            />
          </>
        )}
      </ListSection>
      {eventSheetOpen ? (
        <Sheet title={gt`Watch event`} onClose={() => setEventSheetOpen(false)}>
          <SheetScrollView
            accessibilityViewIsModal
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
          >
            <ListSection separated>
              {BOT_PR_WATCH_EVENT_IDS.map((eventId) => (
                <ListChoiceRow
                  key={eventId}
                  label={eventLabels[eventId] ?? eventId}
                  selected={event === eventId}
                  disabled={busy !== null}
                  onPress={() => {
                    setEvent(eventId);
                    setEventSheetOpen(false);
                  }}
                />
              ))}
            </ListSection>
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
