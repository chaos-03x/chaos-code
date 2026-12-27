import type { BotId } from "@t3tools/contracts/botMcp";
import type { BotNeedSummary, BotSummary } from "@t3tools/contracts/bots";
import type { BotSuggestionView } from "@t3tools/contracts/rpc";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  botIsApprovalWaitKind,
  botMascotAvatarKey,
  botWaitKindLabel,
  isBotWorkerActiveRunStatus,
  safeSuggestionLink,
  suggestionLinkLabel,
  type BotMascotActivity,
  type BotMascotState,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ClockIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  ListTodoIcon,
  MessageSquareIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SendIcon,
  ServerIcon,
  SettingsIcon,
  SquareIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, type ComponentProps } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { readThreadTurnItems } from "~/state/entities";
import { cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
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
import { ChaosBrandMascot } from "./ChaosBrandMascot";
import { workerDisplayStatus } from "./BotWorkerList";
import {
  botChatThreadRef,
  botThreadBindingBelongsToHome,
  type BotActionTraceView,
  type BotChatView,
  type BotGroupView,
  type BotMachineOption,
  type BotsControllerState,
  type BotSettingsDrawerTab,
  findBotThreadBinding,
  hasBotThreadId,
  useBotsSelector,
  useBotsStore,
} from "./useBotsController";

const RECONFIRM_SENTINEL_MACHINE_IDS = new Set(["restore-pending", "revoked-superseded"]);

export { safeSuggestionLink };

/** Reconfirmation always targets a real environment, never a recovery sentinel. */
export const resolveReconfirmTargetMachineId = (input: {
  readonly activeMachineId: string;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly selectedTargetEnvironmentId: string;
}): EnvironmentId | null => {
  const active = input.activeMachineId.trim();
  if (!RECONFIRM_SENTINEL_MACHINE_IDS.has(active)) {
    return active.length === 0 ? null : (active as EnvironmentId);
  }
  const selected = input.selectedTargetEnvironmentId.trim();
  if (selected.length > 0 && !RECONFIRM_SENTINEL_MACHINE_IDS.has(selected)) {
    return selected as EnvironmentId;
  }
  if (input.localEnvironmentId !== null && String(input.localEnvironmentId).trim().length > 0) {
    return input.localEnvironmentId;
  }
  return null;
};

export function BotMachineSwitcher({
  controller,
  botId,
  machines,
  compact = false,
  variant = "default",
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly compact?: boolean;
  readonly variant?: "default" | "inline";
}) {
  const gt = useGT();
  const [busy, setBusy] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [lastTarget, setLastTarget] = useState<EnvironmentId | null>(null);
  const [inlineOpen, setInlineOpen] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<EnvironmentId | null>(null);

  const coordinator =
    controller.coordinatorState?.botId === botId ? controller.coordinatorState : null;
  const activeMachineId =
    coordinator?.activeMachineId ??
    controller.selectedBot?.defaultMachine ??
    controller.environmentId ??
    "";
  const selectedMachine = machines.find((machine) => machine.environmentId === activeMachineId);
  const activeWorkers = controller.shell.workers.filter((worker) => {
    if (worker.botId !== botId) return false;
    const run = controller.workerRuns[`${worker.environmentId}:${worker.threadId}`];
    const status =
      run?.runStatus !== undefined && run.runStatus !== "unknown" ? run.runStatus : worker.status;
    return isBotWorkerActiveRunStatus(status) || worker.status === "needs_you";
  });
  const isRecovering = coordinator?.status === "recovering";
  const pendingSwitchId =
    coordinator?.status === "paused_switching" ? coordinator.pendingSwitchId : null;
  const reconfirmTarget = isRecovering
    ? resolveReconfirmTargetMachineId({
        activeMachineId: coordinator.activeMachineId,
        localEnvironmentId: controller.environmentId,
        selectedTargetEnvironmentId: activeMachineId,
      })
    : null;
  const canSwitch = busy === null && (coordinator === null || coordinator.status === "active");

  const machineItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.connected ? machine.label : `${machine.label} (${gt`offline`})`,
  }));

  const validateMoveTarget = (target: EnvironmentId): boolean => {
    if (busy !== null || target.length === 0 || target === activeMachineId) return false;
    const targetMachine = machines.find((machine) => machine.environmentId === target);
    if (targetMachine !== undefined && !targetMachine.connected) {
      setMoveError(gt`That machine is offline. Choose a connected machine.`);
      setLastTarget(null);
      return false;
    }
    return true;
  };

  const performMove = async (target: EnvironmentId) => {
    setBusy("move");
    setMoveError(null);
    setLastTarget(target);
    const result = await useBotsStore.getState().moveBot(botId, {
      targetEnvironmentId: target,
      expectedEpoch: coordinator?.activeEpoch ?? null,
    });
    if (!result.ok) {
      setMoveError(result.error.message);
    } else if (variant === "inline") {
      setPendingTarget(null);
      setInlineOpen(false);
    }
    setBusy(null);
  };

  const moveTo = async (target: EnvironmentId) => {
    if (!validateMoveTarget(target)) return;
    if (activeWorkers.length > 0) {
      const confirmed =
        (await requestConfirmDialog(
          gt`This Bot has active work. Moving it may pause that work until the move finishes. Move anyway?`,
          { variant: "destructive" },
        )) === true;
      if (!confirmed) return;
    }
    await performMove(target);
  };

  const requestInlineMove = (target: EnvironmentId) => {
    if (!validateMoveTarget(target)) return;
    if (activeWorkers.length > 0) {
      setPendingTarget(target);
      setMoveError(null);
      return;
    }
    void performMove(target);
  };

  const cancel = async () => {
    if (busy !== null || pendingSwitchId === null) return;
    setBusy("cancel");
    setMoveError(null);
    const result = await useBotsStore.getState().cancelSwitch(botId, pendingSwitchId);
    if (!result.ok) setMoveError(result.error.message);
    setBusy(null);
  };

  const reconfirm = async () => {
    if (busy !== null || reconfirmTarget === null || coordinator === null) return;
    setBusy("reconfirm");
    setMoveError(null);
    const result = await useBotsStore.getState().reconfirmCoordinator(botId, {
      targetEnvironmentId: reconfirmTarget,
      expectedEpoch: coordinator.activeEpoch,
    });
    if (!result.ok) setMoveError(result.error.message);
    setBusy(null);
  };

  const moveErrorBlock =
    moveError !== null ? (
      <div
        data-testid="bot-machine-move-error"
        className="flex flex-wrap items-center gap-1.5 text-destructive text-2xs"
      >
        <CircleAlertIcon aria-hidden className="size-3 shrink-0" />
        <span>
          {gt`Could not move this Bot.`} {moveError}
        </span>
        {lastTarget !== null ? (
          <Button
            type="button"
            size="micro"
            variant="outline"
            disabled={busy !== null}
            onClick={() => {
              if (variant === "inline") requestInlineMove(lastTarget);
              else void moveTo(lastTarget);
            }}
          >
            {gt`Retry`}
          </Button>
        ) : null}
      </div>
    ) : null;

  const recoveringBlock =
    isRecovering && coordinator !== null ? (
      <div
        data-testid="bot-switch-recovering"
        className="flex flex-wrap items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-2xs"
      >
        <span className="min-w-0 flex-1 text-warning-foreground">
          {gt`This Bot needs to be reconfirmed on its machine before it can continue.`}
        </span>
        {reconfirmTarget !== null ? (
          <Button
            type="button"
            size="micro"
            variant="outline"
            data-testid="bot-switch-reconfirm"
            disabled={busy !== null}
            onClick={() => void reconfirm()}
          >
            {busy === "reconfirm" ? <Spinner size="xs" /> : null}
            {gt`Reconfirm`}
          </Button>
        ) : (
          <span className="text-muted-foreground text-2xs">{gt`Choose a real machine first.`}</span>
        )}
      </div>
    ) : null;

  const pausedBlock =
    pendingSwitchId !== null ? (
      <div
        data-testid="bot-switch-paused"
        className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1.5 text-2xs"
      >
        <span className="min-w-0 flex-1 text-muted-foreground">
          {gt`A machine move is paused. Cancel it to keep using the Bot on its machine.`}
        </span>
        <Button
          type="button"
          size="micro"
          variant="outline"
          data-testid="bot-switch-cancel"
          disabled={busy !== null}
          onClick={() => void cancel()}
        >
          {busy === "cancel" ? <Spinner size="xs" /> : null}
          {gt`Cancel switch`}
        </Button>
      </div>
    ) : null;

  if (variant === "inline") {
    const selectedLabel = selectedMachine?.label ?? gt`Choose a machine`;
    const pendingMachine =
      pendingTarget === null
        ? null
        : (machines.find((machine) => machine.environmentId === pendingTarget) ?? null);
    return (
      <span data-testid="bot-machine-switcher-wrap" className="inline-flex min-w-0">
        <Popover
          open={inlineOpen}
          onOpenChange={(open) => {
            setInlineOpen(open);
            if (!open) {
              setPendingTarget(null);
              setMoveError(null);
            }
          }}
        >
          <PopoverTrigger
            render={
              <button
                type="button"
                data-testid="bot-machine-switcher"
                aria-label={gt`Run on machine`}
                disabled={machines.length === 0}
                className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-0.5 rounded-md px-1 py-0.5 font-medium text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60 aria-expanded:bg-accent aria-expanded:text-foreground"
              />
            }
          >
            <span className="truncate">{selectedLabel}</span>
            {busy === "move" ? (
              <Spinner size="xs" tone="muted" />
            ) : (
              <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-70" />
            )}
          </PopoverTrigger>
          <PopoverPopup
            side="bottom"
            align="start"
            sideOffset={6}
            width="md"
            padding="compact"
            aria-label={gt`Switch machine`}
          >
            <div className="flex flex-col gap-1.5" data-testid="bot-machine-switcher-popover">
              <div className="flex flex-col gap-0.5 px-1.5 pt-0.5">
                <span className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
                  {gt`Run on`}
                </span>
                <span className="font-semibold text-xs">{gt`Switch machine`}</span>
              </div>
              <div
                role="radiogroup"
                aria-label={gt`Choose a machine`}
                className="flex flex-col gap-0.5"
              >
                {machines.map((machine) => {
                  const current = machine.environmentId === activeMachineId;
                  const isPending = pendingTarget === machine.environmentId;
                  return (
                    <button
                      key={machine.environmentId}
                      type="button"
                      role="radio"
                      aria-checked={current}
                      data-testid={`bot-machine-option-${machine.environmentId}`}
                      disabled={!canSwitch || !machine.connected || busy !== null}
                      onClick={() => {
                        if (current) {
                          setInlineOpen(false);
                          return;
                        }
                        requestInlineMove(machine.environmentId);
                      }}
                      className={cn(
                        "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-50 sm:min-h-10",
                        current && "bg-muted/60",
                        isPending && "bg-primary/10 ring-1 ring-primary/30",
                      )}
                    >
                      <span
                        className={cn(
                          "flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground",
                          current && "bg-primary/10 text-primary",
                        )}
                      >
                        <EnvironmentMachineIcon kind={machine.machine} className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">{machine.label}</span>
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        {current ? (
                          <CheckIcon aria-hidden className="size-3.5 text-primary" />
                        ) : !machine.connected ? (
                          gt`Offline`
                        ) : (
                          gt`Switch`
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
              {activeWorkers.length > 0 && canSwitch ? (
                <Alert variant="warning" size="compact" data-testid="bot-machine-activity-warning">
                  <CircleAlertIcon />
                  <AlertDescription>
                    {gt`This Bot has active work. Moving it may pause that work until the move finishes.`}
                  </AlertDescription>
                </Alert>
              ) : null}
              {moveErrorBlock}
              {recoveringBlock}
              {pausedBlock}
              {pendingTarget !== null && pendingMachine !== null && canSwitch ? (
                <div
                  data-testid="bot-machine-inline-confirm"
                  className="flex items-center justify-end gap-1.5 px-1 pb-0.5"
                >
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={busy !== null}
                    onClick={() => setPendingTarget(null)}
                  >
                    {gt`Cancel`}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    data-testid="bot-machine-inline-confirm-move"
                    disabled={busy !== null}
                    onClick={() => {
                      if (pendingTarget !== null) void performMove(pendingTarget);
                    }}
                  >
                    {busy === "move" ? <Spinner size="xs" /> : null}
                    {gt`Move to ${{ machine: pendingMachine.label }}`}
                  </Button>
                </div>
              ) : null}
            </div>
          </PopoverPopup>
        </Popover>
      </span>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="bot-machine-switcher-wrap">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0 text-muted-foreground text-xs">{gt`Run on:`}</span>
        <Select
          items={machineItems}
          value={selectedMachine?.environmentId ?? null}
          onValueChange={(value) => {
            if (typeof value === "string" && value.length > 0) {
              void moveTo(value as EnvironmentId);
            }
          }}
        >
          <SelectTrigger
            size="xs"
            data-testid="bot-machine-switcher"
            aria-label={gt`Run on machine`}
            disabled={!canSwitch || machines.length === 0}
            className={cn("h-7 min-w-0", compact ? "max-w-56" : "max-w-48")}
          >
            <ServerIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            <SelectValue placeholder={gt`Choose a machine`} />
            {busy === "move" ? <Spinner size="xs" tone="muted" /> : null}
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {machines.map((machine) => (
              <SelectItem
                key={machine.environmentId}
                value={machine.environmentId}
                disabled={!machine.connected}
              >
                <EnvironmentMachineIcon kind={machine.machine} className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{machine.label}</span>
                {!machine.connected ? (
                  <span className="text-muted-foreground text-2xs">{gt`Offline`}</span>
                ) : null}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>

      {activeWorkers.length > 0 && canSwitch ? (
        <p data-testid="bot-machine-activity-warning" className="text-warning-foreground text-2xs">
          {gt`This Bot has active work. Moving it may pause that work until the move finishes.`}
        </p>
      ) : null}

      {moveErrorBlock}
      {recoveringBlock}
      {pausedBlock}
    </div>
  );
}

function summaryForBinding(
  controller: BotsControllerState,
  botId: BotId,
): Pick<BotSummary, "name" | "mascot" | "status"> {
  const summary = controller.shell.bots.find((bot) => bot.id === botId);
  if (summary !== undefined) return summary;
  const record = controller.botRecords.find((bot) => bot.botId === botId);
  if (record !== undefined) {
    return {
      name: record.name,
      status: record.status,
      ...(record.mascot === null ? {} : { mascot: record.mascot }),
    };
  }
  return { name: "Bot", status: "active" };
}

function actionTraceTime(action: BotActionTraceView): number {
  const raw = action.updatedAt || action.createdAt;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function latestConfirmedReportAction(
  actions: ReadonlyArray<BotActionTraceView>,
  workerId: string | null,
): BotActionTraceView | null {
  const id = workerId?.trim() ?? "";
  if (id.length === 0) return null;
  let latest: BotActionTraceView | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const action of actions) {
    const command = action.commandType.trim().toLowerCase();
    if (command !== "worker.report" && command !== "bot.worker.report") continue;
    if ((action.workerId ?? "").trim() !== id) continue;
    if (action.reportConfirmed !== true) continue;
    if (
      action.reportKind !== "completed" &&
      action.reportKind !== "progress" &&
      action.reportKind !== "needs_input"
    ) {
      continue;
    }
    const status = action.status.trim().toLowerCase();
    if (status !== "accepted" && status !== "completed" && status !== "launched") continue;
    const time = actionTraceTime(action);
    if (time >= latestTime) {
      latest = action;
      latestTime = time;
    }
  }
  return latest;
}

type OwnerEntry =
  | {
      readonly type: "wait";
      readonly key: string;
      readonly wait: BotsControllerState["waits"][number];
    }
  | { readonly type: "need"; readonly key: string; readonly need: BotNeedSummary };

function ownerEntryIsApproval(entry: OwnerEntry): boolean {
  return botIsApprovalWaitKind(entry.type === "wait" ? entry.wait.kind : entry.need.kind);
}

function ownerEntryApprovalRank(entry: OwnerEntry): number {
  return ownerEntryIsApproval(entry) ? 0 : 1;
}

function waitKindMetaLabel(kind: string): string | null {
  const label = botWaitKindLabel(kind);
  return label === "Question for you" ? null : label;
}

function historyRoleLabel(gt: ReturnType<typeof useGT>, role: string): string {
  switch (role) {
    case "user":
      return gt`You`;
    case "assistant":
      return gt`Bot`;
    case "tool":
      return gt`Tool`;
    case "system":
      return gt`System`;
    default:
      return gt`Message`;
  }
}

function groupIncludesBot(group: BotGroupView, botId: BotId): boolean {
  const candidate = group as BotGroupView & {
    readonly memberBotIds?: ReadonlyArray<string>;
    readonly members?: ReadonlyArray<string | { readonly botId?: string | null }>;
  };
  if (Array.isArray(candidate.memberBotIds)) {
    return candidate.memberBotIds.some((id) => String(id) === String(botId));
  }
  if (Array.isArray(candidate.members)) {
    return candidate.members.some((member) =>
      typeof member === "string"
        ? member === String(botId)
        : member !== null && String(member.botId ?? "") === String(botId),
    );
  }
  return true;
}

function CompactActionPill({
  variant = "default",
  className,
  ...props
}: ComponentProps<"button"> & {
  readonly variant?: "default" | "outline";
}) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "h-8 px-3 shrink-0 whitespace-nowrap",
        "min-w-16 [&_svg]:size-3.5",
        "relative inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border font-medium text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64",
        variant === "outline"
          ? "border-input bg-popover text-foreground shadow-xs/5 hover:bg-accent/50"
          : "border-primary bg-primary text-primary-foreground shadow-xs hover:bg-primary/90",
        className,
      )}
    />
  );
}

export interface BotHomePanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly controller?: BotsControllerState | undefined;
  readonly onOpenThread?: ((ref: ScopedThreadRef) => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly onCloseTab?: (() => void) | undefined;
  readonly machines?: ReadonlyArray<BotMachineOption> | undefined;
}

/**
 * The bound Bot the compact home must select itself, or null when it can render or wait.
 * The desktop Sidebar is the usual selector; on a phone-width viewport its portal mounts after
 * the panel, so the environment selection resets the earlier choice and nothing picks it back up.
 */
export function botHomeSelectionTarget(
  controller: BotsControllerState,
  boundBotId: BotId | null,
  syncedBoundKey: string | null = null,
): BotId | null {
  if (boundBotId === null || controller.environmentId === null) return null;
  if (controller.disabled || controller.status === "unavailable") return null;
  if (controller.selectedBotId === boundBotId && controller.selectedBot !== null) return null;
  const currentBoundKey = `${String(controller.environmentId)}:${String(boundBotId)}`;
  if (
    controller.selectedBotId !== null &&
    controller.selectedBotId !== boundBotId &&
    syncedBoundKey === currentBoundKey
  ) {
    return null;
  }
  return boundBotId;
}

export function BotHomePanel({
  threadRef,
  controller: controllerOverride,
  onOpenThread,
  onOpenSettings,
  onOpenGroup,
  onCloseTab,
  machines,
}: BotHomePanelProps) {
  const gt = useGT();
  const storeController = useBotsSelector((state) => state.controller);
  const controller = controllerOverride ?? storeController;
  const storeMachines = useBotsSelector((state) => state.machines);
  const machineOptions = machines ?? storeMachines;
  const botCapable = useBotsSelector((state) => state.botCapableEnvironmentIds);
  const binding = findBotThreadBinding(controller.threadBindings, threadRef);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [showAllNeeds, setShowAllNeeds] = useState(false);
  const [answeringWaitId, setAnsweringWaitId] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{
    readonly message: string;
    readonly retry: () => void;
  } | null>(null);
  const [suggestionNotice, setSuggestionNotice] = useState<{
    readonly title: string;
    readonly startedThreadId: ThreadId | null;
  } | null>(null);
  const [expandedSuggestionAsks, setExpandedSuggestionAsks] = useState<ReadonlyArray<string>>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted Bot groups when the compact home panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadGroups();
  }, []);

  const boundBotId = binding?.botId ?? null;
  const boundThreadKey = `${String(threadRef.environmentId)}:${String(threadRef.threadId)}`;
  const noticeScope = `${boundBotId ?? ""}:${boundThreadKey}`;
  const [syncedNoticeScope, setSyncedNoticeScope] = useState(noticeScope);
  const currentBoundKey =
    controller.environmentId !== null && boundBotId !== null
      ? `${String(controller.environmentId)}:${String(boundBotId)}`
      : null;
  const [syncedBoundKey, setSyncedBoundKey] = useState<string | null>(() =>
    currentBoundKey !== null && controller.selectedBotId === boundBotId ? currentBoundKey : null,
  );

  // Bot A's "Started ..." notice must not linger on Bot B's panel.
  if (syncedNoticeScope !== noticeScope) {
    setSyncedNoticeScope(noticeScope);
    setSuggestionNotice(null);
    setArchivedOpen(false);
    setGroupsOpen(false);
    setMenuOpen(false);
    setResetConfirmOpen(false);
  }
  if (
    currentBoundKey !== null &&
    controller.selectedBotId === boundBotId &&
    syncedBoundKey !== currentBoundKey
  ) {
    setSyncedBoundKey(currentBoundKey);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the bound Bot's suggestions from the environment RPC
  useEffect(() => {
    if (boundBotId === null) return;
    void useBotsStore.getState().loadSuggestions(boundBotId);
  }, [boundBotId]);

  // The compact Bot home can mount before the Sidebar selects its Bot (for example inside the
  // mobile sheet portal), so it focuses the bound Bot itself once the environment is known.
  const boundSelectionTarget = botHomeSelectionTarget(controller, boundBotId, syncedBoundKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- selects the bound Bot so the compact home leaves its loading state
  useEffect(() => {
    if (boundSelectionTarget === null) return;
    void useBotsStore.getState().selectBot(boundSelectionTarget);
  }, [boundSelectionTarget]);

  const coordinatorBotId = binding?.botId ?? null;
  const coordinatorBotSummary =
    coordinatorBotId === null ? null : summaryForBinding(controller, coordinatorBotId);
  const coordinatorWorkspaceMatches =
    coordinatorBotId !== null &&
    controller.selectedBotId === coordinatorBotId &&
    controller.selectedBot !== null;
  const coordinatorEnvironmentId =
    controller.environmentId !== null ? String(controller.environmentId) : null;
  const coordinatorWorkers =
    coordinatorBotId === null
      ? []
      : controller.shell.workers.filter((worker) => worker.botId === coordinatorBotId);
  const coordinatorWorkerRunStatus = (worker: (typeof coordinatorWorkers)[number]): string => {
    const run = controller.workerRuns[`${worker.environmentId}:${worker.threadId}`];
    return run?.runStatus !== undefined && run.runStatus !== "unknown"
      ? run.runStatus
      : worker.status;
  };
  const coordinatorActiveWorkers = coordinatorWorkers.filter((worker) => {
    const status = coordinatorWorkerRunStatus(worker);
    if (worker.controlState === "user_taken_over") {
      return status !== "completed" && status !== "failed" && status !== "idle";
    }
    return status === "running";
  });
  const coordinatorWaitingWorkers = coordinatorWorkers.filter((worker) => {
    if (worker.controlState === "user_taken_over") return false;
    const status = coordinatorWorkerRunStatus(worker);
    return status === "waiting" || status === "needs_you";
  });
  const coordinatorWorkerEntries = coordinatorWorkers.flatMap((worker) => {
    const threadId = worker.threadId;
    if (!hasBotThreadId(threadId)) return [];
    const key = `${worker.environmentId}:${threadId}`;
    const workerId = controller.workerIds[key] ?? null;
    const run = controller.workerRuns[key];
    const avatarId = botMascotWorkerAvatarId(
      String(worker.environmentId),
      String(threadId),
      workerId,
    );
    const displayStatus = workerDisplayStatus({
      controlState: worker.controlState,
      runStatus: run?.runStatus ?? "unknown",
      workerStatus: worker.status,
    });
    return [{ worker, avatarId, workerId, key, run, displayStatus }];
  });
  const coordinatorWorkerByKey = new Map(
    coordinatorWorkerEntries.map((entry) => [entry.key, entry] as const),
  );
  const coordinatorActions = coordinatorWorkspaceMatches ? controller.actions : [];
  const coordinatorActionCorrelation = botMascotWorkerActionCorrelation(coordinatorActions);
  const coordinatorActiveWorkerKeys = new Set(
    coordinatorActiveWorkers.map((worker) => `${worker.environmentId}:${worker.threadId}`),
  );
  const coordinatorWaitingWorkerKeys = new Set(
    coordinatorWaitingWorkers.map((worker) => `${worker.environmentId}:${worker.threadId}`),
  );
  const coordinatorRecentReportEntries = coordinatorWorkerEntries.flatMap((entry) => {
    if (entry.worker.controlState === "user_taken_over") return [];
    if (coordinatorActiveWorkerKeys.has(entry.key) || coordinatorWaitingWorkerKeys.has(entry.key)) {
      return [];
    }
    const report = latestConfirmedReportAction(coordinatorActions, entry.workerId);
    return report === null ? [] : [{ ...entry, report }];
  });
  const mainTurnActivity = resolveBotMascotActivityFromTurnItems(readThreadTurnItems(threadRef));
  const mainActivity: BotMascotActivity =
    mainTurnActivity !== "focus"
      ? mainTurnActivity
      : coordinatorActiveWorkers.length > 0
        ? "dispatching"
        : "focus";
  const coordinatorItems = coordinatorWorkspaceMatches ? controller.shell.items : [];
  const coordinatorWaits = coordinatorWorkspaceMatches ? controller.waits : [];
  const coordinatorOwnerNeeds =
    coordinatorBotId === null
      ? []
      : controller.shell.needs.filter(
          (need) => need.botId === coordinatorBotId && need.passive !== true,
        );
  const coordinatorPassiveNeeds =
    coordinatorBotId === null
      ? []
      : controller.shell.needs.filter(
          (need) => need.botId === coordinatorBotId && need.passive === true,
        );
  const coordinatorActiveWaits =
    coordinatorBotId === null
      ? []
      : coordinatorWaits.filter(
          (wait) => wait.status === "active" && String(wait.botId) === String(coordinatorBotId),
        );
  const coordinatorMainState: BotMascotState =
    coordinatorBotSummary?.status === "paused" || coordinatorBotSummary?.status === "archived"
      ? "paused"
      : coordinatorOwnerNeeds.length > 0 || coordinatorActiveWaits.length > 0
        ? "needs-you"
        : coordinatorActiveWorkers.length > 0
          ? "working"
          : coordinatorWaitingWorkers.length > 0 || coordinatorPassiveNeeds.length > 0
            ? "waiting"
            : "idle";
  const coordinatorEvents =
    coordinatorEnvironmentId === null || coordinatorBotId === null
      ? []
      : buildBotMascotObservedEvents({
          environmentId: coordinatorEnvironmentId,
          botId: String(coordinatorBotId),
          botStatus: coordinatorBotSummary?.status ?? null,
          workers: coordinatorWorkerEntries.map(({ worker, avatarId, workerId, run }) => {
            const correlation =
              workerId === null ? undefined : coordinatorActionCorrelation.get(workerId);
            return {
              avatarId,
              workerId,
              botId: String(coordinatorBotId),
              environmentId: String(worker.environmentId),
              threadId: String(worker.threadId),
              itemId: correlation?.itemId ?? null,
              delegationId: correlation?.delegationId ?? null,
              dispatchRefId: correlation?.dispatchRefId ?? null,
              controlState: worker.controlState,
              status: worker.status,
              runStatus: run?.runStatus,
              latestRunId: run?.latestRunId ?? null,
            };
          }),
          actions: coordinatorActions,
          items: coordinatorItems.map((item) => ({ id: item.id, status: item.status })),
          waits: coordinatorWaits.map((wait) => ({ waitId: wait.waitId, status: wait.status })),
          workerIdByThreadKey: controller.workerIds,
        });
  const coordinatorVisibleAvatars =
    coordinatorEnvironmentId === null || coordinatorBotId === null
      ? []
      : [
          botMascotAvatarKey(coordinatorEnvironmentId, String(coordinatorBotId)),
          ...coordinatorWorkerEntries
            .filter(({ worker }) => coordinatorActiveWorkers.includes(worker))
            .map(({ avatarId }) => botMascotAvatarKey(coordinatorEnvironmentId, avatarId)),
          ...coordinatorRecentReportEntries.map(({ avatarId }) =>
            botMascotAvatarKey(coordinatorEnvironmentId, avatarId),
          ),
        ];
  const coordinatorBots = [
    ...(coordinatorBotId === null || coordinatorEnvironmentId === null
      ? []
      : [
          {
            environmentId: coordinatorEnvironmentId,
            botId: String(coordinatorBotId),
            state: coordinatorMainState,
            activity: mainActivity,
          },
        ]),
    ...coordinatorWorkerEntries.map(({ worker, avatarId, run, displayStatus }) => ({
      environmentId: coordinatorEnvironmentId ?? "",
      botId: avatarId,
      state: botMascotStateFromWorkerStatus(displayStatus),
      activity: resolveBotMascotActivityFromTurnItems(
        readThreadTurnItems({ environmentId: worker.environmentId, threadId: worker.threadId }),
        { runId: run?.latestRunId ?? null },
      ),
    })),
  ];
  const reducedMotion = useBotMascotReducedMotion();
  const coordinatorSnapshot = useBotMascotEventCoordinator({
    enabled:
      binding !== null &&
      botCapable !== null &&
      botCapable.length > 0 &&
      coordinatorEnvironmentId !== null,
    environmentId: coordinatorEnvironmentId,
    hydrateKey: `${coordinatorBotId ?? ""}|${coordinatorWorkspaceMatches ? "workspace" : "empty"}`,
    bots: coordinatorBots,
    visibleAvatars: coordinatorVisibleAvatars,
    events: coordinatorEvents,
    reducedMotion,
  });

  if (botCapable === null || botCapable.length === 0) return null;

  if (binding === null) {
    return (
      <section
        data-testid="bot-home-panel"
        aria-label={gt`Bot home`}
        className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background text-foreground"
      >
        <div
          data-testid="bot-home-empty"
          className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center"
        >
          <ChaosBrandMascot size={44} className="mb-1 shrink-0" />
          <p className="text-muted-foreground text-xs">
            {gt`This thread is no longer linked to a Bot.`}
          </p>
          <Button
            type="button"
            size="micro"
            variant="outline"
            data-testid="bot-home-close-tab"
            onClick={() => onCloseTab?.()}
          >
            {gt`Close tab`}
          </Button>
        </div>
      </section>
    );
  }

  const botId = binding.botId;
  const bot = summaryForBinding(controller, botId);
  const workspaceMatches = controller.selectedBotId === botId && controller.selectedBot !== null;
  const items = workspaceMatches ? controller.shell.items : [];
  const waits = workspaceMatches ? controller.waits : [];
  const sideChats = workspaceMatches ? controller.sideChats : [];
  const homeChat = workspaceMatches ? controller.selectedHomeChat : null;
  const workers = controller.shell.workers.filter((worker) => worker.botId === botId);
  const needs = controller.shell.needs.filter((need) => need.botId === botId);
  const ownerNeeds = needs.filter((need) => need.passive !== true);
  const passiveNeeds = needs.filter((need) => need.passive === true);
  const activeWaits = waits.filter(
    (wait) => wait.status === "active" && String(wait.botId) === String(botId),
  );
  const matchedNeedIds = new Set(activeWaits.map((wait) => `${botId}:wait:${wait.waitId}`));
  const unmatchedNeeds = ownerNeeds.filter((need) => !matchedNeedIds.has(need.id));
  const ownerEntries: OwnerEntry[] = [
    ...activeWaits.map((wait): OwnerEntry => ({ type: "wait", key: `wait:${wait.waitId}`, wait })),
    ...unmatchedNeeds.map((need): OwnerEntry => ({ type: "need", key: `need:${need.id}`, need })),
  ].toSorted((left, right) => ownerEntryApprovalRank(left) - ownerEntryApprovalRank(right));
  const visibleOwnerEntries = showAllNeeds ? ownerEntries : ownerEntries.slice(0, 5);
  const hiddenNeedsCount = ownerEntries.length - visibleOwnerEntries.length;
  const activeItems = items.filter(
    (item) =>
      item.status !== "done" &&
      item.status !== "cancelled" &&
      item.status !== "needs_you" &&
      item.status !== "waiting",
  );
  const coordinator =
    controller.coordinatorState?.botId === botId ? controller.coordinatorState : null;
  const recovering = coordinator?.status === "recovering";
  const workerRunStatusFor = (worker: (typeof workers)[number]): string => {
    const run = controller.workerRuns[`${worker.environmentId}:${worker.threadId}`];
    return run?.runStatus !== undefined && run.runStatus !== "unknown"
      ? run.runStatus
      : worker.status;
  };
  const activeWorkers = workers.filter((worker) => {
    const status = workerRunStatusFor(worker);
    if (worker.controlState === "user_taken_over") {
      return status !== "completed" && status !== "failed" && status !== "idle";
    }
    return status === "running";
  });
  const waitingWorkers = workers.filter((worker) => {
    if (worker.controlState === "user_taken_over") return false;
    const status = workerRunStatusFor(worker);
    return status === "waiting" || status === "needs_you";
  });
  const mascotState =
    bot.status === "paused" || bot.status === "archived"
      ? "paused"
      : ownerEntries.length > 0
        ? "needs-you"
        : activeWorkers.length > 0
          ? "working"
          : waitingWorkers.length > 0 || passiveNeeds.length > 0
            ? "waiting"
            : "idle";
  const coordinatorMainAvatarKey =
    coordinatorEnvironmentId === null
      ? null
      : botMascotAvatarKey(coordinatorEnvironmentId, String(botId));
  const mainCoordinatorSnapshot =
    coordinatorMainAvatarKey === null
      ? null
      : (coordinatorSnapshot.bots[coordinatorMainAvatarKey] ?? null);
  const mainCelebrating =
    mainCoordinatorSnapshot !== null && mainCoordinatorSnapshot.celebration !== null;
  const mainHandoff = mainCoordinatorSnapshot?.handoff ?? null;
  const mainStar =
    mainCoordinatorSnapshot === null
      ? null
      : botMascotStarTransferringFromStar(mainCoordinatorSnapshot.star);
  const activeWorkCount = activeItems.length + activeWorkers.length;
  const pendingSwitchId =
    coordinator?.status === "paused_switching" ? coordinator.pendingSwitchId : null;
  const statusLine =
    pendingSwitchId !== null
      ? gt`Move paused`
      : recovering
        ? gt`Recovering`
        : activeWorkCount > 0
          ? gt`${{ count: activeWorkCount }} in progress`
          : ownerEntries.length > 0
            ? gt`Needs you`
            : gt`Idle`;
  const homeMachineId =
    coordinator?.activeMachineId ??
    controller.selectedBot?.defaultMachine ??
    controller.environmentId ??
    "";
  const machineLabelFor = (environmentId: EnvironmentId): string =>
    machineOptions.find((machine) => machine.environmentId === environmentId)?.label ??
    String(environmentId);
  const groupsForBot = controller.groups.filter((group) => groupIncludesBot(group, botId));
  const openSuggestions = workspaceMatches
    ? controller.suggestions.filter(
        (suggestion) => suggestion.botId === botId && suggestion.status === "open",
      )
    : [];
  const hasActiveSections =
    ownerEntries.length > 0 ||
    openSuggestions.length > 0 ||
    activeWorkCount > 0 ||
    coordinatorRecentReportEntries.length > 0 ||
    waitingWorkers.length > 0 ||
    passiveNeeds.length > 0;
  const historySegments =
    homeChat !== null && controller.chatHistoryChatId === homeChat.chatId
      ? controller.chatHistory
      : [];

  const openSettings = (tab: BotSettingsDrawerTab = "memory") => {
    if (onOpenSettings !== undefined) {
      onOpenSettings();
      return;
    }
    useBotsStore.getState().openSettingsDrawer(tab);
  };

  const toggleArchivedHistory = () => {
    if (homeChat === null) return;
    if (archivedOpen) {
      setArchivedOpen(false);
      return;
    }
    setArchivedOpen(true);
    void useBotsStore.getState().loadChatHistory({ botId, chatId: homeChat.chatId });
  };

  const resetHome = async () => {
    if (busy !== null) return;
    setBusy("reset-home");
    setActionError(null);
    const chat = await useBotsStore.getState().resetHomeChat(botId, homeChat?.chatId ?? undefined);
    setBusy(null);
    if (chat === null) {
      const latest = useBotsStore.getState().controller;
      reportError(
        latest.notice ?? latest.error ?? gt`Could not reset the home chat.`,
        () => void resetHome(),
      );
    }
  };

  const stopHomeWorker = async (worker: (typeof workers)[number]) => {
    if (busy !== null) return;
    const workerId = controller.workerIds[`${worker.environmentId}:${worker.threadId}`];
    if (workerId === undefined) return;
    setBusy(`stop:${worker.threadId}`);
    setActionError(null);
    const result = await useBotsStore.getState().stopWorker({
      botId: worker.botId,
      workerId,
      environmentId: worker.environmentId,
      threadId: worker.threadId,
    });
    setBusy(null);
    if (!result.ok) {
      reportError(result.error.message, () => void stopHomeWorker(worker));
    }
  };

  const openGroup = (groupId: string) => {
    if (onOpenGroup !== undefined) {
      onOpenGroup(groupId);
      return;
    }
    useBotsStore.getState().openWorkspace("groups");
    void useBotsStore.getState().selectGroup(groupId);
  };

  const openThreadRef = (ref: ScopedThreadRef | null) => {
    if (ref === null) return;
    onOpenThread?.(ref);
  };

  const bindingThreadRef = (chatId: string | null | undefined): ScopedThreadRef | null => {
    if (chatId === null || chatId === undefined || chatId.length === 0) return null;
    const match = Object.values(controller.threadBindings).find(
      (entry) =>
        String(entry.botId) === String(botId) &&
        entry.chatId === chatId &&
        botThreadBindingBelongsToHome(entry, controller.environmentId),
    );
    return match === undefined
      ? null
      : { environmentId: match.environmentId, threadId: match.threadId };
  };

  const openChatById = (chatId: string | null | undefined) => {
    const ref = bindingThreadRef(chatId);
    if (ref !== null) {
      openThreadRef(ref);
      return;
    }
    if (homeChat !== null && chatId === homeChat.chatId) {
      void openHomeChat();
      return;
    }
    openSettings();
  };

  const reportError = (message: string, retry: () => void) => {
    setActionError({ message, retry });
  };

  const answerWait = async (
    waitId: string,
    decision: { readonly kind: "approve" | "reject" | "answer"; readonly text?: string },
  ) => {
    if (busy !== null) return;
    setBusy(`wait:${waitId}:${decision.kind}`);
    setActionError(null);
    const result = await useBotsStore.getState().answerWait(botId, waitId, decision);
    if (result.ok) {
      setAnsweringWaitId(null);
      setAnswerText("");
    } else {
      reportError(result.error.message, () => void answerWait(waitId, decision));
    }
    setBusy(null);
  };

  const actOnSuggestion = async (suggestion: BotSuggestionView, action: "accept" | "dismiss") => {
    if (busy !== null) return;
    setBusy(`suggestion:${suggestion.suggestionId}:${action}`);
    setActionError(null);
    if (action === "accept") {
      const result = await useBotsStore.getState().acceptSuggestion(suggestion.suggestionId);
      if (!result.ok) {
        reportError(result.error.message, () => void actOnSuggestion(suggestion, action));
      } else {
        setSuggestionNotice({
          title: suggestion.title,
          startedThreadId: result.startedThreadId ?? null,
        });
      }
      setBusy(null);
      return;
    }
    const result = await useBotsStore.getState().dismissSuggestion(suggestion.suggestionId);
    if (!result.ok) {
      reportError(result.error.message, () => void actOnSuggestion(suggestion, action));
    }
    setBusy(null);
  };

  const openHomeChat = async () => {
    if (busy !== null) return;
    const ready = botChatThreadRef(homeChat);
    if (ready !== null) {
      openThreadRef(ready);
      return;
    }
    setBusy("home-chat");
    setActionError(null);
    const result = await useBotsStore.getState().openBotHomeThread(botId);
    setBusy(null);
    if (result.kind === "ready") openThreadRef(result.threadRef);
    else if (result.kind === "error") reportError(result.message, () => void openHomeChat());
  };

  const openStartedSuggestionChat = (startedThreadId: ThreadId | null) => {
    if (startedThreadId !== null) {
      openThreadRef({
        environmentId: controller.environmentId ?? threadRef.environmentId,
        threadId: startedThreadId,
      });
      return;
    }
    void openHomeChat();
  };

  const toggleSuggestionAsk = (suggestionId: string) => {
    setExpandedSuggestionAsks((current) =>
      current.includes(suggestionId)
        ? current.filter((entry) => entry !== suggestionId)
        : [...current, suggestionId],
    );
  };

  const retrySideChat = async (chat: BotChatView) => {
    if (busy !== null) return;
    const ready = botChatThreadRef(chat);
    if (ready !== null) {
      openThreadRef(ready);
      return;
    }
    setBusy(`chat:${chat.chatId}`);
    setActionError(null);
    const ensured = await useBotsStore.getState().ensureChatReady(botId, chat.chatId);
    setBusy(null);
    const ref = botChatThreadRef(ensured);
    if (ref !== null) {
      openThreadRef(ref);
      return;
    }
    if (ensured === null) {
      const latest = useBotsStore.getState().controller;
      reportError(
        latest.notice ?? latest.error ?? gt`Could not open this side chat.`,
        () => void retrySideChat(chat),
      );
    }
  };

  const createSideChat = async () => {
    if (busy !== null) return;
    setBusy("new-side-chat");
    setActionError(null);
    const chat = await useBotsStore.getState().openSideChat(botId, gt`Side chat`);
    if (chat === null) {
      setBusy(null);
      const latest = useBotsStore.getState().controller;
      reportError(
        latest.notice ?? latest.error ?? gt`Could not create a side chat.`,
        () => void createSideChat(),
      );
      return;
    }
    const ready = botChatThreadRef(chat);
    if (ready !== null) {
      setBusy(null);
      openThreadRef(ready);
      return;
    }
    const ensured = await useBotsStore.getState().ensureChatReady(botId, chat.chatId);
    setBusy(null);
    const ref = botChatThreadRef(ensured);
    if (ref !== null) {
      openThreadRef(ref);
      return;
    }
    if (ensured === null) {
      const latest = useBotsStore.getState().controller;
      reportError(
        latest.notice ?? latest.error ?? gt`Could not prepare this side chat.`,
        () => void retrySideChat(chat),
      );
    }
  };

  const openItem = (chatId: string | null | undefined) => {
    const ref = bindingThreadRef(chatId);
    if (ref !== null) openThreadRef(ref);
    else openSettings();
  };
  const touchButtonClass = "min-h-11 sm:min-h-0";
  const machineResetKey = `${String(homeMachineId)}|${coordinator?.status ?? ""}|${coordinator?.pendingSwitchId ?? ""}`;
  return (
    <section
      data-testid="bot-home-panel"
      aria-label={gt`Bot home`}
      className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background text-foreground"
    >
      <BotMascotTransferHost
        snapshot={coordinatorSnapshot}
        reducedMotion={reducedMotion}
        environmentId={coordinatorEnvironmentId}
        resetKey={machineResetKey}
        className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col"
      >
        <header className="flex shrink-0 items-center gap-2 border-border/60 border-b bg-background px-2.5 py-2 pl-3.5 sm:min-h-16">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <BotMascot
              botId={botId}
              mascot={bot.mascot ?? null}
              name={bot.name}
              state={mainCelebrating ? "done" : mascotState}
              activity={mainActivity}
              handoffHint={mainHandoff}
              celebrating={mainCelebrating}
              starTransferring={mainStar}
              size={44}
              allowPointerGaze
              label={gt`${{ name: bot.name }} mascot`}
              className="shrink-0"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-px">
              <span className="truncate font-semibold text-sm leading-tight tracking-tight">
                {bot.name}
              </span>
              <div className="flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
                <BotMachineSwitcher
                  controller={controller}
                  botId={botId}
                  machines={machineOptions}
                  compact
                  variant="inline"
                />
                <span aria-hidden="true" className="text-muted-foreground/70">
                  ·
                </span>
                <span data-testid="bot-home-status" className="min-w-0 truncate">
                  {statusLine}
                </span>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt`Bot settings`}
                  data-testid="bot-home-settings"
                  className="shrink-0"
                  onClick={() => openSettings("memory")}
                >
                  <SettingsIcon />
                </Button>
              }
              label={gt`Bot settings`}
            />
            <Popover
              open={menuOpen}
              onOpenChange={(open) => {
                setMenuOpen(open);
                if (!open) setResetConfirmOpen(false);
              }}
            >
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`More actions`}
                    title={gt`More`}
                    data-testid="bot-home-more"
                  />
                }
              >
                <EllipsisIcon />
              </PopoverTrigger>
              <PopoverPopup
                align="end"
                sideOffset={6}
                width="sm"
                padding="compact"
                role={resetConfirmOpen ? "dialog" : "menu"}
                aria-label={resetConfirmOpen ? gt`Reset home chat?` : gt`More actions`}
              >
                {resetConfirmOpen ? (
                  <div
                    className="flex flex-col gap-2 px-1 py-0.5"
                    data-testid="bot-home-reset-confirm-view"
                  >
                    <p className="flex items-center gap-1.5 font-semibold text-destructive text-xs">
                      <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
                      {gt`Reset home chat?`}
                    </p>
                    <p className="text-2xs text-muted-foreground leading-relaxed">
                      {gt`All messages in the home chat will be cleared and restored to the initial greeting. This cannot be undone.`}
                    </p>
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => setResetConfirmOpen(false)}
                      >
                        {gt`Cancel`}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive"
                        data-testid="bot-home-reset-confirm"
                        disabled={busy !== null}
                        onClick={() => {
                          setMenuOpen(false);
                          setResetConfirmOpen(false);
                          void resetHome();
                        }}
                      >
                        {busy === "reset-home" ? <Spinner size="xs" /> : null}
                        {gt`Reset`}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col">
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="bot-home-archived-history"
                      aria-expanded={archivedOpen}
                      disabled={homeChat === null}
                      onClick={() => {
                        setMenuOpen(false);
                        toggleArchivedHistory();
                      }}
                      className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left text-foreground text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 sm:min-h-10"
                    >
                      <ArchiveIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-px">
                        <span className="font-medium">
                          {archivedOpen ? gt`Hide archived history` : gt`Archived History`}
                        </span>
                        <span className="text-2xs text-muted-foreground">
                          {gt`Keep the record and hide it from Chats`}
                        </span>
                      </span>
                    </button>
                    <div role="separator" className="mx-1 my-1 h-px bg-border" />
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="bot-home-reset-home"
                      disabled={busy !== null || homeChat === null}
                      onClick={() => setResetConfirmOpen(true)}
                      className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left text-destructive text-xs outline-none hover:bg-destructive/8 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 sm:min-h-10"
                    >
                      <RotateCcwIcon aria-hidden className="size-3.5 shrink-0" />
                      <span className="flex min-w-0 flex-1 flex-col gap-px">
                        <span className="font-medium">{gt`Reset Home`}</span>
                        <span className="text-2xs text-muted-foreground">
                          {gt`Clear the home chat and restore the greeting`}
                        </span>
                      </span>
                    </button>
                  </div>
                )}
              </PopoverPopup>
            </Popover>
          </div>
        </header>

        {recovering && coordinator !== null ? (
          <div
            data-testid="bot-home-recovering"
            role="status"
            className="flex shrink-0 flex-wrap items-center gap-2 border-warning/30 border-b bg-warning/10 px-3 py-2 text-xs"
          >
            <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
            <span className="min-w-0 flex-1 text-warning-foreground">
              {gt`Recovering on a machine. Confirm the recovery before this Bot continues.`}
            </span>
            <Button
              type="button"
              size="micro"
              variant="outline"
              data-testid="bot-home-recovering-review"
              onClick={() => openSettings("machine")}
            >
              {gt`Review recovery`}
            </Button>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-0.5 pb-5">
          {controller.notice !== null || actionError !== null || suggestionNotice !== null ? (
            <div className="flex flex-col gap-2 py-2">
              {controller.notice !== null ? (
                <Alert variant="info" size="compact" data-testid="bot-home-notice">
                  <CircleAlertIcon />
                  <AlertDescription>{controller.notice}</AlertDescription>
                  <AlertAction>
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost-muted"
                      aria-label={gt`Dismiss notice`}
                      onClick={() => useBotsStore.getState().setNotice(null)}
                    >
                      <XIcon />
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}
              {actionError !== null ? (
                <Alert variant="error" size="compact" data-testid="bot-home-action-error">
                  <CircleAlertIcon />
                  <AlertDescription>{actionError.message}</AlertDescription>
                  <AlertAction>
                    <Button
                      type="button"
                      size="micro"
                      variant="outline"
                      data-testid="bot-home-action-retry"
                      disabled={busy !== null}
                      onClick={() => {
                        const retry = actionError.retry;
                        setActionError(null);
                        retry();
                      }}
                    >
                      {gt`Retry`}
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}
              {suggestionNotice !== null ? (
                <Alert variant="success" size="compact" data-testid="bot-home-suggestion-started">
                  <CheckIcon />
                  <AlertDescription>
                    {gt`Started`} "{suggestionNotice.title}"
                  </AlertDescription>
                  <AlertAction>
                    <Button
                      type="button"
                      size="micro"
                      variant="outline"
                      data-testid="bot-home-suggestion-open-chat"
                      onClick={() => openStartedSuggestionChat(suggestionNotice.startedThreadId)}
                    >
                      {gt`Open chat`}
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}
            </div>
          ) : null}

          {!workspaceMatches ? (
            <div
              data-testid="bot-home-loading"
              className="flex items-center gap-2 px-2 py-4 text-muted-foreground text-xs"
            >
              <Spinner size="xs" tone="muted" />
              <span>{gt`Loading Bot…`}</span>
            </div>
          ) : (
            <>
              {!hasActiveSections ? (
                <div
                  data-testid="bot-home-idle"
                  className="flex flex-col items-center px-4 pt-7 pb-3.5 text-center"
                >
                  <BotMascot
                    botId={botId}
                    mascot={bot.mascot ?? null}
                    name={bot.name}
                    state={
                      mainCelebrating ? "done" : mascotState === "idle" ? "greeting" : mascotState
                    }
                    activity={mainActivity}
                    handoffHint={mainHandoff}
                    celebrating={mainCelebrating}
                    starTransferring={mainStar}
                    size={64}
                    className="mb-2.5 shrink-0"
                  />
                  <p className="font-semibold text-base leading-snug tracking-tight">
                    {gt`Hi, I'm ${{ name: bot.name }}`}
                  </p>
                  <p className="mt-1 max-w-72 text-muted-foreground text-xs leading-relaxed">
                    {gt`Nothing needs you right now. Send a message to get started.`}
                  </p>
                </div>
              ) : null}

              <div className="flex flex-col divide-y divide-border/60">
                {ownerEntries.length > 0 ? (
                  <section className="flex flex-col gap-1 py-3" data-testid="bot-home-needs-you">
                    <div className="flex items-center gap-1.5 px-2 pb-1">
                      <h2 className="font-medium text-muted-foreground text-xs">{gt`Needs you`}</h2>
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-primary/10 px-1.5 text-2xs text-primary tabular-nums leading-5">
                        {ownerEntries.length}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-0.5">
                      {visibleOwnerEntries.map((entry) => {
                        if (entry.type === "wait") {
                          const wait = entry.wait;
                          const answering = answeringWaitId === wait.waitId;
                          const isBusy = busy !== null;
                          const isApproval = botIsApprovalWaitKind(wait.kind);
                          const kindLabel = waitKindMetaLabel(wait.kind);
                          return (
                            <li
                              key={entry.key}
                              data-testid={`bot-need-${wait.waitId}`}
                              className="flex min-w-0 flex-col gap-1.5"
                            >
                              <div className="group relative flex min-w-0 items-center gap-2 rounded-xl px-2 py-2">
                                <button
                                  type="button"
                                  data-testid={`bot-wait-open-${wait.waitId}`}
                                  disabled={isBusy}
                                  onClick={() => openChatById(wait.chatId)}
                                  className="flex min-h-11 min-w-0 flex-1 flex-col gap-0.5 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring sm:min-h-0"
                                >
                                  <span className="line-clamp-2 font-medium text-xs leading-snug">
                                    {wait.reason}
                                  </span>
                                  {kindLabel !== null ? (
                                    <span className="text-2xs text-muted-foreground">
                                      {kindLabel}
                                    </span>
                                  ) : null}
                                </button>
                                <div className="relative z-10 flex shrink-0 items-center gap-1">
                                  {isApproval ? (
                                    <>
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="ghost-muted"
                                        data-testid={`bot-wait-reject-${wait.waitId}`}
                                        className={touchButtonClass}
                                        disabled={isBusy}
                                        onClick={() =>
                                          void answerWait(wait.waitId, { kind: "reject" })
                                        }
                                      >
                                        {gt`Reject`}
                                      </Button>
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="default"
                                        data-testid={`bot-wait-approve-${wait.waitId}`}
                                        className={touchButtonClass}
                                        disabled={isBusy}
                                        onClick={() =>
                                          void answerWait(wait.waitId, { kind: "approve" })
                                        }
                                      >
                                        {busy === `wait:${wait.waitId}:approve` ? (
                                          <Spinner size="xs" />
                                        ) : (
                                          <CheckIcon />
                                        )}
                                        {gt`Approve`}
                                      </Button>
                                    </>
                                  ) : (
                                    <CompactActionPill
                                      variant="default"
                                      data-testid={`bot-wait-answer-${wait.waitId}`}
                                      disabled={isBusy}
                                      onClick={() => {
                                        setAnsweringWaitId(answering ? null : wait.waitId);
                                        setAnswerText("");
                                      }}
                                    >
                                      {gt`Answer`}
                                    </CompactActionPill>
                                  )}
                                </div>
                              </div>
                              {!isApproval && answering ? (
                                <div className="flex items-end gap-1.5 px-2">
                                  <Input
                                    value={answerText}
                                    disabled={isBusy}
                                    onChange={(event) => setAnswerText(event.currentTarget.value)}
                                    placeholder={gt`Answer the Bot`}
                                    aria-label={gt`Wait answer`}
                                    onKeyDown={(event) => {
                                      if (event.key !== "Enter") return;
                                      event.preventDefault();
                                      const text = answerText.trim();
                                      if (text.length > 0 && !isBusy) {
                                        void answerWait(wait.waitId, { kind: "answer", text });
                                      }
                                    }}
                                  />
                                  <Button
                                    type="button"
                                    size="sm"
                                    aria-label={gt`Send answer`}
                                    className={touchButtonClass}
                                    data-testid={`bot-wait-answer-submit-${wait.waitId}`}
                                    disabled={isBusy || answerText.trim().length === 0}
                                    onClick={() => {
                                      const text = answerText.trim();
                                      if (text.length > 0) {
                                        void answerWait(wait.waitId, { kind: "answer", text });
                                      }
                                    }}
                                  >
                                    <SendIcon />
                                  </Button>
                                </div>
                              ) : null}
                            </li>
                          );
                        }
                        const need = entry.need;
                        const kindLabel = waitKindMetaLabel(need.kind);
                        return (
                          <li
                            key={entry.key}
                            data-testid={`bot-need-${need.id}`}
                            className="flex min-w-0 flex-col gap-1.5"
                          >
                            <div className="group relative flex min-w-0 items-center gap-2 rounded-xl px-2 py-2">
                              <button
                                type="button"
                                onClick={() => openChatById(need.chatId)}
                                className="flex min-h-11 min-w-0 flex-1 flex-col gap-0.5 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring sm:min-h-0"
                              >
                                <span className="line-clamp-2 font-medium text-xs leading-snug">
                                  {need.title}
                                </span>
                                {kindLabel !== null ? (
                                  <span className="text-2xs text-muted-foreground">
                                    {kindLabel}
                                  </span>
                                ) : null}
                              </button>
                              <div className="relative z-10 flex shrink-0 items-center">
                                <CompactActionPill
                                  variant="default"
                                  data-testid={`bot-need-open-${need.id}`}
                                  onClick={() => openChatById(need.chatId)}
                                >
                                  {gt`Open`}
                                </CompactActionPill>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    {hiddenNeedsCount > 0 || (showAllNeeds && ownerEntries.length > 5) ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        className={cn("mx-2 w-fit", touchButtonClass)}
                        data-testid="bot-home-show-more-needs"
                        onClick={() => setShowAllNeeds((value) => !value)}
                      >
                        {showAllNeeds
                          ? gt`Show less`
                          : gt`Show ${{ count: hiddenNeedsCount }} more`}
                      </Button>
                    ) : null}
                  </section>
                ) : null}

                {openSuggestions.length > 0 ? (
                  <section className="flex flex-col gap-1 py-3" data-testid="bot-home-suggestions">
                    <div className="flex items-center gap-1.5 px-2 pb-1">
                      <h2 className="font-medium text-muted-foreground text-xs">{gt`Suggestions`}</h2>
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-2xs text-muted-foreground tabular-nums leading-5">
                        {openSuggestions.length}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-0.5">
                      {openSuggestions.map((suggestion) => {
                        const link = safeSuggestionLink(suggestion.link);
                        const isBusy = busy !== null;
                        const askExpanded = expandedSuggestionAsks.includes(
                          suggestion.suggestionId,
                        );
                        const askCanExpand =
                          suggestion.ask.length > 120 || suggestion.ask.includes("\n");
                        return (
                          <li
                            key={suggestion.suggestionId}
                            data-testid={`bot-suggestion-${suggestion.suggestionId}`}
                            className="flex min-w-0 flex-col gap-1.5 rounded-xl px-2 py-2 text-xs hover:bg-accent/30"
                          >
                            <span className="min-w-0 font-medium">{suggestion.title}</span>
                            {suggestion.why.trim().length > 0 ? (
                              <p className="text-muted-foreground">{suggestion.why}</p>
                            ) : null}
                            {suggestion.ask.trim().length > 0 ? (
                              <div className="flex flex-col gap-1">
                                <p
                                  data-testid={`bot-suggestion-ask-${suggestion.suggestionId}`}
                                  className={cn(
                                    "whitespace-pre-wrap text-foreground/90",
                                    !askExpanded && "line-clamp-3",
                                  )}
                                >
                                  {suggestion.ask}
                                </p>
                                {askCanExpand ? (
                                  <button
                                    type="button"
                                    aria-expanded={askExpanded}
                                    data-testid={`bot-suggestion-ask-toggle-${suggestion.suggestionId}`}
                                    className="w-fit text-primary text-2xs underline-offset-2 hover:underline"
                                    onClick={() => toggleSuggestionAsk(suggestion.suggestionId)}
                                  >
                                    {askExpanded ? gt`Show less` : gt`Show more`}
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                            {link !== null ? (
                              <a
                                href={link}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid={`bot-suggestion-link-${suggestion.suggestionId}`}
                                className="inline-flex w-fit items-center gap-1 text-primary text-2xs underline-offset-2 hover:underline"
                              >
                                <ExternalLinkIcon aria-hidden className="size-3" />
                                {suggestionLinkLabel(link)}
                              </a>
                            ) : null}
                            <div className="flex flex-wrap items-center gap-1.5">
                              <CompactActionPill
                                variant="outline"
                                data-testid={`bot-suggestion-start-${suggestion.suggestionId}`}
                                disabled={isBusy}
                                onClick={() => void actOnSuggestion(suggestion, "accept")}
                              >
                                {busy === `suggestion:${suggestion.suggestionId}:accept` ? (
                                  <Spinner size="xs" />
                                ) : (
                                  <PlayIcon className="size-3.5" />
                                )}
                                {gt`Start`}
                              </CompactActionPill>
                              <Button
                                type="button"
                                size="micro"
                                variant="ghost-muted"
                                data-testid={`bot-suggestion-dismiss-${suggestion.suggestionId}`}
                                className={touchButtonClass}
                                disabled={isBusy}
                                onClick={() => void actOnSuggestion(suggestion, "dismiss")}
                              >
                                {busy === `suggestion:${suggestion.suggestionId}:dismiss` ? (
                                  <Spinner size="xs" />
                                ) : null}
                                {gt`Dismiss`}
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}

                {activeWorkCount > 0 ? (
                  <section className="flex flex-col gap-1 py-3" data-testid="bot-home-in-progress">
                    <div className="flex items-center gap-1.5 px-2 pb-1">
                      <h2 className="font-medium text-muted-foreground text-xs">{gt`In progress`}</h2>
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-2xs text-muted-foreground tabular-nums leading-5">
                        {activeWorkCount}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-0.5">
                      {activeWorkers.map((worker) => {
                        const threadId = worker.threadId;
                        if (!hasBotThreadId(threadId)) return null;
                        const key = `${worker.environmentId}:${threadId}`;
                        const title = worker.title?.trim() || gt`Bot task`;
                        const isRemote = String(worker.environmentId) !== String(homeMachineId);
                        const metaParts = [
                          isRemote
                            ? gt`Worker · ${{ machine: machineLabelFor(worker.environmentId) }}`
                            : gt`Worker`,
                          ...(worker.controlState === "user_taken_over" ? [gt`Taken over`] : []),
                        ];
                        const meta = metaParts.join(" · ");
                        const threadRef: ScopedThreadRef = {
                          environmentId: worker.environmentId,
                          threadId,
                        };
                        const stopping = busy === `stop:${threadId}`;
                        const workerEntry = coordinatorWorkerByKey.get(key);
                        const workerRun = controller.workerRuns[key];
                        const workerActivity = resolveBotMascotActivityFromTurnItems(
                          readThreadTurnItems(threadRef),
                          { runId: workerRun?.latestRunId ?? null },
                        );
                        const workerSnapshot =
                          workerEntry === undefined || coordinatorEnvironmentId === null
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
                        const workerState =
                          workerEntry === undefined
                            ? botMascotStateFromWorkerStatus(workerRun?.runStatus ?? worker.status)
                            : botMascotStateFromWorkerStatus(workerEntry.displayStatus);
                        const workerAvatarId =
                          workerEntry?.avatarId ??
                          botMascotWorkerAvatarId(
                            String(worker.environmentId),
                            String(threadId),
                            controller.workerIds[key] ?? null,
                          );
                        return (
                          <li
                            key={`${worker.botId}:${key}`}
                            className="group relative flex min-w-0 items-center gap-1 rounded-xl pr-1 hover:bg-accent/50"
                          >
                            <button
                              type="button"
                              data-testid={`bot-home-worker-${threadId}`}
                              onClick={() => openThreadRef(threadRef)}
                              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                            >
                              <BotMascot
                                botId={botId}
                                avatarId={workerAvatarId}
                                mascot={bot.mascot ?? null}
                                name={bot.name}
                                state={workerCelebrating ? "done" : workerState}
                                activity={workerActivity}
                                handoffHint={workerHandoff}
                                celebrating={workerCelebrating}
                                starTransferring={workerStar}
                                size={22}
                                className="shrink-0"
                              />
                              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                                <span className="line-clamp-2 font-medium text-xs leading-snug">
                                  {title}
                                </span>
                                <span className="line-clamp-2 text-2xs text-muted-foreground leading-snug">
                                  {meta}
                                </span>
                              </span>
                            </button>
                            <div className="relative z-10 flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                data-testid={`bot-home-worker-stop-${threadId}`}
                                aria-label={gt`Stop ${{ title }}`}
                                className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border/60 bg-muted/40 text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64 sm:size-7 sm:border-transparent sm:bg-transparent sm:hover:bg-muted"
                                disabled={busy !== null}
                                onClick={() => void stopHomeWorker(worker)}
                              >
                                {stopping ? (
                                  <Spinner size="xs" />
                                ) : (
                                  <SquareIcon aria-hidden className="size-2.5 fill-current" />
                                )}
                              </button>
                              <ChevronRightIcon
                                aria-hidden
                                className="size-3.5 shrink-0 text-muted-foreground/60"
                              />
                            </div>
                          </li>
                        );
                      })}
                      {activeItems.map((item) => {
                        const description = item.description?.trim();
                        const meta =
                          description !== undefined && description.length > 0
                            ? description
                            : gt`Task`;
                        return (
                          <li
                            key={item.id}
                            className="group relative flex min-w-0 items-center gap-1 rounded-xl pr-2 hover:bg-accent/50"
                          >
                            <button
                              type="button"
                              data-testid={`bot-home-item-${item.id}`}
                              onClick={() => openItem(item.chatId)}
                              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                            >
                              <span
                                aria-hidden="true"
                                className="flex size-[22px] shrink-0 items-center justify-center text-muted-foreground"
                              >
                                <ListTodoIcon className="size-3.5" />
                              </span>
                              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                                <span className="line-clamp-2 font-medium text-xs leading-snug">
                                  {item.title}
                                </span>
                                <span className="line-clamp-2 text-2xs text-muted-foreground leading-snug">
                                  {meta}
                                </span>
                              </span>
                            </button>
                            <ChevronRightIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-muted-foreground/60"
                            />
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}

                {coordinatorRecentReportEntries.length > 0 ? (
                  <section
                    className="flex flex-col gap-1 py-3"
                    data-testid="bot-home-recent-reports"
                  >
                    <div className="flex items-center gap-1.5 px-2 pb-1">
                      <h2 className="font-medium text-muted-foreground text-xs">{gt`Recent reports`}</h2>
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-2xs text-muted-foreground tabular-nums leading-5">
                        {coordinatorRecentReportEntries.length}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-0.5">
                      {coordinatorRecentReportEntries.map(
                        ({ worker, avatarId, key, run, displayStatus, report }) => {
                          const threadId = worker.threadId;
                          if (!hasBotThreadId(threadId)) return null;
                          const title = worker.title?.trim() || gt`Bot task`;
                          const isRemote = String(worker.environmentId) !== String(homeMachineId);
                          const reportStatusLabel =
                            report.reportKind === "completed" ? gt`Completed` : gt`Reported`;
                          const meta = [
                            isRemote
                              ? gt`Worker · ${{ machine: machineLabelFor(worker.environmentId) }}`
                              : gt`Worker`,
                            reportStatusLabel,
                          ].join(" · ");
                          const threadRef: ScopedThreadRef = {
                            environmentId: worker.environmentId,
                            threadId,
                          };
                          const workerActivity = resolveBotMascotActivityFromTurnItems(
                            readThreadTurnItems(threadRef),
                            { runId: run?.latestRunId ?? null },
                          );
                          const workerSnapshot =
                            coordinatorEnvironmentId === null
                              ? null
                              : (coordinatorSnapshot.bots[
                                  botMascotAvatarKey(coordinatorEnvironmentId, avatarId)
                                ] ?? null);
                          const workerCelebrating =
                            workerSnapshot !== null && workerSnapshot.celebration !== null;
                          const workerHandoff = workerSnapshot?.handoff ?? null;
                          const workerStar =
                            workerSnapshot === null
                              ? null
                              : botMascotStarTransferringFromStar(workerSnapshot.star);
                          const workerState = botMascotStateFromWorkerStatus(displayStatus);
                          return (
                            <li
                              key={`recent:${worker.botId}:${key}`}
                              data-testid={`bot-home-recent-report-${threadId}`}
                              className="group relative flex min-w-0 items-center gap-1 rounded-xl pr-2 text-muted-foreground hover:bg-accent/40"
                            >
                              <button
                                type="button"
                                data-testid={`bot-home-recent-report-open-${threadId}`}
                                onClick={() => openThreadRef(threadRef)}
                                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-9"
                              >
                                <BotMascot
                                  botId={botId}
                                  avatarId={avatarId}
                                  mascot={bot.mascot ?? null}
                                  name={bot.name}
                                  state={workerCelebrating ? "done" : workerState}
                                  activity={workerActivity}
                                  handoffHint={workerHandoff}
                                  celebrating={workerCelebrating}
                                  starTransferring={workerStar}
                                  size={22}
                                  className="shrink-0"
                                />
                                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                                  <span className="line-clamp-2 font-medium text-foreground/90 text-xs leading-snug">
                                    {title}
                                  </span>
                                  <span className="line-clamp-2 text-2xs leading-snug">{meta}</span>
                                </span>
                                <ChevronRightIcon
                                  aria-hidden
                                  className="size-3.5 shrink-0 text-muted-foreground/60"
                                />
                              </button>
                            </li>
                          );
                        },
                      )}
                    </ul>
                  </section>
                ) : null}

                {waitingWorkers.length > 0 || passiveNeeds.length > 0 ? (
                  <section className="flex flex-col gap-1 py-3" data-testid="bot-home-waiting">
                    <div className="flex items-center gap-1.5 px-2 pb-1">
                      <h2 className="font-medium text-muted-foreground text-xs">{gt`Waiting`}</h2>
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-2xs text-muted-foreground tabular-nums leading-5">
                        {waitingWorkers.length + passiveNeeds.length}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-0.5">
                      {waitingWorkers.map((worker) => {
                        const threadId = worker.threadId;
                        if (!hasBotThreadId(threadId)) return null;
                        const key = `${worker.environmentId}:${threadId}`;
                        const title = worker.title?.trim() || gt`Bot task`;
                        return (
                          <li
                            key={`waiting:${worker.botId}:${key}`}
                            data-testid={`bot-home-waiting-worker-${threadId}`}
                          >
                            <button
                              type="button"
                              data-testid={`bot-home-waiting-worker-open-${threadId}`}
                              onClick={() =>
                                openThreadRef({
                                  environmentId: worker.environmentId,
                                  threadId,
                                })
                              }
                              className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left text-muted-foreground text-xs outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-9"
                            >
                              <ClockIcon
                                aria-hidden
                                className="size-3.5 shrink-0 text-muted-foreground"
                              />
                              <span className="line-clamp-2 min-w-0 flex-1 leading-snug">
                                {title}
                              </span>
                              <ChevronRightIcon
                                aria-hidden
                                className="size-3.5 shrink-0 text-muted-foreground/60"
                              />
                            </button>
                          </li>
                        );
                      })}
                      {passiveNeeds.map((need) => (
                        <li
                          key={need.id}
                          data-testid={`bot-home-waiting-${need.id}`}
                          className="flex min-h-11 min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-muted-foreground text-xs sm:min-h-9"
                        >
                          <ClockIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                          <span className="line-clamp-2 min-w-0 flex-1 leading-snug">
                            {need.title}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                <section className="flex flex-col gap-1 py-3" data-testid="bot-home-chats">
                  <div className="flex min-h-7 items-center justify-between gap-2 px-2">
                    <h2 className="font-medium text-muted-foreground text-xs">{gt`Chats`}</h2>
                    <div className="flex shrink-0 items-center">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`New side chat`}
                        title={gt`New side chat`}
                        data-testid="bot-home-new-side-chat"
                        disabled={busy !== null}
                        onClick={() => void createSideChat()}
                      >
                        {busy === "new-side-chat" ? <Spinner size="xs" /> : <PlusIcon />}
                      </Button>
                    </div>
                  </div>
                  <ul className="flex flex-col gap-0.5">
                    {homeChat !== null ? (
                      <li data-testid="bot-home-chat-home">
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void openHomeChat()}
                          className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60 sm:min-h-9"
                        >
                          <MessageSquareIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-primary"
                          />
                          <span className="min-w-0 flex-1 truncate font-medium">{gt`Home chat`}</span>
                          <span className="shrink-0 text-2xs text-primary">{gt`Current`}</span>
                        </button>
                      </li>
                    ) : null}
                    {sideChats.map((chat) => {
                      const ready = botChatThreadRef(chat) !== null;
                      return (
                        <li key={chat.chatId} data-testid={`bot-home-chat-${chat.chatId}`}>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void retrySideChat(chat)}
                            className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60 sm:min-h-9"
                          >
                            <MessageSquareIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {chat.title?.trim() || gt`Side chat`}
                            </span>
                            {!ready ? (
                              <span className="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                                {busy === `chat:${chat.chatId}` ? (
                                  <Spinner size="xs" tone="muted" />
                                ) : null}
                                {gt`Retry`}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {archivedOpen ? (
                    <ul
                      data-testid="bot-home-chat-history"
                      className="mx-1 mt-1 flex max-h-56 flex-col divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/60"
                    >
                      {historySegments.length === 0 ? (
                        <li className="px-2 py-2 text-muted-foreground text-xs">
                          {gt`No archived history yet.`}
                        </li>
                      ) : (
                        historySegments.map((segment, index) => (
                          <li
                            key={`${segment.chatId}:${segment.generation}:${segment.originEventId}:${segment.originSeq}`}
                            data-testid={`bot-home-history-segment-${index}`}
                            className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5 text-xs"
                          >
                            <span className="text-3xs text-muted-foreground uppercase tracking-wide">
                              {historyRoleLabel(gt, segment.role)}
                            </span>
                            <span className="whitespace-pre-wrap break-words">{segment.text}</span>
                          </li>
                        ))
                      )}
                    </ul>
                  ) : null}
                  {groupsForBot.length > 0 ? (
                    <div className="mt-1 flex flex-col gap-0.5">
                      <button
                        type="button"
                        data-testid="bot-home-groups-toggle"
                        aria-expanded={groupsOpen}
                        onClick={() => setGroupsOpen((value) => !value)}
                        className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-left text-muted-foreground text-xs outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-8"
                      >
                        <UsersIcon aria-hidden className="size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1">{gt`Groups`}</span>
                        <span className="shrink-0 text-2xs tabular-nums">
                          {groupsForBot.length}
                        </span>
                        <ChevronRightIcon
                          aria-hidden
                          className={cn(
                            "size-3.5 shrink-0 transition-transform",
                            groupsOpen && "rotate-90",
                          )}
                        />
                      </button>
                      {groupsOpen ? (
                        <ul className="flex flex-col gap-0.5">
                          {groupsForBot.map((group) => (
                            <li key={group.id}>
                              <button
                                type="button"
                                data-testid={`bot-home-group-${group.id}`}
                                onClick={() => openGroup(group.id)}
                                className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-9"
                              >
                                <UsersIcon
                                  aria-hidden
                                  className="size-3.5 shrink-0 text-muted-foreground"
                                />
                                <span className="min-w-0 flex-1 truncate font-medium">
                                  {group.name}
                                </span>
                                <span className="shrink-0 text-2xs text-muted-foreground">
                                  {gt`Open room`}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              </div>
            </>
          )}
        </div>
      </BotMascotTransferHost>
    </section>
  );
}
