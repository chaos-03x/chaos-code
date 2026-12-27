import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { usePreparedConnection } from "../../../state/session";
import { useBotDraftGuard } from "../botDraftGuard";
import { useBotHome } from "../useMobileBots";
import { ConnectorsCard } from "./BotConnectorsSection";
import { BotSectionFrame, BotSectionState } from "./BotSectionFrame";

export function BotConnectorsPageSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly active: boolean;
}) {
  const gt = useGT();
  const home = useBotHome(props.environmentId, props.botId, props.active);
  const preparedConnection = usePreparedConnection(props.environmentId);
  const serverBaseUrl =
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null;
  const [draftDirty, setDraftDirty] = useState(false);
  const guarded = useBotDraftGuard({
    dirty: draftDirty,
    message: gt`Your unsaved connector setup will be lost.`,
  });
  const bot = home.bot;
  return (
    <BotSectionFrame
      title={gt`Connectors`}
      guardBack={guarded}
      refresh={{
        accessibilityLabel: gt`Refresh connectors`,
        onPress: home.refresh,
        disabled: home.loading,
      }}
    >
      <BotSectionState botId={props.botId} home={home}>
        {bot === null ? null : (
          <ConnectorsCard
            botId={String(bot.botId)}
            environmentId={props.environmentId}
            serverBaseUrl={serverBaseUrl}
            accounts={home.connectorAccounts ?? []}
            onConnect={home.connectConnector}
            onDisconnect={home.disconnectConnector}
            onDraftDirtyChange={setDraftDirty}
          />
        )}
      </BotSectionState>
    </BotSectionFrame>
  );
}
