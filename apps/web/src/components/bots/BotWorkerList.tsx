import type {
  BotSummary,
  BotWorkerControlState,
  BotWorkerSummary,
  EnvironmentId,
} from "@t3tools/contracts";
import {
  botWorkerRunStatusLabel,
  isBotWorkerActiveRunStatus,
  partitionWorkersByState,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  BotIcon,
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
import { BotAvatar } from "./BotTopBar";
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
      return "outline";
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
  const partition = partitionWorkersByState(filtered);
  const sections = [
    { key: "running", label: gt`Running`, rows: partition.running },
    { key: "needsYou", label: gt`Needs you`, rows: partition.needsYou },
    { key: "takenOver", label: gt`Taken over`, rows: partition.takenOver },
    { key: "completed", label: gt`Completed`, rows: partition.completed },
  ].filter((section) => section.rows.length > 0);
  const unavailable = disabled || status === "unavailable";
  const loadError = status === "error" && error !== null;
  const empty = filtered.length === 0 && !scanning && !unavailable && !loadError;

  return (
    <div data-testid="bot-worker-list" className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-1">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sidebar-muted-foreground text-sm focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset">
          <SearchIcon aria-hidden className="size-3.5 shrink-0" />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            placeholder={gt`Filter workers`}
            aria-label={gt`Filter workers`}
            className="min-w-0 flex-1 bg-transparent p-0 text-sm text-foreground outline-none placeholder:text-sidebar-muted-foreground"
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
              size="icon-xs"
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
        ? sections.map((section) => (
            <section
              key={section.key}
              aria-label={section.label}
              data-testid={`worker-section-${section.key}`}
              className="flex flex-col gap-1"
            >
              <header className="flex items-center gap-1.5 px-1 pt-1 text-2xs font-medium text-sidebar-muted-foreground uppercase tracking-wide">
                <span>{section.label}</span>
                <span className="rounded-sm bg-sidebar-control-surface px-1 text-3xs tabular-nums">
                  {section.rows.length}
                </span>
              </header>
              <ul className="flex flex-col">
                {section.rows.map((worker) => {
                  const threadId = worker.threadId;
                  if (!hasBotThreadId(threadId)) return null;
                  const bot = botById.get(worker.botId);
                  const control = controlByKey.get(controlKey(worker.environmentId, threadId));
                  const title =
                    worker.title?.trim() || (bot ? gt`${{ name: bot.name }} task` : gt`Bot task`);
                  const environmentLabel =
                    environmentLabels?.get(worker.environmentId) ?? worker.environmentId;
                  const takenOver = worker.controlState === "user_taken_over";
                  const run = runsByKey[controlKey(worker.environmentId, threadId)];
                  const runStatus: BotWorkerRunStatus = run?.runStatus ?? "unknown";
                  const workerId =
                    workerIdsByKey[controlKey(worker.environmentId, threadId)] ?? null;
                  const activeRun = isBotWorkerActiveRunStatus(runStatus);
                  return (
                    <li
                      key={`${worker.botId}:${worker.environmentId}:${threadId}`}
                      data-testid={`worker-row-${threadId}`}
                      className="flex min-w-0 flex-col gap-1.5 border-sidebar-border/60 border-b px-1 py-2 last:border-b-0"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {bot ? (
                          <BotAvatar bot={bot} className="size-5 text-3xs" />
                        ) : (
                          <BotIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
                        )}
                        <span className="min-w-0 flex-1 truncate text-sidebar-foreground text-xs font-medium">
                          {title}
                        </span>
                        <Badge
                          size="sm"
                          variant={workerRunStatusVariant(runStatus)}
                          data-testid={`worker-run-status-${threadId}`}
                        >
                          {botWorkerRunStatusLabel(runStatus)}
                        </Badge>
                      </div>
                      <div className="flex min-w-0 items-center gap-1.5 text-2xs text-sidebar-muted-foreground">
                        <span className="min-w-0 flex-1 truncate">
                          {bot?.name ?? gt`Bot`} · {environmentLabel}
                        </span>
                        {takenOver ? (
                          <span
                            data-testid={`worker-control-state-${threadId}`}
                            className="shrink-0 rounded-sm bg-warning/16 px-1 text-warning-foreground"
                          >
                            {workerControlStateLabel(gt, worker.controlState)}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {takenOver ? (
                          <Button
                            type="button"
                            size="micro"
                            variant="outline"
                            disabled={
                              busy ||
                              control?.botId == null ||
                              control.bindingId == null ||
                              !hasBotThreadId(control.threadId)
                            }
                            onClick={() => (control ? onHandBack(worker, control) : undefined)}
                          >
                            <HandIcon />
                            {gt`Hand back`}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="micro"
                            variant="outline"
                            disabled={busy || !hasBotThreadId(worker.threadId)}
                            onClick={() => onTakeOver(worker)}
                          >
                            <HandIcon />
                            {gt`Take over`}
                          </Button>
                        )}
                        {onOpenThread !== undefined ? (
                          <Button
                            type="button"
                            size="micro"
                            variant="ghost-muted"
                            disabled={!hasBotThreadId(worker.threadId)}
                            onClick={() => onOpenThread(worker)}
                          >
                            <ExternalLinkIcon />
                            {gt`Open thread`}
                          </Button>
                        ) : null}
                        {activeRun ? (
                          <Button
                            type="button"
                            size="micro"
                            variant="ghost-muted"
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
                            {gt`Stop`}
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        : null}
    </div>
  );
}
