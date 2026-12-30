import type { MenuAction } from "@react-native-menu/menu";
import { botItemStatusLabel, botWorkerRunStatusLabel } from "@t3tools/client-runtime/bots";
import type { BotActionTraceView } from "@t3tools/contracts/rpc";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { Menu } from "../../../components/ui/Menu";
import { Notice } from "../../../components/ui/Notice";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import {
  activeBotWorkers,
  botMachineLabel,
  botMascotRecentReportWorkers,
  botMascotWorkerAvatarId,
  botWorkerKey,
  sortBotWorkersForProgress,
  type MobileBotWorkerSummary,
} from "../botLogic";
import { BotMascot, botMascotStateFromWorker } from "../BotMascot";
import {
  useBotMascotTurnItemActivity,
  type BotCommentView,
  type BotItemView,
  type BotNowView,
  type MobileBotHomeReturn,
} from "../useMobileBots";
import { errorMessage, type WorkspaceEnvironment } from "./botSectionPrimitives";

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

export function WorkerRow(props: {
  readonly worker: MobileBotWorkerSummary;
  readonly avatarId: string;
  readonly mascot?: string | null | undefined;
  readonly workerId: string | null;
  readonly crossMachineLabel: string | null;
  readonly onOpen: () => void;
  readonly onStop: MobileBotHomeReturn["stopWorker"];
  readonly onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const [pending, setPending] = useState(false);
  const preciseActivity = useBotMascotTurnItemActivity({
    environmentId: String(props.worker.environmentId),
    threadId: String(props.worker.threadId),
    runId: props.worker.latestRunId,
  });
  const mascotState = botMascotStateFromWorker(props.worker);
  const mascotActivity = mascotState === "working" ? preciseActivity : "focus";
  const statusLabel = botWorkerRunStatusLabel(props.worker.status);
  const title =
    props.worker.title?.trim() || gt`Thread ${{ id: String(props.worker.threadId).slice(0, 8) }}`;
  const meta =
    props.crossMachineLabel !== null
      ? gt`Worker · ${{ machine: props.crossMachineLabel }}`
      : props.worker.status === "running"
        ? gt`Worker`
        : gt`Worker · ${{ status: statusLabel }}`;
  const stopDisabled = pending || props.workerId === null;

  const stop = async () => {
    if (props.workerId === null) return;
    props.onError(null);
    setPending(true);
    const result = await props.onStop({
      botId: props.worker.botId,
      workerId: props.workerId,
      environmentId: props.worker.environmentId,
      threadId: props.worker.threadId,
    });
    if (result !== null && !result.ok) props.onError(errorMessage(result));
    setPending(false);
  };

  return (
    <View className="min-h-14 flex-row items-center gap-2 px-4 py-2">
      <View className="items-center justify-center">
        <BotMascot
          botId={String(props.worker.botId)}
          avatarId={props.avatarId}
          mascot={props.mascot ?? null}
          state={mascotState}
          activity={mascotActivity}
          size={28}
          badge={false}
          testID={`bot-home-worker-mascot-${String(props.worker.threadId)}`}
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open ${{ title }}, ${{ status: statusLabel }}`}
        onPress={props.onOpen}
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-1 active:opacity-70"
      >
        <Text textRole="body" numberOfLines={2} className="text-foreground">
          {title}
        </Text>
        <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
          {meta}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Stop ${{ title }}`}
        accessibilityState={{ busy: pending, disabled: stopDisabled }}
        disabled={stopDisabled}
        onPress={() => void stop()}
        className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
      >
        {pending ? (
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        ) : (
          <SymbolView
            name="stop.fill"
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        )}
      </Pressable>
    </View>
  );
}

export function ItemRow(props: {
  readonly item: BotItemView;
  readonly comments: ReadonlyArray<BotCommentView>;
  readonly onUpdate: MobileBotHomeReturn["updateItem"];
  readonly onComment: MobileBotHomeReturn["addItemComment"];
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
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
    <View>
      <View className="min-h-14 flex-row items-center gap-2 px-4 py-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ title: props.item.title }}`}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((open) => !open)}
          className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-1 active:opacity-70"
        >
          <Text textRole="body" numberOfLines={2} className="text-foreground">
            {props.item.title}
          </Text>
          <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
            {gt`#${{ number: String(props.item.number) }} · ${{ status: statusLabel }}`}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`${{ title: props.item.title }} details`}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((open) => !open)}
          className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
        >
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      </View>
      {expanded ? (
        <View className="gap-2 pb-3">
          {props.item.doneMeans ? (
            <Text textRole="footnote" className="px-4 text-foreground-muted">
              {gt`Done when: ${{ doneMeans: props.item.doneMeans }}`}
            </Text>
          ) : null}
          <View className="px-4">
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
                className="min-h-11 flex-row items-center gap-1 active:opacity-70"
              >
                <Text textRole="body" className="text-foreground">
                  {statusLabel}
                </Text>
                <SymbolView
                  name="chevron.down"
                  size={11}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              </Pressable>
            </Menu>
          </View>
          {props.comments.length > 0 ? (
            <View className="gap-2">
              {props.comments.map((entry) => (
                <View key={entry.commentId} className="gap-0.5 px-4">
                  <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                    {commentAuthorLabel(entry.authorKind, gt)}
                  </Text>
                  <Text selectable textRole="body" className="text-foreground">
                    {entry.body}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          {error !== null ? (
            <Text
              textRole="footnote"
              accessibilityRole="alert"
              className="px-4 text-danger-foreground"
            >
              {error}
            </Text>
          ) : null}
          {showComment ? (
            <View className="gap-2">
              <ListInputRow
                accessibilityLabel={gt`Comment on ${{ title: props.item.title }}`}
                placeholder={gt`Add a comment`}
                value={comment}
                onChangeText={setComment}
              />
              <View className="flex-row flex-wrap items-center gap-2 px-4">
                <Button
                  label={gt`Comment`}
                  tone="secondary"
                  loading={busy === "comment"}
                  disabled={busy !== null || comment.trim().length === 0}
                  onPress={() => void addComment()}
                />
                <Button label={gt`Close`} tone="text" onPress={() => setShowComment(false)} />
              </View>
            </View>
          ) : (
            <View className="px-4">
              <Button label={gt`Comment`} tone="secondary" onPress={() => setShowComment(true)} />
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

export function InProgressSection(props: {
  readonly items: ReadonlyArray<BotItemView>;
  readonly comments: Readonly<Record<string, ReadonlyArray<BotCommentView>>>;
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly workerIds: MobileBotHomeReturn["workerIds"];
  readonly mascot?: string | null | undefined;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly activeMachineId: string;
  readonly onOpenWorker: (worker: MobileBotWorkerSummary) => void;
  readonly onStopWorker: MobileBotHomeReturn["stopWorker"];
  readonly onAddItem: () => void;
  readonly onUpdateItem: MobileBotHomeReturn["updateItem"];
  readonly onComment: MobileBotHomeReturn["addItemComment"];
}) {
  const gt = useGT();
  const sortedWorkers = sortBotWorkersForProgress(activeBotWorkers(props.workers));
  const activeItems = props.items.filter(
    (item) => item.status !== "done" && item.status !== "canceled",
  );
  const [error, setError] = useState<string | null>(null);
  if (sortedWorkers.length === 0 && activeItems.length === 0) return null;
  const machineLabelForWorker = (worker: MobileBotWorkerSummary): string | null => {
    const workerEnvironmentId = String(worker.environmentId);
    if (workerEnvironmentId === props.activeMachineId) return null;
    return botMachineLabel(props.environments, workerEnvironmentId, gt`Unknown machine`);
  };
  const count = sortedWorkers.length + activeItems.length;
  return (
    <View className="gap-2">
      <ListSection
        title={gt`In progress`}
        trailing={
          <Text textRole="footnote" className="text-foreground-muted">
            {String(count)}
          </Text>
        }
        separated
      >
        {sortedWorkers.map((worker) => {
          const workerId =
            props.workerIds[botWorkerKey(String(worker.environmentId), String(worker.threadId))] ??
            null;
          return (
            <WorkerRow
              key={`${String(worker.environmentId)}:${String(worker.threadId)}`}
              worker={worker}
              avatarId={botMascotWorkerAvatarId(
                String(worker.environmentId),
                String(worker.threadId),
                workerId,
              )}
              mascot={props.mascot ?? null}
              workerId={workerId}
              crossMachineLabel={machineLabelForWorker(worker)}
              onOpen={() => props.onOpenWorker(worker)}
              onStop={props.onStopWorker}
              onError={setError}
            />
          );
        })}
        {activeItems.map((item) => (
          <ItemRow
            key={item.itemId}
            item={item}
            comments={props.comments[item.itemId] ?? []}
            onUpdate={props.onUpdateItem}
            onComment={props.onComment}
          />
        ))}
        <ListActionRow icon="plus" label={gt`Add item`} onPress={props.onAddItem} />
      </ListSection>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
    </View>
  );
}

function RecentReportRow(props: {
  readonly worker: MobileBotWorkerSummary;
  readonly avatarId: string;
  readonly report: BotActionTraceView;
  readonly mascot?: string | null | undefined;
  readonly meta: string;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const preciseActivity = useBotMascotTurnItemActivity({
    environmentId: String(props.worker.environmentId),
    threadId: String(props.worker.threadId),
    runId: props.worker.latestRunId,
  });
  const mascotState = props.report.reportKind === "completed" ? "done" : "idle";
  const mascotActivity = preciseActivity;
  const title =
    props.worker.title?.trim() || gt`Thread ${{ id: String(props.worker.threadId).slice(0, 8) }}`;
  return (
    <View
      testID={`bot-home-recent-report-${String(props.worker.threadId)}`}
      className="min-h-14 flex-row items-center gap-2 px-4 py-2"
    >
      <View className="items-center justify-center">
        <BotMascot
          botId={String(props.worker.botId)}
          avatarId={props.avatarId}
          mascot={props.mascot ?? null}
          state={mascotState}
          activity={mascotActivity}
          size={28}
          badge={false}
          testID={`bot-home-recent-report-mascot-${String(props.worker.threadId)}`}
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open ${{ title }}, ${{ meta: props.meta }}`}
        onPress={props.onOpen}
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-1 active:opacity-70"
      >
        <Text textRole="body" numberOfLines={2} className="text-foreground">
          {title}
        </Text>
        <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
          {props.meta}
        </Text>
      </Pressable>
    </View>
  );
}

export function RecentReportsSection(props: {
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly workerIds: Readonly<Record<string, string>>;
  readonly actions: ReadonlyArray<BotActionTraceView>;
  readonly mascot?: string | null | undefined;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly activeMachineId: string;
  readonly onOpenWorker: (worker: MobileBotWorkerSummary) => void;
}) {
  const gt = useGT();
  const entries = botMascotRecentReportWorkers(props.workers, props.workerIds, props.actions);
  if (entries.length === 0) return null;
  return (
    <ListSection
      title={gt`Recent reports`}
      trailing={
        <Text textRole="footnote" className="text-foreground-muted">
          {String(entries.length)}
        </Text>
      }
      separated
    >
      {entries.map(({ worker, avatarId, key, report }) => {
        const workerEnvironmentId = String(worker.environmentId);
        const machineLabel =
          workerEnvironmentId === props.activeMachineId
            ? null
            : botMachineLabel(props.environments, workerEnvironmentId, gt`Unknown machine`);
        const reportStatusLabel = report.reportKind === "completed" ? gt`Completed` : gt`Reported`;
        const meta =
          machineLabel === null
            ? gt`Worker · ${{ status: reportStatusLabel }}`
            : gt`Worker · ${{ machine: machineLabel }} · ${{ status: reportStatusLabel }}`;
        return (
          <RecentReportRow
            key={`recent:${key}`}
            worker={worker}
            avatarId={avatarId}
            report={report}
            mascot={props.mascot ?? null}
            meta={meta}
            onOpen={() => props.onOpenWorker(worker)}
          />
        );
      })}
    </ListSection>
  );
}

export function NewItemSheet(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreateItem: MobileBotHomeReturn["createItem"];
}) {
  const gt = useGT();
  const [title, setTitle] = useState("");
  const [doneMeans, setDoneMeans] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!props.open) return null;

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
    setBusy(false);
    if (result !== null) {
      if (!result.ok) {
        setError(errorMessage(result));
        return;
      }
      setTitle("");
      setDoneMeans("");
      props.onClose();
    }
  };

  return (
    <Sheet
      title={gt`New item`}
      onClose={() => {
        if (!busy) props.onClose();
      }}
      dismissDisabled={busy}
    >
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 12 }}>
        <ListSection separated>
          <ListInputRow
            label={gt`Item`}
            accessibilityLabel={gt`Item title`}
            placeholder={gt`What should be tracked?`}
            value={title}
            disabled={busy}
            onChangeText={setTitle}
          />
          <ListInputRow
            label={gt`Done means`}
            placeholder={gt`What counts as done? (optional)`}
            value={doneMeans}
            disabled={busy}
            onChangeText={setDoneMeans}
          />
          <ListActionRow
            icon="plus"
            label={gt`Add item`}
            loading={busy}
            onPress={() => void create()}
          />
          <ListActionRow icon="xmark" label={gt`Cancel`} disabled={busy} onPress={props.onClose} />
        </ListSection>
        {error !== null ? <Notice tone="danger" message={error} /> : null}
      </SheetScrollView>
    </Sheet>
  );
}

export function WaitingSection(props: { readonly now: BotNowView | null }) {
  const gt = useGT();
  const waits = props.now?.passiveWaits ?? [];
  if (waits.length === 0) return null;
  return (
    <ListSection
      title={gt`Waiting`}
      trailing={
        <Text textRole="footnote" className="text-foreground-muted">
          {String(waits.length)}
        </Text>
      }
      separated
    >
      {waits.map((wait) => (
        <ListRowLayout key={wait.key} icon="clock" label={wait.label} />
      ))}
    </ListSection>
  );
}
