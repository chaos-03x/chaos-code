import {
  botGroupMemberDisplay,
  botGroupMemberMentionKey,
  botGroupNamedBotMemberInput,
  type BotGroupNamedBot,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { CircleAlertIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { ScrollArea } from "../../ui/scroll-area";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../../ui/sheet";
import { Spinner } from "../../ui/spinner";
import type { BotGroupAccessibleBot } from "./useBotGroupDirectory";
import type { BotGroupWorkspace } from "./useBotGroupWorkspace";
import {
  BotGroupAdvancedMemberForm,
  BotGroupBotPicker,
  BotGroupMemberRow,
} from "./BotGroupMemberPicker";

export function BotGroupManageSheet(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly workspace: BotGroupWorkspace;
  readonly accessibleBots: ReadonlyArray<BotGroupAccessibleBot>;
  readonly machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connected: boolean;
  }>;
  readonly onSelectTopic: (threadId: string) => void;
}) {
  const gt = useGT();
  const workspace = props.workspace;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedAddKey, setSelectedAddKey] = useState<string | null>(null);
  const [topicTitle, setTopicTitle] = useState("");
  const [topicError, setTopicError] = useState<string | null>(null);
  const activeMembers = workspace.members.filter((member) => member.active);
  const displayForMember = (member: BotGroupWorkspace["members"][number]) => {
    const display = botGroupMemberDisplay({
      member,
      bots: props.accessibleBots.map((bot) => ({ id: bot.botId, name: bot.name })),
      machines: props.machines.map((machine) => ({
        environmentId: String(machine.environmentId),
        label: machine.label,
      })),
      currentEnvironmentId: workspace.environmentKey,
      fallbackBotLabel: gt`Bot`,
      fallbackMachineLabel: gt`Unknown machine`,
      localMachineLabel: gt`This machine`,
    });
    const memberBot = props.accessibleBots.find((bot) => {
      if (bot.botId !== member.botId) return false;
      if (member.machineId === "local" || member.machineId === workspace.environmentKey) {
        return bot.environmentId === workspace.environmentKey;
      }
      return bot.environmentId === member.machineId;
    });
    return { display, mascot: memberBot?.mascot ?? null };
  };

  const addNamedMember = async () => {
    if (busy !== null || selectedAddKey === null || workspace.groupId === null) return;
    const bot = props.accessibleBots.find((candidate) => candidate.key === selectedAddKey);
    if (bot === undefined) return;
    const namedBot: BotGroupNamedBot = {
      environmentId: bot.environmentId,
      botId: bot.botId,
      name: bot.name,
    };
    const memberInput = botGroupNamedBotMemberInput({
      hostEnvironmentId: workspace.environmentKey,
      bot: namedBot,
    });
    if (memberInput === null) return;
    setBusy("member-add");
    setError(null);
    const result = await workspace.addGroupMember(memberInput);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setSelectedAddKey(null);
  };

  const removeMember = async (member: BotGroupWorkspace["members"][number]) => {
    if (busy !== null) return;
    setBusy(`member-remove:${member.botId}:${member.machineId}`);
    setError(null);
    const result = await workspace.removeGroupMember({
      botId: member.botId,
      machineId: member.machineId,
    });
    setBusy(null);
    if (result === null) return;
    if (!result.ok) setError(result.error.message);
  };

  const createTopic = async () => {
    if (busy !== null) return;
    setBusy("topic");
    setTopicError(null);
    const title = topicTitle.trim();
    const resolvedTitle = title.length === 0 ? gt`General` : title;
    const result = await workspace.createGroupThread(resolvedTitle);
    setBusy(null);
    if (result === null) {
      setTopicError(gt`Could not create the topic.`);
      return;
    }
    if (!result.ok) {
      setTopicError(result.error.message);
      return;
    }
    setTopicTitle("");
    props.onSelectTopic(result.value.thread.id);
  };

  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <SheetPopup
        side="right"
        variant="inset"
        className="w-full max-w-md"
        data-testid="bot-group-manage-sheet"
      >
        <SheetHeader>
          <SheetTitle>{gt`Manage room`}</SheetTitle>
          <SheetDescription>
            {gt`Manage members and topics for this group chat. Changes save to this environment.`}
          </SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-5 px-4 pb-6 sm:px-6">
            <section className="flex flex-col gap-2" data-testid="bot-group-members">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-medium text-xs">
                  {gt`Members (${{ count: String(activeMembers.length) }})`}
                </h3>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={workspace.membersLoading || busy !== null}
                  onClick={workspace.refresh}
                >
                  {workspace.membersLoading ? <Spinner size="xs" tone="muted" /> : null}
                  {gt`Refresh`}
                </Button>
              </div>
              {workspace.membersLoading && workspace.members.length === 0 ? (
                <div className="flex items-center justify-center py-3">
                  <Spinner size="sm" tone="muted" />
                </div>
              ) : workspace.members.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`No members yet.`}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {workspace.members.map((member) => {
                    const { display, mascot } = displayForMember(member);
                    const memberKey = `${member.groupId}:${member.botId}:${member.machineId}`;
                    return (
                      <BotGroupMemberRow
                        key={memberKey}
                        botId={String(member.botId)}
                        machineLabel={display.machineLabel}
                        displayName={display.displayName}
                        mentionLabel={botGroupMemberMentionKey(member)}
                        active={member.active}
                        mascot={mascot}
                        removing={busy === `member-remove:${member.botId}:${member.machineId}`}
                        disabled={busy !== null}
                        onRemove={() => void removeMember(member)}
                      />
                    );
                  })}
                </ul>
              )}
              {workspace.membersError !== null ? (
                <Alert variant="error" size="compact" data-testid="bot-group-members-error">
                  <CircleAlertIcon aria-hidden />
                  <AlertDescription>{workspace.membersError}</AlertDescription>
                </Alert>
              ) : null}
              {error !== null ? (
                <Alert variant="error" size="compact" data-testid="bot-group-manage-error">
                  <CircleAlertIcon aria-hidden />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="font-medium text-xs">{gt`Add a Bot from your environments`}</h3>
              <BotGroupBotPicker
                bots={props.accessibleBots}
                selectedKeys={selectedAddKey === null ? [] : [selectedAddKey]}
                onToggle={(bot) =>
                  setSelectedAddKey((current) => (current === bot.key ? null : bot.key))
                }
                disabled={busy !== null}
                emptyMessage={gt`No Bots are available to invite yet.`}
              />
              <div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busy !== null || selectedAddKey === null}
                  data-testid="bot-group-add-member"
                  onClick={() => void addNamedMember()}
                >
                  {busy === "member-add" ? (
                    <Spinner size="xs" tone="muted" />
                  ) : (
                    <PlusIcon aria-hidden />
                  )}
                  {gt`Add member`}
                </Button>
              </div>
              <BotGroupAdvancedMemberForm
                disabled={busy !== null}
                busy={busy === "member-add"}
                onAdd={async (input) => {
                  setBusy("member-add");
                  setError(null);
                  const result = await workspace.addGroupMember(input);
                  setBusy(null);
                  if (result === null)
                    return { ok: false, message: gt`Could not add this member.` };
                  if (!result.ok) return { ok: false, message: result.error.message };
                  return { ok: true };
                }}
              />
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="font-medium text-xs">{gt`Topics`}</h3>
              {workspace.threads.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`No topics yet.`}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {workspace.threads.map((thread) => (
                    <Button
                      key={thread.id}
                      type="button"
                      size="xs-pill"
                      variant={thread.id === workspace.activeThreadId ? "default" : "outline"}
                      className="max-w-full"
                      onClick={() => props.onSelectTopic(thread.id)}
                    >
                      <span className="block truncate">{thread.title}</span>
                    </Button>
                  ))}
                </div>
              )}
              <div className="flex flex-col gap-1.5">
                <Input
                  size="compact"
                  value={topicTitle}
                  placeholder={gt`New topic title`}
                  aria-label={gt`New topic title`}
                  data-testid="bot-group-new-topic-title"
                  onChange={(event) => setTopicTitle(event.currentTarget.value)}
                />
                <div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy !== null}
                    data-testid="bot-group-create-topic"
                    onClick={() => void createTopic()}
                  >
                    {busy === "topic" ? (
                      <Spinner size="xs" tone="muted" />
                    ) : (
                      <PlusIcon aria-hidden />
                    )}
                    {gt`Create topic`}
                  </Button>
                </div>
              </div>
              {topicError !== null ? (
                <Alert variant="error" size="compact" data-testid="bot-group-topic-error">
                  <CircleAlertIcon aria-hidden />
                  <AlertDescription>{topicError}</AlertDescription>
                </Alert>
              ) : null}
            </section>
          </div>
        </ScrollArea>
      </SheetPopup>
    </Sheet>
  );
}
