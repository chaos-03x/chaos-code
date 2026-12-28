import { useGT, useLocale } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { useOpenThread } from "../../threads/thread-inspector-navigation";
import { botChatThreadState } from "../botLogic";
import type {
  BotChatHistorySegmentView,
  BotChatView,
  BotGroupView,
  MobileBotHomeReturn,
} from "../useMobileBots";
import { OrcaSection, errorMessage, formatMoment } from "./botSectionPrimitives";

function SideChatRow(props: {
  readonly chat: BotChatView;
  readonly busy: string | null;
  readonly onClose: (chatId: string) => void;
  readonly onRetry: (chatId: string) => void;
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const title = props.chat.title ?? gt`Side chat`;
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
    <View className="gap-1 rounded-xl border border-border-subtle p-3">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open ${{ title }}`}
        accessibilityState={{ disabled: target === null }}
        disabled={target === null}
        onPress={() => {
          if (target === null) return;
          openThread({
            environmentId: String(target.environmentId),
            threadId: String(target.threadId),
          });
        }}
        className="min-h-11 min-w-0 flex-row items-center gap-2 active:opacity-70"
      >
        <SymbolView
          name="bubble.left"
          size={14}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={2} className="text-sm font-t3-medium text-foreground">
            {title}
          </Text>
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {stateLabel}
          </Text>
        </View>
        {target === null ? null : (
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        )}
      </Pressable>
      {thread.locationState === "failed" || props.chat.status === "open" ? (
        <View className="flex-row flex-wrap gap-2">
          {thread.locationState === "failed" ? (
            <Button
              label={gt`Retry`}
              accessibilityLabel={gt`Retry ${{ title }}`}
              tone="secondary"
              loading={props.busy === `ensure:${props.chat.chatId}`}
              disabled={props.busy !== null}
              onPress={() => props.onRetry(props.chat.chatId)}
            />
          ) : null}
          {props.chat.status === "open" ? (
            <Button
              label={gt`Close`}
              accessibilityLabel={gt`Close ${{ title }}`}
              tone="secondary"
              loading={props.busy === props.chat.chatId}
              disabled={props.busy !== null}
              onPress={() => props.onClose(props.chat.chatId)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function HomeChatCard(props: {
  readonly homeChat: BotChatView | null;
  readonly homeHistory: ReadonlyArray<BotChatHistorySegmentView>;
  readonly historyLoading: boolean;
  readonly historyError: string | null;
  readonly onLoadHistory: MobileBotHomeReturn["loadChatHistory"];
  readonly onOpenHomeChat: MobileBotHomeReturn["openHomeChat"];
  readonly onResetHomeChat: MobileBotHomeReturn["resetHomeChat"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const openThread = useOpenThread();
  const [homeBusy, setHomeBusy] = useState<"open" | "reset" | "history" | null>(null);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const homeThread = botChatThreadState(props.homeChat);
  const homeTarget = homeThread.target;
  const homeStuck =
    homeThread.locationState === "preparing" || homeThread.locationState === "failed";
  const homeStateLabel =
    props.homeChat === null
      ? gt`Not ready`
      : homeThread.locationState === "preparing"
        ? gt`Starting…`
        : homeThread.locationState === "failed"
          ? gt`Could not start`
          : homeTarget === null
            ? gt`Not ready`
            : gt`Ready`;
  const historyUnavailable = props.homeChat === null || props.onLoadHistory === undefined;

  const openHome = async () => {
    if (homeTarget !== null) {
      openThread({
        environmentId: String(homeTarget.environmentId),
        threadId: String(homeTarget.threadId),
      });
      return;
    }
    setHomeBusy("open");
    setHomeError(null);
    const result = await props.onOpenHomeChat();
    if (result === null) {
      setHomeBusy(null);
      return;
    }
    if (!result.ok) {
      setHomeBusy(null);
      setHomeError(errorMessage(result));
      return;
    }
    setHomeBusy(null);
    const target = botChatThreadState(result.value.chat).target;
    if (target !== null) {
      openThread({
        environmentId: String(target.environmentId),
        threadId: String(target.threadId),
      });
    }
  };

  const resetHome = () => {
    Dialog.confirm({
      title: gt`Reset home chat?`,
      message: gt`The current home chat is archived and a fresh home chat opens.`,
      confirmText: gt`Reset`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setHomeBusy("reset");
          setHomeError(null);
          const result = await props.onResetHomeChat();
          setHomeBusy(null);
          if (result !== null && !result.ok) setHomeError(errorMessage(result));
        })();
      },
    });
  };

  const loadHistory = async () => {
    if (props.homeChat === null || props.onLoadHistory === undefined) return;
    setHomeBusy("history");
    setHomeError(null);
    const result = await props.onLoadHistory({ chatId: props.homeChat.chatId });
    setHomeBusy(null);
    if (result !== null && !result.ok) setHomeError(errorMessage(result));
  };

  const openHistory = () => {
    setOptionsOpen(false);
    setHistoryOpen(true);
    void loadHistory();
  };

  return (
    <View className="gap-2">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open home chat`}
        accessibilityState={{ busy: homeBusy === "open" }}
        onPress={() => void openHome()}
        className="min-h-16 flex-row items-center gap-3 rounded-[18px] bg-primary px-4 py-3 active:opacity-80"
      >
        <View className="size-10 items-center justify-center rounded-full border border-primary-foreground/20">
          <SymbolView
            name="bubble.left"
            size={20}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={2} className="text-base font-t3-bold text-primary-foreground">
            {gt`Home chat`}
          </Text>
          <Text numberOfLines={2} className="text-xs text-primary-foreground/80">
            {homeStateLabel}
          </Text>
        </View>
        {homeBusy === "open" ? (
          <AppActivityIndicator colorClassName="accent-primary-foreground" />
        ) : (
          <SymbolView
            name="chevron.right"
            size={14}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
        )}
      </Pressable>
      <View className="flex-row flex-wrap items-center gap-2">
        {homeStuck ? (
          <Button
            label={gt`Retry`}
            tone="secondary"
            loading={homeBusy === "open"}
            disabled={homeBusy !== null}
            onPress={() => void openHome()}
          />
        ) : null}
        <Button
          label={gt`Chat options`}
          icon="ellipsis"
          tone="secondary"
          disabled={homeBusy !== null}
          onPress={() => {
            setHomeError(null);
            setOptionsOpen(true);
          }}
        />
      </View>
      {!optionsOpen && !historyOpen && homeError !== null ? (
        <Notice tone="danger" message={homeError} />
      ) : null}
      {optionsOpen ? (
        <Sheet title={gt`Chat options`} onClose={() => setOptionsOpen(false)}>
          <SheetScrollView
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 8 }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Archived History`}
              accessibilityState={{
                disabled: historyUnavailable || homeBusy !== null,
                busy: homeBusy === "history",
              }}
              disabled={historyUnavailable || homeBusy !== null}
              onPress={openHistory}
              className="min-h-12 flex-row items-center gap-3 rounded-xl border border-border px-3 py-2 active:opacity-70"
            >
              <SymbolView
                name="archivebox"
                size={16}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-medium text-foreground">
                  {gt`Archived History`}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {gt`View earlier messages from this home chat`}
                </Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reset Home`}
              accessibilityState={{ disabled: homeBusy !== null }}
              disabled={homeBusy !== null}
              onPress={() => {
                setOptionsOpen(false);
                resetHome();
              }}
              className="min-h-12 flex-row items-center gap-3 rounded-xl border border-border px-3 py-2 active:opacity-70"
            >
              <SymbolView
                name="arrow.clockwise"
                size={16}
                tintColorClassName="accent-danger-foreground"
                type="monochrome"
              />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-medium text-danger-foreground">
                  {gt`Reset Home`}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {gt`Clear the home chat and start fresh`}
                </Text>
              </View>
            </Pressable>
            {homeError !== null ? <Notice tone="danger" message={homeError} /> : null}
          </SheetScrollView>
        </Sheet>
      ) : null}
      {historyOpen ? (
        <Sheet title={gt`Archived History`} onClose={() => setHistoryOpen(false)}>
          <SheetScrollView
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 10 }}
          >
            {props.historyLoading || homeBusy === "history" ? (
              <View className="items-center py-4">
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              </View>
            ) : null}
            {props.historyError ? <Notice tone="danger" message={props.historyError} /> : null}
            {homeError !== null ? <Notice tone="danger" message={homeError} /> : null}
            {props.homeHistory.length === 0 && !props.historyLoading && homeBusy !== "history" ? (
              <Text className="text-sm text-foreground-muted">{gt`No archived history yet.`}</Text>
            ) : (
              props.homeHistory.map((segment) => (
                <View
                  key={`${segment.chatId}:${segment.generation}:${segment.originEventId}`}
                  className="gap-0.5 rounded-xl border border-border-subtle p-3"
                >
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    {gt`${{ role: segment.role }} · ${{ source: segment.source ?? "home" }}`}
                    {segment.occurredAt.length > 0
                      ? ` · ${formatMoment(segment.occurredAt, locale) ?? segment.occurredAt}`
                      : ""}
                  </Text>
                  <Text selectable className="text-sm text-foreground">
                    {segment.text}
                  </Text>
                </View>
              ))
            )}
          </SheetScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}

export function ChatsSection(props: {
  readonly sideChats: ReadonlyArray<BotChatView>;
  readonly onOpenSideChat: MobileBotHomeReturn["openSideChat"];
  readonly onCloseSideChat: MobileBotHomeReturn["closeSideChat"];
  readonly onEnsureReady: MobileBotHomeReturn["ensureChatReady"];
  readonly rooms?:
    | {
        readonly groups: ReadonlyArray<BotGroupView>;
        readonly onOpenRoom: (groupId: string) => void;
      }
    | undefined;
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const [sideBusy, setSideBusy] = useState<string | null>(null);
  const [sideError, setSideError] = useState<string | null>(null);
  const [sideTitle, setSideTitle] = useState("");
  const [newChatOpen, setNewChatOpen] = useState(false);

  const openSide = async () => {
    const trimmed = sideTitle.trim();
    if (trimmed.length === 0) {
      setSideError(gt`Enter a title for the side chat.`);
      return;
    }
    setSideBusy("open");
    setSideError(null);
    const result = await props.onOpenSideChat(trimmed);
    setSideBusy(null);
    if (result !== null) {
      if (!result.ok) {
        setSideError(errorMessage(result));
        return;
      }
      setSideTitle("");
      setNewChatOpen(false);
    }
  };

  const closeSide = async (chatId: string) => {
    setSideBusy(chatId);
    setSideError(null);
    const result = await props.onCloseSideChat(chatId);
    setSideBusy(null);
    if (result !== null && !result.ok) setSideError(errorMessage(result));
  };

  const retrySide = async (chatId: string) => {
    setSideBusy(`ensure:${chatId}`);
    setSideError(null);
    const result = await props.onEnsureReady(chatId);
    setSideBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setSideError(errorMessage(result));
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

  const groups = props.rooms?.groups ?? [];

  return (
    <OrcaSection title={gt`Chats & group chats`}>
      <View className="gap-1">
        {props.sideChats.map((chat) => (
          <SideChatRow
            key={chat.chatId}
            chat={chat}
            busy={sideBusy}
            onClose={(chatId) => void closeSide(chatId)}
            onRetry={(chatId) => void retrySide(chatId)}
          />
        ))}
        <View className="pt-1">
          <Button
            label={gt`New side chat`}
            icon="plus"
            tone="secondary"
            onPress={() => {
              setSideError(null);
              setNewChatOpen(true);
            }}
          />
        </View>
        {props.rooms !== undefined && groups.length > 0 ? (
          <View className="gap-1 pt-2">
            <View className="min-h-8 flex-row items-center gap-2 px-1">
              <SymbolView
                name="person.2"
                size={14}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
              <Text className="text-xs font-t3-bold text-foreground-muted">{gt`Group chats`}</Text>
              <Text className="text-xs text-foreground-muted">{String(groups.length)}</Text>
            </View>
            {groups.map((group) => (
              <Pressable
                key={group.id}
                accessibilityRole="button"
                accessibilityLabel={gt`Open group chat ${{ name: group.name }}`}
                onPress={() => props.rooms?.onOpenRoom(group.id)}
                className="min-h-11 flex-row items-center gap-2 rounded-xl px-1 active:opacity-70"
              >
                <SymbolView
                  name="person.2"
                  size={14}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
                <View className="min-w-0 flex-1 gap-0.5 py-1">
                  <Text numberOfLines={2} className="text-sm font-t3-medium text-foreground">
                    {group.name}
                  </Text>
                  <Text numberOfLines={1} className="text-xs text-foreground-muted">
                    {gt`Group chat`}
                  </Text>
                </View>
                <SymbolView
                  name="chevron.right"
                  size={12}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                />
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
      {!newChatOpen && sideError !== null ? <Notice tone="danger" message={sideError} /> : null}
      {newChatOpen ? (
        <Sheet
          title={gt`New side chat`}
          onClose={() => {
            if (sideBusy === null) setNewChatOpen(false);
          }}
          dismissDisabled={sideBusy !== null}
        >
          <SheetScrollView
            keyboardShouldPersistTaps="always"
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 12 }}
          >
            <AppTextInput
              accessibilityLabel={gt`Side chat title`}
              placeholder={gt`What should this chat cover?`}
              value={sideTitle}
              onChangeText={setSideTitle}
              className="min-h-11 py-2"
            />
            {sideError !== null ? <Notice tone="danger" message={sideError} /> : null}
            <Button
              label={gt`Start`}
              loading={sideBusy === "open"}
              disabled={sideBusy !== null}
              onPress={() => void openSide()}
            />
          </SheetScrollView>
        </Sheet>
      ) : null}
    </OrcaSection>
  );
}
