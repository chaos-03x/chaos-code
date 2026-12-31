import {
  botGroupDrafts,
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupMemberMentionLabel,
  detectBotGroupMentionTrigger,
  filterAndRankBotGroupMentionCandidates,
  resolveBotGroupTopicsPhase,
  type BotGroupMentionDraft,
  type BotGroupMentionTrigger,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
  UsersIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { isElectron } from "~/env";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import ChatMarkdown from "../../ChatMarkdown";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import {
  ComposerSendActionButton,
  ComposerStopActionButton,
} from "../../chat/ComposerActionButtons";
import {
  ComposerCommandMenu,
  composerSuggestionOptionId,
  type ComposerCommandItem,
} from "../../chat/ComposerCommandMenu";
import { ComposerCommandMenuLayer } from "../../chat/ComposerCommandMenuLayer";
import { resolveComposerMenuKeyAction } from "../../chat/composerCommandKey";
import {
  nextComposerMenuHighlightedItemId,
  resolveComposerMenuActiveItemId,
} from "../../chat/composerMenuHighlight";
import { MESSAGE_HEADING_LEVEL } from "../../chat/TimelineRowParts";
import { Alert, AlertAction, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { PortalContainerContext } from "../../ui/portal-container";
import { ScrollArea } from "../../ui/scroll-area";
import { SidebarInset } from "../../ui/sidebar";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { BotMascot } from "../BotMascot";
import { BotStatusDotText } from "../botPanelPrimitives";
import { BotGroupManageSheet } from "./BotGroupManageSheet";
import { useBotGroupAccessibleResources } from "./useBotGroupDirectory";
import { useBotGroupWorkspace } from "./useBotGroupWorkspace";

interface BotGroupMentionMember {
  readonly key: string;
  readonly botId: string;
  readonly name: string;
  readonly mentionLabel: string;
  readonly machineLabel: string;
  readonly handle: string;
  readonly mentionKey: string;
}

const CARET_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

function BotGroupRoomComposer(props: {
  readonly draft: BotGroupMentionDraft;
  readonly members: ReadonlyArray<BotGroupMentionMember>;
  readonly sending: boolean;
  readonly stopping: boolean;
  readonly repliesActive: boolean;
  readonly sendError: string | null;
  readonly onChangeText: (text: string) => BotGroupMentionDraft;
  readonly onSelectMention: (
    trigger: BotGroupMentionTrigger,
    token: string,
  ) => { readonly draft: BotGroupMentionDraft; readonly cursor: number } | null;
  readonly onSend: () => void;
  readonly onStop: () => void;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const resolvedTheme = useRenderedAppearance();
  const listId = `${useId()}-group-mentions`;
  const composerRef = useRef<HTMLDivElement>(null);
  const [composerMenuAnchor, setComposerMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [menuPortalHost, setMenuPortalHost] = useState<HTMLDivElement | null>(null);
  const attachComposerRoot = (node: HTMLDivElement | null) => {
    composerRef.current = node;
    setComposerMenuAnchor(node);
  };
  const lastLocalDraftRef = useRef(props.draft);
  const [caret, setCaret] = useState<number | null>(() => props.draft.text.length);
  const [dismissedRangeStart, setDismissedRangeStart] = useState<number | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [highlightedSearchKey, setHighlightedSearchKey] = useState<string | null>(null);

  const activeMentionDraft = props.draft;
  const detected =
    caret === null
      ? null
      : detectBotGroupMentionTrigger(props.draft.text, caret, activeMentionDraft.commits);
  const trigger =
    detected !== null && dismissedRangeStart === detected.rangeStart ? null : detected;
  const suggestions =
    trigger === null ? [] : filterAndRankBotGroupMentionCandidates(props.members, trigger.query);
  const suggestionsOpen = !props.sending && trigger !== null && suggestions.length > 0;
  const menuItems: ComposerCommandItem[] = suggestions.map((member) => ({
    id: member.key,
    type: "bot-member",
    label: member.name,
    description: member.machineLabel,
    accessibilityLabel: gt`Mention ${{ name: member.name }}`,
  }));
  const menuSearchKey = trigger === null ? null : `${listId}:${trigger.query.trim().toLowerCase()}`;
  const activeItemId = resolveComposerMenuActiveItemId({
    items: menuItems,
    highlightedItemId,
    currentSearchKey: menuSearchKey,
    highlightedSearchKey,
  });
  const activeItem = menuItems.find((item) => item.id === activeItemId) ?? null;
  const keepComposerHighlight =
    highlightedItemId !== null &&
    highlightedSearchKey === menuSearchKey &&
    activeItemId === highlightedItemId;
  if (!keepComposerHighlight && (highlightedItemId !== null || highlightedSearchKey !== null)) {
    setHighlightedItemId(null);
    setHighlightedSearchKey(null);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a cleared or externally replaced draft closes the active @ token
  useEffect(() => {
    if (props.draft === lastLocalDraftRef.current) return;
    lastLocalDraftRef.current = props.draft;
    setCaret(props.draft.text.length);
    setDismissedRangeStart(null);
    setHighlightedItemId(null);
    setHighlightedSearchKey(null);
  }, [props.draft]);

  const syncTriggerFor = (draft: BotGroupMentionDraft, cursor: number | null) => {
    setCaret(cursor);
    const candidate =
      cursor === null ? null : detectBotGroupMentionTrigger(draft.text, cursor, draft.commits);
    if (
      dismissedRangeStart !== null &&
      (candidate === null || candidate.rangeStart !== dismissedRangeStart)
    ) {
      setDismissedRangeStart(null);
    }
  };

  const syncCaretTrigger = () => {
    const textarea =
      composerRef.current?.querySelector<HTMLTextAreaElement>(
        '[data-testid="bot-group-message-input"]',
      ) ?? null;
    if (textarea === null) return;
    if (textarea.selectionStart !== textarea.selectionEnd) {
      syncTriggerFor(activeMentionDraft, null);
      return;
    }
    const cursor = textarea.selectionStart ?? textarea.value.length;
    syncTriggerFor(activeMentionDraft, cursor);
  };

  const applyMemberMention = (member: BotGroupMentionMember) => {
    if (trigger === null) return;
    const selected = props.onSelectMention(trigger, member.mentionKey);
    if (selected === null) return;
    lastLocalDraftRef.current = selected.draft;
    setCaret(selected.cursor);
    setDismissedRangeStart(null);
    setHighlightedItemId(null);
    setHighlightedSearchKey(null);
    const restoreCaret = () => {
      const textarea =
        composerRef.current?.querySelector<HTMLTextAreaElement>(
          '[data-testid="bot-group-message-input"]',
        ) ?? null;
      if (textarea === null || textarea.value !== selected.draft.text) return false;
      textarea.focus();
      textarea.setSelectionRange(selected.cursor, selected.cursor);
      return true;
    };
    queueMicrotask(() => {
      if (restoreCaret()) return;
      if (typeof ownerWindow.requestAnimationFrame === "function") {
        ownerWindow.requestAnimationFrame(() => {
          restoreCaret();
        });
      }
    });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const action = resolveComposerMenuKeyAction({
      key: event.key,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      menuIsActive: trigger !== null,
      items: menuItems,
      activeItem,
      allowMenuSelection: true,
    });
    if (action.kind === "dismiss") {
      if (trigger === null) return;
      event.preventDefault();
      setDismissedRangeStart(trigger.rangeStart);
      setHighlightedItemId(null);
      setHighlightedSearchKey(null);
      return;
    }
    if (action.kind === "highlight") {
      event.preventDefault();
      setHighlightedItemId(
        nextComposerMenuHighlightedItemId({
          items: menuItems,
          activeItemId,
          key: action.key,
        }),
      );
      setHighlightedSearchKey(menuSearchKey);
      return;
    }
    if (action.kind === "select") {
      event.preventDefault();
      const member = props.members.find((candidate) => candidate.key === action.item.id);
      if (member !== undefined) applyMemberMention(member);
    }
  };

  return (
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-2"
      ref={attachComposerRoot}
      data-testid="bot-group-composer"
    >
      {props.sendError === null ? null : (
        <Alert variant="error" size="compact" data-testid="bot-group-send-error">
          <CircleAlertIcon aria-hidden />
          <AlertDescription>{props.sendError}</AlertDescription>
          <AlertAction>
            <Button
              size="micro"
              variant="ghost-muted"
              disabled={props.sending || props.draft.text.trim().length === 0}
              data-testid="bot-group-retry-send"
              onClick={props.onSend}
            >
              {gt`Retry sending`}
            </Button>
          </AlertAction>
        </Alert>
      )}
      <div className="contents" ref={setMenuPortalHost} />
      {suggestionsOpen ? (
        <PortalContainerContext.Provider value={menuPortalHost ?? undefined}>
          <ComposerCommandMenuLayer anchor={composerMenuAnchor} verticalGap={8}>
            <div data-testid="bot-group-mention-picker">
              <ComposerCommandMenu
                listId={listId}
                composerFormRef={composerRef}
                items={menuItems}
                resolvedTheme={resolvedTheme}
                isLoading={false}
                triggerKind="path"
                listboxLabel={gt`Mention a member`}
                activeItemId={activeItemId}
                onHighlightedItemChange={(itemId) => {
                  setHighlightedItemId(itemId);
                  setHighlightedSearchKey(menuSearchKey);
                }}
                onSelect={(item) => {
                  const member = props.members.find((candidate) => candidate.key === item.id);
                  if (member !== undefined) applyMemberMention(member);
                }}
                onDismiss={() => {
                  if (trigger === null) return;
                  setDismissedRangeStart(trigger.rangeStart);
                  setHighlightedItemId(null);
                  setHighlightedSearchKey(null);
                }}
              />
            </div>
          </ComposerCommandMenuLayer>
        </PortalContainerContext.Provider>
      ) : null}
      <div className="relative flex items-end gap-2">
        <Textarea
          rows={1}
          value={props.draft.text}
          disabled={props.sending}
          aria-label={gt`Group message`}
          aria-autocomplete="list"
          aria-expanded={suggestionsOpen}
          aria-controls={suggestionsOpen ? listId : undefined}
          aria-activedescendant={
            suggestionsOpen && activeItemId !== null
              ? composerSuggestionOptionId(listId, activeItemId)
              : undefined
          }
          data-testid="bot-group-message-input"
          className="min-w-0 flex-1 [&_textarea]:max-h-32 [&_textarea]:resize-none"
          placeholder={gt`Message the group chat`}
          onChange={(event) => {
            const target = event.currentTarget;
            const value = target.value;
            const cursor =
              target.selectionStart === target.selectionEnd
                ? (target.selectionStart ?? value.length)
                : null;
            const nextMentionDraft = props.onChangeText(value);
            lastLocalDraftRef.current = nextMentionDraft;
            syncTriggerFor(nextMentionDraft, cursor);
            setHighlightedItemId(null);
            setHighlightedSearchKey(null);
          }}
          onKeyDown={onKeyDown}
          onKeyUp={(event) => {
            if (event.key === "Escape" || event.key === "Enter" || event.key === "Tab") return;
            if (suggestionsOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              return;
            }
            if (CARET_KEYS.has(event.key)) syncCaretTrigger();
          }}
          onClick={syncCaretTrigger}
          onFocus={syncCaretTrigger}
        />
        {props.repliesActive ? (
          <ComposerStopActionButton
            disabled={props.stopping}
            aria-label={props.stopping ? gt`Stopping…` : gt`Stop replies`}
            title={props.stopping ? gt`Stopping…` : gt`Stop replies`}
            data-testid="bot-group-stop"
            onClick={props.onStop}
          />
        ) : null}
        <ComposerSendActionButton
          busy={props.sending}
          disabled={props.sending || props.draft.text.trim().length === 0}
          aria-label={props.sending ? gt`Sending…` : gt`Send`}
          title={props.sending ? gt`Sending…` : gt`Send`}
          data-testid="bot-group-send"
          onClick={props.onSend}
        />
      </div>
    </div>
  );
}

export function BotGroupRoomPage(props: {
  readonly environmentId: string;
  readonly groupId: string;
  readonly topicId?: string | undefined;
  readonly onBack: () => void;
  readonly onSelectTopic: (topicId: string | undefined) => void;
}) {
  const gt = useGT();
  const workspace = useBotGroupWorkspace({
    environmentId: props.environmentId,
    groupId: props.groupId,
    threadId: props.topicId ?? null,
    onActiveTopicDeleted: props.onSelectTopic,
  });
  const resources = useBotGroupAccessibleResources();
  const [manageOpen, setManageOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [olderBusy, setOlderBusy] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [topicBusy, setTopicBusy] = useState(false);
  const [topicError, setTopicError] = useState<string | null>(null);
  const sendInFlightRef = useRef(false);
  const sendScopeGenRef = useRef(0);
  const draftScope =
    workspace.activeThreadId === null || workspace.groupId === null
      ? null
      : {
          environmentId: workspace.environmentKey,
          groupId: workspace.groupId,
          threadId: workspace.activeThreadId,
        };
  const sendScopeKey =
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
  }, [sendScopeKey]);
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
  const roomEnvironmentId = workspace.environmentKey as EnvironmentId;
  const activeMembers = workspace.members.filter((member) => member.active);
  const areaProps = workspaceAreaProps("bot", 1, gt`Group chat`);

  const selectTopic = props.onSelectTopic;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the selected default topic in the URL for stable room and topic navigation
  useEffect(() => {
    if (!workspace.threadsLoaded || workspace.requestedThreadId !== null) return;
    const thread = workspace.activeThread;
    if (thread !== null) selectTopic(thread.id);
  }, [workspace.threadsLoaded, workspace.requestedThreadId, workspace.activeThread, selectTopic]);

  const displayForMember = (member: BotGroupWorkspaceMember) => {
    const display = botGroupMemberDisplay({
      member,
      bots: resources.accessibleBots.map((bot) => ({ id: bot.botId, name: bot.name })),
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
    return {
      displayName: display.displayName,
      machineLabel: display.machineLabel,
      mentionLabel: botGroupMemberMentionLabel(display, member),
      mascot: memberBot?.mascot ?? null,
    };
  };

  const mentionMembers: BotGroupMentionMember[] = activeMembers.map((member) => {
    const display = displayForMember(member);
    return {
      key: `${String(member.botId)}:${member.machineId}`,
      botId: String(member.botId),
      name: display.displayName,
      mentionLabel: display.mentionLabel,
      machineLabel: display.machineLabel,
      handle: member.handle,
      mentionKey: botGroupMemberMentionKey(member),
    };
  });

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
  };

  const stop = async () => {
    if (workspace.activeThreadId === null || stopping || workspace.groupId === null) return;
    setStopping(true);
    setSendError(null);
    const result = await workspace.stopGroupRun({
      groupId: workspace.groupId,
      threadId: workspace.activeThreadId,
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

  const header = (
    <WorkspacePageHeader electron={isElectron} className="gap-2">
      <Button
        size="sm"
        variant="ghost-muted"
        aria-label={gt`Back to group chats`}
        title={gt`Back`}
        data-testid="bot-group-back"
        onClick={props.onBack}
      >
        <ArrowLeftIcon aria-hidden />
        <span className="hidden sm:inline">{gt`Back`}</span>
      </Button>
      <div className="flex min-w-0 flex-1 flex-col">
        <h1 className="truncate font-semibold text-sm" dir="auto" data-testid="bot-group-room-name">
          {roomName}
        </h1>
        <span
          className="truncate text-muted-foreground text-xs"
          dir="auto"
          data-testid="bot-group-room-topic"
        >
          {subtitle}
        </span>
      </div>
      <Button
        size="sm"
        variant="ghost-muted"
        aria-label={gt`Manage room`}
        title={gt`Manage room`}
        disabled={workspace.room === null}
        data-testid="bot-group-manage-room"
        onClick={() => setManageOpen(true)}
      >
        <UsersIcon aria-hidden />
        <span className="hidden sm:inline">{gt`Manage room`}</span>
      </Button>
    </WorkspacePageHeader>
  );

  const managementSheet =
    workspace.room === null ? null : (
      <BotGroupManageSheet
        open={manageOpen}
        onClose={() => setManageOpen(false)}
        workspace={workspace}
        accessibleBots={resources.accessibleBots}
        machines={resources.machines}
        onSelectTopic={(threadId) => {
          setManageOpen(false);
          props.onSelectTopic(threadId);
        }}
      />
    );

  const shell = (content: ReactNode) => (
    <SidebarInset
      {...areaProps}
      data-testid="bot-group-room-page"
      role="main"
      className="h-svh min-h-0 overflow-hidden md:h-dvh"
    >
      {header}
      {content}
      {managementSheet}
    </SidebarInset>
  );

  const topicsPhase = resolveBotGroupTopicsPhase({
    loaded: workspace.threadsLoaded,
    threadCount: workspace.threads.length,
    nextCursor: workspace.threadsNextCursor,
    error: workspace.threadsError,
  });

  if (workspace.roomError !== null) {
    return shell(
      <div className="flex flex-1 flex-col gap-3 p-4">
        <Alert variant="error" size="compact" data-testid="bot-group-room-error">
          <CircleAlertIcon aria-hidden />
          <AlertDescription>{workspace.roomError}</AlertDescription>
          <AlertAction>
            <Button size="micro" variant="ghost-muted" onClick={workspace.refresh}>
              <RefreshCwIcon aria-hidden />
              {gt`Retry`}
            </Button>
          </AlertAction>
        </Alert>
      </div>,
    );
  }

  if (workspace.roomLoading || (workspace.threadsLoading && workspace.room !== null)) {
    return shell(
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground text-sm">
        <Spinner size="sm" />
        <span>{gt`Loading group chat…`}</span>
      </div>,
    );
  }

  if (workspace.roomLoaded && workspace.room === null) {
    return shell(
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <h2 className="font-medium text-sm">{gt`Group chat not found`}</h2>
        <p className="max-w-sm text-muted-foreground text-xs">
          {gt`This group chat no longer exists on this environment. Choose another group chat.`}
        </p>
        <Button size="sm" variant="ghost-muted" onClick={props.onBack}>
          <ArrowLeftIcon aria-hidden />
          {gt`Back to group chats`}
        </Button>
      </div>,
    );
  }

  if (topicsPhase.kind === "error") {
    return shell(
      <div className="flex flex-1 flex-col gap-3 p-4">
        <Alert variant="error" size="compact" data-testid="bot-group-topics-error">
          <CircleAlertIcon aria-hidden />
          <AlertDescription>{topicsPhase.message}</AlertDescription>
          <AlertAction>
            <Button size="micro" variant="ghost-muted" onClick={workspace.refresh}>
              <RefreshCwIcon aria-hidden />
              {gt`Retry`}
            </Button>
          </AlertAction>
        </Alert>
      </div>,
    );
  }

  if (workspace.topicMissing) {
    const firstThread = workspace.threads[0] ?? null;
    return shell(
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <h2 className="font-medium text-sm">{gt`Topic not found`}</h2>
        <p className="max-w-sm text-muted-foreground text-xs">
          {gt`This topic no longer exists in this group chat. Choose another topic without sending this draft to a different one.`}
        </p>
        {firstThread === null ? null : (
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => props.onSelectTopic(firstThread.id)}
          >
            {gt`Open ${{ title: firstThread.title }}`}
          </Button>
        )}
      </div>,
    );
  }

  if (workspace.room !== null && topicsPhase.kind === "empty") {
    return shell(
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <MessagesSquareIcon aria-hidden className="size-5 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`No topics yet`}</h2>
        <Button
          size="sm"
          disabled={topicBusy}
          data-testid="bot-group-start-topic"
          onClick={() => void startGeneralTopic()}
        >
          {topicBusy ? <Spinner size="xs" /> : null}
          {topicBusy ? gt`Starting…` : gt`Start topic`}
        </Button>
        {topicError !== null ? (
          <Alert variant="error" size="compact" data-testid="bot-group-topic-error">
            <CircleAlertIcon aria-hidden />
            <AlertDescription>{topicError}</AlertDescription>
            <AlertAction>
              <Button size="micro" variant="ghost-muted" onClick={() => void startGeneralTopic()}>
                {gt`Retry`}
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
      </div>,
    );
  }

  if (workspace.room === null || workspace.activeThread === null) {
    return shell(
      <div className="flex flex-1 flex-col">
        {workspace.threadsNextCursor === null ? null : (
          <div className="flex shrink-0 items-center justify-end gap-2 border-border border-b px-3 py-1.5">
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              className="shrink-0"
              onClick={() => void workspace.loadMoreThreads()}
            >
              {gt`More topics`}
            </Button>
          </div>
        )}
        <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground text-sm">
          <Spinner size="sm" />
        </div>
      </div>,
    );
  }

  const showTopicSelector = workspace.threads.length > 1 || workspace.threadsNextCursor !== null;
  const composerKey =
    draftScope === null
      ? ""
      : `${draftScope.environmentId}\u0000${draftScope.groupId}\u0000${draftScope.threadId}`;

  return shell(
    <div className="flex min-h-0 flex-1 flex-col">
      {showTopicSelector ? (
        <div className="flex shrink-0 items-center gap-2 border-border border-b px-3 py-1.5">
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            data-testid="bot-group-topics"
            role="group"
            aria-label={gt`Topics`}
          >
            {workspace.threads.map((thread) => (
              <Button
                key={thread.id}
                type="button"
                size="xs"
                variant={thread.id === workspace.activeThreadId ? "secondary" : "ghost-muted"}
                aria-pressed={thread.id === workspace.activeThreadId}
                className="max-w-48 shrink-0"
                onClick={() => props.onSelectTopic(thread.id)}
              >
                <span className="block truncate">{thread.title}</span>
              </Button>
            ))}
          </div>
          {workspace.threadsNextCursor === null ? null : (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              className="shrink-0"
              onClick={() => void workspace.loadMoreThreads()}
            >
              {gt`More topics`}
            </Button>
          )}
        </div>
      ) : null}
      <ScrollArea className="min-h-0 flex-1" hideScrollbars={false}>
        <div
          className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-3 py-3"
          data-testid="bot-group-messages"
        >
          {workspace.messagesHasMoreOlder && workspace.messages.length > 0 ? (
            <div>
              <Button
                size="micro"
                variant="ghost-muted"
                disabled={olderBusy}
                data-testid="bot-group-load-older-messages"
                onClick={() => void loadEarlier()}
              >
                {olderBusy ? (
                  <Spinner size="xs" tone="muted" />
                ) : (
                  <MessagesSquareIcon aria-hidden />
                )}
                {gt`Load earlier`}
              </Button>
            </div>
          ) : null}
          {olderError !== null ? (
            <Alert variant="error" size="compact">
              <CircleAlertIcon aria-hidden />
              <AlertDescription>{olderError}</AlertDescription>
            </Alert>
          ) : null}
          {workspace.messagesLoading && workspace.messages.length === 0 ? (
            <div className="flex items-center justify-center py-6">
              <Spinner size="sm" tone="muted" />
            </div>
          ) : null}
          {workspace.messagesError !== null ? (
            <Alert variant="error" size="compact" data-testid="bot-group-messages-error">
              <CircleAlertIcon aria-hidden />
              <AlertDescription>{workspace.messagesError}</AlertDescription>
              <AlertAction>
                <Button size="micro" variant="ghost-muted" onClick={workspace.refresh}>
                  {gt`Retry`}
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          {workspace.messagesLoaded && workspace.messages.length === 0 ? (
            <p className="py-4 text-center text-muted-foreground text-sm">
              {gt`Message or @mention a Bot`}
            </p>
          ) : null}
          {workspace.messages.map((message) => {
            const member =
              message.senderBotId === null
                ? undefined
                : workspace.members.find(
                    (candidate) => candidate.botId === message.senderBotId && candidate.active,
                  );
            const memberDisplay = member === undefined ? null : displayForMember(member);
            const bot =
              resources.accessibleBots.find(
                (candidate) => candidate.botId === message.senderBotId,
              ) ?? null;
            const senderLabel =
              memberDisplay?.displayName ??
              (message.senderBotId === null ? null : (bot?.name ?? gt`Bot`));
            return (
              <article
                key={message.id}
                data-testid={`bot-group-message-${message.id}`}
                className="flex items-start gap-2 text-xs"
              >
                {message.senderKind === "user" ? (
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground/10 font-medium text-2xs">
                    {gt`You`}
                  </span>
                ) : (
                  <BotMascot
                    botId={message.senderBotId ?? member?.botId ?? "bot"}
                    name={senderLabel ?? gt`Bot`}
                    mascot={memberDisplay?.mascot ?? bot?.mascot ?? null}
                    status={bot?.status ?? "active"}
                    size={28}
                  />
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                    {message.senderKind === "user" ? gt`You` : senderLabel}
                    {message.senderKind === "bot" && memberDisplay !== null ? (
                      <BotStatusDotText tone="muted" className="shrink-0">
                        {memberDisplay.machineLabel}
                      </BotStatusDotText>
                    ) : null}
                  </span>
                  <ChatMarkdown
                    text={message.text}
                    cwd={undefined}
                    environmentId={roomEnvironmentId}
                    headingLevelOffset={MESSAGE_HEADING_LEVEL}
                    lineBreaks
                    parseRawHtml={message.senderKind === "bot"}
                    {...(message.senderKind === "user"
                      ? { className: "user-message-markdown" }
                      : {})}
                  />
                </div>
              </article>
            );
          })}
        </div>
      </ScrollArea>
      <div className="shrink-0 border-border/50 border-t px-3 py-2">
        <BotGroupRoomComposer
          key={composerKey}
          draft={draft}
          members={mentionMembers}
          sending={sending}
          stopping={stopping}
          repliesActive={workspace.repliesActive}
          sendError={sendError}
          onChangeText={changeDraftText}
          onSelectMention={selectDraftMention}
          onSend={() => void send()}
          onStop={() => void stop()}
        />
      </div>
    </div>,
  );
}

type BotGroupWorkspaceMember = ReturnType<typeof useBotGroupWorkspace>["members"][number];
