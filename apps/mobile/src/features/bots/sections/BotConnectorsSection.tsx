import * as Clipboard from "expo-clipboard";
import type { BotConnectorPlatform } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { botConnectorStatusLabel } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Notice } from "../../../components/ui/Notice";
import {
  botConnectorAccountCanDisconnect,
  botLarkWebhookUrl,
  type BotConnectorAccountSummary,
} from "../botLogic";
import type { MobileBotHomeReturn } from "../useMobileBots";
import { BotCard, BotPill, errorMessage } from "./botSectionPrimitives";

function connectorPlatformLabel(
  platform: BotConnectorPlatform,
  gt: ReturnType<typeof useGT>,
): string {
  return platform === "telegram" ? gt`Telegram` : gt`Lark`;
}

const BOT_CONNECTOR_PLATFORMS: ReadonlyArray<BotConnectorPlatform> = ["telegram", "lark"];

export function ConnectorsCard(props: {
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly serverBaseUrl: string | null;
  readonly accounts: ReadonlyArray<BotConnectorAccountSummary>;
  readonly onConnect: MobileBotHomeReturn["connectConnector"];
  readonly onDisconnect: MobileBotHomeReturn["disconnectConnector"];
}) {
  const gt = useGT();
  const [platform, setPlatform] = useState<BotConnectorPlatform>("telegram");
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [botToken, setBotToken] = useState("");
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- write-only secrets must not survive a bot, environment or platform change, or a closed screen
  useEffect(() => {
    const secretScope = `${props.botId ?? ""}:${String(props.environmentId ?? "")}:${platform}`;
    return () => {
      if (secretScope.length === 0) return;
      setBotToken("");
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
  }, [props.botId, props.environmentId, platform]);

  const larkWebhookUrl =
    platform === "lark" ? botLarkWebhookUrl(accountId, props.serverBaseUrl) : null;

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
    if (platform === "lark") {
      const missingAppId = appId.trim().length === 0;
      const missingAppSecret = appSecret.trim().length === 0;
      const missingVerification = verificationToken.trim().length === 0;
      if (missingAppId || missingAppSecret || missingVerification) {
        setError(null);
        setAppIdError(missingAppId ? gt`Enter the Lark app ID.` : null);
        setAppSecretError(missingAppSecret ? gt`Enter the Lark app secret.` : null);
        setVerificationError(missingVerification ? gt`Enter the Lark verification token.` : null);
        return;
      }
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
    const pending = props.onConnect({
      botId: props.botId,
      platform,
      accountId,
      displayName,
      pairingCode,
      allowedSenderIds: senderIds,
      credentials:
        platform === "telegram"
          ? { botToken }
          : { appId, appSecret, verificationToken, signingSecret },
    });
    const result = await pending;
    if (result !== null) {
      if (result.ok) {
        // Secrets are write-only: only clear after the server accepted them.
        setBotToken("");
        setAppSecret("");
        setVerificationToken("");
        setSigningSecret("");
        setAccountId("");
        setDisplayName("");
        setAppId("");
        setPairingCode("");
        setAllowedSenderIds("");
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  const disconnect = (account: BotConnectorAccountSummary) => {
    Dialog.confirm({
      title: gt`Disconnect ${{ name: account.displayName }}?`,
      message: gt`This bot stops sending and receiving messages through this account.`,
      confirmText: gt`Disconnect`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setBusy(account.accountId);
          setError(null);
          const result = await props.onDisconnect({
            platform: account.platform,
            accountId: account.accountId,
          });
          if (result !== null && !result.ok) setError(errorMessage(result));
          setBusy(null);
        })();
      },
    });
  };

  return (
    <BotCard title={gt`Connectors`} subtitle={gt`Telegram and Lark accounts linked to this bot`}>
      {props.accounts.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`No connector accounts are linked to this bot yet.`}
        </Text>
      ) : (
        <View className="gap-2">
          {props.accounts.map((account) => (
            <View
              key={`${account.platform}:${account.accountId}`}
              className="flex-row items-center gap-3 rounded-xl border border-border-subtle p-3"
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="font-t3-medium text-foreground">
                  {account.displayName.trim().length > 0
                    ? account.displayName
                    : account.externalAccountId}
                </Text>
                <Text selectable className="text-xs text-foreground-muted">
                  {gt`${{ platform: connectorPlatformLabel(account.platform, gt) }} · ${{ status: botConnectorStatusLabel(account.status) }}`}
                </Text>
              </View>
              {botConnectorAccountCanDisconnect(account.status) ? (
                <Button
                  label={gt`Disconnect`}
                  tone="secondary"
                  loading={busy === account.accountId}
                  disabled={busy !== null}
                  onPress={() => disconnect(account)}
                />
              ) : null}
            </View>
          ))}
        </View>
      )}
      {error !== null ? <Notice tone="danger" message={error} /> : null}
      <View className="gap-2 rounded-xl bg-subtle p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Connect account`}
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {BOT_CONNECTOR_PLATFORMS.map((option) => (
            <BotPill
              key={option}
              label={option === "telegram" ? gt`Telegram` : gt`Lark`}
              selected={platform === option}
              disabled={busy !== null}
              onPress={() => {
                setPlatform(option);
                setVerificationError(null);
              }}
            />
          ))}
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
            {gt`Short label used in the webhook URL path.`}
          </Text>
        </View>
        {platform === "telegram" ? (
          <View className="gap-1">
            <AppTextInput
              accessibilityLabel={gt`Telegram bot token`}
              placeholder={gt`Bot token`}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={botToken}
              onChangeText={setBotToken}
            />
            <Text className="text-xs text-foreground-muted">
              {gt`Paste the token from @BotFather in Telegram.`}
            </Text>
          </View>
        ) : (
          <View className="gap-2">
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
            {platform === "lark" ? (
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
        <Button
          label={gt`Connect`}
          loading={busy === "connect"}
          disabled={busy !== null || props.botId === null || accountId.trim().length === 0}
          onPress={() => void connect()}
        />
      </View>
    </BotCard>
  );
}
