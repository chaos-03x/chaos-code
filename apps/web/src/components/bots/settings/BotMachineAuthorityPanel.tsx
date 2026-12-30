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
  MoreVertical,
  PinIcon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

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
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "../../ui/empty";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { SaveMark, useSaveFeedback } from "../../settings/SaveFeedback";
import { useBotDraftDiscard, useBotDraftRegistration } from "../botDraftGuard";
import {
  BotMascotChoiceButton,
  BotPanelFieldRow,
  BotPanelList,
  BotPanelSection,
  BotSegmentedChoice,
  BotStatusDotText,
  type BotSegmentedChoiceOption,
  type BotStatusTone,
} from "../botPanelPrimitives";
import { BotMachineSwitcher, resolveReconfirmTargetMachineId } from "../BotMachineSwitcher";
import { BotModelDefaultsEditor, type BotModelDefaultsSaveInput } from "./BotModelDefaultsEditor";
import { useSerializedFieldSave } from "./useSerializedFieldSave";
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
    readonly v?: "ghost" | "ghost-muted" | "ghost-destructive" | "secondary" | "default";
    readonly s?: "micro" | "sm";
  },
): ReactNode {
  return (
    <Button
      size={opts?.s ?? "micro"}
      variant={opts?.v ?? "ghost-muted"}
      disabled={opts?.d === true}
      data-testid={opts?.t}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

type SoulLoadState = "loading" | "loaded" | "missing" | "error";

function normalizeMascot(value: string): string {
  const trimmed = value.trim();
  return trimmed.length === 0 ? "" : trimmed;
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

type MascotModeChoice = "star-c" | BotMascotMaterial;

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
  const mascotChoice: MascotModeChoice = isBrandStarC
    ? "star-c"
    : appearance.kind === "plush"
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
      dataTestId: "bot-general-mascot-preset-star-c",
    },
    ...BOT_MASCOT_MATERIALS.map((material) => ({
      value: material,
      label: botMascotMaterialLabel(gt, material),
      dataTestId: `bot-general-mascot-material-${material}`,
    })),
  ];
  return (
    <div className="flex flex-wrap items-start gap-3">
      <div className="flex size-16 items-center justify-center rounded-xl bg-muted/40">
        <BotMascot mascot={mascot} size={52} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <BotSegmentedChoice<MascotModeChoice>
          ariaLabel={gt`Official mascot`}
          options={mascotChoiceOptions}
          value={mascotChoice}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === "star-c") {
              onSelect(BOT_MASCOT_STAR_C_TOKEN);
              return;
            }
            chooseMaterial(next);
          }}
        />
        {!isBrandStarC ? (
          <>
            <div role="group" aria-label={gt`Mascot shape`} className="flex flex-wrap gap-1">
              {BOT_MASCOT_SHAPES.map((shape) => {
                const selected = appearance.shape === shape.id;
                return (
                  <BotMascotChoiceButton
                    key={shape.id}
                    variant="shape"
                    selected={selected}
                    disabled={disabled}
                    ariaLabel={botMascotShapeLabel(gt, shape.id)}
                    dataTestId={`bot-general-mascot-shape-${shape.id}`}
                    onClick={() => chooseShape(shape.id)}
                  >
                    <BotMascot
                      appearance={{
                        kind: shapePickerKind,
                        shape: shape.id,
                        glaze: appearance.glaze,
                      }}
                      size={24}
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
                const selected = appearance.glaze === glaze.id;
                const label = botMascotGlazeLabel(gt, glaze.id);
                return (
                  <BotMascotChoiceButton
                    key={glaze.id}
                    variant="glaze"
                    selected={selected}
                    disabled={disabled}
                    ariaLabel={label}
                    dataTestId={`bot-general-mascot-glaze-${glaze.id}`}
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
  readonly error: string | null;
  readonly resetKey: number;
  readonly onSave: (changes: BotModelDefaultsSaveInput) => Promise<boolean>;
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
        scopeKey={`${environmentId}:${bot.botId}`}
        botDefaultModelSelection={saved.botDefaultModelSelection}
        workerDefaultModelSelection={saved.workerDefaultModelSelection}
        instanceEntries={instanceEntries}
        modelOptionsByInstance={modelOptionsByInstance}
        editable={editable}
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
  const nameSave = useSaveFeedback();
  const mascotSave = useSaveFeedback();
  const emojiSave = useSaveFeedback();
  const purposeSave = useSaveFeedback();
  const [name, setName] = useState(bot.name);
  const [savedName, setSavedName] = useState(bot.name);
  const [mascot, setMascot] = useState(bot.mascot ?? "");
  const [savedMascot, setSavedMascot] = useState(bot.mascot ?? "");
  const [purpose, setPurpose] = useState("");
  const [savedPurpose, setSavedPurpose] = useState("");
  const [soulLoadState, setSoulLoadState] = useState<SoulLoadState>("loading");
  const [soulLoadError, setSoulLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [purposeError, setPurposeError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyName, setCopyName] = useState(`${bot.name} copy`);
  const [copyIncludeMemory, setCopyIncludeMemory] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const scopeKey = `${environmentId ?? ""}:${bot.botId}`;
  const activeScopeKeyRef = useRef(scopeKey);
  const mountedRef = useRef(true);
  const nameDraftRef = useRef(bot.name);
  const nameDraftSeqRef = useRef(0);
  const soulLoadStateRef = useRef<SoulLoadState>("loading");
  const soulContentRef = useRef<string | null>(null);
  const soulRevisionRef = useRef<number | null>(null);
  const soulReadSeqRef = useRef(0);
  const purposeDraftRef = useRef("");
  const purposeDraftSeqRef = useRef(0);
  const modelDefaultsRequestSeqRef = useRef<Record<string, number>>({});
  const isScopeCurrent = (expectedScopeKey: string): boolean => {
    if (!mountedRef.current || activeScopeKeyRef.current !== expectedScopeKey) return false;
    if (environmentId === null) return false;
    const current = useBotsStore.getState().controller;
    return (
      current.environmentId !== null && String(current.environmentId) === String(environmentId)
    );
  };
  const updateSoulLoadState = (next: SoulLoadState): void => {
    soulLoadStateRef.current = next;
    setSoulLoadState(next);
  };
  const trackFieldSave = (
    feedback: ReturnType<typeof useSaveFeedback>,
    pending: Promise<boolean>,
    expectedScopeKey: string,
  ): Promise<boolean> => {
    const guarded = pending.then((saved) => {
      if (!isScopeCurrent(expectedScopeKey)) {
        feedback.track(undefined);
        return false;
      }
      return saved;
    });
    feedback.track(guarded);
    return guarded;
  };
  const purposeBaselineReady = (): boolean =>
    soulLoadStateRef.current === "missing" ||
    (soulLoadStateRef.current === "loaded" && soulRevisionRef.current !== null);

  const applyCommittedName = (
    saved: string,
    sent: string,
    context: { readonly scopeKey: string },
  ) => {
    if (!isScopeCurrent(context.scopeKey)) return;
    setSavedName(saved);
    if (nameDraftRef.current.trim() === sent) {
      nameDraftRef.current = saved;
      setName(saved);
    }
  };
  const applyCommittedMascot = (
    saved: string,
    sent: string,
    context: { readonly scopeKey: string },
  ) => {
    if (!isScopeCurrent(context.scopeKey)) return;
    setSavedMascot(saved);
    setMascot((current) => (normalizeMascot(current) === sent ? saved : current));
  };

  const nameField = useSerializedFieldSave<string>({
    scopeKey,
    initial: savedName,
    same: (left, right) => left === right,
    isScopeCurrent,
    save: async (value, context) => {
      if (environmentId === null) return { ok: false, kind: "stale" };
      const token = useBotsStore.getState().captureBotRequestToken({ environmentId });
      if (!useBotsStore.getState().isBotRequestTokenCurrent(token)) {
        return { ok: false, kind: "stale" };
      }
      const result = await useBotsStore.getState().updateBot({
        botId: bot.botId,
        name: value,
      });
      if (
        !isScopeCurrent(context.scopeKey) ||
        !useBotsStore.getState().isBotRequestTokenCurrent(token)
      ) {
        return { ok: false, kind: "stale" };
      }
      if (!result.ok) return { ok: false, kind: result.error.kind, message: result.error.message };
      return { ok: true, saved: result.value.name };
    },
    onCommitted: applyCommittedName,
    onSaved: applyCommittedName,
  });

  const mascotField = useSerializedFieldSave<string>({
    scopeKey,
    initial: normalizeMascot(savedMascot),
    same: (left, right) => left === right,
    isScopeCurrent,
    save: async (value, context) => {
      if (environmentId === null) return { ok: false, kind: "stale" };
      const token = useBotsStore.getState().captureBotRequestToken({ environmentId });
      if (!useBotsStore.getState().isBotRequestTokenCurrent(token)) {
        return { ok: false, kind: "stale" };
      }
      const result = await useBotsStore.getState().updateBot({
        botId: bot.botId,
        mascot: value.length === 0 ? null : value,
      });
      if (
        !isScopeCurrent(context.scopeKey) ||
        !useBotsStore.getState().isBotRequestTokenCurrent(token)
      ) {
        return { ok: false, kind: "stale" };
      }
      if (!result.ok) return { ok: false, kind: result.error.kind, message: result.error.message };
      return { ok: true, saved: normalizeMascot(result.value.mascot ?? "") };
    },
    onCommitted: applyCommittedMascot,
    onSaved: applyCommittedMascot,
  });

  const purposeField = useSerializedFieldSave<string>({
    scopeKey,
    initial: savedPurpose,
    same: (left, right) => left === right,
    isScopeCurrent,
    save: async (value, context) => {
      if (environmentId === null || !purposeBaselineReady()) {
        return { ok: false, kind: "stale" };
      }
      const token = useBotsStore.getState().captureBotRequestToken({ environmentId });
      if (!useBotsStore.getState().isBotRequestTokenCurrent(token)) {
        return { ok: false, kind: "stale" };
      }
      const baseVersion = soulRevisionRef.current;
      const result = await resolveBotRpcInvoker(environmentId).homeFileWrite(bot.botId, {
        path: "SOUL.md",
        content: withSoulGoal(soulContentRef.current, value),
        ...(baseVersion === null ? {} : { baseVersion }),
      });
      if (
        !isScopeCurrent(context.scopeKey) ||
        !useBotsStore.getState().isBotRequestTokenCurrent(token)
      ) {
        return { ok: false, kind: "stale" };
      }
      if (!result.ok) return { ok: false, kind: result.error.kind, message: result.error.message };
      soulContentRef.current = result.value.content;
      soulRevisionRef.current = result.value.revision;
      if (soulLoadStateRef.current === "missing") soulLoadStateRef.current = "loaded";
      return { ok: true, saved: value };
    },
    onCommitted: (saved, _sent, context) => {
      if (!isScopeCurrent(context.scopeKey)) return;
      setSavedPurpose(saved);
    },
    onSaved: (saved, _sent, context) => {
      if (!isScopeCurrent(context.scopeKey)) return;
      updateSoulLoadState("loaded");
      setSoulLoadError(null);
      setSavedPurpose(saved);
      setConflict(null);
      setPurposeError(null);
    },
    onFailed: (_sent, failure, context) => {
      if (!isScopeCurrent(context.scopeKey)) return;
      if (failure.kind === "stale") return;
      if (failure.kind === "conflict") {
        setConflict(failure.message ?? gt`SOUL.md changed elsewhere.`);
      } else {
        setPurposeError(failure.message ?? gt`Could not save this Bot's purpose.`);
      }
    },
  });

  const profileDirty =
    name.trim() !== savedName ||
    mascot.trim() !== savedMascot.trim() ||
    purpose !== savedPurpose ||
    nameField.uncertain ||
    mascotField.uncertain ||
    purposeField.uncertain ||
    nameField.hasPending() ||
    mascotField.hasPending() ||
    purposeField.hasPending();
  const sourceModelDefaults = botModelDefaultsFromRecord(bot);
  const [savedModelDefaultsState, setSavedModelDefaultsState] = useState(() => ({
    botId: bot.botId,
    source: sourceModelDefaults,
    values: sourceModelDefaults,
  }));
  const sameSourceModelDefaults = (
    left: typeof sourceModelDefaults,
    right: typeof sourceModelDefaults,
  ): boolean =>
    sameBotModelSelection(left.botDefaultModelSelection, right.botDefaultModelSelection) &&
    sameBotModelSelection(left.workerDefaultModelSelection, right.workerDefaultModelSelection);
  const savedModelDefaultsMatchSource =
    savedModelDefaultsState.botId === bot.botId &&
    sameSourceModelDefaults(savedModelDefaultsState.source, sourceModelDefaults);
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

  /* oxlint-disable react/set-state-in-effect, react/exhaustive-effect-dependencies, t3code/no-unreasoned-state-sync -- loads SOUL.md and resets the purpose baseline for the active Bot/environment scope */
  useEffect(() => {
    mountedRef.current = true;
    activeScopeKeyRef.current = scopeKey;
    nameSave.track(undefined);
    mascotSave.track(undefined);
    emojiSave.track(undefined);
    purposeSave.track(undefined);
    if (environmentId === null) {
      updateSoulLoadState("loading");
      return () => {
        mountedRef.current = false;
      };
    }
    const readScopeKey = `${environmentId}:${bot.botId}`;
    const seq = ++soulReadSeqRef.current;
    const draftAtStart = purposeDraftSeqRef.current;
    updateSoulLoadState("loading");
    setSoulLoadError(null);
    soulContentRef.current = null;
    soulRevisionRef.current = null;
    purposeDraftRef.current = "";
    setPurpose("");
    setSavedPurpose("");
    purposeField.reset("");
    setPurposeError(null);
    setConflict(null);
    void resolveBotRpcInvoker(environmentId)
      .homeFileRead(bot.botId, "SOUL.md")
      .then((result) => {
        if (seq !== soulReadSeqRef.current || !isScopeCurrent(readScopeKey)) return;
        if (result.ok) {
          const goal = soulGoal(result.value.content);
          soulContentRef.current = result.value.content;
          soulRevisionRef.current = result.value.revision;
          updateSoulLoadState("loaded");
          setSoulLoadError(null);
          setSavedPurpose(goal);
          purposeField.reset(goal);
          if (purposeDraftSeqRef.current === draftAtStart) {
            purposeDraftRef.current = goal;
            setPurpose(goal);
          }
        } else if (result.error.kind === "not_found") {
          soulContentRef.current = null;
          soulRevisionRef.current = null;
          updateSoulLoadState("missing");
          setSoulLoadError(null);
          setSavedPurpose("");
          purposeField.reset("");
          if (purposeDraftSeqRef.current === draftAtStart) {
            purposeDraftRef.current = "";
            setPurpose("");
          }
        } else {
          updateSoulLoadState("error");
          setSoulLoadError(result.error.message);
        }
      });
    return () => {
      mountedRef.current = false;
      if (soulReadSeqRef.current === seq) soulReadSeqRef.current += 1;
    };
  }, [bot.botId, environmentId]);
  /* oxlint-enable react/set-state-in-effect, react/exhaustive-effect-dependencies, t3code/no-unreasoned-state-sync */

  useBotDraftRegistration({
    environmentId,
    botId: bot.botId,
    kind: "profile",
    dirty: profileDirty || modelDefaultsDirty,
  });
  useBotDraftDiscard(environmentId, bot.botId, () => {
    nameDraftRef.current = savedName;
    setName(savedName);
    nameField.reset(savedName);
    setMascot(savedMascot);
    mascotField.reset(normalizeMascot(savedMascot));
    purposeDraftRef.current = savedPurpose;
    setPurpose(savedPurpose);
    purposeField.reset(savedPurpose);
    setConflict(null);
    setError(null);
    setNameError(null);
    setPurposeError(null);
    setCopyError(null);
    setModelDefaultsError(null);
    setModelDefaultsDirty(false);
    setModelDefaultsResetKey((key) => key + 1);
  });

  const reloadPurpose = async (options?: { readonly replaceDraft?: boolean }) => {
    if (environmentId === null || busy !== null) return;
    const readScopeKey = `${environmentId}:${bot.botId}`;
    const seq = ++soulReadSeqRef.current;
    const draftAtStart = purposeDraftSeqRef.current;
    const draftDirtyAtStart = purpose !== savedPurpose;
    const replaceDraftAtStart = options?.replaceDraft === true;
    setBusy("reload-purpose");
    setError(null);
    setConflict(null);
    setPurposeError(null);
    updateSoulLoadState("loading");
    setSoulLoadError(null);
    const result = await resolveBotRpcInvoker(environmentId).homeFileRead(bot.botId, "SOUL.md");
    if (seq !== soulReadSeqRef.current || !isScopeCurrent(readScopeKey)) return;
    setBusy(null);
    const applyDraft =
      (replaceDraftAtStart || !draftDirtyAtStart) && purposeDraftSeqRef.current === draftAtStart;
    if (!result.ok) {
      if (result.error.kind === "not_found") {
        soulContentRef.current = null;
        soulRevisionRef.current = null;
        updateSoulLoadState("missing");
        setSoulLoadError(null);
        setSavedPurpose("");
        purposeField.reset("");
        if (applyDraft) {
          purposeDraftRef.current = "";
          setPurpose("");
        }
        return;
      }
      updateSoulLoadState("error");
      setSoulLoadError(result.error.message);
      return;
    }
    const goal = soulGoal(result.value.content);
    soulContentRef.current = result.value.content;
    soulRevisionRef.current = result.value.revision;
    updateSoulLoadState("loaded");
    setSoulLoadError(null);
    setSavedPurpose(goal);
    purposeField.reset(goal);
    if (applyDraft) {
      purposeDraftRef.current = goal;
      setPurpose(goal);
    }
  };

  const commitName = (raw?: string): Promise<boolean> => {
    const nextName = (raw ?? nameDraftRef.current).trim();
    if (nextName.length === 0) {
      setNameError(gt`Name is required.`);
      return Promise.resolve(false);
    }
    setNameError(null);
    if (!nameField.needsSave(nextName)) return Promise.resolve(true);
    const pending = nameField.request(nextName);
    return trackFieldSave(nameSave, pending, scopeKey);
  };

  const commitPurpose = (): Promise<boolean> => {
    if (environmentId === null || !purposeBaselineReady()) return Promise.resolve(false);
    const latestPurpose = purposeDraftRef.current;
    if (!purposeField.needsSave(latestPurpose)) {
      setPurposeError(null);
      setConflict(null);
      return Promise.resolve(true);
    }
    setPurposeError(null);
    setConflict(null);
    const pending = purposeField.request(latestPurpose);
    return trackFieldSave(purposeSave, pending, scopeKey);
  };

  const commitMascot = (
    nextValue: string,
    feedback: ReturnType<typeof useSaveFeedback>,
  ): Promise<boolean> => {
    const nextMascot = normalizeMascot(nextValue);
    if (!mascotField.needsSave(nextMascot)) return Promise.resolve(true);
    const pending = mascotField.request(nextMascot);
    return trackFieldSave(feedback, pending, scopeKey);
  };

  const saveModelDefaults = async (changes: BotModelDefaultsSaveInput): Promise<boolean> => {
    if (
      environmentId === null ||
      busy !== null ||
      pendingAction !== null ||
      !canOperateModelDefaults
    ) {
      return false;
    }
    const touchedFields = [
      ...(changes.botDefaultModelSelection === undefined ? [] : ["bot"]),
      ...(changes.workerDefaultModelSelection === undefined ? [] : ["worker"]),
    ];
    const fieldKey = touchedFields.length === 0 ? "none" : touchedFields.join("+");
    const requestSeq = (modelDefaultsRequestSeqRef.current[fieldKey] ?? 0) + 1;
    modelDefaultsRequestSeqRef.current[fieldKey] = requestSeq;
    const requestScopeKey = `${environmentId}:${bot.botId}`;
    const token = useBotsStore.getState().captureBotRequestToken({
      environmentId,
      resourceKey: `bots.modelDefaults:${fieldKey}`,
    });
    if (!useBotsStore.getState().isBotRequestTokenCurrent(token)) return false;
    setModelDefaultsError(null);
    const result = await updateBotModelDefaults({
      environmentId,
      input: { botId: bot.botId, ...changes },
    });
    if (
      modelDefaultsRequestSeqRef.current[fieldKey] !== requestSeq ||
      !isScopeCurrent(requestScopeKey) ||
      !useBotsStore.getState().isBotRequestTokenCurrent(token)
    ) {
      return false;
    }
    if (result._tag !== "Success") {
      setModelDefaultsError(atomCommandFailureMessage(result));
      return false;
    }
    const receiptDefaults = botModelDefaultsFromUpdateValue(result.value);
    if (receiptDefaults === null) {
      setModelDefaultsError(gt`The environment did not return the saved model defaults.`);
      return false;
    }
    setSavedModelDefaultsState((previous) => {
      const previousMatchesSource =
        previous.botId === bot.botId &&
        sameSourceModelDefaults(previous.source, sourceModelDefaults);
      const previousValues = previousMatchesSource ? previous.values : sourceModelDefaults;
      const nextValues = {
        botDefaultModelSelection:
          changes.botDefaultModelSelection === undefined
            ? previousValues.botDefaultModelSelection
            : receiptDefaults.botDefaultModelSelection,
        workerDefaultModelSelection:
          changes.workerDefaultModelSelection === undefined
            ? previousValues.workerDefaultModelSelection
            : receiptDefaults.workerDefaultModelSelection,
      };
      if (previousMatchesSource && sameSourceModelDefaults(previous.values, nextValues)) {
        return previous;
      }
      return {
        botId: bot.botId,
        source: sourceModelDefaults,
        values: nextValues,
      };
    });
    void useBotsStore.getState().refreshSelectedBot();
    return true;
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
  const statusForDraft = (
    status: ReturnType<typeof useSaveFeedback>["status"],
    matchesCommitted: boolean,
    uncertain: boolean,
  ): ReturnType<typeof useSaveFeedback>["status"] => {
    if (status === "failed" && matchesCommitted && !uncertain) return "idle";
    if (status === "saved" && (!matchesCommitted || uncertain)) return "idle";
    return status;
  };
  const nameStatus = statusForDraft(
    nameSave.status,
    name.trim() === savedName,
    nameField.uncertain,
  );
  const mascotStatus = statusForDraft(
    mascotSave.status,
    mascot.trim() === savedMascot.trim(),
    mascotField.uncertain,
  );
  const emojiStatus = statusForDraft(
    emojiSave.status,
    mascot.trim() === savedMascot.trim(),
    mascotField.uncertain,
  );
  const purposeStatus = statusForDraft(
    purposeSave.status,
    purpose === savedPurpose,
    purposeField.uncertain,
  );
  return (
    <section className="flex flex-col" data-testid="bot-general-panel">
      <BotPanelSection
        title={gt`Profile`}
        actions={
          <>
            {busy === "reload-purpose" || soulLoadState === "loading" ? (
              <Spinner size="xs" tone="muted" />
            ) : null}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`More actions`}
                    data-testid="bot-general-more"
                  />
                }
              >
                <MoreVertical />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem
                  data-testid="bot-general-toggle-status"
                  disabled={disabled}
                  onClick={() => void togglePaused()}
                >
                  {bot.status === "active" ? gt`Pause` : gt`Resume`}
                </MenuItem>
                <MenuItem data-testid="bot-general-copy" disabled={disabled} onClick={openCopy}>
                  {gt`Copy`}
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  variant="destructive"
                  data-testid="bot-general-delete"
                  disabled={disabled}
                  onClick={() => void deleteBot()}
                >
                  {gt`Delete`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        }
        className="flex flex-col gap-2"
      >
        {error !== null ? (
          <Alert variant="error" size="compact" data-testid="bot-general-error">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {conflict !== null ? (
          <Alert variant="error" size="compact" data-testid="bot-general-purpose-conflict">
            <AlertDescription>
              {gt`This file changed elsewhere. Your purpose draft was kept and was not overwritten.`}
              <span className="block text-2xs">{conflict}</span>
            </AlertDescription>
            <AlertAction>
              <Button
                size="micro"
                variant="ghost-muted"
                disabled={disabled}
                data-testid="bot-general-purpose-reload"
                onClick={() => void reloadPurpose({ replaceDraft: true })}
              >
                {gt`Reload latest`}
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
        <BotPanelList>
          <div className="flex flex-col gap-2 px-2.5 py-2">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-muted-foreground text-xs">{gt`Avatar`}</span>
                <SaveMark
                  status={mascotStatus}
                  onRetry={() => void commitMascot(mascot, mascotSave)}
                />
              </div>
              <MascotPicker
                mascot={mascot}
                disabled={disabled}
                onSelect={(next) => {
                  setMascot(next);
                  void commitMascot(next, mascotSave);
                }}
              />
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="bot-general-name">{gt`Name`}</Label>
                  <SaveMark status={nameStatus} onRetry={() => void commitName()} />
                </div>
                <Input
                  id="bot-general-name"
                  value={name}
                  disabled={disabled}
                  maxLength={64}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    nameDraftSeqRef.current += 1;
                    nameDraftRef.current = next;
                    nameSave.track(undefined);
                    setName(next);
                    setNameError(null);
                  }}
                  onBlur={() => void commitName()}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void commitName();
                    }
                  }}
                />
                {nameError !== null ? (
                  <p role="alert" className="text-destructive text-2xs">
                    {nameError}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="bot-general-mascot">{gt`Custom emoji`}</Label>
                  <SaveMark
                    status={emojiStatus}
                    onRetry={() => void commitMascot(mascot, emojiSave)}
                  />
                </div>
                <Input
                  id="bot-general-mascot"
                  value={parseBotMascot(mascot, bot.botId).customEmoji ?? ""}
                  disabled={disabled}
                  maxLength={32}
                  placeholder={gt`Optional emoji`}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    if (next.trim().length === 0) {
                      const appearance = parseBotMascot(mascot, bot.botId);
                      setMascot(
                        serializeBotMascot({
                          kind: appearance.kind,
                          shape: appearance.shape,
                          glaze: appearance.glaze,
                        }),
                      );
                      return;
                    }
                    setMascot(next);
                  }}
                  onBlur={() => void commitMascot(mascot, emojiSave)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void commitMascot(mascot, emojiSave);
                    }
                  }}
                />
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-1.5 px-2.5 py-2">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="bot-general-purpose">{gt`Purpose`}</Label>
              <SaveMark status={purposeStatus} onRetry={() => void commitPurpose()} />
            </div>
            <Textarea
              id="bot-general-purpose"
              rows={3}
              value={purpose}
              disabled={disabled || soulLoadState === "loading"}
              placeholder={gt`What is this bot responsible for?`}
              onChange={(event) => {
                const next = event.currentTarget.value;
                purposeDraftSeqRef.current += 1;
                purposeDraftRef.current = next;
                purposeSave.track(undefined);
                setPurpose(next);
                setPurposeError(null);
              }}
              onBlur={() => void commitPurpose()}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  void commitPurpose();
                }
              }}
            />
            {soulLoadState === "error" ? (
              <Alert variant="error" size="compact" data-testid="bot-general-purpose-load-error">
                <AlertDescription>
                  {soulLoadError ?? gt`Could not load this Bot's purpose.`}
                </AlertDescription>
                <AlertAction>
                  <Button
                    type="button"
                    size="micro"
                    variant="ghost-muted"
                    disabled={disabled}
                    data-testid="bot-general-purpose-retry-read"
                    onClick={() => void reloadPurpose()}
                  >
                    {gt`Retry`}
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}
            {purposeError !== null ? (
              <p role="alert" className="text-destructive text-2xs">
                {purposeError}
              </p>
            ) : null}
          </div>
        </BotPanelList>
      </BotPanelSection>
      {environmentId === null ? (
        <BotModelDefaultsEditor
          key={modelDefaultsResetKey}
          scopeKey={`unscoped:${bot.botId}`}
          botDefaultModelSelection={savedModelDefaults.botDefaultModelSelection}
          workerDefaultModelSelection={savedModelDefaults.workerDefaultModelSelection}
          instanceEntries={[]}
          modelOptionsByInstance={new Map()}
          editable={false}
          saving={false}
          onSave={() => false}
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
          error={modelDefaultsError}
          resetKey={modelDefaultsResetKey}
          onSave={saveModelDefaults}
          onDirtyChange={setModelDefaultsDirty}
        />
      )}
      <Dialog open={copyOpen} onOpenChange={(open) => !busy && setCopyOpen(open)}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>{gt`Copy Bot`}</DialogTitle>
            <DialogDescription>{gt`Create an independent copy of ${{ name: bot.name }}.`}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 px-6 pb-4">
            {copyError !== null ? (
              <Alert variant="error" size="compact">
                <AlertDescription>{copyError}</AlertDescription>
              </Alert>
            ) : null}
            <Input
              id="bot-copy-name"
              value={copyName}
              disabled={busy === "copy"}
              onChange={(event) => setCopyName(event.currentTarget.value)}
            />
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>{gt`Include memory`}</span>
              <Switch
                checked={copyIncludeMemory}
                disabled={busy === "copy"}
                onCheckedChange={setCopyIncludeMemory}
              />
            </label>
          </div>
          <DialogFooter>
            {btn(gt`Cancel`, () => setCopyOpen(false), { d: busy === "copy" })}
            {btn(gt`Create copy`, () => void submitCopy(), {
              v: "default",
              t: "bot-copy-submit",
              d: busy === "copy" || copyName.trim().length === 0,
            })}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </section>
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
    <BotPanelSection
      data-testid="bot-folders-panel"
      title={gt`Organization`}
      showHeading={false}
      className="flex flex-col gap-2"
    >
      <p className="px-2.5 text-muted-foreground text-2xs">
        {gt`Pin this Bot or group it in a folder in the sidebar.`}
      </p>
      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <BotPanelList>
        <div className="flex flex-wrap items-center gap-2 px-2.5 py-2">
          <Button
            size="sm"
            variant={pinned ? "secondary" : "ghost-muted"}
            disabled={isBusy}
            data-testid="bot-pin-toggle"
            onClick={() => void setPinned(!pinned)}
          >
            <PinIcon />
            {pinned ? gt`Pinned` : gt`Pin`}
          </Button>
          <Select
            items={folderItems}
            value={bot.folderId ?? ""}
            onValueChange={(value) =>
              typeof value === "string" &&
              void setFolder(value.length === 0 ? null : (value as BotFolderId))
            }
          >
            <SelectTrigger size="sm" data-testid="bot-bot-folder-select" className="min-w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {folderItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {folders.length === 0 ? (
          <Empty size="compact" className="min-h-0">
            <EmptyHeader>
              <EmptyTitle>{gt`No folders`}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="flex flex-col divide-y divide-border/50">
            {folders.map((folder) => (
              <li
                key={folder.folderId}
                data-testid={`bot-folder-row-${folder.folderId}`}
                className="flex min-w-0 flex-wrap items-center gap-2 px-2.5 py-1.5 text-xs"
              >
                {renamingId === folder.folderId ? (
                  <>
                    <Input
                      size="compact"
                      value={renameText}
                      disabled={isBusy}
                      onChange={(event) => setRenameText(event.currentTarget.value)}
                      placeholder={gt`Folder name`}
                      data-testid={`bot-folder-rename-input-${folder.folderId}`}
                    />
                    <Button
                      size="micro"
                      variant="secondary"
                      disabled={isBusy || renameText.trim().length === 0}
                      onClick={() => void renameFolder(folder)}
                    >
                      {gt`Save`}
                    </Button>
                    <Button
                      size="micro"
                      variant="ghost-muted"
                      disabled={isBusy}
                      onClick={() => {
                        setRenamingId(null);
                        setRenameText("");
                      }}
                    >
                      {gt`Cancel`}
                    </Button>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate font-medium">{folder.name}</span>
                    <Button
                      size="micro"
                      variant="ghost-muted"
                      disabled={isBusy}
                      data-testid={`bot-folder-rename-${folder.folderId}`}
                      onClick={() => {
                        setRenamingId(folder.folderId);
                        setRenameText(folder.name);
                      }}
                    >
                      {gt`Rename`}
                    </Button>
                    <Button
                      size="micro"
                      variant="ghost-destructive"
                      disabled={isBusy}
                      data-testid={`bot-folder-delete-${folder.folderId}`}
                      onClick={() => void deleteFolder(folder)}
                    >
                      {gt`Delete`}
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2 px-2.5 py-2">
          <Input
            size="compact"
            value={newFolderName}
            disabled={isBusy}
            onChange={(event) => setNewFolderName(event.currentTarget.value)}
            placeholder={gt`New folder name`}
            data-testid="bot-folder-new-name"
            className="min-w-40 flex-1"
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={isBusy || newFolderName.trim().length === 0}
            data-testid="bot-folder-create"
            onClick={() => void createFolder()}
          >
            <PlusIcon />
            {gt`Create folder`}
          </Button>
        </div>
      </BotPanelList>
    </BotPanelSection>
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
    <BotPanelSection
      data-testid="bot-machine-panel"
      title={gt`Run on`}
      className="flex flex-col gap-2"
    >
      {controller.notice !== null ? (
        <Alert variant="info" size="compact" data-testid="bot-machine-notice">
          <AlertDescription>{controller.notice}</AlertDescription>
        </Alert>
      ) : null}
      <BotPanelList>
        <div className="px-2.5 py-2">
          <BotMachineSwitcher controller={controller} botId={botId} machines={machines} />
        </div>
      </BotPanelList>
    </BotPanelSection>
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
  highlighted = false,
}: {
  readonly controller: BotsControllerState;
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
  readonly machines: ReadonlyArray<BotMachineOption>;
  readonly highlighted?: boolean | undefined;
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
      expectedHomeMachineId: recorded,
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
    <BotPanelSection
      data-testid="bot-home-authority-panel"
      title={gt`Home authority`}
      className={cn("flex flex-col gap-2 text-xs", highlighted && "bg-muted/40")}
    >
      <p className="px-2.5 text-muted-foreground text-2xs">
        {gt`Only the machine recorded as this bot's Home may write its Home files. Re-bind it here to the machine that should own this bot.`}
      </p>
      {mismatchText !== undefined && mismatchText.length > 0 ? (
        <Alert variant="error" size="compact" data-testid="bot-home-authority-mismatch">
          <CircleAlertIcon />
          <AlertDescription>{mismatchText}</AlertDescription>
        </Alert>
      ) : null}
      <BotPanelList>
        <div className="flex flex-col gap-2 px-2.5 py-2">
          <div data-testid="bot-home-authority-recorded" className="flex min-w-0 flex-col gap-0.5">
            <span className="text-muted-foreground text-2xs">{gt`Recorded Home today`}</span>
            <span className="min-w-0 break-words font-medium text-xs">
              {recordedMachine !== null
                ? recordedMachine.label
                : recorded.length > 0
                  ? gt`Unknown machine`
                  : "-"}
            </span>
            {recorded.length > 0 ? (
              <code className="select-all break-all font-mono text-2xs text-muted-foreground">
                {recorded}
              </code>
            ) : null}
          </div>
          {canRebind ? (
            <div className="flex flex-col gap-2">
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
                  v: "secondary",
                  t: "bot-home-authority-rebind",
                  s: "sm",
                  d: busy || homeMachineId.length === 0 || recorded.trim().length === 0,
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
        </div>
      </BotPanelList>
    </BotPanelSection>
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

function actionStatusTone(status: BotActionTraceView["status"]): BotStatusTone {
  if (status === "pending" || status === "claimed" || status === "accepted") return "muted";
  if (status === "dispatched_unknown" || status === "frozen_unknown") return "warning";
  if (status === "completed") return "success";
  if (status === "cancelled") return "muted";
  return "destructive";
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
    <BotPanelSection
      data-testid="bot-actions-panel"
      title={gt`Actions & Recovery`}
      actions={
        <span className="font-medium text-2xs text-muted-foreground tabular-nums">
          {controller.actions.length}
        </span>
      }
      className="flex flex-col gap-2"
    >
      {error !== null ? <p className="px-2.5 text-destructive text-xs">{error}</p> : null}
      {controller.actions.length === 0 ? (
        <Empty size="compact" className="min-h-0">
          <EmptyHeader>
            <EmptyTitle>{gt`No actions`}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <BotPanelList>
          <ul className="flex flex-col divide-y divide-border/50">
            {controller.actions.map((action) => (
              <li
                key={action.actionId}
                data-testid={`bot-action-${action.actionId}`}
                className="flex flex-col gap-1.5 px-2.5 py-2 text-xs"
              >
                <div className="flex flex-wrap items-start gap-2">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{action.commandType}</span>
                    <span
                      data-testid="bot-action-trace-chain"
                      className="wrap-break-word font-mono text-2xs text-muted-foreground"
                    >
                      {actionTraceChain(action)}
                    </span>
                  </div>
                  <BotStatusDotText tone={actionStatusTone(action.status)} dot className="shrink-0">
                    {botActionStatusLabel(action.status)}
                  </BotStatusDotText>
                </div>
                <span className="truncate font-mono text-2xs text-muted-foreground">
                  {action.targetEnvironmentId}
                  {action.targetThreadId === null ? "" : ` · ${action.targetThreadId}`}
                </span>
                {action.lastError !== null ? (
                  <p className="text-destructive text-xs">{action.lastError}</p>
                ) : null}
                {action.status === "frozen_unknown" ? (
                  <div>
                    {btn(gt`Recheck target receipt`, () => void recheck(action.actionId), {
                      t: `bot-action-recheck-${action.actionId}`,
                      d: busy !== null,
                    })}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </BotPanelList>
      )}
    </BotPanelSection>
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
    <BotPanelSection
      data-testid="bot-undelivered-results"
      title={gt`Results that never arrived`}
      actions={
        <span className="font-medium text-2xs text-muted-foreground tabular-nums">
          {results.length}
        </span>
      }
      className="flex flex-col gap-2 text-xs"
    >
      {results.length === 0 ? (
        <p className="px-2.5 text-muted-foreground text-2xs">
          {gt`Every finished result reached its chat.`}
        </p>
      ) : (
        <BotPanelList>
          <ul className="flex flex-col divide-y divide-border/50">
            {results.map((result) => {
              const body = botUndeliveredResultBody(result);
              return (
                <li
                  key={result.outcomeId}
                  data-testid={`bot-undelivered-${result.outcomeId}`}
                  className="flex flex-col gap-1 px-2.5 py-2"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <BotStatusDotText
                      tone={result.deliveryState === "owed" ? "warning" : "destructive"}
                      dot
                    >
                      {botUndeliveredDeliveryLabel(result.deliveryState)}
                    </BotStatusDotText>
                  </div>
                  {body === null ? (
                    <p className="text-muted-foreground text-2xs">{gt`No result text was kept.`}</p>
                  ) : (
                    <p className="whitespace-pre-wrap break-words">{body}</p>
                  )}
                  {result.errorCode === null ? null : (
                    <p className="font-mono text-2xs text-muted-foreground">{result.errorCode}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </BotPanelList>
      )}
    </BotPanelSection>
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
  const [open, setOpen] = useState(false);
  return (
    <BotPanelSection
      data-testid="bot-diagnostics"
      title={gt`Diagnostics`}
      actions={
        <Button
          type="button"
          size="icon-micro"
          variant="ghost-muted"
          aria-expanded={open}
          aria-label={gt`Diagnostics`}
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")}
          />
        </Button>
      }
      className="flex flex-col gap-2 text-xs"
    >
      {open ? (
        <>
          <dl className="grid gap-1.5 px-2.5 text-2xs sm:grid-cols-2">
            <div className="flex min-w-0 gap-1.5">
              <dt className="text-muted-foreground">{gt`Bot ID`}</dt>
              <dd className="truncate font-mono">{botId}</dd>
            </div>
            <div className="flex min-w-0 gap-1.5">
              <dt className="text-muted-foreground">{gt`Template`}</dt>
              <dd className="truncate">{selectedBot?.templateId ?? gt`Blank`}</dd>
            </div>
            <div className="flex min-w-0 gap-1.5">
              <dt className="text-muted-foreground">{gt`Epoch`}</dt>
              <dd className="tabular-nums">
                {controller.coordinatorState?.activeEpoch ?? selectedBot?.activeEpoch ?? "-"}
              </dd>
            </div>
            <div className="flex min-w-0 gap-1.5 sm:col-span-2">
              <dt className="text-muted-foreground">{gt`Backup manifest digest`}</dt>
              <dd className="truncate font-mono">
                {controller.backupManifest?.manifestDigest ?? "-"}
              </dd>
            </div>
          </dl>
          <ActionsPanel controller={controller} botId={botId} />
        </>
      ) : (
        <span aria-hidden className="hidden" />
      )}
    </BotPanelSection>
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
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const coordinator =
    controller.coordinatorState?.botId === bot.botId ? controller.coordinatorState : null;
  const recovering = coordinator?.status === "recovering";
  const mismatchText = [controller.error, controller.notice].find(
    (text): text is string => text !== null && isBotHomeAuthorityMismatchText(text),
  );
  const homeMachineId = preferredRecordedHomeMachineId({
    recordedHomeMachineId: coordinator?.recordedHomeMachineId,
    mismatchText,
    reboundHomeMachineId: controller.homeAuthorityRebind?.homeMachineId,
    activeMachineId:
      coordinator?.activeMachineId ?? bot.defaultMachine ?? controller.environmentId ?? null,
  });
  const homeMachineLabel =
    machines.find((machine) => machine.environmentId === homeMachineId)?.label ??
    (homeMachineId.length > 0 ? gt`Unknown machine` : "-");
  const recoveringMachineLabel =
    coordinator === null
      ? ""
      : (machines.find((machine) => machine.environmentId === coordinator.activeMachineId)?.label ??
        coordinator.activeMachineId);
  const undeliveredCount = includeUndelivered ? controller.undeliveredResults.length : 0;
  const hasAdvanced = includeAuthority || includeUndelivered || includeDiagnostics;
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
    <section
      className="flex flex-col border-border/65 [section:not(:has(>div:last-child:empty))~&]:border-t"
      data-testid="bot-machine-section"
    >
      <div className="flex flex-col gap-1 px-2.5 pt-2 pb-2" data-testid="bot-machine-panel">
        {controller.notice !== null ? (
          <Alert variant="info" size="compact" data-testid="bot-machine-notice">
            <AlertDescription>{controller.notice}</AlertDescription>
          </Alert>
        ) : null}
        <BotPanelFieldRow
          label={gt`Run on`}
          control={
            <BotMachineSwitcher
              controller={controller}
              botId={bot.botId}
              machines={machines}
              variant="inline"
            />
          }
        />
        <p className="text-muted-foreground text-2xs" data-testid="bot-machine-home">
          {gt`Home: ${{ machine: homeMachineLabel }}`}
        </p>
      </div>
      {recovering && coordinator !== null ? (
        <section
          data-testid="bot-recovering-card"
          className="flex flex-col gap-2 border-border/65 [section:not(:has(>div:last-child:empty))~&]:border-t bg-warning/10 px-2.5 py-2 text-xs"
        >
          <div className="flex items-center gap-2">
            <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />
            <h3 className="font-medium text-xs">
              {gt`Recovering: confirm before this Bot continues`}
            </h3>
          </div>
          <p className="text-muted-foreground text-2xs">
            {gt`A move to ${{ machine: recoveringMachineLabel }} is waiting for your confirmation.`}
          </p>
          {error === null ? null : <p className="text-destructive text-2xs">{error}</p>}
          <div className="flex flex-wrap gap-2">
            {btn(gt`Confirm recovery`, () => void confirmRecovery(), {
              t: "bot-recovering-confirm",
              v: "default",
              d: busy !== null,
            })}
            {btn(gt`Cancel switch`, () => void cancelRecovery(), {
              t: "bot-recovering-cancel",
              d: busy !== null || coordinator.pendingSwitchId === null,
            })}
            {btn(
              gt`Re-bind Home`,
              () => {
                setRebindOpen(true);
                setAdvancedOpen(true);
              },
              {
                t: "bot-recovering-rebind",
                d: busy !== null,
              },
            )}
          </div>
        </section>
      ) : null}
      {hasAdvanced ? (
        <details
          className="group flex flex-col border-border/65 border-t"
          data-testid="bot-machine-advanced"
          open={advancedOpen}
          onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
        >
          <summary className="mx-2 flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-2 text-muted-foreground [&::-webkit-details-marker]:hidden">
            <span className="shrink-0 font-medium text-xs">{gt`Advanced`}</span>
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-2xs",
                undeliveredCount > 0 && "text-warning-foreground",
              )}
            >
              {undeliveredCount > 0
                ? gt`${{ count: undeliveredCount }} undelivered`
                : gt`Home authority, undelivered results & diagnostics`}
            </span>
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
            />
          </summary>
          <div className="flex flex-col">
            {includeAuthority ? (
              <HomeAuthorityPanel
                controller={controller}
                botId={bot.botId}
                environmentId={environmentId}
                machines={machines}
                highlighted={rebindOpen}
              />
            ) : null}
            {includeUndelivered ? <UndeliveredResultsPanel controller={controller} /> : null}
            {includeDiagnostics ? (
              <DiagnosticsDisclosure controller={controller} botId={bot.botId} />
            ) : null}
          </div>
        </details>
      ) : null}
      {pendingAction === null ? null : <span className="sr-only">{pendingAction}</span>}
    </section>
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
    <div className="flex flex-col" data-testid="bot-machine-authority-panel">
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
