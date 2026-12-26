import type {
  BotId,
  BotNeedSummary,
  BotSuggestionView,
  BotSummary,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import {
  botIsApprovalWaitKind,
  botItemStatusLabel,
  botWaitKindLabel,
  botWorkerRunStatusLabel,
  isBotWorkerActiveRunStatus,
  safeSuggestionLink,
  suggestionLinkLabel,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  ExternalLinkIcon,
  InboxIcon,
  LightbulbIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  PlayIcon,
  PlusIcon,
  SendIcon,
  ServerIcon,
  SettingsIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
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
  botThreadBindingBelongsToHome,
  type BotChatView,
  type BotGroupView,
  type BotMachineOption,
  type BotsControllerState,
  findBotThreadBinding,
  hasBotThreadId,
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

  const moveTo = async (target: EnvironmentId) => {
    if (busy !== null || target.length === 0 || target === activeMachineId) return;
    const targetMachine = machines.find((machine) => machine.environmentId === target);
    if (targetMachine !== undefined && !targetMachine.connected) {
      setMoveError(gt`That machine is offline. Choose a connected machine.`);
      setLastTarget(null);
      return;
    }
    if (activeWorkers.length > 0) {
      const confirmed =
        (await requestConfirmDialog(
          gt`This Bot has active work. Moving it may pause that work until the move finishes. Move anyway?`,
          { variant: "destructive" },
        )) === true;
      if (!confirmed) return;
    }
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
  return botIsApprovalWaitKind(entry.type === "wait" ? entry.wait.kind : entry.need.kind);
}

function ownerEntryApprovalRank(entry: OwnerEntry): number {
  return ownerEntryIsApproval(entry) ? 0 : 1;
}

function itemStatusVariant(status: string): "secondary" | "warning" | "success" | "outline" {
  switch (status) {
    case "working":
    case "running":
    case "open":
      return "secondary";
    case "waiting":
    case "needs_you":
      return "warning";
    case "done":
    case "completed":
      return "success";
    case "cancelled":
    case "canceled":
      return "outline";
    default:
      return "outline";
  }
}

function workerRunStatusVariant(
  status: string,
): "secondary" | "warning" | "success" | "outline" | "error" {
  switch (status) {
    case "running":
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
): BotId | null {
  if (boundBotId === null || controller.environmentId === null) return null;
  if (controller.disabled || controller.status === "unavailable") return null;
  if (controller.selectedBotId === boundBotId && controller.selectedBot !== null) return null;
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

  // Bot A's "Started ..." notice must not linger on Bot B's panel.
  if (syncedNoticeScope !== noticeScope) {
    setSyncedNoticeScope(noticeScope);
    setSuggestionNotice(null);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the bound Bot's suggestions from the environment RPC
  useEffect(() => {
    if (boundBotId === null) return;
    void useBotsStore.getState().loadSuggestions(boundBotId);
  }, [boundBotId]);

  // The compact Bot home can mount before the Sidebar selects its Bot (for example inside the
  // mobile sheet portal), so it focuses the bound Bot itself once the environment is known.
  const boundSelectionTarget = botHomeSelectionTarget(controller, boundBotId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- selects the bound Bot so the compact home leaves its loading state
  useEffect(() => {
    if (boundSelectionTarget === null) return;
    void useBotsStore.getState().selectBot(boundSelectionTarget);
  }, [boundSelectionTarget]);

  if (binding === null) {
    return (
      <section
        data-testid="bot-home-panel"
        aria-label={gt`Bot home`}
        className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
      >
        <div
          data-testid="bot-home-empty"
          className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center"
        >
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
  const activeWorkers = workers.filter((worker) => {
    const run = controller.workerRuns[`${worker.environmentId}:${worker.threadId}`];
    const status =
      run?.runStatus !== undefined && run.runStatus !== "unknown" ? run.runStatus : worker.status;
    return isBotWorkerActiveRunStatus(status);
  });
  const workingItem = activeItems[0] ?? null;
  const activeWorker = activeWorkers[0] ?? null;
  const activeWorkerTitle = activeWorker === null ? null : activeWorker.title?.trim() || null;
  const statusLine =
    ownerEntries.length > 0
      ? gt`Needs you`
      : workingItem !== null
        ? gt`Working on ${{ title: workingItem.title }}`
        : activeWorker !== null
          ? activeWorkerTitle !== null
            ? gt`Working on ${{ title: activeWorkerTitle }}`
            : gt`Working`
          : gt`Idle`;
  const groupsForBot = controller.groups.filter((group) => groupIncludesBot(group, botId));
  const openSuggestions = workspaceMatches
    ? controller.suggestions.filter(
        (suggestion) => suggestion.botId === botId && suggestion.status === "open",
      )
    : [];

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

  return (
    <section
      data-testid="bot-home-panel"
      aria-label={gt`Bot home`}
      className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
    >
      <header className="flex shrink-0 items-center gap-2 border-border/60 border-b px-3 py-2.5">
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
      </header>

      <div className="flex shrink-0 items-center gap-1 border-border/50 border-b px-2 py-1.5">
        <div
          role="tablist"
          aria-label={gt`Bot home view`}
          className="flex w-fit rounded-lg bg-input/40 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "activity"}
            data-testid="bot-home-tab-activity"
            onClick={() => setTab("activity")}
            className={cn(
              "flex h-6 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors",
              tab === "activity"
                ? "bg-background font-medium text-foreground shadow-xs/10"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <ListTodoIcon aria-hidden className="size-3.5" />
            {gt`Activity`}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "chats"}
            data-testid="bot-home-tab-chats"
            onClick={() => setTab("chats")}
            className={cn(
              "flex h-6 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors",
              tab === "chats"
                ? "bg-background font-medium text-foreground shadow-xs/10"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <MessagesSquareIcon aria-hidden className="size-3.5" />
            {gt`Chats`}
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-3">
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

        {!workspaceMatches ? (
          <div
            data-testid="bot-home-loading"
            className="flex items-center gap-2 px-1 py-4 text-muted-foreground text-xs"
          >
            <Spinner size="xs" tone="muted" />
            <span>{gt`Loading Bot…`}</span>
          </div>
        ) : tab === "activity" ? (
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
                <ul className="flex flex-col divide-y divide-border/50">
                  {visibleOwnerEntries.map((entry) => {
                    if (entry.type === "wait") {
                      const wait = entry.wait;
                      const answering = answeringWaitId === wait.waitId;
                      const isBusy = busy !== null;
                      const isApproval = botIsApprovalWaitKind(wait.kind);
                      return (
                        <li
                          key={entry.key}
                          data-testid={`bot-need-${wait.waitId}`}
                          className="flex min-w-0 flex-col gap-1.5 py-2 text-xs first:pt-0"
                        >
                          <div className="flex min-w-0 items-start gap-2">
                            <span className="min-w-0 flex-1 font-medium">{wait.reason}</span>
                            <Badge size="sm" variant="outline">
                              {botWaitKindLabel(wait.kind)}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isApproval ? (
                              <>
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
                                  data-testid={`bot-wait-reject-${wait.waitId}`}
                                  disabled={isBusy}
                                  onClick={() => void answerWait(wait.waitId, { kind: "reject" })}
                                >
                                  {gt`Reject`}
                                </Button>
                              </>
                            ) : (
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
                            )}
                            <Button
                              type="button"
                              size="micro"
                              variant="ghost-muted"
                              data-testid={`bot-wait-open-${wait.waitId}`}
                              disabled={isBusy}
                              onClick={() => openChatById(wait.chatId)}
                            >
                              {gt`Open`}
                            </Button>
                          </div>
                          {!isApproval && answering ? (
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
                                aria-label={gt`Send answer`}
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
                        className="flex min-w-0 items-center gap-2 py-2 text-xs first:pt-0"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="min-w-0 flex-1 truncate font-medium">{need.title}</span>
                          <Badge size="sm" variant="outline">
                            {botWaitKindLabel(need.kind)}
                          </Badge>
                        </div>
                        <Button
                          type="button"
                          size="micro"
                          variant="ghost-muted"
                          data-testid={`bot-need-open-${need.id}`}
                          onClick={() => openChatById(need.chatId)}
                        >
                          {gt`Open`}
                        </Button>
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

            {openSuggestions.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="bot-home-suggestions">
                <div className="flex items-center gap-1.5">
                  <LightbulbIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  <h2 className="font-medium text-xs">{gt`Suggestions`}</h2>
                  <Badge size="sm" variant="secondary">
                    {openSuggestions.length}
                  </Badge>
                </div>
                <ul className="flex flex-col divide-y divide-border/50">
                  {openSuggestions.map((suggestion) => {
                    const link = safeSuggestionLink(suggestion.link);
                    const isBusy = busy !== null;
                    const askExpanded = expandedSuggestionAsks.includes(suggestion.suggestionId);
                    const askCanExpand =
                      suggestion.ask.length > 120 || suggestion.ask.includes("\n");
                    return (
                      <li
                        key={suggestion.suggestionId}
                        data-testid={`bot-suggestion-${suggestion.suggestionId}`}
                        className="flex min-w-0 flex-col gap-1.5 py-2 text-xs first:pt-0"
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
                          <Button
                            type="button"
                            size="micro"
                            variant="outline"
                            data-testid={`bot-suggestion-start-${suggestion.suggestionId}`}
                            disabled={isBusy}
                            onClick={() => void actOnSuggestion(suggestion, "accept")}
                          >
                            {busy === `suggestion:${suggestion.suggestionId}:accept` ? (
                              <Spinner size="xs" />
                            ) : (
                              <PlayIcon />
                            )}
                            {gt`Start`}
                          </Button>
                          <Button
                            type="button"
                            size="micro"
                            variant="ghost-muted"
                            data-testid={`bot-suggestion-dismiss-${suggestion.suggestionId}`}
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

            <section className="flex flex-col gap-2" data-testid="bot-home-in-progress">
              <div className="flex items-center gap-1.5">
                <PlayIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <h2 className="font-medium text-xs">{gt`In progress`}</h2>
                {activeItems.length + activeWorkers.length > 0 ? (
                  <Badge size="sm" variant="secondary">
                    {activeItems.length + activeWorkers.length}
                  </Badge>
                ) : null}
              </div>
              {activeItems.length === 0 && activeWorkers.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`No work in progress.`}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border/50">
                  {activeWorkers.map((worker) => {
                    const threadId = worker.threadId;
                    if (!hasBotThreadId(threadId)) return null;
                    const key = `${worker.environmentId}:${threadId}`;
                    const run = controller.workerRuns[key];
                    const status =
                      run?.runStatus !== undefined && run.runStatus !== "unknown"
                        ? run.runStatus
                        : worker.status;
                    const title = worker.title?.trim() || gt`Bot task`;
                    const threadRef: ScopedThreadRef = {
                      environmentId: worker.environmentId,
                      threadId,
                    };
                    return (
                      <li key={`${worker.botId}:${key}`}>
                        <button
                          type="button"
                          data-testid={`bot-home-worker-${threadId}`}
                          onClick={() => openThreadRef(threadRef)}
                          className="flex w-full min-w-0 items-center gap-2 py-2 text-left text-xs transition-colors hover:text-foreground"
                        >
                          <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                          <Badge size="sm" variant={workerRunStatusVariant(status)}>
                            {botWorkerRunStatusLabel(status)}
                          </Badge>
                        </button>
                      </li>
                    );
                  })}
                  {activeItems.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        data-testid={`bot-home-item-${item.id}`}
                        onClick={() => openItem(item.chatId)}
                        className="flex w-full min-w-0 items-center gap-2 py-2 text-left text-xs transition-colors hover:text-foreground"
                      >
                        <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
                        <Badge size="sm" variant={itemStatusVariant(item.status)}>
                          {botItemStatusLabel(item.status)}
                        </Badge>
                      </button>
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
                <ul className="flex flex-col divide-y divide-border/50">
                  {passiveNeeds.map((need) => (
                    <li
                      key={need.id}
                      data-testid={`bot-home-waiting-${need.id}`}
                      className="flex min-w-0 items-center gap-2 py-2 text-xs"
                    >
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {need.title}
                      </span>
                      <Badge size="sm" variant="outline">
                        {botWaitKindLabel(need.kind)}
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
              <div className="flex items-center gap-1.5">
                <MessagesSquareIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <h2 className="min-w-0 flex-1 font-medium text-xs">{gt`Side chats`}</h2>
                {sideChats.length > 0 ? (
                  <Badge size="sm" variant="secondary">
                    {sideChats.length}
                  </Badge>
                ) : null}
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  data-testid="bot-home-new-side-chat"
                  disabled={busy !== null}
                  onClick={() => void createSideChat()}
                >
                  {busy === "new-side-chat" ? <Spinner size="xs" /> : <PlusIcon />}
                  {gt`New side chat`}
                </Button>
              </div>
              {sideChats.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`No side chats yet.`}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border/50">
                  {sideChats.map((chat) => (
                    <li
                      key={chat.chatId}
                      data-testid={`bot-home-chat-${chat.chatId}`}
                      className="flex min-w-0 items-center gap-2 py-2 text-xs"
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
                <h2 className="font-medium text-xs">{gt`Groups`}</h2>
                {groupsForBot.length > 0 ? (
                  <Badge size="sm" variant="secondary">
                    {groupsForBot.length}
                  </Badge>
                ) : null}
              </div>
              {groupsForBot.length === 0 ? (
                <p className="text-muted-foreground text-xs">{gt`No groups yet.`}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border/50">
                  {groupsForBot.map((group) => (
                    <li key={group.id} className="flex min-w-0 items-center gap-2 py-2 text-xs">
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
