import {
  botGroupDrafts,
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupMemberMentionLabel,
  resolveBotGroupMachineLabel,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  MessagesSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { Alert, AlertDescription } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { BotMascot } from "../BotMascot";
import { useBotsSelector, useBotsStore, type BotsControllerState } from "../useBotsController";

type GroupMember = BotsControllerState["groupMembers"][number];

function groupReplyModeLabel(
  gt: ReturnType<typeof useGT>,
  group: BotsControllerState["groups"][number],
  bots: BotsControllerState["shell"]["bots"],
): string {
  const replyMode = group.replyMode;
  if (replyMode.kind === "mentions") return gt`Mentions only`;
  if (replyMode.kind === "all") return gt`Everyone`;
  const bot = bots.find((candidate) => candidate.id === replyMode.botId);
  return bot ? gt`Only ${bot.name}` : gt`One Bot`;
}

function escapeMention(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderMentionText(
  text: string,
  members: ReadonlyArray<GroupMember>,
): ReadonlyArray<import("react").ReactNode> {
  const handles = members.map((member) => member.handle).filter((handle) => handle.length > 0);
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

export function BotGroupChatPanel({ controller }: { readonly controller: BotsControllerState }) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const machines = useBotsSelector((state) => state.machines);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [memberBotIds, setMemberBotIds] = useState<ReadonlyArray<string>>([]);
  const [threadTitle, setThreadTitle] = useState("");
  const [addBotId, setAddBotId] = useState("");
  const [addMachineId, setAddMachineId] = useState("");
  const [addHandle, setAddHandle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted Bot groups from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadGroups();
  }, []);

  const selectedGroupId = controller.selectedGroupId;
  const selectedGroup =
    selectedGroupId === null
      ? null
      : (controller.groups.find((group) => group.id === selectedGroupId) ?? null);
  const selectedThreadId = controller.selectedGroupThreadId;
  const groupThreads = controller.groupThreads.filter(
    (thread) => selectedGroupId !== null && thread.groupId === selectedGroupId,
  );
  const draftScope =
    controller.environmentId === null || selectedGroup === null || selectedThreadId === null
      ? null
      : {
          environmentId: controller.environmentId,
          groupId: selectedGroup.id,
          threadId: selectedThreadId,
        };
  const messageText = useSyncExternalStore(
    botGroupDrafts.subscribe,
    () => botGroupDrafts.get(draftScope),
    () => "",
  );
  const setMessageText = (text: string) => {
    if (draftScope !== null) botGroupDrafts.set(draftScope, text);
  };
  const members: ReadonlyArray<GroupMember> =
    selectedGroupId !== null && controller.groupMembersGroupId === selectedGroupId
      ? controller.groupMembers
      : (selectedGroup?.members ?? []);
  const currentEnvironmentId =
    controller.environmentId === null ? null : String(controller.environmentId);
  const mentionKeyFor = (member: GroupMember) => botGroupMemberMentionKey(member);
  const machineLabel = (machineId: string | null | undefined) =>
    resolveBotGroupMachineLabel({
      machineId,
      machines,
      currentEnvironmentId,
      fallbackLabel: gt`Unknown machine`,
      localLabel: gt`This machine`,
    });
  const displayForMember = (member: GroupMember) =>
    botGroupMemberDisplay({
      member,
      bots: controller.shell.bots,
      machines,
      currentEnvironmentId,
      fallbackBotLabel: gt`Bot`,
      fallbackMachineLabel: gt`Unknown machine`,
      localMachineLabel: gt`This machine`,
    });
  const memberForBotId = (botId: string | null | undefined) =>
    botId === null || botId === undefined
      ? undefined
      : members.find((member) => String(member.botId) === String(botId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads cross-machine members for the selected group
  useEffect(() => {
    if (selectedGroupId === null) return;
    void useBotsStore.getState().loadGroupMembers(selectedGroupId);
  }, [selectedGroupId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls newer messages for the selected group thread while it stays open
  useEffect(() => {
    if (selectedGroupId === null || selectedThreadId === null) return;
    const timer = ownerWindow.setInterval(() => {
      void useBotsStore.getState().pollGroupMessages();
    }, 2500);
    return () => ownerWindow.clearInterval(timer);
  }, [selectedGroupId, selectedThreadId, ownerWindow]);

  const toggleMember = (botId: string) => {
    setMemberBotIds((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  };
  const createGroup = () => {
    const nextName = name.trim();
    if (nextName.length === 0 || memberBotIds.length === 0 || busy !== null) return;
    setBusy("group");
    setError(null);
    void useBotsStore
      .getState()
      .createGroup({
        name: nextName,
        memberBotIds: memberBotIds as ReadonlyArray<string>,
        ...(description.trim().length === 0 ? {} : { description: description.trim() }),
      })
      .then(async (result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setName("");
        setDescription("");
        setMemberBotIds([]);
        await useBotsStore.getState().selectGroup(result.value.id);
      })
      .finally(() => setBusy(null));
  };
  const newThread = () => {
    if (selectedGroup === null || busy !== null) return;
    setBusy("thread");
    setError(null);
    void useBotsStore
      .getState()
      .createGroupThread({
        groupId: selectedGroup.id,
        ...(threadTitle.trim().length === 0 ? {} : { title: threadTitle.trim() }),
      })
      .then(async (result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setThreadTitle("");
        await useBotsStore.getState().selectGroupThread(selectedGroup.id, result.value.id);
      })
      .finally(() => setBusy(null));
  };
  const sendMessage = () => {
    if (selectedGroup === null || selectedThreadId === null || draftScope === null || busy !== null)
      return;
    const text = messageText.trim();
    if (text.length === 0) return;
    setBusy("message");
    setError(null);
    void useBotsStore
      .getState()
      .sendGroupMessage({
        groupId: selectedGroup.id,
        threadId: selectedThreadId,
        text,
      })
      .then((result) => {
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        botGroupDrafts.clear(draftScope);
      })
      .finally(() => setBusy(null));
  };
  const stopRun = () => {
    if (selectedGroup === null || selectedThreadId === null || busy !== null) return;
    setBusy("stop");
    setError(null);
    void useBotsStore
      .getState()
      .stopGroupRun({ groupId: selectedGroup.id, threadId: selectedThreadId })
      .then((result) => {
        if (!result.ok) setError(result.error.message);
      })
      .finally(() => setBusy(null));
  };
  const loadOlder = () => {
    if (busy !== null) return;
    setBusy("older");
    void useBotsStore
      .getState()
      .loadOlderGroupMessages()
      .finally(() => setBusy(null));
  };
  const addMember = async () => {
    if (selectedGroup === null || busy !== null) return;
    const targetBotId =
      addBotId.length > 0
        ? addBotId
        : (controller.shell.bots[0]?.id ?? String(controller.selectedBotId ?? ""));
    if (targetBotId.length === 0) return;
    const bot = controller.shell.bots.find((entry) => String(entry.id) === targetBotId);
    const handle = addHandle.trim().length > 0 ? addHandle.trim() : (bot?.name ?? targetBotId);
    const machineId =
      addMachineId.length > 0
        ? addMachineId
        : String(controller.environmentId ?? machineItems[0]?.value ?? "");
    setBusy("member-add");
    setError(null);
    const result = await useBotsStore.getState().addGroupMember({
      groupId: selectedGroup.id,
      botId: targetBotId,
      handle,
      ...(machineId.length === 0 ? {} : { machineId }),
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setAddHandle("");
  };
  const removeMember = async (member: GroupMember) => {
    if (selectedGroup === null || busy !== null) return;
    setBusy(`member-remove:${member.botId}:${member.machineId}`);
    setError(null);
    const result = await useBotsStore.getState().removeGroupMember({
      groupId: selectedGroup.id,
      botId: String(member.botId),
      machineId: member.machineId,
    });
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };
  const appendMention = (member: GroupMember) => {
    const key = mentionKeyFor(member);
    if (!messageText.includes(key))
      setMessageText(messageText.length === 0 ? `${key} ` : `${messageText.trimEnd()} ${key} `);
  };
  const messages = controller.groupMessages;
  const addBotItems = controller.shell.bots.map((bot) => ({
    value: String(bot.id),
    label: bot.name,
  }));
  const machineItems = machines.map((machine) => ({
    value: String(machine.environmentId),
    label: machine.connected ? machine.label : `${machine.label} (${gt`offline`})`,
  }));

  return (
    <section
      data-testid="bot-groups-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <UsersIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Group chat`}</h2>
          <Badge size="sm" variant="secondary">
            {controller.groups.length}
          </Badge>
        </div>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={busy !== null}
          onClick={() => void useBotsStore.getState().loadGroups()}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      {error === null ? null : (
        <Alert variant="error" size="compact" data-testid="bot-group-error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-3">
        <span className="font-medium text-xs">{gt`New group`}</span>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            size="compact"
            value={name}
            disabled={busy !== null}
            placeholder={gt`Group name`}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <Input
            size="compact"
            value={description}
            disabled={busy !== null}
            placeholder={gt`Description (optional)`}
            onChange={(event) => setDescription(event.currentTarget.value)}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {controller.shell.bots.map((bot) => (
            <Button
              key={bot.id}
              size="micro"
              variant={memberBotIds.includes(bot.id) ? "default" : "outline"}
              aria-pressed={memberBotIds.includes(bot.id)}
              disabled={busy !== null}
              onClick={() => toggleMember(bot.id)}
            >
              {bot.name}
            </Button>
          ))}
        </div>
        <div>
          <Button
            size="sm"
            disabled={busy !== null || name.trim().length === 0 || memberBotIds.length === 0}
            onClick={createGroup}
          >
            {gt`Create group`}
          </Button>
        </div>
      </div>
      {controller.groups.length === 0 ? (
        <p className="text-muted-foreground text-sm">{gt`No groups yet.`}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {controller.groups.map((group) => (
            <li key={group.id}>
              <button
                type="button"
                data-testid={`bot-group-${group.id}`}
                aria-pressed={selectedGroupId === group.id}
                onClick={() => {
                  void useBotsStore.getState().selectGroup(group.id);
                  void useBotsStore.getState().loadGroupMembers(group.id);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs",
                  selectedGroupId === group.id
                    ? "border-foreground/25 bg-foreground/[0.05]"
                    : "border-border/80 hover:bg-accent/40",
                )}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
                <Badge size="sm" variant="outline">
                  {groupReplyModeLabel(gt, group, controller.shell.bots)}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selectedGroup === null ? null : (
        <div
          className="flex flex-col gap-3 rounded-lg border border-border/80 p-3"
          data-testid="bot-group-chat-panel"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium text-sm">
              {selectedGroup.name}
            </span>
            <div className="flex items-center">
              {members.map((member, index) => {
                const display = displayForMember(member);
                const bot = display.bot;
                return (
                  <span
                    key={`${member.botId}:${member.machineId}`}
                    aria-label={`${display.displayName} · ${display.machineLabel}`}
                    className={cn(
                      "relative flex size-8 items-center justify-center rounded-full border-2 border-card bg-muted",
                      index > 0 && "-ml-2",
                    )}
                  >
                    <BotMascot
                      botId={String(member.botId)}
                      name={display.displayName}
                      mascot={bot?.mascot ?? null}
                      status={bot?.status ?? "active"}
                      size={28}
                    />
                  </span>
                );
              })}
            </div>
            {members.map((member) => (
              <Badge
                key={`${member.botId}:${member.machineId}:machine`}
                size="sm"
                variant="outline"
              >
                {machineLabel(member.machineId)}
              </Badge>
            ))}
          </div>
          <details
            className="rounded-lg border border-border/70 px-3 py-2 text-xs"
            data-testid="bot-group-members"
          >
            <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground [&::-webkit-details-marker]:hidden">
              <span className="min-w-0 flex-1">{gt`Members (${members.length})`}</span>
              <ChevronDownIcon aria-hidden className="size-3.5" />
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              {members.length === 0 ? (
                <p className="text-muted-foreground text-2xs">{gt`No members loaded yet.`}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {members.map((member) => {
                    const display = displayForMember(member);
                    const bot = display.bot;
                    const removing = busy === `member-remove:${member.botId}:${member.machineId}`;
                    return (
                      <li
                        key={`${member.botId}:${member.machineId}`}
                        data-testid={`bot-group-member-${member.botId}-${member.machineId}`}
                        className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-2 py-1.5"
                      >
                        <BotMascot
                          botId={String(member.botId)}
                          name={display.displayName}
                          mascot={bot?.mascot ?? null}
                          size={24}
                        />
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {display.displayName}
                        </span>
                        <Badge size="sm" variant="outline">
                          {display.machineLabel}
                        </Badge>
                        <span className="text-muted-foreground font-mono text-2xs">
                          {mentionKeyFor(member)}
                        </span>
                        <Button
                          size="icon-micro"
                          variant="ghost-destructive"
                          disabled={busy !== null}
                          aria-label={gt`Remove ${{ name: display.displayName }}`}
                          data-testid={`bot-group-member-remove-${member.botId}`}
                          onClick={() => void removeMember(member)}
                        >
                          {removing ? <Spinner size="xs" /> : <XIcon />}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {addBotItems.length === 0 ? null : (
                  <Select
                    items={addBotItems}
                    value={addBotId.length > 0 ? addBotId : (addBotItems[0]?.value ?? "")}
                    onValueChange={(value) => typeof value === "string" && setAddBotId(value)}
                  >
                    <SelectTrigger size="sm" data-testid="bot-group-add-bot">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {addBotItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                )}
                {machineItems.length === 0 ? null : (
                  <Select
                    items={machineItems}
                    value={
                      addMachineId.length > 0
                        ? addMachineId
                        : String(controller.environmentId ?? machineItems[0]?.value ?? "")
                    }
                    onValueChange={(value) => typeof value === "string" && setAddMachineId(value)}
                  >
                    <SelectTrigger size="sm" data-testid="bot-group-add-machine">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {machineItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                )}
                <Input
                  size="compact"
                  value={addHandle}
                  disabled={busy !== null}
                  placeholder={gt`Handle (optional)`}
                  data-testid="bot-group-add-handle"
                  onChange={(event) => setAddHandle(event.currentTarget.value)}
                  className="w-32"
                />
                <Button
                  size="micro"
                  disabled={busy !== null || addBotItems.length === 0}
                  data-testid="bot-group-add-member"
                  onClick={() => void addMember()}
                >
                  <PlusIcon />
                  {gt`Add member`}
                </Button>
              </div>
            </div>
          </details>
          <div className="flex flex-wrap gap-2">
            <Input
              size="compact"
              value={threadTitle}
              disabled={busy !== null}
              placeholder={gt`Thread title (optional)`}
              onChange={(event) => setThreadTitle(event.currentTarget.value)}
            />
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={newThread}>
              {gt`New thread`}
            </Button>
          </div>
          {groupThreads.length === 0 ? (
            <p className="text-muted-foreground text-xs">{gt`No threads yet.`}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {groupThreads.map((thread) => (
                <Button
                  key={thread.id}
                  size="micro"
                  variant={selectedThreadId === thread.id ? "default" : "outline"}
                  onClick={() =>
                    void useBotsStore.getState().selectGroupThread(selectedGroup.id, thread.id)
                  }
                >
                  {thread.title}
                </Button>
              ))}
            </div>
          )}
          {controller.groupThreadsNextCursor !== null &&
          controller.groupThreadsGroupId === selectedGroup.id ? (
            <div>
              <Button
                size="micro"
                variant="ghost-muted"
                disabled={busy !== null}
                data-testid="bot-group-load-more-threads"
                onClick={() => {
                  const cursor = controller.groupThreadsNextCursor;
                  if (cursor === null) return;
                  void useBotsStore
                    .getState()
                    .loadGroupThreads(selectedGroup.id, { cursor, append: true });
                }}
              >
                {gt`Load more threads`}
              </Button>
            </div>
          ) : null}
          {selectedThreadId === null ? null : (
            <div className="flex flex-col gap-2">
              {controller.groupMessagesHasMoreOlder && messages.length > 0 ? (
                <div>
                  <Button
                    size="micro"
                    variant="ghost-muted"
                    disabled={busy !== null}
                    data-testid="bot-group-load-older-messages"
                    onClick={loadOlder}
                  >
                    <MessagesSquareIcon />
                    {gt`Load earlier`}
                  </Button>
                </div>
              ) : null}
              <ul
                data-testid="bot-group-messages"
                className="flex flex-col gap-2 rounded-md border border-border/60 p-2"
              >
                {messages.length === 0 ? (
                  <li className="text-muted-foreground text-xs">{gt`No messages yet.`}</li>
                ) : (
                  messages.map((message) => {
                    const member =
                      message.senderBotId === null
                        ? undefined
                        : memberForBotId(message.senderBotId);
                    const memberDisplay = member === undefined ? null : displayForMember(member);
                    const bot =
                      memberDisplay?.bot ??
                      (member !== undefined || message.senderBotId === null
                        ? null
                        : (controller.shell.bots.find(
                            (entry) => String(entry.id) === String(message.senderBotId),
                          ) ?? null));
                    const senderLabel = memberDisplay?.displayName ?? bot?.name ?? gt`Bot`;
                    return (
                      <li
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
                            name={senderLabel}
                            mascot={bot?.mascot ?? null}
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
                          <span className="whitespace-pre-wrap text-muted-foreground">
                            {renderMentionText(message.text, members)}
                          </span>
                        </div>
                      </li>
                    );
                  })
                )}
              </ul>
              {members.length === 0 ? null : (
                <div className="flex flex-wrap gap-1">
                  {members.map((member) => {
                    const display = displayForMember(member);
                    return (
                      <Button
                        key={`${member.botId}:${member.machineId}:mention`}
                        size="micro"
                        variant="outline"
                        title={mentionKeyFor(member)}
                        onClick={() => appendMention(member)}
                      >
                        {botGroupMemberMentionLabel(display, member)}
                      </Button>
                    );
                  })}
                </div>
              )}
              <Textarea
                rows={2}
                value={messageText}
                disabled={busy !== null}
                placeholder={gt`Message text (use @ to mention a member)`}
                onChange={(event) => setMessageText(event.currentTarget.value)}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={busy !== null || messageText.trim().length === 0}
                  onClick={sendMessage}
                >
                  <SendIcon />
                  {gt`Send message`}
                </Button>
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={stopRun}>
                  {gt`Stop run`}
                </Button>
                <span className="text-muted-foreground text-2xs">
                  {gt`You speak as yourself; @mentions wake listed members.`}
                </span>
              </div>
            </div>
          )}
          {controller.groupRunStop !== null &&
          controller.groupRunStop.groupId === selectedGroup.id ? (
            <p className="text-muted-foreground text-2xs">
              {gt`Stopped ${{ count: controller.groupRunStop.cancelledTurns }} active turns.`}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

export const GroupsPanel = BotGroupChatPanel;
