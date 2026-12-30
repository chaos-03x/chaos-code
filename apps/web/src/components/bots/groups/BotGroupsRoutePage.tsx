import { useNavigate } from "@tanstack/react-router";

import { botGroupRouteSearch, type BotGroupRouteSearch } from "./botGroupNavigation";
import { BotGroupRoomPage } from "./BotGroupRoomPage";
import { BotGroupsDirectoryPage } from "./BotGroupsDirectoryPage";

export function BotGroupsRoutePage({ search }: { readonly search: BotGroupRouteSearch }) {
  const navigate = useNavigate();
  const openSearch = (next: BotGroupRouteSearch, replace = false) => {
    void navigate({ to: "/bot-group", search: next, replace });
  };
  const environmentId = search.environmentId;
  const groupId = search.groupId;
  if (environmentId !== undefined && groupId !== undefined) {
    return (
      <BotGroupRoomPage
        environmentId={environmentId}
        groupId={groupId}
        topicId={search.topicId}
        onBack={() => openSearch({ environmentId })}
        onSelectTopic={(topicId) =>
          openSearch(
            botGroupRouteSearch({
              environmentId,
              groupId,
              topicId,
            }),
            true,
          )
        }
      />
    );
  }
  return (
    <BotGroupsDirectoryPage
      initiallyCreate={search.create === true}
      onOpenRoom={(target) =>
        openSearch({
          environmentId: target.environmentId,
          groupId: target.groupId,
          ...(target.topicId === undefined ? {} : { topicId: target.topicId }),
        })
      }
      onSearchChange={(next) => openSearch(next, true)}
    />
  );
}
