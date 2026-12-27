import type { BotTemplateCategory, BotTemplateSummary } from "@t3tools/contracts/bots";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_MATERIALS,
  BOT_MASCOT_SHAPES,
  BOT_MASCOT_STAR_C_TOKEN,
  isBrandStarCMascot,
  parseBotMascot,
  serializeBotMascot,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
} from "@t3tools/client-runtime/bots";
import { T, useGT } from "gt-react";
import { BotIcon, CheckIcon, ChevronDownIcon, FolderIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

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
import {
  BotMascot,
  botMascotGlazeLabel,
  botMascotMaterialLabel,
  botMascotShapeLabel,
} from "./BotMascot";
import { ChaosBrandMascot } from "./ChaosBrandMascot";
import type { BotCustomTemplateView, BotMachineOption } from "./useBotsController";

export interface BotCreateProjectOption {
  readonly projectId: ProjectId;
  readonly name: string;
  readonly environmentId?: EnvironmentId | undefined;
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
  readonly customTemplates?: ReadonlyArray<BotCustomTemplateView> | undefined;
  readonly onLoadCustomTemplates?: (() => void | Promise<void>) | undefined;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly defaultEnvironmentId?: EnvironmentId | null | undefined;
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
const TEMPLATE_CHIP_LIMIT = 6;

export function BotCreateDialog({
  open,
  templates,
  customTemplates = [],
  onLoadCustomTemplates,
  machines,
  defaultEnvironmentId = null,
  projects = [],
  modelOptions = [],
  submitting = false,
  disabled = false,
  error = null,
  onOpenChange,
  onSubmit,
}: BotCreateDialogProps) {
  const gt = useGT();
  const initialMachineSelection = (() => {
    if (machines.length < 2) return "";
    if (defaultEnvironmentId != null) {
      const preferred = machines.find(
        (machine) => String(machine.environmentId) === String(defaultEnvironmentId),
      );
      if (preferred !== undefined) return String(preferred.environmentId);
    }
    const connected = machines.find((machine) => machine.connected) ?? machines[0];
    return connected === undefined ? "" : String(connected.environmentId);
  })();
  const [wasOpen, setWasOpen] = useState(open);
  const [requestId, setRequestId] = useState(() => randomUUID());
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedTemplateKind, setSelectedTemplateKind] = useState<"builtin" | "custom" | null>(
    null,
  );
  const [showAllTemplates, setShowAllTemplates] = useState(false);
  const [mascot, setMascot] = useState("");
  const [mascotPickerOpen, setMascotPickerOpen] = useState(false);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [defaultMachine, setDefaultMachine] = useState(initialMachineSelection);
  const [modelValue, setModelValue] = useState("");
  const [projectIds, setProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setRequestId(randomUUID());
      setSelectedTemplateId(null);
      setSelectedTemplateKind(null);
      setShowAllTemplates(false);
      setMascot("");
      setMascotPickerOpen(false);
      setName("");
      setNameTouched(false);
      setPurpose("");
      setDefaultMachine(initialMachineSelection);
      setModelValue("");
      setProjectIds([]);
      setSubmitError(null);
    }
  }

  const loadCustomTemplatesEvent = useEffectEvent(() => {
    if (onLoadCustomTemplates === undefined) return;
    void onLoadCustomTemplates();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads personal templates through bots.templates.listCustom when the dialog opens
  useEffect(() => {
    if (!open) return;
    loadCustomTemplatesEvent();
  }, [open]);

  const selectedBuiltinTemplate =
    selectedTemplateKind === "builtin" && selectedTemplateId !== null
      ? (templates.find((template) => template.id === selectedTemplateId) ?? null)
      : null;
  const selectedCustomTemplate =
    selectedTemplateKind === "custom" && selectedTemplateId !== null
      ? (customTemplates.find((template) => template.templateId === selectedTemplateId) ?? null)
      : null;
  const selectedTemplateName =
    selectedBuiltinTemplate?.name ?? selectedCustomTemplate?.name ?? null;
  const selectedTemplateLine =
    selectedBuiltinTemplate?.line ?? selectedCustomTemplate?.description ?? null;
  const visibleTemplates = showAllTemplates ? templates : templates.slice(0, TEMPLATE_CHIP_LIMIT);
  // A template picked from the expanded list stays on screen when the list collapses again.
  const templateChips =
    selectedBuiltinTemplate !== null && !visibleTemplates.includes(selectedBuiltinTemplate)
      ? [...visibleTemplates, selectedBuiltinTemplate]
      : visibleTemplates;
  const canCollapseTemplates = templates.length > TEMPLATE_CHIP_LIMIT;
  const busy = submitting || disabled;
  const canSubmit = !busy && (selectedTemplateId !== null || name.trim().length > 0);
  const derivedAppearance = parseBotMascot(mascot, selectedTemplateId ?? "new-bot");
  const isBrandStarC = isBrandStarCMascot(derivedAppearance);
  const shapePickerKind = derivedAppearance.kind === "brand" ? "ceramic" : derivedAppearance.kind;
  const machineItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.connected ? machine.label : `${machine.label} (${gt`offline`})`,
  }));
  const selectedMachineId =
    machines.length >= 2
      ? defaultMachine.length > 0
        ? defaultMachine
        : initialMachineSelection
      : (machines[0]?.environmentId ?? null);
  const selectedMachine =
    machines.find((machine) => String(machine.environmentId) === String(defaultMachine)) ??
    (machines.length === 1 ? machines[0] : undefined);
  const visibleProjects = projects.filter((project) => {
    if (project.environmentId === undefined) return true;
    return (
      selectedMachineId !== null && String(project.environmentId) === String(selectedMachineId)
    );
  });
  const modelItems = [
    { value: "", label: gt`Default model` },
    ...modelOptions.map((option) => ({ value: option.value, label: option.label })),
  ];
  const selectedModelOption =
    modelValue.length === 0
      ? null
      : (modelOptions.find((option) => option.value === modelValue) ?? null);
  const shownError = submitError ?? error;

  const selectBlankTemplate = () => {
    setSelectedTemplateId(null);
    setSelectedTemplateKind(null);
  };

  const selectBuiltinTemplate = (template: BotTemplateSummary) => {
    setSelectedTemplateId(template.id);
    setSelectedTemplateKind("builtin");
    if (!nameTouched) setName(template.name);
    const templateMascot = template.mascot.trim();
    if (
      mascot.trim().length === 0 &&
      (templateMascot.startsWith("ceramic:") ||
        templateMascot.startsWith("plush:") ||
        templateMascot.toLowerCase() === BOT_MASCOT_STAR_C_TOKEN)
    ) {
      setMascot(templateMascot);
    }
  };

  const selectCustomTemplate = (template: BotCustomTemplateView) => {
    setSelectedTemplateId(template.templateId);
    setSelectedTemplateKind("custom");
    if (!nameTouched) setName(template.name);
    const templateMascot = template.mascot?.trim() ?? "";
    if (
      mascot.trim().length === 0 &&
      (templateMascot.startsWith("ceramic:") ||
        templateMascot.startsWith("plush:") ||
        templateMascot.toLowerCase() === BOT_MASCOT_STAR_C_TOKEN)
    ) {
      setMascot(templateMascot);
    }
  };

  const chooseMaterial = (material: BotMascotMaterial) => {
    setMascot(
      serializeBotMascot({
        kind: material,
        shape: derivedAppearance.shape,
        glaze: derivedAppearance.glaze,
      }),
    );
  };

  const chooseShape = (shape: BotMascotShapeId) => {
    setMascot(
      serializeBotMascot({
        kind: derivedAppearance.kind === "brand" ? "ceramic" : derivedAppearance.kind,
        shape,
        glaze: derivedAppearance.glaze,
      }),
    );
  };

  const chooseGlaze = (glaze: BotMascotGlazeId) => {
    setMascot(
      serializeBotMascot({
        kind: derivedAppearance.kind === "brand" ? "ceramic" : derivedAppearance.kind,
        shape: derivedAppearance.shape,
        glaze,
      }),
    );
  };

  const toggleProject = (projectId: ProjectId) => {
    setProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((candidate) => candidate !== projectId)
        : [...current, projectId],
    );
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitError(null);
    const trimmedMascot = mascot.trim();
    const detectedTimeZone = detectTimeZone();
    const result = await onSubmit({
      name: name.trim().length === 0 ? null : name.trim(),
      templateId: selectedTemplateId,
      purpose: purpose.trim(),
      mascot: trimmedMascot.length === 0 ? serializeBotMascot(derivedAppearance) : trimmedMascot,
      timeZone: detectedTimeZone.trim().length === 0 ? null : detectedTimeZone.trim(),
      defaultMachine: defaultMachine.trim().length === 0 ? null : defaultMachine.trim(),
      modelSelection: selectedModelOption?.selection ?? null,
      projectIds: projectIds.filter((projectId) =>
        visibleProjects.some((project) => project.projectId === projectId),
      ),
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
            <div className="flex items-center gap-2.5">
              <ChaosBrandMascot size={28} className="shrink-0" />
              <DialogTitle>
                <T>Create a Bot</T>
              </DialogTitle>
            </div>
            <DialogDescription>
              <T>Give it a name, a purpose, and a place to run.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4 pb-4">
              {shownError !== null ? (
                <Alert variant="error" size="compact" data-testid="bot-create-error">
                  <AlertDescription>{shownError}</AlertDescription>
                </Alert>
              ) : null}

              {templates.length > 0 || customTemplates.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <Label>
                    <T>Start from</T>
                  </Label>
                  {templates.length > 0 ? (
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
                        onClick={selectBlankTemplate}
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
                        const selected =
                          selectedTemplateKind === "builtin" && selectedTemplateId === template.id;
                        return (
                          <button
                            key={template.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-testid={`bot-create-template-${template.id}`}
                            aria-label={gt`${{ name: template.name }} · ${{ category: categoryLabel(gt, template.category) }}`}
                            onClick={() => selectBuiltinTemplate(template)}
                            className={cn(
                              "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                              selected
                                ? "border-foreground/30 bg-foreground/[0.08] font-medium text-foreground"
                                : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                            )}
                          >
                            <BotMascot
                              botId={template.id}
                              mascot={template.mascot}
                              state={selected ? "greeting" : "idle"}
                              size={20}
                              className="pointer-events-none shrink-0"
                            />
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
                  ) : null}
                  {customTemplates.length > 0 ? (
                    <div className="flex flex-col gap-1" data-testid="bot-create-custom-templates">
                      <span className="font-medium text-2xs text-muted-foreground">
                        <T>Personal templates</T>
                      </span>
                      <div
                        role="radiogroup"
                        aria-label={gt`Personal templates`}
                        className="flex flex-wrap gap-1.5"
                      >
                        {customTemplates.map((template) => {
                          const selected =
                            selectedTemplateKind === "custom" &&
                            selectedTemplateId === template.templateId;
                          return (
                            <button
                              key={template.templateId}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              data-testid={`bot-create-custom-template-${template.templateId}`}
                              onClick={() => selectCustomTemplate(template)}
                              className={cn(
                                "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                                selected
                                  ? "border-foreground/30 bg-foreground/[0.08] font-medium text-foreground"
                                  : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                              )}
                            >
                              <BotMascot
                                botId={template.templateId}
                                mascot={template.mascot}
                                state={selected ? "greeting" : "idle"}
                                size={20}
                                className="pointer-events-none shrink-0"
                              />
                              <span className="max-w-40 truncate">{template.name}</span>
                              {selected ? (
                                <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  {selectedTemplateLine !== null ? (
                    <p className="text-muted-foreground text-xs">{selectedTemplateLine}</p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex items-start gap-3">
                <button
                  type="button"
                  aria-label={gt`Change mascot`}
                  aria-expanded={mascotPickerOpen}
                  data-testid="bot-create-mascot-toggle"
                  onClick={() => setMascotPickerOpen((value) => !value)}
                  className="flex size-20 shrink-0 cursor-pointer items-center justify-center rounded-2xl border border-border/60 bg-muted/70 transition-colors hover:bg-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <BotMascot
                    appearance={derivedAppearance}
                    state={name.trim().length > 0 ? "greeting" : "idle"}
                    size={68}
                    allowPointerGaze
                    label={gt`New Bot mascot preview`}
                  />
                </button>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-1">
                  <label
                    htmlFor="bot-create-name"
                    className="text-muted-foreground text-xs font-medium"
                  >
                    <T>Name</T>
                  </label>
                  <Input
                    id="bot-create-name"
                    size="lg"
                    value={name}
                    disabled={busy}
                    onChange={(event) => {
                      setNameTouched(true);
                      setName(event.currentTarget.value);
                    }}
                    placeholder={selectedTemplateName ?? gt`e.g. Release helper`}
                    maxLength={64}
                  />
                  {!mascotPickerOpen ? (
                    <span className="text-muted-foreground text-2xs">
                      <T>Click the mascot to pick its material, shape and glaze.</T>
                    </span>
                  ) : null}
                </div>
              </div>

              {mascotPickerOpen ? (
                <div
                  data-testid="bot-create-mascot-picker"
                  className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-2"
                >
                  <div
                    role="group"
                    aria-label={gt`Official mascot`}
                    className="flex flex-wrap gap-1.5"
                  >
                    <button
                      type="button"
                      aria-pressed={isBrandStarC}
                      data-testid="bot-mascot-preset-star-c"
                      onClick={() => setMascot(BOT_MASCOT_STAR_C_TOKEN)}
                      className={cn(
                        "flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-xs transition-colors",
                        isBrandStarC
                          ? "border-foreground/40 bg-foreground/[0.08] font-medium text-foreground"
                          : "border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <ChaosBrandMascot size={22} className="shrink-0" />
                      <span>{gt`Chaos · Star-C`}</span>
                      {isBrandStarC ? (
                        <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />
                      ) : null}
                    </button>
                  </div>
                  <div
                    role="group"
                    aria-label={gt`Mascot material`}
                    className="inline-flex rounded-lg bg-muted/70 p-0.5"
                  >
                    {BOT_MASCOT_MATERIALS.map((material) => {
                      const selected = derivedAppearance.kind === material;
                      return (
                        <button
                          key={material}
                          type="button"
                          aria-pressed={selected}
                          data-testid={`bot-create-mascot-material-${material}`}
                          onClick={() => chooseMaterial(material)}
                          className={cn(
                            "h-7 cursor-pointer rounded-md px-2.5 text-xs transition-colors",
                            selected
                              ? "bg-background font-medium text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {botMascotMaterialLabel(gt, material)}
                        </button>
                      );
                    })}
                  </div>
                  <div role="group" aria-label={gt`Mascot shape`} className="flex flex-wrap gap-1">
                    {BOT_MASCOT_SHAPES.map((shape) => {
                      const selected = !isBrandStarC && derivedAppearance.shape === shape.id;
                      return (
                        <button
                          key={shape.id}
                          type="button"
                          aria-pressed={selected}
                          aria-label={botMascotShapeLabel(gt, shape.id)}
                          data-testid={`bot-create-mascot-shape-${shape.id}`}
                          onClick={() => chooseShape(shape.id)}
                          className={cn(
                            "flex size-9 cursor-pointer items-center justify-center rounded-lg border transition-colors",
                            selected
                              ? "border-foreground/40 bg-foreground/[0.08]"
                              : "border-transparent hover:bg-accent",
                          )}
                        >
                          <BotMascot
                            appearance={{
                              kind: shapePickerKind,
                              shape: shape.id,
                              glaze: derivedAppearance.glaze,
                            }}
                            size={28}
                          />
                        </button>
                      );
                    })}
                  </div>
                  <div
                    role="group"
                    aria-label={gt`Mascot glaze`}
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {BOT_MASCOT_GLAZES.map((glaze) => {
                      const selected = !isBrandStarC && derivedAppearance.glaze === glaze.id;
                      return (
                        <button
                          key={glaze.id}
                          type="button"
                          aria-pressed={selected}
                          aria-label={botMascotGlazeLabel(gt, glaze.id)}
                          data-testid={`bot-create-mascot-glaze-${glaze.id}`}
                          onClick={() => chooseGlaze(glaze.id)}
                          className={cn(
                            "flex size-6 cursor-pointer items-center justify-center rounded-full border-2 transition-transform hover:scale-110",
                            selected ? "border-foreground" : "border-transparent",
                          )}
                          style={{ backgroundColor: glaze.hex }}
                        >
                          <span
                            aria-hidden
                            className="block size-1.5 rounded-full"
                            style={{
                              backgroundColor: glaze.id === "obsidian" ? "#fbf9f5" : glaze.eye,
                            }}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="bot-create-purpose"
                  className="text-muted-foreground text-xs font-medium"
                >
                  <T>Purpose</T>
                </label>
                <Textarea
                  id="bot-create-purpose"
                  rows={3}
                  value={purpose}
                  disabled={busy}
                  aria-describedby="bot-create-purpose-help"
                  onChange={(event) => setPurpose(event.currentTarget.value)}
                  placeholder={gt`Describe what this Bot owns, watches, and reports.`}
                />
                <p id="bot-create-purpose-help" className="text-muted-foreground text-2xs">
                  <T>What is this bot responsible for? You can change it later.</T>
                </p>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="font-medium text-muted-foreground text-xs">
                  <T>Execution</T>
                </span>
                <div
                  data-testid="bot-create-execution-bar"
                  className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg border border-border/70 bg-muted/20 px-1.5 py-1 sm:flex-nowrap"
                >
                  {machines.length >= 2 ? (
                    <Select
                      items={machineItems}
                      value={defaultMachine.length === 0 ? null : defaultMachine}
                      onValueChange={(value) => {
                        const nextMachine = typeof value === "string" ? value : "";
                        setDefaultMachine(nextMachine);
                        setProjectIds((current) =>
                          current.filter((projectId) => {
                            const project = projects.find(
                              (candidate) => candidate.projectId === projectId,
                            );
                            return (
                              project === undefined ||
                              project.environmentId === undefined ||
                              String(project.environmentId) === String(nextMachine)
                            );
                          }),
                        );
                      }}
                    >
                      <SelectTrigger
                        id="bot-create-machine"
                        size="xs"
                        variant="ghost"
                        className="min-w-0 flex-1"
                        disabled={busy}
                        data-testid="bot-create-machine"
                        aria-label={gt`Machine`}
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
                  ) : null}
                  <Select
                    items={modelItems}
                    value={modelValue}
                    onValueChange={(value) => {
                      setModelValue(typeof value === "string" ? value : "");
                    }}
                  >
                    <SelectTrigger
                      id="bot-create-model"
                      size="xs"
                      variant="ghost"
                      className="min-w-0 flex-1"
                      disabled={busy}
                      data-testid="bot-create-model"
                      aria-label={gt`Agent & model`}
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
                <div className="mt-2 flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <Label>
                      <T>Focus projects (optional)</T>
                    </Label>
                    <p className="text-muted-foreground text-2xs">
                      <T>
                        Leave empty to work across all projects. Bound projects get priority context
                        and set the default working folder.
                      </T>
                    </p>
                    {visibleProjects.length > 0 ? (
                      <div
                        role="group"
                        aria-label={gt`Focus projects`}
                        data-testid="bot-create-projects"
                        className="flex flex-wrap gap-1.5"
                      >
                        {visibleProjects.map((project) => {
                          const checked = projectIds.includes(project.projectId);
                          return (
                            <button
                              key={String(project.projectId)}
                              type="button"
                              role="checkbox"
                              aria-checked={checked}
                              data-testid={`bot-create-project-${project.projectId}`}
                              onClick={() => toggleProject(project.projectId)}
                              className={cn(
                                "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                                checked
                                  ? "border-foreground/30 bg-foreground/[0.08] font-medium text-foreground"
                                  : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                              )}
                            >
                              {checked ? (
                                <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />
                              ) : (
                                <FolderIcon aria-hidden className="size-3 shrink-0" />
                              )}
                              <span className="max-w-40 truncate">{project.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-muted-foreground text-2xs">
                        <T>No projects available on this environment yet.</T>
                      </p>
                    )}
                  </div>
                </div>
              </details>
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
