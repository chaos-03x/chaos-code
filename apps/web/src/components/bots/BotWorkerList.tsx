import type { BotId, BotWorkerControlState } from "@t3tools/contracts/botMcp";
import type { BotSummary, BotWorkerSummary } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  botMascotAvatarKey,
  isBotWorkerActiveRunStatus,
  type BotMascotActivity,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  CircleAlertIcon,
  ExternalLinkIcon,
  HandIcon,
  RefreshCwIcon,
  SearchIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";

import { readThreadTurnItems } from "~/state/entities";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import {
  BotMascot,
  BotMascotTransferHost,
  botMascotStarTransferringFromStar,
  botMascotStateFromWorkerStatus,
  botMascotWorkerActionCorrelation,
  botMascotWorkerAvatarId,
  buildBotMascotObservedEvents,
  resolveBotMascotActivityFromTurnItems,
  useBotMascotEventCoordinator,
  useBotMascotReducedMotion,
} from "./BotMascot";
import { BotStatusDotText, type BotStatusTone } from "./botPanelPrimitives";
import {
  botChatThreadRef,
  type BotRpcStatus,
  type BotThreadControlView,
  type BotWorkerRunStatus,
  type BotWorkerRunView,
  hasBotThreadId,
  useBotsStore,
} from "./useBotsController";

export interface BotWorkerListProps {
  readonly workers: ReadonlyArray<BotWorkerSummary>;
  readonly controls: ReadonlyArray<BotThreadControlView>;
  /** Real native run state per `environmentId:threadId`, separate from thread control. */
  readonly runs?: Readonly<Record<string, BotWorkerRunView>> | undefined;
  readonly bots: ReadonlyArray<BotSummary>;
  readonly query: string;
  readonly status: BotRpcStatus;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly scanning: boolean;
  readonly workerError: string | null;
  readonly busy: boolean;
  readonly environmentConnecting?: boolean | undefined;
  readonly environmentLabels?: ReadonlyMap<EnvironmentId, string> | undefined;
  /** Wire worker ids per `environmentId:threadId`; defaults to the store's latest scan. */
  readonly workerIds?: Readonly<Record<string, string>> | undefined;
  readonly onQueryChange: (query: string) => void;
  readonly onRetry: () => void;
  readonly onScan: () => void;
  readonly onTakeOver: (worker: BotWorkerSummary) => void;
  readonly onHandBack: (worker: BotWorkerSummary, control: BotThreadControlView) => void;
  readonly onStopWorker?: ((worker: BotWorkerSummary) => void) | undefined;
  readonly onOpenThread?: ((worker: BotWorkerSummary) => void) | undefined;
}

function isTransientEnvironmentNotConnected(message: string): boolean {
  return message.trim().toLowerCase().includes("selected environment is not connected");
}

export function filterWorkersByQuery(
  workers: ReadonlyArray<BotWorkerSummary>,
  query: string,
): BotWorkerSummary[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...workers];
  return workers.filter((worker) => {
    const text = [
      worker.title ?? "",
      worker.botId,
      worker.threadId,
      worker.environmentId,
      worker.status,
      worker.controlState,
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

const controlKey = (environmentId: string, threadId: string) => `${environmentId}:${threadId}`;

export function workerRunStatusVariant(
  status: BotWorkerRunStatus | string | null | undefined,
): "secondary" | "warning" | "success" | "error" | "outline" {
  switch (status) {
    case "running":
      return "secondary";
    case "waiting":
      return "warning";
    case "idle":
    case "completed":
      return "success";
    case "failed":
      return "error";
    default:
      return "outline";
  }
}

function workerRunStatusTone(
  status: BotWorkerRunStatus | string | null | undefined,
): BotStatusTone {
  switch (workerRunStatusVariant(status)) {
    case "warning":
      return "warning";
    case "success":
      return "success";
    case "error":
      return "destructive";
    default:
      return "muted";
  }
}

export function workerControlStateLabel(
  gt: ReturnType<typeof useGT>,
  state: BotWorkerControlState,
): string {
  switch (state) {
    case "bot_managed":
      return gt`Bot managed`;
    case "user_taken_over":
      return gt`Taken over`;
    case "user_owned":
      return gt`User owned`;
  }
}

export type BotWorkerDisplayStatus = "running" | "waiting" | "taken_over" | "completed" | "failed";

export function workerDisplayStatus(input: {
  readonly controlState: BotWorkerControlState;
  readonly runStatus: BotWorkerRunStatus | string | null | undefined;
  readonly workerStatus: string | null | undefined;
}): BotWorkerDisplayStatus {
  if (input.controlState === "user_taken_over") return "taken_over";
  switch (input.runStatus) {
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "completed":
    case "idle":
      return "completed";
    case "failed":
      return "failed";
    default:
      break;
  }
  switch (input.workerStatus) {
    case "waiting":
    case "needs_you":
      return "waiting";
    case "completed":
    case "cancelled":
      return "completed";
    case "failed":
      return "failed";
    default:
      return "running";
  }
}

function nativeRunStatusLabel(
  gt: ReturnType<typeof useGT>,
  runStatus: BotWorkerRunStatus | string | null | undefined,
  fallbackStatus: string | null | undefined,
): string {
  const raw =
    runStatus === "unknown" || runStatus === null || runStatus === undefined
      ? fallbackStatus
      : runStatus;
  switch (raw) {
    case "running":
      return gt`Running`;
    case "waiting":
    case "needs_you":
      return gt`Waiting`;
    case "failed":
      return gt`Failed`;
    case "completed":
    case "idle":
    case "cancelled":
      return gt`Completed`;
    default:
      return gt`Running`;
  }
}

export function workerModelBranchMeta(
  worker: BotWorkerSummary,
  bot: BotSummary | undefined,
  environmentLabel: string,
  options?: { readonly includeBotName?: boolean },
): { readonly model: string; readonly branch: string } {
  const extra = worker as BotWorkerSummary & {
    readonly model?: string;
    readonly branch?: string;
  };
  const model =
    extra.model?.trim() ||
    (options?.includeBotName === true ? bot?.name?.trim() : undefined) ||
    "Bot";
  const branch = extra.branch?.trim() || environmentLabel.trim();
  return { model, branch };
}

export function BotWorkerList({
  workers,
  controls,
  runs,
  bots,
  query,
  status,
  disabled,
  error,
  scanning,
  workerError,
  busy,
  environmentConnecting,
  environmentLabels,
  workerIds,
  onQueryChange,
  onRetry,
  onScan,
  onTakeOver,
  onHandBack,
  onStopWorker,
  onOpenThread,
}: BotWorkerListProps) {
  const gt = useGT();
  const storeRuns = useBotsStore((state) => state.controller.workerRuns);
  const storeWorkerIds = useBotsStore((state) => state.controller.workerIds);
  const storeEnvironmentId = useBotsStore((state) => state.controller.environmentId);
  const storeSelectedBotId = useBotsStore((state) => state.controller.selectedBotId);
  const storeWorkspaceLoaded = useBotsStore(
    (state) => state.controller.selectedBotId !== null && state.controller.selectedBot !== null,
  );
  const storeActions = useBotsStore((state) => state.controller.actions);
  const storeHomeChat = useBotsStore((state) => state.controller.selectedHomeChat);
  const storeThreadBindings = useBotsStore((state) => state.controller.threadBindings);
  const storeMachineResetKey = useBotsStore((state) => {
    const coordinator = state.controller.coordinatorState;
    return coordinator === null
      ? ""
      : `${String(coordinator.activeMachineId)}|${coordinator.status}|${coordinator.pendingSwitchId ?? ""}`;
  });
  const storeItems = useBotsStore((state) => state.controller.shell.items);
  const storeWaits = useBotsStore((state) => state.controller.waits);
  const reducedMotion = useBotMascotReducedMotion();
  const runsByKey = runs ?? storeRuns;
  const workerIdsByKey = workerIds ?? storeWorkerIds;
  const botById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const controlByKey = new Map(
    controls.flatMap((control) => {
      const threadId = control.threadId;
      return threadId === null
        ? []
        : [[controlKey(control.environmentId, threadId), control] as const];
    }),
  );
  const filtered = filterWorkersByQuery(workers, query).filter((worker) =>
    hasBotThreadId(worker.threadId),
  );
  const groupOrder: BotId[] = [];
  const groupedWorkers = new Map<BotId, BotWorkerSummary[]>();
  for (const bot of bots) {
    groupOrder.push(bot.id);
    groupedWorkers.set(bot.id, []);
  }
  for (const worker of filtered) {
    const existing = groupedWorkers.get(worker.botId);
    if (existing === undefined) {
      groupOrder.push(worker.botId);
      groupedWorkers.set(worker.botId, [worker]);
    } else {
      existing.push(worker);
    }
  }
  const groups = groupOrder
    .map((botId) => ({
      botId,
      bot: botById.get(botId),
      rows: groupedWorkers.get(botId) ?? [],
    }))
    .filter((group) => group.rows.length > 0);
  const unavailable = disabled || status === "unavailable";
  const rawLoadError = status === "error" && error !== null;
  const loadError =
    rawLoadError &&
    !(
      error !== null &&
      isTransientEnvironmentNotConnected(error) &&
      environmentConnecting === true
    );
  const empty =
    filtered.length === 0 && !scanning && !unavailable && !loadError && workerError === null;
  const coordinatorEnvironmentId =
    storeEnvironmentId !== null
      ? String(storeEnvironmentId)
      : String(workers[0]?.environmentId ?? "environment");
  const workerAvatarIdFor = (worker: BotWorkerSummary): string | null => {
    const threadId = worker.threadId;
    if (!hasBotThreadId(threadId)) return null;
    const key = controlKey(worker.environmentId, threadId);
    return botMascotWorkerAvatarId(
      String(worker.environmentId),
      String(threadId),
      workerIdsByKey[key] ?? null,
    );
  };
  const observedWorkersByBot = new Map<
    BotId,
    Array<{
      readonly avatarId: string;
      readonly workerId: string | null;
      readonly botId: string;
      readonly environmentId: string;
      readonly threadId: string;
      readonly controlState: BotWorkerControlState;
      readonly status: BotWorkerSummary["status"];
      readonly runStatus: BotWorkerRunStatus | undefined;
      readonly latestRunId: string | null;
    }>
  >();
  for (const worker of filtered) {
    const threadId = worker.threadId;
    if (!hasBotThreadId(threadId)) continue;
    const key = controlKey(worker.environmentId, threadId);
    const run = runsByKey[key];
    const avatarId = workerAvatarIdFor(worker);
    if (avatarId === null) continue;
    const list = observedWorkersByBot.get(worker.botId) ?? [];
    list.push({
      avatarId,
      workerId: workerIdsByKey[key] ?? null,
      botId: String(worker.botId),
      environmentId: String(worker.environmentId),
      threadId: String(threadId),
      controlState: worker.controlState,
      status: worker.status,
      runStatus: run?.runStatus,
      latestRunId: run?.latestRunId ?? null,
    });
    observedWorkersByBot.set(worker.botId, list);
  }
  const observedEvents = groups.flatMap(({ botId }) => {
    const selected = storeSelectedBotId !== null && String(storeSelectedBotId) === String(botId);
    const correlationByWorkerId = botMascotWorkerActionCorrelation(selected ? storeActions : []);
    return buildBotMascotObservedEvents({
      environmentId: coordinatorEnvironmentId,
      botId: String(botId),
      workers: (observedWorkersByBot.get(botId) ?? []).map((worker) => {
        const correlation =
          worker.workerId === null ? undefined : correlationByWorkerId.get(worker.workerId);
        return {
          ...worker,
          itemId: correlation?.itemId ?? null,
          delegationId: correlation?.delegationId ?? null,
          dispatchRefId: correlation?.dispatchRefId ?? null,
        };
      }),
      actions: selected ? storeActions : [],
      items: selected ? storeItems.map((item) => ({ id: item.id, status: item.status })) : [],
      waits: selected
        ? storeWaits.map((wait) => ({ waitId: wait.waitId, status: wait.status }))
        : [],
      workerIdByThreadKey: workerIdsByKey,
    });
  });
  const coordinatorBots: Array<{
    readonly environmentId: string;
    readonly botId: string;
    readonly state: BotMascotState;
    readonly activity: BotMascotActivity;
  }> = [];
  const visibleAvatars: string[] = [];
  const groupMeta = groups.map(({ botId, bot, rows }) => {
    const hasActiveRow = rows.some((row) => {
      const threadId = row.threadId;
      if (!hasBotThreadId(threadId)) return false;
      const run = runsByKey[controlKey(row.environmentId, threadId)];
      return (
        isBotWorkerActiveRunStatus(run?.runStatus ?? "unknown") ||
        (run?.runStatus === "unknown" &&
          (row.status === "running" || row.status === "waiting" || row.status === "needs_you"))
      );
    });
    const hasWaitingRow = rows.some((row) => {
      if (row.controlState === "user_taken_over") return false;
      const threadId = row.threadId;
      if (!hasBotThreadId(threadId)) return false;
      const run = runsByKey[controlKey(row.environmentId, threadId)];
      const status =
        run?.runStatus !== undefined && run.runStatus !== "unknown" ? run.runStatus : row.status;
      return status === "waiting" || status === "needs_you";
    });
    const mainState: BotMascotState =
      bot !== undefined
        ? bot.status === "paused" || bot.status === "archived"
          ? "paused"
          : (bot.needsYou ?? 0) > 0
            ? "needs-you"
            : (bot.working ?? 0) > 0 || hasActiveRow
              ? "working"
              : hasWaitingRow
                ? "waiting"
                : "idle"
        : hasActiveRow
          ? "working"
          : hasWaitingRow
            ? "waiting"
            : "idle";
    const mainAvatarKey = botMascotAvatarKey(coordinatorEnvironmentId, String(botId));
    const homeBinding = Object.values(storeThreadBindings).find(
      (binding) => String(binding.botId) === String(botId) && binding.chatKind === "home",
    );
    const homeThreadRef =
      storeSelectedBotId !== null &&
      String(storeSelectedBotId) === String(botId) &&
      storeHomeChat !== null
        ? botChatThreadRef(storeHomeChat)
        : homeBinding === undefined
          ? null
          : { environmentId: homeBinding.environmentId, threadId: homeBinding.threadId };
    const mainTurnActivity =
      homeThreadRef === null
        ? "focus"
        : resolveBotMascotActivityFromTurnItems(readThreadTurnItems(homeThreadRef));
    const mainActivity: BotMascotActivity =
      mainTurnActivity !== "focus" ? mainTurnActivity : hasActiveRow ? "dispatching" : "focus";
    coordinatorBots.push({
      environmentId: coordinatorEnvironmentId,
      botId: String(botId),
      state: mainState,
      activity: mainActivity,
    });
    visibleAvatars.push(mainAvatarKey);
    const workerMeta = new Map<
      string,
      {
        readonly avatarId: string;
        readonly state: BotMascotState;
        readonly activity: ReturnType<typeof resolveBotMascotActivityFromTurnItems>;
        readonly visible: boolean;
      }
    >();
    for (const row of rows) {
      const threadId = row.threadId;
      if (!hasBotThreadId(threadId)) continue;
      const key = controlKey(row.environmentId, threadId);
      const avatarId = workerAvatarIdFor(row);
      if (avatarId === null) continue;
      const run = runsByKey[key];
      const runStatus: BotWorkerRunStatus = run?.runStatus ?? "unknown";
      const displayStatus = workerDisplayStatus({
        controlState: row.controlState,
        runStatus,
        workerStatus: row.status,
      });
      const activity = resolveBotMascotActivityFromTurnItems(
        readThreadTurnItems({ environmentId: row.environmentId, threadId }),
        { runId: run?.latestRunId ?? null },
      );
      const state = botMascotStateFromWorkerStatus(displayStatus);
      const visible = bot !== undefined;
      coordinatorBots.push({
        environmentId: coordinatorEnvironmentId,
        botId: avatarId,
        state,
        activity,
      });
      if (visible) visibleAvatars.push(botMascotAvatarKey(coordinatorEnvironmentId, avatarId));
      workerMeta.set(key, { avatarId, state, activity, visible });
    }
    return { botId, bot, rows, mainState, mainActivity, mainAvatarKey, workerMeta };
  });
  const coordinatorSnapshot = useBotMascotEventCoordinator({
    environmentId: coordinatorEnvironmentId,
    hydrateKey: `${storeSelectedBotId ?? ""}|${storeWorkspaceLoaded ? "workspace" : "empty"}`,
    bots: coordinatorBots,
    visibleAvatars,
    events: observedEvents,
    reducedMotion,
  });

  return (
    <div data-testid="bot-worker-list" className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-1 px-0.5">
        <InputGroup className="min-w-0 flex-1">
          <InputGroupAddon>
            <SearchIcon aria-hidden className="size-3.5 shrink-0" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            size="compact"
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            placeholder={gt`Filter workers`}
            aria-label={gt`Filter workers`}
          />
          {query.length > 0 ? (
            <InputGroupAddon align="inline-end">
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Clear worker filter`}
                onClick={() => onQueryChange("")}
              >
                <XIcon />
              </Button>
            </InputGroupAddon>
          ) : null}
        </InputGroup>
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Refresh workers`}
              data-testid="refresh-workers"
              disabled={scanning || busy || unavailable || status !== "ready"}
              onClick={onScan}
            >
              {scanning ? <Spinner size="xs" /> : <RefreshCwIcon />}
            </Button>
          }
          label={gt`Refresh workers`}
        />
      </div>

      {unavailable || loadError ? (
        <Alert
          variant={unavailable ? "warning" : "error"}
          size="compact"
          data-testid="bot-worker-unavailable"
        >
          <CircleAlertIcon />
          <AlertTitle>{unavailable ? gt`Bots unavailable` : gt`Could not load workers`}</AlertTitle>
          <AlertDescription>{unavailable ? gt`Bots disabled` : error}</AlertDescription>
          <AlertAction>
            <Button type="button" size="micro" variant="ghost-muted" onClick={onRetry}>
              <RefreshCwIcon />
              {gt`Retry`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {workerError !== null && !unavailable && !loadError ? (
        <Alert variant="error" size="compact" data-testid="bot-worker-error">
          <CircleAlertIcon />
          <AlertTitle>{gt`Could not load workers`}</AlertTitle>
          <AlertDescription>{workerError}</AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              disabled={scanning || busy}
              onClick={onScan}
            >
              <RefreshCwIcon />
              {gt`Retry`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {status === "loading" && workers.length === 0 ? (
        <div className="flex items-center gap-2 px-1 py-2 text-sidebar-muted-foreground text-xs">
          <Spinner size="xs" tone="muted" />
          {gt`Loading workers…`}
        </div>
      ) : null}

      {scanning && workers.length === 0 ? (
        <div className="flex items-center gap-2 px-1 py-2 text-sidebar-muted-foreground text-xs">
          <Spinner size="xs" tone="muted" />
          {gt`Loading workers and thread control…`}
        </div>
      ) : null}

      {empty ? (
        <Empty size="compact" className="min-h-0">
          <EmptyHeader>
            <EmptyTitle>
              <span className="font-normal text-sidebar-muted-foreground text-xs">
                {workers.length === 0 ? gt`No workers` : gt`No matching workers`}
              </span>
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : null}

      {!empty && !unavailable
        ? groupMeta.map(
            ({ botId, bot, rows, mainState, mainActivity, mainAvatarKey, workerMeta }) => {
              const mainSnapshot = coordinatorSnapshot.bots[mainAvatarKey] ?? null;
              const mainCelebrating = mainSnapshot !== null && mainSnapshot.celebration !== null;
              const mainHandoff = mainSnapshot?.handoff ?? null;
              const mainStar =
                mainSnapshot === null ? null : botMascotStarTransferringFromStar(mainSnapshot.star);
              return (
                <section
                  key={botId}
                  aria-label={bot?.name ?? gt`Bot`}
                  data-testid={`worker-group-${botId}`}
                  className="flex min-w-0 flex-col gap-0.5"
                >
                  <BotMascotTransferHost
                    snapshot={coordinatorSnapshot}
                    reducedMotion={reducedMotion}
                    environmentId={coordinatorEnvironmentId}
                    resetKey={storeMachineResetKey}
                    className="flex min-w-0 flex-col gap-0.5"
                  >
                    <header className="flex items-center gap-1.5 px-1 pt-1 pb-0.5">
                      <BotMascot
                        botId={botId}
                        mascot={bot?.mascot ?? null}
                        name={bot?.name}
                        state={mainCelebrating ? "done" : mainState}
                        activity={mainActivity}
                        handoffHint={mainHandoff}
                        celebrating={mainCelebrating}
                        starTransferring={mainStar}
                        size={18}
                        className="shrink-0"
                      />
                      <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground text-xs">
                        {bot?.name ?? gt`Bot`}
                      </span>
                      <span className="shrink-0 text-3xs text-sidebar-muted-foreground tabular-nums">
                        {rows.length}
                      </span>
                    </header>
                    <ul className="flex min-w-0 flex-col divide-y divide-border/50">
                      {rows.map((worker) => {
                        const threadId = worker.threadId;
                        if (!hasBotThreadId(threadId)) return null;
                        const key = controlKey(worker.environmentId, threadId);
                        const control = controlByKey.get(key);
                        const title =
                          worker.title?.trim() ||
                          (bot ? gt`${{ name: bot.name }} task` : gt`Bot task`);
                        const environmentLabel =
                          environmentLabels?.get(worker.environmentId) ?? worker.environmentId;
                        const takenOver = worker.controlState === "user_taken_over";
                        const run = runsByKey[key];
                        const runStatus: BotWorkerRunStatus = run?.runStatus ?? "unknown";
                        const workerId = workerIdsByKey[key] ?? null;
                        const activeRun =
                          isBotWorkerActiveRunStatus(runStatus) ||
                          (runStatus === "unknown" &&
                            (worker.status === "running" ||
                              worker.status === "waiting" ||
                              worker.status === "needs_you"));
                        const displayStatus = workerDisplayStatus({
                          controlState: worker.controlState,
                          runStatus,
                          workerStatus: worker.status,
                        });
                        const runStatusLabel = nativeRunStatusLabel(gt, runStatus, worker.status);
                        const runStatusTone = workerRunStatusTone(runStatus);
                        const showRunStatusBadge = !(takenOver && runStatusLabel === gt`Running`);
                        const meta = workerModelBranchMeta(worker, bot, environmentLabel);
                        const workerEntry = workerMeta.get(key);
                        const workerSnapshot =
                          workerEntry === undefined
                            ? null
                            : (coordinatorSnapshot.bots[
                                botMascotAvatarKey(coordinatorEnvironmentId, workerEntry.avatarId)
                              ] ?? null);
                        const workerCelebrating =
                          workerSnapshot !== null && workerSnapshot.celebration !== null;
                        const workerHandoff = workerSnapshot?.handoff ?? null;
                        const workerStar =
                          workerSnapshot === null
                            ? null
                            : botMascotStarTransferringFromStar(workerSnapshot.star);
                        const workerAvatarId = workerEntry?.avatarId ?? workerAvatarIdFor(worker);
                        return (
                          <li
                            key={`${worker.botId}:${worker.environmentId}:${threadId}`}
                            data-testid={`worker-row-${threadId}`}
                            className="group/worker relative flex min-w-0 flex-col gap-0.5 px-2 py-1.5 transition-colors hover:bg-sidebar-row-hover"
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              {bot !== undefined ? (
                                <BotMascot
                                  botId={bot.id}
                                  avatarId={workerAvatarId ?? undefined}
                                  mascot={bot.mascot ?? null}
                                  name={bot.name}
                                  size={18}
                                  state={
                                    workerCelebrating
                                      ? "done"
                                      : (workerEntry?.state ??
                                        botMascotStateFromWorkerStatus(displayStatus))
                                  }
                                  activity={workerEntry?.activity ?? "focus"}
                                  handoffHint={workerHandoff}
                                  celebrating={workerCelebrating}
                                  starTransferring={workerStar}
                                  className="shrink-0"
                                />
                              ) : null}
                              <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground text-xs">
                                {title}
                              </span>
                            </div>
                            <div className="flex min-w-0 flex-wrap items-center gap-1 text-2xs text-sidebar-muted-foreground">
                              <span className="shrink-0 truncate">{meta.model}</span>
                              {meta.branch.length > 0 ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="min-w-0 truncate font-mono text-3xs">
                                    {meta.branch}
                                  </span>
                                </>
                              ) : null}
                              {showRunStatusBadge ? (
                                <span className="shrink-0 transition-opacity group-focus-within/worker:opacity-0 group-hover/worker:opacity-0">
                                  <BotStatusDotText
                                    tone={
                                      takenOver && runStatusTone === "warning"
                                        ? "muted"
                                        : runStatusTone
                                    }
                                    dot
                                    data-testid={`worker-run-status-${threadId}`}
                                  >
                                    {runStatusLabel}
                                  </BotStatusDotText>
                                </span>
                              ) : null}
                              {takenOver ? (
                                <span className="shrink-0 transition-opacity group-focus-within/worker:opacity-0 group-hover/worker:opacity-0">
                                  <BotStatusDotText
                                    tone="muted"
                                    data-testid={`worker-control-state-${threadId}`}
                                  >
                                    {workerControlStateLabel(gt, worker.controlState)}
                                  </BotStatusDotText>
                                </span>
                              ) : null}
                            </div>
                            <div className="pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md bg-sidebar px-1 opacity-0 transition-[opacity,transform] duration-150 group-focus-within/worker:pointer-events-auto group-focus-within/worker:opacity-100 group-hover/worker:pointer-events-auto group-hover/worker:opacity-100">
                              {takenOver ? (
                                <Button
                                  type="button"
                                  size="icon-micro"
                                  variant="ghost-muted"
                                  aria-label={gt`Hand back`}
                                  disabled={
                                    busy ||
                                    control?.botId == null ||
                                    control.bindingId == null ||
                                    !hasBotThreadId(control.threadId)
                                  }
                                  onClick={() =>
                                    control ? onHandBack(worker, control) : undefined
                                  }
                                >
                                  <HandIcon />
                                  <span className="sr-only">{gt`Hand back`}</span>
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="icon-micro"
                                  variant="ghost-muted"
                                  aria-label={gt`Take over`}
                                  disabled={busy || !hasBotThreadId(worker.threadId)}
                                  onClick={() => onTakeOver(worker)}
                                >
                                  <HandIcon />
                                  <span className="sr-only">{gt`Take over`}</span>
                                </Button>
                              )}
                              {onOpenThread !== undefined ? (
                                <Button
                                  type="button"
                                  size="icon-micro"
                                  variant="ghost-muted"
                                  aria-label={gt`Open thread`}
                                  disabled={!hasBotThreadId(worker.threadId)}
                                  onClick={() => onOpenThread(worker)}
                                >
                                  <ExternalLinkIcon />
                                  <span className="sr-only">{gt`Open thread`}</span>
                                </Button>
                              ) : null}
                              {activeRun ? (
                                <Button
                                  type="button"
                                  size="icon-micro"
                                  variant="ghost-muted"
                                  aria-label={gt`Stop`}
                                  data-testid={`worker-stop-${threadId}`}
                                  disabled={
                                    busy || (onStopWorker === undefined && workerId === null)
                                  }
                                  onClick={() => {
                                    if (onStopWorker !== undefined) {
                                      onStopWorker(worker);
                                      return;
                                    }
                                    if (workerId === null) return;
                                    void useBotsStore.getState().stopWorker({
                                      botId: worker.botId,
                                      workerId,
                                      environmentId: worker.environmentId,
                                      threadId,
                                    });
                                  }}
                                >
                                  <SquareIcon />
                                  <span className="sr-only">{gt`Stop`}</span>
                                </Button>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </BotMascotTransferHost>
                </section>
              );
            },
          )
        : null}
    </div>
  );
}
