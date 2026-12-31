import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../../components/ui/AppText";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import * as Dialog from "../../../components/ui/Dialog";
import { botSwitchMoveMode, isBotHomeAuthorityMismatchText } from "@t3tools/client-runtime/bots";
import {
  activeBotWorkers,
  botMachineLabel,
  botSwitchMovesAllowed,
  resolveBotReconfirmTargetEnvironmentId,
} from "../botLogic";
import { useBotHome, type BotPreflightReportView } from "../useMobileBots";
import {
  AdvancedActionsCard,
  AdvancedHomeAuthorityCard,
  AdvancedUndeliveredResultsCard,
  BotStatusHostCard,
} from "./BotDiagnosticsDetails";
import { ThreadControlCard } from "./BotWorkersSection";
import {
  BotNotice,
  errorMessage,
  formatMoment,
  type WorkspaceEnvironment,
} from "./botSectionPrimitives";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";

const createSwitchId = (): string => {
  const cryptoApi = (
    globalThis as { readonly crypto?: { readonly randomUUID?: () => string } | undefined }
  ).crypto;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  return `switch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

export function BotMachineSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const environments = props.environments;
  const [moving, setMoving] = useState<string | null>(null);
  const [reconfirming, setReconfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [offlineTakeover, setOfflineTakeover] = useState<{
    readonly targetEnvironmentId: string;
    readonly preflight: BotPreflightReportView;
    readonly switchId: string;
  } | null>(null);
  const bot = home.bot;
  const localEnvironmentId = props.environmentId === null ? null : String(props.environmentId);
  const rawActiveMachineId =
    home.coordinatorStatus?.activeMachineId ?? bot?.defaultMachine ?? props.environmentId;
  const activeMachineId =
    resolveBotReconfirmTargetEnvironmentId({
      activeMachineId: rawActiveMachineId,
      localEnvironmentId,
    }) ?? "";
  const machineLabel = botMachineLabel(environments, activeMachineId, gt`Unknown machine`);
  const recordedHomeMachineId = home.coordinatorStatus?.recordedHomeMachineId ?? null;
  const homeMachineLabel =
    recordedHomeMachineId === null || recordedHomeMachineId.length === 0
      ? gt`Not recorded yet`
      : botMachineLabel(environments, recordedHomeMachineId, gt`Unknown machine`);
  const movesAllowed = botSwitchMovesAllowed(home.coordinatorStatus);
  const activeWorkers = activeBotWorkers(home.workers ?? []);
  const reconfirmTargetEnvironmentId =
    home.coordinatorStatus?.status === "recovering"
      ? resolveBotReconfirmTargetEnvironmentId({
          activeMachineId: home.coordinatorStatus.activeMachineId,
          localEnvironmentId,
        })
      : null;
  const pendingSwitchId =
    home.coordinatorStatus?.status === "paused_switching"
      ? home.coordinatorStatus.pendingSwitchId
      : null;
  const busy = moving !== null || reconfirming || cancelling;
  const machineChoices = environments.filter((environment) => environment.isEnabled !== false);
  const offlineTargetLabel =
    offlineTakeover === null
      ? ""
      : botMachineLabel(environments, offlineTakeover.targetEnvironmentId, gt`Unknown machine`);
  const offlineLastConfirmed =
    formatMoment(offlineTakeover?.preflight.lastConfirmedAt ?? null) ?? gt`Unknown`;
  const offlineActions = offlineTakeover?.preflight.unresolvedActions ?? [];
  const offlineWorkers = offlineTakeover?.preflight.sourceBoundWorkers ?? [];

  const moveTo = async (
    targetEnvironmentId: string,
    options?: { readonly sourceOffline?: boolean; readonly switchId?: string },
  ) => {
    if (!movesAllowed || moving !== null) return;
    setMoving(targetEnvironmentId);
    setError(null);
    setNotice(null);
    const result = await home.moveBot({
      targetEnvironmentId,
      expectedEpoch: home.coordinatorStatus?.activeEpoch ?? null,
      ...(options?.sourceOffline === true ? { sourceOffline: true } : {}),
      ...(options?.switchId === undefined ? {} : { switchId: options.switchId }),
    });
    setMoving(null);
    if (result !== null && !result.ok) {
      setError(errorMessage(result));
      return;
    }
    setOfflineTakeover(null);
    setNotice(
      gt`Moved to ${{ machine: botMachineLabel(environments, targetEnvironmentId, gt`Unknown machine`) }}.`,
    );
  };

  const proceedWithMove = (targetEnvironmentId: string) => {
    if (activeWorkers.length > 0) {
      Dialog.confirm({
        title: gt`Move this bot?`,
        message: gt`${{ count: String(activeWorkers.length) }} active workers may be interrupted when this bot moves to another machine.`,
        confirmText: gt`Move anyway`,
        destructive: true,
        onConfirm: () => {
          void moveTo(targetEnvironmentId);
        },
      });
      return;
    }
    void moveTo(targetEnvironmentId);
  };

  const pickMachine = (targetEnvironmentId: string) => {
    if (moving !== null || !movesAllowed || targetEnvironmentId === activeMachineId) return;
    setError(null);
    setNotice(null);
    const runPreflight = (home as { readonly runSwitchPreflight?: typeof home.runSwitchPreflight })
      .runSwitchPreflight;
    if (typeof runPreflight !== "function") {
      proceedWithMove(targetEnvironmentId);
      return;
    }
    setMoving(targetEnvironmentId);
    void (async () => {
      const result = await runPreflight(targetEnvironmentId);
      setMoving(null);
      if (result === null) return;
      if (!result.ok) {
        setError(errorMessage(result));
        return;
      }
      const mode = botSwitchMoveMode(result.value);
      if (mode === "home_offline") {
        setError(gt`Home machine is offline; cannot switch right now`);
        return;
      }
      if (mode === "offline_takeover") {
        setOfflineTakeover({
          targetEnvironmentId,
          preflight: result.value,
          switchId: createSwitchId(),
        });
        return;
      }
      proceedWithMove(targetEnvironmentId);
    })();
  };

  const reconfirm = async () => {
    if (reconfirmTargetEnvironmentId === null || reconfirming) return;
    setReconfirming(true);
    setError(null);
    setNotice(null);
    const result = await home.reconfirmCoordinator(reconfirmTargetEnvironmentId);
    setReconfirming(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  const cancelSwitch = async () => {
    if (pendingSwitchId === null || cancelling) return;
    setCancelling(true);
    setError(null);
    setNotice(null);
    const result = await home.cancelSwitch(pendingSwitchId);
    setCancelling(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  return (
    <BotSectionFrame
      title={gt`Machine`}
      refresh={{
        accessibilityLabel: gt`Refresh machine`,
        onPress: home.refresh,
        disabled: home.loading,
      }}
    >
      <BotSectionState botId={props.botId} home={home}>
        {bot === null ? null : (
          <>
            {error !== null ? <BotNotice tone="danger" message={error} /> : null}
            {notice !== null ? (
              <BotNotice message={notice} onDismiss={() => setNotice(null)} />
            ) : null}
            {home.coordinatorStatus?.status === "recovering" ? (
              <ListSection
                title={gt`Confirm this bot`}
                separated
                footer={gt`Replies stay paused until you confirm.`}
              >
                <Text className="px-4 py-3 text-sm text-foreground">
                  {gt`Confirm this bot on ${{ machine: machineLabel }} before replies resume.`}
                </Text>
                {reconfirmTargetEnvironmentId === null ? (
                  <Text className="px-4 pb-3 text-xs text-foreground-muted">
                    {gt`Choose a real machine first.`}
                  </Text>
                ) : (
                  <ListActionRow
                    icon="checkmark"
                    label={
                      reconfirming ? gt`Confirming…` : gt`Confirm on ${{ machine: machineLabel }}`
                    }
                    loading={reconfirming}
                    disabled={busy}
                    onPress={() => void reconfirm()}
                  />
                )}
              </ListSection>
            ) : null}
            {pendingSwitchId !== null ? (
              <ListSection
                title={gt`Paused machine move`}
                separated
                footer={gt`Cancel it to keep using this bot.`}
              >
                <Text className="px-4 py-3 text-sm text-foreground">
                  {gt`A machine move is paused. Cancel it to keep using this bot.`}
                </Text>
                <ListActionRow
                  icon="xmark"
                  label={cancelling ? gt`Canceling…` : gt`Cancel switch`}
                  loading={cancelling}
                  disabled={busy}
                  onPress={() => void cancelSwitch()}
                />
              </ListSection>
            ) : null}
            <ListSection
              title={gt`Machine`}
              separated
              footer={
                movesAllowed
                  ? gt`Home: ${{ machine: homeMachineLabel }}`
                  : gt`Finish or cancel the current machine switch before moving this bot again. Home: ${{ machine: homeMachineLabel }}`
              }
            >
              <ListRow
                icon="desktopcomputer"
                label={gt`Run on`}
                detail={moving !== null ? gt`Moving…` : machineLabel}
                disabled={busy}
                onPress={() => setPickerOpen(true)}
              />
              {activeWorkers.length > 0 && movesAllowed ? (
                <Text className="px-4 pb-3 text-xs text-foreground-muted">
                  {gt`${{ count: String(activeWorkers.length) }} active workers may be interrupted when you move this bot.`}
                </Text>
              ) : null}
              {moving !== null ? (
                <View className="items-center pb-3">
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                </View>
              ) : null}
            </ListSection>
            <ListSection separated>
              <ListRow
                icon="gearshape"
                label={gt`Advanced`}
                description={gt`Home authority, undelivered results, diagnostics, workers`}
                detail={advancedOpen ? gt`Hide` : gt`Show`}
                onPress={() => setAdvancedOpen((open) => !open)}
              />
            </ListSection>
            {advancedOpen ? (
              <>
                <AdvancedHomeAuthorityCard
                  mismatchText={
                    home.error !== null && isBotHomeAuthorityMismatchText(home.error)
                      ? home.error
                      : null
                  }
                  recordedHomeMachineId={recordedHomeMachineId}
                  environments={environments}
                  localEnvironmentId={props.environmentId}
                  lastRebind={home.homeAuthorityRebind}
                  onRebind={home.rebindHomeAuthority}
                />
                <AdvancedUndeliveredResultsCard results={home.undeliveredResults ?? []} />
                <BotStatusHostCard
                  bot={bot}
                  status={home.coordinatorStatus}
                  environments={environments}
                  localEnvironmentId={props.environmentId}
                />
                <AdvancedActionsCard
                  actions={home.actions ?? []}
                  environments={environments}
                  localEnvironmentId={props.environmentId}
                  onRecheck={home.recheckAction}
                />
                <ThreadControlCard
                  workers={home.workers ?? []}
                  workerIds={home.workerIds ?? {}}
                  control={home.threadControl}
                  initialThreadId={null}
                  botId={String(bot.botId)}
                  mascot={bot.mascot ?? null}
                  environmentId={props.environmentId}
                  environments={environments}
                  onInspect={home.inspectThreadControl}
                  onTakeOver={home.takeOverThread}
                  onHandBack={home.handBackThread}
                  onStop={home.stopWorker}
                  onHandOff={home.handOffThread}
                  workerBindingId={home.workerBindingId}
                />
              </>
            ) : null}
          </>
        )}
      </BotSectionState>
      {pickerOpen ? (
        <Sheet title={gt`Run on`} onClose={() => setPickerOpen(false)}>
          <SheetScrollView
            accessibilityViewIsModal
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
          >
            <ListSection
              title={gt`Run on`}
              separated
              footer={gt`Offline hosts cannot be selected. Moving while work is running may interrupt active workers.`}
            >
              {machineChoices.map((environment) => {
                const environmentId = String(environment.environmentId);
                const current = environmentId === activeMachineId;
                const connected =
                  environment.connectionState === undefined ||
                  environment.connectionState === "connected";
                return (
                  <ListChoiceRow
                    key={environmentId}
                    label={environment.environmentLabel}
                    description={
                      current ? gt`Current machine` : connected ? gt`Online` : gt`Offline`
                    }
                    selected={current}
                    disabled={busy || !movesAllowed || !connected || current}
                    onPress={() => {
                      setPickerOpen(false);
                      pickMachine(environmentId);
                    }}
                  />
                );
              })}
            </ListSection>
          </SheetScrollView>
        </Sheet>
      ) : null}
      {offlineTakeover !== null ? (
        <Sheet
          title={gt`Continue from last saved progress`}
          onClose={() => {
            if (moving !== null) return;
            setOfflineTakeover(null);
            setError(null);
          }}
        >
          <SheetScrollView
            accessibilityViewIsModal
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
          >
            <ListSection
              title={gt`Source machine is offline`}
              separated
              footer={gt`The source machine stopped answering. Continue on ${{ machine: offlineTargetLabel }} from the last saved progress?`}
            >
              {error !== null ? <BotNotice tone="danger" message={error} /> : null}
              <Text className="px-4 py-3 text-sm text-foreground">
                {gt`Last confirmed: ${{ time: offlineLastConfirmed }}`}
              </Text>
              <Text className="px-4 pb-2 text-sm text-foreground">
                {gt`Unsynced or in-flight actions: ${{ count: String(offlineActions.length) }}`}
              </Text>
              {offlineActions.map((action) => (
                <Text key={action.actionId} className="px-4 pb-1 text-xs text-foreground-muted">
                  {gt`${{ description: action.description || action.actionId }} (${{ status: action.status }})`}
                </Text>
              ))}
              <Text className="px-4 pt-2 pb-2 text-sm text-foreground">
                {gt`Workers bound to the source machine: ${{ count: String(offlineWorkers.length) }}`}
              </Text>
              {offlineWorkers.map((worker) => (
                <Text key={worker.workerId} className="px-4 pb-1 text-xs text-foreground-muted">
                  {gt`${{ worker: worker.title || worker.workerId }} (${{ status: worker.status }})`}
                </Text>
              ))}
              <ListActionRow
                icon="checkmark"
                label={moving !== null ? gt`Continuing…` : gt`Continue from last saved progress`}
                loading={moving !== null}
                disabled={busy}
                onPress={() => {
                  const draft = offlineTakeover;
                  void moveTo(draft.targetEnvironmentId, {
                    sourceOffline: true,
                    switchId: draft.switchId,
                  });
                }}
              />
              <ListActionRow
                icon="xmark"
                label={gt`Cancel`}
                disabled={moving !== null}
                onPress={() => {
                  setOfflineTakeover(null);
                  setError(null);
                }}
              />
            </ListSection>
          </SheetScrollView>
        </Sheet>
      ) : null}
    </BotSectionFrame>
  );
}
