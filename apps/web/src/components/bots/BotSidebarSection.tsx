import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ScopedThreadRef,
  ServerProviderModel,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { SidebarGroup } from "../ui/sidebar";
import {
  BotCreateDialog,
  type BotCreateModelOption,
  type BotCreateProjectOption,
} from "./BotCreateDialog";
import { BotTopBar } from "./BotTopBar";
import { BotWorkerList } from "./BotWorkerList";
import { HandToBotDialog } from "./HandToBotDialog";
import { useBotsController, useBotsStore } from "./useBotsController";

export interface BotSidebarProjectOption {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly isScratch?: true | undefined;
}

export interface BotSidebarProviderEntry {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly models: ReadonlyArray<
    Pick<ServerProviderModel, "slug" | "name" | "supportsTextGeneration">
  >;
}

export interface BotSidebarSectionProps {
  readonly routeThreadRef: ScopedThreadRef | null;
  readonly routeThreadTitle: string | null;
  readonly projectsHeader: ReactNode;
  readonly projects: ReadonlyArray<BotSidebarProjectOption>;
  readonly providerEntriesByEnvironment: ReadonlyMap<
    string,
    ReadonlyMap<string, BotSidebarProviderEntry>
  >;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}

/**
 * Bot Dock + flush sidebar view tabs + Bot dialogs. Isolated from `Sidebar.tsx` so Bot state
 * updates never re-render native thread rows.
 */
export function BotSidebarSection({
  routeThreadRef,
  routeThreadTitle,
  projectsHeader,
  projects,
  providerEntriesByEnvironment,
  onOpenThread,
}: BotSidebarSectionProps) {
  const gt = useGT();
  const bots = useBotsController();
  const routeThreadKey = routeThreadRef === null ? null : scopedThreadKey(routeThreadRef);
  const activeThreadIsBotBound = useBotsStore(
    (state) =>
      routeThreadKey !== null && state.controller.threadBindings[routeThreadKey] !== undefined,
  );
  const [botCreateSubmitting, setBotCreateSubmitting] = useState(false);
  const [botCreateError, setBotCreateError] = useState<string | null>(null);
  const [handoffSubmitting, setHandoffSubmitting] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);

  if (!bots.botsSupported) return <>{projectsHeader}</>;

  const environmentKey = bots.environmentId === null ? null : String(bots.environmentId);
  const providerEntries =
    environmentKey === null ? undefined : providerEntriesByEnvironment.get(environmentKey);
  const botModelOptions: ReadonlyArray<BotCreateModelOption> = [
    ...(providerEntries?.values() ?? []),
  ]
    .filter((entry) => entry.enabled)
    .flatMap((entry) =>
      entry.models
        .filter((model) => model.supportsTextGeneration !== false)
        .map((model) => ({
          value: `${entry.instanceId}::${model.slug}`,
          label: `${entry.displayName} · ${model.name}`,
          selection: {
            instanceId: entry.instanceId,
            model: model.slug,
          } satisfies ModelSelection,
        })),
    );
  const botCreateProjects: ReadonlyArray<BotCreateProjectOption> = projects
    .filter(
      (project) =>
        project.isScratch !== true &&
        environmentKey !== null &&
        String(project.environmentId) === environmentKey,
    )
    .map((project) => ({ projectId: project.id, name: project.title }));
  const workerCount = bots.controller.shell.workers.length;

  return (
    <>
      <BotTopBar
        bots={bots.controller.shell.bots}
        activeBotId={bots.selectedBotId}
        globalNeedsYou={bots.controller.globalNeedsYou}
        machines={bots.machines}
        environmentId={bots.environmentId}
        status={bots.controller.status}
        disabled={bots.controller.disabled}
        error={bots.controller.error}
        busy={bots.controller.busy}
        activeThreadLabel={routeThreadTitle}
        activeThreadIsBotBound={activeThreadIsBotBound}
        folders={bots.controller.folders}
        onSelectEnvironment={bots.setEnvironment}
        onToggleFolderCollapsed={(folder) => {
          void useBotsStore.getState().upsertFolder({
            folderId: folder.folderId,
            name: folder.name,
            collapsed: !folder.collapsed,
          });
        }}
        onSelectBot={(botId) => {
          void (async () => {
            const opened = await useBotsStore.getState().openBotHomeThread(botId);
            if (opened.kind === "ready") {
              onOpenThread(opened.threadRef);
            } else if (opened.kind === "error") {
              useBotsStore.getState().setNotice(opened.message);
            }
          })();
        }}
        onCreateBot={() => {
          setBotCreateError(null);
          bots.openCreateDialog();
        }}
        onHandToBot={
          routeThreadRef === null || activeThreadIsBotBound
            ? undefined
            : () => {
                setHandoffError(null);
                bots.openHandToBot(routeThreadRef, routeThreadTitle);
              }
        }
        onRetry={() => void bots.reload()}
      />
      <div
        role="tablist"
        aria-label={gt`Sidebar view`}
        className="mx-2 flex flex-none items-stretch gap-1 border-sidebar-border border-b"
      >
        <button
          type="button"
          role="tab"
          aria-selected={bots.view === "projects"}
          onClick={() => bots.setView("projects")}
          className={cn(
            "-mb-px border-b-2 px-2 pt-1.5 pb-1.5 text-xs transition-colors",
            bots.view === "projects"
              ? "border-foreground font-medium text-sidebar-foreground"
              : "border-transparent text-sidebar-muted-foreground hover:text-sidebar-foreground",
          )}
        >
          <T>Projects</T>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={bots.view === "workers"}
          onClick={() => bots.setView("workers")}
          className={cn(
            "-mb-px inline-flex items-center gap-1 border-b-2 px-2 pt-1.5 pb-1.5 text-xs transition-colors",
            bots.view === "workers"
              ? "border-foreground font-medium text-sidebar-foreground"
              : "border-transparent text-sidebar-muted-foreground hover:text-sidebar-foreground",
          )}
        >
          <T>Workers</T>
          {workerCount > 0 ? (
            <span className="rounded-sm bg-sidebar-control-surface px-1 text-3xs tabular-nums">
              {workerCount}
            </span>
          ) : null}
        </button>
      </div>
      {bots.view === "projects" ? projectsHeader : null}
      <BotCreateDialog
        open={bots.ui.createDialogOpen}
        templates={bots.controller.templates}
        customTemplates={bots.controller.customTemplates}
        onLoadCustomTemplates={() => useBotsStore.getState().loadCustomTemplates()}
        machines={bots.machines}
        projects={botCreateProjects}
        modelOptions={botModelOptions}
        submitting={botCreateSubmitting}
        disabled={
          bots.environmentId === null ||
          bots.controller.disabled ||
          bots.controller.status === "unavailable"
        }
        error={botCreateError}
        onOpenChange={(open) => {
          if (open) setBotCreateError(null);
          else bots.closeCreateDialog();
        }}
        onSubmit={(input) => {
          setBotCreateSubmitting(true);
          setBotCreateError(null);
          return (async () => {
            const result = await useBotsStore.getState().createBot(input);
            if (!result.ok) {
              setBotCreateError(result.error.message);
              return { ok: false, error: result.error.message };
            }
            const opened = await useBotsStore.getState().openBotHomeThread(result.value.bot.botId);
            if (opened.kind === "ready") onOpenThread(opened.threadRef);
            else if (opened.kind === "error") {
              setBotCreateError(opened.message);
              return { ok: false, error: opened.message };
            }
            return { ok: true };
          })().finally(() => setBotCreateSubmitting(false));
        }}
      />
      <HandToBotDialog
        open={bots.ui.handToBotOpen}
        bots={bots.controller.shell.bots}
        machines={bots.machines}
        environmentId={bots.environmentId}
        sourceThread={bots.ui.handToBotThread}
        sourceThreadTitle={bots.ui.handToBotThreadTitle}
        submitting={handoffSubmitting}
        error={handoffError}
        onOpenChange={(open) => {
          if (open) setHandoffError(null);
          else bots.closeHandToBot();
        }}
        onSelectEnvironment={bots.setEnvironment}
        onCreateBot={() => {
          bots.closeHandToBot();
          setBotCreateError(null);
          bots.openCreateDialog();
        }}
        onSubmit={(input) => {
          setHandoffSubmitting(true);
          setHandoffError(null);
          return (async () => {
            const result = await useBotsStore.getState().submitHandoff(input);
            if (!result.ok) {
              setHandoffError(result.error.message);
              return { ok: false, error: result.error.message };
            }
            return { ok: true };
          })().finally(() => setHandoffSubmitting(false));
        }}
      />
    </>
  );
}

export interface BotSidebarWorkersProps {
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}

/** Switches the Bot Workers view without subscribing Sidebar.tsx to Bot state. */
export function BotSidebarWorkers({ onOpenThread }: BotSidebarWorkersProps) {
  const controller = useBotsStore((state) => state.controller);
  const ui = useBotsStore((state) => state.ui);
  const machines = useBotsStore((state) => state.machines);
  const botCapable = useBotsStore((state) => state.botCapableEnvironmentIds);
  if (botCapable === null || botCapable.length === 0) return null;
  const environmentLabels = new Map(
    machines.map((machine) => [machine.environmentId, machine.label] as const),
  );
  return (
    <SidebarGroup className="flex-1" role="presentation">
      <BotWorkerList
        workers={controller.shell.workers}
        controls={controller.threadControls}
        bots={controller.shell.bots}
        query={ui.workerQuery}
        status={controller.status}
        disabled={controller.disabled}
        error={controller.error}
        scanning={controller.workerScanning}
        workerError={controller.workerError}
        busy={controller.busy}
        environmentLabels={environmentLabels}
        onQueryChange={(query) => useBotsStore.getState().setWorkerQuery(query)}
        onRetry={() => void useBotsStore.getState().reload()}
        onScan={() => {
          if (controller.workerScanKey === null) return;
          void useBotsStore.getState().scanWorkers(`${controller.workerScanKey}:manual`);
        }}
        onTakeOver={(worker) => {
          void useBotsStore.getState().takeOverThread(worker);
        }}
        onHandBack={(worker, control) => {
          void useBotsStore.getState().handBackThread(worker, control);
        }}
        onStopWorker={(worker) => {
          const workerId = controller.workerIds[`${worker.environmentId}:${worker.threadId}`];
          if (workerId === undefined) return;
          void useBotsStore.getState().stopWorker({
            botId: worker.botId,
            workerId,
            environmentId: worker.environmentId,
            threadId: worker.threadId,
          });
        }}
        onOpenThread={(worker) => {
          if (typeof worker.threadId !== "string" || worker.threadId.length === 0) return;
          onOpenThread({
            environmentId: worker.environmentId,
            threadId: worker.threadId,
          });
        }}
      />
    </SidebarGroup>
  );
}
