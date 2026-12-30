import type { BotId } from "@t3tools/contracts/botMcp";
import type { BotTemplateSummary } from "@t3tools/contracts/bots";
import {
  humanizeBotScheduleLocalized,
  localizedBotTimeZoneLabel,
  parseScheduleToPreset,
  schedulePresetToCron,
  type BotSchedulePreset,
} from "@t3tools/client-runtime/bots";
import { mSource, useGT, useLocale, useMessages, type M } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import {
  BotPanelList,
  BotPanelSection,
  BotSegmentedChoice,
  BotStatusDotText,
} from "../botPanelPrimitives";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import {
  makeDefaultBotRpcInvoker,
  useBotsStore,
  type BotAutomationView,
  type BotRecord,
  type BotRpcInvoker,
  type BotsControllerState,
} from "../useBotsController";

function confirmAction(message: string): Promise<boolean> {
  return Promise.resolve(requestConfirmDialog(message, { variant: "destructive" })).then(
    (answer) => answer === true,
  );
}

type BtnOpts = {
  readonly t?: string;
  readonly d?: boolean;
  readonly v?:
    | "ghost"
    | "ghost-muted"
    | "ghost-destructive"
    | "secondary"
    | "default"
    | "destructive";
};
function btn(label: string, onClick: () => void, opts?: BtnOpts): ReactNode {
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

type FieldOpts = {
  readonly t?: string;
  readonly d?: boolean;
  readonly p?: string;
  readonly k?: "text" | "number" | "time" | "datetime-local";
  readonly m?: boolean;
  readonly c?: string;
};
function field(
  value: string | number,
  onChange: (value: string) => void,
  opts?: FieldOpts,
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
  opts?: { readonly t?: string },
): ReactNode {
  return (
    <Select
      items={[...items]}
      value={value}
      onValueChange={(next) => typeof next === "string" && onChange(next)}
    >
      <SelectTrigger size="sm" data-testid={opts?.t}>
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

type MonthlyPreset = {
  readonly kind: "monthly";
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
};
type ScheduleDraft = BotSchedulePreset | MonthlyPreset;
export type ScheduleKind = ScheduleDraft["kind"];

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;
const ALL_KINDS: ReadonlyArray<ScheduleKind> = [
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "hourly",
  "event",
  "once",
  "custom",
];
const MONTHLY_CRON = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/;

function timeValue(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseMonthly(expression: string): MonthlyPreset | null {
  const match = MONTHLY_CRON.exec(expression.trim());
  if (match === null) return null;
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  const day = Number(match[3]);
  if (minute > 59 || hour > 23 || day < 1 || day > 28) return null;
  return { kind: "monthly", day, hour, minute };
}

function timeOf(preset: ScheduleDraft) {
  return preset.kind === "daily" ||
    preset.kind === "weekdays" ||
    preset.kind === "weekly" ||
    preset.kind === "monthly"
    ? { hour: preset.hour, minute: preset.minute }
    : { hour: 9, minute: 0 };
}

function withTime(preset: ScheduleDraft, hour: number, minute: number): ScheduleDraft {
  return preset.kind === "daily" ||
    preset.kind === "weekdays" ||
    preset.kind === "weekly" ||
    preset.kind === "monthly"
    ? { ...preset, hour, minute }
    : { kind: "daily", hour, minute };
}

function presetFor(kind: ScheduleKind, current: ScheduleDraft): ScheduleDraft {
  const time = timeOf(current);
  if (kind === "daily" || kind === "weekdays") {
    return { kind, hour: time.hour, minute: time.minute };
  }
  if (kind === "weekly") {
    return {
      kind,
      days: current.kind === "weekly" && current.days.length > 0 ? [...current.days] : [1],
      hour: time.hour,
      minute: time.minute,
    };
  }
  if (kind === "monthly") {
    return {
      kind,
      day: current.kind === "monthly" ? current.day : 1,
      hour: time.hour,
      minute: time.minute,
    };
  }
  if (kind === "hourly")
    return { kind, everyHours: current.kind === "hourly" ? current.everyHours : 2 };
  if (kind === "event") {
    return {
      kind,
      eventSource:
        current.kind === "event" && current.eventSource.length > 0
          ? current.eventSource
          : "pr.changed",
    };
  }
  if (kind === "once") {
    return {
      kind,
      runAtIso:
        current.kind === "once" && current.runAtIso.length > 0
          ? current.runAtIso
          : new Date(Date.now() + 3_600_000).toISOString(),
    };
  }
  return {
    kind: "custom",
    expression: current.kind === "custom" ? current.expression : "0 9 * * *",
  };
}

function serializeDraft(preset: ScheduleDraft): string {
  return preset.kind === "monthly"
    ? `${preset.minute} ${preset.hour} ${preset.day} * *`
    : schedulePresetToCron(preset);
}

function isoToLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localToIso(value: string): string | null {
  if (value.trim().length === 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseDraft(raw: string, kinds: ReadonlyArray<ScheduleKind>): ScheduleDraft {
  const parsed = parseScheduleToPreset(raw);
  if (parsed.kind === "custom" && kinds.includes("monthly")) {
    const monthly = parseMonthly(parsed.expression);
    if (monthly !== null) return monthly;
  }
  return kinds.includes(parsed.kind) ? parsed : { kind: "custom", expression: raw.trim() };
}

export function ScheduleEditor(props: {
  readonly value: string;
  readonly timeZone?: string;
  readonly defaultTimeZone: string;
  readonly testIdPrefix: string;
  readonly disabled?: boolean;
  readonly kinds?: ReadonlyArray<ScheduleKind>;
  readonly onChange: (schedule: string) => void;
  readonly onTimeZoneChange?: (timeZone: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const {
    value,
    timeZone = "",
    defaultTimeZone,
    testIdPrefix: prefix,
    disabled = false,
    onChange,
    onTimeZoneChange,
  } = props;
  const kinds = props.kinds ?? ALL_KINDS;
  const labels: Record<ScheduleKind, string> = {
    daily: gt`Daily`,
    weekdays: gt`Weekdays`,
    weekly: gt`Weekly`,
    monthly: gt`Monthly`,
    hourly: gt`Every N hours`,
    event: gt`Event`,
    once: gt`Once`,
    custom: gt`Cron`,
  };
  const weekdays = [gt`Sun`, gt`Mon`, gt`Tue`, gt`Wed`, gt`Thu`, gt`Fri`, gt`Sat`];
  const [draft, setDraft] = useState<ScheduleDraft>(() => parseDraft(value, kinds));
  const [rawDraft, setRawDraft] = useState(value);
  const lastEmittedRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- adopts schedule values loaded outside the editor without remounting it
  useEffect(() => {
    if (value === lastEmittedRef.current) {
      setRawDraft(value);
      return;
    }
    lastEmittedRef.current = null;
    setDraft(parseDraft(value, kinds));
    setRawDraft(value);
  }, [value, kinds]);
  const update = (next: ScheduleDraft) => {
    setDraft(next);
    if (next.kind === "event" && next.eventSource.trim().length === 0) return;
    const serialized = serializeDraft(next);
    lastEmittedRef.current = serialized;
    onChange(serialized);
  };
  const commitRaw = () => {
    const parsed = parseDraft(rawDraft, kinds);
    if (parsed.kind !== "custom") {
      update(parsed);
      return;
    }
    const expression = rawDraft.trim();
    setDraft({ kind: "custom", expression });
    setRawDraft(expression);
    lastEmittedRef.current = expression;
    onChange(expression);
  };
  const time = timeOf(draft);
  const hasTime = ["daily", "weekdays", "weekly", "monthly"].includes(draft.kind);
  return (
    // prettier-ignore
    <div className="flex flex-col gap-2" data-testid={`${prefix}-editor`}>
      <BotSegmentedChoice
        ariaLabel={gt`Schedule type`}
        value={draft.kind}
        disabled={disabled}
        onValueChange={(kind) => {
          if (draft.kind !== kind) update(presetFor(kind, draft));
        }}
        options={kinds.map((kind) => ({
          value: kind,
          label: labels[kind],
          dataTestId: `${prefix}-preset-${kind}`,
        }))}
      />
      {hasTime ? (
        <div className="flex flex-wrap items-center gap-2">
          <Label>{gt`At`}</Label>
          <Input nativeInput type="time" size="compact" className="min-w-32 w-32" value={timeValue(time.hour, time.minute)} disabled={disabled} data-testid={`${prefix}-time`} onChange={(event) => {
            const match = /^(\d{2}):(\d{2})/.exec(event.currentTarget.value);
            if (match === null) return;
            const hour = Number(match[1]);
            const minute = Number(match[2]);
            if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) update(withTime(draft, hour, minute));
          }} />
          {draft.kind === "monthly" ? (<>
            <Label>{gt`Day`}</Label>
            <Input type="number" min={1} max={28} size="compact" className="w-16" value={draft.day} disabled={disabled} data-testid={`${prefix}-monthday`} onChange={(event) => { const day = Number(event.currentTarget.value); if (Number.isInteger(day) && day >= 1 && day <= 28) update({ ...draft, day }); }} />
          </>) : null}
        </div>
      ) : null}
      {draft.kind === "weekly" ? (
        <div className="flex flex-wrap gap-1">
          {WEEKDAYS.map((day) => {
            const selected = draft.days.includes(day);
            const last = selected && draft.days.length <= 1;
            return (
              <Button key={day} type="button" size="micro" variant={selected ? "secondary" : "ghost-muted"} aria-pressed={selected} disabled={disabled || last} title={last ? gt`At least one day is required` : undefined} data-testid={`${prefix}-day-${day}`} onClick={() => {
                if (last) return;
                update({ ...draft, days: selected ? draft.days.filter((entry) => entry !== day) : [...draft.days, day].sort((a, b) => a - b) });
              }}>{weekdays[day]}</Button>
            );
          })}
        </div>
      ) : null}
      {draft.kind === "hourly" ? (
        <div className="flex items-center gap-2">
          <Label>{gt`Every`}</Label>
          <Input type="number" min={1} max={23} size="compact" className="w-16" value={draft.everyHours} disabled={disabled} data-testid={`${prefix}-every-hours`} onChange={(event) => { const everyHours = Number(event.currentTarget.value); if (Number.isInteger(everyHours) && everyHours >= 1 && everyHours <= 23) update({ ...draft, everyHours }); }} />
          <span className="text-muted-foreground text-xs">{gt`hours`}</span>
        </div>
      ) : null}
      {draft.kind === "event" ? (
        <div className="flex flex-col gap-1">
          <Label>{gt`When this happens`}</Label>
          <Input size="compact" value={draft.eventSource} disabled={disabled} placeholder={gt`Event source, such as pr.changed`} data-testid={`${prefix}-event`} onChange={(event) => update({ kind: "event", eventSource: event.currentTarget.value })} />
        </div>
      ) : null}
      {draft.kind === "once" ? (
        <div className="flex flex-col gap-1">
          <Label>{gt`When`}</Label>
          <Input nativeInput type="datetime-local" size="compact" value={isoToLocal(draft.runAtIso)} disabled={disabled} data-testid={`${prefix}-once`} onChange={(event) => { const iso = localToIso(event.currentTarget.value); if (iso !== null) update({ kind: "once", runAtIso: iso }); }} />
        </div>
      ) : null}
      <p className="text-2xs text-muted-foreground" data-testid={`${prefix}-summary`}>{humanizeBotScheduleLocalized(value, timeZone, { resolve, locale })}</p>
      {draft.kind === "custom" ? (
        <div className="flex flex-col gap-1">
          <Label>{gt`Cron expression`}</Label>
          <Input size="compact" font="mono" value={rawDraft} disabled={disabled} placeholder="0 9 * * *" data-testid={`${prefix}-custom`} onChange={(event) => { const next = event.currentTarget.value; setRawDraft(next); lastEmittedRef.current = next; onChange(next); }} onBlur={commitRaw} />
        </div>
      ) : null}
      {draft.kind === "custom" && onTimeZoneChange === undefined ? null : (
        <details className="group text-xs" data-testid={`${prefix}-advanced`}>
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden"><span className="min-w-0 flex-1">{gt`Advanced`}</span><ChevronDownIcon aria-hidden className="size-3.5 shrink-0 transition-transform group-open:rotate-180" /></summary>
          <div className="mt-2 flex flex-col gap-2">
            {draft.kind === "custom" ? null : (
              <div className="flex flex-col gap-1">
                <Label>{onTimeZoneChange === undefined ? gt`Custom schedule` : gt`Cron expression`}</Label>
                <Input size="compact" font="mono" value={rawDraft} disabled={disabled} placeholder="0 9 * * *" data-testid={`${prefix}-custom`} onChange={(event) => { const next = event.currentTarget.value; setRawDraft(next); lastEmittedRef.current = next; onChange(next); }} onBlur={commitRaw} />
              </div>
            )}
            {onTimeZoneChange === undefined ? null : (
              <div className="flex flex-col gap-1">
                <Label>{gt`Time zone`}</Label>
                <Input size="compact" value={timeZone} disabled={disabled} placeholder={defaultTimeZone} data-testid={`${prefix}-timezone`} onChange={(event) => onTimeZoneChange(event.currentTarget.value)} />
                <span className="text-2xs text-muted-foreground" data-testid={`${prefix}-timezone-friendly`}>{localizedBotTimeZoneLabel(timeZone, locale) || localizedBotTimeZoneLabel(defaultTimeZone, locale)}</span>
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

export interface BotCustomTemplateScheduleDefinition {
  readonly id: string;
  readonly when: string;
  readonly what: string;
  readonly rrule: string;
  readonly prompt: string;
  readonly enabledByDefault: false;
}

export interface BotCustomTemplateDefinitionPayload {
  readonly soul?: string;
  readonly memory?: string;
  readonly skills: ReadonlyArray<string>;
  readonly schedules: ReadonlyArray<BotCustomTemplateScheduleDefinition>;
}

export async function buildBotCustomTemplateDefinition(input: {
  readonly invoker: BotRpcInvoker;
  readonly botId: BotId;
  readonly bot: BotRecord | null;
  readonly templates: ReadonlyArray<BotTemplateSummary>;
  readonly automations: ReadonlyArray<BotAutomationView>;
  readonly resolve?: M | undefined;
  readonly locale?: string | undefined;
}): Promise<
  | { readonly ok: true; readonly template: BotCustomTemplateDefinitionPayload }
  | { readonly ok: false; readonly message: string }
> {
  const [soulResult, memoryResult] = await Promise.all([
    input.invoker.homeFileRead(input.botId, "SOUL.md"),
    input.invoker.homeFileRead(input.botId, "MEMORY.md"),
  ]);
  let soul: string | undefined;
  if (soulResult.ok) {
    if (soulResult.value.content !== null) soul = soulResult.value.content;
  } else if (soulResult.error.kind !== "not_found") {
    return { ok: false, message: soulResult.error.message };
  }
  let memory: string | undefined;
  if (memoryResult.ok) {
    if (memoryResult.value.content !== null) memory = memoryResult.value.content;
  } else if (memoryResult.error.kind !== "not_found") {
    return { ok: false, message: memoryResult.error.message };
  }
  const builtin = input.templates.find((entry) => entry.id === input.bot?.templateId);
  const skills = builtin?.skills ?? [];
  const schedules = input.automations.flatMap((automation) => {
    const prompt =
      typeof automation.config.prompt === "string" ? automation.config.prompt.trim() : "";
    const rrule = automation.schedule?.trim() ?? "";
    if (automation.kind !== "scheduled" || rrule.length === 0 || prompt.length === 0) return [];
    return [
      {
        id: automation.automationId,
        when: humanizeBotScheduleLocalized(rrule, automation.timeZone, {
          resolve: input.resolve ?? mSource,
          ...(input.locale === undefined ? {} : { locale: input.locale }),
        }),
        what: automation.name,
        rrule,
        prompt,
        enabledByDefault: false as const,
      },
    ];
  });
  return {
    ok: true,
    template: {
      ...(soul === undefined ? {} : { soul }),
      ...(memory === undefined ? {} : { memory }),
      skills,
      schedules,
    },
  };
}

export function BotBackupImportPanel({
  controller,
  botId,
  onReload,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly onReload?: () => Promise<void>;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const [outputDir, setOutputDir] = useState("");
  const [backupDir, setBackupDir] = useState("");
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [confirmingRestore, setConfirmingRestore] = useState(false);
  const [sourceDir, setSourceDir] = useState("");
  const [importBotId, setImportBotId] = useState<BotId | null>(null);
  const [deselected, setDeselected] = useState<ReadonlyArray<string>>([]);
  const [templateName, setTemplateName] = useState("");
  const [templateDescription, setTemplateDescription] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [templateBusy, setTemplateBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bot =
    controller.selectedBot?.botId === botId
      ? controller.selectedBot
      : (controller.botRecords.find((entry) => entry.botId === botId) ?? null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the owner's personal templates when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadCustomTemplates();
  }, []);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    setError(null);
    await action();
    setBusy(null);
  };
  const createBackup = () => {
    if (outputDir.trim().length === 0) return;
    void run("backup", async () => {
      const result = await useBotsStore.getState().createBackup(outputDir.trim());
      if (!result.ok) setError(result.error.message);
    });
  };
  const trimmedBackupDir = backupDir.trim();
  const verificationMatchesPath =
    controller.backupVerification !== null &&
    controller.backupVerification.backupDir === trimmedBackupDir;
  const verifyBackup = () => {
    if (trimmedBackupDir.length === 0) return;
    setRestoreConfirmed(false);
    setConfirmingRestore(false);
    void run("verify", async () => {
      const result = await useBotsStore.getState().verifyBackup(trimmedBackupDir);
      if (!result.ok) setError(result.error.message);
    });
  };
  const restoreBackup = () => {
    if (trimmedBackupDir.length === 0 || !restoreConfirmed || !verificationMatchesPath) return;
    void run("restore", async () => {
      const result = await useBotsStore.getState().restoreBackup(trimmedBackupDir, true);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setConfirmingRestore(false);
      setRestoreConfirmed(false);
      if (onReload !== undefined) await onReload();
    });
  };
  const previewImport = () => {
    if (sourceDir.trim().length === 0) return;
    void run("plan", async () => {
      setDeselected([]);
      const result = await useBotsStore.getState().planImport(sourceDir.trim());
      if (!result.ok) setError(result.error.message);
    });
  };
  const plan = controller.importPlan;
  const selectedIds =
    plan === null
      ? []
      : plan.items.filter((item) => !deselected.includes(item.id)).map((item) => item.id);
  const applyImport = () => {
    if (plan === null || busy !== null || selectedIds.length === 0) return;
    void run("apply", async () => {
      const result = await useBotsStore.getState().applyImport({
        sourceDir: plan.sourceDir,
        botId: importBotId ?? botId,
        dryRun: false,
        selectedIds,
      });
      if (!result.ok) setError(result.error.message);
    });
  };
  const toggleImportItem = (id: string) => {
    setDeselected((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };
  const saveTemplate = async () => {
    if (templateBusy !== null || templateName.trim().length === 0) return;
    setTemplateBusy("save");
    setError(null);
    const environmentId = controller.environmentId;
    if (environmentId === null) {
      setTemplateBusy(null);
      setError(gt`Choose an environment before saving a template.`);
      return;
    }
    const definition = await buildBotCustomTemplateDefinition({
      invoker: makeDefaultBotRpcInvoker(environmentId),
      botId,
      bot,
      templates: controller.templates,
      automations: controller.automations,
      resolve,
      locale,
    });
    if (!definition.ok) {
      setTemplateBusy(null);
      setError(definition.message);
      return;
    }
    const result = await useBotsStore.getState().saveCustomTemplate({
      name: templateName.trim(),
      description: templateDescription.trim().length === 0 ? null : templateDescription.trim(),
      category: "personal",
      mascot: bot?.mascot ?? null,
      template: definition.template,
    });
    setTemplateBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setTemplateName("");
    setTemplateDescription("");
  };
  const deleteTemplate = async (templateId: string) => {
    if (templateBusy !== null) return;
    const confirmed = await confirmAction(gt`Delete this personal template?`);
    if (!confirmed) return;
    setTemplateBusy(`delete:${templateId}`);
    setError(null);
    const result = await useBotsStore.getState().deleteCustomTemplate(templateId);
    setTemplateBusy(null);
    if (!result.ok) setError(result.error.message);
  };

  const importBotItems = controller.shell.bots.map((entry) => ({
    value: entry.id,
    label: entry.name,
  }));

  return (
    <div className="flex flex-col gap-2" data-testid="bot-backup-panel">
      {error !== null ? (
        <p className="px-2.5 text-destructive text-xs" data-testid="bot-backup-error">
          {error}
        </p>
      ) : null}
      <BotPanelSection title={gt`Backup & verify`} className="flex flex-col gap-2 px-2.5 pb-2">
        <div className="grid gap-2 sm:grid-cols-2">
          {field(outputDir, setOutputDir, {
            d: busy !== null,
            p: gt`Backup output directory`,
            t: "bot-backup-output-dir",
          })}
          {field(
            backupDir,
            (value) => {
              setBackupDir(value);
              setRestoreConfirmed(false);
              setConfirmingRestore(false);
            },
            {
              d: busy !== null,
              p: gt`Backup directory to verify`,
              t: "bot-backup-dir",
            },
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {btn(gt`Create backup`, createBackup, {
            v: "default",
            t: "bot-backup-create",
            d: busy !== null || outputDir.trim().length === 0,
          })}
          {btn(gt`Verify backup`, verifyBackup, {
            t: "bot-backup-verify",
            d: busy !== null || backupDir.trim().length === 0,
          })}
        </div>
        {controller.backupManifest !== null ? (
          <p
            className="text-muted-foreground text-xs"
            data-testid="bot-backup-manifest"
          >{gt`Backup created.`}</p>
        ) : null}
        {controller.backupVerification !== null ? (
          <p
            className="break-all text-muted-foreground text-xs"
            data-testid="bot-backup-verification"
          >
            {verificationMatchesPath
              ? gt`Backup verified. Path: ${{ path: controller.backupVerification.backupDir }} · manifest ${{ digest: controller.backupVerification.manifest.manifestDigest }}`
              : gt`A backup was verified at another path. Verify this exact path before restoring.`}
          </p>
        ) : null}
      </BotPanelSection>

      <details
        className="group border-border/65 border-t px-2 pt-2 pb-2.5"
        data-testid="bot-backup-restore-disclosure"
      >
        <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 px-2.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1 font-medium text-2xs">{gt`Restore from backup`}</span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="flex flex-col gap-2 px-2.5 pt-1 pb-2">
          <p className="text-muted-foreground text-2xs" data-testid="bot-backup-restore-notice">
            {gt`Pauses background work, saves a rollback copy, and holds restored outbound actions for review.`}
          </p>
          <label className="flex cursor-pointer items-start gap-2 text-xs">
            <Checkbox
              checked={restoreConfirmed}
              data-testid="bot-backup-restore-ack"
              disabled={busy !== null || !verificationMatchesPath}
              onCheckedChange={(checked) => {
                setRestoreConfirmed(checked);
                if (!checked) setConfirmingRestore(false);
              }}
            />
            <span>{gt`I understand this replaces live Bot data with the verified backup.`}</span>
          </label>
          {!verificationMatchesPath ? (
            <p className="text-muted-foreground text-2xs" data-testid="bot-backup-verify-first">
              {gt`Verify path first`}
            </p>
          ) : null}
          <div className="self-start">
            {btn(gt`Restore backup`, () => setConfirmingRestore(true), {
              v: "ghost-destructive",
              t: "bot-backup-restore-open",
              d:
                busy !== null ||
                trimmedBackupDir.length === 0 ||
                !restoreConfirmed ||
                !verificationMatchesPath,
            })}
          </div>
          {confirmingRestore && verificationMatchesPath ? (
            <div
              className="flex flex-col gap-2 border-destructive/40 border-l-2 pl-2.5"
              data-testid="bot-backup-restore-confirm"
            >
              <p className="font-medium text-xs">{gt`Confirm restore from this exact path?`}</p>
              <p className="break-all font-mono text-2xs" data-testid="bot-backup-restore-path">
                {trimmedBackupDir}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {btn(gt`Confirm restore`, restoreBackup, {
                  v: "destructive",
                  t: "bot-backup-restore-confirm-button",
                  d: busy !== null,
                })}
                {btn(gt`Cancel`, () => setConfirmingRestore(false), {
                  v: "ghost-muted",
                  t: "bot-backup-restore-cancel",
                  d: busy !== null,
                })}
              </div>
            </div>
          ) : null}
          {controller.backupRestoreResult !== null ? (
            <p
              className="text-muted-foreground text-xs"
              data-testid="bot-backup-restore-result"
            >{gt`Backup restored.`}</p>
          ) : null}
        </div>
      </details>

      <details
        className="group border-border/65 border-t px-2 pt-2 pb-2.5"
        data-testid="bot-backup-import-disclosure"
      >
        <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 px-2.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1 font-medium text-2xs">{gt`Selective import`}</span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="flex flex-col gap-2 px-2.5 pt-1 pb-2">
          <div className="flex flex-wrap gap-2">
            {field(sourceDir, setSourceDir, {
              d: busy !== null,
              p: gt`Import source directory`,
              c: "min-w-48 flex-1",
            })}
            {btn(gt`Preview import plan`, previewImport, {
              d: busy !== null || sourceDir.trim().length === 0,
            })}
          </div>
          {plan === null ? null : (
            <div className="flex flex-col gap-2 text-xs" data-testid="bot-import-plan">
              <span className="font-medium">
                {gt`${{ count: plan.items.length }} items · ${{ excluded: plan.excluded.length }} excluded`}
              </span>
              <BotPanelList>
                {plan.items.map((item) => (
                  <label
                    key={item.id}
                    data-slot="settings-row"
                    className="flex cursor-pointer items-start gap-2 px-2 py-1.5"
                    data-testid={`bot-import-item-${item.id}`}
                  >
                    <Checkbox
                      checked={!deselected.includes(item.id)}
                      disabled={busy !== null}
                      onCheckedChange={() => toggleImportItem(item.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{item.sourcePath}</span>
                      <span className="block truncate text-muted-foreground text-2xs">
                        {gt`${{ kind: item.kind }} · ${{ bytes: item.bytes }} bytes · sha256:${{ sha: item.sha256 }}`}
                      </span>
                    </span>
                  </label>
                ))}
              </BotPanelList>
              {plan.excluded.slice(0, 6).map((item) => (
                <span key={item.path} className="truncate text-muted-foreground">
                  {gt`Excluded`}: {item.path} · {item.reason}
                </span>
              ))}
              {plan.warnings.map((warning) => (
                <span key={warning} className="text-warning-foreground">
                  {warning}
                </span>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {importBotItems.length === 0
              ? null
              : picker(
                  importBotItems,
                  importBotId ?? botId,
                  (next) => setImportBotId(next as BotId),
                  { t: "bot-import-target" },
                )}
            {btn(
              gt`Apply import (${selectedIds.length}/${plan === null ? 0 : plan.items.length})`,
              applyImport,
              {
                d:
                  busy !== null ||
                  plan === null ||
                  plan.sourceDir !== sourceDir.trim() ||
                  selectedIds.length === 0,
              },
            )}
          </div>
          {controller.importApplyResult !== null ? (
            <p className="text-muted-foreground text-xs" data-testid="bot-import-applied">
              {gt`Applied ${{ applied: controller.importApplyResult.applied.length }} · skipped ${{ skipped: controller.importApplyResult.skipped.length }}`}
            </p>
          ) : null}
        </div>
      </details>

      <BotPanelSection
        title={gt`Personal templates`}
        actions={
          <BotStatusDotText tone="muted">{controller.customTemplates.length}</BotStatusDotText>
        }
        className="flex flex-col gap-2 px-2.5 pb-2"
      >
        <div className="grid gap-2 sm:grid-cols-2">
          {field(templateName, setTemplateName, {
            d: templateBusy !== null,
            p: gt`Template name`,
          })}
          {field(templateDescription, setTemplateDescription, {
            d: templateBusy !== null,
            p: gt`One-line description`,
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {btn(gt`Save current Bot as personal template`, () => void saveTemplate(), {
            t: "bot-template-save",
            d: templateBusy !== null || templateName.trim().length === 0,
          })}
        </div>
        {controller.customTemplates.length === 0 ? (
          <p className="px-2.5 text-muted-foreground text-xs" data-testid="bot-template-empty">
            {gt`No templates`}
          </p>
        ) : (
          <BotPanelList>
            {controller.customTemplates.map((template) => (
              <li
                key={template.templateId}
                data-testid={`bot-custom-template-${template.templateId}`}
                data-slot="settings-row"
                className="flex flex-wrap items-center gap-2 px-2 py-2 text-xs"
              >
                <span className="min-w-0 flex-1 truncate font-medium">
                  {template.name} · {template.description ?? template.category ?? ""}
                </span>
                {btn(gt`Delete`, () => void deleteTemplate(template.templateId), {
                  t: `bot-custom-template-delete-${template.templateId}`,
                  v: "ghost-destructive",
                  d: templateBusy !== null,
                })}
              </li>
            ))}
          </BotPanelList>
        )}
      </BotPanelSection>
    </div>
  );
}

export const BackupImportPanel = BotBackupImportPanel;
