import type { BotTemplateCategory, BotTemplateSummary } from "@t3tools/contracts";
import { filterTemplatesByCategoryAndQuery } from "@t3tools/client-runtime/bots";
import { T, useGT } from "gt-react";
import { BotIcon, CheckIcon, ClockIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import type { BotMachineOption } from "./useBotsController";

const CATEGORY_TABS: ReadonlyArray<BotTemplateCategory | "all"> = [
  "all",
  "coding",
  "releases",
  "support",
  "planning",
  "ops",
  "personal",
];

export interface BotCreateSubmitInput {
  readonly name: string | null;
  readonly templateId: string | null;
  readonly goal: string;
  readonly timeZone: string | null;
  readonly defaultMachine: string | null;
  readonly clientRequestId: string;
}

export interface BotCreateSubmitResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
}

export interface BotCreateDialogProps {
  readonly open: boolean;
  readonly templates: ReadonlyArray<BotTemplateSummary>;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly submitting?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (input: BotCreateSubmitInput) => Promise<BotCreateSubmitResult>;
}

function categoryLabel(gt: ReturnType<typeof useGT>, category: BotTemplateCategory): string {
  switch (category) {
    case "coding":
      return gt`Coding`;
    case "releases":
      return gt`Releases`;
    case "support":
      return gt`Support`;
    case "planning":
      return gt`Planning`;
    case "ops":
      return gt`Ops`;
    case "personal":
      return gt`Personal`;
  }
}

export function BotCreateDialog({
  open,
  templates,
  machines,
  submitting = false,
  disabled = false,
  error = null,
  onOpenChange,
  onSubmit,
}: BotCreateDialogProps) {
  const gt = useGT();
  const [wasOpen, setWasOpen] = useState(open);
  const [requestId, setRequestId] = useState(() => randomUUID());
  const [category, setCategory] = useState<BotTemplateCategory | "all">("all");
  const [templateQuery, setTemplateQuery] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [goal, setGoal] = useState("");
  const [timeZone, setTimeZone] = useState(() => {
    try {
      return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  });
  const [defaultMachine, setDefaultMachine] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setRequestId(randomUUID());
      setCategory("all");
      setTemplateQuery("");
      setSelectedTemplateId(null);
      setName("");
      setNameTouched(false);
      setGoal("");
      setDefaultMachine("");
      setSubmitError(null);
      try {
        setTimeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
      } catch {
        setTimeZone("UTC");
      }
    }
  }

  const selectedTemplate =
    selectedTemplateId === null
      ? null
      : (templates.find((template) => template.id === selectedTemplateId) ?? null);
  const filteredTemplates = filterTemplatesByCategoryAndQuery(templates, category, templateQuery);
  const busy = submitting || disabled;
  const canSubmit = !busy && (selectedTemplate !== null || name.trim().length > 0);
  const machineItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.connected ? machine.label : `${machine.label} (${gt`offline`})`,
  }));
  const selectedMachine = machines.find((machine) => machine.environmentId === defaultMachine);
  const shownError = submitError ?? error;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitError(null);
    const result = await onSubmit({
      name: name.trim().length === 0 ? null : name.trim(),
      templateId: selectedTemplate?.id ?? null,
      goal: goal.trim(),
      timeZone: timeZone.trim().length === 0 ? null : timeZone.trim(),
      defaultMachine: defaultMachine.trim().length === 0 ? null : defaultMachine.trim(),
      clientRequestId: requestId,
    });
    if (result.ok) {
      onOpenChange(false);
      return;
    }
    setSubmitError(result.error ?? gt`Could not create this bot.`);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && submitting) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-2xl" data-testid="bot-create-dialog">
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Create a Bot</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Start blank or from a built-in role template. Your Bot gets its own home chat and
                memory.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {shownError !== null ? (
              <Alert variant="error" size="compact" data-testid="bot-create-error">
                <AlertDescription>{shownError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label>
                  <T>Start from</T>
                </Label>
                <span className="text-muted-foreground text-xs">
                  {templates.length > 0
                    ? gt`${{ count: templates.length }} templates`
                    : gt`No templates from server`}
                </span>
              </div>
              <div className="flex h-7 items-center gap-1.5 rounded-md border border-input bg-background px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset">
                <SearchIcon aria-hidden className="size-3.5 shrink-0" />
                <input
                  type="search"
                  value={templateQuery}
                  onChange={(event) => setTemplateQuery(event.currentTarget.value)}
                  placeholder={gt`Search templates by role, skill or connector`}
                  aria-label={gt`Search templates`}
                  className="h-6 min-w-0 flex-1 bg-transparent p-0 text-xs text-foreground outline-none placeholder:text-muted-foreground"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {CATEGORY_TABS.map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    aria-pressed={category === tab}
                    onClick={() => setCategory(tab)}
                    className={cn(
                      "rounded-md border px-2 py-1 text-xs transition-colors",
                      category === tab
                        ? "border-foreground/20 bg-foreground/[0.08] font-medium text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {tab === "all" ? <T>All</T> : categoryLabel(gt, tab)}
                  </button>
                ))}
              </div>
              <div
                role="listbox"
                aria-label={gt`Bot templates`}
                className="grid max-h-60 grid-cols-1 gap-2 overflow-y-auto rounded-lg border border-border p-2 sm:grid-cols-2"
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={selectedTemplateId === null}
                  onClick={() => setSelectedTemplateId(null)}
                  className={cn(
                    "flex min-w-0 flex-col gap-1 rounded-md border p-2 text-left transition-colors",
                    selectedTemplateId === null
                      ? "border-foreground/30 bg-foreground/[0.06]"
                      : "border-border hover:bg-accent/50",
                  )}
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <BotIcon aria-hidden className="size-4 shrink-0" />
                    <T>Blank Bot</T>
                  </span>
                  <span className="text-muted-foreground text-xs">
                    <T>A clean home with an empty soul and memory.</T>
                  </span>
                </button>
                {filteredTemplates.map((template) => {
                  const selected = selectedTemplateId === template.id;
                  return (
                    <button
                      key={template.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        setSelectedTemplateId(template.id);
                        if (!nameTouched) setName(template.name);
                      }}
                      className={cn(
                        "flex min-w-0 flex-col gap-1 rounded-md border p-2 text-left transition-colors",
                        selected
                          ? "border-foreground/30 bg-foreground/[0.06]"
                          : "border-border hover:bg-accent/50",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden
                          className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted text-xs font-semibold"
                        >
                          {template.mascot.slice(0, 2)}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {template.name}
                        </span>
                        {selected ? (
                          <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />
                        ) : null}
                      </span>
                      <span className="line-clamp-2 text-muted-foreground text-xs">
                        {template.line}
                      </span>
                      <span className="flex flex-wrap gap-1 text-3xs text-muted-foreground">
                        <span className="rounded-sm bg-muted px-1 py-0.5">
                          {categoryLabel(gt, template.category)}
                        </span>
                        {template.skills.length > 0 ? (
                          <span className="rounded-sm bg-muted px-1 py-0.5">
                            {gt`${{ count: template.skills.length }} skills`}
                          </span>
                        ) : null}
                        {template.connectors.length > 0 ? (
                          <span className="rounded-sm bg-muted px-1 py-0.5">
                            {gt`${{ count: template.connectors.length }} connectors`}
                          </span>
                        ) : null}
                        {template.scheduleCount > 0 ? (
                          <span className="rounded-sm bg-muted px-1 py-0.5">
                            {gt`${{ count: template.scheduleCount }} schedules`}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
                {filteredTemplates.length === 0 ? (
                  <p className="col-span-full px-1 py-4 text-center text-muted-foreground text-xs">
                    <T>No templates match this filter.</T>
                  </p>
                ) : null}
              </div>
              {selectedTemplate ? (
                <p className="text-muted-foreground text-xs">
                  <T>Selected:</T> {selectedTemplate.name}
                </p>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="bot-create-name">
                  <T>Name</T>
                </Label>
                <Input
                  id="bot-create-name"
                  value={name}
                  disabled={busy}
                  onChange={(event) => {
                    setNameTouched(true);
                    setName(event.currentTarget.value);
                  }}
                  placeholder={selectedTemplate ? selectedTemplate.name : gt`e.g. Release helper`}
                  maxLength={64}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="bot-create-timezone">
                  <T>Time zone</T>
                </Label>
                <Input
                  id="bot-create-timezone"
                  value={timeZone}
                  disabled={busy}
                  onChange={(event) => setTimeZone(event.currentTarget.value)}
                  placeholder="UTC"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="bot-create-goal">
                <T>Goal</T>
                <span className="font-normal text-muted-foreground text-xs">({gt`optional`})</span>
              </Label>
              <Textarea
                id="bot-create-goal"
                rows={3}
                value={goal}
                disabled={busy}
                onChange={(event) => setGoal(event.currentTarget.value)}
                placeholder={gt`What should this Bot watch, own, or help with?`}
              />
              <p className="text-muted-foreground text-xs">
                <T>
                  A non-empty goal also creates an initial inbox item in the new Bot's home chat.
                </T>
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="bot-create-machine">
                  <T>Default machine</T>
                </Label>
                <Select
                  items={machineItems}
                  value={defaultMachine.length === 0 ? null : defaultMachine}
                  onValueChange={(value) => {
                    setDefaultMachine(typeof value === "string" ? value : "");
                  }}
                >
                  <SelectTrigger id="bot-create-machine" className="w-full" disabled={busy}>
                    <EnvironmentMachineIcon
                      kind={selectedMachine?.machine ?? "server"}
                      className="size-3.5 shrink-0"
                    />
                    <SelectValue placeholder={gt`Server default`} />
                  </SelectTrigger>
                  <SelectPopup>
                    {machines.map((machine) => (
                      <SelectItem key={machine.environmentId} value={machine.environmentId}>
                        <EnvironmentMachineIcon kind={machine.machine} className="size-3.5" />
                        {machine.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="flex items-end">
                <p className="flex items-start gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2 text-muted-foreground text-xs">
                  <ClockIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    <T>
                      Sent with the goal as this Bot's first SOUL.md content, in the same request
                      that creates it. Automations schedule in this zone.
                    </T>
                  </span>
                </p>
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!canSubmit} data-testid="bot-create-submit">
              {submitting ? <Spinner size="xs" /> : <BotIcon />}
              {submitting ? gt`Creating…` : gt`Create Bot`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
