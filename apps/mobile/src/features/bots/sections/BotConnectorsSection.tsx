import * as Clipboard from "expo-clipboard";
import type { McpCatalogEntry, McpCatalogScope } from "@t3tools/client-runtime/mcp-catalog";
import { BotId } from "@t3tools/contracts/botMcp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LarkConnectionMode, LarkRegion } from "@t3tools/contracts/bots";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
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
import { BotCard, errorMessage } from "./botSectionPrimitives";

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
  const [activeAppId, setActiveAppId] = useState<BotAppId | null>(null);
  const [larkManualOpen, setLarkManualOpen] = useState(false);
  const [larkLegacyHost, setLarkLegacyHost] = useState(false);
  const [setupDirty, setSetupDirty] = useState(false);
  const [disconnectBusy, setDisconnectBusy] = useState<string | null>(null);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const activeApp = activeAppId === null ? null : findBotApp(activeAppId);

  useReportBotDraftDirty(activeApp !== null && setupDirty, props.onDraftDirtyChange);

  const leaveSetup = () => {
    if (activeApp === null) return;
    if (!setupDirty) {
      setSetupDirty(false);
      setLarkManualOpen(false);
      setLarkLegacyHost(false);
      setDisconnectError(null);
      setActiveAppId(null);
      return;
    }
    Dialog.confirm({
      title: gt`Discard unsaved connector setup?`,
      message: gt`Your changes for ${{ app: activeApp.name }} will be lost.`,
      confirmText: gt`Discard`,
      destructive: true,
      onConfirm: () => {
        setSetupDirty(false);
        setLarkManualOpen(false);
        setLarkLegacyHost(false);
        setDisconnectError(null);
        setActiveAppId(null);
      },
    });
  };

  const openApp = (appId: BotAppId) => {
    if (activeAppId === appId) return;
    setSetupDirty(false);
    setLarkManualOpen(false);
    setLarkLegacyHost(false);
    setDisconnectError(null);
    setActiveAppId(appId);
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

  if (activeApp === null) {
    return (
      <BotCard title={gt`Connectors`} subtitle={gt`Apps this bot can use`}>
        <BotAppCatalog
          accounts={props.accounts}
          scope={props.scope}
          mcpEnabled={props.mcpEnabled}
          onOpenConnector={(platform) => openApp(platform)}
          onAddCatalog={props.onAddCatalog}
          onAddCustomUrl={props.onAddCustomUrl}
        />
      </BotCard>
    );
  }

  const platformAccounts = props.accounts.filter(
    (account) => account.platform === activeApp.connectorPlatform,
  );
  const setupKey = `${activeApp.id}:${props.botId ?? ""}:${String(props.environmentId ?? "")}`;

  return (
    <BotCard title={gt`Connectors`} subtitle={gt`Apps this bot can use`}>
      <View className="gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`All apps`}
          onPress={leaveSetup}
          className="min-h-11 flex-row items-center gap-1.5 self-start active:opacity-70"
        >
          <SymbolView
            name="chevron.left"
            size={13}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
          <Text className="text-sm font-t3-medium text-foreground">{gt`All apps`}</Text>
        </Pressable>
        <View className="gap-0.5">
          <Text className="text-base font-t3-medium text-foreground">{activeApp.name}</Text>
          <Text className="text-xs text-foreground-muted">{m(activeApp.description)}</Text>
        </View>
        {platformAccounts.length === 0 ? (
          <Text className="text-sm text-foreground-muted">
            {gt`No ${{ app: activeApp.name }} accounts are linked to this bot yet.`}
          </Text>
        ) : (
          <View className="gap-2">
            {platformAccounts.map((account) => {
              const presentation = botConnectorAccountPresentation(account, m);
              return (
                <View
                  key={`${account.platform}:${account.accountId}`}
                  testID={`bot-connector-${account.accountId}`}
                  className="flex-row items-start gap-3 rounded-xl border border-border-subtle p-3"
                >
                  <View className="min-w-0 flex-1">
                    <Text numberOfLines={1} className="font-t3-medium text-foreground">
                      {account.displayName.trim().length > 0
                        ? account.displayName
                        : account.externalAccountId}
                    </Text>
                    <Text selectable className="text-xs text-foreground-muted">
                      {gt`${{ platform: activeApp.name }} · ${{ status: presentation.label }}`}
                    </Text>
                    {presentation.details.length === 0 ? null : (
                      <Text
                        selectable
                        testID={`bot-connector-status-${account.accountId}`}
                        className="text-xs text-foreground-muted"
                      >
                        {presentation.details.join(" · ")}
                      </Text>
                    )}
                  </View>
                  {botConnectorAccountCanDisconnect(account.status) ? (
                    <Button
                      label={gt`Disconnect`}
                      tone="danger"
                      loading={disconnectBusy === account.accountId}
                      disabled={disconnectBusy !== null}
                      onPress={() => disconnect(account)}
                    />
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
        {disconnectError !== null ? <Notice tone="danger" message={disconnectError} /> : null}
        {activeApp.connectorPlatform === "telegram" ? (
          <BotTelegramSetup
            key={setupKey}
            botId={props.botId}
            environmentId={props.environmentId}
            onConnect={props.onConnect}
            onValidateToken={props.onValidateTelegramBot}
            onDraftDirtyChange={setSetupDirty}
            onDone={leaveSetup}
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
              active={props.active !== false && activeAppId === "lark" && !larkManualOpen}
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
            onDone={leaveSetup}
          />
        ) : (
          <BotDiscordSetup
            key={setupKey}
            botId={props.botId}
            environmentId={props.environmentId}
            onConnect={props.onConnect}
            onDraftDirtyChange={setSetupDirty}
            onDone={leaveSetup}
          />
        )}
      </View>
    </BotCard>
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
    <View testID="bot-lark-manual-setup" className="gap-3 rounded-xl bg-subtle p-3">
      <View className="gap-1.5">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Lark region and connection`}
        </Text>
        <View className="flex-row gap-2">
          {(["feishu", "lark"] as const).map((candidate) => (
            <Pressable
              key={candidate}
              testID={`bot-lark-region-${candidate}`}
              accessibilityRole="button"
              accessibilityLabel={candidate === "lark" ? gt`Lark` : gt`Feishu`}
              accessibilityState={{ selected: region === candidate }}
              disabled={busy !== null}
              onPress={() => setRegion(candidate)}
              className={
                region === candidate
                  ? "min-h-11 flex-1 items-center justify-center rounded-full border border-primary bg-card active:opacity-75"
                  : "min-h-11 flex-1 items-center justify-center rounded-full border border-border-subtle bg-card active:opacity-75"
              }
            >
              <Text className="text-sm font-t3-medium text-foreground">
                {candidate === "lark" ? gt`Lark` : gt`Feishu`}
              </Text>
            </Pressable>
          ))}
        </View>
        <View className="flex-row gap-2">
          {(["long_connection", "webhook"] as const).map((candidate) => (
            <Pressable
              key={candidate}
              testID={`bot-lark-mode-${candidate}`}
              accessibilityRole="button"
              accessibilityLabel={
                candidate === "long_connection" ? gt`Long connection` : gt`Webhook (legacy)`
              }
              accessibilityState={{ selected: connectionMode === candidate }}
              disabled={busy !== null}
              onPress={() => {
                setConnectionMode(candidate);
                setVerificationError(null);
              }}
              className={
                connectionMode === candidate
                  ? "min-h-11 flex-1 items-center justify-center rounded-full border border-primary bg-card px-2 active:opacity-75"
                  : "min-h-11 flex-1 items-center justify-center rounded-full border border-border-subtle bg-card px-2 active:opacity-75"
              }
            >
              <Text className="text-center text-xs font-t3-medium text-foreground">
                {candidate === "long_connection" ? gt`Long connection` : gt`Webhook (legacy)`}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text className="text-xs text-foreground-muted">
          {connectionMode === "long_connection"
            ? gt`Long connection receives events directly with an App ID and App secret. No public webhook URL is needed.`
            : gt`Legacy webhook mode uses the verification token and optional signing secret with the webhook URL below.`}
        </Text>
      </View>
      <View className="gap-1">
        <AppTextInput
          accessibilityLabel={gt`Connector account ID`}
          placeholder={gt`Account ID`}
          autoCapitalize="none"
          autoCorrect={false}
          value={accountId}
          onChangeText={(value) => {
            setAccountId(value);
            setCopiedWebhook(false);
          }}
        />
        <Text className="text-xs text-foreground-muted">
          {connectionMode === "webhook"
            ? gt`Short label used in the webhook URL path.`
            : gt`Short label for this Lark connection.`}
        </Text>
      </View>
      <View className="gap-1">
        <AppTextInput
          accessibilityLabel={gt`Lark App ID`}
          placeholder={gt`App ID (required)`}
          autoCapitalize="none"
          autoCorrect={false}
          value={appId}
          onChangeText={(value) => {
            setAppId(value);
            setAppIdError(null);
          }}
        />
        {appIdError === null ? null : (
          <Text className="text-xs text-danger-foreground">{appIdError}</Text>
        )}
      </View>
      <View className="gap-1">
        <AppTextInput
          accessibilityLabel={gt`Lark App secret`}
          placeholder={gt`App secret (required)`}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          value={appSecret}
          onChangeText={(value) => {
            setAppSecret(value);
            setAppSecretError(null);
          }}
        />
        {appSecretError === null ? null : (
          <Text className="text-xs text-danger-foreground">{appSecretError}</Text>
        )}
      </View>
      {connectionMode === "webhook" ? (
        <View className="gap-1">
          <AppTextInput
            accessibilityLabel={gt`Lark verification token`}
            placeholder={gt`Verification token (required)`}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            value={verificationToken}
            onChangeText={(value) => {
              setVerificationToken(value);
              setVerificationError(null);
            }}
          />
          {verificationError === null ? null : (
            <Text className="text-xs text-danger-foreground">{verificationError}</Text>
          )}
        </View>
      ) : null}
      {larkWebhookUrl === null ? null : (
        <View className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            {gt`Lark webhook URL`}
          </Text>
          <Text selectable className="text-xs text-foreground">
            {larkWebhookUrl}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copiedWebhook ? gt`Webhook URL copied` : gt`Copy webhook URL`}
            onPress={() => void copyWebhookUrl()}
            className="min-h-11 flex-row items-center gap-2 self-start rounded-full bg-subtle px-3.5 active:opacity-70"
          >
            <SymbolView
              name={copiedWebhook ? "checkmark" : "doc.on.doc"}
              size={14}
              tintColorClassName="accent-icon"
            />
            <Text className="text-sm font-t3-medium text-foreground">
              {copiedWebhook ? gt`Copied` : gt`Copy`}
            </Text>
          </Pressable>
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Advanced connector options`}
        accessibilityState={{ expanded: advancedOpen }}
        disabled={busy !== null}
        onPress={() => setAdvancedOpen((open) => !open)}
        className="min-h-11 flex-row items-center justify-between gap-2 active:opacity-70"
      >
        <Text className="text-sm text-foreground-muted">{gt`Advanced`}</Text>
        <SymbolView
          name={advancedOpen ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
      {advancedOpen ? (
        <View className="gap-2">
          <AppTextInput
            accessibilityLabel={gt`Connector display name`}
            placeholder={gt`Display name (optional)`}
            value={displayName}
            onChangeText={setDisplayName}
          />
          <AppTextInput
            accessibilityLabel={gt`Pairing code`}
            placeholder={gt`Pairing code (optional)`}
            autoCapitalize="none"
            autoCorrect={false}
            value={pairingCode}
            onChangeText={setPairingCode}
          />
          <AppTextInput
            accessibilityLabel={gt`Allowed sender IDs`}
            placeholder={gt`Allowed sender IDs (comma separated)`}
            autoCapitalize="none"
            autoCorrect={false}
            value={allowedSenderIds}
            onChangeText={setAllowedSenderIds}
          />
          {connectionMode === "webhook" ? (
            <AppTextInput
              accessibilityLabel={gt`Lark signing secret`}
              placeholder={gt`Signing secret (optional)`}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={signingSecret}
              onChangeText={setSigningSecret}
            />
          ) : null}
        </View>
      ) : null}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <Button
        label={gt`Connect`}
        loading={busy === "connect"}
        disabled={busy !== null || props.botId === null || accountId.trim().length === 0}
        onPress={() => void connect()}
        fullWidth
      />
      <Button
        label={gt`Use QR setup`}
        tone="text"
        size="compact"
        onPress={props.onSwitchToQr}
        fullWidth
      />
    </View>
  );
}
