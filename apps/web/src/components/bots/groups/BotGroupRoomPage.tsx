import {
  botGroupDrafts,
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupMemberMentionLabel,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
  SendIcon,
  SquareIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { Alert, AlertAction, AlertDescription } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { ScrollArea } from "../../ui/scroll-area";
import { SidebarInset } from "../../ui/sidebar";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { BotMascot } from "../BotMascot";
import { BotGroupManageSheet } from "./BotGroupManageSheet";
import { useBotGroupAccessibleResources } from "./useBotGroupDirectory";
import { useBotGroupWorkspace } from "./useBotGroupWorkspace";

function escapeMention(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderMentionText(
  text: string,
  members: ReadonlyArray<{ readonly handle: string; readonly mentionKey?: string | undefined }>,
): ReadonlyArray<import("react").ReactNode> {
  const handles = [
    ...new Set(
      members.flatMap((member) => {
        const mentionKey = member.mentionKey?.trim() ?? "";
        const strippedMentionKey = mentionKey.startsWith("@") ? mentionKey.slice(1) : mentionKey;
        return [member.handle.trim(), strippedMentionKey].filter((handle) => handle.length > 0);
      }),
    ),
  ];
  if (handles.length === 0) return [text];
  const regex = new RegExp(`(@(?:${handles.map(escapeMention).join("|")}))`, "gi");
  const nodes: Array<import("react").ReactNode> = [];
  let cursor = 0;
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > cursor) nodes.push(text.slice(cursor, start));
    nodes.push(
      <span key={`${start}:${match[0]}`} className="font-medium text-foreground">
        {match[0]}
      </span>,
    );
    cursor = start + match[0].length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

export function BotGroupRoomPage(props: {
  readonly environmentId: string;
  readonly groupId: string;
  readonly topicId?: string | undefined;
  readonly onBack: () => void;
  readonly onSelectTopic: (topicId: string) => void;
}) {
  const gt = useGT();
  const workspace = useBotGroupWorkspace({
    environmentId: props.environmentId,
    groupId: props.groupId,
    threadId: props.topicId ?? null,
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
  const draftScope =
    workspace.activeThreadId === null || workspace.groupId === null
      ? null
      : {
          environmentId: workspace.environmentKey,
          groupId: workspace.groupId,
          threadId: workspace.activeThreadId,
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
      mentionKey: botGroupMemberMentionKey(member),
      mentionLabel: botGroupMemberMentionLabel(display, member),
      mascot: memberBot?.mascot ?? null,
    };
  };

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

  const appendMention = (member: BotGroupWorkspaceMember) => {
    if (draftScope === null) return;
    const key = botGroupMemberMentionKey(member);
    if (draft.includes(key)) return;
    const trimmed = draft.trimEnd();
    botGroupDrafts.set(draftScope, trimmed.length === 0 ? `${key} ` : `${trimmed} ${key} `);
  };

  const header = (
    <WorkspacePageHeader electron={isElectron} className="gap-2">
      <Button
        size="sm"
        variant="ghost-muted"
        aria-label={gt`Back to group chats`}
        data-testid="bot-group-back"
        onClick={props.onBack}
      >
        <ArrowLeftIcon aria-hidden />
        {gt`Back`}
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
        variant="outline"
        disabled={workspace.room === null}
        data-testid="bot-group-manage-room"
        onClick={() => setManageOpen(true)}
      >
        <UsersIcon aria-hidden />
        {gt`Manage room`}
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

  const shell = (content: import("react").ReactNode) => (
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
        <Button size="sm" variant="outline" onClick={props.onBack}>
          <ArrowLeftIcon aria-hidden />
          {gt`Back to group chats`}
        </Button>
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
          <Button size="sm" variant="outline" onClick={() => props.onSelectTopic(firstThread.id)}>
            {gt`Open ${{ title: firstThread.title }}`}
          </Button>
        )}
      </div>,
    );
  }

  if (workspace.room !== null && workspace.threadsLoaded && workspace.threads.length === 0) {
    return shell(
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <MessagesSquareIcon aria-hidden className="size-5 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`No topics yet`}</h2>
        <p className="max-w-sm text-muted-foreground text-xs">
          {gt`Start a topic to begin this group chat. Existing rooms stay unchanged until you start one.`}
        </p>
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
      <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground text-sm">
        <Spinner size="sm" />
      </div>,
    );
  }

  return shell(
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-border border-b px-4 py-2">
        <span className="font-medium text-muted-foreground text-xs">{gt`Topics`}</span>
        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5" data-testid="bot-group-topics">
          {workspace.threads.map((thread) => (
            <Button
              key={thread.id}
              type="button"
              size="xs-pill"
              variant={thread.id === workspace.activeThreadId ? "default" : "outline"}
              aria-pressed={thread.id === workspace.activeThreadId}
              onClick={() => props.onSelectTopic(thread.id)}
            >
              {thread.title}
            </Button>
          ))}
        </div>
        {workspace.threadsNextCursor === null ? null : (
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            onClick={() => void workspace.loadMoreThreads()}
          >
            {gt`More topics`}
          </Button>
        )}
      </div>
      <ScrollArea className="min-h-0 flex-1" hideScrollbars={false}>
        <div
          className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4"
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
            <p className="py-6 text-center text-muted-foreground text-sm">
              {gt`No messages yet. Start the conversation or @mention a Bot.`}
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
                      <Badge size="sm" variant="outline">
                        {memberDisplay.machineLabel}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="whitespace-pre-wrap break-words text-muted-foreground">
                    {renderMentionText(message.text, workspace.members)}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      </ScrollArea>
      <div
        className="shrink-0 border-border border-t bg-card/30 px-4 py-3"
        data-testid="bot-group-composer"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
          {activeMembers.length === 0 ? null : (
            <div className="flex flex-wrap gap-1">
              {activeMembers.map((member) => {
                const display = displayForMember(member);
                return (
                  <Button
                    key={`${member.botId}:${member.machineId}:mention`}
                    type="button"
                    size="micro"
                    variant="outline"
                    title={display.mentionKey}
                    aria-label={gt`Mention ${{ name: display.displayName }}`}
                    onClick={() => appendMention(member)}
                  >
                    {display.mentionLabel}
                  </Button>
                );
              })}
            </div>
          )}
          {sendError !== null ? (
            <Alert variant="error" size="compact" data-testid="bot-group-send-error">
              <CircleAlertIcon aria-hidden />
              <AlertDescription>{sendError}</AlertDescription>
              <AlertAction>
                <Button
                  size="micro"
                  variant="outline"
                  disabled={sending || draft.trim().length === 0 || draftScope === null}
                  onClick={() => void send()}
                >
                  {gt`Retry sending`}
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          <Textarea
            rows={2}
            value={draft}
            disabled={sending}
            aria-label={gt`Group message`}
            data-testid="bot-group-message-input"
            placeholder={
              mentionsOnly
                ? gt`Message the group chat. Use @ to choose who answers`
                : gt`Message the group chat`
            }
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              if (sendError !== null) setSendError(null);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={sending || draft.trim().length === 0}
              data-testid="bot-group-send"
              onClick={() => void send()}
            >
              {sending ? <Spinner size="xs" /> : <SendIcon aria-hidden />}
              {sending ? gt`Sending…` : gt`Send`}
            </Button>
            {workspace.repliesActive ? (
              <Button
                size="sm"
                variant="outline"
                disabled={stopping}
                data-testid="bot-group-stop"
                onClick={() => void stop()}
              >
                {stopping ? <Spinner size="xs" tone="muted" /> : <SquareIcon aria-hidden />}
                {stopping ? gt`Stopping…` : gt`Stop replies`}
              </Button>
            ) : null}
            <span className="min-w-0 text-muted-foreground text-2xs">
              {mentionsOnly
                ? gt`@ selects who answers in this group chat.`
                : gt`All members can answer in this group chat.`}
            </span>
          </div>
        </div>
      </div>
    </div>,
  );
}

type BotGroupWorkspaceMember = ReturnType<typeof useBotGroupWorkspace>["members"][number];
