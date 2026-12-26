import { useGT } from "gt-react";
import { SettingsIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { BotMascot } from "../BotMascot";
import { useBotsSelector, useBotsStore, type BotSettingsDrawerTab } from "../useBotsController";
import { usePortalContainer } from "../../ui/portal-container";
import { BotAutomationsPanel } from "./BotAutomationsPanel";
import { BotBackupImportPanel } from "./BotBackupImportPanel";
import { BotConnectorsPanel } from "./BotConnectorsPanel";
import { BotGroupChatPanel } from "./BotGroupChatPanel";
import { BotMachineAuthorityPanel } from "./BotMachineAuthorityPanel";
import { BotMemoryPanel } from "./BotMemoryPanel";

const TABS: ReadonlyArray<BotSettingsDrawerTab> = [
  "memory",
  "automations",
  "connectors",
  "machine",
  "backup",
];

function tabLabel(gt: ReturnType<typeof useGT>, tab: BotSettingsDrawerTab): string {
  switch (tab) {
    case "memory":
      return gt`Memory & SOUL`;
    case "automations":
      return gt`Automations`;
    case "connectors":
      return gt`Connectors`;
    case "machine":
      return gt`Machine`;
    case "backup":
      return gt`Backup & Templates`;
  }
}

export function BotSettingsDrawer() {
  const gt = useGT();
  const open = useBotsSelector((state) => state.ui.settingsDrawerOpen);
  const activeTab = useBotsSelector((state) => state.ui.settingsDrawerTab);
  const controller = useBotsSelector((state) => state.controller);
  const machines = useBotsSelector((state) => state.machines);
  const selectedBot = controller.selectedBot;
  const dialogRef = useRef<HTMLElement | null>(null);
  const ownerWindow = useOwnerWindow();
  const portalContainer = usePortalContainer();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores focus, moves initial focus and listens for Escape while the external settings drawer is open
  useEffect(() => {
    if (!open) return;
    const activeElement = ownerWindow.document.activeElement;
    const focusedElement = isElementOfAnyWindow(activeElement)
      ? (activeElement as HTMLElement)
      : null;
    const previouslyFocused =
      focusedElement !== null && typeof focusedElement.focus === "function" ? focusedElement : null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        (isElementOfAnyWindow(event.target) && event.target.closest('[data-slot="dialog-popup"]'))
      ) {
        return;
      }
      useBotsStore.getState().closeSettingsDrawer();
    };
    ownerWindow.addEventListener("keydown", onKeyDown);
    const initial =
      dialogRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
      dialogRef.current;
    initial?.focus();
    return () => {
      ownerWindow.removeEventListener("keydown", onKeyDown);
      if (
        previouslyFocused !== null &&
        previouslyFocused.isConnected &&
        !dialogRef.current?.contains(previouslyFocused)
      ) {
        previouslyFocused.focus();
      }
    };
  }, [open, ownerWindow]);

  if (!open || selectedBot === null) return null;
  const close = () => useBotsStore.getState().closeSettingsDrawer();
  const reload = async () => {
    await useBotsStore.getState().reload();
    const selected = useBotsStore.getState().controller.selectedBotId;
    if (selected !== null) await useBotsStore.getState().refreshSelectedBot();
  };

  const drawer = (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      role="presentation"
      data-testid="bot-settings-scrim"
      onClick={close}
    >
      <aside
        ref={dialogRef}
        tabIndex={-1}
        className="flex h-full w-[min(580px,100vw)] flex-col border-border border-l bg-background text-foreground shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label={gt`${{ name: selectedBot.name }} settings`}
        data-testid="bot-settings-drawer"
        data-width={580}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex h-[52px] shrink-0 items-center gap-2.5 border-border border-b px-4">
          <BotMascot
            botId={selectedBot.botId}
            mascot={selectedBot.mascot ?? null}
            name={selectedBot.name}
            status={selectedBot.status}
            size={36}
          />
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <SettingsIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <h2 className="min-w-0 truncate font-semibold text-sm">
              {gt`${{ name: selectedBot.name }} settings`}
            </h2>
          </div>
          <button
            type="button"
            aria-label={gt`Close settings`}
            data-testid="bot-settings-drawer-close"
            className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={close}
          >
            <XIcon className="size-4" />
          </button>
        </header>
        <nav
          role="tablist"
          aria-label={gt`Bot settings sections`}
          className="flex shrink-0 gap-0.5 overflow-x-auto border-border border-b bg-muted/20 px-2"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`bot-settings-tab-${tab}`}
                className={cn(
                  "flex h-9 shrink-0 cursor-pointer items-center border-b-2 px-2 font-medium text-xs transition-colors",
                  active
                    ? "border-foreground text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
                onClick={() => useBotsStore.getState().openSettingsDrawer(tab)}
              >
                {tabLabel(gt, tab)}
              </button>
            );
          })}
        </nav>
        <div
          className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
          data-testid={`bot-settings-body-${activeTab}`}
        >
          {activeTab === "memory" ? (
            <BotMemoryPanel
              key={`memory:${selectedBot.botId}`}
              controller={controller}
              botId={selectedBot.botId}
              environmentId={controller.environmentId}
            />
          ) : null}
          {activeTab === "automations" ? (
            <BotAutomationsPanel
              key={`automations:${selectedBot.botId}`}
              controller={controller}
              botId={selectedBot.botId}
            />
          ) : null}
          {activeTab === "connectors" ? (
            <BotConnectorsPanel
              key={`connectors:${selectedBot.botId}`}
              controller={controller}
              botId={selectedBot.botId}
            />
          ) : null}
          {activeTab === "machine" ? (
            <BotMachineAuthorityPanel
              key={`machine:${selectedBot.botId}`}
              controller={controller}
              bot={selectedBot}
              environmentId={controller.environmentId}
              machines={machines}
            />
          ) : null}
          {activeTab === "backup" ? (
            <BotBackupImportPanel
              key={`backup:${selectedBot.botId}`}
              controller={controller}
              botId={selectedBot.botId}
              onReload={reload}
            />
          ) : null}
        </div>
      </aside>
    </div>
  );
  return portalContainer != null ? createPortal(drawer, portalContainer) : drawer;
}

export function BotSettingsGroupChat() {
  const controller = useBotsStore((state) => state.controller);
  return <BotGroupChatPanel controller={controller} />;
}

export const BOT_SETTINGS_DRAWER_TABS = TABS;
