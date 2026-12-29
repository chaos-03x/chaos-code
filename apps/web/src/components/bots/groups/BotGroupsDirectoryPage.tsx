import {
  botGroupNamedBotMembers,
  newBotGroupCreationId,
  resolveBotGroupInitialThread,
  type BotGroupNamedBot,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  MessagesSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { Alert, AlertAction, AlertDescription } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { ScrollArea } from "../../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SidebarInset } from "../../ui/sidebar";
import { Spinner } from "../../ui/spinner";
import { BotMascot } from "../BotMascot";
import { useBotsSelector, useBotsStore } from "../useBotsController";
import type { BotGroupRouteSearch } from "./botGroupNavigation";
import { BotGroupBotPicker } from "./BotGroupMemberPicker";
import { useBotGroupDirectory } from "./useBotGroupDirectory";

function replyModeLabel(
  gt: ReturnType<typeof useGT>,
  group: ReturnType<typeof useBotGroupDirectory>["rooms"][number]["group"],
  bots: ReturnType<typeof useBotGroupDirectory>["accessibleBots"],
): string {
  const replyMode = group.replyMode;
  if (replyMode.kind === "mentions") return gt`Mentions only`;
  if (replyMode.kind === "all") return gt`Everyone`;
  const bot = bots.find((candidate) => candidate.botId === replyMode.botId);
  return bot === undefined ? gt`One Bot` : gt`Only ${{ name: bot.name }}`;
}

function NewGroupChatForm(props: {
  readonly directory: ReturnType<typeof useBotGroupDirectory>;
  readonly defaultEnvironmentId: EnvironmentId | null;
  readonly onCancel: () => void;
  readonly onOpenRoom: (target: {
    readonly environmentId: string;
    readonly groupId: string;
    readonly topicId?: string;
  }) => void;
}) {
  const gt = useGT();
  const directory = props.directory;
  const machines = directory.machines;
  const [name, setName] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<ReadonlyArray<string>>([]);
  const [hostChoice, setHostChoice] = useState<string | null>(null);
  const [creationId] = useState(() => newBotGroupCreationId());
  const [createdGroup, setCreatedGroup] = useState<{
    readonly environmentId: string;
    readonly groupId: string;
    readonly name: string;
  } | null>(null);
  const [busy, setBusy] = useState<"group" | "topic" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [topicError, setTopicError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [referenceBotId, setReferenceBotId] = useState("");
  const [referenceMachineId, setReferenceMachineId] = useState("");
  const [referenceHandle, setReferenceHandle] = useState("");
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [referenceMembers, setReferenceMembers] = useState<
    ReadonlyArray<{
      readonly botId: string;
      readonly machineId?: string;
      readonly handle?: string;
    }>
  >([]);

  const defaultHost =
    props.defaultEnvironmentId !== null &&
    machines.some((machine) => String(machine.environmentId) === String(props.defaultEnvironmentId))
      ? String(props.defaultEnvironmentId)
      : (() => {
          const connected = machines.find((machine) => machine.connected);
          const first = connected ?? machines[0];
          return first === undefined ? null : String(first.environmentId);
        })();
  const effectiveHostId =
    hostChoice !== null && machines.some((machine) => String(machine.environmentId) === hostChoice)
      ? hostChoice
      : defaultHost;
  const effectiveHost = machines.find(
    (machine) => String(machine.environmentId) === effectiveHostId,
  );
  const selectedBots = directory.accessibleBots.filter((bot) => selectedKeys.includes(bot.key));
  const locked = createdGroup !== null || busy !== null;
  const machineItems = machines.map((machine) => ({
    value: String(machine.environmentId),
    label: machine.connected ? machine.label : gt`${{ name: machine.label }} (offline)`,
  }));

  const startGeneralTopic = async (created: {
    readonly environmentId: string;
    readonly groupId: string;
  }) => {
    setBusy("topic");
    setTopicError(null);
    setError(null);
    const result = await directory.createGroupThread(
      created.environmentId as EnvironmentId,
      created.groupId,
      gt`General`,
    );
    setBusy(null);
    if (result === null) {
      setTopicError(gt`The General topic could not be started.`);
      return;
    }
    if (!result.ok) {
      setTopicError(result.error.message);
      return;
    }
    directory.refresh();
    props.onOpenRoom({
      environmentId: created.environmentId,
      groupId: created.groupId,
      topicId: result.value.thread.id,
    });
  };

  const submit = async () => {
    if (busy !== null) return;
    if (createdGroup !== null) {
      await startGeneralTopic(createdGroup);
      return;
    }
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setError(gt`Enter a group chat name.`);
      return;
    }
    if (effectiveHost === undefined) {
      setError(gt`Choose an environment to host this group chat.`);
      return;
    }
    if (!effectiveHost.connected) {
      setError(gt`That machine is offline. Choose a connected machine.`);
      return;
    }
    const namedBots: ReadonlyArray<BotGroupNamedBot> = selectedBots.map((bot) => ({
      environmentId: bot.environmentId,
      botId: bot.botId,
      name: bot.name,
    }));
    const namedMembers = botGroupNamedBotMembers({
      hostEnvironmentId: String(effectiveHost.environmentId),
      bots: namedBots,
    });
    const members = [
      ...namedMembers,
      ...referenceMembers.filter(
        (reference) =>
          !namedMembers.some(
            (member) =>
              member.botId === reference.botId &&
              member.machineId === (reference.machineId ?? "local"),
          ),
      ),
    ];
    if (members.length === 0) {
      setError(gt`Choose at least one Bot to invite.`);
      return;
    }
    setBusy("group");
    setError(null);
    setTopicError(null);
    const generalTitle = gt`General`;
    const result = await directory.createGroup(effectiveHost.environmentId, {
      id: creationId,
      name: trimmedName,
      members,
      initialTopicTitle: generalTitle,
    });
    if (result === null) {
      setBusy(null);
      setError(gt`Could not create the group chat.`);
      return;
    }
    if (!result.ok) {
      setBusy(null);
      setError(result.error.message);
      return;
    }
    const created = {
      environmentId: String(effectiveHost.environmentId),
      groupId: result.value.group.id,
      name: result.value.group.name,
    };
    setCreatedGroup(created);
    setBusy("topic");
    const resolved = await resolveBotGroupInitialThread({
      created: result.value,
      createThread: (groupId) =>
        directory.createGroupThread(effectiveHost.environmentId, groupId, generalTitle),
    });
    setBusy(null);
    if (!resolved.ok) {
      setTopicError(
        resolved.error === null
          ? gt`The General topic could not be started.`
          : resolved.error.message,
      );
      return;
    }
    directory.refresh();
    props.onOpenRoom({
      environmentId: created.environmentId,
      groupId: created.groupId,
      topicId: resolved.thread.id,
    });
  };

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      data-testid="bot-group-new-room-form"
    >
      <div className="flex flex-col gap-0.5">
        <h2 className="font-medium text-sm">{gt`New group chat`}</h2>
        <p className="text-muted-foreground text-xs">
          {gt`Name the group chat, choose its host and invite named Bots from your environments.`}
        </p>
      </div>
      {machines.length > 1 ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-2xs text-muted-foreground">{gt`Room host`}</span>
          <Select
            items={machineItems}
            value={effectiveHostId}
            onValueChange={(value) => {
              if (typeof value === "string") setHostChoice(value);
            }}
          >
            <SelectTrigger
              size="sm"
              disabled={locked}
              data-testid="bot-group-room-host"
              aria-label={gt`Room host`}
            >
              <SelectValue placeholder={gt`Choose a machine`} />
            </SelectTrigger>
            <SelectPopup>
              {machines.map((machine) => (
                <SelectItem
                  key={machine.environmentId}
                  value={String(machine.environmentId)}
                  disabled={!machine.connected}
                >
                  {machine.label}
                  {machine.connected ? "" : ` (${gt`offline`})`}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : effectiveHost === undefined ? null : (
        <Badge size="sm" variant="outline">
          {gt`Host: ${{ machine: effectiveHost.label }}`}
        </Badge>
      )}
      <Input
        size="compact"
        value={name}
        disabled={locked}
        placeholder={gt`Group chat name`}
        aria-label={gt`Group chat name`}
        data-testid="bot-group-name-input"
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <div className="flex flex-col gap-1">
        <span className="font-medium text-xs">{gt`Choose Bots to invite`}</span>
        <span className="text-muted-foreground text-2xs">
          {gt`Each Bot shows the machine it runs on.`}
        </span>
      </div>
      <BotGroupBotPicker
        bots={directory.accessibleBots}
        selectedKeys={selectedKeys}
        onToggle={(bot) => {
          setSelectedKeys((current) =>
            current.includes(bot.key)
              ? current.filter((key) => key !== bot.key)
              : [...current, bot.key],
          );
        }}
        disabled={locked}
        emptyMessage={gt`No Bots are available to invite yet.`}
      />
      <div
        className="flex flex-col gap-2 rounded-lg border border-border/70 p-3"
        data-testid="bot-group-advanced-ref"
      >
        <Button
          type="button"
          size="xs-multiline"
          variant="ghost-muted"
          aria-expanded={advancedOpen}
          data-testid="bot-group-advanced-ref-toggle"
          onClick={() => setAdvancedOpen((value) => !value)}
        >
          {gt`Advanced: cross-machine reference`}
        </Button>
        {advancedOpen ? (
          <div className="flex flex-col gap-2">
            <p className="text-muted-foreground text-2xs">
              {gt`Invite a Bot by reference when it is not listed above.`}
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              <Input
                size="compact"
                value={referenceBotId}
                disabled={locked}
                placeholder={gt`Bot ID`}
                aria-label={gt`Reference Bot ID`}
                data-testid="bot-group-ref-bot-id"
                onChange={(event) => setReferenceBotId(event.currentTarget.value)}
              />
              <Input
                size="compact"
                value={referenceMachineId}
                disabled={locked}
                placeholder={gt`Machine ID (optional)`}
                aria-label={gt`Reference machine ID`}
                data-testid="bot-group-ref-machine-id"
                onChange={(event) => setReferenceMachineId(event.currentTarget.value)}
              />
              <Input
                size="compact"
                value={referenceHandle}
                disabled={locked}
                placeholder={gt`Handle (optional)`}
                aria-label={gt`Reference handle`}
                data-testid="bot-group-ref-handle"
                onChange={(event) => setReferenceHandle(event.currentTarget.value)}
              />
            </div>
            <div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={locked}
                data-testid="bot-group-ref-add"
                onClick={() => {
                  const botId = referenceBotId.trim();
                  const machineId = referenceMachineId.trim();
                  const handle = referenceHandle.trim();
                  if (botId.length === 0) {
                    setReferenceError(gt`Enter a Bot ID or choose a named Bot above.`);
                    return;
                  }
                  if (
                    referenceMembers.some(
                      (member) =>
                        member.botId === botId &&
                        (member.machineId ?? "local") ===
                          (machineId.length === 0 ? "local" : machineId),
                    )
                  ) {
                    setReferenceError(gt`That Bot reference is already included.`);
                    return;
                  }
                  setReferenceError(null);
                  setReferenceMembers((current) => [
                    ...current,
                    {
                      botId,
                      ...(machineId.length === 0 ? {} : { machineId }),
                      ...(handle.length === 0 ? {} : { handle }),
                    },
                  ]);
                  setReferenceBotId("");
                  setReferenceMachineId("");
                  setReferenceHandle("");
                }}
              >
                <PlusIcon aria-hidden />
                {gt`Add reference`}
              </Button>
            </div>
            {referenceMembers.length === 0 ? null : (
              <ul className="flex flex-wrap gap-1.5">
                {referenceMembers.map((reference) => (
                  <li
                    key={`${reference.botId}:${reference.machineId ?? "local"}`}
                    className="flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                  >
                    <span className="min-w-0 break-all font-mono text-2xs">
                      {reference.handle ?? reference.botId}
                      {reference.machineId === undefined ? "" : ` @ ${reference.machineId}`}
                    </span>
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost-destructive"
                      disabled={locked}
                      aria-label={gt`Remove reference ${{ name: reference.handle ?? reference.botId }}`}
                      onClick={() =>
                        setReferenceMembers((current) =>
                          current.filter(
                            (member) =>
                              !(
                                member.botId === reference.botId &&
                                member.machineId === reference.machineId
                              ),
                          ),
                        )
                      }
                    >
                      <XIcon aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {referenceError === null ? null : (
              <Alert variant="error" size="compact">
                <CircleAlertIcon aria-hidden />
                <AlertDescription>{referenceError}</AlertDescription>
              </Alert>
            )}
          </div>
        ) : null}
      </div>
      {error !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-group-new-room-error">
          <CircleAlertIcon aria-hidden />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {createdGroup !== null && topicError !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-group-topic-error">
          <CircleAlertIcon aria-hidden />
          <AlertDescription>
            {gt`${{ name: createdGroup.name }} was created, but the General topic could not start: ${{ message: topicError }}`}
          </AlertDescription>
          <AlertAction>
            <Button
              size="micro"
              variant="outline"
              disabled={busy !== null}
              data-testid="bot-group-retry-topic"
              onClick={() => void startGeneralTopic(createdGroup)}
            >
              {busy === "topic" ? <Spinner size="xs" tone="muted" /> : null}
              {gt`Start topic`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {createdGroup !== null ? (
        <p className="text-muted-foreground text-2xs">
          {gt`The group chat already exists. Retrying starts only its General topic.`}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={
            busy !== null ||
            (createdGroup === null && (name.trim().length === 0 || selectedKeys.length === 0))
          }
          data-testid="bot-group-create-submit"
          onClick={() => void submit()}
        >
          {busy !== null ? <Spinner size="xs" /> : <PlusIcon aria-hidden />}
          {createdGroup !== null
            ? busy === "topic"
              ? gt`Starting topic…`
              : gt`Start topic`
            : busy === "group"
              ? gt`Creating…`
              : gt`Create group chat`}
        </Button>
        <Button size="sm" variant="ghost-muted" disabled={busy !== null} onClick={props.onCancel}>
          {gt`Cancel`}
        </Button>
      </div>
    </section>
  );
}

export function BotGroupsDirectoryPage(props: {
  readonly initiallyCreate?: boolean | undefined;
  readonly onOpenRoom: (target: {
    readonly environmentId: string;
    readonly groupId: string;
    readonly topicId?: string;
  }) => void;
  readonly onSearchChange?: (search: BotGroupRouteSearch) => void;
}) {
  const gt = useGT();
  const directory = useBotGroupDirectory();
  const activeEnvironmentId = useBotsSelector((state) => state.controller.environmentId);
  const [createOpen, setCreateOpen] = useState(props.initiallyCreate === true);
  const [syncedInitialCreate, setSyncedInitialCreate] = useState(props.initiallyCreate === true);
  if (syncedInitialCreate !== (props.initiallyCreate === true)) {
    setSyncedInitialCreate(props.initiallyCreate === true);
    if (props.initiallyCreate === true) setCreateOpen(true);
  }
  const showCreate = createOpen || props.initiallyCreate === true;
  const areaProps = workspaceAreaProps("bot", 1, gt`Group chats`);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads accessible Bots when the group chat view opens without the Bot sidebar
  useEffect(() => {
    void useBotsStore.getState().loadAggregatedBots();
  }, []);

  const openCreate = () => {
    setCreateOpen(true);
    props.onSearchChange?.({ create: true });
  };
  const closeCreate = () => {
    setCreateOpen(false);
    props.onSearchChange?.({});
  };

  return (
    <SidebarInset
      {...areaProps}
      data-testid="bot-groups-page"
      role="main"
      className="h-svh min-h-0 overflow-hidden md:h-dvh"
    >
      <WorkspacePageHeader electron={isElectron} className="gap-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="truncate font-semibold text-sm">{gt`Group chats`}</h1>
          <span className="truncate text-muted-foreground text-xs">
            {gt`Rooms and topics across your environments`}
          </span>
        </div>
        <Button
          size="sm"
          aria-label={gt`New group chat`}
          title={gt`New group chat`}
          data-testid="bot-groups-new"
          onClick={openCreate}
        >
          <PlusIcon aria-hidden />
          <span className="max-sm:hidden">{gt`New group chat`}</span>
        </Button>
      </WorkspacePageHeader>
      <ScrollArea className="min-h-0 flex-1" hideScrollbars={false}>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-4">
          {showCreate ? (
            <NewGroupChatForm
              directory={directory}
              defaultEnvironmentId={activeEnvironmentId}
              onCancel={() => {
                directory.refresh();
                closeCreate();
              }}
              onOpenRoom={(target) => {
                setCreateOpen(false);
                props.onOpenRoom(target);
              }}
            />
          ) : null}
          {directory.rooms.length === 0 &&
          !directory.loading &&
          !directory.hasErrors &&
          directory.machines.length > 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-border border-dashed px-6 py-10 text-center">
              <MessagesSquareIcon aria-hidden className="size-6 text-muted-foreground" />
              <h2 className="font-medium text-sm">{gt`No group chats yet`}</h2>
              <p className="max-w-sm text-muted-foreground text-xs">
                {gt`Create a group chat with a few Bots, then start a topic to get going.`}
              </p>
            </div>
          ) : null}
          {directory.machines.length === 0 ? (
            <Alert variant="warning" size="compact">
              <CircleAlertIcon aria-hidden />
              <AlertDescription>
                {gt`Connect an environment with Bots to use group chats.`}
              </AlertDescription>
            </Alert>
          ) : null}
          {directory.machines.map((machine) => {
            const environmentKey = String(machine.environmentId);
            const rooms = directory.rooms.filter(
              (room) => String(room.environmentId) === environmentKey,
            );
            const loading = directory.loadingByEnvironment[environmentKey] === true;
            const error = directory.errorsByEnvironment[environmentKey] ?? null;
            if (rooms.length === 0 && error === null && !loading) return null;
            return (
              <section key={environmentKey} className="flex flex-col gap-2">
                <div className="flex items-center gap-2 px-1">
                  <span className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
                    {machine.label}
                  </span>
                  {machine.connected ? null : (
                    <Badge size="sm" variant="secondary">
                      {gt`Offline`}
                    </Badge>
                  )}
                </div>
                {loading && rooms.length === 0 ? (
                  <div className="flex items-center justify-center py-4">
                    <Spinner size="sm" tone="muted" />
                  </div>
                ) : null}
                {error !== null ? (
                  <Alert variant="error" size="compact" data-testid="bot-group-directory-error">
                    <CircleAlertIcon aria-hidden />
                    <AlertDescription>{error}</AlertDescription>
                    <AlertAction>
                      <Button size="micro" variant="ghost-muted" onClick={directory.refresh}>
                        <RefreshCwIcon aria-hidden />
                        {gt`Retry`}
                      </Button>
                    </AlertAction>
                  </Alert>
                ) : null}
                {rooms.length === 0 ? null : (
                  <ul className="flex flex-col gap-1.5">
                    {rooms.map(({ group }) => {
                      const members = group.members?.slice(0, 3) ?? [];
                      return (
                        <li key={`${environmentKey}:${group.id}`}>
                          <button
                            type="button"
                            data-testid={`bot-group-room-${group.id}`}
                            aria-label={gt`Open group chat ${{ name: group.name }}`}
                            onClick={() =>
                              props.onOpenRoom({
                                environmentId: environmentKey,
                                groupId: group.id,
                              })
                            }
                            className="flex min-h-14 w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            {members.length > 0 ? (
                              <span className="flex shrink-0 items-center">
                                {members.map((member, index) => {
                                  const bot = directory.accessibleBots.find(
                                    (candidate) =>
                                      candidate.botId === member.botId &&
                                      (member.machineId === "local" ||
                                      member.machineId === environmentKey
                                        ? candidate.environmentId === environmentKey
                                        : candidate.environmentId === member.machineId),
                                  );
                                  return (
                                    <span
                                      key={`${member.botId}:${member.machineId}`}
                                      className={
                                        index === 0
                                          ? "flex size-7 items-center justify-center rounded-full border-2 border-card bg-muted"
                                          : "-ml-2 flex size-7 items-center justify-center rounded-full border-2 border-card bg-muted"
                                      }
                                    >
                                      <BotMascot
                                        botId={String(member.botId)}
                                        name={bot?.name ?? member.handle}
                                        mascot={bot?.mascot ?? null}
                                        status={bot?.status ?? "active"}
                                        size={24}
                                      />
                                    </span>
                                  );
                                })}
                              </span>
                            ) : (
                              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted/60 text-muted-foreground">
                                <UsersIcon aria-hidden className="size-4" />
                              </span>
                            )}
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span
                                className="truncate font-medium text-foreground text-sm"
                                dir="auto"
                              >
                                {group.name}
                              </span>
                              <span className="truncate text-muted-foreground text-xs">
                                {replyModeLabel(gt, group, directory.accessibleBots)}
                                {" · "}
                                {gt`${{ count: String(group.members?.length ?? group.memberBotIds?.length ?? 0) }} members`}
                              </span>
                            </span>
                            <ChevronRightIcon
                              aria-hidden
                              className="size-4 shrink-0 text-muted-foreground/60"
                            />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
          {directory.loading && directory.rooms.length === 0 && !directory.hasErrors ? (
            <div className="flex items-center justify-center gap-2 py-6 text-muted-foreground text-sm">
              <Spinner size="sm" />
              <span>{gt`Loading group chats…`}</span>
            </div>
          ) : null}
        </div>
      </ScrollArea>
    </SidebarInset>
  );
}
