import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { Notice } from "../../../components/ui/Notice";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { useOpenThread } from "../../threads/thread-inspector-navigation";
import { botChatThreadState } from "../botLogic";
import type { BotChatView, BotGroupView, MobileBotHomeReturn } from "../useMobileBots";
import { errorMessage } from "./botSectionPrimitives";

export function HomeChatCard(props: {
  readonly homeChat: BotChatView | null;
  readonly onOpenHomeChat: MobileBotHomeReturn["openHomeChat"];
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const [homeBusy, setHomeBusy] = useState<"open" | null>(null);
  const [homeError, setHomeError] = useState<string | null>(null);

  const homeThread = botChatThreadState(props.homeChat);
  const homeTarget = homeThread.target;
  const homeFailed = homeThread.locationState === "failed" || homeError !== null;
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

  return (
    <View className="gap-2">
      <ListSection separated={homeFailed}>
        <ListRow
          icon="bubble.left"
          label={gt`Home chat`}
          description={homeStateLabel}
          disabled={homeBusy === "open"}
          mark={
            homeBusy === "open" ? (
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            ) : undefined
          }
          onPress={() => void openHome()}
        />
        {homeFailed ? (
          <ListActionRow
            icon="arrow.clockwise"
            label={gt`Retry`}
            loading={homeBusy === "open"}
            onPress={() => void openHome()}
          />
        ) : null}
      </ListSection>
      {homeFailed && homeError !== null ? <Notice tone="danger" message={homeError} /> : null}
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
    <View className="gap-2">
      <ListSection title={gt`Chats & group chats`} separated>
        {props.sideChats.flatMap((chat) => {
          const title = chat.title ?? gt`Side chat`;
          const thread = botChatThreadState(chat);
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
          const rows = [
            <ListRow
              key={`chat:${chat.chatId}`}
              icon="bubble.left"
              label={title}
              description={stateLabel}
              disabled={target === null}
              onPress={() => {
                if (target === null) return;
                openThread({
                  environmentId: String(target.environmentId),
                  threadId: String(target.threadId),
                });
              }}
            />,
          ];
          if (thread.locationState === "failed") {
            rows.push(
              <ListActionRow
                key={`retry:${chat.chatId}`}
                icon="arrow.clockwise"
                label={gt`Retry`}
                loading={sideBusy === `ensure:${chat.chatId}`}
                disabled={sideBusy !== null}
                onPress={() => void retrySide(chat.chatId)}
              />,
            );
          }
          if (chat.status === "open") {
            rows.push(
              <ListActionRow
                key={`close:${chat.chatId}`}
                icon="xmark"
                label={gt`Close`}
                loading={sideBusy === chat.chatId}
                disabled={sideBusy !== null}
                onPress={() => void closeSide(chat.chatId)}
              />,
            );
          }
          return rows;
        })}
        <ListActionRow
          icon="plus"
          label={gt`New side chat`}
          onPress={() => {
            setSideError(null);
            setNewChatOpen(true);
          }}
        />
        {groups.map((group) => (
          <ListRow
            key={`group:${group.id}`}
            icon="person.2"
            label={group.name}
            description={gt`Group chat`}
            onPress={() => props.rooms?.onOpenRoom(group.id)}
          />
        ))}
      </ListSection>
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
            <ListSection separated>
              <ListInputRow
                label={gt`Topic`}
                accessibilityLabel={gt`Side chat title`}
                placeholder={gt`What should this chat cover?`}
                value={sideTitle}
                disabled={sideBusy !== null}
                onChangeText={setSideTitle}
              />
              <ListActionRow
                icon="play"
                label={gt`Start`}
                loading={sideBusy === "open"}
                disabled={sideBusy !== null}
                onPress={() => void openSide()}
              />
              <ListActionRow
                icon="xmark"
                label={gt`Cancel`}
                disabled={sideBusy !== null}
                onPress={() => setNewChatOpen(false)}
              />
            </ListSection>
            {sideError !== null ? <Notice tone="danger" message={sideError} /> : null}
          </SheetScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}
