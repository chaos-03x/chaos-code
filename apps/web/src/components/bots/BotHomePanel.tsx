import type {
  BotId,
  BotNeedSummary,
  BotSummary,
  EnvironmentId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  InboxIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  PlayIcon,
  SendIcon,
  ServerIcon,
  SettingsIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { BotAvatar } from "./BotTopBar";
import {
  botChatThreadRef,
  type BotChatView,
  type BotMachineOption,
  type BotsControllerState,
  findBotThreadBinding,
  useBotsStore,
} from "./useBotsController";

const RECONFIRM_SENTINEL_MACHINE_IDS = new Set(["restore-pending", "revoked-superseded"]);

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

export function botWaitKindLabel(gt: ReturnType<typeof useGT>, kind: string): string {
  switch (kind) {
    case "approval":
      return gt`Approval`;
    case "waiting_chat":
      return gt`Waiting on event`;
    case "connector_sign_in":
      return gt`Sign in`;
    case "owner_action":
    case "decision":
    default:
      return gt`Question for you`;
  }
}

export function BotMachineSwitcher({
  controller,
  botId,
  machines,
  compact = false,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [lastTarget, setLastTarget] = useState<EnvironmentId | null>(null);

  const coordinator =
    controller.coordinatorState?.botId === botId ? controller.coordinatorState : null;
  const activeMachineId =
    coordinator?.activeMachineId ??
    controller.selectedBot?.defaultMachine ??
    controller.environmentId ??
    "";
  const selectedMachine = machines.find((machine) => machine.environmentId === activeMachineId);
  const activeWorkers = controller.shell.workers.filter(
    (worker) =>
      worker.botId === botId &&
      (worker.status === "running" || worker.status === "waiting" || worker.status === "needs_you"),
  );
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

  const moveTo = async (target: EnvironmentId) => {
    if (busy !== null || target.length === 0 || target === activeMachineId) return;
    setBusy("move");
    setMoveError(null);
    setLastTarget(target);
    const result = await useBotsStore.getState().moveBot(botId, {
      targetEnvironmentId: target,
      expectedEpoch: coordinator?.activeEpoch ?? null,
    });
    if (!result.ok) setMoveError(result.error.message);
    setBusy(null);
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
            className={cn("h-7 min-w-0", compact ? "max-w-36" : "max-w-48")}
          >
            <ServerIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            <SelectValue placeholder={gt`Choose a machine`} />
            {busy === "move" ? <Spinner size="xs" tone="muted" /> : null}
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {machines.map((machine) => (
              <SelectItem key={machine.environmentId} value={machine.environmentId}>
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

      {moveError !== null ? (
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
              onClick={() => void moveTo(lastTarget)}
            >
              {gt`Retry`}
            </Button>
          ) : null}
        </div>
      ) : null}

      {isRecovering && coordinator !== null ? (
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
            <span className="text-muted-foreground text-2xs">
              {gt`Choose a real machine first.`}
            </span>
          )}
        </div>
      ) : null}

      {pendingSwitchId !== null ? (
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
      ) : null}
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

type OwnerEntry =
  | {
      readonly type: "wait";
      readonly key: string;
      readonly wait: BotsControllerState["waits"][number];
    }
  | { readonly type: "need"; readonly key: string; readonly need: BotNeedSummary };

function ownerEntryIsApproval(entry: OwnerEntry): boolean {
  return entry.type === "wait" ? entry.wait.kind === "approval" : entry.need.kind === "approval";
}

function itemStatusText(gt: ReturnType<typeof useGT>, status: string): string {
  switch (status) {
    case "working":
    case "open":
      return gt`Running`;
    case "waiting":
      return gt`Waiting`;
    case "needs_you":
      return gt`Needs attention`;
    case "done":
    case "cancelled":
      return gt`Done`;
    default:
      return gt`Running`;
  }
}

function itemStatusVariant(status: string): "secondary" | "warning" | "success" | "outline" {
  switch (status) {
    case "working":
    case "open":
      return "secondary";
    case "waiting":
      return "warning";
    case "needs_you":
      return "warning";
    case "done":
    case "cancelled":
      return "success";
    default:
      return "outline";
  }
}

function workerStatusText(gt: ReturnType<typeof useGT>, status: string): string {
  switch (status) {
    case "running":
      return gt`Running`;
    case "waiting":
      return gt`Waiting`;
    case "completed":
    case "cancelled":
      return gt`Done`;
    case "failed":
    case "needs_you":
      return gt`Needs attention`;
    default:
      return gt`Running`;
  }
}

function workerStatusVariant(
  status: string,
): "secondary" | "warning" | "success" | "outline" | "error" {
  switch (status) {
    case "running":
    case "needs_you":
      return "secondary";
    case "waiting":
      return "warning";
    case "completed":
      return "success";
    case "failed":
      return "error";
    default:
      return "outline";
  }
}

export interface BotHomePanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly controller?: BotsControllerState | undefined;
  readonly onOpenThread?: ((ref: ScopedThreadRef) => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly machines?: ReadonlyArray<BotMachineOption> | undefined;
}

export function BotHomePanel({
  threadRef,
  controller: controllerOverride,
  onOpenThread,
  onOpenSettings,
  onOpenGroup,
  machines,
}: BotHomePanelProps) {
  const gt = useGT();
  const storeController = useBotsStore((state) => state.controller);
  const controller = controllerOverride ?? storeController;
  const storeMachines = useBotsStore((state) => state.machines);
  const machineOptions = machines ?? storeMachines;
  const binding = findBotThreadBinding(controller.threadBindings, threadRef);
  const [tab, setTab] = useState<"activity" | "chats">("activity");
  const [showAllNeeds, setShowAllNeeds] = useState(false);
  const [answeringWaitId, setAnsweringWaitId] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  if (binding === null) return null;
  const botId = binding.botId;
  const bot = summaryForBinding(controller, botId);
  const workspaceMatches = controller.selectedBotId === botId;
  const items = workspaceMatches ? controller.shell.items : [];
  const waits = workspaceMatches ? controller.waits : [];
  const sideChats = workspaceMatches ? controller.sideChats : [];
  const homeChat = workspaceMatches ? controller.selectedHomeChat : null;
  const workers = controller.shell.workers.filter((worker) => worker.botId === botId);
  const needs = controller.shell.needs.filter((need) => need.botId === botId);
  const ownerNeeds = needs.filter((need) => need.passive !== true);
  const passiveNeeds = needs.filter((need) => need.passive === true);
  const activeWaits = waits.filter((wait) => wait.status === "active");
  const unmatchedNeeds = ownerNeeds.filter(
    (need) => !activeWaits.some((wait) => wait.reason === need.title),
  );
  const ownerEntries: OwnerEntry[] = [
    ...activeWaits.map((wait): OwnerEntry => ({ type: "wait", key: `wait:${wait.waitId}`, wait })),
    ...unmatchedNeeds.map((need): OwnerEntry => ({ type: "need", key: `need:${need.id}`, need })),
  ];
  const visibleOwnerEntries = showAllNeeds
    ? ownerEntries
    : ownerEntries.filter((entry, index) => index < 5 || ownerEntryIsApproval(entry));
  const hiddenNeedsCount = ownerEntries.length - visibleOwnerEntries.length;
  const activeItems = items.filter((item) => item.status !== "done" && item.status !== "cancelled");
  const workingItem = activeItems[0] ?? null;
  const activeWorker = workers.find(
    (worker) => worker.status === "running" || worker.status === "waiting",
  );
  const activeWorkerTitle =
    activeWorker === undefined
      ? null
      : activeWorker.title?.trim() || gt`Thread ${{ id: activeWorker.threadId.slice(0, 8) }}`;
  const statusLine =
    ownerEntries.length > 0
      ? gt`Needs you`
      : workingItem !== null
        ? gt`Working on ${{ title: workingItem.title }}`
        : activeWorkerTitle !== null
          ? gt`Working on ${{ title: activeWorkerTitle }}`
          : gt`Idle`;

  const openSettings = () => {
    if (onOpenSettings !== undefined) {
      onOpenSettings();
      return;
    }
    useBotsStore.getState().openWorkspace();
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

  const answerWait = async (
    waitId: string,
    decision: { readonly kind: "approve" | "reject" | "answer"; readonly text?: string },
  ) => {
    if (busy !== null) return;
    setBusy(`wait:${waitId}:${decision.kind}`);
    const result = await useBotsStore
      .getState()
      .answerWait(botId, waitId, decision, controller.waitVersions[waitId]);
    if (result.ok) {
      setAnsweringWaitId(null);
      setAnswerText("");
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
    const result = await useBotsStore.getState().openBotHomeThread(botId);
    if (result.kind === "ready") openThreadRef(result.threadRef);
    setBusy(null);
  };

  const retrySideChat = async (chat: BotChatView) => {
    if (busy !== null) return;
    const ready = botChatThreadRef(chat);
    if (ready !== null) {
      openThreadRef(ready);
      return;
    }
    setBusy(`chat:${chat.chatId}`);
    const ensured = await useBotsStore.getState().ensureChatReady(botId, chat.chatId);
    const ref = botChatThreadRef(ensured);
    if (ref !== null) openThreadRef(ref);
    setBusy(null);
  };

  return (
    <section
      data-testid="bot-home-panel"
      aria-label={gt`Bot home`}
      className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
    >
      <header className="sticky top-0 z-10 flex shrink-0 flex-col gap-2 border-border/60 border-b bg-background/95 px-3 py-2.5 backdrop-blur">
        <div className="flex min-w-0 items-center gap-2">
          <BotAvatar bot={bot} className="size-7 rounded-lg text-sm" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-semibold text-sm">{bot.name}</span>
            <span data-testid="bot-home-status" className="truncate text-muted-foreground text-xs">
              {statusLine}
            </span>
          </div>
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Bot settings`}
                data-testid="bot-home-settings"
                onClick={openSettings}
              >
                <SettingsIcon />
              </Button>
            }
            label={gt`Bot settings`}
          />
        </div>
        <BotMachineSwitcher
          controller={controller}
          botId={botId}
          machines={machineOptions}
          compact
        />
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
      </header>

      <div className="flex shrink-0 items-center gap-1 border-border/50 border-b px-2 py-1.5">
        <button
          type="button"
          aria-pressed={tab === "activity"}
          data-testid="bot-home-tab-activity"
          onClick={() => setTab("activity")}
          className={cn(
            "flex h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
            tab === "activity"
              ? "bg-foreground/[0.08] font-medium text-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <ListTodoIcon aria-hidden className="size-3.5" />
          {gt`Activity`}
        </button>
        <button
          type="button"
          aria-pressed={tab === "chats"}
          data-testid="bot-home-tab-chats"
          onClick={() => setTab("chats")}
          className={cn(
            "flex h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
            tab === "chats"
              ? "bg-foreground/[0.08] font-medium text-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <MessagesSquareIcon aria-hidden className="size-3.5" />
          {gt`Chats`}
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-3">
        {tab === "activity" ? (
          <>
            <section className="flex flex-col gap-2" data-testid="bot-home-needs-you">
              <div className="flex items-center gap-1.5">
                <InboxIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <h2 className="font-medium text-xs">{gt`Needs you`}</h2>
                {ownerEntries.length > 0 ? (
                  <Badge size="sm" variant="warning">
                    {ownerEntries.length}
                  </Badge>
                ) : null}
              </div>
              {ownerEntries.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`Nothing needs you right now.`}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {visibleOwnerEntries.map((entry) => {
                    if (entry.type === "wait") {
                      const wait = entry.wait;
                      const answering = answeringWaitId === wait.waitId;
                      const isBusy = busy !== null;
                      return (
                        <li
                          key={entry.key}
                          data-testid={`bot-need-${wait.waitId}`}
                          className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-xs"
                        >
                          <div className="flex min-w-0 items-start gap-2">
                            <span className="min-w-0 flex-1 font-medium">{wait.reason}</span>
                            <Badge size="sm" variant="outline">
                              {botWaitKindLabel(gt, wait.kind)}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="micro"
                              variant="outline"
                              data-testid={`bot-wait-approve-${wait.waitId}`}
                              disabled={isBusy}
                              onClick={() => void answerWait(wait.waitId, { kind: "approve" })}
                            >
                              {busy === `wait:${wait.waitId}:approve` ? (
                                <Spinner size="xs" />
                              ) : (
                                <CheckIcon />
                              )}
                              {gt`Approve`}
                            </Button>
                            <Button
                              type="button"
                              size="micro"
                              variant="ghost-muted"
                              data-testid={`bot-wait-answer-${wait.waitId}`}
                              disabled={isBusy}
                              onClick={() => {
                                setAnsweringWaitId(answering ? null : wait.waitId);
                                setAnswerText("");
                              }}
                            >
                              {gt`Answer`}
                            </Button>
                            <Button
                              type="button"
                              size="micro"
                              variant="ghost-muted"
                              data-testid={`bot-wait-reject-${wait.waitId}`}
                              disabled={isBusy}
                              onClick={() => void answerWait(wait.waitId, { kind: "reject" })}
                            >
                              {gt`Reject`}
                            </Button>
                          </div>
                          {answering ? (
                            <div className="flex items-end gap-1.5">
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
                    return (
                      <li
                        key={entry.key}
                        data-testid={`bot-need-${need.id}`}
                        className="flex min-w-0 items-start gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-xs"
                      >
                        <span className="mt-1 size-1.5 shrink-0 rounded-full bg-warning" />
                        <div className="min-w-0 flex-1">
                          <span className="block font-medium">{need.title}</span>
                          <span className="text-muted-foreground text-2xs">
                            {botWaitKindLabel(gt, need.kind)}
                          </span>
                        </div>
                        {need.kind === "approval" ? (
                          <Badge size="sm" variant="warning">
                            {gt`Approval`}
                          </Badge>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
              {hiddenNeedsCount > 0 || (showAllNeeds && ownerEntries.length > 5) ? (
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  data-testid="bot-home-show-more-needs"
                  onClick={() => setShowAllNeeds((value) => !value)}
                >
                  {showAllNeeds ? gt`Show less` : gt`Show ${{ count: hiddenNeedsCount }} more`}
                </Button>
              ) : null}
            </section>

            <section className="flex flex-col gap-2" data-testid="bot-home-in-progress">
              <div className="flex items-center gap-1.5">
                <PlayIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <h2 className="font-medium text-xs">{gt`In progress`}</h2>
                {activeItems.length + workers.length > 0 ? (
                  <Badge size="sm" variant="secondary">
                    {activeItems.length + workers.length}
                  </Badge>
                ) : null}
              </div>
              {activeItems.length === 0 && workers.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`No work in progress.`}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {workers.map((worker) => {
                    const run = controller.workerRuns[`${worker.environmentId}:${worker.threadId}`];
                    const status =
                      run?.runStatus !== undefined && run.runStatus !== "unknown"
                        ? run.runStatus
                        : worker.status;
                    const title =
                      worker.title?.trim() || gt`Thread ${{ id: worker.threadId.slice(0, 8) }}`;
                    const threadRef: ScopedThreadRef = {
                      environmentId: worker.environmentId,
                      threadId: worker.threadId,
                    };
                    return (
                      <li key={`${worker.botId}:${worker.environmentId}:${worker.threadId}`}>
                        <button
                          type="button"
                          data-testid={`bot-home-worker-${worker.threadId}`}
                          onClick={() => openThreadRef(threadRef)}
                          className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent/50"
                        >
                          <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                          <Badge size="sm" variant={workerStatusVariant(status)}>
                            {workerStatusText(gt, status)}
                          </Badge>
                        </button>
                      </li>
                    );
                  })}
                  {activeItems.map((item) => (
                    <li
                      key={item.id}
                      data-testid={`bot-home-item-${item.id}`}
                      className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-xs"
                    >
                      <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
                      <Badge size="sm" variant={itemStatusVariant(item.status)}>
                        {itemStatusText(gt, item.status)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {passiveNeeds.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="bot-home-waiting">
                <div className="flex items-center gap-1.5">
                  <ClockIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  <h2 className="font-medium text-xs">{gt`Waiting`}</h2>
                </div>
                <p className="text-muted-foreground text-2xs">
                  {gt`External waits don't count toward Needs you.`}
                </p>
                <ul className="flex flex-col gap-1.5">
                  {passiveNeeds.map((need) => (
                    <li
                      key={need.id}
                      data-testid={`bot-home-waiting-${need.id}`}
                      className="flex min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-card/60 px-2.5 py-1.5 text-xs"
                    >
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {need.title}
                      </span>
                      <Badge size="sm" variant="outline">
                        {gt`Waiting on event`}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        ) : (
          <div className="flex flex-col gap-4" data-testid="bot-home-chats">
            <section className="flex flex-col gap-2">
              <h2 className="font-medium text-xs">{gt`Home chat`}</h2>
              <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-xs">
                <MessagesSquareIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {homeChat?.title?.trim() || gt`Home`}
                  </span>
                  <span className="block text-muted-foreground text-2xs">
                    {homeChat?.locationState === "ready"
                      ? gt`Ready`
                      : homeChat?.locationState === "failed"
                        ? gt`Needs a retry`
                        : gt`Preparing…`}
                  </span>
                </div>
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  data-testid="bot-home-open-home"
                  disabled={busy !== null}
                  onClick={() => void openHomeChat()}
                >
                  {botChatThreadRef(homeChat) !== null ? gt`Open` : gt`Retry`}
                </Button>
              </div>
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <MessagesSquareIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <h2 className="font-medium text-xs">{gt`Side chats`}</h2>
                <Badge size="sm" variant="secondary">
                  {sideChats.length}
                </Badge>
              </div>
              {sideChats.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`No side chats yet.`}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {sideChats.map((chat) => (
                    <li
                      key={chat.chatId}
                      data-testid={`bot-home-chat-${chat.chatId}`}
                      className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-xs"
                    >
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {chat.title?.trim() || gt`Side chat`}
                      </span>
                      <Button
                        type="button"
                        size="micro"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={() => void retrySideChat(chat)}
                      >
                        {botChatThreadRef(chat) !== null ? gt`Open` : gt`Retry`}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <UsersIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <h2 className="font-medium text-xs">{gt`Group rooms`}</h2>
                <Badge size="sm" variant="secondary">
                  {controller.groups.length}
                </Badge>
              </div>
              {controller.groups.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`No group rooms yet.`}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {controller.groups.map((group) => (
                    <li
                      key={group.id}
                      className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-xs"
                    >
                      <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
                      <Button
                        type="button"
                        size="micro"
                        variant="outline"
                        data-testid={`bot-home-group-${group.id}`}
                        onClick={() => openGroup(group.id)}
                      >
                        {gt`Open room`}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    </section>
  );
}
