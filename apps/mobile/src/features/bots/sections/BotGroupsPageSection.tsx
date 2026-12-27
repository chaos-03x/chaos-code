import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";

import { useBotDraftGuard } from "../botDraftGuard";
import { useBotHome, useMobileBots } from "../useMobileBots";
import { GroupsCard } from "./BotGroupsSection";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";

export function BotGroupsPageSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
  readonly initialGroupId?: string | null | undefined;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const botList = useMobileBots(props.environmentId, props.active);
  const [draftDirty, setDraftDirty] = useState(false);
  const guarded = useBotDraftGuard({
    dirty: draftDirty,
    message: gt`Your unsaved group or member draft will be lost.`,
  });
  const initialGroupId = props.initialGroupId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the room tapped on Bot Home once the group page mounts
  useEffect(() => {
    if (initialGroupId !== null && home.selectedGroupId !== initialGroupId) {
      home.selectGroup(initialGroupId);
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- only the route param or bot scope should select a room
  }, [initialGroupId, String(props.botId ?? ""), String(props.environmentId ?? "")]);

  return (
    <BotSectionFrame
      title={gt`Groups`}
      guardBack={guarded}
      refresh={{
        accessibilityLabel: gt`Refresh group rooms`,
        onPress: () => {
          home.refresh();
          botList.refresh();
        },
        disabled: home.loading,
      }}
    >
      <BotSectionState botId={props.botId} home={home}>
        <GroupsCard
          environmentId={props.environmentId}
          bots={botList.bots ?? []}
          groups={home.groups ?? []}
          selectedGroupId={home.selectedGroupId}
          threads={home.groupThreads ?? []}
          threadsCursor={home.groupThreadsCursor}
          threadsLoading={home.groupThreadsLoading}
          threadsError={home.groupThreadsError}
          members={home.groupMembers ?? []}
          membersLoading={home.groupMembersLoading}
          membersError={home.groupMembersError}
          onLoadMembers={home.loadGroupMembers}
          onAddMember={home.addGroupMember}
          onRemoveMember={home.removeGroupMember}
          messages={home.groupMessages ?? []}
          messagesHasMoreOlder={home.groupMessagesHasMoreOlder}
          messagesLoading={home.groupMessagesLoading}
          messagesError={home.groupMessagesError}
          selectedThreadId={home.selectedGroupThreadId}
          runStop={home.groupRunStop}
          onSelectGroup={home.selectGroup}
          onSelectThread={home.selectGroupThread}
          onCreate={home.createGroup}
          onNewThread={home.createGroupThread}
          onSend={home.sendGroupMessage}
          onStop={home.stopGroupRun}
          onLoadMoreThreads={home.loadMoreGroupThreads}
          onLoadEarlier={home.loadEarlierGroupMessages}
          onDraftDirtyChange={setDraftDirty}
        />
      </BotSectionState>
    </BotSectionFrame>
  );
}
