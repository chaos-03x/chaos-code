import type { BotId } from "@t3tools/contracts/botMcp";
import type { BotSummary } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { buildThreadRouteParams } from "~/threadRoutes";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { BotMachineSwitcher } from "./BotMachineSwitcher";
import { BotStatusDotText } from "./botPanelPrimitives";
import { botChatDisplayTitle } from "./botChatLabel";
import { confirmDiscardBotDraft, hasNonProfileBotDraft } from "./botDraftGuard";
import { BotAvatar } from "./BotTopBar";
import { AutomationsPanel, BotAutomationsPanel, ItemsPanel } from "./settings/BotAutomationsPanel";
import { BotBackupImportPanel, BackupImportPanel } from "./settings/BotBackupImportPanel";
import {
  BotConnectorsPanel,
  ConnectorsPanel,
  EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
  buildBotConnectorCredentials,
  clearBotConnectorSecretFields,
  larkWebhookPath,
  larkWebhookUrl,
  type BotConnectorCredentialFields,
} from "./settings/BotConnectorsPanel";
import { BotGroupChatPanel, GroupsPanel } from "./settings/BotGroupChatPanel";
import {
  ActionsPanel,
  BotMachineAuthorityPanel,
  DiagnosticsDisclosure,
  HomeAuthorityPanel,
  MachinePanel,
  UndeliveredResultsPanel,
  preferredRecordedHomeMachineId,
  resolveReconfirmTargetMachineId,
} from "./settings/BotMachineAuthorityPanel";
import { BotMemoryPanel, MemoryPanel } from "./settings/BotMemoryPanel";
import {
  BotSettingsContent,
  BotSettingsDirectory,
  botSettingsSectionDescription,
  botSettingsSectionLabel,
} from "./settings/BotSettingsContent";
import {
  botChatThreadRef,
  useBotsStore,
  type BotChatView,
  type BotMachineOption,
  type BotRecord,
  type BotsControllerState,
  type BotWorkspaceSection,
} from "./useBotsController";

export type { BotConnectorCredentialFields };
export {
  ActionsPanel,
  AutomationsPanel,
  BackupImportPanel,
  BotAutomationsPanel,
  BotBackupImportPanel,
  BotConnectorsPanel,
  BotGroupChatPanel,
  BotMachineAuthorityPanel,
  BotMemoryPanel,
  ConnectorsPanel,
  DiagnosticsDisclosure,
  EMPTY_BOT_CONNECTOR_CREDENTIAL_FIELDS,
  GroupsPanel,
  HomeAuthorityPanel,
  ItemsPanel,
  MachinePanel,
  MemoryPanel,
  UndeliveredResultsPanel,
  buildBotConnectorCredentials,
  clearBotConnectorSecretFields,
  larkWebhookPath,
  larkWebhookUrl,
  preferredRecordedHomeMachineId,
  resolveReconfirmTargetMachineId,
};

function statusText(bot: BotSummary) {
  if (bot.status === "active") {
    return (
      <BotStatusDotText tone="success" dot>
        <T>Active</T>
      </BotStatusDotText>
    );
  }
  if (bot.status === "paused") {
    return (
      <BotStatusDotText tone="warning" dot>
        <T>Paused</T>
      </BotStatusDotText>
    );
  }
  return (
    <BotStatusDotText tone="muted" dot>
      <T>Archived</T>
    </BotStatusDotText>
  );
}

export function NativeChatThread({
  chat,
  disabled,
  onOpen,
  onRetry,
}: {
  readonly chat: BotChatView;
  readonly disabled: boolean;
  readonly onOpen: () => void;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const ref = botChatThreadRef(chat);
  if (ref !== null) {
    return (
      // prettier-ignore
      <div className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-xs">
        <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{gt`Chat is ready in its thread.`}</span>
        <Button size="micro" variant="ghost-muted" disabled={disabled} data-testid="bot-chat-open-thread" onClick={onOpen}>{gt`Open thread`}</Button>
      </div>
    );
  }
  const state = chat.locationState ?? null;
  return (
    // prettier-ignore
    <div className="flex min-w-0 flex-col items-start gap-2 px-2 py-1.5 text-xs">
      <span className="text-muted-foreground" data-testid="bot-chat-thread-state">
        {state === "closed" ? gt`This chat is closed.` : state === "preparing" ? gt`Preparing this chat…` : state === "failed" ? gt`This chat could not start.` : gt`This chat is not ready yet.`}
      </span>
      {chat.status === "open" ? <Button size="micro" variant="ghost-muted" disabled={disabled} data-testid="bot-chat-thread-retry" onClick={onRetry}><RefreshCwIcon />{gt`Retry`}</Button> : null}
    </div>
  );
}

export function BotPreparingHome() {
  const gt = useGT();
  const navigate = useNavigate();
  const controller = useBotsStore((state) => state.controller);
  const preparingBotId = useBotsStore((state) => state.ui.preparingBotId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const botId = preparingBotId ?? controller.selectedBotId;
  const summary =
    botId === null ? null : (controller.shell.bots.find((bot) => bot.id === botId) ?? null);
  const failed = controller.selectedHomeChat?.locationState === "failed";
  const retry = async () => {
    if (busy || botId === null) return;
    setBusy(true);
    setError(null);
    const result = await useBotsStore.getState().openBotHomeThread(botId);
    setBusy(false);
    if (result.kind === "ready") {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(result.threadRef),
      });
    } else if (result.kind === "error") setError(result.message);
  };
  const leave = () => {
    const store = useBotsStore.getState();
    store.clearPreparingBot();
    store.closeWorkspace();
    void store.selectBot(null);
  };
  return (
    // prettier-ignore
    <SidebarInset data-testid="bot-preparing-home" role="main" className="h-svh min-h-0">
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <BotAvatar bot={summary ?? { name: "Bot", status: "active" }} className="size-10 rounded-xl text-base" />
        <h1 className="font-semibold text-base">{summary !== null ? summary.name : gt`Preparing your Bot`}</h1>
        <p className="max-w-sm text-muted-foreground text-sm" data-testid="bot-preparing-status">{failed ? gt`The Bot's chat could not start. Try again to prepare it.` : gt`Preparing your Bot's chat…`}</p>
        {error !== null ? <Alert variant="error" size="compact" data-testid="bot-preparing-error"><CircleAlertIcon /><AlertDescription>{error}</AlertDescription></Alert> : null}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" disabled={busy || botId === null} data-testid="bot-chat-thread-retry" onClick={() => void retry()}>{busy ? <Spinner size="xs" /> : <RefreshCwIcon />}{gt`Retry`}</Button>
          <Button size="sm" variant="ghost-muted" data-testid="bot-preparing-settings" onClick={() => useBotsStore.getState().openWorkspace()}>{gt`Open settings`}</Button>
          <Button size="sm" variant="ghost-muted" onClick={leave}><ArrowLeftIcon />{gt`Back to threads`}</Button>
        </div>
      </div>
    </SidebarInset>
  );
}

export function botWorkspacePanelKeys(botId: BotId) {
  return {
    general: `general:${botId}`,
    organization: `organization:${botId}`,
    machine: `machine:${botId}`,
    memory: `memory:${botId}`,
    automations: `automations:${botId}`,
    connectors: `connectors:${botId}`,
    groups: `groups:${botId}`,
    backup: `backup:${botId}`,
    undelivered: `undelivered:${botId}`,
    homeAuthority: `home-authority:${botId}`,
    diagnostics: `diagnostics:${botId}`,
  };
}

export function BotWorkspacePanels({
  controller,
  bot,
  environmentId,
  activeSection,
  pendingAction,
  machines,
  onReload,
}: {
  readonly controller: BotsControllerState;
  readonly bot: BotRecord;
  readonly environmentId: EnvironmentId | null;
  readonly activeSection: BotWorkspaceSection;
  readonly pendingAction: string | null;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly onPause?: (() => void) | undefined;
  readonly onCopy?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
  readonly onReload: () => Promise<void>;
}) {
  return (
    <div data-testid={`bot-workspace-section-${activeSection}`}>
      <BotSettingsContent
        controller={controller}
        bot={bot}
        environmentId={environmentId}
        section={activeSection}
        machines={machines}
        pendingAction={pendingAction}
        onReload={onReload}
      />
    </div>
  );
}

export function BotWorkspaceView() {
  const gt = useGT();
  const controller = useBotsStore((state) => state.controller);
  const ui = useBotsStore((state) => state.ui);
  const machines = useBotsStore((state) => state.machines);
  const [settingsDirectoryOpen, setSettingsDirectoryOpen] = useState(true);
  if (ui.preparingBotId !== null && !ui.workspaceOpen) return <BotPreparingHome />;
  const selectedBotId = controller.selectedBotId;
  const selectedBot = controller.selectedBot;
  const summary = controller.shell.bots.find((bot) => bot.id === selectedBotId) ?? null;
  const areaProps = workspaceAreaProps("bot", 1, gt`Bot settings`);
  if (selectedBotId === null) return null;
  if (controller.disabled || controller.status === "unavailable") {
    return (
      // prettier-ignore
      <SidebarInset {...areaProps} data-testid="bot-workspace" role="main">
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <h2 className="font-medium text-sm">{gt`Bots unavailable`}</h2>
          <p className="max-w-md text-muted-foreground text-xs">{controller.error ?? gt`Bots are disabled or unavailable on this environment. Native threads still work.`}</p>
          <Button size="sm" variant="ghost-muted" onClick={() => void useBotsStore.getState().closeWorkspace()}><ArrowLeftIcon />{gt`Back`}</Button>
        </div>
      </SidebarInset>
    );
  }
  if (selectedBot === null) {
    return (
      // prettier-ignore
      <SidebarInset {...areaProps} data-testid="bot-workspace" role="main">
        <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground text-sm"><Spinner size="sm" /><T>Loading Bot…</T></div>
      </SidebarInset>
    );
  }
  const selectedBotSummary: BotSummary = summary ?? {
    id: selectedBot.botId,
    name: selectedBot.name,
    status: selectedBot.status,
    needsYou: 0,
    working: 0,
    createdAt: selectedBot.createdAt,
    updatedAt: selectedBot.updatedAt,
  };
  const activeSection = ui.workspaceSection;
  const discardWorkspaceDraft = () => {
    const scope = { environmentId: controller.environmentId, botId: selectedBot.botId };
    return confirmDiscardBotDraft(
      hasNonProfileBotDraft(scope)
        ? gt`Discard unsaved Bot changes?`
        : gt`Discard unsaved profile changes?`,
      scope,
    );
  };
  const backFromWorkspace = () => {
    void (async () => {
      if (!(await discardWorkspaceDraft())) return;
      if (!settingsDirectoryOpen) {
        setSettingsDirectoryOpen(true);
        return;
      }
      const store = useBotsStore.getState();
      store.closeWorkspace();
      store.clearPreparingBot();
    })();
  };
  const openWorkspaceSection = (section: BotWorkspaceSection) => {
    void (async () => {
      if (!(await discardWorkspaceDraft())) return;
      useBotsStore.getState().setWorkspaceSection(section);
      setSettingsDirectoryOpen(false);
    })();
  };
  return (
    // prettier-ignore
    <SidebarInset {...areaProps} data-testid="bot-workspace" className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh" role="main">
      <WorkspacePageHeader electron={isElectron} className="gap-2">
        <Button size="sm" variant="ghost-muted" aria-label={settingsDirectoryOpen ? gt`Back to Bot` : gt`Back to settings`} data-testid="bot-workspace-back" onClick={backFromWorkspace}><ArrowLeftIcon />{gt`Back`}</Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <BotAvatar bot={selectedBotSummary} className="size-7 rounded-lg text-sm" />
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-2"><h1 className="truncate font-semibold text-sm">{selectedBot.name}</h1>{statusText(selectedBotSummary)}</div>
            <span className="truncate text-muted-foreground text-xs">{(() => {
              const homeBinding = Object.values(controller.threadBindings).find(
                (binding) =>
                  String(binding.botId) === String(selectedBot.botId) &&
                  binding.chatKind === "home",
              );
              const chatLabel =
                botChatDisplayTitle(homeBinding?.title) ??
                botChatDisplayTitle(controller.selectedHomeChat?.title) ??
                gt`Home chat`;
              return selectedBot.projectBindings.length > 0
                ? gt`${{ chat: chatLabel }} · ${{ count: selectedBot.projectBindings.length }} focus projects`
                : chatLabel;
            })()}</span>
          </div>
        </div>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-(--workspace-gutter-start) pr-(--workspace-gutter-end) pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-border border-b pb-2">
          <div className="flex min-w-0 flex-col">
            <h2 className="font-medium text-sm">
              {settingsDirectoryOpen ? gt`Settings` : botSettingsSectionLabel(gt, activeSection)}
            </h2>
            {!settingsDirectoryOpen ? (
              <p className="text-muted-foreground text-2xs">
                {botSettingsSectionDescription(gt, activeSection)}
              </p>
            ) : null}
          </div>
          <div className="min-w-0"><BotMachineSwitcher controller={controller} botId={selectedBot.botId} machines={machines} compact /></div>
        </div>
        {controller.notice !== null ? <Alert variant="info" size="compact" data-testid="bot-workspace-notice"><CircleAlertIcon /><AlertDescription>{controller.notice}</AlertDescription><AlertAction><Button size="icon-micro" variant="ghost-muted" aria-label={gt`Dismiss notice`} onClick={() => useBotsStore.getState().setNotice(null)}><XIcon /></Button></AlertAction></Alert> : null}
        {controller.status === "error" && controller.error !== null ? <Alert variant="error" size="compact"><CircleAlertIcon /><AlertDescription>{controller.error}</AlertDescription><AlertAction><Button size="micro" variant="ghost-muted" onClick={() => void useBotsStore.getState().reload()}><RefreshCwIcon />{gt`Retry`}</Button></AlertAction></Alert> : null}
        <ScrollArea className="min-h-0 flex-1" hideScrollbars={false}>
          {settingsDirectoryOpen ? (
            <div className="mx-auto w-full max-w-3xl px-1 pb-8" data-testid="bot-settings-directory-view">
              <BotSettingsDirectory onSelect={openWorkspaceSection} />
            </div>
          ) : (
            <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-1 pb-8">
              <BotWorkspacePanels controller={controller} bot={selectedBot} environmentId={controller.environmentId} activeSection={activeSection} pendingAction={null} machines={machines} onReload={async () => { await useBotsStore.getState().reload(); const selected = useBotsStore.getState().controller.selectedBotId; if (selected !== null) await useBotsStore.getState().refreshSelectedBot(); }} />
            </div>
          )}
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}
