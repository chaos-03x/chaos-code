import type { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { botMascotAvatarKey } from "@t3tools/client-runtime/bots";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { SidebarGroup } from "../ui/sidebar";
import {
  BotMascotCoordinatorContext,
  botMascotStateFromSummary,
  botMascotWorkerActionCorrelation,
  botMascotWorkerAvatarId,
  buildBotMascotObservedEvents,
  useBotMascotEventCoordinator,
  useBotMascotReducedMotion,
} from "./BotMascot";
import {
  BotCreateDialog,
  type BotCreateModelOption,
  type BotCreateProjectOption,
} from "./BotCreateDialog";
import { BotTopBar } from "./BotTopBar";
import { botChatDisplayTitle } from "./botChatLabel";
import { submitBotCreateOnce } from "./botCreateFlow";
import { confirmDiscardBotDraft, hasNonProfileBotDraft } from "./botDraftGuard";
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
  const [createdBotId, setCreatedBotId] = useState<BotId | null>(null);
  const [handoffSubmitting, setHandoffSubmitting] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const reducedMotion = useBotMascotReducedMotion();
  const controller = bots.controller;
  const coordinatorEnvironmentId = bots.environmentId === null ? null : String(bots.environmentId);
  const coordinatorEvents =
    coordinatorEnvironmentId === null
      ? []
      : controller.shell.bots.flatMap((bot) => {
          const selected =
            controller.selectedBotId !== null &&
            String(controller.selectedBotId) === String(bot.id);
          const actions = selected ? controller.actions : [];
          const correlationByWorkerId = botMascotWorkerActionCorrelation(actions);
          const workers = controller.shell.workers
            .filter((worker) => worker.botId === bot.id)
            .flatMap((worker) => {
              const threadId = worker.threadId;
              if (typeof threadId !== "string" || threadId.length === 0) return [];
              const key = `${worker.environmentId}:${threadId}`;
              const workerId = controller.workerIds[key] ?? null;
              const run = controller.workerRuns[key];
              const correlation =
                workerId === null ? undefined : correlationByWorkerId.get(workerId);
              return [
                {
                  avatarId: botMascotWorkerAvatarId(
                    String(worker.environmentId),
                    threadId,
                    workerId,
                  ),
                  workerId,
                  botId: String(bot.id),
                  environmentId: String(worker.environmentId),
                  threadId,
                  itemId: correlation?.itemId ?? null,
                  delegationId: correlation?.delegationId ?? null,
                  dispatchRefId: correlation?.dispatchRefId ?? null,
                  controlState: worker.controlState,
                  status: worker.status,
                  runStatus: run?.runStatus,
                  latestRunId: run?.latestRunId ?? null,
                },
              ];
            });
          return buildBotMascotObservedEvents({
            environmentId: coordinatorEnvironmentId,
            botId: String(bot.id),
            botStatus: bot.status,
            workers,
            actions,
            items: selected
              ? controller.shell.items.map((item) => ({ id: item.id, status: item.status }))
              : [],
            waits: selected
              ? controller.waits.map((wait) => ({ waitId: wait.waitId, status: wait.status }))
              : [],
            workerIdByThreadKey: controller.workerIds,
          });
        });
  const coordinatorBots: Array<{
    readonly environmentId: string;
    readonly botId: string;
    readonly state: ReturnType<typeof botMascotStateFromSummary>;
    readonly activity: "focus";
  }> = [];
  const coordinatorBotKeys = new Set<string>();
  if (coordinatorEnvironmentId !== null) {
    for (const bot of controller.shell.bots) {
      const botId = String(bot.id);
      const key = botMascotAvatarKey(coordinatorEnvironmentId, botId);
      coordinatorBotKeys.add(key);
      coordinatorBots.push({
        environmentId: coordinatorEnvironmentId,
        botId,
        state: botMascotStateFromSummary({
          status: bot.status,
          needsYou: bot.needsYou,
          working: bot.working,
        }),
        activity: "focus",
      });
    }
  }
  for (const entry of bots.aggregatedBots) {
    const environmentId = String(entry.environmentId);
    const botId = String(entry.bot.id);
    const key = botMascotAvatarKey(environmentId, botId);
    if (coordinatorBotKeys.has(key)) continue;
    coordinatorBotKeys.add(key);
    coordinatorBots.push({
      environmentId,
      botId,
      state: botMascotStateFromSummary({
        status: entry.bot.status,
        needsYou: entry.bot.needsYou,
        working: entry.bot.working,
      }),
      activity: "focus",
    });
  }
  const coordinatorVisibleAvatars = [
    ...new Set([
      ...(coordinatorEnvironmentId === null
        ? []
        : controller.shell.bots.map((bot) =>
            botMascotAvatarKey(coordinatorEnvironmentId, String(bot.id)),
          )),
      ...bots.aggregatedBots.map((entry) =>
        botMascotAvatarKey(String(entry.environmentId), String(entry.bot.id)),
      ),
    ]),
  ];
  const coordinatorSnapshot = useBotMascotEventCoordinator({
    enabled: bots.botsSupported && coordinatorEnvironmentId !== null,
    environmentId: coordinatorEnvironmentId,
    hydrateKey: `${controller.selectedBotId ?? ""}|${controller.selectedBot !== null ? "workspace" : "empty"}`,
    bots: coordinatorBots,
    visibleAvatars: coordinatorVisibleAvatars,
    events: coordinatorEvents,
    reducedMotion,
  });
  const coordinatorLookup = {
    environmentId: coordinatorEnvironmentId,
    snapshot: coordinatorSnapshot,
  };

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
  const botCapableEnvironmentKeys = new Set(
    bots.machines.map((machine) => String(machine.environmentId)),
  );
  const botCreateProjects: ReadonlyArray<BotCreateProjectOption> = projects
    .filter(
      (project) =>
        project.isScratch !== true && botCapableEnvironmentKeys.has(String(project.environmentId)),
    )
    .map((project) => ({
      projectId: project.id,
      name: project.title,
      environmentId: project.environmentId,
    }));
  const workerCount = bots.controller.shell.workers.length;
  const chatLabelByBotId = new Map<string, string>();
  const labelForBot = (botId: string): string => {
    const binding = Object.values(controller.threadBindings).find(
      (entry) => String(entry.botId) === botId && entry.chatKind === "home",
    );
    const selectedHome =
      controller.selectedBotId !== null && String(controller.selectedBotId) === botId
        ? controller.selectedHomeChat
        : null;
    return (
      botChatDisplayTitle(binding?.title) ??
      botChatDisplayTitle(selectedHome?.title) ??
      gt`Home chat`
    );
  };
  for (const bot of controller.shell.bots) {
    chatLabelByBotId.set(String(bot.id), labelForBot(String(bot.id)));
  }
  for (const entry of bots.aggregatedBots) {
    const key = String(entry.bot.id);
    if (!chatLabelByBotId.has(key)) chatLabelByBotId.set(key, labelForBot(key));
  }

  return (
    <BotMascotCoordinatorContext.Provider value={coordinatorLookup}>
      <BotTopBar
        bots={bots.controller.shell.bots}
        botEntries={bots.aggregatedBots.length > 0 ? bots.aggregatedBots : undefined}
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
        chatLabelByBotId={chatLabelByBotId}
        onToggleFolderCollapsed={(folder) => {
          void useBotsStore.getState().upsertFolder({
            folderId: folder.folderId,
            name: folder.name,
            collapsed: !folder.collapsed,
          });
        }}
        onSelectBot={(botId, entryEnvironmentId) => {
          void (async () => {
            const scope =
              bots.selectedBotId === null
                ? undefined
                : { environmentId: bots.environmentId, botId: String(bots.selectedBotId) };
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
            const targetEnv = entryEnvironmentId ?? bots.environmentId;
            const opened =
              targetEnv === null
                ? await useBotsStore.getState().openBotHomeThread(botId)
                : await useBotsStore.getState().selectBotInEnvironment(targetEnv, botId);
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
        defaultEnvironmentId={bots.environmentId}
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
          if (open) {
            setBotCreateError(null);
            setCreatedBotId(null);
          } else {
            setCreatedBotId(null);
            bots.closeCreateDialog();
          }
        }}
        onSubmit={(input) => {
          setBotCreateSubmitting(true);
          setBotCreateError(null);
          return (async () => {
            const flow = await submitBotCreateOnce(input, {
              createdBotId,
              createBot: (nextInput) => useBotsStore.getState().createBot(nextInput),
              openBotHome: (botId) => useBotsStore.getState().openBotHomeThread(botId),
              createdChatErrorMessage: (message) =>
                gt`The Bot was created, but its chat could not be prepared. ${{ message }}`,
            });
            if (flow.botId !== null) setCreatedBotId(flow.botId);
            if (!flow.ok) {
              setBotCreateError(flow.message);
              return { ok: false, error: flow.message };
            }
            if (flow.opened.kind === "ready") onOpenThread(flow.opened.threadRef);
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
    </BotMascotCoordinatorContext.Provider>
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
