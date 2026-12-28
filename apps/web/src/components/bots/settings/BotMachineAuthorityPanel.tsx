import type { BotActionTraceView } from "@t3tools/contracts/rpc";
import type { BotFolderId, BotFolderView } from "@t3tools/contracts/bots";
import type { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_MATERIALS,
  BOT_MASCOT_SHAPES,
  BOT_MASCOT_STAR_C_TOKEN,
  botActionStatusLabel,
  botUndeliveredDeliveryLabel,
  botUndeliveredResultBody,
  isBotHomeAuthorityMismatchText,
  isBrandStarCMascot,
  parseBotMascot,
  recordedHomeMachineIdFromText,
  serializeBotMascot,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
} from "@t3tools/client-runtime/bots";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  FolderIcon,
  InboxIcon,
  PinIcon,
  PlusIcon,
  ServerIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import type { ModelEsque } from "../../chat/providerIconUtils";
import { getAppModelOptionsForInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import {
  botModelDefaultsEnvironment,
  botModelDefaultsFromRecord,
  botModelDefaultsFromUpdateValue,
  botModelDefaultsProjectId,
  canEditBotModelDefaults,
  sameBotModelSelection,
  type BotModelDefaults,
} from "~/state/botModelDefaults";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentConnected, useEnvironments } from "~/state/environments";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertAction, AlertDescription } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { useBotDraftDiscard, useBotDraftRegistration } from "../botDraftGuard";
import { BotMachineSwitcher, resolveReconfirmTargetMachineId } from "../BotMachineSwitcher";
import { BotModelDefaultsEditor, type BotModelDefaultsSaveInput } from "./BotModelDefaultsEditor";
import {
  BotMascot,
  botMascotGlazeLabel,
  botMascotMaterialLabel,
  botMascotShapeLabel,
} from "../BotMascot";
import { ChaosBrandMascot } from "../ChaosBrandMascot";
import {
  resolveBotRpcInvoker,
  useBotsSelector,
  useBotsStore,
  type BotMachineOption,
  type BotRecord,
  type BotsControllerState,
} from "../useBotsController";

export { resolveReconfirmTargetMachineId };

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
    readonly s?: "micro" | "sm";
  },
): ReactNode {
  return (
    <Button
      size={opts?.s ?? "micro"}
      variant={opts?.v ?? "outline"}
      disabled={opts?.d === true}
      data-testid={opts?.t}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

function soulGoal(content: string | null): string {
  if (content === null || content.length === 0) return "";
  return /(?:^|\n)## Goal\n([\s\S]*?)(?=\n## |$)/.exec(content)?.[1]?.trim() ?? "";
}

function withSoulGoal(existing: string | null, goal: string): string {
  const trimmed = goal.trim();
  const base = existing ?? "";
  const pattern = /(^|\n)## Goal\n[\s\S]*?(?=\n## |$)/;
  if (pattern.test(base)) {
    const replaced =
      trimmed.length === 0
        ? base.replace(pattern, "$1").trim()
        : base.replace(pattern, (_m, prefix: string) => `${prefix}## Goal\n${trimmed}`);
    return replaced.replace(/\n{3,}/g, "\n\n").trim();
  }
  if (trimmed.length === 0) return base.trim();
  return base.trimEnd().length === 0
    ? `## Goal\n${trimmed}`
    : `${base.trimEnd()}\n\n## Goal\n${trimmed}`;
}

function MascotPicker({
  mascot,
  disabled,
  onSelect,
}: {
  readonly mascot: string | null;
  readonly disabled: boolean;
  readonly onSelect: (next: string) => void;
}) {
  const gt = useGT();
  const appearance = parseBotMascot(mascot, "bot");
  const isBrandStarC = isBrandStarCMascot(appearance);
  const shapePickerKind = appearance.kind === "brand" ? "ceramic" : appearance.kind;
  const chooseMaterial = (material: BotMascotMaterial) =>
    onSelect(
      serializeBotMascot({ kind: material, shape: appearance.shape, glaze: appearance.glaze }),
    );
  const chooseShape = (shape: BotMascotShapeId) =>
    onSelect(serializeBotMascot({ kind: shapePickerKind, shape, glaze: appearance.glaze }));
  const chooseGlaze = (glaze: BotMascotGlazeId) =>
    onSelect(serializeBotMascot({ kind: shapePickerKind, shape: appearance.shape, glaze }));
  return (
    // prettier-ignore
    <div className="flex flex-wrap items-start gap-3">
      <div className="flex size-16 items-center justify-center rounded-xl bg-muted/40"><BotMascot mascot={mascot} size={52} /></div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label={gt`Official mascot`}>
          <button type="button" disabled={disabled} aria-pressed={isBrandStarC} data-testid="bot-general-mascot-preset-star-c" onClick={() => onSelect(BOT_MASCOT_STAR_C_TOKEN)} className={cn("flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs", isBrandStarC ? "border-foreground/40 bg-foreground/[0.08] font-medium" : "border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground")}>
            <ChaosBrandMascot size={22} className="shrink-0" />
            <span>{gt`Chaos · Star-C`}</span>
            {isBrandStarC ? <CheckIcon aria-hidden className="size-3 shrink-0 text-success" /> : null}
          </button>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label={gt`Mascot material`}>
          {BOT_MASCOT_MATERIALS.map((material) => (
            <button key={material} type="button" disabled={disabled} aria-pressed={appearance.kind === material} data-testid={`bot-general-mascot-material-${material}`} onClick={() => chooseMaterial(material)} className={cn("h-6 cursor-pointer rounded-md border px-2 text-xs", appearance.kind === material ? "border-foreground/40 bg-foreground/[0.08] font-medium" : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground")}>{botMascotMaterialLabel(gt, material)}</button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label={gt`Mascot shape`}>
          {BOT_MASCOT_SHAPES.map((shape) => (
            <button key={shape.id} type="button" disabled={disabled} aria-pressed={!isBrandStarC && appearance.shape === shape.id} aria-label={botMascotShapeLabel(gt, shape.id)} data-testid={`bot-general-mascot-shape-${shape.id}`} onClick={() => chooseShape(shape.id)} className={cn("flex size-8 cursor-pointer items-center justify-center rounded-lg border", !isBrandStarC && appearance.shape === shape.id ? "border-foreground/40 bg-foreground/[0.08]" : "border-transparent hover:bg-accent")}>
              <BotMascot appearance={{ kind: shapePickerKind, shape: shape.id, glaze: appearance.glaze }} size={24} />
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt`Mascot glaze`}>
          {BOT_MASCOT_GLAZES.map((glaze) => {
            const selected = !isBrandStarC && appearance.glaze === glaze.id;
            return (
              <button
                key={glaze.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                aria-label={botMascotGlazeLabel(gt, glaze.id)}
                data-testid={`bot-general-mascot-glaze-${glaze.id}`}
                onClick={() => chooseGlaze(glaze.id)}
                className={cn(
                  "flex size-7 cursor-pointer items-center justify-center rounded-full border-2 outline-none transition-[border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-60",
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
    </div>
  );
}

export type BotGeneralPanelBot = BotRecord & {
  readonly botDefaultModelSelection?: ModelSelection | null | undefined;
  readonly workerDefaultModelSelection?: ModelSelection | null | undefined;
};

function BotModelDefaultsSection({
  bot,
  environmentId,
  activeMachineId,
  saved,
  canOperate,
  disabled,
  saving,
  error,
  resetKey,
  onSave,
  onDirtyChange,
}: {
  readonly bot: BotGeneralPanelBot;
  readonly environmentId: EnvironmentId;
  readonly activeMachineId: string | null;
  readonly saved: BotModelDefaults;
  readonly canOperate: boolean;
  readonly disabled: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly resetKey: number;
  readonly onSave: (changes: BotModelDefaultsSaveInput) => void;
  readonly onDirtyChange: (dirty: boolean) => void;
}) {
  const { environments } = useEnvironments();
  const serverConfigs = useServerConfigs();
  const candidateMachineId = activeMachineId?.trim() ?? "";
  const executionEnvironment =
    candidateMachineId.length === 0
      ? null
      : (environments.find(
          (environment) => String(environment.environmentId) === candidateMachineId,
        ) ?? null);
  const executionEnvironmentId = executionEnvironment?.environmentId ?? environmentId;
  const executionConfig = serverConfigs.get(executionEnvironmentId) ?? null;
  const saveConfig = serverConfigs.get(environmentId) ?? null;
  const saveConnected = useEnvironmentConnected(environmentId);
  const executionConnected = useEnvironmentConnected(executionEnvironmentId);
  const settings = useEnvironmentSettings(executionEnvironmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(executionEnvironmentId));
  const projectId = botModelDefaultsProjectId(bot);
  const instanceEntries = providerInstanceEntriesFor(providers, settings, projectId);
  const modelOptionsByInstance: ReadonlyMap<
    ProviderInstanceId,
    ReadonlyArray<ModelEsque>
  > = new Map(
    instanceEntries.map((entry) => {
      const savedSelection =
        saved.botDefaultModelSelection?.instanceId === entry.instanceId
          ? saved.botDefaultModelSelection
          : saved.workerDefaultModelSelection?.instanceId === entry.instanceId
            ? saved.workerDefaultModelSelection
            : null;
      return [
        entry.instanceId,
        getAppModelOptionsForInstance(settings, entry, savedSelection?.model ?? null, {
          keepHiddenSelection: true,
        }),
      ] as const;
    }),
  );
  const editable =
    !disabled &&
    canEditBotModelDefaults({
      canOperate,
      saveConnected,
      executionConnected,
      saveCapabilities: saveConfig?.environment.capabilities,
      executionCapabilities: executionConfig?.environment.capabilities,
    });

  return (
    <div className="flex flex-col gap-2" data-testid="bot-general-model-defaults">
      {error !== null ? (
        <Alert variant="error" size="compact" data-testid="bot-model-defaults-error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <BotModelDefaultsEditor
        key={resetKey}
        botDefaultModelSelection={saved.botDefaultModelSelection}
        workerDefaultModelSelection={saved.workerDefaultModelSelection}
        instanceEntries={instanceEntries}
        modelOptionsByInstance={modelOptionsByInstance}
        editable={editable}
        saving={saving}
        onSave={onSave}
        onDirtyChange={onDirtyChange}
      />
    </div>
  );
}

export function BotGeneralPanel({
  bot,
  environmentId,
  pendingAction,
  onPause,
  onCopy,
  onDelete,
}: {
  readonly bot: BotGeneralPanelBot;
  readonly environmentId: EnvironmentId | null;
  readonly pendingAction: string | null;
  readonly onPause?: (() => void) | undefined;
  readonly onCopy?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [name, setName] = useState(bot.name);
  const [savedName, setSavedName] = useState(bot.name);
  const [mascot, setMascot] = useState(bot.mascot ?? "");
  const [savedMascot, setSavedMascot] = useState(bot.mascot ?? "");
  const [purpose, setPurpose] = useState("");
  const [savedPurpose, setSavedPurpose] = useState("");
  const [soulContent, setSoulContent] = useState<string | null>(null);
  const [soulRevision, setSoulRevision] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [partialNotice, setPartialNotice] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyName, setCopyName] = useState(`${bot.name} copy`);
  const [copyIncludeMemory, setCopyIncludeMemory] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const profileDirty =
    name.trim() !== savedName || mascot.trim() !== savedMascot.trim() || purpose !== savedPurpose;
  const sourceModelDefaults = botModelDefaultsFromRecord(bot);
  const [savedModelDefaultsState, setSavedModelDefaultsState] = useState(() => ({
    botId: bot.botId,
    source: sourceModelDefaults,
    values: sourceModelDefaults,
  }));
  const savedModelDefaultsMatchSource =
    savedModelDefaultsState.botId === bot.botId &&
    sameBotModelSelection(
      savedModelDefaultsState.source.botDefaultModelSelection,
      sourceModelDefaults.botDefaultModelSelection,
    ) &&
    sameBotModelSelection(
      savedModelDefaultsState.source.workerDefaultModelSelection,
      sourceModelDefaults.workerDefaultModelSelection,
    );
  if (!savedModelDefaultsMatchSource) {
    setSavedModelDefaultsState({
      botId: bot.botId,
      source: sourceModelDefaults,
      values: sourceModelDefaults,
    });
  }
  const savedModelDefaults = savedModelDefaultsMatchSource
    ? savedModelDefaultsState.values
    : sourceModelDefaults;
  const [modelDefaultsSaving, setModelDefaultsSaving] = useState(false);
  const [modelDefaultsError, setModelDefaultsError] = useState<string | null>(null);
  const [modelDefaultsDirty, setModelDefaultsDirty] = useState(false);
  const [modelDefaultsResetKey, setModelDefaultsResetKey] = useState(0);
  const updateBotModelDefaults = useAtomCommand(botModelDefaultsEnvironment.update, {
    reportFailure: false,
  });
  const modelDefaultsPermission = useAtomValue(
    botModelDefaultsEnvironment.update.permissionAtom(environmentId),
  );
  const canOperateModelDefaults =
    useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) &&
    modelDefaultsPermission === true;
  const coordinatorActiveMachineId = useBotsSelector((state) => {
    const coordinator = state.controller.coordinatorState;
    return coordinator !== null && coordinator.botId === bot.botId
      ? coordinator.activeMachineId
      : null;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SOUL.md to show the Bot purpose for editing
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    void resolveBotRpcInvoker(environmentId)
      .homeFileRead(bot.botId, "SOUL.md")
      .then((result) => {
        if (cancelled) return;
        if (result.ok) {
          setSoulContent(result.value.content);
          setSoulRevision(result.value.revision);
          const goal = soulGoal(result.value.content);
          setPurpose(goal);
          setSavedPurpose(goal);
        } else if (result.error.kind !== "not_found") setError(result.error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [bot.botId, environmentId]);

  useBotDraftRegistration({
    environmentId,
    botId: bot.botId,
    kind: "profile",
    dirty: profileDirty || modelDefaultsDirty,
  });
  useBotDraftDiscard(environmentId, bot.botId, () => {
    setName(savedName);
    setMascot(savedMascot);
    setPurpose(savedPurpose);
    setConflict(null);
    setPartialNotice(null);
    setError(null);
    setSavedNotice(null);
    setCopyError(null);
    setModelDefaultsError(null);
    setModelDefaultsDirty(false);
    setModelDefaultsResetKey((key) => key + 1);
  });

  const reloadPurpose = async () => {
    if (environmentId === null || busy !== null) return;
    setBusy("reload-purpose");
    setError(null);
    setConflict(null);
    setPartialNotice(null);
    setSavedNotice(null);
    const result = await resolveBotRpcInvoker(environmentId).homeFileRead(bot.botId, "SOUL.md");
    setBusy(null);
    if (!result.ok) {
      if (result.error.kind === "not_found") {
        setSoulContent(null);
        setSoulRevision(null);
        setPurpose("");
        setSavedPurpose("");
        return;
      }
      setError(result.error.message);
      return;
    }
    setSoulContent(result.value.content);
    setSoulRevision(result.value.revision);
    const goal = soulGoal(result.value.content);
    setPurpose(goal);
    setSavedPurpose(goal);
  };

  const saveAll = async () => {
    if (busy !== null || environmentId === null || !profileDirty) return;
    const nextName = name.trim();
    if (nextName.length === 0) {
      setError(gt`Name is required.`);
      return;
    }
    setBusy("save");
    setError(null);
    setConflict(null);
    setPartialNotice(null);
    setSavedNotice(null);
    const nextMascot = mascot.trim().length === 0 ? null : mascot.trim();
    const profileChanged = nextName !== savedName || (nextMascot ?? "") !== savedMascot;
    const purposeChanged = purpose !== savedPurpose;
    let profileSaved = false;
    let purposeSaved = false;
    let purposeFailure: { readonly kind: string; readonly message: string } | null = null;
    if (profileChanged) {
      const result = await useBotsStore.getState().updateBot({
        botId: bot.botId,
        name: nextName,
        mascot: nextMascot,
      });
      if (!result.ok) {
        setBusy(null);
        setError(gt`Could not save profile. ${{ message: result.error.message }}`);
        return;
      }
      profileSaved = true;
      setSavedName(result.value.name);
      setName(result.value.name);
      setSavedMascot(result.value.mascot ?? "");
      setMascot(result.value.mascot ?? "");
    }
    if (purposeChanged) {
      const result = await resolveBotRpcInvoker(environmentId).homeFileWrite(bot.botId, {
        path: "SOUL.md",
        content: withSoulGoal(soulContent, purpose),
        ...(soulRevision === null ? {} : { baseVersion: soulRevision }),
      });
      if (!result.ok) {
        purposeFailure = result.error;
      } else {
        purposeSaved = true;
        setSoulContent(result.value.content);
        setSoulRevision(result.value.revision);
        setSavedPurpose(purpose);
      }
    }
    setBusy(null);
    if (purposeFailure !== null) {
      if (purposeFailure.kind === "conflict") setConflict(purposeFailure.message);
      else setError(purposeFailure.message);
      if (profileSaved) {
        setPartialNotice(
          gt`Profile saved, but the purpose was not. Your purpose draft is kept below.`,
        );
        toastManager.add({
          type: "warning",
          title: gt`Profile saved`,
          description: gt`Purpose still has unsaved changes.`,
        });
      } else {
        toastManager.add({
          type: "error",
          title: gt`Could not save Bot`,
          description: purposeFailure.message,
        });
      }
      return;
    }
    if (profileSaved || purposeSaved) {
      setSavedNotice(gt`Changes saved.`);
      toastManager.add({
        type: "success",
        title: gt`Bot updated`,
        description: gt`Your changes to ${{ name: nextName }} were saved.`,
      });
    }
  };

  const saveModelDefaults = async (changes: BotModelDefaultsSaveInput) => {
    if (
      environmentId === null ||
      modelDefaultsSaving ||
      busy !== null ||
      pendingAction !== null ||
      !canOperateModelDefaults
    ) {
      return;
    }
    setModelDefaultsSaving(true);
    setModelDefaultsError(null);
    const result = await updateBotModelDefaults({
      environmentId,
      input: { botId: bot.botId, ...changes },
    });
    setModelDefaultsSaving(false);
    if (result._tag !== "Success") {
      const message = atomCommandFailureMessage(result);
      setModelDefaultsError(message);
      toastManager.add({
        type: "error",
        title: gt`Could not save model defaults`,
        description: message,
      });
      return;
    }
    const receiptDefaults = botModelDefaultsFromUpdateValue(result.value);
    if (receiptDefaults === null) {
      const message = gt`The environment did not return the saved model defaults.`;
      setModelDefaultsError(message);
      toastManager.add({
        type: "error",
        title: gt`Could not save model defaults`,
        description: message,
      });
      return;
    }
    setSavedModelDefaultsState({
      botId: bot.botId,
      source: sourceModelDefaults,
      values: receiptDefaults,
    });
    void useBotsStore.getState().refreshSelectedBot();
    toastManager.add({
      type: "success",
      title: gt`Model defaults saved`,
      description: gt`Defaults for new work on this Bot were updated.`,
    });
  };

  const togglePaused = async () => {
    if (onPause !== undefined) {
      onPause();
      return;
    }
    if (busy !== null) return;
    const nextStatus = bot.status === "active" ? "paused" : "active";
    setBusy("toggle-status");
    setError(null);
    const result = await useBotsStore.getState().updateBot({
      botId: bot.botId,
      status: nextStatus,
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      toastManager.add({
        type: "error",
        title: nextStatus === "paused" ? gt`Could not pause Bot` : gt`Could not resume Bot`,
        description: result.error.message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: nextStatus === "paused" ? gt`Bot paused` : gt`Bot resumed`,
      description:
        nextStatus === "paused"
          ? gt`${{ name: bot.name }} will not start new work while paused.`
          : gt`${{ name: bot.name }} can start work again.`,
    });
  };

  const openCopy = () => {
    if (onCopy !== undefined) {
      onCopy();
      return;
    }
    setCopyName(`${bot.name} copy`);
    setCopyError(null);
    setCopyOpen(true);
  };
  const submitCopy = async () => {
    const nextName = copyName.trim();
    if (nextName.length === 0 || busy !== null) return;
    setBusy("copy");
    setCopyError(null);
    const result = await useBotsStore
      .getState()
      .copyBot({ sourceBotId: bot.botId, name: nextName, includeMemory: copyIncludeMemory });
    setBusy(null);
    if (!result.ok) {
      setCopyError(result.error.message);
      toastManager.add({
        type: "error",
        title: gt`Could not copy Bot`,
        description: result.error.message,
      });
      return;
    }
    setCopyOpen(false);
    toastManager.add({
      type: "success",
      title: gt`Bot copied`,
      description: gt`${{ name: nextName }} is ready.`,
    });
  };
  const deleteBot = async () => {
    if (onDelete !== undefined) {
      onDelete();
      return;
    }
    const confirmed = await confirmAction(
      gt`Delete ${{ name: bot.name }}? This removes its home chat, items, memory and worker bindings.`,
    );
    if (!confirmed) return;
    setBusy("delete");
    const result = await useBotsStore.getState().deleteBot(bot.botId);
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      toastManager.add({
        type: "error",
        title: gt`Could not delete Bot`,
        description: result.error.message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Bot deleted`,
      description: gt`${{ name: bot.name }} was removed.`,
    });
    useBotsStore.getState().closeWorkspace();
  };
  const disabled = pendingAction !== null || busy !== null;
  return (
    // prettier-ignore
    <div className="flex flex-col gap-4" data-testid="bot-general-panel">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium text-sm">{gt`Profile`}</h2>
        {error !== null ? <Alert variant="error" size="compact" data-testid="bot-general-error"><AlertDescription>{error}</AlertDescription></Alert> : null}
        {partialNotice !== null ? <Alert variant="warning" size="compact" data-testid="bot-general-partial-save"><AlertDescription>{partialNotice}</AlertDescription></Alert> : null}
        {conflict !== null ? (
          <Alert variant="error" size="compact" data-testid="bot-general-purpose-conflict">
            <AlertDescription>
              {gt`This file changed elsewhere. Your purpose draft was kept and was not overwritten.`}
              <span className="block text-2xs">{conflict}</span>
            </AlertDescription>
            <AlertAction>
              <Button size="micro" variant="outline" disabled={disabled} data-testid="bot-general-purpose-reload" onClick={() => void reloadPurpose()}>{gt`Reload latest`}</Button>
            </AlertAction>
          </Alert>
        ) : null}
        {savedNotice !== null ? <p className="text-muted-foreground text-xs" data-testid="bot-general-saved">{savedNotice}</p> : null}
        <MascotPicker mascot={mascot} disabled={disabled} onSelect={(next) => { setMascot(next); setSavedNotice(null); }} />
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5"><Label htmlFor="bot-general-name">{gt`Name`}</Label><Input id="bot-general-name" value={name} disabled={disabled} maxLength={64} onChange={(event) => { setName(event.currentTarget.value); setSavedNotice(null); }} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="bot-general-mascot">{gt`Custom emoji`}</Label><Input id="bot-general-mascot" value={parseBotMascot(mascot, bot.botId).customEmoji ?? ""} disabled={disabled} maxLength={32} placeholder={gt`Optional emoji`} onChange={(event) => {
            const next = event.currentTarget.value;
            setSavedNotice(null);
            if (next.trim().length === 0) {
              const appearance = parseBotMascot(mascot, bot.botId);
              setMascot(serializeBotMascot({ kind: appearance.kind, shape: appearance.shape, glaze: appearance.glaze }));
              return;
            }
            setMascot(next);
          }} /></div>
        </div>
        <div className="flex flex-col gap-1.5"><Label htmlFor="bot-general-purpose">{gt`Purpose`}</Label><Textarea id="bot-general-purpose" rows={3} value={purpose} disabled={disabled} placeholder={gt`What is this bot responsible for?`} onChange={(event) => { setPurpose(event.currentTarget.value); setSavedNotice(null); }} /></div>
        <div className="flex flex-wrap items-center gap-2">
          {btn(gt`Save changes`, () => void saveAll(), { v: "default", t: "bot-general-save", d: disabled || !profileDirty || name.trim().length === 0 })}
          {busy === "save" || busy === "reload-purpose" ? <Spinner size="xs" tone="muted" /> : null}
          <span className="min-w-0 flex-1" />
          {btn(bot.status === "active" ? gt`Pause` : gt`Resume`, () => void togglePaused(), { t: "bot-general-toggle-status", d: disabled })}
          {btn(gt`Copy`, openCopy, { t: "bot-general-copy", d: disabled })}
          {btn(gt`Delete`, () => void deleteBot(), { t: "bot-general-delete", v: "ghost-destructive", d: disabled })}
        </div>
      </section>
      {environmentId === null ? (
        <BotModelDefaultsEditor
          key={modelDefaultsResetKey}
          botDefaultModelSelection={savedModelDefaults.botDefaultModelSelection}
          workerDefaultModelSelection={savedModelDefaults.workerDefaultModelSelection}
          instanceEntries={[]}
          modelOptionsByInstance={new Map()}
          editable={false}
          saving={false}
          onSave={() => undefined}
          onDirtyChange={setModelDefaultsDirty}
        />
      ) : (
        <BotModelDefaultsSection
          bot={bot}
          environmentId={environmentId}
          activeMachineId={coordinatorActiveMachineId}
          saved={savedModelDefaults}
          canOperate={canOperateModelDefaults}
          disabled={pendingAction !== null || busy !== null}
          saving={modelDefaultsSaving}
          error={modelDefaultsError}
          resetKey={modelDefaultsResetKey}
          onSave={(changes) => void saveModelDefaults(changes)}
          onDirtyChange={setModelDefaultsDirty}
        />
      )}
      <Dialog open={copyOpen} onOpenChange={(open) => !busy && setCopyOpen(open)}>
        <DialogPopup className="max-w-md">
          <DialogHeader><DialogTitle>{gt`Copy Bot`}</DialogTitle><DialogDescription>{gt`Create an independent copy of ${{ name: bot.name }}.`}</DialogDescription></DialogHeader>
          <div className="flex flex-col gap-3 px-6 pb-4">
            {copyError !== null ? <Alert variant="error" size="compact"><AlertDescription>{copyError}</AlertDescription></Alert> : null}
            <Input id="bot-copy-name" value={copyName} disabled={busy === "copy"} onChange={(event) => setCopyName(event.currentTarget.value)} />
            <label className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm"><span>{gt`Include memory`}</span><Switch checked={copyIncludeMemory} disabled={busy === "copy"} onCheckedChange={setCopyIncludeMemory} /></label>
          </div>
          <DialogFooter>{btn(gt`Cancel`, () => setCopyOpen(false), { d: busy === "copy" })}{btn(gt`Create copy`, () => void submitCopy(), { v: "default", t: "bot-copy-submit", d: busy === "copy" || copyName.trim().length === 0 })}</DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

export function BotOrganizationPanel({
  controller,
  bot,
  disabled,
}: {
  readonly controller: BotsControllerState;
  readonly bot: BotRecord;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingId, setRenamingId] = useState<BotFolderId | null>(null);
  const [renameText, setRenameText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isBusy = busy !== null || disabled;
  const folders = controller.folders;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted Bot folders from the environment RPC when the panel mounts
  useEffect(() => {
    void useBotsStore.getState().loadFolders();
  }, []);
  const createFolder = async () => {
    const name = newFolderName.trim();
    if (name.length === 0 || isBusy) return;
    setBusy("create-folder");
    setError(null);
    const result = await useBotsStore.getState().upsertFolder({ name, position: folders.length });
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setNewFolderName("");
  };
  const renameFolder = async (folder: BotFolderView) => {
    const name = renameText.trim();
    if (name.length === 0 || isBusy) return;
    setBusy(`rename:${folder.folderId}`);
    setError(null);
    const result = await useBotsStore.getState().upsertFolder({ folderId: folder.folderId, name });
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setRenamingId(null);
    setRenameText("");
  };
  const deleteFolder = async (folder: BotFolderView) => {
    if (isBusy) return;
    const confirmed = await confirmAction(
      gt`Delete the folder ${{ name: folder.name }}? Bots in it stay, without a folder.`,
    );
    if (!confirmed) return;
    setBusy(`delete:${folder.folderId}`);
    setError(null);
    const result = await useBotsStore.getState().deleteFolder(folder.folderId);
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };
  const setPinned = async (pinned: boolean) => {
    if (isBusy) return;
    setBusy("pin");
    setError(null);
    const result = await useBotsStore.getState().updateBot({ botId: bot.botId, pinned });
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };
  const setFolder = async (folderId: BotFolderId | null) => {
    if (isBusy) return;
    setBusy("folder");
    setError(null);
    const result = await useBotsStore.getState().updateBot({ botId: bot.botId, folderId });
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };
  const folderItems = [
    { value: "", label: gt`No folder` },
    ...folders.map((folder) => ({ value: folder.folderId, label: folder.name })),
  ];
  const pinned = bot.pinned === true;
  return (
    // prettier-ignore
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4" data-testid="bot-folders-panel">
      <div className="flex items-center gap-2"><FolderIcon aria-hidden className="size-4 text-muted-foreground" /><h2 className="font-medium text-sm">{gt`Organization`}</h2></div>
      <p className="text-muted-foreground text-2xs">{gt`Pin this Bot or group it in a folder in the sidebar.`}</p>
      {error !== null ? <Alert variant="error" size="compact"><AlertDescription>{error}</AlertDescription></Alert> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={pinned ? "default" : "outline"} disabled={isBusy} data-testid="bot-pin-toggle" onClick={() => void setPinned(!pinned)}><PinIcon />{pinned ? gt`Pinned` : gt`Pin`}</Button>
        <Select items={folderItems} value={bot.folderId ?? ""} onValueChange={(value) => typeof value === "string" && void setFolder(value.length === 0 ? null : (value as BotFolderId))}>
          <SelectTrigger size="sm" data-testid="bot-bot-folder-select" className="min-w-40"><SelectValue /></SelectTrigger>
          <SelectPopup>{folderItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectPopup>
        </Select>
      </div>
      {folders.length === 0 ? <p className="text-muted-foreground text-xs">{gt`No folders yet.`}</p> : (
        <ul className="flex flex-col divide-y divide-border/50">
          {folders.map((folder) => (
            <li key={folder.folderId} data-testid={`bot-folder-row-${folder.folderId}`} className="flex min-w-0 flex-wrap items-center gap-2 py-1.5 text-xs">
              {renamingId === folder.folderId ? <>
                <Input size="compact" value={renameText} disabled={isBusy} onChange={(event) => setRenameText(event.currentTarget.value)} placeholder={gt`Folder name`} data-testid={`bot-folder-rename-input-${folder.folderId}`} />
                <Button size="micro" variant="outline" disabled={isBusy || renameText.trim().length === 0} onClick={() => void renameFolder(folder)}>{gt`Save`}</Button>
                <Button size="micro" variant="ghost-muted" disabled={isBusy} onClick={() => { setRenamingId(null); setRenameText(""); }}>{gt`Cancel`}</Button>
              </> : <>
                <span className="min-w-0 flex-1 truncate font-medium">{folder.name}</span>
                <Button size="micro" variant="ghost-muted" disabled={isBusy} data-testid={`bot-folder-rename-${folder.folderId}`} onClick={() => { setRenamingId(folder.folderId); setRenameText(folder.name); }}>{gt`Rename`}</Button>
                <Button size="micro" variant="ghost-destructive" disabled={isBusy} data-testid={`bot-folder-delete-${folder.folderId}`} onClick={() => void deleteFolder(folder)}>{gt`Delete`}</Button>
              </>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input size="compact" value={newFolderName} disabled={isBusy} onChange={(event) => setNewFolderName(event.currentTarget.value)} placeholder={gt`New folder name`} data-testid="bot-folder-new-name" className="min-w-40 flex-1" />
        <Button size="sm" variant="outline" disabled={isBusy || newFolderName.trim().length === 0} data-testid="bot-folder-create" onClick={() => void createFolder()}><PlusIcon />{gt`Create folder`}</Button>
      </div>
    </section>
  );
}

export function MachinePanel({
  controller,
  botId,
  machines,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly machines: ReadonlyArray<BotMachineOption>;
}) {
  const gt = useGT();
  return (
    // prettier-ignore
    <section data-testid="bot-machine-panel" className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-center gap-2"><ServerIcon aria-hidden className="size-4 text-muted-foreground" /><h2 className="font-medium text-sm">{gt`Run on`}</h2></div>
      <BotMachineSwitcher controller={controller} botId={botId} machines={machines} />
      {controller.notice !== null ? <Alert variant="info" size="compact" data-testid="bot-machine-notice"><AlertDescription>{controller.notice}</AlertDescription></Alert> : null}
    </section>
  );
}

export function preferredRecordedHomeMachineId(input: {
  readonly recordedHomeMachineId?: string | null | undefined;
  readonly mismatchText?: string | null | undefined;
  readonly reboundHomeMachineId?: string | null | undefined;
  readonly activeMachineId?: string | null | undefined;
}): string {
  const recorded = input.recordedHomeMachineId?.trim();
  if (recorded !== undefined && recorded.length > 0) return recorded;
  return (
    recordedHomeMachineIdFromText(input.mismatchText ?? null) ??
    input.reboundHomeMachineId ??
    input.activeMachineId ??
    ""
  );
}

export function HomeAuthorityPanel({
  controller,
  botId,
  environmentId,
  machines,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
  readonly machines: ReadonlyArray<BotMachineOption>;
}) {
  const gt = useGT();
  const canRebind = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const mismatchText = [controller.error, controller.notice].find(
    (text): text is string => text !== null && isBotHomeAuthorityMismatchText(text),
  );
  const recorded = preferredRecordedHomeMachineId({
    recordedHomeMachineId: controller.coordinatorState?.recordedHomeMachineId,
    mismatchText,
    reboundHomeMachineId: controller.homeAuthorityRebind?.homeMachineId,
    activeMachineId: controller.coordinatorState?.activeMachineId,
  });
  const [draftExpected, setDraftExpected] = useState("");
  const expected = draftExpected.length === 0 ? recorded : draftExpected;
  const [homeMachineId, setHomeMachineId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const last = controller.homeAuthorityRebind;
  const machineItems = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.connected ? machine.label : `${machine.label} (${gt`offline`})`,
  }));
  const recordedMachine = machines.find((machine) => machine.environmentId === recorded) ?? null;
  const rebind = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await useBotsStore.getState().rebindHomeAuthority({
      botId: String(botId),
      expectedHomeMachineId: expected,
      homeMachineId,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setHomeMachineId("");
    setNotice(
      gt`Home moved from ${{ from: result.value.previousHomeMachineId ?? "-" }} to ${{ to: result.value.homeMachineId }}.`,
    );
  };
  return (
    <section
      data-testid="bot-home-authority-panel"
      className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs"
    >
      <div className="flex items-center gap-2">
        <ServerIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <h4 className="font-medium text-xs">{gt`Home authority`}</h4>
      </div>
      <p className="text-muted-foreground text-2xs">
        {gt`Only the machine recorded as this bot's Home may write its Home files. Re-bind it here to the machine that should own this bot.`}
      </p>
      {mismatchText !== undefined && mismatchText.length > 0 ? (
        <Alert variant="error" size="compact" data-testid="bot-home-authority-mismatch">
          <CircleAlertIcon />
          <AlertDescription>{mismatchText}</AlertDescription>
        </Alert>
      ) : null}
      <div
        data-testid="bot-home-authority-recorded"
        className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border/70 bg-card/60 px-2.5 py-2"
      >
        <span className="text-muted-foreground text-2xs">{gt`Recorded Home today`}</span>
        <span className="min-w-0 break-words font-medium text-xs">
          {recordedMachine !== null
            ? recordedMachine.label
            : recorded.length > 0
              ? gt`Unknown machine`
              : "-"}
        </span>
        {recorded.length > 0 ? (
          <span className="break-all font-mono text-2xs text-muted-foreground">{recorded}</span>
        ) : null}
      </div>
      {canRebind ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="bot-home-authority-expected">{gt`Home machine ID`}</Label>
            <Input
              id="bot-home-authority-expected"
              size="sm"
              font="mono"
              value={expected}
              disabled={busy}
              onChange={(event) => setDraftExpected(event.currentTarget.value)}
            />
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex min-w-40 flex-1 flex-col gap-1">
              <Label>{gt`New Home`}</Label>
              <Select
                items={machineItems}
                value={homeMachineId.length === 0 ? null : homeMachineId}
                onValueChange={(value) => typeof value === "string" && setHomeMachineId(value)}
              >
                <SelectTrigger
                  size="sm"
                  data-testid="bot-home-authority-target"
                  disabled={busy || machineItems.length === 0}
                >
                  <SelectValue placeholder={gt`Choose a machine`} />
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  {machines.map((machine) => (
                    <SelectItem
                      key={machine.environmentId}
                      value={machine.environmentId}
                      disabled={!machine.connected}
                    >
                      {machine.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {btn(gt`Re-bind Home`, () => void rebind(), {
              t: "bot-home-authority-rebind",
              s: "sm",
              d: busy || homeMachineId.length === 0 || expected.trim().length === 0,
            })}
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground text-2xs">
          {gt`Re-binding a Home needs permission to operate this environment.`}
        </p>
      )}
      {error !== null ? <p className="text-destructive text-2xs">{error}</p> : null}
      {notice !== null ? (
        <p className="text-muted-foreground text-2xs" data-testid="bot-home-authority-notice">
          {notice}
        </p>
      ) : null}
      {last !== null ? (
        <p
          data-testid="bot-home-authority-last"
          className="break-all text-muted-foreground text-2xs"
        >
          {gt`Last re-bind: ${{ from: last.previousHomeMachineId ?? "-" }} → ${{ to: last.homeMachineId }}.`}
        </p>
      ) : null}
    </section>
  );
}

function actionTraceChain(action: BotActionTraceView): string {
  return [
    action.operationId ?? "-",
    action.actionId,
    action.commandId ?? "-",
    action.runId ?? "-",
  ].join(" → ");
}

function actionStatusVariant(
  status: BotActionTraceView["status"],
): "secondary" | "warning" | "success" | "error" | "outline" {
  if (status === "pending" || status === "claimed" || status === "accepted") return "secondary";
  if (status === "dispatched_unknown" || status === "frozen_unknown") return "warning";
  if (status === "completed") return "success";
  if (status === "cancelled") return "outline";
  return "error";
}

export function ActionsPanel({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recheck = async (actionId: string) => {
    if (busy !== null) return;
    setBusy(actionId);
    setError(null);
    const result = await useBotsStore.getState().recheckAction(botId, actionId);
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };
  return (
    // prettier-ignore
    <section data-testid="bot-actions-panel" className="flex flex-col gap-3">
      <h3 className="font-medium text-xs">{gt`Actions & Recovery`} ({controller.actions.length})</h3>
      {error !== null ? <p className="text-destructive text-xs">{error}</p> : null}
      {controller.actions.length === 0 ? <p className="text-muted-foreground text-xs">{gt`No actions recorded yet.`}</p> : (
        <ul className="flex flex-col gap-2">
          {controller.actions.map((action) => (
            <li key={action.actionId} data-testid={`bot-action-${action.actionId}`} className="flex flex-col gap-1.5 rounded-lg border border-border/80 bg-background/50 p-3 text-xs">
              <div className="flex flex-wrap items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-col"><span className="truncate font-medium">{action.commandType}</span><span data-testid="bot-action-trace-chain" className="wrap-break-word font-mono text-2xs text-muted-foreground">{actionTraceChain(action)}</span></div>
                <Badge size="sm" variant={actionStatusVariant(action.status)}>{botActionStatusLabel(action.status)}</Badge>
              </div>
              <span className="truncate font-mono text-2xs text-muted-foreground">{action.targetEnvironmentId}{action.targetThreadId === null ? "" : ` · ${action.targetThreadId}`}</span>
              {action.lastError !== null ? <p className="text-destructive text-xs">{action.lastError}</p> : null}
              {action.status === "frozen_unknown" ? <div>{btn(gt`Recheck target receipt`, () => void recheck(action.actionId), { t: `bot-action-recheck-${action.actionId}`, d: busy !== null })}</div> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function UndeliveredResultsPanel({
  controller,
}: {
  readonly controller: BotsControllerState;
}) {
  const gt = useGT();
  const results = controller.undeliveredResults;
  return (
    // prettier-ignore
    <section data-testid="bot-undelivered-results" className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background/50 p-3 text-xs">
      <div className="flex items-center gap-2"><InboxIcon aria-hidden className="size-3.5 text-muted-foreground" /><h4 className="font-medium text-xs">{gt`Results that never arrived`}</h4><Badge size="sm" variant="secondary">{results.length}</Badge></div>
      {results.length === 0 ? <p className="text-muted-foreground text-2xs">{gt`Every finished result reached its chat.`}</p> : (
        <ul className="flex flex-col gap-2">
          {results.map((result) => {
            const body = botUndeliveredResultBody(result);
            return (
              <li key={result.outcomeId} data-testid={`bot-undelivered-${result.outcomeId}`} className="flex flex-col gap-1 rounded-md border border-border/70 bg-card/60 p-2.5">
                <div className="flex flex-wrap items-center gap-1.5"><Badge size="sm" variant={result.deliveryState === "owed" ? "warning" : "error"}>{botUndeliveredDeliveryLabel(result.deliveryState)}</Badge></div>
                {body === null ? <p className="text-muted-foreground text-2xs">{gt`No result text was kept.`}</p> : <p className="whitespace-pre-wrap break-words">{body}</p>}
                {result.errorCode === null ? null : <p className="font-mono text-2xs text-muted-foreground">{result.errorCode}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function DiagnosticsDisclosure({
  controller,
  botId,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
}) {
  const gt = useGT();
  const selectedBot = controller.selectedBot;
  return (
    // prettier-ignore
    <details data-testid="bot-diagnostics" className="group rounded-xl border border-border bg-card px-3 py-2 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground [&::-webkit-details-marker]:hidden"><ServerIcon aria-hidden className="size-3.5" /><span className="min-w-0 flex-1">{gt`Diagnostics`}</span><ChevronDownIcon aria-hidden className="size-3.5 shrink-0 transition-transform group-open:rotate-180" /></summary>
      <div className="mt-3 flex flex-col gap-3">
        <dl className="grid gap-1.5 text-2xs sm:grid-cols-2">
          <div className="flex min-w-0 gap-1.5"><dt className="text-muted-foreground">{gt`Bot ID`}</dt><dd className="truncate font-mono">{botId}</dd></div>
          <div className="flex min-w-0 gap-1.5"><dt className="text-muted-foreground">{gt`Template`}</dt><dd className="truncate">{selectedBot?.templateId ?? gt`Blank`}</dd></div>
          <div className="flex min-w-0 gap-1.5"><dt className="text-muted-foreground">{gt`Epoch`}</dt><dd className="tabular-nums">{controller.coordinatorState?.activeEpoch ?? selectedBot?.activeEpoch ?? "-"}</dd></div>
          <div className="flex min-w-0 gap-1.5 sm:col-span-2"><dt className="text-muted-foreground">{gt`Backup manifest digest`}</dt><dd className="truncate font-mono">{controller.backupManifest?.manifestDigest ?? "-"}</dd></div>
        </dl>
        <ActionsPanel controller={controller} botId={botId} />
      </div>
    </details>
  );
}

export function BotMachineSection({
  controller,
  bot,
  environmentId,
  machines,
  pendingAction = null,
  includeAuthority = true,
  includeDiagnostics = true,
  includeUndelivered = true,
}: {
  readonly controller: BotsControllerState;
  readonly bot: BotRecord;
  readonly environmentId: EnvironmentId | null;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly pendingAction?: string | null;
  readonly includeAuthority?: boolean;
  readonly includeDiagnostics?: boolean;
  readonly includeUndelivered?: boolean;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rebindOpen, setRebindOpen] = useState(false);
  const coordinator =
    controller.coordinatorState?.botId === bot.botId ? controller.coordinatorState : null;
  const recovering = coordinator?.status === "recovering";
  const confirmRecovery = async () => {
    if (coordinator === null || busy !== null) return;
    const target = resolveReconfirmTargetMachineId({
      activeMachineId: coordinator.activeMachineId,
      localEnvironmentId: controller.environmentId,
      selectedTargetEnvironmentId: coordinator.activeMachineId,
    });
    if (target === null) return;
    setBusy("reconfirm");
    setError(null);
    const result = await useBotsStore.getState().reconfirmCoordinator(bot.botId, {
      targetEnvironmentId: target,
      expectedEpoch: coordinator.activeEpoch,
    });
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };
  const cancelRecovery = async () => {
    if (coordinator === null || coordinator.pendingSwitchId === null || busy !== null) return;
    setBusy("cancel");
    setError(null);
    const result = await useBotsStore
      .getState()
      .cancelSwitch(bot.botId, coordinator.pendingSwitchId);
    setBusy(null);
    if (!result.ok) setError(result.error.message);
  };
  return (
    // prettier-ignore
    <div className="flex flex-col gap-4" data-testid="bot-machine-section">
      <MachinePanel controller={controller} botId={bot.botId} machines={machines} />
      {recovering && coordinator !== null ? (
        <section data-testid="bot-recovering-card" className="flex flex-col gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs">
          <div className="flex items-center gap-2"><CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" /><h3 className="font-medium text-xs">{gt`Recovering: confirm before this Bot continues`}</h3></div>
          <p className="text-muted-foreground text-2xs">{gt`A move to ${{ machine: coordinator.activeMachineId }} is waiting for your confirmation.`}</p>
          {error === null ? null : <p className="text-destructive text-2xs">{error}</p>}
          <div className="flex flex-wrap gap-2">
            {btn(gt`Confirm recovery`, () => void confirmRecovery(), { t: "bot-recovering-confirm", v: "default", d: busy !== null })}
            {btn(gt`Cancel switch`, () => void cancelRecovery(), { t: "bot-recovering-cancel", d: busy !== null || coordinator.pendingSwitchId === null })}
            {btn(gt`Re-bind Home`, () => setRebindOpen(true), { t: "bot-recovering-rebind", d: busy !== null })}
          </div>
        </section>
      ) : null}
      {includeAuthority ? <div className={cn(rebindOpen && "rounded-xl ring-1 ring-foreground/20")}><HomeAuthorityPanel controller={controller} botId={bot.botId} environmentId={environmentId} machines={machines} /></div> : null}
      {includeUndelivered ? <UndeliveredResultsPanel controller={controller} /> : null}
      {includeDiagnostics ? <DiagnosticsDisclosure controller={controller} botId={bot.botId} /> : null}
      {pendingAction === null ? null : <span className="sr-only">{pendingAction}</span>}
    </div>
  );
}

export function BotMachineAuthorityPanel({
  controller,
  bot,
  environmentId,
  machines,
  pendingAction = null,
  onPause,
  onCopy,
  onDelete,
  includeAuthority = true,
  includeDiagnostics = true,
  includeUndelivered = true,
}: {
  readonly controller: BotsControllerState;
  readonly bot?: BotRecord;
  readonly environmentId?: EnvironmentId | null;
  readonly machines?: ReadonlyArray<BotMachineOption>;
  readonly pendingAction?: string | null;
  readonly onPause?: (() => void) | undefined;
  readonly onCopy?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
  readonly includeAuthority?: boolean;
  readonly includeDiagnostics?: boolean;
  readonly includeUndelivered?: boolean;
}) {
  const storeMachines = useBotsSelector((state) => state.machines);
  const selectedBot = bot ?? controller.selectedBot;
  if (selectedBot === null) return null;
  const resolvedEnvironmentId =
    environmentId === undefined ? controller.environmentId : environmentId;
  const resolvedMachines = machines ?? storeMachines;
  return (
    <div className="flex flex-col gap-4" data-testid="bot-machine-authority-panel">
      <BotGeneralPanel
        bot={selectedBot}
        environmentId={resolvedEnvironmentId}
        pendingAction={pendingAction}
        onPause={onPause}
        onCopy={onCopy}
        onDelete={onDelete}
      />
      <BotOrganizationPanel
        controller={controller}
        bot={selectedBot}
        disabled={pendingAction !== null}
      />
      <BotMachineSection
        controller={controller}
        bot={selectedBot}
        environmentId={resolvedEnvironmentId}
        machines={resolvedMachines}
        pendingAction={pendingAction}
        includeAuthority={includeAuthority}
        includeDiagnostics={includeDiagnostics}
        includeUndelivered={includeUndelivered}
      />
    </div>
  );
}
