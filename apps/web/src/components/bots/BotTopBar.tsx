import type { BotFolderView, BotSummary } from "@t3tools/contracts/bots";
import type { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  filterBotsByQuery,
  sortBotsForHeader,
  type AggregatedBotEntry,
} from "@t3tools/client-runtime/bots";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  FolderIcon,
  HandIcon,
  PinIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { BotMascot, botMascotStateFromSummary } from "./BotMascot";
import type { BotMachineOption, BotRpcStatus } from "./useBotsController";

export interface BotTopBarProps {
  readonly bots: ReadonlyArray<BotSummary>;
  readonly botEntries?: ReadonlyArray<AggregatedBotEntry> | undefined;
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
  readonly folders?: ReadonlyArray<BotFolderView> | undefined;
  readonly onSelectBot: (botId: BotId, environmentId?: EnvironmentId) => void;
  readonly onCreateBot: () => void;
  readonly onToggleFolderCollapsed?: ((folder: BotFolderView) => void) | undefined;
  readonly onHandToBot?: (() => void) | undefined;
  readonly onRetry: () => void;
}

interface BotTopBarEntry {
  readonly environmentId: EnvironmentId | undefined;
  readonly machineLabel: string;
  readonly bot: BotSummary;
}

export interface BotHeaderFolderGroup {
  readonly folder: BotFolderView;
  readonly bots: ReadonlyArray<BotSummary>;
}

export interface BotHeaderLayout {
  readonly pinned: ReadonlyArray<BotSummary>;
  readonly folders: ReadonlyArray<BotHeaderFolderGroup>;
  readonly ungrouped: ReadonlyArray<BotSummary>;
}

/**
 * Pins first, then persisted folders in position order, then ungrouped Bots. Search filters every
 * group in one pass so a folded folder never hides a match.
 */
export function groupBotsForHeader(
  bots: ReadonlyArray<BotSummary>,
  folders: ReadonlyArray<BotFolderView>,
  query: string,
): BotHeaderLayout {
  const visible = filterBotsByQuery(sortBotsForHeader(bots, null), query);
  const orderedFolders = [...folders].sort(
    (left, right) => left.position - right.position || left.folderId.localeCompare(right.folderId),
  );
  const folderIds = new Set(orderedFolders.map((folder) => folder.folderId));
  const pinned = visible.filter((bot) => bot.pinned === true);
  const foldersWithBots = orderedFolders.map((folder) => ({
    folder,
    bots: visible.filter((bot) => bot.folderId === folder.folderId),
  }));
  const ungrouped = visible.filter(
    (bot) =>
      bot.pinned !== true &&
      (bot.folderId === null || bot.folderId === undefined || !folderIds.has(bot.folderId)),
  );
  return { pinned, folders: foldersWithBots, ungrouped };
}

export function BotAvatar({
  bot,
  className,
  size = 24,
}: {
  readonly bot: Pick<BotSummary, "name" | "status"> &
    Partial<Pick<BotSummary, "id" | "mascot" | "needsYou" | "working">>;
  readonly className?: string;
  readonly size?: number;
}) {
  return (
    <BotMascot
      botId={bot.id ?? bot.name}
      mascot={bot.mascot ?? null}
      name={bot.name}
      status={bot.status}
      needsYou={bot.needsYou ?? 0}
      working={bot.working ?? 0}
      size={size}
      className={className}
    />
  );
}

export function BotTopBar({
  bots,
  botEntries,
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
  folders: foldersProp,
  onSelectBot,
  onCreateBot,
  onToggleFolderCollapsed,
  onHandToBot,
  onRetry,
}: BotTopBarProps) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const [folderFilter, setFolderFilter] = useState<string>("all");
  const folders = foldersProp ?? [];
  const orderedFolders = [...folders].sort(
    (left, right) => left.position - right.position || left.folderId.localeCompare(right.folderId),
  );
  const activeFolderFilter =
    folderFilter !== "all" && orderedFolders.some((folder) => folder.folderId === folderFilter)
      ? folderFilter
      : "all";
  const selectedMachine = machines.find((machine) => machine.environmentId === environmentId);
  const entries: ReadonlyArray<BotTopBarEntry> =
    botEntries !== undefined
      ? botEntries.map((entry) => ({
          environmentId: entry.environmentId,
          machineLabel: entry.machineLabel,
          bot: entry.bot,
        }))
      : bots.map((bot) => ({
          environmentId: environmentId ?? undefined,
          machineLabel: selectedMachine?.label ?? "",
          bot,
        }));
  const effectiveBots = entries.map((entry) => entry.bot);
  const entryByBotId = new Map(entries.map((entry) => [String(entry.bot.id), entry] as const));
  const distinctMachineCount = new Set(
    entries.map((entry) => (entry.environmentId === undefined ? "" : String(entry.environmentId))),
  ).size;
  const showMachineTooltip = machines.length > 1 || distinctMachineCount > 1;
  const showMachineAttribution = distinctMachineCount > 1;
  const sortedBots = sortBotsForHeader(effectiveBots, activeBotId);
  const collapsedFolderIds = new Set(
    orderedFolders.filter((folder) => folder.collapsed).map((folder) => folder.folderId),
  );
  const visibleBots = sortedBots.filter((bot) => {
    if (activeFolderFilter !== "all" && bot.folderId !== activeFolderFilter) return false;
    if (bot.pinned === true) return true;
    return (
      bot.folderId === null || bot.folderId === undefined || !collapsedFolderIds.has(bot.folderId)
    );
  });
  const showUnavailable = status === "unavailable" || disabled;
  const showError = status === "error" && error !== null;
  const loading = status === "loading" && effectiveBots.length === 0;
  const noEnvironment = environmentId === null;
  const canCreate = environmentId !== null && !showUnavailable && status !== "loading";
  const handToBotDisabled =
    onHandToBot === undefined || environmentId === null || showUnavailable || status !== "ready";

  return (
    <section
      aria-label={gt`Bots`}
      data-testid="bot-top-bar"
      className="flex shrink-0 flex-col gap-2 px-2 pt-1 pb-2"
    >
      <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-sidebar-border bg-background/70 p-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="flex shrink-0 items-center gap-1.5">
            <BotIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            <span
              data-testid="bots-label"
              className="whitespace-nowrap font-medium text-2xs text-sidebar-muted-foreground uppercase tracking-wide"
            >
              <T>Bots</T>
            </span>
            {effectiveBots.length > 0 ? (
              <span className="text-2xs text-sidebar-muted-foreground/80 tabular-nums">
                {effectiveBots.length}
              </span>
            ) : null}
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
          <div className="min-w-0 flex-1" />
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
              <p className="px-1 text-2xs text-sidebar-muted-foreground">
                <T>Connect an environment to use Bots.</T>
              </p>
            ) : null}

            {loading ? (
              <div className="flex items-center gap-2 px-1 py-1 text-sidebar-muted-foreground text-xs">
                <Spinner size="xs" tone="muted" />
                <T>Loading bots…</T>
              </div>
            ) : null}

            {effectiveBots.length > 0 && !showUnavailable ? (
              <div className="flex flex-col gap-1">
                {orderedFolders.length > 0 ? (
                  <div
                    role="group"
                    aria-label={gt`Bot folders`}
                    className="flex flex-wrap items-center gap-1 px-0.5"
                  >
                    <button
                      type="button"
                      aria-pressed={activeFolderFilter === "all"}
                      data-testid="bot-folder-pill-all"
                      onClick={() => setFolderFilter("all")}
                      className={cn(
                        "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-3xs font-medium transition-colors",
                        activeFolderFilter === "all"
                          ? "bg-sidebar-row-selected text-sidebar-foreground"
                          : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                      )}
                    >
                      <T>All</T>
                      <span className="tabular-nums opacity-65">{effectiveBots.length}</span>
                    </button>
                    {orderedFolders.map((folder) => {
                      const count = effectiveBots.filter(
                        (bot) => bot.folderId === folder.folderId,
                      ).length;
                      const expanded = !folder.collapsed;
                      return (
                        <div
                          key={folder.folderId}
                          className="inline-flex h-5 max-w-36 items-center overflow-hidden rounded-md"
                        >
                          <button
                            type="button"
                            aria-pressed={activeFolderFilter === folder.folderId}
                            data-testid={`bot-folder-pill-${folder.folderId}`}
                            onClick={() => setFolderFilter(folder.folderId)}
                            className={cn(
                              "inline-flex h-5 min-w-0 items-center gap-1 px-1.5 text-3xs font-medium transition-colors",
                              activeFolderFilter === folder.folderId
                                ? "bg-sidebar-row-selected text-sidebar-foreground"
                                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                            )}
                          >
                            <FolderIcon aria-hidden className="size-2.5 shrink-0 opacity-70" />
                            <span className="truncate">{folder.name}</span>
                            <span className="tabular-nums opacity-65">{count}</span>
                          </button>
                          <button
                            type="button"
                            aria-expanded={expanded}
                            aria-label={
                              expanded
                                ? gt`Collapse ${{ name: folder.name }}`
                                : gt`Expand ${{ name: folder.name }}`
                            }
                            data-testid={`bot-folder-toggle-${folder.folderId}`}
                            disabled={onToggleFolderCollapsed === undefined}
                            className="flex h-5 w-4 shrink-0 items-center justify-center text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground disabled:opacity-40"
                            onClick={() => onToggleFolderCollapsed?.(folder)}
                          >
                            <ChevronDownIcon
                              aria-hidden
                              className={cn(
                                "size-2.5 transition-transform",
                                !expanded && "-rotate-90",
                              )}
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                <ul
                  aria-label={gt`Bots`}
                  data-testid="bots-chips"
                  className="flex min-w-0 items-end gap-1 overflow-x-auto px-0.5 pt-0.5 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {visibleBots.map((bot) => {
                    const active = bot.id === activeBotId;
                    const entry = entryByBotId.get(String(bot.id));
                    const machineLabel = entry?.machineLabel ?? "";
                    const showChipMachineAttribution =
                      showMachineAttribution && machineLabel.length > 0;
                    const chipTooltip =
                      showMachineTooltip && machineLabel.length > 0
                        ? gt`${{ name: bot.name }} · ${{ machine: machineLabel }}`
                        : null;
                    const chipButton = (
                      <button
                        type="button"
                        aria-pressed={active}
                        aria-label={
                          bot.needsYou > 0
                            ? gt`${{ name: bot.name }}, ${{ count: bot.needsYou }} need you`
                            : bot.name
                        }
                        data-testid={`bot-chip-${bot.id}`}
                        onClick={() => onSelectBot(bot.id, entry?.environmentId)}
                        className={cn(
                          "relative flex min-w-12 max-w-16 cursor-pointer flex-col items-center gap-1 rounded-lg px-1.5 pt-1 pb-1 text-center transition-colors",
                          active
                            ? "bg-sidebar-row-selected text-sidebar-foreground"
                            : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                        )}
                      >
                        <BotMascot
                          botId={bot.id}
                          mascot={bot.mascot ?? null}
                          name={bot.name}
                          state={botMascotStateFromSummary({
                            status: bot.status,
                            needsYou: bot.needsYou,
                            working: bot.working,
                          })}
                          size={32}
                          badge={bot.needsYou <= 0}
                          className="pointer-events-none"
                        />
                        <span className="max-w-[52px] truncate font-medium text-3xs leading-tight">
                          {bot.name}
                        </span>
                        {showChipMachineAttribution ? (
                          <span
                            data-testid={`bot-chip-machine-${bot.id}`}
                            className="max-w-[52px] truncate text-3xs leading-none text-sidebar-muted-foreground/70"
                          >
                            {machineLabel}
                          </span>
                        ) : null}
                        {bot.pinned === true ? (
                          <PinIcon
                            aria-hidden
                            className="absolute top-0.5 left-0.5 size-2.5 text-warning-foreground/80"
                          />
                        ) : null}
                        {bot.needsYou > 0 ? (
                          <Badge
                            size="sm"
                            variant="warning"
                            className="absolute -top-0.5 -right-0.5"
                          >
                            {bot.needsYou}
                          </Badge>
                        ) : bot.working > 0 ? (
                          <span
                            role="img"
                            aria-label={gt`${{ count: bot.working }} working`}
                            className="absolute top-0.5 right-0.5 size-1.5 shrink-0 rounded-full bg-info"
                          />
                        ) : null}
                      </button>
                    );
                    return (
                      <li key={bot.id} className="max-w-full shrink-0">
                        {chipTooltip === null ? (
                          chipButton
                        ) : (
                          <SharedTooltipTrigger render={chipButton} label={chipTooltip} />
                        )}
                      </li>
                    );
                  })}
                  <li className="shrink-0">
                    <button
                      type="button"
                      data-testid="bots-dock-create"
                      aria-label={gt`Create bot`}
                      disabled={!canCreate}
                      onClick={onCreateBot}
                      className="flex min-h-12 min-w-12 max-w-16 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-sidebar-border border-dashed px-1.5 py-1 text-sidebar-muted-foreground text-3xs transition-colors hover:border-sidebar-foreground/40 hover:text-sidebar-foreground disabled:pointer-events-none disabled:opacity-50"
                    >
                      <span className="flex size-8 items-center justify-center rounded-full border border-current/40 border-dashed">
                        <PlusIcon aria-hidden className="size-3.5" />
                      </span>
                      <span className="font-medium leading-tight">
                        <T>New</T>
                      </span>
                    </button>
                  </li>
                </ul>
                {visibleBots.length === 0 ? (
                  <p className="px-1 py-1 text-sidebar-muted-foreground text-xs">
                    <T>No bots in this folder</T>
                  </p>
                ) : null}
              </div>
            ) : null}

            {status === "ready" && sortedBots.length === 0 && !showUnavailable ? (
              <p className="px-0.5 text-sidebar-muted-foreground text-xs">
                <T>No bots yet. Create one to start delegating work.</T>
              </p>
            ) : null}

            {onHandToBot !== undefined && activeThreadLabel && activeThreadIsBotBound !== true ? (
              <div className="flex items-center justify-between gap-2 px-0.5">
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
      </div>
    </section>
  );
}
