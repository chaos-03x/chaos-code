import { type BotId, type BotSummary, type EnvironmentId } from "@t3tools/contracts";
import { filterBotsByQuery, sortBotsForHeader } from "@t3tools/client-runtime/bots";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  HandIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import type { BotMachineOption, BotRpcStatus } from "./useBotsController";

export interface BotTopBarProps {
  readonly bots: ReadonlyArray<BotSummary>;
  readonly activeBotId: BotId | null;
  readonly globalNeedsYou: number;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly environmentId: EnvironmentId | null;
  readonly status: BotRpcStatus;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly busy: boolean;
  readonly activeThreadLabel?: string | null;
  readonly activeThreadIsBotBound?: boolean | undefined;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onSelectBot: (botId: BotId) => void;
  readonly onCreateBot: () => void;
  readonly onHandToBot?: (() => void) | undefined;
  readonly onRetry: () => void;
}

function sliceGraphemes(value: string, limit: number): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "";
  const SegmenterCtor = (
    Intl as unknown as {
      readonly Segmenter?: new (
        locales?: string | readonly string[],
        options?: { readonly granularity: "grapheme" },
      ) => { readonly segment: (input: string) => Iterable<{ readonly segment: string }> };
    }
  ).Segmenter;
  if (typeof SegmenterCtor === "function") {
    const segmenter = new SegmenterCtor(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(trimmed), (entry) => entry.segment)
      .slice(0, limit)
      .join("");
  }
  return Array.from(trimmed).slice(0, limit).join("");
}

export function BotAvatar({
  bot,
  className,
}: {
  readonly bot: Pick<BotSummary, "name" | "mascot" | "status">;
  readonly className?: string;
}) {
  const mascot = bot.mascot?.trim() ?? "";
  const glyph =
    mascot.length > 0 ? sliceGraphemes(mascot, 2) : sliceGraphemes(bot.name, 1).toUpperCase();
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-xs font-semibold text-foreground",
        bot.status === "paused" && "opacity-64",
        bot.status === "archived" && "opacity-48",
        className,
      )}
    >
      {glyph.length > 0 ? glyph : <BotIcon className="size-3.5" />}
    </span>
  );
}

export function BotTopBar({
  bots,
  activeBotId,
  globalNeedsYou,
  machines,
  environmentId,
  status,
  disabled,
  error,
  busy,
  activeThreadLabel,
  activeThreadIsBotBound,
  onSelectEnvironment,
  onSelectBot,
  onCreateBot,
  onHandToBot,
  onRetry,
}: BotTopBarProps) {
  const gt = useGT();
  const [filterQuery, setFilterQuery] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const sortedBots = sortBotsForHeader(bots, activeBotId);
  const visibleBots = filterBotsByQuery(sortedBots, filterQuery);
  const selectedMachine = machines.find((machine) => machine.environmentId === environmentId);
  const showUnavailable = status === "unavailable" || disabled;
  const showError = status === "error" && error !== null;
  const loading = status === "loading" && bots.length === 0;
  const noEnvironment = environmentId === null;
  const canCreate = environmentId !== null && !showUnavailable && status !== "loading";
  const handToBotDisabled =
    onHandToBot === undefined || environmentId === null || showUnavailable || status !== "ready";
  const machineItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.connected ? machine.label : `${machine.label} (${gt`offline`})`,
  }));

  return (
    <section
      aria-label={gt`Bots`}
      data-testid="bot-top-bar"
      className="flex shrink-0 flex-col gap-2 px-2 pt-1 pb-2"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <BotIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
          <span className="truncate text-xs font-medium text-sidebar-muted-foreground">
            <T>Bots</T>
          </span>
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            aria-label={collapsed ? gt`Expand bots` : gt`Collapse bots`}
            aria-expanded={!collapsed}
            data-testid="bots-collapse-toggle"
            onClick={() => setCollapsed((value) => !value)}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("transition-transform", collapsed && "-rotate-90")}
            />
          </Button>
          {globalNeedsYou > 0 ? (
            <Badge
              size="sm"
              variant="warning"
              data-testid="bots-global-needs-you"
              aria-label={gt`${{ count: globalNeedsYou }} need you`}
            >
              {globalNeedsYou}
            </Badge>
          ) : null}
          {busy ? <Spinner size="xs" tone="muted" /> : null}
        </div>
        <span className="shrink-0 text-2xs text-sidebar-muted-foreground">
          <T>Environment:</T>
        </span>
        <Select
          modal={false}
          items={machineItems}
          value={environmentId}
          onValueChange={(value) => {
            if (typeof value === "string" && value.length > 0) {
              onSelectEnvironment(value as EnvironmentId);
            }
          }}
        >
          <SharedTooltipTrigger
            render={
              <SelectTrigger
                size="xs"
                variant="ghost"
                aria-label={gt`Environment`}
                data-testid="bots-machine-selector"
                className="max-w-28 min-w-0"
                disabled={machines.length === 0}
              >
                <EnvironmentMachineIcon
                  kind={selectedMachine?.machine ?? "server"}
                  className="size-3 shrink-0"
                />
                <SelectValue />
              </SelectTrigger>
            }
            label={
              selectedMachine
                ? gt`Environment: ${{ machine: selectedMachine.label }}`
                : gt`Environment`
            }
          />
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {machines.map((machine) => (
              <SelectItem key={machine.environmentId} value={machine.environmentId}>
                <EnvironmentMachineIcon kind={machine.machine} className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{machine.label}</span>
                {!machine.connected ? (
                  <span className="text-muted-foreground text-xs">{gt`Offline`}</span>
                ) : null}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Create bot`}
              data-testid="bots-create-button"
              disabled={!canCreate}
              onClick={onCreateBot}
            >
              <PlusIcon />
            </Button>
          }
          label={gt`Create bot`}
        />
      </div>

      {!collapsed ? (
        <>
          {showUnavailable || showError ? (
            <Alert
              variant={showUnavailable ? "warning" : "error"}
              size="compact"
              data-testid="bots-unavailable-banner"
            >
              <CircleAlertIcon />
              <AlertTitle>
                {showUnavailable ? <T>Bots unavailable</T> : <T>Could not load bots</T>}
              </AlertTitle>
              <AlertDescription>
                {showUnavailable
                  ? gt`Bots are disabled or unavailable on this environment. Native threads still work.`
                  : error}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  disabled={environmentId === null}
                  onClick={onRetry}
                >
                  <RefreshCwIcon />
                  <T>Retry</T>
                </Button>
              </AlertAction>
            </Alert>
          ) : null}

          {noEnvironment && !loading ? (
            <p className="text-2xs text-sidebar-muted-foreground">
              <T>Connect an environment to use Bots.</T>
            </p>
          ) : null}

          {loading ? (
            <div className="flex items-center gap-2 px-1 py-1 text-sidebar-muted-foreground text-xs">
              <Spinner size="xs" tone="muted" />
              <T>Loading bots…</T>
            </div>
          ) : null}

          {sortedBots.length > 0 && !showUnavailable ? (
            <div className="flex flex-col gap-1.5">
              {sortedBots.length > 5 ? (
                <div className="flex h-7 items-center gap-1.5 rounded-md border border-sidebar-border bg-sidebar-control-surface px-2 text-sidebar-muted-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset">
                  <SearchIcon aria-hidden className="size-3 shrink-0" />
                  <input
                    type="search"
                    value={filterQuery}
                    onChange={(event) => setFilterQuery(event.currentTarget.value)}
                    placeholder={gt`Filter bots`}
                    aria-label={gt`Filter bots`}
                    className="h-6 min-w-0 flex-1 bg-transparent p-0 text-xs text-foreground outline-none placeholder:text-sidebar-muted-foreground"
                  />
                  {filterQuery.length > 0 ? (
                    <button
                      type="button"
                      aria-label={gt`Clear bot filter`}
                      className="flex size-4 shrink-0 items-center justify-center rounded-sm hover:bg-sidebar-row-hover"
                      onClick={() => setFilterQuery("")}
                    >
                      <XIcon className="size-3" />
                    </button>
                  ) : null}
                </div>
              ) : null}
              <ul
                aria-label={gt`Bots`}
                className="flex min-w-0 flex-wrap gap-1"
                data-testid="bots-chips"
              >
                {visibleBots.map((bot) => {
                  const active = bot.id === activeBotId;
                  return (
                    <li key={bot.id} className="max-w-full">
                      <button
                        type="button"
                        aria-pressed={active}
                        aria-label={
                          bot.needsYou > 0
                            ? gt`${{ name: bot.name }}, ${{ count: bot.needsYou }} need you`
                            : bot.name
                        }
                        data-testid={`bot-chip-${bot.id}`}
                        onClick={() => onSelectBot(bot.id)}
                        className={cn(
                          "flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border px-1.5 py-1 text-left text-xs transition-colors",
                          active
                            ? "border-sidebar-border bg-sidebar-row-selected text-sidebar-foreground"
                            : "border-transparent text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                        )}
                      >
                        <BotAvatar bot={bot} className="size-5 text-3xs" />
                        <span className="max-w-28 truncate font-medium">{bot.name}</span>
                        {bot.needsYou > 0 ? (
                          <Badge size="sm" variant="warning">
                            {bot.needsYou}
                          </Badge>
                        ) : bot.working > 0 ? (
                          <span
                            aria-label={gt`${{ count: bot.working }} working`}
                            className="size-1.5 shrink-0 rounded-full bg-info"
                          />
                        ) : null}
                      </button>
                    </li>
                  );
                })}
                {visibleBots.length === 0 ? (
                  <li className="px-1 py-1 text-sidebar-muted-foreground text-xs">
                    <T>No matching bots</T>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}

          {status === "ready" && sortedBots.length === 0 && !showUnavailable ? (
            <p className="px-0.5 text-sidebar-muted-foreground text-xs">
              <T>No bots yet. Create one to start delegating work.</T>
            </p>
          ) : null}

          {onHandToBot !== undefined && activeThreadLabel && activeThreadIsBotBound !== true ? (
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-2xs text-sidebar-muted-foreground">
                {activeThreadLabel}
              </span>
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                data-testid="hand-to-bot-trigger"
                disabled={handToBotDisabled}
                onClick={onHandToBot}
              >
                <HandIcon />
                <T>Hand to Bot…</T>
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
