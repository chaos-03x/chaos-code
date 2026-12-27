import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { isBotHomeAuthorityMismatchText } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";

import { useBotHome } from "../useMobileBots";
import { CoordinatorDiagnosticsCard, HomeAuthorityCard } from "./BotAuthoritySection";
import { ActionsCard, HomeWriteIntentsCard, UndeliveredResultsCard } from "./BotMemorySection";
import { ThreadControlCard } from "./BotWorkersSection";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";
import type { WorkspaceEnvironment } from "./botSectionPrimitives";

export function BotAdvancedSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
  readonly environments: ReadonlyArray<WorkspaceEnvironment>;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const bot = home.bot;
  return (
    <BotSectionFrame
      title={gt`Advanced`}
      refresh={{
        accessibilityLabel: gt`Refresh diagnostics`,
        onPress: home.refresh,
        disabled: home.loading,
      }}
    >
      <BotSectionState botId={props.botId} home={home}>
        {bot === null ? null : (
          <>
            <HomeAuthorityCard
              mismatchText={
                home.error !== null && isBotHomeAuthorityMismatchText(home.error)
                  ? home.error
                  : null
              }
              recordedHomeMachineId={home.coordinatorStatus?.recordedHomeMachineId ?? null}
              environments={props.environments}
              localEnvironmentId={props.environmentId}
              lastRebind={home.homeAuthorityRebind}
              onRebind={home.rebindHomeAuthority}
            />
            <CoordinatorDiagnosticsCard bot={bot} status={home.coordinatorStatus} />
            <HomeWriteIntentsCard
              intents={home.homeWriteIntents ?? []}
              closedIntents={home.closedHomeWriteIntents ?? []}
              localEnvironmentId={props.environmentId}
              onRetry={home.retryHomeWriteIntent}
              onAbandon={home.abandonHomeWriteIntent}
              onLoadClosed={home.loadClosedHomeWriteIntents}
              onRefresh={home.refresh}
            />
            <UndeliveredResultsCard results={home.undeliveredResults ?? []} />
            <ActionsCard actions={home.actions ?? []} onRecheck={home.recheckAction} />
            <ThreadControlCard
              workers={home.workers ?? []}
              workerIds={home.workerIds ?? {}}
              control={home.threadControl}
              initialThreadId={null}
              botId={String(bot.botId)}
              mascot={bot.mascot ?? null}
              onInspect={home.inspectThreadControl}
              onTakeOver={home.takeOverThread}
              onHandBack={home.handBackThread}
              onStop={home.stopWorker}
              onHandOff={home.handOffThread}
              workerBindingId={home.workerBindingId}
            />
          </>
        )}
      </BotSectionState>
    </BotSectionFrame>
  );
}
