import {
  botGroupDrafts,
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupMemberMentionLabel,
  resolveBotGroupTopicsPhase,
  type BotGroupMentionDraft,
  type BotGroupMentionTrigger,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ScrollView,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { KeyboardDismissScrollView } from "../../../components/ui/KeyboardDismissScrollView";
import { Notice } from "../../../components/ui/Notice";
import { SelectableMarkdownText } from "../../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../../files/FileMarkdownPreview";
import { BotMascot } from "../BotMascot";
import { useBotGroupAccessibleBots, useBotGroupWorkspace } from "../useMobileBots";
import { Pressable } from "react-native";
import { cn } from "../../../lib/cn";
import { BotGroupComposer, type BotGroupMentionCandidate } from "./BotGroupComposer";
import { BotGroupManageSheet } from "./BotGroupManageSheet";

const FOLLOW_LATEST_THRESHOLD = 24;

function TopicPill(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className={cn(
        "min-h-8 items-center justify-center rounded-full px-3 active:opacity-70",
        props.selected ? "bg-subtle-strong" : "bg-grouped-card",
      )}
    >
      <Text
        textRole="footnote"
        numberOfLines={1}
        className={cn(
          props.selected ? "font-t3-bold text-foreground" : "font-t3-medium text-foreground-muted",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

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
  const markdownStyles = useMarkdownPreviewStyles();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const workspace = useBotGroupWorkspace({
    environmentId: props.environmentId,
    groupId: props.groupId,
    threadId: props.requestedThreadId,
    active: props.active,
    onActiveTopicDeleted: (threadId) => props.onSelectTopic(threadId),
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
  const followLatestRef = useRef(true);
  const paginationAnchorRef = useRef<{ readonly earliestId: string | null } | null>(null);
  const sendInFlightRef = useRef(false);
  const sendScopeGenRef = useRef(0);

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
  const draftScopeKey =
    draftScope === null
      ? null
      : `${draftScope.environmentId}\u0000${draftScope.groupId}\u0000${draftScope.threadId}`;
  /* oxlint-disable react/exhaustive-effect-dependencies -- switching room or topic drops any prior send lock and stale error */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- switching room or topic drops any prior send lock and stale error
  useEffect(() => {
    sendScopeGenRef.current += 1;
    sendInFlightRef.current = false;
    // oxlint-disable-next-line react/set-state-in-effect -- clear the previous topic's pending/error UI state when scope changes
    setSending(false);
    setSendError(null);
  }, [draftScopeKey]);
  /* oxlint-enable react/exhaustive-effect-dependencies */
  const draft = useSyncExternalStore(
    botGroupDrafts.subscribe,
    () => botGroupDrafts.getDraft(draftScope),
    () => botGroupDrafts.getDraft(null),
  );
  const changeDraftText = (text: string): BotGroupMentionDraft => {
    if (draftScope === null) return draft;
    const next = botGroupDrafts.setText(draftScope, text);
    if (sendError !== null) setSendError(null);
    return next;
  };
  const selectDraftMention = (trigger: BotGroupMentionTrigger, token: string) => {
    if (draftScope === null) return null;
    const selected = botGroupDrafts.selectMention(draftScope, trigger, token);
    if (selected !== null && sendError !== null) setSendError(null);
    return selected;
  };

  const hostLabel =
    resources.machines.find((machine) => String(machine.environmentId) === workspace.environmentKey)
      ?.label ?? workspace.environmentKey;
  const roomName = workspace.room?.name ?? gt`Group chat`;
  const topicTitle =
    workspace.activeThread?.title ??
    (workspace.topicMissing ? gt`Topic not found` : gt`No topic yet`);
  const subtitle = gt`${{ host: hostLabel }} · ${{ topic: topicTitle }}`;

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
  const activeMemberCandidates: ReadonlyArray<BotGroupMentionCandidate> = activeMembers.map(
    (member) => {
      const { display, mascot } = displayForMember(member);
      return {
        key: `${member.groupId}:${member.botId}:${member.machineId}`,
        botId: String(member.botId),
        mentionKey: botGroupMemberMentionKey(member),
        mentionLabel: botGroupMemberMentionLabel(display, member),
        name: display.displayName,
        machineLabel: display.machineLabel,
        mascot,
        handle: member.handle,
      };
    },
  );

  /* oxlint-disable react/exhaustive-effect-dependencies -- route sync follows the loaded topic and transcript refs reset with the active topic */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the selected default topic in the route for stable room and topic identity
  useEffect(() => {
    if (!workspace.threadsLoaded || workspace.requestedThreadId !== null) return;
    const thread = workspace.activeThread;
    if (thread !== null) props.onSelectTopic(thread.id);
  }, [workspace.threadsLoaded, workspace.requestedThreadId, workspace.activeThread]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new topic starts at its latest messages and drops any pending pagination anchor
  useEffect(() => {
    followLatestRef.current = true;
    paginationAnchorRef.current = null;
  }, [workspace.activeThreadId]);
  /* oxlint-enable react/exhaustive-effect-dependencies */

  const scrollToLatest = () => {
    const node = scrollRef.current as unknown as {
      readonly scrollToEnd?: (options: { readonly animated: boolean }) => void;
    } | null;
    if (node !== null && typeof node?.scrollToEnd === "function") {
      node.scrollToEnd({ animated: false });
    }
  };

  const handleContentSizeChange = (_contentWidth: number, _contentHeight: number) => {
    const earliestId = workspace.messages[0]?.id ?? null;
    // Loading earlier prepends history; keep the visible messages anchored instead of snapping to the end.
    if (
      paginationAnchorRef.current !== null &&
      paginationAnchorRef.current.earliestId !== earliestId
    ) {
      paginationAnchorRef.current = null;
      return;
    }
    if (followLatestRef.current) scrollToLatest();
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distanceFromEnd = contentSize.height - layoutMeasurement.height - contentOffset.y;
    followLatestRef.current = distanceFromEnd <= FOLLOW_LATEST_THRESHOLD;
  };

  const handleMessagesLayout = () => {
    if (followLatestRef.current) scrollToLatest();
  };

  const send = async () => {
    if (draftScope === null || sendInFlightRef.current) return;
    const scope = draftScope;
    const sendGen = sendScopeGenRef.current;
    const submittedDraft = botGroupDrafts.getDraft(scope);
    const text = submittedDraft.text.trim();
    if (text.length === 0) return;
    sendInFlightRef.current = true;
    setSending(true);
    setSendError(null);
    let result: Awaited<ReturnType<typeof workspace.sendGroupMessage>>;
    try {
      result = await workspace.sendGroupMessage({
        groupId: scope.groupId,
        threadId: scope.threadId,
        text,
      });
    } catch (error) {
      if (sendScopeGenRef.current === sendGen) {
        sendInFlightRef.current = false;
        setSending(false);
      }
      throw error;
    }
    if (result !== null && result.ok && botGroupDrafts.getDraft(scope) === submittedDraft) {
      botGroupDrafts.clear(scope);
    }
    if (sendScopeGenRef.current !== sendGen) return;
    sendInFlightRef.current = false;
    setSending(false);
    if (result === null) {
      setSendError(gt`Could not send the message.`);
      return;
    }
    if (!result.ok) {
      setSendError(result.error.message);
      return;
    }
    followLatestRef.current = true;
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
    paginationAnchorRef.current = { earliestId: workspace.messages[0]?.id ?? null };
    const result = await workspace.loadEarlierGroupMessages();
    setOlderBusy(false);
    if (result === null || !result.ok) {
      paginationAnchorRef.current = null;
      if (result !== null) setOlderError(result.error.message);
    }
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

  const topicsPhase = resolveBotGroupTopicsPhase({
    loaded: workspace.threadsLoaded,
    threadCount: workspace.threads.length,
    nextCursor: workspace.threadsNextCursor,
    error: workspace.threadsError,
  });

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

  if (topicsPhase.kind === "error") {
    return (
      <View className="flex-1 bg-screen" testID="bot-group-room">
        {header}
        <View className="flex-1 gap-3 px-4 py-6">
          <Notice tone="danger" message={topicsPhase.message} />
          <Button label={gt`Retry`} tone="secondary" onPress={workspace.refresh} />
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

  if (workspace.room !== null && topicsPhase.kind === "empty") {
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
        {workspace.threadsNextCursor === null ? null : (
          <View className="flex-row justify-end px-3 py-1.5">
            <TopicPill
              label={gt`More topics`}
              selected={false}
              onPress={() => void workspace.loadMoreThreads()}
            />
          </View>
        )}
        <View className="flex-1 items-center justify-center gap-2">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      </View>
    );
  }

  const showTopicSwitcher = workspace.threads.length > 1 || workspace.threadsNextCursor !== null;
  const composerBottomInset = keyboardVisible ? 8 : Math.max(insets.bottom, 10);

  return (
    <KeyboardAvoidingView
      automaticOffset
      behavior="height"
      className="flex-1 bg-screen"
      testID="bot-group-room"
    >
      {header}
      <View className="min-h-0 flex-1">
        {showTopicSwitcher ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            contentContainerStyle={{
              alignItems: "center",
              paddingHorizontal: 12,
              paddingVertical: 6,
              gap: 8,
            }}
            className="shrink-0 grow-0"
            style={{ flexGrow: 0, flexShrink: 0 }}
            testID="bot-group-topics"
          >
            {workspace.threads.map((thread) => (
              <TopicPill
                key={thread.id}
                label={thread.title}
                selected={thread.id === workspace.activeThreadId}
                onPress={() => props.onSelectTopic(thread.id)}
              />
            ))}
            {workspace.threadsNextCursor === null ? null : (
              <TopicPill
                label={gt`More topics`}
                selected={false}
                onPress={() => void workspace.loadMoreThreads()}
              />
            )}
          </ScrollView>
        ) : null}
        <KeyboardDismissScrollView
          ref={scrollRef}
          className="min-h-0 flex-1"
          keyboardShouldPersistTaps="handled"
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          onLayout={handleMessagesLayout}
          onScroll={handleScroll}
          onContentSizeChange={handleContentSizeChange}
          scrollEventThrottle={16}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: 16,
            gap: 10,
          }}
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
                  <SelectableMarkdownText
                    markdown={entry.text}
                    preserveSoftBreaks
                    textStyle={markdownStyles.nativeTextStyle}
                  />
                </View>
              </View>
            );
          })}
        </KeyboardDismissScrollView>
        <BotGroupComposer
          key={draftScopeKey ?? "no-topic"}
          draft={draft}
          onChangeText={changeDraftText}
          onSelectMention={selectDraftMention}
          onSend={() => void send()}
          sending={sending}
          onStop={() => void stop()}
          stopping={stopping}
          repliesActive={workspace.repliesActive}
          sendError={sendError}
          members={activeMemberCandidates}
          bottomInset={composerBottomInset}
        />
      </View>
      {managementSheet}
    </KeyboardAvoidingView>
  );
}

type BotGroupWorkspaceReturnMember = ReturnType<typeof useBotGroupWorkspace>["members"][number];
