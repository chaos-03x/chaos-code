import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { confirmDiscardBotDraft, hasNonProfileBotDraft } from "../botDraftGuard";
import { useBotsSelector, useBotsStore, type BotWorkspaceSection } from "../useBotsController";
import {
  BOT_SETTINGS_SECTIONS,
  BotSettingsContent,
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
  const activeSection = useBotsSelector((state) => state.ui.settingsDrawerTab);
  const controller = useBotsSelector((state) => state.controller);
  const machines = useBotsSelector((state) => state.machines);
  const selectedBot = controller.selectedBot;
  if (!open || selectedBot === null) return null;
  const reload = async () => {
    await useBotsStore.getState().reload();
    const selected = useBotsStore.getState().controller.selectedBotId;
    if (selected !== null) await useBotsStore.getState().refreshSelectedBot();
  };
  return (
    <aside
      className="flex h-full w-full min-w-0 flex-col bg-background text-foreground"
      data-testid="bot-settings-drawer"
      aria-label={gt`${{ name: selectedBot.name }} settings`}
    >
      <nav
        role="tablist"
        aria-label={gt`Bot settings sections`}
        className="flex shrink-0 gap-0.5 overflow-x-auto border-border border-b bg-muted/20 px-2"
      >
        {BOT_SETTINGS_SECTIONS.map((section) => {
          const active = activeSection === section;
          return (
            <button
              key={section}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`bot-settings-tab-${section}`}
              className={cn(
                "flex h-9 shrink-0 cursor-pointer items-center border-b-2 px-2 font-medium text-xs transition-colors",
                active
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
              onClick={() => {
                if (section === activeSection) return;
                void (async () => {
                  const scope = {
                    environmentId: controller.environmentId,
                    botId: selectedBot.botId,
                  };
                  if (
                    !(await confirmDiscardBotDraft(
                      hasNonProfileBotDraft(scope)
                        ? gt`Discard unsaved Bot changes?`
                        : gt`Discard unsaved profile changes?`,
                      scope,
                    ))
                  ) {
                    return;
                  }
                  useBotsStore.getState().openSettingsDrawer(section);
                })();
              }}
            >
              {botSettingsSectionLabel(gt, section)}
            </button>
          );
        })}
      </nav>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        data-testid={`bot-settings-body-${activeSection}`}
      >
        <BotSettingsContent
          controller={controller}
          bot={selectedBot}
          environmentId={controller.environmentId}
          section={activeSection}
          machines={machines}
          onReload={reload}
        />
      </div>
    </aside>
  );
}

export function BotSettingsGroupChat() {
  const controller = useBotsSelector((state) => state.controller);
  return <BotGroupChatPanel controller={controller} />;
}

export const BOT_SETTINGS_DRAWER_TABS = TABS;
