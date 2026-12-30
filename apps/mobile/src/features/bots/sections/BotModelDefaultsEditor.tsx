import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  createModelSelection,
  getProviderOptionCurrentValue,
  modelSelectionsEqual,
  pickModelSelection,
  selectableProviderOptionChoices,
} from "@t3tools/shared/model";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { groupByProvider, type ModelOption } from "../../../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../../lib/providerOptions";
import {
  InlineSaveMark,
  useSaveFeedback,
  useSerializedFieldSave,
  type SaveStatus,
} from "./botSectionPrimitives";

export interface BotModelDefaultsSaveInput {
  readonly botDefaultModelSelection?: ModelSelection | null;
  readonly workerDefaultModelSelection?: ModelSelection | null;
}

export interface BotModelDefaultsEditorProps {
  readonly scopeKey?: string | undefined;
  readonly botDefaultModelSelection: ModelSelection | null;
  readonly workerDefaultModelSelection: ModelSelection | null;
  /** Environment-context options from buildModelOptions for the Bot's linked execution environment. */
  readonly modelOptions: ReadonlyArray<ModelOption>;
  readonly editable?: boolean | undefined;
  readonly saving?: boolean | undefined;
  /** Receives only the fields changed since the last saved props, with null clearing a field. */
  readonly onSave: (changes: BotModelDefaultsSaveInput) => void | boolean | Promise<boolean | void>;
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

/**
 * Returns the existing state object when nothing changed so render-time reconciliation never
 * loops React through repeated state updates.
 */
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

function isSelectableModelOption(option: ModelOption): boolean {
  return option.isUnavailable !== true && option.isRetired !== true;
}

function findModelOption(
  modelOptions: ReadonlyArray<ModelOption>,
  selection: ModelSelection | null,
): ModelOption | null {
  if (selection === null) return null;
  return (
    modelOptions.find(
      (option) =>
        option.selection.instanceId === selection.instanceId &&
        (option.selection.model === selection.model || option.slug === selection.model),
    ) ?? null
  );
}

function descriptorHeading(descriptor: ProviderOptionDescriptor, gt: ReturnType<typeof useGT>) {
  const id = descriptor.id.toLowerCase();
  const label = descriptor.label.toLowerCase();
  if (
    id.includes("reasoning") ||
    id.includes("effort") ||
    label.includes("reasoning") ||
    label.includes("effort")
  ) {
    return gt`Reasoning effort`;
  }
  return descriptor.label;
}

function OptionReasoningSection(props: {
  readonly selection: ModelSelection;
  readonly option: ModelOption;
  readonly disabled: boolean;
  readonly onSelect: (selection: ModelSelection) => void;
}) {
  const descriptors = resolveProviderOptionDescriptors({
    capabilities: props.option.capabilities,
    selections: props.selection.options,
  });
  if (descriptors.length === 0) return null;
  return descriptors.map((descriptor) => (
    <DescriptorChoiceSection
      key={descriptor.id}
      descriptor={descriptor}
      selection={props.selection}
      descriptors={descriptors}
      disabled={props.disabled}
      onSelect={props.onSelect}
    />
  ));
}

function DescriptorChoiceSection(props: {
  readonly descriptor: ProviderOptionDescriptor;
  readonly selection: ModelSelection;
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly disabled: boolean;
  readonly onSelect: (selection: ModelSelection) => void;
}) {
  const gt = useGT();
  const descriptor = props.descriptor;
  const currentValue = getProviderOptionCurrentValue(descriptor, props.selection);
  const choices =
    descriptor.type === "select"
      ? selectableProviderOptionChoices(descriptor).map((choice) => ({
          id: choice.id,
          label: choice.label,
          description: choice.description,
          value: choice.id,
        }))
      : [
          { id: "on", label: gt`On`, description: undefined, value: true },
          { id: "off", label: gt`Off`, description: undefined, value: false },
        ];
  return (
    <ListSection title={descriptorHeading(descriptor, gt)} separated>
      {choices.map((choice) => (
        <ListChoiceRow
          key={choice.id}
          label={choice.label}
          description={choice.description}
          selected={currentValue === choice.value}
          disabled={props.disabled}
          onPress={() => {
            const nextOptions = applyProviderOptionSelection(props.descriptors, {
              id: descriptor.id,
              value: choice.value,
            });
            if (nextOptions === null) return;
            props.onSelect(
              createModelSelection(props.selection.instanceId, props.selection.model, nextOptions),
            );
          }}
        />
      ))}
    </ListSection>
  );
}

function ModelPickerSheet(props: {
  readonly field: "bot" | "worker";
  readonly selection: ModelSelection | null;
  readonly modelOptions: ReadonlyArray<ModelOption>;
  readonly disabled: boolean;
  readonly onSelect: (selection: ModelSelection | null) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const isWorker = props.field === "worker";
  const contextTitle = isWorker ? gt`Worker default model` : gt`Bot default model`;
  const emptyLabel = isWorker ? gt`Inherit current Bot run` : gt`Server default`;
  const selected = props.selection;
  const selectedOption = findModelOption(props.modelOptions, selected);
  const unavailable =
    selected !== null && (selectedOption === null || !isSelectableModelOption(selectedOption));
  const selectableOptions = props.modelOptions.filter(isSelectableModelOption);
  const groups = groupByProvider(selectableOptions).filter((group) => group.models.length > 0);
  const hasCurrentOption =
    selectedOption !== null &&
    selectableOptions.some((option) => option.key === selectedOption.key);
  const footer = unavailable
    ? gt`Saved option is unavailable or offline on this environment. It is kept until you change or clear it.`
    : selectableOptions.length === 0
      ? gt`No models are available on this environment.`
      : isWorker
        ? gt`Unset inherits the model of the Bot run that starts them.`
        : gt`Unset uses the server default.`;

  return (
    <Sheet title={gt`Model picker`} onClose={props.onClose}>
      <SheetScrollView
        accessibilityViewIsModal
        onAccessibilityEscape={props.onClose}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
      >
        <ListSection title={contextTitle} separated footer={footer}>
          <ListChoiceRow
            label={emptyLabel}
            selected={selected === null}
            disabled={props.disabled}
            onPress={() => props.onSelect(null)}
          />
          {selected !== null && unavailable && !hasCurrentOption ? (
            <ListChoiceRow
              label={
                selectedOption === null
                  ? String(selected.model)
                  : `${selectedOption.providerLabel} · ${selectedOption.label}`
              }
              description={gt`Saved, unavailable`}
              selected
              disabled={props.disabled}
              onPress={() => undefined}
            />
          ) : null}
          {groups.flatMap((group) =>
            group.models.map((option) => (
              <ListChoiceRow
                key={option.key}
                label={`${group.providerLabel} · ${option.label}`}
                selected={
                  selected !== null &&
                  selected.instanceId === option.selection.instanceId &&
                  (selected.model === option.selection.model || selected.model === option.slug)
                }
                disabled={props.disabled}
                onPress={() =>
                  props.onSelect(
                    pickModelSelection(
                      selected,
                      option.selection.instanceId,
                      option.selection.model,
                    ),
                  )
                }
              />
            )),
          )}
          <ListActionRow
            icon="xmark"
            label={gt`Clear selection`}
            disabled={props.disabled || selected === null}
            onPress={() => props.onSelect(null)}
          />
        </ListSection>
        {selected !== null && selectedOption !== null && !unavailable ? (
          <OptionReasoningSection
            selection={selected}
            option={selectedOption}
            disabled={props.disabled}
            onSelect={props.onSelect}
          />
        ) : null}
        <Button label={gt`Done`} fullWidth onPress={props.onClose} />
      </SheetScrollView>
    </Sheet>
  );
}

function ModelDefaultRow(props: {
  readonly field: "bot" | "worker";
  readonly label: string;
  readonly emptyLabel: string;
  readonly selection: ModelSelection | null;
  readonly modelOptions: ReadonlyArray<ModelOption>;
  readonly disabled: boolean;
  readonly status: SaveStatus;
  readonly onRetry: () => void;
  readonly onOpenPicker: () => void;
}) {
  const gt = useGT();
  const selected = props.selection;
  const option = findModelOption(props.modelOptions, selected);
  const unavailable = selected !== null && (option === null || !isSelectableModelOption(option));
  const providerLabel = option?.providerLabel ?? String(selected?.instanceId ?? "");
  const modelLabel = option?.label ?? selected?.model ?? "";
  const valueLabel =
    selected === null
      ? props.emptyLabel
      : unavailable
        ? gt`${{ provider: providerLabel }} · ${{ model: modelLabel }} (saved, unavailable)`
        : gt`${{ provider: providerLabel }} · ${{ model: modelLabel }}`;
  return (
    <ListRow
      label={props.label}
      mark={
        <InlineSaveMark
          status={props.status}
          onRetry={props.onRetry}
          testID={`bot-model-defaults-${props.field}-status`}
        />
      }
      detail={valueLabel}
      disabled={props.disabled}
      onPress={props.onOpenPicker}
    />
  );
}

export function BotModelDefaultsEditor({
  scopeKey = "model-defaults",
  botDefaultModelSelection,
  workerDefaultModelSelection,
  modelOptions,
  editable = true,
  saving = false,
  onSave,
  onDirtyChange,
}: BotModelDefaultsEditorProps) {
  const gt = useGT();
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
  const [pickerField, setPickerField] = useState<"bot" | "worker" | null>(null);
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
  const botPending = botField.pending;
  const workerPending = workerField.pending;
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
    <>
      <ListSection
        title={gt`Model defaults`}
        separated
        trailing={
          !editable ? (
            <Text testID="bot-model-defaults-read-only" className="text-xs text-foreground-muted">
              {gt`Read only`}
            </Text>
          ) : undefined
        }
        footer={gt`Unset uses the server default; Workers inherit the Bot run that starts them. Changes save automatically.`}
      >
        <ModelDefaultRow
          field="bot"
          label={gt`Bot default model`}
          emptyLabel={gt`Server default`}
          selection={draft.bot.draft}
          modelOptions={modelOptions}
          disabled={controlsDisabled}
          status={botStatus}
          onRetry={() => retry("bot")}
          onOpenPicker={() => setPickerField("bot")}
        />
        <ModelDefaultRow
          field="worker"
          label={gt`Worker default model`}
          emptyLabel={gt`Inherit current Bot run`}
          selection={draft.worker.draft}
          modelOptions={modelOptions}
          disabled={controlsDisabled}
          status={workerStatus}
          onRetry={() => retry("worker")}
          onOpenPicker={() => setPickerField("worker")}
        />
      </ListSection>
      {pickerField === null ? null : (
        <ModelPickerSheet
          field={pickerField}
          selection={pickerField === "bot" ? draft.bot.draft : draft.worker.draft}
          modelOptions={modelOptions}
          disabled={controlsDisabled}
          onSelect={(next) => update(pickerField, next)}
          onClose={() => setPickerField(null)}
        />
      )}
    </>
  );
}
