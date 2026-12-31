import type { MenuAction } from "@react-native-menu/menu";
import {
  botItemStatusLabel,
  botWorkerRunStatusLabel,
  formatBotItemLegacyAlias,
} from "@t3tools/client-runtime/bots";
import type {
  BotItemAssignmentEvent,
  BotItemLegacyAlias,
  BotSummary,
} from "@t3tools/contracts/bots";
import type { BotActionTraceView } from "@t3tools/contracts/rpc";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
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
  type BotChatView,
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

function itemReassignErrorMessage(
  failure: {
    readonly message: string;
    readonly conflict: { readonly code: string | null } | null;
  },
  gt: ReturnType<typeof useGT>,
): string {
  switch (failure.conflict?.code) {
    case "item_closed":
      return gt`This item is closed. Reopen it before reassigning.`;
    case "target_bot_paused":
      return gt`The target Bot is paused. Resume it before assigning work to it.`;
    case "target_bot_unavailable":
      return gt`The target Bot is unavailable. Choose an active Bot on this Home.`;
    case "different_home":
      return gt`Items can only be reassigned within the same Home.`;
    case "target_home_unavailable":
      return gt`The target Bot's Home could not be verified. Try again.`;
    case "target_chat_invalid":
      return gt`That chat can no longer receive items. Choose an open Home or side chat.`;
    case "item_not_assigned_to_bot":
      return gt`This item is no longer assigned to the Bot.`;
    case "version_conflict":
      return gt`This item changed since it was loaded. Review it and try again.`;
    case "delete_blocked":
    default:
      return failure.message.trim().length > 0
        ? failure.message
        : gt`Could not reassign this item.`;
  }
}

function itemHandoffStatusText(
  status: BotItemView["handoffStatus"],
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (status) {
    case "waiting_to_notify":
      return gt`Reassigned, waiting to notify`;
    case "notified":
      return gt`Notified`;
    case "pending_delivery":
      return gt`Notification pending`;
    case "none":
    default:
      return null;
  }
}

function assignmentPersonLabel(
  assigneeKind: "bot" | "owner",
  botId: string,
  botName: string | null | undefined,
  namesById: ReadonlyMap<string, string>,
  gt: ReturnType<typeof useGT>,
): string {
  if (assigneeKind === "owner") return gt`Me`;
  const trimmed = botName?.trim() ?? "";
  if (trimmed.length > 0) return trimmed;
  return namesById.get(botId) ?? botId;
}

function assignmentEventDescription(
  event: BotItemAssignmentEvent,
  namesById: ReadonlyMap<string, string>,
  gt: ReturnType<typeof useGT>,
): string {
  const from = assignmentPersonLabel(
    event.fromAssigneeKind,
    event.fromBotId,
    event.fromBotName,
    namesById,
    gt,
  );
  const to = assignmentPersonLabel(
    event.toAssigneeKind,
    event.toBotId,
    event.toBotName,
    namesById,
    gt,
  );
  return gt`Reassigned from ${{ from }} to ${{ to }}`;
}

function reassignChatLabel(chat: BotChatView, gt: ReturnType<typeof useGT>): string {
  const title = chat.title?.trim() ?? "";
  if (title.length > 0) return title;
  return chat.kind === "home" ? gt`Home chat` : gt`Side chat`;
}

function reassignChatKindLabel(chat: BotChatView, gt: ReturnType<typeof useGT>): string {
  return chat.kind === "home" ? gt`Home chat` : gt`Side chat`;
}

function ReassignSheet(props: {
  readonly item: BotItemView;
  readonly bots: ReadonlyArray<BotSummary>;
  readonly currentBotId: string | null;
  readonly targetChats: Readonly<Record<string, ReadonlyArray<BotChatView>>>;
  readonly onLoadTargetChats: MobileBotHomeReturn["loadReassignTargetChats"];
  readonly onReassign: MobileBotHomeReturn["reassignItem"];
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const activeBots = props.bots.filter((bot) => bot.status === "active");
  const currentBotActive =
    props.item.assigneeKind === "bot" &&
    activeBots.some((bot) => String(bot.id) === String(props.item.botId));
  const [target, setTarget] = useState<string>(
    props.item.assigneeKind === "owner" || !currentBotActive ? "owner" : String(props.item.botId),
  );
  const [note, setNote] = useState("");
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [chatsOpen, setChatsOpen] = useState(false);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targetBotId = target === "owner" ? null : target;
  const targetChats =
    targetBotId === null
      ? []
      : (props.targetChats[targetBotId] ?? []).filter(
          (chat) => chat.status === "open" && (chat.kind === "home" || chat.kind === "side"),
        );
  const defaultHomeChat = targetChats.find((chat) => chat.kind === "home") ?? null;
  const selectedChat =
    selectedChatId === null
      ? null
      : (targetChats.find((chat) => chat.chatId === selectedChatId) ?? null);
  const effectiveChatId = selectedChatId ?? defaultHomeChat?.chatId ?? null;
  const targetChatLabel =
    selectedChat !== null
      ? reassignChatLabel(selectedChat, gt)
      : defaultHomeChat !== null
        ? reassignChatLabel(defaultHomeChat, gt)
        : gt`Default`;

  const selectTarget = (next: string) => {
    if (busy) return;
    setTarget(next);
    setSelectedChatId(null);
    setChatsOpen(false);
    setError(null);
  };

  const loadChats = async (botId: string) => {
    setChatsLoading(true);
    setError(null);
    const result = await props.onLoadTargetChats(botId);
    setChatsLoading(false);
    if (result !== null && !result.ok) setError(result.error.message);
  };

  const toggleTargetChats = () => {
    if (targetBotId === null || busy) return;
    setError(null);
    if (chatsOpen) {
      setChatsOpen(false);
      return;
    }
    setChatsOpen(true);
    if (props.targetChats[targetBotId] === undefined) void loadChats(targetBotId);
  };

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const trimmedNote = note.trim();
    const result = await props.onReassign({
      itemId: props.item.itemId,
      expectedVersion: props.item.version,
      target:
        target === "owner"
          ? { kind: "owner" }
          : {
              kind: "bot",
              botId: target,
              ...(selectedChatId === null ? {} : { chatId: selectedChatId }),
            },
      ...(trimmedNote.length === 0 ? {} : { note: trimmedNote }),
    });
    setBusy(false);
    if (result === null) return;
    if (!result.ok) {
      setError(itemReassignErrorMessage(result.error, gt));
      return;
    }
    props.onClose();
  };

  return (
    <Sheet
      title={gt`Reassign item`}
      onClose={() => {
        if (!busy) props.onClose();
      }}
      dismissDisabled={busy}
    >
      <SheetScrollView
        accessibilityViewIsModal
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 12 }}
      >
        <ListSection separated>
          <ListChoiceRow
            label={gt`Me`}
            description={gt`Assigned to me`}
            selected={target === "owner"}
            disabled={busy}
            onPress={() => selectTarget("owner")}
          />
          {activeBots.map((bot) => {
            const value = String(bot.id);
            return (
              <ListChoiceRow
                key={value}
                label={bot.name}
                description={value === props.currentBotId ? gt`This bot` : undefined}
                selected={target === value}
                disabled={busy}
                onPress={() => selectTarget(value)}
              />
            );
          })}
          <ListInputRow
            label={gt`Note`}
            accessibilityLabel={gt`Handoff note`}
            placeholder={gt`Optional handoff note`}
            value={note}
            disabled={busy}
            multiline
            onChangeText={setNote}
          />
          {targetBotId !== null ? (
            <>
              <ListActionRow
                icon="bubble.left"
                label={gt`Target chat`}
                description={targetChatLabel}
                loading={chatsLoading}
                disabled={busy}
                onPress={toggleTargetChats}
              />
              {chatsOpen ? (
                chatsLoading && targetChats.length === 0 ? (
                  <ListRowLayout label={gt`Loading chats…`} />
                ) : targetChats.length === 0 ? (
                  <ListRowLayout label={gt`No open home or side chats.`} />
                ) : (
                  targetChats.map((chat) => (
                    <ListChoiceRow
                      key={chat.chatId}
                      label={reassignChatLabel(chat, gt)}
                      description={reassignChatKindLabel(chat, gt)}
                      selected={effectiveChatId === chat.chatId}
                      disabled={busy}
                      onPress={() => {
                        setSelectedChatId(chat.chatId);
                        setChatsOpen(false);
                        setError(null);
                      }}
                    />
                  ))
                )
              ) : null}
            </>
          ) : null}
          <ListActionRow
            icon="arrow.right"
            label={gt`Reassign`}
            loading={busy}
            disabled={busy}
            onPress={() => void submit()}
          />
        </ListSection>
        {error !== null ? <Notice tone="danger" message={error} /> : null}
      </SheetScrollView>
    </Sheet>
  );
}

export function ItemRow(props: {
  readonly item: BotItemView;
  readonly comments: ReadonlyArray<BotCommentView>;
  readonly bots: ReadonlyArray<BotSummary>;
  readonly currentBotId: string | null;
  readonly currentBotName?: string | null | undefined;
  readonly targetChats: Readonly<Record<string, ReadonlyArray<BotChatView>>>;
  readonly onLoadTargetChats: MobileBotHomeReturn["loadReassignTargetChats"];
  readonly onGetItem: MobileBotHomeReturn["getItem"];
  readonly onReassignItem: MobileBotHomeReturn["reassignItem"];
  readonly onUpdate: MobileBotHomeReturn["updateItem"];
  readonly onComment: MobileBotHomeReturn["addItemComment"];
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [comment, setComment] = useState("");
  const [showComment, setShowComment] = useState(false);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [loadedEvents, setLoadedEvents] = useState<ReadonlyArray<BotItemAssignmentEvent> | null>(
    null,
  );
  const [loadedAlias, setLoadedAlias] = useState<BotItemLegacyAlias | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const statusLabel = botItemStatusLabel(props.item.status);
  const statusActions: MenuAction[] = ITEM_STATUS_OPTIONS.map((status) => ({
    id: status,
    title: botItemStatusLabel(status),
    state: props.item.status === status ? "on" : undefined,
  }));
  const namesById = new Map<string, string>();
  for (const bot of props.bots) namesById.set(String(bot.id), bot.name);
  if (props.currentBotId !== null && props.currentBotName) {
    namesById.set(props.currentBotId, props.currentBotName);
  }
  const assigneeLabel =
    props.item.assigneeKind === "owner"
      ? gt`Assigned to me`
      : (namesById.get(String(props.item.botId)) ?? String(props.item.botId));
  const legacyAlias = props.item.legacyAliases?.[0] ?? loadedAlias ?? null;
  const legacyAliasLabel = legacyAlias === null ? null : formatBotItemLegacyAlias(legacyAlias);
  const assignmentEvents = props.item.assignmentEvents ?? loadedEvents ?? [];
  const handoffStatusText = itemHandoffStatusText(props.item.handoffStatus, gt);
  const handoffError = props.item.handoffError?.trim() ?? "";

  const loadItemDetail = async () => {
    if (props.onGetItem === undefined) return;
    const result = await props.onGetItem({ itemId: props.item.itemId });
    if (result === null || !result.ok) return;
    setLoadedEvents(result.value.assignmentEvents ?? result.value.item.assignmentEvents ?? []);
    setLoadedAlias(result.value.movedFrom ?? result.value.item.legacyAliases?.[0] ?? null);
  };

  const toggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    if (next) void loadItemDetail();
  };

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
          onPress={toggleExpanded}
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
          onPress={toggleExpanded}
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
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Assignee, ${{ assignee: assigneeLabel }}`}
            disabled={busy !== null}
            onPress={() => setReassignOpen(true)}
            className="active:opacity-70"
          >
            <ListRowLayout
              icon="person.crop.circle"
              label={gt`Assignee`}
              detail={assigneeLabel}
              description={
                legacyAliasLabel === null ? undefined : gt`From ${{ alias: legacyAliasLabel }}`
              }
              accessory={
                <SymbolView
                  name="chevron.right"
                  size={16}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                  weight="semibold"
                />
              }
            />
          </Pressable>
          {handoffStatusText !== null || handoffError.length > 0 ? (
            <View className="gap-0.5 px-4">
              {handoffStatusText !== null ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  {handoffStatusText}
                </Text>
              ) : null}
              {handoffError.length > 0 ? (
                <Text textRole="footnote" className="text-danger-foreground">
                  {handoffError}
                </Text>
              ) : null}
            </View>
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
          {assignmentEvents.length > 0 ? (
            <View className="gap-2">
              {assignmentEvents.map((event) => (
                <View key={event.eventId} className="gap-0.5 px-4">
                  <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                    {gt`System`}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {assignmentEventDescription(event, namesById, gt)}
                  </Text>
                  {typeof event.note === "string" && event.note.trim().length > 0 ? (
                    <Text textRole="footnote" className="text-foreground-muted">
                      {gt`Note: ${{ note: event.note.trim() }}`}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}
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
            <View className="px-4">
              <Notice tone="danger" message={error} />
            </View>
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
      {reassignOpen ? (
        <ReassignSheet
          item={props.item}
          bots={props.bots}
          currentBotId={props.currentBotId}
          targetChats={props.targetChats}
          onLoadTargetChats={props.onLoadTargetChats}
          onReassign={props.onReassignItem}
          onClose={() => setReassignOpen(false)}
        />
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
  readonly bots: ReadonlyArray<BotSummary>;
  readonly currentBotId: string | null;
  readonly currentBotName?: string | null | undefined;
  readonly targetChats: Readonly<Record<string, ReadonlyArray<BotChatView>>>;
  readonly onLoadTargetChats: MobileBotHomeReturn["loadReassignTargetChats"];
  readonly onGetItem: MobileBotHomeReturn["getItem"];
  readonly onReassignItem: MobileBotHomeReturn["reassignItem"];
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
            bots={props.bots}
            currentBotId={props.currentBotId}
            currentBotName={props.currentBotName ?? null}
            targetChats={props.targetChats}
            onLoadTargetChats={props.onLoadTargetChats}
            onGetItem={props.onGetItem}
            onReassignItem={props.onReassignItem}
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
