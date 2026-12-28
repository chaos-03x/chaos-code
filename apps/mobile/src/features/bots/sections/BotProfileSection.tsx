import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import {
  BOT_MASCOT_GLAZES,
  BOT_MASCOT_MATERIALS,
  BOT_MASCOT_SHAPES,
  brandStarCMascotAppearance,
  isBrandStarCMascot,
  parseBotMascot,
  serializeBotMascot,
  type BotMascotAppearance,
  type BotMascotGlazeId,
  type BotMascotMaterial,
  type BotMascotShapeId,
} from "@t3tools/client-runtime/bots";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { cn } from "../../../lib/cn";
import { buildModelOptions } from "../../../lib/modelOptions";
import {
  botModelDefaultsEnvironment,
  botModelDefaultsFromRecord,
  botModelDefaultsFromUpdateValue,
  botModelDefaultsProjectId,
  canEditBotModelDefaults,
  sameBotModelSelection,
} from "../../../state/botModelDefaults";
import { useEnvironmentServerConfig } from "../../../state/entities";
import { useEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../../state/workspace";
import {
  botSoulGoal,
  resolveBotReconfirmTargetEnvironmentId,
  withBotSoulGoal,
  type BotRpcFailure,
} from "../botLogic";
import { useBotDraftGuard } from "../botDraftGuard";
import { BotMascot } from "../BotMascot";
import { ChaosBrandMascot } from "../ChaosBrandMascot";
import {
  useBotHome,
  useBotMemory,
  useMobileBots,
  type BotCallResult,
  type BotRecordView,
  type MobileBotMemoryReturn,
} from "../useMobileBots";
import { BotCard, type BotProfileUpdateInput } from "./botSectionPrimitives";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";
import { BotModelDefaultsEditor, type BotModelDefaultsSaveInput } from "./BotModelDefaultsEditor";

type BotProfileSettingsUpdateInput = BotProfileUpdateInput & {
  readonly mascot?: string | null | undefined;
};

function mascotShapeLabel(shape: BotMascotShapeId, gt: ReturnType<typeof useGT>): string {
  switch (shape) {
    case "cube":
      return gt`Mochi Cube`;
    case "dumpling":
      return gt`Dumpling Dome`;
    case "cloud":
      return gt`Cloud Pebble`;
    case "drop":
      return gt`Pudgy Drop`;
    case "onigiri":
      return gt`Chubby Onigiri`;
    case "bear":
      return gt`Bear-Ear Pebble`;
    case "poop":
      return gt`Swirl Poop`;
  }
}

function mascotGlazeLabel(glaze: BotMascotGlazeId, gt: ReturnType<typeof useGT>): string {
  switch (glaze) {
    case "ivory":
      return gt`Warm Ivory`;
    case "celadon":
      return gt`Mint Celadon`;
    case "apricot":
      return gt`Butter Apricot`;
    case "sky":
      return gt`Sky Celadon`;
    case "lavender":
      return gt`Soft Lavender`;
    case "peach":
      return gt`Peach Blush`;
    case "tangerine":
      return gt`Tangerine Glaze`;
    case "obsidian":
      return gt`Matte Obsidian`;
  }
}

function mascotMaterialLabel(material: BotMascotMaterial, gt: ReturnType<typeof useGT>): string {
  switch (material) {
    case "ceramic":
      return gt`Ceramic`;
    case "plush":
      return gt`Plush`;
  }
}

function ProfileForm(props: {
  readonly bot: BotRecordView;
  readonly environmentId: EnvironmentId;
  readonly coordinatorActiveMachineId: string | null;
  readonly soul: MobileBotMemoryReturn;
  readonly onUpdateProfile: (
    input: BotProfileSettingsUpdateInput,
  ) => Promise<BotCallResult<unknown> | null>;
  readonly onProfileSaved: () => void;
  readonly onModelDefaultsSaved: () => void;
  readonly onRefresh: () => void;
  readonly refreshing: boolean;
}) {
  const gt = useGT();
  const [name, setName] = useState(props.bot.name);
  const [savedName, setSavedName] = useState(props.bot.name);
  const [appearance, setAppearance] = useState<BotMascotAppearance>(() =>
    parseBotMascot(props.bot.mascot, String(props.bot.botId)),
  );
  const [mascotValue, setMascotValue] = useState<string | null>(props.bot.mascot);
  const [savedMascot, setSavedMascot] = useState<string | null>(props.bot.mascot);
  const [purpose, setPurpose] = useState(() => botSoulGoal(props.soul.file?.content ?? null));
  const [savedPurpose, setSavedPurpose] = useState(() =>
    botSoulGoal(props.soul.file?.content ?? null),
  );
  const [syncedRevision, setSyncedRevision] = useState<number | null>(
    props.soul.file?.revision ?? null,
  );
  const [reloadPending, setReloadPending] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [partialNotice, setPartialNotice] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const sourceModelDefaults = botModelDefaultsFromRecord(props.bot);
  const [savedModelDefaultsState, setSavedModelDefaultsState] = useState(() => ({
    botId: props.bot.botId,
    source: sourceModelDefaults,
    values: sourceModelDefaults,
  }));
  const savedModelDefaultsMatchSource =
    savedModelDefaultsState.botId === props.bot.botId &&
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
      botId: props.bot.botId,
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
  const environments = useWorkspaceEnvironments();
  const executionMachineId = resolveBotReconfirmTargetEnvironmentId({
    activeMachineId: props.coordinatorActiveMachineId ?? props.bot.defaultMachine,
    localEnvironmentId: props.environmentId,
  });
  const executionEnvironment =
    executionMachineId === null
      ? null
      : (environments.find(
          (environment) => String(environment.environmentId) === executionMachineId,
        ) ?? null);
  const executionEnvironmentId = executionEnvironment?.environmentId ?? props.environmentId;
  const saveConfig = useEnvironmentServerConfig(props.environmentId);
  const executionConfig = useEnvironmentServerConfig(executionEnvironmentId);
  const modelDefaultsPermission = useAtomValue(
    botModelDefaultsEnvironment.update.permissionAtom(props.environmentId),
  );
  const canOperateModelDefaults =
    useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope) &&
    Boolean(modelDefaultsPermission);
  const updateBotModelDefaults = useAtomCommand(botModelDefaultsEnvironment.update, {
    reportFailure: false,
  });
  const saveEnvironment = environments.find(
    (environment) => String(environment.environmentId) === String(props.environmentId),
  );
  const saveConnected = saveEnvironment?.connectionState === "connected";
  const executionConnected =
    executionEnvironmentId === props.environmentId
      ? saveConnected
      : executionEnvironment?.connectionState === "connected";
  const modelOptions = buildModelOptions(
    executionConfig,
    null,
    undefined,
    botModelDefaultsProjectId(props.bot),
  );
  const modelDefaultsEditable = canEditBotModelDefaults({
    canOperate: canOperateModelDefaults,
    saveConnected,
    executionConnected,
    saveCapabilities: saveConfig?.environment.capabilities,
    executionCapabilities: executionConfig?.environment.capabilities,
  });
  const isBrandStarC = isBrandStarCMascot(appearance);
  const shapePickerKind = appearance.kind === "brand" ? "ceramic" : appearance.kind;
  const soulRevision = props.soul.file?.revision ?? null;
  const profileDirty =
    name.trim() !== savedName ||
    (mascotValue ?? "") !== (savedMascot ?? "") ||
    purpose !== savedPurpose;
  const guarded = useBotDraftGuard({
    dirty: profileDirty || modelDefaultsDirty,
    busy: busy !== null || modelDefaultsSaving,
    busyTitle: gt`Saving changes`,
    busyMessage: gt`Wait for the save to finish before leaving.`,
  });

  if (soulRevision !== syncedRevision) {
    setSyncedRevision(soulRevision);
    const goal = botSoulGoal(props.soul.file?.content ?? null);
    if (reloadPending || purpose === savedPurpose) {
      setPurpose(goal);
      setSavedPurpose(goal);
    }
    if (reloadPending) setReloadPending(false);
  }

  const selectAppearance = (next: BotMascotAppearance) => {
    const normalized: BotMascotAppearance = {
      kind: next.kind,
      ...(next.preset === undefined ? {} : { preset: next.preset }),
      shape: next.shape,
      glaze: next.glaze,
    };
    setAppearance(normalized);
    setMascotValue(serializeBotMascot(normalized));
    setSavedNotice(null);
  };

  const chooseStarC = () => {
    selectAppearance(brandStarCMascotAppearance());
  };

  const chooseMaterial = (material: BotMascotMaterial) => {
    selectAppearance({ kind: material, shape: appearance.shape, glaze: appearance.glaze });
  };

  const chooseShape = (shape: BotMascotShapeId) => {
    selectAppearance({ kind: shapePickerKind, shape, glaze: appearance.glaze });
  };

  const chooseGlaze = (glaze: BotMascotGlazeId) => {
    selectAppearance({ kind: shapePickerKind, shape: appearance.shape, glaze });
  };

  const reloadPurpose = () => {
    if (busy !== null) return;
    setReloadPending(true);
    setConflict(null);
    setError(null);
    setPartialNotice(null);
    setSavedNotice(null);
    props.soul.refresh();
  };

  const saveAll = async () => {
    if (busy !== null || !profileDirty) return;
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
    const nextMascot = mascotValue;
    const profileChanged = nextName !== savedName || (nextMascot ?? "") !== (savedMascot ?? "");
    const purposeChanged = purpose !== savedPurpose;
    let profileSaved = false;
    let purposeSaved = false;
    let purposeFailure: BotRpcFailure | null = null;
    if (profileChanged) {
      const result = await props.onUpdateProfile({ name: nextName, mascot: nextMascot });
      if (result === null) {
        setBusy(null);
        return;
      }
      if (!result.ok) {
        setError(gt`Could not save profile. ${{ message: result.error.message }}`);
        setBusy(null);
        return;
      }
      profileSaved = true;
      const savedBot = (
        result.value as {
          readonly bot?: { readonly name?: string; readonly mascot?: string | null };
        } | null
      )?.bot;
      const resolvedName = savedBot?.name ?? nextName;
      const resolvedMascot = savedBot?.mascot === undefined ? nextMascot : savedBot.mascot;
      setSavedName(resolvedName);
      setName(resolvedName);
      setSavedMascot(resolvedMascot);
      setMascotValue(resolvedMascot);
      if (resolvedMascot !== null) {
        setAppearance(parseBotMascot(resolvedMascot, String(props.bot.botId)));
      }
      props.onProfileSaved();
    }
    if (purposeChanged) {
      const result = await props.soul.save(
        withBotSoulGoal(props.soul.file?.content ?? null, purpose),
      );
      if (result === null) {
        setBusy(null);
        return;
      }
      if (!result.ok) purposeFailure = result.error;
      else {
        purposeSaved = true;
        setSavedPurpose(purpose);
      }
    }
    setBusy(null);
    if (purposeFailure !== null) {
      if (purposeFailure.conflict !== null) setConflict(purposeFailure.message);
      else setError(purposeFailure.message);
      if (profileSaved) {
        setPartialNotice(
          gt`Profile saved, but the purpose was not. Your purpose draft is kept below.`,
        );
      }
      return;
    }
    if (profileSaved || purposeSaved) setSavedNotice(gt`Changes saved.`);
  };

  const saveModelDefaults = async (changes: BotModelDefaultsSaveInput) => {
    if (modelDefaultsSaving || busy !== null || !modelDefaultsEditable) return;
    setModelDefaultsSaving(true);
    setModelDefaultsError(null);
    const result = await updateBotModelDefaults({
      environmentId: props.environmentId,
      input: { botId: props.bot.botId, ...changes },
    });
    setModelDefaultsSaving(false);
    if (result._tag !== "Success") {
      setModelDefaultsError(atomCommandFailureMessage(result));
      return;
    }
    const receiptDefaults = botModelDefaultsFromUpdateValue(result.value);
    if (receiptDefaults === null) {
      setModelDefaultsError(gt`The environment did not return the saved model defaults.`);
      return;
    }
    setSavedModelDefaultsState({
      botId: props.bot.botId,
      source: sourceModelDefaults,
      values: receiptDefaults,
    });
    props.onModelDefaultsSaved();
  };

  const conflictMessage = conflict ?? props.soul.conflict?.message ?? null;

  return (
    <BotSectionFrame
      title={gt`General`}
      guardBack={guarded}
      refresh={{
        accessibilityLabel: gt`Refresh bot`,
        onPress: props.onRefresh,
        disabled: props.refreshing,
      }}
    >
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {partialNotice !== null ? <Notice tone="warning" message={partialNotice} /> : null}
      {conflictMessage !== null ? (
        <View className="gap-2 rounded-2xl border border-danger-border bg-danger p-3">
          <Text className="text-sm font-t3-medium text-danger-foreground">
            {gt`Version conflict`}
          </Text>
          <Text className="text-xs text-danger-foreground">
            {gt`This file changed elsewhere. Your purpose draft was kept and was not overwritten.`}
          </Text>
          <Text selectable className="text-xs text-danger-foreground">
            {conflictMessage}
          </Text>
          <Button
            label={gt`Reload latest`}
            tone="secondary"
            disabled={busy !== null}
            onPress={reloadPurpose}
          />
        </View>
      ) : null}
      {savedNotice !== null ? <Notice message={savedNotice} /> : null}
      {props.soul.error !== null && conflictMessage === null && error === null ? (
        <Notice tone="danger" message={props.soul.error} />
      ) : null}
      <BotCard title={gt`Profile`} subtitle={gt`Avatar, name and purpose`}>
        <View className="flex-row items-center gap-3">
          <View className="size-14 items-center justify-center rounded-2xl border border-border-subtle bg-grouped-card">
            <BotMascot
              mascot={mascotValue}
              botId={String(props.bot.botId)}
              size={44}
              state="idle"
              badge={false}
              testID="bot-settings-mascot-preview"
            />
          </View>
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-xs text-foreground-muted">{gt`Name`}</Text>
            <AppTextInput
              accessibilityLabel={gt`Name`}
              value={name}
              onChangeText={(value) => {
                setName(value);
                setSavedNotice(null);
              }}
              maxLength={64}
            />
          </View>
        </View>
        <View className="gap-2">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">{gt`Mascot`}</Text>
          <Pressable
            testID="bot-settings-mascot-star-c"
            accessibilityRole="radio"
            accessibilityLabel={gt`Chaos · Star-C`}
            accessibilityState={{ selected: isBrandStarC }}
            onPress={chooseStarC}
            className={cn(
              "min-h-11 min-w-11 flex-row items-center gap-2.5 rounded-xl border px-3 py-2 active:opacity-75",
              isBrandStarC ? "border-primary bg-subtle" : "border-border-subtle bg-card",
            )}
          >
            <ChaosBrandMascot size={28} />
            <Text
              className={cn(
                "min-w-0 flex-1 text-sm font-t3-medium",
                isBrandStarC ? "text-foreground" : "text-foreground-muted",
              )}
            >
              {gt`Chaos · Star-C`}
            </Text>
            <SymbolView
              name={isBrandStarC ? "checkmark.circle.fill" : "circle"}
              size={16}
              tintColorClassName={isBrandStarC ? "accent-primary" : "accent-icon-muted"}
            />
          </Pressable>
          <View className="flex-row gap-2">
            {BOT_MASCOT_MATERIALS.map((material) => {
              const selected = !isBrandStarC && appearance.kind === material;
              const label = mascotMaterialLabel(material, gt);
              return (
                <Pressable
                  key={material}
                  testID={`bot-settings-mascot-material-${material}`}
                  accessibilityRole="radio"
                  accessibilityLabel={label}
                  accessibilityState={{ selected }}
                  onPress={() => chooseMaterial(material)}
                  className={cn(
                    "min-h-11 min-w-11 flex-1 items-center justify-center rounded-xl border px-3 py-2 active:opacity-75",
                    selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-sm font-t3-medium",
                      selected ? "text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <View className="flex-row flex-wrap gap-2">
            {BOT_MASCOT_SHAPES.map((shape) => {
              const selected = !isBrandStarC && appearance.shape === shape.id;
              const label = mascotShapeLabel(shape.id, gt);
              return (
                <Pressable
                  key={shape.id}
                  testID={`bot-settings-mascot-shape-${shape.id}`}
                  accessibilityRole="radio"
                  accessibilityLabel={label}
                  accessibilityState={{ selected }}
                  onPress={() => chooseShape(shape.id)}
                  className={cn(
                    "min-h-11 min-w-11 flex-1 basis-[30%] flex-row items-center justify-center gap-1.5 rounded-xl border px-1.5 py-1 active:opacity-75",
                    selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                  )}
                >
                  <BotMascot
                    appearance={{
                      kind: shapePickerKind,
                      shape: shape.id,
                      glaze: appearance.glaze,
                    }}
                    size={24}
                    state="idle"
                    badge={false}
                  />
                  <Text
                    numberOfLines={1}
                    className={cn(
                      "min-w-0 text-[10px] font-t3-medium",
                      selected ? "text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <View className="flex-row flex-wrap gap-2">
            {BOT_MASCOT_GLAZES.map((glaze) => {
              const selected = !isBrandStarC && appearance.glaze === glaze.id;
              const label = mascotGlazeLabel(glaze.id, gt);
              return (
                <Pressable
                  key={glaze.id}
                  testID={`bot-settings-mascot-glaze-${glaze.id}`}
                  accessibilityRole="radio"
                  accessibilityLabel={label}
                  accessibilityState={{ selected }}
                  onPress={() => chooseGlaze(glaze.id)}
                  className={cn(
                    "min-h-11 min-w-11 flex-1 basis-[22%] flex-row items-center justify-center gap-1.5 rounded-xl border px-1.5 py-1.5 active:opacity-75",
                    selected ? "border-primary bg-subtle" : "border-border-subtle bg-card",
                  )}
                >
                  <View
                    className="size-3.5 rounded-full border border-border-subtle"
                    style={{ backgroundColor: glaze.hex }}
                  />
                  <Text
                    numberOfLines={1}
                    className={cn(
                      "min-w-0 flex-1 text-[10px] font-t3-medium",
                      selected ? "text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        <View className="gap-1">
          <Text className="text-xs text-foreground-muted">{gt`Purpose`}</Text>
          <AppTextInput
            accessibilityLabel={gt`Purpose`}
            placeholder={gt`For example, keeps releases moving and drafts release notes after each ship`}
            value={purpose}
            onChangeText={(value) => {
              setPurpose(value);
              setSavedNotice(null);
            }}
            multiline
            textAlignVertical="top"
            className="min-h-20"
          />
          <Text className="text-xs text-foreground-muted">
            {gt`What is this bot responsible for? You can change it later.`}
          </Text>
        </View>
        <Button
          label={busy === "save" ? gt`Saving…` : gt`Save changes`}
          tone="primary"
          loading={busy === "save"}
          disabled={busy !== null || !profileDirty || name.trim().length === 0}
          onPress={() => {
            void saveAll();
          }}
        />
      </BotCard>
      {modelDefaultsError !== null ? <Notice tone="danger" message={modelDefaultsError} /> : null}
      <BotModelDefaultsEditor
        botDefaultModelSelection={savedModelDefaults.botDefaultModelSelection}
        workerDefaultModelSelection={savedModelDefaults.workerDefaultModelSelection}
        modelOptions={modelOptions}
        editable={modelDefaultsEditable && busy === null}
        saving={modelDefaultsSaving}
        onSave={saveModelDefaults}
        onDirtyChange={setModelDefaultsDirty}
      />
    </BotSectionFrame>
  );
}

export function BotProfileSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const soul = useBotMemory(props.environmentId, props.botId, "SOUL.md");
  const botList = useMobileBots(props.environmentId, props.active);
  const bot = home.bot;

  if (props.botId === null || props.environmentId === null || home.disabled || bot === null) {
    return (
      <BotSectionFrame
        title={gt`General`}
        refresh={{
          accessibilityLabel: gt`Refresh bot`,
          onPress: home.refresh,
          disabled: home.loading,
        }}
      >
        <BotSectionState botId={props.botId} home={home}>
          {null}
        </BotSectionState>
      </BotSectionFrame>
    );
  }

  return (
    <ProfileForm
      key={String(bot.botId)}
      bot={bot}
      environmentId={props.environmentId}
      coordinatorActiveMachineId={home.coordinatorStatus?.activeMachineId ?? null}
      soul={soul}
      onUpdateProfile={async (input) => {
        const result = await home.updateBotProfile(input);
        if (result !== null && result.ok) botList.refresh();
        return result;
      }}
      onProfileSaved={botList.refresh}
      onModelDefaultsSaved={() => {
        home.refresh();
        botList.refresh();
      }}
      onRefresh={() => {
        home.refresh();
        soul.refresh();
      }}
      refreshing={home.loading || soul.loading}
    />
  );
}
