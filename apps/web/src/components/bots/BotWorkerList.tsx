import type {
  BotId,
  BotSummary,
  BotWorkerControlState,
  BotWorkerSummary,
  EnvironmentId,
} from "@t3tools/contracts";
import { isBotWorkerActiveRunStatus } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  CircleAlertIcon,
  ExternalLinkIcon,
  HandIcon,
  InboxIcon,
  RefreshCwIcon,
  SearchIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { BotMascot, botMascotStateFromWorkerStatus, botMascotStateFromSummary } from "./BotMascot";
import {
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
  const loadError = status === "error" && error !== null;
  const empty = filtered.length === 0 && !scanning && !unavailable && !loadError;

  return (
    <div data-testid="bot-worker-list" className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-1 px-0.5">
        <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-sidebar-muted-foreground text-xs focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset">
          <SearchIcon aria-hidden className="size-3 shrink-0" />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            placeholder={gt`Filter workers`}
            aria-label={gt`Filter workers`}
            className="min-w-0 flex-1 bg-transparent p-0 text-xs text-foreground outline-none placeholder:text-sidebar-muted-foreground"
          />
          {query.length > 0 ? (
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Clear worker filter`}
              onClick={() => onQueryChange("")}
            >
              <XIcon />
            </Button>
          ) : null}
        </div>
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
          <AlertDescription>
            {unavailable
              ? gt`Bots are disabled or unavailable on this environment. Native threads still work.`
              : error}
          </AlertDescription>
          <AlertAction>
            <Button type="button" size="micro" variant="ghost-muted" onClick={onRetry}>
              <RefreshCwIcon />
              {gt`Retry`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {workerError !== null && !unavailable && !loadError ? (
        <p role="status" className="px-1 text-warning-foreground text-xs">
          {workerError}
        </p>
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
        <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
          <InboxIcon aria-hidden className="size-5 opacity-60" />
          <span>
            {workers.length === 0
              ? gt`No Bot-managed workers found`
              : gt`No workers match this filter`}
          </span>
          {workers.length === 0 ? (
            <span className="text-2xs opacity-80">
              {gt`Workers appear here after a Bot starts a thread or receives a handoff.`}
            </span>
          ) : null}
        </div>
      ) : null}

      {!empty && !unavailable && !loadError
        ? groups.map(({ botId, bot, rows }) => {
            const first = rows[0];
            const firstKey =
              first === undefined ? "" : controlKey(first.environmentId, first.threadId);
            const firstRun = runsByKey[firstKey];
            const botMascotState =
              bot !== undefined
                ? botMascotStateFromSummary({
                    status: bot.status,
                    needsYou: bot.needsYou,
                    working: bot.working,
                  })
                : botMascotStateFromWorkerStatus(firstRun?.runStatus ?? first?.status);
            return (
              <section
                key={botId}
                aria-label={bot?.name ?? gt`Bot`}
                data-testid={`worker-group-${botId}`}
                className="flex min-w-0 flex-col gap-0.5"
              >
                <header className="flex items-center gap-1.5 px-1 pt-1 pb-0.5">
                  <BotMascot
                    botId={botId}
                    mascot={bot?.mascot ?? null}
                    name={bot?.name}
                    state={botMascotState}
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
                <ul className="flex min-w-0 flex-col gap-0.5">
                  {rows.map((worker) => {
                    const threadId = worker.threadId;
                    if (!hasBotThreadId(threadId)) return null;
                    const key = controlKey(worker.environmentId, threadId);
                    const control = controlByKey.get(key);
                    const title =
                      worker.title?.trim() || (bot ? gt`${{ name: bot.name }} task` : gt`Bot task`);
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
                    const meta = workerModelBranchMeta(worker, bot, environmentLabel);
                    return (
                      <li
                        key={`${worker.botId}:${worker.environmentId}:${threadId}`}
                        data-testid={`worker-row-${threadId}`}
                        className="group/worker relative flex min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-sidebar-row-hover"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {bot !== undefined ? (
                            <BotMascot
                              botId={bot.id}
                              mascot={bot.mascot ?? null}
                              name={bot.name}
                              size={18}
                              state={botMascotStateFromWorkerStatus(displayStatus)}
                              className="shrink-0"
                            />
                          ) : null}
                          <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground text-xs">
                            {title}
                          </span>
                          <span className="shrink-0 transition-opacity group-focus-within/worker:opacity-0 group-hover/worker:opacity-0">
                            <Badge
                              size="sm"
                              variant={
                                takenOver && workerRunStatusVariant(runStatus) === "warning"
                                  ? "outline"
                                  : workerRunStatusVariant(runStatus)
                              }
                              data-testid={`worker-run-status-${threadId}`}
                            >
                              {nativeRunStatusLabel(gt, runStatus, worker.status)}
                            </Badge>
                          </span>
                          {takenOver ? (
                            <span className="shrink-0 transition-opacity group-focus-within/worker:opacity-0 group-hover/worker:opacity-0">
                              <Badge
                                size="sm"
                                variant="outline"
                                data-testid={`worker-control-state-${threadId}`}
                              >
                                {workerControlStateLabel(gt, worker.controlState)}
                              </Badge>
                            </span>
                          ) : null}
                        </div>
                        <div className="flex min-w-0 items-center gap-1 text-2xs text-sidebar-muted-foreground">
                          <span className="shrink-0 truncate">{meta.model}</span>
                          {meta.branch.length > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="min-w-0 truncate font-mono text-3xs">
                                {meta.branch}
                              </span>
                            </>
                          ) : null}
                        </div>
                        <div className="pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md bg-sidebar px-1 opacity-0 shadow-xs/20 transition-[opacity,transform] duration-150 group-focus-within/worker:pointer-events-auto group-focus-within/worker:opacity-100 group-hover/worker:pointer-events-auto group-hover/worker:opacity-100">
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
                              onClick={() => (control ? onHandBack(worker, control) : undefined)}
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
                              disabled={busy || (onStopWorker === undefined && workerId === null)}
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
              </section>
            );
          })
        : null}
    </div>
  );
}
