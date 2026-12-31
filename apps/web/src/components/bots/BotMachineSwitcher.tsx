import type { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { botSwitchMoveMode, isBotWorkerActiveRunStatus } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, CircleAlertIcon, ServerIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { randomUUID, cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import {
  useBotsStore,
  type BotMachineOption,
  type BotPreflightReportView,
  type BotsControllerState,
} from "./useBotsController";

const RECONFIRM_SENTINEL_MACHINE_IDS = new Set(["restore-pending", "revoked-superseded"]);

const formatLastConfirmedTime = (iso: string | null): string | null => {
  if (iso === null || iso.trim().length === 0) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return iso;
  }
};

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
  const [offlineTakeover, setOfflineTakeover] = useState<{
    readonly target: EnvironmentId;
    readonly preflight: BotPreflightReportView;
    readonly switchId: string;
  } | null>(null);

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

  const performMove = async (
    target: EnvironmentId,
    options?: { readonly sourceOffline?: boolean; readonly switchId?: string },
  ) => {
    setBusy("move");
    setMoveError(null);
    setLastTarget(target);
    const result = await useBotsStore.getState().moveBot(botId, {
      targetEnvironmentId: target,
      expectedEpoch: coordinator?.activeEpoch ?? null,
      ...(options?.sourceOffline === true ? { sourceOffline: true } : {}),
      ...(options?.switchId === undefined ? {} : { switchId: options.switchId }),
    });
    if (!result.ok) {
      setMoveError(result.error.message);
    } else {
      setOfflineTakeover(null);
      if (variant === "inline") {
        setPendingTarget(null);
        setInlineOpen(false);
      }
    }
    setBusy(null);
  };

  const checkSwitchPreflight = async (target: EnvironmentId): Promise<boolean> => {
    setBusy("preflight");
    setMoveError(null);
    const result = await useBotsStore.getState().runSwitchPreflight({
      botId,
      targetEnvironmentId: target,
    });
    setBusy(null);
    if (!result.ok) {
      setMoveError(result.error.message);
      return false;
    }
    const mode = botSwitchMoveMode(result.value);
    if (mode === "home_offline") {
      setOfflineTakeover(null);
      setMoveError(gt`Home machine is offline; cannot switch right now`);
      return false;
    }
    if (mode === "offline_takeover") {
      setPendingTarget(null);
      setOfflineTakeover({
        target,
        preflight: result.value,
        switchId: randomUUID(),
      });
      return false;
    }
    return true;
  };

  const moveTo = async (target: EnvironmentId) => {
    if (!validateMoveTarget(target)) return;
    setOfflineTakeover(null);
    if (!(await checkSwitchPreflight(target))) return;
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
    setOfflineTakeover(null);
    void (async () => {
      if (!(await checkSwitchPreflight(target))) return;
      if (activeWorkers.length > 0) {
        setPendingTarget(target);
        setMoveError(null);
        return;
      }
      await performMove(target);
    })();
  };

  const confirmOfflineTakeover = async () => {
    if (offlineTakeover === null || busy !== null) return;
    await performMove(offlineTakeover.target, {
      sourceOffline: true,
      switchId: offlineTakeover.switchId,
    });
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

  const retryLastMove = () => {
    if (lastTarget === null) return;
    if (offlineTakeover !== null && offlineTakeover.target === lastTarget) {
      void confirmOfflineTakeover();
      return;
    }
    if (variant === "inline") requestInlineMove(lastTarget);
    else void moveTo(lastTarget);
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
            variant="ghost-muted"
            disabled={busy !== null}
            onClick={retryLastMove}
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
        className="flex flex-wrap items-center gap-1.5 rounded-md bg-warning/10 px-2 py-1.5 text-2xs"
      >
        <span className="min-w-0 flex-1 text-warning-foreground">
          {gt`This Bot needs to be reconfirmed on its machine before it can continue.`}
        </span>
        {reconfirmTarget !== null ? (
          <Button
            type="button"
            size="micro"
            variant="secondary"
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
        className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/30 px-2 py-1.5 text-2xs"
      >
        <span className="min-w-0 flex-1 text-muted-foreground">
          {gt`A machine move is paused. Cancel it to keep using the Bot on its machine.`}
        </span>
        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          data-testid="bot-switch-cancel"
          disabled={busy !== null}
          onClick={() => void cancel()}
        >
          {busy === "cancel" ? <Spinner size="xs" /> : null}
          {gt`Cancel switch`}
        </Button>
      </div>
    ) : null;

  const offlineTargetMachine =
    offlineTakeover === null
      ? null
      : (machines.find((machine) => machine.environmentId === offlineTakeover.target) ?? null);
  const offlineTargetLabel = offlineTargetMachine?.label ?? offlineTakeover?.target ?? "";
  const lastConfirmedTime =
    offlineTakeover === null
      ? null
      : formatLastConfirmedTime(offlineTakeover.preflight.lastConfirmedAt);
  const lastConfirmedLabel = lastConfirmedTime ?? gt`Unknown`;
  const unresolvedActions = offlineTakeover?.preflight.unresolvedActions ?? [];
  const sourceBoundWorkers = offlineTakeover?.preflight.sourceBoundWorkers ?? [];
  const offlineTakeoverBlock =
    offlineTakeover !== null && (coordinator === null || coordinator.status === "active") ? (
      <div
        data-testid="bot-machine-offline-confirm"
        className="flex flex-col gap-1.5 rounded-md bg-warning/10 px-2 py-1.5 text-2xs"
      >
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-warning-foreground">
            {gt`Continue from last saved progress`}
          </span>
          <span className="text-muted-foreground">
            {gt`The source machine stopped answering. Continue on ${{ machine: offlineTargetLabel }} from the last saved progress?`}
          </span>
        </div>
        <div className="flex flex-col gap-0.5 text-muted-foreground">
          <span data-testid="bot-machine-offline-last-confirmed">
            {gt`Last confirmed: ${{ time: lastConfirmedLabel }}`}
          </span>
          <span data-testid="bot-machine-offline-actions">
            {gt`Unsynced or in-flight actions: ${{ count: String(unresolvedActions.length) }}`}
          </span>
          {unresolvedActions.length > 0 ? (
            <ul className="flex list-disc flex-col gap-0.5 pl-3">
              {unresolvedActions.map((action) => (
                <li
                  key={action.actionId}
                  data-testid={`bot-machine-offline-action-${action.actionId}`}
                >
                  {gt`${{ description: action.description || action.actionId }} (${{ status: action.status }})`}
                </li>
              ))}
            </ul>
          ) : null}
          <span data-testid="bot-machine-offline-workers">
            {gt`Workers bound to the source machine: ${{ count: String(sourceBoundWorkers.length) }}`}
          </span>
          {sourceBoundWorkers.length > 0 ? (
            <ul className="flex list-disc flex-col gap-0.5 pl-3">
              {sourceBoundWorkers.map((worker) => (
                <li
                  key={worker.workerId}
                  data-testid={`bot-machine-offline-worker-${worker.workerId}`}
                >
                  {gt`${{ worker: worker.title || worker.workerId }} (${{ status: worker.status }})`}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={busy !== null}
            onClick={() => {
              setOfflineTakeover(null);
              setMoveError(null);
            }}
          >
            {gt`Cancel`}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="default"
            data-testid="bot-machine-offline-confirm-move"
            disabled={busy !== null}
            onClick={() => void confirmOfflineTakeover()}
          >
            {busy === "move" ? <Spinner size="xs" /> : null}
            {gt`Continue from last saved progress`}
          </Button>
        </div>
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
              setOfflineTakeover(null);
              setMoveError(null);
            }
          }}
        >
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                data-testid="bot-machine-switcher"
                aria-label={gt`Run on machine`}
                disabled={machines.length === 0}
                className="max-w-full min-w-0"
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
                    <Button
                      key={machine.environmentId}
                      type="button"
                      size="xs-multiline"
                      variant={isPending || current ? "secondary" : "ghost-muted"}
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
                      className="w-full justify-start text-left"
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
                    </Button>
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
              {offlineTakeoverBlock}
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
            variant="ghost"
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
      {offlineTakeoverBlock}
      {recoveringBlock}
      {pausedBlock}
    </div>
  );
}
