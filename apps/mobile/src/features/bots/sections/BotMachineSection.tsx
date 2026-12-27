import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { cn } from "../../../lib/cn";
import {
  activeBotWorkers,
  botMachineLabel,
  botSwitchMovesAllowed,
  resolveBotReconfirmTargetEnvironmentId,
} from "../botLogic";
import { useBotHome } from "../useMobileBots";
import { BotCard, errorMessage, type WorkspaceEnvironment } from "./botSectionPrimitives";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";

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
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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

  const moveTo = async (targetEnvironmentId: string) => {
    if (!movesAllowed || moving !== null) return;
    setMoving(targetEnvironmentId);
    setError(null);
    setNotice(null);
    const result = await home.moveBot({
      targetEnvironmentId,
      expectedEpoch: home.coordinatorStatus?.activeEpoch ?? null,
    });
    setMoving(null);
    if (result !== null && !result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      gt`Moved to ${{ machine: botMachineLabel(environments, targetEnvironmentId, gt`Unknown machine`) }}.`,
    );
  };

  const pickMachine = (targetEnvironmentId: string) => {
    if (moving !== null || !movesAllowed || targetEnvironmentId === activeMachineId) return;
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
            {error !== null ? <Notice tone="danger" message={error} /> : null}
            {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
            {home.coordinatorStatus?.status === "recovering" ? (
              <BotCard
                title={gt`Confirm this bot`}
                subtitle={gt`Replies stay paused until you confirm`}
              >
                <Text className="text-sm text-foreground">
                  {gt`Confirm this bot on ${{ machine: machineLabel }} before replies resume.`}
                </Text>
                {reconfirmTargetEnvironmentId === null ? (
                  <Text className="text-xs text-foreground-muted">
                    {gt`Choose a real machine first.`}
                  </Text>
                ) : (
                  <Button
                    label={
                      reconfirming ? gt`Confirming…` : gt`Confirm on ${{ machine: machineLabel }}`
                    }
                    loading={reconfirming}
                    disabled={busy}
                    onPress={() => void reconfirm()}
                  />
                )}
              </BotCard>
            ) : null}
            {pendingSwitchId !== null ? (
              <BotCard
                title={gt`Paused machine move`}
                subtitle={gt`Cancel it to keep using this bot`}
              >
                <Text className="text-sm text-foreground">
                  {gt`A machine move is paused. Cancel it to keep using this bot.`}
                </Text>
                <Button
                  label={cancelling ? gt`Canceling…` : gt`Cancel switch`}
                  tone="secondary"
                  loading={cancelling}
                  disabled={busy}
                  onPress={() => void cancelSwitch()}
                />
              </BotCard>
            ) : null}
            <BotCard title={gt`Run on`} subtitle={gt`Where this bot runs`}>
              <View className="flex-row items-center gap-3 rounded-xl border border-border-subtle bg-subtle px-3 py-2.5">
                <View className="size-9 items-center justify-center rounded-lg bg-card">
                  <SymbolView
                    name="desktopcomputer"
                    size={17}
                    tintColorClassName="accent-icon-muted"
                    type="monochrome"
                  />
                </View>
                <View className="min-w-0 flex-1">
                  <Text className="text-xs text-foreground-muted">{gt`Current machine`}</Text>
                  <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                    {machineLabel}
                  </Text>
                </View>
                {moving !== null ? (
                  <AppActivityIndicator colorClassName="accent-icon-muted" />
                ) : null}
              </View>
              <View className="gap-2">
                {machineChoices.map((environment) => {
                  const environmentId = String(environment.environmentId);
                  const current = environmentId === activeMachineId;
                  const disabled = busy || !movesAllowed || current;
                  const connected =
                    environment.connectionState === undefined ||
                    environment.connectionState === "connected";
                  return (
                    <Pressable
                      key={environmentId}
                      accessibilityRole="radio"
                      accessibilityLabel={environment.environmentLabel}
                      accessibilityState={{
                        selected: current,
                        disabled,
                        busy: moving === environmentId,
                      }}
                      disabled={disabled}
                      onPress={() => pickMachine(environmentId)}
                      className={cn(
                        "min-h-12 flex-row items-center gap-3 rounded-xl border px-3 py-2 active:opacity-70",
                        current ? "border-primary bg-subtle" : "border-border bg-card",
                        disabled && !current ? "opacity-50" : undefined,
                      )}
                    >
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                          {environment.environmentLabel}
                        </Text>
                        <Text numberOfLines={1} className="text-xs text-foreground-muted">
                          {current ? gt`Current machine` : connected ? gt`Online` : gt`Offline`}
                        </Text>
                      </View>
                      {current ? (
                        <SymbolView
                          name="checkmark"
                          size={15}
                          tintColorClassName="accent-icon-muted"
                          type="monochrome"
                        />
                      ) : moving === environmentId ? (
                        <AppActivityIndicator colorClassName="accent-icon-muted" />
                      ) : (
                        <Text className="text-xs font-t3-medium text-foreground-muted">
                          {gt`Switch`}
                        </Text>
                      )}
                    </Pressable>
                  );
                })}
              </View>
              {activeWorkers.length > 0 && movesAllowed ? (
                <View className="flex-row items-start gap-2 rounded-xl bg-subtle px-3 py-2.5">
                  <SymbolView
                    name="exclamationmark.triangle"
                    size={15}
                    tintColorClassName="accent-icon-muted"
                    type="monochrome"
                  />
                  <Text className="min-w-0 flex-1 text-xs text-foreground">
                    {gt`${{ count: String(activeWorkers.length) }} active workers may be interrupted when you move this bot.`}
                  </Text>
                </View>
              ) : null}
              {!movesAllowed ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`Finish or cancel the current machine switch before moving this bot again.`}
                </Text>
              ) : null}
            </BotCard>
          </>
        )}
      </BotSectionState>
    </BotSectionFrame>
  );
}
