import type { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  BotItemAssignmentEvent,
  BotItemHandoffStatus,
  BotItemLegacyAlias,
  BotItemReassignTarget,
  BotWebhookView,
} from "@t3tools/contracts/bots";
import type { BotProactiveKind, BotProactiveSettingsView } from "@t3tools/contracts/rpc";
import {
  botItemStatusLabel,
  botWebhookCopyValue,
  botWebhookReachabilityNote,
  formatBotItemLegacyAlias,
  hasReachableBotWebhookUrl,
  humanizeBotScheduleLocalized,
  localizedBotTimeZoneLabel,
  parseScheduleToPreset,
} from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  CopyIcon,
  MoreVertical,
  PlusIcon,
  RefreshCwIcon,
  WorkflowIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useBotDraftDiscard, useBotDraftRegistration } from "../botDraftGuard";
import {
  BotPanelList,
  BotPanelSection,
  BotSegmentedChoice,
  BotStatusDotText,
  type BotStatusTone,
} from "../botPanelPrimitives";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../ui/empty";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { Textarea } from "../../ui/textarea";
import { ScheduleEditor, type ScheduleKind } from "./BotBackupImportPanel";
import {
  botItemSummaryStatusToServer,
  botWebhookStateKey,
  defaultAutomationTimeZone,
  effectiveBotTimeZone,
  resolveBotRpcInvoker,
  useBotsSelector,
  useBotsStore,
  type BotsControllerState,
  type BotAutomationRunView,
  type BotAutomationView,
  type BotChatView,
  type BotFailureInfo,
} from "../useBotsController";

const RECURRING_KINDS: ReadonlyArray<ScheduleKind> = [
  "daily",
  "weekdays",
  "weekly",
  "hourly",
  "custom",
];

function confirmAction(message: string): Promise<boolean> {
  return Promise.resolve(requestConfirmDialog(message, { variant: "destructive" })).then(
    (answer) => answer === true,
  );
}

function btn(
  label: string,
  onClick: () => void,
  opts?: {
    readonly t?: string;
    readonly d?: boolean;
    readonly v?:
      | "ghost"
      | "ghost-muted"
      | "ghost-destructive"
      | "secondary"
      | "default"
      | "destructive";
  },
): ReactNode {
  return (
    <Button
      key={opts?.t ?? label}
      size="micro"
      variant={opts?.v ?? "ghost-muted"}
      disabled={opts?.d === true}
      data-testid={opts?.t}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

function field(
  value: string | number,
  onChange: (value: string) => void,
  opts?: {
    readonly t?: string;
    readonly d?: boolean;
    readonly p?: string;
    readonly k?: "text" | "number" | "time" | "datetime-local";
    readonly m?: boolean;
    readonly c?: string;
  },
): ReactNode {
  return (
    <Input
      nativeInput={opts?.k === "time" || opts?.k === "datetime-local"}
      type={opts?.k ?? "text"}
      size="compact"
      font={opts?.m === true ? "mono" : "default"}
      value={value}
      disabled={opts?.d === true}
      placeholder={opts?.p}
      data-testid={opts?.t}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  );
}

function picker(
  items: ReadonlyArray<{ readonly value: string; readonly label: string }>,
  value: string,
  onChange: (value: string) => void,
  opts?: { readonly t?: string; readonly l?: string },
): ReactNode {
  return (
    <Select
      items={[...items]}
      value={value}
      onValueChange={(next) => typeof next === "string" && onChange(next)}
    >
      <SelectTrigger size="sm" aria-label={opts?.l} data-testid={opts?.t}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ProactivePanel({
  controller,
  botId,
  environmentId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const controllerSettings =
    controller.proactive !== null && controller.proactive.botId === botId
      ? controller.proactive
      : null;
  const [lookEnabled, setLookEnabled] = useState(controllerSettings?.lookAround.enabled ?? false);
  const [lookSchedule, setLookSchedule] = useState(
    controllerSettings?.lookAround.schedule ?? "0 9 * * *",
  );
  const [lookFocus, setLookFocus] = useState(controllerSettings?.lookAround.focus ?? "");
  const [tidyEnabled, setTidyEnabled] = useState(controllerSettings?.tidyUp.enabled ?? false);
  const [tidySchedule, setTidySchedule] = useState(
    controllerSettings?.tidyUp.schedule ?? "0 3 * * *",
  );
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const settings: BotProactiveSettingsView | null = controllerSettings;
  const bot =
    controller.selectedBot?.botId === botId
      ? controller.selectedBot
      : (controller.botRecords.find((record) => record.botId === botId) ?? null);
  const proactiveZone = effectiveBotTimeZone(bot);
  const draftEnvironmentId = environmentId === undefined ? controller.environmentId : environmentId;
  useBotDraftRegistration({
    environmentId: draftEnvironmentId,
    botId,
    kind: "proactive",
    dirty,
  });
  useBotDraftDiscard(draftEnvironmentId, botId, () => {
    if (settings !== null) {
      setLookEnabled(settings.lookAround.enabled);
      setLookSchedule(settings.lookAround.schedule);
      setLookFocus(settings.lookAround.focus);
      setTidyEnabled(settings.tidyUp.enabled);
      setTidySchedule(settings.tidyUp.schedule);
    } else {
      setLookEnabled(false);
      setLookSchedule("0 9 * * *");
      setLookFocus("");
      setTidyEnabled(false);
      setTidySchedule("0 3 * * *");
    }
    setDirty(false);
    setError(null);
    setNotice(null);
    setConfirmingUndo(false);
  });
  const [synced, setSynced] = useState<BotProactiveSettingsView | null>(settings);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted proactive settings when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadProactiveSettings(botId);
  }, [botId]);
  if (settings !== synced) {
    setSynced(settings);
    if (settings !== null) {
      setLookEnabled(settings.lookAround.enabled);
      setLookSchedule(settings.lookAround.schedule);
      setLookFocus(settings.lookAround.focus);
      setTidyEnabled(settings.tidyUp.enabled);
      setTidySchedule(settings.tidyUp.schedule);
      setDirty(false);
    }
  }
  const valid = lookSchedule.trim().length > 0 && tidySchedule.trim().length > 0;
  const persist = async (): Promise<boolean> => {
    const result = await useBotsStore.getState().saveProactiveSettings(botId, {
      lookAround: { enabled: lookEnabled, schedule: lookSchedule.trim(), focus: lookFocus.trim() },
      tidyUp: { enabled: tidyEnabled, schedule: tidySchedule.trim() },
    });
    if (!result.ok) {
      setError(result.error.message);
      return false;
    }
    setDirty(false);
    return true;
  };
  const save = async () => {
    if (busy !== null || !dirty || !valid) return;
    setBusy("save");
    setError(null);
    setNotice(null);
    const saved = await persist();
    setBusy(null);
    if (saved) setNotice(gt`Saved proactive settings.`);
  };
  const runNow = async (kind: BotProactiveKind) => {
    if (busy !== null || (dirty && !valid)) return;
    setBusy(kind);
    setError(null);
    setNotice(null);
    const hadDraft = dirty;
    if (hadDraft && !(await persist())) {
      setBusy(null);
      return;
    }
    const result = await useBotsStore.getState().runProactiveNow(botId, kind);
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (kind === "look_around") {
      setNotice(hadDraft ? gt`Saved and looking around...` : gt`Looking around...`);
      return;
    }
    setConfirmingUndo(false);
    setNotice(hadDraft ? gt`Saved and tidying memory...` : gt`Tidying memory...`);
  };
  const undoRevisionId = controller.lastTidyRevisionId;
  const undoTidy = async () => {
    if (busy !== null || undoRevisionId === null) return;
    setBusy("undo-tidy");
    setError(null);
    setNotice(null);
    const result = await useBotsStore.getState().undoTidyUp(botId, undoRevisionId);
    setBusy(null);
    if (!result.ok) return setError(result.error.message);
    setConfirmingUndo(false);
    setNotice(gt`Memory tidy undone.`);
  };
  const undoButton =
    undoRevisionId === null
      ? null
      : btn(gt`Undo last tidy`, () => setConfirmingUndo(true), {
          v: "ghost-muted",
          t: "bot-proactive-undo-tidy",
          d: busy !== null,
        });
  return (
    <section className="flex flex-col gap-2" data-testid="bot-proactive-panel">
      {error !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-proactive-error">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {notice !== null ? (
        <p className="px-2.5 text-muted-foreground text-xs" data-testid="bot-proactive-notice">
          {notice}
        </p>
      ) : null}
      <BotPanelSection
        title={gt`Look Around`}
        actions={
          <Switch
            checked={lookEnabled}
            disabled={busy !== null}
            data-testid="bot-proactive-look-toggle"
            onCheckedChange={(checked) => {
              setLookEnabled(checked);
              setDirty(true);
            }}
          />
        }
        className="flex flex-col gap-2 px-2.5 pb-2"
      >
        <p className="text-muted-foreground text-2xs">
          {gt`Periodically check recent activity and report anything that needs attention.`}
        </p>
        {lookEnabled ? (
          <>
            <ScheduleEditor
              key={`look:${botId}`}
              value={lookSchedule}
              timeZone={proactiveZone}
              defaultTimeZone={proactiveZone}
              kinds={RECURRING_KINDS}
              testIdPrefix="bot-proactive-look-schedule"
              disabled={busy !== null}
              onChange={(next) => {
                setLookSchedule(next);
                setDirty(true);
              }}
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="bot-proactive-look-focus">{gt`What should it watch for?`}</Label>
              <Textarea
                id="bot-proactive-look-focus"
                rows={2}
                value={lookFocus}
                disabled={busy !== null}
                data-testid="bot-proactive-look-focus"
                onChange={(event) => {
                  setLookFocus(event.currentTarget.value);
                  setDirty(true);
                }}
              />
            </div>
            <div>
              {btn(gt`Look now`, () => void runNow("look_around"), {
                t: "bot-proactive-look-now",
                d: busy !== null || (dirty && !valid),
              })}
            </div>
          </>
        ) : null}
      </BotPanelSection>
      <BotPanelSection
        title={gt`Memory Upkeep`}
        actions={
          <Switch
            checked={tidyEnabled}
            disabled={busy !== null}
            data-testid="bot-proactive-tidy-toggle"
            onCheckedChange={(checked) => {
              setTidyEnabled(checked);
              setDirty(true);
            }}
          />
        }
        className="flex flex-col gap-2 px-2.5 pb-2"
      >
        <p className="text-muted-foreground text-2xs">{gt`Keeps the bot's memory tidy`}</p>
        {tidyEnabled ? (
          <>
            <div data-testid="bot-proactive-tidy-schedule-wrap">
              <ScheduleEditor
                key={`tidy:${botId}`}
                value={tidySchedule}
                timeZone={proactiveZone}
                defaultTimeZone={proactiveZone}
                kinds={RECURRING_KINDS}
                testIdPrefix="bot-proactive-tidy-schedule"
                disabled={busy !== null}
                onChange={(next) => {
                  setTidySchedule(next);
                  setDirty(true);
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {btn(gt`Tidy now`, () => void runNow("tidy_up"), {
                t: "bot-proactive-tidy-now",
                d: busy !== null || (dirty && !valid),
              })}
              {undoButton}
            </div>
          </>
        ) : undoRevisionId === null ? null : (
          <div className="flex flex-wrap items-center gap-2">{undoButton}</div>
        )}
        {undoRevisionId !== null && confirmingUndo ? (
          <div
            className="flex flex-col gap-2 border-warning/40 border-l-2 bg-warning/10 p-2.5 text-xs"
            data-testid="bot-proactive-undo-confirm"
          >
            <p className="text-warning-foreground">{gt`Restore MEMORY.md and demoted topic files from before the last tidy?`}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {btn(gt`Confirm undo`, () => void undoTidy(), {
                t: "bot-proactive-undo-confirm-button",
                d: busy !== null,
              })}
              {btn(gt`Cancel`, () => setConfirmingUndo(false), {
                v: "ghost-muted",
                t: "bot-proactive-undo-cancel",
                d: busy !== null,
              })}
            </div>
          </div>
        ) : null}
      </BotPanelSection>
      <div className="self-start px-2.5">
        {btn(gt`Save proactive settings`, () => void save(), {
          v: "secondary",
          t: "bot-proactive-save",
          d: busy !== null || !dirty || !valid,
        })}
      </div>
    </section>
  );
}

function automationSchedule(automation: BotAutomationView): string {
  return (
    automation.schedule ??
    (automation.eventSource
      ? `event:${automation.eventSource}`
      : automation.onceAt
        ? `once:${automation.onceAt}`
        : "")
  );
}

interface AutomationFormValues {
  readonly title: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly timeZone: string;
  readonly delivery: string;
}

function defaultAutomationForm(timeZone: string): AutomationFormValues {
  return { title: "", prompt: "", schedule: "0 9 * * *", timeZone, delivery: "" };
}

function automationFormValues(automation: BotAutomationView): AutomationFormValues {
  return {
    title: automation.name,
    prompt: typeof automation.config.prompt === "string" ? automation.config.prompt : "",
    schedule: automationSchedule(automation),
    timeZone: automation.timeZone,
    delivery:
      automation.config.resultsTo === "none"
        ? "none"
        : typeof automation.config.deliveryChatId === "string" &&
            automation.config.deliveryChatId.length > 0
          ? automation.config.deliveryChatId
          : automation.config.resultsTo === "chat"
            ? "home"
            : "",
  };
}

function runStatusLabel(gt: ReturnType<typeof useGT>, status: string): string {
  if (status === "pending") return gt`Pending`;
  if (status === "dispatching" || status === "dispatched") return gt`Running`;
  if (status === "completed") return gt`Completed`;
  if (status === "cancelled") return gt`Canceled`;
  return status.startsWith("skipped") ? gt`Skipped` : gt`Needs attention`;
}

function runStatusTone(status: string): BotStatusTone {
  if (status === "completed") return "success";
  if (status === "pending" || status === "dispatching" || status === "dispatched") return "warning";
  if (status === "cancelled" || status.startsWith("skipped")) return "muted";
  return "destructive";
}

function PrWatchSection({
  controller,
  botId,
  environmentId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [event, setEvent] = useState("pr.changed");
  const [addOpen, setAddOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const draftEnvironmentId = environmentId === undefined ? controller.environmentId : environmentId;
  const draftDirty = repo.trim().length > 0 || branch.trim().length > 0;
  useBotDraftRegistration({
    environmentId: draftEnvironmentId,
    botId,
    kind: "pr-watch",
    dirty: draftDirty,
  });
  useBotDraftDiscard(draftEnvironmentId, botId, () => {
    setRepo("");
    setBranch("");
    setEvent("pr.changed");
    setAddOpen(false);
    setError(null);
  });
  const closeAddForm = () => {
    setAddOpen(false);
    setRepo("");
    setBranch("");
    setError(null);
  };
  const toggleAddForm = () => {
    if (addOpen) {
      closeAddForm();
      return;
    }
    setAddOpen(true);
  };
  const watches = controller.automations.filter(
    (automation) =>
      automation.eventSource === "github" ||
      automation.schedule?.trim().toLowerCase() === "event:github",
  );
  const eventItems = [
    { value: "pr.changed", label: gt`PR changes` },
    { value: "pr.approved", label: gt`PR approved` },
    { value: "ci.failed", label: gt`CI fails` },
  ];
  const addWatch = async () => {
    const repository = repo.trim();
    if (repository.length === 0 || busy !== null) return;
    setBusy("add");
    setError(null);
    const prefix = branch.trim().length === 0 ? "" : ` on ${branch.trim()}`;
    const result = await useBotsStore.getState().upsertAutomation(botId, {
      title: gt`PR watch: ${{ repository }}`,
      prompt: gt`Watch ${{ repository }}${{ prefix }} for ${{ event }} and report when something needs attention.`,
      schedule: "event:github",
      timeZone: defaultAutomationTimeZone(),
      status: "active",
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setRepo("");
    setBranch("");
    setAddOpen(false);
    void useBotsStore.getState().loadAutomations(botId);
  };
  const removeWatch = async (automationId: string) => {
    if (busy !== null) return;
    setBusy(`remove:${automationId}`);
    setError(null);
    const result = await useBotsStore
      .getState()
      .deleteAutomation(automationId, controller.selectedBot?.activeEpoch);
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };
  return (
    <BotPanelSection
      data-testid="bot-pr-watches"
      title={gt`GitHub PR watch`}
      actions={
        <Button
          type="button"
          size="xs"
          variant="secondary"
          data-testid="bot-pr-watch-add-toggle"
          disabled={busy !== null}
          onClick={toggleAddForm}
        >
          <PlusIcon aria-hidden />
          {gt`Add repo`}
        </Button>
      }
      className="flex flex-col gap-2"
    >
      <p className="px-2.5 text-muted-foreground text-2xs">
        {gt`Wake this Bot when a pull request changes, is approved, or CI fails.`}
      </p>
      {error === null ? null : (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {watches.length === 0 ? (
        <p className="px-2.5 text-muted-foreground text-xs" data-testid="bot-pr-watches-empty">
          {gt`No watched repos`}
        </p>
      ) : (
        <BotPanelList>
          {watches.map((watch) => (
            <li
              key={watch.automationId}
              data-testid={`bot-pr-watch-${watch.automationId}`}
              data-slot="settings-row"
              className="flex flex-wrap items-center gap-2 px-2.5 py-2 text-xs"
            >
              <span className="min-w-0 flex-1 truncate font-medium">{watch.name}</span>
              <Button
                type="button"
                size="micro"
                variant="ghost-destructive"
                disabled={busy !== null}
                data-testid={`bot-pr-watch-remove-${watch.automationId}`}
                onClick={() => void removeWatch(watch.automationId)}
              >
                {gt`Remove`}
              </Button>
            </li>
          ))}
        </BotPanelList>
      )}
      {addOpen ? (
        <div className="flex flex-col gap-2 px-2.5 pt-1" data-testid="bot-pr-watch-add-form">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              size="compact"
              value={repo}
              disabled={busy !== null}
              placeholder={gt`owner/repository`}
              data-testid="bot-pr-watch-repo"
              onChange={(event) => setRepo(event.currentTarget.value)}
            />
            <Input
              size="compact"
              value={branch}
              disabled={busy !== null}
              placeholder={gt`Branch or baseline (optional)`}
              data-testid="bot-pr-watch-branch"
              onChange={(event) => setBranch(event.currentTarget.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              items={eventItems}
              value={event}
              onValueChange={(value) => typeof value === "string" && setEvent(value)}
            >
              <SelectTrigger size="xs" data-testid="bot-pr-watch-event">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {eventItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              type="button"
              size="micro"
              variant="secondary"
              disabled={busy !== null || repo.trim().length === 0}
              data-testid="bot-pr-watch-add"
              onClick={() => void addWatch()}
            >
              <WorkflowIcon />
              {gt`Add PR watch`}
            </Button>
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              disabled={busy !== null}
              data-testid="bot-pr-watch-add-cancel"
              onClick={closeAddForm}
            >
              {gt`Cancel`}
            </Button>
          </div>
        </div>
      ) : null}
    </BotPanelSection>
  );
}

function AutomationWebhookSection({
  botId,
  automationId,
  initialWebhook,
}: {
  readonly botId: BotId;
  readonly automationId: string;
  readonly initialWebhook: BotWebhookView | null;
}) {
  const gt = useGT();
  const stateKey = botWebhookStateKey(botId, automationId);
  const storedWebhook = useBotsSelector((state) => {
    const webhooks = state.controller.webhooks;
    if (webhooks === undefined || !Object.prototype.hasOwnProperty.call(webhooks, stateKey)) {
      return undefined;
    }
    return webhooks[stateKey] ?? null;
  });
  const revealedHmacSecret = useBotsSelector(
    (state) => state.controller.revealedHmacSecrets[stateKey] ?? null,
  );
  const webhook = storedWebhook === undefined ? initialWebhook : storedWebhook;
  const [copyError, setCopyError] = useState<"url" | "secret" | null>(null);
  const { copyToClipboard, isCopied: urlCopied } = useCopyToClipboard({
    timeout: 2000,
    onCopy: () => setCopyError((current) => (current === "url" ? null : current)),
    onError: () => setCopyError("url"),
  });
  const { copyToClipboard: copySecret, isCopied: secretCopied } = useCopyToClipboard({
    timeout: 2000,
    onCopy: () => setCopyError((current) => (current === "secret" ? null : current)),
    onError: () => setCopyError("secret"),
  });
  const [loading, setLoading] = useState(initialWebhook === null && storedWebhook === undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const loadRequestRef = useRef(0);
  const mutationRequestRef = useRef(0);
  const mutationInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const loadFallbackError = gt`Could not load this webhook.`;
  const loadFallbackErrorRef = useRef(loadFallbackError);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks whether webhook actions may still update component state after unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the localized fallback current without re-running the webhook load
  useEffect(() => {
    loadFallbackErrorRef.current = loadFallbackError;
  }, [loadFallbackError]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-loads the persisted webhook when this automation row mounts
  useEffect(() => {
    let active = true;
    const requestId = ++loadRequestRef.current;
    void useBotsStore
      .getState()
      .getWebhook({ botId, automationId })
      .then(
        (result) => {
          if (!active || loadRequestRef.current !== requestId || !mountedRef.current) return;
          setLoading(false);
          if (!result.ok) setError(result.error.message);
        },
        () => {
          if (!active || loadRequestRef.current !== requestId || !mountedRef.current) return;
          setLoading(false);
          setError(loadFallbackErrorRef.current);
        },
      );
    return () => {
      active = false;
      loadRequestRef.current += 1;
    };
  }, [botId, automationId]);

  const startAction = (key: string): number | null => {
    if (mutationInFlightRef.current) return null;
    mutationInFlightRef.current = true;
    const requestId = ++mutationRequestRef.current;
    setBusy(key);
    setError(null);
    return requestId;
  };
  const actionCurrent = (requestId: number): boolean =>
    mutationRequestRef.current === requestId && mountedRef.current;
  const clearBusy = (): void => {
    mutationInFlightRef.current = false;
    if (mountedRef.current) setBusy(null);
  };
  const createWebhook = () => {
    const requestId = startAction("create");
    if (requestId === null) return;
    void useBotsStore
      .getState()
      .createWebhook({ botId, automationId })
      .then(
        (result) => {
          if (!actionCurrent(requestId) || result.ok) return;
          setError(result.error.message);
        },
        (failure: unknown) => {
          if (!actionCurrent(requestId)) return;
          setError(failure instanceof Error ? failure.message : String(failure));
        },
      )
      .finally(clearBusy);
  };
  const rotateWebhook = () => {
    const requestId = startAction("rotate");
    if (requestId === null) return;
    void useBotsStore
      .getState()
      .rotateWebhook({ botId, automationId })
      .then(
        (result) => {
          if (!actionCurrent(requestId)) return;
          setConfirmRotate(false);
          if (!result.ok) setError(result.error.message);
        },
        (failure: unknown) => {
          if (!actionCurrent(requestId)) return;
          setError(failure instanceof Error ? failure.message : String(failure));
        },
      )
      .finally(clearBusy);
  };
  const updateSignature = (hmacEnabled: boolean, rotateSecret = false) => {
    const requestId = startAction(rotateSecret ? "rotate-secret" : "signature");
    if (requestId === null) return;
    void useBotsStore
      .getState()
      .updateWebhookSignature({
        botId,
        automationId,
        hmacEnabled,
        ...(rotateSecret ? { rotateSecret: true } : {}),
      })
      .then(
        (result) => {
          if (!actionCurrent(requestId) || result.ok) return;
          setError(result.error.message);
        },
        (failure: unknown) => {
          if (!actionCurrent(requestId)) return;
          setError(failure instanceof Error ? failure.message : String(failure));
        },
      )
      .finally(clearBusy);
  };
  const deleteWebhook = () => {
    const requestId = startAction("delete");
    if (requestId === null) return;
    void useBotsStore
      .getState()
      .deleteWebhook({ botId, automationId })
      .then(
        (result) => {
          if (!actionCurrent(requestId)) return;
          setConfirmDelete(false);
          if (!result.ok) setError(result.error.message);
        },
        (failure: unknown) => {
          if (!actionCurrent(requestId)) return;
          setError(failure instanceof Error ? failure.message : String(failure));
        },
      )
      .finally(clearBusy);
  };
  const dismissHmacSecret = () => {
    useBotsStore.getState().dismissWebhookSecret({ botId, automationId });
  };

  const disabled = busy !== null;
  const copyValue = botWebhookCopyValue(webhook);
  const reachable = hasReachableBotWebhookUrl(webhook);
  const reachabilityNote = botWebhookReachabilityNote(webhook).trim();

  return (
    <section className="flex flex-col gap-1.5" data-testid={`bot-webhook-${automationId}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-muted-foreground text-2xs">{gt`Webhook`}</span>
        {webhook === null ? null : (
          <BotStatusDotText
            tone={reachable ? "success" : "warning"}
            dot
            data-testid={`bot-webhook-reachability-${automationId}`}
          >
            {reachable ? gt`Reachable through relay` : gt`Local network only`}
          </BotStatusDotText>
        )}
      </div>
      {error === null ? null : (
        <Alert variant="error" size="compact" data-testid={`bot-webhook-error-${automationId}`}>
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {copyError === null ? null : (
        <Alert
          variant="error"
          size="compact"
          data-testid={`bot-webhook-copy-error-${automationId}`}
        >
          <CircleAlertIcon />
          <AlertDescription>
            {copyError === "url"
              ? gt`Failed to copy webhook URL to the clipboard.`
              : gt`Failed to copy text to the clipboard.`}
          </AlertDescription>
        </Alert>
      )}
      {webhook === null ? (
        loading ? (
          <p
            className="text-muted-foreground text-2xs"
            data-testid={`bot-webhook-loading-${automationId}`}
          >
            {gt`Loading webhook...`}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground text-2xs">
              {gt`No webhook is attached to this automation.`}
            </span>
            <Button
              type="button"
              size="micro"
              variant="secondary"
              disabled={disabled}
              data-testid={`bot-webhook-create-${automationId}`}
              onClick={() => void createWebhook()}
            >
              {gt`Create webhook`}
            </Button>
          </div>
        )
      ) : (
        <>
          <div className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <Input
                readOnly
                size="compact"
                font="mono"
                value={copyValue}
                aria-label={gt`Webhook URL`}
                data-testid={`bot-webhook-url-${automationId}`}
              />
            </div>
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              disabled={disabled || copyValue.length === 0}
              data-testid={`bot-webhook-copy-url-${automationId}`}
              onClick={() => copyToClipboard(copyValue, undefined)}
            >
              {urlCopied ? <CheckIcon /> : <CopyIcon />}
              {urlCopied ? gt`Copied` : gt`Copy`}
            </Button>
          </div>
          {!reachable && reachabilityNote.length > 0 ? (
            <p
              className="text-warning-foreground text-2xs leading-snug"
              data-testid={`bot-webhook-local-note-${automationId}`}
            >
              {gt`No relay address is configured for this environment. Only callers that can reach this machine locally can deliver to this webhook. Configure Chaos Connect or expose this server through a tunnel to make it externally reachable.`}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <Switch
              size="sm"
              checked={webhook.hmacEnabled}
              disabled={disabled}
              aria-label={gt`Require HMAC-SHA256 signature`}
              data-testid={`bot-webhook-hmac-toggle-${automationId}`}
              onCheckedChange={(checked) => void updateSignature(checked)}
            />
            <span className="text-muted-foreground text-2xs">
              {webhook.hmacEnabled ? gt`HMAC-SHA256 signing enabled` : gt`No signature check`}
            </span>
            {webhook.hmacEnabled ? (
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                disabled={disabled}
                data-testid={`bot-webhook-hmac-rotate-${automationId}`}
                onClick={() => void updateSignature(true, true)}
              >
                {gt`Rotate secret`}
              </Button>
            ) : null}
          </div>
          {revealedHmacSecret === null ? null : (
            <div
              className="flex flex-col gap-1.5"
              data-testid={`bot-webhook-secret-${automationId}`}
            >
              <p className="text-warning-foreground text-2xs leading-snug">
                {gt`Copy this signing secret now. It is shown once and will not be displayed again.`}
              </p>
              <div className="flex items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <Input
                    readOnly
                    size="compact"
                    font="mono"
                    value={revealedHmacSecret}
                    aria-label={gt`Webhook signing secret`}
                    data-testid={`bot-webhook-secret-value-${automationId}`}
                  />
                </div>
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  data-testid={`bot-webhook-secret-copy-${automationId}`}
                  onClick={() => copySecret(revealedHmacSecret, undefined)}
                >
                  {secretCopied ? <CheckIcon /> : <CopyIcon />}
                  {secretCopied ? gt`Copied` : gt`Copy`}
                </Button>
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  data-testid={`bot-webhook-secret-dismiss-${automationId}`}
                  onClick={dismissHmacSecret}
                >
                  {gt`Done`}
                </Button>
              </div>
            </div>
          )}
          {confirmRotate ? (
            <div
              className="flex flex-col gap-1.5"
              data-testid={`bot-webhook-rotate-confirm-${automationId}`}
            >
              <p className="text-warning-foreground text-2xs leading-snug">
                {gt`Rotate this webhook URL? The current URL stops working immediately.`}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="micro"
                  variant="secondary"
                  disabled={disabled}
                  data-testid={`bot-webhook-rotate-confirm-button-${automationId}`}
                  onClick={() => void rotateWebhook()}
                >
                  {gt`Rotate URL`}
                </Button>
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  disabled={disabled}
                  data-testid={`bot-webhook-rotate-cancel-${automationId}`}
                  onClick={() => setConfirmRotate(false)}
                >
                  {gt`Cancel`}
                </Button>
              </div>
            </div>
          ) : null}
          {confirmDelete ? (
            <div
              className="flex flex-col gap-1.5"
              data-testid={`bot-webhook-delete-confirm-${automationId}`}
            >
              <p className="text-warning-foreground text-2xs leading-snug">
                {gt`Delete this webhook? Its URL stops working and any caller using it will fail.`}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="micro"
                  variant="destructive"
                  disabled={disabled}
                  data-testid={`bot-webhook-delete-confirm-button-${automationId}`}
                  onClick={() => void deleteWebhook()}
                >
                  {gt`Delete webhook`}
                </Button>
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  disabled={disabled}
                  data-testid={`bot-webhook-delete-cancel-${automationId}`}
                  onClick={() => setConfirmDelete(false)}
                >
                  {gt`Cancel`}
                </Button>
              </div>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              disabled={disabled}
              data-testid={`bot-webhook-rotate-${automationId}`}
              onClick={() => {
                setConfirmDelete(false);
                setConfirmRotate(true);
              }}
            >
              {gt`Rotate URL`}
            </Button>
            <Button
              type="button"
              size="micro"
              variant="ghost-destructive"
              disabled={disabled}
              data-testid={`bot-webhook-delete-${automationId}`}
              onClick={() => {
                setConfirmRotate(false);
                setConfirmDelete(true);
              }}
            >
              {gt`Delete webhook`}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export function BotAutomationsPanel({
  controller,
  botId,
  environmentId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const defaultZone = effectiveBotTimeZone(controller.selectedBot);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [schedule, setSchedule] = useState("0 9 * * *");
  const [timeZone, setTimeZone] = useState(defaultZone);
  const [delivery, setDelivery] = useState("");
  const [baseline, setBaseline] = useState<AutomationFormValues>(() =>
    defaultAutomationForm(defaultZone),
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const draftEnvironmentId = environmentId === undefined ? controller.environmentId : environmentId;
  const editorDirty =
    editorOpen &&
    (title !== baseline.title ||
      prompt !== baseline.prompt ||
      schedule !== baseline.schedule ||
      timeZone !== baseline.timeZone ||
      delivery !== baseline.delivery);
  const resetForm = () => {
    setEditingId(null);
    setEditorOpen(false);
    setTitle("");
    setPrompt("");
    setSchedule("0 9 * * *");
    setTimeZone(defaultZone);
    setDelivery("");
    setBaseline(defaultAutomationForm(defaultZone));
  };
  useBotDraftRegistration({
    environmentId: draftEnvironmentId,
    botId,
    kind: "automation",
    dirty: editorDirty,
  });
  useBotDraftDiscard(draftEnvironmentId, botId, () => {
    resetForm();
    setError(null);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted automations and runs from the environment RPC
  useEffect(() => {
    void useBotsStore.getState().loadAutomations(botId);
    void useBotsStore.getState().loadAutomationRuns({ botId, limit: 20 });
  }, [botId]);

  const perform = async (key: string, action: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    setError(null);
    await action();
    setBusy(null);
  };
  const startNew = async () => {
    if (busy !== null) return;
    if (editorDirty && !(await confirmAction(gt`Discard unsaved automation changes?`))) return;
    resetForm();
    setError(null);
    setEditorOpen(true);
  };
  const startEditing = async (automation: BotAutomationView) => {
    if (busy !== null) return;
    if (editorDirty && !(await confirmAction(gt`Discard unsaved automation changes?`))) return;
    const next = automationFormValues(automation);
    setEditingId(automation.automationId);
    setEditorOpen(true);
    setTitle(next.title);
    setPrompt(next.prompt);
    setSchedule(next.schedule);
    setTimeZone(next.timeZone);
    setDelivery(next.delivery);
    setBaseline(next);
    setError(null);
  };
  const cancelEdit = async () => {
    if (busy !== null) return;
    if (editorDirty && !(await confirmAction(gt`Discard unsaved automation changes?`))) return;
    resetForm();
    setError(null);
  };
  const submit = () => {
    const next = {
      title: title.trim(),
      prompt: prompt.trim(),
      schedule: schedule.trim(),
      timeZone: timeZone.trim(),
    };
    if (Object.values(next).some((value) => value.length === 0)) return;
    void perform("upsert", async () => {
      const result = await useBotsStore.getState().upsertAutomation(botId, {
        ...(editingId === null ? {} : { automationId: editingId }),
        ...next,
        ...(delivery.length === 0 ? {} : { deliveryTarget: delivery }),
      });
      if (!result.ok) return setError(result.error.message);
      resetForm();
    });
  };
  const toggle = (automation: BotAutomationView) => {
    void perform(`toggle:${automation.automationId}`, async () => {
      const result = automation.enabled
        ? await useBotsStore.getState().pauseAutomation(automation.automationId)
        : await useBotsStore.getState().resumeAutomation(automation.automationId);
      if (!result.ok) setError(result.error.message);
    });
  };
  const runNow = (automationId: string) => {
    void perform(`run:${automationId}`, async () => {
      const result = await useBotsStore.getState().runAutomationNow(automationId);
      if (!result.ok) setError(result.error.message);
    });
  };
  const removeAutomation = (automation: BotAutomationView) => {
    void perform(`delete:${automation.automationId}`, async () => {
      const confirmed = await confirmAction(
        gt`Delete the automation ${{ name: automation.name }}? Its future runs stop.`,
      );
      if (!confirmed) return;
      const result = await useBotsStore
        .getState()
        .deleteAutomation(automation.automationId, controller.selectedBot?.activeEpoch);
      if (!result.ok) setError(result.error.message);
    });
  };
  const cancelRun = (run: BotAutomationRunView) => {
    void perform(`cancel:${run.runId}`, async () => {
      const result = await useBotsStore.getState().cancelAutomationRun(run.runId);
      if (!result.ok) setError(result.error.message);
    });
  };
  const deliveryItems = [
    { value: "", label: gt`Default chat` },
    { value: "home", label: gt`Home chat` },
    { value: "none", label: gt`No delivery` },
  ];
  const eventSourceItems = [
    { value: "pr.changed", label: gt`PR changes`, dataTestId: "bot-automation-event-pr-changed" },
    {
      value: "pr.approved",
      label: gt`PR approved`,
      dataTestId: "bot-automation-event-pr-approved",
    },
    { value: "ci.failed", label: gt`CI fails`, dataTestId: "bot-automation-event-ci-failed" },
    { value: "github", label: gt`GitHub PR watch`, dataTestId: "bot-automation-event-github" },
    { value: "ci", label: gt`CI`, dataTestId: "bot-automation-event-ci" },
    { value: "telegram", label: gt`Telegram`, dataTestId: "bot-automation-event-telegram" },
    { value: "lark", label: gt`Lark`, dataTestId: "bot-automation-event-lark" },
    { value: "webhook", label: gt`Webhook`, dataTestId: "bot-automation-event-webhook" },
  ];
  const editorSchedulePreset = editorOpen ? parseScheduleToPreset(schedule) : null;
  const editorEventSource =
    editorSchedulePreset?.kind === "event" ? editorSchedulePreset.eventSource : null;
  const runs = controller.automationRuns.toReversed();

  return (
    <div className="flex flex-col gap-2">
      <BotPanelSection
        data-testid="bot-automations-panel"
        title={gt`Automations`}
        actions={
          <>
            <BotStatusDotText tone="muted">{controller.automations.length}</BotStatusDotText>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Refresh automations`}
              disabled={busy !== null}
              onClick={() => {
                void useBotsStore.getState().loadAutomations(botId);
                void useBotsStore.getState().loadAutomationRuns({ botId, limit: 20 });
              }}
            >
              <RefreshCwIcon />
            </Button>
            {editorOpen ? null : (
              <Button
                type="button"
                size="micro"
                variant="default"
                data-testid="bot-automation-new"
                disabled={busy !== null}
                onClick={() => void startNew()}
              >
                {gt`New automation`}
              </Button>
            )}
          </>
        }
        className="flex flex-col gap-2"
      >
        {error === null ? null : (
          <Alert variant="error" size="compact">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {controller.automations.length === 0 ? (
          <Empty size="compact" className="min-h-0" data-testid="bot-automations-empty">
            <EmptyHeader>
              <EmptyTitle>{gt`No automations`}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <BotPanelList>
            {controller.automations.map((automation) => {
              const webhookKey = botWebhookStateKey(botId, automation.automationId);
              const cachedWebhook = controller.webhooks[webhookKey] ?? null;
              const showWebhook =
                automation.eventSource?.trim().toLowerCase() === "webhook" ||
                cachedWebhook !== null;
              return (
                <li
                  key={automation.automationId}
                  data-testid={`bot-automation-${automation.automationId}`}
                  data-slot="settings-row"
                  className="flex flex-col gap-1.5 px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate font-medium text-sm">
                      {automation.name}
                    </span>
                    <BotStatusDotText
                      tone={
                        automation.status === "active"
                          ? "success"
                          : automation.status === "paused"
                            ? "warning"
                            : "muted"
                      }
                      dot
                      className="shrink-0"
                    >
                      {automation.status === "active"
                        ? gt`Active`
                        : automation.status === "paused"
                          ? gt`Paused`
                          : gt`Archived`}
                    </BotStatusDotText>
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost-muted"
                            aria-label={gt`More actions`}
                            data-testid={`bot-automation-more-${automation.automationId}`}
                            className="-my-1 shrink-0"
                          />
                        }
                      >
                        <MoreVertical />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem
                          data-testid={`bot-automation-run-${automation.automationId}`}
                          disabled={busy !== null}
                          onClick={() => runNow(automation.automationId)}
                        >
                          {gt`Run now`}
                        </MenuItem>
                        <MenuItem
                          data-testid={`bot-automation-toggle-${automation.automationId}`}
                          disabled={busy !== null}
                          onClick={() => toggle(automation)}
                        >
                          {automation.enabled ? gt`Pause` : gt`Resume`}
                        </MenuItem>
                        <MenuItem
                          data-testid={`bot-automation-edit-${automation.automationId}`}
                          disabled={busy !== null}
                          onClick={() => void startEditing(automation)}
                        >
                          {gt`Edit`}
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem
                          variant="destructive"
                          data-testid={`bot-automation-delete-${automation.automationId}`}
                          disabled={busy !== null}
                          onClick={() => removeAutomation(automation)}
                        >
                          {gt`Delete`}
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </div>
                  <span
                    data-testid={`bot-automation-schedule-label-${automation.automationId}`}
                    className="truncate text-2xs text-muted-foreground"
                  >
                    {humanizeBotScheduleLocalized(
                      automationSchedule(automation),
                      automation.timeZone,
                      { includeTimeZone: false, resolve, locale },
                    )}
                    {localizedBotTimeZoneLabel(automation.timeZone, locale)
                      ? ` · ${localizedBotTimeZoneLabel(automation.timeZone, locale)}`
                      : ""}
                  </span>
                  {showWebhook ? (
                    <AutomationWebhookSection
                      botId={botId}
                      automationId={automation.automationId}
                      initialWebhook={cachedWebhook}
                    />
                  ) : null}
                </li>
              );
            })}
          </BotPanelList>
        )}
        {editorOpen ? (
          <div
            className="flex flex-col gap-2 border-border/50 border-t px-2.5 pt-2 pb-1"
            data-testid="bot-automation-editor"
          >
            <span className="font-medium text-xs">
              {editingId === null ? gt`New automation` : gt`Edit automation`}
            </span>
            {field(title, setTitle, {
              d: busy !== null,
              p: gt`Automation title`,
              t: "bot-automation-title",
            })}
            <ScheduleEditor
              key={editingId ?? "new"}
              value={schedule}
              timeZone={timeZone}
              defaultTimeZone={defaultZone}
              testIdPrefix="bot-automation-schedule"
              disabled={busy !== null}
              onChange={setSchedule}
              onTimeZoneChange={setTimeZone}
            />
            {editorEventSource === null ? null : (
              <div className="flex flex-col gap-1">
                <Label>{gt`Event source`}</Label>
                <BotSegmentedChoice
                  ariaLabel={gt`Event source`}
                  value={editorEventSource}
                  disabled={busy !== null}
                  options={eventSourceItems}
                  onValueChange={(source) => setSchedule(`event:${source}`)}
                />
              </div>
            )}
            {picker(deliveryItems, delivery, setDelivery)}
            <Textarea
              rows={2}
              value={prompt}
              disabled={busy !== null}
              placeholder={gt`Prompt for the Bot`}
              data-testid="bot-automation-prompt"
              onChange={(event) => setPrompt(event.currentTarget.value)}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                data-testid="bot-automation-submit"
                disabled={
                  busy !== null ||
                  title.trim().length === 0 ||
                  prompt.trim().length === 0 ||
                  schedule.trim().length === 0 ||
                  timeZone.trim().length === 0
                }
                onClick={submit}
              >
                {editingId === null ? gt`Create automation` : gt`Update automation`}
              </Button>
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={busy !== null}
                onClick={() => void cancelEdit()}
              >
                {gt`Cancel`}
              </Button>
            </div>
          </div>
        ) : null}
      </BotPanelSection>
      <details className="flex flex-col gap-2" data-testid="bot-automation-runs">
        <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
          <h2 className="font-medium text-sm">{gt`Run history`}</h2>
          <BotStatusDotText tone="muted">{runs.length}</BotStatusDotText>
          <span className="ml-auto text-muted-foreground text-2xs">{gt`Show history`}</span>
        </summary>
        {runs.length === 0 ? (
          <Empty size="compact" className="min-h-0">
            <EmptyHeader>
              <EmptyTitle>{gt`No runs`}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <BotPanelList>
            {runs.map((run) => {
              const cancellable =
                run.status === "pending" ||
                run.status === "dispatching" ||
                run.status === "dispatched";
              const automation = controller.automations.find(
                (entry) => entry.automationId === run.automationId,
              );
              const name =
                automation?.name ??
                (run.trigger === "look-around"
                  ? gt`Look Around`
                  : run.trigger === "tidy-up"
                    ? gt`Memory Upkeep`
                    : run.automationId);
              return (
                <li
                  key={run.runId}
                  data-testid={`bot-automation-run-${run.runId}`}
                  data-slot="settings-row"
                  className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-xs"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                  <BotStatusDotText tone={runStatusTone(run.status)} dot>
                    {runStatusLabel(gt, run.status)}
                  </BotStatusDotText>
                  {cancellable
                    ? btn(gt`Cancel`, () => cancelRun(run), {
                        t: `bot-automation-run-cancel-${run.runId}`,
                        d: busy !== null,
                      })
                    : null}
                </li>
              );
            })}
          </BotPanelList>
        )}
      </details>
      <PrWatchSection controller={controller} botId={botId} environmentId={draftEnvironmentId} />
      <ProactivePanel controller={controller} botId={botId} environmentId={draftEnvironmentId} />
    </div>
  );
}

export const AutomationsPanel = BotAutomationsPanel;

type BotItemSummaryRow = BotsControllerState["shell"]["items"][number];
type GtFn = ReturnType<typeof useGT>;

export interface BotItemReassignBotOption {
  readonly botId: BotId;
  readonly name: string;
}

function botNameForController(controller: BotsControllerState, botId: BotId): string | null {
  const record = controller.botRecords.find((bot) => String(bot.botId) === String(botId));
  if (record !== undefined) return record.name;
  const summary = controller.shell.bots.find((bot) => String(bot.id) === String(botId));
  return summary?.name ?? null;
}

/** Same-Home Bots that can receive work; paused and archived Bots are never offered. */
export function botItemReassignCandidateBots(
  controller: BotsControllerState,
): ReadonlyArray<BotItemReassignBotOption> {
  const byId = new Map<
    string,
    { readonly botId: BotId; readonly name: string; readonly status: string }
  >();
  for (const record of controller.botRecords) {
    byId.set(String(record.botId), {
      botId: record.botId,
      name: record.name,
      status: record.status,
    });
  }
  for (const summary of controller.shell.bots) {
    const existing = byId.get(String(summary.id));
    if (
      existing === undefined ||
      existing.name !== summary.name ||
      existing.status !== summary.status
    ) {
      byId.set(String(summary.id), {
        botId: summary.id,
        name: summary.name,
        status: summary.status,
      });
    }
  }
  const candidates: BotItemReassignBotOption[] = [];
  for (const bot of byId.values()) {
    if (bot.status === "active") candidates.push({ botId: bot.botId, name: bot.name });
  }
  return candidates;
}

export function botItemAssigneeLabel(
  controller: BotsControllerState,
  item: Pick<BotItemSummaryRow, "botId" | "assigneeKind">,
  gt: GtFn,
): string {
  if (item.assigneeKind === "owner") return gt`Assigned to me`;
  return botNameForController(controller, item.botId) ?? String(item.botId);
}

export function botItemHandoffStatusPresentation(
  status: BotItemHandoffStatus | undefined,
  gt: GtFn,
): { readonly label: string; readonly tone: BotStatusTone } | null {
  switch (status) {
    case "waiting_to_notify":
      return { label: gt`Reassigned, waiting to notify`, tone: "warning" };
    case "notified":
      return { label: gt`Notified`, tone: "success" };
    case "pending_delivery":
      return { label: gt`Notification pending`, tone: "warning" };
    default:
      return null;
  }
}

export function botItemReassignErrorMessage(failure: BotFailureInfo, gt: GtFn): string {
  switch (failure.code) {
    case "item_closed":
      return gt`This item is closed. Reopen it before reassigning.`;
    case "target_bot_paused":
      return gt`The target Bot is paused. Resume it before assigning work to it.`;
    case "target_bot_unavailable":
      return gt`The target Bot is unavailable. Choose an active Bot on this Home.`;
    case "different_home":
      return gt`Items can only be reassigned within the same Home.`;
    case "target_home_unavailable":
      return gt`The target Bot's Home could not be verified. Try again.`;
    case "target_chat_invalid":
      return gt`That chat can no longer receive items. Choose an open Home or side chat.`;
    case "item_not_assigned_to_bot":
      return gt`This item is no longer assigned to the Bot.`;
    case "version_conflict":
      return gt`This item changed since it was loaded. Review it and try again.`;
    default:
      return failure.message.trim().length > 0
        ? failure.message
        : gt`Could not reassign this item.`;
  }
}

function assignmentEventActorLabel(
  controller: BotsControllerState,
  kind: "bot" | "owner",
  botId: BotId,
  botName: string | null | undefined,
  gt: GtFn,
): string {
  if (kind === "owner") return gt`Me`;
  const trimmed = botName?.trim();
  if (trimmed !== undefined && trimmed.length > 0) return trimmed;
  return botNameForController(controller, botId) ?? String(botId);
}

export function botItemAssignmentEventText(
  event: BotItemAssignmentEvent,
  controller: BotsControllerState,
  gt: GtFn,
): string {
  const from = assignmentEventActorLabel(
    controller,
    event.fromAssigneeKind,
    event.fromBotId,
    event.fromBotName,
    gt,
  );
  const to = assignmentEventActorLabel(
    controller,
    event.toAssigneeKind,
    event.toBotId,
    event.toBotName,
    gt,
  );
  return gt`Reassigned from ${{ from }} to ${{ to }}`;
}

/** Quiet legacy alias line for an item moved out of another Bot. */
export function botItemLegacyAliasLabel(alias: BotItemLegacyAlias | null | undefined): string {
  return formatBotItemLegacyAlias(alias);
}

export interface BotItemAssigneeControlProps {
  readonly controller: BotsControllerState;
  readonly item: BotItemSummaryRow;
  readonly hostingBotId: BotId;
  readonly testIdPrefix: string;
  readonly compact?: boolean | undefined;
}

export function BotItemAssigneeControl({
  controller,
  item,
  hostingBotId,
  testIdPrefix,
  compact = false,
}: BotItemAssigneeControlProps) {
  const gt = useGT();
  const noteFieldId = useId();
  const [open, setOpen] = useState(false);
  const [targetKind, setTargetKind] = useState<"owner" | "bot">(
    item.assigneeKind === "owner" ? "owner" : "bot",
  );
  const [targetBotId, setTargetBotId] = useState<BotId>(item.botId);
  const [note, setNote] = useState("");
  const [targetChatId, setTargetChatId] = useState("");
  const [targetChats, setTargetChats] = useState<ReadonlyArray<BotChatView>>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chatRequestRef = useRef(0);
  const closed = item.status === "done" || item.status === "cancelled";
  const candidates = botItemReassignCandidateBots(controller);
  const handoff = botItemHandoffStatusPresentation(item.handoffStatus, gt);
  const legacyAliases = item.legacyAliases ?? [];
  const assigneeLabel = botItemAssigneeLabel(controller, item, gt);

  const loadTargetChats = (botId: BotId) => {
    const environmentId = controller.environmentId;
    chatRequestRef.current += 1;
    const requestId = chatRequestRef.current;
    if (environmentId === null) {
      setTargetChats([]);
      setChatsError(gt`No environment is selected.`);
      return;
    }
    setChatsLoading(true);
    setChatsError(null);
    void resolveBotRpcInvoker(environmentId)
      .chatsList({ botId })
      .then(
        (result) => {
          if (chatRequestRef.current !== requestId) return;
          setChatsLoading(false);
          if (!result.ok) {
            setTargetChats([]);
            setChatsError(
              result.error.message.trim().length > 0
                ? result.error.message
                : gt`Could not load this Bot's chats.`,
            );
            return;
          }
          const eligible = result.value.chats
            .filter(
              (chat) => chat.status === "open" && (chat.kind === "home" || chat.kind === "side"),
            )
            .toSorted(
              (left, right) => Number(right.kind === "home") - Number(left.kind === "home"),
            );
          setTargetChats(eligible);
        },
        () => {
          if (chatRequestRef.current !== requestId) return;
          setChatsLoading(false);
          setTargetChats([]);
          setChatsError(gt`Could not load this Bot's chats.`);
        },
      );
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    setSubmitting(false);
    setError(null);
    chatRequestRef.current += 1;
    setChatsLoading(false);
    if (!nextOpen) return;
    setTargetKind(item.assigneeKind === "owner" ? "owner" : "bot");
    setTargetBotId(item.botId);
    setNote("");
    setTargetChatId("");
    setTargetChats([]);
    setChatsError(null);
    setAdvancedOpen(false);
  };

  const chooseOwner = () => {
    chatRequestRef.current += 1;
    setChatsLoading(false);
    setTargetKind("owner");
    setTargetChatId("");
    setTargetChats([]);
    setChatsError(null);
  };

  const chooseBot = (botId: BotId) => {
    setChatsLoading(false);
    setTargetKind("bot");
    setTargetBotId(botId);
    setTargetChatId("");
    setTargetChats([]);
    setChatsError(null);
    if (advancedOpen) loadTargetChats(botId);
  };

  const toggleAdvanced = () => {
    const next = !advancedOpen;
    setAdvancedOpen(next);
    if (next && targetKind === "bot") loadTargetChats(targetBotId);
  };

  const submit = () => {
    if (submitting || closed) return;
    const validTarget =
      targetKind === "owner" || candidates.some((bot) => String(bot.botId) === String(targetBotId));
    if (!validTarget) {
      setError(gt`Choose Me or an active Bot.`);
      return;
    }
    const trimmedNote = note.trim();
    const target: BotItemReassignTarget =
      targetKind === "owner"
        ? { kind: "owner" }
        : {
            kind: "bot",
            botId: targetBotId,
            ...(targetChatId.length === 0 ? {} : { chatId: targetChatId }),
          };
    setSubmitting(true);
    setError(null);
    void useBotsStore
      .getState()
      .reassignItem({
        itemId: item.id,
        expectedVersion: item.version,
        target,
        ...(trimmedNote.length === 0 ? {} : { note: trimmedNote }),
        sourceBotId: hostingBotId,
      })
      .then(
        (result) => {
          setSubmitting(false);
          if (!result.ok) {
            setError(botItemReassignErrorMessage(result.error, gt));
            return;
          }
          setOpen(false);
          setNote("");
          setTargetChatId("");
          setError(null);
        },
        () => {
          setSubmitting(false);
          setError(gt`Could not reassign this item. Try again.`);
        },
      );
  };

  return (
    <div
      className={
        compact
          ? "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs"
          : "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs"
      }
      data-testid={`${testIdPrefix}-assignee-row`}
    >
      <span className="shrink-0 text-muted-foreground">{gt`Assignee`}</span>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              data-testid={`${testIdPrefix}-assignee`}
            />
          }
        >
          <span className="truncate">{assigneeLabel}</span>
        </PopoverTrigger>
        <PopoverPopup
          align="start"
          sideOffset={4}
          width="sm"
          padding="compact"
          data-testid={`${testIdPrefix}-assignee-popover`}
        >
          <div className="flex w-full flex-col gap-2">
            <span className="font-medium text-xs">{gt`Assignee`}</span>
            {closed ? (
              <p
                data-testid={`${testIdPrefix}-closed-notice`}
                className="text-warning-foreground text-2xs"
              >
                {gt`This item is closed. Reopen it before reassigning.`}
              </p>
            ) : null}
            <div className="flex flex-col gap-0.5" role="group" aria-label={gt`Choose assignee`}>
              <Button
                type="button"
                size="xs-multiline"
                variant="ghost-muted"
                aria-pressed={targetKind === "owner"}
                data-testid={`${testIdPrefix}-assignee-option-owner`}
                disabled={submitting}
                onClick={chooseOwner}
                className="w-full justify-start text-left"
              >
                {gt`Me`}
              </Button>
              {candidates.map((bot) => {
                const selected = targetKind === "bot" && String(targetBotId) === String(bot.botId);
                return (
                  <Button
                    key={String(bot.botId)}
                    type="button"
                    size="xs-multiline"
                    variant="ghost-muted"
                    aria-pressed={selected}
                    data-testid={`${testIdPrefix}-assignee-option-${String(bot.botId)}`}
                    disabled={submitting}
                    onClick={() => chooseBot(bot.botId)}
                    className="w-full justify-start text-left"
                  >
                    {bot.name}
                  </Button>
                );
              })}
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor={noteFieldId}>{gt`Handoff note (optional)`}</Label>
              <Textarea
                id={noteFieldId}
                rows={2}
                size="sm"
                value={note}
                disabled={submitting}
                placeholder={gt`What should the new assignee know?`}
                data-testid={`${testIdPrefix}-handoff-note`}
                onChange={(event) => setNote(event.currentTarget.value)}
              />
            </div>
            {targetKind === "bot" ? (
              <div className="flex flex-col gap-1">
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  aria-expanded={advancedOpen}
                  data-testid={`${testIdPrefix}-advanced-toggle`}
                  disabled={submitting}
                  onClick={toggleAdvanced}
                  className="w-fit"
                >
                  {advancedOpen ? gt`Hide target chat` : gt`Advanced: choose target chat`}
                </Button>
                {advancedOpen ? (
                  <div className="flex flex-col gap-1" data-testid={`${testIdPrefix}-target-chats`}>
                    {chatsLoading ? (
                      <p className="text-muted-foreground text-2xs">{gt`Loading chats...`}</p>
                    ) : chatsError !== null ? (
                      <p className="text-destructive text-2xs">{chatsError}</p>
                    ) : (
                      <div
                        className="flex flex-col gap-0.5"
                        role="group"
                        aria-label={gt`Target chat`}
                      >
                        <Button
                          type="button"
                          size="xs-multiline"
                          variant="ghost-muted"
                          aria-pressed={targetChatId.length === 0}
                          data-testid={`${testIdPrefix}-target-chat-default`}
                          disabled={submitting}
                          onClick={() => setTargetChatId("")}
                          className="w-full justify-start text-left"
                        >
                          {gt`Home chat (default)`}
                        </Button>
                        {targetChats.map((chat) => {
                          const chatLabel =
                            chat.title?.trim() ||
                            (chat.kind === "home" ? gt`Home chat` : gt`Side chat`);
                          return (
                            <Button
                              key={chat.chatId}
                              type="button"
                              size="xs-multiline"
                              variant="ghost-muted"
                              aria-pressed={targetChatId === chat.chatId}
                              data-testid={`${testIdPrefix}-target-chat-${chat.chatId}`}
                              disabled={submitting}
                              onClick={() => setTargetChatId(chat.chatId)}
                              className="w-full justify-start text-left"
                            >
                              {chatLabel}
                            </Button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
            {error !== null ? (
              <Alert variant="error" size="compact" data-testid={`${testIdPrefix}-reassign-error`}>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={submitting}
                onClick={() => handleOpenChange(false)}
              >
                {gt`Cancel`}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                data-testid={`${testIdPrefix}-reassign-submit`}
                disabled={submitting || closed}
                onClick={submit}
              >
                {submitting ? gt`Reassigning...` : gt`Reassign`}
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      {legacyAliases.map((alias) => {
        const aliasLabel = botItemLegacyAliasLabel(alias);
        if (aliasLabel.length === 0) return null;
        return (
          <span
            key={`${String(alias.botId)}:${alias.number}`}
            data-testid={`${testIdPrefix}-legacy-alias`}
            className="min-w-0 truncate text-muted-foreground"
          >
            {gt`From ${{ alias: aliasLabel }}`}
          </span>
        );
      })}
      {handoff === null ? null : (
        <BotStatusDotText tone={handoff.tone} dot data-testid={`${testIdPrefix}-handoff-status`}>
          {handoff.label}
        </BotStatusDotText>
      )}
      {item.handoffError !== undefined &&
      item.handoffError !== null &&
      item.handoffError.trim().length > 0 ? (
        <span
          data-testid={`${testIdPrefix}-handoff-error`}
          className="min-w-0 truncate text-destructive"
        >
          {item.handoffError}
        </span>
      ) : null}
    </div>
  );
}

export function ItemsPanel({
  controller,
  botId,
  homeChatId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly homeChatId: string | null;
}) {
  const gt = useGT();
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newDoneMeans, setNewDoneMeans] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [expandedItemIds, setExpandedItemIds] = useState<ReadonlyArray<string>>([]);
  const items = controller.shell.items;
  const toggleItemDetail = (itemId: string) => {
    if (expandedItemIds.includes(itemId)) {
      setExpandedItemIds((ids) => ids.filter((id) => id !== itemId));
      return;
    }
    setExpandedItemIds((ids) => [...ids, itemId]);
    void useBotsStore.getState().getItem({ itemId });
  };
  const createItem = () => {
    const title = newTitle.trim();
    if (title.length === 0 || busy !== null) return;
    setBusy("create");
    void useBotsStore
      .getState()
      .createItem(botId, {
        title,
        description: newDescription.trim().length > 0 ? newDescription.trim() : null,
        doneMeans: newDoneMeans.trim().length > 0 ? newDoneMeans.trim() : null,
        status: "planned",
        chatId: homeChatId,
      })
      .then(() => {
        setNewTitle("");
        setNewDescription("");
        setNewDoneMeans("");
        setBusy(null);
      });
  };
  return (
    <div className="flex flex-col gap-2" data-testid="bot-items-panel">
      <BotPanelSection
        title={gt`Work items`}
        actions={<BotStatusDotText tone="muted">{items.length}</BotStatusDotText>}
        className="flex flex-col gap-2"
      >
        <div className="flex flex-col gap-2 px-2.5 pt-1">
          {field(newTitle, setNewTitle, {
            d: busy !== null,
            p: gt`What should the Bot track?`,
            t: "bot-item-title",
          })}
          {field(newDoneMeans, setNewDoneMeans, {
            d: busy !== null,
            p: gt`Optional completion condition`,
            t: "bot-item-done",
          })}
          <Textarea
            rows={2}
            value={newDescription}
            disabled={busy !== null}
            placeholder={gt`Optional context or acceptance notes`}
            onChange={(event) => setNewDescription(event.currentTarget.value)}
          />
          <div className="self-start">
            {btn(gt`Create item`, createItem, {
              v: "default",
              d: busy !== null || newTitle.trim().length === 0,
            })}
          </div>
        </div>
        {items.length === 0 ? (
          <Empty size="compact" className="min-h-0">
            <EmptyHeader>
              <EmptyTitle>{gt`No items`}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <BotPanelList>
            {items.map((item) => {
              const serverStatus =
                controller.serverItemStatusById[item.id] ??
                botItemSummaryStatusToServer(item.status);
              const expanded = expandedItemIds.includes(item.id);
              const assignmentEvents = item.assignmentEvents ?? [];
              return (
                <li
                  key={item.id}
                  data-testid={`bot-item-${item.id}`}
                  data-slot="settings-row"
                  className="flex flex-col gap-1 px-2.5 py-2"
                >
                  <div className="flex items-start gap-2">
                    <span className="font-mono text-muted-foreground text-xs">#{item.number}</span>
                    <span className="min-w-0 flex-1 font-medium text-sm">{item.title}</span>
                    <BotStatusDotText tone="muted">
                      {botItemStatusLabel(serverStatus)}
                    </BotStatusDotText>
                  </div>
                  {item.description ? (
                    <span className="whitespace-pre-wrap text-muted-foreground text-xs">
                      {item.description}
                    </span>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <BotItemAssigneeControl
                      controller={controller}
                      item={item}
                      hostingBotId={botId}
                      testIdPrefix={`bot-item-${item.id}`}
                    />
                    <Button
                      type="button"
                      size="micro"
                      variant="ghost-muted"
                      aria-expanded={expanded}
                      data-testid={`bot-item-${item.id}-details`}
                      onClick={() => toggleItemDetail(item.id)}
                    >
                      {expanded ? gt`Hide details` : gt`Details`}
                    </Button>
                  </div>
                  {expanded ? (
                    <div
                      className="flex flex-col gap-1 pt-1"
                      data-testid={`bot-item-${item.id}-detail`}
                    >
                      {assignmentEvents.length === 0 ? (
                        <span className="text-muted-foreground text-2xs">
                          {gt`No assignment activity yet.`}
                        </span>
                      ) : (
                        <div
                          className="flex flex-col gap-1"
                          data-testid={`bot-item-${item.id}-events`}
                        >
                          <span className="font-medium text-muted-foreground text-2xs">
                            {gt`Activity`}
                          </span>
                          {assignmentEvents.map((event) => (
                            <div
                              key={event.eventId}
                              data-testid={`bot-item-${item.id}-assignment-event-${event.eventId}`}
                              className="flex items-start gap-1.5 text-2xs text-muted-foreground"
                            >
                              <ClockIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
                              <span className="min-w-0 flex-1">
                                {botItemAssignmentEventText(event, controller, gt)}
                                {event.note !== null && event.note.trim().length > 0 ? (
                                  <span className="block text-foreground/75">
                                    {gt`Handoff note: ${{ note: event.note.trim() }}`}
                                  </span>
                                ) : null}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </BotPanelList>
        )}
      </BotPanelSection>
    </div>
  );
}
