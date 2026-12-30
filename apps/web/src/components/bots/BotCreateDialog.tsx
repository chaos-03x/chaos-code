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
  resolveBotTemplatePreview,
  serializeBotMascot,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
  type ResolvedBotTemplatePreview,
} from "@t3tools/client-runtime/bots";
import { T, useGT, useMessages } from "gt-react";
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
import { useEffect, useEffectEvent, useId, useState } from "react";

import { randomUUID } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty } from "../ui/empty";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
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
import {
  BotMascotChoiceButton,
  BotSegmentedChoice,
  BotUnderlineTabs,
  botUnderlineTabId,
  formatBotIntegrationLabel,
  type BotSegmentedChoiceOption,
} from "./botPanelPrimitives";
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
type CreateModeTab = "blank" | "templates";
type TemplateKind = "builtin" | "custom";
type TemplateCategoryFilter = BotTemplateCategory | "all";
type MascotModeChoice = "star-c" | BotMascotMaterial;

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
  const resolve = useMessages();
  const modePanelId = useId();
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
  const builtinTemplatePreviews = new Map<string, ResolvedBotTemplatePreview>();
  for (const template of templates) {
    builtinTemplatePreviews.set(
      template.id,
      resolveBotTemplatePreview(
        template.id,
        {
          name: template.name,
          line: template.line,
          firstChat: template.firstChat,
          needsSetup: template.needsSetup,
          skills: template.skills,
          schedules: template.schedules,
        },
        resolve,
      ),
    );
  }
  const selectedBuiltinPreview =
    selectedBuiltinTemplate === null
      ? null
      : (builtinTemplatePreviews.get(selectedBuiltinTemplate.id) ?? null);
  const previewBuiltinCopy =
    previewBuiltinTemplate === null
      ? null
      : (builtinTemplatePreviews.get(previewBuiltinTemplate.id) ?? null);
  const selectedTemplateName =
    selectedBuiltinPreview?.name ??
    selectedBuiltinTemplate?.name ??
    selectedCustomTemplate?.name ??
    null;
  const selectedTemplateLine =
    selectedBuiltinPreview?.line ??
    selectedBuiltinTemplate?.line ??
    selectedCustomTemplate?.description ??
    null;
  const localizedBuiltinTemplates = templates.map((template) => {
    const preview = builtinTemplatePreviews.get(template.id);
    return preview === undefined
      ? template
      : { ...template, name: preview.name, line: preview.line };
  });
  const filteredBuiltinTemplates = filterTemplatesByCategoryAndQuery(
    localizedBuiltinTemplates,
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
  const templateCategoryOptions: ReadonlyArray<BotSegmentedChoiceOption<TemplateCategoryFilter>> = [
    { value: "all", label: gt`All`, dataTestId: "bot-create-template-category-all" },
    ...TEMPLATE_CATEGORIES.map((category) => ({
      value: category,
      label: categoryLabel(gt, category),
      dataTestId: `bot-create-template-category-${category}`,
    })),
  ];
  const mascotChoice: MascotModeChoice = isBrandStarC
    ? "star-c"
    : derivedAppearance.kind === "plush"
      ? "plush"
      : "ceramic";
  const mascotChoiceOptions: ReadonlyArray<BotSegmentedChoiceOption<MascotModeChoice>> = [
    {
      value: "star-c",
      label: (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <ChaosBrandMascot size={18} className="shrink-0" />
          <span className="truncate">{gt`Chaos · Star-C`}</span>
          {isBrandStarC ? <CheckIcon aria-hidden className="size-3 shrink-0 text-success" /> : null}
        </span>
      ),
      dataTestId: "bot-mascot-preset-star-c",
    },
    ...BOT_MASCOT_MATERIALS.map((material) => ({
      value: material,
      label: botMascotMaterialLabel(gt, material),
      dataTestId: `bot-create-mascot-material-${material}`,
    })),
  ];

  const prefillFromBuiltin = (template: BotTemplateSummary, displayName: string) => {
    if (!nameTouched) setName(displayName);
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
      prefillFromBuiltin(
        previewBuiltinTemplate,
        previewBuiltinCopy?.name ?? previewBuiltinTemplate.name,
      );
      setMode("configure");
      setSubmitError(null);
      return;
    }
    if (previewTemplateKind === "custom" && previewCustomTemplate !== null) {
      setSelectedTemplateId(previewCustomTemplate.templateId);
      setSelectedTemplateKind("custom");
      prefillFromCustom(previewCustomTemplate);
      setMode("configure");
      setSubmitError(null);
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
    if (selectedTemplateKind !== null && selectedTemplateId !== null) {
      setPreviewTemplateKind(selectedTemplateKind);
      setPreviewTemplateId(selectedTemplateId);
    } else {
      setPreviewTemplateKind(null);
      setPreviewTemplateId(null);
    }
  };

  const backToTemplates = chooseTemplatesMode;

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
        <div data-testid="bot-create-selected-template" className="flex items-center gap-2.5 py-1">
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
          <span className="shrink-0 text-muted-foreground text-2xs">
            <T>Template</T>
          </span>
        </div>
      ) : null}

      <div className="flex items-start gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={gt`Change mascot`}
          aria-expanded={mascotPickerOpen}
          data-testid="bot-create-mascot-toggle"
          onClick={() => setMascotPickerOpen((value) => !value)}
          className="size-20 shrink-0 sm:size-20"
        >
          <BotMascot
            appearance={derivedAppearance}
            state={name.trim().length > 0 ? "greeting" : "idle"}
            size={68}
            allowPointerGaze
            label={gt`New Bot mascot preview`}
          />
        </Button>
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
        <div data-testid="bot-create-mascot-picker" className="flex flex-col gap-2">
          <BotSegmentedChoice<MascotModeChoice>
            ariaLabel={gt`Official mascot`}
            options={mascotChoiceOptions}
            value={mascotChoice}
            onValueChange={(next) => {
              if (next === "star-c") {
                setMascot(BOT_MASCOT_STAR_C_TOKEN);
                return;
              }
              chooseMaterial(next);
            }}
          />
          {!isBrandStarC ? (
            <>
              <div role="group" aria-label={gt`Mascot shape`} className="flex flex-wrap gap-1">
                {BOT_MASCOT_SHAPES.map((shape) => {
                  const selected = derivedAppearance.shape === shape.id;
                  return (
                    <BotMascotChoiceButton
                      key={shape.id}
                      variant="shape"
                      selected={selected}
                      ariaLabel={botMascotShapeLabel(gt, shape.id)}
                      dataTestId={`bot-create-mascot-shape-${shape.id}`}
                      onClick={() => chooseShape(shape.id)}
                    >
                      <BotMascot
                        appearance={{
                          kind: shapePickerKind,
                          shape: shape.id,
                          glaze: derivedAppearance.glaze,
                        }}
                        size={28}
                      />
                    </BotMascotChoiceButton>
                  );
                })}
              </div>
              <div
                role="group"
                aria-label={gt`Mascot glaze`}
                className="flex flex-wrap items-center gap-1.5"
              >
                {BOT_MASCOT_GLAZES.map((glaze) => {
                  const selected = derivedAppearance.glaze === glaze.id;
                  const label = botMascotGlazeLabel(gt, glaze.id);
                  return (
                    <BotMascotChoiceButton
                      key={glaze.id}
                      variant="glaze"
                      selected={selected}
                      ariaLabel={label}
                      dataTestId={`bot-create-mascot-glaze-${glaze.id}`}
                      onClick={() => chooseGlaze(glaze.id)}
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
                    </BotMascotChoiceButton>
                  );
                })}
              </div>
            </>
          ) : null}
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
          className="flex min-w-0 flex-wrap items-center gap-1 sm:flex-nowrap"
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

      <details className="group" data-testid="bot-create-advanced">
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
              <T>Leave empty for all projects.</T>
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
                    <Button
                      key={String(project.projectId)}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      size="xs"
                      variant={checked ? "secondary" : "ghost-muted"}
                      data-testid={`bot-create-project-${project.projectId}`}
                      onClick={() => toggleProject(project.projectId)}
                    >
                      {checked ? (
                        <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />
                      ) : (
                        <FolderIcon aria-hidden className="size-3 shrink-0" />
                      )}
                      <span className="max-w-40 truncate">{project.name}</span>
                    </Button>
                  );
                })}
              </div>
            ) : (
              <p className="text-muted-foreground text-2xs">
                <T>No projects yet</T>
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
      const copy =
        previewBuiltinCopy ??
        resolveBotTemplatePreview(
          template.id,
          {
            name: template.name,
            line: template.line,
            firstChat: template.firstChat,
            needsSetup: template.needsSetup,
            skills: template.skills,
            schedules: template.schedules,
          },
          resolve,
        );
      const schedules = copy.schedules;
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
                <h3 className="truncate font-semibold text-sm">{copy.name}</h3>
                <span className="shrink-0 text-muted-foreground text-2xs">
                  {categoryLabel(gt, template.category)}
                </span>
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed">{copy.line}</p>
            </div>
          </div>
          {copy.firstChat !== null ? (
            <div className="flex flex-col gap-1" data-testid="bot-template-first-chat">
              <span className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
                {gt`First chat`}
              </span>
              <p className="border-s-2 border-border ps-2.5 text-muted-foreground text-xs leading-relaxed">
                {copy.firstChat}
              </p>
            </div>
          ) : null}
          {copy.needsSetup !== null ? (
            <Alert variant="warning" size="compact" data-testid="bot-template-needs-setup">
              <AlertDescription>
                {gt`Setup needed:`} {copy.needsSetup}
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-col gap-1" data-testid="bot-template-skills">
            <span className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
              {gt`Skills`}
            </span>
            {copy.skills.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {copy.skills.map((skill) => (
                  <span
                    key={skill.id}
                    className="rounded bg-muted/50 px-1.5 py-0.5 text-muted-foreground text-2xs"
                  >
                    {skill.label}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          <div className="flex flex-col gap-1" data-testid="bot-template-schedules">
            <span className="flex items-center gap-1 font-medium text-2xs text-muted-foreground uppercase tracking-wide">
              <ClockIcon aria-hidden className="size-3" />
              {gt`Paused schedules`}
            </span>
            {schedules.length > 0 ? (
              <ul className="divide-y divide-border/50 text-xs">
                {schedules.map((schedule) => (
                  <li
                    key={schedule.id ?? `${schedule.when}:${schedule.what}`}
                    className="flex min-w-0 flex-col gap-0.5 py-1.5 first:pt-0 last:pb-0"
                  >
                    <span className="font-medium">{schedule.what}</span>
                    <span className="truncate text-muted-foreground text-2xs">{schedule.when}</span>
                  </li>
                ))}
              </ul>
            ) : copy.source === "fallback" &&
              template.schedules === undefined &&
              template.scheduleCount > 0 ? (
              <span className="text-muted-foreground text-2xs">
                {gt`${{ count: template.scheduleCount }} paused schedules (preview unavailable on this server)`}
              </span>
            ) : null}
          </div>
          <div className="flex flex-col gap-1" data-testid="bot-template-integrations">
            <span className="flex items-center gap-1 font-medium text-2xs text-muted-foreground uppercase tracking-wide">
              <PlugIcon aria-hidden className="size-3" />
              {gt`Integrations`}
            </span>
            {template.connectors.length > 0 ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-2xs">
                {template.connectors.map((connector) => (
                  <span key={connector}>{formatBotIntegrationLabel(connector)}</span>
                ))}
              </div>
            ) : null}
          </div>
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
                <span className="shrink-0 text-muted-foreground text-2xs">
                  <T>Personal</T>
                </span>
              </div>
              {template.description ? (
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {template.description}
                </p>
              ) : null}
            </div>
          </div>
          <p className="text-muted-foreground text-2xs">{gt`Reuses this configuration.`}</p>
        </div>
      );
    }
    return <Empty size="compact" className="min-h-36" data-testid="bot-template-preview-empty" />;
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
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4 pb-4">
              <BotUnderlineTabs<CreateModeTab>
                ariaLabel={gt`Create mode`}
                panelId={modePanelId}
                value={mode === "blank" ? "blank" : "templates"}
                onValueChange={(next) => {
                  if (next === "blank") chooseBlankMode();
                  else chooseTemplatesMode();
                }}
                options={[
                  {
                    value: "blank",
                    label: <T>Blank Bot</T>,
                    dataTestId: "bot-create-mode-blank",
                  },
                  {
                    value: "templates",
                    label: <T>Templates</T>,
                    dataTestId: "bot-create-mode-templates",
                  },
                ]}
              />

              <div
                id={modePanelId}
                role="tabpanel"
                aria-labelledby={botUnderlineTabId(
                  modePanelId,
                  mode === "blank" ? "blank" : "templates",
                )}
                className="flex flex-col gap-4"
              >
                {mode === "blank" ? configureForm : null}

                {mode === "configure" ? (
                  <>
                    <div className="flex items-center gap-2">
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
                    <InputGroup>
                      <InputGroupAddon>
                        <SearchIcon aria-hidden />
                      </InputGroupAddon>
                      <InputGroupInput
                        type="search"
                        size="compact"
                        value={templateQuery}
                        onChange={(event) => setTemplateQuery(event.currentTarget.value)}
                        placeholder={gt`Search templates`}
                        aria-label={gt`Search templates`}
                        data-testid="bot-create-template-search"
                      />
                    </InputGroup>
                    <BotSegmentedChoice<TemplateCategoryFilter>
                      ariaLabel={gt`Template categories`}
                      options={templateCategoryOptions}
                      value={templateCategory}
                      onValueChange={(next) => setTemplateCategory(next)}
                    />
                    <div className="grid min-h-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
                      <div className="flex max-h-72 min-h-0 flex-col gap-1 overflow-y-auto pr-1">
                        {filteredBuiltinTemplates.length === 0 &&
                        filteredCustomTemplates.length === 0 ? (
                          <p className="px-1 py-3 text-muted-foreground text-xs">
                            {gt`No matching templates.`}
                          </p>
                        ) : null}
                        {filteredBuiltinTemplates.map((template) => {
                          const display = builtinTemplatePreviews.get(template.id);
                          if (display === undefined) return null;
                          const previewing =
                            previewTemplateKind === "builtin" && previewTemplateId === template.id;
                          return (
                            <Button
                              key={template.id}
                              type="button"
                              size="sm-multiline"
                              variant={previewing ? "secondary" : "ghost-muted"}
                              aria-pressed={previewing}
                              data-testid={`bot-create-template-${template.id}`}
                              aria-label={gt`${{ name: display.name }} · ${{ category: categoryLabel(gt, template.category) }}`}
                              onClick={() => {
                                setPreviewTemplateKind("builtin");
                                setPreviewTemplateId(template.id);
                              }}
                              className="h-auto w-full min-w-0 justify-start text-left"
                            >
                              <BotMascot
                                botId={template.id}
                                mascot={template.mascot}
                                state="idle"
                                size={24}
                                className="pointer-events-none shrink-0"
                              />
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate font-medium">{display.name}</span>
                                <span className="truncate text-muted-foreground text-2xs">
                                  {display.line}
                                </span>
                              </span>
                            </Button>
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
                            <Button
                              key={template.templateId}
                              type="button"
                              size="sm-multiline"
                              variant={previewing ? "secondary" : "ghost-muted"}
                              aria-pressed={previewing}
                              data-testid={`bot-create-custom-template-${template.templateId}`}
                              onClick={() => {
                                setPreviewTemplateKind("custom");
                                setPreviewTemplateId(template.templateId);
                              }}
                              className="h-auto w-full min-w-0 justify-start text-left"
                            >
                              <BotMascot
                                botId={template.templateId}
                                mascot={template.mascot ?? null}
                                state="idle"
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
                            </Button>
                          );
                        })}
                      </div>
                      <div className="min-h-0 sm:border-s sm:border-border/60 sm:ps-4">
                        {previewSection}
                      </div>
                    </div>
                  </>
                ) : null}
              </div>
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
              variant="ghost"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              <T>Cancel</T>
            </Button>
            {mode === "templates" ? (
              previewBuiltinTemplate !== null || previewCustomTemplate !== null ? (
                <Button
                  key="use-template"
                  type="button"
                  disabled={busy}
                  data-testid="bot-create-use-template"
                  onClick={(event) => {
                    event.preventDefault();
                    choosePreviewTemplate();
                  }}
                >
                  <T>Use template</T>
                </Button>
              ) : null
            ) : (
              <Button
                key="create-bot"
                type="submit"
                disabled={!canSubmit}
                data-testid="bot-create-submit"
              >
                {submitting ? <Spinner size="xs" /> : <BotIcon />}
                {submitting ? gt`Creating…` : gt`Create Bot`}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
