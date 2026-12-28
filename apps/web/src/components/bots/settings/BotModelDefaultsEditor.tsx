import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  createModelSelection,
  modelSelectionsEqual,
  pickModelSelection,
} from "@t3tools/shared/model";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import {
  isProviderInstancePickerReady,
  NO_PROVIDER_MODEL_SELECTION,
  type ProviderInstanceEntry,
} from "../../../providerInstances";
import { ProviderModelPicker } from "../../chat/ProviderModelPicker";
import { getDisplayModelName, type ModelEsque } from "../../chat/providerIconUtils";
import { TraitsPicker } from "../../chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../../settings/settingsLayout";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";

export interface BotModelDefaultsSaveInput {
  readonly botDefaultModelSelection?: ModelSelection | null;
  readonly workerDefaultModelSelection?: ModelSelection | null;
}

export interface BotModelDefaultsEditorProps {
  readonly botDefaultModelSelection: ModelSelection | null;
  readonly workerDefaultModelSelection: ModelSelection | null;
  /** Provider/model options for the Bot's linked execution environment. */
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly editable?: boolean | undefined;
  readonly saving?: boolean | undefined;
  /** Receives only the fields changed since the last saved props, with null clearing a field. */
  readonly onSave: (changes: BotModelDefaultsSaveInput) => void | Promise<void>;
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined;
}

interface DraftState {
  readonly savedBot: ModelSelection | null;
  readonly savedWorker: ModelSelection | null;
  readonly bot: ModelSelection | null;
  readonly worker: ModelSelection | null;
}

function sameSelection(left: ModelSelection | null, right: ModelSelection | null): boolean {
  if (left === null || right === null) return left === right;
  return modelSelectionsEqual(left, right);
}

function reconcileDraft(
  state: DraftState,
  savedBot: ModelSelection | null,
  savedWorker: ModelSelection | null,
): DraftState {
  if (sameSelection(state.savedBot, savedBot) && sameSelection(state.savedWorker, savedWorker)) {
    return state;
  }
  return {
    savedBot,
    savedWorker,
    // Keep an in-progress edit when the saved value changes elsewhere.
    bot: sameSelection(state.bot, state.savedBot) ? savedBot : state.bot,
    worker: sameSelection(state.worker, state.savedWorker) ? savedWorker : state.worker,
  };
}

function findModelOption(
  options: ReadonlyArray<ModelEsque>,
  selection: ModelSelection,
): ModelEsque | null {
  return (
    options.find(
      (option) =>
        option.slug === selection.model || option.aliases?.includes(selection.model) === true,
    ) ?? null
  );
}

function ModelDefaultRow(props: {
  readonly field: "bot" | "worker";
  readonly label: string;
  readonly description: ReactNode;
  readonly emptyLabel: string;
  readonly selection: ModelSelection | null;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly disabled: boolean;
  readonly onSelect: (selection: ModelSelection) => void;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const labelId = useId();
  const selection = props.selection;
  const entry =
    selection === null
      ? null
      : (props.instanceEntries.find((candidate) => candidate.instanceId === selection.instanceId) ??
        null);
  const options =
    selection === null ? [] : (props.modelOptionsByInstance.get(selection.instanceId) ?? []);
  const option = selection === null ? null : findModelOption(options, selection);
  const unavailable =
    selection !== null &&
    (entry === null ||
      option === null ||
      option.isUnavailable === true ||
      !isProviderInstancePickerReady(entry));
  const providerLabel =
    selection === null ? "" : (entry?.displayName ?? String(selection.instanceId));
  const modelLabel =
    selection === null ? "" : option === null ? selection.model : getDisplayModelName(option);
  const selectedLabel =
    selection === null
      ? null
      : unavailable
        ? gt`${{ provider: providerLabel }} · ${{ model: modelLabel }} (saved, unavailable)`
        : gt`${{ provider: providerLabel }} · ${{ model: modelLabel }}`;
  const displayValue = selectedLabel ?? props.emptyLabel;
  const rowAriaLabel =
    props.field === "bot"
      ? gt`Bot default model: ${{ value: displayValue }}`
      : gt`Worker default model: ${{ value: displayValue }}`;
  const hasSelectableEnvironmentModel = props.instanceEntries.some(
    (candidate) =>
      isProviderInstancePickerReady(candidate) &&
      (props.modelOptionsByInstance.get(candidate.instanceId)?.length ?? 0) > 0,
  );
  const fallbackEntry =
    props.instanceEntries.find(
      (candidate) =>
        isProviderInstancePickerReady(candidate) &&
        (props.modelOptionsByInstance.get(candidate.instanceId)?.length ?? 0) > 0,
    ) ??
    props.instanceEntries.find((candidate) => isProviderInstancePickerReady(candidate)) ??
    props.instanceEntries.find((candidate) => candidate.enabled) ??
    props.instanceEntries[0] ??
    null;
  const pickerInstanceId =
    selection !== null && entry !== null
      ? selection.instanceId
      : (fallbackEntry?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId);
  const pickerModel = selection !== null && entry !== null ? selection.model : "";
  const pickerDisabled = props.disabled || !hasSelectableEnvironmentModel;
  const triggerLabel =
    selection === null
      ? props.emptyLabel
      : unavailable
        ? (selectedLabel ?? props.emptyLabel)
        : undefined;

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-disabled={props.disabled || undefined}
      data-testid={`bot-model-defaults-${props.field}-row`}
      className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 id={labelId} className="font-medium text-foreground text-sm">
          {props.label}
        </h3>
        <p className="text-muted-foreground text-xs leading-snug">{props.description}</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ProviderModelPicker
          // Options come from the caller; keep the picker presentation-only and avoid its catalog refresh command.
          environmentId={null}
          activeInstanceId={pickerInstanceId}
          model={pickerModel}
          lockedProvider={null}
          instanceEntries={props.instanceEntries}
          modelOptionsByInstance={props.modelOptionsByInstance}
          size="sm"
          disabled={pickerDisabled}
          popupAlign="end"
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          triggerAriaLabel={rowAriaLabel}
          {...(triggerLabel === undefined ? {} : { triggerLabel })}
          onInstanceModelChange={(instanceId, model) =>
            props.onSelect(pickModelSelection(selection, instanceId, model))
          }
        />
        {selection !== null && entry !== null && option !== null ? (
          <TraitsPicker
            provider={entry.driverKind}
            instanceId={selection.instanceId}
            models={entry.models}
            model={selection.model}
            modelOptions={selection.options ?? []}
            allowPromptInjectedEffort={false}
            disabled={props.disabled || unavailable}
            size="sm"
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={(nextOptions) =>
              props.onSelect(
                createModelSelection(selection.instanceId, selection.model, nextOptions),
              )
            }
          />
        ) : null}
        {selection !== null ? (
          <Button
            variant="ghost-muted"
            size="icon-micro"
            aria-label={
              props.field === "bot" ? gt`Clear bot default model` : gt`Clear worker default model`
            }
            disabled={props.disabled}
            data-testid={`bot-model-defaults-${props.field}-clear`}
            onClick={() => props.onClear()}
          >
            <XIcon aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      {unavailable ? (
        <p
          className="text-warning-foreground text-xs leading-snug"
          data-testid={`bot-model-defaults-${props.field}-unavailable`}
        >
          <T>
            Saved option is unavailable or offline on this environment. It is kept until you change
            or clear it.
          </T>
        </p>
      ) : null}
      {!unavailable && !hasSelectableEnvironmentModel ? (
        <p
          className="text-muted-foreground text-xs leading-snug"
          data-testid={`bot-model-defaults-${props.field}-no-options`}
        >
          <T>No models are available on this environment.</T>
        </p>
      ) : null}
    </div>
  );
}

export function BotModelDefaultsEditor({
  botDefaultModelSelection,
  workerDefaultModelSelection,
  instanceEntries,
  modelOptionsByInstance,
  editable = true,
  saving = false,
  onSave,
  onDirtyChange,
}: BotModelDefaultsEditorProps) {
  const gt = useGT();
  const headingId = useId();
  const [stored, setStored] = useState<DraftState>(() => ({
    savedBot: botDefaultModelSelection,
    savedWorker: workerDefaultModelSelection,
    bot: botDefaultModelSelection,
    worker: workerDefaultModelSelection,
  }));
  const draft = reconcileDraft(stored, botDefaultModelSelection, workerDefaultModelSelection);
  if (draft !== stored) setStored(draft);

  const controlsDisabled = !editable || saving;
  const botDirty = !sameSelection(draft.bot, botDefaultModelSelection);
  const workerDirty = !sameSelection(draft.worker, workerDefaultModelSelection);
  const dirty = botDirty || workerDirty;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the unsaved model defaults draft to the surrounding screen's leave guard
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const updateBot = (next: ModelSelection | null) => {
    setStored((previous) => ({
      ...reconcileDraft(previous, botDefaultModelSelection, workerDefaultModelSelection),
      bot: next,
    }));
  };
  const updateWorker = (next: ModelSelection | null) => {
    setStored((previous) => ({
      ...reconcileDraft(previous, botDefaultModelSelection, workerDefaultModelSelection),
      worker: next,
    }));
  };
  const handleSave = () => {
    if (!editable || saving || !dirty) return;
    const changes: BotModelDefaultsSaveInput = {
      ...(botDirty ? { botDefaultModelSelection: draft.bot } : {}),
      ...(workerDirty ? { workerDefaultModelSelection: draft.worker } : {}),
    };
    const pending = onSave(changes);
    if (pending !== undefined) {
      // The caller owns error reporting; an async save rejection must not become an unhandled event error.
      void pending.catch(() => undefined);
    }
  };

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={saving || undefined}
      aria-disabled={!editable || undefined}
      data-testid="bot-model-defaults-editor"
      data-read-only={!editable ? "true" : undefined}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="font-medium text-sm">
          <T>Model defaults</T>
        </h2>
        {!editable ? (
          <Badge variant="outline" size="sm" data-testid="bot-model-defaults-read-only">
            <T>Read only</T>
          </Badge>
        ) : null}
      </div>
      <div className="flex flex-col divide-y divide-border/60">
        <ModelDefaultRow
          field="bot"
          label={gt`Bot default model`}
          description={
            <T>Used by new Bot chats, automations and group runs. Unset uses the server default.</T>
          }
          emptyLabel={gt`Server default`}
          selection={draft.bot}
          instanceEntries={instanceEntries}
          modelOptionsByInstance={modelOptionsByInstance}
          disabled={controlsDisabled}
          onSelect={updateBot}
          onClear={() => updateBot(null)}
        />
        <ModelDefaultRow
          field="worker"
          label={gt`Worker default model`}
          description={
            <T>
              Used by Workers this Bot starts. Unset inherits the model of the Bot run that starts
              them.
            </T>
          }
          emptyLabel={gt`Inherit current Bot run`}
          selection={draft.worker}
          instanceEntries={instanceEntries}
          modelOptionsByInstance={modelOptionsByInstance}
          disabled={controlsDisabled}
          onSelect={updateWorker}
          onClear={() => updateWorker(null)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-border/60 border-t pt-3">
        <Button
          variant="default"
          size="sm"
          disabled={controlsDisabled || !dirty}
          data-testid="bot-model-defaults-save"
          onClick={handleSave}
        >
          {saving ? <Spinner size="xs" aria-hidden="true" /> : null}
          {saving ? gt`Saving…` : gt`Save model defaults`}
        </Button>
        {dirty && editable && !saving ? (
          <span className="text-muted-foreground text-xs">
            <T>Unsaved changes</T>
          </span>
        ) : null}
      </div>
    </section>
  );
}
