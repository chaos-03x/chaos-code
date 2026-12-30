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

export const DISCORD_REQUIRED_SCOPES = ["bot"] as const;
export const DISCORD_REQUIRED_INTENTS = [
  "GUILDS",
  "GUILD_MESSAGES",
  "DIRECT_MESSAGES",
  "MESSAGE_CONTENT",
] as const;
export const DISCORD_REQUIRED_PERMISSIONS = [
  "View Channel",
  "Send Messages",
  "Read Message History",
  "Send Messages in Threads",
] as const;

/** Guided local Discord Gateway setup, distinct from remote MCP apps. */
export function BotDiscordSetup(props: {
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly onConnect: MobileBotHomeReturn["connectConnector"];
  readonly onDraftDirtyChange?: ((dirty: boolean) => void) | undefined;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const [accountId, setAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [botToken, setBotToken] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [allowedSenderIds, setAllowedSenderIds] = useState("");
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
    [accountId, displayName, botToken, pairingCode, allowedSenderIds].some(
      (value) => value.trim().length > 0,
    );
  const secretScope = `${props.botId ?? ""}:${String(props.environmentId ?? "")}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- write-only secrets must not survive a bot, environment or closed screen
  useEffect(() => {
    if (secretScope.length === 0) return;
    return () => {
      setAccountId("");
      setDisplayName("");
      setBotToken("");
      setPairingCode("");
      setAllowedSenderIds("");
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
    if (botToken.trim().length === 0) {
      setError(gt`Enter the Discord bot token.`);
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
      platform: "discord",
      accountId,
      displayName,
      pairingCode,
      allowedSenderIds: senderIds,
      credentials: { botToken },
    });
    if (result !== null) {
      if (result.ok) {
        // The bot token is write-only: only clear after the server accepted it.
        const nextConnected = {
          accountId: accountId.trim(),
          pairingCode: pairingCode.trim().length === 0 ? null : pairingCode.trim(),
          allowedSenderIds: senderIds,
        };
        setAccountId("");
        setDisplayName("");
        setBotToken("");
        setPairingCode("");
        setAllowedSenderIds("");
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
      <View testID="bot-discord-connected" className="gap-4">
        <ListSection
          title={gt`Discord Gateway account connected`}
          footer={gt`The Discord bot token was cleared from this form.`}
        >
          <Text className="px-4 py-3 text-xs text-foreground-muted">
            {gt`Connected as ${{ account: connectedAccount.accountId }}.`}
          </Text>
          {connectedAccount.pairingCode !== null ? (
            <>
              <Text className="px-4 pb-2 text-sm text-foreground">
                {gt`Send this pairing code from Discord to claim the owner account:`}
              </Text>
              <Text selectable className="px-4 pb-3 font-mono text-base text-foreground">
                {connectedAccount.pairingCode}
              </Text>
            </>
          ) : null}
          {connectedAccount.allowedSenderIds.length > 0 ? (
            <Text className="px-4 pb-3 text-xs text-foreground-muted">
              {gt`Allowed Discord sender IDs: ${{ senders: connectedAccount.allowedSenderIds.join(", ") }}`}
            </Text>
          ) : null}
        </ListSection>
        <Button label={gt`Done`} tone="primary" fullWidth onPress={props.onDone} />
      </View>
    );
  }

  return (
    <View testID="bot-discord-setup" className="gap-4">
      <BotNotice
        message={gt`Local Discord Gateway bot, separate from remote MCP apps in the catalog.`}
      />
      <ListSection title={gt`Discord bot setup`} separated>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`1. Create a Discord application and add a Bot, then copy its bot token.`}
        </Text>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`2. Enable Message Content Intent and required Gateway intents: ${{ intents: DISCORD_REQUIRED_INTENTS.join(", ") }}.`}
        </Text>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`3. Invite with scope ${{ scopes: DISCORD_REQUIRED_SCOPES.join(", ") }} and permissions: ${{ permissions: DISCORD_REQUIRED_PERMISSIONS.join(", ") }}.`}
        </Text>
        <Text className="px-4 py-3 text-sm text-foreground">
          {gt`4. Paste the bot token below; it is stored write-only.`}
        </Text>
      </ListSection>
      <ListSection
        title={gt`Credentials`}
        separated
        footer={gt`The bot token is write-only and cleared after connecting, discarding, or leaving this screen.`}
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
          label={gt`Bot token`}
          accessibilityLabel={gt`Discord bot token`}
          placeholder={gt`Discord bot token`}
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
        footer={gt`The first Discord user who sends a pairing code in direct messages becomes the owner account.`}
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
