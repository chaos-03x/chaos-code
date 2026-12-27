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
    <View className="min-h-[52px] flex-row items-center gap-1 px-1">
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
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-2 active:opacity-70"
      >
        <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
          {title}
        </Text>
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {stateLabel}
        </Text>
      </Pressable>
      {thread.locationState === "failed" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Retry ${{ title }}`}
          accessibilityState={{
            busy: props.busy === `ensure:${props.chat.chatId}`,
            disabled: props.busy !== null,
          }}
          disabled={props.busy !== null}
          onPress={() => props.onRetry(props.chat.chatId)}
          className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
        >
          {props.busy === `ensure:${props.chat.chatId}` ? (
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          ) : (
            <SymbolView
              name="arrow.clockwise"
              size={15}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          )}
        </Pressable>
      ) : null}
      {props.chat.status === "open" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close ${{ title }}`}
          accessibilityState={{
            busy: props.busy === props.chat.chatId,
            disabled: props.busy !== null,
          }}
          disabled={props.busy !== null}
          onPress={() => props.onClose(props.chat.chatId)}
          className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
        >
          {props.busy === props.chat.chatId ? (
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          ) : (
            <SymbolView
              name="xmark"
              size={14}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          )}
        </Pressable>
      ) : null}
    </View>
  );
}

export function ChatsSection(props: {
  readonly homeChat: BotChatView | null;
  readonly homeHistory: ReadonlyArray<BotChatHistorySegmentView>;
  readonly historyLoading: boolean;
  readonly historyError: string | null;
  readonly onLoadHistory: MobileBotHomeReturn["loadChatHistory"];
  readonly onOpenHomeChat: MobileBotHomeReturn["openHomeChat"];
  readonly onResetHomeChat: MobileBotHomeReturn["resetHomeChat"];
  readonly sideChats: ReadonlyArray<BotChatView>;
  readonly onOpenSideChat: MobileBotHomeReturn["openSideChat"];
  readonly onCloseSideChat: MobileBotHomeReturn["closeSideChat"];
  readonly onEnsureReady: MobileBotHomeReturn["ensureChatReady"];
  readonly rooms?:
    | {
        readonly groups: ReadonlyArray<BotGroupView>;
        readonly onOpenRoom: (groupId: string) => void;
        readonly onOpenRooms: () => void;
      }
    | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const openThread = useOpenThread();
  const [homeBusy, setHomeBusy] = useState<"open" | "reset" | "history" | null>(null);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [sideBusy, setSideBusy] = useState<string | null>(null);
  const [sideError, setSideError] = useState<string | null>(null);
  const [sideTitle, setSideTitle] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);

  const homeThread = botChatThreadState(props.homeChat);
  const homeTarget = homeThread.target;
  const homeStuck =
    homeThread.locationState === "preparing" || homeThread.locationState === "failed";
  const homeTitle = props.homeChat?.title ?? gt`Home chat`;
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
    setHomeBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setHomeError(errorMessage(result));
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
    setMoreOpen(false);
    setHistoryOpen(true);
    void loadHistory();
  };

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

  return (
    <OrcaSection
      title={gt`Chats & rooms`}
      trailing={
        <View className="ml-auto flex-row items-center gap-0.5">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`New side chat`}
            onPress={() => {
              setSideError(null);
              setNewChatOpen(true);
            }}
            className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
          >
            <SymbolView
              name="plus"
              size={18}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Chat options`}
            accessibilityState={{ expanded: moreOpen }}
            onPress={() => {
              setHomeError(null);
              setMoreOpen(true);
            }}
            className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
          >
            <SymbolView
              name="ellipsis"
              size={18}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        </View>
      }
    >
      <View className="gap-0.5">
        <View className="min-h-[56px] flex-row items-center gap-1 px-1">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={homeTarget === null ? gt`Open home chat` : gt`Open thread`}
            accessibilityState={{ busy: homeBusy === "open" }}
            onPress={() => void openHome()}
            className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-2 active:opacity-70"
          >
            <View className="flex-row items-center gap-1.5">
              <SymbolView
                name="bubble.left"
                size={14}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
              <Text
                numberOfLines={1}
                className="min-w-0 flex-1 text-sm font-t3-bold text-foreground"
              >
                {homeTitle}
              </Text>
            </View>
            <Text numberOfLines={1} className="text-xs text-foreground-muted">
              {homeStateLabel}
            </Text>
          </Pressable>
          {homeStuck ? (
            <Button
              label={gt`Retry`}
              tone="secondary"
              loading={homeBusy === "open"}
              disabled={homeBusy !== null}
              onPress={() => void openHome()}
            />
          ) : null}
        </View>
        {props.sideChats.map((chat) => (
          <SideChatRow
            key={chat.chatId}
            chat={chat}
            busy={sideBusy}
            onClose={(chatId) => void closeSide(chatId)}
            onRetry={(chatId) => void retrySide(chatId)}
          />
        ))}
        {props.rooms === undefined ? null : (
          <View className="gap-1 pt-1">
            <View className="min-h-8 flex-row items-center gap-2 px-1">
              <SymbolView
                name="person.2"
                size={14}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
              <Text className="text-xs font-t3-bold text-foreground-muted">{gt`Rooms`}</Text>
              {props.rooms.groups.length > 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {String(props.rooms.groups.length)}
                </Text>
              ) : null}
            </View>
            {props.rooms.groups.map((group) => (
              <Pressable
                key={group.id}
                accessibilityRole="button"
                accessibilityLabel={gt`Open room ${{ name: group.name }}`}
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
                  <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                    {group.name}
                  </Text>
                  <Text numberOfLines={1} className="text-xs text-foreground-muted">
                    {gt`Group room`}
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
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Group rooms`}
              onPress={props.rooms.onOpenRooms}
              className="min-h-11 flex-row items-center gap-2 rounded-xl px-1 active:opacity-70"
            >
              <SymbolView
                name="person.2"
                size={14}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
              <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground">
                {props.rooms.groups.length === 0 ? gt`Create a group room` : gt`Manage rooms`}
              </Text>
              <SymbolView
                name="chevron.right"
                size={12}
                tintColorClassName="accent-chevron"
                type="monochrome"
              />
            </Pressable>
          </View>
        )}
      </View>
      {!moreOpen && !newChatOpen && !historyOpen && homeError !== null ? (
        <Notice tone="danger" message={homeError} />
      ) : null}
      {!moreOpen && !newChatOpen && !historyOpen && sideError !== null ? (
        <Notice tone="danger" message={sideError} />
      ) : null}

      {moreOpen ? (
        <Sheet title={gt`Chat options`} onClose={() => setMoreOpen(false)}>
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
                setMoreOpen(false);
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
