import type {
  BotTemplateCategory,
  BotTemplateSummary,
  ModelSelection,
  ProjectId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { BotIcon, CheckIcon, ChevronDownIcon } from "lucide-react";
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

export interface BotCreateProjectOption {
  readonly projectId: ProjectId;
  readonly name: string;
}

export interface BotCreateModelOption {
  readonly value: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

export interface BotCreateSubmitInput {
  readonly name: string | null;
  readonly templateId: string | null;
  readonly purpose: string;
  readonly mascot: string | null;
  readonly timeZone: string | null;
  readonly defaultMachine: string | null;
  readonly modelSelection: ModelSelection | null;
  readonly projectIds: ReadonlyArray<ProjectId>;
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
  readonly projects?: ReadonlyArray<BotCreateProjectOption>;
  readonly modelOptions?: ReadonlyArray<BotCreateModelOption>;
  readonly submitting?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (input: BotCreateSubmitInput) => Promise<BotCreateSubmitResult>;
}

function detectTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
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

/** Enough template chips to show the range without pushing Mascot, Name, and Purpose off screen. */
const TEMPLATE_CHIP_LIMIT = 10;

export function BotCreateDialog({
  open,
  templates,
  machines,
  projects = [],
  modelOptions = [],
  submitting = false,
  disabled = false,
  error = null,
  onOpenChange,
  onSubmit,
}: BotCreateDialogProps) {
  const gt = useGT();
  const [wasOpen, setWasOpen] = useState(open);
  const [requestId, setRequestId] = useState(() => randomUUID());
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [showAllTemplates, setShowAllTemplates] = useState(false);
  const [mascot, setMascot] = useState("");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [timeZone, setTimeZone] = useState(detectTimeZone);
  const [defaultMachine, setDefaultMachine] = useState("");
  const [modelValue, setModelValue] = useState("");
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setRequestId(randomUUID());
      setSelectedTemplateId(null);
      setShowAllTemplates(false);
      setMascot("");
      setName("");
      setNameTouched(false);
      setPurpose("");
      setDefaultMachine("");
      setModelValue("");
      setSelectedProjectIds([]);
      setSubmitError(null);
      setTimeZone(detectTimeZone());
    }
  }

  const selectedTemplate =
    selectedTemplateId === null
      ? null
      : (templates.find((template) => template.id === selectedTemplateId) ?? null);
  const visibleTemplates = showAllTemplates ? templates : templates.slice(0, TEMPLATE_CHIP_LIMIT);
  // A template picked from the expanded list stays on screen when the list collapses again.
  const templateChips =
    selectedTemplate !== null && !visibleTemplates.includes(selectedTemplate)
      ? [...visibleTemplates, selectedTemplate]
      : visibleTemplates;
  const canCollapseTemplates = templates.length > TEMPLATE_CHIP_LIMIT;
  const busy = submitting || disabled;
  const canSubmit = !busy && (selectedTemplate !== null || name.trim().length > 0);
  const machineItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.connected ? machine.label : `${machine.label} (${gt`offline`})`,
  }));
  const selectedMachine = machines.find((machine) => machine.environmentId === defaultMachine);
  const modelItems = [
    { value: "", label: gt`Default model` },
    ...modelOptions.map((option) => ({ value: option.value, label: option.label })),
  ];
  const selectedModelOption =
    modelValue.length === 0
      ? null
      : (modelOptions.find((option) => option.value === modelValue) ?? null);
  const shownError = submitError ?? error;

  const toggleProject = (projectId: ProjectId) => {
    setSelectedProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId],
    );
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitError(null);
    const result = await onSubmit({
      name: name.trim().length === 0 ? null : name.trim(),
      templateId: selectedTemplate?.id ?? null,
      purpose: purpose.trim(),
      mascot: mascot.trim().length === 0 ? null : mascot.trim(),
      timeZone: timeZone.trim().length === 0 ? null : timeZone.trim(),
      defaultMachine: defaultMachine.trim().length === 0 ? null : defaultMachine.trim(),
      modelSelection: selectedModelOption?.selection ?? null,
      projectIds: selectedProjectIds,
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
      <DialogPopup className="max-w-xl" data-testid="bot-create-dialog">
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
              <T>Give it a name, a purpose, and a place to run.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {shownError !== null ? (
              <Alert variant="error" size="compact" data-testid="bot-create-error">
                <AlertDescription>{shownError}</AlertDescription>
              </Alert>
            ) : null}

            {templates.length > 0 ? (
              <div className="flex flex-col gap-2">
                <Label>
                  <T>Start from</T>
                </Label>
                <div
                  role="radiogroup"
                  aria-label={gt`Bot templates`}
                  className="flex flex-wrap gap-1.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selectedTemplateId === null}
                    data-testid="bot-create-template-blank"
                    onClick={() => setSelectedTemplateId(null)}
                    className={cn(
                      "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                      selectedTemplateId === null
                        ? "border-foreground/30 bg-foreground/[0.08] font-medium text-foreground"
                        : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <BotIcon aria-hidden className="size-3 shrink-0" />
                    <T>Blank</T>
                  </button>
                  {templateChips.map((template) => {
                    const selected = selectedTemplateId === template.id;
                    return (
                      <button
                        key={template.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`bot-create-template-${template.id}`}
                        aria-label={gt`${{ name: template.name }} · ${{ category: categoryLabel(gt, template.category) }}`}
                        onClick={() => {
                          setSelectedTemplateId(template.id);
                          if (!nameTouched) setName(template.name);
                          if (mascot.trim().length === 0) setMascot(template.mascot);
                        }}
                        className={cn(
                          "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                          selected
                            ? "border-foreground/30 bg-foreground/[0.08] font-medium text-foreground"
                            : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        <span aria-hidden>{template.mascot.slice(0, 2)}</span>
                        <span className="max-w-40 truncate">{template.name}</span>
                        {selected ? (
                          <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />
                        ) : null}
                      </button>
                    );
                  })}
                  {canCollapseTemplates ? (
                    <button
                      type="button"
                      aria-expanded={showAllTemplates}
                      data-testid="bot-create-template-more"
                      onClick={() => setShowAllTemplates((value) => !value)}
                      className="flex items-center gap-1.5 rounded-full border border-dashed border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      {showAllTemplates ? <T>Show fewer</T> : <T>More templates</T>}
                      <ChevronDownIcon
                        aria-hidden
                        className={cn(
                          "size-3 shrink-0 transition-transform",
                          showAllTemplates && "rotate-180",
                        )}
                      />
                    </button>
                  ) : null}
                </div>
                {selectedTemplate ? (
                  <p className="text-muted-foreground text-xs">{selectedTemplate.line}</p>
                ) : null}
              </div>
            ) : null}

            <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-3">
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="bot-create-mascot">
                  <T>Mascot</T>
                </Label>
                <Input
                  id="bot-create-mascot"
                  value={mascot}
                  disabled={busy}
                  onChange={(event) => setMascot(event.currentTarget.value)}
                  placeholder="🦊"
                  maxLength={4}
                  aria-label={gt`Bot mascot`}
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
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
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="bot-create-purpose">
                <T>Purpose</T>
              </Label>
              <Textarea
                id="bot-create-purpose"
                rows={3}
                value={purpose}
                disabled={busy}
                aria-describedby="bot-create-purpose-help"
                onChange={(event) => setPurpose(event.currentTarget.value)}
                placeholder={gt`Describe what this Bot owns, watches, and reports.`}
              />
              <p id="bot-create-purpose-help" className="text-muted-foreground text-xs">
                <T>What is this bot responsible for? You can change it later.</T>
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <span className="font-medium text-sm">
                <T>Runs on</T>
              </span>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="bot-create-machine">
                    <T>Machine</T>
                  </Label>
                  <Select
                    items={machineItems}
                    value={defaultMachine.length === 0 ? null : defaultMachine}
                    onValueChange={(value) => {
                      setDefaultMachine(typeof value === "string" ? value : "");
                    }}
                  >
                    <SelectTrigger
                      id="bot-create-machine"
                      className="w-full"
                      disabled={busy}
                      data-testid="bot-create-machine"
                    >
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
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="bot-create-model">
                    <T>Agent & model</T>
                  </Label>
                  <Select
                    items={modelItems}
                    value={modelValue}
                    onValueChange={(value) => {
                      setModelValue(typeof value === "string" ? value : "");
                    }}
                  >
                    <SelectTrigger
                      id="bot-create-model"
                      className="w-full"
                      disabled={busy}
                      data-testid="bot-create-model"
                    >
                      <SelectValue placeholder={gt`Default model`} />
                    </SelectTrigger>
                    <SelectPopup>
                      {modelItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>
            </div>

            {projects.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <Label>
                  <T>Projects</T>
                  <span className="ml-1 font-normal text-muted-foreground text-xs">
                    ({gt`optional`})
                  </span>
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  {projects.map((project) => {
                    const selected = selectedProjectIds.includes(project.projectId);
                    return (
                      <button
                        key={project.projectId}
                        type="button"
                        aria-pressed={selected}
                        data-testid={`bot-create-project-${project.projectId}`}
                        disabled={busy}
                        onClick={() => toggleProject(project.projectId)}
                        className={cn(
                          "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                          selected
                            ? "border-foreground/30 bg-foreground/[0.08] font-medium text-foreground"
                            : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        {selected ? <CheckIcon aria-hidden className="size-3 shrink-0" /> : null}
                        <span className="max-w-48 truncate">{project.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <details
              className="group rounded-lg border border-border/70 px-3 py-2"
              data-testid="bot-create-advanced"
            >
              <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground text-xs [&::-webkit-details-marker]:hidden">
                <ChevronDownIcon
                  aria-hidden
                  className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
                />
                <T>Advanced</T>
              </summary>
              <div className="mt-2 flex flex-col gap-1.5">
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
            </details>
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
