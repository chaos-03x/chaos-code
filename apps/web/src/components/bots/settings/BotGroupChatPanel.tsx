import { useGT } from "gt-react";
import { ChevronRightIcon, MessagesSquareIcon, UsersIcon } from "lucide-react";
import { useEffect } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { openBotGroup } from "../groups/botGroupNavigation";
import { useBotsStore, type BotsControllerState } from "../useBotsController";

function groupReplyModeLabel(
  gt: ReturnType<typeof useGT>,
  group: BotsControllerState["groups"][number],
  bots: BotsControllerState["shell"]["bots"],
): string {
  const replyMode = group.replyMode;
  if (replyMode.kind === "mentions") return gt`Mentions only`;
  if (replyMode.kind === "all") return gt`Everyone`;
  const bot = bots.find((candidate) => candidate.id === replyMode.botId);
  return bot === undefined ? gt`One Bot` : gt`Only ${{ name: bot.name }}`;
}

/** Legacy settings/right-panel gateway that opens the shared Group chats destination. */
export function BotGroupChatPanel({ controller }: { readonly controller: BotsControllerState }) {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted group chats for the legacy settings gateway
  useEffect(() => {
    void useBotsStore.getState().loadGroups();
  }, []);
  const environmentId = controller.environmentId === null ? null : String(controller.environmentId);
  return (
    <section
      data-testid="bot-groups-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <UsersIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`Group chats`}</h2>
        <Badge size="sm" variant="secondary">
          {controller.groups.length}
        </Badge>
      </div>
      <p className="text-muted-foreground text-xs">
        {gt`Group chats and topics have their own sidebar view. Open a room to chat and manage its members from the room header.`}
      </p>
      <div>
        <Button
          size="sm"
          data-testid="bot-groups-open"
          disabled={environmentId === null}
          onClick={() => {
            openBotGroup({ environmentId });
          }}
        >
          <MessagesSquareIcon aria-hidden />
          {gt`Open group chats`}
        </Button>
      </div>
      {controller.groups.length === 0 ? (
        <p className="text-muted-foreground text-xs">{gt`No group chats in this environment yet.`}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {controller.groups.map((group) => (
            <li key={group.id}>
              <button
                type="button"
                data-testid={`bot-group-${group.id}`}
                onClick={() => openBotGroup({ environmentId, groupId: group.id })}
                className="flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border/80 px-3 py-2 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="min-w-0 flex-1 truncate font-medium text-xs" dir="auto">
                  {group.name}
                </span>
                <Badge size="sm" variant="outline">
                  {groupReplyModeLabel(gt, group, controller.shell.bots)}
                </Badge>
                <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export const GroupsPanel = BotGroupChatPanel;
