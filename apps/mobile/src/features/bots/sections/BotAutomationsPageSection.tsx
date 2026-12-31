import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { useBotDraftGuard } from "../botDraftGuard";
import { useBotHome } from "../useMobileBots";
import { AutomationsCard } from "./BotAutomationsSection";
import { GitHubPrWatchSection } from "./BotGitHubPrWatchSection";
import { ProactiveSettingsCard } from "./BotProactiveSection";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";

export function BotAutomationsPageSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const [editorDirty, setEditorDirty] = useState(false);
  const [prWatchDirty, setPrWatchDirty] = useState(false);
  const [proactiveDirty, setProactiveDirty] = useState(false);
  const guarded = useBotDraftGuard({
    dirty: editorDirty || prWatchDirty || proactiveDirty,
    message: gt`Your unsaved automation, PR watch or check-in edits will be lost.`,
  });
  const bot = home.bot;
  return (
    <BotSectionFrame
      title={gt`Automations`}
      guardBack={guarded}
      refresh={{
        accessibilityLabel: gt`Refresh automations`,
        onPress: home.refresh,
        disabled: home.loading,
      }}
    >
      <BotSectionState botId={props.botId} home={home}>
        {bot === null ? null : (
          <>
            <AutomationsCard
              botId={String(bot.botId)}
              expectedEpoch={home.coordinatorStatus?.activeEpoch ?? bot.activeEpoch ?? null}
              automations={home.automations ?? []}
              runs={home.automationRuns ?? []}
              runsLoading={home.automationRunsLoading}
              runsError={home.automationRunsError}
              onUpsert={home.upsertAutomation}
              onSetEnabled={home.setAutomationEnabled}
              onRunNow={home.runAutomationNow}
              onDelete={home.deleteAutomation}
              onCancelRun={home.cancelAutomationRun}
              onLoadRuns={home.loadAutomationRuns}
              webhooks={home.webhooks}
              onGetWebhook={home.getWebhook}
              onCreateWebhook={home.createWebhook}
              onRotateWebhook={home.rotateWebhook}
              onUpdateWebhookSignature={home.updateWebhookSignature}
              onDeleteWebhook={home.deleteWebhook}
              onDraftDirtyChange={setEditorDirty}
            />
            <GitHubPrWatchSection
              botId={String(bot.botId)}
              expectedEpoch={home.coordinatorStatus?.activeEpoch ?? bot.activeEpoch ?? null}
              automations={home.automations ?? []}
              onUpsert={home.upsertAutomation}
              onDelete={home.deleteAutomation}
              onDraftDirtyChange={setPrWatchDirty}
            />
            <ProactiveSettingsCard
              botId={String(bot.botId)}
              proactive={home.proactive}
              loading={home.loading}
              lastTidyRevisionId={home.lastTidyRevisionId}
              onSave={home.saveProactive}
              onRunNow={home.runProactiveNow}
              onUndoTidy={home.undoLastTidy}
              onDraftDirtyChange={setProactiveDirty}
            />
          </>
        )}
      </BotSectionState>
    </BotSectionFrame>
  );
}
