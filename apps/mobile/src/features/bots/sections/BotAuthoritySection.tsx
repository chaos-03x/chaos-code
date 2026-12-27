import type { MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Menu } from "../../../components/ui/Menu";
import { Notice } from "../../../components/ui/Notice";
import { useEnvironmentScope } from "../../../state/session";
import { botMachineLabel } from "../botLogic";
import type { BotCoordinatorStateView, BotRecordView, MobileBotHomeReturn } from "../useMobileBots";
import { preferredRecordedHomeMachineId } from "../useMobileBots";
import { BotCard, errorMessage, type WorkspaceEnvironment } from "./botSectionPrimitives";

export function HomeAuthorityCard(props: {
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
  // A refusal that names the stale Home prefills the field, yet stays editable.
  const expected = draftExpected.length === 0 ? suggested : draftExpected;
  const targetLabel = botMachineLabel(props.environments, targetId, gt`Choose a machine`);
  const machineActions: MenuAction[] = props.environments
    .filter((environment) => environment.isEnabled !== false)
    .map((environment) => ({
      id: String(environment.environmentId),
      title: environment.environmentLabel,
      state: String(environment.environmentId) === targetId ? "on" : undefined,
      attributes: {
        disabled: busy || String(environment.environmentId) === expected.trim(),
      },
    }));

  const rebind = async () => {
    if (busy || targetId === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await props.onRebind({
      expectedHomeMachineId: expected,
      homeMachineId: targetId,
    });
    setBusy(false);
    if (result === null) return;
    if (!result.ok) {
      setError(errorMessage(result));
      return;
    }
    setTargetId(null);
    setNotice(
      gt`Home moved from ${{ from: result.value.previousHomeMachineId ?? "-" }} to ${{ to: result.value.homeMachineId }}.`,
    );
  };

  return (
    <BotCard title={gt`Home authority`} subtitle={gt`Where this bot's Home files may be written`}>
      <Text className="text-xs text-foreground-muted">
        {gt`Only the machine recorded as this bot's Home may write its Home files. After a reinstall, a re-pairing or a restored profile, that record can name a machine that no longer exists.`}
      </Text>
      {props.mismatchText === null ? null : <Notice tone="danger" message={props.mismatchText} />}
      {canRebind ? (
        <View className="gap-2">
          <View className="gap-1">
            <Text className="text-xs font-t3-medium text-foreground-muted">
              {gt`Recorded Home today`}
            </Text>
            <AppTextInput
              accessibilityLabel={gt`Recorded Home machine id`}
              autoCapitalize="none"
              autoCorrect={false}
              value={expected}
              onChangeText={setDraftExpected}
              placeholder={gt`Environment id recorded today`}
              className="min-h-11 py-2"
            />
          </View>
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
          <Button
            label={gt`Re-bind Home`}
            tone="primary"
            loading={busy}
            disabled={busy || targetId === null || expected.trim().length === 0}
            onPress={() => void rebind()}
          />
        </View>
      ) : (
        <Text className="text-xs text-foreground-muted">
          {gt`Re-binding a Home needs permission to operate this environment.`}
        </Text>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      {notice !== null ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      {props.lastRebind === null ? null : (
        <Text selectable className="text-xs text-foreground-muted">
          {gt`Last re-bind: ${{ from: props.lastRebind.previousHomeMachineId ?? "-" }} → ${{ to: props.lastRebind.homeMachineId }}. ${{ count: String(props.lastRebind.reboundPreparations) }} prepared switches updated.`}
        </Text>
      )}
    </BotCard>
  );
}

export function CoordinatorDiagnosticsCard(props: {
  readonly bot: BotRecordView | null;
  readonly status: BotCoordinatorStateView | null;
}) {
  const gt = useGT();
  return (
    <BotCard
      title={gt`Coordinator diagnostics`}
      subtitle={gt`Raw machine and switch details for debugging`}
    >
      {props.status === null ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No coordinator state is recorded for this bot.`}
        </Text>
      ) : (
        <View className="gap-1 rounded-xl bg-subtle p-3">
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Status: ${{ status: props.status.status }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Epoch ${{ epoch: String(props.status.activeEpoch) }}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {gt`Active machine: ${{ machine: props.status.activeMachineId }}`}
          </Text>
          {props.status.pendingSwitchId === null ? null : (
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Switch ${{ id: props.status.pendingSwitchId }}`}
            </Text>
          )}
          {props.bot === null ? null : (
            <Text selectable className="text-xs text-foreground-muted">
              {gt`Bot status: ${{ status: props.bot.status }}`}
            </Text>
          )}
        </View>
      )}
    </BotCard>
  );
}
