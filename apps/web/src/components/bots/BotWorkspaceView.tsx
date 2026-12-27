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
import { cn } from "~/lib/utils";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { BotMachineSwitcher } from "./BotHomePanel";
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

function statusBadge(bot: BotSummary) {
  if (bot.status === "active")
    return (
      <Badge size="sm" variant="success">
        <T>Active</T>
      </Badge>
    );
  if (bot.status === "paused")
    return (
      <Badge size="sm" variant="warning">
        <T>Paused</T>
      </Badge>
    );
  return (
    <Badge size="sm" variant="secondary">
      <T>Archived</T>
    </Badge>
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
      <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs">
        <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{gt`Chat is ready in its thread.`}</span>
        <Button size="micro" variant="outline" disabled={disabled} data-testid="bot-chat-open-thread" onClick={onOpen}>{gt`Open thread`}</Button>
      </div>
    );
  }
  const state = chat.locationState ?? null;
  return (
    // prettier-ignore
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs">
      <span className="text-muted-foreground" data-testid="bot-chat-thread-state">
        {state === "closed" ? gt`This chat is closed.` : state === "preparing" ? gt`Preparing this chat…` : state === "failed" ? gt`This chat could not start.` : gt`This chat is not ready yet.`}
      </span>
      {chat.status === "open" ? <Button size="micro" variant="outline" disabled={disabled} data-testid="bot-chat-thread-retry" onClick={onRetry}><RefreshCwIcon />{gt`Retry`}</Button> : null}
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
          <Button size="sm" variant="outline" data-testid="bot-preparing-settings" onClick={() => useBotsStore.getState().openWorkspace()}>{gt`Open settings`}</Button>
          <Button size="sm" variant="ghost-muted" onClick={leave}><ArrowLeftIcon />{gt`Back to threads`}</Button>
        </div>
      </div>
    </SidebarInset>
  );
}

const SETTINGS_SECTIONS: ReadonlyArray<BotWorkspaceSection> = [
  "general",
  "memory",
  "automations",
  "connectors",
  "groups",
  "backup",
];

export function botWorkspacePanelKeys(botId: BotId) {
  return {
    general: `general:${botId}`,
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
  onPause,
  onCopy,
  onDelete,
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
  const keys = botWorkspacePanelKeys(bot.botId);
  return (
    // prettier-ignore
    <>
      {activeSection === "general" ? <BotMachineAuthorityPanel key={keys.general} controller={controller} bot={bot} environmentId={environmentId} machines={machines} pendingAction={pendingAction} onPause={onPause} onCopy={onCopy} onDelete={onDelete} includeAuthority={false} includeDiagnostics={false} includeUndelivered={false} /> : null}
      {activeSection === "memory" ? <BotMemoryPanel key={keys.memory} controller={controller} botId={bot.botId} environmentId={environmentId} /> : null}
      {activeSection === "automations" ? <BotAutomationsPanel key={keys.automations} controller={controller} botId={bot.botId} /> : null}
      {activeSection === "connectors" ? <BotConnectorsPanel key={keys.connectors} controller={controller} botId={bot.botId} /> : null}
      {activeSection === "groups" ? <BotGroupChatPanel key={keys.groups} controller={controller} /> : null}
      {activeSection === "backup" ? <BotBackupImportPanel key={keys.backup} controller={controller} botId={bot.botId} onReload={onReload} /> : null}
      <UndeliveredResultsPanel key={keys.undelivered} controller={controller} />
      <HomeAuthorityPanel key={keys.homeAuthority} controller={controller} botId={bot.botId} environmentId={environmentId} machines={machines} />
      <DiagnosticsDisclosure key={keys.diagnostics} controller={controller} botId={bot.botId} />
    </>
  );
}

function sectionLabel(gt: ReturnType<typeof useGT>, section: BotWorkspaceSection): string {
  switch (section) {
    case "general":
      return gt`General`;
    case "memory":
      return gt`SOUL & Memory`;
    case "automations":
      return gt`Automations`;
    case "connectors":
      return gt`Connectors`;
    case "groups":
      return gt`Groups`;
    case "backup":
      return gt`Backup & Import`;
  }
}

export function BotWorkspaceView() {
  const gt = useGT();
  const controller = useBotsStore((state) => state.controller);
  const ui = useBotsStore((state) => state.ui);
  const machines = useBotsStore((state) => state.machines);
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
          <Button size="sm" variant="outline" onClick={() => void useBotsStore.getState().closeWorkspace()}><ArrowLeftIcon />{gt`Back`}</Button>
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
  return (
    // prettier-ignore
    <SidebarInset {...areaProps} data-testid="bot-workspace" className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh" role="main">
      <WorkspacePageHeader electron={isElectron} className="gap-2">
        <Button size="sm" variant="ghost-muted" aria-label={gt`Back to Bot`} data-testid="bot-workspace-back" onClick={() => { const store = useBotsStore.getState(); store.closeWorkspace(); store.clearPreparingBot(); }}><ArrowLeftIcon />{gt`Back`}</Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <BotAvatar bot={selectedBotSummary} className="size-7 rounded-lg text-sm" />
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-2"><h1 className="truncate font-semibold text-sm">{selectedBot.name}</h1>{statusBadge(selectedBotSummary)}</div>
            <span className="truncate text-muted-foreground text-xs">{selectedBot.projectBindings.length > 0 ? gt`${{ count: selectedBot.projectBindings.length }} projects` : gt`No projects yet`}</span>
          </div>
        </div>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-(--workspace-gutter-start) pr-(--workspace-gutter-end) pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-border border-b pb-2">
          <div role="tablist" aria-label={gt`Bot settings sections`} className="flex flex-wrap gap-1">
            {SETTINGS_SECTIONS.map((section) => (
              <button key={section} type="button" role="tab" aria-selected={activeSection === section} onClick={() => useBotsStore.getState().setWorkspaceSection(section)} className={cn("flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors", activeSection === section ? "bg-foreground/[0.08] font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>{sectionLabel(gt, section)}</button>
            ))}
          </div>
          <div className="min-w-0"><BotMachineSwitcher controller={controller} botId={selectedBot.botId} machines={machines} compact /></div>
        </div>
        {controller.notice !== null ? <Alert variant="info" size="compact" data-testid="bot-workspace-notice"><CircleAlertIcon /><AlertDescription>{controller.notice}</AlertDescription><AlertAction><Button size="icon-micro" variant="ghost-muted" aria-label={gt`Dismiss notice`} onClick={() => useBotsStore.getState().setNotice(null)}><XIcon /></Button></AlertAction></Alert> : null}
        {controller.status === "error" && controller.error !== null ? <Alert variant="error" size="compact"><CircleAlertIcon /><AlertDescription>{controller.error}</AlertDescription><AlertAction><Button size="micro" variant="ghost-muted" onClick={() => void useBotsStore.getState().reload()}><RefreshCwIcon />{gt`Retry`}</Button></AlertAction></Alert> : null}
        <ScrollArea className="min-h-0 flex-1" hideScrollbars={false}>
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-1 pb-8">
            <BotWorkspacePanels controller={controller} bot={selectedBot} environmentId={controller.environmentId} activeSection={activeSection} pendingAction={null} machines={machines} onReload={async () => { await useBotsStore.getState().reload(); const selected = useBotsStore.getState().controller.selectedBotId; if (selected !== null) await useBotsStore.getState().refreshSelectedBot(); }} />
          </div>
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}
