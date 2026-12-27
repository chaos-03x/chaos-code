import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { cn } from "../../../lib/cn";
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
import { OrcaSection, errorMessage, type WorkspaceEnvironment } from "./botSectionPrimitives";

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
  readonly onSetStatus: MobileBotHomeReturn["setBotStatus"];
  readonly onOpenSettings: () => void;
  readonly onAddItem?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [machineOpen, setMachineOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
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

  const toggleStatus = async () => {
    setTogglingStatus(true);
    setError(null);
    const nextStatus = props.bot.status === "active" ? "paused" : "active";
    const result = await props.onSetStatus(nextStatus);
    setTogglingStatus(false);
    if (result !== null && !result.ok) {
      setError(errorMessage(result));
      return;
    }
    setMoreOpen(false);
  };

  const machineSubtitle = (
    <>
      <Text numberOfLines={1} className="text-xs font-t3-medium text-foreground-muted">
        {machineLabel}
      </Text>
      {machineTriggerEnabled ? (
        <SymbolView
          name="chevron.down"
          size={11}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      ) : null}
      {moving ? <AppActivityIndicator colorClassName="accent-icon-muted" /> : null}
    </>
  );

  return (
    <View className="gap-2">
      <View className="min-h-16 flex-row items-center gap-2.5 border-b border-border px-1 py-2">
        <View className="size-11 items-center justify-center">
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
        </View>
        <View className="min-w-0 flex-1 justify-center gap-0.5">
          <Text numberOfLines={1} className="text-[15px] font-t3-bold text-foreground">
            {props.bot.name}
          </Text>
          <View className="min-w-0 flex-row items-center gap-1">
            {machineTriggerEnabled ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Run on: ${{ machine: machineLabel }}`}
                accessibilityState={{ expanded: machineOpen, busy: moving }}
                hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
                onPress={() => {
                  setError(null);
                  setMachineOpen(true);
                }}
                className="min-h-5 flex-row items-center gap-0.5 active:opacity-70"
              >
                {machineSubtitle}
              </Pressable>
            ) : (
              <View className="min-h-5 flex-row items-center gap-0.5">{machineSubtitle}</View>
            )}
            <Text className="text-xs text-foreground-muted">·</Text>
            <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
              {statusSummary}
            </Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Settings & Diagnostics`}
          onPress={props.onOpenSettings}
          className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
        >
          <SymbolView
            name="gearshape"
            size={20}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`More actions`}
          accessibilityState={{ expanded: moreOpen }}
          onPress={() => {
            setError(null);
            setMoreOpen(true);
          }}
          className="min-h-11 min-w-11 items-center justify-center rounded-xl active:opacity-70"
        >
          <SymbolView
            name="ellipsis"
            size={20}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      </View>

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

      {error !== null && !machineOpen && !moreOpen ? (
        <Notice tone="danger" message={error} />
      ) : null}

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
            <View className="gap-1">
              {machineChoices.map((environment) => {
                const environmentId = String(environment.environmentId);
                const current = environmentId === activeMachineId;
                const disabled = moving || !movesAllowed || current;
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
                      busy: moving && !current,
                    }}
                    disabled={disabled}
                    onPress={() => pickMachine(environmentId)}
                    className={cn(
                      "min-h-12 flex-row items-center gap-3 rounded-xl border px-3 py-2 active:opacity-70",
                      current ? "border-primary bg-subtle" : "border-border bg-card",
                      disabled && !current ? "opacity-50" : undefined,
                    )}
                  >
                    <View className="size-8 items-center justify-center rounded-lg bg-subtle">
                      <SymbolView
                        name="desktopcomputer"
                        size={16}
                        tintColorClassName="accent-icon-muted"
                        type="monochrome"
                      />
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                        {environment.environmentLabel}
                      </Text>
                      {environment.connectionState === undefined ? null : (
                        <Text numberOfLines={1} className="text-xs text-foreground-muted">
                          {connected ? gt`Online` : gt`Offline`}
                        </Text>
                      )}
                    </View>
                    {current ? (
                      <SymbolView
                        name="checkmark"
                        size={15}
                        tintColorClassName="accent-icon-muted"
                        type="monochrome"
                      />
                    ) : moving ? (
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
            {error !== null ? <Notice tone="danger" message={error} /> : null}
          </SheetScrollView>
        </Sheet>
      ) : null}

      {moreOpen ? (
        <Sheet
          title={gt`More actions`}
          onClose={() => {
            if (!mutating) setMoreOpen(false);
          }}
          dismissDisabled={mutating}
        >
          <SheetScrollView
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 8 }}
          >
            {props.bot.status === "archived" ? (
              <Text className="px-1 text-sm text-foreground-muted">
                {gt`This bot is archived.`}
              </Text>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={props.bot.status === "active" ? gt`Pause Bot` : gt`Resume Bot`}
                accessibilityState={{ disabled: mutating, busy: togglingStatus }}
                disabled={mutating}
                onPress={() => void toggleStatus()}
                className="min-h-12 flex-row items-center gap-3 rounded-xl border border-border px-3 py-2 active:opacity-70"
              >
                <SymbolView
                  name={props.bot.status === "active" ? "pause.fill" : "play.fill"}
                  size={16}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
                <Text className="text-sm font-t3-medium text-foreground">
                  {props.bot.status === "active" ? gt`Pause Bot` : gt`Resume Bot`}
                </Text>
              </Pressable>
            )}
            {props.onAddItem === undefined ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Add item`}
                onPress={() => {
                  setMoreOpen(false);
                  props.onAddItem?.();
                }}
                className="min-h-12 flex-row items-center gap-3 rounded-xl border border-border px-3 py-2 active:opacity-70"
              >
                <SymbolView
                  name="plus"
                  size={16}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
                <Text className="text-sm font-t3-medium text-foreground">{gt`Add item`}</Text>
              </Pressable>
            )}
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
    <View className="gap-2 rounded-xl px-1 py-2">
      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded, disabled: !active }}
          disabled={!active || pending !== null}
          onPress={toggle}
          className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-1 active:opacity-70"
        >
          <Text numberOfLines={2} className="text-sm font-t3-medium text-foreground">
            {title}
          </Text>
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {kindLabel}
          </Text>
        </Pressable>
        {active ? (
          <Button
            label={primaryLabel}
            tone="primary"
            loading={pending !== null}
            disabled={pending !== null}
            onPress={toggle}
          />
        ) : null}
      </View>
      {active && expanded ? (
        <View className="gap-2 pb-1">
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
          )}
        </View>
      ) : null}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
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
    <View className="flex-row items-center gap-2 px-1 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.title}
        onPress={props.onOpen}
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-1 active:opacity-70"
      >
        <Text numberOfLines={2} className="text-sm font-t3-medium text-foreground">
          {props.title}
        </Text>
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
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
    <OrcaSection title={gt`Needs you`} count={needs.length}>
      <View className="gap-0.5">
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
      </View>
    </OrcaSection>
  );
}
