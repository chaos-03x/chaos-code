import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { MenuAction } from "@react-native-menu/menu";
import type {
  BotActionTraceView,
  BotHomeWriteIntentView,
  BotUndeliveredResultView,
} from "@t3tools/contracts/rpc";
import {
  botActionStatusLabel,
  botHomeWriteIntentAbandonCopy,
  botHomeWriteIntentAbandonLabel,
  botHomeWriteIntentAbandonNotice,
  botHomeWriteIntentAbandonReasonNotice,
  botHomeWriteIntentCommittedRevisionLabel,
  botHomeWriteIntentConflictReasonBody,
  botHomeWriteIntentLastErrorBody,
  botHomeWriteIntentRetryLabel,
  botHomeWriteIntentRetryNotice,
  botHomeWriteIntentSourceLabel,
  botHomeWriteIntentStatusLabel,
  botHomeWriteIntentUnverifiedCommitNotice,
  botUndeliveredDeliveryLabel,
  botUndeliveredResultBody,
  botUndeliveredResultStateLabel,
} from "@t3tools/client-runtime/bots";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { Menu } from "../../../components/ui/Menu";
import { Notice } from "../../../components/ui/Notice";
import { useEnvironmentScope } from "../../../state/session";
import { botActionTraceChain, botMachineLabel } from "../botLogic";
import type { BotCoordinatorStateView, BotRecordView, MobileBotHomeReturn } from "../useMobileBots";
import { preferredRecordedHomeMachineId } from "../useMobileBots";
import {
  BotCard,
  errorMessage,
  formatMoment,
  type WorkspaceEnvironment,
} from "./botSectionPrimitives";

export function BotTechnicalDetails(props: {
  readonly accessibilityLabel?: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-1.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel ?? gt`Technical details`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        className="min-h-11 flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle px-3 py-2 active:opacity-70"
      >
        <Text className="text-xs font-t3-medium text-foreground-muted">
          {gt`Technical details`}
        </Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
      {open ? <View className="gap-1 rounded-xl bg-subtle p-3">{props.children}</View> : null}
    </View>
  );
}

function machineLabelFor(
  environments: ReadonlyArray<WorkspaceEnvironment>,
  machineId: string | null | undefined,
  localEnvironmentId: EnvironmentId | null,
  gt: ReturnType<typeof useGT>,
): string {
  const localId = localEnvironmentId === null ? null : String(localEnvironmentId);
  const fallback =
    machineId !== null && machineId !== undefined && localId !== null && machineId === localId
      ? gt`This server`
      : gt`Unknown machine`;
  return botMachineLabel(environments, machineId, fallback);
}

function controlStateDetail(
  state: "user_owned" | "bot_managed" | "user_taken_over",
  gt: ReturnType<typeof useGT>,
): string {
  switch (state) {
    case "bot_managed":
      return gt`The bot is driving this thread. You can take over whenever you need.`;
    case "user_taken_over":
      return gt`You took over this thread. Hand control back when you are done.`;
    case "user_owned":
      return gt`You own this thread. The bot is not driving it.`;
  }
}

function actionCommandLabel(commandType: string, gt: ReturnType<typeof useGT>): string {
  switch (commandType) {
    case "first.greeting":
      return gt`First greeting`;
    case "thread.send":
    case "thread.sendMessage":
    case "message.dispatch":
      return gt`Message to thread`;
    case "bot.worker.dispatch":
    case "worker.dispatch":
      return gt`Start a worker`;
    case "worker.report":
      return gt`Worker report`;
    case "handoff.notify":
      return gt`Handoff notice`;
    case "chat.close.summary":
      return gt`Chat summary`;
    case "native.decision":
      return gt`Approval decision`;
    case "bot.worker.followup":
      return gt`Worker follow-up`;
    case "bot.answer.deliver":
      return gt`Deliver answer`;
    default: {
      const words = commandType.replace(/[._:-]+/g, " ").trim();
      if (words.length === 0) return gt`Bot action`;
      return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
    }
  }
}

function actionStatusText(
  status: BotActionTraceView["status"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "pending":
      return gt`Waiting to send`;
    case "claimed":
      return gt`Being sent`;
    case "dispatched_unknown":
      return gt`Delivery unconfirmed`;
    case "accepted":
      return gt`Received by the target`;
    case "frozen_unknown":
      return gt`Frozen, unknown`;
    case "completed":
      return gt`Completed`;
    case "cancelled":
      return gt`Canceled`;
    case "rejected":
      return gt`Rejected`;
    default:
      return botActionStatusLabel(status);
  }
}

function actionSummaryText(
  action: BotActionTraceView,
  targetLabel: string,
  gt: ReturnType<typeof useGT>,
): string {
  switch (action.status) {
    case "pending":
      return gt`Waiting to be sent to ${{ host: targetLabel }}.`;
    case "claimed":
      return gt`Being sent to ${{ host: targetLabel }}.`;
    case "dispatched_unknown":
      return gt`Sent toward ${{ host: targetLabel }}, but delivery has not been confirmed.`;
    case "accepted":
      return gt`Received by ${{ host: targetLabel }}. Completion has not been confirmed yet.`;
    case "frozen_unknown":
      return gt`${{ host: targetLabel }} cannot confirm whether this finished. Check the target before trying again.`;
    case "completed":
      return gt`Finished on ${{ host: targetLabel }}.`;
    case "cancelled":
      return gt`Canceled before it finished.`;
    case "rejected":
      return gt`Rejected by ${{ host: targetLabel }}.`;
    default:
      return gt`The outcome of this action is not available.`;
  }
}

export function AdvancedHomeAuthorityCard(props: {
  readonly mismatchText: string | null;
  readonly recordedHomeMachineId: string | null | undefined;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly lastRebind: MobileBotHomeReturn["homeAuthorityRebind"];
  readonly onRebind: MobileBotHomeReturn["rebindHomeAuthority"];
}) {
  const gt = useGT();
  const canRebind = useEnvironmentScope(props.localEnvironmentId, AuthOrchestrationOperateScope);
  const suggested = preferredRecordedHomeMachineId(props.recordedHomeMachineId, props.mismatchText);
  const [draftExpected, setDraftExpected] = useState("");
  const [targetId, setTargetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const expected = draftExpected.length === 0 ? suggested : draftExpected;
  const trimmedExpected = expected.trim();
  const localId = props.localEnvironmentId === null ? null : String(props.localEnvironmentId);
  const recordedKnown =
    trimmedExpected.length > 0 &&
    props.environments.some((environment) => String(environment.environmentId) === trimmedExpected);
  const recordedLabel = machineLabelFor(
    props.environments,
    trimmedExpected,
    props.localEnvironmentId,
    gt,
  );
  const recordedIsLocal =
    trimmedExpected.length > 0 && localId !== null && trimmedExpected === localId;
  const targetLabel = botMachineLabel(props.environments, targetId, gt`Choose a machine`);
  const machineActions: MenuAction[] = props.environments
    .filter((environment) => environment.isEnabled !== false)
    .map((environment) => ({
      id: String(environment.environmentId),
      title: environment.environmentLabel,
      state: String(environment.environmentId) === targetId ? "on" : undefined,
      attributes: {
        disabled: busy || String(environment.environmentId) === trimmedExpected,
      },
    }));

  const rebind = async () => {
    if (busy || targetId === null || trimmedExpected.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await props.onRebind({
      expectedHomeMachineId: trimmedExpected,
      homeMachineId: targetId,
    });
    setBusy(false);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setTargetId(null);
    const toLabel = machineLabelFor(
      props.environments,
      result.value.homeMachineId,
      props.localEnvironmentId,
      gt,
    );
    const fromLabel =
      result.value.previousHomeMachineId === null
        ? null
        : machineLabelFor(
            props.environments,
            result.value.previousHomeMachineId,
            props.localEnvironmentId,
            gt,
          );
    setNotice(
      fromLabel === null
        ? gt`Home is now recorded on ${{ to: toLabel }}.`
        : gt`Home moved from ${{ from: fromLabel }} to ${{ to: toLabel }}.`,
    );
  };

  const lastRebind = props.lastRebind;
  const lastRebindTo =
    lastRebind === null
      ? null
      : machineLabelFor(props.environments, lastRebind.homeMachineId, props.localEnvironmentId, gt);
  const lastRebindFrom =
    lastRebind?.previousHomeMachineId === null || lastRebind?.previousHomeMachineId === undefined
      ? null
      : machineLabelFor(
          props.environments,
          lastRebind.previousHomeMachineId,
          props.localEnvironmentId,
          gt,
        );

  return (
    <BotCard title={gt`Home authority`} subtitle={gt`Where this bot's Home files may be written`}>
      <Text className="text-xs text-foreground-muted">
        {gt`Only the machine recorded as this bot's Home may write its Home files. After a reinstall, a re-pairing or a restored profile, that record can name a machine that no longer exists.`}
      </Text>
      {props.mismatchText === null ? null : <Notice tone="danger" message={props.mismatchText} />}
      <View className="gap-1 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Home currently recorded`}
        </Text>
        <Text selectable className="text-sm font-t3-medium text-foreground">
          {trimmedExpected.length === 0
            ? gt`Not recorded yet`
            : recordedIsLocal && recordedKnown
              ? gt`${{ machine: recordedLabel }} (this server)`
              : recordedLabel}
        </Text>
        {trimmedExpected.length > 0 && !recordedKnown && !recordedIsLocal ? (
          <Text className="text-xs text-foreground-muted">
            {gt`This machine is not connected here. Expand Technical details to read or edit its machine ID.`}
          </Text>
        ) : null}
      </View>
      {canRebind ? (
        <View className="gap-2">
          <View className="gap-1">
            <Text className="text-xs font-t3-medium text-foreground-muted">{gt`New Home`}</Text>
            <Menu
              actions={machineActions}
              onPressAction={({ nativeEvent }) => setTargetId(nativeEvent.event)}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`New Home: ${{ machine: targetLabel }}`}
                accessibilityState={{ busy, disabled: busy || machineActions.length === 0 }}
                disabled={busy || machineActions.length === 0}
                className="min-h-12 flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2 active:opacity-70"
              >
                <Text className="text-sm text-foreground-muted">{gt`New Home:`}</Text>
                <Text
                  numberOfLines={1}
                  className="min-w-0 flex-1 text-right font-t3-medium text-foreground"
                >
                  {targetLabel}
                </Text>
                <SymbolView
                  name="chevron.down"
                  size={14}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                />
              </Pressable>
            </Menu>
          </View>
          <BotTechnicalDetails accessibilityLabel={gt`Technical details for Home authority`}>
            <Text className="text-xs text-foreground-muted">{gt`Recorded Home machine ID`}</Text>
            <AppTextInput
              accessibilityLabel={gt`Recorded Home machine id`}
              autoCapitalize="none"
              autoCorrect={false}
              value={expected}
              onChangeText={setDraftExpected}
              placeholder={gt`Machine ID recorded as Home`}
              className="min-h-11 py-2"
            />
            {targetId === null ? null : (
              <Text selectable className="text-xs text-foreground-muted">
                {gt`New Home machine ID: ${{ id: targetId }}`}
              </Text>
            )}
            {lastRebind === null ? null : (
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Last re-bind IDs: ${{ from: lastRebind.previousHomeMachineId ?? "-" }} → ${{ to: lastRebind.homeMachineId }}`}
              </Text>
            )}
          </BotTechnicalDetails>
          {trimmedExpected.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {gt`Enter the machine ID recorded as Home under Technical details before re-binding.`}
            </Text>
          ) : null}
          <Button
            label={gt`Re-bind Home`}
            tone="primary"
            loading={busy}
            disabled={busy || targetId === null || trimmedExpected.length === 0}
            onPress={() => void rebind()}
          />
        </View>
      ) : (
        <View className="gap-2">
          <Text className="text-xs text-foreground-muted">
            {gt`Re-binding a Home needs permission to operate this environment.`}
          </Text>
          <BotTechnicalDetails accessibilityLabel={gt`Technical details for Home authority`}>
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Recorded Home machine ID: ${{ id: trimmedExpected.length === 0 ? "-" : trimmedExpected }}`}
            </Text>
          </BotTechnicalDetails>
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      {lastRebind === null || lastRebindTo === null ? null : (
        <Text selectable className="text-xs text-foreground-muted">
          {lastRebindFrom === null
            ? gt`Last re-bind set Home to ${{ to: lastRebindTo }} with ${{ count: String(lastRebind.reboundPreparations) }} prepared switches updated.`
            : gt`Last re-bind moved Home from ${{ from: lastRebindFrom }} to ${{ to: lastRebindTo }} with ${{ count: String(lastRebind.reboundPreparations) }} prepared switches updated.`}
        </Text>
      )}
    </BotCard>
  );
}

export function BotStatusHostCard(props: {
  readonly bot: BotRecordView;
  readonly status: BotCoordinatorStateView | null;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly localEnvironmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const activeMachineId =
    props.status?.activeMachineId ??
    props.bot.defaultMachine ??
    (props.localEnvironmentId === null ? null : String(props.localEnvironmentId));
  const hostLabel = machineLabelFor(
    props.environments,
    activeMachineId,
    props.localEnvironmentId,
    gt,
  );
  const botStatusLabel =
    props.bot.status === "active"
      ? gt`Active`
      : props.bot.status === "paused"
        ? gt`Paused`
        : gt`Archived`;
  const summary =
    props.status === null
      ? gt`No coordinator status has been recorded yet. Showing the last known host.`
      : props.status.status === "active"
        ? gt`Running normally on ${{ host: hostLabel }}.`
        : props.status.status === "paused_switching"
          ? gt`Paused while switching machines. Currently on ${{ host: hostLabel }}.`
          : gt`Recovering on ${{ host: hostLabel }}. Confirm this bot on that machine before replies resume.`;
  return (
    <BotCard
      title={gt`Status & host`}
      subtitle={gt`A plain-language summary of where this bot is running`}
    >
      <View className="gap-1 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Current host`}
        </Text>
        <Text selectable className="text-sm font-t3-medium text-foreground">
          {hostLabel}
        </Text>
        <Text className="text-xs text-foreground-muted">{summary}</Text>
        <Text className="text-xs text-foreground-muted">
          {gt`Bot state: ${{ status: botStatusLabel }}`}
        </Text>
      </View>
      <BotTechnicalDetails accessibilityLabel={gt`Technical details for bot status`}>
        {props.status === null ? (
          <Text selectable className="text-xs text-foreground-muted">
            {gt`No coordinator state is recorded for this bot.`}
          </Text>
        ) : (
          <>
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Status: ${{ status: props.status.status }}`}
            </Text>
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Epoch ${{ epoch: String(props.status.activeEpoch) }}`}
            </Text>
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Active machine ID: ${{ machine: props.status.activeMachineId }}`}
            </Text>
            {props.status.pendingSwitchId === null ? null : (
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Pending switch ID: ${{ id: props.status.pendingSwitchId }}`}
              </Text>
            )}
            {props.status.recordedHomeMachineId === null ||
            props.status.recordedHomeMachineId === undefined ? null : (
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Recorded Home machine ID: ${{ id: props.status.recordedHomeMachineId }}`}
              </Text>
            )}
          </>
        )}
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Bot status: ${{ status: props.bot.status }}`}
        </Text>
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Bot ID: ${{ id: String(props.bot.botId) }}`}
        </Text>
      </BotTechnicalDetails>
    </BotCard>
  );
}

export function AdvancedHomeWriteIntentsCard(props: {
  readonly intents: ReadonlyArray<BotHomeWriteIntentView>;
  readonly closedIntents: ReadonlyArray<BotHomeWriteIntentView>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly onRetry: MobileBotHomeReturn["retryHomeWriteIntent"];
  readonly onAbandon: MobileBotHomeReturn["abandonHomeWriteIntent"];
  readonly onLoadClosed: MobileBotHomeReturn["loadClosedHomeWriteIntents"];
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const canOperate = useEnvironmentScope(props.localEnvironmentId, AuthOrchestrationOperateScope);
  const [busyIntentId, setBusyIntentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const [closedLoading, setClosedLoading] = useState(false);
  const [closedError, setClosedError] = useState<string | null>(null);

  const loadClosed = async () => {
    setClosedLoading(true);
    setClosedError(null);
    const result = await props.onLoadClosed();
    setClosedLoading(false);
    if (result === null) return;
    if (!result.ok) setClosedError(result.error.message);
  };

  const toggleClosed = () => {
    const next = !closedOpen;
    setClosedOpen(next);
    if (next) void loadClosed();
  };

  const retry = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await props.onRetry(intent.intentId);
    setBusyIntentId(null);
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentRetryNotice(result.value.intent, resolve));
  };

  const runAbandon = async (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    setBusyIntentId(intent.intentId);
    setActionError(null);
    setActionNotice(null);
    const result = await props.onAbandon(intent.intentId);
    setBusyIntentId(null);
    if (result === null) return;
    if (!result.ok) {
      // A server refusal (for example, already committed) is shown verbatim.
      setActionError(result.error.message);
      return;
    }
    setActionNotice(botHomeWriteIntentAbandonNotice(result.value.intent, resolve));
  };

  const confirmAbandon = (intent: BotHomeWriteIntentView) => {
    if (busyIntentId !== null) return;
    Dialog.confirm({
      title: botHomeWriteIntentAbandonLabel(resolve),
      message: botHomeWriteIntentAbandonCopy(resolve),
      confirmText: botHomeWriteIntentAbandonLabel(resolve),
      destructive: true,
      onConfirm: () => {
        void runAbandon(intent);
      },
    });
  };

  const technicalDetails = (intent: BotHomeWriteIntentView) => (
    <BotTechnicalDetails>
      <Text selectable className="text-xs text-foreground-muted">
        {gt`Intent ID: ${{ id: intent.intentId }}`}
      </Text>
      <Text selectable className="text-xs text-foreground-muted">
        {gt`Request ID: ${{ id: intent.clientRequestId }}`}
      </Text>
      <Text selectable className="text-xs text-foreground-muted">
        {gt`Execution environment ID: ${{ id: intent.executionEnvironmentId }}`}
      </Text>
      <Text selectable className="text-xs text-foreground-muted">
        {gt`Base version ${{ version: String(intent.baseVersion) }} · Attempts ${{ count: String(intent.attemptCount) }} · Epoch ${{ epoch: String(intent.executionEpoch) }}`}
      </Text>
    </BotTechnicalDetails>
  );

  return (
    <BotCard
      title={gt`Pending Home writes`}
      subtitle={gt`Writes proposed from another machine or a tool that Home has not accepted yet`}
    >
      <Text className="text-xs text-foreground-muted">
        {gt`Retrying reuses the same request id, so Home applies the change at most once.`}
      </Text>
      <Button
        label={gt`Refresh`}
        icon="arrow.clockwise"
        tone="secondary"
        disabled={busyIntentId !== null}
        onPress={props.onRefresh}
      />
      {actionError !== null ? <Notice tone="danger" message={actionError} /> : null}
      {actionNotice !== null ? (
        <Notice message={actionNotice} onDismiss={() => setActionNotice(null)} />
      ) : null}
      {props.intents.length === 0 ? (
        <Text className="text-sm text-foreground-muted">{gt`No pending Home writes.`}</Text>
      ) : (
        props.intents.map((intent) => {
          const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
          const unverified = botHomeWriteIntentUnverifiedCommitNotice(intent.lastError, resolve);
          const busy = busyIntentId === intent.intentId;
          return (
            <View
              key={intent.intentId}
              className="gap-2 rounded-xl border border-border-subtle p-3"
            >
              <View className="flex-row flex-wrap items-center gap-2">
                <Chip size="small" label={intent.path} />
                <Chip size="small" label={botHomeWriteIntentStatusLabel(intent.status, resolve)} />
                <Chip size="small" label={botHomeWriteIntentSourceLabel(intent.source, resolve)} />
              </View>
              <Text
                selectable
                className="rounded-xl bg-subtle p-3 font-mono text-xs text-foreground"
              >
                {intent.content}
              </Text>
              {intent.status === "conflict" ? (
                <View className="gap-1 rounded-xl border border-danger-border bg-danger p-3">
                  <Text className="text-sm font-t3-medium text-danger-foreground">
                    {gt`Home was not overwritten`}
                  </Text>
                  <Text className="text-xs text-danger-foreground">
                    {botHomeWriteIntentConflictReasonBody(intent.conflictReason, resolve)}
                  </Text>
                </View>
              ) : null}
              {lastError !== null ? (
                <Text selectable className="text-xs text-danger-foreground">
                  {lastError}
                </Text>
              ) : null}
              {unverified !== null ? <Notice tone="danger" message={unverified} /> : null}
              {technicalDetails(intent)}
              {canOperate ? (
                <View className="gap-2">
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      label={botHomeWriteIntentRetryLabel(resolve)}
                      icon="arrow.clockwise"
                      tone="secondary"
                      loading={busy}
                      disabled={busyIntentId !== null || intent.status !== "pending"}
                      onPress={() => void retry(intent)}
                    />
                    <Button
                      label={botHomeWriteIntentAbandonLabel(resolve)}
                      tone="danger"
                      loading={busy}
                      disabled={busyIntentId !== null}
                      onPress={() => confirmAbandon(intent)}
                    />
                  </View>
                  <Text className="text-xs text-foreground-muted">
                    {botHomeWriteIntentAbandonCopy(resolve)}
                  </Text>
                </View>
              ) : (
                <Text className="text-xs text-foreground-muted">
                  {gt`Retrying or abandoning a write needs permission to operate this environment.`}
                </Text>
              )}
            </View>
          );
        })
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Recently closed`}
        accessibilityState={{ expanded: closedOpen }}
        onPress={toggleClosed}
        className="min-h-10 flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle px-3 py-2 active:opacity-70"
      >
        <Text className="font-t3-medium text-foreground">{gt`Recently closed`}</Text>
        {closedLoading ? (
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        ) : (
          <SymbolView
            name={closedOpen ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        )}
      </Pressable>
      {closedOpen ? (
        <View className="gap-2">
          <Text className="text-xs text-foreground-muted">
            {gt`Read-only history of Home writes that were committed or stopped. Nothing here can be retried or abandoned.`}
          </Text>
          {closedError !== null ? <Notice tone="danger" message={closedError} /> : null}
          {closedLoading && props.closedIntents.length === 0 ? (
            <Text className="text-sm text-foreground-muted">{gt`Loading closed Home writes…`}</Text>
          ) : props.closedIntents.length === 0 ? (
            <Text className="text-sm text-foreground-muted">{gt`No closed Home writes.`}</Text>
          ) : (
            props.closedIntents.map((intent) => {
              const lastError = botHomeWriteIntentLastErrorBody(intent.lastError);
              const abandoned = botHomeWriteIntentAbandonReasonNotice(intent.lastError, resolve);
              const unverified = botHomeWriteIntentUnverifiedCommitNotice(
                intent.lastError,
                resolve,
              );
              const committedRevision = botHomeWriteIntentCommittedRevisionLabel(
                intent.committedRevision,
                resolve,
              );
              return (
                <View
                  key={intent.intentId}
                  className="gap-2 rounded-xl border border-border-subtle p-3"
                >
                  <View className="flex-row flex-wrap items-center gap-2">
                    <Chip size="small" label={intent.path} />
                    <Chip
                      size="small"
                      label={botHomeWriteIntentStatusLabel(intent.status, resolve)}
                    />
                    <Chip
                      size="small"
                      label={botHomeWriteIntentSourceLabel(intent.source, resolve)}
                    />
                  </View>
                  {committedRevision !== null ? (
                    <Text selectable className="text-xs text-foreground">
                      {committedRevision}
                    </Text>
                  ) : null}
                  <Text
                    selectable
                    className="rounded-xl bg-subtle p-3 font-mono text-xs text-foreground"
                  >
                    {intent.content}
                  </Text>
                  {abandoned !== null ? (
                    <Text selectable className="text-xs text-foreground-muted">
                      {abandoned}
                    </Text>
                  ) : null}
                  {lastError !== null ? (
                    <Text selectable className="text-xs text-danger-foreground">
                      {lastError}
                    </Text>
                  ) : null}
                  {unverified !== null ? <Notice tone="danger" message={unverified} /> : null}
                  {technicalDetails(intent)}
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Updated: ${{ time: formatMoment(intent.updatedAt, locale) ?? intent.updatedAt }}`}
                  </Text>
                </View>
              );
            })
          )}
        </View>
      ) : null}
    </BotCard>
  );
}

export function AdvancedUndeliveredResultsCard(props: {
  readonly results: ReadonlyArray<BotUndeliveredResultView>;
}) {
  const gt = useGT();
  const locale = useLocale();
  return (
    <BotCard
      title={gt`Results that never arrived`}
      subtitle={gt`Finished work whose reply did not reach its chat`}
    >
      {props.results.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`Every finished result reached its chat.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.results.map((result) => {
            const body = botUndeliveredResultBody(result);
            return (
              <View
                key={result.outcomeId}
                className="gap-1.5 rounded-xl border border-border-subtle p-3"
              >
                <View className="flex-row flex-wrap items-center gap-2">
                  <Chip
                    size="small"
                    label={botUndeliveredDeliveryLabel(result.deliveryState)}
                    selected={result.deliveryState === "waiting_for_review"}
                  />
                  <Chip size="small" label={botUndeliveredResultStateLabel(result.resultState)} />
                </View>
                <Text selectable className="text-xs text-foreground-muted">
                  {formatMoment(result.updatedAt, locale) ?? result.updatedAt}
                </Text>
                {body === null ? (
                  <Text className="text-sm text-foreground-muted">
                    {gt`No result text was kept.`}
                  </Text>
                ) : (
                  <Text selectable className="text-sm text-foreground">
                    {body}
                  </Text>
                )}
                <BotTechnicalDetails>
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Outcome ID: ${{ id: result.outcomeId }}`}
                  </Text>
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Consumer: ${{ kind: result.consumerKind }}`}
                  </Text>
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Result state: ${{ state: result.resultState }} · Delivery state: ${{ delivery: result.deliveryState }}`}
                  </Text>
                  {result.errorCode === null ? null : (
                    <Text selectable className="text-xs text-foreground-muted">
                      {gt`Error code: ${{ code: result.errorCode }}`}
                    </Text>
                  )}
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Updated: ${{ time: result.updatedAt }}`}
                  </Text>
                </BotTechnicalDetails>
              </View>
            );
          })}
        </View>
      )}
    </BotCard>
  );
}

export function AdvancedActionsCard(props: {
  readonly actions: ReadonlyArray<BotActionTraceView>;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly onRecheck: MobileBotHomeReturn["recheckAction"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const recheck = async (actionId: string) => {
    setBusy(actionId);
    setError(null);
    setNotice(null);
    const result = await props.onRecheck(actionId);
    setBusy(null);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setNotice(
      result.value.resolved
        ? gt`The action is settled.`
        : gt`The action is still unconfirmed; its target cannot prove what happened.`,
    );
  };

  return (
    <BotCard title={gt`Actions & recovery`} subtitle={gt`Recent activity and recovery checks`}>
      {props.actions.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No bot actions are recorded yet.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.actions.map((action) => {
            const targetLabel = machineLabelFor(
              props.environments,
              action.targetEnvironmentId,
              props.localEnvironmentId,
              gt,
            );
            const commandLabel = actionCommandLabel(action.commandType, gt);
            const statusLabel = actionStatusText(action.status, gt);
            const summary = actionSummaryText(action, targetLabel, gt);
            return (
              <View
                key={action.actionId}
                className="gap-2 rounded-xl border border-border-subtle p-3"
              >
                <View className="flex-row items-start gap-2">
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text numberOfLines={1} className="font-t3-medium text-foreground">
                      {commandLabel}
                    </Text>
                    <Text className="text-xs text-foreground-muted">{summary}</Text>
                  </View>
                  <Chip
                    size="small"
                    label={statusLabel}
                    selected={action.status === "frozen_unknown"}
                  />
                </View>
                <Text selectable className="text-xs text-foreground-muted">
                  {formatMoment(action.updatedAt, locale) ?? action.updatedAt}
                </Text>
                {action.lastError === null ? null : (
                  <Notice tone="danger" message={action.lastError} />
                )}
                {action.status === "frozen_unknown" ? (
                  <Button
                    label={gt`Recheck`}
                    icon="arrow.clockwise"
                    loading={busy === action.actionId}
                    disabled={busy !== null}
                    onPress={() => void recheck(action.actionId)}
                  />
                ) : null}
                <BotTechnicalDetails>
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Command type: ${{ type: action.commandType }}`}
                  </Text>
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Status: ${{ status: action.status }}`}
                  </Text>
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Trace: ${{ trace: botActionTraceChain(action) }}`}
                  </Text>
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Target machine ID: ${{ id: action.targetEnvironmentId }}`}
                  </Text>
                  {action.targetThreadId === null ? null : (
                    <Text selectable className="text-xs text-foreground-muted">
                      {gt`Target thread ID: ${{ id: action.targetThreadId }}`}
                    </Text>
                  )}
                  <Text selectable className="text-xs text-foreground-muted">
                    {gt`Attempt: ${{ count: String(action.attemptNumber) }} · Updated: ${{ time: action.updatedAt }}`}
                  </Text>
                </BotTechnicalDetails>
              </View>
            );
          })}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
    </BotCard>
  );
}

export { controlStateDetail };
