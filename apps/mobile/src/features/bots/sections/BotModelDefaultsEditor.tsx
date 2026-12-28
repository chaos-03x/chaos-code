import type { MenuAction } from "@react-native-menu/menu";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  createModelSelection,
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
  modelSelectionsEqual,
  pickModelSelection,
  selectableProviderOptionChoices,
} from "@t3tools/shared/model";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Menu } from "../../../components/ui/Menu";
import { cn } from "../../../lib/cn";
import { groupByProvider, type ModelOption } from "../../../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../../lib/providerOptions";
import { BotCard } from "./botSectionPrimitives";

export interface BotModelDefaultsSaveInput {
  readonly botDefaultModelSelection?: ModelSelection | null;
  readonly workerDefaultModelSelection?: ModelSelection | null;
}

export interface BotModelDefaultsEditorProps {
  readonly botDefaultModelSelection: ModelSelection | null;
  readonly workerDefaultModelSelection: ModelSelection | null;
  /** Environment-context options from buildModelOptions for the Bot's linked execution environment. */
  readonly modelOptions: ReadonlyArray<ModelOption>;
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

const MODEL_DEFAULT_ACTION = "default";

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

function optionMatchesSelection(option: ModelOption, selection: ModelSelection | null): boolean {
  if (selection === null) return false;
  return (
    option.selection.instanceId === selection.instanceId &&
    (option.selection.model === selection.model || option.slug === selection.model)
  );
}

function OptionMenuRow(props: {
  readonly descriptor: ProviderOptionDescriptor;
  readonly selection: ModelSelection;
  readonly disabled: boolean;
  readonly testID: string;
  readonly onChange: (descriptorId: string, value: string | boolean) => void;
}) {
  const gt = useGT();
  const currentValue = getProviderOptionCurrentValue(props.descriptor, props.selection);
  const valueLabel =
    props.descriptor.type === "select"
      ? (getProviderOptionCurrentLabel(props.descriptor, props.selection) ?? props.descriptor.label)
      : currentValue === true
        ? gt`On`
        : gt`Off`;
  const actions: MenuAction[] =
    props.descriptor.type === "select"
      ? selectableProviderOptionChoices(props.descriptor).map((choice) => ({
          id: choice.id,
          title: choice.label,
          ...(choice.description ? { subtitle: choice.description } : {}),
          state: choice.id === currentValue ? ("on" as const) : ("off" as const),
        }))
      : [
          {
            id: "on",
            title: gt`On`,
            state: currentValue === true ? ("on" as const) : ("off" as const),
          },
          {
            id: "off",
            title: gt`Off`,
            state: currentValue === true ? ("off" as const) : ("on" as const),
          },
        ];
  const handleAction = (actionId: string) => {
    if (props.disabled) return;
    props.onChange(
      props.descriptor.id,
      props.descriptor.type === "select" ? actionId : actionId === "on",
    );
  };
  const trigger = (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label: props.descriptor.label }}, ${{ value: valueLabel }}`}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      className={cn(
        "min-h-12 flex-row items-center gap-2 rounded-xl border border-border-subtle bg-card px-3 py-2",
        !props.disabled && "active:opacity-70",
        props.disabled && "opacity-50",
      )}
    >
      <Text className="shrink text-sm text-foreground" numberOfLines={1}>
        {props.descriptor.label}
      </Text>
      <View className="min-w-0 flex-1" />
      <Text className="shrink text-sm text-foreground-muted" numberOfLines={1}>
        {valueLabel}
      </Text>
      <SymbolView
        name="chevron.down"
        size={12}
        tintColorClassName="accent-icon-subtle"
        type="monochrome"
      />
    </Pressable>
  );
  return props.disabled ? (
    trigger
  ) : (
    <Menu actions={actions} onPressAction={({ nativeEvent }) => handleAction(nativeEvent.event)}>
      {trigger}
    </Menu>
  );
}

function ModelDefaultRow(props: {
  readonly field: "bot" | "worker";
  readonly label: string;
  readonly description: string;
  readonly emptyLabel: string;
  readonly selection: ModelSelection | null;
  readonly modelOptions: ReadonlyArray<ModelOption>;
  readonly disabled: boolean;
  readonly onSelectionChange: (selection: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const selected = props.selection;
  const option = findModelOption(props.modelOptions, selected);
  const unavailable = selected !== null && (option === null || !isSelectableModelOption(option));
  const selectableOptions = props.modelOptions.filter(isSelectableModelOption);
  const groups = groupByProvider(selectableOptions).filter((group) => group.models.length > 0);
  const providerLabel =
    selected === null ? "" : (option?.providerLabel ?? String(selected.instanceId));
  const modelLabel = selected === null ? "" : (option?.label ?? selected.model);
  const selectedValueLabel =
    selected === null ? null : gt`${{ provider: providerLabel }} · ${{ model: modelLabel }}`;
  const unavailableValueLabel =
    selected === null
      ? null
      : gt`${{ provider: providerLabel }} · ${{ model: modelLabel }} (saved, unavailable)`;
  const valueLabel =
    selected === null
      ? props.emptyLabel
      : unavailable
        ? (unavailableValueLabel ?? props.emptyLabel)
        : (selectedValueLabel ?? props.emptyLabel);
  const modelActions: MenuAction[] = [
    {
      id: MODEL_DEFAULT_ACTION,
      title: props.emptyLabel,
      state: selected === null ? ("on" as const) : undefined,
    },
    ...groups.map((group) => ({
      id: `provider:${group.providerKey}`,
      title: group.providerLabel,
      subactions: group.models.map((candidate) => ({
        id: `model:${candidate.key}`,
        title: candidate.label,
        state: optionMatchesSelection(candidate, selected) ? ("on" as const) : undefined,
      })),
    })),
  ];
  const pickerDisabled = props.disabled || selectableOptions.length === 0;
  const selectModelAction = (actionId: string) => {
    if (props.disabled) return;
    if (actionId === MODEL_DEFAULT_ACTION) {
      props.onSelectionChange(null);
      return;
    }
    const picked = selectableOptions.find((candidate) => `model:${candidate.key}` === actionId);
    if (picked !== undefined) {
      props.onSelectionChange(
        pickModelSelection(selected, picked.selection.instanceId, picked.selection.model),
      );
    }
  };
  const descriptors =
    selected !== null && option !== null && !unavailable
      ? resolveProviderOptionDescriptors({
          capabilities: option.capabilities,
          selections: selected.options,
        })
      : [];
  const trigger = (
    <Pressable
      testID={`bot-model-defaults-${props.field}-model-picker`}
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label: props.label }}, ${{ value: valueLabel }}`}
      accessibilityState={{ disabled: pickerDisabled }}
      disabled={pickerDisabled}
      className={cn(
        "min-h-14 flex-row items-center gap-3 rounded-xl bg-card px-3 py-2",
        !pickerDisabled && "active:opacity-70",
        pickerDisabled && "opacity-50",
      )}
    >
      <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-sm text-foreground">
        {valueLabel}
      </Text>
      <SymbolView
        name="chevron.down"
        size={14}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );

  return (
    <View
      testID={`bot-model-defaults-${props.field}-row`}
      className="gap-2 rounded-xl bg-subtle p-3"
    >
      <View className="gap-0.5">
        <Text accessibilityRole="header" className="font-t3-medium text-foreground text-sm">
          {props.label}
        </Text>
        <Text className="text-foreground-muted text-xs leading-snug">{props.description}</Text>
      </View>
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1">
          {pickerDisabled ? (
            trigger
          ) : (
            <Menu
              actions={modelActions}
              onPressAction={({ nativeEvent }) => selectModelAction(nativeEvent.event)}
            >
              {trigger}
            </Menu>
          )}
        </View>
        {props.selection !== null ? (
          <Button
            label={gt`Clear`}
            accessibilityLabel={
              props.field === "bot" ? gt`Clear bot default model` : gt`Clear worker default model`
            }
            tone="text"
            size="compact"
            disabled={props.disabled}
            onPress={() => props.onSelectionChange(null)}
          />
        ) : null}
      </View>
      {selected !== null && descriptors.length > 0 ? (
        <View className="gap-2" testID={`bot-model-defaults-${props.field}-options`}>
          {descriptors.map((descriptor) => (
            <OptionMenuRow
              key={descriptor.id}
              descriptor={descriptor}
              selection={selected}
              disabled={props.disabled}
              testID={`bot-model-defaults-${props.field}-option-${descriptor.id}`}
              onChange={(descriptorId, value) => {
                const nextOptions = applyProviderOptionSelection(descriptors, {
                  id: descriptorId,
                  value,
                });
                if (nextOptions !== null) {
                  props.onSelectionChange(
                    createModelSelection(selected.instanceId, selected.model, nextOptions),
                  );
                }
              }}
            />
          ))}
        </View>
      ) : null}
      {unavailable ? (
        <Text
          testID={`bot-model-defaults-${props.field}-unavailable`}
          className="text-warning-foreground text-xs"
        >
          {gt`Saved option is unavailable or offline on this environment. It is kept until you change or clear it.`}
        </Text>
      ) : null}
      {!unavailable && selectableOptions.length === 0 ? (
        <Text
          testID={`bot-model-defaults-${props.field}-no-options`}
          className="text-foreground-muted text-xs"
        >
          {gt`No models are available on this environment.`}
        </Text>
      ) : null}
    </View>
  );
}

export function BotModelDefaultsEditor({
  botDefaultModelSelection,
  workerDefaultModelSelection,
  modelOptions,
  editable = true,
  saving = false,
  onSave,
  onDirtyChange,
}: BotModelDefaultsEditorProps) {
  const gt = useGT();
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
    <BotCard title={gt`Model defaults`} subtitle={gt`Defaults for new work on this environment`}>
      <View
        testID="bot-model-defaults-editor"
        accessibilityState={{ disabled: !editable, busy: saving }}
        className="gap-3"
      >
        {!editable ? (
          <Text
            testID="bot-model-defaults-read-only"
            className="font-t3-medium text-foreground-muted text-xs"
          >
            {gt`Read only`}
          </Text>
        ) : null}
        <ModelDefaultRow
          field="bot"
          label={gt`Bot default model`}
          description={gt`Used by new Bot chats, automations and group runs. Unset uses the server default.`}
          emptyLabel={gt`Server default`}
          selection={draft.bot}
          modelOptions={modelOptions}
          disabled={controlsDisabled}
          onSelectionChange={updateBot}
        />
        <ModelDefaultRow
          field="worker"
          label={gt`Worker default model`}
          description={gt`Used by Workers this Bot starts. Unset inherits the model of the Bot run that starts them.`}
          emptyLabel={gt`Inherit current Bot run`}
          selection={draft.worker}
          modelOptions={modelOptions}
          disabled={controlsDisabled}
          onSelectionChange={updateWorker}
        />
        <View className="flex-row flex-wrap items-center gap-3">
          <Button
            label={saving ? gt`Saving…` : gt`Save model defaults`}
            tone="primary"
            loading={saving}
            disabled={controlsDisabled || !dirty}
            onPress={handleSave}
          />
          {dirty && editable && !saving ? (
            <Text className="text-foreground-muted text-xs">{gt`Unsaved changes`}</Text>
          ) : null}
        </View>
      </View>
    </BotCard>
  );
}
