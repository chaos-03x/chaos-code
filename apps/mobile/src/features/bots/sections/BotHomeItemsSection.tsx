import type { MenuAction } from "@react-native-menu/menu";
import { botItemStatusLabel, botWorkerRunStatusLabel } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Menu } from "../../../components/ui/Menu";
import { Notice } from "../../../components/ui/Notice";
import { OrcaSection, errorMessage } from "./botSectionPrimitives";
import {
  activeBotWorkers,
  sortBotWorkersForProgress,
  type MobileBotWorkerSummary,
} from "../botLogic";
import type {
  BotCommentView,
  BotItemView,
  BotNowView,
  MobileBotHomeReturn,
} from "../useMobileBots";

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
          loading={pending === "takeover"}
          disabled={props.busy || pending !== null}
          onPress={() => void takeOver()}
        />
      ) : takenOver ? (
        <Button
          label={gt`Hand back`}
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

export function ItemRow(props: {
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
              loading={busy === "comment"}
              disabled={busy !== null || comment.trim().length === 0}
              onPress={() => void addComment()}
            />
          </View>
          <Button label={gt`Close`} tone="text" onPress={() => setShowComment(false)} />
        </View>
      ) : (
        <Button label={gt`Comment`} tone="text" onPress={() => setShowComment(true)} />
      )}
    </View>
  );
}

export function InProgressSection(props: {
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
              loading={busy}
              disabled={busy}
              onPress={() => void create()}
            />
            <Button
              label={gt`Cancel`}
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
          tone="secondary"
          onPress={() => setShowNewItem(true)}
        />
      )}
    </OrcaSection>
  );
}

export function WaitingSection(props: { readonly now: BotNowView | null }) {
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
