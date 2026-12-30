import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { MenuAction } from "@react-native-menu/menu";
import type {
  BotActionTraceView,
  BotHomeWriteIntentView,
  BotUndeliveredResultView,
} from "@t3tools/contracts/rpc";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListSection } from "../../../components/ui/ListSection";
import { Menu } from "../../../components/ui/Menu";
import { useEnvironmentScope } from "../../../state/session";
import { botMachineLabel } from "../botLogic";
import type { BotCoordinatorStateView, BotRecordView, MobileBotHomeReturn } from "../useMobileBots";
import { preferredRecordedHomeMachineId } from "../useMobileBots";
import { BotNotice, errorMessage, type WorkspaceEnvironment } from "./botSectionPrimitives";
import { ActionsCard, HomeWriteIntentsCard, UndeliveredResultsCard } from "./BotMemorySection";

export function BotTechnicalDetails(props: {
  readonly accessibilityLabel?: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel ?? gt`Technical details`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        className="min-h-11 flex-row items-center justify-between gap-2 px-4 active:opacity-70"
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
      {open ? <View className="gap-1 px-4 pb-3">{props.children}</View> : null}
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

export { controlStateDetail };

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
    <View className="gap-3">
      {props.mismatchText === null ? null : (
        <BotNotice tone="danger" message={props.mismatchText} />
      )}
      {error !== null ? <BotNotice tone="danger" message={error} /> : null}
      {notice !== null ? <BotNotice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <ListSection
        title={gt`Home authority`}
        separated
        footer={gt`Only the machine recorded as this bot's Home may write its Home files. After a reinstall, a re-pairing or a restored profile, that record can name a machine that no longer exists.`}
      >
        <View className="gap-0.5 px-4 py-3">
          <Text className="text-xs text-foreground-muted">{gt`Home currently recorded`}</Text>
          <Text selectable className="text-sm font-t3-medium text-foreground">
            {trimmedExpected.length === 0
              ? gt`Not recorded yet`
              : recordedIsLocal && recordedKnown
                ? gt`${{ machine: recordedLabel }} (this server)`
                : recordedLabel}
          </Text>
          {trimmedExpected.length > 0 && !recordedKnown && !recordedIsLocal ? (
            <Text className="text-xs text-foreground-muted">
              {gt`This machine is not connected here.`}
            </Text>
          ) : null}
        </View>
        {canRebind ? (
          <>
            <Menu
              actions={machineActions}
              onPressAction={({ nativeEvent }) => setTargetId(nativeEvent.event)}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`New Home: ${{ machine: targetLabel }}`}
                accessibilityState={{ disabled: busy || machineActions.length === 0 }}
                disabled={busy || machineActions.length === 0}
                className="min-h-14 flex-row items-center justify-between gap-3 px-4 active:opacity-70"
              >
                <Text className="text-sm text-foreground-muted">{gt`New Home`}</Text>
                <Text
                  numberOfLines={1}
                  className="min-w-0 flex-1 text-right text-sm font-t3-medium text-foreground"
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
            <BotTechnicalDetails accessibilityLabel={gt`Technical details for Home authority`}>
              <ListInputRow
                accessibilityLabel={gt`Recorded Home machine id`}
                placeholder={gt`Machine ID recorded as Home`}
                keyboard="verbatim"
                value={expected}
                onChangeText={setDraftExpected}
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
              <Text className="px-4 pb-2 text-xs text-foreground-muted">
                {gt`Enter the machine ID recorded as Home before re-binding.`}
              </Text>
            ) : null}
            <ListActionRow
              icon="checkmark"
              label={gt`Re-bind Home`}
              loading={busy}
              disabled={busy || targetId === null || trimmedExpected.length === 0}
              onPress={() => void rebind()}
            />
          </>
        ) : (
          <>
            <Text className="px-4 py-2 text-xs text-foreground-muted">
              {gt`Re-binding a Home needs permission to operate this environment.`}
            </Text>
            <BotTechnicalDetails accessibilityLabel={gt`Technical details for Home authority`}>
              <Text selectable className="text-xs text-foreground-muted">
                {gt`Recorded Home machine ID: ${{ id: trimmedExpected.length === 0 ? "-" : trimmedExpected }}`}
              </Text>
            </BotTechnicalDetails>
          </>
        )}
        {lastRebind === null || lastRebindTo === null ? null : (
          <Text selectable className="px-4 pb-3 text-xs text-foreground-muted">
            {lastRebindFrom === null
              ? gt`Last re-bind set Home to ${{ to: lastRebindTo }} with ${{ count: String(lastRebind.reboundPreparations) }} prepared switches updated.`
              : gt`Last re-bind moved Home from ${{ from: lastRebindFrom }} to ${{ to: lastRebindTo }} with ${{ count: String(lastRebind.reboundPreparations) }} prepared switches updated.`}
          </Text>
        )}
      </ListSection>
    </View>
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
    <ListSection title={gt`Status & host`} separated>
      <View className="gap-0.5 px-4 py-3">
        <Text className="text-xs text-foreground-muted">{gt`Current host`}</Text>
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
    </ListSection>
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
  return <HomeWriteIntentsCard {...props} />;
}

export function AdvancedUndeliveredResultsCard(props: {
  readonly results: ReadonlyArray<BotUndeliveredResultView>;
}) {
  return <UndeliveredResultsCard results={props.results} />;
}

export function AdvancedActionsCard(props: {
  readonly actions: ReadonlyArray<BotActionTraceView>;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly onRecheck: MobileBotHomeReturn["recheckAction"];
}) {
  return <ActionsCard actions={props.actions} onRecheck={props.onRecheck} />;
}
