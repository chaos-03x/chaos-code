import type { BotTemplateCategory, BotTemplateSummary } from "@t3tools/contracts/bots";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_MATERIALS,
  BOT_MASCOT_SHAPES,
  BOT_MASCOT_STAR_C_TOKEN,
  filterTemplatesByCategoryAndQuery,
  isBrandStarCMascot,
  parseBotMascot,
  serializeBotMascot,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
} from "@t3tools/client-runtime/bots";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  FolderIcon,
  PlugIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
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

type CreateMode = "blank" | "templates" | "configure";
type TemplateKind = "builtin" | "custom";

const TEMPLATE_CATEGORIES: ReadonlyArray<BotTemplateCategory> = [
  "coding",
  "releases",
  "support",
  "planning",
  "ops",
  "personal",
];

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

function templateMatchesQuery(template: BotCustomTemplateView, query: string): boolean {
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return true;
  const haystack = [template.name, template.description ?? "", template.category ?? ""]
    .join(" ")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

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
  const [mode, setMode] = useState<CreateMode>("blank");
  const [requestId, setRequestId] = useState(() => randomUUID());
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedTemplateKind, setSelectedTemplateKind] = useState<TemplateKind | null>(null);
  const [previewTemplateId, setPreviewTemplateId] = useState<string | null>(null);
  const [previewTemplateKind, setPreviewTemplateKind] = useState<TemplateKind | null>(null);
  const [templateQuery, setTemplateQuery] = useState("");
  const [templateCategory, setTemplateCategory] = useState<BotTemplateCategory | "all">("all");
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
      setMode("blank");
      setRequestId(randomUUID());
      setSelectedTemplateId(null);
      setSelectedTemplateKind(null);
      setPreviewTemplateId(null);
      setPreviewTemplateKind(null);
      setTemplateQuery("");
      setTemplateCategory("all");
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
  const previewBuiltinTemplate =
    previewTemplateKind === "builtin" && previewTemplateId !== null
      ? (templates.find((template) => template.id === previewTemplateId) ?? null)
      : null;
  const previewCustomTemplate =
    previewTemplateKind === "custom" && previewTemplateId !== null
      ? (customTemplates.find((template) => template.templateId === previewTemplateId) ?? null)
      : null;
  const selectedTemplateName =
    selectedBuiltinTemplate?.name ?? selectedCustomTemplate?.name ?? null;
  const selectedTemplateLine =
    selectedBuiltinTemplate?.line ?? selectedCustomTemplate?.description ?? null;
  const filteredBuiltinTemplates = filterTemplatesByCategoryAndQuery(
    templates,
    templateCategory,
    templateQuery,
  );
  const filteredCustomTemplates = customTemplates.filter(
    (template) =>
      (templateCategory === "all" || template.category === templateCategory) &&
      templateMatchesQuery(template, templateQuery),
  );
  const busy = submitting || disabled;
  const canSubmit =
    !busy &&
    (mode === "blank"
      ? name.trim().length > 0
      : mode === "configure" && (selectedTemplateId !== null || name.trim().length > 0));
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

  const prefillFromBuiltin = (template: BotTemplateSummary) => {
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

  const prefillFromCustom = (template: BotCustomTemplateView) => {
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

  const choosePreviewTemplate = () => {
    if (previewTemplateKind === "builtin" && previewBuiltinTemplate !== null) {
      setSelectedTemplateId(previewBuiltinTemplate.id);
      setSelectedTemplateKind("builtin");
      prefillFromBuiltin(previewBuiltinTemplate);
      setMode("configure");
      return;
    }
    if (previewTemplateKind === "custom" && previewCustomTemplate !== null) {
      setSelectedTemplateId(previewCustomTemplate.templateId);
      setSelectedTemplateKind("custom");
      prefillFromCustom(previewCustomTemplate);
      setMode("configure");
    }
  };

  const chooseBlankMode = () => {
    setMode("blank");
    setSelectedTemplateId(null);
    setSelectedTemplateKind(null);
    setPreviewTemplateId(null);
    setPreviewTemplateKind(null);
    setSubmitError(null);
  };

  const chooseTemplatesMode = () => {
    setMode("templates");
    setSubmitError(null);
  };

  const backToTemplates = () => {
    setMode("templates");
    setSubmitError(null);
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
    if (!canSubmit || mode === "templates") return;
    setSubmitError(null);
    const trimmedMascot = mascot.trim();
    const detectedTimeZone = detectTimeZone();
    const result = await onSubmit({
      name: name.trim().length === 0 ? null : name.trim(),
      templateId: mode === "configure" ? selectedTemplateId : null,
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

  const configureForm = (
    <div className="flex flex-col gap-4 pb-4">
      {shownError !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-create-error">
          <AlertDescription>{shownError}</AlertDescription>
        </Alert>
      ) : null}
      {mode === "configure" && selectedTemplateName !== null ? (
        <div
          data-testid="bot-create-selected-template"
          className="flex items-center gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-2.5"
        >
          <BotMascot
            botId={selectedTemplateId ?? selectedTemplateName}
            mascot={selectedBuiltinTemplate?.mascot ?? selectedCustomTemplate?.mascot ?? null}
            state="idle"
            size={28}
            className="shrink-0"
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium text-xs">{selectedTemplateName}</span>
            {selectedTemplateLine !== null ? (
              <span className="truncate text-muted-foreground text-2xs">
                {selectedTemplateLine}
              </span>
            ) : null}
          </div>
          <Badge size="sm" variant="secondary">
            {gt`Template`}
          </Badge>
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
          <label htmlFor="bot-create-name" className="text-muted-foreground text-xs font-medium">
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
          <div role="group" aria-label={gt`Official mascot`} className="flex flex-wrap gap-1.5">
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
              const label = botMascotGlazeLabel(gt, glaze.id);
              return (
                <button
                  key={glaze.id}
                  type="button"
                  aria-pressed={selected}
                  aria-label={label}
                  data-testid={`bot-create-mascot-glaze-${glaze.id}`}
                  onClick={() => chooseGlaze(glaze.id)}
                  className={cn(
                    "flex size-7 cursor-pointer items-center justify-center rounded-full border-2 outline-none transition-[border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    selected
                      ? "border-foreground ring-2 ring-foreground/25 ring-inset"
                      : "border-black/10 hover:border-foreground/40 dark:border-white/15",
                  )}
                  style={{ backgroundColor: glaze.hex }}
                >
                  {selected ? (
                    <CheckIcon
                      aria-hidden
                      className="size-3.5"
                      strokeWidth={2.5}
                      style={{ color: glaze.eye }}
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label htmlFor="bot-create-purpose" className="text-muted-foreground text-xs font-medium">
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
                    const project = projects.find((candidate) => candidate.projectId === projectId);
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
                Leave empty to work across all projects. Bound projects get priority context and set
                the default working folder.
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
  );

  const previewSection = (() => {
    if (previewBuiltinTemplate !== null) {
      const template = previewBuiltinTemplate;
      const schedules = template.schedules ?? [];
      return (
        <div className="flex flex-col gap-3" data-testid="bot-template-preview">
          <div className="flex items-start gap-2.5">
            <BotMascot
              botId={template.id}
              mascot={template.mascot}
              state="greeting"
              size={44}
              className="shrink-0"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="truncate font-semibold text-sm">{template.name}</h3>
                <Badge size="sm" variant="secondary">
                  {categoryLabel(gt, template.category)}
                </Badge>
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed">{template.line}</p>
            </div>
          </div>
          {template.firstChat !== undefined && template.firstChat.trim().length > 0 ? (
            <div className="flex flex-col gap-1" data-testid="bot-template-first-chat">
              <span className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
                {gt`First chat`}
              </span>
              <p className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2 text-xs leading-relaxed">
                {template.firstChat}
              </p>
            </div>
          ) : null}
          {template.needsSetup !== undefined && template.needsSetup.trim().length > 0 ? (
            <Alert variant="warning" size="compact" data-testid="bot-template-needs-setup">
              <AlertDescription>
                {gt`Setup needed:`} {template.needsSetup}
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-col gap-1" data-testid="bot-template-skills">
            <span className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
              {gt`Skills`}
            </span>
            {template.skills.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {template.skills.map((skill) => (
                  <Badge key={skill} size="sm" variant="outline">
                    {skill}
                  </Badge>
                ))}
              </div>
            ) : (
              <span className="text-muted-foreground text-2xs">{gt`No extra skills.`}</span>
            )}
          </div>
          <div className="flex flex-col gap-1" data-testid="bot-template-schedules">
            <span className="flex items-center gap-1 font-medium text-2xs text-muted-foreground uppercase tracking-wide">
              <ClockIcon aria-hidden className="size-3" />
              {gt`Paused schedules`}
            </span>
            {schedules.length > 0 ? (
              <ul className="flex flex-col gap-1">
                {schedules.map((schedule) => (
                  <li
                    key={`${schedule.when}:${schedule.what}`}
                    className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-medium">{schedule.what}</span>
                    <span className="truncate text-muted-foreground text-2xs">{schedule.when}</span>
                  </li>
                ))}
              </ul>
            ) : template.scheduleCount > 0 ? (
              <span className="text-muted-foreground text-2xs">
                {gt`${{ count: template.scheduleCount }} paused schedules (preview unavailable on this server)`}
              </span>
            ) : (
              <span className="text-muted-foreground text-2xs">{gt`No schedules.`}</span>
            )}
          </div>
          <div className="flex flex-col gap-1" data-testid="bot-template-integrations">
            <span className="flex items-center gap-1 font-medium text-2xs text-muted-foreground uppercase tracking-wide">
              <PlugIcon aria-hidden className="size-3" />
              {gt`Integrations`}
            </span>
            {template.connectors.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {template.connectors.map((connector) => (
                  <Badge key={connector} size="sm" variant="outline">
                    {connector}
                  </Badge>
                ))}
              </div>
            ) : (
              <span className="text-muted-foreground text-2xs">{gt`No integrations needed.`}</span>
            )}
          </div>
          <Button
            type="button"
            size="sm"
            variant="default"
            className="w-fit"
            data-testid="bot-create-use-template"
            onClick={choosePreviewTemplate}
          >
            <T>Use template</T>
          </Button>
        </div>
      );
    }
    if (previewCustomTemplate !== null) {
      const template = previewCustomTemplate;
      return (
        <div className="flex flex-col gap-3" data-testid="bot-template-preview">
          <div className="flex items-start gap-2.5">
            <BotMascot
              botId={template.templateId}
              mascot={template.mascot ?? null}
              state="greeting"
              size={44}
              className="shrink-0"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="truncate font-semibold text-sm">{template.name}</h3>
                <Badge size="sm" variant="secondary">
                  {gt`Personal`}
                </Badge>
              </div>
              {template.description ? (
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {template.description}
                </p>
              ) : null}
            </div>
          </div>
          <p className="text-muted-foreground text-2xs">
            {gt`Uses this Bot's saved SOUL, memory, skills and paused schedules. Review it after creating.`}
          </p>
          <Button
            type="button"
            size="sm"
            variant="default"
            className="w-fit"
            data-testid="bot-create-use-template"
            onClick={choosePreviewTemplate}
          >
            <T>Use template</T>
          </Button>
        </div>
      );
    }
    return (
      <div
        data-testid="bot-template-preview-empty"
        className="flex h-full min-h-36 items-center justify-center rounded-lg border border-border/70 border-dashed px-4 text-center text-muted-foreground text-xs"
      >
        {gt`Select a template to preview its skills, paused schedules and integrations.`}
      </div>
    );
  })();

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
            <div className="flex items-center gap-2.5">
              <ChaosBrandMascot size={28} className="shrink-0" />
              <DialogTitle>
                <T>Create a Bot</T>
              </DialogTitle>
            </div>
            <DialogDescription>
              <T>Start blank or preview a template before you use it.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4 pb-4">
              <div
                role="tablist"
                aria-label={gt`Create mode`}
                className="flex gap-0.5 border-border border-b"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "blank"}
                  data-testid="bot-create-mode-blank"
                  onClick={chooseBlankMode}
                  className={cn(
                    "-mb-px inline-flex h-8 cursor-pointer items-center border-b-2 px-2.5 font-medium text-xs transition-colors",
                    mode === "blank"
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <T>Blank Bot</T>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode !== "blank"}
                  data-testid="bot-create-mode-templates"
                  onClick={chooseTemplatesMode}
                  className={cn(
                    "-mb-px inline-flex h-8 cursor-pointer items-center border-b-2 px-2.5 font-medium text-xs transition-colors",
                    mode !== "blank"
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <T>Templates</T>
                </button>
              </div>

              {mode === "blank" ? configureForm : null}

              {mode === "configure" ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      data-testid="bot-create-back-templates"
                      disabled={busy}
                      onClick={backToTemplates}
                    >
                      <ArrowLeftIcon />
                      <T>Templates</T>
                    </Button>
                    <span className="text-muted-foreground text-2xs">
                      {gt`Configure your Bot before creating it.`}
                    </span>
                  </div>
                  {configureForm}
                </>
              ) : null}

              {mode === "templates" ? (
                <>
                  {shownError !== null ? (
                    <Alert variant="error" size="compact" data-testid="bot-create-error">
                      <AlertDescription>{shownError}</AlertDescription>
                    </Alert>
                  ) : null}
                  <div className="flex items-center gap-2">
                    <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <Input
                      size="compact"
                      value={templateQuery}
                      onChange={(event) => setTemplateQuery(event.currentTarget.value)}
                      placeholder={gt`Search templates`}
                      aria-label={gt`Search templates`}
                      data-testid="bot-create-template-search"
                      className="min-w-0 flex-1"
                    />
                  </div>
                  <div
                    role="group"
                    aria-label={gt`Template categories`}
                    className="flex flex-wrap gap-1"
                  >
                    <button
                      type="button"
                      aria-pressed={templateCategory === "all"}
                      data-testid="bot-create-template-category-all"
                      onClick={() => setTemplateCategory("all")}
                      className={cn(
                        "h-6 cursor-pointer rounded-md border px-2 text-2xs transition-colors",
                        templateCategory === "all"
                          ? "border-foreground/30 bg-foreground/[0.08] font-medium text-foreground"
                          : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <T>All</T>
                    </button>
                    {TEMPLATE_CATEGORIES.map((category) => (
                      <button
                        key={category}
                        type="button"
                        aria-pressed={templateCategory === category}
                        data-testid={`bot-create-template-category-${category}`}
                        onClick={() => setTemplateCategory(category)}
                        className={cn(
                          "h-6 cursor-pointer rounded-md border px-2 text-2xs transition-colors",
                          templateCategory === category
                            ? "border-foreground/30 bg-foreground/[0.08] font-medium text-foreground"
                            : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        {categoryLabel(gt, category)}
                      </button>
                    ))}
                  </div>
                  <div className="grid min-h-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
                    <div className="flex max-h-72 min-h-0 flex-col gap-1 overflow-y-auto pr-1">
                      {filteredBuiltinTemplates.length === 0 &&
                      filteredCustomTemplates.length === 0 ? (
                        <p className="px-1 py-3 text-muted-foreground text-xs">
                          {gt`No templates match your search.`}
                        </p>
                      ) : null}
                      {filteredBuiltinTemplates.map((template) => {
                        const previewing =
                          previewTemplateKind === "builtin" && previewTemplateId === template.id;
                        return (
                          <button
                            key={template.id}
                            type="button"
                            aria-pressed={previewing}
                            data-testid={`bot-create-template-${template.id}`}
                            aria-label={gt`${{ name: template.name }} · ${{ category: categoryLabel(gt, template.category) }}`}
                            onClick={() => {
                              setPreviewTemplateKind("builtin");
                              setPreviewTemplateId(template.id);
                            }}
                            className={cn(
                              "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-xs transition-colors",
                              previewing
                                ? "border-foreground/30 bg-foreground/[0.08]"
                                : "border-transparent hover:bg-accent",
                            )}
                          >
                            <BotMascot
                              botId={template.id}
                              mascot={template.mascot}
                              state={previewing ? "greeting" : "idle"}
                              size={24}
                              className="pointer-events-none shrink-0"
                            />
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate font-medium">{template.name}</span>
                              <span className="truncate text-muted-foreground text-2xs">
                                {template.line}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                      {filteredCustomTemplates.length > 0 ? (
                        <span className="px-2 pt-1 font-medium text-2xs text-muted-foreground">
                          <T>Personal templates</T>
                        </span>
                      ) : null}
                      {filteredCustomTemplates.map((template) => {
                        const previewing =
                          previewTemplateKind === "custom" &&
                          previewTemplateId === template.templateId;
                        return (
                          <button
                            key={template.templateId}
                            type="button"
                            aria-pressed={previewing}
                            data-testid={`bot-create-custom-template-${template.templateId}`}
                            onClick={() => {
                              setPreviewTemplateKind("custom");
                              setPreviewTemplateId(template.templateId);
                            }}
                            className={cn(
                              "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-xs transition-colors",
                              previewing
                                ? "border-foreground/30 bg-foreground/[0.08]"
                                : "border-transparent hover:bg-accent",
                            )}
                          >
                            <BotMascot
                              botId={template.templateId}
                              mascot={template.mascot ?? null}
                              state={previewing ? "greeting" : "idle"}
                              size={24}
                              className="pointer-events-none shrink-0"
                            />
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate font-medium">{template.name}</span>
                              {template.description ? (
                                <span className="truncate text-muted-foreground text-2xs">
                                  {template.description}
                                </span>
                              ) : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="min-h-0 rounded-xl border border-border/70 bg-card p-3">
                      {previewSection}
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            {mode === "configure" ? (
              <Button
                type="button"
                variant="ghost-muted"
                disabled={submitting}
                data-testid="bot-create-back-templates-footer"
                onClick={backToTemplates}
              >
                <ArrowLeftIcon />
                <T>Templates</T>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              <T>Cancel</T>
            </Button>
            {mode !== "templates" ? (
              <Button type="submit" disabled={!canSubmit} data-testid="bot-create-submit">
                {submitting ? <Spinner size="xs" /> : <BotIcon />}
                {submitting ? gt`Creating…` : gt`Create Bot`}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
