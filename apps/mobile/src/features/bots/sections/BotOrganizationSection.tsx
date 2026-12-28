import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { useBotDraftGuard } from "../botDraftGuard";
import { FoldersCard } from "./BotFoldersSection";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";
import { useBotHome, useMobileBots } from "../useMobileBots";

export function BotOrganizationSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const botList = useMobileBots(props.environmentId, props.active);
  const [draftDirty, setDraftDirty] = useState(false);
  const guarded = useBotDraftGuard({
    dirty: draftDirty,
    message: gt`Your unsaved folder name will be lost.`,
  });
  const bot = home.bot;
  return (
    <BotSectionFrame
      title={gt`Folders & pinning`}
      guardBack={guarded}
      refresh={{
        accessibilityLabel: gt`Refresh folders and pinning`,
        onPress: () => {
          home.refresh();
          botList.refresh();
        },
        disabled: home.loading,
      }}
    >
      <BotSectionState botId={props.botId} home={home}>
        {bot === null ? null : (
          <FoldersCard
            bot={bot}
            folders={botList.folders ?? []}
            onDraftDirtyChange={setDraftDirty}
            onUpdateProfile={async (input) => {
              const result = await home.updateBotProfile(input);
              if (result !== null && result.ok) botList.refresh();
              return result;
            }}
            onUpsertFolder={async (input) => {
              const result = await botList.upsertFolder(input);
              if (result !== null && result.ok) home.refresh();
              return result;
            }}
            onDeleteFolder={async (folderId) => {
              const result = await botList.deleteFolder(folderId);
              if (result !== null && result.ok) home.refresh();
              return result;
            }}
          />
        )}
      </BotSectionState>
    </BotSectionFrame>
  );
}
