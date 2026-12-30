import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import {
  brandStarCMascotAppearance,
  parseBotMascot,
  serializeBotMascot,
  type BotMascotAppearance,
} from "@t3tools/client-runtime/bots";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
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
import { botSoulGoal, resolveBotReconfirmTargetEnvironmentId, withBotSoulGoal } from "../botLogic";
import { useBotDraftGuard } from "../botDraftGuard";
import { BotCreateAppearanceSheet, mascotAppearanceSummary } from "../BotCreateAppearance";
import { BotMascot } from "../BotMascot";
import {
  useBotHome,
  useBotMemory,
  useMobileBots,
  type BotCallResult,
  type BotRecordView,
  type MobileBotMemoryReturn,
} from "../useMobileBots";
import {
  BotNotice,
  InlineSaveMark,
  useSaveFeedback,
  useSerializedFieldSave,
  type BotProfileUpdateInput,
  type SaveStatus,
} from "./botSectionPrimitives";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";
import { BotModelDefaultsEditor, type BotModelDefaultsSaveInput } from "./BotModelDefaultsEditor";

type BotProfileSettingsUpdateInput = BotProfileUpdateInput & {
  readonly mascot?: string | null | undefined;
};

type SoulLoadState = "loading" | "loaded" | "missing" | "error";

function statusForDraft(
  status: SaveStatus,
  matchesCommitted: boolean,
  uncertain: boolean,
): SaveStatus {
  if (status === "failed" && matchesCommitted && !uncertain) return "idle";
  if (status === "saved" && (!matchesCommitted || uncertain)) return "idle";
  return status;
}

function SavedListInputRow(props: {
  readonly status: SaveStatus;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}) {
  return (
    <View>
      {props.children}
      {props.status === "idle" ? null : (
        <View className="-mt-1 flex-row justify-end px-4 pb-2">
          <InlineSaveMark status={props.status} onRetry={props.onRetry} />
        </View>
      )}
    </View>
  );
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
  const botId = String(props.bot.botId);
  const scopeKey = `${String(props.environmentId)}:${botId}`;
  const aliveRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks whether queued saves may still apply after unmount
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const nameSave = useSaveFeedback();
  const mascotSave = useSaveFeedback();
  const purposeSave = useSaveFeedback();
  const [name, setName] = useState(props.bot.name);
  const [savedName, setSavedName] = useState(props.bot.name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [mascot, setMascot] = useState(props.bot.mascot ?? "");
  const [savedMascot, setSavedMascot] = useState(props.bot.mascot ?? "");
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [purpose, setPurpose] = useState(() => botSoulGoal(props.soul.file?.content ?? null));
  const [savedPurpose, setSavedPurpose] = useState(() =>
    botSoulGoal(props.soul.file?.content ?? null),
  );
  const [syncedRevision, setSyncedRevision] = useState<number | null>(
    props.soul.file?.revision ?? null,
  );
  const [reloadPending, setReloadPending] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [purposeError, setPurposeError] = useState<string | null>(null);
  const soulWaitersRef = useRef<Array<{ readonly revision: number; readonly resolve: () => void }>>(
    [],
  );
  const soulRef = useRef(props.soul);
  const soulContentRef = useRef<string | null>(props.soul.file?.content ?? null);
  const requiredSoulRevisionRef = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs external SOUL.md props into the save queue references and releases revision waiters
  useEffect(() => {
    soulRef.current = props.soul;
    soulContentRef.current = props.soul.file?.content ?? null;
    const revision = props.soul.file?.revision ?? null;
    if (revision === null) return;
    const ready = soulWaitersRef.current.filter((waiter) => waiter.revision <= revision);
    if (ready.length === 0) return;
    soulWaitersRef.current = soulWaitersRef.current.filter((waiter) => !ready.includes(waiter));
    for (const waiter of ready) waiter.resolve();
  }, [props.soul]);

  const soulLoadState: SoulLoadState =
    props.soul.file !== null
      ? props.soul.file.content === null
        ? "missing"
        : "loaded"
      : props.soul.error !== null
        ? "error"
        : "loading";
  const purposeBaselineReady = soulLoadState === "loaded" || soulLoadState === "missing";

  const waitForSoulRevision = async (expected: number): Promise<void> => {
    if (soulRef.current.file !== null && soulRef.current.file.revision >= expected) return;
    await new Promise<void>((resolve) => {
      soulWaitersRef.current = [...soulWaitersRef.current, { revision: expected, resolve }];
    });
  };

  const nameField = useSerializedFieldSave<string>({
    scopeKey: `${scopeKey}:name`,
    initial: savedName,
    same: (left, right) => left === right,
    isScopeCurrent: (expected) => aliveRef.current && expected === `${scopeKey}:name`,
    save: async (value) => {
      const result = await props.onUpdateProfile({ name: value });
      if (result === null) return { ok: false, kind: "stale" };
      if (!result.ok) return { ok: false, message: result.error.message };
      const savedBot = (result.value as { readonly bot?: { readonly name?: string } } | null)?.bot;
      return { ok: true, saved: (savedBot?.name ?? value).trim() };
    },
    onCommitted: (committed, sent) => {
      setSavedName(committed);
      setName((current) => (current.trim() === sent ? committed : current));
    },
    onSaved: () => {
      props.onProfileSaved();
    },
    onFailed: (_sent, failure) => {
      if (failure.kind === "stale") return;
      setNameError(failure.message ?? gt`Could not save profile.`);
    },
  });

  const mascotField = useSerializedFieldSave<string>({
    scopeKey: `${scopeKey}:mascot`,
    initial: savedMascot.trim(),
    same: (left, right) => left === right,
    isScopeCurrent: (expected) => aliveRef.current && expected === `${scopeKey}:mascot`,
    save: async (value) => {
      const result = await props.onUpdateProfile({ mascot: value.length === 0 ? null : value });
      if (result === null) return { ok: false, kind: "stale" };
      if (!result.ok) return { ok: false, message: result.error.message };
      const savedBot = (
        result.value as { readonly bot?: { readonly mascot?: string | null } } | null
      )?.bot;
      const canonical = savedBot?.mascot ?? (value.length === 0 ? null : value);
      return { ok: true, saved: (canonical ?? "").trim() };
    },
    onCommitted: (committed, sent) => {
      setSavedMascot(committed);
      setMascot((current) => (current.trim() === sent ? committed : current));
    },
    onSaved: () => {
      props.onProfileSaved();
    },
  });

  const purposeField = useSerializedFieldSave<string>({
    scopeKey: `${scopeKey}:purpose`,
    initial: savedPurpose,
    same: (left, right) => left === right,
    isScopeCurrent: (expected) => aliveRef.current && expected === `${scopeKey}:purpose`,
    save: async (value) => {
      if (!purposeBaselineReady) return { ok: false, kind: "stale" };
      const requiredRevision = requiredSoulRevisionRef.current;
      if (requiredRevision !== null) await waitForSoulRevision(requiredRevision);
      const currentSoul = soulRef.current;
      if (currentSoul.file === null && currentSoul.error !== null) {
        return { ok: false, kind: "stale" };
      }
      const result = await currentSoul.save(withBotSoulGoal(soulContentRef.current, value));
      if (result === null) return { ok: false, kind: "stale" };
      if (!result.ok) {
        if (result.error.conflict !== null) {
          return { ok: false, kind: "conflict", message: result.error.message };
        }
        return { ok: false, message: result.error.message };
      }
      soulContentRef.current = result.value.content;
      requiredSoulRevisionRef.current = result.value.revision;
      return { ok: true, saved: value };
    },
    onCommitted: (committed) => {
      setSavedPurpose(committed);
    },
    onSaved: (committed) => {
      setSavedPurpose(committed);
      setConflict(null);
      setPurposeError(null);
    },
    onFailed: (_sent, failure) => {
      if (failure.kind === "stale") return;
      if (failure.kind === "conflict") {
        setConflict(failure.message ?? gt`SOUL.md changed elsewhere.`);
      } else {
        setPurposeError(failure.message ?? gt`Could not save this Bot's purpose.`);
      }
    },
  });

  const soulRevision = props.soul.file?.revision ?? null;
  if (soulRevision !== syncedRevision) {
    setSyncedRevision(soulRevision);
    const goal = botSoulGoal(props.soul.file?.content ?? null);
    if (reloadPending || purpose === savedPurpose) {
      setPurpose(goal);
      setSavedPurpose(goal);
      purposeField.reset(goal);
    }
    if (reloadPending) setReloadPending(false);
  }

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

  const commitName = (raw?: string): void => {
    const nextName = (raw ?? name).trim();
    if (nextName.length === 0) {
      setNameError(gt`Name is required.`);
      return;
    }
    setNameError(null);
    if (!nameField.needsSave(nextName)) return;
    void trackFieldSave(nameSave, nameField.request(nextName));
  };

  const commitMascot = (raw?: string): void => {
    const nextMascot = (raw ?? mascot).trim();
    if (!mascotField.needsSave(nextMascot)) return;
    void trackFieldSave(mascotSave, mascotField.request(nextMascot));
  };

  const commitPurpose = (raw?: string): void => {
    if (!purposeBaselineReady) return;
    const latestPurpose = raw ?? purpose;
    if (!purposeField.needsSave(latestPurpose)) {
      setPurposeError(null);
      setConflict(null);
      return;
    }
    setPurposeError(null);
    setConflict(null);
    void trackFieldSave(purposeSave, purposeField.request(latestPurpose));
  };

  const reloadPurpose = () => {
    setReloadPending(true);
    setConflict(null);
    setPurposeError(null);
    props.soul.refresh();
  };

  const appearance = parseBotMascot(mascot, botId);
  const shapePickerKind = appearance.kind === "brand" ? "ceramic" : appearance.kind;
  const customEmoji = appearance.customEmoji ?? "";
  const chooseAppearance = (next: BotMascotAppearance) => {
    const normalized: BotMascotAppearance = {
      kind: next.kind,
      ...(next.preset === undefined ? {} : { preset: next.preset }),
      shape: next.shape,
      glaze: next.glaze,
    };
    const serialized = serializeBotMascot(normalized);
    setMascot(serialized);
    commitMascot(serialized);
  };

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

  const profileDirty =
    name.trim() !== savedName ||
    mascot.trim() !== savedMascot.trim() ||
    purpose !== savedPurpose ||
    nameField.uncertain ||
    mascotField.uncertain ||
    purposeField.uncertain ||
    nameField.pending ||
    mascotField.pending ||
    purposeField.pending;
  const guarded = useBotDraftGuard({
    dirty: profileDirty || modelDefaultsDirty,
    busy: nameField.pending || mascotField.pending || purposeField.pending || modelDefaultsSaving,
    busyTitle: gt`Saving changes`,
    busyMessage: gt`Wait for the save to finish before leaving.`,
  });

  const saveModelDefaults = async (changes: BotModelDefaultsSaveInput): Promise<boolean> => {
    if (!modelDefaultsEditable) return false;
    setModelDefaultsSaving(true);
    setModelDefaultsError(null);
    const result = await updateBotModelDefaults({
      environmentId: props.environmentId,
      input: { botId: props.bot.botId, ...changes },
    });
    setModelDefaultsSaving(false);
    if (result._tag !== "Success") {
      setModelDefaultsError(atomCommandFailureMessage(result));
      return false;
    }
    const receiptDefaults = botModelDefaultsFromUpdateValue(result.value);
    if (receiptDefaults === null) {
      setModelDefaultsError(gt`The environment did not return the saved model defaults.`);
      return false;
    }
    setSavedModelDefaultsState({
      botId: props.bot.botId,
      source: sourceModelDefaults,
      values: receiptDefaults,
    });
    props.onModelDefaultsSaved();
    return true;
  };

  const conflictMessage = conflict ?? props.soul.conflict?.message ?? null;
  const emojiStatus = statusForDraft(
    mascotSave.status,
    mascot.trim() === savedMascot.trim(),
    mascotField.uncertain,
  );
  const avatarStatus = emojiStatus;
  const nameStatus = statusForDraft(
    nameSave.status,
    name.trim() === savedName,
    nameField.uncertain,
  );
  const purposeStatus = statusForDraft(
    purposeSave.status,
    purpose === savedPurpose,
    purposeField.uncertain,
  );
  const avatarDetail =
    customEmoji.length > 0 ? gt`Custom emoji` : mascotAppearanceSummary(appearance, gt);
  const purposeDisabled = !purposeBaselineReady;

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
      {props.soul.error !== null && conflictMessage === null ? (
        <BotNotice tone="danger" message={props.soul.error} />
      ) : null}
      {conflictMessage !== null ? (
        <View className="gap-2">
          <BotNotice
            tone="danger"
            title={gt`Version conflict`}
            message={gt`This file changed elsewhere. Your purpose draft was kept and was not overwritten. ${{ conflict: conflictMessage }}`}
          />
          <ListSection separated>
            <ListRow icon="arrow.clockwise" label={gt`Reload latest`} onPress={reloadPurpose} />
          </ListSection>
        </View>
      ) : null}
      {purposeError !== null ? <BotNotice tone="danger" message={purposeError} /> : null}
      {nameError !== null ? <BotNotice tone="danger" message={nameError} /> : null}
      {modelDefaultsError !== null ? (
        <BotNotice tone="danger" message={modelDefaultsError} />
      ) : null}
      <ListSection
        title={gt`Profile`}
        separated
        footer={gt`An emoji takes precedence as the avatar; clear it to restore the appearance. Changes save automatically.`}
      >
        <View testID="bot-settings-avatar-row">
          <ListRow
            leading={
              <BotMascot
                mascot={mascot}
                botId={botId}
                size={28}
                state="idle"
                badge={false}
                testID="bot-settings-mascot-preview"
              />
            }
            label={gt`Avatar`}
            mark={
              <InlineSaveMark
                status={avatarStatus}
                onRetry={() => commitMascot()}
                testID="bot-settings-avatar-status"
              />
            }
            detail={avatarDetail}
            onPress={() => setAppearanceOpen(true)}
          />
        </View>
        <SavedListInputRow
          status={nameStatus}
          onRetry={() => {
            commitName();
          }}
        >
          <ListInputRow
            label={gt`Name`}
            value={name}
            placeholder={gt`Name`}
            onChangeText={(value) => {
              nameSave.track(undefined);
              setName(value.slice(0, 64));
              setNameError(null);
            }}
            onEndEditing={(value) => commitName(value)}
            onSubmit={(value) => commitName(value)}
            returnKeyType="done"
          />
        </SavedListInputRow>
        <SavedListInputRow
          status={emojiStatus}
          onRetry={() => {
            commitMascot();
          }}
        >
          <ListInputRow
            label={gt`Custom emoji`}
            value={customEmoji}
            placeholder={gt`Optional emoji`}
            onChangeText={(value) => {
              mascotSave.track(undefined);
              if (value.trim().length === 0) {
                const current = parseBotMascot(mascot, botId);
                setMascot(
                  serializeBotMascot({
                    kind: current.kind,
                    ...(current.preset === undefined ? {} : { preset: current.preset }),
                    shape: current.shape,
                    glaze: current.glaze,
                  }),
                );
                return;
              }
              setMascot(value);
            }}
            onEndEditing={(value) => {
              if (value.trim().length === 0) commitMascot();
              else commitMascot(value);
            }}
            onSubmit={(value) => {
              if (value.trim().length === 0) commitMascot();
              else commitMascot(value);
            }}
            returnKeyType="done"
          />
        </SavedListInputRow>
        <SavedListInputRow
          status={purposeStatus}
          onRetry={() => {
            commitPurpose();
          }}
        >
          <ListInputRow
            label={gt`Purpose`}
            value={purpose}
            placeholder={gt`What is this bot responsible for?`}
            multiline
            disabled={purposeDisabled}
            onChangeText={(value) => {
              purposeSave.track(undefined);
              setPurpose(value);
            }}
            onEndEditing={(value) => commitPurpose(value)}
          />
        </SavedListInputRow>
      </ListSection>
      <BotModelDefaultsEditor
        scopeKey={scopeKey}
        botDefaultModelSelection={savedModelDefaults.botDefaultModelSelection}
        workerDefaultModelSelection={savedModelDefaults.workerDefaultModelSelection}
        modelOptions={modelOptions}
        editable={modelDefaultsEditable}
        saving={modelDefaultsSaving}
        onSave={saveModelDefaults}
        onDirtyChange={setModelDefaultsDirty}
      />
      {appearanceOpen ? (
        <BotCreateAppearanceSheet
          appearance={appearance}
          previewState="idle"
          onChooseStarC={() => chooseAppearance(brandStarCMascotAppearance(botId))}
          onChooseMaterial={(material) =>
            chooseAppearance({
              kind: material,
              shape: appearance.shape,
              glaze: appearance.glaze,
            })
          }
          onChooseShape={(shape) =>
            chooseAppearance({ kind: shapePickerKind, shape, glaze: appearance.glaze })
          }
          onChooseGlaze={(glaze) =>
            chooseAppearance({ kind: shapePickerKind, shape: appearance.shape, glaze })
          }
          onClose={() => setAppearanceOpen(false)}
        />
      ) : null}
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
