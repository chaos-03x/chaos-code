import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../ui/button";
import { confirmDiscardBotDraft, hasNonProfileBotDraft } from "../botDraftGuard";
import { useBotsSelector, useBotsStore, type BotWorkspaceSection } from "../useBotsController";
import {
  BotSettingsContent,
  BotSettingsDirectory,
  botSettingsSectionLabel,
} from "./BotSettingsContent";
import { BotGroupChatPanel } from "./BotGroupChatPanel";

const TABS: ReadonlyArray<BotWorkspaceSection> = [
  "memory",
  "automations",
  "connectors",
  "machine",
  "backup",
];

/** Inline settings view retained for callers that still mount it outside the right dock. */
export function BotSettingsDrawer() {
  const gt = useGT();
  const open = useBotsSelector((state) => state.ui.settingsDrawerOpen);
  const controller = useBotsSelector((state) => state.controller);
  const machines = useBotsSelector((state) => state.machines);
  const [section, setSection] = useState<BotWorkspaceSection | null>(null);
  const selectedBot = controller.selectedBot;
  if (!open || selectedBot === null) return null;
  const reload = async () => {
    await useBotsStore.getState().reload();
    const selected = useBotsStore.getState().controller.selectedBotId;
    if (selected !== null) await useBotsStore.getState().refreshSelectedBot();
  };
  const discardDraftConfirmed = () => {
    const scope = { environmentId: controller.environmentId, botId: selectedBot.botId };
    return confirmDiscardBotDraft(
      hasNonProfileBotDraft(scope)
        ? gt`Discard unsaved Bot changes?`
        : gt`Discard unsaved profile changes?`,
      scope,
    );
  };
  const selectSection = (next: BotWorkspaceSection) => {
    if (next === section) return;
    void (async () => {
      if (!(await discardDraftConfirmed())) return;
      setSection(next);
      useBotsStore.getState().openSettingsDrawer(next);
    })();
  };
  const backToDirectory = () => {
    void (async () => {
      if (!(await discardDraftConfirmed())) return;
      setSection(null);
    })();
  };
  return (
    <aside
      className="flex h-full w-full min-w-0 flex-col bg-background text-foreground"
      data-testid="bot-settings-drawer"
      aria-label={gt`${{ name: selectedBot.name }} settings`}
    >
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-border/60 border-b bg-background px-2.5 py-2">
        {section !== null ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            data-testid="bot-settings-back"
            aria-label={gt`Back to settings`}
            onClick={backToDirectory}
          >
            <ArrowLeftIcon />
            {gt`Back`}
          </Button>
        ) : null}
        <span className="truncate font-semibold text-sm">
          {section === null ? gt`Settings` : botSettingsSectionLabel(gt, section)}
        </span>
      </header>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        data-testid={
          section === null ? "bot-settings-body-directory" : `bot-settings-body-${section}`
        }
      >
        {section === null ? (
          <BotSettingsDirectory onSelect={selectSection} />
        ) : (
          <BotSettingsContent
            controller={controller}
            bot={selectedBot}
            environmentId={controller.environmentId}
            section={section}
            machines={machines}
            onReload={reload}
          />
        )}
      </div>
    </aside>
  );
}

export function BotSettingsGroupChat() {
  const controller = useBotsSelector((state) => state.controller);
  return <BotGroupChatPanel controller={controller} />;
}

export const BOT_SETTINGS_DRAWER_TABS = TABS;
