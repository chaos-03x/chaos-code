import type { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotProactiveKind, BotProactiveSettingsView } from "@t3tools/contracts/rpc";
import {
  botItemStatusLabel,
  humanizeBotScheduleLocalized,
  localizedBotTimeZoneLabel,
} from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react";
import { CircleAlertIcon, InboxIcon, RefreshCwIcon, WorkflowIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { cn } from "~/lib/utils";
import { useBotDraftDiscard, useBotDraftRegistration } from "../botDraftGuard";
import { Alert, AlertDescription } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { Textarea } from "../../ui/textarea";
import { ScheduleEditor, type ScheduleKind } from "./BotBackupImportPanel";
import {
  botItemSummaryStatusToServer,
  defaultAutomationTimeZone,
  effectiveBotTimeZone,
  useBotsStore,
  type BotsControllerState,
  type BotAutomationRunView,
  type BotAutomationView,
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
    readonly v?: "outline" | "ghost-muted" | "ghost-destructive" | "default";
  },
): ReactNode {
  return (
    <Button
      key={opts?.t ?? label}
      size="micro"
      variant={opts?.v ?? "outline"}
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
  const cardClass = "flex flex-col gap-3 rounded-lg border border-border/80 bg-background/50 p-3";

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      data-testid="bot-proactive-panel"
    >
      {error !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-proactive-error">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {notice !== null ? (
        <p className="text-muted-foreground text-xs" data-testid="bot-proactive-notice">
          {notice}
        </p>
      ) : null}
      <div className={cardClass}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-xs">{gt`Look Around`}</h3>
          <Switch
            checked={lookEnabled}
            disabled={busy !== null}
            data-testid="bot-proactive-look-toggle"
            onCheckedChange={(checked) => {
              setLookEnabled(checked);
              setDirty(true);
            }}
          />
        </div>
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
        {btn(gt`Look now`, () => void runNow("look_around"), {
          t: "bot-proactive-look-now",
          d: busy !== null || (dirty && !valid),
        })}
      </div>
      <div className={cardClass}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-xs">{gt`Memory Upkeep`}</h3>
          <Switch
            checked={tidyEnabled}
            disabled={busy !== null}
            data-testid="bot-proactive-tidy-toggle"
            onCheckedChange={(checked) => {
              setTidyEnabled(checked);
              setDirty(true);
            }}
          />
        </div>
        <div
          data-testid="bot-proactive-tidy-schedule-wrap"
          className={cn(!tidyEnabled && "opacity-50 pointer-events-none")}
        >
          <ScheduleEditor
            key={`tidy:${botId}`}
            value={tidySchedule}
            timeZone={proactiveZone}
            defaultTimeZone={proactiveZone}
            kinds={RECURRING_KINDS}
            testIdPrefix="bot-proactive-tidy-schedule"
            disabled={busy !== null || !tidyEnabled}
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
          {undoRevisionId === null
            ? null
            : btn(gt`Undo last tidy`, () => setConfirmingUndo(true), {
                v: "ghost-muted",
                t: "bot-proactive-undo-tidy",
                d: busy !== null,
              })}
        </div>
        {undoRevisionId !== null && confirmingUndo ? (
          <div
            className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs"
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
      </div>
      <div className="self-start">
        {btn(gt`Save proactive settings`, () => void save(), {
          v: "default",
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
    setError(null);
  });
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
    <section
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      data-testid="bot-pr-watches"
    >
      <div className="flex items-center gap-2">
        <WorkflowIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`GitHub PR watch`}</h2>
        <Badge size="sm" variant="secondary">
          {gt`Event trigger`}
        </Badge>
      </div>
      <p className="text-muted-foreground text-2xs">
        {gt`Wake this Bot when a pull request changes, is approved, or CI fails.`}
      </p>
      {error === null ? null : (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {watches.length === 0 ? (
        <p className="text-muted-foreground text-xs">{gt`No watched repositories yet.`}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {watches.map((watch) => (
            <li
              key={watch.automationId}
              data-testid={`bot-pr-watch-${watch.automationId}`}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-background/50 px-2.5 py-2 text-xs"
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
        </ul>
      )}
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
          disabled={busy !== null || repo.trim().length === 0}
          data-testid="bot-pr-watch-add"
          onClick={() => void addWatch()}
        >
          <WorkflowIcon />
          {gt`Add PR watch`}
        </Button>
      </div>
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
  const runs = controller.automationRuns.toReversed();
  const cardClass = "flex flex-col gap-3 rounded-xl border border-border bg-card p-4";

  return (
    <div className="flex flex-col gap-4">
      <section className={cardClass} data-testid="bot-automations-panel">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="font-medium text-sm">{gt`Automations`}</h2>
            <Badge size="sm" variant="secondary">
              {controller.automations.length}
            </Badge>
          </div>
          <div className="flex items-center gap-1">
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
          </div>
        </div>
        {error === null ? null : (
          <Alert variant="error" size="compact">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {controller.automations.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {gt`No automations yet. Create one to let this Bot work on a schedule or event.`}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {controller.automations.map((automation) => (
              <li
                key={automation.automationId}
                data-testid={`bot-automation-${automation.automationId}`}
                className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-2.5"
              >
                <div className="flex items-start gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-sm">
                    {automation.name}
                  </span>
                  <Badge size="sm" variant={automation.status === "active" ? "success" : "warning"}>
                    {automation.status === "active"
                      ? gt`Active`
                      : automation.status === "paused"
                        ? gt`Paused`
                        : gt`Archived`}
                  </Badge>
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
                <div className="flex flex-wrap gap-1">
                  <Button
                    type="button"
                    size="micro"
                    variant="outline"
                    data-testid={`bot-automation-toggle-${automation.automationId}`}
                    disabled={busy !== null}
                    onClick={() => toggle(automation)}
                  >
                    {automation.enabled ? gt`Pause` : gt`Resume`}
                  </Button>
                  <Button
                    type="button"
                    size="micro"
                    variant="outline"
                    data-testid={`bot-automation-run-${automation.automationId}`}
                    disabled={busy !== null}
                    onClick={() => runNow(automation.automationId)}
                  >
                    {gt`Run now`}
                  </Button>
                  <Button
                    type="button"
                    size="micro"
                    variant="ghost-muted"
                    data-testid={`bot-automation-edit-${automation.automationId}`}
                    disabled={busy !== null}
                    onClick={() => void startEditing(automation)}
                  >
                    {gt`Edit`}
                  </Button>
                  <Button
                    type="button"
                    size="micro"
                    variant="ghost-destructive"
                    data-testid={`bot-automation-delete-${automation.automationId}`}
                    disabled={busy !== null}
                    onClick={() => removeAutomation(automation)}
                  >
                    {gt`Delete`}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {editorOpen ? (
          <div
            className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-3"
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
      </section>
      <details className={cardClass} data-testid="bot-automation-runs">
        <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
          <h2 className="font-medium text-sm">{gt`Run history`}</h2>
          <Badge size="sm" variant="secondary">
            {runs.length}
          </Badge>
          <span className="ml-auto text-muted-foreground text-2xs">{gt`Show history`}</span>
        </summary>
        {runs.length === 0 ? (
          <p className="text-muted-foreground text-xs">{gt`No runs recorded yet.`}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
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
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 px-2.5 py-1.5 text-xs"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                  <Badge size="sm" variant="outline">
                    {runStatusLabel(gt, run.status)}
                  </Badge>
                  {cancellable
                    ? btn(gt`Cancel`, () => cancelRun(run), {
                        t: `bot-automation-run-cancel-${run.runId}`,
                        d: busy !== null,
                      })
                    : null}
                </li>
              );
            })}
          </ul>
        )}
      </details>
      <PrWatchSection controller={controller} botId={botId} environmentId={draftEnvironmentId} />
      <ProactivePanel controller={controller} botId={botId} environmentId={draftEnvironmentId} />
    </div>
  );
}

export const AutomationsPanel = BotAutomationsPanel;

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
  const items = controller.shell.items;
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
    <div className="flex flex-col gap-4" data-testid="bot-items-panel">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
          <h2 className="font-medium text-sm">{gt`Work items`}</h2>
          <Badge size="sm" variant="secondary">
            {items.length}
          </Badge>
        </div>
        <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-3">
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
          <div>
            {btn(gt`Create item`, createItem, {
              v: "default",
              d: busy !== null || newTitle.trim().length === 0,
            })}
          </div>
        </div>
        {items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {gt`No work items yet. Create one above or ask the Bot to track work.`}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {items.map((item) => {
              const serverStatus =
                controller.serverItemStatusById[item.id] ??
                botItemSummaryStatusToServer(item.status);
              return (
                <li
                  key={item.id}
                  data-testid={`bot-item-${item.id}`}
                  className="flex flex-col gap-1 rounded-lg border border-border/80 bg-background/50 p-3"
                >
                  <div className="flex items-start gap-2">
                    <span className="font-mono text-muted-foreground text-xs">#{item.number}</span>
                    <span className="min-w-0 flex-1 font-medium text-sm">{item.title}</span>
                    <Badge size="sm" variant="outline">
                      {botItemStatusLabel(serverStatus)}
                    </Badge>
                  </div>
                  {item.description ? (
                    <span className="whitespace-pre-wrap text-muted-foreground text-xs">
                      {item.description}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
