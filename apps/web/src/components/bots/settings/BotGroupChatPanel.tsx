import { useGT } from "gt-react";
import { ChevronRightIcon, CircleAlertIcon, MessagesSquareIcon, RefreshCwIcon } from "lucide-react";
import { useEffect } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../ui/empty";
import {
  BotPanelList,
  BotPanelRow,
  BotPanelSection,
  BotStatusDotText,
} from "../botPanelPrimitives";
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
    <BotPanelSection
      data-testid="bot-groups-panel"
      title={gt`Group chats`}
      actions={<BotStatusDotText tone="muted">{controller.groups.length}</BotStatusDotText>}
      className="flex flex-col gap-2 px-2.5 pb-2"
    >
      <p className="text-muted-foreground text-2xs">{gt`Manage separately`}</p>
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
      {controller.groupsError !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-groups-error">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{gt`Could not load group chats`}</AlertTitle>
          <AlertDescription>{controller.groupsError}</AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={() => void useBotsStore.getState().loadGroups()}
            >
              <RefreshCwIcon aria-hidden />
              {gt`Retry`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {controller.groups.length === 0 && controller.groupsError === null ? (
        <Empty size="compact" className="min-h-0">
          <EmptyHeader>
            <EmptyTitle>{gt`No group chats`}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : controller.groups.length > 0 ? (
        <BotPanelList>
          {controller.groups.map((group) => (
            <BotPanelRow
              key={group.id}
              data-testid={`bot-group-${group.id}`}
              onClick={() => openBotGroup({ environmentId, groupId: group.id })}
            >
              <span className="min-w-0 flex-1 truncate font-medium text-xs" dir="auto">
                {group.name}
              </span>
              <BotStatusDotText tone="muted" className="shrink-0">
                {groupReplyModeLabel(gt, group, controller.shell.bots)}
              </BotStatusDotText>
              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            </BotPanelRow>
          ))}
        </BotPanelList>
      ) : null}
    </BotPanelSection>
  );
}

export const GroupsPanel = BotGroupChatPanel;
