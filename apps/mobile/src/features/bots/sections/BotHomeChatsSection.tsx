import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { useOpenThread } from "../../threads/thread-inspector-navigation";
import { botChatThreadState } from "../botLogic";
import type { BotChatHistorySegmentView, BotChatView, MobileBotHomeReturn } from "../useMobileBots";
import { BotCard, errorMessage, formatMoment } from "./botSectionPrimitives";

export function HomeChatCard(props: {
  readonly chat: BotChatView | null;
  readonly onOpen: MobileBotHomeReturn["openHomeChat"];
  readonly onReset: MobileBotHomeReturn["resetHomeChat"];
  readonly history?: ReadonlyArray<BotChatHistorySegmentView> | undefined;
  readonly historyLoading?: boolean | undefined;
  readonly historyError?: string | null | undefined;
  readonly onLoadHistory?: MobileBotHomeReturn["loadChatHistory"] | undefined;
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const [busy, setBusy] = useState<"open" | "reset" | "history" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const history = props.history ?? [];
  const thread = botChatThreadState(props.chat);
  const target = thread.target;
  const stuck = thread.locationState === "preparing" || thread.locationState === "failed";
  const stateLabel =
    props.chat === null
      ? gt`Not ready`
      : thread.locationState === "preparing"
        ? gt`Starting…`
        : thread.locationState === "failed"
          ? gt`Could not start`
          : thread.target === null
            ? gt`Not ready`
            : gt`Ready`;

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

  const loadHistory = async () => {
    if (props.chat === null || props.onLoadHistory === undefined) return;
    setBusy("history");
    setError(null);
    const result = await props.onLoadHistory({ chatId: props.chat.chatId });
    if (result !== null && !result.ok) setError(errorMessage(result));
    setBusy(null);
  };

  return (
    <BotCard title={gt`Home chat`} subtitle={gt`Your bot's main conversation`}>
      <View className="gap-1 rounded-xl bg-subtle p-3">
        <Text className="font-t3-medium text-foreground">{props.chat?.title ?? gt`Home chat`}</Text>
        <Text className="text-xs text-foreground-muted">{stateLabel}</Text>
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <View className="flex-row flex-wrap gap-2">
        {target === null ? (
          <Button
            label={gt`Open home chat`}
            icon="bubble.left"
            loading={busy === "open"}
            disabled={busy !== null}
            onPress={() => void open()}
          />
        ) : (
          <Button
            label={gt`Open thread`}
            icon="bubble.left"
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
            tone="secondary"
            loading={busy === "open"}
            disabled={busy !== null}
            onPress={() => void open()}
          />
        ) : null}
        <Button
          label={gt`Reset home chat`}
          icon="arrow.clockwise"
          tone="secondary"
          loading={busy === "reset"}
          disabled={busy !== null}
          onPress={reset}
        />
        {props.chat === null || props.onLoadHistory === undefined ? null : (
          <Button
            label={gt`Load history`}
            icon="clock"
            tone="secondary"
            loading={busy === "history" || props.historyLoading === true}
            disabled={busy !== null}
            onPress={() => void loadHistory()}
          />
        )}
      </View>
      {props.historyError ? <Notice tone="danger" message={props.historyError} /> : null}
      {history.length > 0 ? (
        <View className="gap-2">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Chat history`}
          </Text>
          {history.map((segment) => (
            <View
              key={`${segment.chatId}:${segment.generation}:${segment.originEventId}`}
              className="gap-0.5 rounded-xl border border-border-subtle p-3"
            >
              <Text className="text-xs font-t3-medium text-foreground-muted">
                {gt`${{ role: segment.role }} · ${{ source: segment.source ?? "home" }}`}
                {segment.occurredAt.length > 0
                  ? ` · ${formatMoment(segment.occurredAt) ?? segment.occurredAt}`
                  : ""}
              </Text>
              <Text selectable className="text-sm text-foreground">
                {segment.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </BotCard>
  );
}

export function SideChatRow(props: {
  readonly chat: BotChatView;
  readonly busy: string | null;
  readonly onClose: (chatId: string) => void;
  readonly onRetry: (chatId: string) => void;
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const thread = botChatThreadState(props.chat);
  const target = thread.target;
  const stateLabel =
    thread.locationState === "preparing"
      ? gt`Starting…`
      : thread.locationState === "failed"
        ? gt`Could not start`
        : thread.locationState === "closed"
          ? gt`Closed`
          : thread.target === null
            ? gt`Not ready`
            : gt`Ready`;
  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="min-w-0 gap-0.5">
        <Text numberOfLines={1} className="font-t3-medium text-foreground">
          {props.chat.title ?? gt`Side chat`}
        </Text>
        <Text className="text-xs text-foreground-muted">{stateLabel}</Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        {target === null ? null : (
          <Button
            label={gt`Open thread`}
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
            tone="secondary"
            loading={props.busy === `ensure:${props.chat.chatId}`}
            disabled={props.busy !== null}
            onPress={() => props.onRetry(props.chat.chatId)}
          />
        ) : null}
        {props.chat.status === "open" ? (
          <Button
            label={gt`Close`}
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

export function SideChatsCard(props: {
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
    <BotCard title={gt`Side chats`} subtitle={gt`Focused conversations with this bot`}>
      <View className="flex-row gap-2">
        <AppTextInput
          accessibilityLabel={gt`Side chat title`}
          placeholder={gt`What should this chat cover?`}
          value={title}
          onChangeText={setTitle}
          className="min-h-11 flex-1 py-2"
        />
        <Button
          label={gt`Start`}
          loading={busy === "open"}
          disabled={busy !== null}
          onPress={() => void open()}
        />
      </View>
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {props.chats.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No side chats yet. Start one to focus on something specific.`}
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
