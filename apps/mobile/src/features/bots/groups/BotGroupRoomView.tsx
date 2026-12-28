import {
  botGroupDrafts,
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupMemberMentionLabel,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- KeyboardAvoidingView is resolved at runtime so lightweight RN test mocks can omit it
import * as ReactNative from "react-native";
import type { ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { EmptyState } from "../../../components/ui/EmptyState";
import { Notice } from "../../../components/ui/Notice";
import { BotMascot } from "../BotMascot";
import { useBotGroupAccessibleBots, useBotGroupWorkspace } from "../useMobileBots";
import { BotGroupManageSheet } from "./BotGroupManageSheet";

const { Platform, ScrollView, View } = ReactNative;
const RNKeyboard = ReactNative as unknown as {
  readonly KeyboardAvoidingView?: ComponentType<{
    readonly behavior?: string;
    readonly className?: string;
    readonly testID?: string;
    readonly children?: ReactNode;
  }>;
};
const KeyboardContainer = (
  "KeyboardAvoidingView" in ReactNative && RNKeyboard.KeyboardAvoidingView !== undefined
    ? RNKeyboard.KeyboardAvoidingView
    : View
) as ComponentType<{
  readonly behavior?: string;
  readonly className?: string;
  readonly testID?: string;
  readonly children?: ReactNode;
}>;

export function BotGroupRoomView(props: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  readonly requestedThreadId: string | null;
  readonly active: boolean;
  readonly onBack: () => void;
  readonly onSelectTopic: (threadId: string | null) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const workspace = useBotGroupWorkspace({
    environmentId: props.environmentId,
    groupId: props.groupId,
    threadId: props.requestedThreadId,
    active: props.active,
  });
  const resources = useBotGroupAccessibleBots(props.active);
  const [manageOpen, setManageOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [olderBusy, setOlderBusy] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [topicBusy, setTopicBusy] = useState(false);
  const [topicError, setTopicError] = useState<string | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);

  const activeGroupId = workspace.groupId;
  const activeThreadId = workspace.activeThreadId;
  const draftScope =
    activeGroupId === null || activeThreadId === null
      ? null
      : {
          environmentId: workspace.environmentKey,
          groupId: activeGroupId,
          threadId: activeThreadId,
        };
  const draft = useSyncExternalStore(
    botGroupDrafts.subscribe,
    () => botGroupDrafts.get(draftScope),
    () => "",
  );
  const setDraft = (text: string) => {
    if (draftScope !== null) botGroupDrafts.set(draftScope, text);
  };

  const hostLabel =
    resources.machines.find((machine) => String(machine.environmentId) === workspace.environmentKey)
      ?.label ?? workspace.environmentKey;
  const roomName = workspace.room?.name ?? gt`Group chat`;
  const topicTitle =
    workspace.activeThread?.title ??
    (workspace.topicMissing ? gt`Topic not found` : gt`No topic yet`);
  const subtitle = gt`${{ host: hostLabel }} · ${{ topic: topicTitle }}`;
  const mentionsOnly = workspace.room?.replyMode.kind === "mentions";

  const displayForMember = (member: BotGroupWorkspaceReturnMember) => {
    const display = botGroupMemberDisplay({
      member,
      bots: resources.accessibleBots.map((bot) => ({
        id: bot.botId,
        name: bot.name,
      })),
      machines: resources.machines.map((machine) => ({
        environmentId: String(machine.environmentId),
        label: machine.label,
      })),
      currentEnvironmentId: workspace.environmentKey,
      fallbackBotLabel: gt`Bot`,
      fallbackMachineLabel: gt`Unknown machine`,
      localMachineLabel: gt`This machine`,
    });
    const memberBot = resources.accessibleBots.find((bot) => {
      if (bot.botId !== member.botId) return false;
      if (member.machineId === "local" || member.machineId === workspace.environmentKey) {
        return bot.environmentId === workspace.environmentKey;
      }
      return bot.environmentId === member.machineId;
    });
    return { display, mascot: memberBot?.mascot ?? null };
  };
  const activeMembers = workspace.members.filter((member) => member.active);

  /* oxlint-disable react/exhaustive-effect-dependencies -- route sync follows the loaded topic and auto-scroll follows message updates */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the selected default topic in the route for stable room and topic identity
  useEffect(() => {
    if (!workspace.threadsLoaded || workspace.requestedThreadId !== null) return;
    const thread = workspace.activeThread;
    if (thread !== null) props.onSelectTopic(thread.id);
  }, [workspace.threadsLoaded, workspace.requestedThreadId, workspace.activeThread]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest messages in view after a send or reply
  useEffect(() => {
    const node = scrollRef.current;
    if (node !== null && typeof (node as { scrollToEnd?: unknown }).scrollToEnd === "function") {
      (node as unknown as { scrollToEnd: (options: { animated: boolean }) => void }).scrollToEnd({
        animated: false,
      });
    }
  }, [workspace.messages.length, workspace.activeThreadId]);
  /* oxlint-enable react/exhaustive-effect-dependencies */

  const send = async () => {
    if (draftScope === null || sending) return;
    const text = draft.trim();
    if (text.length === 0) return;
    const scope = draftScope;
    setSending(true);
    setSendError(null);
    const result = await workspace.sendGroupMessage({
      groupId: scope.groupId,
      threadId: scope.threadId,
      text,
    });
    setSending(false);
    if (result === null) {
      setSendError(gt`Could not send the message.`);
      return;
    }
    if (!result.ok) {
      setSendError(result.error.message);
      return;
    }
    botGroupDrafts.clear(scope);
  };

  const stop = async () => {
    if (activeGroupId === null || activeThreadId === null || stopping) return;
    setStopping(true);
    setSendError(null);
    const result = await workspace.stopGroupRun({
      groupId: activeGroupId,
      threadId: activeThreadId,
    });
    setStopping(false);
    if (result === null) {
      setSendError(gt`Could not stop the current replies.`);
      return;
    }
    if (!result.ok) setSendError(result.error.message);
  };

  const loadEarlier = async () => {
    if (olderBusy) return;
    setOlderBusy(true);
    setOlderError(null);
    const result = await workspace.loadEarlierGroupMessages();
    setOlderBusy(false);
    if (result !== null && !result.ok) setOlderError(result.error.message);
  };

  const startGeneralTopic = async () => {
    if (topicBusy) return;
    setTopicBusy(true);
    setTopicError(null);
    const result = await workspace.createGroupThread(gt`General`);
    setTopicBusy(false);
    if (result === null) {
      setTopicError(gt`The General topic could not be started.`);
      return;
    }
    if (!result.ok) {
      setTopicError(result.error.message);
      return;
    }
    props.onSelectTopic(result.value.thread.id);
  };

  const appendMention = (member: BotGroupWorkspaceReturnMember) => {
    if (draftScope === null) return;
    const key = botGroupMemberMentionKey(member);
    if (draft.includes(key)) return;
    const trimmed = draft.trimEnd();
    botGroupDrafts.set(draftScope, trimmed.length === 0 ? `${key} ` : `${trimmed} ${key} `);
  };

  const header = (
    <AppBar
      title={roomName}
      subtitle={subtitle}
      onBack={props.onBack}
      actions={[
        {
          accessibilityLabel: gt`Manage room`,
          icon: "person.2",
          disabled: workspace.room === null,
          onPress: () => setManageOpen(true),
        },
      ]}
    />
  );

  const managementSheet =
    manageOpen && workspace.room !== null ? (
      <BotGroupManageSheet
        workspace={workspace}
        accessibleBots={resources.accessibleBots}
        machines={resources.machines}
        onClose={() => setManageOpen(false)}
        onTopicCreated={(threadId) => {
          setManageOpen(false);
          props.onSelectTopic(threadId);
        }}
      />
    ) : null;

  if (workspace.roomError !== null) {
    return (
      <View className="flex-1 bg-screen" testID="bot-group-room">
        {header}
        <View className="flex-1 gap-3 px-4 py-6">
          <Notice tone="danger" message={workspace.roomError} />
          <Button label={gt`Retry`} tone="secondary" onPress={workspace.refresh} />
        </View>
      </View>
    );
  }

  if (workspace.roomLoading || (workspace.threadsLoading && workspace.room !== null)) {
    return (
      <View className="flex-1 bg-screen" testID="bot-group-room">
        {header}
        <View className="flex-1 items-center justify-center gap-2">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
          <Text className="text-xs text-foreground-muted">{gt`Loading group chat…`}</Text>
        </View>
      </View>
    );
  }

  if (workspace.roomLoaded && workspace.room === null) {
    return (
      <View className="flex-1 bg-screen" testID="bot-group-room">
        {header}
        <View className="flex-1 px-4 py-8">
          <EmptyState
            title={gt`Group chat not found`}
            detail={gt`This group chat no longer exists on this environment. Go back and choose another group chat.`}
            actionLabel={gt`Back to group chats`}
            onAction={props.onBack}
          />
        </View>
      </View>
    );
  }

  if (!workspace.supported) {
    return (
      <View className="flex-1 bg-screen" testID="bot-group-room">
        {header}
        <View className="flex-1 px-4 py-6">
          <Notice message={gt`Bots are disabled or unavailable on this server.`} />
        </View>
      </View>
    );
  }

  if (workspace.topicMissing) {
    const firstThread = workspace.threads[0] ?? null;
    return (
      <View className="flex-1 bg-screen" testID="bot-group-room">
        {header}
        <View className="flex-1 px-4 py-8">
          <EmptyState
            title={gt`Topic not found`}
            detail={gt`This topic no longer exists in this group chat. Choose another topic without sending this draft to a different one.`}
            action={
              firstThread === null ? undefined : (
                <Button
                  label={gt`Open ${{ title: firstThread.title }}`}
                  tone="secondary"
                  onPress={() => props.onSelectTopic(firstThread.id)}
                />
              )
            }
          />
          {managementSheet}
        </View>
      </View>
    );
  }

  if (workspace.room !== null && workspace.threadsLoaded && workspace.threads.length === 0) {
    return (
      <View className="flex-1 bg-screen" testID="bot-group-room">
        {header}
        <View className="flex-1 px-4 py-8">
          <EmptyState
            title={gt`No topics yet`}
            detail={gt`Start a topic to begin this group chat. Existing rooms stay unchanged until you start one.`}
            action={
              <Button
                label={topicBusy ? gt`Starting…` : gt`Start topic`}
                icon="plus"
                loading={topicBusy}
                disabled={topicBusy}
                onPress={() => void startGeneralTopic()}
              />
            }
          />
          {topicError !== null ? (
            <View className="mt-4">
              <Notice tone="danger" message={topicError} />
            </View>
          ) : null}
        </View>
        {managementSheet}
      </View>
    );
  }

  const activeThread = workspace.activeThread;
  if (workspace.room === null || activeThread === null) {
    return (
      <View className="flex-1 bg-screen" testID="bot-group-room">
        {header}
        <View className="flex-1 items-center justify-center gap-2">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      </View>
    );
  }

  return (
    <KeyboardContainer behavior="height" className="flex-1 bg-screen" testID="bot-group-room">
      {header}
      <View className="min-h-0 flex-1">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8, gap: 8 }}
          className="shrink-0"
          testID="bot-group-topics"
        >
          {workspace.threads.map((thread) => (
            <Chip
              key={thread.id}
              size="small"
              label={thread.title}
              selected={thread.id === workspace.activeThreadId}
              onPress={() => props.onSelectTopic(thread.id)}
            />
          ))}
          {workspace.threadsNextCursor === null ? null : (
            <Chip
              size="small"
              label={gt`More topics`}
              onPress={() => void workspace.loadMoreThreads()}
            />
          )}
        </ScrollView>
        <ScrollView
          ref={scrollRef}
          className="min-h-0 flex-1"
          automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20, gap: 10 }}
          testID="bot-group-messages"
        >
          {workspace.messagesHasMoreOlder && workspace.messages.length > 0 ? (
            <View className="items-start">
              <Button
                label={olderBusy ? gt`Loading…` : gt`Load earlier`}
                tone="secondary"
                size="compact"
                loading={olderBusy}
                disabled={olderBusy}
                onPress={() => void loadEarlier()}
              />
            </View>
          ) : null}
          {olderError !== null ? <Notice tone="danger" message={olderError} /> : null}
          {workspace.messagesLoaded && workspace.messages.length === 0 ? (
            <Text className="py-6 text-center text-sm text-foreground-muted">
              {gt`No messages yet. Start the conversation or @mention a Bot.`}
            </Text>
          ) : null}
          {workspace.messagesLoading && workspace.messages.length === 0 ? (
            <View className="items-center py-6">
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            </View>
          ) : null}
          {workspace.messagesError !== null ? (
            <View className="gap-2">
              <Notice tone="danger" message={workspace.messagesError} />
              <Button label={gt`Retry`} tone="secondary" onPress={workspace.refresh} />
            </View>
          ) : null}
          {workspace.messages.map((entry) => {
            const member =
              entry.senderBotId === null
                ? undefined
                : workspace.members.find((candidate) => candidate.botId === entry.senderBotId);
            const memberDisplay = member === undefined ? null : displayForMember(member);
            const senderLabel =
              memberDisplay?.display.displayName ??
              resources.accessibleBots.find((bot) => bot.botId === entry.senderBotId)?.name ??
              gt`Bot`;
            return (
              <View
                key={entry.id}
                testID={`bot-group-message-${entry.id}`}
                className="flex-row items-start gap-2 rounded-2xl bg-subtle px-3 py-2"
              >
                {entry.senderKind === "user" ? (
                  <View className="size-7 items-center justify-center rounded-full bg-foreground/10">
                    <Text className="text-[11px] font-t3-medium text-foreground">{gt`You`}</Text>
                  </View>
                ) : (
                  <BotMascot
                    botId={entry.senderBotId ?? "bot"}
                    mascot={memberDisplay?.mascot ?? null}
                    state="idle"
                    size={28}
                  />
                )}
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-xs font-t3-medium text-foreground">
                    {entry.senderKind === "user" ? gt`You` : senderLabel}
                    {memberDisplay === null ? "" : ` · ${memberDisplay.display.machineLabel}`}
                  </Text>
                  <Text selectable className="text-sm text-foreground">
                    {entry.text}
                  </Text>
                </View>
              </View>
            );
          })}
        </ScrollView>
        <View
          className="shrink-0 gap-2 border-t border-border-subtle bg-sheet px-4 pt-2"
          style={{ paddingBottom: Math.max(insets.bottom, 10) }}
          testID="bot-group-composer"
        >
          {activeMembers.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8 }}
              keyboardShouldPersistTaps="always"
            >
              {activeMembers.map((member) => {
                const { display } = displayForMember(member);
                return (
                  <Chip
                    key={`${member.groupId}:${member.botId}:${member.machineId}:mention`}
                    size="small"
                    label={botGroupMemberMentionLabel(display, member)}
                    accessibilityLabel={gt`Mention ${{ name: display.displayName }}`}
                    disabled={sending}
                    onPress={() => appendMention(member)}
                  />
                );
              })}
            </ScrollView>
          ) : null}
          {sendError !== null ? (
            <View className="gap-1">
              <Notice tone="danger" message={sendError} />
              <Button
                label={gt`Retry sending`}
                tone="secondary"
                size="compact"
                disabled={sending || draft.trim().length === 0 || draftScope === null}
                onPress={() => void send()}
              />
            </View>
          ) : null}
          <View className="flex-row items-end gap-2">
            <AppTextInput
              accessibilityLabel={gt`Group message`}
              placeholder={
                mentionsOnly
                  ? gt`Message the group chat. Use @ to choose who answers`
                  : gt`Message the group chat`
              }
              multiline
              value={draft}
              editable={!sending}
              onChangeText={(text) => {
                setDraft(text);
                if (sendError !== null) setSendError(null);
              }}
              className="min-h-11 max-h-32 min-w-0 flex-1 rounded-2xl border border-input bg-background px-3 py-2 text-sm text-foreground"
            />
            <Button
              label={sending ? gt`Sending…` : gt`Send`}
              loading={sending}
              disabled={sending || draft.trim().length === 0}
              onPress={() => void send()}
            />
          </View>
          <View className="flex-row flex-wrap items-center gap-2">
            {workspace.repliesActive ? (
              <Button
                label={stopping ? gt`Stopping…` : gt`Stop replies`}
                tone="secondary"
                size="compact"
                loading={stopping}
                disabled={stopping}
                onPress={() => void stop()}
              />
            ) : null}
            <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
              {mentionsOnly
                ? gt`@ selects who answers in this group chat.`
                : gt`All members can answer in this group chat.`}
            </Text>
          </View>
        </View>
      </View>
      {managementSheet}
    </KeyboardContainer>
  );
}

type BotGroupWorkspaceReturnMember = ReturnType<typeof useBotGroupWorkspace>["members"][number];
