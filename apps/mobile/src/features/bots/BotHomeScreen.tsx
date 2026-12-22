import type { StaticScreenProps } from "@react-navigation/native";
import type { BotActionTraceView, BotConnectorPlatform, ThreadId } from "@t3tools/contracts";
import { ThreadId as ThreadIdSchema } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useWorkspaceEnvironments } from "../../state/workspace";
import {
  BOT_MEMORY_FILES,
  botActionTraceChain,
  botAutomationPromptFromView,
  botBackupSummary,
  botBackupVerificationSummary,
  botChatThreadState,
  botGroupThreadsForGroup,
  botImportApplySummary,
  botPreflightFailureReasons,
  botSwitchPreflightSatisfied,
  botWaitAnswerNotice,
  botWaitVersion,
  deviceTimeZone,
  normalizeBotHomeRouteParams,
  resolveBotEnvironmentId,
  type BotActionStatus,
  type BotConnectorAccountSummary,
  type BotMemoryFileName,
  type BotSwitchGateState,
  type BotWaitDecisionKind,
  type MobileBotWorkerSummary,
} from "./botLogic";
import {
  useBotHome,
  useBotMemory,
  type BotAutomationView,
  type BotGroupRouteView,
  type BotGroupRunStopView,
  type BotGroupThreadView,
  type BotChatView,
  type BotCommentView,
  type BotCoordinatorStateView,
  type BotGroupView,
  type BotItemView,
  type BotNowView,
  type BotRecordView,
  type BotThreadControlView,
  type MobileBotWaitRow,
  type MobileBotHomeReturn,
  type MobileBotMemoryReturn,
  type BotCallResult,
} from "./useMobileBots";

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

function errorMessage(result: BotCallResult<unknown>): string {
  if (result.ok) return "";
  const conflict = result.error.conflict;
  if (conflict !== null && conflict.expectedVersion !== null && conflict.actualVersion !== null) {
    return `${result.error.message} (expected v${conflict.expectedVersion}, server v${conflict.actualVersion})`;
  }
  return result.error.message;
}

function BotSummaryCard(props: { readonly bot: BotRecordView }) {
  const gt = useGT();
  return (
    <BotCard title={props.bot.name} subtitle={gt`Bot profile`}>
      <View className="flex-row flex-wrap gap-2">
        <Chip
          size="small"
          label={
            props.bot.status === "active"
              ? gt`Active`
              : props.bot.status === "paused"
                ? gt`Paused`
                : gt`Archived`
          }
          selected={props.bot.status === "active"}
        />
        {props.bot.templateId !== null ? (
          <Chip size="small" label={gt`Template: ${{ id: props.bot.templateId }}`} />
        ) : (
          <Chip size="small" label={gt`Blank bot`} />
        )}
        {props.bot.mascot !== null ? (
          <Chip size="small" label={gt`Mascot: ${{ mascot: props.bot.mascot }}`} />
        ) : null}
      </View>
    </BotCard>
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
    <BotCard title={gt`Home chat`} subtitle={gt`The bot's main coordination chat`}>
      {props.chat === null ? (
        <Text className="text-sm text-foreground-muted">{gt`No home chat loaded yet.`}</Text>
      ) : (
        <View className="gap-1 rounded-xl bg-subtle p-3">
          <Text className="font-t3-medium text-foreground">
            {props.chat.title ?? gt`Home chat`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Chat ${{ id: props.chat.chatId }} · ${{ status: props.chat.status }}`}
          </Text>
          {thread.locationState === "preparing" ? (
            <Text className="text-xs text-foreground-muted">
              {gt`Preparing the bot's native thread…`}
            </Text>
          ) : thread.locationState === "failed" ? (
            <Text className="text-xs text-foreground-muted">
              {gt`The bot's native thread failed to prepare.`}
            </Text>
          ) : thread.target === null ? (
            <Text className="text-xs text-foreground-muted">
              {gt`No native thread is bound to this chat yet.`}
            </Text>
          ) : null}
        </View>
      )}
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
  return (
    <View className="flex-row items-center gap-3 rounded-xl border border-border-subtle p-3">
      <View className="min-w-0 flex-1">
        <Text numberOfLines={1} className="font-t3-medium text-foreground">
          {props.chat.title ?? gt`Side chat`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`${{ id: props.chat.chatId }} · ${{ status: props.chat.status }}`}
        </Text>
        {thread.locationState === "preparing" ? (
          <Text className="text-xs text-foreground-muted">{gt`Preparing the native thread…`}</Text>
        ) : thread.locationState === "failed" ? (
          <Text className="text-xs text-foreground-muted">
            {gt`The native thread failed to prepare.`}
          </Text>
        ) : null}
      </View>
      <View className="flex-row gap-2">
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
    <BotCard title={gt`Side chats`} subtitle={gt`Focused conversations attached to this bot`}>
      <View className="flex-row gap-2">
        <AppTextInput
          accessibilityLabel={gt`Side chat title`}
          placeholder={gt`What should this side chat cover?`}
          value={title}
          onChangeText={setTitle}
          className="min-h-11 flex-1 py-2"
        />
        <Button
          label={gt`Open`}
          size="compact"
          loading={busy === "open"}
          disabled={busy !== null}
          onPress={() => void open()}
        />
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {props.chats.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No side chats yet. Open one to start a focused conversation.`}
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

function NeedsNowCard(props: { readonly now: BotNowView | null; readonly needsYou: number }) {
  const gt = useGT();
  if (props.now === null) {
    return (
      <BotCard title={gt`Needs you`}>
        <Text className="text-sm text-foreground-muted">{gt`Loading bot needs…`}</Text>
      </BotCard>
    );
  }
  return (
    <BotCard
      title={gt`Needs you`}
      subtitle={gt`${{ needs: String(props.needsYou) }} needing you · ${{ working: String(props.now.working) }} working`}
    >
      {props.now.needs.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`Nothing needs you right now.`}</Text>
      ) : (
        <View className="gap-2">
          {props.now.needs.map((need) => (
            <View key={need.key} className="rounded-xl bg-subtle p-3">
              <Text className="font-t3-medium text-foreground">{need.title ?? need.kind}</Text>
              <Text selectable className="text-xs text-foreground-muted">
                {need.kind}
                {need.chatId === null ? "" : ` · ${need.chatId}`}
              </Text>
            </View>
          ))}
        </View>
      )}
      {props.now.passiveWaits.length > 0 ? (
        <View className="gap-1">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Waiting in background`}
          </Text>
          {props.now.passiveWaits.map((wait) => (
            <Text key={wait.key} className="text-sm text-foreground-muted">
              {wait.label}
            </Text>
          ))}
        </View>
      ) : null}
    </BotCard>
  );
}

function statusLabel(status: BotItemView["status"], gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "planned":
      return gt`Planned`;
    case "working":
      return gt`Working`;
    case "waiting":
      return gt`Waiting`;
    case "needs_you":
      return gt`Needs you`;
    case "done":
      return gt`Done`;
    case "canceled":
      return gt`Canceled`;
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

type BotItemUpdateStatus = BotItemView["status"];

function ItemRow(props: {
  readonly item: BotItemView;
  readonly comments: ReadonlyArray<BotCommentView>;
  readonly onUpdate: MobileBotHomeReturn["updateItem"];
  readonly onComment: MobileBotHomeReturn["addItemComment"];
}) {
  const gt = useGT();
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const updateStatus = async (status: BotItemUpdateStatus) => {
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
    <View className="gap-2 rounded-2xl border border-border-subtle p-3">
      <View className="flex-row items-start gap-2">
        <Text className="text-xs font-t3-bold text-foreground-muted">#{props.item.number}</Text>
        <View className="min-w-0 flex-1 gap-1">
          <Text className="font-t3-medium text-foreground">{props.item.title}</Text>
          {props.item.doneMeans ? (
            <Text className="text-xs text-foreground-muted">
              {gt`Done means: ${{ doneMeans: props.item.doneMeans }}`}
            </Text>
          ) : null}
          <Text selectable className="text-xs text-foreground-muted">
            {gt`${{ status: statusLabel(props.item.status, gt) }} · v${{ version: String(props.item.version) }}`}
          </Text>
        </View>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 6 }}
      >
        {ITEM_STATUS_OPTIONS.map((status) => (
          <Chip
            key={status}
            size="small"
            label={statusLabel(status, gt)}
            selected={props.item.status === status}
            disabled={busy !== null}
            onPress={() => void updateStatus(status)}
          />
        ))}
      </ScrollView>
      {props.comments.length > 0 ? (
        <View className="gap-1 rounded-xl bg-subtle p-2">
          {props.comments.map((comment) => (
            <View key={comment.commentId} className="rounded-lg bg-subtle p-2">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                {comment.authorKind}
              </Text>
              <Text selectable className="text-sm text-foreground">
                {comment.body}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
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
    </View>
  );
}

function ItemsCard(props: {
  readonly items: ReadonlyArray<BotItemView>;
  readonly comments: Readonly<Record<string, ReadonlyArray<BotCommentView>>>;
  readonly onCreate: MobileBotHomeReturn["createItem"];
  readonly onUpdate: MobileBotHomeReturn["updateItem"];
  readonly onComment: MobileBotHomeReturn["addItemComment"];
}) {
  const gt = useGT();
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
    const result = await props.onCreate({
      title: trimmed,
      ...(doneMeans.trim().length === 0 ? {} : { doneMeans: doneMeans.trim() }),
    });
    if (result !== null) {
      if (result.ok) {
        setTitle("");
        setDoneMeans("");
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(false);
  };

  return (
    <BotCard title={gt`Items`} subtitle={gt`Tracked work, evidence and completion conditions`}>
      {props.items.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No items yet. Create one for work that should keep being tracked.`}
        </Text>
      ) : (
        <View className="gap-3">
          {props.items.map((item) => (
            <ItemRow
              key={item.itemId}
              item={item}
              comments={props.comments[item.itemId] ?? []}
              onUpdate={props.onUpdate}
              onComment={props.onComment}
            />
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">{gt`New item`}</Text>
        <AppTextInput
          accessibilityLabel={gt`Item title`}
          placeholder={gt`Item title`}
          value={title}
          onChangeText={setTitle}
        />
        <AppTextInput
          accessibilityLabel={gt`Done means`}
          placeholder={gt`What counts as done? (optional)`}
          value={doneMeans}
          onChangeText={setDoneMeans}
        />
        <Button
          label={gt`Create item`}
          icon="plus"
          size="compact"
          loading={busy}
          disabled={busy}
          onPress={() => void create()}
        />
      </View>
    </BotCard>
  );
}

function WaitRow(props: {
  readonly wait: MobileBotWaitRow;
  readonly busy: boolean;
  readonly onAnswer: MobileBotHomeReturn["answerWait"];
  readonly onResolve: MobileBotHomeReturn["resolveWait"];
}) {
  const gt = useGT();
  const [answer, setAnswer] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const active = props.wait.status === "active";

  const answerWith = async (decision: BotWaitDecisionKind, text?: string) => {
    setPending(decision);
    setError(null);
    setNotice(null);
    const result = await props.onAnswer({
      waitId: props.wait.waitId,
      decision: { kind: decision, ...(text === undefined ? {} : { text }) },
      // The wait list has no version until an answer's result hands one back.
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
  };

  const submitAnswer = async () => {
    const trimmed = answer.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter an answer for the bot.`);
      return;
    }
    await answerWith("answer", trimmed);
  };

  const resolve = async () => {
    setPending("resolve");
    setError(null);
    setNotice(null);
    const result = await props.onResolve({ waitId: props.wait.waitId, status: "resolved" });
    setPending(null);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="min-w-0 gap-0.5">
        <Text className="font-t3-medium text-foreground">{props.wait.reason}</Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`${{ id: props.wait.waitId }} · ${{ status: props.wait.status }} · ${{ kind: props.wait.kind }}`}
        </Text>
      </View>
      {active ? (
        <View className="gap-2">
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Approve`}
              size="compact"
              loading={pending === "approve"}
              disabled={props.busy || pending !== null}
              onPress={() => void answerWith("approve")}
            />
            <Button
              label={gt`Reject`}
              size="compact"
              tone="secondary"
              loading={pending === "reject"}
              disabled={props.busy || pending !== null}
              onPress={() => void answerWith("reject")}
            />
            <Button
              label={gt`Resolve`}
              size="compact"
              tone="secondary"
              loading={pending === "resolve"}
              disabled={props.busy || pending !== null}
              onPress={() => void resolve()}
            />
          </View>
          <View className="flex-row gap-2">
            <AppTextInput
              accessibilityLabel={gt`Answer for wait ${{ id: props.wait.waitId }}`}
              placeholder={gt`Answer the bot`}
              value={answer}
              onChangeText={setAnswer}
              className="min-h-11 flex-1 py-2"
            />
            <Button
              label={gt`Answer`}
              size="compact"
              loading={pending === "answer"}
              disabled={props.busy || pending !== null}
              onPress={() => void submitAnswer()}
            />
          </View>
        </View>
      ) : props.wait.resolution === null ? null : (
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Resolution: ${{ resolution: props.wait.resolution }}`}
        </Text>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </View>
  );
}

function WaitsCard(props: {
  readonly waits: ReadonlyArray<MobileBotWaitRow>;
  readonly onUpsert: MobileBotHomeReturn["upsertWait"];
  readonly onResolve: MobileBotHomeReturn["resolveWait"];
  readonly onAnswer: MobileBotHomeReturn["answerWait"];
}) {
  const gt = useGT();
  const [reason, setReason] = useState("");
  const [kind, setKind] = useState("event");
  const [waitId, setWaitId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const upsert = async () => {
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter why the bot is waiting.`);
      return;
    }
    setBusy("upsert");
    setError(null);
    const result = await props.onUpsert({
      reason: trimmed,
      kind: kind.trim().length === 0 ? "event" : kind.trim(),
    });
    if (result !== null) {
      if (result.ok) {
        setReason("");
        setWaitId(result.value.wait.waitId);
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  const resolve = async (targetWaitId: string) => {
    setBusy(targetWaitId);
    setError(null);
    const result = await props.onResolve({ waitId: targetWaitId, status: "resolved" });
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  return (
    <BotCard
      title={gt`Waits`}
      subtitle={gt`Upsert a wait for decisions or events, then answer or resolve it`}
    >
      {props.waits.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`No active waits right now.`}</Text>
      ) : (
        <View className="gap-2">
          {props.waits.map((wait) => (
            <WaitRow
              key={wait.waitId}
              wait={wait}
              busy={busy !== null}
              onAnswer={props.onAnswer}
              onResolve={props.onResolve}
            />
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <AppTextInput
          accessibilityLabel={gt`Wait reason`}
          placeholder={gt`Why is the bot waiting?`}
          value={reason}
          onChangeText={setReason}
        />
        <AppTextInput
          accessibilityLabel={gt`Wait kind`}
          placeholder="event"
          autoCapitalize="none"
          autoCorrect={false}
          value={kind}
          onChangeText={setKind}
        />
        <Button
          label={gt`Upsert wait`}
          size="compact"
          loading={busy === "upsert"}
          disabled={busy !== null}
          onPress={() => void upsert()}
        />
        <View className="h-px bg-border-subtle" />
        <View className="flex-row gap-2">
          <AppTextInput
            accessibilityLabel={gt`Wait ID to resolve`}
            placeholder={gt`Wait ID`}
            autoCapitalize="none"
            autoCorrect={false}
            value={waitId}
            onChangeText={setWaitId}
            className="min-h-11 flex-1 py-2"
          />
          <Button
            label={gt`Resolve wait`}
            size="compact"
            tone="secondary"
            loading={busy === waitId && waitId.length > 0}
            disabled={busy !== null || waitId.trim().length === 0}
            onPress={() => void resolve(waitId.trim())}
          />
        </View>
      </View>
    </BotCard>
  );
}

function formatRevisionTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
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
    <BotCard title={gt`Memory & SOUL`} subtitle={gt`Home files with revisioned writes and undo`}>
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
            {conflict.expectedVersion !== null && conflict.actualVersion !== null
              ? gt`Expected v${{ expected: String(conflict.expectedVersion) }} but the server has v${{ actual: String(conflict.actualVersion) }}. Your draft is kept; reload to see the latest file.`
              : conflict.message}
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
                  {gt`v${{ revision: String(revision.revision) }} · ${{ kind: revision.kind }}`}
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

function workerBucketLabel(bucket: BotWorkerControlBucket, gt: ReturnType<typeof useGT>): string {
  switch (bucket) {
    case "bot_managed":
      return gt`Bot-managed`;
    case "user_taken_over":
      return gt`Taken over`;
    case "user_owned":
      return gt`User-owned`;
  }
}

function workerRunStatusLabel(
  status: MobileBotWorkerSummary["status"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "running":
      return gt`Running`;
    case "waiting":
      return gt`Waiting`;
    case "idle":
      return gt`Idle`;
    case "completed":
      return gt`Completed`;
    case "failed":
      return gt`Failed`;
    case "unknown":
      return gt`Unknown`;
  }
}

function actionStatusLabel(status: BotActionStatus, gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "pending":
      return gt`Pending`;
    case "claimed":
      return gt`Claimed`;
    case "dispatched_unknown":
      return gt`Dispatch unconfirmed`;
    case "accepted":
      return gt`Accepted`;
    case "frozen_unknown":
      return gt`Frozen (unknown)`;
    case "completed":
      return gt`Completed`;
    case "cancelled":
      return gt`Canceled`;
    case "rejected":
      return gt`Rejected`;
  }
}

type BotWorkerControlBucket = MobileBotWorkerSummary["controlState"];

const BOT_WORKER_CONTROL_BUCKETS: ReadonlyArray<BotWorkerControlBucket> = [
  "bot_managed",
  "user_taken_over",
  "user_owned",
];

function WorkerRow(props: {
  readonly worker: MobileBotWorkerSummary;
  readonly bindingId: string | null;
  readonly busy: boolean;
  readonly onTakeOver: MobileBotHomeReturn["takeOverThread"];
  readonly onHandBack: MobileBotHomeReturn["handBackThread"];
  readonly onError: (message: string) => void;
}) {
  const gt = useGT();
  const [pending, setPending] = useState<"takeover" | "handback" | null>(null);
  const botManaged = props.worker.controlState === "bot_managed";
  const takenOver = props.worker.controlState === "user_taken_over";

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

  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="min-w-0">
        <Text numberOfLines={1} className="font-t3-medium text-foreground">
          {gt`Thread ${{ id: String(props.worker.threadId) }}`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`${{ botId: String(props.worker.botId) }} · ${{ control: props.worker.controlState }} · v${{ version: String(props.worker.controlVersion) }}`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Run status: ${{ status: workerRunStatusLabel(props.worker.status, gt) }}`}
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
      </View>
    </View>
  );
}

function ThreadControlCard(props: {
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly control: BotThreadControlView | null;
  readonly initialThreadId: ThreadId | null;
  readonly botId: string | null;
  readonly onInspect: MobileBotHomeReturn["inspectThreadControl"];
  readonly onTakeOver: MobileBotHomeReturn["takeOverThread"];
  readonly onHandBack: MobileBotHomeReturn["handBackThread"];
  readonly onHandOff: MobileBotHomeReturn["handOffThread"];
  readonly workerBindingId: MobileBotHomeReturn["workerBindingId"];
}) {
  const gt = useGT();
  const [threadIdInput, setThreadIdInput] = useState(() =>
    props.initialThreadId === null ? "" : String(props.initialThreadId),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Who drives a thread is the only thing a worker record knows; grouping never implies a run.
  const buckets = {
    bot_managed: props.workers.filter((worker) => worker.controlState === "bot_managed"),
    user_taken_over: props.workers.filter((worker) => worker.controlState === "user_taken_over"),
    user_owned: props.workers.filter((worker) => worker.controlState === "user_owned"),
  } as const;

  const inspect = async () => {
    const trimmed = threadIdInput.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter a thread ID to inspect.`);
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
      setError(gt`Enter a thread ID to hand off.`);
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
      subtitle={gt`Live bot workers, plus takeover and handoff`}
    >
      {props.workers.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No bot workers are dispatched for this bot yet.`}
        </Text>
      ) : (
        <View className="gap-2">
          {BOT_WORKER_CONTROL_BUCKETS.map((bucket) =>
            buckets[bucket].length === 0 ? null : (
              <View key={bucket} className="gap-1">
                <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                  {workerBucketLabel(bucket, gt)} · {buckets[bucket].length}
                </Text>
                {buckets[bucket].map((worker) => (
                  <WorkerRow
                    key={`${String(worker.botId)}:${String(worker.environmentId)}:${String(worker.threadId)}`}
                    worker={worker}
                    bindingId={props.workerBindingId(
                      String(worker.environmentId),
                      String(worker.threadId),
                    )}
                    busy={busy !== null}
                    onTakeOver={props.onTakeOver}
                    onHandBack={props.onHandBack}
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
          accessibilityLabel={gt`Thread ID for control and handoff`}
          placeholder={gt`Thread ID`}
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
            {gt`Thread ${{ id: String(props.control.threadId) }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`${{ state: props.control.state }} · v${{ version: String(props.control.controlVersion) }} · bot ${{ botId: props.control.botId ?? "none" }}`}
          </Text>
        </View>
      ) : null}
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
        ? gt`Action ${{ actionId }} is settled.`
        : gt`Action ${{ actionId }} is still unconfirmed; its target cannot prove what happened.`,
    );
  };

  return (
    <BotCard
      title={gt`Actions & recovery`}
      subtitle={gt`Operation → action → command → run, with a recheck for frozen actions`}
    >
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
                  label={actionStatusLabel(action.status, gt)}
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

function formatMoment(iso: string | null): string | null {
  if (iso === null) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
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
    props.onRunResult(
      gt`Queued ${{ name: automation.name }} as ${{ status: result.value.run.status }}.`,
    );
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
        {automation.schedule === null
          ? gt`Event-driven · ${{ timeZone: automation.timeZone }}`
          : gt`${{ schedule: automation.schedule }} · ${{ timeZone: automation.timeZone }}`}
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
  const [schedule, setSchedule] = useState("");
  const [timeZone, setTimeZone] = useState(() => deviceTimeZone());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setEditingStatus("active");
    setTitle("");
    setPrompt("");
    setSchedule("");
    setTimeZone(deviceTimeZone());
  };

  const edit = (automation: BotAutomationView) => {
    setEditingId(automation.automationId);
    setEditingStatus(automation.status);
    setTitle(automation.name);
    setPrompt(botAutomationPromptFromView(automation));
    setSchedule(automation.schedule ?? "");
    setTimeZone(automation.timeZone);
    setError(null);
    setNotice(null);
  };

  const upsert = async () => {
    if (props.botId === null) {
      setError(gt`Open a saved bot before creating an automation.`);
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
      schedule,
      timeZone,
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
        <AppTextInput
          accessibilityLabel={gt`Automation schedule`}
          placeholder={gt`Schedule, such as 0 9 * * *`}
          autoCapitalize="none"
          autoCorrect={false}
          value={schedule}
          onChangeText={setSchedule}
        />
        <AppTextInput
          accessibilityLabel={gt`Automation time zone`}
          placeholder={gt`Asia/Shanghai`}
          autoCapitalize="none"
          autoCorrect={false}
          value={timeZone}
          onChangeText={setTimeZone}
        />
        <Text className="text-xs text-foreground-muted">
          {gt`The time zone is an IANA name, such as Asia/Shanghai.`}
        </Text>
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

function connectorStatusLabel(
  status: BotConnectorAccountSummary["status"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "configured":
      return gt`Configured`;
    case "paired":
      return gt`Paired`;
    case "disconnected":
      return gt`Disconnected`;
    case "revoked":
      return gt`Revoked`;
    case "error":
      return gt`Error`;
  }
}

const BOT_CONNECTOR_PLATFORMS: ReadonlyArray<BotConnectorPlatform> = ["telegram", "lark"];

function ConnectorsCard(props: {
  readonly botId: string | null;
  readonly accounts: ReadonlyArray<BotConnectorAccountSummary>;
  readonly onConnect: MobileBotHomeReturn["connectConnector"];
  readonly onDisconnect: MobileBotHomeReturn["disconnectConnector"];
}) {
  const gt = useGT();
  const [platform, setPlatform] = useState<BotConnectorPlatform>("telegram");
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connect = async () => {
    if (props.botId === null) {
      setError(gt`Open a saved bot before connecting an account.`);
      return;
    }
    setBusy("connect");
    setError(null);
    const result = await props.onConnect({
      botId: props.botId,
      platform,
      accountId,
      displayName,
    });
    if (result !== null) {
      if (result.ok) {
        setAccountId("");
        setDisplayName("");
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  const disconnect = async (account: BotConnectorAccountSummary) => {
    setBusy(account.accountId);
    setError(null);
    const result = await props.onDisconnect({
      platform: account.platform,
      accountId: account.accountId,
    });
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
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
                  {account.displayName}
                </Text>
                <Text selectable className="text-xs text-foreground-muted">
                  {gt`${{ platform: account.platform }} · ${{ status: connectorStatusLabel(account.status, gt) }}`}
                </Text>
              </View>
              {account.status === "revoked" ? null : (
                <Button
                  label={gt`Disconnect`}
                  size="compact"
                  tone="secondary"
                  loading={busy === account.accountId}
                  disabled={busy !== null}
                  onPress={() => void disconnect(account)}
                />
              )}
            </View>
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Connect account`}
        </Text>
        <View className="flex-row gap-2">
          {BOT_CONNECTOR_PLATFORMS.map((option) => (
            <Chip
              key={option}
              size="small"
              label={option === "telegram" ? gt`Telegram` : gt`Lark`}
              selected={platform === option}
              disabled={busy !== null}
              onPress={() => setPlatform(option)}
            />
          ))}
        </View>
        <AppTextInput
          accessibilityLabel={gt`Connector account ID`}
          placeholder={gt`Account ID`}
          autoCapitalize="none"
          autoCorrect={false}
          value={accountId}
          onChangeText={setAccountId}
        />
        <AppTextInput
          accessibilityLabel={gt`Connector display name`}
          placeholder={gt`Display name (optional)`}
          value={displayName}
          onChangeText={setDisplayName}
        />
        <Text className="text-xs text-foreground-muted">
          {gt`The account ID is the Telegram or Lark account this bot should answer as.`}
        </Text>
        <Button
          label={gt`Connect`}
          size="compact"
          loading={busy === "connect"}
          disabled={busy !== null || props.botId === null}
          onPress={() => void connect()}
        />
      </View>
    </BotCard>
  );
}

function GroupsCard(props: {
  readonly groups: ReadonlyArray<BotGroupView>;
  readonly threads: ReadonlyArray<BotGroupThreadView>;
  readonly route: BotGroupRouteView | null;
  readonly runStop: BotGroupRunStopView | null;
  readonly selectedGroupId: string | null;
  readonly onSelectGroup: (groupId: string) => void;
  readonly onCreate: MobileBotHomeReturn["createGroup"];
  readonly onNewThread: MobileBotHomeReturn["createGroupThread"];
  readonly onSend: MobileBotHomeReturn["sendGroupMessage"];
  readonly onStop: MobileBotHomeReturn["stopGroupRun"];
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [members, setMembers] = useState("");
  const [threadTitle, setThreadTitle] = useState("");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedGroup = props.groups.find((group) => group.id === props.selectedGroupId) ?? null;
  const threads = botGroupThreadsForGroup(props.threads, selectedGroup?.id ?? "");
  const thread =
    threads.find((candidate) => candidate.id === selectedThreadId) ?? threads[0] ?? null;

  const createGroup = async () => {
    setBusy("group");
    setError(null);
    setNotice(null);
    const result = await props.onCreate({
      name,
      memberBotIds: members.split(","),
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setName("");
    setMembers("");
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
    setSelectedThreadId(result.value.thread.id);
    setNotice(gt`New group thread ${{ title: result.value.thread.title }}.`);
  };

  const send = async () => {
    if (selectedGroup === null || thread === null) return;
    setBusy("send");
    setError(null);
    setNotice(null);
    const result = await props.onSend({
      groupId: selectedGroup.id,
      threadId: thread.id,
      text: message,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setMessage("");
    setNotice(
      gt`Sent as the owner · ${{ targets: result.value.targets.length }} targets · hop ${{ hop: result.value.hopDepth }} → ${{ nextHop: result.value.nextHopDepth }}${{ looped: result.value.loopStopped ? " · loop stopped" : "" }}`,
    );
  };

  const stop = async () => {
    if (selectedGroup === null || thread === null) return;
    setBusy("stop");
    setError(null);
    setNotice(null);
    const result = await props.onStop({ groupId: selectedGroup.id, threadId: thread.id });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      gt`Stopped ${{ cancelled: result.value.cancelledTurns }} of turn ${{ generation: result.value.turnGeneration }}.`,
    );
  };

  return (
    <BotCard
      title={gt`Group rooms`}
      subtitle={gt`Multi-bot rooms where the owner talks to several bots at once`}
    >
      {props.groups.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`No group rooms yet.`}</Text>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          {props.groups.map((group) => (
            <Chip
              key={group.id}
              size="small"
              label={group.name}
              selected={group.id === selectedGroup?.id}
              disabled={busy !== null}
              onPress={() => {
                props.onSelectGroup(group.id);
                setSelectedThreadId(null);
                setMessage("");
                setError(null);
                setNotice(null);
              }}
            />
          ))}
        </View>
      )}
      {selectedGroup === null ? null : (
        <View className="gap-2 rounded-xl border border-border-subtle p-3">
          <Text numberOfLines={1} className="font-t3-medium text-foreground">
            {selectedGroup.name}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Replies: ${{ mode: selectedGroup.replyMode.kind }}`}
          </Text>
          {threads.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {gt`No thread yet. Create one to start talking to this room.`}
            </Text>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {threads.map((candidate) => (
                <Chip
                  key={candidate.id}
                  size="small"
                  label={candidate.title}
                  selected={candidate.id === thread?.id}
                  disabled={busy !== null}
                  onPress={() => {
                    setSelectedThreadId(candidate.id);
                    setMessage("");
                    setError(null);
                    setNotice(null);
                  }}
                />
              ))}
            </View>
          )}
          <AppTextInput
            accessibilityLabel={gt`New group thread title`}
            placeholder={gt`New thread title`}
            value={threadTitle}
            onChangeText={setThreadTitle}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Create thread`}
              icon="plus"
              size="compact"
              tone="secondary"
              loading={busy === "thread"}
              disabled={busy !== null}
              onPress={() => void createThread()}
            />
            <Button
              label={gt`Stop run`}
              size="compact"
              tone="danger"
              loading={busy === "stop"}
              disabled={busy !== null || thread === null}
              onPress={() => void stop()}
            />
          </View>
          <AppTextInput
            accessibilityLabel={gt`Group message`}
            placeholder={gt`@handle asks one bot; no mention asks every member`}
            multiline
            value={message}
            onChangeText={setMessage}
          />
          <Button
            label={gt`Send as owner`}
            size="compact"
            loading={busy === "send"}
            disabled={busy !== null || thread === null || message.trim().length === 0}
            onPress={() => void send()}
          />
          <Text className="text-xs text-foreground-muted">
            {gt`Group messages always come from you; a client never sends as a bot.`}
          </Text>
        </View>
      )}
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`New group room`}
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Group room name`}
          placeholder={gt`Room name`}
          value={name}
          onChangeText={setName}
        />
        <AppTextInput
          accessibilityLabel={gt`Group member bot IDs`}
          placeholder={gt`Member bot IDs, comma separated`}
          autoCapitalize="none"
          autoCorrect={false}
          value={members}
          onChangeText={setMembers}
        />
        <Button
          label={gt`Create group`}
          icon="plus"
          size="compact"
          loading={busy === "group"}
          disabled={busy !== null}
          onPress={() => void createGroup()}
        />
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      {props.runStop === null ? null : (
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Last stop: ${{ cancelled: props.runStop.cancelledTurns }} turns cancelled in generation ${{ generation: props.runStop.turnGeneration }}.`}
        </Text>
      )}
    </BotCard>
  );
}

function CoordinatorCard(props: {
  readonly botId: string | null;
  readonly status: BotCoordinatorStateView | null;
  readonly gate: BotSwitchGateState;
  readonly onPreflight: MobileBotHomeReturn["runSwitchPreflight"];
  readonly onInitiate: MobileBotHomeReturn["initiateSwitch"];
  readonly onCommit: MobileBotHomeReturn["commitSwitch"];
  readonly onMove: MobileBotHomeReturn["moveBot"];
  readonly onCancel: MobileBotHomeReturn["cancelSwitch"];
  readonly onReconfirm: MobileBotHomeReturn["reconfirmCoordinator"];
}) {
  const gt = useGT();
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const preflight = props.gate.preflight;
  const pendingSwitch = props.gate.switch;
  // A preflight pass only unlocks the bot it was run for.
  const canInitiate = botSwitchPreflightSatisfied(props.gate, target, props.botId);
  const pendingSwitchId = pendingSwitch?.switchId ?? props.status?.pendingSwitchId ?? null;
  // Only a switch the server can still cancel is offered: an initiated one, or a coordinator
  // parked in `paused_switching` by an interrupted switch.
  const switchInterrupted =
    pendingSwitch === null
      ? props.status?.status === "paused_switching"
      : pendingSwitch.status === "initiated";
  const canCancel = switchInterrupted && pendingSwitchId !== null;
  // A committed switch or a restored backup leaves the coordinator recovering until reconfirmed.
  const canReconfirm = props.status?.status === "recovering";

  const runPreflight = async () => {
    setBusy("preflight");
    setError(null);
    setNotice(null);
    const result = await props.onPreflight(target);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      result.value.ok
        ? gt`Preflight passed for ${{ target: result.value.targetMachineId }}.`
        : gt`Preflight failed for ${{ target: result.value.targetMachineId }}.`,
    );
  };

  const initiate = async () => {
    setBusy("initiate");
    setError(null);
    setNotice(null);
    const result = await props.onInitiate({
      targetEnvironmentId: target.trim(),
      expectedEpoch: props.status?.activeEpoch ?? null,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Switch ${{ id: result.value.switchId }} is ${{ status: result.value.status }}.`);
  };

  const commit = async () => {
    if (pendingSwitch === null) return;
    setBusy("commit");
    setError(null);
    setNotice(null);
    const result = await props.onCommit(pendingSwitch.switchId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      gt`Committed ${{ id: result.value.switchId }} · now on ${{ machine: result.value.toMachineId }}.`,
    );
  };

  const move = async () => {
    setBusy("move");
    setError(null);
    setNotice(null);
    const result = await props.onMove({
      targetEnvironmentId: target.trim(),
      expectedEpoch: props.status?.activeEpoch ?? null,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      gt`Moved ${{ bot: result.value.botId }} to ${{ machine: result.value.toMachineId }} · epoch ${{ epoch: String(result.value.newEpoch) }}.`,
    );
  };

  const cancel = async () => {
    if (pendingSwitchId === null) return;
    setBusy("cancel");
    setError(null);
    setNotice(null);
    const result = await props.onCancel(pendingSwitchId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(gt`Cancelled switch ${{ id: result.value.switchId }}.`);
  };

  const reconfirm = async () => {
    setBusy("reconfirm");
    setError(null);
    setNotice(null);
    const result = await props.onReconfirm(null);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      gt`Coordinator reconfirmed on ${{ machine: result.value.activeMachineId }} · epoch ${{ epoch: String(result.value.activeEpoch) }}.`,
    );
  };

  return (
    <BotCard title={gt`Coordinator`} subtitle={gt`Which machine owns this bot, and how to move it`}>
      {props.status === null ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No coordinator state is recorded for this bot.`}
        </Text>
      ) : (
        <View className="gap-1 rounded-xl bg-subtle p-3">
          <Text className="text-sm font-t3-medium text-foreground">
            {gt`${{ status: props.status.status }} on ${{ machine: props.status.activeMachineId }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Epoch ${{ epoch: String(props.status.activeEpoch) }}`}
          </Text>
          {props.status.pendingSwitchId === null ? null : (
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Switch ${{ id: props.status.pendingSwitchId }} is pending.`}
            </Text>
          )}
        </View>
      )}
      <AppTextInput
        accessibilityLabel={gt`Target machine`}
        placeholder={gt`Target machine (environment ID)`}
        autoCapitalize="none"
        autoCorrect={false}
        value={target}
        onChangeText={(value) => {
          setTarget(value);
          setError(null);
          setNotice(null);
        }}
      />
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt`Preflight`}
          size="compact"
          tone="secondary"
          loading={busy === "preflight"}
          disabled={busy !== null || target.trim().length === 0}
          onPress={() => void runPreflight()}
        />
        <Button
          label={gt`Initiate switch`}
          size="compact"
          loading={busy === "initiate"}
          disabled={busy !== null || !canInitiate}
          onPress={() => void initiate()}
        />
        <Button
          label={gt`Move bot`}
          size="compact"
          loading={busy === "move"}
          disabled={busy !== null || !canInitiate}
          onPress={() => void move()}
        />
        {pendingSwitch !== null && pendingSwitch.status === "initiated" ? (
          <Button
            label={gt`Commit switch`}
            size="compact"
            tone="danger"
            loading={busy === "commit"}
            disabled={busy !== null}
            onPress={() => void commit()}
          />
        ) : null}
        {canCancel ? (
          <Button
            label={gt`Cancel switch`}
            size="compact"
            tone="secondary"
            loading={busy === "cancel"}
            disabled={busy !== null}
            onPress={() => void cancel()}
          />
        ) : null}
        {canReconfirm ? (
          <Button
            label={gt`Reconfirm coordinator`}
            size="compact"
            tone="secondary"
            loading={busy === "reconfirm"}
            disabled={busy !== null}
            onPress={() => void reconfirm()}
          />
        ) : null}
      </View>
      {canReconfirm ? (
        <Text className="text-xs text-foreground-muted">
          {gt`Delivery stays paused until the target machine reconfirms this bot.`}
        </Text>
      ) : null}

      {canInitiate ? null : (
        <Text className="text-xs text-foreground-muted">
          {gt`Run a passing preflight for this target before initiating the switch.`}
        </Text>
      )}
      {preflight === null ? null : (
        <View className="gap-1 rounded-xl border border-border-subtle p-3">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Preflight for ${{ target: preflight.targetEnvironmentId }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {preflight.report.ok
              ? gt`Passed · ${{ tools: preflight.report.requiredTools.length }} required tools · ${{ checkedAt: formatMoment(preflight.report.checkedAt) ?? preflight.report.checkedAt }}`
              : gt`Failed · checked ${{ checkedAt: formatMoment(preflight.report.checkedAt) ?? preflight.report.checkedAt }}`}
          </Text>
          {preflight.report.ok
            ? null
            : botPreflightFailureReasons(preflight.report).map((reason) => (
                <Text key={reason} selectable className="text-xs text-foreground-muted">
                  {reason}
                </Text>
              ))}
        </View>
      )}
      {pendingSwitch === null ? null : (
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Switch ${{ id: pendingSwitch.switchId }} · ${{ status: pendingSwitch.status }} · ${{ from: pendingSwitch.fromMachineId }} → ${{ to: pendingSwitch.toMachineId }}`}
        </Text>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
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

  const applyImport = async () => {
    setBusy("apply");
    setError(null);
    setNotice(null);
    const result = await props.onApply({ sourceDir });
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
              disabled={busy !== null}
              onPress={() => void applyImport()}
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

export type BotHomeScreenParams = {
  readonly botId: string;
  readonly environmentId?: string;
  readonly threadId?: string;
};

export function BotHomeScreen({ route }: StaticScreenProps<BotHomeScreenParams>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const params = normalizeBotHomeRouteParams(route.params);
  const environments = useWorkspaceEnvironments();
  const environmentId = resolveBotEnvironmentId({
    selectedEnvironmentId: params.environmentId,
    environments,
  });
  const botId = params.botId;
  const home = useBotHome(environmentId, botId);
  const [memoryPath, setMemoryPath] = useState<BotMemoryFileName>("SOUL.md");
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const memory = useBotMemory(environmentId, botId, memoryPath);

  const refreshAll = () => {
    home.refresh();
    memory.refresh();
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
                <BotSummaryCard bot={home.bot} />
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
                <NeedsNowCard now={home.now} needsYou={home.needsYou} />
                <ItemsCard
                  items={home.items}
                  comments={home.comments}
                  onCreate={home.createItem}
                  onUpdate={home.updateItem}
                  onComment={home.addItemComment}
                />
                <WaitsCard
                  waits={home.waits}
                  onUpsert={home.upsertWait}
                  onResolve={home.resolveWait}
                  onAnswer={home.answerWait}
                />
                <MemoryCard path={memoryPath} onPathChange={setMemoryPath} memory={memory} />
                <ThreadControlCard
                  workers={home.workers}
                  control={home.threadControl}
                  initialThreadId={params.threadId}
                  botId={botId === null ? null : String(botId)}
                  onInspect={home.inspectThreadControl}
                  onTakeOver={home.takeOverThread}
                  onHandBack={home.handBackThread}
                  onHandOff={home.handOffThread}
                  workerBindingId={home.workerBindingId}
                />
                <ActionsCard actions={home.actions} onRecheck={home.recheckAction} />
                <AutomationsCard
                  botId={botId === null ? null : String(botId)}
                  automations={home.automations}
                  onUpsert={home.upsertAutomation}
                  onSetEnabled={home.setAutomationEnabled}
                  onRunNow={home.runAutomationNow}
                />
                <ConnectorsCard
                  botId={botId === null ? null : String(botId)}
                  accounts={home.connectorAccounts}
                  onConnect={home.connectConnector}
                  onDisconnect={home.disconnectConnector}
                />
                <CoordinatorCard
                  botId={botId === null ? null : String(botId)}
                  status={home.coordinatorStatus}
                  gate={home.switchGate}
                  onPreflight={home.runSwitchPreflight}
                  onInitiate={home.initiateSwitch}
                  onCommit={home.commitSwitch}
                  onMove={home.moveBot}
                  onCancel={home.cancelSwitch}
                  onReconfirm={home.reconfirmCoordinator}
                />
                <GroupsCard
                  groups={home.groups}
                  threads={home.groupThreads}
                  route={home.groupRoute}
                  runStop={home.groupRunStop}
                  selectedGroupId={selectedGroupId}
                  onSelectGroup={setSelectedGroupId}
                  onCreate={home.createGroup}
                  onNewThread={home.createGroupThread}
                  onSend={home.sendGroupMessage}
                  onStop={home.stopGroupRun}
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
              </>
            )}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
