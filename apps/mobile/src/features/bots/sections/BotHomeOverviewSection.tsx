import type { MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  botIsApprovalWaitKind,
  botWaitKindLabel,
  resolveBotMascotState,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { Menu } from "../../../components/ui/Menu";
import { Notice } from "../../../components/ui/Notice";
import {
  activeBotWorkers,
  botMachineLabel,
  botNeedFallbackTitle,
  botNeedWaitId,
  botSwitchMovesAllowed,
  botWaitAnswerNotice,
  botWaitVersion,
  resolveBotReconfirmTargetEnvironmentId,
  sortBotNeedsApprovalFirst,
  type BotWaitDecisionKind,
  type MobileBotWorkerSummary,
} from "../botLogic";
import { BotMascot } from "../BotMascot";
import type {
  BotCoordinatorStateView,
  BotNowView,
  BotRecordView,
  MobileBotHomeReturn,
  MobileBotWaitRow,
} from "../useMobileBots";
import { OrcaSection, errorMessage, type WorkspaceEnvironment } from "./botSectionPrimitives";

export function TopSummaryCard(props: {
  readonly bot: BotRecordView;
  readonly needsYou: number;
  readonly working: number;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly coordinator: BotCoordinatorStateView | null;
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly onMove: MobileBotHomeReturn["moveBot"];
  readonly onReconfirm: MobileBotHomeReturn["reconfirmCoordinator"];
  readonly onCancelSwitch: MobileBotHomeReturn["cancelSwitch"];
  readonly onSetStatus: MobileBotHomeReturn["setBotStatus"];
}) {
  const gt = useGT();
  const [moving, setMoving] = useState(false);
  const [reconfirming, setReconfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeWorkers = activeBotWorkers(props.workers);
  const rawActiveMachineId = props.coordinator?.activeMachineId ?? props.bot.defaultMachine;
  const localEnvironmentId =
    props.localEnvironmentId === null ? null : String(props.localEnvironmentId);
  const activeMachineId =
    resolveBotReconfirmTargetEnvironmentId({
      activeMachineId: rawActiveMachineId,
      localEnvironmentId,
    }) ?? "";
  const machineLabel = botMachineLabel(props.environments, activeMachineId, gt`Unknown machine`);
  const movesAllowed = botSwitchMovesAllowed(props.coordinator);
  const mutating = moving || reconfirming || cancelling || togglingStatus;
  const reconfirmTargetEnvironmentId =
    props.coordinator?.status === "recovering"
      ? resolveBotReconfirmTargetEnvironmentId({
          activeMachineId: props.coordinator.activeMachineId,
          localEnvironmentId,
        })
      : null;
  const pendingSwitchId =
    props.coordinator?.status === "paused_switching" ? props.coordinator.pendingSwitchId : null;
  const mascotState = resolveBotMascotState({
    paused: props.bot.status !== "active",
    needsYou: props.needsYou > 0,
    working: props.working > 0,
  });
  const statusLabel =
    props.bot.status === "active"
      ? gt`Active`
      : props.bot.status === "paused"
        ? gt`Paused`
        : gt`Archived`;
  const machineActions: MenuAction[] = props.environments
    .filter((environment) => environment.isEnabled !== false)
    .map((environment) => ({
      id: String(environment.environmentId),
      title: environment.environmentLabel,
      state: String(environment.environmentId) === activeMachineId ? "on" : undefined,
      attributes: {
        disabled: moving || !movesAllowed || String(environment.environmentId) === activeMachineId,
      },
    }));

  const moveTo = async (targetEnvironmentId: string) => {
    if (!movesAllowed) return;
    setMoving(true);
    setError(null);
    const result = await props.onMove({
      targetEnvironmentId,
      expectedEpoch: props.coordinator?.activeEpoch ?? null,
    });
    setMoving(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  const pickMachine = (targetEnvironmentId: string) => {
    if (moving || !movesAllowed || targetEnvironmentId === activeMachineId) return;
    if (activeWorkers.length > 0) {
      Dialog.confirm({
        title: gt`Move this bot?`,
        message: gt`${{ count: String(activeWorkers.length) }} active workers may be interrupted when this bot moves to another machine.`,
        confirmText: gt`Move anyway`,
        onConfirm: () => {
          void moveTo(targetEnvironmentId);
        },
      });
      return;
    }
    void moveTo(targetEnvironmentId);
  };

  const reconfirm = async () => {
    if (reconfirmTargetEnvironmentId === null) return;
    setReconfirming(true);
    setError(null);
    const result = await props.onReconfirm(reconfirmTargetEnvironmentId);
    setReconfirming(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  const cancelSwitch = async () => {
    if (pendingSwitchId === null) return;
    setCancelling(true);
    setError(null);
    const result = await props.onCancelSwitch(pendingSwitchId);
    setCancelling(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  const toggleStatus = async () => {
    setTogglingStatus(true);
    setError(null);
    const nextStatus = props.bot.status === "active" ? "paused" : "active";
    const result = await props.onSetStatus(nextStatus);
    setTogglingStatus(false);
    if (result !== null && !result.ok) setError(errorMessage(result));
  };

  return (
    <View className="gap-4 rounded-[18px] border border-border bg-card p-4">
      <View className="flex-row items-center gap-3">
        <View className="size-11 items-center justify-center">
          <BotMascot
            botId={String(props.bot.botId)}
            mascot={props.bot.mascot ?? null}
            state={mascotState}
            size={42}
            badge
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="text-lg font-t3-bold text-foreground">
            {props.bot.name}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {statusLabel}
            {props.needsYou > 0 ? gt` · ${{ count: String(props.needsYou) }} need you` : ""}
            {props.working > 0 ? gt` · ${{ count: String(props.working) }} working` : ""}
          </Text>
        </View>
        {props.bot.status === "archived" ? null : (
          <Button
            label={props.bot.status === "active" ? gt`Pause Bot` : gt`Resume Bot`}
            tone="secondary"
            loading={togglingStatus}
            disabled={mutating}
            onPress={() => void toggleStatus()}
          />
        )}
      </View>

      {machineActions.length > 0 ? (
        <Menu
          actions={machineActions}
          onPressAction={({ nativeEvent }) => pickMachine(nativeEvent.event)}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Run on: ${{ machine: machineLabel }}`}
            accessibilityState={{ busy: moving, disabled: !movesAllowed }}
            disabled={moving || !movesAllowed}
            className="min-h-12 flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2 active:opacity-70"
          >
            <Text className="text-sm text-foreground-muted">{gt`Run on:`}</Text>
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 text-right font-t3-medium text-foreground"
            >
              {machineLabel}
            </Text>
            {moving ? (
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            ) : movesAllowed ? (
              <SymbolView
                name="chevron.down"
                size={14}
                tintColorClassName="accent-chevron"
                type="monochrome"
              />
            ) : null}
          </Pressable>
        </Menu>
      ) : (
        <View className="min-h-12 flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2">
          <Text className="text-sm text-foreground-muted">{gt`Run on:`}</Text>
          <Text className="min-w-0 flex-1 text-right font-t3-medium text-foreground">
            {machineLabel}
          </Text>
        </View>
      )}

      {activeWorkers.length > 0 && movesAllowed ? (
        <Notice
          message={gt`${{ count: String(activeWorkers.length) }} active workers may be interrupted when you move this bot.`}
        />
      ) : null}

      {props.coordinator?.status === "recovering" ? (
        <View className="gap-2 rounded-xl border border-border-subtle p-3">
          <Text className="text-sm text-foreground">
            {gt`Confirm this bot on ${{ machine: machineLabel }} before replies resume.`}
          </Text>
          {reconfirmTargetEnvironmentId === null ? (
            <Text className="text-xs text-foreground-muted">
              {gt`Choose a real machine first.`}
            </Text>
          ) : (
            <Button
              label={reconfirming ? gt`Confirming…` : gt`Confirm on ${{ machine: machineLabel }}`}
              loading={reconfirming}
              disabled={mutating}
              onPress={() => void reconfirm()}
            />
          )}
        </View>
      ) : null}

      {pendingSwitchId !== null ? (
        <View className="gap-2 rounded-xl border border-border-subtle p-3">
          <Text className="text-sm text-foreground">
            {gt`A machine move is paused. Cancel it to keep using this bot.`}
          </Text>
          <Button
            label={cancelling ? gt`Canceling…` : gt`Cancel switch`}
            tone="secondary"
            loading={cancelling}
            disabled={mutating}
            onPress={() => void cancelSwitch()}
          />
        </View>
      ) : null}

      {error !== null ? <Notice tone="danger" message={error} /> : null}
    </View>
  );
}

export function WaitAnswerRow(props: {
  readonly title: string;
  readonly kind: string;
  readonly wait: MobileBotWaitRow;
  readonly onAnswer: MobileBotHomeReturn["answerWait"];
}) {
  const gt = useGT();
  const [answer, setAnswer] = useState("");
  const [showAnswerInput, setShowAnswerInput] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { waitId, status, reason } = props.wait;
  const title = props.title.trim().length > 0 ? props.title : reason;
  const active = status === "active";
  const isApproval = botIsApprovalWaitKind(props.kind);

  const answerWith = async (decision: BotWaitDecisionKind, text?: string) => {
    setPending(decision);
    setError(null);
    setNotice(null);
    const result = await props.onAnswer({
      waitId,
      decision: { kind: decision, ...(text === undefined ? {} : { text }) },
      expectedVersion: botWaitVersion(props.wait),
    });
    setPending(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    const settled = botWaitAnswerNotice(result.value.outcome);
    if (settled !== null) {
      setNotice(settled);
      return;
    }
    setAnswer("");
    setShowAnswerInput(false);
  };

  const submitAnswer = async () => {
    const trimmed = answer.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter an answer first.`);
      return;
    }
    await answerWith("answer", trimmed);
  };

  return (
    <View className="gap-2 rounded-xl border border-border-subtle p-3">
      <View className="flex-row items-start gap-2">
        <Text className="min-w-0 flex-1 font-t3-medium text-foreground">{title}</Text>
        <Text className="text-xs text-foreground-muted">{botWaitKindLabel(props.kind)}</Text>
      </View>
      {active ? (
        <View className="gap-2">
          {isApproval ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Approve`}
                loading={pending === "approve"}
                disabled={pending !== null}
                onPress={() => void answerWith("approve")}
              />
              <Button
                label={gt`Reject`}
                tone="secondary"
                loading={pending === "reject"}
                disabled={pending !== null}
                onPress={() => void answerWith("reject")}
              />
            </View>
          ) : (
            <View className="gap-2">
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label={showAnswerInput ? gt`Cancel` : gt`Answer`}
                  tone={showAnswerInput ? "secondary" : "primary"}
                  disabled={pending !== null}
                  onPress={() => setShowAnswerInput((open) => !open)}
                />
              </View>
              {showAnswerInput ? (
                <View className="gap-2">
                  <AppTextInput
                    accessibilityLabel={gt`Answer ${{ title }}`}
                    placeholder={gt`Answer in your own words`}
                    value={answer}
                    onChangeText={setAnswer}
                    className="min-h-11 py-2"
                  />
                  <Button
                    label={gt`Send answer`}
                    loading={pending === "answer"}
                    disabled={pending !== null}
                    onPress={() => void submitAnswer()}
                  />
                </View>
              ) : null}
            </View>
          )}
        </View>
      ) : null}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </View>
  );
}

export function NeedsYouSection(props: {
  readonly now: BotNowView | null;
  readonly waits: ReadonlyArray<MobileBotWaitRow>;
  readonly onAnswer: MobileBotHomeReturn["answerWait"];
}) {
  const gt = useGT();
  const needs = sortBotNeedsApprovalFirst(props.now?.needs ?? []);
  const subtitle =
    props.now === null
      ? undefined
      : needs.length === 0
        ? gt`Nothing needs you right now.`
        : gt`${{ count: String(props.now.needsYou) }} waiting on your answer`;
  return (
    <OrcaSection title={gt`Needs you`} subtitle={subtitle}>
      {props.now === null ? (
        <Text className="text-sm text-foreground-muted">{gt`Loading…`}</Text>
      ) : needs.length === 0 ? null : (
        <View className="gap-2">
          {needs.map((need) => {
            const { key, kind, title } = need;
            const waitId = botNeedWaitId(key);
            const wait =
              waitId === null
                ? null
                : (props.waits.find(
                    (candidate) => candidate.waitId === waitId && candidate.status === "active",
                  ) ?? null);
            const label = title?.trim() || botNeedFallbackTitle(kind);
            return wait === null ? (
              <View key={key} className="flex-row items-start gap-2 rounded-xl bg-subtle p-3">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="font-t3-medium text-foreground">{label}</Text>
                  <Text className="text-xs text-foreground-muted">{botWaitKindLabel(kind)}</Text>
                </View>
                {botIsApprovalWaitKind(kind) ? (
                  <Chip size="small" label={gt`Approval`} selected />
                ) : null}
              </View>
            ) : (
              <WaitAnswerRow
                key={key}
                title={label}
                kind={wait.kind || kind}
                wait={wait}
                onAnswer={props.onAnswer}
              />
            );
          })}
        </View>
      )}
    </OrcaSection>
  );
}
