import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { useReportBotDraftDirty } from "../botDraftGuard";
import type { MobileBotHomeReturn } from "../useMobileBots";
import { BotNotice, errorMessage } from "./botSectionPrimitives";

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
      <View testID="bot-slack-connected" className="gap-4">
        <ListSection
          title={gt`Slack Socket Mode account connected`}
          footer={gt`Both Slack tokens were cleared from this form.`}
        >
          <Text className="px-4 py-3 text-xs text-foreground-muted">
            {gt`Connected as ${{ account: connectedAccount.accountId }}.`}
          </Text>
          {connectedAccount.pairingCode !== null ? (
            <>
              <Text className="px-4 pb-2 text-sm text-foreground">
                {gt`Send this pairing code from Slack to claim the owner account:`}
              </Text>
              <Text selectable className="px-4 pb-3 font-mono text-base text-foreground">
                {connectedAccount.pairingCode}
              </Text>
            </>
          ) : null}
          {connectedAccount.allowedSenderIds.length > 0 ? (
            <Text className="px-4 pb-3 text-xs text-foreground-muted">
              {gt`Allowed Slack sender IDs: ${{ senders: connectedAccount.allowedSenderIds.join(", ") }}`}
            </Text>
          ) : null}
        </ListSection>
        <Button label={gt`Done`} tone="primary" fullWidth onPress={props.onDone} />
      </View>
    );
  }

  return (
    <View testID="bot-slack-setup" className="gap-4">
      <BotNotice
        message={gt`Local Slack Socket Mode bot, separate from the remote Slack MCP app in the catalog.`}
      />
      <ListSection title={gt`Slack app setup`} separated>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`1. Create a Slack app and enable Socket Mode.`}
        </Text>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`2. Create an app-level token with scope connections:write (starts with xapp-).`}
        </Text>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`3. Add bot token scopes: ${{ scopes: SLACK_REQUIRED_BOT_SCOPES.join(", ") }}.`}
        </Text>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`4. Subscribe to bot events: ${{ events: SLACK_REQUIRED_BOT_EVENTS.join(", ") }}.`}
        </Text>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`5. Install the app and copy the bot token (starts with xoxb-).`}
        </Text>
      </ListSection>
      <ListSection
        title={gt`Credentials`}
        separated
        footer={gt`Both tokens are write-only and cleared after connecting, discarding, or leaving this screen.`}
      >
        <ListInputRow
          label={gt`Account ID`}
          accessibilityLabel={gt`Connector account ID`}
          placeholder={gt`Account ID`}
          keyboard="verbatim"
          value={accountId}
          disabled={busy !== null}
          onChangeText={setAccountId}
        />
        <ListInputRow
          label={gt`App token`}
          accessibilityLabel={gt`Slack app-level token`}
          placeholder={gt`xapp-… app-level token`}
          secret
          value={appToken}
          disabled={busy !== null}
          onChangeText={setAppToken}
        />
        <ListInputRow
          label={gt`Bot token`}
          accessibilityLabel={gt`Slack bot token`}
          placeholder={gt`xoxb-… bot token`}
          secret
          value={botToken}
          disabled={busy !== null}
          onChangeText={(value) => {
            setError(null);
            setBotToken(value);
          }}
        />
      </ListSection>
      <ListSection
        separated
        footer={gt`The first Slack user who sends a pairing code becomes the owner account.`}
      >
        <ListRow
          icon="gearshape"
          label={gt`Owner, allowlist and advanced options`}
          detail={advancedOpen ? gt`Hide` : undefined}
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
          <ListInputRow
            label={gt`Bot user ID`}
            accessibilityLabel={gt`Slack bot user ID`}
            placeholder={gt`Bot user ID (optional)`}
            keyboard="verbatim"
            value={botUserId}
            disabled={busy !== null}
            onChangeText={setBotUserId}
          />
          <ListInputRow
            label={gt`Bot username`}
            accessibilityLabel={gt`Slack bot username`}
            placeholder={gt`Bot username (optional)`}
            keyboard="verbatim"
            value={botUsername}
            disabled={busy !== null}
            onChangeText={setBotUsername}
          />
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
    </View>
  );
}
