import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import { useState } from "react";

import type { BotMemoryFileName } from "../botLogic";
import { useBotDraftGuard } from "../botDraftGuard";
import { useBotHome, useBotMemory } from "../useMobileBots";
import { HomeWriteIntentsCard, MemoryCard } from "./BotMemorySection";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";

export function BotMemorySection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const soul = useBotMemory(props.environmentId, props.botId, "SOUL.md");
  const memoryFile = useBotMemory(props.environmentId, props.botId, "MEMORY.md");
  const [path, setPath] = useState<BotMemoryFileName>("SOUL.md");
  const memory = path === "SOUL.md" ? soul : memoryFile;
  const dirty = memory.draft !== (memory.file?.content ?? "");
  const guarded = useBotDraftGuard({
    dirty,
    busy: memory.saving,
    busyTitle: gt`Saving memory`,
    busyMessage: gt`Wait for the memory file to finish saving before leaving.`,
    message: gt`Your unsaved memory edits will be lost.`,
  });

  return (
    <BotSectionFrame
      title={gt`Memory & SOUL`}
      guardBack={guarded}
      refresh={{
        accessibilityLabel: gt`Refresh memory`,
        onPress: () => {
          home.refresh();
          soul.refresh();
          memoryFile.refresh();
        },
        disabled: home.loading || soul.loading || memoryFile.loading,
      }}
    >
      <BotSectionState botId={props.botId} home={home}>
        {home.bot === null ? null : (
          <>
            <MemoryCard path={path} onPathChange={setPath} memory={memory} />
            <HomeWriteIntentsCard
              intents={home.homeWriteIntents ?? []}
              closedIntents={home.closedHomeWriteIntents ?? []}
              localEnvironmentId={props.environmentId}
              onRetry={home.retryHomeWriteIntent}
              onAbandon={home.abandonHomeWriteIntent}
              onLoadClosed={home.loadClosedHomeWriteIntents}
              onRefresh={home.refresh}
            />
          </>
        )}
      </BotSectionState>
    </BotSectionFrame>
  );
}
