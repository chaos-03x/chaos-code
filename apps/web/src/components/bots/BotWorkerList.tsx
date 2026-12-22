import type {
  BotSummary,
  BotWorkerControlState,
  BotWorkerSummary,
  EnvironmentId,
} from "@t3tools/contracts";
import { partitionWorkersByState } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  BotIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  HandIcon,
  InboxIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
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
  readonly onQueryChange: (query: string) => void;
  readonly onRetry: () => void;
  readonly onScan: () => void;
  readonly onTakeOver: (worker: BotWorkerSummary) => void;
  readonly onHandBack: (worker: BotWorkerSummary, control: BotThreadControlView) => void;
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

export function workerRunStatusLabel(
  gt: ReturnType<typeof useGT>,
  status: BotWorkerRunStatus,
): string {
  switch (status) {
    case "running":
      return gt`Running`;
    case "waiting":
      return gt`Waiting`;
    case "idle":
      return gt`Idle`;
    case "completed":
      return gt`Completed`;
    case "failed":
      return gt`Failed`;
    case "unknown":
      return gt`Unknown`;
  }
}

export function workerRunStatusVariant(
  status: BotWorkerRunStatus,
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
    case "unknown":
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
  onQueryChange,
  onRetry,
  onScan,
  onTakeOver,
  onHandBack,
  onOpenThread,
}: BotWorkerListProps) {
  const gt = useGT();
  const storeRuns = useBotsStore((state) => state.controller.workerRuns);
  const runsByKey = runs ?? storeRuns;
  const botById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const controlByKey = new Map(
    controls.map((control) => [controlKey(control.environmentId, control.threadId), control]),
  );
  const filtered = filterWorkersByQuery(workers, query);
  const partition = partitionWorkersByState(filtered);
  const sections = [
    { key: "running", label: gt`Running`, rows: partition.running },
    { key: "needsYou", label: gt`Needs you`, rows: partition.needsYou },
    { key: "takenOver", label: gt`Taken over`, rows: partition.takenOver },
    { key: "completed", label: gt`Completed`, rows: partition.completed },
  ] as const;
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
              {section.rows.length === 0 ? (
                <p className="px-1 text-2xs text-sidebar-muted-foreground/70">{gt`None`}</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {section.rows.map((worker) => {
                    const bot = botById.get(worker.botId);
                    const control = controlByKey.get(
                      controlKey(worker.environmentId, worker.threadId),
                    );
                    const title =
                      worker.title?.trim() || gt`Thread ${{ id: worker.threadId.slice(0, 8) }}`;
                    const environmentLabel =
                      environmentLabels?.get(worker.environmentId) ?? worker.environmentId;
                    const takenOver = worker.controlState === "user_taken_over";
                    const run = runsByKey[controlKey(worker.environmentId, worker.threadId)];
                    const runStatus: BotWorkerRunStatus = run?.runStatus ?? "unknown";
                    const latestRunId = run?.latestRunId ?? null;
                    return (
                      <li
                        key={`${worker.botId}:${worker.environmentId}:${worker.threadId}`}
                        data-testid={`worker-row-${worker.threadId}`}
                        className="flex min-w-0 flex-col gap-1.5 rounded-md border border-sidebar-border bg-sidebar-control-surface/60 px-2 py-1.5"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {bot ? (
                            <BotAvatar bot={bot} className="size-5 text-3xs" />
                          ) : (
                            <BotIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
                          )}
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-sidebar-foreground">
                            {title}
                          </span>
                          <Badge
                            size="sm"
                            variant={workerRunStatusVariant(runStatus)}
                            data-testid={`worker-run-status-${worker.threadId}`}
                          >
                            {gt`Run: ${{ status: workerRunStatusLabel(gt, runStatus) }}`}
                          </Badge>
                        </div>
                        <div className="flex min-w-0 items-center justify-between gap-1 text-2xs text-sidebar-muted-foreground">
                          <span className="min-w-0 truncate">
                            {bot?.name ?? worker.botId} · {environmentLabel}
                          </span>
                          <span
                            data-testid={`worker-control-state-${worker.threadId}`}
                            className={cn(
                              "shrink-0 rounded-sm px-1",
                              takenOver
                                ? "bg-warning/16 text-warning-foreground"
                                : "text-sidebar-muted-foreground/80",
                            )}
                          >
                            {gt`Control: ${{ state: workerControlStateLabel(gt, worker.controlState) }}`}
                          </span>
                        </div>
                        <span
                          data-testid={`worker-latest-run-${worker.threadId}`}
                          className="truncate font-mono text-2xs text-sidebar-muted-foreground"
                        >
                          {latestRunId === null
                            ? gt`Latest run: none`
                            : gt`Latest run: ${{ runId: latestRunId }}`}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {takenOver ? (
                            <Button
                              type="button"
                              size="micro"
                              variant="outline"
                              disabled={busy || control?.botId == null || control.bindingId == null}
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
                              disabled={busy}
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
                              onClick={() => onOpenThread(worker)}
                            >
                              <ExternalLinkIcon />
                              {gt`Open thread`}
                            </Button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ))
        : null}

      {workers.length > 0 ? (
        <p className="px-1 text-3xs leading-4 text-sidebar-muted-foreground/70">
          {gt`Source: live worker list merged with thread control state.`}
        </p>
      ) : null}
    </div>
  );
}
