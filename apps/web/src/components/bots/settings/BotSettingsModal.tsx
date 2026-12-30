import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotSummary } from "@t3tools/contracts/bots";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, XIcon } from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";

import { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../../../lib/workspaceFocus";
import { useNativeTitlebarHeight } from "../../../lib/windowControlsOverlay";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../../WorkspaceBreadcrumb";
import { Alert, AlertAction, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { DialogBackdrop } from "../../ui/dialog";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuTrigger } from "../../ui/menu";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../../ui/sidebar";
import { Spinner } from "../../ui/spinner";
import { BotMascot } from "../BotMascot";
import { confirmDiscardBotDraft, hasNonProfileBotDraft } from "../botDraftGuard";
import { useBotsSelector, useBotsStore, type BotWorkspaceSection } from "../useBotsController";
import {
  BOT_SETTINGS_GROUPS,
  BotSettingsContent,
  botSettingsGroupLabel,
  botSettingsSectionIcon,
  botSettingsSectionLabel,
} from "./BotSettingsContent";

interface BotSwitcherEntry {
  readonly environmentId: EnvironmentId | null;
  readonly bot: BotSummary;
  readonly machineLabel: string;
}

function blurFocusedWithin(container: HTMLElement | null) {
  const focused = container?.ownerDocument.activeElement;
  if (
    focused instanceof HTMLElement &&
    container?.contains(focused) &&
    (focused.matches("input, textarea, [contenteditable]") || focused.isContentEditable)
  ) {
    focused.blur();
  }
}

export function BotSettingsModal() {
  const gt = useGT();
  const open = useBotsSelector((state) => state.ui.settingsDrawerOpen);
  const activeSection = useBotsSelector((state) => state.ui.settingsDrawerTab);
  const controller = useBotsSelector((state) => state.controller);
  const machines = useBotsSelector((state) => state.machines);
  const aggregatedBots = useBotsSelector((state) => state.aggregatedBots);
  const popupRef = useRef<HTMLDivElement>(null);
  const backdropPressRef = useRef(false);
  const closeReasonRef = useRef<DialogPrimitive.Root.ChangeEventReason | null>(null);
  const [previousOpen, setPreviousOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (previousOpen !== open) {
    setPreviousOpen(open);
    if (open) {
      const active = typeof document === "undefined" ? null : document.activeElement;
      setOpener(active instanceof HTMLElement && active !== document.body ? active : null);
    }
  }
  const nativeTitlebarHeight = useNativeTitlebarHeight();

  const selectedBotId = controller.selectedBotId;
  const selectedBot = controller.selectedBot;
  const selectedRecord =
    selectedBot !== null && selectedBot.botId === selectedBotId ? selectedBot : null;
  const aggregatedEntries: ReadonlyArray<BotSwitcherEntry> = aggregatedBots.map((entry) => ({
    environmentId: entry.environmentId,
    bot: entry.bot,
    machineLabel: entry.machineLabel,
  }));
  const activeEnvironmentLabel =
    machines.find((machine) => machine.environmentId === controller.environmentId)?.label ?? "";
  const activeEnvironmentEntries: ReadonlyArray<BotSwitcherEntry> = controller.shell.bots.map(
    (bot) => ({
      environmentId: controller.environmentId,
      bot,
      machineLabel: activeEnvironmentLabel,
    }),
  );
  const otherAggregatedEntries = aggregatedEntries.filter(
    (entry) =>
      controller.environmentId === null ||
      String(entry.environmentId) !== String(controller.environmentId),
  );
  const switcherEntries: ReadonlyArray<BotSwitcherEntry> =
    activeEnvironmentEntries.length > 0
      ? [
          ...activeEnvironmentEntries,
          ...otherAggregatedEntries.filter(
            (entry) =>
              !activeEnvironmentEntries.some(
                (active) => String(active.bot.id) === String(entry.bot.id),
              ),
          ),
        ]
      : aggregatedEntries;
  const selectedSummary =
    controller.shell.bots.find((bot) => bot.id === selectedBotId) ??
    switcherEntries.find((entry) => entry.bot.id === selectedBotId)?.bot ??
    null;
  const selectedName = selectedBot?.name ?? selectedSummary?.name ?? gt`Bot`;
  const selectedMascot = selectedBot?.mascot ?? selectedSummary?.mascot ?? null;
  const selectedStatus = selectedBot?.status ?? selectedSummary?.status ?? "active";
  const selectedBotIdentity = selectedBot?.botId ?? selectedBotId ?? selectedSummary?.id;
  const mascotBotId = selectedBotIdentity === undefined ? undefined : String(selectedBotIdentity);
  const showBotSwitcher = switcherEntries.length > 1;
  const showSwitcherMachine =
    new Set(switcherEntries.map((entry) => String(entry.environmentId))).size > 1;
  const modalLabel =
    selectedBot !== null ? gt`${{ name: selectedBot.name }} settings` : gt`Bot settings`;

  const confirmDiscardForCurrent = async (): Promise<boolean> => {
    const state = useBotsStore.getState();
    const currentBotId = state.controller.selectedBot?.botId ?? state.controller.selectedBotId;
    if (currentBotId === null) return true;
    const scope = { environmentId: state.controller.environmentId, botId: currentBotId };
    return confirmDiscardBotDraft(
      hasNonProfileBotDraft(scope)
        ? gt`Discard unsaved Bot changes?`
        : gt`Discard unsaved profile changes?`,
      scope,
    );
  };

  const requestClose = (reason: DialogPrimitive.Root.ChangeEventReason | null = null) => {
    blurFocusedWithin(popupRef.current);
    closeReasonRef.current = reason;
    void (async () => {
      if (!(await confirmDiscardForCurrent())) {
        closeReasonRef.current = null;
        return;
      }
      useBotsStore.getState().closeSettingsDrawer();
    })();
  };

  const selectSection = (section: BotWorkspaceSection) => {
    if (section === activeSection) return;
    blurFocusedWithin(popupRef.current);
    void (async () => {
      if (!(await confirmDiscardForCurrent())) return;
      useBotsStore.getState().openSettingsDrawer(section);
    })();
  };

  const entryIsCurrent = (entry: BotSwitcherEntry) =>
    String(entry.bot.id) === String(selectedBotId) &&
    (entry.environmentId === null ||
      controller.environmentId === null ||
      String(entry.environmentId) === String(controller.environmentId));

  const switchBot = (entry: BotSwitcherEntry) => {
    if (entryIsCurrent(entry)) return;
    blurFocusedWithin(popupRef.current);
    void (async () => {
      if (!(await confirmDiscardForCurrent())) return;
      const store = useBotsStore.getState();
      const currentEnvironmentId = store.controller.environmentId;
      const sameEnvironment =
        entry.environmentId === null ||
        (currentEnvironmentId !== null &&
          String(entry.environmentId) === String(currentEnvironmentId));
      if (sameEnvironment) {
        await store.selectBot(entry.bot.id);
      } else if (entry.environmentId !== null) {
        const result = await store.selectBotInEnvironment(entry.environmentId, entry.bot.id);
        if (result.kind === "preparing") {
          useBotsStore.getState().clearPreparingBot(entry.bot.id);
        } else if (result.kind === "error") {
          useBotsStore.getState().setNotice(result.message);
        }
      }
      const latest = useBotsStore.getState().controller;
      if (latest.selectedBotId === entry.bot.id && latest.selectedBot === null) {
        await useBotsStore.getState().refreshSelectedBot();
      }
    })();
  };

  const reload = async () => {
    await useBotsStore.getState().reload();
    const selected = useBotsStore.getState().controller.selectedBotId;
    if (selected !== null) await useBotsStore.getState().refreshSelectedBot();
  };

  return (
    <DialogPrimitive.Root
      open={open}
      // Portaled layers outside this tree (toasts, confirm dialogs) are not backdrop presses.
      disablePointerDismissal
      onOpenChange={(nextOpen, eventDetails) => {
        if (nextOpen) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        // Some IMEs cancel composition with an Escape that reports keyCode 229.
        if (
          eventDetails.reason === "escape-key" &&
          (eventDetails.event.isComposing || eventDetails.event.keyCode === 229)
        ) {
          return eventDetails.cancel();
        }
        // Esc from a nested dialog, confirm AlertDialog or popup belongs to that layer.
        const target = eventDetails.event.target;
        if (
          eventDetails.reason === "escape-key" &&
          target !== document.body &&
          target instanceof Node &&
          !popupRef.current?.contains(target)
        ) {
          return eventDetails.cancel();
        }
        eventDetails.cancel();
        requestClose(eventDetails.reason === "escape-key" ? eventDetails.reason : null);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogBackdrop />
        <DialogPrimitive.Viewport
          style={
            {
              "--app-modal-titlebar-height": `${nativeTitlebarHeight}px`,
              "--app-modal-top-inset": `max(env(safe-area-inset-top), ${nativeTitlebarHeight}px)`,
              "--app-modal-sm-top": `max(1.5rem, ${nativeTitlebarHeight}px)`,
              "--app-modal-lg-top": `max(2.5rem, ${nativeTitlebarHeight}px)`,
            } as CSSProperties
          }
          className="fixed inset-0 z-50 flex items-center justify-center [-webkit-app-region:no-drag] sm:p-6 sm:pt-(--app-modal-sm-top) lg:p-10 lg:pt-(--app-modal-lg-top)"
          onPointerDown={(event) => {
            backdropPressRef.current = event.target === event.currentTarget;
          }}
          onPointerUp={(event) => {
            if (event.target !== event.currentTarget) backdropPressRef.current = false;
          }}
          onClick={(event) => {
            if (backdropPressRef.current && event.target === event.currentTarget) {
              requestClose();
            }
            backdropPressRef.current = false;
          }}
        >
          <DialogPrimitive.Popup
            ref={popupRef}
            initialFocus={popupRef}
            finalFocus={(closeType) => {
              const reason = closeReasonRef.current;
              closeReasonRef.current = null;
              const keyboardClose =
                closeType === "keyboard" ||
                reason === "escape-key" ||
                reason === "imperative-action";
              if (!keyboardClose) return false;
              if (!opener?.isConnected || opener === document.body) {
                requestWorkspaceContentFocus();
                return false;
              }
              if (!opener.closest("[inert]")) return opener;
              const area = opener.closest<HTMLElement>("[data-workspace-area]");
              if (area?.dataset.workspaceArea) {
                requestWorkspaceFocus({ area: area.dataset.workspaceArea });
              }
              return false;
            }}
            aria-label={modalLabel}
            data-slot="dialog-popup"
            data-app-modal=""
            data-testid="bot-settings-modal"
            className="relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background max-sm:pt-(--app-modal-top-inset) max-sm:pb-safe text-foreground outline-none transition-[opacity,scale] duration-150 ease-out [-webkit-app-region:no-drag] data-ending-style:scale-[0.985] data-ending-style:opacity-0 data-starting-style:scale-[0.985] data-starting-style:opacity-0 sm:max-h-[60rem] sm:max-w-[72rem] sm:rounded-2xl sm:border sm:shadow-2xl/40"
          >
            {/* The emptied strip still moves the window, as the titlebar it replaces does. */}
            <div
              aria-hidden
              className="absolute inset-x-0 top-0 hidden h-(--app-modal-titlebar-height) [-webkit-app-region:drag] max-sm:block"
            />
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col sm:flex-row">
              <div
                data-testid="bot-settings-sidebar"
                className="flex min-h-0 w-56 shrink-0 flex-col border-e border-border/60 bg-sidebar/40 max-sm:w-full max-sm:border-e-0 max-sm:border-b"
              >
                <SidebarContent>
                  <SidebarGroup>
                    <div className="flex flex-col gap-3">
                      {showBotSwitcher ? (
                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                type="button"
                                variant="ghost-muted"
                                size="lg"
                                data-testid="bot-settings-bot-switcher"
                                className="w-full min-w-0 justify-start"
                              />
                            }
                          >
                            <BotMascot
                              botId={mascotBotId}
                              mascot={selectedMascot}
                              name={selectedName}
                              status={selectedStatus}
                              size={26}
                              className="shrink-0"
                            />
                            <span className="min-w-0 flex-1 truncate text-left font-semibold text-sm">
                              {selectedName}
                            </span>
                            <ChevronDownIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                          </MenuTrigger>
                          <MenuPopup
                            align="start"
                            sideOffset={6}
                            data-testid="bot-settings-bot-switcher-menu"
                          >
                            {switcherEntries.map((entry) => {
                              const active = entryIsCurrent(entry);
                              return (
                                <MenuItem
                                  key={`${entry.environmentId === null ? "" : String(entry.environmentId)}:${String(entry.bot.id)}`}
                                  data-testid={`bot-settings-bot-switcher-item-${String(entry.bot.id)}`}
                                  onClick={() => switchBot(entry)}
                                >
                                  <BotMascot
                                    botId={String(entry.bot.id)}
                                    mascot={entry.bot.mascot ?? null}
                                    name={entry.bot.name}
                                    status={entry.bot.status}
                                    size={18}
                                    className="pointer-events-none shrink-0"
                                  />
                                  <span className="min-w-0 flex-1 truncate">{entry.bot.name}</span>
                                  {showSwitcherMachine && entry.machineLabel.length > 0 ? (
                                    <MenuItemDetail>{entry.machineLabel}</MenuItemDetail>
                                  ) : null}
                                  {active ? (
                                    <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                                  ) : null}
                                </MenuItem>
                              );
                            })}
                          </MenuPopup>
                        </Menu>
                      ) : (
                        <div
                          data-testid="bot-settings-bot-identity"
                          className="flex min-w-0 items-center gap-2 px-2 py-1"
                        >
                          <BotMascot
                            botId={mascotBotId}
                            mascot={selectedMascot}
                            name={selectedName}
                            status={selectedStatus}
                            size={26}
                            className="shrink-0"
                          />
                          <span className="min-w-0 flex-1 truncate font-semibold text-sm">
                            {selectedName}
                          </span>
                        </div>
                      )}
                      <nav aria-label={gt`Bot settings sections`} className="flex flex-col gap-4">
                        {BOT_SETTINGS_GROUPS.map((group) => (
                          <div key={group.id} className="flex flex-col gap-1">
                            <h3
                              id={`bot-settings-group-${group.id}`}
                              className="px-2 font-medium text-sidebar-muted-foreground/80 text-xs"
                            >
                              {botSettingsGroupLabel(gt, group.id)}
                            </h3>
                            <div role="group" aria-labelledby={`bot-settings-group-${group.id}`}>
                              <SidebarMenu>
                                {group.sections.map((section) => {
                                  const Icon = botSettingsSectionIcon(section);
                                  const isActive = activeSection === section;
                                  return (
                                    <SidebarMenuItem key={section}>
                                      <SidebarMenuButton
                                        type="button"
                                        data-testid={`bot-settings-nav-${section}`}
                                        aria-current={isActive ? "page" : undefined}
                                        isActive={isActive}
                                        onClick={() => selectSection(section)}
                                      >
                                        <Icon />
                                        <span className="truncate">
                                          {botSettingsSectionLabel(gt, section)}
                                        </span>
                                      </SidebarMenuButton>
                                    </SidebarMenuItem>
                                  );
                                })}
                              </SidebarMenu>
                            </div>
                          </div>
                        ))}
                      </nav>
                    </div>
                  </SidebarGroup>
                </SidebarContent>
              </div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border/60 ps-6 pe-3">
                  <WorkspaceBreadcrumb
                    ariaLabel={gt`Bot settings breadcrumb`}
                    className="min-w-0 flex-1"
                  >
                    <WorkspaceBreadcrumbItem className="min-w-0 shrink">
                      <WorkspaceBreadcrumbText>{selectedName}</WorkspaceBreadcrumbText>
                    </WorkspaceBreadcrumbItem>
                    <WorkspaceBreadcrumbSeparator />
                    <WorkspaceBreadcrumbItem current>
                      <WorkspaceBreadcrumbText>
                        {botSettingsSectionLabel(gt, activeSection)}
                      </WorkspaceBreadcrumbText>
                    </WorkspaceBreadcrumbItem>
                  </WorkspaceBreadcrumb>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={gt`Close`}
                    data-testid="bot-settings-close"
                    onClick={() => requestClose()}
                  >
                    <XIcon />
                  </Button>
                </header>
                {controller.notice !== null ? (
                  <div className="shrink-0 px-6 pt-3">
                    <Alert variant="info" size="compact" data-testid="bot-home-notice">
                      <CircleAlertIcon />
                      <AlertDescription>{controller.notice}</AlertDescription>
                      <AlertAction>
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-muted"
                          aria-label={gt`Dismiss notice`}
                          onClick={() => useBotsStore.getState().setNotice(null)}
                        >
                          <XIcon />
                        </Button>
                      </AlertAction>
                    </Alert>
                  </div>
                ) : null}
                <div
                  className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-6 py-5"
                  data-testid={`bot-settings-body-${activeSection}`}
                >
                  <div className="mx-auto w-full max-w-2xl">
                    {selectedRecord !== null ? (
                      <BotSettingsContent
                        controller={controller}
                        bot={selectedRecord}
                        environmentId={controller.environmentId}
                        section={activeSection}
                        machines={machines}
                        onReload={reload}
                      />
                    ) : (
                      <div className="flex items-center gap-2 py-4 text-muted-foreground text-xs">
                        <Spinner size="xs" tone="muted" />
                        <span>{gt`Loading Bot…`}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
