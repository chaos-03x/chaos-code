import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  botIsApprovalWaitKind,
  botWaitKindLabel,
  resolveBotMascotState,
} from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { Notice } from "../../../components/ui/Notice";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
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
import {
  useBotMascotTurnItemActivity,
  type BotCoordinatorStateView,
  type BotNowView,
  type BotRecordView,
  type MobileBotHomeReturn,
  type MobileBotWaitRow,
} from "../useMobileBots";
import { errorMessage, type WorkspaceEnvironment } from "./botSectionPrimitives";

export function TopSummaryCard(props: {
  readonly bot: BotRecordView;
  readonly needsYou: number;
  readonly working: number;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly coordinator: BotCoordinatorStateView | null;
  readonly workers: ReadonlyArray<MobileBotWorkerSummary>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly mainThread?: {
    readonly environmentId?: string | null | undefined;
    readonly threadId?: string | null | undefined;
  } | null;
  readonly onMove: MobileBotHomeReturn["moveBot"];
  readonly onReconfirm: MobileBotHomeReturn["reconfirmCoordinator"];
  readonly onCancelSwitch: MobileBotHomeReturn["cancelSwitch"];
}) {
  const gt = useGT();
  const [machineOpen, setMachineOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [reconfirming, setReconfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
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
  const mutating = moving || reconfirming || cancelling;
  const reconfirmTargetEnvironmentId =
    props.coordinator?.status === "recovering"
      ? resolveBotReconfirmTargetEnvironmentId({
          activeMachineId: props.coordinator.activeMachineId,
          localEnvironmentId,
        })
      : null;
  const pendingSwitchId =
    props.coordinator?.status === "paused_switching" ? props.coordinator.pendingSwitchId : null;
  const runningWorkers = props.workers.filter(
    (worker) => worker.controlState === "bot_managed" && worker.status === "running",
  );
  const waitingWorkers = props.workers.filter(
    (worker) => worker.controlState === "bot_managed" && worker.status === "waiting",
  );
  const failedWorkers = props.workers.filter(
    (worker) => worker.controlState === "bot_managed" && worker.status === "failed",
  );
  const mascotState = resolveBotMascotState({
    paused: props.bot.status !== "active",
    failed: failedWorkers.length > 0,
    needsYou: props.needsYou > 0,
    working: props.working > 0 || runningWorkers.length > 0,
    waiting: waitingWorkers.length > 0,
  });
  const preciseActivity = useBotMascotTurnItemActivity({
    environmentId:
      props.mainThread?.environmentId ??
      (props.localEnvironmentId === null ? null : String(props.localEnvironmentId)),
    threadId: props.mainThread?.threadId ?? null,
  });
  const mascotActivity =
    mascotState !== "working"
      ? "focus"
      : preciseActivity !== "focus"
        ? preciseActivity
        : runningWorkers.length > 0
          ? "dispatching"
          : "focus";
  const statusLabel =
    props.bot.status === "active"
      ? gt`Active`
      : props.bot.status === "paused"
        ? gt`Paused`
        : gt`Archived`;
  const statusSummary =
    props.working > 0
      ? gt`${{ count: String(props.working) }} in progress`
      : props.needsYou > 0
        ? gt`${{ count: String(props.needsYou) }} need you`
        : props.bot.status === "active"
          ? gt`Idle`
          : statusLabel;
  const machineChoices = props.environments.filter(
    (environment) => environment.isEnabled !== false,
  );
  const machineTriggerEnabled = machineChoices.length > 0 && movesAllowed && !moving;

  const moveTo = async (targetEnvironmentId: string) => {
    if (!movesAllowed) return;
    setMoving(true);
    setError(null);
    const result = await props.onMove({
      targetEnvironmentId,
      expectedEpoch: props.coordinator?.activeEpoch ?? null,
    });
    setMoving(false);
    if (result !== null && !result.ok) {
      setError(errorMessage(result));
      return;
    }
    setMachineOpen(false);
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

  return (
    <View className="gap-2">
      <ListSection separated>
        <ListRowLayout
          leading={
            <BotMascot
              botId={String(props.bot.botId)}
              avatarId={String(props.bot.botId)}
              mascot={props.bot.mascot ?? null}
              state={mascotState}
              activity={mascotActivity}
              size={44}
              badge
              testID="bot-home-mascot"
            />
          }
          label={props.bot.name}
          description={statusSummary}
        />
        {machineTriggerEnabled ? (
          <ListRow
            icon="desktopcomputer"
            label={gt`Run on`}
            detail={machineLabel}
            onPress={() => {
              setError(null);
              setMachineOpen(true);
            }}
          />
        ) : (
          <ListRowLayout icon="desktopcomputer" label={gt`Run on`} detail={machineLabel} />
        )}
        {props.coordinator?.status === "recovering" ? (
          <ListRowLayout
            label={gt`Confirm this bot on ${{ machine: machineLabel }} before replies resume.`}
            description={
              reconfirmTargetEnvironmentId === null ? gt`Choose a real machine first.` : undefined
            }
          />
        ) : null}
        {props.coordinator?.status === "recovering" && reconfirmTargetEnvironmentId !== null ? (
          <ListActionRow
            icon="checkmark"
            label={reconfirming ? gt`Confirming…` : gt`Confirm on ${{ machine: machineLabel }}`}
            loading={reconfirming}
            disabled={mutating}
            onPress={() => void reconfirm()}
          />
        ) : null}
        {pendingSwitchId !== null ? (
          <ListRowLayout label={gt`A machine move is paused. Cancel it to keep using this bot.`} />
        ) : null}
        {pendingSwitchId !== null ? (
          <ListActionRow
            icon="xmark"
            label={cancelling ? gt`Canceling…` : gt`Cancel switch`}
            loading={cancelling}
            disabled={mutating}
            onPress={() => void cancelSwitch()}
          />
        ) : null}
      </ListSection>

      {error !== null && !machineOpen ? <Notice tone="danger" message={error} /> : null}

      {machineOpen ? (
        <Sheet
          title={gt`Switch machine`}
          onClose={() => {
            if (!moving) setMachineOpen(false);
          }}
          dismissDisabled={moving}
        >
          <SheetScrollView
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 12 }}
          >
            <ListSection separated>
              {machineChoices.map((environment) => {
                const environmentId = String(environment.environmentId);
                const current = environmentId === activeMachineId;
                const disabled = moving || !movesAllowed || current;
                const connected =
                  environment.connectionState === undefined ||
                  environment.connectionState === "connected";
                return (
                  <ListChoiceRow
                    key={environmentId}
                    label={environment.environmentLabel}
                    description={
                      environment.connectionState === undefined
                        ? undefined
                        : connected
                          ? gt`Online`
                          : gt`Offline`
                    }
                    leading={
                      <SymbolView
                        name="desktopcomputer"
                        size={18}
                        tintColorClassName="accent-icon-muted"
                        type="monochrome"
                      />
                    }
                    selected={current}
                    disabled={disabled}
                    onPress={() => pickMachine(environmentId)}
                  />
                );
              })}
            </ListSection>
            {activeWorkers.length > 0 && movesAllowed ? (
              <Notice
                message={gt`${{ count: String(activeWorkers.length) }} active workers may be interrupted when you move this bot.`}
              />
            ) : null}
            {error !== null ? <Notice tone="danger" message={error} /> : null}
          </SheetScrollView>
        </Sheet>
      ) : null}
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
  const [showApprovalActions, setShowApprovalActions] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { waitId, status, reason } = props.wait;
  const title = props.title.trim().length > 0 ? props.title : reason;
  const active = status === "active";
  const isApproval = botIsApprovalWaitKind(props.kind);
  const kindLabel = botWaitKindLabel(props.kind);
  const expanded = isApproval ? showApprovalActions : showAnswerInput;

  const toggle = () => {
    if (!active || pending !== null) return;
    if (isApproval) setShowApprovalActions((open) => !open);
    else setShowAnswerInput((open) => !open);
  };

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
    setShowApprovalActions(false);
  };

  const submitAnswer = async () => {
    const trimmed = answer.trim();
    if (trimmed.length === 0) {
      setError(gt`Enter an answer first.`);
      return;
    }
    await answerWith("answer", trimmed);
  };

  const primaryLabel = isApproval
    ? expanded
      ? gt`Close`
      : gt`Review`
    : expanded
      ? gt`Cancel`
      : gt`Answer`;

  return (
    <View>
      <View className="flex-row items-center gap-2 px-4 py-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded, disabled: !active }}
          disabled={!active || pending !== null}
          onPress={toggle}
          className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-1 active:opacity-70"
        >
          <Text textRole="body" numberOfLines={2} className="text-foreground">
            {title}
          </Text>
          <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
            {kindLabel}
          </Text>
        </Pressable>
        {active ? (
          <Button
            label={primaryLabel}
            tone="secondary"
            loading={pending !== null}
            disabled={pending !== null}
            onPress={toggle}
          />
        ) : null}
      </View>
      {active && expanded ? (
        <View className="gap-2 pb-3">
          {isApproval ? (
            <View className="flex-row flex-wrap gap-2 px-4">
              <Button
                label={gt`Approve`}
                tone="secondary"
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
              <ListInputRow
                accessibilityLabel={gt`Answer ${{ title }}`}
                placeholder={gt`Answer in your own words`}
                value={answer}
                onChangeText={setAnswer}
              />
              <View className="px-4">
                <Button
                  label={gt`Send answer`}
                  tone="secondary"
                  loading={pending === "answer"}
                  disabled={pending !== null}
                  onPress={() => void submitAnswer()}
                />
              </View>
            </View>
          )}
        </View>
      ) : null}
      {error !== null || notice !== null ? (
        <View className="px-4 pb-3">
          <Text
            textRole="footnote"
            accessibilityRole={error !== null ? "alert" : undefined}
            className={error !== null ? "text-danger-foreground" : "text-foreground-muted"}
          >
            {error ?? notice}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function NeedRow(props: {
  readonly title: string;
  readonly kind: string;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  return (
    <View className="flex-row items-center gap-2 px-4 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.title}
        onPress={props.onOpen}
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-1 active:opacity-70"
      >
        <Text textRole="body" numberOfLines={2} className="text-foreground">
          {props.title}
        </Text>
        <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
          {botWaitKindLabel(props.kind)}
        </Text>
      </Pressable>
      <Button label={gt`Open`} tone="secondary" onPress={props.onOpen} />
    </View>
  );
}

export function NeedsYouSection(props: {
  readonly now: BotNowView | null;
  readonly waits: ReadonlyArray<MobileBotWaitRow>;
  readonly onAnswer: MobileBotHomeReturn["answerWait"];
  readonly onOpenNeed: () => void;
}) {
  const gt = useGT();
  const needs = sortBotNeedsApprovalFirst(props.now?.needs ?? []);
  if (props.now === null || needs.length === 0) return null;
  return (
    <ListSection
      title={gt`Needs you`}
      trailing={
        <Text textRole="footnote" className="text-foreground-muted">
          {String(needs.length)}
        </Text>
      }
      separated
    >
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
          <NeedRow key={key} title={label} kind={kind} onOpen={props.onOpenNeed} />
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
    </ListSection>
  );
}
