import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  createModelSelection,
  modelSelectionsEqual,
  pickModelSelection,
} from "@t3tools/shared/model";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import {
  isProviderInstancePickerReady,
  NO_PROVIDER_MODEL_SELECTION,
  type ProviderInstanceEntry,
} from "../../../providerInstances";
import { ProviderModelPicker } from "../../chat/ProviderModelPicker";
import { getDisplayModelName, type ModelEsque } from "../../chat/providerIconUtils";
import { TraitsPicker } from "../../chat/TraitsPicker";
import { SaveMark, useSaveFeedback, type SaveStatus } from "../../settings/SaveFeedback";
import { Button } from "../../ui/button";
import {
  BOT_PANEL_PICKER_TRIGGER_CLASSNAME,
  BotPanelFieldRow,
  BotPanelList,
  BotPanelSection,
  BotStatusDotText,
} from "../botPanelPrimitives";
import { useSerializedFieldSave } from "./useSerializedFieldSave";

export interface BotModelDefaultsSaveInput {
  readonly botDefaultModelSelection?: ModelSelection | null;
  readonly workerDefaultModelSelection?: ModelSelection | null;
}

export interface BotModelDefaultsEditorProps {
  readonly scopeKey?: string | undefined;
  readonly botDefaultModelSelection: ModelSelection | null;
  readonly workerDefaultModelSelection: ModelSelection | null;
  /** Provider/model options for the Bot's linked execution environment. */
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly editable?: boolean | undefined;
  readonly saving?: boolean | undefined;
  /** Receives only the fields changed since the last saved props, with null clearing a field. */
  readonly onSave: (changes: BotModelDefaultsSaveInput) => void | boolean | Promise<boolean>;
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined;
}

interface FieldDraftState<T> {
  readonly lastProp: T;
  readonly saved: T;
  readonly draft: T;
  readonly awaitingProp: boolean;
  readonly supersededProps: ReadonlyArray<T>;
}

interface DraftState {
  readonly scopeKey: string;
  readonly bot: FieldDraftState<ModelSelection | null>;
  readonly worker: FieldDraftState<ModelSelection | null>;
}

function sameSelection(left: ModelSelection | null, right: ModelSelection | null): boolean {
  if (left === null || right === null) return left === right;
  return modelSelectionsEqual(left, right);
}

function createFieldDraft<T>(value: T): FieldDraftState<T> {
  return {
    lastProp: value,
    saved: value,
    draft: value,
    awaitingProp: false,
    supersededProps: [],
  };
}

function addSupersededProp<T>(
  superseded: ReadonlyArray<T>,
  value: T,
  same: (left: T, right: T) => boolean,
): ReadonlyArray<T> {
  if (superseded.some((entry) => same(entry, value))) return superseded;
  const next = [...superseded, value];
  return next.length > 8 ? next.slice(next.length - 8) : next;
}

function reconcileFieldDraft<T>(
  state: FieldDraftState<T>,
  prop: T,
  pending: boolean,
  same: (left: T, right: T) => boolean,
): FieldDraftState<T> {
  if (pending) {
    return same(state.lastProp, prop) ? state : { ...state, lastProp: prop };
  }
  if (state.awaitingProp && same(prop, state.saved)) {
    return {
      lastProp: prop,
      saved: state.saved,
      draft: state.draft,
      awaitingProp: false,
      supersededProps: [],
    };
  }
  if (state.supersededProps.some((entry) => same(entry, prop))) {
    return same(state.lastProp, prop) ? state : { ...state, lastProp: prop };
  }
  if (state.awaitingProp) {
    return {
      lastProp: prop,
      saved: prop,
      draft: same(state.draft, state.saved) ? prop : state.draft,
      awaitingProp: false,
      supersededProps: [],
    };
  }
  if (same(state.lastProp, prop)) return state;
  return {
    lastProp: prop,
    saved: prop,
    draft: same(state.draft, state.saved) ? prop : state.draft,
    awaitingProp: false,
    supersededProps: [],
  };
}

function reconcileDraft(
  state: DraftState,
  scopeKey: string,
  propBot: ModelSelection | null,
  propWorker: ModelSelection | null,
  preserve?: { readonly bot: boolean; readonly worker: boolean },
): DraftState {
  if (state.scopeKey !== scopeKey) {
    return {
      scopeKey,
      bot: createFieldDraft(propBot),
      worker: createFieldDraft(propWorker),
    };
  }
  const bot = reconcileFieldDraft(state.bot, propBot, preserve?.bot === true, sameSelection);
  const worker = reconcileFieldDraft(
    state.worker,
    propWorker,
    preserve?.worker === true,
    sameSelection,
  );
  if (bot === state.bot && worker === state.worker) return state;
  return { scopeKey, bot, worker };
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
  readonly emptyLabel: string;
  readonly selection: ModelSelection | null;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly disabled: boolean;
  readonly status: SaveStatus;
  readonly onRetry: () => void;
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
      className="px-2.5"
    >
      <BotPanelFieldRow
        data-testid={`bot-model-defaults-${props.field}-row`}
        className={props.status === "idle" ? undefined : "flex-col items-stretch gap-1"}
        label={
          <span id={labelId} role="heading" aria-level={3} className="min-w-0 truncate">
            {props.label}
          </span>
        }
        status={<SaveMark status={props.status} onRetry={props.onRetry} />}
        controlClassName="shrink flex-wrap justify-end"
        control={
          <>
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
              triggerClassName={BOT_PANEL_PICKER_TRIGGER_CLASSNAME}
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
                triggerClassName={BOT_PANEL_PICKER_TRIGGER_CLASSNAME}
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
                  props.field === "bot"
                    ? gt`Clear bot default model`
                    : gt`Clear worker default model`
                }
                disabled={props.disabled}
                data-testid={`bot-model-defaults-${props.field}-clear`}
                onClick={() => props.onClear()}
              >
                <XIcon aria-hidden="true" />
              </Button>
            ) : null}
          </>
        }
      />
      {unavailable ? (
        <p
          className="pb-1.5 text-warning-foreground text-xs leading-snug"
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
          className="pb-1.5 text-muted-foreground text-xs leading-snug"
          data-testid={`bot-model-defaults-${props.field}-no-options`}
        >
          <T>No models are available on this environment.</T>
        </p>
      ) : null}
    </div>
  );
}

export function BotModelDefaultsEditor({
  scopeKey = "model-defaults",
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
  const botSave = useSaveFeedback();
  const workerSave = useSaveFeedback();
  const aliveRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks whether queued saves may still apply after unmount
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  const [stored, setStored] = useState<DraftState>(() => ({
    scopeKey,
    bot: createFieldDraft(botDefaultModelSelection),
    worker: createFieldDraft(workerDefaultModelSelection),
  }));
  const commitBaseline = (field: "bot" | "worker", committed: ModelSelection | null) => {
    setStored((previous) => {
      if (previous.scopeKey !== scopeKey) return previous;
      const current = previous[field];
      const supersededProps = addSupersededProp(
        addSupersededProp(
          addSupersededProp(current.supersededProps, current.saved, sameSelection),
          current.lastProp,
          sameSelection,
        ),
        current.draft,
        sameSelection,
      );
      const nextField: FieldDraftState<ModelSelection | null> = {
        ...current,
        saved: committed,
        awaitingProp: true,
        supersededProps,
      };
      return field === "bot" ? { ...previous, bot: nextField } : { ...previous, worker: nextField };
    });
  };
  const botField = useSerializedFieldSave<ModelSelection | null>({
    scopeKey: `${scopeKey}:bot`,
    initial: stored.bot.saved,
    same: sameSelection,
    isScopeCurrent: () => aliveRef.current,
    save: async (value) => {
      const changes: BotModelDefaultsSaveInput = { botDefaultModelSelection: value };
      const saved = await Promise.resolve(onSave(changes))
        .then((result) => result !== false)
        .catch(() => false);
      return saved ? { ok: true, saved: value } : { ok: false };
    },
    onCommitted: (committed) => commitBaseline("bot", committed),
  });
  const workerField = useSerializedFieldSave<ModelSelection | null>({
    scopeKey: `${scopeKey}:worker`,
    initial: stored.worker.saved,
    same: sameSelection,
    isScopeCurrent: () => aliveRef.current,
    save: async (value) => {
      const changes: BotModelDefaultsSaveInput = { workerDefaultModelSelection: value };
      const saved = await Promise.resolve(onSave(changes))
        .then((result) => result !== false)
        .catch(() => false);
      return saved ? { ok: true, saved: value } : { ok: false };
    },
    onCommitted: (committed) => commitBaseline("worker", committed),
  });
  const trackFieldSave = (
    feedback: ReturnType<typeof useSaveFeedback>,
    pending: Promise<boolean>,
  ): Promise<boolean> => {
    const guarded = pending.then((saved) => {
      if (!aliveRef.current) {
        feedback.track(undefined);
        return false;
      }
      return saved;
    });
    feedback.track(guarded);
    return guarded;
  };
  const botPending = botField.hasPending();
  const workerPending = workerField.hasPending();
  const draft = reconcileDraft(
    stored,
    scopeKey,
    botDefaultModelSelection,
    workerDefaultModelSelection,
    {
      bot: botPending,
      worker: workerPending,
    },
  );
  if (draft !== stored) setStored(draft);

  const controlsDisabled = !editable || saving;
  const botFieldUncertain = botField.uncertain;
  const workerFieldUncertain = workerField.uncertain;
  const botDirty =
    botFieldUncertain ||
    !sameSelection(draft.bot.draft, draft.bot.saved) ||
    !sameSelection(draft.bot.draft, botDefaultModelSelection);
  const workerDirty =
    workerFieldUncertain ||
    !sameSelection(draft.worker.draft, draft.worker.saved) ||
    !sameSelection(draft.worker.draft, workerDefaultModelSelection);
  const dirty =
    botDirty ||
    workerDirty ||
    botPending ||
    workerPending ||
    botFieldUncertain ||
    workerFieldUncertain;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the unsaved model defaults draft to the surrounding screen's leave guard
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const update = (field: "bot" | "worker", next: ModelSelection | null) => {
    if (controlsDisabled) return;
    const current = field === "bot" ? draft.bot.draft : draft.worker.draft;
    if (sameSelection(current, next)) return;
    setStored((previous) => {
      const reconciled = reconcileDraft(
        previous,
        scopeKey,
        botDefaultModelSelection,
        workerDefaultModelSelection,
        {
          bot: botField.hasPending(),
          worker: workerField.hasPending(),
        },
      );
      return field === "bot"
        ? {
            ...reconciled,
            bot: {
              ...reconciled.bot,
              draft: next,
              supersededProps: addSupersededProp(
                addSupersededProp(
                  reconciled.bot.supersededProps,
                  reconciled.bot.draft,
                  sameSelection,
                ),
                next,
                sameSelection,
              ),
            },
          }
        : {
            ...reconciled,
            worker: {
              ...reconciled.worker,
              draft: next,
              supersededProps: addSupersededProp(
                addSupersededProp(
                  reconciled.worker.supersededProps,
                  reconciled.worker.draft,
                  sameSelection,
                ),
                next,
                sameSelection,
              ),
            },
          };
    });
    const queue = field === "bot" ? botField : workerField;
    const feedback = field === "bot" ? botSave : workerSave;
    const shouldTrack = queue.needsSave(next);
    const pending = queue.request(next);
    if (shouldTrack) trackFieldSave(feedback, pending);
  };
  const retry = (field: "bot" | "worker") => {
    if (controlsDisabled) return;
    const current = field === "bot" ? draft.bot.draft : draft.worker.draft;
    const queue = field === "bot" ? botField : workerField;
    const feedback = field === "bot" ? botSave : workerSave;
    if (!queue.needsSave(current)) return;
    const pending = queue.request(current);
    trackFieldSave(feedback, pending);
  };
  const botStatus =
    botDirty || botPending || botFieldUncertain || botSave.status !== "failed"
      ? botSave.status
      : "idle";
  const workerStatus =
    workerDirty || workerPending || workerFieldUncertain || workerSave.status !== "failed"
      ? workerSave.status
      : "idle";

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={saving || undefined}
      aria-disabled={!editable || undefined}
      data-testid="bot-model-defaults-editor"
      data-read-only={!editable ? "true" : undefined}
      className="flex flex-col border-border/65 [section:not(:has(>div:last-child:empty))~&]:border-t"
    >
      <BotPanelSection
        headingId={headingId}
        title={gt`Model defaults`}
        actions={
          !editable ? (
            <BotStatusDotText tone="muted" data-testid="bot-model-defaults-read-only">
              <T>Read only</T>
            </BotStatusDotText>
          ) : undefined
        }
      >
        <BotPanelList>
          <ModelDefaultRow
            field="bot"
            label={gt`Bot default model`}
            emptyLabel={gt`Server default`}
            selection={draft.bot.draft}
            instanceEntries={instanceEntries}
            modelOptionsByInstance={modelOptionsByInstance}
            disabled={controlsDisabled}
            status={botStatus}
            onRetry={() => retry("bot")}
            onSelect={(next) => update("bot", next)}
            onClear={() => update("bot", null)}
          />
          <ModelDefaultRow
            field="worker"
            label={gt`Worker default model`}
            emptyLabel={gt`Inherit current Bot run`}
            selection={draft.worker.draft}
            instanceEntries={instanceEntries}
            modelOptionsByInstance={modelOptionsByInstance}
            disabled={controlsDisabled}
            status={workerStatus}
            onRetry={() => retry("worker")}
            onSelect={(next) => update("worker", next)}
            onClear={() => update("worker", null)}
          />
        </BotPanelList>
      </BotPanelSection>
    </section>
  );
}
