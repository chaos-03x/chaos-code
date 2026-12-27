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
      <View testID="bot-discord-connected" className="gap-3">
        <Text className="text-base font-t3-bold text-foreground">
          {gt`Discord Gateway account connected`}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {gt`Connected as ${{ account: connectedAccount.accountId }}. The Discord bot token was cleared from this form.`}
        </Text>
        {connectedAccount.pairingCode !== null ? (
          <View className="gap-1.5">
            <Text className="text-sm text-foreground">
              {gt`Send this pairing code from Discord to claim the owner account:`}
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
            {gt`Allowed Discord sender IDs: ${{ senders: connectedAccount.allowedSenderIds.join(", ") }}`}
          </Text>
        ) : null}
        <Button label={gt`Done`} onPress={props.onDone} fullWidth />
      </View>
    );
  }

  return (
    <View testID="bot-discord-setup" className="gap-3 rounded-xl bg-subtle p-3">
      <Notice
        message={gt`Local Discord Gateway bot, separate from remote MCP apps in the catalog.`}
      />
      <View className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {gt`Discord bot setup`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`1. Create a Discord application and add a Bot, then copy its bot token.`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`2. Enable Message Content Intent and required Gateway intents: ${{ intents: DISCORD_REQUIRED_INTENTS.join(", ") }}.`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`3. Invite with scope ${{ scopes: DISCORD_REQUIRED_SCOPES.join(", ") }} and permissions: ${{ permissions: DISCORD_REQUIRED_PERMISSIONS.join(", ") }}.`}
        </Text>
        <Text className="text-sm text-foreground">
          {gt`4. Paste the bot token below; it is stored write-only.`}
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
        accessibilityLabel={gt`Discord bot token`}
        placeholder={gt`Discord bot token`}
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
        {gt`The bot token is write-only and cleared after connecting, discarding, or leaving this screen.`}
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
              {gt`The first Discord user who sends this code in direct messages becomes the owner account.`}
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
