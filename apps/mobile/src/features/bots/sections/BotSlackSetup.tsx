import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type { MobileBotHomeReturn } from "../useMobileBots";
import { errorMessage } from "./botSectionPrimitives";

export const SLACK_REQUIRED_APP_SCOPES = ["connections:write"] as const;
export const SLACK_REQUIRED_BOT_SCOPES = [
  "app_mentions:read",
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
  "chat:write",
] as const;
export const SLACK_REQUIRED_BOT_EVENTS = [
  "app_mention",
  "message.channels",
  "message.groups",
  "message.im",
  "message.mpim",
] as const;

/** Guided local Slack Socket Mode setup, distinct from the remote Slack MCP template. */
export function BotSlackSetup(props: {
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly onConnect: MobileBotHomeReturn["connectConnector"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [appToken, setAppToken] = useState("");
  const [botToken, setBotToken] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [allowedSenderIds, setAllowedSenderIds] = useState("");
  const [botUserId, setBotUserId] = useState("");
  const [botUsername, setBotUsername] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectedAccount, setConnectedAccount] = useState<{
    readonly accountId: string;
    readonly pairingCode: string | null;
    readonly allowedSenderIds: ReadonlyArray<string>;
  } | null>(null);
  const dirty =
    connectedAccount === null &&
    [
      accountId,
      displayName,
      appToken,
      botToken,
      pairingCode,
      allowedSenderIds,
      botUserId,
      botUsername,
    ].some((value) => value.trim().length > 0);
  const secretScope = `${props.botId ?? ""}:${String(props.environmentId ?? "")}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- write-only secrets must not survive a bot, environment or closed screen
  useEffect(() => {
    if (secretScope.length === 0) return;
    return () => {
      setAccountId("");
      setDisplayName("");
      setAppToken("");
      setBotToken("");
      setPairingCode("");
      setAllowedSenderIds("");
      setBotUserId("");
      setBotUsername("");
      setError(null);
      setAdvancedOpen(false);
      setConnectedAccount(null);
    };
  }, [secretScope]);

  useReportBotDraftDirty(dirty, props.onDraftDirtyChange);

  const connect = async () => {
    if (props.botId === null) {
      setError(gt`Open a saved bot before connecting an account.`);
      return;
    }
    if (accountId.trim().length === 0) {
      setError(gt`Enter a connector account ID.`);
      return;
    }
    if (appToken.trim().length === 0) {
      setError(gt`Enter the Slack app-level token (starts with xapp-).`);
      return;
    }
    if (botToken.trim().length === 0) {
      setError(gt`Enter the Slack bot token (starts with xoxb-).`);
      return;
    }
    setBusy("connect");
    setError(null);
    const senderIds = allowedSenderIds
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const result = await props.onConnect({
      botId: props.botId,
      platform: "slack",
      accountId,
      displayName,
      pairingCode,
      allowedSenderIds: senderIds,
      credentials: {
        appToken,
        botToken,
        botUserId,
        botUsername,
      },
    });
    if (result !== null) {
      if (result.ok) {
        // Secrets are write-only: only clear after the server accepted them.
        const nextConnected = {
          accountId: accountId.trim(),
          pairingCode: pairingCode.trim().length === 0 ? null : pairingCode.trim(),
          allowedSenderIds: senderIds,
        };
        setAccountId("");
        setDisplayName("");
        setAppToken("");
        setBotToken("");
        setPairingCode("");
        setAllowedSenderIds("");
        setBotUserId("");
        setBotUsername("");
        setAdvancedOpen(false);
        setConnectedAccount(nextConnected);
      } else {
        setError(errorMessage(result));
      }
    }
    setBusy(null);
  };

  if (connectedAccount !== null) {
    return (
      <View testID="bot-slack-connected" className="gap-3">
        <Text className="text-base font-t3-bold text-foreground">
          {gt`Slack Socket Mode account connected`}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {gt`Connected as ${{ account: connectedAccount.accountId }}. Both Slack tokens were cleared from this form.`}
        </Text>
        {connectedAccount.pairingCode !== null ? (
          <View className="gap-1.5">
            <Text className="text-sm text-foreground">
              {gt`Send this pairing code from Slack to claim the owner account:`}
            </Text>
            <Text
              selectable
              className="self-start rounded-lg border border-border-subtle bg-card px-3 py-2 font-mono text-base text-foreground"
            >
              {connectedAccount.pairingCode}
            </Text>
          </View>
        ) : null}
        {connectedAccount.allowedSenderIds.length > 0 ? (
          <Text className="text-xs text-foreground-muted">
            {gt`Allowed Slack sender IDs: ${{ senders: connectedAccount.allowedSenderIds.join(", ") }}`}
          </Text>
        ) : null}
        <Button label={gt`Done`} onPress={props.onDone} fullWidth />
      </View>
    );
  }

  return (
    <View testID="bot-slack-setup" className="gap-3 rounded-xl bg-subtle p-3">
      <Notice
        message={gt`Local Slack Socket Mode bot, separate from the remote Slack MCP app in the catalog.`}
      />
      <View className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Slack app setup`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`1. Create a Slack app and enable Socket Mode.`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`2. Create an app-level token with scope connections:write (starts with xapp-).`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`3. Add bot token scopes: ${{ scopes: SLACK_REQUIRED_BOT_SCOPES.join(", ") }}.`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`4. Subscribe to bot events: ${{ events: SLACK_REQUIRED_BOT_EVENTS.join(", ") }}.`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`5. Install the app and copy the bot token (starts with xoxb-).`}
        </Text>
      </View>
      <AppTextInput
        accessibilityLabel={gt`Connector account ID`}
        placeholder={gt`Account ID`}
        autoCapitalize="none"
        autoCorrect={false}
        value={accountId}
        onChangeText={setAccountId}
      />
      <AppTextInput
        accessibilityLabel={gt`Slack app-level token`}
        placeholder={gt`xapp-… app-level token`}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        value={appToken}
        onChangeText={setAppToken}
      />
      <AppTextInput
        accessibilityLabel={gt`Slack bot token`}
        placeholder={gt`xoxb-… bot token`}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        value={botToken}
        onChangeText={(value) => {
          setError(null);
          setBotToken(value);
        }}
      />
      <Text className="text-xs text-foreground-muted">
        {gt`Both tokens are write-only and cleared after connecting, discarding, or leaving this screen.`}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Advanced connector options`}
        accessibilityState={{ expanded: advancedOpen }}
        disabled={busy !== null}
        onPress={() => setAdvancedOpen((open) => !open)}
        className="min-h-11 flex-row items-center justify-between gap-2 active:opacity-70"
      >
        <Text className="text-sm text-foreground-muted">
          {gt`Owner, allowlist and advanced options`}
        </Text>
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
          <View className="gap-1">
            <AppTextInput
              accessibilityLabel={gt`Pairing code`}
              placeholder={gt`Pairing code (optional)`}
              autoCapitalize="none"
              autoCorrect={false}
              value={pairingCode}
              onChangeText={setPairingCode}
            />
            <Text className="text-xs text-foreground-muted">
              {gt`The first Slack user who sends this code becomes the owner account.`}
            </Text>
          </View>
          <AppTextInput
            accessibilityLabel={gt`Allowed sender IDs`}
            placeholder={gt`Allowed sender IDs (comma separated)`}
            autoCapitalize="none"
            autoCorrect={false}
            value={allowedSenderIds}
            onChangeText={setAllowedSenderIds}
          />
          <AppTextInput
            accessibilityLabel={gt`Slack bot user ID`}
            placeholder={gt`Bot user ID (optional)`}
            autoCapitalize="none"
            autoCorrect={false}
            value={botUserId}
            onChangeText={setBotUserId}
          />
          <AppTextInput
            accessibilityLabel={gt`Slack bot username`}
            placeholder={gt`Bot username (optional)`}
            autoCapitalize="none"
            autoCorrect={false}
            value={botUsername}
            onChangeText={setBotUsername}
          />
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
    </View>
  );
}
