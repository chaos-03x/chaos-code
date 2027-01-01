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
  ChevronDownIcon,
  CircleAlertIcon,
  FolderIcon,
  HandIcon,
  PinIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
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
  readonly aggregatedErrors?: Readonly<Record<string, string>> | undefined;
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
  readonly onRetryAggregated?: (() => void) | undefined;
}

interface BotTopBarEntry {
  readonly environmentId: EnvironmentId | undefined;
  readonly machineLabel: string;
  readonly bot: BotSummary;
}

function isTransientEnvironmentNotConnected(message: string): boolean {
  return message.trim().toLowerCase().includes("selected environment is not connected");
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

export function BotListSearchInput({
  value,
  onValueChange,
}: {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
}) {
  const gt = useGT();
  return (
    <InputGroup className="min-w-0">
      <InputGroupAddon>
        <SearchIcon aria-hidden className="size-3.5 shrink-0" />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        size="compact"
        value={value}
        onChange={(event) => onValueChange(event.currentTarget.value)}
        placeholder={gt`Search bots`}
        aria-label={gt`Search bots`}
        data-testid="bot-list-search"
      />
      {value.length > 0 ? (
        <InputGroupAddon align="inline-end">
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt`Clear bot search`}
            onClick={() => onValueChange("")}
          >
            <XIcon />
          </Button>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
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
  aggregatedErrors,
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
  onRetryAggregated,
}: BotTopBarProps) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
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
  const layout = groupBotsForHeader(effectiveBots, folders, query, chatLabelByBotId);
  const searching = query.trim().length > 0;
  const showSearch = searchOpen || searching;
  const matchCount =
    layout.pinned.length +
    layout.folders.reduce((total, group) => total + group.bots.length, 0) +
    layout.ungrouped.length;
  const flatBots = [
    ...layout.pinned,
    ...layout.folders.flatMap((group) => group.bots),
    ...layout.ungrouped,
  ];
  const showFolderChrome = showSearch && layout.folders.length > 0;
  const showUnavailable = status === "unavailable" || disabled;
  const showSearchToggle =
    !collapsed &&
    effectiveBots.length > 0 &&
    !showUnavailable &&
    (showSearch || effectiveBots.length >= 6 || folders.length > 0);
  const transientEnvironmentError = error !== null && isTransientEnvironmentNotConnected(error);
  const environmentStillConnecting = selectedMachine?.connecting === true;
  const showError =
    status === "error" &&
    error !== null &&
    !(transientEnvironmentError && environmentStillConnecting);
  const loading = status === "loading" && effectiveBots.length === 0;
  const failedMachines = Object.entries(aggregatedErrors ?? {}).flatMap(([failedId, message]) => {
    if (failedId === String(environmentId) && (showUnavailable || showError)) return [];
    const label = machines.find((machine) => String(machine.environmentId) === failedId)?.label;
    return [{ label: label ?? failedId, message }];
  });
  const noEnvironment = environmentId === null;
  const canCreate = environmentId !== null && !showUnavailable && status !== "loading";
  const handToBotDisabled =
    onHandToBot === undefined || environmentId === null || showUnavailable || status !== "ready";
  const headerAccessory =
    effectiveBots.length > 0 || globalNeedsYou > 0 || busy ? (
      <span className="flex shrink-0 items-center gap-1.5">
        {effectiveBots.length > 0 ? (
          <span className="font-normal text-2xs text-sidebar-muted-foreground tabular-nums">
            {effectiveBots.length}
          </span>
        ) : null}
        {globalNeedsYou > 0 ? (
          <span
            data-testid="bots-global-needs-you"
            aria-label={gt`${{ count: globalNeedsYou }} need you`}
            className="rounded-sm bg-warning/16 px-1 font-medium text-3xs text-warning-foreground tabular-nums"
          >
            {globalNeedsYou}
          </span>
        ) : null}
        {busy ? <Spinner size="xs" tone="muted" /> : null}
      </span>
    ) : undefined;

  const renderBotRow = (bot: BotSummary) => {
    const active = bot.id === activeBotId;
    const entry = entryByBotId.get(String(bot.id));
    const machineLabel = entry?.machineLabel ?? "";
    const showChipMachineAttribution = showMachineAttribution && machineLabel.length > 0;
    const chipTooltip =
      showMachineTooltip && machineLabel.length > 0
        ? gt`${{ name: bot.name }} · ${{ machine: machineLabel }}`
        : null;
    const chipButton = (
      <Button
        type="button"
        variant={active ? "secondary" : "ghost-muted"}
        size="default"
        aria-pressed={active}
        aria-label={
          bot.needsYou > 0
            ? gt`${{ name: bot.name }}, ${{ count: bot.needsYou }} need you`
            : bot.name
        }
        data-testid={`bot-chip-${bot.id}`}
        onClick={() => onSelectBot(bot.id, entry?.environmentId)}
        className="h-8 w-full min-w-0 justify-start text-left sm:h-8"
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
          size={20}
          badge={bot.needsYou <= 0}
          className="pointer-events-none shrink-0"
        />
        <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
        {bot.pinned === true ? (
          <PinIcon aria-hidden className="size-2.5 shrink-0 text-warning-foreground/80" />
        ) : null}
        {showChipMachineAttribution ? (
          <span data-testid={`bot-chip-machine-${bot.id}`} className="sr-only">
            {machineLabel}
          </span>
        ) : null}
        {bot.needsYou > 0 ? (
          <span
            data-testid={`bot-needs-badge-${bot.id}`}
            className="shrink-0 font-medium text-2xs text-warning-foreground tabular-nums"
          >
            {bot.needsYou}
          </span>
        ) : bot.working > 0 ? (
          <span
            role="img"
            aria-label={gt`${{ count: bot.working }} working`}
            className="size-1.5 shrink-0 rounded-full bg-info"
          />
        ) : null}
      </Button>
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
      className="flex shrink-0 flex-col gap-1 pt-2"
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          data-testid="bots-collapse-toggle"
          onClick={() => setCollapsed((value) => !value)}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span
            data-testid="bots-label"
            className="inline-flex min-w-0 flex-1 items-center gap-1.5 truncate font-medium text-sidebar-foreground/90 text-sm"
          >
            <T>Bots</T>
          </span>
          {headerAccessory}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
              collapsed && "-rotate-90",
            )}
          />
        </button>
        {showSearchToggle ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={showSearch ? gt`Hide bot filters` : gt`Search or filter bots`}
                aria-pressed={showSearch}
                data-testid="bot-list-search-toggle"
                onClick={() => {
                  if (showSearch) setQuery("");
                  setSearchOpen((open) => !open);
                }}
              >
                <SearchIcon />
              </Button>
            }
            label={showSearch ? gt`Hide bot filters` : gt`Search or filter bots`}
          />
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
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
              <AlertDescription>{showUnavailable ? <T>Bots disabled</T> : error}</AlertDescription>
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

          {failedMachines.length > 0 ? (
            <Alert variant="error" size="compact" data-testid="bots-aggregated-error">
              <CircleAlertIcon />
              <AlertTitle>
                <T>Could not load bots</T>
              </AlertTitle>
              <AlertDescription>
                {failedMachines.map(({ label, message }) => `${label}: ${message}`).join(" · ")}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  onClick={onRetryAggregated ?? onRetry}
                >
                  <RefreshCwIcon />
                  <T>Retry</T>
                </Button>
              </AlertAction>
            </Alert>
          ) : null}

          {noEnvironment && !loading ? (
            <p className="px-1 text-2xs text-sidebar-muted-foreground">
              <T>Connect an environment</T>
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
              {showSearch ? <BotListSearchInput value={query} onValueChange={setQuery} /> : null}
              <div data-testid="bots-chips" className="flex min-w-0 flex-col gap-0.5">
                {searching && matchCount === 0 ? (
                  <Empty size="compact" className="min-h-0">
                    <EmptyHeader>
                      <EmptyTitle>
                        <span className="font-normal text-sidebar-muted-foreground text-xs">
                          <T>No matching bots</T>
                        </span>
                      </EmptyTitle>
                    </EmptyHeader>
                  </Empty>
                ) : showFolderChrome ? (
                  <>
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
                            <Button
                              type="button"
                              size="icon-micro"
                              variant="ghost-muted"
                              aria-expanded={expanded}
                              aria-label={
                                expanded
                                  ? gt`Collapse ${{ name: group.folder.name }}`
                                  : gt`Expand ${{ name: group.folder.name }}`
                              }
                              data-testid={`bot-folder-toggle-${group.folder.folderId}`}
                              disabled={onToggleFolderCollapsed === undefined}
                              onClick={() => onToggleFolderCollapsed?.(group.folder)}
                              className="size-5 shrink-0"
                            >
                              <ChevronDownIcon
                                aria-hidden
                                className={cn(
                                  "size-2.5 transition-transform",
                                  !expanded && "-rotate-90",
                                )}
                              />
                            </Button>
                          </div>
                          {showRows && group.bots.length > 0 ? (
                            <ul
                              aria-label={group.folder.name}
                              data-testid={`bot-group-folder-${group.folder.folderId}`}
                              className="flex flex-col gap-0.5"
                            >
                              {group.bots.map(renderBotRow)}
                            </ul>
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
                  </>
                ) : (
                  <ul aria-label={gt`Bots`} className="flex flex-col gap-0.5">
                    {flatBots.map(renderBotRow)}
                  </ul>
                )}
              </div>
            </div>
          ) : null}

          {status === "ready" &&
          effectiveBots.length === 0 &&
          !showUnavailable &&
          failedMachines.length === 0 ? (
            <Empty size="compact" className="min-h-0">
              <EmptyHeader>
                <EmptyTitle>
                  <span className="font-normal text-sidebar-muted-foreground text-xs">
                    <T>No bots</T>
                  </span>
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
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
    </section>
  );
}
