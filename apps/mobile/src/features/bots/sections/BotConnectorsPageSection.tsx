import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botMcp";
import type { McpCatalogEntry, McpCatalogScope } from "@t3tools/client-runtime/mcp-catalog";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { useWorkspaceEnvironments } from "../../../state/workspace";
import { usePreparedConnection } from "../../../state/session";
import { useMcpServerCatalogSheet } from "../../settings/McpCatalogSheet";
import { useAddedServerSignIn } from "../../settings/SettingsToolsRouteScreen";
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
  const environments = useWorkspaceEnvironments();
  const environmentLabel = environments.find(
    (environment) => environment.environmentId === props.environmentId,
  )?.environmentLabel;
  const serverBaseUrl =
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null;
  const [draftDirty, setDraftDirty] = useState(false);
  const guarded = useBotDraftGuard({
    dirty: draftDirty,
    message: gt`Your unsaved connector setup will be lost.`,
  });
  const [formOpen, setFormOpen] = useState(false);
  const signIn = useAddedServerSignIn([], formOpen, () => {});
  const scope: McpCatalogScope =
    environmentLabel === undefined
      ? { kind: "environment" }
      : { kind: "environment", label: environmentLabel };
  const servers = useMcpServerCatalogSheet({
    scope,
    environmentIds: props.environmentId === null ? [] : [props.environmentId],
    onAdded: signIn.added,
    onFormOpenChange: setFormOpen,
  });
  const addCatalog = (entry: McpCatalogEntry, variables: Readonly<Record<string, string>>) => {
    servers.openForm({ entry, variables });
  };
  const bot = home.bot;
  return (
    <>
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
              botName={bot.name}
              active={props.active}
              environmentId={props.environmentId}
              serverBaseUrl={serverBaseUrl}
              accounts={home.connectorAccounts ?? []}
              scope={scope}
              mcpEnabled={props.environmentId !== null}
              onAddCatalog={addCatalog}
              onAddCustomUrl={servers.openCustomUrl}
              onStartLarkQr={home.startLarkQr}
              onPollLarkQr={home.pollLarkQr}
              onCancelLarkQr={home.cancelLarkQr}
              onValidateTelegramBot={home.setupTelegramBot}
              onConnect={home.connectConnector}
              onDisconnect={home.disconnectConnector}
              onDraftDirtyChange={setDraftDirty}
            />
          )}
        </BotSectionState>
      </BotSectionFrame>
      {servers.sheet}
      {signIn.sheet}
    </>
  );
}
