import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { useBotDraftGuard } from "../botDraftGuard";
import { useBotHome, useBotMemory, useBotTemplates } from "../useMobileBots";
import { PersonalTemplatesCard } from "./BotAuthorityBackupSection";
import { BotServerMaintenanceCard } from "./BotBackupActions";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";

export function BotBackupSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const soul = useBotMemory(props.environmentId, props.botId, "SOUL.md");
  const memory = useBotMemory(props.environmentId, props.botId, "MEMORY.md");
  const {
    customTemplates,
    loading: templatesLoading,
    error: templatesError,
    refresh: refreshTemplates,
    saveTemplate,
    deleteTemplate,
  } = useBotTemplates(props.environmentId);
  const [templateDirty, setTemplateDirty] = useState(false);
  const [maintenanceDirty, setMaintenanceDirty] = useState(false);
  const guarded = useBotDraftGuard({
    dirty: maintenanceDirty || templateDirty,
    message: gt`Your unsaved template or server maintenance draft will be lost.`,
  });
  return (
    <BotSectionFrame
      title={gt`Backup & Templates`}
      guardBack={guarded}
      refresh={{
        accessibilityLabel: gt`Refresh backup and templates`,
        onPress: () => {
          home.refresh();
          refreshTemplates();
        },
        disabled: home.loading || templatesLoading,
      }}
    >
      <BotSectionState botId={props.botId} home={home}>
        {home.bot === null ? null : (
          <>
            <PersonalTemplatesCard
              bot={home.bot}
              templates={customTemplates ?? []}
              loading={templatesLoading}
              error={templatesError}
              soul={soul.draft}
              memory={memory.draft}
              memoryLoading={soul.loading || memory.loading}
              onSave={saveTemplate}
              onDelete={deleteTemplate}
              onRefresh={refreshTemplates}
              onDraftDirtyChange={setTemplateDirty}
            />
            <BotServerMaintenanceCard
              environmentId={props.environmentId}
              manifest={home.backupManifest}
              verification={home.backupVerification}
              plan={home.importPlan}
              applyResult={home.importApplyResult}
              onCreate={home.createBackup}
              onVerify={home.verifyBackup}
              onPlan={home.planImport}
              onApply={home.applyImport}
              onRestore={home.restoreBackup}
              onDraftDirtyChange={setMaintenanceDirty}
            />
          </>
        )}
      </BotSectionState>
    </BotSectionFrame>
  );
}
