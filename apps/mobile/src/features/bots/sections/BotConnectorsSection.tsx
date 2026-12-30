import * as Clipboard from "expo-clipboard";
import type { McpCatalogEntry, McpCatalogScope } from "@t3tools/client-runtime/mcp-catalog";
import { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LarkConnectionMode, LarkRegion } from "@t3tools/contracts/bots";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { Menu } from "../../../components/ui/Menu";
import { RowPressable } from "../../../components/ui/RowPressable";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { findBotApp, type BotAppId } from "../botApps";
import {
  botConnectorAccountCanDisconnect,
  botConnectorAccountPresentation,
  botLarkWebhookUrl,
  type BotConnectorAccountSummary,
} from "../botLogic";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type { MobileBotHomeReturn } from "../useMobileBots";
import { BotAppCatalog } from "./BotAppCatalog";
import { BotDiscordSetup } from "./BotDiscordSetup";
import { BotLarkQrSetup } from "./BotLarkQrSetup";
import { BotSlackSetup } from "./BotSlackSetup";
import { BotTelegramSetup } from "./BotTelegramSetup";
import { BotNotice, errorMessage } from "./botSectionPrimitives";

function connectorIcon(platform: BotConnectorAccountSummary["platform"]): AppSymbolName {
  switch (platform) {
    case "telegram":
      return "bubble.left";
    case "lark":
      return "person.2";
    case "slack":
      return "link";
    case "discord":
      return "globe";
  }
}

export function ConnectorsCard(props: {
  readonly botId: string | null;
  readonly botName?: string | undefined;
  readonly active?: boolean | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly serverBaseUrl: string | null;
  readonly accounts: ReadonlyArray<BotConnectorAccountSummary>;
  readonly scope: McpCatalogScope;
  readonly mcpEnabled: boolean;
  readonly onAddCatalog: (
    entry: McpCatalogEntry,
    variables: Readonly<Record<string, string>>,
  ) => void;
  readonly onAddCustomUrl: () => void;
  readonly onStartLarkQr?: MobileBotHomeReturn["startLarkQr"] | undefined;
  readonly onPollLarkQr?: MobileBotHomeReturn["pollLarkQr"] | undefined;
  readonly onCancelLarkQr?: MobileBotHomeReturn["cancelLarkQr"] | undefined;
  readonly onValidateTelegramBot?: MobileBotHomeReturn["setupTelegramBot"] | undefined;
  readonly onConnect: MobileBotHomeReturn["connectConnector"];
  readonly onDisconnect: MobileBotHomeReturn["disconnectConnector"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [setupAppId, setSetupAppId] = useState<BotAppId | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [larkManualOpen, setLarkManualOpen] = useState(false);
  const [larkLegacyHost, setLarkLegacyHost] = useState(false);
  const [setupDirty, setSetupDirty] = useState(false);
  const [disconnectBusy, setDisconnectBusy] = useState<string | null>(null);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const activeApp = setupAppId === null ? null : findBotApp(setupAppId);
  const visibleAccounts = props.accounts.filter(
    (account) => account.status !== "revoked" && account.status !== "disconnected",
  );

  useReportBotDraftDirty(activeApp !== null && setupOpen && setupDirty, props.onDraftDirtyChange);

  const resetSetup = () => {
    setSetupDirty(false);
    setLarkManualOpen(false);
    setLarkLegacyHost(false);
    setDisconnectError(null);
  };

  const openSetup = (appId: BotAppId) => {
    if (setupAppId === appId && setupOpen) return;
    resetSetup();
    setCatalogOpen(false);
    setSetupAppId(appId);
    setSetupOpen(true);
  };

  const finishSetup = () => {
    resetSetup();
    setSetupOpen(false);
  };

  const requestCloseSetup = () => {
    if (activeApp === null) return;
    if (!setupDirty) {
      finishSetup();
      return;
    }
    Dialog.confirm({
      title: gt`Discard unsaved connector setup?`,
      message: gt`Your changes for ${{ app: activeApp.name }} will be lost.`,
      confirmText: gt`Discard`,
      destructive: true,
      onConfirm: finishSetup,
    });
  };

  const switchLarkToQr = () => {
    if (!setupDirty) {
      setSetupDirty(false);
      setLarkManualOpen(false);
      return;
    }
    Dialog.confirm({
      title: gt`Discard unsaved connector setup?`,
      message: gt`Your changes for Lark will be lost.`,
      confirmText: gt`Discard`,
      destructive: true,
      onConfirm: () => {
        setSetupDirty(false);
        setLarkManualOpen(false);
      },
    });
  };

  const disconnect = (account: BotConnectorAccountSummary) => {
    Dialog.confirm({
      title: gt`Disconnect ${{ name: account.displayName || account.externalAccountId }}?`,
      message: gt`This bot stops sending and receiving messages through this account.`,
      confirmText: gt`Disconnect`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setDisconnectBusy(account.accountId);
          setDisconnectError(null);
          const result = await props.onDisconnect({
            platform: account.platform,
            accountId: account.accountId,
          });
          if (result !== null && !result.ok) setDisconnectError(errorMessage(result));
          setDisconnectBusy(null);
        })();
      },
    });
  };

  const setupKey =
    activeApp === null
      ? ""
      : `${activeApp.id}:${props.botId ?? ""}:${String(props.environmentId ?? "")}`;

  return (
    <View className="gap-4">
      {disconnectError !== null ? <BotNotice tone="danger" message={disconnectError} /> : null}
      {visibleAccounts.length === 0 ? (
        <EmptyState
          variant="plain"
          title={gt`No connected apps`}
          detail={gt`Add a chat connector or an MCP app to get started.`}
        />
      ) : null}
      <ListSection
        title={gt`Connected`}
        trailing={
          visibleAccounts.length > 0 ? (
            <Text className="px-1 text-xs text-foreground-muted">
              {String(visibleAccounts.length)}
            </Text>
          ) : undefined
        }
        separated
        footer={gt`This environment only · Sign-in sharing: the Bot does not hold its own OAuth grant.`}
      >
        {visibleAccounts.map((account) => {
          const app = findBotApp(account.platform);
          const presentation = botConnectorAccountPresentation(account, m);
          const label = account.displayName.trim() || account.externalAccountId || app.name;
          const description = [`${app.name} · ${presentation.label}`, ...presentation.details].join(
            " · ",
          );
          const canDisconnect = botConnectorAccountCanDisconnect(account.status);
          return (
            <View
              key={`${account.platform}:${account.accountId}`}
              testID={`bot-connector-${account.accountId}`}
              className="flex-row items-center bg-grouped-card pr-1"
            >
              <RowPressable
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityHint={description}
                onPress={() => openSetup(account.platform)}
                className="min-w-0 flex-1 active:opacity-70"
              >
                <ListRowLayout
                  icon={connectorIcon(account.platform)}
                  label={label}
                  description={description}
                />
              </RowPressable>
              <View className="min-h-11 min-w-11 items-center justify-center">
                <ThemedSwitch
                  accessibilityLabel={gt`Enable ${{ name: label }}`}
                  disabled={disconnectBusy !== null}
                  value={presentation.connected}
                  onValueChange={(next) => {
                    if (next) openSetup(account.platform);
                    else disconnect(account);
                  }}
                />
              </View>
              <Menu
                actions={[
                  {
                    id: "edit",
                    title: gt`Edit`,
                    attributes: { disabled: disconnectBusy !== null },
                  },
                  {
                    id: "disconnect",
                    title: gt`Disconnect`,
                    attributes: {
                      destructive: true,
                      disabled: disconnectBusy !== null || !canDisconnect,
                    },
                  },
                ]}
                onPressAction={({ nativeEvent }) => {
                  if (nativeEvent.event === "edit") openSetup(account.platform);
                  if (nativeEvent.event === "disconnect") disconnect(account);
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`More actions for ${{ name: label }}`}
                  className="min-h-11 min-w-11 items-center justify-center active:opacity-70"
                >
                  <SymbolView
                    name="ellipsis"
                    size={18}
                    tintColorClassName="accent-icon-muted"
                    type="monochrome"
                  />
                </Pressable>
              </Menu>
            </View>
          );
        })}
        <ListActionRow
          icon="plus"
          label={gt`Add app`}
          onPress={() => {
            setCatalogOpen(true);
            setDisconnectError(null);
          }}
        />
      </ListSection>

      {catalogOpen ? (
        <Sheet title={gt`Add app`} onClose={() => setCatalogOpen(false)}>
          <SheetScrollView
            accessibilityViewIsModal
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
          >
            <BotAppCatalog
              accounts={props.accounts}
              scope={props.scope}
              mcpEnabled={props.mcpEnabled}
              onOpenConnector={(platform) => {
                setCatalogOpen(false);
                openSetup(platform);
              }}
              onAddCatalog={(entry, variables) => {
                setCatalogOpen(false);
                props.onAddCatalog(entry, variables);
              }}
              onAddCustomUrl={() => {
                setCatalogOpen(false);
                props.onAddCustomUrl();
              }}
            />
          </SheetScrollView>
        </Sheet>
      ) : null}

      {activeApp !== null ? (
        <Sheet
          title={activeApp.name}
          open={setupOpen}
          onClose={() => {
            resetSetup();
            setSetupAppId(null);
          }}
          onCloseRequest={requestCloseSetup}
        >
          <SheetScrollView
            accessibilityViewIsModal
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 16 }}
          >
            <Text className="px-1 text-xs text-foreground-muted">{m(activeApp.description)}</Text>
            {activeApp.connectorPlatform === "telegram" ? (
              <BotTelegramSetup
                key={setupKey}
                botId={props.botId}
                environmentId={props.environmentId}
                onConnect={props.onConnect}
                onValidateToken={props.onValidateTelegramBot}
                onDraftDirtyChange={setSetupDirty}
                onDone={finishSetup}
              />
            ) : activeApp.connectorPlatform === "lark" ? (
              larkManualOpen ? (
                <LarkManualSetup
                  key={setupKey}
                  botId={props.botId}
                  environmentId={props.environmentId}
                  serverBaseUrl={props.serverBaseUrl}
                  initialConnectionMode={larkLegacyHost ? "webhook" : "long_connection"}
                  onConnect={props.onConnect}
                  onDraftDirtyChange={setSetupDirty}
                  onSwitchToQr={switchLarkToQr}
                />
              ) : props.botId === null ? null : (
                <BotLarkQrSetup
                  key={setupKey}
                  botId={BotId.make(props.botId)}
                  environmentId={props.environmentId}
                  botName={props.botName}
                  active={
                    props.active !== false && setupAppId === "lark" && setupOpen && !larkManualOpen
                  }
                  onManualSetup={() => {
                    setSetupDirty(false);
                    setLarkManualOpen(true);
                  }}
                  onAccountResolved={() => {
                    setSetupDirty(false);
                  }}
                  startQr={async (input) => {
                    if (props.onStartLarkQr === undefined) {
                      return {
                        ok: false as const,
                        error: { message: gt`QR setup is unavailable on this host.` },
                      };
                    }
                    const result = await props.onStartLarkQr(input);
                    if (result === null) {
                      return {
                        ok: false as const,
                        error: { message: gt`The selected environment is unavailable.` },
                      };
                    }
                    if (
                      !result.ok &&
                      /method|unknown|not found|unsupported/i.test(result.error.message)
                    ) {
                      setLarkLegacyHost(true);
                    }
                    return result.ok
                      ? { ok: true as const, value: result.value }
                      : { ok: false as const, error: { message: result.error.message } };
                  }}
                  pollQr={async (input) => {
                    if (props.onPollLarkQr === undefined) {
                      return {
                        ok: false as const,
                        error: { message: gt`QR setup is unavailable on this host.` },
                      };
                    }
                    const result = await props.onPollLarkQr(input);
                    if (result === null) {
                      return {
                        ok: false as const,
                        error: { message: gt`The selected environment is unavailable.` },
                      };
                    }
                    return result.ok
                      ? { ok: true as const, value: result.value }
                      : { ok: false as const, error: { message: result.error.message } };
                  }}
                  cancelQr={async (input) => {
                    if (props.onCancelLarkQr === undefined) {
                      return {
                        ok: false as const,
                        error: { message: gt`QR setup is unavailable on this host.` },
                      };
                    }
                    const result = await props.onCancelLarkQr(input);
                    if (result === null) {
                      return {
                        ok: false as const,
                        error: { message: gt`The selected environment is unavailable.` },
                      };
                    }
                    return result.ok
                      ? { ok: true as const, value: result.value }
                      : { ok: false as const, error: { message: result.error.message } };
                  }}
                />
              )
            ) : activeApp.connectorPlatform === "slack" ? (
              <BotSlackSetup
                key={setupKey}
                botId={props.botId}
                environmentId={props.environmentId}
                onConnect={props.onConnect}
                onDraftDirtyChange={setSetupDirty}
                onDone={finishSetup}
              />
            ) : (
              <BotDiscordSetup
                key={setupKey}
                botId={props.botId}
                environmentId={props.environmentId}
                onConnect={props.onConnect}
                onDraftDirtyChange={setSetupDirty}
                onDone={finishSetup}
              />
            )}
          </SheetScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}

/** Manual Lark setup: long connection credentials or the legacy webhook verifier. */
function LarkManualSetup(props: {
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly serverBaseUrl: string | null;
  readonly initialConnectionMode: LarkConnectionMode;
  readonly onConnect: MobileBotHomeReturn["connectConnector"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
  readonly onSwitchToQr: () => void;
}) {
  const gt = useGT();
  const [region, setRegion] = useState<LarkRegion>("feishu");
  const [connectionMode, setConnectionMode] = useState<LarkConnectionMode>(
    props.initialConnectionMode,
  );
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [verificationToken, setVerificationToken] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const [appIdError, setAppIdError] = useState<string | null>(null);
  const [appSecretError, setAppSecretError] = useState<string | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [allowedSenderIds, setAllowedSenderIds] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const dirty = [
    accountId,
    displayName,
    appId,
    appSecret,
    verificationToken,
    signingSecret,
    allowedSenderIds,
    pairingCode,
  ].some((value) => value.trim().length > 0);
  const secretScope = `${props.botId ?? ""}:${String(props.environmentId ?? "")}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- write-only secrets must not survive a bot, environment or closed screen
  useEffect(() => {
    if (secretScope.length === 0) return;
    return () => {
      setAppSecret("");
      setVerificationToken("");
      setSigningSecret("");
      setAccountId("");
      setDisplayName("");
      setAppId("");
      setPairingCode("");
      setAllowedSenderIds("");
      setAppIdError(null);
      setAppSecretError(null);
      setVerificationError(null);
      setCopiedWebhook(false);
    };
  }, [secretScope]);

  useReportBotDraftDirty(dirty, props.onDraftDirtyChange);

  const larkWebhookUrl =
    connectionMode === "webhook" ? botLarkWebhookUrl(accountId, props.serverBaseUrl) : null;

  const copyWebhookUrl = async () => {
    if (larkWebhookUrl === null) return;
    await Clipboard.setStringAsync(larkWebhookUrl).catch(() => undefined);
    setCopiedWebhook(true);
  };

  const connect = async () => {
    if (props.botId === null) {
      setError(gt`Open a saved bot before connecting an account.`);
      return;
    }
    if (accountId.trim().length === 0) {
      setError(gt`Enter a connector account ID.`);
      return;
    }
    const missingAppId = appId.trim().length === 0;
    const missingAppSecret = appSecret.trim().length === 0;
    const missingVerification =
      connectionMode === "webhook" && verificationToken.trim().length === 0;
    if (missingAppId || missingAppSecret || missingVerification) {
      setError(null);
      setAppIdError(missingAppId ? gt`Enter the Lark app ID.` : null);
      setAppSecretError(missingAppSecret ? gt`Enter the Lark app secret.` : null);
      setVerificationError(missingVerification ? gt`Enter the Lark verification token.` : null);
      return;
    }
    setAppIdError(null);
    setAppSecretError(null);
    setVerificationError(null);
    setBusy("connect");
    setError(null);
    const senderIds = allowedSenderIds
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const result = await props.onConnect({
      botId: props.botId,
      platform: "lark",
      region,
      connectionMode,
      accountId,
      displayName,
      pairingCode,
      allowedSenderIds: senderIds,
      credentials:
        connectionMode === "long_connection"
          ? { appId, appSecret }
          : { appId, appSecret, verificationToken, signingSecret },
    });
    if (result !== null) {
      if (result.ok) {
        // Secrets are write-only: only clear after the server accepted them.
        setAppSecret("");
        setVerificationToken("");
        setSigningSecret("");
        setAccountId("");
        setDisplayName("");
        setAppId("");
        setPairingCode("");
        setAllowedSenderIds("");
        setCopiedWebhook(false);
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  return (
    <View testID="bot-lark-manual-setup" className="gap-4">
      <ListSection
        title={gt`Region and connection`}
        separated
        footer={
          connectionMode === "long_connection"
            ? gt`Long connection receives events directly with an App ID and App secret. No public webhook URL is needed.`
            : gt`Legacy webhook mode uses the verification token and optional signing secret with the webhook URL below.`
        }
      >
        <ListChoiceRow
          label={gt`Feishu`}
          selected={region === "feishu"}
          disabled={busy !== null}
          onPress={() => setRegion("feishu")}
        />
        <ListChoiceRow
          label={gt`Lark`}
          selected={region === "lark"}
          disabled={busy !== null}
          onPress={() => setRegion("lark")}
        />
        <ListChoiceRow
          label={gt`Long connection`}
          selected={connectionMode === "long_connection"}
          disabled={busy !== null}
          onPress={() => {
            setConnectionMode("long_connection");
            setVerificationError(null);
          }}
        />
        <ListChoiceRow
          label={gt`Webhook (legacy)`}
          selected={connectionMode === "webhook"}
          disabled={busy !== null}
          onPress={() => {
            setConnectionMode("webhook");
            setVerificationError(null);
          }}
        />
      </ListSection>
      <ListSection
        title={gt`Credentials`}
        separated
        footer={
          connectionMode === "webhook"
            ? gt`Short label used in the webhook URL path.`
            : gt`Short label for this Lark connection.`
        }
      >
        <ListInputRow
          label={gt`Account ID`}
          accessibilityLabel={gt`Connector account ID`}
          placeholder={gt`Account ID`}
          keyboard="verbatim"
          value={accountId}
          disabled={busy !== null}
          onChangeText={(value) => {
            setAccountId(value);
            setCopiedWebhook(false);
          }}
        />
        <ListInputRow
          label={gt`App ID`}
          accessibilityLabel={gt`Lark App ID`}
          placeholder={gt`App ID (required)`}
          keyboard="verbatim"
          value={appId}
          disabled={busy !== null}
          onChangeText={(value) => {
            setAppId(value);
            setAppIdError(null);
          }}
        />
        {appIdError === null ? null : (
          <Text className="px-4 pb-2 text-xs text-danger-foreground">{appIdError}</Text>
        )}
        <ListInputRow
          label={gt`App secret`}
          accessibilityLabel={gt`Lark App secret`}
          placeholder={gt`App secret (required)`}
          secret
          value={appSecret}
          disabled={busy !== null}
          onChangeText={(value) => {
            setAppSecret(value);
            setAppSecretError(null);
          }}
        />
        {appSecretError === null ? null : (
          <Text className="px-4 pb-2 text-xs text-danger-foreground">{appSecretError}</Text>
        )}
        {connectionMode === "webhook" ? (
          <ListInputRow
            label={gt`Verify token`}
            accessibilityLabel={gt`Lark verification token`}
            placeholder={gt`Verification token (required)`}
            secret
            value={verificationToken}
            disabled={busy !== null}
            onChangeText={(value) => {
              setVerificationToken(value);
              setVerificationError(null);
            }}
          />
        ) : null}
        {verificationError === null ? null : (
          <Text className="px-4 pb-2 text-xs text-danger-foreground">{verificationError}</Text>
        )}
      </ListSection>
      {larkWebhookUrl === null ? null : (
        <ListSection
          title={gt`Lark webhook URL`}
          separated
          footer={gt`Use this URL in the Lark or Feishu app configuration.`}
        >
          <Text selectable className="px-4 py-3 text-xs text-foreground">
            {larkWebhookUrl}
          </Text>
          <ListActionRow
            icon={copiedWebhook ? "checkmark" : "doc.on.doc"}
            label={copiedWebhook ? gt`Copied` : gt`Copy webhook URL`}
            onPress={() => void copyWebhookUrl()}
          />
        </ListSection>
      )}
      <ListSection separated>
        <ListRow
          icon="gearshape"
          label={gt`Advanced`}
          detail={advancedOpen ? gt`Hide` : undefined}
          disabled={busy !== null}
          onPress={() => setAdvancedOpen((open) => !open)}
        />
      </ListSection>
      {advancedOpen ? (
        <ListSection title={gt`Advanced options`} separated>
          <ListInputRow
            label={gt`Display name`}
            accessibilityLabel={gt`Connector display name`}
            placeholder={gt`Display name (optional)`}
            value={displayName}
            disabled={busy !== null}
            onChangeText={setDisplayName}
          />
          <ListInputRow
            label={gt`Pairing code`}
            accessibilityLabel={gt`Pairing code`}
            placeholder={gt`Pairing code (optional)`}
            keyboard="verbatim"
            value={pairingCode}
            disabled={busy !== null}
            onChangeText={setPairingCode}
          />
          <ListInputRow
            label={gt`Allowed senders`}
            accessibilityLabel={gt`Allowed sender IDs`}
            placeholder={gt`Allowed sender IDs (comma separated)`}
            keyboard="verbatim"
            value={allowedSenderIds}
            disabled={busy !== null}
            onChangeText={setAllowedSenderIds}
          />
          {connectionMode === "webhook" ? (
            <ListInputRow
              label={gt`Signing secret`}
              accessibilityLabel={gt`Lark signing secret`}
              placeholder={gt`Signing secret (optional)`}
              secret
              value={signingSecret}
              disabled={busy !== null}
              onChangeText={setSigningSecret}
            />
          ) : null}
        </ListSection>
      ) : null}
      {error !== null ? <BotNotice tone="danger" message={error} /> : null}
      <Button
        label={gt`Connect`}
        tone="primary"
        fullWidth
        loading={busy === "connect"}
        disabled={busy !== null || props.botId === null || accountId.trim().length === 0}
        onPress={() => void connect()}
      />
      <ListSection>
        <ListActionRow
          icon="qrcode.viewfinder"
          label={gt`Use QR setup`}
          disabled={busy !== null}
          onPress={props.onSwitchToQr}
        />
      </ListSection>
    </View>
  );
}
