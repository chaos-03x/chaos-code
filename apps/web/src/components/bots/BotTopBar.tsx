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
  MessageSquareIcon,
  PinIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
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
  readonly chatLabelByBotId?: ReadonlyMap<string, string> | undefined;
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

function botMatchesListQuery(bot: BotSummary, query: string, chatLabel?: string): boolean {
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return true;
  const haystack = [bot.name, bot.line ?? "", bot.templateId ?? "", chatLabel ?? ""]
    .join(" ")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * Pinned Bots first, then persisted folders in position order, then ungrouped Bots. Search filters
 * every group in one pass so a folded folder never hides a match; a Bot appears in one group only.
 */
export function groupBotsForHeader(
  bots: ReadonlyArray<BotSummary>,
  folders: ReadonlyArray<BotFolderView>,
  query: string,
  chatLabelByBotId?: ReadonlyMap<string, string>,
): BotHeaderLayout {
  const visible =
    chatLabelByBotId === undefined
      ? filterBotsByQuery(sortBotsForHeader(bots, null), query)
      : sortBotsForHeader(bots, null).filter((bot) =>
          botMatchesListQuery(bot, query, chatLabelByBotId.get(String(bot.id))),
        );
  const orderedFolders = [...folders].sort(
    (left, right) => left.position - right.position || left.folderId.localeCompare(right.folderId),
  );
  const folderIds = new Set(orderedFolders.map((folder) => folder.folderId));
  const pinned = visible.filter((bot) => bot.pinned === true);
  const foldersWithBots = orderedFolders.map((folder) => ({
    folder,
    bots: visible.filter((bot) => bot.pinned !== true && bot.folderId === folder.folderId),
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
  chatLabelByBotId,
  onSelectBot,
  onCreateBot,
  onToggleFolderCollapsed,
  onHandToBot,
  onRetry,
}: BotTopBarProps) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const [query, setQuery] = useState("");
  const folders = foldersProp ?? [];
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
  const layout = groupBotsForHeader(effectiveBots, folders, query, chatLabelByBotId);
  const searching = query.trim().length > 0;
  const collapsedFolderIds = new Set(
    folders.filter((folder) => folder.collapsed).map((folder) => folder.folderId),
  );
  const visibleBots = sortedBots.filter((bot) => {
    if (bot.pinned === true) return true;
    if (searching) {
      return (
        layout.pinned.some((entry) => entry.id === bot.id) ||
        layout.folders.some((group) => group.bots.some((entry) => entry.id === bot.id)) ||
        layout.ungrouped.some((entry) => entry.id === bot.id)
      );
    }
    return (
      bot.folderId === null || bot.folderId === undefined || !collapsedFolderIds.has(bot.folderId)
    );
  });
  const matchCount =
    layout.pinned.length +
    layout.folders.reduce((total, group) => total + group.bots.length, 0) +
    layout.ungrouped.length;
  const showUnavailable = status === "unavailable" || disabled;
  const showError = status === "error" && error !== null;
  const loading = status === "loading" && effectiveBots.length === 0;
  const noEnvironment = environmentId === null;
  const canCreate = environmentId !== null && !showUnavailable && status !== "loading";
  const handToBotDisabled =
    onHandToBot === undefined || environmentId === null || showUnavailable || status !== "ready";

  const renderBotRow = (bot: BotSummary) => {
    const active = bot.id === activeBotId;
    const entry = entryByBotId.get(String(bot.id));
    const machineLabel = entry?.machineLabel ?? "";
    const showChipMachineAttribution = showMachineAttribution && machineLabel.length > 0;
    const chatLabel = chatLabelByBotId?.get(String(bot.id)) ?? gt`Home chat`;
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
            ? gt`${{ name: bot.name }}, ${{ chat: chatLabel }}, ${{ count: bot.needsYou }} need you`
            : gt`${{ name: bot.name }}, ${{ chat: chatLabel }}`
        }
        data-testid={`bot-chip-${bot.id}`}
        onClick={() => onSelectBot(bot.id, entry?.environmentId)}
        className={cn(
          "group flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors",
          active
            ? "bg-sidebar-row-selected text-sidebar-foreground"
            : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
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
          size={26}
          badge={bot.needsYou <= 0}
          className="pointer-events-none shrink-0"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate font-medium text-xs">{bot.name}</span>
            {bot.pinned === true ? (
              <PinIcon aria-hidden className="size-2.5 shrink-0 text-warning-foreground/80" />
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1 text-2xs text-sidebar-muted-foreground">
            <MessageSquareIcon aria-hidden className="size-2.5 shrink-0 opacity-70" />
            <span data-testid={`bot-chat-label-${bot.id}`} className="truncate">
              {chatLabel}
            </span>
            {showChipMachineAttribution ? (
              <span data-testid={`bot-chip-machine-${bot.id}`} className="truncate opacity-70">
                · {machineLabel}
              </span>
            ) : null}
          </span>
        </span>
        {bot.needsYou > 0 ? (
          <Badge size="sm" variant="warning" data-testid={`bot-needs-badge-${bot.id}`}>
            {bot.needsYou}
          </Badge>
        ) : bot.working > 0 ? (
          <span
            role="img"
            aria-label={gt`${{ count: bot.working }} working`}
            className="size-1.5 shrink-0 rounded-full bg-info"
          />
        ) : null}
      </button>
    );
    return (
      <li key={bot.id} data-testid={`bot-row-${bot.id}`} className="min-w-0">
        {chipTooltip === null ? (
          chipButton
        ) : (
          <SharedTooltipTrigger render={chipButton} label={chipTooltip} />
        )}
      </li>
    );
  };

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
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                  <SearchIcon
                    aria-hidden
                    className="size-3 shrink-0 text-sidebar-muted-foreground"
                  />
                  <Input
                    size="compact"
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    placeholder={gt`Search bots`}
                    aria-label={gt`Search bots`}
                    data-testid="bot-list-search"
                    className="min-w-0 flex-1"
                  />
                </div>
                <div data-testid="bots-chips" className="flex min-w-0 flex-col gap-1.5">
                  {layout.pinned.length > 0 ? (
                    <div
                      role="group"
                      aria-label={gt`Pinned bots`}
                      data-testid="bot-group-pinned"
                      className="flex flex-col gap-0.5"
                    >
                      <div className="flex items-center gap-1 px-1">
                        <PinIcon
                          aria-hidden
                          className="size-2.5 shrink-0 text-warning-foreground/80"
                        />
                        <span className="min-w-0 flex-1 truncate font-medium text-2xs text-sidebar-muted-foreground">
                          {gt`Pinned`}
                        </span>
                        <span className="text-3xs text-sidebar-muted-foreground/70 tabular-nums">
                          {layout.pinned.length}
                        </span>
                      </div>
                      <ul aria-label={gt`Pinned bots`} className="flex flex-col gap-0.5">
                        {layout.pinned.map(renderBotRow)}
                      </ul>
                    </div>
                  ) : null}
                  {layout.folders.map((group) => {
                    if (searching && group.bots.length === 0) return null;
                    const expanded = !group.folder.collapsed;
                    const showRows = expanded || searching;
                    return (
                      <div
                        key={group.folder.folderId}
                        role="group"
                        aria-label={group.folder.name}
                        data-testid={`bot-folder-group-${group.folder.folderId}`}
                        className="flex flex-col gap-0.5"
                      >
                        <div className="flex items-center gap-1 px-1">
                          <FolderIcon
                            aria-hidden
                            className="size-2.5 shrink-0 text-sidebar-muted-foreground opacity-70"
                          />
                          <span className="min-w-0 flex-1 truncate font-medium text-2xs text-sidebar-muted-foreground">
                            {group.folder.name}
                          </span>
                          <span className="text-3xs text-sidebar-muted-foreground/70 tabular-nums">
                            {group.bots.length}
                          </span>
                          <button
                            type="button"
                            aria-expanded={expanded}
                            aria-label={
                              expanded
                                ? gt`Collapse ${{ name: group.folder.name }}`
                                : gt`Expand ${{ name: group.folder.name }}`
                            }
                            data-testid={`bot-folder-toggle-${group.folder.folderId}`}
                            disabled={onToggleFolderCollapsed === undefined}
                            className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground disabled:opacity-40"
                            onClick={() => onToggleFolderCollapsed?.(group.folder)}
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
                        {showRows ? (
                          group.bots.length > 0 ? (
                            <ul
                              aria-label={group.folder.name}
                              data-testid={`bot-group-folder-${group.folder.folderId}`}
                              className="flex flex-col gap-0.5"
                            >
                              {group.bots.map(renderBotRow)}
                            </ul>
                          ) : !searching ? (
                            <p className="px-2 py-1 text-sidebar-muted-foreground text-2xs">
                              <T>No bots in this folder</T>
                            </p>
                          ) : null
                        ) : null}
                      </div>
                    );
                  })}
                  {layout.ungrouped.length > 0 ? (
                    <div
                      role="group"
                      aria-label={gt`Bots`}
                      data-testid="bot-group-ungrouped"
                      className="flex flex-col gap-0.5"
                    >
                      {layout.pinned.length > 0 || layout.folders.length > 0 ? (
                        <div className="flex items-center gap-1 px-1">
                          <span className="min-w-0 flex-1 truncate font-medium text-2xs text-sidebar-muted-foreground">
                            {gt`Bots`}
                          </span>
                          <span className="text-3xs text-sidebar-muted-foreground/70 tabular-nums">
                            {layout.ungrouped.length}
                          </span>
                        </div>
                      ) : null}
                      <ul aria-label={gt`Bots`} className="flex flex-col gap-0.5">
                        {layout.ungrouped.map(renderBotRow)}
                      </ul>
                    </div>
                  ) : null}
                  {searching && matchCount === 0 ? (
                    <p className="px-1 py-1 text-sidebar-muted-foreground text-xs">
                      {gt`No bots match “${{ query: query.trim() }}”`}
                    </p>
                  ) : null}
                  {!searching && visibleBots.length === 0 && effectiveBots.length > 0 ? (
                    <p className="px-1 py-1 text-sidebar-muted-foreground text-xs">
                      <T>No bots in this folder</T>
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  data-testid="bots-dock-create"
                  aria-label={gt`Create bot`}
                  disabled={!canCreate}
                  onClick={onCreateBot}
                  className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-lg border border-sidebar-border border-dashed px-1.5 py-1 text-sidebar-muted-foreground text-xs transition-colors hover:border-sidebar-foreground/40 hover:text-sidebar-foreground disabled:pointer-events-none disabled:opacity-50"
                >
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-current/40 border-dashed">
                    <PlusIcon aria-hidden className="size-3" />
                  </span>
                  <span className="font-medium">
                    <T>New Bot</T>
                  </span>
                </button>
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
